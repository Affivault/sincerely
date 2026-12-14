import { MoreMenu } from '../../components/ui/MoreMenu';
import { StagePill, OutreachPill } from '../../components/contacts/PersonBadges';
import { usePipelines } from '../../hooks/usePipelines';
import { useEffect, useState } from 'react';
import { usePopover } from '../../hooks/usePopover';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { contactsApi, listsApi } from '../../api/contacts.api';
import { analyticsApi } from '../../api/analytics.api';
import { crmApi } from '../../api/crm.api';
import { leadsApi } from '../../api/leads.api';
import { inboxApi } from '../../api/inbox.api';
import { suppressionApi } from '../../api/suppression.api';
import { DealModal } from '../crm/DealsPage';
import { MeetingModal } from '../../components/crm/CrmPrimitives';
import { AddToCampaignModal } from '../../components/shared/AddToCampaignModal';
import { ContactHistory, ContactOrigin } from '../../components/crm/ContactHistory';
import { WhereWeAre } from '../../components/crm/WhereWeAre';
import { EngagementPanel } from '../../components/contacts/Engagement';
import { CrmContactPanel } from '../../components/integrations/CrmContactPanel';
import { ContactDuplicatesSection } from '../../components/contacts/Duplicates';
import { Profile360 } from '../../components/contacts/Profile360';
import { verificationApi } from '../../api/verification.api';
import { companiesApi } from '../../api/companies.api';
import {
  DEAL_STAGES, isColdEmailable, LIFECYCLE_LABEL, PROMOTION_LABEL, peoplePageHref,
  type Deal, type CrmEvent, type Lifecycle, type PromotionTrigger, formatDate, formatMoney } from '@lemlist/shared';
import { PageSkeleton } from '../../components/ui/Skeleton';
import { InlineEdit } from '../../components/ui/InlineEdit';
import { Modal } from '../../components/ui/Modal';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { usePendingRemoval } from '../../components/ui/UndoBar';
import { Button } from '../../components/ui/Button';
import { Avatar } from '../../components/shared/Avatar';
import { cn, formatRelativeTime } from '../../lib/utils';
import { ArrowLeft, Trash2, Mail, Building2, Briefcase, Phone, Linkedin, Globe, Send, FolderOpen, Plus, X, ArrowRightLeft, Check, Copy, CalendarPlus, ArrowUpRight, Ban, ExternalLink, Sparkles, Megaphone, MapPin } from 'lucide-react';
import toast from 'react-hot-toast';
import { CREDIT_PRICES, creditsLabel, deepCheckSkipped } from '@lemlist/shared';


export function ContactDetailPage() {
  const confirm = useConfirm();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pipes = usePipelines();
  const [showAddToListDropdown, setShowAddToListDropdown] = useState(false);
  const addToList = usePopover(showAddToListDropdown, () => setShowAddToListDropdown(false));
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [moveFromListId, setMoveFromListId] = useState<string | null>(null);
  const [moveToListId, setMoveToListId] = useState<string | null>(null);
  const [dealModal, setDealModal] = useState<Partial<Deal> | null | undefined>(undefined);
  const [eventModal, setEventModal] = useState<Partial<CrmEvent> | null | undefined>(undefined);
  const [showCampaignModal, setShowCampaignModal] = useState(false);
  // ?deal=new (the New deal button on a Contacts row) opens the deal form
  // once the person has loaded, then leaves the address clean.
  const [searchParams, setSearchParams] = useSearchParams();
  const wantsNewDeal = searchParams.get('deal') === 'new';

  const { data: contact, isLoading, isError, refetch } = useQuery({
    queryKey: ['contacts', id],
    queryFn: () => contactsApi.get(id!),
    enabled: !!id,
  });

  // Name the tab after the person, so several open contacts can be told apart.
  const tabName = contact ? [contact.first_name, contact.last_name].filter(Boolean).join(' ') || contact.email : '';
  useEffect(() => {
    if (!tabName) return;
    // AppLayout owns document.title (it adds the unread badge and rewrites it
    // whenever the count changes), so hand it the name rather than set it here.
    document.documentElement.dataset.pageName = tabName;
    document.title = `${tabName} · Sincerely`;
    return () => { delete document.documentElement.dataset.pageName; };
  }, [tabName]);

  /*
   * Deals this person leads AND deals they are merely on.
   *
   * listDeals only ever returned the first kind, which understated a
   * person's exposure badly: the technical evaluator who can sink four
   * deals looked, on their own page, like somebody with nothing riding on
   * anything. The summary merges both, and shares its cache key with the
   * history panel below so this costs no extra request.
   */
  const { data: crmSummary } = useQuery({
    queryKey: ['contact-crm', id],
    queryFn: () => crmApi.contactSummary(id!),
    enabled: !!id,
  });
  const contactDeals = crmSummary?.deals;

  /*
   * Every email exchanged with this lead (both directions), for the history
   * view: mail linked to them by id as well as mail matching their address,
   * a page at a time. Keyed by id and page size - the peek drawer reads a
   * smaller page under the same prefix, and must not overwrite this one.
   */
  const EMAIL_PAGE = 100;
  const {
    data: emailPages, hasNextPage: hasMoreEmails, fetchNextPage: fetchMoreEmails, isFetchingNextPage: loadingMoreEmails,
  } = useInfiniteQuery({
    queryKey: ['contact-emails', id, contact?.email, { limit: EMAIL_PAGE }],
    queryFn: ({ pageParam }) => inboxApi.list({ contact_id: id!, contact_email: contact!.email, limit: EMAIL_PAGE, page: pageParam }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.total_pages ? last.page + 1 : undefined),
    enabled: !!id && !!contact?.email,
  });
  const emails = (emailPages?.pages.flatMap((p) => p.data) || []) as any[];

  const { data: timeline } = useQuery({
    queryKey: ['contact-timeline', id],
    queryFn: () => analyticsApi.contactTimeline(id!),
    enabled: !!id,
  });

  const { data: contactLists } = useQuery({
    queryKey: ['contact-lists', id],
    queryFn: () => listsApi.getListsForContact(id!),
    enabled: !!id,
  });

  /* Leads for this person, so the profile can say "already a lead" rather
     than letting somebody create a second one and hit the unique index. */
  const { data: contactLeads } = useQuery({
    queryKey: ['leads', 'contact', id],
    queryFn: () => leadsApi.list({ contact_id: id!, status: 'all' }),
    enabled: !!id,
  });
  const openLead = (contactLeads || []).find((l) => l.status === 'open') || null;

  // Leads <-> Contacts by hand (above every early return: it is a hook).
  const moveStage = useMutation({
    mutationFn: (to: 'prospect' | 'contact' | 'customer') => contactsApi.setLifecycle([id!], to),
    onSuccess: (_r, to) => {
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      toast.success(to === 'customer' ? 'Marked as a customer' : to === 'contact' ? 'Converted to a contact - now on the Contacts page' : 'Moved back to Leads');
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Could not move them'),
  });
  const makeLead = useMutation({
    mutationFn: () => leadsApi.create({ contact_id: id!, source: 'Manual' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['leads'] });
      toast.success('Held in the Qualify queue');
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not create that lead'),
  });

  /*
   * Enrich: their LinkedIn profile, their company and their email, on a
   * button press only. It spends credits, so nothing calls it
   * except the two buttons on this page.
   */
  const enrich = useMutation({
    mutationFn: () => contactsApi.enrich(id!),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['companies'] });
      queryClient.invalidateQueries({ queryKey: ['prospecting', 'status'] });
      const found = !!r.enrichment.person || !!r.enrichment.company;
      const filled = r.filled.length + r.company_filled.length;
      if (!found) toast('Nothing new was found, so no credits were used.');
      else toast.success(filled > 0 ? `Enriched: ${filled} empty field${filled === 1 ? '' : 's'} filled in` : 'Enriched: the profile is up to date');
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not enrich this contact'),
  });
  const verify = useMutation({
    mutationFn: () => verificationApi.verifyContact(id!),
    onSuccess: (r) => {
      if (r.deep_skipped === 'no_credits') toast(deepCheckSkipped(), { icon: 'ℹ️' });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['verification-breakdown'] });
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not check this email'),
  });

  // Back to the list at once; the delete goes when the undo bar runs out,
  // and the list hides the row meanwhile.
  const gone = usePendingRemoval();
  const deleteContact = (email: string) => {
    gone.remove(id!, `Deleted ${email}`, async () => {
      await contactsApi.delete(id!);
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['contact-stats'] });
    });
    navigate('/contacts');
  };

  const addToListMutation = useMutation({
    mutationFn: (listId: string) => listsApi.addContacts(listId, [id!]),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contact-lists', id] });
      queryClient.invalidateQueries({ queryKey: ['lists'] });
      toast.success('Added to list');
      setShowAddToListDropdown(false);
    },
    onError: () => toast.error('Failed to add to list'),
  });

  const removeFromListMutation = useMutation({
    mutationFn: (listId: string) => listsApi.removeContacts(listId, [id!]),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contact-lists', id] });
      queryClient.invalidateQueries({ queryKey: ['lists'] });
      toast.success('Removed from list');
    },
    onError: () => toast.error('Failed to remove from list'),
  });

  const moveContactMutation = useMutation({
    mutationFn: ({ fromListId, toListId }: { fromListId: string; toListId: string }) =>
      listsApi.moveContact(id!, fromListId, toListId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contact-lists', id] });
      queryClient.invalidateQueries({ queryKey: ['lists'] });
      toast.success('Moved to new list');
      setShowMoveModal(false);
      setMoveFromListId(null);
      setMoveToListId(null);
    },
    onError: () => toast.error('Failed to move contact'),
  });

  // Inline edits save straight from the field. Any rejection is rethrown so
  // InlineEdit can put the previous value back on screen.
  const saveField = async (patch: Record<string, unknown>) => {
    try {
      await contactsApi.update(id!, patch as any);
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
    } catch (e: any) {
      toast.error(e?.response?.data?.error || 'Could not save that change');
      throw e;
    }
  };
  const field = (key: string) => (next: string) => saveField({ [key]: next || null });

  const suppressMutation = useMutation({
    mutationFn: () => suppressionApi.add(contact!.email, 'manual'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['suppression'] });
      // The badge on this page and on the list row both read is_suppressed.
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      toast.success('Added to suppression list — this contact won’t receive campaign emails');
    },
    onError: () => toast.error('Failed to add to suppression list'),
  });

  useEffect(() => {
    if (!wantsNewDeal || !contact) return;
    const name = [contact.first_name, contact.last_name].filter(Boolean).join(' ');
    setDealModal({ contact_name: name || contact.email, contact_email: contact.email, contact_id: contact.id, company: contact.company || null });
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete('deal'); return next; }, { replace: true });
  }, [wantsNewDeal, contact, setSearchParams]);

  if (!id) {
    return <div className="text-center py-12 text-[var(--text-secondary)]">Invalid contact URL.</div>;
  }

  if (isLoading) return <PageSkeleton variant="detail" bleed={false} />;

  if (isError && !contact) {
    return (
      <div className="text-center text-[var(--text-secondary)]">
        <p>Couldn't load this contact.</p>
        <button type="button" onClick={() => refetch()} className="mt-2 text-body font-medium text-[var(--indigo-text)] hover:underline">Try again</button>
      </div>
    );
  }

  if (!contact) {
    return <div className="text-center text-[var(--text-secondary)]">Contact not found</div>;
  }

  const fullName = [contact.first_name, contact.last_name].filter(Boolean).join(' ');
  const memberLists = (contactLists || []).filter((l: any) => l.is_member);
  const nonMemberLists = (contactLists || []).filter((l: any) => !l.is_member);

  /*
   * Whether a campaign can reach this person, answered on their own page.
   *
   * Their lists already say it, but only if you know the rule and read every
   * row - and the one question worth answering here is "can I pitch them".
   * The predicate is shared with the enrolment filter, so this cannot say yes
   * to somebody the server will silently drop.
   */
  const onLeadList = memberLists.some((l: any) => l.kind !== 'contact');
  const onContactList = memberLists.some((l: any) => l.kind === 'contact');
  const coldEmailable = isColdEmailable({ onLeadList, onContactList });
  const leadLists = memberLists.filter((l: any) => l.kind !== 'contact');
  const crmLists = memberLists.filter((l: any) => l.kind === 'contact');
  const stage = ((contact?.lifecycle || 'prospect') as Lifecycle);

  // Newest first, for the history and the "where we are" strip.
  const sortedEmails = [...emails].sort((a, b) => new Date(b.received_at).getTime() - new Date(a.received_at).getTime());
  // A queued or failed send is not a touch yet; the history shows it with its state.
  const sentEmails = sortedEmails.filter((m) => !(m.direction === 'outbound' && ['scheduled', 'sending', 'failed'].includes(m.sara_status)));
  const activity = (timeline || []) as any[];
  // The last thing they said in their own words, for the header: a person
  // page opens on the person, not on a form.
  const lastHeard = sentEmails.find((m) => m.direction !== 'outbound' && !m.auto_reply_kind && (m.body_text || m.body_html));
  const lastHeardText = lastHeard ? ownWords(lastHeard.body_text || stripTags(lastHeard.body_html || '')) : '';
  // contact_id is what puts the meeting on this profile's history — the
  // server can also match on email, but don't rely on that when we know it.
  const eventPrefill = { contact_id: contact.id, contact_name: fullName || contact.email, contact_email: contact.email };

  return (
    <div className="space-y-5">
      {/* Back link */}
      {/* Back to the page this person lives on: a lead's is Leads. */}
      <button
        onClick={() => navigate(peoplePageHref(stage))}
        className="flex items-center gap-1.5 text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors group"
      >
        <ArrowLeft className="h-3.5 w-3.5 group-hover:-translate-x-0.5 transition-transform" />
        {stage === 'prospect' ? 'Leads' : 'Contacts'}
      </button>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        {/* flex-1: the name gets the free width in the row, not just what
            is left after the buttons - it was truncating to "Maud Grevst..."
            with half the header empty. */}
        <div className="flex flex-1 items-center gap-3.5 min-w-0">
          <Avatar name={fullName || contact.email} email={contact.email} size="xl" />
          <div className="min-w-0 flex-1">
            <InlineEdit
              value={fullName}
              placeholder={contact.email}
              ariaLabel="name"
              textClassName="home-h1"
              inputClassName="home-h1"
              onSave={(next) => {
                // First token is the given name, the remainder the surname, so
                // "van der Berg" stays in one piece.
                const trimmed = next.trim();
                const cut = trimmed.indexOf(' ');
                return saveField(cut === -1
                  ? { first_name: trimmed || null, last_name: null }
                  : { first_name: trimmed.slice(0, cut), last_name: trimmed.slice(cut + 1).trim() || null });
              }}
            />
            <p className="text-body text-[var(--text-secondary)] truncate">
              {[contact.job_title, contact.company].filter(Boolean).join(' · ') || contact.email}
            </p>
            <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
              {contact.tags?.map((tag: any) => (
                <span
                  key={tag.id}
                  className="inline-flex items-center px-1.5 h-[18px] rounded text-micro font-semibold"
                  style={{ backgroundColor: tag.color + '20', color: tag.color }}
                >
                  {tag.name}
                </span>
              ))}
              {contact.is_unsubscribed && (
                <span className="inline-flex items-center px-1.5 h-[18px] rounded text-micro font-semibold text-amber-700 dark:text-amber-400 bg-amber-500/10">Unsubscribed</span>
              )}
              {contact.is_bounced && (
                <span className="inline-flex items-center px-1.5 h-[18px] rounded text-micro font-semibold text-rose-700 dark:text-rose-400 bg-rose-500/10">Bounced</span>
              )}
              {(contact as any).is_suppressed && (
                <span title="On your suppression list - no campaign will email this address." className="inline-flex items-center px-1.5 h-[18px] rounded text-micro font-semibold text-amber-700 dark:text-amber-400 bg-amber-500/10">Suppressed</span>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/*
            Offered only when it would actually work. The panel below states
            whether cold outreach can reach this person; a live button beside
            a line saying it cannot would make the page argue with itself, and
            the enrolment would be dropped server-side anyway.
          */}
          {/* Enrich lives on the 360 profile below, beside what it fills in;
              a second copy up here read as two different things. */}
          <button
            onClick={() => setShowCampaignModal(true)}
            disabled={!coldEmailable}
            title={coldEmailable
              ? undefined
              : 'Cold campaigns only send to lead lists. Add this person to a lead list first.'}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-[var(--bg-surface)] disabled:hover:text-[var(--text-secondary)]"
          >
            <Send className="h-3.5 w-3.5" /> Add to campaign
          </button>
          <button
            onClick={() => setEventModal({ ...eventPrefill, type: 'meeting' })}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <CalendarPlus className="h-3.5 w-3.5" /> Book meeting
          </button>
          <button
            onClick={() => setDealModal({ contact_name: fullName || contact.email, contact_email: contact.email, contact_id: contact.id, company: contact.company || null })}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-[var(--indigo)] text-white text-body font-medium hover:bg-[var(--indigo-hover)] transition-colors shadow-[inset_0_1px_0_rgba(255,255,255,0.15)]"
          >
            New deal
          </button>
          <MoreMenu
            label="More actions for this contact"
            items={[
              {
                label: 'Suppress this address',
                icon: Ban,
                disabled: suppressMutation.isPending,
                hint: 'No campaign will email this address again',
                onSelect: () => confirm(
                  { title: `Suppress ${contact.email}?`, body: 'No campaign will email this address again — including campaigns they are already part of.', confirmLabel: 'Suppress' },
                  () => suppressMutation.mutate(),
                ),
              },
              { label: 'Delete contact', icon: Trash2, danger: true, onSelect: () => deleteContact(contact.email) },
            ]}
          />
        </div>
      </div>

      {lastHeardText && (
        <section data-person-said className="max-w-[78ch] border-l-2 border-[var(--border-default)] pl-4">
          <p className="text-caption font-medium text-[var(--text-tertiary)]">
            {(contact.first_name || 'They')} wrote {formatRelativeTime(lastHeard.received_at)}
            {lastHeard.subject ? <span className="text-[var(--text-muted)]"> · {lastHeard.subject}</span> : null}
          </p>
          <p className="said-lg mt-1 line-clamp-4 text-[var(--text-primary)]">{lastHeardText}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {lastHeard.relay_next_step && (
              <p className="relay-line" data-relay-next>
                <Sparkles className="h-3 w-3" /><b>Relay</b>{lastHeard.relay_next_step}
              </p>
            )}
            <button
              onClick={() => navigate(`/inbox?message=${lastHeard.id}`)}
              className="inline-flex items-center gap-1 text-caption font-medium text-[var(--indigo-text)] hover:underline"
            >
              Reply <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
        </section>
      )}

      {/* Where things stand with this person, before anything is read. */}
      <WhereWeAre
        contactId={contact.id}
        away={{ until: (contact as any).away_until ?? null, returnsOn: (contact as any).away_returns_on ?? null, note: (contact as any).away_note ?? null }}
        emails={sentEmails}
        activity={activity}
        onBookMeeting={() => setEventModal({ ...eventPrefill, type: 'meeting' })}
        onNewDeal={() => setDealModal({ contact_name: fullName || contact.email, contact_email: contact.email, contact_id: contact.id, company: contact.company || null })}
      />

      {/* Only there when this person seems to be on more than one record.
          Merging into another record moves you to the one that was kept. */}
      <ContactDuplicatesSection
        contactId={contact.id}
        onMerged={(primaryId) => { if (primaryId !== contact.id) navigate(`/contacts/${primaryId}`, { replace: true }); }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Contact Info */}
        <div>
          {/*
            Where this person stands, and whether you may pitch them.

            Two facts the profile never answered. The stage was only ever
            visible as a column on the list you came from, and whether a
            campaign could reach somebody was not stated anywhere at all -
            you found out by enrolling them and reading the skips.
          */}
          <div className="record-section">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <h2 className="text-caption font-bold text-[var(--text-tertiary)]">Stage</h2>
              <StagePill lifecycle={stage} />
              {/* The person's call, either way: automatic promotion only
                  ever moves forward. */}
              <span className="ml-auto inline-flex items-center gap-2">
                {stage === 'contact' && (
                  <button
                    type="button"
                    onClick={() => moveStage.mutate('customer')}
                    disabled={moveStage.isPending}
                    className="inline-flex min-h-6 items-center text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline disabled:opacity-50"
                  >
                    Mark as customer
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => moveStage.mutate(stage === 'prospect' ? 'contact' : 'prospect')}
                  disabled={moveStage.isPending}
                  className="inline-flex min-h-6 items-center text-caption font-medium text-[var(--indigo-text)] hover:underline disabled:opacity-50"
                >
                  {stage === 'prospect' ? 'Convert to contact' : 'Move back to leads'}
                </button>
              </span>
            </div>
            {/* The lifecycle as a step track: done steps and the current one filled in blue. */}
            {(() => {
              const steps = [{ key: 'prospect', label: 'Lead' }, { key: 'contact', label: 'Contact' }, { key: 'customer', label: 'Customer' }];
              const at = Math.max(0, steps.findIndex((s) => s.key === stage));
              return (
                <ol className="mb-2.5 grid grid-cols-3 gap-1" aria-label="Lifecycle" data-stage-track>
                  {steps.map((s, i) => (
                    <li key={s.key} className="min-w-0">
                      <span className={cn('block h-1.5 rounded-full', i <= at ? 'bg-[var(--indigo)]' : 'bg-[var(--bg-elevated)]', i < at && 'opacity-60')} />
                      <span className={cn('mt-1 block truncate text-micro', i === at ? 'font-semibold text-[var(--indigo-text)]' : 'text-[var(--text-tertiary)]')} aria-current={i === at ? 'step' : undefined}>{s.label}</span>
                    </li>
                  ))}
                </ol>
              );
            })()}
            {/* Why they are where they are, so a move is never a mystery. */}
            {stage === 'prospect' && (contact as any).promoted_by === 'manual' ? (
              <p className="mb-2 text-caption text-[var(--text-tertiary)] leading-snug">
                Moved back to Leads by hand, so replies and meetings will not move them to Contacts on their own.
              </p>
            ) : stage !== 'prospect' && (contact as any).promoted_by && PROMOTION_LABEL[(contact as any).promoted_by as PromotionTrigger] ? (
              <p className="mb-2 text-caption text-[var(--text-tertiary)] leading-snug">
                Became a {stage}: {PROMOTION_LABEL[(contact as any).promoted_by as PromotionTrigger]}.
              </p>
            ) : null}
            {/* Where they stand in outreach: the same states as the Leads
                table, read from the same definition. */}
            {(contact as any).outreach && (stage === 'prospect' || (contact as any).outreach.state !== 'none') && (
              <div className="mb-2 flex min-w-0 items-center gap-2">
                <span className="text-caption text-[var(--text-tertiary)] flex-shrink-0">Outreach</span>
                <OutreachPill outreach={(contact as any).outreach} withCampaign />
              </div>
            )}
            <div className={cn(
              'flex items-start gap-2 rounded-md px-2.5 py-2 text-caption leading-snug',
              coldEmailable
                ? 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                : 'bg-[var(--indigo-subtle)] text-[var(--text-primary)] border border-[color:color-mix(in_srgb,var(--indigo)_20%,transparent)]',
            )}>
              <Megaphone className={cn('h-3.5 w-3.5 flex-shrink-0 mt-px', coldEmailable ? 'text-[var(--text-tertiary)]' : 'text-[var(--indigo-text)]')} />
              <span>
                {coldEmailable
                  ? 'Can be added to a campaign.'
                  : onContactList
                    ? 'Not reachable by cold campaigns — filed in the CRM and on no lead list.'
                    : 'Not reachable by cold campaigns.'}
              </span>
            </div>
          </div>

          {/* How warm they are, and from what: the same score as the list's
              Engagement column, recounted fresh with its reasons. */}
          <div className="record-section">
            <h2 className="text-caption font-bold text-[var(--text-tertiary)] mb-2.5">Engagement</h2>
            <EngagementPanel contactId={contact.id} />
          </div>

          {/* Where they stand in a connected HubSpot or Pipedrive (nothing when none is). */}
          <CrmContactPanel contactId={contact.id} hasEmail={!!contact.email} />

          <div className="record-section">
            <h2 className="text-caption font-bold text-[var(--text-tertiary)] mb-3">Contact info</h2>
            <div className="space-y-2.5">
              {/* Every field renders whether or not it's filled — you can't type
                  into a row the UI hides because it's empty. */}
              <InfoRow
                icon={Mail}
                label="Email"
                value={contact.email}
                copyable
                onSave={(next) => {
                  // The address is this record's identity — it can be corrected
                  // but never cleared, so guard before the request goes out.
                  if (!next.trim()) { toast.error('A contact needs an email address'); return Promise.reject(new Error('empty')); }
                  return saveField({ email: next.trim() });
                }}
              />
              {/* Once the lead is linked to an account, the company stops
                  being a text field and becomes the way into it. */}
              {contact.company_id ? (
                <div className="flex items-start gap-3">
                  <Building2 className="h-4 w-4 text-[var(--text-secondary)] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-body text-[var(--text-secondary)]">Company</p>
                    <Link
                      to={`/companies/${contact.company_id}`}
                      className="group inline-flex items-center gap-1 text-strong text-[var(--text-primary)] hover:text-[var(--indigo-text)] transition-colors min-w-0"
                    >
                      <span className="truncate">{contact.company || 'View account'}</span>
                      <ArrowUpRight aria-hidden="true" className="h-3 w-3 flex-shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
                    </Link>
                  </div>
                </div>
              ) : (
                <InfoRow icon={Building2} label="Company" value={contact.company} onSave={field('company')} />
              )}
              <InfoRow icon={Briefcase} label="Job title" value={contact.job_title} onSave={field('job_title')} />
              <InfoRow icon={MapPin} label="Location" value={contact.location} onSave={field('location')} />
              {contact.city && <InfoRow icon={MapPin} label="City" value={contact.city} onSave={field('city')} />}
              {contact.state && <InfoRow icon={MapPin} label="State" value={contact.state} onSave={field('state')} />}
              <InfoRow icon={MapPin} label="Country" value={contact.country ?? null} onSave={field('country')} />
              <InfoRow icon={Building2} label="Industry" value={contact.industry ?? null} onSave={field('industry')} />
              <InfoRow icon={Phone} label="Phone" value={contact.phone} onSave={field('phone')} />
              <InfoRow icon={Linkedin} label="LinkedIn" value={contact.linkedin_url} isLink onSave={field('linkedin_url')} />
              <InfoRow icon={Globe} label="Website" value={contact.website} isLink onSave={field('website')} />
            </div>
            {contact.company_id && <CompanyFacts companyId={contact.company_id} />}
            <div className="mt-3 pt-3 border-t border-[var(--border-subtle)] space-y-1.5">
              <ContactOrigin
                source={contact.source}
                importSource={contact.import_source}
                importedAt={contact.imported_at}
                createdAt={contact.created_at}
              />
              <p className="text-caption text-[var(--text-tertiary)]">Added {formatDate(contact.created_at)} · updated {formatDate(contact.updated_at)}</p>
            </div>
          </div>

          {/* Lists Section */}
          <div className="record-section">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-caption font-bold text-[var(--text-tertiary)]">Lists</h2>
              <div className="relative">
                <button
                  {...addToList.triggerProps}
                  onClick={() => setShowAddToListDropdown(!showAddToListDropdown)}
                  aria-label="Add to a list"
                  className="inline-flex items-center gap-1 h-6 px-2 text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] rounded-md transition-colors"
                >
                  <Plus className="h-3 w-3" />
                  Add
                </button>
                {showAddToListDropdown && (
                  <>
                    <div className="fixed inset-0 z-40" aria-hidden onClick={() => setShowAddToListDropdown(false)} />
                    <div {...addToList.panelProps} className="absolute right-0 top-full mt-1 z-50 w-52 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl shadow-lg overflow-hidden">
                      {nonMemberLists.length === 0 ? (
                        <p className="px-3 py-3 text-body text-[var(--text-tertiary)] text-center">
                          Already on all lists
                        </p>
                      ) : (
                        nonMemberLists.map((list: any) => (
                          <button
                            key={list.id}
                            onClick={() => addToListMutation.mutate(list.id)}
                            disabled={addToListMutation.isPending}
                            className="w-full flex items-center gap-2 px-3 py-2.5 text-strong text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                          >
                            <FolderOpen className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                            <span className="flex-1 text-left truncate">{list.name}</span>
                          </button>
                        ))
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
            {memberLists.length === 0 ? (
              <p className="text-body text-[var(--text-tertiary)]">Not on any lists yet</p>
            ) : (
              <div className="space-y-1">
                {/*
                  Grouped, because after the split the two mean opposite
                  things: one is an outreach audience, the other is the CRM.
                  A flat column of names cannot tell you which is which, and
                  that is exactly the fact you came to this panel for.
                */}
                {([
                  ['Lead lists', leadLists, 'Campaigns can send to these.'],
                  ['Contact lists', crmLists, 'Cold campaigns can never send to these.'],
                ] as [string, any[], string][]).filter(([, ls]) => ls.length > 0).map(([label, ls, hint]) => (
                  <div key={label} className="pt-1 first:pt-0">
                    <p className="px-0.5 pb-1 text-caption font-medium text-[var(--text-tertiary)]" title={hint}>
                      {label}
                    </p>
                    <div className="space-y-1">
                {ls.map((list: any) => (
                  <div
                    key={list.id}
                    className="flex items-center gap-2 h-8 px-2.5 rounded-md bg-[var(--bg-elevated)] group"
                  >
                    <FolderOpen className="h-3 w-3 text-[var(--text-tertiary)] flex-shrink-0" />
                    <span className="flex-1 text-body font-medium text-[var(--text-primary)] truncate">
                      {list.name}
                    </span>
                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      {!list.is_default && (
                        <button
                          onClick={() => { setMoveFromListId(list.id); setMoveToListId(null); setShowMoveModal(true); }}
                          className="icon-btn h-6 w-6"
                          title="Move to another list"
                          aria-label={`Move to another list from ${list.name}`}
                        >
                          <ArrowRightLeft className="h-3 w-3" />
                        </button>
                      )}
                      {!list.is_default && (
                        <button
                          onClick={() => removeFromListMutation.mutate(list.id)}
                          className="icon-btn h-6 w-6 hover:text-rose-500 hover:bg-rose-500/10"
                          title="Remove from list"
                          aria-label={`Remove from ${list.name}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Deals — this lead's CRM pipeline */}
          <div className="record-section">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-caption font-bold text-[var(--text-tertiary)]">Deals</h2>
              <div className="flex items-center gap-1">
                {/* The step before a deal. A promising reply is not a
                    forecast entry yet, and putting it straight into the
                    pipeline is what makes conversion rates meaningless. */}
                <button
                  onClick={() => makeLead.mutate()}
                  disabled={makeLead.isPending || !!openLead}
                  title={openLead ? 'Already waiting in the Qualify queue' : 'Hold this person in the Qualify queue, out of the pipeline, until they are qualified'}
                  className="inline-flex items-center gap-1 h-6 px-2 text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] rounded-md transition-colors disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3" /> Hold to qualify
                </button>
                <button
                  onClick={() => setDealModal({ contact_name: fullName || contact.email, contact_email: contact.email, contact_id: contact.id, company: contact.company || null })}
                  className="inline-flex items-center gap-1 h-6 px-2 text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] rounded-md transition-colors"
                >
                  <Plus className="h-3 w-3" /> New deal
                </button>
              </div>
            </div>

            {/* An open lead for this person, so the two entry points above
                cannot quietly compete with each other. */}
            {openLead && (
              <Link
                to="/leads/inbox"
                className="mb-2 flex items-center gap-2 rounded-md border border-[color:color-mix(in_srgb,var(--indigo)_25%,transparent)] bg-[var(--indigo-subtle)] px-2.5 py-1.5 transition-colors hover:bg-[color:color-mix(in_srgb,var(--indigo-subtle)_70%,transparent)]"
              >
                <Sparkles className="h-3 w-3 flex-shrink-0 text-[var(--indigo-text)]" />
                <span className="min-w-0 flex-1 truncate text-caption font-medium text-[var(--text-primary)]">
                  To qualify: {openLead.title}
                </span>
                <span className="flex-shrink-0 text-micro text-[var(--text-tertiary)]">Qualify →</span>
              </Link>
            )}
            {!contactDeals || contactDeals.length === 0 ? (
              <p className="text-body text-[var(--text-tertiary)]">Not on any deals yet</p>
            ) : (
              <div className="space-y-1">
                {contactDeals.map((d) => {
                  const stage = { label: pipes.stageLabel(d) };
                  const dot = d.stage === 'won' ? 'bg-emerald-500' : d.stage === 'lost' ? 'bg-rose-500' : d.stage === 'proposal' ? 'bg-amber-500' : d.stage === 'qualified' ? 'bg-[var(--indigo)]' : 'bg-slate-400';
                  return (
                    <Link
                      key={d.id}
                      to={`/deals/${d.id}`}
                      className="w-full flex items-center gap-2 min-h-9 py-1 px-2.5 rounded-md bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] transition-colors text-left"
                    >
                      <span className={cn('h-2 w-2 rounded-full flex-shrink-0', dot)} />
                      <span className="flex-1 min-w-0">
                        <span className="block truncate text-body font-medium text-[var(--text-primary)]">{d.title}</span>
                        {/* Says why they are on it. "Blocker on the Northbeam
                            renewal" is a different fact from "owns it". */}
                        {d.participant_role && (
                          <span className="block truncate text-micro text-[var(--text-tertiary)]">{d.participant_role}</span>
                        )}
                      </span>
                      <span className="text-caption text-[var(--text-tertiary)] flex-shrink-0">{stage?.label}</span>
                      <span className="text-body font-semibold text-[var(--text-primary)] tabular flex-shrink-0">{formatMoney(d.value || 0, d.currency)}</span>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Everything you can do with this person, and everything that has
            already happened, in one column. Three tabs used to split a single
            story: the emails were in one, the notes in another, the campaign
            events in a third, and none of them let you reply. */}
        <div className="lg:col-span-2 space-y-4">
          <Profile360
            contact={contact}
            enriching={enrich.isPending}
            verifying={verify.isPending}
            onEnrich={() => enrich.mutate()}
            onVerify={() => verify.mutate()}
            onApply={(f, value) => { saveField({ [f]: value }).catch(() => {}); }}
          />
          <ContactHistory
            contactId={contact.id}
            contactName={fullName}
            contactEmail={contact.email}
            emails={sortedEmails}
            campaignActivity={activity}
            hasMoreEmails={!!hasMoreEmails}
            loadingMoreEmails={loadingMoreEmails}
            onLoadMoreEmails={() => fetchMoreEmails()}
            activityCapped={activity.length >= 100}
          />
        </div>
      </div>

      {/* Move Contact Modal */}
      {showMoveModal && moveFromListId && (
        <Modal
          isOpen={showMoveModal}
          onClose={() => setShowMoveModal(false)}
          title="Move to list"
          description={`Move from "${memberLists.find((l: any) => l.id === moveFromListId)?.name}" to:`}
          size="sm"
          footer={
            <>
              <Button variant="secondary" size="md" onClick={() => setShowMoveModal(false)}>Cancel</Button>
              <Button
                size="md"
                disabled={!moveToListId || moveContactMutation.isPending}
                onClick={() => {
                  if (moveFromListId && moveToListId) {
                    moveContactMutation.mutate({ fromListId: moveFromListId, toListId: moveToListId });
                  }
                }}
              >
                {moveContactMutation.isPending ? 'Moving…' : 'Move'}
              </Button>
            </>
          }
        >
          <div className="space-y-1.5 max-h-64 overflow-y-auto -mx-1 px-1">
            {(contactLists || [])
              .filter((l: any) => l.id !== moveFromListId && !l.is_default)
              .map((list: any) => (
                <button
                  key={list.id}
                  onClick={() => setMoveToListId(list.id)}
                  className={cn(
                    'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition-colors border',
                    moveToListId === list.id
                      ? 'bg-[var(--indigo-subtle)] border-[color:color-mix(in_srgb,var(--indigo)_30%,transparent)]'
                      : 'hover:bg-[var(--bg-hover)] border-transparent'
                  )}
                >
                  <FolderOpen className={cn('h-4 w-4', moveToListId === list.id ? 'text-[var(--indigo-text)]' : 'text-[var(--text-tertiary)]')} />
                  <span className="flex-1 text-left text-strong font-medium text-[var(--text-primary)] truncate">
                    {list.name}
                  </span>
                  {list.is_member && (
                    <span className="text-micro font-medium text-[var(--text-tertiary)] bg-[var(--bg-elevated)] px-1.5 py-0.5 rounded-full">
                      Already on
                    </span>
                  )}
                  {moveToListId === list.id && (
                    <Check className="h-4 w-4 text-[var(--indigo-text)]" />
                  )}
                </button>
              ))}
          </div>
        </Modal>
      )}

      {dealModal !== undefined && <DealModal deal={dealModal} onClose={() => setDealModal(undefined)} />}
      {eventModal !== undefined && <MeetingModal event={eventModal} onClose={() => setEventModal(undefined)} />}
      {showCampaignModal && <AddToCampaignModal contactIds={[contact.id]} onClose={() => setShowCampaignModal(false)} />}
    </div>
  );
}

/**
 * Their company's size, industry, location and switchboard, editable here.
 * These live on the company record (shared by everyone who works there,
 * and read by {{company_size}} and friends), so a change here is a change
 * for all of them - which the heading says.
 */
function CompanyFacts({ companyId }: { companyId: string }) {
  const qc = useQueryClient();
  const { data, isError } = useQuery({
    queryKey: ['company-summary', companyId],
    queryFn: () => companiesApi.summary(companyId),
    staleTime: 60_000,
  });
  const company = data?.company;
  if (isError || !company) return null;
  const save = (key: 'size' | 'industry' | 'location' | 'phone' | 'website' | 'linkedin_url') => async (next: string) => {
    try {
      await companiesApi.update(companyId, { [key]: next.trim() || null });
      qc.invalidateQueries({ queryKey: ['company-summary', companyId] });
      qc.invalidateQueries({ queryKey: ['companies'] });
      qc.invalidateQueries({ queryKey: ['contact-facets'] });
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not save that');
      throw err;
    }
  };
  const people = data?.contacts?.length || 0;
  return (
    <div className="mt-3 pt-3 border-t border-[var(--border-subtle)]" data-company-facts>
      <p className="text-caption font-semibold text-[var(--text-tertiary)] mb-2.5">
        {company.name}
        {people > 1 && <span className="font-normal"> - shared with {people - 1} other{people === 2 ? '' : 's'} there</span>}
      </p>
      <div className="space-y-2.5">
        <InfoRow icon={Briefcase} label="Company size" value={company.size} onSave={save('size')} />
        <InfoRow icon={Building2} label="Company industry" value={company.industry} onSave={save('industry')} />
        <InfoRow icon={MapPin} label="Company location" value={company.location} onSave={save('location')} />
        <InfoRow icon={Phone} label="HQ phone" value={company.phone ?? null} onSave={save('phone')} />
        <InfoRow icon={Globe} label="Company website" value={company.website} isLink onSave={save('website')} />
        <InfoRow icon={Linkedin} label="Company LinkedIn" value={company.linkedin_url} isLink onSave={save('linkedin_url')} />
      </div>
    </div>
  );
}

function InfoRow({
  icon: Icon,
  label,
  value,
  isLink,
  copyable,
  onSave,
}: {
  icon: React.ElementType;
  label: string;
  value?: string | null;
  isLink?: boolean;
  copyable?: boolean;
  /** Supply this and the value becomes the input — click it and type. */
  onSave?: (next: string) => Promise<unknown>;
}) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    navigator.clipboard.writeText(value || '').then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {
      toast.error('Failed to copy to clipboard');
    });
  }

  return (
    <div className="flex items-start gap-3 group/inforow">
      <Icon className="h-4 w-4 text-[var(--text-secondary)] mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-body text-[var(--text-secondary)]">{label}</p>
        <div className="flex items-center gap-1.5 min-w-0">
          {onSave ? (
            <span className="min-w-0 flex-1">
              <InlineEdit
                value={value}
                placeholder={`Add ${/^[A-Z][a-z]/.test(label) && !/^LinkedIn/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label}`}
                ariaLabel={label.toLowerCase()}
                type={isLink ? 'url' : 'text'}
                textClassName="text-strong text-[var(--text-primary)]"
                inputClassName="text-strong"
                onSave={onSave}
              />
            </span>
          ) : isLink ? (
            <a
              href={(value || '').startsWith('http') ? value! : `https://${value}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-strong text-[var(--text-primary)] hover:underline truncate block"
            >
              {value}
            </a>
          ) : (
            <p className="text-strong text-[var(--text-primary)] truncate">{value}</p>
          )}
          {onSave && isLink && value && (
            <a
              href={value.startsWith('http') ? value : `https://${value}`}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open ${label}`}
              aria-label={`Open ${label}`}
              className="inline-flex min-h-6 min-w-6 items-center justify-center shrink-0 opacity-0 group-hover/inforow:opacity-100 group-focus-within/inforow:opacity-100 focus-visible:opacity-100 transition-opacity p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          {copyable && value && (
            <button
              onClick={handleCopy}
              title="Copy to clipboard"
              aria-label={`Copy ${label}`}
              className="inline-flex min-h-6 min-w-6 items-center justify-center shrink-0 opacity-0 group-hover/inforow:opacity-100 group-focus-within/inforow:opacity-100 focus-visible:opacity-100 transition-opacity p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              {copied ? (
                <Check className="h-3 w-3 text-[var(--success)]" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Their own words: drops quoted history and signatures below "On ... wrote:". */
function ownWords(text: string): string {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('>')) break;
    if (/^On .+wrote:?$/i.test(t) || /^-{2,}\s*$/.test(t) || /^From: /i.test(t)) break;
    out.push(t);
  }
  // A one- or two-word last line after a blank one is a sign-off ("Maud").
  while (out.length && !out[out.length - 1]) out.pop();
  const last = out[out.length - 1] || '';
  if (out.length > 2 && !out[out.length - 2] && last.split(/\s+/).length <= 2) out.pop();
  return out.join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
}

function stripTags(html: string): string {
  return html.replace(/<(br|\/p|\/div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
