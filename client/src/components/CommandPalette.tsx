import { takeTypedAhead } from '../context/CommandPaletteContext';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Users, Megaphone, Inbox, FileText, Plus, Search, Sun, Moon, LogOut, CornerDownLeft,
  ArrowUp, ArrowDown, Handshake, ListTodo, CalendarDays, Phone, Mail,
  CheckSquare, Loader2, Building2, Upload, Download, MailX, ShieldQuestion, ShieldX, ShieldCheck, type LucideIcon,
} from 'lucide-react';
import { verificationApi } from '../api/verification.api';
import { cn } from '../lib/utils';
import { SECTIONS, SETTINGS_TABS } from '../lib/sections';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useDebounce } from '../hooks/useDebounce';
import { searchApi } from '../api/search.api';
import { openModals } from './ui/Modal';
import { getRecentItems, addRecentItem, type RecentItem } from '../lib/recentItems';
import { usePeek } from './peek/usePeek';
import { crmApi } from '../api/crm.api';
import { commandApi } from '../api/command.api';
import { PauseCircle, PlayCircle, UserPlus as EnrolIcon, Filter } from 'lucide-react';
import toast from 'react-hot-toast';
import { keepPrevious } from '../lib/listQuery';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  parseQuickAdd, SEARCH_TYPE_LABEL, MIN_SEARCH_LENGTH, parseCommand, matchesDealQuery, rotOf,
  type SearchHit, type SearchHitType, type QuickAddKind,
  formatMoney,
} from '@lemlist/shared';

/* ═══════════════════════════════════════════════════════════════════════
   Command palette.

   Search is meant to be the primary navigation, not a shortcut to the nav.
   So this looks across every object the user owns — people, deals, emails,
   lists, activities, meetings, templates — and can create work outright
   when what you typed reads like an instruction ("call ada tomorrow 3pm").
   ═══════════════════════════════════════════════════════════════════════ */

interface CommandItem {
  id: string;
  label: string;
  /** Second line, for record hits. */
  sublabel?: string | null;
  /** Right-aligned hint. */
  meta?: string | null;
  icon: LucideIcon;
  group: string;
  keywords?: string;
  href?: string;
  run?: () => void;
  /** Set on record hits that can open in the peek drawer. */
  peek?: { type: 'contact' | 'deal' | 'company'; id: string };
}

const HIT_ICON: Record<SearchHitType, LucideIcon> = {
  contact: Users,
  company: Building2,
  deal: Handshake,
  campaign: Megaphone,
  list: Users,
  activity: ListTodo,
  meeting: CalendarDays,
  template: FileText,
  message: Inbox,
};

const QUICK_ADD_ICON: Record<QuickAddKind, LucideIcon> = {
  call: Phone,
  meeting: CalendarDays,
  email: Mail,
  todo: CheckSquare,
  deal: Handshake,
};

const QUICK_ADD_VERB: Record<QuickAddKind, string> = {
  call: 'Log a call',
  meeting: 'Book a meeting',
  email: 'Schedule an email',
  todo: 'Add a to-do',
  deal: 'Create a deal',
};

/** Record groups come first — you searched for a thing, not a page. */
const GROUP_ORDER = [
  'Do it',
  'Answer',
  'Recent',
  'Create',
  ...Object.values(SEARCH_TYPE_LABEL),
  'Navigate',
  'Actions',
];

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Ids for the combobox/listbox pairing. The focus never leaves the input;
  // the highlighted row is announced through aria-activedescendant.
  const listId = useId();
  const optionId = (index: number) => `${listId}-opt-${index}`;
  /*
   * The search input already carries autoFocus, and the trap leaves an
   * element inside alone if one is focused - so this only holds Tab in.
   * Without it, tabbing past the last result walked into the page behind
   * the backdrop.
   */
  useFocusTrap(panelRef, open);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { openPeek } = usePeek();
  const { theme, toggleTheme } = useTheme();
  const { signOut } = useAuth();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const identity = useRef({});

  const staticItems = useMemo<CommandItem[]>(() => [
    // Navigate
    // Every page, from the one definition the sidebar and section bar use,
    // so the palette cannot list a page the app no longer has - or miss one.
    ...SECTIONS.flatMap((sec) => sec.tabs.map((t) => ({
      id: `nav-${t.href}`, label: t.label, meta: t.label === sec.name ? null : sec.name,
      icon: t.icon, group: 'Navigate', href: t.href, keywords: `${sec.name} ${t.keywords || ''}`,
    }))),
    ...SETTINGS_TABS.map((t) => ({
      id: `nav-${t.href}`, label: t.label, meta: 'Settings', icon: t.icon, group: 'Navigate', href: t.href, keywords: `settings ${t.keywords || ''}`,
    })),
    // Create
    { id: 'new-campaign', label: 'New campaign', icon: Plus, group: 'Create', href: '/campaigns/new', keywords: 'create sequence add' },
    { id: 'import-leads', label: 'Import leads', sublabel: 'CSV, Excel or pasted rows - columns matched for you', icon: Upload, group: 'Create', href: '/contacts/import?as=lead', keywords: 'upload csv excel xlsx paste add leads prospects' },
    { id: 'import-contacts', label: 'Import contacts', icon: Users, group: 'Create', href: '/contacts/import?as=contact', keywords: 'upload csv excel xlsx paste add crm customers' },
    { id: 'new-deal', label: 'New deal', icon: Handshake, group: 'Create', href: '/deals?new=1', keywords: 'opportunity pipeline add' },
    // Lists and email health: straight to the people, filtered.
    { id: 'leads-no-email', label: 'Leads without an email', sublabel: 'Imported without an address - add one or re-import', icon: MailX, group: 'Actions', href: '/leads?lights=none', keywords: 'missing email no address held' },
    { id: 'leads-unsure', label: 'Unverified and risky leads', sublabel: 'Amber: catch-all, risky or not checked yet', icon: ShieldQuestion, group: 'Actions', href: '/leads?lights=amber', keywords: 'amber unverified risky catch-all unsure' },
    { id: 'leads-bad', label: 'Bad email addresses', sublabel: 'Red: invalid, no mail server or bounced', icon: ShieldX, group: 'Actions', href: '/leads?lights=red', keywords: 'red invalid bounced bad' },
    {
      id: 'verify-unverified',
      label: 'Verify unchecked addresses now',
      sublabel: 'Checks the next batch of leads that have never been verified',
      icon: ShieldCheck,
      group: 'Actions',
      keywords: 'verify check validate emails unverified',
      run: async () => {
        onClose();
        const t = toast.loading('Verifying unchecked addresses...');
        try {
          const r = await verificationApi.batchVerify();
          toast.success(r.verified + r.failed === 0 ? 'Nothing left to verify' : `Checked ${r.verified + r.failed}: ${r.verified} deliverable`, { id: t });
          qc.invalidateQueries({ queryKey: ['contacts'] });
          qc.invalidateQueries({ queryKey: ['verification-breakdown'] });
        } catch (e: any) {
          toast.error(e?.response?.data?.error || 'Verification failed', { id: t });
        }
      },
    },
    { id: 'export-leads', label: 'Export leads', sublabel: 'CSV or Excel, by preset or chosen columns', icon: Download, group: 'Actions', href: '/leads?export=1', keywords: 'download csv excel xlsx export' },
    { id: 'export-contacts', label: 'Export contacts', icon: Download, group: 'Actions', href: '/contacts?export=1', keywords: 'download csv excel xlsx export crm' },
    // Actions
    {
      id: 'toggle-theme',
      label: theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode',
      icon: theme === 'light' ? Moon : Sun,
      group: 'Actions',
      keywords: 'theme appearance dark light toggle',
      run: () => { toggleTheme(); onClose(); },
    },
    { id: 'sign-out', label: 'Sign out', icon: LogOut, group: 'Actions', keywords: 'logout exit leave', run: () => { signOut(); onClose(); } },
  ], [theme, toggleTheme, signOut, onClose, qc]);

  const debouncedQuery = useDebounce(query, 180);
  const trimmed = debouncedQuery.trim();

  const { data: results, isFetching } = useQuery({
    queryKey: ['search', trimmed],
    // An answer without hits (a proxy page, an error body) is no results, not a crash.
    queryFn: async () => { const r = await searchApi.query(trimmed); return { hits: Array.isArray(r?.hits) ? r.hits : [], took_ms: Number(r?.took_ms) || 0 }; },
    enabled: open && trimmed.length >= MIN_SEARCH_LENGTH,
    staleTime: 15_000,
    ...keepPrevious,
  });

  /* ── Quick add ──────────────────────────────────────────────────────
     Parsed off the raw query, not the debounced one, so the offer appears
     as you type rather than a beat behind. */
  const quickAdd = useMemo(() => parseQuickAdd(query), [query]);

  const createQuick = useMutation({
    mutationFn: async () => {
      if (!quickAdd) return null;
      if (quickAdd.kind === 'deal') {
        return crmApi.createDeal({ title: quickAdd.subject });
      }
      if (quickAdd.kind === 'meeting') {
        return crmApi.createEvent({
          title: quickAdd.subject,
          type: 'meeting',
          starts_at: quickAdd.when || new Date().toISOString(),
        });
      }
      return crmApi.createTask({
        title: quickAdd.subject,
        type: quickAdd.kind === 'call' ? 'call' : quickAdd.kind === 'email' ? 'email' : 'todo',
        due_date: quickAdd.when,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['crm'] });
      toast.success(quickAdd?.kind === 'deal' ? 'Deal created' : quickAdd?.kind === 'meeting' ? 'Meeting booked' : 'Activity scheduled');
      onClose();
    },
    onError: (e: any) => toast.error(e.response?.data?.error || 'Could not create that'),
  });

  /* ── Instructions and questions ─────────────────────────────────────
     "pause acme.com", "add jane@acme.com to Q4 outbound", "deals over 10k
     closing this month". Parsed off the raw query like quick add. */
  const intent = useMemo(() => parseCommand(query), [query]);
  const wantsDeals = open && intent?.kind === 'deal_query';
  const { data: allDeals } = useQuery({ queryKey: ['crm', 'deals'], queryFn: () => crmApi.listDeals(), enabled: wantsDeals, staleTime: 30_000 });
  const { data: dealHealth } = useQuery({
    queryKey: ['crm', 'deal-health'],
    queryFn: () => crmApi.dealHealth(),
    enabled: wantsDeals && !!(intent?.kind === 'deal_query' && intent.query.health),
    staleTime: 60_000,
  });

  const runCommand = useMutation({
    mutationFn: async () => {
      if (!intent) return;
      if (intent.kind === 'pause_recipient') {
        const r = await commandApi.pause(intent.target);
        toast.success(r.paused > 0
          ? `Paused ${r.paused} sequence${r.paused === 1 ? '' : 's'} to ${r.label}`
          : r.contacts === 0 ? `No contacts at ${r.label}` : `Nothing running to ${r.label}`);
      } else if (intent.kind === 'resume_recipient') {
        const r = await commandApi.resume(intent.target);
        toast.success(r.resumed > 0 ? `Resumed ${r.resumed} sequence${r.resumed === 1 ? '' : 's'} to ${r.label}` : `Nothing paused for ${r.label}`);
      } else if (intent.kind === 'enroll') {
        const r = await commandApi.enroll(intent.email, intent.campaign);
        if (r.result.added > 0) {
          toast.success(`${intent.email} added to ${r.campaign.name}${r.created_contact ? ' (new contact)' : ''}`);
        } else {
          const why = Object.keys(r.result.reasons)[0];
          toast.error(`Not added to ${r.campaign.name}${why ? `: ${why.replace(/_/g, ' ')}` : ''}`);
        }
      }
      qc.invalidateQueries({ queryKey: ['campaign-contacts'] });
      qc.invalidateQueries({ queryKey: ['flow'] });
    },
    onSuccess: () => onClose(),
    onError: (e: any) => toast.error(e?.response?.data?.error || 'That did not work'),
  });

  const intentItems = useMemo<CommandItem[]>(() => {
    if (!intent) return [];
    if (intent.kind === 'pause_recipient') {
      return [{ id: 'cmd-pause', label: `Pause every sequence to ${intent.target}`, sublabel: 'Held, not stopped - resume the same way', icon: PauseCircle, group: 'Do it', run: () => runCommand.mutate() }];
    }
    if (intent.kind === 'resume_recipient') {
      return [{ id: 'cmd-resume', label: `Resume sequences to ${intent.target}`, sublabel: 'Anything paused for them starts sending again', icon: PlayCircle, group: 'Do it', run: () => runCommand.mutate() }];
    }
    if (intent.kind === 'enroll') {
      return [{ id: 'cmd-enroll', label: `Add ${intent.email} to "${intent.campaign}"`, sublabel: 'Creates the contact if they are new; the usual enrolment checks apply', icon: EnrolIcon, group: 'Do it', run: () => runCommand.mutate() }];
    }
    if (!allDeals) return [{ id: 'cmd-deals-loading', label: intent.label, sublabel: 'Looking...', icon: Filter, group: 'Answer', href: '/deals' }];
    const matches = allDeals.filter((d) => matchesDealQuery(d as any, intent.query, {
      stalled: rotOf(d).rotting,
      grade: dealHealth?.[d.id]?.grade ?? null,
    }));
    const total = matches.reduce((n, d) => n + (Number(d.value) || 0), 0);
    // One currency between them, or the account's when they are mixed.
    const curs = new Set(matches.map((d) => d.currency).filter(Boolean));
    const totalLabel = formatMoney(total, curs.size === 1 ? [...curs][0] : undefined);
    const head: CommandItem = {
      id: 'cmd-deals-summary',
      label: `${intent.label}: ${matches.length} deal${matches.length === 1 ? '' : 's'}${matches.length ? `, ${totalLabel}` : ''}`,
      sublabel: 'Open the pipeline',
      icon: Filter,
      group: 'Answer',
      href: '/deals',
    };
    return [head, ...matches.slice(0, 8).map((d) => ({
      id: `cmd-deal-${d.id}`,
      label: d.title,
      sublabel: [d.company, d.stage].filter(Boolean).join(' · '),
      meta: formatMoney(Number(d.value) || 0, d.currency),
      icon: Handshake,
      group: 'Answer',
      peek: { type: 'deal' as const, id: d.id },
    }))];
  }, [intent, allDeals, dealHealth, runCommand.mutate]);

  const hitItems = useMemo<CommandItem[]>(() => {
    if (trimmed.length < MIN_SEARCH_LENGTH) return [];
    return (results?.hits ?? []).map((h: SearchHit) => ({
      id: `${h.type}-${h.id}`,
      label: h.title,
      sublabel: h.subtitle,
      meta: h.meta,
      icon: HIT_ICON[h.type] || Search,
      group: SEARCH_TYPE_LABEL[h.type],
      href: h.href,
      // People and deals open over the page you're on. Everything else is a
      // destination, so it still navigates.
      peek: h.type === 'contact' || h.type === 'deal' || h.type === 'company'
        ? { type: h.type, id: h.id }
        : undefined,
    }));
  }, [results, trimmed]);

  const quickItem = useMemo<CommandItem[]>(() => {
    if (!quickAdd) return [];
    return [{
      id: 'quick-add',
      label: `${QUICK_ADD_VERB[quickAdd.kind]}: ${quickAdd.subject}`,
      sublabel: quickAdd.whenLabel ? `Scheduled for ${quickAdd.whenLabel}` : 'No date — add one later',
      icon: QUICK_ADD_ICON[quickAdd.kind],
      group: 'Create',
      run: () => createQuick.mutate(),
    }];
  }, [quickAdd, createQuick.mutate]);

  // Re-read on every open, not just once — a peek opened elsewhere since the
  // palette last opened should still show up.
  const [recents, setRecents] = useState<RecentItem[]>([]);
  useEffect(() => { if (open) setRecents(getRecentItems()); }, [open]);

  const recentItems = useMemo<CommandItem[]>(() => recents.map((r) => ({
    id: `recent-${r.type}-${r.id}`,
    label: r.label,
    sublabel: r.sublabel,
    icon: HIT_ICON[r.type] || Search,
    group: 'Recent',
    peek: { type: r.type, id: r.id },
  })), [recents]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [...recentItems, ...staticItems];
    const staticMatches = staticItems.filter((it) =>
      `${it.label} ${it.group} ${it.keywords ?? ''}`.toLowerCase().includes(q)
    );
    return [...intentItems, ...quickItem, ...hitItems, ...staticMatches];
  }, [staticItems, hitItems, quickItem, intentItems, recentItems, query]);

  // Group, keeping the flat order the keyboard walks through.
  const groups = useMemo(() => {
    const map = new Map<string, CommandItem[]>();
    for (const it of filtered) {
      const arr = map.get(it.group) ?? [];
      arr.push(it);
      map.set(it.group, arr);
    }
    return [...map.entries()].sort(
      (a, b) => (GROUP_ORDER.indexOf(a[0]) + 1 || 99) - (GROUP_ORDER.indexOf(b[0]) + 1 || 99),
    );
  }, [filtered]);

  /** Keyboard order must match render order, or Enter picks the wrong row. */
  const flatItems = useMemo(() => groups.flatMap(([, items]) => items), [groups]);

  useEffect(() => {
    if (open) {
      // Starts with whatever was typed while it loaded, not blank.
      setQuery(takeTypedAhead());
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  // Re-anchor whenever the result set changes shape, so a highlighted row
  // can't silently become a different record once search resolves under it.
  useEffect(() => { setActive(0); }, [flatItems]);

  const runItem = (item: CommandItem) => {
    if (item.run) { item.run(); return; }
    if (item.peek) {
      addRecentItem({ type: item.peek.type, id: item.peek.id, label: item.label, sublabel: item.sublabel });
      openPeek(item.peek.type, item.peek.id);
      onClose();
      return;
    }
    if (item.href) { navigate(item.href); onClose(); }
  };

  // Join the shared modal stack so Escape only closes us when we're the
  // topmost overlay — otherwise dismissing a Modal opened from a command
  // (e.g. a confirm dialog) also closed the palette underneath it.
  useEffect(() => {
    if (!open) return;
    const self = identity.current;
    openModals.push(self);
    return () => {
      const at = openModals.lastIndexOf(self);
      if (at !== -1) openModals.splice(at, 1);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const self = identity.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (openModals[openModals.length - 1] !== self) return;
        e.preventDefault(); onClose();
      }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, flatItems.length - 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
      else if (e.key === 'Enter') { e.preventDefault(); const it = flatItems[active]; if (it) runItem(it); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, flatItems, active]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    listRef.current.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  if (!open) return null;

  const searching = isFetching && trimmed.length >= MIN_SEARCH_LENGTH;
  let flatIndex = -1;
  const hasResults = flatItems.length > 0;
  // Read out as the list changes, since nothing about the typing itself says what came back.
  const status = searching
    ? 'Searching'
    : !hasResults
      ? 'No results'
      : query.trim()
        ? `${flatItems.length} result${flatItems.length === 1 ? '' : 's'}`
        : `${flatItems.length} suggestions`;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[14vh]">
      <div className="fixed inset-0 bg-black/40 backdrop-blur-[3px] animate-fade-in" onClick={onClose} />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        tabIndex={-1}
        className="relative w-full max-w-[600px] overflow-hidden rounded-2xl glass shadow-[var(--shadow-xl)]"
        style={{ animation: 'cmdkIn 200ms var(--ease-out) both' }}
      >
        {/* Search row */}
        <div className="flex items-center gap-2.5 px-4 h-[52px] border-b border-[var(--border-subtle)]">
          {searching
            ? <Loader2 className="h-4 w-4 text-[var(--indigo-text)] flex-shrink-0 animate-spin" />
            : <Search className="h-4 w-4 text-[var(--text-tertiary)] flex-shrink-0" strokeWidth={2} />}
          <input
            ref={inputRef}
            data-palette-input
            type="text"
            role="combobox"
            aria-label="Search or run a command"
            aria-autocomplete="list"
            aria-expanded={hasResults}
            aria-controls={hasResults ? listId : undefined}
            aria-activedescendant={hasResults ? optionId(Math.min(active, flatItems.length - 1)) : undefined}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people, deals, emails… or type “call ada tomorrow 3pm”"
            className="flex-1 bg-transparent text-heading text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus-visible:shadow-none"
          />
          <kbd className="kbd flex-shrink-0">esc</kbd>
        </div>

        <div role="status" aria-live="polite" className="sr-only">{status}</div>

        {/* Results */}
        <div ref={listRef} className="max-h-[min(60vh,460px)] overflow-y-auto py-2">
          {flatItems.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <p className="text-strong text-[var(--text-secondary)]">
                {searching ? 'Searching…' : `No results for “${query}”`}
              </p>
              <p className="text-body text-[var(--text-tertiary)] mt-1">
                Try a name, a company, an email subject — or start with “call”, “meet” or “deal” to create something.
              </p>
            </div>
          ) : (
            <div id={listId} role="listbox" aria-label="Results">
            {groups.map(([group, groupItems], groupIndex) => (
              <div key={group} role="group" aria-labelledby={`${listId}-g-${groupIndex}`} className="px-2 mb-1 last:mb-0">
                <div id={`${listId}-g-${groupIndex}`} className="px-2 pt-2 pb-1 text-caption font-medium text-[var(--text-tertiary)]">
                  {group}
                </div>
                {groupItems.map((item) => {
                  flatIndex += 1;
                  const index = flatIndex;
                  const isActive = index === active;
                  const Icon = item.icon;
                  const busy = item.id === 'quick-add' && createQuick.isPending;
                  return (
                    <button
                      key={item.id}
                      id={optionId(index)}
                      role="option"
                      aria-selected={isActive}
                      tabIndex={-1}
                      data-index={index}
                      // Keep the cursor in the search field; the row is chosen, not focused.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => runItem(item)}
                      onMouseMove={() => setActive(index)}
                      className={cn(
                        'group/cmd w-full flex items-center gap-3 px-2 py-1.5 rounded-lg text-left transition-colors duration-100',
                        isActive ? 'bg-[var(--indigo-subtle)]' : 'hover:bg-[var(--bg-hover)]'
                      )}
                    >
                      <span className={cn(
                        'flex h-6 w-6 items-center justify-center rounded-md flex-shrink-0 transition-colors',
                        isActive ? 'bg-[var(--indigo)] text-[var(--on-indigo)]' : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                      )}>
                        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" strokeWidth={2} />}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className={cn(
                          'block text-strong truncate',
                          isActive ? 'text-[var(--text-primary)] font-medium' : 'text-[var(--text-secondary)]'
                        )}>
                          {item.label}
                        </span>
                        {item.sublabel && (
                          <span className="block text-caption text-[var(--text-tertiary)] truncate">{item.sublabel}</span>
                        )}
                      </span>
                      {item.meta && (
                        <span className="hidden sm:block text-caption text-[var(--text-tertiary)] truncate max-w-[34%] flex-shrink-0">
                          {item.meta}
                        </span>
                      )}
                      {isActive && (
                        <CornerDownLeft className="h-3.5 w-3.5 text-[var(--indigo-text)] flex-shrink-0" strokeWidth={2} />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
            </div>
          )}
        </div>

        {/* Footer hints */}
        <div className="flex items-center gap-4 px-4 h-9 border-t border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-muted)_60%,transparent)] text-caption text-[var(--text-tertiary)]">
          <span className="flex items-center gap-1.5">
            <kbd className="kbd"><ArrowUp className="h-2.5 w-2.5" /></kbd>
            <kbd className="kbd"><ArrowDown className="h-2.5 w-2.5" /></kbd>
            to navigate
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="kbd"><CornerDownLeft className="h-2.5 w-2.5" /></kbd>
            to select
          </span>
          {results && trimmed.length >= MIN_SEARCH_LENGTH && (
            <span className="ml-auto tabular">
              {results.hits.length} result{results.hits.length === 1 ? '' : 's'} · {results.took_ms}ms
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
