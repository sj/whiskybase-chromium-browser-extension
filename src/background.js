/*
 * Background service worker:
 *  - when automatic checking is on (the user granted access to all sites),
 *    keeps the detector registered as a content script on every page;
 *  - shows the detection result as a per-tab badge on the toolbar icon
 *    (Chrome resets tab-specific badges on navigation);
 *  - for confident detections, looks the bottle up on Whiskybase and stores
 *    the outcome per tab in chrome.storage.session, where the popup reads it;
 *  - offers a right-click menu entry on pages, which says what it does for the
 *    page in the active tab and opens the popup (on a list of bottles, for the
 *    bottle right-clicked);
 *  - when a search on Whiskybase fails, opens it in a tab for the user and reads
 *    the results from that tab once they load; while the checks go on, that
 *    tab (while it stays on Whiskybase) does the requests instead.
 *
 * Debugging: `chrome.storage.local.set({ debugSimulateSearchFailure: true })` in this
 * worker's DevTools console makes every Whiskybase page request act as if
 * it failed (see DEVELOPMENT.md); `false` turns it off again. Likewise,
 * `debugSimulateSlowDataLoads` holds back the bottle details (photo, price and
 * so on) for 5 seconds, to show the popup while they load.
 */
'use strict';

importScripts('whiskybase.js', 'known-pages.js', 'sheets.js');

const BADGES = {
  match: { text: 'WB', color: '#1f5fa8', title: 'Found on Whiskybase' },
  whisky: { text: '✓', color: '#2e7d32', title: 'Whisky bottle detected' },
  possible: { text: '?', color: '#c77700', title: 'Possibly a whisky bottle' },
  ask: { text: '', color: '#777777', title: 'Click to enable bottle analysis for this Google Sheet' },
  none: { text: '', color: '#777777', title: 'No whisky bottle detected' },
};

const AUTO_MIN_CONFIDENCE = 0.9; // detections below this are only searched on request

// Looked up by itself: a confident detection on a page; in a Google Sheet, any
// whisky in the cells, since the user picked those cells (a sheet has no shop's
// signs of a bottle on sale to be confident about).
function autoLookup(result) {
  if (result.source === 'sheets') return result.status !== 'none';
  return result.status === 'whisky' && result.confidence >= AUTO_MIN_CONFIDENCE;
}
const CACHE_MS = 60 * 60 * 1000; // reuse a search result for an hour
const MIN_GAP_MS = 3000; // at least this long between requests to Whiskybase
const BLOCKED_PAUSE_MS = 2 * 60 * 1000; // no requests of the background's own this long after rate limiting or another check

// Last page URL reported per tab, to drop lookups that finish after navigating away.
const pageUrls = new Map();
let queue = Promise.resolve();
let lastRequestAt = 0;

// A detected bottle is marked in the icon itself (a green dot, orange for a
// possible one) rather than with a ✓ or ? badge, which would cover the glass
// that fills while the bottle is looked up (see below). WB stays a badge.
const marks = new Map(); // tabId → 'whisky' | 'possible' | 'ask' (a Google Sheet to choose for)

function setBadge(tabId, key, name) {
  const badge = BADGES[key] || BADGES.none;
  const title = key === 'none' || !name ? badge.title : `${badge.title}: ${name}`;
  const mark = MARK_COLORS[key] ? key : null;
  chrome.action.setBadgeText({ tabId, text: mark ? '' : badge.text });
  chrome.action.setBadgeBackgroundColor({ tabId, color: badge.color });
  chrome.action.setTitle({ tabId, title: `Bottle lookup for Whiskybase – ${title}` });
  if (mark) marks.set(tabId, mark);
  else marks.delete(tabId);
  if (!busyTabs.has(tabId)) showIcon(tabId);
}

// ---------------------------------------------------------------------------
// The toolbar icon, drawn here (on an OffscreenCanvas, from icons/icon.svg in
// its 128 units) when it shows more than the plain icon: the mark for a
// detected bottle, and the glass filling up, over and over, while a tab's
// bottle is looked up on Whiskybase (and, in Google Sheets, while the copied
// or selected cells are read).

const ICON_PATHS = { 16: '/icons/icon16.png', 32: '/icons/icon32.png' };
const GLASS = 'M46 16H82C80 26 78 34 81 44C90 58 96 70 94 82C92 92 84 96 78 97L77 102C83 103 88 105 88 109C88 112 86 113 84 113H44C42 113 40 112 40 109C40 105 45 103 51 102L50 97C44 96 36 92 34 82C32 70 38 58 47 44C50 34 48 26 46 16Z';
const WHISKY = 'M42 64H86C90 72 90 80 88 84C85 90 78 92 70 92H58C50 92 43 90 40 84C38 80 38 72 42 64Z';
const MARK_COLORS = { whisky: '#22c55e', possible: '#f59e0b', ask: '#22c55e' };
const BUSY_LEVELS = [92, 88, 84, 80, 76, 72, 68, 64, 60, 56, 52, 52, 52, 52]; // the whisky's surface, empty to full and a moment full
const BUSY_FRAME_MS = 110;
const BUSY_MAX_MS = 60 * 1000; // in case the end is never heard of (the worker restarted, say)
const busyTabs = new Map(); // tabId → { timer, until, frame }
const iconImages = new Map();

/** The icon at 16 and 32 pixels: the whisky up to `level` (null: as in the icon), with a mark for `mark` (or none). */
function drawIcon(level, mark) {
  const key = `${level}|${mark}`;
  if (iconImages.has(key)) return iconImages.get(key);
  const glass = new Path2D(GLASS);
  const inside = new Path2D(); // within the glass's walls
  inside.addPath(glass, new DOMMatrix().translate(64, 64).scale(0.9, 0.92).translate(-64, -64));
  const color = MARK_COLORS[mark];
  const images = {};
  for (const size of [16, 32]) {
    const ctx = new OffscreenCanvas(size, size).getContext('2d');
    ctx.scale(size / 128, size / 128);
    ctx.fillStyle = '#7a3e12';
    ctx.beginPath();
    ctx.roundRect(4, 4, 120, 120, 26);
    ctx.fill();
    ctx.fillStyle = '#fff6e6';
    ctx.fill(glass);
    ctx.fillStyle = '#e39b2d';
    if (level == null) {
      ctx.fill(new Path2D(WHISKY));
    } else {
      // From the bottom of the bowl up to the whisky's surface.
      ctx.save();
      ctx.clip(inside);
      ctx.fillRect(0, level, 128, 92 - level);
      ctx.restore();
    }
    if (color) {
      // A notification dot in the top right corner.
      ctx.fillStyle = color;
      ctx.strokeStyle = '#7a3e12';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(104, 24, 20, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    images[size] = ctx.getImageData(0, 0, size, size);
  }
  iconImages.set(key, images);
  return images;
}

/** The tab's icon: its mark, and the whisky up to `level` while busy. */
function showIcon(tabId, level = null) {
  const mark = marks.get(tabId) || null;
  const icon = level == null && !mark ? { path: ICON_PATHS } : { imageData: drawIcon(level, mark) };
  return chrome.action.setIcon({ tabId, ...icon }).catch(() => stopBusy(tabId)); // the tab may be gone
}

function startBusy(tabId) {
  if (!Number.isInteger(tabId)) return;
  const running = busyTabs.get(tabId);
  if (running) return void (running.until = Date.now() + BUSY_MAX_MS);
  const entry = { until: Date.now() + BUSY_MAX_MS, frame: 0 };
  const tick = () => {
    if (Date.now() > entry.until) return stopBusy(tabId);
    showIcon(tabId, BUSY_LEVELS[entry.frame++ % BUSY_LEVELS.length]);
  };
  entry.timer = setInterval(tick, BUSY_FRAME_MS);
  busyTabs.set(tabId, entry);
  tick();
}

function stopBusy(tabId) {
  const entry = busyTabs.get(tabId);
  if (!entry) return;
  clearInterval(entry.timer);
  busyTabs.delete(tabId);
  showIcon(tabId);
}

// ---------------------------------------------------------------------------
// Whiskybase search: cached, throttled, one request at a time

const SLOW_LOAD_MS = 5000; // how long debugSimulateSlowDataLoads holds back the bottle details

async function debugFlag(name) {
  return !!(await chrome.storage.local.get(name))[name];
}

/** Fetches a Whiskybase page and runs `analyse` on its HTML; 'blocked' when it fails on a check. */
async function fetchPage(url, analyse) {
  if (await debugFlag('debugSimulateSearchFailure')) return { state: 'blocked', url, status: 403 };
  const wait = lastRequestAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestAt = Date.now();
  try {
    const res = await fetch(url, { credentials: 'include', redirect: 'follow' });
    const page = analyse(await res.text());
    if (page.challenge || res.headers.get('cf-mitigated')) return { state: 'blocked', url, status: res.status };
    if (!res.ok) return { state: 'error', url, status: res.status, error: `HTTP ${res.status}` };
    return { state: 'ok', url, status: res.status, page };
  } catch (e) {
    return { state: 'error', url, error: String(e) };
  }
}

async function pausedAfterCheck() {
  const { blockedAt } = await chrome.storage.session.get('blockedAt');
  return !!blockedAt && Date.now() - blockedAt < BLOCKED_PAUSE_MS;
}

/**
 * Cached, throttled, one-at-a-time fetch; `analyse` must return plain data.
 * When the request to Whiskybase fails, or requests are paused after a check, the
 * helper tab (below) does it instead if there is one.
 */
async function cachedFetch(key, url, analyse) {
  const cached = (await chrome.storage.session.get(key))[key];
  // While simulating blocks, cached pages would hide them.
  if (cached && Date.now() - cached.at < CACHE_MS && !(await debugFlag('debugSimulateSearchFailure'))) return { ...cached.value, cached: true };

  const run = queue.then(async () => {
    const direct = (await pausedAfterCheck()) ? { state: 'blocked', url, paused: true } : await fetchPage(url, analyse);
    if (direct.state !== 'blocked') return direct;
    if (!direct.paused) await chrome.storage.session.set({ blockedAt: Date.now() });
    return (await fetchInHelperTab(url, analyse)) || direct;
  });
  queue = run.catch(() => {});
  const value = await run;
  if (value.state === 'ok') await chrome.storage.session.set({ [key]: { at: Date.now(), value } });
  return value;
}

async function search(query) {
  const r = await cachedFetch(`search:${query}`, Whiskybase.searchUrl(query), Whiskybase.analyseSearchHtml);
  return r.state === 'ok' ? { ...r, total: r.page.total, results: r.page.whiskies } : r;
}

const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/** Image type from the first bytes, for servers that send a generic content type. */
function sniffImageType(b) {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'image/avif';
  return null;
}

async function fetchPhoto(url) {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_PHOTO_BYTES) return { error: `too large (${Math.round(bytes.length / 1024)} kB)` };
    const header = (res.headers.get('content-type') || '').split(';')[0].trim();
    const type = header.startsWith('image/') ? header : sniffImageType(bytes);
    if (!type) return { error: `not an image (${header || 'no content type'})` };
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { data: `data:${type};base64,${btoa(bin)}` };
  } catch (e) {
    return { error: String(e) };
  }
}

/**
 * The bottle photo as a data: URL, trying each candidate URL and its other
 * sizes. Whiskybase's image host applies rate limiting and other checks too, so photos are
 * fetched like the pages (with the browser's cookies) rather than loaded by
 * the popup directly. Returns { url, data } or { note } saying why there is none.
 */
async function photoData(urls) {
  const tried = [...new Set(urls.filter(Boolean).flatMap(Whiskybase.photoVariants))];
  if (!tried.length) return { note: 'Whiskybase has no photo of this bottle.' };
  let error = '';
  for (const url of tried) {
    const key = `photo:${url}`;
    const cached = (await chrome.storage.session.get(key))[key];
    if (cached) return { url, data: cached };
    const r = await fetchPhoto(url);
    if (r.data) {
      await chrome.storage.session.set({ [key]: r.data });
      return { url, data: r.data };
    }
    error = error || r.error;
  }
  return { url: tried[0], note: `The Whiskybase photo could not be loaded: ${error}.` };
}

/**
 * Rating, number of ratings, shop price and photo from the bottle's own page,
 * plus a note saying why the review count or price is missing, if it is.
 */
async function bottleDetails(match) {
  const r = await cachedFetch(`bottle:${match.id}`, match.url, Whiskybase.analyseBottleHtml);
  if (r.state !== 'ok') {
    const why = r.state === 'blocked' ? 'rate limiting or another check' : r.error || 'unknown error';
    return { note: `The Whiskybase bottle page could not be loaded (${why}), so the number of reviews and the price estimate are missing.` };
  }
  return { ...r.page, note: r.page.price ? null : missingPriceNote(r.page) };
}

function missingPriceNote(page) {
  if (!page.signedIn) {
    return 'No price estimate: Whiskybase sent the bottle page as to a signed-out visitor, without shop prices. Are you signed in on whiskybase.com in this browser?';
  }
  if (!page.priceBlock) return 'No price estimate: the Whiskybase bottle page has no Average Shop Price on it.';
  return 'No price estimate: no shop currently lists this bottle on Whiskybase.';
}

// ---------------------------------------------------------------------------
// Lookup per tab

const brief = (r) =>
  r && { id: r.id, url: r.url, text: r.text, score: r.score, reasons: r.reasons, rating: r.rating, photo: r.photo };

// A lookup is kept per tab, and per tab for a bottle identified from a list
// (slot "<tabId>-card", see the page menu below).
const tabOf = (slot) => Number.parseInt(slot, 10);

async function setLookup(tabId, lookup) {
  if (Number.isInteger(tabId)) (lookup.state === 'searching' ? startBusy : stopBusy)(tabId);
  await chrome.storage.session.set({ [`lookup:${tabId}`]: lookup });
  if (lookup.state === 'match') refreshPageMenu();
}

/**
 * Searches Whiskybase for the detected bottle and stores the outcome: state is
 * 'searching', 'match', 'nomatch', 'blocked', 'waiting' (for a search tab the
 * user opened after a failed search), 'noaccess' or 'error'. `searched` is a search
 * outcome already in hand (read from such a tab).
 */
async function lookup(tabId, pageUrl, whisky, searched) {
  if (whisky && whisky.wbId) return lookupById(tabId, pageUrl, whisky.wbId);
  const query = Whiskybase.buildQuery(whisky);
  const base = { pageUrl, query, searchUrl: Whiskybase.searchUrl(query) };
  if (!query) return setLookup(tabId, { ...base, state: 'error', error: 'Nothing to search for' });
  if (!(await chrome.permissions.contains({ origins: Whiskybase.HOSTS }))) {
    return setLookup(tabId, { ...base, state: 'noaccess' });
  }

  if (!searched) await setLookup(tabId, { ...base, state: 'searching' });
  const r = searched || (await search(query));
  if (pageUrls.get(tabId) !== pageUrl) return; // navigated away meanwhile

  if (r.state !== 'ok') {
    return setLookup(tabId, { ...base, state: r.state, error: r.error, status: r.status });
  }
  const { match, ranked } = Whiskybase.matchResults(whisky, r.results);
  const result = {
    ...base,
    state: match ? 'match' : 'nomatch',
    total: r.total,
    cached: !!r.cached,
    match: brief(match),
    candidates: ranked.slice(0, 5).map(brief),
  };
  await setLookup(tabId, result);
  await rememberMatch(tabId, pageUrl, match);
  if (match && Number.isInteger(tabId)) setBadge(tabId, 'match', `${Whiskybase.displayId(match.id)} ${match.text}`);
}

/**
 * A bottle whose Whiskybase ID is known already (from a Google Sheet's cells):
 * no search, its page is the match. Stored as a lookup like any other.
 */
async function lookupById(tabId, pageUrl, id) {
  const url = Whiskybase.WHISKY_URL + id;
  const base = { pageUrl, query: '', searchUrl: url, byId: true };
  if (!(await chrome.permissions.contains({ origins: Whiskybase.HOSTS }))) {
    return setLookup(tabId, { ...base, state: 'noaccess' });
  }
  await setLookup(tabId, { ...base, state: 'searching' });
  const r = await cachedFetch(`bottle:${id}`, url, Whiskybase.analyseBottleHtml);
  if (pageUrls.get(tabId) !== pageUrl) return; // moved on meanwhile
  if (r.state !== 'ok') return setLookup(tabId, { ...base, state: r.state, error: r.error, status: r.status });
  if (!r.page.name) return setLookup(tabId, { ...base, state: 'error', error: `No bottle WB${id} on Whiskybase` });
  const match = { id, url, text: r.page.name, rating: r.page.rating, photo: r.page.photo };
  await setLookup(tabId, { ...base, state: 'match', total: 1, cached: !!r.cached, match, candidates: [match] });
  if (Number.isInteger(tabId)) setBadge(tabId, 'match', `${Whiskybase.displayId(id)} ${match.text}`);
}

// ---------------------------------------------------------------------------
// Bottles matched before, by page address (known:<key>), so that a list of
// bottles linking to those pages can show them with their rating (content.js).
// Only what is stored here is used for that: nothing is looked up. Kept in
// local storage, unlike the lookups, so that it lasts beyond the session.

// The address the page in the tab gives as its own (rel=canonical), from content.js.
async function pageCanonical(tabId, pageUrl) {
  if (!Number.isInteger(tabId)) return null; // a bottle from a list: not the page in the tab
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'whisky:get' });
    return r && r.url === pageUrl ? r.canonical || null : null;
  } catch (e) {
    return null; // no content script in the tab (any more)
  }
}

// Under the page's address, and its canonical address, even when that is the
// same one: a list's link with a query is also tried without it as a canonical
// address, so a parameter the page's canonical address leaves out doesn't count.
// Not a home page, which some sites give as every page's canonical address.
async function rememberMatch(tabId, pageUrl, match) {
  if (SheetCells.isSheet(pageUrl)) return; // cells in a spreadsheet: no page that lists link to
  const key = KnownPages.key(pageUrl);
  if (!key) return;
  const keys = [`known:${key}`];
  const canonical = KnownPages.key(await pageCanonical(tabId, pageUrl));
  const home = canonical && canonical.split('?')[0].endsWith('/');
  if (canonical && !home) keys.push(`known:${canonical}${KnownPages.CANONICAL}`);
  await storeKnown(keys, match);
}

async function storeKnown(keys, match) {
  const bottle = match && { id: match.id, url: match.url, text: match.text, rating: match.rating || null, reviews: match.reviews != null ? match.reviews : null };
  if (bottle) await chrome.storage.local.set(Object.fromEntries(keys.map((k) => [k, bottle])));
  else await chrome.storage.local.remove(keys);
}

/**
 * The stored matches for the links in `hrefs`, by href, each with the key it
 * was stored under (storedAs). Links to the page itself, or to its canonical
 * address, are left out.
 */
async function knownBottles(hrefs, pageUrl, canonicalUrl) {
  const own = new Set([KnownPages.key(pageUrl), KnownPages.key(canonicalUrl)].filter(Boolean));
  const tries = new Map();
  for (const href of hrefs.slice(0, 2000)) {
    const keys = KnownPages.linkKeys(href);
    if (keys.length && !own.has(keys[0])) tries.set(href, keys.map((k) => `known:${k}`));
  }
  if (!tries.size) return {};
  const stored = await chrome.storage.local.get([...new Set([...tries.values()].flat())]);
  const known = {};
  for (const [href, keys] of tries) {
    const key = keys.find((k) => stored[k]);
    if (key) known[href] = { ...stored[key], storedAs: key };
  }
  return known;
}

// The stored match for a page itself, for the badge on its photo.
async function ownBottle(pageUrl) {
  const key = KnownPages.key(pageUrl);
  return (key && (await chrome.storage.local.get(`known:${key}`))[`known:${key}`]) || null;
}

// The extension's icon for the page (the badges on photos, after the bottle's
// title), as data: so that it doesn't have to be a web-accessible resource.
let iconData = null;
async function badgeIcon() {
  if (!iconData) {
    const bytes = new Uint8Array(await (await fetch(chrome.runtime.getURL('icons/icon32.png'))).arrayBuffer());
    iconData = `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
  }
  return iconData;
}

/**
 * The number of ratings, the bottling series, the shop price and the photo,
 * which are only on the bottle's own page. They are fetched when the popup
 * shows the match rather than for every page with one, to keep the requests
 * to Whiskybase (and with them rate limiting and other checks) down.
 */
// The match with what its bottle page adds: number of ratings, price, series and photo.
async function detailedMatch(match) {
  if (await debugFlag('debugSimulateSlowDataLoads')) await new Promise((r) => setTimeout(r, SLOW_LOAD_MS));
  const details = await bottleDetails(match);
  const photo = await photoData([match.photo, details.photo].filter(Whiskybase.isBottlePhoto));
  return {
    detailed: true,
    rating: details.rating || match.rating,
    reviews: details.reviews != null ? details.reviews : null,
    price: details.price || null,
    shops: details.shops || null,
    series: details.series || null,
    detailsNote: details.note,
    photo: photo.url || null,
    photoData: photo.data || null,
    photoNote: photo.note || null,
  };
}

const detailing = new Set();
async function addDetails(tabId) {
  const key = `lookup:${tabId}`;
  const lk = (await chrome.storage.session.get(key))[key];
  if (!lk || lk.state !== 'match' || lk.match.detailed || detailing.has(key)) return;
  detailing.add(key);
  try {
    const details = await detailedMatch(lk.match);
    const now = (await chrome.storage.session.get(key))[key];
    if (!now || now.state !== 'match' || now.pageUrl !== lk.pageUrl || now.match.id !== lk.match.id) return;
    await setLookup(tabId, { ...now, match: { ...now.match, ...details } });
    // The bottle page has the latest rating, and the number of ratings.
    if (details.rating || details.reviews != null) await rememberMatch(tabId, now.pageUrl, { ...now.match, ...details });
  } finally {
    detailing.delete(key);
  }
}

// ---------------------------------------------------------------------------
// A badge on a list of bottles clicked (content.js): the popup opens on that
// bottle, kept as shown:<tabId> in chrome.storage.session for the popup to
// pick up. Its details are only fetched once the popup asks, as for a lookup.

async function showKnown(tab, href) {
  const { storedAs, ...bottle } = (await knownBottles([href], tab.url))[href] || {};
  if (!storedAs) return;
  const match = { ...bottle, url: bottle.url || Whiskybase.WHISKY_URL + bottle.id };
  await chrome.storage.session.set({ [`shown:${tab.id}`]: { href, storedAs, at: Date.now(), match } });
  await chrome.action.openPopup({ windowId: tab.windowId }).catch(() => {}); // fails with a popup already open, say
}

async function addShownDetails(tabId) {
  const key = `shown:${tabId}`;
  const shown = (await chrome.storage.session.get(key))[key];
  if (!shown || shown.match.detailed || detailing.has(key)) return;
  detailing.add(key);
  try {
    const details = await detailedMatch(shown.match);
    const now = (await chrome.storage.session.get(key))[key];
    if (!now || now.at !== shown.at) return;
    await chrome.storage.session.set({ [key]: { ...now, match: { ...now.match, ...details } } });
    if (details.rating || details.reviews != null) await storeKnown([now.storedAs], { ...now.match, ...details });
  } finally {
    detailing.delete(key);
  }
}

// ---------------------------------------------------------------------------
// After a failed search (rate limiting or another check, say): the popup asks to open the
// search in a tab, where the user passes the check if one shows up. Once that tab has loaded the
// results, they are read from it and matched for the original tab. The tabs
// are kept as searchTab:<search tab id> in chrome.storage.session, since the
// worker may be stopped while the user is busy with the check.

async function openSearch(tabId, pageUrl, whisky) {
  const query = Whiskybase.buildQuery(whisky);
  const searchUrl = Whiskybase.searchUrl(query);
  // A new tab even when there is a helper tab: the user may be using that one.
  const tab = await chrome.tabs.create({ url: searchUrl, openerTabId: tabOf(tabId) });
  // The failed lookup, to go back to if the tab doesn't bring results.
  const before = (await chrome.storage.session.get(`lookup:${tabId}`))[`lookup:${tabId}`] || null;
  await chrome.storage.session.set({ [`searchTab:${tab.id}`]: { tabId, pageUrl, whisky, query, before } });
  await setLookup(tabId, { pageUrl, query, searchUrl, state: 'waiting', searchTabId: tab.id });
}

/**
 * The search results in a Whiskybase tab. The page is fetched again from
 * inside the tab, as the page itself would, because the rendered page no
 * longer has the full results data the server sent; the rendered page is the
 * fallback. Null if the tab cannot be read.
 */
async function readSearchTab(searchTabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: searchTabId },
      func: async () => {
        const dom = document.documentElement.outerHTML;
        try {
          const res = await fetch(location.href, { credentials: 'include' });
          return { served: await res.text(), dom };
        } catch (e) {
          return { served: '', dom };
        }
      },
    });
    const served = Whiskybase.analyseSearchHtml(result.served);
    return result.served && !served.challenge ? served : Whiskybase.analyseSearchHtml(result.dom);
  } catch (e) {
    return null;
  }
}

// Back to the failed lookup when the search tab is closed or leaves the search.
async function dropSearchTab(searchTabId, pending) {
  await chrome.storage.session.remove(`searchTab:${searchTabId}`);
  const key = `lookup:${pending.tabId}`;
  const lk = (await chrome.storage.session.get(key))[key];
  if (lk && lk.state === 'waiting' && lk.searchTabId === searchTabId) {
    const before = pending.before && pending.before.pageUrl === lk.pageUrl ? pending.before : null;
    await setLookup(pending.tabId, before || { pageUrl: lk.pageUrl, query: lk.query, searchUrl: lk.searchUrl, state: 'blocked' });
  }
}

chrome.tabs.onUpdated.addListener(async (searchTabId, info, tab) => {
  // Leaving Whiskybase in the helper tab ends its job. (Chrome only shows the
  // extension URLs on sites it has access to, so another site shows as none.)
  if ((info.url || info.status === 'loading') && !(tab.url || '').startsWith(WHISKYBASE_PAGES)) {
    const { helperTab: h } = await chrome.storage.session.get('helperTab');
    if (h && h.tabId === searchTabId) await chrome.storage.session.remove('helperTab');
  }
  if (info.status !== 'complete') return;
  const key = `searchTab:${searchTabId}`;
  const pending = (await chrome.storage.session.get(key))[key];
  if (!pending) return;
  const q = (tab.url || '').startsWith(Whiskybase.SEARCH_URL) && new URL(tab.url).searchParams.get('q');
  if (q !== pending.query) return dropSearchTab(searchTabId, pending);

  const page = await readSearchTab(searchTabId);
  if (!page || page.challenge) return; // still on the check: the tab loads again once it is passed
  await chrome.storage.session.remove(key);
  await chrome.storage.session.set({ helperTab: { tabId: searchTabId } });
  const value = { state: 'ok', url: tab.url, status: 200, page };
  await chrome.storage.session.set({ [`search:${pending.query}`]: { at: Date.now(), value } });

  const lk = (await chrome.storage.session.get(`lookup:${pending.tabId}`))[`lookup:${pending.tabId}`];
  if (!lk || lk.pageUrl !== pending.pageUrl) return; // the original tab moved on meanwhile
  pageUrls.set(pending.tabId, pending.pageUrl);
  lookup(pending.tabId, pending.pageUrl, pending.whisky, { ...value, total: page.total, results: page.whiskies });
});

// ---------------------------------------------------------------------------
// Helper tab: the search tab the user got through the check in. While it stays
// open on www.whiskybase.com (on any page), requests that fail, or
// that fall in the pause after a check, are done from inside it, as the
// Whiskybase page itself would. Nothing in the tab changes. Once requests from
// the background go through again, it isn't used, and once it is closed or
// leaves Whiskybase, it is let go. No other Whiskybase tab is ever used.
// Kept as helperTab: { tabId } in chrome.storage.session.

const WHISKYBASE_PAGES = 'https://www.whiskybase.com/';

/** The helper tab, while it is still open on Whiskybase; null otherwise. */
async function helperTab() {
  const { helperTab: h } = await chrome.storage.session.get('helperTab');
  if (!h) return null;
  try {
    const tab = await chrome.tabs.get(h.tabId);
    if ((tab.url || '').startsWith(WHISKYBASE_PAGES)) return tab;
  } catch (e) {
    // Closed.
  }
  await chrome.storage.session.remove('helperTab');
  return null;
}

/** Like fetchPage, from inside the helper tab; null without one. */
async function fetchInHelperTab(url, analyse) {
  const tab = await helperTab();
  if (!tab) return null;
  let result;
  try {
    [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async (u) => {
        try {
          const res = await fetch(u, { credentials: 'include' });
          return { status: res.status, ok: res.ok, mitigated: !!res.headers.get('cf-mitigated'), html: await res.text() };
        } catch (e) {
          return { error: String(e) };
        }
      },
      args: [url],
    });
  } catch (e) {
    return null; // e.g. the tab is loading another page
  }
  if (!result || result.error) return null;
  const page = analyse(result.html);
  if (page.challenge || result.mitigated) return { state: 'blocked', url, status: result.status };
  if (!result.ok) return { state: 'error', url, status: result.status, error: `HTTP ${result.status}` };
  return { state: 'ok', url, status: result.status, page };
}

// ---------------------------------------------------------------------------
// Messages

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  // The icon on the page was clicked: the popup opens as if the toolbar icon
  // had been.
  if (msg.type === 'whisky:open-popup' && sender.tab) {
    chrome.action.openPopup({ windowId: sender.tab.windowId }).catch(() => {});
    return;
  }

  // "Try again" in the popup: the user asks to search once more, so the pause
  // after rate limiting or another check no longer applies.
  if (msg.type === 'whisky:retry' && (sender.url || '').startsWith(chrome.runtime.getURL('popup/'))) {
    chrome.storage.session.remove('blockedAt').then(() => {
      pageUrls.set(msg.tabId, msg.url);
      lookup(msg.tabId, msg.url, msg.whisky);
    });
    return;
  }

  const fromPopup = (sender.url || '').startsWith(chrome.runtime.getURL('popup/'));
  // "Find this bottle on Whiskybase": a detection not confident enough to be looked up by itself.
  if (msg.type === 'whisky:lookup' && fromPopup) {
    pageUrls.set(msg.tabId, msg.url);
    return void lookup(msg.tabId, msg.url, msg.whisky);
  }
  if (msg.type === 'whisky:open-search' && fromPopup) return void openSearch(msg.tabId, msg.url, msg.whisky);
  if (msg.type === 'whisky:details' && fromPopup) return void addDetails(msg.tabId);
  if (msg.type === 'whisky:shown-details' && fromPopup) return void addShownDetails(msg.tabId);
  if (msg.type === 'whisky:show-known' && sender.tab && typeof msg.href === 'string') return void showKnown(sender.tab, msg.href);

  // A page's links to bottles matched before, from content.js.
  if (msg.type === 'whisky:known' && sender.tab && Array.isArray(msg.hrefs)) {
    Promise.all([knownBottles(msg.hrefs, sender.url || sender.tab.url, msg.canonical), badgeIcon()]).then(
      ([known, icon]) => sendResponse({ known, icon }),
      () => sendResponse(null)
    );
    return true;
  }

  if (msg.type === 'whisky:own-known' && sender.tab && sender.frameId === 0) {
    Promise.all([ownBottle(sender.url || sender.tab.url), badgeIcon()]).then(
      ([bottle, icon]) => sendResponse({ bottle, icon }),
      () => sendResponse(null)
    );
    return true;
  }

  // Right-clicked: the page's detection again, in case the worker had lost it.
  if (msg.type === 'whisky:menu' && sender.tab && sender.frameId === 0 && msg.result) {
    return void storeDetected(sender.tab.id, msg.result);
  }

  // In Google Sheets: reading the copied or selected cells (busy: false when
  // they turn out to be the cells reported last, so no detection follows).
  if (msg.type === 'whisky:busy' && sender.tab && sender.frameId === 0) {
    const tabId = sender.tab.id;
    if (msg.busy) return void startBusy(tabId);
    chrome.storage.session.get(`lookup:${tabId}`).then((r) => {
      const lk = r[`lookup:${tabId}`];
      if (!lk || lk.state !== 'searching') stopBusy(tabId);
    });
    return;
  }

  if (msg.type !== 'whisky:detection' || !sender.tab || sender.frameId !== 0) return;
  const tabId = sender.tab.id;
  const { status, whisky, url } = msg.result;
  if (Whiskybase.isWhiskybasePage(url)) return;
  setBadge(tabId, msg.result.ask ? 'ask' : status, whisky.name);
  storeDetected(tabId, msg.result);

  const previousUrl = pageUrls.get(tabId);
  pageUrls.set(tabId, url);
  if (autoLookup(msg.result)) {
    lookup(tabId, url, whisky);
  } else {
    stopBusy(tabId);
    if (previousUrl !== url) chrome.storage.session.remove([`lookup:${tabId}`, `shown:${tabId}`]);
  }
});

// A tab whose search failed before there was a helper tab (one of several
// bottles opened in background tabs, say) searches again when the user switches
// to it, if there is a helper tab by then: through it, if the background's own
// request fails again.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const key = `lookup:${tabId}`;
  const lk = (await chrome.storage.session.get(key))[key];
  if (!lk || lk.state !== 'blocked' || !(await helperTab())) return;
  let result;
  try {
    result = await chrome.tabs.sendMessage(tabId, { type: 'whisky:get' });
  } catch (e) {
    return; // no content script (any more) to say what the bottle is
  }
  if (!result || result.url !== lk.pageUrl || result.status === 'none') return;
  pageUrls.set(tabId, lk.pageUrl);
  lookup(tabId, lk.pageUrl, result.whisky);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  stopBusy(tabId);
  marks.delete(tabId);
  pageUrls.delete(tabId);
  pageUrls.delete(`${tabId}-card`);
  chrome.storage.session.remove([`lookup:${tabId}`, `lookup:${tabId}-card`, `detected:${tabId}`, `menu:${tabId}`]);
  const pending = (await chrome.storage.session.get(`searchTab:${tabId}`))[`searchTab:${tabId}`];
  if (pending) dropSearchTab(tabId, pending);
  const { helperTab: h } = await chrome.storage.session.get('helperTab');
  if (h && h.tabId === tabId) chrome.storage.session.remove('helperTab');
});

// ---------------------------------------------------------------------------
// Automatic checking: without it, the popup loads the detector when the toolbar
// icon is clicked (activeTab). Turning it on in the popup grants the optional
// access to all sites and sets autoCheck in chrome.storage.local; the content
// script is registered while both hold.
//
// Turning it off only clears autoCheck. Withdrawing the access to all sites
// (permissions.remove) would also take the Whiskybase hosts with it, and Chrome
// gives those back only on a new click and prompt.

const ALL_SITES = ['http://*/*', 'https://*/*'];
const AUTO_SCRIPT = {
  id: 'detector',
  matches: ALL_SITES,
  excludeMatches: Whiskybase.OWN_PAGES,
  js: ['src/detector.js', 'src/smws.js', 'src/sheets.js', 'src/content.js'],
  runAt: 'document_idle',
};

async function syncAutoCheck() {
  const { autoCheck } = await chrome.storage.local.get('autoCheck');
  const on = !!autoCheck && (await chrome.permissions.contains({ origins: ALL_SITES }));
  const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [AUTO_SCRIPT.id] })).length > 0;
  try {
    if (on && !registered) await chrome.scripting.registerContentScripts([AUTO_SCRIPT]);
    // A registration from an older version keeps its old settings until updated.
    if (on && registered) await chrome.scripting.updateContentScripts([AUTO_SCRIPT]);
    if (!on && registered) await chrome.scripting.unregisterContentScripts({ ids: [AUTO_SCRIPT.id] });
  } catch (e) {
    console.warn('Automatic checking:', e); // e.g. two changes at once; the next one syncs again
  }
}

chrome.runtime.onInstalled.addListener(syncAutoCheck);
chrome.runtime.onStartup.addListener(syncAutoCheck);
chrome.permissions.onRemoved.addListener(syncAutoCheck);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.autoCheck) syncAutoCheck();
});
// Chrome may close the popup for its permission prompt before the popup can
// store the setting, so accepting the prompt turns it on here too.
chrome.permissions.onAdded.addListener(async () => {
  if (await chrome.permissions.contains({ origins: ALL_SITES })) await chrome.storage.local.set({ autoCheck: true });
  syncAutoCheck();
});

// --- Google Sheets: the dot on a new sheet -----------------------------------
// Without automatic checking, nothing of the extension runs on a sheet until
// its icon is clicked, so declarative rules (which need no access to the page)
// give the icon its dot on any Google Sheet the user hasn't chosen for yet:
// one rule for all sheets, and one of a higher priority, whose plain icon wins,
// for the sheets enabled or disabled already (sheet:<id>). An icon set for the
// tab (setBadge) goes before both; Chrome drops it as the tab navigates.

const SHEET_URL = '^https://docs\\.google\\.com/spreadsheets/(?:u/\\d+/)?d/';

async function syncSheetRules() {
  const decided = Object.keys(await chrome.storage.local.get(null))
    .filter((k) => k.startsWith('sheet:'))
    .map((k) => k.slice('sheet:'.length))
    .filter((id) => /^[\w-]+$/.test(id));
  const pageOf = (re) => new chrome.declarativeContent.PageStateMatcher({ pageUrl: { hostEquals: 'docs.google.com', urlMatches: re } });
  const rules = [{ id: 'sheet-new', priority: 100, conditions: [pageOf(SHEET_URL)], actions: [new chrome.declarativeContent.SetIcon({ imageData: drawIcon(null, 'ask') })] }];
  if (decided.length) {
    rules.push({
      id: 'sheet-decided',
      priority: 200,
      conditions: [pageOf(`${SHEET_URL}(?:${decided.join('|')})(?:[/?#]|$)`)],
      actions: [new chrome.declarativeContent.SetIcon({ imageData: drawIcon(null, null) })],
    });
  }
  // The rules' methods take callbacks rather than returning promises.
  const event = chrome.declarativeContent.onPageChanged;
  const call = (method, ...args) =>
    new Promise((resolve, reject) => event[method](...args, () => (chrome.runtime.lastError ? reject(chrome.runtime.lastError) : resolve())));
  try {
    await call('removeRules', undefined);
    await call('addRules', rules);
  } catch (e) {
    console.warn('Google Sheets rules:', e);
  }
}

chrome.runtime.onInstalled.addListener(syncSheetRules);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some((k) => k.startsWith('sheet:'))) syncSheetRules();
});

// --- Welcome page ----------------------------------------------------------
// Opened once, when the extension is installed (not on updates): a new
// extension is hidden behind Chrome's Extensions button and only looks at a page
// when clicked, so the page says what to expect and offers to pin the icon and
// to check every page. It is also the options page (right-click the icon).

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) chrome.runtime.openOptionsPage();
});

// The popup's banners for these steps can be dismissed until the browser
// restarts (popup.js), but come back when a step is undone: when the icon is
// unpinned (Chrome 130 and later say so), or automatic checking is turned off.
chrome.action.onUserSettingsChanged?.addListener(({ isOnToolbar }) => {
  if (isOnToolbar === false) chrome.storage.session.remove('dismissed:notice-pin');
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.autoCheck && changes.autoCheck.oldValue && !changes.autoCheck.newValue) {
    chrome.storage.session.remove('dismissed:notice-auto');
  }
});
chrome.permissions.onRemoved.addListener(async () => {
  if (!(await chrome.permissions.contains({ origins: ALL_SITES }))) chrome.storage.session.remove('dismissed:notice-auto');
});

// --- Menus -------------------------------------------------------------------
// Right-clicking the icon offers the project's README, next to Chrome's own entries.

const REPO_URL = 'https://github.com/sj/whiskybase-chromium-browser-extension';
const MENU_LINKS = {
  about: ['More information about this extension', REPO_URL],
  report: ['Report a problem with this extension', `${REPO_URL}/blob/main/README.md#did-your-bottle-not-get-detected-on-a-page`],
};

// Right-clicking a page offers one entry, which says what it does there: the
// page in the active tab is all the menus know about, so the entries are
// updated as that changes. There are two, never shown together: one for links
// and images, one for the rest of the page. Whatever they say, a click opens
// the popup (and gives the extension access to the tab, as clicking the icon
// does); the popup then shows the page, or, on a list of bottles, the bottle
// right-clicked (popup.js).
const PAGE_MENU = 'page';
const LINK_MENU = 'page-link';
const PAGE_MENU_TITLES = {
  identify: 'Identify whisky on this page', // not checked yet, nothing found, or a list of bottles
  match: 'Show bottle info and Whiskybase match',
  bottle: 'Show whisky bottle information',
  card: 'Identify this bottle of whisky', // a link or image on a list of bottles
};

// Chrome keeps the entries across restarts, so they are (re)made on install and update only.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const [id, [title]] of Object.entries(MENU_LINKS)) chrome.contextMenus.create({ id, title, contexts: ['action'] });
    const page = { title: PAGE_MENU_TITLES.identify, documentUrlPatterns: ALL_SITES };
    chrome.contextMenus.create({ ...page, id: PAGE_MENU, contexts: ['page', 'selection'] });
    chrome.contextMenus.create({ ...page, id: LINK_MENU, contexts: ['link', 'image'] });
    refreshPageMenu();
  });
});

// The page's last detection, from content.js (detected:<tabId>).
async function storeDetected(tabId, { url, status, listing }) {
  await chrome.storage.session.set({ [`detected:${tabId}`]: { url, status, listing: !!listing } });
  refreshPageMenu();
}

const withoutHash = (url) => (url || '').split('#')[0];

// 'identify', 'match', 'bottle' or 'list', from the page's last detection, as
// long as the tab still shows that page (its address is known while the
// extension has access to the tab).
async function pageMenuState(tab) {
  const d = (await chrome.storage.session.get(`detected:${tab.id}`))[`detected:${tab.id}`];
  if (!d || (tab.url && withoutHash(tab.url) !== withoutHash(d.url))) return 'identify';
  if (d.status === 'none') return d.listing ? 'list' : 'identify';
  const lk = (await chrome.storage.session.get(`lookup:${tab.id}`))[`lookup:${tab.id}`];
  return lk && lk.state === 'match' && lk.pageUrl === d.url ? 'match' : 'bottle';
}

async function refreshPageMenu() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) return;
  // Whiskybase itself has nothing to look up.
  const visible = !Whiskybase.isWhiskybasePage(tab.url || '');
  const state = await pageMenuState(tab);
  const update = (id, key) => chrome.contextMenus.update(id, { title: PAGE_MENU_TITLES[key], visible }, () => void chrome.runtime.lastError);
  update(PAGE_MENU, state === 'list' ? 'identify' : state);
  update(LINK_MENU, state === 'list' ? 'card' : state);
}

chrome.tabs.onActivated.addListener(refreshPageMenu);
chrome.windows.onFocusChanged.addListener(refreshPageMenu);
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url || info.status === 'complete') refreshPageMenu();
});

async function pageMenuClicked(info, tab) {
  // For the popup, opened just now: on a list of bottles, which one was right-clicked.
  await chrome.storage.session.set({ [`menu:${tab.id}`]: { at: Date.now(), linkUrl: info.linkUrl || null } });
  await chrome.action.openPopup({ windowId: tab.windowId }).catch(() => {}); // fails with a popup already open, say
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if ((info.menuItemId === PAGE_MENU || info.menuItemId === LINK_MENU) && tab) return void pageMenuClicked(info, tab);
  const entry = MENU_LINKS[info.menuItemId];
  if (entry) chrome.tabs.create({ url: entry[1] });
});
