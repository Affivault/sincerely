/**
 * Shorten text to at most `max` characters without cutting a word in half.
 *
 * A hard slice left quotes ending "we'd love to tal", which reads as a bug.
 * This cuts at the last space when one is reasonably close to the limit,
 * trims trailing punctuation and adds a single ellipsis character.
 */
export function clipWords(text: string, max: number): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const room = Math.max(1, max - 1);
  const cut = t.slice(0, room);
  const space = cut.lastIndexOf(' ');
  const base = space > room * 0.6 ? cut.slice(0, space) : cut;
  return `${base.replace(/[\s,.;:!?-]+$/, '')}\u2026`;
}
