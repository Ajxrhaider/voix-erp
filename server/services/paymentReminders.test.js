/**
 * payment Reminders (test)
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

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-payment-reminders-'));
process.env.DB_PATH = path.join(tempDirectory, 'payment-reminders-test.db');
process.env.NODE_ENV = 'test';
process.env.PAYMENT_DUE_NOTICE_DAYS = '7';

const { default: db } = await import('../db.js');
const { formatPaymentNoticeAmount, getPaymentReminderDays, notifyPaymentReceived, syncUpcomingPaymentNotifications } = await import('./paymentReminders.js');
const { getBusinessDateIso } = await import('../utils/businessDate.js');

function dateOffset(days) {
  const date = new Date(`${getBusinessDateIso()}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

after(() => {
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('payment reminder window defaults to seven days and is clamped to one through sixty', () => {
  const original = process.env.PAYMENT_DUE_NOTICE_DAYS;
  try {
    delete process.env.PAYMENT_DUE_NOTICE_DAYS;
    assert.equal(getPaymentReminderDays(), 7);

    process.env.PAYMENT_DUE_NOTICE_DAYS = '0';
    assert.equal(getPaymentReminderDays(), 1);
    process.env.PAYMENT_DUE_NOTICE_DAYS = '90';
    assert.equal(getPaymentReminderDays(), 60);
    process.env.PAYMENT_DUE_NOTICE_DAYS = 'not-a-number';
    assert.equal(getPaymentReminderDays(), 7);
  } finally {
    if (original === undefined) delete process.env.PAYMENT_DUE_NOTICE_DAYS;
    else process.env.PAYMENT_DUE_NOTICE_DAYS = original;
  }
});

test('sends due-soon, due-today, and overdue notices once to active payment-reminder recipients', () => {
  db.prepare('DELETE FROM notifications').run();
  db.prepare('UPDATE users SET roles = ?, is_active = 0 WHERE id = ?').run('[]', 'EMP-000');

  const insertUser = db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, is_active)
    VALUES (?, ?, 'test-password', ?, ?, ?)
  `);
  const recipients = [
    ['EMP-REM-CS', 'reminder.cs', 'Customer Service', ['Customer Service'], 1],
    ['EMP-REM-ACCOUNTING', 'reminder.accounting', 'Accounting', ['Accounting'], 1],
    ['EMP-REM-MANAGEMENT', 'reminder.management', 'Management', ['Management'], 1],
    ['EMP-REM-GM', 'reminder.gm', 'General Manager', ['GM'], 1],
    ['EMP-REM-DEV', 'reminder.dev', 'Developer', ['Dev'], 1],
    ['EMP-REM-NOC', 'reminder.noc', 'NOC', ['NOC'], 1],
    ['EMP-REM-INACTIVE', 'reminder.inactive', 'Inactive Accounting', ['Accounting'], 0]
  ];
  for (const [id, username, fullname, roles, isActive] of recipients) {
    insertUser.run(id, username, fullname, JSON.stringify(roles), isActive);
  }

  const insertCustomer = db.prepare(`
    INSERT INTO customers (id, voix_no, name, next_due_date, status)
    VALUES (?, ?, ?, ?, ?)
  `);
  const dueDates = {
    upcoming: dateOffset(7),
    today: dateOffset(0),
    overdue: dateOffset(-2)
  };
  const customers = [
    ['CUST-REM-UPCOMING', 'Due Soon Co', dueDates.upcoming, 'Active'],
    ['CUST-REM-TODAY', 'Due Today Co', dueDates.today, ' active '],
    ['CUST-REM-OVERDUE', 'Overdue Co', dueDates.overdue, 'Active'],
    ['CUST-REM-OUTSIDE', 'Outside Window Co', dateOffset(8), 'Active'],
    ['CUST-REM-INACTIVE', 'Inactive Co', dateOffset(2), 'Inactive'],
    ['CUST-REM-SUSPENDED', 'Suspended Co', dateOffset(2), 'Suspended'],
    ['CUST-REM-EXPIRED', 'Expired Co', dateOffset(2), 'Expired'],
    ['CUST-REM-UNSET', 'Unset Status Co', dateOffset(2), null],
    ['CUST-REM-INVALID-DATE', 'Invalid Date Co', 'not-a-date', 'Active']
  ];
  for (const [id, name, dueDate, status] of customers) {
    insertCustomer.run(id, `VN-${id}`, name, dueDate, status);
  }

  const emittedEvents = [];
  const io = { emit: (event) => emittedEvents.push(event) };
  assert.equal(syncUpcomingPaymentNotifications(io), 15);

  const notifications = db.prepare(`
    SELECT user_id, reference_id, title, message, type, is_read
    FROM notifications
    ORDER BY user_id, reference_id
  `).all();
  assert.equal(notifications.length, 15);
  assert.deepEqual(emittedEvents, ['erp-data-changed']);

  const activeRecipientIds = recipients.filter(([, , , , isActive]) => isActive)
    .filter(([, , , roles]) => roles.some((role) => ['Customer Service', 'Accounting', 'Management', 'GM', 'Dev'].includes(role)))
    .map(([id]) => id);
  for (const userId of activeRecipientIds) {
    assert.equal(notifications.filter((notification) => notification.user_id === userId).length, 3);
  }
  assert.equal(notifications.some((notification) => notification.user_id === 'EMP-REM-NOC'), false);
  assert.equal(notifications.some((notification) => notification.user_id === 'EMP-REM-INACTIVE'), false);

  const findNotification = (customerId) => notifications.find((notification) => notification.reference_id === customerId);
  assert.equal(findNotification('CUST-REM-UPCOMING').title, 'Subscription payment due soon');
  assert.equal(findNotification('CUST-REM-UPCOMING').message, `Due Soon Co (VN-CUST-REM-UPCOMING) is due in 7 days. Next due date: ${dueDates.upcoming}.`);
  assert.equal(findNotification('CUST-REM-TODAY').message, `Due Today Co (VN-CUST-REM-TODAY) is due today. Next due date: ${dueDates.today}.`);
  assert.equal(findNotification('CUST-REM-OVERDUE').title, 'Subscription payment overdue');
  assert.equal(findNotification('CUST-REM-OVERDUE').message, `Overdue Co (VN-CUST-REM-OVERDUE) is overdue by 2 days. Next due date: ${dueDates.overdue}.`);
  assert.ok(notifications.every((notification) => notification.type === 'Payment Due' && notification.is_read === 0));

  assert.equal(syncUpcomingPaymentNotifications(io), 0);
  assert.equal(db.prepare('SELECT count(*) AS count FROM notifications').get().count, 15);
  assert.deepEqual(emittedEvents, ['erp-data-changed']);
});

test('upcoming-payment notifications use the Lagos business day before UTC midnight', () => {
  const boundaryNow = new Date();
  boundaryNow.setUTCHours(23, 30, 0, 0);
  const businessToday = getBusinessDateIso(boundaryNow);
  // Isolate this time-travel test from customers created by earlier tests.
  // Advancing to Lagos midnight can bring their dates into the notice window.
  db.exec('SAVEPOINT lagos_boundary');
  db.prepare("UPDATE customers SET status = 'Inactive'").run();
  db.prepare(`
    INSERT INTO customers (id, voix_no, name, next_due_date, status)
    VALUES (?, ?, ?, ?, 'Active')
  `).run('CUST-REM-LAGOS-BOUNDARY', 'VN-LAGOS-BOUNDARY', 'Lagos Boundary Co', businessToday);

  const emittedEvents = [];
  const io = { emit: (event) => emittedEvents.push(event) };
  try {
    assert.equal(syncUpcomingPaymentNotifications(io, boundaryNow), 5);
    const messages = db.prepare(`
      SELECT message FROM notifications WHERE reference_id = 'CUST-REM-LAGOS-BOUNDARY'
    `).all();
    assert.equal(messages.length, 5);
    assert.ok(messages.every(({ message }) => message.includes('is due today.')));
    assert.equal(syncUpcomingPaymentNotifications(io, boundaryNow), 0);
    assert.deepEqual(emittedEvents, ['erp-data-changed']);
  } finally {
    db.exec('ROLLBACK TO lagos_boundary; RELEASE lagos_boundary');
  }
});

test('reconciles stale unread due notices while retaining already-read history', () => {
  const userId = 'EMP-REM-RECONCILE';
  const customerId = 'CUST-REM-RECONCILE';
  const readCustomerId = 'CUST-REM-RECONCILE-READ';
  const insertUser = db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, is_active)
    VALUES (?, ?, 'synthetic-test-hash', ?, ?, 1)
  `);
  const insertCustomer = db.prepare(`
    INSERT INTO customers (id, voix_no, name, next_due_date, status)
    VALUES (?, ?, ?, ?, 'Active')
  `);
  insertUser.run(userId, 'reminder.reconcile', 'Synthetic Reminder Reconciliation', JSON.stringify(['Accounting']));
  insertCustomer.run(customerId, 'VN-REM-RECONCILE', 'Rescheduled Co', dateOffset(2));
  insertCustomer.run(readCustomerId, 'VN-REM-RECONCILE-READ', 'Read Reminder Co', dateOffset(3));

  const emittedEvents = [];
  const io = { emit: (event) => emittedEvents.push(event) };
  try {
    syncUpcomingPaymentNotifications(io);
    assert.equal(db.prepare(`
      SELECT count(*) AS count FROM notifications
      WHERE user_id = ? AND reference_id IN (?, ?) AND type = 'Payment Due'
    `).get(userId, customerId, readCustomerId).count, 2);
    const readNotice = db.prepare(`
      SELECT id FROM notifications WHERE user_id = ? AND reference_id = ? AND type = 'Payment Due'
    `).get(userId, readCustomerId);
    assert.ok(readNotice);
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(readNotice.id);

    db.prepare('UPDATE customers SET next_due_date = ? WHERE id = ?').run(dateOffset(20), customerId);
    db.prepare("UPDATE customers SET status = 'Inactive' WHERE id = ?").run(readCustomerId);
    syncUpcomingPaymentNotifications(io);
    assert.equal(db.prepare('SELECT count(*) AS count FROM notifications WHERE user_id = ? AND reference_id = ?').get(userId, customerId).count, 0,
      'an unread alert is removed when the due date moves outside the reminder window');
    assert.equal(db.prepare('SELECT is_read FROM notifications WHERE id = ?').get(readNotice.id).is_read, 1,
      'already-read reminders are retained as history');

    const rescheduledDate = dateOffset(3);
    db.prepare('UPDATE customers SET next_due_date = ? WHERE id = ?').run(rescheduledDate, customerId);
    syncUpcomingPaymentNotifications(io);
    const rescheduled = db.prepare(`
      SELECT dedupe_key, message FROM notifications WHERE user_id = ? AND reference_id = ? AND is_read = 0
    `).get(userId, customerId);
    assert.equal(rescheduled.dedupe_key, `payment-due:${customerId}:${rescheduledDate}:${userId}`);
    assert.match(rescheduled.message, new RegExp(rescheduledDate));

    db.prepare("UPDATE customers SET status = 'Inactive' WHERE id = ?").run(customerId);
    syncUpcomingPaymentNotifications(io);
    assert.equal(db.prepare('SELECT count(*) AS count FROM notifications WHERE user_id = ? AND reference_id = ? AND is_read = 0').get(userId, customerId).count, 0,
      'an unread alert is removed when the customer is no longer active');

    db.prepare("UPDATE customers SET status = 'Active' WHERE id = ?").run(customerId);
    syncUpcomingPaymentNotifications(io);
    db.prepare('UPDATE users SET roles = ? WHERE id = ?').run(JSON.stringify(['Sales']), userId);
    syncUpcomingPaymentNotifications(io);
    assert.equal(db.prepare('SELECT count(*) AS count FROM notifications WHERE user_id = ? AND reference_id = ? AND is_read = 0').get(userId, customerId).count, 0,
      'an unread alert is removed when the user no longer has a reminder role');
    assert.equal(emittedEvents.length, 6, 'every insert or stale-alert cleanup notifies connected clients');
  } finally {
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM customers WHERE id IN (?, ?)').run(customerId, readCustomerId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }
});


test('unread payment reminders advance from due soon to overdue without changing read history', () => {
  db.exec('SAVEPOINT reminder_progress');
  try {
    db.prepare('UPDATE users SET is_active = 0').run();
    db.prepare("UPDATE customers SET status = 'Inactive'").run();
    db.prepare("INSERT INTO users (id, username, password, fullname, roles, is_active) VALUES (?, ?, 'synthetic', ?, ?, 1)")
      .run('EMP-REM-PROGRESS', 'reminder.progress', 'Progress', JSON.stringify(['Accounting']));
    db.prepare("INSERT INTO customers (id, voix_no, name, next_due_date, status) VALUES (?, ?, ?, ?, 'Active')")
      .run('CUST-REM-PROGRESS', 'VN-REM-PROGRESS', 'Progress Co', '2026-03-02');
    const events = [];
    const io = { emit: (event) => events.push(event) };
    const notice = () => db.prepare("SELECT title, message, is_read FROM notifications WHERE reference_id = ?").get('CUST-REM-PROGRESS');

    assert.equal(syncUpcomingPaymentNotifications(io, new Date('2026-03-01T12:00:00Z')), 1);
    assert.match(notice().message, /due in 1 day\./);
    assert.equal(syncUpcomingPaymentNotifications(io, new Date('2026-03-02T12:00:00Z')), 0);
    assert.match(notice().message, /due today\./);
    assert.equal(syncUpcomingPaymentNotifications(io, new Date('2026-03-03T12:00:00Z')), 0);
    assert.equal(notice().title, 'Subscription payment overdue');
    assert.match(notice().message, /overdue by 1 day\./);
    assert.equal(events.length, 3);
    syncUpcomingPaymentNotifications(io, new Date('2026-03-03T13:00:00Z'));
    assert.equal(events.length, 3);

    db.prepare("UPDATE notifications SET is_read = 1 WHERE reference_id = ?").run('CUST-REM-PROGRESS');
    syncUpcomingPaymentNotifications(io, new Date('2026-03-04T12:00:00Z'));
    assert.match(notice().message, /overdue by 1 day\./);
    assert.equal(events.length, 3);
  } finally {
    db.exec('ROLLBACK TO reminder_progress; RELEASE reminder_progress');
  }
});

test('payment-recorded notices spell amounts in NGN with two decimals, never a bare naira sign', () => {
  // A finance user reads these in the notification feed; the naira sign is
  // missing from some system fonts, so the message must use the ISO code.
  assert.equal(formatPaymentNoticeAmount(12500), 'NGN 12,500.00');
  assert.equal(formatPaymentNoticeAmount('12,500'), 'NGN 12,500.00');
  assert.equal(formatPaymentNoticeAmount(12500.5), 'NGN 12,500.50');
  assert.equal(formatPaymentNoticeAmount(null), 'NGN 0.00');
  assert.equal(formatPaymentNoticeAmount('not-a-number'), 'NGN 0.00');
  assert.ok(!formatPaymentNoticeAmount(12500).includes('\u20a6'), 'no naira glyph in a notification message');

  try {
    db.prepare('UPDATE users SET is_active = 0').run();
    db.prepare("INSERT INTO users (id, username, password, fullname, roles, is_active) VALUES (?, ?, 'synthetic', ?, ?, 1)")
      .run('EMP-NOTICE-FORMAT', 'notice.format', 'Notice Format', JSON.stringify(['Accounting']));
    notifyPaymentReceived({
      customer: { id: 'CUST-NOTICE-FORMAT', name: 'Notice Format Co', voix_no: 'VN-NOTICE-1' },
      amount: 12500,
      invoiceNumber: 'NOTICE-FORMAT-001'
    });
    const stored = db.prepare("SELECT message FROM notifications WHERE reference_id = ? AND type = 'Payment'").get('CUST-NOTICE-FORMAT');
    assert.ok(stored, 'accounting receives a payment notification');
    assert.equal(stored.message, 'NGN 12,500.00 payment recorded for Notice Format Co (VN-NOTICE-1).');
  } finally {
    db.prepare("DELETE FROM notifications WHERE reference_id = ?").run('CUST-NOTICE-FORMAT');
    db.prepare("DELETE FROM users WHERE id = ?").run('EMP-NOTICE-FORMAT');
  }
});
