import { supabaseAdmin } from '../config/supabase.js';
import { AppError } from '../middleware/error.middleware.js';
import { pickStep } from './campaign-steps.service.js';
import { planPositionMoves, liveSequenceService } from './live-sequence.service.js';
import { campaignsService, liveCampaignPatch, sameValue, UPDATABLE_CAMPAIGN_FIELDS } from './campaigns.service.js';

/*
 * Editing a running campaign with your eyes open.
 *
 * Other tools let you change a live campaign and hope you know who it
 * reaches. Here every change is described in people before it is saved
 * (preview), the save says the same thing in the campaign's history
 * (campaign_changes, migration 126), and the newest change can be undone
 * for a few minutes. The words come from the same planner that moves
 * people when the steps change (live-sequence), run as a dry run, so the
 * review and the real save cannot disagree.
 */

export const UNDO_WINDOW_MS = 10 * 60_000;

const OPEN = new Set(['pending', 'active', 'paused', 'error']);
const COPY_FIELDS = ['subject', 'subject_b', 'body_html', 'body_html_b', 'body_text', 'linkedin_note', 'thread_mode'];
const WAIT_FIELDS = ['delay_days', 'delay_hours', 'delay_minutes', 'linkedin_wait_days'];
const OTHER_FIELDS = ['step_type', 'skip_if_replied', 'condition_field', 'condition_operator', 'condition_value',
  'true_branch_step', 'false_branch_step', 'webhook_event', 'webhook_timeout_hours'];

const SETTING_LABELS: Record<string, string> = {
  name: 'Name',
  smtp_account_id: 'Sending mailbox',
  timezone: 'Timezone',
  send_window_start: 'Sending hours',
  send_window_end: 'Sending hours',
  send_days: 'Sending days',
  daily_limit: 'Daily limit',
  delay_between_emails: 'Gap between emails',
  delay_between_emails_min: 'Gap between emails',
  delay_between_emails_max: 'Gap between emails',
  stop_on_reply: 'Stop on reply',
  ab_auto_promote: 'A/B auto-promote',
  send_in_recipient_timezone: "Send in each person's timezone",
  track_opens: 'Open tracking',
  track_clicks: 'Click tracking',
  include_unsubscribe: 'Unsubscribe link',
  blackout_dates: 'Closed days',
  send_lights: 'Who it emails',
  dcs_threshold: 'Sending threshold',
};

export type ChangeKind = 'added' | 'reworded' | 'timing' | 'changed' | 'moved' | 'removed' | 'settings' | 'finished';
export interface ChangeLine { kind: ChangeKind; text: string; people: number }

interface Person {
  status: string;
  current_step_order: number | null;
  next_send_at: string | null;
  waiting_for_webhook: string | null;
  waiting_for_task_id: string | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const stepWord = (type?: string) =>
  type === 'email' || !type ? 'email' : type === 'delay' ? 'wait' : type === 'condition' ? 'condition' : type?.startsWith('linkedin') ? 'LinkedIn step' : 'step';

/** Everyone enrolled in a campaign, in pages: a campaign can hold thousands. */
async function loadPeople(campaignId: string): Promise<Person[]> {
  const out: Person[] = [];
  const PAGE = 1000;
  // Paged by id rather than by offset, so page 50 costs what page 1 does.
  let after: string | null = null;
  for (;;) {
    let q = supabaseAdmin
      .from('campaign_contacts')
      .select('id, status, current_step_order, next_send_at, waiting_for_webhook, waiting_for_task_id')
      .eq('campaign_id', campaignId);
    if (after) q = q.gt('id', after);
    const { data, error } = await q.order('id').limit(PAGE);
    if (error) throw new AppError(error.message, 500);
    out.push(...((data || []) as Person[]));
    if (!data || data.length < PAGE) break;
    after = (data[data.length - 1] as any).id;
  }
  return out;
}

const inFlight = (p: Person) =>
  p.status === 'active' && p.next_send_at === null && !p.waiting_for_webhook && !p.waiting_for_task_id;

/** How many have already been sent each step, by step id. */
async function sentCounts(campaignId: string, stepIds: string[]): Promise<Map<string, number>> {
  const counts = await Promise.all(stepIds.map(async (id) => {
    const { count } = await supabaseAdmin
      .from('campaign_activities')
      .select('id', { count: 'exact', head: true })
      // campaign first: it is indexed, step_id is not.
      .eq('campaign_id', campaignId)
      .eq('step_id', id)
      .eq('activity_type', 'sent');
    return [id, count || 0] as const;
  }));
  return new Map(counts);
}

const IN_CHUNK = 150;
const MAX_STEPS = 50;
/** A removed step whose history is bigger than this cannot be undone. */
const MAX_RELINK = 20_000;

/** Every activity id recorded against a step, so an undo can give it back. */
async function activityIdsFor(campaignId: string, stepId: string): Promise<string[] | null> {
  const ids: string[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin
      .from('campaign_activities').select('id')
      .eq('campaign_id', campaignId).eq('step_id', stepId)
      .order('id').range(from, from + PAGE - 1);
    if (error) throw new AppError(error.message, 500);
    ids.push(...(data || []).map((r: any) => r.id as string));
    if (ids.length > MAX_RELINK) return null;
    if (!data || data.length < PAGE) break;
  }
  return ids;
}

/** The parts of a step a person reads or waits on, for comparing two versions. */
function stepContent(s: any): Record<string, any> {
  const out: Record<string, any> = pickStep(s);
  delete out.step_order;
  return out;
}

/** People who finished without replying: who an added last step could still reach. */
async function finishedWithoutReply(campaignId: string): Promise<string[]> {
  const ids: string[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin
      .from('campaign_contacts').select('id').eq('campaign_id', campaignId).eq('status', 'completed')
      .order('id').range(from, from + PAGE - 1);
    if (error) throw new AppError(error.message, 500);
    ids.push(...(data || []).map((r: any) => r.id as string));
    if (!data || data.length < PAGE) break;
  }
  if (ids.length === 0) return [];
  // With stop-on-reply off a person who replied still finishes as
  // 'completed': a reply on record keeps them out all the same.
  const replied = new Set<string>();
  // Ids travel in the URL, so the chunks stay small enough for any proxy.
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const { data, error } = await supabaseAdmin
      .from('campaign_activities').select('campaign_contact_id')
      .in('campaign_contact_id', ids.slice(i, i + IN_CHUNK)).eq('activity_type', 'replied');
    if (error) throw new AppError(error.message, 500);
    for (const r of data || []) replied.add((r as any).campaign_contact_id);
  }
  return ids.filter((id) => !replied.has(id));
}

function normalSetting(key: string, v: unknown): unknown {
  if ((key === 'send_window_start' || key === 'send_window_end') && typeof v === 'string') return v.slice(0, 5);
  return v;
}

function describeSetting(key: string, after: Record<string, any>, before: Record<string, any>): string {
  const label = SETTING_LABELS[key] || key;
  const v = (k: string) => (k in after ? after[k] : before[k]);
  if (key === 'send_window_start' || key === 'send_window_end') {
    return `${label} now ${String(v('send_window_start') || '00:00').slice(0, 5)} to ${String(v('send_window_end') || '23:59').slice(0, 5)}`;
  }
  if (key.startsWith('delay_between_emails')) {
    const min = v('delay_between_emails_min') ?? v('delay_between_emails');
    const max = v('delay_between_emails_max') ?? v('delay_between_emails');
    return `${label} now ${min} to ${max} seconds`;
  }
  const val = after[key];
  if (typeof val === 'boolean') return `${label} ${val ? 'on' : 'off'}`;
  if (key === 'send_days' && Array.isArray(val)) return `${label} now ${val.map((d) => String(d).slice(0, 3)).map((d) => d[0].toUpperCase() + d.slice(1)).join(', ') || 'none'}`;
  if (key === 'blackout_dates' && Array.isArray(val)) return `${label}: ${plural(val.length, 'day')}`;
  if (key === 'send_lights' && Array.isArray(val)) return `${label}: ${val.join(', ')} addresses`;
  if (key === 'smtp_account_id') return `${label} changed`;
  if (val === null || val === undefined || val === '') return `${label} cleared`;
  return `${label} now ${val}`;
}

export interface LivePlan {
  lines: ChangeLine[];
  peopleReached: number;
  finishedEligible: number;
  finishedIds: string[];
  appendedFrom: number | null;
  settingsPatch: Record<string, any>;
  settingsBefore: Record<string, any>;
  stepsBefore: any[];
  status: string;
}

export const liveEditService = {
  /**
   * Per step: how many have had it, how many will still reach it, and how
   * many get it in the next 24 hours. "Will still reach it" is linear, as
   * the sender is: everyone open whose place is at or before the step.
   */
  async stepCounts(userId: string, campaignId: string) {
    await campaignsService.assertOwnership(userId, campaignId);
    const steps = await liveSequenceService.list(campaignId);
    const [people, had] = await Promise.all([loadPeople(campaignId), sentCounts(campaignId, steps.map((s: any) => s.id))]);
    const soon = Date.now() + 24 * 3_600_000;
    return steps.map((s: any, i: number) => {
      let waiting = 0;
      let next24h = 0;
      for (const p of people) {
        if (!OPEN.has(p.status)) continue;
        const place = p.current_step_order || 0;
        // Past it, or being sent it right now: not waiting for it.
        if (place > i || (place === i && inFlight(p))) continue;
        waiting++;
        if (place === i && p.status === 'active' && p.next_send_at && Date.parse(p.next_send_at) <= soon) next24h++;
      }
      return { step_id: s.id, step_order: i, had: had.get(s.id) || 0, waiting, next24h };
    });
  },

  /** What a save would do, in people. Nothing is written. */
  async plan(userId: string, campaignId: string, input: any): Promise<LivePlan> {
    const campaign = await campaignsService.get(userId, campaignId);
    const rawSteps: any[] = Array.isArray(input?.steps) ? input.steps : [];
    if (rawSteps.length === 0) throw new AppError('A campaign needs at least one step', 400);

    if (rawSteps.length > MAX_STEPS) throw new AppError(`A campaign can have at most ${MAX_STEPS} steps`, 400);
    if (campaign.status === 'completed' || campaign.status === 'cancelled') {
      throw new AppError('This campaign has finished, so its steps can no longer change. Duplicate it to run a new version.', 400);
    }

    const before: any[] = await liveSequenceService.list(campaignId);
    const oldIds = before.map((s) => s.id as string);
    const byId = new Map(before.map((s) => [s.id as string, s]));
    // Checked here as well as in the save, so the review never describes a
    // save that would then be refused, and nothing is written half-way.
    const seenIds = new Set<string>();
    for (const raw of rawSteps) {
      const rid = typeof raw?.id === 'string' && raw.id ? raw.id as string : null;
      if (!rid) continue;
      if (!byId.has(rid)) throw new AppError('One of these steps is no longer in this campaign. Reload and try again.', 409);
      if (seenIds.has(rid)) throw new AppError('The same step appears twice', 400);
      seenIds.add(rid);
    }
    const steps: Array<Record<string, any> & { id: string | null }> = rawSteps.map((raw: any, i: number) => ({
      ...pickStep(raw), step_order: i, id: typeof raw?.id === 'string' && byId.has(raw.id) ? raw.id as string : null,
    }));
    const newIds = steps.map((s) => s.id || '');
    const emailIds = new Set(before.filter((s) => (s.step_type || 'email') === 'email').map((s) => s.id as string));
    const { idle, inflight } = planPositionMoves(oldIds, newIds, emailIds);

    const [people, had] = await Promise.all([loadPeople(campaignId), sentCounts(campaignId, oldIds)]);
    const open = people.filter((p) => OPEN.has(p.status));
    const newPlace = (p: Person) => {
      const c = p.current_step_order || 0;
      if (inFlight(p)) { const m = inflight[String(c)]; return m === undefined || m === c ? c + 1 : m; }
      return idle[String(c)] ?? c;
    };
    const places = open.map(newPlace);
    const reachAt = (k: number) => places.filter((pl) => pl <= k).length;

    const lines: ChangeLine[] = [];
    let furthest = -1;

    // Moved: kept steps whose order among the kept ones changed.
    const keptOld = oldIds.filter((id) => newIds.includes(id));
    const keptNew = newIds.filter((id) => id && keptOld.includes(id));
    const moved = new Set(keptNew.filter((id, i) => keptOld[i] !== id));

    steps.forEach((s, k) => {
      const label = `Step ${k + 1}`;
      if (!s.id) {
        const n = reachAt(k);
        furthest = Math.max(furthest, k);
        lines.push({ kind: 'added', people: n, text: `New ${stepWord(s.step_type)} as ${label.toLowerCase()}: ${plural(n, 'person', 'people')} will get it.` });
        return;
      }
      const old = byId.get(s.id)!;
      const differs = (keys: string[]) => keys.some((key) => key in s && !sameValue(old[key], (s as any)[key]));
      const copy = differs(COPY_FIELDS);
      const wait = differs(WAIT_FIELDS);
      const other = differs(OTHER_FIELDS);
      if (!copy && !wait && !other && !moved.has(s.id)) return;
      const n = reachAt(k);
      const got = had.get(s.id) || 0;
      furthest = Math.max(furthest, k);
      const what = moved.has(s.id) ? `moved to position ${k + 1}` : copy ? 'reworded' : wait ? 'wait changed' : 'changed';
      const kind: ChangeKind = moved.has(s.id) ? 'moved' : copy ? 'reworded' : wait ? 'timing' : 'changed';
      lines.push({
        kind, people: n,
        text: `${label} ${what}: ${plural(n, 'person', 'people')} who haven't had it get the new version.${got > 0 ? ` ${plural(got, 'person', 'people')} already had it and keep what they got.` : ''}`,
      });
    });

    before.forEach((s, i) => {
      if (newIds.includes(s.id)) return;
      const waiting = open.filter((p) => (p.current_step_order || 0) === i).length;
      const got = had.get(s.id) || 0;
      lines.push({
        kind: 'removed', people: waiting,
        text: `Old step ${i + 1} (${stepWord(s.step_type)}) removed: ${plural(waiting, 'person', 'people')} waiting for it move on to the next step.${got > 0 ? ` Its ${plural(got, 'send')} stay in the totals.` : ''}`,
      });
    });

    // Steps added after everything that already existed: the only ones a
    // finished person could be given without reliving the rest.
    // A sequence replaced outright has nothing "after the end" to add:
    // giving finished people all of it would restart them from scratch.
    const lastKept = Math.max(-1, ...steps.map((s, k) => (s.id ? k : -1)));
    const tail = lastKept < 0 ? -1 : steps.findIndex((s, k) => !s.id && k > lastKept);
    const appendedFrom = tail === -1 ? null : tail;
    const finishedIds = appendedFrom === null ? [] : await finishedWithoutReply(campaignId);
    const finishedEligible = finishedIds.length;

    // Settings.
    let settingsPatch: Record<string, any> = {};
    const settingsBefore: Record<string, any> = {};
    if (input?.settings && typeof input.settings === 'object') {
      // Only fields a campaign may change at all; a draft's patch is
      // otherwise passed through as given.
      const patch = Object.fromEntries(Object.entries(liveCampaignPatch(campaign, input.settings))
        .filter(([key]) => UPDATABLE_CAMPAIGN_FIELDS.has(key)));
      const seenLabels = new Set<string>();
      for (const [key, value] of Object.entries(patch)) {
        if (sameValue(normalSetting(key, (campaign as any)[key]), normalSetting(key, value))) continue;
        settingsPatch[key] = value;
        settingsBefore[key] = (campaign as any)[key] ?? null;
        const label = SETTING_LABELS[key] || key;
        if (seenLabels.has(label)) continue;
        seenLabels.add(label);
        lines.push({ kind: 'settings', people: open.length, text: describeSetting(key, patch, campaign as any) });
      }
    }
    if (Object.keys(settingsPatch).length > 0) furthest = Infinity;

    const peopleReached = furthest === Infinity ? open.length : furthest >= 0 ? reachAt(furthest) : 0;
    return {
      lines, peopleReached, finishedEligible, finishedIds, appendedFrom,
      settingsPatch, settingsBefore, stepsBefore: before, status: campaign.status,
    };
  },

  async preview(userId: string, campaignId: string, input: any) {
    const p = await this.plan(userId, campaignId, input);
    return { lines: p.lines, people_reached: p.peopleReached, finished_eligible: p.finishedEligible };
  },

  /**
   * Save steps and settings together, optionally give an added last step to
   * people who finished without replying, and record it all as one change.
   */
  async save(userId: string, campaignId: string, input: any, opts: { undoOf?: string } = {}) {
    const plan = await this.plan(userId, campaignId, input);
    const live = ['scheduled', 'running', 'paused'].includes(plan.status);

    // Removing a step clears it from its activities (ON DELETE SET NULL),
    // which is what the sender checks to never send a step twice. Keep
    // which activities were its, so an undo can hand them back.
    const keptIds = new Set((input.steps as any[]).map((s) => s?.id).filter(Boolean));
    const stepsBefore = live
      ? await Promise.all(plan.stepsBefore.map(async (s) => (keptIds.has(s.id)
        ? s : { ...s, _activity_ids: await activityIdsFor(campaignId, s.id) })))
      : plan.stepsBefore;

    // Steps first: they carry the check that nobody else changed the
    // sequence meanwhile, so a refused save writes nothing at all.
    const result = await liveSequenceService.save(userId, campaignId, input.steps);
    if (Object.keys(plan.settingsPatch).length > 0) {
      await campaignsService.update(userId, campaignId, plan.settingsPatch);
    }

    const lines = [...plan.lines];
    let reopened = 0;
    if (input?.include_finished === true && plan.appendedFrom !== null && live) {
      reopened = await this.reopenFinished(campaignId, plan.appendedFrom, result.steps, plan.finishedIds);
      if (reopened > 0) {
        lines.push({ kind: 'finished', people: reopened, text: `${plural(reopened, 'person', 'people')} who finished without replying will get the new step too.` });
      }
    }

    let changeId: string | null = null;
    if (live && lines.length > 0) {
      changeId = await this.record(userId, campaignId, {
        lines,
        stepsBefore,
        stepsAfter: result.steps,
        settingsBefore: plan.settingsBefore,
        settingsAfter: plan.settingsPatch,
        peopleReached: plan.peopleReached + reopened,
        undoOf: opts.undoOf ?? null,
      });
    }
    return { ...result, change_id: changeId, lines, reopened };
  },

  /** Put finished, non-replied people on the first added last step. */
  async reopenFinished(campaignId: string, fromOrder: number, steps: any[], known?: string[]): Promise<number> {
    const ids = known ?? await finishedWithoutReply(campaignId);
    const step = steps.find((s: any) => s.step_order === fromOrder);
    if (!step || ids.length === 0) return 0;
    const waitMs = ((step.delay_days || 0) * 86400000) + ((step.delay_hours || 0) * 3600000) + ((step.delay_minutes || 0) * 60000);
    const nextSendAt = new Date(Date.now() + (step.step_type === 'email' || String(step.step_type).startsWith('linkedin') ? waitMs : 0)).toISOString();
    let n = 0;
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const { data, error } = await supabaseAdmin
        .from('campaign_contacts')
        .update({ status: 'active', current_step_order: fromOrder, next_send_at: nextSendAt, completed_at: null })
        .in('id', ids.slice(i, i + IN_CHUNK))
        .eq('campaign_id', campaignId)
        .eq('status', 'completed')
        .select('id');
      if (error) throw new AppError(error.message, 500);
      n += data?.length || 0;
    }
    return n;
  },

  async record(userId: string, campaignId: string, c: {
    lines: ChangeLine[]; stepsBefore: any[]; stepsAfter: any[];
    settingsBefore: Record<string, any>; settingsAfter: Record<string, any>;
    peopleReached: number; undoOf: string | null;
  }): Promise<string | null> {
    const summary = (c.undoOf ? 'Undid the last change: ' : '') + summarise(c.lines);
    const { data, error } = await supabaseAdmin.from('campaign_changes').insert({
      campaign_id: campaignId,
      user_id: userId,
      summary: summary.slice(0, 500),
      lines: c.lines,
      steps_before: c.stepsBefore,
      steps_after: c.stepsAfter,
      settings_before: c.settingsBefore,
      settings_after: c.settingsAfter,
      people_reached: c.peopleReached,
      undo_of: c.undoOf,
    }).select('id').single();
    // Before 126 there is nowhere to write the history; the change itself
    // has already been saved, so that is all that is lost.
    if (error) { console.warn(`[LiveEdit] Could not record the change: ${error.message}`); return null; }
    return data?.id ?? null;
  },

  async history(userId: string, campaignId: string) {
    await campaignsService.assertOwnership(userId, campaignId);
    const { data, error } = await supabaseAdmin
      .from('campaign_changes')
      .select('id, summary, lines, people_reached, undo_of, undone_at, created_at')
      .eq('campaign_id', campaignId)
      .order('created_at', { ascending: false })
      .limit(25);
    if (error) return { changes: [], available: false };
    const rows = data || [];
    const newest = rows[0];
    const undoable = newest && !newest.undone_at && !newest.undo_of
      && Date.now() - Date.parse(newest.created_at) < UNDO_WINDOW_MS ? newest.id : null;
    return {
      available: true,
      changes: rows.map((r: any) => ({
        ...r,
        can_undo: r.id === undoable,
        undo_until: r.id === undoable ? new Date(Date.parse(r.created_at) + UNDO_WINDOW_MS).toISOString() : null,
      })),
    };
  },

  /**
   * Put the steps and settings back as they were before the newest change.
   * People are moved by the same rules as any edit, so nothing anyone has
   * already been sent goes again; emails already sent stay sent.
   */
  async undo(userId: string, campaignId: string, changeId: string) {
    await campaignsService.assertOwnership(userId, campaignId);
    const { data: newest, error } = await supabaseAdmin
      .from('campaign_changes')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new AppError('Could not load the change history. Try again in a moment.', 500);
    if (!newest || newest.id !== changeId) throw new AppError('Only the most recent change can be undone.', 409);
    if (newest.undone_at) throw new AppError('That change has already been undone.', 409);
    if (newest.undo_of) throw new AppError('That change was itself an undo.', 409);
    if (Date.now() - Date.parse(newest.created_at) >= UNDO_WINDOW_MS) {
      throw new AppError('Changes can be undone for 10 minutes. Edit the campaign to change it back.', 409);
    }

    // Undo puts back exactly what this change changed. If anything was
    // edited since (a wording fix, a promoted A/B winner, another tab),
    // going back would silently throw that away too, so it is refused.
    const nowSteps: any[] = await liveSequenceService.list(campaignId);
    const after: any[] = newest.steps_after || [];
    const sameSteps = nowSteps.length === after.length
      && nowSteps.every((s, i) => s.id === after[i]?.id && sameValue(stepContent(s), stepContent(after[i])));
    const campaign = await campaignsService.get(userId, campaignId);
    const sameSettings = Object.entries(newest.settings_after || {})
      .every(([k, v]) => sameValue(normalSetting(k, (campaign as any)[k]), normalSetting(k, v)));
    if (!sameSteps || !sameSettings) {
      throw new AppError('The campaign was edited again after this change, so it cannot be undone automatically. Edit the campaign to change it back.', 409);
    }

    const current = new Set(nowSteps.map((s: any) => s.id as string));
    const before: any[] = newest.steps_before || [];
    if (before.some((s) => !current.has(s.id) && s._activity_ids === null)) {
      throw new AppError('This change removed a step with too much history to restore automatically. Edit the campaign to add it back.', 409);
    }
    // A step the change removed no longer exists: it comes back as a new
    // step with the same content, and gets its history back below.
    const steps = before.map((s) => (current.has(s.id) ? s : { ...s, id: undefined }));

    // Claimed first, so a double click cannot undo twice; and only while it
    // is still the newest change, so a save from another tab is not undone.
    const { data: claimed } = await supabaseAdmin
      .from('campaign_changes').update({ undone_at: new Date().toISOString() })
      .eq('id', changeId).is('undone_at', null).select('id').maybeSingle();
    if (!claimed) throw new AppError('That change has already been undone.', 409);
    const release = () => supabaseAdmin.from('campaign_changes').update({ undone_at: null }).eq('id', changeId);
    const { data: stillNewest } = await supabaseAdmin
      .from('campaign_changes').select('id').eq('campaign_id', campaignId)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (stillNewest?.id !== changeId) {
      await release();
      throw new AppError('Only the most recent change can be undone.', 409);
    }

    let result;
    try {
      result = await this.save(userId, campaignId, { steps, settings: newest.settings_before || {} }, { undoOf: changeId });
    } catch (err) {
      await release();
      throw err;
    }

    // Give restored steps their history back, so the sender sees who
    // already had them and does not send them again.
    const restored = result.steps as any[];
    for (let i = 0; i < before.length; i++) {
      const ids: string[] = before[i]._activity_ids || [];
      const newId = restored[i]?.id;
      if (current.has(before[i].id) || !newId || ids.length === 0) continue;
      for (let j = 0; j < ids.length; j += IN_CHUNK) {
        const { error: relinkErr } = await supabaseAdmin.from('campaign_activities')
          .update({ step_id: newId }).in('id', ids.slice(j, j + IN_CHUNK))
          .eq('campaign_id', campaignId).is('step_id', null);
        if (relinkErr) console.error(`[LiveEdit] Could not restore history of a step: ${relinkErr.message}`);
      }
    }

    // Anyone left past the end (for example people given a last step this
    // change added) has finished.
    const { error: doneErr } = await supabaseAdmin.from('campaign_contacts')
      .update({ status: 'completed', completed_at: new Date().toISOString(), next_send_at: null })
      .eq('campaign_id', campaignId).in('status', ['active', 'pending'])
      .gte('current_step_order', restored.length);
    if (doneErr) console.error(`[LiveEdit] Could not finish people past the end: ${doneErr.message}`);
    return result;
  },
};

/** "Reworded step 3, added step 4 and changed sending hours" from the lines. */
export function summarise(lines: ChangeLine[]): string {
  const bits = lines.map((l) => {
    if (l.kind === 'settings' || l.kind === 'finished') return l.text.replace(/\.$/, '');
    const m = l.text.match(/^(New [^:]+|Step \d+ [^:]+|Old step \d+[^:]*)/);
    return m ? m[1] : l.text;
  });
  if (bits.length === 0) return 'No changes';
  if (bits.length <= 3) return bits.join('; ');
  return `${bits.slice(0, 3).join('; ')} and ${bits.length - 3} more`;
}
