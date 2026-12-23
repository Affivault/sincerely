import { Fragment, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, Send, Square } from 'lucide-react';
import { BROADCAST_AUDIENCES, BROADCAST_FOOTER, EMAIL_COLUMN, formatDateTime, type AdminBroadcast, type AdminBroadcastAudience, type AdminBroadcastKind } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { Segmented } from '../ui/Segmented';
import { Chip } from '../ui/Chip';
import { useConfirm } from '../ui/ConfirmDialog';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { Banner, Meter, Nothing, Section, errMsg, inputCls, useAdminAction } from './adminUi';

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

/** The group as it reads inside a sentence. */
const AUDIENCE_SAYS: Record<AdminBroadcastAudience, string> = { everyone: 'everyone', paying: 'paying accounts', trialing: 'accounts on a trial', free: 'free accounts', lapsed: 'lapsed accounts' };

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
      <div className="space-y-10">
        <div className="space-y-2 empty:hidden">
          {!data.ready && <Banner tone="warn" icon={AlertTriangle}>Broadcasts need database migration 124. Until it is run you can write and test, but not send.</Banner>}
          {!data.from && <Banner tone="warn" icon={AlertTriangle}>Your own account has no connected, tested mailbox, and broadcasts go from it. Connect one in Email accounts first.</Banner>}
          {sending && (
            <Banner
              tone="info"
              icon={Send}
              action={<Button size="sm" variant="secondary" disabled={stop.isPending} onClick={() => stop.mutate(sending.id)}><Square className="h-3 w-3" /> Stop</Button>}
            >
              Sending “{sending.subject}”: {sending.sent.toLocaleString()} of {sending.recipients.toLocaleString()} gone{sending.failed ? `, ${sending.failed} failed` : ''}.
              <Meter progress used={sending.sent} of={sending.recipients} className="mt-2 max-w-sm" />
            </Banner>
          )}
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-12 gap-y-10 items-start">
          <Section title="Write it">
            <div className="space-y-5">
              <div>
                <Segmented size="sm" label="Kind of email" value={kind} onChange={setKind} options={KINDS} />
                <p className="mt-2 text-body text-[var(--text-tertiary)]">
                  {kind === 'update' ? 'Skips anyone who turned product updates off.' : 'For outages, terms and billing changes. Reaches everyone in the group.'}
                </p>
              </div>
              <div>
                <p className="text-body text-[var(--text-secondary)] mb-1.5">Who it goes to</p>
                <div className="flex gap-1.5 flex-wrap">
                  {BROADCAST_AUDIENCES.map((a) => <Chip key={a.id} size="md" title={a.hint} active={audience === a.id} onClick={() => setAudience(a.id)}>{a.label}</Chip>)}
                </div>
                <p className="mt-2 text-body text-[var(--text-tertiary)] tabular">
                  {preview.isLoading ? 'Counting…' : preview.isError ? 'Could not count them.' : (
                    <>
                      <span className="font-medium text-[var(--text-primary)]">{count.toLocaleString()} account{count === 1 ? '' : 's'}</span>
                      {preview.data && preview.data.skipped > 0 && `, ${preview.data.skipped.toLocaleString()} skipped (product updates off)`}
                      {count > 0 && `. Takes about ${minutes} minute${minutes === 1 ? '' : 's'} to send.`}
                      {preview.data && preview.data.sample.length > 0 && <span className="block truncate">{preview.data.sample.join(', ')}{count > preview.data.sample.length ? ` and ${(count - preview.data.sample.length).toLocaleString()} more` : ''}</span>}
                    </>
                  )}
                </p>
              </div>
              <label className="block text-body text-[var(--text-secondary)]">
                Subject
                <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={180} placeholder="What's new in Sincerely this month" className={cn(inputCls, 'mt-1.5 text-strong')} />
              </label>
              <div>
                <label className="block text-body text-[var(--text-secondary)]">
                  Email
                  <textarea
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    rows={11}
                    placeholder={'Hi {{first_name}},\n\nWrite it as you would to one person. A blank line starts a new paragraph, and lines that start with "- " become a list.'}
                    className={cn(inputCls, 'mt-1.5 h-auto py-2.5 text-strong leading-relaxed resize-y')}
                  />
                </label>
                <p className="mt-1.5 text-body text-[var(--text-tertiary)]">
                  {'{{first_name}}'} becomes their first name, or “there”. A line at the bottom says why they got it{kind === 'update' ? ' and how to turn these off' : ''}.
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  disabled={!ready || !data.from || !data.ready || count === 0 || !!sending || send.isPending}
                  onClick={() => confirm({
                    title: `Email ${count.toLocaleString()} account${count === 1 ? '' : 's'}?`,
                    body: `“${subject.trim()}” goes to ${AUDIENCE_SAYS[audience]} from ${data.from}, one every few seconds. You can stop it part way, but what has gone cannot be called back.`,
                    confirmLabel: 'Send it',
                  }, () => send.mutate(undefined, { onSuccess: () => { setSubject(''); setBody(''); } }))}
                >
                  <Send className="h-3.5 w-3.5" /> {send.isPending ? 'Starting…' : count > 0 ? `Send to ${count.toLocaleString()}` : 'Send'}
                </Button>
                <Button variant="secondary" disabled={!ready || !data.from || test.isPending} onClick={() => test.mutate(undefined)}>
                  {test.isPending ? 'Sending test…' : 'Send me a test'}
                </Button>
              </div>
            </div>
          </Section>

          <Section title="How it reads" className="xl:sticky xl:top-[calc(var(--frame-top,52px)+28px)]">
            <Letter kind={kind} from={data.from} subject={subject} body={body} />
          </Section>
        </div>

        <Section title="Sent before">
          {data.broadcasts.length === 0 ? (
            <Nothing>Nothing sent yet.</Nothing>
          ) : (
            <ul className="border-y border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
              {data.broadcasts.map((b) => (
                <li key={b.id}>
                  <details className="group/b">
                    <summary className="flex items-center gap-3 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                      <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)] transition-transform group-open/b:rotate-90" />
                      <span className="flex-1 min-w-0">
                        <span className="block truncate text-strong font-medium text-[var(--text-primary)]">{b.subject}</span>
                        <span className="mt-0.5 block text-body text-[var(--text-tertiary)]">
                          {b.kind === 'update' ? 'Product update' : 'Service notice'} to {AUDIENCE_SAYS[b.audience]}, {formatDateTime(b.created_at)} by {b.sent_by}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className={cn('block text-body font-medium', STATUS[b.status].cls)}>{STATUS[b.status].word}</span>
                        <span className="mt-0.5 block text-body tabular text-[var(--text-tertiary)]">
                          {b.sent.toLocaleString()} of {b.recipients.toLocaleString()}{b.failed ? `, ${b.failed} failed` : ''}{b.skipped ? `, ${b.skipped} opted out` : ''}
                        </span>
                      </span>
                    </summary>
                    <div className="mb-4 ml-[26px] max-w-[72ch] rounded-lg bg-[var(--bg-muted)] p-4 text-strong leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">{b.body}</div>
                    {b.error && <p className="mb-4 ml-[26px] text-body text-red-600 dark:text-red-400">Last error: {b.error}</p>}
                  </details>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}

const asMaya = (text: string) => text.replace(/\{\{\s*first_?name\s*\}\}/gi, () => 'Maya');

/** The email as one person will read it, following the same rules the server sends by. */
function Letter({ from, subject, body, kind }: { from: string | null; subject: string; body: string; kind: AdminBroadcastKind }) {
  const blocks = asMaya(body).trim().split(/\n{2,}/).filter(Boolean);
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[shadow:var(--shadow-card)] overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[var(--border-subtle)]">
        <p className={cn('text-heading font-medium tracking-[-0.015em] break-words', subject.trim() ? 'text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]')}>{asMaya(subject).trim() || 'Subject'}</p>
        <p className="mt-0.5 text-body text-[var(--text-tertiary)] truncate">From {from || 'your mailbox'} to Maya</p>
      </div>
      <div className="px-5 py-5 min-h-[260px] space-y-3.5 text-strong leading-relaxed text-[var(--text-primary)] break-words">
        {blocks.length === 0 ? <p className="text-[var(--text-tertiary)]">What you write shows here as it will arrive.</p> : blocks.map((b, i) => <Block key={i} text={b} />)}
        {blocks.length > 0 && <p className="pt-2 text-body text-[var(--text-tertiary)]">{BROADCAST_FOOTER[kind]}</p>}
      </div>
    </div>
  );
}

function Block({ text }: { text: string }): ReactNode {
  const lines = text.split('\n');
  if (lines.every((l) => EMAIL_COLUMN.test(l))) {
    return (
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {lines.map((l, i) => {
          const m = /^(.*?) {2,}(.*)$/.exec(l)!;
          return <Fragment key={i}><dt className="text-[var(--text-secondary)]">{m[1]}</dt><dd className="font-semibold">{m[2]}</dd></Fragment>;
        })}
      </dl>
    );
  }
  const items = lines.filter((l) => l.startsWith('- '));
  if (items.length && lines.slice(1).every((l) => l.startsWith('- '))) {
    return (
      <div>
        {!lines[0].startsWith('- ') && <p className="mb-1 font-semibold">{lines[0]}</p>}
        <ul className="list-disc pl-5 space-y-1">{items.map((l, i) => <li key={i}>{l.slice(2)}</li>)}</ul>
      </div>
    );
  }
  return <p className="whitespace-pre-line">{text}</p>;
}
