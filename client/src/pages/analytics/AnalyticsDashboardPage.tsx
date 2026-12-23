import { useState, useMemo, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  analyticsApi,
  type TrendDataPoint,
  type FunnelStep,
  type AbTestStep,
  type CampaignContact,
  type CampaignListItem,
  type HeatmapDay,
} from '../../api/analytics.api';
import type { OverviewAnalytics } from '../../api/analytics.api';
import { apiClient } from '../../api/client';
import { campaignsApi } from '../../api/campaigns.api';
import { Spinner } from '../../components/ui/Spinner';
import { Skeleton } from '../../components/ui/Skeleton';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { PageHeader } from '../../components/shared/PageHeader';
import { StatCard } from '../../components/shared/StatCard';
import { CountUp } from '../../components/ui/CountUp';
import { Avatar } from '../../components/shared/Avatar';
import { useTheme } from '../../context/ThemeContext';
import { Link } from 'react-router-dom';
import { Segmented } from '../../components/ui/Segmented';
import { cn } from '../../lib/utils';
import { SequenceStepsPanel } from '../../components/analytics/SequenceStepsPanel';
import { CampaignCompare } from '../../components/analytics/CampaignCompare';
import { SenderResults } from '../../components/analytics/SenderResults';
import { downloadCsv as saveCsv, csvDate } from '../../lib/csv';
import toast from 'react-hot-toast';
import { keepPrevious } from '../../lib/listQuery';
import { Refreshing } from '../../components/ui/Refreshing';
import { formatDateTime, formatDayMonth, campaignStatusLabel } from '@lemlist/shared';
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion';
import {
  BarChart, Bar,
  Cell,
  XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer,
  AreaChart, Area,
} from 'recharts';
import { Send, Mail, MousePointerClick, MessageSquare, AlertTriangle, Target, Users, ChevronDown, ShieldOff, ShieldCheck, Activity, TrendingUp, TrendingDown, BarChart3, FlaskConical, Layers, Thermometer, ArrowRight, Trophy, ChevronUp, ChevronsUpDown, Eye, Search, Columns3, AtSign } from 'lucide-react';
import { InlineError } from '../../components/ui/AsyncPanel';

// ─── Helpers ───────────────────────────────────────────────────────────────

function safeNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function fmtNum(v: unknown): string {
  return safeNum(v).toLocaleString();
}

function fmtPct(v: unknown): string {
  return `${safeNum(v).toFixed(1)}%`;
}

function engagementScore(c: CampaignContact): number {
  if (c.is_bounced) return 0;
  const s = Math.max(1, c.sent);
  return Math.min(100, Math.round((c.opened / s) * 35 + (c.clicked / s) * 35 + (c.replied ? 30 : 0)));
}

function contactStatusFilter(c: CampaignContact, filter: string): boolean {
  switch (filter) {
    case 'engaged': return engagementScore(c) >= 50;
    case 'silent': return !c.is_bounced && engagementScore(c) < 10;
    case 'bounced': return c.is_bounced;
    case 'replied': return c.replied;
    default: return true;
  }
}

async function downloadCsv(url: string, filename: string) {
  try {
    const resp = await apiClient.get(url, { responseType: 'blob' });
    const blob = new Blob([resp.data], { type: 'text/csv' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch {
    toast.error('Export failed. Please try again.');
  }
}

/* Four clearly different hues, so the lines can be told apart at a glance
   (checked for colour-blind separation; the legend names each one too).
   Replied, the outcome that matters, is the strongest green; rose stays
   reserved for bounces. */
const CHART_COLORS = {
  sent: 'var(--chart-sent)',
  opened: 'var(--chart-opened)',
  clicked: 'var(--chart-clicked)',
  replied: 'var(--chart-replied)',
  bounced: 'var(--chart-bounced)',
};

const tooltipStyle = {
  backgroundColor: 'var(--bg-surface)',
  border: '1px solid var(--border-subtle)',
  borderRadius: '10px',
  boxShadow: 'var(--shadow-lg)',
  padding: '8px 12px',
  fontSize: '12px',
};

// ─── Micro components ──────────────────────────────────────────────────────

function ChangeChip({ change }: { change: number | null }) {
  if (change === null) return null;
  const up = change >= 0;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-0.5 text-caption font-semibold px-1.5 py-0.5 rounded-full',
        up ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
      )}
    >
      {up ? <TrendingUp className="h-2.5 w-2.5" /> : <TrendingDown className="h-2.5 w-2.5" />}
      {Math.abs(change).toFixed(1)}%
    </span>
  );
}

function MetricBar({ value, max, color }: { value: number; max: number; color: string }) {
  const w = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="h-1.5 w-full rounded-full overflow-hidden bg-[var(--bg-elevated)]">
      <div className="h-full rounded-full transition-all duration-700" style={{ width: `${w}%`, backgroundColor: color }} />
    </div>
  );
}

function SortIcon({ col, sortKey, sortDir }: { col: string; sortKey: string; sortDir: 'asc' | 'desc' }) {
  if (sortKey !== col) return <ChevronsUpDown className="h-3 w-3 text-[var(--text-tertiary)]" />;
  return sortDir === 'asc'
    ? <ChevronUp className="h-3 w-3 text-[var(--indigo-text)]" />
    : <ChevronDown className="h-3 w-3 text-[var(--indigo-text)]" />;
}

/**
 * A sortable column header. The whole cell still sorts on a mouse click; the
 * button inside it is the keyboard (and screen reader) way to do the same.
 */
function SortableTh({ label, col, sortKey, sortDir, onSort }: {
  label: string; col: string; sortKey: string; sortDir: 'asc' | 'desc'; onSort: () => void;
}) {
  const on = sortKey === col;
  return (
    <th
      scope="col"
      aria-sort={on ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
      className="text-right py-2.5 px-3 text-micro text-[var(--text-tertiary)] font-medium cursor-pointer hover:text-[var(--text-primary)] select-none"
      onClick={onSort}
    >
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onSort(); }}
        className="inline-flex min-h-6 items-center gap-1 justify-end"
      >
        {label}
        <SortIcon col={col} sortKey={sortKey} sortDir={sortDir} />
      </button>
    </th>
  );
}

/** Words for a chart: the same numbers the picture is drawn from. */
function chartLabel(title: string, rows: { name: string; value: number | string }[]): string {
  return `${title}: ${rows.map((r) => `${r.name} ${typeof r.value === 'number' ? fmtNum(r.value) : r.value}`).join(', ')}`;
}

function EmptyDeepDive({ icon: Icon, title, description }: { icon: React.ElementType; title: string; description: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 gap-3">
      <div className="w-12 h-12 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
        <Icon className="h-5 w-5 text-[var(--text-tertiary)]" strokeWidth={1.5} />
      </div>
      <p className="text-strong font-semibold text-[var(--text-primary)]">{title}</p>
      <p className="text-body text-[var(--text-tertiary)] max-w-sm text-center">{description}</p>
    </div>
  );
}

// ─── Funnel visualisation ──────────────────────────────────────────────────

function FunnelViz({ sent, opened, clicked, replied, bounced }: {
  sent: number; opened: number; clicked: number; replied: number; bounced: number;
}) {
  const bars = [
    { label: 'Sent', count: sent, color: CHART_COLORS.sent },
    { label: 'Opened', count: opened, color: CHART_COLORS.opened },
    { label: 'Clicked', count: clicked, color: CHART_COLORS.clicked },
    { label: 'Replied', count: replied, color: CHART_COLORS.replied },
    { label: 'Bounced', count: bounced, color: CHART_COLORS.bounced },
  ];
  return (
    <div className="space-y-2 py-2">
      {bars.map((bar, i) => {
        const pct = sent > 0 ? (bar.count / sent) * 100 : 0;
        // Bounces happen at send time, before opens/clicks/replies — they
        // aren't the next stage in the funnel, so no "dropped into" reading
        // makes sense for this row.
        const prev = i > 0 && bar.label !== 'Bounced' ? bars[i - 1].count : null;
        const dropped = prev !== null && prev > 0 ? prev - bar.count : null;
        const dropPct = dropped !== null && prev ? ((dropped / prev) * 100).toFixed(0) : null;
        return (
          <div key={bar.label}>
            {dropped !== null && dropped > 0 && (
              <div className="flex items-center gap-2 pl-[80px] mb-1">
                <div className="w-px h-3 bg-[var(--border-subtle)] ml-3" />
                <span className="text-micro text-[var(--text-tertiary)]">
                  ↓ {fmtNum(dropped)} dropped ({dropPct}%)
                </span>
              </div>
            )}
            <div className="flex items-center gap-3">
              <span className="w-[72px] text-right text-caption font-medium text-[var(--text-secondary)] flex-shrink-0">
                {bar.label}
              </span>
              <div className="flex-1 h-9 bg-[var(--bg-elevated)] rounded-lg overflow-hidden border border-[var(--border-subtle)]">
                <div
                  className="h-full rounded-lg flex items-center transition-all duration-700 ease-out"
                  style={{ width: `${Math.max(pct, 1)}%`, backgroundColor: bar.color, opacity: 0.85 }}
                />
              </div>
              <div className="w-36 flex-shrink-0">
                <span className="text-strong font-bold tabular-nums text-[var(--text-primary)]">{fmtNum(bar.count)}</span>
                <span className="ml-1.5 text-caption text-[var(--text-tertiary)] tabular-nums">
                  {sent > 0 ? `(${pct.toFixed(1)}%)` : ''}
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Heatmap ───────────────────────────────────────────────────────────────

function HeatmapGrid({ grid, maxValue }: { grid: HeatmapDay[]; maxValue: number }) {
  const hours = Array.from({ length: 24 }, (_, i) => (i < 10 ? `0${i}` : `${i}`));
  // The picture in words: the busiest slot of each day.
  const summary = grid
    .map((row) => {
      const best = row.hours.reduce((bi, v, i, arr) => (v > arr[bi] ? i : bi), 0);
      return { day: row.day, hour: best, value: row.hours[best] ?? 0 };
    })
    .filter((d) => d.value > 0)
    .map((d) => `${d.day} peaks at ${d.hour}:00 (${d.value})`)
    .join(', ');
  return (
    <div className="relative overflow-x-auto">
      <div className="min-w-[640px]" role="img" aria-label={`Engagement by day of week and hour. ${summary || 'No engagement yet'}`}>
        <div className="flex gap-px mb-1 pl-[52px]">
          {hours.map((h) => (
            <div key={h} className="w-[22px] text-micro text-center text-[var(--text-tertiary)] flex-shrink-0">
              {Number(h) % 3 === 0 ? h : ''}
            </div>
          ))}
        </div>
        <div className="space-y-px">
          {grid.map((row) => (
            <div key={row.day} className="flex items-center gap-px">
              <span className="w-[48px] text-micro text-right pr-2 flex-shrink-0 text-[var(--text-tertiary)] font-medium">
                {row.day}
              </span>
              {row.hours.map((val, h) => {
                const intensity = maxValue > 0 ? val / maxValue : 0;
                return (
                  <div
                    key={h}
                    className="w-[22px] h-[22px] rounded flex-shrink-0 transition-colors"
                    style={{
                      backgroundColor: intensity > 0
                        ? `rgba(47,63,156, ${Math.min(1, intensity * 1.2).toFixed(2)})`
                        : 'var(--bg-elevated)',
                    }}
                    title={val > 0 ? `${row.day} ${h}:00 — ${val} engagements` : undefined}
                  />
                );
              })}
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3 mt-3 pl-[52px]">
          <span className="text-micro text-[var(--text-tertiary)]">Low</span>
          <div className="flex gap-0.5">
            {[0.1, 0.25, 0.45, 0.65, 0.85, 1].map((o) => (
              <div key={o} className="w-4 h-4 rounded-sm" style={{ backgroundColor: `rgba(47,63,156,${o})` }} />
            ))}
          </div>
          <span className="text-micro text-[var(--text-tertiary)]">High</span>
        </div>
      </div>
    </div>
  );
}

// ─── A/B variant card ──────────────────────────────────────────────────────

function VariantCard({ variant, label, subject, stats, isWinner }: {
  variant: 'a' | 'b';
  label: string;
  subject: string;
  stats: { sent: number; open_rate: number; click_rate: number; reply_rate: number };
  isWinner: boolean;
}) {
  const metricMax = Math.max(stats.open_rate, 100);
  return (
    <div className={cn(
      'rounded-xl border p-5 relative transition-all',
      isWinner
        ? 'border-emerald-500/40 bg-emerald-500/5 shadow-[0_0_0_1px_rgba(16,185,129,0.12)]'
        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]'
    )}>
      {isWinner && (
        <div className="absolute top-3 right-3 flex items-center gap-1 text-micro font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full">
          <Trophy className="h-3 w-3" /> Winner
        </div>
      )}
      <div className="flex items-center gap-2 mb-2">
        <span className={cn(
          'text-caption font-bold px-2 py-0.5 rounded',
          variant === 'a' ? 'bg-indigo-500/15 text-indigo-400' : 'bg-violet-500/15 text-violet-400'
        )}>
          Variant {variant.toUpperCase()}
        </span>
      </div>
      <p className="text-body text-[var(--text-secondary)] mb-4 line-clamp-2 italic">"{subject}"</p>

      <div className="space-y-3">
        {[
          { label: 'Open rate', value: stats.open_rate, color: CHART_COLORS.opened },
          { label: 'Click rate', value: stats.click_rate, color: CHART_COLORS.clicked },
          { label: 'Reply rate', value: stats.reply_rate, color: CHART_COLORS.replied },
        ].map(({ label, value, color }) => (
          <div key={label}>
            <div className="flex justify-between text-caption mb-1">
              <span className="text-[var(--text-secondary)]">{label}</span>
              <span className="font-bold text-[var(--text-primary)]">{fmtPct(value)}</span>
            </div>
            <MetricBar value={value} max={metricMax} color={color} />
          </div>
        ))}
      </div>

      <div className="mt-4 pt-3 border-t border-[var(--border-subtle)]">
        <span className="text-caption text-[var(--text-tertiary)]">{fmtNum(stats.sent)} emails sent</span>
      </div>
    </div>
  );
}

// ─── Campaign Leaderboard ──────────────────────────────────────────────────

function CampaignLeaderboard({
  campaigns,
  onSelect,
}: { campaigns: CampaignListItem[]; onSelect: (id: string) => void }) {
  const [sortKey, setSortKey] = useState<keyof CampaignListItem>('sent');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const sorted = useMemo(() => {
    return [...campaigns].sort((a, b) => {
      const av = safeNum(a[sortKey]);
      const bv = safeNum(b[sortKey]);
      return sortDir === 'desc' ? bv - av : av - bv;
    });
  }, [campaigns, sortKey, sortDir]);

  const toggleSort = (key: keyof CampaignListItem) => {
    if (sortKey === key) setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    else { setSortKey(key); setSortDir('desc'); }
  };

  const maxSent = Math.max(1, ...campaigns.map((c) => c.sent));

  const cols: { key: keyof CampaignListItem; label: string }[] = [
    { key: 'sent', label: 'Sent' },
    { key: 'open_rate', label: 'Opens' },
    { key: 'click_rate', label: 'Clicks' },
    { key: 'reply_rate', label: 'Replies' },
    { key: 'bounce_rate', label: 'Bounce' },
  ];

  // relative: the screen-reader labels in the header are positioned, and
  // without a containing block in here they escaped the scroll box and
  // pushed the whole page 250px wider than a phone.
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full text-strong">
        <thead>
          <tr className="border-b border-[var(--border-subtle)]">
            <th className="text-left py-2.5 px-4 text-micro text-[var(--text-tertiary)] font-medium">
              Campaign
            </th>
            {cols.map((c) => (
              <SortableTh
                key={c.key}
                label={c.label}
                col={String(c.key)}
                sortKey={String(sortKey)}
                sortDir={sortDir}
                onSort={() => toggleSort(c.key)}
              />
            ))}
            <th className="text-left py-2.5 px-3 text-micro text-[var(--text-tertiary)] font-medium w-32">
              Volume
            </th>
            <th className="w-10"><span className="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((c, rank) => (
            <tr
              key={c.id}
              className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer group"
              onClick={() => onSelect(c.id)}
            >
              <td className="py-3.5 px-4">
                <div className="flex items-center gap-2.5">
                  <span className={cn(
                    'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md text-micro font-bold tabular-nums',
                    rank === 0 ? 'bg-[var(--indigo)] text-[var(--on-indigo)]' : rank < 3 ? 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)]' : 'text-[var(--text-tertiary)]',
                  )}>{rank + 1}</span>
                  <span
                    className={cn(
                      'w-1.5 h-1.5 rounded-full flex-shrink-0',
                      c.status === 'running' ? 'bg-emerald-500' :
                      c.status === 'paused' ? 'bg-amber-500' :
                      c.status === 'completed' ? 'bg-[var(--text-tertiary)]' : 'bg-[var(--border-subtle)]'
                    )}
                  />
                  {/* The row opens on a mouse click anywhere; the name is the keyboard path. */}
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onSelect(c.id); }}
                    className="min-h-6 rounded text-left font-medium text-strong text-[var(--text-primary)] max-w-[280px] truncate"
                  >
                    {c.name}
                  </button>
                </div>
              </td>
              <td className="py-3.5 px-3 text-right tabular-nums text-strong font-medium text-[var(--text-secondary)]">
                {fmtNum(c.sent)}
              </td>
              <td className="py-3.5 px-3 text-right">
                <span className={cn(
                  'tabular-nums text-strong font-semibold',
                  c.open_rate >= 30 ? 'text-emerald-600 dark:text-emerald-400' : c.open_rate >= 15 ? 'text-amber-700 dark:text-amber-400' : 'text-[var(--text-secondary)]'
                )}>
                  {fmtPct(c.open_rate)}
                </span>
              </td>
              <td className="py-3.5 px-3 text-right">
                <span className="tabular-nums text-strong font-medium text-[var(--text-secondary)]">
                  {fmtPct(c.click_rate)}
                </span>
              </td>
              <td className="py-3.5 px-3 text-right">
                <span className="inline-flex flex-col items-stretch">
                <span className={cn(
                  'tabular-nums text-strong font-semibold',
                  c.reply_rate >= 5 ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--text-secondary)]'
                )}>
                  {fmtPct(c.reply_rate)}
                </span>
                {/* The figure a campaign is judged by gets a bar; 15% reads as full. */}
                <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-[var(--bg-elevated)]" aria-hidden="true">
                  <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${Math.min(100, (safeNum(c.reply_rate) / 15) * 100)}%` }} />
                </span>
                </span>
              </td>
              <td className="py-3.5 px-3 text-right">
                <span className={cn(
                  'tabular-nums text-strong',
                  c.bounce_rate >= 5 ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-[var(--text-tertiary)]'
                )}>
                  {fmtPct(c.bounce_rate)}
                </span>
              </td>
              <td className="py-3.5 px-3 w-32">
                <MetricBar value={c.sent} max={maxSent} color="var(--indigo)" />
              </td>
              <td className="py-3.5 px-2">
                <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The leaderboard as a file: the same rows, all time, rates as numbers. */
function leaderboardCsv(campaigns: CampaignListItem[]) {
  saveCsv(
    `campaign-leaderboard-${csvDate()}.csv`,
    ['Campaign', 'Status', 'Created', 'Sent', 'People reached', 'Opened', 'Open rate (%)', 'Clicked', 'Click rate (%)', 'Replied', 'Reply rate (%)', 'Bounced', 'Bounce rate (%)'],
    campaigns.map((c) => [
      c.name, campaignStatusLabel(c.status), c.created_at.slice(0, 10), c.sent, c.contacts_sent ?? '',
      c.opened, c.open_rate, c.clicked, c.click_rate, c.replied, c.reply_rate, c.bounced, c.bounce_rate,
    ]),
  );
}

/** One campaign's step table as a file. */
function stepsCsv(campaignName: string, steps: FunnelStep[]) {
  saveCsv(
    `steps-${campaignName.replace(/[^\w-]+/g, '-').slice(0, 40) || 'campaign'}-${csvDate()}.csv`,
    ['Step', 'Subject', 'Delay (days)', 'Sent', 'Opened', 'Open rate (%)', 'Clicked', 'Click rate (%)', 'Replied', 'Reply rate (%)', 'Bounced', 'Bounce rate (%)'],
    steps.map((st) => [
      st.step_number, st.subject, st.delay_days, st.sent, st.opened, st.open_rate, st.clicked, st.click_rate,
      st.replied, st.reply_rate, st.bounced, st.bounce_rate,
    ]),
  );
}

// ─── Deliverability section ────────────────────────────────────────────────

function DeliverabilitySection({
  deliverability,
  overview,
}: {
  deliverability: { dcs_distribution: { label: string; value: number; color: string }[]; suppression_by_reason: { label: string; value: number; color: string }[] } | undefined;
  overview: OverviewAnalytics | undefined;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const avgDcs = safeNum(overview?.avg_dcs_score);
  const dcsColor = avgDcs >= 80 ? '#4F6B5C' : avgDcs >= 50 ? '#7A6A3F' : '#9A5748';
  const circumference = 2 * Math.PI * 36;
  const progress = circumference - (avgDcs / 100) * circumference;

  const totalContacts = safeNum(overview?.total_contacts);
  const verifiedPct = totalContacts > 0
    ? Math.round((safeNum(overview?.verified_contacts) / totalContacts) * 100)
    : 0;

  const suppressionTotal = (deliverability?.suppression_by_reason || []).reduce((s, r) => s + r.value, 0);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-0 lg:divide-x lg:divide-[var(--border-subtle)] [&>*]:lg:px-6 [&>*:first-child]:lg:pl-0 [&>*:last-child]:lg:pr-0">
      {/* DCS Gauge */}
      <div className="flex flex-col items-center gap-4">
        <svg width="88" height="88" viewBox="0 0 88 88" role="img" aria-label={`Average DCS score ${avgDcs} out of 100`}>
          <circle cx="44" cy="44" r="36" fill="none" stroke="var(--border-subtle)" strokeWidth="9" />
          <circle
            cx="44" cy="44" r="36" fill="none"
            stroke={dcsColor} strokeWidth="9"
            strokeDasharray={circumference}
            strokeDashoffset={progress}
            strokeLinecap="round"
            transform="rotate(-90 44 44)"
            style={{ transition: 'stroke-dashoffset 0.8s ease' }}
          />
          <text x="44" y="49" textAnchor="middle" fill="var(--text-primary)" fontSize="17" fontWeight="700">
            {avgDcs}
          </text>
        </svg>
        <div className="text-center">
          <p className="text-body font-semibold text-[var(--text-primary)]">Avg. DCS Score</p>
          <p className="text-caption text-[var(--text-tertiary)] mt-0.5">
            {fmtNum(overview?.verified_contacts)} of {fmtNum(totalContacts)} verified ({verifiedPct}%)
          </p>
        </div>
        <div className="w-full space-y-1.5">
          {[
            { label: 'Verified (DCS≥60)', value: safeNum(overview?.verified_contacts), color: '#4F6B5C' },
            { label: 'Bounced contacts', value: safeNum(overview?.bounced_contacts), color: '#9A5748' },
          ].map((row) => (
            <div key={row.label} className="flex items-center justify-between text-caption">
              <div className="flex items-center gap-1.5">
                <div className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: row.color }} />
                <span className="text-[var(--text-secondary)]">{row.label}</span>
              </div>
              <span className="font-semibold text-[var(--text-primary)]">{fmtNum(row.value)}</span>
            </div>
          ))}
        </div>
        <div className="flex gap-2 w-full">
          <Link to="/verification" className="icon-btn flex-1 h-7 text-caption justify-center text-center">Verify</Link>
          <Link to="/suppression" className="icon-btn flex-1 h-7 text-caption justify-center text-center">Suppressed</Link>
        </div>
      </div>

      {/* DCS Distribution */}
      <div className="min-w-0">
        <h3 className="text-body font-semibold text-[var(--text-primary)] mb-4 flex items-center gap-1.5">
          <TrendingUp className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
          DCS Distribution
        </h3>
        {(deliverability?.dcs_distribution || []).filter((d) => d.value > 0).length > 0 ? (
          <div
            className="h-44"
            role="img"
            aria-label={chartLabel('DCS distribution', (deliverability?.dcs_distribution || []).filter((d) => d.value > 0).map((d) => ({ name: d.label, value: d.value })))}
          >
            <ErrorBoundary fallback={<p className="text-body text-center text-[var(--text-tertiary)]">Chart unavailable</p>}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={(deliverability?.dcs_distribution || []).filter((d) => d.value > 0)} barSize={32}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
                  <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: 'var(--text-tertiary)', fontSize: 9.5 }} dy={5} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fill: 'var(--text-tertiary)', fontSize: 10 }} dx={-4} />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-hover)', radius: 6 }} />
                  <Bar dataKey="value" radius={[5, 5, 0, 0]} name="Contacts" isAnimationActive={!reducedMotion}>
                    {(deliverability?.dcs_distribution || []).map((entry, i) => (
                      <Cell key={i} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </ErrorBoundary>
          </div>
        ) : (
          <EmptyDeepDive icon={ShieldCheck} title="No DCS data yet" description="Verify contacts to see their scores here." />
        )}
      </div>

      {/* Suppression breakdown */}
      <div className="min-w-0">
        <h3 className="text-body font-semibold text-[var(--text-primary)] mb-4 flex items-center gap-1.5">
          <ShieldOff className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
          Suppression breakdown
        </h3>
        {(deliverability?.suppression_by_reason || []).some((r) => r.value > 0) ? (
          <div className="space-y-3">
            {(deliverability?.suppression_by_reason || []).filter((r) => r.value > 0).map((item) => {
              const pct = suppressionTotal > 0 ? Math.round((item.value / suppressionTotal) * 100) : 0;
              return (
                <div key={item.label}>
                  <div className="flex justify-between text-caption mb-1">
                    <div className="flex items-center gap-1.5">
                      <div className="w-2 h-2 rounded-full" style={{ backgroundColor: item.color }} />
                      <span className="text-[var(--text-secondary)]">{item.label}</span>
                    </div>
                    <span className="font-semibold text-[var(--text-primary)]">{fmtNum(item.value)} <span className="text-[var(--text-tertiary)] font-normal">({pct}%)</span></span>
                  </div>
                  <MetricBar value={item.value} max={suppressionTotal} color={item.color} />
                </div>
              );
            })}
            <div className="pt-2 border-t border-[var(--border-subtle)]">
              <div className="flex justify-between text-caption">
                <span className="text-[var(--text-tertiary)]">Total suppressed</span>
                <span className="font-bold text-[var(--text-primary)]">{fmtNum(suppressionTotal)}</span>
              </div>
            </div>
          </div>
        ) : (
          <EmptyDeepDive icon={ShieldOff} title="No suppressions" description="Contacts blocked from receiving emails appear here." />
        )}
      </div>
    </div>
  );
}

// ─── Campaign contacts tab ─────────────────────────────────────────────────

function ContactsTab({ contacts }: { contacts: CampaignContact[] }) {
  const [filter, setFilter] = useState('all');
  const [sortKey, setSortKey] = useState<'score' | 'opened' | 'clicked' | 'sent'>('score');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    return contacts
      .filter((c) => contactStatusFilter(c, filter))
      .filter((c) => {
        if (!search) return true;
        const q = search.toLowerCase();
        return (
          c.email.toLowerCase().includes(q) ||
          (c.first_name || '').toLowerCase().includes(q) ||
          (c.last_name || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const av = sortKey === 'score' ? engagementScore(a) : safeNum((a as any)[sortKey]);
        const bv = sortKey === 'score' ? engagementScore(b) : safeNum((b as any)[sortKey]);
        return sortDir === 'desc' ? bv - av : av - bv;
      });
  }, [contacts, filter, search, sortKey, sortDir]);

  const filterCounts = useMemo(() => ({
    all: contacts.length,
    engaged: contacts.filter((c) => engagementScore(c) >= 50).length,
    replied: contacts.filter((c) => c.replied).length,
    silent: contacts.filter((c) => !c.is_bounced && engagementScore(c) < 10).length,
    bounced: contacts.filter((c) => c.is_bounced).length,
  }), [contacts]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {(['all', 'engaged', 'replied', 'silent', 'bounced'] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            aria-pressed={filter === f}
            className={cn(
              'inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-caption font-medium border transition-all',
              filter === f
                ? 'bg-[var(--indigo)] border-[var(--indigo)] text-[var(--on-indigo)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
            )}
          >
            {f.charAt(0).toUpperCase() + f.slice(1)}
            <span className={cn(
              'text-micro px-1 py-px rounded font-bold',
              filter === f ? 'bg-[color:color-mix(in_srgb,var(--on-indigo)_20%,transparent)] text-[var(--on-indigo)]' : 'bg-[var(--bg-hover)] text-[var(--text-tertiary)]'
            )}>
              {filterCounts[f]}
            </span>
          </button>
        ))}
        <div className="ml-auto flex items-center gap-1.5 px-2.5 h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
          <Search className="h-3 w-3 text-[var(--text-tertiary)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search contacts…"
            aria-label="Search contacts"
            className="rounded bg-transparent text-caption text-[var(--text-primary)] outline-none focus-visible:shadow-[var(--ring-focus)] placeholder:text-[var(--text-tertiary)] w-32"
          />
        </div>
      </div>

      <div className="relative overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
        <table className="w-full text-strong">
          <thead>
            <tr className="bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)]">
              <th className="text-left py-2.5 px-4 text-micro text-[var(--text-tertiary)] font-medium">Contact</th>
              <th className="text-left py-2.5 px-3 text-micro text-[var(--text-tertiary)] font-medium">Status</th>
              <SortableTh
                label="Engagement"
                col="score"
                sortKey={sortKey}
                sortDir={sortDir}
                onSort={() => { setSortKey('score'); setSortDir(sortKey === 'score' && sortDir === 'desc' ? 'asc' : 'desc'); }}
              />
              <SortableTh
                label="Sent"
                col="sent"
                sortKey={sortKey}
                sortDir={sortDir}
                onSort={() => { setSortKey('sent'); setSortDir(sortKey === 'sent' && sortDir === 'desc' ? 'asc' : 'desc'); }}
              />
              <SortableTh
                label="Opens"
                col="opened"
                sortKey={sortKey}
                sortDir={sortDir}
                onSort={() => { setSortKey('opened'); setSortDir(sortKey === 'opened' && sortDir === 'desc' ? 'asc' : 'desc'); }}
              />
              <SortableTh
                label="Clicks"
                col="clicked"
                sortKey={sortKey}
                sortDir={sortDir}
                onSort={() => { setSortKey('clicked'); setSortDir(sortKey === 'clicked' && sortDir === 'desc' ? 'asc' : 'desc'); }}
              />
              <th className="text-center py-2.5 px-3 text-micro text-[var(--text-tertiary)] font-medium">Reply</th>
              <th className="text-right py-2.5 px-3 text-micro text-[var(--text-tertiary)] font-medium">DCS</th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, 50).map((c) => {
              const score = engagementScore(c);
              const name = [c.first_name, c.last_name].filter(Boolean).join(' ');
              return (
                <tr key={c.contact_id} className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] transition-colors">
                  <td className="py-2.5 px-4">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={name || undefined} email={c.email} size="md" />
                      <div className="min-w-0">
                        <p className="text-body font-medium text-[var(--text-primary)] truncate">{name || c.email}</p>
                        {name && <p className="text-caption text-[var(--text-tertiary)] truncate">{c.email}</p>}
                      </div>
                    </div>
                  </td>
                  <td className="py-2.5 px-3">
                    <Badge variant={
                      c.is_bounced ? 'danger' :
                      c.replied ? 'success' :
                      c.status === 'unsubscribed' ? 'danger' :
                      score >= 50 ? 'info' : 'default'
                    }>
                      {c.is_bounced ? 'Bounced' : c.status || 'pending'}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="flex items-center gap-2 justify-end">
                      <div className="w-16">
                        <MetricBar value={score} max={100} color={score >= 70 ? '#4F6B5C' : score >= 40 ? '#7A6A3F' : '#8E8E88'} />
                      </div>
                      <span className={cn(
                        'text-caption font-bold tabular-nums w-7 text-right',
                        score >= 70 ? 'text-emerald-600 dark:text-emerald-400' : score >= 40 ? 'text-amber-700 dark:text-amber-400' : 'text-[var(--text-tertiary)]'
                      )}>
                        {score}
                      </span>
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right tabular-nums text-body text-[var(--text-secondary)]">{c.sent}</td>
                  <td className="py-2.5 px-3 text-right tabular-nums text-body text-[var(--text-secondary)]">{c.opened}</td>
                  <td className="py-2.5 px-3 text-right tabular-nums text-body text-[var(--text-secondary)]">{c.clicked}</td>
                  <td className="py-2.5 px-3 text-center">
                    {c.replied ? (
                      <span className="inline-flex items-center gap-1 text-micro font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded-full">
                        <MessageSquare className="h-2.5 w-2.5" /> Yes
                      </span>
                    ) : (
                      <span className="text-[var(--text-tertiary)]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    {c.dcs_score != null ? (
                      <span className={cn(
                        'text-caption font-semibold tabular-nums',
                        c.dcs_score >= 80 ? 'text-emerald-600 dark:text-emerald-400' : c.dcs_score >= 50 ? 'text-amber-700 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'
                      )}>
                        {c.dcs_score}
                      </span>
                    ) : (
                      <span className="text-[var(--text-tertiary)]">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtered.length > 50 && (
          <div className="py-2 px-4 text-center bg-[var(--bg-elevated)] border-t border-[var(--border-subtle)]">
            <p className="text-caption text-[var(--text-tertiary)]">Showing 50 of {filtered.length} contacts</p>
          </div>
        )}
        {filtered.length === 0 && (
          <div className="py-8 text-center text-[var(--text-tertiary)] text-body">
            No contacts match the current filter.
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Main page ─────────────────────────────────────────────────────────────

const DATE_RANGE_MAP = { '7d': 7, '30d': 30, '90d': 90 } as const;

type Mode = 'overview' | 'campaign' | 'compare' | 'senders';
type CampaignTab = 'stats' | 'funnel' | 'abtest' | 'contacts' | 'heatmap';

export function AnalyticsDashboardPage() {
  const reducedMotion = usePrefersReducedMotion();
  const { theme } = useTheme();
  const [mode, setMode] = useState<Mode>('overview');
  const [dateRange, setDateRange] = useState<'7d' | '30d' | '90d'>('30d');
  const [selectedId, setSelectedId] = useState<string>('');
  const [campaignTab, setCampaignTab] = useState<CampaignTab>('stats');
  const [campaignSearch, setCampaignSearch] = useState('');

  const days = DATE_RANGE_MAP[dateRange];

  // ── Global queries ──────────────────────────────────────────────────────
  const { data: overview, isLoading: overviewLoading, isError: overviewFailed, error: overviewError, refetch: refetchOverview, isPlaceholderData: stale } = useQuery({
    queryKey: ['analytics', 'overview', days],
    queryFn: () => analyticsApi.overview(days),
    ...keepPrevious,
  });

  const { data: trendData } = useQuery({
    queryKey: ['analytics', 'trend', days],
    queryFn: () => analyticsApi.trend(days),
    ...keepPrevious,
  });

  const { data: deliverability } = useQuery({
    queryKey: ['analytics', 'deliverability'],
    queryFn: () => analyticsApi.deliverability(),
  });

  const { data: campaignList } = useQuery({
    queryKey: ['analytics', 'campaign-list'],
    queryFn: () => analyticsApi.campaignList(),
  });

  // ── Campaign deep-dive queries ──────────────────────────────────────────
  const { data: campaignStats } = useQuery({
    queryKey: ['analytics', 'campaign', selectedId],
    queryFn: () => analyticsApi.campaign(selectedId),
    enabled: !!selectedId,
  });

  const { data: campaignTrend } = useQuery({
    queryKey: ['analytics', 'campaign-trend', selectedId, days],
    queryFn: () => analyticsApi.campaignTrend(selectedId, days),
    enabled: !!selectedId && campaignTab === 'stats',
    ...keepPrevious,
  });

  const { data: funnelData } = useQuery({
    queryKey: ['analytics', 'funnel', selectedId],
    queryFn: () => analyticsApi.campaignFunnel(selectedId),
    enabled: !!selectedId && campaignTab === 'funnel',
  });

  const { data: abTestData } = useQuery({
    queryKey: ['analytics', 'ab-test', selectedId],
    queryFn: () => analyticsApi.campaignAbTest(selectedId),
    enabled: !!selectedId && campaignTab === 'abtest',
  });

  const queryClient = useQueryClient();

  // Settling a test rewrites the step's live copy, so refetch the report and
  // the campaign that owns it rather than patching the cache by hand.
  const promoteVariant = useMutation({
    mutationFn: ({ stepId, variant }: { stepId: string; variant: 'a' | 'b' }) =>
      campaignsApi.promoteAbVariant(selectedId, stepId, variant),
    onSuccess: (_data, { variant }) => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'ab-test', selectedId] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', selectedId] });
      toast.success(`Variant ${variant.toUpperCase()} is now the only version sent`);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not promote that variant'),
  });

  const { data: campaignContacts } = useQuery({
    queryKey: ['analytics', 'campaign-contacts', selectedId],
    queryFn: () => analyticsApi.campaignContacts(selectedId),
    enabled: !!selectedId && campaignTab === 'contacts',
  });

  const { data: heatmapData } = useQuery({
    queryKey: ['analytics', 'heatmap', selectedId],
    queryFn: () => analyticsApi.campaignHeatmap(selectedId),
    enabled: !!selectedId && campaignTab === 'heatmap',
  });

  // ── Derived data ────────────────────────────────────────────────────────
  const formattedTrend = useMemo(() => {
    if (!Array.isArray(trendData) || trendData.length === 0) return [];
    return trendData.map((d: TrendDataPoint) => ({
      ...d,
      label: formatDayMonth(new Date(d.date + 'T00:00:00')),
    }));
  }, [trendData]);

  const formattedCampaignTrend = useMemo(() => {
    if (!Array.isArray(campaignTrend) || campaignTrend.length === 0) return [];
    return campaignTrend.map((d: TrendDataPoint) => ({
      ...d,
      label: formatDayMonth(new Date(d.date + 'T00:00:00')),
    }));
  }, [campaignTrend]);

  const trendSpark = (k: 'sent' | 'opened' | 'clicked' | 'replied') =>
    formattedTrend.map((d: any) => Number(d[k] || 0));

  /* Each contact counted once, at the furthest step they reached, so the
     slices add up to everyone emailed and "Opened" here never disagrees
     with the open rate above by counting clickers and repliers twice. */
  const pieData = useMemo(() => {
    if (!overview) return [];
    const base = safeNum(overview.contacts_sent ?? overview.total_sent);
    const replied = safeNum(overview.total_replied);
    const clicked = Math.max(0, safeNum(overview.total_clicked) - replied);
    const opened = Math.max(0, safeNum(overview.total_opened) - clicked - replied);
    const none = Math.max(0, base - replied - clicked - opened);
    return [
      { name: 'Replied', slot: 0, value: replied },
      { name: 'Clicked, no reply', slot: 1, value: clicked },
      { name: 'Opened only', slot: 2, value: opened },
      { name: 'No engagement', slot: 3, value: none },
    ].filter((d) => d.value > 0);
  }, [overview]);


  const filteredCampaigns = useMemo(() => {
    const list = campaignList || [];
    if (!campaignSearch) return list;
    const q = campaignSearch.toLowerCase();
    return list.filter((c) => c.name.toLowerCase().includes(q));
  }, [campaignList, campaignSearch]);

  const selectedCampaign = useMemo(
    () => (campaignList || []).find((c) => c.id === selectedId),
    [campaignList, selectedId]
  );

  const selectCampaign = useCallback((id: string) => {
    setSelectedId(id);
    setCampaignTab('stats');
    setMode('campaign');
  }, []);

  if (overviewLoading) {
    return (
      <div className="animate-fade-in space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-2">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-3.5 w-72" />
          </div>
          <Skeleton className="h-8 w-40" />
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="surface p-4 space-y-3">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-7 w-24" />
              <Skeleton className="h-1.5 w-full rounded-full" />
            </div>
          ))}
        </div>
        <div className="card p-4">
          <Skeleton className="h-4 w-40 mb-4" />
          <Skeleton className="h-[260px] w-full rounded-lg" />
        </div>
      </div>
    );
  }

  const dateRangeOptions = [
    { value: '7d' as const, label: '7 days' },
    { value: '30d' as const, label: '30 days' },
    { value: '90d' as const, label: '90 days' },
  ];

  return (
    /* The range selector changes three queries at once, and until this
       landed all three blanked: switching 7d to 30d cleared the tiles and
       every chart, then redrew them. The numbers now stay put and the bar
       says they are still the old range's. */
    <Refreshing active={stale} className="animate-fade-in space-y-4">
      {/* Header */}
      <PageHeader
        decorate
        icon={BarChart3}
        title="Analytics"
        description="How your campaigns are landing: sends, opens, replies and deliverability."
        actions={
          <>
            <Segmented label="Period" options={dateRangeOptions} value={dateRange} onChange={setDateRange} />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => downloadCsv(`/analytics/export/overview?days=${days}`, `overview-${dateRange}.csv`)}
            >
              Export
            </Button>
          </>
        }
      />

      {/* Mode switcher */}
      <div className="flex flex-wrap max-w-full items-center gap-2 p-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-xl w-fit">
        <button
          onClick={() => setMode('overview')}
          aria-pressed={mode === 'overview'}
          className={cn(
            'inline-flex items-center gap-2 px-4 h-8 rounded-lg text-body font-medium transition-all',
            mode === 'overview'
              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
              : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
          )}
        >
          <BarChart3 className="h-3.5 w-3.5" />
          All campaigns
        </button>
        <button
          onClick={() => setMode('campaign')}
          aria-pressed={mode === 'campaign'}
          className={cn(
            'inline-flex items-center gap-2 px-4 h-8 rounded-lg text-body font-medium transition-all',
            mode === 'campaign'
              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
              : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
          )}
        >
          <Eye className="h-3.5 w-3.5" />
          One campaign
          {selectedCampaign && (
            <span className="text-micro font-semibold bg-[var(--indigo-subtle)] text-[var(--indigo-text)] px-1.5 py-0.5 rounded-full">
              {selectedCampaign.name.slice(0, 14)}{selectedCampaign.name.length > 14 ? '…' : ''}
            </span>
          )}
        </button>
        {([
          { id: 'compare' as const, label: 'Compare', icon: Columns3 },
          { id: 'senders' as const, label: 'By sender', icon: AtSign },
        ]).map((m) => (
          <button
            key={m.id}
            onClick={() => setMode(m.id)}
            aria-pressed={mode === m.id}
            className={cn(
              'inline-flex items-center gap-2 px-4 h-8 rounded-lg text-body font-medium transition-all',
              mode === m.id
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
            )}
          >
            <m.icon className="h-3.5 w-3.5" />
            {m.label}
          </button>
        ))}
      </div>

      {/* ── COMPARE MODE ─────────────────────────────────────────────────── */}
      {mode === 'compare' && (
        (campaignList?.length ?? 0) < 2
          ? <EmptyDeepDive icon={Columns3} title="Two campaigns are needed to compare" description="Once a second campaign has sent, the two line up here side by side." />
          : <CampaignCompare campaigns={campaignList!} />
      )}

      {/* ── BY SENDER MODE ───────────────────────────────────────────────── */}
      {mode === 'senders' && <SenderResults />}

      {/* ── OVERVIEW MODE ────────────────────────────────────────────────── */}
      {mode === 'overview' && (
        <>
          {/* The four figures, as one ledger. A hero card repeating the
              first of them sat above this row; the chart below carries the
              trend it was decorating. */}
          {overviewFailed && !overview && (
            <InlineError error={overviewError} onRetry={() => refetchOverview()} />
          )}
          {overview && (
            <div className="fact-strip grid-cols-2 sm:grid-cols-4">
              <StatCard inStrip label="Emails sent" value={fmtNum(overview.total_sent)} icon={Send} accent="indigo"
                delta={overview.sent_change ?? undefined} sparkline={trendSpark('sent')} hint={`${fmtNum(overview.total_sent)} total`} />
              <StatCard inStrip label="Open rate" value={fmtPct(overview.avg_open_rate)} icon={Mail} accent="violet"
                delta={overview.open_rate_change ?? undefined} sparkline={trendSpark('opened')} hint={`${fmtNum(overview.total_opened)} of ${fmtNum(overview.contacts_sent ?? overview.total_sent)} contacts opened`} />
              <StatCard inStrip label="Click rate" value={fmtPct(overview.avg_click_rate)} icon={MousePointerClick} accent="cyan"
                delta={overview.click_rate_change ?? undefined} sparkline={trendSpark('clicked')} hint={`${fmtNum(overview.total_clicked)} of ${fmtNum(overview.contacts_sent ?? overview.total_sent)} contacts clicked`} />
              <StatCard inStrip label="Reply rate" value={fmtPct(overview.avg_reply_rate)} icon={MessageSquare} accent="emerald"
                delta={overview.reply_rate_change ?? undefined} sparkline={trendSpark('replied')} hint={`${fmtNum(overview.total_replied)} of ${fmtNum(overview.contacts_sent ?? overview.total_sent)} contacts replied`} />
            </div>
          )}

          {/* Trend + Donut */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <div className="lg:col-span-2 p-5 panel min-w-0">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-strong font-semibold text-[var(--text-primary)]">Performance over time</h2>
                  <p className="text-caption text-[var(--text-secondary)] mt-0.5">All metrics over the last {days} days</p>
                </div>
                <div className="flex items-center gap-3">
                  {Object.entries(CHART_COLORS).slice(0, 4).map(([key, color]) => (
                    <span key={key} className="flex items-center gap-1 text-micro text-[var(--text-tertiary)]">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: color }} />
                      {key.charAt(0).toUpperCase() + key.slice(1)}
                    </span>
                  ))}
                </div>
              </div>
              <div
                className="h-64"
                role={formattedTrend.length > 0 ? 'img' : undefined}
                aria-label={formattedTrend.length > 0
                  ? chartLabel(`Performance over the last ${days} days, totals`, (['sent', 'opened', 'clicked', 'replied'] as const).map((key) => ({
                    name: key.charAt(0).toUpperCase() + key.slice(1),
                    value: formattedTrend.reduce((sum, row) => sum + safeNum((row as any)[key]), 0),
                  })))
                  : undefined}
              >
                {formattedTrend.length > 0 ? (
                  <ErrorBoundary fallback={<div className="flex items-center justify-center h-full text-strong text-[var(--text-tertiary)]">Chart unavailable</div>}>
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={formattedTrend}>
                        <defs>
                          {(['sent', 'opened', 'clicked', 'replied'] as const).map((key) => (
                            <linearGradient key={key} id={`trend-${key}`} x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor={CHART_COLORS[key]} stopOpacity={key === 'sent' ? 0.16 : 0.08} />
                              <stop offset="100%" stopColor={CHART_COLORS[key]} stopOpacity={0} />
                            </linearGradient>
                          ))}
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
                        <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: 'var(--text-tertiary)', fontSize: 10 }} dy={6} interval={days <= 7 ? 0 : days <= 30 ? 4 : 13} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fill: 'var(--text-tertiary)', fontSize: 10 }} dx={-4} />
                        <Tooltip contentStyle={tooltipStyle} cursor={{ stroke: 'var(--border-default)', strokeDasharray: '4 4' }} />
                        {(['sent', 'opened', 'clicked', 'replied'] as const).map((key) => (
                          <Area key={key} type="monotone" dataKey={key} stroke={CHART_COLORS[key]} strokeWidth={2} fill={`url(#trend-${key})`} dot={false} isAnimationActive={!reducedMotion} activeDot={{ r: 4, fill: CHART_COLORS[key], stroke: 'var(--bg-surface)', strokeWidth: 2 }} name={key.charAt(0).toUpperCase() + key.slice(1)} />
                        ))}
                      </AreaChart>
                    </ResponsiveContainer>
                  </ErrorBoundary>
                ) : (
                  <div className="flex items-center justify-center h-full text-strong text-[var(--text-tertiary)]">No activity data yet</div>
                )}
              </div>
            </div>

            <div className="p-5 panel">
              <h2 className="text-strong font-semibold text-[var(--text-primary)] mb-1">Engagement funnel</h2>
              <p className="text-caption text-[var(--text-secondary)] mb-3">Of all contacts emailed, how many reached each step, and how many dropped off between steps</p>
              {pieData.length > 0 ? (
                (() => {
                  // pieData counts each person once at the furthest step; a
                  // funnel counts everyone who got at least that far.
                  const at = (slot: number) => pieData.find((d) => d.slot === slot)?.value ?? 0;
                  const total = pieData.reduce((sum, d) => sum + d.value, 0);
                  const steps = [
                    { name: 'Emailed', value: total, color: CHART_COLORS.sent },
                    { name: 'Opened', value: at(0) + at(1) + at(2), color: CHART_COLORS.opened },
                    { name: 'Clicked', value: at(0) + at(1), color: CHART_COLORS.clicked },
                    { name: 'Replied', value: at(0), color: CHART_COLORS.replied },
                  ];
                  return (
                    <ol className="space-y-1" aria-label="Engagement funnel" data-engagement-funnel>
                      {steps.map((st, k) => {
                        const share = total > 0 ? (st.value / total) * 100 : 0;
                        const prev = k > 0 ? steps[k - 1].value : null;
                        const drop = prev && prev > 0 ? Math.round(((prev - st.value) / prev) * 100) : null;
                        return (
                          <li key={st.name}>
                            {drop !== null && drop > 0 && (
                              <p className="py-0.5 pl-1 text-micro tabular-nums text-[var(--text-tertiary)]">↓ {drop}% dropped</p>
                            )}
                            <div className="flex items-baseline justify-between text-caption">
                              <span className="font-medium text-[var(--text-secondary)]">{st.name}</span>
                              <span className="tabular-nums">
                                <span className="font-semibold text-[var(--text-primary)]">{fmtNum(st.value)}</span>
                                <span className="ml-1 text-[var(--text-tertiary)]">{share.toFixed(share < 10 ? 1 : 0)}%</span>
                              </span>
                            </div>
                            <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                              <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.max(share, 1.5)}%`, backgroundColor: st.color }} />
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  );
                })()
              ) : (
                <div className="flex items-center justify-center h-40 text-body text-[var(--text-tertiary)]">No data yet</div>
              )}
            </div>
          </div>

          {/* Campaign Leaderboard */}
          {(campaignList?.length ?? 0) > 0 && (
            <div className="panel overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
                <div>
                  <h2 className="text-strong font-semibold text-[var(--text-primary)]">Campaign leaderboard</h2>
                  {/* The leaderboard is all time, whatever the period above says. */}
                  <p className="text-caption text-[var(--text-secondary)] mt-0.5">All time · click any row to deep-dive into that campaign</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-caption text-[var(--text-tertiary)] bg-[var(--bg-elevated)] px-2 py-0.5 rounded-full">
                    {campaignList!.length} campaigns
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => leaderboardCsv(campaignList!)}>
                    Export
                  </Button>
                </div>
              </div>
              <CampaignLeaderboard campaigns={campaignList!} onSelect={selectCampaign} />
            </div>
          )}

          {/* Deliverability */}
          <div className="panel overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div>
                <h2 className="text-strong font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  Deliverability health
                </h2>
                <p className="text-caption text-[var(--text-secondary)] mt-0.5">How sendable your contacts are, and who can no longer be emailed.</p>
              </div>
            </div>
            <div className="p-5">
              <DeliverabilitySection deliverability={deliverability} overview={overview} />
            </div>
          </div>
        </>
      )}

      {/* ── CAMPAIGN DEEP DIVE MODE ───────────────────────────────────────── */}
      {mode === 'campaign' && (
        <>
          {/* Campaign selector */}
          <div className="panel overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center gap-3">
              <Search className="h-4 w-4 text-[var(--text-tertiary)] flex-shrink-0" />
              <input
                value={campaignSearch}
                onChange={(e) => setCampaignSearch(e.target.value)}
                placeholder="Search campaigns…"
                aria-label="Search campaigns"
                className="flex-1 rounded bg-transparent text-strong text-[var(--text-primary)] outline-none focus-visible:shadow-[var(--ring-focus)] placeholder:text-[var(--text-tertiary)]"
              />
              <span className="text-caption text-[var(--text-tertiary)] flex-shrink-0">
                {filteredCampaigns.length} campaign{filteredCampaigns.length !== 1 ? 's' : ''}
              </span>
            </div>
            <div className="max-h-48 overflow-y-auto">
              {filteredCampaigns.length === 0 ? (
                <p className="py-6 text-center text-body text-[var(--text-tertiary)]">No campaigns found</p>
              ) : (
                filteredCampaigns.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => selectCampaign(c.id)}
                    className={cn(
                      'w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-[var(--bg-hover)] transition-colors border-b border-[var(--border-subtle)] last:border-0',
                      selectedId === c.id && 'bg-[var(--indigo-subtle)]'
                    )}
                  >
                    <span className={cn(
                      'w-1.5 h-1.5 rounded-full flex-shrink-0',
                      c.status === 'running' ? 'bg-emerald-500' :
                      c.status === 'paused' ? 'bg-amber-500' : 'bg-[var(--text-tertiary)]'
                    )} />
                    <span className={cn('flex-1 text-body font-medium truncate', selectedId === c.id ? 'text-[var(--indigo-text)]' : 'text-[var(--text-primary)]')}>
                      {c.name}
                    </span>
                    <div className="flex items-center gap-4 flex-shrink-0 text-caption text-[var(--text-tertiary)]">
                      <span>{fmtNum(c.sent)} sent</span>
                      <span className={c.open_rate >= 30 ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : ''}>{fmtPct(c.open_rate)} open</span>
                      <span className={c.reply_rate >= 5 ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : ''}>{fmtPct(c.reply_rate)} reply</span>
                    </div>
                    {selectedId === c.id && <span className="text-[var(--indigo-text)] text-caption font-semibold">Selected</span>}
                  </button>
                ))
              )}
            </div>
          </div>

          {!selectedId ? (
            <EmptyDeepDive
              icon={Target}
              title="Select a campaign above"
              description="Choose any campaign to unlock detailed stats, funnel analysis, A/B testing results, contact-level insights, and engagement heatmaps."
            />
          ) : (
            <>
              {/* Campaign header */}
              {selectedCampaign && (
                <div className="flex items-center justify-between px-5 py-4 panel">
                  <div className="flex items-center gap-3">
                    <div className="flex items-center justify-center h-10 w-10 rounded-xl bg-[var(--indigo-subtle)] border border-[rgba(47,63,156,0.18)]">
                      <Target className="h-5 w-5 text-[var(--indigo-text)]" strokeWidth={1.5} />
                    </div>
                    <div>
                      <h2 className="text-heading font-bold text-[var(--text-primary)]">{selectedCampaign.name}</h2>
                      <div className="flex items-center gap-2 mt-0.5">
                        <Badge variant={selectedCampaign.status === 'running' ? 'success' : selectedCampaign.status === 'paused' ? 'warning' : 'default'}>
                          {campaignStatusLabel(selectedCampaign.status)}
                        </Badge>
                        <span className="text-caption text-[var(--text-tertiary)]">{fmtNum(selectedCampaign.sent)} total emails sent</span>
                        <span className="sep-dot text-[var(--text-tertiary)]" />
                        <span className="text-caption text-[var(--text-tertiary)]">Created {formatDateTime(new Date(selectedCampaign.created_at))}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => downloadCsv(`/analytics/export/campaigns/${selectedId}`, `campaign-${selectedId}.csv`)}
                    >
                      Export
                    </Button>
                  </div>
                </div>
              )}

              {/* Inner tabs */}
              <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] pb-0">
                {[
                  { id: 'stats', label: 'Stats', icon: BarChart3 },
                  { id: 'funnel', label: 'Funnel', icon: Layers },
                  { id: 'abtest', label: 'A/B Tests', icon: FlaskConical },
                  { id: 'contacts', label: 'Contacts', icon: Users },
                  { id: 'heatmap', label: 'Heatmap', icon: Thermometer },
                ].map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    onClick={() => setCampaignTab(id as CampaignTab)}
                    aria-pressed={campaignTab === id}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3 py-2.5 text-body font-medium border-b-2 transition-all -mb-px',
                      campaignTab === id
                        ? 'border-[var(--indigo)] text-[var(--indigo-text)]'
                        : 'border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {label}
                  </button>
                ))}
              </div>

              {/* ── Stats tab ── */}
              {campaignTab === 'stats' && campaignStats && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {[
                      { label: 'Sent', value: campaignStats.sent, sub: campaignStats.contacts_reached != null ? `to ${fmtNum(campaignStats.contacts_reached)} contacts` : undefined, color: '#2F48B8', icon: Send },
                      { label: 'Open rate', value: fmtPct(campaignStats.open_rate), sub: fmtNum(campaignStats.opened) + ' opens', color: '#4F6B5C', icon: Mail },
                      { label: 'Click rate', value: fmtPct(campaignStats.click_rate), sub: fmtNum(campaignStats.clicked) + ' clicks', color: '#7A6A3F', icon: MousePointerClick },
                      { label: 'Reply rate', value: fmtPct(campaignStats.reply_rate), sub: fmtNum(campaignStats.replied) + ' replies', color: '#6B3F62', icon: MessageSquare },
                      { label: 'Bounce rate', value: fmtPct(campaignStats.bounce_rate), sub: fmtNum(campaignStats.bounced) + ' bounced', color: '#9A5748', icon: AlertTriangle },
                    ].map(({ label, value, sub, color, icon: Icon }) => (
                      <div key={label} className="p-4 panel hover:border-[var(--border-default)] transition-all">
                        <div className="flex items-center justify-center h-7 w-7 rounded-lg mb-3" style={{ backgroundColor: `${color}18` }}>
                          <Icon className="h-3.5 w-3.5" style={{ color }} strokeWidth={1.75} />
                        </div>
                        <p className="text-title font-bold text-[var(--text-primary)] tabular-nums leading-tight">
                          {typeof value === 'number' ? fmtNum(value) : value}
                        </p>
                        <p className="text-caption text-[var(--text-tertiary)] mt-0.5">{label}</p>
                        {sub && <p className="text-micro text-[var(--text-tertiary)]">{sub}</p>}
                      </div>
                    ))}
                  </div>

                  <div className="p-5 panel">
                    <h3 className="text-strong font-semibold text-[var(--text-primary)] mb-4">Daily Activity — Last {days} days</h3>
                    <div
                      className="h-56"
                      role={formattedCampaignTrend.length > 0 ? 'img' : undefined}
                      aria-label={formattedCampaignTrend.length > 0
                        ? chartLabel(`Daily activity over the last ${days} days, totals`, (['sent', 'opened', 'clicked', 'replied'] as const).map((key) => ({
                          name: key.charAt(0).toUpperCase() + key.slice(1),
                          value: formattedCampaignTrend.reduce((sum, row) => sum + safeNum((row as any)[key]), 0),
                        })))
                        : undefined}
                    >
                      {formattedCampaignTrend.length > 0 ? (
                        <ErrorBoundary fallback={<div className="flex items-center justify-center h-full text-strong text-[var(--text-tertiary)]">Chart unavailable</div>}>
                          <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={formattedCampaignTrend}>
                              <defs>
                                {(['sent', 'opened', 'clicked', 'replied'] as const).map((key) => (
                                  <linearGradient key={key} id={`grad-${key}`} x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor={CHART_COLORS[key]} stopOpacity={0.15} />
                                    <stop offset="95%" stopColor={CHART_COLORS[key]} stopOpacity={0} />
                                  </linearGradient>
                                ))}
                              </defs>
                              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
                              <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: 'var(--text-tertiary)', fontSize: 10 }} dy={6} interval={days <= 7 ? 0 : 4} />
                              <YAxis axisLine={false} tickLine={false} tick={{ fill: 'var(--text-tertiary)', fontSize: 10 }} dx={-4} />
                              <Tooltip contentStyle={tooltipStyle} cursor={{ stroke: 'var(--border-default)', strokeDasharray: '4 4' }} />
                              {(['sent', 'opened', 'clicked', 'replied'] as const).map((key) => (
                                <Area key={key} type="monotone" dataKey={key} stroke={CHART_COLORS[key]} strokeWidth={2} fill={`url(#grad-${key})`} dot={false} isAnimationActive={!reducedMotion} name={key.charAt(0).toUpperCase() + key.slice(1)} activeDot={{ r: 4, fill: CHART_COLORS[key], stroke: 'var(--bg-surface)', strokeWidth: 2 }} />
                              ))}
                            </AreaChart>
                          </ResponsiveContainer>
                        </ErrorBoundary>
                      ) : (
                        <div className="flex items-center justify-center h-full text-strong text-[var(--text-tertiary)]">No activity data for this campaign yet</div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* ── Funnel tab ── */}
              {campaignTab === 'funnel' && (
                <div className="space-y-4">
                  {campaignStats && (
                    <div className="p-6 panel">
                      <h3 className="text-strong font-semibold text-[var(--text-primary)] mb-1">Engagement funnel</h3>
                      <p className="text-caption text-[var(--text-secondary)] mb-5">Contact journey from send to reply across all steps</p>
                      <FunnelViz
                        sent={campaignStats.contacts_reached ?? campaignStats.sent}
                        opened={campaignStats.opened}
                        clicked={campaignStats.clicked}
                        replied={campaignStats.replied}
                        bounced={campaignStats.bounced}
                      />
                    </div>
                  )}

                  {/* The decision, before the detail: a step's reply rate
                      rises through a sequence purely because the pool
                      shrinks, so the table below flatters whatever is last. */}
                  {selectedId && <SequenceStepsPanel campaignId={selectedId} />}

                  {funnelData && funnelData.length > 0 && (
                    <div className="p-5 panel">
                      <div className="mb-4 flex items-center justify-between gap-2">
                        <h3 className="text-strong font-semibold text-[var(--text-primary)]">Step-by-step breakdown</h3>
                        <Button variant="secondary" size="sm" onClick={() => stepsCsv(selectedCampaign?.name || 'campaign', funnelData)}>
                          Export
                        </Button>
                      </div>
                      <div className="relative overflow-x-auto">
                        <table className="w-full text-strong">
                          <thead>
                            <tr className="border-b border-[var(--border-subtle)]">
                              {['Step', 'Subject', 'Delay', 'Sent', 'Opened', 'Open %', 'Clicked', 'Click %', 'Replied', 'Reply %', 'Bounced'].map((h) => (
                                <th key={h} className={cn(
                                  'py-2 text-micro text-[var(--text-tertiary)] font-medium',
                                  h === 'Subject' ? 'text-left px-3' : 'text-right px-2'
                                )}>{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {funnelData.map((step: FunnelStep) => (
                              <tr key={step.step_id} className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] transition-colors">
                                <td className="py-2.5 px-2 text-right text-body font-bold text-[var(--text-primary)]">
                                  {step.step_number}
                                </td>
                                <td className="py-2.5 px-3 max-w-[200px]">
                                  <p className="text-body text-[var(--text-primary)] truncate">{step.subject}</p>
                                </td>
                                <td className="py-2.5 px-2 text-right text-caption text-[var(--text-tertiary)]">
                                  {step.delay_days > 0 ? `+${step.delay_days}d` : '—'}
                                </td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-body text-[var(--text-secondary)]">{fmtNum(step.sent)}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-body text-[var(--text-secondary)]">{fmtNum(step.opened)}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-body font-semibold" style={{ color: CHART_COLORS.opened }}>{fmtPct(step.open_rate)}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-body text-[var(--text-secondary)]">{fmtNum(step.clicked)}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-body font-semibold" style={{ color: CHART_COLORS.clicked }}>{fmtPct(step.click_rate)}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-body text-[var(--text-secondary)]">{fmtNum(step.replied)}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-body font-semibold" style={{ color: CHART_COLORS.replied }}>{fmtPct(step.reply_rate)}</td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-body" style={{ color: step.bounced > 0 ? CHART_COLORS.bounced : 'var(--text-tertiary)' }}>{fmtNum(step.bounced)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {!funnelData && (
                    <div className="flex items-center justify-center py-10"><Spinner size="md" /></div>
                  )}
                </div>
              )}

              {/* ── A/B Tests tab ── */}
              {campaignTab === 'abtest' && (
                <>
                  {!abTestData ? (
                    <div className="flex items-center justify-center py-10"><Spinner size="md" /></div>
                  ) : !abTestData.has_ab_test || abTestData.steps.length === 0 ? (
                    <EmptyDeepDive
                      icon={FlaskConical}
                      title="No A/B tests configured"
                      description="Set up A/B subject line or body variants on campaign steps to compare performance here."
                    />
                  ) : (
                    <div className="space-y-6">
                      {abTestData.steps.map((step: AbTestStep) => (
                        <div key={step.step_id} className="panel overflow-hidden">
                          <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center gap-3">
                            <span className="flex items-center justify-center h-6 w-6 rounded-full bg-[var(--indigo-subtle)] text-caption font-bold text-[var(--indigo-text)]">
                              {step.step_number}
                            </span>
                            <h3 className="text-strong font-semibold text-[var(--text-primary)]">Step {step.step_number} — A/B Test</h3>
                            {step.winner ? (
                              <span className="ml-auto text-caption font-medium px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                                Variant {step.winner.toUpperCase()} wins
                              </span>
                            ) : !step.has_enough_data ? (
                              <span className="ml-auto text-caption text-amber-700 dark:text-amber-400 bg-amber-500/10 px-2.5 py-1 rounded-full">
                                Needs {step.min_sample}+ sends per variant before this can be called
                              </span>
                            ) : (
                              <span className="ml-auto text-caption text-[var(--text-tertiary)] bg-[var(--bg-elevated)] px-2.5 py-1 rounded-full">
                                {step.leading
                                  ? `Variant ${step.leading.toUpperCase()} ahead — still within chance`
                                  : 'Dead level'}
                              </span>
                            )}
                          </div>
                          {/*
                            * Sends at this step that were never in the test.
                            *
                            * Said out loud because the alternative is a panel
                            * whose totals do not add up to the campaign's -
                            * an unexplained discrepancy costs more trust than
                            * the number it saves. These were counted as
                            * variant A until recently, which quietly inflated
                            * one arm with a group that was never randomised.
                            */}
                          {step.untracked_sent > 0 && (
                            <p className="px-5 pt-3 text-caption leading-snug text-[var(--text-tertiary)]" data-untracked-sends>
                              {step.untracked_sent.toLocaleString()} send{step.untracked_sent === 1 ? '' : 's'} at this
                              step went out before the test started and are not counted in either variant.
                            </p>
                          )}
                          <div className="p-5 grid grid-cols-2 gap-4">
                            <VariantCard
                              variant="a"
                              label="Variant A"
                              subject={step.subject_a}
                              stats={step.variant_a}
                              isWinner={step.winner === 'a'}
                            />
                            <VariantCard
                              variant="b"
                              label="Variant B"
                              subject={step.subject_b}
                              stats={step.variant_b}
                              isWinner={step.winner === 'b'}
                            />
                          </div>
                          {step.winner ? (
                            <div className="px-5 pb-4">
                              <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-emerald-500/8 border border-emerald-500/20 text-body text-emerald-600 dark:text-emerald-400">
                                <Trophy className="h-4 w-4 flex-shrink-0" />
                                <span className="flex-1 min-w-[240px]">
                                  Variant {step.winner.toUpperCase()} is ahead by{' '}
                                  <strong>{Math.abs(step.variant_a.open_rate - step.variant_b.open_rate).toFixed(1)}pp</strong> on open rate
                                  {step.p_value !== null && (
                                    <> — a gap this large would turn up by chance in fewer than{' '}
                                      <strong>{step.p_value < 0.001 ? '1 in 1,000' : `1 in ${Math.round(1 / step.p_value)}`}</strong>{' '}
                                      tests of two identical subject lines.</>
                                  )}
                                </span>
                                {/* The whole point of running the test. Until now it
                                    reported a winner and kept sending both. */}
                                <Button
                                  size="sm"
                                  onClick={() => promoteVariant.mutate({ stepId: step.step_id, variant: step.winner! })}
                                  disabled={promoteVariant.isPending}
                                >
                                  Send only {step.winner.toUpperCase()} from now on
                                </Button>
                              </div>
                            </div>
                          ) : step.leading && step.has_enough_data ? (
                            <div className="px-5 pb-4">
                              <p className="text-caption text-[var(--text-tertiary)] leading-relaxed">
                                Variant {step.leading.toUpperCase()} is ahead by{' '}
                                {Math.abs(step.variant_a.open_rate - step.variant_b.open_rate).toFixed(1)}pp, but at these
                                volumes a gap that size turns up by chance often enough
                                {step.p_value !== null && ` (p = ${step.p_value.toFixed(2)})`} that it isn’t worth
                                acting on yet. Leave it running.
                              </p>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* ── Contacts tab ── */}
              {campaignTab === 'contacts' && (
                <>
                  {!campaignContacts ? (
                    <div className="flex items-center justify-center py-10"><Spinner size="md" /></div>
                  ) : campaignContacts.contacts.length === 0 ? (
                    <EmptyDeepDive icon={Users} title="No contacts in this campaign" description="Add contacts to this campaign to see their individual performance here." />
                  ) : (
                    <div className="panel overflow-hidden">
                      <div className="px-5 py-3.5 border-b border-[var(--border-subtle)]">
                        <h3 className="text-strong font-semibold text-[var(--text-primary)]">Contact performance</h3>
                        <p className="text-caption text-[var(--text-secondary)] mt-0.5">
                          Engagement scores, activity counts and deliverability for each contact
                        </p>
                      </div>
                      <div className="p-4">
                        <ContactsTab contacts={campaignContacts.contacts} />
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* ── Heatmap tab ── */}
              {campaignTab === 'heatmap' && (
                <>
                  {!heatmapData ? (
                    <div className="flex items-center justify-center py-10"><Spinner size="md" /></div>
                  ) : heatmapData.max_value === 0 ? (
                    <EmptyDeepDive
                      icon={Thermometer}
                      title="No engagement data yet"
                      description="Once contacts open, click, or reply, this heatmap will show you which hours and days drive the most engagement."
                    />
                  ) : (
                    <div className="p-5 panel">
                      <div className="mb-4">
                        <h3 className="text-strong font-semibold text-[var(--text-primary)]">When people engage</h3>
                        <p className="text-caption text-[var(--text-secondary)] mt-0.5">
                          Combined opens, clicks and replies by day of week and hour of day (UTC)
                        </p>
                      </div>
                      <HeatmapGrid grid={heatmapData.grid} maxValue={heatmapData.max_value} />
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </Refreshing>
  );
}
