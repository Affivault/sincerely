import { Router, Request, Response } from 'express';
import { supabaseAdmin } from '../config/supabase.js';
import { resumeWebhookWait } from '../services/sequence.service.js';
import { isValidInboundWebhookToken } from '../utils/inbound-webhook-token.js';

/**
 * Inbound Webhook Routes
 *
 * Public endpoint for external systems to send webhook events that
 * can resume contacts in WebhookWait steps.
 *
 * POST /api/webhooks/inbound/:campaignId?token=<see getInboundWebhookToken>
 * Body: { event: string, contact_email: string, data?: any }
 */
export const webhookInboundRoutes = Router();

webhookInboundRoutes.post('/:campaignId', async (req: Request, res: Response) => {
  try {
    const { campaignId } = req.params;
    const token = (req.query.token as string) ?? req.get('X-Webhook-Token');

    if (!isValidInboundWebhookToken(campaignId, token)) {
      res.status(401).json({ error: 'Invalid or missing webhook token' });
      return;
    }

    const { event, contact_email, data } = req.body;

    if (!event || !contact_email) {
      res.status(400).json({ error: 'event and contact_email are required' });
      return;
    }

    /*
     * The enrolment waiting for this event, found by the person's email in
     * the same query. It used to read every waiting enrolment first and then
     * look their contacts up by id: past PostgREST's 1,000-row page the
     * person was simply not in the first read, and a long id list could
     * outgrow the URL. ILIKE with its wildcards escaped is a case-blind
     * equals: stored emails are not all lowercase.
     */
    const normalizedEmail = String(contact_email).trim().toLowerCase();
    const pattern = normalizedEmail.replace(/([%_\\])/g, '\\$1');
    const { data: waiting, error: waitingErr } = await supabaseAdmin
      .from('campaign_contacts')
      .select('id, contact_id, contacts!inner(email)')
      .eq('campaign_id', campaignId)
      .eq('waiting_for_webhook', event)
      .ilike('contacts.email', pattern)
      .limit(50);
    if (waitingErr) throw new Error(waitingErr.message);

    if (!waiting || waiting.length === 0) {
      res.status(200).json({ matched: 0, message: 'Contact not found or not waiting' });
      return;
    }

    let resumed = 0;
    for (const cc of waiting as any[]) {
      await resumeWebhookWait(cc.id, event);
      resumed++;
    }

    res.json({ matched: resumed, message: `Resumed ${resumed} contact(s)` });
  } catch (err: any) {
    console.error('[Webhook Inbound] Error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});
