// Test runner. No dependencies:
//  - parser unit tests run directly in Node
//  - fixture pages are run through the detector in headless Chromium/Chrome
//
// Usage: node test/run.mjs [-v]      (set CHROME_BIN to pick a browser)

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const verbose = process.argv.includes('-v');
const require = createRequire(import.meta.url);
const D = require('../src/detector.js');
const WB = require('../src/whiskybase.js');
const SMWS = require('../src/smws.js');
const KP = require('../src/known-pages.js');
const SC = require('../src/sheets.js');
const { changelogSection, releaseNotes, CHANGELOG_URL } = await import('../scripts/release-notes.mjs');

let failures = 0;
function check(label, fn) {
  try {
    fn();
    console.log(`  ok    ${label}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  ${label}\n        ${e.message.split('\n').join('\n        ')}`);
  }
}

// ---------------------------------------------------------------------------
console.log('Parsers');

const parserCases = [
  ['parseAbv', ['Bottled at 46% vol'], 46],
  ['parseAbv', ['Alcoholpercentage: 43,0 %'], 43],
  ['parseAbv', ['ABV 57.1%'], 57.1],
  ['parseAbv', ['90 Proof'], 45],
  ['parseAbv', ['bottled at 75° proof in the 1960s'], 43],
  ['parseAbv', ['Strength 75 Proof Size 26⅔ fl.Ozs'], 43],
  ['parseAbv', ['100° proof'], 57],
  ['parseAbv', ['80° proof'], 45.7],
  ['parseAbv', ['20% off this week'], null],
  ['parseAbv', ['Single Malt Scotch Whisky | 70cl | 45.8%'], 45.8],
  ['parseAbv', ['Quantity: 1 Bottle 70cl ABV: 59.7'], 59.7],
  ['parseAbv', ['Alcohol: 46 Region: Islay'], 46],
  ['parseAbv', ['Alcohol: 70cl'], null],
  ['parseAbv', ['ABV: 59.7 cl'], null],
  ['parseAbv', ['ABV: 30'], null],
  ['parseAbv', ['ABV: 66'], null],
  ['parseAbv', ['ABV: 30%'], null],
  ['parseAbv', ['Liqueur, 17% vol'], null],
  ['parseAbv', ['Bottled at 66.2% vol'], null],
  ['parseFallbackAbv', ['Strength 41 %'], 41],
  ['parseAbv', ['52,3% 0,7 l'], 52.3],
  ['parseAbv', ['Save 25% on 70cl bottles'], null],
  ['parseAbv', ['Caol Ila 25 52,1% 0,7l', true], 52.1],
  ['parseFallbackAbv', ['Cask strength 57.3%'], 57.3],
  ['parseFallbackAbv', ['Strength 46 %'], 46],
  ['parseFallbackAbv', ['40%'], null],
  ['parseFallbackAbv', ['40.5%'], null],
  ['parseFallbackAbv', ['39%'], null],
  ['parseFallbackAbv', ['Black Friday: 50% off everything'], null],
  ['parseFallbackAbv', ['Sale -50% | 46%'], 46],
  ['parseFallbackAbv', ['Up to 45% korting'], null],
  ['parseFallbackAbv', ['48% of reviewers recommend this'], null],
  ['parseFallbackAbv', ['48% of reviewers, bottled at 55.1%'], 55.1],
  ['parseVolume', ['70cl'], 700],
  ['parseVolume', ['0,7 l'], 700],
  ['parseVolume', ['Size: 750ml'], 750],
  ['parseVolume', ['1.75 L'], 1750],
  ['parseVolume', ['Bottle size 26⅔  fl.Ozs'], 750],
  ['parseVolume', ['26 2/3 fl. oz'], 750],
  ['parseVolume', ['25.4 fl oz'], 750],
  ['parseVolume', ['46% vol'], null],
  ['parseVolume', ['matured in a 200 litre barrel'], null],
  ['parseStandardVolume', ['Cask 14148 46% 70cl Sold'], 700],
  ['parseStandardVolume', ['Also available as 1 Litre'], 1000],
  ['parseStandardVolume', ['0,5l'], 500],
  ['parseStandardVolume', ['Size 750ml, sample 5cl'], null],
  ['parseAge', ['Lagavulin 16 Year Old'], 16],
  ['parseAge', ['Glenfarclas 15 Jaar'], 15],
  ['parseAge', ['Talisker 10yo'], 10],
  ['parseAge', ['Caol Ila 25 Jahre'], 25],
  ['parseAge', ['Ardbeg Uigeadail'], null],
  ['parseAge', ['Age: 12', true], 12],
  ['parseAge', ['Aged for 17 years in American oak', true], 17],
  ['parseYears', ['Caol Ila 1998/2023'], { vintage: 1998, bottled: 2023 }],
  ['parseYears', ['Distilled 2008, bottled 2021'], { vintage: 2008, bottled: 2021 }],
  ['parseYears', ["bottled at 75° proof in the 1960's"], { vintage: null, bottled: null }],
  ['matchDistillery', ['The GlenDronach 18 Allardice'], 'GlenDronach'],
  ['matchDistillery', ['Makers Mark 46'], "Maker's Mark"],
  ['matchDistillery', ['Laphroaig Quarter Cask'], 'Laphroaig'],
  ['matchDistillery', ['Obanian Holidays'], null],
  ['matchBottler', ['Mortlach 2008 Connoisseurs Choice'], 'Gordon & MacPhail'],
  ['matchBottler', ['Cadenhead\'s Authentic Collection'], 'Cadenhead'],
  ['matchBottler', ['Carn Mor Strictly Limited'], 'Càrn Mòr'],
  ['matchBottler', ['Ardbeg 10 Year Old'], null],
  ['matchSubBrand', ['Signatory Vintage Ledaig 2008'], { brand: 'Ledaig', distillery: 'Tobermory' }],
  ['matchSubBrand', ['Redbreast 12 Cask Strength'], { brand: 'Redbreast', distillery: 'Midleton' }],
  ['matchSubBrand', ['Bruichladdich Classic Laddie'], null],
  ['matchDistillery', ['Port Charlotte 10'], null],
  ['matchBottler', ['Inchgower 1980 First Cask 24 Year Old'], 'First Cask'],
  ...[
    // brand fallback: bottler unless it is the shop itself
    [{ brand: 'Whisky Picnic Club', url: 'https://shop.test/x', title: 'Ardbeg 2010 | Shop' }, 'Whisky Picnic Club'],
    [{ brand: 'Whisky Warehouse', url: 'https://www.whiskywarehouse.test/x', title: 'Ardbeg 2010' }, 'Distillery bottling'],
    [{ brand: 'Drinks Corner', url: 'https://dc.test/x', title: 'Ardbeg 2010 | Drinks Corner' }, 'Distillery bottling'],
    [{ brand: 'Single Malt Scotch Whisky', url: 'https://dc.test/x', title: 'Ardbeg 2010' }, 'Distillery bottling'],
    // "Company" field: an unknown company is the bottler, a distillery owner means an official bottling
    [{ pairs: [['Company', 'Acme Cask Selections Ltd']] }, 'Acme Cask Selections Ltd'],
    [{ pairs: [['Company', 'Diageo']] }, 'Distillery bottling'],
    [{ pairs: [['Subtitle', 'Kingsbury Wine & Spirits Co']] }, 'Kingsbury Wine & Spirits Co'],
  ].map(([o, want]) => [
    'detectBottler',
    [{ nameText: 'Ardbeg 2010', rawName: 'Ardbeg 2010', distillery: 'Ardbeg', pairs: [], specText: '', description: '', siteName: '', ...o }],
    want,
    (r) => r.bottler,
  ]),
  ['cleanTitle', ['Ardbeg 10 | The Dram Shop', 'The Dram Shop'], 'Ardbeg 10'],
  ['cleanTitle', ['Springbank 15 Year Old – Review'], 'Springbank 15 Year Old'],
];
for (const [fn, args, expected, pick = (r) => r] of parserCases) {
  check(`${fn}(${args.map((a) => JSON.stringify(a)).join(', ')}) → ${JSON.stringify(expected)}`, () =>
    assert.deepEqual(pick(D[fn](...args)), expected)
  );
}

// ---------------------------------------------------------------------------
console.log('\nSMWS codes');

const smwsCases = [
  ['CASK NO. 3.369', ['3.369 Bowmore']],
  ['Tempest in the tropics (3.369)', ['3.369 Bowmore']],
  ['29.300, 127.12 and G4.21.', ['29.300 Laphroaig', '127.12 Bruichladdich (Port Charlotte)', 'G4.21 Cameronbridge']],
  ['RW1.5 and CW2.1', ['RW1.5 FEW Spirits', 'CW2.1 Balcones']],
  // Prices, strengths, sizes, ages, versions and codes newer than the table.
  ['£3.50, €12.40, 75.00, 3.05', []],
  ['58.6% ABV, 61.2 %', []],
  ['1.5 l, 0.7 litre, 70.5cl', []],
  ['aged 12.5 years', []],
  ['version 1.95.88534, 10.2.3', []],
  ['164.3', ['164.3 Penderyn']],
  ['170.2, G99.1', []],
];
for (const [text, want] of smwsCases) {
  check(`SmwsCodes.findCodes(${JSON.stringify(text)}) → ${JSON.stringify(want)}`, () =>
    assert.deepEqual(SMWS.findCodes(text).map((c) => `${c.code} ${c.distillery}`), want)
  );
}
check('SmwsCodes.isSmwsSite: smws.com and its subdomains only', () => {
  assert.ok(SMWS.isSmwsSite('smws.com') && SMWS.isSmwsSite('www.smws.com'));
  assert.ok(!SMWS.isSmwsSite('smws.com.example.org') && !SMWS.isSmwsSite('notsmws.com') && !SMWS.isSmwsSite('www.masterofmalt.com'));
});
check('the popup and automatic checking load the same content scripts', () => {
  const files = (f) => readFileSync(join(here, '..', f), 'utf8').match(/\[('src\/detector\.js'[^\]]*)\]/)[1];
  assert.equal(files('popup/popup.js'), files('src/background.js'));
  assert.match(files('src/background.js'), /'src\/smws\.js', 'src\/sheets\.js', 'src\/content\.js'/);
});

// ---------------------------------------------------------------------------
console.log('\nGoogle Sheets');

check('SheetCells.isSheet / sheetInfo: the spreadsheet and the sheet in it', () => {
  assert.ok(SC.isSheet('https://docs.google.com/spreadsheets/d/abc_D-1/edit#gid=5'));
  assert.ok(SC.isSheet('https://docs.google.com/spreadsheets/u/1/d/abc/edit'));
  assert.ok(!SC.isSheet('https://docs.google.com/document/d/abc/edit') && !SC.isSheet('https://example.com/spreadsheets/d/abc'));
  assert.deepEqual(SC.sheetInfo('https://docs.google.com/spreadsheets/d/abc/edit?gid=3#gid=5'), { id: 'abc', gid: '5' });
  assert.deepEqual(SC.sheetInfo('https://docs.google.com/spreadsheets/d/abc/edit?gid=3'), { id: 'abc', gid: '3' });
  assert.deepEqual(SC.sheetInfo('https://docs.google.com/spreadsheets/d/abc/edit'), { id: 'abc', gid: '0' });
});
check('SheetCells.parseRange: cells, whole rows and columns, as the name box shows them', () => {
  assert.deepEqual(SC.parseRange('B3'), { c0: 2, c1: 2, r0: 3, r1: 3 });
  assert.deepEqual(SC.parseRange('F5:B3'), { c0: 2, c1: 6, r0: 3, r1: 5 });
  assert.deepEqual(SC.parseRange('AA10:AB10'), { c0: 27, c1: 28, r0: 10, r1: 10 });
  assert.deepEqual(SC.parseRange('3:3'), { c0: null, c1: null, r0: 3, r1: 3 });
  assert.deepEqual(SC.parseRange('B:B'), { c0: 2, c1: 2, r0: null, r1: null });
  assert.equal(SC.parseRange('MyBottles'), null);
});
check('SheetCells.labelRange: column headings for a row, row labels for a column', () => {
  assert.deepEqual(SC.labelRange('B3:F3'), { along: 'row', range: 'B1:F1' });
  assert.deepEqual(SC.labelRange('C7'), { along: 'row', range: 'C1:C1' });
  assert.deepEqual(SC.labelRange('3:3'), { along: 'row', range: '1:1' });
  assert.deepEqual(SC.labelRange('C2:C9'), { along: 'column', range: 'A2:A9' });
  assert.equal(SC.labelRange('B1:F1'), null, 'the headings themselves');
  assert.equal(SC.labelRange('A2:A9'), null, 'the labels themselves');
  assert.equal(SC.labelRange('B3:F4'), null, 'rows and columns');
});
check('SheetCells.headingRows / headingRange / headingRow / wholeRows', () => {
  assert.equal(SC.headingRows('B6:D6', 10), 'B1:D5', 'rows above the cells only');
  assert.equal(SC.headingRows('B12:D12', 4), 'B1:D4');
  assert.equal(SC.headingRows('7:7', 10), '1:6', 'a whole row');
  assert.equal(SC.headingRows('B3:D4', 10), null, 'rows and columns');
  assert.equal(SC.headingRange('B9:D9', 4), 'B4:D4');
  const rows = [{ n: 1, cells: ['My collection', '', ''] }, { n: 2, cells: ['', 'Name', ''] }, { n: 3, cells: ['Distillery', 'Name', ''] }];
  assert.equal(SC.headingRow(rows, ['Ardbeg', '10', '46']).n, 3, 'the first with headings for most cells');
  assert.equal(SC.headingRow(rows, ['', '10', '']).n, 2, 'only the cells that hold something count');
  assert.equal(SC.headingRow([{ n: 1, cells: ['12', '46', ''] }], ['Ardbeg', '10', '46']), null, 'numbers are no headings');
  assert.equal(SC.wholeRows('B3:D3'), '3:3');
  assert.equal(SC.wholeRows('B3:D5'), '3:5');
  assert.equal(SC.wholeRows('B3:B9'), null, 'cells in a column: one bottle per column');
});
check('Detector: Jura by its short name, Isle of Jura by its full one', () => {
  assert.equal(D.matchDistillery('Jura 10 Year Old Origin'), 'Jura');
  assert.equal(D.matchDistillery('Isle of Jura 1999'), 'Isle of Jura');
});
check('SheetCells.parseCsv / parseTsv', () => {
  assert.deepEqual(SC.parseCsv('"a","b, c"\n"say ""hi""","line\nbreak"\n'), [['a', 'b, c'], ['say "hi"', 'line\nbreak']]);
  assert.deepEqual(SC.parseCsv('"x",""'), [['x', '']]);
  assert.deepEqual(SC.parseTsv('a\tb\r\nc\td\n'), [['a', 'b'], ['c', 'd']]);
});
check('SheetCells.sheetAllowed: off until enabled for the sheet', () => {
  assert.deepEqual(SC.sheetAllowed({}, 'a'), { allowed: false, decided: false }, 'off by default');
  assert.deepEqual(SC.sheetAllowed({ 'sheet:a': true }, 'a'), { allowed: true, decided: true });
  assert.deepEqual(SC.sheetAllowed({ 'sheet:a': false }, 'a'), { allowed: false, decided: true }, 'disabled again');
  assert.deepEqual(SC.sheetAllowed({ 'sheet:b': true }, 'a'), { allowed: false, decided: false });
});
check('SheetCells.toCsv: the headings, or the labels, with the cells read', () => {
  assert.equal(SC.toCsv({ rows: [['Ardbeg', '10 "Ten"', '', '']], labels: ['Distillery', 'Name', '', ''] }), '"Distillery","Name"\n"Ardbeg","10 ""Ten"""');
  assert.equal(SC.toCsv({ rows: [['Bowmore'], ['18']], labels: ['Distillery', 'Age'], along: 'column' }), '"Distillery","Bowmore"\n"Age","18"');
  assert.equal(SC.toCsv({ rows: [['Lagavulin', '16']] }), '"Lagavulin","16"');
});
check('SheetCells.whiskybaseIds: links and WB IDs, once each', () => {
  assert.deepEqual(SC.whiskybaseIds('https://www.whiskybase.com/whiskies/whisky/233907/inchgower and WB233907'), ['233907']);
  assert.deepEqual(SC.whiskybaseIds('WB 1290, wb12'), ['1290', '12']);
  assert.deepEqual(SC.whiskybaseIds('SWB123 and https://example.com/WB99'), []);
  assert.deepEqual(SC.whiskybaseIds('WB 87.5 and WB 88,2'), [], 'ratings');
  assert.deepEqual(SC.whiskybaseIds('WB12 https://www.whiskybase.com/whiskies/whisky/1290/x'), ['1290'], 'a link before an ID');
  assert.deepEqual(SC.whiskybaseIds('https://www.google.com/url?q=https%3A%2F%2Fwww.whiskybase.com%2Fwhiskies%2Fwhisky%2F42'), ['42'], 'encoded');
});
check('SheetCells.analyse: a row with headings as a page for the detector', () => {
  const a = SC.analyse({
    rows: [['Ardbeg', 'Uigeadail', '54.2', '70', '€ 75', '2023-04-01']],
    labels: ['Distillery', 'Name', 'ABV', 'Size', 'Price', 'Bought on'],
  });
  assert.equal(a.multiple, false);
  assert.equal(a.wbId, null);
  assert.match(a.html, /<h1>Ardbeg Uigeadail<\/h1>/);
  assert.match(a.html, /<th>ABV<\/th><td>54.2%<\/td>/);
  assert.match(a.html, /<th>Size<\/th><td>70 cl<\/td>/);
  assert.doesNotMatch(a.html, /75|2023/, 'what the collection paid, and when, is left out');
});
check('SheetCells.analyse: without headings, every cell in turn; a column with row labels', () => {
  assert.match(SC.analyse({ rows: [['Lagavulin', '16', '43%']] }).html, /<h1>Lagavulin 16 43%<\/h1>/);
  const col = SC.analyse({ rows: [['Bowmore'], ['18'], ['43']], labels: ['Distillery', 'Age', 'ABV'], along: 'column' });
  assert.match(col.html, /<th>Age<\/th><td>18 years<\/td>/);
  assert.match(col.html, /<th>ABV<\/th><td>43%<\/td>/);
});
check('SheetCells.analyse: several bottles, unless one Whiskybase ID names the bottle', () => {
  assert.equal(SC.analyse({ rows: [['Ardbeg 10', 'x'], ['Lagavulin 16', 'y']] }).multiple, true);
  const linked = SC.analyse({ rows: [['Talisker 10', 'https://www.whiskybase.com/whiskies/whisky/1290/talisker']] });
  assert.equal(linked.multiple, false);
  assert.equal(linked.wbId, '1290');
  assert.doesNotMatch(linked.html, /whiskybase\.com/, 'links say nothing to the detector');
  assert.equal(SC.analyse({ rows: [['Ardbeg']], extra: '=HYPERLINK("https://www.whiskybase.com/whiskies/whisky/42", "x")' }).wbId, '42');
  const two = ['https://www.whiskybase.com/whiskies/whisky/1/a', 'https://www.whiskybase.com/whiskies/whisky/2/b'];
  assert.equal(SC.analyse({ rows: [['Ardbeg', ...two]] }).wbId, '1', 'one row: its first link');
  assert.equal(SC.analyse({ rows: [['Ardbeg', two[0]], ['Lagavulin', two[1]]] }).multiple, true, 'several rows, several links');
  const wide = [...Array(60).fill(''), two[1]];
  assert.equal(SC.analyse({ rows: [wide] }).wbId, '2', 'a link beyond the columns read');
});

// ---------------------------------------------------------------------------
console.log('\nFixture pages');

// status: expected detection; whisky: fields that must match (RegExp or exact value);
// minConfidence: the least confidence (an automatic lookup needs 0.9)
const fixtureCases = [
  {
    file: 'shop-jsonld-ardbeg.html',
    query: 'Ardbeg 10 46%',
    status: 'whisky',
    whisky: { name: 'Ardbeg 10 Year Old', brand: '', distillery: 'Ardbeg', bottling: 'distillery', bottlerSource: 'brand', age: 10, abv: 46, volumeMl: 700, gtin: '5010494195286' },
  },
  {
    file: 'shop-microdata-nl.html',
    status: 'whisky',
    whisky: { name: 'Glenfarclas 15 Jaar', brand: '', bottling: 'distillery', age: 15, abv: 46, volumeMl: 700 },
  },
  {
    file: 'bourbon-og.html',
    status: 'whisky',
    whisky: { name: /^Buffalo Trace Kentucky Straight Bourbon Whiskey$/, distillery: 'Buffalo Trace', bottling: 'distillery', bottlerSource: 'assumed', abv: 45, volumeMl: 750 },
  },
  { file: 'review-blog.html', status: ['whisky', 'possible'], whisky: { name: 'Springbank 15 Year Old', bottling: 'distillery', bottlerSource: 'assumed', age: 15, abv: 46 } },
  {
    file: 'independent-bottling.html',
    status: 'whisky',
    whisky: { distillery: 'Caol Ila', bottler: 'Signatory Vintage', bottling: 'independent', age: 25, abv: 52.1, volumeMl: 700, vintage: 1998, bottled: 2023 },
  },
  {
    file: 'bottler-gm-mortlach.html',
    status: 'whisky',
    whisky: { distillery: 'Mortlach', brand: '', bottler: 'Gordon & MacPhail', bottling: 'independent', vintage: 2008, abv: 46 },
  },
  {
    file: 'bottler-unknown-name.html',
    status: 'whisky',
    whisky: { distillery: 'Ardbeg', bottler: 'Whisky Picnic Club', bottling: 'independent', bottlerSource: 'spec', age: 13 },
  },
  {
    file: 'bottler-official-text.html',
    status: 'whisky',
    whisky: { distillery: 'Lagavulin', brand: '', bottler: 'Distillery bottling', bottling: 'distillery', bottlerSource: 'text' },
  },
  { file: 'bottler-unknown.html', status: 'whisky', whisky: { distillery: null, bottler: null, bottling: 'unknown', age: 30 } },
  {
    file: 'whiskyauctioneer.com-inchgower-lot-5291301.html',
    query: 'Inchgower 1980 24 First Cask 14148 46%',
    status: 'whisky',
    whisky: { distillery: 'Inchgower', brand: '', bottler: 'First Cask (UK)', bottling: 'independent', age: 24, vintage: 1980, volumeMl: 700 },
  },
  {
    file: 'whiskyauctioneer.com-glendronach-independent-lot-5264156.html',
    query: 'GlenDronach 1991 34 Kingsbury 2266 44.8%',
    status: 'whisky',
    whisky: { distillery: 'GlenDronach', bottler: 'Kingsbury Wine & Spirits Co', bottling: 'independent', age: 34, vintage: 1991 },
  },
  {
    file: 'smws-3-369.html',
    query: 'SMWS 3.369 2004 54%',
    status: 'whisky',
    whisky: {
      name: 'Tempest in the tropics',
      distillery: 'Bowmore', // from its code
      bottler: 'Scotch Malt Whisky Society',
      bottling: 'independent',
      bottlerSource: 'site',
      caskNumber: '3.369',
      age: 22,
      abv: 54,
      vintage: 2004,
    },
  },
  {
    // "Wine" in the name: no other drink, as the code gives the distillery (12: BenRiach).
    file: 'smws-12-82-benriach-sponge-cake-on-the-wine-lake.html',
    query: 'SMWS 12.82 1991 54.8%',
    status: 'whisky',
    minConfidence: 0.9,
    whisky: { name: 'Sponge cake on the wine lake', distillery: 'BenRiach', bottler: 'Scotch Malt Whisky Society', caskNumber: '12.82', age: 32, abv: 54.8, vintage: 1991 },
  },
  {
    // "ABV:" with the figure and no percent sign.
    file: 'thefinewinecompany-inchgower-2011.html',
    status: 'whisky',
    whisky: { distillery: 'Inchgower', bottler: 'Signatory Vintage', abv: 59.7, age: 14, vintage: 2011, caskNumber: '106', volumeMl: 700 },
  },
  {
    file: 'sub-brand-port-charlotte.html',
    query: 'Port Charlotte 10 50%',
    status: 'whisky',
    whisky: { brand: 'Port Charlotte', distillery: 'Bruichladdich', bottling: 'distillery', bottlerSource: 'brand', age: 10 },
  },
  {
    file: 'brand-no-distillery.html',
    status: 'whisky',
    whisky: { brand: 'Smokehead', distillery: null, bottling: 'unknown' },
  },
  {
    file: 'master-of-malt-inchgower-12-tbwc.html',
    query: 'Inchgower 12 Boutique-y 45.8%',
    status: 'whisky',
    whisky: { distillery: 'Inchgower', bottling: 'independent', age: 12, abv: 45.8, volumeMl: 700 },
  },
  {
    file: 'masterofmalt.com-inchgower-murray-mcdavid-product-page.html',
    query: 'Inchgower Murray McDavid 44.5%',
    status: 'whisky',
    whisky: { distillery: 'Inchgower', bottler: 'Murray McDavid', bottling: 'independent', abv: 44.5 },
  },
  {
    file: 'masterofmalt.com-inchgower-signatory-cask-106-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Inchgower', bottler: 'Signatory', bottling: 'independent', age: 14, vintage: 2011 },
  },
  {
    file: 'masterofmalt.com-inchgower-coopers-choice-cask-803818-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Inchgower', age: 11, caskNumber: '803818' },
  },
  {
    file: 'royalmilewhiskies-chichibu-cask-8238-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Chichibu', caskNumber: '8238', vintage: 2017, abv: 59.5, volumeMl: 700 },
  },
  {
    file: 'royalmilewhiskies-karuizawa-cask-3330-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Karuizawa', caskNumber: '3330' },
  },
  {
    file: 'htfw.com-inchgower-cask-2289-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Inchgower', caskNumber: '2289' },
  },
  {
    file: 'htfw.com-inchgower-james-eadie-cask-348039-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Inchgower', bottler: 'James Eadie', bottling: 'independent', caskNumber: '348039', vintage: 2009, age: 12, abv: 58.7 },
    query: 'Inchgower 2009 12 James Eadie 348039 58.7%',
  },
  {
    file: 'hedonism-glendronach-old-kingsbury-1991.html',
    status: 'whisky',
    whisky: { distillery: 'GlenDronach', bottler: 'Kingsbury', vintage: 1991, age: 34, abv: 44.8 },
  },
  {
    file: 'hedonism-glendronach-14yo-boynsmill-house-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'GlenDronach', bottling: 'distillery', age: 14, abv: 46.8, volumeMl: 700 },
  },
  {
    file: 'littlebrowndogspirits.com-balblair-2014-calvados-cask-finish-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Balblair', bottler: /^Little Brown Dog/, bottling: 'independent', vintage: 2014, bottled: 2026, age: 12, abv: 56.1, volumeMl: 700 },
  },
  {
    file: 'thewhiskyexchange.com-macallan-a-night-on-earth-in-scotland-erica-dorn-2022-release-product-page-WB221057.html',
    status: 'whisky',
    whisky: { distillery: 'Macallan', bottling: 'distillery', bottled: 2022, vintage: null, caskNumber: null, abv: 43, volumeMl: 700 },
  },
  {
    file: 'whiskyauction.com-4838071-product-page-WB36642.html',
    status: 'whisky',
    // The heading is "Submit your bid for item #4838071"; the name comes from the page title.
    whisky: { name: 'Port Ellen', distillery: 'Port Ellen', bottler: 'Gordon & MacPhail', bottling: 'independent', age: 17, vintage: 1970, bottled: 1987, abv: 62.4, volumeMl: 750 },
  },
  // Shops
  {
    // Its JSON-LD gives the name HTML-encoded ("&#8242;Willem Dafoe&#8242;").
    file: 'majestic.co.uk-laphroaig-14yo-willem-dafoe.html',
    status: 'whisky',
    whisky: { name: 'Laphroaig \u2032Willem Dafoe\u2032 Limited Edition 14 Year Old', distillery: 'Laphroaig', bottling: 'distillery', age: 14, abv: 53.7, volumeMl: 700 },
  },
  {
    file: 'abbeywhisky.com-kilchoman-11-year-old-2007-cask-265-2007-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Kilchoman', bottling: 'distillery', age: 11, vintage: 2007, bottled: 2019, abv: 55.9, volumeMl: 700, caskNumber: '265' },
  },
  {
    // "Alc. Content:" and "Bottle Size:" are inline labels (<p><em>…:</em> 43%</p>); the age is in the description.
    file: 'dekanta.com-nikka-taketsuru-17-year-old-pure-malt-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Nikka', bottling: 'distillery', age: 17, abv: 43, volumeMl: 700 },
  },
  {
    file: 'flaviar.com-kilkerran-12-year-old-product-page.html',
    status: 'whisky',
    whisky: { brand: 'Kilkerran', distillery: 'Glengyle', bottling: 'distillery', age: 12, abv: 46, volumeMl: 700 },
  },
  {
    file: 'lfw.co.uk-hakushu-12-year-old-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Hakushu', bottling: 'distillery', age: 12, abv: 43, volumeMl: 700, gtin: '4901777228894' },
  },
  {
    file: 'passievoorwhisky.nl-craigellachie-17-years-2009-2026-201-cask-strength-collection-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Craigellachie', bottler: 'Signatory Vintage', bottling: 'independent', age: 17, vintage: 2009, bottled: 2026, abv: 55.6, volumeMl: 700, caskNumber: '201' },
  },
  {
    // "#78" is the 100 Proof Edition's number, not a cask; 100° UK proof is 57.1%.
    file: 'thewhiskybarrel.com-benrinnes-13-year-old-2012-signatory-100-proof-edition-78-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Benrinnes', bottler: 'Signatory Vintage', bottling: 'independent', age: 13, vintage: 2012, abv: 57.1, volumeMl: 700, caskNumber: null },
  },
  {
    file: 'thewhiskyworld.com-daftmill-15-year-old-fife-strength-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Daftmill', bottling: 'distillery', age: 15, abv: 56.3, volumeMl: 700 },
  },
  {
    file: 'weinquelle.com-ardbeg-25-years-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Ardbeg', bottling: 'distillery', age: 25, abv: 46, volumeMl: 700 },
  },
  {
    file: 'whisky.fr-benromach-25-ans-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Benromach', bottling: 'distillery', age: 25, abv: 46, volumeMl: 700, gtin: '5020613103740' },
  },
  {
    file: 'whisky.nl-aberlour-triple-cask-70cl-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Aberlour', bottling: 'distillery', age: null, abv: 40, volumeMl: 700 },
  },
  // Auctions
  {
    // A 1960s British bottle: "75° proof" is 43%, and "26⅔ fl. oz" is 75cl; "the 1960's" is no bottling year.
    file: 'just-whisky.co.uk-bowmore-18-years-old-sherriffs-1960s-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Bowmore', bottling: 'distillery', age: 18, abv: 43, volumeMl: 750, bottled: null },
  },
  {
    file: 'prestigewhiskyauction.com-macallan-30-year-old-colour-collection-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Macallan', bottling: 'distillery', age: 30, abv: 43, volumeMl: 700 },
  },
  {
    file: 'speysidewhiskyauctions.co.uk-macallan-18-years-old-1980-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Macallan', bottling: 'distillery', age: 18, vintage: 1980, bottled: 1998, abv: 43, volumeMl: 700 },
  },
  {
    // "Bottler:" is an inline label (<li><strong>Bottler:</strong> Whisky-Doris</li>).
    file: 'thegrandwhiskyauction.com-littlemill-24-year-old-1989-whisky-doris-product-page.html',
    status: 'whisky',
    whisky: { distillery: 'Littlemill', bottler: 'Whisky-Doris', bottling: 'independent', age: 24, vintage: 1989, abv: 51.7, volumeMl: 700 },
  },
  {
    // The heading's third line ("70cl / 46.6%") is left out of the name.
    file: 'whisky.auction-macallan-1968-fine-rare-33-year-old-product-page.html',
    status: 'whisky',
    whisky: { name: 'Macallan 1968 Fine & Rare 33 Year Old Bottled 2002 - Cask No.5913', distillery: 'Macallan', bottling: 'distillery', age: 33, vintage: 1968, bottled: 2002, abv: 46.6, volumeMl: 700, caskNumber: '5913' },
  },
  { file: 'category-listing.html', status: 'none', listing: true },
  // Lists of bottles without structured data for them: told apart by their grid of photos.
  { file: 'masterofmalt.com-bottle-list.html', status: 'none', listing: true },
  { file: 'whiskyauctioneer-october2026-bottle-list.html', status: 'none', listing: true },
  // SMWS's list as first served has placeholder cards only; its bottles come by
  // script. Once they have, it is a grid like the others.
  { file: 'smws-list-of-bottles.html', status: 'none' },
  { file: 'smws-list-of-bottles-rendered.html', status: 'none', listing: true },
  { file: 'smws-list-of-bottles-specific-category-as-rendered.html', status: 'none', listing: true },
  // Whisky Auction's list: its cards come by script, so the saved page has none.
  { file: 'whiskyauction.com-auction-browser.html', status: 'none' },
  { file: 'gin-product.html', status: 'none', listing: false },
  { file: 'sherry-product.html', status: 'none' },
  { file: 'news-article.html', status: 'none', listing: false },
  { file: 'bourbon-vanilla-lotion.html', status: 'none' },
];

function findBrowser() {
  const candidates = [process.env.CHROME_BIN, 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
  for (const bin of candidates.filter(Boolean)) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {}
  }
  throw new Error('No Chromium/Chrome found; set CHROME_BIN');
}

// Build one harness page that parses every fixture with DOMParser, runs the
// detector on it, and writes the results (base64 JSON) into the page. The
// harness lives inside the project (not /tmp) so a snap-packaged Chromium can read it.
function runFixtures(files) {
  const outDir = join(here, '.out');
  mkdirSync(outDir, { recursive: true });
  const fixtures = Object.fromEntries(files.map((f) => [f, readFileSync(join(here, 'fixtures', f), 'utf8')]));
  const script = (name) =>
    `<script>${readFileSync(join(here, '..', 'src', name), 'utf8').replace(/<\/script/gi, '<\\/script')}</script>`;
  const harness = `<!doctype html><meta charset="utf-8"><body><pre id="out"></pre>
${script('detector.js')}
${script('smws.js')}
<script>
  const fixtures = ${JSON.stringify(fixtures).replace(/</g, '\\u003c')};
  const results = {};
  for (const [file, html] of Object.entries(fixtures)) {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      results[file] = WhiskyDetector.detect(doc, { url: 'https://example.test/' + file });
    } catch (e) {
      results[file] = { error: String(e && e.stack || e) };
    }
  }
  document.getElementById('out').textContent =
    'RESULTS:' + btoa(unescape(encodeURIComponent(JSON.stringify(results)))) + ':END';
</script>`;
  const harnessPath = join(outDir, 'harness.html');
  writeFileSync(harnessPath, harness);
  // GitHub's Ubuntu runners don't allow Chrome's sandbox; it only loads our own local test page.
  const ciFlags = process.env.CI ? ['--no-sandbox'] : [];
  const dom = execFileSync(findBrowser(), ['--headless', '--disable-gpu', ...ciFlags, '--dump-dom', pathToFileURL(harnessPath).href], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 60000,
    // The dumped DOM contains every embedded fixture, so it can be several MB.
    maxBuffer: 256 * 1024 * 1024,
  });
  const m = dom.match(/RESULTS:([A-Za-z0-9+/=]+):END/);
  if (!m) throw new Error('Harness produced no results:\n' + dom.slice(0, 2000));
  return JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
}

// Whiskybase pages: expected challenge flag and whisky IDs in order.
const whiskybaseCases = [
  { file: 'whiskybase/challenge.html', challenge: true, ids: [] },
  { file: 'whiskybase/results-synthetic.html', challenge: false, ids: ['1', '12345', '67890'] },
  {
    file: 'whiskybase/masterofmalt.com-inchgower-murray-mcdavid-whiskybase-search-results.html',
    challenge: false,
    ids: ['301898', '277515', '261506', '257372', '209402', '118718', '233907', '162976'],
  },
];

// Bottle page + Whiskybase search results → expected Whiskybase ID (null: no confident match).
const matchCases = [
  {
    page: 'masterofmalt.com-inchgower-murray-mcdavid-product-page.html',
    search: 'whiskybase/masterofmalt.com-inchgower-murray-mcdavid-whiskybase-search-results.html',
    id: '233907',
  },
  {
    // Whiskybase names it "Port Ellen 1970 GM"; its search data has the rest.
    page: 'whiskyauction.com-4838071-product-page-WB36642.html',
    search: 'whiskybase/whiskyauction.com-4838071-whiskybase-search-results.html',
    id: '36642',
  },
];

const results = runFixtures(fixtureCases.map((c) => c.file));
// Whiskybase parts need no DOM, so they run here in Node.
for (const r of Object.values(results)) if (!r.error) r.query = WB.buildQuery(r.whisky);
const searchPage = (file) => WB.analyseSearchHtml(readFileSync(join(here, 'fixtures', file), 'utf8'));
for (const c of fixtureCases) {
  const r = results[c.file];
  check(`${c.file} → ${[].concat(c.status).join('/')}`, () => {
    if (r.error) throw new Error(r.error);
    const detail = `got ${r.status} (score ${r.score})\n` + r.reasons.map((x) => `${x.points > 0 ? '+' : ''}${x.points}  ${x.text}`).join('\n');
    assert.ok([].concat(c.status).includes(r.status), detail);
    if (c.listing !== undefined) assert.equal(r.listing, c.listing, `listing\n${detail}`);
    if (c.minConfidence !== undefined) assert.ok(r.confidence >= c.minConfidence, `confidence ${r.confidence}\n${detail}`);
    for (const [k, want] of Object.entries(c.whisky || {})) {
      const got = r.whisky[k];
      if (want instanceof RegExp) assert.match(String(got), want, `whisky.${k}`);
      else assert.deepEqual(got, want, `whisky.${k}`);
    }
    if (c.query !== undefined) assert.equal(r.query, c.query, 'Whiskybase query');
  });
  if (verbose && r && !r.error) {
    console.log(`        ${r.status} score=${r.score} query=${JSON.stringify(r.query)} ${JSON.stringify(r.whisky)}`);
    for (const x of r.reasons) console.log(`          ${x.points > 0 ? '+' : ''}${x.points}  ${x.text}`);
  }
}

console.log('\nWhiskybase pages');
for (const c of whiskybaseCases) {
  const r = searchPage(c.file);
  check(`${c.file} → ${c.challenge ? 'challenge' : `${c.ids.length} whiskies`}`, () => {
    assert.equal(r.challenge, c.challenge, 'challenge');
    assert.deepEqual(r.whiskies.map((w) => w.id), c.ids, 'whisky ids');
  });
}

check('buildQuery uses the vintage year', () => {
  assert.equal(WB.buildQuery({ distillery: 'Caol Ila', vintage: 1998, bottled: 2023, age: 25, abv: 52.1 }), 'Caol Ila 1998 25 52.1%');
  assert.equal(WB.buildQuery({ distillery: 'Ardbeg', abv: 46 }), 'Ardbeg 46%');
});

check('isWhiskybasePage: Whiskybase and its subdomains only', () => {
  for (const url of ['https://www.whiskybase.com/whiskies/whisky/233907', 'https://whiskybase.com/', 'https://shop.whiskybase.com/en/', 'http://www.whiskybase.com?x=1'])
    assert.equal(WB.isWhiskybasePage(url), true, url);
  for (const url of ['https://www.masterofmalt.com/?ref=whiskybase.com', 'https://notwhiskybase.com/', 'https://whiskybase.com.example.org/', '', undefined])
    assert.equal(WB.isWhiskybasePage(url), false, String(url));
});

check('KnownPages.key: one key per page, whatever the link adds', () => {
  const k = 'shop.example/whisky/inchgower-2016';
  for (const url of [
    'https://shop.example/whisky/inchgower-2016',
    'http://www.shop.example/whisky/inchgower-2016/',
    'https://SHOP.example/whisky/inchgower-2016#reviews',
    'https://shop.example/whisky/inchgower-2016?utm_source=list&gclid=x&srsltid=y',
  ])
    assert.equal(KP.key(url), k, url);
  // Parameters that pick the page stay, in any order; the path keeps its case.
  assert.equal(KP.key('https://shop.example/product.php?b=2&id=7'), 'shop.example/product.php?b=2&id=7');
  assert.equal(KP.key('https://shop.example/product.php?id=7&b=2&utm_medium=x'), 'shop.example/product.php?b=2&id=7');
  assert.notEqual(KP.key('https://shop.example/product?id=7'), KP.key('https://shop.example/product?id=8'));
  assert.notEqual(KP.key('https://shop.example/Whisky/A'), KP.key('https://shop.example/whisky/a'));
  assert.equal(KP.key('https://shop.example:8443/'), 'shop.example:8443/');
  for (const url of ['javascript:void(0)', 'mailto:a@b.example', 'not a url', '', undefined]) assert.equal(KP.key(url), null, String(url));
  assert.deepEqual(KP.linkKeys('https://www.auction.example/bottles/caol-ila-1968?v=5330587&utm_source=x'), [
    'auction.example/bottles/caol-ila-1968?v=5330587',
    'auction.example/bottles/caol-ila-1968?v=5330587#canonical',
    'auction.example/bottles/caol-ila-1968#canonical',
  ]);
  assert.deepEqual(KP.linkKeys('https://shop.example/a/'), ['shop.example/a', 'shop.example/a#canonical']);
  assert.deepEqual(KP.linkKeys('mailto:a@b.example'), []);
});

const SEARCH_MM = 'whiskybase/masterofmalt.com-inchgower-murray-mcdavid-whiskybase-search-results.html';
check('search results: photo, rating, unrated and placeholder photos', () => {
  const byId = Object.fromEntries(searchPage(SEARCH_MM).whiskies.map((w) => [w.id, w]));
  assert.equal(byId['233907'].rating, 81.43);
  assert.match(byId['233907'].photo, /^https:\/\/static\.whiskybase\.com\/.*450971-normal\.png$/);
  assert.equal(byId['301898'].rating, null, 'rating 0.00 means unrated');
  assert.equal(byId['257372'].photo, null, 'default placeholder photo is dropped');
});

check('bottle page: the bottle\'s name, for a Whiskybase ID found in a sheet', () => {
  const page = (f) => WB.analyseBottleHtml(readFileSync(join(here, 'fixtures', 'whiskybase', f), 'utf8'));
  assert.equal(page('masterofmalt.com-inchgower-murray-mcdavid-whiskybase-bottle-page.html').name, 'Inchgower Madeira Finish MM');
  assert.equal(page('hedonism-glendronach-14yo-boynsmill-house-whiskybase-bottle-page-WB292924.html').name, 'Glendronach 14-year-old');
  assert.equal(page('challenge.html').name, null);
});
check('bottle page: rating and number of reviews', () => {
  const html = readFileSync(join(here, 'fixtures', 'whiskybase/masterofmalt.com-inchgower-murray-mcdavid-whiskybase-bottle-page.html'), 'utf8');
  const d = WB.analyseBottleHtml(html);
  assert.equal(d.challenge, false);
  assert.equal(d.rating, 81.43);
  assert.equal(d.reviews, 78);
  assert.equal(d.photo, 'https://static.whiskybase.com/storage/whiskies/2/3/3907/450971-normal.png', 'photo from JSON-LD, not the og:image card');
});

check('bottle page: average shop price and number of shops', () => {
  const mm = WB.analyseBottleHtml(readFileSync(join(here, 'fixtures', 'whiskybase/masterofmalt.com-inchgower-murray-mcdavid-whiskybase-bottle-page.html'), 'utf8'));
  assert.equal(mm.price, '€ 34.90');
  assert.equal(mm.shops, 14);
  const htfw = WB.analyseBottleHtml(readFileSync(join(here, 'fixtures', 'whiskybase/htfw.com-inchgower-cask-2289-whiskybase-bottle-page-WB304211.html'), 'utf8'));
  assert.equal(htfw.price, '€ 107.76');
  assert.equal(htfw.shops, 3);
  const je = WB.analyseBottleHtml(readFileSync(join(here, 'fixtures', 'whiskybase/htfw.com-inchgower-james-eadie-cask-348039-whiskybase-bottle-page-WB210223.html'), 'utf8'));
  assert.equal(je.price, '€ 83.85');
  assert.equal(je.shops, 9);
  assert.equal(je.rating, 84.83);
  assert.equal(je.reviews, 11);
  const unlisted = WB.analyseBottleHtml('<p>Last Average Shop Price</p><div><p>&euro; 50.00</p></div>');
  assert.equal(unlisted.price, null, 'no price without current shop listings');
  assert.equal(je.signedIn, true, 'saved while signed in');
  assert.equal(je.priceBlock, true);
  assert.equal(unlisted.signedIn, false);
});

check('bottle page: bottling series', () => {
  const page = (f) => WB.analyseBottleHtml(readFileSync(join(here, 'fixtures', 'whiskybase', f), 'utf8'));
  assert.equal(page('hedonism-glendronach-14yo-boynsmill-house-whiskybase-bottle-page-WB292924.html').series, 'Boynsmill House Edition');
  assert.equal(page('masterofmalt.com-inchgower-murray-mcdavid-whiskybase-bottle-page.html').series, 'Cask Craft');
  assert.equal(page('htfw.com-inchgower-cask-2289-whiskybase-bottle-page-WB304211.html').series, 'Private Cask Collection');
  assert.equal(page('htfw.com-inchgower-james-eadie-cask-348039-whiskybase-bottle-page-WB210223.html').series, 'Sherry Cask Finish');
  const none = WB.analyseBottleHtml('<dl><dt>Bottler</dt><dd>Distillery Bottling</dd><dt>Stated Age</dt><dd>14 years</dd></dl>');
  assert.equal(none.series, null, 'most bottles have no series');
});

check('release notes: install text, then the version\'s CHANGELOG section', () => {
  const changelog = '# Changelog\n\n## 0.2.10\n\n- ten\n\n## [0.2.1] - 2026-11-20\n\n- one\n- two\n\n## v0.2.0\n\n- zero\n';
  assert.equal(changelogSection(changelog, '0.2.1'), '- one\n- two', 'not 0.2.10, and up to the next section');
  assert.equal(changelogSection(changelog, 'v0.2.0'), '- zero', 'with or without v, last section');
  assert.equal(changelogSection(changelog, '0.3.0'), '');
  assert.equal(
    releaseNotes('0.2.1', 'Get {version}.zip', changelog),
    `Get 0.2.1.zip\n\n## What's changed since last version\n\n- one\n- two\n\nAll changes: [CHANGELOG.md](${CHANGELOG_URL})\n`
  );
  assert.equal(releaseNotes('0.3.0', 'Get {version}.zip', changelog), 'Get 0.3.0.zip\n', 'only the install text without a section');
  assert.equal(releaseNotes('0.3.0', 'Get {version}.zip', ''), 'Get 0.3.0.zip\n', 'or without a CHANGELOG.md');
});

check('the package has every file the manifest names', () => {
  const manifest = JSON.parse(readFileSync(join(here, '..', 'manifest.json'), 'utf8'));
  const copied = readFileSync(join(here, '..', 'scripts', 'package.sh'), 'utf8').match(/^cp -r (.*) "dist/m)[1].split(' ');
  const named = [manifest.action.default_popup, manifest.options_ui.page, manifest.background.service_worker];
  for (const f of named) assert.ok(copied.includes(f.split('/')[0]), `${f} is not packaged`);
});
check('Whiskybase.HOSTS matches host_permissions in the manifest', () => {
  const manifest = JSON.parse(readFileSync(join(here, '..', 'manifest.json'), 'utf8'));
  assert.deepEqual(WB.HOSTS, manifest.host_permissions);
});

check('isBottlePhoto rejects the placeholder and the social card', () => {
  assert.ok(WB.isBottlePhoto('https://static.whiskybase.com/storage/whiskies/2/3/3907/450971-normal.png'));
  assert.ok(!WB.isBottlePhoto('https://static.whiskybase.com/storage/whiskies/default/normal.png?v7'));
  assert.ok(!WB.isBottlePhoto('https://www.whiskybase.com/whiskies/whisky/233907/card/233907.png'));
  assert.ok(!WB.isBottlePhoto(null));
  assert.ok(WB.isBottlePhoto('https://static.whiskybase.com/storage/photos/abc.webp'), 'other Whiskybase image paths');
  assert.ok(!WB.isBottlePhoto('https://evil.example/whiskybase.com/x.png'), 'only Whiskybase hosts');
});

check('photoVariants tries the other photo sizes, normal first', () => {
  assert.deepEqual(WB.photoVariants('https://static.whiskybase.com/storage/whiskies/3/0/4211/554159-big.jpg'), [
    'https://static.whiskybase.com/storage/whiskies/3/0/4211/554159-normal.png',
    'https://static.whiskybase.com/storage/whiskies/3/0/4211/554159-big.jpg',
    'https://static.whiskybase.com/storage/whiskies/3/0/4211/554159-small.png',
  ]);
});

check('bottle page without a default photo: first photo of this bottle in the carousel', () => {
  const html = readFileSync(join(here, 'fixtures', 'whiskybase/htfw.com-inchgower-cask-2289-whiskybase-bottle-page-WB304211.html'), 'utf8');
  const d = WB.analyseBottleHtml(html);
  assert.equal(d.photo, 'https://static.whiskybase.com/storage/whiskies/3/0/4211/554159-big.jpg');
  assert.ok(WB.isPhotoOf(d.photo, '304211'));
  assert.ok(!WB.isPhotoOf(d.photo, '233907'));
});

console.log('\nWhiskybase matching');
for (const c of matchCases) {
  const page = results[c.page];
  const m = page && !page.error ? WB.matchResults(page.whisky, searchPage(c.search).whiskies) : null;
  const r = m && { match: m.match && m.match.id, ranked: m.ranked.slice(0, 5) };
  check(`${c.page} → ${c.id ? '#' + c.id : 'no match'}`, () => {
    assert.ok(r, 'no match result (page detection failed)');
    const detail = r.ranked
      .map((x) => `#${x.id} ${x.score}  ${x.text}\n` + x.reasons.map((y) => `      ${y.points > 0 ? '+' : ''}${y.points}  ${y.text}`).join('\n'))
      .join('\n');
    assert.equal(r.match, c.id, detail);
  });
  if (verbose && r) {
    for (const x of r.ranked) {
      console.log(`        #${x.id} score ${x.score}  ${x.text}`);
      for (const y of x.reasons) console.log(`          ${y.points > 0 ? '+' : ''}${y.points}  ${y.text}`);
    }
  }
}

// ---------------------------------------------------------------------------
console.log('\nFixture hygiene');

// API keys and tokens in a saved page, by their format; test/scrub-fixture.py
// replaces these (and keys it recognises by their name).
const KEY_FORMATS = {
  'Google API key': /AIza[0-9A-Za-z_-]{35}/,
  'Google client secret': /GOCSPX-[0-9A-Za-z_-]{20,}/,
  'Stripe key': /\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{10,}/,
  'AWS key ID': /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  'GitHub token': /\b(?:gh[pousr]_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{20,})/,
  'Slack token': /\bxox[abposr]-[0-9A-Za-z-]{10,}/,
  'private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  JWT: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  'Sentry key': /https?:\/\/[0-9a-f]{32}@[a-z0-9.-]*\bsentry\.io/,
};
check('fixtures hold no API keys or tokens (scrub them with test/scrub-fixture.py)', () => {
  const found = [];
  for (const file of readdirSync(join(here, 'fixtures'), { recursive: true }).filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(join(here, 'fixtures', file), 'utf8');
    for (const [what, re] of Object.entries(KEY_FORMATS)) if (re.test(html)) found.push(`${file}: ${what}`);
  }
  assert.deepEqual(found, []);
});

console.log(failures ? `\n${failures} failing` : '\nAll tests passed');
process.exit(failures ? 1 : 0);
