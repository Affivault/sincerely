import { milestone } from '../services/activation.service.js';
import { withAutoSignature, campaignSignatureUse } from '@lemlist/shared';
import { Response, NextFunction } from 'express';
import { AuthRequest } from '../middleware/auth.middleware.js';
import { campaignsService } from '../services/campaigns.service.js';
import { sequenceWriterService } from '../services/sequence-writer.service.js';
import { campaignStepsService } from '../services/campaign-steps.service.js';
import { liveEditService } from '../services/live-edit.service.js';
import { campaignContactsService } from '../services/campaign-contacts.service.js';
import { resumePausedContacts, pauseEnrolments } from '../services/account-pause.service.js';
import { campaignForecast } from '../services/forecast.service.js';
import { campaignHealthService } from '../services/campaign-health.service.js';
import { supabaseAdmin } from '../config/supabase.js';
import { decrypt } from '../utils/encryption.js';
import { sendViaSmtp, formatFromHeader, describeSmtpError } from '../services/email-sender.service.js';
import { billingService } from '../services/billing.service.js';
import * as sse from '../services/sse.service.js';
import { getInboundWebhookToken } from '../utils/inbound-webhook-token.js';
import { env } from '../config/env.js';
import { selectInChunks } from '../utils/batch.js';
import { previewWithSampleData, htmlToText, testSender } from '../services/sequence.service.js';
import { previewAsContact } from '../services/campaign-preview.service.js';
import { mailboxSecret } from '../services/mailbox-oauth.service.js';

/* Writing with an AI model costs money per call (free tiers have daily caps); a stuck button or a loop should
   not. Twenty drafts an hour is far beyond anyone iterating by hand. */
const writeLog = new Map<string, number[]>();
function allowWrite(userId: string): boolean {
  const now = Date.now();
  const recent = (writeLog.get(userId) || []).filter((t) => now - t < 3_600_000);
  if (recent.length >= 20) { writeLog.set(userId, recent); return false; }
  recent.push(now);
  writeLog.set(userId, recent);
  return true;
}

export const campaignsController = {
  async writeSequence(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      if (!allowWrite(req.userId!)) {
        res.status(429).json({ error: 'Relay has written 20 sequences in the last hour - give it a few minutes.' });
        return;
      }
      res.json(await sequenceWriterService.write(req.userId!, req.body || {}));
    } catch (err) { next(err); }
  },

  // Campaign CRUD
  async list(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await campaignsService.list(req.userId!, req.query as any);
      res.json(result);
    } catch (err) { next(err); }
  },

  async get(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const campaign = await campaignsService.get(req.userId!, req.params.id);
      res.json(campaign);
    } catch (err) { next(err); }
  },

  async create(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const campaign = await campaignsService.create(req.userId!, req.body);
      res.status(201).json(campaign);
    } catch (err) { next(err); }
  },

  async update(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const campaign = await campaignsService.update(req.userId!, req.params.id, req.body);
      res.json(campaign);
    } catch (err) { next(err); }
  },

  async delete(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.delete(req.userId!, req.params.id);
      res.status(204).send();
    } catch (err) { next(err); }
  },

  // Clone
  async clone(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const campaign = await campaignsService.clone(req.userId!, req.params.id);
      res.status(201).json(campaign);
    } catch (err) { next(err); }
  },

  // Lifecycle
  async personalizationAudit(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      res.json(await campaignsService.personalizationAudit(req.userId!, req.params.id));
    } catch (err) { next(err); }
  },

  /** The saved campaign, as one contact will receive it. */
  async preview(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const b = req.body || {};
      res.json(await previewAsContact(req.userId!, {
        campaignId: req.params.id,
        contactId: String(b.contact_id || ''),
        // A draft open in the builder previews what is on screen, not what was last saved.
        steps: Array.isArray(b.steps) ? b.steps : null,
        senderPoolIds: Array.isArray(b.sender_pool_ids) ? b.sender_pool_ids : null,
        smtpAccountId: typeof b.smtp_account_id === 'string' ? b.smtp_account_id : null,
        audienceContactIds: Array.isArray(b.audience_contact_ids) ? b.audience_contact_ids : null,
        includeUnsubscribe: typeof b.include_unsubscribe === 'boolean' ? b.include_unsubscribe : null,
      }));
    } catch (err) { next(err); }
  },

  /** A campaign that does not exist yet: the builder sends everything it has. */
  async previewDraft(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const b = req.body || {};
      res.json(await previewAsContact(req.userId!, {
        contactId: String(b.contact_id || ''),
        steps: Array.isArray(b.steps) ? b.steps : [],
        senderPoolIds: Array.isArray(b.sender_pool_ids) ? b.sender_pool_ids : [],
        smtpAccountId: typeof b.smtp_account_id === 'string' ? b.smtp_account_id : null,
        audienceContactIds: Array.isArray(b.audience_contact_ids) ? b.audience_contact_ids : [],
        includeUnsubscribe: b.include_unsubscribe === true,
      }));
    } catch (err) { next(err); }
  },

  /** End an A/B test by making one variant the live copy. */
  async promoteAbVariant(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const step = await campaignsService.promoteAbVariant(
        req.userId!, req.params.id, req.params.stepId, req.body.variant,
      );
      res.json(step);
    } catch (err) { next(err); }
  },

  async launch(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      void milestone(req.userId!, 'launch_attempt');
      const campaign = await campaignsService.launch(req.userId!, req.params.id, {
        acknowledgeWarnings: req.body?.acknowledge_warnings === true,
      });
      void milestone(req.userId!, 'launched');
      res.json(campaign);
    } catch (err) {
      void milestone(req.userId!, 'launch_failed');
      next(err);
    }
  },

  /** Whether this running campaign is actually running. */
  async health(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      res.json(await campaignHealthService.get(req.userId!, req.params.id));
    } catch (err) { next(err); }
  },

  /** How far this campaign's sending capacity reaches. Asked before an add. */
  async reach(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      res.json(await campaignHealthService.reach(req.userId!, req.params.id));
    } catch (err) { next(err); }
  },

  async pause(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const campaign = await campaignsService.pause(req.userId!, req.params.id);
      res.json(campaign);
    } catch (err) { next(err); }
  },

  async resume(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const campaign = await campaignsService.resume(req.userId!, req.params.id);
      res.json(campaign);
    } catch (err) { next(err); }
  },

  async cancel(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const campaign = await campaignsService.cancel(req.userId!, req.params.id);
      res.json(campaign);
    } catch (err) { next(err); }
  },

  async retryErrors(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await campaignsService.retryErrors(req.userId!, req.params.id);
      res.json(result);
    } catch (err) { next(err); }
  },

  async forecast(req: AuthRequest, res: Response, next: NextFunction) {
    try { res.json(await campaignForecast(req.userId!, req.params.id)); } catch (err) { next(err); }
  },

  /** Stop named people in this campaign only; the campaign keeps running for everyone else. */
  async pauseContacts(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown) => typeof x === 'string') : [];
      if (ids.length === 0) return res.status(400).json({ error: 'Say which people to stop.' });
      const paused = await pauseEnrolments(req.userId!, req.params.id, ids);
      res.json({ paused });
    } catch (err) { next(err); }
  },

  async resumePaused(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown) => typeof x === 'string') : undefined;
      // An explicit empty selection means "nobody"; only an absent list means "all".
      if (ids && ids.length === 0) return res.json({ resumed: 0 });
      const resumed = await resumePausedContacts(req.userId!, req.params.id, ids);
      res.json({ resumed });
    } catch (err) { next(err); }
  },

  // Steps
  async getSteps(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertOwnership(req.userId!, req.params.id);
      const steps = await campaignStepsService.list(req.params.id);
      res.json(steps);
    } catch (err) { next(err); }
  },

  async addStep(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertEditableSteps(req.userId!, req.params.id);
      const step = await campaignStepsService.add(req.params.id, req.body);
      res.status(201).json(step);
    } catch (err) { next(err); }
  },

  async updateStep(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      // A launched campaign's steps can still have their wording fixed; see
      // editableStepPatch for what is allowed and why.
      const patch = await campaignsService.editableStepPatch(req.userId!, req.params.id, req.params.stepId, req.body);
      const step = await campaignStepsService.update(req.params.id, req.params.stepId, patch);
      res.json(step);
    } catch (err) { next(err); }
  },

  async deleteStep(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertEditableSteps(req.userId!, req.params.id);
      await campaignStepsService.delete(req.params.id, req.params.stepId);
      res.status(204).send();
    } catch (err) { next(err); }
  },

  /**
   * The whole sequence in one save, at any stage before the campaign
   * finishes: add, remove, reorder and reword steps on a running campaign
   * without pausing it. See services/live-sequence for how people part-way
   * through keep their place.
   */
  async saveSequence(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      res.json(await liveEditService.save(req.userId!, req.params.id, req.body || {}));
    } catch (err) { next(err); }
  },

  /** What a save would do, in people, before it is made (services/live-edit). */
  async previewSequence(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      res.json(await liveEditService.preview(req.userId!, req.params.id, req.body || {}));
    } catch (err) { next(err); }
  },

  async stepCounts(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      res.json(await liveEditService.stepCounts(req.userId!, req.params.id));
    } catch (err) { next(err); }
  },

  async changes(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      res.json(await liveEditService.history(req.userId!, req.params.id));
    } catch (err) { next(err); }
  },

  async undoChange(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      res.json(await liveEditService.undo(req.userId!, req.params.id, req.params.changeId));
    } catch (err) { next(err); }
  },

  async reorderSteps(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertEditableSteps(req.userId!, req.params.id);
      await campaignStepsService.reorder(req.params.id, req.body.step_ids);
      res.status(204).send();
    } catch (err) { next(err); }
  },

  // Campaign contacts
  async getContacts(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertOwnership(req.userId!, req.params.id);
      const result = await campaignContactsService.list(req.params.id, req.query as any);
      res.json(result);
    } catch (err) { next(err); }
  },

  async addContacts(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertOwnership(req.userId!, req.params.id);
      // Answers with the result rather than 204: the count and the skip
      // reasons were being computed and then thrown away at the door.
      const result = await campaignContactsService.add(req.params.id, req.body.contact_ids);
      res.json(result);
    } catch (err) { next(err); }
  },

  /** POST /campaigns/:id/enroll — add contacts to the bound list AND enroll them */
  async enrollContacts(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertOwnership(req.userId!, req.params.id);
      const result = await campaignContactsService.enroll(req.params.id, req.body.contact_ids);
      res.json(result);
    } catch (err) { next(err); }
  },

  async removeContacts(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertOwnership(req.userId!, req.params.id);
      await campaignContactsService.remove(req.params.id, req.body.contact_ids);
      res.status(204).send();
    } catch (err) { next(err); }
  },

  // Send test email
  async sendTest(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { to, subject, body_html, smtp_account_id } = req.body;
      if (!to || !subject || !body_html || !smtp_account_id) {
        return res.status(400).json({ error: 'to, subject, body_html, and smtp_account_id are required' });
      }

      const { data: account } = await supabaseAdmin
        .from('smtp_accounts')
        .select('*')
        .eq('id', smtp_account_id)
        .eq('user_id', req.userId!)
        .single();
      if (!account) return res.status(404).json({ error: 'SMTP account not found' });

      // Decrypt before reserving quota — an undecryptable password (rotated
      // ENCRYPTION_KEY, corrupted ciphertext) must fail before a quota unit
      // is spent, not after, or every retry burns quota for zero emails sent.
      let password: string;
      try {
        password = await mailboxSecret(account.smtp_pass_encrypted);
      } catch (decryptErr: any) {
        return res.status(500).json({ error: `Failed to decrypt SMTP password: ${decryptErr.message}` });
      }

      // Test sends deliver real email to arbitrary recipients — they count
      // against the monthly cap like any other send.
      if (!(await billingService.reserveEmailQuota(req.userId!))) {
        return res.status(403).json({
          error: "You've reached your monthly email limit. Upgrade to send more.",
          code: 'UPGRADE_REQUIRED',
        });
      }
      // The same From a real send uses. The label is an internal nickname
      // ("Main inbox"), and a test that arrives from it shows the recipient
      // a name the campaign itself never will.
      const fromAddress = formatFromHeader(account.from_name || account.label, account.email_address);
      // Fill merge tags with sample data, matching the SMTP-account-level test
      // endpoint — otherwise this would ship raw literal {{first_name}}-style
      // tags to the test recipient instead of a readable preview.
      const sender = await testSender(req.userId!, account);
      const previewSubject = previewWithSampleData(subject, 'preview', sender);
      // Signed on its own as the real first email would be (the mailbox's
      // "add it to" setting), unless the copy places {{signature}} itself.
      const previewHtml = previewWithSampleData(
        sender.signature ? withAutoSignature(body_html, campaignSignatureUse(account), 'new') : body_html,
        'preview', sender);
      try {
        await sendViaSmtp({
          smtpHost: account.smtp_host,
          smtpPort: account.smtp_port,
          smtpSecure: account.smtp_secure,
          smtpUser: account.smtp_user,
          smtpPass: password,
          from: fromAddress,
          to,
          subject: `[TEST] ${previewSubject}`,
          html: previewHtml,
          text: htmlToText(previewHtml),
          replyTo: account.reply_to || undefined,
          // Interactive: answer well inside the browser's 30s timeout.
          timeoutMs: 12000,
        });
      } catch (sendErr) {
        await billingService.refundEmailQuota(req.userId!);
        return res.status(502).json({ error: describeSmtpError(sendErr) });
      }

      res.json({ success: true, message: `Test email sent to ${to}` });
    } catch (err) { next(err); }
  },

  // Sender pool (rotation)
  async getSenderPool(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertOwnership(req.userId!, req.params.id);
      const pool = await sse.getCampaignPool(req.params.id);
      res.json(pool);
    } catch (err) { next(err); }
  },

  // Inbound webhook token — lets the owner configure an external system to
  // call back into POST /api/webhooks/inbound/:id with proof it's authorized.
  async getWebhookToken(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertOwnership(req.userId!, req.params.id);
      const token = getInboundWebhookToken(req.params.id);
      res.json({
        token,
        url: `${env.API_BASE_URL}/api/webhooks/inbound/${req.params.id}?token=${token}`,
      });
    } catch (err) { next(err); }
  },

  async setSenderPool(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await campaignsService.assertOwnership(req.userId!, req.params.id);
      // De-duplicate: a repeated id made the ownership count come up short and
      // a perfectly valid pool was rejected as "not found".
      const raw = req.body.smtp_account_ids;
      const accountIds: string[] = Array.isArray(raw) ? [...new Set(raw.filter((x: unknown): x is string => typeof x === 'string'))] : [];
      if (accountIds.length > 0) {
        const owned = await selectInChunks(accountIds, (slice) =>
          supabaseAdmin.from('smtp_accounts').select('id').eq('user_id', req.userId!).in('id', slice));
        if (owned.length !== accountIds.length) {
          return res.status(404).json({
            error: `${accountIds.length - owned.length} of the ${accountIds.length} selected mailboxes could not be found. They may have been removed - refresh and pick again.`,
          });
        }
      }
      await sse.setCampaignPool(req.params.id, accountIds);
      res.status(204).send();
    } catch (err) { next(err); }
  },
};
