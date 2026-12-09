/*
 * PROTOTYPE - throwaway Review-step layouts, switched by ?variant= on the
 * real /campaigns/new route. Question: what should Review look like?
 *   A  Current (lives in CampaignCreatePage)
 *   B  Their thread: read the campaign as one person's inbox
 *   C  Launch pad: a sticky launch panel beside a day-by-day plan
 * Never merge to main. Fold the winner in properly, then delete this file.
 */
import { useState, type ReactNode } from 'react';
import { ChevronRight, CornerDownRight, Pencil, Users } from 'lucide-react';
import { previewPersonalization } from '@lemlist/shared';
import { Avatar } from '../../components/shared/Avatar';
import { EmailBody } from '../../components/shared/EmailBody';
import { WithFields, bodyText } from '../../components/campaigns/FlowBuilder';
import { cn } from '../../lib/utils';
import type { Forecast } from './CampaignCreatePage';
import { fmtDay } from './CampaignCreatePage';

export const REVIEW_VARIANTS = [
  { key: 'A', name: 'Current' },
  { key: 'B', name: 'Their thread' },
  { key: 'C', name: 'Launch pad' },
];

export interface ReviewProtoData {
  name: string;
  people: number;
  faces: any[];
  emails: { key: string; subject: string; bodyHtml: string; day: number; gap: number; reply: boolean; hasB: boolean }[];
  seqDays: number;
  sender: { name: string; email: string } | null;
  mailboxCount: number;
  dayText: string;
  windowText: string;
  tzText: string;
  dailyCap: number;
  gapText: string;
  stopOnReply: boolean;
  extras: string[];
  forecast: Forecast;
  blockers: { label: string; where: string | null; go: () => void }[];
  startPicker: ReactNode;
  saveBtn: ReactNode;
  launchBtn: ReactNode;
  onEditSequence: () => void;
  onEditSending: () => void;
  onEditAudience: () => void;
}

const nameOf = (c: any) => [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email;
const lastDateOf = (f: Forecast) => (f.lastDay >= 0 ? f.days[f.lastDay].date : null);

function Blockers({ blockers }: { blockers: ReviewProtoData['blockers'] }) {
  if (!blockers.length) return null;
  return (
    <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-4 py-3">
      <p className="text-body font-semibold text-amber-800 dark:text-amber-300">
        {blockers.length === 1 ? 'One thing to fix before it can go' : `${blockers.length} things to fix before it can go`}
      </p>
      <ul className="mt-1.5 space-y-0.5">
        {blockers.map((b) => (
          <li key={b.label}>
            <button type="button" onClick={b.go} className="group inline-flex items-center gap-1.5 text-body text-[var(--text-primary)] hover:text-[var(--indigo-text)]">
              {b.label}
              {b.where && <span className="text-caption text-[var(--text-tertiary)]">in {b.where}</span>}
              <ChevronRight className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ─── B: Their thread ───────────────────────────────────────── */

export function ReviewVariantB(d: ReviewProtoData) {
  const [picked, setPicked] = useState<any>(null);
  const person = picked || d.faces[0] || null;
  const last = lastDateOf(d.forecast);
  const sender = d.sender ? { name: d.sender.name, email: d.sender.email } : null;
  const first = person ? (person.first_name || nameOf(person)) : 'them';

  return (
    <div className="space-y-6" data-variant="B">
      {/* A slim launch bar: the facts in one line, the decision beside it. */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex -space-x-1.5" aria-hidden>
            {d.faces.slice(0, 3).map((c) => <Avatar key={c.id} name={nameOf(c)} email={c.email} size="md" className="ring-2 ring-[var(--bg-surface)]" />)}
          </span>
          <p className="text-body text-[var(--text-secondary)]">
            <span className="font-semibold text-[var(--text-primary)]">{d.name}</span>
            {' '}goes to {d.people.toLocaleString()} {d.people === 1 ? 'person' : 'people'}
            {last && <>, done around <span className="font-medium text-[var(--text-primary)]">{fmtDay(last)}</span></>}
          </p>
        </div>
        {d.blockers.length > 0 && <div className="mt-3"><Blockers blockers={d.blockers} /></div>}
        <div className="mt-4 flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-4 sm:flex-row sm:items-center">
          {d.startPicker}
          <div className="flex items-center gap-2 sm:ml-auto">{d.saveBtn}{d.launchBtn}</div>
        </div>
      </section>

      {/* Whose inbox: pick a face, the thread below becomes theirs. */}
      <section>
        <div className="flex items-baseline justify-between">
          <h2 className="text-[1.35rem] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            {person ? <>What {first} will read</> : 'What they will read'}
          </h2>
          <button type="button" onClick={d.onEditAudience} className="text-caption font-medium text-[var(--indigo-text)] hover:underline">Everyone</button>
        </div>
        {d.faces.length > 0 ? (
          <div className="mt-3 flex gap-3 overflow-x-auto pb-1" role="listbox" aria-label="Read it as">
            {d.faces.slice(0, 10).map((c) => {
              const on = person?.id === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  role="option"
                  aria-selected={on}
                  onClick={() => setPicked(c)}
                  className="flex w-16 flex-shrink-0 flex-col items-center gap-1.5"
                >
                  <Avatar name={nameOf(c)} email={c.email} size="xl" className={cn('transition-shadow', on ? 'ring-2 ring-[var(--indigo)] ring-offset-2 ring-offset-[var(--bg-app,var(--bg-surface))]' : 'opacity-70 hover:opacity-100')} />
                  <span className={cn('w-full truncate text-center text-caption', on ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]')}>{c.first_name || nameOf(c)}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="mt-2 flex items-center gap-2 text-body text-[var(--text-tertiary)]"><Users className="h-4 w-4" />Add people to read it as one of them.</p>
        )}
      </section>

      {/* The thread itself, rendered for that person. */}
      <ol className="space-y-0" data-thread>
        {d.emails.map((e, i) => {
          const subject = previewPersonalization(e.subject, { contact: person ?? undefined, sender });
          const html = previewPersonalization(e.bodyHtml, { contact: person ?? undefined, sender });
          return (
            <li key={e.key}>
              {i > 0 && (
                <div className="flex items-center gap-3 py-3 text-caption text-[var(--text-tertiary)]">
                  <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                  {e.gap <= 0 ? 'Same day' : e.gap === 1 ? 'A day later' : `${e.gap} days later`}{d.stopOnReply ? `, if ${first} has not replied` : ''}
                  <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                </div>
              )}
              <article className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <header className="flex items-start gap-3 px-5 pt-4">
                  <Avatar name={d.sender?.name} email={d.sender?.email} size="lg" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate text-body font-semibold text-[var(--text-primary)]">{d.sender?.name || 'No mailbox yet'}</span>
                      <span className="ml-auto flex-shrink-0 text-caption tabular text-[var(--text-tertiary)]">Day {e.day}</span>
                    </div>
                    <p className="truncate text-caption text-[var(--text-tertiary)]">to {person ? `${nameOf(person)} <${person.email}>` : 'each person'}</p>
                  </div>
                </header>
                <h3 className="flex items-center gap-1.5 px-5 pt-3 text-strong font-semibold text-[var(--text-primary)]">
                  {e.reply && <CornerDownRight className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />}
                  {subject || <span className="text-[var(--text-tertiary)]">No subject yet</span>}
                </h3>
                <div className="px-2 pb-2">
                  {html ? <EmailBody html={html} text={null} /> : <p className="px-3 py-4 text-body text-[var(--text-tertiary)]">Nothing written yet.</p>}
                </div>
                <footer className="flex justify-end border-t border-[var(--border-subtle)] px-4 py-2">
                  <button type="button" onClick={d.onEditSequence} className="inline-flex items-center gap-1 text-caption font-medium text-[var(--text-tertiary)] hover:text-[var(--indigo-text)]">
                    <Pencil className="h-3 w-3" />Edit this email
                  </button>
                </footer>
              </article>
            </li>
          );
        })}
      </ol>

      {/* How it goes out, said once, at the end. */}
      <p className="rounded-xl bg-[var(--bg-elevated)] px-5 py-4 text-body leading-relaxed text-[var(--text-secondary)]">
        Sent from {d.mailboxCount > 1 ? `${d.mailboxCount} mailboxes` : d.sender?.email || 'no mailbox yet'}, {d.dayText || 'on no days'} {d.windowText} {d.tzText},
        up to {d.dailyCap.toLocaleString()} a day, {d.gapText}. {d.extras.join(', ')}.{' '}
        <button type="button" onClick={d.onEditSending} className="font-medium text-[var(--indigo-text)] hover:underline">Change sending</button>
      </p>
    </div>
  );
}

/* ─── C: Launch pad ─────────────────────────────────────────── */

export function ReviewVariantC(d: ReviewProtoData) {
  const last = lastDateOf(d.forecast);
  const sendDays = d.forecast.days
    .map((day, i) => ({ ...day, i }))
    .filter((day) => day.first + day.followUps > 0);
  const shown = sendDays.slice(0, 20);
  const facts: { label: string; value: string; sub?: string; edit: () => void }[] = [
    { label: 'Emails', value: `${d.emails.length} over ${d.seqDays} day${d.seqDays === 1 ? '' : 's'}`, sub: d.stopOnReply ? 'Stops when someone replies' : 'Keeps going after replies', edit: d.onEditSequence },
    { label: 'From', value: d.mailboxCount > 1 ? `${d.mailboxCount} mailboxes` : d.sender?.name || 'Not set', sub: d.sender?.email, edit: d.onEditSending },
    { label: 'When', value: d.dayText ? d.dayText[0].toUpperCase() + d.dayText.slice(1) : 'No days', sub: `${d.windowText}, ${d.tzText}`, edit: d.onEditSending },
    { label: 'Pace', value: `Up to ${d.dailyCap.toLocaleString()} a day`, sub: d.gapText, edit: d.onEditSending },
  ];

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[21rem_1fr]" data-variant="C">
      {/* The decision, always in reach. */}
      <aside className="lg:sticky lg:top-4 space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div>
          <span className="flex -space-x-1.5" aria-hidden>
            {d.faces.slice(0, 5).map((c) => <Avatar key={c.id} name={nameOf(c)} email={c.email} size="lg" className="ring-[3px] ring-[var(--bg-surface)]" />)}
            {d.people > 5 && <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-micro font-semibold text-[var(--text-secondary)] ring-[3px] ring-[var(--bg-surface)]">+{d.people - 5}</span>}
          </span>
          <p className="mt-3 text-caption text-[var(--text-tertiary)]">{d.name}</p>
          <p className="text-[2rem] font-semibold leading-tight tracking-[-0.02em] text-[var(--text-primary)] tabular">
            {d.people.toLocaleString()} <span className="text-[1.1rem] font-medium text-[var(--text-secondary)]">{d.people === 1 ? 'person' : 'people'}</span>
          </p>
          {last && <p className="text-caption text-[var(--text-secondary)]">Done around <span className="font-medium text-[var(--text-primary)]">{fmtDay(last)}</span></p>}
        </div>
        <dl className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
          {facts.map((f) => (
            <button key={f.label} type="button" onClick={f.edit} className="group flex w-full items-start gap-3 py-2.5 text-left">
              <dt className="w-14 flex-shrink-0 pt-px text-caption text-[var(--text-tertiary)]">{f.label}</dt>
              <dd className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium text-[var(--text-primary)]">{f.value}</span>
                {f.sub && <span className="block truncate text-caption text-[var(--text-tertiary)]">{f.sub}</span>}
              </dd>
              <Pencil className="mt-1 h-3 w-3 text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100" />
            </button>
          ))}
        </dl>
        <Blockers blockers={d.blockers} />
        <div className="space-y-3">
          {d.startPicker}
          <div className="flex items-center gap-2 [&>button:last-child]:flex-1 [&>button:last-child]:justify-center">{d.saveBtn}{d.launchBtn}</div>
        </div>
      </aside>

      {/* The plan: what goes out, on which day, to how many. */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex items-baseline justify-between px-6 pt-5 pb-3">
          <div>
            <h2 className="text-strong font-semibold text-[var(--text-primary)]">The plan</h2>
            <p className="mt-0.5 text-caption text-[var(--text-tertiary)]">Every day something goes out, and what. Assumes nobody replies.</p>
          </div>
          <button type="button" onClick={d.onEditSequence} className="text-caption font-medium text-[var(--indigo-text)] hover:underline">Edit sequence</button>
        </div>
        {shown.length === 0 ? (
          <p className="px-6 pb-6 text-body text-[var(--text-tertiary)]">Add people and write an email to see the plan.</p>
        ) : (
          <ol className="px-6 pb-5">
            {shown.map((day, k) => {
              const prev = k > 0 ? shown[k - 1] : null;
              const quiet = prev ? day.i - prev.i - 1 : 0;
              return (
                <li key={day.i}>
                  {quiet > 0 && (
                    <p className="ml-[1.6rem] border-l-2 border-dashed border-[var(--border-subtle)] py-2 pl-[2.1rem] text-micro text-[var(--text-tertiary)]">
                      {quiet === 1 ? '1 quiet day' : `${quiet} quiet days`}
                    </p>
                  )}
                  <div className="flex gap-4 py-2">
                    <div className="w-[3.25rem] flex-shrink-0 rounded-lg bg-[var(--bg-elevated)] py-1.5 text-center">
                      <p className="text-micro font-medium uppercase text-[var(--text-tertiary)]">{day.date.toLocaleDateString(undefined, { weekday: 'short' })}</p>
                      <p className="text-[1.2rem] font-semibold leading-tight text-[var(--text-primary)] tabular">{day.date.getDate()}</p>
                      <p className="text-micro text-[var(--text-tertiary)]">{day.date.toLocaleDateString(undefined, { month: 'short' })}</p>
                    </div>
                    <div className="min-w-0 flex-1 space-y-2.5 pt-1">
                      {day.byStep.map((n, s) => {
                        if (!n) return null;
                        const e = d.emails[s];
                        const snippet = bodyText(e?.bodyHtml);
                        return (
                          <div key={s}>
                            <div className="flex items-baseline gap-2">
                              <span className="text-body font-semibold text-[var(--text-primary)] tabular">{n.toLocaleString()}</span>
                              <span className="text-body text-[var(--text-secondary)]">{s === 0 ? 'get the first email' : `get follow-up ${s}`}</span>
                              <span className="ml-auto text-caption tabular text-[var(--text-tertiary)]">{n.toLocaleString()} of {d.dailyCap.toLocaleString()} that day</span>
                            </div>
                            <div className="mt-1 h-1.5 rounded-full bg-[var(--bg-elevated)]">
                              <div className={cn('h-full rounded-full bg-[var(--indigo)]', s > 0 && 'opacity-45')} style={{ width: `${Math.min(100, Math.max(2, (n / d.dailyCap) * 100))}%` }} />
                            </div>
                            <p className="mt-1.5 truncate text-caption text-[var(--text-secondary)]">
                              {e?.reply && <CornerDownRight className="mr-1 inline h-3 w-3 text-[var(--text-tertiary)]" />}
                              {e?.subject ? <WithFields text={e.subject} /> : 'No subject yet'}
                              {snippet && <span className="text-[var(--text-tertiary)]"> - <WithFields text={snippet} /></span>}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </li>
              );
            })}
            {sendDays.length > shown.length && (
              <li className="pt-2 text-caption text-[var(--text-tertiary)]">and {sendDays.length - shown.length} more send days</li>
            )}
            {!d.forecast.done && (
              <li className="pt-2 text-caption text-amber-700 dark:text-amber-300">Some emails never go out with these send days.</li>
            )}
          </ol>
        )}
        {d.extras.length > 0 && (
          <p className="border-t border-[var(--border-subtle)] px-6 py-3 text-caption text-[var(--text-tertiary)]">{d.extras.join(' · ')}</p>
        )}
      </section>
    </div>
  );
}
