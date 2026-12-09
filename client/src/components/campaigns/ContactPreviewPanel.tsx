import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, X, AlertTriangle, CornerDownRight, Users } from 'lucide-react';
import { TAG_LABELS, formatDateTime, type CampaignPreview } from '@lemlist/shared';
import { campaignsApi, type PreviewRequest } from '../../api/campaigns.api';
import { contactsApi } from '../../api/contacts.api';
import { useDebounce } from '../../hooks/useDebounce';
import { AsyncPanel } from '../ui/AsyncPanel';
import { EmailBody } from '../shared/EmailBody';
import { Avatar } from '../shared/Avatar';
import { cn } from '../../lib/utils';
import { keepPrevious } from '../../lib/listQuery';
import { Refreshing } from '../ui/Refreshing';

/**
 * Read the whole sequence as one real person before it goes to them.
 *
 * The step editor previews one email against whoever is next in the list.
 * This answers the question asked just before launch: pick Ada - from the
 * audience or anyone in Contacts - and read every email exactly as she
 * will, rendered on the server through the send path itself (merge tags,
 * the booking link, "Re:" threading, the mailbox it comes from, the
 * wording spintax picks for her). Gaps in her record are flagged on the
 * email they spoil, and the footer says how many others share them.
 */

export interface AudiencePerson {
  id: string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  company?: string | null;
}

const nameOf = (p: AudiencePerson) => [p.first_name, p.last_name].filter(Boolean).join(' ').trim() || p.email;
const label = (tag: string) => (TAG_LABELS[tag] || tag.replace(/_/g, ' ')).toLowerCase();

export function ContactPreviewPanel({
  campaignId,
  draft,
  audience,
  timing,
  stopOnReply,
  className = 'panel p-4',
}: {
  /** Null for a campaign the builder has not saved yet. */
  campaignId: string | null;
  /** The builder's unsaved state; absent on a launched campaign, which previews what is saved. */
  draft?: Omit<PreviewRequest, 'contact_id'>;
  /** A few people from the audience to pick from without searching. */
  audience: AudiencePerson[];
  /** Day each email lands and the wait before it, when the builder knows. */
  timing?: { day: number; gap: number }[];
  /** Whether follow-ups stop once someone replies. */
  stopOnReply?: boolean;
  className?: string;
}) {
  const [chosen, setChosen] = useState<AudiencePerson | null>(null);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearching] = useState(false);
  const term = useDebounce(search.trim(), 250);
  const person = chosen ?? audience[0] ?? null;

  const { data: found, isFetching: searching, isPlaceholderData: staleResults } = useQuery({
    queryKey: ['contacts', 'preview-search', term],
    queryFn: async () => (await contactsApi.list({ search: term, limit: 8, lifecycle: 'all' })).data || [],
    enabled: term.length >= 2,
    staleTime: 30_000,
    // The last matches stay while the next ones load, marked as refreshing.
    ...keepPrevious,
  });

  // Typing in the editor should not fire a render per keystroke: the
  // preview follows the copy, a moment behind it.
  const debouncedDraft = useDebounce(draft, 700);
  const draftKey = useMemo(() => (debouncedDraft ? JSON.stringify({
    steps: debouncedDraft.steps,
    pool: debouncedDraft.sender_pool_ids,
    box: debouncedDraft.smtp_account_id,
    unsub: debouncedDraft.include_unsubscribe,
    // The ids themselves can run to thousands; their count and ends are
    // enough to notice the audience changed.
    n: debouncedDraft.audience_contact_ids?.length ?? 0,
    a: debouncedDraft.audience_contact_ids?.[0],
    z: debouncedDraft.audience_contact_ids?.[(debouncedDraft.audience_contact_ids?.length ?? 1) - 1],
  }) : 'saved'), [debouncedDraft]);

  const preview = useQuery({
    queryKey: ['campaign-preview', campaignId, person?.id, draftKey],
    queryFn: () => campaignsApi.preview(campaignId, { contact_id: person!.id, ...(debouncedDraft || {}) }),
    enabled: !!person && (!!campaignId || !!debouncedDraft),
    // Switching person keeps the last render up, marked as refreshing by
    // AsyncPanel, instead of collapsing the page to a skeleton.
    ...keepPrevious,
    staleTime: 30_000,
  });

  const pick = (p: AudiencePerson) => { setChosen(p); setSearch(''); setSearching(false); };
  const inAudience = new Set(audience.map((p) => p.id));
  const options = term.length >= 2 ? (found || []) as AudiencePerson[] : audience.slice(0, 10);
  const first = person ? (person.first_name || nameOf(person)) : null;

  return (
    <section className={cn('space-y-4', className)} data-contact-preview>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-[1.3rem] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            {first ? `What ${first} will read` : 'Read it as someone on the list'}
          </h2>
          <p className="mt-0.5 text-caption text-[var(--text-tertiary)]">
            Every email, written out the way it will arrive. Pick someone else to check their version.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setSearching((v) => !v)}
          aria-expanded={searchOpen}
          className="inline-flex items-center gap-1.5 text-caption font-medium text-[var(--indigo-text)] hover:underline"
        >
          <Search className="h-3.5 w-3.5" />
          Find anyone
        </button>
      </div>

      {searchOpen && (
        <div className="relative max-w-sm">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
          <input
            type="text"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name, email or company"
            aria-label="Search contacts to preview as"
            className="w-full h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-8 text-body text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none"
          />
          {search && (
            <button onClick={() => setSearch('')} aria-label="Clear search" className="absolute right-1 top-1/2 -translate-y-1/2 icon-btn h-7 w-7">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Faces: tap one and the thread below becomes theirs. */}
      <Refreshing active={staleResults && term.length >= 2}>
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 pt-1" role="listbox" aria-label="Preview as">
          {options.map((p) => {
            const on = person?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => pick(p)}
                title={`${nameOf(p)} <${p.email}>`}
                className="group flex w-[4.25rem] flex-shrink-0 flex-col items-center gap-1.5 rounded-lg py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--indigo)]"
              >
                <Avatar
                  name={nameOf(p)}
                  email={p.email}
                  size="xl"
                  className={cn('transition-[box-shadow,opacity]', on ? 'ring-2 ring-[var(--indigo)] ring-offset-2 ring-offset-transparent' : 'opacity-60 group-hover:opacity-100')}
                />
                <span className={cn('w-full truncate text-center text-caption', on ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]')}>
                  {p.first_name || nameOf(p)}
                </span>
                {term.length >= 2 && !inAudience.has(p.id) && campaignId === null && (
                  <span className="-mt-1 text-micro text-[var(--text-tertiary)]">not added</span>
                )}
              </button>
            );
          })}
          {term.length >= 2 && !searching && (found || []).length === 0 && (
            <span className="self-center text-caption text-[var(--text-tertiary)]">Nobody matches &ldquo;{term}&rdquo;.</span>
          )}
          {term.length < 2 && audience.length === 0 && (
            <span className="text-caption text-[var(--text-tertiary)]">Add people to the campaign, or find anyone in Contacts.</span>
          )}
        </div>
      </Refreshing>

      {person && (
        <AsyncPanel query={preview} skeleton="list" skeletonRows={3}>
          {(data) => <PreviewBody data={data} timing={timing} stopOnReply={stopOnReply} />}
        </AsyncPanel>
      )}
    </section>
  );
}

function PreviewBody({ data, timing, stopOnReply }: { data: CampaignPreview; timing?: { day: number; gap: number }[]; stopOnReply?: boolean }) {
  // An answer without a contact (an older server, a proxy error page parsed
  // as JSON) is said plainly rather than taking the campaign page down.
  if (!data?.contact || !Array.isArray(data.emails)) {
    return <p className="text-body text-[var(--text-tertiary)]">The preview could not be built just now. Try again in a moment.</p>;
  }
  const { contact, sender, emails, audience } = data;
  const firstName = contact.name.split(' ')[0] || contact.name;
  return (
    <div className="space-y-3">
      {!sender && (
        <p className="text-body text-[var(--error)]">No mailbox can send this campaign yet. Pick one in Sending.</p>
      )}
      {!data.enrolled && (
        <p className="text-caption text-[var(--text-tertiary)]">
          Not in this campaign yet. Where the copy has wording variants, the ones shown may differ from what they get once added.
        </p>
      )}

      <ol>
        {emails.map((e, i) => {
          const t = timing?.[i];
          return (
            <li key={`${e.step_id ?? 'draft'}-${e.step_order}`}>
              {i > 0 && (
                <div className="flex items-center gap-3 py-3 text-caption text-[var(--text-tertiary)]" aria-hidden={!t}>
                  <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                  {t ? (t.gap <= 0 ? 'Same day' : t.gap === 1 ? 'A day later' : `${t.gap} days later`) : 'Then'}
                  {stopOnReply ? `, if ${firstName} has not replied` : ''}
                  <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                </div>
              )}
              <article className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <header className="flex items-start gap-3 px-5 pt-4">
                  <Avatar name={sender?.from_name} email={sender?.email} size="lg" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate text-body font-semibold text-[var(--text-primary)]">{sender?.from_name || 'No mailbox yet'}</span>
                      {sender && <span className="hidden truncate text-caption text-[var(--text-tertiary)] sm:inline">{sender.email}</span>}
                      <span className="ml-auto flex-shrink-0 text-caption tabular text-[var(--text-tertiary)]">
                        {e.sent_at ? `Sent ${formatDateTime(e.sent_at)}` : t ? `Day ${t.day}` : `Email ${e.position}`}
                      </span>
                    </div>
                    <p className="truncate text-caption text-[var(--text-tertiary)]">to {contact.name} &lt;{contact.email}&gt;</p>
                  </div>
                </header>
                <h3 className="flex items-start gap-1.5 px-5 pt-3 text-strong font-semibold text-[var(--text-primary)] break-words">
                  {e.thread === 'reply' && <CornerDownRight className="mt-1 h-3.5 w-3.5 flex-shrink-0 text-[var(--text-tertiary)]" aria-label="Reply in the same thread" />}
                  <span className="min-w-0">{e.subject || <span className="font-normal text-[var(--text-tertiary)]">(no subject)</span>}</span>
                  {e.variant && <span className="ml-auto flex-shrink-0 rounded-full bg-[var(--bg-elevated)] px-2 text-micro font-medium text-[var(--text-secondary)]">Version {e.variant.toUpperCase()}</span>}
                </h3>
                {(e.problem || e.blanks.length > 0) && (
                  <div className="mx-5 mt-3 flex items-start gap-2 rounded-lg bg-amber-500/[0.07] px-3 py-2 text-caption text-[var(--text-secondary)]" data-preview-gap>
                    <AlertTriangle className="mt-px h-3.5 w-3.5 flex-shrink-0 text-[var(--warning)]" />
                    <span>
                      {e.problem && <>{e.problem} </>}
                      {e.blanks.length > 0 && (
                        <>{contact.name} has no {e.blanks.map(label).join(' or ')}, so {e.blanks.length === 1 ? 'that spot is' : 'those spots are'} blank in this email.</>
                      )}
                    </span>
                  </div>
                )}
                <div className="px-2 pb-2">
                  <EmailBody html={e.html} text={null} />
                </div>
              </article>
            </li>
          );
        })}
        {emails.length === 0 && (
          <li className="text-body text-[var(--text-tertiary)]">There are no emails to read yet. Write one in Sequence.</li>
        )}
      </ol>

      {sender && (sender.pinned || sender.rotation > 1) && (
        <p className="text-caption text-[var(--text-tertiary)]">
          {sender.pinned
            ? `${firstName}'s emails so far came from this mailbox, so the follow-ups do too.`
            : `${firstName} gets these from one of ${sender.rotation} mailboxes; the follow-ups come from whichever sends the first.`}
        </p>
      )}

      {/* Everyone else. */}
      {audience.total > 0 && audience.tags.length > 0 && (
        <div className="flex items-start gap-2 pt-3 border-t border-[var(--border-subtle)] text-caption text-[var(--text-secondary)]" data-preview-audience>
          <Users className="h-3.5 w-3.5 mt-px flex-shrink-0 text-[var(--text-tertiary)]" />
          <span>
            {audience.with_gaps === 0
              ? <>Everyone in the audience{audience.capped ? ` (first ${audience.total.toLocaleString()} checked)` : ''} has a value for every tag the copy uses.</>
              : <>
                  <span className="font-medium text-[var(--text-primary)]">{audience.with_gaps.toLocaleString()}</span> of {audience.total.toLocaleString()}
                  {audience.capped ? ' checked' : ''} would get a gap somewhere:{' '}
                  {audience.tags.filter((t) => t.missing > 0).map((t) => `${t.missing.toLocaleString()} have no ${t.label.toLowerCase()}`).join(', ')}.
                  {' '}A fallback like <code className="font-mono">{`{{${audience.tags.find((t) => t.missing > 0)?.name || 'first_name'}|there}}`}</code> fills it.
                </>}
          </span>
        </div>
      )}
    </div>
  );
}
