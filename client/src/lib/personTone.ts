/*
 * Person tones: the six soft colours that tell people and lists apart.
 *
 * The brand is ink on paper, and with nothing else every avatar and list
 * tile was the same grey disc. These six (sage, clay, sand, pen, plum,
 * stone) are pale grounds with a deeper ink of the same hue, picked by a
 * hash of the name so a person keeps their colour everywhere. The values
 * live in index.css (--tone-*-bg / --tone-*-fg) and change with the theme.
 */
import type { CSSProperties } from 'react';

export const PERSON_TONES = ['sage', 'clay', 'sand', 'pen', 'plum', 'stone'] as const;
export type PersonTone = (typeof PERSON_TONES)[number];

/** Written out in full so Tailwind finds every class. */
export const PERSON_TONE_CLASS: Record<PersonTone, string> = {
  sage: 'bg-[var(--tone-sage-bg)] text-[var(--tone-sage-fg)]',
  clay: 'bg-[var(--tone-clay-bg)] text-[var(--tone-clay-fg)]',
  sand: 'bg-[var(--tone-sand-bg)] text-[var(--tone-sand-fg)]',
  pen: 'bg-[var(--tone-pen-bg)] text-[var(--tone-pen-fg)]',
  plum: 'bg-[var(--tone-plum-bg)] text-[var(--tone-plum-fg)]',
  stone: 'bg-[var(--tone-stone-bg)] text-[var(--tone-stone-fg)]',
};

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** The tone a name always gets. */
export function toneFor(seed: string | null | undefined): PersonTone {
  return PERSON_TONES[hash((seed || '?').trim().toLowerCase()) % PERSON_TONES.length];
}

export function toneStyle(tone: PersonTone): CSSProperties {
  return { background: `var(--tone-${tone}-bg)`, color: `var(--tone-${tone}-fg)` };
}

/*
 * Colours a person can pick for a list. Stored as hex, so lists saved with
 * the old swatches still map onto the nearest tone instead of showing a
 * colour from the old palette.
 */
const SWATCH_TONE: Record<string, PersonTone> = {
  '#3d5a4a': 'sage', '#8a4532': 'clay', '#6b5524': 'sand', '#2f48b8': 'pen', '#6b3f62': 'plum', '#3c5560': 'stone',
  // The swatches before the brand, onto the tone nearest each.
  '#4f5bd5': 'pen', '#5a6bd4': 'pen', '#3f8763': 'sage', '#b88124': 'sand', '#be4a3b': 'clay', '#a3507a': 'plum', '#3d7f89': 'stone', '#6e4e8e': 'plum',
};
export const LIST_SWATCHES = ['#3D5A4A', '#8A4532', '#6B5524', '#2F48B8', '#6B3F62', '#3C5560', '#5F5F5A'];
const NEUTRAL_SWATCH = '#5f5f5a';

/** Style for a list tile: its picked colour as a tone, or the name's tone. */
export function listTileStyle(color: string | null | undefined, name: string): CSSProperties {
  if (!color) return toneStyle(toneFor(name));
  const tone = SWATCH_TONE[color.toLowerCase()];
  if (tone) return toneStyle(tone);
  // The plain grey swatch stays grey; any other colour (an old palette, a
  // value from an import) takes the name's tone rather than going grey.
  if (color.toLowerCase() === NEUTRAL_SWATCH) return { color: 'var(--text-secondary)', background: 'var(--bg-elevated)' };
  return toneStyle(toneFor(name));
}

/** The ink of a list's colour, for an icon or a dot. */
export function listInk(color: string | null | undefined, name: string): string {
  if (color && color.toLowerCase() === NEUTRAL_SWATCH) return 'var(--text-tertiary)';
  const tone = (color && SWATCH_TONE[color.toLowerCase()]) || toneFor(name);
  return `var(--tone-${tone}-fg)`;
}
