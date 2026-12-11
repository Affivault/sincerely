/*
 * AI provider switch.
 *
 * Every AI feature (SARA's reply reading, drafts, sequences, first lines,
 * test versions, Moments) goes through one structured() call. This drives
 * the real service against a stubbed OpenAI-format model and pins down:
 *
 *   - AI_PROVIDER=auto prefers the LLM_* model (Groq by default), falls
 *     back to Claude, and "off"
 *     means no key at all
 *   - the request is OpenAI-format JSON mode with the schema in the prompt
 *   - a good answer is parsed; a truncated, non-JSON or off-schema answer is
 *     null so the rules take over
 *   - a rejected key does not retry; a 5xx retries, then gives up quietly
 *   - every call is logged for the admin Costs page (feature, tokens, cost,
 *     whether it worked), and the owners' AI switch stops every call
 */
process.env.SUPABASE_URL ||= 'https://stub.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'stub';
process.env.SUPABASE_ANON_KEY ||= 'stub';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.TRACKING_SECRET ||= 'audit-secret-at-least-16';
process.env.LLM_API_KEY = 'gsk-test-key';
delete process.env.LLM_BASE_URL;
delete process.env.LLM_MODEL;
process.env.ANTHROPIC_API_KEY = '';
process.env.AI_PROVIDER = 'auto';

let pass = 0, fail = 0;
const is = (label: string, cond: boolean, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail ? `\n         ${detail}` : ''}`); }
};

const { env } = await import('../src/config/env.js');
const ai = await import('../src/services/ai.service.js');

/* ── A stubbed model ─────────────────────────────────────────────── */
type Reply = { status: number; body: unknown };
let queue: Reply[] = [];
const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
const logged: any[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string, init: RequestInit) => {
  // The usage log's insert goes to the database, not the model.
  if (String(url).includes('/rest/v1/ai_usage')) {
    const body = JSON.parse(String(init.body));
    logged.push(...(Array.isArray(body) ? body : [body]));
    return new Response(null, { status: 201 });
  }
  calls.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
  const next = queue.shift() ?? { status: 500, body: { error: 'no stub' } };
  return new Response(typeof next.body === 'string' ? next.body : JSON.stringify(next.body), { status: next.status });
}) as typeof fetch;
const answer = (content: string, finish = 'stop'): Reply => ({ status: 200, body: { choices: [{ finish_reason: finish, message: { content } }] } });

const reading = {
  understanding: { our_outreach: 'Offered a faster way to book demos.', what_they_said: 'Likes it and asks the price.', questions: ['What does it cost?'], tone: 'brief' },
  intent: 'interested', confidence: 0.9, summary: 'Wants pricing.', needs_reply: true,
  plan: { goal: 'Answer price, offer a call.', answers: ['Offer to send pricing for their team size.'], call_to_action: 'Ask for team size.', avoid: 'Do not invent a price.' },
  next_step: 'Send pricing.',
};
const input = { subject: 'Re: hello', freshText: 'Sounds good, what does it cost?' };

console.log('\nwhich model');
{
  is('auto picks the LLM slot when its key is set, Groq by default', ai.aiProvider() === 'llm' && ai.aiEngineName() === 'Groq');
  env.ANTHROPIC_API_KEY = 'sk-ant-test';
  is('auto still prefers it with both keys', ai.aiProvider() === 'llm');
  env.AI_PROVIDER = 'anthropic';
  is('AI_PROVIDER=anthropic switches back to Claude', ai.aiProvider() === 'anthropic' && ai.aiEngineName() === 'Claude');
  env.AI_PROVIDER = 'auto';
  env.LLM_API_KEY = '';
  is('auto falls back to Claude without LLM_API_KEY', ai.aiProvider() === 'anthropic');
  env.ANTHROPIC_API_KEY = '';
  is('no key, no AI, and the rules run', ai.aiProvider() === null && !ai.aiAvailable());
  env.AI_PROVIDER = 'llm';
  is('AI_PROVIDER=llm without its key is off, not Claude', ai.aiProvider() === null);
  env.LLM_API_KEY = 'gsk-test-key';
  env.AI_PROVIDER = 'auto';
  env.LLM_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
  is('another OpenAI-compatible endpoint is named for what it is', ai.aiEngineName() === 'Gemini');
  env.LLM_BASE_URL = 'https://api.deepseek.com';
  is('so is DeepSeek', ai.aiEngineName() === 'DeepSeek');
  env.LLM_BASE_URL = 'https://api.groq.com/openai/v1';
}

console.log('\nthe call');
{
  calls.length = 0;
  queue = [answer(JSON.stringify({ ...reading, draft: '' }))];
  const out = await ai.readReply(input);
  const c = calls[0];
  is('it posts to Groq chat completions by default', !!c && c.url === 'https://api.groq.com/openai/v1/chat/completions', c?.url);
  is('with the key as a bearer token', c?.headers?.Authorization === 'Bearer gsk-test-key');
  is('in JSON mode on the configured model', c?.body?.response_format?.type === 'json_object' && c?.body?.model === env.LLM_MODEL);
  is('with the schema in the system prompt', c?.body?.messages?.[0]?.role === 'system' && /"intent"/.test(c.body.messages[0].content) && /JSON Schema/.test(c.body.messages[0].content));
  is('output tokens are capped at 4K', (c?.body?.max_tokens ?? 0) <= 4096);
  is('a good answer comes back parsed', out?.intent === 'interested' && out?.summary === 'Wants pricing.', JSON.stringify(out));
}

console.log('\nwhen it goes wrong');
{
  queue = [answer('{"intent": "interested"', 'length')];
  is('a truncated answer is null', (await ai.readReply(input)) === null);
  queue = [answer('Sure! Here you go.')];
  is('an answer that is not JSON is null', (await ai.readReply(input)) === null);
  queue = [answer(JSON.stringify({ intent: 'maybe' }))];
  is('an answer off the schema is null', (await ai.readReply(input)) === null);
  queue = [answer('```json\n' + JSON.stringify({ ...reading, draft: '' }) + '\n```')];
  is('a fenced answer is still read', (await ai.readReply(input))?.intent === 'interested');
  calls.length = 0;
  queue = [{ status: 401, body: { error: 'bad key' } }];
  is('a rejected key is null', (await ai.readReply(input)) === null);
  is('and is not retried', calls.length === 1, `${calls.length} calls`);
  calls.length = 0;
  queue = [{ status: 503, body: {} }, answer(JSON.stringify({ ...reading, draft: '' }))];
  is('a 5xx is retried', (await ai.readReply(input))?.intent === 'interested' && calls.length === 2, `${calls.length} calls`);
}

console.log('\nevery AI feature reaches the model');
{
  const tries: [string, () => Promise<unknown>][] = [
    ['readReply', () => ai.readReply(input)],
    ['draftReply', () => ai.draftReply({ instruction: 'say yes', thread: 'Can we talk Tuesday?' })],
    ['writeSequence', () => ai.writeSequence({ offer: 'payroll software', audience: 'CFOs', goal: 'a call', tone: 'friendly', steps: 3, sampleLeads: [], usesFirstLines: false })],
    ['firstLines', () => ai.firstLines({ offer: 'payroll software', tone: 'friendly', leads: [{ id: '1', company: 'Acme' }] })],
    ['writeChallenger', () => ai.writeChallenger({ element: 'subject', emailNumber: 1, subject: 'hello', bodyHtml: '<p>Hi</p>', replies: [], learned: [] } as Parameters<typeof ai.writeChallenger>[0])],
    ['suggestSignalTopics', () => ai.suggestSignalTopics('payroll software')],
    ['judgePageChange', () => ai.judgePageChange({ offer: 'payroll', topics: ['hiring finance'], company: 'Acme', pageKind: 'careers', url: 'https://acme.test/careers', added: 'We are hiring a CFO' })],
    ['writeMomentEmail', () => ai.writeMomentEmail({ moment: 'Hiring a CFO' } as Parameters<typeof ai.writeMomentEmail>[0])],
  ];
  for (const [name, run] of tries) {
    calls.length = 0;
    queue = [{ status: 400, body: { error: 'stub' } }];
    let threw = '';
    try { await run(); } catch (err) { threw = (err as Error)?.message || String(err); }
    const sys = calls[0]?.body?.messages?.[0]?.content || '';
    is(`${name} sends its schema to the model`, !threw && calls.length >= 1 && /JSON Schema/.test(sys) && /"type"/.test(sys), threw || `${calls.length} calls`);
  }
}

console.log('\nevery call is logged for the Costs page');
{
  const settle = () => new Promise((r) => setTimeout(r, 20));
  env.AI_USD_PER_MTOK_IN = 1;
  env.AI_USD_PER_MTOK_OUT = 2;
  await settle();
  logged.length = 0;
  queue = [{ status: 200, body: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ...reading, draft: '' }) } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } } }];
  await ai.readReply(input);
  await settle();
  const row = logged[logged.length - 1];
  is('a good answer is logged once', logged.length === 1 && row?.ok === true, JSON.stringify(logged));
  is('with its feature, provider and model', row?.feature === 'readReply' && row?.provider === 'llm' && row?.model === env.LLM_MODEL, JSON.stringify(row));
  is('with the tokens the model reported', row?.input_tokens === 1000 && row?.output_tokens === 500);
  is('and what they cost at the configured rates', Math.abs(Number(row?.cost_usd) - 0.002) < 1e-9, String(row?.cost_usd));
  logged.length = 0;
  queue = [{ status: 401, body: {} }];
  await ai.readReply(input);
  await settle();
  is('a failure is logged as failed, with why', logged.length === 1 && logged[0].ok === false && /rejected/.test(logged[0].error || ''), JSON.stringify(logged));
  const { aiStats } = await import('../src/services/ai-usage.service.js');
  const stats = aiStats();
  is('and the System page counts it since the server started', stats.calls > 0 && stats.failed > 0 && !!stats.lastErrorAt);
  env.AI_USD_PER_MTOK_IN = 0;
  env.AI_USD_PER_MTOK_OUT = 0;
}

console.log('\nthe owners can switch AI off for everyone');
{
  const { platformSettings } = await import('../src/services/platform-settings.service.js');
  const s = platformSettings.snapshot();
  s.switches = { ai: { reason: 'test', at: new Date().toISOString(), by: 'owner' } };
  calls.length = 0;
  queue = [answer(JSON.stringify({ ...reading, draft: '' }))];
  is('while it is off, nothing is sent to the model', (await ai.readReply(input)) === null && calls.length === 0, `${calls.length} calls`);
  s.switches = {};
  queue = [answer(JSON.stringify({ ...reading, draft: '' }))];
  is('and back on, it is', (await ai.readReply(input))?.intent === 'interested');
}

globalThis.fetch = realFetch;
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
