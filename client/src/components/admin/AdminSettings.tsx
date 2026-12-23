import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { APP_LINK_HOSTS, CREDIT_ACTION_LABELS, PLATFORM_SWITCHES, formatDateTime, type PlatformSwitchDef, type AdminAlertKind, type AppLinkId, type AppLinks, type AdminSettingsResponse, type CreditAction, type PlanId, type PlatformSettings, type SignupMode } from '@lemlist/shared';
import { adminApi } from '../../api/admin.api';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { Toggle } from '../ui/Toggle';
import { useConfirm } from '../ui/ConfirmDialog';
import { cn } from '../../lib/utils';
import { AdminHeader } from './AdminShell';
import { Banner, ReasonDialog, TableFrame, errMsg, inputBase, inputCls, theadCls, trCls, useAdminAction } from './adminUi';

/*
 * What applies to everyone, changed without a deploy: plan limits, credit
 * prices, who can sign up, and an announcement on every page. Each takes
 * effect within half a minute everywhere, and each change is in Activity.
 */
export function AdminSettings() {
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['admin', 'settings'], queryFn: adminApi.settings });
  // Links from System and Costs land on one card (#switches, #fixed-costs) once it is drawn.
  // From the menu too, when this page is already open.
  const loaded = !!data;
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!loaded || !hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [loaded, hash, key]);

  if (isLoading) return <><AdminHeader title="Settings" /><div className="flex justify-center py-16"><Spinner size="lg" /></div></>;
  if (isError || !data) return <><AdminHeader title="Settings" /><p className="text-body text-[var(--text-tertiary)]">{errMsg(error, 'Settings could not be loaded.')}</p></>;

  return (
    <>
      <AdminHeader title="Settings" sub="Applies to every account, within half a minute, with no deploy. Blank means the default." />
      <nav aria-label="Settings on this page" className="flex gap-x-5 gap-y-1 flex-wrap mb-2 text-body">
        {CONTENTS.map(([id, label]) => <a key={id} href={`#${id}`} className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)] underline decoration-[var(--border-strong)] underline-offset-4 py-1">{label}</a>)}
      </nav>
      <div>
        {!data.ready && <Banner tone="warn" icon={AlertTriangle}>Run database migration 102 to save settings. Until then the platform runs on its defaults.</Banner>}
        <SwitchesCard data={data} />
        <AlertsCard />
        <SignupsCard data={data} />
        <AnnouncementCard data={data} />
        <AppLinksCard data={data} />
        <PlansCard data={data} />
        <PricesCard data={data} />
        <FixedCostsCard data={data} />
      </div>
    </>
  );
}

const CONTENTS = [
  ['switches', 'Switches'], ['alerts', 'Email alerts'], ['sign-ups', 'Sign-ups'], ['announcement', 'Announcement'],
  ['apps', 'Sincerely apps'], ['plans', 'Plan limits'], ['prices', 'Credit prices'], ['fixed-costs', 'Fixed costs'],
] as const;

/** One setting: what it is on the left, the controls on the right. */
function Setting({ id, title, sub, stamp, children }: { id: typeof CONTENTS[number][0]; title: string; sub: ReactNode; stamp?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-[calc(var(--frame-top,52px)+4px)] grid grid-cols-[minmax(0,1fr)] xl:grid-cols-[260px_minmax(0,1fr)] gap-x-12 gap-y-4 py-8 border-t border-[var(--border-subtle)]">
      <div>
        <h2 className="text-heading font-medium tracking-[-0.015em] text-[var(--text-primary)]">{title}</h2>
        <p className="mt-1.5 text-body leading-relaxed text-[var(--text-tertiary)] max-w-[60ch]">{sub}</p>
        {stamp}
      </div>
      <div className="min-w-0 max-w-[768px]">{children}</div>
    </section>
  );
}

/** Puts a fresh settings answer straight into the cache, and refreshes what the app shows. */
function useSaved() {
  const qc = useQueryClient();
  return (r: AdminSettingsResponse) => {
    qc.setQueryData(['admin', 'settings'], r);
    qc.invalidateQueries({ queryKey: ['platform'] });
  };
}

function Stamp({ data, k }: { data: AdminSettingsResponse; k: keyof PlatformSettings }) {
  const u = data.updated[k];
  return u ? <p className="mt-3 text-caption leading-relaxed text-[var(--text-tertiary)]">Changed {formatDateTime(u.at)}{u.by && <span className="block">by {u.by}</span>}</p> : null;
}

const MODES: Array<{ id: SignupMode; label: string; sub: string }> = [
  { id: 'open', label: 'Open', sub: 'Anyone can sign up.' },
  { id: 'invite', label: 'Invite-only', sub: 'Only the addresses and @domains below.' },
  { id: 'closed', label: 'Closed', sub: 'Nobody new. Existing accounts are untouched.' },
];

function SignupsCard({ data }: { data: AdminSettingsResponse }) {
  const confirm = useConfirm();
  const saved = useSaved();
  const s = data.settings.signups;
  const [mode, setMode] = useState<SignupMode>(s.mode);
  const [allow, setAllow] = useState(s.allow.join('\n'));
  useEffect(() => { setMode(s.mode); setAllow(s.allow.join('\n')); }, [s.mode, s.allow]);
  const list = useMemo(() => allow.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean), [allow]);
  const changed = mode !== s.mode || list.join('\n') !== s.allow.join('\n');
  const mut = useAdminAction(() => adminApi.saveSignups({ mode, allow: list }), 'Sign-ups saved.', 'Sign-ups could not be saved.');
  const save = () => {
    const run = () => mut.mutate(undefined, { onSuccess: saved });
    if (mode === 'closed' && s.mode !== 'closed') confirm({ title: 'Close sign-ups?', body: 'Nobody new can make an account, by email or Google, until you open them again.', confirmLabel: 'Close sign-ups', tone: 'danger' }, run);
    else run();
  };

  return (
    <Setting id="sign-ups" title="Sign-ups" sub="Who can make a new account, by email or Google." stamp={<Stamp data={data} k="signups" />}>
      <div role="radiogroup" aria-label="Who can sign up" className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {MODES.map((m) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={mode === m.id}
            onClick={() => setMode(m.id)}
            className={cn(
              'text-left rounded-lg border px-3 py-2.5 transition-colors',
              mode === m.id ? 'border-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--text-primary)]' : 'border-[var(--border-default)] hover:border-[var(--border-strong)]',
            )}
          >
            <p className="text-strong font-medium text-[var(--text-primary)]">{m.label}</p>
            <p className="mt-0.5 text-body text-[var(--text-tertiary)]">{m.sub}</p>
          </button>
        ))}
      </div>
      {mode === 'invite' && (
        <label className="block mt-4 text-body text-[var(--text-secondary)]">
          Who may sign up: one per line, an address or a whole @domain
          <textarea value={allow} onChange={(e) => setAllow(e.target.value)} rows={4} placeholder={'jane@acme.com\n@acme.com'} className={cn(inputCls, 'mt-1 h-auto py-2 font-mono resize-y')} />
        </label>
      )}
      <div className="mt-4 flex items-center gap-2">
        <Button disabled={!changed || mut.isPending || !data.ready} onClick={save}>{mut.isPending ? 'Saving…' : 'Save sign-ups'}</Button>
        {mode !== 'open' && <span className="text-body text-[var(--text-tertiary)]">Needs database migration 103 to be enforced.</span>}
      </div>
    </Setting>
  );
}

function AnnouncementCard({ data }: { data: AdminSettingsResponse }) {
  const saved = useSaved();
  const a = data.settings.announcement;
  const [text, setText] = useState(a?.text || '');
  const [tone, setTone] = useState<'info' | 'warn'>(a?.tone || 'info');
  const [url, setUrl] = useState(a?.link_url || '');
  const [label, setLabel] = useState(a?.link_label || '');
  useEffect(() => { setText(a?.text || ''); setTone(a?.tone || 'info'); setUrl(a?.link_url || ''); setLabel(a?.link_label || ''); }, [a?.id]);
  const changed = text.trim() !== (a?.text || '') || tone !== (a?.tone || 'info') || url.trim() !== (a?.link_url || '') || (url.trim() ? label.trim() !== (a?.link_label || '') : false);
  const postMut = useAdminAction(() => adminApi.saveAnnouncement({ text, tone, link_url: url.trim() || undefined, link_label: label.trim() || undefined }), 'Announcement posted.', 'The announcement could not be posted.');
  const downMut = useAdminAction(() => adminApi.saveAnnouncement(null), 'Announcement taken down.', 'The announcement could not be taken down.');

  return (
    <Setting id="announcement" title="Announcement" stamp={<Stamp data={data} k="announcement" />} sub={<>A banner at the top of every page for everyone signed in. They can close it; a new one shows again.</>}>
      <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={280} rows={2} placeholder="e.g. Scheduled maintenance on Sunday 2 to 3am UTC. Sending pauses for that hour." aria-label="Announcement" className={cn(inputCls, 'h-auto py-2 resize-y')} />
      <div className="mt-2 flex items-center gap-2 flex-wrap">
        <select value={tone} onChange={(e) => setTone(e.target.value as 'info' | 'warn')} aria-label="Tone" className={cn(inputBase, 'w-32 px-2')}>
          <option value="info">Information</option>
          <option value="warn">Warning</option>
        </select>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Link (optional): https://… or /settings" aria-label="Link" className={cn(inputBase, 'flex-1 min-w-[180px]')} />
        {url.trim() && <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} placeholder="Link text" aria-label="Link text" className={cn(inputBase, 'w-36')} />}
      </div>
      <div className="mt-4 flex items-center gap-2">
        <Button disabled={!text.trim() || !changed || postMut.isPending || !data.ready} onClick={() => postMut.mutate(undefined, { onSuccess: saved })}>{a ? 'Update' : 'Post'}</Button>
        {a && <Button variant="ghost" disabled={downMut.isPending} onClick={() => downMut.mutate(undefined, { onSuccess: saved })}>Take down</Button>}
        <span className="text-body text-[var(--text-tertiary)] ml-auto tabular">{text.length}/280</span>
      </div>
    </Setting>
  );
}

const APPS: Array<{ id: AppLinkId; label: string; placeholder: string }> = [
  { id: 'zapier', label: 'Zapier', placeholder: 'https://zapier.com/developer/public-invite/...' },
  { id: 'make', label: 'Make', placeholder: 'https://www.make.com/en/hq/app-invitation/...' },
  { id: 'n8n', label: 'n8n', placeholder: 'https://www.npmjs.com/package/n8n-nodes-sincerely' },
];

/** Where Sincerely's own apps are, so Integrations can send people straight there. */
function AppLinksCard({ data }: { data: AdminSettingsResponse }) {
  const saved = useSaved();
  const current = data.settings.app_links || {};
  const fromSettings = () => Object.fromEntries(APPS.map((a) => [a.id, current[a.id] || ''])) as Record<AppLinkId, string>;
  const [form, setForm] = useState(fromSettings);
  const key = JSON.stringify(current);
  useEffect(() => { setForm(fromSettings()); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = APPS.some((a) => form[a.id].trim() !== (current[a.id] || ''));
  const bad = APPS.find((a) => form[a.id].trim() && !APP_LINK_HOSTS[a.id].test(form[a.id].trim()));
  const links = Object.fromEntries(APPS.filter((a) => form[a.id].trim()).map((a) => [a.id, form[a.id].trim()])) as AppLinks;
  const mut = useAdminAction(() => adminApi.saveAppLinks(links), 'App links saved.', 'The app links could not be saved.');

  return (
    <Setting id="apps" title="Sincerely apps" stamp={<Stamp data={data} k="app_links" />} sub={<>The invite link for each app while it is private, or its page once it is listed. Integrations shows an "Open in ..." button for each one set; blank hides it.</>}>
      <div className="space-y-2">
        {APPS.map((a) => (
          <label key={a.id} className="flex items-center gap-2">
            <span className="w-16 shrink-0 text-body text-[var(--text-secondary)]">{a.label}</span>
            <input value={form[a.id]} onChange={(e) => setForm((f) => ({ ...f, [a.id]: e.target.value }))} placeholder={a.placeholder} aria-label={`${a.label} app link`} className={cn(inputBase, 'flex-1 min-w-0')} />
          </label>
        ))}
      </div>
      {bad && <p className="mt-2 text-caption text-red-600 dark:text-red-400">The {bad.label} link should be an https:// address on {bad.id === 'n8n' ? 'n8n.io or npmjs.com' : `${bad.id}.com`}.</p>}
      <div className="mt-4">
        <Button disabled={!changed || !!bad || mut.isPending || !data.ready} onClick={() => mut.mutate(undefined, { onSuccess: saved })}>Save</Button>
      </div>
    </Setting>
  );
}

const PLAN_ORDER: PlanId[] = ['free', 'trial', 'starter', 'growth', 'scale', 'lifetime'];
const FIELDS = [
  { k: 'maxInboxes', label: 'Inboxes' },
  { k: 'emailsPerMonth', label: 'Emails a month' },
  { k: 'prospectCredits', label: 'Credits a month' },
] as const;
type Field = typeof FIELDS[number]['k'];

function PlansCard({ data }: { data: AdminSettingsResponse }) {
  const confirm = useConfirm();
  const saved = useSaved();
  const fromSettings = () => Object.fromEntries(PLAN_ORDER.map((id) => [id, Object.fromEntries(FIELDS.map((f) => [f.k, data.settings.plans[id]?.[f.k] ?? '']).map(([k, v]) => [k, String(v)]))])) as Record<PlanId, Record<Field, string>>;
  const [form, setForm] = useState(fromSettings);
  const key = JSON.stringify(data.settings.plans);
  useEffect(() => { setForm(fromSettings()); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = JSON.stringify(form) !== JSON.stringify(fromSettings());
  const plans = Object.fromEntries(PLAN_ORDER.map((id) => [id, Object.fromEntries(FIELDS.filter((f) => form[id][f.k].trim() !== '').map((f) => [f.k, Number(form[id][f.k])]))]).filter(([, o]) => Object.keys(o as object).length)) as PlatformSettings['plans'];
  const mut = useAdminAction(() => adminApi.savePlans(plans), 'Plan limits saved.', 'The plan limits could not be saved.');
  const show = (n: number) => (n < 0 ? 'unlimited' : n.toLocaleString());

  return (
    <Setting id="plans" title="Plan limits" stamp={<Stamp data={data} k="plans" />} sub={<>For everyone on the plan. -1 is unlimited (not for credits). An account’s own limits, set on its Account tab, win over these.</>}>
      <TableFrame min={560}>
          <thead>
            <tr className={theadCls}>
              <th>Plan</th>
              {FIELDS.map((f) => <th key={f.k}>{f.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {PLAN_ORDER.map((id) => (
              <tr key={id} className={trCls}>
                <td className="font-medium text-[var(--text-primary)]">{data.defaults.plans[id].name}</td>
                {FIELDS.map((f) => (
                  <td key={f.k} className="py-1.5 px-2">
                    <input
                      type="number" inputMode="numeric" min={f.k === 'prospectCredits' ? 0 : -1}
                      value={form[id][f.k]}
                      onChange={(e) => setForm((p) => ({ ...p, [id]: { ...p[id], [f.k]: e.target.value } }))}
                      placeholder={show(data.defaults.plans[id][f.k] ?? 0)}
                      aria-label={`${data.defaults.plans[id].name} ${f.label.toLowerCase()}`}
                      className={cn(inputBase, 'w-32', form[id][f.k] !== '' && 'border-[var(--indigo)]')}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </TableFrame>
      <div className="mt-4 flex items-center gap-2">
        <Button disabled={!changed || mut.isPending || !data.ready} onClick={() => confirm({ title: 'Change plan limits for everyone?', body: 'Every account on these plans gets the new limits within half a minute.', confirmLabel: 'Save limits' }, () => mut.mutate(undefined, { onSuccess: saved }))}>Save plan limits</Button>
        {changed && <Button variant="ghost" onClick={() => setForm(fromSettings())}>Undo changes</Button>}
      </div>
    </Setting>
  );
}

const ACTIONS: CreditAction[] = ['search', 'reveal', 'verify', 'enrich'];

function PricesCard({ data }: { data: AdminSettingsResponse }) {
  const confirm = useConfirm();
  const saved = useSaved();
  const fromSettings = () => Object.fromEntries(ACTIONS.map((a) => [a, data.settings.credit_prices[a] == null ? '' : String(data.settings.credit_prices[a])])) as Record<CreditAction, string>;
  const [form, setForm] = useState(fromSettings);
  const key = JSON.stringify(data.settings.credit_prices);
  useEffect(() => { setForm(fromSettings()); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = JSON.stringify(form) !== JSON.stringify(fromSettings());
  const prices = Object.fromEntries(ACTIONS.filter((a) => form[a].trim() !== '').map((a) => [a, Number(form[a])])) as PlatformSettings['credit_prices'];
  const mut = useAdminAction(() => adminApi.savePrices(prices), 'Credit prices saved.', 'The prices could not be saved.');

  return (
    <Setting id="prices" title="Credit prices" stamp={<Stamp data={data} k="credit_prices" />} sub={<>What each paid action costs a customer, in credits, to a tenth. Every screen that quotes a price shows the new one.</>}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-12 gap-y-3">
        {ACTIONS.map((a) => (
          <label key={a} className="flex items-center gap-3 text-body">
            <span className="flex-1 text-[var(--text-primary)]">{CREDIT_ACTION_LABELS[a] || a}</span>
            <input
              type="number" step={0.1} min={0} inputMode="decimal" value={form[a]}
              onChange={(e) => setForm((p) => ({ ...p, [a]: e.target.value }))}
              placeholder={String(data.defaults.credit_prices[a])}
              aria-label={`${CREDIT_ACTION_LABELS[a] || a} price`}
              className={cn(inputBase, 'w-24', form[a] !== '' && 'border-[var(--indigo)]')}
            />
          </label>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-2">
        <Button disabled={!changed || mut.isPending || !data.ready} onClick={() => confirm({ title: 'Change credit prices?', body: 'New prices apply to the next search, reveal, check or enrichment on every account.', confirmLabel: 'Save prices' }, () => mut.mutate(undefined, { onSuccess: saved }))}>Save prices</Button>
        {changed && <Button variant="ghost" onClick={() => setForm(fromSettings())}>Undo changes</Button>}
      </div>
    </Setting>
  );
}

const ALERTS: Array<{ k: AdminAlertKind; label: string; sub: string }> = [
  { k: 'icypeas_low', label: 'Icypeas balance is low', sub: 'At most once a day, until it is topped up.' },
  { k: 'payment_failed', label: 'A payment failed', sub: 'When an account goes past due.' },
  { k: 'risky_sending', label: 'An account’s sending goes wrong', sub: 'Bounces or spam reports over the lines on the Sending page.' },
  { k: 'new_paying', label: 'A new paying customer', sub: 'When an account starts paying.' },
];

/* Email the owners when something needs them. Sent from each owner's own connected mailbox to themselves. */
function AlertsCard() {
  const qc = useQueryClient();
  const { data, isError, error } = useQuery({ queryKey: ['admin', 'alerts'], queryFn: adminApi.alerts });
  const mut = useAdminAction((enabled: Partial<Record<AdminAlertKind, boolean>>) => adminApi.saveAlerts(enabled), 'Alerts saved.', 'The alerts could not be saved.');
  const test = useAdminAction((k: AdminAlertKind) => adminApi.testAlert(k), (r) => `Test sent to ${r.to}.`, 'The test could not be sent.');
  const testAll = useAdminAction(async (_: void) => {
    let to = '';
    // One at a time: they all go through the one mailbox.
    for (const a of ALERTS) to = (await adminApi.testAlert(a.k)).to;
    return { to };
  }, (r) => `All ${ALERTS.length} tests sent to ${r.to}.`, 'The tests could not all be sent.');
  const testing = test.isPending || testAll.isPending;
  if (!data) {
    return isError ? (
      <Setting id="alerts" title="Email alerts" sub="Emailed to each admin from their own connected mailbox.">
        <p className="text-body text-[var(--text-tertiary)]">{errMsg(error, 'The email alerts could not be loaded. Reload the page to try again.')}</p>
      </Setting>
    ) : null;
  }
  return (
    <Setting id="alerts" title="Email alerts" sub={<>Checked every half hour, and emailed to each admin from their own connected mailbox, so connect one to get them. A test sends you the real email with made-up figures, whether the alert is on or off.</>}>
      <div className="rounded-lg border border-[var(--border-subtle)] px-4 divide-y divide-[var(--border-subtle)]">
        {ALERTS.map((a) => (
          <div key={a.k} className="flex items-start gap-3 sm:gap-5 py-4">
            <span className="flex-1 min-w-0">
              <span className="block text-strong font-medium text-[var(--text-primary)]">{a.label}</span>
              <span className="mt-0.5 block text-body text-[var(--text-tertiary)]">{a.sub}{data.last_sent[a.k] ? ` Last sent ${formatDateTime(data.last_sent[a.k]!)}.` : ''}</span>
            </span>
            <Button size="sm" variant="secondary" disabled={testing} aria-label={`Send a test: ${a.label}`} onClick={() => test.mutate(a.k)}>
              {test.isPending && test.variables === a.k ? 'Sending…' : 'Send test'}
            </Button>
            <Toggle
              checked={!!data.enabled[a.k]}
              disabled={!data.ready || mut.isPending}
              aria-label={a.label}
              className="mt-0.5"
              onChange={(on) => mut.mutate({ [a.k]: on }, { onSuccess: (r) => qc.setQueryData(['admin', 'alerts'], r) })}
            />
          </div>
        ))}
      </div>
      <Button className="mt-4" variant="secondary" disabled={testing} onClick={() => testAll.mutate()}>
        {testAll.isPending ? 'Sending all of them…' : 'Send me a test of every alert'}
      </Button>
    </Setting>
  );
}

/* ─── Switches: one part of the platform off for everyone ──────────────── */

function SwitchesCard({ data }: { data: AdminSettingsResponse }) {
  const off = PLATFORM_SWITCHES.filter((s) => data.settings.switches?.[s.id]).length;
  return (
    <>
      <Setting id="switches" title="Switches" stamp={<Stamp data={data} k="switches" />} sub={<>Turn a part of Sincerely off for every account at once, for an outage, a cost spike or abuse. {off ? `${off} off right now.` : 'Everything is on.'} To stop all sending, use Sending.</>}>
        <div className="rounded-lg border border-[var(--border-subtle)] px-4">
          {PLATFORM_SWITCHES.map((s) => <SwitchRow key={s.id} def={s} data={data} />)}
        </div>
      </Setting>
    </>
  );
}

function SwitchRow({ def, data }: { def: PlatformSwitchDef; data: AdminSettingsResponse }) {
  const confirm = useConfirm();
  const saved = useSaved();
  const state = data.settings.switches?.[def.id];
  const [asking, setAsking] = useState(false);
  const mut = useAdminAction(
    ({ on, reason }: { on: boolean; reason?: string }) => adminApi.setSwitch(def.id, on, reason),
    (_r, a) => (a.on ? `${def.label} is back on.` : `${def.label} is off for everyone.`),
    'The switch could not be changed.',
  );
  const flip = (on: boolean, reason?: string) => mut.mutate({ on, reason }, { onSuccess: (r) => { saved(r); setAsking(false); } });

  return (
    <div className="flex items-start gap-6 py-4 border-b border-[var(--border-subtle)] last:border-0">
      <div className="min-w-0 flex-1">
        <p className="text-strong font-medium text-[var(--text-primary)]">{def.label}</p>
        {state
          ? <p className="mt-0.5 text-body text-red-600 dark:text-red-400">Off since {formatDateTime(state.at)} by {state.by}: “{state.reason}”</p>
          : <p className="mt-0.5 text-body text-[var(--text-tertiary)]">When off: {def.off}</p>}
      </div>
      <Toggle
        checked={!state}
        disabled={mut.isPending || !data.ready}
        aria-label={def.label}
        className="mt-0.5"
        onChange={(on) => (on
          ? confirm({ title: `Turn ${def.label} back on?`, body: 'It works again for every account within half a minute.', confirmLabel: 'Turn on' }, () => flip(true))
          : setAsking(true))}
      />
      <ReasonDialog open={asking} onClose={() => setAsking(false)} title={`Turn off ${def.label} for everyone?`} body={def.off} confirmLabel="Turn off" busy={mut.isPending} onConfirm={(reason) => flip(false, reason)} />
    </div>
  );
}

/* ─── Fixed costs: the bills that come whether or not anyone uses it ───── */

interface CostDraft { name: string; usd: string }

function FixedCostsCard({ data }: { data: AdminSettingsResponse }) {
  const saved = useSaved();
  const fromData = (): CostDraft[] => (data.settings.fixed_costs || []).map((c) => ({ name: c.name, usd: String(c.usd_month) }));
  const [rows, setRows] = useState<CostDraft[]>(fromData);
  useEffect(() => { setRows(fromData()); }, [data.settings.fixed_costs]); // eslint-disable-line react-hooks/exhaustive-deps
  const clean = rows.filter((r) => r.name.trim() || r.usd.trim()).map((r) => ({ name: r.name.trim(), usd_month: Number(r.usd) }));
  const total = clean.reduce((a, c) => a + (Number.isFinite(c.usd_month) ? c.usd_month : 0), 0);
  const changed = JSON.stringify(clean) !== JSON.stringify(data.settings.fixed_costs || []);
  const mut = useAdminAction(() => adminApi.saveFixedCosts(clean), 'Fixed costs saved.', 'Fixed costs could not be saved.');
  const set = (i: number, patch: Partial<CostDraft>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <>
      <Setting id="fixed-costs" title="Fixed costs" stamp={<Stamp data={data} k="fixed_costs" />} sub={<>Hosting, the database, email relay, tools: what you pay each month whatever the usage. Costs takes them off the profit, so it is the real one.</>}>
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <input value={r.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="Render, Supabase, Google Workspace…" aria-label="Cost name" className={cn(inputBase, 'flex-1')} maxLength={60} />
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-body text-[var(--text-tertiary)]">$</span>
                <input value={r.usd} onChange={(e) => set(i, { usd: e.target.value.replace(/[^0-9.]/g, '') })} inputMode="decimal" placeholder="0" aria-label="A month in US dollars" className={cn(inputBase, 'w-28 pl-6 text-right tabular')} />
              </div>
              <span className="text-body text-[var(--text-tertiary)] w-12">/month</span>
              <button onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} aria-label="Remove this cost" className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 mt-3 flex-wrap">
          <Button variant="ghost" onClick={() => setRows((rs) => [...rs, { name: '', usd: '' }])} disabled={rows.length >= 50}>
            <Plus className="h-3.5 w-3.5" /> Add a cost
          </Button>
          <span className="flex-1" />
          <span className="text-body text-[var(--text-secondary)] tabular">${total.toLocaleString(undefined, { maximumFractionDigits: 2 })} a month</span>
          <Button disabled={!changed || mut.isPending} onClick={() => mut.mutate(undefined, { onSuccess: saved })}>Save</Button>
        </div>
      </Setting>
    </>
  );
}
