import type { ConfirmOptions } from '../../components/ui/ConfirmDialog';

/**
 * What to ask before resuming a campaign a safety guard paused, or null
 * when it was paused by hand and can simply resume.
 *
 * The play button used to resume without a word, so a campaign the bounce
 * guard had stopped looked like one that "sends an email or two and then
 * stops": it was being paused again by the same guard, and the reason was
 * only shown on the campaign page.
 */
export function resumeConfirmFor(campaign: { paused_signal?: string | null; paused_reason?: string | null }): ConfirmOptions | null {
  const signal = campaign.paused_signal;
  if (!signal) return null;
  const why = campaign.paused_reason ? `${campaign.paused_reason}\n\n` : '';
  const advice: Record<string, string> = {
    bounce_rate: 'Too many of its emails are bouncing, which usually means addresses that were never confirmed. Remove unverified addresses (or switch the campaign to green, verified leads only) before resuming. The guard counts afresh from now and stops it again if the next 20 or so sends bounce like this.',
    complaint_rate: 'Recipients are marking it as spam. The guard counts afresh from now and stops it again if complaints keep coming.',
    open_collapse: 'Opens have collapsed, which usually means the spam folder. The guard counts afresh from now.',
  };
  return {
    title: 'Resume a campaign the safety guard stopped?',
    body: why + (advice[signal] || 'The guard counts afresh from now.'),
    confirmLabel: 'Resume anyway',
    cancelLabel: 'Keep it paused',
  };
}
