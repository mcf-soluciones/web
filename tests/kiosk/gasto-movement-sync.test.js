import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { signIn } from '../../api/_lib/web-auth.js';

// Set before any route loads its database client, so nothing here can reach production.
const dir = mkdtempSync(join(tmpdir(), 'gasto-movement-'));
const url = `file:${join(dir, 'gastos.db').replace(/\\/g, '/')}`;
process.env.TURSO_DATABASE_URL = url;
process.env.TURSO_AUTH_TOKEN = '';
process.env.MCF_SESSION_SECRET = 'test-secret';

const API = fileURLToPath(new URL('../../api/', import.meta.url));
const db = createClient({ url });
const load = name => import(pathToFileURL(join(API, `${name}.js`)).href);

before(async () => {
  for (const sql of [
    `CREATE TABLE gastos (id INTEGER PRIMARY KEY AUTOINCREMENT, concepto_text TEXT NOT NULL DEFAULT 'x', user_name TEXT, concepto_mcf TEXT, currency TEXT DEFAULT 'EUR', cuenta TEXT, concepto_proveedor TEXT, num_factura TEXT, nif_proveedor TEXT, razon_social TEXT, concepto_banco TEXT, gasto REAL DEFAULT 0, importe_iva REAL DEFAULT 0, importe_irpf REAL DEFAULT 0, importe_otro REAL DEFAULT 0, recibo_url TEXT, is_fiscal INTEGER DEFAULT 0, created_at TEXT DEFAULT '2026-01-01', categoria_gastos_mcf TEXT, es_inversion TEXT DEFAULT 'No', fecha TEXT, mm INTEGER, yyyy INTEGER, importe_total REAL, propiedad TEXT, sheet_row_id TEXT, bank_movement_hash TEXT, loan_id INTEGER, loan_payment_interest REAL, loan_payment_principal REAL, movement_id INTEGER)`,
    `CREATE TABLE movements (id INTEGER PRIMARY KEY AUTOINCREMENT, movement TEXT NOT NULL, type TEXT NOT NULL, account TEXT DEFAULT 'cash', euros REAL NOT NULL DEFAULT 0, propiedad TEXT, mcf_user TEXT, date_real TEXT NOT NULL, description TEXT, icon TEXT, created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE catalogo_cuentas (cuenta_mcf TEXT PRIMARY KEY, categoria_gastos_mcf TEXT, desc TEXT, tooltip TEXT, propiedad TEXT)`,
    `CREATE TABLE kiosk_users (mcf_user TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'owner', pin_salt TEXT NOT NULL DEFAULT '', pin_hash TEXT NOT NULL DEFAULT '', pin_iterations INTEGER NOT NULL DEFAULT 1)`,
    `INSERT INTO kiosk_users (mcf_user, role) VALUES ('lalo', 'owner'), ('adrian', 'owner')`,
  ]) await db.execute(sql);
});

beforeEach(async () => {
  await db.execute('DELETE FROM gastos');
  await db.execute('DELETE FROM movements');
});

function fakeRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
    end(o) { this.body = o; return this; },
  };
}

function signedIn(user, opts) {
  const res = fakeRes();
  signIn({ headers: {} }, res, user, opts);
  return { cookie: [res.headers['set-cookie']].flat().map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ') };
}

async function call(name, body, method = 'POST') {
  const res = fakeRes();
  await (await load(name)).default({ method, headers: signedIn('lalo', { reports: true }), query: {}, body }, res);
  assert.equal(res.statusCode, 200, `${name}: ${JSON.stringify(res.body)}`);
  return res.body;
}

const create = (pagado_por, extra = {}) => call('gastos/create', {
  pagado_por, propiedad: 'usera', concepto_mcf: 'Limpieza (G)', importe_total: 370.1, fecha: '2026-09-30', ...extra,
});

// What Hub sums: each partner's gasto movements.
async function hub() {
  const rs = await db.execute(`SELECT mcf_user, ROUND(SUM(euros), 2) AS total FROM movements WHERE type = 'gasto' GROUP BY mcf_user ORDER BY mcf_user`);
  return Object.fromEntries(rs.rows.map(r => [r.mcf_user, r.total]));
}
const movementOf = async id => {
  const rs = await db.execute({ sql: 'SELECT m.* FROM gastos g JOIN movements m ON m.id = g.movement_id WHERE g.id = ?', args: [id] });
  return rs.rows[0] || null;
};

test('a new gasto is linked to its movement', async () => {
  const { id, movement_id } = await create('lalo');
  assert.ok(movement_id > 0);
  assert.equal(Number((await movementOf(id)).id), movement_id);
  const company = await create('empresa');
  assert.ok(company.movement_id > 0, 'the company\'s gastos keep their admin movement, as before');
  assert.deepEqual(await hub(), { admin: 370.1, lalo: 370.1 });
});

test('changing who paid moves the movement to them', async () => {
  const { id } = await create('empresa');
  const res = await call('gastos/update', { id, patch: { user_name: 'lalo' } });
  assert.equal(res.movement, 'updated');
  assert.deepEqual(await hub(), { lalo: 370.1 });
});

test('changing the amount, date or store changes the movement too', async () => {
  const { id } = await create('lalo');
  await call('gastos/update', { id, patch: { importe_total: 432.7, fecha: '2026-10-07', propiedad: 'hortaleza' } });
  const m = await movementOf(id);
  assert.equal(m.euros, 432.7);
  assert.equal(m.date_real, '2026-10-07');
  assert.equal(m.propiedad, '(002) Hortaleza');
  assert.deepEqual(await hub(), { lalo: 432.7 });
});

test('a duplicate gets its own movement, under the same payer', async () => {
  const { id } = await create('lalo', { importe_total: 436.19 });
  const { new_ids } = await call('gastos/duplicate', { ids: [id] });
  assert.ok(await movementOf(new_ids[0]));
  assert.deepEqual(await hub(), { lalo: 872.38 });
});

test('deleting a gasto removes its movement', async () => {
  const { id } = await create('adrian', { importe_total: 322 });
  await create('lalo', { importe_total: 10 });
  await call('gastos/delete', { id });
  assert.deepEqual(await hub(), { lalo: 10 });
});

test('the bulk bar\'s Pagado por and Propiedad move each movement', async () => {
  const a = await create('empresa', { importe_total: 340 });
  const b = await create('empresa', { importe_total: 19.8 });
  await call('gastos/bulk', { ids: [a.id, b.id], patch: { user_name: 'lalo' } });
  assert.deepEqual(await hub(), { lalo: 359.8 });
  // A Mexican store's gastos stay out of Hub; moving one back to Spain brings its movement back.
  await call('gastos/bulk', { ids: [a.id], patch: { propiedad: '(004) CDMX' } });
  assert.deepEqual(await hub(), { lalo: 19.8 });
  assert.equal((await db.execute({ sql: 'SELECT movement_id FROM gastos WHERE id = ?', args: [a.id] })).rows[0].movement_id, 0);
  await call('gastos/bulk', { ids: [a.id], patch: { propiedad: 'usera' } });
  assert.deepEqual(await hub(), { lalo: 359.8 });
});

test('a gasto nobody paid gets a movement once someone is set as payer', async () => {
  await db.execute(`INSERT INTO gastos (user_name, importe_total, fecha, propiedad, movement_id) VALUES (NULL, 50, '2026-11-30', '(001) Usera', 0)`);
  const id = Number((await db.execute('SELECT id FROM gastos')).rows[0].id);
  assert.equal((await call('gastos/update', { id, patch: { user_name: 'lalo' } })).movement, 'added');
  assert.deepEqual(await hub(), { lalo: 50 });
});

test('an older gasto with no known movement is left alone, so nothing counts twice', async () => {
  await db.execute(`INSERT INTO movements (movement, type, euros, mcf_user, date_real) VALUES ('legacy', 'gasto', 110, 'lalo', '2025-12-30')`);
  await db.execute(`INSERT INTO gastos (user_name, importe_total, fecha, propiedad) VALUES ('lalo', 110, '2025-12-30', '(001) Usera')`);
  const id = Number((await db.execute('SELECT id FROM gastos')).rows[0].id);
  assert.equal((await call('gastos/update', { id, patch: { importe_total: 120 } })).movement, 'unlinked');
  await call('gastos/delete', { id });
  assert.deepEqual(await hub(), { lalo: 110 });
});
