import { useState, useEffect, useRef, useMemo, useCallback, useId, Children, cloneElement, isValidElement } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useDraftRecovery, useUnsavedChangesWarning } from '../../hooks/useDraftRecovery';
import { draftAgeLabel, firstBlocker, plural, effectiveThreadMode, baseSubject } from '@lemlist/shared';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { campaignsApi, type WrittenSequence, type LiveEditLine, type LiveEditPreview } from '../../api/campaigns.api';
import { WriteWithRelay } from '../../components/campaigns/WriteWithRelay';
import { PersonalizationPanel, TimezoneCoverageNote, countGaps, shouldPauseLaunch } from '../../components/campaigns/PersonalizationPanel';
import { ReadinessSummary } from '../../components/delivery/ReadinessPanel';
import { previewPersonalization, countSpinVariants, PLACEHOLDER, blankTagsFor, TAG_LABELS, SAMPLE_PREVIEW_SENDER, pickSignature, signatureHasContent, signatureTextToHtml, campaignSignatureUse, withAutoSignature, type SignatureUse } from '@lemlist/shared';
import { smtpApi } from '../../api/smtp.api';
import { settingsApi } from '../../api/settings.api';
import { contactsApi, listsApi } from '../../api/contacts.api';
import { sendingSchedulesApi, type SendingSchedule } from '../../api/sending-schedules.api';
import { templateApi } from '../../api/template.api';
import { apiClient } from '../../api/client';
import { Link } from 'react-router-dom';
import { Spinner } from '../../components/ui/Spinner';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { LiveReviewDialog } from '../../components/campaigns/LiveReviewDialog';
import { Avatar } from '../../components/shared/Avatar';
import { SpamWordHint } from '../../components/shared/SpamWordHint';
import { FlowBuilder } from '../../components/campaigns/FlowBuilder';
import { PersonalizationDropdown } from '../../components/campaigns/PersonalizationDropdown';
import { AddPeopleDialog } from '../../components/campaigns/AddPeopleDialog';
import { RichTextEditor } from '../../components/ui/RichTextEditor';
import { Toggle } from '../../components/ui/Toggle';
import type { FlowStep } from '../../components/campaigns/FlowBuilder';
import { ContactPreviewPanel } from '../../components/campaigns/ContactPreviewPanel';
import { BlackoutDatesEditor } from '../../components/shared/BlackoutDatesEditor';
import { DomainPaceEditor } from '../../components/mailbox/DomainPaceEditor';
import { PreflightDialog, type Refusal } from '../../components/campaigns/LaunchPreflight';
import { LaunchMoment } from '../../components/campaigns/LaunchMoment';
import { BuilderTabs } from '../../components/campaigns/BuilderTabs';
import { SendLightsPicker } from '../../components/campaigns/SendLightsPicker';
import { DEFAULT_SEND_LIGHTS, SEND_LIGHTS, type SendLight } from '@lemlist/shared';
import { cn } from '../../lib/utils';
import { parseDatetimeLocalInTimezone, formatDatetimeLocalInTimezone } from '../../lib/timezone';
import { ArrowLeft, Mail, Clock, Save, Users, Check, Settings, Layers, Search, ChevronLeft, ChevronRight, ChevronDown, Eye, Send, AlertTriangle, Rocket, Plus, Sparkles, Loader2, X, History, Pencil } from 'lucide-react';
import toast from 'react-hot-toast';
import { StepType, formatDailyLimit, warmupAllowance } from '@lemlist/shared';
import { keepPrevious } from '../../lib/listQuery';
import { blockedProps, BLOCKED_CLASS } from '../../lib/blockedAction';
import type {
  CreateCampaignInput, CreateStepInput, CampaignStep, SmtpAccount, ContactWithTags,
  PersonalizationAudit, EnrolResult, EmptyAudienceAdvice,
} from '@lemlist/shared';
import { emptyAudienceAdvice } from '@lemlist/shared';

const BROWSER_TZ = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/*
 * Indexed by section: 0 sending, 1 sequence, 2 audience, 3 review - the
 * numbers saved drafts and the pre-flight issues use. WIZARD_ORDER is the
 * order they are walked in: write first, then who it goes to. Sending is
 * set up for you from your healthy mailboxes, so it comes last, before
 * the review, for anyone who wants to change it.
 */
const isLiveStatus = (status?: string) => status === 'running' || status === 'paused' || status === 'scheduled';
const isFinishedStatus = (status?: string) => status === 'completed' || status === 'cancelled';

const WIZARD_STEPS = [
  { label: 'Sending', icon: Settings, description: 'Set up for you' },
  { label: 'Sequence', icon: Layers, description: 'What you will say' },
  { label: 'People', icon: Users, description: 'Who will receive it' },
  { label: 'Launch', icon: Rocket, description: 'Check & launch' },
];
const WIZARD_ORDER = [1, 2, 0, 3] as const;

const TONE_OPTIONS = [
  { value: 'professional', label: 'Professional', icon: '💼', description: 'Polite, B2B, formal-leaning' },
  { value: 'casual', label: 'Casual', icon: '👋', description: 'Friendly, conversational' },
  { value: 'formal', label: 'Formal', icon: '🎩', description: 'Strict, traditional business' },
];


/* ─── Section card with clean header ─────────────────────────────── */


/* ─── Field components ───────────────────────────────────────────── */

/* A label that names its control. A lone <input>/<select>/<textarea> child
   is wired up automatically; a control nested in a wrapper passes `controlId`;
   anything else (a row of buttons, an editor, two linked inputs) becomes a
   labelled group so the label is never orphaned. */
function Field({ label, hint, controlId, children }: { label: React.ReactNode; hint?: string; controlId?: string; children: React.ReactNode }) {
  const auto = useId();
  const only = Children.count(children) === 1 && isValidElement<{ id?: string }>(children) ? children : null;
  const direct = !!only && typeof only.type === 'string' && ['input', 'select', 'textarea'].includes(only.type);
  const forId = direct ? (only!.props.id ?? auto) : controlId;
  const body = direct && !only!.props.id ? cloneElement(only!, { id: auto }) : children;
  const labelCls = 'block text-caption font-semibold text-[var(--text-secondary)] mb-1.5';
  return (
    <div role={forId ? undefined : 'group'} aria-labelledby={forId ? undefined : auto}>
      {forId
        ? <label htmlFor={forId} className={labelCls}>{label}</label>
        : <span id={auto} className={labelCls}>{label}</span>}
      {body}
      {hint && <p className="text-caption text-[var(--text-tertiary)] mt-1.5">{hint}</p>}
    </div>
  );
}

/* How fast a campaign can go with these settings: sends an hour from the
   average gap, and a day from that across the window, capped by the limit.
   Overnight windows (22:00-06:00) wrap, as isWithinSendWindow does. */
function sendPace(form: { send_window_start?: string | null; send_window_end?: string | null; daily_limit?: number | null; delay_between_emails_min?: number | null; delay_between_emails_max?: number | null }) {
  const avgGap = ((form.delay_between_emails_min ?? 50) + (form.delay_between_emails_max ?? 200)) / 2;
  const perHour = avgGap > 0 ? Math.floor(3600 / avgGap) : 3600;
  const [sh = 0, sm = 0] = (form.send_window_start || '09:00').split(':').map(Number);
  const [eh = 17, em = 0] = (form.send_window_end || '17:00').split(':').map(Number);
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  const windowHours = (end >= start ? end - start : 24 * 60 - start + end) / 60;
  const byWindow = perHour * windowHours;
  const limit = form.daily_limit && form.daily_limit > 0 ? form.daily_limit : Infinity;
  return { perHour, windowHours, perDay: Math.min(limit, byWindow), cappedBy: limit < byWindow ? 'limit' as const : 'window' as const };
}

const inputCls =
  'w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-strong text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-2 focus:ring-[var(--indigo-subtle)] transition-all';

/* ─── Main component ─────────────────────────────────────────────── */

export function CampaignCreatePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isEdit = !!id;

  const [campaignForm, setCampaignForm] = useState<CreateCampaignInput>({
    name: '',
    // Where the person building it is, not Greenwich: "9 to 5" in UTC is
    // the middle of the night for half the people who never change it.
    timezone: BROWSER_TZ,
    send_window_start: '09:00',
    send_window_end: '17:00',
    send_days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
    daily_limit: 50,
    delay_between_emails_min: 50,
    delay_between_emails_max: 200,
    stop_on_reply: true,
    ab_auto_promote: false,
    send_in_recipient_timezone: false,
    track_opens: true,
    track_clicks: true,
    // On unless switched off: Gmail and Yahoo expect it from bulk senders,
    // and a visible way out costs fewer spam complaints than it saves.
    include_unsubscribe: true,
    scheduled_at: null,
    // Verified addresses only, until the person launching chooses more.
    send_lights: [...DEFAULT_SEND_LIGHTS],
  });

  const [steps, setSteps] = useState<FlowStep[]>([]);
  const [editingStep, setEditingStep] = useState<number | null>(null);
  // Tracks the live editingStep for async callbacks (e.g. handleGenerateEmail)
  // that need to check whether the user has since switched steps — a plain
  // closure over `editingStep` only ever sees the value from when the async
  // function was invoked, not what it changed to while the request was in flight.
  const editingStepRef = useRef(editingStep);
  useEffect(() => {
    editingStepRef.current = editingStep;
  }, [editingStep]);
  const [showContactModal, setShowContactModal] = useState(false);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  // The Audience step's own filters over who is already in.
  const [audienceSearch, setAudienceSearch] = useState('');
  const [audienceOnlyTag, setAudienceOnlyTag] = useState<string | null>(null);
  // Lists added this session, so their tile can say so.
  const [addedLists, setAddedLists] = useState<Set<string>>(new Set());
  // New campaigns open on the writing, not the settings.
  const [wizardStep, setWizardStep] = useState(1);
  const nameRef = useRef<HTMLInputElement>(null);
  const focusName = () => { nameRef.current?.focus(); nameRef.current?.select(); };

  const [senderPoolIds, setSenderPoolIds] = useState<string[]>([]);
  const tabsId = useId();
  // The last save's enrolment: who is actually in the campaign, which the
  // launch moment counts (lights can turn some of the picked people away).
  const lastEnrolRef = useRef<EnrolResult | null>(null);
  // Set once a launch succeeds: what the launch moment shows. Captured at
  // that instant, because the campaign refetches as no longer a draft.
  const [launched, setLaunched] = useState<null | {
    campaignId: string;
    mode: 'now' | 'scheduled';
    name: string;
    recipients: { id: string; name: string; email: string }[];
    total: number;
    emailsPerPerson: number;
    firstSendLabel: string;
    fromLabel: string;
  }>(null);
  const [testEmailTo, setTestEmailTo] = useState('');
  const [testSmtpId, setTestSmtpId] = useState('');
  const [sendingTest, setSendingTest] = useState(false);

  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [activeField, setActiveField] = useState<'subject' | 'body'>('body');
  const [showAiModal, setShowAiModal] = useState(false);
  /** The email editor's two faces: writing it, or reading it as a recipient. */
  const [editorView, setEditorView] = useState<'write' | 'preview'>('write');
  const [aiGoal, setAiGoal] = useState('');
  const [aiTone, setAiTone] = useState('professional');
  const [aiProduct, setAiProduct] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);

  const { data: existingCampaign, isLoading: loadingCampaign } = useQuery({
    queryKey: ['campaigns', id],
    queryFn: () => campaignsApi.get(id!),
    enabled: isEdit,
  });
  // Launched and not finished: edits save onto the running campaign.
  const isLive = isEdit && !!existingCampaign && isLiveStatus(existingCampaign.status);
  const stepLabel = (i: number) => (i === 3 && isLive ? 'Review' : WIZARD_STEPS[i].label);

  /* ═══════════════════════════════════════════════════════════════════
     Not losing the work.

     This page had a "Save draft" button and nothing else - no autosave, no
     warning on the way out, no local copy. Twenty minutes of sequence
     writing went silently when a tab closed or the laptop slept.

     Everything that survives a reload is here: the sequence, the settings,
     the audience and the sending mailboxes. Deliberately NOT here are the
     interface's own bits of state - which modal is open, which step is
     being edited, what is typed in the AI prompt box. Restoring those puts
     somebody back inside a half-open dialog they have no memory of.

     The router is a plain BrowserRouter, so useBlocker does not exist and
     an in-app route change cannot be intercepted. That is precisely why
     the local draft matters more than the prompt: leave the page and come
     back, and the work is offered again. beforeunload covers the exits it
     can - closing the tab, reloading, following a link out.
     ═══════════════════════════════════════════════════════════════════ */
  const draftData = useMemo(() => ({
    campaignForm, steps, selectedContactIds, senderPoolIds, wizardStep,
  }), [campaignForm, steps, selectedContactIds, senderPoolIds, wizardStep]);

  const draft = useDraftRecovery({
    form: 'campaign',
    recordId: id ?? null,
    // Bump when the shape above changes incompatibly, so a draft written by
    // an older build is never poured into a form that cannot hold it.
    version: 1,
    data: draftData,
    // Only once the existing campaign has loaded; saving before that would
    // write the empty initial form over a real draft.
    enabled: !isEdit || !!existingCampaign,
    isEmpty: (d) => !d.campaignForm.name?.trim()
      && d.steps.length === 0
      && d.selectedContactIds.length === 0,
    serverUpdatedAt: (existingCampaign as any)?.updated_at ?? null,
  });

  /*
   * Dirty means there is something a reload would cost. A pristine new
   * campaign is not worth warning about, and neither is one that has just
   * been saved - `clear()` drops the draft, so savedAt goes with it.
   */
  const isDirty = !launched
    && (!!campaignForm.name?.trim() || steps.length > 0 || selectedContactIds.length > 0);
  useUnsavedChangesWarning(isDirty);

  /*
   * Filling the form from the server happens again whenever the campaign is
   * refetched (coming back to the tab is enough, and a sending campaign's
   * numbers always differ), so it only happens while the form still says what
   * the server last put there. Once somebody has changed it, it is theirs.
   */
  const filled = useRef<{ id?: string; form: string | null; people: string | null; pool: string | null }>({ form: null, people: null, pool: null });
  if (filled.current.id !== id) filled.current = { id, form: null, people: null, pool: null };
  const mayFill = (part: 'form' | 'people' | 'pool', now: unknown) => filled.current[part] === null || filled.current[part] === JSON.stringify(now);
  const keepMine = () => { filled.current = { id, form: 'restored', people: 'restored', pool: 'restored' }; };

  const restoreDraft = () => {
    const taken = draft.accept();
    if (!taken) return;
    keepMine();
    // The open step's editor holds the text from before; reopen it from the draft.
    setEditingStep(null);
    setCampaignForm(taken.campaignForm);
    setSteps(taken.steps);
    setSelectedContactIds(taken.selectedContactIds);
    setSenderPoolIds(taken.senderPoolIds);
    setWizardStep(taken.wizardStep);
    toast.success('Draft restored');
  };

  // A launched campaign opens here too, in live mode: everything saves
  // straight onto the running campaign (services/live-sequence moves the
  // people part-way through so nobody gets a step twice). Only a finished
  // one has nothing left to change, so that one goes back to its page.
  useEffect(() => {
    if (isEdit && existingCampaign && isFinishedStatus(existingCampaign.status) && !launched) {
      toast.error('This campaign has finished, so there is nothing left to change. Duplicate it to run a new version.');
      navigate(`/campaigns/${id}`, { replace: true });
    }
  }, [isEdit, existingCampaign, id, navigate, launched]);

  const { data: existingSenderPool } = useQuery({
    queryKey: ['sender-pool', id],
    queryFn: () => campaignsApi.getSenderPool(id!),
    enabled: isEdit,
  });

  const { data: smtpAccounts } = useQuery({
    queryKey: ['smtp-accounts'],
    queryFn: smtpApi.list,
  });


  // Contact pool for the audience list. Fetched ONCE with a stable key, then
  // filtered client-side against selectedContactIds — so adding/removing a
  // recipient is a pure state change with zero refetch (no flicker where the
  // whole list vanished and popped back while a keyed query reloaded).
  //
  // The server returns at most 100 contacts a request, so asking for 1,000
  // got the newest 100 and the faces, companies and blank-field warnings
  // silently ignored everyone else. Page until every selected person is
  // found (or the book runs out), five pages at a time.
  // Keyed on the size in hundreds, so adding one person is still a pure
  // state change and only a jump in audience size fetches again.
  const poolBucket = Math.ceil(selectedContactIds.length / 100);
  const { data: contactPool } = useQuery({
    queryKey: ['contacts', 'audience-pool', poolBucket],
    queryFn: async () => {
      const want = new Set(selectedContactIds);
      const rows: any[] = [];
      let found = 0;
      for (let page = 1; page <= 200; page += 5) {
        const batch = await Promise.all([0, 1, 2, 3, 4].map((i) => contactsApi.list({ page: page + i, limit: 100 })));
        let done = false;
        for (const r of batch) {
          const got: any[] = r?.data || [];
          for (const c of got) { rows.push(c); if (want.has(c.id)) found += 1; }
          if (got.length < 100) done = true;
        }
        if (done || found >= want.size) break;
      }
      return rows;
    },
    staleTime: 60_000,
    placeholderData: (prev) => prev,
    enabled: selectedContactIds.length > 0,
  });
  const selectedContactsPreview = useMemo(() => {
    if (!contactPool || selectedContactIds.length === 0) return [];
    const selected = new Set(selectedContactIds);
    return contactPool.filter((c: any) => selected.has(c.id));
  }, [contactPool, selectedContactIds]);

  // What the whole-sequence preview renders: the builder as it stands, so a
  // subject changed a moment ago is the one shown, saved or not.
  const previewDraft = useMemo(() => ({
    steps: steps.map((s, i) => ({
      id: s.id ?? null,
      step_type: String(s.step_type),
      // Saved in this order (saveCampaign numbers them by position).
      step_order: i,
      subject: s.subject ?? null,
      subject_b: s.subject_b ?? null,
      body_html: s.body_html ?? null,
      body_html_b: s.body_html_b ?? null,
      thread_mode: (s as any).thread_mode ?? null,
    })),
    sender_pool_ids: senderPoolIds,
    smtp_account_id: campaignForm.smtp_account_id ?? null,
    audience_contact_ids: selectedContactIds,
    include_unsubscribe: campaignForm.include_unsubscribe === true,
  }), [steps, senderPoolIds, campaignForm.smtp_account_id, campaignForm.include_unsubscribe, selectedContactIds]);

  // Who the preview says it is from: the chosen mailbox, else the first in
  // the rotation - never "Your Name", which no recipient will ever see.
  const previewSender = useMemo(() => {
    const byId = (id?: string | null) => (id ? smtpAccounts?.find((a: any) => a.id === id) : undefined);
    return (byId(campaignForm.smtp_account_id) || byId(senderPoolIds[0]) || null) as any;
  }, [smtpAccounts, campaignForm.smtp_account_id, senderPoolIds]);

  // Who signs each email. {{signature}} is filled from the mailbox an email
  // leaves from, so a rotating campaign has as many signatures as mailboxes:
  // the pool when there is one, else every mailbox that can send (the same
  // set the sender picks from). A mailbox with no signature of its own falls
  // back to the default in Settings.
  const { data: accountSettings } = useQuery({ queryKey: ['settings'], queryFn: settingsApi.get, staleTime: 60_000 });
  const defaultSignatureHtml = useMemo(() => signatureTextToHtml(accountSettings?.default_signature), [accountSettings?.default_signature]);
  const signers = useMemo<Signer[]>(() => {
    const canSend = ((smtpAccounts || []) as any[]).filter((a) => a.is_active !== false && a.is_verified !== false && !a.is_seed);
    const set = senderPoolIds.length > 0 ? canSend.filter((a) => senderPoolIds.includes(a.id)) : canSend;
    const first = previewSender?.id;
    return [...set]
      .sort((a, b) => (a.id === first ? -1 : b.id === first ? 1 : 0))
      .map((a) => ({
        id: a.id,
        name: a.from_name || a.label || a.email_address,
        email: a.email_address,
        signature: pickSignature(a.signature_html, defaultSignatureHtml),
        source: signatureHasContent(a.signature_html) ? 'own' : signatureHasContent(defaultSignatureHtml) ? 'default' : 'none',
        use: campaignSignatureUse(a),
      }));
  }, [smtpAccounts, senderPoolIds, previewSender?.id, defaultSignatureHtml]);

  const { data: allLists } = useQuery({
    // Keyed by kind: ['lists'] alone was shared with the import page, which
    // fetches every kind, so this picker could briefly show contact lists.
    queryKey: ['lists', 'lead'],
    // Lead lists only: a campaign audience is cold outreach by definition,
    // and the database refuses a contact list here anyway (migration 058).
    queryFn: () => listsApi.list('lead'),
  });

  const { data: savedSchedules = [] } = useQuery({
    queryKey: ['sending-schedules'],
    queryFn: sendingSchedulesApi.list,
  });

  const { data: sequenceTemplates = [] } = useQuery({
    queryKey: ['templates', 'sequences'],
    queryFn: templateApi.listSequences,
  });

  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  // Relay drafts the sequence. Opened from the builder, or arriving with
  // ?write=1 from the dashboard's "Build a sequence" step.
  const [showWriter, setShowWriter] = useState(() => new URLSearchParams(window.location.search).get('write') === '1');
  // Arriving with ?list= (from an import or the guided start), the writer
  // opens already pointed at that list rather than asking again.
  const [writerListId, setWriterListId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('list'));

  const expandDayCode = (code: string): string => {
    const map: Record<string, string> = {
      mon: 'monday', tue: 'tuesday', wed: 'wednesday', thu: 'thursday',
      fri: 'friday', sat: 'saturday', sun: 'sunday',
    };
    return map[code] || code;
  };

  const applySchedule = (s: SendingSchedule) => {
    setCampaignForm((prev: any) => ({
      ...prev,
      timezone: s.timezone,
      send_window_start: s.send_window_start,
      send_window_end: s.send_window_end,
      send_days: (s.send_days || []).map(expandDayCode),
    }));
    toast.success(`Applied schedule "${s.name}"`);
  };

  useEffect(() => {
    if (!isEdit && savedSchedules.length > 0) {
      const def = savedSchedules.find((s) => s.is_default);
      if (def) {
        setCampaignForm((prev: any) => {
          const isDefaultSendDays =
            JSON.stringify(prev.send_days) === JSON.stringify(['monday', 'tuesday', 'wednesday', 'thursday', 'friday']);
          return {
            ...prev,
            timezone: prev.timezone === BROWSER_TZ ? def.timezone : prev.timezone,
            send_window_start: prev.send_window_start === '09:00' ? def.send_window_start : prev.send_window_start,
            send_window_end:   prev.send_window_end   === '17:00' ? def.send_window_end   : prev.send_window_end,
            send_days: isDefaultSendDays ? (def.send_days || []).map(expandDayCode) : prev.send_days,
          };
        });
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedSchedules.length, isEdit]);

  const loadTemplate = (templateId: string) => {
    const t = sequenceTemplates.find((x) => x.id === templateId);
    if (!t || !t.steps || !Array.isArray(t.steps)) {
      toast.error('Template has no steps');
      return;
    }
    const newSteps: FlowStep[] = (t.steps as any[]).map((s: any, i: number) => ({
      step_type: s.step_type || 'email',
      step_order: i,
      delay_days: s.delay_days || 0,
      delay_hours: s.delay_hours || 0,
      delay_minutes: s.delay_minutes || 0,
      subject: s.subject || '',
      body_html: s.body_html || '',
      body_text: s.body_text || '',
      // A template saved from a campaign with an invite step carries its
      // note; dropping it here loaded the step with an empty one.
      ...(s.linkedin_note ? { linkedin_note: s.linkedin_note } : {}),
      ...(s.linkedin_wait_days ? { linkedin_wait_days: s.linkedin_wait_days } : {}),
    }));
    // An email left open would keep showing its old text and write it over the template's.
    setEditingStep(null);
    setSteps(newSteps);
    setShowTemplatePicker(false);
    toast.success(`Loaded "${t.name}" — ${newSteps.length} step${newSteps.length === 1 ? '' : 's'}`);
  };

  const [addingListId, setAddingListId] = useState<string | null>(null);
  const addListContacts = async (listId: string) => {
    setAddingListId(listId);
    try {
      const contactIds = await listsApi.getContacts(listId);
      if (contactIds.length === 0) {
        toast.error('This list has no contacts');
        setAddingListId(null);
        return;
      }
      // Counted against the current selection, so the toast says what
      // actually changed - not the list's size when half were already in.
      const already = new Set(selectedContactIds);
      const fresh = contactIds.filter((cid: string) => !already.has(cid)).length;
      setSelectedContactIds((prev) => {
        const set = new Set(prev);
        for (const cid of contactIds) set.add(cid);
        return Array.from(set);
      });
      const listName = (allLists || []).find((l: any) => l.id === listId)?.name || 'list';
      setAddedLists((prev) => new Set(prev).add(listId));
      toast.success(fresh === 0
        ? `Everyone on "${listName}" is already in`
        : `Added ${plural(fresh, 'contact')} from "${listName}"${fresh < contactIds.length ? ` (${contactIds.length - fresh} already in)` : ''}`);
    } catch {
      toast.error("Couldn't load that list. Try again.");
    }
    setAddingListId(null);
  };

  /** A written sequence, as builder steps: each email after the first waits its delay. */
  const applyWritten = (seq: WrittenSequence, listId: string | null) => {
    const flow: FlowStep[] = [];
    seq.steps.forEach((st, i) => {
      if (i > 0 && st.delay_days > 0) {
        flow.push({ step_type: StepType.Delay, step_order: flow.length, delay_days: st.delay_days, delay_hours: 0, _clientKey: `relay-delay-${i}-${Date.now()}` });
      }
      flow.push({ step_type: StepType.Email, step_order: flow.length, subject: st.subject, body_html: st.body_html, body_text: st.body_text, _clientKey: `relay-email-${i}-${Date.now()}` });
    });
    setSteps(flow);
    setEditingStep(null);
    setCampaignForm((f) => ({ ...f, name: f.name || seq.name }));
    // Show what was written, not the settings form it was written from.
    setWizardStep(1);
    if (listId) {
      setWriterListId(listId);
      addListContacts(listId);
    }
  };

  const { data: campaignContacts } = useQuery({
    queryKey: ['campaign-contacts', id],
    queryFn: async () => {
      // The API caps `limit` at 100 server-side, so campaigns with more than
      // 100 enrolled contacts need every page fetched or the audience (and
      // every count derived from it) silently truncates to the first 100.
      const first = await campaignsApi.getContacts(id!, { limit: 100, page: 1 });
      const allContacts = [...first.data];
      for (let page = 2; page <= first.total_pages; page++) {
        const next = await campaignsApi.getContacts(id!, { limit: 100, page });
        allContacts.push(...next.data);
      }
      return { ...first, data: allContacts };
    },
    enabled: isEdit,
  });

  useEffect(() => {
    if (existingCampaign) {
      if (!mayFill('form', [campaignForm, steps])) return;
      const nextForm: CreateCampaignInput = {
        name: existingCampaign.name,
        smtp_account_id: existingCampaign.smtp_account_id || undefined,
        timezone: existingCampaign.timezone,
        send_window_start: existingCampaign.send_window_start || '09:00',
        send_window_end: existingCampaign.send_window_end || '17:00',
        send_days: existingCampaign.send_days,
        daily_limit: existingCampaign.daily_limit ?? 50,
        delay_between_emails_min:
          existingCampaign.delay_between_emails_min ??
          existingCampaign.delay_between_emails ??
          50,
        delay_between_emails_max:
          existingCampaign.delay_between_emails_max ??
          existingCampaign.delay_between_emails ??
          200,
        stop_on_reply: existingCampaign.stop_on_reply ?? true,
        ab_auto_promote: existingCampaign.ab_auto_promote ?? false,
        send_in_recipient_timezone: existingCampaign.send_in_recipient_timezone ?? false,
        track_opens: existingCampaign.track_opens ?? true,
        track_clicks: existingCampaign.track_clicks ?? true,
        include_unsubscribe: existingCampaign.include_unsubscribe ?? false,
        blackout_dates: existingCampaign.blackout_dates ?? [],
        // A campaign from before the lights keeps "no gate" until someone picks.
        send_lights: existingCampaign.send_lights ?? undefined,
      };
      const nextSteps: FlowStep[] = existingCampaign.steps ?
          existingCampaign.steps.map((s: CampaignStep) => ({
            id: s.id,
            step_type: s.step_type,
            step_order: s.step_order,
            subject: s.subject || '',
            subject_b: s.subject_b || '',
            body_html: s.body_html || '',
            body_html_b: s.body_html_b || '',
            body_text: s.body_text || '',
            // Without it an invite step opened for editing showed an empty
            // note box, as though the invite had none.
            linkedin_note: s.linkedin_note ?? undefined,
            // Kept on reload, or reopening a campaign would quietly switch a
            // message step's wait for the connection off.
            linkedin_wait_days: s.linkedin_wait_days ?? undefined,
            delay_days: s.delay_days,
            delay_hours: s.delay_hours,
            delay_minutes: s.delay_minutes,
            skip_if_replied: s.skip_if_replied,
            condition_field: s.condition_field || undefined,
            condition_operator: s.condition_operator || undefined,
            condition_value: s.condition_value || '',
            true_branch_step: s.true_branch_step ?? undefined,
            false_branch_step: s.false_branch_step ?? undefined,
            webhook_event: s.webhook_event || '',
            webhook_timeout_hours: s.webhook_timeout_hours ?? undefined,
            thread_mode: s.thread_mode ?? undefined,
          })) : steps;
      setCampaignForm(nextForm);
      setSteps(nextSteps);
      filled.current.form = JSON.stringify([nextForm, nextSteps]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingCampaign]);

  useEffect(() => {
    if (campaignContacts?.data) {
      if (!mayFill('people', selectedContactIds)) return;
      const next = campaignContacts.data.map((cc: any) => cc.contact_id);
      setSelectedContactIds(next);
      filled.current.people = JSON.stringify(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignContacts]);

  // "Use template" from the Templates page navigates here with the template
  // in router state — hydrate the sequence from it (new campaigns only).
  const location = useLocation();
  const appliedTemplate = useRef(false);
  useEffect(() => {
    if (isEdit || appliedTemplate.current) return;
    const st: any = location.state;
    if (!st?.templateEmail && !st?.templateSequence) return;
    appliedTemplate.current = true;

    if (st.templateEmail) {
      const emailStep: FlowStep = {
        step_type: StepType.Email,
        step_order: 0,
        subject: st.templateEmail.subject || '',
        body_html: st.templateEmail.body_html || '',
        _clientKey: 'tpl-email-0',
      };
      setSteps((prev) => prev.length > 0 ? prev : [emailStep]);
      setCampaignForm((f) => ({ ...f, name: f.name || st.templateEmail.name }));
      toast.success(`Template “${st.templateEmail.name}” loaded — pick your audience and go.`);
    } else if (st.templateSequence) {
      const tplSteps = [...(st.templateSequence.steps || [])].sort((a: any, b: any) => a.step_order - b.step_order);
      const flow: FlowStep[] = [];
      tplSteps.forEach((s: any, i: number) => {
        if (i > 0 && ((s.delay_days || 0) > 0 || (s.delay_hours || 0) > 0)) {
          flow.push({
            step_type: StepType.Delay,
            step_order: flow.length,
            delay_days: s.delay_days || 0,
            delay_hours: s.delay_hours || 0,
            _clientKey: `tpl-delay-${i}`,
          });
        }
        flow.push({
          step_type: StepType.Email,
          step_order: flow.length,
          subject: s.subject || '',
          body_html: s.body_html || '',
          _clientKey: `tpl-email-${i}`,
        });
      });
      setSteps((prev) => prev.length > 0 ? prev : flow);
      setCampaignForm((f) => ({ ...f, name: f.name || st.templateSequence.name }));
      toast.success(`Sequence “${st.templateSequence.name}” loaded (${tplSteps.length} email${tplSteps.length === 1 ? '' : 's'}) — pick your audience and go.`);
    }
    // Clear router state so refresh/back doesn't re-apply the template.
    window.history.replaceState({}, '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, location.state]);

  useEffect(() => {
    if (existingSenderPool && existingSenderPool.length > 0) {
      if (!mayFill('pool', senderPoolIds)) return;
      setSenderPoolIds(existingSenderPool);
      filled.current.pool = JSON.stringify(existingSenderPool);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingSenderPool]);

  /* ═══════════════════════════════════════════════════════════════════
     Sensible from the first second.

     A new campaign started with no mailbox chosen, no rotation, and a flat
     50 a day - three decisions everyone made the same way, by hand, every
     time. They are made here from what the account already knows: every
     healthy mailbox rotates, the healthiest one leads, and the daily limit
     is what those mailboxes can actually send between them.

     Only for a new campaign, only once, and only over values nobody has
     touched - a restored draft or a choice already made is never
     overwritten. The note under the section says what was picked.
     ═══════════════════════════════════════════════════════════════════ */
  const [smartDefaults, setSmartDefaults] = useState<{ mailboxes: number; limit: number | null } | null>(null);
  const smartApplied = useRef(false);
  useEffect(() => {
    if (isEdit || smartApplied.current || !smtpAccounts || draft.decision.restore) return;
    smartApplied.current = true;
    const healthy = (smtpAccounts as SmtpAccount[])
      .filter((a) => a.is_active && a.is_verified && (a.health_score ?? 100) >= 50)
      .sort((a, b) => (b.health_score ?? 0) - (a.health_score ?? 0));
    if (healthy.length === 0) return;
    // What each can send today, warm-up ramp included. Zero is uncapped,
    // which has no number to add up, so the limit is then left alone.
    const allowances = healthy.map((a) => warmupAllowance(a));
    const combined = allowances.every((l) => l > 0) ? allowances.reduce((sum, l) => sum + l, 0) : null;

    // Read from this render: the effect runs once, the first time the
    // mailboxes arrive, so these are the values as they stand right now.
    const pickLead = !campaignForm.smtp_account_id;
    const pickLimit = !!combined && campaignForm.daily_limit === 50;
    const pickPool = senderPoolIds.length === 0 && healthy.length > 1;
    if (!pickLead && !pickLimit && !pickPool) return;

    setCampaignForm((f) => ({
      ...f,
      ...(pickLead && !f.smtp_account_id ? { smtp_account_id: healthy[0].id } : {}),
      ...(pickLimit && f.daily_limit === 50 ? { daily_limit: combined! } : {}),
    }));
    if (pickPool) setSenderPoolIds((prev) => (prev.length > 0 ? prev : healthy.map((a) => a.id)));
    setSmartDefaults({ mailboxes: healthy.length, limit: pickLimit ? combined : null });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, smtpAccounts, draft.decision.restore]);

  /* Arriving from an import or a list with ?list=<id>: that list is the
     audience, and its name is a fine first name for the campaign. */
  const listParamApplied = useRef(false);
  useEffect(() => {
    if (isEdit || listParamApplied.current || !allLists) return;
    const listId = new URLSearchParams(window.location.search).get('list');
    if (!listId) return;
    listParamApplied.current = true;
    const list = (allLists as any[]).find((l) => l.id === listId);
    if (!list) return;
    setCampaignForm((f) => ({ ...f, name: f.name || list.name }));
    addListContacts(listId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, allLists]);

  const [launching, setLaunching] = useState(false);
  const [showLaunchConfirm, setShowLaunchConfirm] = useState(false);
  // How many of the audience the chosen lights would actually email, as the
  // launch dialog's picker counts it. Null until it has counted.
  const [launchWillSend, setLaunchWillSend] = useState<number | null>(null);
  // Set when a save left the campaign with nobody in it: the launch stops
  // and says why, instead of asking the server to launch an empty campaign.
  const [emptyAudience, setEmptyAudience] = useState<
    { advice: EmptyAudienceAdvice; result: EnrolResult } | null
  >(null);
  // Set when the server refuses the launch, carrying its reasons with it.
  const [launchRefusal, setLaunchRefusal] = useState<
    (Refusal & { campaignId: string; scheduledIso: string | null }) | null
  >(null);
  // Set when a launch is paused to show merge-tag gaps; carries the saved
  // campaign so confirming doesn't repeat the save.
  const [pendingAudit, setPendingAudit] = useState<
    { audit: PersonalizationAudit; campaignId: string; scheduledIso: string | null } | null
  >(null);
  // Explicit start choice so a campaign never fires the instant you launch
  // unless you deliberately choose "Send now".
  const [sendMode, setSendMode] = useState<'now' | 'schedule'>('now');
  const [scheduleAt, setScheduleAt] = useState('');

  /*
   * What this page has already put on the server. A launch can save and then
   * stop (nobody passed the lights, a question about the copy, a refusal),
   * and the page stays open: without this the next press created a second
   * campaign, or added the same new steps again.
   */
  const nothingWritten = () => ({ forId: id, campaignId: null as string | null, added: new Set<string>(), deleted: new Set<string>(), enrolled: new Set<string>() });
  const written = useRef(nothingWritten());
  if (written.current.forId !== id) written.current = nothingWritten();

  /*
   * An empty list means "send from any mailbox", so it is only saved once we
   * know the list is empty. Before the saved mailboxes have loaded (or when
   * they could not be), the server's own list is left as it is.
   */
  const savePool = async (campaignId: string) => {
    if (isEdit && existingSenderPool === undefined && senderPoolIds.length === 0) return;
    await campaignsApi.setSenderPool(campaignId, senderPoolIds);
  };

  /** Save everything on the page: the campaign, its steps, its mailboxes and its people. Throws. */
  const persistCampaign = async (payload: CreateCampaignInput): Promise<{ campaignId: string; enrol: EnrolResult | null }> => {
    const w = written.current;
    const known = isEdit ? id! : w.campaignId;
    const campaign = known ? await campaignsApi.update(known, payload) : await campaignsApi.create(payload);
    const campaignId = known ?? campaign.id;
    if (!isEdit) w.campaignId = campaignId;

    const currentStepIds = new Set(steps.map(s => s.id).filter(Boolean) as string[]);
    const onServer = new Set([...(isEdit ? ((existingCampaign?.steps || []) as CampaignStep[]).map((s) => s.id) : []), ...w.added]);
    for (const stepId of onServer) {
      if (currentStepIds.has(stepId) || w.deleted.has(stepId)) continue;
      await campaignsApi.deleteStep(campaignId, stepId);
      w.deleted.add(stepId);
    }

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const stepData = { ...step, step_order: i };
      if (step.id && (isEdit || w.added.has(step.id))) {
        await campaignsApi.updateStep(campaignId, step.id, stepData);
      } else {
        const made = await campaignsApi.addStep(campaignId, stepData);
        w.added.add(made.id);
        setSteps((prev) => prev.map((s) => (s === step ? { ...s, id: made.id } : s)));
      }
    }

    await savePool(campaignId);

    const enrolledBefore = new Set<string>([...(isEdit ? (campaignContacts?.data || []).map((cc: any) => cc.contact_id) : []), ...w.enrolled]);
    const picked = new Set(selectedContactIds);
    const removedContactIds = [...enrolledBefore].filter((cid) => !picked.has(cid));
    if (removedContactIds.length > 0) {
      await campaignsApi.removeContacts(campaignId, removedContactIds);
    }

    // Kept, not thrown away: it is the only account of who was turned
    // away at the door, and a launch needs to know if that was everyone.
    let enrol: EnrolResult | null = null;
    if (selectedContactIds.length > 0) {
      enrol = await campaignsApi.addContacts(campaignId, selectedContactIds);
    }
    w.enrolled = picked;
    lastEnrolRef.current = enrol;

    // Reopening the editor must read what was just saved, not the copy from
    // before it, or the next save would put the old mailboxes and people back.
    queryClient.invalidateQueries({ queryKey: ['sender-pool', campaignId] });
    queryClient.invalidateQueries({ queryKey: ['campaign-contacts', campaignId] });
    return { campaignId, enrol };
  };

  const saveCampaign = async (
    overrides: Partial<CreateCampaignInput> = {},
  ): Promise<{ campaignId: string; enrol: EnrolResult | null } | null> => {
    try {
      return await persistCampaign({ ...campaignForm, ...overrides });
    } catch (err: any) {
      toast.error(err.response?.data?.error || 'Failed to save');
      return null;
    }
  };

  const createCampaignMutation = useMutation({
    mutationFn: persistCampaign,
    onSuccess: ({ campaignId }) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      // Saved on the server, so the local copy is no longer a safety net -
      // it is a stale duplicate waiting to be offered back over the real
      // thing. Cleared before navigating, not after.
      draft.clear();
      toast.success(isEdit ? 'Campaign updated' : 'Campaign created');
      navigate(`/campaigns/${campaignId}`);
    },
    // Part of it may be saved. The page stays as it is, with what was written
    // remembered, so pressing Save again finishes the job on the same campaign.
    onError: (err: any) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      toast.error(err.response?.data?.error || (written.current.campaignId || isEdit
        ? 'Some of the campaign was not saved. Press save again to finish.'
        : 'Failed to save'));
    },
  });

  /**
   * Actually launch, once the campaign is saved and any personalization gaps
   * have been seen. Split out from handleSaveAndLaunch so "Launch anyway"
   * doesn't have to re-run the save it already did.
   */
  const finishLaunch = async (campaignId: string, scheduledIso: string | null, acknowledge = false) => {
    setLaunching(true);
    try {
      await campaignsApi.launch(campaignId, acknowledge);
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['setup-state'] });
      // Launched: the local copy is a duplicate of what is on the server now,
      // and must not be offered back as unsaved work next time.
      draft.clear();
      const people: any[] = selectedContactsPreview || [];
      const sender = previewSender as any;
      const mailboxes = senderPoolIds.length || (campaignForm.smtp_account_id ? 1 : 0);
      setLaunched({
        campaignId,
        mode: scheduledIso ? 'scheduled' : 'now',
        name: campaignForm.name || 'Untitled campaign',
        recipients: people.slice(0, 12).map((c) => ({
          id: c.id,
          name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email,
          email: c.email,
        })),
        total: lastEnrolRef.current?.total ?? selectedContactIds.length,
        emailsPerPerson: steps.filter((st) => st.step_type === 'email').length,
        firstSendLabel: firstSendLabel(campaignForm, scheduleAt && scheduledIso ? scheduleAt : null),
        fromLabel: mailboxes > 1 ? `${mailboxes} mailboxes` : sender?.email_address || 'your mailbox',
      });
    } catch (err: any) {
      /*
       * The server refuses a launch it thinks is unsafe, and attaches the
       * reasons. 422 is final; 409 is a question. Anything else is an
       * ordinary failure.
       *
       * The builder shows a readiness summary on its last step already, but
       * a summary is not consent — someone can scroll past it, and did.
       */
      const status = err?.response?.status;
      const readiness = err?.response?.data?.readiness;
      if (readiness && (status === 422 || status === 409)) {
        setLaunchRefusal({
          report: readiness,
          kind: status === 422 ? 'blocked' : 'risky',
          campaignId,
          scheduledIso,
        });
        setLaunching(false);
        return;
      }
      toast.error(err.response?.data?.error || 'Failed to launch');
    }
    setLaunching(false);
    setShowLaunchConfirm(false);
    setPendingAudit(null);
  };

  const handleSaveAndLaunch = async (extra: Partial<CreateCampaignInput> = {}) => {
    if (!campaignForm.name) {
      toast.error('Give the campaign a name first');
      focusName();
      return;
    }
    // Guard against an accidental blast: scheduling requires a *future* time.
    let scheduledIso: string | null = null;
    if (sendMode === 'schedule') {
      if (!scheduleAt) { toast.error('Pick a date and time to schedule the start.'); return; }
      // scheduleAt is entered in the campaign's timezone (per the field label),
      // not the browser's — parse it against campaignForm.timezone so the
      // launch fires at the intended wall-clock time regardless of where the
      // user is sitting.
      const when = parseDatetimeLocalInTimezone(scheduleAt, campaignForm.timezone || 'UTC');
      if (isNaN(when.getTime()) || when.getTime() <= Date.now()) {
        toast.error('Scheduled start must be in the future.');
        return;
      }
      scheduledIso = when.toISOString();
    }
    // Passed as an explicit override (rather than mutating campaignForm
    // directly) so a failed/cancelled schedule attempt never leaks a stale
    // scheduled_at into a later, unrelated save (e.g. "Save draft").
    setLaunching(true);
    const saved = await saveCampaign({ ...extra, scheduled_at: scheduledIso });
    if (!saved) { setLaunching(false); return; }
    const { campaignId } = saved;

    /*
     * Everybody picked, nobody enrolled. This used to carry on and launch,
     * and the server refused an empty campaign with "must have at least one
     * contact" - read, reasonably, as "you selected nobody", by someone who
     * had selected thousands that the campaign's email lights then turned
     * away. Say what actually happened, and offer the fix.
     */
    if (saved.enrol) {
      const lights = (extra.send_lights ?? campaignForm.send_lights) as SendLight[] | undefined;
      const advice = emptyAudienceAdvice(saved.enrol, lights ?? null);
      if (advice) {
        queryClient.invalidateQueries({ queryKey: ['campaigns'] });
        setShowLaunchConfirm(false);
        setEmptyAudience({ advice, result: saved.enrol });
        setLaunching(false);
        return;
      }
    }

    // Last honest look at the copy before it goes out: which merge tags does
    // this sequence use, and how many of these contacts can actually answer
    // them. Silence here is the old behaviour — you found out when someone
    // replied to "Hi ,". A failed audit must never block a launch, though;
    // it is advice, not a gate.
    try {
      const audit = await campaignsApi.personalization(campaignId);
      if (shouldPauseLaunch(audit, campaignForm.send_in_recipient_timezone === true)) {
        setPendingAudit({ audit, campaignId, scheduledIso });
        setLaunching(false);
        return;
      }
    } catch {
      // Couldn't check — carry on and launch.
    }

    await finishLaunch(campaignId, scheduledIso);
  };

  const updateStep = (index: number, updates: Partial<CreateStepInput>) => {
    setSteps(steps.map((s, i) => (i === index ? { ...s, ...updates } : s)));
  };

  const handleGenerateEmail = async () => {
    if (!aiGoal || editingStep === null) return;
    const targetStep = editingStep;
    setAiGenerating(true);
    try {
      const { data } = await apiClient.post('/sara/generate-email', {
        goal: aiGoal, tone: aiTone, product: aiProduct,
      });
      // Always persist the result to the step it was generated for, even if
      // the user has since switched to editing a different step.
      updateStep(targetStep, { subject: data.subject, body_html: data.body_html });
      if (editingStepRef.current === targetStep) {
        // Only push into the live WYSIWYG editor (it won't reload from state)
        // and close the modal if the user is still looking at this step —
        // otherwise the global event would overwrite whatever step they've
        // since opened with content meant for a different one.
        window.dispatchEvent(new CustomEvent('ai-reply-insert', { detail: { html: data.body_html } }));
        setShowAiModal(false);
        setAiGoal('');
        toast.success('Email generated');
      } else {
        toast.success(`Email generated for step ${targetStep + 1}`);
      }
    } catch {
      toast.error('Generation failed');
    } finally {
      setAiGenerating(false);
    }
  };

  const toggleContact = (contactId: string) => {
    setSelectedContactIds((prev) =>
      prev.includes(contactId) ? prev.filter((cid) => cid !== contactId) : [...prev, contactId]
    );
  };

  // Unsaved audience changes vs. what's currently enrolled — shown so editors can
  // see at a glance what a save will actually add/remove before it happens.
  const audienceDiff = useMemo(() => {
    if (!isEdit || !campaignContacts?.data) return null;
    const originalIds = new Set(campaignContacts.data.map((cc: any) => cc.contact_id));
    const selectedIds = new Set(selectedContactIds);
    const added = selectedContactIds.filter((cid) => !originalIds.has(cid)).length;
    const removed = [...originalIds].filter((cid) => !selectedIds.has(cid)).length;
    return added > 0 || removed > 0 ? { added, removed } : null;
  }, [isEdit, campaignContacts, selectedContactIds]);

  /* ── Live campaigns: review in people, then one save ─────────────
     * A running campaign is never saved blind. Save changes first asks the
     * server what the edit would do (services/live-edit, a dry run of the
     * same planner the save uses) and shows it line by line; the save then
     * writes steps and settings together and records the change, which the
     * campaign page can undo for 10 minutes. */
  const [liveReview, setLiveReview] = useState<{ open: boolean; loading: boolean; preview: LiveEditPreview | null }>(
    { open: false, loading: false, preview: null });
  const [includeFinished, setIncludeFinished] = useState(false);
  const [liveSaving, setLiveSaving] = useState(false);
  const liveSteps = () => steps.map((st, i) => ({ ...st, step_order: i }));
  const liveSettings = () => {
    // The start time belongs to the launch, not to an edit.
    const { scheduled_at: _start, ...rest } = campaignForm as CreateCampaignInput & { scheduled_at?: string };
    return rest as Record<string, unknown>;
  };
  const liveExtraLines = useMemo<LiveEditLine[]>(() => {
    if (!isLive) return [];
    const out: LiveEditLine[] = [];
    const before = new Set(existingSenderPool || []);
    const poolChanged = before.size !== senderPoolIds.length || senderPoolIds.some((m) => !before.has(m));
    if (existingSenderPool && poolChanged) {
      out.push({ kind: 'settings', people: 0, text: `Sending from ${senderPoolIds.length} mailbox${senderPoolIds.length === 1 ? '' : 'es'} from the next email on.` });
    }
    if (audienceDiff?.added) out.push({ kind: 'added', people: audienceDiff.added, text: `${audienceDiff.added.toLocaleString()} ${audienceDiff.added === 1 ? 'person' : 'people'} added: they start at the first step.` });
    if (audienceDiff?.removed) out.push({ kind: 'removed', people: audienceDiff.removed, text: `${audienceDiff.removed.toLocaleString()} ${audienceDiff.removed === 1 ? 'person' : 'people'} removed: they get nothing more from this campaign.` });
    return out;
  }, [isLive, existingSenderPool, senderPoolIds, audienceDiff]);

  const openLiveReview = async () => {
    setIncludeFinished(false);
    setLiveReview({ open: true, loading: true, preview: null });
    try {
      const preview = await campaignsApi.previewSequence(id!, liveSteps(), liveSettings());
      setLiveReview({ open: true, loading: false, preview });
    } catch (err: any) {
      setLiveReview({ open: false, loading: false, preview: null });
      toast.error(err.response?.data?.error || 'Could not work out what this change does');
    }
  };

  const saveLive = async () => {
    setLiveSaving(true);
    let part = 'the steps and settings';
    try {
      await campaignsApi.saveSequence(id!, liveSteps(), { settings: liveSettings(), include_finished: includeFinished });
      part = 'the mailboxes';
      await savePool(id!);
      part = 'the people';
      if (campaignContacts?.data) {
        const originalContactIds = campaignContacts.data.map((cc: any) => cc.contact_id);
        const removedContactIds = originalContactIds.filter((cid: string) => !selectedContactIds.includes(cid));
        if (removedContactIds.length > 0) await campaignsApi.removeContacts(id!, removedContactIds);
        const originalSet = new Set(originalContactIds);
        const addedContactIds = selectedContactIds.filter((cid) => !originalSet.has(cid));
        if (addedContactIds.length > 0) await campaignsApi.addContacts(id!, addedContactIds);
      }
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['sender-pool', id] });
      queryClient.invalidateQueries({ queryKey: ['campaign-changes', id] });
      queryClient.invalidateQueries({ queryKey: ['step-counts', id] });
      queryClient.invalidateQueries({ queryKey: ['campaign-contacts'] });
      draft.clear();
      setLiveReview({ open: false, loading: false, preview: null });
      toast.success('Changes are live. You can undo them for 10 minutes from the campaign page.');
      navigate(`/campaigns/${id}`);
    } catch (err: any) {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      // The steps went in: take them back from the server with their new ids,
      // or saving again would add them a second time.
      if (part !== 'the steps and settings') filled.current.form = null;
      const why = err.response?.data?.error || 'please try again';
      toast.error(part === 'the steps and settings' ? `Could not save the changes: ${why}` : `Steps and settings saved, but ${part} were not: ${why}`);
    } finally {
      setLiveSaving(false);
    }
  };

  const { data: stepCountRows } = useQuery({
    queryKey: ['step-counts', id],
    queryFn: () => campaignsApi.stepCounts(id!),
    enabled: isLive,
    staleTime: 60_000,
  });
  const stepCounts = useMemo(
    () => (stepCountRows ? Object.fromEntries(stepCountRows.map((c) => [c.step_id, c])) : undefined),
    [stepCountRows],
  );

  const handleSave = () => {
    if (isLive) {
      if (!campaignForm.name) { toast.error('Give the campaign a name first'); focusName(); return; }
      void openLiveReview();
      return;
    }
    if (!campaignForm.name) {
      toast.error('Give the campaign a name first');
      focusName();
      return;
    }
    createCampaignMutation.mutate(campaignForm);
  };

  const insertPersonalization = (tag: string) => {
    if (editingStep === null) return;
    const step = steps[editingStep];
    if (!step || step.step_type !== 'email') return;

    if (activeField === 'subject') {
      const input = subjectRef.current;
      if (input) {
        const start = input.selectionStart || 0;
        const end = input.selectionEnd || 0;
        const current = step.subject || '';
        const newValue = current.slice(0, start) + tag + current.slice(end);
        updateStep(editingStep, { subject: newValue });
        setTimeout(() => {
          input.selectionStart = input.selectionEnd = start + tag.length;
          input.focus();
        }, 0);
      }
    } else {
      // Body is a WYSIWYG editor — insert the token at the cursor via event
      window.dispatchEvent(new CustomEvent('rte-insert-text', { detail: { text: tag } }));
    }
  };

  // Each step opens at its top. The scroll position used to carry over, so
  // Review opened at the bottom of the page, past what it is for.
  const stepScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { stepScrollRef.current?.scrollTo({ top: 0 }); }, [wizardStep]);

  if (isEdit && loadingCampaign) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (isEdit && existingCampaign && isFinishedStatus(existingCampaign.status) && !launched) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }


  // ── Validation ──
  const emailSteps = steps.filter((s) => s.step_type === 'email');
  // What a test of the step being edited is sent with: a blank follow-up
  // subject goes out as a reply to the first email, so test it that way.
  const testSubject = editingStep !== null && steps[editingStep]
    ? (steps[editingStep] !== emailSteps[0] && effectiveThreadMode(steps[editingStep], emailSteps[0]?.subject) === 'reply'
      ? (emailSteps[0]?.subject ? `Re: ${emailSteps[0].subject}` : '')
      : (steps[editingStep].subject || ''))
    : '';
  const editingEmail = editingStep !== null && steps[editingStep]?.step_type === 'email';
  // What the inbox shows for the open email: its own subject, or - for a
  // follow-up sent as a reply - "Re:" and the subject its thread carries.
  const editingSubject = (() => {
    if (!editingEmail || editingStep === null) return '';
    const step = steps[editingStep];
    const first = emailSteps[0];
    if (step === first || effectiveThreadMode(step, first?.subject) === 'new') return step.subject || '';
    const at = emailSteps.indexOf(step);
    const carried = emailSteps.slice(0, at).reverse()
      .find((e, k, arr) => k === arr.length - 1 || effectiveThreadMode(e, first?.subject) === 'new');
    const base = baseSubject(carried?.subject);
    return base ? `Re: ${base}` : '';
  })();
  // Whether the open email goes as a new email or a reply in the thread:
  // a mailbox set to sign only one of those signs it the same way here.
  const editingKind: 'new' | 'reply' = (() => {
    if (!editingEmail || editingStep === null) return 'new';
    const step = steps[editingStep];
    const first = emailSteps[0];
    return step === first ? 'new' : effectiveThreadMode(step, first?.subject);
  })();
  const conditionSteps = steps.filter((s) => s.step_type === 'condition');
  const webhookWaitSteps = steps.filter((s) => s.step_type === 'webhook_wait');
  const sectionIssues: Record<number, string[]> = {
    0: [
      !campaignForm.smtp_account_id && 'Sending account',
    ].filter(Boolean) as string[],
    1: [
      steps.length === 0 && 'Add at least one step',
      steps.length > 0 && emailSteps.length === 0 && 'No email steps in sequence',
      // Only the first email needs one: a follow-up with a blank subject goes
      // out as a reply in the same thread ("Re: ...").
      emailSteps.length > 0 && !emailSteps[0].subject && 'The first email needs a subject',
      emailSteps.slice(1).some((s) => s.thread_mode === 'new' && !(s.subject || '').trim()) && 'A follow-up sent as a new email needs a subject',
      emailSteps.some((s) => !s.body_html) && 'Some emails missing body',
      conditionSteps.some((s) => !s.condition_field || !s.condition_operator) && 'Some conditions missing a field or comparison',
      webhookWaitSteps.some((s) => !s.webhook_event) && 'Some webhook-wait steps missing an event',
    ].filter(Boolean) as string[],
    2: [
      selectedContactIds.length === 0 && 'No recipients selected',
    ].filter(Boolean) as string[],
    // The name lives in the header now; its issue is listed with the
    // review and a click on it goes to the name, not to a step.
    3: [
      !campaignForm.name && 'Campaign name',
    ].filter(Boolean) as string[],
  };
  const sectionStatus = (i: number): 'ok' | 'warn' | 'empty' => {
    if (i === 0) {
      if (!campaignForm.smtp_account_id) return 'empty';
      return sectionIssues[0].length > 0 ? 'warn' : 'ok';
    }
    if (i === 1) {
      if (steps.length === 0) return 'empty';
      return sectionIssues[1].length > 0 ? 'warn' : 'ok';
    }
    if (i === 2) {
      return selectedContactIds.length === 0 ? 'empty' : 'ok';
    }
    return 'ok';
  };
  const totalIssues = sectionIssues[0].length + sectionIssues[1].length + sectionIssues[2].length + sectionIssues[3].length;
  const isReady = totalIssues === 0 && steps.length > 0 && selectedContactIds.length > 0 && !!campaignForm.name && !!campaignForm.smtp_account_id;

  // The wrapper cancels <main>'s padding at every width (see AppLayout) so the
  // builder fills the screen; a fixed -mx-8 overflowed a phone by 16px.
  return (
    <div className="-mx-4 -my-5 sm:-mx-6 lg:-mx-8 lg:-my-7 flex flex-col" style={{ height: 'calc(100vh - var(--chrome-h, 56px))' }}>
      {/*
        * Offered, never restored silently.
        *
        * A draft that reappears on its own is indistinguishable from the
        * app having lost the newer version - the person cannot tell which
        * of the two they are looking at. Saying what it is and how old it
        * is makes declining an informed click rather than a guess.
        */}
      {draft.offer && (
        <div
          className="flex-shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-500/25 bg-amber-500/[0.07] px-5 py-2.5"
          data-draft-offer
        >
          <History className="h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
          <p className="flex-1 min-w-0 text-body text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">
              Unsaved work from {draftAgeLabel(draft.offer.ageMs)}.
            </span>{' '}
            This was never saved — restoring replaces what is on screen now.
          </p>
          <button
            type="button"
            onClick={restoreDraft}
            className="h-7 flex-shrink-0 rounded-md bg-[var(--indigo)] px-2.5 text-caption font-semibold text-[var(--on-indigo)] hover:opacity-90"
            data-draft-restore
          >
            Restore it
          </button>
          <button
            type="button"
            onClick={draft.dismiss}
            className="h-7 flex-shrink-0 rounded-md px-2.5 text-caption font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            data-draft-dismiss
          >
            Discard
          </button>
        </div>
      )}

      {/* ── Top bar ──────────────────────────────────────────── */}
      {/* Wraps on a phone: the name drops to its own full-width line under the
          back link and the actions, instead of all of it being cut off. */}
      <header className="flex-shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 sm:px-5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          onClick={() => navigate('/campaigns')}
          className="flex items-center gap-1.5 px-2 h-7 rounded-md text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors flex-shrink-0"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Campaigns
        </button>
        <div className="hidden sm:block h-5 w-px bg-[var(--border-subtle)]" />
        <h1 className="sr-only">{isEdit ? 'Edit campaign' : 'New campaign'}</h1>
        <input
          ref={nameRef}
          type="text"
          aria-label="Campaign name"
          value={campaignForm.name}
          onChange={(e) => setCampaignForm({ ...campaignForm, name: e.target.value })}
          placeholder={isEdit ? 'Edit campaign…' : 'Name this campaign'}
          className="order-last basis-full sm:order-none sm:basis-auto flex-1 max-w-md min-w-0 bg-transparent border-0 text-heading font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] placeholder:font-normal outline-none focus:bg-[var(--bg-elevated)] rounded-md px-2 h-7 transition-colors"
        />
        <div className="flex-1" />

        {totalIssues > 0 ? (
          <IssuesMenu
            sections={WIZARD_ORDER.map((i) => ({ step: i, label: stepLabel(i), issues: sectionIssues[i] }))}
            total={totalIssues}
            onGo={(step, issue) => (issue === 'Campaign name' ? focusName() : setWizardStep(step))}
          />
        ) : isReady && !isLive ? (
          <span className="inline-flex items-center gap-1.5 px-1 text-caption font-medium text-[var(--text-secondary)]" title="Ready to launch">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            <span className="hidden sm:inline">Ready to launch</span>
            <span className="sr-only sm:hidden">Ready to launch</span>
          </span>
        ) : null}

        {/* Live: one Save, straight onto the running campaign. */}
        {isLive && (
          <>
            <button onClick={() => navigate(`/campaigns/${id}`)} className="btn-secondary h-7 px-2.5">
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={liveSaving || liveReview.loading || !campaignForm.name}
              className="btn-primary h-7 px-3"
            >
              {liveSaving ? 'Saving…' : 'Review & save'}
            </button>
          </>
        )}
        {/* Review has its own Save and Launch, beside the facts they act on. */}
        {!isLive && wizardStep !== 3 && <>
        <button
          onClick={handleSave}
          disabled={createCampaignMutation.isPending || !campaignForm.name}
          className="btn-secondary h-7 px-2.5"
        >
          {createCampaignMutation.isPending ? 'Saving…' : <span>Save<span className="hidden sm:inline">&nbsp;draft</span></span>}
        </button>
        <button
          /*
           * The onClick below already fell back to a toast when not ready -
           * and could never run it, because a disabled button dispatches no
           * click. Five conditions, a dead branch guarding them, and a
           * tooltip the browser refused to show.
           *
           * Now the reasons are named and ordered the way the builder reads,
           * so it answers with the next thing to fix rather than a count.
           */
          disabled={launching}
          {...blockedProps(firstBlocker([
            [!campaignForm.name, 'Give the campaign a name'],
            [steps.length === 0, 'Add at least one email step'],
            [selectedContactIds.length === 0, 'Choose who this campaign goes to'],
            [!campaignForm.smtp_account_id, 'Choose a mailbox to send from'],
            [totalIssues > 0, `${totalIssues} issue${totalIssues === 1 ? '' : 's'} still to resolve`],
          // Through the confirm, never straight to a launch: it is where the
          // email lights and "how many will actually be emailed" are shown.
          ]), () => { setWizardStep(3); setShowLaunchConfirm(true); })}
          className={cn('h-7 px-3', isReady ? 'btn-primary' : 'btn-secondary !text-[var(--text-tertiary)] cursor-not-allowed')}
        >
          {launching ? 'Launching…' : 'Launch'}
        </button>
        </>}
      </header>

      {isLive && (
        <LiveReviewDialog
          isOpen={liveReview.open}
          onClose={() => !liveSaving && setLiveReview({ open: false, loading: false, preview: null })}
          loading={liveReview.loading}
          preview={liveReview.preview}
          extraLines={liveExtraLines}
          includeFinished={includeFinished}
          onIncludeFinished={setIncludeFinished}
          onConfirm={() => void saveLive()}
          saving={liveSaving}
        />
      )}
      {isLive && (
        <div
          role="status"
          data-live-edit
          className="flex-shrink-0 flex items-start gap-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2.5 text-caption text-[var(--text-secondary)]"
        >
          <span aria-hidden className={cn('mt-[5px] h-1.5 w-1.5 flex-shrink-0 rounded-full', existingCampaign?.status === 'running' ? 'bg-emerald-500' : 'bg-amber-500')} />
          <span>
            <span className="font-medium text-[var(--text-primary)]">
              {existingCampaign?.status === 'running' ? 'This campaign is sending.' : existingCampaign?.status === 'paused' ? 'This campaign is paused.' : 'This campaign is scheduled.'}
            </span>{' '}
            Changes apply to every email not sent yet, with no need to pause. Nobody gets a step twice, and people part-way through pick up your changes to later steps.
          </span>
        </div>
      )}

      {/* ── Sections ─────────────────────────────────────────
          Tabs that carry what each section holds, so the bar reads as a
          summary of the campaign as well as a way around it. */}
      <div className="flex-shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 sm:px-3">
        <BuilderTabs
          idPrefix={tabsId}
          active={wizardStep}
          onChange={setWizardStep}
          tabs={WIZARD_ORDER.map((i) => {
            const status = sectionStatus(i);
            const n = sectionIssues[i].length;
            const mailboxes = (senderPoolIds.length || (campaignForm.smtp_account_id ? 1 : 0));
            const fact =
              i === 1 ? (emailSteps.length ? plural(emailSteps.length, 'email') : 'Nothing written yet')
              : i === 2 ? (selectedContactIds.length ? plural(selectedContactIds.length, 'person', 'people') : 'No one yet')
              : i === 0 ? (mailboxes ? plural(mailboxes, 'mailbox', 'mailboxes') : 'No mailbox')
              : isReady ? 'Ready' : totalIssues > 0 ? `${totalIssues} to fix` : 'Not ready';
            const tone: 'neutral' | 'ok' | 'warn' =
              i === 3 ? (isReady ? 'ok' : totalIssues > 0 ? 'warn' : 'neutral')
              : n > 0 && status !== 'empty' ? 'warn'
              : status === 'ok' ? 'ok' : 'neutral';
            return { id: i, label: stepLabel(i), fact, tone };
          })}
        />
      </div>

      {/* ── Body: sidebar + content ─────────────────────────── */}
      <div className="flex-1 flex overflow-hidden">
        {/* No side rail: the issues it listed are one click away in the
            header menu, and the sequence and its editor get the width. */}

        {/* Main */}
        <div
          ref={stepScrollRef}
          role="tabpanel"
          id={`${tabsId}-panel-${wizardStep}`}
          aria-labelledby={`${tabsId}-tab-${wizardStep}`}
          className="flex-1 overflow-y-auto px-6 py-5 pb-16"
        >

          {/* ════════ STEP 1 — Settings ════════ */}
          {wizardStep === 0 && (() => {
            const accounts: SmtpAccount[] = smtpAccounts || [];
            const main = campaignForm.smtp_account_id;
            // No pool means "only the main mailbox"; the list shows that truthfully.
            const inRotation = (id: string) => (senderPoolIds.length ? senderPoolIds.includes(id) : id === main);
            const toggleRotation = (id: string) => {
              const base = senderPoolIds.length ? senderPoolIds : main ? [main] : [];
              const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
              setSenderPoolIds(next);
              if (!main && next.length) setCampaignForm({ ...campaignForm, smtp_account_id: next[0] });
              else if (id === main && !next.includes(id)) setCampaignForm({ ...campaignForm, smtp_account_id: next[0] });
            };
            const makeMain = (id: string) => {
              setCampaignForm({ ...campaignForm, smtp_account_id: id });
              if (senderPoolIds.length && !senderPoolIds.includes(id)) setSenderPoolIds([...senderPoolIds, id]);
            };
            const sending = accounts.filter((a) => inRotation(a.id));
            const capacity = sending.reduce((n, a) => n + (a.daily_send_limit || 0), 0);
            const pace = sendPace(campaignForm);
            // Inline controls inside the sentence: they read as words you
            // can change, not as a form to fill in.
            const slot = 'h-9 rounded-lg border border-transparent bg-[var(--bg-elevated)] px-2.5 text-heading font-medium text-[var(--text-primary)] tabular-nums hover:border-[var(--border-default)] focus:border-[var(--indigo)] focus:bg-[var(--bg-surface)] focus:outline-none focus:shadow-[var(--ring-focus)] transition-colors';
            const days = campaignForm.send_days || [];
            const toggleDay = (day: string) => setCampaignForm({
              ...campaignForm,
              send_days: days.includes(day) ? days.filter((d: string) => d !== day) : [...days, day],
            });
            const behaviour = [
              { key: 'stop_on_reply', on: campaignForm.stop_on_reply !== false, label: 'Stop when someone replies', desc: 'No more follow-ups to anyone who has written back.' },
              { key: 'send_in_recipient_timezone', on: campaignForm.send_in_recipient_timezone === true, label: "Send in each person's time zone", desc: 'The hours above follow their clock, not yours.' },
              { key: 'ab_auto_promote', on: campaignForm.ab_auto_promote === true, label: 'Pick the A/B winner automatically', desc: 'Once one version clearly wins, everyone after gets that one.' },
              { key: 'track_opens', on: campaignForm.track_opens !== false, label: 'Track opens', desc: 'Adds an invisible pixel. Apple Mail inflates these numbers.' },
              { key: 'track_clicks', on: campaignForm.track_clicks !== false, label: 'Track clicks', desc: 'Links go through a redirect so clicks can be counted.' },
              { key: 'include_unsubscribe', on: campaignForm.include_unsubscribe === true, label: 'Unsubscribe link', desc: 'Adds an opt-out line to the bottom of every email.' },
            ] as const;
            const windowLabel = pace.windowHours % 1 ? pace.windowHours.toFixed(1) : String(pace.windowHours);
            return (
            <div className="mx-auto max-w-3xl pt-2" data-sending>
              <h2 className="text-display font-semibold tracking-[-0.015em] text-[var(--text-primary)]">How it goes out</h2>
              <p className="mt-1.5 text-strong text-[var(--text-secondary)]" data-pace>
                About <span className="font-semibold text-[var(--text-primary)] tabular-nums">{pace.perHour.toLocaleString()} an hour</span>, up to{' '}
                <span className="font-semibold text-[var(--text-primary)] tabular-nums">{Math.round(pace.perDay).toLocaleString()} a day</span>
                {pace.cappedBy === 'limit' ? ' (your daily limit)' : ` in a ${windowLabel}-hour window`}
                {sending.length > 0 && <>, from {plural(sending.length, 'mailbox', 'mailboxes')}{capacity ? ` that can send ${capacity.toLocaleString()} a day between them` : ''}</>}.
              </p>

              {/* ── The sentence ── */}
              <div className="mt-8 text-heading text-[var(--text-secondary)] leading-[2.75rem]" data-send-sentence>
                <span>Send on </span>
                <span role="group" aria-label="Sending days" className="inline-flex gap-0.5 align-middle rounded-lg bg-[var(--bg-elevated)] p-0.5">
                  {DAYS.map((day, i) => {
                    const on = days.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={on}
                        aria-label={day}
                        onClick={() => toggleDay(day)}
                        className={cn(
                          'h-8 w-9 rounded-md text-strong font-semibold transition-colors',
                          on
                            ? 'bg-[var(--bg-surface)] text-[var(--indigo-text)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                            : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {DAY_LABELS[i].slice(0, 2)}
                      </button>
                    );
                  })}
                </span>
                <span> between </span>
                <input
                  type="time"
                  aria-label="Start of the sending window"
                  value={campaignForm.send_window_start || '09:00'}
                  onChange={(e) => setCampaignForm({ ...campaignForm, send_window_start: e.target.value })}
                  className={cn(slot, 'w-[8.75rem] align-middle')}
                />
                <span> and </span>
                <input
                  type="time"
                  aria-label="End of the sending window"
                  value={campaignForm.send_window_end || '17:00'}
                  onChange={(e) => setCampaignForm({ ...campaignForm, send_window_end: e.target.value })}
                  className={cn(slot, 'w-[8.75rem] align-middle')}
                />
                <span> {campaignForm.send_in_recipient_timezone ? 'their time, falling back to ' : ''}</span>
                <input
                  type="text"
                  aria-label="Time zone"
                  value={campaignForm.timezone || 'UTC'}
                  onChange={(e) => setCampaignForm({ ...campaignForm, timezone: e.target.value })}
                  className={cn(slot, 'w-48 align-middle')}
                />
                <span> time, no more than </span>
                <input
                  id="campaign-daily-limit"
                  type="number"
                  min="0"
                  aria-label="Daily limit (0 means no cap beyond each mailbox's own)"
                  value={campaignForm.daily_limit ?? 50}
                  onChange={(e) => setCampaignForm({ ...campaignForm, daily_limit: parseInt(e.target.value) || 0 })}
                  className={cn(slot, 'w-20 align-middle text-center')}
                />
                <span> a day, </span>
                <input
                  type="number"
                  min="0"
                  aria-label="Shortest gap between emails, in seconds"
                  value={campaignForm.delay_between_emails_min ?? 50}
                  onChange={(e) => setCampaignForm({ ...campaignForm, delay_between_emails_min: parseInt(e.target.value) || 0 })}
                  className={cn(slot, 'w-[4.5rem] align-middle text-center')}
                />
                <span> to </span>
                <input
                  type="number"
                  min="0"
                  aria-label="Longest gap between emails, in seconds"
                  value={campaignForm.delay_between_emails_max ?? 200}
                  onChange={(e) => setCampaignForm({ ...campaignForm, delay_between_emails_max: parseInt(e.target.value) || 0 })}
                  className={cn(slot, 'w-[4.5rem] align-middle text-center')}
                />
                <span> seconds apart.</span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-caption text-[var(--text-tertiary)]">
                {days.length === 0 && <span className="font-medium text-amber-700 dark:text-amber-400">Pick at least one day.</span>}
                {savedSchedules.length > 0 && (
                  <label className="inline-flex max-w-full flex-wrap items-center gap-1.5">
                    <span className="whitespace-nowrap">Or start from</span>
                    <select
                      onChange={(e) => {
                        const sc = savedSchedules.find((x) => x.id === e.target.value);
                        if (sc) applySchedule(sc);
                        e.target.value = '';
                      }}
                      style={{ width: 'auto', maxWidth: '100%' }}
                      className="h-7 rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] pl-1.5 pr-7 text-caption text-[var(--text-primary)]"
                      defaultValue=""
                    >
                      <option value="" disabled>a saved schedule…</option>
                      {savedSchedules.map((sc) => (
                        <option key={sc.id} value={sc.id}>
                          {sc.name}{sc.is_default ? ' (default)' : ''}: {sc.send_window_start}-{sc.send_window_end} {sc.timezone}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <Link to="/schedules" className="font-medium text-[var(--indigo-text)] hover:underline">Manage schedules</Link>
              </div>

              {/* ── Mailboxes ── */}
              <section className="mt-12" aria-labelledby="sending-mailboxes">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 id="sending-mailboxes" className="text-strong font-semibold text-[var(--text-primary)]">From</h3>
                  <p className="text-caption text-[var(--text-tertiary)]">
                    {sending.length === 0 ? 'Tick at least one mailbox' : 'Sends rotate between the ticked mailboxes'}
                  </p>
                </div>
                {accounts.length === 0 ? (
                  <div className="mt-3 rounded-obj border border-dashed border-[var(--border-default)] px-4 py-8 text-center">
                    <p className="text-strong font-medium text-[var(--text-primary)]">No mailboxes connected yet</p>
                    <p className="mt-0.5 text-caption text-[var(--text-tertiary)]">Connect one to send this campaign.</p>
                    <Link to="/email-accounts" className="btn-secondary mt-3 inline-flex">Connect a mailbox</Link>
                  </div>
                ) : (
                  <ul className="mt-3 overflow-hidden rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]" aria-label="Mailboxes">
                    {accounts.map((a) => {
                      const on = inRotation(a.id);
                      const isMain = a.id === main;
                      const name = a.from_name || (a.label && a.label !== a.email_address ? a.label : '');
                      const unwell = (a.health_score ?? 100) < 80;
                      const off = !a.is_active || !a.is_verified;
                      return (
                        <li key={a.id} className={cn('group/mb flex items-center gap-3 px-4 py-3 transition-colors', !on && 'bg-[color:color-mix(in_srgb,var(--bg-app)_40%,transparent)]')}>
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => toggleRotation(a.id)}
                            aria-label={`Send from ${a.email_address}`}
                            className="h-4 w-4 flex-shrink-0 rounded border-[var(--border-default)] accent-[var(--indigo)]"
                          />
                          <Avatar name={name || a.email_address} email={a.email_address} size="sm" />
                          <div className="min-w-0 flex-1">
                            <p className={cn('truncate text-strong font-medium', on ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
                              {name || a.email_address}
                            </p>
                            {name && <p className="truncate text-caption text-[var(--text-tertiary)]">{a.email_address}</p>}
                          </div>
                          {off ? (
                            <span className="text-caption font-medium text-rose-600 dark:text-rose-400">{!a.is_verified ? 'Not verified' : 'Paused'}</span>
                          ) : unwell ? (
                            <span className="text-caption font-medium text-amber-700 dark:text-amber-400" title="Health score - check this mailbox in Email accounts">Health {a.health_score}%</span>
                          ) : null}
                          <span className="hidden sm:inline w-16 text-right text-caption tabular-nums text-[var(--text-tertiary)]">{formatDailyLimit(a.daily_send_limit)}/day</span>
                          <span className="w-20 text-right">
                            {isMain ? (
                              <span className="text-caption font-semibold text-[var(--indigo-text)]" title="Used when a mailbox has to be picked on its own, such as for test sends">Main</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => makeMain(a.id)}
                                className="text-caption font-medium text-[var(--text-tertiary)] sm:opacity-0 hover:text-[var(--text-primary)] group-hover/mb:opacity-100 focus-visible:opacity-100 transition-opacity"
                              >
                                Make main
                              </button>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* ── Domain delay: one account setting, shown where it bites ── */}
              {accounts.length > 0 && (
                <DomainPaceEditor className="mt-4" emails={(sending.length > 0 ? sending : accounts).map((a) => a.email_address)} />
              )}

              {/* ── Closed days ── */}
              <section className="mt-12" aria-labelledby="sending-closed">
                <h3 id="sending-closed" className="text-strong font-semibold text-[var(--text-primary)]">Days off</h3>
                <p className="mt-0.5 mb-3 text-caption text-[var(--text-tertiary)]">Nothing goes out on these, on top of the closed days in Settings.</p>
                <BlackoutDatesEditor
                  idPrefix="campaign"
                  value={campaignForm.blackout_dates || []}
                  onChange={(next) => setCampaignForm({ ...campaignForm, blackout_dates: next })}
                />
              </section>

              {/* ── Behaviour ── */}
              <section className="mt-12" aria-labelledby="sending-behaviour">
                <h3 id="sending-behaviour" className="text-strong font-semibold text-[var(--text-primary)]">Replies and tracking</h3>
                <ul className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-8">
                  {behaviour.map((t) => (
                    <li key={t.key} className="flex items-start gap-4 border-b border-[var(--border-subtle)] py-3.5">
                      <div className="min-w-0 flex-1">
                        <p id={`behaviour-${t.key}`} className="text-strong font-medium text-[var(--text-primary)]">{t.label}</p>
                        <p className="mt-0.5 text-caption text-[var(--text-tertiary)] leading-snug">{t.desc}</p>
                      </div>
                      <Toggle
                        checked={t.on}
                        onChange={(v) => setCampaignForm({ ...campaignForm, [t.key]: v })}
                        aria-labelledby={`behaviour-${t.key}`}
                      />
                    </li>
                  ))}
                </ul>
              </section>

              <div className="flex justify-between pt-10">
                <Button variant="secondary" onClick={() => setWizardStep(2)}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  People
                </Button>
                <Button onClick={() => setWizardStep(3)}>
                  {stepLabel(3)}
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            );
          })()}

          {/* ════════ STEP 2 — Sequence ════════ */}
          {wizardStep === 1 && (
            <div className="space-y-4">
              {/* One way in, inside the builder: "Let Relay write the first
                  draft", or the Template button beside it. Two more cards up
                  here and a third in the sidebar said the same thing. */}
              {/* The sequence reads as one document, centred, until a step is
                  opened - then the editor comes in beside it. An empty
                  "Step editor" column waiting to be used took a third of
                  the page and squeezed the writing into the rest. */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Flow Canvas */}
                {/* No frame around the canvas: the emails are the objects, and
                    they sit on the page the way pages sit in a document. */}
                <div className={cn('flex flex-col', editingEmail ? 'lg:col-span-5' : 'lg:col-span-12')}>
                  <div className={cn('w-full flex flex-wrap items-end gap-x-3 gap-y-2 pt-2', !editingEmail && 'max-w-3xl mx-auto')}>
                    <h2 className="flex-1 min-w-0 text-step text-[var(--text-primary)]">What you'll say</h2>
                    <div className="flex items-center gap-1 -mr-2">
                      <button
                        onClick={() => setShowWriter(true)}
                        className="btn-ghost h-7 px-2 text-caption"
                      >
                        Write with Relay
                      </button>
                      {sequenceTemplates.length > 0 && (
                        <button
                          onClick={() => setShowTemplatePicker(true)}
                          className="btn-ghost h-7 px-2 text-caption"
                        >
                          From a template
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex-1 pt-4 min-h-[420px]">
                    <div className={cn(!editingEmail && 'max-w-3xl mx-auto')}>
                    {/* An empty sequence is where first campaigns stall - offer
                        the draft before the blank canvas. */}
                    {emailSteps.length === 0 && (
                      <button
                        onClick={() => setShowWriter(true)}
                        className="mb-4 w-full flex items-center gap-3 rounded-xl border border-[rgba(47,63,156,0.3)] bg-[var(--indigo-subtle)] px-4 py-3 text-left hover:border-[var(--indigo)] transition-colors"
                      >
                        <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0"><Sparkles className="h-4 w-4" /></span>
                        <span className="min-w-0">
                          <span className="block text-body font-semibold text-[var(--text-primary)]">Let Relay write the first draft</span>
                          <span className="block text-caption text-[var(--text-secondary)]">Pick a list and say what you sell - you get a short sequence to edit, not a blank page.</span>
                        </span>
                      </button>
                    )}
                    <FlowBuilder
                      steps={steps}
                      onStepsChange={setSteps}
                      onEditStep={(i) => setEditingStep(i === -1 ? null : i)}
                      editingStep={editingStep}
                      campaignId={isEdit ? id : undefined}
                      counts={stepCounts}
                    />
                    </div>
                  </div>
                </div>

                {/* Editor Panel - only while an email is open */}
                {editingEmail && editingStep !== null && (
                <div className="lg:col-span-7">
                  {steps[editingStep]?.step_type === 'email' ? (
                    <div className="rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[0_1px_2px_rgba(16,18,24,0.04),0_8px_24px_-12px_rgba(16,18,24,0.10)] sticky top-4 overflow-hidden">
                      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--indigo-subtle)] border border-[rgba(47,63,156,0.18)] flex-shrink-0">
                            <Mail className="h-3 w-3 text-[var(--indigo-text)]" />
                          </span>
                          <div className="min-w-0">
                            <p className="text-body font-semibold text-[var(--text-primary)]">
                              {steps[editingStep] === emailSteps[0] ? 'First email' : `Follow-up ${emailSteps.indexOf(steps[editingStep])}`}
                            </p>
                            <p className="text-micro text-[var(--text-tertiary)]">Email {emailSteps.indexOf(steps[editingStep]) + 1} of {emailSteps.length}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setShowAiModal(true)}
                            className="btn-ghost h-7 px-2 text-caption"
                          >
                            Rewrite with AI
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingStep(null)}
                            aria-label="Close the editor"
                            title="Close the editor"
                            className="h-7 w-7 inline-flex items-center justify-center rounded-md text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Write it, or read it as the person getting it. */}
                      <div className="px-4 pt-3">
                        <div role="tablist" aria-label="Editor view" className="grid grid-cols-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5" data-editor-view>
                          {(['write', 'preview'] as const).map((v) => (
                            <button
                              key={v}
                              type="button"
                              role="tab"
                              aria-selected={editorView === v}
                              onClick={() => setEditorView(v)}
                              className={cn(
                                'h-7 rounded-md text-caption font-semibold transition-colors',
                                editorView === v ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
                              )}
                            >
                              {v === 'write' ? 'Write' : 'Preview as recipient'}
                            </button>
                          ))}
                        </div>
                      </div>
                      {editorView === 'preview' ? (
                        <div className="p-4 space-y-3 max-h-[calc(100vh-220px)] overflow-y-auto" data-editor-preview>
                          {steps[editingStep].body_html ? (
                            <RecipientPreview
                              subject={editingSubject || '(no subject)'}
                              bodyHtml={steps[editingStep].body_html || ''}
                              signers={signers}
                              kind={editingKind}
                              people={selectedContactsPreview}
                            />
                          ) : (
                            <div className="rounded-lg border border-dashed border-[var(--border-default)] px-4 py-10 text-center">
                              <p className="text-body font-medium text-[var(--text-primary)]">Nothing to preview yet</p>
                              <p className="text-caption text-[var(--text-tertiary)] mt-0.5">Write the email, then read it here as each person will get it.</p>
                              <button type="button" onClick={() => setEditorView('write')} className="btn-secondary mt-3">Write it</button>
                            </div>
                          )}
                        </div>
                      ) : (
                      <div className="p-4 space-y-3 max-h-[calc(100vh-220px)] overflow-y-auto">
                        {/* A follow-up: reply in the thread, or a new email.
                            The first email has nothing to reply to. */}
                        {steps[editingStep] !== emailSteps[0] && (() => {
                          const mode = effectiveThreadMode(steps[editingStep], emailSteps[0]?.subject);
                          // The subject the conversation carries when this step is
                          // reached: the latest earlier email sent as a new one.
                          const at = emailSteps.indexOf(steps[editingStep]);
                          const carried = emailSteps.slice(0, at).reverse()
                            .find((e, k, arr) => k === arr.length - 1 || effectiveThreadMode(e, emailSteps[0]?.subject) === 'new');
                          const first = baseSubject(carried?.subject);
                          return (
                            <Field label="Send as">
                              <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Send this follow-up as">
                                {([
                                  { value: 'reply' as const, label: 'Reply in same thread' },
                                  { value: 'new' as const, label: 'New email' },
                                ]).map((o) => (
                                  <button
                                    key={o.value}
                                    type="button"
                                    role="radio"
                                    aria-checked={mode === o.value}
                                    onClick={() => updateStep(editingStep, { thread_mode: o.value } as any)}
                                    className={cn(
                                      'min-h-9 rounded-lg border px-2 text-caption font-semibold transition-colors',
                                      mode === o.value
                                        ? 'border-[var(--indigo)] bg-[var(--indigo-subtle)] text-[var(--indigo-text)]'
                                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                                    )}
                                  >
                                    {o.label}
                                  </button>
                                ))}
                              </div>
                              <p className="mt-1.5 text-caption text-[var(--text-tertiary)] leading-snug">
                                {mode === 'reply'
                                  ? `Goes out as "Re: ${first || 'your first subject'}", from the same address, in the same conversation. Recommended: replies get read.`
                                  : 'A separate email with its own subject line. Use it to change topic or restart a conversation that went quiet.'}
                              </p>
                            </Field>
                          );
                        })()}

                        {(steps[editingStep] === emailSteps[0] || effectiveThreadMode(steps[editingStep], emailSteps[0]?.subject) === 'new') && (
                        <Field label="Subject line">
                          <input
                            ref={subjectRef}
                            type="text"
                            value={steps[editingStep].subject || ''}
                            // Typing a follow-up's subject pins it as a new email, so
                            // clearing the field mid-edit does not flip it to a reply.
                            onChange={(e) => updateStep(editingStep, steps[editingStep] === emailSteps[0]
                              ? { subject: e.target.value }
                              : ({ subject: e.target.value, thread_mode: 'new' } as any))}
                            onFocus={() => setActiveField('subject')}
                            placeholder="e.g. Quick question about {{company}}"
                            className={inputCls}
                          />
                          {(() => {
                            const len = (steps[editingStep].subject || '').length;
                            if (len === 0) return null;
                            const quality =
                              len >= 30 && len <= 60 ? { label: 'Great length', color: 'text-emerald-600 dark:text-emerald-400' }
                              : len < 30 ? { label: 'Could be longer', color: 'text-amber-600 dark:text-amber-400' }
                              : len <= 80 ? { label: 'A bit long', color: 'text-amber-600 dark:text-amber-400' }
                              : { label: 'Too long — may truncate', color: 'text-rose-600 dark:text-rose-400' };
                            return (
                              <div className="flex items-center justify-between mt-1 px-0.5">
                                <span className={cn('text-micro font-semibold', quality.color)}>{quality.label}</span>
                                <span className="text-micro tabular text-[var(--text-tertiary)]">{len} / 80</span>
                              </div>
                            );
                          })()}
                        </Field>
                        )}

                        {/* One click to drop the common tags in where the cursor was -
                            the Personalize menu above has every tag; these are the
                            ones most emails use. */}
                        <div className="flex flex-wrap items-center gap-1.5" data-quick-tags>
                          <span className="text-caption text-[var(--text-tertiary)] mr-0.5">Insert into {activeField === 'subject' ? 'subject' : 'body'}</span>
                          {['first_name', 'company', 'job_title', 'website', 'city', 'signature'].map((t) => (
                            <button
                              key={t}
                              type="button"
                              // Keep focus (and the caret) where it is: mousedown would blur the editor.
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertPersonalization(`{{${t}}}`)}
                              className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-caption font-medium text-[var(--text-secondary)] hover:border-[color:color-mix(in_srgb,var(--indigo)_50%,transparent)] hover:text-[var(--indigo-text)] hover:bg-[var(--indigo-subtle)] transition-colors"
                              title={`Insert {{${t}}}`}
                            >
                              <Plus className="h-3 w-3 opacity-50" />
                              {TAG_LABELS[t] || t}
                            </button>
                          ))}
                          <PersonalizationDropdown onInsert={insertPersonalization} variant="chip" />
                        </div>

                        {/* Body — WYSIWYG */}
                        <Field label="Email body">
                          <div onFocusCapture={() => setActiveField('body')}>
                            <RichTextEditor
                              key={editingStep}
                              initialContent={steps[editingStep].body_html || ''}
                              onChange={(html) => updateStep(editingStep, { body_html: html })}
                              placeholder="Hi {{first_name}}, I noticed that {{company}} is…"
                              minHeight="200px"
                            />
                          </div>
                          {(() => {
                            const rawText = (steps[editingStep].body_html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
                            const words = rawText ? rawText.split(/\s+/).filter(Boolean).length : 0;
                            if (words === 0) return null;
                            const quality = words <= 100 ? { label: 'Concise', color: 'text-emerald-600 dark:text-emerald-400' }
                              : words <= 200 ? { label: 'Good length', color: 'text-amber-600 dark:text-amber-400' }
                              : { label: 'Long — consider trimming', color: 'text-rose-600 dark:text-rose-400' };
                            return (
                              <div className="flex items-center justify-between mt-1 px-0.5">
                                <span className={cn('text-micro font-semibold', quality.color)}>{quality.label}</span>
                                <span className="text-micro tabular text-[var(--text-tertiary)]">{words} words</span>
                              </div>
                            );
                          })()}
                        </Field>

                        <SpamWordHint subject={steps[editingStep].subject || ''} bodyHtml={steps[editingStep].body_html || ''} />

                        {/* Preview */}
                        {steps[editingStep].body_html && (
                          <RecipientPreview
                            subject={editingSubject || '(no subject)'}
                            bodyHtml={steps[editingStep].body_html || ''}
                            signers={signers}
                            kind={editingKind}
                            people={selectedContactsPreview}
                          />
                        )}

                        {/* What happens around this email: one settings panel of
                            plain rows, rather than a stack of boxes in four styles. */}
                        <StepOptions
                          key={editingStep}
                          skipIfReplied={steps[editingStep].skip_if_replied === true}
                          onSkipIfReplied={(v) => updateStep(editingStep, { skip_if_replied: v })}
                          subject={steps[editingStep].subject || ''}
                          subjectB={(steps[editingStep] as any).subject_b || ''}
                          onSubjectB={(val) => setSteps((all) => all.map((st, i) => i === editingStep ? ({ ...st, subject_b: val } as any) : st))}
                          showSubject={steps[editingStep] === emailSteps[0] || effectiveThreadMode(steps[editingStep], emailSteps[0]?.subject) === 'new'}
                          bodyB={(steps[editingStep] as any).body_html_b || ''}
                          onBodyB={(val) => setSteps((all) => all.map((st, i) => i === editingStep ? ({ ...st, body_html_b: val } as any) : st))}
                          testSend={(() => {
                          const accounts = smtpAccounts || [];
                          const effectiveSmtp = campaignForm.smtp_account_id || testSmtpId;
                          const hasBody = !!(steps[editingStep].body_html || '').replace(/<[^>]*>/g, '').trim();
                          if (accounts.length === 0) {
                            return (
                              <p className="text-caption text-[var(--text-tertiary)] leading-snug">
                                <button type="button" onClick={() => setWizardStep(0)} className="font-medium text-[var(--indigo-text)] hover:underline">Connect a mailbox</button>{' '}
                                to send yourself a test.
                              </p>
                            );
                          }
                          const blocker = firstBlocker([
                            [!effectiveSmtp, 'Choose a mailbox to send from'],
                            [!testSubject, 'Add a subject line first'],
                            [!hasBody, 'Write the email first'],
                            [!testEmailTo, 'Enter where to send it'],
                          ]);
                          const sendIt = async () => {
                            setSendingTest(true);
                            try {
                              const result = await smtpApi.sendTestEmail(effectiveSmtp, {
                                to: testEmailTo,
                                subject: testSubject,
                                body_html: steps[editingStep].body_html || '',
                              });
                              if (result.success) toast.success(result.message || `Test sent to ${testEmailTo}`);
                              else toast.error(result.error || 'The test could not be sent');
                            } catch (err: any) {
                              toast.error(err.response?.data?.error || 'The test could not be sent');
                            }
                            setSendingTest(false);
                          };
                          return (
                            <div className="space-y-2">
                              {/* Which mailbox, only while the campaign has none chosen. */}
                              {!campaignForm.smtp_account_id && (
                                <select
                                  aria-label="Send the test from"
                                  value={testSmtpId}
                                  onChange={(e) => setTestSmtpId(e.target.value)}
                                  className="input-field h-9 text-body"
                                >
                                  <option value="">Send from…</option>
                                  {accounts.map((a: SmtpAccount) => (
                                    <option key={a.id} value={a.id}>
                                      {a.email_address}{a.label && a.label !== a.email_address ? ` (${a.label})` : ''}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <form
                                className="flex gap-2"
                                onSubmit={(e) => { e.preventDefault(); if (!blocker && !sendingTest) void sendIt(); }}
                              >
                                <input
                                  aria-label="Send the test to"
                                  type="email"
                                  value={testEmailTo}
                                  onChange={(e) => setTestEmailTo(e.target.value)}
                                  placeholder="you@yourcompany.com"
                                  className="input-field h-9 flex-1 min-w-0 text-body"
                                />
                                <button
                                  type="submit"
                                  disabled={sendingTest}
                                  {...blockedProps(blocker, sendIt)}
                                  className={cn('btn-secondary h-9 px-3.5 flex-shrink-0', blocker && BLOCKED_CLASS)}
                                >
                                  {sendingTest ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                                  {sendingTest ? 'Sending' : 'Send test'}
                                </button>
                              </form>
                            </div>
                          );
                        })()}
                        />
                      </div>
                      )}
                    </div>
                  ) : editingStep !== null && steps[editingStep]?.step_type === 'delay' ? (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky top-4 overflow-hidden">
                      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center gap-2">
                        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-amber-500/10 border border-amber-500/20">
                          <Clock className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                        </span>
                        <div>
                          <p className="text-body font-semibold text-[var(--text-primary)]">Wait / Delay</p>
                          <p className="text-micro text-[var(--text-tertiary)]">Step {(editingStep ?? 0) + 1}</p>
                        </div>
                      </div>
                      <div className="p-4 space-y-3">
                        <p className="text-body text-[var(--text-secondary)] leading-snug">
                          Set how long to wait before triggering the next step.
                        </p>
                        <div className="grid grid-cols-3 gap-2">
                          {[
                            { label: 'Days', key: 'delay_days', max: undefined },
                            { label: 'Hours', key: 'delay_hours', max: 23 },
                            { label: 'Min', key: 'delay_minutes', max: 59 },
                          ].map(({ label, key, max }) => (
                            <div key={key}>
                              <label htmlFor={`step-${key}`} className="block text-micro font-bold text-[var(--text-tertiary)] mb-1.5 text-center">
                                {label}
                              </label>
                              <input
                                id={`step-${key}`}
                                type="number" min="0" max={max}
                                value={(steps[editingStep] as any)[key] || 0}
                                onChange={(e) => updateStep(editingStep, { [key]: parseInt(e.target.value) || 0 } as any)}
                                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-2 text-center text-heading font-bold text-[var(--text-primary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-2 focus:ring-[var(--indigo-subtle)] transition-all tabular"
                              />
                            </div>
                          ))}
                        </div>
                        <div className="rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-3 flex items-start gap-2">
                          <Sparkles className="h-3.5 w-3.5 text-[var(--indigo-text)] flex-shrink-0 mt-px" />
                          <p className="text-caption text-[var(--text-secondary)] leading-snug">
                            <span className="font-semibold text-[var(--text-primary)]">Pro tip:</span> A 1–3 day gap between emails typically yields the best reply rates.
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
                )}
              </div>

              <div className="flex justify-end">
                <Button onClick={() => setWizardStep(2)}>
                  Continue to audience
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}

          {/* ════════ STEP 3 — Audience ════════ */}
          {wizardStep === 2 && (() => {
            const people = selectedContactIds.length;
            const sends = emailSteps.length * people;
            const loaded: any[] = selectedContactsPreview || [];
            // Fields the emails use that come out empty for someone: each
            // with who it is, so the gap can be fixed before it is sent.
            const copy = emailSteps.map((s) => `${s.subject || ''}\n${s.subject_b || ''}\n${s.body_html || ''}\n${s.body_html_b || ''}`).join('\n');
            const gaps = new Map<string, Set<string>>();
            if (copy.includes('{{')) {
              for (const p of loaded) {
                for (const tag of blankTagsFor(copy, p)) {
                  if (!gaps.has(tag)) gaps.set(tag, new Set());
                  gaps.get(tag)!.add(p.id);
                }
              }
            }
            const onlyIds = audienceOnlyTag ? gaps.get(audienceOnlyTag) : undefined;
            const q = audienceSearch.trim().toLowerCase();
            const shown = loaded.filter((c) => (!onlyIds || onlyIds.has(c.id)) && (!q || [c.first_name, c.last_name, c.email, c.company, c.job_title].filter(Boolean).join(' ').toLowerCase().includes(q)));
            const lists: any[] = allLists || [];
            const nameOf = (c: any) => [c.first_name, c.last_name].filter(Boolean).join(' ');
            // Who they are, in a line: the companies most of them work at.
            const byCompany = new Map<string, number>();
            for (const c of loaded) if (c.company) byCompany.set(c.company, (byCompany.get(c.company) || 0) + 1);
            const companies = [...byCompany.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
            const who = companies.length === 0 ? ''
              : companies.length === 1 ? `All at ${companies[0]}.`
              : companies.length <= 3 ? `At ${companies.slice(0, -1).join(', ')} and ${companies[companies.length - 1]}.`
              : `At ${companies.length} companies, including ${companies.slice(0, 2).join(', ')} and ${companies[2]}.`;
            return (
            <div className="max-w-3xl mx-auto space-y-12">
              {/* Who it goes to: faces first, then the number. */}
              <section className="pt-2">
                <div className="flex flex-col gap-5">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                  {people > 0 ? (
                    <span className="flex -space-x-1.5 flex-shrink-0" aria-hidden>
                      {loaded.slice(0, 5).map((c) => (
                        <Avatar key={c.id} name={nameOf(c) || c.email} email={c.email} size="xl" className="ring-[3px] ring-[var(--bg-app)]" />
                      ))}
                      {people > 5 && (
                        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-caption font-semibold text-[var(--text-secondary)] ring-[3px] ring-[var(--bg-app)] tabular">
                          +{(people - 5) > 999 ? `${Math.round((people - 5) / 100) / 10}k` : people - 5}
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full border-2 border-dashed border-[var(--border-default)] text-[var(--text-tertiary)]" aria-hidden>
                      <Users className="h-5 w-5" strokeWidth={1.6} />
                    </span>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="secondary" onClick={() => navigate('/contacts/import')}>Import a CSV</Button>
                    <Button onClick={() => setShowContactModal(true)}>
                      Add people
                    </Button>
                  </div>
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-step text-[var(--text-primary)]">
                      {people === 0 ? 'Who should get this?' : `${people.toLocaleString()} ${people === 1 ? 'person' : 'people'}`}
                    </h2>
                    <p className="mt-1 max-w-2xl text-copy text-[var(--text-secondary)]">
                      {people === 0
                        ? 'Start with one of your lists, or pick people one by one.'
                        : <>{who && <>{who} </>}{emailSteps.length ? `${emailSteps.length} email${emailSteps.length === 1 ? '' : 's'} each, ${sends.toLocaleString()} sends in all.` : 'No emails in the sequence yet.'}</>}
                    </p>
                  </div>
                </div>
                {audienceDiff && (
                  <p className="mt-4 text-caption text-[var(--text-secondary)]">
                    <span className="font-semibold text-amber-700 dark:text-amber-400">Not saved yet:</span>{' '}
                    {[audienceDiff.added > 0 && `${audienceDiff.added} added`, audienceDiff.removed > 0 && `${audienceDiff.removed} removed`].filter(Boolean).join(', ')}. Save the draft to keep it.
                  </p>
                )}
              </section>

              {/* Lists, as things you can add in one go. */}
              {lists.length > 0 && (
                <section>
                  <div className="mb-3 flex items-baseline justify-between">
                    <h3 className="text-ui font-semibold text-[var(--text-primary)]">Your lists</h3>
                    <Link to="/contacts" className="text-caption font-medium text-[var(--indigo-text)] hover:underline">Manage lists</Link>
                  </div>
                  <ul className="overflow-hidden rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                    {lists.map((list: any) => {
                      const n = list.contact_count || 0;
                      const added = addedLists.has(list.id);
                      const busy = addingListId === list.id;
                      return (
                        <li key={list.id} className="flex items-center gap-3 px-4 py-3">
                          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-[var(--indigo-subtle)] text-body font-semibold text-[var(--indigo-text)]" aria-hidden>
                            {list.name.slice(0, 1).toUpperCase()}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-ui font-medium text-[var(--text-primary)]">{list.name}</p>
                            <p className="text-caption tabular text-[var(--text-tertiary)]">{n.toLocaleString()} {n === 1 ? 'person' : 'people'}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => addListContacts(list.id)}
                            disabled={busy || n === 0}
                            className={cn(
                              'inline-flex h-8 min-w-[76px] items-center justify-center gap-1 rounded-md px-3 text-caption font-semibold transition-colors disabled:opacity-50',
                              added
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'border border-[var(--border-default)] text-[var(--text-primary)] hover:border-[var(--indigo)] hover:text-[var(--indigo-text)]',
                            )}
                            title={added ? 'Added. Click to add anyone new on it.' : `Add all ${n.toLocaleString()}`}
                          >
                            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : added ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : <Plus className="h-3.5 w-3.5" />}
                            {busy ? 'Adding' : added ? 'Added' : 'Add'}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {/* Everyone it goes to. */}
              {people > 0 && (
                <section className="rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                  <div className="flex flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] px-5 py-3">
                    <h3 className="text-ui font-semibold text-[var(--text-primary)]">
                      Recipients <span className="ml-1 font-normal text-[var(--text-tertiary)] tabular">{people.toLocaleString()}</span>
                    </h3>
                    <div className="relative ml-auto w-full sm:w-64">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-tertiary)]" />
                      <input
                        type="search"
                        aria-label="Search recipients"
                        value={audienceSearch}
                        onChange={(e) => setAudienceSearch(e.target.value)}
                        placeholder="Search recipients"
                        className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] pl-8 pr-3 text-body text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus:shadow-[var(--ring-focus)]"
                      />
                    </div>
                  </div>

                  {loaded.length > 0 && loaded.length < people && (
                    <p className="border-b border-[var(--border-subtle)] px-5 py-2 text-caption text-[var(--text-tertiary)]">
                      Showing and checking {loaded.length} of {people} people. The rest are still in the campaign.
                    </p>
                  )}

                  {/* Gaps the copy will have for some people. */}
                  {gaps.size > 0 && (
                    <div className="space-y-1 border-b border-[var(--border-subtle)] bg-amber-500/[0.05] px-5 py-2.5">
                      {[...gaps.entries()].map(([tag, ids]) => (
                        <div key={tag} className="flex flex-wrap items-center gap-x-2.5 gap-y-1" data-audience-gap>
                          <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
                          <p className="min-w-0 flex-1 text-caption text-[var(--text-primary)]">
                            <span className="font-semibold">{TAG_LABELS[tag] || tag}</span> is empty for {ids.size === 1 ? '1 person' : `${ids.size.toLocaleString()} people`}, so their emails have a gap where it goes.
                          </p>
                          <button
                            type="button"
                            onClick={() => setAudienceOnlyTag(audienceOnlyTag === tag ? null : tag)}
                            className="text-caption font-semibold text-[var(--indigo-text)] hover:underline"
                          >
                            {audienceOnlyTag === tag ? 'Show everyone' : 'Show them'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <ul className="max-h-[480px] overflow-y-auto py-1.5" aria-label="Recipients">
                    {shown.map((c: any) => {
                      const fullName = nameOf(c);
                      const role = [c.job_title, c.company].filter(Boolean).join(' at ');
                      return (
                        <li key={c.id} className="group mx-1.5 flex items-center gap-3 rounded-lg px-3.5 py-2 hover:bg-[var(--bg-hover)] transition-colors">
                          <Avatar name={fullName || c.email} email={c.email} size="lg" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-ui font-medium text-[var(--text-primary)]">{fullName || c.email}</p>
                            <p className="truncate text-caption text-[var(--text-tertiary)]">{role || c.email}</p>
                          </div>
                          {role && <span className="hidden md:block max-w-[220px] truncate text-caption text-[var(--text-tertiary)]">{c.email}</span>}
                          <button
                            type="button"
                            aria-label={`Remove ${fullName || c.email} from the campaign`}
                            title="Remove from campaign"
                            onClick={() => toggleContact(c.id)}
                            className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-rose-500/10 hover:text-rose-600 focus-visible:opacity-100 transition-[opacity,color,background-color]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      );
                    })}
                    {shown.length === 0 && (
                      <li className="px-5 py-8 text-center text-body text-[var(--text-tertiary)]">
                        {loaded.length === 0 ? 'Loading recipients…' : 'No one matches that search.'}
                      </li>
                    )}
                  </ul>
                  <div className="flex items-center gap-3 border-t border-[var(--border-subtle)] px-5 py-2.5">
                    <p className="flex-1 text-caption text-[var(--text-tertiary)]">
                      {people > loaded.length && loaded.length > 0
                        ? `Showing ${loaded.length.toLocaleString()} of ${people.toLocaleString()}. All of them get the campaign.`
                        : ''}
                    </p>
                    <button type="button" onClick={() => { setSelectedContactIds([]); setAudienceOnlyTag(null); }} className="text-caption font-medium text-[var(--text-tertiary)] hover:text-rose-600 dark:hover:text-rose-400">
                      Remove everyone
                    </button>
                  </div>
                </section>
              )}

              <div className="flex justify-between !mt-10">
                <Button variant="secondary" onClick={() => setWizardStep(1)}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Sequence
                </Button>
                <Button onClick={() => setWizardStep(0)}>
                  Sending
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            );
          })()}

          {/* ════════ STEP 4 — Review ════════ */}
          {wizardStep === 3 && (() => {
            const people = selectedContactIds.length;
            const pace = sendPace(campaignForm);
            const dailyCap = Math.max(1, Math.floor(pace.perDay));

            // The day each email lands, counted from a person's first one.
            const daysOf = (s: FlowStep) => (s.delay_days || 0) + (s.delay_hours || 0) / 24 + (s.delay_minutes || 0) / 1440;
            const emailDays: number[] = [];
            steps.reduce((at, s, i) => {
              if (s.step_type === 'delay') return at + daysOf(s);
              const here = i > 0 && steps[i - 1].step_type !== 'delay' ? at + daysOf(s) : at;
              if (s.step_type === 'email') emailDays.push(here);
              return here;
            }, 0);
            const seqDays = emailDays.length ? Math.round(emailDays[emailDays.length - 1]) + 1 : 0;

            // Walk the calendar day by day, follow-ups first, so the
            // estimate respects the waits between emails and the cap.
            const startAt = sendMode === 'schedule' && scheduleAt
              ? parseDatetimeLocalInTimezone(scheduleAt, campaignForm.timezone || 'UTC')
              : new Date();
            const forecast = forecastSends({
              people,
              emailDays,
              dailyCap,
              sendDays: campaignForm.send_days || [],
              closed: campaignForm.blackout_dates || [],
              start: isNaN(startAt.getTime()) ? new Date() : startAt,
            });
            const lastDate = forecast.lastDay >= 0 ? forecast.days[forecast.lastDay].date : null;

            const mailboxCount = senderPoolIds.length || (campaignForm.smtp_account_id ? 1 : 0);
            const sender = previewSender as (SmtpAccount & { from_name?: string | null; label?: string | null }) | null;
            const senderName = sender ? (sender.from_name || (sender.label && sender.label !== sender.email_address ? sender.label : '') || sender.email_address) : 'No mailbox yet';
            const days = (campaignForm.send_days || []).map((d) => DAY_LABELS[DAYS.indexOf(d)]).filter(Boolean);
            const dayText = days.length === 5 && days.join() === 'Mon,Tue,Wed,Thu,Fri' ? 'weekdays' : days.length === 7 ? 'every day' : days.join(', ');
            const tzText = campaignForm.send_in_recipient_timezone ? "each person's time" : (campaignForm.timezone || 'UTC').replace(/_/g, ' ');
            const windowText = `${campaignForm.send_window_start || '09:00'} to ${campaignForm.send_window_end || '17:00'}`;
            // The same list the header counts, so the two never disagree.
            const blockers = WIZARD_ORDER.flatMap((i) => sectionIssues[i].map((issue) => ({ step: i, issue })));
            const faces: any[] = (selectedContactsPreview || []).slice(0, 5);
            const nameOf = (c: any) => [c.first_name, c.last_name].filter(Boolean).join(' ');
            const extras = [
              campaignForm.track_opens !== false && 'Opens tracked',
              campaignForm.track_clicks !== false && 'Clicks tracked',
              campaignForm.include_unsubscribe && 'Unsubscribe link',
              (campaignForm.blackout_dates || []).length > 0 && plural((campaignForm.blackout_dates || []).length, 'closed day', 'closed days'),
            ].filter(Boolean) as string[];

            const startPicker = isLive ? null : (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-body font-medium text-[var(--text-secondary)]">Start</span>
              <div role="radiogroup" aria-label="When to start" className="inline-flex rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] p-0.5">
                {([['now', 'On launch'], ['schedule', 'Later']] as const).map(([v, l]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={sendMode === v}
                    onClick={() => setSendMode(v)}
                    className={cn(
                      'h-8 rounded-md px-3 text-caption font-semibold transition-colors',
                      sendMode === v ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {l}
                  </button>
                ))}
              </div>
              {sendMode === 'schedule' && (
                <input
                  aria-label={`Start date and time (${campaignForm.timezone || 'local'})`}
                  type="datetime-local"
                  value={scheduleAt}
                  min={formatDatetimeLocalInTimezone(new Date(Date.now() + 5 * 60000), campaignForm.timezone || 'UTC')}
                  onChange={(e) => setScheduleAt(e.target.value)}
                  className="h-9 rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] px-2.5 text-strong text-[var(--text-primary)] focus:border-[var(--indigo)] focus:outline-none focus:shadow-[var(--ring-focus)]"
                />
              )}
            </div>
            );
            const saveBtn = isLive ? (
            <Button onClick={handleSave} disabled={liveSaving || liveReview.loading || !campaignForm.name}>
              {liveSaving ? 'Saving…' : 'Review & save'}
            </Button>
            ) : (
            <Button variant="secondary" onClick={handleSave} disabled={createCampaignMutation.isPending || launching}>
              {createCampaignMutation.isPending ? 'Saving…' : 'Save draft'}
            </Button>
            );
            const launchBtn = isLive ? null : (
            <button
              disabled={launching || createCampaignMutation.isPending}
              {...blockedProps(firstBlocker([
                [blockers.length > 0, blockers.length === 1 ? 'Fix the one thing above first' : `Fix the ${blockers.length} things above first`],
                [sendMode === 'schedule' && !scheduleAt, 'Pick when it should start'],
              ]), () => setShowLaunchConfirm(true))}
              className={cn(
                'inline-flex h-9 items-center gap-2 rounded-md px-4 text-strong font-medium transition-colors',
                isReady && !(sendMode === 'schedule' && !scheduleAt)
                  ? 'bg-[var(--indigo)] text-[var(--on-indigo)] hover:bg-[var(--indigo-hover)]'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)] cursor-not-allowed',
              )}
            >
              {launching ? 'Working…' : sendMode === 'schedule' ? 'Schedule campaign' : 'Launch campaign'}
            </button>
            );
            const sendingDays = forecast.days
              .map((day, i) => ({ ...day, i }))
              .filter((day) => day.first + day.followUps > 0);
            const planShown = sendingDays.slice(0, 12);
            const facts: { label: string; value: string; sub?: string; step: number }[] = [
              { label: 'Emails', value: emailSteps.length ? `${emailSteps.length} over ${seqDays} day${seqDays === 1 ? '' : 's'}` : 'None yet', sub: campaignForm.stop_on_reply !== false ? 'Stops when someone replies' : 'Keeps going after a reply', step: 1 },
              { label: 'From', value: mailboxCount > 1 ? `${mailboxCount} mailboxes` : sender ? senderName : 'Not set', sub: sender?.email_address, step: 0 },
              { label: 'When', value: dayText ? dayText[0].toUpperCase() + dayText.slice(1) : 'No days picked', sub: `${windowText}, ${tzText}`, step: 0 },
              { label: 'Pace', value: `Up to ${dailyCap.toLocaleString()} a day`, sub: `${campaignForm.delay_between_emails_min ?? 50} to ${campaignForm.delay_between_emails_max ?? 200} seconds apart`, step: 0 },
            ];

            return (
              <div className="mx-auto max-w-6xl space-y-6">
                <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)] xl:gap-10">
                  {/* The decision, and the facts it rests on, kept in reach. */}
                  <aside className="space-y-5 rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[0_1px_2px_rgba(16,18,24,0.04),0_12px_32px_-16px_rgba(16,18,24,0.14)] lg:sticky lg:top-0" data-review-summary>
                    <div>
                      <p className="truncate text-caption text-[var(--text-tertiary)]">{campaignForm.name || 'Untitled campaign'}</p>
                      <button type="button" onClick={() => setWizardStep(2)} className="mt-3 flex items-center" aria-label="Edit who gets this">
                        {people > 0 ? (
                          <span className="flex -space-x-1" aria-hidden>
                            {faces.map((c) => (
                              <Avatar key={c.id} name={nameOf(c) || c.email} email={c.email} size="lg" className="ring-[3px] ring-[var(--bg-surface)]" />
                            ))}
                            {people > faces.length && (
                              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-micro font-semibold text-[var(--text-secondary)] ring-[3px] ring-[var(--bg-surface)] tabular">
                                +{(people - faces.length) > 999 ? `${Math.round((people - faces.length) / 100) / 10}k` : people - faces.length}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="flex h-9 w-9 items-center justify-center rounded-full border-2 border-dashed border-[var(--border-default)] text-[var(--text-tertiary)]">
                            <Users className="h-4 w-4" strokeWidth={1.6} />
                          </span>
                        )}
                      </button>
                      <h2 className="mt-3 text-[1.35rem] leading-[1.25] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                        {people > 0 ? <>{people.toLocaleString()} {people === 1 ? 'person gets' : 'people get'} </> : 'Nobody gets '}
                        {emailSteps.length === 0 ? 'any emails yet' : plural(emailSteps.length, 'email', 'emails')}.
                      </h2>
                      {lastDate && (
                        <p className="mt-1 text-body text-[var(--text-secondary)]">
                          {forecast.lastDay === 0 ? 'All out on the first day.' : <>Done around <span className="font-medium text-[var(--text-primary)]">{fmtDay(lastDate)}</span>{emailSteps.length > 1 ? ', if nobody replies.' : '.'}</>}
                        </p>
                      )}
                    </div>

                    <dl className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
                      {facts.map((f) => (
                        <div key={f.label}>
                          <button type="button" onClick={() => setWizardStep(f.step)} className="group flex w-full items-start gap-3 py-2.5 text-left">
                            <dt className="w-14 flex-shrink-0 pt-px text-caption text-[var(--text-tertiary)]">{f.label}</dt>
                            <dd className="min-w-0 flex-1">
                              <span className="block truncate text-body font-medium text-[var(--text-primary)] group-hover:text-[var(--indigo-text)]">{f.value}</span>
                              {f.sub && <span className="block truncate text-caption text-[var(--text-tertiary)]">{f.sub}</span>}
                            </dd>
                            <Pencil className="mt-1 h-3 w-3 flex-shrink-0 text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100" aria-hidden />
                          </button>
                        </div>
                      ))}
                    </dl>
                    {extras.length > 0 && (
                      <p className="-mt-2 text-caption leading-relaxed text-[var(--text-tertiary)]">{extras.join(', ')}.</p>
                    )}

                    {blockers.length > 0 && (
                      <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-3.5 py-3">
                        <p className="text-body font-semibold text-amber-800 dark:text-amber-300">
                          {blockers.length === 1 ? 'One thing to fix first' : `${blockers.length} things to fix first`}
                        </p>
                        <ul className="mt-1 space-y-0.5">
                          {blockers.map((b) => (
                            <li key={b.issue}>
                              <button
                                type="button"
                                onClick={() => (b.issue === 'Campaign name' ? focusName() : setWizardStep(b.step))}
                                className="group inline-flex items-center gap-1 text-left text-body text-[var(--text-primary)] hover:text-[var(--indigo-text)]"
                              >
                                {b.issue === 'Campaign name' ? 'Give the campaign a name' : b.issue}
                                <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-[var(--text-tertiary)] group-hover:text-[var(--indigo-text)]" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                      {startPicker}
                      <div className="flex flex-col-reverse gap-2 [&>button]:w-full [&>button]:justify-center">
                        {saveBtn}
                        {launchBtn}
                      </div>
                    </div>
                  </aside>

                  <div className="min-w-0 space-y-10">
                    {/* The memorable part: the whole sequence, written out for one
                        real person on the list, rendered by the send path. */}
                    <ContactPreviewPanel
                      className=""
                      campaignId={isEdit ? id! : null}
                      audience={selectedContactsPreview}
                      draft={previewDraft}
                      timing={emailDays.map((d, i) => ({ day: Math.round(d) + 1, gap: i > 0 ? Math.round(d - emailDays[i - 1]) : 0 }))}
                      stopOnReply={campaignForm.stop_on_reply !== false}
                    />

                    {/* When it all goes out, day by day. */}
                    {planShown.length > 0 && (
                      <section data-review-plan>
                        <h2 className="text-ui font-semibold text-[var(--text-primary)]">When it goes out</h2>
                        <p className="mt-0.5 text-caption text-[var(--text-tertiary)]">
                          Up to {dailyCap.toLocaleString()} a day, follow-ups first. Assumes nobody replies, so this is the longest it takes.
                        </p>
                        <ol className="mt-4">
                          {planShown.map((day, k) => {
                            const quiet = k > 0 ? day.i - planShown[k - 1].i - 1 : 0;
                            return (
                              <li key={day.i}>
                                {quiet > 0 && (
                                  <p className="ml-[0.3rem] border-l-2 border-dashed border-[var(--border-subtle)] py-1.5 pl-[1.4rem] text-caption text-[var(--text-tertiary)]">
                                    {quiet === 1 ? 'A day with nothing going out' : `${quiet} days with nothing going out`}
                                  </p>
                                )}
                                <div className="flex items-baseline gap-4 py-1.5">
                                  <span className="relative top-[-1px] h-2.5 w-2.5 flex-shrink-0 rounded-full bg-[var(--indigo)]" aria-hidden />
                                  <span className="w-28 flex-shrink-0 text-body font-medium text-[var(--text-primary)] tabular">{fmtDay(day.date)}</span>
                                  <span className="min-w-0 text-body text-[var(--text-secondary)]">
                                    {day.byStep.map((n, s) => (n ? `${n.toLocaleString()} get ${s === 0 ? 'the first email' : emailSteps.length === 2 ? 'the follow-up' : `follow-up ${s}`}` : null)).filter(Boolean).join(', ')}
                                  </span>
                                </div>
                              </li>
                            );
                          })}
                        </ol>
                        {sendingDays.length > planShown.length && lastDate && (
                          <p className="mt-2 text-caption text-[var(--text-tertiary)]">
                            Then {sendingDays.length - planShown.length} more sending days, the last around {fmtDay(lastDate)}.
                          </p>
                        )}
                        {!forecast.done && (
                          <p className="mt-2 text-caption text-amber-700 dark:text-amber-300">Some emails never go out with these send days. Pick at least one day in Sending.</p>
                        )}
                      </section>
                    )}
                  </div>
                </div>

                <div className="flex justify-start">
                  <Button variant="secondary" onClick={() => setWizardStep(0)}>
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Sending
                  </Button>
                </div>

                {/* Paused mid-launch: the copy asks for things some of these
                    contacts can't answer. Advice, not a gate — the launch is
                    one click away, it just isn't a click made blind. */}
                <Modal
                  isOpen={!!pendingAudit}
                  onClose={() => setPendingAudit(null)}
                  title="Worth a look before this goes out"
                  description="Nothing here blocks the launch — it just isn’t worth finding out afterwards."
                  size="lg"
                  footer={
                    <div className="flex items-center justify-between w-full gap-2">
                      <button
                        onClick={() => { setPendingAudit(null); setShowLaunchConfirm(false); setWizardStep(1); }}
                        className="text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                      >
                        Go back and edit the sequence
                      </button>
                      <div className="flex gap-2">
                        <Button variant="secondary" onClick={() => setPendingAudit(null)}>Cancel</Button>
                        <Button
                          onClick={() => pendingAudit && finishLaunch(pendingAudit.campaignId, pendingAudit.scheduledIso)}
                          disabled={launching}
                        >
                          {launching ? 'Working…' : 'Launch anyway'}
                        </Button>
                      </div>
                    </div>
                  }
                >
                  {pendingAudit && (
                    <div className="space-y-3">
                      {countGaps(pendingAudit.audit) > 0 && (
                        <p className="text-body text-[var(--text-secondary)] leading-relaxed">
                          Give a tag a fallback — <code className="text-[var(--text-primary)]">{'{{first_name | there}}'}</code> —
                          and contacts without a value get the fallback instead of a blank.
                        </p>
                      )}
                      <PersonalizationPanel audit={pendingAudit.audit} emptyHint={false} />
                      {campaignForm.send_in_recipient_timezone && (
                        <TimezoneCoverageNote coverage={pendingAudit.audit.timezone_coverage} />
                      )}
                    </div>
                  )}
                </Modal>

                <Modal isOpen={showLaunchConfirm} onClose={() => setShowLaunchConfirm(false)} title={sendMode === 'schedule' ? 'Ready to schedule?' : 'Ready to launch?'}>
                  <div className="space-y-5">
                    <p className="text-copy text-[var(--text-secondary)]">
                      <strong className="font-semibold text-[var(--text-primary)]">{campaignForm.name}</strong>
                      {sendMode === 'schedule'
                        ? <> starts <strong className="font-semibold text-[var(--text-primary)]">{scheduleAt ? `${fmtDay(new Date(scheduleAt))} at ${scheduleAt.slice(11, 16)}` : '-'}</strong>, going to </>
                        : <> starts going out <strong className="font-semibold text-[var(--text-primary)]">as soon as you confirm</strong>, to </>}
                      <strong className="font-semibold text-[var(--text-primary)]">{plural(selectedContactIds.length, 'person', 'people')}</strong>,{' '}
                      {plural(emailSteps.length, 'email')} each.
                    </p>
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-y border-[var(--border-subtle)] py-4" data-launch-facts>
                      {([
                        ['Sending hours', `${windowText}, ${tzText}`],
                        ['Daily limit', campaignForm.daily_limit ? `${campaignForm.daily_limit.toLocaleString()} a day` : 'No cap'],
                        ['Replies', campaignForm.stop_on_reply !== false ? 'Stop the follow-ups' : 'Keep sending'],
                        ['Done around', lastDate ? fmtDay(lastDate) : forecast.done ? '-' : 'Never, with these days'],
                      ] as const).map(([k, v]) => (
                        <div key={k} className="min-w-0">
                          <dt className="text-caption text-[var(--text-tertiary)]">{k}</dt>
                          <dd className="mt-0.5 text-ui font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">{v}</dd>
                        </div>
                      ))}
                    </dl>
                    {/* The last thing seen before the emails start going out.
                        Renders nothing when everything checks out, so it only
                        ever appears when there is genuinely something to say. */}
                    <div className="rounded-obj border border-[var(--border-subtle)] p-4">
                      <SendLightsPicker
                        value={(campaignForm.send_lights as SendLight[] | undefined) ?? [...SEND_LIGHTS]}
                        onChange={(next) => setCampaignForm({ ...campaignForm, send_lights: next })}
                        contactIds={selectedContactIds}
                        onWillSend={setLaunchWillSend}
                      />
                    </div>
                    <ReadinessSummary />
                    <div className="flex items-center justify-end gap-2 pt-2">
                      {launchWillSend === 0 && (
                        <p className="mr-auto text-caption text-amber-700 dark:text-amber-300" data-launch-nobody>
                          Nobody would be emailed with these lights.
                        </p>
                      )}
                      <Button variant="secondary" onClick={() => setShowLaunchConfirm(false)}>Cancel</Button>
                      <Button onClick={() => handleSaveAndLaunch()} disabled={launching || launchWillSend === 0}>
                        {launching ? 'Working…' : sendMode === 'schedule' ? 'Confirm & schedule' : 'Confirm & launch'}
                      </Button>
                    </div>
                  </div>
                </Modal>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Contact selection modal */}
      <AddPeopleDialog
        isOpen={showContactModal}
        onClose={() => setShowContactModal(false)}
        alreadyIn={selectedContactIds}
        lists={allLists || []}
        addingListId={addingListId}
        onAddList={addListContacts}
        onAdd={(ids) => {
          setSelectedContactIds((prev) => Array.from(new Set([...prev, ...ids])));
          toast.success(`Added ${plural(ids.length, 'person', 'people')}`);
        }}
      />

      {/* AI generation modal */}
      <Modal
        isOpen={showAiModal}
        onClose={() => setShowAiModal(false)}
        title="Generate email with AI"
        description="Relay will write the subject and body for you"
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowAiModal(false)}>Cancel</Button>
            <Button
              disabled={!aiGoal || aiGenerating}
              onClick={handleGenerateEmail}
            >
              {aiGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {aiGenerating ? 'Generating…' : 'Generate email'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label={<>What's the goal? <span className="text-rose-600 dark:text-rose-400">*</span></>}>
            <input
              type="text"
              value={aiGoal}
              onChange={(e) => setAiGoal(e.target.value)}
              placeholder="e.g. Book a demo call, introduce our product…"
              className={inputCls}
            />
          </Field>
          <Field label="Product / Service">
            <input
              type="text"
              value={aiProduct}
              onChange={(e) => setAiProduct(e.target.value)}
              placeholder="e.g. Sincerely email automation"
              className={inputCls}
            />
          </Field>
          <Field label="Tone">
            <div className="grid grid-cols-3 gap-2">
              {TONE_OPTIONS.map((t) => (
                <button
                  key={t.value}
                  onClick={() => setAiTone(t.value)}
                  className={cn(
                    'p-2.5 rounded-lg border text-center transition-all',
                    aiTone === t.value
                      ? 'border-violet-500/40 bg-violet-500/10 shadow-[0_0_0_1px_rgba(110,78,142,0.15)]'
                      : 'border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]'
                  )}
                >
                  <div className="text-title mb-1">{t.icon}</div>
                  <p className={cn(
                    'text-body font-semibold',
                    aiTone === t.value ? 'text-violet-700 dark:text-violet-400' : 'text-[var(--text-primary)]'
                  )}>{t.label}</p>
                  <p className="text-micro text-[var(--text-tertiary)] mt-0.5 leading-tight">{t.description}</p>
                </button>
              ))}
            </div>
          </Field>
        </div>
      </Modal>

      {/* Template picker */}
      <Modal
        isOpen={showTemplatePicker}
        onClose={() => setShowTemplatePicker(false)}
        title="Apply sequence template"
        description="This will replace your current sequence steps."
        size="xl"
      >
        {sequenceTemplates.length === 0 ? (
          <div className="text-center py-12">
            <Layers className="h-10 w-10 mx-auto text-[var(--text-tertiary)] mb-2" strokeWidth={1.5} />
            <p className="text-strong text-[var(--text-secondary)] mb-1">No sequence templates yet</p>
            <Link to="/templates" className="text-caption text-[var(--indigo-text)] hover:underline font-semibold">
              Create your first template →
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {sequenceTemplates.map((t) => (
              <button
                key={t.id}
                onClick={() => loadTemplate(t.id)}
                className="text-left p-4 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--indigo-subtle)] hover:bg-[var(--indigo-subtle)] transition-all group"
              >
                <div className="flex items-start justify-between gap-2 mb-1">
                  <h3 className="text-strong font-semibold text-[var(--text-primary)] group-hover:text-[var(--indigo-text)] transition-colors flex-1 min-w-0 truncate">
                    {t.name}
                  </h3>
                  {t.is_preset && (
                    <span className="px-1.5 py-0.5 rounded text-micro font-bold bg-[var(--indigo-subtle)] text-[var(--indigo-text)] flex-shrink-0">
                      Preset
                    </span>
                  )}
                </div>
                {t.description && <p className="text-caption text-[var(--text-secondary)] mt-1 line-clamp-2 leading-snug">{t.description}</p>}
                <div className="flex items-center gap-3 mt-2.5 text-micro text-[var(--text-tertiary)]">
                  <span className="flex items-center gap-1">
                    <Mail className="h-2.5 w-2.5" />
                    {(t.steps as any[])?.length || 0} steps
                  </span>
                  {t.category && (
                    <>
                      <span className="text-[var(--text-tertiary)]">·</span>
                      <span>{t.category}</span>
                    </>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </Modal>

      <WriteWithRelay
        isOpen={showWriter}
        onClose={() => setShowWriter(false)}
        lists={(allLists || []) as any}
        defaultListId={writerListId}
        hasSteps={emailSteps.length > 0}
        onWritten={applyWritten}
      />

      {/* The readiness summary further up this page is information; this is
          the decision. It only appears because the server refused. */}
      {emptyAudience && (
        <Modal
          isOpen
          onClose={() => setEmptyAudience(null)}
          title={emptyAudience.advice.title}
        >
          <div className="space-y-4" data-empty-audience>
            <p className="text-strong text-[var(--text-secondary)] leading-relaxed">{emptyAudience.advice.body}</p>
            <p className="text-caption text-[var(--text-tertiary)]">The campaign is saved as a draft. Nothing has been sent.</p>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <Button variant="secondary" onClick={() => { setEmptyAudience(null); setWizardStep(2); }}>
                Back to audience
              </Button>
              {emptyAudience.advice.widenTo && (
                <Button
                  disabled={launching}
                  onClick={() => {
                    const next = emptyAudience.advice.widenTo as SendLight[];
                    setCampaignForm({ ...campaignForm, send_lights: next });
                    setEmptyAudience(null);
                    handleSaveAndLaunch({ send_lights: next });
                  }}
                >
                  {launching ? 'Working…' : `Include Unsure (${emptyAudience.advice.widenGains.toLocaleString()}) and launch`}
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}

      {launchRefusal && (
        <PreflightDialog
          refusal={launchRefusal}
          campaignName={campaignForm.name}
          busy={launching}
          onClose={() => { setLaunchRefusal(null); setShowLaunchConfirm(false); setPendingAudit(null); }}
          onProceed={() => {
            const pendingLaunch = launchRefusal;
            setLaunchRefusal(null);
            finishLaunch(pendingLaunch.campaignId, pendingLaunch.scheduledIso, true);
          }}
        />
      )}

      <LaunchMoment
        open={!!launched}
        mode={launched?.mode ?? 'now'}
        campaignName={launched?.name ?? ''}
        recipients={launched?.recipients ?? []}
        total={launched?.total ?? 0}
        emailsPerPerson={launched?.emailsPerPerson ?? 0}
        firstSendLabel={launched?.firstSendLabel ?? ''}
        fromLabel={launched?.fromLabel ?? ''}
        onOpenCampaign={() => launched && navigate(`/campaigns/${launched.campaignId}`)}
        onBackToCampaigns={() => navigate('/campaigns')}
      />
    </div>
  );
}

/* ─── Sub-components ───────────────────────────────────────────── */


/* ─── Settings for one email ──────────────────────────────────── */

/**
 * Everything about an email that is not its words, as one panel of rows:
 * whether it skips people who replied, an optional A/B version, and a test
 * send. Version B stays out of sight until it is switched on, and the body's
 * version B is written in the same editor as the email itself.
 */
function StepOptions({
  skipIfReplied, onSkipIfReplied, subject, subjectB, onSubjectB, showSubject, bodyB, onBodyB, testSend,
}: {
  skipIfReplied: boolean;
  onSkipIfReplied: (v: boolean) => void;
  subject: string;
  subjectB: string;
  onSubjectB: (v: string) => void;
  /** Follow-ups sent as replies have no subject of their own to test. */
  showSubject: boolean;
  bodyB: string;
  onBodyB: (v: string) => void;
  testSend: React.ReactNode;
}) {
  const [testing, setTesting] = useState<{ subject: boolean; body: boolean }>({
    subject: !!subjectB, body: !!bodyB.replace(/<[^>]*>/g, '').trim(),
  });
  const skipId = useId();
  const setTest = (part: 'subject' | 'body', on: boolean) => {
    setTesting((t) => ({ ...t, [part]: on }));
    // Off means off: a hidden version B must not keep sending to half the list.
    if (!on) (part === 'subject' ? onSubjectB : onBodyB)('');
  };
  const anyTest = (showSubject && testing.subject) || testing.body;

  return (
    <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]" data-step-options>
      {/* Skip if replied */}
      <div className="flex items-start justify-between gap-4 px-4 py-3.5">
        <div className="min-w-0">
          <p id={skipId} className="text-body font-medium text-[var(--text-primary)]">Skip anyone who has replied</p>
          <p className="mt-0.5 text-caption text-[var(--text-tertiary)] leading-snug">Once someone replies, they do not get this email.</p>
        </div>
        <Toggle checked={skipIfReplied} onChange={onSkipIfReplied} aria-labelledby={skipId} className="mt-0.5" />
      </div>

      {/* A/B test */}
      <div className="px-4 py-3.5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2.5">
          <div className="min-w-0 flex-1 basis-48">
            <p className="text-body font-medium text-[var(--text-primary)]">A/B test</p>
            <p className="mt-0.5 text-caption text-[var(--text-tertiary)] leading-snug">
              {anyTest ? 'Half your contacts get version A, half get version B.' : 'Try a second version on half your contacts.'}
            </p>
          </div>
          <div className="flex flex-shrink-0 gap-1.5" role="group" aria-label="What to test">
            {(showSubject ? (['subject', 'body'] as const) : (['body'] as const)).map((part) => (
              <button
                key={part}
                type="button"
                aria-pressed={testing[part]}
                onClick={() => setTest(part, !testing[part])}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-caption font-medium transition-colors',
                  testing[part]
                    ? 'border-[var(--indigo)] bg-[var(--indigo-subtle)] text-[var(--indigo-text)]'
                    : 'border-[var(--border-control)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-control-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                {testing[part] ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {part === 'subject' ? 'Subject' : 'Body'}
              </button>
            ))}
          </div>
        </div>

        {showSubject && testing.subject && (
          <div className="mt-3.5 space-y-2">
            <VersionLabel letter="A" text={subject || 'Your subject above'} />
            <div className="flex items-center gap-2.5">
              <VersionBadge letter="B" />
              <input
                type="text"
                value={subjectB}
                onChange={(e) => onSubjectB(e.target.value)}
                placeholder="Another subject line to try"
                aria-label="Version B subject"
                autoFocus={!subjectB}
                className="input-field h-9 flex-1 min-w-0 text-body"
              />
            </div>
          </div>
        )}

        {testing.body && (
          <div className="mt-3.5 space-y-2">
            <div className="flex items-center gap-2.5">
              <VersionBadge letter="B" />
              <span className="text-caption text-[var(--text-secondary)]">Body &middot; <span className="text-[var(--text-tertiary)]">version A is the email above</span></span>
            </div>
            <RichTextEditor
              initialContent={bodyB}
              onChange={(html) => onBodyB(html)}
              placeholder="Write the second version…"
              minHeight="140px"
            />
          </div>
        )}
      </div>

      {/* Send a test */}
      <div className="px-4 py-3.5">
        <p className="text-body font-medium text-[var(--text-primary)]">Send a test</p>
        <p className="mt-0.5 mb-2.5 text-caption text-[var(--text-tertiary)] leading-snug">
          Contact details are sample data. Your name and signature are real.
        </p>
        {testSend}
      </div>
    </section>
  );
}

function VersionBadge({ letter }: { letter: 'A' | 'B' }) {
  return (
    <span className={cn(
      'flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-micro font-semibold',
      letter === 'A' ? 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]' : 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)]',
    )}>
      {letter}
    </span>
  );
}

function VersionLabel({ letter, text }: { letter: 'A' | 'B'; text: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <VersionBadge letter={letter} />
      <span className="min-w-0 truncate text-body text-[var(--text-secondary)]">{text}</span>
    </div>
  );
}

/* ─── Capacity chart ─────────────────────────────────────────── */

interface ForecastDay { date: Date; first: number; followUps: number; open: boolean; byStep: number[] }
interface Forecast { days: ForecastDay[]; lastDay: number; done: boolean }

/**
 * When the first emails go out, in words: "today from 09:00, London time",
 * "on Mon 14 Dec from 09:00, London time", or for a scheduled start the
 * wall time picked ("Mon 14 Dec at 10:30, London time").
 */
function firstSendLabel(form: { send_days?: string[]; send_window_start?: string | null; send_window_end?: string | null; timezone?: string | null; send_in_recipient_timezone?: boolean }, scheduledWall: string | null): string {
  const tz = form.send_in_recipient_timezone ? "in each person's time" : `${(form.timezone || 'UTC').split('/').pop()!.replace(/_/g, ' ')} time`;
  const start = form.send_window_start || '09:00';
  if (scheduledWall) {
    const [d, t] = scheduledWall.split('T');
    const [y, m, day] = d.split('-').map(Number);
    return `${fmtDay(new Date(y, m - 1, day, 12))} at ${t}, ${tz}`;
  }
  const days = form.send_days || [];
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  for (let i = 0; i < 8; i++) {
    const d = new Date(now);
    d.setDate(now.getDate() + i);
    if (!days.includes(DAYS[(d.getDay() + 6) % 7])) continue;
    if (i === 0) {
      if (hhmm >= (form.send_window_end || '17:00')) continue;
      return hhmm >= start ? `today, starting now (${tz})` : `today from ${start}, ${tz}`;
    }
    return `${i === 1 ? 'tomorrow' : `on ${fmtDay(d)}`} from ${start}, ${tz}`;
  }
  return 'once you pick a sending day';
}

/** "Mon 15 Dec", in the viewer's locale. */
function fmtDay(d: Date) {
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * When every email goes out, walked day by day. Each person gets email 1,
 * then each later email once its wait has passed; a day sends no more than
 * the cap, follow-ups first, and only on send days that are not closed.
 * Replies are not modelled, so this is the longest it can take.
 */
function forecastSends({ people, emailDays, dailyCap, sendDays, closed, start }: {
  people: number;
  emailDays: number[];
  dailyCap: number;
  sendDays: string[];
  closed: string[];
  start: Date;
}): Forecast {
  const days: ForecastDay[] = [];
  if (people <= 0 || emailDays.length === 0) return { days, lastDay: -1, done: true };
  // waiting[s]: [day it is due, how many] in due order, for email s.
  const waiting: Array<Array<[number, number]>> = emailDays.map(() => []);
  waiting[0].push([0, people]);
  let left = people * emailDays.length;
  let lastDay = -1;
  const closedSet = new Set(closed);
  for (let d = 0; left > 0 && d < 730; d++) {
    const date = new Date(start);
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() + d);
    const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const open = sendDays.includes(DAYS[(date.getDay() + 6) % 7]) && !closedSet.has(iso);
    let cap = open ? dailyCap : 0;
    let first = 0;
    let followUps = 0;
    const byStep = emailDays.map(() => 0);
    for (let s = emailDays.length - 1; s >= 0 && cap > 0; s--) {
      const q = waiting[s];
      while (q.length > 0 && q[0][0] <= d && cap > 0) {
        const n = Math.min(cap, q[0][1]);
        cap -= n;
        left -= n;
        q[0][1] -= n;
        if (q[0][1] === 0) q.shift();
        if (s === 0) first += n; else followUps += n;
        byStep[s] += n;
        if (s + 1 < emailDays.length) {
          const due = d + Math.max(1, Math.round(emailDays[s + 1] - emailDays[s]));
          const next = waiting[s + 1];
          const tail = next[next.length - 1];
          if (tail && tail[0] === due) tail[1] += n; else next.push([due, n]);
        }
      }
    }
    if (first + followUps > 0) lastDay = d;
    days.push({ date, first, followUps, open, byStep });
  }
  return { days, lastDay, done: left === 0 };
}

/** A mailbox a campaign can send from, and what {{signature}} becomes for it. */
interface Signer {
  id: string;
  name: string;
  email: string;
  signature: string | null;
  /** Its own signature, the Settings default, or nothing at all. */
  source: 'own' | 'default' | 'none';
  /** Which campaign emails it signs on its own (its "add it to" setting). */
  use: SignatureUse;
}

/* ─── Recipient Preview ──────────────────────────────────────── */

function RecipientPreview({ subject, bodyHtml, signers = [], kind = 'new', people = [] }: {
  subject: string;
  bodyHtml: string;
  /** A new email or a reply in the thread: decides whether it is signed on its own. */
  kind?: 'new' | 'reply';
  /** The mailboxes this email can leave from, each with its signature. */
  signers?: Signer[];
  /** The audience so far. Empty means sample data. */
  people?: any[];
}) {
  // Was a third renderer with its own sample names and its own idea of what
  // a tag meant — it showed `[pain_point]` where the sender shipped raw
  // braces. Both now run the one renderer in `shared`, so this preview is
  // the email, not an impression of it.
  //
  // And it renders as someone who is actually getting it. A made-up Alex
  // Morgan has every field filled in; the real audience does not, and the
  // only way to see "Hi ," before it ships is to read it as them.
  const [variation, setVariation] = useState(0);
  const [who, setWho] = useState(0);
  const person = people.length > 0 ? people[who % people.length] : null;
  const seed = `preview-${person?.id ?? 'sample'}-${variation}`;
  // Which mailbox it is sent from: a rotating campaign can be read as each
  // of them, signature and all - {{signature}} is filled as a send fills it.
  const [fromIdx, setFromIdx] = useState(0);
  const signer = signers.length > 0 ? signers[fromIdx % signers.length] : null;
  const fromName = signer?.name || PLACEHOLDER.senderName;
  const fromEmail = signer?.email || PLACEHOLDER.senderEmail;
  const sender = { ...SAMPLE_PREVIEW_SENDER, email: fromEmail, signature: signer?.signature || null };
  // Signed on its own exactly as the send signs it: the copy's own
  // {{signature}} if it has one, else the mailbox's "add it to" setting.
  const signedBody = signer?.signature ? withAutoSignature(bodyHtml || '', signer.use, kind) : (bodyHtml || '');
  const previewHtml = previewPersonalization(signedBody, { spinSeed: seed, contact: person ?? undefined, sender });
  // Mailboxes that would send this unsigned: no signature of their own and
  // no Settings default. Said out loud, because it is otherwise invisible
  // until somebody reads their sent folder.
  const unsigned = signers.filter((s) => s.source === 'none');
  const previewSubject = previewPersonalization(subject || '', { spinSeed: seed, contact: person ?? undefined });
  const variants = Math.max(countSpinVariants(subject || ''), countSpinVariants(bodyHtml || ''));
  const personName = person
    ? [person.first_name, person.last_name].filter(Boolean).join(' ') || person.email
    : PLACEHOLDER.contactName;
  const blanks = person ? blankTagsFor(`${subject}\n${bodyHtml}`, person) : [];

  // How many of the audience would get a blank somewhere - the number that
  // decides whether a fallback is worth writing.
  const blankShare = useMemo(() => {
    if (people.length === 0) return 0;
    const text = `${subject}\n${bodyHtml}`;
    return people.filter((p) => blankTagsFor(text, p).length > 0).length;
  }, [people, subject, bodyHtml]);

  const step = (d: number) => setWho((w) => (w + d + people.length) % people.length);

  // Where they read it. The inbox row comes first in every view: sender,
  // subject and the first words are what decide whether it is opened.
  const [client, setClient] = useState<'gmail' | 'outlook' | 'phone'>('gmail');
  const preheader = previewHtml.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
  const font = client === 'outlook' ? "'Segoe UI',Calibri,Arial,sans-serif" : "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif";
  const phone = client === 'phone';
  const fontDecl = `font-family:${font};`;
  const clientFont = client === 'outlook' ? "font-['Segoe_UI',Calibri,Arial,sans-serif]" : 'font-sans';

  // The email's own height, measured once it has laid out (and again when a
  // late image arrives), so the preview shows all of it.
  const FRAME_MAX = 640;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [frameHeight, setFrameHeight] = useState(220);
  const fitFrame = useCallback(() => {
    const doc = frameRef.current?.contentDocument;
    if (!doc?.documentElement) return;
    const h = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight || 0);
    if (h > 0) setFrameHeight(h + 2);
    doc.querySelectorAll('img').forEach((img) => {
      if (!img.complete) img.addEventListener('load', () => fitFrame(), { once: true });
    });
  }, []);
  useEffect(() => { fitFrame(); }, [previewHtml, client, fitFrame]);

  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden" data-preview-client={client}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)]">
        <Eye className="h-3 w-3 text-[var(--indigo-text)]" />
        <span className="text-micro font-bold text-[var(--text-secondary)]">
          {person ? 'As they will see it' : 'Inbox preview'}
        </span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
          <span className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5" role="tablist" aria-label="Preview in">
            {(['gmail', 'outlook', 'phone'] as const).map((c) => (
              <button
                key={c}
                role="tab"
                aria-selected={client === c}
                onClick={() => setClient(c)}
                className={cn('rounded px-1.5 py-0.5 text-micro font-medium', client === c ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]')}
              >
                {c === 'gmail' ? 'Gmail' : c === 'outlook' ? 'Outlook' : 'Phone'}
              </button>
            ))}
          </span>
          {signers.length > 1 && (
            <span className="inline-flex items-center gap-0.5" data-preview-from title="This campaign rotates between mailboxes; each signs with its own signature">
              <button onClick={() => setFromIdx((i) => (i - 1 + signers.length) % signers.length)} className="icon-btn h-5 w-5" aria-label="Previous sender">
                <ChevronLeft className="h-3 w-3" />
              </button>
              <span className="text-micro tabular text-[var(--text-tertiary)]">
                sender {(fromIdx % signers.length) + 1} of {signers.length}
              </span>
              <button onClick={() => setFromIdx((i) => (i + 1) % signers.length)} className="icon-btn h-5 w-5" aria-label="Next sender">
                <ChevronRight className="h-3 w-3" />
              </button>
            </span>
          )}
          {variants > 1 && (
            <button
              onClick={() => setVariation((v) => v + 1)}
              className="text-micro text-[var(--indigo-text)] hover:underline"
              title={`Spintax makes ${variants.toLocaleString()} wordings of this email`}
            >
              {variants.toLocaleString()} wordings — another
            </button>
          )}
          {people.length > 1 ? (
            <span className="inline-flex items-center gap-0.5" data-preview-person>
              <button onClick={() => step(-1)} className="icon-btn h-5 w-5" title="Previous person" aria-label="Previous person">
                <ChevronLeft className="h-3 w-3" />
              </button>
              <span className="text-micro tabular text-[var(--text-tertiary)]">
                {(who % people.length) + 1} of {people.length.toLocaleString()}
              </span>
              <button onClick={() => step(1)} className="icon-btn h-5 w-5" title="Next person" aria-label="Next person">
                <ChevronRight className="h-3 w-3" />
              </button>
            </span>
          ) : !person && (
            <span className="text-micro text-[var(--text-tertiary)] whitespace-nowrap">sample contact</span>
          )}
        </div>
      </div>

      {/* The row in their inbox, before they open it. */}
      <div className={cn('mx-auto bg-gray-50 text-gray-900 border-b border-gray-200', clientFont, phone ? 'max-w-[360px] px-3 py-2' : 'px-3.5 py-2')} data-preview-row>
        {phone ? (
          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-body font-bold">{fromName}</span>
              <span className="flex-shrink-0 text-micro text-gray-500">9:41</span>
            </div>
            <div className="truncate text-caption font-semibold">{previewSubject || '(no subject)'}</div>
            <div className="line-clamp-2 text-caption text-gray-500">{preheader}</div>
          </div>
        ) : (
          <div className="flex items-center gap-3 text-caption">
            <span className="w-24 flex-shrink-0 truncate font-bold">{fromName}</span>
            <span className="min-w-0 flex-1 truncate">
              <span className="font-bold">{previewSubject || '(no subject)'}</span>
              <span className="text-gray-500"> - {preheader}</span>
            </span>
            <span className="flex-shrink-0 text-micro font-bold">9:41</span>
          </div>
        )}
      </div>

      <div className={cn('mx-auto bg-white text-gray-900 px-3.5 py-2.5 border-b border-gray-200', clientFont, phone && 'max-w-[360px]')}>
        <p className={cn('font-semibold text-gray-900 mb-1.5 leading-snug', client === 'outlook' ? 'text-heading' : 'text-strong')}>{previewSubject}</p>
        <div className="flex items-center gap-2">
          <Avatar name={fromName || fromEmail} email={fromEmail} size="sm" />
          <div className="flex-1 min-w-0">
            <div className="text-caption text-gray-900 truncate">
              <span className="font-semibold">{fromName}</span>{' '}
              <span className="text-gray-500">&lt;{fromEmail}&gt;</span>
            </div>
            <div className="text-micro text-gray-500 truncate">to {personName}{person?.company ? ` · ${person.company}` : ''} — now</div>
          </div>
        </div>
      </div>

      <iframe
        srcDoc={`<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank"><style>
          html,body{margin:0;padding:14px;background:#fff;color:#111;
            ${fontDecl}
            font-size:${phone ? '15px' : client === 'outlook' ? '14.5px' : '13.5px'};line-height:1.55;word-break:break-word;}
          a{color:#1a73e8;text-decoration:none}
          img{max-width:100%;height:auto}
          p{margin:0 0 10px}
          h1,h2,h3{margin:14px 0 8px}
        </style></head><body>${previewHtml}</body></html>`}
        sandbox="allow-same-origin"
        ref={frameRef}
        onLoad={fitFrame}
        // The whole email, every line of it. This was a fixed 220px window
        // with pointer events off, so anything longer than a few sentences -
        // the sign-off, the signature - was cut off and could not be scrolled
        // to. It now grows to the email; past a screen's worth it scrolls.
        scrolling={frameHeight > FRAME_MAX ? 'yes' : 'no'}
        style={{
          width: phone ? '360px' : '100%', maxWidth: '100%', margin: phone ? '0 auto' : undefined,
          height: `${Math.min(frameHeight, FRAME_MAX)}px`, border: 'none', display: 'block',
          backgroundColor: '#fff',
        }}
        title="Recipient inbox preview"
      />
      {(blanks.length > 0 || blankShare > 0) && (
        <div className="flex items-start gap-2 px-3 py-2 border-t border-[var(--border-subtle)] bg-amber-500/8 text-caption text-amber-700 dark:text-amber-400" data-preview-blanks>
          <AlertTriangle className="h-3.5 w-3.5 mt-px flex-shrink-0" />
          <span>
            {blanks.length > 0 && (
              <>{personName} has no {blanks.map((b) => TAG_LABELS[b]?.toLowerCase() || b).join(' or ')}, so that spot is blank for them. </>
            )}
            {blankShare > 0 && (
              <>{blankShare.toLocaleString()} of {people.length.toLocaleString()} would get a gap. </>
            )}
            Give the tag a fallback, like <code className="font-mono">{`{{${blanks[0] || 'first_name'}|there}}`}</code>.
          </span>
        </div>
      )}
      {unsigned.length > 0 && (
        <div className="flex items-start gap-2 px-3 py-2 border-t border-[var(--border-subtle)] bg-amber-500/8 text-caption text-amber-700 dark:text-amber-400" data-preview-unsigned>
          <AlertTriangle className="h-3.5 w-3.5 mt-px flex-shrink-0" />
          <span>
            {unsigned.length === signers.length && signers.length === 1 ? 'This mailbox' : unsigned.map((s) => s.email).join(', ')}
            {unsigned.length === 1 ? ' has' : ' have'} no signature, so emails sent from {unsigned.length === 1 ? 'it' : 'them'} go out unsigned.
            {' '}Add one in Email accounts{signers.length > unsigned.length ? `, or take ${unsigned.length === 1 ? 'it' : 'them'} out of this campaign's mailboxes` : ''}.
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The header's issue count, as a menu: each open issue under the step it
 * belongs to, one click from being fixed. It used to be a count here and the
 * same list again in a side rail that took 240 pixels from the editor.
 */
function IssuesMenu({ sections, total, onGo }: {
  sections: { step: number; label: string; issues: string[] }[];
  total: number;
  onGo: (step: number, issue: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 px-2 h-7 rounded-md text-caption font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
      >
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        {total} {total === 1 ? 'thing' : 'things'} to fix
        <ChevronDown className={cn('h-3 w-3 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 z-50 w-72 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl p-1.5 animate-fade-in" role="group" aria-label="Before you can launch">
          <p className="px-2.5 pt-1.5 pb-1 text-caption font-semibold text-[var(--text-primary)]">Before you can launch</p>
          {sections.filter((s) => s.issues.length > 0).map((s) => (
            <div key={s.step} className="pt-1">
              <p className="px-2.5 pb-0.5 text-micro font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{s.label}</p>
              {s.issues.map((issue) => (
                <button
                  key={issue}
                  type="button"
                  onClick={() => { setOpen(false); onGo(s.step, issue); }}
                  className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-body text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500 flex-shrink-0" />
                  <span className="flex-1 min-w-0">{issue === 'Campaign name' ? 'Give the campaign a name' : issue}</span>
                  <ChevronRight className="h-3.5 w-3.5 text-[var(--text-tertiary)] flex-shrink-0" />
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
