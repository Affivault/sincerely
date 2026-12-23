/**
 * A search term made safe for a PostgREST `.or()` ilike filter.
 *
 * Filter-syntax characters (comma, parens, quotes) become spaces so input
 * cannot splice in extra clauses. LIKE wildcards are escaped, not stripped:
 * stripping "_" turned "john_doe" into "johndoe", which never matched.
 */
export function likeEscape(text: string): string {
  return text.replace(/([%_\\])/g, '\\$1');
}

export function ilikeTerm(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '').replace(/[,()"]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? likeEscape(cleaned) : '';
}
