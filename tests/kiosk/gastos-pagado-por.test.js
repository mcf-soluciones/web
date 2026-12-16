import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { signIn } from '../../api/_lib/web-auth.js';

// Set before any route loads its database client, so nothing here can reach production.
const dir = mkdtempSync(join(tmpdir(), 'pagado-por-'));
const url = `file:${join(dir, 'gastos.db').replace(/\\/g, '/')}`;
process.env.TURSO_DATABASE_URL = url;
process.env.TURSO_AUTH_TOKEN = '';
process.env.MCF_SESSION_SECRET = 'test-secret';

const API = fileURLToPath(new URL('../../api/', import.meta.url));
const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const db = createClient({ url });
const load = name => import(pathToFileURL(join(API, `${name}.js`)).href);

before(async () => {
  for (const sql of [
    `CREATE TABLE gastos (id INTEGER PRIMARY KEY AUTOINCREMENT, concepto_text TEXT NOT NULL DEFAULT 'x', user_name TEXT, concepto_mcf TEXT, currency TEXT DEFAULT 'EUR', cuenta TEXT, concepto_proveedor TEXT, num_factura TEXT, nif_proveedor TEXT, razon_social TEXT, concepto_banco TEXT, gasto REAL DEFAULT 0, importe_iva REAL DEFAULT 0, importe_irpf REAL DEFAULT 0, importe_otro REAL DEFAULT 0, recibo_url TEXT, is_fiscal INTEGER DEFAULT 0, created_at TEXT DEFAULT '2026-01-01', categoria_gastos_mcf TEXT, es_inversion TEXT DEFAULT 'No', fecha TEXT, mm INTEGER, yyyy INTEGER, importe_total REAL, propiedad TEXT, sheet_row_id TEXT, bank_movement_hash TEXT, loan_id INTEGER, loan_payment_interest REAL, loan_payment_principal REAL, movement_id INTEGER)`,
    `CREATE TABLE movements (id INTEGER PRIMARY KEY AUTOINCREMENT, movement TEXT NOT NULL, type TEXT NOT NULL, account TEXT DEFAULT 'cash', euros REAL NOT NULL DEFAULT 0, propiedad TEXT, mcf_user TEXT, date_real TEXT NOT NULL, description TEXT, icon TEXT, created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE catalogo_cuentas (cuenta_mcf TEXT PRIMARY KEY, categoria_gastos_mcf TEXT, desc TEXT, tooltip TEXT, propiedad TEXT)`,
    `INSERT INTO catalogo_cuentas VALUES ('I1', 'Variables', 'Mantenimiento de Maquinaria y Equipo (I)', 'x', '(001) Usera')`,
    `CREATE TABLE kiosk_users (mcf_user TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'owner', pin_salt TEXT NOT NULL DEFAULT '', pin_hash TEXT NOT NULL DEFAULT '', pin_iterations INTEGER NOT NULL DEFAULT 1)`,
    `INSERT INTO kiosk_users (mcf_user, role) VALUES ('lalo', 'owner'), ('oscar', 'owner'), ('contadora', 'accountant')`,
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

async function call(name, req) {
  const res = fakeRes();
  await (await load(name)).default({ method: 'POST', headers: {}, query: {}, ...req }, res);
  return res;
}

// The body both forms send, built by the page's own script.
function formBody(fields) {
  const window = {};
  runInNewContext(readFileSync(join(PUBLIC, 'js/gasto-form.js'), 'utf8'), { window, URLSearchParams });
  const m = { ...window.MCFGasto.blank(), propiedad: 'usera', concepto_mcf: 'Mantenimiento de Maquinaria y Equipo (I)', importe_total: '42.5', ...fields };
  return { problem: window.MCFGasto.validate(m), body: window.MCFGasto.payload(m) };
}

const saved = async id => (await db.execute({ sql: 'SELECT user_name, cuenta, razon_social, importe_iva FROM gastos WHERE id = ?', args: [id] })).rows[0];
const movements = async () => (await db.execute('SELECT mcf_user, euros, type FROM movements ORDER BY id')).rows.map(r => ({ ...r }));
const lastDescription = async () => (await db.execute('SELECT description FROM movements ORDER BY id DESC LIMIT 1')).rows[0].description;

test('both forms must say who paid, and offer every partner plus the company, none picked', () => {
  const window = {};
  runInNewContext(readFileSync(join(PUBLIC, 'js/gasto-form.js'), 'utf8'), { window, URLSearchParams });
  assert.match(formBody({ pagado_por: '' }).problem, /quién lo pagó/);
  assert.equal(formBody({ pagado_por: 'oscar' }).problem, null);
  assert.equal(window.MCFGasto.blank().pagado_por, '');
  assert.deepEqual(JSON.parse(JSON.stringify(window.MCFGasto.pagadoPorOptions(['lalo', 'oscar'], 'lalo').map(o => [o.value, o.label]))),
    [['lalo', 'Lalo (tú)'], ['oscar', 'Oscar'], ['empresa', 'La empresa']]);
});

test('out of pocket: the gasto and its movement go under the partner picked, whoever is signed in, from either form', async () => {
  // The admin form, signed in once, and /reporte, with the second PIN.
  for (const headers of [signedIn('lalo'), signedIn('lalo', { reports: true })]) {
    const { body } = formBody({ pagado_por: 'oscar', razon_social: 'Taller SL', importe_iva: '7.38' });
    const res = await call('gastos/create', { headers, body: { ...body, mcf_user: 'lalo' } });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const row = await saved(res.body.id);
    assert.equal(row.user_name, 'oscar', 'the one picked, not the one signed in');
    assert.equal(row.cuenta, 'I1');
    assert.equal(row.razon_social, 'Taller SL');
    assert.equal(Number(row.importe_iva), 7.38);
    assert.match(await lastDescription(), /Registrado por: lalo/);
  }
  const mine = await call('gastos/create', { headers: signedIn('lalo'), body: formBody({ pagado_por: 'lalo' }).body });
  assert.equal((await saved(mine.body.id)).user_name, 'lalo');
  assert.deepEqual(await movements(), [
    { mcf_user: 'oscar', euros: 42.5, type: 'gasto' },
    { mcf_user: 'oscar', euros: 42.5, type: 'gasto' },
    { mcf_user: 'lalo', euros: 42.5, type: 'gasto' },
  ]);
});

test('paid by the company: filed under admin, and no partner\'s balance moves', async () => {
  for (const headers of [signedIn('lalo'), signedIn('lalo', { reports: true })]) {
    const { body } = formBody({ pagado_por: 'empresa' });
    const res = await call('gastos/create', { headers, body: { ...body, mcf_user: 'lalo' } });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal((await saved(res.body.id)).user_name, 'admin');
  }
  assert.ok((await movements()).every(m => m.mcf_user === 'admin'));
});

test('only a partner or the company: anyone else is refused and saves nothing', async () => {
  for (const pagado_por of ['pepe', 'contadora', 'socio', '']) {
    const res = await call('gastos/create', { headers: signedIn('lalo'), body: { ...formBody({}).body, pagado_por } });
    assert.equal(res.statusCode, 400, pagado_por);
  }
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM gastos')).rows[0].n, 0);
});

test('the partner list is the owners, and needs a sign-in', async () => {
  assert.equal((await call('gastos/socios', { method: 'GET' })).statusCode, 401);
  const res = await call('gastos/socios', { method: 'GET', headers: signedIn('oscar') });
  assert.deepEqual(res.body, { socios: ['lalo', 'oscar'] });
});

test('a page loaded before the choice existed still files the way it did', async () => {
  const old = { propiedad: 'usera', concepto_mcf: 'Mantenimiento de Maquinaria y Equipo (I)', importe_total: 10 };
  const admin = await call('gastos/create', { headers: signedIn('lalo'), body: { ...old, mcf_user: 'lalo' } });
  assert.equal((await saved(admin.body.id)).user_name, 'lalo');
  const reporte = await call('gastos/create', { headers: signedIn('lalo', { reports: true }), body: { ...old, mcf_user: 'admin' } });
  assert.equal((await saved(reporte.body.id)).user_name, 'admin');
});

test('the lookups behind the form open with one sign-in, and refuse anyone without it', async () => {
  const lookups = [
    ['gastos/resolve-cuenta', { concepto_mcf: 'Mantenimiento de Maquinaria y Equipo (I)', propiedad: 'usera' }],
    ['gastos/proveedores', { cuenta: 'I1' }],
    ['gastos/suggest', { cuenta: 'I1', field: 'razon_social' }],
    ['gastos/catalog', {}],
  ];
  for (const [name, query] of lookups) {
    assert.equal((await call(name, { method: 'GET', query })).statusCode, 401, name);
    const res = await call(name, { method: 'GET', query, headers: signedIn('lalo') });
    assert.equal(res.statusCode, 200, `${name}: ${JSON.stringify(res.body)}`);
  }
  const resolved = await call('gastos/resolve-cuenta', { method: 'GET', query: lookups[0][1], headers: signedIn('lalo') });
  assert.equal(resolved.body.cuenta, 'I1');
});
