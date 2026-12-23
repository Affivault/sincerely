import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  Activity, CreditCard, LineChart, LayoutDashboard, Megaphone, Receipt, RefreshCw, Search, Send, Server, Settings2, TicketPercent, Users, type LucideIcon,
} from 'lucide-react';
import { adminApi } from '../../api/admin.api';
import { Avatar } from '../shared/Avatar';
import { Modal } from '../ui/Modal';
import { useActiveIntoView } from '../../hooks/useActiveIntoView';
import { isModalOpen, isTypingTarget } from '../../lib/keyboard';
import { cn } from '../../lib/utils';
import { AccountPanel } from './AccountPanel';
import { PlanBadge, thisMonth } from './adminFormat';
import { useAdminSignals } from './adminSignals';
import { useAccountHref } from './adminUi';

/*
 * The admin backend's own frame. The menu is grouped by what an admin came
 * to do, and says where something is wrong before you open the page. "/"
 * jumps to any page or account. An account opens over whatever page you are
 * on, so looking somebody up never loses your place.
 */

interface Place { to: string; label: string; icon: LucideIcon; end?: boolean; words?: string }

const GROUPS: Array<{ label?: string; places: Place[] }> = [
  { places: [
    { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true, words: 'home' },
    { to: '/admin/accounts', label: 'Accounts', icon: Users, words: 'users customers' },
    { to: '/admin/insights', label: 'Insights', icon: LineChart, words: 'growth churn mrr charts' },
  ] },
  { label: 'Money', places: [
    { to: '/admin/billing', label: 'Billing', icon: CreditCard, words: 'payments refunds stripe' },
    { to: '/admin/costs', label: 'Costs', icon: Receipt, words: 'profit ai icypeas spend' },
    { to: '/admin/coupons', label: 'Coupons', icon: TicketPercent, words: 'codes discount' },
  ] },
  { label: 'Platform', places: [
    { to: '/admin/sending', label: 'Sending', icon: Send, words: 'mailboxes domains bounces stop' },
    { to: '/admin/system', label: 'System', icon: Server, words: 'jobs services status' },
    { to: '/admin/broadcasts', label: 'Broadcasts', icon: Megaphone, words: 'email everyone' },
  ] },
  { label: 'Control', places: [
    { to: '/admin/settings', label: 'Settings', icon: Settings2, words: 'switches plans prices sign-ups announcement' },
    { to: '/admin/activity', label: 'Activity', icon: Activity, words: 'log history audit' },
  ] },
];
export const ADMIN_PLACES: Place[] = GROUPS.flatMap((g) => g.places);

/** The accounts on screen, in order, so the open one can step to the next. */
const AccountOrder = createContext<(ids: string[]) => void>(() => {});
export function useAccountOrder(ids: string[]) {
  const set = useContext(AccountOrder);
  const key = ids.join();
  useEffect(() => { set(key ? key.split(',') : []); return () => set([]); }, [set, key]);
}

export function AdminShell({ children }: { children: ReactNode }) {
  const [finding, setFinding] = useState(false);
  const [order, setOrder] = useState<string[]>([]);
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const strip = useActiveIntoView<HTMLElement>(pathname);
  const signals = useAdminSignals();
  const openId = params.get('a');

  const show = (id: string | null, replace = false) => {
    const next = new URLSearchParams(params);
    if (id) next.set('a', id); else { next.delete('a'); next.delete('tab'); }
    setParams(next, { replace });
  };

  // "/" opens quick find anywhere in the admin backend.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target) || isModalOpen()) return;
      e.preventDefault();
      setFinding(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const badge: Record<string, { n: string; say: string } | undefined> = {
    '/admin/billing': signals.pastDue ? { n: String(signals.pastDue), say: `${signals.pastDue} failed payment${signals.pastDue === 1 ? '' : 's'}` } : undefined,
    '/admin/sending': signals.sendingStopped ? { n: 'Stopped', say: 'All sending is stopped' } : undefined,
    '/admin/system': signals.systemProblems ? { n: String(signals.systemProblems), say: `${signals.systemProblems} not running properly` } : undefined,
    '/admin/settings': signals.switchesOff ? { n: `${signals.switchesOff} off`, say: `${signals.switchesOff} switched off for everyone` } : undefined,
  };
  const trouble = signals.problems.length;
  const worst = signals.problems[0];

  return (
    <AccountOrder.Provider value={setOrder}>
      <div className="lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-10 items-start">
        <aside className="hidden lg:block sticky top-[calc(var(--frame-top,52px)+28px)]">
          <div className="px-2.5">
            <p className="text-heading font-medium tracking-[-0.015em] text-[var(--text-primary)]">Admin</p>
            <Link to={worst?.to || '/admin/system'} className="mt-1 inline-flex items-center gap-1.5 max-w-full text-body text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors">
              <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full shrink-0', !signals.known ? 'bg-[var(--border-strong)]' : !trouble ? 'bg-emerald-500' : worst.tone === 'bad' ? 'bg-red-500' : 'bg-amber-500')} />
              <span className="truncate">{!signals.known ? 'Checking the platform' : !trouble ? 'Everything is running' : trouble === 1 ? worst.title : `${trouble} platform problems`}</span>
            </Link>
          </div>

          <button
            onClick={() => setFinding(true)}
            className="mt-4 w-full flex items-center gap-2 h-8 px-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] text-body text-[var(--text-tertiary)] hover:border-[var(--border-strong)] hover:text-[var(--text-secondary)] transition-colors"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="flex-1 text-left">Find</span>
            <kbd className="text-micro font-mono px-1.5 rounded border border-[var(--border-subtle)]">/</kbd>
          </button>

          <nav aria-label="Admin" className="mt-4 space-y-4">
            {GROUPS.map((g, i) => (
              <div key={g.label || i}>
                {g.label && <p className="px-2.5 mb-1 text-caption font-medium text-[var(--text-tertiary)]">{g.label}</p>}
                <div className="space-y-px">
                  {g.places.map((p) => (
                    <NavLink
                      key={p.to}
                      to={p.to}
                      end={p.end}
                      className={({ isActive }) => cn(
                        'group flex items-center gap-2.5 h-8 px-2.5 rounded-md text-strong transition-colors',
                        isActive
                          ? 'nav-on font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {({ isActive }) => (
                        <>
                          <p.icon aria-hidden className={cn('h-4 w-4 shrink-0', isActive ? 'text-[var(--pen)]' : 'text-[var(--text-tertiary)] group-hover:text-[var(--text-secondary)]')} strokeWidth={1.75} />
                          <span className="flex-1 truncate">{p.label}</span>
                          {badge[p.to] && <NavBadge {...badge[p.to]!} />}
                        </>
                      )}
                    </NavLink>
                  ))}
                </div>
              </div>
            ))}
          </nav>

          <div className="mt-5 pt-3 pl-2.5 border-t border-[var(--border-subtle)]">
            <LiveStatus />
          </div>
        </aside>

        {/* On a phone: the same places as one scrolling strip. */}
        <div className="lg:hidden mb-6">
          <div className="flex items-center gap-2 mb-3">
            <p className="text-heading font-medium text-[var(--text-primary)]">Admin</p>
            <span className="flex-1" />
            <LiveStatus />
            <button onClick={() => setFinding(true)} aria-label="Find a page or account" className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-[var(--border-default)] text-[var(--text-secondary)]">
              <Search className="h-4 w-4" />
            </button>
          </div>
          <nav ref={strip} aria-label="Admin" className="-mx-4 sm:-mx-6 px-4 sm:px-6 flex gap-5 overflow-x-auto scrollbar-none border-b border-[var(--border-subtle)]">
            {ADMIN_PLACES.map((p) => (
              <NavLink
                key={p.to}
                to={p.to}
                end={p.end}
                className={({ isActive }) => cn(
                  'shrink-0 inline-flex items-center gap-1.5 h-10 text-strong border-b-2 -mb-px',
                  isActive ? 'border-[var(--text-primary)] font-medium text-[var(--text-primary)]' : 'border-transparent text-[var(--text-secondary)]',
                )}
              >
                {p.label}{badge[p.to] && <NavBadge {...badge[p.to]!} />}
              </NavLink>
            ))}
          </nav>
        </div>

        <div className="min-w-0 pb-12">{children}</div>
      </div>

      <QuickFind open={finding} onClose={() => setFinding(false)} />
      {openId && <AccountPanel key={openId} id={openId} order={order} onStep={(id) => show(id, true)} onClose={() => show(null)} />}
    </AccountOrder.Provider>
  );
}

function NavBadge({ n, say }: { n: string; say: string }) {
  return (
    <span title={say} aria-label={say} className="shrink-0 inline-flex items-center h-[18px] px-1.5 rounded bg-red-500/10 text-micro font-medium tabular text-red-700 dark:text-red-400">{n}</span>
  );
}

/** A page's title row inside the shell. */
export function AdminHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex items-start gap-x-4 gap-y-3 flex-wrap mb-6">
      <div className="min-w-0 flex-1 basis-64">
        <h1 className="page-title">{title}</h1>
        {sub && <p className="mt-1 text-strong leading-relaxed text-[var(--text-tertiary)] max-w-[72ch]">{sub}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </div>
  );
}

/** When the numbers on screen were fetched, and a button to pull everything fresh, Stripe included. */
function LiveStatus() {
  const qc = useQueryClient();
  const fetching = useIsFetching({ queryKey: ['admin'] }) > 0;
  const [syncing, setSyncing] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 5_000); return () => clearInterval(t); }, []);

  const updated = Math.max(0, ...qc.getQueryCache().findAll({ queryKey: ['admin'] }).map((q) => q.state.dataUpdatedAt));
  const secs = updated ? Math.max(0, Math.round((Date.now() - updated) / 1000)) : null;
  const ago = secs == null ? '' : secs < 10 ? 'just now' : secs < 60 ? `${secs}s ago` : `${Math.floor(secs / 60)}m ago`;

  const refresh = async () => {
    setSyncing(true);
    try {
      const { synced } = await adminApi.syncAll();
      if (!synced) toast.error('Stripe could not be reached, so payments may be behind.');
    } catch {
      toast.error('Stripe could not be reached, so payments may be behind.');
    } finally {
      await qc.invalidateQueries({ queryKey: ['admin'] });
      setSyncing(false);
    }
  };

  const busy = syncing || fetching;
  return (
    <div className="flex items-center gap-1 text-caption text-[var(--text-tertiary)]">
      <span className="flex-1 whitespace-nowrap tabular">{busy ? 'Updating…' : ago ? `Updated ${ago}` : ''}</span>
      <button
        onClick={refresh}
        disabled={syncing}
        aria-label="Refresh everything, Stripe included"
        title="Refresh everything, Stripe included"
        className="inline-flex items-center justify-center h-7 w-7 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-60"
      >
        <RefreshCw className={cn('h-3.5 w-3.5', syncing && 'animate-spin')} />
      </button>
    </div>
  );
}

/** Jump to any page, or any account by email or id. */
function QuickFind({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const accountHref = useAccountHref();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const { data, isError } = useQuery({ queryKey: ['admin', 'accounts', thisMonth()], queryFn: () => adminApi.accounts(thisMonth()), enabled: open });

  useEffect(() => { if (open) { setQ(''); setAt(0); setTimeout(() => inputRef.current?.focus(), 0); } }, [open]);

  const needle = q.trim().toLowerCase();
  // Two letters are usually the start of an address, so a page's other names only count from the third.
  const places = useMemo(() => (needle ? ADMIN_PLACES.filter((p) => `${p.label} ${needle.length > 2 ? p.words || '' : ''}`.toLowerCase().split(' ').some((w) => w.startsWith(needle))).slice(0, 4) : []), [needle]);
  const people = useMemo(() => {
    const all = data?.accounts || [];
    return (needle ? all.filter((a) => a.email.toLowerCase().includes(needle) || a.id.startsWith(needle)) : all).slice(0, 8);
  }, [data, needle]);
  const total = places.length + people.length;

  const go = (i: number) => {
    const to = i < places.length ? places[i].to : people[i - places.length] && accountHref(people[i - places.length].id);
    if (!to) return;
    onClose();
    navigate(to);
  };
  const rowCls = (i: number) => cn('w-full flex items-center gap-2.5 px-2.5 h-10 rounded-md text-left', i === at && 'bg-[var(--bg-hover)]');

  return (
    <Modal isOpen={open} onClose={onClose} title="Find a page or account" size="lg">
      <input
        ref={inputRef}
        value={q}
        onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.max(0, Math.min(n + 1, total - 1))); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(n - 1, 0)); }
          if (e.key === 'Enter') { e.preventDefault(); go(at); }
        }}
        placeholder="Email, account id or page"
        aria-label="Email, account id or page"
        className="h-10 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] px-3 text-strong text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus:shadow-[shadow:var(--ring-focus)]"
      />
      <ul className="mt-2 -mx-1" role="listbox" aria-label="Pages and accounts">
        {places.map((p, i) => (
          <li key={p.to} role="option" aria-selected={i === at}>
            <button onMouseEnter={() => setAt(i)} onClick={() => go(i)} className={rowCls(i)}>
              <span className="flex h-5 w-5 items-center justify-center"><p.icon className="h-4 w-4 text-[var(--text-tertiary)]" strokeWidth={1.75} /></span>
              <span className="flex-1 text-strong text-[var(--text-primary)]">{p.label}</span>
              <span className="text-caption text-[var(--text-tertiary)]">Page</span>
            </button>
          </li>
        ))}
        {people.map((a, j) => {
          const i = places.length + j;
          return (
            <li key={a.id} role="option" aria-selected={i === at}>
              <button onMouseEnter={() => setAt(i)} onClick={() => go(i)} className={rowCls(i)}>
                <Avatar email={a.email} size="sm" />
                <span className="flex-1 min-w-0 truncate text-strong text-[var(--text-primary)]">{a.email}</span>
                <PlanBadge plan={a.plan} status={a.status} suspended={a.suspended} />
              </button>
            </li>
          );
        })}
        {!data && <li className="px-2.5 py-3 text-body text-[var(--text-tertiary)]">{isError ? 'Accounts could not be loaded. Close this and try again.' : 'Loading accounts…'}</li>}
        {data && total === 0 && <li className="px-2.5 py-3 text-body text-[var(--text-tertiary)]">Nothing matches “{q.trim()}”.</li>}
      </ul>
    </Modal>
  );
}
