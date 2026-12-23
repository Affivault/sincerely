import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { adminApi } from '../../api/admin.api';
import { CREDIT_ACTION_LABELS, formatCredits } from '@lemlist/shared';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/Segmented';
import { Spinner } from '../ui/Spinner';
import { cn } from '../../lib/utils';
import { MoneyBar } from './MoneyBar';
import { AccountCell, Banner, Nothing, Section, TableFrame, errMsg, inputBase, theadCls, trCls } from './adminUi';
import { moneyTone, monthLabel, planName, thisMonth, usd } from './adminFormat';

const VIEWS = [{ value: 'account', label: 'By account' }, { value: 'action', label: 'By action' }] as const;
const FIRST = 10;

/*
 * What each account cost us in Icypeas credits this month against what it
 * paid through Stripe. The bar is the month's money in, and what is left of
 * it once each cost has taken its share.
 */
export function UsageProfitPanel() {
  const [month, setMonth] = useState(thisMonth());
  const [view, setView] = useState<'account' | 'action'>('account');
  const [all, setAll] = useState(false);
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['admin', 'usage', month],
    queryFn: () => adminApi.usage(month),
  });
  const months = [0, -1, -2, -3, -4, -5].map((o) => thisMonth(o));
  const balance = data?.provider_balance;
  const losing = data?.users.filter((u) => u.losing) || [];
  const users = data ? (all ? data.users : data.users.slice(0, FIRST)) : [];

  return (
    <Section
      title={`Where ${monthLabel(month)}’s money went`}
      aside={(
        <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} className={cn(inputBase, 'pr-8')}>
          {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
      )}
    >
      {isLoading ? (
        <div className="flex justify-center py-12"><Spinner size="md" /></div>
      ) : isError || !data ? (
        <Nothing>{errMsg(error, 'Usage could not be loaded.')}</Nothing>
      ) : (
        <div className="space-y-6">
          <MoneyBar
            revenue={data.totals.revenue_usd}
            revenueSub={data.revenue_synced ? 'Paid through Stripe' : 'Recorded so far, Stripe is not answering'}
            parts={[
              { label: 'Icypeas', value: data.totals.cost_usd, swatch: 'bg-[var(--c-amber)]', sub: `${formatCredits(data.totals.provider_credits)} of their credits` },
              { label: 'Stripe fees', value: data.totals.fees_usd, swatch: 'bg-sky-500', sub: 'Estimated' },
            ]}
            profit={data.totals.profit_usd}
          />

          {balance?.low && <Banner tone="danger" icon={AlertTriangle}>The Icypeas balance is low. Top it up before customers’ searches and email finds start failing.</Banner>}

          <div>
            <div className="flex items-center gap-x-4 gap-y-2 flex-wrap mb-3">
              <Segmented size="sm" label="Break it down" value={view} onChange={setView} options={VIEWS} />
              {losing.length > 0 && view === 'account' && (
                <span className="text-body text-amber-700 dark:text-amber-400">{losing.length} account{losing.length === 1 ? ' costs' : 's cost'} more than {losing.length === 1 ? 'it pays' : 'they pay'}</span>
              )}
              <span className="flex-1" />
              <span className="text-body text-[var(--text-tertiary)]">
                Icypeas balance <span className={cn('font-medium tabular', balance?.low ? 'text-red-600 dark:text-red-400' : 'text-[var(--text-primary)]')}>{balance?.credits == null ? 'unknown' : `${formatCredits(balance.credits)} credits`}</span>
                {balance?.note && `, ${balance.note}`}
              </span>
            </div>

            {view === 'action' ? (
              data.by_action.length === 0 ? <Nothing>No paid calls in {monthLabel(month)}.</Nothing> : (
                <TableFrame min={560}>
                  <thead>
                    <tr className={theadCls}>
                      <th>Action</th>
                      <th className="text-right">Paid calls</th>
                      <th className="text-right">Icypeas credits</th>
                      <th className="text-right">Credits charged</th>
                      <th className="text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_action.map((a) => (
                      <tr key={a.action} className={trCls}>
                        <td className="text-strong text-[var(--text-primary)]">{CREDIT_ACTION_LABELS[a.action] || a.action}</td>
                        <td className="text-right tabular text-[var(--text-secondary)]">{a.calls.toLocaleString()}</td>
                        <td className="text-right tabular text-[var(--text-secondary)]">{formatCredits(a.provider_credits)}</td>
                        <td className="text-right tabular text-[var(--text-secondary)]">{formatCredits(a.credits_charged)}</td>
                        <td className="text-right tabular font-medium text-[var(--text-primary)]">{usd(a.cost_usd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </TableFrame>
              )
            ) : data.users.length === 0 ? <Nothing>No usage or payments in {monthLabel(month)}.</Nothing> : (
              <TableFrame
                min={680}
                footer={data.users.length > FIRST ? (
                  <>
                    <span className="flex-1">{users.length.toLocaleString()} of {data.users.length.toLocaleString()}</span>
                    <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : 'Show all'}</Button>
                  </>
                ) : undefined}
              >
                <thead>
                  <tr className={theadCls}>
                    <th>Account</th>
                    <th>Plan</th>
                    <th className="text-right">Credits used</th>
                    <th className="text-right">Icypeas cost</th>
                    <th className="text-right">Paid</th>
                    <th className="text-right">Profit</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.user_id} className={trCls}>
                      <td className="max-w-[260px]"><AccountCell id={u.user_id} email={u.email} tab="credits" /></td>
                      <td className="text-[var(--text-secondary)]">{planName(u.plan)}{u.status === 'trialing' ? ', on trial' : ''}</td>
                      <td className="text-right tabular text-[var(--text-secondary)]">{formatCredits(u.credits_charged)}</td>
                      <td className="text-right tabular text-[var(--text-secondary)]">{usd(u.cost_usd)}</td>
                      <td className="text-right tabular text-[var(--text-secondary)]">{usd(u.revenue_usd)}</td>
                      <td className={cn('text-right tabular font-medium', moneyTone(u.profit_usd))}>{usd(u.profit_usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </TableFrame>
            )}
          </div>

          <p className="text-caption leading-relaxed text-[var(--text-tertiary)] max-w-[80ch]">
            Cost uses ${data.usd_per_provider_credit} per Icypeas credit (ICYPEAS_USD_PER_CREDIT). Stripe fees are estimated at 2.9% + $0.30 a payment.
            {data.unattributed_cost_usd > 0 && ` ${usd(data.unattributed_cost_usd)} of cost was not tied to an account.`}
            {' '}AI and fixed costs are on Costs.
          </p>
        </div>
      )}
    </Section>
  );
}
