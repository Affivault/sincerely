import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Timer } from 'lucide-react';
import toast from 'react-hot-toast';
import { domainPaceFromSettings, isPacedSendingDomain, sendingDomainOf } from '@lemlist/shared';
import { settingsApi } from '../../api/settings.api';

/* ═══════════════════════════════════════════════════════════════════════
   The sending-domain pace, where the mailboxes are (122).

   The pace lives in Settings with the other safety brakes, but the moment
   it matters is here: the second mailbox on a domain is what turns one
   well-spaced sender into a burst. So when a domain has more than one
   mailbox, this says what keeps them apart, or that nothing does.
   ═══════════════════════════════════════════════════════════════════════ */

const minutes = (seconds: number) => {
  const m = Math.round((seconds / 60) * 10) / 10;
  return Number.isInteger(m) ? String(m) : m.toFixed(1);
};

export function DomainPaceNote({ emails }: { emails: string[] }) {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: settingsApi.get, meta: { silentError: true } });

  const shared = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of emails) {
      const d = sendingDomainOf(e);
      if (isPacedSendingDomain(d)) counts.set(d, (counts.get(d) || 0) + 1);
    }
    return [...counts.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  }, [emails]);

  const turnOn = useMutation({
    mutationFn: () => settingsApi.update({ domain_pace_enabled: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      toast.success('Each sending domain is paced again');
    },
    onError: () => toast.error('Could not switch it on. Try again from Settings.'),
  });

  // Nothing to say until two mailboxes share a domain, or before 122 runs.
  if (!settings || shared.length === 0 || settings.domain_pace_enabled === undefined) return null;
  const pace = domainPaceFromSettings(settings as any);
  const [top, topCount] = shared[0];
  const others = shared.length - 1;
  const where = `${topCount} mailboxes on ${top}${others > 0 ? ` and ${others} other domain${others === 1 ? '' : 's'}` : ''}`;

  if (!pace.enabled) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5">
        <Timer className="h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
        <p className="min-w-0 flex-1 text-body text-[var(--text-secondary)]">
          Domain pacing is off, so the {where} can send back to back between them. Providers judge the domain as well as each address.
        </p>
        <button
          onClick={() => turnOn.mutate()}
          disabled={turnOn.isPending}
          className="text-caption font-medium text-[var(--indigo-text)] hover:underline disabled:opacity-50"
        >
          Turn it on
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
      <Timer className="h-4 w-4 flex-shrink-0 text-[var(--text-tertiary)]" />
      <p className="min-w-0 flex-1 text-body text-[var(--text-secondary)]">
        The {where} share one pace: one campaign email per domain every {minutes(pace.gap_min_seconds)}&ndash;{minutes(pace.gap_max_seconds)} minutes
        {pace.daily_limit > 0 ? `, at most ${pace.daily_limit} a day` : ''}.
      </p>
      <Link to="/email-accounts?tab=domains" className="text-caption font-medium text-[var(--indigo-text)] hover:underline">
        Change
      </Link>
    </div>
  );
}
