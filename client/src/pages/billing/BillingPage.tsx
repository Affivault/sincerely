import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { PageHeader } from '../../components/shared/PageHeader';
import { billingApi } from '../../api/billing.api';
import { CreditsPanel } from '../../components/billing/CreditsPanel';
import { PLANS, isUnlimited, type PlanId, formatDate } from '@lemlist/shared';
import { cn } from '../../lib/utils';
import { CreditCard, Mail, Inbox, Check, Sparkles, Zap, Building2, ExternalLink, ArrowDown } from 'lucide-react';

// Customer-facing plans, in display order. (Trial is internal-only.)
const DISPLAY_PLANS: PlanId[] = ['starter', 'growth', 'scale'];
type Interval = 'monthly' | 'annual';

function fmtLimit(n: number): string {
  return isUnlimited(n) ? 'Unlimited' : n.toLocaleString();
}

/** A dashboard-grade usage tile: big number, quiet unit, thin progress track. */
function UsageMeter({ icon: Icon, label, used, limit }: {
  icon: React.ElementType; label: string; used: number; limit: number;
}) {
  const unlimited = isUnlimited(limit);
  const pct = unlimited ? 0 : Math.min(100, limit > 0 ? (used / limit) * 100 : 0);
  // Restrained by default; the meter only warms as a functional signal near the cap.
  const color = pct >= 90 ? '#BE4A3B' : pct >= 75 ? '#B88124' : 'var(--indigo)';
  const remaining = unlimited ? null : Math.max(0, limit - used);

  return (
    <div className="px-5 py-4">
      <div className="flex items-center gap-2 text-[var(--text-tertiary)]">
        <Icon className="h-4 w-4 flex-shrink-0" strokeWidth={1.75} style={{ color: 'var(--indigo)' }} />
        <span className="text-body font-medium truncate">{label}</span>
        {!unlimited && (
          <span className="ml-auto text-caption font-medium tabular text-[var(--text-tertiary)] flex-shrink-0">
            {Math.round(pct)}%
          </span>
        )}
      </div>

      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="text-hero font-semibold text-[var(--text-primary)] tabular leading-none tracking-[-0.03em]">
          {used.toLocaleString()}
        </span>
        <span className="text-strong text-[var(--text-tertiary)]">/ {fmtLimit(limit)}</span>
      </div>

      <div className="mt-3 h-1.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
        {unlimited
          ? <div className="h-full w-full rounded-full bg-[var(--indigo)] opacity-25" />
          : <div className="h-full rounded-full transition-all duration-700" style={{ width: `${pct}%`, background: color }} />}
      </div>
      <p className="mt-2 text-caption text-[var(--text-tertiary)] truncate">
        {unlimited ? 'Unlimited on your plan' : `${remaining!.toLocaleString()} remaining this month`}
      </p>
    </div>
  );
}

export function BillingPage() {
  const [interval, setInterval] = useState<Interval>('monthly');
  const [busy, setBusy] = useState<PlanId | 'portal' | null>(null);

  const queryClient = useQueryClient();
  const { data: usage, isLoading } = useQuery({
    queryKey: ['billing', 'usage'],
    queryFn: billingApi.usage,
  });

  const [result, setResult] = useState<'checking' | 'pending' | 'confirmed' | 'cancelled' | null>(null);
  const refreshPlan = async () => {
    setResult('checking');
    try {
      const fresh = await billingApi.refresh();
      await queryClient.cancelQueries({ queryKey: ['billing', 'usage'] });
      queryClient.setQueryData(['billing', 'usage'], fresh);
      setResult(['starter', 'growth'].includes(fresh.plan) &&
        ['active', 'trialing'].includes(fresh.status) ? 'confirmed' : 'pending');
    } catch {
      setResult('pending');
    }
  };

  useEffect(() => {
    const status = new URLSearchParams(window.location.search).get('status');
    if (!status || !['success', 'changed', 'cancel'].includes(status)) return;
    window.history.replaceState(window.history.state, '', '/billing');
    if (status === 'cancel') setResult('cancelled');
    else void refreshPlan();
  }, []);

  const onUpgrade = async (planId: PlanId) => {
    if (busy || result === 'checking' || result === 'pending') return;
    if (planId === 'scale') {
      window.location.href = 'mailto:hello@usesincerely.com?subject=Sincerely%20Scale%20plan';
      return;
    }
    if (planId !== 'starter' && planId !== 'growth') return;
    setBusy(planId);
    try {
      const { url } = await billingApi.checkout(planId, interval);
      if (typeof url !== 'string' || !url) throw new Error('No checkout URL returned');
      window.location.href = url;
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not start checkout. Please try again.');
      setBusy(null);
    }
  };

  const onManageBilling = async () => {
    if (busy) return;
    setBusy('portal');
    try {
      const { url } = await billingApi.portal();
      if (typeof url !== 'string' || !url) throw new Error('No portal URL returned');
      window.location.href = url;
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not open the billing portal.');
      setBusy(null);
    }
  };

  const currentPlan = usage?.plan;
  const isTrialing = usage?.status === 'trialing';
  const renewLabel = usage?.currentPeriodEnd
    ? formatDate(new Date(usage.currentPeriodEnd))
    : null;

  return (
    <>
    <div>
      <PageHeader
        icon={CreditCard}
        title="Billing & usage"
        description="Your plan, this month's usage and credits, and upgrade options."
        actions={
          usage?.hasBilling && (
            <button
              onClick={onManageBilling}
              disabled={busy === 'portal'}
              className="flex items-center gap-1.5 h-9 px-3.5 rounded-md text-strong font-medium border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-60 transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {busy === 'portal' ? 'Opening…' : 'Manage billing'}
            </button>
          )
        }
      />

      {result && <div role="status" className="mb-5 rounded-lg border border-[var(--border-default)] p-4">
        {result === 'checking' && 'Checking your plan with Stripe…'}
        {result === 'pending' && <>Your subscription hasn’t been confirmed yet. Please don’t pay again. <button className="underline" onClick={refreshPlan}>Check again</button> · <a className="underline" href="mailto:hello@usesincerely.com?subject=Billing">Contact support</a></>}
        {result === 'confirmed' && <>Your {usage?.planName} {isTrialing ? 'trial' : 'plan'} is active. </>}
        {result === 'cancelled' && 'Checkout cancelled. You can continue with your current plan. '}
        {['confirmed', 'cancelled'].includes(result) && <Link className="underline" to="/start">Continue guided setup</Link>}
      </div>}

      {/* Current plan summary */}
      {/* The plan is the hero: a brand-tinted card with the plan mark. */}
      <div className="relative mb-6" data-plan-hero>
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div className="flex min-w-0 items-start gap-3.5">
          <span className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[var(--brand-grad-from)] to-[var(--brand-grad-to)] text-white shadow-[0_6px_16px_-6px_rgba(75,91,194,0.6)]">
            {currentPlan === 'scale' ? <Building2 className="h-5 w-5" /> : currentPlan === 'growth' ? <Zap className="h-5 w-5" /> : <Sparkles className="h-5 w-5" />}
          </span>
          <div className="min-w-0">
            <p className="text-body font-medium text-[var(--text-tertiary)]">Current plan</p>
            <div className="mt-1 flex items-center gap-2.5">
              <h2 className="text-display font-semibold text-[var(--text-primary)] tracking-[-0.02em] leading-none">
                {usage ? usage.planName : '—'}
              </h2>
              {isTrialing && (
                <span className="text-micro font-medium px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
                  Trial
                </span>
              )}
            </div>
            <p className="mt-2 text-body text-[var(--text-tertiary)]">
              {isTrialing && usage?.trialEndsAt
                ? `Trial ends ${formatDate(new Date(usage.trialEndsAt))}`
                : renewLabel
                  ? `Renews ${renewLabel}`
                  : 'No active subscription'}
            </p>
            <a href="#plans" className="mt-3 inline-flex items-center gap-1 text-body font-semibold text-[var(--indigo-text)] hover:underline">
              Compare plans <ArrowDown className="h-3.5 w-3.5" />
            </a>
          </div>
          </div>

          <div className="flex items-center gap-2">
            <FeatureChip label="Relay replies" on={!!usage?.features.sara} />
            <FeatureChip label="A/B testing" on={!!usage?.features.abTesting} />
          </div>
        </div>

        <div className="fact-strip grid-cols-1 sm:grid-cols-2 mt-5">
          <UsageMeter icon={Mail} label="Emails this month" used={usage?.emailsSent ?? 0} limit={usage?.emailsLimit ?? 0} />
          <UsageMeter icon={Inbox} label="Connected inboxes" used={usage?.inboxes ?? 0} limit={usage?.inboxLimit ?? 0} />
        </div>
      </div>

      <CreditsPanel />

      {/* Plans */}
      <div id="plans" className="flex items-center justify-between mb-4 mt-8 scroll-mt-6">
        <div>
          <h2 className="text-heading font-semibold text-[var(--text-primary)] tracking-[-0.01em]">Plans</h2>
          <p className="text-body text-[var(--text-tertiary)] mt-0.5">Upgrade any time — changes are prorated.</p>
        </div>
        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
          {(['monthly', 'annual'] as Interval[]).map((i) => (
            <button
              key={i}
              onClick={() => setInterval(i)}
              className={cn(
                'h-7 px-3 rounded-md text-body font-medium capitalize transition-colors',
                interval === i ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]'
              )}
            >
              {i}
            </button>
          ))}
        </div>
      </div>

      <p className="text-body text-[var(--text-secondary)]">
        First time Starter and Growth subscribers get a 10-day trial. A payment method is required.
        Cancel before the trial ends to avoid a charge. Subscriptions renew automatically.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {DISPLAY_PLANS.map((id) => {
          const plan = PLANS[id];
          const isCurrent = currentPlan === id;
          const featured = id === 'growth';
          const Icon = id === 'scale' ? Building2 : id === 'growth' ? Zap : Sparkles;
          const price = interval === 'annual' ? plan.priceAnnual : plan.priceMonthly;
          return (
            <div
              key={id}
              className={cn(
                'relative panel p-5 flex flex-col gap-5',
                featured && 'ring-1 ring-[var(--indigo)] shadow-[0_8px_30px_-12px_rgba(47,63,156,0.35)]',
                isCurrent && !featured && 'border-[var(--indigo)]'
              )}
            >
              {featured && !isCurrent && (
                <span className="absolute -top-2.5 left-5 text-caption font-medium px-2 py-0.5 rounded-full bg-[var(--indigo)] text-white shadow-sm">
                  Recommended
                </span>
              )}

              <div className="flex items-center justify-between">
                <span className={cn(
                  'flex h-9 w-9 items-center justify-center rounded-xl',
                  featured ? 'bg-[var(--indigo)]' : 'bg-[var(--indigo-subtle)]'
                )}>
                  <Icon className={cn('h-4 w-4', featured ? 'text-white' : 'text-[var(--indigo-text)]')} />
                </span>
                {isCurrent && (
                  <span className="flex items-center gap-1 text-micro font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                    <Check className="h-3 w-3" /> Current
                  </span>
                )}
              </div>

              <div>
                <h3 className="text-heading font-semibold text-[var(--text-primary)]">{plan.name}</h3>
                <div className="mt-1.5 flex items-baseline gap-1">
                  {price === null ? (
                    <span className="text-hero font-semibold text-[var(--text-primary)] tracking-[-0.02em]">Custom</span>
                  ) : (
                    <>
                      <span className="text-hero font-semibold text-[var(--text-primary)] tabular tracking-[-0.02em]">
                        ${interval === 'annual' ? Math.round(price / 12) : price}
                      </span>
                      <span className="text-strong text-[var(--text-tertiary)]">/mo</span>
                    </>
                  )}
                </div>
                <p className="text-caption text-[var(--text-tertiary)] mt-1 h-4">
                  {price === null
                    ? 'Tailored to your volume'
                    : interval === 'annual'
                      ? `$${price.toLocaleString()} billed yearly`
                      : 'billed monthly'}
                </p>
              </div>

              <div className="h-px bg-[var(--border-subtle)]" />

              <ul className="space-y-2 text-body text-[var(--text-secondary)]">
                <PlanLine>{fmtLimit(plan.maxInboxes)} sending inbox{plan.maxInboxes === 1 ? '' : 'es'}</PlanLine>
                <PlanLine>{fmtLimit(plan.emailsPerMonth)} emails / month</PlanLine>
                <PlanLine>{id === 'scale' ? 'Credits sized to your volume' : `${plan.prospectCredits.toLocaleString()} credits / month`}</PlanLine>
                <PlanLine muted={!plan.features.sara}>Relay reply drafts for approval</PlanLine>
                <PlanLine muted={!plan.features.abTesting}>A/B subject &amp; body testing</PlanLine>
              </ul>

              <button
                disabled={result === 'checking' || result === 'pending' || isCurrent || !!busy}
                onClick={() => onUpgrade(id)}
                className={cn(
                  'mt-auto h-10 rounded-lg text-strong font-semibold transition-colors',
                  isCurrent
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)] cursor-default'
                    : featured
                      ? 'bg-[var(--indigo)] text-white hover:opacity-90 disabled:opacity-60'
                      : 'border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-60'
                )}
              >
                {isCurrent ? 'Your current plan' : busy === id ? 'Starting…' : id === 'scale' ? 'Contact sales' : 'Upgrade'}
              </button>
            </div>
          );
        })}
      </div>

      {isLoading && <p className="text-body text-[var(--text-tertiary)] mt-4">Loading usage…</p>}
    </div>
    </>
  );
}

function FeatureChip({ label, on }: { label: string; on: boolean }) {
  return (
    <span className={cn(
      'flex items-center gap-1.5 text-caption font-medium px-2.5 py-1 rounded-full border',
      on
        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
        : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)] border-[var(--border-subtle)]'
    )}>
      <span className={cn('h-1.5 w-1.5 rounded-full', on ? 'bg-emerald-500' : 'bg-[var(--text-muted)]')} />
      {label}
    </span>
  );
}

function PlanLine({ muted = false, children }: { muted?: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <Check className={cn('h-3.5 w-3.5 mt-0.5 flex-shrink-0', muted ? 'text-[var(--text-tertiary)]' : 'text-[var(--indigo-text)]')} />
      <span className={cn(muted && 'text-[var(--text-tertiary)]')}>{children}</span>
    </li>
  );
}
