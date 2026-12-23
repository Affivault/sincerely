import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Coins, Crown, OctagonAlert, TriangleAlert } from 'lucide-react';
import { formatCredits } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Button } from '../ui/Button';
import { Avatar } from '../shared/Avatar';
import { cn } from '../../lib/utils';
import { UsageProfitPanel } from './UsageProfitPanel';
import { AdminHeader } from './AdminShell';
import { AccountLink, Figure, Figures, Nothing, Section, inputBase, useAdminAction } from './adminUi';
import { PlanBadge, thisMonth, usd } from './adminFormat';
import { accountIssues, useAdminSignals } from './adminSignals';

const n = (v: number | undefined) => (v == null ? '—' : v.toLocaleString());
const FIRST = 8;

/*
 * The first screen opens with the answer to "is anything wrong?", then the
 * list of what is, each row one click from the place to fix it. The size of
 * the business and where the month's money went come after.
 */
export function AdminOverview() {
  const { data: stats } = useQuery({ queryKey: ['admin', 'stats'], queryFn: adminApi.stats });
  const { data: accounts, isError: accountsFailed } = useQuery({ queryKey: ['admin', 'accounts', thisMonth()], queryFn: () => adminApi.accounts(thisMonth()) });
  const { data: usage, isError: usageFailed } = useQuery({ queryKey: ['admin', 'usage', thisMonth()], queryFn: () => adminApi.usage(thisMonth()) });
  const signals = useAdminSignals();
  const [all, setAll] = useState(false);

  const { issues, small } = accountIssues(accounts?.accounts || []);
  const balance = usage?.provider_balance;
  const lowBalance = balance?.low ? 1 : 0;
  const count = signals.problems.length + lowBalance + issues.length;
  // "Nothing needs you" is only true once everything has been looked at.
  const checked = !!accounts && signals.known && !!usage;
  const missed = [accountsFailed && !accounts && 'accounts', signals.failed && 'the platform', usageFailed && !usage && 'the Icypeas balance'].filter(Boolean).join(' and ');
  const shown = all ? issues : issues.slice(0, FIRST);

  const title = count > 0 ? `${count} thing${count === 1 ? ' needs' : 's need'} a look`
    : checked ? 'Nothing needs you right now'
      : missed ? 'Not everything could be checked' : 'Checking everything…';

  return (
    <div className="space-y-10">
      <div>
        <AdminHeader
          title={<span className="home-h1 block">{title}</span>}
          sub={missed ? `Could not check ${missed}. Refresh to try again.`
            : count > 0 ? 'Worst first. Open one to deal with it.'
              : checked ? 'No failed payments, nobody out of credits, and every part of the platform is running.' : 'Accounts, sending, services and jobs.'}
        />

        <Figures className="sm:grid-cols-3 xl:grid-cols-6">
          <Figure label="Est. MRR" value={stats ? `$${Math.round(stats.est_mrr_usd).toLocaleString()}` : '—'} sub="Paid plans at list price" to="/admin/billing" />
          <Figure label="Paying" value={n(stats?.paying_users)} sub={stats ? `${n(stats.lifetime_users)} more on lifetime` : undefined} to="/admin/accounts?f=paying" />
          <Figure label="On trial" value={n(stats?.trialing_users)} to="/admin/accounts?f=trial" />
          <Figure label="Payment failed" value={n(stats?.past_due_users)} tone={stats?.past_due_users ? 'text-red-600 dark:text-red-400' : undefined} to="/admin/billing" />
          <Figure label="Active this week" value={n(stats?.active_7d)} sub={stats ? `of ${n(stats.total_users)} accounts` : undefined} to="/admin/accounts?s=last_seen" />
          <Figure label="Sign-ups" value={n(stats?.signups_30d)} sub="Last 30 days" to="/admin/accounts?s=newest" />
        </Figures>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_280px] gap-x-12 gap-y-10 items-start">
        <Section title="Needs a look">
          {!checked && count === 0 && small.count === 0 ? (
            <Nothing>{missed ? `Could not check ${missed}. Refresh to try again.` : 'Checking everything…'}</Nothing>
          ) : count === 0 && small.count === 0 ? (
            <Nothing>All clear.</Nothing>
          ) : (
            <ul className="border-t border-[var(--border-subtle)]">
              {signals.problems.map((p) => (
                <Item key={p.id} mark={<Mark tone={p.tone} />} title={p.title} why={p.why} tone={p.tone} action={p.action} wrap={(kids, cls) => <Link to={p.to} className={cls}>{kids}</Link>} />
              ))}
              {balance?.low && (
                <Item mark={<Mark tone="bad" />} title="The Icypeas balance is low" why={`${balance.credits == null ? 'Very few' : formatCredits(balance.credits)} credits left. Searches and email finding stop for everyone at zero.`} tone="bad" action="Top up"
                  wrap={(kids, cls) => <a href="https://app.icypeas.com" target="_blank" rel="noreferrer" className={cls}>{kids}</a>} />
              )}
              {shown.map(({ a, why, tone, tab, action }) => (
                <Item key={a.id} mark={<Avatar email={a.email} size="lg" />} title={a.email} badge={<PlanBadge plan={a.plan} />} why={why} tone={tone} action={action}
                  wrap={(kids, cls) => <AccountLink id={a.id} tab={tab} className={cls}>{kids}</AccountLink>} />
              ))}
              {small.count > 0 && (
                <Item mark={<span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-tertiary)]"><Coins className="h-4 w-4" strokeWidth={1.75} /></span>}
                  title={`${small.count} ${issues.length ? 'more ' : ''}account${small.count === 1 ? ' costs' : 's cost'} slightly more than ${small.count === 1 ? 'it pays' : 'they pay'}`}
                  why={`${usd(small.usd)} in all this month, mostly free use`} action="See all losing accounts"
                  wrap={(kids, cls) => <Link to="/admin/accounts?f=losing&s=profit&o=asc" className={cls}>{kids}</Link>} />
              )}
            </ul>
          )}
          {issues.length > FIRST && (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show ${issues.length - FIRST} more`}</Button>
          )}
        </Section>

        <div className="space-y-10">
          <GrantLifetime />
          <Section title="On the platform">
            <dl className="border-t border-[var(--border-subtle)] text-body">
              {([['Mailboxes', stats?.mailboxes, '/admin/sending'], ['Domains', stats?.domains, '/admin/sending?view=domains'], ['Contacts', stats?.contacts], ['Campaigns', stats?.campaigns]] as Array<[string, number | undefined, string?]>).map(([k, v, to]) => (
                <div key={k} className="flex items-center h-9 border-b border-[var(--border-subtle)] last:border-0">
                  <dt className="flex-1 text-[var(--text-tertiary)]">{to ? <Link to={to} className="hover:text-[var(--text-primary)] hover:underline underline-offset-2">{k}</Link> : k}</dt>
                  <dd className="tabular font-medium text-[var(--text-primary)]">{n(v)}</dd>
                </div>
              ))}
            </dl>
          </Section>
        </div>
      </div>

      <UsageProfitPanel />
    </div>
  );
}

function Mark({ tone }: { tone: 'bad' | 'warn' }) {
  const Icon = tone === 'bad' ? OctagonAlert : TriangleAlert;
  return (
    <span aria-hidden className={cn('flex h-9 w-9 items-center justify-center rounded-full', tone === 'bad' ? 'bg-red-500/10 text-red-600 dark:text-red-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400')}>
      <Icon className="h-4 w-4" strokeWidth={1.75} />
    </span>
  );
}

function Item({ mark, title, badge, why, tone, action, wrap }: {
  mark: ReactNode; title: string; badge?: ReactNode; why: string; tone?: 'bad' | 'warn'; action: string; wrap: (kids: ReactNode, cls: string) => ReactNode;
}) {
  return (
    <li className="border-b border-[var(--border-subtle)]">
      {wrap(
        <>
          <span className="shrink-0">{mark}</span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 min-w-0">
              <span className="truncate text-strong font-medium text-[var(--text-primary)]">{title}</span>{badge}
            </span>
            <span className={cn('mt-0.5 block text-body line-clamp-2', tone === 'bad' ? 'text-red-600 dark:text-red-400' : 'text-[var(--text-tertiary)]')}>{why}</span>
          </span>
          <span className="shrink-0 hidden sm:inline-flex items-center gap-1 text-body font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]">{action}</span>
          <ChevronRight aria-hidden className="shrink-0 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
        </>,
        'group flex items-center gap-3 py-3 -mx-3 px-3 rounded-md hover:bg-[var(--bg-hover)] transition-colors focus-visible:shadow-[shadow:var(--ring-button)]',
      )}
    </li>
  );
}

function GrantLifetime() {
  const [email, setEmail] = useState('');
  const grant = useAdminAction((e: string) => adminApi.grantLifetime(e), (row) => `${row.email} now has lifetime access.`, 'Lifetime access could not be granted.');
  return (
    <Section title="Grant lifetime access" icon={Crown}>
      <p className="text-body leading-relaxed text-[var(--text-tertiary)]">Free forever: unlimited inboxes and emails, 1,000 credits a month. Any Stripe subscription they have is cancelled.</p>
      <form onSubmit={(e) => { e.preventDefault(); if (email.trim()) grant.mutate(email.trim(), { onSuccess: () => setEmail('') }); }} className="mt-3 flex items-center gap-2">
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email of the account to grant lifetime access" placeholder="user@example.com" className={cn(inputBase, 'flex-1')} required />
        <Button type="submit" variant="secondary" disabled={grant.isPending || !email.trim()}>{grant.isPending ? 'Granting…' : 'Grant'}</Button>
      </form>
    </Section>
  );
}
