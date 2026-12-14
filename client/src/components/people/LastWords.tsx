import { ArrowUpRight, Sparkles } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { formatRelativeTime } from '../../lib/utils';

export interface LastWordsMessage {
  id: string;
  subject?: string | null;
  received_at: string;
  body_text?: string | null;
  body_html?: string | null;
  relay_next_step?: string | null;
}

/**
 * The last thing a person said, in their own words, with Relay's next step
 * and a way to answer. A record page opens on the person, not on a form.
 */
export function LastWords({ who, message }: { who: string; message: LastWordsMessage | null | undefined }) {
  const navigate = useNavigate();
  if (!message) return null;
  const text = ownWords(message.body_text || stripTags(message.body_html || ''));
  if (!text) return null;
  return (
    <section data-person-said className="max-w-[78ch] border-l-2 border-[var(--border-default)] pl-4">
      <p className="text-caption font-medium text-[var(--text-tertiary)]">
        {who} wrote {formatRelativeTime(message.received_at)}
        {message.subject ? <span className="text-[var(--text-muted)]"> · {message.subject}</span> : null}
      </p>
      <p className="said-lg mt-1 line-clamp-4">{text}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {message.relay_next_step && (
          <p className="relay-line" data-relay-next>
            <Sparkles className="h-3 w-3" /><b>Relay</b>{message.relay_next_step}
          </p>
        )}
        <button
          onClick={() => navigate(`/inbox?message=${message.id}`)}
          className="inline-flex items-center gap-1 text-caption font-medium text-[var(--indigo-text)] hover:underline"
        >
          Reply <ArrowUpRight className="h-3 w-3" />
        </button>
      </div>
    </section>
  );
}

/** Their own words: drops quoted history and anything below "On ... wrote:". */
export function ownWords(text: string): string {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('>')) break;
    if (/^On .+wrote:?$/i.test(t) || /^-{2,}\s*$/.test(t) || /^From: /i.test(t)) break;
    out.push(t);
  }
  // A one- or two-word last line after a blank one is a sign-off ("Maud").
  while (out.length && !out[out.length - 1]) out.pop();
  const last = out[out.length - 1] || '';
  if (out.length > 2 && !out[out.length - 2] && last.split(/\s+/).length <= 2) out.pop();
  return out.join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
}

function stripTags(html: string): string {
  return html.replace(/<(br|\/p|\/div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
