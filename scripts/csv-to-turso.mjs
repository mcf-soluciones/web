/**
 * Uploads a CSV to a Turso table. Like pdf_to_turso.py it takes its credentials from .env, has a --dry-run, and writes
 * in one transaction, so a file goes in whole or not at all. Check the file first: --dry-run reads the database but
 * never writes to it.
 *
 * Usage:
 *   node scripts/csv-to-turso.mjs <file.csv> <table> --dry-run    check the file and show what would go in
 *   node scripts/csv-to-turso.mjs <file.csv> <table>              insert the rows
 *   node scripts/csv-to-turso.mjs <file.csv> <table> --skip id    leave a column of the file out (repeat for more)
 *
 * The first row names the columns, in any order and any case. Every name must exist in the table, and a column the
 * table requires must be there. A file exported from a table has ids that are already taken, so --skip id lets the
 * table assign new ones. Colliding ids only fail at the write, not in a dry run, and roll everything back.
 * - Separated by commas, semicolons or tabs. UTF-8, or the Windows-1252 that Excel saves as plain "CSV".
 * - Spaces around a cell are dropped. A blank cell leaves the column to its default, or NULL.
 * - Numeric columns take 8.50, or the Spanish 8,50 and 1.234,56. If any numeric cell has a comma, the whole file is
 *   read the Spanish way, so 1.234 is 1234. Check the sums it prints: a file of only 1.234-style cells has no comma.
 * - INTEGER columns accept decimals, which SQLite keeps as they are and `products` relies on. The summary counts them.
 * - Text columns keep the cell as written, so 00123 stays 00123. Date formats aren't checked: see the rows it prints.
 *
 * It only inserts, so the same file run twice goes in twice unless a unique index stops it. It knows nothing of what a
 * table means, and skips what the app does around it: /api/gastos/create also writes `movements`, and pdf_to_turso.py
 * refuses days a store's kiosk already uploaded to `sales_detail`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createClient } from '@libsql/client';
import { config } from 'dotenv';

const USAGE = 'Usage: node scripts/csv-to-turso.mjs <file.csv> <table> [--dry-run] [--skip <column>]';
const CHUNK = 1000;
const MAX_PROBLEMS_SHOWN = 20;

const PLAIN_NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const SPANISH_NUMBER = /^[+-]?(\d+|\d{1,3}(\.\d{3})+)(,\d+)?$/;

const fail = message => {
  console.error(message);
  process.exit(1);
};

const quote = name => `"${name.replaceAll('"', '""')}"`;

function readText(file) {
  const bytes = readFileSync(file);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    console.log('Not valid UTF-8: reading it as Windows-1252.');
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Returns one { line, cells } per row, with `line` as the file's line number. Fully blank rows are skipped. */
function parseCsv(text, delimiter) {
  const records = [];
  let cells = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let start = 1;

  const endRecord = () => {
    cells.push(field);
    if (cells.some(cell => cell.trim() !== '')) records.push({ line: start, cells });
    cells = [];
    field = '';
    start = line;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    }
    else if (c === '"' && field === '') quoted = true;
    else if (c === delimiter) { cells.push(field); field = ''; }
    else if (c === '\n') endRecord();
    else if (c !== '\r') field += c;
  }
  if (quoted) fail(`A quote opened on line ${start} is never closed. Nothing was written.`);
  if (field !== '' || cells.length > 0) endRecord();
  return records;
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean', default: false }, skip: { type: 'string', multiple: true, default: [] } },
  });
} catch (err) {
  fail(`${err.message}\n${USAGE}`);
}
const [file, table, ...extra] = args.positionals;
const dryRun = args.values['dry-run'];
if (!file || !table || extra.length > 0) fail(USAGE);
if (!existsSync(file)) fail(`File not found: ${file}`);

config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true });
const url = process.env.TURSO_DATABASE_URL;
if (!url) fail('TURSO_DATABASE_URL is missing from .env');
const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });

const tables = (await db.execute(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`))
  .rows.map(r => r.name);
if (!tables.includes(table)) fail(`No table "${table}" in the database. Tables: ${tables.join(', ')}`);

const tableColumns = (await db.execute(`PRAGMA table_info(${quote(table)})`)).rows.map(c => {
  const type = String(c.type);
  const integer = /INT/i.test(type);
  return {
    name: String(c.name),
    type,
    integer,
    numeric: integer || /REAL|FLOA|DOUB|NUMERIC|DEC/i.test(type),
    // An INTEGER PRIMARY KEY fills itself in.
    required: Boolean(c.notnull || c.pk) && c.dflt_value === null && !(c.pk && integer),
  };
});
const byName = new Map(tableColumns.map(c => [c.name.toLowerCase(), c]));

const text = readText(file);
const firstLine = text.split('\n', 1)[0];
const delimiter = [',', ';', '\t'].reduce((best, d) => (firstLine.split(d).length > firstLine.split(best).length ? d : best));
const [head, ...body] = parseCsv(text, delimiter);
if (body.length === 0) fail(`${file} has no data rows.`);

const fileNames = head.cells.map(cell => cell.trim().toLowerCase());
const skip = args.values.skip.map(name => name.trim().toLowerCase());
const notInFile = skip.filter(name => !fileNames.includes(name));
if (notInFile.length > 0) fail(`--skip names columns the file doesn't have: ${notInFile.join(', ')}\nNothing was written.`);
for (const record of [head, ...body]) record.cells = record.cells.filter((_, i) => !skip.includes(fileNames[i]));

const names = head.cells.map(cell => cell.trim().toLowerCase());
const unknown = names.filter(n => !byName.has(n));
if (unknown.length > 0) {
  fail(`Columns not in ${table}: ${unknown.map(n => `"${n}"`).join(', ')}\nThe table has: ${tableColumns.map(c => c.name).join(', ')}\nNothing was written.`);
}
const repeated = names.filter((n, i) => names.indexOf(n) !== i);
if (repeated.length > 0) fail(`Columns named more than once: ${repeated.join(', ')}\nNothing was written.`);
const absent = tableColumns.filter(c => c.required && !names.includes(c.name.toLowerCase()));
if (absent.length > 0) fail(`${table} requires these columns: ${absent.map(c => c.name).join(', ')}\nNothing was written.`);

const columns = names.map(n => byName.get(n));
const decimalComma = body.some(({ cells }) => cells.some((cell, i) => columns[i]?.numeric && cell.includes(',')));
const toNumber = raw => {
  if (!decimalComma) return PLAIN_NUMBER.test(raw) ? Number(raw) : NaN;
  return SPANISH_NUMBER.test(raw) ? Number(raw.replaceAll('.', '').replace(',', '.')) : NaN;
};

const problems = [];
const rows = body.map(({ line, cells }) => {
  if (cells.length !== columns.length) {
    problems.push(`line ${line}: ${cells.length} cells, the header has ${columns.length}`);
    return null;
  }
  const row = {};
  columns.forEach((col, i) => {
    const raw = cells[i].trim();
    if (raw === '') {
      if (col.required) problems.push(`line ${line}: ${col.name} is blank, and ${table} requires it`);
    } else if (!col.numeric) {
      row[col.name] = raw;
    } else {
      const n = toNumber(raw);
      if (Number.isNaN(n)) problems.push(`line ${line}: ${col.name} = "${raw}" is not a number${decimalComma ? ' (this file has comma decimals)' : ''}`);
      else if (col.integer && Number.isInteger(n) && !Number.isSafeInteger(n)) problems.push(`line ${line}: ${col.name} = "${raw}" is too large to store exactly`);
      else row[col.name] = n;
    }
  });
  return row;
});

if (problems.length > 0) {
  const more = problems.length - MAX_PROBLEMS_SHOWN;
  fail([`${problems.length} problems in ${file}:`, ...problems.slice(0, MAX_PROBLEMS_SHOWN).map(p => `  ${p}`), ...(more > 0 ? [`  ...and ${more} more`] : []), 'Nothing was written.'].join('\n'));
}

const separator = { ',': 'commas', ';': 'semicolons', '\t': 'tabs' }[delimiter];
const nameWidth = Math.max(...columns.map(c => c.name.length));
console.log(`Database: ${url.split('?')[0]}`);
console.log(`File:     ${file} (separated by ${separator}, ${decimalComma ? 'comma' : 'dot'} decimals)`);
console.log(`Table:    ${table}, ${rows.length} rows to insert\n`);
for (const c of columns) {
  const values = rows.map(r => r[c.name]).filter(v => v !== undefined);
  const sum = c.numeric && !c.integer ? `  sum ${values.reduce((a, b) => a + b, 0).toFixed(2)}` : '';
  const decimals = c.integer ? values.filter(v => !Number.isInteger(v)).length : 0;
  console.log(`  ${c.name.padEnd(nameWidth)}  ${c.type.padEnd(8)}  ${rows.length - values.length} blank${sum}${decimals ? `  ${decimals} with decimals` : ''}`);
}
const untouched = tableColumns.filter(c => !columns.includes(c)).map(c => c.name);
if (untouched.length > 0) console.log(`\nNot in the file, so left to their default or NULL: ${untouched.join(', ')}`);
console.log('\nFirst rows:');
for (const row of rows.slice(0, 3)) console.log(`  ${JSON.stringify(row)}`);
console.log();

if (dryRun) {
  console.log('--dry-run: nothing was written.');
  process.exit(0);
}

const insert = row => {
  const keys = Object.keys(row);
  return {
    sql: `INSERT INTO ${quote(table)} (${keys.map(quote).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
    args: Object.values(row),
  };
};
const countRows = async () => (await db.execute(`SELECT COUNT(*) AS n FROM ${quote(table)}`)).rows[0].n;

const before = await countRows();
const tx = await db.transaction('write');
try {
  for (let i = 0; i < rows.length; i += CHUNK) {
    await tx.batch(rows.slice(i, i + CHUNK).map(insert));
    console.log(`  ${Math.min(i + CHUNK, rows.length)}/${rows.length}`);
  }
  await tx.commit();
} catch (err) {
  tx.close();
  const now = await countRows().catch(() => 'unknown');
  fail(`Upload failed: ${err.message}\n${table} had ${before} rows before this run and has ${now} now.`);
}

console.log(`Inserted ${rows.length} rows into ${table}. It had ${before} rows and has ${await countRows()} now.`);
process.exit(0);
