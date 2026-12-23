import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowDown, ArrowUp, Ban, Check, Copy, CreditCard, ExternalLink, Mail, PauseCircle, RefreshCw, X } from 'lucide-react';
import { PLANS, formatCredits, formatDate, formatDateTime, isUnlimited, type AdminAccountDetail, type PlanId } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Avatar } from '../shared/Avatar';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { openModals } from '../ui/Modal';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { isTypingTarget } from '../../lib/keyboard';
import { startViewAs } from '../../lib/viewAs';
import { cn } from '../../lib/utils';
import { AccountBilling } from './AccountBilling';
import { AccountCredits } from './AccountCredits';
import { AccountControls } from './AccountControls';
import { Banner, Section, Figure, errMsg, inputCls, useAdminAction, Figures, Meter, TableFrame, theadCls, trCls } from './adminUi';
import { PlanBadge, describeAudit, moneyTone, monthLabel, relTime, usd } from './adminFormat';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'billing', label: 'Billing' },
  { id: 'credits', label: 'Credits' },
  { id: 'account', label: 'Account' },
  { id: 'history', label: 'History' },
] as const;
type Tab = typeof TABS[number]['id'];

const stepCls = 'h-8 w-8 inline-flex items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:pointer-events-none';
const limitLabel = (n: number) => (isUnlimited(n) ? 'unlimited' : n.toLocaleString());

/*
 * One account in full, sliding in over whatever page it was opened from so
 * that page keeps its place. Opened from the list, J and K step through it: who they are and the quick actions on top, then a tab each for
 * the overview, billing, credits, the account itself and its history.
 */
export function AccountPanel({ id, order = [], onStep, onClose }: { id: string; order?: string[]; onStep?: (id: string) => void; onClose: () => void }) {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'overview') as Tab;
  const setTab = (t: Tab) => { const next = new URLSearchParams(params); if (t === 'overview') next.delete('tab'); else next.set('tab', t); setParams(next, { replace: true }); };

  const panelRef = useRef<HTMLDivElement>(null);
  const identity = useRef({});
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const isTopmost = useCallback(() => openModals[openModals.length - 1] === identity.current, []);
  useFocusTrap(panelRef, true, { topmost: isTopmost });

  const at = order.indexOf(id);
  const prev = at > 0 ? order[at - 1] : undefined;
  const next = at >= 0 ? order[at + 1] : undefined;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target) || !isTopmost()) return;
      const to = e.key === 'j' ? next : e.key === 'k' ? prev : undefined;
      if (to && onStep) { e.preventDefault(); onStep(to); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [prev, next, onStep, isTopmost]);

  // On the shared overlay stack, so Escape in a dialog opened from here closes only that dialog.
  useEffect(() => {
    const self = identity.current;
    openModals.push(self);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && openModals[openModals.length - 1] === self) onCloseRef.current(); };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      const at = openModals.lastIndexOf(self);
      if (at !== -1) openModals.splice(at, 1);
      document.body.style.overflow = overflow;
    };
  }, []);

  const { data, isLoading, isError, error } = useQuery({ queryKey: ['admin', 'account', id], queryFn: () => adminApi.account(id) });

  return createPortal(
    <div className="fixed inset-0 z-[57]">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-[1px] animate-[fadeIn_120ms_ease-out]" onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={data ? `Account ${data.account.email}` : 'Account'}
        tabIndex={-1}
        className="absolute inset-y-0 right-0 w-full sm:w-[min(920px,94vw)] bg-[var(--bg-surface)] shadow-xl focus-visible:shadow-xl flex flex-col outline-none animate-[slideInRight_160ms_ease-out]"
      >
        {isLoading ? (
          <div className="flex-1 flex items-center justify-center"><Spinner size="lg" /></div>
        ) : isError || !data ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-body text-[var(--text-tertiary)]">{errMsg(error, 'This account could not be loaded.')}</p>
            <Button variant="secondary" onClick={onClose}>Close</Button>
          </div>
        ) : (
          <>
            <PanelHeader id={id} data={data} onClose={onClose} step={at >= 0 && onStep ? { at: at + 1, of: order.length, prev: prev ? () => onStep(prev) : undefined, next: next ? () => onStep(next) : undefined } : undefined} />
            <nav aria-label="Account sections" className="flex gap-5 px-4 sm:px-7 border-b border-[var(--border-subtle)] overflow-x-auto scrollbar-none shrink-0">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  aria-current={tab === t.id ? 'page' : undefined}
                  className={cn(
                    'shrink-0 h-10 text-strong border-b-2 -mb-px transition-colors',
                    tab === t.id
                      ? 'border-[var(--text-primary)] font-medium text-[var(--text-primary)]'
                      : 'border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {t.label}
                </button>
              ))}
            </nav>
            <div className="flex-1 overflow-y-auto px-4 sm:px-7 py-6">
              {tab === 'overview' && <OverviewTab id={id} data={data} />}
              {tab === 'billing' && <AccountBilling id={id} data={data} />}
              {tab === 'credits' && <AccountCredits id={id} data={data} />}
              {tab === 'account' && <AccountControls id={id} data={data} onDeleted={onClose} />}
              {tab === 'history' && <HistoryTab data={data} />}
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

interface Step { at: number; of: number; prev?: () => void; next?: () => void }

function PanelHeader({ id, data, onClose, step }: { id: string; data: AdminAccountDetail; onClose: () => void; step?: Step }) {
  const { account: a, subscription: sub } = data;
  const [copied, setCopied] = useState(false);
  const syncMut = useAdminAction(() => adminApi.syncStripe(id), 'Synced from Stripe.', 'Stripe could not be reached.');
  const viewMut = useAdminAction(() => adminApi.viewAs(id), 'Opened in a new tab, read-only for 30 minutes.', 'Could not open their view.');

  const copyId = async () => {
    try { await navigator.clipboard.writeText(a.id); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };

  return (
    <header className="shrink-0 px-4 sm:px-7 pt-5 pb-4">
      <div className="flex items-start gap-3">
        <Avatar email={a.email} size="xl" />
        <div className="min-w-0 flex-1">
          <h2 className="page-title truncate">{a.email}</h2>
          <div className="mt-1 flex items-center gap-x-3 gap-y-1 flex-wrap text-body text-[var(--text-tertiary)]">
            <PlanBadge plan={a.plan} status={a.status} suspended={a.suspended} />
            {a.effective_plan !== a.plan && a.plan !== 'lifetime' && <span>runs as {PLANS[a.effective_plan as PlanId]?.name || a.effective_plan}</span>}
            <span>Joined {formatDate(new Date(a.created_at))}</span>
            <span>Seen {relTime(a.last_sign_in_at).toLowerCase()}</span>
            {!a.email_confirmed && <span className="text-amber-700 dark:text-amber-400">Email not confirmed</span>}
            <button onClick={copyId} className="inline-flex items-center gap-1 font-mono hover:text-[var(--text-primary)]" aria-label="Copy account id">
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}{a.id.slice(0, 8)}
            </button>
          </div>
        </div>
        {step && (
          <div className="hidden sm:flex items-center gap-0.5 text-body text-[var(--text-tertiary)]">
            <span className="mr-1.5 tabular">{step.at} of {step.of.toLocaleString()}</span>
            <button onClick={step.prev} disabled={!step.prev} aria-label="Previous account" title="Previous account (K)" className={stepCls}><ArrowUp className="h-4 w-4" /></button>
            <button onClick={step.next} disabled={!step.next} aria-label="Next account" title="Next account (J)" className={stepCls}><ArrowDown className="h-4 w-4" /></button>
          </div>
        )}
        <button onClick={onClose} aria-label="Close" className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-4 flex items-center gap-2 flex-wrap">
        <Button variant="secondary" disabled={viewMut.isPending} onClick={() => viewMut.mutate(undefined, { onSuccess: (r) => startViewAs(r) })}>
          View as them
        </Button>
        {sub?.stripe_customer_id && (
          <>
            <Button variant="ghost" disabled={syncMut.isPending} onClick={() => syncMut.mutate(undefined)}>
              <RefreshCw className={cn('h-3.5 w-3.5', syncMut.isPending && 'animate-spin')} /> Sync from Stripe
            </Button>
            <a href={`https://dashboard.stripe.com/customers/${sub.stripe_customer_id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 h-8 px-3 rounded-md text-strong font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
              <CreditCard className="h-3.5 w-3.5" /> Stripe <ExternalLink className="h-3 w-3" />
            </a>
          </>
        )}
        <a href={`mailto:${a.email}`} className="inline-flex items-center gap-1 h-8 px-3 rounded-md text-strong font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
          <Mail className="h-3.5 w-3.5" /> Email
        </a>
      </div>
    </header>
  );
}

function OverviewTab({ id, data }: { id: string; data: AdminAccountDetail }) {
  const { account: a, credits, emails, totals, controls, stripe } = data;
  const [note, setNote] = useState(controls.note || '');
  const savedNote = controls.note || '';
  useEffect(() => { setNote(savedNote); }, [savedNote]);
  const noteMut = useAdminAction(() => adminApi.setNote(id, note), 'Note saved.', 'The note could not be saved.');

  return (
    <div className="flex flex-col gap-8">
      <div className="space-y-2 empty:hidden">
      {a.suspended && (
        <Banner tone="danger" icon={Ban}>
          Suspended {controls.suspended_at ? relTime(controls.suspended_at).toLowerCase() : ''}{controls.suspended_reason ? ` (${controls.suspended_reason.replace(/[.\s]+$/, '')})` : ''}. They cannot sign in, and nothing of theirs runs.
        </Banner>
      )}
      {controls.sending_paused_at && <Banner tone="warn" icon={PauseCircle}>Sending is on hold since {formatDateTime(controls.sending_paused_at)}. Lift it under Account.</Banner>}
      {a.status === 'past_due' && <Banner tone="danger" icon={CreditCard}>Their last payment failed. Stripe is retrying; until it succeeds they run as Free.</Banner>}
      {stripe?.cancel_at_period_end && <Banner tone="warn" icon={CreditCard}>Cancelling: they drop to Free on {formatDate(new Date(stripe.cancel_at || stripe.current_period_end || Date.now()))}.</Banner>}
      {!data.controls_ready && <Banner tone="warn" icon={AlertTriangle}>Run database migration 101 to turn on suspension, the private note and this account’s history.</Banner>}

      </div>

      <Figures className="grid-cols-2 sm:grid-cols-3 lg:grid-cols-3">
        <Figure
          label="Credits this month"
          value={<>{formatCredits(credits.used)} <span className="text-body font-normal text-[var(--text-tertiary)]">/ {formatCredits(credits.allowance)}</span></>}
          sub={<>
            <Meter used={credits.used} of={credits.allowance} className="my-1.5" />
            {formatCredits(credits.remaining)} left{credits.bonus > 0 ? `, ${formatCredits(credits.bonus)} bonus` : ''}
          </>}
        />
        <Figure label="Profit this month" value={usd(a.profit_usd)} tone={moneyTone(a.profit_usd)} sub={`${usd(a.revenue_usd)} paid, ${usd(a.cost_usd)} cost`} />
        <Figure label="Lifetime profit" value={usd(totals.lifetime_profit_usd)} tone={moneyTone(totals.lifetime_profit_usd)} sub={`${usd(totals.lifetime_revenue_usd)} paid, ${usd(totals.lifetime_cost_usd)} Icypeas`} />
        <Figure label="Emails this month" value={emails.sent.toLocaleString()} sub={`of ${limitLabel(emails.limit)}`} />
        <Figure label="Inboxes" value={emails.inboxes.toLocaleString()} sub={`of ${limitLabel(emails.inbox_limit)}`} />
        <Figure label="On the platform" value={data.resources.contacts.toLocaleString()} sub={`contacts, ${data.resources.campaigns} campaigns, ${data.resources.domains} domains`} />
      </Figures>

      <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_300px] gap-x-8 gap-y-8 items-start">
        <Section title="Last six months">
          <TableFrame min={480}>
              <thead>
                <tr className={theadCls}>
                  <th>Month</th>
                  <th className="text-right">Credits</th>
                  <th className="text-right">Cost</th>
                  <th className="text-right">Paid</th>
                  <th className="text-right">Profit</th>
                </tr>
              </thead>
              <tbody>
                {data.months.map((m) => (
                  <tr key={m.month} className={trCls}>
                    <td className="text-[var(--text-primary)]">{monthLabel(m.month)}</td>
                    <td className="text-right tabular">{formatCredits(m.credits_used)}</td>
                    <td className="text-right tabular text-[var(--text-secondary)]">{usd(m.cost_usd)}</td>
                    <td className="text-right tabular text-[var(--text-secondary)]">{usd(m.revenue_usd)}</td>
                    <td className={cn('text-right tabular font-medium', moneyTone(m.profit_usd))}>{usd(m.profit_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </TableFrame>
        </Section>

        <Section title="Private note" aside={<span className="text-caption text-[var(--text-tertiary)]">Only admins see it</span>}>
          <textarea
            value={note} onChange={(e) => setNote(e.target.value)} maxLength={5000} rows={6}
            placeholder="Deal terms, who they are, what they asked for…"
            aria-label="Private note"
            disabled={!data.controls_ready}
            className={cn(inputCls, 'h-auto py-2 resize-y')}
          />
          <Button size="sm" variant="secondary" className="mt-2 w-full" disabled={!data.controls_ready || note === savedNote || noteMut.isPending} onClick={() => noteMut.mutate(undefined)}>
            {noteMut.isPending ? 'Saving…' : 'Save note'}
          </Button>
        </Section>
      </div>
    </div>
  );
}

function HistoryTab({ data }: { data: AdminAccountDetail }) {
  return (
    <Section title="Changes made from the admin backend">
      {data.audit.length === 0 ? (
        <p className="text-body text-[var(--text-tertiary)]">No changes made from here yet.</p>
      ) : (
        <ol className="relative border-l border-[var(--border-subtle)] ml-1.5 space-y-5">
          {data.audit.map((e) => (
            <li key={e.id} className="pl-4">
              <span className="absolute -left-[4.5px] mt-1.5 h-2 w-2 rounded-full bg-[var(--border-strong)] ring-4 ring-[var(--bg-surface)]" aria-hidden />
              <p className="text-strong text-[var(--text-primary)]">{describeAudit(e)}</p>
              <p className="mt-0.5 text-body text-[var(--text-tertiary)]">{formatDateTime(e.created_at)} by {e.actor_email}</p>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}
