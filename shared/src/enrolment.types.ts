/* ═══════════════════════════════════════════════════════════════════════
   What actually happened when you added people to a campaign.

   Adding used to answer with two numbers, and one of them was wrong: the
   "added" count included people who were already enrolled, so re-importing
   a list reported the full count and inserted nothing. The other number,
   "skipped", carried no reason at all, so the interface guessed one and
   always guessed the same one.

   A skip is not a failure. Most of them are the product doing its job —
   refusing to email someone twice, honouring an unsubscribe, keeping a
   suppressed address suppressed. But the person who pressed the button is
   owed the reason, and owed the names, because "60 skipped" is where they
   stop trusting the number.
   ═══════════════════════════════════════════════════════════════════════ */

export type EnrolSkipReason =
  /** Already in this campaign. Their progress is untouched. */
  | 'already_enrolled'
  /** In another active campaign on a different lead list. */
  | 'in_other_campaign'
  /** Not a member of the lead list this campaign is bound to. */
  | 'not_in_list'
  /** On the suppression list. */
  | 'suppressed'
  /** Unsubscribed from this account. */
  | 'unsubscribed'
  /** Previously hard-bounced. */
  | 'bounced'
  /** No email address to send to. */
  | 'no_email'
  /** Not this account's contact. */
  | 'not_yours'
  /**
   * Filed in the CRM and in no outreach audience.
   *
   * Contact lists are relationships - customers, live accounts, people who
   * replied. Lead lists are who you are pitching. Somebody who sits only in
   * the former is not cold-email material, and reaching them with a sequence
   * is the mistake this whole separation exists to prevent. Being on a lead
   * list as well is a deliberate act and clears this.
   */
  | 'crm_contact_only'
  /**
   * Mid-negotiation on a live deal.
   *
   * Cold-pitching somebody whose colleague is reading your contract is the
   * kind of mistake a CRM bolted onto an email tool cannot even see. This
   * one owns both, so it can.
   */
  | 'on_open_deal'
  /** A bad address (invalid, no mail server, bounced) and the campaign does not send to red. */
  | 'light_red'
  /** A risky / catch-all address and the campaign does not send to amber. */
  | 'light_amber';

export interface EnrolSkip {
  contact_id: string;
  email: string | null;
  name: string | null;
  reason: EnrolSkipReason;
  /** Which other campaign, which list — whatever makes the reason concrete. */
  detail: string | null;
}

export interface EnrolResult {
  /** Rows actually created. Never counts anyone who was already there. */
  added: number;
  /** Everyone asked for who did not become a new row. */
  skipped: number;
  /** The campaign's enrolment after this call. */
  total: number;
  /** How the skips break down. Only non-zero reasons appear. */
  reasons: Partial<Record<EnrolSkipReason, number>>;
  /**
   * Who was skipped, capped at ENROL_SKIP_SAMPLE. Enough to recognise the
   * pattern without turning a 10,000-contact import into a 10,000-row
   * response.
   */
  skips: EnrolSkip[];
}

/** How many named skips a result carries back. */
export const ENROL_SKIP_SAMPLE = 100;

export const ENROL_SKIP_LABEL: Record<EnrolSkipReason, string> = {
  already_enrolled: 'already in this campaign',
  in_other_campaign: 'in another active campaign',
  not_in_list: 'not in this campaign’s lead list',
  suppressed: 'on your suppression list',
  unsubscribed: 'unsubscribed',
  bounced: 'previously bounced',
  no_email: 'no email address',
  not_yours: 'not in this account',
  on_open_deal: 'already on an open deal',
  light_red: 'bad email address (this campaign does not send to red)',
  light_amber: 'unsure email address (mailbox not confirmed) and this campaign only sends to verified',
  crm_contact_only: 'a CRM contact, not on any lead list',
};

/** Longest first, so the biggest reason leads the sentence. */
export function enrolSkipBreakdown(result: EnrolResult): Array<{ reason: EnrolSkipReason; count: number; label: string }> {
  return (Object.entries(result.reasons) as Array<[EnrolSkipReason, number]>)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => ({ reason, count, label: ENROL_SKIP_LABEL[reason] }));
}

/**
 * One sentence for a toast.
 *
 * "0 added" is worth saying out loud rather than dressing up: a re-import
 * that changes nothing should read as changing nothing.
 */
export function summariseEnrolment(result: EnrolResult): string {
  const parts: string[] = [];
  parts.push(result.added === 0
    ? 'Nobody new added'
    : `${result.added.toLocaleString()} contact${result.added === 1 ? '' : 's'} added`);

  const breakdown = enrolSkipBreakdown(result);
  if (breakdown.length > 0) {
    const top = breakdown.slice(0, 2).map((b) => `${b.count.toLocaleString()} ${b.label}`);
    const rest = breakdown.length - top.length;
    if (rest > 0) top.push(`${breakdown.slice(2).reduce((n, b) => n + b.count, 0).toLocaleString()} other`);
    parts.push(`${result.skipped.toLocaleString()} skipped — ${top.join(', ')}`);
  }
  return parts.join(' · ');
}

/** An empty result, for callers with nothing to do. */
export function emptyEnrolResult(total = 0): EnrolResult {
  return { added: 0, skipped: 0, total, reasons: {}, skips: [] };
}

/**
 * Why a campaign has nobody in it, and the one change that would fix it.
 *
 * The launch used to go ahead regardless: the builder saved, every person
 * it had picked was turned away at the door (most often because the
 * campaign sends to verified addresses only and none of them were), the
 * enrolment result was thrown away, and the server then refused to launch
 * an empty campaign with a sentence that read as "you picked nobody". The
 * person had picked thousands. This says what happened instead, and which
 * lights would let them in.
 */
export interface EmptyAudienceAdvice {
  title: string;
  body: string;
  /** The lights the campaign would need to send to, when widening them is the fix. */
  widenTo: Array<'green' | 'amber' | 'red'> | null;
  /** How many of the turned-away people widening would let in. */
  widenGains: number;
}

export function emptyAudienceAdvice(
  result: EnrolResult,
  lights: Array<'green' | 'amber' | 'red'> | null | undefined,
): EmptyAudienceAdvice | null {
  if (result.total > 0) return null;
  const picked = result.added + result.skipped;
  const breakdown = enrolSkipBreakdown(result);
  const amber = result.reasons.light_amber || 0;
  const current = lights && lights.length > 0 ? lights : ['green' as const];

  if (picked === 0 || breakdown.length === 0) {
    return {
      title: 'Nobody is in this campaign yet',
      body: 'Add people on the Audience step, then launch.',
      widenTo: null,
      widenGains: 0,
    };
  }

  const why = breakdown
    .slice(0, 3)
    .map((b) => `${b.count.toLocaleString()} ${b.label}`)
    .join('; ');
  const who = `${picked.toLocaleString()} ${picked === 1 ? 'person was' : 'people were'}`;

  if (amber > 0 && !current.includes('amber')) {
    const widenTo = (['green', 'amber', 'red'] as const).filter((l) => l === 'amber' || current.includes(l));
    return {
      title: 'Nobody could be added, so nothing would send',
      body: `All ${who} left out (${why}). This campaign only emails verified addresses, and `
        + `${amber.toLocaleString()} of them are "unsure": the domain takes mail but the mailbox itself `
        + 'was not confirmed. Include Unsure to send to them, or verify them first.',
      widenTo: [...widenTo],
      widenGains: amber,
    };
  }

  return {
    title: 'Nobody could be added, so nothing would send',
    body: `All ${who} left out (${why}).`,
    widenTo: null,
    widenGains: 0,
  };
}

/** What the server says when asked to launch a campaign nobody is enrolled in. */
export function emptyCampaignLaunchMessage(lights: Array<'green' | 'amber' | 'red'> | null | undefined): string {
  const greenOnly = Array.isArray(lights) && lights.length === 1 && lights[0] === 'green';
  return greenOnly
    ? 'Nobody is enrolled in this campaign, so there is no one to send to. This campaign only emails verified '
      + 'addresses, and anyone you picked whose address is not verified was left out. Open the campaign, include '
      + 'Unsure addresses (or verify them), and add the people again.'
    : 'Nobody is enrolled in this campaign, so there is no one to send to. Add people to it, then launch.';
}
