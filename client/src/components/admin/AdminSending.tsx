import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertOctagon, CheckCircle2, OctagonX } from 'lucide-react';
import { formatDateTime, type AdminMailboxRow } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Avatar } from '../shared/Avatar';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/Segmented';
import { SearchInput } from '../shared/SearchInput';
import { Checkbox } from '../ui/Checkbox';
import { Spinner } from '../ui/Spinner';
import { useConfirm } from '../ui/ConfirmDialog';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { AccountCell, AccountLink, Banner, Figure, Figures, Nothing, ReasonDialog, Section, TableFrame, errMsg, theadCls, trCls, useAdminAction } from './adminUi';

const pct = (n: number, digits = 1) => `${(n * 100).toFixed(digits)}%`;

/*
 * Sending across every account: who is bouncing or drawing spam reports,
 * every mailbox and domain, a pause for one mailbox, a hold for one
 * account, and the switch that stops all sending on the platform.
 */
export function AdminSending() {
  const confirm = useConfirm();
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['admin', 'sending'], queryFn: adminApi.sending });
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'domains' ? 'domains' : 'mailboxes';
  const setView = (v: 'mailboxes' | 'domains') => { const next = new URLSearchParams(params); if (v === 'domains') next.set('view', v); else next.delete('view'); setParams(next, { replace: true }); };
  const [stopping, setStopping] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [q, setQ] = useState('');

  const killMut = useAdminAction(({ on, reason }: { on: boolean; reason?: string }) => adminApi.killSwitch(on, reason), (_r, a) => (a.on ? 'All sending is stopped.' : 'Sending is back on.'), 'The switch could not be changed.');
  const boxMut = useAdminAction(({ id, active }: { id: string; active: boolean }) => adminApi.setMailboxActive(id, active), (_r, a) => (a.active ? 'Mailbox back on.' : 'Mailbox paused.'), 'The mailbox could not be changed.');
  const holdMut = useAdminAction(({ id, hold }: { id: string; hold: boolean }) => adminApi.sendingHold(id, hold), (_r, a) => (a.hold ? 'Their sending is on hold.' : 'Hold lifted.'), 'The hold could not be changed.');

  const boxes = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.mailboxes || []).filter((m) => (!onlyFlagged || m.flagged) && (!needle || m.email.toLowerCase().includes(needle) || (m.owner_email || '').toLowerCase().includes(needle)));
  }, [data, onlyFlagged, q]);

  const domains = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.domains || []).filter((d) => (!onlyFlagged || d.spf_ok === false || d.dkim_ok === false) && (!needle || d.domain.toLowerCase().includes(needle) || (d.owner_email || '').toLowerCase().includes(needle)));
  }, [data, onlyFlagged, q]);

  if (isLoading) return <><AdminHeader title="Sending" /><div className="flex justify-center py-16"><Spinner size="lg" /></div></>;
  if (isError || !data) return <><AdminHeader title="Sending" /><p className="text-body text-[var(--text-tertiary)]">{errMsg(error, 'Sending could not be loaded.')}</p></>;

  const t = data.totals;
  const kill = data.kill_switch;
  const flaggedCount = data.mailboxes.filter((m) => m.flagged).length;

  return (
    <>
      <AdminHeader
        title="Sending"
        sub={`Every mailbox on Sincerely over the last ${data.days} days. One is flagged at ${pct(data.thresholds.bounce, 0)} bounced or ${pct(data.thresholds.complaint, 1)} spam reports, once it has sent ${data.thresholds.min_sent}.`}
        actions={!kill && <Button variant="secondary" className="text-red-700 dark:text-red-400" onClick={() => setStopping(true)}><OctagonX className="h-3.5 w-3.5" /> Stop all sending</Button>}
      />

      <div className="space-y-10">
        {kill && (
          <Banner
            tone="danger"
            icon={OctagonX}
            action={(
              <Button variant="secondary" disabled={killMut.isPending} onClick={() => confirm({ title: 'Turn sending back on?', body: 'Every account starts sending again on its next run.', confirmLabel: 'Turn sending on' }, () => killMut.mutate({ on: false }))}>
                Turn sending on
              </Button>
            )}
          >
            <p className="text-strong font-medium">All sending is stopped</p>
            <p className="text-[var(--text-secondary)]">Since {formatDateTime(kill.at)} by {kill.by}: “{kill.reason}”. Campaigns wait, and pick up where they were when it is turned back on.</p>
          </Banner>
        )}

        <Figures>
          <Figure label="Sent" value={t.sent.toLocaleString()} sub={`Last ${data.days} days`} />
          <Figure label="Bounced" value={pct(t.bounce_rate)} tone={t.bounce_rate >= data.thresholds.bounce ? 'text-red-600 dark:text-red-400' : undefined} sub={`${t.bounced.toLocaleString()} emails`} />
          <Figure label="Spam reports" value={pct(t.complaint_rate, 2)} tone={t.complaint_rate >= data.thresholds.complaint ? 'text-red-600 dark:text-red-400' : undefined} sub={`${t.complained.toLocaleString()} reports`} />
          <Figure label="Mailboxes" value={t.mailboxes.toLocaleString()} sub={`${t.paused_mailboxes} paused, ${flaggedCount} flagged`} />
        </Figures>

        <Section title="Accounts to look at" aside={data.risky.length > 0 && <span className="text-body text-[var(--text-tertiary)] tabular">{data.risky.length}</span>}>
          {data.risky.length === 0 ? (
            <Nothing><span className="inline-flex items-center gap-2"><CheckCircle2 aria-hidden className="h-4 w-4 text-emerald-600 dark:text-emerald-400" /> No account is over the lines.</span></Nothing>
          ) : (
            <ul className="border-y border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
              {data.risky.map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-3">
                  <Avatar email={r.email} size="lg" />
                  <div className="min-w-0 flex-1">
                    <AccountLink id={r.id} tab="account" className="block truncate text-strong font-medium text-[var(--text-primary)] hover:underline underline-offset-2">{r.email}</AccountLink>
                    <p className="mt-0.5 text-body text-red-600 dark:text-red-400">{r.reasons.join(', ')} <span className="text-[var(--text-tertiary)]">of {r.sent.toLocaleString()} sent{r.held ? '. Their sending is on hold' : ''}</span></p>
                  </div>
                  {r.held
                    ? <Button variant="secondary" disabled={holdMut.isPending} onClick={() => holdMut.mutate({ id: r.id, hold: false })}>Lift hold</Button>
                    : <Button variant="secondary" disabled={holdMut.isPending} onClick={() => confirm({ title: 'Hold all their sending?', body: `Nothing ${r.email} sends goes out until you lift it.`, confirmLabel: 'Hold sending' }, () => holdMut.mutate({ id: r.id, hold: true }))}>Hold sending</Button>}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <div>
          <div className="flex items-center gap-x-4 gap-y-2 flex-wrap mb-3">
            <Segmented label="Mailboxes or domains" value={view} onChange={setView} options={[{ value: 'mailboxes', label: `Mailboxes ${data.mailboxes.length.toLocaleString()}` }, { value: 'domains', label: `Domains ${data.domains.length.toLocaleString()}` }]} />
            <SearchInput value={q} onChange={setQ} placeholder={view === 'domains' ? 'Find a domain or account' : 'Find a mailbox or account'} className="w-full sm:w-64" />
            <span className="flex-1" />
            <label className="inline-flex items-center gap-2 text-body text-[var(--text-secondary)] cursor-pointer">
              <Checkbox checked={onlyFlagged} onChange={setOnlyFlagged} aria-label={view === 'domains' ? 'Missing SPF or DKIM only' : 'Flagged only'} />
              <span onClick={() => setOnlyFlagged((v) => !v)}>{view === 'domains' ? 'Missing SPF or DKIM' : 'Flagged only'}</span>
            </label>
          </div>

          {view === 'mailboxes' ? (
            boxes.length === 0 ? <Nothing>{data.mailboxes.length ? 'No mailbox matches.' : 'No mailboxes connected yet.'}</Nothing> : (
              <TableFrame min={760} footer={boxes.length > 500 ? `Showing the first 500 of ${boxes.length.toLocaleString()}. Search to narrow it.` : undefined}>
                <thead>
                  <tr className={theadCls}>
                    <th>Mailbox</th>
                    <th>Account</th>
                    <th className="text-right">Sent</th>
                    <th className="text-right">Bounced</th>
                    <th className="text-right">Spam</th>
                    <th>State</th>
                    <th><span className="sr-only">Action</span></th>
                  </tr>
                </thead>
                <tbody>
                  {boxes.slice(0, 500).map((m) => <MailboxRow key={m.id} m={m} busy={boxMut.isPending} thresholds={data.thresholds} onToggle={(active) => boxMut.mutate({ id: m.id, active })} />)}
                </tbody>
              </TableFrame>
            )
          ) : domains.length === 0 ? <Nothing>{data.domains.length ? 'No domain matches.' : 'No sending domains yet.'}</Nothing> : (
            <TableFrame min={680} footer={domains.length > 300 ? `Showing the first 300 of ${domains.length.toLocaleString()}. Search to narrow it.` : undefined}>
              <thead>
                <tr className={theadCls}>
                  <th>Domain</th>
                  <th>Account</th>
                  <th>SPF</th>
                  <th>DKIM</th>
                  <th>DMARC</th>
                  <th>Checked</th>
                </tr>
              </thead>
              <tbody>
                {domains.slice(0, 300).map((d) => (
                  <tr key={d.id} className={trCls}>
                    <td className="text-strong font-medium text-[var(--text-primary)]">{d.domain}</td>
                    <td className="max-w-[220px]"><AccountCell id={d.user_id} email={d.owner_email} quiet /></td>
                    <td><Check ok={d.spf_ok} /></td>
                    <td><Check ok={d.dkim_ok} /></td>
                    <td><Check ok={d.dmarc_ok} /></td>
                    <td className="text-[var(--text-tertiary)] whitespace-nowrap">{d.last_checked_at ? formatDateTime(d.last_checked_at) : 'Never'}</td>
                  </tr>
                ))}
              </tbody>
            </TableFrame>
          )}
        </div>
      </div>

      <ReasonDialog
        open={stopping}
        onClose={() => setStopping(false)}
        title="Stop all sending on Sincerely?"
        body="For an emergency: nothing goes out from any account until you turn it back on. Campaigns wait rather than fail."
        confirmLabel="Stop all sending"
        busy={killMut.isPending}
        onConfirm={(reason) => killMut.mutate({ on: true, reason }, { onSuccess: () => setStopping(false) })}
      />
    </>
  );
}

function MailboxRow({ m, busy, thresholds, onToggle }: { m: AdminMailboxRow; busy: boolean; thresholds: { bounce: number; complaint: number }; onToggle: (active: boolean) => void }) {
  const confirm = useConfirm();
  return (
    <tr className={trCls}>
      <td className="max-w-[240px]">
        <span className="flex items-center gap-1.5 min-w-0">
          {m.flagged && <AlertOctagon className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" aria-label="Flagged" />}
          <span className="truncate text-strong font-medium text-[var(--text-primary)]">{m.email}</span>
        </span>
      </td>
      <td className="max-w-[200px] truncate"><AccountCell id={m.user_id} email={m.owner_email} quiet /></td>
      <td className="text-right tabular">{m.sent.toLocaleString()}</td>
      <td className={cn('text-right tabular', m.sent && m.bounce_rate >= thresholds.bounce ? 'text-red-600 dark:text-red-400 font-medium' : 'text-[var(--text-secondary)]')}>{m.sent ? pct(m.bounce_rate) : '—'}</td>
      <td className={cn('text-right tabular', m.sent && m.complaint_rate >= thresholds.complaint ? 'text-red-600 dark:text-red-400 font-medium' : 'text-[var(--text-secondary)]')}>{m.sent ? pct(m.complaint_rate, 2) : '—'}</td>
      <td className="text-caption text-[var(--text-tertiary)] whitespace-nowrap">
        {!m.is_active ? 'Paused' : !m.is_verified ? 'Not verified' : m.autopilot_state && m.autopilot_state !== 'active' ? m.autopilot_state.charAt(0).toUpperCase() + m.autopilot_state.slice(1) : 'Sending'}
      </td>
      <td className="text-right">
        {m.is_active
          ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirm({ title: `Pause ${m.email}?`, body: 'It stops sending at once. Its owner can turn it back on in their settings; hold their sending if it needs to stay off.', confirmLabel: 'Pause mailbox' }, () => onToggle(false))}>Pause</Button>
          : <Button size="sm" variant="ghost" disabled={busy} onClick={() => onToggle(true)}>Turn on</Button>}
      </td>
    </tr>
  );
}

function Check({ ok }: { ok: boolean | null }) {
  if (ok === null || ok === undefined) return <span className="text-[var(--text-tertiary)]">Not checked</span>;
  return (
    <span className={cn('inline-flex items-center gap-1.5', ok ? 'text-[var(--text-secondary)]' : 'font-medium text-red-600 dark:text-red-400')}>
      <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', ok ? 'bg-emerald-500' : 'bg-red-500')} />{ok ? 'Set' : 'Missing'}
    </span>
  );
}
