import { forAccount } from './ai-usage.service.js';
import { supabaseAdmin } from '../config/supabase.js';
import { textToParagraphs } from '../utils/html.js';
import { SaraIntent, SaraAction, SaraStatus, plural } from '@lemlist/shared';
import type { SaraClassificationResult, SaraQueueStats } from '@lemlist/shared';
import { fireEvent } from './webhook.service.js';
import { suppressionService } from './suppression.service.js';
import { billingService } from './billing.service.js';
import { crmService } from './crm.service.js';
import { settingsService } from './settings.service.js';
import { startOfDayInTimezone } from '../utils/timezone.js';
import { AppError } from '../middleware/error.middleware.js';
import { checkAndAutoCompleteCampaign } from './sequence.service.js';
import { inboxService, replyMailboxFor } from './inbox.service.js';
import { defaultBookingLinkUrl } from './booking.service.js';
import { pauseColleaguesAfterReply } from './account-pause.service.js';
import { stripQuoted, htmlToText, NON_PERSON_KINDS } from '../utils/mail-kind.js';
import { readReply, aiAvailable } from './ai.service.js';
import { reinstateAfterAutoReply } from './absence.service.js';
import { relayConversation } from './relay-context.service.js';
import { promoteFromReply } from './lifecycle.service.js';

/**
 * Relay → CRM: when a reply is classified as interested/meeting, create a
 * qualified deal (plus a high-priority follow-up task) linked to the lead —
 * the pipeline fills itself from the inbox. Users can switch this off with
 * the `crm_auto_deals` setting; failures never break classification.
 */
async function maybeCreateDealFromReply(message: any, result: SaraClassificationResult): Promise<void> {
  try {
    if (result.intent !== SaraIntent.Interested && result.intent !== SaraIntent.Meeting) return;
    if (result.confidence < 0.6) return;
    const userId: string | undefined = message.user_id;
    if (!userId) return;

    // Opt-out toggle — default is ON (undefined column counts as enabled).
    const settings = await settingsService.get(userId);
    if ((settings as any).crm_auto_deals === false) return;

    const email = String(message.contacts?.email || message.from_email || '').trim().toLowerCase();
    if (!email) return;

    // Never stack a second auto-deal on a lead that already has an open one.
    let dupQuery = supabaseAdmin
      .from('deals')
      .select('id, stage')
      .eq('user_id', userId)
      .not('stage', 'in', '(won,lost)');
    dupQuery = message.contact_id
      ? dupQuery.or(`contact_id.eq.${message.contact_id},contact_email.eq."${email.replace(/"/g, '')}"`)
      : dupQuery.eq('contact_email', email);
    const { data: openDeals } = await dupQuery.limit(1);
    if (openDeals && openDeals.length > 0) return;

    const name = [message.contacts?.first_name, message.contacts?.last_name].filter(Boolean).join(' ') || null;
    const meeting = result.intent === SaraIntent.Meeting;
    const deal = await crmService.createDeal(userId, {
      title: `${name || email} — ${meeting ? 'meeting requested' : 'inbound interest'}`,
      stage: 'qualified',
      contact_id: message.contact_id || undefined,
      contact_email: email,
      contact_name: name,
      company: message.contacts?.company || null,
      notes: `Auto-created by Relay — reply classified as "${result.intent}" (${Math.round(result.confidence * 100)}% confidence).\nSubject: ${message.subject || '(no subject)'}\n\nYou can turn this off in Settings → Relay → Auto-create CRM deals.`,
    });

    await crmService.createTask(userId, {
      title: meeting ? `Book the meeting with ${name || email}` : `Reply to ${name || email} while it's hot`,
      priority: 'high',
      due_date: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      contact_name: name || email,
      deal_id: deal?.id || null,
    });

    fireEvent(userId, 'sara.intent_classified', {
      message_id: message.id,
      auto_deal_created: true,
      deal_id: deal?.id,
      intent: result.intent,
    }).catch(() => {});
  } catch (err: any) {
    console.error('[Relay] Auto-deal creation failed (classification unaffected):', err?.message || err);
  }
}

/**
 * A yes from one person at a company holds the cold sequences still running
 * to their colleagues (see account-pause.service). On by default, switchable
 * in Settings; never breaks classification.
 */
async function maybePauseCompany(message: any, result: SaraClassificationResult): Promise<void> {
  if (result.intent !== SaraIntent.Interested && result.intent !== SaraIntent.Meeting) return;
  if (result.confidence < 0.6 || !message.user_id) return;
  const email = String(message.contacts?.email || message.from_email || '').trim().toLowerCase();
  if (!email) return;
  try {
    const settings = await settingsService.get(message.user_id);
    if ((settings as any).pause_company_on_reply === false) return;
  } catch { return; }
  const name = [message.contacts?.first_name, message.contacts?.last_name].filter(Boolean).join(' ') || null;
  await pauseColleaguesAfterReply({
    userId: message.user_id,
    replierEmail: email,
    replierContactId: message.contact_id,
    replierName: name,
    intent: result.intent,
  });
}

/**
 * Relay - the Sincerely reply agent
 * Classifies reply intent and drafts context-aware responses.
 */

// Intent classification patterns (keyword/phrase-based)
const INTENT_PATTERNS: {
  intent: SaraIntent;
  patterns: RegExp[];
  weight: number;
}[] = [
  {
    intent: SaraIntent.OutOfOffice,
    patterns: [
      /out of (the )?office/i,
      /\bon (vacation|annual leave|leave|holiday|pto)\b/i,
      /\bauto.?reply\b/i,
      /\bautomatic reply\b/i,
      /\bI will (be )?return(ing)? on\b/i,
      /\bcurrently (away|unavailable|travell?ing)\b/i,
      /\blimited access to (my )?e-?mail\b/i,
      /\baway from (the office|my desk|email)\b/i,
    ],
    weight: 0.95,
  },
  {
    intent: SaraIntent.Unsubscribe,
    patterns: [
      // Only the person asking. The bare word "unsubscribe" is in the footer
      // of nearly every bulk email - and of your own campaigns, which a real
      // reply quotes - so it only counts as a request when it is the reply.
      /^\W*(please\s+)?unsubscribe(\s+me)?\W*$/i,
      /\b(please )?unsubscribe me\b/i,
      /\b(remove|delete) me from (your|this|the)\b/i,
      /\bremove me\b/i,
      /\bstop (emailing|contacting|sending|messaging) (me|us)\b/i,
      /\btake (me|us) off\b/i,
      /\bdon'?t (contact|email|message) (me|us)\b/i,
      /\bdo not (contact|email) (me|us)\b/i,
      /\bleave me alone\b/i,
      /\b(this is|stop) spam(ming)?\b/i,
    ],
    weight: 0.9,
  },
  {
    intent: SaraIntent.Bounce,
    patterns: [
      /\bmail(box)? (is )?full\b/i,
      /\bundeliverable\b/i,
      /\bno such user\b/i,
      /\baddress (rejected|not found)\b/i,
      /\bpermanent failure\b/i,
      /\bmailer.?daemon\b/i,
      /\b550\b.*\breject/i,
      /\buser unknown\b/i,
    ],
    weight: 0.95,
  },
  {
    intent: SaraIntent.Meeting,
    patterns: [
      /\b(schedule|book|set up) a (call|meeting|demo|chat)\b/i,
      /\blet'?s (talk|meet|chat|connect|hop on)\b/i,
      /\bwhat time(s)? (work|are you|do you)\b/i,
      /\bsend (me )?(your |a )?(calendar|availability|calendly)\b/i,
      /\bfree (this|next) (week|monday|tuesday|wednesday|thursday|friday)\b/i,
      /\bwould love to (chat|talk|discuss|meet|connect)\b/i,
      /\b(I'?m|I am|we'?re|we are) available (for|to) (a )?(call|chat|meet)/i,
    ],
    weight: 0.85,
  },
  {
    intent: SaraIntent.Interested,
    patterns: [
      /\binterested\b/i,
      /\btell me more\b/i,
      /\bsound(s)? (good|great|interesting)\b/i,
      /\bI'?d (like|love) to (learn|know|hear|see)\b/i,
      /\bsend (me )?(more )?info/i,
      /\bwhat (are|is) (your|the) pricing\b/i,
      /\bhow (does|do) (it|you|this) work\b/i,
      /\bcan you (show|send|share)\b/i,
      /\byes,? please\b/i,
      /\blooks? (good|great|promising|interesting)\b/i,
    ],
    weight: 0.8,
  },
  {
    intent: SaraIntent.Objection,
    patterns: [
      /\bnot (a good|the right) (time|fit)\b/i,
      /\balready (have|use|using)\b/i,
      /\bwe'?re (good|set|covered|all set)\b/i,
      /\bnot (looking|searching|in the market)\b/i,
      /\bno (budget|bandwidth|capacity)\b/i,
      /\btoo (expensive|busy)\b/i,
      /\bmaybe (later|next)\b/i,
      /\bnot (right )?now\b/i,
      /\bwe (don't|do not) need\b/i,
    ],
    weight: 0.75,
  },
  {
    intent: SaraIntent.NotNow,
    patterns: [
      /\b(reach out|follow up|check back) (in|next|later)\b/i,
      /\b(try|contact) (me )?(again )?(in|next)\b/i,
      /\bnot (the right|a good) time\b/i,
      /\bbusy (right now|at the moment|this quarter)\b/i,
      /\bping me (in|next|later)\b/i,
      /\bQ[1-4]\b.*\b(better|good)\b/i,
    ],
    weight: 0.7,
  },
];

// Draft reply templates by intent: what Relay writes when no model is
// available (no key, or the free tier's daily cap is spent). Plain, short
// and specific about the next step, held to the same writing standard as the
// model's drafts: no exclamation marks, no "thanks for your interest".
const REPLY_TEMPLATES: Record<SaraIntent, string | null> = {
  [SaraIntent.Interested]: `Hi {{first_name}},

Good to hear from you. Happy to answer anything you asked above in detail.

Would a 15-minute call this week be easiest, or would you rather I send a short write-up first?`,

  [SaraIntent.Meeting]: `Hi {{first_name}},

Sounds good. Here's my calendar, pick whatever suits: [CALENDAR_LINK]

Speak soon.`,

  [SaraIntent.Objection]: `Hi {{first_name}},

Understood, and thanks for saying so plainly.

If that changes, you know where I am. Would it be useful if I checked back in six months, or is it a firm no?`,

  [SaraIntent.NotNow]: `Hi {{first_name}},

Makes sense. When would be a better time to pick this up? I'll make a note and come back to you then.`,

  [SaraIntent.Unsubscribe]: null, // No reply needed - auto-unsubscribe
  [SaraIntent.OutOfOffice]: null, // No reply needed - wait
  [SaraIntent.Bounce]: null, // No reply possible
  [SaraIntent.Other]: null, // Needs human review
};

// Map intents to recommended actions
const INTENT_ACTIONS: Record<SaraIntent, SaraAction> = {
  [SaraIntent.Interested]: SaraAction.Reply,
  [SaraIntent.Meeting]: SaraAction.Reply,
  [SaraIntent.Objection]: SaraAction.Reply,
  [SaraIntent.NotNow]: SaraAction.Reply,
  [SaraIntent.Unsubscribe]: SaraAction.Unsubscribe,
  [SaraIntent.OutOfOffice]: SaraAction.Archive,
  [SaraIntent.Bounce]: SaraAction.StopSequence,
  [SaraIntent.Other]: SaraAction.Escalate,
};

/**
 * Classify the intent of a reply message.
 */
export function classifyReply(
  subject: string,
  bodyText: string,
  contactData?: { first_name?: string; company?: string }
): SaraClassificationResult {
  // Only what they wrote. The quoted history below a reply is your own
  // email, and matching it reads your campaign back to you.
  const fresh = stripQuoted(bodyText || '').text;
  // "Re: <your subject>" is your words too; a fresh subject is theirs.
  const ownSubject = /^\s*(re|aw|sv|fw|fwd|tr)\s*:/i.test(subject || '');
  const fullText = `${ownSubject ? '' : subject || ''} ${fresh}`;
  let bestMatch: { intent: SaraIntent; confidence: number; matchCount: number } | null = null;

  for (const rule of INTENT_PATTERNS) {
    let matchCount = 0;
    for (const pattern of rule.patterns) {
      if (pattern.test(fullText)) {
        matchCount++;
      }
    }

    if (matchCount > 0) {
      // A single matching pattern already earns the rule's base confidence
      // (that's what "weight" means); extra corroborating matches add a
      // small bonus. Scaling by matchCount/patterns.length instead would make
      // the base weight nearly unreachable for real replies, since it forces
      // every pattern in the list to match at once.
      const confidence = Math.min(rule.weight + (matchCount - 1) * 0.03, 0.99);

      if (!bestMatch || confidence > bestMatch.confidence) {
        bestMatch = { intent: rule.intent, confidence, matchCount };
      }
    }
  }

  // Default to "other" if no patterns matched
  const intent = bestMatch?.intent ?? SaraIntent.Other;
  const confidence = bestMatch?.confidence ?? 0.3;
  const action = INTENT_ACTIONS[intent];

  // Generate draft reply with merge tag interpolation. Always filled: with
  // no contact on record the tags used to go out literally ("Hi {{first_name}},").
  let draftReply = REPLY_TEMPLATES[intent];
  if (draftReply) {
    draftReply = draftReply
      .replace(/\{\{first_name\}\}/g, () => contactData?.first_name || 'there')
      .replace(/\{\{company\}\}/g, () => contactData?.company || 'your team');
  }

  const reasoning = bestMatch
    ? `Matched ${plural(bestMatch.matchCount, 'pattern')} for "${intent}" with ${(confidence * 100).toFixed(0)}% confidence`
    : 'No strong patterns detected - flagged for human review';

  return { intent, confidence, action, draft_reply: draftReply ?? null, reasoning };
}

/**
 * Process a new reply through Relay classification pipeline.
 *
 * `requestingUserId` is passed only when called from an authenticated HTTP
 * request (the sara.controller `classify` route) to verify the caller owns
 * this message. Internal callers (inbox worker, right after inserting their
 * own message) omit it since the message is already known to be theirs.
 */
const CALENDAR_PLACEHOLDER = '[CALENDAR_LINK]';

/**
 * Put the account's real booking link where the meeting draft asks for one.
 *
 * The template carried a literal "[CALENDAR_LINK]", and approving the draft
 * sent it exactly like that - a prospect who had just said "happy to talk"
 * received a reply with a bracketed placeholder where the link should be.
 * An account with a live booking page gets its address; one without gets a
 * sentence that asks for times instead of pointing at nothing.
 */
async function fillCalendarLink(text: string, userId: string | null | undefined): Promise<string> {
  if (!text.includes(CALENDAR_PLACEHOLDER)) return text;
  const link = userId ? await defaultBookingLinkUrl(userId).catch(() => null) : null;
  if (link) return text.split(CALENDAR_PLACEHOLDER).join(link);
  return text
    .replace(/[^\n]*\[CALENDAR_LINK\][^\n]*/g, 'What times work best for you this week? I will send over an invite.')
    .trim();
}

/**
 * What a reply means: Claude when it is configured, the keyword rules when
 * it is not or does not answer. Either way only the new part of the reply
 * is read - the quoted history is your own email.
 */
async function relayRead(message: any): Promise<SaraClassificationResult> {
  const body = message.body_text || htmlToText(message.body_html || '');
  const fresh = stripQuoted(body).text;
  const contactData = message.contacts
    ? { first_name: message.contacts.first_name, company: message.contacts.company }
    : undefined;

  if (aiAvailable() && fresh) {
    const [settings, conversation, campaign, account, bookingLink] = await Promise.all([
      message.user_id ? settingsService.get(message.user_id).catch(() => null) : null,
      relayConversation(message).catch(() => ({ transcript: '', hasOurOutreach: false })),
      message.campaign_id
        ? supabaseAdmin.from('campaigns').select('name').eq('id', message.campaign_id).maybeSingle().then((r) => r.data?.name ?? null)
        : null,
      message.smtp_account_id
        ? supabaseAdmin.from('smtp_accounts').select('from_name, label').eq('id', message.smtp_account_id).maybeSingle().then((r) => r.data)
        : null,
      message.user_id ? defaultBookingLinkUrl(message.user_id).catch(() => null) : null,
    ]);
    const senderFirst = String((account as any)?.from_name || (account as any)?.label || '').trim().split(/\s+/)[0] || null;
    const read = await forAccount(message.user_id, () => readReply({
      subject: message.subject || '',
      freshText: fresh,
      history: conversation.transcript,
      hasOurOutreach: conversation.hasOurOutreach,
      contact: message.contacts ? { first_name: message.contacts.first_name, company: message.contacts.company } : null,
      campaign,
      offer: (settings as any)?.relay_offer || '',
      tone: (settings as any)?.relay_tone || 'friendly',
      senderFirstName: senderFirst,
      hasBookingLink: !!bookingLink,
    }));
    if (read) {
      const intent = read.intent as SaraIntent;
      return {
        intent,
        confidence: read.confidence,
        action: INTENT_ACTIONS[intent],
        draft_reply: read.needs_reply && read.draft ? read.draft : null,
        reasoning: read.summary,
        summary: read.summary,
        next_step: read.next_step,
        engine: 'ai',
      };
    }
  }

  const ruled = classifyReply(message.subject || '', body, contactData);
  return { ...ruled, summary: null, next_step: RULE_NEXT_STEP[ruled.intent as SaraIntent] ?? null, engine: 'rules' };
}

const RULE_NEXT_STEP: Partial<Record<SaraIntent, string>> = {
  [SaraIntent.Interested]: 'Answer their question and suggest a call.',
  [SaraIntent.Meeting]: 'Send your booking link or two times.',
  [SaraIntent.Objection]: 'Acknowledge it; ask one question or let it rest.',
  [SaraIntent.NotNow]: 'Set a follow-up for later.',
  [SaraIntent.Unsubscribe]: 'Stop emailing them.',
  [SaraIntent.OutOfOffice]: 'Wait until they are back.',
  [SaraIntent.Bounce]: 'Check the address; it did not deliver.',
};

/**
 * A person's reply has been read: move them from Prospects to Contacts if
 * the account's rule says this reply is enough (services/lifecycle). Never
 * for mail the inbox already knows is a machine. Never throws.
 */
async function promoteAfterRead(message: any, intent: string | null | undefined): Promise<void> {
  if (!message?.user_id || !message.contact_id) return;
  if (message.direction !== 'inbound' || message.auto_reply_kind) return;
  if (message.mail_kind && message.mail_kind !== 'person') return;
  await promoteFromReply(message.user_id, message.contact_id, { intent, fromEmail: message.from_email })
    .catch(() => 0);
}

export async function processReply(messageId: string, requestingUserId?: string): Promise<SaraClassificationResult> {
  // Fetch the message with context
  const { data: message, error: msgError } = await supabaseAdmin
    .from('inbox_messages')
    .select('*, contacts(first_name, last_name, company, email)')
    .eq('id', messageId)
    .single();

  if (msgError) throw new Error(`Failed to fetch message: ${msgError.message}`);
  if (!message) throw new Error('Message not found');
  if (requestingUserId && message.user_id !== requestingUserId) {
    throw new AppError('Message not found', 404);
  }

  // Already handled: re-classifying would put a sent or dismissed reply back
  // in the review queue, where approving it again emails the prospect twice.
  if (requestingUserId && (message.sara_status === SaraStatus.Sent
    || message.sara_status === SaraStatus.Approved
    || message.sara_status === SaraStatus.Dismissed)) {
    return {
      intent: (message.sara_intent as SaraIntent) ?? SaraIntent.Other,
      confidence: message.sara_confidence ?? 0,
      action: message.sara_action ?? 'none',
      draft_reply: message.sara_draft_reply ?? null,
      reasoning: 'Already handled - not re-classified.',
    };
  }

  // Relay is a paid feature — skip classification/auto-actions when not included.
  if (message.user_id && !(await billingService.hasFeature(message.user_id, 'sara'))) {
    // No Relay read, so the rules read it for the Prospects -> Contacts move.
    await promoteAfterRead(message, classifyReply(message.subject || '', message.body_text || htmlToText(message.body_html || '')).intent);
    return {
      intent: SaraIntent.Other,
      confidence: 0,
      action: 'none',
      draft_reply: null,
      reasoning: 'Relay is not included in the current plan.',
    };
  }

  // Mail is not a reply. A newsletter, a receipt or a GitHub notification
  // has nobody to answer and nothing to decide, and the auto-actions below
  // (unsubscribe, open a deal, pause the company) must never fire on one.
  if (message.mail_kind && NON_PERSON_KINDS.includes(message.mail_kind)) {
    return {
      intent: SaraIntent.Other,
      confidence: 0,
      action: 'none',
      draft_reply: null,
      reasoning: 'Not a person - Relay only reads replies from people.',
    };
  }

  const result = await relayRead(message);
  if (result.draft_reply) {
    result.draft_reply = await fillCalendarLink(result.draft_reply, message.user_id);
  }

  // Store classification. The summary columns arrive with migration 076;
  // before it, the classification itself must still be saved.
  const base = {
    sara_intent: result.intent,
    sara_confidence: result.confidence,
    sara_action: result.action,
    sara_draft_reply: result.draft_reply,
    sara_status: SaraStatus.PendingReview,
  };
  const { error: storeErr } = await supabaseAdmin
    .from('inbox_messages')
    .update({ ...base, relay_summary: result.summary ?? null, relay_next_step: result.next_step ?? null, relay_engine: result.engine ?? 'rules' })
    .eq('id', messageId);
  if (storeErr && /relay_/.test(storeErr.message)) {
    await supabaseAdmin.from('inbox_messages').update(base).eq('id', messageId);
  }

  await promoteAfterRead(message, result.intent);

  // Fire webhook for classification
  if (message.user_id) {
    fireEvent(message.user_id, 'sara.intent_classified', {
      message_id: messageId,
      intent: result.intent,
      confidence: result.confidence,
      action: result.action,
      contact_id: message.contact_id,
    }).catch(() => {});
  }

  // An out-of-office the headers did not give away was taken for a reply
  // and stopped the sequence; put it back and hold it instead.
  if (result.intent === SaraIntent.OutOfOffice && result.confidence >= 0.8 && message.user_id) {
    await reinstateAfterAutoReply(message.user_id, message);
  }

  // Positive intent → fill the CRM pipeline automatically (user-toggleable).
  await maybeCreateDealFromReply(message, result);
  await maybePauseCompany(message, result);

  // Auto-execute for high-confidence unsubscribe/bounce — gated by the user's
  // Relay settings (Settings → Relay), which were previously stored/exposed in
  // the UI but never actually consulted here. Only fetch settings when the
  // intent could actually trigger auto-execute, to avoid an extra lookup on
  // every single classified reply.
  // Acting on its own is only safe when the reply is short enough to be
  // unambiguous. A long email that mentions stopping is for a person to read.
  const freshLength = stripQuoted(message.body_text || htmlToText(message.body_html || '')).text.length;
  const isAutoExecutableIntent =
    (result.intent === SaraIntent.Unsubscribe || result.intent === SaraIntent.Bounce) && !!message.contact_id
    && (result.intent === SaraIntent.Bounce || freshLength <= 400);
  const saraSettings = isAutoExecutableIntent && message.user_id ? await settingsService.get(message.user_id) : null;
  const autoExecuteEnabled = saraSettings ? (saraSettings as any).sara_auto_execute !== false : true;
  const threshold = saraSettings && typeof (saraSettings as any).sara_confidence_threshold === 'number'
    ? (saraSettings as any).sara_confidence_threshold / 100
    : 0.9;
  const autoUnsubscribeEnabled = saraSettings ? (saraSettings as any).sara_auto_unsubscribe !== false : true;
  const autoBounceEnabled = saraSettings ? (saraSettings as any).sara_auto_bounce !== false : true;

  if (
    isAutoExecutableIntent &&
    autoExecuteEnabled &&
    ((result.intent === SaraIntent.Unsubscribe && autoUnsubscribeEnabled) ||
      (result.intent === SaraIntent.Bounce && autoBounceEnabled)) &&
    result.confidence >= threshold
  ) {
    if (result.intent === SaraIntent.Unsubscribe) {
      await supabaseAdmin
        .from('contacts')
        .update({ is_unsubscribed: true })
        .eq('id', message.contact_id);
      // Add to global suppression list so future campaigns skip this contact
      const contactEmail = message.contacts?.email;
      if (message.user_id && contactEmail) {
        suppressionService.add(message.user_id, contactEmail, 'unsubscribed').catch(() => {});
        fireEvent(message.user_id, 'lead.unsubscribed', { contact_id: message.contact_id, source: 'sara_auto' }).catch(() => {});
      }
    }
    if (result.intent === SaraIntent.Bounce) {
      await supabaseAdmin
        .from('contacts')
        .update({ is_bounced: true })
        .eq('id', message.contact_id);
      const contactEmail = message.contacts?.email;
      if (message.user_id && contactEmail) {
        suppressionService.add(message.user_id, contactEmail, 'bounced').catch(() => {});
        fireEvent(message.user_id, 'email.bounced', { contact_id: message.contact_id, source: 'sara_auto' }).catch(() => {});
      }
    }
    // Stop campaign sequence
    if (message.campaign_contact_id) {
      const { data: stoppedCc } = await supabaseAdmin
        .from('campaign_contacts')
        .update({
          status: result.intent === SaraIntent.Unsubscribe ? 'unsubscribed' : 'bounced',
          completed_at: new Date().toISOString(),
        })
        .eq('id', message.campaign_contact_id)
        .select('campaign_id')
        .single();
      // A terminal contact status can leave a campaign with nothing left to
      // send — same follow-up every other terminal-status path in the
      // codebase makes, so the campaign flips to "completed" instead of
      // sitting in "running" forever.
      if (stoppedCc?.campaign_id) {
        checkAndAutoCompleteCampaign(stoppedCc.campaign_id).catch(() => {});
      }
    }
    // Mark as approved so it no longer appears in the pending review queue
    await supabaseAdmin
      .from('inbox_messages')
      .update({
        sara_status: SaraStatus.Approved,
        sara_reviewed_at: new Date().toISOString(),
      })
      .eq('id', messageId);
  }

  return result;
}

/**
 * Approve a Relay draft reply for sending.
 */
export async function approveReply(
  messageId: string,
  userId: string,
  editedReply?: string,
  smtpAccountId?: string | null,
): Promise<void> {
  const { data: message, error: fetchError } = await supabaseAdmin
    .from('inbox_messages')
    .select('sara_draft_reply, sara_status, smtp_account_id, direction, to_email')
    .eq('id', messageId)
    .eq('user_id', userId)
    .maybeSingle();
  if (fetchError) throw new AppError(fetchError.message, 500);
  if (!message) throw new AppError('Message not found', 404);

  // Drafts saved before the link was filled in at classification still
  // carry the placeholder; fill it here too, at the last moment.
  const draft = editedReply ?? message.sara_draft_reply;
  if (!draft) throw new AppError('No draft reply text to send', 400);
  const replyText = await fillCalendarLink(draft, userId);

  // Approving twice (two tabs, a double-click past the undo bar) would email
  // the person the same answer twice.
  if (message.sara_status === SaraStatus.Sent) throw new AppError('This reply has already been sent.', 409);
  // Approved is what a message becomes when a reply to it is scheduled, or
  // when Relay dealt with it itself: a card left open must not answer again.
  if (message.sara_status === SaraStatus.Approved) throw new AppError('This one is already dealt with, or has a reply scheduled.', 409);

  // The mailbox it goes from: the one chosen on Home, which must be the
  // user's own, or the same one Home showed by default.
  const mailbox = await replyMailboxFor(userId, message, smtpAccountId || null);

  // Actually send the reply before flipping the status — a failed send (no
  // SMTP account, quota exceeded, etc.) should surface as an error and leave
  // the message in the review queue, not silently mark it "approved".
  await inboxService.reply(userId, messageId, replyText, mailbox.id);

  const update: Record<string, any> = {
    sara_status: SaraStatus.Sent,
    sara_reviewed_at: new Date().toISOString(),
    sara_reviewed_by: userId,
  };
  if (editedReply) {
    update.sara_draft_reply = editedReply;
  }

  const { error } = await supabaseAdmin
    .from('inbox_messages')
    .update(update)
    .eq('id', messageId)
    .eq('user_id', userId);
  if (error) throw new AppError(error.message, 500);

  fireEvent(userId, 'sara.reply_approved', { message_id: messageId, edited: !!editedReply }).catch(() => {});
}

/**
 * Dismiss a Relay suggestion.
 */
export async function dismissReply(messageId: string, userId: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from('inbox_messages')
    .update({
      sara_status: SaraStatus.Dismissed,
      sara_reviewed_at: new Date().toISOString(),
      sara_reviewed_by: userId,
    })
    .eq('id', messageId)
    .eq('user_id', userId)
    .select('id')
    .maybeSingle();
  if (error) throw new AppError(error.message, 500);
  if (!data) throw new AppError('Message not found', 404);
}

/**
 * Get Relay queue - messages pending review.
 */
export async function getQueue(
  userId: string,
  filters?: { intent?: string; status?: string; limit?: number; offset?: number }
): Promise<{ messages: any[]; total: number }> {
  let query = supabaseAdmin
    .from('inbox_messages')
    .select('*, contacts(first_name, last_name, email, company), campaigns(name)', { count: 'exact' })
    .eq('user_id', userId)
    .not('sara_intent', 'is', null);

  if (filters?.status) {
    query = query.eq('sara_status', filters.status);
  } else {
    query = query.eq('sara_status', SaraStatus.PendingReview);
  }

  if (filters?.intent) {
    query = query.eq('sara_intent', filters.intent);
  }

  query = query
    .order('sara_confidence', { ascending: false })
    .range(
      filters?.offset || 0,
      (filters?.offset || 0) + (filters?.limit || 20) - 1
    );

  const { data, count } = await query;

  return {
    messages: data || [],
    total: count || 0,
  };
}

/**
 * Get Relay queue statistics.
 */
export async function getQueueStats(userId: string): Promise<SaraQueueStats> {
  // "Today" in the user's own timezone, not the server's — otherwise the
  // approved/dismissed/sent counters reset at the wrong wall-clock hour for
  // anyone not in the server's timezone (commonly UTC).
  const settings = await settingsService.get(userId).catch(() => null);
  const today = startOfDayInTimezone(settings?.timezone || 'UTC');

  const { count: pendingReview } = await supabaseAdmin
    .from('inbox_messages')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    // Every message starts out 'pending_review', newsletters and sent mail
    // included; the queue is the ones Relay has read, as in getQueue.
    .not('sara_intent', 'is', null)
    .eq('sara_status', SaraStatus.PendingReview);

  const { count: approvedToday } = await supabaseAdmin
    .from('inbox_messages')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('sara_status', SaraStatus.Approved)
    .gte('sara_reviewed_at', today.toISOString());

  const { count: dismissedToday } = await supabaseAdmin
    .from('inbox_messages')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('sara_status', SaraStatus.Dismissed)
    .gte('sara_reviewed_at', today.toISOString());

  const { count: sentToday } = await supabaseAdmin
    .from('inbox_messages')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('sara_status', SaraStatus.Sent)
    .gte('sara_reviewed_at', today.toISOString());

  // Top intents
  // One head count per intent. Reading every classified row back to tally
  // it stopped at 1,000 rows, so on any busy inbox the "top intents" were
  // the top intents of an arbitrary thousand.
  const intentCounts: Record<string, number> = {};
  await Promise.all(Object.values(SaraIntent).map(async (intent) => {
    const { count } = await supabaseAdmin
      .from('inbox_messages')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('sara_intent', intent);
    if (count) intentCounts[intent] = count;
  }));

  const topIntents = Object.entries(intentCounts)
    .map(([intent, count]) => ({ intent, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  return {
    pending_review: pendingReview || 0,
    approved_today: approvedToday || 0,
    dismissed_today: dismissedToday || 0,
    sent_today: sentToday || 0,
    top_intents: topIntents,
  };
}


export interface GenerateEmailInput {
  goal: string;
  tone: string;
  product?: string;
  audience?: string;
  extra?: string;
}

export interface GeneratedEmail {
  subject: string;
  body_html: string;
  body_text: string;
}

export function generateCampaignEmail(input: GenerateEmailInput): GeneratedEmail {
  const { goal, tone, product = 'our solution', audience = 'your team', extra = '' } = input;
  const toneAdj = tone === 'formal' ? 'formal, professional' : tone === 'casual' ? 'casual, friendly' : 'professional yet approachable';

  const goalLower = goal.toLowerCase();

  let subject: string;
  let bodyText: string;

  if (/introduc|intro|outreach|first/i.test(goalLower)) {
    subject = `Quick introduction — ${product}`;
    bodyText = `Hi {{first_name}},

I wanted to reach out briefly to introduce myself and share something that might be relevant for {{company}}.

${product ? `We built ${product} specifically to help ${audience} ${extra || 'save time and get better results'}.` : ''}

I'd love to learn more about your current approach and see if there's a fit. Would you be open to a quick 15-minute call this week?

Looking forward to connecting.

Best regards,
{{sender_name}}`;
  } else if (/follow.?up|check.?in|reconnect/i.test(goalLower)) {
    subject = `Following up — ${product}`;
    bodyText = `Hi {{first_name}},

I wanted to follow up on my previous message in case it got buried.

${extra || `I truly believe ${product} could be valuable for ${audience} at {{company}}.`}

I know your time is valuable, so I'll keep this brief. Would a quick 15-minute call work this week?

Best regards,
{{sender_name}}`;
  } else if (/demo|trial|free|show|see/i.test(goalLower)) {
    subject = `See ${product} in action — free demo for {{company}}`;
    bodyText = `Hi {{first_name}},

I'd love to show you what ${product} can do for {{company}}.

${extra || `In 20 minutes, I can walk you through exactly how ${audience} like yours are using it.`}

Want to pick a time that works for you?

Best regards,
{{sender_name}}`;
  } else if (/problem|pain|challenge|struggle/i.test(goalLower)) {
    subject = `Is this a challenge for {{company}}?`;
    bodyText = `Hi {{first_name}},

A lot of teams I talk to are dealing with ${extra || goal}.

We built ${product} to solve exactly that — and the results have been pretty remarkable.

Would it make sense to share what we're seeing?

Best regards,
{{sender_name}}`;
  } else {
    subject = `${goal} — ${product}`;
    bodyText = `Hi {{first_name}},

${extra || `I'm reaching out because I think ${product} could be a great fit for {{company}}.`}

${goal}

Would you have 15 minutes to connect this week?

Best regards,
{{sender_name}}`;
  }

  // Escaped before the paragraphs are built, not after: a draft that quotes
  // the prospect's own words carries whatever they wrote, and an angle bracket
  // in it used to become markup in the reply that went back to them.
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.7;color:#1a1a1a;max-width:560px;">${textToParagraphs(bodyText)}</div>`;

  return {
    subject,
    body_html: html,
    body_text: bodyText,
  };
}
