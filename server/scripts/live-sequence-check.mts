/* ═══════════════════════════════════════════════════════════════════════
   Editing a campaign while it runs.

   People part-way through a sequence keep their place as a step number.
   Adding, removing or moving a step changes what the numbers mean, so the
   steps of a launched campaign used to be frozen. Now they are not, and
   the promise is:
     - a step somebody already received is never sent to them again;
     - steps after their place (new or edited) still reach them;
     - nobody has to pause the campaign.
   This drives planPositionMoves through every kind of edit, including
   random ones, and checks that promise person by person. It also pins the
   settings a live campaign may change, and the guard that keeps a send
   under way from writing back a place worked out from old steps.

   Run: npx tsx scripts/live-sequence-check.mts
   ═══════════════════════════════════════════════════════════════════════ */

process.env.SUPABASE_URL ||= 'http://localhost:54321';
process.env.SUPABASE_ANON_KEY ||= 'check';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'check';
process.env.TRACKING_SECRET ||= 'check-secret-at-least-16';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.STRIPE_SECRET_KEY ||= '';

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { planPositionMoves } = await import('../src/services/live-sequence.service.js');
const { liveCampaignPatch, LIVE_CAMPAIGN_FIELDS } = await import('../src/services/campaigns.service.js');

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8');

let passed = 0;
let failed = 0;
function is(label: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  ok   ${label}`); }
  else { failed++; console.log(`  FAIL ${label}${detail ? ` - ${detail}` : ''}`); }
}

/** What a person at `place` goes on to receive, by step id, from the steps `ids`. */
function rest(ids: string[], place: number): string[] {
  return ids.slice(place);
}

/**
 * Apply an edit to everyone at every place, waiting or mid-send, and check
 * the promise. Email steps already sent to a person are passed over by the
 * sender (its 'sent' record check), so meeting one again is not a resend;
 * meeting any other received step again is. Returns the first broken
 * promise, or ''.
 */
function verify(oldIds: string[], newIds: string[], emails: ReadonlySet<string> = new Set()): string {
  const { idle, inflight } = planPositionMoves(oldIds, newIds, emails);
  for (let c = 0; c <= oldIds.length; c++) {
    for (const sending of [false, true]) {
      if (sending && c === oldIds.length) continue;
      const received = new Set(oldIds.slice(0, sending ? c + 1 : c));
      // Mid-send, the send itself moves them on by one unless the edit
      // put them somewhere else (and then the sender keeps that place).
      const moved = (sending ? inflight : idle)[String(c)];
      const place = sending ? (moved === undefined || moved === c ? c + 1 : moved) : (moved ?? c);
      const upcoming = rest(newIds, place);
      const who = `place ${c}${sending ? ' (sending)' : ''}`;
      for (const id of upcoming) {
        if (received.has(id) && !emails.has(id)) return `${who}: ${id} would be sent twice`;
      }
      // Everything they have not had that sits after their last received step must still come.
      const lastReceived = Math.max(-1, ...[...received].map((id) => newIds.indexOf(id)));
      const corner = sending && moved === c; // documented in services/live-sequence
      for (let k = lastReceived + 1; k < newIds.length; k++) {
        if (!upcoming.includes(newIds[k]) && !(corner && k === c)) return `${who}: ${newIds[k]} would be skipped`;
      }
      // When every step is an email, nothing they were still due is lost, wherever it moved.
      if (!corner && oldIds.every((id) => emails.has(id))) {
        for (const id of oldIds.slice(received.size)) {
          if (newIds.includes(id) && !upcoming.includes(id)) return `${who}: ${id} was still due and would be skipped`;
        }
      }
    }
  }
  return '';
}

console.log('\nWhere people carry on from after an edit');
{
  const base = ['a', 'b', 'c', 'd'];
  let m = planPositionMoves(base, base);
  is('wording-only edits move nobody', Object.keys(m.idle).length === 0 && Object.keys(m.inflight).length === 0);

  m = planPositionMoves(base, [...base, '']);
  is('a step added at the end moves nobody', Object.keys(m.idle).length === 0);
  is('...and reaches everyone still going', verify(base, [...base, 'new']) === '');

  m = planPositionMoves(base, ['a', '', 'b', 'c', 'd']);
  is('a step added in the middle moves the people past it on by one', m.idle['2'] === 3 && m.idle['3'] === 4 && m.idle['4'] === 5);
  is('...and the person waiting for step 2 gets the new step first', m.idle['1'] === undefined);
  is('...without anyone getting a step twice', verify(base, ['a', 'new', 'b', 'c', 'd']) === '');

  m = planPositionMoves(base, ['a', 'c', 'd']);
  is('removing the step someone waits for gives them the next one', (m.idle['1'] ?? 1) === 1);
  is('removing a step moves the people past it back by one', m.idle['3'] === 2 && m.idle['4'] === 3);
  is('...without anyone getting a step twice', verify(base, ['a', 'c', 'd']) === '');

  m = planPositionMoves(base, ['a', 'c', 'b', 'd']);
  is('moving a step someone already got does not send it again', verify(base, ['a', 'c', 'b', 'd']) === '');
  is('someone who got a, b carries on after b in its new place', m.idle['2'] === 3);

  const emails = new Set(base);
  const back = planPositionMoves(['a', 'b', 'c'], ['b', 'c', 'a'], emails);
  is('moving a sent email to the end still leaves the unsent ones to come', back.idle['1'] === 0);
  is('...and the moved email is passed over, not resent', verify(['a', 'b', 'c'], ['b', 'c', 'a'], new Set(['a', 'b', 'c'])) === '');
  const li = planPositionMoves(['a', 'b', 'c'], ['b', 'c', 'a'], new Set(['b', 'c']));
  is('a received LinkedIn step is never put back in front of someone', li.idle['1'] === 3);

  m = planPositionMoves(base, ['a', 'b', 'c', 'd']);
  const mid = planPositionMoves(base, ['a', 'new', 'b', 'c', 'd']);
  is('someone mid-send on step 1 carries on after it, not before', mid.inflight['1'] === 3);
  is('someone mid-send on step 0 is left for the send to move on, onto the new step', mid.inflight['0'] === undefined);

  is('removing every step but one is safe', verify(base, ['d']) === '');
  is('replacing every step is safe', verify(base, ['x', 'y']) === '');
  is('people who have not started start at the top', (planPositionMoves(base, ['new', ...base]).idle['0'] ?? 0) === 0);
}

console.log('\nRandom edits keep the promise');
{
  let seed = 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  let broken = '';
  for (let run = 0; run < 3000 && !broken; run++) {
    const n = 1 + Math.floor(rand() * 7);
    const oldIds = Array.from({ length: n }, (_, i) => `s${i}`);
    let next = oldIds.filter(() => rand() > 0.25);
    for (let i = next.length - 1; i > 0; i--) {
      if (rand() < 0.4) { const j = Math.floor(rand() * (i + 1)); [next[i], next[j]] = [next[j], next[i]]; }
    }
    const adds = Math.floor(rand() * 3);
    for (let k = 0; k < adds; k++) next.splice(Math.floor(rand() * (next.length + 1)), 0, `new${k}`);
    if (next.length === 0) next = ['only'];
    const emails = new Set(oldIds.filter(() => rand() < 0.7));
    const why = verify(oldIds, next, emails);
    if (why) broken = `${oldIds.join(',')} -> ${next.join(',')}: ${why}`;
  }
  is('3,000 random add / remove / move edits never resend a step or skip one still due', !broken, broken);
}

console.log('\nWhich settings a live campaign may change');
{
  const running = {
    status: 'running', name: 'Q1', scheduled_at: '2026-12-01T09:00:00.000Z', send_window_start: '09:00',
    send_days: ['monday'], daily_limit: 50, smtp_account_id: 'm1', send_lights: ['green'],
  };
  const out = liveCampaignPatch(running, {
    name: 'Q1 v2', send_window_start: '08:00', send_window_end: '17:00', send_days: ['monday', 'tuesday'],
    timezone: 'Europe/London', daily_limit: 80, delay_between_emails_min: 120, delay_between_emails_max: 300,
    smtp_account_id: 'm2', stop_on_reply: false, track_opens: false, track_clicks: true, include_unsubscribe: true,
    blackout_dates: ['2026-12-25'], send_in_recipient_timezone: true, send_lights: ['green', 'amber'],
  });
  for (const k of ['send_window_start', 'send_days', 'timezone', 'daily_limit', 'delay_between_emails_min', 'smtp_account_id', 'stop_on_reply', 'track_opens', 'blackout_dates', 'send_lights']) {
    is(`${k} can change while it runs`, k in out);
  }
  is('the start time is not on the live list', !LIVE_CAMPAIGN_FIELDS.has('scheduled_at'));
  is('the whole form posted back unchanged saves', (() => {
    try { liveCampaignPatch(running, { ...running, scheduled_at: '2026-12-01T09:00:00Z' }); return true; } catch { return false; }
  })());
  is('a changed start time is refused by name', (() => {
    try { liveCampaignPatch(running, { scheduled_at: '2026-12-09T09:00:00Z' }); return false; } catch (e: any) { return /start time/.test(e.message); }
  })());
  is('status can never be set from a form', !('status' in liveCampaignPatch(running, { status: 'draft' })));
  is('a blank name is refused', (() => { try { liveCampaignPatch(running, { name: '  ' }); return false; } catch { return true; } })());

  const finished = { ...running, status: 'completed' };
  is('a finished campaign can still be renamed', liveCampaignPatch(finished, { name: 'Old' }).name === 'Old');
  is('a finished campaign cannot change its schedule', (() => {
    try { liveCampaignPatch(finished, { send_window_start: '07:00' }); return false; } catch { return true; }
  })());
  is('a draft takes everything', 'scheduled_at' in liveCampaignPatch({ status: 'draft' }, { scheduled_at: 'x' }));
}

console.log('\nThe sender and the database agree');
{
  const seq = read('../src/services/sequence.service.ts');
  const adv = seq.slice(seq.indexOf('export async function advanceToNextStep('), seq.indexOf('Take a mailbox whose password'));
  is('advancing is guarded on the place the send started from', /\.eq\('current_step_order', currentStepOrder\)/.test(adv));
  is('a send moved by a live edit is rescheduled, not lost', /resumeAfterLiveEdit\(campaignContactId, currentStepOrder\)/.test(adv));
  is('the last-step check re-reads the place before completing', /select\('current_step_order'\)/.test(adv));

  const sql = read('../../supabase/migrations/125_live_sequence_edits.sql');
  is('steps and places change in one locked transaction', /FOR UPDATE/.test(sql) && /apply_live_sequence/.test(sql));
  is('a stale editor is refused, not applied', /sequence_changed/.test(sql));
  is('people mid-send use the in-flight moves', /next_send_at IS NULL/.test(sql) && /p_inflight_map/.test(sql));
  is('finished people are left alone', /status IN \('pending', 'active', 'paused', 'error'\)/.test(sql));
  is('the function is server-only', /GRANT EXECUTE ON FUNCTION %s TO service_role/.test(sql) && /REVOKE ALL ON FUNCTION %s FROM PUBLIC/.test(sql));
  is('the migration has no explicit transaction', !/^\s*(BEGIN|COMMIT)\s*;/mi.test(sql));
  is('the migration is plain ASCII', /^[\x00-\x7F]*$/.test(sql));

  const sender = read('../src/services/email-sender.service.ts');
  is('the email sender advances guarded too, and reschedules a moved person', /\.eq\('current_step_order', currentStep\.step_order\)\s*\.select\('id'\)/.test(sender) && /resumeAfterLiveEdit\(campaignContactId, currentStep\.step_order\)/.test(sender));
  is('delay steps and condition branches are guarded', (seq.match(/\.eq\('current_step_order', step\.step_order\);/g) || []).length >= 2);

  const routes = read('../src/routes/campaign.routes.ts');
  is('the whole sequence saves in one call', /put\('\/:id\/sequence', campaignsController\.saveSequence\)/.test(routes));
}

{
  console.log('\nReview, change log and undo');
  const { summarise, UNDO_WINDOW_MS } = await import('../src/services/live-edit.service.js');
  is('undo lasts 10 minutes', UNDO_WINDOW_MS === 10 * 60_000);
  is('an empty change reads as no changes', summarise([]) === 'No changes');
  const four = summarise([
    { kind: 'reworded', text: 'Step 2 email: new wording.', people: 3 },
    { kind: 'added', text: 'New step 4 email: reaches 5 people.', people: 5 },
    { kind: 'settings', text: 'Sending hours changed.', people: 0 },
    { kind: 'removed', text: 'Old step 3 removed.', people: 0 },
  ]);
  is('a long change is summed up in three parts and a count', /and 1 more$/.test(four) && four.startsWith('Step 2 email'), four);

  const svc = read('../src/services/live-edit.service.ts');
  is('people who replied are never reopened', /activity_type', 'replied'\)/.test(svc));
  is('only the newest change can be undone', /Only the most recent change can be undone/.test(svc));
  is('undo is claimed first so a double click cannot undo twice', /\.is\('undone_at', null\)/.test(svc));
  is('a failed undo gives the change back', /update\(\{ undone_at: null \}\)/.test(svc));

  const routes = read('../src/routes/campaign.routes.ts');
  is('review, counts, history and undo have routes',
    /post\('\/:id\/sequence\/preview'/.test(routes) && /get\('\/:id\/step-counts'/.test(routes)
    && /get\('\/:id\/changes'/.test(routes) && /post\('\/:id\/changes\/:changeId\/undo'/.test(routes));

  const sql = read('../../supabase/migrations/126_campaign_changes.sql');
  is('126 is server-only (RLS on, no policies)', /ENABLE ROW LEVEL SECURITY/.test(sql) && !/CREATE POLICY/i.test(sql));
  is('126 has no explicit transaction', !/^\s*(BEGIN|COMMIT)\s*;/mi.test(sql));
  is('126 is plain ASCII', /^[\x00-\x7F]*$/.test(sql));

  const builder = read('../../client/src/pages/campaigns/CampaignCreatePage.tsx');
  is('a live save goes through the review sheet', /openLiveReview/.test(builder) && /LiveReviewDialog/.test(builder));
  const detail = read('../../client/src/pages/campaigns/CampaignDetailPage.tsx');
  is('the campaign page shows step counts and the change log', /StepReach/.test(detail) && /CampaignChangesCard/.test(detail));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
