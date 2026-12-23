// Admin console — platform-owner only. Who the owner is lives on the server
// (server/src/config/admin.ts), never in the shared package or the client.

import type { PlanFeatures, PlanId } from './billing.types.js';
import type { CreditAction } from './credits.types.js';

export interface AdminUserRow {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  email_confirmed: boolean;
  plan: string;
  status: string;
}

export interface AdminStats {
  total_users: number;
  lifetime_users: number;
  paying_users: number;
  free_users: number;
  mailboxes: number;
  domains: number;
  contacts: number;
  campaigns: number;
  /** On a Stripe trial now. */
  trialing_users: number;
  /** A payment failed and Stripe is retrying. */
  past_due_users: number;
  /** Signed in during the last 7 days. */
  active_7d: number;
  /** Signed up in the last 30 days. */
  signups_30d: number;
  /** Monthly recurring revenue at list price: each active paid plan's monthly price. */
  est_mrr_usd: number;
}

export interface AdminBillingPayment {
  id: string;
  user_id: string | null;
  email: string | null;
  kind: string;
  amount_usd: number;
  stripe_ref: string;
  paid_at: string;
}

export interface AdminBillingReport {
  month: string;
  payments: AdminBillingPayment[];
  totals: { gross_usd: number; refunds_usd: number; net_usd: number; fees_usd: number; count: number };
  plan_mix: Array<{ plan: string; status: string; count: number }>;
  est_mrr_usd: number;
  /** Accounts whose last payment failed. */
  past_due: Array<{ id: string; email: string; plan: string }>;
  revenue_synced: boolean;
}

export interface AdminUsersResponse {
  users: AdminUserRow[];
  total: number;
}

/* ─── The admin backend: accounts ─────────────────────────────────────── */

/** One row of GET /admin/accounts. Money is this month unless it says lifetime. */
export interface AdminAccountRow {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  email_confirmed: boolean;
  plan: string;
  status: string;
  /** The plan the account is actually on, after status (a past_due Growth is Free). */
  effective_plan: string;
  suspended: boolean;
  has_stripe: boolean;
  /** Credits charged this month, net of refunds. */
  credits_used: number;
  /** This month's allowance; 0 while suspended. */
  credit_allowance: number;
  /** True when the allowance was set by hand rather than coming from the plan. */
  custom_allowance: boolean;
  cost_usd: number;
  revenue_usd: number;
  profit_usd: number;
  lifetime_revenue_usd: number;
  lifetime_profit_usd: number;
  losing: boolean;
}

export interface AdminAccountsResponse {
  month: string;
  accounts: AdminAccountRow[];
  /** False until migration 101 is run: suspension, notes and the log need it. */
  controls_ready: boolean;
}

export interface AdminMonthRow {
  month: string;
  credits_used: number;
  provider_credits: number;
  cost_usd: number;
  revenue_usd: number;
  fees_usd: number;
  profit_usd: number;
}

export interface AdminLedgerRow {
  id: string;
  delta: number;
  kind: string;
  bucket: string;
  action: string | null;
  reason: string | null;
  created_at: string;
}

export interface AdminProviderCall {
  id: string;
  action: string;
  endpoint: string;
  provider_credits: number;
  cost_usd: number;
  created_at: string;
}

export interface AdminPaymentRow {
  id: string;
  kind: string;
  amount_usd: number;
  currency: string;
  stripe_ref: string;
  paid_at: string;
}

export interface AdminAuditEntry {
  id: string;
  actor_email: string;
  action: string;
  target_user_id: string | null;
  target_email: string | null;
  details: Record<string, any>;
  created_at: string;
}

/** GET /admin/accounts/:id */
export interface AdminStripeSummary {
  status: string;
  price_usd: number | null;
  interval: string | null;
  cancel_at_period_end: boolean;
  cancel_at: string | null;
  trial_end: string | null;
  current_period_end: string | null;
  discount: string | null;
  /** Credit on their Stripe balance, taken off their next invoices. */
  balance_usd: number;
}

export interface AdminAccountDetail {
  account: AdminAccountRow;
  subscription: {
    plan: string;
    status: string;
    trial_ends_at: string | null;
    current_period_end: string | null;
    stripe_customer_id: string | null;
    stripe_subscription_id: string | null;
    credit_allowance: number | null;
  } | null;
  controls: {
    suspended_at: string | null;
    suspended_reason: string | null;
    note: string | null;
    /** Set when the owner signed them out everywhere (migration 102). */
    sessions_revoked_at: string | null;
    /** While set, nothing of theirs sends (migration 102). */
    sending_paused_at: string | null;
    /** The owner's limits and switches over the plan's (migration 102). */
    overrides: AccountOverrides;
  };
  /** The plan's own limits, before this account's overrides. */
  plan_limits: { maxInboxes: number; emailsPerMonth: number; features: PlanFeatures };
  /** What Stripe says right now, when they have a subscription there and Stripe answered. */
  stripe: AdminStripeSummary | null;
  /** Running or scheduled campaigns. */
  live_campaigns: number;
  credits: {
    allowance: number;
    used: number;
    plan_remaining: number;
    /** Bonus credits: granted by hand (or bought before packs were withdrawn). Never expire. */
    bonus: number;
    remaining: number;
    resets_at: string;
  };
  emails: { sent: number; limit: number; inboxes: number; inbox_limit: number };
  totals: {
    lifetime_revenue_usd: number;
    lifetime_cost_usd: number;
    lifetime_fees_usd: number;
    lifetime_profit_usd: number;
    lifetime_credits_used: number;
  };
  /** Newest month first, six months. */
  months: AdminMonthRow[];
  ledger: AdminLedgerRow[];
  calls: AdminProviderCall[];
  payments: AdminPaymentRow[];
  resources: { mailboxes: number; domains: number; contacts: number; campaigns: number };
  /** Their AI use over the last 30 days (migration 123); ready is false before it. */
  ai: AdminAccountAi;
  audit: AdminAuditEntry[];
  controls_ready: boolean;
}

export interface AdminAccountAi {
  ready: boolean;
  days: number;
  calls: number;
  failed: number;
  tokens: number;
  cost_usd: number;
  by_feature: Array<{ feature: string; calls: number; tokens: number; cost_usd: number }>;
}

/** POST /admin/accounts/:id/{plan,allowance,credits,suspend,unsuspend,note} */
export interface AdminPlanChange { plan: string; status?: string }
export interface AdminAllowanceChange { credit_allowance: number | null }
export interface AdminCreditAdjustment { amount: number; note: string }
export interface AdminSuspend { reason?: string }
export interface AdminNote { note: string }

export interface AdminAuditResponse {
  entries: AdminAuditEntry[];
  controls_ready: boolean;
  /** More entries are older than the last one here: ask again with before=<its created_at>. */
  has_more?: boolean;
}

/* ─── Platform settings: changed by the owners without a deploy ────────── */

export type SignupMode = 'open' | 'invite' | 'closed';

/** One plan's numbers as the owners have set them; anything left out is the plan's default. */
export interface PlanOverride {
  maxInboxes?: number;
  emailsPerMonth?: number;
  prospectCredits?: number;
}

export interface Announcement {
  /** Changes whenever the text does, so a dismissed banner comes back for a new one. */
  id: string;
  text: string;
  tone: 'info' | 'warn';
  link_url?: string | null;
  link_label?: string | null;
}

/** Where Sincerely's own apps live on Zapier, Make and n8n (invite links while they are private). */
export type AppLinkId = 'zapier' | 'make' | 'n8n';
export type AppLinks = Partial<Record<AppLinkId, string>>;
export const APP_LINK_HOSTS: Record<AppLinkId, RegExp> = {
  zapier: /^https:\/\/([a-z0-9-]+\.)*zapier\.com\//i,
  make: /^https:\/\/([a-z0-9-]+\.)*make\.com\//i,
  n8n: /^https:\/\/([a-z0-9-]+\.)*(n8n\.io|npmjs\.com)\//i,
};

export interface PlatformSettings {
  plans: Partial<Record<PlanId, PlanOverride>>;
  credit_prices: Partial<Record<CreditAction, number>>;
  signups: { mode: SignupMode; allow: string[] };
  announcement: Announcement | null;
  /** While set, nothing sends on the whole platform. */
  kill_switch: { reason: string; at: string; by: string } | null;
  app_links: AppLinks;
  /** Parts of the platform the owners have turned off for everyone. A key that is present is off. */
  switches: PlatformSwitches;
  /** What running the business costs each month outside per-use providers (hosting, tools). */
  fixed_costs: FixedCost[];
}

/* Platform switches: one part of the product off for every account at once,
   without a deploy. Absent means on. */
export type PlatformSwitchId = 'ai' | 'prospecting' | 'warmup' | 'public_api';

export interface PlatformSwitchDef {
  id: PlatformSwitchId;
  label: string;
  /** What stops while it is off, in the owners' terms. */
  off: string;
}

export const PLATFORM_SWITCHES: PlatformSwitchDef[] = [
  { id: 'ai', label: 'AI writing and reply reading', off: 'No model is called. Replies are sorted by keyword rules and nothing is drafted by AI.' },
  { id: 'prospecting', label: 'Paid data lookups (Icypeas)', off: 'People and company searches, email finding, Enrich and deep checks are refused, so nothing costs Icypeas credits.' },
  { id: 'warmup', label: 'Warm-up network', off: 'No warm-up email is sent or engaged with. Campaign sending is not affected.' },
  { id: 'public_api', label: 'Public API', off: 'Every API key call (Zapier, Make, n8n, scripts) is answered with 503 until it is back on.' },
];

export type PlatformSwitches = Partial<Record<PlatformSwitchId, { reason: string; at: string; by: string }>>;

export interface FixedCost {
  name: string;
  usd_month: number;
}

/** GET /admin/settings: what is set, beside the defaults it overrides. */
export interface AdminSettingsResponse {
  settings: PlatformSettings;
  defaults: { plans: Record<PlanId, PlanOverride & { name: string }>; credit_prices: Record<CreditAction, number> };
  ready: boolean;
  updated: Partial<Record<keyof PlatformSettings, { by: string | null; at: string }>>;
}

/** GET /api/platform: what the app needs before anyone signs in. */
export interface PublicPlatformInfo {
  signups: SignupMode;
  announcement: Announcement | null;
  app_links: AppLinks;
  credit_prices: Record<CreditAction, number>;
  plans: Record<PlanId, Required<PlanOverride>>;
}

/** Per-account limits and feature switches over the plan's. */
export interface AccountOverrides {
  limits: { maxInboxes?: number; emailsPerMonth?: number };
  features: Partial<Record<keyof PlanFeatures, boolean>>;
}

/* ─── Sending and safety, across every account ─────────────────────────── */

export interface AdminMailboxRow {
  id: string;
  user_id: string;
  email: string;
  owner_email: string | null;
  is_active: boolean;
  is_verified: boolean;
  autopilot_state: string | null;
  sent: number;
  bounced: number;
  complained: number;
  bounce_rate: number;
  complaint_rate: number;
  flagged: boolean;
}

export interface AdminDomainRow {
  id: string;
  user_id: string;
  domain: string;
  owner_email: string | null;
  spf_ok: boolean | null;
  dkim_ok: boolean | null;
  dmarc_ok: boolean | null;
  last_checked_at: string | null;
}

export interface AdminRiskyAccount {
  id: string;
  email: string;
  sent: number;
  bounce_rate: number;
  complaint_rate: number;
  reasons: string[];
  held: boolean;
}

export interface AdminSendingReport {
  days: number;
  totals: { sent: number; bounced: number; complained: number; bounce_rate: number; complaint_rate: number; mailboxes: number; paused_mailboxes: number };
  mailboxes: AdminMailboxRow[];
  domains: AdminDomainRow[];
  risky: AdminRiskyAccount[];
  kill_switch: PlatformSettings['kill_switch'];
  /** Thresholds a mailbox or account is flagged at, as fractions. */
  thresholds: { bounce: number; complaint: number; min_sent: number };
}

/* ─── Insights, alerts and bulk actions ─────────────────────────────────── */

export interface AdminInsightsMonth {
  month: string;
  signups: number;
  /** Accounts that sent at least one email that month. */
  active_senders: number;
  /** Money in that month, refunds taken off. */
  revenue_usd: number;
  /** Accounts that paid for a subscription that month. */
  payers: number;
  /** Paid the month before, not this month, and no longer subscribed. Null for the month still running. */
  churned: number | null;
  /** Trials that ended that month, and how many of them went on to pay. */
  trials_ended: number;
  trials_converted: number;
}

export interface AdminInsights {
  months: AdminInsightsMonth[];
  est_mrr_usd: number;
  top_cost: Array<{ user_id: string; email: string; plan: string; cost_usd: number; revenue_usd: number; profit_usd: number }>;
  provider_balance: { credits: number | null; low: boolean; note: string | null };
}

export type AdminAlertKind = 'icypeas_low' | 'payment_failed' | 'risky_sending' | 'new_paying';

export interface AdminAlertSettings {
  enabled: Record<AdminAlertKind, boolean>;
  /** When each kind last emailed, so the owners are told once, not every half hour. */
  last_sent: Partial<Record<AdminAlertKind, string>>;
}

export type AdminBulkAction = 'hold_sending' | 'release_sending' | 'pause_campaigns' | 'give_credits' | 'suspend' | 'unsuspend';

export interface AdminBulkResult {
  done: number;
  failed: Array<{ id: string; email: string | null; error: string }>;
}

/* ─── Costs: what running the business costs, beside what it brings in ── */

export interface AdminCostDay {
  day: string;
  revenue_usd: number;
  icypeas_usd: number;
  ai_usd: number;
  ai_calls: number;
  ai_failed: number;
}

export interface AdminCostsReport {
  days: number;
  from: string;
  /** False until migration 123 is run: AI calls are not recorded yet. */
  ai_ready: boolean;
  totals: {
    revenue_usd: number;
    stripe_fees_usd: number;
    icypeas_usd: number;
    icypeas_credits: number;
    ai_usd: number;
    ai_calls: number;
    ai_failed: number;
    ai_tokens: number;
    /** AI calls no account could be put against (before attribution, or platform work). */
    ai_unattributed: number;
    /** The fixed monthly costs, prorated to the period. */
    fixed_usd: number;
    profit_usd: number;
    margin: number | null;
  };
  daily: AdminCostDay[];
  icypeas_by_action: Array<{ action: string; calls: number; credits: number; cost_usd: number }>;
  ai_by_feature: Array<{ feature: string; calls: number; failed: number; tokens: number; cost_usd: number }>;
  top_accounts: Array<{ user_id: string; email: string; icypeas_usd: number; ai_calls: number; ai_usd: number; revenue_usd: number }>;
  fixed_costs: FixedCost[];
  ai_engine: { provider: string | null; model: string | null; usd_per_mtok_in: number; usd_per_mtok_out: number; daily_limit: number | null; today_calls: number };
}

/* ─── System: is every part of the platform up, from the owners' side ──── */

export type AdminServiceState = 'ok' | 'warn' | 'down' | 'off';

export interface AdminServiceRow {
  id: string;
  name: string;
  state: AdminServiceState;
  detail: string;
}

export interface AdminJobRow {
  id: string;
  label: string;
  what: string;
  every_ms: number;
  health: 'ok' | 'late' | 'stalled' | 'never' | 'failing';
  last_ok_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  duration_ms: number | null;
}

export interface AdminSystemReport {
  checked_at: string;
  uptime_s: number;
  version: string | null;
  services: AdminServiceRow[];
  jobs: AdminJobRow[];
  heartbeats_persisted: boolean;
  queue: { due_now: number; running_campaigns: number; active_mailboxes: number };
  ai: { calls: number; failed: number; last_ok_at: string | null; last_error: string | null; last_error_at: string | null; since: string };
  switches: PlatformSwitches;
  kill_switch: PlatformSettings['kill_switch'];
  config_problems: string[];
}

/* ─── Coupons: promotion codes people type at Stripe checkout ─────────── */

export type AdminCouponDuration = 'once' | 'repeating' | 'forever';

export interface AdminCoupon {
  /** The Stripe promotion code id (promo_...). */
  id: string;
  code: string;
  active: boolean;
  percent_off: number | null;
  amount_off_usd: number | null;
  duration: AdminCouponDuration;
  duration_in_months: number | null;
  max_redemptions: number | null;
  times_redeemed: number;
  expires_at: string | null;
  first_time_only: boolean;
  created_at: string;
}

export interface AdminCouponsResponse {
  /** False when Stripe is not set up on the server. */
  configured: boolean;
  coupons: AdminCoupon[];
}

/** POST /admin/coupons */
export interface AdminCouponInput {
  code: string;
  kind: 'percent' | 'amount';
  /** A percentage (1-100) or US dollars off. */
  value: number;
  duration: AdminCouponDuration;
  /** For 'repeating': how many months. */
  months?: number | null;
  max_redemptions?: number | null;
  /** YYYY-MM-DD: the last day it can be used. */
  expires_on?: string | null;
  first_time_only?: boolean;
}

/* ─── Broadcasts: one email from the owners to many accounts ───────────── */

/** "everyone", or segment ids joined with "+": see broadcast-audience. */
export type AdminBroadcastAudience = string;
/** An update can be turned off by the account; a service notice cannot. */
export type AdminBroadcastKind = 'update' | 'service';
export type AdminBroadcastStatus = 'sending' | 'sent' | 'failed' | 'stopped' | 'interrupted';

/** The line under every broadcast saying why it came. The preview shows the same one. */
export const BROADCAST_FOOTER: Record<AdminBroadcastKind, string> = {
  update: 'You get this because you have a Sincerely account. Turn product updates off in Settings, Notifications.',
  service: 'A notice about the Sincerely service, sent to every account it affects.',
};

export interface AdminBroadcast {
  id: string;
  subject: string;
  body: string;
  audience: AdminBroadcastAudience;
  kind: AdminBroadcastKind;
  status: AdminBroadcastStatus;
  recipients: number;
  sent: number;
  failed: number;
  /** Turned product updates off, so not sent. */
  skipped: number;
  sent_by: string;
  from_address: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface AdminBroadcastsResponse {
  /** False until migration 124 is run. */
  ready: boolean;
  /** The mailbox broadcasts go from: the signed-in owner's first connected one. */
  from: string | null;
  /** Whether Relay has a model to write with right now. */
  ai: boolean;
  broadcasts: AdminBroadcast[];
}

export interface AdminBroadcastInput {
  subject: string;
  body: string;
  audience: AdminBroadcastAudience;
  kind: AdminBroadcastKind;
}

export interface AdminBroadcastPreview {
  recipients: number;
  /** Turned product updates off (updates only). */
  skipped: number;
  sample: string[];
  /** How many accounts each segment holds on its own, by id. */
  counts: Record<string, number>;
}

/** Ask Relay for a broadcast, or for a change to the one being written. */
export interface AdminBroadcastWriteInput {
  /** What to write, or what to change. */
  ask: string;
  kind: AdminBroadcastKind;
  audience: AdminBroadcastAudience;
  /** The email as it stands, when this is a change to it. */
  draft?: { subject: string; body: string } | null;
}

export interface AdminBroadcastWritten {
  subject: string;
  body: string;
  /** The group the ask named, or null when it named none. */
  audience: AdminBroadcastAudience | null;
  /** What Relay had to leave out or is unsure of, for the owner to settle. */
  check: string[];
}
