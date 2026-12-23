import { Fragment, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, Loader2, Send, Square, Undo2, Wand2 } from 'lucide-react';
import {
  AUDIENCE_QUESTIONS, AUDIENCE_SEGMENTS, BROADCAST_FOOTER, EMAIL_COLUMN, audienceOf, audienceSays, formatDateTime, parseAudience,
  type AdminBroadcast, type AdminBroadcastAudience, type AdminBroadcastKind,
} from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { useAuth } from '../../context/AuthContext';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { Segmented } from '../ui/Segmented';
import { Chip } from '../ui/Chip';
import { useConfirm } from '../ui/ConfirmDialog';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { Banner, Meter, Nothing, Section, errMsg, inputCls, useAdminAction } from './adminUi';

/*
 * One email from the owners to every account, or a group of them, written
 * by hand or by Relay from a sentence saying what it is about. It goes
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

/** What people most often ask for once there is a draft. */
const CHANGES = ['Make it shorter', 'Make it warmer', 'Make it more direct', 'Give it a better subject line'];

interface Draft { subject: string; body: string; audience: AdminBroadcastAudience; check: string[] }

export function AdminBroadcasts() {
  const confirm = useConfirm();
  const { user } = useAuth();
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<AdminBroadcastAudience>('everyone');
  const [kind, setKind] = useState<AdminBroadcastKind>('update');
  const [ask, setAsk] = useState('');
  /** What Relay wants settled before this goes. */
  const [check, setCheck] = useState<string[]>([]);
  /** Relay chose the group on the last write. */
  const [picked, setPicked] = useState(false);
  /** The email as it was before Relay last touched it. */
  const [before, setBefore] = useState<Draft | null>(null);
  const [testTo, setTestTo] = useState('');

  const list = useQuery({
    queryKey: ['admin', 'broadcasts'],
    queryFn: adminApi.broadcasts,
    // Watch a send go out; otherwise leave it be.
    refetchInterval: (q) => (q.state.data?.broadcasts.some((b) => b.status === 'sending') ? 5000 : false),
  });
  const preview = useQuery({
    queryKey: ['admin', 'broadcast-preview', audience, kind],
    queryFn: () => adminApi.broadcastPreview(audience, kind),
    // The counts on the other groups stay put while this one is worked out.
    placeholderData: keepPreviousData,
  });
  const counting = preview.isLoading || preview.isPlaceholderData;

  const input = { subject: subject.trim(), body: body.trim(), audience, kind };
  const write = useAdminAction(
    ({ ask: what, change }: { ask: string; change: boolean }) => adminApi.writeBroadcast({ ask: what, kind, audience, draft: change ? { subject, body } : null }),
    'Relay has written it. Read it through before you send.',
    'Relay could not write it.',
  );
  const askRelay = (what: string, change: boolean) => write.mutate({ ask: what, change }, {
    onSuccess: (w) => {
      setBefore({ subject, body, audience, check });
      setSubject(w.subject);
      setBody(w.body);
      setCheck(w.check);
      setPicked(!!w.audience);
      if (w.audience) setAudience(w.audience);
      setAsk('');
    },
  });
  const undo = () => {
    if (!before) return;
    setSubject(before.subject); setBody(before.body); setAudience(before.audience); setCheck(before.check);
    setBefore(null); setPicked(false);
  };
  const segments = parseAudience(audience) ?? [];
  const choose = (ids: string[]) => { setAudience(audienceOf(ids)); setPicked(false); };

  const test = useAdminAction(() => adminApi.broadcastTest({ ...input, to: testTo.trim() || undefined }), (r) => `Test sent to ${r.to}.`, 'The test could not be sent.');
  const send = useAdminAction(() => adminApi.sendBroadcast(input), (b) => `Sending to ${b.recipients.toLocaleString()} account${b.recipients === 1 ? '' : 's'}.`, 'The broadcast could not be started.');
  const stop = useAdminAction((id: string) => adminApi.stopBroadcast(id), 'Stopping after the email going out now.', 'It could not be stopped.');

  const data = list.data;
  const sending = data?.broadcasts.find((b) => b.status === 'sending');
  const ready = !!subject.trim() && body.trim().length >= 10;
  const count = counting ? 0 : preview.data?.recipients ?? 0;
  const drafted = !!(subject.trim() || body.trim());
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
            <div className="space-y-6">
              <form
                className="rounded-lg border border-[var(--pen-line)] bg-[var(--pen-tint)] p-4"
                onSubmit={(e) => { e.preventDefault(); if (ask.trim().length >= 3 && data.ai && !write.isPending) askRelay(ask.trim(), drafted); }}
              >
                <label className="block text-strong font-medium text-[var(--text-primary)]">
                  {drafted ? 'Ask Relay to change it' : 'Tell Relay what to send'}
                  <textarea
                    value={ask}
                    onChange={(e) => setAsk(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit(); }}
                    rows={drafted ? 2 : 4}
                    maxLength={4000}
                    disabled={!data.ai || write.isPending}
                    placeholder={drafted
                      ? 'Mention that it is on every plan, and drop the second paragraph'
                      : 'Write to people whose trial ended. Tell them Relay now drafts their replies, and that the code COMEBACK takes 20% off their first month until 15 January.'}
                    className={cn(inputCls, 'mt-2 h-auto py-2.5 font-normal text-strong leading-relaxed resize-y')}
                  />
                </label>
                {drafted && data.ai && (
                  <div className="mt-2.5 flex gap-1.5 flex-wrap">
                    {CHANGES.map((c) => (
                      <Button key={c} type="button" size="sm" variant="secondary" disabled={write.isPending} onClick={() => askRelay(c, true)}>{c}</Button>
                    ))}
                  </div>
                )}
                <div className="mt-3 flex items-center gap-2 flex-wrap">
                  <Button type="submit" disabled={!data.ai || ask.trim().length < 3 || write.isPending}>
                    {write.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                    {write.isPending ? 'Writing…' : drafted ? 'Change it' : 'Write it'}
                  </Button>
                  {drafted && (
                    <Button type="button" variant="ghost" disabled={!data.ai || ask.trim().length < 3 || write.isPending} onClick={() => askRelay(ask.trim(), false)}>Write a new one instead</Button>
                  )}
                  {before && <Button type="button" variant="ghost" disabled={write.isPending} onClick={undo}><Undo2 className="h-3.5 w-3.5" /> Undo</Button>}
                </div>
                <p className="mt-2.5 text-body text-[var(--text-secondary)]">
                  {data.ai
                    ? 'Relay writes the subject and the whole email, signs it from you, and picks the group if you name one. It only uses facts you give it, so include dates, prices and codes.'
                    : 'Relay has no AI model right now, so write it by hand below. Check the AI switch in Settings, and the AI key on the server.'}
                </p>
              </form>
              {check.length > 0 && (
                <Banner tone="warn" icon={AlertTriangle}>
                  <span className="font-medium">Check before you send</span>
                  <ul className="mt-1 list-disc pl-4 space-y-0.5">{check.map((c, i) => <li key={i}>{c}</li>)}</ul>
                </Banner>
              )}
              <div>
                <Segmented size="sm" label="Kind of email" value={kind} onChange={setKind} options={KINDS} />
                <p className="mt-2 text-body text-[var(--text-tertiary)]">
                  {kind === 'update' ? 'Skips anyone who turned product updates off.' : 'For outages, terms and billing changes. Reaches everyone in the group.'}
                </p>
              </div>
              <div>
                <div className="flex items-center justify-between gap-3 mb-3">
                  <p className="text-body text-[var(--text-secondary)]">Who it goes to</p>
                  <Chip active={segments.length === 0} title="Every account with a confirmed email" onClick={() => choose([])}>Everyone</Chip>
                </div>
                <div className="space-y-3">
                  {AUDIENCE_QUESTIONS.map((q) => (
                    <div key={q.id} role="group" aria-label={q.label} className="grid grid-cols-1 sm:grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                      <span className="text-body text-[var(--text-tertiary)] sm:pt-1">{q.label}</span>
                      <div className="flex gap-1.5 flex-wrap">
                        {AUDIENCE_SEGMENTS.filter((s) => s.question === q.id).map((s) => {
                          const on = segments.includes(s.id);
                          const n = preview.data?.counts?.[s.id];
                          return (
                            <Chip key={s.id} title={s.hint} active={on} onClick={() => choose(on ? segments.filter((id) => id !== s.id) : [...segments, s.id])}>
                              {s.label}{n !== undefined && <span className="tabular opacity-60">{n.toLocaleString()}</span>}
                            </Chip>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-body text-[var(--text-primary)]">
                  Goes to {audienceSays(audience)}.{picked && <span className="text-[var(--pen)]"> Relay picked this group from what you asked.</span>}
                </p>
                <p className="mt-1 text-body text-[var(--text-tertiary)] tabular">
                  {counting ? 'Counting…' : preview.isError ? 'Could not count them.' : (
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
                <input value={subject} readOnly={write.isPending} onChange={(e) => setSubject(e.target.value)} maxLength={180} placeholder="What's new in Sincerely this month" className={cn(inputCls, 'mt-1.5 text-strong')} />
              </label>
              <div>
                <label className="block text-body text-[var(--text-secondary)]">
                  Email
                  <textarea
                    value={body}
                    readOnly={write.isPending}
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
              <div>
                <label htmlFor="broadcast-test-to" className="block text-body text-[var(--text-secondary)]">Send a test first</label>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    id="broadcast-test-to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && ready && data.from && !test.isPending) test.mutate(undefined); }}
                    placeholder={user?.email || 'you@company.com'} className={cn(inputCls, 'flex-1 min-w-0')}
                  />
                  <Button variant="secondary" className="shrink-0" disabled={!ready || !data.from || test.isPending || write.isPending} onClick={() => test.mutate(undefined)}>
                    {test.isPending ? 'Sending test…' : 'Send test email'}
                  </Button>
                </div>
                <p className="mt-1.5 text-body text-[var(--text-tertiary)]">
                  {!data.from ? 'Connect a mailbox to your own account to send one.' : !ready ? 'Write the subject and the email, and you can send yourself a copy.' : 'Goes to you unless you type another address. It arrives as customers will see it, with [Test] in the subject.'}
                </p>
              </div>
              <div>
                <Button
                  disabled={!ready || !data.from || !data.ready || count === 0 || !!sending || send.isPending || write.isPending}
                  onClick={() => confirm({
                    title: `Email ${count.toLocaleString()} account${count === 1 ? '' : 's'}?`,
                    body: `“${subject.trim()}” goes to ${audienceSays(audience)} from ${data.from}, one every few seconds. You can stop it part way, but what has gone cannot be called back.`,
                    confirmLabel: 'Send it',
                  }, () => send.mutate(undefined, { onSuccess: () => { setSubject(''); setBody(''); setCheck([]); setBefore(null); setPicked(false); } }))}
                >
                  <Send className="h-3.5 w-3.5" /> {send.isPending ? 'Starting…' : count > 0 ? `Send to ${count.toLocaleString()}` : 'Send'}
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
                          {b.kind === 'update' ? 'Product update' : 'Service notice'} to {audienceSays(b.audience)}, {formatDateTime(b.created_at)} by {b.sent_by}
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
