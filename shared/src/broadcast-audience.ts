/* ═══════════════════════════════════════════════════════════════════════
   Who a broadcast goes to.

   A group is picked from four questions: what they pay, when they joined,
   how lately they were here, and how far they have got. Several answers
   to one question widen the group (paying OR on a trial); answers to
   different questions narrow it (paying AND quiet for a month). That is
   the whole rule, and it is what lets "free accounts that joined this
   week and have not connected a mailbox" be three clicks.

   The choice is stored as the ids joined with "+", in the order below, so
   the broadcasts sent before there were four questions ("everyone",
   "paying", "lapsed") still read as what they were.
   ═══════════════════════════════════════════════════════════════════════ */

import type { AdminBroadcastAudience } from './admin.types.js';

/** What is known about one account, worked out by the server. */
export interface AudienceFacts {
  plan: string;
  status: string;
  trialEndsAt: string | null;
  createdAt: string | null;
  /** The latest of: signed in, sent email. */
  lastActiveAt: string | null;
  mailboxes: number;
  campaigns: number;
  /** Campaigns that got past being a draft. */
  launched: number;
  /** Sent campaign email this month or last. */
  sending: boolean;
}

export type AudienceQuestion = 'plan' | 'joined' | 'activity' | 'progress';

export interface AudienceSegment {
  id: string;
  question: AudienceQuestion;
  label: string;
  hint: string;
  /** The group inside a sentence: "goes to ...". */
  says: string;
  test: (f: AudienceFacts, now: number) => boolean;
}

export const AUDIENCE_QUESTIONS: Array<{ id: AudienceQuestion; label: string }> = [
  { id: 'plan', label: 'Plan' },
  { id: 'joined', label: 'Joined' },
  { id: 'activity', label: 'Activity' },
  { id: 'progress', label: 'Progress' },
];

const DAY = 86_400_000;
const at = (iso: string | null) => (iso ? Date.parse(iso) : NaN);
/** NaN (never, or unknown) is within nothing. */
const within = (iso: string | null, days: number, now: number) => now - at(iso) <= days * DAY;

const isPaying = (f: AudienceFacts) => f.plan === 'lifetime' || (f.status === 'active' && f.plan !== 'free' && f.plan !== 'trial');
const trialEnd = (f: AudienceFacts) => at(f.trialEndsAt);
const onTrial = (f: AudienceFacts, now: number) => f.plan !== 'lifetime' && f.status === 'trialing' && !(trialEnd(f) < now);
const pays = (plan: string) => (f: AudienceFacts) => f.plan === plan && f.status === 'active';
const failing = (f: AudienceFacts) => f.plan !== 'lifetime' && (f.status === 'past_due' || f.status === 'unpaid');
const cancelled = (f: AudienceFacts) => f.plan !== 'lifetime' && f.status === 'canceled';
/** Quiet since they joined counts from the day they joined. */
const quiet = (f: AudienceFacts, days: number, now: number) => {
  const last = Number.isFinite(at(f.lastActiveAt)) ? at(f.lastActiveAt) : at(f.createdAt);
  return now - last > days * DAY;
};

export const AUDIENCE_SEGMENTS: AudienceSegment[] = [
  { id: 'paying', question: 'plan', label: 'Paying', hint: 'Active paid subscriptions and lifetime', says: 'paying accounts', test: isPaying },
  { id: 'starter', question: 'plan', label: 'Starter', hint: 'Paying for Starter', says: 'Starter accounts', test: pays('starter') },
  { id: 'growth', question: 'plan', label: 'Growth', hint: 'Paying for Growth', says: 'Growth accounts', test: pays('growth') },
  { id: 'scale', question: 'plan', label: 'Scale', hint: 'Paying for Scale', says: 'Scale accounts', test: pays('scale') },
  { id: 'lifetime', question: 'plan', label: 'Lifetime', hint: 'Given lifetime access', says: 'lifetime accounts', test: (f) => f.plan === 'lifetime' },
  { id: 'trialing', question: 'plan', label: 'On a trial', hint: 'In their free trial now', says: 'accounts on a trial', test: onTrial },
  { id: 'trial_ending', question: 'plan', label: 'Trial ending', hint: 'Trial ends in the next 3 days', says: 'accounts whose trial ends within 3 days', test: (f, now) => onTrial(f, now) && trialEnd(f) - now <= 3 * DAY },
  { id: 'trial_ended', question: 'plan', label: 'Trial ended', hint: 'Had a trial and is not paying now', says: 'accounts whose trial ended without paying', test: (f, now) => !isPaying(f) && trialEnd(f) < now },
  { id: 'free', question: 'plan', label: 'Free', hint: 'On the Free plan', says: 'free accounts', test: (f) => f.plan !== 'lifetime' && f.status !== 'trialing' && (f.status === 'free' || f.plan === 'free') },
  { id: 'past_due', question: 'plan', label: 'Payment failing', hint: 'Stripe is retrying their card', says: 'accounts with a failing payment', test: failing },
  { id: 'cancelled', question: 'plan', label: 'Cancelled', hint: 'Ended their subscription', says: 'cancelled accounts', test: cancelled },
  { id: 'lapsed', question: 'plan', label: 'Lapsed', hint: 'Cancelled, or a payment is failing', says: 'lapsed accounts', test: (f) => failing(f) || cancelled(f) },

  { id: 'new_7', question: 'joined', label: 'This week', hint: 'Signed up in the last 7 days', says: 'joined in the last 7 days', test: (f, now) => within(f.createdAt, 7, now) },
  { id: 'new_30', question: 'joined', label: 'This month', hint: 'Signed up in the last 30 days', says: 'joined in the last 30 days', test: (f, now) => within(f.createdAt, 30, now) },
  { id: 'old_90', question: 'joined', label: 'Over 3 months ago', hint: 'Signed up more than 90 days ago', says: 'joined over 3 months ago', test: (f, now) => now - at(f.createdAt) > 90 * DAY },

  { id: 'active_7', question: 'activity', label: 'Active this week', hint: 'Signed in or sent email in the last 7 days', says: 'active in the last 7 days', test: (f, now) => within(f.lastActiveAt, 7, now) },
  { id: 'active_30', question: 'activity', label: 'Active this month', hint: 'Signed in or sent email in the last 30 days', says: 'active in the last 30 days', test: (f, now) => within(f.lastActiveAt, 30, now) },
  { id: 'quiet_14', question: 'activity', label: 'Quiet 2 weeks', hint: 'No sign-in and no email sent for 14 days', says: 'quiet for over 2 weeks', test: (f, now) => quiet(f, 14, now) },
  { id: 'quiet_30', question: 'activity', label: 'Quiet a month', hint: 'No sign-in and no email sent for 30 days', says: 'quiet for over a month', test: (f, now) => quiet(f, 30, now) },
  { id: 'quiet_90', question: 'activity', label: 'Quiet 3 months', hint: 'No sign-in and no email sent for 90 days', says: 'quiet for over 3 months', test: (f, now) => quiet(f, 90, now) },

  { id: 'no_mailbox', question: 'progress', label: 'No mailbox yet', hint: 'Has not connected a mailbox', says: 'no mailbox connected', test: (f) => f.mailboxes === 0 },
  { id: 'no_campaign', question: 'progress', label: 'No campaign yet', hint: 'Connected a mailbox, never made a campaign', says: 'a mailbox but no campaign', test: (f) => f.mailboxes > 0 && f.campaigns === 0 },
  { id: 'not_launched', question: 'progress', label: 'Never launched', hint: 'Made a campaign, never launched one', says: 'a campaign they never launched', test: (f) => f.campaigns > 0 && f.launched === 0 },
  { id: 'sending', question: 'progress', label: 'Sending now', hint: 'Sent campaign email this month or last', says: 'sending campaigns now', test: (f) => f.sending },
  { id: 'stopped', question: 'progress', label: 'Stopped sending', hint: 'Launched before, nothing sent this month or last', says: 'launched before but not sending now', test: (f) => f.launched > 0 && !f.sending },
];

const BY_ID = new Map(AUDIENCE_SEGMENTS.map((s) => [s.id, s]));

/** The segments a stored choice names, or null if it names one that does not exist. */
export function parseAudience(audience: unknown): string[] | null {
  const text = String(audience ?? '').trim();
  if (!text || text === 'everyone') return [];
  const ids = text.split('+');
  return ids.every((id) => BY_ID.has(id)) ? ids : null;
}

/** Segment ids as one stored choice, always in the same order. */
export function audienceOf(ids: Iterable<string>): AdminBroadcastAudience {
  const want = new Set(ids);
  return AUDIENCE_SEGMENTS.filter((s) => want.has(s.id)).map((s) => s.id).join('+') || 'everyone';
}

/** Whether an account is in the group. An unreadable group has nobody in it. */
export function inAudience(audience: unknown, facts: AudienceFacts, now = Date.now()): boolean {
  const ids = parseAudience(audience);
  if (!ids) return false;
  return AUDIENCE_QUESTIONS.every((q) => {
    const chosen = ids.map((id) => BY_ID.get(id)!).filter((s) => s.question === q.id);
    return chosen.length === 0 || chosen.some((s) => s.test(facts, now));
  });
}

const either = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`);

/** The group as it reads inside a sentence: "free accounts, joined in the last 7 days, with no mailbox connected". */
export function audienceSays(audience: unknown): string {
  const ids = parseAudience(audience);
  if (!ids) return 'a group that no longer exists';
  if (!ids.length) return 'everyone';
  const of = (q: AudienceQuestion) => either(ids.map((id) => BY_ID.get(id)!).filter((s) => s.question === q).map((s) => s.says));
  return [of('plan') || 'accounts', of('joined'), of('activity'), of('progress')].filter(Boolean).join(', ');
}
