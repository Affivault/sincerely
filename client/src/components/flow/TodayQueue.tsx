/* ═══════════════════════════════════════════════════════════════════════
   Today - the day, as one list of decisions.

   Replies waiting on you, deals going quiet, the next meeting and the one
   that just ended, the tasks due, and the moments worth writing about:
   ranked together, each with the next move prepared. It is the list on
   Home, and the same list full-screen in focus mode (/flow).

   Focus mode can be worked top to bottom by keyboard:

     j / k   move          enter   do the prepared thing
     d       done           s       not now (back tomorrow)
     o       open it        e       edit the draft
     p       peek at the person or deal behind it

   Home has no keys at all. It is a page you glance at and type elsewhere
   on, and a stray Enter there must never do anything.

   A reply is never sent from the keyboard, in either mode. Enter on a
   reply opens its draft to read; the only way out is the Send button
   under the text, and even that is held for a few seconds in the undo
   bar. Anything else with a cost - completing a task, marking a reply
   handled - goes through the undo bar too.
   ═══════════════════════════════════════════════════════════════════════ */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { CalendarClock, MailWarning, Clock, Handshake, Inbox, Keyboard, ListChecks, MessageSquareReply, RefreshCw, Send, Sparkles, Sun, Video, Waves, Zap, Maximize2 } from 'lucide-react';
import {
  DEAL_ACTION_LABEL, formatTime, type FlowItem, type FlowKind, replyIntentLabel, formatMoney } from '@lemlist/shared';
import { flowApi } from '../../api/flow.api';
import { signalsApi } from '../../api/signals.api';
import { saraApi } from '../../api/sara.api';
import { crmApi } from '../../api/crm.api';
import { replyQueueApi } from '../../api/replyQueue.api';
import { PageHeader } from '../shared/PageHeader';
import { MomentWriteDialog } from '../moments/MomentDialogs';
import { ReplyDeck } from './ReplyDeck';
import { ReplyContext, ReplySenderPicker } from './ReplySender';
import { useDeferredAction } from '../ui/UndoBar';
import { usePeek } from '../peek/usePeek';
import { DealHealthDot } from '../crm/DealHealth';
import { MeetingBrief, MeetingOutcome } from './MeetingBrief';
import { AwayCard } from './AwayCard';
import { acceptsShortcut, isControlActivation } from '../../lib/keyboard';
import { cn, formatRelativeTime, formatTimeUntil } from '../../lib/utils';
import { Avatar } from '../shared/Avatar';

/* ─── "Not now": hidden until tomorrow morning, per browser ────────────── */

const SNOOZE_KEY = 'sincerely_flow_snoozed';

function tomorrowMorning(): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d;
}

function readSnoozed(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(SNOOZE_KEY) || '{}') as Record<string, number>;
    const now = Date.now();
    return Object.fromEntries(Object.entries(raw).filter(([, until]) => until > now));
  } catch { return {}; }
}

function writeSnoozed(map: Record<string, number>) {
  try { localStorage.setItem(SNOOZE_KEY, JSON.stringify(map)); } catch { /* private mode */ }
}

const KIND_META: Record<FlowKind, { label: string; icon: typeof Inbox; tint: string; tile: string }> = {
  mailbox: { label: 'Mailboxes', icon: MailWarning, tint: 'text-rose-600 dark:text-rose-400', tile: 'bg-rose-500/[0.12] ring-rose-600/20' },
  meeting: { label: 'Meetings', icon: CalendarClock, tint: 'text-sky-600 dark:text-sky-400', tile: 'bg-sky-500/[0.12] ring-sky-600/20' },
  reply:   { label: 'Replies',  icon: MessageSquareReply, tint: 'text-[var(--indigo-text)]', tile: 'bg-[var(--indigo-subtle)] ring-[rgba(90,107,212,0.25)]' },
  deal:    { label: 'Deals',    icon: Handshake, tint: 'text-amber-600 dark:text-amber-400', tile: 'bg-amber-500/[0.14] ring-amber-600/25' },
  task:    { label: 'Tasks',    icon: ListChecks, tint: 'text-emerald-600 dark:text-emerald-400', tile: 'bg-emerald-500/[0.12] ring-emerald-600/20' },
  moment:  { label: 'Moments',  icon: Zap, tint: 'text-violet-600 dark:text-violet-400', tile: 'bg-violet-500/[0.12] ring-violet-600/20' },
};

/** How many rows Home shows before "Show all". */
const HOME_ROWS = 6;

function money(v: number, currency?: string | null): string {
  return formatMoney(v, currency);
}

function waited(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return 'just now';
  if (h < 48) return `${h}h waiting`;
  return `${Math.floor(h / 24)}d waiting`;
}

export function TodayQueue({ mode }: { mode: 'home' | 'focus' }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const offer = useDeferredAction();
  const { openPeek } = usePeek();
  const [snoozed, setSnoozed] = useState<Record<string, number>>(() => readSnoozed());
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<FlowKind | 'all'>('all');
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // The mailbox chosen for each reply, when it is not the default one.
  const [senders, setSenders] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [writing, setWriting] = useState<FlowItem | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [deck, setDeck] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['flow'],
    queryFn: flowApi.get,
    refetchInterval: 60_000,
  });

  const items = useMemo(() => (data?.items || []).filter((i) =>
    !gone.has(i.key) && !snoozed[i.key] && (filter === 'all' || i.kind === filter)), [data, gone, snoozed, filter]);

  const counts = useMemo(() => {
    const c: Record<FlowKind, number> = { mailbox: 0, meeting: 0, reply: 0, deal: 0, task: 0, moment: 0 };
    for (const i of data?.items || []) if (!gone.has(i.key) && !snoozed[i.key]) c[i.kind]++;
    return c;
  }, [data, gone, snoozed]);
  const total = counts.mailbox + counts.meeting + counts.reply + counts.deal + counts.task + counts.moment;
  const visible = mode === 'home' && !showAll ? items.slice(0, HOME_ROWS) : items;

  useEffect(() => { if (cursor >= items.length) setCursor(Math.max(0, items.length - 1)); }, [items.length, cursor]);
  const current = items[cursor];

  // Keep the selected card in view as the cursor moves - but not on first
  // paint. scrollIntoView on mount moved the browser's Tab starting point
  // into the queue, so the first Tab on the dashboard skipped "Skip to
  // content" and the whole sidebar.
  const cursorMoved = useRef(false);
  useEffect(() => {
    if (!current) return;
    if (!cursorMoved.current) { cursorMoved.current = true; return; }
    listRef.current?.querySelector(`[data-key="${CSS.escape(current.key)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const hide = useCallback((key: string) => setGone((g) => new Set(g).add(key)), []);
  const unhide = useCallback((key: string) => setGone((g) => { const n = new Set(g); n.delete(key); return n; }), []);

  const snooze = useCallback((item: FlowItem) => {
    const until = tomorrowMorning();
    const before = readSnoozed();
    const next = { ...before, [item.key]: until.getTime() };
    writeSnoozed(next);
    setSnoozed(next);
    toast.success('Back tomorrow morning');
    // The local snooze is instant; if the server refuses, put the item back
    // rather than pretend it is gone while it stays due everywhere else.
    let saved: Promise<unknown> | null = null;
    if (item.kind === 'reply' && item.reply) {
      saved = replyQueueApi.snooze(item.reply.message_id, until.toISOString(), 'Not now, from Flow');
    } else if (item.kind === 'task' && item.task) {
      saved = crmApi.updateTask(item.task.task_id, { due_date: until.toISOString() });
    }
    saved?.catch(() => {
      const current = { ...readSnoozed() };
      delete current[item.key];
      writeSnoozed(current);
      setSnoozed(current);
      toast.error("Couldn't snooze that. It's back in your list.");
    });
  }, []);

  /*
   * Send a reply - only ever from a click on Send, never from a key.
   *
   * Held in the undo bar first, so a send you regret is a send that never
   * happened. A failed send puts the row back with its draft (the undo
   * queue reports the error).
   */
  const sendReply = useCallback((item: FlowItem, text: string) => {
    const r = item.reply;
    if (!r || !text.trim()) return;
    const senderId = senders[item.key] || r.mailbox?.id || null;
    const fromEmail = senders[item.key]
      ? (qc.getQueryData<{ id: string; email_address: string }[]>(['smtp-accounts']) || []).find((a) => a.id === senderId)?.email_address
      : r.mailbox?.email;
    hide(item.key);
    setOpen((o) => (o === item.key ? null : o));
    setEditing(null);
    offer({
      id: `send:${item.key}`,
      kind: 'send',
      label: `Sending reply to ${r.contact_name || r.from_email}${fromEmail ? ` from ${fromEmail}` : ''}`,
      commit: () => saraApi.approve(r.message_id, text, senderId).then(() => {
        toast.success('Reply sent');
        qc.invalidateQueries({ queryKey: ['reply-queue'] });
      }),
      revert: () => unhide(item.key),
    });
  }, [hide, unhide, offer, qc, senders]);

  const done = useCallback((item: FlowItem) => {
    if (item.kind === 'task' && item.task) {
      hide(item.key);
      offer({
        id: item.key,
        label: 'Task completed',
        commit: () => crmApi.updateTask(item.task!.task_id, { is_done: true }).then(() => qc.invalidateQueries({ queryKey: ['crm'] })),
        revert: () => unhide(item.key),
      });
    } else if (item.kind === 'reply' && item.reply) {
      hide(item.key);
      offer({
        id: item.key,
        label: 'Marked handled',
        commit: () => flowApi.handled(item.reply!.message_id),
        revert: () => unhide(item.key),
      });
    } else if (item.kind === 'moment' && item.moment) {
      hide(item.key);
      offer({
        id: item.key,
        label: 'Moment done',
        commit: () => signalsApi.done(item.moment!.signal_id).then(() => qc.invalidateQueries({ queryKey: ['moments'] })),
        revert: () => unhide(item.key),
      });
    } else if (item.kind === 'meeting' && item.meeting?.needs_outcome) {
      setOpen(item.key);
    } else {
      // Deals and upcoming meetings are not "done" from here - just out of the way.
      snooze(item);
    }
  }, [hide, unhide, offer, qc, snooze]);

  const openItem = useCallback((item: FlowItem) => {
    if (item.mailbox) navigate(`/email-accounts?mailbox=${item.mailbox.account_id}`);
    else if (item.reply) navigate(`/inbox?message=${item.reply.message_id}`);
    else if (item.deal) navigate(`/deals/${item.deal.deal_id}`);
    else if (item.meeting?.deal_id) navigate(`/deals/${item.meeting.deal_id}`);
    else if (item.meeting) navigate('/calendar');
    else if (item.task?.deal_id) navigate(`/deals/${item.task.deal_id}`);
    else if (item.moment) navigate('/moments');
    else navigate('/tasks');
  }, [navigate]);

  const primary = useCallback((item: FlowItem) => {
    if (item.kind === 'reply' && item.reply) {
      // Never a send. With a draft, show it to be read; without one, go
      // and write it in the conversation.
      const text = drafts[item.key] ?? item.reply.draft;
      if (text && text.trim()) setOpen(item.key);
      else openItem(item);
    } else if (item.kind === 'meeting') {
      setOpen((o) => (o === item.key ? null : item.key));
    } else if (item.kind === 'task') {
      done(item);
    } else if (item.kind === 'moment' && item.moment?.contact_id) {
      setWriting(item);
    } else {
      openItem(item);
    }
  }, [drafts, openItem, done]);

  useEffect(() => {
    // Home takes no keys: see the note at the top of the file.
    if (mode === 'home') return;
    const onKey = (e: KeyboardEvent) => {
      if (!acceptsShortcut(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isControlActivation(e)) return;
      if (!current && !['r'].includes(e.key)) return;
      switch (e.key) {
        case 'j': case 'ArrowDown': e.preventDefault(); setCursor((c) => Math.min(visible.length - 1, c + 1)); break;
        case 'k': case 'ArrowUp': e.preventDefault(); setCursor((c) => Math.max(0, c - 1)); break;
        case 'Enter': e.preventDefault(); primary(current); break;
        case 'd': e.preventDefault(); done(current); break;
        case 's': e.preventDefault(); snooze(current); break;
        case 'o': e.preventDefault(); openItem(current); break;
        case 'p': {
          // Peek: who this is, without leaving the queue.
          const contact = current.reply?.contact_id || current.meeting?.contact_id || current.moment?.contact_id;
          const deal = current.deal?.deal_id || current.task?.deal_id || current.meeting?.deal_id;
          if (contact) { e.preventDefault(); openPeek('contact', contact); }
          else if (deal) { e.preventDefault(); openPeek('deal', deal); }
          break;
        }
        case 'e':
          if (current.kind === 'reply') { e.preventDefault(); setEditing(current.key); }
          break;
        case ' ':
          e.preventDefault(); setOpen((o) => (o === current.key ? null : current.key)); break;
        case 'r': e.preventDefault(); refetch(); break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, current, visible.length, primary, done, snooze, openItem, refetch, openPeek]);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const summary = isLoading ? 'Gathering your day...' : total === 0
    ? 'Nothing needs you right now.'
    : `${total} thing${total === 1 ? '' : 's'} need${total === 1 ? 's' : ''} a decision, most urgent first.`;

  const kinds = (['all', ...(counts.mailbox > 0 ? ['mailbox' as const] : []), 'reply', 'meeting', 'moment', 'deal', 'task'] as const)
    .filter((k) => k === 'all' || k === filter || counts[k] > 0);

  const chips = (
    <div className={cn('flex flex-wrap items-center', mode === 'home' ? 'gap-5' : 'gap-1.5')} role="tablist" aria-label="Show">
      {kinds.map((k) => {
        const n = k === 'all' ? total : counts[k];
        const Icon = k === 'all' ? Waves : KIND_META[k].icon;
        return (
          <button
            key={k}
            role="tab"
            aria-selected={filter === k}
            onClick={() => { setFilter(k); setCursor(0); }}
            className={cn(
              'inline-flex items-center gap-1.5 font-medium transition-colors',
              mode === 'home'
                ? cn('relative h-9 px-0.5 text-strong', filter === k
                    ? 'text-[var(--text-primary)] after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-[var(--text-primary)]'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')
                : cn('h-8 rounded-md border px-3 text-body', filter === k
                    ? 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'),
            )}
          >
            {mode !== 'home' && <Icon className={cn('h-3.5 w-3.5', k === 'all' ? 'opacity-70' : KIND_META[k].tint)} />}
            {k === 'all' ? 'Everything' : KIND_META[k].label}
            <span className="tabular text-caption text-[var(--text-tertiary)]">{n}</span>
          </button>
        );
      })}
    </div>
  );

  const body = isLoading ? (
    <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]" aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-4">
          <div className="skeleton h-8 w-8 rounded-full" />
          <div className="flex-1 space-y-2"><div className="skeleton h-3 w-1/3 rounded" /><div className="skeleton h-3 w-2/3 rounded" /></div>
        </div>
      ))}
    </div>
  ) : isError ? (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center">
      <p className="text-body text-[var(--text-secondary)]">Today's list could not be loaded.</p>
      <button onClick={() => refetch()} className="mt-2 text-body font-medium text-[var(--indigo-text)] hover:underline">Try again</button>
    </div>
  ) : items.length === 0 ? (
    <div className={cn('flex flex-col items-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 text-center', mode === 'home' ? 'py-10' : 'py-16')} data-today-clear>
      <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-muted)]">
        <Sun className="h-5 w-5 text-amber-600 dark:text-amber-400" strokeWidth={1.7} />
      </span>
      <p className="text-strong font-semibold text-[var(--text-primary)]">
        {filter === 'all' ? "You're done for today." : `No ${KIND_META[filter].label.toLowerCase()} need you.`}
      </p>
      <p className="mt-1 max-w-sm text-body text-[var(--text-tertiary)]">
        New replies, meetings, moments and deals that need a nudge land here as they happen.
      </p>
      <div className="mt-4 flex gap-2">
        <button onClick={() => navigate('/prospector')} className="h-8 px-3 rounded-lg border border-[var(--border-default)] text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Find new leads</button>
        <button onClick={() => navigate('/deals')} className="h-8 px-3 rounded-lg border border-[var(--border-default)] text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Review pipeline</button>
      </div>
    </div>
  ) : (
    // One list, not a pile of cards: rows share a sheet and are told apart
    // by a hairline, the way an inbox is - which is what this is.
    <div ref={listRef} className={cn(
      'divide-y divide-[var(--border-subtle)]',
      mode === 'home'
        ? 'border-b border-[var(--border-subtle)]'
        : 'overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]',
    )}>
      {visible.map((item, i) => (
        <FlowCard
          key={item.key}
          item={item}
          selected={i === cursor}
          expanded={open === item.key || (i === cursor && item.kind === 'reply' && !!(item.reply?.draft))}
          draft={drafts[item.key] ?? item.reply?.draft ?? ''}
          sender={senders[item.key] || null}
          onSender={(id) => setSenders((m) => ({ ...m, [item.key]: id }))}
          editing={editing === item.key}
          showKeys={mode === 'focus'}
          home={mode === 'home'}
          onSelect={() => setCursor(i)}
          onDraft={(t) => setDrafts((d) => ({ ...d, [item.key]: t }))}
          onEditDone={() => setEditing(null)}
          onPrimary={() => primary(item)}
          onSend={() => sendReply(item, drafts[item.key] ?? item.reply?.draft ?? '')}
          onDone={() => done(item)}
          onSnooze={() => snooze(item)}
          onOpen={() => openItem(item)}
          onToggle={() => setOpen((o) => (o === item.key ? null : item.key))}
          onOutcomeSaved={() => hide(item.key)}
        />
      ))}
      {mode === 'home' && items.length > HOME_ROWS && (
        <button
          onClick={() => setShowAll((v) => !v)}
          className="w-full py-2.5 text-caption font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)] transition-colors"
          data-today-more
        >
          {showAll ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </div>
  );

  const dialog = writing?.moment?.contact_id ? (
    <MomentWriteDialog
      moment={{ id: writing.moment.signal_id, headline: writing.moment.headline, opener: writing.moment.opener }}
      to={{ id: writing.moment.contact_id, name: writing.moment.contact_name, email: writing.moment.contact_email || '', title: null }}
      onClose={() => setWriting(null)}
      onSent={() => { hide(writing.key); setWriting(null); qc.invalidateQueries({ queryKey: ['moments'] }); }}
    />
  ) : null;

  const replies = items.filter((i) => i.kind === 'reply' && i.reply);
  const deckView = deck ? (
    <ReplyDeck
      items={replies}
      senders={senders}
      onSender={(item, id) => setSenders((m) => ({ ...m, [item.key]: id }))}
      onSend={(item, text) => sendReply(item, text)}
      onSnooze={(item) => snooze(item)}
      onOpen={(item) => { setDeck(false); openItem(item); }}
      onClose={() => setDeck(false)}
    />
  ) : null;
  // On a phone, replies one at a time beat a long list of small buttons.
  const deckButton = replies.length > 0 ? (
    <button
      onClick={() => setDeck(true)}
      className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--indigo)] py-2.5 text-body font-semibold text-[var(--on-indigo)] md:hidden"
      data-open-deck
    >
      Go through {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
    </button>
  ) : null;

  if (mode === 'home') {
    return (
      <section className="space-y-2" data-today>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <h2 className="home-h2">Waiting on you</h2>
            <p className="mt-0.5 truncate text-body text-[var(--text-tertiary)]">{summary}</p>
          </div>
          <Link to="/flow" className="inline-flex items-center gap-1.5 text-body font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]" title="The same list, full screen, with keyboard shortcuts">
            <Maximize2 className="h-3.5 w-3.5" /> Focus mode
          </Link>
        </div>
        {deckButton}
        <div>
          {total > 0 && <div className="border-b border-[var(--border-subtle)]">{chips}</div>}
          {body}
        </div>
        {dialog}
        {deckView}
      </section>
    );
  }

  return (
    <>
      <PageHeader
        contentClassName="mx-auto max-w-4xl"
        icon={Waves}
        title="Focus"
        description={`${greeting}. ${summary}`}
        actions={
          <button
            onClick={() => refetch()}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            title="Refresh (r)"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} /> Refresh
          </button>
        }
      />

      <div className="mx-auto max-w-4xl">
        <AwayCard />
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {chips}
          <span className="ml-auto hidden items-center gap-1.5 text-caption text-[var(--text-tertiary)] md:inline-flex">
            <Keyboard className="h-3.5 w-3.5" />
            <kbd>j</kbd>/<kbd>k</kbd> move · <kbd>enter</kbd> do it · <kbd>d</kbd> done · <kbd>s</kbd> tomorrow · <kbd>p</kbd> peek · <kbd>o</kbd> open · replies only send by click
          </span>
        </div>
        <div className="mb-3">{deckButton}</div>
        {body}
        {dialog}
        {deckView}
      </div>
    </>
  );
}

/**
 * A key hint, on the card the keys act on and nowhere else.
 *
 * Every card carried all of them, so a queue of ten said "Tomorrow s,
 * Handled d, enter" ten times over - the page read as a keyboard legend.
 * The keys only ever apply to the selected card, so that is where they show.
 */
function Kbd({ children, on }: { children: React.ReactNode; on: boolean }) {
  if (!on) return null;
  return <kbd className="ml-1 hidden rounded border border-current/20 px-1 text-micro opacity-60 md:inline">{children}</kbd>;
}

/* The second-choice actions stay out of the way until the card is chosen or
   pointed at - but only where a pointer can hover. On a touch screen there
   is no hover to reveal them, so they are always shown. */
const QUIET_UNTIL_CHOSEN = '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100';

function FlowCard({
  item, selected, expanded, draft, editing, showKeys, sender, onSender, home,
  onSelect, onDraft, onEditDone, onPrimary, onSend, onDone, onSnooze, onOpen, onToggle, onOutcomeSaved,
}: {
  item: FlowItem; selected: boolean; expanded: boolean; draft: string; editing: boolean;
  /** The mailbox chosen to send a reply from, when not the default. */
  sender: string | null; onSender: (id: string) => void;
  /** Key hints only where the keys work: focus mode, not Home. */
  showKeys: boolean;
  /** On Home: the person's own words set like a letter, Relay's next step under them. */
  home?: boolean;
  onSelect: () => void; onDraft: (t: string) => void; onEditDone: () => void;
  onPrimary: () => void; onSend: () => void; onDone: () => void; onSnooze: () => void; onOpen: () => void; onToggle: () => void;
  onOutcomeSaved: () => void;
}) {
  const keys = selected && showKeys;
  const meta = KIND_META[item.kind];
  const Icon = meta.icon;

  let title = '';
  let sub: React.ReactNode = null;
  let primaryLabel = 'Open';
  let doneLabel = 'Done';

  if (item.reply) {
    const r = item.reply;
    title = r.contact_name || r.from_email;
    // What they said, not the subject line every reply in a thread shares.
    sub = r.snippet ? <span title={r.subject || undefined}>{r.snippet}</span> : <span>{r.subject || '(no subject)'}</span>;
    // The row never sends. It shows the draft; Send sits under the text.
    primaryLabel = draft.trim() ? 'Review reply' : 'Write reply';
    doneLabel = 'Handled';
  } else if (item.deal) {
    const d = item.deal;
    title = d.title;
    sub = <>{d.company ? `${d.company} · ` : ''}{money(d.value, d.currency)} · {item.why}</>;
    primaryLabel = DEAL_ACTION_LABEL[d.health.next_action] || 'Open deal';
    doneLabel = 'Tomorrow';
  } else if (item.meeting) {
    const m = item.meeting;
    title = m.title;
    sub = m.needs_outcome
      ? <>Ended {formatRelativeTime(m.ends_at || m.starts_at)}{m.contact_name ? ` · with ${m.contact_name}` : ''}</>
      : <>{formatTime(m.starts_at)} · {formatTimeUntil(m.starts_at)}{m.contact_name ? ` · with ${m.contact_name}` : ''}</>;
    primaryLabel = m.needs_outcome ? 'Log outcome' : expanded ? 'Hide brief' : 'Prep';
    doneLabel = m.needs_outcome ? 'Log outcome' : 'Tomorrow';
  } else if (item.mailbox) {
    const mb = item.mailbox;
    title = mb.email_address;
    sub = <><span className="font-medium text-rose-600 dark:text-rose-400">{mb.broken === 'sending' ? 'Sign-in refused' : 'Not receiving'}</span> · {mb.reason}</>;
    primaryLabel = mb.broken === 'sending' ? 'Reconnect' : 'Fix it';
    doneLabel = 'Tomorrow';
  } else if (item.moment) {
    const m = item.moment;
    title = m.headline;
    sub = <>{m.contact_name ? `Write to ${m.contact_name} · ` : m.company ? `${m.company} · ` : ''}{m.detail || ''}</>;
    primaryLabel = m.contact_id ? 'Write email' : 'Open';
    doneLabel = 'Done';
  } else if (item.task) {
    const t = item.task;
    title = t.title;
    sub = <>{t.overdue ? 'Overdue' : 'Due today'}{t.due_date ? ` · ${formatRelativeTime(t.due_date)}` : ''}{t.contact_name ? ` · ${t.contact_name}` : ''}</>;
    primaryLabel = 'Complete';
  }

  const urgent = item.rank >= 85;

  return (
    <div
      data-key={item.key}
      onClick={onSelect}
      // Tabbing into a card's buttons selects it too, so the keyboard path
      // to "this is the row I am on" is the same as the mouse's click.
      onFocus={onSelect}
      className={cn(
        'group relative transition-colors duration-100',
        home ? '' : selected ? 'bg-[var(--bg-muted)]' : 'hover:bg-[var(--bg-muted)]',
      )}
    >
      <div className={cn('flex items-start gap-3.5', home ? 'py-4' : 'px-4 py-3.5')}>
        {/* The selected row is marked in the margin, the way a reader
            marks the line they are on - an ink rule, not a glowing ring. */}
        {selected && !home && <span aria-hidden className="absolute left-0 top-0 bottom-0 w-[2px] bg-[var(--pen)]" />}
        {/* A reply is a person, so it leads with them; everything else
            leads with what kind of thing it is. */}
        {item.reply ? (
          <Avatar name={item.reply.contact_name} email={item.reply.from_email} size="lg" className="mt-px" />
        ) : (
          <span className={cn('mt-px flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl ring-1 ring-inset', meta.tile, meta.tint)}>
            <Icon className="h-4 w-4" strokeWidth={1.8} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-body font-semibold text-[var(--text-primary)]">{title}</span>
            {item.reply?.contact_name && item.reply.company && <span className="-ml-1 truncate text-body text-[var(--text-tertiary)]">· {item.reply.company}</span>}
            {item.reply?.intent && (
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-micro font-medium text-[var(--text-secondary)]">
                {replyIntentLabel(item.reply.intent)}
              </span>
            )}
            {item.deal && <DealHealthDot health={item.deal.health} withScore />}
            {item.reply && (
              <span className={cn('inline-flex items-center gap-1 text-micro', urgent ? 'font-semibold text-rose-600 dark:text-rose-400' : 'text-[var(--text-tertiary)]')}>
                <Clock className="h-3 w-3" />{waited(item.reply.waited_ms)}
              </span>
            )}
            {item.meeting?.conferencing_url && !item.meeting.needs_outcome && (
              <a
                href={item.meeting.conferencing_url}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex min-h-6 items-center gap-1 text-micro font-semibold text-[var(--indigo-text)] hover:underline"
              >
                <Video className="h-3 w-3" /> Join
              </a>
            )}
          </div>
          {home && item.reply ? (
            <p className="said mt-1 line-clamp-2 max-w-[60ch]" data-said>{sub}</p>
          ) : (
            <p className="mt-1 line-clamp-2 max-w-[62ch] text-body leading-relaxed text-[var(--text-secondary)]">{sub}</p>
          )}
          {home && item.reply?.next_step && !expanded && (
            <p className="relay-line mt-1.5" data-relay-next>
              <Sparkles aria-hidden className="h-3 w-3 flex-shrink-0 translate-y-0.5 text-[var(--indigo-text)]" />
              <b>Relay</b>{item.reply.next_step}
            </p>
          )}
          {/* Which email this answers: the campaign, the thread, our mailbox. */}
          {item.reply && <div className="mt-1"><ReplyContext reply={item.reply} /></div>}
        </div>
        <div className="flex flex-shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
          <button
            onClick={onSnooze}
            className={cn('hidden h-8 px-2.5 rounded-lg text-caption font-medium text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:inline-flex sm:items-center transition-opacity', !selected && QUIET_UNTIL_CHOSEN)}
            title="Not now - back tomorrow morning (s)"
          >
            Tomorrow<Kbd on={keys}>s</Kbd>
          </button>
          {item.kind !== 'deal' && item.kind !== 'mailbox' && !(item.meeting && !item.meeting.needs_outcome) && item.kind !== 'task' && (
            <button
              onClick={onDone}
              className={cn('hidden h-8 px-2.5 rounded-lg text-caption font-medium text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:inline-flex sm:items-center transition-opacity', !selected && QUIET_UNTIL_CHOSEN)}
              title={item.kind === 'reply' ? 'Dealt with elsewhere - nobody is waiting (d)' : `${doneLabel} (d)`}
            >
              {doneLabel}<Kbd on={keys}>d</Kbd>
            </button>
          )}
          {/* An open draft has its own Send button right under it, so the
              row's button would only repeat it - and invite a send of text
              nobody has read. */}
          {!(item.reply && expanded && draft.trim()) && (
          <button
            onClick={onPrimary}
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-caption font-medium transition-colors disabled:opacity-60',
              // One filled action on the list at a time: the row you are on.
              // Six identical blue buttons stacked down a page is a wall,
              // and it says every row is the most important one.
              selected
                ? 'bg-[var(--indigo)] text-[var(--on-indigo)] hover:bg-[var(--indigo-hover)]'
                : 'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]',
            )}
          >
            {primaryLabel}<Kbd on={keys}>enter</Kbd>
          </button>
          )}
        </div>
      </div>

      {item.reply && expanded && (
        <div className="border-t border-[var(--border-subtle)] px-3.5 pb-3.5 pt-3" onClick={(e) => e.stopPropagation()}>
          {item.reply.replied_to && (
            <p className="mb-2 line-clamp-2 border-l-2 border-[var(--border-default)] pl-2 text-caption text-[var(--text-tertiary)]" title="The email of ours they were answering">
              <span className="font-medium text-[var(--text-secondary)]">They were answering: </span>{item.reply.replied_to}
            </p>
          )}
          {(item.reply.summary || item.reply.next_step) && (
            <p className="mb-2 text-caption text-[var(--text-secondary)]" data-relay-read>
              <span className="font-medium">Relay's read: </span>
              {item.reply.summary}{item.reply.summary && item.reply.next_step ? ' ' : ''}
              {item.reply.next_step && <span className="text-[var(--text-tertiary)]">Next: {item.reply.next_step}</span>}
            </p>
          )}
          <p className="mb-1.5 flex items-center gap-1.5 text-caption font-medium text-[var(--text-tertiary)]">
            <Sparkles className="h-3 w-3" /> Relay's draft
            <span className="font-normal">- read it, edit it, then press Send</span>
          </p>
          <textarea
            aria-label="Reply draft"
            value={draft}
            onChange={(e) => onDraft(e.target.value)}
            onBlur={onEditDone}
            autoFocus={editing}
            rows={Math.min(10, Math.max(3, draft.split('\n').length + 1))}
            // No key sends this. Enter is a new line, and so is Cmd/Ctrl+Enter.
            onKeyDown={(e) => {
              if (e.key === 'Escape') { (e.target as HTMLTextAreaElement).blur(); }
            }}
            className="w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-body text-[var(--text-primary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-2 focus:ring-[var(--indigo-subtle)]"
          />
          <div className="mt-2">
            <ReplySenderPicker reply={item.reply} value={sender} onChange={onSender} id={`sender-${item.reply.message_id}`} />
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-caption text-[var(--text-tertiary)]">
            <button onClick={onOpen} className="inline-flex min-h-6 items-center font-medium text-[var(--indigo-text)] hover:underline">Open the conversation</button>
            <div className="flex items-center gap-2.5">
              <span className="hidden sm:inline">You get a few seconds to undo</span>
              <button
                onClick={onSend}
                disabled={!draft.trim() || !(sender || item.reply.mailbox)}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--indigo)] px-3 text-caption font-medium text-[var(--on-indigo)] transition-colors hover:bg-[var(--indigo-hover)] disabled:opacity-50"
                data-send-reply
              >
                Send reply
              </button>
            </div>
          </div>
        </div>
      )}

      {item.meeting && expanded && (
        <div className="border-t border-[var(--border-subtle)] px-3.5 pb-3.5 pt-3" onClick={(e) => e.stopPropagation()}>
          {item.meeting.needs_outcome
            ? <MeetingOutcome eventId={item.meeting.event_id} onDone={onOutcomeSaved} />
            : <MeetingBrief eventId={item.meeting.event_id} />}
        </div>
      )}

      {item.deal && expanded && (
        <div className="border-t border-[var(--border-subtle)] px-3.5 pb-3.5 pt-3">
          <ul className="space-y-1">
            {item.deal.health.reasons.map((r, i) => (
              <li key={i} className={cn('text-caption', r.impact < 0 ? 'text-[var(--text-secondary)]' : 'text-emerald-600 dark:text-emerald-400')}>
                {r.impact < 0 ? '−' : '+'} {r.text}
              </li>
            ))}
          </ul>
        </div>
      )}

      {selected && item.kind !== 'reply' && !expanded && (item.meeting || item.deal) && (
        <button
          onClick={(e) => { e.stopPropagation(); onToggle(); }}
          className="min-h-6 w-full border-t border-[var(--border-subtle)] py-1.5 text-caption text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
        >
          {item.meeting ? (item.meeting.needs_outcome ? 'Log how it went' : 'Show the brief') : 'Why is this here?'} <Kbd on={keys}>space</Kbd>
        </button>
      )}
    </div>
  );
}
