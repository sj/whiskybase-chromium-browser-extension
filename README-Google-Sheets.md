# Bottle lookup for Whiskybase in Google Sheets

Many collectors keep their bottles in a spreadsheet. In Google Sheets, the
extension reads the cells you select (or copy), works out which bottle they
describe, and looks it up on Whiskybase: its rating, its photo and a price
estimate, as on any shop's page.

## Only the sheets you choose

The extension doesn't read your sheets until you say so. On a sheet it hasn't
read before, its toolbar icon shows a green dot: click the icon and check
**Analyze data from this Google Sheet to identify whisky information**. The
extension remembers that for the sheet. Unchecking the box stops it again.

To let it read all your sheets, check **Automatically analyze data from all
Google Sheets to identify whisky information** on the extension's options page
(right-click the icon → Options), or click **on** or **off** after
"Default:" next to the popup's checkbox. The checkbox in the popup still
turns it off for any one sheet.

Either way, the analysis happens locally, in your browser (see Privacy below).

## Two ways to use it

- **Select and click.** Select the cells of one bottle, such as its row in
  your collection, and click the extension's icon. The popup says it is
  fetching the cells from Google Sheets, and then shows the bottle and its
  Whiskybase match.
- **Copy.** Select the cells and press Ctrl+C (⌘C on a Mac). The extension
  picks up the copy and looks the bottle up straight away; the toolbar icon
  shows how far it got (see below), and clicking it shows the bottle. Your
  copy is not changed: you can paste it as usual.

  This needs the extension to be allowed to read the sheet (see above), and
  to be running on it already: with
  automatic checking turned on (on the extension's options page), or after
  you have clicked its icon on that sheet once.

## The toolbar icon

- While the extension reads the cells and searches Whiskybase, the glass in
  its icon fills up, over and over.
- A green dot in the top right corner of the icon means the cells describe a
  whisky bottle (an orange one: possibly a whisky bottle).
- **WB** means the bottle was found on Whiskybase; click the icon to see it.
  A green dot that stays means there was no confident match: the popup then
  lists the closest bottles on Whiskybase, and offers a search of your own.

## How the cells are read

- **Column headings in row 1.** For cells in one row, the extension reads the
  headings in row 1 of the same columns, to tell what each cell is: the
  distillery, the bottling's name, its age, its strength and so on. Those
  headings don't have to be selected. Headings like these are understood:

  | What | Headings, for example |
  | --- | --- |
  | Distillery or brand | Distillery, Brand, Producer, Maker |
  | The bottling's name | Name, Bottle, Bottling, Whisky, Product, Description, Expression, Release, Edition, Label |
  | Strength | ABV, Alcohol, Strength, Vol, % |
  | Volume | Volume, Size, Content(s), Bottle size, cl, ml |
  | Age | Age, Stated age, Years, YO |

  Other headings (Bottler, Vintage, Cask, Region and so on) are passed on as
  they are, as a shop's table of specifications would be.
- **Labels in column A.** If your sheet has one bottle per column instead,
  select cells in one column: the labels in column A say what each cell is.
- **Bare numbers get their column's unit.** 46 under "ABV" is 46% (and 0.46
  is too), 70 under "Size" is 70 cl (and 700 is 700 ml), 12 under "Age" is
  12 years.
- **Your own columns are left out.** Columns about your collection rather
  than the bottle, such as the price paid, the date bought, where you bought
  it, your notes, your rating, the number of bottles or whether one is
  opened, are ignored. That way, the year you bought a bottle isn't taken for
  its vintage.
- **Without headings,** the selected cells are read in turn, as one line of
  text: "Lagavulin", "16 years" and "43%" work, for instance. A bare number
  then has no unit, so 16 on its own isn't taken for an age.

**Details of parsed data**, in the popup, says which cells were read (B34:G34,
say) and where their headings or labels came from (B1:G1). **CSV data**, after
it, copies the headings and the cells as the extension read them, as CSV
text: handy to see what it saw, or to include when you report a problem.

## A Whiskybase link or ID in the cells

If the cells hold a link to a bottle on Whiskybase
(`https://www.whiskybase.com/whiskies/whisky/233907/…`), or its ID
(`WB233907`), the extension shows that bottle straight away, without a
search, whatever the other cells say. The link may be the cell's text, a
link on the cell (Insert → Link), or a `HYPERLINK()` formula, anywhere in the
selected cells (a whole row, say). A link counts before an ID; if one row
links to several bottles, the first link counts. "WB 87.5" is taken for a
rating, not an ID.

## One bottle at a time

Cells in several rows (and several columns) describe several bottles. The
popup then asks you to select the cells of one bottle, unless the cells link
to exactly one bottle on Whiskybase (or hold exactly one ID), which settles
it.

## Privacy

The extension only reads the sheets you let it (see above). The cells are fetched from the spreadsheet on docs.google.com, as the sheet
itself would fetch them, with your own access to it: nothing is sent anywhere
else. The search on Whiskybase contains only the search terms made from the
bottle's details (distillery, name, age and so on), as on any other page.
Bottles found in a sheet are not remembered for the badges on lists of
bottles. See the README's privacy section for the rest.

## Limitations

- The extension relies on parts of Google Sheets that are not a documented
  interface (the name box above the grid, and the address it fetches the
  cells from), so an update of Google Sheets could break it.
- If the sheet's owner turned off downloading, printing and copying for
  viewers, the cells can't be read.
- Only Google Sheets in the browser: not Excel, Numbers, or Sheets' own apps.
