/**
 * SLA breach notifications (integration test)
 *
 * Proves the two properties that make a proactive alert trustworthy: it is
 * created once (never once per refresh) and it disappears when the work it
 * complains about is finished.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-sla-notify-'));
process.env.DB_PATH = path.join(tempDirectory, 'sla-notify.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_sla_notify_secret';

const { default: db } = await import('../db.js');
const { syncSlaNotifications, SLA_NOTIFICATION_ROLES } = await import('./slaNotifications.js');

const dayOffset = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

function addUser(id, roles) {
  db.prepare(`INSERT INTO users (id, username, password, fullname, email, roles, is_active)
    VALUES (?, ?, 'x', ?, ?, ?, 1)`).run(id, id.toLowerCase(), id, `${id}@example.test`, JSON.stringify(roles));
}

function addTicket(id, { priority = 'Critical', status = 'Open', dateReceived, assignedTo = '' } = {}) {
  db.prepare(`INSERT INTO tickets (id, customer_name, title, category, priority, status, date_received, assigned_to)
    VALUES (?, ?, ?, 'Fiber cut', ?, ?, ?, ?)`)
    .run(id, `${id} Customer`, `Ticket ${id}`, priority, status, dateReceived, assignedTo);
}

const alerts = (userId) => db.prepare("SELECT * FROM notifications WHERE user_id = ? AND type = 'SLA' ORDER BY id").all(userId);

after(() => {
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('a late ticket raises one alert per eligible recipient and never duplicates it', () => {
  assert.ok(SLA_NOTIFICATION_ROLES.includes('Customer Service'));
  addUser('EMP-NOTIFY-NOC', ['NOC']);
  addUser('EMP-NOTIFY-SALES', ['Sales']);
  addTicket('TKT-NOTIFY-LATE', { dateReceived: dayOffset(10), assignedTo: 'NOC Officer' });

  const first = syncSlaNotifications(null);
  assert.ok(first.created > 0, 'the breach should create an alert');
  // Only the eligible recipient hears about it.
  assert.equal(alerts('EMP-NOTIFY-NOC').length, 1);
  assert.equal(alerts('EMP-NOTIFY-SALES').length, 0);

  const alert = alerts('EMP-NOTIFY-NOC')[0];
  assert.equal(alert.reference_id, 'TKT-NOTIFY-LATE');
  assert.match(alert.title, /^SLA breached: TKT-NOTIFY-LATE$/);
  assert.match(alert.message, /over its 4 hours commitment/);
  assert.match(alert.message, /Owner: NOC Officer/);

  // A second sweep is a no-op: refreshing the bell must not spam the desk.
  const second = syncSlaNotifications(null);
  assert.equal(second.created, 0);
  assert.equal(alerts('EMP-NOTIFY-NOC').length, 1);
});

test('a ticket that missed its first response raises an at-risk alert', () => {
  // Low priority has a two-day restoration window, so two days of age is only
  // about 40% consumed — but the 4-hour first response is long gone.
  addTicket('TKT-NOTIFY-RISK', { priority: 'Low', dateReceived: dayOffset(2) });
  syncSlaNotifications(null);
  const riskAlert = alerts('EMP-NOTIFY-NOC').find((row) => row.reference_id === 'TKT-NOTIFY-RISK');
  assert.ok(riskAlert, 'a ticket past its first-response promise should alert');
  assert.match(riskAlert.title, /^SLA at risk: TKT-NOTIFY-RISK$/);
  assert.match(riskAlert.message, /no first response inside 4 hours/);
});

test('a healthy ticket stays silent', () => {
  // Opened in the future (a scheduling edge case the clock must not misread as a
  // breach): zero business minutes elapsed, so nothing to shout about.
  addTicket('TKT-NOTIFY-FRESH', { priority: 'Critical', dateReceived: '2999-01-01' });
  syncSlaNotifications(null);
  assert.equal(alerts('EMP-NOTIFY-NOC').filter((row) => row.reference_id === 'TKT-NOTIFY-FRESH').length, 0);
});

test('resolving the ticket withdraws the unread alert', () => {
  db.prepare("UPDATE tickets SET status = 'Resolved', resolution_datetime = ? WHERE id = 'TKT-NOTIFY-LATE'")
    .run(`${dayOffset(0)} 09:00:00`);
  const result = syncSlaNotifications(null);
  assert.ok(result.withdrawn > 0);
  assert.equal(alerts('EMP-NOTIFY-NOC').filter((row) => row.reference_id === 'TKT-NOTIFY-LATE').length, 0);
});

test('a read alert is history and is never deleted', () => {
  db.prepare("UPDATE notifications SET is_read = 1 WHERE type = 'SLA'").run();
  db.prepare("UPDATE tickets SET status = 'Resolved' WHERE id = 'TKT-NOTIFY-RISK'").run();
  syncSlaNotifications(null);
  const archiveCount = db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE type = 'SLA' AND is_read = 1").get().count;
  assert.ok(archiveCount > 0);
  syncSlaNotifications(null);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE type = 'SLA' AND is_read = 1").get().count,
    archiveCount
  );
});
