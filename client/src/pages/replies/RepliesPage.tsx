import { usePeek } from '../../components/peek/usePeek';
import { useMemo, useState } from 'react';
import { usePopover } from '../../hooks/usePopover';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlarmClock,
  MessageSquare, Clock, AlertTriangle, Hand, Inbox, CheckCircle2,
  CalendarClock, Banknote, ChevronRight, Info, Undo2, Eye } from 'lucide-react';
import { PageHeader } from '../../components/shared/PageHeader';
import { AsyncPanel } from '../../components/ui/AsyncPanel';
import { replyQueueApi, type QueuedReply, type QueueFilter } from '../../api/replyQueue.api';
import { cn } from '../../lib/utils';
import { replyStateLabel, waitLabel, type ReplyUrgency, replyIntentLabel, formatMoney } from '@lemlist/shared';
import { keepPrevious } from '../../lib/listQuery';

/* ═══════════════════════════════════════════════════════════════════════
   What you owe people, hardest first.

   Forty replies land, three matter, and the three get lost. That is where
   cold outreach actually leaks money, and it was the one part of the loop
   this app had nothing for: a reply could be classified and triaged, but
   nothing said how long somebody had been waiting or what to do first.

   This is deliberately not another tab in the unibox. Reading mail and
   working a queue are different jobs - one is "show me my mail", the
   other is "what do I owe, and what is late". Every row opens the real
   thread in the unibox, so it is one place to decide and one place to
   act rather than two places doing the same thing.

   The ordering is the feature. It comes from shared/reply-queue, where
   intent leads, what is at stake follows, and lateness is a tiebreak
   rather than the sort key - rank on age alone and the top of the queue
   is permanently held by the oldest thing nobody was ever going to
   convert, which teaches people to ignore the top of the queue.
   ═══════════════════════════════════════════════════════════════════════ */

const URGENCY: Record<ReplyUrgency, { dot: string; text: string; chip: string }> = {
  overdue:    { dot: 'bg-rose-500',  text: 'text-rose-600 dark:text-rose-400',       chip: 'bg-rose-500/10 text-rose-600 dark:text-rose-400' },
  'due-soon': { dot: 'bg-amber-500', text: 'text-amber-600 dark:text-amber-400',     chip: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  waiting:    { dot: 'bg-[var(--indigo)]', text: 'text-[var(--text-secondary)]',      chip: 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]' },
  parked:     { dot: 'bg-[var(--text-muted)]', text: 'text-[var(--text-tertiary)]',   chip: 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]' },
  done:       { dot: 'bg-emerald-500', text: 'text-emerald-600 dark:text-emerald-400', chip: 'bg-emerald-500/10 text-emerald-600' },
};

/** Common parking spots, as offsets. Absolute dates need a picker nobody wants mid-triage. */
const SNOOZE_OPTIONS: Array<{ label: string; ms: number }> = [
  { label: 'Tomorrow', ms: 24 * 60 * 60 * 1000 },
  { label: 'In 3 days', ms: 3 * 24 * 60 * 60 * 1000 },
  { label: 'Next week', ms: 7 * 24 * 60 * 60 * 1000 },
  { label: 'In a month', ms: 30 * 24 * 60 * 60 * 1000 },
];

/*
 * Compact money in the app's currency. This was a hand-rolled "£12k" -
 * pounds, on figures the Deals and Revenue pages show in dollars, so the
 * same deal read as two currencies depending on the screen.
 */
function money(n: number): string {
  return formatMoney(n, undefined, { compact: true });
}

/* ── One reply ────────────────────────────────────────────────────────── */

function ReplyRow({ reply, onOpen, onClaim, onPark, busy }: {
  reply: QueuedReply;
  onOpen: () => void;
  onClaim: () => void;
  onPark: (ms: number | null) => void;
  busy: boolean;
}) {
  const [parkOpen, setParkOpen] = useState(false);
  const parkMenu = usePopover(parkOpen, () => setParkOpen(false));
  const { openPeek } = usePeek();
  const u = URGENCY[reply.state.urgency];
  const intent = replyIntentLabel(reply.sara_intent);
  const snippet = (reply.body_text || '').replace(/\s+/g, ' ').trim().slice(0, 160);

  return (
    <div className="group relative flex flex-wrap sm:flex-nowrap items-start gap-x-3 gap-y-2 border-b border-[var(--border-subtle)] px-4 py-3 last:border-0 transition-colors hover:bg-[var(--bg-hover)]">
      {/* Urgency, as one mark rather than a colour on everything. */}
      <span className={cn('mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full', u.dot)} />

      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {/* The person, then the company - the address is the fallback,
              not the headline. Every other list of replies leads with a name. */}
          <span className="truncate text-strong font-semibold text-[var(--text-primary)]" title={reply.from_email}>
            {reply.contact_name || reply.from_email}
          </span>
          {reply.company && (
            <span className="truncate text-caption font-medium text-[var(--text-secondary)]">{reply.company}</span>
          )}
          <span className="text-caption font-medium text-[var(--text-tertiary)]">{intent}</span>

          {/* What is on the table. A reply against an open deal is a
              different conversation from one that is not. */}
          {reply.deal_value ? (
            <span className="inline-flex items-center gap-1 text-caption font-medium text-[var(--text-secondary)]">
              <Banknote className="h-3 w-3" /> {money(reply.deal_value)} open
            </span>
          ) : null}
        </div>

        {reply.subject && (
          <p className="mt-0.5 truncate text-body text-[var(--text-secondary)]">{reply.subject}</p>
        )}
        {snippet && (
          <p className="mt-0.5 line-clamp-1 text-caption leading-snug text-[var(--text-tertiary)]">{snippet}</p>
        )}

        {/*
          * The clock, in words. "Overdue" on its own is a colour; "waiting
          * 6h, past the 2h this kind gets" is a claim somebody can
          * disagree with, which is what makes it worth reading.
          */}
        <p className={cn('mt-1.5 inline-flex max-w-full items-center gap-1 rounded-full h-5 px-2 text-micro font-semibold ring-1 ring-inset ring-black/[0.05] dark:ring-white/10', u.chip)} data-reply-state>
          <AlarmClock aria-hidden className="h-3 w-3 flex-shrink-0" />
          <span className="truncate">{replyStateLabel(reply.state)}</span>
          {reply.snooze_note && reply.state.urgency === 'parked' && (
            <span className="font-normal text-[var(--text-tertiary)]"> — {reply.snooze_note}</span>
          )}
        </p>
      </button>

      {/* Under the reply on a phone, beside it where there is room: side by
          side, the buttons kept their width and left the reply 90px. */}
      <div className="flex w-full sm:w-auto shrink-0 items-center gap-1.5 pl-[18px] sm:pl-0">
        {reply.contact_id && (
          <button
            type="button"
            onClick={() => openPeek('contact', reply.contact_id!)}
            title="Peek at who this is - deal, sequences, history"
            className="hidden sm:inline-flex h-7 items-center gap-1 rounded-lg px-2 text-caption font-medium text-[var(--text-tertiary)] opacity-0 transition-opacity hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100"
          >
            <Eye className="h-3.5 w-3.5" /> Peek
          </button>
        )}
        {/*
          * Claimed, or nobody has it. Shown always rather than on hover:
          * unowned work is the work that gets dropped, so the absence has
          * to be as visible as the presence.
          */}
        <button
          type="button"
          onClick={onClaim}
          disabled={busy}
          title={reply.assigned_to ? 'You have this. Click to hand it back.' : 'Nobody has picked this up'}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-caption font-medium transition-colors disabled:opacity-60',
            reply.assigned_to
              ? 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)] ring-1 ring-inset ring-[rgba(90,107,212,0.25)]'
              : 'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] shadow-sm hover:border-[var(--indigo)] hover:text-[var(--indigo-text)]',
          )}
          aria-pressed={!!reply.assigned_to}
          data-reply-claim
        >
          <Hand className="h-3 w-3" />
          {reply.assigned_to ? 'Yours' : 'Claim'}
        </button>

        <div className="relative">
          <button
            {...parkMenu.triggerProps}
            type="button"
            onClick={() => setParkOpen((v) => !v)}
            disabled={busy}
            title={reply.state.urgency === 'parked' ? 'Bring it back now' : 'Park this until later'}
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-caption font-medium text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-60"
            data-reply-park
          >
            {reply.state.urgency === 'parked'
              ? <><Undo2 className="h-3 w-3" /> Unpark</>
              : <><CalendarClock className="h-3 w-3" /> Park</>}
          </button>

          {parkOpen && (
            <>
              <div className="fixed inset-0 z-40" aria-hidden onClick={() => setParkOpen(false)} />
              <div {...parkMenu.panelProps} className="absolute right-0 top-8 z-50 w-40 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 shadow-[var(--shadow-xl)]">
                {reply.state.urgency === 'parked' ? (
                  <button
                    type="button"
                    onClick={() => { onPark(null); setParkOpen(false); }}
                    className="block w-full px-3 py-1.5 text-left text-body text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    Bring it back now
                  </button>
                ) : SNOOZE_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => { onPark(opt.ms); setParkOpen(false); }}
                    className="block w-full px-3 py-1.5 text-left text-body text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <ChevronRight aria-hidden="true" className="h-4 w-4 text-[var(--text-tertiary)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" />
      </div>
    </div>
  );
}

/* ── The page ─────────────────────────────────────────────────────────── */

export function RepliesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<QueueFilter>('all');

  const queueQuery = useQuery({
    queryKey: ['reply-queue', filter],
    queryFn: () => replyQueueApi.queue(filter),
    // The clock moves whether or not anybody reloads, and a queue showing
    // a stale "3h" is a queue that quietly stops being a queue.
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    ...keepPrevious,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['reply-queue'] });

  const claim = useMutation({
    mutationFn: ({ id, assigned }: { id: string; assigned: boolean }) => replyQueueApi.assign(id, assigned),
    onSuccess: invalidate,
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not update that reply'),
  });

  const park = useMutation({
    mutationFn: ({ id, ms }: { id: string; ms: number | null }) =>
      replyQueueApi.snooze(id, ms === null ? null : new Date(Date.now() + ms).toISOString()),
    onSuccess: (_d, vars) => {
      invalidate();
      toast.success(vars.ms === null ? 'Back in the queue' : 'Parked');
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not park that reply'),
  });

  const { data } = queueQuery;
  const counts = data?.counts;

  const tabs = useMemo(() => ([
    { id: 'all' as const, label: 'Open', count: counts?.open },
    { id: 'overdue' as const, label: 'Late', count: counts?.overdue },
    { id: 'unassigned' as const, label: 'Unclaimed', count: counts?.unassigned },
    { id: 'mine' as const, label: 'Yours', count: counts?.mine },
    { id: 'parked' as const, label: 'Parked', count: counts?.parked },
  ]), [counts]);

  return (
    <div className="stagger space-y-5 pb-8">
      <PageHeader
        /* The standard full-width header: this card style is for pages inside the settings shell. */
        decorate
        icon={MessageSquare}
        title="Reply queue"
        description="What you owe people, hardest first. A request to book outranks an objection, however long the objection has waited."
        meta={
          counts ? (
            <>
              <span className="tabular">{counts.open} open</span>
              {counts.overdue > 0 && (
                <>
                  <span className="sep-dot" />
                  <span className="tabular font-semibold text-rose-600 dark:text-rose-400">{counts.overdue} late</span>
                </>
              )}
              {counts.unassigned > 0 && (
                <>
                  <span className="sep-dot" />
                  <span className="tabular">{counts.unassigned} unclaimed</span>
                </>
              )}
            </>
          ) : undefined
        }
      />

      {/* Filters. Counts on every one, so "Late: 0" is a fact rather than
          an empty tab you have to click to discover. */}
      <div className="flex items-center gap-1 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_50%,transparent)] p-1 scrollbar-none">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setFilter(t.id)}
            aria-pressed={filter === t.id}
            className={cn(
              'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-body font-medium transition-colors',
              filter === t.id
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            {t.label}
            {t.count != null && (
              <span className={cn(
                'tabular text-caption',
                t.id === 'overdue' && t.count > 0 ? 'font-semibold text-rose-600 dark:text-rose-400' : 'text-[var(--text-tertiary)]',
              )}>
                {t.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/*
        * Loading, empty and failed all come from one place, so this screen
        * resolves exactly like every other one. It used to hand-roll all
        * three - a pulsing block, a bespoke panel, and nothing at all for a
        * failure, which left a blank area and a toast that had already gone.
        */}
      <AsyncPanel
        query={queueQuery}
        skeleton="list"
        skeletonRows={6}
        isEmpty={(d) => d.items.length === 0}
        empty={{
          icon: CheckCircle2,
          title: filter === 'overdue' ? 'Nothing is late'
            : filter === 'parked' ? 'Nothing parked'
            : filter === 'mine' ? 'Nothing claimed'
            : 'Nobody is waiting on you',
          description: filter === 'all'
            ? 'Every reply that needs a human has had one. Out-of-office messages and unsubscribes never appear here \u2014 they are not people waiting.'
            : 'Nothing in this view right now.',
        }}
      >
        {(d) => (
          <section className="panel overflow-hidden">
            <div className="divide-y divide-[var(--border-subtle)]">
              {d.items.map((reply) => (
                <ReplyRow
                  key={reply.id}
                  reply={reply}
                  busy={claim.isPending || park.isPending}
                  onOpen={() => navigate(`/inbox?message=${reply.id}`)}
                  onClaim={() => claim.mutate({ id: reply.id, assigned: !reply.assigned_to })}
                  onPark={(ms) => park.mutate({ id: reply.id, ms })}
                />
              ))}
            </div>
          </section>
        )}
      </AsyncPanel>

      {/*
        * What is not in here, said plainly. A queue whose headline number
        * includes robots is a number people stop believing within a week -
        * and then the real ones are hidden behind something nobody reads.
        */}
      <div className="flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_50%,transparent)] px-4 py-3">
        <Info className="mt-px h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
        <p className="text-caption leading-relaxed text-[var(--text-secondary)]" data-queue-caveat>
          Out-of-office replies, bounces and unsubscribes never enter this queue — nobody is waiting on
          an answer to those. The clock stops when you actually reply, not when you triage: deciding a
          reply is &ldquo;interested&rdquo; is a note to yourself. How long each kind gets before it is
          late is set by intent — two hours for someone asking to book, a day for an objection — because
          one flat number would be either hysterical or useless.
        </p>
      </div>
    </div>
  );
}
