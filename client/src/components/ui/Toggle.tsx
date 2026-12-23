import { cn } from '../../lib/utils';

interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  size?: 'sm' | 'md';
  disabled?: boolean;
  /** Accessible label when there's no visible text label nearby */
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  id?: string;
  className?: string;
}

/**
 * Toggle - the single canonical switch used across the app.
 * Plain on purpose: a flat track, a white knob with a hairline edge, a
 * short linear-ish travel. No inset well, no spring. Accessible
 * via role="switch" + aria-checked so it works with keyboards/AT.
 */
export function Toggle({
  checked,
  onChange,
  size = 'md',
  disabled = false,
  className,
  id,
  ...aria
}: ToggleProps) {
  const dims = size === 'sm'
    ? { track: 'h-4 w-7', knob: 'h-3 w-3', on: 'translate-x-3' }
    : { track: 'h-5 w-9', knob: 'h-4 w-4', on: 'translate-x-4' };

  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      {...aria}
      className={cn(
        'relative inline-flex flex-shrink-0 items-center rounded-full p-[2px] transition-colors duration-150 ease-out',
        // Invisible hit area: the sm track is 18px tall; this makes the target >= 24px (WCAG 2.5.8).
        "after:absolute after:-inset-1 after:content-['']",
        'focus:outline-none focus-visible:shadow-[shadow:var(--ring-button)]',
        // Off track is a control boundary: 3:1 (1.4.11), not the 1.8:1 divider grey.
        checked ? 'bg-[var(--indigo)]' : 'bg-[var(--border-control-hover)]',
        disabled && 'opacity-45 cursor-not-allowed',
        dims.track,
        className
      )}
    >
      <span
        className={cn(
          'inline-block rounded-full shadow-[0_0_0_0.5px_rgba(15,15,25,0.12),0_1px_1px_rgba(15,15,25,0.12)] transition-transform duration-150 ease-out',
          dims.knob,
          // On, the track is ink by day and paper after dark, so the knob is whatever reads on it.
          checked ? `${dims.on} bg-[var(--on-indigo)]` : 'translate-x-0 bg-white'
        )}
      />
    </button>
  );
}
