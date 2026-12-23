import { useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle } from 'lucide-react';
import { CREDIT_ACTION_LABELS, type AdminCostsReport } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { DAY_RANGES, Segmented } from '../ui/Segmented';
import { Spinner } from '../ui/Spinner';
import { Refreshing } from '../ui/Refreshing';
import { keepPrevious } from '../../lib/listQuery';
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { MoneyBar } from './MoneyBar';
import { AccountCell, Banner, Nothing, Section, errMsg, TableFrame, theadCls, trCls } from './adminUi';
import { featureLabel, usd } from './adminFormat';

/*
 * What running Sincerely costs, beside what it brings in: Icypeas lookups,
 * the AI model, Stripe's fees and the fixed monthly bills, by day, by
 * feature and by account. Money in less all of that is the profit.
 */

const tooltipStyle = {
  backgroundColor: 'var(--bg-surface)',
  border: '1px solid var(--border-subtle)',
  borderRadius: '10px',
  boxShadow: 'var(--shadow-lg)',
  padding: '8px 12px',
  fontSize: '12px',
};
const axis = { axisLine: false, tickLine: false, tick: { fill: 'var(--text-tertiary)', fontSize: 10 } } as const;

/** Small amounts need their cents and more: an AI call can cost a hundredth of a cent. */
const fineUsd = (n: number) => (n > 0 && n < 1 ? `$${n.toFixed(n < 0.01 ? 4 : 2)}` : usd(n));
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const actionLabel = (a: string) => CREDIT_ACTION_LABELS[a] || a;

export function AdminCosts() {
  const [days, setDays] = useState<number>(30);
  const { data, isLoading, isError, error, isPlaceholderData } = useQuery({ queryKey: ['admin', 'costs', days], queryFn: () => adminApi.costs(days), ...keepPrevious });
  const reduced = usePrefersReducedMotion();

  const picker = <Segmented label="Period" value={days} onChange={setDays} options={DAY_RANGES} />;

  if (isLoading) return <><AdminHeader title="Costs" actions={picker} /><div className="flex justify-center py-16"><Spinner size="lg" /></div></>;
  if (isError || !data) return <><AdminHeader title="Costs" actions={picker} /><p className="text-body text-[var(--text-tertiary)]">{errMsg(error, 'Costs could not be loaded.')}</p></>;

  const t = data.totals;

  return (
    <>
      <AdminHeader title="Costs" sub={`What running Sincerely cost over the last ${data.days} days, beside what it brought in.`} actions={picker} />
      <Refreshing active={isPlaceholderData} className="space-y-10">
        {!data.ai_ready && <Banner tone="warn" icon={AlertTriangle}>Run database migration 123 to start recording AI calls. Icypeas, Stripe and fixed costs show already.</Banner>}

        <MoneyBar
          revenue={t.revenue_usd}
          revenueSub="Refunds taken off"
          parts={[
            { label: 'Icypeas', value: t.icypeas_usd, swatch: 'bg-[var(--c-amber)]' },
            { label: 'AI model', value: t.ai_usd, swatch: 'bg-[var(--pen)]' },
            { label: 'Stripe fees', value: t.stripe_fees_usd, swatch: 'bg-sky-500' },
            { label: 'Fixed costs', value: t.fixed_usd, swatch: 'bg-violet-500' },
          ]}
          profit={t.profit_usd}
          profitSub={t.margin == null ? 'Nothing paid in this period' : `${Math.round(t.margin * 100)}% margin`}
          profitSubTone={t.margin != null && t.margin < 0.5 ? 'text-amber-700 dark:text-amber-400' : undefined}
        />

        <div className="grid grid-cols-[minmax(0,1fr)] xl:grid-cols-2 gap-px rounded-lg border border-[var(--border-subtle)] bg-[var(--border-subtle)] overflow-hidden">
          <ChartCard title="Spend a day" hint="Icypeas and the AI model, per day">
            <BarChart data={data.daily.map((d) => ({ ...d, label: dayLabel(d.day) }))} barCategoryGap={2}>
              <CartesianGrid stroke="var(--border-subtle)" vertical={false} />
              <XAxis dataKey="label" {...axis} interval="preserveStartEnd" minTickGap={16} />
              <YAxis {...axis} width={48} tickFormatter={(v: number) => `$${v < 10 ? v.toFixed(v < 1 ? 2 : 1) : Math.round(v)}`} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-hover)', radius: 4 }}
                formatter={(v: number, name: string) => [fineUsd(v), name === 'icypeas_usd' ? 'Icypeas' : 'AI model']} />
              <Bar dataKey="icypeas_usd" stackId="c" fill="var(--c-amber)" isAnimationActive={!reduced} />
              <Bar dataKey="ai_usd" stackId="c" fill="var(--pen)" radius={[4, 4, 0, 0]} isAnimationActive={!reduced} />
            </BarChart>
          </ChartCard>
          <ChartCard
            title="AI calls a day"
            hint={data.ai_engine.daily_limit ? `Against the model's allowance of ${data.ai_engine.daily_limit.toLocaleString()} a day` : 'Every call to the model, failed ones included'}
          >
            <BarChart data={data.daily.map((d) => ({ ...d, label: dayLabel(d.day), worked: d.ai_calls - d.ai_failed }))} barCategoryGap={2}>
              <CartesianGrid stroke="var(--border-subtle)" vertical={false} />
              <XAxis dataKey="label" {...axis} interval="preserveStartEnd" minTickGap={16} />
              <YAxis {...axis} width={48} allowDecimals={false} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-hover)', radius: 4 }}
                formatter={(v: number, name: string) => [v.toLocaleString(), name === 'worked' ? 'Answered' : 'Failed']} />
              {data.ai_engine.daily_limit && <ReferenceLine y={data.ai_engine.daily_limit} stroke="var(--warning)" strokeDasharray="4 4" />}
              <Bar dataKey="worked" stackId="a" fill="var(--pen)" isAnimationActive={!reduced} />
              <Bar dataKey="ai_failed" stackId="a" fill="var(--error)" radius={[4, 4, 0, 0]} isAnimationActive={!reduced} />
            </BarChart>
          </ChartCard>
        </div>

        <AiEngineCard data={data} />

        <div className="grid grid-cols-[minmax(0,1fr)] xl:grid-cols-2 gap-x-8 gap-y-10 items-start">
          <Section title="Icypeas by action" aside={<span className="text-caption text-[var(--text-tertiary)]">{t.icypeas_credits.toLocaleString()} Icypeas credits</span>}>
            {data.icypeas_by_action.length === 0 ? <Nothing>No paid lookups in this period.</Nothing> : (
              <Table head={['Action', 'Calls', 'Credits', 'Cost']} rows={data.icypeas_by_action.map((a) => [actionLabel(a.action), a.calls.toLocaleString(), a.credits.toLocaleString(), fineUsd(a.cost_usd)])} />
            )}
          </Section>
          <Section title="AI by feature" aside={<span className="text-caption text-[var(--text-tertiary)]">{t.ai_tokens.toLocaleString()} tokens</span>}>
            {data.ai_by_feature.length === 0 ? <Nothing>{data.ai_ready ? 'No AI calls in this period.' : 'Recorded once migration 123 is run.'}</Nothing> : (
              <Table head={['Feature', 'Calls', 'Failed', 'Cost']} rows={data.ai_by_feature.map((f) => [featureLabel(f.feature), f.calls.toLocaleString(), f.failed ? `${f.failed.toLocaleString()} (${Math.round((f.failed / f.calls) * 100)}%)` : '0', fineUsd(f.cost_usd)])} />
            )}
          </Section>
        </div>

        <Section
          title="Accounts costing the most"
          aside={t.ai_unattributed > 0 ? (
            <span className="text-caption text-[var(--text-tertiary)]" title="Calls made before accounts were recorded, or platform work no account asked for">
              {t.ai_unattributed.toLocaleString()} AI call{t.ai_unattributed === 1 ? '' : 's'} not tied to an account
            </span>
          ) : undefined}
        >
          {data.top_accounts.length === 0 ? <Nothing>No account has cost anything in this period.</Nothing> : (
            <TableFrame min={560}>
                <thead>
                  <tr className={theadCls}>
                    <th>Account</th>
                    <th className="text-right">Icypeas</th>
                    <th className="text-right">AI calls</th>
                    <th className="text-right">AI cost</th>
                    <th className="text-right">Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {data.top_accounts.map((u) => (
                    <tr key={u.user_id} className={trCls}>
                      <td className="max-w-[280px] truncate"><AccountCell id={u.user_id} email={u.email} tab="credits" /></td>
                      <td className="text-right tabular">{fineUsd(u.icypeas_usd)}</td>
                      <td className="text-right tabular text-[var(--text-secondary)]">{u.ai_calls.toLocaleString()}</td>
                      <td className="text-right tabular text-[var(--text-secondary)]">{fineUsd(u.ai_usd)}</td>
                      <td className="text-right tabular text-[var(--text-secondary)]">{usd(u.revenue_usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </TableFrame>
          )}
        </Section>

        <Section title="Fixed costs" aside={<Link to="/admin/settings#fixed-costs" className="text-caption font-medium text-[var(--indigo-text)] hover:underline">Edit</Link>}>
          {data.fixed_costs.length === 0 ? (
            <p className="text-body text-[var(--text-tertiary)]">None entered. Add hosting, the database and your tools in Settings so the profit above is the real one.</p>
          ) : (
            <Table
              head={['Cost', 'A month', `${data.days} days`]}
              rows={[
                ...data.fixed_costs.map((c) => [c.name, usd(c.usd_month), usd((c.usd_month * data.days) / 30)]),
                ['Total', usd(data.fixed_costs.reduce((a, c) => a + c.usd_month, 0)), usd(t.fixed_usd)],
              ]}
            />
          )}
        </Section>
      </Refreshing>
    </>
  );
}

function AiEngineCard({ data }: { data: AdminCostsReport }) {
  const e = data.ai_engine;
  const share = e.daily_limit ? Math.min(1, e.today_calls / e.daily_limit) : null;
  return (
    <Section title="AI model">
      {!e.provider ? (
        <p className="text-body text-[var(--text-tertiary)]">No model is set up (LLM_API_KEY or ANTHROPIC_API_KEY on the server), so replies are sorted by keyword rules.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-8 gap-y-4 border-t border-[var(--border-subtle)] pt-4">
          <div>
            <p className="mb-1 text-body text-[var(--text-tertiary)]">Model</p>
            <p className="text-strong font-medium text-[var(--text-primary)] break-all">{e.model} on {e.provider}</p>
          </div>
          <div>
            <p className="mb-1 text-body text-[var(--text-tertiary)]">Priced at</p>
            <p className="text-strong font-medium text-[var(--text-primary)]">
              {e.usd_per_mtok_in || e.usd_per_mtok_out ? `$${e.usd_per_mtok_in} in, $${e.usd_per_mtok_out} out per million tokens` : 'Free (no rates set)'}
            </p>
            <p className="mt-1 text-caption text-[var(--text-tertiary)]">AI_USD_PER_MTOK_IN and _OUT on the server</p>
          </div>
          <div>
            <p className="mb-1 text-body text-[var(--text-tertiary)]">Calls today (UTC)</p>
            <p className="text-strong font-medium text-[var(--text-primary)] tabular">
              {e.today_calls.toLocaleString()}{e.daily_limit ? ` of ${e.daily_limit.toLocaleString()}` : ''}
            </p>
            {share != null && (
              <div className="mt-1.5 h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden" role="meter" aria-valuemin={0} aria-valuemax={e.daily_limit ?? 0} aria-valuenow={e.today_calls} aria-label="AI calls today">
                <div className={cn('h-full rounded-full', share > 0.9 ? 'bg-red-500' : share > 0.7 ? 'bg-[var(--c-amber)]' : 'bg-[var(--indigo)]')} style={{ width: `${Math.max(2, share * 100)}%` }} />
              </div>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

function ChartCard({ title, hint, children }: { title: string; hint: string; children: ReactElement }) {
  return (
    <section className="bg-[var(--bg-canvas)] p-5" aria-label={title}>
      <h3 className="text-strong font-medium text-[var(--text-primary)]">{title}</h3>
      <p className="mt-0.5 text-body text-[var(--text-tertiary)]">{hint}</p>
      <div className="h-44 mt-3 -ml-2">
        <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>
      </div>
    </section>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <TableFrame>
        <thead>
          <tr className={theadCls}>
            {head.map((h, i) => <th key={h} className={cn(i > 0 && 'text-right')}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className={trCls}>
              {r.map((c, i) => <td key={i} className={i === 0 ? 'text-strong text-[var(--text-primary)]' : 'text-right tabular text-[var(--text-secondary)]'}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </TableFrame>
  );
}
