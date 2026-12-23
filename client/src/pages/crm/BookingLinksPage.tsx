import { useState } from 'react';
import { Skeleton, SkeletonList } from '../../components/ui/Skeleton';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link2, Copy, Check, ExternalLink, Eye, CalendarCheck, Loader2, Clock, Video, Phone, MapPin, Calendar as CalendarIcon, AlertTriangle, Handshake, Mail, ChevronDown, Shuffle, Pencil } from 'lucide-react';
import { bookingLinksApi, publicBookingUrl } from '../../api/booking.api';
import { calendarApi } from '../../api/calendar.api';
import { PageHeader } from '../../components/shared/PageHeader';
import { slugify, type BookingLink, type CalendarEventType, formatDayMonthTime } from '@lemlist/shared';
import { cn } from '../../lib/utils';
import toast from 'react-hot-toast';
import { NoShowSettingsCard } from '../../components/crm/NoShow';
import { Modal } from '../../components/ui/Modal';
import { Toggle } from '../../components/ui/Toggle';
import { Notice } from '../../components/ui/Notice';
import {
  HostPicker, HostingCard, useRoundRobinStatus, type HostDraft,
} from '../../components/crm/RoundRobin';
import type { RoundRobinStrategy } from '@lemlist/shared';

/* ═══════════════════════════════════════════════════════════════════════
   Booking links.

   The list is the page. Everything an account wants to know about a link is
   on its row - where it points, how long, whether it is live, how many
   people opened it and how many actually booked - and the one thing they
   want to DO with it, copy the address, is one click from anywhere.

   Editing happens in a panel beside the list rather than on another screen,
   because a link is half a dozen fields and a round trip through a detail
   page to change a headline is the kind of friction that stops people
   tidying anything up.
   ═══════════════════════════════════════════════════════════════════════ */

const LOCATION_ICON: Record<string, any> = {
  video: Video, phone: Phone, in_person: MapPin, other: CalendarIcon,
};

export function BookingLinksPage() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<BookingLink | 'new' | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const { data: links = [], isLoading } = useQuery({
    queryKey: ['booking-links'],
    queryFn: bookingLinksApi.list,
  });

  const { data: types = [] } = useQuery({
    queryKey: ['calendar', 'types'],
    // Wrapped, not passed by reference: React Query calls a queryFn with its
    // own context object, which would arrive here as the options argument.
    queryFn: () => calendarApi.listTypes(),
  });

  // A link that takes bookings and sends nothing is the worst outcome: the
  // account thinks it works and the prospect thinks they were ignored.
  const { data: readiness } = useQuery({
    queryKey: ['booking-links', 'readiness'],
    queryFn: bookingLinksApi.readiness,
  });

  const toggle = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) =>
      bookingLinksApi.update(id, { is_active }),
    onSuccess: (link) => {
      qc.invalidateQueries({ queryKey: ['booking-links'] });
      toast.success(link.is_active ? 'Link is live' : 'Link paused');
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not change that'),
  });

  const archive = useMutation({
    mutationFn: (id: string) => bookingLinksApi.archive(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['booking-links'] });
      setEditing(null);
      toast.success('Link removed');
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not remove that'),
  });

  const copy = async (slug: string) => {
    const url = publicBookingUrl(slug);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      /*
       * Clipboard access fails on an insecure origin and when the page is
       * not focused. A prompt is ugly but it is the difference between the
       * account getting its link and silently getting nothing.
       */
      window.prompt('Copy this address', url);
      return;
    }
    setCopied(slug);
    setTimeout(() => setCopied((c) => (c === slug ? null : c)), 1600);
  };

  const live = links.filter((l) => l.is_active);
  const views = links.reduce((n, l) => n + (l.views || 0), 0);
  const booked = links.reduce((n, l) => n + (l.bookings || 0), 0);
  // What {{booking_link}} turns into in a sequence: the first link that is live.
  const tagLink = live[0] ?? null;
  const editingLink = editing && editing !== 'new' ? editing : null;

  return (
    <div>
      <PageHeader
        icon={Link2}
        title="Booking links"
        description="A page anybody can open to put a meeting in your diary."
        actions={
          <button onClick={() => setEditing('new')} className="btn-primary" data-new-link>
            New link
          </button>
        }
      />

      {readiness && !readiness.can_email && links.length > 0 && (
        <Notice tone="attention" icon={AlertTriangle} className="mb-4" data-no-mailbox>
          <span className="font-medium text-[var(--text-primary)]">No mailbox connected, so nobody gets a confirmation.</span>{' '}
          Bookings still land on your calendar, but the person who booked hears nothing.{' '}
          <a href="/email-accounts" className="font-medium text-[var(--indigo-text)] hover:underline">Connect one</a>
        </Notice>
      )}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-4">
          {/* The totals, once there is more than one link to total. */}
          {links.length > 1 && (
            <div className="fact-strip grid-cols-2 sm:grid-cols-4" data-link-totals>
              <Total label="Live" value={`${live.length} of ${links.length}`} />
              <Total label="Page views" value={views.toLocaleString()} />
              <Total label="Meetings booked" value={booked.toLocaleString()} />
              <Total label="Views that booked" value={views > 0 ? `${Math.round((booked / views) * 100)}%` : '-'} />
            </div>
          )}

          {isLoading && (
            /* The shared placeholder rather than a bespoke one, so this
               loads identically to every other list. */
            <SkeletonList rows={3} />
          )}

          {!isLoading && links.length === 0 && (
            <div className="panel overflow-hidden" data-empty>
              <div className="px-6 py-10 text-center">
                <span className="tile tile-indigo mx-auto h-11 w-11"><Link2 className="h-5 w-5" /></span>
                <h2 className="mt-4 text-heading font-semibold text-[var(--text-primary)]">No booking links yet</h2>
                <p className="mx-auto mt-1.5 max-w-md text-body leading-relaxed text-[var(--text-secondary)]">
                  Make one and put it in a sequence. A reply that says &ldquo;sure, when?&rdquo;
                  turns into a meeting without another email.
                </p>
                <button onClick={() => setEditing('new')} className="btn-primary mt-5">
                  Create your first link
                </button>
              </div>
              {/* What happens, in the order it happens. */}
              <ol className="grid grid-cols-1 border-t border-[var(--border-subtle)] sm:grid-cols-3 sm:divide-x divide-[var(--border-subtle)]">
                {[
                  ['They pick a time', 'The page offers the free time in your working hours, minus what is already in your calendar.'],
                  ['It lands on your calendar', 'Whoever books becomes a contact, and the meeting can open a deal.'],
                  ['They can move it themselves', 'Rescheduling and cancelling never cost you an email.'],
                ].map(([title, text], i) => (
                  <li key={title} className="px-5 py-4">
                    <span className="text-caption font-semibold tabular text-[var(--indigo-text)]">{i + 1}</span>
                    <p className="mt-1 text-body font-medium text-[var(--text-primary)]">{title}</p>
                    <p className="mt-0.5 text-caption leading-relaxed text-[var(--text-tertiary)]">{text}</p>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {links.map((link) => {
            const Loc = LOCATION_ICON[link.event_type?.location_kind || 'video'] || CalendarIcon;
            const minutes = link.duration_minutes ?? link.event_type?.duration_minutes ?? 30;
            const colour = link.event_type?.colour || '#2F48B8';
            const address = publicBookingUrl(link.slug).replace(/^https?:\/\//, '');
            const justCopied = copied === link.slug;
            const rate = link.views > 0 ? `${Math.round((link.bookings / link.views) * 100)}%` : '-';

            return (
              <article key={link.id} data-link={link.slug} className="panel overflow-hidden">
                <div className="flex gap-4 p-5">
                  {/* The colour of its kind, as on the calendar. Grey while paused. */}
                  <span
                    aria-hidden
                    className="w-1 flex-shrink-0 self-stretch rounded-full"
                    style={{ background: link.is_active ? colour : 'var(--border-default)' }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                      <div className="min-w-0">
                        <h2 className="truncate text-heading font-semibold text-[var(--text-primary)]">{link.headline}</h2>
                        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-[var(--text-secondary)]">
                          <span className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5 text-[var(--text-tertiary)]" /> {minutes} min</span>
                          <span className="inline-flex items-center gap-1.5"><Loc className="h-3.5 w-3.5 text-[var(--text-tertiary)]" /> {link.event_type?.name || 'No kind set'}</span>
                          {link.assignment === 'round_robin' && (
                            <span
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-caption font-medium bg-[var(--indigo-subtle)] text-[var(--indigo-text)]"
                              title="Meetings are shared across teammates"
                              data-round-robin
                            >
                              <Shuffle className="h-3 w-3" /> Round robin
                            </span>
                          )}
                        </p>
                      </div>
                      {/* The switch says what it is set to, in words. */}
                      <div className="flex flex-shrink-0 items-center gap-2.5">
                        <span className={cn(
                          'inline-flex items-center gap-1.5 text-body font-medium',
                          link.is_active ? 'text-[var(--success)]' : 'text-[var(--text-tertiary)]',
                        )}>
                          <span className={cn('h-1.5 w-1.5 rounded-full', link.is_active ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]')} />
                          {link.is_active ? 'Taking bookings' : 'Paused'}
                        </span>
                        <Toggle
                          checked={link.is_active}
                          onChange={(v) => toggle.mutate({ id: link.id, is_active: v })}
                          aria-label={`${link.headline} is taking bookings`}
                        />
                      </div>
                    </div>

                    {link.is_active && link.round_robin_blocked && (
                      <Notice tone="attention" icon={AlertTriangle} className="mt-3" data-rr-blocked={link.round_robin_blocked}>
                        {link.round_robin_blocked === 'team_off'
                          ? 'Not taking bookings: round robin is off for your team'
                          : 'Not taking bookings: no host available'}
                      </Notice>
                    )}

                    {/* The address, whole, and the one thing people do with it. */}
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => copy(link.slug)}
                        title="Copy this address"
                        aria-label={`Copy the address /b/${link.slug}`}
                        className="group flex h-9 min-w-[200px] flex-1 items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3 text-left transition-colors hover:border-[var(--border-default)]"
                        data-copy={link.slug}
                      >
                        <Link2 className="h-3.5 w-3.5 flex-shrink-0 text-[var(--text-tertiary)]" />
                        <span className="min-w-0 flex-1 truncate text-body text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]">{address}</span>
                        <span className={cn(
                          'inline-flex flex-shrink-0 items-center gap-1 text-body font-medium',
                          justCopied ? 'text-[var(--success)]' : 'text-[var(--indigo-text)]',
                        )}>
                          {justCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                          {justCopied ? 'Copied' : 'Copy link'}
                        </span>
                      </button>
                      {/* Preview and Edit as one compact group. */}
                      <div className="inline-flex h-9 items-stretch divide-x divide-[var(--border-subtle)] overflow-hidden rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-sm" role="group">
                        <a
                          href={`/b/${link.slug}`}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open the page for ${link.headline}`}
                          className="inline-flex items-center gap-1.5 px-3 text-body font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <ExternalLink className="h-3.5 w-3.5 text-[var(--text-tertiary)]" /> Preview
                        </a>
                        <button
                          onClick={() => setEditing(link)}
                          aria-label={`Edit ${link.headline}`}
                          className="inline-flex items-center gap-1.5 px-3 text-body font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <Pencil className="h-3.5 w-3.5 text-[var(--text-tertiary)]" /> Edit
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* How it is doing, and what a booking sets off - in words. */}
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-muted)] px-5 py-3">
                  <Figure icon={Eye} value={link.views.toLocaleString()} label={link.views === 1 ? 'view' : 'views'} />
                  <button
                    onClick={() => setOpened((o) => (o === link.id ? null : link.id))}
                    disabled={link.bookings === 0}
                    className={cn('inline-flex min-h-6 items-center gap-1.5 text-body', link.bookings > 0 && 'hover:text-[var(--indigo-text)]')}
                    data-open-bookings={link.slug}
                  >
                    <CalendarCheck className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                    <span className="font-semibold tabular text-[var(--text-primary)]">{link.bookings.toLocaleString()}</span>
                    <span className="text-[var(--text-tertiary)]">booked</span>
                    {link.bookings > 0 && (
                      <ChevronDown className={cn('h-3.5 w-3.5 text-[var(--text-tertiary)] transition-transform', opened === link.id && 'rotate-180')} />
                    )}
                  </button>
                  <span className="inline-flex items-center gap-1.5 text-body" title="Share of page views that became a booking">
                    <span className="text-strong font-bold tabular text-[var(--text-primary)]">{rate}</span>
                    {link.views > 0 && (
                      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-[var(--bg-elevated)]" aria-hidden>
                        {/* 25% of views booking reads as full. */}
                        <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${Math.min(100, (link.bookings / link.views) * 400)}%` }} />
                      </span>
                    )}
                    <span className="text-[var(--text-tertiary)]">of views book</span>
                  </span>
                  <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-[var(--text-tertiary)]">
                    {link.create_deal && (
                      <span className="inline-flex items-center gap-1.5"><Handshake className="h-3.5 w-3.5" /> Opens a deal</span>
                    )}
                    {link.notify_organiser && (
                      <span className="inline-flex items-center gap-1.5"><Mail className="h-3.5 w-3.5" /> Emails you</span>
                    )}
                  </span>
                </div>

                {opened === link.id && (
                  <div className="px-5 pb-4"><Bookings linkId={link.id} /></div>
                )}
              </article>
            );
          })}

          {/* Round-robin links this person hosts, with their own pause. */}
          <HostingCard />
        </div>

        {/* What surrounds the links: where they are used, when they offer
            time, and what happens when somebody does not come. */}
        <aside className="min-w-0 space-y-4" aria-label="Booking settings">
          <section className="panel p-5" data-sequence-tag>
            <h2 className="text-strong font-semibold text-[var(--text-primary)]">In your sequences</h2>
            <p className="mt-1 text-body leading-relaxed text-[var(--text-secondary)]">
              Put this tag in an email and it becomes your first live link when the email sends.
            </p>
            <button
              type="button"
              onClick={async () => {
                try { await navigator.clipboard.writeText('{{booking_link}}'); toast.success('Tag copied'); }
                catch { window.prompt('Copy this tag', '{{booking_link}}'); }
              }}
              className="mt-3 flex h-9 w-full items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3 transition-colors hover:border-[var(--border-default)]"
            >
              <code className="text-body text-[var(--text-primary)]">{'{{booking_link}}'}</code>
              <span className="inline-flex items-center gap-1 text-body font-medium text-[var(--indigo-text)]"><Copy className="h-3.5 w-3.5" /> Copy</span>
            </button>
            <p className={cn('mt-2.5 text-caption leading-relaxed', tagLink || links.length === 0 ? 'text-[var(--text-tertiary)]' : 'text-[var(--warning)]')}>
              {tagLink
                ? <>Right now it points to <span className="font-medium text-[var(--text-secondary)]">{tagLink.headline}</span>.</>
                : links.length === 0
                  ? 'It is left blank until you have a live link.'
                  : 'No link is live, so the tag is left blank. A paused link is never sent to a prospect.'}
            </p>
          </section>

          <section className="panel p-5">
            <h2 className="text-strong font-semibold text-[var(--text-primary)]">When you can be booked</h2>
            <p className="mt-1 text-body leading-relaxed text-[var(--text-secondary)]">
              A link offers the free time in your working hours, minus whatever is already in your calendar.
            </p>
            <a href="/calendar/availability" className="btn-secondary mt-3">
              Working hours
            </a>
          </section>

          {/* What happens when somebody books and then does not come. */}
          <NoShowSettingsCard />
        </aside>
      </div>

      {/* Editing opens over the page: a link is a dozen fields, and they
          were squeezed into a third of the width beside the list. */}
      <Modal
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        title={editingLink ? 'Edit booking link' : 'New booking link'}
        description={editingLink ? `/b/${editingLink.slug}` : 'A page with your free times, at an address you choose.'}
        size="lg"
        footer={(
          <>
            {editingLink && (
              <button
                type="button"
                onClick={() => archive.mutate(editingLink.id)}
                className="btn-ghost mr-auto text-[var(--error)]"
              >
                Remove link
              </button>
            )}
            <button type="button" onClick={() => setEditing(null)} className="btn-secondary">Cancel</button>
            <button type="submit" form="booking-link-form" disabled={saving} className="btn-primary">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              {editingLink ? 'Save changes' : 'Create link'}
            </button>
          </>
        )}
      >
        {editing && (
          <Editor
            key={editing === 'new' ? 'new' : editing.id}
            link={editingLink}
            types={types}
            onClose={() => setEditing(null)}
            onSaving={setSaving}
          />
        )}
      </Modal>
    </div>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-5 py-4">
      <p className="text-body text-[var(--text-tertiary)]">{label}</p>
      <p className="mt-1 text-display font-semibold tabular leading-none tracking-[-0.02em] text-[var(--text-primary)]">{value}</p>
    </div>
  );
}

function Figure({ icon: Icon, value, label }: { icon: typeof Eye; value: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-body">
      <Icon className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
      <span className="font-semibold tabular text-[var(--text-primary)]">{value}</span>
      <span className="text-[var(--text-tertiary)]">{label}</span>
    </span>
  );
}

/**
 * Who booked through a link.
 *
 * Loaded only when asked for. The list of links is the page somebody keeps
 * open; fetching every link's bookings to render a number nobody clicked is
 * a request per link on every visit.
 */
function Bookings({ linkId }: { linkId: string }) {
  const { data = [], isLoading } = useQuery({
    queryKey: ['booking-links', linkId, 'bookings'],
    queryFn: () => bookingLinksApi.bookings(linkId),
  });

  if (isLoading) {
    return (
      <div className="pt-3">
        <Skeleton className="h-8" />
      </div>
    );
  }

  return (
    <div className="pt-3 space-y-1.5" data-bookings>
      {data.map((b: any) => {
        const past = new Date(b.starts_at).getTime() < Date.now();
        const off = b.status === 'cancelled';
        return (
          <div key={b.id} className="flex items-center gap-2 text-body">
            <span className={cn(
              'h-1.5 w-1.5 flex-shrink-0 rounded-full',
              off ? 'bg-[var(--text-tertiary)]' : past ? 'bg-[var(--border-strong,#a1a1aa)]' : 'bg-[var(--success)]',
            )} />
            <span className={cn(
              'min-w-0 flex-1 truncate',
              off ? 'text-[var(--text-tertiary)] line-through' : 'text-[var(--text-primary)]',
            )}>
              {b.contact_name || b.contact_email || 'Someone'}
            </span>
            <span className="flex-shrink-0 tabular text-[var(--text-secondary)]">
              {formatDayMonthTime(new Date(b.starts_at))}
            </span>
            {/* Which sequence produced it. The whole argument for owning
                the scheduler rather than linking out to one. */}
            {b.campaign?.name && (
              <span
                className="flex-shrink-0 max-w-[120px] truncate rounded bg-[var(--bg-elevated)] px-1.5 py-[1px] text-micro text-[var(--text-secondary)]"
                title={`Booked from ${b.campaign.name}`}
                data-campaign
              >
                {b.campaign.name}
              </span>
            )}
            {b.host_name && (
              <span
                className="flex-shrink-0 max-w-[110px] truncate text-micro text-[var(--text-secondary)]"
                title={`Went to ${b.host_name}`}
                data-host-name
              >
                with {b.host_name}
              </span>
            )}
            {off && (
              <span className="flex-shrink-0 text-micro text-[var(--text-tertiary)]">
                {b.cancelled_by === 'invitee' ? 'they cancelled' : 'cancelled'}
              </span>
            )}
          </div>
        );
      })}
      {data.length === 0 && (
        <p className="text-body text-[var(--text-tertiary)]">Nothing booked through this yet.</p>
      )}
    </div>
  );
}

/* ── The editor ──────────────────────────────────────────────────────── */

function Editor({ link, types, onClose, onSaving }: {
  link: BookingLink | null;
  types: CalendarEventType[];
  onClose: () => void;
  /** The dialog's footer holds the submit button, so it is told when a save is in flight. */
  onSaving: (saving: boolean) => void;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    headline: link?.headline ?? 'Book a time with me',
    slug: link?.slug ?? '',
    blurb: link?.blurb ?? '',
    event_type_id: link?.event_type_id ?? types.find((t) => t.is_default)?.id ?? '',
    duration_minutes: link?.duration_minutes ?? null as number | null,
    collect_phone: link?.collect_phone ?? false,
    collect_company: link?.collect_company ?? false,
    question: link?.question ?? '',
    is_active: link?.is_active ?? true,
    create_deal: link?.create_deal ?? true,
    // Defaulted to the stage the dropdown already displays. Null would mean
    // the same thing to the server, but a form that shows "Lead" and saves
    // "unset" is a disagreement waiting to surface the day the first stage
    // is configurable.
    deal_stage: link?.deal_stage ?? 'lead',
    notify_organiser: link?.notify_organiser ?? true,
    confirmation_note: link?.confirmation_note ?? '',
  });
  // Only auto-derive the address while it has never been set by hand, so a
  // published link's URL never moves under somebody who has already sent it.
  const [slugTouched, setSlugTouched] = useState(!!link);

  // Round robin (097). Offered only while the team has it switched on, or
  // on a link already set to it (so it can always be switched back).
  const { data: rr } = useRoundRobinStatus();
  const wasRoundRobin = link?.assignment === 'round_robin';
  const showAssignment = !!rr?.enabled || wasRoundRobin;
  const [assignment, setAssignment] = useState<'single' | 'round_robin'>(link?.assignment ?? 'single');
  const [strategy, setStrategy] = useState<RoundRobinStrategy>(link?.round_robin_strategy ?? 'balanced');
  const [hostDraft, setHostDraft] = useState<HostDraft[] | null>(null);
  const { data: storedHosts = [], isLoading: hostsLoading } = useQuery({
    queryKey: ['booking-links', link?.id, 'hosts'],
    queryFn: () => bookingLinksApi.hosts(link!.id),
    enabled: !!link && wasRoundRobin,
  });
  // The draft starts from what is stored, and is the owner's from then on.
  const hosts: HostDraft[] = hostDraft
    ?? storedHosts.map((h) => ({ user_id: h.user_id, priority: h.priority, is_active: h.is_active }));

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        headline: form.headline,
        slug: slugTouched ? form.slug : slugify(form.headline),
        blurb: form.blurb || null,
        event_type_id: form.event_type_id || null,
        duration_minutes: form.duration_minutes,
        collect_phone: form.collect_phone,
        collect_company: form.collect_company,
        question: form.question || null,
        is_active: form.is_active,
        create_deal: form.create_deal,
        deal_stage: form.deal_stage || null,
        notify_organiser: form.notify_organiser,
        confirmation_note: form.confirmation_note || null,
        // Only sent when the choice is on screen, so a team that never
        // switched round robin on never writes the columns at all.
        ...(showAssignment ? { assignment, round_robin_strategy: strategy } : {}),
      };
      if (rr?.enabled && assignment === 'round_robin' && hosts.length === 0) {
        throw new Error('Pick at least one teammate to take these meetings.');
      }
      return (async () => {
        const saved = link
          ? await bookingLinksApi.update(link.id, payload)
          : await bookingLinksApi.create(payload);
        // Hosts are only edited while the team has round robin on; while it
        // is off the stored list is kept exactly as it was.
        if (rr?.enabled && assignment === 'round_robin') {
          await bookingLinksApi.setHosts(saved.id, hosts);
        }
        return saved;
      })();
    },
    onMutate: () => onSaving(true),
    onSettled: () => onSaving(false),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['booking-links'] });
      toast.success(link ? 'Link saved' : 'Link created');
      onClose();
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || e?.message || 'Could not save that'),
  });

  const chosenType = types.find((t) => t.id === form.event_type_id);
  const effectiveMinutes = form.duration_minutes ?? chosenType?.duration_minutes ?? 30;
  const previewSlug = slugTouched ? form.slug : slugify(form.headline);

  return (
    <div data-editor>
      <form
        id="booking-link-form"
        className="space-y-6"
        onSubmit={(e) => { e.preventDefault(); save.mutate(); }}
      >
        <Group title="The page" hint="What somebody sees when they open the link.">
        <Field label="Headline" hint="What the page says at the top.">
          <input
            value={form.headline}
            onChange={(e) => setForm({ ...form, headline: e.target.value })}
            className="input-field w-full"
            maxLength={120}
          />
        </Field>

        <Field label="Address" hint="Where the link points. Permanent once you share it.">
          <div className="flex items-center gap-1 rounded-md border border-[var(--border-control)] bg-[var(--bg-field)] pl-2.5 transition-[border-color,box-shadow] focus-within:border-[var(--indigo)] focus-within:shadow-[var(--ring-focus)]">
            <span className="text-body text-[var(--text-tertiary)] whitespace-nowrap">/b/</span>
            <input
              value={previewSlug}
              onChange={(e) => { setSlugTouched(true); setForm({ ...form, slug: e.target.value }); }}
              className="h-8 min-w-0 flex-1 rounded bg-transparent text-strong text-[var(--text-primary)] outline-none focus-visible:shadow-none"
              data-slug
            />
          </div>
        </Field>

        </Group>

        <Group title="The meeting" hint="How long it is, what kind, and who takes it.">
        {showAssignment && (
          <div data-assignment>
            <span className="text-body font-medium text-[var(--text-primary)]">Who takes these meetings</span>
            <span className="block text-caption text-[var(--text-tertiary)]">
              {assignment === 'round_robin'
                ? 'Shared across the teammates below. Each meeting lands in the calendar of whoever takes it.'
                : 'Just you, in your calendar.'}
            </span>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {(['single', 'round_robin'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setAssignment(v)}
                  aria-pressed={assignment === v}
                  disabled={v === 'round_robin' && !rr?.enabled && !wasRoundRobin}
                  className={cn(
                    'h-8 rounded-md border text-body transition-colors disabled:opacity-50',
                    assignment === v
                      ? 'border-[var(--indigo)] bg-[var(--indigo-subtle)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]',
                  )}
                  data-assign={v}
                >
                  {v === 'single' ? 'Just me' : 'Round robin'}
                </button>
              ))}
            </div>
            {assignment === 'round_robin' && !rr?.enabled && (
              <p className="mt-1.5 text-caption text-[var(--warning)]">
                Round robin is switched off for your team, so this link is not taking bookings.
                Set it to &ldquo;Just me&rdquo; or ask an owner or admin to switch it on in Team settings.
              </p>
            )}
            {assignment === 'round_robin' && rr?.enabled && (
              <div className="mt-2">
                {hostsLoading
                  ? <Skeleton className="h-16" />
                  : (
                    <HostPicker
                      members={rr.members}
                      stored={storedHosts}
                      value={hosts}
                      onChange={setHostDraft}
                      strategy={strategy}
                      onStrategy={setStrategy}
                    />
                  )}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Kind of meeting" hint="Sets the colour and the default length.">
          <select
            value={form.event_type_id}
            onChange={(e) => setForm({ ...form, event_type_id: e.target.value })}
            className="input-field"
          >
            <option value="">None</option>
            {types.filter((t) => !t.archived_at).map((t) => (
              <option key={t.id} value={t.id}>{t.name} &middot; {t.duration_minutes}m</option>
            ))}
          </select>
        </Field>

        <Field label="Length" hint={
          form.duration_minutes === null
            ? `Following the kind: ${effectiveMinutes} minutes.`
            : 'Overriding the kind for this link only.'
        }>
          <select
            value={form.duration_minutes ?? ''}
            onChange={(e) => setForm({
              ...form,
              duration_minutes: e.target.value === '' ? null : Number(e.target.value),
            })}
            className="input-field"
          >
            <option value="">Whatever the kind says</option>
            {[15, 20, 30, 45, 60, 90, 120].map((m) => (
              <option key={m} value={m}>{m} minutes</option>
            ))}
          </select>
        </Field>
        </div>

        </Group>

        <Group title="What they are asked and told">
        <Field label="Blurb" hint="A line or two under the headline. Optional.">
          <textarea
            rows={3}
            value={form.blurb}
            onChange={(e) => setForm({ ...form, blurb: e.target.value })}
            className="input-field w-full resize-none"
            maxLength={600}
          />
        </Field>

        <Field label="A question to ask" hint="Shown on the form. Optional.">
          <input
            value={form.question}
            onChange={(e) => setForm({ ...form, question: e.target.value })}
            placeholder="What would you like to cover?"
            className="input-field w-full"
            maxLength={200}
          />
        </Field>

        <Field label="What they get told" hint="Added to the confirmation email. Dial-in details, what to bring.">
          <textarea
            rows={2}
            value={form.confirmation_note}
            onChange={(e) => setForm({ ...form, confirmation_note: e.target.value })}
            placeholder="I will send a Meet link the morning of."
            className="input-field w-full resize-none"
            maxLength={2000}
            data-note
          />
        </Field>

        <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
          <Check2
            on={form.collect_company}
            onChange={(v) => setForm({ ...form, collect_company: v })}
            label="Ask for their company"
          />
          <Check2
            on={form.collect_phone}
            onChange={(v) => setForm({ ...form, collect_phone: v })}
            label="Ask for a phone number"
          />
        </div>
        </Group>

        <Group title="When somebody books">
        <Field label="In your pipeline" hint="A meeting agreed is the most useful thing in a pipeline.">
          <select
            value={form.create_deal ? (form.deal_stage || 'lead') : 'none'}
            onChange={(e) => setForm({
              ...form,
              create_deal: e.target.value !== 'none',
              deal_stage: e.target.value === 'none' ? '' : e.target.value,
            })}
            className="input-field"
            data-deal
          >
            <option value="none">Just book it</option>
            <option value="lead">Open a deal at Lead</option>
            <option value="qualified">Open a deal at Qualified</option>
            <option value="proposal">Open a deal at Proposal</option>
          </select>
        </Field>

        <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
          <Check2
            on={form.notify_organiser}
            onChange={(v) => setForm({ ...form, notify_organiser: v })}
            label="Email me when somebody books"
          />
          <Check2
            on={form.is_active}
            onChange={(v) => setForm({ ...form, is_active: v })}
            label="Taking bookings"
          />
        </div>
        </Group>
      </form>
    </div>
  );
}

/* ── Small pieces ────────────────────────────────────────────────────── */

function Field({ label, hint, children }: {
  label: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-body font-medium text-[var(--text-primary)]">{label}</span>
      {hint && <span className="block text-caption text-[var(--text-tertiary)]">{hint}</span>}
      <div className="mt-1">{children}</div>
    </label>
  );
}

/** A titled block of the editor, so a dozen fields read as four decisions. */
function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-3">
      <legend className="mb-3 w-full border-b border-[var(--border-subtle)] pb-2">
        <span className="block text-strong font-semibold text-[var(--text-primary)]">{title}</span>
        {hint && <span className="block text-caption text-[var(--text-tertiary)]">{hint}</span>}
      </legend>
      {children}
    </fieldset>
  );
}

function Check2({ on, onChange, label }: {
  on: boolean; onChange: (v: boolean) => void; label: string;
}) {
  // A real checkbox, visually replaced: Space toggles it, a screen reader
  // announces it, and the label is the click target. The box is drawn by the
  // span next to it and picks up the keyboard focus ring from the input.
  return (
    <label className="flex min-h-6 cursor-pointer items-center gap-2">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className={cn(
          'grid h-4 w-4 place-items-center rounded border transition-colors peer-focus-visible:shadow-[var(--ring-focus)]',
          on
            ? 'border-[var(--indigo)] bg-[var(--indigo)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]',
        )}
      >
        {on && <Check className="h-3 w-3 text-[var(--on-indigo)]" />}
      </span>
      <span className="text-body text-[var(--text-primary)]">{label}</span>
    </label>
  );
}
