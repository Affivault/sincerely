import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Power } from 'lucide-react';
import { PLATFORM_SWITCHES, type AdminJobRow, type AdminServiceState } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Spinner } from '../ui/Spinner';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { Banner, Section, Figure, errMsg, Figures, TableFrame, theadCls, trCls } from './adminUi';
import { relTime } from './adminFormat';

/*
 * Is every part of Sincerely up? The services it leans on, every background
 * job by its heartbeat, the send queue, and anything the owners have
 * switched off. Refreshes itself every half minute.
 */

const SERVICE_DOT: Record<AdminServiceState, string> = {
  ok: 'bg-emerald-500', warn: 'bg-amber-500', down: 'bg-red-500', off: 'bg-[var(--text-tertiary)]',
};
const SERVICE_WORD: Record<AdminServiceState, string> = { ok: 'Up', warn: 'Check', down: 'Down', off: 'Off' };

const JOB_DOT: Record<AdminJobRow['health'], string> = {
  ok: 'bg-emerald-500', late: 'bg-amber-500', failing: 'bg-red-500', stalled: 'bg-red-500', never: 'bg-[var(--text-tertiary)]',
};
const JOB_WORD: Record<AdminJobRow['health'], string> = { ok: 'Running', late: 'Late', failing: 'Failing', stalled: 'Stalled', never: 'Not run yet' };

function every(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.round(ms / 3_600_000)} h`;
}

function uptime(s: number): string {
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86_400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86_400)} d`;
}

export function AdminSystem() {
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['admin', 'system'], queryFn: adminApi.system, refetchInterval: 30_000 });

  if (isLoading) return <><AdminHeader title="System" /><div className="flex justify-center py-16"><Spinner size="lg" /></div></>;
  if (isError || !data) return <><AdminHeader title="System" /><p className="text-body text-[var(--text-tertiary)]">{errMsg(error, 'System status could not be loaded.')}</p></>;

  const down = data.services.filter((s) => s.state === 'down').length;
  const badJobs = data.jobs.filter((j) => j.health === 'failing' || j.health === 'stalled');
  const off = PLATFORM_SWITCHES.filter((s) => data.switches[s.id]);
  // Problems first, then the rest in their usual order.
  const rank: Record<AdminJobRow['health'], number> = { stalled: 0, failing: 1, late: 2, never: 4, ok: 3 };
  const jobs = [...data.jobs].sort((a, b) => rank[a.health] - rank[b.health]);

  return (
    <>
      <AdminHeader
        title="System"
        sub={`Server up ${uptime(data.uptime_s)}${data.version ? `, build ${data.version}` : ''}. Checked ${relTime(data.checked_at).toLowerCase()}, again every 30 seconds.`}
      />
      <div className="space-y-10">
        <div className="space-y-2 empty:hidden">
        {data.kill_switch && (
          <Banner tone="danger" icon={Power} action={<Link to="/admin/sending" className="text-body font-medium underline">Sending</Link>}>
            All sending is stopped: “{data.kill_switch.reason}”
          </Banner>
        )}
        {off.length > 0 && (
          <Banner tone="warn" icon={Power} action={<Link to="/admin/settings#switches" className="text-body font-medium underline">Switches</Link>}>
            Off for everyone: {off.map((s) => s.label).join(', ')}.
          </Banner>
        )}
        {(down > 0 || badJobs.length > 0) && (
          <Banner tone="danger" icon={AlertTriangle}>
            {[down ? `${down} service${down === 1 ? ' is' : 's are'} down` : '', badJobs.length ? `Not running properly: ${badJobs.map((j) => j.label).join(', ')}` : ''].filter(Boolean).join('. ')}.
          </Banner>
        )}
        {data.config_problems.map((p) => <Banner key={p} tone="warn" icon={AlertTriangle}>{p}.</Banner>)}
        </div>

        <Figures>
          <Figure label="Emails due now" value={data.queue.due_now.toLocaleString()} sub="Waiting for the sending job" tone={data.queue.due_now > 500 ? 'text-amber-700 dark:text-amber-400' : undefined} />
          <Figure label="Running campaigns" value={data.queue.running_campaigns.toLocaleString()} />
          <Figure label="Active mailboxes" value={data.queue.active_mailboxes.toLocaleString()} />
          <Figure
            label="AI calls since start"
            value={data.ai.calls.toLocaleString()}
            sub={data.ai.failed ? `${data.ai.failed.toLocaleString()} failed and fell back to rules` : 'None failed'}
            tone={data.ai.calls && data.ai.failed / data.ai.calls > 0.2 ? 'text-amber-700 dark:text-amber-400' : undefined}
          />
        </Figures>

        <Section title="Services">
          <ul className="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-2 xl:grid-cols-3 gap-px rounded-lg border border-[var(--border-subtle)] bg-[var(--border-subtle)] overflow-hidden">
            {data.services.map((s) => (
              <li key={s.id} className="bg-[var(--bg-canvas)] px-4 py-3.5">
                <p className="flex items-center gap-2 text-strong font-medium text-[var(--text-primary)]">
                  <span aria-hidden className={cn('h-2 w-2 rounded-full shrink-0', SERVICE_DOT[s.state])} />
                  <span className="flex-1 truncate">{s.name}</span>
                  <span className={cn('text-body font-normal', s.state === 'down' ? 'text-red-600 dark:text-red-400' : s.state === 'warn' ? 'text-amber-700 dark:text-amber-400' : 'text-[var(--text-tertiary)]')}>{SERVICE_WORD[s.state]}</span>
                </p>
                <p className="mt-1 pl-4 text-body leading-relaxed text-[var(--text-tertiary)] break-words">{s.detail}</p>
              </li>
            ))}
            {/* The last row's empty places, so the ground does not show through. */}
            {Array.from({ length: (3 - (data.services.length % 3)) % 3 }, (_, i) => <li key={`x${i}`} aria-hidden className="hidden xl:block bg-[var(--bg-canvas)]" />)}
            {data.services.length % 2 === 1 && <li aria-hidden className="hidden sm:block xl:hidden bg-[var(--bg-canvas)]" />}
          </ul>
        </Section>

        <Section
          title="Background jobs"
          aside={!data.heartbeats_persisted ? <span className="text-caption text-[var(--text-tertiary)]">This server only (migration 078 not run)</span> : undefined}
        >
          <TableFrame min={640}>
              <thead>
                <tr className={theadCls}>
                  <th>Job</th>
                  <th>State</th>
                  <th>Runs every</th>
                  <th>Last good run</th>
                  <th>Last error</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className={trCls}>
                    <td>
                      <p className="text-strong text-[var(--text-primary)] font-medium">{j.label}</p>
                      <p className="text-caption text-[var(--text-tertiary)]">{j.what}</p>
                    </td>
                    <td className="whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-body text-[var(--text-secondary)]">
                        <span className={cn('h-1.5 w-1.5 rounded-full', JOB_DOT[j.health])} />{JOB_WORD[j.health]}
                      </span>
                    </td>
                    <td className="text-[var(--text-secondary)] tabular whitespace-nowrap">{every(j.every_ms)}</td>
                    <td className="text-[var(--text-secondary)] whitespace-nowrap">{j.last_ok_at ? relTime(j.last_ok_at) : '—'}</td>
                    <td className="text-caption text-[var(--text-tertiary)] max-w-[280px]">
                      {j.last_error ? <span title={j.last_error} className="line-clamp-2">{relTime(j.last_error_at)}: {j.last_error}</span> : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableFrame>
        </Section>

        {data.ai.last_error && (
          <Section title="AI model">
            <p className="text-body text-[var(--text-secondary)]">
              Last failure {relTime(data.ai.last_error_at).toLowerCase()}: {data.ai.last_error}.
              {data.ai.last_ok_at ? ` Last good answer ${relTime(data.ai.last_ok_at).toLowerCase()}.` : ' No good answer since the server started.'}
            </p>
            <p className="text-caption text-[var(--text-tertiary)] mt-1">When the model fails, replies are sorted by keyword rules and nothing breaks. Calls by feature are on <Link to="/admin/costs" className="underline">Costs</Link>.</p>
          </Section>
        )}
      </div>
    </>
  );
}
