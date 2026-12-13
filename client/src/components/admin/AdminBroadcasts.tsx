import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, History, Megaphone, Send, Square } from 'lucide-react';
import { BROADCAST_AUDIENCES, formatDateTime, type AdminBroadcast, type AdminBroadcastAudience, type AdminBroadcastKind } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { Segmented } from '../ui/Segmented';
import { useConfirm } from '../ui/ConfirmDialog';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { Banner, Card, errMsg, inputCls, useAdminAction } from './adminUi';

/*
 * One email from the owners to every account, or a group of them. It goes
 * from the signed-in owner's own mailbox, one at a time with a few seconds
 * between, so a reply comes straight back to a person. Product updates skip
 * anyone who switched them off; a service notice reaches everyone.
 */

const KINDS: Array<{ value: AdminBroadcastKind; label: string }> = [
  { value: 'update', label: 'Product update' },
  { value: 'service', label: 'Service notice' },
];

const STATUS: Record<AdminBroadcast['status'], { word: string; cls: string }> = {
  sending: { word: 'Sending', cls: 'text-[var(--indigo-text)]' },
  sent: { word: 'Sent', cls: 'text-emerald-700 dark:text-emerald-400' },
  failed: { word: 'Failed', cls: 'text-red-600 dark:text-red-400' },
  stopped: { word: 'Stopped', cls: 'text-[var(--text-secondary)]' },
  interrupted: { word: 'Cut off by a restart', cls: 'text-amber-700 dark:text-amber-400' },
};

const audienceLabel = (a: AdminBroadcastAudience) => BROADCAST_AUDIENCES.find((x) => x.id === a)?.label || a;

export function AdminBroadcasts() {
  const confirm = useConfirm();
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<AdminBroadcastAudience>('everyone');
  const [kind, setKind] = useState<AdminBroadcastKind>('update');

  const list = useQuery({
    queryKey: ['admin', 'broadcasts'],
    queryFn: adminApi.broadcasts,
    // Watch a send go out; otherwise leave it be.
    refetchInterval: (q) => (q.state.data?.broadcasts.some((b) => b.status === 'sending') ? 5000 : false),
  });
  const preview = useQuery({
    queryKey: ['admin', 'broadcast-preview', audience, kind],
    queryFn: () => adminApi.broadcastPreview(audience, kind),
  });

  const input = { subject: subject.trim(), body: body.trim(), audience, kind };
  const test = useAdminAction(() => adminApi.broadcastTest(input), (r) => `Test sent to ${r.to}.`, 'The test could not be sent.');
  const send = useAdminAction(() => adminApi.sendBroadcast(input), (b) => `Sending to ${b.recipients.toLocaleString()} account${b.recipients === 1 ? '' : 's'}.`, 'The broadcast could not be started.');
  const stop = useAdminAction((id: string) => adminApi.stopBroadcast(id), 'Stopping after the email going out now.', 'It could not be stopped.');

  const data = list.data;
  const sending = data?.broadcasts.find((b) => b.status === 'sending');
  const ready = !!subject.trim() && body.trim().length >= 10;
  const count = preview.data?.recipients ?? 0;
  const minutes = Math.max(1, Math.round((count * 5) / 60));

  const header = <AdminHeader title="Broadcasts" sub="Email every account, or a group of them, from your own mailbox." />;
  if (list.isLoading) return <>{header}<div className="flex justify-center py-16"><Spinner size="lg" /></div></>;
  if (list.isError || !data) return <>{header}<p className="text-body text-[var(--text-tertiary)]">{errMsg(list.error, 'Broadcasts could not be loaded.')}</p></>;

  return (
    <>
      {header}
      <div className="space-y-4">
        {!data.ready && <Banner tone="warn" icon={AlertTriangle}>Broadcasts need database migration 124. Until it is run you can write and test, but not send.</Banner>}
        {!data.from && <Banner tone="warn" icon={AlertTriangle}>Your own account has no connected, tested mailbox, and broadcasts go from it. Connect one in Mailboxes first.</Banner>}
        {sending && (
          <Banner
            tone="info"
            icon={Send}
            action={<Button size="sm" variant="secondary" disabled={stop.isPending} onClick={() => stop.mutate(sending.id)}><Square className="h-3 w-3" />Stop</Button>}
          >
            Sending “{sending.subject}”: {sending.sent.toLocaleString()} of {sending.recipients.toLocaleString()} gone{sending.failed ? `, ${sending.failed} failed` : ''}.
          </Banner>
        )}

        <Card title="New broadcast" icon={Megaphone} aside={data.from ? <span className="text-caption text-[var(--text-tertiary)]">From {data.from}</span> : undefined}>
          <div className="space-y-3">
            <div className="flex items-center gap-3 flex-wrap">
              <Segmented size="sm" label="Kind of email" value={kind} onChange={setKind} options={KINDS} />
              <span className="text-caption text-[var(--text-tertiary)]">
                {kind === 'update' ? 'Skips anyone who turned product updates off.' : 'For outages, terms and billing changes. Reaches everyone in the group.'}
              </span>
            </div>
            <div>
              <p className="text-caption text-[var(--text-tertiary)] mb-1">Who it goes to</p>
              <div className="flex gap-1.5 flex-wrap">
                {BROADCAST_AUDIENCES.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    title={a.hint}
                    onClick={() => setAudience(a.id)}
                    className={cn(
                      'h-8 px-3 rounded-lg border text-body font-medium transition-colors',
                      audience === a.id
                        ? 'border-[var(--indigo)] bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)] text-[var(--indigo-text)]'
                        : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]',
                    )}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-caption text-[var(--text-tertiary)] tabular">
                {preview.isLoading ? 'Counting...' : preview.isError ? 'Could not count them.' : (
                  <>
                    {count.toLocaleString()} account{count === 1 ? '' : 's'}
                    {preview.data && preview.data.skipped > 0 && `, ${preview.data.skipped.toLocaleString()} skipped (product updates off)`}
                    {count > 0 && `. Takes about ${minutes} minute${minutes === 1 ? '' : 's'} to send.`}
                    {preview.data && preview.data.sample.length > 0 && <span className="block truncate">{preview.data.sample.join(', ')}{count > preview.data.sample.length ? ', ...' : ''}</span>}
                  </>
                )}
              </p>
            </div>
            <label className="block text-caption text-[var(--text-tertiary)]">
              Subject
              <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={180} placeholder="What's new in Sincerely this month" className={cn(inputCls, 'mt-1')} />
            </label>
            <label className="block text-caption text-[var(--text-tertiary)]">
              Email
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={10}
                placeholder={'Hi {{first_name}},\n\nWrite it as you would to one person. A blank line starts a new paragraph, and lines that start with "- " become a list.'}
                className={cn(inputCls, 'mt-1 h-auto py-2 leading-relaxed resize-y')}
              />
            </label>
            <p className="text-caption text-[var(--text-tertiary)]">
              {'{{first_name}}'} becomes their first name, or “there”. A line at the bottom says why they got it{kind === 'update' ? ' and how to turn these off' : ''}.
            </p>
            <div className="flex items-center gap-2 flex-wrap">
              <Button size="sm" variant="secondary" disabled={!ready || !data.from || test.isPending} onClick={() => test.mutate(undefined)}>
                {test.isPending ? 'Sending test...' : 'Send me a test'}
              </Button>
              <Button
                size="sm"
                disabled={!ready || !data.from || !data.ready || count === 0 || !!sending || send.isPending}
                onClick={() => confirm({
                  title: `Email ${count.toLocaleString()} account${count === 1 ? '' : 's'}?`,
                  body: `“${subject.trim()}” goes to ${audienceLabel(audience).toLowerCase()} from ${data.from}, one every few seconds. You can stop it part way, but what has gone cannot be called back.`,
                  confirmLabel: 'Send it',
                }, () => send.mutate(undefined, { onSuccess: () => { setSubject(''); setBody(''); } }))}
              >
                <Send className="h-3.5 w-3.5" />{send.isPending ? 'Starting...' : 'Send'}
              </Button>
            </div>
          </div>
        </Card>

        <Card title="Sent before" icon={History}>
          {data.broadcasts.length === 0 ? (
            <p className="text-body text-[var(--text-tertiary)]">Nothing sent yet.</p>
          ) : (
            <ul className="divide-y divide-[var(--border-subtle)] -my-2">
              {data.broadcasts.map((b) => (
                <li key={b.id} className="py-2.5">
                  <details>
                    <summary className="flex items-center gap-3 cursor-pointer list-none">
                      <span className="flex-1 min-w-0">
                        <span className="block truncate text-body font-medium text-[var(--text-primary)]">{b.subject}</span>
                        <span className="block text-caption text-[var(--text-tertiary)]">
                          {audienceLabel(b.audience)} · {b.kind === 'update' ? 'Product update' : 'Service notice'} · {b.sent_by} · {formatDateTime(b.created_at)}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className={cn('block text-caption font-medium', STATUS[b.status].cls)}>{STATUS[b.status].word}</span>
                        <span className="block text-caption tabular text-[var(--text-tertiary)]">
                          {b.sent.toLocaleString()} of {b.recipients.toLocaleString()}{b.failed ? `, ${b.failed} failed` : ''}{b.skipped ? `, ${b.skipped} opted out` : ''}
                        </span>
                      </span>
                    </summary>
                    <div className="mt-2 rounded-lg bg-[color:color-mix(in_srgb,var(--bg-muted)_50%,transparent)] p-3 text-body text-[var(--text-secondary)] whitespace-pre-wrap">{b.body}</div>
                    {b.error && <p className="mt-1.5 text-caption text-red-600 dark:text-red-400">Last error: {b.error}</p>}
                  </details>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
