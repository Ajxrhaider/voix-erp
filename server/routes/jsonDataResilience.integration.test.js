/**
 * json Data Resilience.integration (test)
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
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-json-resilience-'));
process.env.DB_PATH = path.join(tempDirectory, 'json-resilience-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_json_resilience_secret';

const { default: db } = await import('../db.js');
const { default: inventoryRoutes } = await import('./inventory.js');
const { default: teamRoutes } = await import('./teams.js');
const { listAuditLogs } = await import('../services/auditLog.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.io = { emit() {} };
  next();
});
app.use('/api/inventory', inventoryRoutes);
app.use('/api/teams', teamRoutes);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const sessionId = 'JSON-RESILIENCE-SESSION';
db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
  .run(sessionId, 'EMP-000', Date.now());
const token = jwt.sign({ id: 'EMP-000', roles: ['Dev'], sid: sessionId }, process.env.JWT_SECRET);
// Inventory issuance is signed by the Inventory desk, so these fixtures need
// that role's token — a Dev account cannot approve any approval stage.
const inventoryToken = jwt.sign({ id: 'EMP-000', roles: ['Inventory'], sid: sessionId }, process.env.JWT_SECRET);

async function api(pathname, { method = 'GET', body, authToken = token } = {}) {
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${authToken}`,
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

test('malformed requisition JSON returns a conflict without issuing or consuming inventory', async () => {
  db.prepare(`
    INSERT INTO inventory (id, item_name, category, qty, unit_cost, min_alert_qty)
    VALUES ('INV-JSON-001', 'Synthetic Drop Cable', 'Passive Fiber', 8, 1200, 1)
  `).run();
  db.prepare(`
    INSERT INTO requisitions (id, type, requested_by, department, purpose, materials_list, approval_stage)
    VALUES ('REQ-JSON-BAD-MATERIALS', 'Materials', 'EMP-000', 'Fiber', 'Legacy malformed materials', '{broken', 'Pending Inventory')
  `).run();

  const response = await api('/api/inventory/requisitions/REQ-JSON-BAD-MATERIALS/approve', {
    method: 'PATCH', authToken: inventoryToken, body: { expected_stage: 'Pending Inventory' }
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /materials list is empty or invalid/i);
  assert.equal(db.prepare("SELECT qty FROM inventory WHERE id = 'INV-JSON-001'").get().qty, 8);
  assert.equal(db.prepare("SELECT approval_stage FROM requisitions WHERE id = 'REQ-JSON-BAD-MATERIALS'").get().approval_stage, 'Pending Inventory');
});

test('invalid work-order allocations block requisition issue before any stock mutation', async () => {
  db.prepare(`
    INSERT INTO work_orders (id, objective, location, assigned_materials, status)
    VALUES ('WO-JSON-BAD-ALLOCATION', 'Repair synthetic link', 'Ikeja, Lagos', '{broken', 'Assigned')
  `).run();
  db.prepare(`
    INSERT INTO requisitions (id, type, requested_by, department, purpose, materials_list, approval_stage, work_order_id)
    VALUES (
      'REQ-JSON-BAD-ALLOCATION', 'Materials', 'EMP-000', 'Fiber', 'Legacy malformed allocation',
      '[{"itemId":"INV-JSON-001","itemName":"Synthetic Drop Cable","qty":2}]',
      'Pending Inventory', 'WO-JSON-BAD-ALLOCATION'
    )
  `).run();

  const response = await api('/api/inventory/requisitions/REQ-JSON-BAD-ALLOCATION/approve', {
    method: 'PATCH', authToken: inventoryToken, body: { expected_stage: 'Pending Inventory' }
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /linked work order has invalid issued-material data/i);
  assert.equal(db.prepare("SELECT qty FROM inventory WHERE id = 'INV-JSON-001'").get().qty, 8);
  assert.equal(db.prepare("SELECT approval_stage FROM requisitions WHERE id = 'REQ-JSON-BAD-ALLOCATION'").get().approval_stage, 'Pending Inventory');
});

test('team roster updates return a controlled conflict for malformed saved membership JSON', async () => {
  db.prepare(`
    INSERT INTO daily_teams (id, name, leader_id, member_ids, assigned_vehicle, created_date, is_active)
    VALUES ('TEAM-JSON-BAD-ROSTER', 'Synthetic Legacy Team', 'EMP-000', '{broken', 'Synthetic Van', date('now'), 1)
  `).run();

  const response = await api('/api/teams/daily/TEAM-JSON-BAD-ROSTER', { method: 'PATCH', body: {} });
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /saved team roster is invalid/i);
  assert.equal(db.prepare("SELECT member_ids FROM daily_teams WHERE id = 'TEAM-JSON-BAD-ROSTER'").get().member_ids, '{broken');
});

test('audit history remains readable when a legacy JSON value is malformed', () => {
  db.prepare(`
    INSERT INTO audit_logs (actor_label, entity_type, entity_id, action, old_value_json, new_value_json)
    VALUES ('Synthetic Test', 'test', 'JSON-RESILIENCE', 'updated', '{broken', '[also-broken')
  `).run();

  const [entry] = listAuditLogs({ entityType: 'test', entityId: 'JSON-RESILIENCE' });
  assert.equal(entry.old_value, null);
  assert.equal(entry.new_value, null);
});
