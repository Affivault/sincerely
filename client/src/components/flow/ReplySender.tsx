import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Megaphone, Mail } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { FlowReply } from '@lemlist/shared';
import { smtpApi } from '../../api/smtp.api';
import { cn } from '../../lib/utils';

/* ═══════════════════════════════════════════════════════════════════════
   Where a reply came from, and where the answer will go out from.

   A Relay draft used to be approved knowing only who wrote in. Which
   campaign they were answering and which of our mailboxes would send the
   reply were invisible, so a draft could go out from an address the
   person had never heard of. These two lines sit with every reply: the
   email it belongs to, and a "Send from" picker that defaults to the
   mailbox the server would use anyway.
   ═══════════════════════════════════════════════════════════════════════ */

/** What the reply is about: the campaign, our email, the address they wrote to. */
export function ReplyContext({ reply, compact = false }: { reply: FlowReply; compact?: boolean }) {
  const subject = reply.subject?.replace(/^\s*((re|aw|sv|fw|fwd)\s*:\s*)+/i, '') || '(no subject)';
  return (
    <p className={cn('flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-[var(--text-tertiary)]', compact && 'text-micro')} data-reply-context>
      {reply.campaign ? (
        <Link
          to={`/campaigns/${reply.campaign.id}`}
          onClick={(e) => e.stopPropagation()}
          className="inline-flex max-w-full items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
          title="The campaign this reply came in on"
        >
          <Megaphone className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
          <span className="truncate">{reply.campaign.name}</span>
        </Link>
      ) : (
        <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" aria-hidden="true" />Not from a campaign</span>
      )}
      <span aria-hidden="true">·</span>
      <span className="min-w-0 truncate" title={reply.subject || undefined}>Re: {subject}</span>
      {reply.to_email && (
        <>
          <span aria-hidden="true">·</span>
          <span className="truncate" title="The mailbox they wrote to">to {reply.to_email}</span>
        </>
      )}
    </p>
  );
}

/**
 * The mailbox the reply goes out from, changeable before Send.
 * `value` is the chosen mailbox id; empty means the default shown.
 */
export function ReplySenderPicker({ reply, value, onChange, id }: {
  reply: FlowReply;
  value: string | null;
  onChange: (id: string) => void;
  id?: string;
}) {
  const { data: accounts } = useQuery({ queryKey: ['smtp-accounts'], queryFn: smtpApi.list, staleTime: 60_000 });
  const chosen = value || reply.mailbox?.id || '';
  const options = (accounts || []).filter((a) => a.is_active || a.id === chosen);
  // Before the list loads, the default still shows rather than an empty box.
  const fallback = !accounts && reply.mailbox ? [{ id: reply.mailbox.id, email_address: reply.mailbox.email, label: reply.mailbox.label || '' }] : [];
  const changed = !!value && value !== reply.mailbox?.id;
  const warn = !reply.mailbox
    ? 'No mailbox to send from. Connect one first.'
    : reply.mailbox.guessed && !changed
      ? `This reply has no mailbox on record, so it would go from ${reply.mailbox.email}. Check it is the right one.`
      : null;

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption" data-reply-sender>
      <label htmlFor={id} className="font-medium text-[var(--text-secondary)]">Send from</label>
      <select
        id={id}
        value={chosen}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        disabled={options.length + fallback.length === 0}
        className="h-7 max-w-[18rem] rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-caption text-[var(--text-primary)]"
        aria-describedby={warn && id ? `${id}-warn` : undefined}
      >
        {[...fallback, ...options].map((a) => (
          <option key={a.id} value={a.id}>
            {a.email_address}{a.label && a.label !== a.email_address ? ` (${a.label})` : ''}{a.id === reply.mailbox?.id && !reply.mailbox.guessed ? ', the one that emailed them' : ''}
          </option>
        ))}
      </select>
      {changed && <span className="text-[var(--text-tertiary)]">Changed from {reply.mailbox?.email}</span>}
      {warn && (
        <span id={id ? `${id}-warn` : undefined} className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />{warn}
        </span>
      )}
    </div>
  );
}
