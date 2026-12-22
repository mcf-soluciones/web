/**
 * The investors' participating loan: who lent what, and what each one is owed. Shown at /inversores.
 *
 * Terms, from the investment proposal (December 2026) with the rates adjusted to 8% and 13.5%:
 *   - Each year an investor earns the greater of 8% guaranteed and their pro rata part of 10% of MCF's net income,
 *     capped at 13.5%. The guarantee and the cap apply to the capital outstanding when the payment falls due.
 *   - The 10% belongs to the whole 250,000 € round, so 50,000 € earns 2% of net income whoever else has invested.
 *   - Everything is due on December 31. Interest every year, capital from the second: 0, 20, 20, 30, 30%.
 *   - The first year pays a full year's interest whatever day the money came in, as in the proposal's example.
 *
 * An investor's sign-in is a kiosk_users row with role 'investor' named `investor:<id>`, next to the row in `investors`
 * (scripts/schema-investors.sql) that says their name, amount and first year.
 */
export const TERMS = {
  guaranteed: 0.08,
  cap: 0.135,
  profitShare: 0.10,
  round: 250000,
  repayment: [0, 0.20, 0.20, 0.30, 0.30],
};

const cents = n => Math.round((n + Number.EPSILON) * 100) / 100;

export const loginOf = id => `investor:${id}`;

/** The investor's id from the name in their cookie, or null. */
export function idOf(login) {
  const m = /^investor:(\d+)$/.exec(String(login ?? ''));
  return m ? Number(m[1]) : null;
}

/** One year's interest on `outstanding`, for a year in which MCF made `netIncome` (null: not known, so only the limits). */
export function yearInterest({ amount, outstanding, netIncome }, terms = TERMS) {
  const min = cents(outstanding * terms.guaranteed);
  const max = cents(outstanding * terms.cap);
  if (netIncome == null) return { min, max, share: null, interest: null, rate: null };
  const share = cents(netIncome * terms.profitShare * (amount / terms.round));
  const interest = Math.min(max, Math.max(min, share));
  return { min, max, share, interest, rate: outstanding > 0 ? interest / outstanding : null };
}

/**
 * Every payment of one loan. netIncomeOf(yyyy) gives { amount, final } or null; `today` is 'YYYY-MM-DD'.
 * Capital counts as owed until its due date has gone by.
 */
export function loanSchedule({ amount, firstYear, netIncomeOf, today }, terms = TERMS) {
  let outstanding = amount;
  const rows = terms.repayment.map((part, i) => {
    const year = firstYear + i;
    const last = i === terms.repayment.length - 1;
    const capital = last ? outstanding : cents(amount * part);
    const income = netIncomeOf(year);
    const row = {
      year,
      due: `${year}-12-31`,
      past: today > `${year}-12-31`,
      outstanding,
      capital,
      ...yearInterest({ amount, outstanding, netIncome: income?.amount ?? null }, terms),
      final: income?.final ?? false,
    };
    row.total = row.interest == null ? null : cents(row.interest + capital);
    outstanding = cents(outstanding - capital);
    return row;
  });
  const repaid = cents(rows.filter(r => r.past).reduce((sum, r) => sum + r.capital, 0));
  return { rows, repaid, owed: cents(amount - repaid), next: rows.find(r => !r.past) ?? null };
}

/** Today in Madrid, as 'YYYY-MM-DD'. */
export function todayInMadrid(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** What an owner typed for an investor, checked: { name, amount, first_year }, or { error } to show them. */
export function parseInvestor(body) {
  const name = String(body?.name ?? '').trim();
  const amount = Number(body?.amount);
  const first_year = Number(body?.first_year);
  if (!name || name.length > 80) return { error: 'Escriba el nombre del inversor.' };
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'El importe tiene que ser mayor que cero.' };
  if (!Number.isInteger(first_year) || first_year < 2026 || first_year > 2100) return { error: 'El primer año no es válido.' };
  return { name, amount: cents(amount), first_year };
}
