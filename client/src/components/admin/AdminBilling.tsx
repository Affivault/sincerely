import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { formatDateTime } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Spinner } from '../ui/Spinner';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { AccountCell, Banner, Nothing, Section, Figure, Figures, TableFrame, theadCls, trCls } from './adminUi';
import { monthLabel, moneyTone, planName, thisMonth, usd } from './adminFormat';

const KIND_LABELS: Record<string, string> = {
  subscription: 'Subscription',
  invoice: 'Subscription',
  credits: 'Credit pack',
  credit_pack: 'Credit pack',
  refund: 'Refund',
};

/*
 * Money in: the month's payments from Stripe, refunds and net, the plan mix,
 * estimated MRR and who is behind on paying. Each row opens its account.
 */
export function AdminBilling() {
  const [offset, setOffset] = useState(0);
  const month = thisMonth(offset);
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['admin', 'billing', month], queryFn: () => adminApi.billing(month) });

  const picker = (
    <div className="inline-flex items-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)]">
      <button onClick={() => setOffset((o) => o - 1)} aria-label="Previous month" className="h-8 w-8 inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"><ChevronLeft className="h-4 w-4" /></button>
      <span className="px-2 text-body font-medium text-[var(--text-primary)] tabular min-w-[96px] text-center">{monthLabel(month)}</span>
      <button onClick={() => setOffset((o) => Math.min(0, o + 1))} disabled={offset === 0} aria-label="Next month" className="h-8 w-8 inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"><ChevronRight className="h-4 w-4" /></button>
    </div>
  );

  return (
    <>
      <AdminHeader title="Billing" sub="Payments from Stripe, refunds, plan mix and who is behind." actions={picker} />
      {isLoading ? (
        <div className="flex justify-center py-16"><Spinner size="lg" /></div>
      ) : isError || !data ? (
        <p className="text-body text-[var(--text-tertiary)]">{(error as any)?.response?.data?.error || 'Billing could not be loaded.'}</p>
      ) : (
        <div className="space-y-10">
          {!data.revenue_synced && <Banner tone="warn" icon={AlertTriangle}>Stripe could not be reached just now, so this month’s payments may be behind. Refresh to try again.</Banner>}

          <Figures>
            <Figure label="Est. MRR" value={usd(data.est_mrr_usd)} sub="Active paid plans at list price" />
            <Figure label={`Paid in ${monthLabel(month)}`} value={usd(data.totals.gross_usd)} sub={`${data.totals.count} payment${data.totals.count === 1 ? '' : 's'}`} />
            <Figure label="Refunded" value={usd(data.totals.refunds_usd)} tone={data.totals.refunds_usd > 0 ? 'text-red-600 dark:text-red-400' : undefined} />
            <Figure label="Net" value={usd(data.totals.net_usd)} tone={moneyTone(data.totals.net_usd)} sub={data.totals.fees_usd ? `${usd(data.totals.fees_usd)} Stripe fees` : undefined} />
          </Figures>

          <div className="grid grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_280px] gap-x-12 gap-y-10 items-start">
            <Section title="Payments" aside={<span className="text-caption text-[var(--text-tertiary)]">Newest first</span>}>
              {data.payments.length === 0 ? (
                <Nothing>No payments in {monthLabel(month)}.</Nothing>
              ) : (
                <TableFrame min={560}>
                    <thead>
                      <tr className={theadCls}>
                        <th>Account</th>
                        <th>What</th>
                        <th className="text-right">Amount</th>
                        <th>When</th>
                        <th className="sr-only">Stripe</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.payments.map((p) => (
                        <tr key={p.id} className={trCls}>
                          <td className="max-w-[240px] truncate">
                            {p.user_id
                              ? <AccountCell id={p.user_id} email={p.email} tab="billing" />
                              : <span className="text-[var(--text-tertiary)]">Unknown customer</span>}
                          </td>
                          <td className="text-[var(--text-secondary)]">{KIND_LABELS[p.kind] || p.kind}</td>
                          <td className={cn('text-right tabular font-medium', p.amount_usd < 0 ? 'text-red-600 dark:text-red-400' : 'text-[var(--text-primary)]')}>{usd(p.amount_usd)}</td>
                          <td className="text-caption text-[var(--text-tertiary)] tabular whitespace-nowrap">{formatDateTime(p.paid_at)}</td>
                          <td className="text-right">
                            <a href={stripeUrl(p.stripe_ref)} target="_blank" rel="noreferrer" aria-label="Open in Stripe" className="inline-flex text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"><ExternalLink className="h-3.5 w-3.5" /></a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </TableFrame>
              )}
            </Section>

            <div className="space-y-10">
              <Section title="Payment failed" tone={data.past_due.length ? 'danger' : undefined}>
                {data.past_due.length === 0 ? (
                  <p className="text-body text-[var(--text-tertiary)]">Nobody is behind.</p>
                ) : (
                  <ul className="border-y border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                    {data.past_due.map((a) => (
                      <li key={a.id}>
                        <div className="flex items-center gap-2 h-11">
                          <span className="flex-1 min-w-0"><AccountCell id={a.id} email={a.email} tab="billing" /></span>
                          <span className="text-caption text-[var(--text-tertiary)]">{planName(a.plan)}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title="Plan mix">
                <PlanMix mix={data.plan_mix} />
              </Section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function PlanMix({ mix }: { mix: Array<{ plan: string; status: string; count: number }> }) {
  const total = mix.reduce((s, m) => s + m.count, 0);
  if (!total) return <p className="text-body text-[var(--text-tertiary)]">No accounts yet.</p>;
  const rows = [...mix].sort((a, b) => b.count - a.count);
  return (
    <ul className="space-y-3.5">
      {rows.map((m) => (
        <li key={`${m.plan}:${m.status}`}>
          <div className="flex items-center gap-2 text-body">
            <span className="flex-1 text-[var(--text-primary)]">{planName(m.plan)}{m.status && !['active', 'free'].includes(m.status) && <span className="text-[var(--text-tertiary)]">, {m.status === 'trialing' ? 'on trial' : m.status.replace(/_/g, ' ')}</span>}</span>
            <span className="tabular text-[var(--text-secondary)]">{m.count.toLocaleString()}</span>
          </div>
          <span className="mt-1.5 block h-1 rounded-full bg-[var(--bg-active)] overflow-hidden">
            <span className="block h-full bg-[var(--indigo)]" style={{ width: `${(m.count / total) * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function stripeUrl(ref: string) {
  if (ref.startsWith('in_')) return `https://dashboard.stripe.com/invoices/${ref}`;
  if (ref.startsWith('cs_')) return `https://dashboard.stripe.com/checkout/sessions/${ref}`;
  if (ref.startsWith('pi_')) return `https://dashboard.stripe.com/payments/${ref}`;
  return `https://dashboard.stripe.com/search?query=${encodeURIComponent(ref)}`;
}
