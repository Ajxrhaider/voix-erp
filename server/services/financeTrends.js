/**
 * Finance trends
 *
 * Month-by-month income/expense trend built from the accounting ledger. Month
 * buckets use the stored ledger entry date (YYYY-MM-DD) so the report matches
 * what accounting staff see in the Income Day Book. The window always ends on
 * the requested month, so a quiet month is never silently dropped: each month
 * in the range is returned once, even when it has no transactions.
 */
const MAX_TREND_MONTHS = 24;
const MIN_TREND_MONTHS = 3;

function validIsoMonth(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isSafeInteger(year) || year < 2000 || year > 2999) return null;
  if (!Number.isSafeInteger(month) || month < 1 || month > 12) return null;
  return `${match[1]}-${match[2]}`;
}

export function shiftIsoMonth(isoMonth, delta) {
  const normalized = validIsoMonth(isoMonth);
  if (!normalized || !Number.isSafeInteger(delta)) return null;
  const [year, month] = normalized.split('-').map(Number);
  const zeroBased = year * 12 + (month - 1) + delta;
  const shiftedYear = Math.floor(zeroBased / 12);
  const shiftedMonth = (zeroBased % 12 + 12) % 12 + 1;
  if (shiftedYear < 2000 || shiftedYear > 2999) return null;
  return `${String(shiftedYear).padStart(4, '0')}-${String(shiftedMonth).padStart(2, '0')}`;
}

export function clampTrendMonthCount(value, fallback = 6) {
  const parsed = Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
  return Math.min(Math.max(parsed, MIN_TREND_MONTHS), MAX_TREND_MONTHS);
}

// Rounds to whole naira for reporting; ledger amounts are stored as decimals of
// the naira with at most two fractional digits, so this cannot lose a kobo that
// the reports display separately.
function wholeNaira(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount) : 0;
}

export function buildMonthlyTrend(rows, { endMonth, months }) {
  const firstMonth = shiftIsoMonth(endMonth, -(months - 1));
  if (!firstMonth) throw new Error('endMonth must be a valid YYYY-MM month.');

  const buckets = new Map();
  for (let index = 0; index < months; index += 1) {
    const month = shiftIsoMonth(firstMonth, index);
    buckets.set(month, {
      month,
      income_total: 0,
      expense_total: 0,
      income_count: 0,
      expense_count: 0
    });
  }

  for (const row of Array.isArray(rows) ? rows : []) {
    // Only shape what the chart needs; unexpected types are ignored rather than
    // being coerced into a misleading financial total.
    if (row?.type !== 'Income' && row?.type !== 'Expense') continue;
    const month = String(row.entry_date || '').slice(0, 7);
    const bucket = buckets.get(month);
    if (!bucket) continue;
    const amount = Number(row.gross_amount);
    if (!Number.isFinite(amount) || amount < 0) continue;
    if (row.type === 'Income') {
      bucket.income_total += amount;
      bucket.income_count += 1;
    } else {
      bucket.expense_total += amount;
      bucket.expense_count += 1;
    }
  }

  const monthsOut = [...buckets.values()].map((bucket) => {
    const income = wholeNaira(bucket.income_total);
    const expense = wholeNaira(bucket.expense_total);
    return {
      month: bucket.month,
      income_total: income,
      expense_total: expense,
      net_total: income - expense,
      transaction_count: bucket.income_count + bucket.expense_count
    };
  });

  const totals = monthsOut.reduce((accumulator, entry) => ({
    income_total: accumulator.income_total + entry.income_total,
    expense_total: accumulator.expense_total + entry.expense_total,
    net_total: accumulator.net_total + entry.net_total,
    transaction_count: accumulator.transaction_count + entry.transaction_count
  }), { income_total: 0, expense_total: 0, net_total: 0, transaction_count: 0 });

  const bestMonth = monthsOut.reduce((best, entry) => (!best || entry.income_total > best.income_total ? entry : best), null);

  return {
    from_month: monthsOut[0]?.month ?? null,
    to_month: monthsOut.at(-1)?.month ?? null,
    months: monthsOut,
    totals,
    // Only name a "best month" when it actually carries income, so an empty
    // ledger is not reported as if one month performed well.
    best_income_month: bestMonth && bestMonth.income_total > 0 ? bestMonth.month : null
  };
}
