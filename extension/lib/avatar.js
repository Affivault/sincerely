/**
 * Person tones and list colours, ported from client/src/lib/personTone.ts so
 * the same person, and the same list, gets the same colour in the extension
 * and the app.
 *
 * Six pale grounds with a deeper ink of the same hue. The values are theme.css
 * tokens (--tone-*-bg / --tone-*-fg), so they change with the theme and there
 * is no dark pair to carry here.
 */
const TONES = ['sage', 'clay', 'sand', 'pen', 'plum', 'stone'];

/** Stored list colours, old palette included, onto the tone nearest each. */
const SWATCH_TONE = {
  '#3d5a4a': 'sage', '#8a4532': 'clay', '#6b5524': 'sand', '#2f48b8': 'pen', '#6b3f62': 'plum', '#3c5560': 'stone',
  '#4f5bd5': 'pen', '#5a6bd4': 'pen', '#3f8763': 'sage', '#b88124': 'sand', '#be4a3b': 'clay', '#a3507a': 'plum', '#3d7f89': 'stone', '#6e4e8e': 'plum',
};
const NEUTRAL_SWATCH = '#5f5f5a';

/** The tone a name always gets. */
export function toneFor(seed) {
  return TONES[hashCode((seed || '?').trim().toLowerCase()) % TONES.length];
}

/** The ink of a list's colour, for its swatch. */
export function listInk(color, name) {
  const hex = String(color || '').toLowerCase();
  if (hex === NEUTRAL_SWATCH) return 'var(--text-tertiary)';
  return `var(--tone-${SWATCH_TONE[hex] || toneFor(name)}-fg)`;
}

/** The app's hash, so the seed picks the same tone in both places. */
export function hashCode(value) {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) h = ((h << 5) - h + value.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** @param {string} [name] @param {string} [email] */
export function initialsFor(name, email) {
  if (name) {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }
  if (email) return email.slice(0, 2).toUpperCase();
  return '··';
}

/**
 * Colour an avatar element for a seed.
 *
 * @param {HTMLElement} node
 * @param {string} seed
 */
export function paintAvatar(node, seed) {
  const tone = toneFor(String(seed || ''));
  node.style.setProperty('--av-bg', `var(--tone-${tone}-bg)`);
  node.style.setProperty('--av-fg', `var(--tone-${tone}-fg)`);
}

/** @param {HTMLElement} node */
export function clearAvatar(node) {
  for (const prop of ['--av-bg', '--av-fg']) node.style.removeProperty(prop);
}
