/* ═══════════════════════════════════════════════════════════════════════
   Sending-domain pace (migration 122).

   Each mailbox waits its own gap between campaign sends (089). That
   protects the address, not the domain: three mailboxes on acme.com, each
   politely sending every few minutes, are still acme.com sending about
   once a minute, and receiving providers keep a reputation for the domain
   as well as for each address. So every mailbox on one sending domain
   also shares one gap and one daily cap.

   The database enforces it, inside the same lock each send takes on its
   mailbox (reserve_warmup_send). This file holds the defaults, the limits
   a setting is clamped to, and the read the server uses to explain a wait
   ("pausing between sends") instead of calling it "out of capacity".

   Consumer domains are exempt: gmail.com is millions of unrelated senders.
   The list must match sending_domain_is_consumer() in 122 exactly; the
   sendingdomain check compares them.
   ═══════════════════════════════════════════════════════════════════════ */

export const SENDER_CONSUMER_DOMAINS: readonly string[] = [
  'gmail.com', 'googlemail.com',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'outlook.co.uk', 'hotmail.co.uk', 'live.co.uk',
  'yahoo.com', 'yahoo.co.uk', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com', 'pm.me',
  'gmx.com', 'gmx.net', 'gmx.de', 'mail.com', 'zoho.com', 'yandex.com',
];

const CONSUMER = new Set(SENDER_CONSUMER_DOMAINS);

export interface DomainPaceSettings {
  enabled: boolean;
  gap_min_seconds: number;
  gap_max_seconds: number;
  /** Campaign emails per sending domain per UTC day. 0 = no cap. */
  daily_limit: number;
}

/**
 * On, one to three minutes, 150 a day.
 *
 * The gap averages two minutes, so a domain sends at most about thirty an
 * hour however many mailboxes sit on it. 150 a day is three mailboxes at
 * the recommended 40-50 each, the ceiling most deliverability guidance
 * puts on one cold-sending domain; one mailbox never reaches it.
 */
export const DOMAIN_PACE_DEFAULTS: DomainPaceSettings = {
  enabled: true,
  gap_min_seconds: 60,
  gap_max_seconds: 180,
  daily_limit: 150,
};

export const DOMAIN_GAP_MAX_SECONDS = 3600;
export const DOMAIN_DAILY_LIMIT_MAX = 100000;

/** The sending domain of a mailbox address, lower-cased; '' when there is none. */
export function sendingDomainOf(email: string | null | undefined): string {
  if (!email || typeof email !== 'string') return '';
  const at = email.indexOf('@');
  if (at === -1) return '';
  return email.slice(at + 1).split('@')[0].trim().toLowerCase();
}

/** Is this domain paced as one sender? Consumer providers are not. */
export function isPacedSendingDomain(domain: string): boolean {
  return !!domain && !CONSUMER.has(domain);
}

/**
 * A setting as typed, made safe to save: whole seconds, min <= max, inside
 * the database's limits. Clamped rather than refused, like the other dials.
 */
export function normalizeDomainPace(input: Partial<Record<string, unknown>>): Partial<{
  domain_pace_enabled: boolean;
  domain_gap_min_seconds: number;
  domain_gap_max_seconds: number;
  domain_daily_limit: number;
}> {
  const out: Record<string, any> = {};
  const clampGap = (v: unknown, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(DOMAIN_GAP_MAX_SECONDS, Math.max(0, Math.round(n))) : fallback;
  };
  if ('domain_pace_enabled' in input) out.domain_pace_enabled = input.domain_pace_enabled !== false;
  const hasMin = 'domain_gap_min_seconds' in input;
  const hasMax = 'domain_gap_max_seconds' in input;
  if (hasMin || hasMax) {
    const min = clampGap(input.domain_gap_min_seconds, DOMAIN_PACE_DEFAULTS.gap_min_seconds);
    const max = clampGap(input.domain_gap_max_seconds, DOMAIN_PACE_DEFAULTS.gap_max_seconds);
    // Saved as a pair so the database's min <= max check always holds.
    out.domain_gap_min_seconds = Math.min(min, max);
    out.domain_gap_max_seconds = Math.max(min, max);
  }
  if ('domain_daily_limit' in input) {
    const n = Number(input.domain_daily_limit);
    out.domain_daily_limit = Number.isFinite(n)
      ? Math.min(DOMAIN_DAILY_LIMIT_MAX, Math.max(0, Math.round(n)))
      : DOMAIN_PACE_DEFAULTS.daily_limit;
  }
  return out;
}

export interface DomainPaceRow {
  domain: string;
  next_send_allowed_at: string | null;
  /** YYYY-MM-DD, UTC. */
  day: string | null;
  sends_day: number | null;
}

export interface DomainPaceBlock {
  /** The domain has used today's cap: wait for tomorrow, not minutes. */
  capped: boolean;
  /** The domain is inside its gap until this moment. */
  spaced_until: string | null;
}

/**
 * Whether a mailbox's domain lets it send now, read the same way the
 * database decides it. Used to explain a refusal, never to grant a send.
 */
export function domainPaceBlock(
  email: string | null | undefined,
  settings: DomainPaceSettings,
  rows: Map<string, DomainPaceRow>,
  now: Date = new Date(),
): DomainPaceBlock {
  const free: DomainPaceBlock = { capped: false, spaced_until: null };
  if (!settings.enabled) return free;
  const domain = sendingDomainOf(email);
  if (!isPacedSendingDomain(domain)) return free;
  const row = rows.get(domain);
  if (!row) return free;
  const today = now.toISOString().slice(0, 10);
  const sends = row.day === today ? Number(row.sends_day) || 0 : 0;
  if (settings.daily_limit > 0 && sends >= settings.daily_limit) return { capped: true, spaced_until: null };
  if (row.next_send_allowed_at && new Date(row.next_send_allowed_at).getTime() > now.getTime()) {
    return { capped: false, spaced_until: row.next_send_allowed_at };
  }
  return free;
}

/** The settings row's columns, read with the defaults behind them. */
export function domainPaceFromSettings(row: Record<string, any> | null | undefined): DomainPaceSettings {
  const num = (v: unknown, d: number) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? d : Number(v));
  return {
    enabled: row?.domain_pace_enabled === undefined || row?.domain_pace_enabled === null
      ? DOMAIN_PACE_DEFAULTS.enabled : row.domain_pace_enabled !== false,
    gap_min_seconds: num(row?.domain_gap_min_seconds, DOMAIN_PACE_DEFAULTS.gap_min_seconds),
    gap_max_seconds: num(row?.domain_gap_max_seconds, DOMAIN_PACE_DEFAULTS.gap_max_seconds),
    daily_limit: num(row?.domain_daily_limit, DOMAIN_PACE_DEFAULTS.daily_limit),
  };
}
