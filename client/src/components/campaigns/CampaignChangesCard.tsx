import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { formatDayMonth } from '@lemlist/shared';
import { campaignsApi, type CampaignChange } from '../../api/campaigns.api';
import { cn } from '../../lib/utils';

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return formatDayMonth(iso);
}

/** Minutes and seconds left to undo, ticking. */
function useCountdown(until: string | null): string | null {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!until) return;
    const end = Date.parse(until);
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      // Stop ticking once the window has closed.
      if (n >= end) clearInterval(t);
    }, 1000);
    return () => clearInterval(t);
  }, [until]);
  if (!until) return null;
  const left = Math.max(0, Date.parse(until) - now);
  if (left === 0) return null;
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function ChangeRow({ change, campaignId }: { change: CampaignChange; campaignId: string }) {
  const queryClient = useQueryClient();
  const left = useCountdown(change.can_undo ? change.undo_until : null);
  const [open, setOpen] = useState(false);
  const undo = useMutation({
    mutationFn: () => campaignsApi.undoChange(campaignId, change.id),
    onSuccess: () => {
      toast.success('Change undone. Nothing already sent was affected.');
      queryClient.invalidateQueries({ queryKey: ['campaign-changes', campaignId] });
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['step-counts', campaignId] });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.error || 'Could not undo that change');
      queryClient.invalidateQueries({ queryKey: ['campaign-changes', campaignId] });
    },
  });

  return (
    <li className="py-2.5">
      <div className="flex items-start gap-2.5">
        <span aria-hidden className={cn('mt-[7px] h-1.5 w-1.5 flex-shrink-0 rounded-full', change.undone_at ? 'bg-[var(--text-tertiary)]' : change.undo_of ? 'bg-amber-500' : 'bg-[var(--indigo)]')} />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className={cn('text-left text-caption text-[var(--text-primary)] hover:underline', change.undone_at && 'line-through text-[var(--text-tertiary)]')}
          >
            {change.summary}
          </button>
          <p className="mt-0.5 text-caption text-[var(--text-tertiary)] tabular-nums">
            {ago(change.created_at)}
            {change.people_reached > 0 && <> · reached {change.people_reached.toLocaleString()} people</>}
            {change.undone_at && <> · undone</>}
          </p>
          {open && change.lines.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-caption text-[var(--text-secondary)]">
              {change.lines.map((l, i) => <li key={i}>{l.text}</li>)}
            </ul>
          )}
        </div>
        {left && (
          <button
            type="button"
            onClick={() => undo.mutate()}
            disabled={undo.isPending}
            className="inline-flex h-7 flex-shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-default)] px-2.5 text-caption font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            title="Put the steps and settings back as they were. Emails already sent stay sent."
          >
            {undo.isPending ? 'Undoing…' : <>Undo <span className="tabular-nums text-[var(--text-tertiary)]">{left}</span></>}
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * Every change made to this campaign while it ran: what, when, how many
 * people it reached. The newest can be undone for 10 minutes.
 */
export function CampaignChangesCard({ campaignId }: { campaignId: string }) {
  const { data } = useQuery({
    queryKey: ['campaign-changes', campaignId],
    queryFn: () => campaignsApi.changes(campaignId),
    refetchInterval: 60_000,
  });
  const changes = data?.changes || [];
  if (!data?.available || changes.length === 0) return null;
  return (
    <section data-campaign-changes>
      <h2 className="text-ui font-semibold text-[var(--text-primary)]">Changes while live</h2>
      <ul className="mt-1 divide-y divide-[var(--border-subtle)]">
        {changes.slice(0, 8).map((c) => <ChangeRow key={c.id} change={c} campaignId={campaignId} />)}
      </ul>
    </section>
  );
}
