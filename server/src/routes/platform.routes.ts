import { supabaseAdmin } from '../config/supabase.js';
import { z } from 'zod';
import { Router } from 'express';
import { platformSettings } from '../services/platform-settings.service.js';

/*
 * What the app needs to know before anyone signs in: whether sign-ups are
 * open, the owners' announcement, and the live prices and plan limits.
 * Public, and nothing in it is private.
 */
export const platformRoutes = Router();

platformRoutes.get('/', async (_req, res, next) => {
  try {
    res.set('Cache-Control', 'public, max-age=30');
    res.json(await platformSettings.publicInfo());
  } catch (err) { next(err); }
});

const event = z.object({
  kind: z.enum(['landing','signup','guided','submit','error','verify_prompt','resend','google','azure']),
  placement: z.enum(['direct','hero','nav','pricing','footer','redesign','unknown']),
}).strict();

// Bound anonymous writes and memory per instance. Never persist visitor keys.
const budgets = new Map<string, number>();
let minute = 0;
platformRoutes.post('/conversion', async (req, res, next) => {
  const parsed = event.safeParse(req.body);
  if (!parsed.success || !req.is('application/json')) return res.sendStatus(400);
  const now = Math.floor(Date.now() / 60000);
  if (minute !== now) { minute = now; budgets.clear(); }
  const key = req.ip || 'unknown';
  const hits = budgets.get(key) || 0;
  if (hits >= 60 || (!hits && budgets.size >= 5000)) return res.sendStatus(429);
  budgets.set(key, hits + 1);
  try {
    const { error } = await supabaseAdmin.rpc('count_signup_event', parsed.data);
    if (error) return res.sendStatus(503);
    return res.sendStatus(204);
  } catch (error) { next(error); }
});
