import { apiClient } from './client';
import { trackVerifying } from '../lib/verifying';
import type { DcsVerificationResult, FindEmailInput, FindEmailResult } from '@lemlist/shared';

export const verificationApi = {
  findEmail: async (input: FindEmailInput) => {
    const { data } = await apiClient.post<FindEmailResult>('/verification/find-email', input);
    return data;
  },

  // Both mark the contacts as being checked, so their badges say so until the answer is in.
  verifyContact: (contactId: string) => trackVerifying([contactId], async () => {
    const { data } = await apiClient.post<DcsVerificationResult>(`/verification/contacts/${contactId}`, {}, { timeout: 60_000 });
    return data;
  }),

  verifyEmail: async (email: string) => {
    const { data } = await apiClient.post<DcsVerificationResult>('/verification/email', { email }, { timeout: 60_000 });
    return data;
  },

  // The server checks the first DEEP_BATCH (25) of a selection per call, so only those show as checking.
  batchVerify: (contactIds?: string[]) => trackVerifying((contactIds || []).slice(0, 25), async () => {
    const { data } = await apiClient.post<{ verified: number; failed: number; no_credits?: number }>('/verification/batch', { contact_ids: contactIds }, { timeout: 120_000 });
    return data;
  }),

  getStats: async () => {
    const { data } = await apiClient.get<{
      total: number;
      verified: number;
      unverified: number;
      avg_score: number;
      score_distribution: { range: string; count: number }[];
      /** Whether this server can reach mail servers at all; null until tried. */
      smtp: {
        available: boolean | null;
        consecutive_failures: number;
        last_reason: string;
        retry_after_seconds: number | null;
        /** Straight out on port 25, or through the SMTP proxy. */
        via?: 'proxy' | 'direct';
      };
    }>('/verification/stats');
    return data;
  },

  getSuppressed: async (campaignId: string, threshold: number) => {
    const { data } = await apiClient.get<{ contact_id: string; email: string; dcs_score: number }[]>(
      `/verification/campaigns/${campaignId}/suppressed?threshold=${threshold}`
    );
    return data;
  },
};
