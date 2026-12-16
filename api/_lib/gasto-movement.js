import { esMexico } from './sucursales.js';

/**
 * A gasto's `movements` row: what puts it in Hub balances and in the balance sheet's cash.
 *
 * `gastos.movement_id` links the two:
 *   - a positive id: the gasto's own movement, kept in step by `syncMovement`;
 *   - 0: the gasto has no movement on purpose (nobody paid it, or it is Mexico's);
 *   - NULL: not known. Rows from before the link whose movement could not be matched for certain
 *     (the Notion migration, the old forms). They are left alone, since writing a movement for one
 *     could count it twice.
 *
 * A gasto has a movement when it has a payer (`user_name`) and is not a Mexican store's, the same
 * rule `gastos/create` has always used.
 */

export const wantsMovement = g => Boolean(g.user_name) && !esMexico(g.propiedad);

const amountOf = g => Number(g.importe_total ?? g.gasto) || 0;

async function readGasto(db, id) {
  const rs = await db.execute({
    sql: `SELECT id, user_name, importe_total, gasto, propiedad, fecha, concepto_text, concepto_mcf,
                 concepto_proveedor, currency, is_fiscal, es_inversion, movement_id
          FROM gastos WHERE id = ?`,
    args: [id],
  });
  return rs.rows[0] || null;
}

/**
 * Writes the movement of a gasto that has none yet, and links it. Used for a new gasto (create,
 * duplicate) and when an edit gives a payer to a gasto that had none. Returns the movement id, or
 * null when the gasto should have none (then movement_id is set to 0).
 */
export async function addMovement(db, gastoId, { registradoPor = null, icon = '💸', description = null } = {}) {
  const g = await readGasto(db, gastoId);
  if (!g) return null;
  if (!wantsMovement(g)) {
    await db.execute({ sql: 'UPDATE gastos SET movement_id = 0 WHERE id = ?', args: [gastoId] });
    return null;
  }
  const euros = amountOf(g);
  const text = description ?? [
    `Concepto: ${g.concepto_proveedor || g.concepto_mcf || '-'}`,
    `Importe: ${euros} ${g.currency || 'EUR'}`,
    `Fiscal: ${Number(g.is_fiscal) ? 'Si' : 'No'}`,
    `Inversion: ${g.es_inversion || 'No'}`,
    ...(registradoPor ? [`Registrado por: ${registradoPor}`] : []),
  ].join('\n');
  const mov = await db.execute({
    sql: `INSERT INTO movements (movement, type, account, euros, propiedad, mcf_user, date_real, description, icon)
          VALUES (?, 'gasto', 'cash', ?, ?, ?, ?, ?, ?)`,
    args: [g.concepto_text, euros, g.propiedad, g.user_name, g.fecha || new Date().toISOString().slice(0, 10), text, icon],
  });
  const movementId = Number(mov.lastInsertRowid);
  await db.execute({ sql: 'UPDATE gastos SET movement_id = ? WHERE id = ?', args: [movementId, gastoId] });
  return movementId;
}

/** The gasto fields its movement copies. An edit to any of them calls syncMovement. */
export const MOVEMENT_FIELDS = ['user_name', 'importe_total', 'fecha', 'propiedad'];

/**
 * After a gasto changed, makes its movement match: who paid, amount, date and store. Removes the
 * movement when the gasto no longer should have one, and adds it when it now should. Returns what
 * it did: 'updated', 'added', 'removed', 'none' or 'unlinked' (movement_id NULL: left alone).
 */
export async function syncMovement(db, gastoId, opts = {}) {
  const g = await readGasto(db, gastoId);
  if (!g || g.movement_id == null) return 'unlinked';
  const linked = Number(g.movement_id);
  if (linked > 0) {
    if (!wantsMovement(g)) {
      await db.execute({ sql: 'DELETE FROM movements WHERE id = ?', args: [linked] });
      await db.execute({ sql: 'UPDATE gastos SET movement_id = 0 WHERE id = ?', args: [gastoId] });
      return 'removed';
    }
    const rs = await db.execute({
      sql: `UPDATE movements SET mcf_user = ?, euros = ?, propiedad = ?, date_real = COALESCE(?, date_real) WHERE id = ?`,
      args: [g.user_name, amountOf(g), g.propiedad, g.fecha, linked],
    });
    if (Number(rs.rowsAffected) > 0) return 'updated';
    // The movement was deleted by hand: write it again.
  }
  return (await addMovement(db, gastoId, opts)) ? 'added' : 'none';
}

/** Before a gasto is deleted: removes its movement, so its payer's balance goes back. */
export async function removeMovementOf(db, gastoId) {
  const g = await readGasto(db, gastoId);
  if (g && Number(g.movement_id) > 0) {
    await db.execute({ sql: 'DELETE FROM movements WHERE id = ?', args: [Number(g.movement_id)] });
  }
}
