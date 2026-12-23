import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, Copy, Plus } from 'lucide-react';
import { formatDate, type AdminCoupon, type AdminCouponDuration } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { Modal } from '../ui/Modal';
import { Spinner } from '../ui/Spinner';
import { Segmented } from '../ui/Segmented';
import { useConfirm } from '../ui/ConfirmDialog';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { Banner, Nothing, Section, errMsg, inputBase, inputCls, useAdminAction, TableFrame, theadCls, trCls } from './adminUi';

/*
 * Promotion codes for checkout. Each is a Stripe coupon with a code people
 * type on the Stripe checkout page, which already takes codes. Stripe keeps
 * them, so a code made in the Stripe dashboard shows here as well.
 */

const DURATIONS: Array<{ value: AdminCouponDuration; label: string }> = [
  { value: 'once', label: 'First payment' },
  { value: 'repeating', label: 'Some months' },
  { value: 'forever', label: 'Forever' },
];

export function couponOff(c: Pick<AdminCoupon, 'percent_off' | 'amount_off_usd' | 'duration' | 'duration_in_months'>): string {
  const off = c.percent_off != null ? `${c.percent_off}% off` : c.amount_off_usd != null ? `$${c.amount_off_usd.toLocaleString()} off` : 'Discount';
  const how = c.duration === 'forever' ? 'for good'
    : c.duration === 'repeating' ? `for ${c.duration_in_months} month${c.duration_in_months === 1 ? '' : 's'}`
      : 'the first payment';
  return `${off} ${how}`;
}

function NewCoupon({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<'percent' | 'amount'>('percent');
  const [value, setValue] = useState('20');
  const [duration, setDuration] = useState<AdminCouponDuration>('once');
  const [months, setMonths] = useState('3');
  const [uses, setUses] = useState('');
  const [expires, setExpires] = useState('');
  const [firstTime, setFirstTime] = useState(true);

  const create = useAdminAction(
    () => adminApi.createCoupon({
      code: code.trim().toUpperCase(), kind, value: Number(value), duration,
      months: duration === 'repeating' ? Number(months) : null,
      max_redemptions: uses.trim() ? Number(uses) : null,
      expires_on: expires || null,
      first_time_only: firstTime,
    }),
    (c) => `${c.code} is live at checkout.`,
    'The code could not be made.',
  );

  const ok = /^[A-Za-z0-9][A-Za-z0-9_-]{2,39}$/.test(code.trim()) && Number(value) > 0 && (duration !== 'repeating' || Number(months) >= 1);

  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => { e.preventDefault(); if (ok) create.mutate(undefined, { onSuccess: onDone }); }}
    >
      <label className="block text-body text-[var(--text-secondary)]">
        Code
        <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/\s+/g, ''))} placeholder="LAUNCH20" maxLength={40} className={cn(inputCls, 'mt-1.5 font-mono uppercase')} autoFocus />
      </label>
      <div className="block text-body text-[var(--text-secondary)]">
        Discount
        <div className="mt-1.5 flex items-center gap-2">
          <Segmented size="sm" label="Kind of discount" value={kind} onChange={setKind} options={[{ value: 'percent', label: '%' }, { value: 'amount', label: '$' }]} />
          <input type="number" min={1} max={kind === 'percent' ? 100 : 10000} value={value} onChange={(e) => setValue(e.target.value)} aria-label={kind === 'percent' ? 'Percent off' : 'Dollars off'} className={cn(inputBase, 'w-28 tabular')} />
          <span className="text-body text-[var(--text-secondary)]">{kind === 'percent' ? '% off' : 'USD off'}</span>
        </div>
      </div>
      <div className="block text-body text-[var(--text-secondary)] sm:col-span-2">
        How long it lasts
        <div className="mt-1.5 flex items-center gap-2 flex-wrap">
          <Segmented size="sm" label="How long it lasts" value={duration} onChange={setDuration} options={DURATIONS} />
          {duration === 'repeating' && (
            <>
              <input type="number" min={1} max={36} value={months} onChange={(e) => setMonths(e.target.value)} aria-label="Months" className={cn(inputBase, 'w-20 tabular')} />
              <span className="text-body text-[var(--text-secondary)]">months</span>
            </>
          )}
        </div>
      </div>
      <label className="block text-body text-[var(--text-secondary)]">
        Uses (empty for no limit)
        <input type="number" min={1} value={uses} onChange={(e) => setUses(e.target.value)} placeholder="No limit" className={cn(inputCls, 'mt-1.5 tabular')} />
      </label>
      <label className="block text-body text-[var(--text-secondary)]">
        Last day it works (optional)
        <input type="date" value={expires} min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)} onChange={(e) => setExpires(e.target.value)} className={cn(inputCls, 'mt-1.5')} />
      </label>
      <label className="flex items-center gap-2 text-body text-[var(--text-secondary)] sm:col-span-2">
        <Checkbox checked={firstTime} onChange={setFirstTime} aria-label="New customers only" />
        <span onClick={() => setFirstTime((v) => !v)}>New customers only (their first payment)</span>
      </label>
      <div className="flex items-center gap-2 pt-2 sm:col-span-2">
        <Button type="submit" disabled={!ok || create.isPending}>{create.isPending ? 'Making it...' : 'Make the code'}</Button>
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

/** The code itself is the button: the next thing anyone does with one is paste it. */
function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };
  return (
    <button onClick={copy} aria-label={copied ? `Copied ${code}` : `Copy ${code}`} title="Copy" className="group/code inline-flex items-center gap-1.5 h-7 px-2 -ml-2 rounded-md font-mono text-strong font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]">
      {code}
      {copied ? <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="h-3 w-3 text-[var(--text-tertiary)] opacity-0 group-hover/code:opacity-100 group-focus-visible/code:opacity-100" />}
    </button>
  );
}

export function AdminCoupons() {
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [showOff, setShowOff] = useState(false);
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['admin', 'coupons'], queryFn: adminApi.coupons });
  const toggle = useAdminAction(
    (c: AdminCoupon) => adminApi.setCouponActive(c.id, !c.active),
    (c) => (c.active ? `${c.code} works again.` : `${c.code} no longer works.`),
    'The code could not be changed.',
  );

  const header = (
    <AdminHeader
      title="Coupons"
      sub="Codes people type at checkout for a discount on their plan."
      actions={data?.configured ? <Button onClick={() => setAdding(true)}><Plus className="h-3.5 w-3.5" /> New code</Button> : undefined}
    />
  );
  if (isLoading) return <>{header}<div className="flex justify-center py-16"><Spinner size="lg" /></div></>;
  if (isError || !data) return <>{header}<p className="text-body text-[var(--text-tertiary)]">{errMsg(error, 'The codes could not be loaded from Stripe.')}</p></>;
  if (!data.configured) return <>{header}<Banner tone="warn" icon={AlertTriangle}>Stripe is not set up on the server, so there are no codes to manage.</Banner></>;

  const live = data.coupons.filter((c) => c.active);
  const shown = showOff ? data.coupons : live;
  const redeemed = data.coupons.reduce((n, c) => n + c.times_redeemed, 0);

  return (
    <>
      {header}
      <div className="space-y-6">
        <Modal isOpen={adding} onClose={() => setAdding(false)} title="New code" description="Live at checkout as soon as it is made." size="lg">
          <NewCoupon onDone={() => setAdding(false)} />
        </Modal>
        <Section
          title={`${live.length} working code${live.length === 1 ? '' : 's'}`}
          aside={(
            <span className="flex items-center gap-3 text-caption text-[var(--text-tertiary)]">
              <span className="tabular">{redeemed.toLocaleString()} use{redeemed === 1 ? '' : 's'} in all</span>
              {data.coupons.length > live.length && (
                <button onClick={() => setShowOff((v) => !v)} className="font-medium text-[var(--indigo-text)] hover:underline">
                  {showOff ? 'Hide switched-off codes' : `Show ${data.coupons.length - live.length} switched off`}
                </button>
              )}
            </span>
          )}
        >
          {shown.length === 0 ? (
            <Nothing>{data.coupons.length ? 'Every code is switched off.' : 'No codes yet. Make one, then share it: people type it on the checkout page when they pick a plan.'}</Nothing>
          ) : (
            <TableFrame min={640}>
                <thead>
                  <tr className={theadCls}>
                    <th>Code</th>
                    <th>Gives</th>
                    <th className="text-right">Used</th>
                    <th>Ends</th>
                    <th className="text-right" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => (
                    <tr key={c.id} className={cn(trCls, !c.active && 'opacity-60')}>
                      <td>
                        <CopyCode code={c.code} />
                        {c.first_time_only && <span className="ml-2.5 whitespace-nowrap text-[var(--text-tertiary)]">new customers only</span>}
                      </td>
                      <td className="text-[var(--text-secondary)]">{couponOff(c)}</td>
                      <td className="text-right tabular text-[var(--text-secondary)]">
                        {c.times_redeemed.toLocaleString()}{c.max_redemptions ? ` of ${c.max_redemptions.toLocaleString()}` : ''}
                      </td>
                      <td className="text-[var(--text-secondary)]">{c.expires_at ? formatDate(c.expires_at) : 'Never'}</td>
                      <td className="text-right">
                        <Button
                          size="sm"
                          variant={c.active ? 'ghost' : 'secondary'}
                          disabled={toggle.isPending}
                          onClick={() => (c.active
                            ? confirm({ title: `Switch ${c.code} off?`, body: 'Nobody new can use it. Anyone already on the discount keeps it.', confirmLabel: 'Switch off', tone: 'danger' }, () => toggle.mutate(c))
                            : toggle.mutate(c))}
                        >
                          {c.active ? 'Switch off' : 'Switch on'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableFrame>
          )}
        </Section>
        <p className="text-caption text-[var(--text-tertiary)]">
          To give one account a discount without a code, open the account and use Billing, Discount.
        </p>
      </div>
    </>
  );
}
