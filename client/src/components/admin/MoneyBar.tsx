import { cn } from '../../lib/utils';
import { moneyTone, usd } from './adminFormat';

export interface MoneyPart { label: string; value: number; swatch: string; sub?: string }

/*
 * Where the money went. The bar is everything that came in; each cost takes
 * its slice from the left and what is left at the right is ours. When costs
 * run past what came in, the bar is the costs instead, and a mark shows
 * where the money ran out.
 */
export function MoneyBar({ revenue, revenueSub, parts, profit, profitSub, profitSubTone }: {
  revenue: number; revenueSub?: string; parts: MoneyPart[]; profit: number; profitSub?: string; profitSubTone?: string;
}) {
  const spend = parts.reduce((s, p) => s + p.value, 0);
  const scale = Math.max(revenue, spend);
  const share = (n: number) => (revenue > 0 ? `${Math.round((n / revenue) * 1000) / 10}% of it` : undefined);
  const kept = Math.max(0, revenue - spend);
  const short = spend > revenue && revenue > 0;
  const slices = [...parts, { label: 'Kept', value: kept, swatch: 'bg-emerald-500' }].filter((p) => p.value > 0);

  return (
    <div>
      <div
        className="relative flex h-8 gap-0.5 overflow-hidden rounded-md bg-[var(--bg-active)]"
        role="img"
        aria-label={`${usd(revenue)} in. ${parts.map((p) => `${p.label} ${usd(p.value)}`).join(', ')}. Profit ${usd(profit)}.`}
      >
        {scale > 0 && slices.map((p) => (
          <span key={p.label} title={`${p.label}: ${usd(p.value)}`} className={cn('h-full min-w-[3px]', p.swatch)} style={{ flex: `${p.value / scale} 1 0` }} />
        ))}
        {short && <span aria-hidden className="absolute inset-y-0 w-0.5 bg-[var(--text-primary)]" style={{ left: `${(revenue / scale) * 100}%` }} />}
      </div>
      {short && <p className="mt-2 text-body text-red-600 dark:text-red-400">Costs ran {usd(spend - revenue)} past what came in. The mark shows where the money ran out.</p>}

      <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none">
        <Item label="Money in" value={usd(revenue)} sub={revenueSub} />
        {parts.map((p) => <Item key={p.label} label={p.label} swatch={p.swatch} value={usd(p.value)} sub={p.sub ?? share(p.value)} />)}
        <Item label="Profit" swatch="bg-emerald-500" value={usd(profit)} tone={moneyTone(profit)} sub={profitSub ?? (profit > 0 ? share(profit) : undefined)} subTone={profitSubTone} />
      </dl>
    </div>
  );
}

function Item({ label, value, sub, swatch, tone, subTone }: { label: string; value: string; sub?: string; swatch?: string; tone?: string; subTone?: string }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-body text-[var(--text-tertiary)]">
        {swatch && <span aria-hidden className={cn('h-2 w-2 rounded-sm shrink-0', swatch)} />}{label}
      </dt>
      <dd className={cn('mt-1.5 figure-md tabular', tone || 'text-[var(--text-primary)]')}>{value}</dd>
      {sub && <dd className={cn('mt-1.5 text-caption', subTone || 'text-[var(--text-tertiary)]')}>{sub}</dd>}
    </div>
  );
}
