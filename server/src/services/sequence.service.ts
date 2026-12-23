import { supabaseAdmin } from '../config/supabase.js';
import { fireEvent } from './webhook.service.js';
import { classifyReply } from './sara.service.js';
import { sendCampaignEmail, describeSmtpError } from './email-sender.service.js';
import { suppressionService } from './suppression.service.js';
import { billingService } from './billing.service.js';
import { accountControls } from './account-controls.service.js';
import { defaultBookingLinkUrl } from './booking.service.js';
import * as sse from './sse.service.js';
import { nowInTimezone, partsInTimezone, startOfDayInTimezone, tzWallTimeToUtc } from '../utils/timezone.js';
import { renderMergeTags, personalize, previewPersonalization, SENDER_TAGS, LINK_TAGS, SAMPLE_PREVIEW_SENDER, pickSignature, type SenderIdentity } from '@lemlist/shared';
import { settingsService } from './settings.service.js';
import { guardAfterBounce } from './bounce-guard.service.js';
import * as domainThrottle from './domain-throttle.service.js';
import { providerHeldUntil } from './autopilot.service.js';
import { isLinkedinStep, inferTimezone, isBlackoutDay, normalizeLinkedinUrl, isLinkedinProfileUrl, LINKEDIN_NOTE_MAX } from '@lemlist/shared';
import { campaignBlackoutDates } from './blackout.service.js';
import { resumeAfterLiveEdit } from './live-sequence.service.js';
import { stepHasVariantB, assignVariant, classifyRejection, normalizeSendLights, lightGate, emailState } from '@lemlist/shared';
import { verifyContact } from './verification.service.js';
import { withCompanyRecord } from './company-tags.service.js';
import { classifySendFailure, stallReasonFor } from '../utils/send-failure.js';
import { isDraining } from '../utils/heartbeat.js';
import { MANUAL_PAUSE_PREFIX } from './account-pause.service.js';

/**
 * Sequence Engine Service
 *
 * Processes campaign sequences step-by-step per contact, handling:
 * - Email steps: queue for sending via BullMQ
 * - Delay steps: schedule next_send_at in the future
 * - Condition steps: evaluate if/else branch and route accordingly
 * - WebhookWait steps: pause contact until webhook received or timeout
 */

// ============================================
// Send Window & Schedule Helpers
// ============================================

/**
 * Which clock this contact's send window is measured against.
 *
 * `campaign_contacts.contact_timezone` has been in the schema since the first
 * migration and was read by nothing, so every campaign has always sent on the
 * *sender's* clock — a London-configured 09:00–17:00 window reaching a San
 * Francisco prospect at one in the morning. When the campaign opts in and we
 * managed to place the contact, their own zone is used instead.
 *
 * Falling back to the campaign timezone matters: a contact we can't place is
 * no worse off than before, whereas guessing at one would be worse.
 */
function effectiveTimezone(campaign: any, campaignContact?: any): string {
  if (campaign?.send_in_recipient_timezone && campaignContact?.contact_timezone) {
    return campaignContact.contact_timezone;
  }
  return campaign?.timezone || 'UTC';
}

/**
 * Check if current time is within the send window and active days, on
 * whichever clock applies to this contact.
 *
 * `blackout` is the account's and the campaign's closed days (091). One of
 * them shuts the whole local calendar day, even inside an overnight window
 * opened the evening before: "no email on Christmas Day" means none that
 * arrives on it, not none that starts on it.
 */
export function isWithinSendWindow(campaign: any, campaignContact?: any, blackout: readonly string[] = []): boolean {
  const tz = effectiveTimezone(campaign, campaignContact);
  const now = nowInTimezone(tz);
  if (isBlackoutDay(blackout, now.year, now.month, now.day)) return false;

  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const sendDays: string[] = campaign.send_days || ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];

  const windowStart = campaign.send_window_start || '00:00';
  const windowEnd = campaign.send_window_end || '23:59';
  const currentTime = `${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}`;

  if (windowStart <= windowEnd) {
    // Normal same-day window (e.g. 09:00–17:00): today has to be an active day.
    const todayName = dayNames[now.weekday];
    if (!sendDays.includes(todayName)) return false;
    return currentTime >= windowStart && currentTime <= windowEnd;
  }

  // Overnight window that wraps past midnight (e.g. 22:00–06:00). The early
  // hours (00:00–windowEnd) belong to the window opened on *yesterday's*
  // calendar day, so the active-day check has to look at whichever day
  // actually opened the window, not the day the clock currently reads.
  if (currentTime <= windowEnd) {
    const yesterdayName = dayNames[(now.weekday + 6) % 7];
    return sendDays.includes(yesterdayName);
  }
  if (currentTime >= windowStart) {
    const todayName = dayNames[now.weekday];
    return sendDays.includes(todayName);
  }
  return false;
}

/**
 * Calculate when the next valid send window opens (in real UTC time): the
 * next active day that is not a closed day, at the window's start.
 *
 * Looked a week ahead when every week had an open day in it. A run of closed
 * days (a fortnight's shutdown over Christmas) can push the next one further,
 * so it now looks up to a year and a little - still only a few hundred date
 * comparisons, and a campaign closed for longer than that is not sending.
 */
export function getNextSendWindowStart(campaign: any, campaignContact?: any, blackout: readonly string[] = []): Date {
  const tz = effectiveTimezone(campaign, campaignContact);
  const now = nowInTimezone(tz);

  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const sendDays: string[] = campaign.send_days || ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
  const windowStart = campaign.send_window_start || '00:00';
  const [startH, startM] = windowStart.split(':').map(Number);
  const currentTime = `${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}`;

  // If today is an active day and we're before the window start, schedule for today
  const todayName = dayNames[now.weekday];
  if (sendDays.includes(todayName) && currentTime < windowStart
    && !isBlackoutDay(blackout, now.year, now.month, now.day)) {
    return tzWallTimeToUtc(now.year, now.month, now.day, startH, startM, tz);
  }

  // Otherwise find the next active day. The next local calendar date is
  // plain date arithmetic on the local date; tzWallTimeToUtc then places its
  // window start in the zone, DST included. This used to probe noon UTC of
  // each following day and read it back in `tz` - but from UTC+12 eastwards
  // (New Zealand, Tonga, Kiribati) noon UTC is already the day after, so
  // tomorrow was skipped and Tuesday's follow-ups went out on Wednesday.
  const horizon = blackout.length > 0 ? 400 : 7;
  for (let daysAhead = 1; daysAhead <= horizon; daysAhead++) {
    const next = new Date(Date.UTC(now.year, now.month - 1, now.day + daysAhead));
    if (isBlackoutDay(blackout, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate())) continue;
    if (sendDays.includes(dayNames[next.getUTCDay()])) {
      return tzWallTimeToUtc(
        next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), startH, startM, tz,
      );
    }
  }

  // Fallback: 24 hours from now
  return new Date(Date.now() + 24 * 60 * 60_000);
}

/**
 * Atomically reserve one send against a campaign's daily_limit for the given
 * business-day period. Returns true (and counts the send) if within the cap,
 * false if it would exceed it. Replaces a non-atomic count-then-compare that
 * two overlapping processDueSteps() calls (the worker tick racing a
 * launch()-triggered run) could both pass before either finished sending.
 */
async function reserveCampaignDailySend(campaignId: string, periodStart: Date, limit: number): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('reserve_campaign_daily_send', {
    p_campaign_id: campaignId,
    p_period_start: periodStart.toISOString(),
    p_limit: limit,
  });
  if (!error) return data === true;
  // Fail closed if the atomic RPC is missing (e.g. migration 036 not
  // applied) rather than falling back to a check+increment that concurrent
  // sends could race past the daily cap.
  console.error(`[Sequence] reserve_campaign_daily_send RPC unavailable, denying send: ${error.message}`);
  return false;
}

/** Return a reserved-but-unused daily-send slot (the send never happened). */
async function refundCampaignDailySend(campaignId: string, periodStart: Date): Promise<void> {
  const { error } = await supabaseAdmin.rpc('refund_campaign_daily_send', {
    p_campaign_id: campaignId,
    p_period_start: periodStart.toISOString(),
  });
  if (error) {
    console.error(`[Sequence] Failed to refund daily send for campaign ${campaignId}:`, error.message);
  }
}

/**
 * Work out and store a contact's timezone, once.
 *
 * Written to campaign_contacts rather than contacts because a contact's
 * placement is a property of this enrolment: re-importing a lead list with a
 * better `location` should improve the next campaign without silently moving
 * the send times of one already in flight.
 *
 * Returns null when the location is missing or too vague to place, and stores
 * nothing — so the next attempt tries again, which is what you want after a
 * list is enriched.
 */
async function ensureContactTimezone(campaignContactId: string, contact: any): Promise<string | null> {
  const zone = inferTimezone(contact?.location);
  if (!zone) return null;
  const { error } = await supabaseAdmin
    .from('campaign_contacts')
    .update({ contact_timezone: zone })
    .eq('id', campaignContactId);
  if (error) {
    // A pre-042 database has no column to write to. Use the zone for this
    // send anyway rather than falling back to the sender's clock.
    console.warn(`[Sequence] Could not store contact_timezone for ${campaignContactId}: ${error.message}`);
  }
  return zone;
}

/**
 * Remember why a campaign could not send, so the page can say so.
 *
 * The engine has always known — SSE works out whether every mailbox is at its
 * daily cap, or none is verified, or the campaign's pool is empty — and the
 * string was logged and dropped. A campaign then sat on "running" with
 * nothing happening and nothing to explain it, which is the single most
 * common support question this kind of product generates.
 *
 * Transient by design: written when a send fails for want of capacity or
 * configuration, cleared by the next send that succeeds. `stall_since` is
 * only stamped the first time so the page can say how long it has been stuck
 * rather than resetting the clock every thirty seconds.
 */
/** Waits before each retry of a temporary failure; then it is an error. */
const TRANSIENT_RETRY_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000];

/** Connection-level failures that say nothing about the recipient. */
const NETWORK_CODES = new Set(['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ESOCKET', 'ECONNECTION', 'EDNS', 'EAI_AGAIN', 'ENOTFOUND']);

function isRetryable(kind: string, err: any): boolean {
  if (kind === 'transient') return true;
  return kind === 'unknown' && NETWORK_CODES.has(String(err?.code || ''));
}

/** How long a contact waits when no mailbox could take it. */
const STALL_RETRY_MS = 60 * 60_000;

async function recordStall(campaignId: string, reason: string | null): Promise<void> {
  try {
    if (reason === null) {
      // Only clear a stall that exists, so a healthy campaign is not written
      // to on every single send.
      await supabaseAdmin
        .from('campaigns')
        .update({ stall_reason: null, stall_since: null })
        .eq('id', campaignId)
        .not('stall_reason', 'is', null);
      return;
    }
    const { data: existing } = await supabaseAdmin
      .from('campaigns')
      .select('stall_reason, stall_since')
      .eq('id', campaignId)
      .maybeSingle();
    await supabaseAdmin
      .from('campaigns')
      .update({
        stall_reason: reason,
        stall_since: existing?.stall_since || new Date().toISOString(),
      })
      .eq('id', campaignId);
  } catch (err: any) {
    // A pre-045 database has no such columns. Not being able to explain a
    // stall must never itself stop the engine.
    if (!/stall_reason|stall_since/.test(err?.message || '')) {
      console.warn(`[Sequence] Could not record stall for ${campaignId}:`, err?.message || err);
    }
  }
}

// ============================================
// Step Processing
// ============================================

/**
 * Process the next step for a campaign contact.
 * Called after campaign launch, after email sent, or after delay expires.
 */
/**
 * A read that failed before anything was sent: the database timed out or
 * the connection dropped. Nothing about the contact is wrong, so it is not
 * an 'error' - which is final, and dropped a contact from the campaign for
 * good over one bad second. It is tried again later instead.
 */
class TransientSequenceError extends Error {}

/** How long a contact waits after a failed read before another try. */
const READ_RETRY_MS = 10 * 60 * 1000;

export async function processNextStep(campaignContactId: string): Promise<void> {
  try {
    await _processNextStepInner(campaignContactId);
  } catch (err: any) {
    if (err instanceof TransientSequenceError) {
      console.warn(`processNextStep: transient failure for ${campaignContactId}, retrying later:`, err.message);
      // Only while still active: a run that has since moved it on wins.
      // Not waiting longer than 10 minutes means a persistent failure
      // retries slowly instead of spinning every tick.
      await supabaseAdmin
        .from('campaign_contacts')
        .update({
          next_send_at: new Date(Date.now() + READ_RETRY_MS).toISOString(),
          error_message: `Retrying: ${err.message}`.slice(0, 500),
        })
        .eq('id', campaignContactId)
        .eq('status', 'active')
        .then(() => {}, () => {});
      return;
    }
    // CRITICAL: On ANY error, nullify next_send_at to prevent infinite loop.
    // Without this, a failed query leaves the contact in a re-processable state
    // and the sequence worker picks it up again every 30 seconds.
    console.error(`processNextStep error for ${campaignContactId}:`, err.message);
    const { data: stuck } = await supabaseAdmin
      .from('campaign_contacts')
      .update({ status: 'error', next_send_at: null, error_message: `Sequence error: ${err.message}`.slice(0, 500) })
      .eq('id', campaignContactId)
      .select('campaign_id')
      .single();
    if (stuck?.campaign_id) {
      checkAndAutoCompleteCampaign(stuck.campaign_id).catch(() => {});
    }
  }
}

async function _processNextStepInner(campaignContactId: string): Promise<void> {
  // Fetch campaign contact with current state
  // Use wildcard selects to avoid failures when new columns haven't been migrated yet
  const { data: cc, error: ccError } = await supabaseAdmin
    .from('campaign_contacts')
    .select('*, campaigns(*), contacts(*)')
    .eq('id', campaignContactId)
    .single();

  if (ccError) {
    throw new TransientSequenceError(`Failed to fetch campaign contact: ${ccError.message}`);
  }

  if (!cc || !cc.campaigns || !cc.contacts) {
    throw new Error(`Campaign contact ${campaignContactId} has missing campaign or contact relations — skipping to prevent infinite retry`);
  }
  if (cc.status !== 'active') return;
  if (cc.campaigns.status !== 'running') return;
  /*
   * Still due? The list this id came from was read before any of the
   * contacts ahead of it were sent. If another run got here first, the
   * contact has moved on - claimed (next_send_at null) or advanced to the
   * next step with a future time - and acting on it now would send that
   * next step early. Nothing to do: whoever moved it owns it.
   */
  if (!cc.next_send_at || new Date(cc.next_send_at).getTime() > Date.now()) return;

  // Check if contact is globally unsubscribed or bounced
  if (cc.contacts.is_unsubscribed || cc.contacts.is_bounced) {
    await supabaseAdmin
      .from('campaign_contacts')
      .update({
        status: cc.contacts.is_bounced ? 'bounced' : 'unsubscribed',
        next_send_at: null,
      })
      .eq('id', campaignContactId);
    checkAndAutoCompleteCampaign(cc.campaign_id).catch(() => {});
    return;
  }

  /*
   * Check the centralised suppression list.
   *
   * A failure here is not permission to send. isSuppressed used to answer
   * `false` on a query error - "not suppressed" - so a timed out lookup
   * put a campaign through to somebody who had unsubscribed. It throws
   * now, and this leaves `next_send_at` exactly where it is: the contact
   * is untouched, the worker picks it up again on the next tick, and
   * nothing goes out in the meantime.
   *
   * The reason is written to the campaign as well. A campaign that quietly
   * stops while the reason lives only in a server log is the failure mode
   * this codebase keeps rediscovering.
   */
  let suppressed: Awaited<ReturnType<typeof suppressionService.reasonFor>>;
  try {
    suppressed = await suppressionService.reasonFor(cc.campaigns.user_id, cc.contacts.email);
  } catch (err: any) {
    await recordStall(cc.campaign_id, 'The suppression list could not be checked, so sending is paused until it can be. Nothing has been sent that should not have been.');
    console.error(`[Sequence] Suppression check failed for ${cc.contacts.email}, holding the send: ${err?.message || err}`);
    return;
  }
  if (suppressed) {
    // Stopped for the reason it is on the list. Everything used to be
    // filed as 'unsubscribed', so a bounced address - and every one the
    // bounce-notice reader now adds - inflated the unsubscribe rate of
    // whichever campaign next reached it.
    const status = suppressed === 'bounced' ? 'bounced'
      : suppressed === 'unsubscribed' || suppressed === 'complained' ? 'unsubscribed'
        : 'suppressed';
    await supabaseAdmin
      .from('campaign_contacts')
      .update({ status, next_send_at: null })
      .eq('id', campaignContactId);
    checkAndAutoCompleteCampaign(cc.campaign_id).catch(() => {});
    return;
  }

  // Place the contact on first use, so a campaign switched on mid-flight
  // starts honouring local time without needing its audience re-imported.
  if (cc.campaigns?.send_in_recipient_timezone && cc.contact_timezone === null) {
    cc.contact_timezone = await ensureContactTimezone(cc.id, cc.contacts);
  }

  // Check send window (skip if outside active hours/days, or on a closed day)
  const blackout = await campaignBlackoutDates(cc.campaigns);
  if (!isWithinSendWindow(cc.campaigns, cc, blackout)) {
    // Reschedule to the start of the next valid send window
    const nextWindow = getNextSendWindowStart(cc.campaigns, cc, blackout);
    await supabaseAdmin
      .from('campaign_contacts')
      .update({ next_send_at: nextWindow.toISOString() })
      .eq('id', campaignContactId);
    console.log(`[Sequence] Contact ${campaignContactId} outside send window — rescheduled to ${nextWindow.toISOString()}`);
    return;
  }

  // Check stop_on_reply. A reply is its own outcome, not a completion — a
  // contact who answered at step two and one who sat through all five in
  // silence are the two most different results a campaign produces, and until
  // now they were both filed as 'completed'.
  if (cc.campaigns.stop_on_reply !== false) {
    const { count: replyCount } = await supabaseAdmin
      .from('campaign_activities')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_contact_id', cc.id)
      .eq('activity_type', 'replied');
    if (replyCount && replyCount > 0) {
      await markReplied(campaignContactId);
      return;
    }
  }

  // Fetch all steps for this campaign, ordered
  const { data: steps, error: stepsError } = await supabaseAdmin
    .from('campaign_steps')
    .select('*')
    .eq('campaign_id', cc.campaign_id)
    .order('step_order');

  if (stepsError) {
    // A transient fetch failure is not "this campaign has no steps" — let the
    // processNextStep safety net mark the contact 'error' instead of wrongly
    // completing it.
    throw new TransientSequenceError(`Failed to fetch campaign steps for ${cc.campaign_id}: ${stepsError.message}`);
  }
  if (!steps || steps.length === 0) {
    await markCompleted(campaignContactId);
    return;
  }

  const currentStepOrder = cc.current_step_order || 0;

  // Find the next step to execute
  const nextStep = steps.find((s: any) => s.step_order === currentStepOrder);
  if (!nextStep) {
    // No more steps - campaign complete for this contact
    await markCompleted(campaignContactId);
    return;
  }

  /*
   * The campaign's traffic lights (migration 110), checked before every
   * email rather than only at enrolment: an address can be verified, go
   * risky, or bounce between steps. An unchecked address waits for its
   * (free) check instead of going out unverified; anything else the
   * campaign does not send to is skipped, and says why.
   */
  if (nextStep.step_type === 'email') {
    const allowed = normalizeSendLights(cc.campaigns.send_lights);
    const hours = (Date.now() - new Date(cc.created_at || Date.now()).getTime()) / 3_600_000;
    const action = lightGate(cc.contacts || {}, allowed, hours);
    if (action === 'wait') {
      verifyContact(cc.contact_id, cc.campaigns.user_id).catch(() => {});
      await supabaseAdmin
        .from('campaign_contacts')
        .update({
          next_send_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          error_message: 'Waiting for the email address to be verified',
        })
        .eq('id', campaignContactId);
      return;
    }
    if (action === 'skip') {
      const state = emailState(cc.contacts || {});
      await supabaseAdmin
        .from('campaign_contacts')
        .update({
          status: 'suppressed',
          completed_at: new Date().toISOString(),
          error_message: `Not sent: the address is ${state.replace('_', ' ')} and this campaign only emails ${(allowed || []).join(', ')} addresses`.slice(0, 500),
        })
        .eq('id', campaignContactId);
      checkAndAutoCompleteCampaign(cc.campaign_id).catch(() => {});
      return;
    }
  }

  // DCS threshold check (suppress low-score contacts)
  if (cc.campaigns.dcs_threshold > 0 && nextStep.step_type === 'email') {
    const dcsScore = cc.contacts.dcs_score;
    if (dcsScore !== null && dcsScore < cc.campaigns.dcs_threshold) {
      // Suppress this contact
      await supabaseAdmin
        .from('campaign_contacts')
        .update({ status: 'suppressed', completed_at: new Date().toISOString() })
        .eq('id', campaignContactId);

      fireEvent(cc.campaigns.user_id, 'contact.suppressed', {
        campaign_id: cc.campaign_id,
        contact_id: cc.contact_id,
        dcs_score: dcsScore,
        threshold: cc.campaigns.dcs_threshold,
      }).catch(() => {});
      checkAndAutoCompleteCampaign(cc.campaign_id).catch(() => {});
      return;
    }
  }

  // The daily-limit check moved into processEmailStep() — it now atomically
  // reserves a slot (see reserveCampaignDailySend below) instead of counting
  // today's sends and checking against the cap, which raced when the 30s
  // worker tick and a launch()-triggered call both processed a due contact
  // for the same campaign at once.

  // Process based on step type
  switch (nextStep.step_type) {
    case 'email':
      await processEmailStep(cc, nextStep);
      break;
    case 'delay':
      await processDelayStep(cc, nextStep);
      break;
    case 'condition':
      await processConditionStep(cc, nextStep, steps);
      break;
    case 'webhook_wait':
      await processWebhookWaitStep(cc, nextStep);
      break;
    case 'linkedin_connect':
    case 'linkedin_message':
    case 'linkedin_visit':
      await processLinkedinStep(cc, nextStep, steps);
      break;
    default:
      // Unknown step type - skip to next
      await advanceToNextStep(campaignContactId, currentStepOrder, steps);
  }
}

/**
 * Process an email step - queue the email for sending via BullMQ.
 */
/**
 * What one email send has reserved and not yet used: the campaign's daily
 * slot, the account's monthly slot and the recipient domain's hourly slot.
 * Released exactly once, whichever way the send goes.
 */
class SendReservations {
  daily: { campaignId: string; period: Date } | null = null;
  quotaOwner: string | null = null;
  domain: { ownerId: string; reservation: domainThrottle.DomainReservation } | null = null;
  claimed = false;

  /** Give back everything still held. Safe to call more than once. */
  async release(): Promise<void> {
    const { daily, quotaOwner, domain } = this;
    this.daily = null;
    this.quotaOwner = null;
    this.domain = null;
    if (quotaOwner) await billingService.refundEmailQuota(quotaOwner);
    if (daily) await refundCampaignDailySend(daily.campaignId, daily.period);
    if (domain) await domainThrottle.refundDomainSend(domain.ownerId, domain.reservation);
  }

  /** The send happened: what was reserved is spent. */
  spend(): void {
    this.daily = null;
    this.quotaOwner = null;
    this.domain = null;
  }
}

/**
 * Process an email step.
 *
 * Every read between reserving the send slots and claiming the contact (the
 * plan's limits, the booking link, the company record) used to be able to
 * throw straight out: the slots were never given back, and the contact was
 * marked 'error' for good over one slow query. Now anything thrown before
 * the claim gives the slots back and is retried like any other failed read.
 */
async function processEmailStep(cc: any, step: any): Promise<void> {
  const held = new SendReservations();
  try {
    await processEmailStepInner(cc, step, held);
  } catch (err: any) {
    await held.release();
    if (err instanceof TransientSequenceError || held.claimed) throw err;
    throw new TransientSequenceError(`Could not prepare the send: ${err?.message || err}`);
  }
}

async function processEmailStepInner(cc: any, step: any, held: SendReservations): Promise<void> {
  // Check skip_if_replied
  if (step.skip_if_replied) {
    const { count } = await supabaseAdmin
      .from('campaign_activities')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_contact_id', cc.id)
      .eq('activity_type', 'replied');

    if (count && count > 0) {
      // Skip this step, advance to next
      const { data: steps, error: stepsError } = await supabaseAdmin
        .from('campaign_steps')
        .select('*')
        .eq('campaign_id', cc.campaign_id)
        .order('step_order');
      // A fetch error here must not be treated as "no steps left" — that
      // would wrongly mark the contact completed. Let it throw and surface
      // as a genuine error instead.
      if (stepsError) throw new TransientSequenceError(`Failed to fetch campaign steps for ${cc.campaign_id}: ${stepsError.message}`);
      await advanceToNextStep(cc.id, step.step_order, steps || []);
      return;
    }
  }

  // Check if email was already queued/sent for this exact step to prevent duplicates
  const { count: alreadySent } = await supabaseAdmin
    .from('campaign_activities')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_contact_id', cc.id)
    .eq('step_id', step.id)
    .eq('activity_type', 'sent');
  if (alreadySent && alreadySent > 0) {
    // Already sent for this step — advance to next
    const { data: steps, error: stepsError } = await supabaseAdmin
      .from('campaign_steps')
      .select('*')
      .eq('campaign_id', cc.campaign_id)
      .order('step_order');
    if (stepsError) throw new TransientSequenceError(`Failed to fetch campaign steps for ${cc.campaign_id}: ${stepsError.message}`);
    await advanceToNextStep(cc.id, step.step_order, steps || []);
    return;
  }

  // Plan enforcement: owner of this campaign.
  const ownerId: string | undefined = cc.campaigns?.user_id;

  // Per-campaign daily send limit — atomically reserve a slot (see
  // reserveCampaignDailySend above). Deliberately the *campaign's* timezone
  // even when the send window follows the recipient's: a daily cap is the
  // sender's quota, so its day has to roll over once, on the sender's clock.
  // Per-recipient days would reset the same cap at two dozen different hours.
  const dailyLimit = cc.campaigns?.daily_limit || 0;
  const dailyPeriodStart = startOfDayInTimezone(cc.campaigns?.timezone || 'UTC');
  const dailyGranted = dailyLimit > 0 ? await reserveCampaignDailySend(cc.campaign_id, dailyPeriodStart, dailyLimit) : true;
  if (dailyLimit > 0 && dailyGranted) held.daily = { campaignId: cc.campaign_id, period: dailyPeriodStart };
  if (!dailyGranted) {
    // Reschedule to next send window so the sequence worker doesn't re-pick
    // this contact every 30 seconds until midnight.
    const nextWindow = getNextSendWindowStart(cc.campaigns, cc, await campaignBlackoutDates(cc.campaigns));
    await supabaseAdmin
      .from('campaign_contacts')
      .update({ next_send_at: nextWindow.toISOString() })
      .eq('id', cc.id);
    return;
  }

  // The owner has put a hold on this account's sending: check again in an
  // hour, so it carries on soon after the hold is lifted.
  if (ownerId && await accountControls.isSendingPaused(ownerId)) {
    await held.release();
    await supabaseAdmin
      .from('campaign_contacts')
      .update({ next_send_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() })
      .eq('id', cc.id);
    return;
  }

  // Monthly email cap — atomically reserve a slot. If exhausted, reschedule to
  // the start of next month so the contact auto-resumes when the quota resets.
  if (ownerId) {
    if (await billingService.reserveEmailQuota(ownerId)) {
      held.quotaOwner = ownerId;
    } else {
      await held.release();
      /*
       * Refused because the month's emails are used up, or because the
       * reservation itself failed (the RPC timed out)? Only the first is a
       * reason to wait for next month. The second used to park the contact
       * until the 1st over one slow query.
       */
      const overCap = await billingService.isOverMonthlyCap(ownerId);
      const now = new Date();
      const retryAt = overCap
        ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
        : new Date(Date.now() + READ_RETRY_MS);
      await supabaseAdmin
        .from('campaign_contacts')
        .update({ next_send_at: retryAt.toISOString() })
        .eq('id', cc.id);
      // Say so on the campaign page: a campaign that goes quiet for the rest
      // of the month with no reason given looks broken. Cleared by the next
      // send that goes out.
      if (overCap) {
        await recordStall(cc.campaign_id, 'This month\u2019s emails on your plan are used up, so sending carries on by itself on the 1st. Upgrade your plan to keep sending now.');
      }
      console.log(overCap
        ? `[Sequence] Monthly email limit reached for user ${ownerId} — rescheduling contact ${cc.id} to ${retryAt.toISOString()}`
        : `[Sequence] Could not reserve a monthly send for user ${ownerId} — retrying contact ${cc.id} at ${retryAt.toISOString()}`);
      return;
    }
  }

  // A receiving provider the autopilot has paused (it started refusing this
  // account's mail): wait for the pause to end rather than send more into
  // the refusal. Fails open - see providerHeldUntil.
  const heldUntil = ownerId ? await providerHeldUntil(ownerId, cc.contacts.email) : null;
  if (heldUntil) {
    await held.release();
    await supabaseAdmin
      .from('campaign_contacts')
      .update({ next_send_at: heldUntil.toISOString() })
      .eq('id', cc.id);
    console.log(`[Sequence] Contact ${cc.id} deferred to ${heldUntil.toISOString()} - autopilot pause on their provider`);
    return;
  }

  // Don't let a company-sorted list land thirty messages at acme.com inside a
  // minute — the burst a receiving gateway is built to notice, which gets the
  // sending domain flagged at exactly the organisation you most wanted to
  // reach. Reserved after the daily and monthly caps, so a contact deferred
  // for this reason hasn't already spent one of those, and before the contact
  // is claimed, so deferring costs nothing.
  const domainReservation = ownerId
    ? await domainThrottle.reserveDomainSend(ownerId, cc.contacts.email)
    : { granted: true, domain: '', period: null, retryAt: null };

  if (ownerId && domainReservation.granted) held.domain = { ownerId, reservation: domainReservation };

  if (!domainReservation.granted) {
    await held.release();
    const retryAt = domainReservation.retryAt || new Date(Date.now() + 3600_000);
    await supabaseAdmin
      .from('campaign_contacts')
      .update({ next_send_at: retryAt.toISOString() })
      .eq('id', cc.id);
    console.log(
      `[Sequence] Contact ${cc.id} deferred to ${retryAt.toISOString()} — ` +
      `hourly limit reached for ${domainReservation.domain}`,
    );
    return;
  }

  // A/B testing is a paid feature — fall back to variant A when not included.
  const abAllowed = ownerId ? await billingService.hasFeature(ownerId, 'abTesting') : true;

  /*
   * Is this step a split test, and which arm is this contact in?
   *
   * Both answers come from shared/ab-test, because the sender and the
   * report had different answers to the first one. Analytics treats either
   * a variant subject OR a variant body as a test - correctly, the builder
   * offers them separately - while this stamped the variant onto the
   * activity only when there was a variant SUBJECT. A body-only test ran,
   * varied the body, and recorded nothing.
   *
   * The assignment mixes the step in. It used to be the contact id's first
   * character alone, which is an even split but the SAME split in every
   * test that contact is ever in.
   */
  const isAbTest = abAllowed && stepHasVariantB(step);
  const useVariantB = isAbTest && assignVariant(cc.contact_id, step.id) === 'b';

  let rawSubject = step.subject || '';
  if (step.subject_b) {
    rawSubject = useVariantB ? step.subject_b : rawSubject;
  }

  // Interpolate merge tags in subject and body. The booking link belongs to
  // the account rather than the contact, so it is looked up once per send
  // and passed in; a missing one blanks the tag rather than shipping a
  // half-written URL.
  const bookingLink = ownerId ? await defaultBookingLinkUrl(ownerId) : null;
  const rawBodyHtml = (step.body_html_b && useVariantB) ? step.body_html_b : (step.body_html || '');
  // {{company_size}} and the like read the company record: loaded only if used.
  const tagContact = (await withCompanyRecord(ownerId, cc.contacts, rawSubject, rawBodyHtml)) || cc.contacts;
  const subject = interpolateMergeTags(rawSubject, tagContact, bookingLink);
  const bodyHtml = interpolateMergeTags(rawBodyHtml, tagContact, bookingLink);
  const bodyText = htmlToText(bodyHtml);

  // Atomically claim this contact BEFORE sending to prevent re-processing.
  // Conditioning the UPDATE on the still-pending state (status active, next_send_at
  // still set) makes this a compare-and-swap: if `launch()` and the periodic
  // sequence worker both race to process the same due contact, only the first
  // UPDATE to commit will match these conditions — the second affects 0 rows
  // and backs off instead of sending a duplicate email.
  const { data: claimed, error: nullifyErr } = await supabaseAdmin
    .from('campaign_contacts')
    .update({ current_step_order: step.step_order, next_send_at: null, error_message: null })
    .eq('id', cc.id)
    .eq('status', 'active')
    // Still on the step this run read, and still due. "next_send_at is
    // set" alone also matched a contact a faster run had already sent and
    // advanced (next step, future time): this claim then rewound it to the
    // step just sent and sent it again.
    .eq('current_step_order', cc.current_step_order || 0)
    .not('next_send_at', 'is', null)
    .lte('next_send_at', new Date().toISOString())
    .select('id')
    .maybeSingle();
  if (nullifyErr) {
    await held.release();
    throw new TransientSequenceError(`Failed to lock contact ${cc.id} for processing: ${nullifyErr.message}`);
  }
  if (!claimed) {
    // Lost the race to a concurrent processDueSteps() run — the other caller
    // already claimed this contact for this step. Don't send a duplicate, and
    // give back the slots reserved above (the winner reserved its own).
    await held.release();
    console.log(`[Sequence] Contact ${cc.id} already claimed by a concurrent run — skipping`);
    return;
  }
  held.claimed = true;

  // Send email DIRECTLY (no BullMQ queue — eliminates Redis dependency)
  // sendCampaignEmail handles: SMTP selection, sending, activity recording, step advancement
  console.log(`[Sequence] Sending email directly to ${cc.contacts.email} (subject: "${subject}")`);
  try {
    await sendCampaignEmail({
      campaignId: cc.campaign_id,
      campaignContactId: cc.id,
      contactId: cc.contact_id,
      stepId: step.id,
      to: cc.contacts.email,
      subject,
      bodyHtml,
      bodyText,
      // Recorded for every send in a test, including a body-only one.
      ab_variant: isAbTest ? (useVariantB ? 'b' : 'a') : undefined,
    });
    // (Quota already reserved above before sending.)
    held.spend();
    // Whatever was blocking this campaign clearly isn't any more.
    await recordStall(cc.campaign_id, null);
  } catch (err: any) {
    if (!err.retryAt) console.error(`[Sequence] Email send failed for ${cc.contacts.email}:`, err.message);

    // The send never happened — give back the slots reserved above.
    await held.release();

    // sendCampaignEmail annotates failures it can explain in plain language
    // (every mailbox at capacity, none verified). Keep it where the campaign
    // page can read it.
    // One classifier for both send paths. The inline version this replaced
    // only read fields the direct SMTP path sets, so relay sends — the
    // recommended deployment — never registered a bounce at all.
    const failureKind = classifySendFailure(err);
    const isBounce = failureKind === 'bounce';

    /*
     * The mailbox is pacing itself, not failing: it has room today but is
     * inside the gap it keeps between sends. Put the claim back for when it
     * is free - minutes - and say nothing on the campaign, because nothing
     * is wrong.
     */
    if (err.retryAt) {
      await supabaseAdmin
        .from('campaign_contacts')
        .update({ current_step_order: cc.current_step_order, next_send_at: err.retryAt })
        .eq('id', cc.id)
        .eq('status', 'active');
      return;
    }

    if (err.stallReason) {
      await recordStall(cc.campaign_id, err.stallReason);
      /*
       * Nothing could send it - every mailbox at its cap, resting, or none
       * set up. That is the account's state, not this contact's, and it
       * passes: counters reset at midnight, a rested mailbox comes back, a
       * mailbox gets connected. This used to fall through to the error
       * branch below and mark the contact 'error' for good, so a campaign
       * that outran its mailboxes for one afternoon quietly dropped every
       * contact that came due that afternoon. Put the claim back and try
       * again in an hour.
       */
      const retryAt = new Date(Date.now() + STALL_RETRY_MS).toISOString();
      await supabaseAdmin
        .from('campaign_contacts')
        .update({ current_step_order: cc.current_step_order, next_send_at: retryAt })
        .eq('id', cc.id)
        .eq('status', 'active');
      return;
    } else {
      // Stale mailbox credentials fail every send identically. Say so on the
      // campaign page rather than letting it grind through the whole list
      // stamping "error" on contacts that were never the problem.
      const kindReason = stallReasonFor(failureKind);
      if (kindReason) await recordStall(cc.campaign_id, kindReason);
    }

    /*
     * A refused sign-in is the mailbox's problem, not this contact's or this
     * campaign's. Left in rotation, every campaign that picks it fails the
     * same way until somebody notices. Take it out - sending falls to the
     * other mailboxes - and keep the reason for the mailbox list to show.
     */
    if (failureKind === 'auth' && err.smtpAccountId) {
      await markMailboxSignInRefused(err.smtpAccountId, describeSmtpError(err));
    }

    // sendCampaignEmail annotates the error with the account it had already
    // reserved a warm-up/ramp slot on (once SMTP selection succeeded) —
    // give that back too so a failed send doesn't burn ramp capacity.
    if (err.smtpAccountId) sse.refundWarmupSend(err.smtpAccountId).catch(() => {});

    /*
     * "Try again later" is what it says. A 4xx - greylisting, a receiving
     * server over its rate, "mailbox temporarily unavailable" - and a
     * dropped connection are how mail normally behaves on a bad minute, and
     * every mail server retries them. This one marked the contact 'error'
     * and dropped them from the campaign on the first one. Now: three more
     * attempts, further apart each time, then the error as before.
     */
    if (isRetryable(failureKind, err)) {
      const { count: tries } = await supabaseAdmin
        .from('campaign_activities')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_contact_id', cc.id)
        .eq('step_id', step.id)
        .eq('activity_type', 'deferred');
      const attempt = (tries || 0) + 1;
      if (attempt <= TRANSIENT_RETRY_MS.length) {
        const retryAt = new Date(Date.now() + TRANSIENT_RETRY_MS[attempt - 1]).toISOString();
        await supabaseAdmin.from('campaign_activities').insert({
          campaign_id: cc.campaign_id,
          campaign_contact_id: cc.id,
          contact_id: cc.contact_id,
          step_id: step.id,
          activity_type: 'deferred',
          metadata: {
            error: String(err.message || '').slice(0, 300),
            code: err.code || err.responseCode || null,
            attempt,
            retry_at: retryAt,
            to: cc.contacts.email,
            ...(err.smtpAccountId ? { smtp_account_id: err.smtpAccountId } : {}),
          },
        });
        await supabaseAdmin
          .from('campaign_contacts')
          .update({ current_step_order: cc.current_step_order, next_send_at: retryAt })
          .eq('id', cc.id)
          .eq('status', 'active');
        console.log(`[Sequence] Temporary failure for ${cc.contacts.email} - retry ${attempt} at ${retryAt}`);
        return;
      }
    }

    // A dead address, or a receiving server refusing the *sender* (5.7.x,
    // "blocked", "spam")? The second says nothing about the contact, whose
    // address is fine - marking them bounced would lose a real person for
    // good over the mailbox's reputation. Either way this enrolment stops.
    const rejection = isBounce ? classifyRejection(`${err.response || ''} ${err.message || ''}`) : null;

    if (isBounce) {
      await supabaseAdmin
        .from('campaign_contacts')
        .update({ status: 'bounced', next_send_at: null })
        .eq('id', cc.id);
      if (rejection === 'address') {
        await supabaseAdmin
          .from('contacts')
          .update({ is_bounced: true })
          .eq('id', cc.contact_id);
      }

      // Use the account that actually attempted the send (annotated by sendCampaignEmail).
      // Fall back to campaign.smtp_account_id only if SSE didn't annotate the error.
      const bounceAccountId = err.smtpAccountId || cc.campaigns?.smtp_account_id;
      if (bounceAccountId) {
        sse.recordBounce(bounceAccountId).catch(() => {});
      }

      // The evidence just changed, so ask now rather than on a schedule: the
      // point of the guard is to stop the *next* thousand sends, not to
      // report on the last thousand. Deliberately awaited — letting the
      // sequence worker pick up more contacts while a decision to stop is
      // still in flight is exactly the window that does the damage.
      if (cc.campaigns?.user_id) {
        await guardAfterBounce(cc.campaigns.user_id, cc.campaign_id);
      }

      checkAndAutoCompleteCampaign(cc.campaign_id).catch(() => {});
    }

    // Record error activity
    await supabaseAdmin
      .from('campaign_activities')
      .insert({
        campaign_id: cc.campaign_id,
        campaign_contact_id: cc.id,
        contact_id: cc.contact_id,
        step_id: step.id,
        activity_type: isBounce ? 'bounced' : 'error',
        metadata: {
          error: err.message,
          code: err.code || err.responseCode,
          to: cc.contacts.email,
          // Which mailbox it was, and which kind of refusal - the evidence
          // the deliverability autopilot judges each mailbox on.
          ...(err.smtpAccountId ? { smtp_account_id: err.smtpAccountId } : {}),
          ...(rejection ? { bounce_kind: rejection, source: 'smtp' } : {}),
        },
      });

    // For non-bounce errors, mark the contact as 'error' so the campaign can
    // auto-complete and users can see which contacts need attention.
    if (!isBounce) {
      await supabaseAdmin
        .from('campaign_contacts')
        .update({ status: 'error', next_send_at: null, error_message: `Send failed: ${err.message}`.slice(0, 500) })
        .eq('id', cc.id);
      checkAndAutoCompleteCampaign(cc.campaign_id).catch(() => {});
    }

    // Don't rethrow — error is handled, contact won't be re-processed
    return;
  }

  fireEvent(cc.campaigns.user_id, 'sequence.step_executed', {
    campaign_id: cc.campaign_id,
    contact_id: cc.contact_id,
    step_type: 'email',
    step_order: step.step_order,
  }).catch(() => {});
}

/**
 * Process a delay step - set next_send_at in the future.
 */
async function processDelayStep(cc: any, step: any): Promise<void> {
  const delayMs =
    ((step.delay_days || 0) * 86400000) +
    ((step.delay_hours || 0) * 3600000) +
    ((step.delay_minutes || 0) * 60000);

  const nextSendAt = new Date(Date.now() + delayMs);

  // Guarded: a live edit of the steps may have moved this person since
  // their place was read (services/live-sequence). They are still due,
  // so the next run picks them up from the new place.
  await supabaseAdmin
    .from('campaign_contacts')
    .update({
      current_step_order: step.step_order + 1,
      next_send_at: nextSendAt.toISOString(),
    })
    .eq('id', cc.id)
    .eq('current_step_order', step.step_order);

  fireEvent(cc.campaigns.user_id, 'sequence.step_executed', {
    campaign_id: cc.campaign_id,
    contact_id: cc.contact_id,
    step_type: 'delay',
    step_order: step.step_order,
    delay_until: nextSendAt.toISOString(),
  }).catch(() => {});
}

/**
 * Process a condition step - evaluate the condition and route to true/false branch.
 */
async function processConditionStep(cc: any, step: any, allSteps: any[]): Promise<void> {
  const conditionMet = await evaluateCondition(cc, step);

  // Route to the appropriate branch
  if (conditionMet) {
    // True branch: advance to next step normally
    await advanceToNextStep(cc.id, step.step_order, allSteps);
  } else {
    // False branch: jump to false_branch_step or skip to end
    if (step.false_branch_step !== null && step.false_branch_step !== undefined) {
      // The step it lands on keeps its own "N days after" wait, as it does
      // when the sequence reaches it in order.
      const target = allSteps.find((s: any) => s.step_order === step.false_branch_step);
      await supabaseAdmin
        .from('campaign_contacts')
        .update({
          current_step_order: step.false_branch_step,
          next_send_at: new Date(Date.now() + builtinWaitMs(target)).toISOString(),
        })
        .eq('id', cc.id)
        // The branch target is a step number from the steps as read; a
        // live edit since then has moved this person, and the next run
        // evaluates the condition again from the new place.
        .eq('current_step_order', step.step_order);
    } else {
      // No false branch defined - end sequence for this contact
      await markCompleted(cc.id);
    }
  }

  fireEvent(cc.campaigns.user_id, 'sequence.step_executed', {
    campaign_id: cc.campaign_id,
    contact_id: cc.contact_id,
    step_type: 'condition',
    step_order: step.step_order,
    condition_field: step.condition_field,
    condition_result: conditionMet,
  }).catch(() => {});
}

/**
 * Has this person opened / clicked / replied? A failed count throws: read as
 * "no", it would send them down the wrong branch for good.
 */
async function hasActivity(campaignContactId: string, type: 'opened' | 'clicked' | 'replied'): Promise<boolean> {
  const { count, error } = await supabaseAdmin
    .from('campaign_activities')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_contact_id', campaignContactId)
    .eq('activity_type', type);
  if (error) throw new TransientSequenceError(`could not check for ${type}: ${error.message}`);
  return (count || 0) > 0;
}

/**
 * Evaluate a condition for a campaign contact.
 */
async function evaluateCondition(cc: any, step: any): Promise<boolean> {
  const field = step.condition_field;
  const operator = step.condition_operator;
  const value = step.condition_value;

  switch (field) {
    case 'opened': {
      return applyOperator(await hasActivity(cc.id, 'opened'), operator, value);
    }

    case 'clicked': {
      return applyOperator(await hasActivity(cc.id, 'clicked'), operator, value);
    }

    case 'replied': {
      return applyOperator(await hasActivity(cc.id, 'replied'), operator, value);
    }

    case 'sara_intent': {
      // Get the latest Relay classification for this contact's replies. Scoped to
      // this campaign_contact_id (not just contact_id) so a contact enrolled in
      // multiple campaigns at once can't have one campaign's branch fire off a
      // reply that only happened in a different campaign.
      const { data: messages, error: intentErr } = await supabaseAdmin
        .from('inbox_messages')
        .select('sara_intent')
        .eq('campaign_contact_id', cc.id)
        .not('sara_intent', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1);
      if (intentErr) {
        throw new TransientSequenceError(`could not read what the reply meant: ${intentErr.message}`);
      }
      const latestIntent = messages?.[0]?.sara_intent || '';
      return applyOperator(latestIntent, operator, value);
    }

    case 'dcs_score': {
      const dcsScore = cc.contacts.dcs_score || 0;
      return applyOperator(dcsScore, operator, value);
    }

    case 'linkedin_connected': {
      // Set by the agent: a message that went out, a "1st" on their card,
      // or an acceptance check that found the invite accepted (095). Before
      // 095 the columns are absent and nobody reads as connected, which
      // routes everyone down the false branch - the safe way round, since
      // the true branch is usually a message only a connection can get.
      const c = cc.contacts || {};
      const connected = !!c.linkedin_connected_at || c.linkedin_invite_status === 'accepted';
      return applyOperator(connected, operator || 'is_true', value);
    }

    case 'webhook_received': {
      // resumeWebhookWait() and processWebhookTimeouts() both clear
      // waiting_for_webhook/webhook_wait_until, so those alone can't tell a
      // received webhook apart from a timeout — webhook_received_at can.
      const isReceived = cc.waiting_for_webhook === null
        && cc.webhook_wait_until === null
        && !!cc.webhook_received_at;
      return applyOperator(isReceived, operator, value);
    }

    default:
      return false;
  }
}

/**
 * Apply a comparison operator to a value.
 */
function applyOperator(actual: any, operator: string, expected: string): boolean {
  switch (operator) {
    case 'is_true':
      return !!actual;
    case 'is_false':
      return !actual;
    case 'equals':
      return String(actual).toLowerCase() === String(expected).toLowerCase();
    case 'not_equals':
      return String(actual).toLowerCase() !== String(expected).toLowerCase();
    case 'greater_than':
      return Number(actual) > Number(expected);
    case 'less_than':
      return Number(actual) < Number(expected);
    case 'contains':
      return String(actual).toLowerCase().includes(String(expected).toLowerCase());
    default:
      return false;
  }
}

/**
 * Process a webhook_wait step - pause contact until webhook or timeout.
 */
async function processWebhookWaitStep(cc: any, step: any): Promise<void> {
  const timeoutHours = step.webhook_timeout_hours ?? 72;
  const waitUntil = new Date(Date.now() + timeoutHours * 3600000);

  // supabase-js reports a failed write in `error`, it does not throw: the
  // catch that used to sit here never ran, and a failed write left the
  // contact due, so it was picked up again every 30 seconds.
  const { error: waitErr } = await supabaseAdmin
    .from('campaign_contacts')
    .update({
      current_step_order: step.step_order,
      next_send_at: null,
      waiting_for_webhook: step.webhook_event,
      webhook_wait_until: waitUntil.toISOString(),
      webhook_received_at: null,
    })
    .eq('id', cc.id)
    .eq('current_step_order', step.step_order);
  if (waitErr) {
    if (!/waiting_for_webhook|webhook_wait_until|webhook_received_at/.test(waitErr.message || '')) {
      throw new TransientSequenceError(`Could not start the webhook wait: ${waitErr.message}`);
    }
    // If webhook columns don't exist, just pause the contact
    console.warn('[Sequence] webhook columns missing, pausing contact:', waitErr.message);
    await supabaseAdmin
      .from('campaign_contacts')
      .update({ current_step_order: step.step_order, next_send_at: null })
      .eq('id', cc.id)
      .eq('current_step_order', step.step_order);
  }

  fireEvent(cc.campaigns.user_id, 'sequence.step_executed', {
    campaign_id: cc.campaign_id,
    contact_id: cc.contact_id,
    step_type: 'webhook_wait',
    step_order: step.step_order,
    webhook_event: step.webhook_event,
    timeout_at: waitUntil.toISOString(),
  }).catch(() => {});
}

/* ── LinkedIn ────────────────────────────────────────────────────────────
   A LinkedIn step becomes a task, not a send.

   There is no public LinkedIn API for connection requests or messages to
   people you aren't connected to. Tools that claim otherwise drive a browser
   with the user's session cookie, which breaks LinkedIn's User Agreement and
   gets accounts restricted. So the engine does the part it can do honestly:
   it works out WHO, WHEN and exactly WHAT to say, personalises it, and parks
   the contact on a task. The browser extension's agent does the task in the
   user's own session (or the user does, with the agent off). Completing it
   resumes the sequence — see resumeAfterTask below. */

/** How often a message step waiting for a connection looks again. */
const LINKEDIN_WAIT_RECHECK_MS = 6 * 60 * 60_000;

const LINKEDIN_VERB: Record<string, string> = {
  linkedin_connect: 'Connect on LinkedIn',
  linkedin_message: 'Message on LinkedIn',
  linkedin_visit: 'View LinkedIn profile',
};

async function processLinkedinStep(cc: any, step: any, steps: any[]): Promise<void> {
  const contact = cc.contacts || {};
  const name = [contact.first_name, contact.last_name].filter(Boolean).join(' ') || contact.email;

  const skip = async (reason: string, extra: Record<string, any> = {}) => {
    await supabaseAdmin.from('campaign_activities').insert({
      campaign_id: cc.campaign_id,
      campaign_contact_id: cc.id,
      contact_id: cc.contact_id,
      step_id: step.id,
      activity_type: 'skipped',
      metadata: { step_order: step.step_order, step_type: step.step_type, reason, ...extra },
    }).then(() => {}, () => {});
    await advanceToNextStep(cc.id, step.step_order, steps);
  };

  // Already raised and still waiting on a person: a second task would have
  // them asked, or messaged, twice.
  if (cc.waiting_for_task_id) {
    await supabaseAdmin.from('campaign_contacts').update({ next_send_at: null })
      .eq('id', cc.id).eq('waiting_for_task_id', cc.waiting_for_task_id);
    return;
  }

  // No profile means the step can't be done at all. Skipping and moving on
  // beats parking the contact forever on work nobody can complete. A URL
  // saved without its scheme is still a profile, so it is repaired rather
  // than skipped; anything that still isn't a LinkedIn address after that
  // would open a tab somewhere else entirely.
  const profileUrl = normalizeLinkedinUrl(contact.linkedin_url);
  if (!profileUrl || !isLinkedinProfileUrl(profileUrl)) {
    await skip(profileUrl ? 'invalid_linkedin_url' : 'no_linkedin_url');
    return;
  }

  /*
   * "Wait until connected" (095). A message only reaches a connection, so
   * sending it - or raising it - before the invite is accepted fails the
   * task three times and skips it anyway, a day or more apart. Instead the
   * contact waits on this step, looked at again every few hours (and woken
   * at once when the agent sees the acceptance), for at most the step's
   * number of days. Still not connected after that: skipped, with the
   * reason in the campaign history, and the sequence carries on.
   */
  const waitDays = step.step_type === 'linkedin_message' ? Number(step.linkedin_wait_days) || 0 : 0;
  const connected = !!contact.linkedin_connected_at || contact.linkedin_invite_status === 'accepted';
  if (waitDays > 0 && !connected) {
    const since = cc.linkedin_wait_since ? new Date(cc.linkedin_wait_since).getTime() : NaN;
    const waitedMs = Number.isFinite(since) ? Date.now() - since : 0;
    if (waitedMs >= waitDays * 86_400_000) {
      const { data: mine } = await supabaseAdmin
        .from('campaign_contacts')
        .update({ linkedin_wait_since: null })
        .eq('id', cc.id)
        .eq('status', 'active')
        .eq('current_step_order', cc.current_step_order || 0)
        .not('linkedin_wait_since', 'is', null)
        .select('id')
        .maybeSingle();
      if (mine) await skip('not_connected', { waited_days: waitDays });
      return;
    }
    // Guarded like the claim below: a run that moved the contact on owns it.
    await supabaseAdmin
      .from('campaign_contacts')
      .update({
        current_step_order: step.step_order,
        next_send_at: new Date(Date.now() + LINKEDIN_WAIT_RECHECK_MS).toISOString(),
        ...(Number.isFinite(since) ? {} : { linkedin_wait_since: new Date().toISOString() }),
      })
      .eq('id', cc.id)
      .eq('status', 'active')
      .eq('current_step_order', cc.current_step_order || 0)
      .not('next_send_at', 'is', null)
      .lte('next_send_at', new Date().toISOString());
    return;
  }

  // Claim the contact first, on the same compare-and-swap the email path uses:
  // two workers reaching this step at once must not raise two tasks. The step
  // and the due time are part of the swap for the same reason as there: a
  // contact another run already moved on must not have this step raised again.
  // A finished wait for a connection is cleared in the same write.
  const { data: claimed } = await supabaseAdmin
    .from('campaign_contacts')
    .update({
      current_step_order: step.step_order,
      next_send_at: null,
      ...(cc.linkedin_wait_since ? { linkedin_wait_since: null } : {}),
    })
    .eq('id', cc.id)
    .eq('status', 'active')
    .eq('current_step_order', cc.current_step_order || 0)
    .not('next_send_at', 'is', null)
    .lte('next_send_at', new Date().toISOString())
    .select('id')
    .maybeSingle();
  if (!claimed) return;

  // A LinkedIn note has no mailbox behind it and no unsubscribe link, so
  // there is nothing to defer — resolve every tag here, including the
  // sender's own details, and leave nothing in braces for the user to paste.
  const sender = cc.campaigns?.user_id
    ? await settingsService.senderIdentity(cc.campaigns.user_id)
    : null;
  const linkedinCopy = step.step_type === 'linkedin_connect'
    ? step.linkedin_note || ''
    : step.body_text || step.body_html || '';
  const tagContact = (await withCompanyRecord(cc.campaigns?.user_id, contact, linkedinCopy)) || contact;
  const message = personalize(linkedinCopy, { contact: tagContact, sender, spinSeed: `${step.id}:${cc.contact_id}` });

  // The builder counts the template, not what a long company name turns it
  // into. LinkedIn refuses a note over the limit, and cutting it off mid-word
  // sends something nobody wrote, so this person's invite is skipped and
  // the history says exactly why.
  if (step.step_type === 'linkedin_connect' && message.length > LINKEDIN_NOTE_MAX) {
    await skip('note_too_long', { length: message.length, limit: LINKEDIN_NOTE_MAX });
    return;
  }

  const { data: task, error } = await supabaseAdmin
    .from('crm_tasks')
    .insert({
      user_id: cc.campaigns.user_id,
      title: `${LINKEDIN_VERB[step.step_type] || 'LinkedIn'} — ${name}`,
      type: 'todo',
      due_date: new Date().toISOString(),
      contact_id: cc.contact_id,
      contact_name: name,
      channel: step.step_type,
      payload: message || null,
      target_url: profileUrl,
      campaign_contact_id: cc.id,
      campaign_step_id: step.id,
    })
    .select('id')
    .single();

  if (error || !task) {
    // Migration 039 not run, or the insert failed. Put the contact back on the
    // clock rather than stranding it — a retry in a minute is recoverable,
    // a permanently parked contact is not.
    console.warn('[Sequence] could not raise LinkedIn task:', error?.message);
    await supabaseAdmin
      .from('campaign_contacts')
      .update({ next_send_at: new Date(Date.now() + 60_000).toISOString() })
      .eq('id', cc.id);
    return;
  }

  await supabaseAdmin
    .from('campaign_contacts')
    .update({ waiting_for_task_id: task.id })
    .eq('id', cc.id);

  fireEvent(cc.campaigns.user_id, 'sequence.step_executed', {
    campaign_id: cc.campaign_id,
    contact_id: cc.contact_id,
    step_type: step.step_type,
    step_order: step.step_order,
    task_id: task.id,
  }).catch(() => {});
}

/**
 * Hand control back to the sequence once a human has done the LinkedIn touch.
 * Called when a task carrying campaign_contact_id is marked done.
 */
export async function resumeAfterTask(taskId: string): Promise<void> {
  const { data: cc } = await supabaseAdmin
    .from('campaign_contacts')
    .select('id, campaign_id, current_step_order, status')
    .eq('waiting_for_task_id', taskId)
    .maybeSingle();

  if (!cc || cc.status !== 'active') return;

  const { data: steps, error: stepsError } = await supabaseAdmin
    .from('campaign_steps')
    .select('*')
    .eq('campaign_id', cc.campaign_id)
    .order('step_order');

  if (stepsError) {
    // No retry loop drives this path (it fires once, off a task completion
    // webhook), so a transient error can't be silently treated as "no more
    // steps" — that would wrongly complete the contact. Leave it visibly
    // stuck (still active, current_step_order unchanged) instead.
    console.error(`[Sequence] resumeAfterTask: failed to fetch steps for campaign ${cc.campaign_id}: ${stepsError.message}`);
    return;
  }

  // Conditional on still waiting for this task. Done, skipped, deleted and
  // the overdue sweep can all reach here for the same task at once, and only
  // the one that unparks the contact may advance it: two advances would
  // skip a step nobody chose to skip.
  const { data: mine, error: clearErr } = await supabaseAdmin
    .from('campaign_contacts')
    .update({ waiting_for_task_id: null })
    .eq('id', cc.id)
    .eq('waiting_for_task_id', taskId)
    .select('id')
    .maybeSingle();
  if (clearErr) {
    console.error(`[Sequence] resumeAfterTask: could not unpark contact ${cc.id}: ${clearErr.message}`);
    return;
  }
  if (!mine) return;

  // advanceToNextStep owns the delay arithmetic for whatever comes next, so
  // the LinkedIn path doesn't get its own copy of that logic to drift.
  await advanceToNextStep(cc.id, cc.current_step_order || 0, steps || []);
}

/**
 * Resume a contact that was waiting for a webhook event.
 * Called when the webhook event bus receives a matching event.
 */
export async function resumeWebhookWait(
  campaignContactId: string,
  eventType: string
): Promise<void> {
  const { data: cc } = await supabaseAdmin
    .from('campaign_contacts')
    .select('*, campaigns(user_id)')
    .eq('id', campaignContactId)
    .eq('waiting_for_webhook', eventType)
    .single();

  if (!cc) return;

  const { data: steps, error: stepsError } = await supabaseAdmin
    .from('campaign_steps')
    .select('*')
    .eq('campaign_id', cc.campaign_id)
    .order('step_order');

  if (stepsError) {
    // Leave waiting_for_webhook untouched on a fetch failure so a retry of
    // this same event (or the timeout sweep) gets another chance, instead of
    // clearing the wait state and then wrongly completing the contact below.
    console.error(`[Sequence] resumeWebhookWait: failed to fetch steps for campaign ${cc.campaign_id}: ${stepsError.message}`);
    return;
  }

  // Clear webhook wait state; advanceToNextStep owns the delay arithmetic for
  // whatever comes next, so it honors the next step's own built-in delay
  // instead of sending immediately.
  await supabaseAdmin
    .from('campaign_contacts')
    .update({
      waiting_for_webhook: null,
      webhook_wait_until: null,
      webhook_received_at: new Date().toISOString(),
    })
    .eq('id', campaignContactId);

  await advanceToNextStep(campaignContactId, cc.current_step_order || 0, steps || []);
}

/**
 * Check for timed-out webhook waits and advance those contacts.
 * Should be called periodically (e.g., every 5 minutes via cron).
 */
export async function processWebhookTimeouts(): Promise<number> {
  try {
    const { data: timedOut, error } = await supabaseAdmin
      .from('campaign_contacts')
      .select('id, campaign_id, current_step_order')
      .not('waiting_for_webhook', 'is', null)
      .eq('status', 'active')
      .lt('webhook_wait_until', new Date().toISOString());

    if (error) throw new Error(error.message);
    if (!timedOut || timedOut.length === 0) return 0;

    for (const cc of timedOut) {
      // advanceToNextStep owns the delay arithmetic for whatever comes next,
      // so a timed-out wait honors the next step's own built-in delay
      // instead of sending immediately.
      const { data: steps, error: stepsError } = await supabaseAdmin
        .from('campaign_steps')
        .select('*')
        .eq('campaign_id', cc.campaign_id)
        .order('step_order');

      if (stepsError) {
        // Leave waiting_for_webhook set so the next sweep retries this
        // contact, instead of clearing it here and wrongly completing the
        // contact below on a transient fetch failure.
        console.error(`[Sequence] processWebhookTimeouts: failed to fetch steps for campaign ${cc.campaign_id}: ${stepsError.message}`);
        continue;
      }

      await supabaseAdmin
        .from('campaign_contacts')
        .update({
          waiting_for_webhook: null,
          webhook_wait_until: null,
        })
        .eq('id', cc.id);

      await advanceToNextStep(cc.id, cc.current_step_order || 0, steps || []);
    }

    return timedOut.length;
  } catch (err: any) {
    // waiting_for_webhook/webhook_wait_until columns may not exist yet.
    // Anything else is a real failure the heartbeat should see.
    if (!/waiting_for_webhook|webhook_wait_until/.test(err?.message || '')) throw err;
    console.warn('[Sequence] processWebhookTimeouts skipped:', err.message);
    return 0;
  }
}

// ============================================
// Scheduling: Process Due Steps
// ============================================

/** Claimed this long ago and still unfinished means the process died, not that it is slow. */
const STRANDED_AFTER_MS = 15 * 60 * 1000;

/**
 * Contacts a dead process left claimed.
 *
 * Both claims (email and LinkedIn) clear next_send_at while status stays
 * 'active', and only the code that made the claim ever sets it again. If
 * the process is killed in between - a deploy, a crash, an OOM - the
 * contact is never picked up again and the sequence silently stops for it.
 *
 * "Active with no next_send_at" is also how a contact legitimately waits,
 * so every waiting state is excluded:
 *   - waiting_for_webhook set     (webhook_wait step)
 *   - waiting_for_task_id set     (LinkedIn task)
 *   - campaign not running        (paused or draft - pause() leaves rows
 *                                  alone, and the reply check's placeholder
 *                                  enrolment lives on a draft campaign)
 *   - updated_at recent           (a claim still in flight; the trigger from
 *                                  migration 001 stamps every update)
 * Paused-by-colleague, account pause, replied, bounced and the rest all
 * change status away from 'active'; an out-of-office hold moves
 * next_send_at, it never clears it.
 *
 * And because putting it back on the clock re-runs the current step, the
 * two half-finished cases are finished instead of re-run:
 *   - the step's email already has a 'sent' activity  -> advance, as the
 *     sender would have, rather than send it a second time
 *   - the step's LinkedIn task already exists          -> link the task,
 *     the write the claim never got to make, rather than raise a second
 * Left uncovered: a process killed between the SMTP server accepting the
 * message and the 'sent' row being written (milliseconds). That one is
 * re-sent; the alternative is losing every interrupted contact.
 */
export async function reapStrandedContacts(): Promise<number> {
  const cutoff = new Date(Date.now() - STRANDED_AFTER_MS).toISOString();
  const { data: stranded, error } = await supabaseAdmin
    .from('campaign_contacts')
    .select('id, campaign_id, current_step_order, campaigns!inner(status)')
    .eq('status', 'active')
    .eq('campaigns.status', 'running')
    .is('next_send_at', null)
    .is('waiting_for_webhook', null)
    .is('waiting_for_task_id', null)
    .lt('updated_at', cutoff)
    .order('updated_at', { ascending: true })
    .limit(100);
  if (error) throw new Error(`stranded contacts: ${error.message}`);

  // Every write repeats the stranded conditions, so a contact that moved on
  // (another instance's reaper, a reply arriving) is left alone.
  const guarded = (q: any, id: string) => q
    .eq('id', id)
    .eq('status', 'active')
    .is('next_send_at', null)
    .is('waiting_for_webhook', null)
    .is('waiting_for_task_id', null)
    .lt('updated_at', cutoff)
    .select('id')
    .maybeSingle();

  let recovered = 0;
  for (const cc of (stranded || []) as any[]) {
    if (isDraining()) break;
    try {
      const { data: steps, error: stepsErr } = await supabaseAdmin
        .from('campaign_steps').select('*').eq('campaign_id', cc.campaign_id).order('step_order');
      if (stepsErr) throw new Error(stepsErr.message);
      const step = (steps || []).find((s: any) => s.step_order === (cc.current_step_order || 0));

      if (step && step.step_type === 'email') {
        const { count: sent, error: sentErr } = await supabaseAdmin
          .from('campaign_activities')
          .select('id', { count: 'exact', head: true })
          .eq('campaign_contact_id', cc.id)
          .eq('step_id', step.id)
          .eq('activity_type', 'sent');
        if (sentErr) throw new Error(sentErr.message);
        if ((sent || 0) > 0) {
          // One guarded write past the sent step, honouring the next step's
          // own wait the way advanceToNextStep does. With no next step the
          // contact is due now, and processNextStep completes it.
          const next = (steps || []).find((s: any) => s.step_order === step.step_order + 1);
          const waitMs = next && (next.step_type === 'email' || isLinkedinStep(next.step_type))
            ? ((next.delay_days || 0) * 86400000) + ((next.delay_hours || 0) * 3600000) + ((next.delay_minutes || 0) * 60000)
            : 0;
          const { data: mine } = await guarded(
            supabaseAdmin.from('campaign_contacts').update({
              current_step_order: step.step_order + 1,
              next_send_at: new Date(Date.now() + waitMs).toISOString(),
            }), cc.id);
          if (!mine) continue;
          recovered++;
          console.warn(`[Sequence] Contact ${cc.id}: step ${step.step_order} was sent but never advanced - advanced now`);
          continue;
        }
      }

      if (step && isLinkedinStep(step.step_type)) {
        const { data: task, error: taskErr } = await supabaseAdmin
          .from('crm_tasks')
          .select('id, is_done')
          .eq('campaign_contact_id', cc.id)
          .eq('campaign_step_id', step.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (taskErr) throw new Error(taskErr.message);
        if (task) {
          const { data: mine } = await guarded(
            supabaseAdmin.from('campaign_contacts').update({ waiting_for_task_id: task.id }), cc.id);
          if (!mine) continue;
          // Done while unlinked: its completion found nobody to resume.
          if (task.is_done) await resumeAfterTask(task.id);
          recovered++;
          console.warn(`[Sequence] Contact ${cc.id}: re-linked to LinkedIn task ${task.id}`);
          continue;
        }
      }

      // Nothing went out for this step: put it back on the clock, where the
      // usual claim decides who sends it.
      const { data: mine } = await guarded(
        supabaseAdmin.from('campaign_contacts').update({ next_send_at: new Date().toISOString() }), cc.id);
      if (!mine) continue;
      recovered++;
      console.warn(`[Sequence] Contact ${cc.id}: claimed but never finished - rescheduled`);
    } catch (err: any) {
      // One contact's failure must not stop the sweep for the rest.
      console.error(`[Sequence] Could not recover stranded contact ${cc.id}:`, err?.message || err);
    }
  }
  return recovered;
}

/**
 * Start the scheduled campaigns whose time has come.
 *
 * launch() files a future start as 'scheduled' and parks every contact on
 * that start time - and nothing ever moved it on. processDueSteps only
 * reads contacts of *running* campaigns, so a campaign scheduled for
 * Monday morning sat on "Scheduled" indefinitely and sent nothing, with
 * every contact apparently due. Promoting it here, on the worker's own
 * clock, is the step that was missing.
 *
 * Conditioned on the status still being 'scheduled', so a campaign paused
 * or cancelled in the meantime is left alone, and two instances racing on
 * the same row cannot both start it.
 */
export async function promoteDueScheduledCampaigns(): Promise<number> {
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('campaigns')
    .update({ status: 'running', started_at: now })
    .eq('status', 'scheduled')
    .or(`scheduled_at.is.null,scheduled_at.lte.${now}`)
    .select('id');
  if (error) throw new Error(`Could not start scheduled campaigns: ${error.message}`);
  return (data || []).length;
}

/**
 * Find all campaign contacts with next_send_at <= now and process them.
 * Should be called periodically (e.g., every 30 seconds via cron/scheduler).
 */
/*
 * One pass at a time, per process.
 *
 * Launching a campaign kicks a pass straight away so the first emails do
 * not wait for the next tick, and the worker runs one every 30 seconds.
 * Run side by side, both read the same due contacts and raced to send
 * them. A second caller now joins the pass already running, and asks for
 * one more pass after it so whatever it was launched for is not missed.
 * The claim in processEmailStep still guards against a second process.
 */
let dueRun: Promise<number> | null = null;
let dueAgain = false;

export function processDueSteps(): Promise<number> {
  if (dueRun) {
    dueAgain = true;
    return dueRun;
  }
  dueRun = (async () => {
    let total = 0;
    try {
      do {
        dueAgain = false;
        total += await processDueBatch();
      } while (dueAgain && !isDraining());
      return total;
    } finally {
      dueRun = null;
    }
  })();
  return dueRun;
}

async function processDueBatch(): Promise<number> {
  // Join on campaigns.status so a paused campaign's still-"active" contacts
  // (pause() intentionally leaves their next_send_at untouched so resume()
  // can pick them up immediately) don't keep occupying slots in the 50-row
  // cap every poll, which would starve genuinely due contacts in other
  // running campaigns. processNextStep() re-checks this too, but skipping
  // here avoids the wasted fetch and the crowding.
  const { data: dueContacts, error: dueError } = await supabaseAdmin
    .from('campaign_contacts')
    .select('id, campaigns!inner(status)')
    .eq('status', 'active')
    .eq('campaigns.status', 'running')
    .not('next_send_at', 'is', null)
    .lte('next_send_at', new Date().toISOString())
    // Longest-waiting first. Without an order the database returns whichever
    // fifty it likes, and under a backlog the same late contacts can lose
    // that lottery poll after poll while newer ones go out.
    .order('next_send_at', { ascending: true })
    .limit(50);

  // Thrown rather than read as "nothing due": the worker's heartbeat records
  // it, so a broken query shows as failing instead of quietly sending nothing.
  if (dueError) throw new Error(`processDueSteps query: ${dueError.message}`);

  if (!dueContacts || dueContacts.length === 0) return 0;
  console.log(`[Sequence] Found ${dueContacts.length} due contact(s) to process`);

  for (const cc of dueContacts) {
    // Shutting down: unclaimed contacts stay due for the next process.
    if (isDraining()) break;
    try {
      await processNextStep(cc.id);
    } catch (err: any) {
      // processNextStep already handles errors, but double-guard here
      console.error(`processDueSteps: unhandled error for ${cc.id}:`, err.message);
    }
  }

  return dueContacts.length;
}

// ============================================
// Helpers
// ============================================

function builtinWaitMs(step: any): number {
  // Steps that carry their own "N days after the previous step" wait:
  // emails and LinkedIn touches both do.
  return step && (step.step_type === 'email' || isLinkedinStep(step.step_type))
    ? ((step.delay_days || 0) * 86400000) + ((step.delay_hours || 0) * 3600000) + ((step.delay_minutes || 0) * 60000)
    : 0;
}

export async function advanceToNextStep(
  campaignContactId: string,
  currentStepOrder: number,
  allSteps: any[]
): Promise<void> {
  const nextStepOrder = currentStepOrder + 1;
  const nextStep = allSteps.find((s: any) => s.step_order === nextStepOrder);

  if (nextStep) {
    // Honor the next email step's built-in "send N after previous step"
    // timing even when we got here by skipping a step (skip_if_replied,
    // condition branch): the wait belongs to the email, not to the path.
    //
    // Guarded on the place this run started from. A campaign's steps can
    // change while it runs (services/live-sequence), and that moves
    // people's places; a send already under way when that happens must
    // not write back a place worked out from the old steps.
    const { data: moved, error } = await supabaseAdmin
      .from('campaign_contacts')
      .update({
        current_step_order: nextStepOrder,
        next_send_at: new Date(Date.now() + builtinWaitMs(nextStep)).toISOString(),
      })
      .eq('id', campaignContactId)
      .eq('current_step_order', currentStepOrder)
      .select('id')
      .maybeSingle();
    // Logged, not thrown: the step has gone out, and a contact left on it
    // is picked up by reapStrandedContacts, which knows it was sent.
    if (error) { console.error(`[Sequence] Failed to advance contact ${campaignContactId}: ${error.message}`); return; }
    if (!moved) await resumeAfterLiveEdit(campaignContactId, currentStepOrder);
  } else {
    // The old steps say this was the last one; the current steps may not.
    const { data: cc } = await supabaseAdmin
      .from('campaign_contacts').select('current_step_order').eq('id', campaignContactId).maybeSingle();
    if (cc && (cc.current_step_order || 0) !== currentStepOrder) {
      await resumeAfterLiveEdit(campaignContactId, currentStepOrder);
      return;
    }
    await markCompleted(campaignContactId);
  }
}

/**
 * Take a mailbox whose password was refused out of rotation, and say why.
 * The reason lives in a column from migration 075; without it the mailbox
 * is still taken out, just without the message.
 */
export async function markMailboxSignInRefused(accountId: string, reason: string): Promise<void> {
  const { error } = await supabaseAdmin.from('smtp_accounts').update({ is_verified: false }).eq('id', accountId);
  if (error) { console.error(`[Sequence] Could not take mailbox ${accountId} out of rotation:`, error.message); return; }
  const { error: noteErr } = await supabaseAdmin.from('smtp_accounts')
    .update({ last_send_error: reason.slice(0, 500), last_send_error_at: new Date().toISOString() })
    .eq('id', accountId);
  if (noteErr && !/last_send_error/.test(noteErr.message)) {
    console.error(`[Sequence] Could not record why mailbox ${accountId} stopped:`, noteErr.message);
  }
  console.warn(`[Sequence] Mailbox ${accountId} taken out of rotation: sign-in refused`);
}

/**
 * Stop a contact because they answered.
 *
 * Called the moment the reply lands rather than when their next step comes
 * due. That difference is not cosmetic: a contact replying after step two of
 * a sequence whose step three waits five days used to sit 'active' for those
 * five days — shown as still being worked, keeping the campaign from
 * auto-completing, and taking one of the fifty slots the sequence worker
 * pulls each tick away from a contact genuinely due.
 *
 * Idempotent, and only ever moves a contact who is still in flight: a reply
 * arriving after they bounced or unsubscribed must not overwrite that.
 */
export async function markReplied(campaignContactId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('campaign_contacts')
    .update({
      status: 'replied',
      next_send_at: null,
      completed_at: new Date().toISOString(),
    })
    .eq('id', campaignContactId)
    // Paused counts: somebody held back because a colleague replied can
    // still write in themselves, and must not be resumed into a follow-up.
    .in('status', ['pending', 'active', 'paused'])
    .select('campaign_id')
    .maybeSingle();

  if (error) {
    console.error(`[Sequence] Failed to mark contact ${campaignContactId} replied:`, error.message);
    return false;
  }
  if (!data) return false; // already in a terminal state — leave it alone

  // A LinkedIn touch still queued for them would go out after they answered:
  // an invite, or a "just following up", to somebody already in conversation.
  // Closed rather than resumed, since a replied contact has no next step. The
  // agent's claim checks the contact too; this keeps the manual queue on the
  // Activities page honest as well.
  const { error: taskErr } = await supabaseAdmin
    .from('crm_tasks')
    .update({
      is_done: true,
      completed_at: new Date().toISOString(),
      locked_until: null,
      last_error: 'Closed: they replied',
    })
    .eq('campaign_contact_id', campaignContactId)
    .eq('is_done', false);
  if (taskErr) console.warn(`[Sequence] Could not close LinkedIn tasks for replied contact ${campaignContactId}:`, taskErr.message);

  checkAndAutoCompleteCampaign(data.campaign_id).catch(() => {});
  return true;
}

/**
 * Stop every *other* live campaign for the person who just replied.
 *
 * Opt-in per account. Someone who has answered one sequence should not keep
 * receiving a different one — it reads as though nobody is paying attention,
 * which is the impression cold outreach can least afford.
 */
export async function stopOtherCampaignsForContact(
  userId: string,
  contactId: string,
  exceptCampaignContactId: string,
): Promise<number> {
  const { data: settings } = await supabaseAdmin
    .from('user_settings')
    .select('stop_all_campaigns_on_reply')
    .eq('user_id', userId)
    .maybeSingle();
  if (!settings?.stop_all_campaigns_on_reply) return 0;

  const { data: stopped, error } = await supabaseAdmin
    .from('campaign_contacts')
    .update({ status: 'replied', next_send_at: null, completed_at: new Date().toISOString() })
    .eq('contact_id', contactId)
    .neq('id', exceptCampaignContactId)
    .in('status', ['pending', 'active', 'paused'])
    .select('campaign_id');

  if (error) {
    console.error(`[Sequence] Cross-campaign stop failed for contact ${contactId}:`, error.message);
    return 0;
  }

  for (const campaignId of new Set((stopped || []).map((r: any) => r.campaign_id))) {
    checkAndAutoCompleteCampaign(campaignId).catch(() => {});
  }
  return (stopped || []).length;
}

async function markCompleted(campaignContactId: string): Promise<void> {
  const { data: cc, error: updateErr } = await supabaseAdmin
    .from('campaign_contacts')
    .update({
      status: 'completed',
      completed_at: new Date().toISOString(),
    })
    .eq('id', campaignContactId)
    // Never overwrite an outcome (replied, bounced, unsubscribed...) that landed
    // while this contact was waiting or mid-send.
    .in('status', ['pending', 'active'])
    .select('campaign_id')
    .maybeSingle();

  if (updateErr) {
    console.error(`[Sequence] Failed to mark contact ${campaignContactId} completed:`, updateErr.message);
    return;
  }

  if (cc?.campaign_id) {
    checkAndAutoCompleteCampaign(cc.campaign_id).catch(() => {});
  }
}

/**
 * Auto-complete a campaign when every contact has reached a terminal state.
 * Terminal states: completed, bounced, unsubscribed, error, suppressed.
 * Prevents campaigns from staying "running" indefinitely after all work is done.
 */
export async function checkAndAutoCompleteCampaign(campaignId: string): Promise<void> {
  const { data: campaign } = await supabaseAdmin
    .from('campaigns')
    .select('id, status, user_id')
    .eq('id', campaignId)
    .single();

  if (!campaign || campaign.status !== 'running') return;

  // Count contacts still in non-terminal states. Paused counts: somebody
  // held back because a colleague replied is waiting on a decision, and a
  // campaign that completes around them cannot send once they are resumed.
  // A pause somebody chose by hand does not: it is a decision already made,
  // and counting it left the campaign "running" forever after everyone else
  // finished. Resuming one later reopens the campaign (resumePausedContacts).
  const { count: live, error: liveErr } = await supabaseAdmin
    .from('campaign_contacts')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', campaignId)
    .in('status', ['pending', 'active']);
  if (liveErr || (live && live > 0)) return;
  const { count: waiting, error: waitErr } = await supabaseAdmin
    .from('campaign_contacts')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', campaignId)
    .eq('status', 'paused')
    .or(`error_message.is.null,error_message.not.like."${MANUAL_PAUSE_PREFIX}*"`);
  // On a failed count, stay open: completing early is the mistake that
  // cannot be seen, an extra check later costs nothing.
  if (waitErr || (waiting && waiting > 0)) return;

  // All contacts are in terminal states — mark campaign as completed
  const { data: done, error } = await supabaseAdmin
    .from('campaigns')
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('id', campaignId)
    .eq('status', 'running') // guard against concurrent updates
    .select('id');

  // Only the caller whose update changed the row announces it: two workers
  // finishing the last contacts together both got "no error" and both told
  // Slack, webhooks and now the owner's inbox that it had completed.
  if (!error && done && done.length > 0) {
    console.log(`[Sequence] Campaign ${campaignId} auto-completed — all contacts finished`);
    fireEvent(campaign.user_id, 'campaign.completed', { campaign_id: campaignId }).catch(() => {});
  }
}

/**
 * Convert HTML to readable plain text, preserving paragraph breaks and whitespace.
 * Improves deliverability — spam filters check plain text quality.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Fill the tags a contact can answer for.
 *
 * Sender tags and the unsubscribe link are deliberately left standing:
 * neither is knowable until sendCampaignEmail has picked a mailbox, and it
 * finishes the job there. Everything else is resolved or removed here, so
 * no raw `{{tag}}` can reach a prospect.
 *
 * Spintax is *not* applied here. It has to run after the sender tags are
 * filled — a deferred `{{sender_name}}` is still double-braced, but any
 * merge fallback that survived into this pass would look exactly like a
 * spin group to the spinner. The send path spins once, at the end.
 */
export function interpolateMergeTags(text: string, contact: any, bookingLink?: string | null): string {
  return renderMergeTags(text, { contact, bookingLink, defer: [...SENDER_TAGS, ...LINK_TAGS] });
}

/**
 * Preview a step the way a recipient will receive it.
 *
 * The sample data and the renderer both live in `shared` now, so the campaign
 * editor's preview, a test send and a real send cannot drift apart again.
 */
export function previewWithSampleData(text: string, spinSeed = 'preview', sender?: SenderIdentity | null): string {
  return previewPersonalization(text, {
    spinSeed,
    // A test send is signed and named as the real sender - the mailbox it
    // goes from, its {{signature}} - with only the contact made up.
    ...(sender ? { sender: { ...SAMPLE_PREVIEW_SENDER, ...dropEmpty(sender) } } : {}),
  });
}

/** The identity's set fields only, so a blank one keeps the sample's value. */
function dropEmpty(sender: SenderIdentity): SenderIdentity {
  return Object.fromEntries(Object.entries(sender).filter(([, v]) => typeof v === 'string' && v.trim())) as SenderIdentity;
}

/**
 * Who a test email is from, as a real send would fill it: the account's name
 * and company, the mailbox's address, and the mailbox's signature (else the
 * default one from Settings).
 */
export async function testSender(userId: string, mailbox: { email_address?: string | null; signature_html?: string | null }): Promise<SenderIdentity> {
  const identity = await settingsService.senderIdentity(userId);
  return {
    ...identity,
    email: mailbox.email_address || null,
    signature: pickSignature(mailbox.signature_html, identity.signature),
  };
}

