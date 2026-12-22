import { requireReports } from '../_lib/web-auth.js';
import turso from '../_lib/turso.js';
import { noteSignIn } from '../_lib/kiosk-pin.js';
import { loginOf } from '../_lib/investors.js';

/** DELETE /api/investors/delete?id=   Removes an investor and their sign-in; an open session stops working at once. Owners only. */
export default async function handler(req, res) {
  const user = requireReports(req, res);
  if (!user) return;
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'DELETE') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const id = Number(req.query?.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Falta el inversor.' });
    const [removed] = await turso.batch([
      { sql: `DELETE FROM investors WHERE id = ?`, args: [id] },
      { sql: `DELETE FROM kiosk_users WHERE mcf_user = ? AND role = 'investor'`, args: [loginOf(id)] },
    ], 'write');
    if (!removed.rowsAffected) return res.status(404).json({ error: 'No existe ese inversor.' });
    await noteSignIn(turso, user, `web.investor_removed:${id}`);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('investors/delete error:', err);
    return res.status(500).json({ error: err.message });
  }
}
