/* ═══════════════════════════════════════════════════════════════════════
   Email signatures: when one is added, and what will go wrong with it.

   Gmail's model, one signature per inbox: it can go on every email, only on
   new emails, only on replies and forwards, or on nothing (still there to
   insert by hand from the composer). Forwards count as replies, as in Gmail.
   ═══════════════════════════════════════════════════════════════════════ */

export type SignatureUse = 'all' | 'new' | 'replies' | 'none';

export const SIGNATURE_USES: readonly { value: SignatureUse; label: string; hint: string }[] = [
  { value: 'all', label: 'All emails', hint: 'Added to new emails, replies and forwards.' },
  { value: 'new', label: 'New emails only', hint: 'Added when you start a new email. Replies and forwards go without.' },
  { value: 'replies', label: 'Replies & forwards', hint: 'Added when you reply or forward. New emails go without.' },
  { value: 'none', label: 'Don’t add', hint: 'Never added on its own. Insert it from the composer when you want it.' },
];

export function isSignatureUse(v: unknown): v is SignatureUse {
  return v === 'all' || v === 'new' || v === 'replies' || v === 'none';
}

/**
 * The inbox's setting. Before migration 117 there was only `signature_auto`,
 * which meant "add it everywhere", so a row without the new column reads
 * that way.
 */
export function resolveSignatureUse(acct: { signature_use?: unknown; signature_auto?: boolean | null } | null | undefined): SignatureUse {
  if (!acct) return 'none';
  if (isSignatureUse(acct.signature_use)) return acct.signature_use;
  return acct.signature_auto ? 'all' : 'none';
}

/** Whether the signature goes on by itself for this kind of email. */
export function signatureAppliesTo(use: SignatureUse, kind: 'new' | 'reply'): boolean {
  if (use === 'all') return true;
  if (use === 'none') return false;
  return kind === 'new' ? use === 'new' : use === 'replies';
}

/** Short words for where a signature shows up, for summaries. */
export function describeSignatureUse(use: SignatureUse): string {
  switch (use) {
    case 'all': return 'Added to every email';
    case 'new': return 'Added to new emails';
    case 'replies': return 'Added to replies and forwards';
    default: return 'Inserted by hand from the composer';
  }
}

/** Gmail refuses a signature longer than this many characters of HTML. */
export const SIGNATURE_MAX_CHARS = 10_000;

export interface SignatureProblem {
  level: 'warn' | 'info';
  message: string;
}

/**
 * Things that will make a signature look wrong somewhere, read from its HTML.
 * String work only, so the server and tests can use it as well as the editor.
 */
export function signatureProblems(html: string | null | undefined): SignatureProblem[] {
  const out: SignatureProblem[] = [];
  const h = html || '';
  if (!h.trim()) return out;
  if (h.length > SIGNATURE_MAX_CHARS) {
    out.push({ level: 'warn', message: `It is ${h.length.toLocaleString('en-US')} characters of HTML. Gmail cuts signatures off at ${SIGNATURE_MAX_CHARS.toLocaleString('en-US')}, so trim it or use smaller images.` });
  }
  const imgs = h.match(/<img\b[^>]*>/gi) || [];
  if (imgs.some((t) => /src\s*=\s*["']?\s*data:/i.test(t))) {
    out.push({ level: 'warn', message: 'An image is pasted in rather than linked. Gmail and Outlook drop those, so upload it or link it from a web address.' });
  }
  if (imgs.some((t) => /src\s*=\s*["']?\s*http:\/\//i.test(t))) {
    out.push({ level: 'warn', message: 'An image is linked over http://. Gmail shows a broken image for those; use https://.' });
  }
  if (imgs.some((t) => !/\bwidth\s*=|width\s*:/i.test(t))) {
    out.push({ level: 'info', message: 'An image has no set width. Outlook can show it at full size, so give it one (the image button does this).' });
  }
  if (imgs.some((t) => !/\balt\s*=\s*["'][^"']+/i.test(t))) {
    out.push({ level: 'info', message: 'An image has no description. Many clients hide images until asked, and show the description instead.' });
  }
  if (/href\s*=\s*["']\s*(?!https?:|mailto:|tel:|\{\{)[^"'\s]/i.test(h)) {
    out.push({ level: 'warn', message: 'A link does not start with https://, mailto: or tel:, so it may not open.' });
  }
  return out;
}

/** The setting from Gmail's two switches: on new emails, on replies and forwards. */
export function signatureUseFrom(onNew: boolean, onReplies: boolean): SignatureUse {
  if (onNew && onReplies) return 'all';
  if (onNew) return 'new';
  if (onReplies) return 'replies';
  return 'none';
}

/* ═══════════════════════════════════════════════════════════════════════
   {{signature}} in campaign emails.

   The tag is filled per send from the mailbox the email leaves from, so a
   campaign rotating through several inboxes signs each email as the person
   it actually came from. A mailbox without a signature of its own falls
   back to the account's default signature from Settings.
   ═══════════════════════════════════════════════════════════════════════ */

/** Whether a signature would show anything: text, or an image (a logo). */
export function signatureHasContent(html: string | null | undefined): boolean {
  if (!html) return false;
  if (/<img\b/i.test(html)) return true;
  return html.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim().length > 0;
}

/**
 * The Settings default signature is typed into a plain box, so its line
 * breaks have to become `<br>` to survive in an HTML email. Anything that
 * already looks like HTML is left as written.
 */
export function signatureTextToHtml(text: string | null | undefined): string {
  const t = (text || '').trim();
  if (!t) return '';
  if (/<(p|div|br|table|b|strong|a|img|span)\b/i.test(t)) return t;
  return t
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>');
}

/** The mailbox's own signature, else the account default, else nothing. */
export function pickSignature(mailboxHtml: string | null | undefined, fallbackHtml?: string | null): string | null {
  if (signatureHasContent(mailboxHtml)) return mailboxHtml as string;
  if (signatureHasContent(fallbackHtml)) return fallbackHtml as string;
  return null;
}

/* ═══════════════════════════════════════════════════════════════════════
   Signing campaign emails on their own.

   Before this, a campaign email was signed only where its copy had the
   {{signature}} tag. A follow-up written without it went out unsigned even
   from a mailbox set to "add to all emails", because the mailbox's setting
   was read by the inbox composer and nowhere in the campaign send path.
   Now the mailbox the email actually leaves from decides, as Gmail would:
   the first email counts as a new email, a follow-up in the same thread as
   a reply. Copy that places {{signature}} itself is left exactly as written.
   ═══════════════════════════════════════════════════════════════════════ */

const SIGNATURE_TAG = /\{\{\s*signature\s*(?:\|[^}]*)?\}\}/i;

/** Whether the copy places the signature itself. */
export function hasSignatureTag(html: string | null | undefined): boolean {
  return SIGNATURE_TAG.test(html || '');
}

/**
 * Which emails a campaign signs for this mailbox. A mailbox with a signature
 * of its own follows its setting. One without falls back to the account's
 * default signature from Settings, which exists only for campaigns, so it
 * goes on every email (nothing is added when there is no default either).
 */
export function campaignSignatureUse(mailbox: { signature_html?: string | null; signature_use?: unknown; signature_auto?: boolean | null } | null | undefined): SignatureUse {
  if (!mailbox) return 'all';
  if (!signatureHasContent(mailbox.signature_html)) return 'all';
  return resolveSignatureUse(mailbox);
}

/**
 * The copy with `{{signature}}` added at the end when the mailbox's setting
 * says this kind of email gets one and the copy does not place it already.
 * The tag (not the signature) goes in, so the normal fill puts the sending
 * mailbox's signature there, safe from spintax, like a hand-placed tag.
 */
export function withAutoSignature(html: string, use: SignatureUse, kind: 'new' | 'reply'): string {
  if (!html || hasSignatureTag(html)) return html;
  if (!signatureAppliesTo(use, kind)) return html;
  const block = '<div style="margin-top:16px">{{signature}}</div>';
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${block}</body>`) : html + block;
}
