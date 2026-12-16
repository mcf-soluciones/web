/**
 * Which months the accountant may see. An owner sets "Liberado hasta" (a 'YYYY-MM') in /reporte → Configuración: she
 * sees that month and every one before it, and every later month is "en progreso". One cut-off, not a set of months,
 * so no hole can open and her year-to-date figures always add up the months she can see.
 *
 * Each change is a row in accountant_release (scripts/schema-accountant-release.sql), and the newest row is the
 * current value. No row, or no table, means nothing is released: the rule fails closed.
 *
 * Every route she reaches (requireReader) applies it on the server. Owners are never limited.
 */

const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;

export const periodOf = (yyyy, mm) => `${yyyy}-${String(mm).padStart(2, '0')}`;

/** 'YYYY-MM' or null. */
export function parsePeriod(value) {
  const m = PERIOD.exec(String(value ?? ''));
  return m ? { yyyy: Number(m[1]), mm: Number(m[2]) } : null;
}

/** The month before 'YYYY-MM'. */
export function previousPeriod(period) {
  const p = parsePeriod(period);
  if (!p) return null;
  return p.mm === 1 ? periodOf(p.yyyy - 1, 12) : periodOf(p.yyyy, p.mm - 1);
}

/** This month in Madrid, as 'YYYY-MM'. */
export function currentPeriod(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit' }).formatToParts(now);
  return `${parts.find(p => p.type === 'year').value}-${parts.find(p => p.type === 'month').value}`;
}

/** The current setting with who set it and when, or null when nothing is released. */
export async function readRelease(db) {
  try {
    const r = await db.execute(`SELECT released_through, set_by, set_at FROM accountant_release ORDER BY id DESC LIMIT 1`);
    const row = r.rows[0];
    return row && parsePeriod(row.released_through) ? { released_through: row.released_through, set_by: row.set_by, set_at: row.set_at } : null;
  } catch (err) {
    if (/no such table/i.test(err.message)) return null;
    throw err;
  }
}

/**
 * What a reader may see: for an owner, everything; for the accountant, months through the cut-off.
 * { limited, through, released(yyyy, mm), hidden(yyyy) -> [mm...] }
 */
export async function readerMonths(db, reader) {
  if (reader?.role !== 'accountant') {
    return { limited: false, through: null, released: () => true, hidden: () => [] };
  }
  const through = (await readRelease(db))?.released_through ?? null;
  const released = (yyyy, mm) => !!through && periodOf(yyyy, mm) <= through;
  const hidden = yyyy => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].filter(mm => !released(yyyy, mm));
  return { limited: true, through, released, hidden };
}

/** The answer for a month she can't see yet. The page shows a generic "en progreso" view and nothing else. */
export function inProgress(yyyy, mm) {
  return { en_progreso: true, period: { yyyy, mm } };
}

/**
 * Blanks the given months in a year P&L, in place: every `*by_month` map anywhere in it (money to 0, margins to null),
 * and the preliminary markers. Year-to-date values need no change: she only gets the P&L of a released month, and
 * every hidden month comes after it, past what its year-to-date adds up.
 */
export function blankMonths(year, months) {
  if (!months.length) return year;
  const walk = node => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key.endsWith('by_month') && value && typeof value === 'object') {
        for (const mm of months) if (mm in value) value[mm] = key.startsWith('margin_pct') ? null : 0;
      } else walk(value);
    }
  };
  walk(year);
  if (Array.isArray(year.preliminary_months)) year.preliminary_months = year.preliminary_months.filter(mm => !months.includes(mm));
  if (year.preliminary_max_day) for (const mm of months) delete year.preliminary_max_day[mm];
  year.hidden_months = months;
  return year;
}
