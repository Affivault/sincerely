import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { domainPaceFromSettings, isPacedSendingDomain, sendingDomainOf } from '@lemlist/shared';
import { settingsApi } from '../../api/settings.api';
import { Toggle } from '../ui/Toggle';
import { cn } from '../../lib/utils';

/* ═══════════════════════════════════════════════════════════════════════
   The sending-domain pace, editable wherever it is needed (122).

   One setting, shown in three places: Settings, Email accounts > Domains,
   and a campaign's Sending step. It is one value per account, not per
   campaign, because a provider sees every campaign on a domain as one
   stream; a campaign that could set its own would just be outrun by the
   next one. So each copy here edits the same value, saves on its own, and
   says that it applies to every campaign on the domain.
   ═══════════════════════════════════════════════════════════════════════ */

const field = 'h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-body text-[var(--text-primary)] tabular text-center focus:border-[var(--indigo)] focus:outline-none';
const toMinutes = (s: number) => Math.round((s / 60) * 10) / 10;

export function DomainPaceEditor({ emails, className }: {
  /** Mailboxes in view; names the domains it applies to. Omit for all. */
  emails?: string[];
  className?: string;
}) {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: settingsApi.get, meta: { silentError: true } });
  const saved = useMemo(() => domainPaceFromSettings(settings as any), [settings]);

  const [enabled, setEnabled] = useState(saved.enabled);
  const [min, setMin] = useState(toMinutes(saved.gap_min_seconds));
  const [max, setMax] = useState(toMinutes(saved.gap_max_seconds));
  const [daily, setDaily] = useState(saved.daily_limit);
  useEffect(() => {
    setEnabled(saved.enabled);
    setMin(toMinutes(saved.gap_min_seconds));
    setMax(toMinutes(saved.gap_max_seconds));
    setDaily(saved.daily_limit);
  }, [saved]);

  const dirty = enabled !== saved.enabled
    || Math.round(min * 60) !== saved.gap_min_seconds
    || Math.round(max * 60) !== saved.gap_max_seconds
    || daily !== saved.daily_limit;

  const save = useMutation({
    mutationFn: (patch: { domain_pace_enabled: boolean; domain_gap_min_seconds?: number; domain_gap_max_seconds?: number; domain_daily_limit?: number }) =>
      settingsApi.update(patch),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      toast.success('Domain pace saved. Running campaigns use it from their next email.');
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Could not save the domain pace'),
  });

  const domains = useMemo(() => {
    if (!emails) return [];
    return [...new Set(emails.map(sendingDomainOf).filter(isPacedSendingDomain))];
  }, [emails]);

  // Before migration 122 the setting does not exist to edit.
  if (!settings || settings.domain_pace_enabled === undefined) return null;

  const saveAll = () => save.mutate({
    domain_pace_enabled: enabled,
    domain_gap_min_seconds: Math.round(Math.min(min, max) * 60),
    domain_gap_max_seconds: Math.round(Math.max(min, max) * 60),
    domain_daily_limit: daily,
  });

  return (
    <div className={cn('rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4', className)} data-domain-pace>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p id="domain-pace-label" className="text-strong font-semibold text-[var(--text-primary)]">Domain delay</p>
          <p className="mt-0.5 text-caption text-[var(--text-tertiary)] leading-snug">
            One shared wait for all mailboxes on the same domain, on top of each mailbox&rsquo;s own gap.
            {domains.length > 0 ? ` Applies to ${domains.join(', ')}` : ' Applies to every sending domain'} and every campaign using {domains.length === 1 ? 'it' : 'them'}.
            Gmail and Outlook addresses are exempt.
          </p>
        </div>
        <Toggle
          checked={enabled}
          onChange={(v) => {
            setEnabled(v);
            // A switch saves itself; the numbers wait for Save.
            save.mutate({ domain_pace_enabled: v });
          }}
          aria-labelledby="domain-pace-label"
        />
      </div>
      {enabled && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-body text-[var(--text-secondary)]">
          <span>One email per domain every</span>
          <input type="number" min={0} max={60} step={0.5} value={min} aria-label="Shortest domain delay, in minutes"
            onChange={(e) => { const n = Number(e.target.value); setMin(Number.isFinite(n) && n >= 0 ? Math.min(60, n) : 0); }}
            className={cn(field, 'w-16')} />
          <span>to</span>
          <input type="number" min={0} max={60} step={0.5} value={max} aria-label="Longest domain delay, in minutes"
            onChange={(e) => { const n = Number(e.target.value); setMax(Number.isFinite(n) && n >= 0 ? Math.min(60, n) : 0); }}
            className={cn(field, 'w-16')} />
          <span>minutes, at most</span>
          <input type="number" min={0} max={100000} value={daily} aria-label="Most campaign emails per domain per day (0 for no cap)"
            onChange={(e) => { const n = Number(e.target.value); setDaily(Number.isFinite(n) && n >= 0 ? Math.round(n) : 0); }}
            className={cn(field, 'w-20')} />
          <span>a day.</span>
          {dirty && (
            <button type="button" onClick={saveAll} disabled={save.isPending} className="btn-primary h-8 ml-1">
              {save.isPending ? 'Saving' : 'Save'}
            </button>
          )}
          <span className="w-full text-caption text-[var(--text-tertiary)]">
            Random in that range each time. Recommended: 1&ndash;3 minutes and 150 a day. 0 a day means no cap.
          </span>
        </div>
      )}
    </div>
  );
}
