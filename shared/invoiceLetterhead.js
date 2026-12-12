/**
 * Invoice letterhead (shared)
 *
 * Normalises the company details that are printed at the top of every invoice,
 * receipt and statement PDF.
 *
 * Why this exists: those details come from `COMPANY_NAME`, `COMPANY_ADDRESS`,
 * `COMPANY_EMAIL` and `COMPANY_TAX_ID`, which are free-form environment
 * variables — and in practice they are copied out of a spreadsheet cell, a
 * Word letterhead, or a mail signature. That input routinely carries things a
 * PDF cannot print safely:
 *
 * - spreadsheet error values that were pasted instead of a cell reference
 *   (`#VALUE!`, `#REF!`, `#N/A`), which end up as the first line of a customer
 *   invoice;
 * - "N/A" or "-" placeholders that read as missing data but still print;
 * - emoji and other astral-plane characters that the built-in PDF fonts cannot
 *   encode, which turn into black boxes or crash the generator;
 * - control characters and unprintable whitespace;
 * - a multi-line address that needs separate lines, not one run-on string.
 *
 * The parser is deliberately conservative: it drops what it cannot print and
 * keeps the rest, so a bad environment variable degrades into a shorter
 * letterhead instead of a broken document.
 */

/**
 * Values a spreadsheet or a person leaves behind when a cell is empty or
 * broken. Compared case-insensitively after trimming and collapsing spaces.
 */
const NON_VALUES = new Set([
  '#VALUE!', '#REF!', '#N/A', '#NAME?', '#DIV/0!', '#NULL!', '#NUM!', '#SPILL!',
  '#CALC!', '#GETTING_DATA', '#FIELD!', '#BLOCKED!', '#UNKNOWN!', '#CONNECT!',
  '#BUSY!', '#PYTHON!', '#DATA!',
  'N/A', 'NA', 'N.A.', 'NIL', 'NONE', 'NULL', 'UNDEFINED', '-', '--', '---', 'TBD'
]);

/** Emoji, pictographs, dingbats and anything outside the Basic Multilingual Plane. */
const UNPRINTABLE_PDF_CHARACTERS = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{2B00}-\u{2BFF}]/gu;
/** C0/C1 control characters except tab/newline, which we handle separately. */
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/**
 * Make a single string safe to print in a PDF.
 *
 * `maxLength` truncates with an ellipsis: a 4,000-character mail signature must
 * not push the invoice line items off the page.
 */
export function sanitizePdfText(value, { maxLength = 200, fallback = '' } = {}) {
  if (value === null || value === undefined) return fallback;
  let text = String(value);
  // Normalise the smart quotes and dashes that arrive from Word documents;
  // the built-in Helvetica encoding handles their ASCII equivalents.
  text = text
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2026]/g, '...')
    .replace(/\u00A0/g, ' ');
  text = text.replace(UNPRINTABLE_PDF_CHARACTERS, '').replace(CONTROL_CHARACTERS, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return fallback;
  // A bare spreadsheet error or placeholder is not information.
  if (NON_VALUES.has(text.toUpperCase())) return fallback;
  return text.length > maxLength ? `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…` : text;
}

/**
 * Turn a free-form address into the lines a letterhead wants.
 *
 * Accepts newline-separated text, comma-separated text, or both — the order the
 * source used is preserved, because Nigerian addresses are conventionally
 * written street, area, city, state.
 */
export function splitAddressLines(value, { maxLines = 6, maxLineLength = 120 } = {}) {
  if (value === null || value === undefined) return [];
  const raw = String(value)
    .replace(/\r\n?/g, '\n')
    .split(/[\n;]+/)
    .flatMap((line) => {
      // Long single-line addresses are split on commas so they do not overflow.
      const cleaned = sanitizePdfText(line, { maxLength: 500 });
      return cleaned ? cleaned.split(/\s*,\s*/) : [];
    })
    .map((line) => sanitizePdfText(line, { maxLength: maxLineLength }))
    .filter(Boolean);

  // A bare house number is the start of a street, not a line of its own:
  // "15, Kolda Link Street" must not print as "15" then "Kolda Link Street".
  const merged = [];
  for (const line of raw) {
    const previous = merged[merged.length - 1];
    if (previous && /^\d{1,5}[A-Za-z]?$/.test(previous) && /^[A-Za-z]/.test(line)) {
      merged[merged.length - 1] = `${previous}, ${line}`;
      continue;
    }
    merged.push(line);
  }
  return merged.slice(0, maxLines);
}

/** A usable e-mail address, or '' when the value is not one. */
export function sanitizeEmail(value) {
  const text = sanitizePdfText(value, { maxLength: 160 });
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text) ? text : '';
}

/** A usable phone number: digits, spaces and the usual +()- punctuation only. */
export function sanitizePhone(value) {
  const text = sanitizePdfText(value, { maxLength: 120 });
  return /^[+()\d][\d\s()+.-]{5,}$/.test(text) ? text : '';
}

/**
 * Build the letterhead block from an invoice row (or plain object).
 *
 * Returns ready-to-print strings — `name`, `addressLines`, `email`, `taxId`,
 * `phone` — with every unprintable value already removed. An empty string means
 * "do not print this line", never "print a dash".
 */
export function buildInvoiceLetterhead(source = {}, { fallbackName = 'Voix Networks' } = {}) {
  const rawAddress = source.company_address ?? source.address ?? '';
  const addressLines = splitAddressLines(rawAddress);
  // The screengrab that prompted this work carried the street address as the
  // *first* line of the document, before the company name, because the source
  // cell was a multi-line letterhead. An address is not a company name: if the
  // name field looks like an address (a number or a comma-separated run with no
  // company suffix) fall back rather than print a street as the brand.
  const nameCandidate = sanitizePdfText(source.company_name ?? source.name ?? '', { maxLength: 120 });
  const nameLooksLikeAddress = /^\d+[,\s]/.test(nameCandidate) && !/\b(ltd|limited|plc|inc|llc|nig)\b/i.test(nameCandidate);
  return {
    name: nameLooksLikeAddress ? fallbackName : (nameCandidate || fallbackName),
    addressLines,
    email: sanitizeEmail(source.company_email ?? source.email ?? ''),
    taxId: sanitizePdfText(source.company_tax_id ?? source.tax_id ?? '', { maxLength: 80 }),
    phone: sanitizePhone(source.company_phone ?? source.phone ?? '')
  };
}

/**
 * Collect every printable letterhead fact into the pipe-separated single line
 * that fits under the company name. Skips what is empty so the separators never
 * stand alone.
 */
export function letterheadSummaryLine(letterhead, { separator = '  |  ' } = {}) {
  const parts = [
    ...(Array.isArray(letterhead?.addressLines) ? letterhead.addressLines : []),
    letterhead?.phone || '',
    letterhead?.email || '',
    letterhead?.taxId ? `Tax ID: ${letterhead.taxId}` : ''
  ].filter(Boolean);
  return parts.join(separator);
}
