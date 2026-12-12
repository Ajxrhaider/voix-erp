/**
 * invoices.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import Database from 'better-sqlite3';
import express from 'express';
import jwt from 'jsonwebtoken';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-invoices-'));
process.env.DB_PATH = path.join(tempDirectory, 'invoices-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_invoice_secret';

const { default: db } = await import('../db.js');
const { default: accountingRoutes } = await import('./accounting.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.io = { emit() {} };
  next();
});
app.use('/api/accounting', accountingRoutes);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;

function createTestUser(id, roles) {
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, email, roles)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, `${id.toLowerCase()}-user`, 'not-used-in-this-test', `${id} Tester`, `${id.toLowerCase()}@example.test`, JSON.stringify(roles));
  const sessionId = `${id}-SESSION`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, id, Date.now());
  return jwt.sign({
    id,
    username: `${id.toLowerCase()}-user`,
    fullname: `${id} Tester`,
    roles,
    sid: sessionId
  }, process.env.JWT_SECRET);
}

const accountantToken = createTestUser('EMP-INV-001', ['Accounting']);
const viewerToken = createTestUser('EMP-INV-002', ['Sales']);
const customerId = 'CUS-INVOICE-001';
db.prepare(`
  INSERT INTO customers (
    id, voix_no, name, email, phone, address, balance, outstanding_balance
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run(customerId, 'VN-INV-001', 'Synthetic Invoice Customer', 'billing@example.test', '+2348000000000', '12 Sample Road, Lagos', 4750, 1250);

async function api(pathname, { method = 'GET', body, authToken = accountantToken } = {}) {
  const headers = {};
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('standalone invoice issuance persists annual numbering and VAT without posting a payment or receipt', async () => {
  const denied = await api('/api/accounting/invoices', { authToken: viewerToken });
  assert.equal(denied.status, 403);

  const emptyList = await api('/api/accounting/invoices');
  assert.equal(emptyList.status, 200);
  assert.deepEqual(await emptyList.json(), []);

  const originalCustomer = db.prepare('SELECT balance, outstanding_balance FROM customers WHERE id = ?').get(customerId);
  const issueResponse = await api('/api/accounting/invoices', {
    method: 'POST',
    body: {
      customer_id: customerId,
      invoice_date: '2026-10-31',
      due_date: '2026-11-30',
      vat_exempt: false,
      items: [
        { description: 'Installation service', quantity: '1.5', unit_price_kobo: 100000 },
        { description: 'Managed connectivity', quantity: '2.333', unit_price_kobo: 125000 }
      ],
      notes: 'Synthetic test invoice only'
    }
  });
  assert.equal(issueResponse.status, 201);
  const issued = await issueResponse.json();
  assert.equal(issued.invoice.invoice_number, 'INV-2026-000001');
  assert.equal(issued.invoice.id, issued.invoice.invoice_number);
  assert.equal(issued.invoice.subtotal_kobo, 441625);
  assert.equal(issued.invoice.vat_rate_bps, 750);
  assert.equal(issued.invoice.vat_kobo, 33122);
  assert.equal(issued.invoice.total_kobo, 474747);
  assert.match(issued.message, /No payment or receipt was recorded/);

  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(issued.invoice.id);
  assert.equal(invoice.customer_email, 'billing@example.test');
  assert.equal(invoice.customer_address, '12 Sample Road, Lagos');
  assert.equal(invoice.notes, 'Synthetic test invoice only');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM invoice_items WHERE invoice_id = ?').get(invoice.id).count, 2);
  assert.deepEqual(db.prepare('SELECT balance, outstanding_balance FROM customers WHERE id = ?').get(customerId), originalCustomer);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounting_ledger').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM payment_webhook_events').get().count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = 'invoice' AND action = 'INVOICE_ISSUED'").get().count, 1);

  const listResponse = await api('/api/accounting/invoices');
  const listed = await listResponse.json();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].invoice_number, 'INV-2026-000001');
  assert.equal(listed[0].status, 'issued');
  // The list projection is deliberately closed: it names every field that may
  // leave the server. Settlement fields are additive and must be here, so a new
  // column cannot silently start leaking customer data without this failing.
  assert.deepEqual(Object.keys(listed[0]).sort(), [
    'id', 'invoice_number', 'customer_name', 'invoice_date', 'due_date',
    'subtotal_kobo', 'vat_kobo', 'total_kobo', 'status', 'days_overdue',
    'amount_paid_kobo', 'outstanding_kobo', 'settlement_status'
  ].sort());
  // A freshly issued invoice is unpaid and owes its full total.
  assert.equal(listed[0].settlement_status, 'unpaid');
  assert.equal(listed[0].amount_paid_kobo, 0);
  assert.equal(listed[0].outstanding_kobo, 474747);
  // The fixture's due date is in the past, so the list marks it overdue.
  assert.ok(listed[0].days_overdue > 0, 'past-due issued invoice reports days overdue');
  for (const privateField of ['customer_id', 'customer_email', 'created_by_label', 'created_at']) {
    assert.equal(Object.hasOwn(listed[0], privateField), false, `invoice-list projection omits ${privateField}`);
  }

  const pdfResponse = await api(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/pdf`);
  assert.equal(pdfResponse.status, 200);
  assert.equal(pdfResponse.headers.get('content-type'), 'application/pdf');
  const pdf = Buffer.from(await pdfResponse.arrayBuffer());
  assert.ok(pdf.subarray(0, 5).equals(Buffer.from('%PDF-')));

  const voidResponse = await api(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/void`, {
    method: 'POST',
    body: { reason: 'Synthetic duplicate test invoice' }
  });
  assert.equal(voidResponse.status, 200);
  assert.equal((await voidResponse.json()).status, 'void');
  const voidedInvoice = db.prepare('SELECT status, void_reason FROM invoices WHERE id = ?').get(invoice.id);
  assert.deepEqual(voidedInvoice, { status: 'void', void_reason: 'Synthetic duplicate test invoice' });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = 'invoice' AND action = 'INVOICE_VOIDED'").get().count, 1);

  const voidedPdfResponse = await api(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/pdf`);
  assert.equal(voidedPdfResponse.status, 200);
  assert.match(voidedPdfResponse.headers.get('content-disposition'), /-VOID\.pdf/);
  assert.ok(Buffer.from(await voidedPdfResponse.arrayBuffer()).subarray(0, 5).equals(Buffer.from('%PDF-')));

  const duplicateVoidResponse = await api(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/void`, {
    method: 'POST',
    body: { reason: 'Try to void twice' }
  });
  assert.equal(duplicateVoidResponse.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounting_ledger').get().count, 0);

  // A voided invoice is settled paperwork, never "overdue" chasing material.
  const afterVoid = await (await api('/api/accounting/invoices')).json();
  assert.equal(afterVoid.find((row) => row.id === invoice.id).days_overdue, 0);
});

test('invoice validation requires a real customer, a positive total, and a reason for VAT exemption', async () => {
  const common = {
    invoice_date: '2026-12-01',
    due_date: '2026-12-15',
    items: [{ description: 'Synthetic service', quantity: '1', unit_price_kobo: 10000 }]
  };
  const missingCustomer = await api('/api/accounting/invoices', {
    method: 'POST', body: { ...common, customer_id: 'CUS-NOT-FOUND' }
  });
  assert.equal(missingCustomer.status, 404);

  const missingExemptionReason = await api('/api/accounting/invoices', {
    method: 'POST', body: { ...common, customer_id: customerId, vat_exempt: true, vat_exempt_reason: '' }
  });
  assert.equal(missingExemptionReason.status, 400);

  const zeroTotal = await api('/api/accounting/invoices', {
    method: 'POST', body: { ...common, customer_id: customerId, items: [{ description: 'Zero priced', quantity: '1', unit_price_kobo: 0 }] }
  });
  assert.equal(zeroTotal.status, 400);

  const invalidDate = await api('/api/accounting/invoices', {
    method: 'POST', body: { ...common, customer_id: customerId, invoice_date: '2026-02-30' }
  });
  assert.equal(invalidDate.status, 400);

  const nextNumberResponse = await api('/api/accounting/invoices', {
    method: 'POST',
    body: {
      ...common,
      customer_id: customerId,
      vat_exempt: true,
      vat_exempt_reason: 'Qualifying exempt service',
      items: [{ description: 'Synthetic exempt service', quantity: '1', unit_price_kobo: 12500 }]
    }
  });
  assert.equal(nextNumberResponse.status, 201);
  const nextNumber = await nextNumberResponse.json();
  assert.equal(nextNumber.invoice.invoice_number, 'INV-2026-000002');
  assert.equal(nextNumber.invoice.vat_kobo, 0);
  assert.equal(nextNumber.invoice.total_kobo, 12500);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounting_ledger').get().count, 0);
});
