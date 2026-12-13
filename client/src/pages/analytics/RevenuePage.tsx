import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Banknote, TrendingUp, Reply, Info } from 'lucide-react';
import { analyticsApi, type CampaignRevenueRow } from '../../api/analytics.api';
import { PageHeader } from '../../components/shared/PageHeader';
import { EmptyState } from '../../components/shared/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';
import { Button } from '../../components/ui/Button';
import { valuePerReply, formatMoney, plural } from '@lemlist/shared';
import { cn } from '../../lib/utils';
// Shared, so every export guards against spreadsheet formulas the same way.
import { csvCell } from '@lemlist/shared';

/* ═══════════════════════════════════════════════════════════════════════
   What the outreach earned.

   Every tool in this category reports reply rate, because reply rate is the
   last thing it can see before the handoff. A sequence replying at 12% that
   closes nothing is worse than one replying at 4% that closes three deals a
   quarter, and a two-product stack structurally cannot tell you which one
   you have - the replies are in one company's database and the revenue is
   in another's.

   This page is the join. It is the reason for owning both halves.
   ═══════════════════════════════════════════════════════════════════════ */

function money(v: number): string {
  return formatMoney(v);
}

/** A rate as a percentage, or an em dash where there is no evidence yet. */
function pct(v: number | null): string {
  return v === null ? '—' : `${Math.round(v * 100)}%`;
}

/** Export the campaign revenue table as a CSV file the browser downloads directly — no server round-trip. */
function exportRevenueCsv(rows: CampaignRevenueRow[]) {
  const header = ['Campaign', 'Sent', 'Replied', 'Deals', 'Won', 'Win rate', 'Per reply', 'Closed'];
  const body = rows.map(r => [
    r.name, r.sent, r.replied, r.deals, r.won, pct(r.win_rate),
    r.value_per_reply === null ? '' : r.value_per_reply, r.won_value,
  ].map(csvCell).join(','));
  const csv = [header.join(','), ...body].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `revenue-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function Stat({ icon: Icon, label, value, sub, tone }: {
  icon: React.ElementType; label: string; value: string; sub?: string; tone?: 'money';
}) {
  return (
    <div className={cn(
      'card px-4 py-3.5',
      tone === 'money' && '!border-emerald-500/25 !bg-emerald-500/[0.05]',
    )}>
      <p className="flex items-center gap-1.5 text-caption font-medium text-[var(--text-tertiary)]">
        <span className={cn(
          'flex h-5 w-5 items-center justify-center rounded-md',
          tone === 'money' ? 'bg-emerald-500/[0.14] text-emerald-700 dark:text-emerald-400' : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
        )}>
          <Icon className="h-3 w-3" strokeWidth={2} />
        </span>
        {label}
      </p>
      <p className={cn(
        'mt-2 font-semibold leading-none tabular-nums tracking-tight',
        tone === 'money' ? 'text-hero text-emerald-700 dark:text-emerald-400' : 'text-display text-[var(--text-primary)]',
      )}>
        {value}
      </p>
      {sub && <p className="mt-1.5 text-caption text-[var(--text-tertiary)]">{sub}</p>}
    </div>
  );
}

export function RevenuePage() {
  const { data: rows, isLoading } = useQuery({
    queryKey: ['analytics', 'revenue'],
    queryFn: analyticsApi.revenue,
  });

  const totals = useMemo(() => {
    const list: CampaignRevenueRow[] = rows || [];
    const won = list.reduce((n, r) => n + r.won_value, 0);
    const strong = list.reduce((n, r) => n + r.strong_won_value, 0);
    const replied = list.reduce((n, r) => n + r.replied, 0);
    return {
      won,
      strong,
      replied,
      pipeline: list.reduce((n, r) => n + r.weighted_open, 0),
      deals: list.reduce((n, r) => n + r.deals, 0),
      perReply: valuePerReply(won, replied),
      /* How much of the headline rests on evidence you would defend. */
      strongShare: won > 0 ? strong / won : null,
    };
  }, [rows]);

  // Campaigns that never produced a deal are still worth seeing — knowing a
  // sequence earned nothing is the point — but they sort below the ones that
  // did, and never above a campaign with real revenue.
  const sorted = useMemo(
    () => [...(rows || [])].sort((a, b) => b.won_value - a.won_value || b.replied - a.replied),
    [rows],
  );

  const nothingAttributed = !isLoading && totals.deals === 0;

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Banknote}
        title="Revenue"
        description="What your outreach earned, not just what it sent."
        actions={sorted.length > 0 && (
          <Button variant="secondary" onClick={() => exportRevenueCsv(sorted)} title="Export the table below as a CSV file">
            Export
          </Button>
        )}
      />

      {isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[86px] rounded-xl" />)}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            icon={Banknote} tone="money" label="Closed from outreach"
            value={money(totals.won)}
            sub={totals.strongShare === null
              ? 'Nothing closed yet'
              : `${money(totals.strong)} on strong evidence`}
          />
          <Stat
            icon={TrendingUp} label="Weighted pipeline"
            value={money(totals.pipeline)}
            sub="Open deals, discounted by stage"
          />
          <Stat
            icon={Reply} label="Value per reply"
            value={totals.perReply === null ? '—' : money(totals.perReply)}
            sub={totals.replied > 0
              ? `Across ${totals.replied.toLocaleString()} repl${totals.replied === 1 ? 'y' : 'ies'}`
              : 'No replies yet'}
          />
          <Stat
            icon={Info} label="Deals attributed"
            value={totals.deals.toLocaleString()}
            sub={(() => { const n = sorted.filter((r) => r.won > 0).length; return `${plural(n, 'campaign')} ${n === 1 ? 'has' : 'have'} closed one`; })()}
          />
        </div>
      )}

      {nothingAttributed ? (
        <div className="panel">
          {/* An empty state that explains the mechanism, because "no data" is
              not actionable and this one has a specific cause. */}
          <EmptyState
            icon={Banknote}
            title="No revenue attributed yet"
            description="A deal is credited to a campaign when it is created from a reply to that campaign — from the unibox, or from a contact who replied. Existing deals were credited where a reply came before the deal."
          />
        </div>
      ) : (
        <>
        {!isLoading && <CampaignMoneyChart rows={sorted} />}
        <div className="panel overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-left">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-caption font-medium text-[var(--text-tertiary)]">
                  <th className="py-2.5 pl-4 pr-3">Campaign</th>
                  <th className="py-2.5 px-3 text-right">Sent</th>
                  <th className="py-2.5 px-3 text-right">Replied</th>
                  <th className="py-2.5 px-3 text-right">Deals</th>
                  <th className="py-2.5 px-3 text-right">Won</th>
                  <th className="py-2.5 px-3 text-right">Win rate</th>
                  <th className="py-2.5 px-3 text-right">Per reply</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">Closed</th>
                </tr>
              </thead>
              <tbody>
                {isLoading
                  ? Array.from({ length: 5 }).map((_, i) => (
                      <tr key={i} className="border-b border-[var(--border-subtle)] last:border-0">
                        <td colSpan={8} className="px-4 py-3"><Skeleton className="h-4 w-full" /></td>
                      </tr>
                    ))
                  : sorted.map((r) => {
                      const earned = r.won_value > 0;
                      return (
                        <tr key={r.id} className="border-b border-[var(--border-subtle)] last:border-0 hover:bg-[var(--bg-hover)] transition-colors">
                          <td className="py-2.5 pl-4 pr-3 max-w-[280px]">
                            <Link
                              to={`/analytics/revenue/${r.id}`}
                              className="block truncate text-body font-semibold text-[var(--text-primary)] hover:text-[var(--indigo-text)] hover:underline decoration-[color:color-mix(in_srgb,var(--indigo)_40%,transparent)] underline-offset-2"
                            >
                              {r.name}
                            </Link>
                          </td>
                          <td className="py-2.5 px-3 text-right text-body tabular-nums text-[var(--text-tertiary)]">{r.sent.toLocaleString()}</td>
                          <td className="py-2.5 px-3 text-right text-body tabular-nums text-[var(--text-secondary)]">{r.replied.toLocaleString()}</td>
                          <td className="py-2.5 px-3 text-right text-body tabular-nums text-[var(--text-secondary)]">{r.deals.toLocaleString()}</td>
                          <td className="py-2.5 px-3 text-right text-body tabular-nums text-[var(--text-secondary)]">{r.won.toLocaleString()}</td>
                          <td className="py-2.5 px-3 text-right">
                            {/* Win rate by threshold: half or better is a win. */}
                            {r.win_rate === null || r.win_rate === undefined ? <span className="text-body text-[var(--text-tertiary)]">{pct(r.win_rate)}</span> : (
                              <span className={cn(
                                'inline-flex h-5 items-center rounded-full px-1.5 text-micro font-semibold tabular-nums',
                                r.win_rate >= 0.5 ? 'bg-emerald-500/[0.12] text-emerald-700 ring-1 ring-inset ring-emerald-600/20 dark:text-emerald-400'
                                  : 'bg-amber-500/[0.14] text-amber-800 ring-1 ring-inset ring-amber-600/25 dark:text-amber-300',
                              )}>{pct(r.win_rate)}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right text-body tabular-nums text-[var(--text-tertiary)]">
                            {r.value_per_reply === null ? '—' : money(r.value_per_reply)}
                          </td>
                          <td className={cn(
                            'py-2.5 pl-3 pr-4 text-right text-strong font-semibold tabular-nums',
                            earned ? 'text-emerald-600 dark:text-emerald-400' : 'font-normal text-[var(--text-tertiary)] opacity-60',
                          )}>
                            {earned ? money(r.won_value) : '—'}
                          </td>
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>
        </div>
        </>
      )}

      {!nothingAttributed && !isLoading && totals.strongShare !== null && totals.strongShare < 1 && (
        <p className="px-1 text-caption text-[var(--text-tertiary)]">
          {money(totals.won - totals.strong)} of the total rests on weaker evidence — deals whose
          contact was in a campaign but never replied to it. Those are shown because they may well
          be real, and named because they may well not be.
        </p>
      )}
    </div>
  );
}

/**
 * Closed and weighted pipeline per campaign, side by side, for the campaigns
 * that have either. One bar per campaign on a shared scale, so the table
 * below reads at a glance.
 */
function CampaignMoneyChart({ rows }: { rows: CampaignRevenueRow[] }) {
  const top = rows
    .filter((r) => r.won_value > 0 || r.weighted_open > 0)
    .sort((a, b) => (b.won_value + b.weighted_open) - (a.won_value + a.weighted_open))
    .slice(0, 6);
  if (top.length < 2) return null;
  const max = Math.max(...top.map((r) => r.won_value + r.weighted_open), 1);
  return (
    <div className="panel p-5" data-revenue-chart>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-strong font-semibold text-[var(--text-primary)]">Where the money came from</h2>
        <div className="flex items-center gap-4 text-caption text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Closed</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[color:color-mix(in_srgb,var(--indigo)_45%,transparent)]" /> Weighted pipeline</span>
        </div>
      </div>
      <ul className="space-y-2.5">
        {top.map((r) => (
          <li key={r.id} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,180px)_1fr_auto]">
            <Link to={`/analytics/revenue/${r.id}`} className="truncate text-body font-medium text-[var(--text-secondary)] hover:text-[var(--indigo-text)]">{r.name}</Link>
            <div className="order-last col-span-2 flex h-3 items-center gap-0.5 sm:order-none sm:col-span-1" title={`${r.name}: ${money(r.won_value)} closed, ${money(r.weighted_open)} weighted pipeline`}>
              {r.won_value > 0 && <span className="h-3 rounded-l-sm rounded-r-sm bg-emerald-500" style={{ width: `${(r.won_value / max) * 100}%` }} />}
              {r.weighted_open > 0 && <span className="h-3 rounded-sm bg-[color:color-mix(in_srgb,var(--indigo)_45%,transparent)]" style={{ width: `${(r.weighted_open / max) * 100}%` }} />}
            </div>
            <span className="w-24 text-right text-caption tabular-nums text-[var(--text-primary)]">{money(r.won_value + r.weighted_open)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
