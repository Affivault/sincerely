import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { LucideIcon } from 'lucide-react';
import { Avatar } from '../shared/Avatar';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { cn } from '../../lib/utils';

/*
 * The building blocks of the admin backend.
 *
 * Structure comes from type and rules, not from boxes: a page is a ruled
 * strip of figures and a run of sections with their headings on the page.
 * Only a table gets a frame, because a table is a thing with edges.
 */

/** A field sized by its caller; `inputCls` is the same at full width. */
export const inputBase = 'h-8 min-w-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] px-2.5 text-body text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] hover:border-[var(--border-strong)] focus:border-[var(--indigo)] focus:outline-none focus:shadow-[shadow:var(--ring-focus)] transition-[border-color,box-shadow] disabled:opacity-60';
export const inputCls = `${inputBase} w-full`;

export const errMsg = (e: any, fallback: string) => e?.response?.data?.error || fallback;

/** A block of a page: its heading on the page, then whatever it holds. */
export function Section({ id, title, icon: Icon, sub, children, className, aside, tone }: {
  id?: string; title: ReactNode; icon?: LucideIcon; sub?: ReactNode; children: ReactNode; className?: string; aside?: ReactNode; tone?: 'danger';
}) {
  return (
    <section id={id} className={cn('min-w-0 scroll-mt-[calc(var(--frame-top,52px)+20px)]', className)}>
      <header className="flex items-center gap-x-3 gap-y-1 flex-wrap min-h-[28px] mb-3">
        <h2 className={cn('inline-flex items-center gap-2 text-heading font-medium tracking-[-0.015em]', tone === 'danger' ? 'text-red-700 dark:text-red-400' : 'text-[var(--text-primary)]')}>
          {Icon && <Icon aria-hidden className={cn('h-4 w-4', tone === 'danger' ? '' : 'text-[var(--text-tertiary)]')} strokeWidth={1.75} />}
          {title}
        </h2>
        <span className="flex-1" />
        {aside}
        {sub && <p className="basis-full text-body text-[var(--text-tertiary)] max-w-[72ch]">{sub}</p>}
      </header>
      {children}
    </section>
  );
}

/**
 * The page's few numbers, on one ruled line. The grid sits a cell's padding
 * to the left and is clipped there, so however the figures wrap, each row
 * starts flush with the page and only the rules between figures show.
 */
export function Figures({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="overflow-hidden border-y border-[var(--border-subtle)]">
      <div className={cn('-ml-[17px] -mt-px grid grid-cols-2 sm:grid-cols-4 [&>*]:border-l [&>*]:border-t [&>*]:border-[var(--border-subtle)]', className)}>{children}</div>
    </div>
  );
}

export function Figure({ label, value, sub, tone, to }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string; to?: string }) {
  const body = (
    <>
      <span className="block text-body text-[var(--text-tertiary)] group-hover:text-[var(--text-primary)] transition-colors">{label}</span>
      <span className={cn('mt-2 block figure-md tabular', tone || 'text-[var(--text-primary)]')}>{value}</span>
      {sub && <span className="mt-1.5 block text-caption leading-snug text-[var(--text-tertiary)]">{sub}</span>}
    </>
  );
  return to
    ? <Link to={to} className="group block min-w-0 px-4 py-4 outline-none focus-visible:bg-[var(--bg-hover)]">{body}</Link>
    : <div className="min-w-0 px-4 py-4">{body}</div>;
}

/* ─── Tables ───────────────────────────────────────────────────────────── */

export const theadCls = 'bg-[var(--bg-muted)] text-caption text-[var(--text-tertiary)] border-b border-[var(--border-subtle)] [&>th]:h-9 [&>th]:px-3 [&>th:first-child]:pl-4 [&>th:last-child]:pr-4 [&>th]:font-medium [&>th]:whitespace-nowrap';
export const trCls = 'border-b border-[var(--border-subtle)] last:border-0 [&>td]:h-11 [&>td]:px-3 [&>td]:py-1.5 [&>td:first-child]:pl-4 [&>td:last-child]:pr-4';

/** A table in its frame, scrolling sideways inside it when the page is narrow. */
export function TableFrame({ min, children, footer }: { min?: number; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      <div className="relative overflow-x-auto">
        <table className="w-full text-left text-body" style={min ? { minWidth: min } : undefined}>{children}</table>
      </div>
      {footer && <div className="flex items-center gap-3 px-4 py-2 border-t border-[var(--border-subtle)] text-caption text-[var(--text-tertiary)]">{footer}</div>}
    </div>
  );
}

/** What a section says when it has nothing to list. */
export function Nothing({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-[var(--border-default)] px-4 py-5 text-body text-[var(--text-tertiary)]">{children}</p>;
}

/* ─── Accounts, anywhere they are named ────────────────────────────────── */

/**
 * Opens an account over the page you are on. The account lives in the
 * address (?a=), so closing it puts you back exactly where you were instead
 * of leaving you on the accounts list.
 */
export function useAccountHref() {
  const { pathname, search } = useLocation();
  return (id: string, tab?: string) => {
    const next = new URLSearchParams(search);
    next.set('a', id);
    if (tab) next.set('tab', tab); else next.delete('tab');
    return { pathname, search: `?${next}` };
  };
}

export function AccountLink({ id, tab, children, className }: { id: string; tab?: string; children: ReactNode; className?: string }) {
  const href = useAccountHref();
  return <Link to={href(id, tab)} className={className}>{children}</Link>;
}

/** An account in a table cell: its colour, its email, and a way in. */
export function AccountCell({ id, email, tab, quiet }: { id: string; email: string | null; tab?: string; quiet?: boolean }) {
  const name = email || id.slice(0, 8);
  return (
    <AccountLink id={id} tab={tab} className="group/acct inline-flex items-center gap-2 max-w-full min-w-0 align-middle">
      <Avatar email={name} size="sm" />
      <span className={cn('truncate group-hover/acct:underline underline-offset-2', quiet ? 'text-[var(--text-secondary)]' : 'text-strong text-[var(--text-primary)]')}>{name}</span>
    </AccountLink>
  );
}

/** One control: what it does on the left, the button on the right. */
export function Row({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-x-6 gap-y-2.5 py-3.5 border-b border-[var(--border-subtle)] last:border-0 flex-wrap sm:flex-nowrap">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-strong font-medium text-[var(--text-primary)]">{title}</p>
        {sub && <p className="text-body text-[var(--text-tertiary)] mt-0.5 max-w-[68ch]">{sub}</p>}
      </div>
      {children && <div className="flex items-center gap-2 shrink-0 flex-wrap max-w-full">{children}</div>}
    </div>
  );
}

/** A framed run of Rows. */
export function Rows({ children, tone }: { children: ReactNode; tone?: 'danger' }) {
  return <div className={cn('rounded-lg border px-4', tone === 'danger' ? 'border-red-500/30' : 'border-[var(--border-subtle)]')}>{children}</div>;
}

export function Banner({ tone, icon: Icon, children, action }: { tone: 'danger' | 'warn' | 'info'; icon: LucideIcon; children: ReactNode; action?: ReactNode }) {
  const [box, mark] = tone === 'danger' ? ['border-red-500/30 bg-red-500/5', 'text-red-600 dark:text-red-400']
    : tone === 'warn' ? ['border-amber-500/30 bg-amber-500/5', 'text-amber-700 dark:text-amber-400']
      : ['border-[var(--border-subtle)] bg-[var(--bg-muted)]', 'text-[var(--text-secondary)]'];
  return (
    <div role={tone === 'danger' ? 'alert' : undefined} className={cn('flex items-center gap-3 rounded-lg border px-4 py-3 flex-wrap', box)}>
      <Icon aria-hidden className={cn('h-4 w-4 shrink-0', mark)} />
      <div className="flex-1 min-w-0 text-body leading-relaxed text-[var(--text-primary)]">{children}</div>
      {action}
    </div>
  );
}

/** How much of an allowance is gone, warning as it nears the end. `progress` is for work under way, where full is good. */
export function Meter({ used, of, progress, className }: { used: number; of: number; progress?: boolean; className?: string }) {
  const pct = of > 0 ? Math.min(100, (used / of) * 100) : used > 0 ? 100 : 0;
  return (
    <span className={cn('block h-1 rounded-full bg-[var(--bg-active)] overflow-hidden', className)}>
      <span className={cn('block h-full rounded-full', !progress && pct >= 100 ? 'bg-red-500' : !progress && pct >= 80 ? 'bg-amber-500' : 'bg-[var(--indigo)]')} style={{ width: `${pct}%` }} />
    </span>
  );
}

/**
 * Turning something off for everyone. It asks why first, because the reason
 * is what the next admin reads, and the button stays shut until there is one.
 */
export function ReasonDialog({ open, onClose, title, body, confirmLabel, busy, onConfirm }: {
  open: boolean; onClose: () => void; title: string; body: string; confirmLabel: string; busy: boolean; onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  // Cleared however it closed: after a success the parent closes it, and the
  // next action must not open with the last one's reason filled in.
  useEffect(() => { if (!open) setReason(''); }, [open]);
  const close = onClose;
  const go = () => { if (reason.trim() && !busy) onConfirm(reason.trim()); };
  return (
    <Modal
      isOpen={open}
      onClose={close}
      title={title}
      description={body}
      size="sm"
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="danger" disabled={busy || !reason.trim()} onClick={go}>{busy ? 'Working…' : confirmLabel}</Button>
        </div>
      )}
    >
      <form onSubmit={(e) => { e.preventDefault(); go(); }}>
        <label className="block text-body text-[var(--text-secondary)]">
          Why, for the record
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="What happened" className={cn(inputCls, 'mt-1.5')} autoFocus />
        </label>
      </form>
    </Modal>
  );
}

/**
 * An admin action on an account: shows `success` (or what the result says),
 * shows the server's reason on failure, and refreshes every admin screen.
 */
export function useAdminAction<A, R>(fn: (arg: A) => Promise<R>, success: string | ((r: R, arg: A) => string), failure: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, arg) => {
      qc.invalidateQueries({ queryKey: ['admin'] });
      toast.success(typeof success === 'function' ? success(r, arg) : success);
    },
    onError: (e) => toast.error(errMsg(e, failure)),
  });
}
