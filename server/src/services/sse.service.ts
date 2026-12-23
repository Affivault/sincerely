import { supabaseAdmin } from '../config/supabase.js';
import type { SmtpAccount, SmtpAccountHealthSummary, SseSelectionResult } from '@lemlist/shared';
import { autopilotAllowance } from '@lemlist/shared';
import { AppError } from '../middleware/error.middleware.js';
import { fetchAllPages } from '../utils/batch.js';
import { loadDomainPace } from './sender-domain-pace.service.js';

/**
 * SSE - Smart-Sharding Engine
 * Intelligently distributes email volume across sender accounts
 * to maximize inbox placement and protect sender reputation.
 */

const HEALTH_WEIGHT = 0.6;
const UTILIZATION_WEIGHT = 0.4;

/** A failed read: the send path puts the contact back until `retryAt` instead of failing them. */
function retryLater(message: string): Error {
  const err: any = new AppError(`Could not read ${message}`, 500);
  err.retryAt = new Date(Date.now() + 10 * 60_000).toISOString();
  console.warn(`[SSE] ${err.message}`);
  return err;
}

/**
 * Select the best SMTP account for sending the next email in a campaign.
 * Uses a scoring algorithm based on health score and current utilization.
 *
 * Pass `reserve: true` when the caller is about to actually send — this
 * atomically claims the winning account's warm-up/ramp slot before
 * returning it, so a concurrent processDueSteps() run can't also pick it.
 * Leave it false (the default) for read-only previews like the dashboard's
 * "which account would be used next" endpoint — reserving there would burn
 * real ramp capacity every time someone just looks at the page.
 */
export async function selectBestSender(
  userId: string,
  campaignId: string,
  reserve = false
): Promise<SseSelectionResult> {
  // First try campaign-specific SMTP pool
  const { data: poolAccounts, error: poolError } = await supabaseAdmin
    .from('campaign_smtp_accounts')
    .select('smtp_account_id, priority')
    .eq('campaign_id', campaignId);

  // No rows means "any mailbox", so a failed read must not look like none.
  if (poolError) throw retryLater(`campaign mailboxes: ${poolError.message}`);

  let accountIds: string[] | null = null;
  if (poolAccounts && poolAccounts.length > 0) {
    accountIds = poolAccounts.map((p: any) => p.smtp_account_id);
  }

  // Query available accounts
  let query = supabaseAdmin
    .from('smtp_accounts')
    .select('*')
    .eq('user_id', userId)
    .eq('is_active', true)
    .eq('is_verified', true)
    // A seed mailbox receives placement probes and never sends.
    .eq('is_seed', false);

  if (accountIds) {
    query = query.in('id', accountIds);
  }

  const { data: accounts, error } = await query;
  if (error) throw retryLater(`mailboxes: ${error.message}`);

  if (!accounts || accounts.length === 0) {
    return {
      account: null,
      reason: 'No active, verified SMTP accounts found',
      all_exhausted: true,
    };
  }

  // Filter accounts that still have capacity (limit=0 means unlimited).
  // While a mailbox is warming up, its cap is the ramped allowance, not the
  // full daily limit — this is what protects a new inbox's reputation. The
  // autopilot then takes its share: nothing while a mailbox rests, a part
  // of it while slowed or recovering, so the rest moves to healthy ones.
  const now = new Date();
  const allowed = accounts.filter((a: SmtpAccount) => autopilotAllowance(a, now).sendable);
  const withRoom = allowed.filter((a: SmtpAccount) => {
    const limit = autopilotAllowance(a, now).limit;
    return limit === 0 || a.sends_today < limit;
  });
  /*
   * The sending domain's pace (122): every mailbox on one domain shares a
   * gap and a daily cap. A domain at its cap is out for today like a full
   * mailbox; a domain inside its gap is waited for like a mailbox's own.
   */
  const pace = await loadDomainPace(userId);
  const available = withRoom.filter((a: SmtpAccount) => !pace.block(a.email_address, now).capped);

  if (available.length === 0) {
    const resting = accounts.length - allowed.length;
    return {
      account: null,
      reason: resting === accounts.length
        ? 'Every mailbox this campaign can use is resting after bounces. Sending resumes as soon as one comes back.'
        : withRoom.length > 0
          ? `Every sending domain this campaign can use has sent its ${pace.settings.daily_limit} emails for today (Settings > Sending domain pace).`
          : 'All accounts have reached their daily sending limit',
      all_exhausted: true,
    };
  }

  /*
   * Between sends. A mailbox with room today may still be inside the gap
   * it waits between campaign emails (migration 089). That is not "out of
   * capacity" - the caller holds the contact until the earliest one is
   * free, minutes away, instead of an hour.
   */
  const readyAt = (a: SmtpAccount): number => Math.max(
    a.next_send_allowed_at ? new Date(a.next_send_allowed_at).getTime() : 0,
    (() => { const u = pace.block(a.email_address, now).spaced_until; return u ? new Date(u).getTime() : 0; })(),
  );
  const ready = available.filter((a: SmtpAccount) => readyAt(a) <= now.getTime());
  if (ready.length === 0) {
    const soonest = available
      .map(readyAt)
      .reduce((m: number, t: number) => Math.min(m, t), Infinity);
    return {
      account: null,
      reason: 'Every mailbox with room today is pausing between sends, or its sending domain is.',
      all_exhausted: false,
      spaced_until: new Date(soonest).toISOString(),
    };
  }

  // Score each account: higher is better
  const scored = ready.map((a: SmtpAccount) => {
    const limit = autopilotAllowance(a, now).limit;
    const healthComponent = a.health_score * HEALTH_WEIGHT;
    // limit=0 means unlimited — treat as fully available (100% capacity remaining)
    const utilizationComponent = (limit === 0 ? 100 : (1 - a.sends_today / limit) * 100) * UTILIZATION_WEIGHT;
    const score = healthComponent + utilizationComponent;
    return { account: a, score };
  });

  // Sort by score descending and pick the best.
  scored.sort((a, b) => b.score - a.score);

  if (!reserve) {
    const best = scored[0];
    return {
      account: best.account,
      reason: `Selected ${best.account.label} (score: ${best.score.toFixed(1)}, health: ${best.account.health_score}, utilization: ${best.account.sends_today}/${autopilotAllowance(best.account, now).limit})`,
      all_exhausted: false,
    };
  }

  // Caller is about to send: try to atomically reserve a slot on each
  // candidate, best first. The filter above is just a snapshot — a
  // concurrent processDueSteps() run (worker tick racing a launch()-
  // triggered call) can exhaust the same account's ramp allowance between
  // the read and the reserve, so fall through to the next-best candidate on
  // a lost race instead of over-sending on the account the snapshot said was fine.
  for (const candidate of scored) {
    const limit = autopilotAllowance(candidate.account, now).limit;
    if (!(await reserveWarmupSend(candidate.account.id, limit))) continue;
    return {
      account: candidate.account,
      reason: `Selected ${candidate.account.label} (score: ${candidate.score.toFixed(1)}, health: ${candidate.account.health_score}, utilization: ${candidate.account.sends_today}/${limit})`,
      all_exhausted: false,
    };
  }

  return {
    account: null,
    reason: 'All accounts have reached their daily sending limit',
    all_exhausted: true,
  };
}

/**
 * Atomically reserve one warm-up/daily send slot on an SMTP account. Returns
 * true and increments sends_today if within the allowance (limit<=0 means
 * unlimited), false if it would exceed it or the account no longer exists.
 * Use this at selection time, before the SMTP send, and refund with
 * refundWarmupSend() if the send doesn't actually happen.
 */
export async function reserveWarmupSend(accountId: string, limit: number): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('reserve_warmup_send', {
    p_account_id: accountId,
    p_limit: limit,
  });
  if (!error) return data === true;
  // Fail closed if the atomic RPC is missing (e.g. migration 036 not
  // applied) rather than falling back to a check+increment that concurrent
  // sends could race past the ramp cap.
  console.error(`[SSE] reserve_warmup_send RPC unavailable, denying send: ${error.message}`);
  return false;
}

/** Return a warm-up slot reserved via reserveWarmupSend() that wasn't used (the send failed). */
export async function refundWarmupSend(accountId: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc('refund_warmup_send', { p_account_id: accountId });
  if (error) {
    console.error(`[SSE] Failed to refund warm-up send for ${accountId}:`, error.message);
  }
}

/**
 * Record a successful send - increment counters and update health.
 *
 * @param alreadyReserved Pass true when the caller already atomically
 *   reserved this send's sends_today slot via reserveWarmupSend() (the
 *   internal campaign-send pipeline does, at selection time) — incrementing
 *   it again here would double-count that send against the ramp cap. The
 *   public "record an external send" API route does NOT reserve first, so
 *   it leaves this false and gets the original increment-both behavior.
 */
export async function recordSend(accountId: string, alreadyReserved = false): Promise<void> {
  try {
    // supabase-js reports a failed RPC in `error` rather than by throwing,
    // so the fallback below was unreachable: a missing function meant the
    // counters silently never moved. Throw it so the fallback runs.
    const total = await supabaseAdmin.rpc('increment_field', {
      table_name: 'smtp_accounts',
      field_name: 'total_sent',
      row_id: accountId,
    });
    if (total.error) throw total.error;
    if (!alreadyReserved) {
      const today = await supabaseAdmin.rpc('increment_field', {
        table_name: 'smtp_accounts',
        field_name: 'sends_today',
        row_id: accountId,
      });
      if (today.error) throw today.error;
    }
  } catch {
    // Fallback: direct update if RPC doesn't exist
    try {
      const { data } = await supabaseAdmin
        .from('smtp_accounts')
        .select('sends_today, total_sent')
        .eq('id', accountId)
        .maybeSingle();
      if (data) {
        await supabaseAdmin
          .from('smtp_accounts')
          .update({
            total_sent: data.total_sent + 1,
            ...(!alreadyReserved ? { sends_today: data.sends_today + 1 } : {}),
          })
          .eq('id', accountId);
      }
    } catch (fallbackErr: any) {
      console.error(`[SSE] Failed to record send for account ${accountId}:`, fallbackErr.message);
    }
  }
}

/**
 * Record a bounce - decrement health score.
 */
export async function recordBounce(accountId: string): Promise<void> {
  // Atomically increment the bounce counter (mirrors recordSend's RPC approach)
  const { error: bouncedErr } = await supabaseAdmin.rpc('increment_field', {
    table_name: 'smtp_accounts',
    field_name: 'total_bounced',
    row_id: accountId,
  });
  // RPC not available — fall back to a manual update below.
  const rpcSucceeded = !bouncedErr;

  // Atomic clamped decrement (GREATEST(0, score-5)) via adjust_health_score:
  // a single UPDATE per account, so concurrent bounces on the same mailbox
  // can't race a read-then-write and lose an adjustment.
  const { error: healthErr } = await supabaseAdmin.rpc('adjust_health_score', {
    p_account_id: accountId,
    p_delta: -5,
  });
  if (healthErr) {
    console.error(`[SSE] recordBounce health-score RPC failed for ${accountId}, falling back:`, healthErr.message);
  }

  // last_bounce_at always needs a plain write; health_score/total_bounced are
  // only included here when the atomic RPCs above couldn't apply them.
  const { data, error } = await supabaseAdmin
    .from('smtp_accounts')
    .select('health_score, total_bounced')
    .eq('id', accountId)
    .single();

  if (error) {
    console.error(`[SSE] recordBounce fetch failed for ${accountId}:`, error.message);
    return;
  }

  if (data) {
    await supabaseAdmin
      .from('smtp_accounts')
      .update({
        last_bounce_at: new Date().toISOString(),
        ...(healthErr ? { health_score: Math.max(0, data.health_score - 5) } : {}),
        // Only include total_bounced in fallback — RPC already incremented it atomically
        ...(!rpcSucceeded ? { total_bounced: data.total_bounced + 1 } : {}),
      })
      .eq('id', accountId);
  }
}

/**
 * Record an open - slightly recover health score.
 */
export async function recordOpen(accountId: string): Promise<void> {
  // Atomically increment total_opened (mirrors recordSend's RPC approach to avoid
  // lost-update races when multiple opens arrive concurrently for the same account).
  const { error: openedErr } = await supabaseAdmin.rpc('increment_field', {
    table_name: 'smtp_accounts',
    field_name: 'total_opened',
    row_id: accountId,
  });
  // RPC not available — fall back to a manual update below.
  const rpcSucceeded = !openedErr;

  // Atomic clamped increment (LEAST(100, score+1)) via adjust_health_score: a
  // single UPDATE per account, so concurrent opens on the same mailbox can't
  // race a read-then-write and lose an adjustment.
  const { error: healthErr } = await supabaseAdmin.rpc('adjust_health_score', {
    p_account_id: accountId,
    p_delta: 1,
  });
  if (healthErr) {
    console.error(`[SSE] recordOpen health-score RPC failed for ${accountId}, falling back:`, healthErr.message);
  }

  if (rpcSucceeded && !healthErr) return; // both atomic RPCs applied — nothing left to do

  // Fallback path for whichever piece the atomic RPCs above couldn't handle.
  const { data, error } = await supabaseAdmin
    .from('smtp_accounts')
    .select('health_score, total_opened')
    .eq('id', accountId)
    .single();

  if (error) {
    console.error(`[SSE] recordOpen fetch failed for ${accountId}:`, error.message);
    return;
  }

  if (data) {
    await supabaseAdmin
      .from('smtp_accounts')
      .update({
        ...(healthErr ? { health_score: Math.min(100, data.health_score + 1) } : {}),
        // Only include total_opened in fallback — RPC already incremented it atomically
        ...(!rpcSucceeded ? { total_opened: data.total_opened + 1 } : {}),
      })
      .eq('id', accountId);
  }
}

/**
 * Get health summary for all accounts (for dashboard).
 */
export async function getHealthDashboard(
  userId: string
): Promise<SmtpAccountHealthSummary[]> {
  const { data: accounts } = await supabaseAdmin
    .from('smtp_accounts')
    .select('*')
    .eq('user_id', userId)
    .order('health_score', { ascending: false });

  if (!accounts) return [];

  const now = new Date();
  return accounts.map((a: SmtpAccount) => {
    const { sendable, limit } = autopilotAllowance(a, now);
    return {
      id: a.id,
      label: a.label,
      email_address: a.email_address,
      health_score: a.health_score,
      sends_today: a.sends_today,
      daily_send_limit: a.daily_send_limit,
      utilization_pct: limit > 0 ? Math.round((a.sends_today / limit) * 100) : 0,
      bounce_rate_7d: a.bounce_rate_7d,
      warmup_mode: a.warmup_mode,
      is_available: a.is_active && a.is_verified && sendable && (limit === 0 || a.sends_today < limit),
    };
  });
}

/**
 * Manage campaign SMTP pool - assign accounts to a campaign.
 */
export async function setCampaignPool(
  campaignId: string,
  accountIds: string[]
): Promise<void> {
  // An empty pool means "any verified mailbox", so a failed write must not
  // leave one behind: check both steps rather than widening the campaign.
  const unique = Array.from(new Set(accountIds));

  const { error: delErr } = await supabaseAdmin
    .from('campaign_smtp_accounts')
    .delete()
    .eq('campaign_id', campaignId);
  if (delErr) throw new AppError(delErr.message, 500);

  if (unique.length > 0) {
    const rows = unique.map((id, idx) => ({
      campaign_id: campaignId,
      smtp_account_id: id,
      priority: idx,
    }));
    const { error: insErr } = await supabaseAdmin
      .from('campaign_smtp_accounts')
      .insert(rows);
    if (insErr) throw new AppError(insErr.message, 500);
  }
}

/**
 * Get campaign SMTP pool.
 */
export async function getCampaignPool(campaignId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from('campaign_smtp_accounts')
    .select('smtp_account_id')
    .eq('campaign_id', campaignId)
    .order('priority');
  // An empty list means "any mailbox may send", so never answer one on failure.
  if (error) throw retryLater(`campaign mailboxes: ${error.message}`);

  return data?.map((r: any) => r.smtp_account_id) || [];
}

/**
 * Zero the daily counters, once per UTC day per mailbox.
 *
 * The "once" used to live only in the scheduler's memory, which starts
 * empty on every boot - so each deploy, crash or free-tier cold start reset
 * every mailbox's sends_today and warmup_sent_today in the middle of the
 * day. A mailbox that had sent its 50 at 10:00 could send another 50 after
 * a 14:00 deploy, and a warm-up ramp meant to hold a new domain to 8 a day
 * quietly became 8 per restart. The guard is the row's own
 * last_send_reset_at now, which survives a restart because it is data.
 *
 * Both counters move in the same write, so they can never disagree about
 * which day it is.
 */
export async function resetDailySendCounts(now = new Date()): Promise<number> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const { data, error } = await supabaseAdmin
    .from('smtp_accounts')
    .update({
      sends_today: 0,
      warmup_sent_today: 0,
      last_send_reset_at: now.toISOString(),
    })
    .or(`last_send_reset_at.is.null,last_send_reset_at.lt.${dayStart}`)
    .select('id');
  if (error) throw new Error(`Failed to reset daily send counts: ${error.message}`);
  return data?.length || 0;
}

/**
 * Recalculate bounce rates for all accounts using total lifetime sent/bounced counters.
 * The result is stored in bounce_rate_7d as a rolling approximation; for a true 7-day
 * rate, query campaign_activities directly filtered by occurred_at.
 */
export async function recalculateBounceRates(): Promise<void> {
  // Paged past PostgREST's 1000-row cap, and a failed read is thrown rather
  // than read as "no accounts" so the maintenance heartbeat sees it.
  const accounts = await fetchAllPages<{ id: string; total_sent: number; total_bounced: number }>((from, to) => supabaseAdmin
    .from('smtp_accounts')
    .select('id, total_sent, total_bounced')
    .order('id')
    .range(from, to));

  for (const account of accounts) {
    const bounceRate = account.total_sent > 0
      ? (account.total_bounced / account.total_sent) * 100
      : 0;

    await supabaseAdmin
      .from('smtp_accounts')
      .update({ bounce_rate_7d: Math.round(bounceRate * 10) / 10 })
      .eq('id', account.id);
  }
}
