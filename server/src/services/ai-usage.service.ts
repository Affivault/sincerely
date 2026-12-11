import { env } from '../config/env.js';
import { supabaseAdmin } from '../config/supabase.js';
import { currentUsageUser, withUsage } from './provider-usage.service.js';

/*
 * Every AI call, as the owners see it: which feature asked, which model
 * answered, how many tokens it took, what that cost, and whether it worked.
 *
 * Two records. A table (migration 123) for the Costs page, written without
 * waiting so a slow insert never slows a reply; and counters in memory since
 * this server started, so the System page can say "the model is failing"
 * even before the migration is run.
 */

export interface AiCall {
  feature: string;
  provider: 'llm' | 'anthropic';
  model: string;
  ok: boolean;
  inputTokens?: number | null;
  outputTokens?: number | null;
  ms: number;
  error?: string | null;
}

const since = new Date().toISOString();
const stats = {
  calls: 0,
  failed: 0,
  lastOkAt: null as string | null,
  lastError: null as string | null,
  lastErrorAt: null as string | null,
};

/** What a call cost at the configured per-million-token rates (zero on a free model). */
export function aiCost(inputTokens: number, outputTokens: number, rates = { in: env.AI_USD_PER_MTOK_IN, out: env.AI_USD_PER_MTOK_OUT }): number {
  const usd = (inputTokens * rates.in + outputTokens * rates.out) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

let warned = false;

/** Record one call. Never throws and never waits. */
export function recordAiCall(call: AiCall): void {
  const now = new Date().toISOString();
  stats.calls++;
  if (call.ok) stats.lastOkAt = now;
  else {
    stats.failed++;
    stats.lastError = (call.error || 'failed').slice(0, 300);
    stats.lastErrorAt = now;
  }
  const inT = Math.max(0, Math.round(call.inputTokens || 0));
  const outT = Math.max(0, Math.round(call.outputTokens || 0));
  const row = {
    user_id: currentUsageUser(),
    feature: call.feature.slice(0, 80),
    provider: call.provider,
    model: call.model.slice(0, 120),
    ok: call.ok,
    input_tokens: inT,
    output_tokens: outT,
    cost_usd: aiCost(inT, outT),
    duration_ms: Math.max(0, Math.round(call.ms)),
    error: call.ok ? null : (call.error || 'failed').slice(0, 300),
  };
  try {
    supabaseAdmin.from('ai_usage').insert(row).then(
      ({ error }: { error: { message: string } | null }) => {
        // Before migration 123 every insert fails the same way: say so once.
        if (error && !warned) { warned = true; console.warn(`[AI usage] not recorded: ${error.message}`); }
      },
      () => { /* never fail an AI call over its log line */ },
    );
  } catch { /* as above */ }
}

/** The counters since this server started. */
export function aiStats() {
  return { ...stats, since };
}

/**
 * Run AI work for one account, so its calls are put against that account on
 * the Costs page. Requests get this from the auth middleware; background jobs
 * (reply reading, Moments, A/B challengers) wrap their own calls with it.
 */
export function forAccount<T>(userId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!userId || currentUsageUser() === userId) return fn();
  return withUsage(userId, 'ai', fn);
}
