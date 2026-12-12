/**
 * payment Features.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { createDecipheriv, createHmac, randomBytes, randomInt } from 'node:crypto';
import { after, test } from 'node:test';
import Database from 'better-sqlite3';
import express from 'express';
import jwt from 'jsonwebtoken';
import { apiErrorHandler } from '../middleware/requestContext.js';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

/**
 * Pull the visible text out of a pdfkit document so the assertion is about what
 * a customer reads on the page, not about which function was called.
 */
function extractPdfText(buffer) {
  const raw = buffer.toString('latin1');
  let text = '';
  let cursor = 0;
  while ((cursor = raw.indexOf('stream', cursor)) !== -1) {
    let start = cursor + 'stream'.length;
    while (raw[start] === '\r' || raw[start] === '\n') start += 1;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const content = inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
      for (const match of content.matchAll(/\[(.*?)\]\s*TJ/g)) {
        text += [...match[1].matchAll(/<([0-9a-fA-F]+)>/g)]
          .map((hex) => Buffer.from(hex[1], 'hex').toString('latin1'))
          .join('') + '\n';
      }
    } catch {
      // Fonts and images are not text streams.
    }
    cursor = end + 'endstream'.length;
  }
  return text;
}

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-payment-features-'));
process.env.DB_PATH = path.join(tempDirectory, 'payment-features-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_payment_features_secret';
process.env.PAYMENT_WEBHOOK_SECRET = 'voix_test_payment_webhook_secret_32_bytes_minimum';
process.env.NIN_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.SMTP_HOST = '';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.NIMC_ENVS_ENABLED = 'false';
process.env.NIMC_ENVS_AUTHORIZED = 'false';

const { default: db } = await import('../db.js');
const { default: customerRoutes } = await import('./customers.js');
const { default: accountingRoutes } = await import('./accounting.js');
const { default: paymentWebhookRoutes } = await import('./paymentWebhooks.js');
const { createEncryptedDatabaseBackup, decryptDatabaseBackup } = await import('../services/encryptedDatabaseBackup.js');
const { getBusinessDateIso } = await import('../utils/businessDate.js');

const app = express();
app.use(express.json({
  verify(req, _res, buffer) {
    if (req.originalUrl.startsWith('/api/webhooks/payments/')) req.rawBody = Buffer.from(buffer);
  }
}));
app.use((req, _res, next) => {
  req.io = { emit() {} };
  next();
});
app.use('/api/crm/customers', customerRoutes);
app.use('/api/accounting', accountingRoutes);
app.use('/api/webhooks/payments', paymentWebhookRoutes);
app.use(apiErrorHandler);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let tokenSequence = 0;

function createTestToken(roles = ['Dev']) {
  const sessionId = `PAYMENT-SESSION-${++tokenSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, 'EMP-000', Date.now());
  return jwt.sign({
    id: 'EMP-000',
    username: 'payment-test-user',
    fullname: 'Payment Feature Test',
    roles,
    sid: sessionId
  }, process.env.JWT_SECRET);
}

const managerToken = createTestToken();
const viewerToken = createTestToken(['Sales']);

async function api(pathname, { method = 'GET', body, rawBody, signature, authToken } = {}) {
  const headers = {};
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  if (rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['x-voix-signature'] = signature;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(rawBody !== undefined ? { body: rawBody } : body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function signPayload(payload) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET).update(rawBody).digest('hex');
  return { rawBody, signature };
}

const customerId = 'CUS-PAYMENT-001';
const partialCustomerId = 'CUS-PARTIAL-001';
const terminalCustomerId = 'CUS-TERMINAL-001';
const invoiceCustomerId = 'CUS-AGING-001';
const settlementCustomerId = 'CUS-SETTLE-001';
const activeCustomerId = 'CUS-ACTIVE-001';
db.prepare(`
  INSERT INTO customers (
    id, voix_no, name, email, status, next_due_date,
    outstanding_balance, balance, amount_paid
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(customerId, 'VN-PAY-001', 'Webhook Customer', 'customer@example.test', 'Suspended', '2025-12-31', 107.5, 107.5, 0);
db.prepare(`
  INSERT INTO customers (
    id, voix_no, name, email, status, next_due_date,
    outstanding_balance, balance, amount_paid
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(partialCustomerId, 'VN-PART-001', 'Partial Payment Customer', 'partial@example.test', 'Suspended', '2025-12-31', 100, 100, 0);
db.prepare(`
  INSERT INTO customers (
    id, voix_no, name, email, status, next_due_date,
    outstanding_balance, balance, amount_paid
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(terminalCustomerId, 'VN-TERM-001', 'Cancelled Customer', 'cancelled@example.test', 'Cancelled', '2025-12-31', 50, 50, 0);
db.prepare(`
  INSERT INTO customers (
    id, voix_no, name, email, status, next_due_date,
    outstanding_balance, balance, amount_paid
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(invoiceCustomerId, 'VN-AGE-001', 'Aged Balance Customer', 'aging@example.test', 'Suspended', '2000-01-01', 0, 300, 0);
// A separate account for the settlement tests, so their invoices and payments
// cannot change what the statement and aging tests below expect to see.
db.prepare(`
  INSERT INTO customers (
    id, voix_no, name, email, status, next_due_date,
    outstanding_balance, balance, amount_paid
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(settlementCustomerId, 'VN-SETTLE-001', 'Settlement Customer', 'settlement@example.test', 'Suspended', '2026-02-28', 0, 0, 0);
db.prepare(`
  INSERT INTO customers (
    id, voix_no, name, email, phone, address, mac_address, customer_type,
    service_plan, ip_address, status, next_due_date, balance,
    outstanding_balance, amount_payable, amount_paid, bank_received
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  activeCustomerId, 'VN-ACTIVE-001', 'Synthetic Active Customer', 'private-customer@example.test',
  '+2348000000001', '1 Confidential Street', 'AA:BB:CC:DD:EE:01', 'FTTH',
  'Synthetic 50 Mbps', '10.0.0.50', 'Active', '2026-12-01', 0, 0, 100, 100, 'Synthetic Bank'
);
db.prepare(`
  INSERT INTO accounting_ledger (entry_date, customer_name, type, category, description, gross_amount, net_amount)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`).run('2026-01-01', 'Synthetic Ledger Customer', 'Income', 'Subscription', 'Synthetic role-scope fixture', 125.5, 125.5);
db.prepare(`
  INSERT INTO accounting_ledger (entry_date, customer_name, type, category, description, gross_amount, net_amount)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`).run('2026-01-02', 'Synthetic Expense Supplier', 'Expense', 'Supplies', 'Synthetic expense fixture', 80.25, 80.25);

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('customer profile reads are role-scoped and NOC gets a minimal service lookup', async () => {
  const deniedCustomerList = await api('/api/crm/customers', { authToken: viewerToken });
  assert.equal(deniedCustomerList.status, 403);
  const deniedCustomerProfile = await api(`/api/crm/customers/${activeCustomerId}/profile`, { authToken: viewerToken });
  assert.equal(deniedCustomerProfile.status, 403);
  const deniedArchives = await api('/api/crm/customers/import-archives', { authToken: viewerToken });
  assert.equal(deniedArchives.status, 403);
  const deniedDueList = await api('/api/crm/customers/payment-due', { authToken: viewerToken });
  assert.equal(deniedDueList.status, 403);

  const salesSummary = await api('/api/crm/customers/summary', { authToken: viewerToken });
  assert.equal(salesSummary.status, 200);
  assert.equal(salesSummary.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await salesSummary.json(), { active_subscribers: 1 });

  const nocToken = createTestToken(['NOC']);
  const nocCustomersResponse = await api('/api/crm/customers', { authToken: nocToken });
  assert.equal(nocCustomersResponse.status, 200);
  assert.equal(nocCustomersResponse.headers.get('cache-control'), 'private, no-store');
  const nocCustomer = (await nocCustomersResponse.json()).find((customer) => customer.id === activeCustomerId);
  assert.equal(nocCustomer.name, 'Synthetic Active Customer');
  assert.equal(nocCustomer.ip_address, '10.0.0.50');
  for (const sensitiveField of ['email', 'phone', 'address', 'mac_address', 'balance', 'outstanding_balance', 'amount_payable', 'amount_paid', 'bank_received']) {
    assert.equal(Object.hasOwn(nocCustomer, sensitiveField), false, `NOC lookup omits ${sensitiveField}`);
  }
  const deniedNocProfile = await api(`/api/crm/customers/${activeCustomerId}/profile`, { authToken: nocToken });
  assert.equal(deniedNocProfile.status, 403);

  const customerServiceToken = createTestToken(['Customer Service']);
  const fullCustomerList = await api('/api/crm/customers', { authToken: customerServiceToken });
  assert.equal(fullCustomerList.status, 200);
  const fullCustomer = (await fullCustomerList.json()).find((customer) => customer.id === activeCustomerId);
  assert.equal(fullCustomer.email, 'private-customer@example.test');
  assert.equal(fullCustomer.outstanding_balance, 0);
  assert.deepEqual(Object.keys(fullCustomer).sort(), [
    'id', 'voix_no', 'name', 'customer_type', 'email', 'phone', 'address', 'mac_address',
    'service_plan', 'ip_address', 'balance', 'status', 'payment_schedule', 'group_id',
    'amount_payable', 'amount_paid', 'bank_received', 'last_payment_date', 'next_due_date',
    'outstanding_balance', 'created_at', 'group_path'
  ].sort());
  for (const internalField of ['created_by_user_id', 'created_by_label', 'updated_by_user_id', 'updated_by_label']) {
    assert.equal(Object.hasOwn(fullCustomer, internalField), false, `customer list omits ${internalField}`);
  }
  const fullProfile = await api(`/api/crm/customers/${activeCustomerId}/profile`, { authToken: customerServiceToken });
  assert.equal(fullProfile.status, 200);
  assert.equal(fullProfile.headers.get('cache-control'), 'private, no-store');
  const fullProfileBody = await fullProfile.json();
  assert.equal(fullProfileBody.customer.email, 'private-customer@example.test');
  assert.deepEqual(Object.keys(fullProfileBody.customer).sort(), Object.keys(fullCustomer).sort());
});

test('company-wide ledger access is finance-role gated while sales receives only aggregate revenue', async () => {
  const deniedLedger = await api('/api/accounting/ledger', { authToken: viewerToken });
  assert.equal(deniedLedger.status, 403);

  const accountantToken = createTestToken(['Accounting']);
  const allowedLedger = await api('/api/accounting/ledger', { authToken: accountantToken });
  assert.equal(allowedLedger.status, 200);
  assert.equal(allowedLedger.headers.get('cache-control'), 'private, no-store');
  const ledgerEntries = await allowedLedger.json();
  assert.equal(ledgerEntries.length, 2);
  assert.deepEqual(Object.keys(ledgerEntries[0]).sort(), [
    'id', 'entry_date', 'inv_no', 'customer_name', 'customer_type', 'type', 'category',
    'description', 'gross_amount', 'is_vat_exempt', 'vat_amount', 'net_amount',
    'payment_mode', 'duration_months', 'next_due_date', 'received_by', 'approved_by'
  ].sort());
  for (const internalField of ['customer_id', 'reference_id', 'created_by_user_id', 'updated_by_user_id', 'created_at']) {
    assert.equal(Object.hasOwn(ledgerEntries[0], internalField), false, `ledger projection omits ${internalField}`);
  }

  const salesSummary = await api('/api/accounting/summary', { authToken: viewerToken });
  assert.equal(salesSummary.status, 200);
  assert.equal(salesSummary.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await salesSummary.json(), { gross_income_kobo: 12550 });

  const hrToken = createTestToken(['HR']);
  const hrSummary = await api('/api/accounting/summary', { authToken: hrToken });
  assert.equal(hrSummary.status, 200);
  assert.deepEqual(await hrSummary.json(), { gross_income_kobo: 12550 });

  const customerServiceToken = createTestToken(['Customer Service']);
  const deniedSummary = await api('/api/accounting/summary', { authToken: customerServiceToken });
  assert.equal(deniedSummary.status, 403);
});

test('manual ledger posting validates accounting inputs and rejects duplicate invoice references', async () => {
  const entry = {
    entry_date: '2026-07-14',
    inv_no: 'LEDGER-VALIDATION-001',
    customer_name: 'Synthetic Manual Ledger Customer',
    customer_type: 'FTTH',
    type: 'Income',
    category: 'Monthly Bandwidth Subscription',
    description: 'Synthetic monthly subscription',
    gross_amount: 107.5,
    is_vat_exempt: 0,
    vat_rate: 7.5,
    vat_amount: 7.5,
    net_amount: 100,
    payment_mode: 'Bank Transfer',
    duration_months: 1,
    next_due_date: '2026-08-14',
    received_by: 'Synthetic Finance Operator'
  };
  const invalidEntries = [
    { entry_date: '2026-02-30' },
    { gross_amount: -1 },
    { gross_amount: '90071992547410' },
    { vat_amount: -0.01 },
    { net_amount: 'Infinity' },
    { net_amount: 99 },
    { is_vat_exempt: 'false' },
    { duration_months: 121 },
    { next_due_date: '2026-02-30' },
    { customer_name: '' },
    { description: '' }
  ];

  for (const invalidFields of invalidEntries) {
    const response = await api('/api/accounting/ledger', {
      method: 'POST',
      authToken: managerToken,
      body: { ...entry, ...invalidFields }
    });
    assert.equal(response.status, 400, `invalid fields rejected: ${JSON.stringify(invalidFields)}`);
  }
  const invalidBody = await api('/api/accounting/ledger', {
    method: 'POST', authToken: managerToken, body: null
  });
  assert.equal(invalidBody.status, 400);

  const posted = await api('/api/accounting/ledger', {
    method: 'POST', authToken: managerToken, body: entry
  });
  assert.equal(posted.status, 201);
  const { id } = await posted.json();
  const stored = db.prepare('SELECT gross_amount, vat_amount, net_amount, inv_no FROM accounting_ledger WHERE id = ?').get(id);
  assert.deepEqual(stored, {
    gross_amount: 107.5,
    vat_amount: 7.5,
    net_amount: 100,
    inv_no: 'LEDGER-VALIDATION-001'
  });

  const duplicate = await api('/api/accounting/ledger', {
    method: 'POST', authToken: managerToken, body: entry
  });
  assert.equal(duplicate.status, 409);
});

test('NIN collection requires consent, encrypts the value, and exposes only a masked status', async () => {
  const syntheticNin = `9${randomInt(0, 1_000_000_000).toString().padStart(10, '0')}`;
  const maskedNin = `*******${syntheticNin.slice(-4)}`;
  const denied = await api(`/api/crm/customers/${customerId}/nin`, {
    method: 'POST',
    authToken: managerToken,
    body: { nin: syntheticNin, consent: false }
  });
  assert.equal(denied.status, 400);

  const saved = await api(`/api/crm/customers/${customerId}/nin`, {
    method: 'POST',
    authToken: managerToken,
    body: { nin: syntheticNin, consent: true }
  });
  assert.equal(saved.status, 201);
  const savedBody = await saved.json();
  assert.equal(savedBody.nin_masked, maskedNin);
  assert.equal(savedBody.verification_status, 'unverified');
  assert.equal(savedBody.verification_available, false);

  const record = db.prepare('SELECT * FROM customer_nin_records WHERE customer_id = ?').get(customerId);
  assert.notEqual(record.nin_ciphertext, Buffer.from(syntheticNin).toString('base64'));
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(process.env.NIN_ENCRYPTION_KEY, 'base64'),
    Buffer.from(record.nin_iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(record.nin_auth_tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(record.nin_ciphertext, 'base64')),
    decipher.final()
  ]).toString('utf8');
  assert.equal(decrypted, syntheticNin);

  const restrictedStatus = await api(`/api/crm/customers/${customerId}/nin`, { authToken: viewerToken });
  assert.equal(restrictedStatus.status, 403);

  const status = await api(`/api/crm/customers/${customerId}/nin`, { authToken: managerToken });
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.nin_masked, maskedNin);
  assert.equal(statusBody.storage_available, true);
  assert.equal(statusBody.verification_available, false);
  assert.match(statusBody.verification_note, /disabled/i);
  assert.equal(JSON.stringify(statusBody).includes(syntheticNin), false);

  const missingVerificationConsent = await api(`/api/crm/customers/${customerId}/nin/verify`, {
    method: 'POST', authToken: managerToken, body: { consent: false }
  });
  assert.equal(missingVerificationConsent.status, 400);
  const disabledVerification = await api(`/api/crm/customers/${customerId}/nin/verify`, {
    method: 'POST', authToken: managerToken, body: { consent: true }
  });
  assert.equal(disabledVerification.status, 503);
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM audit_logs
    WHERE entity_type = 'customer_identity' AND entity_id = ? AND action = 'NIN_VERIFICATION_REQUESTED'
  `).get(customerId).count, 0, 'unavailable eNVS must not record or send a verification request');

  const audit = db.prepare(`
    SELECT action, old_value_json, new_value_json FROM audit_logs
    WHERE entity_type = 'customer_identity' AND entity_id = ?
  `).get(customerId);
  assert.equal(audit.action, 'NIN_COLLECTED');
  assert.equal(audit.new_value_json.includes(syntheticNin), false);

  const savedCiphertext = record.nin_ciphertext;
  const previousKey = process.env.NIN_ENCRYPTION_KEY;
  process.env.NIN_ENCRYPTION_KEY = '';
  try {
    const failClosed = await api(`/api/crm/customers/${customerId}/nin`, {
      method: 'POST',
      authToken: managerToken,
      body: { nin: `8${randomInt(0, 1_000_000_000).toString().padStart(10, '0')}`, consent: true }
    });
    assert.equal(failClosed.status, 503);
    assert.equal(db.prepare('SELECT nin_ciphertext FROM customer_nin_records WHERE customer_id = ?').get(customerId).nin_ciphertext, savedCiphertext);
  } finally {
    process.env.NIN_ENCRYPTION_KEY = previousKey;
  }
});

test('signed settled payment webhook splits VAT, reconciles once, updates account, and produces a PDF receipt', async () => {
  const payload = {
    event_id: 'evt-payment-feature-001',
    reference: 'bank-payment-feature-001',
    type: 'payment.succeeded',
    customer_id: customerId,
    amount_minor: 10750,
    currency: 'NGN',
    paid_at: '2026-01-31T12:30:00.000Z',
    payment_channel: 'Bank Transfer',
    duration_months: 1
  };
  const signed = signPayload(payload);
  const response = await api('/api/webhooks/payments/demo-bank', {
    method: 'POST', rawBody: signed.rawBody, signature: signed.signature
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.duplicate, false);
  assert.equal(body.gross_amount, 107.5);
  assert.equal(body.net_amount, 100);
  assert.equal(body.vat_amount, 7.5);
  assert.equal(body.vat_rate, 7.5);
  assert.equal(body.next_due_date, '2026-02-28');
  assert.equal(body.receipt_dispatched, false, 'no SMTP provider is configured in this test');
  assert.equal(body.access_reconnection, 'not_configured');

  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  assert.equal(customer.outstanding_balance, 0);
  assert.equal(customer.balance, 0);
  assert.equal(customer.status, 'Active');
  assert.equal(customer.next_due_date, '2026-02-28');

  const ledger = db.prepare('SELECT * FROM accounting_ledger WHERE id = ?').get(body.ledger_id);
  assert.equal(ledger.type, 'Income');
  assert.equal(ledger.gross_amount, 107.5);
  assert.equal(ledger.vat_amount, 7.5);
  assert.equal(ledger.net_amount, 100);
  assert.equal(ledger.created_by_label, 'payment-webhook:demo-bank');
  const receiptOutbox = db.prepare('SELECT receipt_status, receipt_attempts FROM payment_webhook_events WHERE ledger_id = ?').get(ledger.id);
  assert.equal(receiptOutbox.receipt_status, 'pending');
  assert.equal(receiptOutbox.receipt_attempts, 0);

  const duplicateEvent = await api('/api/webhooks/payments/demo-bank', {
    method: 'POST', rawBody: signed.rawBody, signature: signed.signature
  });
  assert.equal(duplicateEvent.status, 200);
  assert.equal((await duplicateEvent.json()).duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounting_ledger WHERE customer_id = ?').get(customerId).count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM payment_webhook_events').get().count, 1);

  const duplicateReferencePayload = { ...payload, event_id: 'evt-payment-feature-002' };
  const duplicateReferenceSigned = signPayload(duplicateReferencePayload);
  const duplicateReferenceResponse = await api('/api/webhooks/payments/demo-bank', {
    method: 'POST', rawBody: duplicateReferenceSigned.rawBody, signature: duplicateReferenceSigned.signature
  });
  assert.equal(duplicateReferenceResponse.status, 200);
  assert.equal((await duplicateReferenceResponse.json()).duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM payment_webhook_events').get().count, 1);

  const invalidSignature = await api('/api/webhooks/payments/demo-bank', {
    method: 'POST', rawBody: signed.rawBody, signature: '0'.repeat(64)
  });
  assert.equal(invalidSignature.status, 401);

  const hiddenReceipt = await api(`/api/accounting/ledger/${body.ledger_id}/receipt.pdf`, { authToken: viewerToken });
  assert.equal(hiddenReceipt.status, 403);
  const receipt = await api(`/api/accounting/ledger/${body.ledger_id}/receipt.pdf`, { authToken: managerToken });
  assert.equal(receipt.status, 200);
  assert.match(receipt.headers.get('content-type'), /application\/pdf/);
  assert.match(receipt.headers.get('content-disposition'), /RCPT-2026-/);
  const pdf = Buffer.from(await receipt.arrayBuffer());
  assert.equal(pdf.subarray(0, 4).toString('ascii'), '%PDF');

  const auditRows = db.prepare(`
    SELECT action FROM audit_logs WHERE entity_type = 'ledger' AND entity_id = ? ORDER BY id
  `).all(String(body.ledger_id));
  assert.deepEqual(auditRows.map((entry) => entry.action), ['INSERT']);
  assert.throws(() => db.prepare('UPDATE audit_logs SET actor_label = ? WHERE entity_type = ?').run('tampered', 'ledger'), /immutable/);
  assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE entity_type = ?').run('ledger'), /immutable/);

  const partialPayload = {
    ...payload,
    event_id: 'evt-payment-feature-partial',
    reference: 'bank-payment-feature-partial',
    customer_id: partialCustomerId,
    amount_minor: 5000
  };
  const partialSigned = signPayload(partialPayload);
  const partialResponse = await api('/api/webhooks/payments/demo-bank', {
    method: 'POST', rawBody: partialSigned.rawBody, signature: partialSigned.signature
  });
  assert.equal(partialResponse.status, 200);
  const partialCustomer = db.prepare('SELECT status, outstanding_balance, balance FROM customers WHERE id = ?').get(partialCustomerId);
  assert.equal(partialCustomer.status, 'Suspended', 'a partial settlement does not reconnect a suspended account');
  assert.equal(partialCustomer.outstanding_balance, 50);
  assert.equal(partialCustomer.balance, 50);

  const terminalPayload = {
    ...payload,
    event_id: 'evt-payment-feature-terminal',
    reference: 'bank-payment-feature-terminal',
    customer_id: terminalCustomerId,
    amount_minor: 5000
  };
  const terminalSigned = signPayload(terminalPayload);
  const terminalResponse = await api('/api/webhooks/payments/demo-bank', {
    method: 'POST', rawBody: terminalSigned.rawBody, signature: terminalSigned.signature
  });
  assert.equal(terminalResponse.status, 200);
  const terminalCustomer = db.prepare('SELECT status, outstanding_balance FROM customers WHERE id = ?').get(terminalCustomerId);
  assert.equal(terminalCustomer.status, 'Cancelled', 'a payment does not reopen a terminally closed account');
  assert.equal(terminalCustomer.outstanding_balance, 0);
});

test('daily SQLite backups are encrypted, authenticated on restore, and pruned by retention', async () => {
  const previousKey = process.env.BACKUP_ENCRYPTION_KEY;
  const backupKey = randomBytes(32).toString('base64');
  const backupDirectory = path.join(tempDirectory, 'encrypted-backups');
  const restorePath = path.join(tempDirectory, 'restored.sqlite');
  const wrongRestorePath = path.join(tempDirectory, 'wrong-key.sqlite');
  process.env.BACKUP_ENCRYPTION_KEY = backupKey;

  try {
    const dayOne = await createEncryptedDatabaseBackup({
      backupDirectory,
      retentionDays: 2,
      date: new Date('2026-05-10T02:00:00.000Z')
    });
    const duplicate = await createEncryptedDatabaseBackup({
      backupDirectory,
      retentionDays: 2,
      date: new Date('2026-05-10T08:00:00.000Z')
    });
    assert.equal(dayOne.already_exists, false);
    assert.equal(duplicate.already_exists, true);
    const encryptedBytes = readFileSync(dayOne.path);
    assert.equal(encryptedBytes.subarray(0, 8).toString('ascii'), 'VOIXBK01');
    assert.equal(encryptedBytes.includes(Buffer.from(customerId)), false);

    await decryptDatabaseBackup({ inputPath: dayOne.path, outputPath: restorePath });
    const restored = new Database(restorePath, { readonly: true });
    assert.equal(restored.prepare('SELECT name FROM customers WHERE id = ?').get(customerId).name, 'Webhook Customer');
    assert.equal(restored.prepare('SELECT COUNT(*) AS count FROM payment_webhook_events').get().count, 3);
    restored.close();
    await assert.rejects(
      decryptDatabaseBackup({ inputPath: dayOne.path, outputPath: restorePath }),
      /already exists/i
    );
    assert.equal(existsSync(restorePath), true, 'an existing restore target is never removed or overwritten');

    process.env.BACKUP_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await assert.rejects(
      decryptDatabaseBackup({ inputPath: dayOne.path, outputPath: wrongRestorePath }),
      /authentication failed/i
    );
    assert.equal(existsSync(wrongRestorePath), false, 'an unauthenticated partial restore is removed');
    process.env.BACKUP_ENCRYPTION_KEY = backupKey;

    await createEncryptedDatabaseBackup({
      backupDirectory,
      retentionDays: 2,
      date: new Date('2026-05-11T02:00:00.000Z')
    });
    await createEncryptedDatabaseBackup({
      backupDirectory,
      retentionDays: 2,
      date: new Date('2026-05-12T02:00:00.000Z')
    });
    assert.equal(existsSync(dayOne.path), false, 'backups older than the configured retention are removed');
  } finally {
    if (previousKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
    else process.env.BACKUP_ENCRYPTION_KEY = previousKey;
  }
});

test('aged receivables use legacy balance values and expose aging buckets to finance roles', async () => {
  const denied = await api('/api/accounting/receivables/aging', { authToken: viewerToken });
  assert.equal(denied.status, 403);
  const response = await api('/api/accounting/receivables/aging', { authToken: managerToken });
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.equal(report.as_of, getBusinessDateIso());
  // The report reports kobo so it cannot drift a cent from the invoice register.
  assert.equal(report.amount_unit, 'kobo');
  const agingCustomer = report.customers.find((customer) => customer.customer_id === invoiceCustomerId);
  assert.equal(agingCustomer.outstanding_balance, 30000);
  assert.equal(agingCustomer.aging_bucket, '90_plus');
  assert.equal(report.summary['90_plus'], 35000);
  assert.equal(report.summary.account_count, 2);
});

test('invoice payments track settlement, refuse overpayment, and reconcile with the cached total', async () => {
  const insertInvoice = db.prepare(`
    INSERT INTO invoices (
      id, invoice_number, customer_id, customer_name, company_name, invoice_date, due_date,
      subtotal_kobo, vat_rate_bps, vat_kobo, total_kobo, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 750, ?, ?, 'issued')
  `);
  insertInvoice.run('INV-2026-910001', 'INV-2026-910001', settlementCustomerId, 'Settlement Customer', 'Voix Networks', '2026-02-01', '2026-02-28', 4650000, 350000, 5000000);

  const accountantToken = createTestToken(['Accounting']);

  const initial = await api('/api/accounting/invoices/INV-2026-910001/payments', { authToken: accountantToken });
  assert.equal(initial.status, 200);
  const initialBody = await initial.json();
  assert.equal(initialBody.settlement_status, 'unpaid');
  assert.equal(initialBody.outstanding_kobo, 5000000);
  assert.deepEqual(initialBody.payments, []);

  // A payment larger than the invoice is refused rather than trimmed: an
  // operator who is told "recorded" must be able to trust the figure.
  const overpay = await api('/api/accounting/invoices/INV-2026-910001/payments', {
    method: 'POST', authToken: accountantToken,
    body: { amount: '50000.01', paid_on: '2026-03-01', method: 'Transfer', reference: 'TRF-OVER' }
  });
  assert.equal(overpay.status, 400);

  const first = await api('/api/accounting/invoices/INV-2026-910001/payments', {
    method: 'POST', authToken: accountantToken,
    body: { amount: '20000', paid_on: '2026-03-01', method: 'Transfer', reference: 'TRF-001' }
  });
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.amount_paid_kobo, 2000000);
  assert.equal(firstBody.outstanding_kobo, 3000000);
  assert.equal(firstBody.settlement_status, 'part_paid');

  const second = await api('/api/accounting/invoices/INV-2026-910001/payments', {
    method: 'POST', authToken: accountantToken,
    body: { amount: '30000', paid_on: '2026-03-02', method: 'Cash' }
  });
  assert.equal(second.status, 201);
  const secondBody = await second.json();
  assert.equal(secondBody.outstanding_kobo, 0);
  assert.equal(secondBody.settlement_status, 'paid');

  // A settled invoice cannot take more money.
  const extra = await api('/api/accounting/invoices/INV-2026-910001/payments', {
    method: 'POST', authToken: accountantToken, body: { amount: '1', paid_on: '2026-03-03' }
  });
  assert.equal(extra.status, 400);

  // The cached column must equal the payment rows — this is the invariant that
  // keeps aging and statements cheap without letting them drift.
  const cached = db.prepare('SELECT amount_paid_kobo FROM invoices WHERE id = ?').get('INV-2026-910001').amount_paid_kobo;
  const summed = db.prepare('SELECT coalesce(sum(amount_kobo), 0) AS total FROM invoice_payments WHERE invoice_id = ?').get('INV-2026-910001').total;
  assert.equal(cached, summed);
  assert.equal(cached, 5000000);

  // The register exposes the derived settlement state.
  const register = await api('/api/accounting/invoices', { authToken: accountantToken });
  const listed = (await register.json()).find((invoice) => invoice.id === 'INV-2026-910001');
  assert.equal(listed.settlement_status, 'paid');
  assert.equal(listed.outstanding_kobo, 0);

  // Settled money must leave the aged receivables report.
  const aging = await api('/api/accounting/receivables/aging', { authToken: managerToken });
  const agingReport = await aging.json();
  const agedRow = agingReport.customers.find((customer) => customer.customer_id === settlementCustomerId);
  assert.ok(!agedRow || agedRow.outstanding_balance === 0, 'a fully paid invoice must not age');
  // The register and the aged report must agree on the *invoiced* debt, or
  // finance has two numbers and no way to pick between them. The aged report
  // legitimately also carries accounts that owe money with no issued invoice
  // (imported balances), so those rows are excluded from the comparison.
  const registerTotal = (await (await api('/api/accounting/invoices', { authToken: managerToken })).json())
    .filter((invoice) => invoice.status === 'issued')
    .reduce((total, invoice) => total + invoice.outstanding_kobo, 0);
  const agedInvoicedTotal = agingReport.customers
    .filter((customer) => customer.source !== 'account_balance')
    .reduce((total, customer) => total + customer.outstanding_balance, 0);
  assert.equal(registerTotal, agedInvoicedTotal, 'register and aging must agree on invoiced debt');
});

test('a payment can be reversed with a reason, and the reversal is audited', async () => {
  const accountantToken = createTestToken(['Accounting']);
  const before = db.prepare('SELECT amount_paid_kobo FROM invoices WHERE id = ?').get('INV-2026-910001');

  const payments = await (await api('/api/accounting/invoices/INV-2026-910001/payments', { authToken: accountantToken })).json();
  const target = payments.payments[0];
  assert.ok(target, 'there must be a payment to reverse');

  const withoutReason = await api(`/api/accounting/invoices/INV-2026-910001/payments/${target.id}`, {
    method: 'DELETE', authToken: accountantToken, body: { reason: 'no' }
  });
  assert.equal(withoutReason.status, 400);

  const reversed = await api(`/api/accounting/invoices/INV-2026-910001/payments/${target.id}`, {
    method: 'DELETE', authToken: accountantToken, body: { reason: 'Posted against the wrong invoice.' }
  });
  assert.equal(reversed.status, 200);
  const body = await reversed.json();
  assert.equal(body.amount_paid_kobo, before.amount_paid_kobo - target.amount_kobo);

  const audit = db.prepare(`SELECT action, new_value_json FROM audit_logs
    WHERE entity_type = 'invoice' AND entity_id = 'INV-2026-910001' AND action = 'INVOICE_PAYMENT_REVERSED'`).all();
  assert.equal(audit.length, 1);
  assert.match(audit[0].new_value_json, /wrong invoice/);
});

test('invoice payment routes are gated to finance roles and validate their input', async () => {
  assert.equal((await api('/api/accounting/invoices/INV-2026-910001/payments', { authToken: viewerToken })).status, 403);
  assert.equal((await api('/api/accounting/invoices/INV-2026-910001/payments', {
    method: 'POST', authToken: viewerToken, body: { amount: '1' }
  })).status, 403);

  const accountantToken = createTestToken(['Accounting']);
  assert.equal((await api('/api/accounting/invoices/NOT-AN-INVOICE/payments', { authToken: accountantToken })).status, 400);
  assert.equal((await api('/api/accounting/invoices/INV-2026-000999/payments', { authToken: accountantToken })).status, 404);
  for (const amount of ['', '0', '-5', 'abc', '-0.01']) {
    const response = await api('/api/accounting/invoices/INV-2026-910001/payments', {
      method: 'POST', authToken: accountantToken, body: { amount }
    });
    assert.equal(response.status, 400, `${amount} must be rejected`);
  }
});

test('a customer statement is a real PDF listing open invoices, and only finance roles may pull it', async () => {
  const denied = await api(`/api/accounting/receivables/${invoiceCustomerId}/statement.pdf`, { authToken: viewerToken });
  assert.equal(denied.status, 403);

  const missing = await api('/api/accounting/receivables/CUS-DOES-NOT-EXIST/statement.pdf', { authToken: managerToken });
  assert.equal(missing.status, 404);

  // Two issued invoices against the same account: one past due, one not.
  const insertInvoice = db.prepare(`
    INSERT INTO invoices (
      id, invoice_number, customer_id, customer_name, company_name, invoice_date, due_date,
      subtotal_kobo, vat_rate_bps, vat_kobo, total_kobo, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 750, ?, ?, 'issued')
  `);
  insertInvoice.run('INV-2026-900001', 'INV-2026-900001', invoiceCustomerId, 'Aged Balance Customer', 'Voix Networks', '2026-01-05', '2026-01-20', 3000000, 225000, 3225000);
  insertInvoice.run('INV-2026-900002', 'INV-2026-900002', invoiceCustomerId, 'Aged Balance Customer', 'Voix Networks', '2099-01-05', '2099-01-20', 1000000, 75000, 1075000);

  const response = await api(`/api/accounting/receivables/${invoiceCustomerId}/statement.pdf`, { authToken: managerToken });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /application\/pdf/);
  assert.match(response.headers.get('content-disposition') || '', /attachment; filename="statement-VN-AGE-001-\d{4}-\d{2}-\d{2}\.pdf"/);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const pdf = Buffer.from(await response.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(pdf.length > 1000, 'the statement should be more than an empty page');

  // The statement numbers its open invoices and totals them: the figures on the
  // document must come from the same rows the aging report reads.
  const text = extractPdfText(pdf);
  assert.match(text, /STATEMENT OF ACCOUNT/);
  assert.match(text, /Aged Balance Customer/);
  assert.match(text, /INV-2026-900001/);
  assert.match(text, /INV-2026-900002/);
  assert.match(text, /TOTAL OUTSTANDING/);
  assert.match(text, /NGN 43,000\.00/);
  // A future-dated invoice is listed but never reported as overdue.
  assert.match(text, /Not due/);
});

test('customer profile and payment writes return controlled errors for non-object request bodies', async () => {
  for (const endpoint of [
    '/api/crm/customers',
    `/api/crm/customers/${activeCustomerId}/payments`
  ]) {
    for (const body of [undefined, null, []]) {
      const response = await api(endpoint, { method: 'POST', authToken: managerToken, body });
      assert.equal(response.status, 400, `${endpoint} rejects ${String(body)}`);
      const responseText = await response.text();
      assert.ok((response.headers.get('content-type') || '').includes('application/json'), `${endpoint} returned ${responseText}`);
      const errorBody = JSON.parse(responseText);
      assert.equal(typeof errorBody.message, 'string');
      assert.ok(errorBody.message.length > 0);
      if (body === null) assert.equal(errorBody.message, 'Invalid request body.');
      else if (body !== undefined) assert.equal(errorBody.message, 'Request body must be a JSON object.');
    }
  }
});

test('subscription payments validate currency inputs and calculate VAT on the server', async () => {
  const testCustomerId = 'CUS-VAT-AUTH-001';
  db.prepare(`
    INSERT INTO customers (
      id, voix_no, name, customer_type, status, outstanding_balance, balance, amount_paid
    ) VALUES (?, ?, ?, 'FTTH', 'Suspended', 107.5, 107.5, 0)
  `).run(testCustomerId, 'VN-VAT-AUTH-001', 'Synthetic VAT Validation Customer');

  const response = await api(`/api/crm/customers/${testCustomerId}/payments`, {
    method: 'POST',
    authToken: managerToken,
    body: {
      entry_date: '2026-11-15',
      inv_no: 'VAT-AUTHORITATIVE-001',
      gross_amount: 107.5,
      vat_rate: 90,
      vat_amount: 101.25,
      net_amount: 6.25,
      is_vat_exempt: false,
      duration_months: 1
    }
  });
  assert.equal(response.status, 201);
  const payment = await response.json();
  const savedLedgerRow = db.prepare(`
    SELECT gross_amount, vat_rate, vat_amount, net_amount, is_vat_exempt, next_due_date
    FROM accounting_ledger WHERE id = ?
  `).get(payment.payment_id);
  assert.deepEqual(savedLedgerRow, {
    gross_amount: 107.5,
    vat_rate: 7.5,
    vat_amount: 7.5,
    net_amount: 100,
    is_vat_exempt: 0,
    next_due_date: '2026-12-15'
  });

  const paymentCountBeforeInvalidRequests = db.prepare(`
    SELECT COUNT(*) AS count FROM accounting_ledger WHERE customer_id = ?
  `).get(testCustomerId).count;
  for (const invalidPayment of [
    { entry_date: '2026-02-30', duration_months: 1, inv_no: 'VAT-INVALID-DATE' },
    { entry_date: '2026-11-15', duration_months: 1.5, inv_no: 'VAT-INVALID-DURATION' },
    { entry_date: '2026-11-15', duration_months: '', inv_no: 'VAT-EMPTY-DURATION' },
    { entry_date: '2026-11-15', duration_months: 1, inv_no: 'VAT-UNSAFE-AMOUNT', gross_amount: Number.MAX_VALUE }
  ]) {
    const invalidResponse = await api(`/api/crm/customers/${testCustomerId}/payments`, {
      method: 'POST',
      authToken: managerToken,
      body: {
        gross_amount: 50,
        is_vat_exempt: false,
        ...invalidPayment
      }
    });
    assert.equal(invalidResponse.status, 400);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounting_ledger WHERE customer_id = ?').get(testCustomerId).count,
    paymentCountBeforeInvalidRequests);
  assert.equal(db.prepare('SELECT outstanding_balance FROM customers WHERE id = ?').get(testCustomerId).outstanding_balance, 0);

  const duplicateReference = await api(`/api/crm/customers/${testCustomerId}/payments`, {
    method: 'POST',
    authToken: managerToken,
    body: {
      entry_date: '2026-11-15',
      inv_no: 'VAT-AUTHORITATIVE-001',
      gross_amount: 107.5,
      is_vat_exempt: false,
      duration_months: 1
    }
  });
  assert.equal(duplicateReference.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounting_ledger WHERE customer_id = ?').get(testCustomerId).count, 1);

  const automaticReferenceResponses = await Promise.all([1, 2].map(() => api(`/api/crm/customers/${testCustomerId}/payments`, {
    method: 'POST',
    authToken: managerToken,
    body: { entry_date: '2026-11-15', gross_amount: 10, duration_months: 0 }
  })));
  assert.deepEqual(automaticReferenceResponses.map((result) => result.status), [201, 201]);
  const automaticReferences = automaticReferenceResponses.map((result) => result.json());
  const paymentIds = (await Promise.all(automaticReferences)).map((result) => result.payment_id);
  const generatedReferences = paymentIds.map((paymentId) =>
    db.prepare('SELECT inv_no FROM accounting_ledger WHERE id = ?').get(paymentId).inv_no
  );
  assert.ok(generatedReferences.every((reference) => /^REC-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reference)));
  assert.equal(new Set(generatedReferences).size, 2);
});

test('NOC payment recording returns only the payment metadata needed by the client', async () => {
  const nocToken = createTestToken(['NOC']);
  const response = await api(`/api/crm/customers/${activeCustomerId}/payments`, {
    method: 'POST',
    authToken: nocToken,
    body: {
      entry_date: '2026-11-13',
      inv_no: 'NOC-MINIMAL-PAYMENT-001',
      gross_amount: 100,
      is_vat_exempt: true,
      duration_months: 1
    }
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['message', 'payment_id', 'next_due_date', 'warnings'].sort());
  assert.deepEqual(body.warnings, []);
  assert.equal(Object.hasOwn(body, 'customer'), false, 'a NOC payment response does not bypass the limited customer lookup');
  assert.equal(body.next_due_date, '2027-01-01');
  const savedPayment = db.prepare('SELECT gross_amount, vat_rate, vat_amount, net_amount, is_vat_exempt FROM accounting_ledger WHERE id = ?')
    .get(body.payment_id);
  assert.deepEqual(savedPayment, {
    gross_amount: 100,
    vat_rate: 0,
    vat_amount: 0,
    net_amount: 100,
    is_vat_exempt: 1
  });
});

test('accounting read endpoints return safe JSON and log errors when backing tables are unavailable', async () => {
  const failureCases = [
    {
      table: 'accounting_ledger',
      paths: [
        ['/api/accounting/summary', 'accounting_revenue_summary_could_not_be_loaded', 'Accounting revenue summary could not be loaded.'],
        ['/api/accounting/ledger', 'accounting_ledger_could_not_be_loaded', 'Accounting ledger could not be loaded.']
      ]
    },
    {
      table: 'invoices',
      paths: [['/api/accounting/invoices', 'invoice_list_could_not_be_loaded', 'Invoices could not be loaded.']]
    },
    {
      table: 'customers',
      paths: [['/api/accounting/receivables/aging', 'aged_receivables_report_failed', 'Aged receivables report could not be loaded.']]
    }
  ];
  const previousConsoleError = console.error;
  const logMessages = [];
  console.error = (message) => logMessages.push(message);
  let renamedTable = null;

  try {
    for (const { table, paths } of failureCases) {
      renamedTable = `${table}_unavailable_for_test`;
      db.exec(`ALTER TABLE ${table} RENAME TO ${renamedTable}`);
      for (const [pathname, expectedEvent, expectedMessage] of paths) {
        const response = await api(pathname, { authToken: managerToken });
        assert.equal(response.status, 500, pathname);
        assert.equal(response.headers.get('content-type')?.includes('application/json'), true, pathname);
        assert.deepEqual(await response.json(), { message: expectedMessage }, pathname);
        assert.equal(JSON.parse(logMessages.at(-1)).event, expectedEvent, pathname);
      }
      db.exec(`ALTER TABLE ${renamedTable} RENAME TO ${table}`);
      renamedTable = null;
    }
  } finally {
    if (renamedTable) db.exec(`ALTER TABLE ${renamedTable} RENAME TO ${renamedTable.replace('_unavailable_for_test', '')}`);
    console.error = previousConsoleError;
  }
});

test('profile history honors explicit owners and excludes ambiguous name-only records', async () => {
  const insertCustomer = db.prepare('INSERT INTO customers (id, name, voix_no) VALUES (?, ?, ?)');
  insertCustomer.run('PROFILE-OWNER-A', 'Synthetic Shared Profile', 'VN-PROFILE-A');
  insertCustomer.run('PROFILE-OWNER-B', 'Synthetic Shared Profile', 'VN-PROFILE-B');
  insertCustomer.run('PROFILE-OWNER-C', 'Synthetic Unique Profile', 'VN-PROFILE-C');
  const insertPayment = db.prepare(`INSERT INTO accounting_ledger (customer_id, reference_id, entry_date, customer_name, type, category, description, gross_amount, net_amount) VALUES (?, ?, '2026-01-01', ?, 'Income', 'Subscription', ?, 100, 100)`);
  insertPayment.run('PROFILE-OWNER-B', 'PROFILE-OWNER-A', 'Synthetic Shared Profile', 'Explicit B payment');
  insertPayment.run(null, null, 'Synthetic Shared Profile', 'Ambiguous payment');
  insertPayment.run(null, 'PROFILE-OWNER-A', 'Synthetic Shared Profile', 'Reference A payment');
  insertPayment.run(null, null, 'Synthetic Unique Profile', 'Unique legacy payment');
  insertPayment.run('PROFILE-OWNER-B', null, 'Synthetic Unique Profile', 'Explicit B with unique name');
  insertPayment.run(null, 'UNRELATED-REFERENCE', 'Synthetic Unique Profile', 'Unresolved reference payment');
  const insertDeployment = db.prepare(`INSERT INTO deployments (id, customer_id, customer_name, location, plan) VALUES (?, ?, ?, 'Synthetic location', 'Synthetic plan')`);
  insertDeployment.run('PROFILE-DEP-B', 'PROFILE-OWNER-B', 'Synthetic Shared Profile');
  insertDeployment.run('PROFILE-DEP-AMBIG', null, 'Synthetic Shared Profile');
  insertDeployment.run('PROFILE-DEP-UNIQUE', null, 'Synthetic Unique Profile');
  insertDeployment.run('PROFILE-DEP-MISMATCH', 'PROFILE-OWNER-B', 'Synthetic Unique Profile');
  const profile = async (id) => {
    const response = await api(`/api/crm/customers/${id}/profile`, { authToken: managerToken });
    assert.equal(response.status, 200);
    return response.json();
  };
  const a = await profile('PROFILE-OWNER-A');
  assert.deepEqual(a.payments.map((p) => p.description), ['Reference A payment']);
  assert.deepEqual(a.deployments, []);
  const b = await profile('PROFILE-OWNER-B');
  assert.deepEqual(new Set(b.payments.map((p) => p.description)), new Set(['Explicit B payment', 'Explicit B with unique name']));
  assert.deepEqual(new Set(b.deployments.map((d) => d.id)), new Set(['PROFILE-DEP-B', 'PROFILE-DEP-MISMATCH']));
  const c = await profile('PROFILE-OWNER-C');
  assert.deepEqual(c.payments.map((p) => p.description), ['Unique legacy payment']);
  assert.deepEqual(c.deployments.map((d) => d.id), ['PROFILE-DEP-UNIQUE']);
});

test('subscription payments reject stale or malformed selected customer identity', async () => {
  const id = 'CUS-PAY-IDENTITY-001';
  db.prepare('INSERT INTO customers (id, voix_no, name) VALUES (?, ?, ?)').run(id, 'VN-PAY-IDENTITY-001', 'Synthetic Payment Identity');
  const before = db.prepare('SELECT count(*) AS count FROM accounting_ledger').get().count;
  for (const [identity, expectedStatus] of [
    [{ expected_customer_name: 'Old name', expected_voix_no: 'VN-PAY-IDENTITY-001' }, 409],
    [{ expected_customer_name: 'Synthetic Payment Identity', expected_voix_no: 'OLD-NUMBER' }, 409],
    [{ expected_customer_name: 'Synthetic Payment Identity' }, 400]
  ]) {
    const response = await api(`/api/crm/customers/${id}/payments`, { method: 'POST', authToken: managerToken, body: { gross_amount: 100, ...identity } });
    assert.equal(response.status, expectedStatus);
  }
  assert.equal(db.prepare('SELECT count(*) AS count FROM accounting_ledger').get().count, before);
  const response = await api(`/api/crm/customers/${id}/payments`, { method: 'POST', authToken: managerToken, body: { gross_amount: 100, expected_customer_name: 'Synthetic Payment Identity', expected_voix_no: 'VN-PAY-IDENTITY-001' } });
  assert.equal(response.status, 201);
});
