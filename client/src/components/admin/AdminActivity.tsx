import { useEffect, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { AlertTriangle, Download } from 'lucide-react';
import { formatLongDate, formatTime, type AdminAuditEntry } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Avatar } from '../shared/Avatar';
import { SearchInput } from '../shared/SearchInput';
import { Spinner } from '../ui/Spinner';
import { Button } from '../ui/Button';
import { cn } from '../../lib/utils';
import { csvDate, downloadCsv } from '../../lib/csv';
import { describeAudit } from './adminFormat';
import { AdminHeader } from './AdminShell';
import { AccountLink, Banner, Nothing, errMsg, inputBase } from './adminUi';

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

/** Entries under the day they happened, in the viewer's own time. */
function byDay(entries: AdminAuditEntry[]): Array<{ day: string; entries: AdminAuditEntry[] }> {
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - 86_400_000).toDateString();
  const days: Array<{ key: string; day: string; entries: AdminAuditEntry[] }> = [];
  for (const e of entries) {
    const key = new Date(e.created_at).toDateString();
    if (days[days.length - 1]?.key !== key) days.push({ key, day: key === today ? 'Today' : key === yesterday ? 'Yesterday' : formatLongDate(e.created_at), entries: [] });
    days[days.length - 1].entries.push(e);
  }
  return days;
}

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
        actions={entries.length > 0 && <Button variant="secondary" onClick={exportCsv}><Download className="h-3.5 w-3.5" /> Export CSV</Button>}
      />
      <div className="flex items-center gap-2 flex-wrap mb-6">
        <SearchInput value={typed} onChange={setTyped} placeholder="Account or admin email" className="w-full sm:w-64" />
        <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="Kind of change" className={cn(inputBase, 'pr-8')}>
          {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </div>

      {q.isLoading ? (
        <div className="flex justify-center py-12"><Spinner size="md" /></div>
      ) : q.isError ? (
        <Nothing>{errMsg(q.error, 'The activity log could not be loaded.')}</Nothing>
      ) : !ready ? (
        <Banner tone="warn" icon={AlertTriangle}>Run database migration 101 to start the activity log.</Banner>
      ) : entries.length === 0 ? (
        <Nothing>{filtered ? 'Nothing matches. Try another email or kind of change.' : 'Nothing yet. Plan changes, credit adjustments, suspensions and notes show up here.'}</Nothing>
      ) : (
        <div className="space-y-8">
          {byDay(entries).map((d) => (
            <section key={d.day} className="grid grid-cols-[minmax(0,1fr)] md:grid-cols-[150px_minmax(0,1fr)] gap-x-6 gap-y-1">
              <h2 className="text-strong font-medium text-[var(--text-primary)] md:pt-3">{d.day}</h2>
              <ul className="border-t border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                {d.entries.map((e) => (
                  <li key={e.id} className="flex items-start gap-3 py-3">
                    {e.target_user_id
                      ? <Avatar email={e.target_email || e.target_user_id} size="md" />
                      : <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--text-primary)] text-caption font-medium text-[var(--bg-app)]">s</span>}
                    <div className="min-w-0 flex-1">
                      <p className="text-strong text-[var(--text-primary)]">{describeAudit(e)}</p>
                      <p className="mt-0.5 text-body text-[var(--text-tertiary)] truncate">
                        {e.target_user_id
                          ? <AccountLink id={e.target_user_id} className="text-[var(--text-secondary)] hover:underline underline-offset-2">{e.target_email || e.target_user_id}</AccountLink>
                          : <span className="text-[var(--text-secondary)]">The whole platform</span>}
                        , by {e.actor_email}
                      </p>
                    </div>
                    <span className="shrink-0 text-body text-[var(--text-tertiary)] tabular">{formatTime(e.created_at)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <div className="flex items-center gap-3 text-body text-[var(--text-tertiary)]">
            <span className="flex-1">{entries.length.toLocaleString()} shown</span>
            {q.hasNextPage && (
              <Button variant="secondary" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                {q.isFetchingNextPage ? 'Loading…' : 'Show older'}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
