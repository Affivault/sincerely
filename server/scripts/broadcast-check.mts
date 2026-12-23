/*
 * Broadcasts and the owners' test emails, end to end against a fake
 * database, a fake model and a fake mail relay.
 *
 *   - groups: answers to one question widen, answers to different questions
 *     narrow; old broadcasts still read; an unknown group reaches nobody
 *   - an expired trial is not "on a trial"
 *   - owners, suspended, banned and unconfirmed accounts are never emailed,
 *     and updates skip whoever turned them off
 *   - if who opted out cannot be read, nothing is sent
 *   - Relay's email has no long dash, no made-up figure without a warning,
 *     and never changes the group when it is only changing the words
 *   - a test goes to one address, a send goes to exactly the group
 *   - every alert can be tested, and the test does not count as the alert
 */
process.env.SUPABASE_URL ||= 'https://stub.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'stub';
process.env.SUPABASE_ANON_KEY ||= 'stub';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.TRACKING_SECRET ||= 'audit-secret-at-least-16';
process.env.SMTP_RELAY_URL = 'https://relay.test/api/send';
process.env.SMTP_RELAY_SECRET = 'relay-secret';
process.env.AI_PROVIDER = 'llm';
process.env.LLM_API_KEY = 'test-key';
process.env.LLM_BASE_URL = 'https://llm.test/v1';

let pass = 0, fail = 0;
const is = (label: string, cond: boolean, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail ? `\n         ${detail}` : ''}`); }
};
const refused = async (fn: () => Promise<unknown>): Promise<any> => { try { await fn(); return null; } catch (e) { return e; } };

const { audienceOf, audienceSays, inAudience, parseAudience, AUDIENCE_SEGMENTS } = await import('@lemlist/shared');
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

console.log('\nGroups');
{
  const base = { plan: 'free', status: 'free', trialEndsAt: null, createdAt: ago(200), lastActiveAt: ago(1), mailboxes: 1, campaigns: 2, launched: 1, sending: true };
  const f = (over: object) => ({ ...base, ...over });
  is('everyone is everyone', inAudience('everyone', base) && inAudience('', base));
  is('two answers to one question widen it', inAudience('paying+free', f({ plan: 'growth', status: 'active' })) && inAudience('paying+free', base));
  is('answers to different questions narrow it', inAudience('free+active_7', base) && !inAudience('free+active_7', f({ lastActiveAt: ago(40) })));
  is('a trial past its end is not on a trial, it is over', !inAudience('trialing', f({ plan: 'growth', status: 'trialing', trialEndsAt: ago(2) })) && inAudience('trial_ended', f({ plan: 'growth', status: 'trialing', trialEndsAt: ago(2) })));
  is('a trial that turned into a customer did not "end"', !inAudience('trial_ended', f({ plan: 'growth', status: 'active', trialEndsAt: ago(20) })));
  is('a trial ending in 2 days is ending, in 8 days is not', inAudience('trial_ending', f({ plan: 'growth', status: 'trialing', trialEndsAt: ago(-2) })) && !inAudience('trial_ending', f({ plan: 'growth', status: 'trialing', trialEndsAt: ago(-8) })));
  is('lifetime is paying and never lapsed', inAudience('paying', f({ plan: 'lifetime', status: 'canceled' })) && !inAudience('lapsed+cancelled+past_due', f({ plan: 'lifetime', status: 'canceled' })));
  is('someone who never came back is quiet from the day they joined', inAudience('quiet_30', f({ lastActiveAt: null, createdAt: ago(45) })) && !inAudience('quiet_30', f({ lastActiveAt: null, createdAt: ago(3) })));
  is('progress: no mailbox, no campaign, never launched, stopped', inAudience('no_mailbox', f({ mailboxes: 0 })) && inAudience('no_campaign', f({ campaigns: 0 })) && inAudience('not_launched', f({ launched: 0 })) && inAudience('stopped', f({ sending: false })) && !inAudience('stopped', base));
  is('the groups broadcasts were sent to before still read', ['everyone', 'paying', 'trialing', 'free', 'lapsed'].every((a) => parseAudience(a) !== null));
  is('an unknown group reaches nobody', !inAudience('paying+bogus', f({ plan: 'growth', status: 'active' })) && parseAudience('constructor') === null);
  is('one group has one spelling', audienceOf(['active_7', 'free']) === 'free+active_7' && audienceOf([]) === 'everyone');
  is('and reads as a sentence', audienceSays('paying+free+new_7+no_mailbox') === 'paying accounts or free accounts, joined in the last 7 days, no mailbox connected', audienceSays('paying+free+new_7+no_mailbox'));
  is('every group has its own id', new Set(AUDIENCE_SEGMENTS.map((s) => s.id)).size === AUDIENCE_SEGMENTS.length);
}

/* ── A fake database, relay and model ───────────────────────────────── */

const OWNER = 'steven@usesincerely.com';
const OWNER_ID = 'owner';
const { encrypt } = await import('../src/utils/encryption.js');
const { supabaseAdmin } = await import('../src/config/supabase.js');
const user = (id: string, over: object = {}) => ({ id, email: `${id}@example.com`, email_confirmed_at: ago(100), created_at: ago(100), last_sign_in_at: ago(1), user_metadata: {}, ...over });
const users = [
  user(OWNER_ID, { email: OWNER }), user('pay'), user('free'), user('optout'), user('suspended'),
  user('banned', { banned_until: ago(-9) }), user('unconfirmed', { email_confirmed_at: null }), user('new', { created_at: ago(2) }),
];
const tables: Record<string, any[]> = {
  subscriptions: [{ user_id: 'pay', plan: 'growth', status: 'active' }],
  account_controls: [{ user_id: 'suspended', suspended_at: ago(1) }],
  user_settings: [{ user_id: OWNER_ID, first_name: 'Steven', product_updates: true }, { user_id: 'optout', first_name: 'Olu', product_updates: false }, { user_id: 'pay', first_name: "Pa$&ul", product_updates: true }],
  smtp_accounts: [
    { id: 'm1', user_id: OWNER_ID, smtp_host: 'smtp.test', smtp_port: 587, smtp_user: OWNER, smtp_pass_encrypted: encrypt('pw'), email_address: OWNER, from_name: 'Steven', is_active: true, is_verified: true, is_seed: false },
    { id: 'm2', user_id: 'pay', is_active: true, is_verified: true, is_seed: false },
  ],
  campaigns: [{ id: 'c1', user_id: 'pay', status: 'running' }],
  usage_counters: [{ id: 'u1', user_id: 'pay', emails_sent: 40, updated_at: ago(0), period_start: new Date().toISOString().slice(0, 10) }],
  admin_broadcasts: [], admin_audit_log: [], platform_settings: [],
};
let broken: string | null = null;
(supabaseAdmin as any).auth.admin.listUsers = async () => ({ data: { users }, error: null });
(supabaseAdmin as any).auth.admin.getUserById = async (id: string) => ({ data: { user: users.find((u) => u.id === id) }, error: null });
(supabaseAdmin as any).from = (name: string) => {
  let rows = [...(tables[name] || [])];
  let one = false;
  const chain: any = {
    select: () => chain, order: () => chain, limit: () => chain,
    eq: (c: string, v: any) => { rows = rows.filter((r) => r[c] === v); return chain; },
    not: (c: string) => { rows = rows.filter((r) => r[c] != null); return chain; },
    gt: (c: string, v: any) => { rows = rows.filter((r) => r[c] > v); return chain; },
    gte: (c: string, v: any) => { rows = rows.filter((r) => r[c] >= v); return chain; },
    range: (a: number, b: number) => { rows = rows.slice(a, b + 1); return chain; },
    maybeSingle: () => { one = true; return chain; }, single: () => { one = true; return chain; },
    insert: (row: any) => { const r = { id: `row${tables[name].length}`, created_at: ago(0), ...row }; tables[name].push(r); rows = [r]; return chain; },
    upsert: (row: any) => { tables[name] = [...tables[name].filter((r) => r.key !== row.key), row]; rows = [row]; return chain; },
    update: (patch: any) => ({ eq: async (_c: string, id: string) => { Object.assign(tables[name].find((r) => r.id === id) || {}, patch); return { error: null }; } }),
    then: (res: any, rej: any) => Promise.resolve(name === broken ? { data: null, error: { message: 'canceling statement due to statement timeout' } } : { data: one ? rows[0] ?? null : rows, error: null }).then(res, rej),
  };
  return chain;
};

const mail: any[] = [];
let answers: any[] = [];
const asked: any[] = [];
globalThis.fetch = (async (url: any, init: any) => {
  const body = JSON.parse(String(init?.body || '{}'));
  if (String(url).startsWith('https://llm.test')) {
    asked.push(body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answers.shift()) } }] }), { status: 200 });
  }
  if (String(url).startsWith('https://relay.test')) {
    mail.push(body);
    return new Response(JSON.stringify({ success: true, messageId: '<m@test>' }), { status: 200 });
  }
  throw new Error(`unexpected request to ${url}`);
}) as typeof fetch;
const seen = () => JSON.stringify(mail);

const { adminGrowthService: growth } = await import('../src/services/admin-growth.service.js');
const { adminInsightsService: insights } = await import('../src/services/admin-insights.service.js');

console.log('\nWho is counted');
{
  const all = await growth.preview('everyone', 'update');
  is('owners, suspended, banned and unconfirmed are left out, opted-out skipped', all.recipients === 3 && all.skipped === 1, JSON.stringify(all));
  const service = await growth.preview('everyone', 'service');
  is('a service notice reaches the opted-out too', service.recipients === 4 && service.skipped === 0);
  const narrow = await growth.preview('free+new_7+no_mailbox', 'update');
  is('three questions at once find the one account', narrow.recipients === 1 && narrow.sample[0] === 'new@example.com', JSON.stringify(narrow));
  is('every group comes with its own count', all.counts.paying === 1 && all.counts.sending === 1 && all.counts.no_mailbox === 3 && Object.keys(all.counts).length === AUDIENCE_SEGMENTS.length, JSON.stringify(all.counts));
  is('an unknown group is refused', (await refused(() => growth.preview('bogus', 'update')))?.statusCode === 400);
}

console.log('\nRelay writes it');
{
  const good = { plan: 'p', subject: 'Relay now drafts your replies', body: 'Hi {{first_name}},\n\nRelay drafts your replies now. Open Unibox to see them.\n\nSteven\nSincerely', audience: ['trial_ended', 'made_up'], check: [] };
  answers = [{ ...good, body: good.body.replace('now. Open', 'now — open') }, { ...good, body: good.body.replace('now. Open', 'now — open') }];
  const w = await growth.write(OWNER_ID, { ask: 'Tell people whose trial ended that Relay drafts replies', kind: 'update', audience: 'everyone' });
  is('a long dash is sent back once', asked.length === 2 && /long dash/.test(JSON.stringify(asked[1].messages)));
  is('and never survives', !/[–—]|--/.test(w.subject + w.body), w.body);
  is('the group it names is set, one it made up is not', w.audience === 'trial_ended');
  is('it signs as the owner', /Steven\\nSincerely/.test(JSON.stringify(asked[0].messages[0].content)));

  asked.length = 0;
  const invented = { ...good, body: good.body.replace('now.', 'now, 45% faster. See https://made-up.example/x.') };
  answers = [invented, invented];
  const x = await growth.write(OWNER_ID, { ask: 'Say Relay drafts replies', kind: 'update', audience: 'free' });
  is('a figure and a link nobody gave are pointed out', x.check.some((c) => c.includes('45')) && x.check.some((c) => c.includes('made-up.example')), JSON.stringify(x.check));
  answers = [{ ...good, body: good.body.replace('now.', 'now. Take 20% off with BACK20 until 15 January.') }];
  asked.length = 0;
  const y = await growth.write(OWNER_ID, { ask: '20% off with BACK20 until 15 January', kind: 'update', audience: 'free' });
  is('figures the owner gave are fine, first time', asked.length === 1 && y.check.length === 0, JSON.stringify(y.check));

  answers = [good];
  const z = await growth.write(OWNER_ID, { ask: 'Make it shorter', kind: 'update', audience: 'free', draft: { subject: 'Old', body: 'Hi, this is the old email.' } });
  is('changing the words does not change who gets it', z.audience === null && /old email/.test(JSON.stringify(asked[asked.length - 1].messages)));
  is('an empty ask is refused', (await refused(() => growth.write(OWNER_ID, { ask: ' ' })))?.statusCode === 400);
  answers = [{ nonsense: true }];
  is('a useless answer is an error, not an empty email', (await refused(() => growth.write(OWNER_ID, { ask: 'Write something', audience: 'free' })))?.statusCode === 502);
  is('writing sends nothing', mail.length === 0);
}

console.log('\nTests');
{
  const input = { subject: 'News for {{first_name}}', body: 'Hi {{first_name}},\n\nSomething new.', audience: 'everyone', kind: 'update' as const };
  await growth.test(OWNER, OWNER_ID, input);
  is('a broadcast test goes to the owner, filled in and marked', mail.length === 1 && seen().includes('[Test] News for Steven') && seen().includes(OWNER) && !seen().includes('pay@example.com'), seen().slice(0, 400));
  mail.length = 0;
  const r = await growth.test(OWNER, OWNER_ID, { ...input, to: 'me@gmail.com' });
  is('or to one other address', r.to === 'me@gmail.com' && mail.length === 1 && seen().includes('me@gmail.com'));
  is('but not to two', (await refused(() => growth.test(OWNER, OWNER_ID, { ...input, to: 'a@b.co, c@d.co' })))?.statusCode === 400);

  for (const k of ['icypeas_low', 'payment_failed', 'risky_sending', 'new_paying']) {
    mail.length = 0;
    const t = await insights.testAlert(OWNER_ID, k);
    is(`the ${k} alert can be tested`, t.to === OWNER && mail.length === 1 && seen().includes('[Test] ') && !seen().includes('undefined'), seen().slice(0, 400));
  }
  is('a test does not count as the alert having gone', tables.platform_settings.length === 0);
  is('an unknown alert is refused', (await refused(() => insights.testAlert(OWNER_ID, 'toString')))?.statusCode === 404);
  is('with no mailbox, it says to connect one', /mailbox/.test((await refused(() => insights.testAlert('free', 'new_paying')))?.message || ''));
}

console.log('\nSending');
{
  mail.length = 0;
  const input = { subject: 'Hello', body: 'Hi {{first_name}},\n\nSomething new.', audience: 'paying', kind: 'update' as const };
  broken = 'user_settings';
  is('if who opted out cannot be read, nothing goes', !!(await refused(() => growth.send(OWNER, OWNER_ID, { ...input, audience: 'everyone' }))) && mail.length === 0 && tables.admin_broadcasts.length === 0);
  broken = null;
  const b = await growth.send(OWNER, OWNER_ID, input);
  for (let i = 0; i < 40 && tables.admin_broadcasts[0]?.status === 'sending'; i++) await new Promise((r) => setTimeout(r, 25));
  is('a send reaches exactly the group', b.recipients === 1 && mail.length === 1 && seen().includes('pay@example.com'), seen().slice(0, 300));
  is('a name is put in as typed', mail[0] && JSON.stringify(mail[0]).includes('Hi Pa$&ul,'));
  is('from the owner\'s own mailbox', JSON.stringify(mail[0]).includes(OWNER));
  is('and the record says it finished', tables.admin_broadcasts[0].status === 'sent' && tables.admin_broadcasts[0].sent === 1);

  // Two tabs, or a retry: reading every account takes seconds, and the
  // second Send used to be let in during them.
  mail.length = 0; tables.admin_broadcasts.length = 0;
  const two = await Promise.allSettled([growth.send(OWNER, OWNER_ID, input), growth.send(OWNER, OWNER_ID, input)]);
  for (let i = 0; i < 40 && tables.admin_broadcasts[0]?.status === 'sending'; i++) await new Promise((r) => setTimeout(r, 25));
  is('two Sends at once email people once', two.filter((r) => r.status === 'fulfilled').length === 1 && tables.admin_broadcasts.length === 1 && mail.length === 1, JSON.stringify(two.map((r) => r.status)));
  is('a send that was refused does not block the next', !!(await refused(() => growth.send(OWNER, OWNER_ID, { ...input, audience: 'lifetime' }))) && !(await refused(() => growth.send(OWNER, OWNER_ID, { ...input, kind: 'service', audience: 'everyone' }))));
  await growth.stop(OWNER, tables.admin_broadcasts.at(-1)!.id);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
