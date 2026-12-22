/**
 * The investors' participating loan: who lent what, and what each one is owed. Shown at /inversores.
 *
 * Terms, from the investment proposal (December 2026) with the rates adjusted to 8% and 13.5%:
 *   - Each year an investor earns the greater of 8% guaranteed and their pro rata part of 10% of MCF's net income,
 *     capped at 13.5%. The guarantee and the cap apply to the capital outstanding when the payment falls due.
 *   - The 10% belongs to the whole 250,000 € round, so 50,000 € earns 2% of net income whoever else has invested.
 *   - Everything is due on December 31. Interest every year, capital from the second: 0, 20, 20, 30, 30%.
 *   - The first year is the one the money came in, and pays only for the days MCF had it, that day and December 31
 *     included: the guarantee, the cap and the part of net income are all prorated.
 *   - Net income is Spain's and Mexico's together.
 *
 * An investor's sign-in is a kiosk_users row with role 'investor' named `investor:<id>`, next to the row in `investors`
 * (scripts/schema-investors.sql) that says their name, amount and the day their money came in.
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

/** The days from 'YYYY-MM-DD' to that year's end, both included, and the part of the year they are. */
export function firstYearPart(receivedOn) {
  const year = Number(receivedOn.slice(0, 4));
  const day = 24 * 60 * 60 * 1000;
  const newYear = Date.UTC(year + 1, 0, 1);
  const days = (newYear - Date.parse(`${receivedOn}T00:00:00Z`)) / day;
  return { days, part: days / ((newYear - Date.UTC(year, 0, 1)) / day) };
}

/**
 * One year's interest on `outstanding`, for a year in which MCF made `netIncome` (null: not known, so only the limits).
 * `part` is how much of the year the money was lent. `rate` is always per full year, so it stays between 8% and 13.5%.
 */
export function yearInterest({ amount, outstanding, netIncome, part = 1 }, terms = TERMS) {
  const min = cents(outstanding * terms.guaranteed * part);
  const max = cents(outstanding * terms.cap * part);
  if (netIncome == null) return { min, max, share: null, interest: null, rate: null };
  const share = cents(netIncome * terms.profitShare * (amount / terms.round) * part);
  const interest = Math.min(max, Math.max(min, share));
  return { min, max, share, interest, rate: outstanding > 0 ? interest / (outstanding * part) : null };
}

/**
 * Every payment of a loan whose money came in on `receivedOn` ('YYYY-MM-DD'). netIncomeOf(yyyy) gives { amount, final } or null; `today` is 'YYYY-MM-DD'.
 * Capital counts as owed until its due date has gone by.
 */
export function loanSchedule({ amount, receivedOn, netIncomeOf, today }, terms = TERMS) {
  const firstYear = Number(receivedOn.slice(0, 4));
  const first = firstYearPart(receivedOn);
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
      days: i === 0 && first.part < 1 ? first.days : null, // only when the year is prorated
      part: i === 0 ? first.part : 1,
      ...yearInterest({ amount, outstanding, netIncome: income?.amount ?? null, part: i === 0 ? first.part : 1 }, terms),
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

/** What an owner typed for an investor, checked: { name, amount, received_on }, or { error } to show them. */
export function parseInvestor(body) {
  const name = String(body?.name ?? '').trim();
  const amount = Number(body?.amount);
  const received_on = String(body?.received_on ?? '');
  if (!name || name.length > 80) return { error: 'Escriba el nombre del inversor.' };
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'El importe tiene que ser mayor que cero.' };
  if (!validDate(received_on)) return { error: 'La fecha de entrada del dinero no es válida.' };
  return { name, amount: cents(amount), received_on };
}

// A real day, from 2026 on: '2027-02-30' is not one.
function validDate(value) {
  if (!/^20(2[6-9]|[3-9]\d)-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
