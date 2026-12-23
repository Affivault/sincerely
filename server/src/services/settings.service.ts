import { supabaseAdmin } from '../config/supabase.js';
import { AppError } from '../middleware/error.middleware.js';
import { stripeService } from './stripe.service.js';
import type { SenderIdentity } from '@lemlist/shared';
import { invalidateGuardSettings } from './bounce-guard.service.js';
import { invalidateDomainLimit } from './domain-throttle.service.js';
import { invalidateSignalGuardSettings } from './signal-guard.service.js';
import { invalidateBlackoutDates } from './blackout.service.js';
import { normalizeBlackoutDates, isCurrency, signatureTextToHtml, normalizeDomainPace, DOMAIN_PACE_DEFAULTS } from '@lemlist/shared';

export interface UserSettings {
  id: string;
  user_id: string;
  first_name: string;
  last_name: string;
  company: string;
  job_title: string;
  timezone: string;
  email_notifications: boolean;
  campaign_alerts: boolean;
  reply_notifications: boolean;
  weekly_digest: boolean;
  /** On the 1st: last month's results, by email (services/digest). */
  monthly_results: boolean;
  /** Product-update emails from the Sincerely team (124). Service notices ignore it. */
  product_updates: boolean;
  default_signature: string;
  theme: string;
  sara_enabled: boolean;
  sara_auto_classify: boolean;
  sara_auto_execute: boolean;
  sara_confidence_threshold: number;
  sara_auto_unsubscribe: boolean;
  sara_auto_bounce: boolean;
  sara_draft_replies: boolean;
  /** What you sell, to whom, and why it works - Relay's drafts and the sequence writer start here. */
  relay_offer: string;
  relay_tone: 'friendly' | 'direct' | 'formal';
  ai_tagging_enabled: boolean;
  auto_verify_contacts: boolean;
  /** Relay auto-creates a CRM deal when a reply is interested/meeting */
  crm_auto_deals: boolean;
  /** When someone replies to one campaign, stop every other one for them. */
  stop_all_campaigns_on_reply: boolean;
  /** A positive reply pauses outreach to everyone else at that company. */
  pause_company_on_reply: boolean;
  /** Auto-pause a campaign whose bounce rate is damaging the sending domain. */
  bounce_guard_enabled: boolean;
  /** Percent. The guard also needs a minimum sample before it can act. */
  bounce_guard_threshold: number;
  /** Auto-pause a campaign whose recipients mark it as spam (091). */
  complaint_guard_enabled: boolean;
  /** Percent of sends reported as spam. Judged on the 95% lower bound, after a minimum sample. */
  complaint_guard_threshold: number;
  /** Auto-pause a campaign whose human open rate suddenly collapses (091). */
  open_guard_enabled: boolean;
  /** Percent the recent open rate has to fall below the campaign's own earlier rate. */
  open_guard_drop: number;
  /** Days nothing is sent, account-wide (091). See shared/blackout. */
  blackout_dates: string[];
  /** Most sends to one recipient company per hour. 0 = no limit. */
  domain_hourly_limit: number;
  /** Every mailbox on one sending domain shares one gap and one daily cap (122). */
  domain_pace_enabled: boolean;
  /** Random wait between two campaign emails from one sending domain, in seconds. */
  domain_gap_min_seconds: number;
  domain_gap_max_seconds: number;
  /** Campaign emails per sending domain per day. 0 = no cap. */
  domain_daily_limit: number;
  /** Prospects move to Contacts on their own when they engage (087). Off = by hand only. */
  contact_auto_promote: boolean;
  /** Which replies count: any reply from a person, only positive ones, or none. */
  contact_promote_on_reply: 'any' | 'positive' | 'off';
  /** A meeting booked or logged with them. */
  contact_promote_on_meeting: boolean;
  /** Made a lead, or added to a deal. */
  contact_promote_on_deal: boolean;
  /** Send the no-show follow-up on its own (096). Off: the app offers it instead. */
  no_show_auto_send: boolean;
  /** The follow-up's wording. Empty means the built-in one (shared/no-show). */
  no_show_subject: string;
  no_show_body: string;
  /** The account's currency (107): totals are shown in it and new deals start in it. */
  currency: string;
  created_at: string;
  updated_at: string;
}

const DEFAULTS: Omit<UserSettings, 'id' | 'user_id' | 'created_at' | 'updated_at'> = {
  first_name: '',
  last_name: '',
  company: '',
  job_title: '',
  timezone: 'America/New_York',
  email_notifications: true,
  campaign_alerts: true,
  reply_notifications: true,
  weekly_digest: false,
  monthly_results: true,
  product_updates: true,
  default_signature: '',
  theme: 'system',
  sara_enabled: true,
  sara_auto_classify: true,
  sara_auto_execute: true,
  sara_confidence_threshold: 85,
  sara_auto_unsubscribe: true,
  sara_auto_bounce: true,
  sara_draft_replies: true,
  relay_offer: '',
  relay_tone: 'friendly',
  ai_tagging_enabled: true,
  auto_verify_contacts: true,
  crm_auto_deals: true,
  // Off by default: switching it on changes when live campaigns stop, and
  // that is not a decision to make on someone's behalf.
  stop_all_campaigns_on_reply: false,
  // On by default: once somebody at a company says yes, the next cold email
  // to their colleague is the one that loses the deal. Paused, not stopped,
  // so it is one click to resume.
  pause_company_on_reply: true,
  // On by default, unlike the opt-in features above. A safety brake that
  // ships switched off protects nobody: the accounts that need it are the
  // ones that do not know they need it.
  bounce_guard_enabled: true,
  bounce_guard_threshold: 8,
  // On, for the same reason. 0.3% is the line Gmail and Yahoo publish for
  // bulk senders; past it they filter, and cold email lives well under it.
  complaint_guard_enabled: true,
  complaint_guard_threshold: 0.3,
  // A halving and more of the campaign's own open rate, not an absolute
  // floor: what is normal varies tenfold between audiences, a cliff does not.
  open_guard_enabled: true,
  open_guard_drop: 60,
  blackout_dates: [],
  // Five an hour to one organisation is unremarkable to a gateway and still
  // works through a large company over a day.
  domain_hourly_limit: 5,
  // On by default, like the other safety brakes: a mailbox's own gap does
  // not stop three mailboxes on one domain sending a burst between them.
  // See shared/sender-domain-pace for why these numbers.
  domain_pace_enabled: DOMAIN_PACE_DEFAULTS.enabled,
  domain_gap_min_seconds: DOMAIN_PACE_DEFAULTS.gap_min_seconds,
  domain_gap_max_seconds: DOMAIN_PACE_DEFAULTS.gap_max_seconds,
  domain_daily_limit: DOMAIN_PACE_DEFAULTS.daily_limit,
  // What the app did before these were settings.
  contact_auto_promote: true,
  contact_promote_on_reply: 'any',
  contact_promote_on_meeting: true,
  contact_promote_on_deal: true,
  // Off: an email that goes out by itself in the account's name is a
  // decision for the account, so the app offers to send it instead.
  no_show_auto_send: false,
  no_show_subject: '',
  no_show_body: '',
  currency: 'USD',
};

/** Columns a client may write. Everything else (id, user_id, timestamps —
 *  or any unknown key) is dropped so a crafted payload can't touch them. */
const UPDATABLE_KEYS = new Set(Object.keys(DEFAULTS));

/*
 * One retry per column that may not exist yet. Was four, which a single
 * migration adding five columns (091) would exhaust: a new account on a
 * database a step behind could then not get a settings row at all.
 */
const MAX_STRIP_ATTEMPTS = 12;

/**
 * When code ships before its migration, a write can hit a column that doesn't
 * exist yet ("column X of relation user_settings does not exist"). Strip the
 * offending key and report it so the caller can retry instead of failing the
 * whole settings save.
 */
function stripMissingColumn(errorMessage: string, obj: Record<string, any>): boolean {
  // Postgres says `column "x" ...`; PostgREST, before it ever reaches
  // Postgres, says `Could not find the 'x' column ... in the schema cache`.
  const m = /column "([a-zA-Z0-9_]+)"/.exec(errorMessage || '')
    || /the '([a-zA-Z0-9_]+)' column/.exec(errorMessage || '');
  if (m && m[1] in obj) {
    delete obj[m[1]];
    return true;
  }
  return false;
}

/* The account currency, read on every deal and lead created; cached a
   minute so an import of five hundred deals is one read, not five hundred. */
const currencyCache = new Map<string, { code: string; at: number }>();
function invalidateCurrency(userId: string): void { currencyCache.delete(userId); }

export async function accountCurrency(userId: string): Promise<string> {
  const hit = currencyCache.get(userId);
  if (hit && Date.now() - hit.at < 60_000) return hit.code;
  let code = 'USD';
  try {
    const { data } = await supabaseAdmin.from('user_settings').select('*').eq('user_id', userId).maybeSingle();
    if (data && isCurrency((data as any).currency)) code = (data as any).currency;
  } catch { /* the default is a fine answer */ }
  currencyCache.set(userId, { code, at: Date.now() });
  return code;
}

export const settingsService = {
  async get(userId: string): Promise<UserSettings> {
    const { data, error } = await supabaseAdmin
      .from('user_settings')
      .select('*')
      .eq('user_id', userId)
      .single();

    if (error && error.code === 'PGRST116') {
      // No row found — create default settings for this user. Retry with
      // fewer keys when a default targets a not-yet-migrated column.
      const row: Record<string, any> = { user_id: userId, ...DEFAULTS };
      for (let attempt = 0; attempt < MAX_STRIP_ATTEMPTS; attempt++) {
        const { data: newRow, error: insertError } = await supabaseAdmin
          .from('user_settings')
          .insert(row)
          .select('*')
          .single();
        if (!insertError) return { ...DEFAULTS, ...(newRow as any) } as UserSettings;
        if (!stripMissingColumn(insertError.message, row)) {
          throw new AppError(insertError.message, 500);
        }
      }
      throw new AppError('Failed to create settings', 500);
    }

    if (error) throw new AppError(error.message, 500);
    // Overlay defaults so not-yet-migrated columns still come back typed.
    return { ...DEFAULTS, ...(data as any) } as UserSettings;
  },

  async update(userId: string, updates: Partial<Omit<UserSettings, 'id' | 'user_id' | 'created_at' | 'updated_at'>>): Promise<UserSettings> {
    // Ensure the row exists first (upsert-like pattern)
    await settingsService.get(userId);

    // Only known settings columns may be written — a crafted payload can't
    // touch id/user_id/timestamps or anything else.
    const filtered: Record<string, any> = {};
    for (const [key, value] of Object.entries(updates as Record<string, any>)) {
      if (UPDATABLE_KEYS.has(key)) filtered[key] = value;
    }
    if ('relay_tone' in filtered && !['friendly', 'direct', 'formal'].includes(filtered.relay_tone)) {
      throw new AppError('relay_tone must be friendly, direct or formal', 400);
    }
    if ('contact_promote_on_reply' in filtered && !['any', 'positive', 'off'].includes(filtered.contact_promote_on_reply)) {
      throw new AppError('contact_promote_on_reply must be any, positive or off', 400);
    }
    for (const k of ['contact_auto_promote', 'contact_promote_on_meeting', 'contact_promote_on_deal']) {
      if (k in filtered && typeof filtered[k] !== 'boolean') throw new AppError(`${k} must be true or false`, 400);
    }
    if ('blackout_dates' in filtered) {
      if (!Array.isArray(filtered.blackout_dates)) throw new AppError('blackout_dates must be a list of dates', 400);
      filtered.blackout_dates = normalizeBlackoutDates(filtered.blackout_dates);
    }
    for (const k of ['complaint_guard_enabled', 'open_guard_enabled']) {
      if (k in filtered && typeof filtered[k] !== 'boolean') throw new AppError(`${k} must be true or false`, 400);
    }
    // Clamped rather than refused: a number typed slightly out of range is
    // somebody adjusting a dial, and the nearest sane value is what they meant.
    if ('complaint_guard_threshold' in filtered) {
      const n = Number(filtered.complaint_guard_threshold);
      filtered.complaint_guard_threshold = Number.isFinite(n) ? Math.min(5, Math.max(0.05, n)) : DEFAULTS.complaint_guard_threshold;
    }
    if ('open_guard_drop' in filtered) {
      const n = Number(filtered.open_guard_drop);
      filtered.open_guard_drop = Number.isFinite(n) ? Math.min(95, Math.max(20, Math.round(n))) : DEFAULTS.open_guard_drop;
    }
    if ('no_show_auto_send' in filtered && typeof filtered.no_show_auto_send !== 'boolean') {
      throw new AppError('no_show_auto_send must be true or false', 400);
    }
    if ('no_show_subject' in filtered) filtered.no_show_subject = String(filtered.no_show_subject ?? '').slice(0, 200);
    if ('no_show_body' in filtered) filtered.no_show_body = String(filtered.no_show_body ?? '').slice(0, 5000);
    if ('currency' in filtered) {
      const code = String(filtered.currency ?? '').toUpperCase();
      if (!isCurrency(code)) throw new AppError('That currency is not one Sincerely supports yet', 400);
      filtered.currency = code;
    }
    const wantsCurrency = 'currency' in filtered;
    if ('domain_pace_enabled' in filtered && typeof filtered.domain_pace_enabled !== 'boolean') {
      throw new AppError('domain_pace_enabled must be true or false', 400);
    }
    Object.assign(filtered, normalizeDomainPace(filtered));
    if ('relay_offer' in filtered) filtered.relay_offer = String(filtered.relay_offer ?? '').slice(0, 2000);
    if (Object.keys(filtered).length === 0) return settingsService.get(userId);

    // The name and company behind {{sender_*}} may have just changed, and so
    // may the bounce guard's threshold — both are memoised on the send path.
    invalidateSenderIdentity(userId);
    invalidateGuardSettings(userId);
    invalidateSignalGuardSettings(userId);
    invalidateBlackoutDates(userId);
    invalidateDomainLimit(userId);

    for (let attempt = 0; attempt < MAX_STRIP_ATTEMPTS; attempt++) {
      const { data, error } = await supabaseAdmin
        .from('user_settings')
        .update(filtered)
        .eq('user_id', userId)
        .select('*')
        .single();
      if (!error) {
        invalidateCurrency(userId);
        // The column is stripped when its migration has not run; saying
        // "saved" while the old currency comes back would be a lie.
        if (wantsCurrency && !('currency' in (data as any))) {
          throw new AppError('Choosing a currency needs database migration 107_account_currency.sql to be run first.', 503);
        }
        return { ...DEFAULTS, ...(data as any) } as UserSettings;
      }
      if (!stripMissingColumn(error.message, filtered) || Object.keys(filtered).length === 0) {
        if (wantsCurrency && !('currency' in filtered)) {
          throw new AppError('Choosing a currency needs database migration 107_account_currency.sql to be run first.', 503);
        }
        throw new AppError(error.message, 500);
      }
    }
    throw new AppError('Failed to update settings', 500);
  },

  async deleteAccount(userId: string): Promise<void> {
    // Block deletion for an org owner with real teammates — organizations.owner_id
    // is ON DELETE CASCADE, so deleting the owner's auth user would silently
    // dissolve the whole team's membership (and pending invites) with no
    // reassignment or warning. A solo/personal org (no other members) is fine —
    // the cascade cleans it up with nothing left to reassign.
    const { data: membership } = await supabaseAdmin
      .from('team_members')
      .select('id, org_id, role')
      .eq('user_id', userId)
      .maybeSingle();

    if (membership?.role === 'owner') {
      const { count } = await supabaseAdmin
        .from('team_members')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', membership.org_id)
        .neq('user_id', userId);
      if (count && count > 0) {
        throw new AppError(
          'You own a team with other members. Transfer ownership or remove all teammates before deleting your account.',
          400,
        );
      }
    } else if (membership) {
      // team_members.user_id is ON DELETE SET NULL (not CASCADE), so leaving it
      // to the FK would leave a permanent orphaned row — nulled user_id, stale
      // email/role — visible forever in the remaining team's member list.
      await supabaseAdmin.from('team_members').delete().eq('id', membership.id);
    }

    // Cancel any live Stripe subscription BEFORE wiping billing rows — once the
    // subscriptions row is gone the customer→user mapping is lost, and a still-
    // active Stripe subscription would keep charging someone with no account.
    try {
      await stripeService.cancelAllSubscriptionsForUser(userId);
    } catch (err: any) {
      throw new AppError(
        `Could not cancel your subscription (${err.message}). Your account was NOT deleted — ` +
          'please try again, or cancel via Manage billing first.',
        502,
      );
    }

    // Delete user settings
    await supabaseAdmin.from('user_settings').delete().eq('user_id', userId);

    // webhook_deliveries has no user_id column — must delete by endpoint_id first
    const { data: userEndpoints } = await supabaseAdmin
      .from('webhook_endpoints')
      .select('id')
      .eq('user_id', userId);
    if (userEndpoints && userEndpoints.length > 0) {
      await supabaseAdmin
        .from('webhook_deliveries')
        .delete()
        .in('endpoint_id', userEndpoints.map((e: any) => e.id));
    }

    // Delete user data from all tables (order matters for foreign keys).
    // campaign_smtp_accounts, contact_tags, list_contacts, campaign_activities,
    // campaign_contacts, and campaign_steps are all join/child tables with no
    // user_id column of their own — they cascade automatically via their
    // campaign_id/contact_id/tag_id/list_id FKs when the rows below (campaigns,
    // contacts, tags, contact_lists) are deleted, so they must NOT be queried
    // by user_id here (that query errors on every call).
    const tables = [
      // Backups first. These hold live Google Drive and Dropbox sign-ins, and
      // while one is on, every contact deleted below is queued to be copied.
      'backup_destinations',
      'backup_connections',
      'campaigns',
      'held_people',
      'import_runs',
      'sheet_syncs',
      'contact_lists',
      'saved_segments',
      'contacts',
      'tags',
      'inbox_messages',
      'smtp_accounts',
      'sending_domains',
      'email_templates',
      'sequence_templates',
      'asset_templates',
      'suppression_list',
      'warmup_emails',
      'webhook_endpoints',
      'api_keys',
      'usage_counters',
      'subscriptions',
      'deals',
      'crm_tasks',
      'crm_events',
      'prospect_credit_ledger',
      'prospect_reveals',
      // Neither has a foreign key to auth.users (added after this delete list
      // was last updated), so without an explicit delete here they survive
      // account deletion indefinitely, orphaned against a user_id that no
      // longer exists — user_integrations' config holds live third-party
      // secrets (webhook URLs, API tokens, OAuth tokens), and its deletion
      // cascades integration_activity via FK.
      'companies',
      'user_integrations',
      // Nor do these reach auth.users by themselves. What billing keeps
      // (payments, provider and AI costs) is left out on purpose.
      'mailbox_oauth',
      'crm_links',
      'crm_list_syncs',
      'crm_sync_log',
      'crm_notes',
      'leads',
      'deal_participants',
      'deal_stage_events',
      'pipeline_stages',
      'pipelines',
      'campaign_changes',
      'domain_send_counters',
      'import_run_contacts',
      'api_idempotency_keys',
      'api_request_log',
      // After everything that queues into them.
      'backup_outbox',
      'backup_tombstones',
      'backup_rows',
      'backup_snapshots',
      'backup_log',
      'backup_state',
    ];

    const failedTables: string[] = [];
    for (const table of tables) {
      const { error: deleteError } = await supabaseAdmin.from(table).delete().eq('user_id', userId);
      // A table this database never had holds nothing to delete.
      if (deleteError && /does not exist|schema cache/i.test(deleteError.message)) continue;
      if (deleteError) failedTables.push(`${table} (${deleteError.message})`);
    }

    if (failedTables.length > 0) {
      // Don't destroy the auth identity if any table failed to delete — otherwise
      // the user is told their account is gone while their data silently survives
      // with no owner left to reconcile it back to.
      throw new AppError(
        `Account deletion incomplete — failed to delete: ${failedTables.join(', ')}. ` +
          'Your login was NOT removed; please try again or contact support.',
        500,
      );
    }

    // Delete the auth user via Supabase admin
    const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (error) throw new AppError(`Failed to delete auth user: ${error.message}`, 500);
  },

  /**
   * Who the `{{sender_*}}` tags refer to.
   *
   * Read once per send, so it is memoised briefly — settings change rarely
   * and a minute of staleness on a signature name costs nothing, whereas a
   * round trip per recipient on an eight-hundred-contact campaign does.
   * Never throws: a missing settings row must not stop a campaign, it just
   * means those tags fall back to whatever the copy says after the pipe.
   */
  async senderIdentity(userId: string): Promise<SenderIdentity> {
    const cached = senderCache.get(userId);
    if (cached && cached.expires > Date.now()) return cached.value;

    let value: SenderIdentity = {};
    try {
      const { data } = await supabaseAdmin
        .from('user_settings')
        .select('first_name, last_name, company, default_signature')
        .eq('user_id', userId)
        .maybeSingle();
      if (data) {
        value = {
          name: [data.first_name, data.last_name].filter(Boolean).join(' ').trim() || null,
          company: data.company || null,
          // The account-wide signature from Settings: what {{signature}}
          // falls back to when the sending mailbox has none of its own.
          signature: signatureTextToHtml(data.default_signature) || null,
        };
      }
    } catch {
      // Fall through with an empty identity.
    }

    senderCache.set(userId, { value, expires: Date.now() + SENDER_CACHE_MS });
    return value;
  },
};

const SENDER_CACHE_MS = 60_000;
const senderCache = new Map<string, { value: SenderIdentity; expires: number }>();

/** Drop a user's memoised sender identity after they edit their profile. */
export function invalidateSenderIdentity(userId: string): void {
  senderCache.delete(userId);
}
