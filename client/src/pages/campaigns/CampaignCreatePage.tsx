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
import { StatCard } from '../../components/shared/StatCard';
import { Avatar } from '../../components/shared/Avatar';
import { SpamWordHint } from '../../components/shared/SpamWordHint';
import { FlowBuilder } from '../../components/campaigns/FlowBuilder';
import { PersonalizationDropdown } from '../../components/campaigns/PersonalizationDropdown';
import { RichTextEditor } from '../../components/ui/RichTextEditor';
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
  CheckCircle2, Search, Building2, ChevronLeft, ChevronRight, SkipForward, Gauge, Shield,
  Eye, MousePointerClick, MessageSquare, Send, AlertTriangle, Rocket,
  RotateCcw, Plus, FolderOpen, ListPlus, Sparkles, Loader2, X, Timer,
  Zap, FileText, TrendingUp, ShieldCheck, Brain, CalendarClock,
  Trophy,
  Globe,
  History,
  PenLine,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { StepType, formatDailyLimit, warmupAllowance } from '@lemlist/shared';
import { keepPrevious } from '../../lib/listQuery';
import { Refreshing } from '../../components/ui/Refreshing';
import { blockedProps, BLOCKED_CLASS } from '../../lib/blockedAction';
import type {
  CreateCampaignInput, CreateStepInput, CampaignStep, SmtpAccount, ContactWithTags,
  PersonalizationAudit,
} from '@lemlist/shared';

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

/* ─── Polished toggle switch ─────────────────────────────────────── */

function ToggleSwitch({
  checked, onChange, label, description, icon: Icon,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description: string;
  icon?: any;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        'flex items-start gap-3 p-3.5 rounded-xl border bg-[var(--bg-surface)] text-left transition-all',
        checked
          ? 'border-[var(--indigo-subtle)] bg-[var(--indigo-subtle)] shadow-[0_0_0_1px_var(--indigo-subtle)]'
          : 'border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]'
      )}
    >
      {Icon && (
        <div className={cn(
          'flex h-7 w-7 items-center justify-center rounded-lg flex-shrink-0 transition-colors',
          checked
            ? 'bg-[var(--indigo)] text-white'
            : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]'
        )}>
          <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
        </div>
      )}
      <div className="flex-1 min-w-0">
        <p className="text-body font-semibold text-[var(--text-primary)] mb-0.5">{label}</p>
        <p className="text-caption text-[var(--text-tertiary)] leading-snug">{description}</p>
      </div>
      <div
        className={cn(
          'relative inline-flex h-[18px] w-[30px] flex-shrink-0 items-center rounded-full p-[2px] transition-colors duration-200 ease-out mt-0.5 shadow-[inset_0_1px_2px_rgba(15,15,25,0.18)]',
          checked ? 'bg-[var(--indigo)]' : 'bg-[var(--border-strong)]'
        )}
      >
        <span
          className={cn(
            'pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-[0_1px_2px_rgba(15,15,25,0.3),0_1px_1px_rgba(15,15,25,0.15)] transition-transform duration-200',
            checked ? 'translate-x-[12px]' : 'translate-x-0'
          )}
          style={{ transitionTimingFunction: 'var(--ease-spring)' }}
        />
      </div>
    </button>
  );
}

/* ─── Section card with clean header ─────────────────────────────── */

function SectionCard({
  icon: Icon, title, description, action, children, accent = 'indigo',
}: {
  icon: any;
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  accent?: 'indigo' | 'emerald' | 'amber' | 'violet';
}) {
  const accentMap = {
    indigo: 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)] border-[rgba(47,63,156,0.18)]',
    emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
    amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
    violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20',
  };
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center gap-3">
        <span className={cn('flex h-7 w-7 items-center justify-center rounded-lg border', accentMap[accent])}>
          <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
        </span>
        <div className="flex-1 min-w-0">
          <h2 className="text-strong font-semibold text-[var(--text-primary)]">{title}</h2>
          {description && <p className="text-caption text-[var(--text-tertiary)] mt-0.5">{description}</p>}
        </div>
        {action}
      </div>
      <div className="p-5">{children}</div>
    </div>
  );
}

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
  const [contactSearch, setContactSearch] = useState('');
  const [contactModalTab, setContactModalTab] = useState<'individual' | 'lists'>('individual');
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
  // Bumped when copy is rewritten from outside the editor (the signature added
  // to every email), so the editor remounts on the new text.
  const [editorRev, setEditorRev] = useState(0);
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

  const { data: contactsData, isPlaceholderData: stale } = useQuery({
    queryKey: ['contacts', 'select', contactSearch],
    queryFn: () => contactsApi.list({ limit: 50, search: contactSearch || undefined }),
    ...keepPrevious,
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
      setSelectedContactIds((prev) => {
        const set = new Set(prev);
        for (const cid of contactIds) set.add(cid);
        return Array.from(set);
      });
      const listName = (allLists || []).find((l: any) => l.id === listId)?.name || 'list';
      toast.success(`Added ${plural(contactIds.length, 'contact')} from "${listName}"`);
    } catch {
      toast.error('Failed to load list contacts');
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

  const saveCampaign = async (overrides: Partial<CreateCampaignInput> = {}): Promise<string | null> => {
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

      if (selectedContactIds.length > 0) {
        await campaignsApi.addContacts(campaignId, selectedContactIds);
      }

      return campaignId;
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

  const handleSaveAndLaunch = async () => {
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
    const campaignId = await saveCampaign({ scheduled_at: scheduledIso });
    if (!campaignId) { setLaunching(false); return; }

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

  const contacts = contactsData?.data || [];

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
          <span className="inline-flex items-center gap-1.5 px-2 h-7 rounded-md text-caption font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
            <AlertTriangle className="h-3 w-3" />
            {totalIssues} {totalIssues === 1 ? 'issue' : 'issues'}
          </span>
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
          ]), handleSaveAndLaunch)}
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
        {/* Sidebar */}
        {/* Beside the form only where there is room for both. On a phone the
            issue count in the top bar says the same, and the form gets the
            whole width instead of 120 pixels. */}
        <aside aria-label="Campaign pre-flight checks" className="hidden lg:block w-60 flex-shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-app)] overflow-y-auto p-3">

          {/* Pre-flight checks */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 mb-3">
            <div className="flex items-center gap-2 mb-2">
              <ShieldCheck className={cn(
                'h-3.5 w-3.5',
                totalIssues === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
              )} />
              <p className="text-micro font-bold text-[var(--text-secondary)]">
                Pre-flight
              </p>
              {totalIssues > 0 && (
                <span className="ml-auto inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded text-micro font-bold bg-amber-500/10 text-amber-700 dark:text-amber-400 tabular">
                  {totalIssues}
                </span>
              )}
            </div>
            {totalIssues === 0 ? (
              <p className="text-caption text-emerald-600 dark:text-emerald-400 font-medium">All checks passed ✓</p>
            ) : (
              <ul className="space-y-1">
                {Object.entries(sectionIssues).flatMap(([sectionIdx, issues]) =>
                  issues.map((issue, j) => (
                    <li key={`${sectionIdx}-${j}`}>
                      <button
                        onClick={() => (issue === 'Campaign name' ? focusName() : setWizardStep(Number(sectionIdx)))}
                        className="w-full text-left flex items-start gap-1.5 text-caption text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors py-0.5 min-h-6"
                      >
                        <span className="h-1 w-1 rounded-full bg-amber-500 mt-1.5 flex-shrink-0" />
                        <span className="leading-snug">{issue}</span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>

          {/* Live stats */}
          {(selectedContactIds.length > 0 || steps.length > 0) && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 mb-3">
              <p className="text-micro font-bold text-[var(--text-secondary)] mb-2 flex items-center gap-1.5">
                <Zap className="h-3 w-3 text-[var(--indigo-text)]" />
                Quick stats
              </p>
              <div className="space-y-1.5">
                {selectedContactIds.length > 0 && (
                  <StatRow label="Recipients" value={selectedContactIds.length.toLocaleString()} />
                )}
                {emailSteps.length > 0 && (
                  <>
                    <StatRow label="Email steps" value={emailSteps.length} />
                    <StatRow label="Total sends" value={(emailSteps.length * selectedContactIds.length).toLocaleString()} accent="indigo" />
                  </>
                )}
              </div>
            </div>
          )}

        </aside>

        {/* Main */}
        <div className="flex-1 overflow-y-auto px-6 py-5 pb-16">

          {/* ════════ STEP 1 — Settings ════════ */}
          {wizardStep === 0 && (
            <div className="max-w-4xl mx-auto space-y-4">
              {/* Identity */}
              <SectionCard
                icon={Rocket}
                title="Campaign identity"
                description="Name your campaign and choose your primary sending account"
                accent="indigo"
              >
                <div className="space-y-4">
                  <Field label="Campaign name">
                    <input
                      type="text"
                      value={campaignForm.name}
                      onChange={(e) => setCampaignForm({ ...campaignForm, name: e.target.value })}
                      placeholder="e.g. Q1 Enterprise Outreach"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-heading font-medium text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] placeholder:font-normal focus:border-[var(--indigo)] focus:outline-none focus:ring-2 focus:ring-[var(--indigo-subtle)] transition-all"
                    />
                  </Field>

                  <Field label="Primary sending account" hint="The default account that will be used for sends">
                    <select
                      value={campaignForm.smtp_account_id || ''}
                      onChange={(e) => setCampaignForm({ ...campaignForm, smtp_account_id: e.target.value || undefined })}
                      className={inputCls}
                    >
                      <option value="">Select an account…</option>
                      {(smtpAccounts || []).map((a: SmtpAccount) => (
                        <option key={a.id} value={a.id}>{a.label && a.label !== a.email_address ? `${a.label} - ${a.email_address}` : a.email_address}</option>
                      ))}
                    </select>
                    {(smtpAccounts || []).length === 0 && (
                      <div className="mt-2 p-2.5 rounded-lg bg-amber-500/8 border border-amber-500/15 flex items-start gap-2">
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-px" />
                        <p className="text-caption text-amber-700 dark:text-amber-400">
                          No sending accounts yet.{' '}
                          <Link to="/email-accounts" className="font-semibold underline">Add one to continue</Link>.
                        </p>
                      </div>
                    )}
                  </Field>

                  {/* Sender rotation pool */}
                  {(smtpAccounts || []).length > 1 && (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-4">
                      <div className="flex items-center gap-2 mb-1">
                        <RotateCcw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                        <h3 className="text-body font-semibold text-[var(--text-primary)]">Sender rotation pool</h3>
                        <span className="text-micro font-medium text-[var(--text-tertiary)] bg-[var(--bg-surface)] px-1.5 py-0.5 rounded">Optional</span>
                      </div>
                      <p className="text-caption text-[var(--text-secondary)] mb-3 leading-snug">
                        Distribute sends across multiple accounts to protect reputation and boost deliverability.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(smtpAccounts || []).map((a: SmtpAccount) => {
                          const isSelected = senderPoolIds.includes(a.id);
                          return (
                            <label
                              key={a.id}
                              className={cn(
                                'flex items-center gap-2.5 p-2.5 rounded-lg cursor-pointer transition-all border',
                                isSelected
                                  ? 'bg-[var(--indigo-subtle)] border-[var(--indigo-subtle)]'
                                  : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] hover:border-[var(--border-default)]'
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={(e) => {
                                  if (e.target.checked) setSenderPoolIds([...senderPoolIds, a.id]);
                                  else setSenderPoolIds(senderPoolIds.filter((id) => id !== a.id));
                                }}
                                className="h-3.5 w-3.5 rounded border-[var(--border-default)] accent-[var(--indigo)]"
                              />
                              <div className="flex-1 min-w-0">
                                <p className="text-body font-semibold text-[var(--text-primary)] truncate">{a.label}</p>
                                <p className="text-micro text-[var(--text-tertiary)]">{a.email_address} · {formatDailyLimit(a.daily_send_limit)}/day</p>
                              </div>
                              <span className={cn(
                                'inline-flex items-center px-1.5 h-[18px] rounded text-micro font-bold flex-shrink-0',
                                a.health_score >= 80 ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                  : a.health_score >= 50 ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                                  : 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
                              )}>
                                {a.health_score}%
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {smartDefaults && (
                    <p className="flex items-start gap-1.5 text-caption text-[var(--text-tertiary)]" data-smart-defaults>
                      <Sparkles className="h-3 w-3 mt-0.5 flex-shrink-0 text-[var(--indigo-text)]" />
                      <span>
                        Set up for you: {smartDefaults.mailboxes > 1
                          ? `sends rotate across your ${smartDefaults.mailboxes} healthy mailboxes`
                          : 'sends from your healthiest mailbox'}
                        {smartDefaults.limit ? `, up to ${smartDefaults.limit.toLocaleString()} a day - what they can send between them` : ''}
                        , on {BROWSER_TZ.replace(/_/g, ' ')} time. Change anything.
                      </span>
                    </p>
                  )}
                </div>
              </SectionCard>

              {/* Schedule + Rate */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <SectionCard
                  icon={Clock}
                  title="Sending schedule"
                  description="When emails will be delivered"
                  accent="amber"
                  action={
                    <Link to="/schedules" className="text-caption font-medium text-[var(--indigo-text)] hover:underline whitespace-nowrap">
                      Manage saved →
                    </Link>
                  }
                >
                  <div className="space-y-4">
                    {savedSchedules.length > 0 && (
                      <div className="rounded-lg border border-[var(--indigo-subtle)] bg-[var(--indigo-subtle)] p-2.5">
                        <label htmlFor="campaign-quick-schedule" className="block text-micro font-bold text-[var(--indigo-text)] mb-1.5">
                          Quick apply saved schedule
                        </label>
                        <select
                          id="campaign-quick-schedule"
                          onChange={(e) => {
                            const s = savedSchedules.find((x) => x.id === e.target.value);
                            if (s) applySchedule(s);
                            e.target.value = '';
                          }}
                          className={inputCls}
                          defaultValue=""
                        >
                          <option value="" disabled>Choose a schedule…</option>
                          {savedSchedules.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}{s.is_default ? ' (default)' : ''} — {s.send_window_start}–{s.send_window_end} {s.timezone}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <Field label="Timezone">
                      <input
                        type="text"
                        value={campaignForm.timezone || 'UTC'}
                        onChange={(e) => setCampaignForm({ ...campaignForm, timezone: e.target.value })}
                        className={inputCls}
                      />
                    </Field>

                    <div className="grid grid-cols-2 gap-3">
                      <Field label="Start">
                        <input
                          type="time"
                          value={campaignForm.send_window_start || '09:00'}
                          onChange={(e) => setCampaignForm({ ...campaignForm, send_window_start: e.target.value })}
                          className={inputCls}
                        />
                      </Field>
                      <Field label="End">
                        <input
                          type="time"
                          value={campaignForm.send_window_end || '17:00'}
                          onChange={(e) => setCampaignForm({ ...campaignForm, send_window_end: e.target.value })}
                          className={inputCls}
                        />
                      </Field>
                    </div>

                    <Field label="Active days">
                      <div className="flex gap-1.5">
                        {DAYS.map((day, i) => {
                          const isActive = (campaignForm.send_days || []).includes(day);
                          return (
                            <button
                              key={day}
                              type="button"
                              onClick={() => {
                                const current = campaignForm.send_days || [];
                                setCampaignForm({
                                  ...campaignForm,
                                  send_days: isActive
                                    ? current.filter((d: string) => d !== day)
                                    : [...current, day],
                                });
                              }}
                              className={cn(
                                'flex-1 py-2 rounded-md text-caption font-semibold transition-all',
                                isActive
                                  ? 'bg-[var(--indigo)] text-white shadow-sm'
                                  : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] border border-[var(--border-subtle)]'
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
                    <Field label="Extra closed days" hint="Nothing goes out on these, on top of the closed days in Settings.">
                      <BlackoutDatesEditor
                        idPrefix="campaign"
                        value={campaignForm.blackout_dates || []}
                        onChange={(next) => setCampaignForm({ ...campaignForm, blackout_dates: next })}
                      />
                    </Field>
                  </div>
                </SectionCard>

                <SectionCard
                  icon={Gauge}
                  title="Rate controls"
                  description="Protect your sender reputation"
                  accent="emerald"
                >
                  <div className="space-y-4">
                    <Field label="Daily limit" hint="Set 0 for unlimited sends" controlId="campaign-daily-limit">
                      <div className="flex items-center gap-2">
                        <input
                          id="campaign-daily-limit"
                          type="number" min="0"
                          value={campaignForm.daily_limit ?? 50}
                          onChange={(e) => setCampaignForm({ ...campaignForm, daily_limit: parseInt(e.target.value) || 0 })}
                          className={inputCls}
                        />
                        <span className="text-caption text-[var(--text-tertiary)] whitespace-nowrap font-medium">/ day</span>
                      </div>
                    </Field>

                    <Field label="Delay between emails" hint="Random delay added between each individual send">
                      <div className="flex items-center gap-2">
                        <input
                          aria-label="Minimum delay between emails"
                          type="number" min="0"
                          value={campaignForm.delay_between_emails_min ?? 50}
                          onChange={(e) => setCampaignForm({ ...campaignForm, delay_between_emails_min: parseInt(e.target.value) || 0 })}
                          className={inputCls}
                        />
                        <span className="text-caption font-medium text-[var(--text-tertiary)]">to</span>
                        <input
                          aria-label="Maximum delay between emails"
                          type="number" min="0"
                          value={campaignForm.delay_between_emails_max ?? 200}
                          onChange={(e) => setCampaignForm({ ...campaignForm, delay_between_emails_max: parseInt(e.target.value) || 0 })}
                          className={inputCls}
                        />
                        <span className="text-caption text-[var(--text-tertiary)] whitespace-nowrap font-medium">sec</span>
                      </div>
                    </Field>

                    {/* Visual capacity hint */}
                    <div className="rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-3">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-caption font-medium text-[var(--text-secondary)]">Est. throughput</span>
                        <span className="text-caption font-bold text-[var(--text-primary)] tabular">
                          ~{Math.floor(3600 / Math.max(1, ((campaignForm.delay_between_emails_min ?? 50) + (campaignForm.delay_between_emails_max ?? 200)) / 2))}/hour
                        </span>
                      </div>
                      <p className="text-micro text-[var(--text-tertiary)] leading-snug">
                        Capped by daily limit, then split by send window length.
                      </p>
                    </div>
                  </div>
                </SectionCard>
              </div>

              {/* Behaviour & Tracking */}
              <SectionCard
                icon={Shield}
                title="Behaviour & tracking"
                description="Control how your campaign responds and what data it collects"
                accent="violet"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <ToggleSwitch
                    checked={campaignForm.stop_on_reply !== false}
                    onChange={(v) => setCampaignForm({ ...campaignForm, stop_on_reply: v })}
                    label="Stop on reply"
                    description="Pause sending when a contact replies"
                    icon={MessageSquare}
                  />
                  <ToggleSwitch
                    checked={campaignForm.send_in_recipient_timezone === true}
                    onChange={(v) => setCampaignForm({ ...campaignForm, send_in_recipient_timezone: v })}
                    label="Use each recipient's local time"
                    description="Your sending window follows their clock, not yours"
                    icon={Globe}
                  />
                  <ToggleSwitch
                    checked={campaignForm.ab_auto_promote === true}
                    onChange={(v) => setCampaignForm({ ...campaignForm, ab_auto_promote: v })}
                    label="Auto-pick the A/B winner"
                    description="Once a variant wins significantly, send only that one"
                    icon={Trophy}
                  />
                  <ToggleSwitch
                    checked={campaignForm.track_opens !== false}
                    onChange={(v) => setCampaignForm({ ...campaignForm, track_opens: v })}
                    label="Track opens"
                    description="Detect when recipients open your emails"
                    icon={Eye}
                  />
                  <ToggleSwitch
                    checked={campaignForm.track_clicks !== false}
                    onChange={(v) => setCampaignForm({ ...campaignForm, track_clicks: v })}
                    label="Track clicks"
                    description="Monitor click-throughs on your links"
                    icon={MousePointerClick}
                  />
                  <ToggleSwitch
                    checked={campaignForm.include_unsubscribe === true}
                    onChange={(v) => setCampaignForm({ ...campaignForm, include_unsubscribe: v })}
                    label="Unsubscribe link"
                    description="Add a footer opt-out link to all emails"
                    icon={Mail}
                  />
                </div>
              </SectionCard>

              <div className="flex justify-between pt-2">
                <Button variant="secondary" onClick={() => setWizardStep(2)}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Audience
                </Button>
                <Button onClick={() => setWizardStep(0)}>
                  Continue to sending
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}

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
              <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
                {/* Flow Canvas */}
                <div className={cn('rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden flex flex-col', editingEmail ? 'lg:col-span-3' : 'lg:col-span-5')}>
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
                <div className="lg:col-span-2">
                  {steps[editingStep]?.step_type === 'email' ? (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky top-4 overflow-hidden">
                      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--indigo-subtle)] border border-[rgba(47,63,156,0.18)] flex-shrink-0">
                            <Mail className="h-3 w-3 text-[var(--indigo-text)]" />
                          </span>
                          <div className="min-w-0">
                            <p className="text-body font-semibold text-[var(--text-primary)]">Email editor</p>
                            <p className="text-micro text-[var(--text-tertiary)]">Step {(editingStep ?? 0) + 1} of {steps.length}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setShowAiModal(true)}
                            className="inline-flex items-center gap-1 px-2 h-7 rounded-md bg-[var(--indigo)] text-white text-caption font-semibold hover:bg-[var(--indigo-hover)] transition-all"
                          >
                            <Sparkles className="h-3 w-3" />
                            AI
                          </button>
                          <PersonalizationDropdown onInsert={insertPersonalization} />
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
                              subject={steps[editingStep].subject || '(no subject)'}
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
                          <span className="text-caption text-[var(--text-tertiary)]">Insert into {activeField === 'subject' ? 'subject' : 'body'}:</span>
                          {['first_name', 'company', 'job_title', 'website', 'city'].map((t) => (
                            <button
                              key={t}
                              type="button"
                              // Keep focus (and the caret) where it is: mousedown would blur the editor.
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertPersonalization(`{{${t}}}`)}
                              className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-caption font-medium text-[var(--text-secondary)] hover:border-[var(--indigo)]/50 hover:text-[var(--indigo-text)] hover:bg-[var(--indigo-subtle)] transition-colors"
                              title={`Insert {{${t}}}`}
                            >
                              <span className="font-mono text-micro opacity-60">{'{}'}</span>
                              {TAG_LABELS[t] || t}
                            </button>
                          ))}
                        </div>

                        {/* The sign-off: the sending mailbox's own signature. */}
                        <SignatureControl
                          bodyHtml={steps[editingStep].body_html || ''}
                          signers={signers}
                          missingElsewhere={emailSteps.filter((e) => e !== steps[editingStep] && !hasSignatureTag(e.body_html)).length}
                          onAddHere={() => window.dispatchEvent(new CustomEvent('rte-insert-text', { detail: { text: SIGNATURE_BLOCK, atEnd: true } }))}
                          onAddEverywhere={() => {
                            setSteps((all) => all.map((st) => {
                              if (st.step_type !== 'email') return st;
                              const b = (st as any).body_html_b as string | undefined;
                              return {
                                ...st,
                                body_html: hasSignatureTag(st.body_html) ? st.body_html : `${st.body_html || ''}${SIGNATURE_BLOCK}`,
                                // Version B of an A/B test signs off too.
                                ...(b && !hasSignatureTag(b) ? { body_html_b: `${b}${SIGNATURE_BLOCK}` } : {}),
                              } as typeof st;
                            }));
                            // The editor reads its content once; remount it on the new copy.
                            setEditorRev((r) => r + 1);
                          }}
                        />

                        {/* Body — WYSIWYG */}
                        <Field label="Email body">
                          <div onFocusCapture={() => setActiveField('body')}>
                            <RichTextEditor
                              key={`${editingStep}-${editorRev}`}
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
                            subject={steps[editingStep].subject || '(no subject)'}
                            bodyHtml={steps[editingStep].body_html || ''}
                            signers={signers}
                            people={selectedContactsPreview}
                          />
                        )}

                        {/* Skip if replied */}
                        <ToggleSwitch
                          checked={steps[editingStep].skip_if_replied === true}
                          onChange={(v) => updateStep(editingStep, { skip_if_replied: v })}
                          label="Skip if replied"
                          description="Don't send if the contact already replied"
                          icon={SkipForward}
                        />

                        {/* A/B Subject Testing */}
                        <ABSection
                          title="A/B test the subject"
                          variantA={steps[editingStep].subject || ''}
                          variantB={(steps[editingStep] as any).subject_b || ''}
                          onChangeB={(val) => setSteps(steps.map((s, i) => i === editingStep ? ({ ...s, subject_b: val } as any) : s))}
                          onClear={() => setSteps(steps.map((s, i) => i === editingStep ? ({ ...s, subject_b: '' } as any) : s))}
                          variantBPlaceholder="Alternate subject line…"
                          variantALabel="Variant A (current subject)"
                        />

                        {/* A/B Body Testing */}
                        <ABSection
                          title="A/B test the body"
                          variantA={(steps[editingStep].body_html || '').replace(/<[^>]*>/g, '').slice(0, 100) + ((steps[editingStep].body_html || '').length > 100 ? '…' : '')}
                          variantB={(steps[editingStep] as any).body_html_b || ''}
                          onChangeB={(val) => setSteps(steps.map((s, i) => i === editingStep ? ({ ...s, body_html_b: val } as any) : s))}
                          onClear={() => setSteps(steps.map((s, i) => i === editingStep ? ({ ...s, body_html_b: '' } as any) : s))}
                          variantBPlaceholder="Alternative email body HTML…"
                          variantALabel="Variant A (current body)"
                          isTextarea
                        />

                        {/* Send test — always available so you can preview a step in your inbox */}
                        {(() => {
                          const accounts = smtpAccounts || [];
                          const effectiveSmtp = campaignForm.smtp_account_id || testSmtpId;
                          const hasBody = !!(steps[editingStep].body_html || '').replace(/<[^>]*>/g, '').trim();
                          return (
                            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
                              <p className="text-caption font-semibold text-[var(--text-secondary)] mb-2 flex items-center gap-1.5">
                                <Send className="h-3 w-3" />
                                Send test email
                              </p>

                              {accounts.length === 0 ? (
                                <div className="flex items-start gap-2 text-caption text-[var(--text-tertiary)] leading-snug">
                                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500 flex-shrink-0 mt-px" />
                                  <span>
                                    Connect a sending account in{' '}
                                    <button
                                      type="button"
                                      onClick={() => setWizardStep(0)}
                                      className="font-semibold text-[var(--indigo-text)] hover:underline"
                                    >
                                      Settings
                                    </button>{' '}
                                    to send yourself a test.
                                  </span>
                                </div>
                              ) : (
                                <div className="space-y-2">
                                  {/* Sender picker — only needed when the campaign sender isn't set yet */}
                                  {!campaignForm.smtp_account_id && (
                                    <select
                                      aria-label="Send test email from"
                                      value={testSmtpId}
                                      onChange={(e) => setTestSmtpId(e.target.value)}
                                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-caption text-[var(--text-primary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-1 focus:ring-[var(--indigo-subtle)] transition-all"
                                    >
                                      <option value="">Send from…</option>
                                      {accounts.map((a: SmtpAccount) => (
                                        <option key={a.id} value={a.id}>
                                          {a.email_address}{a.label && a.label !== a.email_address ? ` (${a.label})` : ''}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  <div className="flex gap-2">
                                    <input
                                      aria-label="Send test email to"
                                      type="email"
                                      value={testEmailTo}
                                      onChange={(e) => setTestEmailTo(e.target.value)}
                                      placeholder="your@email.com"
                                      className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-caption text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-1 focus:ring-[var(--indigo-subtle)] transition-all"
                                    />
                                    <button
                                      type="button"
                                      /* The four reasons below were already
                                         written here, as a nested ternary, and
                                         never once appeared: a disabled control
                                         dispatches no pointer events so its
                                         title is not shown. `disabled` is kept
                                         only for the in-flight case, where the
                                         label already says so. */
                                      disabled={sendingTest}
                                      {...blockedProps(firstBlocker([
                                        [!effectiveSmtp, 'Choose a sending account'],
                                        [!testSubject, 'Add a subject line first'],
                                        [!hasBody, 'Write an email body first'],
                                        [!testEmailTo, 'Enter a recipient'],
                                      ]), async () => {
                                        setSendingTest(true);
                                        try {
                                          const result = await smtpApi.sendTestEmail(effectiveSmtp, {
                                            to: testEmailTo,
                                            subject: testSubject,
                                            body_html: steps[editingStep].body_html || '',
                                          });
                                          if (result.success) toast.success(result.message || 'Test sent!');
                                          else toast.error(result.error || 'Failed');
                                        } catch (err: any) {
                                          toast.error(err.response?.data?.error || 'Send failed');
                                        }
                                        setSendingTest(false);
                                      })}
                                      className={cn(
                                        'inline-flex items-center gap-1 px-3 rounded-md bg-[var(--indigo)] text-white text-caption font-semibold disabled:opacity-40 hover:bg-[var(--indigo-hover)] transition-colors',
                                        (!effectiveSmtp || !testSubject || !hasBody || !testEmailTo) && BLOCKED_CLASS,
                                      )}
                                    >
                                      <Send className="h-3 w-3" />
                                      {sendingTest ? '…' : 'Send'}
                                    </button>
                                  </div>
                                  <p className="text-micro text-[var(--text-tertiary)] leading-snug">
                                    Tags like <span className="font-data">{'{{first_name}}'}</span> are filled with sample data (Alex Morgan @ Acme Inc) so the test reads like the real thing.
                                  </p>
                                </div>
                              )}
                            </div>
                          );
                        })()}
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
          {wizardStep === 2 && (
            <div className="max-w-3xl mx-auto space-y-4">
              <SectionCard
                icon={Users}
                title="Recipients"
                description="Who will receive this campaign"
                accent="emerald"
                action={selectedContactIds.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5 px-2 h-6 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-caption font-semibold">
                    <CheckCircle2 className="h-3 w-3" />
                    {selectedContactIds.length.toLocaleString()} selected
                  </span>
                ) : undefined}
              >
                {selectedContactIds.length === 0 ? (
                  <div className="text-center py-12">
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] mx-auto mb-4">
                      <Users className="h-6 w-6 text-[var(--text-tertiary)]" strokeWidth={1.5} />
                    </div>
                    <h3 className="text-heading font-semibold text-[var(--text-primary)] mb-1">No recipients yet</h3>
                    <p className="text-body text-[var(--text-secondary)] mb-5 max-w-xs mx-auto leading-snug">
                      Add individual contacts or pull from your saved lists to start populating the campaign.
                    </p>
                    <div className="flex items-center gap-2 justify-center">
                      <Button onClick={() => setShowContactModal(true)}>
                        <UserPlus className="h-3.5 w-3.5" />
                        Add contacts
                      </Button>
                      <Button variant="secondary" onClick={() => navigate('/contacts/import')}>
                        Import CSV
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {audienceDiff && (
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-caption text-[var(--text-primary)] flex items-center gap-1.5 shadow-[inset_3px_0_0_theme(colors.amber.500)]">
                        <span className="font-semibold">Unsaved audience changes:</span>
                        {audienceDiff.added > 0 && <span>+{audienceDiff.added} to add</span>}
                        {audienceDiff.added > 0 && audienceDiff.removed > 0 && <span>·</span>}
                        {audienceDiff.removed > 0 && <span>-{audienceDiff.removed} to remove</span>}
                        <span className="text-[var(--text-tertiary)]">— save to apply</span>
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
                        <p className="text-micro text-[var(--text-tertiary)] font-bold">Recipients</p>
                        <p className="text-title font-bold text-[var(--text-primary)] tabular leading-tight mt-0.5">
                          {selectedContactIds.length.toLocaleString()}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
                        <p className="text-micro text-[var(--text-tertiary)] font-bold">Email steps</p>
                        <p className="text-title font-bold text-[var(--text-primary)] tabular leading-tight mt-0.5">
                          {emailSteps.length}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--indigo-subtle)] p-3">
                        <p className="text-micro text-[var(--indigo-text)] font-bold">Total sends</p>
                        <p className="text-title font-bold text-[var(--indigo-text)] tabular leading-tight mt-0.5">
                          {(emailSteps.length * selectedContactIds.length).toLocaleString()}
                        </p>
                      </div>
                    </div>

                    {/* Selected recipients — full, scrollable, each removable */}
                    {selectedContactIds.length > 0 && (
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3">
                        <div className="flex items-center justify-between mb-2.5">
                          <p className="text-caption font-bold text-[var(--text-secondary)]">
                            Selected recipients ({selectedContactIds.length.toLocaleString()})
                          </p>
                          <div className="flex items-center gap-1.5">
                            <Button variant="secondary" size="sm" onClick={() => setShowContactModal(true)}>
                              Add more
                            </Button>
                            <button
                              onClick={() => setSelectedContactIds([])}
                              className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-caption font-medium text-[var(--text-tertiary)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                              title="Remove all recipients"
                            >
                              <X className="h-3 w-3" /> Clear all
                            </button>
                          </div>
                        </div>
                        <div className="space-y-1.5 max-h-[320px] overflow-y-auto pr-0.5">
                          {(selectedContactsPreview || []).map((c: any) => {
                            const fullName = [c.first_name, c.last_name].filter(Boolean).join(' ');
                            return (
                              <div key={c.id} className="group flex items-center gap-2.5 px-2 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                                <Avatar name={fullName || c.email} email={c.email} size="sm" />
                                <div className="flex-1 min-w-0">
                                  <p className="text-body font-medium text-[var(--text-primary)] truncate">{fullName || c.email}</p>
                                  {fullName && <p className="text-micro text-[var(--text-tertiary)] truncate">{c.email}</p>}
                                </div>
                                {c.company && (
                                  <span className="hidden sm:flex items-center gap-1 text-micro text-[var(--text-tertiary)] flex-shrink-0">
                                    <Building2 className="h-3 w-3" />
                                    <span className="truncate max-w-[120px]">{c.company}</span>
                                  </span>
                                )}
                                <button aria-label="Remove from campaign"
                                  onClick={() => toggleContact(c.id)}
                                  className="flex items-center justify-center h-6 w-6 rounded-md text-[var(--text-tertiary)] hover:text-rose-500 hover:bg-rose-500/10 transition-colors flex-shrink-0"
                                  title="Remove from campaign"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            );
                          })}
                          {selectedContactIds.length > (selectedContactsPreview || []).length && (
                            <p className="text-caption text-[var(--text-tertiary)] text-center pt-1.5">
                              {(selectedContactIds.length - (selectedContactsPreview || []).length).toLocaleString()} more not shown — use “Add more” to manage the full list.
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </SectionCard>

              <div className="flex justify-between">
                <Button variant="secondary" onClick={() => setWizardStep(1)}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Sequence
                </Button>
                <Button onClick={() => setWizardStep(3)}>
                  Continue to review
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}

          {/* ════════ STEP 4 — Review ════════ */}
          {wizardStep === 3 && (() => {
            const delaySteps = steps.filter((s) => s.step_type === 'delay');
            const totalSends = emailSteps.length * selectedContactIds.length;
            const avgDelaySec = ((campaignForm.delay_between_emails_min ?? 50) + (campaignForm.delay_between_emails_max ?? 200)) / 2;
            const sendsPerHour = avgDelaySec > 0 ? Math.floor(3600 / avgDelaySec) : 3600;
            const [startH = 0, startM = 0] = (campaignForm.send_window_start || '00:00').split(':').map(Number);
            const [endH = 23, endM = 59] = (campaignForm.send_window_end || '23:59').split(':').map(Number);
            const startMinuteOfDay = startH * 60 + startM;
            const endMinuteOfDay = endH * 60 + endM;
            // Overnight windows (e.g. 22:00-06:00) wrap past midnight, mirroring
            // the wrap-around handling in sequence.service.ts's isWithinSendWindow.
            const windowMinutes = endMinuteOfDay >= startMinuteOfDay
              ? endMinuteOfDay - startMinuteOfDay
              : (24 * 60 - startMinuteOfDay) + endMinuteOfDay;
            const windowHours = windowMinutes / 60;
            const activeDaysPerWeek = (campaignForm.send_days || []).length || 5;
            const dailyCapacity = Math.min(
              campaignForm.daily_limit && campaignForm.daily_limit > 0 ? campaignForm.daily_limit : Infinity,
              sendsPerHour * windowHours
            );
            const effectiveDailyCapacity = isFinite(dailyCapacity) ? dailyCapacity : totalSends;
            const weeklyCapacity = effectiveDailyCapacity * activeDaysPerWeek;
            const estDays = totalSends > 0 && weeklyCapacity > 0 ? Math.ceil((totalSends / weeklyCapacity) * 7) : 0;
            const estLabel = estDays === 0 ? '—'
              : estDays === 1 ? '~1 day'
              : estDays <= 7 ? `~${estDays} days`
              : `~${Math.ceil(estDays / 7)} weeks`;

            const healthChecks = [
              { label: 'Campaign name set', ok: !!campaignForm.name },
              { label: 'Sending account selected', ok: !!campaignForm.smtp_account_id },
              { label: 'At least one email step', ok: emailSteps.length > 0 },
              { label: 'All emails have subject', ok: emailSteps.every((s) => !!s.subject) },
              { label: 'All emails have body', ok: emailSteps.every((s) => !!s.body_html) },
              { label: 'Recipients added', ok: selectedContactIds.length > 0 },
              { label: 'Active days selected', ok: (campaignForm.send_days || []).length > 0 },
              { label: 'Daily limit configured', ok: (campaignForm.daily_limit ?? 0) >= 0 },
            ];
            const passedChecks = healthChecks.filter((c) => c.ok).length;
            const healthPct = (passedChecks / healthChecks.length) * 100;

            const smtpAccount = (smtpAccounts || []).find((a: SmtpAccount) => a.id === campaignForm.smtp_account_id);
            const reviewReady = passedChecks === healthChecks.length;

            return (
              <div className="max-w-5xl mx-auto space-y-4">
                {/* How it will send, in one line - set up for you, changed
                    here if needed, never a step to wade through first. */}
                {(() => {
                  const pool = senderPoolIds.length || (campaignForm.smtp_account_id ? 1 : 0);
                  const days = (campaignForm.send_days || []).map((d) => DAY_LABELS[DAYS.indexOf(d)]).filter(Boolean);
                  const dayText = days.length === 5 && days.join() === 'Mon,Tue,Wed,Thu,Fri' ? 'weekdays' : days.length === 7 ? 'every day' : days.join(', ');
                  return (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3" data-review-sending>
                      <Send className="h-4 w-4 flex-shrink-0 text-[var(--indigo-text)]" />
                      <p className="min-w-0 flex-1 text-body text-[var(--text-secondary)]">
                        <span className="font-semibold text-[var(--text-primary)]">Sending</span>{' '}
                        {pool > 1 ? `from ${pool} mailboxes` : smtpAccount ? `from ${smtpAccount.email_address}` : 'from no mailbox yet'}
                        {campaignForm.daily_limit ? `, up to ${campaignForm.daily_limit} a day` : ''}
                        {`, ${dayText} ${campaignForm.send_window_start || '09:00'}-${campaignForm.send_window_end || '17:00'}`}
                        {campaignForm.send_in_recipient_timezone ? " in each person's time zone" : ` ${campaignForm.timezone || ''}`}
                      </p>
                      <button onClick={() => setWizardStep(0)} className="text-caption font-semibold text-[var(--indigo-text)] hover:underline">Change</button>
                    </div>
                  );
                })()}

                {/* KPI strip */}
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                  <StatCard label="Recipients" value={selectedContactIds.length.toLocaleString()} icon={Users} accent="indigo" />
                  <StatCard label="Email steps" value={emailSteps.length} icon={Mail} accent="emerald" />
                  <StatCard label="Wait steps" value={delaySteps.length} icon={Clock} accent="amber" />
                  <StatCard label="Total sends" value={totalSends.toLocaleString()} icon={Send} accent="violet" />
                  <StatCard label="Est. completion" value={estLabel} icon={Timer} accent="rose" />
                </div>

                {/* Health checks + Sequence preview */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <SectionCard
                    icon={ShieldCheck}
                    title="Health checks"
                    description={`${passedChecks} of ${healthChecks.length} passed`}
                    accent={reviewReady ? 'emerald' : 'amber'}
                  >
                    <div className="mb-3">
                      <div className="h-1.5 rounded-full overflow-hidden bg-[var(--bg-elevated)]">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all duration-700',
                            reviewReady ? 'bg-emerald-500' : 'bg-amber-500'
                          )}
                          style={{ width: `${healthPct}%` }}
                        />
                      </div>
                    </div>
                    <ul className="space-y-1.5">
                      {healthChecks.map((c, i) => (
                        <li key={i} className="flex items-center gap-2 text-body">
                          <span className={cn(
                            'flex h-4 w-4 items-center justify-center rounded-full flex-shrink-0',
                            c.ok ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                          )}>
                            {c.ok ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : <X className="h-2.5 w-2.5" strokeWidth={3} />}
                          </span>
                          <span className={c.ok ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)] font-medium'}>
                            {c.label}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </SectionCard>

                  <SectionCard
                    icon={Layers}
                    title="Sequence timeline"
                    description={`${steps.length} step${steps.length !== 1 ? 's' : ''} in this campaign`}
                    accent="indigo"
                  >
                    {steps.length === 0 ? (
                      <p className="text-body text-[var(--text-tertiary)] py-4 text-center">No sequence steps yet</p>
                    ) : (
                      <div className="space-y-1.5 max-h-[260px] overflow-y-auto">
                        {steps.map((step, i) => (
                          <div key={i} className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                            <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface)] text-micro font-bold text-[var(--text-secondary)] border border-[var(--border-subtle)] tabular">
                              {i + 1}
                            </span>
                            {step.step_type === 'email' ? (
                              <>
                                <Mail className="h-3.5 w-3.5 text-[var(--indigo-text)] flex-shrink-0" />
                                <div className="flex-1 min-w-0">
                                  <p className="text-body font-medium text-[var(--text-primary)] truncate">
                                    {step.thread_mode === 'reply' ? 'Reply in same thread' : (step.subject || 'Reply in same thread')}
                                  </p>
                                  {(step as any).subject_b && (
                                    <p className="text-micro text-[var(--text-tertiary)] truncate">
                                      A/B: "{(step as any).subject_b}"
                                    </p>
                                  )}
                                </div>
                              </>
                            ) : step.step_type === 'delay' ? (
                              <>
                                <Clock className="h-3.5 w-3.5 text-amber-500 flex-shrink-0" />
                                <p className="text-body text-[var(--text-secondary)]">
                                  Wait {step.delay_days || 0}d {step.delay_hours || 0}h {step.delay_minutes || 0}m
                                </p>
                              </>
                            ) : (
                              <>
                                <Settings className="h-3.5 w-3.5 text-[var(--text-tertiary)] flex-shrink-0" />
                                <p className="text-body text-[var(--text-secondary)] capitalize">{step.step_type}</p>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </SectionCard>
                </div>

                {/* The last look before it goes: the whole sequence as one
                    real person on the list gets it, rendered by the send
                    path from what is on screen now, saved or not. */}
                <ContactPreviewPanel
                  campaignId={isEdit ? id! : null}
                  audience={selectedContactsPreview}
                  draft={previewDraft}
                />

                {/* Capacity over time visualization */}
                {totalSends > 0 && (
                  <SectionCard
                    icon={TrendingUp}
                    title="Daily send capacity"
                    description={`${Math.round(effectiveDailyCapacity).toLocaleString()} emails/day · ${activeDaysPerWeek} active days/week`}
                    accent="violet"
                  >
                    <CapacityChart
                      totalSends={totalSends}
                      dailyCapacity={effectiveDailyCapacity}
                      sendDays={campaignForm.send_days || []}
                      estDays={estDays}
                    />
                  </SectionCard>
                )}

                {/* Settings summary */}
                <SectionCard icon={Settings} title="Settings summary" description="Configured options for this campaign" accent="indigo">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-3 text-body">
                    {[
                      { label: 'Campaign name', value: campaignForm.name || '—' },
                      { label: 'Primary sender', value: smtpAccount ? `${smtpAccount.label} (${smtpAccount.email_address})` : '—' },
                      { label: 'Send window', value: `${campaignForm.send_window_start} – ${campaignForm.send_window_end} (${campaignForm.timezone})` },
                      { label: 'Active days', value: (campaignForm.send_days || []).map((d: string) => d.slice(0, 3).charAt(0).toUpperCase() + d.slice(1, 3)).join(', ') || '—' },
                      { label: 'Daily limit', value: campaignForm.daily_limit ? `${campaignForm.daily_limit} emails` : 'Unlimited' },
                      { label: 'Send delay', value: `${campaignForm.delay_between_emails_min ?? 50}s – ${campaignForm.delay_between_emails_max ?? 200}s` },
                      { label: 'Stop on reply', value: campaignForm.stop_on_reply !== false ? 'Enabled' : 'Disabled' },
                      { label: 'Tracking', value: [campaignForm.track_opens !== false && 'Opens', campaignForm.track_clicks !== false && 'Clicks'].filter(Boolean).join(', ') || 'None' },
                      { label: 'Unsubscribe link', value: campaignForm.include_unsubscribe ? 'Included' : 'Not included' },
                      (campaignForm.blackout_dates || []).length > 0
                        ? { label: 'Extra closed days', value: `${(campaignForm.blackout_dates || []).length}, on top of your account's` }
                        : null,
                      senderPoolIds.length > 0 ? { label: 'Sender rotation', value: `${senderPoolIds.length} accounts` } : null,
                    ].filter(Boolean).map(({ label, value }: any) => (
                      <div key={label}>
                        <dt className="text-micro text-[var(--text-tertiary)] font-bold mb-0.5">{label}</dt>
                        <dd className="font-medium text-[var(--text-primary)]">{value}</dd>
                      </div>
                    ))}
                  </div>
                </SectionCard>

                {/* When to start — explicit choice so nothing fires by surprise */}
                <SectionCard icon={Clock} title="When should it start?" description="Choose to send now or schedule the first email." accent="indigo">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setSendMode('now')}
                      className={cn(
                        'flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors',
                        sendMode === 'now' ? 'border-[var(--indigo)]/40 bg-[var(--indigo-subtle)]/50' : 'border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]'
                      )}
                    >
                      <span className={cn('flex h-8 w-8 items-center justify-center rounded-lg flex-shrink-0', sendMode === 'now' ? 'bg-[var(--indigo-subtle)]' : 'bg-[var(--bg-elevated)]')}>
                        <Send className={cn('h-4 w-4', sendMode === 'now' ? 'text-[var(--indigo-text)]' : 'text-[var(--text-tertiary)]')} />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-strong font-semibold text-[var(--text-primary)]">Send now</span>
                        <span className="block text-caption text-[var(--text-tertiary)]">First email goes out on launch (throttled by your sending window & daily limit).</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSendMode('schedule')}
                      className={cn(
                        'flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors',
                        sendMode === 'schedule' ? 'border-[var(--indigo)]/40 bg-[var(--indigo-subtle)]/50' : 'border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]'
                      )}
                    >
                      <span className={cn('flex h-8 w-8 items-center justify-center rounded-lg flex-shrink-0', sendMode === 'schedule' ? 'bg-[var(--indigo-subtle)]' : 'bg-[var(--bg-elevated)]')}>
                        <CalendarClock className={cn('h-4 w-4', sendMode === 'schedule' ? 'text-[var(--indigo-text)]' : 'text-[var(--text-tertiary)]')} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-strong font-semibold text-[var(--text-primary)]">Schedule</span>
                        <span className="block text-caption text-[var(--text-tertiary)]">Start automatically at a date & time you choose.</span>
                      </span>
                    </button>
                  </div>
                  {sendMode === 'schedule' && (
                    <div className="mt-3">
                      <label htmlFor="campaign-schedule-at" className="block text-caption font-medium text-[var(--text-secondary)] mb-1">Start date & time ({campaignForm.timezone || 'local'})</label>
                      <input
                        id="campaign-schedule-at"
                        type="datetime-local"
                        value={scheduleAt}
                        min={formatDatetimeLocalInTimezone(new Date(Date.now() + 5 * 60000), campaignForm.timezone || 'UTC')}
                        onChange={(e) => setScheduleAt(e.target.value)}
                        className="w-full sm:w-72 h-9 rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] px-2.5 text-strong text-[var(--text-primary)] focus:border-[var(--indigo)] focus:outline-none focus:shadow-[var(--ring-focus)]"
                      />
                    </div>
                  )}
                </SectionCard>

                {/* Launch area */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--indigo-subtle)] p-5">
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <div className={cn(
                        'flex h-10 w-10 items-center justify-center rounded-xl flex-shrink-0',
                        reviewReady ? 'bg-emerald-500 text-white' : 'bg-amber-500 text-white'
                      )}>
                        {reviewReady ? <Rocket className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
                      </div>
                      <div>
                        <h3 className="text-heading font-bold text-[var(--text-primary)]">
                          {reviewReady ? (sendMode === 'schedule' ? 'Ready to schedule' : 'Ready to launch') : 'Almost there'}
                        </h3>
                        <p className="text-body text-[var(--text-secondary)] mt-0.5 leading-snug max-w-md">
                          {reviewReady
                            ? (sendMode === 'schedule'
                                ? `${selectedContactIds.length.toLocaleString()} contacts will start receiving ${emailSteps.length} email${emailSteps.length === 1 ? '' : 's'} at your scheduled time.`
                                : `${selectedContactIds.length.toLocaleString()} contacts will receive ${emailSteps.length} email${emailSteps.length === 1 ? '' : 's'} once you launch.`)
                            : `${healthChecks.length - passedChecks} health check${healthChecks.length - passedChecks === 1 ? '' : 's'} not yet passing — resolve before launching.`}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <Button
                        variant="secondary"
                        onClick={handleSave}
                        disabled={createCampaignMutation.isPending || launching}
                      >
                        <Save className="h-3.5 w-3.5" />
                        {createCampaignMutation.isPending ? 'Saving…' : 'Save draft'}
                      </Button>
                      <button
                        onClick={() => reviewReady ? setShowLaunchConfirm(true) : toast.error('Resolve all health checks before launching')}
                        disabled={launching || createCampaignMutation.isPending}
                        className={cn(
                          'inline-flex items-center gap-2 px-5 py-2 rounded-md text-strong font-bold transition-all',
                          reviewReady
                            ? 'bg-[var(--indigo)] text-white hover:bg-[var(--indigo-hover)] shadow-[0_2px_8px_rgba(47,63,156,0.35)] hover:shadow-[0_4px_12px_rgba(47,63,156,0.45)]'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)] cursor-not-allowed'
                        )}
                      >
                        {sendMode === 'schedule' ? <CalendarClock className="h-4 w-4" /> : <Rocket className="h-4 w-4" />}
                        {launching ? 'Working…' : sendMode === 'schedule' ? 'Schedule campaign' : 'Launch campaign'}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex justify-start">
                  <Button variant="secondary" onClick={() => setWizardStep(0)}>
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back to sending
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
                        ? <> to start on <strong className="text-[var(--text-primary)]">{scheduleAt ? new Date(scheduleAt).toLocaleString() : '—'}</strong>, sending to </>
                        : <>. This will <strong className="text-[var(--text-primary)]">start sending immediately</strong> to </>}
                      <strong className="text-[var(--text-primary)]">{selectedContactIds.length.toLocaleString()} contacts</strong>{' '}
                      with{' '}
                      <strong className="text-[var(--text-primary)]">{emailSteps.length} email step{emailSteps.length !== 1 ? 's' : ''}</strong>.
                    </p>
                    <div className="rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-3.5 space-y-1.5 text-body text-[var(--text-secondary)]">
                      {sendMode === 'schedule' && <p className="text-[var(--text-primary)] font-medium">Starts: {scheduleAt ? new Date(scheduleAt).toLocaleString() : '—'}</p>}
                      <p>Sending window: {campaignForm.send_window_start} – {campaignForm.send_window_end} ({campaignForm.timezone})</p>
                      <p>Daily limit: {campaignForm.daily_limit || 'Unlimited'}</p>
                      <p>Stop on reply: {campaignForm.stop_on_reply !== false ? 'Yes' : 'No'}</p>
                      <p>Est. completion: {estLabel}</p>
                    </div>
                    {/* The last thing seen before the emails start going out.
                        Renders nothing when everything checks out, so it only
                        ever appears when there is genuinely something to say. */}
                    <div className="rounded-lg border border-[var(--border-subtle)] p-3.5">
                      <SendLightsPicker
                        value={(campaignForm.send_lights as SendLight[] | undefined) ?? [...SEND_LIGHTS]}
                        onChange={(next) => setCampaignForm({ ...campaignForm, send_lights: next })}
                        contactIds={selectedContactIds}
                      />
                    </div>
                    <ReadinessSummary />
                    <div className="flex justify-end gap-2 pt-2">
                      <Button variant="secondary" onClick={() => setShowLaunchConfirm(false)}>Cancel</Button>
                      <Button onClick={handleSaveAndLaunch} disabled={launching}>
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
      <Modal isOpen={showContactModal} onClose={() => setShowContactModal(false)} title="Select contacts" size="lg">
        <div className="space-y-4">
          <div className="flex gap-1 p-1 bg-[var(--bg-elevated)] rounded-lg">
            {[
              { key: 'individual', label: 'Individual contacts', icon: UserPlus },
              { key: 'lists', label: 'Add from lists', icon: ListPlus },
            ].map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                onClick={() => setContactModalTab(key as any)}
                className={cn(
                  'flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-body font-medium transition-colors',
                  contactModalTab === key
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          {contactModalTab === 'individual' ? (
            <>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                <input
                  type="text"
                  aria-label="Search contacts"
                  placeholder="Search by name, email, or company…"
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-9 pr-3 py-2 text-body text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-2 focus:ring-[var(--indigo-subtle)] transition-all"
                />
              </div>
              <Refreshing active={stale} className="max-h-[350px] overflow-y-auto rounded-lg border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                {contacts.map((contact: ContactWithTags) => {
                  const fullName = [contact.first_name, contact.last_name].filter(Boolean).join(' ');
                  const isSelected = selectedContactIds.includes(contact.id);
                  return (
                    <label
                      key={contact.id}
                      className={cn(
                        'flex cursor-pointer items-center gap-2.5 px-3 py-2 transition-colors',
                        isSelected ? 'bg-[var(--indigo-subtle)]' : 'hover:bg-[var(--bg-hover)]'
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleContact(contact.id)}
                        className="h-3.5 w-3.5 rounded border-[var(--border-default)] accent-[var(--indigo)]"
                      />
                      <Avatar name={fullName || contact.email} email={contact.email} size="sm" />
                      <div className="flex-1 min-w-0">
                        <p className="text-body font-medium text-[var(--text-primary)] truncate">{fullName || contact.email}</p>
                        <p className="text-micro text-[var(--text-tertiary)] truncate">{contact.email}</p>
                      </div>
                      {contact.company && (
                        <span className="flex items-center gap-1 text-micro text-[var(--text-tertiary)] flex-shrink-0">
                          <Building2 className="h-3 w-3" />
                          {contact.company}
                        </span>
                      )}
                    </label>
                  );
                })}
                {contacts.length === 0 && (
                  <p className="p-6 text-center text-body text-[var(--text-tertiary)]">No contacts found</p>
                )}
              </Refreshing>
            </>
          ) : (
            <div className="max-h-[400px] overflow-y-auto rounded-lg border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
              {(allLists || []).length === 0 ? (
                <p className="p-6 text-center text-body text-[var(--text-tertiary)]">
                  No lists found. Create lists on the Contacts page first.
                </p>
              ) : (
                (allLists || []).map((list: any) => (
                  <div key={list.id} className="flex items-center gap-3 p-3 hover:bg-[var(--bg-hover)] transition-colors">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--bg-elevated)] text-[var(--text-secondary)] flex-shrink-0 border border-[var(--border-subtle)]">
                      <FolderOpen className="h-4 w-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-body font-semibold text-[var(--text-primary)]">{list.name}</p>
                      <p className="text-micro text-[var(--text-tertiary)]">
                        {list.contact_count || 0} contact{(list.contact_count || 0) !== 1 ? 's' : ''}
                        {list.description && ` · ${list.description}`}
                      </p>
                    </div>
                    <button
                      onClick={() => addListContacts(list.id)}
                      disabled={addingListId === list.id || (list.contact_count || 0) === 0}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-caption font-medium border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-all flex-shrink-0"
                    >
                      {addingListId === list.id ? <Spinner size="sm" /> : <Plus className="h-3 w-3" />}
                      {addingListId === list.id ? 'Adding…' : 'Add all'}
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <p className="text-body text-[var(--text-secondary)]">
              <span className="font-bold text-[var(--text-primary)] tabular">{selectedContactIds.length.toLocaleString()}</span> selected
            </p>
            <Button onClick={() => setShowContactModal(false)}>
              <Check className="h-3.5 w-3.5" />
              Done
            </Button>
          </div>
        </div>
      </Modal>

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

function StatRow({ label, value, accent }: { label: string; value: string | number; accent?: 'indigo' }) {
  return (
    <div className="flex items-center justify-between text-caption">
      <span className="text-[var(--text-tertiary)]">{label}</span>
      <span className={cn(
        'tabular font-semibold',
        accent === 'indigo' ? 'text-[var(--indigo-text)]' : 'text-[var(--text-primary)]'
      )}>{value}</span>
    </div>
  );
}

function ABSection({
  title, variantA, variantB, onChangeB, onClear, variantBPlaceholder, variantALabel, isTextarea,
}: {
  title: string;
  variantA: string;
  variantB: string;
  onChangeB: (v: string) => void;
  onClear: () => void;
  variantBPlaceholder: string;
  variantALabel: string;
  isTextarea?: boolean;
}) {
  const bId = useId();
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] p-3.5">
      <div className="flex items-center justify-between mb-2.5">
        <p className="text-caption font-bold text-[var(--text-secondary)] flex items-center gap-1.5">
          <Brain className="h-3 w-3 text-violet-600 dark:text-violet-400" />
          {title}
        </p>
        {variantB && (
          <button
            type="button"
            onClick={onClear}
            className="text-caption text-[var(--text-tertiary)] hover:text-rose-600 dark:hover:text-rose-400 transition-colors font-medium"
          >
            Clear
          </button>
        )}
      </div>
      <div className="space-y-2">
        <div>
          <span className="block text-micro font-medium text-[var(--text-tertiary)] mb-1">
            {variantALabel}
          </span>
          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-caption text-[var(--text-secondary)] line-clamp-2">
            {variantA || 'Not yet set'}
          </div>
        </div>
        <div>
          <label htmlFor={bId} className="block text-micro font-medium text-[var(--text-tertiary)] mb-1">
            Variant B
          </label>
          {isTextarea ? (
            <textarea
              id={bId}
              value={variantB}
              onChange={(e) => onChangeB(e.target.value)}
              rows={3}
              placeholder={variantBPlaceholder}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-caption text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-1 focus:ring-[var(--indigo-subtle)] transition-all font-mono resize-y"
            />
          ) : (
            <input
              id={bId}
              type="text"
              value={variantB}
              onChange={(e) => onChangeB(e.target.value)}
              placeholder={variantBPlaceholder}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-caption text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-1 focus:ring-[var(--indigo-subtle)] transition-all"
            />
          )}
        </div>
      </div>
      <p className="text-micro text-[var(--text-tertiary)] mt-2 leading-snug">
        50/50 split — half your contacts receive Variant A, half receive Variant B.
      </p>
    </div>
  );
}

/* ─── Capacity chart ─────────────────────────────────────────── */

function CapacityChart({ totalSends, dailyCapacity, sendDays, estDays }: {
  totalSends: number;
  dailyCapacity: number;
  sendDays: string[];
  estDays: number;
}) {
  // Generate a 14-day projection
  const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const DAY_LBL = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  let remaining = totalSends;
  const days: { label: string; sends: number; active: boolean }[] = [];
  const today = new Date().getDay(); // 0 = Sunday
  // map: JS getDay 0=Sun..6=Sat → DAY_KEYS index where 0=Mon..6=Sun
  const jsToOurIdx = (jsDay: number) => (jsDay === 0 ? 6 : jsDay - 1);

  const maxDays = Math.min(14, Math.max(estDays + 1, 7));
  for (let i = 0; i < maxDays; i++) {
    const d = new Date();
    d.setDate(d.getDate() + i);
    const ourIdx = jsToOurIdx(d.getDay());
    const dayKey = DAY_KEYS[ourIdx];
    const active = sendDays.includes(dayKey);
    let sends = 0;
    if (active && remaining > 0) {
      sends = Math.min(dailyCapacity, remaining);
      remaining -= sends;
    }
    const lbl = i === 0 ? 'Today' : DAY_LBL[ourIdx];
    days.push({ label: lbl, sends: Math.round(sends), active });
  }

  const maxBar = Math.max(1, ...days.map((d) => d.sends), dailyCapacity);

  return (
    <div>
      <div className="flex items-end gap-1.5 h-32 mb-2">
        {days.map((d, i) => {
          const pct = (d.sends / maxBar) * 100;
          return (
            <div key={i} className="flex-1 flex flex-col items-center gap-1">
              <div className="w-full flex-1 flex items-end relative">
                <div
                  className={cn(
                    'w-full rounded-t transition-all duration-700',
                    d.active && d.sends > 0
                      ? 'bg-[var(--indigo)]'
                      : d.active
                      ? 'bg-[var(--bg-elevated)] border border-[var(--border-subtle)]'
                      : 'bg-[var(--bg-elevated)]/50 border border-dashed border-[var(--border-subtle)]'
                  )}
                  style={{ height: `${Math.max(pct, d.active && d.sends > 0 ? 6 : 2)}%` }}
                  title={d.active ? `${d.sends.toLocaleString()} sends` : 'Inactive day'}
                />
              </div>
              <span className={cn(
                'text-micro font-medium tabular',
                d.active ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]'
              )}>
                {d.label}
              </span>
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-between text-micro text-[var(--text-tertiary)] pt-2 border-t border-[var(--border-subtle)]">
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm bg-[var(--indigo)]" />
            Active send
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-sm bg-[var(--bg-elevated)] border border-dashed border-[var(--border-subtle)]" />
            Inactive day
          </span>
        </span>
        <span className="font-semibold text-[var(--text-secondary)]">
          {estDays > 14 ? 'Showing first 14 days' : `Completes in ~${estDays} day${estDays === 1 ? '' : 's'}`}
        </span>
      </div>
    </div>
  );
}

/* ─── Signature ──────────────────────────────────────────────── */

/** What "Add signature" puts at the end of an email. */
const SIGNATURE_BLOCK = '<p>{{signature}}</p>';
const hasSignatureTag = (html?: string | null) => /\{\{\s*signature\s*(\|[^}]*)?\}\}/i.test(html || '');

/**
 * Sign an email off with the mailbox's own signature. `{{signature}}` is
 * filled at send time from whichever mailbox the email leaves from, so a
 * campaign that rotates through several inboxes signs each one correctly,
 * and editing a signature in Mailboxes updates every campaign that uses it.
 */
function SignatureControl({ bodyHtml, signers, missingElsewhere, onAddHere, onAddEverywhere }: {
  bodyHtml: string;
  /** The mailboxes this campaign can send from, each with its signature. */
  signers: Signer[];
  /** Other emails in the sequence without the signature. */
  missingElsewhere: number;
  onAddHere: () => void;
  onAddEverywhere: () => void;
}) {
  const here = hasSignatureTag(bodyHtml);
  const only = signers.length === 1 ? signers[0] : null;
  const unsigned = signers.filter((s) => s.source === 'none');
  const link = (s: Signer, words: string) => (
    <Link to={`/email-accounts?mailbox=${s.id}`} className="font-medium text-[var(--indigo-text)] hover:underline">{words}</Link>
  );

  return (
    <div
      className={cn(
        'rounded-lg border px-3 py-2.5',
        here ? 'border-emerald-500/25 bg-emerald-500/[0.06]' : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]',
      )}
      data-signature-control
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className={cn(
          'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md',
          here ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)]',
        )}>
          {here ? <Check className="h-3.5 w-3.5" /> : <PenLine className="h-3.5 w-3.5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-caption font-semibold text-[var(--text-primary)]">
            {here ? 'Signed by the sender' : 'Signature'}
          </p>
          <p className="text-micro text-[var(--text-tertiary)] leading-snug">
            {signers.length === 0
              ? <>No mailbox can send yet. <Link to="/email-accounts" className="font-medium text-[var(--indigo-text)] hover:underline">Connect one</Link> and its signature goes here.</>
              : only
                ? only.source === 'own'
                  ? <>From {only.email}. {link(only, 'Edit signature')}</>
                  : only.source === 'default'
                    ? <>{only.email} has no signature of its own, so your default from Settings is used. {link(only, 'Give it one')}</>
                    : <>{only.email} has no signature yet. {link(only, 'Set one up')}</>
                : <>Rotates with the sender: each email is signed by the mailbox it leaves from.</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!here && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onAddHere}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--indigo)] px-2.5 text-caption font-semibold text-white hover:brightness-110"
            >
              <Plus className="h-3.5 w-3.5" /> Add to this email
            </button>
          )}
          {missingElsewhere > 0 && (
            <button
              type="button"
              onClick={onAddEverywhere}
              className="inline-flex h-7 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {here ? `Add to the other ${missingElsewhere === 1 ? 'email' : `${missingElsewhere} emails`}` : 'Add to every email'}
            </button>
          )}
        </div>
      </div>

      {/* Every sender in the rotation, and what each one signs with. */}
      {signers.length > 1 && (
        <ul className="mt-2.5 flex flex-wrap gap-1.5 pl-10" data-signers>
          {signers.map((s) => (
            <li key={s.id}>
              <Link
                to={`/email-accounts?mailbox=${s.id}`}
                title={s.source === 'own' ? 'Its own signature' : s.source === 'default' ? 'Uses your default signature from Settings' : 'No signature - set one up'}
                className="inline-flex h-6 max-w-[15rem] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-micro text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <span className={cn('h-1.5 w-1.5 flex-shrink-0 rounded-full',
                  s.source === 'own' ? 'bg-emerald-500' : s.source === 'default' ? 'bg-[var(--indigo)]' : 'bg-amber-500')} />
                <span className="truncate">{s.email}</span>
                {s.source === 'default' && <span className="text-[var(--text-tertiary)]">default</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {here && unsigned.length > 0 && signers.length > 1 && (
        <p className="mt-2 pl-10 text-micro text-amber-700 dark:text-amber-400 leading-snug">
          {unsigned.length === 1 ? `${unsigned[0].email} has` : `${unsigned.length} mailboxes have`} no signature and no default is set, so
          {unsigned.length === 1 ? ' its emails go' : ' their emails go'} out unsigned. Add a default in <Link to="/settings" className="font-medium hover:underline">Settings</Link>.
        </p>
      )}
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
