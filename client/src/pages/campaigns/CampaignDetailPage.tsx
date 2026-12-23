import { StepOutcomesPanel } from '../../components/campaigns/StepOutcomesPanel';
import { ForecastPanel } from '../../components/campaigns/ForecastPanel';
import { LatestReplies } from '../../components/campaigns/LatestReplies';
import { usePeek } from '../../components/peek/usePeek';
import { useState, useMemo, useId } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { StepWordingEditor } from '../../components/campaigns/StepWordingEditor';
import { StepReach } from '../../components/campaigns/StepReach';
import { CampaignChangesCard } from '../../components/campaigns/CampaignChangesCard';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { campaignsApi } from '../../api/campaigns.api';
import { InlineEdit } from '../../components/ui/InlineEdit';
import { analyticsApi, type AbTestStep } from '../../api/analytics.api';
import { stepHasVariantB, abStatusLine, type AbStatus, formatDate, formatDateTime, isLinkedinStep, plural } from '@lemlist/shared';
import { LinkedinAgentNotice } from '../../components/linkedin/LinkedinAgentNotice';
import { Spinner } from '../../components/ui/Spinner';
import { PageSkeleton } from '../../components/ui/Skeleton';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { MoreMenu } from '../../components/ui/MoreMenu';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { usePendingRemoval } from '../../components/ui/UndoBar';
import { PersonalizationPanel, TimezoneCoverageNote } from '../../components/campaigns/PersonalizationPanel';
import { CampaignHealthStrip } from '../../components/campaigns/CampaignHealthStrip';
import { BuilderTabs } from '../../components/campaigns/BuilderTabs';
import { ContactPreviewPanel } from '../../components/campaigns/ContactPreviewPanel';
import { ImproveCard } from '../../components/campaigns/ImproveCard';
import { useLaunchPreflight } from '../../components/campaigns/LaunchPreflight';
import { SequenceStepsPanel } from '../../components/analytics/SequenceStepsPanel';
import { StatusBadge } from '../../components/shared/StatusBadge';
import { StatCard } from '../../components/shared/StatCard';
import { Notice } from '../../components/ui/Notice';
import { Avatar } from '../../components/shared/Avatar';
import { formatTimeUntil, cn } from '../../lib/utils';
import {
  ArrowLeft,
  Play,
  Pause,
  Square,
  Pencil,
  Trash2,
  Mail,
  MessageSquare,
  AlertTriangle,
  ShieldAlert,
  Clock,
  Copy,
  GitBranch,
  Webhook,
  Search,
  X,
  RefreshCw,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { CampaignStep } from '@lemlist/shared';
import { SEND_LIGHTS, LIGHT_LABEL, normalizeSendLights, type SendLight } from '@lemlist/shared';
import { SendLightsPicker } from '../../components/campaigns/SendLightsPicker';
import { LightDot } from '../../components/contacts/EmailLights';
import { resumeConfirmFor } from './resumeConfirm';
import { InlineError } from '../../components/ui/AsyncPanel';

/** The campaign's traffic lights, with an edit that saves straight away. */
function CampaignLightsCard({ campaignId, lights }: { campaignId: string; lights: unknown }) {
  const qc = useQueryClient();
  const current = normalizeSendLights(lights);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<SendLight[]>(current ?? [...SEND_LIGHTS]);
  const save = useMutation({
    mutationFn: (next: SendLight[]) => campaignsApi.update(campaignId, { send_lights: next } as any),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['campaign'] });
      setEditing(false);
      toast.success('Saved - applies from the next email');
    },
    onError: (e: any) => toast.error(e?.response?.data?.error || 'Could not save'),
  });
  return (
    <section data-campaign-lights>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-ui font-semibold text-[var(--text-primary)]">Who gets emails</h2>
        <button
          type="button"
          onClick={() => { setDraft(current ?? [...SEND_LIGHTS]); setEditing((v) => !v); }}
          className="text-caption font-medium text-[var(--indigo-text)] hover:underline"
        >
          {editing ? 'Cancel' : 'Change'}
        </button>
      </div>
      {!editing && (
        <ul className="mt-2.5 space-y-1.5">
          {SEND_LIGHTS.map((l) => {
            const on = !current || current.includes(l);
            return (
              <li key={l} className={cn('flex items-center gap-2 text-ui', on ? 'text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] line-through decoration-[color:color-mix(in_srgb,var(--text-tertiary)_60%,transparent)]')}>
                <LightDot light={l} className={on ? '' : 'opacity-40'} />
                {LIGHT_LABEL[l]}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 text-caption text-[var(--text-tertiary)]">
        {current ? 'Checked before every email, so a change applies from the next send.' : 'Set before email health existed: every address is emailed.'}
      </p>
      {editing && (
        <div className="mt-3 space-y-3">
          <SendLightsPicker value={draft} onChange={setDraft} compact />
          <div className="flex justify-end">
            <Button onClick={() => save.mutate(draft)} disabled={save.isPending}>{save.isPending ? 'Saving...' : 'Save'}</Button>
          </div>
        </div>
      )}
    </section>
  );
}


type TabId = 'overview' | 'sequence' | 'contacts';

/**
 * Held back because a colleague replied - what "Resume N paused" resumes.
 * Somebody paused by hand stays paused until resumed by name. Matches
 * COMPANY_PAUSE_PREFIX in server/src/services/account-pause.service.ts.
 */
/** Refresh for figures that change after sending stops: replies, late opens. */
const LIVE_STATS_MS = 60_000;

/*
 * What to do about each automatic pause. The bounce advice used to be the
 * only one, and it was shown for every pause - "clean the list" is the wrong
 * errand for a campaign that is being reported as spam or going unopened.
 * An unknown signal (a database without 091) gets the bounce advice, which
 * was the only automatic pause before it.
 */
const PAUSE_TITLE: Record<string, string> = {
  bounce_rate: 'Sending stopped: too many bounces',
  complaint_rate: 'Sending stopped: recipients are reporting it as spam',
  open_collapse: 'Sending stopped: opens have collapsed',
};
const PAUSE_ADVICE: Record<string, string> = {
  bounce_rate: 'Clean the list before you resume: remove addresses that were never verified, or send to green (verified) leads only. The guard counts afresh from when you resume.',
  complaint_rate: 'Look at who it is going to and what it says: people who did not expect to hear from you, or a first line that reads as a pitch, are what get reported. The guard counts afresh from when you resume.',
  open_collapse: 'Run an inbox placement test or check the mailboxes it sends from before you resume - a sudden fall in opens usually means the spam folder. The guard counts afresh from when you resume.',
};

const isColleaguePause = (cc: any) => cc.status === 'paused' && String(cc.error_message || '').startsWith('Paused: ');

export function CampaignDetailPage() {
  const { openPeek } = usePeek();
  const confirm = useConfirm();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // ?tab=sequence lands on a tab directly - how "Edit" on a launched
  // campaign in the list gets somewhere useful rather than an error.
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get('tab');
  const tabsId = useId();
  const [activeTab, setActiveTab] = useState<TabId>(
    initialTab === 'sequence' || initialTab === 'contacts' ? initialTab : 'overview',
  );
  const [editingStep, setEditingStep] = useState<{ step: CampaignStep; index: number } | null>(null);
  // Who has had each step and who will still get it - on a launched
  // campaign, so a wording fix is never made blind.
  const { data: stepCountRows } = useQuery({
    queryKey: ['step-counts', id],
    queryFn: () => campaignsApi.stepCounts(id!),
    enabled: !!id && activeTab === 'sequence',
    staleTime: 60_000,
  });
  const stepCounts = useMemo(
    () => (stepCountRows ? Object.fromEntries(stepCountRows.map((c) => [c.step_id, c])) : null),
    [stepCountRows],
  );
  const [contactSearch, setContactSearch] = useState('');
  const [contactStatusFilter, setContactStatusFilter] = useState('');

  const { data: campaign, isLoading, isError: campaignFailed, error: campaignError, refetch: refetchCampaign } = useQuery({
    queryKey: ['campaigns', id],
    queryFn: () => campaignsApi.get(id!),
    enabled: !!id,
    refetchInterval: (query) =>
      query.state.data?.status === 'running' ? 30_000 : LIVE_STATS_MS,
  });

  const isRunning = campaign?.status === 'running';

  // Only fetched when the sequence tab is open — it walks the whole audience.
  const { data: personalization } = useQuery({
    queryKey: ['campaigns', id, 'personalization'],
    queryFn: () => campaignsApi.personalization(id!),
    enabled: !!id && activeTab === 'sequence',
    staleTime: 60_000,
  });

  const { data: analytics } = useQuery({
    queryKey: ['analytics', 'campaign', id],
    queryFn: () => analyticsApi.campaign(id!),
    enabled: !!id,
    // Opens, clicks and replies keep arriving after a campaign is paused or
    // finishes sending, so it never stops refreshing (React Query skips the
    // interval while the tab is hidden).
    refetchInterval: isRunning ? 30_000 : LIVE_STATS_MS,
  });

  /*
   * A running split test was invisible outside the analytics tab. You set
   * a variant, saved, and nothing ever said a test existed - so people
   * either read it on day one over eleven sends, or never read it at all.
   */
  const { data: abTest } = useQuery({
    queryKey: ['analytics', 'campaign-ab', id],
    queryFn: () => analyticsApi.campaignAbTest(id!),
    enabled: !!id,
    refetchInterval: LIVE_STATS_MS,
    meta: { silentError: true },
  });
  const abByStep = useMemo(() => {
    const out = new Map<string, AbStatus>();
    for (const step of abTest?.steps || []) out.set(step.step_id, abStatusLine(step as AbTestStep));
    return out;
  }, [abTest]);

  const { data: campaignContacts } = useQuery({
    queryKey: ['campaign-contacts', id],
    queryFn: async () => {
      // The API caps `limit` at 100 server-side, so campaigns with more than
      // 100 enrolled contacts need every page fetched or the audience (and
      // every count/filter derived from it) silently truncates to the first 100.
      const first = await campaignsApi.getContacts(id!, { limit: 100, page: 1 });
      const allContacts = [...first.data];
      for (let page = 2; page <= first.total_pages; page++) {
        const next = await campaignsApi.getContacts(id!, { limit: 100, page });
        allContacts.push(...next.data);
      }
      return { ...first, data: allContacts };
    },
    enabled: !!id && activeTab === 'contacts',
  });

  // A handful of the audience to preview the sequence as, without paging
  // through everyone the contacts tab loads. Anyone else is a search away.
  const { data: previewPicks } = useQuery({
    queryKey: ['campaign-contacts', id, 'preview-picks'],
    queryFn: async () => (await campaignsApi.getContacts(id!, { limit: 20, page: 1 })).data,
    enabled: !!id && activeTab === 'sequence',
    staleTime: 60_000,
  });
  const previewAudience = useMemo(() => (previewPicks || [])
    .filter((cc: any) => cc.contact_id && cc.contact?.email)
    .map((cc: any) => ({
      id: cc.contact_id as string,
      email: cc.contact.email as string,
      first_name: cc.contact.first_name,
      last_name: cc.contact.last_name,
    })), [previewPicks]);

  /*
   * Everything on this page that a change of state moves. Pausing used to
   * refresh the campaign but not the health line under its name, which
   * polls once a minute - so "Resume" left "Paused" on screen for up to a
   * minute, under a campaign that said it was running.
   */
  const refreshCampaign = () => {
    queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    queryClient.invalidateQueries({ queryKey: ['campaign-health', id] });
    queryClient.invalidateQueries({ queryKey: ['analytics', 'campaign', id] });
  };

  // Same preflight as the list and the builder: three ways in, one gate.
  const preflight = useLaunchPreflight({ onLaunched: refreshCampaign });

  const pauseMutation = useMutation({
    mutationFn: () => campaignsApi.pause(id!),
    onSuccess: () => {
      refreshCampaign();
      toast.success('Campaign paused');
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to pause campaign'),
  });

  const resumeMutation = useMutation({
    mutationFn: () => campaignsApi.resume(id!),
    onSuccess: () => {
      refreshCampaign();
      toast.success('Campaign resumed');
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to resume campaign'),
  });

  const cancelMutation = useMutation({
    mutationFn: () => campaignsApi.cancel(id!),
    onSuccess: () => {
      refreshCampaign();
      toast.success('Campaign cancelled');
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to cancel campaign'),
  });

  // Cancelling is final - there is no resume from it - so it asks first,
  // the way deleting does. Pause sits right beside it for the "just stop
  // for now" case.
  const confirmCancel = () => confirm(
    {
      title: 'End this campaign?',
      body: 'Nobody else in it will be sent anything, and it cannot be resumed. Pause instead if you only want to stop for now.',
      tone: 'danger',
      confirmLabel: 'End campaign',
      // "Cancel" beside "End campaign" reads as two ways to do the same thing.
      cancelLabel: 'Keep it',
    },
    () => cancelMutation.mutate(),
  );

  const cloneMutation = useMutation({
    mutationFn: () => campaignsApi.clone(id!),
    onSuccess: (cloned) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      toast.success('Campaign cloned');
      navigate(`/campaigns/${cloned.id}`);
    },
    onError: () => toast.error('Failed to clone campaign'),
  });

  const retryErrorsMutation = useMutation({
    mutationFn: () => campaignsApi.retryErrors(id!),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['campaign-contacts', id] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', id] });
      toast.success(`Retried ${result.retried} errored contact${result.retried !== 1 ? 's' : ''}`);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Failed to retry errors'),
  });

  const resumePausedMutation = useMutation({
    mutationFn: (ids?: string[]) => campaignsApi.resumePaused(id!, ids),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['campaign-contacts', id] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', id] });
      toast.success(`Resumed ${result.resumed} contact${result.resumed !== 1 ? 's' : ''}`);
    },
    onError: (err: any) => toast.error(err.response?.data?.error || 'Could not resume'),
  });

  // Back to the list at once; the delete goes when the undo bar runs out.
  const gone = usePendingRemoval();
  const deleteCampaign = (name: string) => {
    gone.remove(id!, `Deleted "${name}"`, async () => {
      await campaignsApi.delete(id!);
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    });
    navigate('/campaigns');
  };

  const filteredContacts = useMemo(() => {
    const all = campaignContacts?.data ?? [];
    return all.filter((cc: any) => {
      if (contactStatusFilter && cc.status !== contactStatusFilter) return false;
      if (contactSearch) {
        const q = contactSearch.toLowerCase();
        const name = [cc.contact?.first_name, cc.contact?.last_name].filter(Boolean).join(' ').toLowerCase();
        const email = (cc.contact?.email || '').toLowerCase();
        if (!name.includes(q) && !email.includes(q)) return false;
      }
      return true;
    });
  }, [campaignContacts?.data, contactSearch, contactStatusFilter]);

  if (isLoading) return <PageSkeleton variant="detail" bleed={false} />;

  // Only a 404 means it is gone. Any other failure is a failed load, with a retry.
  if (!campaign && campaignFailed && (campaignError as any)?.response?.status !== 404) {
    return <InlineError error={campaignError} onRetry={() => refetchCampaign()} className="mt-10" />;
  }

  if (!campaign) {
    return (
      <div className="py-16 text-center">
        <p className="text-strong font-medium text-[var(--text-primary)]">This campaign is not here any more</p>
        <p className="mt-1 text-body text-[var(--text-tertiary)]">It may have been deleted, or the link is from another workspace.</p>
        <button onClick={() => navigate('/campaigns')} className="btn-secondary mt-4">Back to campaigns</button>
      </div>
    );
  }

  const tabs: { id: TabId; label: string; count?: number }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'sequence', label: 'Sequence', count: campaign.steps?.length || 0 },
    { id: 'contacts', label: 'People', count: campaign.contacts_count || 0 },
  ];
  const replies = analytics?.replied ?? 0;
  const tabFacts: Record<TabId, { fact: string; tone: 'neutral' | 'ok' | 'warn' }> = {
    overview: campaign.status === 'draft'
      ? { fact: 'Not launched yet', tone: 'neutral' }
      : replies > 0 ? { fact: plural(replies, 'reply', 'replies'), tone: 'ok' } : { fact: 'No replies yet', tone: 'neutral' },
    sequence: { fact: plural(campaign.steps?.length || 0, 'step'), tone: 'neutral' },
    contacts: { fact: plural(campaign.contacts_count || 0, 'person', 'people'), tone: 'neutral' },
  };
  const activeIndex = Math.max(0, tabs.findIndex((t) => t.id === activeTab));

  return (
    <div className="space-y-7">
      {/* Top nav */}
      <button
        onClick={() => navigate('/campaigns')}
        className="flex items-center gap-1.5 text-body font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors group"
      >
        <ArrowLeft className="h-3.5 w-3.5 group-hover:-translate-x-0.5 transition-transform" />
        Campaigns
      </button>

      {/* Header - the actions wrap under the name on a phone rather than
          squeezing it to "Q3 Fintech o…". */}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Click the name to rename it - at any stage. */}
            <h1 className="min-w-0 flex-1" title={campaign.name}>
              <InlineEdit
                value={campaign.name}
                ariaLabel="Campaign name"
                textClassName="text-[1.75rem] leading-9 font-semibold tracking-[-0.02em] text-[var(--text-primary)] !overflow-visible !whitespace-normal break-words"
                inputClassName="text-[1.75rem] leading-9 font-semibold tracking-[-0.02em]"
                onSave={async (next) => {
                  if (!next.trim()) throw new Error('empty');
                  await campaignsApi.update(id!, { name: next.trim() } as any);
                  queryClient.invalidateQueries({ queryKey: ['campaigns'] });
                }}
              />
            </h1>
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-[var(--text-tertiary)]">
            <StatusBadge status={campaign.status} type="campaign" />
            <span>Created {formatDate(campaign.created_at)}</span>
            {campaign.started_at && <span>· Started {formatDate(campaign.started_at)}</span>}
            {campaign.status === 'scheduled' && campaign.scheduled_at && (
              <span title={formatDateTime(campaign.scheduled_at)}>
                {' '}&middot; Starts {formatDateTime(campaign.scheduled_at)}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {campaign.status === 'draft' && (
            <>
              <button onClick={() => navigate(`/campaigns/${id}/edit`)} className="btn-secondary">
                Edit
              </button>
              <button onClick={() => preflight.launch(id!, campaign?.name)} disabled={preflight.isPending} className="btn-primary disabled:opacity-50 disabled:pointer-events-none">
                Launch
              </button>
            </>
          )}
          {/* A scheduled campaign can be held or called off before it starts;
              it used to show no actions at all, so the only way to stop one
              was to wait for it to send. */}
          {/* The full builder opens on a live campaign too, and saves straight
              onto it: no pause, nobody gets a step twice. */}
          {(campaign.status === 'running' || campaign.status === 'scheduled' || campaign.status === 'paused') && (
            <button onClick={() => navigate(`/campaigns/${id}/edit`)} className="btn-secondary" title="Change steps, schedule, mailboxes, people or settings while it runs">
              Edit campaign
            </button>
          )}
          {(campaign.status === 'running' || campaign.status === 'scheduled') && (
            <button onClick={() => pauseMutation.mutate()} disabled={pauseMutation.isPending} className="btn-secondary disabled:opacity-50 disabled:pointer-events-none">
              Pause
            </button>
          )}
          {campaign.status === 'paused' && (
            <button onClick={() => {
              const ask = resumeConfirmFor(campaign);
              if (ask) confirm(ask, () => resumeMutation.mutate());
              else resumeMutation.mutate();
            }} disabled={resumeMutation.isPending} className="btn-primary disabled:opacity-50 disabled:pointer-events-none">
              Resume
            </button>
          )}
          {/* Ending a campaign is final, so it lives in the menu (still behind
              its confirm) rather than as an equal beside Pause, and Duplicate
              is named in words instead of being a bare copy icon. */}
          <MoreMenu
            label="Campaign actions"
            items={[
              { label: 'Duplicate campaign', icon: Copy, onSelect: () => cloneMutation.mutate(), disabled: cloneMutation.isPending },
              ...((campaign.status === 'running' || campaign.status === 'scheduled' || campaign.status === 'paused')
                ? [{ label: 'End campaign', icon: Square, onSelect: confirmCancel, danger: true, disabled: cancelMutation.isPending, hint: 'Stops it for good. Pause if you only want to stop for now.' }]
                : []),
              ...((campaign.status === 'draft' || campaign.status === 'completed' || campaign.status === 'cancelled')
                ? [{ label: 'Delete campaign', icon: Trash2, onSelect: () => deleteCampaign(campaign.name), danger: true }]
                : []),
            ]}
          />
        </div>
      </div>

      {/* Whether it is actually sending, and what is stopping it if not.
          paused_reason below covers one cause; this covers the rest — a
          mailbox that stopped authenticating, an exhausted daily allowance,
          a queue where everyone is errored, a schedule that is closed. */}
      <div className="-mt-3">
        <CampaignHealthStrip campaignId={id!} status={campaign.status} />
      </div>

      {/* LinkedIn steps are done by the extension in the user's own Chrome,
          so they quietly wait whenever it is closed. Said here, where the
          campaign would otherwise just look stuck. */}
      {(campaign.steps || []).some((st: CampaignStep) => isLinkedinStep(st.step_type))
        && ['running', 'scheduled', 'paused'].includes(campaign.status)
        && <LinkedinAgentNotice where="campaign" />}

      {/* Why this campaign is stopped, or stuck.
          The engine has always known — it computes "every mailbox is at its
          daily cap", "no verified mailbox", or pauses on a bounce rate — and
          none of it reached the screen. A campaign showing "running" with
          nothing happening is the most common question this product
          generates, and the answer was already in the logs. */}
      {campaign.paused_reason && (
        <Notice tone="negative" icon={ShieldAlert} title={PAUSE_TITLE[campaign.paused_signal ?? ''] ?? 'Sending stopped'}>
          {campaign.paused_reason}
          <span className="block mt-1 text-[var(--text-tertiary)]">
            {PAUSE_ADVICE[campaign.paused_signal ?? ''] ?? PAUSE_ADVICE.bounce_rate}
            {' '}Resuming clears this message.
          </span>
        </Notice>
      )}

      {!campaign.paused_reason && campaign.stall_reason && campaign.status === 'running' && (
        <Notice
          tone="attention"
          icon={AlertTriangle}
          title={<>
            Running, but nothing is going out
            {campaign.stall_since && (
              <span className="font-normal text-[var(--text-tertiary)]"> - since {formatDateTime(campaign.stall_since)}</span>
            )}
          </>}
        >
          {campaign.stall_reason}
        </Notice>
      )}

      {/* Tabs, right under the name: editing the sequence used to mean
          scrolling past two charts first. */}
      <div className="border-b border-[var(--border-subtle)] -mx-1 overflow-x-auto scrollbar-none">
        <BuilderTabs
          numbered={false}
          idPrefix={tabsId}
          active={activeIndex}
          onChange={(i) => setActiveTab(tabs[i].id)}
          tabs={tabs.map((t, i) => ({ id: i, label: t.label, ...tabFacts[t.id] }))}
        />
      </div>

      <div role="tabpanel" id={`${tabsId}-panel-${activeIndex}`} aria-labelledby={`${tabsId}-tab-${activeIndex}`}>
      {/* Overview Tab */}
      {activeTab === 'overview' && (() => {
        const days = (campaign.send_days || []) as string[];
        const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
        const sortedDays = DAY_ORDER.filter((d) => days.includes(d));
        const dayText = sortedDays.length === 0 || (sortedDays.length === 5 && !days.includes('sat') && !days.includes('sun')) ? 'weekdays'
          : sortedDays.length === 7 ? 'every day'
          : sortedDays.map((d) => d[0].toUpperCase() + d.slice(1)).join(', ');
        const gapMin = campaign.delay_between_emails_min ?? campaign.delay_between_emails ?? 50;
        const gapMax = campaign.delay_between_emails_max ?? campaign.delay_between_emails ?? 200;
        const tracking = [campaign.track_opens !== false && 'opens', campaign.track_clicks !== false && 'clicks'].filter(Boolean).join(' and ');
        const tz = (campaign.timezone || 'UTC').replace(/_/g, ' ');
        return (
        <div className="grid grid-cols-1 gap-x-12 gap-y-12 lg:grid-cols-[minmax(0,1fr)_18.5rem]">
          {/* ── The results, then what comes next ── */}
          <div className="min-w-0 space-y-12">
            {campaign.stats_unavailable && (
              <p className="text-body text-[var(--text-secondary)]" role="status" data-stats-unavailable>
                Stats unavailable right now - the figures could not be loaded, so none are shown rather than zeros.
              </p>
            )}
            {/* Replies are what the campaign is for, so they lead; the rest
                are the way there. Sent is emails, the rest are people. */}
            {analytics && analytics.sent > 0 && (
              <section className="flex flex-col gap-6 md:flex-row md:items-end md:gap-10" data-campaign-metrics>
                <div className="flex-shrink-0">
                  <p className="text-[3.25rem] leading-none font-semibold tracking-[-0.03em] tabular-nums text-[var(--text-primary)]">
                    {analytics.replied.toLocaleString()}
                  </p>
                  <p className="mt-2 text-copy text-[var(--text-secondary)]">
                    {analytics.replied === 1 ? 'reply' : 'replies'}, <span className="font-medium text-[var(--text-primary)]">{analytics.reply_rate}%</span> of the people reached
                  </p>
                </div>
                <dl className="grid flex-1 grid-cols-2 gap-y-4 sm:grid-cols-4 md:border-l md:border-[var(--border-subtle)] md:pl-10">
                  {([
                    ['Sent', analytics.sent, analytics.contacts_reached != null ? `to ${plural(analytics.contacts_reached, 'person', 'people')}` : 'emails'],
                    ['Opened', analytics.opened, `${analytics.open_rate}%`],
                    ['Clicked', analytics.clicked, `${analytics.click_rate}%`],
                    ['Bounced', analytics.bounced, `${analytics.bounce_rate}%`],
                  ] as const).map(([k, v, hint]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-caption text-[var(--text-tertiary)]">{k}</dt>
                      <dd className="mt-0.5 text-step tabular-nums text-[var(--text-primary)]">{v.toLocaleString()}</dd>
                      <dd className="truncate text-caption text-[var(--text-tertiary)]">{hint}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {campaign.status !== 'draft' && <LatestReplies campaignId={id!} />}

            {/* Before launch, and while it runs: when it will finish and what it should return. */}
            {['draft', 'scheduled', 'running', 'paused'].includes(campaign.status) && (
              <ForecastPanel campaignId={id!} title={campaign.status === 'draft' ? 'If you launch now' : 'What happens next'} />
            )}
            {campaign.status !== 'draft' && <StepOutcomesPanel campaignId={id!} />}

            {/* Relay testing and keeping what gets more replies. */}
            {id && <ImproveCard campaignId={id} />}
          </div>

          {/* ── About this campaign: the rail ── */}
          <aside className="space-y-9 lg:sticky lg:top-6 lg:self-start" data-campaign-rail>
            <ContactProgressCard campaign={campaign} />

            {/* What was changed while it ran, by whom and for how many - with
                Undo on the newest for 10 minutes (services/live-edit). */}
            {campaign.status !== 'draft' && <CampaignChangesCard campaignId={id!} />}

            {/* Who it emails, by traffic light. Changeable while it runs: the
                sender reads it before every email. */}
            <CampaignLightsCard campaignId={id!} lights={(campaign as any).send_lights} />

            {/* How it sends, said once as a sentence. */}
            <section data-how-it-sends>
              <h2 className="text-ui font-semibold text-[var(--text-primary)]">How it sends</h2>
              <p className="mt-2 text-ui text-[var(--text-secondary)]">
                Sends on <span className="font-medium text-[var(--text-primary)]">{dayText}</span>,{' '}
                <span className="font-medium text-[var(--text-primary)] tabular-nums">{campaign.send_window_start || '09:00'} to {campaign.send_window_end || '17:00'}</span>{' '}
                {campaign.send_in_recipient_timezone ? <>in each person's time zone</> : <>{tz} time</>},{' '}
                {campaign.daily_limit
                  ? <>up to <span className="font-medium text-[var(--text-primary)] tabular-nums">{Number(campaign.daily_limit).toLocaleString()} a day</span></>
                  : <>with no daily cap</>}
                , {gapMin} to {gapMax} seconds apart.
              </p>
              <ul className="mt-3 space-y-1.5 text-caption text-[var(--text-secondary)]">
                <li className="flex gap-2"><span aria-hidden className="text-[var(--text-tertiary)]">-</span>{campaign.stop_on_reply !== false ? 'Stops for anyone who replies' : 'Keeps sending after a reply'}</li>
                <li className="flex gap-2"><span aria-hidden className="text-[var(--text-tertiary)]">-</span>{tracking ? `Tracks ${tracking}` : 'No open or click tracking'}</li>
                <li className="flex gap-2"><span aria-hidden className="text-[var(--text-tertiary)]">-</span>{campaign.include_unsubscribe ? 'Unsubscribe link included' : 'No unsubscribe link'}</li>
              </ul>
            </section>
          </aside>
        </div>
        );
      })()}

      {editingStep && id && (
        <StepWordingEditor campaignId={id} step={editingStep.step} index={editingStep.index} isFirstEmail={(campaign.steps || []).find((s: CampaignStep) => s.step_type === 'email')?.id === editingStep.step.id} firstSubject={(campaign.steps || []).find((s: CampaignStep) => s.step_type === 'email')?.subject} onClose={() => setEditingStep(null)} />
      )}

      {/* Sequence Tab */}
      {activeTab === 'sequence' && (
        <div className="space-y-10">
          {(!campaign.steps || campaign.steps.length === 0) ? (
            <p className="py-8 text-center text-strong text-tertiary">No steps in this campaign.</p>
          ) : (
            <>
              <div className="overflow-hidden rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]" data-sequence-list>
              {campaign.steps.map((step: CampaignStep, index: number) => (
                <div key={step.id}>
                  <SequenceStepCard
                    step={step}
                    index={index}
                    ab={abByStep.get(step.id) ?? null}
                    onEditWording={['running', 'paused', 'scheduled'].includes(campaign.status) ? () => setEditingStep({ step, index }) : undefined}
                  />
                  {stepCounts && (step.step_type === 'email' || String(step.step_type).startsWith('linkedin')) && (
                    <StepReach count={stepCounts[step.id]} className="-mt-2 px-4 pb-3" />
                  )}
                </div>
              ))}
              </div>

              {/* The whole sequence as one real person gets it - for a
                  running campaign, the question is usually "what did Ada
                  actually receive", and this answers it. */}
              {id && <ContactPreviewPanel className="" campaignId={id} audience={previewAudience} />}

              {/* Which of those steps is actually earning. Here rather than
                  only on the analytics page, because this is where somebody
                  is looking when they decide whether to keep a follow-up. */}
              {id && <SequenceStepsPanel campaignId={id} />}

              {/* What this copy asks of the audience. Worth seeing on a
                  running campaign too — it explains odd-reading emails
                  without waiting for a prospect to point them out. */}
              {personalization && personalization.tags.length > 0 && (
                <section>
                  <div className="flex items-baseline justify-between mb-3">
                    <h2 className="text-ui font-semibold text-[var(--text-primary)]">Personalization</h2>
                    <span className="text-caption text-[var(--text-tertiary)]">
                      across {personalization.total_contacts.toLocaleString()} contact{personalization.total_contacts === 1 ? '' : 's'}
                    </span>
                  </div>
                  <PersonalizationPanel audit={personalization} />
                  {campaign.send_in_recipient_timezone && (
                    <div className="mt-3 pt-3 border-t border-[var(--border-subtle)]">
                      <TimezoneCoverageNote coverage={personalization.timezone_coverage} />
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      )}

      {/* Contacts Tab */}
      {activeTab === 'contacts' && (
        <div className="space-y-3">
          {campaignContacts?.data?.length ? (
            <div className="flex items-center gap-2">
              <div className="relative flex-1 max-w-xs">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                <input
                  type="text"
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                  placeholder="Search by name or email…"
                  aria-label="Search contacts in this campaign"
                  className="w-full h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-8 text-body text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-2 focus:ring-[var(--indigo-subtle)] transition-all"
                />
                {contactSearch && (
                  <button onClick={() => setContactSearch('')} aria-label="Clear search" className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <select
                value={contactStatusFilter}
                aria-label="Filter contacts by status"
                onChange={(e) => setContactStatusFilter(e.target.value)}
                className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-body text-[var(--text-primary)] focus:border-[var(--indigo)] focus:outline-none focus:ring-2 focus:ring-[var(--indigo-subtle)] transition-all"
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="pending">Pending</option>
                <option value="replied">Replied</option>
                <option value="completed">Completed</option>
                <option value="bounced">Bounced</option>
                <option value="unsubscribed">Unsubscribed</option>
                <option value="suppressed">Suppressed</option>
                <option value="paused">Paused (colleague replied)</option>
                <option value="error">Error</option>
              </select>
              <span className="text-caption text-[var(--text-tertiary)] whitespace-nowrap tabular">
                {filteredContacts.length} / {campaignContacts.data.length}
              </span>
              {campaignContacts.data.some(isColleaguePause) && (
                <button
                  onClick={() => resumePausedMutation.mutate(undefined)}
                  disabled={resumePausedMutation.isPending}
                  title="These contacts were held back because a colleague at their company replied positively"
                  className="btn-secondary"
                >
                  Resume {campaignContacts.data.filter(isColleaguePause).length} paused
                </button>
              )}
              {campaign.status !== 'cancelled' && campaignContacts.data.some((cc: any) => cc.status === 'error') && (
                <button
                  onClick={() => retryErrorsMutation.mutate()}
                  disabled={retryErrorsMutation.isPending}
                  className="btn-secondary ml-auto disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${retryErrorsMutation.isPending ? 'animate-spin' : ''}`} />
                  Retry {campaignContacts.data.filter((cc: any) => cc.status === 'error').length} errored
                </button>
              )}
            </div>
          ) : null}

          {!campaignContacts?.data?.length ? (
            <div className="flex flex-col items-center justify-center py-16 rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--bg-elevated)] mb-3">
                <MessageSquare className="h-5 w-5 text-[var(--text-tertiary)]" />
              </span>
              <p className="text-strong text-[var(--text-secondary)]">No contacts in this campaign.</p>
            </div>
          ) : filteredContacts.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <Search className="h-8 w-8 text-[var(--text-tertiary)] mb-3" />
              <p className="text-strong text-[var(--text-secondary)]">No contacts match your filter.</p>
              <button onClick={() => { setContactSearch(''); setContactStatusFilter(''); }} className="mt-2 text-body text-[var(--indigo-text)] hover:underline">
                Clear filters
              </button>
            </div>
          ) : (
            <div className="rounded-obj border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                    <th className="px-4 py-2.5 text-left text-micro font-medium text-[var(--text-tertiary)]">Contact</th>
                    <th className="px-4 py-2.5 text-left text-micro font-medium text-[var(--text-tertiary)]">Status</th>
                    <th className="px-4 py-2.5 text-left text-micro font-medium text-[var(--text-tertiary)]">Progress</th>
                    <th className="px-4 py-2.5 text-left text-micro font-medium text-[var(--text-tertiary)]">Next send</th>
                    <th className="px-4 py-2.5 text-left text-micro font-medium text-[var(--text-tertiary)]">Error</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredContacts.map((cc: any, i: number) => {
                    const totalSteps = campaign.steps?.length || 0;
                    const currentStep = (cc.current_step_order ?? 0) + 1;
                    const progressPct = totalSteps > 0 ? Math.min(100, Math.round((currentStep / totalSteps) * 100)) : 0;
                    const fullName = [cc.contact?.first_name, cc.contact?.last_name].filter(Boolean).join(' ');
                    return (
                      <tr key={cc.id} className={cn("hover:bg-[var(--bg-hover)] transition-colors", i < filteredContacts.length - 1 && "border-b border-[var(--border-subtle)]")}>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2.5">
                            <Avatar name={fullName || cc.contact?.email || '?'} email={cc.contact?.email} size="sm" />
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => cc.contact_id && openPeek('contact', cc.contact_id)}
                                className="block max-w-full text-left text-strong font-medium text-[var(--text-primary)] truncate hover:text-[var(--indigo-text)] hover:underline"
                                title="Peek - where they stand, without leaving the campaign"
                              >
                                {fullName || cc.contact?.email || '—'}
                              </button>
                              {cc.contact?.email && <p className="text-caption text-[var(--text-tertiary)] truncate">{cc.contact.email}</p>}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={cc.status} type="contact" />
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2 min-w-[120px]">
                            <div className="flex-1 h-1 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                              <div
                                className="h-full rounded-full bg-[var(--indigo)] transition-all duration-300"
                                style={{ width: `${progressPct}%` }}
                              />
                            </div>
                            <span className="text-caption tabular text-[var(--text-secondary)] whitespace-nowrap">
                              {totalSteps > 0 ? `${currentStep}/${totalSteps}` : `Step ${currentStep}`}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          {cc.next_send_at ? (
                            <span className="text-body text-[var(--text-secondary)]" title={formatDateTime(cc.next_send_at)}>
                              {formatTimeUntil(cc.next_send_at)}
                            </span>
                          ) : cc.waiting_for_webhook ? (
                            <span
                              className="inline-flex items-center gap-1 text-body text-amber-600 dark:text-amber-400"
                              title={`Waiting for "${cc.waiting_for_webhook}"${cc.webhook_wait_until ? ` — times out ${formatDateTime(cc.webhook_wait_until)}` : ''}`}
                            >
                              <Webhook className="w-3 h-3" />
                              {cc.webhook_wait_until ? `Until ${formatTimeUntil(cc.webhook_wait_until)}` : 'Waiting for webhook'}
                            </span>
                          ) : <span className="text-body text-[var(--text-tertiary)]">—</span>}
                        </td>
                        {cc.status === 'paused' ? (
                          <td className="px-4 py-2.5 text-caption text-[var(--text-secondary)]">
                            <div className="flex items-center gap-2">
                              <span className="truncate max-w-[260px]" title={cc.error_message || ''}>{cc.error_message || 'Paused'}</span>
                              <button
                                onClick={() => resumePausedMutation.mutate([cc.id])}
                                disabled={resumePausedMutation.isPending}
                                className="inline-flex min-h-6 flex-shrink-0 items-center text-caption font-medium text-[var(--indigo-text)] hover:underline disabled:opacity-50"
                              >
                                Resume
                              </button>
                            </div>
                          </td>
                        ) : (
                          <td className="px-4 py-2.5 text-caption text-rose-600 dark:text-rose-400">{cc.error_message || '—'}</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      </div>

      {/* Only ever on screen when the server refused a launch. */}
      {preflight.dialog}
    </div>
  );
}

function ContactProgressCard({ campaign }: { campaign: any }) {
  const total = campaign.contacts_count || 0;
  if (total === 0) return null;

  const segments = [
    // Replied leads the list because it is the outcome the campaign exists to
    // produce. Before it had a status of its own these contacts were filed as
    // 'completed', and this bar counted them as Pending — the best result a
    // campaign can reach, shown as not yet started.
    { label: 'Replied', count: campaign.replied_contacts || 0, color: 'bg-emerald-500' },
    { label: 'Completed', count: campaign.completed_contacts || 0, color: 'bg-emerald-500/50' },
    { label: 'Active', count: campaign.active_contacts || 0, color: 'bg-[var(--indigo)]' },
    // Held, not waiting to start: these were counted as Pending.
    { label: 'Paused', count: campaign.paused_contacts || 0, color: 'bg-amber-300' },
    { label: 'Bounced', count: campaign.bounced_contacts || 0, color: 'bg-red-500' },
    { label: 'Unsubscribed', count: campaign.unsubscribed_contacts || 0, color: 'bg-amber-500' },
    { label: 'Suppressed', count: campaign.suppressed_contacts || 0, color: 'bg-purple-500' },
    { label: 'Error', count: campaign.error_contacts || 0, color: 'bg-rose-700' },
  ];

  const accounted = segments.reduce((s, seg) => s + seg.count, 0);
  const pending = Math.max(0, total - accounted);

  return (
    <section data-contact-progress>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-ui font-semibold text-[var(--text-primary)]">Where people are</h2>
        <span className="text-caption tabular-nums text-[var(--text-tertiary)]">{plural(total, 'person', 'people')}</span>
      </div>

      {/* Segmented progress bar */}
      <div className="mt-3 flex h-2 w-full overflow-hidden rounded-full gap-px bg-[var(--bg-elevated)]">
        {segments.map((seg) =>
          seg.count > 0 ? (
            <div
              key={seg.label}
              className={`${seg.color} transition-all duration-500`}
              style={{ width: `${(seg.count / total) * 100}%` }}
              title={`${seg.label}: ${seg.count}`}
            />
          ) : null
        )}
        {pending > 0 && (
          <div className="bg-[var(--bg-hover)]" style={{ width: `${(pending / total) * 100}%` }} title={`Not started: ${pending}`} />
        )}
      </div>

      {/* Only what is there: "Error 0" and "Suppressed 0" are noise. */}
      <ul className="mt-3 space-y-1.5">
        {segments.filter((seg) => seg.count > 0).map((seg) => (
          <li key={seg.label} className="flex items-center gap-2 text-ui">
            <span className={`inline-block h-2 w-2 flex-shrink-0 rounded-full ${seg.color}`} />
            <span className="flex-1 text-[var(--text-secondary)]">{seg.label}</span>
            <span className="tabular-nums font-medium text-[var(--text-primary)]">{seg.count.toLocaleString()}</span>
          </li>
        ))}
        {pending > 0 && (
          <li className="flex items-center gap-2 text-ui">
            <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full bg-[var(--bg-hover)] ring-1 ring-inset ring-[var(--border-default)]" />
            <span className="flex-1 text-[var(--text-secondary)]">Not started</span>
            <span className="tabular-nums font-medium text-[var(--text-primary)]">{pending.toLocaleString()}</span>
          </li>
        )}
      </ul>
    </section>
  );
}

function formatDelay(days: number, hours: number, minutes: number): string {
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  return parts.length > 0 ? `Wait ${parts.join(' ')}` : 'Wait (no delay set)';
}

const STEP_CFG: Record<string, { accent: string; iconColor: string; iconBg: string }> = {
  email:       { accent: 'bg-[var(--indigo)]',   iconColor: 'text-[var(--indigo-text)]',   iconBg: 'bg-[rgba(47,63,156,0.1)]'  },
  delay:       { accent: 'bg-amber-500',    iconColor: 'text-amber-600 dark:text-amber-400',   iconBg: 'bg-amber-500/10'            },
  condition:   { accent: 'bg-blue-500',     iconColor: 'text-blue-600 dark:text-blue-300',    iconBg: 'bg-blue-500/10'             },
  webhook_wait:{ accent: 'bg-emerald-500',  iconColor: 'text-emerald-600 dark:text-emerald-400', iconBg: 'bg-emerald-500/10'          },
};

function SequenceStepCard({ step, index, ab, onEditWording }: {
  step: CampaignStep; index: number; ab?: AbStatus | null;
  /** Set on a launched campaign: the wording can still change, the shape cannot. */
  onEditWording?: () => void;
}) {
  const cfg = STEP_CFG[step.step_type] || STEP_CFG.email;

  return (
    <div className="px-4 py-3.5 transition-colors hover:bg-[color:color-mix(in_srgb,var(--bg-hover)_50%,transparent)]">
      <div className="flex items-center gap-3">
        <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-caption font-bold', cfg.iconBg, cfg.iconColor)}>
          {index + 1}
        </span>

        {step.step_type === 'email' && (
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <Mail className={cn('h-3.5 w-3.5 shrink-0', cfg.iconColor)} />
              <span className="text-ui font-medium text-[var(--text-primary)] truncate">{step.thread_mode === 'reply' ? 'Reply in same thread' : (step.subject || 'Reply in same thread')}</span>
              {/*
                * Gated on the shared predicate. This was `step.subject_b`
                * alone - the third place that decided for itself what an
                * A/B test is, and the third to miss a body-only one.
                */}
              {stepHasVariantB(step) && (
                <span
                  title={ab?.detail}
                  className={cn(
                    'inline-flex shrink-0 items-center px-1.5 h-[18px] rounded text-micro font-semibold',
                    ab?.tone === 'ready'
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'bg-[rgba(47,63,156,0.08)] text-[var(--indigo-text)]',
                  )}
                  data-ab-chip
                >
                  {ab ? ab.short : 'A/B'}
                </span>
              )}
            </div>
            {step.body_text && (
              <p className="mt-0.5 line-clamp-2 text-caption text-[var(--text-secondary)]">{step.body_text}</p>
            )}
            {/*
              * Said in words where the test lives, not only in a panel one
              * tab away. The bar is the smaller arm against what it needs,
              * because that is the half that gates a verdict - averaging
              * the two would show progress that is not there.
              */}
            {ab && ab.percent !== null && ab.tone !== 'idle' && (
              <div className="mt-1.5 flex items-center gap-2" data-ab-progress>
                <div className="h-1 w-20 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div
                    className="h-full rounded-full bg-[var(--indigo)] transition-[width] duration-500"
                    style={{ width: `${ab.percent}%` }}
                  />
                </div>
                <span className="text-caption leading-snug text-[var(--text-tertiary)]">{ab.detail}</span>
              </div>
            )}
          </div>
        )}

        {step.step_type === 'email' && onEditWording && (
          <button
            type="button"
            onClick={onEditWording}
            title="Fix the subject or body - people who have not reached this step get the new version"
            className="inline-flex h-7 flex-shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-2.5 text-caption font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
          >
            Edit
          </button>
        )}

        {step.step_type === 'delay' && (
          <div className="flex items-center gap-2">
            <Clock className={cn('h-3.5 w-3.5', cfg.iconColor)} />
            <span className="text-strong font-medium text-[var(--text-primary)]">
              {formatDelay(step.delay_days, step.delay_hours, step.delay_minutes)}
            </span>
          </div>
        )}

        {step.step_type === 'condition' && (
          <div className="flex items-center gap-2">
            <GitBranch className={cn('h-3.5 w-3.5', cfg.iconColor)} />
            <span className="text-strong font-medium text-[var(--text-primary)]">
              Condition: {step.condition_field || 'unknown'}
              {step.condition_operator && (
                <span className="ml-1 text-[var(--text-secondary)] font-normal">
                  {step.condition_operator.replace(/_/g, ' ')}
                  {step.condition_value ? ` "${step.condition_value}"` : ''}
                </span>
              )}
            </span>
          </div>
        )}

        {step.step_type === 'webhook_wait' && (
          <div className="flex items-center gap-2">
            <Webhook className={cn('h-3.5 w-3.5', cfg.iconColor)} />
            <span className="text-strong font-medium text-[var(--text-primary)]">
              Wait for webhook
              {step.webhook_event && (
                <span className="ml-1 font-mono text-caption bg-[var(--bg-elevated)] px-1.5 py-0.5 rounded text-[var(--text-secondary)]">
                  {step.webhook_event}
                </span>
              )}
            </span>
            {step.webhook_timeout_hours && (
              <span className="text-caption text-[var(--text-tertiary)]">(timeout: {step.webhook_timeout_hours}h)</span>
            )}
          </div>
        )}

        {step.skip_if_replied && (
          <span className="inline-flex items-center px-1.5 h-[18px] rounded text-micro font-semibold bg-[var(--bg-elevated)] text-[var(--text-secondary)] ml-auto flex-shrink-0">Skip if replied</span>
        )}
      </div>
    </div>
  );
}
