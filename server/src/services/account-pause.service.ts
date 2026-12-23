/* ═══════════════════════════════════════════════════════════════════════
   One yes pauses the rest of the company.

   The moment somebody at a company replies "interested" or asks for a
   meeting, every other cold sequence still running to their colleagues
   becomes a liability: the buyer forwards your email to their head of
   sales, and their head of sales gets step three of a cold sequence the
   next morning. That is how deals die before the first call.

   So a positive reply pauses those sequences. Paused, not stopped - the
   contact keeps their place in the sequence and is one click from resuming,
   because sometimes the colleague is exactly who you still want to reach.

   Consumer mailbox domains are never treated as a company: two people on
   gmail.com have nothing to do with each other.
   ═══════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../config/supabase.js';
import { emailDomain, isFreeMailDomain, MANUAL_PAUSE_PREFIX } from '@lemlist/shared';
import { AppError } from '../middleware/error.middleware.js';
import { chunk, selectInChunks } from '../utils/batch.js';

/** The note left on a paused enrolment. Also how a resume recognises one. */
export const COMPANY_PAUSE_PREFIX = 'Paused: ';
/**
 * Every pause a person chose (the command bar's "stop emailing bob@...",
 * the inbox's "Stop for them") starts with this. Such a stop is a decision,
 * not a wait, so it does not hold the campaign open: see checkCampaignCompletion.
 */
export { MANUAL_PAUSE_PREFIX };

/** Most colleagues looked at per reply. A company bigger than this is not one relationship. */
const MAX_COLLEAGUES = 500;

export function companyPauseNote(who: string, domain: string, intent: string): string {
  return `${COMPANY_PAUSE_PREFIX}${who} at ${domain} replied (${intent.replace(/_/g, ' ')})`;
}

/**
 * Pause every live enrolment of the replier's colleagues. Returns how many
 * enrolments were paused. Never throws: this rides along with reply
 * classification, which must not fail because of it.
 */
export async function pauseColleaguesAfterReply(input: {
  userId: string;
  replierEmail: string;
  replierContactId?: string | null;
  replierName?: string | null;
  intent: string;
}): Promise<number> {
  try {
    const domain = emailDomain(input.replierEmail);
    if (!domain || isFreeMailDomain(domain)) return 0;

    const { data: colleagues, error } = await supabaseAdmin
      .from('contacts')
      .select('id, email')
      .eq('user_id', input.userId)
      .ilike('email', `%@${domain.replace(/[%_]/g, '')}`)
      .limit(MAX_COLLEAGUES);
    if (error) throw new Error(error.message);

    const replier = input.replierEmail.trim().toLowerCase();
    const ids = (colleagues || [])
      .filter((c: any) => c.id !== input.replierContactId && String(c.email || '').toLowerCase() !== replier)
      // The ilike above also matches sub.domain.com; keep exact domains only.
      .filter((c: any) => emailDomain(c.email) === domain)
      .map((c: any) => c.id as string);
    if (ids.length === 0) return 0;

    const note = companyPauseNote(input.replierName || input.replierEmail, domain, input.intent);
    let paused = 0;
    for (const slice of chunk(ids)) {
      const { data, error: upErr } = await supabaseAdmin
        .from('campaign_contacts')
        .update({ status: 'paused', next_send_at: null, error_message: note })
        .in('contact_id', slice)
        .in('status', ['pending', 'active'])
        .select('id');
      if (upErr) throw new Error(upErr.message);
      paused += (data || []).length;
    }
    if (paused > 0) console.log(`[AccountPause] Paused ${paused} enrolment(s) at ${domain} after a positive reply`);
    return paused;
  } catch (err: any) {
    console.error('[AccountPause] Could not pause colleagues (reply unaffected):', err?.message || err);
    return 0;
  }
}

/**
 * Paused while a LinkedIn task was open. They go back to waiting for that
 * task: made due now, the step ran again and raised the same task twice. One
 * that was finished during the pause moves on, and one whose task has been
 * deleted goes back on the clock.
 */
async function resumeWaitingOnTask(ids: string[], status: string): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from('campaign_contacts')
    .update({ status, next_send_at: null, error_message: null })
    .in('id', ids)
    .eq('status', 'paused')
    .not('waiting_for_task_id', 'is', null)
    .select('id, waiting_for_task_id');
  if (error) throw new AppError(error.message, 500);
  const waiting = (data || []) as Array<{ id: string; waiting_for_task_id: string }>;
  if (!waiting.length || status !== 'active') return waiting.length;

  const { data: tasks, error: taskError } = await supabaseAdmin
    .from('crm_tasks')
    .select('id, is_done')
    .in('id', waiting.map((w) => w.waiting_for_task_id));
  if (taskError) throw new AppError(taskError.message, 500);
  const doneById = new Map((tasks || []).map((t: any) => [t.id, !!t.is_done]));
  for (const w of waiting) {
    if (doneById.get(w.waiting_for_task_id) === false) continue;
    if (doneById.get(w.waiting_for_task_id)) {
      const { resumeAfterTask } = await import('./sequence.service.js');
      await resumeAfterTask(w.waiting_for_task_id);
    } else {
      const { error: clockError } = await supabaseAdmin
        .from('campaign_contacts')
        .update({ waiting_for_task_id: null, next_send_at: new Date().toISOString() })
        .eq('id', w.id)
        .eq('waiting_for_task_id', w.waiting_for_task_id);
      if (clockError) throw new AppError(clockError.message, 500);
    }
  }
  return waiting.length;
}

/**
 * Put paused enrolments of one campaign back to work. With no ids, resumes
 * every paused enrolment in the campaign. Returns how many resumed.
 */
export async function resumePausedContacts(
  userId: string,
  campaignId: string,
  campaignContactIds?: string[],
): Promise<number> {
  const { data: campaign, error: cErr } = await supabaseAdmin
    .from('campaigns')
    .select('id, user_id, status')
    .eq('id', campaignId)
    .maybeSingle();
  if (cErr) throw new AppError(cErr.message, 500);
  if (!campaign || campaign.user_id !== userId) throw new AppError('Campaign not found', 404);

  const paused = () => supabaseAdmin
    .from('campaign_contacts')
    .select('id')
    .eq('campaign_id', campaignId)
    .eq('status', 'paused');
  let rows: Array<{ id: string }>;
  try {
    if (campaignContactIds && campaignContactIds.length > 0) {
      // Named rows resume whatever paused them - somebody chose them. Looked
      // up in slices: a thousand ids in one filter is past the URL ceiling.
      rows = await selectInChunks(campaignContactIds.slice(0, 1000), (slice) => paused().in('id', slice));
    } else {
      // "Resume all" means the ones a colleague's reply held back. A person
      // paused by hand ("stop emailing bob@...") was paused on purpose and
      // stays paused until somebody resumes them by name.
      const { data, error } = await paused().like('error_message', `${COMPANY_PAUSE_PREFIX}%`).limit(5000);
      if (error) throw new Error(error.message);
      rows = data || [];
    }
  } catch (err) {
    throw new AppError((err as Error).message, 500);
  }
  if (!rows || rows.length === 0) return 0;

  // A campaign that has not launched yet keeps them pending; launch will
  // activate them with everyone else. A live one only sends to active
  // contacts, so they go straight back to active and due now.
  const launched = !['draft'].includes(campaign.status);
  const now = new Date().toISOString();
  const patch = launched
    ? { status: 'active', next_send_at: now, error_message: null }
    : { status: 'pending', next_send_at: null, error_message: null };
  let resumed = 0;
  for (const slice of chunk(rows.map((r: any) => r.id as string))) {
    const { data, error: upErr } = await supabaseAdmin
      .from('campaign_contacts')
      .update(patch)
      .in('id', slice)
      .eq('status', 'paused')
      .is('waiting_for_task_id', null)
      .select('id');
    if (upErr) throw new AppError(upErr.message, 500);
    resumed += (data || []).length;
    resumed += await resumeWaitingOnTask(slice, patch.status);
  }

  // Paused enrolments keep a campaign from completing, but one that
  // completed before this shipped needs to run again to send.
  if (resumed > 0 && campaign.status === 'completed') {
    await supabaseAdmin.from('campaigns')
      .update({ status: 'running', completed_at: null })
      .eq('id', campaignId).eq('status', 'completed');
  }
  return resumed;
}

/* ─── By hand, from the command bar ───────────────────────────────────── */

/** The user's contacts at an address, or at every address on a domain. */
async function contactsFor(userId: string, target: string): Promise<{ ids: string[]; label: string }> {
  const t = target.trim().toLowerCase();
  const isEmail = t.includes('@');
  const domain = isEmail ? emailDomain(t) : t.replace(/^@/, '');
  if (!domain) throw new AppError('That is not an email address or a domain.', 400);
  if (!isEmail && isFreeMailDomain(domain)) {
    throw new AppError(`${domain} is a personal mail provider, not a company. Pause a single address instead.`, 400);
  }
  let q = supabaseAdmin.from('contacts').select('id, email').eq('user_id', userId);
  q = isEmail ? q.eq('email', t) : q.ilike('email', `%@${domain.replace(/[%_]/g, '')}`);
  const { data, error } = await q.limit(2000);
  if (error) throw new AppError(error.message, 500);
  const ids = (data || [])
    .filter((c: any) => isEmail || emailDomain(c.email) === domain)
    .map((c: any) => c.id as string);
  return { ids, label: isEmail ? t : domain };
}

/** Hold every live sequence to a person or a company. Returns how many. */
export async function pauseRecipient(userId: string, target: string): Promise<{ paused: number; contacts: number; label: string }> {
  const { ids, label } = await contactsFor(userId, target);
  let paused = 0;
  for (const slice of chunk(ids)) {
    const { data, error } = await supabaseAdmin
      .from('campaign_contacts')
      .update({ status: 'paused', next_send_at: null, error_message: `${MANUAL_PAUSE_PREFIX} for ${label}` })
      .in('contact_id', slice)
      .in('status', ['pending', 'active'])
      .select('id');
    if (error) throw new AppError(error.message, 500);
    paused += (data || []).length;
  }
  return { paused, contacts: ids.length, label };
}

/** Let a person's or company's paused sequences go again. */
export async function resumeRecipient(userId: string, target: string): Promise<{ resumed: number; label: string }> {
  const { ids, label } = await contactsFor(userId, target);
  const byCampaign = new Map<string, string[]>();
  for (const slice of chunk(ids)) {
    const { data, error } = await supabaseAdmin
      .from('campaign_contacts')
      .select('id, campaign_id')
      .in('contact_id', slice)
      .eq('status', 'paused');
    if (error) throw new AppError(error.message, 500);
    for (const r of data || []) byCampaign.set(r.campaign_id, [...(byCampaign.get(r.campaign_id) || []), r.id]);
  }
  let resumed = 0;
  for (const [campaignId, ccIds] of byCampaign) {
    // Owner-checked per campaign inside. A campaign that is not this
    // account's is skipped; any other failure is reported, not swallowed -
    // "nothing paused" when the resume failed would leave outreach stopped
    // while the user believes it is running.
    try {
      resumed += await resumePausedContacts(userId, campaignId, ccIds);
    } catch (e: any) {
      if (e?.statusCode !== 404) throw e;
    }
  }
  return { resumed, label };
}

/**
 * Stop one person's sequence in one campaign, and nobody else's.
 *
 * Named enrolments only, owner-checked through the campaign. The row is held
 * as 'paused' with a by-hand reason, so the company-pause "resume all" leaves
 * it alone and only a resume that names it (resumePausedContacts with its id)
 * lets it go again. Rows that already finished, replied or bounced are left
 * as they are: there is nothing left to stop.
 */
export async function pauseEnrolments(
  userId: string,
  campaignId: string,
  campaignContactIds: string[],
): Promise<number> {
  const ids = campaignContactIds.filter((x) => typeof x === 'string' && x).slice(0, 1000);
  if (ids.length === 0) return 0;
  const { data: campaign, error: cErr } = await supabaseAdmin
    .from('campaigns')
    .select('id, user_id')
    .eq('id', campaignId)
    .maybeSingle();
  if (cErr) throw new AppError(cErr.message, 500);
  if (!campaign || campaign.user_id !== userId) throw new AppError('Campaign not found', 404);

  let paused = 0;
  for (const slice of chunk(ids)) {
    const { data, error } = await supabaseAdmin
      .from('campaign_contacts')
      .update({ status: 'paused', next_send_at: null, error_message: `${MANUAL_PAUSE_PREFIX} from the inbox` })
      .eq('campaign_id', campaignId)
      .in('id', slice)
      .in('status', ['pending', 'active'])
      .select('id');
    if (error) throw new AppError(error.message, 500);
    paused += (data || []).length;
  }
  return paused;
}
