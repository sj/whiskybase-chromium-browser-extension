// Browser test: the extension itself in headless Chromium, on fixture pages.
//
// Usage: npm run e2e                  (set CHROME_BIN to pick a browser)
//
// Loads a copy of the extension (in test/.out/e2e, with access to all sites so
// that automatic checking needs no prompt) into a fresh profile, and drives it
// over the DevTools protocol. Pages are fixtures served at their real
// addresses, Whiskybase answers with its fixtures, and every other request is
// blocked, so nothing goes out. Without the shops' stylesheets and images the
// pages aren't laid out as on the web: what depends on layout (where a badge
// goes on a photo) can't be checked here.
//
// Google Chrome 137 and later ignore --load-extension; use Chromium or Chrome
// for Testing.

import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(here, '.out', 'e2e');
const fixture = (f) => readFileSync(join(here, 'fixtures', f));
const PORT = 9399;

// Opened at its own address; the list links to it with a parameter that its
// canonical address leaves out (?sku=127692).
const LOT = 'https://www.whiskyauction.com/item/4838071';
const SMWS_LIST = 'https://smws.com/all-whisky/';
const MAJESTIC = 'https://www.majestic.co.uk/spirits/laphroaig-14yo-w-dafoe-ltd-ed-49711';
const PRODUCT = 'https://www.masterofmalt.com/whiskies/inchgower/inchgower-fruity-and-sweet-madeira-finish-cask-craft-murray-mcdavid-whisky/';
const PAGES = {
  [PRODUCT]: fixture('masterofmalt.com-inchgower-murray-mcdavid-product-page.html'),
  'https://www.masterofmalt.com/distilleries/inchgower-whisky-distillery/': fixture('masterofmalt.com-bottle-list.html'),
  'https://smws.com/tempest-in-the-tropics-3-369/': fixture('smws-3-369.html'),
  [LOT]: fixture('whiskyauction.com-4838071-product-page-WB36642.html'),
  'https://www.whiskyauction.com/wac/auctionBrowser': fixture('whiskyauction.com-auction-browser.html'),
  // Its title twice, one for phones and one for larger screens, as the site's stylesheet shows them.
  [SMWS_LIST]: fixture('smws-bottle-list-with-spurious-badge.html'),
  [MAJESTIC]: Buffer.from(fixture('majestic.co.uk-laphroaig-14yo-willem-dafoe.html').toString().replace('</head>',
    '<style>.d-block-mobile { display: none } @media (max-width: 767px) { .d-block-mobile { display: block } .d-none-mobile { display: none } }</style></head>')),
};
// Whiskybase's search results, by the start of the query.
const WB_SEARCHES = {
  'Inchgower ': fixture('whiskybase/masterofmalt.com-inchgower-murray-mcdavid-whiskybase-search-results.html'),
  'Port Ellen ': fixture('whiskybase/whiskyauction.com-4838071-whiskybase-search-results.html'),
};
// A Google Sheet, and its cells by range: as CSV (the gviz endpoint), and as a
// web page (htmlview), with the cells' links.
const SHEET = 'https://docs.google.com/spreadsheets/d/e2e-sheet/edit#gid=0';
PAGES[SHEET.split('#')[0]] = Buffer.from('<!doctype html><title>Collection - Google Sheets</title>' +
  '<input id="t-name-box" value="A3:E3"><div id="t-formula-bar-input">Inchgower</div><canvas></canvas>');
const WB_URL = 'https://www.whiskybase.com/whiskies/whisky/233907/inchgower';
const SHEET_GRIDS = {
  // By gid: rows by number, a cell as its text or { text, href }.
  0: {
    1: ['Distillery', 'Name', 'Bottler', 'ABV', 'Price paid', 'WB rating', 'Link', ''],
    3: ['Inchgower', 'Fruity & Sweet Madeira Finish Cask Craft', 'Murray McDavid', '44.5', '€ 60'],
    4: ['Inchgower', 'Madeira Finish', 'Murray McDavid', '44.5', WB_URL],
    5: ['Ardbeg', '10', '', '46', ''],
    6: ['Lagavulin', '16', '', '43', ''],
    // A Whiskybase link as text, beside a rating that reads like a WB ID; a
    // name that links to Whiskybase; a link in a column not selected (A10:B10),
    // beside a cell whose text is not to be read.
    7: ['Inchgower', 'Madeira Finish', 'Murray McDavid', '46', '€ 60', 'WB 87.5', WB_URL, ''],
    8: ['Inchgower', { text: 'Madeira Finish', href: WB_URL }, 'Murray McDavid', '46'],
    10: ['Inchgower', 'Madeira Finish', '', '', '', '', 'Lagavulin 16', WB_URL],
    // In the Distillery column: a distillery known by its short name, and one the detector doesn't know.
    11: ['Jura', '12 Year Old', '', '40', ''],
    12: ['Lochlea', 'Our Barley', '', '46', ''],
  },
  // A title above the headings, which are in row 4.
  7: {
    1: ['My whisky collection', '', ''],
    4: ['Distillery', 'Name', 'ABV'],
    5: ['Ardbeg', 'Uigeadail', '54.2'],
    6: ['Lagavulin', '16', '43'],
  },
};
const sheetRequests = []; // the htmlview ranges asked for
function sheetRows(gid, range) {
  const grid = SHEET_GRIDS[gid] || {};
  const m = (range || '').match(/^([A-Z])?(\d+)(?::([A-Z])?(\d+))?$/);
  if (!m) return null;
  const col = (c) => c.charCodeAt(0) - 65;
  const [c0, c1] = m[1] ? [col(m[1]), col(m[3] || m[1])] : [0, Math.max(...Object.values(grid).map((r) => r.length)) - 1];
  const rows = [];
  for (let n = +m[2]; n <= +(m[4] || m[2]); n++) {
    const cells = [];
    for (let c = c0; c <= c1; c++) {
      const cell = (grid[n] || [])[c] ?? '';
      cells.push(typeof cell === 'string' ? { text: cell } : cell);
    }
    rows.push({ n, cells });
  }
  return rows;
}
const csvOf = (rows) => rows.map((r) => r.cells.map((c) => `"${c.text.replace(/"/g, '""')}"`).join(',')).join('\n');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const htmlOf = (rows) => '<table><tbody>' + rows.map((r) => `<tr><th><div>${r.n}</div></th>` + r.cells.map((c) =>
  `<td>${c.href ? `<a target="_blank" rel="noreferrer" href="https://www.google.com/url?q=${c.href}&amp;sa=D&amp;source=editors">${esc(c.text)}</a>` : esc(c.text)}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
const WB_BOTTLE = fixture('whiskybase/masterofmalt.com-inchgower-murray-mcdavid-whiskybase-bottle-page.html');
// Photos (the lot's are laid out only with a size): any image will do.
const PHOTO = readFileSync(join(root, 'icons', 'icon128.png'));

function findBrowser() {
  for (const bin of [process.env.CHROME_BIN, 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'].filter(Boolean)) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch (e) {
      // try the next one
    }
  }
  throw new Error('No Chromium/Chrome found; set CHROME_BIN');
}

// A fresh copy and profile on every run: in a profile it has run in before,
// Chromium keeps the service worker's old code until the version changes.
rmSync(out, { recursive: true, force: true });
const ext = join(out, 'ext');
mkdirSync(ext, { recursive: true });
for (const f of ['manifest.json', 'src', 'popup', 'settings-welcome', 'icons']) cpSync(join(root, f), join(ext, f), { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('http://*/*', 'https://*/*');
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

const ciFlags = process.env.CI ? ['--no-sandbox'] : [];
const browser = spawn(findBrowser(), ['--headless', ...ciFlags, `--user-data-dir=${join(out, 'profile')}`, `--remote-debugging-port=${PORT}`,
  `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.on('exit', () => browser.kill());

// --- DevTools protocol ---------------------------------------------------------

let version;
for (let i = 0; i < 50 && !version; i++) {
  try {
    version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
  } catch (e) {
    await sleep(200);
  }
}
if (!version) throw new Error('The browser did not start');
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let lastId = 0;
const pending = new Map();
const events = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) {
    pending.get(d.id)(d);
    pending.delete(d.id);
  } else events.forEach((h) => h(d));
};
const send = (method, params = {}, sessionId) =>
  new Promise((r) => {
    const id = ++lastId;
    pending.set(id, r);
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
// Evaluates `expr` (awaiting a promise) in a page or the service worker.
async function evaluate(expr, session) {
  const r = (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, session)).result;
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(expr, session, ms = 10000) {
  let value;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    value = await evaluate(expr, session).catch(() => null);
    if (value) return value;
  }
  return value;
}

// Fixtures for the pages and Whiskybase; nothing else is fetched.
events.push(async (d) => {
  if (d.method !== 'Fetch.requestPaused') return;
  const { url } = d.params.request;
  // The extension's own files (the welcome page's script and images).
  if (url.startsWith('chrome-extension://')) return send('Fetch.continueRequest', { requestId: d.params.requestId }, d.sessionId);
  const query = url.startsWith('https://www.whiskybase.com/search?') && new URL(url).searchParams.get('q');
  const search = query && Object.entries(WB_SEARCHES).find(([start]) => query.startsWith(start));
  const isPhoto = d.params.resourceType === 'Image' && /^https:\/\/(cdn\.whiskyauction\.com|cdn11\.bigcommerce\.com)\//.test(url);
  // A bottle's page is also fetched by the content script, from a list's link to it (with its query).
  const type = d.params.resourceType;
  const page = type === 'Document' ? PAGES[url] : (type === 'Fetch' || type === 'XHR') && (PAGES[url] || PAGES[url.split('?')[0]]);
  const sheetQuery = url.startsWith('https://docs.google.com/spreadsheets/d/e2e-sheet/') && new URL(url).searchParams;
  const sheetPart = sheetQuery && sheetRows(sheetQuery.get('gid'), sheetQuery.get('range'));
  if (sheetPart && url.includes('/htmlview/')) sheetRequests.push(`${sheetQuery.get('gid')}:${sheetQuery.get('range')}`);
  const cells = sheetPart && url.includes('/gviz/tq?') && csvOf(sheetPart);
  const html = sheetPart && url.includes('/htmlview/') && htmlOf(sheetPart);
  if (html) {
    return send('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }], body: Buffer.from(html).toString('base64') }, d.sessionId);
  }
  if (cells) {
    return send('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'text/csv; charset=utf-8' }], body: Buffer.from(cells).toString('base64') }, d.sessionId);
  }
  const body = page ? page
    : query ? search && search[1]
    : url.startsWith('https://www.whiskybase.com/whiskies/') ? WB_BOTTLE
    : isPhoto ? PHOTO : null;
  if (!body) return send('Fetch.failRequest', { requestId: d.params.requestId, errorReason: 'BlockedByClient' }, d.sessionId);
  await send('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: 200,
    responseHeaders: [{ name: 'content-type', value: isPhoto ? 'image/png' : 'text/html; charset=utf-8' }], body: body.toString('base64') }, d.sessionId);
});
const ALL = [{ urlPattern: '*' }];
await send('Fetch.enable', { patterns: ALL }); // browser-wide: the extension's search and helper tabs too

let worker;
for (let i = 0; i < 40 && !worker; i++) {
  const { targetInfos } = (await send('Target.getTargets')).result;
  const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'));
  if (sw) worker = (await send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).result.sessionId;
  else await sleep(250);
}
if (!worker) throw new Error('The extension did not load (Google Chrome 137 and later ignore --load-extension)');
await send('Fetch.enable', { patterns: ALL }, worker); // the service worker's own requests

async function openPage(url) {
  const { targetId } = (await send('Target.createTarget', { url: 'about:blank' })).result;
  const session = (await send('Target.attachToTarget', { targetId, flatten: true })).result.sessionId;
  await send('Fetch.enable', { patterns: ALL }, session);
  await send('Page.navigate', { url }, session);
  const tabId = await waitFor(`chrome.tabs.query({}).then((t) => (t.find((x) => x.url === ${JSON.stringify(url)}) || {}).id)`, worker);
  return { session, tabId };
}
// The detection in the tab, from its content script.
const detection = (tabId) => evaluate(`chrome.tabs.sendMessage(${tabId}, { type: 'whisky:get' })`, worker);

// --- Checks --------------------------------------------------------------------

let failures = 0;
async function check(label, fn) {
  try {
    await fn();
    console.log(`  ok    ${label}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  ${label}\n        ${String(e.message).split('\n').join('\n        ')}`);
  }
}
function expect(actual, wanted, what) {
  if (actual !== wanted) throw new Error(`${what}: ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`);
}

console.log('\nExtension in the browser');
// The welcome page opens on install. This copy has access to all sites from the
// start, so turning on automatic checking (below) needs no prompt.
const welcomeStep = (id) => `(() => { const s = document.querySelector('#${id} .state').dataset.state; return s !== 'unknown' && s; })()`;
let welcome;
await check('install: the welcome page opens, with both steps to do', async () => {
  for (let i = 0; i < 40 && !welcome; i++) {
    const { targetInfos } = (await send('Target.getTargets')).result;
    const page = targetInfos.find((t) => t.type === 'page' && t.url.endsWith('/settings-welcome/settings-welcome.html'));
    if (page) welcome = (await send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).result.sessionId;
    else await sleep(250);
  }
  if (!welcome) throw new Error('no welcome page');
  expect(await waitFor(welcomeStep('step-pin'), welcome), 'todo', 'pin step');
  expect(await waitFor(welcomeStep('step-auto'), welcome), 'todo', 'automatic checking step');
});
// The popup, in a tab of its own: a notice for each step still to do.
const popup = await openPage(await evaluate(`chrome.runtime.getURL('popup/popup.html')`, worker));
const notices = `(() => { const n = ['notice-auto', 'notice-pin'].filter((id) => !document.getElementById(id).hidden); return document.readyState === 'complete' && n.join(); })()`;
await check('popup: a notice for each step still to do', async () => {
  expect(await waitFor(`${notices} === 'notice-auto,notice-pin' && ${notices}`, popup.session), 'notice-auto,notice-pin', 'notices shown');
});
await check('popup: a dismissed banner stays dismissed until the browser restarts', async () => {
  await evaluate(`document.querySelector('#notice-auto .banner-close').click()`, popup.session);
  await waitFor(`chrome.storage.session.get('dismissed:notice-auto').then((r) => r['dismissed:notice-auto'])`, worker);
  await send('Page.reload', {}, popup.session);
  expect(await waitFor(`${notices} === 'notice-pin' && ${notices}`, popup.session), 'notice-pin', 'notices shown after reopening');
  await evaluate(`chrome.storage.session.remove('dismissed:notice-auto')`, worker);
});
await check('popup: a banner opens the welcome page, which flashes the step it was about', async () => {
  await evaluate(`window.close = () => {}; document.querySelector('#notice-pin .banner-text').click()`, popup.session);
  expect(await waitFor(`document.getElementById('step-pin').classList.contains('attention')`, welcome), true, 'pin step flashes');
  expect(await waitFor(`chrome.storage.session.get('focus-step').then((r) => !r['focus-step'])`, worker), true, 'focus-step taken');
});
await evaluate(`chrome.storage.local.set({ autoCheck: true })`, worker);
await check('welcome page: the automatic checking step is done once it is turned on', async () => {
  expect(await waitFor(`${welcomeStep('step-auto')} === 'done' && 'done'`, welcome), 'done', 'automatic checking step');
  expect(await evaluate(`document.getElementById('auto-check').checked`, welcome), true, 'the checkbox in the button');
});
await check('welcome page: then the pin step, still to do, flashes', async () => {
  expect(await waitFor(`document.getElementById('step-pin').classList.contains('attention')`, welcome), true, 'pin step flashes');
});
await check('popup: no notice about automatic checking once it is on', async () => {
  expect(await waitFor(`${notices} === 'notice-pin' && ${notices}`, popup.session), 'notice-pin', 'notices shown');
});
await check('popup: a dismissed banner comes back when its step is undone', async () => {
  await evaluate(`chrome.storage.session.set({ 'dismissed:notice-auto': true })`, worker);
  await evaluate(`chrome.storage.local.set({ autoCheck: false })`, worker);
  expect(await waitFor(`chrome.storage.session.get('dismissed:notice-auto').then((r) => !r['dismissed:notice-auto'])`, worker), true, 'dismissal forgotten');
  expect(await waitFor(`${notices} === 'notice-auto,notice-pin' && ${notices}`, popup.session), 'notice-auto,notice-pin', 'notices shown');
  await evaluate(`chrome.storage.local.set({ autoCheck: true })`, worker);
});
await evaluate(`chrome.tabs.remove(${popup.tabId})`, worker);
await waitFor(`chrome.scripting.getRegisteredContentScripts().then((s) => s.length)`, worker);

const product = await openPage(PRODUCT);
await check('product page: detected and matched to Whiskybase', async () => {
  const lookup = await waitFor(`chrome.storage.session.get('lookup:${product.tabId}').then((r) => { const l = r['lookup:${product.tabId}']; return l && l.state !== 'searching' && l; })`, worker, 20000);
  expect((await detection(product.tabId)).status, 'whisky', 'detection');
  expect(lookup && lookup.state, 'match', 'lookup');
  expect(lookup.match.id, '233907', 'match');
});
await check('product page: match stored under the page address and as its canonical one', async () => {
  const key = await evaluate(`KnownPages.key(${JSON.stringify(PRODUCT)})`, worker);
  const stored = await evaluate(`chrome.storage.local.get(${JSON.stringify([`known:${key}`, `known:${key}#canonical`])})`, worker);
  expect(stored[`known:${key}`] && stored[`known:${key}`].id, '233907', 'stored match');
  expect(stored[`known:${key}#canonical`] && stored[`known:${key}#canonical`].id, '233907', 'stored as canonical');
});
await check('product page: faint icon after the title, with the matched tooltip', async () => {
  const tip = await waitFor(`(() => { const h = document.querySelector('[data-bottle-lookup-title]'); const t = h && h.shadowRoot.querySelector('title').textContent; return t && t.includes('matched') && t; })()`, product.session);
  expect(tip, 'Bottle information detected and matched to Whiskybase. Click to see more in browser extension.', 'tooltip');
});

const list = await openPage('https://www.masterofmalt.com/distilleries/inchgower-whisky-distillery/');
await check('list page: a listing, not a bottle; no title icon', async () => {
  await waitFor(`document.readyState === 'complete'`, list.session);
  const d = await waitFor(`chrome.tabs.sendMessage(${list.tabId}, { type: 'whisky:get' }).then((r) => r && r.status)`, worker);
  expect(d, 'none', 'detection');
  expect(await evaluate(`!!document.querySelector('[data-bottle-lookup-title]')`, list.session), false, 'title icon');
});
await check('list page: the bottle matched before gets its badge', async () => {
  const badges = await waitFor(`(() => { const b = [...document.querySelectorAll('[data-bottle-lookup]')].map((h) => h.closest('a').getAttribute('href')); return b.length && b; })()`, list.session);
  if (!badges || !badges.every((href) => href.includes('inchgower-fruity-and-sweet-madeira-finish-cask-craft-murray-mcdavid'))) {
    throw new Error(`badges on ${JSON.stringify(badges)}`);
  }
});


// The page's right-click menu entry. Chrome's menus can't be clicked from here,
// so what the entry says is asked of the background, and the popup (in a tab of
// its own, told that it is on the list's tab) is opened as the click would.
await check('page menu: says what it does for the page', async () => {
  expect(await evaluate(`pageMenuState({ id: ${product.tabId} })`, worker), 'match', 'bottle page with a match');
  expect(await evaluate(`pageMenuState({ id: ${list.tabId} })`, worker), 'list', 'list of bottles');
  expect(await evaluate(`pageMenuState({ id: -1 })`, worker), 'identify', 'page not checked');
  expect(await evaluate(`pageMenuState({ id: ${list.tabId}, url: 'https://www.masterofmalt.com/elsewhere/' })`, worker), 'identify', 'tab moved on');
});
await check('page menu on a list: links and images identify a bottle of whisky', async () => {
  await evaluate(`chrome.tabs.update(${list.tabId}, { active: true })`, worker);
  const titles = await evaluate(`(async () => {
    const titles = {};
    const update = chrome.contextMenus.update;
    chrome.contextMenus.update = (id, props, done) => { titles[id] = props.title; done && done(); };
    try { await refreshPageMenu(); } finally { chrome.contextMenus.update = update; }
    return titles;
  })()`, worker);
  expect(titles['page-link'], 'Identify this bottle of whisky', 'link and image entry');
  expect(titles.page, 'Identify whisky on this page', 'page entry');
});
await check('list page: right-clicking a bottle identifies it from its own page', async () => {
  await evaluate(`document.querySelector('a[href*="madeira-finish-cask-craft"] img').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`, list.session);
  const card = await evaluate(`chrome.tabs.sendMessage(${list.tabId}, { type: 'whisky:card' })`, worker);
  if (!card.href || !card.href.includes('madeira-finish-cask-craft')) throw new Error(`card ${JSON.stringify(card.href || card.error)}`);
  expect(card.result && card.result.status, 'whisky', 'detection');
  expect(card.result.whisky.distillery, 'Inchgower', 'distillery');
});
await check('list page: right-clicking outside the cards identifies no bottle', async () => {
  await evaluate(`document.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`, list.session);
  expect((await evaluate(`chrome.tabs.sendMessage(${list.tabId}, { type: 'whisky:card' })`, worker)).error, 'nocard', 'card');
  await evaluate(`document.querySelector('a[href*="madeira-finish-cask-craft"] img').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`, list.session);
});
await check('popup from the page menu on a list: the bottle right-clicked, matched to Whiskybase', async () => {
  const cardPopup = await openPage(await evaluate(`chrome.runtime.getURL('popup/popup.html')`, worker));
  await waitFor(`document.readyState === 'complete'`, cardPopup.session);
  await evaluate(`chrome.storage.session.set({ 'menu:${list.tabId}': { at: Date.now(), linkUrl: null } })`, worker);
  await evaluate(`chrome.tabs.query = async () => [{ id: ${list.tabId}, url: 'https://www.masterofmalt.com/distilleries/inchgower-whisky-distillery/' }]; scan(false)`, cardPopup.session);
  expect(await waitFor(`document.getElementById('parsed-title').textContent === 'Bottle you clicked in the list' && !document.getElementById('fields').hidden && 'ok'`, cardPopup.session), 'ok', 'popup shows the bottle');
  const lookup = await waitFor(`chrome.storage.session.get('lookup:${list.tabId}-card').then((r) => { const l = r['lookup:${list.tabId}-card']; return l && l.state !== 'searching' && l; })`, worker, 20000);
  expect(lookup && lookup.state, 'match', 'lookup');
  expect(lookup.match.id, '233907', 'match');
  // The two copy icons next to the Whiskybase ID: the ID, and the URL.
  await waitFor(`document.querySelectorAll('.wb-id .copy').length === 2`, cardPopup.session);
  const copied = await evaluate(`(async () => {
    const out = [];
    navigator.clipboard.writeText = async (t) => { out.push(t); };
    const [id, url] = document.querySelectorAll('.wb-id .copy');
    const titles = [id.title, url.title];
    id.click(); url.click();
    await new Promise((r) => setTimeout(r, 50));
    return { out, titles, after: url.title };
  })()`, cardPopup.session);
  expect(copied.titles.join(' | '), 'Copy Whiskybase ID to clipboard | Copy Whiskybase URL to clipboard', 'tooltips');
  expect(copied.out[0], 'WB233907', 'ID copied');
  expect(/^https:\/\/www\.whiskybase\.com\/.*233907/.test(copied.out[1]), true, 'URL copied: ' + copied.out[1]);
  expect(copied.after, 'Copied', 'tick shown');
  await evaluate(`chrome.tabs.remove(${cardPopup.tabId})`, worker);
});

const majestic = await openPage(MAJESTIC);
const titleIconIn = `(() => { const h = document.querySelector('[data-bottle-lookup-title]'); return h && h.parentElement.className; })()`;
await check('two titles (phones, larger screens): the icon goes after the one shown', async () => {
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false }, majestic.session);
  expect(await waitFor(titleIconIn, majestic.session), 'product-info__name d-none-mobile', 'at 1200px');
  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 800, deviceScaleFactor: 1, mobile: true }, majestic.session);
  expect(await waitFor(`${titleIconIn} === 'product-info__name d-block-mobile' && 'moved'`, majestic.session), 'moved', 'at 400px');
});

const smws = await openPage('https://smws.com/tempest-in-the-tropics-3-369/');
await check('smws.com: distillery name after the bottle code', async () => {
  const note = await waitFor(`(() => { const h = document.querySelector('[data-bottle-lookup-smws]'); return h && h.getAttribute('data-bottle-lookup-smws') + h.shadowRoot.textContent; })()`, smws.session);
  expect(note, '3.369 (Bowmore)', 'note');
  // The bottle's own details have room: the name is not cut short there.
  expect(await evaluate(`document.querySelector('.productView-details [data-bottle-lookup-smws]').shadowRoot.querySelector('span span').style.maxWidth`, smws.session), '', 'max width');
});
await check('smws.com: the note is not part of the page text the detector reads', async () => {
  const d = await detection(smws.tabId);
  expect(d.status, 'whisky', 'detection');
  if (/Bowmore/.test(d.whisky.name)) throw new Error(`name: ${d.whisky.name}`);
});

const lot = await openPage(LOT);
await check('whiskyauction.com lot: matched, and its photo gets the badge', async () => {
  const lookup = await waitFor(`chrome.storage.session.get('lookup:${lot.tabId}').then((r) => { const l = r['lookup:${lot.tabId}']; return l && l.state !== 'searching' && l; })`, worker, 20000);
  expect(lookup && lookup.state, 'match', 'lookup');
  expect(lookup.match.id, '36642', 'match');
  const badge = await waitFor(`(() => { const h = document.querySelector('[data-bottle-lookup-page]'); return h && h.parentElement.querySelector('img').className + ' ' + h.shadowRoot.querySelector('b').textContent; })()`, lot.session);
  expect(badge, 'detailpage-image 93.75', 'photo badge');
  const title = await evaluate(`document.querySelector('[data-bottle-lookup-page]').shadowRoot.querySelector('span').title`, lot.session);
  // The number of ratings is only known once the popup has shown the bottle.
  expect(title, 'WB36642: Port Ellen 1970 GM. Rating: 93.75', 'tooltip');
});

// Its list loads the cards by script (one card as the site renders it), while
// a clock on the page rewrites its text every 200ms.
const CARD = '<div class="cardcontent"><a class="card-link" href="/item/4838071" target="_BLANK"><div class="cardcontent-top">' +
  '<div class="cardcontent-title cardcontent-title-auction"> #4838071 </div><div class="cardcontent-image">' +
  '<img src="https://cdn.whiskyauction.com/auction/i/im2611card/483807101.jpg" class="rounded" loading="lazy"></div>' +
  '<div class="cardcontent-description-text">Gordon &amp; MacPhail<br>62.4% Vol, 750 ml</div></div></a></div>';
const auction = await openPage('https://www.whiskyauction.com/wac/auctionBrowser');
await check('whiskyauction.com list: the card of the lot matched before gets its badge', async () => {
  await waitFor(`document.readyState === 'complete'`, auction.session);
  await evaluate(`(() => { const c = document.createElement('span'); document.body.append(c); setInterval(() => (c.textContent = new Date().toISOString()), 200); return 1; })()`, auction.session);
  await sleep(1500);
  await evaluate(`document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(CARD)}), 1`, auction.session);
  const badges = await waitFor(`(() => { const b = [...document.querySelectorAll('[data-bottle-lookup]')].map((h) => h.closest('a').getAttribute('href') + ' ' + h.shadowRoot.querySelector('b').textContent); return b.length && b; })()`, auction.session);
  expect(JSON.stringify(badges), JSON.stringify(['/item/4838071 93.75']), 'badges');
});
await check('whiskyauction.com list: the tooltip has the number of ratings once known', async () => {
  // As stored after the popup showed the bottle's details.
  await evaluate(`chrome.storage.local.get(null).then((all) => chrome.storage.local.set(Object.fromEntries(Object.entries(all).filter(([k, v]) => k.startsWith('known:') && v.id === '36642').map(([k, v]) => [k, { ...v, reviews: 12 }])))).then(() => 1)`, worker);
  await evaluate(`location.reload(), 1`, auction.session);
  await waitFor(`document.readyState === 'complete'`, auction.session);
  await evaluate(`document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(CARD)}), 1`, auction.session);
  const title = await waitFor(`(() => { const h = document.querySelector('[data-bottle-lookup]'); return h && h.shadowRoot.querySelector('span').title; })()`, auction.session);
  expect(title, 'WB36642: Port Ellen 1970 GM. Rating: 93.75 (based on 12 ratings)', 'tooltip');
});

// SMWS's list, whose address once had a match stored (taken for a bottle before
// lists were recognised); its cards come by script, one as the site renders it.
const SMWS_CARD = '<li class="product"><article class="itemSmall card"><figure class="card-figure"><a href="https://smws.com/barrelbutt/">' +
  '<div class="card-img-container"><img class="card-image" src="https://cdn11.bigcommerce.com/s-vagfena5nz/images/1.309.png" alt="Barrelbutt"></div></a></figure>' +
  '<div class="card-body"><p class="caskNo">Cask No. 1.309</p><h3 class="card-title"><a href="https://smws.com/barrelbutt/">Barrelbutt</a></h3></div></article></li>';
const bottle1309 = { id: '999001', url: 'https://www.whiskybase.com/whiskies/whisky/999001', text: 'SMWS 1.309 Barrelbutt', rating: null, reviews: null };
await evaluate(`chrome.storage.local.set({ ['known:' + KnownPages.key(${JSON.stringify(SMWS_LIST)})]: ${JSON.stringify(bottle1309)}, ['known:' + KnownPages.key('https://smws.com/barrelbutt/')]: ${JSON.stringify(bottle1309)} })`, worker);
const smwsList = await openPage(SMWS_LIST);
await check('a list with a match stored for its own address: one badge per photo, on the photo', async () => {
  await waitFor(`document.readyState === 'complete'`, smwsList.session);
  // The saved page keeps its body hidden until the site's script shows it.
  await evaluate(`document.body.removeAttribute('style'), document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(SMWS_CARD)}), 1`, smwsList.session);
  await waitFor(`document.querySelector('[data-bottle-lookup]')`, smwsList.session);
  await sleep(1500);
  const found = await evaluate(`JSON.stringify([...document.querySelectorAll('[data-bottle-lookup], [data-bottle-lookup-page]')].map((h) => {
    const p = h.parentElement.querySelector('img').getBoundingClientRect(), b = h.getBoundingClientRect();
    return (h.hasAttribute('data-bottle-lookup-page') ? 'page' : 'list') + ' badge: centre ' + Math.round(b.left + b.width / 2 - (p.left + p.width / 2)) + ', gap ' + Math.round(p.bottom - b.bottom);
  }))`, smwsList.session);
  expect(found, JSON.stringify(['list badge: centre 0, gap 6']), 'badges');
  // In a card, a long name is cut short (with an ellipsis) to fit.
  const width = await waitFor(`(() => { const h = document.querySelector('.card [data-bottle-lookup-smws]'); return h && h.getAttribute('data-bottle-lookup-smws') + ' ' + h.shadowRoot.querySelector('span span').style.maxWidth; })()`, smwsList.session);
  expect(width, '1.309 6em', 'note in a card');
});

// A Google Sheet: the page as far as the extension reads it (the name box and
// the formula bar; the grid is a canvas), and the cells from its gviz endpoint.
await check('Google Sheets: the cells selected are a bottle, looked up on Whiskybase', async () => {
  const sheet = await openPage(SHEET);
  // Not to be read until the user says so: the dot on the icon asks.
  const asked = await waitFor(`chrome.tabs.sendMessage(${sheet.tabId}, { type: 'whisky:get' }).then((r) => r && r.source === 'sheets' && r)`, worker);
  expect(asked.error, 'notallowed', 'not read without consent');
  expect(await waitFor(`marks.get(${sheet.tabId})`, worker), 'ask', 'dot on the icon');
  // The dot without automatic checking: declarative rules, a plain icon for the sheets chosen for.
  const rules = `new Promise((r) => chrome.declarativeContent.onPageChanged.getRules(r)).then((rs) => rs.map((r) => r.id + ' ' + r.conditions[0].pageUrl.urlMatches).join('; '))`;
  expect(await waitFor(`${rules}.then((r) => r.includes('sheet-new') && r)`, worker), 'sheet-new ^https://docs\\.google\\.com/spreadsheets/(?:u/\\d+/)?d/', 'rule for new sheets');
  await evaluate(`chrome.storage.local.set({ 'sheet:e2e-sheet': true })`, worker);
  expect(await waitFor(`${rules}.then((r) => r.includes('sheet-decided') && 'ok')`, worker), 'ok', 'rule for the sheets chosen for');
  expect(await evaluate(`${rules}.then((r) => r.split('; ').find((x) => x.startsWith('sheet-decided')))`, worker), 'sheet-decided ^https://docs\\.google\\.com/spreadsheets/(?:u/\\d+/)?d/(?:e2e-sheet)(?:[/?#]|$)', 'enabled sheet in it');
  const result = await waitFor(`chrome.tabs.sendMessage(${sheet.tabId}, { type: 'whisky:get' }).then((r) => r && r.source === 'sheets' && !r.error && r)`, worker);
  expect(result.status, 'whisky', 'detection');
  expect(result.whisky.distillery, 'Inchgower', 'distillery');
  expect(result.whisky.abv, 44.5, 'ABV, from the column headed ABV');
  expect(result.url, `${SHEET.split('#')[0]}#gid=0&range=A3%3AE3`, 'address for the cells');
  const lookup = await waitFor(`chrome.storage.session.get('lookup:${sheet.tabId}').then((r) => { const l = r['lookup:${sheet.tabId}']; return l && l.state !== 'searching' && l; })`, worker, 20000);
  expect(lookup && lookup.state, 'match', 'lookup');
  expect(lookup.match.id, '233907', 'match');
  const stored = await evaluate(`chrome.storage.local.get(null).then((all) => Object.keys(all).filter((k) => k.includes('docs.google.com')))`, worker);
  expect(stored.length, 0, 'nothing stored for the sheet as a page');

  // A Whiskybase link in the cells: that bottle, without a search.
  await evaluate(`document.getElementById('t-name-box').value = 'A4:E4'`, sheet.session);
  const linked = await detection(sheet.tabId);
  expect(linked.whisky.wbId, '233907', 'Whiskybase ID');
  expect(linked.reasons[0].points, 10, 'points for the Whiskybase ID');
  const byId = await waitFor(`chrome.storage.session.get('lookup:${sheet.tabId}').then((r) => { const l = r['lookup:${sheet.tabId}']; return l && l.byId && l.state !== 'searching' && l; })`, worker, 20000);
  expect(byId && byId.state, 'match', 'lookup by ID');
  expect(byId.match.text, 'Inchgower Madeira Finish MM', 'name from the bottle page');

  // A whole row: its Whiskybase link settles it, as text or as a link on a cell.
  for (const row of ['7:7', '8:8']) {
    await evaluate(`document.getElementById('t-name-box').value = '${row}'`, sheet.session);
    expect((await detection(sheet.tabId)).whisky.wbId, '233907', `Whiskybase ID in row ${row}`);
  }

  // Several bottles.
  await evaluate(`document.getElementById('t-name-box').value = 'A5:E6'`, sheet.session);
  const several = await detection(sheet.tabId);
  expect(several.status === 'none' && several.multiple, true, 'several bottles');

  // A Whiskybase link elsewhere in the row counts; the other cells not selected don't.
  await evaluate(`document.getElementById('t-name-box').value = 'A10:B10'`, sheet.session);
  const elsewhere = await detection(sheet.tabId);
  expect(elsewhere.whisky.wbId, '233907', 'Whiskybase link in a cell not selected');
  expect(JSON.stringify(elsewhere).includes('Lagavulin'), false, 'nothing else from cells not selected');

  // The Distillery column, for a known distillery or not.
  for (const [row, name] of [['A11:D11', 'Jura'], ['A12:D12', 'Lochlea']]) {
    await evaluate(`document.getElementById('t-name-box').value = '${row}'`, sheet.session);
    expect((await detection(sheet.tabId)).whisky.distillery, name, `distillery in ${row}`);
  }

  // Headings below a title: found in the top rows, remembered, and checked
  // again (rows 1 to 4) the next time, when a row above them has gone.
  await evaluate(`location.hash = 'gid=7'; document.getElementById('t-name-box').value = 'A5:C5'`, sheet.session);
  const titled = await detection(sheet.tabId);
  expect(`${titled.labelsAt} ${titled.whisky.abv}`, 'A4:C4 54.2', 'headings in row 4');
  expect(await evaluate(`chrome.storage.local.get('sheetHeadings:e2e-sheet:7').then((r) => r['sheetHeadings:e2e-sheet:7'])`, worker), 4, 'remembered');
  SHEET_GRIDS[7] = { 1: SHEET_GRIDS[7][1], 3: SHEET_GRIDS[7][4], 4: SHEET_GRIDS[7][5], 5: SHEET_GRIDS[7][6] };
  sheetRequests.length = 0;
  const moved = await detection(sheet.tabId);
  expect(`${moved.labelsAt} ${moved.whisky.abv}`, 'A3:C3 43', 'headings now in row 3');
  expect(sheetRequests.filter((r) => r.startsWith('7:A1')).join(' '), '7:A1:C4', 'rows 1 to 4 read');
  expect(await evaluate(`chrome.storage.local.get('sheetHeadings:e2e-sheet:7').then((r) => r['sheetHeadings:e2e-sheet:7'])`, worker), 3, 'remembered again');
  await evaluate(`location.hash = 'gid=0'`, sheet.session);

  // Copied cells (Ctrl+C) come with their links, and are looked up straight away.
  await evaluate(`(() => {
    document.getElementById('t-name-box').value = 'C9';
    const data = new DataTransfer();
    data.setData('text/plain', 'Inchgower MM');
    data.setData('text/html', '<google-sheets-html-origin><table><tr><td><a href="https://www.whiskybase.com/whiskies/whisky/233907/inchgower">Inchgower MM</a></td></tr></table>');
    document.body.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true }));
  })()`, sheet.session);
  const copied = await waitFor(`chrome.storage.session.get('lookup:${sheet.tabId}').then((r) => { const l = r['lookup:${sheet.tabId}']; return l && l.pageUrl.endsWith('range=C9') && l.state === 'match' && l; })`, worker, 20000);
  expect(copied && copied.match.id, '233907', 'copied cells looked up');
  expect((await detection(sheet.tabId)).range, 'C9', 'the copy stands for the selection');

  // The busy glass in the toolbar icon, drawn in the worker.
  expect(await evaluate(`(() => { const i = drawIcon(60, 'whisky'); return i[16].width === 16 && i[32].width === 32; })()`, worker), true, 'icons drawn');
  expect(await evaluate(`marks.get(${sheet.tabId})`, worker), undefined, 'no mark next to WB');
  expect(await evaluate(`(async () => { startBusy(${sheet.tabId}); await new Promise((r) => setTimeout(r, 300)); const on = busyTabs.has(${sheet.tabId}); stopBusy(${sheet.tabId}); return on && !busyTabs.has(${sheet.tabId}); })()`, worker), true, 'busy on and off');

  // The popup says where the bottle came from.
  const popup = await openPage(await evaluate(`chrome.runtime.getURL('popup/popup.html')`, worker));
  await waitFor(`document.readyState === 'complete'`, popup.session);
  await evaluate(`chrome.tabs.query = async () => [{ id: ${sheet.tabId}, url: ${JSON.stringify(SHEET)} }]; scan(false)`, popup.session);
  expect(await waitFor(`document.getElementById('parsed-title').textContent === 'Whisky information from sheet' && document.querySelector('.wb-id') && 'ok'`, popup.session), 'ok', 'popup');
  expect(await evaluate(`document.getElementById('sheet-cells').textContent`, popup.session), 'Cells read from the sheet: C9 (column headings: C1). CSV data', 'cells in the details');
  const csv = await evaluate(`new Promise((resolve) => {
    navigator.clipboard.writeText = async (text) => resolve(text);
    document.querySelector('.csv-data').click();
  })`, popup.session);
  expect(csv, '"Bottler"\n"Inchgower MM"', 'CSV data copied');
  expect(await evaluate(`document.querySelector('.wb-details p').textContent`, popup.session), 'The Whiskybase ID is in the selected cells, so there was nothing to search for.', 'match details');
  // One empty cell (Sheets always has one selected): asks for a selection.
  await evaluate(`document.getElementById('t-name-box').value = 'B2'`, sheet.session);
  await evaluate(`scan(true)`, popup.session);
  expect(await waitFor(`document.getElementById('parsed-title').textContent === 'Select cells to start analysis of whisky information' && 'ok'`, popup.session), 'ok', 'popup asks for a selection');
  expect(await evaluate(`getComputedStyle(document.getElementById('status')).borderLeftStyle === 'none' && !document.getElementById('status').textContent.includes('Ctrl+C') && !document.getElementById('sheet-tip').hidden`, popup.session), true, 'hint as plain text, the Ctrl+C tip below it');
  await evaluate(`document.getElementById('t-name-box').value = 'C9'`, sheet.session);
  await evaluate(`scan(true)`, popup.session);
  await waitFor(`document.querySelector('.wb-id') && 'ok'`, popup.session);

  // Disabled in the popup: not read any more, until enabled again there.
  const shown = (id) => `!document.getElementById('${id}').hidden`;
  expect(await evaluate(`${shown('sheet-disable')} && !${shown('sheet-consent')} && ${shown('sheet-tip')}`, popup.session), true, 'link to disable, no button, the Ctrl+C tip');
  await evaluate(`document.getElementById('sheet-disable').click()`, popup.session);
  expect(await waitFor(`chrome.storage.local.get('sheet:e2e-sheet').then((r) => r['sheet:e2e-sheet'] === false && 'off')`, worker), 'off', 'disabled for this sheet');
  expect((await detection(sheet.tabId)).error, 'notallowed', 'not read once disabled');
  expect(await waitFor(`${shown('sheet-consent')} && !${shown('sheet-disable')} && !document.getElementById('sheet-enable').checked && document.getElementById('status').hidden && document.getElementById('parsed-title').textContent === 'Whisky information from Google Sheets' && 'ok'`, popup.session), 'ok', 'popup offers the button again');
  expect(await evaluate(`marks.get(${sheet.tabId})`, worker), undefined, 'no dot once disabled');
  expect(await evaluate(`${shown('sheet-copy')} && !${shown('notice-auto')}`, popup.session), true, 'Ctrl+C in the explanation, no banner');
  // Without automatic checking: no Ctrl+C, until the banner turns it on.
  await evaluate(`chrome.storage.local.set({ autoCheck: false })`, worker);
  await evaluate(`scan(true)`, popup.session);
  expect(await waitFor(`${shown('sheet-consent')} && !${shown('sheet-copy')} && !${shown('notice-auto')} && 'ok'`, popup.session), 'ok', 'no Ctrl+C, no banner');
  await evaluate(`document.getElementById('sheet-enable').click()`, popup.session);
  expect(await waitFor(`chrome.storage.local.get('sheet:e2e-sheet').then((r) => r['sheet:e2e-sheet'] === true && 'on')`, worker), 'on', 'enabled with the button');
  expect(await waitFor(`!${shown('sheet-consent')} && ${shown('sheet-disable')} && document.querySelector('.wb-id') && 'ok'`, popup.session), 'ok', 'popup reads the cells once enabled');
  expect(await evaluate(`${shown('notice-auto')} && ${shown('notice-auto-sheets')} && !${shown('sheet-tip')}`, popup.session), true, 'banner, with Ctrl+C');
  await evaluate(`chrome.storage.local.set({ autoCheck: true })`, worker);
  await evaluate(`chrome.storage.local.remove('sheet:e2e-sheet')`, worker);
  await evaluate(`chrome.tabs.remove(${popup.tabId})`, worker);
});

console.log(failures ? `\n${failures} failed` : '\nAll browser tests passed');
process.exit(failures ? 1 : 0);
