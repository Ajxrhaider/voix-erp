/**
 * test Data Reset.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-test-reset-'));
process.env.DB_PATH = path.join(tempDirectory, 'test-reset.db');
process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';
process.env.ENABLE_TEST_DATA_RESET = 'true';
process.env.JWT_SECRET = 'voix_test_reset_secret';

const { default: db } = await import('../db.js');
const { default: resetRoutes } = await import('./testDataReset.js');

const app = express();
app.use(express.json());
app.use('/api/admin/test-data-reset', resetRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionSequence = 0;

function createToken({ id, username, roles, fullname }) {
  const sid = `RESET-SESSION-${++sessionSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sid, id, Date.now());
  return jwt.sign({ id, username, roles, fullname, sid }, process.env.JWT_SECRET);
}

const adminToken = createToken({
  id: 'EMP-000', username: 'admin', roles: ['Admin', 'Dev', 'Management'], fullname: 'Test Admin'
});
const blockedUserId = 'EMP-RESET-SALES';
db.prepare(`
  INSERT INTO users (id, username, password, fullname, roles)
  VALUES (?, ?, ?, ?, ?)
`).run(blockedUserId, 'reset-sales', bcrypt.hashSync('sales-test-password', 4), 'Sales Test', JSON.stringify(['Sales']));
const salesToken = createToken({
  id: blockedUserId, username: 'reset-sales', roles: ['Sales'], fullname: 'Sales Test'
});

for (const [id, username, role] of [
  ['EMP-RESET-MANAGEMENT', 'reset-management', 'Management'],
  ['EMP-RESET-GM', 'reset-gm', 'GM']
]) {
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, username, bcrypt.hashSync(`${username}-password`, 4), username, JSON.stringify([role]));
}
const managementToken = createToken({
  id: 'EMP-RESET-MANAGEMENT', username: 'reset-management', roles: ['Management'], fullname: 'reset-management'
});
const gmToken = createToken({
  id: 'EMP-RESET-GM', username: 'reset-gm', roles: ['GM'], fullname: 'reset-gm'
});
const preservedUsersBeforeReset = db.prepare(`
  SELECT id, username, password, fullname, roles, is_active FROM users ORDER BY id ASC
`).all();

async function api(pathname, { method = 'GET', body, token = adminToken } = {}) {
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('test reset is opt-in, privileged, preserves all users, and clears imported/business/audit data', async () => {
  const statusResponse = await api('/api/admin/test-data-reset/status');
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.equal(status.enabled, true);
  assert.equal(status.freshAdminResetEnabled, false);

  const deniedStatus = await api('/api/admin/test-data-reset/status', { token: salesToken });
  assert.equal(deniedStatus.status, 403);
  assert.equal((await api('/api/admin/test-data-reset/status', { token: managementToken })).status, 200);
  assert.equal((await api('/api/admin/test-data-reset/status', { token: gmToken })).status, 200);

  db.prepare(`
    INSERT INTO customers (id, voix_no, name, status, outstanding_balance, balance, amount_paid)
    VALUES ('CUST-RESET-001', 'VN-RESET-001', 'Synthetic Reset Customer', 'Suspended', 100, 100, 0)
  `).run();
  db.prepare(`
    INSERT INTO accounting_ledger (
      customer_id, entry_date, inv_no, customer_name, customer_type, type, category,
      description, gross_amount, net_amount, payment_mode
    ) VALUES ('CUST-RESET-001', '2026-11-13', 'INV-RESET-001', 'Synthetic Reset Customer',
      'FTTH', 'Income', 'Test Income', 'Synthetic reset fixture', 100, 100, 'Test')
  `).run();
  db.prepare('INSERT INTO invoice_sequences (invoice_year, next_number) VALUES (2026, 2)').run();
  db.prepare(`
    INSERT INTO invoices (
      id, invoice_number, customer_id, customer_name, company_name, invoice_date, due_date,
      subtotal_kobo, vat_rate_bps, vat_kobo, total_kobo, created_by_user_id, created_by_label
    ) VALUES (
      'INV-2026-000001', 'INV-2026-000001', 'CUST-RESET-001', 'Synthetic Reset Customer',
      'Voix Networks', '2026-11-13', '2026-11-30', 10000, 750, 750, 10750, 'EMP-000', 'Test Admin'
    )
  `).run();
  db.prepare(`
    INSERT INTO invoice_items (invoice_id, line_number, description, quantity_milli, unit_price_kobo, line_subtotal_kobo)
    VALUES ('INV-2026-000001', 1, 'Synthetic reset invoice item', 1000, 10000, 10000)
  `).run();
  db.prepare(`
    INSERT INTO customer_payment_reminder_preferences (
      customer_id, email_enabled, consented_email, consent_recorded_at, consent_recorded_by, consent_source
    ) VALUES ('CUST-RESET-001', 1, 'reset@example.test', '2026-11-13T00:00:00.000Z', 'EMP-000', 'written')
  `).run();
  db.prepare(`
    INSERT INTO customer_payment_reminder_outbox (
      customer_id, due_date, days_before, recipient_email, status
    ) VALUES ('CUST-RESET-001', '2026-11-20', 7, 'reset@example.test', 'pending')
  `).run();
  const archive = db.prepare(`
    INSERT INTO import_archives (original_name, sha256, mime_type, file_data)
    VALUES ('synthetic.csv', 'test-reset-sha256', 'text/csv', ?)
  `).run(Buffer.from('synthetic test import'));
  db.prepare(`
    INSERT INTO legacy_import_rows (archive_id, sheet_name, source_row_number, record_kind, row_data_json)
    VALUES (?, 'Customers', 2, 'customer', ?)
  `).run(Number(archive.lastInsertRowid), JSON.stringify({ name: 'Synthetic Reset Customer' }));
  db.prepare(`
    INSERT INTO customer_nin_records (
      customer_id, nin_ciphertext, nin_iv, nin_auth_tag, nin_last4,
      consent_recorded_at, consent_recorded_by
    ) VALUES ('CUST-RESET-001', 'synthetic-ciphertext', 'synthetic-iv', 'synthetic-tag', '1234',
      '2026-11-13T00:00:00.000Z', 'EMP-000')
  `).run();
  db.prepare(`
    INSERT INTO notifications (user_id, title, message, type)
    VALUES ('EMP-000', 'Synthetic reset notification', 'Test only', 'System')
  `).run();

  assert.ok(db.prepare('SELECT id FROM audit_logs WHERE entity_type = ?').get('customer_financials'));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customer_nin_records').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM legacy_import_rows').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM invoices').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM invoice_items').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM invoice_sequences').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customer_payment_reminder_preferences').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customer_payment_reminder_outbox').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 4);

  const missingConfirmation = await api('/api/admin/test-data-reset/wipe', {
    method: 'POST', body: { currentPassword: 'admin123', confirmationText: 'WIPE' }
  });
  assert.equal(missingConfirmation.status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customers').get().count, 1);

  const wrongPassword = await api('/api/admin/test-data-reset/wipe', {
    method: 'POST', body: { currentPassword: 'wrong-password', confirmationText: 'WIPE TEST DATA' }
  });
  assert.equal(wrongPassword.status, 401);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customers').get().count, 1);

  const deniedWipe = await api('/api/admin/test-data-reset/wipe', {
    method: 'POST', token: salesToken,
    body: { currentPassword: 'sales-test-password', confirmationText: 'WIPE TEST DATA' }
  });
  assert.equal(deniedWipe.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customers').get().count, 1);

  const originalAdminRoles = preservedUsersBeforeReset.find((user) => user.id === 'EMP-000').roles;
  db.prepare('UPDATE users SET roles = ? WHERE id = ?').run(JSON.stringify(['Sales']), 'EMP-000');
  const staleAdminRoleWipe = await api('/api/admin/test-data-reset/wipe', {
    method: 'POST', body: { currentPassword: 'admin123', confirmationText: 'WIPE TEST DATA' }
  });
  assert.equal(staleAdminRoleWipe.status, 403, 'a stale privileged token cannot reset after current database roles are revoked');
  db.prepare('UPDATE users SET roles = ? WHERE id = ?').run(originalAdminRoles, 'EMP-000');

  const resetResponse = await api('/api/admin/test-data-reset/wipe', {
    method: 'POST', body: { currentPassword: 'admin123', confirmationText: 'WIPE TEST DATA' }
  });
  assert.equal(resetResponse.status, 200);
  const result = await resetResponse.json();
  assert.equal(result.usersPreserved, true);
  assert.equal(result.encryptedBackupFilesPreserved, true);
  assert.equal(result.freshAdminResetEnabled, false);
  assert.ok(result.clearedTables.includes('customers'));
  assert.ok(result.clearedTables.includes('import_archives'));
  assert.ok(result.clearedTables.includes('invoices'));
  assert.ok(result.clearedTables.includes('invoice_items'));
  assert.ok(result.clearedTables.includes('invoice_sequences'));
  assert.ok(result.clearedTables.includes('customer_payment_reminder_preferences'));
  assert.ok(result.clearedTables.includes('customer_payment_reminder_outbox'));
  assert.ok(result.clearedTables.includes('audit_logs'));

  assert.deepEqual(
    db.prepare('SELECT id, username, password, fullname, roles, is_active FROM users ORDER BY id ASC').all(),
    preservedUsersBeforeReset,
    'all existing accounts, credentials, roles, and active states are preserved'
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM user_sessions').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customers').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customer_nin_records').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounting_ledger').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM invoices').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM invoice_items').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM invoice_sequences').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customer_payment_reminder_preferences').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customer_payment_reminder_outbox').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM import_archives').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM legacy_import_rows').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM notifications').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_sequence WHERE name = 'audit_logs'").get().count, 0);

  // Normal audited writes must still work after resetting and restoring audit immutability.
  db.prepare("INSERT INTO customers (id, name, status) VALUES ('CUST-AFTER-RESET', 'Post-reset test row', 'Active')").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = 'customer_financials'").get().count, 1);
  assert.throws(() => db.prepare('DELETE FROM audit_logs').run(), /immutable/);

  const revokedTokenResponse = await api('/api/admin/test-data-reset/status');
  assert.equal(revokedTokenResponse.status, 401, 'the reset revokes all sessions, including the caller');
});

test('test reset is on by default and switched off only by an explicit flag or APP_ENV=production', async () => {
  const previousEnabled = process.env.ENABLE_TEST_DATA_RESET;
  const previousEnvironment = process.env.APP_ENV;
  const previousNodeEnvironment = process.env.NODE_ENV;

  try {
    const freshAdminToken = createToken({
      id: 'EMP-000', username: 'admin', roles: ['Admin', 'Dev', 'Management'], fullname: 'Test Admin'
    });
    const unauthorized = await api('/api/admin/test-data-reset/status', { token: '' });
    assert.equal(unauthorized.status, 401);

    // A hosted API runs with NODE_ENV=production and no reset variables set.
    // That is the deployment this control has to work on, so it stays enabled.
    delete process.env.ENABLE_TEST_DATA_RESET;
    delete process.env.APP_ENV;
    process.env.NODE_ENV = 'production';
    const hostedDefault = await api('/api/admin/test-data-reset/status', { token: freshAdminToken });
    assert.equal(hostedDefault.status, 200);
    assert.equal((await hostedDefault.json()).enabled, true, 'NODE_ENV=production alone must not disable the reset');

    process.env.ENABLE_TEST_DATA_RESET = 'false';
    const explicitlyOff = await api('/api/admin/test-data-reset/status', { token: freshAdminToken });
    assert.equal(explicitlyOff.status, 200);
    assert.equal((await explicitlyOff.json()).enabled, false, 'the flag is the kill switch');

    process.env.ENABLE_TEST_DATA_RESET = '0';
    assert.equal((await (await api('/api/admin/test-data-reset/status', { token: freshAdminToken })).json()).enabled, false);

    delete process.env.ENABLE_TEST_DATA_RESET;
    process.env.APP_ENV = 'production';
    const productionLabel = await api('/api/admin/test-data-reset/status', { token: freshAdminToken });
    assert.equal(productionLabel.status, 200);
    assert.equal((await productionLabel.json()).enabled, false, 'an explicit production label disables it');

    process.env.APP_ENV = 'development';
    process.env.ENABLE_TEST_DATA_RESET = 'true';
    assert.equal((await (await api('/api/admin/test-data-reset/status', { token: freshAdminToken })).json()).enabled, true);

    process.env.ENABLE_TEST_DATA_RESET = 'false';
    process.env.APP_ENV = 'production';
    const blocked = await api('/api/admin/test-data-reset/wipe', {
      method: 'POST', token: freshAdminToken,
      body: { currentPassword: 'admin123', confirmationText: 'WIPE TEST DATA' }
    });
    assert.equal(blocked.status, 403);
  } finally {
    if (previousEnabled === undefined) delete process.env.ENABLE_TEST_DATA_RESET;
    else process.env.ENABLE_TEST_DATA_RESET = previousEnabled;
    if (previousEnvironment === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previousEnvironment;
    if (previousNodeEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnvironment;
  }
});
