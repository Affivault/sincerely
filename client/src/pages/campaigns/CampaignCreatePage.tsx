import { useState, useEffect, useRef, useMemo, useCallback, useId, Children, cloneElement, isValidElement } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useDraftRecovery, useUnsavedChangesWarning } from '../../hooks/useDraftRecovery';
import { draftAgeLabel, firstBlocker, plural, effectiveThreadMode, baseSubject } from '@lemlist/shared';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { campaignsApi, type WrittenSequence } from '../../api/campaigns.api';
import { WriteWithRelay } from '../../components/campaigns/WriteWithRelay';
import { PersonalizationPanel, TimezoneCoverageNote, countGaps, shouldPauseLaunch } from '../../components/campaigns/PersonalizationPanel';
import { ReadinessSummary } from '../../components/delivery/ReadinessPanel';
import { previewPersonalization, countSpinVariants, PLACEHOLDER, blankTagsFor, TAG_LABELS, SAMPLE_PREVIEW_SENDER, pickSignature, signatureHasContent, signatureTextToHtml } from '@lemlist/shared';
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
import { Avatar } from '../../components/shared/Avatar';
import { SpamWordHint } from '../../components/shared/SpamWordHint';
import { FlowBuilder, bodyText, WithFields } from '../../components/campaigns/FlowBuilder';
import { PersonalizationDropdown } from '../../components/campaigns/PersonalizationDropdown';
import { AddPeopleDialog } from '../../components/campaigns/AddPeopleDialog';
import { RichTextEditor } from '../../components/ui/RichTextEditor';
import { Toggle } from '../../components/ui/Toggle';
import type { FlowStep } from '../../components/campaigns/FlowBuilder';
import { ContactPreviewPanel } from '../../components/campaigns/ContactPreviewPanel';
import { BlackoutDatesEditor } from '../../components/shared/BlackoutDatesEditor';
import { PreflightDialog, type Refusal } from '../../components/campaigns/LaunchPreflight';
import { SendLightsPicker } from '../../components/campaigns/SendLightsPicker';
import { DEFAULT_SEND_LIGHTS, SEND_LIGHTS, type SendLight } from '@lemlist/shared';
import { cn } from '../../lib/utils';
import { parseDatetimeLocalInTimezone, formatDatetimeLocalInTimezone } from '../../lib/timezone';
import {
  ArrowLeft, Mail, Clock, Save, Users, Check, Settings, Layers, UserPlus,
  CheckCircle2, Search, Building2, ChevronLeft, ChevronRight, ChevronDown, Eye, Send, AlertTriangle, Rocket,
  Plus, FolderOpen, Sparkles, Loader2, X, FileText, CalendarClock,
  History,
} from 'lucide-react';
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
const WIZARD_STEPS = [
  { label: 'Sending', icon: Settings, description: 'Set up for you' },
  { label: 'Sequence', icon: Layers, description: 'What you will say' },
  { label: 'Audience', icon: Users, description: 'Who will receive it' },
  { label: 'Review', icon: Rocket, description: 'Check & launch' },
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

/* One section of a settings page: what it is and why on the left, the
   controls on the right. Stacks on a phone. */
function SettingsSection({ title, description, action, children }: {
  title: string; description?: string; action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section className="grid grid-cols-1 md:grid-cols-[13rem_1fr] gap-x-8 gap-y-3 px-5 py-6 sm:px-6">
      <div>
        <h2 className="text-strong font-semibold text-[var(--text-primary)]">{title}</h2>
        {description && <p className="mt-1 text-caption leading-snug text-[var(--text-tertiary)]">{description}</p>}
        {action && <div className="mt-2">{action}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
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
  const isDirty = !draft.decision.restore
    && (!!campaignForm.name?.trim() || steps.length > 0 || selectedContactIds.length > 0);
  useUnsavedChangesWarning(isDirty);

  const restoreDraft = () => {
    const taken = draft.accept();
    if (!taken) return;
    setCampaignForm(taken.campaignForm);
    setSteps(taken.steps);
    setSelectedContactIds(taken.selectedContactIds);
    setSenderPoolIds(taken.senderPoolIds);
    setWizardStep(taken.wizardStep);
    toast.success('Draft restored');
  };

  // A campaign's sequence can only be edited while it's still a draft — once
  // it's running, contacts are mid-sequence and track their position by step
  // index, so editing steps would shift that index out from under them.
  // Bounce out to the read-only detail page instead of letting the user fill
  // out the whole wizard only to hit a save error at the end.
  useEffect(() => {
    if (isEdit && existingCampaign && existingCampaign.status !== 'draft') {
      toast.error('This campaign has already launched — only draft campaigns can be edited.');
      navigate(`/campaigns/${id}`, { replace: true });
    }
  }, [isEdit, existingCampaign, id, navigate]);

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
  const { data: contactPool } = useQuery({
    queryKey: ['contacts', 'audience-pool'],
    queryFn: async () => (await contactsApi.list({ limit: 1000 })).data || [],
    staleTime: 60_000,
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
      setCampaignForm({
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
      });
      if (existingCampaign.steps) {
        setSteps(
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
          }))
        );
      }
    }
  }, [existingCampaign]);

  useEffect(() => {
    if (campaignContacts?.data) {
      setSelectedContactIds(campaignContacts.data.map((cc: any) => cc.contact_id));
    }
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
      setSenderPoolIds(existingSenderPool);
    }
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

  const saveCampaign = async (
    overrides: Partial<CreateCampaignInput> = {},
  ): Promise<{ campaignId: string; enrol: EnrolResult | null } | null> => {
    try {
      const payload = { ...campaignForm, ...overrides };
      const campaign = isEdit
        ? await campaignsApi.update(id!, payload)
        : await campaignsApi.create(payload);
      const campaignId = isEdit ? id! : campaign.id;

      if (isEdit && existingCampaign?.steps) {
        const currentStepIds = new Set(steps.map(s => s.id).filter(Boolean));
        const stepsToDelete = (existingCampaign.steps as CampaignStep[]).filter(s => !currentStepIds.has(s.id));
        for (const step of stepsToDelete) {
          await campaignsApi.deleteStep(campaignId, step.id);
        }
      }

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const stepData = { ...step, step_order: i };
        if (step.id && isEdit) {
          await campaignsApi.updateStep(campaignId, step.id, stepData);
        } else {
          await campaignsApi.addStep(campaignId, stepData);
        }
      }

      await campaignsApi.setSenderPool(campaignId, senderPoolIds);

      if (isEdit && campaignContacts?.data) {
        const originalContactIds = campaignContacts.data.map((cc: any) => cc.contact_id);
        const removedContactIds = originalContactIds.filter((cid: string) => !selectedContactIds.includes(cid));
        if (removedContactIds.length > 0) {
          await campaignsApi.removeContacts(campaignId, removedContactIds);
        }
      }

      // Kept, not thrown away: it is the only account of who was turned
      // away at the door, and a launch needs to know if that was everyone.
      let enrol: EnrolResult | null = null;
      if (selectedContactIds.length > 0) {
        enrol = await campaignsApi.addContacts(campaignId, selectedContactIds);
      }

      return { campaignId, enrol };
    } catch (err: any) {
      toast.error(err.response?.data?.error || 'Failed to save');
      return null;
    }
  };

  const createCampaignMutation = useMutation({
    mutationFn: (input: CreateCampaignInput) =>
      isEdit ? campaignsApi.update(id!, input) : campaignsApi.create(input),
    onSuccess: async (campaign) => {
      const campaignId = isEdit ? id! : campaign.id;

      // Everything below runs after the campaign row itself is already
      // created/updated — a failure here must still surface to the user
      // (and stop short of navigating away) instead of becoming an unhandled
      // promise rejection that leaves the campaign half-configured.
      try {
        if (isEdit && existingCampaign?.steps) {
          const currentStepIds = new Set(steps.map(s => s.id).filter(Boolean));
          const stepsToDelete = (existingCampaign.steps as CampaignStep[]).filter(s => !currentStepIds.has(s.id));
          for (const step of stepsToDelete) {
            await campaignsApi.deleteStep(campaignId, step.id);
          }
        }

        for (let i = 0; i < steps.length; i++) {
          const step = steps[i];
          const stepData = { ...step, step_order: i };
          if (step.id && isEdit) {
            await campaignsApi.updateStep(campaignId, step.id, stepData);
          } else {
            await campaignsApi.addStep(campaignId, stepData);
          }
        }

        await campaignsApi.setSenderPool(campaignId, senderPoolIds);

        if (isEdit && campaignContacts?.data) {
          const originalContactIds = campaignContacts.data.map((cc: any) => cc.contact_id);
          const removedContactIds = originalContactIds.filter((cid: string) => !selectedContactIds.includes(cid));
          if (removedContactIds.length > 0) {
            await campaignsApi.removeContacts(campaignId, removedContactIds);
          }
        }

        if (selectedContactIds.length > 0) {
          await campaignsApi.addContacts(campaignId, selectedContactIds);
        }

        queryClient.invalidateQueries({ queryKey: ['campaigns'] });
        // Saved on the server, so the local copy is no longer a safety net -
        // it is a stale duplicate waiting to be offered back over the real
        // thing. Cleared before navigating, not after.
        draft.clear();
        toast.success(isEdit ? 'Campaign updated' : 'Campaign created');
        navigate(`/campaigns/${campaignId}`);
      } catch (err: any) {
        queryClient.invalidateQueries({ queryKey: ['campaigns'] });
        toast.error(err.response?.data?.error || 'Campaign saved, but some changes failed to apply');
        // The row exists now. Staying on /campaigns/new would make the next
        // Save create a second campaign, so carry on as an edit of this one.
        if (!isEdit) {
          draft.clear();
          navigate(`/campaigns/${campaignId}/edit`, { replace: true });
        }
      }
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to save'),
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
      toast.success(scheduledIso
        ? `Campaign scheduled for ${new Date(scheduledIso).toLocaleString()}`
        : 'Campaign launched!');
      navigate(`/campaigns/${campaignId}`);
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

  const handleSave = () => {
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

  // A campaign's sequence can only be edited while it's still a draft — once
  // it's running, contacts are mid-sequence and track their position by step
  // index, so editing steps would shift that index out from under them.
  // Bounce out to the read-only detail page instead of letting the user fill
  // out the whole wizard only to hit a save error at the end.
  if (isEdit && existingCampaign && existingCampaign.status !== 'draft') {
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
            className="h-7 flex-shrink-0 rounded-md bg-[var(--indigo)] px-2.5 text-caption font-semibold text-white hover:opacity-90"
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
        <span className="hidden sm:flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--indigo-subtle)] border border-[rgba(47,63,156,0.18)] flex-shrink-0">
          <Rocket className="h-3.5 w-3.5 text-[var(--indigo-text)]" />
        </span>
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
            sections={WIZARD_ORDER.map((i) => ({ step: i, label: WIZARD_STEPS[i].label, issues: sectionIssues[i] }))}
            total={totalIssues}
            onGo={(step, issue) => (issue === 'Campaign name' ? focusName() : setWizardStep(step))}
          />
        ) : isReady ? (
          <span className="inline-flex items-center gap-1.5 px-2 h-7 rounded-md text-caption font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
            <CheckCircle2 className="h-3 w-3" />
            Ready to launch
          </span>
        ) : null}

        <button
          onClick={handleSave}
          disabled={createCampaignMutation.isPending || !campaignForm.name}
          className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 transition-all"
        >
          <Save className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{createCampaignMutation.isPending ? 'Saving…' : 'Save draft'}</span>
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
          className={cn(
            'inline-flex items-center gap-1.5 px-3 h-7 rounded-md text-body font-semibold transition-all',
            isReady
              ? 'bg-[var(--indigo)] text-white hover:bg-[var(--indigo-hover)] shadow-[var(--glow-indigo)]'
              : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)] cursor-not-allowed'
          )}
        >
          <Rocket className="h-3.5 w-3.5" />
          {launching ? 'Launching…' : 'Launch'}
        </button>
      </header>

      {/* ── Wizard progress stepper ──────────────────────────── */}
      <div className="flex-shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 sm:px-6 py-3">
        <div className="flex items-center max-w-3xl mx-auto">
          {WIZARD_ORDER.map((i, pos) => {
            const ws = WIZARD_STEPS[i];
            const Icon = ws.icon;
            const active = i === wizardStep;
            const completed = pos < WIZARD_ORDER.indexOf(wizardStep as typeof WIZARD_ORDER[number]) && sectionStatus(i) === 'ok';
            const status = sectionStatus(i);
            const isLast = pos === WIZARD_ORDER.length - 1;
            return (
              <div key={ws.label} className={cn('flex items-center', !isLast && 'flex-1')}>
                <button
                  onClick={() => setWizardStep(i)}
                  className="flex items-center gap-3 group"
                >
                  <div className={cn(
                    'flex items-center justify-center h-8 w-8 rounded-full text-body font-bold transition-all',
                    active
                      ? 'bg-[var(--indigo)] text-white shadow-[0_2px_6px_rgba(47,63,156,0.3)] ring-4 ring-[var(--indigo-subtle)]'
                      : completed
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 ring-1 ring-emerald-500/20'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)] ring-1 ring-[var(--border-subtle)]'
                  )}>
                    {completed ? <Check className="h-4 w-4" strokeWidth={2.5} /> : <Icon className="h-4 w-4" strokeWidth={2} />}
                  </div>
                  <div className="text-left hidden sm:block">
                    <p className={cn(
                      'text-body font-semibold transition-colors',
                      active ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]'
                    )}>
                      {ws.label}
                    </p>
                    <p className="text-micro text-[var(--text-tertiary)] leading-tight">
                      {status === 'warn'
                        ? `${sectionIssues[i].length} issue${sectionIssues[i].length === 1 ? '' : 's'}`
                        : ws.description
                      }
                    </p>
                  </div>
                </button>
                {!isLast && (
                  <div className="flex-1 h-px mx-2 sm:mx-4 bg-gradient-to-r from-[var(--border-subtle)] via-[var(--border-subtle)] to-[var(--border-subtle)] relative">
                    {completed && (
                      <div className="absolute inset-0 bg-gradient-to-r from-emerald-500/40 to-[var(--border-subtle)]" />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Body: sidebar + content ─────────────────────────── */}
      <div className="flex-1 flex overflow-hidden">
        {/* No side rail: the issues it listed are one click away in the
            header menu, and the sequence and its editor get the width. */}

        {/* Main */}
        <div ref={stepScrollRef} className="flex-1 overflow-y-auto px-6 py-5 pb-16">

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
            const fieldCls = 'h-9 rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] px-2.5 text-strong text-[var(--text-primary)] focus:border-[var(--indigo)] focus:outline-none focus:shadow-[var(--ring-focus)] transition-colors';
            return (
            <div className="max-w-4xl mx-auto">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">

                {/* ── Who it comes from ── */}
                <SettingsSection
                  title="Send from"
                  description="Tick the mailboxes to rotate through. Spreading sends keeps each one under its limit and its reputation clean."
                >
                  {accounts.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--border-default)] px-4 py-6 text-center">
                      <p className="text-body font-medium text-[var(--text-primary)]">No mailboxes connected yet</p>
                      <p className="mt-0.5 text-caption text-[var(--text-tertiary)]">Connect one to send this campaign.</p>
                      <Link to="/email-accounts" className="btn-secondary mt-3 inline-flex">Connect a mailbox</Link>
                    </div>
                  ) : (
                    <>
                      <ul className="rounded-lg border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]" aria-label="Mailboxes">
                        {accounts.map((a) => {
                          const on = inRotation(a.id);
                          const isMain = a.id === main;
                          const name = a.from_name || (a.label && a.label !== a.email_address ? a.label : '');
                          const unwell = (a.health_score ?? 100) < 80;
                          const off = !a.is_active || !a.is_verified;
                          return (
                            <li key={a.id} className="group/mb flex items-center gap-3 px-3 py-2.5">
                              <input
                                type="checkbox"
                                checked={on}
                                onChange={() => toggleRotation(a.id)}
                                aria-label={`Send from ${a.email_address}`}
                                className="h-4 w-4 flex-shrink-0 rounded border-[var(--border-default)] accent-[var(--indigo)]"
                              />
                              <div className="min-w-0 flex-1">
                                <p className={cn('truncate text-body', on ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
                                  {name ? <><span className="font-medium">{name}</span> <span className="text-[var(--text-tertiary)]">{a.email_address}</span></> : <span className="font-medium">{a.email_address}</span>}
                                </p>
                              </div>
                              {off ? (
                                <span className="text-caption font-medium text-rose-600 dark:text-rose-400">{!a.is_verified ? 'Not verified' : 'Paused'}</span>
                              ) : unwell ? (
                                <span className="text-caption font-medium text-amber-700 dark:text-amber-400" title="Health score - check this mailbox in Email accounts">Health {a.health_score}%</span>
                              ) : null}
                              <span className="w-16 text-right text-caption tabular text-[var(--text-tertiary)]">{formatDailyLimit(a.daily_send_limit)}/day</span>
                              <span className="w-20 text-right">
                                {isMain ? (
                                  <span className="text-caption font-semibold text-[var(--indigo-text)]" title="Used when a mailbox has to be picked on its own, such as for test sends">Main</span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => makeMain(a.id)}
                                    className="text-caption font-medium text-[var(--text-tertiary)] opacity-0 hover:text-[var(--text-primary)] group-hover/mb:opacity-100 focus-visible:opacity-100 transition-opacity"
                                  >
                                    Make main
                                  </button>
                                )}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                      <p className="mt-2 text-caption text-[var(--text-tertiary)]">
                        {sending.length === 0
                          ? 'Tick at least one mailbox.'
                          : `Sending from ${sending.length === 1 ? '1 mailbox' : `${sending.length} mailboxes`}${capacity ? `, up to ${capacity.toLocaleString()} a day between them` : ''}.`}
                      </p>
                    </>
                  )}
                </SettingsSection>

                {/* ── When ── */}
                <SettingsSection
                  title="When"
                  description="Emails only go out inside this window, on these days."
                  action={
                    <Link to="/schedules" className="text-caption font-medium text-[var(--indigo-text)] hover:underline whitespace-nowrap">Saved schedules</Link>
                  }
                >
                  <div className="space-y-4">
                    {savedSchedules.length > 0 && (
                      <Field label="Start from a saved schedule">
                        <select
                          onChange={(e) => {
                            const s = savedSchedules.find((x) => x.id === e.target.value);
                            if (s) applySchedule(s);
                            e.target.value = '';
                          }}
                          className={cn(fieldCls, 'w-full')}
                          defaultValue=""
                        >
                          <option value="" disabled>Choose a schedule…</option>
                          {savedSchedules.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}{s.is_default ? ' (default)' : ''}: {s.send_window_start}-{s.send_window_end} {s.timezone}
                            </option>
                          ))}
                        </select>
                      </Field>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-3 items-end">
                      <Field label="Time zone">
                        <input
                          type="text"
                          value={campaignForm.timezone || 'UTC'}
                          onChange={(e) => setCampaignForm({ ...campaignForm, timezone: e.target.value })}
                          className={cn(fieldCls, 'w-full')}
                        />
                      </Field>
                      <Field label="From">
                        <input
                          type="time"
                          value={campaignForm.send_window_start || '09:00'}
                          onChange={(e) => setCampaignForm({ ...campaignForm, send_window_start: e.target.value })}
                          className={cn(fieldCls, 'w-full sm:w-32')}
                        />
                      </Field>
                      <Field label="Until">
                        <input
                          type="time"
                          value={campaignForm.send_window_end || '17:00'}
                          onChange={(e) => setCampaignForm({ ...campaignForm, send_window_end: e.target.value })}
                          className={cn(fieldCls, 'w-full sm:w-32')}
                        />
                      </Field>
                    </div>
                    <Field label="Days">
                      <div className="inline-flex rounded-lg border border-[var(--border-default)] p-0.5 bg-[var(--bg-elevated)]">
                        {DAYS.map((day, i) => {
                          const isActive = (campaignForm.send_days || []).includes(day);
                          return (
                            <button
                              key={day}
                              type="button"
                              aria-pressed={isActive}
                              onClick={() => {
                                const current = campaignForm.send_days || [];
                                setCampaignForm({
                                  ...campaignForm,
                                  send_days: isActive ? current.filter((d: string) => d !== day) : [...current, day],
                                });
                              }}
                              className={cn(
                                'h-8 w-11 rounded-md text-caption font-semibold transition-colors',
                                isActive
                                  ? 'bg-[var(--bg-surface)] text-[var(--indigo-text)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                                  : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
                              )}
                            >
                              {DAY_LABELS[i]}
                            </button>
                          );
                        })}
                      </div>
                    </Field>
                    {/* On top of the account's own list in Settings - a
                        launch day the client is closed, a region's holiday
                        that only this audience keeps. */}
                    <Field label="Closed days" hint="Nothing goes out on these, on top of the closed days in Settings.">
                      <BlackoutDatesEditor
                        idPrefix="campaign"
                        value={campaignForm.blackout_dates || []}
                        onChange={(next) => setCampaignForm({ ...campaignForm, blackout_dates: next })}
                      />
                    </Field>
                  </div>
                </SettingsSection>

                {/* ── How fast ── */}
                <SettingsSection
                  title="Pace"
                  description="A daily cap and a random gap between sends, so it reads like a person, not a blast."
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Field label="Daily limit" hint="0 means no cap beyond each mailbox's own." controlId="campaign-daily-limit">
                      <div className="flex items-center gap-2">
                        <input
                          id="campaign-daily-limit"
                          type="number" min="0"
                          value={campaignForm.daily_limit ?? 50}
                          onChange={(e) => setCampaignForm({ ...campaignForm, daily_limit: parseInt(e.target.value) || 0 })}
                          className={cn(fieldCls, 'w-28')}
                        />
                        <span className="text-caption text-[var(--text-tertiary)]">emails a day</span>
                      </div>
                    </Field>
                    <Field label="Gap between emails">
                      <div className="flex items-center gap-2">
                        <input
                          aria-label="Shortest gap between emails, in seconds"
                          type="number" min="0"
                          value={campaignForm.delay_between_emails_min ?? 50}
                          onChange={(e) => setCampaignForm({ ...campaignForm, delay_between_emails_min: parseInt(e.target.value) || 0 })}
                          className={cn(fieldCls, 'w-20')}
                        />
                        <span className="text-caption text-[var(--text-tertiary)]">to</span>
                        <input
                          aria-label="Longest gap between emails, in seconds"
                          type="number" min="0"
                          value={campaignForm.delay_between_emails_max ?? 200}
                          onChange={(e) => setCampaignForm({ ...campaignForm, delay_between_emails_max: parseInt(e.target.value) || 0 })}
                          className={cn(fieldCls, 'w-20')}
                        />
                        <span className="text-caption text-[var(--text-tertiary)]">seconds</span>
                      </div>
                    </Field>
                  </div>
                  <p className="mt-3 text-caption text-[var(--text-secondary)]" data-pace>
                    About <span className="font-semibold text-[var(--text-primary)] tabular">{pace.perHour.toLocaleString()} an hour</span>, so up to{' '}
                    <span className="font-semibold text-[var(--text-primary)] tabular">{Math.round(pace.perDay).toLocaleString()} a day</span>
                    {pace.cappedBy === 'limit' ? ' (your daily limit)' : ` in your ${pace.windowHours % 1 ? pace.windowHours.toFixed(1) : pace.windowHours}-hour window`}.
                  </p>
                </SettingsSection>

                {/* ── Behaviour ── */}
                <SettingsSection title="Behaviour" description="What happens when people reply, and what gets tracked.">
                  <ul className="-my-2 divide-y divide-[var(--border-subtle)]">
                    {([
                      { key: 'stop_on_reply', on: campaignForm.stop_on_reply !== false, label: 'Stop when someone replies', desc: 'No more follow-ups to anyone who has written back.' },
                      { key: 'send_in_recipient_timezone', on: campaignForm.send_in_recipient_timezone === true, label: "Send in each person's time zone", desc: 'The window above follows their clock, not yours.' },
                      { key: 'ab_auto_promote', on: campaignForm.ab_auto_promote === true, label: 'Pick the A/B winner automatically', desc: 'Once one version clearly wins, everyone after gets that one.' },
                      { key: 'track_opens', on: campaignForm.track_opens !== false, label: 'Track opens', desc: 'Adds an invisible pixel. Apple Mail inflates these numbers.' },
                      { key: 'track_clicks', on: campaignForm.track_clicks !== false, label: 'Track clicks', desc: 'Links go through a redirect so clicks can be counted.' },
                      { key: 'include_unsubscribe', on: campaignForm.include_unsubscribe === true, label: 'Unsubscribe link', desc: 'Adds an opt-out line to the bottom of every email.' },
                    ] as const).map((t) => (
                      <li key={t.key} className="flex items-center gap-4 py-3">
                        <div className="min-w-0 flex-1">
                          <p id={`behaviour-${t.key}`} className="text-body font-medium text-[var(--text-primary)]">{t.label}</p>
                          <p className="text-caption text-[var(--text-tertiary)]">{t.desc}</p>
                        </div>
                        <Toggle
                          checked={t.on}
                          onChange={(v) => setCampaignForm({ ...campaignForm, [t.key]: v })}
                          aria-labelledby={`behaviour-${t.key}`}
                        />
                      </li>
                    ))}
                  </ul>
                </SettingsSection>
              </div>

              <div className="flex justify-between pt-5">
                <Button variant="secondary" onClick={() => setWizardStep(2)}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Audience
                </Button>
                <Button onClick={() => setWizardStep(3)}>
                  Review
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
                <div className={cn('rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden flex flex-col', editingEmail ? 'lg:col-span-5' : 'lg:col-span-12')}>
                  <div className="px-5 h-12 border-b border-[var(--border-subtle)] flex items-center gap-3">
                    <h2 className="flex-1 min-w-0 text-strong font-semibold text-[var(--text-primary)]">Sequence</h2>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setShowWriter(true)}
                        className="btn-ghost h-7 px-2 text-caption"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-[var(--indigo-text)]" /> Write with Relay
                      </button>
                      {sequenceTemplates.length > 0 && (
                        <button
                          onClick={() => setShowTemplatePicker(true)}
                          className="btn-ghost h-7 px-2 text-caption"
                        >
                          <FolderOpen className="h-3.5 w-3.5" /> From a template
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex-1 px-4 py-5 sm:px-6 min-h-[420px] overflow-y-auto">
                    <div className={cn(!editingEmail && 'max-w-3xl mx-auto')}>
                    {/* An empty sequence is where first campaigns stall - offer
                        the draft before the blank canvas. */}
                    {emailSteps.length === 0 && (
                      <button
                        onClick={() => setShowWriter(true)}
                        className="mb-4 w-full flex items-center gap-3 rounded-xl border border-[rgba(47,63,156,0.3)] bg-[var(--indigo-subtle)] px-4 py-3 text-left hover:border-[var(--indigo)] transition-colors"
                      >
                        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--indigo)] text-white flex-shrink-0"><Sparkles className="h-4 w-4" /></span>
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
                    />
                    </div>
                  </div>
                </div>

                {/* Editor Panel - only while an email is open */}
                {editingEmail && editingStep !== null && (
                <div className="lg:col-span-7">
                  {steps[editingStep]?.step_type === 'email' ? (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky top-4 overflow-hidden">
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
                            <Sparkles className="h-3.5 w-3.5 text-[var(--indigo-text)]" />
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
                              className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-caption font-medium text-[var(--text-secondary)] hover:border-[var(--indigo)]/50 hover:text-[var(--indigo-text)] hover:bg-[var(--indigo-subtle)] transition-colors"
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
            <div className="max-w-4xl mx-auto space-y-6">
              {/* Who it goes to: faces first, then the number. */}
              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-6 sm:px-8 sm:py-7">
                <div className="flex flex-col gap-5 md:flex-row md:items-center">
                  {people > 0 ? (
                    <span className="flex -space-x-2.5 flex-shrink-0" aria-hidden>
                      {loaded.slice(0, 5).map((c) => (
                        <Avatar key={c.id} name={nameOf(c) || c.email} email={c.email} size="xl" className="ring-[3px] ring-[var(--bg-surface)]" />
                      ))}
                      {people > 5 && (
                        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-caption font-semibold text-[var(--text-secondary)] ring-[3px] ring-[var(--bg-surface)] tabular">
                          +{(people - 5) > 999 ? `${Math.round((people - 5) / 100) / 10}k` : people - 5}
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full border-2 border-dashed border-[var(--border-default)] text-[var(--text-tertiary)]" aria-hidden>
                      <Users className="h-5 w-5" strokeWidth={1.6} />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="text-[1.65rem] leading-[1.2] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                      {people === 0 ? 'Who should get this?' : `${people.toLocaleString()} ${people === 1 ? 'person' : 'people'}`}
                    </h2>
                    <p className="mt-1 text-body text-[var(--text-secondary)]">
                      {people === 0
                        ? 'Start with one of your lists, or pick people one by one.'
                        : <>{who && <>{who} </>}{emailSteps.length ? `${emailSteps.length} email${emailSteps.length === 1 ? '' : 's'} each, ${sends.toLocaleString()} sends in all.` : 'No emails in the sequence yet.'}</>}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="secondary" onClick={() => navigate('/contacts/import')}>Import a CSV</Button>
                    <Button onClick={() => setShowContactModal(true)}>
                      <UserPlus className="h-3.5 w-3.5" />
                      Add people
                    </Button>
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
                  <div className="mb-2.5 flex items-baseline justify-between px-1">
                    <h3 className="text-strong font-semibold text-[var(--text-primary)]">Add a list</h3>
                    <Link to="/contacts" className="text-caption font-medium text-[var(--indigo-text)] hover:underline">Manage lists</Link>
                  </div>
                  <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {lists.map((list: any) => {
                      const n = list.contact_count || 0;
                      const added = addedLists.has(list.id);
                      const busy = addingListId === list.id;
                      return (
                        <li key={list.id} className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
                          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-[var(--indigo-subtle)] text-body font-semibold text-[var(--indigo-text)]" aria-hidden>
                            {list.name.slice(0, 1).toUpperCase()}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-body font-medium text-[var(--text-primary)]">{list.name}</p>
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
                <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                  <div className="flex flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] px-5 py-3">
                    <h3 className="text-strong font-semibold text-[var(--text-primary)]">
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
                            <p className="truncate text-body font-medium text-[var(--text-primary)]">{fullName || c.email}</p>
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

              <div className="flex justify-between">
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
              campaignForm.stop_on_reply !== false && 'Stops on reply',
              (campaignForm.blackout_dates || []).length > 0 && plural((campaignForm.blackout_dates || []).length, 'closed day', 'closed days'),
            ].filter(Boolean) as string[];
            const editLink = (label: string, step: number) => (
              <button type="button" onClick={() => setWizardStep(step)} className="text-caption font-medium text-[var(--indigo-text)] hover:underline">{label}</button>
            );

            return (
              <div className="max-w-4xl mx-auto space-y-5">
                {/* Who, what, and when it is all over. */}
                <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" data-review-summary>
                  <div className="px-6 pt-6 pb-5 sm:px-8 sm:pt-8">
                    <p className="text-caption font-medium text-[var(--text-tertiary)]">{campaignForm.name || 'Untitled campaign'}</p>
                    <div className="mt-3 flex flex-col gap-5 md:flex-row md:items-center">
                      {people > 0 ? (
                        <span className="flex -space-x-2.5 flex-shrink-0" aria-hidden>
                          {faces.map((c) => (
                            <Avatar key={c.id} name={nameOf(c) || c.email} email={c.email} size="xl" className="ring-[3px] ring-[var(--bg-surface)]" />
                          ))}
                          {people > faces.length && (
                            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-caption font-semibold text-[var(--text-secondary)] ring-[3px] ring-[var(--bg-surface)] tabular">
                              +{(people - faces.length) > 999 ? `${Math.round((people - faces.length) / 100) / 10}k` : people - faces.length}
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full border-2 border-dashed border-[var(--border-default)] text-[var(--text-tertiary)]" aria-hidden>
                          <Users className="h-5 w-5" strokeWidth={1.6} />
                        </span>
                      )}
                      <h2 className="min-w-0 max-w-[30ch] text-[1.65rem] leading-[1.25] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                        {people > 0 && <>{people.toLocaleString()} {people === 1 ? 'person gets' : 'people get'} </>}
                        {emailSteps.length === 0 ? (people > 0 ? 'no emails yet' : 'No emails yet') : <>{plural(emailSteps.length, 'email', 'emails')}</>}
                        {emailSteps.length > 1 && seqDays > 1 && <> over {seqDays} days</>}
                        {people > 0 ? '.' : <span className="text-[var(--text-tertiary)]">, to no one yet.</span>}
                      </h2>
                    </div>
                    <p className="mt-4 max-w-[64ch] text-body leading-relaxed text-[var(--text-secondary)]">
                      From {mailboxCount > 1 ? `${mailboxCount} mailboxes` : sender ? senderName : 'no mailbox yet'}, {dayText || 'on no days'}, {windowText} {tzText}.
                      {lastDate && (forecast.lastDay === 0
                        ? <> At up to {dailyCap.toLocaleString()} a day, it all goes out on the first day.</>
                        : <> At up to {dailyCap.toLocaleString()} a day, the last {emailSteps.length > 1 ? 'follow-ups' : 'emails'} go out around <span className="font-medium text-[var(--text-primary)]">{fmtDay(lastDate)}</span>{emailSteps.length > 1 && campaignForm.stop_on_reply !== false ? ', for anyone who has not replied' : ''}.</>)}
                    </p>
                  </div>

                  {blockers.length > 0 && (
                    <div className="mx-6 mb-5 sm:mx-8 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-4 py-3">
                      <p className="text-body font-semibold text-amber-800 dark:text-amber-300">
                        {blockers.length === 1 ? 'One thing to fix before it can go' : `${blockers.length} things to fix before it can go`}
                      </p>
                      <ul className="mt-1.5 space-y-0.5">
                        {blockers.map((b) => (
                          <li key={b.issue}>
                            <button
                              type="button"
                              onClick={() => (b.issue === 'Campaign name' ? focusName() : setWizardStep(b.step))}
                              className="group inline-flex items-center gap-1.5 text-body text-[var(--text-primary)] hover:text-[var(--indigo-text)]"
                            >
                              {b.issue === 'Campaign name' ? 'Give the campaign a name' : b.issue}
                              {b.issue !== 'Campaign name' && <span className="text-caption text-[var(--text-tertiary)] group-hover:text-[var(--indigo-text)]">in {WIZARD_STEPS[b.step].label}</span>}
                              <ChevronRight className="h-3.5 w-3.5 text-[var(--text-tertiary)] group-hover:text-[var(--indigo-text)]" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Start, and go. */}
                  <div className="flex flex-col gap-4 border-t border-[var(--border-subtle)] px-6 py-4 sm:px-8 md:flex-row md:items-center">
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
                    <div className="flex items-center gap-2 md:ml-auto">
                      <Button variant="secondary" onClick={handleSave} disabled={createCampaignMutation.isPending || launching}>
                        <Save className="h-3.5 w-3.5" />
                        {createCampaignMutation.isPending ? 'Saving…' : 'Save draft'}
                      </Button>
                      <button
                        disabled={launching || createCampaignMutation.isPending}
                        {...blockedProps(firstBlocker([
                          [blockers.length > 0, blockers.length === 1 ? 'Fix the one thing above first' : `Fix the ${blockers.length} things above first`],
                          [sendMode === 'schedule' && !scheduleAt, 'Pick when it should start'],
                        ]), () => setShowLaunchConfirm(true))}
                        className={cn(
                          'inline-flex h-9 items-center gap-2 rounded-md px-4 text-strong font-semibold transition-colors',
                          isReady && !(sendMode === 'schedule' && !scheduleAt)
                            ? 'bg-[var(--indigo)] text-white hover:bg-[var(--indigo-hover)]'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)] cursor-not-allowed',
                        )}
                      >
                        {sendMode === 'schedule' ? <CalendarClock className="h-4 w-4" /> : <Rocket className="h-4 w-4" />}
                        {launching ? 'Working…' : sendMode === 'schedule' ? 'Schedule campaign' : 'Launch campaign'}
                      </button>
                    </div>
                  </div>
                </section>

                {/* The sequence the way it lands in their inbox. */}
                <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" data-review-inbox>
                  <div className="flex items-baseline justify-between gap-3 px-6 pt-5 pb-2 sm:px-8">
                    <div>
                      <h3 className="text-strong font-semibold text-[var(--text-primary)]">What lands in their inbox</h3>
                      {emailSteps.length > 0 && (
                        <p className="mt-0.5 text-caption text-[var(--text-tertiary)]">
                          {emailSteps.length === 1 ? 'One email' : `${emailSteps.length} emails, Day 1 to Day ${seqDays}`}
                          {emailSteps.length > 1 && campaignForm.stop_on_reply !== false ? '. Anyone who replies gets nothing after that.' : '.'}
                        </p>
                      )}
                    </div>
                    {editLink('Edit sequence', 1)}
                  </div>
                  {emailSteps.length === 0 ? (
                    <p className="px-6 pb-6 pt-2 text-body text-[var(--text-tertiary)] sm:px-8">No emails written yet.</p>
                  ) : (
                    <ol className="px-3 pb-3 sm:px-5">
                      {emailSteps.map((step, i) => {
                        const reply = i > 0 && effectiveThreadMode(step, emailSteps[0]?.subject) === 'reply';
                        const subject = reply ? `Re: ${baseSubject(emailSteps[0]?.subject) || 'your first subject'}` : step.subject || '';
                        const snippet = bodyText(step.body_html);
                        const gap = i > 0 ? Math.round(emailDays[i] - emailDays[i - 1]) : 0;
                        return (
                          <li key={step.id || step._clientKey || i}>
                            {i > 0 && (
                              <p className="ml-[1.875rem] border-l-2 border-dashed border-[var(--border-subtle)] py-1 pl-6 text-micro font-medium text-[var(--text-tertiary)]">
                                {gap <= 0 ? 'Same day' : gap === 1 ? 'A day later' : `${gap} days later`}
                              </p>
                            )}
                            <button
                              type="button"
                              onClick={() => setWizardStep(1)}
                              className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                            >
                              <Avatar name={senderName} email={sender?.email_address} size="lg" className="mt-0.5" />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-baseline gap-2">
                                  <span className="truncate text-body font-semibold text-[var(--text-primary)]">{senderName}</span>
                                  {step.subject_b && !reply && <span className="flex-shrink-0 rounded-full bg-[var(--bg-elevated)] px-1.5 text-micro font-medium text-[var(--text-secondary)]">A/B</span>}
                                  <span className="ml-auto flex-shrink-0 text-caption tabular text-[var(--text-tertiary)]">Day {Math.round(emailDays[i]) + 1}</span>
                                </span>
                                <span className={cn('mt-0.5 block truncate text-body', reply ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]')}>
                                  {subject ? <WithFields text={subject} /> : <span className="text-[var(--text-tertiary)]">No subject yet</span>}
                                </span>
                                <span className="mt-0.5 block truncate text-caption text-[var(--text-tertiary)]">
                                  {snippet ? <WithFields text={snippet} /> : 'Nothing written yet'}
                                </span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </section>

                {/* The last look before it goes: the whole sequence as one
                    real person on the list gets it, rendered by the send
                    path from what is on screen now, saved or not. */}
                <ContactPreviewPanel
                  campaignId={isEdit ? id! : null}
                  audience={selectedContactsPreview}
                  draft={previewDraft}
                />

                {/* How and when it goes out. */}
                <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" data-review-sending>
                  <div className="flex items-baseline justify-between gap-3 px-6 pt-5 pb-4 sm:px-8">
                    <h3 className="text-strong font-semibold text-[var(--text-primary)]">How it goes out</h3>
                    {editLink('Edit sending', 0)}
                  </div>
                  <div className="grid grid-cols-1 gap-3 px-6 sm:grid-cols-3 sm:px-8">
                    <div className="rounded-lg bg-[var(--bg-elevated)] px-4 py-3">
                      <p className="text-caption text-[var(--text-tertiary)]">From</p>
                      <div className="mt-1.5 flex items-center gap-2">
                        {sender && <Avatar name={senderName} email={sender.email_address} size="lg" />}
                        <span className="min-w-0">
                          <span className="block truncate text-body font-medium text-[var(--text-primary)]">
                            {mailboxCount > 1 ? `${mailboxCount} mailboxes` : sender ? senderName : 'Not set'}
                          </span>
                          {sender && <span className="block truncate text-caption text-[var(--text-tertiary)]">{mailboxCount > 1 ? `Main: ${sender.email_address}` : sender.email_address}</span>}
                        </span>
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--bg-elevated)] px-4 py-3">
                      <p className="text-caption text-[var(--text-tertiary)]">When</p>
                      <p className="mt-1.5 text-body font-medium text-[var(--text-primary)]">{dayText ? dayText[0].toUpperCase() + dayText.slice(1) : 'No days picked'}</p>
                      <p className="truncate text-caption text-[var(--text-tertiary)]">{windowText}, {tzText}</p>
                    </div>
                    <div className="rounded-lg bg-[var(--bg-elevated)] px-4 py-3">
                      <p className="text-caption text-[var(--text-tertiary)]">Pace</p>
                      <p className="mt-1.5 text-body font-medium text-[var(--text-primary)]">Up to {dailyCap.toLocaleString()} a day</p>
                      <p className="truncate text-caption text-[var(--text-tertiary)]">
                        {campaignForm.delay_between_emails_min ?? 50} to {campaignForm.delay_between_emails_max ?? 200} seconds apart
                      </p>
                    </div>
                  </div>
                  {extras.length > 0 && (
                    <ul className="flex flex-wrap gap-1.5 px-6 pt-3 sm:px-8">
                      {extras.map((x) => (
                        <li key={x} className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 text-caption text-[var(--text-secondary)]">
                          <Check className="h-3 w-3 text-[var(--text-tertiary)]" />
                          {x}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-5 border-t border-[var(--border-subtle)] px-6 py-5 sm:px-8">
                    {people > 0 && emailSteps.length > 0 ? (
                      <SendForecast forecast={forecast} />
                    ) : (
                      <p className="text-body text-[var(--text-tertiary)]">Add people and write an email to see when everything goes out.</p>
                    )}
                  </div>
                </section>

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
                          <Rocket className="h-3.5 w-3.5" />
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

                <Modal isOpen={showLaunchConfirm} onClose={() => setShowLaunchConfirm(false)} title={sendMode === 'schedule' ? 'Schedule campaign' : 'Launch campaign'}>
                  <div className="space-y-4">
                    <p className="text-strong text-[var(--text-secondary)] leading-relaxed">
                      {sendMode === 'schedule' ? "You're about to schedule " : "You're about to launch "}
                      <strong className="text-[var(--text-primary)]">{campaignForm.name}</strong>
                      {sendMode === 'schedule'
                        ? <> to start on <strong className="text-[var(--text-primary)]">{scheduleAt ? `${scheduleAt.replace('T', ' at ')} (${(campaignForm.timezone || 'UTC').replace(/_/g, ' ')})` : '—'}</strong>, sending to </>
                        : <>. This will <strong className="text-[var(--text-primary)]">start sending immediately</strong> to </>}
                      <strong className="text-[var(--text-primary)]">{selectedContactIds.length.toLocaleString()} contacts</strong>{' '}
                      with{' '}
                      <strong className="text-[var(--text-primary)]">{emailSteps.length} email step{emailSteps.length !== 1 ? 's' : ''}</strong>.
                    </p>
                    <div className="rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-3.5 space-y-1.5 text-body text-[var(--text-secondary)]">
                      {sendMode === 'schedule' && <p className="text-[var(--text-primary)] font-medium">Starts: {scheduleAt ? `${scheduleAt.replace('T', ' at ')} (${(campaignForm.timezone || 'UTC').replace(/_/g, ' ')})` : '—'}</p>}
                      <p>Sending window: {windowText}, {tzText}</p>
                      <p>Daily limit: {campaignForm.daily_limit || 'Unlimited'}</p>
                      <p>Stop on reply: {campaignForm.stop_on_reply !== false ? 'Yes' : 'No'}</p>
                      <p>Last emails go out: {lastDate ? `around ${fmtDay(lastDate)}` : forecast.done ? 'n/a' : 'never, with these send days'}</p>
                    </div>
                    {/* The last thing seen before the emails start going out.
                        Renders nothing when everything checks out, so it only
                        ever appears when there is genuinely something to say. */}
                    <div className="rounded-lg border border-[var(--border-subtle)] p-3.5">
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
                        {sendMode === 'schedule' ? <CalendarClock className="h-3.5 w-3.5" /> : <Rocket className="h-3.5 w-3.5" />}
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
            <button
              disabled={!aiGoal || aiGenerating}
              onClick={handleGenerateEmail}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-violet-600 text-white text-body font-semibold hover:bg-violet-700 disabled:opacity-50 transition-all"
            >
              {aiGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {aiGenerating ? 'Generating…' : 'Generate email'}
            </button>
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
                  <Rocket className="h-3.5 w-3.5" />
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

interface ForecastDay { date: Date; first: number; followUps: number; open: boolean }
interface Forecast { days: ForecastDay[]; lastDay: number; done: boolean }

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
    for (let s = emailDays.length - 1; s >= 0 && cap > 0; s--) {
      const q = waiting[s];
      while (q.length > 0 && q[0][0] <= d && cap > 0) {
        const n = Math.min(cap, q[0][1]);
        cap -= n;
        left -= n;
        q[0][1] -= n;
        if (q[0][1] === 0) q.shift();
        if (s === 0) first += n; else followUps += n;
        if (s + 1 < emailDays.length) {
          const due = d + Math.max(1, Math.round(emailDays[s + 1] - emailDays[s]));
          const next = waiting[s + 1];
          const tail = next[next.length - 1];
          if (tail && tail[0] === due) tail[1] += n; else next.push([due, n]);
        }
      }
    }
    if (first + followUps > 0) lastDay = d;
    days.push({ date, first, followUps, open });
  }
  return { days, lastDay, done: left === 0 };
}

/** Sends per day, first emails and follow-ups, from the forecast. */
function SendForecast({ forecast }: { forecast: Forecast }) {
  const MAX_DAYS = 42;
  const TRACK = 112;
  const count = Math.min(Math.max(forecast.lastDay + 2, 14), MAX_DAYS);
  // Pad past the last send so a short run still reads as a calendar.
  const shown: ForecastDay[] = forecast.days.slice(0, count);
  while (shown.length > 0 && shown.length < count) {
    const date = new Date(shown[shown.length - 1].date);
    date.setDate(date.getDate() + 1);
    shown.push({ date, first: 0, followUps: 0, open: true });
  }
  const peak = Math.max(1, ...shown.map((d) => d.first + d.followUps));
  const hasFollowUps = shown.some((d) => d.followUps > 0);
  const end = forecast.lastDay >= 0 ? forecast.days[forecast.lastDay].date : null;
  const short = (d: Date) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

  return (
    <div data-send-forecast>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-body font-medium text-[var(--text-primary)]">Sends per day</p>
        <p className="text-caption text-[var(--text-tertiary)]">
          {!forecast.done
            ? 'Some emails never go out with these send days. Check Sending.'
            : end
              ? <>Last one around <span className="font-medium text-[var(--text-secondary)]">{fmtDay(end)}</span>{forecast.lastDay + 1 > MAX_DAYS ? `, first ${MAX_DAYS / 7} weeks shown` : ''}</>
              : null}
        </p>
      </div>
      <div className="mt-4 flex items-end gap-[3px]" style={{ height: TRACK }} role="img" aria-label={`Sends per day for the first ${shown.length} days`}>
        {shown.map((d, i) => {
          const total = d.first + d.followUps;
          const h = (n: number) => (n > 0 ? Math.max(3, Math.round((n / peak) * TRACK)) : 0);
          return (
            <div
              key={i}
              className="mx-auto flex h-full min-w-0 max-w-[28px] flex-1 flex-col justify-end"
              title={`${fmtDay(d.date)}: ${!d.open ? 'no sending' : total === 0 ? 'nothing due' : [d.first && `${d.first.toLocaleString()} first`, d.followUps && `${d.followUps.toLocaleString()} follow-up${d.followUps === 1 ? '' : 's'}`].filter(Boolean).join(', ')}`}
            >
              {total > 0 ? (
                <>
                  {d.followUps > 0 && <div className={cn('bg-[var(--indigo)] opacity-40', d.first > 0 ? 'rounded-t-sm mb-px' : 'rounded-t-sm')} style={{ height: h(d.followUps) }} />}
                  {d.first > 0 && <div className={cn('bg-[var(--indigo)]', d.followUps > 0 ? '' : 'rounded-t-sm')} style={{ height: h(d.first) }} />}
                </>
              ) : (
                <div className={cn('h-[2px] rounded-full', d.open ? 'bg-[var(--border-default)]' : 'bg-[var(--border-subtle)] opacity-60')} />
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-[3px]" aria-hidden>
        {shown.map((d, i) => (
          <div key={i} className="relative mx-auto h-4 min-w-0 max-w-[28px] flex-1">
            {(i === 0 || i === forecast.lastDay || (d.date.getDay() === 1 && i > 1 && Math.abs(i - forecast.lastDay) > 1)) && (
              <span className={cn('absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap text-micro tabular', i === forecast.lastDay && i > 0 ? 'font-medium text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]')}>{short(d.date)}</span>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-4 text-micro text-[var(--text-tertiary)]">
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[var(--indigo)]" />First emails</span>
        {hasFollowUps && <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[var(--indigo)] opacity-40" />Follow-ups</span>}
        <span className="inline-flex items-center gap-1.5"><span className="h-[2px] w-2.5 rounded-full bg-[var(--border-subtle)]" />No sending</span>
      </div>
    </div>
  );
}

/** A mailbox a campaign can send from, and what {{signature}} becomes for it. */
interface Signer {
  id: string;
  name: string;
  email: string;
  signature: string | null;
  /** Its own signature, the Settings default, or nothing at all. */
  source: 'own' | 'default' | 'none';
}

/* ─── Recipient Preview ──────────────────────────────────────── */

function RecipientPreview({ subject, bodyHtml, signers = [], people = [] }: {
  subject: string;
  bodyHtml: string;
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
  const previewHtml = previewPersonalization(bodyHtml || '', { spinSeed: seed, contact: person ?? undefined, sender });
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
        className="inline-flex items-center gap-1.5 px-2 h-7 rounded-md text-caption font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 hover:bg-amber-500/15 transition-colors"
      >
        <AlertTriangle className="h-3 w-3" />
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
