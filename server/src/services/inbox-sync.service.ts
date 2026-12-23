import { supabaseAdmin } from '../config/supabase.js';
import { promoteFromReply } from './lifecycle.service.js';
import { decrypt } from '../utils/encryption.js';
import { resolveHostIp } from '../utils/dns-doh.js';
import { detectAutoReply } from '../utils/auto-reply.js';
import { classifyMailKind, stripQuoted, type MailKind } from '../utils/mail-kind.js';
import { processReply, classifyReply } from './sara.service.js';
import { intakeBounceNotice, markBounceChecked } from './bounce-intake.service.js';
import { looksLikeBounceNotice, parseComplaintReport, SYSTEM_MAIL_HEADER, readSystemMailHeader, replyCheckTokenIn } from '@lemlist/shared';
import { noteReplyCheck } from '../utils/reply-check-notes.js';
import { intakeComplaint } from './complaint-intake.service.js';
import { holdForAbsence } from './absence.service.js';
import { fireEvent } from './webhook.service.js';
import { markReplied, stopOtherCampaignsForContact } from './sequence.service.js';
import {
  advanceCursor,
  BACKFILL_BATCH,
  floorToDay,
  planBackfill,
  planForward,
  windowStart,
} from '../utils/imap-window.js';
import { DEFAULT_SYNC_WINDOW_MONTHS, isSyncWindow, isWarmupMessageId } from '@lemlist/shared';
import type { InboxSyncResult, SyncFolderRole, SyncWindowMonths } from '@lemlist/shared';
import { repairImapHost } from './mailbox-repair.service.js';
import { isSenderMismatch } from '@lemlist/shared';
import { guardImap } from '../utils/imap-guard.js';
import { inboxRemindersService } from './inbox-reminders.service.js';
import { mailboxSecret, imapAuth, isTokenSecret } from './mailbox-oauth.service.js';

/* ═══════════════════════════════════════════════════════════════════════
   Reading a mailbox.

   What this replaced fetched the last seven days of INBOX on first
   connection, hardcoded, and nothing else ever. Three consequences, all of
   them things people noticed and none of them things they could fix:

     · The inbox opened nearly empty. A reply to a campaign sent three
       weeks earlier simply was not there.

     · Every thread was one-sided, because the Sent folder was never read.
       You could see what a prospect said and not what you had said to
       them.

     · Each subsequent run asked for everything since the stored timestamp
       — but IMAP's SINCE compares dates, not instants, so it re-read the
       whole of the current day every time and then spent one database
       query per message finding out it already had each one.

   Now: a chosen window of one, three or six months; new mail fetched by
   UID, which is exact; history walked backwards in bounded slices that
   remember where they stopped; and both INBOX and Sent, so a conversation
   reads as a conversation.
   ═══════════════════════════════════════════════════════════════════════ */

/** Ceiling on messages ingested per account per run, across all folders. */
const PER_RUN_LIMIT = 400;

/** The whole run is bounded, so an unreachable server cannot hold a request open. */
const CONNECT_TIMEOUT_MS = 15_000;

interface SyncAccount {
  id: string;
  user_id: string;
  email_address: string;
  smtp_host: string;
  smtp_user: string | null;
  // The mailbox server this account was configured with. Read, not derived -
  // see imapHostFor.
  imap_host: string | null;
  imap_port: number | null;
  imap_secure: boolean | null;
  imap_user: string | null;
  smtp_pass_encrypted: string;
  last_inbox_sync_at: string | null;
  inbox_sync_months: number | null;
}

interface FolderTarget {
  path: string;
  role: SyncFolderRole;
}

interface FolderState {
  folder: string;
  uid_validity: number | null;
  last_uid: number | null;
  backfill_cursor: string | null;
  backfill_done: boolean;
}

/** IMAP host from the SMTP host, which is how every provider names them. */
export function imapHostFor(account: {
  imap_host?: string | null;
  smtp_host?: string | null;
  email_address?: string | null;
}): string {
  /*
   * What the account actually says, first.
   *
   * This used to start at smtp_host and derive a name from it, ignoring the
   * imap_host column entirely - the column the form edits, the connection
   * check tests, and the repair writes. So the field was decorative: you
   * could set it, watch "Check connection" log into it successfully, save,
   * and the unibox would still be dialling somewhere else.
   *
   * For a Spacemail mailbox that is exactly what happened. smtp.spacemail.com
   * sends perfectly; the derivation turned it into imap.spacemail.com, which
   * is not a name, and the sync reported "The IMAP host could not be found"
   * against a value nobody had ever entered.
   *
   * The warm-up service has always honoured imap_host. Two functions of the
   * same name in the same codebase, disagreeing about which server a mailbox
   * lives on.
   */
  const explicit = (account.imap_host || '').trim();
  if (explicit) return explicit;

  // Nothing stored: derive, as before. A guess is still better than refusing
  // to sync a mailbox that was connected before this field existed.
  const host = account.smtp_host || '';
  if (host.includes('smtp.gmail')) return 'imap.gmail.com';
  if (host.includes('smtp.outlook') || host.includes('office365')) return 'outlook.office365.com';
  if (host.includes('smtp.')) return host.replace('smtp.', 'imap.');
  return `imap.${(account.email_address || '').split('@')[1] || ''}`;
}

/**
 * The attachments a message is listed with, in the order they are listed.
 *
 * Exported because the position in this list is how a download names the
 * file it wants (GET /inbox/:id/attachments/:index). If the download picked
 * from the parsed message by any other rule - counting inline images, say -
 * index 2 would hand back a signature logo instead of the contract.
 */
export function listedAttachments<T extends { contentDisposition?: string; related?: boolean }>(all: T[] | undefined | null): T[] {
  return (all || [])
    .filter((a) => a.contentDisposition !== 'inline' && !a.related)
    .slice(0, 50);
}

/**
 * Which mailbox holds sent mail.
 *
 * Providers disagree — "[Gmail]/Sent Mail", "Sent Items", "Sent". The IMAP
 * special-use flag (\Sent) is the only reliable answer, so it is tried
 * first, and the names are the fallback for servers that do not publish it.
 */
export function pickSentFolder(list: Array<{ path: string; specialUse?: string; name?: string }>): string | null {
  const bySpecialUse = list.find((box) => box.specialUse === '\\Sent');
  if (bySpecialUse) return bySpecialUse.path;

  const candidates = ['[Gmail]/Sent Mail', 'Sent Items', 'Sent', 'INBOX.Sent', 'Sent Messages'];
  for (const name of candidates) {
    const match = list.find((box) => box.path.toLowerCase() === name.toLowerCase());
    if (match) return match.path;
  }
  return null;
}

/** Which mailbox holds spam: the \Junk special-use flag, then common names. */
export function pickJunkFolder(list: Array<{ path: string; specialUse?: string; name?: string }>): string | null {
  const bySpecialUse = list.find((box) => box.specialUse === '\\Junk');
  if (bySpecialUse) return bySpecialUse.path;
  const candidates = ['[Gmail]/Spam', 'Junk', 'Junk Email', 'Junk E-mail', 'Spam', 'INBOX.Junk', 'INBOX.Spam', 'Bulk Mail'];
  for (const name of candidates) {
    const match = list.find((box) => box.path.toLowerCase() === name.toLowerCase());
    if (match) return match.path;
  }
  return null;
}

/** The window this mailbox was configured for, defaulting safely. */
function windowFor(account: SyncAccount): SyncWindowMonths {
  return isSyncWindow(account.inbox_sync_months)
    ? (account.inbox_sync_months as SyncWindowMonths)
    : DEFAULT_SYNC_WINDOW_MONTHS;
}

async function loadFolderState(accountId: string, folder: string, role: SyncFolderRole): Promise<FolderState> {
  const { data } = await supabaseAdmin
    .from('imap_folder_state')
    .select('folder, uid_validity, last_uid, backfill_cursor, backfill_done')
    .eq('smtp_account_id', accountId)
    .eq('folder', folder)
    .maybeSingle();

  if (data) return data as FolderState;

  // Created on first sight rather than on connect, so a provider that
  // renames or hides a folder simply never gets a row for it.
  await supabaseAdmin
    .from('imap_folder_state')
    .insert({ smtp_account_id: accountId, folder, role })
    .select('folder')
    .maybeSingle();

  return { folder, uid_validity: null, last_uid: null, backfill_cursor: null, backfill_done: false };
}

async function saveFolderState(accountId: string, folder: string, patch: Record<string, any>): Promise<void> {
  const { error } = await supabaseAdmin
    .from('imap_folder_state')
    .update(patch)
    .eq('smtp_account_id', accountId)
    .eq('folder', folder);
  if (error) console.warn(`[InboxSync] Could not save folder state for ${folder}:`, error.message);
}

/**
 * Which of these Message-IDs this account already holds.
 *
 * One query for a whole page, rather than the query-per-message the old
 * sync did. On a re-read of a busy day that was hundreds of round trips to
 * be told "yes" hundreds of times.
 */
async function alreadyStored(userId: string, messageIds: string[]): Promise<Set<string>> {
  const held = new Set<string>();
  const ids = messageIds.filter(Boolean);
  if (ids.length === 0) return held;

  const PAGE = 200;
  for (let from = 0; from < ids.length; from += PAGE) {
    const { data } = await supabaseAdmin
      .from('inbox_messages')
      .select('message_id')
      .eq('user_id', userId)
      .in('message_id', ids.slice(from, from + PAGE));
    for (const row of data || []) if (row.message_id) held.add(row.message_id);
  }
  return held;
}

/** True when an insert failed only because the row is already there. */
function isDuplicate(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === '23505' || /duplicate key|already exists/i.test(error.message || '');
}

/** The message could not be saved: it has to be read again, not passed over. */
class StoreFailed extends Error {}

/**
 * How often one message may fail to save before the sync moves past it. A
 * database blip clears in a run or two; a row the database will never accept
 * must not hold up all the mail behind it.
 */
const STORE_TRIES = 3;
const storeFailures = new Map<string, number>();

interface IngestContext {
  account: SyncAccount;
  folder: string;
  role: SyncFolderRole;
  aiTaggingOn: boolean;
  /** Every connected mailbox's address, lowercased - mail between them is internal. */
  ownAddresses: Set<string>;
  simpleParser: (source: any) => Promise<any>;
}

/**
 * Store one message, and do what storing it implies.
 *
 * Returns whether a row was created, so a run can report what it actually
 * added rather than what it looked at.
 */
/**
 * The send a reply answers: by its In-Reply-To first, then the newest live
 * enrolment of the person writing. Shared by every reply and by the reply
 * check, which proves exactly this path.
 */
async function matchSend(userId: string, inReplyTo: string, contactId: string | null, writtenAt: Date | string | null = null): Promise<any> {
  if (inReplyTo) {
    const { data } = await supabaseAdmin
      .from('campaign_activities')
      .select('campaign_id, campaign_contact_id, contact_id, step_id, campaigns!inner(user_id)')
      .eq('activity_type', 'sent')
      .eq('message_id', inReplyTo)
      .eq('campaigns.user_id', userId)
      .maybeSingle();
    if (data) return data;
  }
  if (contactId) {
    const { data: enrolments } = await supabaseAdmin
      .from('campaign_contacts')
      .select('id, campaign_id, contact_id')
      .eq('contact_id', contactId)
      // Paused and pending enrolments too: markReplied stops those, and a
      // reply from somebody whose sequence was paused (a colleague replied,
      // an out-of-office hold) was otherwise never recorded - and the pause
      // later lifted into a follow-up to a person who had already answered.
      .in('status', ['pending', 'active', 'paused', 'completed'])
      .order('created_at', { ascending: false })
      .limit(10);
    /*
     * Which step it answers: the latest email sent to them in the enrolment
     * before they wrote. An enrolment that had sent them nothing by then is
     * not what they are answering: old mail read in while a mailbox fills up
     * used to stop a campaign the person had only just been added to.
     */
    const wrote = writtenAt ? new Date(writtenAt).getTime() : NaN;
    // Their clock may be a little behind ours.
    const before = new Date((Number.isFinite(wrote) ? wrote : Date.now()) + 60 * 60_000).toISOString();
    for (const cc of enrolments || []) {
      const { data: last } = await supabaseAdmin
        .from('campaign_activities')
        .select('step_id')
        .eq('campaign_contact_id', cc.id)
        .eq('activity_type', 'sent')
        .lte('occurred_at', before)
        .order('occurred_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (last) return { campaign_id: cc.campaign_id, campaign_contact_id: cc.id, contact_id: cc.contact_id, step_id: last.step_id ?? null };
    }
  }
  return null;
}

/** Record the reply against its send and stop the sequence it answers. */
async function recordReplyAndStop(userId: string, matched: any, m: {
  messageId: string; fromEmail: string; subject: string; inboxMessageId: string | null;
  autoReply: { kind: string | null; reason: string | null };
}): Promise<boolean> {
  const { error: actErr } = await supabaseAdmin.from('campaign_activities').insert({
    campaign_id: matched.campaign_id,
    campaign_contact_id: matched.campaign_contact_id,
    contact_id: matched.contact_id,
    step_id: matched.step_id || null,
    activity_type: m.autoReply.kind ? 'auto_reply' : 'replied',
    message_id: m.messageId || null,
    metadata: {
      from: m.fromEmail,
      subject: m.subject,
      inbox_message_id: m.inboxMessageId,
      ...(m.autoReply.kind ? { auto_reply_kind: m.autoReply.kind, auto_reply_reason: m.autoReply.reason } : {}),
    },
  });
  if (actErr) console.error('[InboxSync] Failed to record inbound activity:', actErr.message);
  if (m.autoReply.kind) return false;

  const { data: enrolment } = await supabaseAdmin
    .from('campaign_contacts')
    .select('id, campaigns!inner(stop_on_reply)')
    .eq('id', matched.campaign_contact_id)
    .maybeSingle();
  if (!enrolment || (enrolment as any).campaigns?.stop_on_reply === false) return false;
  const stopped = await markReplied(matched.campaign_contact_id);
  await stopOtherCampaignsForContact(userId, matched.contact_id, matched.campaign_contact_id);
  return stopped;
}

/**
 * Mail the platform sent itself - a reply check, a notification - is never
 * stored and never read as a reply. A reply check's answer is the one
 * exception to "never acted on": it goes through the same matching and
 * stopping as any reply, against the check's own placeholder enrolment,
 * and reports what happened. Returns true when the message was system mail.
 */
async function handleSystemMail(msg: { parsedHeaders: unknown; subject: string; inReplyTo: string; messageId: string; fromEmail: string; bodyText: string; outbound: boolean; userId: string; accountId: string }): Promise<boolean> {
  const header = msg.parsedHeaders instanceof Map ? msg.parsedHeaders.get(SYSTEM_MAIL_HEADER.toLowerCase()) : null;
  const tagged = readSystemMailHeader(header);
  const token = tagged?.kind === 'reply-check' ? tagged.token : replyCheckTokenIn(msg.subject);
  if (!tagged && !token) return false;
  if (msg.outbound || !token) return true;

  // A bounce or an out-of-office about the check is not an answer to it.
  if (looksLikeBounceNotice({ fromEmail: msg.fromEmail, subject: msg.subject, bodyText: msg.bodyText })) {
    noteReplyCheck(token, { accountId: msg.accountId, kind: 'bounced' });
    return true;
  }
  const autoReply = detectAutoReply(msg.parsedHeaders, msg.subject, msg.bodyText);
  if (autoReply.kind || !msg.inReplyTo) {
    noteReplyCheck(token, { accountId: msg.accountId, kind: autoReply.kind ? 'auto_reply' : 'original' });
    return true;
  }
  const matched = await matchSend(msg.userId, msg.inReplyTo, null);
  const stopped = matched
    ? await recordReplyAndStop(msg.userId, matched, { messageId: msg.messageId, fromEmail: msg.fromEmail, subject: msg.subject, inboxMessageId: null, autoReply })
    : false;
  noteReplyCheck(token, { accountId: msg.accountId, kind: 'reply', matched: !!matched, stopped });
  return true;
}

async function ingest(msg: any, ctx: IngestContext): Promise<boolean> {
  const envelope = msg.envelope;
  if (!envelope) return false;

  const { account, folder, role } = ctx;
  const userId = account.user_id;
  const outbound = role === 'sent';

  const fromEmail = envelope.from?.[0]?.address || '';
  const toEmail = envelope.to?.[0]?.address || '';
  const subject = envelope.subject || '';
  const messageId = envelope.messageId || '';
  const inReplyTo = envelope.inReplyTo || '';
  // Belt and braces for any path that reaches here without ingestRange.
  if (isWarmupMessageId(messageId)) return false;

  let bodyText = '';
  let bodyHtml: string | undefined;
  let parsedHeaders: unknown = null;
  // A feedback-loop report carries its findings in attached parts.
  let reportText = '';
  // What came attached: names and sizes only (migration 090); the files
  // stay in the mailbox. Inline images in a signature are not attachments
  // anybody sent on purpose, so they are left out.
  let attachments: Array<{ filename: string; content_type: string; size: number }> = [];
  try {
    const parsed = await ctx.simpleParser(msg.source || '');
    bodyText = parsed.text || '';
    bodyHtml = parsed.html || undefined;
    parsedHeaders = parsed.headers;
    attachments = listedAttachments(parsed.attachments)
      .map((a: any) => ({
        filename: String(a.filename || 'attachment').slice(0, 200),
        content_type: String(a.contentType || 'application/octet-stream').slice(0, 100),
        size: Number(a.size) || 0,
      }));
    for (const a of parsed.attachments || []) {
      if (/^(message\/(feedback-report|rfc822)|text\/rfc822-headers)$/i.test(a.contentType || '') && a.content) {
        reportText += `\n${a.content.toString('utf8').slice(0, 200_000)}`;
      }
    }
  } catch {
    const src = typeof msg.source === 'string' ? msg.source : (msg.source || '').toString();
    const bodyStart = src.indexOf('\r\n\r\n');
    bodyText = bodyStart !== -1 ? src.slice(bodyStart + 4).trim() : '';
  }

  /*
   * Sent mail is stored for the thread and nothing else. It is not a reply,
   * it must not stop a campaign, and running it through reply detection
   * would have this platform treat its own outgoing mail as a prospect
   * answering — which is exactly the kind of thing that quietly corrupts a
   * reply rate.
   */
  if (await handleSystemMail({ parsedHeaders, subject, inReplyTo, messageId, fromEmail, bodyText, outbound, userId, accountId: account.id })) {
    return false;
  }

  const autoReply = outbound ? { kind: null as string | null, reason: '' } : detectAutoReply(parsedHeaders, subject, bodyText);

  /*
   * Who this message is with, independent of any campaign.
   *
   * This used to be a side effect of campaign matching: contact_id was set
   * only when the sender also had a live campaign enrolment, so an email
   * from somebody who is unambiguously one of your contacts — but was
   * never enrolled, or whose enrolment had been cleared — was stored with
   * no contact at all. The lookup below already existed; its result was
   * simply thrown away unless a campaign_contacts row turned up too.
   *
   * Latent rather than dramatic. An account whose contacts all arrived via
   * campaigns never notices, because everybody who writes to you is
   * enrolled by definition. It bites once contacts arrive any other way —
   * added by hand, converted from a lead, pulled in by the extension —
   * which is the direction this app is going.
   */
  let contactId: string | null = null;
  const counterparty = (outbound ? toEmail : fromEmail)?.trim().toLowerCase();
  if (counterparty) {
    const { data: known } = await supabaseAdmin
      .from('contacts')
      .select('id')
      .eq('email', counterparty)
      .eq('user_id', userId)
      .maybeSingle();
    if (known) contactId = known.id;
  }

  /*
   * A delivery notice is not an answer. Some carry the original message's
   * id in In-Reply-To, which matched it to the send below and recorded the
   * bounce as the prospect replying - stopping the sequence for the wrong
   * reason and counting a dead address in the reply rate.
   */
  const bounceNotice = !outbound && looksLikeBounceNotice({ fromEmail, subject, bodyText });

  // Somebody pressed "Report spam". Not an answer either: it is read as a
  // complaint after the message is stored (services/complaint-intake).
  const contentType = parsedHeaders instanceof Map ? (parsedHeaders.get('content-type') as any) : null;
  const complaint = outbound || bounceNotice ? null : parseComplaintReport({
    fromEmail,
    subject,
    contentType: typeof contentType === 'string' ? contentType : contentType?.value
      ? `${contentType.value}; ${Object.entries(contentType.params || {}).map(([k, v]) => `${k}=${v}`).join('; ')}` : null,
    text: `${bodyText}\n${reportText}`,
  });

  const matchedActivity: any = !outbound && !bounceNotice && !complaint ? await matchSend(userId, inReplyTo, contactId, envelope.date || null) : null;

  /*
   * From the spam folder, only people you are talking to. A prospect's
   * reply filtered as spam used to go unseen - no reply recorded, the
   * sequence kept following up. Everything else in there is spam, and
   * stays out of the inbox.
   */
  if (role === 'junk' && !matchedActivity && !contactId) return false;

  /*
   * Person or mail. Decided once, here, from the headers bulk senders are
   * required to set - they are gone after this, since only the body is
   * stored. Somebody you know, or have written to, is always a person.
   */
  let mailKind: MailKind | null = null;
  if (!outbound) {
    let known = !!contactId || !!matchedActivity;
    if (!known && counterparty) {
      const { count } = await supabaseAdmin
        .from('inbox_messages')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('direction', 'outbound')
        // Exact matches only - an ILIKE here would be a scan per message.
        .in('to_email', [...new Set([counterparty, (fromEmail || '').trim()])]);
      known = (count || 0) > 0;
    }
    mailKind = classifyMailKind({
      headers: parsedHeaders,
      fromEmail,
      fromName: envelope.from?.[0]?.name || null,
      subject,
      bodyText,
      bodyHtml,
      known,
      own: !!counterparty && ctx.ownAddresses.has(counterparty),
    }).kind;
    // A spam report is a notice about mail, never a person writing.
    if (complaint) mailKind = 'notification';
  }

  const row: any = {
    user_id: userId,
    smtp_account_id: account.id,
    from_email: fromEmail,
    to_email: toEmail,
    subject,
    body_text: bodyText,
    body_html: bodyHtml,
    message_id: messageId || undefined,
    in_reply_to: inReplyTo || undefined,
    direction: outbound ? 'outbound' : 'inbound',
    // Mail this account sent has, by definition, been read by its sender.
    is_read: outbound,
    received_at: envelope.date || new Date().toISOString(),
    imap_uid: msg.uid || null,
    imap_folder: folder,
    auto_reply_kind: autoReply.kind,
    mail_kind: mailKind,
    ...(attachments.length ? { attachments } : {}),
    sender_name: (outbound ? envelope.to?.[0]?.name : envelope.from?.[0]?.name) || null,
  };
  // Whoever this is with, whether or not a campaign was involved.
  if (contactId) row.contact_id = contactId;
  if (matchedActivity) {
    row.campaign_id = matchedActivity.campaign_id;
    row.contact_id = matchedActivity.contact_id;
    row.campaign_contact_id = matchedActivity.campaign_contact_id;
  }

  let { data: saved, error: insErr } = await supabaseAdmin
    .from('inbox_messages')
    .insert(row)
    .select('id')
    .maybeSingle();

  // Migration 090 pending: keep the message, lose only the attachment list.
  if (insErr && /attachments/.test(insErr.message)) {
    delete row.attachments;
    ({ data: saved, error: insErr } = await supabaseAdmin
      .from('inbox_messages')
      .insert(row)
      .select('id')
      .maybeSingle());
  }

  // A database without migration 043 has no auto_reply_kind column. Losing
  // every inbound message because a migration is pending would be far worse
  // than losing the classification.
  // Likewise migration 076 (mail_kind, sender_name).
  if (insErr && /mail_kind|sender_name/.test(insErr.message)) {
    const { mail_kind: _k, sender_name: _n, ...withoutSort } = row;
    ({ data: saved, error: insErr } = await supabaseAdmin
      .from('inbox_messages')
      .insert(withoutSort)
      .select('id')
      .maybeSingle());
  }
  if (insErr && /auto_reply_kind/.test(insErr.message)) {
    const { auto_reply_kind: _dropped, mail_kind: _k2, sender_name: _n2, ...withoutKind } = row;
    ({ data: saved, error: insErr } = await supabaseAdmin
      .from('inbox_messages')
      .insert(withoutKind)
      .select('id')
      .maybeSingle());
  }

  // The unique indexes from migration 048 are the real dedupe now, and two
  // overlapping syncs racing on the same message is exactly what they are
  // for. Losing that race is a success, not an error.
  if (isDuplicate(insErr)) return false;

  if (insErr || !saved?.id) {
    console.error('[InboxSync] Insert failed:', insErr?.message);
    throw new StoreFailed(insErr?.message || 'the message was not saved');
  }

  /*
   * They answered: any "remind me if no reply" on our mail to them is
   * settled, and a snoozed conversation with them comes back now rather
   * than when the snooze ends. Not for an out-of-office - "I'm away" is
   * precisely when the reminder is still wanted. Best-effort: the minute
   * sweep re-checks nudges before firing one.
   */
  if (!outbound && !autoReply.kind && !bounceNotice && (!mailKind || mailKind === 'person')) {
    inboxRemindersService.onInbound(userId, fromEmail).catch((e: any) =>
      console.warn('[InboxSync] could not settle reminders:', e?.message || e));
  }

  /*
   * Somebody wrote to you. That is engagement regardless of whether it
   * answers a tracked campaign step, so the promotion hangs off the
   * message rather than off the campaign match — which is what made it
   * fire six times out of twelve hundred.
   *
   * Only a person writing counts: not an auto-reply or out-of-office, not
   * a bounce or a spam complaint, not a newsletter from their company.
   * What is left still has to be read before it promotes - "I'm away
   * until Monday" with no auto-reply header, or "please remove me", is not
   * somebody deciding to talk to you. When Relay reads replies, that read
   * decides (processReply); otherwise the rules read it here.
   */
  const personWrote = !outbound && !!(matchedActivity?.contact_id || contactId)
    && !autoReply.kind && !bounceNotice && !complaint
    && (!mailKind || mailKind === 'person');
  if (personWrote && !ctx.aiTaggingOn) {
    promoteFromReply(userId, matchedActivity?.contact_id || contactId, {
      intent: classifyReply(subject || '', bodyText || '').intent,
      fromEmail,
    }).catch(() => {});
  }

  if (!outbound && matchedActivity) {
    await recordReplyAndStop(userId, matchedActivity, {
      messageId, fromEmail, subject, inboxMessageId: saved.id, autoReply,
    });

    if (!autoReply.kind) {
      /*
       * A real reply is the moment a scraped stranger becomes somebody you
       * know, so the CRM should say so immediately rather than after a
       * nightly job. Inside the `!autoReply.kind` branch on purpose: an
       * out-of-office is not engagement, and promoting on one would fill
       * the contact list with exactly the noise this is meant to keep out.
       */

      fireEvent(userId, 'email.replied', {
        campaign_id: matchedActivity.campaign_id,
        contact_id: matchedActivity.contact_id,
        from: fromEmail,
        from_name: envelope.from?.[0]?.name || null,
        subject,
        message_id: messageId || null,
        // The new part only, so the notification quotes them, not you.
        excerpt: stripQuoted(bodyText || '').text.trim().slice(0, 400) || null,
      }).catch(() => {});
    }
  }

  // Read it as a bounce now, so the sequence stops before its next send
  // rather than at the autopilot's next sweep.
  if (bounceNotice) {
    await intakeBounceNotice({
      id: saved.id,
      user_id: userId,
      smtp_account_id: account.id,
      from_email: fromEmail,
      subject,
      body_text: bodyText,
      received_at: row.received_at,
    }, account.email_address);
    await markBounceChecked([saved.id]);
  }

  if (complaint) {
    await intakeComplaint(userId, complaint, saved.id);
  }

  // An out-of-office is not an answer, so nothing stops - but the next
  // email waits until they are back (services/absence).
  const awayContact = matchedActivity?.contact_id || contactId;
  if (!outbound && awayContact && autoReply.kind === 'out_of_office') {
    await holdForAbsence(userId, awayContact, { subject, bodyText, receivedAt: row.received_at });
  }

  if (!outbound && !bounceNotice && !complaint && ctx.aiTaggingOn && !autoReply.kind && (!mailKind || mailKind === 'person')) {
    processReply(saved.id).catch((e: any) => {
      console.warn('[InboxSync] AI tag failed for', saved.id, ':', e?.message || String(e));
      // The read failed, not the reply: the rules still decide the move.
      if (personWrote) {
        promoteFromReply(userId, matchedActivity?.contact_id || contactId, {
          intent: classifyReply(subject || '', bodyText || '').intent,
          fromEmail,
        }).catch(() => {});
      }
    });
  }

  return true;
}

/**
 * Fetch a range, skipping anything already held, and store the rest.
 *
 * In two passes, and the reason is memory. A run may look at four hundred
 * messages, and a message with attachments is not small — holding four
 * hundred complete ones at once is tens of megabytes on a host that has
 * 512MB for everything, and a six month backfill is precisely when that
 * happens.
 *
 * So the first pass asks only for envelopes, which are a line each. That is
 * enough to check the whole page's Message-IDs in one query and find out
 * which of them are actually new. The second pass then downloads only those
 * bodies, a small page at a time, and lets each page go before asking for
 * the next.
 *
 * The bandwidth follows the memory: mail we already hold is never
 * downloaded a second time, which on a re-read of a busy day is most of it.
 */
const SOURCE_PAGE = 25;

async function ingestRange(
  client: any,
  range: any,
  options: { uid?: boolean },
  ctx: IngestContext,
  budget: number,
): Promise<{ stored: number; highestUid: number; retry: boolean }> {
  const heads: Array<{ uid: number; messageId: string }> = [];
  for await (const msg of client.fetch(range, { envelope: true, uid: true }, options)) {
    // Skipped, never broken out of: imapflow waits for each row to be taken,
    // so leaving a fetch early hangs every later command on the connection.
    if (heads.length >= budget) continue;
    heads.push({ uid: Number(msg.uid) || 0, messageId: msg.envelope?.messageId || '' });
  }
  if (heads.length === 0) return { stored: 0, highestUid: 0, retry: false };

  let highestUid = 0;
  for (const head of heads) if (head.uid > highestUid) highestUid = head.uid;

  const held = await alreadyStored(
    ctx.account.user_id,
    heads.map((h) => h.messageId).filter(Boolean),
  );

  // A message with no UID cannot be asked for again by UID, so there is no
  // second pass to make for it. Servers that answer a uid: true fetch
  // without one do not exist in practice; this is only so that one could not
  // wedge the loop.
  /*
   * Warm-up mail is never ingested. With the shared warm-up network it
   * arrives from other people's mailboxes, and it would otherwise sit in the
   * Unibox as a stranger writing in, or be read as a prospect replying.
   * Skipped here, before its body is ever downloaded; the warm-up engine
   * reads and files it on its own.
   */
  const wanted = heads.filter((h) => h.uid > 0 && !isWarmupMessageId(h.messageId) && !(h.messageId && held.has(h.messageId)));
  if (wanted.length === 0) return { stored: 0, highestUid, retry: false };

  let stored = 0;
  let lowestFailed = Infinity;
  for (let from = 0; from < wanted.length; from += SOURCE_PAGE) {
    const page = wanted.slice(from, from + SOURCE_PAGE);
    const batch: any[] = [];
    // Fetched fully before any of it is parsed: the database round trips
    // that ingest makes would otherwise sit inside the fetch, holding a
    // connection open on both ends for as long as they take.
    for await (const msg of client.fetch(
      page.map((h) => h.uid).join(','),
      { envelope: true, source: true, uid: true },
      { uid: true },
    )) {
      batch.push(msg);
    }
    for (const msg of batch) {
      const key = `${ctx.account.id}:${ctx.folder}:${msg.uid}`;
      try {
        if (await ingest(msg, ctx)) stored += 1;
        storeFailures.delete(key);
      } catch (err) {
        if (!(err instanceof StoreFailed)) throw err;
        const tries = (storeFailures.get(key) || 0) + 1;
        storeFailures.set(key, tries);
        if (tries < STORE_TRIES) lowestFailed = Math.min(lowestFailed, Number(msg.uid) || Infinity);
        else {
          storeFailures.delete(key);
          console.error(`[InboxSync] Gave up on message ${msg.uid} in ${ctx.folder} after ${tries} tries`);
        }
      }
    }
    batch.length = 0;
  }
  // Stop short of the first one that was not saved, so the next run asks for
  // it again. Everything after it is recognised as held and skipped.
  const retry = Number.isFinite(lowestFailed);
  return { stored, highestUid: retry ? Math.min(highestUid, lowestFailed - 1) : highestUid, retry };
}

export const inboxSyncService = {
  /**
   * How far back each mailbox actually reaches, and whether it is still
   * fetching.
   *
   * Reported from what is stored rather than from the setting, because the
   * two differ for as long as a backfill is running — and "you asked for six
   * months" is not the same statement as "you have six months".
   */
  async progress(userId: string) {
    const { data: accounts } = await supabaseAdmin
      .from('smtp_accounts')
      .select('id, email_address, inbox_sync_months, last_inbox_sync_at, last_inbox_sync_error')
      .eq('user_id', userId)
      .eq('is_active', true)
      .order('created_at', { ascending: true });

    const out = [];
    for (const account of accounts || []) {
      const [{ data: oldest }, { count }, { data: states }] = await Promise.all([
        supabaseAdmin
          .from('inbox_messages')
          .select('received_at')
          .eq('smtp_account_id', account.id)
          .order('received_at', { ascending: true })
          .limit(1)
          .maybeSingle(),
        supabaseAdmin
          .from('inbox_messages')
          .select('id', { count: 'exact', head: true })
          .eq('smtp_account_id', account.id),
        supabaseAdmin
          .from('imap_folder_state')
          .select('backfill_done')
          .eq('smtp_account_id', account.id),
      ]);

      // Complete only when every folder is, and only when at least one folder
      // has actually been looked at — no rows means nothing has run yet.
      const rows = states || [];
      out.push({
        smtp_account_id: account.id,
        email_address: account.email_address,
        window_months: isSyncWindow(account.inbox_sync_months)
          ? (account.inbox_sync_months as SyncWindowMonths)
          : DEFAULT_SYNC_WINDOW_MONTHS,
        oldest_synced_at: oldest?.received_at ?? null,
        history_complete: rows.length > 0 && rows.every((r: any) => r.backfill_done),
        /*
         * An unresolved failure means nothing is in flight. A repair note
         * is not a failure - it says something was already put right.
         */
        blocked: !!account.last_inbox_sync_error
          && !String(account.last_inbox_sync_error).startsWith('Fixed automatically:'),
        stored: count || 0,
        last_synced_at: account.last_inbox_sync_at ?? null,
        last_error: account.last_inbox_sync_error ?? null,
      });
    }
    return out;
  },

  /**
   * Read every connected mailbox: new mail first, then a slice of history.
   *
   * New mail before history on purpose. A run is bounded, and if the order
   * were reversed a six-month backfill would hold today's replies back for
   * as long as it took to finish.
   */
  async syncInbox(userId: string, opts: { accountIds?: string[] } = {}): Promise<InboxSyncResult> {
    let accountsQuery = supabaseAdmin
      .from('smtp_accounts')
      .select('id, user_id, smtp_host, smtp_user, imap_host, imap_port, imap_secure, imap_user, smtp_pass_encrypted, email_address, last_inbox_sync_at, inbox_sync_months')
      .eq('user_id', userId)
      .eq('is_active', true);
    // The reply check reads just the mailbox it is waiting on.
    if (opts.accountIds?.length) accountsQuery = accountsQuery.in('id', opts.accountIds);
    const { data: accounts, error: dbError } = await accountsQuery;

    if (dbError) {
      console.error('[InboxSync] DB error fetching accounts:', dbError.message);
      return { synced: 0, newMessages: 0, backfilled: 0, more: false, errors: ['Could not fetch mailboxes'] };
    }
    if (!accounts || accounts.length === 0) {
      return { synced: 0, newMessages: 0, backfilled: 0, more: false };
    }

    let ImapFlow: any;
    let simpleParser: any;
    try {
      ({ ImapFlow } = await import('imapflow'));
      ({ simpleParser } = await import('mailparser'));
    } catch (importErr: any) {
      console.error('[InboxSync] IMAP modules not available:', importErr.message);
      return {
        synced: 0, newMessages: 0, backfilled: 0, more: false,
        errors: ['IMAP modules not available — install imapflow and mailparser'],
      };
    }

    const aiTaggingOn = await isAiTaggingEnabled(userId);
    const { data: ownRows } = await supabaseAdmin.from('smtp_accounts').select('email_address').eq('user_id', userId);
    const ownAddresses = new Set((ownRows || []).map((r: any) => String(r.email_address || '').toLowerCase()).filter(Boolean));
    const errors: string[] = [];
    let totalNew = 0;
    let totalBackfilled = 0;
    let more = false;

    for (const raw of accounts as SyncAccount[]) {
      let client: any = null;
      let budget = PER_RUN_LIMIT;
      // A refused password is not retried every few minutes (see authBackoff).
      const waiting = authBackoffUntil(raw);
      if (waiting) {
        errors.push(`${raw.email_address}: The mailbox rejected the login. Trying again after ${waiting.toISOString().slice(11, 16)} UTC, or as soon as the password is updated.`);
        continue;
      }
      let viaMicrosoft = false;
      try {
        const password = await mailboxSecret(raw.smtp_pass_encrypted);
        viaMicrosoft = isTokenSecret(password);

        /*
         * Never read a mailbox that is not this one.
         *
         * A row whose IMAP login is a DIFFERENT address signs in
         * successfully - the credentials are valid, they just belong to
         * somebody else - and then files that account's mail under this
         * one. Nothing downstream can tell: the sync reports success, the
         * unibox fills up, and the only symptom is a mailbox whose own
         * replies never arrive while a colleague's appear twice.
         *
         * Failing here is the better outcome by a distance. A mailbox that
         * says why it is empty can be fixed; one quietly full of the wrong
         * mail cannot even be noticed.
         */
        const login = raw.imap_user || raw.smtp_user || raw.email_address;
        if (isSenderMismatch(login, raw.email_address)) {
          /*
           * Name the field, not just the value. There are two usernames on
           * a mailbox - sending and receiving - and "set the username to X"
           * sends somebody to correct the one they can see while the other
           * goes on being wrong.
           */
          const which = raw.imap_user && isSenderMismatch(raw.imap_user, raw.email_address)
            ? 'IMAP username (Server tab, under "receiving replies")'
            : 'sign-in username';
          const message = `This mailbox is set to sign in as ${login}, so syncing it `
            + `would read ${login}'s inbox instead of its own. Set the ${which} to `
            + `${raw.email_address} and enter that mailbox's password.`;
          errors.push(`${raw.email_address}: ${message}`);
          await supabaseAdmin
            .from('smtp_accounts')
            .update({ last_inbox_sync_error: message })
            .eq('id', raw.id)
            .then(() => {}, () => {});
          continue;
        }

        const host = imapHostFor(raw);
        const ip = await resolveHostIp(host).catch(() => null);

        client = guardImap(new ImapFlow({
          host: ip || host,
          // The account's own port and TLS setting, not a hardcoded pair.
          // A provider on 143 with STARTTLS was unreachable purely because
          // this said 993 regardless of what had been saved.
          port: raw.imap_port || 993,
          secure: raw.imap_secure !== false,
          servername: host,
          auth: imapAuth(raw.imap_user || raw.smtp_user || raw.email_address, password),
          logger: false,
          emitLogs: false,
        }), 'sync');

        let connectTimeoutId: ReturnType<typeof setTimeout>;
        await Promise.race([
          client.connect(),
          new Promise<never>((_, reject) => {
            connectTimeoutId = setTimeout(() => reject(new Error('IMAP connection timed out')), CONNECT_TIMEOUT_MS);
          }),
        ]).finally(() => clearTimeout(connectTimeoutId!));

        // INBOX always; Sent and Junk when the server will say where they are.
        const targets: FolderTarget[] = [{ path: 'INBOX', role: 'inbox' }];
        try {
          const boxes = await client.list();
          const sent = pickSentFolder(boxes || []);
          if (sent) targets.push({ path: sent, role: 'sent' });
          const junk = pickJunkFolder(boxes || []);
          if (junk) targets.push({ path: junk, role: 'junk' });
        } catch {
          // A server that will not list its folders still has an INBOX.
        }

        const months = windowFor(raw);
        const floor = windowStart(months);

        for (const target of targets) {
          if (budget <= 0) { more = true; break; }

          const state = await loadFolderState(raw.id, target.path, target.role);
          const mailbox = await client.mailboxOpen(target.path);
          const ctx: IngestContext = {
            account: raw, folder: target.path, role: target.role, aiTaggingOn, ownAddresses, simpleParser,
          };

          /* ---- new mail ---- */
          const forward = planForward(
            state,
            { uidValidity: Number(mailbox?.uidValidity) || null },
            raw.last_inbox_sync_at ? new Date(raw.last_inbox_sync_at) : floorToDay(new Date()),
          );

          const forwardResult = forward.uidRange
            ? await ingestRange(client, forward.uidRange, { uid: true }, ctx, budget)
            : await ingestRange(client, { since: forward.since }, {}, ctx, budget);

          totalNew += forwardResult.stored;
          budget -= forwardResult.stored;

          const nextUid = Math.max(forwardResult.highestUid, forward.uidReset ? 0 : Number(state.last_uid) || 0);
          await saveFolderState(raw.id, target.path, {
            uid_validity: Number(mailbox?.uidValidity) || null,
            ...(nextUid > 0 ? { last_uid: nextUid } : {}),
            // A renumbered mailbox has to be read again from the window edge.
            ...(forward.uidReset ? { backfill_cursor: null, backfill_done: false } : {}),
          });

          /* ---- one slice of history ---- */
          /* ---- history, as far back as the budget reaches ---- */
          /*
           * Slices, plural.
           *
           * This used to fetch exactly one fortnight per run and then stop,
           * whatever budget was left. Six months is thirteen fortnights, so
           * filling a mailbox took thirteen separate syncs - thirteen IMAP
           * connections, and at the scheduler's five-minute cadence over an
           * hour of staring at "still fetching older mail". Worse, a quiet
           * fortnight cost a whole run to discover it was empty, and the
           * quiet ones are exactly what you get walking back through
           * history.
           *
           * The budget already bounds the work. Spending it is the point.
           */
          let cursorState = forward.uidReset
            ? { backfill_cursor: null as string | null, backfill_done: false }
            : { backfill_cursor: state.backfill_cursor, backfill_done: state.backfill_done };

          while (budget > 0) {
            const slice = planBackfill(cursorState, months);
            if (!slice) {
              /*
               * Nothing left to plan means the window is covered - either
               * the cursor has reached its floor or the walk was already
               * finished. Say so.
               *
               * This is the bug that made the panel spin forever. Breaking
               * out without recording it left backfill_done false, so the
               * run below reported `more`, the client obligingly synced
               * again, planned nothing again, reported `more` again - and
               * "still fetching older mail" was, quite literally, true and
               * permanent. A loop that cannot make progress must not ask to
               * be run again.
               */
              if (!cursorState.backfill_done) {
                await saveFolderState(raw.id, target.path, { backfill_done: true });
                cursorState = { ...cursorState, backfill_done: true };
              }
              break;
            }

            const back = await ingestRange(
              client,
              { since: slice.since, before: slice.before },
              {},
              ctx,
              Math.min(budget, BACKFILL_BATCH),
            );
            totalBackfilled += back.stored;
            budget -= back.stored;

            // Something in this slice was not saved: leave the cursor so the
            // next run reads the slice again.
            if (back.retry) break;

            const moved = advanceCursor(slice);
            await saveFolderState(raw.id, target.path, {
              backfill_cursor: moved.cursor,
              backfill_done: moved.done,
            });
            cursorState = { backfill_cursor: moved.cursor, backfill_done: moved.done };

            if (moved.done) break;

            /*
             * A slice that filled the batch had more mail in it than one
             * batch holds. Stop the walk here and leave the rest of the
             * budget alone: a fortnight that busy deserves a run to itself
             * rather than being raced through behind eleven others.
             *
             * Known limit, stated rather than papered over: the cursor has
             * already moved to this slice's floor, so anything in the
             * fortnight beyond the first BACKFILL_BATCH messages is not
             * collected. Fixing that needs a watermark inside a slice, not
             * just between slices, and is a larger change than this one.
             */
            if (back.stored >= BACKFILL_BATCH) { more = true; break; }
          }

          // Still history left, or the budget ran out mid-walk.
          if (!cursorState.backfill_done) more = true;
        }

        await supabaseAdmin
          .from('smtp_accounts')
          .update({ last_inbox_sync_at: new Date().toISOString(), last_inbox_sync_error: null })
          .eq('id', raw.id);

        await client.logout().catch(() => {});
        client = null;
        authBackoff.delete(raw.id);
        console.log(`[InboxSync] ${raw.email_address}: ${totalNew} new, ${totalBackfilled} from history`);
      } catch (err: any) {
        const friendly = categoriseImapError(err.message || String(err), { microsoft: viaMicrosoft });
        if (friendly === LOGIN_REJECTED || friendly === MICROSOFT_IMAP_REJECTED) noteAuthFailure(raw);
        console.error(`[InboxSync] Failed for ${raw.email_address}:`, err.message);

        /*
         * A host that cannot be resolved may be one this app invented.
         *
         * Until recently the Add Mailbox form filled in `imap.<domain>` for
         * any provider it had no preset for, which for a hosted mailbox is
         * not a name at all. The account holder never typed it, so telling
         * them to "check the server address" sends them to correct a
         * mistake they did not make. Where the stored host demonstrably does
         * not exist, find the real one and use it - see the safety argument
         * in mailbox-repair.service.
         */
        let recorded = friendly;
        if (/could not be found/.test(friendly)) {
          try {
            const repair = await repairImapHost(raw as any);
            if (repair.repaired) {
              console.log(`[InboxSync] Repaired ${raw.email_address}: ${repair.from} -> ${repair.to}`);
              // The corrected host is picked up on the next pass rather than
              // retried inside this one, so a repair loop cannot form.
              more = true;
              recorded = `Fixed automatically: ${repair.note}`;
            } else {
              recorded = repair.note;
            }
          } catch (repairErr: any) {
            // A failed repair must never replace the real error with its own.
            console.error(`[InboxSync] Repair failed for ${raw.email_address}:`, repairErr?.message);
          }
        }

        errors.push(`${raw.email_address}: ${recorded}`);
        // Recorded so the mailbox can say why it is empty rather than just
        // being empty.
        await supabaseAdmin
          .from('smtp_accounts')
          .update({ last_inbox_sync_error: recorded })
          .eq('id', raw.id)
          .then(() => {}, () => {});
        if (client) { try { await client.logout(); } catch { /* ignore */ } }
      }
    }

    return {
      synced: accounts.length,
      newMessages: totalNew,
      backfilled: totalBackfilled,
      more,
      ...(errors.length > 0 ? { errors } : {}),
    };
  },
};

/** Whether Relay should classify what arrives. Never blocks a sync. */
async function isAiTaggingEnabled(userId: string): Promise<boolean> {
  try {
    const { data } = await supabaseAdmin
      .from('user_settings')
      .select('ai_tagging_enabled')
      .eq('user_id', userId)
      .maybeSingle();
    return data?.ai_tagging_enabled !== false;
  } catch {
    return false;
  }
}

const LOGIN_REJECTED = 'The mailbox rejected the login. Update the password (or app password) on this account.';
const MICROSOFT_IMAP_REJECTED = 'Microsoft refused the sign-in for reading this inbox. For a work account, an admin turns IMAP on: '
  + 'Microsoft 365 admin centre > Users > Active users > the user > Mail > Manage email apps > tick IMAP > Save. '
  + 'Otherwise, reconnect the mailbox with "Connect with Microsoft".';

/*
 * Backing off a refused login.
 *
 * Every sync pass signed in again, every few minutes, for as long as the
 * password stayed wrong - and Gmail and Microsoft lock an account after a
 * run of failed sign-ins, which turns a stale app password into a locked
 * mailbox. A refused login now waits 5 minutes, then 15, then an hour, then
 * four hours between tries. Keyed on the stored password too, so updating
 * the password retries at once. In memory: a restart costs one extra try.
 */
const AUTH_BACKOFF_MS = [5, 15, 60, 240].map((m) => m * 60_000);
const authBackoff = new Map<string, { secret: string; failures: number; until: number }>();

function authBackoffUntil(raw: { id: string; smtp_pass_encrypted: string }): Date | null {
  const b = authBackoff.get(raw.id);
  if (!b) return null;
  if (b.secret !== raw.smtp_pass_encrypted) { authBackoff.delete(raw.id); return null; }
  return Date.now() < b.until ? new Date(b.until) : null;
}

function noteAuthFailure(raw: { id: string; smtp_pass_encrypted: string }): void {
  const prev = authBackoff.get(raw.id);
  const failures = prev && prev.secret === raw.smtp_pass_encrypted ? prev.failures + 1 : 1;
  const wait = AUTH_BACKOFF_MS[Math.min(failures, AUTH_BACKOFF_MS.length) - 1];
  authBackoff.set(raw.id, { secret: raw.smtp_pass_encrypted, failures, until: Date.now() + wait });
}

/** IMAP failures in words somebody can act on. */
export function categoriseImapError(message: string, opts: { microsoft?: boolean } = {}): string {
  const m = (message || '').toLowerCase();
  // A Microsoft sign-in that could not be renewed explains itself (mailbox-oauth).
  if (m.includes('microsoft sign-in')) return message;
  if (m.includes('application-specific password')) {
    return 'Google wants an app password to read this inbox, not your Google password. Create one under Google account > Security > App passwords and paste it into this mailbox.';
  }
  if (m.includes('invalid credentials') || m.includes('authenticationfailed') || m.includes('auth')) {
    // A Microsoft mailbox has no password to update (migration 114).
    return opts.microsoft ? MICROSOFT_IMAP_REJECTED : LOGIN_REJECTED;
  }
  if (m.includes('timed out') || m.includes('timeout')) {
    return 'The mail server did not respond in time. It may be slow or unreachable from here.';
  }
  if (m.includes('enotfound') || m.includes('getaddrinfo')) {
    return 'The IMAP host could not be found. Check the server address on this account.';
  }
  if (m.includes('econnrefused')) {
    return 'The mail server refused the connection on port 993.';
  }
  if (m.includes('certificate') || m.includes('self signed')) {
    return 'The mail server presented a certificate that could not be verified.';
  }
  return message || 'The mailbox could not be read.';
}
