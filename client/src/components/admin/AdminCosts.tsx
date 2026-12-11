import { useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, Bot, Database, Flame, Receipt } from 'lucide-react';
import { CREDIT_ACTION_LABELS, type AdminCostsReport } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Spinner } from '../ui/Spinner';
import { Refreshing } from '../ui/Refreshing';
import { keepPrevious } from '../../lib/listQuery';
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { Banner, Card, Tile, errMsg } from './adminUi';
import { featureLabel, moneyTone, usd } from './adminFormat';

/*
 * What running Sincerely costs, beside what it brings in: Icypeas lookups,
 * the AI model, Stripe's fees and the fixed monthly bills, by day, by
 * feature and by account. Money in less all of that is the profit.
 */

const PERIODS = [7, 30, 90] as const;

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

  const picker = (
    <div className="inline-flex rounded-lg border border-[var(--border-default)] overflow-hidden" role="radiogroup" aria-label="Period">
      {PERIODS.map((p) => (
        <button key={p} role="radio" aria-checked={days === p} onClick={() => setDays(p)}
          className={cn('h-8 px-3 text-body', days === p ? 'bg-[var(--text-primary)] text-[var(--bg-app)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}>
          {p} days
        </button>
      ))}
    </div>
  );

  if (isLoading) return <><AdminHeader title="Costs" actions={picker} /><div className="flex justify-center py-16"><Spinner size="lg" /></div></>;
  if (isError || !data) return <><AdminHeader title="Costs" actions={picker} /><p className="text-body text-[var(--text-tertiary)]">{errMsg(error, 'Costs could not be loaded.')}</p></>;

  const t = data.totals;
  const spend = t.icypeas_usd + t.ai_usd + t.stripe_fees_usd + t.fixed_usd;

  return (
    <>
      <AdminHeader title="Costs" sub={`What running Sincerely cost over the last ${data.days} days, beside what it brought in.`} actions={picker} />
      <Refreshing active={isPlaceholderData} className="space-y-4">
        {!data.ai_ready && <Banner tone="warn" icon={AlertTriangle}>Run database migration 123 to start recording AI calls. Icypeas, Stripe and fixed costs show already.</Banner>}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Tile label="Money in" value={usd(t.revenue_usd)} sub="Payments, refunds taken off" />
          <Tile label="Costs" value={usd(spend)} sub={`Icypeas ${usd(t.icypeas_usd)}, AI ${usd(t.ai_usd)}, fees ${usd(t.stripe_fees_usd)}, fixed ${usd(t.fixed_usd)}`} />
          <Tile label="Profit" value={usd(t.profit_usd)} tone={moneyTone(t.profit_usd)} />
          <Tile label="Margin" value={t.margin == null ? '—' : `${Math.round(t.margin * 100)}%`} sub={t.margin == null ? 'Nothing paid in this period' : 'Of money in'} tone={t.margin != null && t.margin < 0.5 ? 'text-amber-700 dark:text-amber-400' : undefined} />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          <ChartCard title="Spend a day" hint="Icypeas and the AI model, per day">
            <BarChart data={data.daily.map((d) => ({ ...d, label: dayLabel(d.day) }))} barCategoryGap={2}>
              <CartesianGrid stroke="var(--border-subtle)" vertical={false} />
              <XAxis dataKey="label" {...axis} interval="preserveStartEnd" minTickGap={16} />
              <YAxis {...axis} width={48} tickFormatter={(v: number) => `$${v < 10 ? v.toFixed(v < 1 ? 2 : 1) : Math.round(v)}`} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-hover)', radius: 4 }}
                formatter={(v: number, name: string) => [fineUsd(v), name === 'icypeas_usd' ? 'Icypeas' : 'AI model']} />
              <Bar dataKey="icypeas_usd" stackId="c" fill="var(--indigo)" isAnimationActive={!reduced} />
              <Bar dataKey="ai_usd" stackId="c" fill="#A1A1AA" radius={[4, 4, 0, 0]} isAnimationActive={!reduced} />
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
              {data.ai_engine.daily_limit && <ReferenceLine y={data.ai_engine.daily_limit} stroke="#F59E0B" strokeDasharray="4 4" />}
              <Bar dataKey="worked" stackId="a" fill="var(--indigo)" isAnimationActive={!reduced} />
              <Bar dataKey="ai_failed" stackId="a" fill="#EF4444" radius={[4, 4, 0, 0]} isAnimationActive={!reduced} />
            </BarChart>
          </ChartCard>
        </div>

        <AiEngineCard data={data} />

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          <Card title="Icypeas by action" icon={Database} aside={<span className="text-caption text-[var(--text-tertiary)]">{t.icypeas_credits.toLocaleString()} Icypeas credits</span>}>
            {data.icypeas_by_action.length === 0 ? <p className="text-body text-[var(--text-tertiary)]">No paid lookups in this period.</p> : (
              <Table head={['Action', 'Calls', 'Credits', 'Cost']} rows={data.icypeas_by_action.map((a) => [actionLabel(a.action), a.calls.toLocaleString(), a.credits.toLocaleString(), fineUsd(a.cost_usd)])} />
            )}
          </Card>
          <Card title="AI by feature" icon={Bot} aside={<span className="text-caption text-[var(--text-tertiary)]">{t.ai_tokens.toLocaleString()} tokens</span>}>
            {data.ai_by_feature.length === 0 ? <p className="text-body text-[var(--text-tertiary)]">{data.ai_ready ? 'No AI calls in this period.' : 'Recorded once migration 123 is run.'}</p> : (
              <Table head={['Feature', 'Calls', 'Failed', 'Cost']} rows={data.ai_by_feature.map((f) => [featureLabel(f.feature), f.calls.toLocaleString(), f.failed ? `${f.failed.toLocaleString()} (${Math.round((f.failed / f.calls) * 100)}%)` : '0', fineUsd(f.cost_usd)])} />
            )}
          </Card>
        </div>

        <Card
          title="Accounts costing the most"
          icon={Flame}
          aside={t.ai_unattributed > 0 ? (
            <span className="text-caption text-[var(--text-tertiary)]" title="Calls made before accounts were recorded, or platform work no account asked for">
              {t.ai_unattributed.toLocaleString()} AI call{t.ai_unattributed === 1 ? '' : 's'} not tied to an account
            </span>
          ) : undefined}
        >
          {data.top_accounts.length === 0 ? <p className="text-body text-[var(--text-tertiary)]">No account has cost anything in this period.</p> : (
            <div className="relative overflow-x-auto -mx-4 -my-4">
              <table className="w-full min-w-[560px] text-left text-body">
                <thead>
                  <tr className="text-caption text-[var(--text-tertiary)] border-b border-[var(--border-subtle)]">
                    <th className="py-2 px-4 font-medium">Account</th>
                    <th className="py-2 px-2 font-medium text-right">Icypeas</th>
                    <th className="py-2 px-2 font-medium text-right">AI calls</th>
                    <th className="py-2 px-2 font-medium text-right">AI cost</th>
                    <th className="py-2 px-4 font-medium text-right">Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {data.top_accounts.map((u) => (
                    <tr key={u.user_id} className="border-b border-[var(--border-subtle)] last:border-0">
                      <td className="py-2 px-4 max-w-[280px] truncate"><Link to={`/admin/accounts?a=${u.user_id}&tab=credits`} className="text-[var(--text-primary)] hover:underline">{u.email}</Link></td>
                      <td className="py-2 px-2 text-right tabular">{fineUsd(u.icypeas_usd)}</td>
                      <td className="py-2 px-2 text-right tabular text-[var(--text-secondary)]">{u.ai_calls.toLocaleString()}</td>
                      <td className="py-2 px-2 text-right tabular text-[var(--text-secondary)]">{fineUsd(u.ai_usd)}</td>
                      <td className="py-2 px-4 text-right tabular text-[var(--text-secondary)]">{usd(u.revenue_usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Fixed costs" icon={Receipt} aside={<Link to="/admin/settings#fixed-costs" className="text-caption font-medium text-[var(--indigo-text)] hover:underline">Edit</Link>}>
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
        </Card>
      </Refreshing>
    </>
  );
}

function AiEngineCard({ data }: { data: AdminCostsReport }) {
  const e = data.ai_engine;
  const share = e.daily_limit ? Math.min(1, e.today_calls / e.daily_limit) : null;
  return (
    <Card title="AI model" icon={Bot}>
      {!e.provider ? (
        <p className="text-body text-[var(--text-tertiary)]">No model is set up (LLM_API_KEY or ANTHROPIC_API_KEY on the server), so replies are sorted by keyword rules.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <p className="text-caption text-[var(--text-tertiary)]">Model</p>
            <p className="text-body font-medium text-[var(--text-primary)] break-all">{e.provider} · {e.model}</p>
          </div>
          <div>
            <p className="text-caption text-[var(--text-tertiary)]">Priced at</p>
            <p className="text-body font-medium text-[var(--text-primary)]">
              {e.usd_per_mtok_in || e.usd_per_mtok_out ? `$${e.usd_per_mtok_in} in, $${e.usd_per_mtok_out} out per million tokens` : 'Free (no rates set)'}
            </p>
            <p className="text-micro text-[var(--text-tertiary)]">AI_USD_PER_MTOK_IN and _OUT on the server</p>
          </div>
          <div>
            <p className="text-caption text-[var(--text-tertiary)]">Calls today (UTC)</p>
            <p className="text-body font-medium text-[var(--text-primary)] tabular">
              {e.today_calls.toLocaleString()}{e.daily_limit ? ` of ${e.daily_limit.toLocaleString()}` : ''}
            </p>
            {share != null && (
              <div className="mt-1.5 h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden" role="meter" aria-valuemin={0} aria-valuemax={e.daily_limit ?? 0} aria-valuenow={e.today_calls} aria-label="AI calls today">
                <div className={cn('h-full rounded-full', share > 0.9 ? 'bg-red-500' : share > 0.7 ? 'bg-amber-500' : 'bg-[var(--indigo)]')} style={{ width: `${Math.max(2, share * 100)}%` }} />
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

function ChartCard({ title, hint, children }: { title: string; hint: string; children: ReactElement }) {
  return (
    <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4" aria-label={title}>
      <h3 className="text-strong font-semibold text-[var(--text-primary)]">{title}</h3>
      <p className="text-micro text-[var(--text-tertiary)]">{hint}</p>
      <div className="h-44 mt-3 -ml-2">
        <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>
      </div>
    </section>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="relative overflow-x-auto -mx-4 -my-4">
      <table className="w-full text-left text-body">
        <thead>
          <tr className="text-caption text-[var(--text-tertiary)] border-b border-[var(--border-subtle)]">
            {head.map((h, i) => <th key={h} className={cn('py-2 font-medium', i === 0 ? 'px-4' : 'px-2 text-right', i === head.length - 1 && 'pr-4')}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="border-b border-[var(--border-subtle)] last:border-0">
              {r.map((c, i) => <td key={i} className={cn('py-2', i === 0 ? 'px-4 text-[var(--text-primary)]' : 'px-2 text-right tabular text-[var(--text-secondary)]', i === r.length - 1 && 'pr-4')}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
