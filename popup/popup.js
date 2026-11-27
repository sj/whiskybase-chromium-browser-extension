'use strict';

const $ = (id) => document.getElementById(id);

const README_URL = 'https://github.com/sj/whiskybase-chromium-browser-extension';

const STATUS_TEXT = {
  whisky: 'Whisky bottle detected',
  possible: 'Possibly a whisky bottle',
  none: 'No whisky bottle detected on this page',
};

const FIELDS = [
  ['Name', (w) => w.name],
  ['Brand', (w) => w.brand],
  ['Distillery', (w) => w.distillery],
  ['Bottler', bottlerCell],
  ['Age', (w) => w.age && `${w.age} years`],
  ['ABV', (w) => w.abv && `${w.abv}%`],
  ['Volume', (w) => w.volumeMl && (w.volumeMl % 10 ? `${w.volumeMl} ml` : `${w.volumeMl / 10} cl`)],
  ['Vintage', (w) => w.vintage],
  ['Bottled', (w) => w.bottled],
  ['Cask no.', (w) => w.caskNumber],
  ['EAN/GTIN', (w) => w.gtin],
];

// Only an independent bottler gets a row; distillery bottlings and unknown bottlers don't.
function bottlerCell(w) {
  return w.bottling === 'independent' ? w.bottler || '' : '';
}

// One line: "**Whisky bottle detected**. Confidence: 85%".
function showStatus(cls, title, detail) {
  const el = $('status');
  el.hidden = false;
  el.className = `status status-${cls}`;
  el.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = title;
  el.append(strong, '.');
  if (detail) el.append(' ', detail);
}

function render(result) {
  const { status, whisky, reasons } = result;
  const sheet = result.source === 'sheets';
  const statusText = sheet && status === 'none' ? 'No whisky bottle in the selected cells' : STATUS_TEXT[status];
  showStatus(status, statusText, `Confidence: ${Math.round(result.confidence * 100)}%`);
  // In Google Sheets, one cell is always selected: nothing in it is taken for no selection yet.
  const cell = sheet && SheetCells.parseRange(result.range || '');
  const unselected = sheet && status === 'none' && !result.multiple &&
    (result.error === 'noselection' || (!result.error && cell && cell.c0 != null && cell.c0 === cell.c1 && cell.r0 === cell.r1));
  $('parsed-title').textContent = unselected
    ? 'Select cells to start analysis of whisky information'
    : sheet
      ? status === 'none' && !result.multiple && !result.error ? 'No whisky information in the selected cells' : 'Whisky information from sheet'
      : status === 'none' ? 'No whisky information detected' : 'Whisky information detected';
  // A detected bottle speaks for itself; otherwise the box asks for feedback (and, when
  // nothing was found, the heading already says so).
  $('status').hidden = status === 'whisky';
  const here = link(`${README_URL}#did-your-bottle-not-get-detected-on-a-page`, 'here');
  if (sheet && result.error === 'notallowed') {
    $('parsed-title').textContent = 'Whisky information from Google Sheets'; // the full width, with nothing beside it
    $('status').hidden = true; // the button above says it all
  } else if (sheet && status === 'none') {
    $('status').replaceChildren(sheetHint(result));
    $('status').classList.add('status-plain'); // what to do next, as text under the heading
  } else if (status === 'none' && result.listing) {
    // Most likely the first page tried: a shop's or auction's list of bottles.
    $('status').replaceChildren(
      'This page seems to show multiple whiskies. Right-click on a particular bottle to identify it, or open a page for a specific bottle to see more information about that whisky.'
    );
  } else if (status === 'none') {
    $('status').replaceChildren(
      'This page does not seem to contain any information pertaining to a bottle of whisky. Do you think that’s incorrect? Let us know ',
      here,
      '.'
    );
  } else if (status === 'possible') {
    $('status').append('. Did the extension get this wrong? Let us know ', here, '.');
  }

  const table = $('fields');
  table.replaceChildren();
  if (status !== 'none') {
    for (const [label, get] of FIELDS) {
      const value = get(whisky);
      if (!value) continue;
      const tr = table.insertRow();
      const th = document.createElement('th');
      th.textContent = label;
      tr.append(th);
      tr.insertCell().textContent = value;
    }
  }
  table.hidden = table.rows.length === 0;

  // In Google Sheets: which cells were read, and where their labels came from.
  const where = sheet && result.range && SheetCells.labelRange(result.range);
  if (where && result.labelsAt) where.range = result.labelsAt; // the headings may be further down than row 1
  $('sheet-cells').replaceChildren();
  if (sheet && result.range) {
    $('sheet-cells').append(
      `Cells read from the sheet: ${result.range}` +
        (where ? ` (${where.along === 'row' ? 'column headings' : 'row labels'}: ${where.range.replace(/^([A-Z]+\d+):\1$/, '$1')})` : '')
    );
    if (result.sheetData) $('sheet-cells').append('. ', csvCopy(SheetCells.toCsv(result.sheetData)));
  }
  $('sheet-cells').hidden = !$('sheet-cells').childNodes.length;

  const list = $('reasons');
  list.replaceChildren();
  for (const r of reasons) {
    const li = document.createElement('li');
    const pts = document.createElement('span');
    pts.className = 'pts';
    pts.textContent = (r.points > 0 ? '+' : '') + r.points;
    li.append(pts, r.text);
    list.append(li);
  }
  $('no-reasons').hidden = reasons.length > 0;
  $('accept').textContent = `${result.status === 'whisky' ? 'Accepted' : 'Not accepted'}: scored ${result.score} points.`;
  $('accept').hidden = !reasons.length;
  $('why').hidden = result.error === 'notallowed';

  renderWhiskybase();
}

// In Google Sheets: what to select instead (content.js reads the selected cells).
function sheetHint(result) {
  if (result.error === 'nocells') {
    return 'The selected cells could not be read from this spreadsheet. Copy them (Ctrl+C) instead, and click the extension’s icon again.';
  }
  if (result.multiple) {
    return 'The selected cells seem to describe several bottles. Select the cells of one bottle (one row of your collection, say), or a cell with its Whiskybase link or ID.';
  }
  return 'Select the cells that describe one bottle (its distillery or name, age, strength and so on), or a cell with its Whiskybase link or ID, and click the extension’s icon again.';
}

// --- Whiskybase lookup ------------------------------------------------------
// The background worker searches automatically for confident detections and
// stores the outcome as lookup:<tabId> in chrome.storage.session.

let currentTabId = null;
let currentResult = null;
let currentLookup = null;
let currentQuery = '';

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function link(href, text) {
  return el('a', { href, target: '_blank', rel: 'noopener' }, text);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

// A 14px outline icon from SVG path data, in the text colour.
function icon(...paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    for (const [k, v] of Object.entries({ d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linejoin': 'round' })) path.setAttribute(k, v);
    svg.append(path);
  }
  return svg;
}

const COPY_ICON = ['M5.5 5.5h7v8h-7z', 'M3.5 10.5v-8h7'];
const LINK_ICON = ['M7 9a2.5 2.5 0 0 0 3.5 0L13 6.5A2.5 2.5 0 0 0 9.5 3l-1 1', 'M9 7a2.5 2.5 0 0 0-3.5 0L3 9.5A2.5 2.5 0 0 0 6.5 13l1-1'];
const COPIED_ICON = ['M3.5 8.5l3 3 6-7'];

// A small icon button that copies `text`, showing a tick for a moment after.
function copyButton(text, label, glyph = COPY_ICON) {
  const button = el('button', { type: 'button', className: 'copy', title: label, ariaLabel: label }, icon(...glyph));
  let timer;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    button.replaceChildren(icon(...COPIED_ICON));
    button.title = button.ariaLabel = 'Copied';
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.replaceChildren(icon(...glyph));
      button.title = button.ariaLabel = label;
    }, 1500);
  });
  return button;
}

// "CSV data", and the button beside it, copy the cells read from the sheet.
function csvCopy(csv) {
  const button = copyButton(csv, 'Copy CSV data obtained from Google Sheet to clipboard');
  const text = el('a', { href: '#', className: 'csv-data', title: button.title }, 'CSV data');
  text.addEventListener('click', (e) => {
    e.preventDefault();
    button.click();
  });
  return el('span', { className: 'csv-copy' }, text, button);
}

function candidateList(candidates) {
  const list = el('ol', { className: 'wb-list' });
  for (const r of candidates) {
    const why = (r.reasons || []).map((x) => `${x.points > 0 ? '+' : ''}${x.points} ${x.text}`).join('\n');
    list.append(
      el('li', { title: why }, link(r.url, Whiskybase.displayId(r.id)), ` ${r.text} `, el('span', { className: 'muted' }, `(${r.score})`))
    );
  }
  return list;
}

const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);

function reasonList(reasons) {
  const list = el('ul', { className: 'reasons' });
  for (const x of reasons || []) list.append(el('li', {}, el('span', { className: 'pts' }, signed(x.points)), x.text));
  return list;
}

/**
 * "Details of Whiskybase match" (only for a confident match): what was
 * searched for, how the match scored, and the other candidates.
 */
function matchDetails(lk) {
  const [best] = lk.candidates;
  const body = el('div', {});
  if (lk.byId) {
    body.append(el('p', {}, 'The Whiskybase ID is in the selected cells, so there was nothing to search for.'));
  } else {
    body.append(
      el(
        'p',
        {},
        `Searched for “${lk.query}” (`,
        link(lk.searchUrl, `${lk.total} ${lk.total === 1 ? 'result' : 'results'}`),
        `${lk.cached ? ', cached' : ''}). Match `,
        link(best.url, Whiskybase.displayId(best.id)),
        ':'
      ),
      reasonList(best.reasons),
      el('p', {}, `Accepted: scored ${best.score} points.`)
    );
  }
  if (lk.match.detailsNote) body.append(el('p', {}, lk.match.detailsNote));
  if (lk.match.photoNote) body.append(el('p', {}, lk.match.photoNote));
  if (lk.candidates.length > 1) {
    body.append(el('p', {}, 'Other candidates (hover for points):'), candidateList(lk.candidates.slice(1)));
  }
  return el('details', { className: 'wb-details muted' }, el('summary', {}, 'Details of Whiskybase match'), body);
}

function ratingText(m) {
  if (!m.rating) return 'Not rated yet';
  const n = m.reviews != null ? ` (${m.reviews} ${m.reviews === 1 ? 'rating' : 'ratings'})` : '';
  return `${m.rating.toFixed(2)}${n}`;
}

// Only bottles that shops currently list have a price.
const priceText = (m) => (m.price && m.shops ? `${m.price} (${m.shops} ${m.shops === 1 ? 'shop' : 'shops'})` : 'N/A');

const spinner = (label) => el('span', { className: 'spinner', role: 'status', ariaLabel: label });
const noPhoto = () => $('no-photo').content.firstElementChild.cloneNode(true);

// Photo on top, then the name (and series) and a table like the parsed data: ID, rating, price.
// The photo and price come with the bottle page, after the match is shown, so
// their space is kept from the start, with a spinner until then.
function matchCard(m) {
  const card = el('div', { className: 'wb-match' });
  const photo = link(m.url, m.detailed ? noPhoto() : spinner('Loading photo'));
  photo.className = 'wb-photo-link';
  if (m.photoData) {
    const img = el('img', { src: m.photoData, alt: m.text, className: 'wb-photo' });
    img.addEventListener('error', () => img.replaceWith(noPhoto()));
    photo.replaceChildren(img);
  }
  card.append(photo);
  const rows = [
    ['Whiskybase ID', [link(m.url, Whiskybase.displayId(m.id)), copyButton(Whiskybase.displayId(m.id), 'Copy Whiskybase ID to clipboard'), copyButton(m.url, 'Copy Whiskybase URL to clipboard', LINK_ICON)], 'wb-id'],
    ['Rating', ratingText(m), 'wb-rating'],
    ['Price estimate', m.detailed ? priceText(m) : spinner('Loading price'), 'wb-price'],
  ];
  const table = el('table', { className: 'wb-fields' });
  for (const [label, value, className] of rows) table.append(el('tr', { className }, el('th', {}, label), el('td', {}, ...[value].flat())));
  // The name in bold, then the bottling series (when Whiskybase has one) in brackets.
  // Kept to one line, so the series arriving later doesn't push the rest down;
  // the tooltip has it in full.
  const name = el('p', { className: 'wb-name' }, m.text);
  if (m.series) name.append(' ', el('span', { className: 'wb-series' }, `(${m.series})`));
  name.title = name.textContent;
  card.append(name, table);
  return card;
}

function renderWhiskybase() {
  const r = currentResult;
  $('wb').hidden = !r || r.status === 'none';
  document.body.classList.toggle('wide', !$('wb').hidden);
  if ($('wb').hidden) return;

  const lk = currentLookup && currentLookup.pageUrl === r.url ? currentLookup : null;
  currentQuery = (lk && lk.query) || Whiskybase.buildQuery(r.whisky);
  $('wb-run').title = `Search Whiskybase for “${currentQuery}”`;
  // With a match, the button sits in the heading, mirroring Re-scan on the left; otherwise below.
  const inHead = !!lk && lk.state === 'match';
  if (inHead) $('wb-head').append($('wb-run'));
  else $('wb-body').append($('wb-run'));
  $('wb-run').classList.toggle('wb-manual', !inHead);

  const out = $('wb-result');
  out.replaceChildren();
  $('wb-foot').replaceChildren();
  // Not searched automatically, "Find on Whiskybase" takes its place until it has been tried;
  // after a failed search, "Search on Whiskybase" does.
  // In Google Sheets, any whisky in the cells the user picked (as background.js).
  const auto = r.source === 'sheets' ? r.status !== 'none' : r.status === 'whisky' && r.confidence >= 0.9;
  $('wb-run').hidden = lk
    ? lk.state === 'blocked' || lk.state === 'waiting' || (lk.state === 'error' && !!lk.query)
    : !auto;
  // The check message takes the column's heading, so it lines up with the one on the left.
  $('wb-title').textContent = lk && lk.state === 'blocked' ? 'Whiskybase wants a quick check first' : 'Whiskybase match';

  if (!lk && auto) {
    out.append(el('p', { className: 'muted' }, 'Searching Whiskybase…'));
  } else if (!lk) {
    out.append(
      el('p', { className: 'muted' }, 'Not looked up automatically, as the extension isn’t sure about this bottle (confidence below 90%).'),
      findButton()
    );
  } else if (lk.state === 'searching') {
    out.append(el('p', { className: 'muted' }, 'Searching Whiskybase…'));
  } else if (lk.state === 'match') {
    out.append(matchCard(lk.match));
    // Below both columns' content, level with Details of parsed data.
    $('wb-foot').append(matchDetails(lk));
    // The bottle page (reviews, series, price, photo) is fetched now that the match is shown.
    if (!lk.match.detailed) chrome.runtime.sendMessage({ type: 'whisky:details', tabId: currentTabId });
  } else if (lk.state === 'nomatch') {
    out.append(el('p', { className: 'wb-bad' }, lk.total ? 'No confident match. Best candidates:' : 'No results.'));
    if (lk.candidates.length) out.append(candidateList(lk.candidates));
    // With several candidates, the question is less whether the bottle is on Whiskybase than which one it is.
    const report = (text) => link(`${README_URL}#did-your-bottle-not-get-detected-on-a-page`, text);
    out.append(
      lk.candidates.length > 1
        ? el('p', { className: 'muted' }, 'If you think the detection or matching can be improved, ', report('let us know'), '.')
        : el('p', { className: 'muted' }, 'Is this bottle on Whiskybase after all? Let us know ', report('here'), '.')
    );
  } else if (lk.state === 'noaccess') {
    out.append(
      el('p', { className: 'wb-bad' }, 'No access to Whiskybase.'),
      el('p', {}, 'The extension needs access to www.whiskybase.com and static.whiskybase.com to look bottles up.'),
      accessButton()
    );
  } else if (lk.state === 'blocked') {
    out.append(
      el(
        'p',
        {},
        'Every now and then, a search on Whiskybase fails, for instance due to rate limiting or other checks. ' +
          'Open the search on Whiskybase and pass the check there if one shows up: the result then appears here as well.'
      ),
      openSearchButton(),
      retryButton('wb-retry wb-secondary')
    );
  } else if (lk.state === 'waiting') {
    out.append(
      el('p', { className: 'muted' }, 'Waiting for the Whiskybase tab…'),
      el('p', {}, 'Pass the check there if one shows up. The result appears here once the search results have loaded.'),
      switchTabButton(lk.searchTabId)
    );
  } else {
    out.append(el('p', { className: 'wb-bad' }, `Search failed: ${lk.error || 'unknown error'}`));
    // Whatever went wrong, the search may still work in a tab of its own.
    if (lk.query) out.append(openSearchButton(), retryButton('wb-retry wb-secondary'));
    else out.append(retryButton());
  }
}

// Asks the background to look this page's bottle up, as it does by itself for confident detections.
function findButton() {
  const button = el('button', { type: 'button', className: 'wb-retry wb-primary' }, 'Find this bottle on Whiskybase');
  button.addEventListener('click', () => {
    button.disabled = true;
    chrome.runtime.sendMessage({ type: 'whisky:lookup', tabId: currentTabId, url: currentResult.url, whisky: currentResult.whisky });
  });
  return button;
}

// Asks the background to search Whiskybase again for this page.
function retryButton(className = 'wb-retry') {
  const button = el('button', { type: 'button', className }, 'Try again');
  button.addEventListener('click', () => {
    button.disabled = true;
    chrome.runtime.sendMessage({ type: 'whisky:retry', tabId: currentTabId, url: currentResult.url, whisky: currentResult.whisky });
  });
  return button;
}

// After a failed search (rate limiting or another check, say): the background opens the
// search in a tab and reads the results from it once they load there.
function openSearchButton() {
  const button = el('button', { type: 'button', className: 'wb-retry wb-primary' }, 'Search on Whiskybase');
  button.addEventListener('click', () => {
    button.disabled = true;
    chrome.runtime.sendMessage({ type: 'whisky:open-search', tabId: currentTabId, url: currentResult.url, whisky: currentResult.whisky });
  });
  return button;
}

function switchTabButton(tabId) {
  const button = el('button', { type: 'button', className: 'wb-retry' }, 'Go to the Whiskybase tab');
  button.addEventListener('click', () => chrome.tabs.update(tabId, { active: true }));
  return button;
}

// Asks Chrome to give back the access to Whiskybase (removed in Chrome's site
// access settings, for example), then searches again.
function accessButton() {
  const button = el('button', { type: 'button', className: 'wb-retry' }, 'Allow access to Whiskybase');
  button.addEventListener('click', async () => {
    button.disabled = true;
    // Asked straight away: Chrome only shows the prompt during the click.
    if (await chrome.permissions.request({ origins: Whiskybase.HOSTS })) {
      chrome.runtime.sendMessage({ type: 'whisky:retry', tabId: currentTabId, url: currentResult.url, whisky: currentResult.whisky });
    } else {
      button.disabled = false;
    }
  });
  return button;
}

// Manual search opens Whiskybase's own results page for the query in a new tab.
$('wb-run').addEventListener('click', () => {
  if (currentQuery) chrome.tabs.create({ url: Whiskybase.searchUrl(currentQuery) });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  if (currentShown) {
    const shown = changes[`shown:${currentTabId}`];
    if (shown && shown.newValue && shown.newValue.at === currentShown.at) renderShown(shown.newValue);
    return;
  }
  const key = `lookup:${currentTabId}`;
  if (changes[key]) {
    currentLookup = changes[key].newValue || null;
    renderWhiskybase();
  }
});

// The page's detector, loaded into the tab first if it isn't there yet:
// clicking the toolbar icon gives the extension access to this tab (activeTab).
async function detection(tabId, rescan) {
  const ask = () => chrome.tabs.sendMessage(tabId, { type: 'whisky:get', rescan });
  try {
    const result = await ask();
    if (result) return result;
  } catch (e) {
    // Not loaded yet (or left over from before the extension was reloaded).
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['src/detector.js', 'src/smws.js', 'src/sheets.js', 'src/content.js'] });
  return ask();
}

// --- A bottle from a list --------------------------------------------------
// Clicking a badge on a list of bottles opens the popup on that bottle: the
// background keeps it as shown:<tabId>, for the popup opened just then.

const SHOWN_MS = 10 * 1000;
let currentShown = null;

function renderShown(shown) {
  currentShown = shown;
  $('parsed-title').textContent = 'Bottle on this list';
  $('status').hidden = false;
  $('status').className = 'status';
  $('status').replaceChildren(
    'You clicked the badge of a particular bottle in a list. This bottle was matched to Whiskybase before on ',
    link(shown.href, 'its own page'),
    '. The badge only appears for bottles in the list that have been matched before.'
  );
  $('fields').hidden = true;
  $('why').hidden = true;
  $('wb').hidden = false;
  document.body.classList.add('wide');
  $('wb-title').textContent = 'Whiskybase match';
  $('wb-run').hidden = true;
  $('wb-result').replaceChildren(matchCard(shown.match));
  $('wb-foot').replaceChildren();
  if (!shown.match.detailed) chrome.runtime.sendMessage({ type: 'whisky:shown-details', tabId: currentTabId });
}

// --- A bottle right-clicked on a list ----------------------------------------
// The page's right-click menu entry opens the popup (background.js), and keeps
// menu:<tabId> for it: on a list of bottles, the popup then shows the bottle
// right-clicked instead. The page's content script finds its card and reads its
// page; the lookup is kept apart from the tab's own, as lookup:<tabId>-card.

const MENU_MS = 10 * 1000;

async function takeMenuClick(tabId) {
  const key = `menu:${tabId}`;
  const menu = (await chrome.storage.session.get(key))[key];
  if (menu) await chrome.storage.session.remove(key);
  return menu && Date.now() - menu.at < MENU_MS ? menu : null;
}

// Null when no card was right-clicked: the popup then shows the list itself.
async function identifyCard(tabId, linkUrl) {
  $('parsed-title').textContent = 'Bottle you clicked in the list';
  $('fields').hidden = true;
  $('why').hidden = true;
  $('wb').hidden = true;
  document.body.classList.remove('wide');
  $('status').hidden = false;
  $('status').className = 'status status-loading';
  $('status').textContent = 'Identifying the bottle you clicked…';
  const card = await chrome.tabs.sendMessage(tabId, { type: 'whisky:card', linkUrl }).catch(() => null);
  if (card && card.error === 'nocard') return null;
  if (!card || !card.result) {
    $('status').className = 'status status-none';
    $('status').replaceChildren(
      'The page of the bottle you clicked could not be read',
      ...(card && card.href ? [' (', link(card.href, 'open it'), ' to have a look)'] : []),
      '.'
    );
    return card;
  }
  currentTabId = `${tabId}-card`;
  currentResult = card.result;
  const key = `lookup:${currentTabId}`;
  const lk = (await chrome.storage.session.get(key))[key];
  currentLookup = lk && lk.pageUrl === card.result.url ? lk : null;
  // Looked up as the background does for the page itself: confident detections only.
  if (!currentLookup && card.result.status === 'whisky' && card.result.confidence >= 0.9) {
    chrome.runtime.sendMessage({ type: 'whisky:lookup', tabId: currentTabId, url: card.result.url, whisky: card.result.whisky });
  }
  render(currentResult);
  $('parsed-title').textContent = 'Bottle you clicked in the list';
  return card;
}

async function scan(rescan) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTabId = tab.id;
  currentShown = null;
  const shownKey = `shown:${tab.id}`;
  const shown = !rescan && (await chrome.storage.session.get(shownKey))[shownKey];
  if (shown && Date.now() - shown.at < SHOWN_MS) return renderShown(shown);
  const key = `lookup:${tab.id}`;
  currentLookup = (await chrome.storage.session.get(key))[key] || null;
  // Whiskybase itself: nothing to scan, and nothing to look up.
  if (Whiskybase.isWhiskybasePage(tab.url)) {
    $('fields').hidden = true;
    $('why').hidden = true;
    $('rescan').hidden = true;
    $('parsed-title').textContent = 'Whiskybase';
    $('status').hidden = false;
    $('status').className = 'status';
    $('status').textContent = 'You’re looking at Whiskybase — no more information to show.';
    return;
  }
  // In Google Sheets, the selected cells are fetched from the spreadsheet first,
  // if the user has enabled the analysis for this sheet.
  if (await showSheetConsent(tab.url || '')) {
    $('parsed-title').textContent = 'Whisky information from sheet';
    $('status').hidden = false;
    $('status').className = 'status status-loading';
    $('status').textContent = 'Fetching data from Google Sheets to potentially identify whisky bottle information…';
  }
  try {
    currentResult = await detection(tab.id, rescan);
    const menu = !rescan && (await takeMenuClick(tab.id));
    if (menu && currentResult.listing && (await identifyCard(tab.id, menu.linkUrl))) return;
    render(currentResult);
  } catch (e) {
    $('fields').hidden = true;
    $('why').hidden = true;
    $('parsed-title').textContent = 'No whisky information detected';
    showStatus(
      'none',
      'Cannot inspect this page',
      /^file:/.test(tab.url || '')
        ? 'For local files, turn on Allow access to file URLs on the extension’s details page.'
        : 'Browser pages and the Chrome Web Store cannot be scanned. Visit your favorite online whisky shop or auction to see what the extension can do!'
    );
  }
}

// --- Google Sheets ------------------------------------------------------------
// The extension only reads the cells of the sheets the user enables it for
// (sheet:<id>): with the button here, which a link in the footer undoes. See
// sheets.js and content.js.

let consentSheet = null;
let sheetEnabled = null; // in Google Sheets: whether the analysis is on for the sheet

/**
 * Shows the button or the link for the sheet in the tab; whether the extension
 * may read it. Ctrl+C (⌘C) is only heard with automatic checking on: the
 * explanation and a tip mention it then, and the banner for it otherwise.
 */
async function showSheetConsent(url) {
  consentSheet = SheetCells.isSheet(url) ? SheetCells.sheetInfo(url).id : null;
  const key = consentSheet && SheetCells.consentKey(consentSheet);
  const { allowed } = consentSheet ? SheetCells.sheetAllowed(await chrome.storage.local.get(key), consentSheet) : {};
  sheetEnabled = consentSheet ? !!allowed : null;
  const auto = await autoCheckOn();
  $('sheet-consent').hidden = !consentSheet || allowed;
  $('sheet-enable').checked = false;
  $('sheet-copy').hidden = !auto;
  $('sheet-tip').hidden = !consentSheet || !allowed || !auto;
  $('sheet-disable').hidden = !consentSheet || !allowed;
  const mac = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');
  for (const el of document.querySelectorAll('.copy-key')) el.textContent = mac ? '⌘C' : 'Ctrl+C';
  showNotices();
  return !!allowed;
}

async function setSheetAllowed(allowed) {
  if (!consentSheet) return;
  await chrome.storage.local.set({ [SheetCells.consentKey(consentSheet)]: allowed });
  scan(true);
}

$('sheet-enable').addEventListener('change', () => setSheetAllowed(true));
$('sheet-disable').addEventListener('click', () => setSheetAllowed(false));

// --- Notices --------------------------------------------------------------------
// The welcome page (settings-welcome/settings-welcome.js), also the options page, has the two steps
// that make the extension visible and the setting for automatic checking. While
// a step is still to do, a banner at the top says so and opens that page. Its
// cross hides it until the browser restarts (dismissed:<id> in session storage),
// or until that step is undone (background.js). The page then flashes the step
// the banner was about (focus-step in session storage, settings-welcome.js).

const ALL_SITES = ['http://*/*', 'https://*/*'];

async function autoCheckOn() {
  const { autoCheck } = await chrome.storage.local.get('autoCheck');
  return !!autoCheck && (await chrome.permissions.contains({ origins: ALL_SITES }));
}

async function showNotices() {
  const dismissed = await chrome.storage.session.get(['dismissed:notice-auto', 'dismissed:notice-pin']);
  // On a sheet not enabled yet, the button to enable it is the one thing to do;
  // once it is, the banner adds that automatic checking brings Ctrl+C along.
  $('notice-auto').hidden = (await autoCheckOn()) || !!dismissed['dismissed:notice-auto'] || sheetEnabled === false;
  $('notice-auto-sheets').hidden = !sheetEnabled;
  $('notice-pin').hidden = (await chrome.action.getUserSettings()).isOnToolbar || !!dismissed['dismissed:notice-pin'];
}
chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === 'local' && changes.autoCheck) || (area === 'session' && Object.keys(changes).some((k) => k.startsWith('dismissed:')))) showNotices();
});
chrome.action.onUserSettingsChanged?.addListener(showNotices); // Chrome 130 and later

const BANNER_STEPS = { 'notice-auto': 'step-auto', 'notice-pin': 'step-pin' };

async function openWelcome(step) {
  if (step) await chrome.storage.session.set({ 'focus-step': step });
  await chrome.runtime.openOptionsPage();
  window.close();
}
$('welcome').addEventListener('click', () => openWelcome());
for (const banner of document.querySelectorAll('.banner')) {
  banner.querySelector('.banner-text').addEventListener('click', () => openWelcome(BANNER_STEPS[banner.id]));
  banner.querySelector('.banner-close').addEventListener('click', () => {
    banner.hidden = true;
    chrome.storage.session.set({ [`dismissed:${banner.id}`]: true });
  });
}

// --- Debugging ------------------------------------------------------------------
// Set from the service worker's console (see background.js); only then is this shown.

// One note per flag, each shown while its flag is on.
const debugNotes = [...document.querySelectorAll('.debug-note[data-flag]')];

async function showDebug() {
  const flags = await chrome.storage.local.get(debugNotes.map((p) => p.dataset.flag));
  for (const p of debugNotes) p.hidden = !flags[p.dataset.flag];
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && debugNotes.some((p) => p.dataset.flag in changes)) showDebug();
});

$('rescan').addEventListener('click', () => scan(true));
showNotices();
showDebug();
scan(false);
