import { randomBytes } from 'crypto';
import { requireReports } from '../_lib/web-auth.js';
import turso from '../_lib/turso.js';
import { hashPin, noteSignIn } from '../_lib/kiosk-pin.js';
import { TERMS, loginOf, parseInvestor } from '../_lib/investors.js';

/**
 * POST /api/investors/save   Owners only.
 *   { name, amount, received_on }        adds an investor and answers with their password
 *   { id, name, amount, received_on }    changes one
 *   { id, new_password: true }          replaces their password and answers with the new one
 *
 * A password is generated here, returned once and stored only as a hash. The investors together can't go over the
 * round, because the 10% of net income is shared out over exactly that much.
 */
export default async function handler(req, res) {
  const user = requireReports(req, res);
  if (!user) return;
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');

  try {
    const id = req.body?.id == null ? null : Number(req.body.id);
    if (id !== null) {
      const known = (await turso.execute({ sql: `SELECT 1 FROM investors WHERE id = ?`, args: [id] })).rows[0];
      if (!known) return res.status(404).json({ error: 'No existe ese inversor.' });
    }

    if (id !== null && req.body.new_password === true) {
      const password = await setPassword(id);
      await noteSignIn(turso, user, `web.investor_password:${id}`);
      return res.status(200).json({ ok: true, id, password });
    }

    const investor = parseInvestor(req.body);
    if (investor.error) return res.status(400).json({ error: investor.error });
    const others = Number((await turso.execute({ sql: `SELECT COALESCE(SUM(amount), 0) AS total FROM investors WHERE id IS NOT ?`, args: [id] })).rows[0].total);
    if (others + investor.amount > TERMS.round) {
      const left = Math.max(0, TERMS.round - others).toLocaleString('es-ES');
      return res.status(400).json({ error: `La ronda es de ${TERMS.round.toLocaleString('es-ES')} €: quedan ${left} € por asignar.` });
    }

    const { name, amount, received_on } = investor;
    if (id !== null) {
      await turso.execute({
        sql: `UPDATE investors SET name = ?, amount = ?, received_on = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
        args: [name, amount, received_on, user, id],
      });
      await noteSignIn(turso, user, `web.investor_changed:${id}`);
      return res.status(200).json({ ok: true, id });
    }
    const created = await turso.execute({
      sql: `INSERT INTO investors (name, amount, received_on, updated_by) VALUES (?, ?, ?, ?)`,
      args: [name, amount, received_on, user],
    });
    const newId = Number(created.lastInsertRowid);
    const password = await setPassword(newId);
    await noteSignIn(turso, user, `web.investor_added:${newId}`);
    return res.status(200).json({ ok: true, id: newId, password });
  } catch (err) {
    console.error('investors/save error:', err);
    return res.status(500).json({ error: err.message });
  }
}

async function setPassword(id) {
  const password = randomBytes(12).toString('base64url');
  const { pin_salt, pin_hash, pin_iterations } = hashPin(password);
  await turso.execute({
    sql: `INSERT INTO kiosk_users (mcf_user, role, pin_salt, pin_hash, pin_iterations) VALUES (?, 'investor', ?, ?, ?)
          ON CONFLICT(mcf_user) DO UPDATE SET pin_salt = excluded.pin_salt, pin_hash = excluded.pin_hash,
            pin_iterations = excluded.pin_iterations, updated_at = datetime('now')`,
    args: [loginOf(id), pin_salt, pin_hash, pin_iterations],
  });
  return password;
}
