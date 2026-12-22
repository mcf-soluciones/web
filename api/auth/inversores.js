import turso from '../_lib/turso.js';
import { checkInvestorPassword, noteSignIn } from '../_lib/kiosk-pin.js';
import { signInInvestor, signOut } from '../_lib/web-auth.js';

/**
 * An investor's sign-in at /inversores. Owners create the password in /reporte → Configuración; it is hashed in
 * kiosk_users with role 'investor', which no other sign-in reads.
 *
 * POST { password }: sign in. DELETE: sign out.
 *
 * The cookie opens only GET /api/investors/me, which answers with that investor's own loan.
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'DELETE') {
    signOut(req, res);
    return res.status(200).json({ ok: true });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const check = await checkInvestorPassword(turso, req.body?.password);
    if (check.locked) return res.status(429).json({ error: 'Demasiados intentos. Espere unos minutos.' });
    if (!check.ok) {
      await noteSignIn(turso, null, 'web.investor_wrong_password');
      return res.status(401).json({ error: 'Contraseña incorrecta' });
    }
    signInInvestor(req, res, check.user);
    await noteSignIn(turso, check.user, 'web.investor_signin');
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('auth/inversores error:', err);
    return res.status(500).json({ error: 'No se pudo comprobar la contraseña' });
  }
}
