import { supabaseAdmin } from '../config/supabase.js';

type Step = 'checkout_started' | 'checkout_failed' | 'checkout_completed' |
  'inbox_attempt' | 'inbox_failed' | 'inbox_verified' |
  'launch_attempt' | 'launch_failed' | 'launched';

// Analytics must never interrupt a checkout, connection or launch.
export async function milestone(account: string, step: Step) {
  try {
    const { error } = await supabaseAdmin.rpc('record_activation', {
      account_id: account, milestone: step,
    }).abortSignal(AbortSignal.timeout(1600));
    if (error) console.warn('Conversion write failed', step, error.code);
  } catch {
    console.warn('Conversion write unavailable', step);
  }
}
