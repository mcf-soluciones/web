import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { signIn, signInAccountant } from '../../api/_lib/web-auth.js';
import { blankMonths, currentPeriod, parsePeriod, previousPeriod, readRelease } from '../../api/_lib/accountant-release.js';

// Set before any route loads its database client, so nothing here can reach production.
const dir = mkdtempSync(join(tmpdir(), 'accountant-release-'));
const url = `file:${join(dir, 'release.db').replace(/\\/g, '/')}`;
process.env.TURSO_DATABASE_URL = url;
process.env.TURSO_AUTH_TOKEN = '';
process.env.MCF_SESSION_SECRET = 'test-secret';
process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON = '{}'; // never reached: every Drive call here is for a refused month

const API = fileURLToPath(new URL('../../api/', import.meta.url));
const db = createClient({ url });
const load = async name => (await import(pathToFileURL(join(API, `${name}.js`)).href)).default;
const SCHEMA = readFileSync(new URL('../../scripts/schema-accountant-release.sql', import.meta.url), 'utf8');
const applySchema = async () => {
  for (const stmt of SCHEMA.split(/;\s*\n/).map(s => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) await db.execute(stmt);
};

const TABLES = [
  `CREATE TABLE sales (id INTEGER PRIMARY KEY AUTOINCREMENT, movement TEXT DEFAULT 'venta', type TEXT DEFAULT 'venta', account TEXT, euros REAL NOT NULL DEFAULT 0, mcf_user TEXT, date_real TEXT NOT NULL)`,
  `CREATE TABLE gastos (id INTEGER PRIMARY KEY AUTOINCREMENT, concepto_text TEXT NOT NULL DEFAULT 'x', user_name TEXT, concepto_mcf TEXT, currency TEXT DEFAULT 'EUR', cuenta TEXT, concepto_proveedor TEXT, num_factura TEXT, nif_proveedor TEXT, razon_social TEXT, concepto_banco TEXT, gasto REAL DEFAULT 0, importe_iva REAL DEFAULT 0, importe_irpf REAL DEFAULT 0, importe_otro REAL DEFAULT 0, recibo_url TEXT, is_fiscal INTEGER DEFAULT 0, created_at TEXT DEFAULT '2026-01-01', categoria_gastos_mcf TEXT, es_inversion TEXT DEFAULT 'No', fecha TEXT, mm INTEGER, yyyy INTEGER, importe_total REAL, propiedad TEXT, sheet_row_id TEXT, bank_movement_hash TEXT, loan_id INTEGER, loan_payment_interest REAL, loan_payment_principal REAL)`,
  `CREATE TABLE sales_detail (id INTEGER PRIMARY KEY AUTOINCREMENT, movid TEXT NOT NULL, date TEXT NOT NULL, yyyy INTEGER NOT NULL, mm INTEGER NOT NULL, dd INTEGER NOT NULL, time TEXT, payment TEXT, product TEXT, euro REAL DEFAULT 0, company TEXT, price_list TEXT, property TEXT)`,
  `CREATE TABLE catalogo_cuentas (cuenta_mcf TEXT PRIMARY KEY, categoria_gastos_mcf TEXT, desc TEXT, tooltip TEXT, propiedad TEXT)`,
  `CREATE TABLE property_activation (property TEXT PRIMARY KEY, start_date TEXT NOT NULL, label TEXT, notes TEXT)`,
  `CREATE TABLE loans (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)`,
  `CREATE TABLE tax_settlements (yyyy INTEGER PRIMARY KEY, actual_is REAL NOT NULL, year_profit_base REAL NOT NULL)`,
];

function fakeRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
    send(o) { this.body = o; return this; },
    end(o) { this.body = o; return this; },
  };
}
function cookieFor(signInFn) {
  const res = fakeRes();
  signInFn(res);
  return { cookie: [res.headers['set-cookie']].flat().map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ') };
}
const owner = () => cookieFor(res => signIn({ headers: {} }, res, 'lalo', { reports: true }));
const accountant = () => cookieFor(res => signInAccountant({ headers: {} }, res, 'contadora'));

async function call(name, { method = 'GET', query = {}, body, headers = owner() } = {}) {
  const res = fakeRes();
  await (await load(name))({ method, headers, query, body }, res);
  return res;
}
const setThrough = (released_through, headers = owner()) => call('accountant-release/set', { method: 'POST', body: { released_through }, headers });

const gasto = (cuenta, importe, mm, yyyy = 2026) => db.execute({
  sql: `INSERT INTO gastos (propiedad, cuenta, importe_total, is_fiscal, fecha, mm, yyyy, categoria_gastos_mcf) VALUES ('(001) Usera', ?, ?, 1, ?, ?, ?, 'Fijos')`,
  args: [cuenta, importe, `${yyyy}-${String(mm).padStart(2, '0')}-05`, mm, yyyy],
});

before(async () => {
  assert.ok(process.env.TURSO_DATABASE_URL.startsWith('file:'));
  for (const sql of TABLES) await db.execute(sql);
  await db.execute(`INSERT INTO catalogo_cuentas (cuenta_mcf, categoria_gastos_mcf, desc, propiedad) VALUES ('C1', 'Fijos', 'Alquiler (C)', '(001) Usera')`);
  await gasto('C1', 500, 10);
  await gasto('C1', 600, 11);
  await gasto('C1', 700, 12);
  await gasto('C1', 400, 12, 2025);
});

beforeEach(async () => {
  await db.execute('DROP TABLE IF EXISTS accountant_release');
  await applySchema();
});

test('periods: parsed strictly, the month before crosses years, and this month is Madrid\'s', () => {
  assert.deepEqual(parsePeriod('2026-11'), { yyyy: 2026, mm: 11 });
  for (const bad of ['2026-13', '2026-00', '2026-1', '26-11', '2026-11-01', '', null, undefined, 202611]) assert.equal(parsePeriod(bad), null, String(bad));
  assert.equal(previousPeriod('2026-01'), '2025-12');
  assert.equal(previousPeriod('2026-12'), '2026-11');
  // 23:30 UTC on 31 December is already January in Madrid.
  assert.equal(currentPeriod(new Date('2026-12-31T23:30:00Z')), '2027-01');
  assert.equal(currentPeriod(new Date('2026-12-16T12:00:00Z')), '2026-12');
});

test('the schema starts released through November 2026, and re-running it never moves the value back', async () => {
  assert.equal((await readRelease(db)).released_through, '2026-11');
  assert.equal((await setThrough('2026-10')).statusCode, 200);
  await applySchema();
  assert.equal((await readRelease(db)).released_through, '2026-10');
});

test('without the table, nothing is released to her and owners see everything', async () => {
  await db.execute('DROP TABLE accountant_release');
  assert.equal(await readRelease(db), null);
  assert.deepEqual((await call('reports/pnl', { query: { mm: '10', yyyy: '2026' }, headers: accountant() })).body, { en_progreso: true, period: { yyyy: 2026, mm: 10 } });
  assert.equal((await call('gastos/list', { query: { mm: '0', yyyy: '2025' }, headers: accountant() })).body.en_progreso, true);
  assert.equal((await call('reports/gastos-detail', { query: { cuenta: 'C1', yyyy: '2026' }, headers: accountant() })).body.count, 0);
  assert.equal((await call('reports/pnl', { query: { mm: '12', yyyy: '2026' } })).body.en_progreso, undefined);
  assert.equal((await call('gastos/list', { query: { mm: '12', yyyy: '2026' } })).body.count, 1);
});

test('P&L: she gets a released month with later months blank, and only "en progreso" for a later one', async () => {
  const hers = (await call('reports/pnl', { query: { mm: '11', yyyy: '2026' }, headers: accountant() })).body;
  assert.equal(hers.en_progreso, undefined);
  assert.deepEqual(hers.year.hidden_months, [12]);
  const alquiler = hers.year.sections.find(s => s.key === 'Gastos');
  assert.equal(alquiler.by_month[11], 600);
  assert.equal(alquiler.by_month[12], 0);
  assert.equal(alquiler.ytd, 500 + 600);
  assert.equal(hers.year.ebitda.margin_pct_by_month[12], null);
  assert.equal(JSON.stringify(hers.year.sections).includes('700'), false, 'no trace of December');

  const later = await call('reports/pnl', { query: { mm: '12', yyyy: '2026' }, headers: accountant() });
  assert.equal(later.statusCode, 200);
  assert.deepEqual(later.body, { en_progreso: true, period: { yyyy: 2026, mm: 12 } });
  assert.equal((await call('reports/pnl', { query: { mm: '1', yyyy: '2027' }, headers: accountant() })).body.en_progreso, true);

  // The year before is all released.
  const lastYear = (await call('reports/pnl', { query: { mm: '12', yyyy: '2025' }, headers: accountant() })).body;
  assert.equal(lastYear.year.hidden_months, undefined);
  assert.equal(lastYear.year.sections.find(s => s.key === 'Gastos').by_month[12], 400);

  // Owners are never limited.
  const mine = (await call('reports/pnl', { query: { mm: '11', yyyy: '2026' } })).body;
  assert.equal(mine.year.sections.find(s => s.key === 'Gastos').by_month[12], 700);
  assert.equal(mine.year.hidden_months, undefined);
});

test('Gastos, Detalle, the ZIP and the Drive link keep to released months for her', async () => {
  const headers = accountant();
  assert.equal((await call('gastos/list', { query: { mm: '11', yyyy: '2026' }, headers })).body.count, 1);
  const dec = await call('gastos/list', { query: { mm: '12', yyyy: '2026' }, headers });
  assert.deepEqual(dec.body, { en_progreso: true, period: { yyyy: 2026, mm: 12 } });

  const year = (await call('gastos/list', { query: { mm: '0', yyyy: '2026' }, headers })).body;
  assert.deepEqual(year.rows.map(r => Number(r.mm)).sort(), [10, 11]);
  assert.equal(year.total_operativo, 1100);
  assert.equal(year.released_through, '2026-11');
  assert.equal((await call('gastos/list', { query: { mm: '0', yyyy: '2027' }, headers })).body.en_progreso, true);

  const detail = (await call('reports/gastos-detail', { query: { cuenta: 'C1', yyyy: '2026' }, headers })).body;
  assert.deepEqual(detail.rows.map(r => Number(r.mm)).sort(), [10, 11]);
  assert.equal(detail.total, 1100);
  assert.equal((await call('reports/gastos-detail', { query: { cuenta: 'C1', yyyy: '2026' } })).body.count, 3, 'owners get every row');

  for (const name of ['export/month', 'gastos/drive-folder']) {
    const refused = await call(name, { query: { mm: '12', yyyy: '2026' }, headers });
    assert.equal(refused.statusCode, 403, name);
    assert.equal(refused.body.en_progreso, true, name);
  }
});

test('an owner moves the cut-off both ways, and each change is kept with who made it', async () => {
  assert.equal((await setThrough('2026-12')).statusCode, 200);
  assert.equal((await call('gastos/list', { query: { mm: '12', yyyy: '2026' }, headers: accountant() })).body.count, 1);

  await setThrough('2026-10');
  assert.equal((await call('gastos/list', { query: { mm: '11', yyyy: '2026' }, headers: accountant() })).body.en_progreso, true);
  assert.equal((await call('reports/pnl', { query: { mm: '10', yyyy: '2026' }, headers: accountant() })).body.year.hidden_months.join(), '11,12');

  await setThrough('2026-10'); // the same value adds nothing
  const got = (await call('accountant-release/get')).body;
  assert.equal(got.released_through, '2026-10');
  assert.equal(got.set_by, 'lalo');
  assert.deepEqual(got.history.map(h => h.released_through), ['2026-10', '2026-12', '2026-11']);
  assert.equal(got.history.at(-1).set_by, 'setup');
  assert.match(got.current_period, /^\d{4}-\d{2}$/);
});

test('a bad or future month is refused, and she can neither read nor move the cut-off', async () => {
  for (const bad of ['2026-13', 'noviembre', '', undefined]) assert.equal((await setThrough(bad)).statusCode, 400, String(bad));
  const [y, m] = currentPeriod().split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  assert.equal((await setThrough(next)).statusCode, 400);
  assert.equal((await setThrough(currentPeriod())).statusCode, 200, 'the month under way can be released');

  assert.equal((await setThrough('2030-01', accountant())).statusCode, 401);
  assert.equal((await call('accountant-release/get', { headers: accountant() })).statusCode, 401);
  assert.equal((await call('accountant-release/set', { method: 'GET' })).statusCode, 405);
  assert.equal((await readRelease(db)).released_through, currentPeriod());
});

test('blankMonths leaves a year alone when nothing is hidden', () => {
  const year = { sections: [{ by_month: { 1: 5, 12: 7 }, ytd: 12 }] };
  assert.deepEqual(blankMonths(year, []), { sections: [{ by_month: { 1: 5, 12: 7 }, ytd: 12 }] });
});
