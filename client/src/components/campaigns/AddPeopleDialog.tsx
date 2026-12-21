import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Check, Search, Users, X, Plus, Loader2 } from 'lucide-react';
import type { ContactWithTags } from '@lemlist/shared';
import { contactsApi } from '../../api/contacts.api';
import { Avatar } from '../shared/Avatar';
import { keepPrevious } from '../../lib/listQuery';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { blockedProps } from '../../lib/blockedAction';
import { cn } from '../../lib/utils';

/*
 * Picking who a campaign goes to.
 *
 * It used to be a checklist where every tick changed the campaign at once,
 * with lists on a second tab. Now it reads like choosing people: where to
 * look on the left (everyone, or one of your lists), who is there on the
 * right with what they do and where, and what you have picked collecting
 * at the bottom until you add them. People already in the campaign say so
 * and cannot be picked twice.
 */

interface ListLike { id: string; name: string; contact_count?: number | null }

interface AddPeopleDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** Contact ids already in the campaign. */
  alreadyIn: string[];
  lists: ListLike[];
  onAdd: (ids: string[]) => void;
  /** Adds a whole list (all pages), as the Audience page does. */
  onAddList: (listId: string) => Promise<void> | void;
  addingListId?: string | null;
}

const PAGE = 100;

export function AddPeopleDialog({ isOpen, onClose, alreadyIn, lists, onAdd, onAddList, addingListId }: AddPeopleDialogProps) {
  const [source, setSource] = useState<string | null>(null); // null = everyone
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [picked, setPicked] = useState<Map<string, ContactWithTags>>(new Map());
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Tab stays inside the dialog, and focus goes back where it came from.
  useFocusTrap(panelRef, isOpen);
  // Held in a ref: the parent passes a new function each render, and the
  // reset below must run when the dialog opens, not on every render.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 200);
    return () => clearTimeout(t);
  }, [search]);

  // A fresh start each time it opens.
  useEffect(() => {
    if (!isOpen) return;
    setPicked(new Map());
    setSearch('');
    setSource(null);
    const t = setTimeout(() => searchRef.current?.focus(), 50);
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    document.addEventListener('keydown', esc);
    return () => { clearTimeout(t); document.removeEventListener('keydown', esc); };
  }, [isOpen]);

  const { data, isFetching } = useQuery({
    queryKey: ['contacts', 'picker', source, debounced],
    queryFn: () => contactsApi.list({ limit: PAGE, search: debounced || undefined, list_id: source || undefined }),
    enabled: isOpen,
    ...keepPrevious,
  });
  const people: ContactWithTags[] = data?.data || [];
  const total: number = (data as any)?.total ?? people.length;

  const inCampaign = useMemo(() => new Set(alreadyIn), [alreadyIn]);
  const pickable = people.filter((p) => !inCampaign.has(p.id));
  const allShownPicked = pickable.length > 0 && pickable.every((p) => picked.has(p.id));

  const toggle = (p: ContactWithTags) => {
    if (inCampaign.has(p.id)) return;
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(p.id)) next.delete(p.id); else next.set(p.id, p);
      return next;
    });
  };
  const toggleAllShown = () => {
    setPicked((prev) => {
      const next = new Map(prev);
      if (allShownPicked) pickable.forEach((p) => next.delete(p.id));
      else pickable.forEach((p) => next.set(p.id, p));
      return next;
    });
  };

  const list = source ? lists.find((l) => l.id === source) : null;
  const pickedList = [...picked.values()];

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[58] flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[rgba(24,25,29,0.32)] backdrop-blur-[2px] animate-fade-in" onClick={onClose} />
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Add people"
        className="relative flex h-[min(680px,90vh)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-xl)]"
        style={{ animation: 'cmdkIn 200ms var(--ease-out) both' }}
      >
        {/* Search is the header: it is the first thing anyone does here. */}
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-5 h-14 flex-shrink-0">
          <Search className="h-4 w-4 text-[var(--text-tertiary)] flex-shrink-0" />
          <input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search people"
            placeholder={list ? `Search ${list.name}` : 'Search by name, email, company or job title'}
            className="h-full min-w-0 flex-1 bg-transparent text-strong text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none"
          />
          {isFetching && <Loader2 className="h-4 w-4 animate-spin text-[var(--text-tertiary)]" />}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* Where to look */}
          <nav aria-label="Where to look" className="hidden w-56 flex-shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-app)] p-2 sm:block">
            <SourceButton active={source === null} onClick={() => setSource(null)} icon={<Users className="h-3.5 w-3.5" />} label="Everyone" />
            {lists.length > 0 && (
              <p className="px-2.5 pb-1 pt-4 text-caption font-medium text-[var(--text-tertiary)]">Your lists</p>
            )}
            {lists.map((l) => (
              <SourceButton
                key={l.id}
                active={source === l.id}
                onClick={() => setSource(l.id)}
                icon={<span className="flex h-3.5 w-3.5 items-center justify-center rounded bg-[var(--indigo-subtle)] text-micro font-bold text-[var(--indigo-text)]">{l.name.slice(0, 1).toUpperCase()}</span>}
                label={l.name}
                count={l.contact_count ?? undefined}
              />
            ))}
          </nav>

          {/* Who is there */}
          <div className="flex min-w-0 flex-1 flex-col">
            {list && (
              <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--indigo-subtle)_50%,transparent)] px-5 py-3">
                <p className="min-w-0 flex-1 text-body text-[var(--text-secondary)]">
                  <span className="font-semibold text-[var(--text-primary)]">{list.name}</span> has {(list.contact_count ?? total).toLocaleString()} people.
                </p>
                <button
                  type="button"
                  disabled={addingListId === list.id}
                  onClick={async () => { await onAddList(list.id); onClose(); }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--indigo)] px-3 text-caption font-medium text-[var(--on-indigo)] hover:bg-[var(--indigo-hover)] disabled:opacity-60 transition-colors"
                >
                  {addingListId === list.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  Add the whole list
                </button>
              </div>
            )}

            <div className="flex items-center gap-3 px-5 pt-3 pb-2">
              <p className="flex-1 text-caption text-[var(--text-tertiary)]">
                {people.length === 0 && !isFetching
                  ? ''
                  : total > people.length
                    ? `Showing ${people.length} of ${total.toLocaleString()}. Search to find anyone else.`
                    : `${total.toLocaleString()} ${total === 1 ? 'person' : 'people'}`}
              </p>
              {pickable.length > 0 && (
                <button type="button" onClick={toggleAllShown} className="text-caption font-semibold text-[var(--indigo-text)] hover:underline">
                  {allShownPicked ? 'Unpick these' : `Pick all ${pickable.length} shown`}
                </button>
              )}
            </div>

            <ul className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" aria-label="People">
              {people.map((p) => {
                const name = [p.first_name, p.last_name].filter(Boolean).join(' ');
                const role = [p.job_title, p.company].filter(Boolean).join(' at ');
                const already = inCampaign.has(p.id);
                const on = picked.has(p.id);
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={already || on}
                      {...blockedProps(already ? 'Already in this campaign' : null, () => toggle(p))}
                      className={cn(
                        'group flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                        already ? 'cursor-default' : on ? 'bg-[var(--indigo-subtle)]' : 'hover:bg-[var(--bg-hover)]',
                      )}
                    >
                      <span className={cn(
                        'flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-full border transition-colors',
                        already ? 'border-transparent bg-[var(--bg-elevated)] text-[var(--text-tertiary)]'
                          : on ? 'border-[var(--indigo)] bg-[var(--indigo)] text-[var(--on-indigo)]'
                          : 'border-[var(--border-strong)] text-transparent group-hover:border-[var(--indigo)]',
                      )}>
                        <Check className="h-3 w-3" strokeWidth={3} />
                      </span>
                      <Avatar name={name || p.email} email={p.email} size="lg" />
                      <span className="min-w-0 flex-1">
                        <span className={cn('block truncate text-body font-medium', already ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-primary)]')}>{name || p.email}</span>
                        <span className="block truncate text-caption text-[var(--text-tertiary)]">{role || p.email}</span>
                      </span>
                      {already
                        ? <span className="flex-shrink-0 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-micro font-medium text-[var(--text-tertiary)]">In campaign</span>
                        : role && <span className="hidden flex-shrink-0 truncate text-caption text-[var(--text-tertiary)] md:block md:max-w-[200px]">{p.email}</span>}
                    </button>
                  </li>
                );
              })}
              {people.length === 0 && !isFetching && (
                <li className="px-4 py-16 text-center">
                  <p className="text-body font-medium text-[var(--text-primary)]">{debounced ? `No one matches "${debounced}"` : 'No one here yet'}</p>
                  <p className="mt-0.5 text-caption text-[var(--text-tertiary)]">{debounced ? 'Try a name, a company or part of an email.' : 'Import people from a CSV to add them.'}</p>
                </li>
              )}
            </ul>
          </div>
        </div>

        {/* What has been picked, until it is added. */}
        <div className="flex items-center gap-3 border-t border-[var(--border-subtle)] px-5 py-3 flex-shrink-0">
          {pickedList.length > 0 ? (
            <>
              <span className="flex -space-x-1.5">
                {pickedList.slice(-5).map((p) => (
                  <Avatar key={p.id} name={[p.first_name, p.last_name].filter(Boolean).join(' ') || p.email} email={p.email} size="md" className="ring-2 ring-[var(--bg-surface)]" />
                ))}
              </span>
              <p className="min-w-0 flex-1 text-body text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">{pickedList.length} picked</span>
                <button type="button" onClick={() => setPicked(new Map())} className="ml-2 text-caption text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">Clear</button>
              </p>
            </>
          ) : (
            <p className="flex-1 text-caption text-[var(--text-tertiary)]">Pick people to add them to this campaign.</p>
          )}
          <button type="button" onClick={onClose} className="btn-secondary">Cancel</button>
          <button
            type="button"
            disabled={pickedList.length === 0}
            onClick={() => { onAdd(pickedList.map((p) => p.id)); onClose(); }}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[var(--indigo)] px-4 text-strong font-medium text-[var(--on-indigo)] hover:bg-[var(--indigo-hover)] disabled:bg-[var(--bg-elevated)] disabled:text-[var(--text-tertiary)] transition-colors"
          >
            {pickedList.length === 0 ? 'Add people' : `Add ${pickedList.length} ${pickedList.length === 1 ? 'person' : 'people'}`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function SourceButton({ active, onClick, icon, label, count }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; count?: number }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-body transition-colors',
        active ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
      )}
    >
      <span className="flex-shrink-0 text-[var(--text-tertiary)]">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && <span className="text-caption tabular text-[var(--text-tertiary)]">{count.toLocaleString()}</span>}
    </button>
  );
}
