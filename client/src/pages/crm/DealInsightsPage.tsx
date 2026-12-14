import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  DEAL_STAGES, OPEN_STAGES, annualRecurring, dealValue, medianDaysPerStage,
  outcomesByStage, performanceBySource, reasonBreakdown, plural, sourceLabel, formatMoney } from '@lemlist/shared';
import type { DealStage } from '@lemlist/shared';
import { crmApi } from '../../api/crm.api';
import { SkeletonList } from '../../components/ui/Skeleton';
import { Segmented } from '../../components/ui/Segmented';
import { keepPrevious } from '../../lib/listQuery';
import { Refreshing } from '../../components/ui/Refreshing';
import { PageHeader } from '../../components/shared/PageHeader';
import { cn } from '../../lib/utils';
import {
  BarChart3, Clock, ThumbsDown, ThumbsUp, TrendingUp, Trophy, Info,
} from 'lucide-react';

/* ═══════════════════════════════════════════════════════════════════════
   What the pipeline has been trying to tell you.

   Every deal that has ever closed has been recording where it was when it
   closed, why, how long each stage took and where it came from. None of it
   was ever read back. This is the page that reads it.

   The organising idea is that a percentage is only useful next to the
   thing it is a percentage of. "We lose 60% at proposal" matters because
   of what those deals were worth; a source with a 90% win rate on two
   deals is not better than one with 40% on forty. So every rate here is
   shown with its denominator, and every count with its value.
   ═══════════════════════════════════════════════════════════════════════ */

const WINDOWS = [
  { value: 90, label: '90 days' },
  { value: 180, label: '6 months' },
  { value: 365, label: '12 months' },
  { value: 3650, label: 'All time' },
];

/** Compact from ten thousand up, in the given currency or the account's. */
function money(v: number, currency?: string | null): string {
  return Math.abs(v) >= 10_000 ? formatMoney(v, currency, { compact: true }) : formatMoney(v, currency);
}

function stageLabel(id: DealStage): string {
  return DEAL_STAGES.find((s) => s.id === id)?.label || id;
}

function Panel({ title, hint, icon: Icon, children }: {
  title: string; hint?: string; icon: typeof Trophy; children: React.ReactNode;
}) {
  return (
    <div className="panel p-4">
      <div className="mb-3 flex items-start gap-2">
        <Icon className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-[var(--text-tertiary)]" />
        <div className="min-w-0">
          <p className="text-body font-semibold text-[var(--text-primary)]">{title}</p>
          {hint && <p className="mt-0.5 text-caption leading-relaxed text-[var(--text-tertiary)]">{hint}</p>}
        </div>
      </div>
      {children}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  // A dashed well, so an empty panel reads as "nothing yet", not broken.
  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-app)] px-3 py-3">
      <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[var(--indigo-subtle)] text-[var(--indigo-text)]">
        <Info className="h-3.5 w-3.5" />
      </span>
      <p className="text-body text-[var(--text-tertiary)]">{children}</p>
    </div>
  );
}

/** One reason as a ranked bar, sized against the biggest. */
function ReasonRow({ reason, count, value, max, tone }: { reason: string; count: number; value: number; max: number; tone: 'won' | 'lost' }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-body text-[var(--text-primary)]">{reason}</span>
        <span className="flex-shrink-0 text-caption tabular-nums text-[var(--text-tertiary)]">{count}×</span>
        <span className={cn('flex-shrink-0 text-caption font-semibold tabular-nums', tone === 'lost' ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400')}>{money(value)}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
        <div className={cn('h-full rounded-full', tone === 'lost' ? 'bg-rose-500' : 'bg-emerald-500')} style={{ width: `${max > 0 ? Math.max(4, (count / max) * 100) : 0}%` }} />
      </div>
    </div>
  );
}

/** A labelled proportion bar. Always shows the counts behind the percentage. */
function Bar({ won, lost }: { won: number; lost: number }) {
  const total = won + lost;
  if (total === 0) return <div className="h-1.5 rounded-full bg-[var(--bg-elevated)]" />;
  return (
    <div className="flex h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
      <div className="bg-emerald-500" style={{ width: `${(won / total) * 100}%` }} />
      <div className="bg-rose-500" style={{ width: `${(lost / total) * 100}%` }} />
    </div>
  );
}

export function DealInsightsPage() {
  const [days, setDays] = useState(180);

  const { data, isLoading, isError, isPlaceholderData: stale } = useQuery({
    queryKey: ['crm', 'insights', days],
    queryFn: () => crmApi.insights(days),
    ...keepPrevious,
  });

  const analysis = useMemo(() => {
    if (!data) return null;
    const { deals, history } = data;
    const closed = deals.filter((d) => d.stage === 'won' || d.stage === 'lost');
    const won = closed.filter((d) => d.stage === 'won');

    const wonValue = won.reduce((n, d) => n + dealValue(d), 0);
    const wonArr = won.reduce((n, d) => n + annualRecurring(d), 0);
    const lostValue = closed
      .filter((d) => d.stage === 'lost')
      .reduce((n, d) => n + dealValue(d), 0);

    /*
     * Sales cycle measured from creation to close, over won deals only.
     * Including losses would mix "how long it takes to win" with "how long
     * we take to give up", which move independently and mean opposite
     * things when they get longer.
     */
    const cycles = won
      .map((d) => (d.closed_at ? Math.round((new Date(d.closed_at).getTime() - new Date(d.created_at).getTime()) / 86_400_000) : null))
      .filter((n): n is number => n !== null && n >= 0)
      .sort((a, b) => a - b);
    const medianCycle = cycles.length
      ? (cycles.length % 2 === 0
        ? Math.round((cycles[cycles.length / 2 - 1] + cycles[cycles.length / 2]) / 2)
        : cycles[(cycles.length - 1) / 2])
      : null;

    return {
      closedCount: closed.length,
      wonCount: won.length,
      winRate: closed.length ? Math.round((won.length / closed.length) * 100) : null,
      wonValue,
      wonArr,
      lostValue,
      medianCycle,
      stages: outcomesByStage(deals as any, history as any),
      lostReasons: reasonBreakdown(deals as any, 'lost'),
      wonReasons: reasonBreakdown(deals as any, 'won'),
      sources: performanceBySource(deals as any),
      stageDays: medianDaysPerStage(history as any),
    };
  }, [data]);

  return (
    <div>
      <PageHeader
        icon={BarChart3}
        title="Win / loss"
        description="Where deals die, why, how long they take, and which sources are worth the effort."
        actions={
          <Segmented label="Period" options={WINDOWS} value={days} onChange={setDays} />
        }
      />

      <Refreshing active={stale}>
        {isLoading ? (
          <SkeletonList rows={5} />
        ) : isError || !analysis ? (
          <div className="panel py-16 text-center">
            <p className="text-strong font-medium text-[var(--text-primary)]">Could not load the analysis</p>
            <p className="mt-1 text-body text-[var(--text-tertiary)]">The request failed. It is worth trying again.</p>
          </div>
        ) : analysis.closedCount === 0 ? (
          <div className="panel py-16 text-center">
            <Trophy className="mx-auto mb-3 h-8 w-8 text-[var(--text-tertiary)]" />
            <p className="text-heading font-semibold text-[var(--text-primary)]">Nothing has closed in this window</p>
            <p className="mx-auto mt-1 max-w-md text-body leading-relaxed text-[var(--text-tertiary)]">
              Every stage change is being recorded from now on. Once deals start closing, this page will show
              where they die, what it costs, and which sources are actually worth working.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Headline */}
            <div className="fact-strip grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                <p className="text-caption font-medium text-[var(--text-tertiary)]">Win rate</p>
                <p className="mt-1 text-display font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                  {analysis.winRate}%
                </p>
                <p className="mt-1.5 text-caption text-[var(--text-tertiary)]">
                  {analysis.wonCount} of {analysis.closedCount} closed
                </p>
              </div>
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-3.5 py-3">
                <p className="text-caption font-medium text-[var(--text-tertiary)]">Won</p>
                <p className="mt-1 text-display font-semibold leading-none tabular-nums text-emerald-700 dark:text-emerald-300">
                  {money(analysis.wonValue)}
                </p>
                <p className="mt-1.5 text-caption text-[var(--text-tertiary)]">
                  {analysis.wonArr > 0 ? `${money(analysis.wonArr)} new ARR` : 'total contract value'}
                </p>
              </div>
              <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.05] px-3.5 py-3">
                <p className="text-caption font-medium text-[var(--text-tertiary)]">Lost</p>
                <p className="mt-1 text-display font-semibold leading-none tabular-nums text-rose-700 dark:text-rose-300">
                  {money(analysis.lostValue)}
                </p>
                <p className="mt-1.5 text-caption text-[var(--text-tertiary)]">
                  {plural(analysis.closedCount - analysis.wonCount, 'deal')}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                <p className="text-caption font-medium text-[var(--text-tertiary)]">Sales cycle</p>
                <p className="mt-1 text-display font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                  {analysis.medianCycle === null ? '—' : `${analysis.medianCycle}d`}
                </p>
                <p className="mt-1.5 text-caption text-[var(--text-tertiary)]">median, won deals</p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Where deals die */}
              <Panel
                title="Where deals die"
                hint="The stage a deal was in when it closed. This is the one thing you can act on."
                icon={ThumbsDown}
              >
                {analysis.stages.every((r) => r.won + r.lost === 0) ? (
                  <Empty>
                    Nothing closed in this window has a recorded prior stage yet. Deals that closed before
                    stage history existed are left out rather than guessed at.
                  </Empty>
                ) : (
                  <div className="space-y-3">
                    {analysis.stages.map((row) => {
                      const closed = row.won + row.lost;
                      return (
                        <div key={row.stage}>
                          <div className="mb-1 flex items-baseline justify-between gap-2">
                            <span className="text-body font-medium text-[var(--text-primary)]">
                              {stageLabel(row.stage)}
                            </span>
                            <span className="text-caption tabular-nums text-[var(--text-tertiary)]">
                              {closed === 0 ? 'nothing closed here' : (
                                <>
                                  <span className="font-semibold text-[var(--text-primary)]">{row.winRate}%</span>
                                  {' won · '}{row.won}/{closed}
                                </>
                              )}
                            </span>
                          </div>
                          <Bar won={row.won} lost={row.lost} />
                          {row.lostValue > 0 && (
                            <p className="mt-1 text-micro text-[var(--text-tertiary)]">
                              {money(row.lostValue)} lost from here
                              {row.wonValue > 0 && ` · ${money(row.wonValue)} won`}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Panel>

              {/* How long each stage takes */}
              <Panel
                title="How long each stage takes"
                hint="Median days, over deals that have actually left the stage. A deal still sitting in it has not told you yet."
                icon={Clock}
              >
                {OPEN_STAGES.every((s) => analysis.stageDays[s] === undefined) ? (
                  <Empty>No deal has completed a stage in this window yet.</Empty>
                ) : (
                  <div className="space-y-2.5">
                    {OPEN_STAGES.map((stage) => {
                      const d = analysis.stageDays[stage];
                      const longest = Math.max(...OPEN_STAGES.map((s) => analysis.stageDays[s] ?? 0), 1);
                      return (
                        <div key={stage}>
                          <div className="mb-1 flex items-baseline justify-between gap-2">
                            <span className="text-body font-medium text-[var(--text-primary)]">{stageLabel(stage)}</span>
                            <span className="text-caption tabular-nums text-[var(--text-tertiary)]">
                              {d === undefined ? '—' : plural(d, 'day')}
                            </span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                            <div
                              className="h-full rounded-full bg-[var(--indigo)]"
                              style={{ width: `${((d ?? 0) / longest) * 100}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Panel>

              {/* Why we lose */}
              <Panel
                title="Why deals are lost"
                hint="Ranked by how often, with what it cost. Closes with no reason recorded are left out rather than counted as blank."
                icon={ThumbsDown}
              >
                {analysis.lostReasons.length === 0 ? (
                  <Empty>No reasons recorded yet. They are asked for whenever a deal is marked lost.</Empty>
                ) : (
                  <div className="space-y-2.5">
                    {analysis.lostReasons.map((r) => (
                      <ReasonRow key={r.reason} reason={r.reason} count={r.count} value={r.value} max={Math.max(...analysis.lostReasons.map((x) => x.count))} tone="lost" />
                    ))}
                  </div>
                )}
              </Panel>

              {/* Why we win */}
              <Panel
                title="Why deals are won"
                hint="The other half. Worth reading next to the losses — the same reason often appears in both."
                icon={ThumbsUp}
              >
                {analysis.wonReasons.length === 0 ? (
                  <Empty>No reasons recorded yet.</Empty>
                ) : (
                  <div className="space-y-2.5">
                    {analysis.wonReasons.map((r) => (
                      <ReasonRow key={r.reason} reason={r.reason} count={r.count} value={r.value} max={Math.max(...analysis.wonReasons.map((x) => x.count))} tone="won" />
                    ))}
                  </div>
                )}
              </Panel>
            </div>

            {/* Sources */}
            <Panel
              title="Which sources are worth working"
              hint="Volume is misleading on its own: the channel that produces the most deals is regularly the one that produces the least revenue."
              icon={TrendingUp}
            >
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)]">
                      <th className="px-2 py-1.5 text-left text-caption font-medium text-[var(--text-tertiary)]">Source</th>
                      <th className="px-2 py-1.5 text-right text-caption font-medium text-[var(--text-tertiary)]">Open</th>
                      <th className="px-2 py-1.5 text-right text-caption font-medium text-[var(--text-tertiary)]">Won</th>
                      <th className="px-2 py-1.5 text-right text-caption font-medium text-[var(--text-tertiary)]">Lost</th>
                      <th className="px-2 py-1.5 text-right text-caption font-medium text-[var(--text-tertiary)]">Win rate</th>
                      <th className="px-2 py-1.5 text-right text-caption font-medium text-[var(--text-tertiary)]">Won value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analysis.sources.map((row) => (
                      <tr key={row.source} className="border-b border-[var(--border-subtle)] last:border-0">
                        <td className="px-2 py-2 text-body font-medium text-[var(--text-primary)]">{sourceLabel(row.source)}</td>
                        <td className="px-2 py-2 text-right text-body tabular-nums text-[var(--text-tertiary)]">{row.open}</td>
                        <td className="px-2 py-2 text-right text-body tabular-nums text-emerald-600 dark:text-emerald-400">{row.won}</td>
                        <td className="px-2 py-2 text-right text-body tabular-nums text-rose-600 dark:text-rose-400">{row.lost}</td>
                        <td className="px-2 py-2 text-right text-body font-medium tabular-nums text-[var(--text-primary)]">
                          {row.winRate === null ? '—' : (
                            <span className="inline-flex items-center justify-end gap-2">
                              <span className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-[var(--bg-elevated)] sm:block" aria-hidden>
                                <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${row.winRate}%` }} />
                              </span>
                              {row.winRate}%
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-right text-body font-semibold tabular-nums text-[var(--text-primary)]">
                          {money(row.wonValue)}
                          {row.wonArr > 0 && (
                            <span className="ml-1 text-micro font-normal text-[var(--indigo-text)]">
                              {money(row.wonArr)} ARR
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          </div>
        )}
      </Refreshing>
    </div>
  );
}
