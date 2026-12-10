import { Response, NextFunction } from 'express';
import { AuthRequest } from '../middleware/auth.middleware.js';
import * as saraService from '../services/sara.service.js';

export const saraController = {
  async getQueue(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const filters = {
        intent: req.query.intent as string | undefined,
        status: req.query.status as string | undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : undefined,
        offset: req.query.offset ? parseInt(req.query.offset as string, 10) : undefined,
      };
      const result = await saraService.getQueue(req.userId!, filters);
      res.json(result);
    } catch (err) { next(err); }
  },

  async getStats(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const stats = await saraService.getQueueStats(req.userId!);
      res.json(stats);
    } catch (err) { next(err); }
  },

  async classify(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { messageId } = req.params;
      const result = await saraService.processReply(messageId, req.userId!);
      res.json(result);
    } catch (err) { next(err); }
  },

  async approve(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { messageId } = req.params;
      const { edited_reply, smtp_account_id } = req.body || {};
      await saraService.approveReply(
        messageId,
        req.userId!,
        typeof edited_reply === 'string' ? edited_reply : undefined,
        typeof smtp_account_id === 'string' && smtp_account_id ? smtp_account_id : null,
      );
      res.status(204).send();
    } catch (err) { next(err); }
  },

  async dismiss(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { messageId } = req.params;
      await saraService.dismissReply(messageId, req.userId!);
      res.status(204).send();
    } catch (err) { next(err); }
  },

  async generateEmail(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { goal, tone, product, audience, extra } = req.body;
      if (!goal) return res.status(400).json({ error: 'goal is required' });
      const result = saraService.generateCampaignEmail({ goal, tone: tone || 'professional', product, audience, extra });
      res.json(result);
    } catch (err) { next(err); }
  },
};
