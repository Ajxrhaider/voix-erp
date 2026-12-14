/**
 * Number to words (shared)
 *
 * Nigerian cash requisitions and cheque-style documents are conventionally
 * written twice: once in figures, and once in words, so a stray zero cannot turn
 * five thousand into fifty thousand. The field teams currently write the words
 * by hand on Form C, which is where the money mistakes come from.
 *
 * This module is the single implementation used by both the printable form (in
 * the browser) and the API (when it stores a signed copy), so the two can never
 * word the same amount differently.
 *
 * Conventions used here are the British/Nigerian ones for naira:
 *   8,000        -> "Eight Thousand Naira Only"
 *   21,500       -> "Twenty-One Thousand, Five Hundred Naira Only"
 *   12,345.67    -> "... Naira, Sixty-Seven Kobo Only"
 *   1,000,000    -> "One Million Naira Only"
 *   100,000,000  -> "One Hundred Million Naira Only"
 *   1,000,000,000 -> "One Billion Naira Only"
 *
 * Words are capitalised in title case because the form is filled in by hand in
 * block capitals, and "AND" is emitted only where the conventional reading
 * needs it (between hundreds and the remainder), never as a separate token.
 */

const ONES = [
  'Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen'
];

const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

/** 0–999 in words. Returns '' for zero so callers can skip empty groups. */
function underOneThousand(value) {
  const number = Math.trunc(value);
  if (number <= 0) return '';
  const parts = [];
  const hundreds = Math.floor(number / 100);
  const remainder = number % 100;
  if (hundreds > 0) parts.push(`${ONES[hundreds]} Hundred`);
  if (remainder > 0) {
    if (remainder < 20) {
      parts.push(ONES[remainder]);
    } else {
      const tens = Math.floor(remainder / 10);
      const unit = remainder % 10;
      parts.push(unit > 0 ? `${TENS[tens]}-${ONES[unit]}` : TENS[tens]);
    }
  }
  return parts.join(' ');
}

/** Whole non-negative integer in words, using the short scale. */
export function integerToWords(value) {
  const number = Math.trunc(Number(value));
  if (!Number.isFinite(number)) throw new Error('Cannot write a non-finite number in words.');
  if (number < 0) throw new Error('Cannot write a negative number in words.');
  if (number === 0) return 'Zero';

  const scales = ['', 'Thousand', 'Million', 'Billion', 'Trillion'];
  const groups = [];
  let remaining = number;
  while (remaining > 0) {
    groups.push(remaining % 1000);
    remaining = Math.floor(remaining / 1000);
  }
  if (groups.length > scales.length) {
    throw new Error('Amount is too large to write in words.');
  }

  const parts = [];
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (group === 0) continue;
    const words = underOneThousand(group);
    parts.push(scales[index] ? `${words} ${scales[index]}` : words);
  }
  return parts.join(', ');
}

/**
 * Write a naira amount (in kobo, the storage unit used across the ledger) in
 * words, as it should appear on a requisition or cheque:
 * "Twenty-One Thousand, Five Hundred Naira, Fifty Kobo Only".
 */
export function koboToWords(kobo, { currency = 'Naira', subunit = 'Kobo' } = {}) {
  const total = Math.trunc(Number(kobo));
  if (!Number.isFinite(total)) throw new Error('Cannot write a non-finite amount in words.');
  if (total < 0) throw new Error('Cannot write a negative amount in words.');

  const whole = Math.floor(total / 100);
  const fraction = total % 100;
  const wholeWords = `${integerToWords(whole)} ${currency}`;
  if (fraction === 0) return `${wholeWords} Only`;
  // The subunit is named in full, in the singular, as it is read aloud: "50 Kobo".
  return `${wholeWords}, ${integerToWords(fraction)} ${subunit} Only`;
}

/**
 * Parse the money string a person types into a requisition form ("12,500.50",
 * "₦1 000", "0.99") into kobo. Returns `null` when the value is not a valid
 * positive amount, so callers can show one consistent error instead of
 * silently accepting "1,2,3" as 123.
 */
export function parseNairaToKobo(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : null;
  }
  // A misplaced separator ("1,2,3") is a typo, not eleven thousand kobo: only
  // thousands groupings are accepted, so the figures cannot silently change.
  if (/\d,\d{1,2}(?!\d)/.test(String(value ?? ''))) return null;
  // Order matters: strip the currency word first, then the symbol, then the
  // separators people type by habit ("₦1,000", "NGN 1 000").
  const cleaned = String(value ?? '')
    .replace(/^NGN\s*/i, '')
    .replace(/[₦\s,]/g, '')
    .trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, fraction = ''] = cleaned.split('.');
  const kobo = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(kobo) && kobo > 0 ? kobo : null;
}

/**
 * Format kobo for the form and the printed sheet: "12,500.50".
 *
 * `withSymbol` prefixes the ISO code `NGN ` rather than the naira sign `₦`:
 * the sign (U+20A6) is missing from several Windows/mobile system fonts, so a
 * printed requisition or invoice showed a bare number with no currency at all.
 * This keeps the shared helper aligned with `client/src/utils/money.js`.
 */
export function formatKobo(kobo, { withSymbol = false } = {}) {
  // A malformed value must print as zero, never as "NaN" on a signed form.
  const numeric = Number(kobo);
  const amount = (Number.isFinite(numeric) ? numeric : 0) / 100;
  const text = amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return withSymbol ? `NGN ${text}` : text;
}
