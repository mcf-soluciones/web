import { requireReports } from '../_lib/web-auth.js';
import turso from '../_lib/turso.js';
import { currentPeriod } from '../_lib/accountant-release.js';

/**
 * GET /api/accountant-release/get
 *
 * For /reporte → Configuración: how far the accountant may see ("Liberado hasta"), and its recent changes.
 * Owners only. The accountant never reads this: the routes she uses apply it themselves (api/_lib/accountant-release.js).
 *
 * Response: { released_through: 'YYYY-MM' | null, set_by, set_at, current_period: 'YYYY-MM', history: [...] }
 */
export default async function handler(req, res) {
  if (!requireReports(req, res)) return;
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');

  try {
    let history = [];
    try {
      const r = await turso.execute(`SELECT released_through, set_by, set_at FROM accountant_release ORDER BY id DESC LIMIT 20`);
      history = r.rows;
    } catch (err) {
      if (!/no such table/i.test(err.message)) throw err;
    }
    const now = history[0] || {};
    return res.status(200).json({
      released_through: now.released_through ?? null,
      set_by: now.set_by ?? null,
      set_at: now.set_at ?? null,
      current_period: currentPeriod(),
      history,
    });
  } catch (err) {
    console.error('accountant-release/get error:', err);
    return res.status(500).json({ error: err.message });
  }
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
