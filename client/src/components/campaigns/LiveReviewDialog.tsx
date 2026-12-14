import { useId } from 'react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Toggle } from '../ui/Toggle';
import { Spinner } from '../ui/Spinner';
import { cn } from '../../lib/utils';
import type { LiveEditLine, LiveEditPreview } from '../../api/campaigns.api';

const DOT: Record<LiveEditLine['kind'], string> = {
  added: 'bg-emerald-500',
  reworded: 'bg-[var(--indigo)]',
  timing: 'bg-[var(--indigo)]',
  changed: 'bg-[var(--indigo)]',
  moved: 'bg-[var(--indigo)]',
  removed: 'bg-rose-500',
  settings: 'bg-[var(--text-tertiary)]',
  finished: 'bg-emerald-500',
};

interface Props {
  isOpen: boolean;
  onClose: () => void;
  loading: boolean;
  preview: LiveEditPreview | null;
  /** Mailbox and people changes, which the builder knows and the server does not need to plan. */
  extraLines: LiveEditLine[];
  includeFinished: boolean;
  onIncludeFinished: (on: boolean) => void;
  onConfirm: () => void;
  saving: boolean;
}

/**
 * What a save to a running campaign will do, in people, before it is made.
 * One line per change, from the same planner the save itself uses, so what
 * is shown is what happens.
 */
export function LiveReviewDialog({ isOpen, onClose, loading, preview, extraLines, includeFinished, onIncludeFinished, onConfirm, saving }: Props) {
  const finishedId = useId();
  const lines = [...(preview?.lines || []), ...extraLines];
  const finished = preview?.finished_eligible || 0;
  const nothing = !loading && lines.length === 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Review changes before they go live"
      description="Nothing is sent twice, and emails already sent stay as they were."
      size="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <span className="text-caption text-[var(--text-tertiary)]">
            {preview && preview.people_reached > 0 && `Reaches ${preview.people_reached.toLocaleString()} people still in the campaign. Step and setting changes can be undone for 10 minutes${extraLines.length ? '; mailbox and people changes cannot' : ''}.`}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={onClose} disabled={saving}>Keep editing</Button>
            <Button onClick={onConfirm} disabled={loading || saving || nothing}>
              {saving ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </div>
      }
    >
      <div data-live-review className="space-y-4">
        {loading ? (
          <div className="flex items-center gap-2 py-6 text-body text-[var(--text-secondary)]">
            <Spinner size="sm" /> Working out who each change reaches…
          </div>
        ) : nothing ? (
          <p className="py-4 text-body text-[var(--text-secondary)]">Nothing has changed yet.</p>
        ) : (
          <ul className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)]">
            {lines.map((line, i) => (
              <li key={i} className="flex items-start gap-3 px-3.5 py-2.5">
                <span aria-hidden className={cn('mt-[7px] h-1.5 w-1.5 flex-shrink-0 rounded-full', DOT[line.kind])} />
                <span className="text-body text-[var(--text-primary)]">{line.text}</span>
              </li>
            ))}
          </ul>
        )}

        {!loading && finished > 0 && (
          <div className="flex items-start justify-between gap-4 rounded-lg bg-[var(--bg-elevated)] px-3.5 py-3">
            <div>
              <p id={finishedId} className="text-body font-medium text-[var(--text-primary)]">
                Also send the new last step to the {finished.toLocaleString()} {finished === 1 ? 'person' : 'people'} who finished without replying?
              </p>
              <p className="mt-0.5 text-caption text-[var(--text-secondary)]">
                Off by default. People who replied, bounced or unsubscribed are never included.
              </p>
            </div>
            <Toggle checked={includeFinished} onChange={onIncludeFinished} aria-labelledby={finishedId} />
          </div>
        )}
      </div>
    </Modal>
  );
}
