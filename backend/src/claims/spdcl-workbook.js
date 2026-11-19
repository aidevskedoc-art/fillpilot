// The SPDCL upload file: SPDCL's own blank template (spdcl-template.xlsx, no
// patient data) with its "Test" sheet filled. Everything else stays as the
// template has it: the "Heads" sheet, the Namelist name behind the
// Service_Type dropdown, the dropdowns, styles and widths.
//
// The template's hidden column L holds an old list in rows 2–33 that nothing
// points at (the dropdown uses Namelist = Heads!B4:B18). It is left out: with
// fewer than 32 bill rows it made rows below the bill that hold only L, and
// SPDCL's upload reads every row to the last one and stops on the first of them
// ("Error while Uploading Excel Data (Row No.31) NumberFormatException: empty
// String", IP 763112, 2026-11-19). The sheet now ends at the bill's last row.
const fs = require('fs');
const path = require('path');
const { openZip, writeZip, sharedStrings, escapeXml } = require('./xlsx');

const TEMPLATE = path.join(__dirname, 'spdcl-template.xlsx');
const SHEET = 'xl/worksheets/sheet1.xml';
const STRINGS = 'xl/sharedStrings.xml';
const CORE = 'docProps/core.xml';

// Styles of the template's cells (cellXfs in its styles.xml): what a filled row uses.
const STYLE = { code: 7, text: 8, rate: 9, qty: 10, amount: 1 };

let template = null;
function loadTemplate() {
  if (template) return template;
  const zip = openZip(fs.readFileSync(TEMPLATE));
  const sheet = zip.text(SHEET);
  const strings = sharedStrings(zip.text(STRINGS));
  // Row 1 (the headers) is copied as it is.
  const header = /<row r="1"[\s\S]*?<\/row>/.exec(sheet)?.[0];
  if (!header || !header.includes('<c r="K1"')) throw new Error('spdcl-template.xlsx is not the SPDCL template');
  // Shared strings the Heads sheet points at, counted for the <sst count>.
  const otherRefs = zip.names
    .filter((n) => /^xl\/worksheets\/.+\.xml$/.test(n) && n !== SHEET)
    .reduce((count, n) => count + (zip.text(n).match(/t="s"/g) || []).length, 0);
  template = { zip, sheet, strings, header, otherRefs };
  return template;
}

const num = (n) => String(Math.round(n * 1e6) / 1e6);

/**
 * sheet: buildSpdclSheet()'s result → the .xlsx as a Buffer. One row per sheet
 * row, from row 2: tariff type, "Service", head, code, name, date (text, as the
 * template expects dd/mm/yyyy), rate, quantity, =G*H, 0, =I-J.
 */
function writeSpdclWorkbook(sheet) {
  const t = loadTemplate();
  const strings = [...t.strings];
  const index = new Map();
  strings.forEach((s, i) => {
    if (!index.has(s)) index.set(s, i);
  });
  let refs = 0;
  const str = (value) => {
    if (!index.has(value)) {
      index.set(value, strings.length);
      strings.push(value);
    }
    refs++;
    return index.get(value);
  };
  const s = (ref, value, style) => `<c r="${ref}"${style != null ? ` s="${style}"` : ''} t="s"><v>${str(value)}</v></c>`;
  const empty = (ref, style) => `<c r="${ref}" s="${style}"/>`;

  const tariff = sheet.tariffType || 'EHS';
  const rows = sheet.rows;
  const xmlRows = [t.header];
  refs += (t.header.match(/t="s"/g) || []).length;
  // Only the bill's rows: no row after the last one, not even an empty one.
  rows.forEach((row, i) => {
    const r = i + 2;
    xmlRows.push(`<row r="${r}">${[
      s(`A${r}`, tariff),
      s(`B${r}`, 'Service'),
      s(`C${r}`, row.head),
      row.code ? s(`D${r}`, row.code, STYLE.code) : empty(`D${r}`, STYLE.code),
      s(`E${r}`, row.description, STYLE.text),
      row.date ? s(`F${r}`, row.date, STYLE.text) : empty(`F${r}`, STYLE.text),
      `<c r="G${r}" s="${STYLE.rate}"><v>${num(row.rate)}</v></c>`,
      `<c r="H${r}" s="${STYLE.qty}"><v>${num(row.qty)}</v></c>`,
      `<c r="I${r}" s="${STYLE.amount}"><f>G${r}*H${r}</f><v>${num(row.amount)}</v></c>`,
      `<c r="J${r}"><v>0</v></c>`,
      `<c r="K${r}" s="${STYLE.amount}"><f>I${r}-J${r}</f><v>${num(row.amount)}</v></c>`,
    ].join('')}</row>`);
  });

  const lastDataRow = Math.max(2, rows.length + 1);
  const sheetXml = t.sheet
    .replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:L${rows.length + 1}"/>`)
    .replace(/<selection [^>]*\/>/, '<selection activeCell="A2" sqref="A2"/>')
    // A function, so a "$" in a description is not read as a replacement pattern.
    .replace(/<sheetData>[\s\S]*<\/sheetData>/, () => `<sheetData>${xmlRows.join('')}</sheetData>`)
    // The Amount check covers the filled rows only, as in a sheet the team filled by hand.
    .replace(/(<dataValidation type="custom"[^>]*sqref=")[^"]*("><formula1>I2<\/formula1>)/, `$1I2:I${lastDataRow}$2`);

  const preserve = (v) => (/^\s|\s$|\s\s|\n/.test(v) ? ' xml:space="preserve"' : '');
  const stringsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${refs + t.otherRefs}" uniqueCount="${strings.length}">`
    + strings.map((v) => `<si><t${preserve(v)}>${escapeXml(v)}</t></si>`).join('')
    + '</sst>';

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = (t.zip.text(CORE) || '')
    .replace(/<cp:lastModifiedBy>[\s\S]*?<\/cp:lastModifiedBy>/, '<cp:lastModifiedBy>FillPilot</cp:lastModifiedBy>')
    .replace(/(<dcterms:modified[^>]*>)[\s\S]*?(<\/dcterms:modified>)/, `$1${now}$2`);

  const parts = t.zip.names.map((name) => {
    if (name === SHEET) return { name, data: sheetXml };
    if (name === STRINGS) return { name, data: stringsXml };
    if (name === CORE && core) return { name, data: core };
    return { name, data: t.zip.bytes(name) };
  });
  return writeZip(parts);
}

module.exports = { writeSpdclWorkbook };
