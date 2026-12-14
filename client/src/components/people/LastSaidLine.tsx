import { useQuery } from '@tanstack/react-query';
import { inboxApi } from '../../api/inbox.api';
import { ownWords } from './LastWords';
import { formatRelativeTime } from '../../lib/utils';

/**
 * One line: the last thing this person wrote to you, for the row of a
 * meeting with them. Walking into a call, their words matter more than
 * the meeting's title. Shares its cache with the person page's mail.
 */
export function LastSaidLine({ contactId, email, name }: { contactId?: string | null; email?: string | null; name?: string | null }) {
  const { data } = useQuery({
    queryKey: ['inbox', 'last-said', contactId || email],
    queryFn: () => inboxApi.list({ ...(contactId ? { contact_id: contactId } : {}), ...(email ? { contact_email: email } : {}), limit: 10 }),
    enabled: !!(contactId || email),
    staleTime: 5 * 60_000,
  });
  const last = (data?.data || []).find((m: any) => m.direction !== 'outbound' && !m.auto_reply_kind && m.body_text);
  if (!last) return null;
  const words = ownWords(last.body_text || '');
  if (!words) return null;
  const first = (name || '').trim().split(/\s+/)[0] || 'They';
  return (
    <span className="mt-1 block truncate text-body text-[var(--text-primary)]" data-last-said title={words}>
      <span className="text-[var(--text-tertiary)]">{first} wrote {formatRelativeTime(last.received_at)}: </span>
      {words}
    </span>
  );
}
