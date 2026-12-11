/**
 * Fibre technician KPI API (integration test)
 *
 * Drives the real Express router against a disposable SQLite file: role gating,
 * server-side score recomputation, the technician/day upsert rule, validation
 * messages and the audit trail.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-fiber-kpi-'));
process.env.DB_PATH = path.join(tempDirectory, 'fiber-kpi-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_fiber_kpi_secret';

const { default: db } = await import('../db.js');
const { default: fiberKpiRoutes } = await import('./fiberKpi.js');
const app = express();
app.use(express.json());
app.use('/api/fiber-kpi', fiberKpiRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionNumber = 0;

function createToken(user, roles) {
  const sessionId = `KPI-SESSION-${++sessionNumber}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, user.id, Date.now());
  return jwt.sign({ id: user.id, username: user.username, fullname: user.fullname, roles, sid: sessionId }, process.env.JWT_SECRET);
}

db.prepare(`INSERT INTO users (id, username, password, fullname, email, roles, is_active)
  VALUES (?, ?, ?, ?, ?, ?, 1)`).run('EMP-KPI-HR', 'kpi-hr', 'x', 'KPI Human Resources', 'hr@example.test', '["HR"]');
db.prepare(`INSERT INTO users (id, username, password, fullname, email, roles, is_active)
  VALUES (?, ?, ?, ?, ?, ?, 1)`).run('EMP-KPI-TECH', 'kpi-tech', 'x', 'KPI Fibre Technician', 'tech@example.test', '["Fiber"]');
db.prepare(`INSERT INTO users (id, username, password, fullname, email, roles, is_active)
  VALUES (?, ?, ?, ?, ?, ?, 1)`).run('EMP-KPI-SALES', 'kpi-sales', 'x', 'KPI Sales Rep', 'sales@example.test', '["Sales"]');

const hrToken = createToken({ id: 'EMP-KPI-HR', username: 'kpi-hr', fullname: 'KPI Human Resources' }, ['HR']);
const techToken = createToken({ id: 'EMP-KPI-TECH', username: 'kpi-tech', fullname: 'KPI Fibre Technician' }, ['Fiber']);
const salesToken = createToken({ id: 'EMP-KPI-SALES', username: 'kpi-sales', fullname: 'KPI Sales Rep' }, ['Sales']);

async function api(pathname, { token = hrToken, method = 'GET', body } = {}) {
  // fetch() keeps `//` intact, so build an absolute path the server will match.
  const normalized = pathname === '/' ? '' : pathname;
  return fetch(`${baseUrl}/api/fiber-kpi${normalized}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
}

const perfectDay = {
  technician_id: 'EMP-KPI-TECH',
  work_date: '2026-12-09',
  team_name: 'Team A',
  work_order_id: 'WO-KPI-001',
  tickets_assigned: 4,
  tickets_completed: 4,
  resumption_time: '07:45',
  departure_time: '08:40',
  work_order_collected: true,
  requisition_completed: true,
  tools_ready: true,
  target_minutes_per_ticket: 60,
  actual_minutes_per_ticket: 45,
  fault_detection: 5,
  otdr_operation: 5,
  fault_tracing: 5,
  splicing_skill: 5,
  customer_promptness: 5,
  customer_courtesy: 5,
  customer_communication: 5,
  customer_housekeeping: 5
};

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('scorecards are role gated', async () => {
  assert.equal((await api('/', { token: salesToken })).status, 403);
  assert.equal((await api('/', { token: techToken })).status, 200);
  const deniedWrite = await api('/', { token: techToken, method: 'POST', body: perfectDay });
  assert.equal(deniedWrite.status, 403);
});

test('a valid day is scored by the server, not the client', async () => {
  // The client claims 100; the server recomputes from the inputs and agrees.
  const response = await api('/', { method: 'POST', body: { ...perfectDay, total_score: 100, performance_band: 'Excellent' } });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.record.total_score, 100);
  assert.equal(body.record.max_available, 100);
  assert.equal(body.record.performance_band, 'Excellent');
  assert.equal(body.record.technician_name, 'KPI Fibre Technician');
  assert.equal(body.score.percentage, 100);

  const audit = db.prepare("SELECT action FROM audit_logs WHERE entity_type = 'fiber_kpi_day' AND entity_id = ?").all(body.id);
  assert.deepEqual(audit.map((entry) => entry.action), ['fiber_kpi_created']);
});

test('a fake client score is ignored in favour of the computed score', async () => {
  // Half the tickets completed and no punctuality: the server's number wins.
  const response = await api('/', {
    method: 'POST',
    body: {
      ...perfectDay,
      work_date: '2026-12-08',
      tickets_completed: 2,
      resumption_time: '09:30',
      total_score: 99
    }
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  // Attendance: 0 for a 09:30 resumption + 5 for departure. Completion is
  // 25 x 2/4 = 12.5. Everything else is full: 5 + 10 + 12.5 + 15 + 25 + 15.
  assert.equal(body.record.total_score, 82.5);
  assert.notEqual(body.record.total_score, 99);
  assert.equal(body.record.performance_band, 'Very Good');
});

test('the same technician and day updates instead of duplicating', async () => {
  const before = db.prepare('SELECT count(*) AS count FROM fiber_kpi_days').get().count;
  const response = await api('/', {
    method: 'POST',
    body: { ...perfectDay, tickets_completed: 3, unresolved_reason: 'Customer absent for one site.' }
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(db.prepare('SELECT count(*) AS count FROM fiber_kpi_days').get().count, before);
  assert.equal(body.record.tickets_completed, 3);
  assert.equal(body.record.unresolved_reason, 'Customer absent for one site.');
  // 25 x 3 / 4 = 18.75 completion, everything else perfect -> 93.8.
  assert.equal(body.record.total_score, 93.8);
  const actions = db.prepare("SELECT action FROM audit_logs WHERE entity_type = 'fiber_kpi_day' AND entity_id = ? ORDER BY id").all(body.id).map((entry) => entry.action);
  assert.deepEqual(actions, ['fiber_kpi_created', 'fiber_kpi_updated']);
});

test('validation rejects impossible days with an actionable message', async () => {
  const cases = [
    [{ technician_id: '' }, 'Select the technician being scored.'],
    [{ work_date: '2026-02-30' }, 'Enter a valid work date'],
    [{ work_date: '2999-01-01' }, 'cannot be in the future'],
    [{ tickets_assigned: 1, tickets_completed: 2 }, 'cannot exceed tickets assigned'],
    [{ tickets_assigned: -1 }, 'Tickets assigned must be a whole number'],
    [{ target_minutes_per_ticket: 0 }, 'Target minutes per ticket must be a positive number'],
    [{ fault_detection: 6 }, 'fault detection must be a whole number from 1 to 5']
  ];
  for (const [patch, expected] of cases) {
    const response = await api('/', { method: 'POST', body: { ...perfectDay, work_date: '2026-12-07', ...patch } });
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(patch)}`);
    const body = await response.json();
    assert.ok(body.message.includes(expected), `message should mention "${expected}" but was "${body.message}"`);
    assert.ok(Array.isArray(body.errors) && body.errors.length >= 1);
  }
  // Unknown technician is a 404, not a validation error.
  const missingTech = await api('/', { method: 'POST', body: { ...perfectDay, work_date: '2026-12-07', technician_id: 'EMP-NOBODY' } });
  assert.equal(missingTech.status, 404);
});

test('the monthly view returns records, per-technician summaries and totals', async () => {
  const response = await api('/?month=2026-12', { token: techToken });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = await response.json();
  assert.equal(body.month, '2026-12');
  // Two days were written in December by the tests above.
  assert.ok(body.records.length >= 2, `expected at least 2 December records, got ${body.records.length}`);
  assert.equal(body.summaries.length, 1);
  assert.equal(body.summaries[0].technician_id, 'EMP-KPI-TECH');
  // Body records carry `total_score`; the summary reads the mapped shape.
  assert.equal(body.summaries[0].daysScored, 2);
  // 2026-12-09 was rewritten to 93.8 and 2026-12-08 scored 82.5, so the monthly
  // average must be the mean of the stored days, not a zero placeholder.
  assert.equal(body.summaries[0].average, 88.2);
  assert.equal(body.summaries[0].band, 'Very Good');
  // The 9th was later corrected to 3 of 4 completed, and the 8th is 2 of 4, so
  // three tickets remain unresolved across the month.
  assert.equal(body.summaries[0].unresolved_tickets, 3);
  assert.equal(body.totals.days, body.records.length);
  assert.equal(body.totals.technicians, 1);

  assert.equal((await api('/?month=2026-13')).status, 400);
  const filtered = await api('/?month=2026-12&technician=EMP-NOBODY');
  assert.equal((await filtered.json()).records.length, 0);
});

test('the targets endpoint mirrors the workbook rules', async () => {
  const body = await (await api('/targets')).json();
  assert.equal(body.weights.attendance, 10);
  assert.equal(body.resumption_time, '08:00');
  assert.equal(body.departure_time, '09:00');
});

test('a wrongly entered scorecard can be removed by management only', async () => {
  const created = await (await api('/', { method: 'POST', body: { ...perfectDay, work_date: '2026-12-06' } })).json();
  assert.equal((await api(`/${created.id}`, { method: 'DELETE', token: techToken })).status, 403);
  const removed = await api(`/${created.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(db.prepare('SELECT id FROM fiber_kpi_days WHERE id = ?').get(created.id), undefined);
  const audits = db.prepare("SELECT action FROM audit_logs WHERE entity_id = ? ORDER BY id").all(created.id).map((entry) => entry.action);
  assert.deepEqual(audits, ['fiber_kpi_created', 'fiber_kpi_deleted']);
  assert.equal((await api(`/${created.id}`, { method: 'DELETE' })).status, 404);
});
