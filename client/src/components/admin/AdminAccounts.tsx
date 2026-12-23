import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowDown, ArrowUp, ChevronRight, Download } from 'lucide-react';
import { formatCredits, type AdminAccountRow } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { Spinner } from '../ui/Spinner';
import { Avatar } from '../shared/Avatar';
import { SearchInput } from '../shared/SearchInput';
import { useDebounce } from '../../hooks/useDebounce';
import { downloadCsv } from '../../lib/csv';
import { cn } from '../../lib/utils';
import { PlanBadge, moneyTone, monthLabel, relTime, thisMonth, usd } from './adminFormat';
import { AdminHeader, useAccountOrder } from './AdminShell';
import { Banner, Meter, Nothing, TableFrame, errMsg, inputBase, theadCls, trCls } from './adminUi';
import { BulkBar } from './BulkBar';

type Filter = 'all' | 'paying' | 'trial' | 'free' | 'lifetime' | 'suspended' | 'losing' | 'near_cap';
type Sort = 'newest' | 'last_seen' | 'credits' | 'cost' | 'revenue' | 'profit' | 'lifetime_profit';

const FILTERS: Array<{ id: Filter; label: string; test: (a: AdminAccountRow) => boolean }> = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'paying', label: 'Paying', test: (a) => a.status === 'active' && ['starter', 'growth', 'scale'].includes(a.plan) },
  { id: 'trial', label: 'On trial', test: (a) => a.status === 'trialing' && a.plan !== 'lifetime' },
  { id: 'free', label: 'Free', test: (a) => a.effective_plan === 'free' },
  { id: 'lifetime', label: 'Lifetime', test: (a) => a.plan === 'lifetime' },
  { id: 'near_cap', label: 'Near credit cap', test: (a) => a.credit_allowance > 0 && a.credits_used >= a.credit_allowance * 0.8 },
  { id: 'losing', label: 'Losing money', test: (a) => a.losing },
  { id: 'suspended', label: 'Suspended', test: (a) => a.suspended },
];

const SORTS: Array<{ id: Sort; label: string; key: (a: AdminAccountRow) => number }> = [
  { id: 'newest', label: 'Newest', key: (a) => new Date(a.created_at).getTime() },
  { id: 'last_seen', label: 'Last seen', key: (a) => (a.last_sign_in_at ? new Date(a.last_sign_in_at).getTime() : 0) },
  { id: 'credits', label: 'Credits used', key: (a) => a.credits_used },
  { id: 'cost', label: 'Cost to us', key: (a) => a.cost_usd },
  { id: 'revenue', label: 'Paid this month', key: (a) => a.revenue_usd },
  { id: 'profit', label: 'Profit this month', key: (a) => a.profit_usd },
  { id: 'lifetime_profit', label: 'Lifetime profit', key: (a) => a.lifetime_profit_usd },
];

/** A column heading that sorts by its column; again flips the order. */
function Th({ id, children, right, sort, asc, onSort }: { id?: Sort; children: ReactNode; right?: boolean; sort: Sort; asc: boolean; onSort: (s: Sort) => void }) {
  const on = id === sort;
  const Arrow = asc ? ArrowUp : ArrowDown;
  return (
    <th className={cn(right && 'text-right')} aria-sort={id && on ? (asc ? 'ascending' : 'descending') : undefined}>
      {id ? (
        <button onClick={() => onSort(id)} className={cn('inline-flex items-center gap-1 h-6 rounded hover:text-[var(--text-primary)]', on && 'text-[var(--text-primary)]')}>
          {on && right && <Arrow aria-hidden className="h-3 w-3" />}
          {children}
          {on && !right && <Arrow aria-hidden className="h-3 w-3" />}
        </button>
      ) : children}
    </th>
  );
}

/*
 * Every account on the platform: who they are, what plan they are on, how
 * much of their credit allowance they have used, and what they cost us
 * against what they pay. Click through for the account in full.
 */
export function AdminAccounts() {
  // Filter, sort and the open account live in the address, so a view can be
  // linked to (the overview does) and Back closes the panel.
  const [params, setParams] = useSearchParams();
  const filter = (FILTERS.some((f) => f.id === params.get('f')) ? params.get('f') : 'all') as Filter;
  const sort = (SORTS.some((x) => x.id === params.get('s')) ? params.get('s') : 'newest') as Sort;
  const asc = params.get('o') === 'asc';
  const openId = params.get('a');
  const setParam = (patch: Record<string, string | null>, replace = true) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v === null) next.delete(k); else next.set(k, v); }
    setParams(next, { replace });
  };
  const setFilter = (f: Filter) => setParam({ f: f === 'all' ? null : f });
  const setSort = (s: Sort) => setParam({ s: s === 'newest' ? null : s, o: null });
  const sortBy = (s: Sort) => (s === sort ? setParam({ o: asc ? null : 'asc' }) : setSort(s));
  const open = (id: string) => setParam({ a: id, tab: null }, false);
  const [month, setMonth] = useState(thisMonth());
  const [search, setSearch] = useState('');
  const q = useDebounce(search, 150).trim().toLowerCase();

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setSelected((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['admin', 'accounts', month],
    queryFn: () => adminApi.accounts(month),
  });

  const all = data?.accounts || [];
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.id, all.filter(f.test).length])), [all]);
  const rows = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter)!;
    const s = SORTS.find((x) => x.id === sort)!;
    return all
      .filter((a) => f.test(a) && (!q || a.email.toLowerCase().includes(q) || a.id.startsWith(q)))
      .sort((a, b) => (asc ? s.key(a) - s.key(b) : s.key(b) - s.key(a)));
  }, [all, filter, sort, asc, q]);

  useAccountOrder(useMemo(() => rows.map((a) => a.id), [rows]));

  const totals = useMemo(() => rows.reduce(
    (t, a) => ({ credits: t.credits + a.credits_used, cost: t.cost + a.cost_usd, revenue: t.revenue + a.revenue_usd, profit: t.profit + a.profit_usd }),
    { credits: 0, cost: 0, revenue: 0, profit: 0 },
  ), [rows]);

  const months = [thisMonth(), thisMonth(-1), thisMonth(-2), thisMonth(-3), thisMonth(-4), thisMonth(-5)];

  // The accounts on screen, as a spreadsheet: for the accountant, or a look in Excel.
  const exportCsv = () => downloadCsv(
    `sincerely-accounts-${data?.month || month}.csv`,
    ['Email', 'Plan', 'Status', 'Suspended', 'Joined', 'Last seen', 'Credits used', 'Credit allowance', 'Cost (USD)', 'Paid (USD)', 'Profit (USD)', 'Lifetime revenue (USD)', 'Lifetime profit (USD)', 'Account id'],
    rows.map((a) => [a.email, a.plan, a.status, a.suspended ? 'yes' : 'no', a.created_at.slice(0, 10), a.last_sign_in_at?.slice(0, 10) ?? '',
      a.credits_used, a.credit_allowance, a.cost_usd, a.revenue_usd, a.profit_usd, a.lifetime_revenue_usd, a.lifetime_profit_usd, a.id]),
  );

  const th = { sort, asc, onSort: sortBy };
  // Only what is on screen can be selected, so a filter change drops the rest.
  const visible = useMemo(() => new Set(rows.map((a) => a.id)), [rows]);
  const picked = [...selected].filter((id) => visible.has(id));
  const allPicked = rows.length > 0 && picked.length === rows.length;

  return (
    <>
      <AdminHeader
        title="Accounts"
        sub={data ? `${all.length.toLocaleString()} on Sincerely. Open one to see and change everything about it.` : 'Every account on Sincerely.'}
        actions={(
          <>
            <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} className={cn(inputBase, 'pr-8')}>
              {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
            <Button variant="secondary" onClick={exportCsv} disabled={!rows.length}><Download className="h-3.5 w-3.5" /> Export CSV</Button>
          </>
        )}
      />

      <div className="flex gap-5 overflow-x-auto scrollbar-none border-b border-[var(--border-subtle)]" role="tablist" aria-label="Filter accounts">
        {FILTERS.map((f) => {
          const on = filter === f.id;
          return (
            <button
              key={f.id}
              role="tab"
              aria-selected={on}
              onClick={() => setFilter(f.id)}
              className={cn(
                'shrink-0 inline-flex items-center gap-1.5 h-9 text-strong border-b-2 -mb-px transition-colors',
                on ? 'border-[var(--text-primary)] font-medium text-[var(--text-primary)]' : 'border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
              )}
            >
              {f.label}
              {data && <span className="tabular text-caption text-[var(--text-tertiary)]">{counts[f.id] ?? 0}</span>}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-x-4 gap-y-2 py-3 flex-wrap">
        <SearchInput value={search} onChange={setSearch} placeholder="Search by email or id" className="w-full sm:w-64" />
        {data && (
          <p className="flex items-center gap-x-4 gap-y-1 flex-wrap text-body text-[var(--text-tertiary)]">
            <Total n={rows.length.toLocaleString()}>account{rows.length === 1 ? '' : 's'}</Total>
            <Total n={formatCredits(totals.credits)}>credits used</Total>
            <Total n={usd(totals.revenue)}>paid</Total>
            <Total n={usd(totals.cost)}>cost</Total>
            <Total n={usd(totals.profit)} tone={moneyTone(totals.profit)}>profit</Total>
          </p>
        )}
        <span className="flex-1" />
        {/* The headings sort too; this is the way to it on a phone, where they scroll away. */}
        <select aria-label="Sort accounts by" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={cn(inputBase, 'pr-8')}>
          {SORTS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16"><Spinner size="md" /></div>
      ) : isError || !data ? (
        <Nothing>{errMsg(error, 'Accounts could not be loaded.')}</Nothing>
      ) : (
        <div className="space-y-3">
          {!data.controls_ready && <Banner tone="warn" icon={AlertTriangle}>Run database migration 101 to turn on suspension, private notes and the activity log.</Banner>}
          {rows.length === 0 ? (
            <Nothing>{q ? `No account matches “${search.trim()}”${filter === 'all' ? '' : ' in this view'}.` : 'No accounts in this view.'}</Nothing>
          ) : (
            <TableFrame min={980}>
              <thead>
                <tr className={theadCls}>
                  <th className="w-10">
                    <Checkbox
                      aria-label={allPicked ? 'Clear the selection' : 'Select every account shown'}
                      checked={allPicked}
                      indeterminate={picked.length > 0 && !allPicked}
                      onChange={() => setSelected(allPicked ? new Set() : new Set(rows.map((a) => a.id)))}
                    />
                  </th>
                  <Th {...th} id="newest">Account</Th>
                  <Th {...th}>Plan</Th>
                  <Th {...th} id="credits">Credits</Th>
                  <Th {...th} id="cost" right>Cost</Th>
                  <Th {...th} id="revenue" right>Paid</Th>
                  <Th {...th} id="profit" right>Profit</Th>
                  <Th {...th} id="lifetime_profit" right>Lifetime profit</Th>
                  <Th {...th} id="last_seen">Last seen</Th>
                  <th className="w-8" aria-hidden />
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id} onClick={() => open(a.id)} className={cn(trCls, 'group cursor-pointer', (openId === a.id || selected.has(a.id)) && 'bg-[var(--bg-hover)]')}>
                    <td onClick={(e) => e.stopPropagation()}>
                      <Checkbox aria-label={`Select ${a.email}`} checked={selected.has(a.id)} onChange={() => toggle(a.id)} />
                    </td>
                    <td>
                      <div className="flex items-center gap-2.5 min-w-0 py-1">
                        <Avatar email={a.email} size="md" className={cn(a.suspended && 'grayscale opacity-60')} />
                        <div className="min-w-0">
                          <Link
                            to={`/admin/accounts?a=${a.id}`}
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(a.id); }}
                            className={cn('block text-strong font-medium truncate max-w-[260px] hover:underline focus-visible:underline underline-offset-2', a.suspended ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-primary)]')}
                          >
                            {a.email}
                          </Link>
                          <p className="text-caption text-[var(--text-tertiary)]">
                            Joined {relTime(a.created_at)}{!a.email_confirmed && <span className="text-amber-700 dark:text-amber-400">, email not confirmed</span>}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td><PlanBadge plan={a.plan} status={a.status} suspended={a.suspended} /></td>
                    <td>
                      <div className="w-[120px]">
                        <p className="tabular text-[var(--text-primary)]">{formatCredits(a.credits_used)} <span className="text-[var(--text-tertiary)]">of {formatCredits(a.credit_allowance)}</span></p>
                        <Meter used={a.credits_used} of={a.credit_allowance} className="mt-1" />
                      </div>
                    </td>
                    <td className="text-right tabular text-[var(--text-secondary)]">{usd(a.cost_usd)}</td>
                    <td className="text-right tabular text-[var(--text-secondary)]">{usd(a.revenue_usd)}</td>
                    <td className={cn('text-right tabular font-medium', moneyTone(a.profit_usd))}>{usd(a.profit_usd)}</td>
                    <td className={cn('text-right tabular', moneyTone(a.lifetime_profit_usd))}>{usd(a.lifetime_profit_usd)}</td>
                    <td className="text-[var(--text-tertiary)] tabular whitespace-nowrap">{relTime(a.last_sign_in_at)}</td>
                    <td><ChevronRight aria-hidden className="h-3.5 w-3.5 text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100" /></td>
                  </tr>
                ))}
              </tbody>
            </TableFrame>
          )}
        </div>
      )}
      {picked.length > 0 && <BulkBar ids={picked} emails={rows.filter((a) => selected.has(a.id)).map((a) => a.email)} onDone={() => setSelected(new Set())} />}
    </>
  );
}

function Total({ n, tone, children }: { n: string; tone?: string; children: ReactNode }) {
  return <span><span className={cn('font-medium tabular', tone || 'text-[var(--text-primary)]')}>{n}</span> {children}</span>;
}
