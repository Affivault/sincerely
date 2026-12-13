import { useCallback, useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { cn } from '../../lib/utils';

/* Every open modal/overlay in mount order; the last one is the one on screen
   on top. Escape is a document-level listener, so without this every open
   overlay hears the same keypress — confirming a delete from inside an editor
   would close the confirmation *and* the editor behind it, discarding
   unsaved edits. PeekDrawer pushes onto this same stack so a Modal opened
   from within a Peek — and not the Peek itself — is what Escape closes. */
export const openModals: object[] = [];

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  footer?: ReactNode;
}

export function Modal({ isOpen, onClose, title, description, children, size = 'md', footer }: ModalProps) {
  const identity = useRef({});
  const panelRef = useRef<HTMLDivElement>(null);
  const descId = useId();

  /*
   * Only the dialog on top may hold Tab.
   *
   * Same rule the Escape handling below already follows, and for the same
   * reason: a confirmation opened from inside an editor sits over it, and
   * if the editor kept trapping focus it would pull the cursor straight
   * back out of the confirmation - worse than no trap at all.
   */
  const isTopmost = useCallback(
    () => openModals[openModals.length - 1] === identity.current,
    [],
  );
  useFocusTrap(panelRef, isOpen, { topmost: isTopmost });
  // Most callers pass an inline `onClose`, which gets a new identity on every
  // parent render. Keeping it in the stack effect's deps below would tear
  // down and rebuild that effect on any re-render while the modal is open —
  // popping this modal off `openModals` and pushing it back on top, silently
  // jumping it back above a dialog stacked over it (e.g. a confirm()). Route
  // calls through a ref instead so the effect only depends on `isOpen`.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    // Only the outermost modal restores scrolling — a stacked modal closing
    // must not hand the page back its scrollbar while its parent is still up.
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { if (openModals.length <= 1) document.body.style.overflow = original; };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const self = identity.current;
    openModals.push(self);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (openModals[openModals.length - 1] !== self) return;
      onCloseRef.current();
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      const at = openModals.lastIndexOf(self);
      if (at !== -1) openModals.splice(at, 1);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const sizes = {
    sm:  'max-w-sm',
    md:  'max-w-md',
    lg:  'max-w-xl',
    xl:  'max-w-3xl',
    '2xl': 'max-w-5xl',
  };

  return createPortal(
    <div className="fixed inset-0 z-[58] flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-[rgba(24,25,29,0.32)] backdrop-blur-[2px] animate-fade-in"
        onClick={onClose}
      />

      {/* Panel — frosted glass over the dimmed workspace */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby={description ? descId : undefined}
        /* Focusable by script, not by Tab: somewhere for the cursor to
           land in a dialog that has no fields of its own. */
        tabIndex={-1}
        className={cn(
          'relative w-full max-h-[90vh] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-xl)]',
          sizes[size]
        )}
        style={{ animation: 'cmdkIn 200ms var(--ease-out) both' }}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-5 pt-5 pb-4 border-b border-[var(--border-subtle)] flex-shrink-0">
          <div className="min-w-0">
            <h2 className="text-heading font-semibold text-[var(--text-primary)] tracking-tight leading-tight">
              {title}
            </h2>
            {description && (
              <p id={descId} className="text-body text-[var(--text-secondary)] mt-0.5 leading-snug">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ml-3 -mr-1 -mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors duration-150"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-5 overflow-y-auto flex-1">
          {children}
        </div>

        {/* Footer — only if provided */}
        {footer && (
          <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2 flex-shrink-0 bg-[color:color-mix(in_srgb,var(--bg-elevated)_60%,transparent)]">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
