import { Router, Request, Response } from 'express';
import crypto from 'node:crypto';
import { supabaseAdmin } from '../config/supabase.js';
import { env } from '../config/env.js';
import { fireEvent } from '../services/webhook.service.js';
import * as sse from '../services/sse.service.js';
import { suppressionService } from '../services/suppression.service.js';
import { checkAndAutoCompleteCampaign } from '../services/sequence.service.js';
import { signClickUrl } from '../services/email-sender.service.js';

import { TRACKING_HEALTH_MARKER } from '../services/tracking-domain.service.js';
const router = Router();

// 1x1 transparent GIF pixel
const TRANSPARENT_PIXEL = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

/*
 * Machine traffic.
 *
 * Opens and clicks are recorded once per (contact, step), so whatever
 * fetches the pixel or the link first becomes "the" open or click. Very
 * often that is not the person: corporate mail scanners (Microsoft Safe
 * Links / Defender, Mimecast, Proofpoint, Barracuda, Bitdefender...) follow
 * every link on delivery, and Apple Mail Privacy Protection fetches every
 * image through Apple's proxy whether or not the mail is read. Counting
 * those reported opens and clicks that never happened and, worse, used up
 * the slot so the real open later was ignored.
 *
 * Such hits are recorded as 'machine_open' / 'machine_click' instead: kept
 * for diagnosis, never counted, and with their own dedup slot (migration
 * 085) so a later human hit is still recorded.
 *
 * GoogleImageProxy is deliberately NOT here: Gmail fetches images through
 * it when the person opens the mail, so it is the real open.
 */
const MACHINE_UA = new RegExp([
  'bot\\b', 'crawler', 'spider', 'slurp', 'headless', 'phantomjs', 'puppeteer', 'playwright', 'selenium',
  'python-requests', 'python-urllib', 'aiohttp', 'go-http-client', 'java/', 'okhttp', 'libwww', 'wget', 'curl/',
  'axios/', 'node-fetch', 'undici', 'httpclient', 'scrapy',
  // Not 'ms-office': that is Outlook for Windows fetching images as the
  // person reads, a real open.
  'safelinks', 'microsoft office existence discovery', 'outlook-ios-linkpreview',
  '\\batp\\b', 'defender', 'mimecast', 'proofpoint', 'ppops', 'barracuda', 'bitdefender', 'sophos', 'trendmicro',
  'forcepoint', 'fortinet', 'fortiguard', 'cisco', 'ironport', 'symantec', 'messagelabs', 'zscaler',
  'paloalto', 'checkpoint', 'kaspersky', 'mailscanner', 'linkpreview', 'urlscan', 'virustotal',
  'facebookexternalhit', 'slackbot', 'twitterbot', 'whatsapp', 'skypeuripreview', 'discordbot',
].join('|'), 'i');

/** Clicks this soon after the send are scanners checking the link on delivery. */
const CLICK_MIN_SECONDS_AFTER_SEND = 15;

/** Links in emails sent before this carry no signature, and must keep working. */
const CLICK_SIGNED_SINCE = Date.parse('2026-12-25T00:00:00Z');

/** Was this link's destination put there by us? */
export async function clickIsOurs(trackingId: string, url: string, sig: string | undefined, enrolment: { campaignContactId: string; stepId: string }): Promise<boolean> {
  if (sig) {
    const want = Buffer.from(signClickUrl(trackingId, url));
    const got = Buffer.from(sig);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  // Unsigned: an older email's link, unless we know this one went out signed.
  // A read that fails lets it through, because a dead link is the worse outcome.
  const { data } = await supabaseAdmin
    .from('campaign_activities')
    .select('occurred_at')
    .eq('campaign_contact_id', enrolment.campaignContactId)
    .eq('step_id', enrolment.stepId)
    .eq('activity_type', 'sent')
    .order('occurred_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  return !(data?.occurred_at && Date.parse(data.occurred_at) >= CLICK_SIGNED_SINCE);
}

export function isMachineUserAgent(ua: string | undefined): boolean {
  const v = (ua || '').trim();
  // No user agent at all is a script, not a mail client.
  if (!v) return true;
  // Apple Mail Privacy Protection's proxy sends exactly "Mozilla/5.0" and
  // nothing else; a real browser or mail client always adds platform tokens.
  if (v === 'Mozilla/5.0') return true;
  if (/GoogleImageProxy/i.test(v)) return false;
  return MACHINE_UA.test(v);
}

interface ParsedTrackingId { campaignContactId: string; stepId: string; userId?: string; email?: string }

/**
 * Parse and verify a tracking ID.
 * Format: base64url(campaignContactId:stepId:hmac), or for an unsubscribe
 * link base64url(campaignContactId:stepId:userId:email:hmac)
 */
export function parseTrackingId(trackingId: string): ParsedTrackingId | null {
  try {
    const decoded = Buffer.from(trackingId, 'base64url').toString('utf8');
    const parts = decoded.split(':');
    // Three parts, or five for an unsubscribe link, which also carries the
    // account and the address (generateUnsubscribeId).
    if (parts.length !== 3 && parts.length !== 5) return null;
    const hmac = parts.pop();
    const [campaignContactId, stepId, userId, email] = parts;

    if (!campaignContactId || !stepId || !hmac) return null;

    // Verify HMAC using a constant-time comparison — a plain `!==` compare
    // leaks timing information character-by-character, letting an attacker
    // forge a valid tracking id (and thus mutate another tenant's campaign
    // activity/unsubscribe state) via a timing side-channel.
    const payload = parts.join(':');
    const expectedHmac = crypto
      .createHmac('sha256', env.TRACKING_SECRET)
      .update(payload)
      .digest('hex')
      .slice(0, 16);

    const provided = Buffer.from(hmac, 'utf8');
    const expected = Buffer.from(expectedHmac, 'utf8');
    if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return null;

    return { campaignContactId, stepId, ...(userId && email ? { userId, email: decodeURIComponent(email) } : {}) };
  } catch {
    return null;
  }
}

/**
 * GET /api/track/open/:trackingId
 * Records an email open event and returns a 1x1 transparent pixel.
 */
/**
 * Proof that a request reached *this* application.
 *
 * A custom tracking domain is only activated once it has answered here, and
 * the body is checked for the marker rather than the status code: a parked
 * domain, a hosting placeholder or a catch-all CDN all return 200 happily,
 * and activating on one of those would break every link in every email the
 * account subsequently sends.
 *
 * Unauthenticated on purpose — the check runs from outside, against the
 * customer's own hostname, before anything trusts it.
 */
router.get('/health', (_req: Request, res: Response) => {
  res.type('text/plain').send(TRACKING_HEALTH_MARKER);
});

router.get('/open/:trackingId', async (req: Request, res: Response) => {
  // Always return the pixel immediately, even if tracking fails
  res.set({
    'Content-Type': 'image/gif',
    'Content-Length': String(TRANSPARENT_PIXEL.length),
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
  });

  const parsed = parseTrackingId(req.params.trackingId);
  if (!parsed) {
    return res.end(TRANSPARENT_PIXEL);
  }

  const { campaignContactId, stepId } = parsed;

  try {
    // Get campaign contact info
    const { data: cc } = await supabaseAdmin
      .from('campaign_contacts')
      .select('campaign_id, contact_id, campaigns(user_id, smtp_account_id)')
      .eq('id', campaignContactId)
      .single();

    if (!cc) {
      return res.end(TRANSPARENT_PIXEL);
    }

    // Atomically record the open, deduplicated against a partial unique index
    // (see migration 049) — a plain "count, then insert if zero" here lets two
    // near-simultaneous requests for the same tracking id (e.g. Apple Mail
    // Privacy Protection prefetching alongside the real client) both pass the
    // check before either insert lands, double-recording the open and firing
    // the webhook twice.
    // A scanner or privacy prefetch is kept apart (see isMachineUserAgent)
    // so it neither counts nor takes the slot the person's own open needs.
    const machine = isMachineUserAgent(req.headers['user-agent']);
    const { data: isNewOpen, error: openError } = await supabaseAdmin.rpc('record_tracking_event', {
      p_campaign_id: cc.campaign_id,
      p_campaign_contact_id: campaignContactId,
      p_contact_id: cc.contact_id,
      p_step_id: stepId,
      p_activity_type: machine ? 'machine_open' : 'opened',
      p_metadata: {
        ip: req.ip,
        user_agent: req.headers['user-agent'],
        ...(machine ? { machine: true } : {}),
      },
    });
    if (openError) console.error('Tracking open record error:', openError.message);

    if (isNewOpen && !machine) {
      // Update SSE health for the account that actually sent this email.
      // Look up the send activity first so SSE credits the right account when
      // a different sender was chosen by the Smart-Sharding Engine.
      // Newest send only: a step retried after a transient failure has
      // more than one 'sent' row, and .single() errors on two, which
      // quietly credited the open to the campaign's default mailbox.
      const { data: sendActivity } = await supabaseAdmin
        .from('campaign_activities')
        .select('metadata')
        .eq('campaign_contact_id', campaignContactId)
        .eq('step_id', stepId)
        .eq('activity_type', 'sent')
        .order('occurred_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const openSmtpId =
        sendActivity?.metadata?.smtp_account_id ||
        (cc as any).campaigns?.smtp_account_id;
      if (openSmtpId) {
        sse.recordOpen(openSmtpId).catch(() => {});
      }

      // Fire webhook event
      if ((cc as any).campaigns?.user_id) {
        fireEvent((cc as any).campaigns.user_id, 'email.opened', {
          campaign_id: cc.campaign_id,
          contact_id: cc.contact_id,
          step_id: stepId,
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.error('Tracking open error:', err);
  }

  return res.end(TRANSPARENT_PIXEL);
});

/**
 * GET /api/track/click/:trackingId?url=<base64url-encoded-url>.<signature>
 * Records a click event and redirects to the original URL.
 */
router.get('/click/:trackingId', async (req: Request, res: Response) => {
  const parsed = parseTrackingId(req.params.trackingId);
  const rawUrl = req.query.url;

  if (typeof rawUrl !== 'string' || !rawUrl) {
    return res.status(400).send('Missing URL');
  }
  const [encodedUrl, signature] = rawUrl.split('.');

  // Decode the original URL
  let originalUrl: string;
  try {
    originalUrl = Buffer.from(encodedUrl, 'base64url').toString('utf8');
  } catch {
    return res.status(400).send('Invalid URL');
  }

  // Validate URL to prevent open redirect
  try {
    const parsed_url = new URL(originalUrl);
    if (!['http:', 'https:'].includes(parsed_url.protocol)) {
      return res.status(400).send('Invalid URL protocol');
    }
  } catch {
    return res.status(400).send('Invalid URL format');
  }

  // An unsigned or forged id must not bounce visitors to an arbitrary URL
  // from our domain (open redirect).
  if (!parsed) {
    return res.status(400).send('Invalid link');
  }
  // Nor may a real id with somebody else's destination swapped in.
  if (!(await clickIsOurs(req.params.trackingId, originalUrl, signature, parsed).catch(() => true))) {
    return res.status(400).send('Invalid link');
  }

  const { campaignContactId, stepId } = parsed;

  try {
    // Get campaign contact info
    const { data: cc } = await supabaseAdmin
      .from('campaign_contacts')
      .select('campaign_id, contact_id, campaigns(user_id)')
      .eq('id', campaignContactId)
      .single();

    if (cc) {
      // Atomically record the click, deduplicated against a partial unique
      // index (see migration 049) — see the open handler above for why a
      // count-then-insert check is unsafe here (e.g. Outlook Safe Links
      // prefetching a link right before the user's own click).
      //
      // A scanner's click is recorded apart and not counted: by user agent,
      // or by arriving within seconds of the send, which no person manages
      // but a gateway checking every link on delivery always does.
      let machine: false | 'user_agent' | 'too_soon' = isMachineUserAgent(req.headers['user-agent']) ? 'user_agent' : false;
      if (!machine) {
        const { data: lastSend } = await supabaseAdmin
          .from('campaign_activities')
          .select('occurred_at')
          .eq('campaign_contact_id', campaignContactId)
          .eq('step_id', stepId)
          .eq('activity_type', 'sent')
          .order('occurred_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const sentAt = lastSend?.occurred_at ? Date.parse(lastSend.occurred_at) : NaN;
        if (Number.isFinite(sentAt) && Date.now() - sentAt < CLICK_MIN_SECONDS_AFTER_SEND * 1000) machine = 'too_soon';
      }
      const { data: isNewClick, error: clickError } = await supabaseAdmin.rpc('record_tracking_event', {
        p_campaign_id: cc.campaign_id,
        p_campaign_contact_id: campaignContactId,
        p_contact_id: cc.contact_id,
        p_step_id: stepId,
        p_activity_type: machine ? 'machine_click' : 'clicked',
        p_metadata: {
          url: originalUrl,
          ip: req.ip,
          user_agent: req.headers['user-agent'],
          ...(machine ? { machine: true, machine_reason: machine } : {}),
        },
      });
      if (clickError) console.error('Tracking click record error:', clickError.message);

      if (isNewClick && !machine) {
        // Fire webhook event
        if ((cc as any).campaigns?.user_id) {
          fireEvent((cc as any).campaigns.user_id, 'email.clicked', {
            campaign_id: cc.campaign_id,
            contact_id: cc.contact_id,
            step_id: stepId,
            url: originalUrl,
          }).catch(() => {});
        }
      }
    }
  } catch (err) {
    console.error('Tracking click error:', err);
  }

  return res.redirect(302, originalUrl);
});

/**
 * GET /api/track/unsubscribe/:trackingId
 * Unsubscribe a contact from further emails. Shows confirmation page.
 */
/** `gone`: the enrolment was deleted and the link is too old to say who it was for. */
type UnsubscribeOutcome = 'done' | 'failed' | 'gone';

async function performUnsubscribe({ campaignContactId, stepId, userId: linkUserId, email: linkEmail }: ParsedTrackingId, method: string): Promise<UnsubscribeOutcome> {
  try {
    const { data: cc, error: lookupError } = await supabaseAdmin
      .from('campaign_contacts')
      .select('campaign_id, contact_id, status, campaigns(user_id)')
      .eq('id', campaignContactId)
      .single();
    // A failed lookup must not read as "nothing to do": the person would be
    // told they are unsubscribed while nothing was recorded.
    if (lookupError && lookupError.code !== 'PGRST116') throw lookupError;

    /*
     * Once is enough.
     *
     * The same link is hit more than once as a matter of course: Gmail's
     * one-click POST and then the person opening the link anyway, a mail
     * scanner pre-fetching it, a second click to be sure. Each used to log
     * a fresh 'unsubscribed' activity and fire lead.unsubscribed again, so
     * an integration downstream saw three unsubscribes from one person and
     * the campaign's unsubscribe count read three.
     */
    if (cc && cc.status === 'unsubscribed') return 'done';

    // Taken out of the campaign, or the campaign was deleted, since the email
    // went out. The link still says who asked, so they are stopped everywhere.
    if (!cc) {
      if (!linkUserId || !linkEmail) return 'gone';
      const { error: contactError } = await supabaseAdmin
        .from('contacts')
        .update({ is_unsubscribed: true })
        .eq('user_id', linkUserId)
        .eq('email', linkEmail);
      if (contactError) throw contactError;
      await suppressionService.add(linkUserId, linkEmail, 'unsubscribed');
      return 'done';
    }

    if (cc) {
      // The contact flag goes first and the status last: the status is what
      // the early return above keys on, so if either write fails a retry
      // (Gmail re-POSTs, a second click) runs the whole thing again.
      const { error: flagError } = await supabaseAdmin
        .from('contacts')
        .update({ is_unsubscribed: true })
        .eq('id', cc.contact_id);
      if (flagError) throw flagError;

      const { error: statusError } = await supabaseAdmin
        .from('campaign_contacts')
        .update({ status: 'unsubscribed', next_send_at: null })
        .eq('id', campaignContactId);
      if (statusError) throw statusError;

      checkAndAutoCompleteCampaign(cc.campaign_id).catch(() => {});

      await supabaseAdmin
        .from('campaign_activities')
        .insert({
          campaign_id: cc.campaign_id,
          campaign_contact_id: campaignContactId,
          contact_id: cc.contact_id,
          step_id: stepId,
          activity_type: 'unsubscribed',
          occurred_at: new Date().toISOString(),
          metadata: { method },
        });

      const userId = (cc as any).campaigns?.user_id;
      if (userId) {
        // Add to global suppression list so future campaigns skip this contact
        const { data: contactRow } = await supabaseAdmin
          .from('contacts')
          .select('email')
          .eq('id', cc.contact_id)
          .single();
        if (contactRow?.email) {
          // Logged, not swallowed: the contact flag above still stops every
          // campaign, but a missing suppression row is worth knowing about.
          suppressionService.add(userId, contactRow.email, 'unsubscribed').catch((e: any) => {
            console.error(`[Unsubscribe] Could not add ${contactRow.email} to the suppression list: ${e?.message || e}`);
          });
        }

        fireEvent(userId, 'lead.unsubscribed', {
          campaign_id: cc.campaign_id,
          contact_id: cc.contact_id,
        }).catch(() => {});
      }
    }
    return 'done';
  } catch (err) {
    console.error('Unsubscribe error:', err);
    return 'failed';
  }
}

/**
 * POST /api/track/unsubscribe/:trackingId
 * RFC 8058 one-click unsubscribe — Gmail/Yahoo/Outlook POST here (required for
 * bulk-sender compliance). Performs the unsubscribe and returns 200.
 */
/*
 * The page is the same shell for every state; only the card changes.
 */
function unsubscribePage(card: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Unsubscribe - Sincerely</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;background:linear-gradient(135deg,#f0f0ff 0%,#f9fafb 50%,#fff5f5 100%);color:#111;padding:1rem}
  .card{text-align:center;padding:2.5rem 2rem;max-width:420px;width:100%;background:#fff;border-radius:20px;box-shadow:0 4px 24px rgba(99,102,241,.08),0 1px 4px rgba(0,0,0,.06)}
  .icon-wrap{width:64px;height:64px;border-radius:50%;background:linear-gradient(135deg,#6366F1,#8B5CF6);display:flex;align-items:center;justify-content:center;margin:0 auto 1.25rem}
  .icon-wrap svg{width:32px;height:32px;stroke:#fff;stroke-width:2.5;fill:none;stroke-linecap:round;stroke-linejoin:round}
  h1{font-size:1.3rem;font-weight:700;color:#111;margin-bottom:.625rem;letter-spacing:-.01em}
  p{color:#6b7280;font-size:.875rem;line-height:1.6}
  .divider{width:48px;height:2px;background:linear-gradient(90deg,#6366F1,#8B5CF6);border-radius:2px;margin:1.25rem auto}
  .footer{margin-top:2rem;font-size:.75rem;color:#9ca3af}
  .footer a{color:#6366F1;text-decoration:none;font-weight:500}
</style>
<style>
  button{margin-top:1.25rem;font:inherit;font-size:.9rem;font-weight:600;color:#fff;background:linear-gradient(135deg,#6366F1,#8B5CF6);border:0;border-radius:10px;padding:.7rem 1.4rem;cursor:pointer;min-height:44px}
  button:focus-visible{outline:3px solid #a5b4fc;outline-offset:2px}
</style>
</head><body>
<main class="card">${card}</main>
<div class="footer">Powered by <a href="https://usesincerely.com" target="_blank" rel="noopener">Sincerely</a></div>
</body></html>`;
}

const DONE_CARD = `
  <div class="icon-wrap" aria-hidden="true">
    <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
  </div>
  <h1>You're unsubscribed</h1>
  <div class="divider"></div>
  <p>You've been successfully removed from this mailing list and won't receive any more emails from this campaign.</p>
  <p style="margin-top:.75rem">If this was a mistake, please reply directly to the sender's email to be re-added.</p>`;

const GONE_CARD = `
  <h1>This link has expired</h1>
  <div class="divider"></div>
  <p>The campaign this email came from no longer exists, so nobody was unsubscribed. If you are still getting emails, reply to the latest one and ask to be removed, or use the link in it.</p>`;

const FAILED_CARD = `
  <h1>Something went wrong</h1>
  <div class="divider"></div>
  <p>We could not process your unsubscribe. Please try the link again in a moment.</p>`;

/**
 * POST /api/track/unsubscribe/:trackingId
 *
 * Two callers. Gmail, Yahoo and Outlook POST here for RFC 8058 one-click
 * unsubscribe (required for bulk senders) and want a bare 200. The
 * confirmation page below POSTs here too, from a person's button press,
 * and wants a page back.
 */
router.post('/unsubscribe/:trackingId', async (req: Request, res: Response) => {
  const parsed = parseTrackingId(req.params.trackingId);
  const fromPage = req.body?.confirm === 'yes';
  if (!parsed) {
    return fromPage
      ? res.status(400).send(unsubscribePage('<h1>Invalid link</h1>'))
      : res.status(400).json({ error: 'Invalid link' });
  }
  const outcome = await performUnsubscribe(parsed, fromPage ? 'link_click' : 'one_click');
  if (outcome === 'gone') {
    return fromPage ? res.status(410).send(unsubscribePage(GONE_CARD)) : res.status(410).json({ error: 'This link has expired' });
  }
  const ok = outcome === 'done';
  if (fromPage) return res.status(ok ? 200 : 500).send(unsubscribePage(ok ? DONE_CARD : FAILED_CARD));
  if (!ok) return res.status(500).json({ error: 'Could not unsubscribe, please retry' });
  return res.status(200).json({ ok: true });
});

/**
 * GET /api/track/unsubscribe/:trackingId
 *
 * Asks, and does not act. Corporate mail filters (Microsoft Safe Links,
 * Mimecast, Proofpoint) open every link in a message before the person
 * sees it, and a GET that unsubscribed meant prospects behind those
 * filters were unsubscribed on delivery, without ever choosing to be. The
 * button POSTs, which scanners do not do. One press, no typing.
 */
router.get('/unsubscribe/:trackingId', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const parsed = parseTrackingId(req.params.trackingId);
  if (!parsed) return res.status(400).send(unsubscribePage('<h1>Invalid link</h1>'));

  // Already done (one-click from the inbox, or an earlier press): say so.
  const { data: cc } = await supabaseAdmin
    .from('campaign_contacts').select('status')
    .eq('id', parsed.campaignContactId).maybeSingle();
  if (cc?.status === 'unsubscribed') return res.send(unsubscribePage(DONE_CARD));

  const action = `${req.baseUrl}/unsubscribe/${encodeURIComponent(req.params.trackingId)}`;
  return res.send(unsubscribePage(`
  <h1>Unsubscribe from these emails?</h1>
  <div class="divider"></div>
  <p>Press the button and you won't receive any more emails from this campaign.</p>
  <form method="POST" action="${action}">
    <input type="hidden" name="confirm" value="yes">
    <button type="submit">Unsubscribe</button>
  </form>`));
});

export { router as trackingRoutes };
