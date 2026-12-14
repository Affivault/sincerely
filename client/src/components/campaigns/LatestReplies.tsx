import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Sparkles } from 'lucide-react';
import { inboxApi } from '../../api/inbox.api';
import { Avatar } from '../shared/Avatar';
import { ownWords } from '../people/LastWords';
import { formatRelativeTime } from '../../lib/utils';

/**
 * The people who wrote back to this campaign, in their own words, newest
 * first, each with Relay's next step. A campaign is judged by its replies,
 * so the replies themselves come before the figures about them.
 */
export function LatestReplies({ campaignId }: { campaignId: string }) {
  const { data } = useQuery({
    queryKey: ['inbox', 'campaign-replies', campaignId],
    queryFn: () => inboxApi.list({ campaign_id: campaignId, limit: 3 }),
    staleTime: 60_000,
  });
  const rows = (data?.data || []).filter((m: any) => m.direction !== 'outbound' && !m.auto_reply_kind);
  if (!rows.length) return null;
  return (
    <section data-campaign-replies>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="home-h2">Latest replies</h2>
        <Link to="/inbox" className="inline-flex items-center gap-1 text-caption font-medium text-[var(--indigo-text)] hover:underline">
          Open inbox <ArrowUpRight className="h-3 w-3" />
        </Link>
      </div>
      <ul className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
        {rows.map((m: any) => {
          const name = m.contact_name || m.sender_name || m.from_email;
          const words = ownWords(m.body_text || '') || m.relay_summary || m.subject || '';
          return (
            <li key={m.id}>
              <Link to={`/inbox?message=${m.id}`} className="flex gap-3 py-3.5 hover:bg-[var(--bg-hover)] -mx-2 px-2 rounded-md">
                <Avatar name={name} email={m.from_email} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline gap-2 text-strong">
                    <span className="truncate font-semibold text-[var(--text-primary)]">{name}</span>
                    <span className="flex-shrink-0 text-caption text-[var(--text-tertiary)]">{formatRelativeTime(m.received_at)}</span>
                  </p>
                  <p className="said mt-0.5 line-clamp-2 max-w-[70ch]">{words}</p>
                  {m.relay_next_step && (
                    <p className="relay-line mt-1.5" data-relay-next>
                      <Sparkles className="h-3 w-3" /><b>Relay</b>{m.relay_next_step}
                    </p>
                  )}
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
