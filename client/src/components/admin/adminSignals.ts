import { useQuery } from '@tanstack/react-query';
import { PLATFORM_SWITCHES, type AdminAccountRow, type AdminSystemReport } from '@lemlist/shared';
import { formatCredits } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { usd } from './adminFormat';

/*
 * What the platform has to say for itself, worked out once: the menu's
 * badges, the light under "Admin" and the overview's list all read it here,
 * so they can never disagree.
 */

export interface PlatformProblem { id: string; tone: 'bad' | 'warn'; title: string; why: string; to: string; action: string }

export function platformProblems(s: AdminSystemReport | undefined): PlatformProblem[] {
  if (!s?.services) return [];
  const out: PlatformProblem[] = [];
  if (s.kill_switch) out.push({ id: 'kill', tone: 'bad', title: 'All sending is stopped', why: `“${s.kill_switch.reason}”`, to: '/admin/sending', action: 'Open Sending' });
  for (const x of s.services.filter((r) => r.state === 'down')) out.push({ id: `svc-${x.id}`, tone: 'bad', title: `${x.name} is down`, why: x.detail, to: '/admin/system', action: 'Open System' });
  for (const j of s.jobs.filter((r) => r.health === 'failing' || r.health === 'stalled')) out.push({ id: `job-${j.id}`, tone: 'bad', title: `${j.label}: ${j.health === 'failing' ? 'failing' : 'stalled'}`, why: j.last_error || j.what, to: '/admin/system', action: 'Open System' });
  for (const p of PLATFORM_SWITCHES.filter((r) => s.switches?.[r.id])) out.push({ id: `sw-${p.id}`, tone: 'warn', title: `${p.label} is off for everyone`, why: `“${s.switches[p.id]!.reason}”`, to: '/admin/settings#switches', action: 'Open switches' });
  return out;
}

/** The menu asks far less often than the System page does: a minute old is fine for a badge. */
export function useAdminSignals() {
  const system = useQuery({ queryKey: ['admin', 'system'], queryFn: adminApi.system, staleTime: 60_000 });
  const stats = useQuery({ queryKey: ['admin', 'stats'], queryFn: adminApi.stats, staleTime: 60_000 });
  const problems = platformProblems(system.data);
  return {
    problems,
    known: !!system.data?.services,
    failed: system.isError && !system.data?.services,
    pastDue: stats.data?.past_due_users || 0,
    sendingStopped: !!system.data?.kill_switch,
    systemProblems: problems.filter((p) => p.to === '/admin/system').length,
    switchesOff: problems.filter((p) => p.id.startsWith('sw-')).length,
  };
}

export interface AccountIssue { a: AdminAccountRow; why: string; tone: 'bad' | 'warn'; tab: string; action: string }

/** Below this a loss is the ordinary cost of a free account, and is counted rather than listed. */
const LOSS_WORTH_A_ROW = 1;

/** Accounts that want a look, worst first, each once. Small losses come back as one total. */
export function accountIssues(all: AdminAccountRow[]): { issues: AccountIssue[]; small: { count: number; usd: number } } {
  const live = all.filter((a) => !a.suspended);
  const loss = (a: AdminAccountRow) => -a.profit_usd;
  const losing = live.filter((a) => a.losing).sort((x, y) => loss(y) - loss(x));
  const issues: AccountIssue[] = [
    ...all.filter((a) => a.status === 'past_due').map((a) => ({ a, why: 'Their last payment failed', tone: 'bad' as const, tab: 'billing', action: 'See billing' })),
    ...losing.filter((a) => loss(a) >= LOSS_WORTH_A_ROW).map((a) => ({ a, why: `Cost ${usd(a.cost_usd)} this month and paid ${usd(a.revenue_usd)}`, tone: 'warn' as const, tab: 'credits', action: 'See usage' })),
    ...live.filter((a) => a.credit_allowance > 0 && a.credits_used >= a.credit_allowance).map((a) => ({ a, why: `Out of credits, all ${formatCredits(a.credit_allowance)} used`, tone: 'warn' as const, tab: 'credits', action: 'See credits' })),
  ].filter((x, i, arr) => arr.findIndex((y) => y.a.id === x.a.id) === i);
  const listed = new Set(issues.map((x) => x.a.id));
  const rest = losing.filter((a) => !listed.has(a.id));
  return { issues, small: { count: rest.length, usd: rest.reduce((s, a) => s + loss(a), 0) } };
}
