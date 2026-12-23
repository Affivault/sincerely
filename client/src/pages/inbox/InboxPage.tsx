import { Notice } from '../../components/ui/Notice';
import { TONE, tonePill, type Tone } from '../../components/ui/tone';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useOverlayStack } from '../../hooks/useOverlayStack';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useState, useRef, useEffect, useCallback, useMemo, useId } from 'react';
import { usePopover } from '../../hooks/usePopover';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { inboxApi, type SendExtras } from '../../api/inbox.api';
import { smtpApi } from '../../api/smtp.api';
import { ReferralCard } from '../../components/inbox/ReferralCard';
import { PanelResizer, usePanelWidth, usePersistentFlag } from '../../components/inbox/PanelResizer';
import { useThreadContactId, SavePerson, PersonStage, PersonCampaigns, PersonLists } from '../../components/inbox/PersonManager';
import { templateApi } from '../../api/template.api';
import { crmApi } from '../../api/crm.api';
import { companiesApi } from '../../api/companies.api';
import { contactsApi } from '../../api/contacts.api';
import { Spinner } from '../../components/ui/Spinner';
import { Skeleton, SkeletonList } from '../../components/ui/Skeleton';
import { EmptyState } from '../../components/shared/EmptyState';
import { Avatar } from '../../components/shared/Avatar';
import { EmailBody } from '../../components/shared/EmailBody';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { RichTextEditor, useRichTextEditorRef } from '../../components/ui/RichTextEditor';
import { InlineEdit } from '../../components/ui/InlineEdit';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { ReplyTriage } from '../../components/inbox/ReplyTriage';
import { TriageQuestion } from '../../components/inbox/TriageQuestion';
import { usePeek } from '../../components/peek/usePeek';
import { cn } from '../../lib/utils';
import { acceptsShortcut } from '../../lib/keyboard';
import { useUndoLastChange } from '../../hooks/useUndoable';
import toast from 'react-hot-toast';
import { MailHistoryPanel } from '../../components/inbox/MailHistoryPanel';
import { ReplyActions } from '../../components/inbox/ReplyActions';
import { InboxNotices, MailKindBar } from '../../components/inbox/PeopleFirstNotices';
import { keepPrevious } from '../../lib/listQuery';
import { Refreshing } from '../../components/ui/Refreshing';
import { useOptimisticRow } from '../../lib/optimistic';
import { AttachButton, AttachmentChips, useOutgoingAttachments } from '../../components/inbox/OutgoingAttachments';
import { AssignMenu, AssigneeBadge, NudgeMenu, NudgeSelect, SnoozeMenu } from '../../components/inbox/ConversationControls';
import { Search, Star, Archive, ArchiveRestore, Reply, Forward, Send, X, Inbox, SendHorizontal, MailOpen, Sparkles, RefreshCw, Pencil, MailPlus, ArrowLeft, Check, CheckCheck, Eye, EyeOff, ChevronDown, ChevronRight, AtSign, Tag, Wand2, Loader2, Clock, Maximize2, Minimize2, Calendar, XCircle, AlertTriangle, Sun, CloudSun, Briefcase, CalendarClock, ChevronLeft, ChevronUp, Copy, PanelRight, PanelRightClose, Building2, ArrowUpRight, ArrowDownLeft, BadgeCheck, Megaphone, PenLine, Plus, Users as UsersIcon, Bot as BotIcon, // which resolves first and fails as a JSX component.
  History as HistoryIcon, ArrowRight, Paperclip, AlarmClock, BellRing, Linkedin, ExternalLink, Trash2, PanelLeftClose, PanelLeftOpen } from 'lucide-react';

import {
  DEAL_STAGES, TRIAGE_DECISIONS, BULK_TRIAGE_LIMIT,
  type DealStage, type TriageDecision, formatDate, formatDayMonth, formatFullDateTime, formatMonthYear, formatTime, formatWeekday, formatWeekdayDate, formatMoney, formatDayMonthTime, REPLY_INTENT_LABELS,
  previewText, senderLabel as sharedSenderLabel, companyFromEmail as sharedCompanyFromEmail,
  MAIL_KIND_LABELS, type MailKind, type InboxTeammate, formatBytes,
  signatureAppliesTo, resolveSignatureUse } from '@lemlist/shared';
import { InlineError } from '../../components/ui/AsyncPanel';
import { useAuth } from '../../context/AuthContext';
import { replyDrafts } from '../../lib/replyDrafts';

/* ─── Types ────────────────────────────────────────── */
type Folder = 'inbox' | 'starred' | 'sent' | 'archived' | 'scheduled' | 'needs_triage' | 'other' | 'snoozed' | 'assigned';

interface ConversationThread {
  contactEmail: string;
  contactName: string | null;
  latestMessage: Message;
  messageCount: number;
  hasUnread: boolean;
  isStarred: boolean;
  /** One of ours in it was checked and found unanswered (a nudge fired). */
  noReplyYet: boolean;
  /** Why it is back at the top, if it is. */
  resurfaced: 'snooze' | 'nudge' | null;
  resurfacedAt: string | null;
  /** Who it is assigned to, if anybody. */
  assignedTo: string | null;
}

interface SmtpAccount {
  id: string;
  email_address: string;
  label?: string;
  is_active: boolean;
  is_verified: boolean;
  signature_html?: string | null;
  signature_auto?: boolean;
  signature_use?: 'all' | 'new' | 'replies' | 'none';
}

interface Message {
  id: string;
  from_email: string;
  to_email: string;
  subject: string | null;
  body_html: string | null;
  body_text: string | null;
  is_read: boolean;
  /** Set when a machine sent it — never counted as a reply. */
  auto_reply_kind?: 'out_of_office' | 'auto_reply' | null;
  /** 'linkedin' for a LinkedIn message the agent read (095); otherwise email. */
  channel?: 'email' | 'linkedin' | null;
  /** The conversation it belongs to; 'linkedin:<thread>' for a LinkedIn one. */
  thread_id?: string | null;
  /** The mailbox folder it was synced from (INBOX, Sent, Junk...). */
  imap_folder?: string | null;
  /** What came attached - names and sizes; the files stay in the mailbox (090). */
  attachments?: Array<{ filename: string; content_type: string; size: number }> | null;
  /** Person, or mail (newsletter, notification, receipt, your own mailboxes). */
  mail_kind?: MailKind | null;
  /** The name their mail client sent, e.g. "GO Markets". */
  sender_name?: string | null;
  relay_summary?: string | null;
  relay_next_step?: string | null;
  relay_engine?: 'ai' | 'rules' | 'manual' | null;
  is_starred?: boolean;
  is_archived?: boolean;
  direction?: string;
  received_at: string;
  contact_name: string | null;
  contact_email?: string | null;
  contact_id?: string | null;
  campaign_name: string | null;
  campaign_id: string | null;
  smtp_account_id?: string | null;
  smtp_email?: string | null;
  smtp_label?: string | null;
  sara_intent: string | null;
  sara_confidence: number | null;
  sara_draft_reply: string | null;
  sara_action: string | null;
  sara_status: string;
  /** What this reply was decided to be. Null is the queue. */
  triage_decision?: TriageDecision | null;
  /** The lead or follow-up that decision made, so undo can remove exactly it. */
  triage_ref?: string | null;
  /** Out of the inbox until then. */
  snoozed_until?: string | null;
  /** On mail we sent: when to check for an answer, and whether none came. */
  nudge_at?: string | null;
  nudge_fired_at?: string | null;
  /** A snooze ended or a nudge fired; held at the top until opened. */
  resurfaced_at?: string | null;
  resurfaced_reason?: 'snooze' | 'nudge' | null;
  assigned_to?: string | null;
  /** A teammate's mail, assigned to you: readable here, not yours to act on. */
  read_only?: boolean;
}

/* ─── Helpers ──────────────────────────────────────── */
function timeAgo(date: string): string {
  const now = new Date();
  const d = new Date(date);
  const diff = now.getTime() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  return formatDayMonth(d);
}

function senderInitial(msg: Message): string {
  const name = msg.contact_name || msg.from_email || '';
  return (name[0] || '?').toUpperCase();
}

function senderName(msg: Message): string {
  // "info" and "notifications" told nobody anything. The name their mail
  // client sent, or the company behind the domain, does.
  return msg.contact_name || sharedSenderLabel(msg.from_email, msg.sender_name) || 'Unknown';
}

/** True when this is mail rather than a person writing. */
/**
 * Where a LinkedIn message's conversation lives on LinkedIn. The agent
 * files it with thread_id 'linkedin:<thread>'; without one, the messaging
 * home is the nearest place to answer from.
 */
function linkedinThreadUrl(msg: { thread_id?: string | null }): string {
  const id = /^linkedin:([\w:.-]+)$/.exec(msg.thread_id || '')?.[1];
  return id && !id.startsWith('contact-')
    ? `https://www.linkedin.com/messaging/thread/${encodeURIComponent(id)}/`
    : 'https://www.linkedin.com/messaging/';
}

/** A small mark that says a message came in on LinkedIn, not by email. */
function LinkedinBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 text-micro font-semibold px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-700 dark:text-sky-400 flex-shrink-0"
      title="Read from LinkedIn by the agent. Answer it on LinkedIn."
    >
      <Linkedin className="h-2.5 w-2.5" />LinkedIn
    </span>
  );
}

function isMail(msg: { mail_kind?: MailKind | null }): boolean {
  return !!msg.mail_kind && msg.mail_kind !== 'person';
}

/** Strip HTML tags and decode common entities for plain-text snippet */
function stripHtml(str: string): string {
  return str
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    // Real emails are full of ASCII divider runs ("-----", "====", "____") —
    // junk in a one-line preview, so collapse them away.
    .replace(/[-_=~*•—]{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function msgSnippet(msg: Message): string {
  // Their words: no quoted history, no wall of tracking links. Empty string
  // (not a placeholder) so rows can simply omit the line.
  // Cut on a word and say so: a hard slice at 140 left rows ending "a little e".
  const text = stripHtml(previewText(msg.body_text, msg.body_html, 160));
  if (text.length <= 140) return text;
  const cut = text.slice(0, 140);
  const space = cut.lastIndexOf(' ');
  return `${(space > 100 ? cut.slice(0, space) : cut).replace(/[\s,.;:-]+$/, '')}…`;
}

/** "Today" / "Yesterday" / "Monday" / "Mon, Jun 12" — for timeline day separators. */
function dayLabel(date: string): string {
  const d = new Date(date);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays > 1 && diffDays < 7) return formatWeekday(d);
  return formatFullDateTime(d);
}

/** Strip Re:/Fwd: prefixes for subject-change detection within a thread. */
function baseSubject(s: string | null | undefined): string {
  return (s || '').replace(/^((re|fwd?|fw)\s*:\s*)+/i, '').trim().toLowerCase();
}

/** A company name from a work-email domain; null for free providers. Reads
    past sending subdomains, so info@mc.gomarkets.com is not "Mc". */
const companyFromEmail = sharedCompanyFromEmail;

/* ─── Email signatures ─────────────────────────────── */
/** True when a signature HTML string carries any real content. */
function hasSignature(html?: string | null): boolean {
  return !!html && html.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim().length > 0;
}

/** Append the inbox signature to a draft body when the toggle is on. */
function withSignature(
  html: string,
  text: string,
  sigHtml: string | null | undefined,
  on: boolean,
): { body: string; body_html: string } {
  if (on && hasSignature(sigHtml)) {
    return {
      body_html: `${html}<br><br>${sigHtml}`,
      body: `${text}\n\n${stripHtml(sigHtml!)}`,
    };
  }
  return { body: text, body_html: html };
}

/** Signature on/off state for a composer, following the selected sender inbox. */
function useSignatureState(accounts: SmtpAccount[], senderId: string, kind: 'new' | 'reply', resetKey?: string | null) {
  const acct = accounts.find(a => a.id === senderId);
  const sigHtml = acct?.signature_html || null;
  const available = hasSignature(sigHtml);
  // The inbox's Gmail-style setting: every email, new only, replies and
  // forwards only, or none. A forward counts as a reply, as in Gmail.
  const auto = signatureAppliesTo(resolveSignatureUse(acct), kind);
  const [on, setOn] = useState(false);
  // Whenever the sender changes (or accounts finish loading), follow that
  // inbox's "always add" default — so the signature swaps with the sender.
  // Also re-derive on resetKey (the open conversation): without it, manually
  // toggling the signature off for one thread then opening a reply on a
  // different thread that happens to route through the same sender account
  // would carry the "off" state over silently, since senderId never changed.
  useEffect(() => {
    setOn(available && auto);
  }, [senderId, available, auto, resetKey]);
  return { sigHtml, available, on: on && available, toggle: () => setOn(o => !o), setOn };
}

/** The signature rendered inline in the composer — reads as part of the email
    body (a hairline separator, same body text), exactly how it sends. A quiet
    remove control appears on hover. */
function SignaturePreview({ html, onRemove }: { html: string; onRemove: () => void }) {
  return (
    <div className="group relative px-4 pb-4">
      <div
        className="prose prose-sm max-w-none text-heading leading-relaxed text-[var(--text-primary)] border-t border-[var(--border-subtle)] pt-3 mt-1 [&_p]:my-1 [&_a]:text-[var(--indigo-text)] [&_a]:no-underline [&_img]:max-h-16 [&_img]:inline"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <button
        type="button"
        onClick={onRemove}
        title="Remove signature"
        className="absolute top-2 right-3 flex items-center gap-1 h-6 px-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-micro font-medium text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100 hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shadow-sm transition-opacity"
      >
        <X className="h-3 w-3" /> Signature
      </button>
    </div>
  );
}

/** The add/remove signature toggle button shown in a composer's action bar. */
function SignatureButton({ available, on, onToggle, compact }: { available: boolean; on: boolean; onToggle: () => void; compact?: boolean }) {
  if (!available) return null;
  if (compact) {
    return (
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={on}
        aria-label={on ? 'Remove signature' : 'Add signature'}
        title={on ? 'Remove signature' : 'Add signature'}
        className={cn('icon-btn h-8 w-8 flex-shrink-0', on && 'bg-[var(--indigo-subtle)] !text-[var(--indigo-text)]')}
      >
        <PenLine className="h-4 w-4" />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onToggle}
      title={on ? 'Remove signature' : 'Add signature'}
      className={cn(
        'flex items-center gap-1.5 h-9 px-3 rounded-lg text-strong font-medium transition-colors',
        on
          ? 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)]'
          : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
      )}
    >
      <PenLine className="h-3.5 w-3.5" />
      Signature
    </button>
  );
}

/** The send-shortcut key as this keyboard labels it. */
const MOD_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';

/** "34m" / "5h" / "2d" — for avg-reply-gap stats. */
function humanizeMs(ms: number): string {
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.round(hrs / 24)}d`;
}

/**
 * How a settled decision reads in a list row.
 *
 * Green for a lead because that is the outcome the whole product exists to
 * produce; slate for a snooze because nothing has happened yet; rose for a
 * suppression because it is the one that reaches outside this screen and
 * should be visible at a glance when you scan back over what you cleared.
 */
const TRIAGE_PILL: Record<TriageDecision, { label: string; cls: string }> = {
  interested: { label: 'Lead', cls: tonePill('positive') },
  later: { label: 'Later', cls: tonePill('neutral') },
  not_interested: { label: 'Passed', cls: tonePill('negative') },
};

/** What Relay recommends doing with a reply, as a sentence. */
const RELAY_ACTION_TEXT: Record<string, string> = {
  reply: 'Worth an answer - Relay suggests replying.',
  unsubscribe: 'They asked to stop hearing from you - Relay suggests unsubscribing them.',
  stop_sequence: 'Relay suggests stopping the sequence for this person.',
  archive: 'Nothing to answer - Relay suggests archiving it.',
  escalate: 'Relay flagged this one for a person to look at.',
};

/* Each intent in the shared status language (see ui/tone). */
const INTENT_TONE: Record<string, Tone> = {
  interested: 'positive', meeting: 'brand', objection: 'attention', not_now: 'neutral',
  unsubscribe: 'negative', out_of_office: 'neutral', bounce: 'negative', other: 'neutral',
};
const INTENT_COLORS: Record<string, { bg: string; text: string; label: string }> = Object.fromEntries(
  Object.entries(INTENT_TONE).map(([k, t]) => [k, { bg: TONE[t].bg, text: TONE[t].text, label: REPLY_INTENT_LABELS[k as keyof typeof REPLY_INTENT_LABELS].label }]),
);

/** Solid hex per intent — used for sidebar dots where Tailwind classes don't fit. */
const INTENT_HEX: Record<string, string> = {
  interested: '#4F6B5C',
  meeting: '#2F48B8',
  objection: '#7A6A3F',
  not_now: '#6E6E73',
  unsubscribe: '#9A5748',
  out_of_office: '#6B3F62',
  bounce: '#9A5748',
  other: '#6E6E73',
};

const TAG_OPTIONS = [
  { value: 'all', label: 'All tags' },
  ...(['interested', 'meeting', 'not_now', 'objection', 'out_of_office', 'unsubscribe', 'bounce', 'other'] as const)
    .map((value) => ({ value, label: REPLY_INTENT_LABELS[value].label })),
];

/* Dot colors for the intent rows in the mail-nav rail */
const INTENT_DOTS: Record<string, string> = {
  interested: '#4F6B5C',
  meeting: '#2F48B8',
  not_now: '#6E6E73',
  objection: '#7A6A3F',
  out_of_office: '#6B3F62',
  unsubscribe: '#9A5748',
  bounce: '#9A5748',
  other: '#8E8E88',
};

/*
 * What came attached. The names and sizes are kept with the message; the
 * files stay in the mailbox they arrived in, and clicking one fetches it
 * from there (GET /inbox/:id/attachments/:index).
 */
function AttachmentList({ items, messageId, canDownload = true }: {
  items?: Array<{ filename: string; content_type: string; size: number }> | null;
  messageId: string;
  canDownload?: boolean;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  if (!items || items.length === 0) return null;
  const download = async (i: number, filename: string) => {
    if (busy !== null) return;
    setBusy(i);
    try {
      await inboxApi.downloadAttachment(messageId, i, filename);
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err?.message || 'Could not download that attachment');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="mx-5 mb-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-caption font-semibold text-[var(--text-secondary)]">
        <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
        {items.length === 1 ? '1 attachment' : `${items.length} attachments`}
      </p>
      <ul className="mt-1.5 space-y-0.5">
        {items.map((a, i) => (
          <li key={`${a.filename}-${i}`}>
            {canDownload ? (
              <button
                type="button"
                onClick={() => download(i, a.filename)}
                disabled={busy !== null}
                title={`Download ${a.filename}`}
                className="group w-full flex items-center justify-between gap-3 rounded-md px-1 -mx-1 py-0.5 text-caption text-left hover:bg-[var(--bg-hover)] disabled:cursor-wait"
              >
                <span className="truncate text-[var(--indigo-text)] group-hover:underline">{a.filename}</span>
                <span className="flex flex-shrink-0 items-center gap-1.5 tabular text-[var(--text-tertiary)]">
                  {busy === i && <Loader2 className="h-3 w-3 animate-spin" aria-label="Downloading" />}
                  {formatBytes(a.size)}
                </span>
              </button>
            ) : (
              <span className="flex items-center justify-between gap-3 text-caption">
                <span className="truncate text-[var(--text-primary)]" title={a.filename}>{a.filename}</span>
                <span className="flex-shrink-0 tabular text-[var(--text-tertiary)]">{formatBytes(a.size)}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
      {!canDownload && (
        <p className="mt-1.5 text-micro text-[var(--text-tertiary)]">These are in a teammate&apos;s mailbox; ask them, or open it there.</p>
      )}
    </div>
  );
}

/* EmailBody (sandboxed iframe renderer) now lives in components/shared/EmailBody. */

/* ─── Sender Dropdown ─────────────────────────────── */
function SenderSelect({ accounts, value, onChange }: {
  accounts: SmtpAccount[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (accounts.length === 0) {
    return (
      <div className="text-body text-[var(--error)]">No SMTP accounts configured</div>
    );
  }
  if (accounts.length === 1) {
    return (
      <div className="flex items-center gap-1.5 text-strong text-[var(--text-primary)]">
        <AtSign className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
        <span>{accounts[0].label || accounts[0].email_address}</span>
        <span className="text-body text-[var(--text-tertiary)]">&lt;{accounts[0].email_address}&gt;</span>
      </div>
    );
  }
  return (
    <div className="relative">
      <select
        aria-label="Send from"
        value={value}
        onChange={e => onChange(e.target.value)}
        // A ghost of the app-wide select: no box until you point at it. It
        // drew the global box and arrow and a second chevron on top.
        className="w-full !min-h-0 h-7 pl-2 rounded-md border-transparent !bg-transparent text-body font-medium text-[var(--text-primary)] outline-none hover:!border-[var(--border-subtle)] focus-visible:shadow-[var(--ring-focus)] cursor-pointer truncate"
      >
        {accounts.map(a => (
          <option key={a.id} value={a.id}>
            {/* The label is often the address itself; "x (x)" said it twice
                and truncated to half of the second copy. */}
            {a.label && a.label.trim().toLowerCase() !== a.email_address.toLowerCase() ? `${a.label} (${a.email_address})` : a.email_address}
          </option>
        ))}
      </select>
    </div>
  );
}

/* ─── Compose Modal ───────────────────────────────── */
function ComposeModal({ onClose, onSend, onSchedule, sending, smtpAccounts, templates, initialTo, initialSubject }: {
  onClose: () => void;
  onSend: (data: { to: string; subject: string; body: string; body_html?: string; smtp_account_id?: string } & SendExtras) => void;
  onSchedule: (data: { to: string; subject: string; body: string; body_html?: string; smtp_account_id?: string; scheduled_at: string }) => void;
  sending?: boolean;
  smtpAccounts: SmtpAccount[];
  templates?: { id: string; name: string; subject: string; body_html: string }[];
  /** Prefilled, e.g. writing to the contact of a teammate's conversation. */
  initialTo?: string;
  initialSubject?: string;
}) {
  const [to, setTo] = useState(initialTo || '');
  const [subject, setSubject] = useState(initialSubject || '');
  const files = useOutgoingAttachments();
  const [nudgeDays, setNudgeDays] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const [senderId, setSenderId] = useState(smtpAccounts[0]?.id || '');
  const [expanded, setExpanded] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const scheduleId = useId();
  const editor = useRichTextEditorRef();
  const sig = useSignatureState(smtpAccounts, senderId, 'new');
  const panelRef = useRef<HTMLDivElement>(null);
  const topmost = useOverlayStack(true, onClose);
  useFocusTrap(panelRef, true, { topmost });

  // smtpAccounts is fetched async and can still be empty when this modal
  // first mounts; resync once accounts arrive so the selected sender always
  // matches what's actually shown in <SenderSelect>.
  useEffect(() => {
    if (!senderId && smtpAccounts[0]) {
      setSenderId(smtpAccounts[0].id);
    }
  }, [smtpAccounts, senderId]);

  const canSend = to && subject && !editor.isEmpty && !sending && !reading && smtpAccounts.length > 0;

  const handleSchedule = (scheduledAt: string) => {
    if (to && subject && !editor.isEmpty) {
      const b = withSignature(editor.html, editor.text, sig.sigHtml, sig.on);
      onSchedule({ to, subject, body: b.body, body_html: b.body_html, smtp_account_id: senderId || undefined, scheduled_at: scheduledAt });
      setShowSchedule(false);
    }
  };

  const senderAcct = smtpAccounts.find(a => a.id === senderId) || smtpAccounts[0];

  return (
    <div className={`fixed inset-0 z-50 flex ${expanded ? 'items-center justify-center' : 'items-end justify-end'} p-4`}>
      <div className="fixed inset-0 bg-black/25 backdrop-blur-[1px]" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="compose-title"
        tabIndex={-1}
        className={`relative bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-default)] flex flex-col transition-all duration-200 overflow-hidden focus:outline-none ${
          expanded ? 'w-[820px] max-h-[85vh]' : 'w-[640px] max-h-[85vh]'
        }`}
        style={{ boxShadow: 'var(--shadow-xl)' }}
      >
        {/* Header — matches the reply composer's icon + title language */}
        <div className="flex items-center gap-2.5 px-4 h-[52px] border-b border-[var(--border-subtle)] flex-shrink-0">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--indigo-subtle)] flex-shrink-0">
            <MailPlus className="h-3.5 w-3.5 text-[var(--indigo-text)]" />
          </span>
          <h2 id="compose-title" className="flex-1 text-strong font-semibold text-[var(--text-primary)]">New message</h2>
          <button aria-label={expanded ? 'Minimize' : 'Expand'}
            onClick={() => setExpanded(!expanded)}
            className="icon-btn h-7 w-7 flex-shrink-0"
            title={expanded ? 'Minimize' : 'Expand'}
          >
            {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button aria-label="Close" onClick={onClose} title="Close" className="icon-btn h-7 w-7 flex-shrink-0"><X className="h-3.5 w-3.5" /></button>
        </div>

        {/* To — recipient, with the sending-inbox routing on the right (two identities) */}
        <div className="flex items-center gap-2.5 px-4 h-11 border-b border-[var(--border-subtle)] flex-shrink-0 focus-within:shadow-[inset_0_-2px_0_var(--indigo)]">
          <label htmlFor="compose-to" className="text-caption font-medium text-[var(--text-tertiary)] flex-shrink-0">To</label>
          <input id="compose-to" value={to} onChange={e => setTo(e.target.value)} className="flex-1 min-w-0 bg-transparent text-strong text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]" placeholder="recipient@example.com" autoFocus />
          <span className="text-caption text-[var(--text-tertiary)] flex-shrink-0 hidden sm:inline">via</span>
          <div className="min-w-0 max-w-[190px] flex-shrink-0">
            <SenderSelect accounts={smtpAccounts} value={senderId} onChange={setSenderId} />
          </div>
          {senderAcct && (senderAcct.is_verified ? (
            <span className="inline-flex items-center gap-1 text-micro font-medium text-emerald-600 dark:text-emerald-400 flex-shrink-0" title="This inbox is verified for sending.">
              <BadgeCheck className="h-3.5 w-3.5" /><span className="hidden md:inline">Verified</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-micro font-medium text-amber-600 dark:text-amber-400 flex-shrink-0" title="This inbox isn't verified for sending — deliverability may suffer.">
              Unverified
            </span>
          ))}
        </div>

        {/* Subject */}
        <div className="flex items-center gap-2.5 px-4 h-11 border-b border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_40%,transparent)] flex-shrink-0 focus-within:shadow-[inset_0_-2px_0_var(--indigo)]">
          <label htmlFor="compose-subject" className="text-caption font-medium text-[var(--text-tertiary)] flex-shrink-0">Subject</label>
          <input id="compose-subject" value={subject} onChange={e => setSubject(e.target.value)} className="flex-1 min-w-0 bg-transparent text-strong text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]" placeholder="Add a subject" />
        </div>

        {/* Writing surface — seamless bare editor, like the reply composer */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          <RichTextEditor
            bare
            placeholder="Write your message…"
            onChange={editor.handleChange}
            onTemplateSelect={(t) => { if (t.subject) setSubject(t.subject); }}
            templates={templates}
            minHeight={expanded ? '320px' : '200px'}
          />
          {sig.on && (
            <SignaturePreview html={sig.sigHtml!} onRemove={() => sig.setOn(false)} />
          )}
          <AttachmentChips state={files} />
        </div>

        {/* Action bar — Discard left, Schedule + Send right */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_30%,transparent)] flex-shrink-0">
          <div className="flex items-center gap-1 min-w-0">
            <button onClick={onClose} className="h-9 px-3 rounded-lg text-strong font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors">Discard</button>
            <SignatureButton available={sig.available} on={sig.on} onToggle={sig.toggle} />
            <AttachButton state={files} disabled={sending} />
            <span className="hidden md:inline-flex"><NudgeSelect value={nudgeDays} onChange={setNudgeDays} disabled={sending} /></span>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <button
                onClick={() => setShowSchedule(!showSchedule)}
                aria-haspopup="true"
                aria-expanded={showSchedule}
                aria-controls={showSchedule ? scheduleId : undefined}
                // Scheduled mail is stored as a row and sent later; it has
                // nowhere to keep files until then, so it carries none.
                disabled={!canSend || files.count > 0}
                title={files.count > 0 ? 'Scheduled emails cannot carry attachments yet - send now, or remove the files' : 'Schedule send'}
                className={`flex items-center gap-1.5 h-9 px-3 rounded-md text-strong font-medium transition-all disabled:opacity-40 ${
                  showSchedule
                    ? 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)] border border-[rgba(47,63,156,0.25)]'
                    : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <CalendarClock className="h-3.5 w-3.5" />
                <span>Schedule</span>
                <ChevronDown className={`h-3 w-3 transition-transform ${showSchedule ? 'rotate-180' : ''}`} />
              </button>
              {showSchedule && <ScheduleSendPicker id={scheduleId} onSchedule={handleSchedule} onClose={() => setShowSchedule(false)} />}
            </div>
            <button
              onClick={async () => {
                if (!canSend) return;
                const b = withSignature(editor.html, editor.text, sig.sigHtml, sig.on);
                let attachments: SendExtras['attachments'];
                if (files.count > 0) {
                  setReading(true);
                  try {
                    attachments = await files.toPayload();
                  } catch {
                    toast.error('One of the files could not be read. Remove it and attach it again.');
                    return;
                  } finally {
                    setReading(false);
                  }
                }
                onSend({ to, subject, body: b.body, body_html: b.body_html, smtp_account_id: senderId || undefined, attachments, nudge_days: nudgeDays });
              }}
              disabled={!canSend}
              className="flex items-center gap-2 h-9 px-4 rounded-md bg-[var(--indigo)] text-[var(--on-indigo)] text-strong font-medium hover:bg-[var(--indigo-hover)] transition-colors disabled:opacity-40 shadow-[inset_0_1px_0_rgba(255,255,255,0.15),0_1px_2px_rgba(24,25,29,0.35)]"
            >
              {sending ? 'Sending…' : 'Send'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── AI Reply Assist Bar ─────────────────────────── */
/*
 * "Ask Relay to write it": a prompt line that opens above the composer's
 * action bar. Its trigger lives in that bar now, beside the other tools;
 * on its own row under the editor it read as a stray label.
 */
function AiAssistBar({ messageId, onInsert, onClose }: { messageId: string; onInsert: (html: string) => void; onClose: () => void }) {
  const [prompt, setPrompt] = useState('');

  const aiMut = useMutation({
    mutationFn: ({ id, prompt }: { id: string; prompt: string }) => inboxApi.aiReplyAssist(id, prompt),
    onSuccess: (data) => {
      onInsert(data.html);
      setPrompt('');
      onClose();
      toast.success('Draft written - review it before sending');
    },
    onError: () => toast.error('Relay could not write that one. Try rewording it.'),
  });

  return (
    <div className="flex items-center gap-2 px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <span className="flex-shrink-0 text-caption font-medium text-[var(--text-secondary)]">Relay</span>
      <input
        aria-label="Describe your reply"
        value={prompt}
        onChange={e => setPrompt(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && prompt.trim() && !aiMut.isPending) {
            aiMut.mutate({ id: messageId, prompt: prompt.trim() });
          }
          if (e.key === 'Escape') onClose();
        }}
        placeholder="Tell Relay what to say, e.g. 'accept Thursday at 2pm'"
        className="flex-1 bg-transparent text-strong text-[var(--text-primary)] outline-none focus-visible:shadow-none placeholder:text-[var(--text-tertiary)]"
        autoFocus
      />
      <button
        onClick={() => {
          if (prompt.trim() && !aiMut.isPending) {
            aiMut.mutate({ id: messageId, prompt: prompt.trim() });
          }
        }}
        disabled={!prompt.trim() || aiMut.isPending}
        className="btn-primary h-7"
      >
        {aiMut.isPending ? (
          <><Loader2 className="h-3 w-3 animate-spin" /> Writing…</>
        ) : (
          'Write it'
        )}
      </button>
      <button aria-label="Close"
        onClick={() => onClose()}
        className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/* ─── Custom Calendar Grid ────────────────────────── */
function CustomCalendar({ selected, onSelect }: { selected: Date | null; onSelect: (d: Date) => void }) {
  const [viewDate, setViewDate] = useState(() => selected || new Date());
  const today = useMemo(() => { const d = new Date(); d.setHours(0,0,0,0); return d; }, []);

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const monthLabel = formatMonthYear(viewDate);

  const days = useMemo(() => {
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrev = new Date(year, month, 0).getDate();
    const cells: { day: number; current: boolean; date: Date }[] = [];

    // Previous month trailing days
    for (let i = firstDay - 1; i >= 0; i--) {
      const d = daysInPrev - i;
      cells.push({ day: d, current: false, date: new Date(year, month - 1, d) });
    }
    // Current month
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ day: d, current: true, date: new Date(year, month, d) });
    }
    // Next month leading days
    const remaining = 7 - (cells.length % 7);
    if (remaining < 7) {
      for (let d = 1; d <= remaining; d++) {
        cells.push({ day: d, current: false, date: new Date(year, month + 1, d) });
      }
    }
    return cells;
  }, [year, month]);

  const isSameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const isPast = (d: Date) => d < today;

  return (
    <div>
      {/* Month navigation */}
      <div className="flex items-center justify-between mb-3">
        <button aria-label="Previous month"
          onClick={() => setViewDate(new Date(year, month - 1, 1))}
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
        <span className="text-strong font-semibold text-[var(--text-primary)]">{monthLabel}</span>
        <button aria-label="Next month"
          onClick={() => setViewDate(new Date(year, month + 1, 1))}
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Day headers */}
      <div className="grid grid-cols-7 mb-1">
        {['Su','Mo','Tu','We','Th','Fr','Sa'].map(d => (
          <div key={d} className="text-center text-micro font-semibold text-[var(--text-tertiary)] py-1">{d}</div>
        ))}
      </div>

      {/* Day cells */}
      <div className="grid grid-cols-7">
        {days.map((cell, i) => {
          const isSelected = selected && isSameDay(cell.date, selected);
          const isToday = isSameDay(cell.date, today);
          const disabled = isPast(cell.date) || !cell.current;
          return (
            <button
              key={i}
              disabled={disabled}
              onClick={() => onSelect(cell.date)}
              className={`relative w-full aspect-square flex items-center justify-center text-body rounded-lg transition-all ${
                isSelected
                  ? 'bg-[var(--indigo)] text-[var(--bg-app)] font-semibold shadow-sm'
                  : isToday
                    ? 'font-semibold text-[var(--indigo-text)] hover:bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)]'
                    : !cell.current
                      ? 'text-[var(--text-tertiary)]'
                      : disabled
                        ? 'text-[var(--text-tertiary)] cursor-not-allowed'
                        : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {cell.day}
              {isToday && !isSelected && (
                <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-[var(--indigo)]" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ─── Custom Time Picker ─────────────────────────── */
function CustomTimePicker({ value, onChange }: { value: { hour: number; minute: number }; onChange: (v: { hour: number; minute: number }) => void }) {
  const isPM = value.hour >= 12;
  const display12 = value.hour === 0 ? 12 : value.hour > 12 ? value.hour - 12 : value.hour;

  const hours12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const minutes = [0, 15, 30, 45];

  const setHour12 = (h12: number) => {
    let h24 = h12;
    if (isPM) h24 = h12 === 12 ? 12 : h12 + 12;
    else h24 = h12 === 12 ? 0 : h12;
    onChange({ hour: h24, minute: value.minute });
  };

  const togglePeriod = () => {
    onChange({ hour: (value.hour + 12) % 24, minute: value.minute });
  };

  return (
    <div>
      {/* Period toggle + selected time display */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
          <span className="text-strong font-semibold text-[var(--text-primary)]">
            {display12}:{String(value.minute).padStart(2, '0')} {isPM ? 'PM' : 'AM'}
          </span>
        </div>
        <div className="flex rounded-lg border border-[var(--border-subtle)] overflow-hidden">
          <button
            onClick={() => { if (isPM) togglePeriod(); }}
            className={`px-2.5 py-1 text-caption font-semibold transition-all ${
              !isPM ? 'bg-[var(--indigo)] text-[var(--bg-app)]' : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]'
            }`}
          >AM</button>
          <button
            onClick={() => { if (!isPM) togglePeriod(); }}
            className={`px-2.5 py-1 text-caption font-semibold transition-all border-l border-[var(--border-subtle)] ${
              isPM ? 'bg-[var(--indigo)] text-[var(--bg-app)]' : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]'
            }`}
          >PM</button>
        </div>
      </div>

      {/* Hour grid */}
      <div className="mb-2">
        <span className="text-micro font-semibold text-[var(--text-tertiary)] mb-1.5 block">Hour</span>
        <div className="grid grid-cols-6 gap-1">
          {hours12.map(h => (
            <button
              key={h}
              onClick={() => setHour12(h)}
              className={`py-1.5 rounded-lg text-body font-medium transition-all ${
                display12 === h
                  ? 'bg-[var(--indigo)] text-[var(--bg-app)] shadow-sm'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              {h}
            </button>
          ))}
        </div>
      </div>

      {/* Minute grid */}
      <div>
        <span className="text-micro font-semibold text-[var(--text-tertiary)] mb-1.5 block">Minute</span>
        <div className="grid grid-cols-4 gap-1">
          {minutes.map(m => (
            <button
              key={m}
              onClick={() => onChange({ ...value, minute: m })}
              className={`py-1.5 rounded-lg text-body font-medium transition-all ${
                value.minute === m
                  ? 'bg-[var(--indigo)] text-[var(--bg-app)] shadow-sm'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              :{String(m).padStart(2, '0')}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ─── Schedule Send Picker ────────────────────────── */
function ScheduleSendPicker({ onSchedule, onClose, id, align = 'left' }: { onSchedule: (date: string) => void; onClose: () => void; id?: string; align?: 'left' | 'right' }) {
  const { panelProps } = usePopover(true, onClose);
  const ref = panelProps.ref;
  const [view, setView] = useState<'presets' | 'calendar' | 'time'>('presets');
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [selectedTime, setSelectedTime] = useState({ hour: 9, minute: 0 });

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      // Pressing the button that opened it is not an outside click: closing
      // here let that same click reopen it, so the button could never close it.
      const t = e.target as Element | null;
      if (id && t?.closest?.(`[aria-controls="${id}"]`)) return;
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose, id]);

  const presets = useMemo(() => {
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const nextMonday = new Date(now);
    nextMonday.setDate(nextMonday.getDate() + ((8 - nextMonday.getDay()) % 7 || 7));

    const fmt = (d: Date, h: number, m: number) => {
      const dt = new Date(d);
      dt.setHours(h, m, 0, 0);
      return dt;
    };

    const items: { label: string; sublabel: string; date: Date; icon: React.ElementType }[] = [];

    const tomMorn = fmt(tomorrow, 8, 0);
    items.push({
      label: 'Tomorrow morning',
      sublabel: formatWeekdayDate(tomMorn) + ' · 8:00 AM',
      date: tomMorn,
      icon: Sun,
    });

    const tomAfter = fmt(tomorrow, 13, 0);
    items.push({
      label: 'Tomorrow afternoon',
      sublabel: formatWeekdayDate(tomAfter) + ' · 1:00 PM',
      date: tomAfter,
      icon: CloudSun,
    });

    if (now.getDay() !== 1) {
      const monMorn = fmt(nextMonday, 8, 0);
      items.push({
        label: 'Monday morning',
        sublabel: formatWeekdayDate(monMorn) + ' · 8:00 AM',
        date: monMorn,
        icon: Briefcase,
      });
    }

    return items;
  }, []);

  const handleConfirmSchedule = () => {
    if (!selectedDate) return;
    const dt = new Date(selectedDate);
    dt.setHours(selectedTime.hour, selectedTime.minute, 0, 0);
    if (dt <= new Date()) {
      toast.error('Scheduled time must be in the future');
      return;
    }
    onSchedule(dt.toISOString());
  };

  const selectedDateLabel = selectedDate
    ? formatWeekdayDate(selectedDate)
    : '';

  const isPM = selectedTime.hour >= 12;
  const display12 = selectedTime.hour === 0 ? 12 : selectedTime.hour > 12 ? selectedTime.hour - 12 : selectedTime.hour;
  const selectedTimeLabel = `${display12}:${String(selectedTime.minute).padStart(2, '0')} ${isPM ? 'PM' : 'AM'}`;

  return (
    <div {...panelProps} id={id ?? panelProps.id} className={cn('absolute bottom-full mb-2 w-80 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl z-50 overflow-hidden', align === 'right' ? 'right-0' : 'left-0')} style={{ boxShadow: '0 8px 32px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.08)' }}>
      {/* Header */}
      <div className="px-4 py-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2">
          {view !== 'presets' && (
            <button aria-label="Back"
              onClick={() => setView(view === 'time' ? 'calendar' : 'presets')}
              className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          )}
          {view === 'presets' && (
            <div className="w-7 h-7 rounded-lg bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)] flex items-center justify-center">
              <CalendarClock className="h-3.5 w-3.5 text-[var(--indigo-text)]" />
            </div>
          )}
          <div className="flex-1">
            <p className="text-strong font-semibold text-[var(--text-primary)]">
              {view === 'presets' ? 'Schedule Send' : view === 'calendar' ? 'Pick a Date' : 'Pick a Time'}
            </p>
            <p className="text-caption text-[var(--text-tertiary)]">
              {view === 'presets' ? 'Choose when to deliver' : view === 'calendar' ? 'Select your send date' : selectedDateLabel}
            </p>
          </div>
        </div>
      </div>

      {/* Presets View */}
      {view === 'presets' && (
        <>
          <div className="p-2">
            {presets.map((p, i) => {
              const Icon = p.icon;
              return (
                <button
                  key={i}
                  onClick={() => onSchedule(p.date.toISOString())}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] transition-colors flex items-center gap-3 group"
                >
                  <div className="w-8 h-8 rounded-lg bg-[var(--bg-elevated)] group-hover:bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)] flex items-center justify-center transition-colors border border-[var(--border-subtle)] group-hover:border-[color:color-mix(in_srgb,var(--indigo)_20%,transparent)]">
                    <Icon className="h-4 w-4 text-[var(--text-tertiary)] group-hover:text-[var(--indigo-text)] transition-colors" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-strong font-medium text-[var(--text-primary)] block">{p.label}</span>
                    <span className="text-caption text-[var(--text-tertiary)]">{p.sublabel}</span>
                  </div>
                  <ChevronRight className="h-3.5 w-3.5 text-[var(--text-tertiary)] group-hover:text-[var(--text-tertiary)] transition-colors" />
                </button>
              );
            })}
          </div>
          <div className="mx-3 border-t border-[var(--border-subtle)]" />
          <div className="p-2">
            <button
              onClick={() => setView('calendar')}
              className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] transition-colors flex items-center gap-3 group"
            >
              <div className="w-8 h-8 rounded-lg bg-[var(--bg-elevated)] group-hover:bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)] flex items-center justify-center transition-colors border border-[var(--border-subtle)] group-hover:border-[color:color-mix(in_srgb,var(--indigo)_20%,transparent)]">
                <Calendar className="h-4 w-4 text-[var(--text-tertiary)] group-hover:text-[var(--indigo-text)] transition-colors" />
              </div>
              <div className="flex-1">
                <span className="text-strong font-medium text-[var(--text-primary)]">Custom date & time</span>
                <span className="text-caption text-[var(--text-tertiary)] block">Pick a specific date and time</span>
              </div>
              <ChevronRight className="h-3.5 w-3.5 text-[var(--text-tertiary)] group-hover:text-[var(--text-tertiary)] transition-colors" />
            </button>
          </div>
        </>
      )}

      {/* Calendar View */}
      {view === 'calendar' && (
        <div className="p-3">
          <CustomCalendar
            selected={selectedDate}
            onSelect={(d) => {
              setSelectedDate(d);
              setView('time');
            }}
          />
        </div>
      )}

      {/* Time View */}
      {view === 'time' && (
        <div className="p-3">
          <CustomTimePicker value={selectedTime} onChange={setSelectedTime} />
          <button
            onClick={handleConfirmSchedule}
            className="mt-3 w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-md bg-[var(--indigo)] text-[var(--on-indigo)] text-strong font-medium hover:bg-[var(--indigo-hover)] transition-colors shadow-[inset_0_1px_0_rgba(255,255,255,0.15),0_1px_2px_rgba(24,25,29,0.35)]"
          >
            Schedule for {selectedDateLabel} · {selectedTimeLabel}
          </button>
        </div>
      )}
    </div>
  );
}

/* ─── Folder Selector Dropdown ────────────────────── */
function FolderSelector({ folders, active, onChange }: {
  folders: { id: Folder; label: string; icon: React.ElementType; count?: number }[];
  active: Folder;
  onChange: (id: Folder) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menu = usePopover(open, () => setOpen(false));

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const current = folders.find(f => f.id === active) || folders[0];
  const CurrentIcon = current.icon;

  return (
    <div className="relative" ref={ref}>
      <button
        {...menu.triggerProps}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-body font-semibold text-[var(--text-primary)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] transition-colors"
      >
        <CurrentIcon className="h-3.5 w-3.5" />
        {current.label}
        {current.count ? (
          <span className="text-micro bg-[var(--indigo)] text-[var(--on-indigo)] rounded-full min-w-[16px] h-4 flex items-center justify-center px-1 font-bold">{current.count}</span>
        ) : null}
        <ChevronDown className={`h-3 w-3 text-[var(--text-tertiary)] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div {...menu.panelProps} className="absolute top-full left-0 mt-1 w-48 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl shadow-lg overflow-hidden z-50">
          {folders.map(f => {
            const FolderIcon = f.icon;
            const isActive = active === f.id;
            return (
              <button
                key={f.id}
                onClick={() => { onChange(f.id); setOpen(false); }}
                className={`w-full text-left px-3 py-2.5 text-body font-medium transition-colors flex items-center gap-2.5 ${
                  isActive ? 'bg-[rgba(47,63,156,0.08)] text-[var(--indigo-text)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <FolderIcon className={`h-3.5 w-3.5 ${isActive ? 'text-[var(--indigo-text)]' : 'text-[var(--text-tertiary)]'}`} />
                <span className="flex-1">{f.label}</span>
                {f.count ? (
                  <span className="text-micro bg-[var(--indigo)] text-[var(--on-indigo)] rounded-full min-w-[16px] h-4 flex items-center justify-center px-1 font-bold">{f.count}</span>
                ) : null}
                {isActive && (
                  <div className="w-1.5 h-1.5 rounded-full bg-[var(--pen)]" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ─── Tag Filter Dropdown ─────────────────────────── */
function TagFilterDropdown({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menu = usePopover(open, () => setOpen(false));

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const selected = TAG_OPTIONS.find(t => t.value === value) || TAG_OPTIONS[0];
  const intentColor = value !== 'all' ? INTENT_COLORS[value] : null;

  return (
    <div className="relative flex-shrink-0" ref={ref}>
      <button
        {...menu.triggerProps}
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-caption font-medium transition-all ${
          value !== 'all'
            ? `${intentColor?.bg || 'bg-[var(--bg-elevated)]'} ${intentColor?.text || 'text-[var(--text-primary)]'}`
            : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        <Tag className="h-3 w-3" />
        {selected.label}
        <ChevronDown className="h-2.5 w-2.5" />
      </button>
      {open && (
        <div {...menu.panelProps} className="absolute top-full right-0 mt-1 w-44 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl shadow-lg overflow-hidden z-50">
          {TAG_OPTIONS.map(opt => {
            const ic = opt.value !== 'all' ? INTENT_COLORS[opt.value] : null;
            return (
              <button
                key={opt.value}
                onClick={() => { onChange(opt.value); setOpen(false); }}
                className={`w-full text-left px-3 py-2 text-body font-medium transition-colors flex items-center gap-2 ${
                  value === opt.value ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {ic && <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'currentColor' }} />}
                {opt.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ─── Thread Timeline — conversation viewer ───────── */

/** Day separator pill that sits on the timeline rail. */
function DaySeparator({ label, gap }: { label: string; gap?: string }) {
  return (
    <div className="flex items-center gap-3 py-3" role="separator" aria-label={gap ? `${label}, ${gap}` : label}>
      <span className="h-px flex-1 bg-[var(--border-subtle)]" />
      <span className="text-micro font-semibold text-[var(--text-tertiary)]">
        {label}{gap && <span className="font-medium"> · {gap}</span>}
      </span>
      <span className="h-px flex-1 bg-[var(--border-subtle)]" />
    </div>
  );
}

/** One message on the timeline: direction-coded node + expandable card. */
function TimelineMessage({ msg, threadSubject, threadCampaign, isCurrent, expanded, onToggle }: {
  msg: Message;
  threadSubject: string | null;
  /** The campaign already named at the top of the conversation. */
  threadCampaign?: string | null;
  isCurrent: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const isOutbound = msg.direction === 'outbound';
  const intent = !isOutbound && msg.sara_intent && msg.sara_intent !== 'scheduled'
    ? (INTENT_COLORS[msg.sara_intent] || INTENT_COLORS.other)
    : null;
  const subjectChanged = !!baseSubject(msg.subject) && !!baseSubject(threadSubject) && baseSubject(msg.subject) !== baseSubject(threadSubject);
  const d = new Date(msg.received_at);
  const stamp = `${formatDayMonth(d)} · ${formatTime(d)}`;
  const viaInbox = msg.smtp_label || msg.smtp_email?.split('@')[0] || null;
  // The header above already says the selected message's intent and the
  // campaign, so a card only repeats them when they differ.
  const cardIntent = isCurrent ? null : intent;
  const cardCampaign = msg.campaign_name && msg.campaign_name !== threadCampaign ? msg.campaign_name : null;

  return (
    <div id={`msg-${msg.id}`} className="pb-2.5 animate-fade-in">
      <div className={cn(
        'panel overflow-hidden transition-shadow',
        // Yours are marked by an ink edge, not by a different shape: the
        // conversation reads top to bottom as one column of mail.
        isOutbound && 'shadow-[inset_3px_0_0_var(--indigo)]',
        isCurrent && !isOutbound && 'border-[var(--border-default)] shadow-[var(--shadow-card-hover)]',
        !expanded && 'hover:border-[var(--border-default)]',
      )}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className={cn(
            'w-full flex items-start gap-3 text-left px-4 transition-colors hover:bg-[color:color-mix(in_srgb,var(--bg-hover)_50%,transparent)]',
            expanded ? 'pt-3.5 pb-3' : 'py-2.5',
          )}
        >
          {isOutbound ? (
            <span className={cn('flex flex-shrink-0 items-center justify-center rounded-full bg-[var(--indigo)] text-[var(--on-indigo)] font-semibold', expanded ? 'h-9 w-9 text-caption' : 'h-7 w-7 text-micro')}>
              You
            </span>
          ) : (
            <Avatar name={msg.contact_name || senderName(msg)} email={msg.from_email} size={expanded ? 'md' : 'sm'} />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-strong font-semibold text-[var(--text-primary)] flex-shrink-0">
                {isOutbound ? 'You' : senderName(msg)}
              </span>
              {expanded && (
                <span className="text-caption text-[var(--text-tertiary)] truncate">
                  {isOutbound ? `to ${msg.to_email || 'contact'}` : msg.from_email}
                </span>
              )}
              {!expanded && (
                <span className="min-w-0 flex-1 truncate text-body text-[var(--text-tertiary)]">{msgSnippet(msg)}</span>
              )}
              {expanded && <span className="flex-1" />}
              {!expanded && intent && (
                <span className="hidden md:inline-flex items-center gap-1.5 text-caption font-medium text-[var(--text-secondary)] flex-shrink-0">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: INTENT_DOTS[msg.sara_intent || 'other'] || INTENT_DOTS.other }} />
                  {intent.label}
                </span>
              )}
              <span className="text-micro text-[var(--text-tertiary)] tabular flex-shrink-0 whitespace-nowrap" title={formatFullDateTime(msg.received_at)}>{stamp}</span>
              <ChevronDown className={cn('h-3.5 w-3.5 text-[var(--text-tertiary)] transition-transform flex-shrink-0', expanded && 'rotate-180')} />
            </div>

            {expanded && (cardIntent || subjectChanged || cardCampaign || viaInbox) && (
              <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                {cardIntent && (
                  <span className={cn('inline-flex items-center gap-1 text-micro font-semibold px-1.5 py-0.5 rounded-md', cardIntent.bg, cardIntent.text)}>
                    <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
                    {cardIntent.label}
                  </span>
                )}
                {viaInbox && (
                  <span className="inline-flex items-center text-micro font-medium px-1.5 py-0.5 rounded-md bg-[var(--bg-elevated)] text-[var(--text-tertiary)]" title={msg.smtp_email || undefined}>
                    {isOutbound ? 'from' : 'to'} {viaInbox}
                  </span>
                )}
                {cardCampaign && (
                  <span className="inline-flex items-center gap-1 text-micro font-medium px-1.5 py-0.5 rounded-md bg-[var(--bg-elevated)] text-[var(--text-tertiary)]"><Megaphone className="h-2.5 w-2.5" />{cardCampaign}</span>
                )}
                {subjectChanged && (
                  <span className="inline-flex items-center text-micro font-medium px-1.5 py-0.5 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 truncate max-w-[260px]" title={msg.subject || undefined}>
                    Subject: {msg.subject}
                  </span>
                )}
              </div>
            )}
          </div>
        </button>

        {expanded && (
          <div className="border-t border-[var(--border-subtle)]">
            <ErrorBoundary fallback={
              <div className="p-5 text-strong text-[var(--text-secondary)]">
                <p>{msg.body_text ? stripHtml(msg.body_text) : '(Unable to render email content)'}</p>
              </div>
            }>
              {/* A reading column: long lines across a wide pane are hard to follow. */}
              <div className="max-w-[720px]">
                <EmailBody html={msg.body_html} text={msg.body_text} />
              </div>
              <AttachmentList items={msg.attachments} messageId={msg.id} canDownload={!msg.read_only} />
            </ErrorBoundary>
          </div>
        )}
      </div>
    </div>
  );
}

function ThreadTimeline({ thread, threadSubject, threadCampaign, selectedId }: {
  thread: Message[];
  threadSubject: string | null;
  threadCampaign?: string | null;
  selectedId: string | null;
}) {
  // Expand the latest message and the selected one by default, collapse older ones
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const ids = new Set<string>();
    if (thread.length > 0) ids.add(thread[thread.length - 1].id);
    if (selectedId) ids.add(selectedId);
    return ids;
  });
  const [showEarlier, setShowEarlier] = useState(false);

  useEffect(() => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (thread.length > 0) next.add(thread[thread.length - 1].id);
      if (selectedId) next.add(selectedId);
      return next;
    });
  }, [thread.length, selectedId]);

  // Long threads fold everything but the last few behind a rail pill
  const RECENT = 4;
  const earlierCount = thread.length > RECENT ? thread.length - RECENT : 0;

  // If the selected message is inside the folded section, reveal it
  useEffect(() => {
    if (!selectedId || showEarlier || earlierCount === 0) return;
    if (thread.slice(0, earlierCount).some(m => m.id === selectedId)) setShowEarlier(true);
  }, [selectedId, earlierCount, showEarlier, thread]);

  const visible = showEarlier || earlierCount === 0 ? thread : thread.slice(earlierCount);

  const toggle = (id: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const rows: React.ReactNode[] = [];
  let prev: Date | null = null;

  if (earlierCount > 0) {
    rows.push(
      <div key="earlier" className="flex justify-center pb-2.5">
        <button
          onClick={() => setShowEarlier(v => !v)}
          className="flex items-center gap-1.5 h-7 pl-2 pr-3 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-default)] transition-colors shadow-sm"
        >
          {showEarlier ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          {showEarlier ? 'Hide earlier messages' : `Show ${earlierCount} earlier message${earlierCount === 1 ? '' : 's'}`}
        </button>
      </div>
    );
  }

  for (const msg of visible) {
    const d = new Date(msg.received_at);
    if (!prev || d.toDateString() !== prev.toDateString()) {
      const gapDays = prev ? Math.round((startOfDay(d) - startOfDay(prev)) / 86400000) : 0;
      rows.push(
        <DaySeparator
          key={`day-${msg.id}`}
          label={dayLabel(msg.received_at)}
          gap={gapDays >= 2 ? `${gapDays} days later` : undefined}
        />
      );
    }
    rows.push(
      <TimelineMessage
        key={msg.id}
        msg={msg}
        threadSubject={threadSubject}
        threadCampaign={threadCampaign}
        isCurrent={msg.id === selectedId}
        expanded={expandedIds.has(msg.id)}
        onToggle={() => toggle(msg.id)}
      />
    );
    prev = d;
  }

  return (
    <div>{rows}</div>
  );
}

/* ─── Contact context panel (right rail) ──────────── */
/*
 * The rail reads as one set of notes about the person, the way a record
 * page does: plain sections split by hairlines, not a stack of boxed cards
 * each with its own heading floating above it. The only boxes left are the
 * things you act on (a deal), so the eye goes to them.
 */
function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-caption text-[var(--text-tertiary)] flex-shrink-0">{label}</span>
      <span className="text-caption font-medium text-[var(--text-primary)] text-right min-w-0 truncate">{children}</span>
    </div>
  );
}

function RailSection({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-t border-[var(--border-subtle)] px-4 py-4">
      <div className="flex items-center justify-between gap-2 mb-2.5 min-h-5">
        <h3 className="text-caption font-bold text-[var(--text-tertiary)]">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Lead, Qualified, Proposal, Won: the road a deal travels. Lost is off it. */
const DEAL_PATH = DEAL_STAGES.filter((s) => s.id !== 'lost');

/*
 * A deal's stage as a progress track rather than five chips. The chips
 * wrapped in a 300px rail ("Lost" alone on a second line) and gave every
 * stage the same weight, when what matters is how far along it is. Each
 * segment is still a one-click move, and the pill names the stage and holds
 * the full list, Lost included.
 */
function DealStageTrack({ stage, onChange, children }: {
  stage: DealStage;
  onChange: (next: DealStage) => void;
  /** Sits opposite the stage pill: the deal's value. */
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menu = usePopover(open, () => setOpen(false));
  const at = DEAL_PATH.findIndex((s) => s.id === stage);
  const lost = stage === 'lost';
  const won = stage === 'won';
  const label = DEAL_STAGES.find((s) => s.id === stage)?.label || stage;

  return (
    <div>
      <div className="flex items-center gap-2">
        <div className="relative">
          <button
            type="button"
            {...menu.triggerProps}
            onClick={() => setOpen((o) => !o)}
            aria-label={`Stage: ${label}. Change stage`}
            className={cn(
              'inline-flex items-center gap-1 h-6 pl-2 pr-1.5 rounded-md text-micro font-semibold transition-colors',
              lost ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                : won ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)]',
            )}
          >
            {label}
            <ChevronDown className="h-3 w-3 opacity-70" />
          </button>
          {open && (
            <>
              <div className="fixed inset-0 z-40" aria-hidden onClick={() => setOpen(false)} />
              <div {...menu.panelProps} className="absolute left-0 top-full mt-1 z-50 w-40 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 shadow-lg">
                {DEAL_STAGES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => { setOpen(false); if (s.id !== stage) onChange(s.id); }}
                    className={cn(
                      'w-full flex items-center gap-2 h-8 px-2 rounded-lg text-body text-left transition-colors hover:bg-[var(--bg-hover)]',
                      s.id === 'lost' && 'mt-1 border-t border-[var(--border-subtle)] rounded-t-none',
                      s.id === stage ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)]',
                    )}
                  >
                    <span className="flex-1">{s.label}</span>
                    {s.id === stage && <Check className="h-3.5 w-3.5 text-[var(--indigo-text)]" />}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        <span className="ml-auto flex-shrink-0">{children}</span>
      </div>
      <div className="mt-2 flex gap-1" role="group" aria-label="Move this deal">
        {DEAL_PATH.map((s, i) => (
          <button
            key={s.id}
            type="button"
            onClick={() => s.id !== stage && onChange(s.id)}
            title={s.label}
            aria-label={`Move to ${s.label}`}
            aria-current={s.id === stage ? 'step' : undefined}
            className="group/seg flex-1 py-1.5"
          >
            <span className={cn(
              'block h-1.5 rounded-full transition-colors',
              lost ? 'bg-rose-500/20'
                : i <= at ? (won ? 'bg-emerald-500' : 'bg-[var(--indigo)]')
                : 'bg-[var(--border-default)] group-hover/seg:bg-[var(--text-tertiary)]',
            )} />
          </button>
        ))}
      </div>
    </div>
  );
}

/* ─── Deal panel ─────────────────────────────────────────────────────
   A conversation turns into a deal at a moment you can feel — they name a
   budget, they ask for pricing. That moment happens here, in the thread,
   so the deal gets made here too rather than in another tab five minutes
   later when the detail has gone. Existing deals for this lead show at
   the top; the form below opens beside the conversation, not over it. */
function ThreadDealPanel({ msg }: { msg: Message }) {
  const qc = useQueryClient();
  const { openPeek } = usePeek();

  const email = msg.direction === 'outbound'
    ? (msg.contact_email || msg.to_email)
    : (msg.contact_email || msg.from_email);
  const leadName = msg.contact_name || (email ? email.split('@')[0] : '');

  // The linked lead record is the only reliable source of the company —
  // the address domain is a guess, and a good one only sometimes.
  const { data: contact } = useQuery({
    queryKey: ['contacts', msg.contact_id],
    queryFn: () => contactsApi.get(msg.contact_id!),
    enabled: !!msg.contact_id,
  });

  const { data: deals = [], isLoading } = useQuery({
    queryKey: ['crm', 'deals', 'thread', msg.contact_id || null, email || null],
    queryFn: () => crmApi.listDeals({
      contact_id: msg.contact_id || undefined,
      contact_email: email || undefined,
    }),
    enabled: !!(msg.contact_id || email),
  });

  const companyName = contact?.company || companyFromEmail(email) || '';
  const companyId = (contact as any)?.company_id || null;

  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [value, setValue] = useState('');
  const [stage, setStage] = useState<DealStage>('lead');
  // A person with eight deals made the rail a page long. The open ones come
  // first and three are shown; the rest are one click away.
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { setShowAll(false); setOpen(false); }, [msg.id]);

  const startCreate = () => {
    // A deal named after the account and the thread beats "New deal" —
    // it's the name you'd have typed, already typed.
    const subject = baseSubject(msg.subject);
    const who = companyName || leadName || 'New';
    setTitle(subject ? `${who} — ${subject}` : `${who} — deal`);
    setValue('');
    setStage('lead');
    setOpen(true);
  };

  const create = useMutation({
    mutationFn: async () => {
      // Resolve the account first so the deal lands linked rather than
      // carrying a loose company name nothing can join on. createOrGet
      // returns the existing record when the name already matches one.
      let resolvedCompanyId: string | null = companyId;
      if (!resolvedCompanyId && companyName) {
        try {
          const company = await companiesApi.create({ name: companyName });
          resolvedCompanyId = company.id;
          // Attach the lead to the same account while we're here, so the
          // company page shows this person without a second trip.
          if (msg.contact_id && !companyId) {
            await companiesApi.linkContact(msg.contact_id, company.id).catch(() => {});
          }
        } catch {
          // Companies may not be migrated yet — a deal without the link is
          // still worth having, so this never blocks the create.
        }
      }

      return crmApi.createDeal({
        title: title.trim(),
        value: Number(String(value).replace(/[^0-9.-]/g, '')) || 0,
        stage,
        company: companyName || null,
        company_id: resolvedCompanyId,
        contact_id: msg.contact_id || null,
        contact_email: email || null,
        contact_name: leadName || null,
        // This deal came out of this thread, and the thread belongs to a
        // campaign — the strongest attribution there is. Without it the
        // server falls back to "their most recent reply", which is usually
        // the same campaign but is a weaker claim about a different event.
        source_campaign_id: msg.campaign_id || null,
      });
    },
    onSuccess: (deal) => {
      qc.invalidateQueries({ queryKey: ['crm'] });
      qc.invalidateQueries({ queryKey: ['companies'] });
      setOpen(false);
      toast.success(`${deal.title} added to the pipeline`);
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not create that deal'),
  });

  const setDealStage = useMutation({
    mutationFn: ({ id, next }: { id: string; next: DealStage }) => crmApi.updateDeal(id, { stage: next }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['crm'] }),
    onError: () => toast.error('Could not move that deal'),
  });

  const setDealValue = useMutation({
    mutationFn: ({ id, next }: { id: string; next: number }) => crmApi.updateDeal(id, { value: next }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['crm'] }),
    onError: () => toast.error('Could not update that value'),
  });

  if (!email && !msg.contact_id) return null;

  // Open deals before closed ones: the one you are working is the one you want.
  const closed = (s: string) => s === 'won' || s === 'lost';
  const ordered = [...deals].sort((a, b) => Number(closed(a.stage)) - Number(closed(b.stage)));
  const DEALS_SHOWN = 3;
  const shown = showAll ? ordered : ordered.slice(0, DEALS_SHOWN);
  const hidden = ordered.length - shown.length;

  return (
    <RailSection
      title={deals.length > 0 ? `Deals · ${deals.length}` : 'Deal'}
      action={!open && deals.length > 0 ? (
        <button
          onClick={startCreate}
          className="inline-flex items-center gap-1 h-6 px-1.5 -mr-1.5 rounded-md text-micro font-semibold text-[var(--indigo-text)] hover:bg-[var(--indigo-subtle)] transition-colors"
        >
          <Plus className="h-3 w-3" /> New deal
        </button>
      ) : undefined}
    >
      {/* Existing deals — stage and value are editable right here, since
          "they've agreed, move it to proposal" is the same moment. */}
      <div className="space-y-2">
        {shown.map((d) => (
          <div key={d.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--border-default)]">
            <button
              onClick={() => openPeek('deal', d.id)}
              className="group flex items-start gap-1.5 w-full text-left"
              title={d.title}
            >
              {/* Two lines, then an ellipsis: a deal named after an address
                  was cut to "chris@notify.crustdata.tech..." on one. */}
              <span className="min-w-0 flex-1 text-body font-semibold text-[var(--text-primary)] leading-snug line-clamp-2 break-words group-hover:text-[var(--indigo-text)] transition-colors">
                {d.title}
              </span>
              <ArrowUpRight className="h-3.5 w-3.5 flex-shrink-0 text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100 transition-opacity mt-0.5" />
            </button>

            <div className="mt-2.5">
              <DealStageTrack stage={d.stage} onChange={(next) => setDealStage.mutate({ id: d.id, next })}>
                <InlineEdit
                  value={d.value ?? ''}
                  type="number"
                  placeholder="Add value"
                  ariaLabel="deal value"
                  // Never cut: a value read "$12,..." when the rail squeezed it.
                  className="!max-w-none"
                  textClassName="text-body font-semibold tabular text-[var(--text-primary)] !overflow-visible whitespace-nowrap"
                  inputClassName="text-body font-semibold tabular text-right w-28"
                  format={(v) => formatMoney(Number(v), d.currency)}
                  onSave={(next) => {
                    const n = Number(next.replace(/[^0-9.-]/g, ''));
                    if (!Number.isFinite(n)) return Promise.reject(new Error('nan'));
                    return setDealValue.mutateAsync({ id: d.id, next: n });
                  }}
                />
              </DealStageTrack>
            </div>
          </div>
        ))}
      </div>

      {(hidden > 0 || showAll) && ordered.length > DEALS_SHOWN && (
        <button
          onClick={() => setShowAll((v) => !v)}
          className="mt-2 w-full h-7 rounded-lg text-caption font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
        >
          {showAll ? 'Show fewer' : `Show ${hidden} more`}
        </button>
      )}

      {isLoading && deals.length === 0 && <Skeleton className="h-16 w-full rounded-xl" />}

      {open ? (
        <form
          onSubmit={(e) => { e.preventDefault(); if (title.trim()) create.mutate(); }}
          className={cn('rounded-xl border border-[color:color-mix(in_srgb,var(--indigo)_40%,transparent)] bg-[var(--bg-surface)] p-3 space-y-2.5 shadow-[var(--shadow-sm)]', deals.length > 0 && 'mt-2')}
        >
          <div>
            <label htmlFor="inbox-deal-name" className="block text-micro font-medium text-[var(--text-tertiary)] mb-1">Deal name</label>
            <input id="inbox-deal-name"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
              placeholder="Acme — annual plan"
              className="w-full h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-body text-[var(--text-primary)] outline-none focus:border-[var(--indigo)]"
            />
          </div>

          <div>
            <label htmlFor="inbox-value" className="block text-micro font-medium text-[var(--text-tertiary)] mb-1">Value</label>
            <input id="inbox-value"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              inputMode="decimal"
              placeholder="0"
              className="w-full h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-body tabular text-[var(--text-primary)] outline-none focus:border-[var(--indigo)]"
            />
          </div>

          <div>
            <span id="inbox-deal-stage-label" className="block text-micro font-medium text-[var(--text-tertiary)] mb-1">Stage</span>
            <div className="flex flex-wrap gap-1" role="group" aria-labelledby="inbox-deal-stage-label">
              {DEAL_PATH.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStage(s.id)}
                  aria-pressed={s.id === stage}
                  className={cn(
                    'h-6 px-2 rounded-md text-micro font-semibold transition-colors',
                    s.id === stage
                      ? 'bg-[var(--indigo)] text-[var(--on-indigo)]'
                      : 'border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* Say what gets attached, before it happens rather than after. */}
          <div className="rounded-lg bg-[color:color-mix(in_srgb,var(--bg-elevated)_60%,transparent)] px-2 py-1.5 space-y-0.5">
            <p className="text-micro text-[var(--text-tertiary)]">Links automatically</p>
            {leadName && (
              <p className="text-micro text-[var(--text-secondary)] truncate">
                <UsersIcon className="inline h-3 w-3 mr-1 -mt-px text-[var(--text-tertiary)]" />
                {leadName}{email ? ` · ${email}` : ''}
              </p>
            )}
            {companyName && (
              <p className="text-micro text-[var(--text-secondary)] truncate">
                <Building2 className="inline h-3 w-3 mr-1 -mt-px text-[var(--text-tertiary)]" />
                {companyName}{companyId ? '' : ' (created if new)'}
              </p>
            )}
          </div>

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="h-8 flex-1 rounded-lg border border-[var(--border-default)] text-caption font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!title.trim() || create.isPending}
              className="h-8 flex-1 rounded-md bg-[var(--indigo)] text-caption font-medium text-[var(--on-indigo)] hover:bg-[var(--indigo-hover)] disabled:opacity-50 transition-colors"
            >
              {create.isPending ? 'Creating…' : 'Create deal'}
            </button>
          </div>
        </form>
      ) : deals.length === 0 && !isLoading ? (
        <button
          onClick={startCreate}
          className="group w-full flex items-center gap-2.5 rounded-xl border border-dashed border-[var(--border-default)] px-3 py-2.5 text-left hover:border-[color:color-mix(in_srgb,var(--indigo)_50%,transparent)] hover:bg-[var(--indigo-subtle)] transition-colors"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--bg-elevated)] group-hover:bg-[var(--bg-surface)] transition-colors">
            <Plus className="h-3.5 w-3.5 text-[var(--text-tertiary)] group-hover:text-[var(--indigo-text)]" />
          </span>
          <span className="min-w-0">
            <span className="block text-body font-semibold text-[var(--text-primary)]">Create a deal</span>
            <span className="block text-micro text-[var(--text-tertiary)]">Linked to this person and thread</span>
          </span>
        </button>
      ) : null}
    </RailSection>
  );
}

function ContactContextPanel({ msg, stats, onCopyEmail, width }: {
  msg: Message;
  stats: { total: number; inbound: number; outbound: number; first: string | null; last: string | null; avgReply: number | null };
  onCopyEmail: () => void;
  /** Dragged by the person; the rail keeps it between visits. */
  width: number;
}) {
  const email = msg.direction === 'outbound' ? (msg.contact_email || msg.to_email) : (msg.contact_email || msg.from_email);
  const name = msg.contact_name || sharedSenderLabel(email, msg.direction === 'outbound' ? null : msg.sender_name) || 'Contact';
  // Mail from a company is signed with its name ("GO Markets"); the domain
  // is the fallback. Never the sending subdomain.
  const company = (isMail(msg) && msg.sender_name && !msg.sender_name.includes('@') ? msg.sender_name : null) || companyFromEmail(email);
  // The person's record: the one the message names, or the one their
  // address belongs to when inbox sync did not match it.
  const person = useThreadContactId(msg.contact_id, email);
  const contactHref = person.id ? `/contacts/${person.id}` : null;
  const firstName = (name || '').split(/\s+/)[0] || 'them';
  const sendingInbox = msg.smtp_label || msg.smtp_email;

  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => { onCopyEmail(); setCopied(true); };

  return (
    <aside aria-label="Conversation details" style={{ width }} className="hidden xl:flex flex-shrink-0 bg-[var(--bg-surface)] flex-col overflow-y-auto">
      {/* ── Who this is — the person, then the shape of the conversation ── */}
      <div className="px-4 pt-5 pb-4">
        <div className="flex items-start gap-3">
          <Avatar name={name} email={email} size="lg" />
          <div className="min-w-0 flex-1 pt-0.5">
            {contactHref ? (
              <Link
                to={contactHref}
                title={`Open ${name}'s page`}
                className="group flex items-center gap-1 text-strong font-semibold text-[var(--text-primary)] hover:text-[var(--indigo-text)] hover:underline underline-offset-2 transition-colors leading-tight"
              >
                <span className="truncate">{name}</span>
                <ArrowUpRight className="h-3 w-3 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
              </Link>
            ) : (
              <p className="text-strong font-semibold text-[var(--text-primary)] leading-tight truncate">{name}</p>
            )}
            {email && (
              <button
                type="button"
                onClick={copy}
                title="Copy email"
                className="group mt-1 flex max-w-full items-center gap-1 text-caption text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors"
              >
                <span className="truncate">{email}</span>
                {copied
                  ? <Check className="h-3 w-3 flex-shrink-0 text-emerald-600 dark:text-emerald-400" />
                  : <Copy className="h-3 w-3 flex-shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />}
              </button>
            )}
            {company && (
              <span className="mt-2 inline-flex max-w-full items-center gap-1.5 text-caption font-medium px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                <Building2 className="h-3 w-3 flex-shrink-0 text-[var(--text-tertiary)]" />
                <span className="truncate">{company}</span>
              </span>
            )}
          </div>
        </div>

        <div className={cn('mt-4 grid gap-1.5', contactHref ? 'grid-cols-2' : 'grid-cols-1')}>
          <button
            onClick={copy}
            className="flex items-center justify-center gap-1.5 h-8 rounded-lg border border-[var(--border-default)] text-caption font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy email'}
          </button>
          {contactHref && (
            <Link
              to={contactHref}
              className="flex items-center justify-center gap-1.5 h-8 rounded-lg border border-[var(--border-default)] text-caption font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              Open page <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>

        {/* The conversation in three numbers, as one ledger rather than
            three cards (one of them twice the width of the others). */}
        <div className="fact-strip grid-cols-3 mt-4">
          {[
            { label: 'Received', value: String(stats.inbound), icon: <ArrowDownLeft className="h-3 w-3 text-emerald-500" /> },
            { label: 'Sent', value: String(stats.outbound), icon: <ArrowUpRight className="h-3 w-3 text-[var(--indigo-text)]" /> },
            { label: 'Reply gap', value: stats.avgReply != null ? humanizeMs(stats.avgReply) : '—', icon: <Clock className="h-3 w-3" /> },
          ].map((f) => (
            <div key={f.label} className="px-2.5 py-2 min-w-0">
              <p className="flex items-center gap-1 text-micro font-medium text-[var(--text-tertiary)] truncate">{f.icon}{f.label}</p>
              <p className="mt-1 text-strong font-semibold tabular text-[var(--text-primary)] leading-none">{f.value}</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── Who they are to you: lead or contact, or nobody yet ── */}
      {email && (
        <RailSection title={person.id ? 'Lead or contact' : 'Save this person'}>
          {person.id ? <PersonStage contactId={person.id} /> : person.resolving
            ? <Skeleton className="h-9 w-full rounded-lg" />
            : <SavePerson email={email} name={name} company={company} />}
        </RailSection>
      )}

      {/* ── Decide — a reply is triaged into a lead first, and only a pursued
          lead becomes a deal. Inbound only: there is nothing to decide about
          something you sent, or about a newsletter. ── */}
      {msg.direction !== 'outbound' && !isMail(msg) && (
        <RailSection title="What is this reply?">
          <ReplyTriage
            messageId={msg.id}
            contactId={msg.contact_id}
            // What the server already says this reply is. Without it a reload
            // put an answered thread back at the start, offering to decide it
            // a second time.
            decision={msg.triage_decision}
            leadId={msg.triage_ref}
          />
        </RailSection>
      )}

      {/* ── Campaigns — and a stop that applies to this person alone ── */}
      {person.id && (
        <RailSection title="Campaigns">
          <PersonCampaigns contactId={person.id} firstName={firstName} />
        </RailSection>
      )}

      {/* ── Deal — made here, where the conversation earns it ── */}
      <ThreadDealPanel msg={msg} />

      {/* ── Lists — move between them without opening their page ── */}
      {person.id && (
        <RailSection title="Lists">
          <PersonLists contactId={person.id} />
        </RailSection>
      )}

      {/* ── The thread itself: where it came from and how long it has run ── */}
      <RailSection title="Conversation">
        <div className="-my-1">
          <DetailRow label="Campaign">
            {msg.campaign_name ? (
              msg.campaign_id ? (
                <Link to={`/campaigns/${msg.campaign_id}`} className="inline-flex items-center gap-1 max-w-full hover:text-[var(--indigo-text)] transition-colors" title={msg.campaign_name}>
                  <Megaphone className="h-3 w-3 flex-shrink-0 text-[var(--text-tertiary)]" />
                  <span className="truncate">{msg.campaign_name}</span>
                </Link>
              ) : msg.campaign_name
            ) : <span className="font-normal text-[var(--text-tertiary)]">Direct, not a campaign</span>}
          </DetailRow>
          {sendingInbox && <DetailRow label="Sending from"><span title={msg.smtp_email || undefined}>{sendingInbox}</span></DetailRow>}
          {stats.first && <DetailRow label="First contact">{formatDate(new Date(stats.first))}</DetailRow>}
          {stats.last && <DetailRow label="Last activity">{timeAgo(stats.last)} ago</DetailRow>}
          <DetailRow label="Messages"><span className="tabular">{stats.total}</span></DetailRow>
        </div>
      </RailSection>
    </aside>
  );
}

/* ─── Scheduled Emails Panel ─────────────────────── */
function ScheduledEmailsPanel({ onCancel, onReschedule }: {
  onCancel: (id: string) => void;
  onReschedule: (id: string, scheduledAt: string) => void;
}) {
  const { data: scheduled, isLoading, isError: scheduledFailed, error: scheduledError, refetch: refetchScheduled } = useQuery({
    queryKey: ['inbox', 'scheduled'],
    queryFn: inboxApi.listScheduled,
    refetchInterval: 30000,
  });
  const [reschedulingId, setReschedulingId] = useState<string | null>(null);

  if (isLoading) {
    return <SkeletonList rows={4} className="m-4" />;
  }

  // A failed load must not read as "nothing will send": say so, with a retry.
  if (scheduledFailed && !scheduled) {
    return <InlineError error={scheduledError} onRetry={() => refetchScheduled()} className="m-6" />;
  }

  const emails = scheduled || [];

  if (emails.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-[var(--bg-elevated)] flex items-center justify-center mb-4 border border-[var(--border-subtle)]">
            <Clock className="h-7 w-7 text-[var(--text-tertiary)]" />
          </div>
          <h3 className="text-heading font-semibold text-[var(--text-primary)] mb-1.5">No scheduled emails</h3>
          <p className="text-strong text-[var(--text-secondary)] max-w-xs">Schedule emails from compose or reply to see them here.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-3xl mx-auto px-6 py-6 space-y-3">
        <div className="flex items-center gap-2 mb-4">
          <Clock className="h-5 w-5 text-[var(--indigo-text)]" />
          <h2 className="text-title font-semibold text-[var(--text-primary)]">Scheduled emails</h2>
          <span className="text-body font-medium px-2 py-0.5 rounded-full bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)] text-[var(--indigo-text)]">{emails.length}</span>
        </div>
        {emails.map((email: any) => {
          const scheduledDate = new Date(email.scheduled_at);
          // A send the server tried and could not make. It used to vanish
          // into Sent looking delivered; it stays here now, saying so, with
          // Reschedule as the retry once the mailbox is fixed.
          const failed = !!email.failed;
          const isPast = !failed && scheduledDate < new Date();
          return (
            <div
              key={email.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              style={{ boxShadow: 'var(--shadow-card)' }}
            >
              <div className="flex items-start gap-3 p-4">
                <div className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 border ${
                  failed ? 'bg-red-500/10 border-red-500/20' : 'bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)] border-[color:color-mix(in_srgb,var(--indigo)_20%,transparent)]'
                }`}>
                  {failed
                    ? <AlertTriangle className="h-4 w-4 text-red-500" />
                    : <Clock className="h-4 w-4 text-[var(--indigo-text)]" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-strong font-semibold text-[var(--text-primary)]">To: {email.to_email}</span>
                    <span className={`text-micro font-medium px-1.5 py-0.5 rounded-full ${
                      failed ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                        : isPast ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400' : 'bg-[color:color-mix(in_srgb,var(--indigo)_10%,transparent)] text-[var(--indigo-text)]'
                    }`}>
                      {failed ? 'Did not send' : isPast ? 'Sending soon...' : 'Scheduled'}
                    </span>
                  </div>
                  <p className="text-strong text-[var(--text-secondary)] mt-0.5 truncate">{email.subject || '(no subject)'}</p>
                  <div className="flex items-center gap-3 mt-2">
                    <div className="flex items-center gap-1.5 text-body text-[var(--text-tertiary)]">
                      <Calendar className="h-3 w-3" />
                      {formatWeekdayDate(scheduledDate)}
                    </div>
                    <div className="flex items-center gap-1.5 text-body text-[var(--text-tertiary)]">
                      <Clock className="h-3 w-3" />
                      {formatTime(scheduledDate)}
                    </div>
                    {email.smtp_email && (
                      <span className="text-micro font-medium px-1.5 py-0.5 rounded-md bg-blue-500/8 text-blue-600 dark:text-blue-300">
                        via {email.smtp_label || email.smtp_email.split('@')[0]}
                      </span>
                    )}
                  </div>
                  {email.body_text && (
                    <p className="text-body text-[var(--text-tertiary)] mt-2 line-clamp-2">{stripHtml(email.body_text || email.body_html || '').slice(0, 200)}</p>
                  )}
                </div>
                <div className="relative flex items-center gap-1 flex-shrink-0">
                  <button
                    onClick={() => setReschedulingId(reschedulingId === email.id ? null : email.id)}
                    aria-haspopup="true"
                    aria-expanded={reschedulingId === email.id}
                    aria-controls={reschedulingId === email.id ? `reschedule-${email.id}` : undefined}
                    disabled={isPast}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-body font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    title={failed
                      ? 'Check the sending mailbox, then pick a time to try again'
                      : isPast ? 'Too close to send time to reschedule' : 'Pick a new send time'}
                  >
                    <Calendar className="h-3.5 w-3.5" />
                    {failed ? 'Try again' : 'Reschedule'}
                  </button>
                  <button
                    onClick={() => onCancel(email.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-body font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors"
                    title={failed ? 'Discard this email' : 'Cancel scheduled email'}
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    {failed ? 'Discard' : 'Cancel'}
                  </button>
                  {reschedulingId === email.id && (
                    <ScheduleSendPicker
                      id={`reschedule-${email.id}`}
                      onSchedule={(scheduledAt) => { onReschedule(email.id, scheduledAt); setReschedulingId(null); }}
                      onClose={() => setReschedulingId(null)}
                    />
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ─── Conversation grouping (shared by list + sidebar counts) ───
   Emails are matched case-insensitively everywhere a message needs to be
   tied to its thread (grouping, mark-as-read, archive/unarchive) — raw
   header casing varies across providers, and comparing raw case in one
   place while lowercasing in another silently splits a single conversation
   into two or breaks optimistic UI updates for it. */
function threadEmailOf(msg: Message): string {
  const raw = msg.direction === 'outbound'
    ? (msg.contact_email || msg.to_email)
    : (msg.contact_email || msg.from_email);
  return (raw || '').toLowerCase();
}

function groupConversations(messages: Message[]): ConversationThread[] {
  if (messages.length === 0) return [];
  const threadMap = new Map<string, Message[]>();

  for (const msg of messages) {
    if (msg.sara_status === 'scheduled') continue;
    const contactEmail = threadEmailOf(msg);
    if (!contactEmail) {
      threadMap.set(msg.id, [msg]);
      continue;
    }
    const existing = threadMap.get(contactEmail);
    if (existing) existing.push(msg);
    else threadMap.set(contactEmail, [msg]);
  }

  return Array.from(threadMap.entries()).map(([key, msgs]) => {
    msgs.sort((a, b) => new Date(b.received_at).getTime() - new Date(a.received_at).getTime());
    const latest = msgs[0];
    return {
      ...conversationFlags(msgs),
      contactEmail: key,
      contactName: latest.contact_name,
      latestMessage: latest,
      messageCount: msgs.length,
      hasUnread: msgs.some(m => !m.is_read),
      isStarred: msgs.some(m => m.is_starred),
    };
  }).sort((a, b) => sortTime(b) - sortTime(a));
}

/*
 * What a conversation says about itself beyond its newest message.
 *
 * "No reply yet" sits on the message we sent, which is not always the
 * newest one (an out-of-office may have arrived after it), so it is read
 * across the conversation.
 */
function conversationFlags(msgs: Message[]): Pick<ConversationThread, 'noReplyYet' | 'resurfaced' | 'resurfacedAt' | 'assignedTo'> {
  const back = msgs.find((m) => m.resurfaced_at);
  return {
    noReplyYet: msgs.some((m) => !!m.nudge_fired_at),
    resurfaced: back?.resurfaced_reason ?? null,
    resurfacedAt: back?.resurfaced_at ?? null,
    assignedTo: msgs.find((m) => m.assigned_to)?.assigned_to ?? null,
  };
}

/*
 * Where a conversation sorts: its newest message, or the moment it came
 * back if a snooze or a nudge brought it back - the server sorts those
 * first, and re-sorting here by received date alone would undo that.
 */
function sortTime(c: ConversationThread): number {
  const back = c.resurfacedAt ? new Date(c.resurfacedAt).getTime() : 0;
  return Math.max(new Date(c.latestMessage.received_at).getTime(), back);
}

/**
 * The queue, one row per reply — not per conversation.
 *
 * Everywhere else, grouping by contact is right: you want the thread, and the
 * older messages in it are context. A triage queue is the exception. If a
 * prospect sends three replies overnight they are three decisions, and
 * collapsing them into one row means the badge says 3, the list shows 1, and
 * clearing what you can see leaves two behind with no way to find them. A
 * count that does not match what is in front of you is a count people stop
 * believing, and then stop looking at.
 */
function asIndividualRows(messages: Message[]): ConversationThread[] {
  return messages
    .filter((m) => m.sara_status !== 'scheduled')
    .map((m) => ({
      ...conversationFlags([m]),
      contactEmail: threadEmailOf(m) || m.id,
      contactName: m.contact_name,
      latestMessage: m,
      messageCount: 1,
      hasUnread: !m.is_read,
      isStarred: !!m.is_starred,
    }))
    .sort((a, b) => new Date(b.latestMessage.received_at).getTime() - new Date(a.latestMessage.received_at).getTime());
}

/*
 * What a row says about where the conversation stands: back from a snooze,
 * still unanswered after a reminder, snoozed until when, and whose it is.
 * Small, because the row is mostly for what they said.
 */
function ConversationMarkers({ conv, folder, assignee }: {
  conv: ConversationThread;
  folder: Folder;
  assignee?: InboxTeammate;
}) {
  const until = conv.latestMessage.snoozed_until;
  return (
    <>
      {conv.noReplyYet && (
        <span
          className="inline-flex items-center gap-1 text-micro font-semibold px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-700 dark:text-amber-400 flex-shrink-0"
          title="You asked to be reminded if they did not reply, and they have not. Cleared as soon as they do."
        >
          <BellRing className="h-2.5 w-2.5" aria-hidden="true" />No reply yet
        </span>
      )}
      {conv.resurfaced === 'snooze' && !conv.noReplyYet && (
        <span className="inline-flex items-center gap-1 text-micro font-semibold px-1.5 py-0.5 rounded bg-[var(--indigo-subtle)] text-[var(--indigo-text)] flex-shrink-0" title="Back from a snooze">
          <AlarmClock className="h-2.5 w-2.5" aria-hidden="true" />Back
        </span>
      )}
      {folder === 'snoozed' && until && (
        <span className="inline-flex items-center gap-1 text-micro font-medium px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-tertiary)] flex-shrink-0 tabular" title="Comes back to your inbox then">
          <AlarmClock className="h-2.5 w-2.5" aria-hidden="true" />{formatDayMonthTime(new Date(until))}
        </span>
      )}
      {assignee && <AssigneeBadge email={assignee.email} me={assignee.is_me} />}
    </>
  );
}

/* ─── Sidebar navigation config ───────────────────── */
type NavItem = { id: string; label: string; icon?: React.ElementType; folder?: Folder; tag?: string; quick?: string; dot?: string; countKey?: string };

const FOLDER_NAV: NavItem[] = [
  { id: 'inbox', label: 'Inbox', icon: Inbox, folder: 'inbox', countKey: 'unread' },
  { id: 'starred', label: 'Starred', icon: Star, folder: 'starred' },
  { id: 'sent', label: 'Sent', icon: SendHorizontal, folder: 'sent' },
  { id: 'scheduled', label: 'Scheduled', icon: Clock, folder: 'scheduled' },
  { id: 'archived', label: 'Archived', icon: Archive, folder: 'archived' },
];

const SMART_NAV: NavItem[] = [
  { id: 'hot', label: 'Hot leads', icon: Sparkles, quick: 'hot', countKey: 'hot' },
  { id: 'needs_reply', label: 'Needs reply', icon: Reply, quick: 'needs_reply', countKey: 'needs_reply' },
  { id: 'meeting', label: 'Meetings booked', icon: Calendar, tag: 'meeting', countKey: 'meeting' },
];

const TAG_NAV: NavItem[] = [
  { id: 'interested', label: 'Interested', tag: 'interested', dot: INTENT_HEX.interested },
  { id: 'objection', label: 'Objection', tag: 'objection', dot: INTENT_HEX.objection },
  { id: 'out_of_office', label: 'Out of office', tag: 'out_of_office', dot: INTENT_HEX.out_of_office },
  { id: 'not_now', label: 'Not interested', tag: 'not_now', dot: INTENT_HEX.not_now },
  { id: 'unsubscribe', label: 'Unsubscribe', tag: 'unsubscribe', dot: INTENT_HEX.unsubscribe },
  { id: 'bounce', label: 'Bounce', tag: 'bounce', dot: INTENT_HEX.bounce },
];

/* ─── Sidebar row ─────────────────────────────────── */
function NavRow({ item, active, collapsed, count, onClick }: {
  item: NavItem; active: boolean; collapsed: boolean; count?: number; onClick: () => void;
}) {
  const Icon = item.icon;
  return (
    <button
      onClick={onClick}
      title={collapsed ? item.label : undefined}
      className={cn(
        'group relative flex items-center w-full rounded-lg border transition-colors',
        collapsed ? 'h-8 justify-center' : 'h-[29px] gap-2.5 px-2',
        active
          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-subtle)] shadow-[0_1px_2px_rgba(27,27,31,0.05)]'
          : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
      )}
    >
      {item.dot
        ? <span className="h-2 w-2 rounded-full flex-shrink-0" style={{ background: item.dot }} />
        : Icon && <Icon className={cn('h-[14px] w-[14px] flex-shrink-0', active ? 'text-[var(--indigo-text)]' : 'text-[var(--text-tertiary)]')} strokeWidth={1.8} />}
      {!collapsed && (
        <>
          <span className="flex-1 text-left text-body font-medium truncate">{item.label}</span>
          {count != null && count > 0 && (
            <span className={cn('text-micro font-semibold tabular', active ? 'text-[var(--indigo-text)]' : 'text-[var(--text-tertiary)]')}>
              {count > 999 ? '999+' : count}
            </span>
          )}
        </>
      )}
      {collapsed && count != null && count > 0 && (
        <span className="absolute top-1 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--pen)]" />
      )}
    </button>
  );
}

/* ─── Relay co-pilot card (surfaces AI triage inline) ── */
function SaraCopilot({ msg, onUseDraft }: { msg: Message; onUseDraft: () => void }) {
  const intent = msg.sara_intent;
  const conf = msg.sara_confidence != null
    ? Math.round(msg.sara_confidence <= 1 ? msg.sara_confidence * 100 : msg.sara_confidence)
    : null;
  const hasDraft = !!msg.sara_draft_reply;
  if (isMail(msg)) return null;
  if (!intent && !hasDraft && !msg.sara_action) return null;

  const said = msg.relay_summary
    || msg.relay_next_step
    || (msg.sara_action && RELAY_ACTION_TEXT[msg.sara_action])
    || (hasDraft ? 'Relay drafted a reply for this conversation.' : 'Relay reviewed this reply and tagged its intent.');

  /*
   * One bar, not a card: what Relay read and the one thing to do about it.
   * As a tall tinted card above the thread it outweighed the email it was
   * about; the email is the thing being read.
   */
  return (
    <div className="relay-card mb-4 flex flex-wrap sm:flex-nowrap items-center gap-3 rounded-lg pl-3 pr-2 py-2.5">
      <span className="relay-mark h-7 w-7 flex-shrink-0 rounded-md flex items-center justify-center self-start mt-0.5" aria-hidden>
        <Sparkles className="h-3.5 w-3.5" />
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-caption font-semibold text-[var(--indigo-text)]">Relay</span>
          {/* The intent itself is the tag at the top of the conversation. */}
          {conf != null && (
            <span className="text-micro font-medium tabular text-[var(--text-tertiary)]" title={msg.relay_engine === 'ai' ? 'Read by AI' : undefined}>{conf}% sure</span>
          )}
        </div>
        <p className="mt-0.5 text-body text-[var(--text-primary)] leading-snug">{said}</p>
        {msg.relay_summary && msg.relay_next_step && (
          <p className="mt-0.5 flex items-center gap-1.5 text-caption text-[var(--text-secondary)]">
            <ArrowRight className="h-3 w-3 text-[var(--indigo-text)] flex-shrink-0" />
            {msg.relay_next_step}
          </p>
        )}
      </div>
      {hasDraft && (
        <button
          onClick={onUseDraft}
          title="Loads into the composer - you review it before it sends"
          className="btn-secondary whitespace-nowrap flex-shrink-0"
        >
          Use draft
        </button>
      )}
    </div>
  );
}

/* ─── Main InboxPage ──────────────────────────────── */
export function InboxPage() {
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [folder, setFolder] = useState<Folder>('inbox');
  const [tagFilter, setTagFilter] = useState('all');
  /** Within Other mail: all of it, or one kind. */
  const [moreOpen, setMoreOpen] = useState(false);
  const [mailKindFilter, setMailKindFilter] = useState<'all' | Exclude<MailKind, 'person'>>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [showContext, setShowContext] = useState(true);
  /* The list and the rail are yours to size: drag the line between panels.
     The list can be folded away entirely to read with the room it frees. */
  const listPanel = usePanelWidth('sincerely:inbox:list-width', 400, 300, 640);
  const railPanel = usePanelWidth('sincerely:inbox:rail-width', 312, 260, 480);
  const [listCollapsed, setListCollapsed] = usePersistentFlag('sincerely:inbox:list-collapsed');
  /* Room for the list beside the thread, and for the contact rail beside both. */
  const wide = useMediaQuery('(min-width: 1200px)');
  const roomy = useMediaQuery('(min-width: 1600px)');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  // How many messages to fetch for the current folder/filter/search — grows via
  // "Load more" so a mailbox with >50 threads in a view stays reachable instead
  // of the older conversations being silently and permanently hidden.
  const [messageLimit, setMessageLimit] = useState(50);
  useEffect(() => {
    setMessageLimit(50);
  }, [folder, tagFilter, search, mailKindFilter]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Moving with J/K keeps the open conversation in view in the list beside it.
  useEffect(() => {
    if (!wide || !selectedId) return;
    document.querySelector(`[data-inbox-row="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [wide, selectedId]);

  /*
   * Opened from somewhere else, by id.
   *
   * The reply queue is a worklist and this is the mail client, so every
   * row there has to land on the actual conversation here - a queue whose
   * items open nothing is a list of things to feel bad about.
   *
   * The param is consumed once and cleared, so going back to the inbox
   * later does not silently reopen the message somebody looked at on
   * Tuesday.
   */
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const wanted = searchParams.get('message');
    if (!wanted) return;
    setSelectedId(wanted);
    const next = new URLSearchParams(searchParams);
    next.delete('message');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const [showCompose, setShowCompose] = useState(false);
  const [replyMode, setReplyMode] = useState<'reply' | 'forward' | null>(null);
  const [forwardTo, setForwardTo] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [replySenderId, setReplySenderId] = useState('');
  const [showReplySchedule, setShowReplySchedule] = useState(false);
  const replyScheduleId = useId();
  const [showTagDropdown, setShowTagDropdown] = useState(false);
  const tagMenu = usePopover(showTagDropdown, () => setShowTagDropdown(false));
  const moreMenu = usePopover(moreOpen, () => setMoreOpen(false));
  const replyComposerRef = useRef<HTMLDivElement>(null);
  // Where the composer's formatting buttons go: its own action bar.
  const [replyFormatSlot, setReplyFormatSlot] = useState<HTMLDivElement | null>(null);
  // Whether the formatting buttons fit in the action bar beside Send. The
  // composer's width follows the panels around it, not the window, so it is
  // measured; narrower, they take a row of their own above the bar.
  const [composerRoomy, setComposerRoomy] = useState(true);
  // The composer opened out to a large writing window over the page, for a
  // long reply. It closes back to its place with the same button or Esc.
  const [composerExpanded, setComposerExpanded] = useState(false);
  useEffect(() => { if (!replyMode) setComposerExpanded(false); }, [replyMode]);
  useEffect(() => {
    const el = replyComposerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => setComposerRoomy(entry.contentRect.width >= 660));
    ro.observe(el);
    return () => ro.disconnect();
  }, [replyMode, composerExpanded]);
  const replyEditor = useRichTextEditorRef();
  // Files and a reminder on the reply being written; both reset with it.
  const replyFiles = useOutgoingAttachments();
  /*
   * What has been written, kept per message and per kind. A draft belongs to
   * the message it answers: it is there again when the composer reopens on
   * that message, and it can never turn up under another person's name or in
   * a forward to a third party. Kept for this tab, so leaving the inbox or
   * reloading does not lose it (lib/replyDrafts).
   */
  const { user } = useAuth();
  const userId = user?.id ?? '';
  const drafts = useMemo(() => replyDrafts(userId), [userId]);
  const composerKey = replyMode && selectedId ? `${replyMode}:${selectedId}` : null;
  /** Close the composer a send came from, not one opened since on another message. */
  const composerNow = useRef(composerKey);
  composerNow.current = composerKey;
  const closeComposer = (key: string) => {
    drafts.delete(key);
    if (composerNow.current !== key) return;
    setReplyMode(null);
    setForwardTo('');
    setReplySenderId('');
  };
  // Read once per composer: the editor takes over from there.
  const composerStart = useMemo(() => (composerKey ? drafts.get(composerKey)?.html ?? '' : ''), [composerKey, drafts]);
  const handleComposerChange = (html: string, text: string) => {
    replyEditor.handleChange(html, text);
    if (!composerKey) return;
    if (text.trim()) drafts.set(composerKey, { html, text });
    else drafts.delete(composerKey);
  };
  const [replyNudge, setReplyNudge] = useState<number | null>(null);
  // The "Write with Relay" prompt line, open or not. Closed with the composer.
  const [aiOpen, setAiOpen] = useState(false);
  useEffect(() => { if (!replyMode) setAiOpen(false); }, [replyMode]);
  const [readingFiles, setReadingFiles] = useState(false);
  /** Writing to a teammate's contact from your own mailbox. */
  const [composePrefill, setComposePrefill] = useState<{ to: string; subject: string } | null>(null);

  /* ── SMTP accounts for sender selection ── */
  const { data: smtpAccountsRaw } = useQuery({
    queryKey: ['smtp-accounts'],
    queryFn: smtpApi.list,
  });
  const smtpAccounts: SmtpAccount[] = (smtpAccountsRaw || []).filter((a: any) => a.is_active);

  // Signature state for the reply/forward composer — follows the chosen sender.
  // Also keyed on selectedId so switching to a different conversation always
  // re-derives the default instead of carrying over a manual toggle (see
  // useSignatureState above).
  const replySig = useSignatureState(smtpAccounts, replySenderId, 'reply', selectedId);

  // smtpAccounts is fetched async and can still be empty when a reply/forward is first
  // opened (message has no smtp_account_id yet); resync once accounts arrive so the
  // selected sender always matches what's actually shown in <SenderSelect> — same fix
  // as ComposeModal's applyPreset/mount resync.
  useEffect(() => {
    if (!replySenderId && smtpAccounts[0]) {
      setReplySenderId(smtpAccounts[0].id);
    }
  }, [smtpAccounts, replySenderId]);

  /* ── Email templates for insertion ── */
  const { data: emailTemplates } = useQuery({
    queryKey: ['templates', 'emails'],
    queryFn: () => templateApi.listEmails(),
  });
  const templates = (emailTemplates || []).map((t: any) => ({
    id: t.id,
    name: t.name,
    subject: t.subject,
    body_html: t.body_html,
  }));

  /* ── Queries ── */
  const { data: messagesData, isLoading, isFetching, isError: messagesFailed, error: messagesError, refetch: refetchMessages, isPlaceholderData: stale } = useQuery({
    queryKey: ['inbox', folder, tagFilter, search, messageLimit, mailKindFilter],
    queryFn: () => inboxApi.listUpTo(messageLimit, {
      folder: folder === 'scheduled' ? 'inbox' : folder,
      mail_kind: folder === 'other' && mailKindFilter !== 'all' ? mailKindFilter : undefined,
      sara_intent: tagFilter !== 'all' && folder !== 'other' ? tagFilter : undefined,
      search: search || undefined,
    }),
    enabled: folder !== 'scheduled',
    ...keepPrevious,
  });

  const messages: Message[] = Array.isArray(messagesData?.data) ? messagesData.data : [];
  const hasMoreMessages = typeof messagesData?.total === 'number' && messages.length < messagesData.total;

  /* ── Sidebar badge counts — computed server-side over the whole mailbox
        (exact head-counts, uncapped) so smart-view / tag badges stay accurate
        at any scale. Invalidated by the shared ['inbox'] key on every mutation. ── */
  const { data: countsData } = useQuery({
    queryKey: ['inbox', 'counts'],
    queryFn: inboxApi.counts,
    refetchInterval: 60000,
  });
  const viewCounts = useMemo(() => {
    const intents = (countsData?.intents || {}) as Record<string, number>;
    const c: Record<string, number> = { ...intents };
    c.unread = countsData?.unread || 0;
    c.needs_triage = countsData?.needs_triage || 0;
    c.hot = (intents.interested || 0) + (intents.meeting || 0);
    c.needs_reply = (intents.interested || 0) + (intents.objection || 0) + (intents.meeting || 0);
    c.snoozed = countsData?.snoozed || 0;
    c.assigned = countsData?.assigned_to_me || 0;
    return c;
  }, [countsData]);

  /*
   * Teammates a conversation can be handed to. Empty for a solo account,
   * and then every piece of the assignment UI stays out of the way - an
   * "Assign" button with nobody to assign to is a question with no answer.
   */
  const { data: teammatesRaw } = useQuery({
    queryKey: ['inbox-teammates'],
    queryFn: inboxApi.teammates,
    staleTime: 5 * 60_000,
  });
  const teammates: InboxTeammate[] = Array.isArray(teammatesRaw) ? teammatesRaw : [];
  const hasTeam = teammates.length > 1;
  const teammateEmail = useCallback((id: string | null | undefined) => teammates.find((t) => t.user_id === id), [teammates]);

  const { data: selectedMsg } = useQuery({
    queryKey: ['inbox', 'detail', selectedId],
    queryFn: () => inboxApi.get(selectedId!),
    enabled: !!selectedId,
  });

  /* ── Thread / conversation history ── */
  const { data: threadMessages } = useQuery({
    queryKey: ['inbox', 'thread', selectedId],
    queryFn: () => inboxApi.getThread(selectedId!),
    enabled: !!selectedId,
  });
  const thread: Message[] = Array.isArray(threadMessages) ? threadMessages : [];

  /* ── Invalidation ── */
  const invalidate = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['inbox'] });
    // 'inbox-unread-count' is a separate top-level key (Sidebar/Header badge,
    // tab title, favicon dot, desktop notifications) — not a prefix match of
    // 'inbox', so it needs its own invalidation or it goes stale until the
    // hook's 30s poll happens to catch up.
    qc.invalidateQueries({ queryKey: ['inbox-unread-count'] });
  }, [qc]);

  const [syncErrors, setSyncErrors] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const syncMut = useMutation({
    mutationFn: inboxApi.syncInbox,
    onSuccess: (data) => {
      invalidate();
      setSyncErrors(data.errors || []);
      if (data.errors && data.errors.length > 0 && data.newMessages === 0) {
        toast.error(`Mail server connection failed — see banner for details`);
      } else if (data.errors && data.errors.length > 0) {
        toast.success(`${data.newMessages} new — some accounts had errors`);
      } else if (data.newMessages > 0) {
        toast.success(`${data.newMessages} new email${data.newMessages > 1 ? 's' : ''} synced`);
      } else if (data.synced === 0) {
        toast('No SMTP accounts configured — add one in Settings', { icon: 'ℹ️' });
      } else {
        toast.success('Unibox up to date');
      }
    },
    onError: () => {
      invalidate();
      setSyncErrors(['Sync request failed — check your internet connection.']);
      toast.error('Sync request failed — showing cached emails');
    },
  });

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await syncMut.mutateAsync();
    } catch { /* handled by mutation */ }
    await qc.invalidateQueries({ queryKey: ['inbox'] });
    setIsRefreshing(false);
  }, [syncMut, qc]);

  /* ── Keyboard shortcuts ── */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Not while typing, and not behind an open dialog: a bare tag check
      // let "c" open Compose underneath a modal.
      if (!acceptsShortcut(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'c' && !showCompose && !replyMode) {
        setShowCompose(true);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [showCompose, replyMode]);

  /* ── Mutations ── */
  /*
   * Reading a message is the single most repeated action in this app, and
   * it used to wait for a round trip before the row lost its unread dot.
   */
  const markReadOptimistic = useOptimisticRow<string>({
    scope: ['inbox'],
    id: (id) => id,
    patch: () => ({ is_read: true }),
  });
  const markReadMut = useMutation({
    mutationFn: inboxApi.markRead,
    onSuccess: invalidate,
    ...markReadOptimistic,
  });

  const markUnreadMut = useMutation({
    mutationFn: inboxApi.markUnread,
    onSuccess: invalidate,
  });

  const markAllReadMut = useMutation({
    mutationFn: inboxApi.markAllRead,
    onSuccess: () => {
      invalidate();
      toast.success('All marked as read');
    },
  });

  /*
   * Starring used to patch two exact keys by hand - the current list and
   * the open message - and miss every other cached inbox. Star something
   * from the starred folder and the inbox list behind it kept the old
   * value until an invalidation caught up, so the same click was instant
   * in one place and late in another.
   *
   * The helper patches every cache under ['inbox'], wherever the row sits
   * in each response shape.
   */
  const starOptimistic = useOptimisticRow<string>({
    scope: ['inbox'],
    id: (id) => id,
    patch: (_id, row) => ({ is_starred: !row.is_starred }),
    onError: () => toast.error('Failed to toggle star'),
  });
  const toggleStarMut = useMutation({
    mutationFn: inboxApi.toggleStar,
    ...starOptimistic,
  });


  const setTagMut = useMutation({
    mutationFn: ({ id, tag }: { id: string; tag: string }) => inboxApi.setTag(id, tag),
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['inbox', 'detail'] });
      qc.invalidateQueries({ queryKey: ['inbox', 'thread'] });
      toast.success('Tag updated');
    },
    onError: () => toast.error('Failed to update tag'),
  });

  // Tagging a conversation "Wants a meeting" drops a meeting onto the CRM
  // calendar for tomorrow morning, linked to the contact — one less thing to
  // remember. Fired only when the intent is newly set to meeting.
  const bookMeetingMut = useMutation({
    mutationFn: (input: { title: string; contact_name: string | null; contact_email: string | null }) => {
      const start = new Date();
      start.setDate(start.getDate() + 1);
      start.setHours(10, 0, 0, 0);
      return crmApi.createEvent({ ...input, type: 'meeting', starts_at: start.toISOString() });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['crm'] });
      toast.success('Meeting added to your CRM calendar');
    },
  });

  const offerUndo = useUndoLastChange();
  const archiveMut = useMutation({
    mutationFn: ({ id }: { id: string; contactEmail: string | null }) => inboxApi.archiveThread(id),
    onMutate: async ({ contactEmail }: { id: string; contactEmail: string | null }) => {
      await qc.cancelQueries({ queryKey: ['inbox', folder, tagFilter, search, messageLimit, mailKindFilter] });
      const prevData = qc.getQueryData(['inbox', folder, tagFilter, search, messageLimit, mailKindFilter]);
      if (contactEmail) {
        qc.setQueryData(['inbox', folder, tagFilter, search, messageLimit, mailKindFilter], (old: any) => {
          if (!old?.data) return old;
          return {
            ...old,
            data: old.data.filter((m: Message) => threadEmailOf(m) !== contactEmail),
          };
        });
      }
      return { prevData };
    },
    onError: (_err: any, _id: any, context: any) => {
      if (context?.prevData) qc.setQueryData(['inbox', folder, tagFilter, search, messageLimit, mailKindFilter], context.prevData);
      toast.error('Failed to archive');
    },
    onSuccess: (_d, v) => {
      invalidate();
      offerUndo('Archived', () => inboxApi.unarchiveThread(v.id), [['inbox']]);
    },
  });

  const unarchiveMut = useMutation({
    mutationFn: ({ id }: { id: string; contactEmail: string | null }) => inboxApi.unarchiveThread(id),
    onMutate: async ({ contactEmail }: { id: string; contactEmail: string | null }) => {
      await qc.cancelQueries({ queryKey: ['inbox', folder, tagFilter, search, messageLimit, mailKindFilter] });
      const prevData = qc.getQueryData(['inbox', folder, tagFilter, search, messageLimit, mailKindFilter]);
      if (contactEmail) {
        qc.setQueryData(['inbox', folder, tagFilter, search, messageLimit, mailKindFilter], (old: any) => {
          if (!old?.data) return old;
          return {
            ...old,
            data: old.data.filter((m: Message) => threadEmailOf(m) !== contactEmail),
          };
        });
      }
      return { prevData };
    },
    onError: (_err: any, _id: any, context: any) => {
      if (context?.prevData) qc.setQueryData(['inbox', folder, tagFilter, search, messageLimit, mailKindFilter], context.prevData);
      toast.error('Failed to unarchive');
    },
    onSuccess: (_d, v) => {
      invalidate();
      offerUndo('Moved to Inbox', () => inboxApi.archiveThread(v.id), [['inbox']]);
    },
  });

  const replyMut = useMutation({
    mutationFn: ({ id, body, smtp_account_id, body_html, extras }: { id: string; body: string; smtp_account_id?: string; body_html?: string; extras?: SendExtras }) =>
      inboxApi.reply(id, body, smtp_account_id, body_html, extras),
    onSuccess: (data, v) => {
      invalidate();
      closeComposer(`reply:${v.id}`);
      toast.success('Reply sent');
      // Sent, but something about it did not land (files the relay dropped,
      // a reminder the database cannot hold yet): said, not swallowed.
      for (const w of data.warnings || []) toast.error(w, { duration: 8000 });
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to send reply'),
  });

  /* Snooze, remind-if-no-reply and assignment act on the whole conversation. */
  const snoozeMut = useMutation({
    mutationFn: ({ id, until }: { id: string; until: string | null }) => inboxApi.snooze(id, until),
    onSuccess: (data, v) => {
      invalidate();
      if (data.snoozed_until) {
        // Gone from the inbox, so move on rather than leave it open.
        if (folder !== 'snoozed') setSelectedId(null);
        toast.success(`Snoozed until ${formatDayMonthTime(new Date(data.snoozed_until))}`);
        offerUndo('Snoozed', () => inboxApi.snooze(v.id, null), [['inbox']]);
      } else {
        toast.success('Back in your inbox');
      }
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not snooze that'),
  });

  const nudgeMut = useMutation({
    mutationFn: ({ id, days }: { id: string; days: number | null }) => inboxApi.nudge(id, days),
    onSuccess: (data) => {
      invalidate();
      toast.success(data.nudge_at ? `We'll remind you on ${formatDayMonthTime(new Date(data.nudge_at))} if they haven't replied` : 'Reminder removed');
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not set the reminder'),
  });

  const assignMut = useMutation({
    mutationFn: ({ id, assignee }: { id: string; assignee: string | null }) => inboxApi.assign(id, assignee),
    onSuccess: (data) => {
      invalidate();
      const who = teammateEmail(data.assigned_to);
      toast.success(!data.assigned_to ? 'Unassigned' : who?.is_me ? 'Assigned to you' : `Assigned to ${who?.email || 'your teammate'}`);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not assign that'),
  });

  const forwardMut = useMutation({
    mutationFn: ({ id, to, note, smtp_account_id, body_html }: { id: string; to: string; note?: string; smtp_account_id?: string; body_html?: string }) => inboxApi.forward(id, to, note, smtp_account_id, body_html),
    onSuccess: (_d, v) => { invalidate(); closeComposer(`forward:${v.id}`); toast.success('Forwarded'); },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to forward'),
  });

  const composeMut = useMutation({
    mutationFn: inboxApi.compose,
    onSuccess: (data) => {
      invalidate();
      setShowCompose(false);
      setComposePrefill(null);
      toast.success('Message sent');
      for (const w of data.warnings || []) toast.error(w, { duration: 8000 });
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to send — check your SMTP accounts'),
  });

  const scheduleComposeMut = useMutation({
    mutationFn: inboxApi.scheduleSend,
    onSuccess: (data) => {
      invalidate();
      setShowCompose(false);
      const dt = new Date(data.scheduled_at);
      toast.success(`Email scheduled for ${formatDayMonthTime(dt)}`);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to schedule email'),
  });

  const scheduleReplyMut = useMutation({
    mutationFn: ({ id, body, scheduled_at, smtp_account_id, body_html }: { id: string; body: string; scheduled_at: string; smtp_account_id?: string; body_html?: string }) =>
      inboxApi.scheduleReply(id, body, scheduled_at, smtp_account_id, body_html),
    onSuccess: (data, v) => {
      invalidate();
      closeComposer(`reply:${v.id}`);
      const dt = new Date(data.scheduled_at);
      toast.success(`Reply scheduled for ${formatDayMonthTime(dt)}`);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to schedule reply'),
  });

  const cancelScheduledMut = useMutation({
    mutationFn: inboxApi.cancelScheduled,
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['inbox', 'scheduled'] });
      toast.success('Scheduled email cancelled');
    },
    onError: (err: any) => {
      qc.invalidateQueries({ queryKey: ['inbox', 'scheduled'] });
      toast.error(err?.response?.data?.error || 'Failed to cancel scheduled email');
    },
  });

  const rescheduleMut = useMutation({
    mutationFn: ({ id, scheduled_at }: { id: string; scheduled_at: string }) =>
      inboxApi.rescheduleScheduled(id, scheduled_at),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['inbox', 'scheduled'] });
      const dt = new Date(data.scheduled_at);
      toast.success(`Moved to ${formatDayMonthTime(dt)}`);
    },
    onError: (err: any) => {
      qc.invalidateQueries({ queryKey: ['inbox', 'scheduled'] });
      toast.error(err?.response?.data?.error || 'Failed to reschedule that email');
    },
  });

  /* ── Handlers ── */
  const selectMessage = useCallback((msg: Message) => {
    setSelectedId(msg.id);
    setReplyMode(null);
    setReplySenderId(msg.smtp_account_id || smtpAccounts[0]?.id || '');

    // Optimistically mark the whole conversation read in every cached inbox
    // list, using the same key groupConversations threads by — the unread dot
    // clears instantly instead of after two network round-trips.
    const key = threadEmailOf(msg);
    qc.setQueriesData({ queryKey: ['inbox'] }, (old: any) => {
      if (!old || !Array.isArray(old.data)) return old; // lists only — skip counts/detail/thread caches
      return {
        ...old,
        data: old.data.map((m: Message) =>
          m.id === msg.id || (key && threadEmailOf(m) === key) ? { ...m, is_read: true } : m,
        ),
      };
    });

    // A teammate's conversation is theirs to mark read, not ours.
    if (msg.read_only) return;

    // Persist server-side, then re-sync lists + badge counts. On failure the
    // optimistic "read" flip above is wrong — re-invalidate so the cache is
    // pulled back in line with the server instead of staying stuck showing
    // read messages that were never actually marked read.
    inboxApi.markThreadRead(msg.id).then(() => invalidate()).catch((err: unknown) => {
      console.error('[Inbox] markThreadRead failed:', err);
      invalidate();
    });
  }, [smtpAccounts, invalidate, qc]);

  const handleSearch = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    setSearch(searchInput);
    setSelectedId(null);
  }, [searchInput]);

  // Reset forward to field when switching modes; scroll composer into view when opening
  useEffect(() => {
    // The rich-text editor's html/text state lives in this component (via
    // useRichTextEditorRef), not in the <RichTextEditor> element itself, so
    // remounting it doesn't change what Send would send. Whenever the composer
    // is about a different message or kind, that state has to follow it.
    const kept = composerKey ? drafts.get(composerKey) : undefined;
    if (kept) replyEditor.handleChange(kept.html, kept.text);
    else replyEditor.reset();
    // Files, the reminder and the address belong to the composer just left.
    replyFiles.clear();
    setReplyNudge(null);
    setForwardTo('');
    if (composerKey) {
      setTimeout(() => replyComposerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 80);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerKey]);

  const currentMsg: Message | null = (selectedMsg as Message) || messages.find(m => m.id === selectedId) || null;

  /* ── Group messages into conversation threads for the sidebar ── */
  const conversations: ConversationThread[] = useMemo(
    () => (folder === 'needs_triage' ? asIndividualRows(messages) : groupConversations(messages)),
    [messages, folder],
  );

  // Quick filter presets: combine hard intents into actionable buckets
  const QUICK_FILTERS: { id: string; label: string; match?: string[] }[] = [
    { id: 'all', label: 'All' },
    { id: 'hot', label: 'Hot', match: ['interested', 'meeting'] },
    { id: 'needs_reply', label: 'Needs reply', match: ['interested', 'objection', 'meeting'] },
    { id: 'not_now', label: 'Cold', match: ['not_now', 'unsubscribe'] },
  ];
  const [quickFilter, setQuickFilter] = useState('all');

  // Apply quick filter on top of conversations (client-side)
  const filteredConversations = useMemo(() => {
    if (quickFilter === 'all') return conversations;
    const preset = QUICK_FILTERS.find(f => f.id === quickFilter);
    if (!preset?.match) return conversations;
    return conversations.filter(c => preset.match!.includes(c.latestMessage.sara_intent || ''));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversations, quickFilter]);

  // Final visible list: quick/tag filter + optional unread-only triage toggle
  const visibleConversations = useMemo(
    () => unreadOnly ? filteredConversations.filter(c => c.hasUnread) : filteredConversations,
    [filteredConversations, unreadOnly],
  );

  /* ══════════════════════════════════════════════════════════════════
     Clearing the queue.

     A morning's replies is thirty rows, and most of them are the same
     answer. Opening each one to say so is the thing that makes people stop
     triaging by the second week, and an inbox nobody triages is an inbox
     with no queue in it, which is where this started.
     ══════════════════════════════════════════════════════════════════ */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** Where the last pick was, so shift-click can mean a range. */
  const lastPickedRef = useRef<string | null>(null);
  /*
   * Whether shift was down, read at the moment of the change.
   *
   * A checkbox's onChange event carries no modifier keys in every browser
   * that matters, so this is tracked separately rather than guessed.
   */
  const shiftHeldRef = useRef(false);
  const inTriageQueue = folder === 'needs_triage';

  // Leaving the queue drops the selection. Carrying it across views would
  // mean a bulk action firing at rows that are no longer on screen.
  useEffect(() => {
    setPicked(new Set());
    lastPickedRef.current = null;
  }, [folder, tagFilter, search]);

  const togglePick = useCallback((id: string, on: boolean, rows: ConversationThread[]) => {
    const shift = shiftHeldRef.current;
    setPicked((prev) => {
      const next = new Set(prev);
      // Shift extends from the last pick, the way every list of things people
      // have to get through has worked since Explorer.
      const anchor = lastPickedRef.current;
      if (shift && anchor && anchor !== id) {
        const ids = rows.map((r) => r.latestMessage.id);
        const a = ids.indexOf(anchor);
        const b = ids.indexOf(id);
        if (a !== -1 && b !== -1) {
          for (const rowId of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) {
            if (on) next.add(rowId); else next.delete(rowId);
          }
          return next;
        }
      }
      if (on) next.add(id); else next.delete(id);
      return next;
    });
    lastPickedRef.current = id;
  }, []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftHeldRef.current = true; };
    const up = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftHeldRef.current = false; };
    const blur = () => { shiftHeldRef.current = false; };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  /** Which bulk decision is mid-question — a snooze needs a when, a no needs a why. */
  const [bulkAsking, setBulkAsking] = useState<'later' | 'not_interested' | null>(null);
  /**
   * The last run, kept so it can be taken back.
   *
   * A misfire on one reply is an annoyance; a misfire on thirty is thirty
   * people suppressed by a keystroke meant for something else. This stays on
   * screen rather than living in a toast that disappears after four seconds,
   * because the moment somebody realises what they just did is usually the
   * moment after the toast has gone.
   */
  const [lastRun, setLastRun] = useState<{ decision: TriageDecision; ids: string[]; message: string } | null>(null);

  const bulkTriageMut = useMutation({
    mutationFn: ({ ids, input }: { ids: string[]; input: { decision: TriageDecision; snooze_days?: number; reason?: string } }) =>
      inboxApi.triageMany(ids, input),
    onSuccess: (result) => {
      setPicked(new Set());
      setBulkAsking(null);
      lastPickedRef.current = null;
      setLastRun(result.undoable.length
        ? { decision: result.decision, ids: result.undoable, message: result.message }
        : null);
      // Everything a decision touches, so Leads, tasks and the suppression
      // list are right without a reload.
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['crm'] });
      qc.invalidateQueries({ queryKey: ['suppression'] });
      qc.invalidateQueries({ queryKey: ['contacts'] });
      if (result.failed > 0) {
        // Named, not counted. "3 could not be" with no reason is a message
        // that makes somebody go looking through thirty rows by hand.
        const why = result.outcomes.find((o) => !o.ok)?.error;
        toast.error(`${result.message}${why ? ` — ${why}` : ''}`, { duration: 7000 });
      } else {
        toast.success(result.message);
      }
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not record those decisions'),
  });

  const bulkUndoMut = useMutation({
    mutationFn: (ids: string[]) => inboxApi.untriageMany(ids),
    onSuccess: (result) => {
      setLastRun(null);
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['crm'] });
      qc.invalidateQueries({ queryKey: ['suppression'] });
      if (result.failed > 0) toast.error(result.message);
      else toast.success(result.message);
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not undo that'),
  });

  /** Start a bulk decision: two of the three ask a question first. */
  const chooseBulk = useCallback((decision: TriageDecision, ids: string[]) => {
    if (ids.length === 0) return;
    if (decision === 'interested') {
      bulkTriageMut.mutate({ ids, input: { decision } });
      return;
    }
    setBulkAsking(decision);
  }, [bulkTriageMut]);

  // Defined here (after conversations) so it can read conversations to pick the next entry
  const handleArchiveToggle = useCallback((msg: Message) => {
    const conv = conversations.find(c => c.latestMessage.id === msg.id);
    const contactEmail = conv?.contactEmail ?? null;
    // Select the next conversation immediately so the panel doesn't go blank.
    // Pick from visibleConversations (the currently filtered/searched view),
    // not the raw list, so we never jump to a conversation outside the
    // active filter (e.g. "Unread only" or a quick filter).
    // Only when it is the open one: archiving another row from the list leaves
    // what you are reading, and any reply you are writing, where it is.
    if (selectedId !== msg.id) {
      // nothing to move
    } else if (conv) {
      setReplyMode(null);
      const idx = visibleConversations.findIndex(c => c.latestMessage.id === msg.id);
      const next = idx === -1 ? null : (visibleConversations[idx + 1] ?? visibleConversations[idx - 1] ?? null);
      setSelectedId(next?.latestMessage.id ?? null);
    } else {
      setReplyMode(null);
      setSelectedId(null);
    }
    if (folder === 'archived' || msg.is_archived) {
      unarchiveMut.mutate({ id: msg.id, contactEmail });
    } else {
      archiveMut.mutate({ id: msg.id, contactEmail });
    }
  }, [folder, archiveMut, unarchiveMut, conversations, visibleConversations, selectedId]);

  const isInArchived = folder === 'archived';
  const archiveLabel = isInArchived ? 'Move to Inbox' : 'Archive';
  const ArchiveIcon = isInArchived ? ArchiveRestore : Archive;

  const foldersList: { id: Folder; label: string; icon: React.ElementType; count?: number }[] = [
    { id: 'inbox', label: 'Inbox', icon: Inbox, count: viewCounts.unread || undefined },
    { id: 'starred', label: 'Starred', icon: Star },
    { id: 'sent', label: 'Sent', icon: SendHorizontal },
    { id: 'scheduled', label: 'Scheduled', icon: Clock },
    { id: 'archived', label: 'Archived', icon: Archive },
    { id: 'snoozed', label: 'Snoozed', icon: AlarmClock },
    { id: 'assigned', label: 'Assigned to you', icon: UsersIcon },
  ];

  // Handler to insert AI-generated content into the reply editor
  const handleAiInsert = useCallback((html: string) => {
    // Dispatch a custom event that the RichTextEditor can listen to
    // For now we use a simpler approach - set content via editor ref
    const event = new CustomEvent('ai-reply-insert', { detail: { html } });
    window.dispatchEvent(event);
  }, []);

  // j/k keyboard navigation between conversations (Gmail-style)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'j' && e.key !== 'k') return;
      if (showCompose || replyMode) return;
      // Same shared guard as the r/e handler below, for the same reason.
      if (!acceptsShortcut(e.target)) return;
      e.preventDefault();
      // Navigate within the currently displayed (filtered) list, not the raw list —
      // same reasoning as handleArchiveToggle: never jump to a conversation outside
      // the active filter (e.g. "Unread only" or a quick filter).
      const idx = visibleConversations.findIndex(c => c.latestMessage.id === selectedId);
      const nextIdx = e.key === 'j'
        ? Math.min(idx + 1, visibleConversations.length - 1)
        : Math.max(idx - 1, 0);
      const next = visibleConversations[nextIdx];
      if (next && next.latestMessage.id !== selectedId) {
        setSelectedId(next.latestMessage.id);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [visibleConversations, selectedId, showCompose, replyMode]);

  // r → reply, e → archive/unarchive current message (Gmail-style shortcuts)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!currentMsg || showCompose || replyMode) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      /*
       * The shared guard, which also refuses a key while the app is waiting
       * for the second stroke of a `g` sequence. Without that, `g` followed
       * by a change of mind ARCHIVED THE OPEN CONVERSATION: AppLayout found
       * no `e` in its go-to map and gave up, and this handler took the very
       * same keypress as its own archive key.
       */
      if (!acceptsShortcut(e.target)) return;
      // A teammate's conversation is read-only here: nothing to reply from or archive.
      if (currentMsg.read_only && (e.key === 'r' || e.key === 'e')) return;
      if (e.key === 'r') {
        setReplyMode('reply');
        setReplySenderId(currentMsg.smtp_account_id || smtpAccounts[0]?.id || '');
      } else if (e.key === 'e') {
        handleArchiveToggle(currentMsg);
      } else if (e.key === '[' && wide) {
        // Fold the message list away (or back) to read with more room.
        setListCollapsed(v => !v);
      } else if (e.key === 'Escape') {
        // Close the focus panel and return to the conversation table
        setSelectedId(null);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [currentMsg, showCompose, replyMode, smtpAccounts, handleArchiveToggle, wide, setListCollapsed]);

  /* ── Sidebar view selection + active detection ── */
  const selectView = useCallback((v: { folder?: Folder; tag?: string; quick?: string }) => {
    setFolder(v.folder ?? 'inbox');
    setTagFilter(v.tag ?? 'all');
    setQuickFilter(v.quick ?? 'all');
    setUnreadOnly(false);
    setSelectedId(null);
  }, []);

  const isViewActive = useCallback(
    (v: { folder?: Folder; tag?: string; quick?: string }) =>
      folder === (v.folder ?? 'inbox') && tagFilter === (v.tag ?? 'all') && quickFilter === (v.quick ?? 'all'),
    [folder, tagFilter, quickFilter],
  );

  const activeViewLabel = useMemo(() => {
    const all = [...FOLDER_NAV, ...SMART_NAV, ...TAG_NAV];
    const match = all.find(i => isViewActive({ folder: i.folder, tag: i.tag, quick: i.quick }));
    return match?.label || 'Inbox';
  }, [isViewActive]);

  // Load Relay's pre-written draft into the reply composer (reuses the AI insert path)
  const applySaraDraft = useCallback(() => {
    if (!currentMsg?.sara_draft_reply) return;
    setShowCompose(false);
    setReplyMode('reply');
    setReplySenderId(currentMsg.smtp_account_id || smtpAccounts[0]?.id || '');
    setTimeout(() => handleAiInsert(currentMsg.sara_draft_reply || ''), 160);
  }, [currentMsg, smtpAccounts, handleAiInsert]);

  /* ── Thread-level context for the timeline header + contact panel ── */
  const fullThread: Message[] = useMemo(
    () => (thread.length > 0 ? thread : currentMsg ? [currentMsg] : []),
    [thread, currentMsg],
  );
  const threadSubject = fullThread[0]?.subject ?? currentMsg?.subject ?? null;
  const threadStats = useMemo(() => {
    const msgs = fullThread;
    const inbound = msgs.filter(m => m.direction !== 'outbound').length;
    // Avg gap between direction changes ≈ how fast this conversation turns around
    let total = 0, n = 0;
    for (let i = 1; i < msgs.length; i++) {
      if ((msgs[i].direction === 'outbound') !== (msgs[i - 1].direction === 'outbound')) {
        const delta = new Date(msgs[i].received_at).getTime() - new Date(msgs[i - 1].received_at).getTime();
        if (delta > 0) { total += delta; n++; }
      }
    }
    return {
      total: msgs.length,
      inbound,
      outbound: msgs.length - inbound,
      first: msgs[0]?.received_at ?? null,
      last: msgs[msgs.length - 1]?.received_at ?? null,
      avgReply: n ? total / n : null,
    };
  }, [fullThread]);

  // An unfinished reply to this message, shown on the closed composer.
  const keptReply = currentMsg ? drafts.get(`reply:${currentMsg.id}`) : undefined;
  const threadContactEmail = currentMsg
    ? (currentMsg.direction === 'outbound' ? (currentMsg.contact_email || currentMsg.to_email) : (currentMsg.contact_email || currentMsg.from_email))
    : null;
  const threadPerson = useThreadContactId(currentMsg?.contact_id, threadContactEmail);
  const threadContactName = currentMsg
    ? (currentMsg.contact_name
      || sharedSenderLabel(threadContactEmail, currentMsg.direction === 'outbound' ? null : currentMsg.sender_name)
      || 'Contact')
    : null;

  /*
   * The message a "remind me if no reply" belongs on: ours, and the last
   * word in the conversation. If they wrote after it there is nothing to
   * be reminded about. An out-of-office after it does not count as them
   * writing, the same rule the server applies.
   */
  const lastSent: Message | null = useMemo(() => {
    for (let i = fullThread.length - 1; i >= 0; i--) {
      const m = fullThread[i];
      if (m.direction === 'outbound') return m.sara_status === 'scheduled' ? null : m;
      if (!m.auto_reply_kind) return null;
    }
    return null;
  }, [fullThread]);

  const copyContactEmail = useCallback(() => {
    if (!threadContactEmail) return;
    navigator.clipboard.writeText(threadContactEmail)
      .then(() => toast.success('Email copied'))
      .catch(() => toast.error('Failed to copy email'));
  }, [threadContactEmail]);

  /*
   * Send what is in the composer. One function behind the Send button and
   * Cmd/Ctrl+Enter, so the shortcut can never send something the button
   * would have refused.
   */
  const canSendReply = replyMode === 'reply'
    ? !replyEditor.isEmpty && !replyMut.isPending && !readingFiles
    : replyMode === 'forward' ? !!forwardTo.trim() && !forwardMut.isPending : false;
  const sendReplyNow = async () => {
    if (!currentMsg || !canSendReply) return;
    const sid = replySenderId || undefined;
    if (replyMode === 'reply') {
      const b = withSignature(replyEditor.html, replyEditor.text, replySig.sigHtml, replySig.on);
      let attachments: SendExtras['attachments'];
      if (replyFiles.count > 0) {
        setReadingFiles(true);
        try {
          attachments = await replyFiles.toPayload();
        } catch {
          toast.error('One of the files could not be read. Remove it and attach it again.');
          return;
        } finally {
          setReadingFiles(false);
        }
      }
      replyMut.mutate({ id: currentMsg.id, body: b.body, body_html: b.body_html, smtp_account_id: sid, extras: { attachments, nudge_days: replyNudge } });
    } else if (replyMode === 'forward') {
      const b = withSignature(replyEditor.html || '', replyEditor.text || '', replySig.sigHtml, replySig.on);
      forwardMut.mutate({ id: currentMsg.id, to: forwardTo.trim(), note: b.body || undefined, body_html: b.body_html || undefined, smtp_account_id: sid });
    }
  };

  /* ── View model: one tab strip drives folder + smart-view state ── */
  type ViewId = 'inbox' | 'unread' | 'needs' | 'hot' | 'starred' | 'sent' | 'scheduled' | 'archived' | 'needs_triage' | 'other' | 'snoozed' | 'assigned';
  const activeView: ViewId =
    folder === 'inbox'
      ? (unreadOnly ? 'unread' : quickFilter === 'needs_reply' ? 'needs' : quickFilter === 'hot' ? 'hot' : 'inbox')
      : folder;
  const setView = (v: ViewId) => {
    setSelectedId(null);
    setTagFilter('all');
    setMailKindFilter('all');
    if (v === 'inbox' || v === 'unread' || v === 'needs' || v === 'hot') {
      setFolder('inbox');
      setUnreadOnly(v === 'unread');
      setQuickFilter(v === 'needs' ? 'needs_reply' : v === 'hot' ? 'hot' : 'all');
    } else {
      setFolder(v);
      setUnreadOnly(false);
      setQuickFilter('all');
    }
  };

  /* Arriving with ?view=needs (from the dashboard's "Need a reply", say)
     opens that tab, rather than the whole inbox with the filter left for
     the person to find. Read once, then dropped from the address. */
  const viewParam = searchParams.get('view');
  useEffect(() => {
    const known: ViewId[] = ['inbox', 'unread', 'needs', 'hot', 'starred', 'sent', 'scheduled', 'archived', 'needs_triage', 'other', 'snoozed', 'assigned'];
    if (!viewParam || !known.includes(viewParam as ViewId)) return;
    setView(viewParam as ViewId);
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete('view'); return next; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewParam]);

  const split = wide && folder !== 'scheduled';

  /* The open conversation: toolbar, thread, composer and contact rail. */
  const focusView = currentMsg ? (
    <>
            {/* ── Focus toolbar: back + position + actions ── */}
            <div className="flex items-center gap-2 px-3 h-[50px] border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0">
              {/* Fold the list away to read wide; bring it back from here. */}
              {split && (
                <>
                  <button
                    aria-label={listCollapsed ? 'Show the message list' : 'Hide the message list'}
                    title={listCollapsed ? 'Show the message list ([)' : 'Hide the message list ([)'}
                    onClick={() => setListCollapsed(v => !v)}
                    className={cn('icon-btn h-8 w-8', listCollapsed && 'bg-[var(--indigo-subtle)] !text-[var(--indigo-text)]')}
                  >
                    {listCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
                  </button>
                  <span className="h-4 w-px bg-[var(--border-subtle)]" />
                </>
              )}
              {/* With the list beside it there is nothing to go back to. */}
              {!split && (
                <>
                  <button
                    onClick={() => { setSelectedId(null); setReplyMode(null); }}
                    className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-body font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> {foldersList.find(f => f.id === folder)?.label || 'Inbox'}
                  </button>
                  <span className="h-4 w-px bg-[var(--border-subtle)]" />
                </>
              )}
              <span className="text-body text-[var(--text-tertiary)] tabular whitespace-nowrap" title="J and K move between conversations, Esc closes">
                {Math.max(1, visibleConversations.findIndex(c => c.latestMessage.id === selectedId) + 1)} of {visibleConversations.length}
              </span>
              <div className="flex-1" />
              {currentMsg.read_only ? (
                /* A teammate's conversation: theirs to answer from their
                   mailbox. Writing to the person from your own is the one
                   thing that can honestly be offered here. */
                <button
                  onClick={() => {
                    setReplyMode(null);
                    setComposePrefill({ to: threadContactEmail || '', subject: `Re: ${(threadSubject || '').replace(/^((re|fwd?|fw)\s*:\s*)+/i, '')}` });
                    setShowCompose(true);
                  }}
                  className="btn-secondary"
                >
                  Write from your mailbox
                </button>
              ) : (
              <>
              {hasTeam && (
                <AssignMenu
                  teammates={teammates}
                  assignedTo={currentMsg.assigned_to}
                  pending={assignMut.isPending}
                  onAssign={(assignee) => assignMut.mutate({ id: currentMsg.id, assignee })}
                />
              )}
              {lastSent && (
                <NudgeMenu
                  nudgeAt={lastSent.nudge_at}
                  fired={!!lastSent.nudge_fired_at}
                  pending={nudgeMut.isPending}
                  onSet={(days) => nudgeMut.mutate({ id: lastSent.id, days })}
                />
              )}
              <SnoozeMenu
                snoozedUntil={currentMsg.snoozed_until}
                pending={snoozeMut.isPending}
                onSnooze={(until) => snoozeMut.mutate({ id: currentMsg.id, until })}
              />
              <button
                onClick={() => { setShowCompose(false); setReplyMode('reply'); setReplySenderId(currentMsg.smtp_account_id || smtpAccounts[0]?.id || ''); }}
                className="btn-secondary"
              >
                {keptReply ? 'Continue reply' : 'Reply'}
              </button>
              {/* The four quick actions sit together as one segmented group. */}
              <div className="inline-flex items-center gap-px rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 shadow-sm" role="group" aria-label="Message actions" data-inbox-actions>
                <button aria-label="Forward" onClick={() => { setShowCompose(false); setReplyMode('forward'); setForwardTo(''); setReplySenderId(currentMsg.smtp_account_id || smtpAccounts[0]?.id || ''); }} title="Forward" className="icon-btn h-7 w-7 !rounded-md">
                  <Forward className="h-4 w-4" />
                </button>
                <button aria-label={currentMsg.is_starred ? 'Unstar' : 'Star'} onClick={() => toggleStarMut.mutate(currentMsg.id)} title={currentMsg.is_starred ? 'Unstar' : 'Star'} className="icon-btn h-7 w-7 !rounded-md">
                  <Star className={`h-4 w-4 ${currentMsg.is_starred ? 'text-amber-400 fill-amber-400' : ''}`} />
                </button>
                <button aria-label={archiveLabel} onClick={() => handleArchiveToggle(currentMsg)} title={archiveLabel} className="icon-btn h-7 w-7 !rounded-md">
                  <ArchiveIcon className="h-4 w-4" />
                </button>
                <button aria-label={currentMsg.is_read ? 'Mark unread' : 'Mark read'}
                  onClick={() => currentMsg.is_read ? markUnreadMut.mutate(currentMsg.id) : markReadMut.mutate(currentMsg.id)}
                  title={currentMsg.is_read ? 'Mark unread' : 'Mark read'}
                  className="icon-btn h-7 w-7 !rounded-md"
                >
                  {currentMsg.is_read ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              </>
              )}
              <span className="h-4 w-px bg-[var(--border-subtle)] hidden xl:block" />
              <button aria-label={showContext ? 'Hide contact details' : 'Show contact details'}
                onClick={() => setShowContext(v => !v)}
                title={showContext ? 'Hide contact details' : 'Show contact details'}
                className={cn('icon-btn h-8 w-8 hidden xl:inline-flex', split && !roomy && !listCollapsed && '!hidden', showContext && 'bg-[var(--bg-active)] text-[var(--text-primary)]')}
              >
                {showContext ? <PanelRightClose className="h-4 w-4" /> : <PanelRight className="h-4 w-4" />}
              </button>
            </div>

            {/* ── Reading room: hero header + thread canvas + composer + context rail ── */}
            <div className="flex-1 flex min-h-0">
              <div className="flex-1 min-w-0 flex flex-col">
                <div className="flex-1 overflow-y-auto bg-[var(--bg-app)]">
                  <div className="max-w-[860px] mx-auto px-4 pt-5 sm:px-8 sm:pt-8 pb-6">
                    {/* Conversation hero: what it is about first, then who, as one
                        line you can click through to their page. */}
                    <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-x-4 gap-y-2">
                      <h1 className="min-w-0 text-title sm:text-display font-semibold text-[var(--text-primary)] leading-tight tracking-[-0.02em] break-words">
                        {threadSubject || '(no subject)'}
                      </h1>
                      {/* Clickable tag dropdown */}
                      <div className="relative flex-shrink-0">
                        <button
                          {...tagMenu.triggerProps}
                          onClick={() => setShowTagDropdown(!showTagDropdown)}
                          className={cn('btn-secondary h-7 px-2.5 gap-1.5 text-caption', !currentMsg.sara_intent && '!text-[var(--text-tertiary)]')}
                        >
                          {currentMsg.sara_intent && (
                            <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: INTENT_DOTS[currentMsg.sara_intent] || INTENT_DOTS.other }} />
                          )}
                          {currentMsg.sara_intent
                            ? (INTENT_COLORS[currentMsg.sara_intent] || INTENT_COLORS.other).label
                            : 'Add tag'}
                          <ChevronDown className="h-3 w-3 text-[var(--text-tertiary)]" />
                        </button>
                        {showTagDropdown && (
                          <>
                            <div className="fixed inset-0 z-40" aria-hidden onClick={() => setShowTagDropdown(false)} />
                            <div {...tagMenu.panelProps} className="absolute right-0 top-full mt-1 z-50 w-48 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl shadow-lg overflow-hidden">
                              {currentMsg.sara_intent && (
                                <button
                                  onClick={() => { setTagMut.mutate({ id: currentMsg.id, tag: '' }); setShowTagDropdown(false); }}
                                  className="w-full flex items-center gap-2 px-3 py-2 text-body text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors border-b border-[var(--border-subtle)]"
                                >
                                  <X className="h-3 w-3" />
                                  Remove tag
                                </button>
                              )}
                              {TAG_OPTIONS.filter(t => t.value !== 'all').map(opt => {
                                const info = INTENT_COLORS[opt.value] || INTENT_COLORS.other;
                                const isActive = currentMsg.sara_intent === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    onClick={() => {
                                      setTagMut.mutate({ id: currentMsg.id, tag: opt.value });
                                      if (opt.value === 'meeting' && currentMsg.sara_intent !== 'meeting') {
                                        bookMeetingMut.mutate({
                                          title: `Meeting — ${threadContactName || currentMsg.contact_name || currentMsg.from_email}`,
                                          contact_name: threadContactName || currentMsg.contact_name || null,
                                          contact_email: threadContactEmail || currentMsg.from_email || null,
                                        });
                                      }
                                      setShowTagDropdown(false);
                                    }}
                                    className={`w-full flex items-center gap-2 px-3 py-2 text-body font-medium transition-colors ${
                                      isActive ? 'bg-[var(--bg-elevated)]' : 'hover:bg-[var(--bg-hover)]'
                                    } ${info.text}`}
                                  >
                                    <span className={`w-2 h-2 rounded-full ${info.bg} ring-1 ring-current`} />
                                    {opt.label}
                                    {isActive && <Check className="h-3 w-3 ml-auto" />}
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 flex items-center gap-2.5 min-w-0 flex-wrap">
                      {threadPerson.id ? (
                        <Link
                          to={`/contacts/${threadPerson.id}`}
                          title={`Open ${threadContactName}'s page`}
                          className="group inline-flex items-center gap-2 min-w-0 h-9 pl-1 pr-3 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-sm)] hover:border-[rgba(47,63,156,0.4)] transition-colors"
                        >
                          <Avatar name={threadContactName || undefined} email={threadContactEmail || undefined} size="sm" />
                          <span className="text-body font-semibold text-[var(--text-primary)] truncate group-hover:text-[var(--indigo-text)]">{threadContactName || 'Unknown sender'}</span>
                          <ArrowUpRight className="h-3.5 w-3.5 flex-shrink-0 text-[var(--text-tertiary)] group-hover:text-[var(--indigo-text)]" />
                        </Link>
                      ) : (
                        <span className="inline-flex items-center gap-2 min-w-0 h-9 pl-1 pr-3 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]" title="Not in your CRM yet - save them from the panel on the right">
                          <Avatar name={threadContactName || undefined} email={threadContactEmail || undefined} size="sm" />
                          <span className="text-body font-semibold text-[var(--text-primary)] truncate">{threadContactName || 'Unknown sender'}</span>
                        </span>
                      )}
                      {threadContactEmail && <span className="text-body text-[var(--text-tertiary)] truncate hidden md:inline">{threadContactEmail}</span>}
                      <span className="flex items-center gap-2 text-body text-[var(--text-tertiary)]">
                        <span className="sep-dot" />
                        <span className="tabular whitespace-nowrap">{threadStats.total} message{threadStats.total === 1 ? '' : 's'}</span>
                        {threadStats.first && threadStats.total > 1 && (
                          <>
                            <span className="sep-dot" />
                            <span className="whitespace-nowrap">Since {formatDayMonth(new Date(threadStats.first))}</span>
                          </>
                        )}
                      </span>
                      {currentMsg.campaign_name && (
                        currentMsg.campaign_id ? (
                          <Link to={`/campaigns/${currentMsg.campaign_id}`} className="inline-flex items-center gap-1.5 h-6 px-2 rounded-md bg-[var(--bg-elevated)] text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--indigo-text)] max-w-[240px]" title={currentMsg.campaign_name}>
                            <Megaphone className="h-3 w-3 flex-shrink-0" /><span className="truncate">{currentMsg.campaign_name}</span>
                          </Link>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 h-6 px-2 rounded-md bg-[var(--bg-elevated)] text-caption font-medium text-[var(--text-secondary)] max-w-[240px]"><Megaphone className="h-3 w-3 flex-shrink-0" /><span className="truncate">{currentMsg.campaign_name}</span></span>
                        )
                      )}
                    </div>

                    {/* Turn the conversation into pipeline without leaving it.
                        A reply saying "send me a time" is the highest-value
                        thing this product produces, and acting on it used to
                        mean five steps in another part of the app — so mostly
                        nobody did, and the pipeline stopped matching reality.
                        Inbound only: our own outgoing mail is not a signal. */}
                    {/* Mail says what it is and offers the way back to the
                        inbox; nothing below is for a newsletter. */}
                    {currentMsg.direction !== 'outbound' && isMail(currentMsg) && (
                      <div className="mt-4"><MailKindBar messageId={currentMsg.id} kind={currentMsg.mail_kind} /></div>
                    )}
                    {currentMsg.direction !== 'outbound' && threadContactEmail && !isMail(currentMsg) && (
                      <div className="mt-4 flex flex-wrap items-center gap-x-1.5 gap-y-2">
                        <ReplyActions
                          target={{
                            messageId: currentMsg.id,
                            contactId: currentMsg.contact_id || null,
                            contactName: threadContactName || currentMsg.contact_name || null,
                            contactEmail: threadContactEmail,
                            subject: threadSubject || currentMsg.subject || null,
                            company: null,
                          }}
                        />
                        <span className="ml-auto"><MailKindBar messageId={currentMsg.id} kind={currentMsg.mail_kind} /></span>
                      </div>
                    )}

                    <div className="mt-5 mb-5 h-px bg-[var(--border-subtle)]" />

                    {/* Relay co-pilot — surfaces AI triage + one-tap draft */}
                    <SaraCopilot msg={currentMsg} onUseDraft={applySaraDraft} />

                    {/* A reply that hands you on to somebody else. */}
                    <ReferralCard
                      key={currentMsg.id}
                      msg={currentMsg}
                      ownAddresses={smtpAccounts.map((a) => a.email_address)}
                      campaignName={currentMsg.campaign_name}
                    />

                    {/* Conversation timeline — day-grouped, direction-coded */}
                    <ThreadTimeline
                      thread={fullThread}
                      threadSubject={threadSubject}
                      threadCampaign={currentMsg.campaign_name}
                      selectedId={selectedId}
                    />
                  </div>
                </div>

                {/* ── Composer dock — sits inside the thread's message column so it flows with the emails above ── */}
                {currentMsg.read_only ? (
                  <div className="flex-shrink-0 bg-[var(--bg-app)] pt-1 pb-5">
                    <div className="max-w-[860px] mx-auto px-3 sm:px-8">
                      <Notice tone="info" title="Assigned to you from a teammate's mailbox">
                        {`This conversation is in ${currentMsg.smtp_email || 'a teammate'}'s mailbox. You can read it here; replies go from the mailbox it is in, so write from your own or ask them to answer.`}
                      </Notice>
                    </div>
                  </div>
                ) : (
                <div className="flex-shrink-0 bg-[var(--bg-app)] pt-1 pb-5">
                  <div className="max-w-[860px] mx-auto px-3 sm:px-8">
                  {/* Full width: it lines up with the message cards above. */}
                  <div>
                  {currentMsg.channel === 'linkedin' ? (
                    /* There is no mailbox behind a LinkedIn message, and the
                       server refuses an email reply to one, so the composer
                       is replaced by the way to answer where they wrote. */
                    <div className="w-full flex flex-wrap items-center gap-2.5 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-sm)] px-3 py-2.5">
                      <Linkedin className="h-4 w-4 text-sky-600 dark:text-sky-400 flex-shrink-0" />
                      <span className="flex-1 min-w-0 text-strong text-[var(--text-secondary)]">
                        {threadContactName || 'They'} wrote on LinkedIn. Their sequence has stopped; answer them there.
                      </span>
                      <a
                        href={linkedinThreadUrl(currentMsg)}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-secondary"
                      >
                        Reply on LinkedIn <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  ) : replyMode ? (
                    <>
                    {composerExpanded && (
                      <div
                        aria-hidden
                        onClick={() => setComposerExpanded(false)}
                        className="fixed inset-0 z-40 bg-[rgba(24,25,29,0.35)] backdrop-blur-[2px] animate-fade-in"
                      />
                    )}
                    <div
                      ref={replyComposerRef}
                      role={composerExpanded ? 'dialog' : undefined}
                      aria-label={composerExpanded ? 'Reply' : undefined}
                      // Cmd/Ctrl+Enter sends from anywhere in the composer: the
                      // editor, the recipient, the sender. Every mail client
                      // people come from has it, and reaching for the mouse
                      // at the end of a reply is the slow part.
                      // Capture phase, so the editor never sees the keystroke
                      // and adds a line break to the reply as it goes out.
                      onKeyDownCapture={(e) => {
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          e.stopPropagation();
                          void sendReplyNow();
                        } else if (e.key === 'Escape' && composerExpanded && !e.defaultPrevented) {
                          e.stopPropagation();
                          setComposerExpanded(false);
                        }
                      }}
                      className={cn(
                        'group/composer flex flex-col rounded-2xl',
                        composerExpanded
                          ? 'fixed z-50 inset-x-3 top-3 bottom-3 sm:inset-x-6 sm:top-6 sm:bottom-6 lg:inset-x-auto lg:left-1/2 lg:-translate-x-1/2 lg:w-[min(960px,calc(100vw-96px))]'
                          : 'relative w-full max-h-[64vh]',
                        ' border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-lg)] transition-[border-color,box-shadow] focus-within:border-[rgba(47,63,156,0.45)] focus-within:shadow-[var(--shadow-lg),0_0_0_4px_rgba(47,63,156,0.08)] animate-fade-in',
                      )}
                    >
                      {/* One header line: who it goes to on the left, which of
                          your inboxes it goes from on the right. */}
                      <div className="flex-shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1.5 pl-4 pr-2 py-2.5 border-b border-[var(--border-subtle)]">
                        {replyMode === 'reply' ? (
                          <div className="flex items-center gap-2.5 min-w-0 flex-1" title={`Re: ${(threadSubject || '').replace(/^((re|fwd?|fw)\s*:\s*)+/i, '') || '(no subject)'}`}>
                            <Avatar name={threadContactName || undefined} email={currentMsg.from_email} size="sm" />
                            <div className="min-w-0 leading-tight">
                              <p className="text-body font-semibold text-[var(--text-primary)] truncate">
                                <span className="font-normal text-[var(--text-tertiary)]">Reply to </span>{threadContactName || currentMsg.from_email}
                              </p>
                              {threadContactName && <p className="text-caption text-[var(--text-tertiary)] truncate">{currentMsg.from_email}</p>}
                            </div>
                          </div>
                        ) : (
                          <label className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-tertiary)]"><Forward className="h-3.5 w-3.5" /></span>
                            <input
                              aria-label="Forward to"
                              value={forwardTo}
                              onChange={e => setForwardTo(e.target.value)}
                              className="flex-1 min-w-0 h-8 bg-transparent text-strong text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
                              placeholder="Forward to name@company.com"
                              autoFocus
                            />
                          </label>
                        )}
                        <div className="flex items-center gap-1 min-w-0 order-last basis-full sm:order-none sm:basis-auto pl-[38px] sm:pl-0">
                          <span className="text-caption text-[var(--text-tertiary)] flex-shrink-0">From</span>
                          <div className="min-w-0 max-w-[260px]">
                            <SenderSelect accounts={smtpAccounts} value={replySenderId} onChange={setReplySenderId} />
                          </div>
                          {(() => {
                            const acct = smtpAccounts.find(a => a.id === replySenderId) || smtpAccounts[0];
                            if (!acct) return null;
                            return acct.is_verified ? (
                              <span className="inline-flex flex-shrink-0 text-emerald-600 dark:text-emerald-400" title="This inbox is verified for sending." aria-label="Verified inbox">
                                <BadgeCheck className="h-3.5 w-3.5" />
                              </span>
                            ) : (
                              <span className="inline-flex items-center flex-shrink-0 h-5 px-1.5 rounded text-micro font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-400" title="This inbox isn't verified for sending - deliverability may suffer.">
                                Unverified
                              </span>
                            );
                          })()}
                        </div>
                        <div className="flex items-center flex-shrink-0">
                          <button
                            aria-label={composerExpanded ? 'Shrink the composer' : 'Expand the composer'}
                            aria-pressed={composerExpanded}
                            onClick={() => setComposerExpanded(v => !v)}
                            title={composerExpanded ? 'Shrink back (Esc)' : 'Expand to write with more room'}
                            className="icon-btn h-8 w-8"
                          >
                            {composerExpanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                          </button>
                          <button aria-label="Close composer" onClick={() => setReplyMode(null)} title="Close (your draft is kept)" className="icon-btn h-8 w-8"><X className="h-4 w-4" /></button>
                        </div>
                      </div>

                      {/* Ask Relay to write it: a line above the writing,
                          where what it writes will land. */}
                      {replyMode === 'reply' && aiOpen && (
                        <div className="flex-shrink-0 border-b border-[var(--border-subtle)]">
                          <AiAssistBar
                            messageId={currentMsg.id}
                            onInsert={handleAiInsert}
                            onClose={() => setAiOpen(false)}
                          />
                        </div>
                      )}

                      {/* The writing: a clean page with room around the words. */}
                      <div
                        className="flex-1 min-h-0 overflow-y-auto cursor-text"
                        onMouseDown={(e) => {
                          // The page is taller than the words in it, most of all
                          // expanded: a click in the empty part puts you at the end.
                          if (e.target !== e.currentTarget) return;
                          e.preventDefault();
                          const pm = e.currentTarget.querySelector<HTMLElement>('.ProseMirror');
                          if (!pm) return;
                          pm.focus();
                          const sel = window.getSelection();
                          if (sel) { sel.selectAllChildren(pm); sel.collapseToEnd(); }
                        }}
                      >
                        <RichTextEditor
                          key={composerKey}
                          initialContent={composerStart}
                          bare
                          toolbarSlot={replyFormatSlot}
                          contentClassName="px-5 pt-4 pb-3"
                          placeholder={replyMode === 'reply' ? `Write your reply to ${(threadContactName || '').split(' ')[0] || 'them'}...` : 'Add a note (optional)...'}
                          onChange={handleComposerChange}
                          templates={templates}
                          minHeight="150px"
                          autoFocus={replyMode === 'reply'}
                        />
                        {replyMode === 'forward' && (
                          <div className="mx-5 mb-3 rounded-xl border border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_40%,transparent)] overflow-hidden">
                            <div className="px-3.5 py-2.5">
                              <p className="text-micro font-semibold text-[var(--text-tertiary)] mb-1.5">Forwarded message</p>
                              <div className="text-caption text-[var(--text-tertiary)] space-y-0.5">
                                <p><span className="font-medium text-[var(--text-secondary)]">From:</span> {currentMsg.from_email}</p>
                                <p><span className="font-medium text-[var(--text-secondary)]">Date:</span> {formatFullDateTime(currentMsg.received_at)}</p>
                                <p><span className="font-medium text-[var(--text-secondary)]">Subject:</span> {currentMsg.subject || '(no subject)'}</p>
                                <p><span className="font-medium text-[var(--text-secondary)]">To:</span> {currentMsg.to_email}</p>
                              </div>
                            </div>
                            <div className="max-h-[140px] overflow-y-auto border-t border-[var(--border-subtle)]">
                              <EmailBody html={currentMsg.body_html} text={currentMsg.body_text} />
                            </div>
                          </div>
                        )}
                        {replySig.on && (
                          <div className="px-1"><SignaturePreview html={replySig.sigHtml!} onRemove={() => replySig.setOn(false)} /></div>
                        )}
                        {replyMode === 'reply' && <AttachmentChips state={replyFiles} />}
                      </div>

                      {/* Action bar: Relay, then formatting and what goes with
                          the mail, then Send. One row, on a quiet tint. */}
                      <div className="flex-shrink-0 flex flex-wrap items-center gap-1 px-2 sm:px-2.5 py-2 border-t border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-app)_60%,transparent)] rounded-b-2xl">
                        {replyMode === 'reply' && (
                          <button
                            type="button"
                            onClick={() => setAiOpen(v => !v)}
                            aria-pressed={aiOpen}
                            title="Tell Relay what to say and it writes the reply"
                            className={cn(
                              'flex-shrink-0 h-7 px-2.5',
                              aiOpen ? 'btn-secondary !bg-[var(--bg-hover)] !text-[var(--text-primary)]' : 'btn-ghost',
                            )}
                          >
                            Relay
                          </button>
                        )}
                        {replyMode === 'reply' && composerRoomy && <span className="h-5 w-px mx-1 bg-[var(--border-subtle)]" />}
                        {/* Bold, lists, link, templates: filled in by the editor. */}
                        <div
                          ref={setReplyFormatSlot}
                          className={cn('flex items-center', !composerRoomy && 'order-first basis-full -mx-2 sm:-mx-2.5 -mt-2 mb-1 px-1.5 py-1 border-b border-[var(--border-subtle)] overflow-x-auto scrollbar-none')}
                        />
                        {composerRoomy ? <span className="h-5 w-px mx-1 bg-[var(--border-subtle)]" /> : replyMode === 'reply' && <span className="w-1" />}
                        {/* Files and the reminder go with a reply; a forward
                            carries the original as it was. */}
                        {replyMode === 'reply' && <AttachButton state={replyFiles} disabled={replyMut.isPending} />}
                        <SignatureButton compact available={replySig.available} on={replySig.on} onToggle={replySig.toggle} />
                        {replyMode === 'reply' && (
                          <NudgeSelect compact value={replyNudge} onChange={setReplyNudge} disabled={replyMut.isPending} />
                        )}

                        <span className="flex-1" />

                        <button
                          type="button"
                          onClick={() => { if (composerKey) drafts.delete(composerKey); setReplyMode(null); }}
                          aria-label="Discard"
                          title="Discard"
                          className="icon-btn h-8 w-8 flex-shrink-0 mr-1 hover:!text-rose-600 dark:hover:!text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>

                        {/* Send, with Schedule as its other half */}
                        <div className="relative flex flex-shrink-0 items-stretch">
                          <button
                            onClick={() => void sendReplyNow()}
                            disabled={!canSendReply}
                            title={`Send (${MOD_KEY}+Enter)`}
                            className={cn(
                              'flex items-center gap-2 h-8 px-3.5 bg-[var(--indigo)] text-[var(--on-indigo)] text-body font-medium whitespace-nowrap hover:bg-[var(--indigo-hover)] transition-colors disabled:opacity-40',
                              replyMode === 'reply' ? 'rounded-l-md' : 'rounded-md',
                            )}
                          >
                            {replyMut.isPending || forwardMut.isPending ? 'Sending...' : replyMode === 'reply' ? 'Send' : 'Forward'}
                          </button>
                          {replyMode === 'reply' && (
                            <button
                              onClick={() => setShowReplySchedule(!showReplySchedule)}
                              aria-haspopup="true"
                              aria-expanded={showReplySchedule}
                              aria-controls={showReplySchedule ? replyScheduleId : undefined}
                              aria-label="Schedule send"
                              // A scheduled reply is stored and sent later, with
                              // nowhere to keep files until then.
                              disabled={replyEditor.isEmpty || replyMut.isPending || replyFiles.count > 0}
                              title={replyFiles.count > 0 ? 'Scheduled replies cannot carry attachments yet - send now, or remove the files' : 'Schedule send'}
                              className="flex items-center justify-center w-8 h-8 rounded-r-md border-l border-white/20 bg-[var(--indigo)] text-[var(--on-indigo)] hover:bg-[var(--indigo-hover)] transition-colors disabled:opacity-40"
                            >
                              <CalendarClock className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {replyMode === 'reply' && showReplySchedule && (
                            <ScheduleSendPicker
                              id={replyScheduleId}
                              align="right"
                              onSchedule={(scheduledAt) => {
                                const sid = replySenderId || undefined;
                                const b = withSignature(replyEditor.html, replyEditor.text, replySig.sigHtml, replySig.on);
                                scheduleReplyMut.mutate({ id: currentMsg.id, body: b.body, body_html: b.body_html, smtp_account_id: sid, scheduled_at: scheduledAt });
                                setShowReplySchedule(false);
                              }}
                              onClose={() => setShowReplySchedule(false)}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                    </>
                  ) : (
                    /* Idle state: the reply is one click (or R) away, and so is
                       Relay's draft when it has one. */
                    <div className="w-full flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-[0_1px_2px_rgba(16,18,24,0.05),0_8px_24px_-12px_rgba(16,18,24,0.18)] hover:border-[var(--border-default)] hover:shadow-[0_1px_2px_rgba(16,18,24,0.06),0_12px_28px_-12px_rgba(42,52,140,0.25)] transition-[border-color,box-shadow]">
                      <button
                        onClick={() => { setShowCompose(false); setReplyMode('reply'); setReplySenderId(currentMsg.smtp_account_id || smtpAccounts[0]?.id || ''); }}
                        className="group flex-1 min-w-0 flex items-center gap-2.5 h-10 pl-1.5 pr-2 rounded-md text-left hover:bg-[var(--bg-hover)] transition-colors"
                      >
                        <Avatar name={threadContactName || undefined} email={threadContactEmail || undefined} size="md" />
                        <span className="flex-1 min-w-0 truncate text-strong text-[var(--text-tertiary)] group-hover:text-[var(--text-secondary)]">
                          {keptReply
                            ? <><span className="font-medium text-[var(--pen)]">Draft</span> {keptReply.text.replace(/\s+/g, ' ').trim()}</>
                            : `Reply to ${threadContactName || 'this conversation'}…`}
                        </span>
                        <kbd className="kbd hidden sm:inline-flex">R</kbd>
                      </button>
                      {currentMsg.sara_draft_reply && (
                        <button
                          onClick={applySaraDraft}
                          title="Open the composer with Relay's draft loaded - you review it before it sends"
                          className="btn-secondary flex-shrink-0 whitespace-nowrap"
                        >
                          <span className="md:hidden">Draft</span>
                          <span className="hidden md:inline">Relay's draft</span>
                        </button>
                      )}
                      <button
                        onClick={() => { setShowCompose(false); setReplyMode('forward'); setForwardTo(''); setReplySenderId(currentMsg.smtp_account_id || smtpAccounts[0]?.id || ''); }}
                        title="Forward"
                        className="btn-ghost flex-shrink-0"
                      >
                        <Forward className="h-4 w-4 md:hidden" />
                        <span className="hidden md:inline">Forward</span>
                      </button>
                    </div>
                  )}
                  </div>
                  </div>
                </div>
                )}
              </div>

              {/* Contact context rail */}
              {/* Beside a list and a thread, only where there is room for a third column. */}
              {showContext && (!split || roomy || listCollapsed) && (
                <>
                  <div className="hidden xl:flex">
                    <PanelResizer side="right" label="Resize the contact panel" {...railPanel} />
                  </div>
                  <ContactContextPanel msg={currentMsg} stats={threadStats} onCopyEmail={copyContactEmail} width={railPanel.width} />
                </>
              )}
            </div>
    </>
  ) : null;

  /* Above the list: view tabs, filters, search, and the banners about them. */
  const listChrome = (
    <>
        {/* ── Command bar: view tabs + intent filter + search + actions ── */}
        {/* On a phone the tabs take their own row; the controls sit under them. */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-1 px-3 sm:px-4 pb-2 sm:pb-0 sm:h-[50px] border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0">
          {/* Only the tabs scroll. When the whole bar was one overflow
              container, adding a tab pushed Compose off the right edge of a
              1440px window — a primary action, gone, with nothing to say so. */}
          <div className="flex items-center gap-1 h-[46px] sm:h-full basis-full sm:basis-auto flex-1 min-w-0 overflow-x-auto scrollbar-none">
          {([
            // "All", not "Inbox": the place above is already called Inbox.
            // Four tabs, not seven slices of the same replies: everything,
            // who is waiting on me, what Relay could not decide, and the
            // mail that is not people. Hot leads and Unread are in More.
            // "All", not "Inbox": the place above is already called Inbox.
            { id: 'inbox' as const, label: 'All', count: viewCounts.unread },
            { id: 'needs' as const, label: 'Needs you', count: viewCounts.needs_reply },
            // Only while there is something to decide - an empty tab is noise.
            ...((viewCounts.needs_triage || 0) > 0 || activeView === 'needs_triage'
              ? [{ id: 'needs_triage' as const, label: 'Relay is unsure', count: viewCounts.needs_triage }] : []),
            // Newsletters, notifications and receipts: kept, one click away,
            // and out of every count.
            { id: 'other' as const, label: 'Other mail', count: countsData?.other_unread || undefined, muted: true },
          ] as Array<{ id: ViewId; label: string; count: number | undefined; muted?: boolean }>).map(tabItem => {
            const isActive = activeView === tabItem.id;
            return (
              <button
                key={tabItem.id}
                onClick={() => setView(tabItem.id)}
                className={cn(
                  'relative flex items-center gap-1.5 h-full px-3 text-strong font-medium whitespace-nowrap transition-colors flex-shrink-0',
                  isActive ? 'text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]'
                )}
              >
                {tabItem.label}
                {tabItem.count != null && tabItem.count > 0 && (
                  <span className={cn(
                    'flex h-[17px] min-w-[17px] items-center justify-center rounded-md px-1 text-micro font-semibold tabular',
                    isActive && !tabItem.muted ? 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)]' : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]'
                  )}>{tabItem.count > 999 ? '999+' : tabItem.count}</span>
                )}
                <span className={cn('absolute left-2 right-2 bottom-0 h-[2px] rounded-t-full transition-opacity', isActive ? 'bg-[var(--indigo)] opacity-100' : 'opacity-0')} />
              </button>
            );
          })}
          </div>

          {/* The folders you open now and then, behind one button - so the
              row never runs off the edge and pushes Compose away. */}
          <div className="relative flex-shrink-0 self-stretch flex items-stretch">
            {(() => {
              const MORE: Array<{ id: ViewId; label: string; count?: number }> = [
                // Only with a team: on a solo account nothing is ever assigned.
                ...(hasTeam ? [{ id: 'assigned' as const, label: 'Assigned to you', count: viewCounts.assigned }] : []),
                { id: 'hot', label: 'Hot leads' },
                { id: 'unread', label: 'Unread' },
                { id: 'snoozed', label: 'Snoozed', count: viewCounts.snoozed },
                { id: 'scheduled', label: 'Scheduled' },
                { id: 'starred', label: 'Starred' },
                { id: 'sent', label: 'Sent' },
                { id: 'archived', label: 'Archived' },
              ];
              const current = MORE.find((m) => m.id === activeView);
              return (
                <>
                  <button
                    type="button"
                    {...moreMenu.triggerProps}
                    onClick={() => setMoreOpen((o) => !o)}
                    className={cn(
                      'relative flex items-center gap-1 h-[46px] sm:h-full px-3 text-strong font-medium whitespace-nowrap transition-colors',
                      current ? 'text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]',
                    )}
                  >
                    {current ? current.label : 'More'}
                    <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', moreOpen && 'rotate-180')} />
                    <span className={cn('absolute left-2 right-2 bottom-0 h-[2px] rounded-t-full transition-opacity', current ? 'bg-[var(--indigo)] opacity-100' : 'opacity-0')} />
                  </button>
                  {moreOpen && (
                    <>
                      <div className="fixed inset-0 z-40" aria-hidden onClick={() => setMoreOpen(false)} />
                      <div {...moreMenu.panelProps} className="absolute left-0 top-full mt-1 z-50 w-44 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-1 shadow-[var(--shadow-xl)] animate-slide-in">
                        {MORE.map((m) => (
                          <button
                            key={m.id}
                            onClick={() => { setMoreOpen(false); setView(m.id); }}
                            className={cn(
                              'w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-body text-left transition-colors',
                              activeView === m.id ? 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)] font-medium' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            <span>{m.label}</span>
                            <span className="flex items-center gap-1.5">
                              {!!m.count && <span className="text-micro font-semibold tabular text-[var(--text-tertiary)]">{m.count > 999 ? '999+' : m.count}</span>}
                              {activeView === m.id && <Check className="h-3.5 w-3.5" />}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </>
              );
            })()}
          </div>


          <form onSubmit={handleSearch} className="flex-1 sm:flex-none min-w-0">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
              <input
                aria-label="Search conversations"
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
                placeholder="Search…"
                className="w-full sm:w-[180px] sm:focus:w-[240px] pl-8 pr-7 h-8 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-body text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--indigo)] focus:ring-2 focus:ring-[color:color-mix(in_srgb,var(--indigo)_15%,transparent)] transition-all"
              />
              {search && (
                <button aria-label="Clear search" type="button" onClick={() => { setSearch(''); setSearchInput(''); }} className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--bg-hover)]">
                  <X className="h-3 w-3 text-[var(--text-tertiary)]" />
                </button>
              )}
            </div>
          </form>

          <button aria-label="Sync inboxes" onClick={handleRefresh} disabled={isRefreshing || isFetching} title="Sync inboxes" className="icon-btn flex-shrink-0 gap-1.5 xl:w-auto xl:px-2 xl:text-caption xl:font-medium disabled:opacity-40">
            <RefreshCw className={cn('h-3.5 w-3.5', (isRefreshing || isFetching) ? 'animate-spin' : 'xl:hidden')} />
            <span className="hidden xl:inline">Sync</span>
          </button>
          {/* Where "why can't I see older mail?" gets answered, next to the
              button people press when they think mail is missing. */}
          <button aria-label="How far back each mailbox is kept"
            onClick={() => setShowHistory((v) => !v)}
            title="How far back each mailbox is kept"
            className={cn('icon-btn flex-shrink-0 gap-1.5 xl:w-auto xl:px-2 xl:text-caption xl:font-medium max-sm:!hidden', showHistory && 'text-[var(--indigo-text)]')}
          >
            <HistoryIcon className="h-3.5 w-3.5 xl:hidden" />
            <span className="hidden xl:inline">History</span>
          </button>
          <button aria-label="Mark all read (entire mailbox)"
            onClick={() => {
              // Sits next to the folder/tag/search controls, which makes it look
              // scoped to the current view — it isn't: markAllRead has no
              // folder/tag/search filter server-side and clears unread state
              // across the whole mailbox. Confirm with that made explicit so a
              // click meant for "this view" doesn't silently wipe unread status
              // on messages the user hasn't even looked at yet.
              confirm(
                {
                  title: 'Mark the whole mailbox as read?',
                  body: 'This clears unread across every folder and tag — not just what you can see here.',
                  confirmLabel: 'Mark all read',
                },
                () => markAllReadMut.mutate(),
              );
            }}
            disabled={markAllReadMut.isPending}
            title="Mark all read (entire mailbox)"
            className="icon-btn flex-shrink-0 gap-1.5 xl:w-auto xl:px-2 xl:text-caption xl:font-medium max-sm:!hidden"
          >
            <CheckCheck className="h-4 w-4 xl:hidden" />
            <span className="hidden xl:inline">Mark all read</span>
          </button>
          <button
            onClick={() => { setReplyMode(null); setShowCompose(true); }}
            className="btn-primary ml-1 flex-shrink-0"
          >
            Compose
          </button>
        </div>

        {/* Intent as chips with their counts, like the tabs above, instead
            of a dropdown you had to open to learn what was in it. An intent
            with nothing in it stays out of the way unless it is the one on. */}
        <div role="group" aria-label="Filter by intent" className="hidden md:flex items-center gap-1.5 px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0 overflow-x-auto scrollbar-none">
          {TAG_OPTIONS
            .filter((t) => t.value === 'all' || t.value === tagFilter || (viewCounts[t.value] || 0) > 0)
            .map((t) => {
              const on = tagFilter === t.value;
              const n = t.value === 'all' ? null : (viewCounts[t.value] || 0);
              return (
                <button
                  key={t.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => { setTagFilter(t.value); setQuickFilter('all'); setSelectedId(null); }}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 h-7 px-2.5 rounded-full border text-caption font-medium transition-colors',
                    on
                      ? 'border-[var(--border-strong)] bg-[var(--bg-hover)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]',
                  )}
                >
                  {t.value !== 'all' && INTENT_DOTS[t.value] && <span className="h-1.5 w-1.5 rounded-full" style={{ background: INTENT_DOTS[t.value] }} />}
                  {t.value === 'all' ? 'All intents' : t.label}
                  {n != null && <span className="tabular text-micro opacity-75">{n > 999 ? '999+' : n}</span>}
                </button>
              );
            })}
        </div>

        {showHistory && (
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-app)] flex-shrink-0">
            <MailHistoryPanel onSynced={invalidate} />
          </div>
        )}

        {/* Connection error banner — only when sync hit errors */}
        {syncErrors.length > 0 && (
          <Notice
            variant="band"
            tone="attention"
            icon={AlertTriangle}
            title="The mail server did not answer - showing the mail already here"
            onDismiss={() => setSyncErrors([])}
          >
            <span className="block truncate" title={syncErrors.join(' - ')}>
              {syncErrors[0]}{syncErrors.length > 1 ? ` (+${syncErrors.length - 1} more)` : ''}
            </span>
          </Notice>
        )}

        {/* ══ Bulk triage bar — deciding about a stack of replies at once ══
            Appears only when something is picked, in place, directly above
            the rows it acts on. A toolbar that is always there but usually
            disabled teaches people to stop reading it. */}
        {inTriageQueue && picked.size > 0 && (
          <div className="flex items-center gap-2 flex-wrap px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--indigo-subtle)] flex-shrink-0">
            {bulkAsking ? (
              <TriageQuestion
                kind={bulkAsking}
                count={picked.size}
                compact
                pending={bulkTriageMut.isPending}
                onAnswer={(answer) => bulkTriageMut.mutate({
                  ids: [...picked],
                  input: { decision: bulkAsking, ...answer },
                })}
                onCancel={() => setBulkAsking(null)}
              />
            ) : (
              <>
                <span className="text-body font-semibold text-[var(--text-primary)] tabular">
                  {picked.size} selected
                </span>
                <button
                  onClick={() => { setPicked(new Set()); lastPickedRef.current = null; }}
                  className="text-caption font-medium text-[var(--text-tertiary)] underline decoration-dotted underline-offset-2 hover:text-[var(--text-primary)]"
                >
                  Clear
                </button>
                <span className="mx-1 h-4 w-px bg-[var(--border-default)]" />
                {TRIAGE_DECISIONS.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => chooseBulk(d.id, [...picked])}
                    disabled={bulkTriageMut.isPending}
                    title={d.effect}
                    className={cn(
                      'inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-body font-medium transition-colors disabled:opacity-40',
                      d.id === 'interested'
                        ? 'bg-[var(--indigo)] text-[var(--on-indigo)] hover:bg-[var(--indigo-hover)]'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {bulkTriageMut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {d.label}
                  </button>
                ))}
                {/* Said before it happens, not after. "Interested" on a
                    selection with unlinked threads in it will partly fail,
                    and knowing that in advance is the difference between a
                    tool you trust and one you check up on. */}
                <span className="text-caption text-[var(--text-tertiary)] hidden lg:inline">
                  Applies the same decision to all {picked.size}.
                </span>
              </>
            )}
          </div>
        )}

        {/* The way back from a bulk decision. Stays put rather than living in
            a toast, because people realise a moment too late. */}
        {lastRun && (
          <div className="flex items-center gap-2 px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex-shrink-0">
            <Check className="h-3.5 w-3.5 flex-shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-[var(--text-primary)]">
              {lastRun.message}
            </span>
            <button
              onClick={() => bulkUndoMut.mutate(lastRun.ids)}
              disabled={bulkUndoMut.isPending}
              className="flex-shrink-0 text-caption font-semibold text-[var(--indigo-text)] hover:underline disabled:opacity-50"
            >
              {bulkUndoMut.isPending ? 'Undoing…' : `Undo ${lastRun.ids.length}`}
            </button>
            <button aria-label="Dismiss" onClick={() => setLastRun(null)} className="p-0.5 rounded hover:bg-[var(--bg-hover)] flex-shrink-0" title="Dismiss">
              <X className="h-3 w-3 text-[var(--text-tertiary)]" />
            </button>
          </div>
        )}

    </>
  );

  /* The conversations themselves. */
  const listBody = (
    <>
        {/* ── Full-width conversation table ── */}
        <InboxNotices
          folder={folder}
          sorting={!!countsData?.sorting}
          mailKindFilter={mailKindFilter}
          onMailKind={(k) => { setMailKindFilter(k); setSelectedId(null); }}
        />

        {folder === 'scheduled' ? (
          <div className="flex-1 min-h-0 flex bg-[var(--bg-surface)]">
            <ScheduledEmailsPanel
              onCancel={(id) => cancelScheduledMut.mutate(id)}
              onReschedule={(id, scheduledAt) => rescheduleMut.mutate({ id, scheduled_at: scheduledAt })}
            />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto overflow-x-hidden bg-[var(--bg-surface)]">
            {/* Sticky column header — the grid identity */}
            <div className={cn('sticky top-0 z-[2] hidden items-center gap-3 px-4 h-[30px] bg-[var(--bg-muted)] border-b border-[var(--border-subtle)] text-caption font-medium text-[var(--text-tertiary)]', !split && 'sm:flex')}>
              {inTriageQueue && (
                <input
                  type="checkbox"
                  aria-label="Select every reply in the queue"
                  title={`Select all ${visibleConversations.length} on this page`}
                  checked={visibleConversations.length > 0 && picked.size === visibleConversations.length}
                  // Some but not all: the state that says "a selection exists
                  // and clicking will not simply extend it".
                  ref={(el) => {
                    if (el) el.indeterminate = picked.size > 0 && picked.size < visibleConversations.length;
                  }}
                  onChange={(e) => {
                    // Capped at what one bulk call will take, rather than
                    // selecting 400 and failing at the far end of the request -
                    // and said, so the cap is not a silent surprise.
                    if (e.currentTarget.checked && visibleConversations.length > BULK_TRIAGE_LIMIT) {
                      toast(`Selected the first ${BULK_TRIAGE_LIMIT} - bulk actions take up to ${BULK_TRIAGE_LIMIT} at a time.`);
                    }
                    setPicked(e.currentTarget.checked
                      ? new Set(visibleConversations.slice(0, BULK_TRIAGE_LIMIT).map((c) => c.latestMessage.id))
                      : new Set());
                    lastPickedRef.current = null;
                  }}
                  className="h-3.5 w-3.5 flex-shrink-0 accent-[var(--indigo)] cursor-pointer"
                />
              )}
              <span className="w-[220px] flex-shrink-0">Sender</span>
              <span className="flex-1 min-w-0">Conversation</span>
              <span className="w-[110px] flex-shrink-0 hidden md:block">Intent</span>
              <span className="w-[140px] flex-shrink-0 hidden lg:block">Campaign</span>
              <span className="w-[150px] flex-shrink-0 hidden xl:block">Inbox</span>
              <span className="w-[54px] flex-shrink-0 text-right">Time</span>
            </div>

            <Refreshing active={stale}>
              {isLoading && split ? (
                // The list beside the thread loads in the shape it will have.
                <div>
                  {Array.from({ length: 9 }).map((_, i) => (
                    <div key={i} className="flex gap-3 px-4 py-3 border-b border-[var(--border-subtle)]">
                      <Skeleton className="h-7 w-7 rounded-full flex-shrink-0" />
                      <div className="flex-1 space-y-2 pt-0.5">
                        <Skeleton className="h-3 w-1/2" />
                        <Skeleton className="h-3 w-5/6" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : isLoading ? (
                <div>
                  {Array.from({ length: 14 }).map((_, i) => (
                    <div key={i} className="flex items-center gap-3 px-4 h-[40px] border-b border-[var(--border-subtle)]">
                      <div className="flex items-center gap-2.5 w-[220px] flex-shrink-0">
                        <Skeleton className="h-6 w-6 rounded-full flex-shrink-0" />
                        <Skeleton className="h-3 w-28" />
                      </div>
                      <Skeleton className="h-3 flex-1" />
                      <Skeleton className="h-4 w-[90px] rounded-md hidden md:block" />
                      <Skeleton className="h-3 w-[54px]" />
                    </div>
                  ))}
                </div>
              ) : messagesFailed && !messagesData ? (
                <InlineError error={messagesError} onRetry={() => refetchMessages()} className="m-4" />
              ) : visibleConversations.length === 0 ? (
                <EmptyState
                  icon={inTriageQueue ? CheckCheck : MailOpen}
                  title={inTriageQueue ? 'Every reply is decided' : unreadOnly ? 'No unread conversations' : quickFilter !== 'all' ? `No ${QUICK_FILTERS.find(f => f.id === quickFilter)?.label.toLowerCase()} messages` : 'No conversations'}
                  description={
                    inTriageQueue
                      // An empty queue is the good outcome, and it should read
                      // like one — not like a view that failed to load.
                      ? 'Nothing is waiting on a decision. New replies land here as they arrive.'
                      : search ? 'Try a different search term.'
                      : unreadOnly ? "You're all caught up."
                      : tagFilter !== 'all' ? `No messages tagged as "${TAG_OPTIONS.find(t => t.value === tagFilter)?.label}".`
                      : quickFilter !== 'all' ? 'Try a different view.'
                      : folder === 'snoozed' ? 'Nothing is snoozed. Snooze a conversation to have it come back when you are ready for it.'
                      : folder === 'assigned' ? 'Nothing is assigned to you right now.'
                      : `Your ${folder} is empty — replies will land here.`
                  }
                />
              ) : (
                visibleConversations.map(conv => {
                  const msg = conv.latestMessage;
                  const isSelected = msg.id === selectedId;
                  const isOutbound = msg.direction === 'outbound';
                  const intent = msg.sara_intent && msg.sara_intent !== 'scheduled' ? (INTENT_COLORS[msg.sara_intent] || INTENT_COLORS.other) : null;
                  const displayName = isOutbound ? `To: ${sharedSenderLabel(msg.to_email, msg.sender_name) || msg.to_email}` : (conv.contactName || senderName(msg));
                  const avatarSeed = isOutbound ? (msg.to_email || '') : (conv.contactName || senderName(msg) || msg.from_email || '');
                  const snippet = msgSnippet(msg);
                  const isPicked = picked.has(msg.id);
                  /* Beside the thread: who and when, then what they said, then
                     what Relay made of it. Columns do not fit 380px, and an
                     inbox list reads top to bottom anyway. */
                  if (split) {
                    const said = (msg.relay_summary && !isMail(msg) ? msg.relay_summary : snippet) || msg.subject || '(no subject)';
                    return (
                      <div
                        key={msg.id}
                        role="button"
                        tabIndex={0}
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={() => selectMessage(msg)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectMessage(msg); } }}
                        data-inbox-row={msg.id}
                        className={cn(
                          'relative flex gap-3 px-4 py-3 border-b border-[var(--border-subtle)] cursor-pointer transition-colors',
                          isSelected ? 'bg-[var(--indigo-subtle)]' : isPicked ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-muted)]',
                        )}
                      >
                        {isSelected && <span aria-hidden className="absolute left-0 inset-y-0 w-[2px] bg-[var(--pen)]" />}
                        {inTriageQueue && (
                          <input
                            type="checkbox"
                            checked={isPicked}
                            aria-label={`Select reply from ${displayName}`}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => togglePick(msg.id, e.currentTarget.checked, visibleConversations)}
                            className="mt-1 h-3.5 w-3.5 flex-shrink-0 accent-[var(--indigo)] cursor-pointer"
                          />
                        )}
                        <span className="relative flex-shrink-0 mt-0.5">
                          {isOutbound ? (
                            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-tertiary)]">
                              <SendHorizontal className="h-3 w-3" />
                            </span>
                          ) : (
                            <Avatar name={avatarSeed} email={msg.from_email} size="md" />
                          )}
                          {conv.hasUnread && !isOutbound && (
                            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--pen)] ring-2 ring-[var(--bg-surface)]" />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline gap-2">
                            <span className={cn('truncate text-strong', conv.hasUnread ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-secondary)]')}>
                              {displayName}
                            </span>
                            {conv.messageCount > 1 && <span className="text-caption text-[var(--text-tertiary)] tabular flex-shrink-0">{conv.messageCount}</span>}
                            {conv.isStarred && <Star className="h-3 w-3 text-amber-500 fill-amber-500 flex-shrink-0 self-center" />}
                            <span className="flex items-center gap-1 self-center min-w-0"><ConversationMarkers conv={conv} folder={folder} assignee={hasTeam ? teammateEmail(conv.assignedTo) : undefined} />{msg.channel === 'linkedin' && <LinkedinBadge />}</span>
                            <span className="ml-auto flex-shrink-0 text-caption text-[var(--text-tertiary)] tabular">{timeAgo(msg.received_at)}</span>
                          </span>
                          <span className={cn('mt-0.5 block line-clamp-2 text-body leading-snug', conv.hasUnread ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
                            
                            {said}
                          </span>
                          {(msg.triage_decision || intent || isMail(msg) || msg.auto_reply_kind || msg.campaign_name) && (
                            <span className="mt-1.5 flex items-center gap-2 min-w-0">
                              {msg.triage_decision ? (
                                <span className={cn('inline-flex items-center gap-1 text-micro font-semibold px-1.5 py-0.5 rounded-md flex-shrink-0', TRIAGE_PILL[msg.triage_decision].cls)}>
                                  <Check className="h-2.5 w-2.5" />{TRIAGE_PILL[msg.triage_decision].label}
                                </span>
                              ) : isMail(msg) ? (
                                <span className="inline-flex items-center text-caption text-[var(--text-tertiary)] flex-shrink-0">
                                  {MAIL_KIND_LABELS[msg.mail_kind as Exclude<MailKind, 'person'>] || 'Mail'}
                                </span>
                              ) : msg.auto_reply_kind ? (
                                <span className="inline-flex items-center text-caption text-[var(--text-tertiary)] flex-shrink-0">
                                  {msg.auto_reply_kind === 'out_of_office' ? 'Away' : 'Auto'}
                                </span>
                              ) : intent ? (
                                <span className={cn('inline-flex items-center gap-1.5 h-5 px-2 rounded-full text-micro font-semibold flex-shrink-0', intent.bg, intent.text)}>
                                  <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: INTENT_DOTS[msg.sara_intent || 'other'] || INTENT_DOTS.other }} />{intent.label}
                                </span>
                              ) : null}
                              {msg.campaign_name && <span className="truncate text-caption text-[var(--text-tertiary)]">{msg.campaign_name}</span>}
                            </span>
                          )}
                        </span>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={msg.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => selectMessage(msg)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectMessage(msg); } }}
                      className={cn(
                        'group relative w-full min-w-0 overflow-hidden text-left flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 px-4 py-2.5 sm:py-0 sm:h-[40px] border-b border-[var(--border-subtle)] transition-colors cursor-pointer',
                        isPicked ? 'bg-[color:color-mix(in_srgb,var(--indigo-subtle)_60%,transparent)]' : isSelected ? 'bg-[var(--indigo-subtle)]' : 'hover:bg-[var(--bg-hover)]'
                      )}
                    >
                      {/* Pick, for deciding about a stack of these at once.
                          Only in the queue: everywhere else there is nothing a
                          selection of threads would do. */}
                      {inTriageQueue && (
                        <input
                          type="checkbox"
                          checked={isPicked}
                          aria-label={`Select reply from ${displayName}`}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => togglePick(msg.id, e.currentTarget.checked, visibleConversations)}
                          className="h-3.5 w-3.5 flex-shrink-0 accent-[var(--indigo)] cursor-pointer"
                        />
                      )}

                      {/* Sender */}
                      <span className="flex items-center gap-2.5 flex-1 sm:flex-none sm:w-[220px] sm:flex-shrink-0 min-w-0">
                        <span className="relative flex-shrink-0">
                          {isOutbound ? (
                            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-tertiary)] border border-[var(--border-subtle)]">
                              <SendHorizontal className="h-2.5 w-2.5" />
                            </span>
                          ) : (
                            <Avatar name={avatarSeed} email={msg.from_email} size="sm" />
                          )}
                          {conv.hasUnread && !isOutbound && (
                            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--pen)] ring-2 ring-[var(--bg-surface)]" />
                          )}
                        </span>
                        <span className={cn('text-strong truncate', conv.hasUnread ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-secondary)]')}>
                          {displayName}
                        </span>
                        {conv.messageCount > 1 && (
                          <span className="text-micro font-semibold px-1 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-tertiary)] flex-shrink-0 tabular">{conv.messageCount}</span>
                        )}
                        {conv.isStarred && <Star className="h-3 w-3 text-amber-400 fill-amber-400 flex-shrink-0" />}
                        <ConversationMarkers conv={conv} folder={folder} assignee={hasTeam ? teammateEmail(conv.assignedTo) : undefined} />
                        {msg.channel === 'linkedin' && <LinkedinBadge />}
                        {/* Marked rather than hidden. It still belongs in the
                            thread — it just isn't someone answering you, and a
                            row that looks like a reply and isn't is how a
                            fortnight of annual leave got counted as interest. */}
                        {msg.auto_reply_kind && !isMail(msg) && (
                          <span
                            className="inline-flex items-center gap-1 text-micro font-semibold px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--text-tertiary)] flex-shrink-0"
                            title={msg.auto_reply_kind === 'out_of_office'
                              ? 'Out-of-office autoresponder — not counted as a reply'
                              : 'Automatic reply — not counted as a reply'}
                          >
                            <BotIcon className="h-2.5 w-2.5" />
                            {msg.auto_reply_kind === 'out_of_office' ? 'Away' : 'Auto'}
                          </span>
                        )}
                        {/* Rescued from the mailbox's spam folder: the person
                            replied, their provider filed it as spam. Worth
                            knowing - and worth moving out of spam there too. */}
                        {/(^|[/.])(junk|spam|bulk)/i.test(msg.imap_folder || '') && (
                          <span
                            className="inline-flex items-center text-micro font-semibold px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-700 dark:text-amber-400 flex-shrink-0"
                            title="This reply landed in your mailbox's spam folder. Sincerely found it there; mark it as not spam in your mail provider so the next one arrives in the inbox."
                          >
                            Was in spam
                          </span>
                        )}
                        {!!msg.attachments?.length && (
                          <Paperclip className="h-3 w-3 text-[var(--text-tertiary)] flex-shrink-0" aria-label={`${msg.attachments.length} attachment${msg.attachments.length === 1 ? '' : 's'}`} />
                        )}
                      </span>

                      {/* Conversation: subject + snippet on one scannable line */}
                      {/* On a phone this drops to its own line under the sender,
                          like every mail app, instead of three truncated letters. */}
                      <span className="order-last sm:order-none basis-full sm:basis-auto flex-1 min-w-0 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-2 overflow-hidden pl-[30px] sm:pl-0">
                        {/* What they said leads. "Re: <the campaign's subject>"
                            was the same on every row of a campaign and took
                            the widest column, so it shows only when it says
                            something - a new subject, or there is nothing else. */}
                        {(() => {
                          const said = msg.relay_summary && !isMail(msg) ? msg.relay_summary : snippet;
                          const threadOnly = /^\s*(re|aw|sv|antw|fwd?)\s*:/i.test(msg.subject || '');
                          const showSubject = !said || (!threadOnly && !isOutbound) || isMail(msg);
                          return (
                            <>
                              {showSubject && (
                                <span className={cn('min-w-0 flex-shrink truncate text-body', conv.hasUnread ? 'text-[var(--text-primary)] font-medium' : 'text-[var(--text-secondary)]')}>
                                  {msg.subject || '(no subject)'}
                                </span>
                              )}
                              {said ? (
                                <span
                                  className={cn('flex-1 min-w-0 truncate text-body', !showSubject && conv.hasUnread ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}
                                  title={[msg.subject, snippet].filter(Boolean).join(' - ') || undefined}
                                >
                                  {showSubject && <span className="hidden sm:inline text-[var(--text-tertiary)]">- </span>}
                                  
                                  {said}
                                </span>
                              ) : null}
                            </>
                          );
                        })()}
                      </span>

                      {/* Intent — or, once somebody has decided, what they
                          decided. A human answer outranks a model's guess about
                          the same reply, and showing both in one column would
                          just be two labels contradicting each other. */}
                      <span className="w-[110px] flex-shrink-0 hidden md:block">
                        {msg.triage_decision ? (
                          <span className={cn(
                            'inline-flex items-center gap-1 text-micro font-semibold px-1.5 py-0.5 rounded-md',
                            TRIAGE_PILL[msg.triage_decision].cls,
                          )}>
                            <Check className="h-2.5 w-2.5" />
                            {TRIAGE_PILL[msg.triage_decision].label}
                          </span>
                        ) : isMail(msg) ? (
                          <span className="inline-flex items-center text-caption text-[var(--text-tertiary)]">
                            {MAIL_KIND_LABELS[msg.mail_kind as Exclude<MailKind, 'person'>] || 'Mail'}
                          </span>
                        ) : intent ? (
                          <span className="inline-flex items-center gap-1.5 text-caption font-medium text-[var(--text-secondary)]">
                            <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: INTENT_DOTS[msg.sara_intent || 'other'] || INTENT_DOTS.other }} />
                            {intent.label}
                          </span>
                        ) : null}
                      </span>

                      {/* Campaign */}
                      <span className="w-[140px] flex-shrink-0 hidden lg:block text-caption text-[var(--text-tertiary)] truncate">
                        {msg.campaign_name || ''}
                      </span>

                      {/* Receiving inbox */}
                      <span className="w-[150px] flex-shrink-0 hidden xl:block text-caption text-[var(--text-tertiary)] truncate">
                        {msg.smtp_label || msg.smtp_email || ''}
                      </span>

                      {/* Time */}
                      <span className="w-[54px] flex-shrink-0 text-right text-caption text-[var(--text-tertiary)] tabular">
                        {timeAgo(msg.received_at)}
                      </span>

                      {/* The two things done most, on the row itself - where a
                          pointer can hover. Keys do the same: r replies, e archives. */}
                      {!isOutbound && !isMail(msg) && !msg.read_only && (
                        <span
                          className="pointer-events-none absolute inset-y-0 right-0 hidden items-center gap-1 bg-gradient-to-l from-[var(--bg-hover)] from-70% to-transparent pl-10 pr-3 opacity-0 transition-opacity [@media(hover:hover)]:md:flex group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
                          onClick={(e) => e.stopPropagation()}
                          data-row-actions
                        >
                          <button
                            type="button"
                            onClick={() => {
                              selectMessage(msg);
                              setReplyMode('reply');
                              setReplySenderId(msg.smtp_account_id || smtpAccounts[0]?.id || '');
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            title="Reply (r)"
                          >
                            <Reply className="h-3 w-3" /> Reply
                          </button>
                          <button
                            type="button"
                            onClick={() => handleArchiveToggle(msg)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-caption font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            title={isInArchived ? 'Move to Inbox (e)' : 'Done - archive it (e)'}
                          >
                            {isInArchived ? <ArchiveRestore className="h-3 w-3" /> : <Archive className="h-3 w-3" />} {isInArchived ? 'Restore' : 'Done'}
                          </button>
                        </span>
                      )}
                    </div>
                  );
                })
              )}
            </Refreshing>
            {!isLoading && hasMoreMessages && (
              <div className="flex items-center justify-center py-3">
                <button
                  onClick={() => setMessageLimit(l => l + 50)}
                  disabled={isFetching}
                  className="text-body font-medium text-[var(--indigo-text)] hover:underline disabled:opacity-50 disabled:no-underline"
                >
                  {isFetching
                    ? <span className="inline-flex items-center gap-1.5"><Spinner size="sm" /> Loading more</span>
                    : `Load ${Math.min(50, (messagesData?.total ?? 0) - messages.length)} more`}
                </button>
              </div>
            )}
          </div>
        )}
    </>
  );

  return (
    <div className="overflow-hidden" style={{ height: 'calc(100vh - var(--chrome-h, 56px))' }}>
      <h1 className="sr-only">Inbox</h1>
      <div className="h-full flex flex-col bg-[var(--bg-app)]">

        {/*
          * Wide screens: the list and the open conversation side by side, so
          * moving through replies never loses your place and there is no
          * "back" to press. Below that the list and the thread take turns
          * on the full width, as before. Scheduled mail is its own table.
          */}
        {split ? (
          <>
            {listChrome}
            <div className="flex-1 min-h-0 flex">
              {!listCollapsed && (
                <>
                  <div style={{ width: listPanel.width }} className="flex-shrink-0 flex flex-col min-h-0 bg-[var(--bg-surface)]">
                    {listBody}
                  </div>
                  <PanelResizer side="left" label="Resize the message list" {...listPanel} />
                </>
              )}
              <div className="flex-1 min-w-0 flex flex-col min-h-0">
                {focusView ?? (
                  <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-[var(--bg-app)] px-6 text-center">
                    <MailOpen className="h-6 w-6 text-[var(--text-tertiary)]" strokeWidth={1.5} />
                    <p className="text-strong font-medium text-[var(--text-secondary)]">Choose a conversation to read it here</p>
                    <p className="flex items-center gap-1.5 text-caption text-[var(--text-tertiary)]">
                      <kbd className="kbd">J</kbd><kbd className="kbd">K</kbd> to move, <kbd className="kbd">R</kbd> to reply, <kbd className="kbd">E</kbd> when it is done
                    </p>
                  </div>
                )}
              </div>
            </div>
          </>
        ) : focusView && folder !== 'scheduled' ? focusView : (
          <>
            {listChrome}
            {listBody}
          </>
        )}
      </div>

      {showCompose && (
        <ComposeModal
          initialTo={composePrefill?.to}
          initialSubject={composePrefill?.subject}
          onClose={() => { setShowCompose(false); setComposePrefill(null); }}
          onSend={data => composeMut.mutate(data)}
          onSchedule={data => scheduleComposeMut.mutate(data)}
          sending={composeMut.isPending || scheduleComposeMut.isPending}
          smtpAccounts={smtpAccounts}
          templates={templates}
        />
      )}
    </div>
  );
}
