/**
 * Field operations forms API (integration test)
 *
 * Drives the real router against a disposable SQLite file: role gating, Form A
 * validation and storage, the derived Form B sheet, the Form D upsert rule, the
 * approval privilege and the audit trail.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-field-ops-'));
process.env.DB_PATH = path.join(tempDirectory, 'field-ops-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_field_ops_secret';

const { default: db } = await import('../db.js');
const { default: fieldOpsRoutes } = await import('./fieldOps.js');
const app = express();
app.use(express.json());
app.use('/api/field-ops', fieldOpsRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionNumber = 0;

function createToken(user, roles) {
  const sessionId = `FIELD-SESSION-${++sessionNumber}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, user.id, Date.now());
  return jwt.sign({ id: user.id, username: user.username, fullname: user.fullname, roles, sid: sessionId }, process.env.JWT_SECRET);
}

const staff = [
  { id: 'EMP-FIELD-TECH', username: 'field-tech', fullname: 'Field Technician', roles: ['Fiber'] },
  { id: 'EMP-FIELD-LEAD', username: 'field-lead', fullname: 'Field Team Lead', roles: ['HOD Fiber'] },
  { id: 'EMP-FIELD-SALES', username: 'field-sales', fullname: 'Field Sales', roles: ['Sales'] }
];
for (const person of staff) {
  db.prepare(`INSERT INTO users (id, username, password, fullname, email, roles, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)`).run(
    person.id, person.username, 'x', person.fullname, `${person.username}@example.test`, JSON.stringify(person.roles)
  );
}

const techToken = createToken(staff[0], staff[0].roles);
const leadToken = createToken(staff[1], staff[1].roles);
const salesToken = createToken(staff[2], staff[2].roles);

async function api(pathname, { token = techToken, method = 'GET', body } = {}) {
  return fetch(`${baseUrl}/api/field-ops${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
}

const today = new Date().toISOString().slice(0, 10);
const month = today.slice(0, 7);

const workPlan = {
  plan_date: today,
  title: 'Wuse restoration plan',
  prepared_by: 'Field Team Lead',
  items: [
    { ticket_id: 'TKT-1', team: 'Godwin, Bashir, Joseph', tools: 'OTDR\nSplicing machine', nature_of_job: 'Restore Gilmor Kubwa', labour: '3 splicers' }
  ]
};

const dailyActivity = {
  work_date: today,
  technician_id: 'EMP-FIELD-TECH',
  department: 'Fiber',
  left_for_duties_at: '08:00',
  closed_at: '17:30',
  activities: ['TKT-1', 'TKT-2'],
  teammates: ['EMP-FIELD-LEAD'],
  materials: { fibre_cable_used: 120.5, connectors: 4, routers_installed: 1 },
  task_completion: 'Both tickets restored.',
  issues_challenges: 'Road closed at the second site.'
};

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('the forms are role gated', async () => {
  assert.equal((await api('/work-plans', { token: salesToken })).status, 403);
  assert.equal((await api('/daily-activities', { token: salesToken })).status, 403);
  assert.equal((await api('/work-plans', { token: techToken })).status, 200);
  assert.equal((await api('/daily-activities', { token: techToken })).status, 200);
});

test('a work plan rejects bad dates and empty line descriptions', async () => {
  const missingDate = await api('/work-plans', { method: 'POST', body: { items: [] } });
  assert.equal(missingDate.status, 400);
  const missingBody = await missingDate.json();
  assert.ok(missingBody.errors.includes('Enter a valid work plan date (YYYY-MM-DD).'));
  assert.ok(missingBody.errors.includes('Add at least one work plan line.'));

  const impossible = await api('/work-plans', {
    method: 'POST',
    body: { ...workPlan, plan_date: '2099-01-01' }
  });
  assert.equal(impossible.status, 400);
  assert.match((await impossible.json()).message, /cannot be in the future/);
});

test('a work plan is stored, listed and audited', async () => {
  const response = await api('/work-plans', { method: 'POST', token: leadToken, body: workPlan });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.plan.item_count, 1);
  assert.equal(body.plan.items[0].tools, 'OTDR\nSplicing machine');

  const list = await api(`/work-plans?month=${month}`, { token: techToken });
  assert.equal(list.status, 200);
  assert.equal(list.headers.get('cache-control'), 'private, no-store');
  const payload = await list.json();
  assert.equal(payload.totals.plans, 1);
  assert.equal(payload.plans[0].prepared_by, 'Field Team Lead');

  // Search narrows by ticket without changing the month window.
  assert.equal((await (await api(`/work-plans?month=${month}&q=gilmor`, { token: techToken })).json()).plans.length, 1);
  assert.equal((await (await api(`/work-plans?month=${month}&q=nothing-here`, { token: techToken })).json()).plans.length, 0);

  const audit = db.prepare("SELECT action FROM audit_logs WHERE entity_type = 'field_work_plan' AND entity_id = ?").all(body.id);
  assert.deepEqual(audit.map((entry) => entry.action), ['field_work_plan_created']);

  const removed = await api(`/work-plans/${body.id}`, { method: 'DELETE', token: leadToken });
  assert.equal(removed.status, 200);
  assert.equal((await api(`/work-plans/${body.id}`, { method: 'DELETE', token: leadToken })).status, 404);
});

test('Form B is derived from the existing work order', async () => {
  // A ticket must exist first: work_orders.ticket_id is a real foreign key.
  db.prepare(`INSERT INTO tickets (id, customer_name, title, category, status)
    VALUES (?, ?, ?, ?, ?)`).run('TKT-FIELD-1', 'Field Customer', 'Fibre down', 'Fiber', 'Open');
  db.prepare(`INSERT INTO work_orders (id, ticket_id, team_id, objective, location, assigned_materials, leftover_materials, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'WO-FIELD-1', 'TKT-FIELD-1', null, 'Restore break', 'Wuse Zone 5',
    JSON.stringify([{ itemId: 'INV-1', itemName: 'Patch cord', qty: 10 }]),
    JSON.stringify([{ itemId: 'INV-1', qty: 4 }]),
    'On Site'
  );

  const response = await api('/work-order-sheets/WO-FIELD-1', { token: techToken });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.sheet.objective, 'Restore break');
  assert.deepEqual(body.sheet.ticketIds, ['TKT-FIELD-1']);
  assert.equal(body.sheet.materials[0].requested, 10);
  assert.equal(body.sheet.materials[0].consumed, 6);
  assert.equal(body.sheet.status, 'On Site');

  assert.equal((await api('/work-order-sheets/WO-MISSING', { token: techToken })).status, 404);
});

test('a daily activity is stored once per technician per day', async () => {
  const created = await api('/daily-activities', { method: 'POST', body: dailyActivity });
  assert.equal(created.status, 201);
  const first = await created.json();
  assert.equal(first.activity.technician_name, 'Field Technician');
  assert.equal(first.activity.materials.fibre_cable_used, 120.5);
  assert.equal(first.activity.approved_at, null);

  const before = db.prepare('SELECT count(*) AS count FROM field_daily_activities').get().count;
  const updated = await api('/daily-activities', {
    method: 'POST',
    body: { ...dailyActivity, closed_at: '18:00', materials: { fibre_cable_used: 130 } }
  });
  assert.equal(updated.status, 200);
  const second = await updated.json();
  assert.equal(second.id, first.id);
  assert.equal(db.prepare('SELECT count(*) AS count FROM field_daily_activities').get().count, before);
  assert.equal(second.activity.materials.fibre_cable_used, 130);
  assert.equal(second.activity.materials.connectors, 0);

  const actions = db.prepare(
    "SELECT action FROM audit_logs WHERE entity_type = 'field_daily_activity' AND entity_id = ? ORDER BY id"
  ).all(first.id).map((entry) => entry.action);
  assert.deepEqual(actions, ['field_daily_activity_created', 'field_daily_activity_updated']);
});

test('only an approving role can sign a daily activity off', async () => {
  // A field member claiming the sign-off is ignored, not trusted.
  const attempted = await api('/daily-activities', {
    method: 'POST',
    body: { ...dailyActivity, approved_by: 'Field Technician' }
  });
  assert.equal(attempted.status, 200);
  assert.equal((await attempted.json()).activity.approved_at, null);

  const approved = await api('/daily-activities', {
    method: 'POST',
    token: leadToken,
    body: { ...dailyActivity, approved_by: 'Field Team Lead' }
  });
  const body = await approved.json();
  assert.equal(body.activity.approved_by, 'Field Team Lead');
  assert.ok(body.activity.approved_at);

  // Clearing the signature is also an approving action.
  const cleared = await api('/daily-activities', {
    method: 'POST',
    token: leadToken,
    body: { ...dailyActivity, approved_by: '' }
  });
  assert.equal((await cleared.json()).activity.approved_at, null);
});

test('the daily activity list returns a material roll-up', async () => {
  const response = await api(`/daily-activities?month=${month}`, { token: techToken });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.activities.length, 1);
  assert.equal(body.totals.technicians, 1);
  assert.equal(body.totals.tickets, 2);
  // The approval tests rewrote the same technician/day row, so the roll-up must
  // reflect the last stored values rather than the first submission.
  assert.equal(body.totals.materials.fibre_cable_used, 120.5);
  assert.equal(body.totals.materials.connectors, 4);
  assert.equal(body.totals.openIssues, 1);

  // A bad month must be a 400, not an empty list that reads as "nothing logged".
  assert.equal((await api('/daily-activities?month=2026-13')).status, 400);
});

test('daily activities reject unknown teammates and inverted times', async () => {
  const unknownTeammate = await api('/daily-activities', {
    method: 'POST',
    body: { ...dailyActivity, work_date: '2020-01-01', teammates: ['EMP-DOES-NOT-EXIST'] }
  });
  assert.equal(unknownTeammate.status, 400);
  assert.match((await unknownTeammate.json()).message, /active staff member/);

  const inverted = await api('/daily-activities', {
    method: 'POST',
    body: { ...dailyActivity, work_date: '2020-01-02', left_for_duties_at: '10:00', closed_at: '09:00' }
  });
  assert.equal(inverted.status, 400);
  assert.match((await inverted.json()).message, /cannot be earlier/);
});
