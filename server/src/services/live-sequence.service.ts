import { supabaseAdmin } from '../config/supabase.js';
import { AppError } from '../middleware/error.middleware.js';
import { isLinkedinStep } from '@lemlist/shared';
import { pickStep } from './campaign-steps.service.js';

/*
 * Changing the shape of a campaign while it runs.
 *
 * People part-way through a sequence keep their place as a step number
 * (campaign_contacts.current_step_order). Before this, adding, removing or
 * moving a step on a launched campaign was refused outright, because every
 * one of those changes what the numbers mean.
 *
 * The rule now: a person carries on straight after the last step they have
 * already received, as that step sits in the new sequence.
 *   - A step they already received is never sent to them again, wherever
 *     it moves.
 *   - A step added after their place, or an edited later step, reaches
 *     them as normal.
 *   - A step added before their place does not: they are past that point.
 *   - Removing the step they are waiting on moves them to the one after it.
 * (Moved steps: see planPositionMoves.)
 * Someone whose current step is being sent at that moment counts it as
 * received (it will be by the time anything reads their place again). One
 * corner is not covered: if that very step is moved in front of a step
 * they have not had, the send under way moves them one past it as usual
 * and they miss that one step. Nothing is ever sent twice.
 *
 * The steps are rewritten and everyone is moved in one database
 * transaction (migration 125), so the sender never reads new steps with
 * old places.
 */

export type PositionMap = Record<string, number>;

/**
 * Old place -> new place, for the places that change.
 *
 * Linear on purpose: "received" means every step before the person's
 * place. A condition branch can jump a person past steps they never got;
 * they are treated as past those steps too, which is where they are.
 *
 * Normally a person carries on straight after the last step they received,
 * in its new position. But when a step they already got is moved later
 * than steps they have not had yet, that would skip those. If every
 * received step in the way is an email, they go back to the first step
 * they have not had instead: the sender never sends the same email step to
 * one person twice (it checks for its 'sent' record and moves on), so the
 * moved emails are passed over and nothing is lost. A received LinkedIn
 * or other step in the way has no such check, so then the straight rule
 * holds and nothing is repeated.
 */
export function planPositionMoves(
  oldIds: string[],
  newIds: string[],
  emailIds: ReadonlySet<string> = new Set(),
): { idle: PositionMap; inflight: PositionMap } {
  const newPos = new Map<string, number>();
  newIds.forEach((id, i) => { if (id) newPos.set(id, i); });

  const resumeAfter = (receivedCount: number): number => {
    const received = oldIds.slice(0, Math.min(receivedCount, oldIds.length));
    let last = -1;
    for (const id of received) {
      const at = newPos.get(id);
      if (at !== undefined && at > last) last = at;
    }
    const straight = last + 1;
    // The earliest step they were still due, wherever it sits now.
    let due = Infinity;
    for (const id of oldIds.slice(received.length)) {
      const at = newPos.get(id);
      if (at !== undefined && at < due) due = at;
    }
    if (due >= straight) return straight;
    const inTheWay = received.filter((id) => (newPos.get(id) ?? -1) >= due);
    return inTheWay.every((id) => emailIds.has(id)) ? due : straight;
  };

  const idle: PositionMap = {};
  const inflight: PositionMap = {};
  // Places run 0..n: n is "past the last step", where a finished-but-not-
  // yet-completed person sits for a moment.
  for (let c = 0; c <= oldIds.length; c++) {
    const waiting = resumeAfter(c);
    if (waiting !== c) idle[String(c)] = waiting;
    if (c < oldIds.length) {
      // The send under way will move them on by one itself
      // (advanceToNextStep), so only a different destination is written.
      // The write makes that advance miss its guard, and the sender then
      // schedules them from where they were put (resumeAfterLiveEdit).
      const sending = resumeAfter(c + 1);
      if (sending !== c + 1) inflight[String(c)] = sending;
    }
  }
  return { idle, inflight };
}

/** True when the old and new id lists are the same steps in the same order. */
function sameShape(oldIds: string[], newIds: (string | null)[]): boolean {
  return oldIds.length === newIds.length && oldIds.every((id, i) => id === newIds[i]);
}

const MAX_STEPS = 50;

export const liveSequenceService = {
  /**
   * Save a whole sequence for a campaign at any stage before it finishes.
   * `steps` is the full list in its new order: existing steps carry their
   * id, new ones do not, and a step left out is removed.
   */
  async save(userId: string, campaignId: string, input: unknown): Promise<{ steps: any[]; moved: number }> {
    if (!Array.isArray(input)) throw new AppError('steps must be a list', 400);
    if (input.length === 0) throw new AppError('A campaign needs at least one step', 400);
    if (input.length > MAX_STEPS) throw new AppError(`A campaign can have at most ${MAX_STEPS} steps`, 400);

    const { data: campaign, error: campErr } = await supabaseAdmin
      .from('campaigns')
      .select('id, status')
      .eq('id', campaignId)
      .eq('user_id', userId)
      .maybeSingle();
    if (campErr) throw new AppError(campErr.message, 500);
    if (!campaign) throw new AppError('Campaign not found', 404);
    if (campaign.status === 'completed' || campaign.status === 'cancelled') {
      throw new AppError('This campaign has finished, so its steps can no longer change. Duplicate it to run a new version.', 400);
    }

    const { data: current, error: stepsErr } = await supabaseAdmin
      .from('campaign_steps')
      .select('id, step_type')
      .eq('campaign_id', campaignId)
      .order('step_order')
      .order('id');
    if (stepsErr) throw new AppError(stepsErr.message, 500);
    const oldIds = (current || []).map((s: any) => s.id as string);
    const known = new Set(oldIds);

    const seen = new Set<string>();
    const steps = input.map((raw: any, i: number) => {
      const step: Record<string, any> = { ...pickStep(raw), step_order: i };
      const id = typeof raw?.id === 'string' && raw.id ? raw.id : null;
      if (id) {
        if (!known.has(id)) throw new AppError('One of these steps is no longer in this campaign. Reload and try again.', 409);
        if (seen.has(id)) throw new AppError('The same step appears twice', 400);
        seen.add(id);
        step.id = id;
      }
      if (!step.step_type) step.step_type = raw?.step_type || 'email';
      return step;
    });

    const newIds = steps.map((s) => (s.id as string | undefined) ?? '');
    const emailIds = new Set((current || []).filter((s: any) => (s.step_type || 'email') === 'email').map((s: any) => s.id as string));
    const { idle, inflight } = planPositionMoves(oldIds, newIds, emailIds);

    const { data: moved, error } = await supabaseAdmin.rpc('apply_live_sequence', {
      p_campaign_id: campaignId,
      p_expected_step_ids: oldIds,
      p_steps: steps,
      p_idle_map: idle,
      p_inflight_map: inflight,
    });
    if (error) {
      const msg = error.message || '';
      if (/sequence_changed/.test(msg)) {
        throw new AppError('The steps changed while you were editing. Reload to see the latest, then make your change again.', 409);
      }
      if (/unknown_step/.test(msg)) {
        throw new AppError('One of these steps is no longer in this campaign. Reload and try again.', 409);
      }
      if (/apply_live_sequence/.test(msg) || (error as any).code === 'PGRST202') {
        // Without 125 only a same-shape save is safe: nobody's place moves.
        if (!sameShape(oldIds, newIds)) {
          throw new AppError(
            'Adding, removing or moving steps on a launched campaign needs database update 125. ' +
            'Wording, timing and settings can still be changed.',
            503,
          );
        }
        for (const step of steps) {
          const { id, ...patch } = step;
          const { error: upErr } = await supabaseAdmin
            .from('campaign_steps').update(patch).eq('id', id).eq('campaign_id', campaignId);
          if (upErr) throw new AppError(upErr.message, 500);
        }
        return { steps: await this.list(campaignId), moved: 0 };
      }
      throw new AppError(msg, 500);
    }

    return { steps: await this.list(campaignId), moved: Number(moved) || 0 };
  },

  async list(campaignId: string): Promise<any[]> {
    const { data, error } = await supabaseAdmin
      .from('campaign_steps')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('step_order');
    if (error) throw new AppError(error.message, 500);
    return data || [];
  },
};

function builtinWaitMs(step: any): number {
  return step && (step.step_type === 'email' || isLinkedinStep(step.step_type))
    ? ((step.delay_days || 0) * 86400000) + ((step.delay_hours || 0) * 3600000) + ((step.delay_minutes || 0) * 60000)
    : 0;
}

/**
 * A step finished for someone whose place a live edit moved while it was
 * being sent. The edit already put them where they carry on from, with the
 * step just sent counted as received; this only sets when their next step
 * is due, from the steps as they are now. With nothing left they are made
 * due at once, and the sender completes them. Anything else (a reply, a
 * pause, a faster run) means the place is not this caller's to touch.
 */
export async function resumeAfterLiveEdit(campaignContactId: string, fromOrder: number): Promise<void> {
  const { data: cc } = await supabaseAdmin
    .from('campaign_contacts')
    .select('id, campaign_id, status, current_step_order, next_send_at, waiting_for_webhook, waiting_for_task_id')
    .eq('id', campaignContactId)
    .maybeSingle();
  if (!cc || cc.status !== 'active' || cc.next_send_at !== null) return;
  if (cc.waiting_for_webhook || cc.waiting_for_task_id) return;
  const place = cc.current_step_order || 0;
  if (place === fromOrder) return;

  const { data: step } = await supabaseAdmin
    .from('campaign_steps')
    .select('step_type, delay_days, delay_hours, delay_minutes')
    .eq('campaign_id', cc.campaign_id)
    .eq('step_order', place)
    .limit(1)
    .maybeSingle();
  await supabaseAdmin
    .from('campaign_contacts')
    .update({ next_send_at: new Date(Date.now() + builtinWaitMs(step)).toISOString() })
    .eq('id', campaignContactId)
    .eq('current_step_order', place)
    .is('next_send_at', null);
  console.log(`[Sequence] Contact ${campaignContactId}: steps changed mid-send - carries on from step ${place}`);
}
