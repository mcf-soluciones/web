/**
 * Exports a store's cash sales from sales_detail to a CSV in tmp/, which git ignores. Read-only: it runs SELECTs and
 * changes nothing in the database. Only MCF's own sales, so a prior owner's rows under the same store stay out.
 *
 * Usage:
 *   node scripts/export-cash-sales.mjs usera            every month
 *   node scripts/export-cash-sales.mjs usera 2026-10    one month
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createClient } from '@libsql/client';

const [property, month] = process.argv.slice(2);
if (!property || (month && !/^\d{4}-\d{2}$/.test(month))) {
  console.error('Usage: node scripts/export-cash-sales.mjs <store> [YYYY-MM]');
  process.exit(1);
}

const PAGE = 5000;
const db = createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN });

const period = month ? 'AND yyyy = ? AND mm = ?' : '';
const periodArgs = month ? month.split('-').map(Number) : [];

const rows = [];
let columns = [];
for (let lastId = 0; ;) {
  const page = await db.execute({
    sql: `SELECT * FROM sales_detail
          WHERE property = ? AND company = 'mcf' AND payment = 'EFECTIVO' ${period} AND id > ?
          ORDER BY id LIMIT ${PAGE}`,
    args: [property, ...periodArgs, lastId],
  });
  columns = page.columns;
  rows.push(...page.rows);
  if (page.rows.length < PAGE) break;
  lastId = Number(page.rows.at(-1).id);
}

if (rows.length === 0) {
  console.log(`No cash sales for "${property}"${month ? ` in ${month}` : ''}. No file written.`);
  process.exit(0);
}

const cell = v => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
const csv = [columns.join(','), ...rows.map(r => columns.map(c => cell(r[c])).join(','))].join('\n') + '\n';

const file = `tmp/cash-sales-${property}${month ? `-${month}` : ''}.csv`;
mkdirSync('tmp', { recursive: true });
writeFileSync(file, csv);

const total = rows.reduce((sum, r) => sum + Number(r.euro || 0), 0);
const dates = rows.map(r => r.date).sort();
console.log(`${rows.length} cash sales, ${total.toFixed(2)} EUR, ${dates[0]} to ${dates.at(-1)}`);
console.log(`Written to ${file}`);
process.exit(0);
