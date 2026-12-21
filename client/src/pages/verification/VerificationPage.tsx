import { useState } from 'react';
import { PageHeader } from '../../components/shared/PageHeader';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { verificationApi } from '../../api/verification.api';
import { Spinner } from '../../components/ui/Spinner';
import {
  ShieldCheck, ShieldX, CheckCircle2, XCircle, Loader2,
  Search, Zap, ArrowRight, Sparkles, Globe, Mail, FileCheck2,
  MinusCircle, AlertTriangle,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import toast from 'react-hot-toast';
import type { DcsVerificationResult } from '@lemlist/shared';
import { deepCheckSkipped } from '@lemlist/shared';

/**
 * 'skipped' is not a pass and not a failure: no mail server gave a verdict, so
 * nothing about the mailbox was established. Showing it as a tick was how a
 * blocked port 25 turned into a page full of green.
 */
type Stage = 'idle' | 'pending' | 'pass' | 'fail' | 'skipped';

/** "in 45s" / "in 3m" / "in 2h" — coarse is fine, this is a rough ETA, not a clock. */
function formatRetryEta(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}

function StageCell({ icon: Icon, label, state }: { icon: any; label: string; state: Stage }) {
  return (
    <div className="flex items-center gap-2">
      <span
        className={cn(
          'relative flex h-7 w-7 items-center justify-center rounded-lg border transition-all',
          state === 'idle' && 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-tertiary)]',
          state === 'pending' && 'bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)] border-[color:color-mix(in_srgb,var(--indigo)_40%,transparent)] text-[var(--indigo-text)]',
          state === 'pass' && 'bg-emerald-500/10 border-emerald-500/40 text-emerald-600 dark:text-emerald-400',
          state === 'fail' && 'bg-rose-500/10 border-rose-500/40 text-rose-600 dark:text-rose-400',
          state === 'skipped' && 'bg-[var(--bg-elevated)] border-[var(--border-default)] text-[var(--text-tertiary)]',
        )}
      >
        {state === 'pending' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : state === 'pass' ? (
          <CheckCircle2 className="h-3.5 w-3.5" />
        ) : state === 'fail' ? (
          <XCircle className="h-3.5 w-3.5" />
        ) : state === 'skipped' ? (
          <MinusCircle className="h-3.5 w-3.5" />
        ) : (
          <Icon className="h-3.5 w-3.5" />
        )}
        {state === 'pending' && (
          <span className="absolute inset-0 rounded-lg ring-2 ring-[color:color-mix(in_srgb,var(--indigo)_30%,transparent)] animate-ping" />
        )}
      </span>
      <span
        className={cn(
          'text-caption font-medium',
          state === 'idle' && 'text-[var(--text-tertiary)]',
          state === 'pending' && 'text-[var(--indigo-text)]',
          state === 'pass' && 'text-emerald-600 dark:text-emerald-400',
          state === 'fail' && 'text-rose-600 dark:text-rose-400',
        )}
      >
        {label}
      </span>
    </div>
  );
}

function PipelineConnector({ active }: { active: boolean }) {
  return (
    <div className="flex-1 h-px relative overflow-hidden">
      <div className="absolute inset-0 bg-[var(--border-subtle)]" />
      {active && (
        <div className="absolute inset-y-0 left-0 right-0 bg-[var(--indigo)] animate-pulse" />
      )}
    </div>
  );
}

function HealthGauge({ score, size = 160 }: { score: number; size?: number }) {
  const r = size / 2 - 14;
  const c = 2 * Math.PI * r;
  const offset = c - (score / 100) * c;
  const stroke = score >= 80 ? '#4F6B5C' : score >= 50 ? '#7A6A3F' : '#9A5748';

  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg aria-hidden="true" width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2} cy={size / 2} r={r}
          stroke="var(--border-subtle)" strokeWidth="10" fill="none"
        />
        <circle
          cx={size / 2} cy={size / 2} r={r}
          stroke={stroke} strokeWidth="10" fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 800ms cubic-bezier(.2,.8,.2,1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <div className="text-hero font-semibold tabular tracking-[-0.03em] text-[var(--text-primary)] leading-none">
          {score}
        </div>
        <div className="text-micro font-semibold text-[var(--text-tertiary)] mt-1">
          Avg DCS
        </div>
      </div>
    </div>
  );
}

/**
 * One colour per score band, by the band's lower bound.
 *
 * The server's bands are 90-100, 70-89, 50-69 and 0-49. This used to test
 * the label's first digit for "80" or "9", so 70-89 - mostly good scores -
 * fell in with 50-69 and the bar showed two neighbouring blocks in the same
 * amber, with nothing to tell them apart.
 */
function bandTone(range: string): string {
  const low = parseInt(range, 10);
  if (low >= 90) return 'bg-emerald-600';
  if (low >= 70) return 'bg-emerald-400';
  if (low >= 50) return 'bg-amber-500';
  return 'bg-rose-500';
}

export function VerificationPage() {
  const queryClient = useQueryClient();
  const [emailInput, setEmailInput] = useState('');
  const [lastResult, setLastResult] = useState<DcsVerificationResult | null>(null);
  const [history, setHistory] = useState<DcsVerificationResult[]>([]);

  const { data: stats, isLoading: statsLoading, isError: statsError } = useQuery({
    queryKey: ['verification-stats'],
    queryFn: verificationApi.getStats,
    // The port-25 breaker retests itself automatically every 15 minutes -
    // poll while it's blocked so the warning banner below clears on its own
    // the moment mail servers become reachable again, instead of looking
    // permanent until someone happens to reload the page.
    refetchInterval: (query) => query.state.data?.smtp?.available === false ? 30_000 : false,
  });

  const verifyMut = useMutation({
    mutationFn: (email: string) => verificationApi.verifyEmail(email),
    onSuccess: (result) => {
      if (result.deep_skipped === 'no_credits') toast(deepCheckSkipped(), { icon: 'ℹ️' });
      setLastResult(result);
      setHistory((h) => [result, ...h].slice(0, 6));
      setEmailInput('');
    },
    onError: () => toast.error('Verification failed'),
  });

  const batchMut = useMutation({
    mutationFn: () => verificationApi.batchVerify(),
    onSuccess: (res) => {
      // One call checks at most 100 contacts, so say what was actually
      // checked rather than implying the whole backlog is done.
      const checked = res.verified + res.failed;
      toast.success(`Checked ${checked} contact${checked === 1 ? '' : 's'}: ${res.verified} deliverable`);
      if (res.no_credits) toast(deepCheckSkipped(res.no_credits), { icon: 'ℹ️', duration: 6000 });
      queryClient.invalidateQueries({ queryKey: ['verification-stats'] });
    },
    onError: () => toast.error('Batch verification failed'),
  });

  const isPending = verifyMut.isPending;
  const syntaxState: Stage = isPending ? 'pending' : lastResult ? (lastResult.syntax_ok ? 'pass' : 'fail') : 'idle';
  const dnsState: Stage = isPending ? 'pending' : lastResult ? (lastResult.domain_ok ? 'pass' : 'fail') : 'idle';
  const smtpState: Stage = isPending
    ? 'pending'
    : lastResult
      ? !lastResult.smtp_checked
        ? 'skipped'
        : lastResult.smtp_ok
          ? 'pass'
          : 'fail'
      : 'idle';

  const verifiedPct = stats && stats.total > 0 ? Math.round((stats.verified / stats.total) * 100) : 0;
  const avgScore = Math.round(stats?.avg_score || 0);

  return (
    <>
    <div className="space-y-5">
      {/* The one settings page that opened on a search box with no name. */}
      <PageHeader
        icon={ShieldCheck}
        title="Verification"
        description="Check addresses before you send to them. Every contact gets a score from 0 to 100 for how likely a message is to arrive."
        meta={stats ? <span className="tabular">{stats.verified.toLocaleString()} of {stats.total.toLocaleString()} checked</span> : undefined}
      />
      {/* Said once, plainly: without outbound port 25 the mailbox check cannot
          run, and a score of 60 is the ceiling. Better here than left to be
          inferred from a column of identical numbers. */}
      {stats?.smtp?.available === false && (
        <div className="flex items-start gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="text-strong leading-relaxed text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">
              Mailbox checks are not running on this server.
            </span>{' '}
            {stats.smtp.last_reason} The free check stops at 60 until a mail server can be reached.
            The Verify buttons still check mailboxes through Icypeas (0.1 Icypeas credit each)
            {stats.smtp.via !== 'proxy' && ', and an SMTP proxy would let the free check run too'}.{' '}
            {stats.smtp.retry_after_seconds != null && (
              <span className="text-[var(--text-tertiary)]">
                Rechecking automatically in {formatRetryEta(stats.smtp.retry_after_seconds)} — this banner
                clears itself once a connection gets through.
              </span>
            )}
          </div>
        </div>
      )}

      {/* ── Hero command bar with live pipeline ──────────────────────── */}
      <div className="relative overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-sm)]">
        <div className="absolute inset-0 bg-[var(--indigo-subtle)] opacity-40 pointer-events-none" />
        <div className="relative p-5">
          <div className="flex items-center gap-2 mb-3">
            <Sparkles className="h-3.5 w-3.5 text-[var(--indigo-text)]" />
            <span className="text-micro font-semibold text-[var(--text-tertiary)]">
              Live deliverability pipeline
            </span>
          </div>

          <div className="flex flex-col lg:flex-row gap-4 items-stretch lg:items-center">
            {/* Input */}
            <form
              onSubmit={(e) => { e.preventDefault(); if (emailInput) verifyMut.mutate(emailInput); }}
              className="flex-1 flex gap-2"
            >
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-tertiary)]" />
                <input
                  type="email"
                  placeholder="Type an email address to verify it instantly…"
                  aria-label="Email address to verify"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  className="w-full h-11 pl-10 pr-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-heading text-[var(--text-primary)] focus:border-[var(--indigo)] focus:ring-2 focus:ring-[color:color-mix(in_srgb,var(--indigo)_15%,transparent)] outline-none transition-all"
                />
              </div>
              <button
                type="submit"
                disabled={!emailInput || isPending}
                className="inline-flex items-center gap-1.5 px-4 h-11 rounded-md bg-[var(--indigo)] text-[var(--on-indigo)] text-strong font-medium hover:bg-[var(--indigo-hover)] disabled:opacity-40 transition-all"
              >
                {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
                Verify
              </button>
            </form>

            {/* Pipeline */}
            <div className="flex items-center gap-2 lg:gap-3 lg:pl-4 lg:border-l lg:border-[var(--border-subtle)]">
              <StageCell icon={FileCheck2} label="Syntax" state={syntaxState} />
              <PipelineConnector active={isPending || syntaxState === 'pass'} />
              <StageCell icon={Globe} label="DNS" state={dnsState} />
              <PipelineConnector active={isPending || dnsState === 'pass'} />
              <StageCell icon={Mail} label="SMTP" state={smtpState} />
            </div>
          </div>

          {/* Result row */}
          {lastResult && !isPending && (
            <div className="mt-4 flex items-center gap-3 px-3.5 py-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] animate-fade-in">
              {lastResult.score >= 60 ? (
                <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
              ) : (
                <ShieldX className="h-4 w-4 text-rose-500 flex-shrink-0" />
              )}
              <span className="text-strong font-medium text-[var(--text-primary)] truncate">
                {lastResult.email}
              </span>
              <span className="text-body text-[var(--text-secondary)] truncate">
                {lastResult.fail_reason || (lastResult.score >= 60 ? 'Deliverable' : 'Delivery issue detected')}
              </span>
              <span className={cn(
                'ml-auto inline-flex items-center px-1.5 h-[20px] rounded-md text-caption font-bold tabular flex-shrink-0',
                lastResult.score >= 80 ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : lastResult.score >= 50 ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                  : 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
              )}>
                {lastResult.score}/100
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ── Health overview row ──────────────────────────────────────── */}
      {statsLoading ? (
        <div className="flex justify-center py-8"><Spinner /></div>
      ) : stats ? (
        <div className="grid grid-cols-1 lg:grid-cols-[260px,1fr] gap-4">
          {/* Health gauge */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-col items-center justify-center">
            <HealthGauge score={avgScore} />
            <div className="mt-3 text-center">
              <div className="text-strong font-medium text-[var(--text-primary)]">
                {verifiedPct}% verified
              </div>
              <div className="text-caption text-[var(--text-tertiary)]">
                {stats.verified.toLocaleString()} of {stats.total.toLocaleString()} contacts
              </div>
            </div>
          </div>

          {/* Distribution + actions */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-strong font-semibold text-[var(--text-primary)]">DCS distribution</h2>
                <p className="text-caption text-[var(--text-tertiary)]">How your contacts score across the deliverability spectrum.</p>
              </div>
              <button
                disabled={batchMut.isPending || stats.unverified === 0}
                onClick={() => batchMut.mutate()}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 transition-all flex-shrink-0"
              >
                {batchMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                {batchMut.isPending ? 'Running…' : stats.unverified > 100 ? `Verify next 100 of ${stats.unverified.toLocaleString()}` : `Verify ${stats.unverified} pending`}
              </button>
            </div>

            {/* Stacked horizontal distribution bar */}
            {stats.score_distribution && stats.score_distribution.length > 0 && (
              <>
                <div className="flex h-7 w-full rounded-md overflow-hidden gap-px bg-[var(--bg-elevated)] mb-3">
                  {stats.score_distribution.map((bucket) => {
                    const pct = stats.total > 0 ? (bucket.count / stats.total) * 100 : 0;
                    if (pct === 0) return null;
                    return (
                      <div
                        key={bucket.range}
                        className={cn(
                          'group relative h-full transition-all hover:opacity-90 cursor-help',
                          bandTone(bucket.range),
                        )}
                        style={{ width: `${pct}%` }}
                        title={`${bucket.range}: ${bucket.count} (${Math.round(pct)}%)`}
                      >
                        {pct >= 8 && (
                          <span className="absolute inset-0 flex items-center justify-center text-micro font-bold text-white/95 tabular">
                            {bucket.count}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Legend */}
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {stats.score_distribution.map((bucket) => {
                    const pct = stats.total > 0 ? Math.round((bucket.count / stats.total) * 100) : 0;
                    return (
                      <div key={bucket.range} className="flex items-center gap-1.5">
                        <span className={cn('w-2 h-2 rounded-sm', bandTone(bucket.range))} />
                        <span className="text-caption font-mono text-[var(--text-tertiary)]">{bucket.range}</span>
                        <span className="text-caption font-semibold tabular text-[var(--text-secondary)]">{bucket.count}</span>
                        <span className="text-micro tabular text-[var(--text-tertiary)]">({pct}%)</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      ) : statsError ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-center text-strong text-[var(--text-tertiary)]">
          Couldn't load verification stats. Try refreshing the page.
        </div>
      ) : null}

      {/* ── Recent verifications ─────────────────────────────────────── */}
      {history.length > 0 && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-center justify-between mb-2.5">
            <h2 className="text-strong font-semibold text-[var(--text-primary)]">Recent checks</h2>
            <span className="text-caption text-[var(--text-tertiary)]">{history.length} this session</span>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {history.map((r, i) => {
              const passed = r.score >= 60;
              return (
                <div key={i} className="flex items-center gap-3 py-2">
                  <span className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-lg flex-shrink-0',
                    passed ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                  )}>
                    {passed ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldX className="h-3.5 w-3.5" />}
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-strong font-medium text-[var(--text-primary)] truncate">{r.email}</p>
                    <div className="flex items-center gap-1.5 text-caption text-[var(--text-tertiary)]">
                      <span className={cn('flex items-center gap-0.5', r.syntax_ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                        {r.syntax_ok ? <CheckCircle2 className="h-2.5 w-2.5" /> : <XCircle className="h-2.5 w-2.5" />} Syntax
                      </span>
                      <ArrowRight className="h-2.5 w-2.5" />
                      <span className={cn('flex items-center gap-0.5', r.domain_ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                        {r.domain_ok ? <CheckCircle2 className="h-2.5 w-2.5" /> : <XCircle className="h-2.5 w-2.5" />} DNS
                      </span>
                      <ArrowRight className="h-2.5 w-2.5" />
                      <span
                        className={cn(
                          'flex items-center gap-0.5',
                          !r.smtp_checked
                            ? 'text-[var(--text-tertiary)]'
                            : r.smtp_ok
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                        )}
                        title={!r.smtp_checked ? r.fail_reason || 'The mailbox could not be checked' : undefined}
                      >
                        {!r.smtp_checked ? (
                          <MinusCircle className="h-2.5 w-2.5" />
                        ) : r.smtp_ok ? (
                          <CheckCircle2 className="h-2.5 w-2.5" />
                        ) : (
                          <XCircle className="h-2.5 w-2.5" />
                        )}{' '}
                        SMTP
                      </span>
                    </div>
                  </div>
                  <span className={cn(
                    'inline-flex items-center px-1.5 h-[20px] rounded-md text-caption font-bold tabular flex-shrink-0',
                    r.score >= 80 ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                      : r.score >= 50 ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                      : 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
                  )}>
                    {r.score}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
    </>
  );
}
