/**
 * customer Reminder Preferences.integration (test)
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

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-reminder-preferences-'));
process.env.DB_PATH = path.join(tempDirectory, 'reminder-preferences.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_reminder_preferences_secret';
process.env.CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED = 'false';
process.env.SMTP_HOST = '';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.NIMC_ENVS_ENABLED = 'false';
process.env.NIMC_ENVS_AUTHORIZED = 'false';

const { default: db } = await import('../db.js');
const { default: customerRoutes } = await import('./customers.js');

const app = express();
app.use(express.json());
app.use('/api/crm/customers', customerRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionSequence = 0;

function createToken(id, roles) {
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, email, roles)
    VALUES (?, ?, 'test-password', ?, ?, ?)
  `).run(id, `${id.toLowerCase()}-user`, `${id} Tester`, `${id.toLowerCase()}@example.test`, JSON.stringify(roles));
  const sid = `REMINDER-PREF-SESSION-${++sessionSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)').run(sid, id, Date.now());
  return jwt.sign({ id, username: `${id.toLowerCase()}-user`, fullname: `${id} Tester`, roles, sid }, process.env.JWT_SECRET);
}

const customerServiceToken = createToken('EMP-REM-PREF-CS', ['Customer Service']);
const accountingToken = createToken('EMP-REM-PREF-ACCOUNTING', ['Accounting']);
const viewerToken = createToken('EMP-REM-PREF-SALES', ['Sales']);
db.prepare(`
  INSERT INTO customers (id, voix_no, name, email, status, next_due_date)
  VALUES ('CUS-REM-PREF-001', 'VN-REM-PREF-001', 'Synthetic Reminder Customer', 'customer@example.test', 'Active', '2026-12-31')
`).run();
db.prepare(`
  INSERT INTO customers (id, voix_no, name, status, next_due_date)
  VALUES ('CUS-REM-PREF-NO-EMAIL', 'VN-REM-PREF-002', 'Synthetic No Email Customer', 'Active', '2026-12-31')
`).run();

async function api(pathname, { method = 'GET', body, token = customerServiceToken } = {}) {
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

test('customer reminder email consent is role-gated, explicit, audited, and revocation cancels queued mail', async () => {
  const basePath = '/api/crm/customers/CUS-REM-PREF-001/payment-reminder-preferences';
  const initialResponse = await api(basePath);
  assert.equal(initialResponse.status, 200);
  const initial = await initialResponse.json();
  assert.equal(initial.email_reminders_enabled, false);
  assert.equal(initial.customer_email_present, true);
  assert.equal(initial.delivery_enabled, false);
  assert.deepEqual(initial.reminder_days_before, [7, 3, 1]);

  assert.equal((await api(basePath, { token: viewerToken })).status, 403);
  assert.equal((await api(basePath, { token: accountingToken })).status, 200);

  const noConsent = await api(basePath, {
    method: 'PATCH',
    body: { email_reminders_enabled: true, consent_confirmed: false, consent_source: 'written' }
  });
  assert.equal(noConsent.status, 400);

  const noSource = await api(basePath, {
    method: 'PATCH',
    body: { email_reminders_enabled: true, consent_confirmed: true, consent_source: 'unknown' }
  });
  assert.equal(noSource.status, 400);

  const enabledResponse = await api(basePath, {
    method: 'PATCH',
    body: { email_reminders_enabled: true, consent_confirmed: true, consent_source: 'written' }
  });
  assert.equal(enabledResponse.status, 200);
  const enabled = await enabledResponse.json();
  assert.equal(enabled.preferences.email_reminders_enabled, true);
  assert.equal(enabled.preferences.consent_source, 'written');
  assert.equal(enabled.preferences.email_matches_current, true);
  assert.equal(enabled.preferences.delivery_enabled, false, 'recording consent does not turn on backend delivery');
  const savedPreference = db.prepare('SELECT * FROM customer_payment_reminder_preferences WHERE customer_id = ?').get('CUS-REM-PREF-001');
  assert.equal(savedPreference.consented_email, 'customer@example.test');
  assert.equal(savedPreference.consent_recorded_by, 'EMP-REM-PREF-CS');
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM audit_logs
    WHERE entity_type = 'customer_payment_reminder_preferences'
      AND action = 'CUSTOMER_PAYMENT_EMAIL_REMINDERS_OPTED_IN'
  `).get().count, 1);
  const optInAudit = db.prepare(`
    SELECT old_value_json, new_value_json FROM audit_logs
    WHERE entity_type = 'customer_payment_reminder_preferences'
      AND action = 'CUSTOMER_PAYMENT_EMAIL_REMINDERS_OPTED_IN'
  `).get();
  assert.equal(`${optInAudit.old_value_json || ''}${optInAudit.new_value_json || ''}`.includes('customer@example.test'), false);

  db.prepare(`
    INSERT INTO customer_payment_reminder_outbox (customer_id, due_date, days_before, recipient_email)
    VALUES ('CUS-REM-PREF-001', '2026-12-31', 7, 'customer@example.test')
  `).run();
  const disabledResponse = await api(basePath, {
    method: 'PATCH', body: { email_reminders_enabled: false }
  });
  assert.equal(disabledResponse.status, 200);
  assert.equal((await disabledResponse.json()).preferences.email_reminders_enabled, false);
  assert.equal(db.prepare(`
    SELECT status FROM customer_payment_reminder_outbox WHERE customer_id = 'CUS-REM-PREF-001'
  `).get().status, 'cancelled');
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM audit_logs
    WHERE entity_type = 'customer_payment_reminder_preferences'
      AND action = 'CUSTOMER_PAYMENT_EMAIL_REMINDERS_OPTED_OUT'
  `).get().count, 1);
});

test('email reminder consent cannot be enabled without a valid customer email address', async () => {
  const noEmailResponse = await api('/api/crm/customers/CUS-REM-PREF-NO-EMAIL/payment-reminder-preferences', {
    method: 'PATCH',
    body: { email_reminders_enabled: true, consent_confirmed: true, consent_source: 'verbal' }
  });
  assert.equal(noEmailResponse.status, 400);

  db.prepare("UPDATE customers SET email = 'not-an-email' WHERE id = 'CUS-REM-PREF-NO-EMAIL'").run();
  const invalidEmailResponse = await api('/api/crm/customers/CUS-REM-PREF-NO-EMAIL/payment-reminder-preferences', {
    method: 'PATCH',
    body: { email_reminders_enabled: true, consent_confirmed: true, consent_source: 'customer_request' }
  });
  assert.equal(invalidEmailResponse.status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customer_payment_reminder_preferences WHERE customer_id = ?').get('CUS-REM-PREF-NO-EMAIL').count, 0);
});
