import { apiClient } from './client';
import type {
  AccountOverrides, AdminAlertKind, AdminAlertSettings, AdminBulkAction, AdminBulkResult, AdminInsights, AdminAccountDetail, AdminAccountsResponse, AdminBillingReport, AdminSendingReport, AdminSettingsResponse, PlatformSettings, AdminAuditResponse, AdminStats, AdminUsageReport, AdminUserRow, AdminUsersResponse,
  AppLinks, AdminCostsReport, AdminSystemReport, FixedCost, PlatformSwitchId,
  AdminCoupon, AdminCouponInput, AdminCouponsResponse, AdminBroadcast, AdminBroadcastAudience, AdminBroadcastInput,
  AdminBroadcastKind, AdminBroadcastPreview, AdminBroadcastsResponse, AdminBroadcastWriteInput, AdminBroadcastWritten,
} from '@lemlist/shared';

const acct = (id: string) => `/admin/accounts/${encodeURIComponent(id)}`;

export const adminApi = {
  users: async (search?: string) =>
    (await apiClient.get<AdminUsersResponse>('/admin/users', { params: search ? { search } : undefined })).data,

  stats: async () => (await apiClient.get<AdminStats>('/admin/stats')).data,

  usage: async (month?: string) =>
    (await apiClient.get<AdminUsageReport>('/admin/usage', { params: month ? { month } : undefined })).data,

  grantLifetime: async (email: string) =>
    (await apiClient.post<AdminUserRow>('/admin/grant-lifetime', { email })).data,

  revokeLifetime: async (userId: string) => {
    await apiClient.post('/admin/revoke-lifetime', { user_id: userId });
  },

  accounts: async (month?: string) =>
    (await apiClient.get<AdminAccountsResponse>('/admin/accounts', { params: month ? { month } : undefined })).data,

  account: async (id: string) =>
    (await apiClient.get<AdminAccountDetail>(`/admin/accounts/${encodeURIComponent(id)}`)).data,

  setPlan: async (id: string, plan: string, status?: string) =>
    (await apiClient.post<{ stripe: 'changed' | 'canceled' | null }>(`/admin/accounts/${encodeURIComponent(id)}/plan`, { plan, status })).data,

  syncStripe: async (id: string) =>
    (await apiClient.post<{ synced: boolean }>(`/admin/accounts/${encodeURIComponent(id)}/stripe-sync`)).data,

  syncAll: async () => (await apiClient.post<{ synced: boolean }>('/admin/sync')).data,

  setAllowance: async (id: string, creditAllowance: number | null) => {
    await apiClient.post(`/admin/accounts/${encodeURIComponent(id)}/allowance`, { credit_allowance: creditAllowance });
  },

  adjustCredits: async (id: string, amount: number, note: string) => {
    await apiClient.post(`/admin/accounts/${encodeURIComponent(id)}/credits`, { amount, note });
  },

  suspend: async (id: string, reason?: string) => {
    await apiClient.post(`/admin/accounts/${encodeURIComponent(id)}/suspend`, { reason });
  },

  unsuspend: async (id: string) => {
    await apiClient.post(`/admin/accounts/${encodeURIComponent(id)}/unsuspend`);
  },

  setNote: async (id: string, note: string) => {
    await apiClient.post(`/admin/accounts/${encodeURIComponent(id)}/note`, { note });
  },

  audit: async (limit = 200, filter: { before?: string; action?: string; search?: string } = {}) =>
    (await apiClient.get<AdminAuditResponse>('/admin/audit', { params: { limit, ...filter } })).data,

  billing: async (month?: string) =>
    (await apiClient.get<AdminBillingReport>('/admin/billing', { params: month ? { month } : undefined })).data,

  /* Billing, changed in Stripe itself */
  cancelSubscription: async (id: string, when: 'now' | 'period_end') => { await apiClient.post(`${acct(id)}/cancel`, { when }); },
  resumeSubscription: async (id: string) => { await apiClient.post(`${acct(id)}/resume`); },
  extendTrial: async (id: string, days: number) => (await apiClient.post<{ until: string }>(`${acct(id)}/extend-trial`, { days })).data,
  stripeCredit: async (id: string, amountUsd: number, note: string) => { await apiClient.post(`${acct(id)}/stripe-credit`, { amount_usd: amountUsd, note }); },
  discount: async (id: string, percent: number, months: number) => { await apiClient.post(`${acct(id)}/discount`, { percent, months }); },
  removeDiscount: async (id: string) => { await apiClient.delete(`${acct(id)}/discount`); },
  refund: async (id: string, payment: string, amountUsd: number | null) =>
    (await apiClient.post<{ refunded_usd: number }>(`${acct(id)}/refund`, { payment, amount_usd: amountUsd })).data,

  /* The account */
  signInLink: async (id: string, kind: 'magiclink' | 'recovery') => (await apiClient.post<{ link: string }>(`${acct(id)}/sign-in-link`, { kind })).data,
  resetEmail: async (id: string) => { await apiClient.post(`${acct(id)}/reset-email`); },
  changeEmail: async (id: string, email: string) => { await apiClient.post(`${acct(id)}/email`, { email }); },
  verifyEmail: async (id: string) => { await apiClient.post(`${acct(id)}/verify-email`); },
  signOut: async (id: string) => { await apiClient.post(`${acct(id)}/sign-out`); },
  pauseCampaigns: async (id: string) => (await apiClient.post<{ paused: number }>(`${acct(id)}/pause-campaigns`)).data,
  sendingHold: async (id: string, hold: boolean) => { await apiClient.post(`${acct(id)}/sending-hold`, { hold }); },
  viewAs: async (id: string) => (await apiClient.post<{ token: string; expires_at: string; email: string }>(`${acct(id)}/view-as`)).data,
  deleteAccount: async (id: string, confirmEmail: string) => { await apiClient.post(`${acct(id)}/delete`, { confirm_email: confirmEmail }); },
  setOverrides: async (id: string, o: AccountOverrides) => (await apiClient.post<AccountOverrides>(`${acct(id)}/overrides`, o)).data,

  /* The platform */
  settings: async () => (await apiClient.get<AdminSettingsResponse>('/admin/settings')).data,
  savePlans: async (plans: PlatformSettings['plans']) => (await apiClient.post<AdminSettingsResponse>('/admin/settings/plans', { plans })).data,
  savePrices: async (prices: PlatformSettings['credit_prices']) => (await apiClient.post<AdminSettingsResponse>('/admin/settings/prices', { prices })).data,
  saveSignups: async (signups: PlatformSettings['signups']) => (await apiClient.post<AdminSettingsResponse>('/admin/settings/signups', signups)).data,
  saveAnnouncement: async (a: { text: string; tone: 'info' | 'warn'; link_url?: string; link_label?: string } | null) =>
    (await apiClient.post<AdminSettingsResponse>('/admin/settings/announcement', a || { text: '' })).data,
  saveAppLinks: async (links: AppLinks) => (await apiClient.post<AdminSettingsResponse>('/admin/settings/app-links', links)).data,
  killSwitch: async (on: boolean, reason?: string) => (await apiClient.post<AdminSettingsResponse>('/admin/settings/kill-switch', { on, reason })).data,
  setSwitch: async (id: PlatformSwitchId, on: boolean, reason?: string) =>
    (await apiClient.post<AdminSettingsResponse>(`/admin/settings/switches/${id}`, { on, reason })).data,
  saveFixedCosts: async (costs: FixedCost[]) => (await apiClient.post<AdminSettingsResponse>('/admin/settings/fixed-costs', { costs })).data,
  sending: async () => (await apiClient.get<AdminSendingReport>('/admin/sending')).data,
  setMailboxActive: async (mailboxId: string, active: boolean) => { await apiClient.post(`/admin/mailboxes/${encodeURIComponent(mailboxId)}/active`, { active }); },

  /* Insights, alerts, bulk */
  insights: async () => (await apiClient.get<AdminInsights>('/admin/insights')).data,
  alerts: async () => (await apiClient.get<AdminAlertSettings & { ready: boolean }>('/admin/alerts')).data,
  testAlert: async (kind: AdminAlertKind) => (await apiClient.post<{ to: string }>(`/admin/alerts/${kind}/test`, {}, { timeout: 60_000 })).data,
  saveAlerts: async (enabled: Partial<Record<AdminAlertKind, boolean>>) => (await apiClient.post<AdminAlertSettings & { ready: boolean }>('/admin/alerts', { enabled })).data,
  costs: async (days: number) => (await apiClient.get<AdminCostsReport>('/admin/costs', { params: { days } })).data,
  system: async () => (await apiClient.get<AdminSystemReport>('/admin/system')).data,
  bulk: async (action: AdminBulkAction, ids: string[], opts: { amount?: number; note?: string; reason?: string } = {}) =>
    (await apiClient.post<AdminBulkResult>('/admin/bulk', { action, ids, ...opts }, { timeout: 120_000 })).data,

  coupons: async () => (await apiClient.get<AdminCouponsResponse>('/admin/coupons')).data,
  createCoupon: async (input: AdminCouponInput) => (await apiClient.post<AdminCoupon>('/admin/coupons', input)).data,
  setCouponActive: async (id: string, active: boolean) => (await apiClient.post<AdminCoupon>(`/admin/coupons/${encodeURIComponent(id)}/active`, { active })).data,
  broadcasts: async () => (await apiClient.get<AdminBroadcastsResponse>('/admin/broadcasts')).data,
  broadcastPreview: async (audience: AdminBroadcastAudience, kind: AdminBroadcastKind) =>
    (await apiClient.get<AdminBroadcastPreview>('/admin/broadcasts/preview', { params: { audience, kind } })).data,
  // The model can take a minute, and a draft that breaks the rules is written twice.
  writeBroadcast: async (input: AdminBroadcastWriteInput) => (await apiClient.post<AdminBroadcastWritten>('/admin/broadcasts/write', input, { timeout: 180_000 })).data,
  broadcastTest: async (input: AdminBroadcastInput & { to?: string }) => (await apiClient.post<{ to: string }>('/admin/broadcasts/test', input, { timeout: 60_000 })).data,
  sendBroadcast: async (input: AdminBroadcastInput) => (await apiClient.post<AdminBroadcast>('/admin/broadcasts', input, { timeout: 60_000 })).data,
  stopBroadcast: async (id: string) => { await apiClient.post(`/admin/broadcasts/${encodeURIComponent(id)}/stop`); },
};
