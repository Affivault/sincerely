import { useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { integrationsApi } from '../../api/integrations.api';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import {
  INTEGRATION_CATALOG,
  type IntegrationProviderMeta,
  type UserIntegration,
  type AppLinkId,
  type IntegrationResourcesResult, formatDateTime } from '@lemlist/shared';
import {
  Blocks,
  Slack,
  MessagesSquare,
  Send,
  Zap,
  Workflow,
  Orbit,
  Kanban,
  UsersRound,
  Network,
  NotebookText,
  Table2,
  X,
  CheckCircle2,
  XCircle,
  ExternalLink,
  Loader2,
  Unplug,
  FlaskConical,
  Clock,
  Sparkles,
  RefreshCw,
  Key,
  CalendarCheck,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { platformQuery } from '../../lib/platform';
import { cn } from '../../lib/utils';
import { useOverlayStack } from '../../hooks/useOverlayStack';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { PageHeader } from '../../components/shared/PageHeader';
import { BackupDestinations } from '../../components/integrations/BackupDestinations';
import { BrandLogo } from '../../components/shared/BrandLogo';
import { BRAND_LOGOS, type BrandId } from '../../components/shared/brandLogos';
import toast from 'react-hot-toast';

/* ─── Brand tiles ─────────────────────────────────────────────────
   Lucide carries a real Slack mark; the rest get a brand-colored tile
   with an evocative glyph (Zap for Zapier, Orbit for HubSpot, …). */
const BRAND: Record<string, { color: string; icon: React.ElementType }> = {
  slack:     { color: '#4A154B', icon: Slack },
  discord:   { color: '#5865F2', icon: MessagesSquare },
  telegram:  { color: '#229ED9', icon: Send },
  teams:     { color: '#6264A7', icon: UsersRound },
  zapier:    { color: '#FF4F00', icon: Zap },
  make:      { color: '#6D00CC', icon: Workflow },
  n8n:       { color: '#EA4B71', icon: Network },
  hubspot:   { color: '#FF7A59', icon: Orbit },
  pipedrive: { color: '#08A742', icon: Kanban },
  notion:    { color: '#191919', icon: NotebookText },
  airtable:  { color: '#F82B60', icon: Table2 },
  calendly:  { color: '#006BFF', icon: CalendarCheck },
  calcom:    { color: '#111827', icon: CalendarCheck },
};

const KIND_LABELS: Record<string, string> = {
  notification: 'Notifications',
  automation: 'Automation',
  crm: 'CRM sync',
  scheduling: 'Scheduling',
  database: 'Log to a database',
};

const EVENT_LABELS: Record<string, string> = {
  'email.sent': 'Email sent',
  'email.opened': 'Email opened',
  'email.clicked': 'Link clicked',
  'email.replied': 'Reply received',
  'email.bounced': 'Email bounced',
  'campaign.launched': 'Campaign launched',
  'campaign.paused': 'Campaign paused',
  'campaign.completed': 'Campaign completed',
  'lead.unsubscribed': 'Lead unsubscribed',
  'sara.intent_classified': 'Relay classified a reply',
  'contact.created': 'Contact created',
  'email.complained': 'Marked as spam',
  'system.attention': 'Something needs attention',
  'system.resolved': 'A problem cleared',
  'autopilot.action': 'Autopilot rested or slowed a mailbox',
  'autopilot.weekly': 'Autopilot weekly summary',
};

/* Curated event selections — one click instead of ticking boxes. */
const EVENT_PRESETS: { label: string; events: string[] }[] = [
  { label: '🏆 Just the wins', events: ['email.replied', 'sara.intent_classified', 'campaign.completed'] },
  { label: '📣 Campaign pulse', events: ['campaign.launched', 'campaign.paused', 'campaign.completed', 'email.bounced'] },
  { label: '🚨 Problems only', events: ['system.attention', 'system.resolved', 'email.complained', 'autopilot.action'] },
  { label: '🔍 Everything', events: Object.keys(EVENT_LABELS) },
];

function BrandTile({ providerId, size = 'md' }: { providerId: string; size?: 'md' | 'lg' }) {
  // The brand's own mark (components/shared/brandLogos), never a stand-in icon.
  if (providerId in BRAND_LOGOS) return <BrandLogo id={providerId as BrandId} size={size} />;
  const brand = BRAND[providerId] || { color: 'var(--indigo)', icon: Blocks };
  const Icon = brand.icon;
  return (
    <span className={cn('flex items-center justify-center rounded-xl shrink-0', size === 'lg' ? 'h-11 w-11' : 'h-9 w-9')} style={{ backgroundColor: brand.color }}>
      <Icon className={cn('text-white', size === 'lg' ? 'h-5 w-5' : 'h-4 w-4')} strokeWidth={2} />
    </span>
  );
}

/* The two most people set up first: replies in Slack, deals into a CRM.
   They keep the solid button and a badge; everything else is an outline, so
   the page no longer shows a dozen equal blue buttons. */
const RECOMMENDED = new Set(['slack', 'hubspot']);
const OUTLINE_BTN = 'bg-[var(--bg-surface)] border border-[var(--border-control)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]';
const SOLID_BTN = 'bg-[var(--indigo)] text-[var(--on-indigo)] hover:opacity-90 shadow-[var(--glow-indigo)]';

/** "Connected to #wins · Acme" line for OAuth-connected providers. */
function connectionMeta(row: UserIntegration): string | null {
  if (row.provider === 'calendly' || row.provider === 'calcom') {
    const who = row.config.account_name && !row.config.account_name.includes('…') ? ` as ${row.config.account_name}` : '';
    if (row.config.mode === 'instant') return `Connected${who}. Bookings arrive the moment they are made, and stop that person's sequence.`;
    if (row.config.mode === 'checking') return `Connected${who}. Checked for new bookings every 5 minutes (your plan sends no instant notifications).`;
  }
  const parts = [row.config.channel, row.config.workspace].filter((v) => v && !v.includes('…'));
  return parts.length ? `Connected to ${parts.join(' · ')}` : null;
}

/* Until a Zapier or Make app link is published (Admin > Settings > Sincerely apps), those cards describe the webhook they fall back to. */
const WEBHOOK_DESCRIPTION: Record<string, string> = {
  zapier: 'Send Sincerely events to a Zapier webhook and on into 6,000+ apps.',
  make: 'Send Sincerely events to a Make webhook and automate anything downstream.',
};

export function IntegrationsPage() {
  const queryClient = useQueryClient();
  const { data: platform } = useQuery(platformQuery);
  const navigateTo = useNavigate();
  const [openProviderId, setOpenProviderId] = useState<string | null>(null);

  const { data: integrations, isLoading } = useQuery({
    queryKey: ['integrations'],
    queryFn: integrationsApi.list,
  });

  const { data: oauthAvailable } = useQuery({
    queryKey: ['integrations-oauth-availability'],
    queryFn: integrationsApi.oauthAvailability,
    staleTime: 5 * 60 * 1000,
  });

  /* Returning from a provider consent screen: surface the outcome, refresh,
     and for setup-pending providers (Notion needs a database) open the modal. */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const provider = params.get('oauth');
    if (!provider) return;
    const status = params.get('status');
    const message = params.get('message');
    if (status === 'ok') {
      toast.success(`${provider.charAt(0).toUpperCase()}${provider.slice(1)} connected!`);
      if (provider === 'hubspot' || provider === 'pipedrive') {
        integrationsApi.list().then((rows) => {
          const row = rows.find((r) => r.provider === provider);
          if (row) navigateTo(`/integrations/${row.id}/sync`);
        }).catch(() => undefined);
      }
    } else if (status === 'setup') {
      toast(message || 'One more step to finish connecting', { icon: '👉' });
      setOpenProviderId(provider);
    } else if (status === 'cancelled') {
      toast(message ? `Connection cancelled: ${message}` : 'Connection cancelled', { icon: '✋' });
    } else {
      toast.error(message || 'Connection failed');
    }
    queryClient.invalidateQueries({ queryKey: ['integrations'] });
    const url = new URL(window.location.href);
    ['oauth', 'status', 'message'].forEach((k) => url.searchParams.delete(k));
    window.history.replaceState(window.history.state, '', url.toString());
  }, [queryClient, navigateTo]);

  const byProvider = new Map<string, UserIntegration>();
  for (const row of integrations || []) byProvider.set(row.provider, row);
  const connectedCount = (integrations || []).length;

  const toggleActiveMutation = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) =>
      integrationsApi.update(id, { is_active }),
    onSuccess: (row) => {
      queryClient.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(row.is_active ? 'Integration resumed' : 'Integration paused');
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to update integration'),
  });

  const oauthStartMutation = useMutation({
    mutationFn: (provider: string) => integrationsApi.oauthUrl(provider),
    onSuccess: (url) => { window.location.href = url; },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not start the connection'),
  });

  const openMeta = openProviderId ? INTEGRATION_CATALOG.find((p) => p.id === openProviderId) : null;

  const sections: { kind: string; providers: IntegrationProviderMeta[] }[] = [
    { kind: 'notification', providers: INTEGRATION_CATALOG.filter((p) => p.kind === 'notification') },
    { kind: 'automation', providers: INTEGRATION_CATALOG.filter((p) => p.kind === 'automation') },
    { kind: 'crm', providers: INTEGRATION_CATALOG.filter((p) => p.kind === 'crm') },
    { kind: 'scheduling', providers: INTEGRATION_CATALOG.filter((p) => p.kind === 'scheduling') },
    { kind: 'database', providers: INTEGRATION_CATALOG.filter((p) => p.kind === 'database') },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Blocks}
        title="Integrations"
        description="Connect Sincerely to the tools your team already lives in"
        meta={
          <>
            <span>{INTEGRATION_CATALOG.length} available</span>
            <span className="text-[var(--text-tertiary)]">·</span>
            <span>{connectedCount} connected</span>
          </>
        }
      />

      {sections.map(({ kind, providers }) => (
        <section key={kind} className="space-y-2.5">
          <h2 className="flex items-center gap-2 text-strong font-semibold text-[var(--text-primary)]">
            {KIND_LABELS[kind]}
            <span className="inline-flex h-5 items-center rounded-full bg-[var(--bg-elevated)] px-1.5 text-micro font-semibold tabular-nums text-[var(--text-tertiary)]">{providers.length}</span>
            {providers.some((p) => byProvider.get(p.id)?.is_active) && (
              <span className="inline-flex h-5 items-center gap-1 rounded-full bg-emerald-500/10 px-1.5 text-micro font-semibold text-emerald-700 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {providers.filter((p) => byProvider.get(p.id)?.is_active).length} on
              </span>
            )}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {providers.map((meta) => {
              const connected = byProvider.get(meta.id);
              const oneClick = !!(meta.oauth && oauthAvailable?.[meta.id]);
              const cMeta = connected ? connectionMeta(connected) : null;
              const recommended = !connected && RECOMMENDED.has(meta.id);
              const hasApp = meta.id === 'n8n' || ((meta.id === 'zapier' || meta.id === 'make') && !!platform?.app_links?.[meta.id as AppLinkId]);
              const description = (meta.id === 'zapier' || meta.id === 'make') && !hasApp ? WEBHOOK_DESCRIPTION[meta.id] : meta.description;
              return (
                <div
                  key={meta.id}
                  className={cn(
                    'rounded-xl bg-[var(--bg-surface)] border p-4 flex flex-col gap-3 transition-colors',
                    connected?.is_active
                      ? 'border-emerald-500/30 bg-gradient-to-b from-emerald-500/[0.05] to-transparent'
                      : recommended
                        ? 'border-[rgba(90,107,212,0.35)] bg-gradient-to-b from-[var(--indigo-subtle)] to-[var(--bg-surface)] hover:border-[rgba(90,107,212,0.6)]'
                        : 'border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:shadow-sm',
                  )}
                >
                  <div className="flex items-start gap-3">
                    <BrandTile providerId={meta.id} size="lg" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h3 className="text-strong font-semibold text-[var(--text-primary)]">{meta.name}</h3>
                        {recommended && (
                          <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[var(--indigo)] px-2 py-0.5 text-micro font-semibold text-[var(--on-indigo)]">
                            Recommended
                          </span>
                        )}
                        {oneClick && !connected && (
                          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[rgba(47,63,156,0.1)] px-2 py-0.5 text-micro font-medium text-[var(--indigo-text)]">
                            <Sparkles className="h-2.5 w-2.5" />
                            1-click
                          </span>
                        )}
                        {connected && (
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-micro font-medium',
                              connected.is_active
                                ? 'bg-[rgba(34,197,94,0.1)] text-[var(--success)]'
                                : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]'
                            )}
                          >
                            <span
                              className={cn(
                                'h-1.5 w-1.5 rounded-full',
                                connected.is_active ? 'bg-[var(--success)]' : 'bg-[var(--text-tertiary)]'
                              )}
                            />
                            {connected.is_active ? 'Connected' : 'Paused'}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-body leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                        {cMeta || description}
                      </p>
                    </div>
                  </div>

                  {connected?.last_error && (
                    <p className="text-caption text-[var(--error)] bg-[rgba(220,38,38,0.06)] rounded-md px-2.5 py-1.5 line-clamp-2">
                      {connected.last_error.startsWith('Choose')
                        ? connected.last_error
                        : meta.kind === 'scheduling'
                          ? `Bookings are not coming through: ${connected.last_error}`
                          : `Last delivery failed: ${connected.last_error}`}
                    </p>
                  )}

                  <div className="mt-auto flex flex-wrap items-center gap-2">
                    {!connected && oneClick ? (
                      <>
                        <button
                          onClick={() => oauthStartMutation.mutate(meta.id)}
                          disabled={oauthStartMutation.isPending}
                          className={cn('inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-body font-semibold transition-all disabled:opacity-50', recommended ? SOLID_BTN : OUTLINE_BTN)}
                        >
                          {oauthStartMutation.isPending && oauthStartMutation.variables === meta.id
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            : <Sparkles className="h-3.5 w-3.5" />}
                          Connect {meta.name}
                        </button>
                        <button
                          onClick={() => setOpenProviderId(meta.id)}
                          className="text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2 py-1.5"
                        >
                          Manual setup
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => setOpenProviderId(meta.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-body font-semibold transition-all',
                          connected
                            ? 'bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--border-default)]'
                            : recommended ? SOLID_BTN : OUTLINE_BTN
                        )}
                      >
                        {connected ? 'Manage' : hasApp ? 'Use the Sincerely app' : 'Connect'}
                      </button>
                    )}
                    {connected && (meta.id === 'hubspot' || meta.id === 'pipedrive') && (
                      <Link
                        to={`/integrations/${connected.id}/sync`}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded-lg text-body font-semibold bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--border-default)]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Two-way sync
                      </Link>
                    )}
                    {connected && (
                      <button
                        onClick={() =>
                          toggleActiveMutation.mutate({ id: connected.id, is_active: !connected.is_active })
                        }
                        className="text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2 py-1.5"
                      >
                        {connected.is_active ? 'Pause' : 'Resume'}
                      </button>
                    )}
                    {connected?.last_success_at && !connected.last_error && (
                      <span className="ml-auto inline-flex items-center gap-1 text-caption text-[var(--text-tertiary)]">
                        <CheckCircle2 className="h-3 w-3 text-[var(--success)]" />
                        {formatDateTime(connected.last_success_at)}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {/* Backups are connections too; they are managed in Settings > Backup. */}
      <BackupDestinations />

      {isLoading && (
        <p className="text-body text-[var(--text-tertiary)]">Loading your connections…</p>
      )}

      {openMeta && (
        <ProviderModal
          meta={openMeta}
          existing={byProvider.get(openMeta.id) || null}
          oauthEnabled={!!(openMeta.oauth && oauthAvailable?.[openMeta.id])}
          onOAuthStart={() => oauthStartMutation.mutate(openMeta.id)}
          onClose={() => setOpenProviderId(null)}
        />
      )}
    </div>
  );
}

/* ─── Connect / manage modal ─────────────────────────────────────── */

function ProviderModal({
  meta,
  existing,
  oauthEnabled,
  onOAuthStart,
  onClose,
}: {
  meta: IntegrationProviderMeta;
  existing: UserIntegration | null;
  oauthEnabled: boolean;
  onOAuthStart: () => void;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  // Sincerely's own app on Zapier, Make or n8n, once the owners have published its link.
  const { data: platform } = useQuery(platformQuery);
  const appLink = (['zapier', 'make', 'n8n'] as string[]).includes(meta.id) ? platform?.app_links?.[meta.id as AppLinkId] : undefined;
  // n8n's node installs by its package name, published or not; Zapier and Make need their invite link.
  const appPath = !!appLink || meta.id === 'n8n';
  // HubSpot and Pipedrive keep their settings on the sync page; this window is only the key.
  const isCrmSync = meta.id === 'hubspot' || meta.id === 'pipedrive';
  // With an app to use, the one-webhook setup is the fallback, folded away (unless that is what is connected).
  const [showWebhook, setShowWebhook] = useState(!appPath || !!existing);
  const [config, setConfig] = useState<Record<string, string>>(() => {
    // Toggles start from the stored value (default on).
    const initial: Record<string, string> = {};
    for (const f of meta.fields) {
      if (f.toggle) initial[f.key] = existing?.config[f.key] === 'no' ? 'no' : 'yes';
    }
    return initial;
  });
  const [events, setEvents] = useState<string[]>(existing?.events?.length ? existing.events : meta.defaultEvents);
  const [resources, setResources] = useState<IntegrationResourcesResult | null>(null);

  const hasPickers = meta.fields.some((f) => f.picker);
  const isOAuthConnected = existing?.config.auth_kind === 'oauth';
  const navigate = useNavigate();

  const connectMutation = useMutation({
    mutationFn: () => integrationsApi.connect(meta.id, { config, events }),
    onSuccess: ({ test, integration }) => {
      queryClient.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(test.detail || `${meta.name} connected`);
      onClose();
      // A new CRM connection goes straight to its setup: what to sync first.
      if (!existing && (meta.id === 'hubspot' || meta.id === 'pipedrive')) navigate(`/integrations/${integration.id}/sync`);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || `Could not connect ${meta.name}`),
  });

  const testMutation = useMutation({
    mutationFn: () => integrationsApi.test(existing!.id),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['integrations'] });
      queryClient.invalidateQueries({ queryKey: ['integration-activity', existing?.id] });
      result.success ? toast.success(result.detail) : toast.error(result.detail);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Test failed'),
  });

  const disconnectMutation = useMutation({
    mutationFn: () => integrationsApi.disconnect(existing!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(`${meta.name} disconnected`);
      onClose();
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to disconnect'),
  });

  const resourcesMutation = useMutation({
    mutationFn: () => integrationsApi.resources(meta.id, config),
    onSuccess: (result) => setResources((prev) => ({ ...prev, ...result })),
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not load the list'),
  });

  /* Setup-pending OAuth connections (Notion) load their picker on open. */
  useEffect(() => {
    if (existing && hasPickers && (isOAuthConnected || existing.config.token)) {
      resourcesMutation.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { data: activity } = useQuery({
    queryKey: ['integration-activity', existing?.id],
    queryFn: () => integrationsApi.activity(existing!.id, 20),
    enabled: !!existing,
  });

  // A fresh connection must fill every required field; a reconnect may leave
  // secrets blank to keep the stored ones (the server merges).
  const canSubmit = existing
    ? true
    : meta.fields.every((f) => f.optional || f.toggle || (config[f.key] || '').trim().length > 0);

  const panelRef = useRef<HTMLDivElement>(null);
  const topmost = useOverlayStack(true, onClose);
  useFocusTrap(panelRef, true, { topmost });

  function toggleEvent(event: string) {
    setEvents((prev) => (prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event]));
  }

  function pickerOptions(field: { picker?: string }): { id: string; name: string }[] | null {
    if (!resources) return null;
    if (field.picker === 'notion_database') return resources.notion_databases || null;
    if (field.picker === 'airtable_base') return resources.airtable_bases || null;
    if (field.picker === 'airtable_table') return resources.airtable_tables || null;
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 overflow-y-auto" onClick={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="integration-dialog-title"
        tabIndex={-1}
        className="w-full max-w-xl my-8 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] shadow-2xl focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-3 p-5 border-b border-[var(--border-subtle)]">
          <BrandTile providerId={meta.id} size="lg" />
          <div className="flex-1 min-w-0">
            <h2 id="integration-dialog-title" className="text-heading font-semibold text-[var(--text-primary)]">
              {existing ? `Manage ${meta.name}` : `Connect ${meta.name}`}
            </h2>
            <p className="text-body text-[var(--text-secondary)]">
              {existing && connectionMeta(existing) ? connectionMeta(existing) : KIND_LABELS[meta.kind]}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] p-1">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* One-click connect (not yet connected via OAuth) */}
          {oauthEnabled && !isOAuthConnected && (
            <div className="rounded-lg border border-[var(--indigo)] bg-[rgba(47,63,156,0.05)] p-3.5 space-y-2">
              <p className="text-body text-[var(--text-primary)] font-medium">
                Skip the copy-paste — connect in one click
              </p>
              <button
                onClick={onOAuthStart}
                className="inline-flex items-center gap-1.5 px-3.5 h-8 rounded-lg bg-[var(--indigo)] text-[var(--on-indigo)] text-body font-semibold hover:opacity-90 transition-all shadow-[var(--glow-indigo)]"
              >
                Connect with {meta.name}
              </button>
              <p className="text-caption text-[var(--text-tertiary)]">
                You'll approve access on {meta.name}'s own page and come straight back. Or set up manually below.
              </p>
            </div>
          )}

          {/* The real app: triggers and actions, rather than one webhook for everything. */}
          {appPath && (
            <div className="rounded-lg border border-[var(--indigo)] bg-[rgba(47,63,156,0.05)] p-3.5 space-y-2">
              <p className="text-body text-[var(--text-primary)] font-medium">Use the Sincerely app in {meta.name}</p>
              <p className="text-caption text-[var(--text-secondary)]">
                Instant triggers for interested replies, new replies, contacts and unsubscribes, and actions that add contacts, put people into campaigns and unsubscribe them. It connects with an API key.
              </p>
              {meta.id === 'n8n' && (
                <ol className="list-decimal pl-5 space-y-0.5 text-caption text-[var(--text-secondary)]">
                  <li>In n8n open <span className="font-medium">Settings, then Community nodes</span>, and click <span className="font-medium">Install</span>.</li>
                  <li>Enter <code className="rounded bg-[var(--bg-elevated)] px-1 font-mono">n8n-nodes-sincerely</code>, tick the box and install.</li>
                  <li>Search the nodes for <span className="font-medium">Sincerely</span> (an action, or its trigger) and connect it with an API key.</li>
                </ol>
              )}
              {meta.id === 'n8n' && (
                <p className="text-caption text-[var(--text-tertiary)]">On n8n Cloud the node appears once n8n has approved it; self-hosted n8n can install it today.</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {appLink && (
                  <a href={appLink} target="_blank" rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 h-8 rounded-lg bg-[var(--indigo)] text-[var(--on-indigo)] text-body font-semibold hover:opacity-90 transition-all shadow-[var(--glow-indigo)]">
                    Open in {meta.name} <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                <Link to="/developer?tab=api-keys" onClick={onClose}
                  className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-body font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]">
                  <Key className="h-3.5 w-3.5" /> Create an API key
                </Link>
              </div>
              {!showWebhook && (
                <button type="button" onClick={() => setShowWebhook(true)} className="text-caption font-medium text-[var(--indigo-text)] hover:underline">
                  Or send every event to one {meta.name} webhook instead
                </button>
              )}
            </div>
          )}

          {isCrmSync && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 text-body text-[var(--text-secondary)]">
              {existing ? (
                <>
                  What goes on the {meta.name} timeline, deals, owners and the field mapping are all on the{' '}
                  <Link to={`/integrations/${existing.id}/sync`} onClick={onClose} className="font-medium text-[var(--indigo-text)] hover:underline">two-way sync page</Link>.
                  Here you only change the {isOAuthConnected ? 'connection' : 'key'}.
                </>
              ) : (
                <>After connecting you choose what to sync on the {meta.name} sync page: who to copy across, deals, owners and fields.</>
              )}
            </div>
          )}

          {/* Setup guide (hidden for OAuth-connected rows — no credentials to fetch) */}
          {showWebhook && !isOAuthConnected && (
            <div className="rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-3.5">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-body font-semibold text-[var(--text-primary)]">How to get your credentials</h3>
                <a
                  href={meta.docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-caption font-medium text-[var(--indigo-text)] hover:underline"
                >
                  {meta.name} docs <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <ol className="space-y-1.5">
                {meta.setupSteps.map((step, i) => (
                  <li key={i} className="flex gap-2 text-body leading-relaxed text-[var(--text-secondary)]">
                    <span className="flex min-w-[18px] h-[18px] w-[18px] items-center justify-center rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-micro font-semibold text-[var(--text-tertiary)] mt-0.5">
                      {i + 1}
                    </span>
                    {step}
                  </li>
                ))}
              </ol>
            </div>
          )}

          {/* Credential + option fields */}
          {showWebhook && (
          <div className="space-y-3">
            {meta.fields.map((field) => {
              // HubSpot / Pipedrive: the deal switch lives on the sync page.
              if (isCrmSync && field.toggle) return null;
              // OAuth-connected: hide secret credential inputs (managed by OAuth),
              // keep pickers and toggles editable.
              if (isOAuthConnected && field.secret && !field.toggle && !field.picker) return null;

              if (field.toggle) {
                const on = config[field.key] !== 'no';
                return (
                  <label key={field.key} className="flex items-center gap-2.5 cursor-pointer select-none">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={field.label}
                      onClick={() => setConfig((prev) => ({ ...prev, [field.key]: on ? 'no' : 'yes' }))}
                      className={cn(
                        'relative h-5 w-9 rounded-full transition-colors',
                        on ? 'bg-[var(--indigo)]' : 'bg-[var(--border-default)]'
                      )}
                    >
                      <span
                        className={cn(
                          'absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all',
                          on ? 'left-[18px]' : 'left-0.5'
                        )}
                      />
                    </button>
                    <span className="text-body text-[var(--text-primary)]">{field.label}</span>
                  </label>
                );
              }

              const options = field.picker ? pickerOptions(field) : null;
              return (
                <div key={field.key}>
                  <label htmlFor={`integration-${field.key}`} className="text-body text-[var(--text-tertiary)] mb-1 block">{field.label}</label>
                  {options && options.length > 0 ? (
                    <select
                      id={`integration-${field.key}`}
                      value={config[field.key] || existing?.config[field.key] || ''}
                      onChange={(e) => setConfig((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      className="w-full rounded-md bg-[var(--bg-surface)] border border-[var(--border-default)] px-3 py-2 text-strong text-[var(--text-primary)] focus:outline-none focus:border-[var(--text-primary)]"
                    >
                      <option value="">— pick one —</option>
                      {options.map((o) => (
                        <option key={o.id} value={o.id}>{o.name}</option>
                      ))}
                    </select>
                  ) : (
                    <div className="flex gap-2">
                      <input
                        id={`integration-${field.key}`}
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        value={config[field.key] || ''}
                        onChange={(e) => setConfig((prev) => ({ ...prev, [field.key]: e.target.value }))}
                        placeholder={
                          existing && field.secret && existing.config[field.key]
                            ? `${existing.config[field.key]} (leave blank to keep)`
                            : field.placeholder
                        }
                        className="flex-1 rounded-md bg-[var(--bg-surface)] border border-[var(--border-default)] px-3 py-2 text-strong font-mono text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] placeholder:font-sans focus:outline-none focus:border-[var(--text-primary)]"
                      />
                      {field.picker && (
                        <button
                          onClick={() => resourcesMutation.mutate()}
                          disabled={resourcesMutation.isPending}
                          title="Load choices from your account"
                          className="inline-flex items-center gap-1.5 px-3 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-body font-medium text-[var(--text-primary)] hover:border-[var(--border-default)] transition-all disabled:opacity-50 shrink-0"
                        >
                          {resourcesMutation.isPending
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            : <RefreshCw className="h-3.5 w-3.5" />}
                          Load
                        </button>
                      )}
                    </div>
                  )}
                  {field.help && <p className="mt-1 text-caption text-[var(--text-tertiary)]">{field.help}</p>}
                </div>
              );
            })}
            {hasPickers && resources && (
              <button
                onClick={() => resourcesMutation.mutate()}
                disabled={resourcesMutation.isPending}
                className="inline-flex items-center gap-1 text-caption text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className={cn('h-3 w-3', resourcesMutation.isPending && 'animate-spin')} />
                Refresh lists
              </button>
            )}
          </div>
          )}

          {/* Event picker with presets (Calendly / Cal.com are listen-only: no events to pick) */}
          {showWebhook && !isCrmSync && meta.supportedEvents.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <span id="integration-events-label" className="text-body text-[var(--text-tertiary)]">
                {meta.kind === 'crm' || meta.kind === 'database' ? 'Log when' : 'Send on these events'}
              </span>
              {meta.kind !== 'crm' && (
                <div className="flex gap-1.5">
                  {EVENT_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      onClick={() => setEvents(preset.events.filter((e) => meta.supportedEvents.includes(e)))}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-micro font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-default)] transition-all"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="integration-events-label">
              {meta.supportedEvents.map((event) => (
                <button
                  key={event}
                  aria-pressed={events.includes(event)}
                  onClick={() => toggleEvent(event)}
                  className={cn(
                    'rounded border px-2.5 py-1 text-body transition-all',
                    events.includes(event)
                      ? 'bg-[rgba(47,63,156,0.1)] border-[var(--indigo)] text-[var(--indigo-text)]'
                      : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {EVENT_LABELS[event] || event}
                </button>
              ))}
            </div>
          </div>
          )}

          {/* Recent activity (connected only) */}
          {existing && (
            <div>
              <h3 className="text-body text-[var(--text-tertiary)] mb-2">Recent activity</h3>
              {activity && activity.length > 0 ? (
                <ul className="space-y-1 max-h-44 overflow-y-auto rounded-lg border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                  {activity.map((a) => (
                    <li key={a.id} className="flex items-start gap-2 px-3 py-2 text-body">
                      {a.success ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)] mt-0.5 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 text-[var(--error)] mt-0.5 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-[var(--text-primary)] truncate">{a.summary}</p>
                        {!a.success && a.detail && (
                          <p className="text-caption text-[var(--text-tertiary)] truncate">{a.detail}</p>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 text-micro text-[var(--text-tertiary)] shrink-0">
                        <Clock className="h-3 w-3" />
                        {formatDateTime(a.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-body text-[var(--text-tertiary)]">
                  Nothing yet — activity appears here as events are delivered.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex items-center gap-2 p-5 pt-0">
          {showWebhook && <button
            onClick={() => connectMutation.mutate()}
            disabled={!canSubmit || (meta.supportedEvents.length > 0 && events.length === 0) || connectMutation.isPending}
            className="inline-flex items-center gap-1.5 px-3.5 h-8 rounded-lg bg-[var(--indigo)] text-[var(--on-indigo)] text-body font-semibold hover:opacity-90 transition-all disabled:opacity-50 shadow-[var(--glow-indigo)]"
          >
            {connectMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {existing ? 'Save & test' : 'Connect & test'}
          </button>}
          {existing && (
            <>
              <button
                onClick={() => testMutation.mutate()}
                disabled={testMutation.isPending}
                className="inline-flex items-center gap-1.5 px-3.5 h-8 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-body font-medium hover:border-[var(--border-default)] transition-all disabled:opacity-50"
              >
                {testMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FlaskConical className="h-3.5 w-3.5" />
                )}
                Send test
              </button>
              <button
                onClick={() => {
                  confirm(
                    {
                      title: `Disconnect ${meta.name}?`,
                      body: 'Its stored credentials are deleted. Anything Sincerely pushes there stops until you reconnect.',
                      tone: 'danger',
                      confirmLabel: 'Disconnect',
                    },
                    () => disconnectMutation.mutate(),
                  );
                }}
                disabled={disconnectMutation.isPending}
                className="ml-auto inline-flex items-center gap-1.5 px-3 h-8 rounded-lg text-body font-medium text-[var(--error)] hover:bg-[rgba(220,38,38,0.06)] transition-all disabled:opacity-50"
              >
                <Unplug className="h-3.5 w-3.5" />
                Disconnect
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
