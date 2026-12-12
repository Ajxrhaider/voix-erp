/**
 * Printable-document helpers.
 *
 * Shared by every sheet the ERP prints (Forms B/C/D, invoices, receipts, KPI
 * scorecards). Keeping the numbering rules here means a page footer reads the
 * same on each document, and the "no page number on a one-page document" rule
 * is decided once instead of once per sheet.
 *
 * Pure functions, no DOM: the printed footer is built from them so the numbering
 * can be unit-tested without a browser or a PDF viewer.
 */

/** Business-facing document labels used in printed footers. */
export const DOCUMENT_KIND_LABELS = Object.freeze({
  'form-b': 'Work-order sheet',
  'form-c': 'Cash / material requisition',
  'form-d': 'Technician daily activity record',
  invoice: 'Invoice',
  receipt: 'Receipt',
  'kpi-scorecard': 'Technician scorecard'
});

/**
 * Everything a footer needs about one printed document.
 *
 * @param {object} options
 * @param {string} options.kind        One of DOCUMENT_KIND_LABELS' keys.
 * @param {string} [options.reference] Human reference printed on the sheet
 *                                     (work-order number, invoice number, …).
 * @param {string} [options.period]    Period the document covers ("December 2026").
 * @param {number} [options.pages]     Page count, when known. Omitted when the
 *                                     viewer decides the page count.
 * @returns {{label: string, reference: string, period: string, pages: number|null}}
 */
export function buildPrintFooter({ kind, reference = '', period = '', pages = null } = {}) {
  const label = DOCUMENT_KIND_LABELS[kind] || String(kind || 'Document');
  const cleanPages = Number(pages);
  return {
    label,
    reference: String(reference || '').trim(),
    period: String(period || '').trim(),
    // A single page is not "page 1 of 1": that is noise on a form somebody signs.
    pages: Number.isFinite(cleanPages) && cleanPages > 1 ? Math.floor(cleanPages) : null
  };
}

/**
 * Render the footer as one line of text, for a printed caption or a PDF footer.
 * Empty parts are dropped rather than leaving stray separators.
 */
export function footerText(footer) {
  const { label, reference, period, pages } = footer || {};
  const parts = [label, reference, period];
  if (pages) parts.push(`page 1 of ${pages}`);
  return parts.filter(Boolean).join(' · ');
}
