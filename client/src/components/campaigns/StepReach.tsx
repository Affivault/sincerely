import { cn } from '../../lib/utils';

import type { StepCount } from '../../api/campaigns.api';

export type { StepCount };

const fmt = (n: number) => n.toLocaleString();

/**
 * Who a step of a live campaign has reached and who it still will, under
 * its card: so an edit is never made blind. A step people are about to be
 * sent gets an amber note - that is where a change lands soonest.
 */
export function StepReach({ count, className }: { count?: StepCount; className?: string }) {
  if (!count) return null;
  const soon = count.next24h > 0;
  return (
    <div
      data-step-reach
      className={cn('mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 pl-1 text-caption tabular-nums text-[var(--text-tertiary)]', className)}
    >
      <span title="People who have already been sent this step. They keep what they got.">
        <span className="font-medium text-[var(--text-secondary)]">{fmt(count.had)}</span> had it
      </span>
      <span aria-hidden>·</span>
      <span title="People who have not reached this step yet. An edit reaches all of them.">
        <span className="font-medium text-[var(--text-secondary)]">{fmt(count.waiting)}</span> still to get it
      </span>
      {soon && (
        <>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400" title="Due in the next 24 hours: a change here lands soonest.">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            <span className="font-medium">{fmt(count.next24h)}</span> in the next 24h
          </span>
        </>
      )}
    </div>
  );
}
