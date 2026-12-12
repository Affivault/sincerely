/*
 * Sending-domain pace (122).
 *
 * Every mailbox on one sending domain shares one gap and one daily cap.
 * The database enforces it inside reserve_warmup_send; this pins down:
 *   - the shared rules (domain parsing, consumer exemption, clamping, the
 *     read that explains a refusal)
 *   - that the consumer list in the migration and in shared match exactly
 *   - that the migration takes the domain lock inside the mailbox lock,
 *     and that the refund gives the domain back only its own reservation
 *   - that the mailbox picker waits minutes for a paced domain instead of
 *     calling it out of capacity, and names a domain that hit its cap
 */
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.SUPABASE_URL ||= 'https://stub.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'stub';
process.env.SUPABASE_ANON_KEY ||= 'stub';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.TRACKING_SECRET ||= 'audit-secret-at-least-16';
process.env.TRACKING_BASE_URL ||= 'https://app.sincerely.io';
process.env.CLIENT_URL ||= 'https://app.sincerely.io';

let pass = 0, fail = 0;
const is = (label: string, cond: boolean, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail ? `\n         ${detail}` : ''}`); }
};

const shared = await import('@lemlist/shared');
const {
  sendingDomainOf, isPacedSendingDomain, normalizeDomainPace, domainPaceBlock,
  domainPaceFromSettings, DOMAIN_PACE_DEFAULTS, SENDER_CONSUMER_DOMAINS,
} = shared;

console.log('\nShared rules');
is('domain of an address', sendingDomainOf('Ann@Acme.COM') === 'acme.com');
is('no address, no domain', sendingDomainOf('') === '' && sendingDomainOf(null) === '');
is('consumer domains are exempt', !isPacedSendingDomain('gmail.com') && !isPacedSendingDomain(''));
is('company domains are paced', isPacedSendingDomain('acme.com'));
is('defaults: on, 1-3 minutes, 150 a day',
  DOMAIN_PACE_DEFAULTS.enabled && DOMAIN_PACE_DEFAULTS.gap_min_seconds === 60
  && DOMAIN_PACE_DEFAULTS.gap_max_seconds === 180 && DOMAIN_PACE_DEFAULTS.daily_limit === 150);
{
  const n = normalizeDomainPace({ domain_gap_min_seconds: 500, domain_gap_max_seconds: 30 });
  is('a reversed range is saved the right way round', n.domain_gap_min_seconds === 30 && n.domain_gap_max_seconds === 500);
  const c = normalizeDomainPace({ domain_gap_min_seconds: -5, domain_gap_max_seconds: 99999, domain_daily_limit: -1 });
  is('out-of-range values are clamped', c.domain_gap_min_seconds === 0 && c.domain_gap_max_seconds === 3600 && c.domain_daily_limit === 0);
  is('untouched keys stay untouched', !('domain_daily_limit' in normalizeDomainPace({ domain_pace_enabled: false })));
}
is('settings without the columns read as the defaults',
  JSON.stringify(domainPaceFromSettings({})) === JSON.stringify(DOMAIN_PACE_DEFAULTS));
is('switched off reads as off', domainPaceFromSettings({ domain_pace_enabled: false }).enabled === false);
{
  const now = new Date('2026-12-09T12:00:00Z');
  const rows = new Map([
    ['acme.com', { domain: 'acme.com', next_send_allowed_at: '2026-12-09T12:01:30Z', day: '2026-12-09', sends_day: 3 }],
    ['full.com', { domain: 'full.com', next_send_allowed_at: null, day: '2026-12-09', sends_day: 150 }],
    ['old.com', { domain: 'old.com', next_send_allowed_at: null, day: '2026-12-08', sends_day: 150 }],
  ]);
  const s = DOMAIN_PACE_DEFAULTS;
  is('inside the gap: wait until it ends', domainPaceBlock('a@acme.com', s, rows, now).spaced_until === '2026-12-09T12:01:30Z');
  is('at the cap: capped for today', domainPaceBlock('a@full.com', s, rows, now).capped);
  is("yesterday's count does not cap today", !domainPaceBlock('a@old.com', s, rows, now).capped);
  is('off: never blocks', !domainPaceBlock('a@full.com', { ...s, enabled: false }, rows, now).capped);
  is('no cap: never capped', !domainPaceBlock('a@full.com', { ...s, daily_limit: 0 }, rows, now).capped);
  is('consumer mail is never blocked', domainPaceBlock('a@gmail.com', s, new Map([['gmail.com', { domain: 'gmail.com', next_send_allowed_at: '2099-01-01T00:00:00Z', day: null, sends_day: 0 }]]), now).spaced_until === null);
}

console.log('\nMigration');
{
  const here = dirname(fileURLToPath(import.meta.url));
  const sql = readFileSync(join(here, '../../supabase/migrations/122_sending_domain_pace.sql'), 'utf8');
  const fn = /sending_domain_is_consumer\(p_domain text\)[\s\S]*?IN \(([\s\S]*?)\);/.exec(sql);
  const listed = fn ? [...fn[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort() : [];
  is('consumer list matches shared exactly', JSON.stringify(listed) === JSON.stringify([...SENDER_CONSUMER_DOMAINS].sort()),
    `sql: ${listed.join(',')}`);
  const body = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION reserve_warmup_send'));
  const mailboxLock = body.indexOf('FROM smtp_accounts');
  const domainLock = body.indexOf('FROM sending_domain_pace');
  is('mailbox locked before domain (one lock order, no deadlock)', mailboxLock > 0 && domainLock > mailboxLock);
  is('refund only returns its own reservation', /last_account_id = p_account_id/.test(sql));
  is('pure ASCII, no BEGIN/COMMIT', /^[\x00-\x7F]*$/.test(sql) && !/^\s*(BEGIN|COMMIT)\s*;/mi.test(sql));
  is('defaults in SQL match shared',
    /domain_gap_min_seconds integer NOT NULL DEFAULT 60/.test(sql)
    && /domain_gap_max_seconds integer NOT NULL DEFAULT 180/.test(sql)
    && /domain_daily_limit integer NOT NULL DEFAULT 150/.test(sql));
}

console.log('\nPicking a mailbox');
{
  const { supabaseAdmin } = await import('../src/config/supabase.js');
  const USER = 'user-1';
  const world: Record<string, any[]> = {
    campaign_smtp_accounts: [],
    user_settings: [{ user_id: USER, domain_pace_enabled: true, domain_gap_min_seconds: 60, domain_gap_max_seconds: 180, domain_daily_limit: 150 }],
    smtp_accounts: [
      { id: 'a', user_id: USER, label: 'A', email_address: 'ann@acme.com', is_active: true, is_verified: true, is_seed: false, sends_today: 1, daily_send_limit: 40, health_score: 100, warmup_mode: false, next_send_allowed_at: null },
      { id: 'b', user_id: USER, label: 'B', email_address: 'bob@acme.com', is_active: true, is_verified: true, is_seed: false, sends_today: 1, daily_send_limit: 40, health_score: 100, warmup_mode: false, next_send_allowed_at: null },
    ],
    sending_domain_pace: [],
  };
  const chain = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    const q: any = {
      select: () => q,
      eq: (c: string, v: any) => { filters.push((r) => !(c in r) || r[c] === v); return q; },
      in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(r[c])); return q; },
      gt: () => q,
      not: () => q,
      limit: () => q,
      order: () => q,
      maybeSingle: async () => ({ data: (world[table] || []).filter((r) => filters.every((f) => f(r)))[0] ?? null, error: null }),
      single: async () => ({ data: (world[table] || []).filter((r) => filters.every((f) => f(r)))[0] ?? null, error: null }),
      then: (res: any, rej: any) => Promise.resolve({ data: (world[table] || []).filter((r) => filters.every((f) => f(r))), error: null }).then(res, rej),
    };
    return q;
  };
  (supabaseAdmin as any).from = chain;
  (globalThis as any).__paceWorld = world;
  let reserved = 0;
  (supabaseAdmin as any).rpc = async () => { reserved++; return { data: true, error: null }; };
  const { selectBestSender } = await import('../src/services/sse.service.js');

  const soon = new Date(Date.now() + 90_000).toISOString();
  const today = new Date().toISOString().slice(0, 10);
  world.sending_domain_pace = [{ user_id: USER, domain: 'acme.com', next_send_allowed_at: soon, day: today, sends_day: 2 }];
  let r = await selectBestSender(USER, 'camp-1', true);
  is('a paced domain is waited for, not called full', !r.account && r.all_exhausted === false && r.spaced_until === soon, JSON.stringify(r));
  is('and no slot is taken while waiting', reserved === 0);

  world.sending_domain_pace = [{ user_id: USER, domain: 'acme.com', next_send_allowed_at: null, day: today, sends_day: 150 }];
  r = await selectBestSender(USER, 'camp-1', true);
  is("a domain at today's cap says so", !r.account && r.all_exhausted === true && /150 emails for today/.test(r.reason || ''), r.reason);

  world.sending_domain_pace = [];
  r = await selectBestSender(USER, 'camp-1', true);
  is('a free domain sends', !!r.account && reserved === 1);

  world.sending_domain_pace = [{ user_id: USER, domain: 'acme.com', next_send_allowed_at: soon, day: today, sends_day: 2 }];
  world.user_settings[0].domain_pace_enabled = false;
  r = await selectBestSender(USER, 'camp-1', true);
  is('switched off, the domain row is ignored', !!r.account);
}

console.log('\nOnly the mailboxes ticked for the campaign send for it');
{
  /*
   * Forex test 1 (2026-12-11): four mailboxes on one domain ticked, a
   * personal Gmail left unticked. Whenever the domain was inside its gap
   * the send's "last resort" took any mailbox on the account, and the
   * Gmail (exempt from the domain gap) sent a third of the campaign.
   */
  const world: Record<string, any[]> = (globalThis as any).__paceWorld;
  const USER = 'user-1';
  const { sendCampaignEmail } = await import('../src/services/email-sender.service.js');
  world.user_settings[0].domain_pace_enabled = true;
  world.smtp_accounts.push({ id: 'g', user_id: USER, label: 'Gmail', email_address: 'me@gmail.com', is_active: true, is_verified: true, is_seed: false, sends_today: 0, daily_send_limit: 40, health_score: 100, warmup_mode: false, next_send_allowed_at: null });
  world.campaign_smtp_accounts = [{ campaign_id: 'camp-1', smtp_account_id: 'a', priority: 0 }, { campaign_id: 'camp-1', smtp_account_id: 'b', priority: 1 }];
  world.campaigns = [{ id: 'camp-1', user_id: USER, smtp_account_id: null }];
  world.campaign_activities = [];
  world.campaign_steps = [{ id: 'step-1', thread_mode: null }];
  const send = async () => {
    try {
      await sendCampaignEmail({ campaignId: 'camp-1', campaignContactId: 'cc-1', contactId: 'c-1', stepId: 'step-1', to: 'x@prospect.com', subject: 'Hi', bodyHtml: '<p>Hi</p>', bodyText: 'Hi' } as any);
      return { err: null as any };
    } catch (err: any) { return { err }; }
  };

  const soon = new Date(Date.now() + 90_000).toISOString();
  const today = new Date().toISOString().slice(0, 10);
  world.sending_domain_pace = [{ user_id: USER, domain: 'acme.com', next_send_allowed_at: soon, day: today, sends_day: 2 }];
  let r = await send();
  is('the ticked domain between sends: the email waits for it', !!r.err?.retryAt, r.err?.message);
  is('and the unticked Gmail is not used', r.err?.smtpAccountId !== 'g');

  world.sending_domain_pace = [];
  for (const a of world.smtp_accounts) if (a.id !== 'g') a.sends_today = 40;
  r = await send();
  is('the ticked mailboxes full for today: it waits, not the Gmail', !!r.err && r.err.smtpAccountId !== 'g' && !r.err.retryAt, r.err?.message);
  for (const a of world.smtp_accounts) if (a.id !== 'g') a.sends_today = 1;

  world.campaign_smtp_accounts = [];
  for (const a of world.smtp_accounts) if (a.id !== 'g') a.sends_today = 40;
  r = await send();
  is('no mailboxes chosen: any mailbox on the account may still send', r.err?.smtpAccountId === 'g', r.err?.message);
}

console.log('\nWhere it can be changed');
{
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (f: string) => readFileSync(join(here, '../../client/src', f), 'utf8');
  is('the campaign Sending step edits it', /<DomainPaceEditor/.test(read('pages/campaigns/CampaignCreatePage.tsx')));
  is('Email accounts > Domains edits it', /<DomainPaceEditor/.test(read('pages/smtp/EmailAccountsPage.tsx')));
  is('Settings edits it', /domain_pace_enabled: domainPace/.test(read('pages/settings/SettingsPage.tsx')));
  is('every copy saves the one account setting', /settingsApi\.update/.test(read('components/mailbox/DomainPaceEditor.tsx')));
}

console.log(`\n${pass} passed, ${fail} failed`);
assert.equal(fail, 0);
process.exit(0);
