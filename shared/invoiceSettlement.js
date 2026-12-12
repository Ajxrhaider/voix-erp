/**
 * Invoice settlement rules (shared).
 *
 * One question lives here: given an invoice total and the payments posted
 * against it, how much is still owed, and what state is the invoice in?
 *
 * It is a separate module because three surfaces must agree exactly — the
 * invoice register, the aged receivables report and the printed statement. A
 * disagreement between those three is what makes a customer stop trusting a
 * statement, so the arithmetic has one implementation and a table test.
 *
 * The status is *derived*, never stored. A stored status drifts the moment a
 * payment is reversed or a row is edited by hand; deriving it from
 * `total_kobo` and `amount_paid_kobo` makes that impossible.
 *
 * All amounts are integer kobo. Never introduce a floating-point step: 0.1 + 0.2
 * kobo errors are invisible in a test and visible on a customer's statement.
 */

/** Settlement states an issued invoice can be in. */
export const SETTLEMENT_STATUS = Object.freeze({
  UNPAID: 'unpaid',
  PART_PAID: 'part_paid',
  PAID: 'paid'
});

/** Human labels used by the register filter and the statement. */
export const SETTLEMENT_STATUS_LABELS = Object.freeze({
  [SETTLEMENT_STATUS.UNPAID]: 'Unpaid',
  [SETTLEMENT_STATUS.PART_PAID]: 'Part paid',
  [SETTLEMENT_STATUS.PAID]: 'Paid'
});

/**
 * Coerce anything to a safe non-negative kobo integer.
 *
 * Imported ledger rows and legacy invoices can carry `null`, `''` or a decimal
 * string; every one of those has caused a crash or a NaN total somewhere in this
 * codebase. Reading through this function is what stops that recurring.
 *
 * @param {unknown} value Raw amount.
 * @returns {number} Integer kobo, never negative, never NaN.
 */
export function toKobo(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.round(numeric));
}

/**
 * Outstanding balance on a single invoice.
 *
 * Overpayment returns 0 rather than a negative balance: an invoice cannot owe
 * the customer money — that is a credit on the account, which belongs to the
 * CRM balance, not to the invoice line.
 *
 * @param {{ total_kobo?: unknown, amount_paid_kobo?: unknown }} invoice
 * @returns {number} Integer kobo still owed.
 */
export function invoiceOutstandingKobo(invoice) {
  const total = toKobo(invoice?.total_kobo);
  const paid = toKobo(invoice?.amount_paid_kobo);
  return Math.max(0, total - paid);
}

/**
 * Settlement state for one invoice.
 *
 * A void invoice is never "paid" even if money was received against it before
 * it was voided — it is reported as `unpaid` because nothing is owed on it, and
 * the register labels void separately. Callers that need the void distinction
 * read `invoice.status`; this function deliberately answers only the money
 * question so it cannot be used to hide a void invoice behind a "paid" badge.
 *
 * @param {{ total_kobo?: unknown, amount_paid_kobo?: unknown }} invoice
 * @returns {string} One of {@link SETTLEMENT_STATUS}.
 */
export function invoiceSettlementStatus(invoice) {
  const total = toKobo(invoice?.total_kobo);
  const paid = toKobo(invoice?.amount_paid_kobo);
  if (total <= 0) return SETTLEMENT_STATUS.PAID;
  if (paid <= 0) return SETTLEMENT_STATUS.UNPAID;
  if (paid >= total) return SETTLEMENT_STATUS.PAID;
  return SETTLEMENT_STATUS.PART_PAID;
}

/**
 * Validate a payment before it is written.
 *
 * The route calls this first so an overpayment is rejected with an explaining
 * message instead of being silently truncated. Silently truncating is worse than
 * refusing: the operator believes the money was recorded in full.
 *
 * @param {{ amountKobo: unknown, invoice: object }} input
 * @returns {{ ok: true, amountKobo: number } | { ok: false, message: string }}
 */
export function validateInvoicePayment({ amountKobo, invoice }) {
  const amount = Number(amountKobo);
  if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
    return { ok: false, message: 'Enter a payment amount greater than zero.' };
  }
  if (!Number.isSafeInteger(amount)) {
    return { ok: false, message: 'That payment amount is outside the supported range.' };
  }
  if (invoice?.status === 'void') {
    return { ok: false, message: 'This invoice was voided, so it cannot take a payment.' };
  }
  const outstanding = invoiceOutstandingKobo(invoice);
  if (outstanding <= 0) {
    return { ok: false, message: 'This invoice is already fully paid.' };
  }
  if (amount > outstanding) {
    return { ok: false, message: 'The payment is more than the outstanding balance on this invoice.' };
  }
  return { ok: true, amountKobo: amount };
}

/**
 * Age a balance into the standard buckets, in whole days past due.
 *
 * Bucket edges are inclusive of their upper bound (30 days sits in 1–30, not in
 * 31–60) so an invoice exactly 30 days late never lands in two reports at once.
 *
 * @param {unknown} daysOverdue Whole days past the due date; 0 or less means not yet due.
 * @returns {'current' | '1_30' | '31_60' | '61_90' | '90_plus'}
 */
export function agingBucketFor(daysOverdue) {
  const days = Math.max(0, Math.floor(Number(daysOverdue) || 0));
  if (days <= 0) return 'current';
  if (days <= 30) return '1_30';
  if (days <= 60) return '31_60';
  if (days <= 90) return '61_90';
  return '90_plus';
}

/** Bucket keys in display order, with their human labels and day ranges. */
export const AGING_BUCKETS = Object.freeze([
  { key: 'current', label: 'Not due', range: 'Not yet due' },
  { key: '1_30', label: '1–30 days', range: '1 to 30 days late' },
  { key: '31_60', label: '31–60 days', range: '31 to 60 days late' },
  { key: '61_90', label: '61–90 days', range: '61 to 90 days late' },
  { key: '90_plus', label: '90+ days', range: 'More than 90 days late' }
]);

/**
 * Add up a set of invoice lines into a five-bucket aging summary.
 *
 * Uses the *outstanding* amount, not the invoice total, so a partly paid invoice
 * ages only the money that is actually late. This is the bug that makes aging
 * reports overstate debt on accounts that paid most of an invoice.
 *
 * @param {Array<{days_overdue?: unknown, total_kobo?: unknown, amount_paid_kobo?: unknown}>} lines
 * @returns {Record<string, number>} Kobo per bucket.
 */
export function summarizeAging(lines) {
  const totals = { current: 0, '1_30': 0, '31_60': 0, '61_90': 0, '90_plus': 0 };
  for (const line of Array.isArray(lines) ? lines : []) {
    const outstanding = invoiceOutstandingKobo(line);
    if (outstanding <= 0) continue;
    totals[agingBucketFor(line?.days_overdue)] += outstanding;
  }
  return totals;
}
