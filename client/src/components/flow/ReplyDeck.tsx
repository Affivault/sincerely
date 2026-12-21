import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Clock, ExternalLink, Send, Sparkles, X } from 'lucide-react';
import { replyIntentLabel, type FlowItem } from '@lemlist/shared';
import { cn } from '../../lib/utils';
import { ReplyContext, ReplySenderPicker } from './ReplySender';
import { useOverlayStack } from '../../hooks/useOverlayStack';
import { useFocusTrap } from '../../hooks/useFocusTrap';

/* ═══════════════════════════════════════════════════════════════════════
   Replies, one at a time, on a phone.

   Each card is one person: what they said, and Relay's answer ready to
   edit. Tap Send to send it; swipe left (or tap Not now) to bring it back
   tomorrow morning. There is no swipe to send: a flick of the thumb is too
   easy to do by accident, and a reply cannot be taken back once it has
   gone. Nothing is sent without a draft that has words in it, and every
   send goes through the same path as the Today list - held for a few
   seconds in the undo bar first.
   ═══════════════════════════════════════════════════════════════════════ */

const SWIPE = 90;

export function ReplyDeck({ items, senders, onSender, onSend, onSnooze, onOpen, onClose }: {
  items: FlowItem[];
  /** The mailbox chosen per reply, shared with the Today list. */
  senders: Record<string, string>;
  onSender: (item: FlowItem, id: string) => void;
  onSend: (item: FlowItem, text: string) => void;
  onSnooze: (item: FlowItem) => void;
  onOpen: (item: FlowItem) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const item = items[index];
  const text = item ? (drafts[item.key] ?? item.reply?.draft ?? '') : '';

  const panelRef = useRef<HTMLDivElement>(null);
  const draftId = useId();
  const topmost = useOverlayStack(true, onClose);
  useFocusTrap(panelRef, true, { topmost });

  const next = () => { setDx(0); setIndex((i) => i + 1); };
  const canSend = !!text.trim() && !!(item && (senders[item.key] || item.reply?.mailbox));
  const send = () => { if (item && canSend) { onSend(item, text); next(); } };
  const later = () => { if (item) { onSnooze(item); next(); } };

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('textarea,button,a')) return;
    start.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!start.current) return;
    const mx = e.clientX - start.current.x;
    if (Math.abs(e.clientY - start.current.y) > Math.abs(mx)) return;
    // Only leftwards moves the card: right does nothing, so nothing hints
    // that a swipe might send.
    setDx(Math.min(0, mx));
  };
  const onPointerUp = () => {
    if (!start.current) return;
    start.current = null;
    if (dx < -SWIPE) later();
    else setDx(0);
  };

  // z-65: under the undo bar (z-70), so a held send can be taken back from here.
  return createPortal(
    <div ref={panelRef} tabIndex={-1} className="fixed inset-0 z-[65] flex flex-col bg-[var(--bg-app)] focus:outline-none" role="dialog" aria-modal="true" aria-label="Replies, one at a time" data-reply-deck>
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5">
        <button onClick={onClose} className="icon-btn" aria-label="Close"><ArrowLeft className="h-4 w-4" /></button>
        <span className="flex-1 text-strong font-semibold text-[var(--text-primary)]">Replies</span>
        <span className="text-caption tabular text-[var(--text-tertiary)]">{Math.min(index + 1, items.length)} of {items.length}</span>
      </div>

      {!item ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-strong font-semibold text-[var(--text-primary)]">That's every reply.</p>
          <button onClick={onClose} className="btn-primary">Back to today</button>
        </div>
      ) : (
        <div className="flex flex-1 flex-col overflow-hidden p-3">
          <div
            className="relative flex flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-md)] touch-pan-y"
            style={{ transform: `translateX(${dx}px) rotate(${dx / 40}deg)`, transition: start.current ? 'none' : 'transform 160ms ease-out' }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            data-reply-card
          >
            {dx < -30 && <span className="absolute right-4 top-4 z-10 rounded-md border-2 border-amber-500 px-2 py-0.5 text-caption font-bold text-amber-600">TOMORROW</span>}
            <div className="border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-strong font-semibold text-[var(--text-primary)]">
                  {item.reply?.contact_name || item.reply?.from_email}
                </span>
                {item.reply?.intent && (
                  <span className="rounded-full bg-[var(--indigo-subtle)] px-1.5 py-0.5 text-micro font-semibold text-[var(--indigo-text)]">{replyIntentLabel(item.reply.intent)}</span>
                )}
              </div>
              {item.reply?.company && <p className="text-caption text-[var(--text-tertiary)]">{item.reply.company}</p>}
              {item.reply && <div className="mt-1"><ReplyContext reply={item.reply} compact /></div>}
            </div>
            <div className="max-h-[38%] overflow-y-auto px-4 py-3 text-body text-[var(--text-secondary)]">
              {item.reply?.snippet || item.reply?.subject}
            </div>
            <div className="flex flex-1 flex-col border-t border-[var(--border-subtle)] px-4 py-3">
              <label htmlFor={draftId} className="mb-1.5 flex items-center gap-1.5 text-caption font-medium text-[var(--text-tertiary)]">
                <Sparkles className="h-3 w-3" aria-hidden="true" /> Your answer
              </label>
              <textarea
                id={draftId}
                value={text}
                onChange={(e) => setDrafts((d) => ({ ...d, [item.key]: e.target.value }))}
                placeholder="Write a reply, or open the conversation"
                className="min-h-[120px] w-full flex-1 resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-body text-[var(--text-primary)] outline-none focus:border-[var(--indigo)]"
              />
              {item.reply && (
                <div className="mt-2">
                  <ReplySenderPicker reply={item.reply} value={senders[item.key] || null} onChange={(id) => onSender(item, id)} id={`deck-sender-${item.reply.message_id}`} />
                </div>
              )}
              <button onClick={() => onOpen(item)} className="mt-2 inline-flex items-center gap-1 self-start text-caption font-medium text-[var(--indigo-text)]">
                Open the conversation <ExternalLink className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2 pb-[env(safe-area-inset-bottom)]">
            <button onClick={later} className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-body font-medium text-[var(--text-secondary)]">
              <Clock className="h-4 w-4" /> Not now
            </button>
            <button onClick={next} className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-body font-medium text-[var(--text-secondary)]">
              <X className="h-4 w-4" /> Skip
            </button>
            <button onClick={send} disabled={!canSend} className={cn('inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-[var(--indigo)] text-body font-semibold text-[var(--on-indigo)]', !canSend && 'opacity-50')}>
              Send
            </button>
          </div>
          <p className="mt-2 text-center text-micro text-[var(--text-tertiary)]">Swipe left for tomorrow. Replies only go when you tap Send.</p>
        </div>
      )}
    </div>,
    document.body,
  );
}
