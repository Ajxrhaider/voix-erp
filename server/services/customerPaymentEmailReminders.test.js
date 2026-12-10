/**
 * customer Payment Email Reminders (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-customer-email-reminders-'));
process.env.DB_PATH = path.join(tempDirectory, 'customer-email-reminders.db');
process.env.NODE_ENV = 'test';
process.env.CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED = 'true';
process.env.SMTP_HOST = 'smtp.example.test';
process.env.SMTP_USER = 'synthetic-sender@example.test';
process.env.SMTP_PASS = 'not-a-real-password';

const { default: db } = await import('../db.js');
const {
  areCustomerPaymentEmailRemindersEnabled,
  syncCustomerPaymentEmailReminders
} = await import('./customerPaymentEmailReminders.js');
const { getBusinessDateIso } = await import('../utils/businessDate.js');

const now = new Date();
now.setUTCHours(12, 0, 0, 0);
function dateOffset(days) {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addCustomer({ id, daysUntilDue, email, status = 'Active', consentEmail = email, optedIn = true }) {
  db.prepare(`
    INSERT INTO customers (id, voix_no, name, email, status, next_due_date)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, `VN-${id}`, `Synthetic ${id}`, email, status, dateOffset(daysUntilDue));
  db.prepare(`
    INSERT INTO customer_payment_reminder_preferences (
      customer_id, email_enabled, consented_email, consent_recorded_at, consent_source
    ) VALUES (?, ?, ?, CURRENT_TIMESTAMP, 'written')
  `).run(id, optedIn ? 1 : 0, consentEmail);
}

after(() => {
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('email reminder day calculations follow Lagos midnight before UTC rolls over', async () => {
  const boundaryNow = new Date(now);
  boundaryNow.setUTCHours(23, 30, 0, 0);
  const businessToday = getBusinessDateIso(boundaryNow);
  addCustomer({ id: 'CUS-REM-LAGOS-TODAY', daysUntilDue: 1, email: 'lagos-today@example.test' });
  assert.equal(dateOffset(1), businessToday);

  const deliveries = [];
  try {
    const result = await syncCustomerPaymentEmailReminders({
      now: boundaryNow,
      emailSender: async (to, subject) => { deliveries.push({ to, subject }); return true; }
    });
    assert.deepEqual(result, { queued: 0, sent: 0, failed: 0, disabled: false });
    assert.deepEqual(deliveries, []);
  } finally {
    db.prepare('DELETE FROM customer_payment_reminder_outbox WHERE customer_id = ?').run('CUS-REM-LAGOS-TODAY');
    db.prepare('DELETE FROM customer_payment_reminder_preferences WHERE customer_id = ?').run('CUS-REM-LAGOS-TODAY');
    db.prepare('DELETE FROM customers WHERE id = ?').run('CUS-REM-LAGOS-TODAY');
  }
});

test('email reminders queue only exact 7/3/1-day dates for active, opted-in customers and send once', async () => {
  assert.equal(areCustomerPaymentEmailRemindersEnabled(), true);
  addCustomer({ id: 'CUS-REM-7', daysUntilDue: 7, email: 'seven@example.test' });
  addCustomer({ id: 'CUS-REM-3', daysUntilDue: 3, email: 'three@example.test' });
  addCustomer({ id: 'CUS-REM-1', daysUntilDue: 1, email: 'one@example.test' });
  addCustomer({ id: 'CUS-REM-2', daysUntilDue: 2, email: 'not-scheduled@example.test' });
  addCustomer({ id: 'CUS-REM-OVERDUE', daysUntilDue: -1, email: 'overdue@example.test' });
  addCustomer({ id: 'CUS-REM-INACTIVE', daysUntilDue: 3, email: 'inactive@example.test', status: 'Suspended' });
  addCustomer({ id: 'CUS-REM-OPT-OUT', daysUntilDue: 3, email: 'opt-out@example.test', optedIn: false });
  addCustomer({ id: 'CUS-REM-OLD-EMAIL', daysUntilDue: 3, email: 'current@example.test', consentEmail: 'previous@example.test' });

  const deliveries = [];
  const emailSender = async (to, subject, text) => {
    deliveries.push({ to, subject, text });
    return true;
  };
  const result = await syncCustomerPaymentEmailReminders({ now, emailSender });
  assert.deepEqual(result, { queued: 3, sent: 3, failed: 0, disabled: false });
  assert.deepEqual(deliveries.map((delivery) => delivery.to).sort(), [
    'one@example.test', 'seven@example.test', 'three@example.test'
  ]);
  assert.ok(deliveries.every((delivery) => /subscription payment due in (1 day|3 days|7 days)/i.test(delivery.subject)));
  assert.ok(deliveries.every((delivery) => /not a receipt/i.test(delivery.text)));
  assert.ok(deliveries.every((delivery) => !/https?:\/\//i.test(delivery.text)), 'reminders do not invent or include a payment link');

  const sentRows = db.prepare(`
    SELECT customer_id, days_before, status, attempt_count, recipient_email
    FROM customer_payment_reminder_outbox ORDER BY days_before DESC
  `).all();
  assert.deepEqual(sentRows.map(({ customer_id, days_before, status, attempt_count }) => ({ customer_id, days_before, status, attempt_count })), [
    { customer_id: 'CUS-REM-7', days_before: 7, status: 'sent', attempt_count: 1 },
    { customer_id: 'CUS-REM-3', days_before: 3, status: 'sent', attempt_count: 1 },
    { customer_id: 'CUS-REM-1', days_before: 1, status: 'sent', attempt_count: 1 }
  ]);
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM audit_logs
    WHERE entity_type = 'customer_payment_reminder' AND action = 'CUSTOMER_PAYMENT_REMINDER_EMAIL_SENT'
  `).get().count, 3);
  assert.equal(db.prepare(`
    SELECT new_value_json FROM audit_logs
    WHERE entity_type = 'customer_payment_reminder' LIMIT 1
  `).get().new_value_json.includes('seven@example.test'), false, 'audit entries mask customer email addresses');

  const repeated = await syncCustomerPaymentEmailReminders({ now, emailSender });
  assert.deepEqual(repeated, { queued: 0, sent: 0, failed: 0, disabled: false });
  assert.equal(deliveries.length, 3, 'repeated sweeps do not resend already delivered reminders');
});

test('email delivery retries are bounded and stale reminders are cancelled when a due date changes', async () => {
  addCustomer({ id: 'CUS-REM-RETRY', daysUntilDue: 1, email: 'retry@example.test' });
  let attempts = 0;
  const failEmail = async () => { attempts += 1; return false; };
  const first = await syncCustomerPaymentEmailReminders({ now, emailSender: failEmail });
  assert.deepEqual(first, { queued: 1, sent: 0, failed: 0, disabled: false });
  assert.equal(db.prepare(`SELECT status FROM customer_payment_reminder_outbox WHERE customer_id = 'CUS-REM-RETRY'`).get().status, 'pending');

  for (let attempt = 2; attempt <= 5; attempt += 1) {
    db.prepare(`UPDATE customer_payment_reminder_outbox SET last_attempt_at = '2000-01-01 00:00:00' WHERE customer_id = 'CUS-REM-RETRY'`).run();
    const retry = await syncCustomerPaymentEmailReminders({ now, emailSender: failEmail });
    assert.equal(retry.failed, attempt === 5 ? 1 : 0);
  }
  assert.equal(attempts, 5);
  const failedRow = db.prepare(`SELECT status, attempt_count FROM customer_payment_reminder_outbox WHERE customer_id = 'CUS-REM-RETRY'`).get();
  assert.deepEqual(failedRow, { status: 'failed', attempt_count: 5 });

  addCustomer({ id: 'CUS-REM-STALE', daysUntilDue: 3, email: 'stale@example.test' });
  await syncCustomerPaymentEmailReminders({ now, emailSender: failEmail });
  db.prepare(`UPDATE customers SET next_due_date = ? WHERE id = 'CUS-REM-STALE'`).run(dateOffset(4));
  db.prepare(`UPDATE customer_payment_reminder_outbox SET last_attempt_at = '2000-01-01 00:00:00' WHERE customer_id = 'CUS-REM-STALE'`).run();
  await syncCustomerPaymentEmailReminders({ now, emailSender: failEmail });
  const staleRow = db.prepare(`SELECT status FROM customer_payment_reminder_outbox WHERE customer_id = 'CUS-REM-STALE'`).get();
  assert.equal(staleRow.status, 'cancelled');
});

test('email reminders fail closed without the explicit backend flag and SMTP configuration', async () => {
  const oldEnabled = process.env.CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED;
  const oldHost = process.env.SMTP_HOST;
  try {
    process.env.CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED = 'false';
    assert.equal(areCustomerPaymentEmailRemindersEnabled(), false);
    assert.deepEqual(await syncCustomerPaymentEmailReminders({ now, emailSender: async () => { throw new Error('must not send'); } }), {
      queued: 0, sent: 0, failed: 0, disabled: true
    });
    process.env.CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED = 'true';
    process.env.SMTP_HOST = '';
    assert.equal(areCustomerPaymentEmailRemindersEnabled(), false);
  } finally {
    process.env.CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED = oldEnabled;
    process.env.SMTP_HOST = oldHost;
  }
});
