/**
 * Applies scripts/schema-gastos-movement-link.sql to Turso, then links each gasto to its movement where the
 * match is certain: gastos/create and bank import write both rows in the same second, so a gasto is linked to
 * the one unlinked `gasto` movement written within 2 seconds of it with the same amount, when that movement
 * matches no other gasto. Everything else keeps movement_id NULL and is never touched by the sync.
 * Safe to re-run: the column is skipped once it exists, and only NULL rows are linked.
 *
 * Usage:
 *   node scripts/run-schema-gastos-movement-link.js            # apply and link
 *   node scripts/run-schema-gastos-movement-link.js --dry-run  # only count what would be linked
 */
require('dotenv').config();
const { createClient } = require('@libsql/client');
const fs = require('fs');
const path = require('path');

const turso = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});
const dryRun = process.argv.includes('--dry-run');

const PAIRS = `
  WITH c AS (
    SELECT g.id AS gasto_id, m.id AS movement_id
    FROM gastos g
    JOIN movements m
      ON m.type = 'gasto'
     AND ABS(m.euros - COALESCE(g.importe_total, g.gasto, 0)) < 0.01
     AND ABS(julianday(m.created_at) - julianday(g.created_at)) * 86400 <= 2
    WHERE g.movement_id IS NULL
      AND m.id NOT IN (SELECT movement_id FROM gastos WHERE movement_id > 0)
  )
  SELECT gasto_id, movement_id FROM c
  WHERE gasto_id IN (SELECT gasto_id FROM c GROUP BY gasto_id HAVING COUNT(*) = 1)
    AND movement_id IN (SELECT movement_id FROM c GROUP BY movement_id HAVING COUNT(*) = 1)`;

async function main() {
  const cols = await turso.execute('PRAGMA table_info(gastos)');
  if (cols.rows.some(c => c.name === 'movement_id')) {
    console.log('SKIP gastos.movement_id already exists');
  } else if (dryRun) {
    console.log('Dry run: the column does not exist yet, so nothing can be counted.');
    return;
  } else {
    const sql = fs.readFileSync(path.join(__dirname, 'schema-gastos-movement-link.sql'), 'utf8')
      .replace(/--[^\n]*/g, '').trim().replace(/;$/, '');
    await turso.execute(sql);
    console.log('OK   gastos.movement_id added');
  }

  const pairs = (await turso.execute(PAIRS)).rows;
  console.log(`${pairs.length} gasto(s) matched to their movement`);
  if (dryRun || pairs.length === 0) return;
  await turso.batch(pairs.map(p => ({
    sql: 'UPDATE gastos SET movement_id = ? WHERE id = ? AND movement_id IS NULL',
    args: [p.movement_id, p.gasto_id],
  })), 'write');
  const left = await turso.execute('SELECT COUNT(*) AS n FROM gastos WHERE movement_id IS NULL');
  console.log(`OK   linked; ${left.rows[0].n} gasto(s) left unlinked`);
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
