import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import { supabaseAdmin } from '../config/supabase.js';
import { env } from '../config/env.js';
import { decrypt } from '../utils/encryption.js';
import { resolveHostIp } from '../utils/dns-doh.js';
import { fireEvent } from './webhook.service.js';
import * as sse from './sse.service.js';
import { loadDomainPace } from './sender-domain-pace.service.js';
import { checkAndAutoCompleteCampaign, htmlToText } from './sequence.service.js';
import { autopilotAllowance, baseSubject, RELAY_ATTACHMENT_LIMIT_BYTES } from '@lemlist/shared';
import { renderMergeTags, spin, pickSignature, fillThenSpin, campaignSignatureUse, withAutoSignature, type SenderIdentity } from '@lemlist/shared';
import { personaliseBookingLinks } from '../utils/booking-token.js';
import { settingsService } from './settings.service.js';
import { trackingBaseUrl } from './tracking-domain.service.js';
import { isLinkedinStep } from '@lemlist/shared';
import { mailboxSecret, smtpAuth, describeMicrosoftSmtpError } from './mailbox-oauth.service.js';
import { resumeAfterLiveEdit } from './live-sequence.service.js';

/**
 * Email Sender Service
 *
 * Sends emails via Vercel SMTP relay (when SMTP_RELAY_URL is set)
 * or directly via nodemailer. The relay bypasses Render's SMTP port block.
 */

interface SmtpSendParams {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  from: string;
  to: string;
  subject: string;
  html?: string;
  text?: string;
  messageId?: string;
  headers?: Record<string, string>;
  /** Optional Reply-To header */
  replyTo?: string;
  /** Override SMTP handshake/socket timeouts (ms). Interactive test sends use
   *  a short budget so the API replies well before the client's 30s timeout. */
  timeoutMs?: number;
  /**
   * A calendar invitation carried in the message itself.
   *
   * Attaching the .ics as a file gets you a download. Sending it as a
   * text/calendar alternative is what makes Gmail and Outlook render the
   * invite inline with Yes/No buttons and put it straight in the diary,
   * which is the whole difference between "an email about a meeting" and
   * "a meeting". The relay path cannot carry it, so the caller must always
   * include a link to the file as well.
   */
  icsEvent?: { method: 'REQUEST' | 'CANCEL'; content: string };
  /**
   * Files sent with the message - replies and new mail from the inbox only.
   *
   * Campaign sends never pass these (sendCampaignEmail does not take them):
   * a cold email with an attachment is the surest way into spam, and one
   * sequence step's file multiplied across a few thousand contacts is a
   * bandwidth bill nobody meant to run up.
   */
  attachments?: Array<{ filename: string; contentType: string; content: Buffer }>;
}

/**
 * Turn a raw SMTP/relay error into a short, human, actionable message.
 *
 * `withRelayHint: false` suppresses the "your host may be blocking SMTP"
 * advice — callers that have already proven the port is reachable (e.g. the
 * staged diagnostics) would otherwise print misleading guidance.
 */
export function describeSmtpError(err: any, opts?: { withRelayHint?: boolean }): string {
  const raw = String(err?.message || err || '').toLowerCase();
  // Microsoft 365's own refusals (SMTP sign-in switched off, token refused).
  const microsoft = describeMicrosoftSmtpError(raw);
  if (microsoft) return microsoft;
  // A Microsoft mailbox whose sign-in could not be renewed says so itself.
  if (/microsoft sign-in/.test(raw)) return String(err?.message || err);
  // Google's own refusals, which say exactly what is wrong.
  if (raw.includes('5.7.9') || raw.includes('application-specific password required')) {
    return 'Google wants an app password here, not your Google password. Create one (Google account > Security > App passwords; 2-Step Verification must be on) and paste its 16 letters.';
  }
  if ((raw.includes('5.7.8') || raw.includes('username and password not accepted')) && /gsmtp|google|gmail/.test(raw)) {
    return 'Google did not accept that app password. Check it was created on this same Google account (the links in the connect guide open the right one) and that all 16 letters were pasted. A Google password change deletes old app passwords, so make a new one if you changed it.';
  }
  const wantHint = opts?.withRelayHint !== false;
  const relayActive = !!(env.SMTP_RELAY_URL && env.SMTP_RELAY_SECRET);
  // A timeout with no relay configured almost always means the hosting
  // platform blocks outbound SMTP entirely (Render/Railway do) — no amount of
  // host/port fiddling will fix that; the Vercel relay will.
  const relayHint = !wantHint ? ''
    : relayActive
      ? ' Sends are meant to route through your SMTP relay, so a direct timeout means the relay didn’t handle this one — check it is deployed and its secret matches.'
      : env.SMTP_RELAY_URL
        ? ' SMTP_RELAY_URL is set but SMTP_RELAY_SECRET is not, so the relay is inactive and sends are going direct. Set both to activate it.'
        : ' If this keeps happening on every port, your hosting provider is blocking outbound SMTP — set SMTP_RELAY_URL + SMTP_RELAY_SECRET to route sends through the bundled Vercel relay (/api/send-email).';
  /*
   * Signing in as one mailbox and sending as another.
   *
   * Checked before the auth rule below, which would otherwise swallow it -
   * the text contains "rejected" and often "auth", and the advice it gives
   * ("check the username/password") sends somebody to re-enter a password
   * that was always correct. The password is fine. The USERNAME belongs to a
   * different mailbox.
   *
   * The server helpfully names the account it is signed in as, so quote it
   * back rather than making somebody parse an SMTP reply code.
   */
  const notOwned = String(err?.message || err || '')
    .match(/sender address rejected[^]*?not owned by user\s+(\S+?)[\s"']*$/i);
  if (notOwned || /\b553\b[^]*not owned by user/i.test(raw)) {
    const owner = notOwned?.[1]?.replace(/[.,;]$/, '');
    return owner
      ? `The server refused the send because this mailbox is signed in as ${owner}, `
        + 'which does not own the From address. Set the SMTP username to the mailbox\'s '
        + 'own address - the password is not the problem.'
      : 'The server refused the send because the signed-in account does not own the '
        + 'From address. Set the SMTP username to the mailbox\'s own address.';
  }

  if (raw.includes('invalid login') || raw.includes('auth') || raw.includes('535') || raw.includes('credentials') || raw.includes('username and password'))
    return 'Authentication failed — check the username/password. Gmail needs an app password, not your normal login. For Outlook, Hotmail or Microsoft 365, use "Connect with Microsoft" instead: Microsoft no longer accepts passwords.';
  if (raw.includes('etimedout') || raw.includes('timeout') || raw.includes('timed out'))
    // Suggesting a different port is actively misleading once a relay is in
    // play — the port isn't the thing that's broken.
    return relayActive && wantHint
      ? `Connection timed out.${relayHint}`
      : `Connection timed out — the SMTP host/port may be wrong, or the port is blocked. Try 465 (SSL) or 587 (TLS).${relayHint}`;
  if (raw.includes('econnrefused'))
    return `Connection refused — double-check the SMTP host and port.${relayHint}`;
  if (raw.includes('enotfound') || raw.includes('getaddrinfo'))
    return 'SMTP host not found — check the server address (e.g. smtp.gmail.com).';
  if (raw.includes('certificate') || raw.includes('self signed') || raw.includes('self-signed'))
    return 'TLS certificate problem — try toggling SSL/TLS, or use port 465 with SSL.';
  if (raw.includes('greeting'))
    return `The server never sent a greeting — wrong port or SSL/TLS setting. Try 465 (SSL) or 587 (TLS).${relayHint}`;
  return err?.message || 'Could not connect to the mail server.';
}

// Loud, once, at boot: without the relay, hosts that block outbound SMTP
// (Render, Railway) make every send fail with a timeout users can't fix.
if (!env.SMTP_RELAY_URL || !env.SMTP_RELAY_SECRET) {
  console.warn(
    '[EmailSender] SMTP_RELAY_URL / SMTP_RELAY_SECRET not set — sends go DIRECT over SMTP ports. ' +
    'If this host blocks outbound SMTP (Render/Railway do), every send will time out. ' +
    'Deploy the bundled Vercel function (api/send-email.ts) and set both env vars to fix.',
  );
}

interface SmtpSendResult {
  messageId: string;
  accepted?: string[];
  rejected?: string[];
  /**
   * The relay answered without saying it carried the attachments - a relay
   * deployed before attachments existed, which drops fields it does not
   * know. The message went; the files did not. Surfaced so the person is
   * told, rather than finding out from the recipient.
   */
  attachmentsDropped?: boolean;
}

/**
 * Build an RFC 5322 From header from a display name and address:
 * `"Thomas Vance" <thomas@acme.com>`. Falls back to the bare address when no
 * name is given, and escapes quotes in the name.
 */
export function formatFromHeader(name: string | null | undefined, email: string): string {
  const clean = (name || '').trim();
  if (!clean) return email;
  return `"${clean.replace(/"/g, '\\"')}" <${email}>`;
}

/**
 * Send an email via Vercel SMTP relay (HTTPS) or direct SMTP.
 * When SMTP_RELAY_URL is configured, sends via relay to bypass port blocks.
 * Otherwise falls back to direct nodemailer SMTP.
 */
export async function sendViaSmtp(params: SmtpSendParams): Promise<SmtpSendResult> {
  if (env.SMTP_RELAY_URL && env.SMTP_RELAY_SECRET) {
    /*
     * The relay cannot carry large files: Vercel refuses a request body
     * over 4.5 MB before the function runs, and base64 in JSON costs a
     * third again. Over RELAY_ATTACHMENT_LIMIT_BYTES the only route left is
     * a direct send. On a host that blocks SMTP (the reason the relay is
     * set) that fails, and the error then says why the relay was not used,
     * instead of a bare timeout that reads as a mailbox fault.
     */
    const attached = (params.attachments || []).reduce((n, a) => n + a.content.length, 0);
    if (attached > RELAY_ATTACHMENT_LIMIT_BYTES) {
      console.warn(`[EmailSender] ${Math.round(attached / 1024)} KB of attachments is over what the relay can carry; sending direct`);
      try {
        return await sendDirect(params);
      } catch (err: any) {
        const wrapped: any = new Error(
          `Attachments over ${Math.round(RELAY_ATTACHMENT_LIMIT_BYTES / 1048576)} MB cannot go through the SMTP relay, `
          + `and sending them directly failed: ${err?.message || err}. Send smaller files, or a link to them.`,
        );
        wrapped.code = err?.code;
        wrapped.responseCode = err?.responseCode;
        throw wrapped;
      }
    }
    return sendViaRelay(params);
  }
  return sendDirect(params);
}

/**
 * POST to the relay, following any redirect ourselves.
 *
 * Attaching a custom domain to a Vercel project makes the project's
 * `*.vercel.app` alias 308-redirect to it — and the fetch spec strips the
 * Authorization header when a redirect crosses origins, so an auto-followed
 * hop arrives at the relay unauthenticated and comes back 401. That reads as
 * "your secret is wrong" when the secret is fine. Re-issuing the request
 * ourselves keeps the bearer token attached across the hop.
 *
 * Every hop is re-sent as a POST regardless of the redirect status: the target
 * is an API endpoint, so downgrading to GET (what 301/302/303 nominally mean)
 * would be useless anyway.
 */
export async function postToRelay(url: string, body: string, signal?: AbortSignal):
  Promise<{ response: Response; finalUrl: string; redirected: boolean }> {
  let target = url;
  let redirected = false;
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.SMTP_RELAY_SECRET}`,
      },
      body,
      redirect: 'manual',
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return { response, finalUrl: target, redirected };
      target = new URL(location, target).toString();
      redirected = true;
      continue;
    }
    return { response, finalUrl: target, redirected };
  }
  throw new Error(`SMTP relay redirected more than 3 times (last hop: ${target})`);
}

async function sendViaRelay(params: SmtpSendParams): Promise<SmtpSendResult> {
  console.log(`[SMTP Relay] Sending to ${params.to} via ${env.SMTP_RELAY_URL}`);

  /*
   * A budget on the HTTP call itself.
   *
   * postToRelay accepts an AbortSignal and was never given one, so the fetch
   * had no deadline at all. The relay's own limit does not help here - that
   * bounds the SMTP conversation INSIDE the function, and says nothing about
   * a Vercel cold start, a queued invocation, or a hop that never answers.
   * With nothing aborting it, the request outlived the browser's 30s HTTP
   * timeout and the user got "Network error" - intermittently, because cold
   * starts are intermittent.
   *
   * The ceiling is the relay's own 30s function limit plus a little, so a
   * relay that is merely slow still gets to finish and report.
   */
  const controller = new AbortController();
  /*
   * Background sends (campaigns, scheduled mail) pass no timeoutMs and
   * nobody is waiting on them, so they wait out the relay: its own hard
   * deadline is 24s inside a 30s function. Giving up at 20s, as this did,
   * abandoned sends the relay was still delivering - the email arrived and
   * the contact was filed as an error, to be retried into a duplicate.
   * Interactive sends keep the short budget their caller asked for.
   */
  const budget = params.timeoutMs === undefined
    ? 32_000
    : Math.min(params.timeoutMs + 8_000, 25_000);
  const deadline = setTimeout(() => controller.abort(), budget);

  let response: Response;
  try {
    const result = await postToRelay(env.SMTP_RELAY_URL!, JSON.stringify({
        smtp_host: params.smtpHost,
        smtp_port: params.smtpPort,
        smtp_secure: params.smtpSecure,
        smtp_user: params.smtpUser,
        smtp_pass: params.smtpPass,
        from: params.from,
        to: params.to,
        reply_to: params.replyTo,
        subject: params.subject,
        html: params.html,
        text: params.text,
      message_id: params.messageId,
      headers: params.headers,
      timeout_ms: params.timeoutMs,
      // Base64, because the body is JSON. The relay answers with how many
      // it attached, which is how an out-of-date relay is noticed below.
      ...(params.attachments?.length ? {
        attachments: params.attachments.map((a) => ({
          filename: a.filename,
          content_type: a.contentType,
          content_base64: a.content.toString('base64'),
        })),
      } : {}),
    }), controller.signal);
    response = result.response;
    if (result.redirected) {
      console.warn(
        `[SMTP Relay] SMTP_RELAY_URL redirects to ${result.finalUrl} — point it there directly ` +
        'to avoid the extra hop on every send.',
      );
    }
  } catch (err: any) {
    /*
     * An abort means we gave up waiting, not that the relay failed - it may
     * well be delivering the message right now. Falling back to a direct
     * send here is how the same email arrives twice, and on the hosts this
     * relay exists for that direct attempt cannot work anyway.
     */
    if (err?.name === 'AbortError') {
      throw new Error(
        `The SMTP relay did not answer within ${Math.round(budget / 1000)}s. `
        + 'It may be cold-starting - try again, and check the relay is deployed.',
      );
    }
    // Relay host unreachable (DNS/network) — fall back to a direct SMTP attempt
    // rather than hard-failing the send.
    console.warn(`[SMTP Relay] Unreachable (${err.message}); falling back to direct SMTP`);
    return sendDirect(params);
  } finally {
    clearTimeout(deadline);
  }

  /* Whether to fall back turns on one question: did the relay run the send?
   *
   * It used to turn on the status code, and the relay answers 502 for every
   * SMTP failure — a hard "550 User unknown" included. So the body was never
   * read: a bounce fell through to a direct SMTP attempt, which on the hosts
   * this relay exists for (Render blocks outbound SMTP — that is the whole
   * reason it is deployed) times out. The failure surfaced as a timeout, the
   * contact was never marked bounced, and the classifier that would have
   * caught it never saw the reply code.
   *
   * The duplicate is worse than the misfiling. The relay returns 502 for its
   * own ERELAYDEADLINE too, which fires while the destination server may have
   * already accepted the message; re-sending it directly puts the same email
   * in the prospect's inbox twice.
   *
   * A JSON body with a boolean `success` is the relay's verdict on a send it
   * actually attempted, and must be honoured either way. Anything else — a
   * proxy's HTML error page, a 404 from a missing endpoint, a config error
   * before the send was tried — means the relay never ran, and only then is a
   * direct attempt the right move.
   */
  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (typeof data?.success !== 'boolean') {
    console.warn(
      `[SMTP Relay] No verdict from the relay (HTTP ${response.status}${data?.error ? `: ${data.error}` : ''}); ` +
      'falling back to direct SMTP',
    );
    return sendDirect(params);
  }

  if (!data.success) {
    // Carry the SMTP reply code out with the failure. Without it the sequence
    // engine cannot tell a permanent "550 User unknown" from a transient
    // greylist, so it filed every relay rejection as a generic error: the
    // address was never marked bounced, other campaigns kept mailing it, the
    // bounce rate under-reported, and the bounce guard could never fire.
    const relayError: any = new Error(`SMTP relay error: ${data.error || response.statusText}`);
    if (data.responseCode !== undefined) relayError.responseCode = data.responseCode;
    if (data.code !== undefined) relayError.code = data.code;
    // The server's raw reply when the relay forwards it, the message text
    // otherwise — an older relay still in front of a newer server sends only
    // the latter, and the code can be read out of either.
    const replyText = typeof data.response === 'string' ? data.response : data.error;
    if (typeof replyText === 'string') relayError.response = replyText;
    throw relayError;
  }

  const sentFiles = params.attachments?.length || 0;
  const attachmentsDropped = sentFiles > 0 && data.attachments !== sentFiles;
  if (attachmentsDropped) {
    console.error(
      `[SMTP Relay] Sent ${params.messageId || ''} without its ${sentFiles} attachment(s): the relay did not report carrying them. `
      + 'Redeploy the relay (api/send-email.ts) so it is the current version.',
    );
  }

  return {
    messageId: data.messageId || params.messageId || '',
    accepted: data.accepted,
    rejected: data.rejected,
    ...(attachmentsDropped ? { attachmentsDropped } : {}),
  };
}

async function sendDirect(params: SmtpSendParams): Promise<SmtpSendResult> {
  console.log(`[SMTP Direct] Sending to ${params.to} via ${params.smtpHost}:${params.smtpPort}`);

  // Resolve the SMTP host to an IP over DNS-over-HTTPS first. Managed hosts
  // often break system DNS (port 53), so nodemailer's built-in lookup hangs
  // and the send "times out" before a socket is even opened. Connecting by IP
  // with tls.servername set keeps TLS/cert validation correct.
  const ip = await resolveHostIp(params.smtpHost).catch(() => null);
  const connectHost = ip || params.smtpHost;

  // greetingTimeout is the usual culprit behind a hung "Send test" — without
  // it, a wrong port/SSL combo makes nodemailer wait indefinitely for a banner.
  const budget = params.timeoutMs;
  const transporter = nodemailer.createTransport({
    host: connectHost,
    port: params.smtpPort,
    secure: params.smtpSecure,
    // A password, or for a Microsoft mailbox a sign-in token (mailbox-oauth).
    auth: smtpAuth(params.smtpUser, params.smtpPass),
    // Validate the certificate against the real hostname even when we dialed an IP.
    tls: { servername: params.smtpHost },
    connectionTimeout: budget ?? 15000,
    greetingTimeout: budget ?? 12000,
    socketTimeout: budget ? budget + 3000 : 30000,
  });

  let info;
  try {
    info = await transporter.sendMail({
      from: params.from,
      to: params.to,
      replyTo: params.replyTo || undefined,
      subject: params.subject,
      html: params.html || undefined,
      text: params.text || undefined,
      messageId: params.messageId || undefined,
      headers: params.headers || undefined,
      // nodemailer builds the multipart/alternative for us; the filename is
      // what a client that cannot render it inline falls back to offering.
      icalEvent: params.icsEvent
        ? { method: params.icsEvent.method, filename: 'invite.ics', content: params.icsEvent.content }
        : undefined,
      attachments: params.attachments?.length
        ? params.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content }))
        : undefined,
    });
  } finally {
    transporter.close();
  }

  return {
    messageId: info.messageId,
    accepted: info.accepted as string[],
    rejected: info.rejected as string[],
  };
}

interface SendEmailParams {
  campaignId: string;
  campaignContactId: string;
  contactId: string;
  stepId: string;
  to: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  ab_variant?: 'a' | 'b';
}

/**
 * The last steps of turning a step's copy into this recipient's email: the
 * unsubscribe link, the sender's own tags, and the wording spintax picks.
 *
 * Its own function so the preview (campaign-preview) renders through the
 * very code a send does - a preview with its own idea of these steps is how
 * the editor once showed a perfect email while the prospect got raw braces.
 * Everything after this (booking-link naming, click wrapping, the pixel)
 * belongs to one particular send and is not the copy.
 */
export function finishRecipientCopy(input: {
  subject: string;
  html: string;
  sender: SenderIdentity;
  /** `${stepId}:${campaignContactId}:${part}` on a send. */
  spinSeed: (part: 'subject' | 'body') => string;
  unsubscribeUrl: string;
  includeUnsubscribe: boolean;
}): { subject: string; html: string } {
  const { unsubscribeUrl } = input;
  let html = input.html.replace(/\{\{unsubscribe_link\}\}/gi, unsubscribeUrl);
  if (input.includeUnsubscribe && !input.html.match(/\{\{unsubscribe_link\}\}/i)) {
    const footer = `<div style="margin-top:32px;padding-top:16px;border-top:1px solid #e5e7eb;text-align:center;font-size:11px;color:#9ca3af;"><a href="${unsubscribeUrl}" style="color:#9ca3af;text-decoration:underline;">Unsubscribe</a></div>`;
    html = html.includes('</body>') ? html.replace('</body>', `${footer}</body>`) : html + footer;
  }

  // Being the last stage before the wire, filling the sender's tags also
  // sweeps up anything still in braces. A tag this platform cannot answer
  // is a tag the prospect must never be shown.

  // Then spintax, last of all: `{Hi|Hey}` picks one wording per recipient so
  // a thousand-contact campaign doesn't leave a thousand byte-identical
  // bodies, which is exactly the pattern filters score against and which
  // quietly undoes the reputation-spreading the sharding engine is doing.
  //
  // Seeded by step and contact, so the choice is stable: a follow-up quoting
  // the first email, and a retry after a transient SMTP failure, must not
  // arrive rephrased. Subject and body get different seeds so their choices
  // are independent — but both are fixed for this recipient.
  //
  // The signature goes in after the spin (fillThenSpin): it is the mailbox's
  // finished HTML, and a brace-and-bar in it must not be read as spintax.
  const ctx = { sender: input.sender };
  return {
    subject: fillThenSpin(input.subject, ctx, (t) => spin(t, input.spinSeed('subject'))),
    html: fillThenSpin(html, ctx, (t) => spin(t, input.spinSeed('body'))),
  };
}

function generateTrackingId(campaignContactId: string, stepId: string): string {
  const payload = `${campaignContactId}:${stepId}`;
  const hmac = crypto.createHmac('sha256', env.TRACKING_SECRET).update(payload).digest('hex').slice(0, 16);
  return Buffer.from(`${payload}:${hmac}`).toString('base64url');
}

/**
 * The unsubscribe link also says who it was sent to. Removing somebody from
 * a campaign, or deleting it, deletes the enrolment the short id points at,
 * and the link in their inbox must still work after that.
 */
export function generateUnsubscribeId(campaignContactId: string, stepId: string, userId: string, email: string): string {
  const payload = `${campaignContactId}:${stepId}:${userId}:${encodeURIComponent(email.trim().toLowerCase())}`;
  const hmac = crypto.createHmac('sha256', env.TRACKING_SECRET).update(payload).digest('hex').slice(0, 16);
  return Buffer.from(`${payload}:${hmac}`).toString('base64url');
}

/**
 * Signs where a tracked link goes, so the click address in somebody's inbox
 * cannot be edited to send people anywhere else from our domain.
 */
export function signClickUrl(trackingId: string, url: string): string {
  return crypto.createHmac('sha256', env.TRACKING_SECRET).update(`click:${trackingId}:${url}`).digest('hex').slice(0, 16);
}

function injectTrackingPixel(html: string, trackingId: string, base: string): string {
  const pixelUrl = `${base}/api/track/open/${trackingId}`;
  const pixel = `<img src="${pixelUrl}" width="1" height="1" style="display:none;border:0;" alt="" />`;
  if (html.includes('</body>')) {
    return html.replace('</body>', `${pixel}</body>`);
  }
  return html + pixel;
}

function wrapLinks(html: string, trackingId: string, base: string): string {
  return html.replace(
    /href=(["'])(https?:\/\/[^"']+)\1/gi,
    (_match, quote, url) => {
      if (url.includes('/api/track/') || url.includes('unsubscribe')) {
        return `href=${quote}${url}${quote}`;
      }
      const target = url.replace(/&amp;/g, '&');
      const encoded = Buffer.from(target).toString('base64url');
      const trackUrl = `${base}/api/track/click/${trackingId}?url=${encoded}.${signClickUrl(trackingId, target)}`;
      return `href=${quote}${trackUrl}${quote}`;
    }
  );
}

/**
 * Not a failure: the mailbox is pacing itself (Settings > the mailbox >
 * Sending pace). The sequence puts the contact back until `retryAt`.
 */
function spacedError(until: string): Error {
  const err: any = new Error('The mailbox is pausing between sends.');
  err.retryAt = until;
  return err;
}

/** How long a send waits after a failed database read before another try. */
const READ_RETRY_MS = 10 * 60_000;

/**
 * A read that failed says nothing about the contact, so it puts them back
 * for a few minutes rather than marking them as failed for good.
 */
function readFailed(what: string, message: string): Error {
  console.warn(`[EmailSender] Could not read ${what}, trying again shortly: ${message}`);
  const err: any = new Error(`Could not read ${what}: ${message}`);
  err.retryAt = new Date(Date.now() + READ_RETRY_MS).toISOString();
  return err;
}

/**
 * The earliest moment one of this account's mailboxes may send again, when
 * one has room today but is inside its gap; null when none is just waiting.
 * The campaign-default and last-resort paths reserve without the pool's
 * view, so this answers for them.
 */
async function soonestSpacedMailbox(userId: string, pool: string[] = []): Promise<string | null> {
  let q = supabaseAdmin
    .from('smtp_accounts')
    .select('*')
    .eq('user_id', userId)
    .eq('is_active', true)
    .eq('is_verified', true)
    .eq('is_seed', false);
  // The campaign's own mailboxes only: one it did not choose cannot send for it.
  if (pool.length > 0) q = q.in('id', pool);
  const { data } = await q;
  // The mailbox's own gap, or its sending domain's (122), whichever is later.
  const pace = await loadDomainPace(userId);
  const now = Date.now();
  let soonest: number | null = null;
  for (const a of data || []) {
    const allowance = autopilotAllowance(a);
    if (!allowance.sendable || (allowance.limit > 0 && a.sends_today >= allowance.limit)) continue;
    const domain = pace.block(a.email_address);
    if (domain.capped) continue;
    const t = Math.max(
      a.next_send_allowed_at ? new Date(a.next_send_allowed_at).getTime() : 0,
      domain.spaced_until ? new Date(domain.spaced_until).getTime() : 0,
    );
    if (t <= now) continue;
    if (soonest === null || t < soonest) soonest = t;
  }
  return soonest === null ? null : new Date(soonest).toISOString();
}


/**
 * May a follow-up go out from the mailbox the conversation started from?
 * Only when that mailbox is one the campaign sends from. An empty pool means
 * the campaign has no ticked list (single-mailbox setup), so any is allowed.
 */
export function followUpMayUseMailbox(previousId: string | null | undefined, pool: string[]): boolean {
  if (!previousId) return false;
  return pool.length === 0 || pool.includes(previousId);
}

/**
 * Send a single campaign email directly via the user's SMTP account.
 */
export async function sendCampaignEmail(params: SendEmailParams): Promise<void> {
  const { campaignId, campaignContactId, contactId, stepId, to, subject, bodyHtml, bodyText } = params;
  console.log(`[EmailSender] Sending to ${to} (campaign: ${campaignId}, step: ${stepId})`);

  // 1. Get campaign settings
  const { data: campaign, error: campaignError } = await supabaseAdmin
    .from('campaigns')
    .select('*')
    .eq('id', campaignId)
    .maybeSingle();
  if (campaignError) throw readFailed('the campaign', campaignError.message);

  if (!campaign) {
    throw new Error(`Campaign ${campaignId} not found`);
  }

  /*
   * 2. The thread so far.
   *
   * Earlier emails to this person in this campaign, oldest first. A
   * follow-up belongs in the same conversation: from the same address, and
   * - when its subject is left blank or repeats the last one - as a reply,
   * with In-Reply-To and References so every mail client files it under
   * the first email instead of starting a new conversation. A blank subject
   * also used to be refused outright by the relay.
   */
  const { data: priorSends, error: priorError } = await supabaseAdmin
    .from('campaign_activities')
    .select('message_id, metadata')
    .eq('campaign_contact_id', campaignContactId)
    .eq('activity_type', 'sent')
    .not('message_id', 'is', null)
    .order('occurred_at', { ascending: true })
    .limit(20);
  // Read as "nothing sent yet", a follow-up would leave from another mailbox
  // as a new conversation, or fail for having no subject.
  if (priorError) throw readFailed('the earlier emails', priorError.message);
  const prior = (priorSends || []).filter((a: any) => a.message_id);
  const last: any = prior[prior.length - 1] || null;
  const lastSubject = String(last?.metadata?.subject || '');
  // How this step asked to go out (089): 'reply', 'new', or unset (inferred).
  const { data: stepRow, error: stepError } = await supabaseAdmin
    .from('campaign_steps').select('*').eq('id', stepId).maybeSingle();
  if (stepError) throw readFailed('the step', stepError.message);
  const threadMode: string | null = (stepRow as any)?.thread_mode ?? null;

  let sendSubject = subject;
  let threaded = false;
  if (threadMode === 'reply' && last && lastSubject) {
    // Always the same conversation: its own subject line would break the
    // thread in Gmail, which groups by subject as well as by headers.
    sendSubject = `Re: ${baseSubject(lastSubject)}`;
    threaded = true;
  } else if (threadMode === 'new') {
    if (!subject.trim()) {
      throw new Error('This email is set to go out as a new email but has no subject line. Add one, or set it to reply in the same thread.');
    }
  } else if (!subject.trim()) {
    if (!lastSubject) {
      throw new Error('This email has no subject line, and there is no earlier email for it to reply to. Add a subject to the first email.');
    }
    sendSubject = `Re: ${baseSubject(lastSubject)}`;
    threaded = true;
  } else if (lastSubject && baseSubject(subject).toLowerCase() === baseSubject(lastSubject).toLowerCase()) {
    threaded = true;
  }

  // 3. Find SMTP account
  let smtpAccount: any = null;

  /*
   * A follow-up comes from the address the conversation started from. The
   * pool used to pick afresh for every step, so step two could arrive from
   * a colleague's mailbox the prospect had never heard of. If that mailbox
   * has no room today the follow-up waits for it (retried hourly) rather
   * than switching. Only a mailbox that is gone for good - switched off,
   * disconnected, deleted - lets another one take over.
   */
  const previousMailboxId: string | null = last?.metadata?.smtp_account_id || null;
  /*
   * ...and only if that mailbox is one this campaign sends from. A mailbox
   * that is not ticked for the campaign must never send for it, follow-ups
   * included. Before, a conversation an unticked mailbox had started (the
   * old last-resort fallback, fixed in #672) kept every follow-up on that
   * mailbox. Now it carries on from the campaign's own pool instead.
   */
  const ownPool = previousMailboxId ? await sse.getCampaignPool(campaignId) : [];
  const previousAllowed = followUpMayUseMailbox(previousMailboxId, ownPool);
  if (previousMailboxId && !previousAllowed) {
    console.log(`[EmailSender] Follow-up: ${previousMailboxId} is not one of this campaign's mailboxes; choosing from the campaign's own`);
  }
  if (previousMailboxId && previousAllowed) {
    const { data: previous, error: previousError } = await supabaseAdmin
      .from('smtp_accounts')
      .select('*')
      .eq('id', previousMailboxId)
      .eq('user_id', campaign.user_id)
      .eq('is_active', true)
      .eq('is_verified', true)
      .eq('is_seed', false)
      .maybeSingle();
    if (previousError) throw readFailed('the mailbox this conversation started from', previousError.message);
    if (previous) {
      const allowance = autopilotAllowance(previous);
      const ownUntil = previous.next_send_allowed_at && new Date(previous.next_send_allowed_at) > new Date()
        ? previous.next_send_allowed_at as string : null;
      const hasRoom = allowance.sendable && (allowance.limit === 0 || previous.sends_today < allowance.limit);
      const domain = hasRoom ? (await loadDomainPace(campaign.user_id)).block(previous.email_address) : null;
      if (hasRoom && domain?.capped) {
        const who = previous.email_address || previous.label || 'The mailbox this conversation started from';
        const err: any = new Error(`${who}'s sending domain has reached today's cap; follow-ups wait for it.`);
        err.stallReason = `Follow-ups are waiting for ${who}: its sending domain has sent today's limit (Settings > Sending domain pace). They go out tomorrow.`;
        err.stallKind = 'capacity';
        throw err;
      }
      const spacedUntil = [ownUntil, domain?.spaced_until ?? null]
        .filter((t): t is string => !!t)
        .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] || null;
      if (hasRoom && spacedUntil) {
        // Room today, but between sends: wait for it, minutes not hours.
        throw spacedError(spacedUntil);
      }
      if (allowance.sendable && await sse.reserveWarmupSend(previous.id, allowance.limit)) {
        smtpAccount = previous;
        console.log(`[EmailSender] Follow-up from the same mailbox: ${previous.label || previous.id}`);
      } else {
        const who = previous.email_address || previous.label || 'The mailbox this conversation started from';
        const err: any = new Error(`${who} has no sends left today; follow-ups wait for it rather than arriving from a different address.`);
        err.stallReason = `Follow-ups are waiting for ${who}, which has reached today's sending limit. They go out from it as soon as it has room.`;
        err.stallKind = 'capacity';
        throw err;
      }
    }
  }

  // The mailboxes ticked for this campaign, read before one is reserved: a
  // failed read after that would use up a send that never went.
  const pool = smtpAccount ? [] : await sse.getCampaignPool(campaignId);

  // Try SSE selection (multi-account pool). reserve=true: this is an actual
  // send, so atomically claim the winning account's ramp slot now.
  const sseResult: Awaited<ReturnType<typeof sse.selectBestSender>> = smtpAccount
    ? { account: null } as any
    : await sse.selectBestSender(campaign.user_id, campaignId, true);

  /*
   * Every fallback below stays inside the ticked mailboxes: an unticked
   * one must never send for the campaign.
   *
   * Before, when the pool was briefly busy - every mailbox on one domain
   * inside the shared domain gap (122), which on a single-domain pool is
   * most of the time - the "last resort" below took ANY mailbox on the
   * account, so an unticked personal Gmail (consumer domains are exempt
   * from the domain gap) sent a third of the campaign.
   */
  const inPool = (id: string | null | undefined) => pool.length === 0 || (!!id && pool.includes(id));

  // The pool has room today but is between sends: wait minutes for it
  // rather than reaching past it.
  if (!smtpAccount && !sseResult.account && sseResult.spaced_until) {
    throw spacedError(sseResult.spaced_until);
  }

  if (smtpAccount) {
    // Already chosen above.
  } else if (sseResult.account) {
    smtpAccount = sseResult.account;
    console.log(`[EmailSender] SSE selected: ${sseResult.reason}`);
  } else if (campaign.smtp_account_id && inPool(campaign.smtp_account_id)) {
    // Enforce the same is_active/is_verified/warm-up-capacity checks SSE
    // already applies — otherwise a campaign bound directly to one mailbox
    // (the most common setup) would bypass warm-up throttling entirely, and
    // deactivating that account wouldn't actually stop a running campaign.
    const { data: fallback } = await supabaseAdmin
      .from('smtp_accounts')
      .select('*')
      .eq('id', campaign.smtp_account_id)
      .eq('user_id', campaign.user_id)
      .eq('is_active', true)
      .eq('is_verified', true)
      // A seed mailbox receives placement probes and never sends.
      .eq('is_seed', false)
      .maybeSingle();
    // A mailbox the autopilot is resting is off limits here too - a
    // fallback that could reach it would undo the rest.
    const fallbackAllowance = fallback ? autopilotAllowance(fallback) : null;
    if (fallback && fallbackAllowance?.sendable) {
      const limit = fallbackAllowance.limit;
      // Reserve atomically rather than check-then-use — a concurrent
      // processDueSteps() run could otherwise claim the same last slot.
      if (await sse.reserveWarmupSend(fallback.id, limit)) {
        smtpAccount = fallback;
        console.log(`[EmailSender] Using campaign default SMTP: ${smtpAccount?.label || smtpAccount?.id}`);
      } else {
        console.log(`[EmailSender] Campaign default SMTP ${fallback.label || fallback.id} at warm-up capacity, skipping`);
      }
    }
  }

  // Last resort: any active AND verified SMTP account for this user that still
  // has warm-up capacity today. We require is_verified so we never try to send
  // from an unverified/dead mailbox (which would just fail every send); SSE
  // selection already enforces the same. Re-checking warmupAllowance here too
  // is essential — without it, this branch would just re-fetch and reuse the
  // exact same over-cap mailbox the campaign-default branch above just skipped
  // for being over its ramp, silently defeating warm-up throttling for the
  // common single-mailbox setup.
  if (!smtpAccount) {
    let candidatesQuery = supabaseAdmin
      .from('smtp_accounts')
      .select('*')
      .eq('user_id', campaign.user_id)
      .eq('is_active', true)
      .eq('is_verified', true)
      // A seed mailbox receives placement probes and never sends.
      .eq('is_seed', false);
    // Only the campaign's own mailboxes, when it has chosen some.
    if (pool.length > 0) candidatesQuery = candidatesQuery.in('id', pool);
    const { data: candidates } = await candidatesQuery;
    // Reserve atomically per candidate (in listed order) instead of just
    // filtering by a stale sends_today snapshot, so a concurrent
    // processDueSteps() run can't grab the same last slot on this mailbox.
    for (const acc of candidates || []) {
      const allowance = autopilotAllowance(acc);
      if (!allowance.sendable) continue;
      const limit = allowance.limit;
      if (await sse.reserveWarmupSend(acc.id, limit)) {
        smtpAccount = acc;
        console.log(`[EmailSender] Last resort SMTP: ${smtpAccount.label || smtpAccount.id}`);
        break;
      }
    }
  }

  if (!smtpAccount) {
    // Room somewhere today, but every such mailbox is between sends.
    const spacedUntil = sseResult.spaced_until || await soonestSpacedMailbox(campaign.user_id, pool);
    if (spacedUntil) throw spacedError(spacedUntil);
  }

  if (!smtpAccount) {
    // SSE worked out exactly why — every mailbox at its daily cap, none
    // active and verified, none in the campaign's pool — and that string
    // used to be logged and dropped. Carry it out with the failure so the
    // campaign page can say what is wrong instead of showing "running" with
    // nothing happening.
    const err: any = new Error(
      sseResult.reason || 'No SMTP account available. Add and configure an SMTP account first.',
    );
    err.stallReason = sseResult.reason || 'No active, verified mailbox is available to send from.';
    err.stallKind = sseResult.all_exhausted ? 'capacity' : 'configuration';
    throw err;
  }

  // 3. Decrypt SMTP password
  let smtpPassword: string;
  try {
    smtpPassword = await mailboxSecret(smtpAccount.smtp_pass_encrypted);
  } catch (err: any) {
    // Selection above already reserved a warm-up/ramp slot on smtpAccount —
    // annotate so the caller can refund it, same as a failed SMTP send does.
    const wrapped = new Error(`Failed to decrypt SMTP password for ${smtpAccount.label}: ${err.message}`);
    (wrapped as any).smtpAccountId = smtpAccount.id;
    throw wrapped;
  }

  // 4. Prepare email with tracking
  const trackingId = generateTrackingId(campaignContactId, stepId);
  let finalHtml = bodyHtml;

  // Links carry the account's own domain when it has a verified one. Spam
  // filters judge the domains *inside* a message, so a shared link host makes
  // every account's deliverability hostage to every other account's sending.
  // Falls back to the shared host whenever anything is unset or unproven —
  // the unsubscribe link is built from this, and one that 404s turns an
  // annoyed recipient into a spam complaint.
  const trackingBase = campaign.user_id
    ? await trackingBaseUrl(campaign.user_id)
    : env.TRACKING_BASE_URL;

  const unsubUrl = `${trackingBase}/api/track/unsubscribe/${campaign.user_id ? generateUnsubscribeId(campaignContactId, stepId, campaign.user_id, to) : trackingId}`;

  // The sequence engine deferred the {{sender_*}} tags because none of this
  // was settled yet: which mailbox would win SSE selection, and so what name
  // the recipient would see. It is settled now, so fill them.
  const accountIdentity: SenderIdentity = campaign.user_id ? await settingsService.senderIdentity(campaign.user_id) : {};
  const senderIdentity: SenderIdentity = {
    ...accountIdentity,
    email: smtpAccount.email_address,
    // {{signature}}: the signature of the mailbox this email leaves from,
    // so it rotates with the sender; the Settings default when it has none.
    signature: pickSignature(smtpAccount.signature_html, accountIdentity.signature),
  };
  const fillSenderTags = (text: string) => renderMergeTags(text, { sender: senderIdentity });

  // The signature goes on by itself when the copy does not place
  // {{signature}} and the sending mailbox's setting covers this email (the
  // first is a new email, a threaded follow-up a reply). Before, only a
  // hand-placed tag signed a campaign email, so follow-ups went unsigned.
  const signedHtml = senderIdentity.signature
    ? withAutoSignature(bodyHtml, campaignSignatureUse(smtpAccount), threaded ? 'reply' : 'new')
    : bodyHtml;

  const finished = finishRecipientCopy({
    subject: sendSubject,
    html: signedHtml,
    sender: senderIdentity,
    spinSeed: (part) => `${stepId}:${campaignContactId}:${part}`,
    unsubscribeUrl: unsubUrl,
    includeUnsubscribe: campaign.include_unsubscribe === true,
  });
  const finalSubject = finished.subject;
  finalHtml = finished.html;

  /*
   * Name the send on any booking link in the body.
   *
   * Placed here for two reasons, and both are ordering. It runs before the
   * plaintext part is derived, so the text carries the personalised URL
   * rather than a bare one - otherwise a prospect reading in plain text
   * meets the page as a stranger. And it runs before click-wrapping, so the
   * tracker's redirect target is the personalised URL; wrapping first would
   * make the redirect land on the bare link and lose the identity entirely.
   *
   * The token is the one the pixel and the click tracker already carry, so
   * the product has one notion of "which send was this" rather than two.
   */
  finalHtml = personaliseBookingLinks(finalHtml, trackingId);

  // Derived from the spun HTML rather than spun on its own: two independent
  // spins of the same copy can land on different branches, and a plaintext
  // part that contradicts the HTML part is worse than having no spintax.
  const finalText = htmlToText(finalHtml) || fillSenderTags(bodyText);

  if (campaign.track_clicks !== false) {
    finalHtml = wrapLinks(finalHtml, trackingId, trackingBase);
  }
  if (campaign.track_opens !== false) {
    finalHtml = injectTrackingPixel(finalHtml, trackingId, trackingBase);
  }

  // 5. Send via relay (Vercel) or direct SMTP
  const domain = (smtpAccount.email_address || '').split('@')[1] || 'usesincerely.com';
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  /*
   * No X-Sincerely-* headers. Nothing read them back (replies are matched on
   * Message-ID), and they handed every recipient - and every spam filter -
   * the tool's name plus internal campaign, contact and step ids: a
   * fingerprint shared by every account on the platform.
   */
  const emailHeaders: Record<string, string> = {
    ...(threaded && last ? {
      'In-Reply-To': last.message_id,
      // The chain, oldest first, capped so a long sequence stays a sane header.
      'References': prior.slice(-10).map((a: any) => a.message_id).join(' '),
    } : {}),
    ...(campaign.include_unsubscribe === true ? {
      'List-Unsubscribe': `<${unsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    } : {}),
  };

  const fromAddress = formatFromHeader(smtpAccount.from_name || smtpAccount.label, smtpAccount.email_address);

  let sendResult;
  try {
    sendResult = await sendViaSmtp({
      smtpHost: smtpAccount.smtp_host,
      smtpPort: smtpAccount.smtp_port,
      smtpSecure: smtpAccount.smtp_secure,
      smtpUser: smtpAccount.smtp_user,
      smtpPass: smtpPassword,
      from: fromAddress,
      to,
      replyTo: smtpAccount.reply_to || undefined,
      subject: finalSubject,
      html: finalHtml,
      text: finalText,
      messageId,
      headers: emailHeaders,
    });
  } catch (err: any) {
    // Annotate the error with the account that attempted the send so callers
    // can record the bounce/failure against the correct SMTP account rather
    // than falling back to campaign.smtp_account_id (which may differ when
    // SSE selected a different sender).
    err.smtpAccountId = smtpAccount.id;
    throw err;
  }

  console.log(`[EmailSender] Sent to ${to} via ${smtpAccount.label || smtpAccount.smtp_host} — messageId: ${sendResult.messageId}`);

  // 7. Record send in SSE. alreadyReserved=true: every selection path above
  // (SSE pool, campaign-default fallback, last-resort fallback) already
  // reserved this send's sends_today slot atomically before we got here.
  await sse.recordSend(smtpAccount.id, true).catch((err: any) => {
    console.warn(`[EmailSender] SSE record failed for account ${smtpAccount.id}:`, err.message);
  });

  // 8. Record campaign activity
  const { error: activityError } = await supabaseAdmin
    .from('campaign_activities')
    .insert({
      campaign_id: campaignId,
      campaign_contact_id: campaignContactId,
      contact_id: contactId,
      step_id: stepId,
      activity_type: 'sent',
      message_id: messageId,
      occurred_at: new Date().toISOString(),
      metadata: {
        subject: finalSubject, to,
        smtp_account_id: smtpAccount.id,
        smtp_label: smtpAccount.label,
        tracking_id: trackingId,
        ...(params.ab_variant ? { ab_variant: params.ab_variant } : {}),
      },
    });
  if (activityError) {
    console.error(`[EmailSender] Failed to record campaign activity for ${to}:`, activityError.message);
  }

  // 9. Fire webhook
  fireEvent(campaign.user_id, 'email.sent', {
    campaign_id: campaignId,
    contact_id: contactId,
    step_id: stepId,
    to, subject,
    message_id: messageId,
  }).catch(() => {});

  // 10. Advance to next step
  const { data: currentStep, error: currentStepError } = await supabaseAdmin
    .from('campaign_steps')
    .select('step_order')
    .eq('id', stepId)
    .single();

  if (currentStepError || !currentStep) {
    // A transient fetch failure here must not be treated as "no more steps" —
    // the contact was already claimed with next_send_at cleared, so leaving
    // it here would strand it forever. Retry shortly instead.
    console.error(`[EmailSender] Sent OK but failed to fetch step ${stepId} for advancement: ${currentStepError?.message || 'not found'}`);
    const { error: retryError } = await supabaseAdmin
      .from('campaign_contacts')
      .update({ next_send_at: new Date(Date.now() + 5 * 60000).toISOString() })
      .eq('id', campaignContactId);
    if (retryError) console.error(`[EmailSender] Failed to schedule advancement retry for contact ${campaignContactId}: ${retryError.message}`);
    return;
  }

  {
    const { data: allSteps, error: allStepsError } = await supabaseAdmin
      .from('campaign_steps')
      .select('step_order, step_type, delay_days, delay_hours, delay_minutes')
      .eq('campaign_id', campaignId)
      .order('step_order');

    if (allStepsError) {
      console.error(`[EmailSender] Sent OK but failed to fetch steps for campaign ${campaignId}: ${allStepsError.message}`);
      const { error: retryError } = await supabaseAdmin
        .from('campaign_contacts')
        .update({ next_send_at: new Date(Date.now() + 5 * 60000).toISOString() })
        .eq('id', campaignContactId);
      if (retryError) console.error(`[EmailSender] Failed to schedule advancement retry for contact ${campaignContactId}: ${retryError.message}`);
      return;
    }

    const nextStepOrder = currentStep.step_order + 1;
    const nextStep = allSteps?.find((s: any) => s.step_order === nextStepOrder);
    const hasMoreSteps = !!nextStep;

    if (hasMoreSteps) {
      const delayMin = campaign.delay_between_emails_min ?? campaign.delay_between_emails ?? 60;
      const delayMax = campaign.delay_between_emails_max ?? campaign.delay_between_emails ?? 60;
      const effectiveMin = Math.min(delayMin, delayMax);
      const effectiveMax = Math.max(delayMin, delayMax);
      const delaySecs = effectiveMin + Math.floor(Math.random() * (effectiveMax - effectiveMin + 1));

      // Built-in per-email timing: an email step's own delay fields mean
      // "send this long after the previous step" — no separate delay node
      // needed. The anti-spam throttle still applies as a floor.
      // Steps that carry their own "N days after the previous step" wait:
      // emails and LinkedIn touches both do. Delay and condition nodes don't,
      // and a step that ignores its own delay fires the instant it's reached.
      const builtinMs = (nextStep.step_type === 'email' || isLinkedinStep(nextStep.step_type))
        ? ((nextStep.delay_days || 0) * 86400000) + ((nextStep.delay_hours || 0) * 3600000) + ((nextStep.delay_minutes || 0) * 60000)
        : 0;
      const waitMs = Math.max(delaySecs * 1000, builtinMs);
      const nextSendAt = new Date(Date.now() + waitMs);
      console.log(`[EmailSender] Next step in ${Math.round(waitMs / 1000)}s (throttle ${delaySecs}s, built-in ${Math.round(builtinMs / 1000)}s)`);
      // Guarded on the place this send was claimed at: a live edit of the
      // steps (services/live-sequence) may have moved the person while the
      // email was going out, and a place worked out from the old steps
      // must not overwrite theirs. Then only their next send is scheduled.
      const { data: advanced, error: advanceError } = await supabaseAdmin
        .from('campaign_contacts')
        .update({ current_step_order: nextStepOrder, next_send_at: nextSendAt.toISOString() })
        .eq('id', campaignContactId)
        .eq('current_step_order', currentStep.step_order)
        .select('id')
        .maybeSingle();
      // The email is already sent — never throw after a successful send, or the
      // caller marks the contact errored and re-sends this step next run
      // (duplicate email). Log the advancement failure instead.
      if (advanceError) console.error(`[EmailSender] Sent OK but failed to advance contact ${campaignContactId}: ${advanceError.message}`);
      else if (!advanced) await resumeAfterLiveEdit(campaignContactId, currentStep.step_order).catch((e: any) => console.error(`[EmailSender] Could not reschedule ${campaignContactId} after a live edit: ${e?.message}`));
    } else {
      const { error: completeError } = await supabaseAdmin
        .from('campaign_contacts')
        .update({ status: 'completed', completed_at: new Date().toISOString() })
        .eq('id', campaignContactId)
        .in('status', ['pending', 'active'])
        // Not if a live edit moved them on to steps added since this read.
        .eq('current_step_order', currentStep.step_order);
      if (!completeError) await resumeAfterLiveEdit(campaignContactId, currentStep.step_order).catch(() => {});
      if (completeError) console.error(`[EmailSender] Sent OK but failed to complete contact ${campaignContactId}: ${completeError.message}`);

      // Flip the campaign itself to completed once every contact has finished, and
      // fire the campaign-wide (not per-contact) 'campaign.completed' webhook exactly once.
      checkAndAutoCompleteCampaign(campaignId).catch(() => {});
    }
  }
}
