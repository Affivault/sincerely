/* ═══════════════════════════════════════════════════════════════════════
   Flow: the day's work as one list of decisions.

   Replies waiting on an answer, deals going quiet, the next meeting,
   the tasks due - each used to live on its own page, and the order to
   do them in lived in the rep's head. Flow puts them in one queue, most
   urgent first, each with the next move already prepared. The aim is a
   queue that can be cleared in a sitting, top to bottom, by keyboard.

   Ranking is a judgement, so it lives here where it can be asserted.
   ═══════════════════════════════════════════════════════════════════════ */

import type { DealHealth } from './deal-health.js';
import type { ReplyUrgency } from './reply-queue.js';

export type FlowKind = 'mailbox' | 'meeting' | 'reply' | 'deal' | 'task' | 'moment';

export interface FlowReply {
  message_id: string;
  from_email: string;
  contact_id: string | null;
  contact_name: string | null;
  company: string | null;
  subject: string | null;
  snippet: string;
  intent: string | null;
  urgency: ReplyUrgency;
  waited_ms: number;
  /** Relay's prepared answer, when it wrote one. */
  draft: string | null;
  deal_value: number | null;
  /** The campaign the reply came in on, when it belongs to one. */
  campaign?: { id: string; name: string } | null;
  /** The address they wrote to: which of our mailboxes received it. */
  to_email?: string | null;
  /**
   * The mailbox a reply will be sent from unless another is chosen - the
   * same pick the server makes on send. `guessed` when the message carried
   * no mailbox and this one was matched by address or picked as a default.
   */
  mailbox?: { id: string; email: string; label: string | null; guessed: boolean } | null;
  /** The start of our email they were answering, as quoted under their reply. */
  replied_to?: string | null;
  /** Relay's one-line read of what they said. */
  summary?: string | null;
  /** Relay's suggested next move. */
  next_step?: string | null;
}

export interface FlowDeal {
  deal_id: string;
  title: string;
  company: string | null;
  value: number;
  currency: string;
  stage: string;
  contact_email: string | null;
  contact_name: string | null;
  health: DealHealth;
}

export interface FlowMeeting {
  event_id: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  contact_id: string | null;
  contact_email: string | null;
  contact_name: string | null;
  deal_id: string | null;
  conferencing_url: string | null;
  location: string | null;
  /** True once it has ended and no outcome is recorded yet. */
  needs_outcome: boolean;
}

export interface FlowTask {
  task_id: string;
  title: string;
  due_date: string | null;
  priority: string;
  deal_id: string | null;
  contact_name: string | null;
  overdue: boolean;
}

/** A mailbox that has stopped working - it blocks sending, so it tops the list. */
export interface FlowMailbox {
  account_id: string;
  email_address: string;
  /** 'sending' - sign-in refused on send; 'receiving' - inbox sync failing. */
  broken: 'sending' | 'receiving';
  reason: string;
}

/** A moment (shared/signals): a reason to write to someone now. */
export interface FlowMoment {
  signal_id: string;
  kind: string;
  headline: string;
  detail: string | null;
  strength: number;
  occurred_at: string;
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  company: string | null;
  /** A first line Relay wrote for it, when there is one. */
  opener: string | null;
}

export interface FlowItem {
  /** Stable across refreshes: `${kind}:${id}`. */
  key: string;
  kind: FlowKind;
  /** 0-100, higher first. */
  rank: number;
  /** One line on why it is where it is. */
  why: string;
  reply?: FlowReply;
  deal?: FlowDeal;
  meeting?: FlowMeeting;
  task?: FlowTask;
  mailbox?: FlowMailbox;
  moment?: FlowMoment;
}

export interface FlowSummary {
  items: FlowItem[];
  counts: Record<FlowKind, number>;
  generated_at: string;
}

const MIN = 60_000;

/** A meeting's place: imminent beats everything, then the rest of today. */
export function meetingRank(startsAt: string, now: number, needsOutcome: boolean): number {
  if (needsOutcome) return 72;
  const until = new Date(startsAt).getTime() - now;
  if (until <= 30 * MIN) return 100;
  if (until <= 3 * 60 * MIN) return 82;
  return 45;
}

/** A reply's place: lateness first, then what they said, then what is at stake. */
export function replyRank(urgency: ReplyUrgency, intent: string | null, dealValue: number | null): number {
  const base = urgency === 'overdue' ? 88 : urgency === 'due-soon' ? 78 : 62;
  const hot = intent === 'meeting' || intent === 'interested' ? 6 : 0;
  const money = dealValue && dealValue > 0 ? Math.min(5, Math.round(dealValue / 10_000)) : 0;
  return Math.min(99, base + hot + money);
}

export function dealRank(health: DealHealth): number {
  const base = health.grade === 'at_risk' ? 70 : 52;
  // The worse the score, the higher it sits within its band.
  return base + Math.round((100 - health.score) / 20);
}

export function taskRank(overdue: boolean, priority: string): number {
  return (overdue ? 60 : 48) + (priority === 'high' ? 6 : 0);
}

/**
 * A moment's place: below anyone already waiting on an answer, above
 * routine tasks; strong and fresh first, fading by half each week.
 */
export function momentRank(strength: number, occurredAt: string, now: number): number {
  const age = Math.max(0, (now - Date.parse(occurredAt)) / 86_400_000);
  const s = Math.max(1, Math.min(3, strength)) * 0.5 ** (age / 7);
  return Math.round(40 + s * 7);
}

export function sortFlow(items: FlowItem[]): FlowItem[] {
  return [...items].sort((a, b) => b.rank - a.rank || a.key.localeCompare(b.key));
}

/* ─── The brief before a meeting ─────────────────────────────────────── */

export interface MeetingBrief {
  event: {
    id: string;
    title: string;
    starts_at: string;
    ends_at: string | null;
    conferencing_url: string | null;
    location: string | null;
    notes: string | null;
    outcome: string | null;
  };
  person: {
    contact_id: string | null;
    name: string | null;
    email: string | null;
    job_title: string | null;
    company: string | null;
    company_id: string | null;
    linkedin_url: string | null;
  } | null;
  deal: {
    id: string;
    title: string;
    stage: string;
    value: number;
    currency: string;
    expected_close_date: string | null;
    health: DealHealth | null;
  } | null;
  /** Newest first. */
  emails: { direction: 'inbound' | 'outbound'; subject: string | null; snippet: string; at: string; intent: string | null }[];
  /** What they pushed back on - what the call has to answer. */
  objections: { snippet: string; at: string }[];
  previous_meetings: { title: string; at: string; outcome: string | null }[];
  open_tasks: { title: string; due_date: string | null }[];
}

/* ─── While you were away ────────────────────────────────────────────── */

export interface AwaySummary {
  since: string;
  replies: number;
  positive_replies: number;
  meetings_booked: number;
  deals_created: number;
  deals_won: number;
  won_value: number;
  bounces: number;
  campaigns_completed: number;
}
