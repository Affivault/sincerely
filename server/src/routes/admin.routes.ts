import { Router } from 'express';
import { adminOnly } from '../middleware/admin.middleware.js';
import { jwtOnly } from '../middleware/apikey.middleware.js';
import { adminController } from '../controllers/admin.controller.js';

export const adminRoutes = Router();

// Every admin route sits behind the owner-only gate (checked first so a
// non-admin caller gets an existence-hiding 404, not a 403). Since these
// endpoints can dump every account's email/plan or grant lifetime access,
// jwtOnly follows: an API key must never reach them, even one minted by the
// admin account itself.
adminRoutes.use(adminOnly);
adminRoutes.use(jwtOnly);

adminRoutes.get('/users', adminController.listUsers);
adminRoutes.get('/stats', adminController.stats);
adminRoutes.get('/usage', adminController.usage);
adminRoutes.get('/billing', adminController.billing);
adminRoutes.get('/health', adminController.health);
adminRoutes.post('/sync', adminController.sync);
adminRoutes.post('/grant-lifetime', adminController.grantLifetime);
adminRoutes.post('/revoke-lifetime', adminController.revokeLifetime);

adminRoutes.get('/accounts', adminController.accounts);
adminRoutes.get('/accounts/:id', adminController.account);
adminRoutes.post('/accounts/:id/plan', adminController.setPlan);
adminRoutes.post('/accounts/:id/stripe-sync', adminController.syncStripe);
adminRoutes.post('/accounts/:id/allowance', adminController.setAllowance);
adminRoutes.post('/accounts/:id/credits', adminController.adjustCredits);
adminRoutes.post('/accounts/:id/suspend', adminController.suspend);
adminRoutes.post('/accounts/:id/unsuspend', adminController.unsuspend);
adminRoutes.post('/accounts/:id/note', adminController.setNote);
adminRoutes.get('/audit', adminController.audit);

// Billing, changed in Stripe itself.
adminRoutes.post('/accounts/:id/cancel', adminController.cancelSubscription);
adminRoutes.post('/accounts/:id/resume', adminController.resumeSubscription);
adminRoutes.post('/accounts/:id/extend-trial', adminController.extendTrial);
adminRoutes.post('/accounts/:id/stripe-credit', adminController.stripeCredit);
adminRoutes.post('/accounts/:id/discount', adminController.discount);
adminRoutes.delete('/accounts/:id/discount', adminController.removeDiscount);
adminRoutes.post('/accounts/:id/refund', adminController.refund);

// The account itself.
adminRoutes.post('/accounts/:id/sign-in-link', adminController.signInLink);
adminRoutes.post('/accounts/:id/reset-email', adminController.resetEmail);
adminRoutes.post('/accounts/:id/email', adminController.changeEmail);
adminRoutes.post('/accounts/:id/verify-email', adminController.verifyEmail);
adminRoutes.post('/accounts/:id/sign-out', adminController.signOut);
adminRoutes.post('/accounts/:id/pause-campaigns', adminController.pauseCampaigns);
adminRoutes.post('/accounts/:id/sending-hold', adminController.sendingHold);
adminRoutes.post('/accounts/:id/view-as', adminController.viewAs);
adminRoutes.post('/accounts/:id/delete', adminController.deleteAccount);
adminRoutes.post('/accounts/:id/overrides', adminController.overrides);

// The platform: settings that apply to everyone, and sending across every account.
adminRoutes.get('/settings', adminController.settings);
adminRoutes.post('/settings/plans', adminController.savePlans);
adminRoutes.post('/settings/prices', adminController.savePrices);
adminRoutes.post('/settings/signups', adminController.saveSignups);
adminRoutes.post('/settings/announcement', adminController.saveAnnouncement);
adminRoutes.post('/settings/app-links', adminController.saveAppLinks);
adminRoutes.post('/settings/kill-switch', adminController.killSwitch);
adminRoutes.post('/settings/switches/:id', adminController.setSwitch);
adminRoutes.post('/settings/fixed-costs', adminController.saveFixedCosts);
adminRoutes.get('/sending', adminController.sending);
adminRoutes.post('/mailboxes/:mailboxId/active', adminController.mailboxActive);

// Insights over time, the owners' email alerts, and actions on many accounts.
adminRoutes.get('/insights', adminController.insights);
adminRoutes.get('/alerts', adminController.alerts);
adminRoutes.post('/alerts', adminController.saveAlerts);
adminRoutes.post('/alerts/:kind/test', adminController.testAlert);
adminRoutes.post('/bulk', adminController.bulk);

// What the business costs to run, and whether every part of it is up.
adminRoutes.get('/costs', adminController.costs);
adminRoutes.get('/system', adminController.system);

// Growth: promotion codes for checkout, and emails to every account.
adminRoutes.get('/coupons', adminController.coupons);
adminRoutes.post('/coupons', adminController.createCoupon);
adminRoutes.post('/coupons/:id/active', adminController.couponActive);
adminRoutes.get('/broadcasts', adminController.broadcasts);
adminRoutes.get('/broadcasts/preview', adminController.broadcastPreview);
adminRoutes.post('/broadcasts/write', adminController.writeBroadcast);
adminRoutes.post('/broadcasts/test', adminController.broadcastTest);
adminRoutes.post('/broadcasts', adminController.sendBroadcast);
adminRoutes.post('/broadcasts/:id/stop', adminController.stopBroadcast);
