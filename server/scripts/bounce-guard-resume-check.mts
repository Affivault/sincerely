/* ═══════════════════════════════════════════════════════════════════════
   A campaign the bounce guard paused can be resumed and keep sending.

   "Every time I press play it sends an email or two and then stops"
   (Forex test 1, Dec 2026). The guard judged a campaign on its whole
   history, so once it had tripped (10 of 39 bounced) every resume was
   paused again by the very next bounce. Old bounces never leave the
   history, so cleaning the list could not bring the rate down either.

   This drives the real resume() and guardAfterBounce() against a small
   in-memory database and asserts the user's symptom: after a resume, one
   more bounce must not pause the campaign, but a list that keeps bouncing
   after the resume must still be stopped.

   Run: npx tsx scripts/bounce-guard-resume-check.mts
   ═══════════════════════════════════════════════════════════════════════ */

process.env.SUPABASE_URL ||= 'http://localhost:54321';
process.env.SUPABASE_ANON_KEY ||= 'check';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'check';
process.env.TRACKING_SECRET ||= 'check-secret-at-least-16';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.STRIPE_SECRET_KEY ||= '';

const { supabaseAdmin } = await import('../src/config/supabase.js');

type Row = Record<string, any>;
const db: Record<string, Row[]> = {};
const table = (name: string) => (db[name] ||= []);

/** Just enough of the PostgREST builder for these two services. */
function query(name: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let mode: 'select' | 'update' = 'select';
  let patch: Row = {};
  let countOnly = false;
  let returnRows = true;
  let limitN: number | null = null;
  const run = () => {
    const rows = table(name).filter((r) => filters.every((f) => f(r)));
    if (mode === 'update') rows.forEach((r) => Object.assign(r, patch));
    const data = limitN === null ? rows : rows.slice(0, limitN);
    return { data: countOnly ? null : returnRows ? data.map((r) => ({ ...r })) : null, count: rows.length, error: null };
  };
  const b: any = {
    select(_cols?: string, opts?: { count?: string; head?: boolean }) {
      if (opts?.head) countOnly = true;
      returnRows = true;
      return b;
    },
    update(p: Row) { mode = 'update'; patch = p; returnRows = false; return b; },
    eq(c: string, v: any) { filters.push((r) => r[c] === v); return b; },
    neq(c: string, v: any) { filters.push((r) => r[c] !== v); return b; },
    gte(c: string, v: any) { filters.push((r) => r[c] != null && String(r[c]) >= String(v)); return b; },
    lte(c: string, v: any) { filters.push((r) => r[c] != null && String(r[c]) <= String(v)); return b; },
    in(c: string, vs: any[]) { filters.push((r) => vs.includes(r[c])); return b; },
    not() { return b; },
    is(c: string, v: any) { filters.push((r) => (r[c] ?? null) === v); return b; },
    order() { return b; },
    limit(n: number) { limitN = n; return b; },
    maybeSingle() { const r = run(); return Promise.resolve({ ...r, data: (r.data || [])[0] ?? null }); },
    single() { const r = run(); return Promise.resolve({ ...r, data: (r.data || [])[0] ?? null }); },
    then(res: any, rej: any) { return Promise.resolve(run()).then(res, rej); },
  };
  return b;
}
(supabaseAdmin as any).from = (name: string) => query(name);
(supabaseAdmin as any).rpc = () => Promise.resolve({ data: null, error: null });

const { guardAfterBounce } = await import('../src/services/bounce-guard.service.js');
const { campaignsService } = await import('../src/services/campaigns.service.js');

let pass = 0, fail = 0;
function is(label: string, cond: boolean, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail ? ` - got ${detail}` : ''}`); }
}

const USER = '00000000-0000-0000-0000-000000000001';
const CAMPAIGN = 'forex-test-1';
let tick = Date.parse('2026-12-10T10:00:00Z');
const at = () => new Date((tick += 60_000)).toISOString();
const activity = (type: 'sent' | 'bounced', when = at()) =>
  table('campaign_activities').push({ campaign_id: CAMPAIGN, activity_type: type, occurred_at: when });
const campaign = () => table('campaigns').find((c) => c.id === CAMPAIGN)!;

// Forex test 1 as it stood on 21 Dec: 39 sent, 10 bounced, paused by the guard.
table('user_settings').push({ user_id: USER, bounce_guard_enabled: true, bounce_guard_threshold: 8 });
table('campaigns').push({ id: CAMPAIGN, user_id: USER, name: 'Forex test 1', status: 'running', guard_since: null });
for (let i = 0; i < 39; i++) activity('sent');
for (let i = 0; i < 10; i++) activity('bounced');

console.log('the guard stops a list that is bouncing');
await guardAfterBounce(USER, CAMPAIGN);
is('10 of 39 bounced pauses the campaign', campaign().status === 'paused', campaign().status);
is('and says it was the bounce guard', campaign().paused_signal === 'bounce_rate', String(campaign().paused_signal));

console.log('\npressing play after the guard stopped it');
tick = Date.now();
await campaignsService.resume(USER, CAMPAIGN);
is('resume sets it running', campaign().status === 'running', campaign().status);
is('resume starts the guard counting afresh', !!campaign().guard_since, String(campaign().guard_since));

// The user's symptom: one or two sends after play, then a bounce stops it.
activity('sent', new Date(Date.now() + 1_000).toISOString());
activity('sent', new Date(Date.now() + 2_000).toISOString());
activity('bounced', new Date(Date.now() + 3_000).toISOString());
await guardAfterBounce(USER, CAMPAIGN);
is('one bounce after resuming does not pause it again', campaign().status === 'running', campaign().status);

console.log('\na list that keeps bouncing after the resume is still stopped');
for (let i = 0; i < 20; i++) activity('sent', new Date(Date.now() + 10_000 + i).toISOString());
for (let i = 0; i < 6; i++) activity('bounced', new Date(Date.now() + 20_000 + i).toISOString());
await guardAfterBounce(USER, CAMPAIGN);
is('7 of 22 bounced since the resume pauses it', campaign().status === 'paused', campaign().status);

console.log('\na clean list after the resume keeps going');
campaign().status = 'paused'; campaign().paused_signal = 'bounce_rate';
await campaignsService.resume(USER, CAMPAIGN);
const later = Date.parse(campaign().guard_since) + 60_000;
for (let i = 0; i < 40; i++) activity('sent', new Date(later + i * 1000).toISOString());
activity('bounced', new Date(later + 50_000).toISOString());
await guardAfterBounce(USER, CAMPAIGN);
is('1 of 40 bounced since the resume keeps it running', campaign().status === 'running', campaign().status);

console.log('\nresuming a campaign paused by hand does not reset the guard');
campaign().status = 'paused'; campaign().paused_signal = null; const before = campaign().guard_since;
await campaignsService.resume(USER, CAMPAIGN);
is('guard_since is left as it was', campaign().guard_since === before, String(campaign().guard_since));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
