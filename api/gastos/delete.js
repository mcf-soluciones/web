import { requireReports } from '../_lib/web-auth.js';
import turso from '../_lib/turso.js';
import { removeMovementOf } from '../_lib/gasto-movement.js';

/**
 * DELETE /api/gastos/delete?id=123   (also accepts POST { id })
 *
 * Hard-deletes a single gasto row. Low-volume table, no soft delete.
 * Does NOT touch the Drive-hosted factura file (kept for audit).
 * Removes the gasto's own movements row too (gastos.movement_id), so its payer's Hub balance goes
 *   back. A gasto with no linked movement (movement_id NULL, older rows) leaves the ledger alone.
 */
export default async function handler(req, res) {
  if (!requireReports(req, res)) return;
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'DELETE' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const id = toInt(req.query.id ?? req.body?.id);
    if (!id) return res.status(400).json({ error: 'id is required' });

    await removeMovementOf(turso, id);
    const rs = await turso.execute({
      sql: `DELETE FROM gastos WHERE id = ?`,
      args: [id],
    });

    return res.status(200).json({
      success: true,
      id,
      rows_deleted: Number(rs.rowsAffected) || 0,
    });
  } catch (err) {
    console.error('gastos/delete error:', err);
    return res.status(500).json({ error: err.message });
  }
}

function toInt(v) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; }
function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'DELETE, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
