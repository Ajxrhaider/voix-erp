/**
 * Tests for applying a CRM payment to an invoice.
 *
 * The bug this closes is a disagreement, not a crash: a customer could be marked
 * paid in CRM and overdue on their statement, because the two screens recorded
 * money independently. The tests below therefore check money conservation and
 * refusal behaviour, not just happy-path numbers.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomInt } from 'node:crypto';
import db from '../db.js';
import {
  applyPaymentToInvoice,
  findCustomerInvoice,
  InvoiceApplicationError,
  listOpenInvoices,
  outstandingKobo
} from './invoiceApplication.js';

/**
 * Unique suffix per run.
 *
 * Every *.test.js file shares one SQLite database, and a previous run's rows may
 * still exist. Fixed invoice ids therefore collide with themselves: the invoice
 * arrives already paid and the payment id is already taken. A random suffix makes
 * each run independent without deleting anything another file depends on.
 */
const RUN = String(randomInt(100000, 999999));

/** Its own customer and invoice, so exact global counts elsewhere stay true. */
function fixture(invoiceIdSuffix, { totalKobo = 3_225_000, customerName = 'Synthetic Invoice Customer' } = {}) {
  const invoiceId = `INV-2026-${RUN}${invoiceIdSuffix}`;
  const customerId = `CUST-${invoiceId}`;
  db.prepare('INSERT OR IGNORE INTO customers (id, voix_no, name, customer_type) VALUES (?, ?, ?, ?)')
    .run(customerId, `VN-${invoiceId}`, customerName, 'FTTH');
  db.prepare(`
    INSERT OR IGNORE INTO invoices (
      id, invoice_number, customer_id, customer_name, company_name, invoice_date, due_date,
      subtotal_kobo, vat_kobo, total_kobo, vat_rate_bps
    ) VALUES (?, ?, ?, ?, 'Voix Networks', '2026-01-01', '2026-01-31', ?, ?, ?, 750)
  `).run(invoiceId, invoiceId, customerId, customerName, totalKobo - 225_000, 225_000, totalKobo);
  return { customerId, invoiceId };
}

/** Run an application inside a transaction, the way the route does. */
function settle(invoice, amountKobo, paymentIdSuffix) {
  const paymentId = `IPAY-${RUN}-${paymentIdSuffix}`;
  return db.transaction(() => applyPaymentToInvoice({
    invoice,
    amountKobo,
    paidOn: '2026-01-10',
    method: 'Bank Transfer',
    reference: paymentId,
    paymentId,
    actorUserId: null,
    actorLabel: 'Test Actor'
  }))();
}

test('a full payment settles the invoice and leaves nothing open', () => {
  const { invoiceId } = fixture('1');
  const invoice = findCustomerInvoice(`CUST-${invoiceId}`, invoiceId);
  assert.equal(outstandingKobo(invoice), 3_225_000);
  assert.deepEqual(listOpenInvoices(`CUST-${invoiceId}`).map((row) => row.status), ['unpaid']);

  const result = settle(invoice, 3_225_000, '1');
  assert.equal(result.status, 'paid');
  assert.equal(result.outstandingKobo, 0);
  // The derived cache must equal the sum of the rows, never a running total.
  const paid = db.prepare('SELECT coalesce(sum(amount_kobo),0) AS n FROM invoice_payments WHERE invoice_id = ?').get(invoiceId).n;
  const cached = db.prepare('SELECT amount_paid_kobo FROM invoices WHERE id = ?').get(invoiceId).amount_paid_kobo;
  assert.equal(cached, paid);
  assert.equal(listOpenInvoices(`CUST-${invoiceId}`).length, 0, 'a settled invoice is no longer offered');
});

test('part payments accumulate and report part_paid until the balance clears', () => {
  const { invoiceId } = fixture('2');
  assert.equal(settle(findCustomerInvoice(`CUST-${invoiceId}`, invoiceId), 1_000_000, '2a').status, 'part_paid');
  const second = settle(findCustomerInvoice(`CUST-${invoiceId}`, invoiceId), 1_000_000, '2b');
  assert.equal(second.status, 'part_paid');
  assert.equal(second.outstandingKobo, 1_225_000);
  assert.equal(settle(findCustomerInvoice(`CUST-${invoiceId}`, invoiceId), 1_225_000, '2c').status, 'paid');
});

test('an overpayment is refused rather than clipped', () => {
  const { invoiceId } = fixture('3');
  const invoice = findCustomerInvoice(`CUST-${invoiceId}`, invoiceId);
  assert.throws(
    () => settle(invoice, 9_999_999, '3'),
    (error) => error instanceof InvoiceApplicationError && error.status === 409 && /still owes/.test(error.message)
  );
  // Nothing was written by the failed attempt.
  assert.equal(db.prepare('SELECT count(*) AS n FROM invoice_payments WHERE invoice_id = ?').get(invoiceId).n, 0);
});

test('an invoice belonging to another customer is refused', () => {
  const { invoiceId } = fixture('4');
  assert.throws(
    () => findCustomerInvoice('CUST-OTHER-PERSON', invoiceId),
    (error) => error instanceof InvoiceApplicationError && error.status === 409 && /belongs to/.test(error.message)
  );
});

test('a malformed or unknown invoice reference is refused with a usable message', () => {
  assert.throws(() => findCustomerInvoice('CUST-X', 'not-an-invoice'), (error) => error.status === 400);
  assert.throws(() => findCustomerInvoice('CUST-X', 'INV-2026-999999'), (error) => error.status === 404);
  assert.equal(findCustomerInvoice('CUST-X', ''), null, 'no reference means no invoice, not an error');
});

test('a void invoice takes no payment', () => {
  const { invoiceId } = fixture('5');
  db.prepare("UPDATE invoices SET status = 'void' WHERE id = ?").run(invoiceId);
  assert.throws(() => findCustomerInvoice(`CUST-${invoiceId}`, invoiceId), (error) => error.status === 409 && /void/.test(error.message));
});

test('applying a payment writes one audit entry naming the ledger row', () => {
  const { invoiceId } = fixture('6');
  settle(findCustomerInvoice(`CUST-${invoiceId}`, invoiceId), 500_000, '6');
  const entry = db.prepare("SELECT * FROM audit_logs WHERE entity_id = ? AND action = 'INVOICE_PAYMENT_RECORDED_FROM_CRM'").get(invoiceId);
  assert.ok(entry, 'the audit entry exists');
  assert.equal(JSON.parse(entry.new_value_json).status, 'part_paid');
});
