import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { TONE, type Tone } from './tone';

/**
 * A message about the state of things - the one way the app says
 * "this has stopped", "worth a look" or "all is well".
 *
 * White, not tinted, with no coloured edge: the icon alone carries the
 * tone, so a page with two notices on it is not two coloured slabs, and a
 * warning reads as a warning because of the words and the mark beside them.
 *
 * `card` sits in a page's flow; `band` runs edge to edge inside a pane
 * (the inbox list, a drawer) with a hairline under it.
 */
export function Notice({
  tone = 'neutral',
  icon: Icon,
  title,
  children,
  action,
  onDismiss,
  variant = 'card',
  live = false,
  className,
  ...rest
}: {
  tone?: Tone;
  icon?: LucideIcon;
  /** The headline, when there is one; otherwise `children` is the message. */
  title?: ReactNode;
  children?: ReactNode;
  /** A link or button, set on the right. */
  action?: ReactNode;
  onDismiss?: () => void;
  variant?: 'card' | 'band';
  /**
   * Set when the notice appears or changes while the person is on the page
   * (a result, a status that flips) so a screen reader announces it. Static
   * notices that are simply part of the page stay silent; a negative notice
   * is always announced as an alert.
   */
  live?: boolean;
  className?: string;
  [key: `data-${string}`]: string | undefined;
}) {
  return (
    <div
      role={tone === 'negative' ? 'alert' : live ? 'status' : undefined}
      className={cn(
        'relative flex items-start gap-2.5 bg-[var(--bg-surface)] px-3 py-2.5',
        variant === 'card'
          ? 'rounded-lg border border-[var(--border-subtle)]'
          : 'border-b border-[var(--border-subtle)] flex-shrink-0',
        className,
      )}
      {...rest}
    >
      {Icon && (
        <span aria-hidden className={cn('flex h-[22px] w-[22px] flex-shrink-0 items-center justify-center rounded-full', TONE[tone].bg, TONE[tone].icon)}>
          <Icon className="h-3 w-3" strokeWidth={2.25} />
        </span>
      )}
      <div className="min-w-0 flex-1 text-body leading-relaxed text-[var(--text-primary)]">
        {title && <p className="font-semibold leading-snug">{title}</p>}
        {children && <div className={cn(title && 'mt-0.5 text-caption text-[var(--text-secondary)]')}>{children}</div>}
      </div>
      {action && <div className="flex-shrink-0 self-center">{action}</div>}
      {onDismiss && (
        <button type="button" onClick={onDismiss} title="Dismiss" aria-label="Dismiss" className="inline-flex h-6 w-6 items-center justify-center flex-shrink-0 self-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

/** The action inside a notice: an ink text link. */
export function NoticeAction({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...props} className={cn('text-body font-semibold text-[var(--indigo-text)] hover:underline underline-offset-2 disabled:opacity-50', props.className)}>
      {children}
    </button>
  );
}
