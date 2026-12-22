import { requireInvestorPage } from '../_lib/web-auth.js';
import turso from '../_lib/turso.js';
import { parsePeriod, readRelease } from '../_lib/accountant-release.js';
import { TERMS, idOf, loanSchedule, todayInMadrid, yearInterest } from '../_lib/investors.js';
import { netIncomeThrough } from '../reports/pnl.js';

/**
 * GET /api/investors/me        the signed-in investor's loan
 * GET /api/investors/me?id=3   the same page for an owner with Reportes open (an investor's ?id= is ignored)
 *
 * Net income is the P&L's "Neto" with Mexico included, through the last month released in /reporte → Configuración ("Liberado hasta"), so
 * nobody sees a month that is still being entered. A year not finished is taken to its end at the pace so far
 * (year to date ÷ months × 12), and later years at that same pace. A finished year uses its own net income.
 *
 * Response: { preview, investor, terms, today, income, owed, repaid, next, rows }
 *   income: { year, through_mm, ytd, annualized, year_to_date } or null when no month is released. year_to_date is what
 *   the net income already made would pay on its own, on the next payment's outstanding capital.
 */
export default async function handler(req, res) {
  const viewer = requireInvestorPage(req, res);
  if (!viewer) return;
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');

  try {
    const id = viewer.role === 'owner' ? Number(req.query?.id) : idOf(viewer.user);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Falta el inversor.' });
    const investor = (await turso.execute({ sql: `SELECT id, name, amount, received_on FROM investors WHERE id = ?`, args: [id] })).rows[0];
    if (!investor) {
      // Removed by an owner while their session was open: the same answer as no session.
      if (viewer.role === 'investor') return res.status(401).json({ error: 'Este acceso ya no está activo.' });
      return res.status(404).json({ error: 'No existe ese inversor.' });
    }

    const amount = Number(investor.amount);
    const receivedOn = investor.received_on;
    const firstYear = Number(receivedOn.slice(0, 4));
    const through = parsePeriod((await readRelease(turso))?.released_through);

    const finished = new Map();
    let income = null;
    if (through) {
      const ytd = await netIncomeThrough(through.yyyy, through.mm);
      income = { year: through.yyyy, through_mm: through.mm, ytd, annualized: (ytd / through.mm) * 12 };
      const lastYear = firstYear + TERMS.repayment.length - 1;
      for (let y = firstYear; y <= Math.min(through.yyyy - 1, lastYear); y++) finished.set(y, await netIncomeThrough(y, 12));
    }
    const netIncomeOf = year => {
      if (!income) return null;
      if (finished.has(year)) return { amount: finished.get(year), final: true };
      return { amount: income.annualized, final: year === income.year && income.through_mm === 12 };
    };

    const today = todayInMadrid();
    const { rows, repaid, owed, next } = loanSchedule({ amount, receivedOn, netIncomeOf, today });
    if (income) income.year_to_date = next ? yearInterest({ amount, outstanding: next.outstanding, netIncome: income.ytd, part: next.part }) : null;

    return res.status(200).json({
      preview: viewer.role === 'owner',
      investor: { name: investor.name, amount, received_on: receivedOn },
      terms: TERMS,
      today,
      income,
      owed, repaid, next, rows,
    });
  } catch (err) {
    console.error('investors/me error:', err);
    return res.status(500).json({ error: 'No se pudieron cargar los datos' });
  }
}
