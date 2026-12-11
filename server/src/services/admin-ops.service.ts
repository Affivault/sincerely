import { supabaseAdmin } from '../config/supabase.js';
import { env, localhostUrlProblems } from '../config/env.js';
import { AppError } from '../middleware/error.middleware.js';
import { fetchAllPages } from '../utils/batch.js';
import { readBeats } from '../utils/heartbeat.js';
import { JOBS, jobHealth } from '@lemlist/shared';
import type {
  AdminCostDay, AdminCostsReport, AdminJobRow, AdminServiceRow, AdminSystemReport,
} from '@lemlist/shared';
import { aiEngineName, aiProvider } from './ai.service.js';
import { aiStats } from './ai-usage.service.js';
import { fetchAllUsers, providerBalance, stripeFee } from './admin.service.js';
import { platformSettings } from './platform-settings.service.js';

/*
 * The business from the owners' side, beyond accounts and billing:
 *
 *   costs()   what running Sincerely costs (Icypeas, the AI model, the fixed
 *             monthly bills the owners enter) beside what it brings in, by day,
 *             by feature and by account
 *   system()  whether every part of the platform is up: the database, Redis,
 *             the sending relay, Stripe, Icypeas, the AI model, every
 *             background job, and the switches that are off
 */

const DAY = 86_400_000;
const money = (n: number) => Math.round(n * 100) / 100;
const fine = (n: number) => Math.round(n * 100_000) / 100_000;
const missing = (msg: string | undefined, table: string) => new RegExp(`${table}|does not exist|schema cache`, 'i').test(msg || '');

/** Rows of a table since a time, every page of them; [] and false when the table is not there yet. */
async function rowsSince<R>(table: string, cols: string, fromIso: string): Promise<{ rows: R[]; ready: boolean }> {
  try {
    const rows = await fetchAllPages<R>((a, b) => supabaseAdmin.from(table).select(cols).gte('created_at', fromIso).order('created_at').range(a, b) as any);
    return { rows, ready: true };
  } catch (err) {
    if (missing((err as Error).message, table)) return { rows: [], ready: false };
    throw new AppError((err as Error).message, 500);
  }
}

const dayOf = (iso: string) => iso.slice(0, 10);

function bump<K>(map: Map<K, any>, key: K, init: () => any, fn: (row: any) => void) {
  let row = map.get(key);
  if (!row) { row = init(); map.set(key, row); }
  fn(row);
}

export const adminOpsService = {
  async costs(daysIn?: unknown): Promise<AdminCostsReport> {
    const days = Math.min(90, Math.max(1, Math.round(Number(daysIn) || 30)));
    const now = Date.now();
    const fromDay = new Date(now - (days - 1) * DAY);
    fromDay.setUTCHours(0, 0, 0, 0);
    const from = fromDay.toISOString();

    const [icy, ai, pay, settings] = await Promise.all([
      rowsSince<{ user_id: string | null; action: string; provider_credits: number; cost_usd: number; created_at: string }>(
        'provider_usage', 'user_id, action, provider_credits, cost_usd, created_at', from),
      rowsSince<{ user_id: string | null; feature: string; ok: boolean; input_tokens: number; output_tokens: number; cost_usd: number; created_at: string }>(
        'ai_usage', 'user_id, feature, ok, input_tokens, output_tokens, cost_usd, created_at', from),
      (async () => {
        try {
          return await fetchAllPages<{ user_id: string | null; amount_usd: number; paid_at: string }>((a, b) =>
            supabaseAdmin.from('billing_payments').select('user_id, amount_usd, paid_at').gte('paid_at', from).order('paid_at').range(a, b) as any);
        } catch (err) {
          if (missing((err as Error).message, 'billing_payments')) return [];
          throw new AppError((err as Error).message, 500);
        }
      })(),
      platformSettings.get(),
    ]);

    // Every day in the window, even quiet ones, so the chart has no gaps.
    const daily = new Map<string, AdminCostDay>();
    for (let i = 0; i < days; i++) {
      const d = dayOf(new Date(fromDay.getTime() + i * DAY).toISOString());
      daily.set(d, { day: d, revenue_usd: 0, icypeas_usd: 0, ai_usd: 0, ai_calls: 0, ai_failed: 0 });
    }
    const byAction = new Map<string, { action: string; calls: number; credits: number; cost_usd: number }>();
    const byFeature = new Map<string, { feature: string; calls: number; failed: number; tokens: number; cost_usd: number }>();
    const byUser = new Map<string, { user_id: string; email: string; icypeas_usd: number; ai_calls: number; ai_usd: number; revenue_usd: number }>();
    const user = (id: string) => () => ({ user_id: id, email: '', icypeas_usd: 0, ai_calls: 0, ai_usd: 0, revenue_usd: 0 });

    let revenue = 0, fees = 0, icyUsd = 0, icyCredits = 0, aiUsd = 0, aiCalls = 0, aiFailed = 0, aiTokens = 0, aiLoose = 0;

    for (const p of pay) {
      const amt = Number(p.amount_usd) || 0;
      revenue += amt;
      fees += stripeFee(amt);
      const d = daily.get(dayOf(p.paid_at));
      if (d) d.revenue_usd += amt;
      if (p.user_id) bump(byUser, p.user_id, user(p.user_id), (r) => { r.revenue_usd += amt; });
    }
    for (const r of icy.rows) {
      const usd = Number(r.cost_usd) || 0, credits = Number(r.provider_credits) || 0;
      icyUsd += usd; icyCredits += credits;
      const d = daily.get(dayOf(r.created_at));
      if (d) d.icypeas_usd += usd;
      bump(byAction, r.action || 'other', () => ({ action: r.action || 'other', calls: 0, credits: 0, cost_usd: 0 }), (x) => { x.calls++; x.credits += credits; x.cost_usd += usd; });
      if (r.user_id) bump(byUser, r.user_id, user(r.user_id), (x) => { x.icypeas_usd += usd; });
    }
    for (const r of ai.rows) {
      const usd = Number(r.cost_usd) || 0;
      const tokens = (Number(r.input_tokens) || 0) + (Number(r.output_tokens) || 0);
      aiUsd += usd; aiCalls++; aiTokens += tokens;
      if (!r.ok) aiFailed++;
      const d = daily.get(dayOf(r.created_at));
      if (d) { d.ai_usd += usd; d.ai_calls++; if (!r.ok) d.ai_failed++; }
      bump(byFeature, r.feature, () => ({ feature: r.feature, calls: 0, failed: 0, tokens: 0, cost_usd: 0 }), (x) => {
        x.calls++; x.tokens += tokens; x.cost_usd += usd; if (!r.ok) x.failed++;
      });
      if (r.user_id) bump(byUser, r.user_id, user(r.user_id), (x) => { x.ai_calls++; x.ai_usd += usd; });
      else aiLoose++;
    }

    // Fixed monthly bills, prorated to the window on a 30-day month.
    const fixedMonthly = (settings.fixed_costs || []).reduce((a, c) => a + (Number(c.usd_month) || 0), 0);
    const fixed = fixedMonthly * (days / 30);
    const profit = revenue - fees - icyUsd - aiUsd - fixed;

    // Only the accounts worth a look: the ones that cost us something, by cost.
    const top = [...byUser.values()]
      .filter((u) => u.icypeas_usd > 0 || u.ai_calls > 0)
      .sort((a, b) => (b.icypeas_usd + b.ai_usd) - (a.icypeas_usd + a.ai_usd) || b.ai_calls - a.ai_calls)
      .slice(0, 15);
    if (top.length) {
      const emails = new Map((await fetchAllUsers()).map((u: any) => [u.id, u.email || '']));
      for (const t of top) t.email = emails.get(t.user_id) || t.user_id;
    }

    const today = dayOf(new Date(now).toISOString());
    const provider = aiProvider();
    return {
      days,
      from,
      ai_ready: ai.ready,
      totals: {
        revenue_usd: money(revenue),
        stripe_fees_usd: money(fees),
        icypeas_usd: money(icyUsd),
        icypeas_credits: Math.round(icyCredits * 100) / 100,
        ai_usd: money(aiUsd),
        ai_calls: aiCalls,
        ai_failed: aiFailed,
        ai_tokens: aiTokens,
        ai_unattributed: aiLoose,
        fixed_usd: money(fixed),
        profit_usd: money(profit),
        margin: revenue > 0 ? Math.round((profit / revenue) * 1000) / 1000 : null,
      },
      daily: [...daily.values()].map((d) => ({ ...d, revenue_usd: money(d.revenue_usd), icypeas_usd: fine(d.icypeas_usd), ai_usd: fine(d.ai_usd) })),
      icypeas_by_action: [...byAction.values()].sort((a, b) => b.cost_usd - a.cost_usd).map((x) => ({ ...x, credits: Math.round(x.credits * 100) / 100, cost_usd: fine(x.cost_usd) })),
      ai_by_feature: [...byFeature.values()].sort((a, b) => b.calls - a.calls).map((x) => ({ ...x, cost_usd: fine(x.cost_usd) })),
      top_accounts: top.map((t) => ({ ...t, icypeas_usd: fine(t.icypeas_usd), ai_usd: fine(t.ai_usd), revenue_usd: money(t.revenue_usd) })),
      fixed_costs: settings.fixed_costs || [],
      ai_engine: {
        provider: provider ? aiEngineName() : null,
        model: provider === 'llm' ? env.LLM_MODEL : provider === 'anthropic' ? env.RELAY_MODEL : null,
        usd_per_mtok_in: env.AI_USD_PER_MTOK_IN,
        usd_per_mtok_out: env.AI_USD_PER_MTOK_OUT,
        daily_limit: provider === 'llm' && env.LLM_DAILY_LIMIT > 0 ? env.LLM_DAILY_LIMIT : null,
        today_calls: daily.get(today)?.ai_calls ?? 0,
      },
    };
  },

  async system(): Promise<AdminSystemReport> {
    const settings = await platformSettings.get();
    const services: AdminServiceRow[] = [];

    // The database, timed.
    {
      const t = Date.now();
      const { error } = await supabaseAdmin.from('subscriptions').select('user_id', { head: true, count: 'exact' }).limit(1);
      const ms = Date.now() - t;
      services.push(error
        ? { id: 'database', name: 'Database', state: 'down', detail: `Query failed: ${error.message}` }
        : { id: 'database', name: 'Database', state: ms > 1500 ? 'warn' : 'ok', detail: `Answered in ${ms} ms` });
    }

    // Redis, which the send queue runs on.
    try {
      const { redisConnection } = await import('../config/redis.js');
      services.push(!redisConnection
        ? { id: 'redis', name: 'Redis', state: 'off', detail: 'REDIS_URL is not set, so queued jobs run in-process.' }
        : redisConnection.status === 'ready'
          ? { id: 'redis', name: 'Redis', state: 'ok', detail: 'Connected' }
          : { id: 'redis', name: 'Redis', state: 'down', detail: `Status: ${redisConnection.status}` });
    } catch (err) {
      services.push({ id: 'redis', name: 'Redis', state: 'down', detail: (err as Error).message });
    }

    // The relay that carries SMTP past the host's blocked ports.
    if (!env.SMTP_RELAY_URL) {
      services.push({ id: 'relay', name: 'Sending relay', state: 'off', detail: 'SMTP_RELAY_URL is not set, so mail goes out directly.' });
    } else {
      try {
        const r = await fetch(env.SMTP_RELAY_URL.replace('/api/send-email', '/api/health'), { signal: AbortSignal.timeout(5000) });
        services.push({ id: 'relay', name: 'Sending relay', state: r.ok ? 'ok' : 'warn', detail: r.ok ? 'Reachable' : `Answered ${r.status}` });
      } catch (err) {
        services.push({ id: 'relay', name: 'Sending relay', state: 'down', detail: `Not reachable: ${(err as Error).message}` });
      }
    }

    services.push(env.STRIPE_SECRET_KEY
      ? { id: 'stripe', name: 'Stripe', state: 'ok', detail: env.STRIPE_SECRET_KEY.startsWith('sk_test') ? 'Test key set: no real payments are taken.' : 'Live key set. Payments sync every five minutes.' }
      : { id: 'stripe', name: 'Stripe', state: 'off', detail: 'STRIPE_SECRET_KEY is not set, so nobody can pay.' });

    // Icypeas, with our balance.
    if (settings.switches?.prospecting) {
      services.push({ id: 'icypeas', name: 'Icypeas (prospect data)', state: 'off', detail: `Switched off by ${settings.switches.prospecting.by}: ${settings.switches.prospecting.reason}` });
    } else if (!env.ICYPEAS_API_KEY) {
      services.push({ id: 'icypeas', name: 'Icypeas (prospect data)', state: 'off', detail: 'ICYPEAS_API_KEY is not set, so searches use the free directory only.' });
    } else {
      const b = await providerBalance();
      services.push({
        id: 'icypeas',
        name: 'Icypeas (prospect data)',
        state: b.credits === null ? 'warn' : b.low ? 'warn' : 'ok',
        detail: b.credits === null ? (b.note || 'Balance unknown') : `${b.credits.toLocaleString()} credits left${b.low ? ', which is low' : ''}`,
      });
    }

    // The AI model.
    const ai = aiStats();
    const provider = aiProvider();
    if (settings.switches?.ai) {
      services.push({ id: 'ai', name: 'AI model', state: 'off', detail: `Switched off by ${settings.switches.ai.by}: ${settings.switches.ai.reason}` });
    } else if (!provider) {
      services.push({ id: 'ai', name: 'AI model', state: 'off', detail: 'No LLM_API_KEY or ANTHROPIC_API_KEY, so replies are sorted by keyword rules.' });
    } else {
      const failingNow = !!ai.lastErrorAt && (!ai.lastOkAt || ai.lastErrorAt > ai.lastOkAt);
      const model = provider === 'llm' ? env.LLM_MODEL : env.RELAY_MODEL;
      services.push({
        id: 'ai',
        name: 'AI model',
        state: failingNow ? 'warn' : 'ok',
        detail: failingNow
          ? `${aiEngineName()} (${model}): last call failed, ${ai.lastError}`
          : `${aiEngineName()} (${model}), ${ai.calls.toLocaleString()} calls since the server started`,
      });
    }

    services.push(env.VERIFY_SMTP_PROXY
      ? { id: 'verify', name: 'Mailbox checks', state: 'ok', detail: 'Going through the verification proxy.' }
      : { id: 'verify', name: 'Mailbox checks', state: 'warn', detail: 'VERIFY_SMTP_PROXY is not set. Hosts that block port 25 leave many addresses "Not checked".' });

    const { beats, persisted } = await readBeats();
    const now = Date.now();
    const jobs: AdminJobRow[] = JOBS.map((j) => {
      const b = beats.get(j.id);
      return {
        id: j.id,
        label: j.label,
        what: j.what,
        every_ms: j.everyMs,
        health: jobHealth(b, j.everyMs, now),
        last_ok_at: b?.last_ok_at ?? null,
        last_error: b?.last_error ?? null,
        last_error_at: b?.last_error_at ?? null,
        duration_ms: b?.duration_ms ?? null,
      };
    });

    const count = async (q: PromiseLike<{ count: number | null; error: unknown }>) => {
      const { count: n, error } = await q;
      return error ? 0 : n ?? 0;
    };
    const [dueNow, running, mailboxes] = await Promise.all([
      count(supabaseAdmin.from('campaign_contacts').select('*', { count: 'exact', head: true })
        .eq('status', 'active').not('next_send_at', 'is', null).lte('next_send_at', new Date().toISOString())),
      count(supabaseAdmin.from('campaigns').select('*', { count: 'exact', head: true }).eq('status', 'running')),
      count(supabaseAdmin.from('smtp_accounts').select('*', { count: 'exact', head: true }).eq('is_active', true)),
    ]);

    return {
      checked_at: new Date().toISOString(),
      uptime_s: Math.round(process.uptime()),
      version: (process.env.RENDER_GIT_COMMIT || process.env.RAILWAY_GIT_COMMIT_SHA || process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || null,
      services,
      jobs,
      heartbeats_persisted: persisted,
      queue: { due_now: dueNow, running_campaigns: running, active_mailboxes: mailboxes },
      ai: { calls: ai.calls, failed: ai.failed, last_ok_at: ai.lastOkAt, last_error: ai.lastError, last_error_at: ai.lastErrorAt, since: ai.since },
      switches: settings.switches || {},
      kill_switch: settings.kill_switch,
      config_problems: localhostUrlProblems().map((p) => `${p.name} is ${p.value}, so ${p.breaks}`),
    };
  },
};
