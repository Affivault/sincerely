import { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { usePopover } from '../../hooks/usePopover';
import { campaignsApi } from '../../api/campaigns.api';
import { campaignFoldersApi, type CampaignFolder } from '../../api/campaign-folders.api';
import { templateApi } from '../../api/template.api';
import { Spinner } from '../../components/ui/Spinner';
import { Skeleton, SkeletonList } from '../../components/ui/Skeleton';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { Input } from '../../components/ui/Input';
import { useConfirm } from '../../components/ui/ConfirmDialog';
import { resumeConfirmFor } from './resumeConfirm';
import { usePendingRemoval } from '../../components/ui/UndoBar';
import { useLaunchPreflight } from '../../components/campaigns/LaunchPreflight';
import { EmptyState } from '../../components/shared/EmptyState';
import { InlineError } from '../../components/ui/AsyncPanel';
import { StatusBadge } from '../../components/shared/StatusBadge';
import { PageHeader } from '../../components/shared/PageHeader';
import { SearchInput } from '../../components/shared/SearchInput';
import { PageTabs } from '../../components/shared/Toolbar';
import { formatRelativeTime, cn } from '../../lib/utils';
import { Megaphone, Plus, Send, Mail, MousePointerClick, MessageSquare, Copy, Folder, FolderPlus, FolderOpen, Pencil, Trash2, BarChart3, Layers, Play, Pause, Search, AlertTriangle, MoreVertical, ChevronUp, ChevronDown, ChevronsUpDown, ChevronRight, Clock, Gauge, Calendar, ArrowUpRight, Ban, Users, CheckCircle2, Download } from 'lucide-react';

/* Shared column template so the header and every row stay perfectly aligned */
/*
 * The "Earned" column is why this grid grew.
 *
 * Ranked by volume and reply rate, a sequence replying at 12% that has
 * closed nothing looks better than one replying at 4% that closed 47k -
 * and this list is where somebody decides what to send more of. The
 * revenue report knew the answer all along and lived two navigations
 * away, which made it a thing to look at rather than a thing that
 * changed a decision.
 */
/* Sized to fit beside the folder rail on a 1440px laptop (about 920px
   free). At 1006px it scrolled sideways there, and the name column - the
   one thing people read - was pinned to its minimum and truncated. */
const ROW_GRID = 'grid grid-cols-[minmax(176px,1fr)_60px_60px_64px_64px_72px_60px_72px_112px_80px] items-center gap-x-2.5';

/* Sortable columns for the campaigns table */
type SortKey = 'name' | 'sent' | 'open' | 'click' | 'reply' | 'interested' | 'meeting' | 'bounce' | 'earned' | 'created';
/** Compact money, for a 84px column. */
export function fmtMoney(n: number): string {
  // In the app's currency; this printed pounds beside dollar figures elsewhere.
  return formatMoney(n, undefined, { compact: true });
}

/*
 * Who the rates are over. opened/clicked/replied/bounced are people
 * (distinct enrolments, migration 085), so the denominator is the people
 * reached - not emails, which grow with every follow-up and made a
 * three-step sequence look a third as good as a one-step one. Bounces are
 * over everyone a send was attempted to, refusals at send time included.
 * Falls back to sent_count against a database without 085.
 */
export const reachedOf = (c: any): number => Number(c.contacts_reached ?? c.sent_count) || 0;
export const attemptedOf = (c: any): number => Number(c.contacts_attempted ?? c.contacts_reached ?? c.sent_count) || 0;

function sortValue(c: any, key: SortKey): number | string {
  const reached = reachedOf(c);
  const attempted = attemptedOf(c);
  switch (key) {
    case 'name':   return (c.name || '').toLowerCase();
    case 'sent':   return c.sent_count || 0;
    case 'open':   return reached ? (c.opened_count || 0) / reached : -1;
    case 'click':  return reached ? (c.clicked_count || 0) / reached : -1;
    case 'reply':  return reached ? (c.replied_count || 0) / reached : -1;
    case 'interested': return c.interested_count || 0;
    case 'meeting': return c.meeting_count || 0;
    case 'bounce': return attempted ? (c.bounced_count || 0) / attempted : -1;
    /*
     * -1 for a campaign with nothing credited, so "no deals yet" sorts
     * below a genuine zero rather than tying with it. They are different
     * facts and sorting them together hides the one worth seeing.
     */
    case 'earned': return c.__revenue ? c.__revenue.won_value : -1;
    default:       return new Date(c.created_at || 0).getTime();
  }
}
import toast from 'react-hot-toast';
import type { CampaignWithStats } from '@lemlist/shared';
import { rateReadout, rateBarWidth, formatDate, formatMoney } from '@lemlist/shared';
import { analyticsApi } from '../../api/analytics.api';
import { keepPrevious } from '../../lib/listQuery';
import { Refreshing } from '../../components/ui/Refreshing';
import { downloadCsv, csvDate } from '../../lib/csv';

const STATUS_TABS = [
  { label: 'All',       value: '' },
  { label: 'Draft',     value: 'draft' },
  // A campaign waiting for its start time was only findable under "All".
  { label: 'Scheduled', value: 'scheduled' },
  { label: 'Running',   value: 'running' },
  { label: 'Paused',    value: 'paused' },
  { label: 'Completed', value: 'completed' },
  { label: 'Cancelled', value: 'cancelled' },
];

const FOLDER_COLORS = ['#2F48B8', '#4F6B5C', '#7A6A3F', '#6B3F62', '#3C5560', '#6B3F62', '#9A5748', '#4F6B5C'];

export function CampaignsListPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFolderId, setActiveFolderId] = useState<string | null | 'all'>('all'); // 'all', null = uncategorised, or folder id
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<CampaignFolder | null>(null);
  const [folderAnalyticsId, setFolderAnalyticsId] = useState<string | null>(null);
  const [contextMenuFor, setContextMenuFor] = useState<{ id: string; name: string; x: number; y: number } | null>(null);
  const rowMenu = usePopover(!!contextMenuFor, () => setContextMenuFor(null));
  const [showStartChooser, setShowStartChooser] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [draggingCampaignId, setDraggingCampaignId] = useState<string | null>(null);
  const [dropFolderKey, setDropFolderKey] = useState<string | null>(null);
  const [newFolderParent, setNewFolderParent] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => {
    try { const sv = localStorage.getItem('campaigns.collapsedFolders'); return new Set(sv ? JSON.parse(sv) : []); } catch { return new Set(); }
  });
  const toggleFolderCollapse = (id: string) => setCollapsedFolders((prev) => {
    const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id);
    try { localStorage.setItem('campaigns.collapsedFolders', JSON.stringify([...n])); } catch { /* ignore */ }
    return n;
  });

  const { data: campaignsResp, isLoading, isError: campaignsFailed, error: campaignsError, refetch: refetchCampaigns, isPlaceholderData: stale } = useQuery({
    queryKey: ['campaigns', 'all', statusFilter],
    queryFn: () => campaignsApi.list({ page: 1, limit: 500, status: statusFilter || undefined }),
    // Auto-refresh every 30 s when viewing running campaigns so stats stay live
    refetchInterval: (query) => {
      const campaigns = (query.state.data as any)?.data ?? [];
      const hasRunning = campaigns.some((c: any) => c.status === 'running');
      return hasRunning ? 30_000 : false;
    },
    ...keepPrevious,
  });

  // Independent of `statusFilter` — used only to compute status-tab and
  // folder-rail counts, which must reflect every status even when a single
  // status tab is selected (campaignsResp above is server-filtered to just that status).
  const { data: allStatusesResp } = useQuery({
    queryKey: ['campaigns', 'all-statuses'],
    queryFn: () => campaignsApi.list({ page: 1, limit: 500 }),
  });

  const { data: folders = [] } = useQuery({
    queryKey: ['campaign-folders'],
    queryFn: campaignFoldersApi.list,
  });

  // One click from a list used to be the least-checked way to start a
  // campaign, which made it the most dangerous one. It goes through the
  // same preflight as every other launch now.
  const preflight = useLaunchPreflight();
  const confirmResume = useConfirm();
  const pauseMut   = useMutation({ mutationFn: campaignsApi.pause,  onSuccess: () => { qc.invalidateQueries({ queryKey: ['campaigns'] }); toast.success('Paused'); }, onError: (e: any) => toast.error(e.response?.data?.error || 'Failed to pause') });
  const resumeMut  = useMutation({ mutationFn: campaignsApi.resume, onSuccess: () => { qc.invalidateQueries({ queryKey: ['campaigns'] }); toast.success('Resumed'); }, onError: (e: any) => toast.error(e.response?.data?.error || 'Failed to resume') });
  // Deletes wait behind the undo bar; the row leaves at once. Errors come
  // back through the bar, which puts the row back and says why.
  const deleteMut  = useMutation({ mutationFn: campaignsApi.delete, onSuccess: () => { qc.invalidateQueries({ queryKey: ['campaigns'] }); } });
  const gone = usePendingRemoval();
  const cloneMut   = useMutation({ mutationFn: campaignsApi.clone,  onSuccess: (c) => { qc.invalidateQueries({ queryKey: ['campaigns'] }); toast.success('Cloned'); navigate(`/campaigns/${c.id}`); } });

  const moveMut = useMutation({
    mutationFn: ({ campaignId, folderId }: { campaignId: string; folderId: string | null }) => campaignFoldersApi.moveCampaign(campaignId, folderId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['campaigns'] }); qc.invalidateQueries({ queryKey: ['campaign-folders'] }); toast.success('Moved'); setContextMenuFor(null); },
    onError: () => toast.error('Failed to move'),
  });

  /*
   * What each campaign actually earned.
   *
   * Its own query rather than a field on the campaign list, because it is
   * a join across deals and attribution that the list endpoint has no
   * business doing - and because a failure here must leave the table
   * working. A missing revenue column is a gap; a table that will not
   * render is an outage.
   */
  const { data: revenueRows } = useQuery({
    queryKey: ['analytics', 'revenue'],
    queryFn: analyticsApi.revenue,
    staleTime: 5 * 60_000,
    meta: { silentError: true },
  });
  const revenueById = useMemo(
    () => new Map((revenueRows || []).map((r) => [r.id, r])),
    [revenueRows],
  );

  const allCampaigns: CampaignWithStats[] = useMemo(
    () => ((campaignsResp?.data || []) as any[]).filter((c) => !gone.hidden(c.id)),
    [campaignsResp, gone],
  );
  const allStatusesCampaigns: CampaignWithStats[] = (allStatusesResp?.data || []) as any;

  // Column sorting
  const [sortKey, setSortKey] = useState<SortKey>('created');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    else { setSortKey(key); setSortDir(key === 'name' ? 'asc' : 'desc'); }
  };

  // Filter campaigns by selected folder and search query, then sort
  const visibleCampaigns = useMemo(() => {
    let result = allCampaigns;
    if (activeFolderId !== 'all') {
      result = activeFolderId === null
        ? result.filter((c: any) => !c.folder_id)
        : result.filter((c: any) => c.folder_id === activeFolderId);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((c: any) => c.name?.toLowerCase().includes(q));
    }
    /*
     * Attached rather than looked up per row, so the sort can see it and
     * so the table is not doing a find() per campaign per render.
     */
    result = result.map((c: any) => ({ ...c, __revenue: revenueById.get(c.id) ?? null }));

    const dir = sortDir === 'desc' ? -1 : 1;
    return [...result].sort((a: any, b: any) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      if (typeof av === 'string' && typeof bv === 'string') return av.localeCompare(bv) * dir;
      return ((av as number) - (bv as number)) * dir;
    });
  }, [allCampaigns, activeFolderId, searchQuery, sortKey, sortDir, revenueById]);

  const activeFolder = folders.find((f) => f.id === activeFolderId);

  // Drag a campaign onto a folder row to move it (mirrors the Contacts DnD)
  const folderDropProps = (key: string, folderId: string | null) => ({
    dropActive: dropFolderKey === key && !!draggingCampaignId,
    onDragOver: (e: React.DragEvent) => { if (draggingCampaignId) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDropFolderKey(key); } },
    onDragLeave: () => setDropFolderKey((k) => (k === key ? null : k)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('text/plain') || draggingCampaignId;
      if (id) moveMut.mutate({ campaignId: id, folderId });
      setDropFolderKey(null); setDraggingCampaignId(null);
    },
  });

  // Aggregate stats for current view
  const aggregateStats = useMemo(() => {
    const totals = { sent: 0, reached: 0, attempted: 0, opened: 0, clicked: 0, replied: 0, bounced: 0, interested: 0, meetings: 0, unavailable: 0 };
    for (const c of visibleCampaigns as any[]) {
      if (c.stats_unavailable) totals.unavailable++;
      totals.reached   += reachedOf(c);
      totals.attempted += attemptedOf(c);
      totals.sent     += c.sent_count    || 0;
      totals.opened   += c.opened_count  || 0;
      totals.clicked  += c.clicked_count || 0;
      totals.replied  += c.replied_count || 0;
      totals.bounced  += c.bounced_count || 0;
      totals.interested += c.interested_count || 0;
      totals.meetings += c.meeting_count || 0;
    }
    return totals;
  }, [visibleCampaigns]);

  // Folder-scoped (but status-agnostic) view, so the tab/rail counts below
  // reflect every status even while a single status tab is selected.
  const folderScopedCampaigns = useMemo(() => {
    let result = allStatusesCampaigns;
    if (activeFolderId !== 'all') {
      result = activeFolderId === null
        ? result.filter((c: any) => !c.folder_id)
        : result.filter((c: any) => c.folder_id === activeFolderId);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((c: any) => c.name?.toLowerCase().includes(q));
    }
    return result;
  }, [allStatusesCampaigns, activeFolderId, searchQuery]);

  const uncategorisedCount = allStatusesCampaigns.filter((c: any) => !c.folder_id).length;

  // The people reached: what every rate below is over.
  const sentTotal = aggregateStats.reached || 0;
  // Same rule across the whole account: a rate only gets to be a rate once
  // it has enough behind it to be one.
  const openAgg   = rateReadout(aggregateStats.opened,  sentTotal, 'opens');
  const clickAgg  = rateReadout(aggregateStats.clicked, sentTotal, 'clicks');
  const replyAgg  = rateReadout(aggregateStats.replied, sentTotal, 'replies');
  const bounceAgg = rateReadout(aggregateStats.bounced, aggregateStats.attempted, 'bounces');

  const statusTabs = STATUS_TABS.map((t) => ({
    value: t.value,
    label: t.label,
    count: t.value === ''
      ? folderScopedCampaigns.length
      : folderScopedCampaigns.filter((c: any) => c.status === t.value).length,
  }))
    // An empty status is noise ("Scheduled 0, Cancelled 0"); the one you are
    // on stays, so the filter never vanishes from under you.
    .filter((t) => t.value === '' || t.count > 0 || t.value === statusFilter);

  return (
    <div onClick={() => setContextMenuFor(null)}>
      {/* ── Page header — full bleed, decorated ── */}
      <PageHeader
        decorate
        leading={
          activeFolder ? (
            <span
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)]"
              style={{ background: `${activeFolder.color}14` }}
            >
              <FolderOpen className="h-4 w-4" style={{ color: activeFolder.color }} />
            </span>
          ) : undefined
        }
        title={
          activeFolderId === 'all' ? 'All campaigns'
            : activeFolderId === null ? 'Uncategorised'
            : activeFolder?.name || 'Campaigns'
        }
        description={
          activeFolderId === 'all'
            ? 'Every outbound sequence across your workspace.'
            : activeFolderId === null
              ? 'Campaigns not yet assigned to a folder.'
              : `${visibleCampaigns.length} campaign${visibleCampaigns.length === 1 ? '' : 's'} in this folder.`
        }
        /* The totals are the ledger right below; repeating them here
           said the same three numbers twice in one glance. */
        meta={sentTotal > 0 ? undefined : (
          <span>{visibleCampaigns.length} campaign{visibleCampaigns.length === 1 ? '' : 's'}</span>
        )}
        actions={
          <>
            {activeFolderId && activeFolderId !== 'all' && activeFolderId !== null && (
              <Button variant="secondary" onClick={() => setFolderAnalyticsId(activeFolderId)}>
                Folder analytics
              </Button>
            )}
            {visibleCampaigns.length > 0 && (
              <Button
                variant="secondary"
                title="Download the campaigns shown, with their figures, as a CSV file"
                onClick={() => downloadCsv(
                  `campaigns-${csvDate()}.csv`,
                  ['Campaign', 'Status', 'Created', 'Contacts', 'Sent', 'People reached', 'Opened', 'Open rate (%)', 'Clicked', 'Click rate (%)', 'Replied', 'Reply rate (%)', 'Bounced', 'Bounce rate (%)', 'Unsubscribed'],
                  // The rows as the table has them: the same folder, status and figures.
                  visibleCampaigns.map((c) => c.stats_unavailable
                    ? [c.name, c.status, String(c.created_at || '').slice(0, 10)]
                    : [
                      c.name, c.status, String(c.created_at || '').slice(0, 10), c.contacts_count, c.sent_count, c.contacts_reached ?? '',
                      c.opened_count, c.open_rate, c.clicked_count, c.click_rate, c.replied_count, c.reply_rate,
                      c.bounced_count, c.bounce_rate, c.unsubscribed_contacts,
                    ]),
                )}
              >
                Export
              </Button>
            )}
            {/* Same size as every other list page's header buttons. */}
            <Button onClick={() => setShowStartChooser(true)}>
              New campaign
            </Button>
          </>
        }
      />

      {/* ── Aggregate metrics strip ── */}
      {aggregateStats.unavailable > 0 && (
        <p className="mb-3 text-body text-[var(--text-secondary)]" role="status" data-stats-unavailable>
          Stats unavailable right now for {aggregateStats.unavailable === visibleCampaigns.length ? 'these campaigns' : `${aggregateStats.unavailable} of these campaigns`}. The figures shown are not zeros - they could not be loaded.
        </p>
      )}
      {sentTotal > 0 && (
        /* One ledger, not five cards: the figures are one account of the
           same sends, so they share a sheet and a baseline. */
        <>
        {/* Led by what came of the sends - replies, yeses, meetings - with
            opens and clicks underneath and marked as estimates, since Apple
            Mail opens every message it fetches. */}
        <div className="fact-strip mb-2 grid-cols-2 sm:grid-cols-4">
          <MetricChip icon={Send}              label="Sent"       value={aggregateStats.sent}       tone="indigo" />
          <MetricChip icon={MessageSquare}     label="Replies"    value={aggregateStats.replied}    tone="emerald" readout={replyAgg} />
          <MetricChip icon={MessageSquare}     label="Interested" value={aggregateStats.interested} tone="emerald" />
          <MetricChip icon={MessageSquare}     label="Meetings"   value={aggregateStats.meetings}   tone="emerald" />
        </div>
        <p className="mb-5 flex flex-wrap gap-x-4 gap-y-1 text-caption text-[var(--text-tertiary)]">
          <span title={openAgg.hint}>Opens (est.) <span className="tabular font-medium text-[var(--text-secondary)]">{aggregateStats.opened.toLocaleString()}</span>{openAgg.isRate && <> · {openAgg.label}</>}</span>
          <span title={clickAgg.hint}>Clicks <span className="tabular font-medium text-[var(--text-secondary)]">{aggregateStats.clicked.toLocaleString()}</span>{clickAgg.isRate && <> · {clickAgg.label}</>}</span>
          <span title={bounceAgg.hint}>Bounces <span className="tabular font-medium text-[var(--text-secondary)]">{aggregateStats.bounced.toLocaleString()}</span>{bounceAgg.isRate && <> · {bounceAgg.label}</>}</span>
        </p>
        </>
      )}

      {/* ── Two-column body: folder rail + content ── */}
      <div className="grid grid-cols-1 md:grid-cols-[200px,1fr] gap-3">
        {/* Folder rail. Not on a phone, where it would sit above the list
            and push every campaign below the fold. */}
        <div className="hidden md:block self-start sticky top-[calc(var(--chrome-h,56px)+8px)] max-h-[calc(100vh-var(--chrome-h,56px)-16px)] overflow-y-auto">
          <div className="px-2 pt-1 pb-1.5 flex items-center justify-between">
            <span className="text-micro font-semibold text-[var(--text-tertiary)]">Folders</span>
            <button
              onClick={() => { setEditingFolder(null); setNewFolderParent(null); setFolderModalOpen(true); }}
              title="New folder"
              aria-label="New folder"
              className="icon-btn h-6 w-6"
            >
              <FolderPlus className="h-3 w-3" />
            </button>
          </div>

          <FolderRow
            label="All"
            icon={Layers}
            count={allStatusesCampaigns.length}
            active={activeFolderId === 'all'}
            onClick={() => setActiveFolderId('all')}
            color="#2F48B8"
          />
          <FolderRow
            label="Uncategorised"
            icon={Folder}
            count={uncategorisedCount}
            active={activeFolderId === null}
            onClick={() => setActiveFolderId(null)}
            color="#8E8E88"
            {...folderDropProps('uncat', null)}
          />
          {folders.length > 0 && (
            <div className="my-1 mx-2 h-px bg-[var(--border-subtle)]" />
          )}
          {folders.filter((f) => !f.parent_id).map((f) => {
            const children = folders.filter((c) => c.parent_id === f.id);
            const isOpen = !collapsedFolders.has(f.id);
            return (
              <div key={f.id}>
                <FolderRow
                  label={f.name}
                  icon={activeFolderId === f.id ? FolderOpen : Folder}
                  count={f.campaign_count}
                  active={activeFolderId === f.id}
                  onClick={() => setActiveFolderId(f.id)}
                  onEdit={() => { setNewFolderParent(null); setEditingFolder(f); setFolderModalOpen(true); }}
                  onAnalytics={() => setFolderAnalyticsId(f.id)}
                  onAddSub={() => { setEditingFolder(null); setNewFolderParent(f.id); setFolderModalOpen(true); }}
                  color={f.color}
                  collapsible={children.length > 0}
                  collapsed={!isOpen}
                  onToggleCollapse={() => toggleFolderCollapse(f.id)}
                  {...folderDropProps(f.id, f.id)}
                />
                {isOpen && children.map((c) => (
                  <FolderRow
                    key={c.id}
                    indent
                    label={c.name}
                    icon={activeFolderId === c.id ? FolderOpen : Folder}
                    count={c.campaign_count}
                    active={activeFolderId === c.id}
                    onClick={() => setActiveFolderId(c.id)}
                    onEdit={() => { setNewFolderParent(null); setEditingFolder(c); setFolderModalOpen(true); }}
                    onAnalytics={() => setFolderAnalyticsId(c.id)}
                    color={c.color}
                    {...folderDropProps(c.id, c.id)}
                  />
                ))}
              </div>
            );
          })}
        </div>

        {/* Main column */}
        <div className="min-w-0">
          {/* Status tabs, then the search in a toolbar above the list - the
              same place it sits on Leads, Contacts, Deals and Companies. */}
          <div className="border-b border-[var(--border-subtle)] mb-3 pb-px">
            <div className="min-w-0 max-w-full overflow-x-auto scrollbar-none">
              <PageTabs tabs={statusTabs} value={statusFilter} onChange={setStatusFilter} />
            </div>
          </div>
          <div className="mb-3 flex items-center gap-2">
            <SearchInput value={searchQuery} onChange={setSearchQuery} placeholder="Search campaigns…" className="w-full sm:w-64" />
          </div>

          {/* List */}
          <Refreshing active={stale}>
            {isLoading ? (
              <div className="panel overflow-hidden">
                {Array.from({ length: 7 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-4 px-4 py-[15px] border-b border-[var(--border-subtle)] last:border-0">
                    <Skeleton className="h-2 w-2 rounded-full" />
                    <div className="flex-1 space-y-1.5">
                      <Skeleton className="h-3.5 w-1/3" />
                      <Skeleton className="h-2.5 w-1/2" />
                    </div>
                    <Skeleton className="h-3 w-10" />
                    <Skeleton className="h-3 w-10" />
                    <Skeleton className="h-3 w-10" />
                    <Skeleton className="h-1.5 w-28 rounded-full" />
                  </div>
                ))}
              </div>
            ) : campaignsFailed && !campaignsResp ? (
              <InlineError error={campaignsError} onRetry={() => refetchCampaigns()} />
            ) : visibleCampaigns.length === 0 && (searchQuery.trim() || statusFilter) ? (
              <div className="panel p-10">
                <EmptyState
                  icon={Megaphone}
                  title="No campaigns match"
                  description={searchQuery.trim() ? `Nothing here matches \u201c${searchQuery.trim()}\u201d.` : 'No campaigns have this status right now.'}
                  actionLabel="Clear filters"
                  onAction={() => { setSearchQuery(''); setStatusFilter(''); }}
                />
              </div>
            ) : visibleCampaigns.length === 0 ? (
              <div className="panel p-10">
                <EmptyState
                  icon={Megaphone}
                  title={activeFolderId === 'all' ? 'No campaigns yet' : 'This folder is empty'}
                  description={activeFolderId === 'all' ? 'Build your first outbound sequence and start reaching prospects.' : 'Move campaigns into this folder or create a new one.'}
                  actionLabel="New campaign"
                  onAction={() => setShowStartChooser(true)}
                />
              </div>
            ) : (
              <>
              {/* On a phone, one card per campaign - name, status, reply rate,
                  sent - instead of a ten-column table showing two of them. */}
              <ul className="sm:hidden space-y-2" aria-label="Campaigns">
                {visibleCampaigns.map((c: any) => {
                  const reply = rateReadout(c.replied_count, reachedOf(c), 'replies');
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => navigate(`/campaigns/${c.id}`)}
                        className="panel w-full p-3.5 text-left hover:bg-[var(--bg-hover)] transition-colors"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="min-w-0 flex-1 truncate text-strong font-semibold text-[var(--text-primary)]">{c.name}</span>
                          <StatusBadge status={c.status} type="campaign" />
                        </div>
                        <div className="mt-2.5 grid grid-cols-3 gap-2 text-caption text-[var(--text-tertiary)]">
                          <span>Sent<span className="block text-strong font-semibold tabular text-[var(--text-primary)]">{c.stats_unavailable ? '—' : (c.sent_count || 0).toLocaleString()}</span></span>
                          <span title={reply.hint}>Replies<span className="block text-strong font-semibold tabular text-[var(--text-primary)]">{c.stats_unavailable ? '—' : reply.label}</span></span>
                          <span>Interested<span className="block text-strong font-semibold tabular text-[var(--text-primary)]">{(c.interested_count || 0).toLocaleString()}</span></span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="panel overflow-hidden hidden sm:block">
                <div className="overflow-x-auto">
                  {/* The grid's own minimum is 192 + 60 + 60 + 64 + 64 + 72 + 60 + 72
                        + 96 + 80 plus nine 10px gaps = 910px. Anything smaller here
                        and the columns overlap instead of scrolling, which is how a
                        table loses a column silently on a laptop. */}
                  <div className="min-w-[910px]">
                    {/* Column header — click to sort */}
                    <div className={cn(ROW_GRID, 'px-4 h-10 border-b border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-muted)_40%,transparent)]')}>
                      {([
                        { key: 'name' as SortKey,   label: 'Campaign', right: false },
                        { key: 'sent' as SortKey,   label: 'Sent',     right: true },
                        // Outcomes first. Opens come last and are marked as an
                        // estimate: Apple Mail opens every message it fetches.
                        { key: 'reply' as SortKey,  label: 'Reply',    right: true },
                        { key: 'interested' as SortKey, label: 'Interested', right: true },
                        { key: 'meeting' as SortKey, label: 'Meetings', right: true },
                        { key: 'open' as SortKey,   label: 'Open est.', right: true },
                        { key: 'bounce' as SortKey, label: 'Bounce',   right: true },
                        { key: 'earned' as SortKey, label: 'Earned',   right: true },
                      ]).map((col) => (
                        <button
                          key={col.key}
                          onClick={() => toggleSort(col.key)}
                          className={cn(
                            'group/sort inline-flex min-h-6 items-center gap-1 whitespace-nowrap text-caption font-medium transition-colors select-none',
                            col.right && 'justify-end',
                            sortKey === col.key ? 'text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]'
                          )}
                        >
                          {col.label}
                          {sortKey === col.key
                            ? (sortDir === 'desc' ? <ChevronDown className="h-3 w-3 text-[var(--indigo-text)]" /> : <ChevronUp className="h-3 w-3 text-[var(--indigo-text)]" />)
                            : <ChevronsUpDown className="h-3 w-3 opacity-0 group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60 transition-opacity" />}
                        </button>
                      ))}
                      <span className="text-caption font-medium text-[var(--text-tertiary)]">Pipeline</span>
                      <span />
                    </div>
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {visibleCampaigns.map((campaign: any) => (
                        <div key={campaign.id}>
                          <CampaignRow
                            campaign={campaign}
                            revenue={campaign.__revenue}
                            expanded={expandedId === campaign.id}
                            onToggleSnapshot={() => setExpandedId((id) => (id === campaign.id ? null : campaign.id))}
                            onOpen={() => navigate(`/campaigns/${campaign.id}`)}
                            onLaunch={() => preflight.launch(campaign.id, campaign.name)}
                            onPause={()  => pauseMut.mutate(campaign.id)}
                            onResume={() => {
                              const ask = resumeConfirmFor(campaign);
                              if (ask) confirmResume(ask, () => resumeMut.mutate(campaign.id));
                              else resumeMut.mutate(campaign.id);
                            }}
                            launchBusy={preflight.isLaunching(campaign.id)}
                            pauseBusy={pauseMut.isPending && pauseMut.variables === campaign.id}
                            resumeBusy={resumeMut.isPending && resumeMut.variables === campaign.id}
                            // Only a draft opens the builder. A launched one opens on its
                            // sequence, where the wording can still be fixed - it used to
                            // open the builder, which bounced straight back with an error.
                            onEdit={()   => navigate(campaign.status === 'draft' ? `/campaigns/${campaign.id}/edit` : `/campaigns/${campaign.id}?tab=sequence`)}
                            // A right-click anywhere on the row, or the row's "more" button - which is
                            // the way in from a keyboard, and hangs the menu off itself when it reports
                            // no pointer position.
                            onContextMenu={(e: React.MouseEvent<HTMLElement>) => {
                              e.preventDefault();
                              const from = e.currentTarget;
                              const byKeyboard = e.clientX === 0 && e.clientY === 0;
                              const r = from.getBoundingClientRect();
                              if (from instanceof HTMLButtonElement) rowMenu.returnFocusTo.current = from;
                              setContextMenuFor({ id: campaign.id, name: campaign.name, x: byKeyboard ? r.left : e.clientX, y: byKeyboard ? r.bottom : e.clientY });
                            }}
                            menuOpen={contextMenuFor?.id === campaign.id}
                            menuId={rowMenu.panelProps.id}
                            dragging={draggingCampaignId === campaign.id}
                            onDragStart={() => setDraggingCampaignId(campaign.id)}
                            onDragEnd={() => { setDraggingCampaignId(null); setDropFolderKey(null); }}
                          />
                          {expandedId === campaign.id && (
                            <CampaignSnapshot campaign={campaign} onOpenReport={() => navigate(`/campaigns/${campaign.id}`)} />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
              </>
            )}
          </Refreshing>
        </div>
      </div>

      {/* Context menu — portaled to body so it can never be offset by an
          ancestor transform, and clamped to stay fully on-screen */}
      {contextMenuFor && createPortal(
        <>
          <div className="fixed inset-0 z-[60]" aria-hidden onClick={() => setContextMenuFor(null)} />
          <div
            {...rowMenu.panelProps}
            role="group"
            aria-label={`Actions for ${contextMenuFor.name}`}
            className="fixed z-[61] bg-[var(--bg-surface)] border border-[var(--border-default)] rounded-lg shadow-xl py-1 min-w-[200px] max-h-[80vh] overflow-y-auto animate-fade-in"
            style={{
              top: Math.max(8, Math.min(contextMenuFor.y, window.innerHeight - 320)),
              left: Math.max(8, Math.min(contextMenuFor.x, window.innerWidth - 224)),
            }}
            onClick={(e) => e.stopPropagation()}
          >
          <div className="px-3 py-1.5 text-micro text-[var(--text-tertiary)] border-b border-[var(--border-subtle)]">
            Move to folder
          </div>
          <button
            onClick={() => moveMut.mutate({ campaignId: contextMenuFor.id, folderId: null })}
            className="w-full text-left px-3 py-2 text-strong text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] flex items-center gap-2"
          >
            <Folder className="h-3.5 w-3.5" /> Uncategorised
          </button>
          {folders.map((f) => (
            <button
              key={f.id}
              onClick={() => moveMut.mutate({ campaignId: contextMenuFor.id, folderId: f.id })}
              className="w-full text-left px-3 py-2 text-strong text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] flex items-center gap-2"
            >
              <Folder className="h-3.5 w-3.5" style={{ color: f.color }} /> {f.name}
            </button>
          ))}
          <div className="border-t border-[var(--border-subtle)] my-1" />
          <button
            onClick={() => { cloneMut.mutate(contextMenuFor.id); setContextMenuFor(null); }}
            className="w-full text-left px-3 py-2 text-strong text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] flex items-center gap-2"
          >
            <Copy className="h-3.5 w-3.5" /> Duplicate
          </button>
          <button
            onClick={() => {
              const { id, name } = contextMenuFor;
              setContextMenuFor(null);
              gone.remove(id, `Deleted "${name}"`, () => deleteMut.mutateAsync(id));
            }}
            className="w-full text-left px-3 py-2 text-strong text-red-600 dark:text-red-400 hover:bg-red-500/10 flex items-center gap-2"
          >
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
          </div>
        </>,
        document.body
      )}

      {/* Folder modal */}
      {folderModalOpen && (
        <FolderModal
          initial={editingFolder}
          parentId={newFolderParent}
          parentName={newFolderParent ? folders.find((f) => f.id === newFolderParent)?.name : undefined}
          onClose={() => { setFolderModalOpen(false); setEditingFolder(null); setNewFolderParent(null); }}
        />
      )}

      {/* Folder analytics modal */}
      {folderAnalyticsId && (
        <FolderAnalyticsModal folderId={folderAnalyticsId} onClose={() => setFolderAnalyticsId(null)} />
      )}

      {/* Start-a-campaign chooser: from scratch or straight from a template */}
      {showStartChooser && (
        <StartCampaignModal onClose={() => setShowStartChooser(false)} />
      )}

      {/* Shown only when the server refuses a launch, which it does with the
          reasons attached. */}
      {preflight.dialog}
    </div>
  );
}

/* ─── Sub-components ───────────────────────────────────────────── */

function FolderRow({ label, icon: Icon, count, active, onClick, onEdit, onAnalytics, onAddSub, color, indent, collapsible, collapsed, onToggleCollapse, dropActive, onDragOver, onDragLeave, onDrop }: {
  label: string;
  icon: any;
  count: number;
  active: boolean;
  onClick: () => void;
  onEdit?: () => void;
  onAnalytics?: () => void;
  onAddSub?: () => void;
  color: string;
  indent?: boolean;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  dropActive?: boolean;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
}) {
  return (
    <div
      className={cn('group relative rounded-md transition-shadow', dropActive && 'ring-1 ring-[var(--indigo)] bg-[var(--indigo-subtle)]')}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button
        onClick={onClick}
        className={cn(
          'w-full flex items-center gap-2 px-2 h-7 rounded-md text-body text-left transition-colors',
          indent && 'pl-6',
          active
            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-[var(--hairline)] dark:bg-[var(--bg-active)]'
            : 'text-[var(--text-secondary)] hover:bg-[color:color-mix(in_srgb,var(--bg-surface)_60%,transparent)] hover:text-[var(--text-primary)]'
        )}
      >
        {!indent ? <span className="w-3 flex-shrink-0" /> : null}
        <span className="h-2 w-2 rounded-full flex-shrink-0" style={{ background: color }} />
        <Icon className="h-3 w-3 flex-shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
        <span className="flex-1 truncate">{label}</span>
        <span className="text-micro text-[var(--text-tertiary)] tabular">{count}</span>
      </button>
      {/* A sibling of the row button, not a child: a button inside a button
          is invalid and a screen reader cannot reach the inner one. */}
      {collapsible && (
        <button
          type="button"
          onClick={() => onToggleCollapse?.()}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${label}`}
          className="absolute left-0.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
        >
          <ChevronRight className={cn('h-3 w-3 text-[var(--text-tertiary)] transition-transform', !collapsed && 'rotate-90')} />
        </button>
      )}
      {(onEdit || onAnalytics || onAddSub) && (
        <div className="absolute right-1 top-1/2 -translate-y-1/2 hidden group-hover:flex group-focus-within:flex items-center gap-px bg-[var(--bg-surface)] rounded shadow-[0_0_0_1px_var(--border-subtle)] px-0.5">
          {onAddSub && (
            <button onClick={(e) => { e.stopPropagation(); onAddSub(); }} title="New sub-folder" aria-label={`New sub-folder in ${label}`} className="inline-flex min-h-6 min-w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]">
              <FolderPlus className="h-3 w-3 text-[var(--text-tertiary)] hover:text-[var(--indigo-text)]" />
            </button>
          )}
          {onAnalytics && (
            <button onClick={(e) => { e.stopPropagation(); onAnalytics(); }} title="Folder analytics" aria-label={`Analytics for ${label}`} className="inline-flex min-h-6 min-w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]">
              <BarChart3 className="h-3 w-3 text-[var(--text-tertiary)] hover:text-[var(--indigo-text)]" />
            </button>
          )}
          {onEdit && (
            <button onClick={(e) => { e.stopPropagation(); onEdit(); }} title="Edit folder" aria-label={`Edit ${label}`} className="inline-flex min-h-6 min-w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]">
              <Pencil className="h-3 w-3 text-[var(--text-tertiary)] hover:text-[var(--indigo-text)]" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function MetricChip({ label, value, readout }: {
  icon: any; label: string; value: number; readout?: ReturnType<typeof rateReadout>; tone?: string;
}) {
  return (
    <div className="px-5 py-4" title={readout?.hint}>
      <div className="text-body font-medium text-[var(--text-tertiary)]">{label}</div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="text-hero font-medium text-[var(--text-primary)] tabular tracking-[-0.025em] leading-none">
          {value.toLocaleString()}
        </span>
        {/* The count is always true. The rate beside it only appears once
            it is, and the cell is not empty without it. */}
        {readout?.isRate && (
          <span className="text-body tabular font-medium text-[var(--text-secondary)]">{readout.label}</span>
        )}
      </div>
    </div>
  );
}

const STATUS_DOT: Record<string, string> = {
  draft: 'bg-slate-400',
  running: 'bg-emerald-500 animate-pulse',
  paused: 'bg-amber-500',
  completed: 'bg-indigo-500',
  cancelled: 'bg-rose-500',
  scheduled: 'bg-blue-500',
};

function CampaignRow({ campaign, revenue, expanded, onToggleSnapshot, onOpen, onLaunch, onPause, onResume, onEdit, onContextMenu, menuOpen, menuId, dragging, onDragStart, onDragEnd, launchBusy, pauseBusy, resumeBusy }: any) {
  const sentEmails = campaign.sent_count || 0;
  // Rates are over the people reached; progress is people reached of people enrolled
  // (counting every email over the audience passed 100% at step two).
  const total = reachedOf(campaign);
  const totalContacts = campaign.contacts_count || campaign.total_contacts || 0;
  const pipelinePct = totalContacts ? Math.min((total / totalContacts) * 100, 100) : 0;
  const bounced   = campaign.bounced_count || 0;
  const unavailable = !!campaign.stats_unavailable;
  /*
   * Each rate carries what it was computed from. "16.7%" off twelve sends
   * is two replies, and in this table it sat in the same weight and the
   * same tabular figures as 16.7% off twelve thousand - and got sorted
   * against it. Below the sample it can carry, the cell shows the counts
   * instead, which are the same width and cannot be read as a trend.
   */
  const openR   = rateReadout(campaign.opened_count,  total, 'opens');
  const clickR  = rateReadout(campaign.clicked_count, total, 'clicks');
  const replyR  = rateReadout(campaign.replied_count, total, 'replies');
  const bounceR = rateReadout(bounced, attemptedOf(campaign), 'bounces');

  const metric = (v: string, strong = false, warn = false) => (
    <span className={cn(
      'text-strong tabular text-right',
      warn ? 'font-semibold text-rose-600 dark:text-rose-400' : strong ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-secondary)]'
    )}>{v}</span>
  );

  /* Rate cell with a micro-bar — length makes the table scannable at a glance.
     `cap` is the rate treated as a "full" bar (60% open ≈ great, 15% reply ≈ great). */
  const rateCell = (r: ReturnType<typeof rateReadout>, cap: number, strong = false, warnAbove?: number) => {
    // A warning is a judgement, and one cannot be made on a sample too
    // small to support the rate it would be made from.
    const warn = r.isRate && warnAbove != null && (r.rate ?? 0) * 100 > warnAbove;
    const width = rateBarWidth(r, cap / 100);
    return (
      <div className="text-right min-w-0" title={r.hint}>
        <span className={cn(
          'tabular',
          r.isRate ? 'text-strong' : 'text-body text-[var(--text-tertiary)]',
          r.isRate && (warn ? 'font-semibold text-rose-600 dark:text-rose-400' : strong ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-secondary)]'),
        )} data-rate-cell>{r.label}</span>
        {/* One bar, under the reply rate only - the figure the row is
            judged by. A bar under every rate turned five numbers into
            five charts and made none of them easier to read. No bar below
            the sample either: a short bar reads as "doing badly" where
            the truth is "we do not know yet". */}
        {width != null && (strong ? (
          <div className="mt-1 h-[3px] max-w-[72px] rounded-full bg-[var(--bg-elevated)] overflow-hidden ml-auto">
            <div
              className="h-full rounded-full transition-all duration-500 ml-auto"
              style={{ width: `${width}%`, background: 'var(--indigo)' }}
            />
          </div>
        ) : null)}
      </div>
    );
  };

  return (
    <div
      onClick={onOpen}
      onContextMenu={onContextMenu}
      draggable
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', campaign.id); e.dataTransfer.effectAllowed = 'move'; onDragStart?.(); }}
      onDragEnd={onDragEnd}
      title="Drag to a folder to move this campaign"
      className={cn(ROW_GRID, 'group px-4 py-3.5 cursor-pointer hover:bg-[var(--bg-hover)] transition-colors', dragging && 'opacity-50')}
    >
      {/* Identity */}
      <div className="min-w-0 flex items-center gap-2.5">
        <div className="min-w-0">
          {/* The name has the line to itself. With the status badge and a red
              bounce count beside it, a 250px column showed "Q3 Fintech o…" -
              and the count flagged a healthy 1.3% as an alarm while the
              Bounce column two inches away already said it properly. */}
          {/* The row opens on a mouse click anywhere; the name is the
              keyboard path to the same place. */}
          <h2 className="text-strong font-semibold text-[var(--text-primary)] truncate tracking-[-0.005em]">
            <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(); }} className="max-w-full truncate rounded text-left">
              {campaign.name}
            </button>
          </h2>
          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-caption text-[var(--text-tertiary)]">
            <StatusBadge status={campaign.status} type="campaign" />
            <span className="min-w-0 truncate">
              {campaign.steps_count || 0} steps · {totalContacts.toLocaleString()} contacts · <span title={formatDate(campaign.created_at)}>{formatRelativeTime(campaign.created_at)}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Metrics */}
      {unavailable ? (
        <>
          {/* A failed lookup, said as one - not five zeros. */}
          <span className="text-caption text-right text-[var(--text-tertiary)]" title="The figures could not be loaded" data-stats-unavailable>Stats unavailable</span>
          <span /><span /><span /><span /><span />
        </>
      ) : (
        <>
          {metric(sentEmails ? sentEmails.toLocaleString() : '—', true)}
          {rateCell(replyR, 15, true)}
          {metric(campaign.interested_count ? Number(campaign.interested_count).toLocaleString() : '—', !!campaign.interested_count)}
          {metric(campaign.meeting_count ? Number(campaign.meeting_count).toLocaleString() : '—', !!campaign.meeting_count)}
          {rateCell(openR, 60)}
          {rateCell(bounceR, 10, false, 3)}
        </>
      )}
      {/*
        * What it actually earned. A dash rather than a zero when nothing
        * is attributed: "no deals credited yet" and "this campaign earns
        * nothing" are different claims, and a bare 0 makes the first read
        * as the second.
        */}
      <div className="text-right min-w-0" title={revenue ? `${revenue.won} won, ${revenue.open} still open` : 'No deals credited to this campaign yet'}>
        <span className={cn('text-strong tabular', revenue && revenue.won_value > 0
          ? 'font-semibold text-emerald-600 dark:text-emerald-400'
          : 'text-caption text-[var(--text-tertiary)]')} data-earned-cell>
          {revenue && revenue.won_value > 0 ? fmtMoney(revenue.won_value) : '\u2014'}
        </span>
      </div>

      {/* Pipeline */}
      <div className="min-w-0">
        <div className="h-1.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
          <div className="h-full rounded-full bg-[var(--indigo)] transition-all duration-500" style={{ width: `${pipelinePct}%` }} />
        </div>
        <div className="text-micro tabular text-[var(--text-tertiary)] mt-1 truncate flex items-center gap-1">
          {unavailable ? 'Stats unavailable' : <>{total.toLocaleString()} / {totalContacts.toLocaleString()} reached</>}
          {campaign.status === 'running' && (campaign.active_contacts ?? 0) > 0 && (
            <span
              className="inline-flex items-center gap-0.5 text-micro font-semibold text-emerald-600 dark:text-emerald-400 flex-shrink-0"
              title={`${campaign.active_contacts} contact${campaign.active_contacts === 1 ? '' : 's'} still in sequence`}
            >
              <span className="h-1 w-1 rounded-full bg-emerald-500 animate-pulse inline-block" />
              {campaign.active_contacts}
            </span>
          )}
        </div>
      </div>

      {/* Actions - there when the row is pointed at or focused, so twenty
          rows are not twenty rows of icons. On a touch screen, always. */}
      <div
        className={cn(
          'flex items-center justify-end transition-opacity [@media(hover:hover)]:focus-within:opacity-100',
          !expanded && '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100',
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onToggleSnapshot}
          title={expanded ? 'Hide snapshot' : 'Show snapshot'}
          aria-label={expanded ? 'Hide snapshot' : 'Show snapshot'}
          aria-expanded={!!expanded}
          className={cn('icon-btn h-6 w-6 shrink-0 transition-transform', expanded ? '!text-[var(--text-primary)] !bg-[var(--bg-active)] rotate-180' : '')}
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
        {campaign.status === 'draft' && (
          <button onClick={onLaunch} disabled={launchBusy} title="Launch" aria-label={`Launch ${campaign.name}`} className="icon-btn h-6 w-6 shrink-0 !text-[var(--indigo-text)] hover:!bg-[var(--indigo-subtle)] disabled:opacity-50 disabled:pointer-events-none"><Play className="h-3.5 w-3.5" /></button>
        )}
        {(campaign.status === 'running' || campaign.status === 'scheduled') && (
          <button onClick={onPause} disabled={pauseBusy} title={campaign.status === 'scheduled' ? 'Hold — do not start yet' : 'Pause'} aria-label={campaign.status === 'scheduled' ? `Hold ${campaign.name}` : `Pause ${campaign.name}`} className="icon-btn h-6 w-6 shrink-0 disabled:opacity-50 disabled:pointer-events-none"><Pause className="h-3.5 w-3.5" /></button>
        )}
        {campaign.status === 'paused' && (
          <button onClick={onResume} disabled={resumeBusy} title={campaign.paused_reason ? `Resume. ${campaign.paused_reason}` : 'Resume'} aria-label={`Resume ${campaign.name}`} className="icon-btn h-6 w-6 shrink-0 !text-[var(--indigo-text)] hover:!bg-[var(--indigo-subtle)] disabled:opacity-50 disabled:pointer-events-none"><Play className="h-3.5 w-3.5" /></button>
        )}
        <button onClick={onEdit} title="Edit" aria-label={`Edit ${campaign.name}`} className="icon-btn h-6 w-6 shrink-0"><Pencil className="h-3.5 w-3.5" /></button>
        <button onClick={(e) => { e.stopPropagation(); onContextMenu(e); }} title="More" aria-label={`More actions for ${campaign.name}`} aria-haspopup="true" aria-expanded={!!menuOpen} aria-controls={menuOpen ? menuId : undefined} className="icon-btn h-6 w-6 shrink-0"><MoreVertical className="h-3.5 w-3.5" /></button>
      </div>
    </div>
  );
}

/* ─── Per-campaign snapshot (expandable insights) ───────────────── */

const DAY_SHORT: Record<string, string> = {
  monday: 'M', tuesday: 'T', wednesday: 'W', thursday: 'T', friday: 'F', saturday: 'S', sunday: 'S',
};
const DAY_ORDER = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

function FunnelRow({ icon: Icon, label, value, pct, tone }: {
  icon: any; label: string; value: number; pct: number; tone: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex items-center gap-1.5 w-[88px] flex-shrink-0">
        <Icon className="h-3.5 w-3.5" strokeWidth={2} style={{ color: tone }} />
        <span className="text-caption font-medium text-[var(--text-secondary)]">{label}</span>
      </div>
      <div className="flex-1 h-2 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
        <div className="h-full rounded-full transition-all duration-500" style={{ width: `${Math.max(pct, value > 0 ? 2 : 0)}%`, background: tone }} />
      </div>
      <div className="w-[112px] flex-shrink-0 text-right">
        <span className="text-body font-semibold text-[var(--text-primary)] tabular">{value.toLocaleString()}</span>
        <span className="text-caption text-[var(--text-tertiary)] tabular ml-1.5">{pct.toFixed(1)}%</span>
      </div>
    </div>
  );
}

function CampaignSnapshot({ campaign: c, onOpenReport }: { campaign: any; onOpenReport: () => void }) {
  // People at every stage of the funnel: reached, then opened/clicked/replied.
  const sent = reachedOf(c);
  const pct = (n: number) => (sent ? (n / sent) * 100 : 0);
  const opened = c.opened_count || 0;
  const clicked = c.clicked_count || 0;
  const replied = c.replied_count || 0;
  const bounced = c.bounced_count || 0;
  const unsub = c.unsubscribed_contacts || 0;

  const totalContacts = c.contacts_count || c.total_contacts || 0;
  const active = c.active_contacts || 0;
  const completed = c.completed_contacts || 0;
  // Not started: everyone not in any other status (replied, paused and the
  // rest were all being shown as "Pending" before).
  const settled = ['replied_contacts', 'bounced_contacts', 'unsubscribed_contacts', 'suppressed_contacts', 'error_contacts', 'paused_contacts']
    .reduce((n, k) => n + (Number(c[k]) || 0), 0);
  const remaining = Math.max(totalContacts - active - completed - settled, 0);

  const attempted = attemptedOf(c);
  const bouncePct = attempted ? (bounced / attempted) * 100 : 0;
  const window = c.send_window_start && c.send_window_end ? `${c.send_window_start}–${c.send_window_end}` : 'Any time';
  const activeDays = (c.send_days || []) as string[];

  const seg = (n: number, color: string, title: string) =>
    totalContacts > 0 && n > 0 ? (
      <div className="h-full transition-all" style={{ width: `${(n / totalContacts) * 100}%`, background: color }} title={title} />
    ) : null;

  return (
    <div className="bg-[color:color-mix(in_srgb,var(--bg-muted)_40%,transparent)] border-t border-[var(--border-subtle)] px-4 py-4 animate-fade-in">
      <div className="grid grid-cols-1 lg:grid-cols-[1.4fr_1fr] gap-x-8 gap-y-5">
        {/* Conversion funnel */}
        <div>
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-micro font-semibold text-[var(--text-tertiary)]">Conversion funnel</span>
            {sent === 0 && <span className="text-micro text-[var(--text-tertiary)]">No emails sent yet</span>}
          </div>
          <div className="space-y-2">
            <FunnelRow icon={Send}              label="Reached" value={sent}    pct={sent ? 100 : 0} tone="#2F48B8" />
            <FunnelRow icon={Mail}              label="Opened"  value={opened}  pct={pct(opened)}    tone="#6B3F62" />
            <FunnelRow icon={MousePointerClick} label="Clicked" value={clicked} pct={pct(clicked)}   tone="#3C5560" />
            <FunnelRow icon={MessageSquare}     label="Replied" value={replied} pct={pct(replied)}   tone="#4F6B5C" />
          </div>

          {/* Delivery health */}
          <div className="flex flex-wrap items-center gap-4 mt-4 pt-3 border-t border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5" title="Bounce rate">
              <AlertTriangle className={cn('h-3.5 w-3.5', bouncePct > 3 ? 'text-rose-600 dark:text-rose-400' : 'text-[var(--text-tertiary)]')} strokeWidth={2} />
              <span className="text-caption text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)] tabular">{bounced.toLocaleString()}</span> bounced
                <span className="text-[var(--text-tertiary)] tabular ml-1">({bouncePct.toFixed(1)}%)</span>
              </span>
            </div>
            <div className="flex items-center gap-1.5" title="Unsubscribed">
              <Ban className="h-3.5 w-3.5 text-[var(--text-tertiary)]" strokeWidth={2} />
              <span className="text-caption text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)] tabular">{unsub.toLocaleString()}</span> unsubscribed
              </span>
            </div>
          </div>
        </div>

        {/* Audience + schedule */}
        <div className="space-y-4">
          {/* Audience progress */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-micro font-semibold text-[var(--text-tertiary)]">Audience</span>
              <span className="text-caption text-[var(--text-tertiary)] tabular">{totalContacts.toLocaleString()} contacts</span>
            </div>
            <div className="flex h-2.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
              {seg(completed, '#2F48B8', `${completed} completed`)}
              {seg(active, '#4F6B5C', `${active} active`)}
              {seg(Number(c.bounced_contacts) || 0, '#9A5748', `${Number(c.bounced_contacts) || 0} bounced`)}
              {seg(remaining, 'var(--border-strong)', `${remaining} not started`)}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
              <LegendDot color="#4F6B5C" icon={Users}        label="Active"    value={active} />
              <LegendDot color="#2F48B8" icon={CheckCircle2} label="Completed" value={completed} />
              {remaining > 0 && <LegendDot color="var(--border-strong)" label="Pending" value={remaining} />}
            </div>
          </div>

          {/* Sending config */}
          <div>
            <span className="text-micro font-semibold text-[var(--text-tertiary)]">Sending config</span>
            <div className="grid grid-cols-2 gap-x-4 gap-y-2 mt-2">
              <ConfigItem icon={Layers}   label="Steps"       value={`${c.steps_count || 0}`} />
              <ConfigItem icon={Gauge}    label="Daily limit" value={c.daily_limit ? `${c.daily_limit}/day` : '—'} />
              <ConfigItem icon={Clock}    label="Window"      value={window} />
              <ConfigItem icon={Calendar} label="Timezone"    value={c.timezone || 'UTC'} />
            </div>
            <div className="flex items-center gap-1 mt-2.5">
              {DAY_ORDER.map((d) => {
                const on = activeDays.includes(d);
                return (
                  <span
                    key={d}
                    title={d.charAt(0).toUpperCase() + d.slice(1)}
                    className={cn(
                      'flex h-5 w-5 items-center justify-center rounded text-micro font-bold capitalize',
                      on ? 'bg-[var(--indigo-subtle)] text-[var(--indigo-text)]' : 'bg-[var(--bg-elevated)] text-[var(--text-tertiary)]'
                    )}
                  >
                    {DAY_SHORT[d]}
                  </span>
                );
              })}
            </div>
          </div>

          <button
            onClick={onOpenReport}
            className="inline-flex items-center gap-1.5 text-body font-semibold text-[var(--indigo-text)] hover:gap-2 transition-all"
          >
            Open full report
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

function LegendDot({ color, icon: Icon, label, value }: { color: string; icon?: any; label: string; value: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-caption text-[var(--text-secondary)]">
      <span className="h-2 w-2 rounded-full flex-shrink-0" style={{ background: color }} />
      {Icon && <Icon className="h-3 w-3 text-[var(--text-tertiary)]" strokeWidth={2} />}
      {label}
      <span className="font-semibold text-[var(--text-primary)] tabular">{value.toLocaleString()}</span>
    </span>
  );
}

function ConfigItem({ icon: Icon, label, value }: { icon: any; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <Icon className="h-3.5 w-3.5 text-[var(--text-tertiary)] flex-shrink-0" strokeWidth={2} />
      <div className="min-w-0">
        <div className="text-micro text-[var(--text-tertiary)] leading-none">{label}</div>
        <div className="text-caption font-medium text-[var(--text-primary)] truncate mt-0.5">{value}</div>
      </div>
    </div>
  );
}

/* ─── Folder modal ──────────────────────────────────────────────── */

function FolderModal({ initial, parentId, parentName, onClose }: { initial: CampaignFolder | null; parentId?: string | null; parentName?: string; onClose: () => void }) {
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [name, setName] = useState(initial?.name || '');
  const [color, setColor] = useState(initial?.color || FOLDER_COLORS[0]);

  const saveMut = useMutation({
    mutationFn: async () => {
      if (initial) return campaignFoldersApi.update(initial.id, { name: name.trim(), color });
      return campaignFoldersApi.create({ name: name.trim(), color, parent_id: parentId ?? null });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['campaign-folders'] }); toast.success(initial ? 'Folder updated' : parentId ? 'Sub-folder created' : 'Folder created'); onClose(); },
    onError: (e: any) => toast.error(e.response?.data?.error || 'Failed to save'),
  });

  const deleteMut = useMutation({
    mutationFn: () => campaignFoldersApi.delete(initial!.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['campaign-folders'] }); qc.invalidateQueries({ queryKey: ['campaigns'] }); toast.success('Folder deleted'); onClose(); },
  });

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={initial ? 'Edit folder' : parentId ? 'New sub-folder' : 'New folder'}
      description={initial ? 'Rename or recolour this folder.' : parentName ? `Inside “${parentName}” — e.g. a project or quarter.` : 'Group related campaigns together.'}
      size="sm"
      footer={
        <div className="flex items-center justify-between w-full">
          {initial ? (
            <button
              onClick={() => confirm(
                { title: `Delete the folder "${initial.name}"?`, body: 'The campaigns inside are kept — they move back out to the top level.', tone: 'danger', confirmLabel: 'Delete folder' },
                () => deleteMut.mutate(),
              )}
              className="text-body font-medium text-[var(--error)] hover:underline"
            >
              Delete folder
            </button>
          ) : <span />}
          <div className="flex gap-2">
            <Button variant="secondary" size="md" onClick={onClose}>Cancel</Button>
            <Button type="submit" form="campaign-folder-form" size="md" disabled={!name.trim() || saveMut.isPending}>
              {saveMut.isPending ? 'Saving…' : (initial ? 'Save changes' : 'Create folder')}
            </Button>
          </div>
        </div>
      }
    >
      <form id="campaign-folder-form" onSubmit={(e) => { e.preventDefault(); saveMut.mutate(); }} className="space-y-4">
        <Input label="Name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Acme Corp campaigns" />
        <div>
          <p id="folder-colour-label" className="block text-body font-medium text-[var(--text-secondary)] mb-2">Colour</p>
          <div role="group" aria-labelledby="folder-colour-label" className="flex gap-2 flex-wrap">
            {FOLDER_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                aria-label={`Colour ${c}`}
                aria-pressed={color === c}
                style={{ background: c }}
                className={cn('w-7 h-7 rounded-full transition-all', color === c ? 'ring-2 ring-offset-2 ring-offset-[var(--bg-surface)] ring-[var(--text-primary)]' : 'opacity-70 hover:opacity-100')}
              />
            ))}
          </div>
        </div>
      </form>
    </Modal>
  );
}

/* ─── Folder analytics modal ───────────────────────────────────── */

function FolderAnalyticsModal({ folderId, onClose }: { folderId: string; onClose: () => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ['campaign-folder-analytics', folderId],
    queryFn: () => campaignFoldersApi.analytics(folderId),
  });

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="xl"
      title={data?.folder.name || 'Folder analytics'}
      description="Aggregate performance across every campaign in this folder."
    >
      {isLoading ? (
        <SkeletonList rows={4} />
      ) : !data || data.campaigns.length === 0 ? (
        <div className="text-center py-12 text-[var(--text-secondary)]">
          <Megaphone className="h-10 w-10 mx-auto text-[var(--text-tertiary)] mb-2" />
          <p className="text-strong">No campaigns in this folder yet.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-4 gap-3 mb-5">
            <MetricChip icon={Send}              label="Sent"    value={data.totals.sent}    tone="indigo" />
            <MetricChip icon={Mail}              label="Opened"  value={data.totals.opened}  tone="violet"  readout={rateReadout(data.totals.opened, data.totals.reached ?? data.totals.sent, 'opens')} />
            <MetricChip icon={MousePointerClick} label="Clicked" value={data.totals.clicked} tone="cyan"    readout={rateReadout(data.totals.clicked, data.totals.reached ?? data.totals.sent, 'clicks')} />
            <MetricChip icon={MessageSquare}     label="Replied" value={data.totals.replied} tone="emerald" readout={rateReadout(data.totals.replied, data.totals.reached ?? data.totals.sent, 'replies')} />
          </div>

          <div className="text-micro text-[var(--text-tertiary)] mb-2">By campaign</div>
          <table className="w-full text-strong">
            <thead className="text-micro text-[var(--text-tertiary)] border-b border-[var(--border-subtle)]">
              <tr>
                <th className="text-left py-2 font-medium">Campaign</th>
                <th className="text-right py-2 font-medium">Sent</th>
                <th className="text-right py-2 font-medium">Open %</th>
                <th className="text-right py-2 font-medium">Click %</th>
                <th className="text-right py-2 font-medium">Reply %</th>
                <th className="text-right py-2 font-medium">Bounced</th>
              </tr>
            </thead>
            <tbody>
              {data.campaigns.map((c) => (
                <tr key={c.id} className="border-b border-[var(--border-subtle)] last:border-0 hover:bg-[var(--bg-hover)] transition-colors">
                  <td className="py-2.5 text-[var(--text-primary)] font-medium">{c.name}</td>
                  <td className="py-2.5 text-right text-[var(--text-secondary)] tabular">{c.sent.toLocaleString()}</td>
                  <td className="py-2.5 text-right text-[var(--text-secondary)] tabular">{c.open_rate}%</td>
                  <td className="py-2.5 text-right text-[var(--text-secondary)] tabular">{c.click_rate}%</td>
                  <td className="py-2.5 text-right text-[var(--text-secondary)] tabular">{c.reply_rate}%</td>
                  <td className={`py-2.5 text-right tabular ${c.bounced > 0 && (c.reached ?? c.sent) > 0 && c.bounced / (c.reached ?? c.sent) > 0.05 ? 'text-[var(--danger,#dc2626)] font-medium' : 'text-[var(--text-secondary)]'}`}>{c.bounced.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Modal>
  );
}

/* ─── Start-a-campaign chooser ──────────────────────────────────────
   Blank start, or pick a template right here — the template list loads
   inline (sequences with step counts, single emails with subjects) and
   drops the choice straight into the builder pre-filled. */
function StartCampaignModal({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');

  const { data: sequences = [], isLoading: loadingSeq } = useQuery({
    queryKey: ['templates', 'sequences'],
    queryFn: templateApi.listSequences,
  });
  const { data: emails = [], isLoading: loadingEmails } = useQuery({
    queryKey: ['templates', 'emails'],
    queryFn: templateApi.listEmails,
  });

  const q = search.trim().toLowerCase();
  const visibleSequences = q ? sequences.filter((t: any) => t.name.toLowerCase().includes(q)) : sequences;
  const visibleEmails = q ? emails.filter((t: any) => `${t.name} ${t.subject}`.toLowerCase().includes(q)) : emails;
  const loading = loadingSeq || loadingEmails;
  const hasTemplates = sequences.length + emails.length > 0;

  const useSequence = (t: any) => { onClose(); navigate('/campaigns/new', { state: { templateSequence: t } }); };
  const useEmail = (t: any) => { onClose(); navigate('/campaigns/new', { state: { templateEmail: t } }); };

  return (
    <Modal isOpen onClose={onClose} title="Create a campaign" description="Start blank, or pick a template and land in the builder pre-filled." size="lg">
      {/* Blank start — always first */}
      <button
        onClick={() => { onClose(); navigate('/campaigns/new'); }}
        className="w-full flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-left hover:border-[color:color-mix(in_srgb,var(--indigo)_40%,transparent)] hover:bg-[var(--bg-hover)] transition-colors"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0">
          <Plus className="h-4 w-4 text-[var(--indigo-text)]" />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-strong font-semibold text-[var(--text-primary)]">Start from scratch</span>
          <span className="block text-caption text-[var(--text-tertiary)]">A blank sequence — build your emails and timing step by step.</span>
        </span>
        <ChevronRight className="h-4 w-4 text-[var(--text-tertiary)] flex-shrink-0" />
      </button>

      {/* Templates */}
      <div className="mt-4">
        <div className="flex items-center gap-2 mb-2">
          <p className="text-caption font-medium text-[var(--text-tertiary)]">Or use a template</p>
          <span className="flex-1" />
          {hasTemplates && (
            <div className="relative">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-[var(--text-tertiary)] pointer-events-none" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search templates…"
                aria-label="Search templates"
                className="h-7 w-44 rounded-md border border-[var(--border-default)] bg-[var(--bg-field)] pr-2 text-body text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--indigo)] focus:outline-none focus-visible:shadow-[var(--ring-focus)]"
                style={{ paddingLeft: '1.6rem' }}
              />
            </div>
          )}
        </div>

        {loading ? (
          <div className="flex justify-center py-8"><Spinner size="md" /></div>
        ) : !hasTemplates ? (
          <div className="rounded-xl border border-dashed border-[var(--border-default)] py-8 text-center">
            <Layers className="h-6 w-6 text-[var(--text-tertiary)] mx-auto mb-2" />
            <p className="text-body text-[var(--text-secondary)]">No templates saved yet.</p>
            <button onClick={() => { onClose(); navigate('/templates'); }} className="mt-1 text-body font-medium text-[var(--indigo-text)] hover:underline">
              Browse the template library →
            </button>
          </div>
        ) : (
          <div className="space-y-1.5 max-h-[320px] overflow-y-auto pr-0.5">
            {visibleSequences.map((t: any) => (
              <button
                key={`seq-${t.id}`}
                onClick={() => useSequence(t)}
                className="w-full flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-left hover:border-[color:color-mix(in_srgb,var(--indigo)_40%,transparent)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0">
                  <Layers className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-strong font-medium text-[var(--text-primary)] truncate">{t.name}</span>
                  <span className="block text-caption text-[var(--text-tertiary)] truncate">
                    Sequence · {(t.steps || []).length} email{(t.steps || []).length === 1 ? '' : 's'}{t.category ? ` · ${t.category}` : ''}
                  </span>
                </span>
                <span className="text-caption font-medium text-[var(--indigo-text)] flex-shrink-0">Use →</span>
              </button>
            ))}
            {visibleEmails.map((t: any) => (
              <button
                key={`em-${t.id}`}
                onClick={() => useEmail(t)}
                className="w-full flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-left hover:border-[color:color-mix(in_srgb,var(--indigo)_40%,transparent)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-shrink-0">
                  <Mail className="h-3.5 w-3.5 text-[var(--indigo-text)]" />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-strong font-medium text-[var(--text-primary)] truncate">{t.name}</span>
                  <span className="block text-caption text-[var(--text-tertiary)] truncate">Single email · {t.subject || 'No subject'}</span>
                </span>
                <span className="text-caption font-medium text-[var(--indigo-text)] flex-shrink-0">Use →</span>
              </button>
            ))}
            {visibleSequences.length + visibleEmails.length === 0 && (
              <p className="py-6 text-center text-body text-[var(--text-tertiary)]">No templates match “{search}”.</p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
