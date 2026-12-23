import { CompanyLogo } from '../../components/shared/CompanyLogo';
import { ForOwner } from '../../components/ui/ForOwner';
import { useMemo, useState } from 'react';
import { usePendingRemoval } from '../../components/ui/UndoBar';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { companiesApi } from '../../api/companies.api';
import { PageHeader } from '../../components/shared/PageHeader';
import { EmptyState } from '../../components/shared/EmptyState';
import { SearchInput } from '../../components/shared/SearchInput';
import { Skeleton } from '../../components/ui/Skeleton';
import { Modal } from '../../components/ui/Modal';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';
import { useDebounce } from '../../hooks/useDebounce';
import { usePeek } from '../../components/peek/usePeek';
import { useColumnLayout, GUTTER_W } from '../../components/table/useColumnLayout';
import { SortableHeader, DraggableHeader, ResizeHandle } from '../../components/table/TableParts';
import { cn } from '../../lib/utils';
import { formatDate, formatMoney } from '@lemlist/shared';
import { Building2, Users, Handshake, Globe, MapPin, Factory, Linkedin, CircleDollarSign, CalendarPlus, ExternalLink, UserSearch } from 'lucide-react';
import toast from 'react-hot-toast';
import type { Company } from '@lemlist/shared';
import { keepPrevious } from '../../lib/listQuery';
// Shared, so every export guards against spreadsheet formulas the same way.
import { csvCell } from '@lemlist/shared';
import { InlineError } from '../../components/ui/AsyncPanel';

/* ═══════════════════════════════════════════════════════════════════════
   Companies.

   Account-shaped view of the same data: who works where, what's open
   there, how much it's worth.

   Laid out as the contacts table, not as something that resembles it —
   the sizing, reordering and sort behaviour come from the same module, so
   the two pages can't drift into feeling like different products.
   ═══════════════════════════════════════════════════════════════════════ */

type SortKey =
  | 'name' | 'contact_count' | 'deal_count' | 'open_value'
  | 'industry' | 'location' | 'domain' | 'size' | 'created_at';

const NAME_COL_ID = '__company__';
const NAME_COL_W = 260;
const ACTIONS_W = 116;

interface ColumnDef {
  id: string;
  label: string;
  icon?: React.ElementType;
  sortKey?: SortKey;
  align?: 'right';
  render: (c: any) => React.ReactNode;
}

const money = (n: number) =>
  formatMoney(n);

const blank = <span className="text-[var(--text-tertiary)]">—</span>;

const ALL_COLUMNS: ColumnDef[] = [
  {
    id: 'contact_count', label: 'People', icon: Users, sortKey: 'contact_count',
    // Who at the account is in the CRM, and who is still an outbound lead.
    render: (c) => {
      const total = c.contact_count ?? 0;
      if (total === 0) return blank;
      if (c.lead_count == null) return <span className="tabular">{total}</span>;
      const leads = c.lead_count;
      const crm = c.crm_count ?? Math.max(0, total - leads);
      return (
        <span className="inline-flex items-center gap-1.5 tabular" title={`${crm} in your CRM, ${leads} still leads`}>
          {crm > 0 && <span className="inline-flex items-center px-1.5 h-[20px] rounded-md text-micro font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-500/12">{crm} contact{crm === 1 ? '' : 's'}</span>}
          {leads > 0 && <span className="inline-flex items-center px-1.5 h-[20px] rounded-md text-micro font-semibold text-teal-700 dark:text-teal-300 bg-teal-500/12">{leads} lead{leads === 1 ? '' : 's'}</span>}
        </span>
      );
    },
  },
  {
    id: 'deal_count', label: 'Deals', icon: Handshake, sortKey: 'deal_count', align: 'right',
    render: (c) => <span className="tabular">{c.deal_count ?? 0}</span>,
  },
  {
    id: 'open_value', label: 'Open value', icon: CircleDollarSign, sortKey: 'open_value', align: 'right',
    render: (c) => (c.open_value
      ? <span className="tabular font-medium text-[var(--text-primary)]">{money(c.open_value)}</span>
      : blank),
  },
  {
    id: 'industry', label: 'Industry', icon: Factory, sortKey: 'industry',
    render: (c) => c.industry || blank,
  },
  {
    id: 'location', label: 'Location', icon: MapPin, sortKey: 'location',
    render: (c) => c.location || blank,
  },
  {
    id: 'domain', label: 'Domain', icon: Globe, sortKey: 'domain',
    render: (c) => (c.domain
      ? (
        <a
          href={c.website || `https://${c.domain}`}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex min-h-6 items-center gap-1 hover:text-[var(--indigo-text)] hover:underline truncate"
        >
          {c.domain}
        </a>
      )
      : blank),
  },
  {
    id: 'size', label: 'Headcount', icon: Users, sortKey: 'size',
    render: (c) => c.size || blank,
  },
  {
    id: 'linkedin_url', label: 'LinkedIn', icon: Linkedin,
    render: (c) => (c.linkedin_url
      ? (
        <a
          href={c.linkedin_url}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-1 hover:text-[var(--indigo-text)] hover:underline"
        >
          Profile <ExternalLink className="h-3 w-3" />
        </a>
      )
      : blank),
  },
  {
    id: 'created_at', label: 'Added', icon: CalendarPlus, sortKey: 'created_at',
    render: (c) => <span className="tabular">{formatDate(c.created_at)}</span>,
  },
];

const DEFAULT_COLUMNS = ['contact_count', 'deal_count', 'open_value', 'industry', 'location', 'domain'];

/** Export the given companies as a CSV file the browser downloads directly — no server round-trip. */
function exportCompaniesCsv(companies: Company[]) {
  const header = ['Name', 'Domain', 'Industry', 'Location', 'Headcount', 'People', 'Contacts', 'Leads', 'Deals', 'Open value', 'LinkedIn'];
  const rows = (companies as any[]).map((c) => [
    c.name, c.domain, c.industry, c.location, c.size,
    c.contact_count ?? 0, c.crm_count ?? 0, c.lead_count ?? 0, c.deal_count ?? 0, c.open_value ?? 0, c.linkedin_url,
  ].map(csvCell).join(','));
  const csv = [header.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `companies-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function NewCompanyModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', domain: '', industry: '', location: '' });
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const save = useMutation({
    mutationFn: () => companiesApi.create({
      name: form.name.trim(),
      domain: form.domain.trim() || null,
      industry: form.industry.trim() || null,
      location: form.location.trim() || null,
    }),
    onSuccess: (company) => {
      qc.invalidateQueries({ queryKey: ['companies'] });
      // createOrGet is deliberately forgiving — say which happened.
      toast.success(`Saved ${company.name}`);
      onClose();
    },
    onError: (e: any) => toast.error(e.response?.data?.error || 'Could not save that'),
  });

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="New company"
      description="If this company already exists under a different spelling, you'll get that one back rather than a duplicate."
      size="md"
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="company-form" disabled={!form.name.trim() || save.isPending}>
            {save.isPending ? 'Saving…' : 'Create'}
          </Button>
        </div>
      }
    >
      <form id="company-form" onSubmit={(e) => { e.preventDefault(); if (form.name.trim()) save.mutate(); }} className="space-y-3">
        <Input label="Name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Acme" autoFocus />
        <div className="grid grid-cols-2 gap-3">
          <Input label="Domain" value={form.domain} onChange={(e) => set('domain', e.target.value)} placeholder="acme.com" />
          <Input label="Industry" value={form.industry} onChange={(e) => set('industry', e.target.value)} placeholder="Fintech" />
        </div>
        <Input label="Location" value={form.location} onChange={(e) => set('location', e.target.value)} placeholder="London, UK" />
      </form>
    </Modal>
  );
}

export function CompaniesPage() {
  // ?q= lets other pages deep-link here — a deal card whose company isn't
  // linked to a record yet sends you to the accounts list filtered by name.
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(() => params.get('q') || '');
  const debounced = useDebounce(search, 250);

  const onSearch = (v: string) => {
    setSearch(v);
    const next = new URLSearchParams(params);
    if (v) next.set('q', v); else next.delete('q');
    setParams(next, { replace: true });
  };
  const [showNew, setShowNew] = useState(false);
  // Narrowing the list the way Apollo and Snov do: by what the accounts are,
  // not only by name. Picked from the values the accounts actually have.
  const [industry, setIndustry] = useState('');
  const [sizeFilter, setSizeFilter] = useState('');
  const [place, setPlace] = useState('');
  const navigate = useNavigate();
  const [sortBy, setSortBy] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const { openPeek } = usePeek();

  const layout = useColumnLayout({
    storagePrefix: 'companies',
    defaultOrder: DEFAULT_COLUMNS,
    widthOverrides: {
      [NAME_COL_ID]: NAME_COL_W,
      open_value: 130, contact_count: 170, deal_count: 100, created_at: 130,
    },
  });

  const { data: companiesData, isLoading, error, isError: companiesFailed, refetch: refetchCompanies, isPlaceholderData: stale } = useQuery({
    queryKey: ['companies', debounced],
    queryFn: () => companiesApi.list(debounced || undefined),
    ...keepPrevious,
  });
  const companies = companiesData ?? [];

  // The migration is opt-in, so a 503 here means "not set up yet", not broken.
  const needsMigration = (error as any)?.response?.status === 503;

  const columns = layout.order
    .map((id) => ALL_COLUMNS.find((c) => c.id === id))
    .filter(Boolean) as ColumnDef[];

  const handleSort = (k: SortKey) => {
    if (k === sortBy) { setSortDir((d) => (d === 'asc' ? 'desc' : 'asc')); return; }
    setSortBy(k);
    // Counts and money read best biggest-first; names and places A–Z.
    const numeric = k === 'contact_count' || k === 'deal_count' || k === 'open_value' || k === 'created_at';
    setSortDir(numeric ? 'desc' : 'asc');
  };

  // A company deleted from its own page stays out of this list while the
  // undo bar counts down.
  const gone = usePendingRemoval();
  const rows = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return companies.filter((c: any) => !gone.hidden(c.id)
      && (!industry || c.industry === industry)
      && (!sizeFilter || c.size === sizeFilter)
      && (!place || c.location === place)).sort((a: any, b: any) => {
      if (sortBy === 'created_at') {
        return (new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) * dir;
      }
      const av = a[sortBy];
      const bv = b[sortBy];
      if (typeof av === 'number' || typeof bv === 'number') return ((av ?? 0) - (bv ?? 0)) * dir;
      // Blanks sort last whichever way the column points — an empty industry
      // is never the answer to "sort by industry".
      if (!av && !bv) return 0;
      if (!av) return 1;
      if (!bv) return -1;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }, [companies, sortBy, sortDir, gone, industry, sizeFilter, place]);

  const facet = (key: 'industry' | 'size' | 'location') =>
    [...new Set((companies as any[]).map((c) => c[key]).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b));
  const industries = useMemo(() => facet('industry'), [companies]); // eslint-disable-line react-hooks/exhaustive-deps
  const sizes = useMemo(() => facet('size'), [companies]); // eslint-disable-line react-hooks/exhaustive-deps
  const places = useMemo(() => facet('location'), [companies]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = !!(industry || sizeFilter || place);

  const totalOpen = useMemo(
    () => companies.reduce((s: number, c: any) => s + (Number(c.open_value) || 0), 0),
    [companies],
  );

  const tableMinWidth =
    GUTTER_W + layout.widthOf(NAME_COL_ID) + columns.reduce((n, c) => n + layout.widthOf(c.id), 0) + ACTIONS_W;

  return (
    <div>
      <PageHeader
        icon={Building2}
        title="Companies"
        description={
          companies.length > 0
            ? `${companies.length} account${companies.length === 1 ? '' : 's'}${totalOpen > 0 ? ` · ${money(totalOpen)} open` : ''}`
            : 'Accounts, their people, and the deals attached to them'
        }
        actions={
          <div className="flex items-center gap-2">
            {rows.length > 0 && (
              <button
                onClick={() => exportCompaniesCsv(rows)}
                className="btn-secondary"
                title="Export the companies shown below as a CSV file"
              >
                Export
              </button>
            )}
            <button onClick={() => setShowNew(true)} className="btn-primary">
              New company
            </button>
          </div>
        }
      />

      {!needsMigration && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput value={search} onChange={onSearch} placeholder="Search companies…" className="w-full sm:w-64" busy={stale} />
          {industries.length > 1 && (
            <select value={industry} onChange={(e) => setIndustry(e.target.value)} aria-label="Industry" className="h-8 max-w-[12rem]">
              <option value="">Any industry</option>
              {industries.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          )}
          {sizes.length > 1 && (
            <select value={sizeFilter} onChange={(e) => setSizeFilter(e.target.value)} aria-label="Headcount" className="h-8 max-w-[10rem]">
              <option value="">Any size</option>
              {sizes.map((v) => <option key={v} value={v}>{v} people</option>)}
            </select>
          )}
          {places.length > 1 && (
            <select value={place} onChange={(e) => setPlace(e.target.value)} aria-label="Location" className="h-8 max-w-[12rem]">
              <option value="">Anywhere</option>
              {places.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          )}
          {filtered && (
            <button type="button" onClick={() => { setIndustry(''); setSizeFilter(''); setPlace(''); }} className="text-caption font-medium text-[var(--indigo-text)] hover:underline">
              Clear filters
            </button>
          )}
          {filtered && <span className="text-caption text-[var(--text-tertiary)] tabular">{rows.length} of {companies.length}</span>}
        </div>
      )}

      {needsMigration ? (
        <div className="panel px-5 py-8 text-center">
          <Building2 className="h-6 w-6 mx-auto text-[var(--text-tertiary)] mb-2" />
          <p className="text-heading font-semibold text-[var(--text-primary)]">Companies aren't set up yet</p>
          <p className="text-body text-[var(--text-tertiary)] mt-1 max-w-md mx-auto">
            Companies are still being switched on for your account. Once they are, your existing contacts are grouped by company here.
            <ForOwner>038_companies.sql, then preview the backfill</ForOwner>
          </p>
        </div>
      ) : isLoading ? (
        <div className="panel p-3 space-y-1.5">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Skeleton key={i} className="h-9 w-full" />)}
        </div>
      ) : companiesFailed && !companiesData ? (
        <InlineError error={error} onRetry={() => refetchCompanies()} />
      ) : companies.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Building2}
            title={debounced ? `No companies match “${debounced}”` : 'No companies yet'}
            description={
              debounced
                ? 'Try a different name, domain or industry.'
                : "Companies group your contacts by where they work. Create one, or run the backfill to build them from the company names already on your contacts."
            }
            actionLabel="New company"
            onAction={() => setShowNew(true)}
          />
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <div className="overflow-x-auto">
            <table
              className="border-separate border-spacing-0 text-left table-fixed w-full"
              style={{ minWidth: tableMinWidth }}
            >
              <colgroup>
                <col style={{ width: GUTTER_W }} />
                <col style={{ width: layout.widthOf(NAME_COL_ID) }} />
                {columns.map((col) => <col key={col.id} style={{ width: layout.widthOf(col.id) }} />)}
                {/* Filler — soaks up slack so the set widths stay exact */}
                <col />
                <col style={{ width: ACTIONS_W }} />
              </colgroup>

              <thead>
                <tr>
                  <th className="sticky left-0 z-[3] bg-[var(--bg-muted)] border-b border-[var(--border-subtle)] pl-3 pr-2 py-[7px]"><span className="sr-only">Row</span></th>
                  <th className="relative sticky left-[44px] z-[3] bg-[var(--bg-muted)] border-b border-[var(--border-subtle)] px-3 py-[7px] shadow-[inset_-1px_0_0_var(--border-subtle)]">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <Building2 className="h-3 w-3 flex-shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.9} />
                      <SortableHeader label="Company" colKey="name" sortBy={sortBy} sortDir={sortDir} onSort={handleSort} />
                    </span>
                    <ResizeHandle
                      onPointerDown={(e) => layout.startResize(NAME_COL_ID, e)}
                      onDoubleClick={() => layout.resetWidth(NAME_COL_ID)}
                    />
                  </th>

                  {columns.map((col) => (
                    <DraggableHeader key={col.id} id={col.id} layout={layout}>
                      {col.icon && <col.icon className="h-3 w-3 flex-shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.9} />}
                      {col.sortKey
                        ? <SortableHeader label={col.label} colKey={col.sortKey} sortBy={sortBy} sortDir={sortDir} onSort={handleSort} />
                        : <span className="text-caption font-medium text-[var(--text-tertiary)] truncate">{col.label}</span>}
                    </DraggableHeader>
                  ))}

                  <th aria-hidden="true" className="bg-[var(--bg-muted)] border-b border-[var(--border-subtle)]" />
                  <th className="relative sm:sticky sm:right-0 z-[3] bg-[var(--bg-muted)] border-b border-[var(--border-subtle)] px-2 py-2 shadow-[inset_1px_0_0_var(--border-subtle)]"><span className="sr-only">Find people</span></th>
                </tr>
              </thead>

              <tbody>
                {rows.map((c: Company, rowIdx: number) => (
                  <tr
                    key={c.id}
                    onClick={(e) => {
                      // Same gesture as the contacts table: peek by default,
                      // full page in a new tab when you mean to stay there.
                      if (e.metaKey || e.ctrlKey) { window.open(`/companies/${c.id}`, '_blank'); return; }
                      openPeek('company', c.id);
                    }}
                    className="group cursor-pointer transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                  >
                    <td className="sticky left-0 z-[1] bg-[var(--bg-surface)] group-hover:bg-[var(--bg-hover)] pl-3 pr-2 py-1.5 border-b border-[var(--border-subtle)]">
                      <span className="text-micro tabular text-[var(--text-tertiary)] select-none">{rowIdx + 1}</span>
                    </td>

                    <td className="sticky left-[44px] z-[1] bg-[var(--bg-surface)] group-hover:bg-[var(--bg-hover)] px-3 py-1.5 border-b border-[var(--border-subtle)] shadow-[inset_-1px_0_0_var(--border-subtle)]">
                      {/* The row opens on a mouse click anywhere; the name is the keyboard path. */}
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); openPeek('company', c.id); }}
                        className="flex w-full min-w-0 items-center gap-2.5 rounded text-left"
                      >
                        <CompanyLogo domain={c.domain || (c as any).website} name={c.name} />
                        <span className="text-body font-medium text-[var(--text-primary)] truncate">{c.name}</span>
                      </button>
                    </td>

                    {columns.map((col) => (
                      <td
                        key={col.id}
                        className={cn(
                          'px-3 py-1.5 border-b border-[var(--border-subtle)] text-body text-[var(--text-secondary)] truncate',
                          col.align === 'right' && 'text-right',
                        )}
                      >
                        {col.render(c)}
                      </td>
                    ))}

                    <td className="border-b border-[var(--border-subtle)]" />
                    <td className="relative sm:sticky sm:right-0 z-[1] bg-[var(--bg-surface)] group-hover:bg-[var(--bg-hover)] px-2 py-1.5 border-b border-[var(--border-subtle)] shadow-[inset_1px_0_0_var(--border-subtle)] text-right">
                      {/* Straight to the people who work there, in the
                          Prospector, with the company filled in. Nothing is
                          searched until Search is pressed. */}
                      {c.domain || c.name ? (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); navigate(`/prospector?company=${encodeURIComponent(c.domain || c.name)}`); }}
                          title={`Find people at ${c.name} in the Prospector`}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-caption font-medium text-[var(--indigo-text)] [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--indigo-subtle)] transition-opacity"
                        >
                          <UserSearch className="h-3.5 w-3.5" /> Find people
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showNew && <NewCompanyModal onClose={() => setShowNew(false)} />}
    </div>
  );
}
