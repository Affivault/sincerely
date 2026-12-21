import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { prefetchHref } from '../../lib/prefetch';
import type { Section, SectionTab } from '../../lib/sections';
import { cn } from '../../lib/utils';
import { useActiveIntoView } from '../../hooks/useActiveIntoView';
import { useMomentsCount } from '../../hooks/useMomentsCount';

/**
 * The pages of the place you are in, as one row of tabs under the header.
 *
 * It is what lets the sidebar be six rows: Templates, Revenue or Booking
 * links are no longer entries to find in a long rail, they are one click
 * along from wherever you already are. Sticky, so switching never needs a
 * scroll back to the top.
 */
export const SECTION_BAR_H = 48;

export function SectionBar({ section, active }: { section: Section; active: SectionTab | null }) {
  const strip = useActiveIntoView<HTMLDivElement>(active?.href);
  const momentsCount = useMomentsCount();

  /*
   * The pages beside this one are the likeliest next click, and they are
   * sitting in plain view. Their code is fetched once the page has settled,
   * so moving along the tabs never waits on a download. Same rules as hover
   * prefetching: once per chunk, capped, and never on Save-Data or 2G.
   */
  useEffect(() => {
    const idle: (cb: () => void) => number =
      (window as any).requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1200));
    const cancel: (id: number) => void = (window as any).cancelIdleCallback ?? window.clearTimeout;
    const id = idle(() => {
      for (const tab of section.tabs) if (!tab.hidden && tab.href !== active?.href) prefetchHref(tab.href);
    });
    return () => cancel(id);
  }, [section, active?.href]);

  return (
    <nav
      aria-label={section.name}
      className="sticky z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      style={{ height: SECTION_BAR_H, top: 'var(--frame-top, 56px)' }}
    >
      <div ref={strip} className="h-full max-w-[1760px] mx-auto flex items-stretch gap-0.5 px-2 sm:px-4 lg:px-6 overflow-x-auto scrollbar-none">
        {/* The place, as a page header: its icon and name, then its views. */}
        <span className="hidden md:flex items-center gap-2 pr-3 mr-1 flex-shrink-0">
          <span aria-hidden className="flex h-[22px] w-[22px] items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
            <section.icon className="h-3.5 w-3.5" strokeWidth={1.9} />
          </span>
          <span className="text-strong font-semibold text-[var(--text-primary)]">{section.name}</span>
        </span>
        <span aria-hidden className="hidden md:block my-3.5 mr-2 w-px flex-shrink-0 bg-[var(--border-subtle)]" />
        {section.tabs.filter((tab) => !tab.hidden || active?.href === tab.href).map((tab) => {
          const on = active?.href === tab.href;
          return (
            <Link
              key={tab.href}
              to={tab.href}
              aria-current={on ? 'page' : undefined}
              className={cn(
                'my-auto flex h-7 items-center gap-1.5 px-2 text-strong font-medium whitespace-nowrap transition-colors flex-shrink-0 rounded-md',
                on
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <tab.icon className={cn('h-3.5 w-3.5', on ? 'opacity-90' : 'opacity-70')} strokeWidth={1.8} />
              {tab.label}
              {tab.href === '/moments' && momentsCount > 0 && (
                <span
                  className="min-w-[18px] h-[18px] px-1 inline-flex items-center justify-center rounded bg-[var(--indigo)] text-[var(--on-indigo)] text-micro font-semibold leading-none tabular-nums"
                  aria-label={`${momentsCount} new`}
                >
                  {momentsCount > 99 ? '99+' : momentsCount}
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
