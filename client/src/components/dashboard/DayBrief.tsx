import type { ReactNode } from 'react';
import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CalendarCheck, MessageSquareReply, Plus, Inbox, Send, ShieldAlert, type LucideIcon } from 'lucide-react';

import { formatLongWeekdayDate, formatTime, type RateReadout } from '@lemlist/shared';
import { analyticsApi, type TrendDataPoint } from '../../api/analytics.api';
import { cn } from '../../lib/utils';

/* ═══════════════════════════════════════════════════════════════════════
   The top of Home: the day, said in a sentence.

   The first screen of the day read like every other dashboard: a
   greeting, then four identical tiles with an icon each. This says the
   same things the way a colleague would - "42 emails have gone out today
   and 3 people have written back" - with each figure a link to where you
   would act on it, and then sets the same figures out once, as a ledger,
   for anyone who wants the columns.
   ═══════════════════════════════════════════════════════════════════════ */

function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

/** A figure in the brief: the number, and the way to what it counts. */
function Fig({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="font-semibold tabular text-[var(--indigo-text)] underline decoration-[rgba(90,107,212,0.35)] decoration-2 underline-offset-[4px] transition-colors hover:decoration-[var(--indigo)]"
    >
      {children}
    </Link>
  );
}

const n = (v: number) => v.toLocaleString();

function Change({ now, before, invert }: { now: number; before: number; invert?: boolean }) {
  if (before === 0 && now === 0) return <span>same as yesterday</span>;
  if (before === 0) return <span>none yesterday</span>;
  const diff = now - before;
  if (diff === 0) return <span>same as yesterday</span>;
  const good = invert ? diff < 0 : diff > 0;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn(
        'inline-flex items-center h-5 px-1.5 rounded-full text-micro font-semibold tabular ring-1 ring-inset',
        good ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/[0.12] ring-emerald-600/20' : 'text-rose-700 dark:text-rose-300 bg-rose-500/[0.12] ring-rose-600/20',
      )}>
        {diff > 0 ? '+' : '\u2212'}{n(Math.abs(diff))}
      </span>
      vs yesterday
    </span>
  );
}

/** One bento bt of the day's figures: icon, label, the number, and how it compares. */
function KpiTile({ to, icon: Icon, tone, label, value, sub, alert, children }: {
  to: string; icon: LucideIcon; tone: string; label: string; value: string; sub: ReactNode;
  alert?: boolean; children?: ReactNode;
}) {
  return (
    <Link to={to} className="bt bt-link span-3 flex min-h-[148px] flex-col justify-between p-5">
      <span className="flex items-start justify-between gap-3">
        <span className="flex items-center gap-2.5">
          <span className={cn('bt-icon', tone)}><Icon className="h-4 w-4" strokeWidth={2} /></span>
          <span className="bt-label whitespace-nowrap">{label}</span>
        </span>
        {children ?? <ArrowUpRight className="h-4 w-4 text-[var(--text-tertiary)] opacity-0 transition-opacity [.bt-link:hover_&]:opacity-100" />}
      </span>
      <span className="mt-4 block min-w-0">
        <span className={cn('bt-figure block text-hero', alert ? 'text-[var(--error)]' : 'text-[var(--text-primary)]')}>{value}</span>
        <span className="mt-2.5 block truncate text-caption text-[var(--text-tertiary)]">{sub}</span>
      </span>
    </Link>
  );
}

/** Replies per day over the period, as a line you can read at a glance. */
function Spark({ values, small, white, className }: { values: number[]; small?: boolean; white?: boolean; className?: string }) {
  const id = useId();
  const max = Math.max(...values, 0);
  if (values.length < 2 || max === 0) return null;
  const W = 100, H = 36, pad = 3;
  const pts = values.map((v, i) => [
    (i / (values.length - 1)) * W,
    H - pad - (v / max) * (H - pad * 2),
  ]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden className={cn('w-full flex-shrink overflow-visible', className ?? (small ? 'h-7 max-w-[64px] hidden 2xl:block' : 'h-10 max-w-[150px]'))}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={white ? 'white' : 'var(--indigo)'} stopOpacity={white ? 0.35 : 0.18} />
          <stop offset="100%" stopColor={white ? 'white' : 'var(--indigo)'} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${W} ${H} L0 ${H} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={white ? 'white' : 'var(--indigo)'} strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function DayBrief({ name, period, activeCampaigns, contacts, sentInPeriod, reply, trend, everSent, onNew, children }: {
  name: string;
  period: number;
  activeCampaigns: number;
  contacts: number;
  sentInPeriod: number;
  /** The period's reply rate, or the honest "too early" in its place. */
  reply: RateReadout;
  trend: TrendDataPoint[];
  everSent: boolean;
  onNew: () => void;
  /** Whatever has to be said between the brief and the ledger (a stopped job, what changed while away). */
  children?: ReactNode;
}) {
  const { data: t } = useQuery({
    queryKey: ['analytics', 'today'],
    queryFn: analyticsApi.today,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  const highBounce = !!t && t.sent >= 20 && t.bounce_rate > 3;
  const next = t?.next_meeting ?? null;

  return (
    <>
      {/* The hero: the day, said in a sentence, with the next step beside it. */}
      <header className="bt bt-hero span-8 flex flex-col justify-between gap-6 p-6 sm:p-8" data-day-brief>
        <div>
          <p className="text-body font-medium text-[var(--text-tertiary)]">{formatLongWeekdayDate(new Date())}</p>
          <h1 className="mt-2 hero-title font-display font-bold text-[var(--text-primary)]">
            {greeting()}, <span className="font-serif font-medium italic tracking-[-0.01em] text-[var(--indigo-text)] capitalize">{name}</span>
          </h1>
          <p className="mt-4 max-w-[60ch] text-heading leading-[1.6] text-[var(--text-secondary)]" data-brief>
            {!everSent ? (
              <>Nothing has been sent from this workspace yet. The first campaign is the next step, and Relay can draft it with you.</>
            ) : t ? (
              <>
                {t.sent > 0
                  ? <><Fig to="/campaigns">{n(t.sent)} {t.sent === 1 ? 'email' : 'emails'}</Fig> {t.sent === 1 ? 'has' : 'have'} gone out today</>
                  : <>Nothing has gone out yet today</>}
                {t.replied > 0
                  ? <> and <Fig to="/inbox">{n(t.replied)} {t.replied === 1 ? 'person has' : 'people have'} written back</Fig>.</>
                  : t.sent > 0 ? <>, with no replies so far.</> : <>.</>}
                {t.queued > 0 && <> {n(t.queued)} more {t.queued === 1 ? 'is' : 'are'} queued before midnight.</>}
                {next
                  ? <> Your next meeting is <Fig to="/calendar">{next.title}</Fig> at {formatTime(new Date(next.starts_at))}{next.contact_name ? ` with ${next.contact_name}` : ''}.</>
                  : t.meetings > 0 ? <> Today's meetings are done.</> : null}
                {highBounce && (
                  <> <span className="font-medium text-[var(--error)]">{t.bounce_rate}% of today's sends bounced</span>, which is worth a look at <Fig to="/leads">your lists</Fig>.</>
                )}
              </>
            ) : (
              <>Here is where things stand.</>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-primary !h-9 !rounded-full !px-4" onClick={onNew}><Plus className="h-4 w-4" /> New campaign</button>
          <Link to="/inbox" className="btn-secondary !h-9 !rounded-full !px-4"><Inbox className="h-4 w-4" /> Open inbox</Link>
        </div>
      </header>

      {/* The signature tile: the number the whole product is for. */}
      <Link to="/analytics" className="bt bt-brand bt-link span-4 flex min-h-[220px] flex-col justify-between p-6" title={reply.hint} data-reply-tile>
        <span className="flex items-center justify-between">
          <span className="text-caption font-semibold text-white/80">Reply rate</span>
          <span className="rounded-full bg-white/15 px-2.5 py-1 text-micro font-semibold text-white">Last {period} days</span>
        </span>
        <span>
          <span className={cn('bt-figure block', reply.isRate ? 'bt-figure-xl' : 'text-display')}>{reply.label}</span>
          <span className="mt-3 block text-body text-white/80">
            {everSent
              ? <>{activeCampaigns > 0 ? n(activeCampaigns) : 'No'} active {activeCampaigns === 1 ? 'campaign' : 'campaigns'} · {n(contacts)} contacts{!reply.isRate && <> · {n(sentInPeriod)} sent, too early for a reply rate</>}</>
              : 'Your rate shows here once the first campaign sends.'}
          </span>
        </span>
        <Spark white values={trend.map((d) => Number(d.replied) || 0)} className="h-12 w-full" />
      </Link>

      {children && <div className="space-y-3 empty:hidden">{children}</div>}

      {everSent && t && (
        <>
          <KpiTile to="/campaigns" icon={Send} tone="bg-[var(--indigo-subtle)] text-[var(--indigo-text)]" label="Sent today" value={n(t.sent)} sub={<Change now={t.sent} before={t.sent_yesterday} />}>
            <Spark values={trend.map((d) => Number(d.sent) || 0)} className="h-8 w-[72px] min-w-0" />
          </KpiTile>
          <KpiTile to="/inbox" icon={MessageSquareReply} tone="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" label="Replies" value={n(t.replied)} sub={<Change now={t.replied} before={t.replied_yesterday} />}>
            <Spark values={trend.map((d) => Number(d.replied) || 0)} className="h-8 w-[72px] min-w-0" />
          </KpiTile>
          <KpiTile
            to="/leads" icon={ShieldAlert} tone="bg-rose-500/10 text-rose-600 dark:text-rose-400" label="Bounces" value={n(t.bounced)} alert={highBounce}
            sub={highBounce
              ? <span className="font-medium text-[var(--error)]">{t.bounce_rate}% of today's sends</span>
              : <Change now={t.bounced} before={t.bounced_yesterday} invert />}
          />
          <KpiTile
            to="/calendar" icon={CalendarCheck} tone="bg-amber-500/10 text-amber-600 dark:text-amber-400" label="Meetings today" value={n(t.meetings)}
            sub={next ? <>Next at {formatTime(new Date(next.starts_at))}</> : t.meetings ? 'All done for today' : 'Nothing booked'}
          />
        </>
      )}
    </>
  );
}
