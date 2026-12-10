import { useSyncExternalStore } from 'react';

/* ═══════════════════════════════════════════════════════════════════════
   Which addresses are being checked right now.

   A paid mailbox check waits on Icypeas and can take most of a minute.
   Until it came back, every badge kept showing the old verdict - usually
   "Risky" from the free check - so a person who had just pressed Verify
   read the stale answer as the result. verificationApi marks the contacts
   it is checking here, and every badge shows "Checking..." for them.
   ═══════════════════════════════════════════════════════════════════════ */

const running = new Map<string, number>();
const listeners = new Set<() => void>();

const notify = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** Marks `ids` as being checked while `run` is in flight. Overlapping runs are counted. */
export async function trackVerifying<T>(ids: string[], run: () => Promise<T>): Promise<T> {
  for (const id of ids) running.set(id, (running.get(id) || 0) + 1);
  notify();
  try {
    return await run();
  } finally {
    for (const id of ids) {
      const n = (running.get(id) || 0) - 1;
      if (n > 0) running.set(id, n); else running.delete(id);
    }
    notify();
  }
}

export function isVerifying(id: string | null | undefined): boolean {
  return !!id && running.has(id);
}

/** True while a check of this contact is running, anywhere in the app. */
export function useVerifying(id: string | null | undefined): boolean {
  return useSyncExternalStore(subscribe, () => isVerifying(id), () => false);
}
