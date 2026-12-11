import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { AlertTriangle, Download, History, Search } from 'lucide-react';
import { formatDateTime } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Spinner } from '../ui/Spinner';
import { Button } from '../ui/Button';
import { cn } from '../../lib/utils';
import { csvDate, downloadCsv } from '../../lib/csv';
import { describeAudit } from './adminFormat';
import { AdminHeader } from './AdminShell';
import { inputBase } from './adminUi';

/* What to narrow the log to. A trailing * takes every action that starts so. */
const KINDS: Array<{ value: string; label: string }> = [
  { value: '', label: 'Every change' },
  { value: 'setting_*', label: 'Platform settings' },
  { value: 'plan', label: 'Plan changes' },
  { value: 'credits', label: 'Credits given or taken' },
  { value: 'refund', label: 'Refunds' },
  { value: 'discount', label: 'Discounts' },
  { value: 'coupon_*', label: 'Coupons' },
  { value: 'broadcast*', label: 'Broadcasts' },
  { value: 'suspend', label: 'Suspensions' },
  { value: 'hold_sending', label: 'Sending holds' },
  { value: 'mailbox_*', label: 'Mailboxes paused or resumed' },
  { value: 'view_as', label: 'Viewed as' },
  { value: 'sign_*', label: 'Sign-in links and sign-outs' },
  { value: 'delete_account', label: 'Deleted accounts' },
];

const PAGE = 100;

/* Every change made from the admin backend, newest first, searchable. */
export function AdminActivity() {
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('');
  useEffect(() => { const t = setTimeout(() => setSearch(typed.trim()), 300); return () => clearTimeout(t); }, [typed]);

  const q = useInfiniteQuery({
    queryKey: ['admin', 'audit', search, action],
    queryFn: ({ pageParam }) => adminApi.audit(PAGE, { before: pageParam || undefined, action: action || undefined, search: search || undefined }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.has_more && last.entries.length ? last.entries[last.entries.length - 1].created_at : undefined),
  });
  const pages = q.data?.pages || [];
  const entries = pages.flatMap((p) => p.entries);
  const ready = pages[0]?.controls_ready !== false;
  const filtered = !!(search || action);

  const exportCsv = () => downloadCsv(
    `sincerely-admin-activity-${csvDate()}.csv`,
    ['When', 'Change', 'Account', 'Account id', 'By', 'Action'],
    entries.map((e) => [e.created_at, describeAudit(e), e.target_email || (e.target_user_id ? '' : 'Platform'), e.target_user_id || '', e.actor_email, e.action]),
  );

  return (
    <>
      <AdminHeader
        title="Activity"
        sub="Every change made from the admin backend, newest first."
        actions={entries.length > 0 && (
          <Button variant="secondary" size="sm" onClick={exportCsv}>
            <Download className="h-3.5 w-3.5" /> CSV
          </Button>
        )}
      />
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-[var(--border-subtle)] flex-wrap">
          <History className="h-4 w-4 text-[var(--indigo-text)]" />
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Account or owner email" aria-label="Search by account or owner email" className={cn(inputBase, 'w-full pl-8')} />
          </div>
          <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="Kind of change" className={cn(inputBase, 'pr-8')}>
            {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        </div>
        {q.isLoading ? (
          <div className="flex justify-center py-12"><Spinner size="md" /></div>
        ) : q.isError ? (
          <p className="p-4 text-body text-[var(--text-tertiary)]">{(q.error as any)?.response?.data?.error || 'The activity log could not be loaded.'}</p>
        ) : !ready ? (
          <p className="p-4 text-body text-amber-700 dark:text-amber-400 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" /> Run database migration 101 to start the activity log.
          </p>
        ) : entries.length === 0 ? (
          <p className="p-4 text-body text-[var(--text-tertiary)]">
            {filtered ? 'Nothing matches. Try another email or kind of change.' : 'Nothing yet. Plan changes, credit adjustments, suspensions and notes show up here.'}
          </p>
        ) : (
          <>
            <ul className="divide-y divide-[var(--border-subtle)]">
              {entries.map((e) => (
                <li key={e.id} className="flex items-start gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-body text-[var(--text-primary)]">{describeAudit(e)}</p>
                    <p className="text-caption text-[var(--text-tertiary)] truncate">
                      {e.target_user_id
                        ? <Link to={`/admin/accounts?a=${e.target_user_id}`} className="hover:underline text-[var(--text-secondary)]">{e.target_email || e.target_user_id}</Link>
                        : 'Platform'}
                      {' · by '}{e.actor_email}
                    </p>
                  </div>
                  <span className="shrink-0 text-caption text-[var(--text-tertiary)] tabular">{formatDateTime(e.created_at)}</span>
                </li>
              ))}
            </ul>
            <div className="flex items-center gap-3 px-4 py-2.5 border-t border-[var(--border-subtle)]">
              <span className="flex-1 text-caption text-[var(--text-tertiary)]">{entries.length.toLocaleString()} shown</span>
              {q.hasNextPage && (
                <Button variant="ghost" size="sm" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                  {q.isFetchingNextPage ? 'Loading…' : 'Show older'}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
