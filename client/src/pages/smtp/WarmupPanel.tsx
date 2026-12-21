import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { smtpApi } from '../../api/smtp.api';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Card } from '../../components/shared/Card';
import { cn } from '../../lib/utils';
import { Flame, TrendingUp, Send, Reply, ShieldCheck, Play, Pause, Settings2, MailCheck, CheckCircle2, Plus, ArrowUp, Sparkles, Users } from 'lucide-react';
import toast from 'react-hot-toast';
import type { WarmupAccountStatus, WarmupSummary } from '@lemlist/shared';

function ConfigModal({ account, onClose }: { account: WarmupAccountStatus; onClose: () => void }) {
  const qc = useQueryClient();
  // Held as strings so a field can be cleared and retyped; coercing on every
  // keystroke snapped an emptied field to 1 and turned "5" into "15".
  const [target, setTarget] = useState(String(account.target || 40));
  const [rampDays, setRampDays] = useState(String(account.ramp_days || 30));
  const [startVolume, setStartVolume] = useState(String(account.start_volume || 4));

  // A ramp that targets fewer sends/day than it starts at isn't a ramp — it
  // would hold at `startVolume` for the whole ramp then drop the moment
  // warm-up "completes". Catch it here instead of letting it silently ship.
  const targetBelowStart = Number(target) < Number(startVolume);
  const invalid = [target, rampDays, startVolume].some((v) => !(parseInt(v, 10) >= 1));

  const save = useMutation({
    mutationFn: () => smtpApi.setWarmup(account.id, {
      enabled: true,
      warmup_daily_target: parseInt(target, 10),
      warmup_ramp_days: parseInt(rampDays, 10),
      warmup_start_volume: parseInt(startVolume, 10),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['warmup'] });
      qc.invalidateQueries({ queryKey: ['smtp-accounts'] });
      toast.success(account.warmup_mode ? 'Warm-up updated' : 'Warm-up started');
      onClose();
    },
    onError: (e: any) => toast.error(e.response?.data?.error || 'Failed to save'),
  });

  return (
    <Modal isOpen onClose={onClose} title={`Warm-up · ${account.from_name || account.email_address}`} size="md">
      <div className="space-y-4">
        <p className="text-body text-[var(--text-secondary)]">
          Warm-up ramps this mailbox's real sending volume up gradually while exchanging friendly emails with your other inboxes — building reputation so your campaigns land in the inbox, not spam.
        </p>
        <div className="grid grid-cols-3 gap-4">
          <Input label="Start / day" type="number" min={1} value={startVolume} onChange={(e) => setStartVolume(e.target.value)} hint="Day 1" />
          <Input
            label="Target / day"
            type="number"
            min={1}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            hint={targetBelowStart ? undefined : 'Ramp goal'}
            error={targetBelowStart ? 'Target must be at least the start volume' : undefined}
          />
          <Input label="Ramp days" type="number" min={1} value={rampDays} onChange={(e) => setRampDays(e.target.value)} hint="To reach target" />
        </div>
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-muted)_40%,transparent)] px-3 py-2.5 text-caption text-[var(--text-tertiary)]">
          Campaigns from this mailbox are capped to the current ramp allowance until warm-up completes, so it never spikes.
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending || targetBelowStart || invalid}>{save.isPending ? 'Saving…' : account.warmup_mode ? 'Save changes' : 'Start warm-up'}</Button>
        </div>
      </div>
    </Modal>
  );
}

/* ── Guided, stateful setup checklist ──────────────────────────────────
   A first-time sender won't have 2 verified mailboxes and won't know what
   warm-up needs from them. This reads their real state and walks them through
   it, ticking each step green as it's satisfied. */
function SetupGuide({ summary, onAddMailbox, onEnable }: {
  summary: WarmupSummary;
  onAddMailbox?: () => void;
  onEnable: (a: WarmupAccountStatus) => void;
}) {
  const connected = summary.accounts.length;
  const verified = summary.accounts.filter((a) => a.is_verified).length;
  const warming = summary.total_warming;
  const firstEnableable = summary.accounts.find((a) => a.is_verified && !a.warmup_mode);

  const steps = [
    {
      done: connected >= 2 || summary.network_joined > 0,
      title: 'Connect at least 2 mailboxes',
      status: `${connected}/2`,
      desc: summary.network_available === false
        ? 'Warm-up works by having your inboxes send friendly emails to each other, so you need at least two. Most senders run 2–4 mailboxes across one or two domains.'
        : 'Warm-up works by having inboxes send friendly emails to each other. Connect a second mailbox, or join the Sincerely warm-up network below to warm up with other accounts.',
      tip: 'No second inbox yet? Create another address at your email provider (e.g. a second name@yourdomain mailbox) — each one is a real inbox you log into — then connect it here.',
      action: onAddMailbox ? { label: 'Add a mailbox', icon: Plus, onClick: onAddMailbox } : undefined,
    },
    {
      done: verified >= 2 || (verified >= 1 && summary.network_joined > 0),
      title: 'Verify each mailbox',
      status: `${verified}/${connected || 0} verified`,
      desc: 'Warm-up only uses verified inboxes. Hit “Test” on each mailbox in the list above to confirm it can send.',
      tip: 'When connecting, make sure the IMAP host & port are filled in — warm-up uses IMAP to open replies and rescue mail from spam.',
      action: undefined,
      hintUp: true,
    },
    {
      done: warming >= 2 || (warming >= 1 && summary.network_joined > 0),
      title: 'Turn on warm-up',
      status: `${warming} on`,
      desc: 'Enable warm-up on each verified mailbox and pick a ramp. From there it runs itself — we trickle emails between them, open and reply, and rescue anything that lands in spam.',
      tip: undefined,
      action: firstEnableable ? { label: 'Enable warm-up', icon: Play, onClick: () => onEnable(firstEnableable) } : undefined,
    },
  ];

  // The first incomplete step is the "active" one.
  const activeIdx = steps.findIndex((s) => !s.done);

  return (
    <Card padding="md" className="mb-3">
      <div className="flex items-start gap-2.5 mb-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0"><Sparkles className="h-4 w-4 text-amber-600 dark:text-amber-400" /></span>
        <div>
          <p className="text-strong font-semibold text-[var(--text-primary)]">Get warm-up running — 3 quick steps</p>
          <p className="text-body text-[var(--text-secondary)] mt-0.5">Warm-up builds your sender reputation automatically. Here's exactly what it needs from you.</p>
        </div>
      </div>

      <ol className="space-y-0">
        {steps.map((s, i) => {
          const active = i === activeIdx;
          const ActionIcon = s.action?.icon;
          return (
            <li key={i} className={cn('flex gap-3 py-3', i > 0 && 'border-t border-[var(--border-subtle)]')}>
              <span className={cn(
                'flex h-6 w-6 items-center justify-center rounded-full flex-shrink-0 text-caption font-semibold',
                s.done ? 'bg-emerald-500 text-[var(--on-indigo)]' : active ? 'bg-[var(--indigo)] text-[var(--on-indigo)]' : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]'
              )}>
                {s.done ? <CheckCircle2 className="h-4 w-4" /> : i + 1}
              </span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={cn('text-strong font-medium', s.done ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]')}>{s.title}</span>
                  <span className={cn('text-micro font-medium px-1.5 h-[18px] inline-flex items-center rounded tabular', s.done ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]')}>{s.status}</span>
                </div>
                {!s.done && (
                  <>
                    <p className="text-body text-[var(--text-secondary)] mt-1 leading-relaxed">{s.desc}</p>
                    {s.tip && <p className="text-caption text-[var(--text-tertiary)] mt-1.5 leading-relaxed">{s.tip}</p>}
                    <div className="mt-2 flex items-center gap-2">
                      {s.action && ActionIcon && (
                        <button onClick={s.action.onClick} className="icon-btn h-8 px-3 text-body whitespace-nowrap"><ActionIcon className="h-3.5 w-3.5" /> {s.action.label}</button>
                      )}
                      {s.hintUp && <span className="inline-flex items-center gap-1 text-caption text-[var(--text-tertiary)]"><ArrowUp className="h-3 w-3" /> in the Mailboxes list above</span>}
                    </div>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/* ── The shared warm-up network ───────────────────────────────────────
   Mailboxes that join warm each other across Sincerely accounts, so an
   account whose mailboxes are all at one provider still reaches Gmail,
   Outlook and the rest. Opt-in, per mailbox, and reversible. */
function NetworkCard({ summary }: { summary: WarmupSummary }) {
  const qc = useQueryClient();
  const eligible = summary.accounts.filter((a) => a.is_verified);
  const joined = eligible.filter((a) => a.warmup_network);
  const allIn = eligible.length > 0 && joined.length === eligible.length;

  const toggle = useMutation({
    mutationFn: async (join: boolean) => {
      const targets = eligible.filter((a) => a.warmup_network !== join);
      for (const a of targets) await smtpApi.setWarmup(a.id, { warmup_network: join });
      return targets.length;
    },
    onSuccess: (_n, join) => {
      qc.invalidateQueries({ queryKey: ['warmup'] });
      toast.success(join ? 'Joined the warm-up network' : 'Left the warm-up network');
    },
    onError: (e: any) => {
      qc.invalidateQueries({ queryKey: ['warmup'] });
      toast.error(e.response?.data?.error || 'Could not change the network setting');
    },
  });

  // Not switched on yet (migration 108), so there is nothing to join.
  if (eligible.length === 0 || summary.network_available === false) return null;

  return (
    <Card padding="md" className="mb-3" data-warmup-network={joined.length > 0 ? 'joined' : 'off'}>
      <div className="flex flex-col sm:flex-row sm:items-start gap-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0">
          <Users className="h-4 w-4 text-[var(--indigo)]" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-strong font-semibold text-[var(--text-primary)]">Sincerely warm-up network</p>
            {joined.length > 0 && (
              <span className="text-micro font-medium px-1.5 h-[18px] inline-flex items-center rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 tabular">
                {joined.length} of {eligible.length} joined
              </span>
            )}
          </div>
          <p className="text-body text-[var(--text-secondary)] mt-1 leading-relaxed">
            Warm up with other Sincerely mailboxes as well as your own, so your mail reaches
            different providers. Warm-up mail you receive is opened, answered and filed in a
            “Sincerely Warm-up” folder automatically. It never shows in your inbox or Unibox.
          </p>
          <p className="text-caption text-[var(--text-tertiary)] mt-1.5">
            {summary.network_peers > 0
              ? `${summary.network_peers} mailbox${summary.network_peers === 1 ? '' : 'es'} from other accounts in the network right now.`
              : 'No other accounts have joined yet. Your mailboxes will start warming with them as they do.'}
            {' '}Each mailbox receives at most 15 network emails a day.
          </p>
        </div>
        <div className="flex-shrink-0">
          <Button
            variant={allIn ? 'secondary' : 'primary'}
            size="sm"
            onClick={() => toggle.mutate(!allIn)}
            disabled={toggle.isPending}
          >
            {toggle.isPending ? 'Saving…' : allIn ? 'Leave network' : joined.length > 0 ? 'Add all mailboxes' : 'Join network'}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Metric({ icon: Icon, value, label }: { icon: typeof Send; value: number; label: string }) {
  return (
    <div className="flex items-center gap-1.5" title={label}>
      <Icon className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
      <span className="text-body font-semibold text-[var(--text-primary)] tabular">{value}</span>
      <span className="text-caption text-[var(--text-tertiary)] hidden lg:inline">{label}</span>
    </div>
  );
}

export function WarmupPanel({ onAddMailbox }: { onAddMailbox?: () => void }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['warmup'], queryFn: smtpApi.getWarmup });
  const [config, setConfig] = useState<WarmupAccountStatus | null>(null);

  const pause = useMutation({
    mutationFn: (id: string) => smtpApi.setWarmup(id, { enabled: false }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['warmup'] }); qc.invalidateQueries({ queryKey: ['smtp-accounts'] }); toast.success('Warm-up paused'); },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to pause warm-up'),
  });

  if (!data) return null;

  const eligible = data.accounts.filter((a) => a.is_verified);
  const ready = data.network_joined > 0
    ? data.total_warming >= 1
    : eligible.length >= 2 && data.total_warming >= 2;

  return (
    <>
      <div className="flex items-center gap-2 mb-2.5">
        <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-amber-500/12"><Flame className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" /></span>
        <h2 className="text-heading font-semibold text-[var(--text-primary)]">Warm-up</h2>
        <span className="text-body text-[var(--text-tertiary)]">— build reputation before you send at volume</span>
        {data.total_warming > 0 && <span className="ml-1 text-caption font-medium text-amber-700 dark:text-amber-400 bg-amber-500/10 px-1.5 h-[18px] inline-flex items-center rounded">{data.total_warming} warming</span>}
      </div>

      {/*
        * What this pool can actually achieve, said out loud.
        *
        * Reputation is held per sending domain BY EACH RECEIVING PROVIDER.
        * Warming three mailboxes on one domain at one provider is internal
        * delivery - Gmail, Outlook and Yahoo never see it, so it teaches
        * the only audiences that matter nothing at all. The panel used to
        * report a peer count, which let exactly that read as success.
        */}
      {data.total_warming > 0 && data.pool_quality !== 'mixed' && (
        <div
          className="mb-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3"
          data-pool-quality={data.pool_quality}
        >
          <p className="text-body font-medium text-[var(--text-primary)]">
            {data.pool_quality === 'none'
              ? 'Warm-up has nowhere to send'
              : data.pool_quality === 'internal'
                ? 'These mailboxes are only warming each other'
                : 'These mailboxes are all at one provider'}
          </p>
          <p className="mt-1 text-caption leading-relaxed text-[var(--text-secondary)]">{data.pool_note}</p>
          <p className="mt-1.5 text-caption leading-relaxed text-[var(--text-tertiary)]">
            The daily ramp below works regardless, and it is the part with the most
            evidence behind it — along with authenticating the domain, keeping bounces
            low, and earning real replies.
          </p>
        </div>
      )}

      <NetworkCard summary={data} />

      {!ready && <SetupGuide summary={data} onAddMailbox={onAddMailbox} onEnable={(a) => setConfig(a)} />}

      {eligible.length > 0 && (
      <Card padding="none" className="overflow-hidden mb-6">
        {eligible.map((a, i) => {
          const pct = a.ramp_days > 0 ? Math.min(100, Math.round((a.day / a.ramp_days) * 100)) : 0;
          return (
            <div key={a.id} className={cn('p-3.5 flex flex-col sm:flex-row sm:items-center gap-3', i > 0 && 'border-t border-[var(--border-subtle)]')}>
              <div className="min-w-0 sm:w-56 flex items-center gap-2.5">
                <span className={cn('flex items-center justify-center w-8 h-8 rounded-lg flex-shrink-0', a.warmup_mode ? 'bg-amber-500/10' : 'bg-[var(--bg-elevated)]')}>
                  {a.complete ? <ShieldCheck className="h-4 w-4 text-emerald-500" /> : <Flame className={cn('h-4 w-4', a.warmup_mode ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--text-tertiary)]')} />}
                </span>
                <div className="min-w-0">
                  <p className="text-strong font-medium text-[var(--text-primary)] truncate">{a.from_name || a.label}</p>
                  <p className="text-caption text-[var(--text-tertiary)] truncate">{a.email_address}</p>
                  {a.warmup_network && <p className="text-micro text-[var(--indigo)] mt-0.5 inline-flex items-center gap-1"><Users className="h-3 w-3" /> In the network</p>}
                </div>
              </div>

              {/* Progress */}
              <div className="flex-1 min-w-0">
                {a.warmup_mode ? (
                  <>
                    <div className="flex items-center justify-between text-caption mb-1">
                      <span className="text-[var(--text-secondary)]">
                        {a.complete ? <span className="text-emerald-600 dark:text-emerald-400 font-medium">Ramp complete · full volume</span> : <>Day {a.day} of {a.ramp_days} · sending up to <span className="font-semibold text-[var(--text-primary)]">{a.allowance}/day</span></>}
                      </span>
                      <span className="text-[var(--text-tertiary)] tabular">
                        {!a.complete && a.ramp_days > a.day && `~${a.ramp_days - a.day}d left · `}{pct}%
                      </span>
                    </div>
                    <div className="h-1.5 bg-[var(--bg-elevated)] rounded-full overflow-hidden">
                      <div className={cn('h-full transition-all duration-500', a.complete ? 'bg-emerald-500' : 'bg-amber-500')} style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex items-center gap-4 mt-2">
                      <Metric icon={Send} value={a.sent_7d} label="sent" />
                      <Metric icon={TrendingUp} value={a.received_7d} label="received" />
                      <Metric icon={Reply} value={a.replied_7d} label="replied" />
                      <Metric icon={MailCheck} value={a.rescued_7d} label="rescued" />
                    </div>
                  </>
                ) : (
                  <p className="text-body text-[var(--text-tertiary)]">Warm-up is off. Enable it to ramp this mailbox safely.</p>
                )}
              </div>

              {/* Actions */}
              <div className="flex items-center gap-1.5 flex-shrink-0 sm:justify-end">
                {a.warmup_mode ? (
                  <>
                    <button onClick={() => setConfig(a)} className="icon-btn h-7 w-7" title="Configure warm-up" aria-label="Configure warm-up"><Settings2 className="h-3.5 w-3.5" /></button>
                    <button onClick={() => pause.mutate(a.id)} className="icon-btn h-7 w-7" title="Pause warm-up" aria-label="Pause warm-up"><Pause className="h-3.5 w-3.5" /></button>
                  </>
                ) : (
                  <button onClick={() => setConfig(a)} className="icon-btn h-7 px-2.5 text-caption whitespace-nowrap"><Play className="h-3 w-3" /> Enable</button>
                )}
              </div>
            </div>
          );
        })}
      </Card>
      )}

      {config && <ConfigModal account={config} onClose={() => setConfig(null)} />}
    </>
  );
}
