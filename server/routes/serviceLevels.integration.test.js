/**
 * Service-level agreement API (integration test)
 *
 * Drives the real router against a disposable SQLite file: role gating, the
 * business-clock arithmetic end to end, breach counting, the window filter and
 * the open-only switch. The pure clock itself is unit tested in
 * `shared/sla.test.js`; this file proves the route wiring and the SQL window.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-sla-'));
process.env.DB_PATH = path.join(tempDirectory, 'sla-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_sla_secret';

const { default: db } = await import('../db.js');
const { default: serviceLevelRoutes } = await import('./serviceLevels.js');
const app = express();
app.use(express.json());
app.use('/api/sla', serviceLevelRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionNumber = 0;

function createToken(user, roles) {
  const sessionId = `SLA-SESSION-${++sessionNumber}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, user.id, Date.now());
  return jwt.sign({ id: user.id, username: user.username, fullname: user.fullname, roles, sid: sessionId }, process.env.JWT_SECRET);
}

const staff = [
  { id: 'EMP-SLA-NOC', username: 'sla-noc', fullname: 'NOC Officer', roles: ['NOC'] },
  { id: 'EMP-SLA-HR', username: 'sla-hr', fullname: 'HR Officer', roles: ['HR'] },
  { id: 'EMP-SLA-SALES', username: 'sla-sales', fullname: 'Sales Rep', roles: ['Sales'] }
];
for (const person of staff) {
  db.prepare(`INSERT INTO users (id, username, password, fullname, email, roles, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)`).run(
    person.id, person.username, 'x', person.fullname, `${person.username}@example.test`, JSON.stringify(person.roles)
  );
}
const nocToken = createToken(staff[0], staff[0].roles);
const hrToken = createToken(staff[1], staff[1].roles);
const salesToken = createToken(staff[2], staff[2].roles);

async function api(pathname, { token = nocToken } = {}) {
  return fetch(`${baseUrl}/api/sla${pathname}`, { headers: { Authorization: `Bearer ${token}` } });
}

const dayOffset = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

function insertTicket(id, { priority = 'High', status = 'Open', dateReceived, resolutionDatetime = null } = {}) {
  db.prepare(`INSERT INTO tickets (
      id, customer_name, title, category, priority, status, date_received, resolution_datetime
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, 'SLA Test Customer', `Ticket ${id}`, 'Fiber cut', priority, status, dateReceived, resolutionDatetime
  );
}

// Two tickets inside the window (one already late, one fresh) and one ancient
// ticket that the default 90-day window must exclude.
insertTicket('TKT-SLA-OLD', { priority: 'Critical', status: 'Open', dateReceived: dayOffset(200) });
insertTicket('TKT-SLA-LATE', { priority: 'Critical', status: 'Open', dateReceived: dayOffset(5) });
insertTicket('TKT-SLA-FRESH', { priority: 'Low', status: 'Open', dateReceived: dayOffset(0) });
insertTicket('TKT-SLA-CLOSED', {
  priority: 'Medium',
  status: 'Closed',
  dateReceived: dayOffset(3),
  resolutionDatetime: `${dayOffset(3)} 09:05:00`
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('only the support, management and HR roles may read the report', async () => {
  assert.equal((await api('/summary')).status, 200);
  assert.equal((await api('/summary', { token: hrToken })).status, 200);
  assert.equal((await api('/summary', { token: salesToken })).status, 403);
  assert.equal((await api('/summary', { token: 'not-a-token' })).status, 401);
});

test('the report evaluates every ticket in the window and rolls it up', async () => {
  const response = await api('/summary');
  const body = await response.json();

  assert.equal(body.window_days, 90);
  const ids = body.tickets.map((ticket) => ticket.id).sort();
  assert.deepEqual(ids, ['TKT-SLA-CLOSED', 'TKT-SLA-FRESH', 'TKT-SLA-LATE']);
  // Every returned ticket carries its own clock.
  assert.ok(body.tickets.every((ticket) => ticket.sla && typeof ticket.sla.state === 'string'));

  assert.equal(body.summary.total, 3);
  assert.equal(body.summary.open, 2);
  assert.ok(body.summary.breached >= 1, 'the five-day-old critical ticket must breach');
  assert.equal(body.summary.closed, 1);
  assert.equal(body.summary.compliance_rate, 100);
  assert.equal(body.by_priority.length, 4);
  assert.deepEqual(body.by_priority.map((entry) => entry.priority), ['Critical', 'High', 'Medium', 'Low']);
  assert.equal(body.by_priority.find((entry) => entry.priority === 'Critical').breached, 1);
  assert.equal(body.policy.length, 4);
});

test('an open-only view drops the closed tickets from both list and counters', async () => {
  const body = await (await api('/summary?includeClosed=false')).json();
  assert.ok(!body.tickets.some((ticket) => ticket.id === 'TKT-SLA-CLOSED'));
  assert.equal(body.summary.closed, 0);
  assert.equal(body.summary.compliance_rate, null);
});

test('the window parameter is clamped and the response is never cached', async () => {
  const narrow = await api('/summary?days=1');
  const narrowBody = await narrow.json();
  assert.equal(narrowBody.window_days, 1);
  assert.ok(!narrowBody.tickets.some((ticket) => ticket.id === 'TKT-SLA-LATE'));
  assert.match(String(narrow.headers.get('cache-control')), /no-store/);

  assert.equal((await (await api('/summary?days=99999')).json()).window_days, 365);
  assert.equal((await (await api('/summary?days=nonsense')).json()).window_days, 90);
});
