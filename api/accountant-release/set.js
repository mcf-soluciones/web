import { requireReports } from '../_lib/web-auth.js';
import turso from '../_lib/turso.js';
import { currentPeriod, parsePeriod, readRelease } from '../_lib/accountant-release.js';

/**
 * POST /api/accountant-release/set   body: { released_through: 'YYYY-MM' }
 *
 * Sets how far the accountant may see: that month and every one before it. Releasing a month releases every earlier
 * one too, and taking one back hides every later one too, because there is one cut-off. Owners only. Each change is a
 * new row, so the table keeps who moved it and when. A month that hasn't started yet can't be released.
 */
export default async function handler(req, res) {
  const user = requireReports(req, res);
  if (!user) return;
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const through = String(req.body?.released_through ?? '').trim();
    if (!parsePeriod(through)) return res.status(400).json({ error: 'Mes no válido (AAAA-MM).' });
    if (through > currentPeriod()) return res.status(400).json({ error: 'No se puede liberar un mes que aún no ha empezado.' });

    const before = await readRelease(turso);
    if (before?.released_through !== through) {
      await turso.execute({ sql: `INSERT INTO accountant_release (released_through, set_by) VALUES (?, ?)`, args: [through, user] });
    }
    return res.status(200).json({ ok: true, released_through: through, previous: before?.released_through ?? null });
  } catch (err) {
    console.error('accountant-release/set error:', err);
    return res.status(500).json({ error: err.message });
  }
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
