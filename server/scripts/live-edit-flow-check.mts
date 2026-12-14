/* ═══════════════════════════════════════════════════════════════════════
   Live editing, run end to end against an in-memory database.

   live-sequence-check proves the place-moving rule on paper. This runs the
   real service code (counts, review, save, finished people, change log,
   undo) against tables held in memory, with apply_live_sequence played
   by the same steps migration 125 takes, and then asks the question that
   matters for each scenario: what would the sender send next, to whom?

   Run: npx tsx scripts/live-edit-flow-check.mts
   ═══════════════════════════════════════════════════════════════════════ */

process.env.SUPABASE_URL ||= 'http://localhost:54321';
process.env.SUPABASE_ANON_KEY ||= 'check';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'check';
process.env.TRACKING_SECRET ||= 'check-secret-at-least-16';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.STRIPE_SECRET_KEY ||= '';

const { supabaseAdmin } = await import('../src/config/supabase.js');

let passed = 0;
let failed = 0;
function is(label: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  ok   ${label}`); }
  else { failed++; console.log(`  FAIL ${label}${detail ? ` - ${detail}` : ''}`); }
}
async function refused(fn: () => Promise<unknown>, pattern: RegExp): Promise<string | null> {
  try { await fn(); return null; } catch (e: any) { return pattern.test(String(e?.message)) ? String(e.message) : `wrong error: ${e?.message}`; }
}

/* ── In-memory tables and a PostgREST-shaped query builder ──────────── */

type Row = Record<string, any>;
let db: Record<string, Row[]> = {};
let seq = 0;
const uid = (p: string) => `${p}-${String(++seq).padStart(4, '0')}`;
let clock = Date.parse('2026-12-14T12:00:00Z');
const realNow = Date.now;
Date.now = () => clock;

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let orders: Array<[string, boolean]> = [];
  let range: [number, number] | null = null;
  let limit: number | null = null;
  let single: 'single' | 'maybe' | null = null;
  let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let payload: any = null;
  let returning = false;
  let countOnly = false;

  const run = () => {
    const rows = (db[table] ||= []);
    if (op === 'insert') {
      const list = (Array.isArray(payload) ? payload : [payload]).map((r: Row) => ({
        id: uid(table), created_at: new Date(clock).toISOString(), ...r,
      }));
      rows.push(...list);
      clock += 1000;
      return { data: single ? list[0] : list, error: null };
    }
    let hit = rows.filter((r) => filters.every((f) => f(r)));
    if (op === 'update') {
      for (const r of hit) Object.assign(r, payload);
      return { data: returning ? (single ? hit[0] ?? null : hit) : null, error: null };
    }
    if (op === 'delete') {
      db[table] = rows.filter((r) => !hit.includes(r));
      return { data: null, error: null };
    }
    for (const [col, asc] of [...orders].reverse()) {
      hit = [...hit].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
    }
    if (countOnly) return { data: null, count: hit.length, error: null };
    if (range) hit = hit.slice(range[0], range[1] + 1);
    if (limit !== null) hit = hit.slice(0, limit);
    const copy = hit.map((r) => ({ ...r }));
    return { data: single ? copy[0] ?? null : copy, error: null, count: copy.length };
  };

  const b: any = {
    select(_cols?: string, opts?: any) { if (op === 'select') { if (opts?.head) countOnly = true; } else returning = true; return b; },
    insert(p: any) { op = 'insert'; payload = p; return b; },
    update(p: any) { op = 'update'; payload = p; return b; },
    delete() { op = 'delete'; return b; },
    eq(c: string, v: any) { filters.push((r) => r[c] === v); return b; },
    neq(c: string, v: any) { filters.push((r) => r[c] !== v); return b; },
    in(c: string, v: any[]) { filters.push((r) => v.includes(r[c])); return b; },
    is(c: string, v: any) { filters.push((r) => (r[c] ?? null) === v); return b; },
    gt(c: string, v: any) { filters.push((r) => r[c] > v); return b; },
    gte(c: string, v: any) { filters.push((r) => r[c] >= v); return b; },
    lte(c: string, v: any) { filters.push((r) => r[c] <= v); return b; },
    order(c: string, o?: any) { orders.push([c, o?.ascending !== false]); return b; },
    range(a: number, z: number) { range = [a, z]; return b; },
    limit(n: number) { limit = n; return b; },
    single() { single = 'single'; return b; },
    maybeSingle() { single = 'maybe'; return b; },
    then(res: any, rej: any) { try { res(run()); } catch (e) { rej(e); } },
  };
  return b;
}

(supabaseAdmin as any).from = (t: string) => query(t);
(supabaseAdmin as any).rpc = async (fn: string, a: any) => {
  if (fn !== 'apply_live_sequence') return { data: null, error: null };
  // Migration 125, step for step.
  const current = db.campaign_steps.filter((s) => s.campaign_id === a.p_campaign_id)
    .sort((x, y) => x.step_order - y.step_order || (x.id < y.id ? -1 : 1)).map((s) => s.id);
  if (JSON.stringify(current) !== JSON.stringify(a.p_expected_step_ids)) return { data: null, error: { message: 'sequence_changed' } };
  const keep = a.p_steps.map((s: Row) => s.id).filter(Boolean);
  if (keep.some((k: string) => !current.includes(k))) return { data: null, error: { message: 'unknown_step' } };
  const gone = new Set(current.filter((id) => !keep.includes(id)));
  db.campaign_steps = db.campaign_steps.filter((s) => !gone.has(s.id));
  for (const act of db.campaign_activities) if (gone.has(act.step_id)) act.step_id = null; // ON DELETE SET NULL
  for (const s of a.p_steps) {
    const { id, campaign_id: _c, ...rest } = s;
    if (id) Object.assign(db.campaign_steps.find((x) => x.id === id)!, rest);
    else db.campaign_steps.push({ step_type: 'email', delay_days: 0, delay_hours: 0, delay_minutes: 0, ...rest, id: uid('step'), campaign_id: a.p_campaign_id });
  }
  let moved = 0;
  for (const cc of db.campaign_contacts) {
    if (cc.campaign_id !== a.p_campaign_id || !['pending', 'active', 'paused', 'error'].includes(cc.status)) continue;
    const flying = cc.status === 'active' && cc.next_send_at === null && !cc.waiting_for_webhook && !cc.waiting_for_task_id;
    const map = flying ? a.p_inflight_map : a.p_idle_map;
    const to = map[String(cc.current_step_order)] ?? cc.current_step_order;
    if (to !== cc.current_step_order) { cc.current_step_order = to; moved++; }
  }
  return { data: moved, error: null };
};

const { liveEditService } = await import('../src/services/live-edit.service.js');

/* ── A campaign: steps A, B, C and people at every stage ─────────────── */

const USER = 'user-1';
const CAMPAIGN = 'camp-1';
const later = () => new Date(clock + 3 * 86400000).toISOString();
const soon = () => new Date(clock + 3600000).toISOString();

function reset() {
  seq = 0;
  db = {
    campaigns: [{ id: CAMPAIGN, user_id: USER, status: 'running', name: 'Forex test', daily_limit: 50, send_window_start: '09:00:00', send_window_end: '17:00:00' }],
    campaign_steps: [],
    campaign_contacts: [],
    campaign_activities: [],
    campaign_changes: [],
  };
  const mk = (order: number, subject: string) => {
    const s = { id: `step-${'ABC'[order]}`, campaign_id: CAMPAIGN, step_order: order, step_type: 'email', subject, body_html: `<p>${subject}</p>`, delay_days: order ? 2 : 0, delay_hours: 0, delay_minutes: 0 };
    db.campaign_steps.push(s);
    return s;
  };
  mk(0, 'Hello'); mk(1, 'Following up'); mk(2, 'Last one');
  const person = (id: string, status: string, place: number, nextSend: string | null, had: string[], replied = false) => {
    db.campaign_contacts.push({ id, campaign_id: CAMPAIGN, contact_id: `c-${id}`, status, current_step_order: place, next_send_at: nextSend, waiting_for_webhook: null, waiting_for_task_id: null });
    for (const st of had) db.campaign_activities.push({ id: uid('act'), campaign_id: CAMPAIGN, campaign_contact_id: id, step_id: st, activity_type: 'sent' });
    if (replied) db.campaign_activities.push({ id: uid('act'), campaign_id: CAMPAIGN, campaign_contact_id: id, step_id: had[had.length - 1], activity_type: 'replied' });
  };
  person('P', 'pending', 0, null, []);                              // not started
  person('Q', 'active', 2, soon(), ['step-A', 'step-B']);          // has A and B, C due within 24h
  person('R', 'active', 1, later(), ['step-A']);                    // has A, B in 3 days
  person('F', 'completed', 3, null, ['step-A', 'step-B', 'step-C']); // finished, no reply
  person('G', 'completed', 3, null, ['step-A', 'step-B', 'step-C'], true); // finished, replied
}

const steps = () => db.campaign_steps.filter((s) => s.campaign_id === CAMPAIGN).sort((a, b) => a.step_order - b.step_order);
const cc = (id: string) => db.campaign_contacts.find((c) => c.id === id)!;
const asInput = (list: Row[]) => list.map((s) => ({ ...s }));
/** What the sender would actually send this person next: it skips an email it already sent them. */
function nextSend(id: string): string | null {
  const c = cc(id);
  if (!['pending', 'active'].includes(c.status)) return null;
  const list = steps();
  for (let i = c.current_step_order; i < list.length; i++) {
    const s = list[i];
    const dup = s.step_type === 'email' && db.campaign_activities.some((a) => a.campaign_contact_id === id && a.step_id === s.id && a.activity_type === 'sent');
    if (!dup) return s.subject;
  }
  return null;
}

/* ── Scenarios ──────────────────────────────────────────────────────── */

{
  console.log('\nCounts on each step');
  reset();
  const counts = await liveEditService.stepCounts(USER, CAMPAIGN);
  const [a, b, c] = counts;
  is('step 1: had by 4, still to reach 1 (P)', a.had === 4 && a.waiting === 1, JSON.stringify(a));
  is('step 2: had by 3, still to reach P and R', b.had === 3 && b.waiting === 2, JSON.stringify(b));
  is('step 3: had by 2, still to reach P, R and Q; Q is due within 24h', c.had === 2 && c.waiting === 3 && c.next24h === 1, JSON.stringify(c));
  is('someone else\'s campaign is refused', !!(await refused(() => liveEditService.stepCounts('user-2', CAMPAIGN), /not found/i)));
}

{
  console.log('\nReview before save');
  reset();
  const s = asInput(steps());
  s[1].subject = 'Following up, reworded';
  s.push({ step_type: 'email', subject: 'Bonus', body_html: '<p>Bonus</p>', delay_days: 3 });
  const p = await liveEditService.preview(USER, CAMPAIGN, { steps: s, settings: { daily_limit: 80, status: 'completed', user_id: 'x' } });
  const kinds = p.lines.map((l: any) => l.kind).join(',');
  is('the review lists the rewording, the new step and the setting', kinds === 'reworded,added,settings', kinds);
  is('only real settings are described (status and user_id are ignored)', p.lines.filter((l: any) => l.kind === 'settings').length === 1);
  is('the new last step can reach the one finished person who did not reply', p.finished_eligible === 1, String(p.finished_eligible));
  is('nothing is written by a review', steps()[1].subject === 'Following up' && db.campaign_changes.length === 0 && db.campaigns[0].daily_limit === 50);

  const dup = asInput(steps()); dup.push({ ...dup[0] });
  is('a duplicated step is refused at review, not after a half save', !!(await refused(() => liveEditService.preview(USER, CAMPAIGN, { steps: dup }), /appears twice/)));

  const replaced = [{ step_type: 'email', subject: 'All new', body_html: '<p>x</p>' }];
  const r = await liveEditService.preview(USER, CAMPAIGN, { steps: replaced });
  is('a sequence replaced outright offers nothing to finished people', r.finished_eligible === 0, String(r.finished_eligible));
}

{
  console.log('\nA refused save writes nothing');
  reset();
  const s = asInput(steps()); s.push({ ...s[0] });
  await refused(() => liveEditService.save(USER, CAMPAIGN, { steps: s, settings: { daily_limit: 99 } }), /twice/);
  is('settings are untouched when the steps are refused', db.campaigns[0].daily_limit === 50, String(db.campaigns[0].daily_limit));
  // A stale editor: someone else removed a step meanwhile.
  const stale = asInput(steps());
  db.campaign_steps = db.campaign_steps.filter((x) => x.id !== 'step-C');
  const why = await refused(() => liveEditService.save(USER, CAMPAIGN, { steps: stale, settings: { daily_limit: 99 } }), /no longer in this campaign|changed while/);
  is('a stale save is refused', !!why && !why.startsWith('wrong'), String(why));
  is('and its settings were not applied either', db.campaigns[0].daily_limit === 50, String(db.campaigns[0].daily_limit));
}

{
  console.log('\nAdd a last step and include finished people');
  reset();
  const s = asInput(steps());
  s.push({ step_type: 'email', subject: 'Bonus', body_html: '<p>Bonus</p>', delay_days: 3 });
  const res = await liveEditService.save(USER, CAMPAIGN, { steps: s, include_finished: true });
  is('one finished person is reopened', res.reopened === 1, String(res.reopened));
  is('F gets the new step, and only that', cc('F').status === 'active' && nextSend('F') === 'Bonus');
  is('G, who replied, stays finished', cc('G').status === 'completed');
  is('the change is recorded with a summary', db.campaign_changes.length === 1 && /New email/.test(db.campaign_changes[0].summary), db.campaign_changes[0]?.summary);
  const h = await liveEditService.history(USER, CAMPAIGN);
  is('the newest change can be undone', h.changes[0]?.can_undo === true);

  await liveEditService.undo(USER, CAMPAIGN, res.change_id!);
  is('undo removes the added step', steps().length === 3 && !steps().some((x) => x.subject === 'Bonus'));
  is('and F, given the removed step, is finished again', cc('F').status === 'completed', cc('F').status);
  is('Q still gets C next, R still gets B next', nextSend('Q') === 'Last one' && nextSend('R') === 'Following up');
  const h2 = await liveEditService.history(USER, CAMPAIGN);
  is('the undo is in the history and cannot itself be undone', h2.changes[0]?.undo_of === res.change_id && h2.changes.every((c: any) => !c.can_undo));
  is('undoing it twice is refused', !!(await refused(() => liveEditService.undo(USER, CAMPAIGN, res.change_id!), /already been undone|most recent/)));
}

{
  console.log('\nRemove a step, then undo it');
  reset();
  const before = nextSend('Q');
  const s = asInput(steps()).filter((x) => x.id !== 'step-B');
  const res = await liveEditService.save(USER, CAMPAIGN, { steps: s, settings: { daily_limit: 75 } });
  is('while removed, R moves on to C', nextSend('R') === 'Last one', String(nextSend('R')));
  await liveEditService.undo(USER, CAMPAIGN, res.change_id!);
  is('B is back in its place', steps().map((x) => x.subject).join('|') === 'Hello|Following up|Last one');
  is('Q, who already had B, is not sent it again', nextSend('Q') === before, `next for Q: ${nextSend('Q')}`);
  is('R, who had not had B, still gets it', nextSend('R') === 'Following up', String(nextSend('R')));
  const restoredB = steps()[1].id;
  const hadB = db.campaign_activities.filter((a) => a.step_id === restoredB && a.activity_type === 'sent').length;
  is('the restored step has its sends back, so its counts are right', hadB === 3, String(hadB));
  is('the setting is back as it was', db.campaigns[0].daily_limit === 50, String(db.campaigns[0].daily_limit));
}

{
  console.log('\nUndo never throws away a later edit');
  reset();
  const s = asInput(steps()); s[2].subject = 'Last one, v2';
  const res = await liveEditService.save(USER, CAMPAIGN, { steps: s });
  // A wording fix made from the campaign page, which is not a recorded change.
  db.campaign_steps.find((x) => x.id === 'step-A')!.subject = 'Hello there';
  is('undo is refused, with a reason', !!(await refused(() => liveEditService.undo(USER, CAMPAIGN, res.change_id!), /edited again/)));
  is('and nothing moved', steps()[0].subject === 'Hello there' && steps()[2].subject === 'Last one, v2');
  is('the change can still be undone later if the edit is put back',
    db.campaign_changes[0].undone_at == null);
}

{
  console.log('\nThe undo window');
  reset();
  const s = asInput(steps()); s[0].subject = 'Hi';
  const res = await liveEditService.save(USER, CAMPAIGN, { steps: s });
  clock += 11 * 60_000;
  const h = await liveEditService.history(USER, CAMPAIGN);
  is('after 10 minutes the change is no longer undoable', h.changes[0]?.can_undo === false);
  is('and an undo is refused', !!(await refused(() => liveEditService.undo(USER, CAMPAIGN, res.change_id!), /10 minutes/)));
  is('another user cannot undo it', !!(await refused(() => liveEditService.undo('user-2', CAMPAIGN, res.change_id!), /not found/i)));
}

{
  console.log('\nGuards and big campaigns');
  reset();
  const bad = asInput(steps()); bad[1].step_type = 'fax';
  is('an unknown step type is refused', !!(await refused(() => liveEditService.save(USER, CAMPAIGN, { steps: bad }), /Unknown step type/)));
  for (let i = 0; i < 2500; i++) {
    db.campaign_contacts.push({ id: `bulk-${String(i).padStart(5, '0')}`, campaign_id: CAMPAIGN, contact_id: `bc-${i}`, status: 'active', current_step_order: 1, next_send_at: later(), waiting_for_webhook: null, waiting_for_task_id: null });
  }
  const counts = await liveEditService.stepCounts(USER, CAMPAIGN);
  is('everyone past the first 1,000 is counted', counts[1].waiting === 2502, String(counts[1].waiting));
}

Date.now = realNow;
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
