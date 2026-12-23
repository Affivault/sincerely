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
import { aiAvailable } from './ai.service.js';
import { writeBroadcast } from './broadcast-writer.service.js';
import { platformSettings } from './platform-settings.service.js';
import { AUDIENCE_SEGMENTS, BROADCAST_FOOTER, SYSTEM_MAIL_HEADER, audienceOf, audienceSays, inAudience, parseAudience } from '@lemlist/shared';
import type {
  AdminBroadcast, AdminBroadcastAudience, AdminBroadcastInput, AdminBroadcastKind, AdminBroadcastPreview,
  AdminBroadcastWriteInput, AdminBroadcastWritten, AdminBroadcastsResponse, AudienceFacts, AdminCoupon, AdminCouponInput, AdminCouponsResponse,
} from '@lemlist/shared';

/*
 * Growing the business from the admin backend.
 *
 * Coupons: promotion codes made in Stripe, which people type at checkout
 * (checkout already takes codes). Nothing is stored here: Stripe is the
 * record, so a code made in the Stripe dashboard shows up too.
 *
 * Broadcasts: one email from the owners to every account, or a group of
 * them (shared/broadcast-audience), written by hand or by Relay, sent from the signed-in owner's own mailbox one at a time with a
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

const MAX_RECIPIENTS = 2000;
/** Seconds between two sends from the one mailbox, plus up to half again. */
const GAP_MS = 4000;
const missing = (msg: string | undefined) => /admin_broadcasts|does not exist|schema cache/i.test(msg || '');

interface Recipient { id: string; email: string; firstName: string | null }
interface Reachable extends Recipient { facts: AudienceFacts; updates: boolean }

/** Rows of a table an older database may not have; any other failure stops the broadcast. */
async function rowsIfAny(page: Parameters<typeof allRows>[0], fallback: () => Promise<any[]> = async () => []): Promise<any[]> {
  try {
    return await allRows<any>(page);
  } catch (err) {
    // Only "it is not there yet". A timeout read as "nobody is suspended" or
    // "nobody opted out" would email the very people it should not.
    if (/does not exist|schema cache/i.test((err as Error)?.message || '')) return fallback();
    throw err;
  }
}

/** Every account a broadcast may go to, with what the groups ask about it. */
async function reachable(): Promise<Reachable[]> {
  const now = new Date();
  // This month and last: on the 1st, "sending now" should not be nobody.
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
  const [users, subs, controls, prefs, boxes, campaigns, usage] = await Promise.all([
    fetchAllUsers(),
    fetchSubscriptionRows(),
    rowsIfAny((a, b) => supabaseAdmin.from('account_controls').select('user_id, suspended_at').not('suspended_at', 'is', null).order('user_id').range(a, b)),
    rowsIfAny(
      (a, b) => supabaseAdmin.from('user_settings').select('user_id, first_name, product_updates').order('user_id').range(a, b),
      // Before migration 124 there is no switch yet: everyone still has a first name.
      () => rowsIfAny((a, b) => supabaseAdmin.from('user_settings').select('user_id, first_name').order('user_id').range(a, b)),
    ),
    allRows<any>((a, b) => supabaseAdmin.from('smtp_accounts').select('id, user_id').eq('is_seed', false).order('id').range(a, b)),
    allRows<any>((a, b) => supabaseAdmin.from('campaigns').select('id, user_id, status').order('id').range(a, b)),
    allRows<any>((a, b) => supabaseAdmin.from('usage_counters').select('id, user_id, emails_sent, updated_at').gte('period_start', since).gt('emails_sent', 0).order('id').range(a, b)),
  ]);
  const count = (rows: any[]) => rows.reduce((m, r) => m.set(r.user_id, (m.get(r.user_id) || 0) + 1), new Map<string, number>());
  const suspended = new Set(controls.map((c) => c.user_id));
  const pref = new Map(prefs.map((p) => [p.user_id, p]));
  const boxesOf = count(boxes);
  const campaignsOf = count(campaigns);
  const launchedOf = count(campaigns.filter((c) => c.status !== 'draft'));
  const sentAt = new Map<string, number>();
  for (const u of usage) sentAt.set(u.user_id, Math.max(sentAt.get(u.user_id) || 0, Date.parse(u.updated_at) || 0));

  const out: Reachable[] = [];
  for (const u of users) {
    const email = String(u.email || '').trim();
    if (!email || !u.email_confirmed_at) continue;
    if (isOwnerEmail(email) || suspended.has(u.id)) continue;
    if (u.banned_until && new Date(u.banned_until).getTime() > now.getTime()) continue;
    const p = pref.get(u.id);
    const sub = subs.get(u.id);
    const first = String(p?.first_name || u.user_metadata?.first_name || String(u.user_metadata?.full_name || '').split(/\s+/)[0] || '').trim();
    const active = Math.max(Date.parse(u.last_sign_in_at) || 0, sentAt.get(u.id) || 0);
    out.push({
      id: u.id, email, firstName: first || null, updates: p?.product_updates !== false,
      facts: {
        plan: sub?.plan || 'free',
        status: sub?.status || 'free',
        trialEndsAt: sub?.trial_ends_at ?? null,
        createdAt: u.created_at ?? null,
        lastActiveAt: active ? new Date(active).toISOString() : null,
        mailboxes: boxesOf.get(u.id) || 0,
        campaigns: campaignsOf.get(u.id) || 0,
        launched: launchedOf.get(u.id) || 0,
        sending: sentAt.has(u.id),
      },
    });
  }
  return out.sort((a, b) => a.email.localeCompare(b.email));
}

/** Who a broadcast would reach, and who turned product updates off. */
function pick(all: Reachable[], audience: AdminBroadcastAudience, kind: AdminBroadcastKind): { to: Recipient[]; skipped: number } {
  const now = Date.now();
  const group = all.filter((r) => inAudience(audience, r.facts, now));
  const to = kind === 'update' ? group.filter((r) => r.updates) : group;
  return { to, skipped: group.length - to.length };
}

/*
 * Picking a group asks for a count on every click, and each count reads
 * every account. The last read is reused for a minute, for counting only:
 * a send always reads afresh.
 */
let counted: { at: number; all: Promise<Reachable[]> } | null = null;
function forCounting(): Promise<Reachable[]> {
  if (!counted || Date.now() - counted.at > 60_000) {
    const all = reachable();
    counted = { at: Date.now(), all };
    all.catch(() => { counted = null; });
  }
  return counted.all;
}

/** A group from outside, in its one spelling. */
function groupFrom(value: unknown): AdminBroadcastAudience {
  const ids = parseAudience(value);
  if (!ids) throw new AppError('Pick who it goes to.', 400);
  return audienceOf(ids);
}

/** {{first_name}} becomes their first name, or "there". */
// A function, not a string: a name with "$&" or "$'" in it would otherwise be read as a replacement pattern.
const personal = (text: string, r: { firstName: string | null }) => text.replace(/\{\{\s*first_?name\s*\}\}/gi, () => r.firstName || 'there');

function validInput(input: Partial<AdminBroadcastInput> | undefined): AdminBroadcastInput {
  const subject = String(input?.subject ?? '').trim();
  const body = String(input?.body ?? '').replace(/\r\n/g, '\n').trim();
  const kind = (input?.kind === 'service' ? 'service' : 'update') as AdminBroadcastKind;
  if (!subject) throw new AppError('Give the email a subject.', 400);
  if (subject.length > 180) throw new AppError('Keep the subject under 180 characters.', 400);
  if (body.length < 10) throw new AppError('Write the email first.', 400);
  if (body.length > 20_000) throw new AppError('The email is too long: keep it under 20,000 characters.', 400);
  return { subject, body, audience: groupFrom(input?.audience), kind };
}

async function owners(actorUserId: string) {
  const sender = await senderFor(actorUserId);
  if (!sender) throw new AppError('Broadcasts go from your own mailbox, and your account has no connected, tested one. Connect one in Mailboxes first.', 400);
  return sender;
}

async function sendOne(sender: NonNullable<Awaited<ReturnType<typeof senderFor>>>, to: string, subject: string, body: string, kind: AdminBroadcastKind, firstName: string | null) {
  const text = personal(body, { firstName });
  const footer = BROADCAST_FOOTER[kind];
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
/** Set while a send is being set up, which is before it shows in `running`. */
let starting = false;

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
      platformSettings.get(),
    ]);
    const from = sender?.address || null;
    const ai = aiAvailable() && !platformSettings.isOff('ai');
    if (rows.error) {
      if (missing(rows.error.message)) return { ready: false, from, ai, broadcasts: [] };
      throw new AppError(rows.error.message, 500);
    }
    return { ready: true, from, ai, broadcasts: (rows.data || []).map(toBroadcast) };
  },

  async preview(audienceIn: unknown, kindIn: unknown): Promise<AdminBroadcastPreview> {
    const audience = groupFrom(audienceIn);
    const all = await forCounting();
    const { to, skipped } = pick(all, audience, kindIn === 'service' ? 'service' : 'update');
    const now = Date.now();
    return {
      recipients: to.length,
      skipped,
      sample: to.slice(0, 5).map((r) => r.email),
      counts: Object.fromEntries(AUDIENCE_SEGMENTS.map((s) => [s.id, all.filter((r) => s.test(r.facts, now)).length])),
    };
  },

  /** Relay writes it, or changes the one being written. Nothing is saved or sent. */
  async write(actorUserId: string, input: Partial<AdminBroadcastWriteInput> | undefined): Promise<AdminBroadcastWritten> {
    const ask = String(input?.ask ?? '').trim();
    if (ask.length < 3) throw new AppError('Tell Relay what the email should say.', 400);
    if (ask.length > 4000) throw new AppError('Keep the request under 4,000 characters.', 400);
    const audience = groupFrom(input?.audience);
    const draft = { subject: String(input?.draft?.subject ?? '').slice(0, 180), body: String(input?.draft?.body ?? '').slice(0, 20_000) };
    await platformSettings.get();
    if (platformSettings.isOff('ai')) throw new AppError('AI is switched off for the platform. Turn it back on in Admin, Settings, Switches.', 503);
    if (!aiAvailable()) throw new AppError('Relay has no AI model to write with. Set LLM_API_KEY on the server.', 503);
    const { data: me } = await supabaseAdmin.from('user_settings').select('first_name').eq('user_id', actorUserId).maybeSingle();
    const first = String((me as any)?.first_name || '').trim();
    const written = await writeBroadcast({
      ask, audience, draft,
      kind: input?.kind === 'service' ? 'service' : 'update',
      audienceWords: audienceSays(audience),
      signOff: first ? `${first}\nSincerely` : 'The Sincerely team',
    });
    if (!written) throw new AppError('Relay could not write it just now. Give it a minute and try again.', 502);
    return written;
  },

  /** Send it to one address, the owner's own unless they name another, as an account will see it. */
  async test(actor: string, actorUserId: string, input: (Partial<AdminBroadcastInput> & { to?: string }) | undefined): Promise<{ to: string }> {
    const v = validInput(input);
    const to = String(input?.to ?? '').trim() || actor;
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to) || to.length > 254) throw new AppError('Send the test to one email address.', 400);
    const sender = await owners(actorUserId);
    const { data: me } = await supabaseAdmin.from('user_settings').select('first_name').eq('user_id', actorUserId).maybeSingle();
    try {
      await sendOne(sender, to, `[Test] ${v.subject}`, v.body, v.kind, String((me as any)?.first_name || '').trim() || null);
    } catch (err) {
      throw new AppError(`Your mailbox could not send the test: ${(err as Error)?.message || err}`, 502);
    }
    return { to };
  },

  async send(actor: string, actorUserId: string, input: Partial<AdminBroadcastInput> | undefined): Promise<AdminBroadcast> {
    const v = validInput(input);
    const sender = await owners(actorUserId);
    // Claimed before anything is awaited: reading every account takes seconds,
    // and a second Send in that time emailed everybody twice.
    if (starting || running.size) throw new AppError('A broadcast is still sending. Wait for it to finish, or stop it.', 409);
    starting = true;
    try {
      const { to, skipped } = pick(await reachable(), v.audience, v.kind);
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
      // run() enters itself in `running` before its first await.
      void run(data.id, sender, v, to);
      return toBroadcast(data);
    } finally {
      starting = false;
    }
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
