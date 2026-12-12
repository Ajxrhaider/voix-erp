/**
 * Money formatting for every screen that shows an amount.
 *
 * Why this exists: the codebase had ~40 hand-written
 * `₦${value.toLocaleString()}` expressions, and they disagreed in three ways
 * that matter to a finance team:
 *
 *  1. A legacy/imported ledger row with a null or blank `gross_amount` threw a
 *     TypeError inside render and blanked the whole table (an "Error in render"
 *     boundary, not a bad cell).
 *  2. The naira sign `₦` (U+20A6) is missing from several Windows/mobile system
 *     fonts, so amounts printed as a lone "23,500.00" with no currency at all —
 *     ambiguous on a payment screen and worse on a printed invoice.
 *  3. Rounding, separators and decimals changed per page (`toLocaleString()`
 *     with no locale is whatever the browser happens to be set to).
 *
 * Every screen now formats through here, so a null amount renders as `0.00`
 * (a real value you can trust on a statement) and the currency is spelled
 * `NGN` — the ISO code, which every font has.
 */

/** ISO code rather than `₦`: it survives every installed font. */
export const CURRENCY_CODE = 'NGN';

/**
 * Coerce anything the API (or a legacy spreadsheet import) might hand us into a
 * finite number. Strings such as "1,250.75" and " 12 " are accepted because
 * imported CSV cells carry both; anything unusable becomes 0.
 */
export function toAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'bigint') return Number(value);
  // Strip the thousands separators and the currency symbols a pasted cell may
  // still carry, before asking Number() to interpret it.
  const cleaned = String(value ?? '').replace(/[\s,]/g, '').replace(/^(NGN|₦|\$|€|£)/i, '');
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Format a naira amount for display.
 *
 * @param {unknown} value        Amount in naira (not kobo).
 * @param {object}  [options]
 * @param {boolean} [options.symbol=true]  Prefix with `NGN `.
 * @param {number}  [options.minimumFractionDigits=2]
 * @param {number}  [options.maximumFractionDigits=2]
 * @param {boolean} [options.compact=false] Shorten large values (₦3.6m style)
 *                                          as `3.6m`, for tight chart labels.
 * @returns {string} e.g. "NGN 23,500.00"
 */
export function formatMoney(value, options = {}) {
  const {
    symbol = true,
    // A caller may ask for whole naira (`maximumFractionDigits: 0`) and leave the
    // default minimum alone; Intl throws a RangeError for min > max, which
    // previously took the whole accounting page down. Clamp instead.
    minimumFractionDigits = 2,
    maximumFractionDigits: requestedMaximum = 2,
    compact = false
  } = options;
  const maximumFractionDigits = Math.max(0, requestedMaximum);
  const clampedMinimum = Math.min(Math.max(0, minimumFractionDigits), maximumFractionDigits);
  const amount = toAmount(value);

  if (compact) {
    const magnitude = Math.abs(amount);
    const sign = amount < 0 ? '-' : '';
    const scaled = magnitude >= 1_000_000_000 ? `${(magnitude / 1_000_000_000).toFixed(1)}b`
      : magnitude >= 1_000_000 ? `${(magnitude / 1_000_000).toFixed(magnitude >= 10_000_000 ? 0 : 1)}m`
        : magnitude >= 1_000 ? `${Math.round(magnitude / 1_000)}k`
          : String(Math.round(magnitude));
    return `${symbol ? `${CURRENCY_CODE} ` : ''}${sign}${scaled}`;
  }

  // `en-NG` puts a leading minus before the digits but after nothing else, so
  // format the absolute value and place the sign outside the currency code:
  // "-NGN 400.00", never the awkward "NGN -400.00".
  const formatted = Math.abs(amount).toLocaleString('en-NG', {
    minimumFractionDigits: clampedMinimum,
    maximumFractionDigits
  });
  return `${amount < 0 ? '-' : ''}${symbol ? `${CURRENCY_CODE} ` : ''}${formatted}`;
}

/**
 * Amount held in kobo (the API's storage unit for invoices, receipts and
 * requisitions). Kept separate so a caller can never pass kobo to
 * `formatMoney` and be out by a factor of 100.
 */
export function formatKoboAmount(amountKobo, options = {}) {
  return formatMoney(toAmount(amountKobo) / 100, options);
}

/** Currency-less amount, for a column already headed "(NGN)". */
export function formatAmount(value, options = {}) {
  return formatMoney(value, { ...options, symbol: false });
}
