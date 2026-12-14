import { Router } from 'express';
import type { Response, NextFunction } from 'express';
import { campaignsController } from '../controllers/campaigns.controller.js';
import type { AuthRequest } from '../middleware/auth.middleware.js';
import { applyContentRewrites } from '../services/content-check.service.js';
import { experimentsService } from '../services/experiments.service.js';

export const campaignRoutes = Router();

// Campaign CRUD
campaignRoutes.get('/', campaignsController.list);
// Relay drafts a sequence for a list (returns a draft; saves nothing to a campaign).
campaignRoutes.post('/write-sequence', campaignsController.writeSequence);
// Every email as one real contact will get it - for a builder that has not
// saved yet, from the steps it sends (services/campaign-preview).
campaignRoutes.post('/preview', campaignsController.previewDraft);
campaignRoutes.get('/:id', campaignsController.get);
campaignRoutes.post('/', campaignsController.create);
campaignRoutes.put('/:id', campaignsController.update);
campaignRoutes.delete('/:id', campaignsController.delete);

// Clone
campaignRoutes.post('/:id/clone', campaignsController.clone);

// What the copy asks for vs. what the audience can answer — read before launch
campaignRoutes.get('/:id/personalization', campaignsController.personalizationAudit);
campaignRoutes.post('/:id/preview', campaignsController.preview);

// Settle an A/B test — allowed while running, which is the only useful time
campaignRoutes.post('/:id/steps/:stepId/promote-variant', campaignsController.promoteAbVariant);

// Whether a running campaign is actually running, and what one can reach.
campaignRoutes.get('/:id/health', campaignsController.health);
campaignRoutes.get('/:id/reach', campaignsController.reach);

// Lifecycle
campaignRoutes.post('/:id/launch', campaignsController.launch);
// The launch review's "Apply rewrites": plain words for spam-trigger phrases.
/* ── Let Relay improve this campaign (services/experiments) ───────── */
campaignRoutes.get('/:id/improve', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try { res.json(await experimentsService.status(req.userId!, req.params.id)); } catch (err) { next(err); }
});
campaignRoutes.put('/:id/improve', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const patch: { enabled?: boolean; auto?: boolean } = {};
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (typeof req.body?.auto === 'boolean') patch.auto = req.body.auto;
    res.json(await experimentsService.configure(req.userId!, req.params.id, patch));
  } catch (err) { next(err); }
});
campaignRoutes.post('/:id/improve/:experimentId/approve', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const edits = req.body && (typeof req.body.subject === 'string' || typeof req.body.body_html === 'string')
      ? { subject: typeof req.body.subject === 'string' ? req.body.subject : undefined, body_html: typeof req.body.body_html === 'string' ? req.body.body_html : undefined }
      : undefined;
    await experimentsService.approve(req.userId!, req.params.experimentId, edits);
    res.json(await experimentsService.status(req.userId!, req.params.id));
  } catch (err) { next(err); }
});
campaignRoutes.post('/:id/improve/:experimentId/stop', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try { await experimentsService.stop(req.userId!, req.params.experimentId); res.json(await experimentsService.status(req.userId!, req.params.id)); } catch (err) { next(err); }
});
campaignRoutes.post('/:id/improve/:experimentId/undo', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try { await experimentsService.undo(req.userId!, req.params.experimentId); res.json(await experimentsService.status(req.userId!, req.params.id)); } catch (err) { next(err); }
});

campaignRoutes.post('/:id/content-fixes', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await applyContentRewrites(req.userId!, req.params.id));
  } catch (err) { next(err); }
});
campaignRoutes.post('/:id/pause', campaignsController.pause);
campaignRoutes.post('/:id/resume', campaignsController.resume);
campaignRoutes.post('/:id/cancel', campaignsController.cancel);
campaignRoutes.post('/:id/retry-errors', campaignsController.retryErrors);
campaignRoutes.post('/:id/pause-contacts', campaignsController.pauseContacts);
campaignRoutes.post('/:id/resume-paused', campaignsController.resumePaused);
campaignRoutes.get('/:id/forecast', campaignsController.forecast);

// Steps
campaignRoutes.get('/:id/steps', campaignsController.getSteps);
campaignRoutes.post('/:id/steps', campaignsController.addStep);
campaignRoutes.put('/:id/steps/reorder', campaignsController.reorderSteps);
// The whole sequence at once - the only way to add, remove or move steps
// once a campaign has launched (services/live-sequence).
campaignRoutes.put('/:id/sequence', campaignsController.saveSequence);
// Live editing with the effect shown first (services/live-edit): what a
// save would do to whom, who has had / is waiting for each step, and the
// campaign's change history with undo for the newest change.
campaignRoutes.post('/:id/sequence/preview', campaignsController.previewSequence);
campaignRoutes.get('/:id/step-counts', campaignsController.stepCounts);
campaignRoutes.get('/:id/changes', campaignsController.changes);
campaignRoutes.post('/:id/changes/:changeId/undo', campaignsController.undoChange);
campaignRoutes.put('/:id/steps/:stepId', campaignsController.updateStep);
campaignRoutes.delete('/:id/steps/:stepId', campaignsController.deleteStep);

// Campaign contacts
campaignRoutes.get('/:id/contacts', campaignsController.getContacts);
campaignRoutes.post('/:id/contacts', campaignsController.addContacts);
campaignRoutes.post('/:id/enroll', campaignsController.enrollContacts);
campaignRoutes.delete('/:id/contacts', campaignsController.removeContacts);

// Test email
campaignRoutes.post('/:id/test-email', campaignsController.sendTest);

// Sender pool (rotation)
campaignRoutes.get('/:id/sender-pool', campaignsController.getSenderPool);
campaignRoutes.put('/:id/sender-pool', campaignsController.setSenderPool);

// Inbound webhook token (for webhook_wait steps)
campaignRoutes.get('/:id/webhook-token', campaignsController.getWebhookToken);
