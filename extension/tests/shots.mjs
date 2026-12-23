/**
 * Screenshot every surface in the states people actually meet, so the UI can be
 * judged rather than imagined.
 */
import { chromium } from 'playwright';
import { CHROMIUM, openExtensionPage } from './chromium.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureCert } from './tls.mjs';
import { TEST_API_KEY } from './fixtures.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const EXT_PATH = join(here, '..');
const OUT = process.env.SHOT_DIR || '/tmp/ui-shots';
const PORT = 3443;
mkdirSync(OUT, { recursive: true });

await fetch('http://localhost:3001/__reset');
const { spki } = await ensureCert();
const stub = spawn('node', [join(here, 'linkedin-stub.mjs')], {
  stdio: 'ignore',
  env: { ...process.env, LINKEDIN_STUB_PORT: String(PORT) },
});
process.on('exit', () => stub.kill());
await new Promise((r) => setTimeout(r, 900));

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'shot-')), {
  executablePath: CHROMIUM,
  channel: 'chromium',
  headless: true,
  deviceScaleFactor: 2,
  args: [
    `--disable-extensions-except=${EXT_PATH}`,
    `--load-extension=${EXT_PATH}`,
    `--host-resolver-rules=MAP www.linkedin.com 127.0.0.1:${PORT}`,
    `--ignore-certificate-errors-spki-list=${spki}`,
    '--no-proxy-server',
  ],
});

let [worker] = context.serviceWorkers();
if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15000 });
const id = new URL(worker.url()).host;

const shot = async (page, name) => {
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
  console.log('shot', name);
};

/* ---- options: before connecting ---- */
const options = await openExtensionPage(context, `chrome-extension://${id}/options/options.html`, {
  init: (p) => p.setViewportSize({ width: 780, height: 900 }),
});
await options.waitForLoadState('domcontentloaded');
await options.waitForTimeout(400);
await shot(options, '01-options-fresh');

/* ---- popup: not connected ---- */
const setup = await context.newPage();
await setup.setViewportSize({ width: 400, height: 620 });
await setup.goto(`chrome-extension://${id}/popup/popup.html`);
await setup.waitForTimeout(900);
await shot(setup, '02-popup-setup');
await setup.close();

/* ---- connect ---- */
await options.locator('details.manual > summary').click();
await options.click('#use-local');
await options.fill('#api-key', TEST_API_KEY);
await options.click('#save');
await options.waitForFunction(
  () => document.getElementById('result')?.textContent?.includes('Connected'),
  null,
  { timeout: 25000 }
);
await options.waitForTimeout(300);
await shot(options, '03-options-connected');

/* ---- popup: nobody detected (opened on a blank tab) ---- */
const popup = await context.newPage();
// Chrome caps a popup at 600px tall and sizes it to its content below that, so
// a taller viewport prints a slab of tab background under the action bar that
// no user ever sees — and makes the short states look broken in review.
await popup.setViewportSize({ width: 400, height: 600 });
await popup.goto(`chrome-extension://${id}/popup/popup.html`);
await popup.waitForFunction(() => !document.getElementById('main')?.classList.contains('hidden'), null, {
  timeout: 15000,
});
await popup.waitForTimeout(1200);
await shot(popup, '04-popup-empty');

/* ---- popup: a known contact ---- */
await popup.fill('#email', 'jane.doe@acme.com');
await popup.waitForTimeout(1800);
await shot(popup, '05-popup-known');

/* ---- popup: an unknown address ---- */
await popup.fill('#email', 'brand.new@northwind.example.org');
await popup.waitForTimeout(1800);
await shot(popup, '06-popup-new');

/* ---- popup: an error ---- */
await popup.evaluate(() =>
  document.getElementById('status') &&
  chrome.runtime.sendMessage({ type: 'ADD_TO_LIST', payload: { listId: 'nope', person: { email: 'x@y.com' } } })
);
await popup.waitForTimeout(1200);
await shot(popup, '07-popup-error');
await popup.close();

/* ---- the sidebar, at the shape Chrome actually gives it ---- */
const sidebar = await context.newPage();
// Chrome's side panel opens near this width and runs the full window height.
await sidebar.setViewportSize({ width: 400, height: 860 });
await sidebar.goto(`chrome-extension://${id}/popup/popup.html?surface=sidepanel`);
await sidebar.waitForFunction(() => !document.getElementById('main')?.classList.contains('hidden'), null, {
  timeout: 15000,
});
await sidebar.fill('#email', 'jane.doe@acme.com');
await sidebar.waitForTimeout(1800);
await shot(sidebar, '08-sidebar');
await sidebar.close();

/* ---- the in-page launcher that opens it ---- */
const li = await context.newPage();
await li.setViewportSize({ width: 1280, height: 900 });
await li.goto('https://www.linkedin.com/in/priya-raman/');
await li.waitForTimeout(4000);
await shot(li, '09-linkedin-launcher');
await li.close();

/* ---- after dark: the ink buttons turn to paper, so check every surface ---- */
await options.selectOption('#theme', 'dark');
await options.waitForTimeout(300);
await shot(options, '13-options-dark');

const night = await context.newPage();
await night.setViewportSize({ width: 400, height: 860 });
await night.goto(`chrome-extension://${id}/popup/popup.html?surface=sidepanel`);
await night.waitForFunction(() => !document.getElementById('main')?.classList.contains('hidden'), null, {
  timeout: 15000,
});
await night.waitForTimeout(900);
await shot(night, '14-sidebar-empty-dark');
await night.fill('#email', 'jane.doe@acme.com');
await night.waitForTimeout(1800);
await night.click('#list-trigger');
await night.waitForTimeout(400);
await shot(night, '15-sidebar-picker-dark');
await night.close();

const liDark = await context.newPage();
await liDark.emulateMedia({ colorScheme: 'dark' });
await liDark.setViewportSize({ width: 1280, height: 900 });
await liDark.goto('https://www.linkedin.com/in/priya-raman/');
await liDark.waitForTimeout(4000);
await shot(liDark, '16-linkedin-launcher-dark');
await liDark.close();
await options.selectOption('#theme', 'system');

await context.close();
stub.kill();
console.log('done ->', OUT);
