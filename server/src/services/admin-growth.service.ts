import type Stripe from 'stripe';
import { env } from '../config/env.js';
import { supabaseAdmin } from '../config/supabase.js';
import { isOwnerEmail } from '../config/admin.js';
import { AppError } from '../middleware/error.middleware.js';
import { stripeService } from './stripe.service.js';
import { adminAccountsService } from './admin-accounts.service.js';
import { allRows, fetchAllUsers, fetchSubscriptionRows } from './admin.service.js';
import { senderFor } from './booking-mail.service.js';
import { sendViaSmtp } from './email-sender.service.js';
import { htmlFor } from './notify.service.js';
import { SYSTEM_MAIL_HEADER } from '@lemlist/shared';
import type {
  AdminBroadcast, AdminBroadcastAudience, AdminBroadcastInput, AdminBroadcastKind, AdminBroadcastPreview,
  AdminBroadcastsResponse, AdminCoupon, AdminCouponInput, AdminCouponsResponse,
} from '@lemlist/shared';

/*
 * Growing the business from the admin backend.
 *
 * Coupons: promotion codes made in Stripe, which people type at checkout
 * (checkout already takes codes). Nothing is stored here: Stripe is the
 * record, so a code made in the Stripe dashboard shows up too.
 *
 * Broadcasts: one email from the owners to every account, or a group of
 * them, sent from the signed-in owner's own mailbox one at a time with a
 * gap, so a big send never looks like a burst. Product updates respect the
 * account's "Product updates" switch; service notices always go. Each
 * broadcast is a row (migration 124) that the sending loop keeps current.
 */

/* ─── Coupons ────────────────────────────────────────────────────────── */

const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,39}$/;

function requireStripe(): Stripe {
  const s = stripeService.client();
  if (!s) throw new AppError('Stripe is not configured on the server.', 503);
  return s;
}

async function inStripe<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(`Stripe refused to ${what}: ${(err as Error).message}`, 502);
  }
}

function toCoupon(p: Stripe.PromotionCode): AdminCoupon {
  const c = (p.promotion?.coupon && typeof p.promotion.coupon === 'object' ? p.promotion.coupon : null) as Stripe.Coupon | null;
  return {
    id: p.id,
    code: p.code,
    active: p.active && (!c || c.valid !== false),
    percent_off: c?.percent_off ?? null,
    amount_off_usd: c?.amount_off != null ? c.amount_off / 100 : null,
    duration: (c?.duration as AdminCoupon['duration']) || 'once',
    duration_in_months: c?.duration_in_months ?? null,
    max_redemptions: p.max_redemptions ?? null,
    times_redeemed: p.times_redeemed || 0,
    expires_at: p.expires_at ? new Date(p.expires_at * 1000).toISOString() : null,
    first_time_only: !!p.restrictions?.first_time_transaction,
    created_at: new Date(p.created * 1000).toISOString(),
  };
}

/* ─── Broadcasts ─────────────────────────────────────────────────────── */

const AUDIENCES = new Set<AdminBroadcastAudience>(['everyone', 'paying', 'trialing', 'free', 'lapsed']);
const MAX_RECIPIENTS = 2000;
/** Seconds between two sends from the one mailbox, plus up to half again. */
const GAP_MS = 4000;
const missing = (msg: string | undefined) => /admin_broadcasts|does not exist|schema cache/i.test(msg || '');

interface Recipient { id: string; email: string; firstName: string | null }

function inAudience(audience: AdminBroadcastAudience, sub: any | null): boolean {
  const plan = sub?.plan || 'free';
  const status = sub?.status || 'free';
  switch (audience) {
    case 'everyone': return true;
    case 'paying': return plan === 'lifetime' || (status === 'active' && plan !== 'free');
    case 'trialing': return status === 'trialing';
    case 'free': return plan !== 'lifetime' && (status === 'free' || plan === 'free') && status !== 'trialing';
    case 'lapsed': return plan !== 'lifetime' && (status === 'canceled' || status === 'past_due' || status === 'unpaid');
  }
}

/** Who a broadcast would reach, and who turned product updates off. */
async function recipientsFor(audience: AdminBroadcastAudience, kind: AdminBroadcastKind): Promise<{ to: Recipient[]; skipped: number }> {
  const [users, subs, controls, prefs] = await Promise.all([
    fetchAllUsers(),
    fetchSubscriptionRows(),
    allRows((a, b) => supabaseAdmin.from('account_controls').select('user_id, suspended_at').not('suspended_at', 'is', null).order('user_id').range(a, b)).catch(() => [] as any[]),
    allRows((a, b) => supabaseAdmin.from('user_settings').select('user_id, first_name, product_updates').order('user_id').range(a, b))
      // Before migration 124 there is no switch yet: everyone still has a first name.
      .catch(() => allRows((a, b) => supabaseAdmin.from('user_settings').select('user_id, first_name').order('user_id').range(a, b)))
      .catch(() => [] as any[]),
  ]);
  const suspended = new Set((controls as any[]).map((c) => c.user_id));
  const pref = new Map((prefs as any[]).map((p) => [p.user_id, p]));
  const now = Date.now();
  const to: Recipient[] = [];
  let skipped = 0;
  for (const u of users) {
    const email = String(u.email || '').trim();
    if (!email || !u.email_confirmed_at) continue;
    if (isOwnerEmail(email) || suspended.has(u.id)) continue;
    if (u.banned_until && new Date(u.banned_until).getTime() > now) continue;
    if (!inAudience(audience, subs.get(u.id) || null)) continue;
    const p = pref.get(u.id);
    if (kind === 'update' && p?.product_updates === false) { skipped++; continue; }
    const first = String(p?.first_name || u.user_metadata?.first_name || String(u.user_metadata?.full_name || '').split(/\s+/)[0] || '').trim();
    to.push({ id: u.id, email, firstName: first || null });
  }
  to.sort((a, b) => a.email.localeCompare(b.email));
  return { to, skipped };
}

/** {{first_name}} becomes their first name, or "there". */
// A function, not a string: a name with "$&" or "$'" in it would otherwise be read as a replacement pattern.
const personal = (text: string, r: { firstName: string | null }) => text.replace(/\{\{\s*first_?name\s*\}\}/gi, () => r.firstName || 'there');

function validInput(input: Partial<AdminBroadcastInput> | undefined): AdminBroadcastInput {
  const subject = String(input?.subject ?? '').trim();
  const body = String(input?.body ?? '').replace(/\r\n/g, '\n').trim();
  const audience = String(input?.audience ?? 'everyone') as AdminBroadcastAudience;
  const kind = (input?.kind === 'service' ? 'service' : 'update') as AdminBroadcastKind;
  if (!subject) throw new AppError('Give the email a subject.', 400);
  if (subject.length > 180) throw new AppError('Keep the subject under 180 characters.', 400);
  if (body.length < 10) throw new AppError('Write the email first.', 400);
  if (body.length > 20_000) throw new AppError('The email is too long: keep it under 20,000 characters.', 400);
  if (!AUDIENCES.has(audience)) throw new AppError('Pick who it goes to.', 400);
  return { subject, body, audience, kind };
}

function footerFor(kind: AdminBroadcastKind): string {
  return kind === 'update'
    ? 'You get this because you have a Sincerely account. Turn product updates off in Settings, Notifications.'
    : 'A notice about the Sincerely service, sent to every account it affects.';
}

async function owners(actorUserId: string) {
  const sender = await senderFor(actorUserId);
  if (!sender) throw new AppError('Broadcasts go from your own mailbox, and your account has no connected, tested one. Connect one in Mailboxes first.', 400);
  return sender;
}

async function sendOne(sender: NonNullable<Awaited<ReturnType<typeof senderFor>>>, to: string, subject: string, body: string, kind: AdminBroadcastKind, firstName: string | null) {
  const text = personal(body, { firstName });
  const footer = footerFor(kind);
  const settings = `${env.CLIENT_URL.replace(/\/$/, '')}/settings?tab=notifications`;
  await sendViaSmtp({
    smtpHost: sender.host,
    smtpPort: sender.port,
    smtpSecure: sender.secure,
    smtpUser: sender.user,
    smtpPass: sender.pass,
    from: sender.from,
    to,
    subject: personal(subject, { firstName }),
    text: `${text}\n\n${footer}`,
    html: htmlFor(text, null, footer),
    headers: {
      [SYSTEM_MAIL_HEADER]: 'notice',
      ...(kind === 'update' ? { 'List-Unsubscribe': `<${settings}>` } : {}),
    },
    timeoutMs: 20_000,
  });
}

/** Broadcasts being sent by this server, so Stop can reach the loop. */
const running = new Map<string, { stop: boolean }>();

async function update(id: string, patch: Record<string, any>) {
  const { error } = await supabaseAdmin.from('admin_broadcasts').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) console.warn(`[Broadcast] Could not update ${id}: ${error.message}`);
}

async function run(id: string, sender: NonNullable<Awaited<ReturnType<typeof senderFor>>>, input: AdminBroadcastInput, to: Recipient[]) {
  const flag = { stop: false };
  running.set(id, flag);
  let sent = 0, failed = 0, inARow = 0, lastError: string | null = null;
  try {
    for (const [i, r] of to.entries()) {
      if (flag.stop) break;
      try {
        await sendOne(sender, r.email, input.subject, input.body, input.kind, r.firstName);
        sent++;
        inARow = 0;
      } catch (err) {
        failed++;
        inARow++;
        lastError = `${r.email}: ${(err as Error)?.message || err}`.slice(0, 300);
        console.warn(`[Broadcast] ${id} to ${r.email} failed: ${(err as Error)?.message || err}`);
        // A mailbox that refuses five in a row is not going to start working.
        // It used to stop only when nothing at all had gone, so a mailbox that
        // died after the first send was tried on every remaining account.
        if (inARow >= 5) { lastError = `Stopped after 5 failures in a row. ${lastError}`; break; }
      }
      if ((i + 1) % 5 === 0) await update(id, { sent, failed, error: lastError });
      if (i < to.length - 1 && !flag.stop) await new Promise((r) => setTimeout(r, GAP_MS + Math.random() * GAP_MS / 2));
    }
    const status = flag.stop ? 'stopped' : sent === 0 && failed > 0 ? 'failed' : 'sent';
    await update(id, { sent, failed, error: lastError, status, finished_at: new Date().toISOString() });
  } catch (err) {
    await update(id, { sent, failed, status: 'failed', error: String((err as Error)?.message || err).slice(0, 300), finished_at: new Date().toISOString() });
  } finally {
    running.delete(id);
  }
}

function toBroadcast(r: any): AdminBroadcast {
  return {
    id: r.id, subject: r.subject, body: r.body, audience: r.audience, kind: r.kind,
    // A row still "sending" that this server is not sending was cut off by a restart.
    status: r.status === 'sending' && !running.has(r.id) && Date.now() - new Date(r.updated_at || r.created_at).getTime() > 120_000 ? 'interrupted' : r.status,
    recipients: r.recipients || 0, sent: r.sent || 0, failed: r.failed || 0, skipped: r.skipped || 0,
    sent_by: r.sent_by, from_address: r.from_address ?? null, error: r.error ?? null,
    created_at: r.created_at, finished_at: r.finished_at ?? null,
  };
}

export const adminGrowthService = {
  /* ─── Coupons ─── */

  async coupons(): Promise<AdminCouponsResponse> {
    const s = stripeService.client();
    if (!s) return { configured: false, coupons: [] };
    const list = await inStripe('list the promotion codes', () => s.promotionCodes.list({ limit: 100, expand: ['data.promotion.coupon'] }));
    return { configured: true, coupons: list.data.map(toCoupon) };
  },

  async createCoupon(actor: string, input: Partial<AdminCouponInput> | undefined): Promise<AdminCoupon> {
    const s = requireStripe();
    const code = String(input?.code ?? '').trim().toUpperCase();
    if (!CODE_RE.test(code)) throw new AppError('Codes are 3 to 40 letters, numbers, dashes or underscores, like LAUNCH20.', 400);
    const kind = input?.kind === 'amount' ? 'amount' : 'percent';
    const value = Number(input?.value);
    if (kind === 'percent' && !(Number.isFinite(value) && value >= 1 && value <= 100)) throw new AppError('A percentage off is between 1 and 100.', 400);
    if (kind === 'amount' && !(Number.isFinite(value) && value >= 1 && value <= 10_000)) throw new AppError('An amount off is between $1 and $10,000.', 400);
    const duration = input?.duration === 'repeating' || input?.duration === 'forever' ? input.duration : 'once';
    const months = Math.round(Number(input?.months) || 0);
    if (duration === 'repeating' && !(months >= 1 && months <= 36)) throw new AppError('Say for how many months: 1 to 36.', 400);
    const maxRedemptions = input?.max_redemptions == null || String(input.max_redemptions) === '' ? null : Math.round(Number(input.max_redemptions));
    if (maxRedemptions !== null && !(maxRedemptions >= 1 && maxRedemptions <= 100_000)) throw new AppError('Uses must be at least 1, or left empty for no limit.', 400);
    let expiresAt: number | undefined;
    if (input?.expires_on) {
      const t = Date.parse(`${input.expires_on}T23:59:59Z`);
      if (!Number.isFinite(t)) throw new AppError('The end date is not a date.', 400);
      if (t <= Date.now()) throw new AppError('The end date has to be in the future.', 400);
      expiresAt = Math.floor(t / 1000);
    }

    const existing = await inStripe('check the code', () => s.promotionCodes.list({ code, limit: 1 }));
    if (existing.data.length) throw new AppError(`There is already a code ${code}.`, 409);

    const label = kind === 'percent' ? `${value}% off` : `$${value} off`;
    const coupon = await inStripe('make the coupon', () => s.coupons.create({
      name: `${code} - ${label}`.slice(0, 40),
      ...(kind === 'percent' ? { percent_off: value } : { amount_off: Math.round(value * 100), currency: 'usd' }),
      duration,
      ...(duration === 'repeating' ? { duration_in_months: months } : {}),
      metadata: { source: 'sincerely-admin', by: actor },
    }));
    const promo = await inStripe('make the code', () => s.promotionCodes.create({
      promotion: { type: 'coupon', coupon: coupon.id },
      code,
      ...(maxRedemptions ? { max_redemptions: maxRedemptions } : {}),
      ...(expiresAt ? { expires_at: expiresAt } : {}),
      ...(input?.first_time_only ? { restrictions: { first_time_transaction: true } } : {}),
      metadata: { source: 'sincerely-admin', by: actor },
      expand: ['promotion.coupon'],
    }));
    await adminAccountsService.audit(actor, 'coupon_created', { id: null, email: null }, {
      code, label, duration, months: duration === 'repeating' ? months : null, max_redemptions: maxRedemptions, expires_on: input?.expires_on || null,
    });
    return toCoupon(promo);
  },

  async setCouponActive(actor: string, id: string, active: boolean): Promise<AdminCoupon> {
    const s = requireStripe();
    if (!/^promo_[A-Za-z0-9]+$/.test(id)) throw new AppError('No such code.', 404);
    const promo = await inStripe(active ? 'turn the code back on' : 'turn the code off', () => s.promotionCodes.update(id, { active, expand: ['promotion.coupon'] }));
    await adminAccountsService.audit(actor, active ? 'coupon_on' : 'coupon_off', { id: null, email: null }, { code: promo.code });
    return toCoupon(promo);
  },

  /* ─── Broadcasts ─── */

  async broadcasts(actorUserId: string): Promise<AdminBroadcastsResponse> {
    const [rows, sender] = await Promise.all([
      supabaseAdmin.from('admin_broadcasts').select('*').order('created_at', { ascending: false }).limit(50),
      senderFor(actorUserId).catch(() => null),
    ]);
    const from = sender?.address || null;
    if (rows.error) {
      if (missing(rows.error.message)) return { ready: false, from, broadcasts: [] };
      throw new AppError(rows.error.message, 500);
    }
    return { ready: true, from, broadcasts: (rows.data || []).map(toBroadcast) };
  },

  async preview(audienceIn: unknown, kindIn: unknown): Promise<AdminBroadcastPreview> {
    const audience = String(audienceIn || 'everyone') as AdminBroadcastAudience;
    if (!AUDIENCES.has(audience)) throw new AppError('Pick who it goes to.', 400);
    const { to, skipped } = await recipientsFor(audience, kindIn === 'service' ? 'service' : 'update');
    return { recipients: to.length, skipped, sample: to.slice(0, 5).map((r) => r.email) };
  },

  /** Send it to the owner alone, as the accounts will see it. */
  async test(actor: string, actorUserId: string, input: Partial<AdminBroadcastInput> | undefined): Promise<{ to: string }> {
    const v = validInput(input);
    const sender = await owners(actorUserId);
    try {
      await sendOne(sender, actor, `[Test] ${v.subject}`, v.body, v.kind, null);
    } catch (err) {
      throw new AppError(`Your mailbox could not send the test: ${(err as Error)?.message || err}`, 502);
    }
    return { to: actor };
  },

  async send(actor: string, actorUserId: string, input: Partial<AdminBroadcastInput> | undefined): Promise<AdminBroadcast> {
    const v = validInput(input);
    const sender = await owners(actorUserId);
    if ([...running.keys()].length) throw new AppError('A broadcast is still sending. Wait for it to finish, or stop it.', 409);
    const { to, skipped } = await recipientsFor(v.audience, v.kind);
    if (!to.length) throw new AppError('Nobody is in that group.', 400);
    if (to.length > MAX_RECIPIENTS) throw new AppError(`That is ${to.length.toLocaleString()} people; one broadcast reaches at most ${MAX_RECIPIENTS.toLocaleString()}. Pick a smaller group.`, 400);

    const { data, error } = await supabaseAdmin.from('admin_broadcasts').insert({
      subject: v.subject, body: v.body, audience: v.audience, kind: v.kind, status: 'sending',
      recipients: to.length, skipped, sent_by: actor, from_address: sender.address,
    }).select('*').single();
    if (error) {
      if (missing(error.message)) throw new AppError('Broadcasts need database migration 124 to be run first.', 503);
      throw new AppError(error.message, 500);
    }
    await adminAccountsService.audit(actor, 'broadcast', { id: null, email: null }, {
      subject: v.subject, audience: v.audience, kind: v.kind, recipients: to.length,
    });
    void run(data.id, sender, v, to);
    return toBroadcast(data);
  },

  async stop(actor: string, id: string): Promise<void> {
    const flag = running.get(id);
    if (!flag) {
      // Not sending here: a row left "sending" by a restart is closed off.
      const { data } = await supabaseAdmin.from('admin_broadcasts').select('status').eq('id', id).maybeSingle();
      if (!data) throw new AppError('No such broadcast.', 404);
      if (data.status === 'sending') await update(id, { status: 'stopped', finished_at: new Date().toISOString() });
    } else {
      flag.stop = true;
    }
    await adminAccountsService.audit(actor, 'broadcast_stopped', { id: null, email: null }, { id });
  },
};
