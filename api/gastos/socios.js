import turso from '../_lib/turso.js';
import { requireOwner } from '../_lib/web-auth.js';

/**
 * GET /api/gastos/socios -> { socios: ['adrian', 'lalo', 'oscar'] }
 *
 * The partners a gasto can say paid it out of pocket: the owners with a PIN in kiosk_users. Both gasto forms list
 * them under "¿Quién lo pagó?", and /api/gastos/create accepts only these names (or 'empresa').
 * Any signed-in owner, like the other lookups behind the form.
 */
export default async function handler(req, res) {
  if (req.method !== 'OPTIONS' && !requireOwner(req, res)) return;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const r = await turso.execute({ sql: `SELECT mcf_user FROM kiosk_users WHERE role = 'owner' ORDER BY mcf_user`, args: [] });
    return res.status(200).json({ socios: r.rows.map(row => row.mcf_user) });
  } catch (err) {
    console.error('gastos/socios error:', err);
    return res.status(500).json({ error: err.message });
  }
}
