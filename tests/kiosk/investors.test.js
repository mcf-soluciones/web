import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { signIn, signInAccountant, signInInvestor } from '../../api/_lib/web-auth.js';
import { TERMS, idOf, loanSchedule, loginOf, todayInMadrid, firstYearPart, yearInterest } from '../../api/_lib/investors.js';
import { checkAccountantPassword, checkPin } from '../../api/_lib/kiosk-pin.js';

// Set before any route loads its database client, so nothing here can reach production.
const dir = mkdtempSync(join(tmpdir(), 'investors-'));
const url = `file:${join(dir, 'investors.db').replace(/\\/g, '/')}`;
process.env.TURSO_DATABASE_URL = url;
process.env.TURSO_AUTH_TOKEN = '';
process.env.MCF_SESSION_SECRET = 'test-secret';

const API = fileURLToPath(new URL('../../api/', import.meta.url));
const db = createClient({ url });
const load = async name => (await import(pathToFileURL(join(API, `${name}.js`)).href)).default;
const applySchema = async (file, skip = () => false) => {
  const sql = readFileSync(new URL(`../../scripts/${file}`, import.meta.url), 'utf8');
  for (const stmt of sql.split(/;\s*\n/).map(s => s.replace(/--[^\n]*/g, '').trim()).filter(s => s && !skip(s))) await db.execute(stmt);
};

const TABLES = [
  `CREATE TABLE sales (id INTEGER PRIMARY KEY, type TEXT, account TEXT, euros REAL, mcf_user TEXT, date_real TEXT)`,
  `CREATE TABLE gastos (id INTEGER PRIMARY KEY, concepto_mcf TEXT, cuenta TEXT, gasto REAL, importe_iva REAL, importe_total REAL, categoria_gastos_mcf TEXT, es_inversion TEXT DEFAULT 'No', mm INTEGER, yyyy INTEGER, propiedad TEXT, loan_id INTEGER, loan_payment_interest REAL)`,
  `CREATE TABLE sales_detail (id INTEGER PRIMARY KEY, date TEXT, yyyy INTEGER, mm INTEGER, payment TEXT, euro REAL, company TEXT, property TEXT)`,
  `CREATE TABLE catalogo_cuentas (cuenta_mcf TEXT PRIMARY KEY, categoria_gastos_mcf TEXT, desc TEXT, tooltip TEXT, propiedad TEXT)`,
  `CREATE TABLE property_activation (property TEXT PRIMARY KEY, start_date TEXT, label TEXT, notes TEXT)`,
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
const cookieOf = res => ({ cookie: [res.headers['set-cookie']].flat().map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ') });
function cookieFor(signInFn) {
  const res = fakeRes();
  signInFn(res);
  return cookieOf(res);
}
const owner = () => cookieFor(res => signIn({ headers: {} }, res, 'lalo', { reports: true }));
const investor = id => cookieFor(res => signInInvestor({ headers: {} }, res, loginOf(id)));

async function call(name, { method = 'GET', query = {}, body, headers = owner() } = {}) {
  const res = fakeRes();
  await (await load(name))({ method, headers, query, body }, res);
  return res;
}
const save = body => call('investors/save', { method: 'POST', body });
const release = through => db.execute({ sql: `INSERT INTO accountant_release (released_through, set_by) VALUES (?, 'lalo')`, args: [through] });
const sale = (yyyy, mm, euro) => db.execute({
  sql: `INSERT INTO sales_detail (date, yyyy, mm, payment, euro, company, property) VALUES (?, ?, ?, 'EFECTIVO', ?, 'mcf', 'usera')`,
  args: [`${yyyy}-${String(mm).padStart(2, '0')}-05`, yyyy, mm, euro],
});

before(async () => {
  assert.ok(process.env.TURSO_DATABASE_URL.startsWith('file:'));
  for (const sql of TABLES) await db.execute(sql);
  await applySchema('schema-kiosk.sql', s => s.includes('sales_detail'));
  await applySchema('schema-investors.sql');
  await applySchema('schema-accountant-release.sql');
});
beforeEach(async () => {
  for (const t of ['investors', 'kiosk_users', 'kiosk_pin_guard', 'accountant_release', 'sales_detail']) await db.execute(`DELETE FROM ${t}`);
});

// ---------- The loan ----------

const byYear = profits => year => ({ amount: profits[year], final: true });
const summary = rows => rows.map(r => [r.outstanding, r.interest, r.capital]);

test('with the proposal\'s own rates, its worked example comes out exactly', () => {
  const proposal = { ...TERMS, guaranteed: 0.07, cap: 0.125 };
  const { rows } = loanSchedule({
    amount: 50000, receivedOn: '2001-01-01', today: '2000-01-01',
    netIncomeOf: byYear({ 2001: 150000, 2002: 170000, 2003: 190000, 2004: 200000, 2005: 200000 }),
  }, proposal);
  assert.deepEqual(summary(rows), [[50000, 3500, 0], [50000, 3500, 10000], [40000, 3800, 10000], [30000, 3750, 15000], [15000, 1875, 15000]]);

  // "Pago mínimo" and "Pago máximo" for 50,000 €.
  const total = netIncome => loanSchedule({ amount: 50000, receivedOn: '2001-01-01', today: '2000-01-01', netIncomeOf: () => ({ amount: netIncome }) }, proposal).rows.reduce((s, r) => s + r.total, 0);
  assert.equal(total(0), 62950);
  assert.equal(total(10_000_000), 73125);
});

test('at 8% and 13.5%, the same example', () => {
  const { rows } = loanSchedule({
    amount: 50000, receivedOn: '2027-01-01', today: '2026-12-22',
    netIncomeOf: byYear({ 2027: 150000, 2028: 170000, 2029: 190000, 2030: 200000, 2031: 200000 }),
  });
  assert.deepEqual(summary(rows), [[50000, 4000, 0], [50000, 4000, 10000], [40000, 3800, 10000], [30000, 4000, 15000], [15000, 2025, 15000]]);
  assert.deepEqual(rows.map(r => r.due), ['2027-12-31', '2028-12-31', '2029-12-31', '2030-12-31', '2031-12-31']);
});

test('the first year is prorated from the day the money came in, and only the first', () => {
  assert.deepEqual(firstYearPart('2027-01-01'), { days: 365, part: 1 });
  assert.deepEqual(firstYearPart('2027-12-31'), { days: 1, part: 1 / 365 });
  assert.equal(firstYearPart('2028-02-29').days, 307); // a leap year has 366
  const at = netIncome => loanSchedule({ amount: 50000, receivedOn: '2027-02-15', today: '2026-12-22', netIncomeOf: () => ({ amount: netIncome }) }).rows;
  // 320 of 365 days: 4,000 € guaranteed, 6,750 € cap, and 2% of 250,000 € in between.
  assert.deepEqual([at(0)[0].interest, at(250000)[0].interest, at(9e6)[0].interest], [3506.85, 4383.56, 5917.81]);
  assert.equal(at(0)[0].days, 320);
  assert.ok(Math.abs(at(0)[0].rate - 0.08) < 1e-6);
  assert.deepEqual([at(0)[1].interest, at(0)[1].capital, at(0)[1].days], [4000, 10000, null]);
});

test('a loss still pays the guarantee, and an unknown net income gives only the limits', () => {
  assert.equal(yearInterest({ amount: 50000, outstanding: 50000, netIncome: -20000 }).interest, 4000);
  assert.deepEqual(yearInterest({ amount: 50000, outstanding: 50000, netIncome: null }), { min: 4000, max: 6750, share: null, interest: null, rate: null });
});

test('the capital always adds up to the loan, and is owed until its December 31 has gone by', () => {
  const at = today => loanSchedule({ amount: 33333.33, receivedOn: '2027-01-01', today, netIncomeOf: () => null });
  assert.equal(Math.round(at('2026-12-22').rows.reduce((s, r) => s + r.capital, 0) * 100), 3333333);
  const fifty = today => loanSchedule({ amount: 50000, receivedOn: '2027-01-01', today, netIncomeOf: () => null });
  assert.equal(fifty('2028-01-01').owed, 50000);
  assert.equal(fifty('2028-12-31').owed, 50000);
  assert.equal(fifty('2028-12-31').next.year, 2028);
  assert.equal(fifty('2029-01-01').owed, 40000);
  assert.equal(fifty('2029-01-01').next.year, 2029);
  assert.equal(fifty('2032-01-01').owed, 0);
  assert.equal(fifty('2032-01-01').next, null);
});

// ---------- Configuring investors ----------

test('an owner adds an investor, who signs in with the password given once and sees only their own loan', async () => {
  const ana = await save({ name: 'Ana', amount: 50000, received_on: '2027-01-01' });
  const luis = await save({ name: 'Luis', amount: 100000, received_on: '2027-01-01' });
  assert.equal(ana.statusCode, 200);
  assert.ok(ana.body.password.length >= 16);
  const stored = (await db.execute(`SELECT * FROM kiosk_users WHERE mcf_user = '${loginOf(ana.body.id)}'`)).rows[0];
  assert.equal(stored.role, 'investor');
  assert.ok(!JSON.stringify(stored).includes(ana.body.password));
  assert.ok(!JSON.stringify((await call('investors/list')).body).includes('pin_'));

  const signedIn = await call('auth/inversores', { method: 'POST', body: { password: ana.body.password }, headers: {} });
  assert.equal(signedIn.statusCode, 200);
  // Asking for someone else's page still gives their own.
  const mine = await call('investors/me', { headers: cookieOf(signedIn), query: { id: String(luis.body.id) } });
  assert.equal(mine.body.investor.name, 'Ana');
  assert.equal(mine.body.owed, 50000);
  assert.equal(mine.body.preview, false);

  assert.equal((await call('auth/inversores', { method: 'POST', body: { password: 'nope' }, headers: {} })).statusCode, 401);
  const preview = await call('investors/me', { query: { id: String(luis.body.id) } });
  assert.equal(preview.body.investor.name, 'Luis');
  assert.equal(preview.body.preview, true);
  assert.equal((await call('investors/me')).statusCode, 400);
});

test('an investor\'s password opens no other sign-in', async () => {
  const { body } = await save({ name: 'Ana', amount: 50000, received_on: '2027-01-01' });
  assert.equal((await checkPin(db, body.password)).ok, false);
  assert.equal((await checkAccountantPassword(db, body.password)).ok, false);
});

test('a new password replaces the old one, and removing an investor ends their open session', async () => {
  const { body: { id, password } } = await save({ name: 'Ana', amount: 50000, received_on: '2027-01-01' });
  const renewed = await save({ id, new_password: true });
  assert.equal((await call('auth/inversores', { method: 'POST', body: { password }, headers: {} })).statusCode, 401);
  const session = cookieOf(await call('auth/inversores', { method: 'POST', body: { password: renewed.body.password }, headers: {} }));
  assert.equal((await call('investors/me', { headers: session })).statusCode, 200);

  assert.equal((await call('investors/delete', { method: 'DELETE', query: { id: String(id) } })).statusCode, 200);
  assert.equal((await call('investors/me', { headers: session })).statusCode, 401);
  assert.equal((await db.execute(`SELECT COUNT(*) AS n FROM kiosk_users`)).rows[0].n, 0);
  // Whoever comes next must not inherit that session.
  await save({ name: 'Luis', amount: 50000, received_on: '2027-01-01' });
  assert.equal((await call('investors/me', { headers: session })).statusCode, 401);
});

test('amounts are checked, and together never go over the round', async () => {
  for (const bad of [{ name: '', amount: 1, received_on: '2027-01-01' }, { name: 'A', amount: 0, received_on: '2027-01-01' }, { name: 'A', amount: 'x', received_on: '2027-01-01' }, { name: 'A', amount: 1, received_on: '2027-02-30' }]) {
    assert.equal((await save(bad)).statusCode, 400, JSON.stringify(bad));
  }
  const { body: { id } } = await save({ name: 'Ana', amount: 200000, received_on: '2027-01-01' });
  assert.equal((await save({ name: 'Luis', amount: 50001, received_on: '2027-01-01' })).statusCode, 400);
  // Changing one doesn't count its old amount.
  assert.equal((await save({ id, name: 'Ana', amount: 250000, received_on: '2027-01-01' })).statusCode, 200);
  assert.equal((await save({ id: 999, name: 'X', amount: 1, received_on: '2027-01-01' })).statusCode, 404);
});

// ---------- Expected return ----------

test('the expected return comes from the P&L\'s net income through the released month, taken to a full year', async () => {
  for (const mm of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) await sale(2026, mm, mm === 12 ? 99999 : 30000);
  const { body: { id } } = await save({ name: 'Ana', amount: 50000, received_on: '2027-01-01' });
  const headers = investor(id);

  // Nothing released: no net income at all, just the limits.
  const none = (await call('investors/me', { headers })).body;
  assert.equal(none.income, null);
  assert.equal(none.next.interest, null);

  await release('2026-11');
  const { body } = await call('investors/me', { headers });
  const pnl = (await call('reports/pnl', { query: { mm: '11', yyyy: '2026' } })).body;
  assert.equal(body.income.ytd, pnl.year.neto.ytd);
  assert.ok(Math.abs(body.income.annualized - pnl.year.neto.ytd / 11 * 12) < 0.001);
  assert.equal(body.next.share, Math.round(body.income.annualized * 0.02 * 100) / 100);
  assert.equal(body.next.year, 2027);
  assert.equal(body.next.final, false);
  // December isn't released, so its much larger sales show up nowhere.
  assert.ok(body.income.annualized < 30000 * 12);
});

test('net income adds Mexico, as the P&L does with its México toggle on', async () => {
  await sale(2026, 1, 10000);
  await db.execute(`INSERT INTO sales_detail (date, yyyy, mm, payment, euro, company, property) VALUES ('2026-01-05', 2026, 1, 'EFECTIVO', 5000, 'mcf_mx', 'monterrey')`);
  await release('2026-01');
  const { body: { id } } = await save({ name: 'Ana', amount: 50000, received_on: '2027-02-15' });
  const { income } = (await call('investors/me', { headers: investor(id) })).body;
  const neto = async mexico => (await call('reports/pnl', { query: { mm: '1', yyyy: '2026', mexico } })).body.year.neto.ytd;
  assert.equal(income.ytd, await neto('1'));
  assert.equal(income.ytd, await neto('0') + 5000);
});

test('a finished year pays on its own net income, not on the current pace', async () => {
  for (const mm of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) await sale(2026, mm, 40000);
  for (const mm of [1, 2]) await sale(2027, mm, 1000);
  await release('2027-02');
  const { body: { id } } = await save({ name: 'Ana', amount: 50000, received_on: '2026-01-01' });
  const { rows } = (await call('investors/me', { headers: investor(id) })).body;
  const y2026 = (await call('reports/pnl', { query: { mm: '12', yyyy: '2026' } })).body.year.neto.ytd;
  assert.equal(rows[0].final, true);
  assert.equal(rows[0].share, Math.round(y2026 * 0.02 * 100) / 100);
  assert.equal(rows[1].final, false);
  assert.equal(rows[1].interest, rows[1].min);
});

// ---------- Who gets in ----------

function allRoutes(folder = API) {
  return readdirSync(folder, { withFileTypes: true }).flatMap(e => {
    if (e.name === '_lib') return [];
    const path = join(folder, e.name);
    if (e.isDirectory()) return allRoutes(path);
    return e.name.endsWith('.js') ? [relative(API, path).replace(/\\/g, '/').replace(/\.js$/, '')] : [];
  });
}

test('an investor reaches only investors/me, and only an owner can configure', async () => {
  const headers = investor(1);
  // Open on purpose (web-auth.test.js), or, for facturas/generate, open by a known gap that isn't about investors.
  const open = name => /^(auth|kiosk|tickets)\//.test(name) || ['visitas', 'movimientos', 'facturas/generate', 'investors/me'].includes(name);
  for (const name of allRoutes().filter(n => !open(n))) {
    const refused = await call(name, { headers });
    // gastos/create checks the method first, so ask it the way it's used.
    const code = refused.statusCode === 405 ? (await call(name, { method: 'POST', headers, body: {} })).statusCode : refused.statusCode;
    assert.equal(code, 401, name);
  }
  assert.equal((await call('movimientos', { method: 'POST', headers, body: { type: 'deposito', euros: 50 } })).statusCode, 401);

  const accountant = cookieFor(res => signInAccountant({ headers: {} }, res, 'contadora'));
  const pinOnce = cookieFor(res => signIn({ headers: {} }, res, 'lalo'));
  for (const who of [{}, accountant, pinOnce]) {
    for (const [name, method] of [['investors/me', 'GET'], ['investors/list', 'GET'], ['investors/save', 'POST'], ['investors/delete', 'DELETE']]) {
      assert.equal((await call(name, { method, headers: who, body: {}, query: { id: '1' } })).statusCode, 401, name);
    }
  }
});

test('small helpers', () => {
  assert.equal(idOf('investor:12'), 12);
  for (const bad of ['lalo', 'investor:', 'investor:1x', null]) assert.equal(idOf(bad), null);
  assert.equal(todayInMadrid(new Date('2028-12-31T23:30:00Z')), '2029-01-01');
});
