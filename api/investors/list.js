import { requireReports } from '../_lib/web-auth.js';
import turso from '../_lib/turso.js';
import { TERMS } from '../_lib/investors.js';

/**
 * GET /api/investors/list
 *
 * For /reporte → Configuración → Inversores. Owners only.
 * Response: { rows: [{ id, name, amount, received_on, updated_by, updated_at }], round }
 */
export default async function handler(req, res) {
  if (!requireReports(req, res)) return;
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');

  try {
    const r = await turso.execute(`SELECT id, name, amount, received_on, updated_by, updated_at FROM investors ORDER BY name`);
    return res.status(200).json({ rows: r.rows, round: TERMS.round });
  } catch (err) {
    console.error('investors/list error:', err);
    return res.status(500).json({ error: err.message });
  }
}
