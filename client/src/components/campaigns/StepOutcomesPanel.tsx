/* ═══════════════════════════════════════════════════════════════════════
   Meetings and money per hundred emails, step by step.

   Opens and replies say an email was read. This says whether it booked
   anything: interested and meeting replies credited to the email just
   before them, won deals to their recorded step, both per 100 sent - and,
   for a split step, per version, with the switch offered once one version
   is clearly better at booking meetings.
   ═══════════════════════════════════════════════════════════════════════ */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Banknote, GitBranch, Loader2, Trophy } from 'lucide-react';
import { formatMoney, type StepOutcomeArm } from '@lemlist/shared';
import { analyticsApi } from '../../api/analytics.api';
import { campaignsApi } from '../../api/campaigns.api';
import { cn } from '../../lib/utils';

/** In the account's currency (Settings > General). */
function money(v: number): string {
  return formatMoney(v);
}

function ArmLine({ label, arm, best, peak }: { label: string; arm: StepOutcomeArm; best: boolean; peak: number }) {
  return (
    <div className={cn(
      'flex items-center gap-3 rounded-md px-2 py-1 -mx-2 text-caption',
      best ? 'bg-amber-500/[0.08] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]',
    )}>
      <span className={cn(
        'inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md text-micro font-bold',
        best ? 'bg-amber-500 text-white' : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
      )}>{label}</span>
      <span className="w-20 tabular">{arm.sent.toLocaleString()} sent</span>
      <span className="hidden w-24 sm:block">
        <span className="block h-1 rounded-full bg-[var(--bg-elevated)]">
          <span className={cn('block h-1 rounded-full', best ? 'bg-amber-500' : 'bg-[var(--text-tertiary)] opacity-50')} style={{ width: `${Math.min(100, (arm.meetings_per_100 / peak) * 100)}%` }} />
        </span>
      </span>
      <span className="w-28 tabular">{arm.meetings_per_100.toFixed(1)} meetings/100</span>
      <span className="tabular">{money(arm.revenue_per_100)}/100</span>
      {best && (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-micro font-semibold text-amber-700 ring-1 ring-inset ring-amber-500/30 dark:text-amber-300" data-winner-badge>
          <Trophy className="h-3 w-3" /> Winner
        </span>
      )}
    </div>
  );
}

export function StepOutcomesPanel({ campaignId }: { campaignId: string }) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ['analytics', 'step-outcomes', campaignId],
    queryFn: () => analyticsApi.stepOutcomes(campaignId),
    staleTime: 60_000,
  });
  const promote = useMutation({
    mutationFn: ({ stepId, variant }: { stepId: string; variant: 'a' | 'b' }) => campaignsApi.promoteAbVariant(campaignId, stepId, variant),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['analytics'] });
      qc.invalidateQueries({ queryKey: ['campaigns', campaignId] });
      toast.success('Switched - everyone still to get that step gets the winner');
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not switch'),
  });

  // A response without its steps (an older server, a proxy's error page
  // parsed as JSON) used to take the whole campaign page down with it.
  if (!data || !Array.isArray(data.steps) || data.steps.every((s) => s.sent === 0)) return null;
  const peak = Math.max(0.1, ...data.steps.map((s) => s.meetings_per_100));

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-ui font-semibold text-[var(--text-primary)]">What each step books</h2>
        <p className="text-caption text-[var(--text-tertiary)]">{data.headline}</p>
      </div>
      <ul className="space-y-3">
        {data.steps.map((s) => (
          <li key={s.step_id}>
            <div className="flex items-center gap-3">
              <span className="w-12 flex-shrink-0 text-caption font-semibold text-[var(--text-tertiary)]">Step {s.step_order}</span>
              <span className="min-w-0 flex-1 truncate text-body text-[var(--text-secondary)]" title={s.subject}>{s.subject}</span>
              <span className="hidden w-40 sm:block">
                <span className="block h-1.5 rounded-full bg-[var(--bg-elevated)]">
                  <span className="block h-1.5 rounded-full bg-[var(--indigo)]" style={{ width: `${(s.meetings_per_100 / peak) * 100}%` }} />
                </span>
              </span>
              <span className="w-28 text-right text-caption tabular text-[var(--text-primary)]">{s.meetings_per_100.toFixed(1)} meetings/100</span>
              <span className="hidden w-24 items-center justify-end gap-1 text-right text-caption tabular text-[var(--text-secondary)] md:flex">
                <Banknote className="h-3 w-3" />{money(s.revenue_per_100)}/100
              </span>
            </div>
            {s.split && s.a && s.b && (
              <div className="ml-12 mt-1.5 space-y-1 border-l border-[var(--border-subtle)] pl-3">
                <p className="flex items-center gap-1 text-caption font-medium text-[var(--text-tertiary)]"><GitBranch className="h-3 w-3" /> Split test</p>
                <ArmLine label="A" arm={s.a} best={s.suggestion?.variant === 'a'} peak={Math.max(0.1, s.a.meetings_per_100, s.b.meetings_per_100)} />
                <ArmLine label="B" arm={s.b} best={s.suggestion?.variant === 'b'} peak={Math.max(0.1, s.a.meetings_per_100, s.b.meetings_per_100)} />
                {s.suggestion && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg bg-emerald-500/[0.07] px-2.5 py-1.5">
                    <span className="text-caption text-[var(--text-secondary)]">{s.suggestion.text}</span>
                    <button
                      onClick={() => promote.mutate({ stepId: s.step_id, variant: s.suggestion!.variant })}
                      disabled={promote.isPending}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-caption font-semibold text-white hover:opacity-90 disabled:opacity-60"
                    >
                      {promote.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trophy className="h-3 w-3" />}
                      Use {s.suggestion.variant.toUpperCase()}
                    </button>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
