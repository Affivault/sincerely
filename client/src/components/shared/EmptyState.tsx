import { type LucideIcon } from 'lucide-react';
import { Button } from '../ui/Button';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Optional secondary (ghost) action shown next to the primary one */
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center">
      {/* The icon in Sincerely blue, on two soft rings: a designed moment,
          not a grey placeholder. */}
      <div className="relative mb-5 flex h-20 w-20 items-center justify-center" aria-hidden>
        <span className="absolute inset-0 rounded-full bg-[var(--indigo-subtle)] opacity-60" />
        <span className="absolute inset-3 rounded-full bg-[var(--indigo-subtle)]" />
        <span className="relative flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-b from-[var(--brand-grad-from)] to-[var(--brand-grad-to)] text-[var(--on-indigo)] shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_4px_12px_-4px_rgba(42,52,140,0.45)]">
          <Icon className="h-5 w-5" strokeWidth={1.9} />
        </span>
      </div>
      <h2 className="mb-1.5 text-heading font-semibold text-[var(--text-primary)] tracking-[-0.01em]">{title}</h2>
      <p className="mb-5 max-w-sm text-body text-[var(--text-secondary)] leading-relaxed">{description}</p>
      {(actionLabel && onAction) || (secondaryActionLabel && onSecondaryAction) ? (
        <div className="flex items-center gap-2">
          {secondaryActionLabel && onSecondaryAction && (
            <Button onClick={onSecondaryAction} size="sm" variant="secondary">{secondaryActionLabel}</Button>
          )}
          {actionLabel && onAction && (
            <Button onClick={onAction} size="sm">{actionLabel}</Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
   The small one.

   EmptyState is a page-level shape - a 48px icon, a heading, a paragraph
   and a button - and it is absurd inside a 200px dashboard card. So every
   panel that needed a quiet "nothing here yet" wrote its own one-liner
   instead, which is how twenty-four different empty messages ended up in
   the app rather than one.

   Two sanctioned shapes, both shared. A screen picks the size; it does
   not pick the wording, the spacing or the tone.
   ═══════════════════════════════════════════════════════════════════════ */

export function InlineEmpty({ icon: Icon, children, action, className }: {
  /** Optional: a small panel often reads better with just the sentence. */
  icon?: LucideIcon;
  children: React.ReactNode;
  /** A link or button, when there is something to do about it. */
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 px-4 py-8 text-center ${className || ''}`}
      data-inline-empty
    >
      {Icon && (
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--indigo-subtle)] text-[var(--indigo-text)]" aria-hidden>
          <Icon className="h-4 w-4" strokeWidth={1.75} />
        </span>
      )}
      <p className="max-w-xs text-body leading-relaxed text-[var(--text-tertiary)]">{children}</p>
      {action}
    </div>
  );
}
