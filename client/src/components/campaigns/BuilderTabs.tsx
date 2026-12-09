import { useRef, type KeyboardEvent } from 'react';
import { cn } from '../../lib/utils';

export interface BuilderTab {
  id: number;
  label: string;
  /** The live fact under the label: "2 emails", "12 people", "Ready". */
  fact: string;
  tone: 'neutral' | 'ok' | 'warn';
}

/**
 * The builder's sections as tabs, each carrying what it currently holds.
 * A stepper says where you are; these say what you have, so the bar is
 * a summary of the campaign as much as navigation. Arrow keys move along
 * them (WAI-ARIA tabs, automatic activation).
 */
export function BuilderTabs({ tabs, active, onChange, idPrefix, className, numbered = true }: {
  tabs: BuilderTab[];
  active: number;
  /** Steps you walk in order are numbered; views you switch between are not. */
  numbered?: boolean;
  onChange: (id: number) => void;
  idPrefix: string;
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, pos: number) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (pos + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (pos - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    refs.current[next]?.focus();
    onChange(tabs[next].id);
  };

  return (
    <div role="tablist" aria-label="Campaign sections" className={cn('flex items-stretch', className)}>
      {tabs.map((t, pos) => {
        const selected = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => { refs.current[pos] = el; }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${t.id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${t.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKeyDown(e, pos)}
            data-builder-tab={t.label}
            className={cn(
              'bld-tab group flex min-w-0 flex-1 sm:flex-none flex-col items-start justify-center gap-0.5 px-3 sm:px-4 py-2.5 text-left outline-none',
              'focus-visible:bg-[var(--bg-hover)] rounded-t-md transition-colors',
            )}
          >
            <span className={cn(
              'flex items-center gap-1.5 text-strong font-medium transition-colors',
              selected ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]',
            )}>
              {numbered && <span className="tabular-nums text-[var(--text-tertiary)] font-normal">{pos + 1}</span>}
              {t.label}
            </span>
            <span className={cn(
              'flex max-w-full items-center gap-1 truncate text-caption tabular-nums',
              t.tone === 'warn' ? 'text-amber-700 dark:text-amber-400'
                : t.tone === 'ok' ? 'text-[var(--text-secondary)]'
                : 'text-[var(--text-tertiary)]',
            )}>
              {t.tone === 'warn' && <span aria-hidden className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-amber-500" />}
              <span className="truncate">{t.fact}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
