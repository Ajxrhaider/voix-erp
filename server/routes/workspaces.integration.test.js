/**
 * workspaces.integration (test)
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

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-role-workspaces-'));
process.env.DB_PATH = path.join(tempDirectory, 'role-workspaces-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_role_workspaces_secret';

const { default: db } = await import('../db.js');
const { default: workspaceRoutes } = await import('./workspaces.js');
const { ROLE_WORKSPACES } = await import('../../shared/roleWorkspaces.js');
const { getBusinessDateIso } = await import('../utils/businessDate.js');

const app = express();
app.use(express.json());
app.use('/api/workspace', workspaceRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let tokenSequence = 0;

function createTestToken(roles, department = 'Synthetic Operations') {
  const sessionId = `WORKSPACE-SESSION-${++tokenSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, 'EMP-000', Date.now());
  return jwt.sign({
    id: 'EMP-000',
    username: 'workspace-test-user',
    fullname: 'Synthetic Workspace User',
    department,
    roles,
    sid: sessionId
  }, process.env.JWT_SECRET);
}

async function api(pathname, { roles = ['Sales'], department, token } = {}) {
  const authToken = token || createTestToken(roles, department);
  return fetch(`${baseUrl}${pathname}`, {
    headers: { Authorization: `Bearer ${authToken}` }
  });
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('the role guide covers every ERP staff role with role, team, and department functions', () => {
  const expectedRoles = [
    'GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber', 'Fiber',
    'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'
  ];
  assert.deepEqual(ROLE_WORKSPACES.map((workspace) => workspace.role).sort(), expectedRoles.sort());
  assert.equal(new Set(ROLE_WORKSPACES.map((workspace) => workspace.slug)).size, expectedRoles.length);
  for (const workspace of ROLE_WORKSPACES) {
    assert.ok(workspace.roleFunction, `${workspace.role} should explain its role function`);
    assert.ok(workspace.teamFunction, `${workspace.role} should explain its team function`);
    assert.ok(workspace.departmentFunction, `${workspace.role} should explain its department function`);
    assert.ok(workspace.responsibilities.length > 0, `${workspace.role} should have concrete responsibilities`);
    assert.ok(workspace.tools.length > 0, `${workspace.role} should link to relevant ERP modules`);
  }
});

test('role workspace API returns the requested role guide, scoped tools, and live operational metrics', async () => {
  db.prepare(`
    INSERT INTO sales_pipeline (id, customer_name, location, proposed_plan, amount, stage)
    VALUES ('SYN-WORKSPACE-OPEN', 'Synthetic Lead', 'Test location', 'Synthetic plan', 125000, 'Lead')
  `).run();
  db.prepare(`
    INSERT INTO sales_pipeline (id, customer_name, location, proposed_plan, amount, stage)
    VALUES ('SYN-WORKSPACE-WON', 'Synthetic Won', 'Test location', 'Synthetic plan', 85000, 'Closing/Won')
  `).run();
  db.prepare(`
    INSERT INTO deployments (id, customer_name, location, plan, status)
    VALUES ('SYN-WORKSPACE-DEPLOYMENT', 'Synthetic Install', 'Test location', 'Synthetic plan', 'Awaiting Splicing')
  `).run();

  const response = await api('/api/workspace/roles/sales', {
    roles: ['Sales'],
    department: 'Synthetic Commercial'
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const payload = await response.json();
  assert.equal(payload.workspace.role, 'Sales');
  assert.equal(payload.actualDepartment, 'Synthetic Commercial');
  assert.match(payload.workspace.roleFunction, /opportunities/i);
  assert.ok(payload.workspace.tools.some((tool) => tool.path === '/sales'));
  assert.ok(payload.workspace.tools.some((tool) => tool.path === '/deployments'));
  assert.ok(payload.workspace.tools.every((tool) => !['/customers', '/accounting'].includes(tool.path)));
  assert.equal(payload.metrics.find((metric) => metric.id === 'open-opportunities').value, 1);
  assert.equal(payload.metrics.find((metric) => metric.id === 'pipeline-value').value, 125000);
  assert.equal(payload.metrics.find((metric) => metric.id === 'pending-deployments').value, 1);
  assert.ok(payload.generatedAt);
});

test('each role overview can calculate its live metrics using the existing ERP schema', async () => {
  for (const workspace of ROLE_WORKSPACES) {
    const response = await api(`/api/workspace/roles/${workspace.slug}`, { roles: [workspace.role] });
    assert.equal(response.status, 200, `${workspace.role} overview should load`);
    const payload = await response.json();
    assert.equal(payload.workspace.role, workspace.role);
    assert.ok(Array.isArray(payload.metrics), `${workspace.role} overview should return metrics`);
  }
});

test('NOC active-team overview follows the Lagos business date at UTC day boundaries', async () => {
  const today = getBusinessDateIso();
  const yesterdayDate = new Date(`${today}T00:00:00.000Z`);
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  const yesterday = yesterdayDate.toISOString().slice(0, 10);
  db.prepare(`
    INSERT INTO daily_teams (id, name, leader_id, member_ids, assigned_vehicle, created_date, is_active)
    VALUES (?, ?, NULL, '[]', ?, ?, 1)
  `).run('SYN-WORKSPACE-TEAM-TODAY', 'Synthetic current team', 'Synthetic van', today);
  db.prepare(`
    INSERT INTO daily_teams (id, name, leader_id, member_ids, assigned_vehicle, created_date, is_active)
    VALUES (?, ?, NULL, '[]', ?, ?, 1)
  `).run('SYN-WORKSPACE-TEAM-YESTERDAY', 'Synthetic yesterday team', 'Synthetic van', yesterday);

  const response = await api('/api/workspace/roles/noc', { roles: ['NOC'] });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.metrics.find((metric) => metric.id === 'active-teams').value, 1);
});

test('role workspaces require authentication and do not disclose other teams to ordinary roles', async () => {
  const unauthenticated = await fetch(`${baseUrl}/api/workspace/roles/sales`);
  assert.equal(unauthenticated.status, 401);

  const forbidden = await api('/api/workspace/roles/human-resources', { roles: ['Sales'] });
  assert.equal(forbidden.status, 403);

  const missing = await api('/api/workspace/roles/not-a-role');
  assert.equal(missing.status, 404);
});

test('management overrides can review other role descriptions while tools remain permission-filtered', async () => {
  const response = await api('/api/workspace/roles/human-resources', {
    roles: JSON.stringify(['Management']),
    department: 'Synthetic Executive Office'
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.workspace.role, 'HR');
  assert.ok(payload.workspace.tools.some((tool) => tool.path === '/hr'));
  assert.ok(payload.metrics.some((metric) => metric.id === 'active-staff'));
});

test('a failed role metric is logged and isolated without hiding healthy workspace data', async () => {
  const previousConsoleError = console.error;
  const logMessages = [];
  console.error = (message) => logMessages.push(message);
  let payload;
  let columnRenamed = false;

  try {
    db.exec('ALTER TABLE sales_pipeline RENAME COLUMN amount TO amount_unavailable_for_test');
    columnRenamed = true;
    const response = await api('/api/workspace/roles/sales');
    assert.equal(response.status, 200);
    payload = await response.json();
  } finally {
    try {
      if (columnRenamed) db.exec('ALTER TABLE sales_pipeline RENAME COLUMN amount_unavailable_for_test TO amount');
    } finally {
      console.error = previousConsoleError;
    }
  }

  const pipelineValue = payload.metrics.find((metric) => metric.id === 'pipeline-value');
  assert.equal(pipelineValue.value, null);
  assert.equal(pipelineValue.available, false);
  const openOpportunities = payload.metrics.find((metric) => metric.id === 'open-opportunities');
  assert.equal(typeof openOpportunities.value, 'number');
  assert.notEqual(openOpportunities.available, false);
  const pendingDeployments = payload.metrics.find((metric) => metric.id === 'pending-deployments');
  assert.equal(typeof pendingDeployments.value, 'number');
  assert.notEqual(pendingDeployments.available, false);
  assert.equal(payload.workspace.role, 'Sales');
  assert.equal(logMessages.length, 1);
  assert.equal(JSON.parse(logMessages[0]).event, 'role_workspace_metric_could_not_be_loaded');
});
