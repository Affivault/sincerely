import { Search, Menu, X, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useCommandPalette } from '../../context/CommandPaletteContext';
import { useSidebar } from '../../context/SidebarContext';
import { SincerelyLogo } from '../SincerelyLogo';
import { AccountMenu, CreateButton, CreateMenu } from './ShellMenus';

/** Height of the top bar on a phone or narrow tablet. */
export const HEADER_H = 56;
/** Height of the top bar on a desktop. */
export const DESK_HEADER_H = 52;
/** Width of the logo zone; the expanded sidebar is the same width. */
const LOGO_ZONE_W = 240;

/**
 * The top bar.
 *
 * The wordmark lives here, never in the sidebar, so collapsing the sidebar
 * only ever folds the navigation below it: the logo and the button that
 * folds it stay exactly where they are (owner's rule, PR 212 and again
 * 2026-12-22). On a desktop the bar also carries search and Create; below
 * the breakpoint the sidebar is a drawer and the bar opens it.
 */
export function Header() {
  const { user } = useAuth();
  const { openPalette } = useCommandPalette();
  const { toggle, narrow, drawerOpen, collapsed } = useSidebar();
  if (!narrow) {
    return (
      <header
        className="fixed top-0 inset-x-0 z-50 flex items-center border-b border-[var(--border-subtle)] bg-[var(--bg-app)]"
        style={{ height: DESK_HEADER_H }}
      >
        {/* The logo zone keeps one width whatever the sidebar does, so the
            wordmark never moves. Its left edge lines up with the nav icons. */}
        <div className="flex h-full flex-shrink-0 items-center justify-between pl-5 pr-3" style={{ width: LOGO_ZONE_W }}>
          <a href="/" aria-label="Sincerely home" className="flex items-center rounded-md focus-visible:outline-none focus-visible:shadow-[var(--ring-button)]">
            <SincerelyLogo />
          </a>
          <button
            onClick={toggle}
            type="button"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            aria-controls="app-sidebar"
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {collapsed ? <PanelLeftOpen aria-hidden className="h-4 w-4" /> : <PanelLeftClose aria-hidden className="h-4 w-4" />}
          </button>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-2 pl-8 pr-4">
          <button
            type="button"
            onClick={openPalette}
            aria-label="Search or jump to"
            className="group flex h-8 w-full max-w-[380px] items-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-left transition-colors hover:border-[var(--border-strong)]"
          >
            <Search className="h-3.5 w-3.5 flex-shrink-0 text-[var(--text-tertiary)]" />
            <span className="flex-1 truncate text-body text-[var(--text-tertiary)] group-hover:text-[var(--text-secondary)]">Search or jump to</span>
            <kbd className="kbd">⌘K</kbd>
          </button>
          <div className="ml-auto flex items-center">
            <CreateMenu placement="below-right" trigger={(t, o, tp) => <CreateButton toggle={t} open={o} triggerProps={tp} />} />
          </div>
        </div>
      </header>
    );
  }

  return (
    <header
      className="fixed top-0 inset-x-0 z-50 flex items-center gap-1 border-b border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-app)_90%,transparent)] backdrop-blur-xl px-2"
      style={{ height: HEADER_H }}
    >
      <button
        onClick={toggle}
        aria-label={drawerOpen ? 'Close menu' : 'Open menu'}
        aria-expanded={drawerOpen}
        aria-controls="app-sidebar"
        className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
      >
        {drawerOpen ? <X className="h-[18px] w-[18px]" /> : <Menu className="h-[18px] w-[18px]" />}
      </button>
      <span className="flex items-center overflow-hidden"><SincerelyLogo /></span>
      <div className="ml-auto flex items-center gap-1">
        <button
          type="button"
          onClick={openPalette}
          aria-label="Search"
          className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          <Search className="h-[17px] w-[17px]" />
        </button>
        <CreateMenu placement="below-right" trigger={(t, o, tp) => <CreateButton toggle={t} open={o} compact triggerProps={tp} />} />
        <AccountMenu
          placement="below-right"
          trigger={(t, _open, tp) => (
            <button {...tp} type="button" onClick={t} aria-label="Account menu" className="ml-1 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--text-primary)] text-caption font-semibold text-[var(--bg-surface)]">
              {user?.email?.charAt(0)?.toUpperCase() || 'U'}
            </button>
          )}
        />
      </div>
    </header>
  );
}
