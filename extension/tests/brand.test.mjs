/**
 * The extension looks like the app.
 *
 * It carries its own copy of the app's design tokens, wordmark and person
 * colours, because an extension cannot load the app's stylesheet. The app was
 * rebranded once and the extension was left behind in the old colours, with
 * nothing to say so. This says so.
 *
 * Pure file reads, so this runs in a second with no browser.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const EXT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const APP = fileURLToPath(new URL('../../client', import.meta.url)).replace(/\/$/, '');
const read = (path) => readFileSync(path, 'utf8');
const failures = [];
function check(name, condition, detail = '') {
  if (condition) console.log(`  PASS  ${name}`);
  else {
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

/** The custom properties declared in the first `selector { … }` block. */
function tokens(css, selector) {
  const start = css.search(new RegExp(`^\\s*${selector.replace('.', '\\.')} \\{`, 'm'));
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start)).replace(/\/\*[\s\S]*?\*\//g, '');
  return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const appCss = read(`${APP}/src/index.css`);
const extCss = read(`${EXT}/lib/theme.css`);
for (const selector of [':root', '.dark']) {
  const app = tokens(appCss, selector);
  const ext = tokens(extCss, selector);
  const off = [...app].filter(([name, value]) => ext.get(name) !== value).map(([name]) => name);
  check(`${selector}: every app token has the same value here`, app.size > 40 && off.length === 0, off.join(', '));
}

for (const file of ['logo.svg', 'logo-dark.svg']) {
  check(`icons/${file} is the app's wordmark`, read(`${EXT}/icons/${file}`) === read(`${APP}/public/${file}`));
}

/** Everything after `marker`, up to `end`, as its quoted words. */
const words = (src, marker, end) => {
  const from = src.indexOf(marker);
  return [...src.slice(from, src.indexOf(end, from)).matchAll(/'([^']+)'/g)].map((m) => m[1]).join(' ');
};
const appTone = read(`${APP}/src/lib/personTone.ts`);
const extTone = read(`${EXT}/lib/avatar.js`);
check('people get the same tones as in the app', words(appTone, 'PERSON_TONES =', ';') === words(extTone, 'TONES =', ';'));
check('lists get the same tones as in the app', words(appTone, 'SWATCH_TONE:', '};') === words(extTone, 'SWATCH_TONE =', '};'));

// The in-page pieces write their colours inline, where no token reaches them.
const RETIRED = /#(2F3F9C|25327F|5A6BD4|5B5BF5|18191D|EDEDEA|1A1B1F|303136)\b/gi;
const sources = ['content', 'popup', 'options', 'lib']
  .flatMap((dir) => readdirSync(`${EXT}/${dir}`).map((file) => `${dir}/${file}`))
  .concat('service-worker.js')
  // The one place an old colour belongs: mapping lists saved with it.
  .filter((file) => file !== 'lib/avatar.js');
for (const file of sources) {
  const hits = read(`${EXT}/${file}`).match(RETIRED) || [];
  if (hits.length) check(`${file} has no colour from the old brand`, false, [...new Set(hits)].join(', '));
}
check('no retired brand colour is left in the sources', !failures.some((f) => f.includes('old brand')));

if (failures.length) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log('\nbrand: all passed');
