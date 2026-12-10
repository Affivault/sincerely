import { warmupService } from '../../services/warmup.service.js';
import { beat } from '../../utils/heartbeat.js';
import { platformSettings } from '../../services/platform-settings.service.js';

/** Warm-up stops with the admin's warm-up switch, and with stop-all-sending: both promise nothing goes out. */
async function warmupStopped(): Promise<boolean> {
  const s = await platformSettings.get();
  return !!s.kill_switch || !!s.switches?.warmup;
}

/**
 * Warm-up Scheduler
 *
 * Trickles warm-up emails between each user's own verified mailboxes on a short
 * interval, so a mailbox's daily warm-up volume is spread across the day rather
 * than sent in a burst (bursts look like spam). Cross-tenant — never exposed
 * over an authenticated HTTP route.
 */

const SEND_MS = 12 * 60 * 1000;    // send warm-up mail every 12 minutes
const ENGAGE_MS = 10 * 60 * 1000;  // open / reply / rescue every 10 minutes
let sendId: ReturnType<typeof setInterval> | null = null;
let engageId: ReturnType<typeof setInterval> | null = null;
let sendRunning = false;
let engageRunning = false;

async function sendTick() {
  if (sendRunning) return; // never overlap — a slow SMTP batch just delays the next tick
  sendRunning = true;
  try {
    if (await warmupStopped()) return;
    const sent = await warmupService.runWarmupTick();
    if (sent > 0) console.log(`[Warmup] sent ${sent} warm-up email(s) this tick`);
  } catch (err: any) {
    console.error('[Warmup] send tick failed:', err.message);
    throw err; // so the heartbeat records the failure
  } finally {
    sendRunning = false;
  }
}

async function engageTick() {
  if (engageRunning) return; // never overlap — sequential IMAP connects can run long
  engageRunning = true;
  try {
    if (await warmupStopped()) return;
    const r = await warmupService.runEngagementTick();
    if (r.opened + r.replied + r.rescued > 0) {
      console.log(`[Warmup] engaged — opened ${r.opened}, replied ${r.replied}, rescued ${r.rescued}`);
    }
  } catch (err: any) {
    console.error('[Warmup] engage tick failed:', err.message);
    throw err; // so the heartbeat records the failure
  } finally {
    engageRunning = false;
  }
}

export function startWarmupScheduler() {
  console.log('[Warmup] Scheduler started (send 12m / engage 10m)');
  // Stagger the kickoffs so send and engage don't fire together at boot.
  const k1 = setTimeout(() => beat('warmup_send', sendTick), 60 * 1000);
  const k2 = setTimeout(() => beat('warmup_engage', engageTick), 3 * 60 * 1000);
  sendId = setInterval(() => beat('warmup_send', sendTick), SEND_MS);
  engageId = setInterval(() => beat('warmup_engage', engageTick), ENGAGE_MS);

  return {
    stop: () => {
      clearTimeout(k1); clearTimeout(k2);
      if (sendId) { clearInterval(sendId); sendId = null; }
      if (engageId) { clearInterval(engageId); engageId = null; }
      console.log('[Warmup] Scheduler stopped');
    },
  };
}
