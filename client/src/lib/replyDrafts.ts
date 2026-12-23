/*
 * Unsent replies and forwards from the inbox, one per message and kind.
 *
 * They live in this tab's sessionStorage: they survive leaving the inbox and
 * reloading, go when the tab closes, and are wiped on sign-out. Keyed by
 * account, so a change of account never shows the last one's words. Storage
 * can throw (private windows, a full quota); the copy in memory carries on.
 */

export interface ReplyDraft { html: string; text: string }

const PREFIX = 'sincerely:reply-drafts:';
const open = new Map<string, Map<string, ReplyDraft>>();

function load(key: string): Map<string, ReplyDraft> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || '[]');
    return new Map(Array.isArray(saved) ? saved.filter((e) => typeof e?.[0] === 'string' && typeof e?.[1]?.html === 'string' && typeof e[1].text === 'string') : []);
  } catch { return new Map(); }
}

export function replyDrafts(userId: string) {
  const key = PREFIX + userId;
  if (!open.has(key)) open.set(key, load(key));
  const all = () => {
    let m = open.get(key);
    if (!m) { m = new Map(); open.set(key, m); }
    return m;
  };
  const save = () => {
    try {
      if (all().size) sessionStorage.setItem(key, JSON.stringify([...all()]));
      else sessionStorage.removeItem(key);
    } catch { /* storage blocked or full */ }
  };
  return {
    get: (id: string) => all().get(id),
    set: (id: string, draft: ReplyDraft) => { all().set(id, draft); save(); },
    delete: (id: string) => { if (all().delete(id)) save(); },
  };
}

/** On sign-out: nobody's words stay behind in the tab. */
export function clearReplyDrafts() {
  open.clear();
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(PREFIX)) sessionStorage.removeItem(k);
  } catch { /* storage blocked */ }
}
