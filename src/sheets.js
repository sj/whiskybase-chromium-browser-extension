/*
 * Google Sheets: the cells selected (or copied) in a spreadsheet, as a bottle.
 *
 * Sheets draws its grid on a canvas, so the cells aren't in the page. The
 * content script (content.js) reads which cells are selected from the name box
 * and fetches their values from the spreadsheet's own gviz endpoint, as the
 * page's own address; a copy (Ctrl+C) brings the cells with it. This file turns
 * those cells into a small page for the detector: the bottle's name as its
 * heading, and the sheet's column headings (or row labels) paired with the
 * values. A Whiskybase link or ID in the cells settles which bottle it is.
 *
 * No dependencies and no DOM, so the same file runs in the content script, the
 * background worker and Node tests.
 */
(function (root) {
  'use strict';

  const SHEET_RE = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)/;
  const MAX_ROWS = 50;
  const MAX_COLS = 52;

  function isSheet(url) {
    return SHEET_RE.test(url || '');
  }

  /** The spreadsheet's id and the sheet's gid (from the hash, else the query; the first sheet without). */
  function sheetInfo(url) {
    const m = (url || '').match(SHEET_RE);
    if (!m) return null;
    const u = new URL(url);
    const gid = new URLSearchParams(u.hash.slice(1)).get('gid') || u.searchParams.get('gid') || '0';
    return { id: m[1], gid };
  }

  const clean = (s) => (s == null ? '' : String(s)).replace(/\s+/g, ' ').trim();

  function colNumber(letters) {
    let n = 0;
    for (const ch of letters.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
    return n;
  }

  function colLetters(n) {
    let s = '';
    for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  }

  /**
   * A range as the name box shows it: "B3", "B3:F3", "3:3" (whole rows) or
   * "B:B" (whole columns). Columns and rows count from 1; null for a whole
   * row's columns or a whole column's rows. Null for anything else (a named
   * range, say).
   */
  function parseRange(text) {
    const t = clean(text).toUpperCase();
    let m = t.match(/^([A-Z]{1,3})(\d+)(?::([A-Z]{1,3})(\d+))?$/);
    if (m) {
      const [c0, r0] = [colNumber(m[1]), +m[2]];
      const [c1, r1] = m[3] ? [colNumber(m[3]), +m[4]] : [c0, r0];
      return { c0: Math.min(c0, c1), c1: Math.max(c0, c1), r0: Math.min(r0, r1), r1: Math.max(r0, r1) };
    }
    m = t.match(/^(\d+):(\d+)$/);
    if (m) return { c0: null, c1: null, r0: Math.min(+m[1], +m[2]), r1: Math.max(+m[1], +m[2]) };
    m = t.match(/^([A-Z]{1,3}):([A-Z]{1,3})$/);
    if (m) {
      const [c0, c1] = [colNumber(m[1]), colNumber(m[2])];
      return { c0: Math.min(c0, c1), c1: Math.max(c0, c1), r0: null, r1: null };
    }
    return null;
  }

  /**
   * Where the labels for a selection are: the column headings in row 1 for
   * cells in one row, the row labels in column A for cells in one column.
   * Null when there are none to read (the selection is in row 1 or column A
   * itself, or spans rows and columns).
   */
  function labelRange(text) {
    const r = parseRange(text);
    if (!r) return null;
    if (r.r0 != null && r.r0 === r.r1 && r.r0 > 1) {
      return { along: 'row', range: r.c0 == null ? '1:1' : `${colLetters(r.c0)}1:${colLetters(r.c1)}1` };
    }
    if (r.c0 != null && r.c0 === r.c1 && r.c0 > 1 && r.r0 !== r.r1) {
      return { along: 'column', range: r.r0 == null ? 'A:A' : `A${r.r0}:A${r.r1}` };
    }
    return null;
  }

  /**
   * The column headings aren't always in row 1 (a title above them, say): the
   * rows `1:n` that may hold them, over the selected cells' columns, for cells
   * in one row below them.
   */
  function headingRows(text, n) {
    const r = parseRange(text);
    if (!r || r.r0 == null || r.r0 !== r.r1 || r.r0 <= 1) return null;
    const last = Math.min(n, r.r0 - 1);
    return r.c0 == null ? `1:${last}` : `${colLetters(r.c0)}1:${colLetters(r.c1)}${last}`;
  }

  /** The address of row `n`'s headings over the selected cells' columns. */
  function headingRange(text, n) {
    const r = parseRange(text);
    return r && (r.c0 == null ? `${n}:${n}` : `${colLetters(r.c0)}${n}:${colLetters(r.c1)}${n}`);
  }

  /**
   * The first of `rows` ({ n, cells }, top down) with a heading for at least
   * half the selected cells that hold something (`cells`, in the same
   * columns); null for none.
   */
  function headingRow(rows, cells) {
    let want = cells.map((c, i) => (clean(c) ? i : -1)).filter((i) => i >= 0);
    if (!want.length) want = cells.map((c, i) => i);
    return rows.find((row) => 2 * want.filter((i) => isLabel(row.cells[i])).length >= want.length) || null;
  }

  /** The whole rows of the selected cells, for a Whiskybase link anywhere in them; null for a column. */
  function wholeRows(text) {
    const r = parseRange(text);
    if (!r || r.r0 == null || (r.c0 != null && r.c0 === r.c1 && r.r0 !== r.r1)) return null;
    return `${r.r0}:${r.r1}`;
  }

  /** The gviz endpoint's CSV for a range of the sheet, relative to docs.google.com. */
  function csvUrl(info, range) {
    const q = new URLSearchParams({ tqx: 'out:csv', gid: info.gid, headers: '0', range });
    return `/spreadsheets/d/${info.id}/gviz/tq?${q}`;
  }

  /**
   * Whether the user lets the extension read this spreadsheet's cells: their
   * choice for it in the popup (sheet:<id> in chrome.storage.local), off until
   * they enable it. `decided` says whether they chose for this one.
   */
  const consentKey = (id) => `sheet:${id}`;
  function sheetAllowed(stored, id) {
    const own = (stored || {})[consentKey(id)];
    return { allowed: !!own, decided: own != null };
  }

  /** The address of the cells as a web page, with their links (which the CSV leaves out). */
  function htmlUrl(info, range) {
    const q = new URLSearchParams({ gid: info.gid, range });
    return `/spreadsheets/d/${info.id}/htmlview/sheet?${q}`;
  }

  /**
   * The cells read, as CSV text: the column headings first (or the row labels
   * as the first column), as the popup offers it to copy. Empty columns at the
   * end, as a whole row has, are left out.
   */
  function toCsv({ rows, labels = [], along = 'row' }) {
    let table = (rows || []).map((r) => [...r]);
    if (labels.length && along === 'column') table = table.map((r, i) => [labels[i] || '', ...r]);
    else if (labels.length) table.unshift([...labels]);
    const width = Math.max(0, ...table.map((r) => r.findLastIndex((c) => clean(c)) + 1));
    const quote = (c) => `"${String(c == null ? '' : c).replace(/"/g, '""')}"`;
    return table.map((r) => Array.from({ length: width }, (_, i) => quote(r[i])).join(',')).join('\n');
  }

  /** Rows of cells from CSV (RFC 4180: quoted fields may hold commas, quotes and newlines). */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quoted) {
        if (ch === '"' && s[i + 1] === '"') field += s[++i];
        else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') row.push(field), (field = '');
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s[i + 1] === '\n') i++;
        row.push(field), rows.push(row), (row = []), (field = '');
      } else field += ch;
    }
    if (field || row.length) row.push(field), rows.push(row);
    return rows;
  }

  /** Rows of cells from copied text: tab-separated, a row per line. */
  function parseTsv(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => line.split('\t'));
  }

  const WB_URL_RE = /whiskybase\.com\/(?:whiskies\/)?whisky\/(\d+)/gi;
  const WB_ID_RE = /(?:^|[^\w/])WB\s?(\d{1,7})\b(?![.,]\d)/gi; // not "WB 87.5", a rating

  /**
   * The Whiskybase IDs in a text, without duplicates: those of links to
   * bottles on Whiskybase if there are any (a link is the surest), else those
   * written as "WB233907".
   */
  function whiskybaseIds(text) {
    const s = String(text || '').replace(/%2F/gi, '/'); // links passed on encoded, as by google.com/url?q=
    const ids = (re) => [...new Set([...s.matchAll(re)].map((m) => m[1].replace(/^0+/, '')).filter(Boolean))];
    const linked = ids(WB_URL_RE);
    return linked.length ? linked : ids(WB_ID_RE);
  }

  // Labels for the fields the detector reads from a spec table, and what a bare
  // number in such a column means.
  const NAME_LABEL_RE = /\b(?:name|bottle|bottling|whisk(?:e)?y|title|product|description|expression|release|edition|label)\b/i;
  const MAKER_LABEL_RE = /^(?:distillery|brand|producer|maker|distillerie|destillerie|brennerei|merk|marke)$/i;
  const ABV_LABEL_RE = /\b(?:abv|alc(?:ohol)?\.?|strength|vol|alcohol\s*%|%)\b|%/i;
  const VOLUME_LABEL_RE = /^(?:volume|size|content|contents|bottle\s*size|inhoud|inhalt|cl|ml)$/i;
  const AGE_LABEL_RE = /^(?:age|stated\s+age|years?|yo|alter|leeftijd)$/i;
  // Columns about the collection rather than the bottle: left out, so that a
  // purchase date isn't read as a vintage, or a price as a strength.
  const OWN_LABEL_RE =
    /\b(?:price|paid|cost|value|worth|bought|purchased?|acquired|date|where|shop|store|location|shelf|notes?|comments?|score|rating|my\s|opened|status|qty|quantity|count|amount|link|url|whiskybase|wb)\b/i;

  // A bare number gets the unit its column stands for.
  function withUnit(label, value) {
    const v = clean(value);
    const n = /^\d+(?:[.,]\d+)?$/.test(v) ? parseFloat(v.replace(',', '.')) : null;
    if (n == null) return v;
    if (ABV_LABEL_RE.test(label)) return `${n <= 1 ? Math.round(n * 1000) / 10 : n}%`;
    if (VOLUME_LABEL_RE.test(label)) return n <= 200 ? `${n} cl` : `${n} ml`;
    if (AGE_LABEL_RE.test(label)) return `${n} years`;
    return v;
  }

  // A label is short text, not a number or a date.
  const isLabel = (s) => {
    const t = clean(s);
    return t.length >= 1 && t.length <= 40 && !/^[\d\s.,:/%-]+$/.test(t);
  };

  const escapeHtml = (s) =>
    clean(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  /**
   * The cells as one bottle, or why not. `rows` are rows of cell texts;
   * `labels` the column headings (or row labels) for them, `along` which of
   * the two; `extra` more text the cells (and the rest of their rows) hold:
   * links, a formula. Only Whiskybase links and IDs are taken from `extra`.
   *
   * Returns { cells, wbId, multiple, html }: the non-empty cells (label and
   * text), the Whiskybase ID they name (see above), whether they
   * describe several bottles, and the page for the detector (null for several
   * bottles).
   */
  function analyse({ rows, labels = [], along = 'row', extra = '' }) {
    // Every cell for a Whiskybase link, however wide the row.
    const ids = whiskybaseIds([...(rows || []).flat(), extra].join('\n'));
    rows = (rows || []).slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map(clean));
    const filled = rows.filter((r) => r.some(Boolean));

    // One bottle: the cells of one row, or of one column. A Whiskybase link in
    // them settles which bottle, whatever the other cells say (the first link,
    // if there are more); cells of several bottles only when they hold one.
    const oneColumn = rows.length > 1 && rows.every((r) => r.length <= 1);
    const multiple = filled.length > 1 && !oneColumn;
    const wbId = (multiple ? ids.length === 1 && ids[0] : ids[0]) || null;
    const values = oneColumn ? rows.map((r) => r[0] || '') : filled[0] || [];
    const useLabels = labels.length && along === (oneColumn ? 'column' : 'row');
    const cells = values
      .map((text, i) => ({ label: useLabels && isLabel(labels[i]) ? clean(labels[i]) : '', text }))
      .filter((c) => c.text);
    if (multiple && !wbId) return { cells: [], wbId: null, multiple: true, html: null };
    if (multiple) return { cells: [], wbId, multiple: false, html: '<html><body></body></html>' };

    // The bottle's own cells, without the collection's (price, date bought,
    // notes) and without links, which say nothing to the detector.
    const own = cells.filter((c) => !(c.label && OWN_LABEL_RE.test(c.label)) && !/^https?:\/\//i.test(c.text));
    const labelled = own.filter((c) => c.label);
    const maker = labelled.find((c) => MAKER_LABEL_RE.test(c.label));
    const names = labelled.filter((c) => NAME_LABEL_RE.test(c.label) && c !== maker);
    // The name: the maker and the name columns, or else every cell in turn.
    let name = [maker, ...names].filter(Boolean).map((c) => c.text);
    if (!names.length) name = own.map((c) => withUnit(c.label, c.text));
    name = [...new Set(name)].join(' ');

    const pairs = labelled.map((c) => `<tr><th>${escapeHtml(c.label)}</th><td>${escapeHtml(withUnit(c.label, c.text))}</td></tr>`);
    const product = { '@context': 'https://schema.org', '@type': 'Product', name: clean(name) };
    if (maker && /brand|merk|marke/i.test(maker.label)) product.brand = maker.text;
    const html =
      '<html><head><title>' + escapeHtml(name) + '</title>' +
      '<script type="application/ld+json">' + JSON.stringify(product).replace(/</g, '\\u003c') + '</script></head>' +
      '<body><h1>' + escapeHtml(name) + '</h1>' +
      (pairs.length ? '<table>' + pairs.join('') + '</table>' : '') +
      own.filter((c) => !c.label).map((c) => '<p>' + escapeHtml(c.text) + '</p>').join('') +
      '</body></html>';
    return { cells, wbId, multiple: false, html };
  }

  const api = { isSheet, sheetInfo, consentKey, sheetAllowed, parseRange, labelRange, headingRows, headingRange, headingRow, wholeRows, csvUrl, htmlUrl, parseCsv, parseTsv, toCsv, whiskybaseIds, analyse, colLetters };
  root.SheetCells = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
