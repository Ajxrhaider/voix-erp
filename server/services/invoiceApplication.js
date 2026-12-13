/**
 * Apply a CRM payment to one of the customer's open invoices.
 *
 * The workflow problem this closes: the CRM screen records a payment against the
 * *customer*, and the Accounting screen records a payment against an *invoice*.
 * Both move money, and they were separate worlds. An accounting clerk taking a
 * bank transfer had to record it twice — once on the invoice so receivables and
 * the aged report settled, and once on the customer so the dashboard and the CRM
 * balance updated — and if they only did one, the books disagreed with
 * themselves. A customer could show "paid" in CRM and "overdue" on their
 * statement in the same afternoon.
 *
 * Now the CRM payment route can name an invoice. When it does, the money is
 * written to `invoice_payments`, the invoice's paid cache and status are
 * recomputed from the rows, and the customer balance is moved by the invoice
 * path — so there is exactly one arithmetic and one place a payment can land.
 *
 * Deliberate limits, because guessing here corrupts books:
 *
 *  - **No automatic allocation.** If no invoice is named, nothing is applied.
 *    Silently spreading a payment across the oldest invoices would make an
 *    unexplained decision on the customer's behalf; a clerk who does that
 *    deliberately can, an importer must not.
 *  - **Overpayment is refused, not clipped.** Paying more than the invoice owes
 *    usually means the wrong invoice was picked. Refusing lets the clerk correct
 *    the selection; clipping loses the difference silently.
 *  - **The invoice must belong to the customer.** Otherwise a paste of the wrong
 *    invoice number moves another account's balance.
 *  - **Status transitions are computed, never set.** `unpaid`, `part_paid` and
 *    `paid` all come from `invoiceSettlementStatus`, which has its own tests.
 */
import db from '../db.js';
import { invoiceSettlementStatus } from '../../shared/invoiceSettlement.js';

/** Errors carry a status so the route can answer precisely without re-deriving it. */
export class InvoiceApplicationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const INVOICE_ID = /^INV-\d{4}-\d{6,}$/;

/**
 * Find the invoice a payment should settle.
 *
 * Accepts either an invoice id (`INV-2026-000123`) or an invoice number as the
 * operator sees it, because a clerk reading a bank transfer reads the number on
 * the paperwork, not the primary key.
 */
export function findCustomerInvoice(customerId, invoiceReference) {
  const reference = String(invoiceReference || '').trim();
  if (!reference) return null;
  if (!INVOICE_ID.test(reference)) {
    throw new InvoiceApplicationError(400, 'Enter a valid invoice number, for example INV-2026-000123.');
  }
  const invoice = db.prepare(`
    SELECT id, invoice_number, customer_id, customer_name, total_kobo,
           coalesce(amount_paid_kobo, 0) AS amount_paid_kobo, status, due_date, invoice_date
    FROM invoices
    WHERE id = ? OR invoice_number = ?
  `).get(reference, reference);
  if (!invoice) throw new InvoiceApplicationError(404, `Invoice ${reference} was not found.`);
  if (invoice.status === 'void') throw new InvoiceApplicationError(409, `${invoice.invoice_number} is void and cannot take a payment.`);
  if (invoice.customer_id !== customerId) {
    throw new InvoiceApplicationError(409, `${invoice.invoice_number} belongs to ${invoice.customer_name}, not this customer.`);
  }
  return invoice;
}

/** How much the invoice still owes, in kobo. Never negative. */
export function outstandingKobo(invoice) {
  return Math.max(0, Number(invoice.total_kobo || 0) - Number(invoice.amount_paid_kobo || 0));
}

/**
 * Settle a payment against an invoice inside the caller's transaction.
 *
 * Must be called with a live transaction open: it writes `invoice_payments`,
 * refreshes the invoice cache and audit-logs the result, and a partial version of
 * that would leave the books unbalanced.
 *
 * Returns the settlement result so the caller can report it.
 */
export function applyPaymentToInvoice({
  invoice,
  amountKobo,
  paidOn,
  method,
  reference,
  paymentId,
  actorUserId,
  actorLabel,
  ledgerEntryId = null
}) {
  if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
    throw new InvoiceApplicationError(400, 'Payment amount must be greater than zero.');
  }
  const owed = outstandingKobo(invoice);
  if (owed === 0) {
    throw new InvoiceApplicationError(409, `${invoice.invoice_number} is already paid in full.`);
  }
  if (amountKobo > owed) {
    throw new InvoiceApplicationError(
      409,
      `That is more than ${invoice.invoice_number} still owes (${(owed / 100).toFixed(2)}). `
      + 'Record the invoice payment for the amount owed, or choose a different invoice.'
    );
  }

  db.prepare(`
    INSERT INTO invoice_payments (
      id, invoice_id, amount_kobo, paid_on, method, reference, note,
      ledger_entry_id, received_by_user_id, received_by_label
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    paymentId,
    invoice.id,
    amountKobo,
    paidOn,
    method,
    reference,
    'Recorded from the CRM customer profile',
    ledgerEntryId,
    actorUserId,
    actorLabel
  );

  // Recompute rather than increment: a derived cache cannot drift after a manual
  // correction, an accumulated one can.
  const paidTotal = db.prepare('SELECT coalesce(sum(amount_kobo), 0) AS total FROM invoice_payments WHERE invoice_id = ?')
    .get(invoice.id).total;
  db.prepare('UPDATE invoices SET amount_paid_kobo = ? WHERE id = ?').run(paidTotal, invoice.id);

  const status = invoiceSettlementStatus({ total_kobo: invoice.total_kobo, amount_paid_kobo: paidTotal });

  db.prepare(`
    INSERT INTO audit_logs (actor_user_id, actor_label, entity_type, entity_id, action, old_value_json, new_value_json)
    VALUES (?, ?, 'invoice', ?, 'INVOICE_PAYMENT_RECORDED_FROM_CRM', ?, ?)
  `).run(
    actorUserId,
    String(actorLabel || 'System').slice(0, 200),
    invoice.id,
    JSON.stringify({ amount_paid_kobo: invoice.amount_paid_kobo, status_before: invoice.status }),
    JSON.stringify({ amount_kobo: amountKobo, amount_paid_kobo: paidTotal, status, paid_on: paidOn, ledger_entry_id: ledgerEntryId })
  );

  return {
    invoiceNumber: invoice.invoice_number,
    amountKobo,
    amountPaidKobo: paidTotal,
    totalKobo: invoice.total_kobo,
    outstandingKobo: Math.max(0, invoice.total_kobo - paidTotal),
    status
  };
}

/**
 * Invoices this customer could still pay, newest due date first.
 *
 * The CRM form needs this to offer a choice rather than making someone memorise
 * a number. Only non-void invoices with something outstanding are useful.
 */
export function listOpenInvoices(customerId) {
  return db.prepare(`
    SELECT id, invoice_number, invoice_date, due_date, total_kobo,
           coalesce(amount_paid_kobo, 0) AS amount_paid_kobo,
           (total_kobo - coalesce(amount_paid_kobo, 0)) AS outstanding_kobo
    FROM invoices
    WHERE customer_id = ? AND status != 'void'
    ORDER BY date(due_date) ASC, id ASC
  `).all(customerId)
    .filter((invoice) => invoice.outstanding_kobo > 0)
    .map((invoice) => ({ ...invoice, status: invoiceSettlementStatus({ total_kobo: invoice.total_kobo, amount_paid_kobo: invoice.amount_paid_kobo }) }));
}
