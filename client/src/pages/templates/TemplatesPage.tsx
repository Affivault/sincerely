import { useMemo, useRef, useState } from 'react';
import { MoreMenu } from '../../components/ui/MoreMenu';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { templateApi } from '../../api/template.api';
import { smtpApi } from '../../api/smtp.api';
import { Skeleton } from '../../components/ui/Skeleton';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { usePendingRemoval } from '../../components/ui/UndoBar';
import { RichTextEditor } from '../../components/ui/RichTextEditor';
import { PageHeader } from '../../components/shared/PageHeader';
import { Card } from '../../components/shared/Card';
import { SpamWordHint } from '../../components/shared/SpamWordHint';
import { Mail, Plus, Trash2, Copy, Pencil, Search, Layers, ChevronRight, Clock, Sparkles, Tag, Eye, FileText, X, History } from 'lucide-react';
import toast from 'react-hot-toast';
import type {
  EmailTemplate,
  SequenceTemplate,
  TemplateCategory,
  SequenceTemplateStep,
  CreateEmailTemplateInput,
  CreateSequenceTemplateInput,
} from '@lemlist/shared';
import { TEMPLATE_CATEGORIES, formatDayMonth, draftAgeLabel, plural, SAMPLE_PREVIEW_CONTACT, SAMPLE_PREVIEW_SENDER } from '@lemlist/shared';
import { cn } from '../../lib/utils';
import { useDraftRecovery } from '../../hooks/useDraftRecovery';
import { useConfirm } from '../../components/ui/ConfirmDialog';

// ─── Email Preview Component ────────────────────────────────────────

function EmailPreview({ subject, bodyHtml, compact }: { subject: string; bodyHtml: string; compact?: boolean }) {
  // From the mailbox this would really go out from, when there is one -
  // shared with every other screen that lists mailboxes, so no extra request.
  const { data: mailboxes } = useQuery({ queryKey: ['smtp-accounts'], queryFn: smtpApi.list, staleTime: 60_000 });
  const fromAddress = mailboxes?.find((m) => m.is_active)?.email_address;
  // The person and sender are the app's one sample cast, so a template looks
  // the same here as in the campaign builder's preview. It had its own
  // "Alex Johnson" and a To: address built a third way.
  const c = SAMPLE_PREVIEW_CONTACT;
  const sampleData: Record<string, string> = {
    first_name: c.first_name,
    last_name: c.last_name,
    company: c.company,
    email: c.email,
    job_title: c.job_title,
    industry: 'SaaS',
    sender_name: (SAMPLE_PREVIEW_SENDER.name || '').split(' ')[0],
    value_proposition: 'streamline your outreach',
    pain_point: 'low reply rates',
    result_achieved: '3x their response rates',
    key_benefit: 'close deals faster',
    reference_company: 'a company like yours',
    timeframe: '30 days',
    mutual_connection: 'a mutual connection',
    topic: 'sales automation',
    sender_company: SAMPLE_PREVIEW_SENDER.company || '',
    // Filled from the sending mailbox at send time; a stand-in here.
    signature: `${SAMPLE_PREVIEW_SENDER.name}<br>${SAMPLE_PREVIEW_SENDER.company}`,
  };

  const interpolate = (text: string) =>
    text.replace(/\{\{(\w+)\}\}/g, (_, key) => sampleData[key] || `{{${key}}}`);
  // In the body, a filled-in tag is marked, so you can see at a glance which
  // words change per person. The values are the app's own sample cast.
  const interpolateMarked = (html: string) =>
    html.replace(/\{\{(\w+)\}\}/g, (_, key) =>
      sampleData[key] ? `<span class="merge-token" title="{{${key}}}">${sampleData[key]}</span>` : `{{${key}}}`);

  return (
    <div className={`rounded-lg border border-[var(--border-subtle)] bg-white overflow-hidden ${compact ? '' : 'shadow-lg'}`}>
      {/* Email chrome */}
      <div className="bg-[#f8f9fa] border-b border-[#e5e7eb] px-4 py-2.5">
        <div className={`${compact ? 'text-micro' : 'text-body'} text-[#6b7280] space-y-0.5`}>
          <div className="flex items-center gap-2">
            <span className="font-medium text-[#374151] w-10">From:</span>
            <span>{fromAddress || SAMPLE_PREVIEW_SENDER.email}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-medium text-[#374151] w-10">To:</span>
            <span>{sampleData.email}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-medium text-[#374151] w-10 shrink-0">Subj:</span>
            <span className="font-medium text-[#111827] truncate">{interpolate(subject)}</span>
          </div>
        </div>
      </div>
      {/* Email body */}
      <div
        className={`${compact ? 'p-3 text-caption leading-relaxed max-h-[160px]' : 'p-5 text-strong leading-relaxed max-h-[400px]'} overflow-hidden text-[#374151]`}
        dangerouslySetInnerHTML={{ __html: interpolateMarked(bodyHtml) }}
      />
      {compact && (
        <div className="h-8 bg-gradient-to-t from-[var(--bg-surface)] to-transparent -mt-8 relative z-10" />
      )}
    </div>
  );
}

// ─── Sequence Timeline ──────────────────────────────────────────────

function SequenceTimeline({ steps, compact }: { steps: SequenceTemplateStep[]; compact?: boolean }) {
  return (
    <div className={compact ? 'space-y-2' : 'space-y-4'}>
      {steps.map((step, idx) => {
        const isLast = idx === steps.length - 1;
        const delay = step.delay_days > 0 ? `${step.delay_days}d` : step.delay_hours > 0 ? `${step.delay_hours}h` : '';
        return (
          <div key={idx} className="relative">
            {/* Connector */}
            {!isLast && (
              <div className={`absolute left-4 ${compact ? 'top-8 bottom-[-8px]' : 'top-10 bottom-[-16px]'} w-px bg-[var(--border-subtle)]`} />
            )}
            {/* Delay badge */}
            {idx > 0 && delay && (
              <div className={`flex items-center gap-2 ${compact ? 'mb-1 ml-9' : 'mb-2 ml-11'}`}>
                <Clock className={`${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} text-amber-500`} />
                <span className={`${compact ? 'text-micro' : 'text-body'} text-amber-500 font-medium`}>
                  Wait {step.delay_days > 0 ? `${step.delay_days} day${step.delay_days > 1 ? 's' : ''}` : `${step.delay_hours} hour${step.delay_hours > 1 ? 's' : ''}`}
                </span>
              </div>
            )}
            {/* Step card */}
            <div className="flex items-start gap-3">
              <div className={`shrink-0 ${compact ? 'w-8 h-8' : 'w-9 h-9'} rounded-full bg-[var(--bg-elevated)] border-2 border-[var(--border-subtle)] flex items-center justify-center z-10`}>
                <span className={`${compact ? 'text-micro' : 'text-body'} font-bold text-[var(--text-primary)]`}>{idx + 1}</span>
              </div>
              <div className={`flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${compact ? 'p-2.5' : 'p-3.5'} hover:bg-[var(--bg-hover)] transition-colors`}>
                <div className="flex items-center gap-2 mb-1">
                  <Mail className={`${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} text-[var(--text-secondary)]`} />
                  <span className={`${compact ? 'text-caption' : 'text-strong'} font-medium text-[var(--text-primary)] truncate`}>
                    {step.subject || 'Untitled email'}
                  </span>
                </div>
                <p className={`${compact ? 'text-micro line-clamp-2' : 'text-body line-clamp-3'} text-[var(--text-secondary)]`}>
                  {(() => {
                    const text = step.body_html.replace(/<[^>]*>/g, '');
                    const limit = compact ? 80 : 150;
                    return text.length > limit ? `${text.substring(0, limit)}...` : text;
                  })()}
                </p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Category Badge ─────────────────────────────────────────────────

/** The same hue as each badge, as a solid dot for the filter chips and list rows. */
const CATEGORY_DOT: Record<string, string> = {
  cold_outreach: 'bg-blue-500', follow_up: 'bg-amber-500', introduction: 'bg-green-500',
  meeting_request: 'bg-purple-500', nurture: 'bg-teal-500', re_engagement: 'bg-rose-500',
  custom: 'bg-[var(--text-tertiary)]',
};

const CATEGORY_COLORS: Record<TemplateCategory, string> = {
  cold_outreach: 'bg-blue-500/10 text-blue-600 dark:text-blue-300',
  follow_up: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  introduction: 'bg-green-500/10 text-green-600 dark:text-green-400',
  meeting_request: 'bg-purple-500/10 text-purple-600 dark:text-purple-400',
  nurture: 'bg-teal-500/10 text-teal-600 dark:text-teal-400',
  re_engagement: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
  custom: 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
};

function CategoryBadge({ category }: { category: TemplateCategory }) {
  // A category this list does not know (an older or imported template) was
  // shown as its raw key with no colour classes at all - unreadable on the
  // dark theme. It reads as its words, styled as a custom one.
  const label = TEMPLATE_CATEGORIES.find(c => c.value === category)?.label
    || (String(category || 'custom').charAt(0).toUpperCase() + String(category || 'custom').slice(1)).replace(/_/g, ' ');
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-micro font-semibold rounded-full ${CATEGORY_COLORS[category] || CATEGORY_COLORS.custom}`}>
      {label}
    </span>
  );
}

// ─── Library list row (master column) ───────────────────────────────

function TemplateListRow({ title, snippet, category, isPreset, meta, active, onClick }: {
  title: string;
  snippet: string;
  category: TemplateCategory;
  isPreset?: boolean;
  meta: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'relative w-full text-left px-3 py-2.5 rounded-lg border transition-colors',
        active
          ? 'bg-[var(--bg-surface)] border-[var(--border-subtle)] shadow-[0_1px_2px_rgba(27,27,31,0.05)]'
          : 'border-transparent hover:bg-[var(--bg-hover)]'
      )}
    >
      {active && <span aria-hidden className={cn('absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full', CATEGORY_DOT[category] || CATEGORY_DOT.custom)} />}
      <div className="flex items-center gap-2 min-w-0">
        <span className={cn('text-strong font-semibold truncate', active ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
          {title}
        </span>
        {isPreset && (
          <Sparkles className="h-3 w-3 text-amber-500 flex-shrink-0" strokeWidth={2} />
        )}
      </div>
      <p className="mt-0.5 text-caption text-[var(--text-tertiary)] truncate">{snippet}</p>
      <div className="mt-1.5 flex items-center gap-2">
        <CategoryBadge category={category} />
        <span className="text-micro text-[var(--text-tertiary)] tabular">{meta}</span>
      </div>
    </button>
  );
}

// ─── Detail pane (persistent preview + actions) ─────────────────────

function DetailShell({ title, category, isPreset, meta, onUse, onEdit, onDuplicate, onDelete, children }: {
  title: string;
  category: TemplateCategory;
  isPreset?: boolean;
  meta: React.ReactNode;
  onUse: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="panel overflow-hidden flex flex-col min-h-[540px]">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4 border-b border-[var(--border-subtle)]">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h2 className="text-heading font-semibold text-[var(--text-primary)] tracking-[-0.015em] truncate">{title}</h2>
            <CategoryBadge category={category} />
            {isPreset && (
              <span className="inline-flex items-center gap-1 text-micro font-semibold text-amber-600 dark:text-amber-400">
                <Sparkles className="h-3 w-3" /> Preset
              </span>
            )}
          </div>
          <div className="mt-1 text-body text-[var(--text-tertiary)]">{meta}</div>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button className="btn-primary" onClick={onUse}>
            Use in campaign
          </button>
          <button className="btn-secondary" onClick={onEdit}><Pencil className="h-3.5 w-3.5" /> Edit</button>
          <MoreMenu
            label="More template actions"
            items={[
              { label: 'Duplicate', icon: Copy, onSelect: onDuplicate },
              ...(onDelete ? [{ label: 'Delete', icon: Trash2, onSelect: onDelete, danger: true }] : []),
            ]}
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-5 bg-[var(--bg-muted)]">{children}</div>
    </div>
  );
}

// ─── Email Editor Modal ─────────────────────────────────────────────

function EmailEditorModal({
  isOpen,
  onClose,
  initial,
  onSave,
  saving,
}: {
  isOpen: boolean;
  onClose: () => void;
  initial?: Partial<CreateEmailTemplateInput>;
  onSave: (data: CreateEmailTemplateInput, onSaved: () => void) => void;
  saving: boolean;
}) {
  const [name, setName] = useState(initial?.name || '');
  const [subject, setSubject] = useState(initial?.subject || '');
  const [bodyHtml, setBodyHtml] = useState(initial?.body_html || '');
  const [category, setCategory] = useState<TemplateCategory>((initial?.category as TemplateCategory) || 'custom');
  const [showPreview, setShowPreview] = useState(true);

  /*
   * A template is the longest thing anybody writes in this app, and until
   * now it was the least protected: the campaign builder autosaved a draft
   * and this did not, so closing the editor - or a reload, or a crash -
   * took the whole email with it. Same hook, same policy.
   */
  const draftData = { name, subject, bodyHtml, category };
  const draft = useDraftRecovery({
    form: 'template',
    recordId: (initial as any)?.id ?? null,
    version: 1,
    data: draftData,
    enabled: isOpen,
    // A name on its own is not work worth offering back. A subject or a
    // body is.
    isEmpty: (d) => !d.subject.trim() && !d.bodyHtml.replace(/<[^>]*>/g, '').trim(),
    serverUpdatedAt: (initial as any)?.updated_at ?? null,
  });

  const restoreDraft = () => {
    const d = draft.accept();
    if (!d) return;
    setName(d.name);
    setSubject(d.subject);
    setBodyHtml(d.bodyHtml);
    setCategory(d.category);
  };

  const insertMergeTag = (tag: string) => {
    window.dispatchEvent(new CustomEvent('rte-insert-text', { detail: { text: `{{${tag}}}` } }));
  };

  const mergeTags = ['first_name', 'last_name', 'company', 'email', 'industry', 'title', 'sender_name'];

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Email Template Editor" size="2xl">
      {draft.offer && (
        <div
          className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
          data-draft-offer
        >
          <History className="h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
          <p className="min-w-0 flex-1 text-body text-[var(--text-secondary)]">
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
            className="h-7 flex-shrink-0 rounded-md px-2 text-caption font-medium text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
          >
            Discard
          </button>
        </div>
      )}
      <div className="flex gap-4 min-h-[500px]">
        {/* Editor side */}
        <div className="flex-1 space-y-3 min-w-0">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Template Name" value={name} onChange={e => setName(e.target.value)} placeholder="e.g., Cold Intro v2" required />
            <div>
              <label htmlFor="tpl-category" className="block text-strong font-medium text-[var(--text-primary)] mb-1">Category</label>
              <select id="tpl-category"
                value={category}
                onChange={e => setCategory(e.target.value as TemplateCategory)}
                className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-strong text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--indigo)]"
              >
                {TEMPLATE_CATEGORIES.map(c => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
            </div>
          </div>

          <Input label="Subject Line" value={subject} onChange={e => setSubject(e.target.value)} placeholder="e.g., Quick question about {{company}}" required />

          <div>
            <div className="flex items-center justify-between mb-1.5 gap-2">
              <span className="text-strong font-medium text-[var(--text-primary)]">Email body</span>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {mergeTags.map(tag => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => insertMergeTag(tag)}
                    title={`Insert {{${tag}}}`}
                    className="inline-flex h-5 items-center px-1.5 text-micro font-data rounded-md bg-[var(--indigo-subtle)] text-[var(--indigo-text)] ring-1 ring-inset ring-[rgba(90,107,212,0.2)] hover:ring-[rgba(90,107,212,0.5)] transition-shadow"
                  >
                    {`{{${tag}}}`}
                  </button>
                ))}
              </div>
            </div>
            <RichTextEditor
              initialContent={bodyHtml}
              onChange={(html) => setBodyHtml(html)}
              placeholder="Hi {{first_name}}, I noticed that {{company}} is…"
              minHeight="300px"
            />
            <p className="mt-1.5 text-caption text-[var(--text-tertiary)]">
              Use the toolbar to format — no HTML needed. Insert merge tags above to personalise.
            </p>
            <SpamWordHint subject={subject} bodyHtml={bodyHtml} />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            {/* The draft is the safety net, not the record. Once the
                template is genuinely saved it has to go, or it would be
                offered back over the saved version next time. A failed
                save must keep it, so it is cleared on success only. */}
            <Button variant="primary" onClick={() => onSave({ name, subject, body_html: bodyHtml, category }, () => draft.clear())} disabled={saving || !name || !subject}>
              {saving ? 'Saving...' : 'Save Template'}
            </Button>
          </div>
        </div>

        {/* Preview side */}
        {showPreview && (
          <div className="w-[380px] shrink-0 sticky top-0 self-start space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-body font-medium text-[var(--text-secondary)]">Live preview</span>
              <button aria-label="Close preview" onClick={() => setShowPreview(false)} className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)]">
                <X className="h-3 w-3" />
              </button>
            </div>
            <EmailPreview subject={subject || 'Your subject here'} bodyHtml={bodyHtml || '<p>Start writing your email...</p>'} />
          </div>
        )}

        {!showPreview && (
          <button
            onClick={() => setShowPreview(true)}
            className="shrink-0 w-10 flex flex-col items-center justify-center gap-1 border-l border-[var(--border-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <Eye className="h-4 w-4" />
            <span className="text-micro font-medium [writing-mode:vertical-lr]">Preview</span>
          </button>
        )}
      </div>
    </Modal>
  );
}

// ─── Sequence Editor Modal ──────────────────────────────────────────

function SequenceEditorModal({
  isOpen,
  onClose,
  initial,
  onSave,
  saving,
}: {
  isOpen: boolean;
  onClose: () => void;
  initial?: Partial<CreateSequenceTemplateInput>;
  onSave: (data: CreateSequenceTemplateInput) => void;
  saving: boolean;
}) {
  const [name, setName] = useState(initial?.name || '');
  const [description, setDescription] = useState(initial?.description || '');
  const [category, setCategory] = useState<TemplateCategory>((initial?.category as TemplateCategory) || 'cold_outreach');
  const [steps, setSteps] = useState<SequenceTemplateStep[]>(
    initial?.steps || [{ step_order: 1, subject: '', body_html: '', delay_days: 0, delay_hours: 0 }]
  );
  const [activeStep, setActiveStep] = useState(0);
  // One key per step, moving with it: the body editor is remounted by key, and
  // by position alone removing a step left its text in the next one's editor.
  const nextKey = useRef(steps.length);
  const [stepKeys, setStepKeys] = useState<number[]>(() => steps.map((_, i) => i));

  // A stray click outside the dialog must not take the whole sequence with it.
  const confirm = useConfirm();
  const [opened] = useState(() => JSON.stringify([name, description, category, steps]));
  const close = () => {
    if (saving) return;
    if (JSON.stringify([name, description, category, steps]) === opened) { onClose(); return; }
    confirm({ title: 'Close without saving?', body: 'What you wrote in this sequence will be lost.', confirmLabel: 'Close without saving' }, onClose);
  };

  const updateStep = (idx: number, updates: Partial<SequenceTemplateStep>) => {
    setSteps(prev => prev.map((s, i) => i === idx ? { ...s, ...updates } : s));
  };

  const addStep = () => {
    setSteps(prev => [...prev, { step_order: prev.length + 1, subject: '', body_html: '', delay_days: 2, delay_hours: 0 }]);
    setStepKeys(prev => [...prev, nextKey.current++]);
    setActiveStep(steps.length);
  };

  const removeStep = (idx: number) => {
    if (steps.length <= 1) return;
    setSteps(prev => prev.filter((_, i) => i !== idx).map((s, i) => ({ ...s, step_order: i + 1 })));
    setStepKeys(prev => prev.filter((_, i) => i !== idx));
    if (activeStep >= steps.length - 1) setActiveStep(Math.max(0, steps.length - 2));
  };

  const current = steps[activeStep];

  return (
    <Modal isOpen={isOpen} onClose={close} title="Campaign Sequence Editor" size="xl">
      <div className="flex gap-5 min-h-[520px]">
        {/* Left: sequence overview */}
        <div className="w-[200px] shrink-0 space-y-3">
          <Input label="Sequence Name" value={name} onChange={e => setName(e.target.value)} placeholder="e.g., 5-Step Outreach" required />
          <div>
            <label htmlFor="tpl-category-2" className="block text-strong font-medium text-[var(--text-primary)] mb-1">Category</label>
            <select id="tpl-category-2"
              value={category}
              onChange={e => setCategory(e.target.value as TemplateCategory)}
              className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-strong text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--indigo)]"
            >
              {TEMPLATE_CATEGORIES.map(c => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5 pt-2">
            <span className="text-caption font-medium text-[var(--text-tertiary)]">Steps</span>
            {steps.map((step, idx) => (
              <div key={idx}>
                {idx > 0 && (
                  <div className="flex items-center gap-1 ml-3.5 text-micro text-amber-600 dark:text-amber-400 my-0.5">
                    <Clock className="h-2.5 w-2.5" />
                    {step.delay_days}d {step.delay_hours}h
                  </div>
                )}
                <button
                  onClick={() => setActiveStep(idx)}
                  className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-body transition-colors ${
                    activeStep === idx
                      ? 'bg-[rgba(47,63,156,0.08)] text-[var(--indigo-text)] font-medium'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="w-5 h-5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
                    <span className="text-micro font-bold">{idx + 1}</span>
                  </div>
                  <span className="truncate">{step.subject || `Email ${idx + 1}`}</span>
                </button>
              </div>
            ))}
            <button
              onClick={addStep}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-body text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              Add step
            </button>
          </div>
        </div>

        {/* Right: step editor + preview */}
        {current && (
          <div className="flex-1 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-strong font-semibold text-[var(--text-primary)]">
                Step {activeStep + 1} of {steps.length}
              </h3>
              {steps.length > 1 && (
                <button onClick={() => removeStep(activeStep)} className="text-body text-red-400 hover:text-red-300 flex items-center gap-1">
                  <Trash2 className="h-3 w-3" /> Remove step
                </button>
              )}
            </div>

            {activeStep > 0 && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="tpl-delay-days" className="block text-strong font-medium text-[var(--text-primary)] mb-1">Delay (days)</label>
                  <input id="tpl-delay-days"
                    type="number"
                    min={0}
                    value={current.delay_days}
                    onChange={e => updateStep(activeStep, { delay_days: parseInt(e.target.value) || 0 })}
                    className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-strong text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--indigo)]"
                  />
                </div>
                <div>
                  <label htmlFor="tpl-delay-hours" className="block text-strong font-medium text-[var(--text-primary)] mb-1">Delay (hours)</label>
                  <input id="tpl-delay-hours"
                    type="number"
                    min={0}
                    value={current.delay_hours}
                    onChange={e => updateStep(activeStep, { delay_hours: parseInt(e.target.value) || 0 })}
                    className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-strong text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--indigo)]"
                  />
                </div>
              </div>
            )}

            <Input label="Subject" value={current.subject} onChange={e => updateStep(activeStep, { subject: e.target.value })} placeholder="Email subject line" />

            <div>
              <div className="flex items-center justify-between mb-1.5 gap-2">
                <span className="text-strong font-medium text-[var(--text-primary)]">Email body</span>
                <div className="flex items-center gap-1 flex-wrap justify-end">
                  {['first_name', 'company', 'sender_name'].map(tag => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => window.dispatchEvent(new CustomEvent('rte-insert-text', { detail: { text: `{{${tag}}}` } }))}
                      title={`Insert {{${tag}}}`}
                      className="inline-flex h-5 items-center px-1.5 text-micro font-data rounded-md bg-[var(--indigo-subtle)] text-[var(--indigo-text)] ring-1 ring-inset ring-[rgba(90,107,212,0.2)] hover:ring-[rgba(90,107,212,0.5)] transition-shadow"
                    >
                      {`{{${tag}}}`}
                    </button>
                  ))}
                </div>
              </div>
              <RichTextEditor
                key={stepKeys[activeStep]}
                initialContent={current.body_html}
                onChange={(html) => updateStep(activeStep, { body_html: html })}
                placeholder="Hi {{first_name}}, …"
                minHeight="200px"
              />
              <SpamWordHint subject={current.subject || ''} bodyHtml={current.body_html || ''} />
            </div>

            {/* Inline preview */}
            <div className="space-y-1">
              <span className="text-body font-medium text-[var(--text-secondary)]">Preview</span>
              <EmailPreview subject={current.subject || 'Subject'} bodyHtml={current.body_html || '<p>...</p>'} compact />
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between pt-4 border-t border-[var(--border-subtle)] mt-4">
        <textarea
          aria-label="Sequence description"
          value={description}
          onChange={e => setDescription(e.target.value)}
          placeholder="Brief description of this sequence..."
          rows={1}
          className="flex-1 mr-4 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-strong text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-1 focus:ring-[var(--text-primary)] resize-none"
        />
        <div className="flex gap-3">
          <Button variant="secondary" onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => onSave({ name, description, category, steps })} disabled={saving || !name || steps.length === 0}>
            {saving ? 'Saving...' : 'Save Sequence'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Detail bodies (persistent preview pane) ────────────────────────

function EmailDetailBody({ template }: { template: EmailTemplate }) {
  return (
    <div className="max-w-[680px] mx-auto space-y-3">
      {template.tags && template.tags.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          {template.tags.map(tag => (
            <span key={tag} className="inline-flex items-center gap-0.5 px-2 py-0.5 text-micro rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
              <Tag className="h-2.5 w-2.5" /> {tag}
            </span>
          ))}
        </div>
      )}
      <EmailPreview subject={template.subject} bodyHtml={template.body_html} />
      <p className="text-caption text-[var(--text-tertiary)] text-center">
        Merge tags like {'{{first_name}}'} render with sample data in this preview.
      </p>
    </div>
  );
}

function SequenceDetailBody({ template }: { template: SequenceTemplate }) {
  const [activeStep, setActiveStep] = useState(0);
  const steps = (template.steps || []) as SequenceTemplateStep[];
  if (steps.length === 0) {
    return <p className="text-strong text-[var(--text-tertiary)] text-center py-12">This sequence has no steps yet — hit Edit to add some.</p>;
  }
  const idx = Math.min(activeStep, steps.length - 1);
  const step = steps[idx];
  const totalDays = steps.reduce((s, st) => s + (st.delay_days || 0), 0);

  return (
    <div className="flex gap-5">
      {/* Step rail */}
      <div className="w-[240px] shrink-0">
        {template.description && (
          <p className="text-body text-[var(--text-secondary)] mb-1.5">{template.description}</p>
        )}
        <p className="text-caption text-[var(--text-tertiary)] mb-3 tabular">
          {steps.length} email{steps.length === 1 ? '' : 's'} · {totalDays} day{totalDays === 1 ? '' : 's'} total
        </p>
        <div className="space-y-1">
          {steps.map((st, i) => (
            <div key={i}>
              {i > 0 && st.delay_days > 0 && (
                <div className="flex items-center gap-1 ml-4 text-micro text-amber-600 dark:text-amber-400 my-1">
                  <Clock className="h-2.5 w-2.5" /> Wait {st.delay_days}d
                </div>
              )}
              <button
                onClick={() => setActiveStep(i)}
                className={cn(
                  'w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left border transition-colors',
                  idx === i
                    ? 'bg-[var(--bg-surface)] border-[var(--border-subtle)] shadow-[0_1px_2px_rgba(27,27,31,0.05)]'
                    : 'border-transparent hover:bg-[var(--bg-hover)]'
                )}
              >
                <span className={cn(
                  'w-6 h-6 rounded-full flex items-center justify-center shrink-0 text-micro font-bold',
                  idx === i ? 'bg-[var(--indigo)] text-[var(--on-indigo)]' : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                )}>
                  {i + 1}
                </span>
                <span className={cn('text-body font-medium truncate', idx === i ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
                  {st.subject || `Email ${i + 1}`}
                </span>
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Step preview */}
      <div className="flex-1 min-w-0">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-body font-medium text-[var(--text-secondary)] tabular">Email {idx + 1} of {steps.length}</span>
          <div className="flex gap-1">
            <button aria-label="Previous step"
              onClick={() => setActiveStep(Math.max(0, idx - 1))}
              disabled={idx === 0}
              className="icon-btn disabled:opacity-30"
            >
              <ChevronRight className="h-4 w-4 rotate-180" />
            </button>
            <button aria-label="Next step"
              onClick={() => setActiveStep(Math.min(steps.length - 1, idx + 1))}
              disabled={idx === steps.length - 1}
              className="icon-btn disabled:opacity-30"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
        <EmailPreview subject={step.subject || ''} bodyHtml={step.body_html || ''} />
      </div>
    </div>
  );
}

// ─── Main Templates Page — library rail + persistent detail pane ────

export function TemplatesPage() {
  /* Deleting a template is reversible for six seconds instead of behind a
     dialog. The row goes now; the request is sent when the offer expires. */
  const gone = usePendingRemoval();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'emails' | 'sequences'>('emails');
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<TemplateCategory | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Editor modals (feature-complete; the page around them was rebuilt)
  const [showEmailEditor, setShowEmailEditor] = useState(false);
  const [showSequenceEditor, setShowSequenceEditor] = useState(false);
  const [editEmailData, setEditEmailData] = useState<{ id?: string; initial?: Partial<CreateEmailTemplateInput> } | null>(null);
  const [editSequenceData, setEditSequenceData] = useState<{ id?: string; initial?: Partial<CreateSequenceTemplateInput> } | null>(null);

  // Queries
  const { data: emailTemplates, isLoading: loadingEmails } = useQuery({
    queryKey: ['email-templates'],
    queryFn: templateApi.listEmails,
  });
  const { data: sequenceTemplates, isLoading: loadingSequences } = useQuery({
    queryKey: ['sequence-templates'],
    queryFn: templateApi.listSequences,
  });
  const { data: presets } = useQuery({
    queryKey: ['template-presets'],
    queryFn: templateApi.getPresets,
  });

  // Mutations
  const createEmailMut = useMutation({
    mutationFn: (input: CreateEmailTemplateInput) =>
      editEmailData?.id
        ? templateApi.updateEmail(editEmailData.id, input)
        : templateApi.createEmail(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['email-templates'] });
      queryClient.invalidateQueries({ queryKey: ['templates'] });
      toast.success(editEmailData?.id ? 'Template updated' : 'Template created');
      setShowEmailEditor(false);
      setEditEmailData(null);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to save'),
  });

  const createSequenceMut = useMutation({
    mutationFn: (input: CreateSequenceTemplateInput) =>
      editSequenceData?.id
        ? templateApi.updateSequence(editSequenceData.id, input)
        : templateApi.createSequence(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sequence-templates'] });
      queryClient.invalidateQueries({ queryKey: ['templates'] });
      toast.success(editSequenceData?.id ? 'Sequence updated' : 'Sequence created');
      setShowSequenceEditor(false);
      setEditSequenceData(null);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to save'),
  });

  const deleteEmailMut = useMutation({
    mutationFn: templateApi.deleteEmail,
    // No success toast: the undo bar already said so, six seconds earlier.
    // Only clear the selection if it is still the deleted template; the user
    // may have picked another one during the undo window.
    onSuccess: (_d, id) => { queryClient.invalidateQueries({ queryKey: ['email-templates'] });
      queryClient.invalidateQueries({ queryKey: ['templates'] }); setSelectedId((cur) => (cur === id ? null : cur)); },
  });
  const duplicateEmailMut = useMutation({
    mutationFn: templateApi.duplicateEmail,
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['email-templates'] });
      queryClient.invalidateQueries({ queryKey: ['templates'] }); toast.success('Duplicated'); },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to duplicate'),
  });
  const deleteSequenceMut = useMutation({
    mutationFn: templateApi.deleteSequence,
    onSuccess: (_d, id) => { queryClient.invalidateQueries({ queryKey: ['sequence-templates'] });
      queryClient.invalidateQueries({ queryKey: ['templates'] }); setSelectedId((cur) => (cur === id ? null : cur)); },
  });
  const duplicateSequenceMut = useMutation({
    mutationFn: templateApi.duplicateSequence,
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['sequence-templates'] });
      queryClient.invalidateQueries({ queryKey: ['templates'] }); toast.success('Duplicated'); },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to duplicate'),
  });

  // Filtering (same rules as before: category + name/subject/description search)
  const filteredEmails = useMemo(() => {
    if (!emailTemplates) return [];
    return emailTemplates.filter(t => {
      if (gone.hidden(t.id)) return false;
      if (activeCategory !== 'all' && t.category !== activeCategory) return false;
      if (search && !t.name.toLowerCase().includes(search.toLowerCase()) && !t.subject.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });
  }, [emailTemplates, activeCategory, search, gone]);

  const filteredSequences = useMemo(() => {
    if (!sequenceTemplates) return [];
    return sequenceTemplates.filter(t => {
      if (gone.hidden(t.id)) return false;
      if (activeCategory !== 'all' && t.category !== activeCategory) return false;
      if (search && !t.name.toLowerCase().includes(search.toLowerCase()) && !(t.description || '').toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });
  }, [sequenceTemplates, activeCategory, search, gone]);

  // Keep a valid selection: fall back to the first visible row of the tab.
  const visibleRows = tab === 'emails' ? filteredEmails : filteredSequences;
  const selectedEmail = tab === 'emails' ? filteredEmails.find(t => t.id === selectedId) : undefined;
  const selectedSequence = tab === 'sequences' ? filteredSequences.find(t => t.id === selectedId) : undefined;
  const selection = selectedEmail || selectedSequence || visibleRows[0];
  const effectiveId = selection?.id ?? null;

  // Use template in campaign (unchanged behavior)
  const handleUseEmail = (template: EmailTemplate) => {
    navigate('/campaigns/new', { state: { templateEmail: template } });
  };
  const handleUseSequence = (template: SequenceTemplate) => {
    navigate('/campaigns/new', { state: { templateSequence: template } });
  };

  const openCreate = () => {
    if (tab === 'emails') { setEditEmailData(null); setShowEmailEditor(true); }
    else { setEditSequenceData(null); setShowSequenceEditor(true); }
  };

  const isLoading = tab === 'emails' ? loadingEmails : loadingSequences;
  const isEmpty = tab === 'emails' ? (!emailTemplates || emailTemplates.length === 0) : (!sequenceTemplates || sequenceTemplates.length === 0);
  const hasPresets = !!presets && ((tab === 'emails' && (presets.emails?.length ?? 0) > 0) || (tab === 'sequences' && (presets.sequences?.length ?? 0) > 0));

  const relTime = (iso?: string) => {
    if (!iso) return '';
    const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    if (days < 1) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 30) return `${days}d ago`;
    return formatDayMonth(new Date(iso));
  };

  return (
    <div>
      <PageHeader
        icon={FileText}
        title="Templates"
        description="Your library of reusable emails and full campaign sequences — previewed live, one click from a campaign."
        meta={
          <>
            {emailTemplates && <span className="tabular">{emailTemplates.length} email{emailTemplates.length === 1 ? '' : 's'}</span>}
            {sequenceTemplates && <span className="sep-dot" />}
            {sequenceTemplates && <span className="tabular">{sequenceTemplates.length} sequence{sequenceTemplates.length === 1 ? '' : 's'}</span>}
          </>
        }
        actions={
          <button className="btn-primary" onClick={openCreate}>
            New {tab === 'emails' ? 'email template' : 'sequence'}
          </button>
        }
      />

      <div className="flex flex-col md:flex-row gap-4 md:items-start">
        {/* ── Library rail ── */}
        <aside aria-label="Template library" className="w-full md:w-[300px] lg:w-[360px] xl:w-[400px] flex-shrink-0 space-y-3">
          {/* Type tabs */}
          <div className="flex items-center p-0.5 rounded-lg bg-[var(--bg-elevated)]">
            {([
              { key: 'emails' as const, label: 'Emails', icon: Mail, count: emailTemplates?.length ?? 0 },
              { key: 'sequences' as const, label: 'Sequences', icon: Layers, count: sequenceTemplates?.length ?? 0 },
            ]).map(t => (
              <button
                key={t.key}
                onClick={() => { setTab(t.key); setSelectedId(null); }}
                className={cn(
                  'flex-1 flex items-center justify-center gap-1.5 h-8 rounded-lg text-body font-medium transition-all',
                  tab === t.key
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-sm)]'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]'
                )}
              >
                <t.icon className="h-3.5 w-3.5" /> {t.label}
                <span className="text-micro tabular text-[var(--text-tertiary)]">{t.count}</span>
              </button>
            ))}
          </div>

          {/* Search + category */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
              <input
                aria-label={`Search ${tab}`}
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={`Search ${tab}…`}
                className="input-field pl-8"
              />
            </div>
            {/* Categories as chips with counts, only the ones in use - a
                browser dropdown hid which categories had anything in them. */}
            {(() => {
              const pool = ((tab === 'emails' ? emailTemplates : sequenceTemplates) || []) as Array<{ category: TemplateCategory }>;
              const count = (c: string) => pool.filter((t) => t.category === c).length;
              const shown = TEMPLATE_CATEGORIES.filter((c) => count(c.value) > 0 || activeCategory === c.value);
              if (shown.length === 0) return null;
              const chip = (value: TemplateCategory | 'all', label: string, n: number) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={activeCategory === value}
                  onClick={() => setActiveCategory(value)}
                  className={cn(
                    'inline-flex items-center gap-1 h-7 px-2.5 rounded-full border text-caption font-medium transition-colors',
                    activeCategory === value
                      ? 'border-[rgba(47,63,156,0.4)] bg-[var(--indigo-subtle)] text-[var(--indigo-text)]'
                      : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]',
                  )}
                >
                  {value !== 'all' && <span className={cn('h-1.5 w-1.5 rounded-full', CATEGORY_DOT[value] || CATEGORY_DOT.custom)} />}
                  {label}
                  <span className="tabular text-micro opacity-75">{n}</span>
                </button>
              );
              return (
                <div role="group" aria-label="Filter by category" className="flex flex-wrap gap-1.5">
                  {chip('all', 'All', pool.length)}
                  {shown.map((c) => chip(c.value, c.label, count(c.value)))}
                </div>
              );
            })()}
          </div>

          {/* Rows */}
          <div className="space-y-1 max-h-[calc(100vh-330px)] overflow-y-auto pr-0.5 -mr-0.5">
            {isLoading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="px-3 py-2.5 space-y-2">
                  <Skeleton className="h-3.5 w-3/4" />
                  <Skeleton className="h-2.5 w-full" />
                  <Skeleton className="h-4 w-24 rounded-full" />
                </div>
              ))
            ) : visibleRows.length === 0 ? (
              <div className="px-3 py-10 text-center">
                <p className="text-body text-[var(--text-tertiary)]">
                  {isEmpty ? `No ${tab} yet.` : 'Nothing matches your filters.'}
                </p>
                {isEmpty && (
                  <button className="btn-secondary mx-auto mt-3" onClick={openCreate}>
                    Create your first
                  </button>
                )}
              </div>
            ) : tab === 'emails' ? (
              filteredEmails.map(t => (
                <TemplateListRow
                  key={t.id}
                  title={t.name}
                  snippet={t.subject}
                  category={t.category}
                  isPreset={t.is_preset}
                  meta={relTime(t.updated_at || t.created_at)}
                  active={effectiveId === t.id}
                  onClick={() => setSelectedId(t.id)}
                />
              ))
            ) : (
              filteredSequences.map(t => {
                const steps = (t.steps || []) as SequenceTemplateStep[];
                return (
                  <TemplateListRow
                    key={t.id}
                    title={t.name}
                    snippet={t.description || plural(steps.length, 'step')}
                    category={t.category}
                    isPreset={t.is_preset}
                    meta={`${plural(steps.length, 'email')} · ${relTime(t.updated_at || t.created_at)}`}
                    active={effectiveId === t.id}
                    onClick={() => setSelectedId(t.id)}
                  />
                );
              })
            )}
          </div>
        </aside>

        {/* ── Detail pane ── */}
        <div className="flex-1 min-w-0">
          {isLoading ? (
            <div className="panel p-5 space-y-4 min-h-[540px]">
              <Skeleton className="h-6 w-1/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-[380px] w-full rounded-lg" />
            </div>
          ) : selectedEmail || (tab === 'emails' && selection) ? (
            (() => {
              const t = (selectedEmail || selection) as EmailTemplate;
              return (
                <DetailShell
                  title={t.name}
                  category={t.category}
                  isPreset={t.is_preset}
                  meta={<>Updated {relTime(t.updated_at || t.created_at)}</>}
                  onUse={() => handleUseEmail(t)}
                  onEdit={() => { setEditEmailData({ id: t.id, initial: t }); setShowEmailEditor(true); }}
                  onDuplicate={() => duplicateEmailMut.mutate(t.id)}
                  onDelete={t.is_preset ? undefined : () => gone.remove(
                    t.id, `"${t.name}" deleted`, () => deleteEmailMut.mutateAsync(t.id),
                  )}
                >
                  <EmailDetailBody key={t.id} template={t} />
                </DetailShell>
              );
            })()
          ) : selectedSequence || (tab === 'sequences' && selection) ? (
            (() => {
              const t = (selectedSequence || selection) as SequenceTemplate;
              return (
                <DetailShell
                  title={t.name}
                  category={t.category}
                  isPreset={t.is_preset}
                  meta={<>Updated {relTime(t.updated_at || t.created_at)}</>}
                  onUse={() => handleUseSequence(t)}
                  onEdit={() => {
                    setEditSequenceData({
                      id: t.id,
                      initial: { ...t, steps: t.steps as SequenceTemplateStep[] },
                    });
                    setShowSequenceEditor(true);
                  }}
                  onDuplicate={() => duplicateSequenceMut.mutate(t.id)}
                  onDelete={t.is_preset ? undefined : () => gone.remove(
                    t.id, `"${t.name}" deleted`, () => deleteSequenceMut.mutateAsync(t.id),
                  )}
                >
                  <SequenceDetailBody key={t.id} template={t} />
                </DetailShell>
              );
            })()
          ) : (
            <div className="panel min-h-[540px] flex flex-col items-center justify-center text-center p-8">
              {isEmpty && hasPresets ? (
                <>
                  <span className="flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] mb-3">
                    <Sparkles className="h-5 w-5 text-[var(--indigo-text)]" />
                  </span>
                  <h2 className="text-heading font-semibold text-[var(--text-primary)]">Start from a proven {tab === 'emails' ? 'template' : 'sequence'}</h2>
                  <p className="mt-1.5 text-strong text-[var(--text-secondary)] max-w-[380px]">
                    {(tab === 'emails' ? presets?.emails?.length : presets?.sequences?.length) ?? 0} preset {tab} ship with your library — pick one from the list, duplicate it, and make it yours.
                  </p>
                  <button className="btn-primary mt-4" onClick={openCreate}>
                    Or create from scratch
                  </button>
                </>
              ) : (
                <>
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--bg-elevated)] mb-3">
                    <FileText className="h-5 w-5 text-[var(--text-tertiary)]" />
                  </span>
                  <h2 className="text-heading font-semibold text-[var(--text-primary)]">No {tab} yet</h2>
                  <p className="mt-1.5 text-strong text-[var(--text-secondary)] max-w-[360px]">
                    Build reusable {tab === 'emails' ? 'emails' : 'multi-step sequences'} once and drop them into any campaign.
                  </p>
                  <button className="btn-primary mt-4" onClick={openCreate}>
                    New {tab === 'emails' ? 'email template' : 'sequence'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Email Editor Modal */}
      {showEmailEditor && (
        <EmailEditorModal
          isOpen={showEmailEditor}
          onClose={() => { setShowEmailEditor(false); setEditEmailData(null); }}
          initial={editEmailData?.initial}
          onSave={(data, onSaved) => createEmailMut.mutate(data, { onSuccess: onSaved })}
          saving={createEmailMut.isPending}
        />
      )}

      {/* Sequence Editor Modal */}
      {showSequenceEditor && (
        <SequenceEditorModal
          isOpen={showSequenceEditor}
          onClose={() => { setShowSequenceEditor(false); setEditSequenceData(null); }}
          initial={editSequenceData?.initial}
          onSave={data => createSequenceMut.mutate(data)}
          saving={createSequenceMut.isPending}
        />
      )}
    </div>
  );
}
