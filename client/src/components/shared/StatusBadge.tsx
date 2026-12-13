import { cn } from '../../lib/utils';
import { TONE, type Tone } from '../ui/tone';
import type { CampaignStatus, ContactCampaignStatus } from '@lemlist/shared';

const DOT = 'inline-block w-1.5 h-1.5 rounded-full mr-1 flex-shrink-0';

/* What each state means, in the shared status language (see ui/tone). */
const campaignTone: Record<string, Tone> = {
  draft: 'neutral', scheduled: 'info', running: 'positive', paused: 'attention', completed: 'neutral', cancelled: 'negative',
};
const contactTone: Record<string, Tone> = {
  pending: 'neutral', active: 'positive', completed: 'neutral', replied: 'info', bounced: 'negative',
  unsubscribed: 'attention', error: 'negative', paused: 'attention', suppressed: 'neutral',
};

interface StatusBadgeProps {
  status: CampaignStatus | ContactCampaignStatus | string;
  type?: 'campaign' | 'contact';
}

export function StatusBadge({ status, type = 'campaign' }: StatusBadgeProps) {
  // A row from an older API, or one mid-migration, can arrive without a
  // status. That used to throw on .charAt and take the whole page down
  // through the error boundary; a missing badge is the honest rendering.
  if (!status) return null;
  const label = status.replace(/_/g, ' ');
  const tone = (type === 'campaign' ? campaignTone : contactTone)[status] || 'neutral';
  const dot = TONE[tone].solid;

  // A toned pill with its dot: status is the first thing scanned down a
  // list, so it carries colour, not just a 6px dot beside grey text.
  return (
    <span className={cn('inline-flex items-center gap-1.5 h-5 px-2 rounded-full text-micro font-semibold leading-none whitespace-nowrap', TONE[tone].bg, TONE[tone].text)}>
      <span className={cn(DOT, 'mr-0', dot, status === 'running' && 'animate-pulse')} />
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </span>
  );
}
