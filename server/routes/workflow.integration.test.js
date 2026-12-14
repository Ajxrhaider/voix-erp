/**
 * workflow.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getBusinessDateIso } from '../utils/businessDate.js';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-workflow-'));
process.env.DB_PATH = path.join(tempDirectory, 'workflow-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_workflow_secret';

const { default: db } = await import('../db.js');
const { default: authRoutes, validateActiveSessionToken } = await import('./auth.js');
const { default: salesRoutes } = await import('./sales.js');
const { default: deploymentRoutes } = await import('./deployments.js');
const { default: customerRoutes } = await import('./customers.js');
const { default: inventoryRoutes } = await import('./inventory.js');
const { default: teamRoutes } = await import('./teams.js');
const { default: ticketRoutes } = await import('./tickets.js');
const { privateNoStore } = await import('../middleware/privateNoStore.js');
const { notifyPaymentReceived } = await import('../services/paymentReminders.js');

const app = express();
const emittedEvents = [];
app.use('/api', privateNoStore);
app.use(express.json());
app.use((req, _res, next) => {
  req.io = {
    emit: (eventName, payload) => emittedEvents.push({ eventName, payload }),
    to: (room) => ({
      emit: (eventName, payload) => emittedEvents.push({ room, eventName, payload })
    })
  };
  next();
});
app.use('/api/auth', authRoutes);
app.use('/api/sales', salesRoutes);
app.use('/api/deployments', deploymentRoutes);
app.use('/api/crm/customers', customerRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/teams', teamRoutes);
app.use('/api/tickets', ticketRoutes);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let testSessionSequence = 0;
function createTestToken(claims) {
  const sessionId = `TEST-SESSION-${++testSessionSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, claims.id, Date.now());
  return jwt.sign({ ...claims, sid: sessionId }, process.env.JWT_SECRET);
}
const token = createTestToken({ id: 'EMP-000', username: 'admin', roles: ['Dev'], fullname: 'Workflow Test Admin' });
const nocToken = createTestToken({ id: 'EMP-000', username: 'noc.operator', roles: ['NOC'], fullname: 'NOC Operator' });
// Requisitions are signed stage-by-stage by the desk that owns the stage, so
// these tests need one token per desk rather than one Dev token that could sign
// everything. Dev deliberately has no approval rights any more.
const accountingToken = createTestToken({ id: 'EMP-000', username: 'accounting.desk', roles: ['Accounting'], fullname: 'Accounting Desk' });
const hrToken = createTestToken({ id: 'EMP-000', username: 'hr.desk', roles: ['HR'], fullname: 'HR Desk' });
const gmToken = createTestToken({ id: 'EMP-000', username: 'gm.desk', roles: ['GM'], fullname: 'General Manager' });
const inventoryToken = createTestToken({ id: 'EMP-000', username: 'inventory.desk', roles: ['Inventory'], fullname: 'Inventory Desk' });
db.prepare(`
  INSERT INTO users (id, username, password, fullname, email, phone, roles, department, is_active)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
`).run(
  'EMP-PROFILE-EDITOR', 'profile.editor', 'synthetic-profile-hash', 'Synthetic Profile Editor',
  'profile-editor@example.test', '+234 800 000 0000', JSON.stringify(['Sales']), 'Sales'
);
db.prepare(`
  INSERT INTO users (id, username, password, fullname, email, roles, department, is_active)
  VALUES (?, ?, ?, ?, ?, ?, ?, 1)
`).run(
  'EMP-PROFILE-OTHER', 'profile.other', 'synthetic-profile-hash', 'Synthetic Profile Owner',
  'Taken-Email@example.test', JSON.stringify(['HR']), 'Human Resources'
);
const profileToken = createTestToken({
  id: 'EMP-PROFILE-EDITOR', username: 'profile.editor', roles: ['Sales'], fullname: 'Synthetic Profile Editor'
});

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

test('database startup creates focused indexes for the ERP feed queries', () => {
  const indexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name));
  for (const indexName of [
    'idx_tickets_created_at_id',
    'idx_work_orders_created_at_id',
    'idx_sales_pipeline_created_at_id',
    'idx_deployments_created_at_id',
    'idx_accounting_ledger_entry_date_id',
    'idx_notifications_user_unread_created',
    'idx_notifications_user_id_desc',
    'idx_notifications_unread_payment_due',
    'idx_audit_logs_created_at_id'
  ]) {
    assert.ok(indexes.has(indexName), `expected database migration to add ${indexName}`);
  }
});

test('profile updates validate and normalize personal details without allowing self-service role changes', async () => {
  const path = '/api/auth/profile';
  const original = db.prepare('SELECT fullname, email, phone, roles, department FROM users WHERE id = ?')
    .get('EMP-PROFILE-EDITOR');

  for (const body of [
    [],
    { fullname: '   ' },
    { fullname: 'x'.repeat(121) },
    { email: 'not-an-email' },
    { phone: 'x'.repeat(41) }
  ]) {
    const invalidResponse = await api(path, { method: 'PATCH', authToken: profileToken, body });
    assert.equal(invalidResponse.status, 400);
    assert.equal((await invalidResponse.json()).message.length > 0, true);
  }
  assert.deepEqual(
    db.prepare('SELECT fullname, email, phone, roles, department FROM users WHERE id = ?')
      .get('EMP-PROFILE-EDITOR'),
    original
  );

  const response = await api(path, {
    method: 'PATCH',
    authToken: profileToken,
    body: {
      fullname: '  Updated Profile Editor  ',
      email: ' UPDATED@EXAMPLE.TEST ',
      phone: ' +234 801 000 0000 ',
      roles: JSON.stringify(['Management']),
      department: 'Management',
      is_active: 0
    }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), {
    message: 'Profile updated.',
    user: {
      fullname: 'Updated Profile Editor',
      email: 'updated@example.test',
      phone: '+234 801 000 0000'
    }
  });
  assert.deepEqual(
    db.prepare('SELECT fullname, email, phone, roles, department, is_active FROM users WHERE id = ?')
      .get('EMP-PROFILE-EDITOR'),
    {
      fullname: 'Updated Profile Editor',
      email: 'updated@example.test',
      phone: '+234 801 000 0000',
      roles: JSON.stringify(['Sales']),
      department: 'Sales',
      is_active: 1
    }
  );

  const duplicateEmail = await api(path, {
    method: 'PATCH', authToken: profileToken,
    body: { email: 'TAKEN-EMAIL@EXAMPLE.TEST' }
  });
  assert.equal(duplicateEmail.status, 409);
  assert.match((await duplicateEmail.json()).message, /already associated/i);
  assert.equal(
    db.prepare('SELECT email FROM users WHERE id = ?').get('EMP-PROFILE-EDITOR').email,
    'updated@example.test'
  );
});

test('auth sessions renew on activity and expire or revoke after ten minutes of inactivity', async () => {
  const loginResponse = await api('/api/auth/login', {
    method: 'POST',
    authToken: '',
    body: { username: 'admin', password: 'admin123' }
  });
  assert.equal(loginResponse.status, 200);
  const login = await loginResponse.json();
  const decoded = jwt.verify(login.token, process.env.JWT_SECRET);
  assert.ok(decoded.sid);

  const sessionBeforeActivity = db.prepare('SELECT * FROM user_sessions WHERE id = ?').get(decoded.sid);
  assert.ok(sessionBeforeActivity);
  const activityResponse = await api('/api/auth/activity', { method: 'POST', authToken: login.token });
  assert.equal(activityResponse.status, 200);
  assert.ok(db.prepare('SELECT last_activity_ms FROM user_sessions WHERE id = ?').get(decoded.sid).last_activity_ms >= sessionBeforeActivity.last_activity_ms);

  db.prepare('UPDATE user_sessions SET last_activity_ms = ? WHERE id = ?')
    .run(Date.now() - (10 * 60 * 1000) - 1, decoded.sid);
  const expiredRequest = await api('/api/deployments', { authToken: login.token });
  assert.equal(expiredRequest.status, 401);
  assert.ok(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(decoded.sid).revoked_at);

  const secondLoginResponse = await api('/api/auth/login', {
    method: 'POST',
    authToken: '',
    body: { username: 'admin', password: 'admin123' }
  });
  const secondLogin = await secondLoginResponse.json();
  const secondSessionId = jwt.verify(secondLogin.token, process.env.JWT_SECRET).sid;
  const logoutEventStart = emittedEvents.length;
  const logoutResponse = await api('/api/auth/logout', { method: 'POST', authToken: secondLogin.token });
  assert.equal(logoutResponse.status, 200);
  assert.ok(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(secondSessionId).revoked_at);
  assert.ok(emittedEvents.slice(logoutEventStart).some((event) => (
    event.room === `authenticated-session:${secondSessionId}` && event.eventName === 'session-revoked'
  )));
});

test('shared session-token validation rejects expired, revoked, malformed, and oversized credentials', () => {
  const activeToken = createTestToken({ id: 'EMP-000', username: 'socket-user', roles: ['NOC'] });
  assert.equal(validateActiveSessionToken(activeToken).valid, true);

  const expiredToken = createTestToken({ id: 'EMP-000', username: 'expired-user', roles: ['NOC'] });
  const expiredSessionId = jwt.verify(expiredToken, process.env.JWT_SECRET).sid;
  db.prepare('UPDATE user_sessions SET last_activity_ms = ? WHERE id = ?')
    .run(Date.now() - (10 * 60 * 1000) - 1, expiredSessionId);
  assert.equal(validateActiveSessionToken(expiredToken).reason, 'expired');
  assert.ok(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(expiredSessionId).revoked_at);

  const revokedToken = createTestToken({ id: 'EMP-000', username: 'revoked-user', roles: ['NOC'] });
  const revokedSessionId = jwt.verify(revokedToken, process.env.JWT_SECRET).sid;
  db.prepare('UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?').run(revokedSessionId);
  assert.equal(validateActiveSessionToken(revokedToken).reason, 'revoked');
  assert.equal(validateActiveSessionToken('not-a-signed-session').reason, 'invalid');
  assert.equal(validateActiveSessionToken(`x${'x'.repeat(4096)}`).reason, 'invalid');
});

test('password changes validate bcrypt-safe inputs, keep the current session, revoke others, and audit without secrets', async () => {
  const userId = 'EMP-PASSWORD-CHANGE-001';
  const username = 'password-change-fixture';
  const currentPassword = 'Old.password-123';
  const nextPassword = 'New.password-456';
  const storedHash = await bcrypt.hash(currentPassword, 10);
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, department, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(userId, username, storedHash, 'Synthetic Password Change User', JSON.stringify(['HR']), 'Human Resources');

  const currentToken = createTestToken({ id: userId, username, roles: ['HR'], fullname: 'Synthetic Password Change User' });
  const otherToken = createTestToken({ id: userId, username, roles: ['HR'], fullname: 'Synthetic Password Change User' });
  const currentSessionId = jwt.verify(currentToken, process.env.JWT_SECRET).sid;
  const otherSessionId = jwt.verify(otherToken, process.env.JWT_SECRET).sid;

  for (const candidate of ['short', '😀'.repeat(19), currentPassword]) {
    const invalidPasswordChange = await api('/api/auth/change-password', {
      method: 'POST', authToken: currentToken,
      body: { currentPassword, newPassword: candidate }
    });
    assert.equal(invalidPasswordChange.status, 400);
  }
  const invalidCurrentPassword = await api('/api/auth/change-password', {
    method: 'POST', authToken: currentToken,
    body: { currentPassword: 'incorrect-current-password', newPassword: nextPassword }
  });
  assert.equal(invalidCurrentPassword.status, 403);
  assert.equal(db.prepare('SELECT password FROM users WHERE id = ?').get(userId).password, storedHash);
  assert.equal(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(currentSessionId).revoked_at, null);
  assert.equal(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(otherSessionId).revoked_at, null);

  const passwordChangeEventStart = emittedEvents.length;
  const passwordChange = await api('/api/auth/change-password', {
    method: 'POST', authToken: currentToken,
    body: { currentPassword, newPassword: nextPassword }
  });
  assert.equal(passwordChange.status, 200);
  assert.equal((await passwordChange.json()).otherSessionsRevoked, 1);

  const changedHash = db.prepare('SELECT password FROM users WHERE id = ?').get(userId).password;
  assert.notEqual(changedHash, storedHash);
  assert.equal(await bcrypt.compare(nextPassword, changedHash), true);
  assert.equal(await bcrypt.compare(currentPassword, changedHash), false);
  assert.equal(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(currentSessionId).revoked_at, null);
  assert.ok(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(otherSessionId).revoked_at);
  assert.ok(emittedEvents.slice(passwordChangeEventStart).some((event) => (
    event.room === `authenticated-session:${otherSessionId}` && event.eventName === 'session-revoked'
  )));
  assert.equal((await api('/api/auth/activity', { method: 'POST', authToken: currentToken })).status, 200);
  assert.equal((await api('/api/auth/activity', { method: 'POST', authToken: otherToken })).status, 401);

  const audit = db.prepare(`
    SELECT action, old_value_json, new_value_json
    FROM audit_logs WHERE entity_type = 'user_security' AND entity_id = ?
    ORDER BY id DESC LIMIT 1
  `).get(userId);
  assert.equal(audit.action, 'password_changed');
  assert.deepEqual(JSON.parse(audit.new_value_json), { otherSessionsRevoked: 1 });
  assert.doesNotMatch(JSON.stringify(audit), /Old\\.password|New\\.password/);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const rejectedPasswordChange = await api('/api/auth/change-password', {
      method: 'POST', authToken: currentToken,
      body: { currentPassword: 'incorrect-current-password', newPassword: 'Another.password-789' }
    });
    assert.equal(rejectedPasswordChange.status, 403);
  }
  const limitedPasswordChange = await api('/api/auth/change-password', {
    method: 'POST', authToken: currentToken,
    body: { currentPassword: 'incorrect-current-password', newPassword: 'Another.password-789' }
  });
  assert.equal(limitedPasswordChange.status, 429);
  assert.equal((await limitedPasswordChange.json()).message, 'Too many password-change attempts. Try again shortly.');
  assert.ok(Number(limitedPasswordChange.headers.get('retry-after')) > 0);

  const oldPasswordLogin = await api('/api/auth/login', {
    method: 'POST', authToken: '', body: { username, password: currentPassword }
  });
  assert.equal(oldPasswordLogin.status, 401);
  const newPasswordLogin = await api('/api/auth/login', {
    method: 'POST', authToken: '', body: { username, password: nextPassword }
  });
  assert.equal(newPasswordLogin.status, 200);
});

test('staff directory exposes private contact fields only to HR and management roles', async () => {
  const staffId = 'EMP-STAFF-LOOKUP-001';
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, email, phone, roles, department, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    staffId,
    'staff-lookup-fixture',
    'synthetic-hash-only',
    'Synthetic Fiber Technician',
    'private-staff@example.test',
    '+2348000000002',
    JSON.stringify(['Fiber']),
    'Field Operations',
    1
  );

  const salesToken = createTestToken({ id: 'EMP-000', username: 'sales.viewer', roles: ['Sales'], fullname: 'Sales Viewer' });
  const deniedSalesDirectory = await api('/api/auth/staff', { authToken: salesToken });
  assert.equal(deniedSalesDirectory.status, 403);

  const operationalDirectory = await api('/api/auth/staff', { authToken: nocToken });
  assert.equal(operationalDirectory.status, 200);
  assert.equal(operationalDirectory.headers.get('cache-control'), 'private, no-store');
  const operationalStaff = (await operationalDirectory.json()).find((person) => person.id === staffId);
  assert.equal(operationalStaff.fullname, 'Synthetic Fiber Technician');
  assert.deepEqual(operationalStaff.roles, ['Fiber']);
  assert.equal(operationalStaff.is_active, 1);
  for (const privateField of ['username', 'email', 'phone', 'created_at', 'password']) {
    assert.equal(Object.hasOwn(operationalStaff, privateField), false, `operational directory omits ${privateField}`);
  }

  const hrToken = createTestToken({ id: 'EMP-000', username: 'hr.viewer', roles: ['HR'], fullname: 'HR Viewer' });
  const hrDirectory = await api('/api/auth/staff', { authToken: hrToken });
  assert.equal(hrDirectory.status, 200);
  const hrStaff = (await hrDirectory.json()).find((person) => person.id === staffId);
  assert.equal(hrStaff.email, 'private-staff@example.test');
  assert.deepEqual(Object.keys(hrStaff).sort(), ['id', 'fullname', 'email', 'roles', 'department', 'is_active'].sort());
  for (const privateField of ['username', 'phone', 'created_at', 'password']) {
    assert.equal(Object.hasOwn(hrStaff, privateField), false, `HR directory omits unused ${privateField}`);
  }
});

test('staff bulk import is atomic, role restricted and hashes credentials', async () => {
  const hrToken = createTestToken({ id: 'EMP-000', username: 'hr.import', roles: ['HR'], fullname: 'Synthetic HR' });
  const base = { username: 'bulk.fixture.one', fullname: 'Synthetic Bulk One', password: 'synthetic-password-123', roles: ['Fiber'], email: 'bulk-one@example.test' };
  const second = { username: 'bulk.fixture.two', fullname: 'Synthetic Bulk Two', password: 'synthetic-password-456', roles: ['Sales'], email: 'bulk-two@example.test' };
  const send = (rows, authToken = hrToken) => api('/api/auth/staff/import', { method: 'POST', authToken, body: { rows } });
  assert.equal((await send([base], nocToken)).status, 403);
  assert.equal((await send([base, { ...second, roles: ['Dev'] }])).status, 403);
  assert.equal((await send([base, { ...second, password: 'short' }])).status, 400);
  assert.equal((await send([base, { ...second, email: base.email.toUpperCase() }])).status, 409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users WHERE username LIKE ?').get('bulk.fixture.%').n, 0);
  const response = await send([base, second]);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).count, 2);
  const saved = db.prepare('SELECT * FROM users WHERE username = ?').get(base.username);
  assert.notEqual(saved.password, base.password);
  assert.equal(await bcrypt.compare(base.password, saved.password), true);
  assert.deepEqual(JSON.parse(saved.roles), ['Fiber']);
  const audit = db.prepare("SELECT old_value_json, new_value_json FROM audit_logs WHERE entity_type = 'staff' AND entity_id = ? AND action = 'staff_imported'").get(saved.id);
  assert.deepEqual(audit, { old_value_json: null, new_value_json: null });
  assert.equal((await send([base, { ...second, username: 'bulk.fixture.three', email: 'bulk-three@example.test' }])).status, 409);
  assert.equal(db.prepare('SELECT id FROM users WHERE username = ?').get('bulk.fixture.three'), undefined);
});

test('changing staff roles revokes active sessions and refreshes role-scoped client data', async () => {
  const staffId = 'EMP-ROLE-CHANGE-001';
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, department, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(
    staffId,
    'role-change-fixture',
    'synthetic-password-hash',
    'Synthetic Role Change User',
    JSON.stringify(['Customer Service']),
    'Customer Service'
  );

  const invalidRoleUpdate = await api(`/api/auth/staff/${staffId}/role`, {
    method: 'PATCH', body: { roles: ['Unrecognized Role'] }
  });
  assert.equal(invalidRoleUpdate.status, 400);
  const emptyRoleUpdate = await api(`/api/auth/staff/${staffId}/role`, {
    method: 'PATCH', body: { roles: [] }
  });
  assert.equal(emptyRoleUpdate.status, 400);
  assert.deepEqual(JSON.parse(db.prepare('SELECT roles FROM users WHERE id = ?').get(staffId).roles), ['Customer Service']);
  const weakPasswordStaffCreate = await api('/api/auth/staff', {
    method: 'POST',
    body: { username: 'weak-password-staff', password: 'too-short', fullname: 'Synthetic Weak Password', roles: ['Sales'] }
  });
  assert.equal(weakPasswordStaffCreate.status, 400);
  assert.equal(db.prepare('SELECT id FROM users WHERE username = ?').get('weak-password-staff'), undefined);

  const invalidStaffCreate = await api('/api/auth/staff', {
    method: 'POST',
    body: { username: 'invalid-role-staff', password: 'synthetic-password', fullname: 'Synthetic Invalid Role', roles: ['Unrecognized Role'] }
  });
  assert.equal(invalidStaffCreate.status, 400);
  assert.equal(db.prepare('SELECT id FROM users WHERE username = ?').get('invalid-role-staff'), undefined);

  const hrToken = createTestToken({ id: 'EMP-000', username: 'hr.role-manager', roles: ['HR'], fullname: 'Synthetic HR Role Manager' });
  const deniedPrivilegedAssignment = await api(`/api/auth/staff/${staffId}/role`, {
    method: 'PATCH', authToken: hrToken, body: { roles: ['Admin'] }
  });
  assert.equal(deniedPrivilegedAssignment.status, 403);
  const allowedOperationalAssignment = await api(`/api/auth/staff/${staffId}/role`, {
    method: 'PATCH', authToken: hrToken, body: { roles: ['Sales'] }
  });
  assert.equal(allowedOperationalAssignment.status, 200);
  assert.deepEqual(JSON.parse(db.prepare('SELECT roles FROM users WHERE id = ?').get(staffId).roles), ['Sales']);
  const deniedPrivilegedStaffCreate = await api('/api/auth/staff', {
    method: 'POST', authToken: hrToken,
    body: { username: 'hr-created-admin', password: 'synthetic-password', fullname: 'Synthetic Admin', roles: ['Dev'] }
  });
  assert.equal(deniedPrivilegedStaffCreate.status, 403);
  assert.equal(db.prepare('SELECT id FROM users WHERE username = ?').get('hr-created-admin'), undefined);
  const restoreFixtureRoles = await api(`/api/auth/staff/${staffId}/role`, {
    method: 'PATCH', body: { roles: ['Customer Service'] }
  });
  assert.equal(restoreFixtureRoles.status, 200);

  const firstToken = createTestToken({ id: staffId, username: 'role-change-fixture', roles: ['Customer Service'], fullname: 'Synthetic Role Change User' });
  const secondToken = createTestToken({ id: staffId, username: 'role-change-fixture', roles: ['Customer Service'], fullname: 'Synthetic Role Change User' });
  const sessionIds = [firstToken, secondToken].map((sessionToken) => jwt.verify(sessionToken, process.env.JWT_SECRET).sid);
  assert.equal((await api('/api/tickets', { authToken: firstToken })).status, 200);

  const eventStart = emittedEvents.length;
  const roleUpdate = await api(`/api/auth/staff/${staffId}/role`, {
    method: 'PATCH',
    body: { roles: ['Sales'] }
  });
  assert.equal(roleUpdate.status, 200);
  assert.deepEqual(JSON.parse(db.prepare('SELECT roles FROM users WHERE id = ?').get(staffId).roles), ['Sales']);
  for (const sessionId of sessionIds) {
    assert.ok(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(sessionId).revoked_at);
    assert.ok(emittedEvents.slice(eventStart).some((event) => (
      event.room === `authenticated-session:${sessionId}` && event.eventName === 'session-revoked'
    )));
  }
  assert.ok(emittedEvents.slice(eventStart).some(({ eventName }) => eventName === 'erp-data-changed'));
  assert.equal((await api('/api/tickets', { authToken: firstToken })).status, 401);
  assert.equal((await api('/api/sales/pipeline', { authToken: secondToken })).status, 401);

  const currentRoleToken = createTestToken({ id: staffId, username: 'role-change-fixture', roles: ['Sales'], fullname: 'Synthetic Role Change User' });
  const currentSessionId = jwt.verify(currentRoleToken, process.env.JWT_SECRET).sid;
  const unchangedRoles = await api(`/api/auth/staff/${staffId}/role`, {
    method: 'PATCH',
    body: { roles: ['Sales'] }
  });
  assert.equal(unchangedRoles.status, 200);
  assert.equal(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(currentSessionId).revoked_at, null,
    'saving the same role assignment does not log the user out unnecessarily');
});

test('notification reads are user-scoped, projected, and non-cacheable', async () => {
  const ownNotification = db.prepare(`
    INSERT INTO notifications (user_id, dedupe_key, reference_id, title, message, type)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('EMP-000', 'workflow-own-notification', 'PRIVATE-REFERENCE-001', 'Own notification', 'Synthetic private message.', 'System');
  const otherNotification = db.prepare(`
    INSERT INTO notifications (user_id, dedupe_key, reference_id, title, message, type)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('EMP-STAFF-LOOKUP-001', 'workflow-other-notification', 'PRIVATE-REFERENCE-002', 'Other notification', 'Must not be returned.', 'System');

  try {
    const response = await api('/api/auth/notifications');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const notifications = await response.json();
    assert.deepEqual(notifications.map((notification) => notification.id), [Number(ownNotification.lastInsertRowid)]);
    assert.deepEqual(Object.keys(notifications[0]).sort(), ['id', 'title', 'message', 'type', 'created_at'].sort());
    for (const privateField of ['user_id', 'dedupe_key', 'reference_id', 'is_read']) {
      assert.equal(Object.hasOwn(notifications[0], privateField), false, `notification projection omits ${privateField}`);
    }
  } finally {
    db.prepare('DELETE FROM notifications WHERE id IN (?, ?)')
      .run(Number(ownNotification.lastInsertRowid), Number(otherNotification.lastInsertRowid));
  }
});

test('notification history is searchable, paginated, private, and role-projected', async () => {
  const salesId = 'EMP-NOTIFICATION-HISTORY-SALES';
  const otherId = 'EMP-NOTIFICATION-HISTORY-OTHER';
  const insertUser = db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, department, is_active)
    VALUES (?, ?, 'synthetic-test-hash', ?, ?, 'Synthetic', 1)
  `);
  insertUser.run(salesId, 'notification.history.sales', 'Synthetic Sales History Viewer', JSON.stringify(['Sales']));
  insertUser.run(otherId, 'notification.history.other', 'Synthetic Other History Owner', JSON.stringify(['HR']));
  const salesToken = createTestToken({
    id: salesId, username: 'notification.history.sales', roles: ['Sales'], fullname: 'Synthetic Sales History Viewer'
  });
  const insertNotification = db.prepare(`
    INSERT INTO notifications (user_id, dedupe_key, reference_id, title, message, type, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ownIds = [];
  const salesNotificationIds = {};
  try {
    ownIds.push(Number(insertNotification.run(
      'EMP-000', 'history-own-old-unread', 'PRIVATE-REF-OLD-UNREAD', 'Old unread system update', 'Older private text.', 'System', 0, '2026-11-10 10:00:00'
    ).lastInsertRowid));
    ownIds.push(Number(insertNotification.run(
      'EMP-000', 'history-own-read', 'PRIVATE-REF-READ', 'Read system update', 'Previously read message.', 'System', 1, '2026-11-11 10:00:00'
    ).lastInsertRowid));
    ownIds.push(Number(insertNotification.run(
      'EMP-000', 'history-own-new-unread', 'PRIVATE-REF-NEW', 'Newest system update', 'Latest private text.', 'System', 0, '2026-11-12 10:00:00'
    ).lastInsertRowid));
    insertNotification.run(otherId, 'history-other', 'OTHER-PRIVATE-REF', 'Other account update', 'Must remain private.', 'System', 0, '2026-11-13 10:00:00');
    salesNotificationIds.visible = Number(insertNotification.run(
      salesId, 'history-sales-system', 'SALES-REF-SYSTEM', 'Sales system update', 'Visible sales alert.', 'System', 0, '2026-11-13 10:01:00'
    ).lastInsertRowid);
    salesNotificationIds.other = Number(insertNotification.run(
      salesId, 'history-sales-other', 'SALES-REF-OTHER', 'Another system alert', 'Different visible notice.', 'System', 0, '2026-11-13 10:01:30'
    ).lastInsertRowid);
    salesNotificationIds.payment = Number(insertNotification.run(
      salesId, 'history-sales-payment', 'SALES-REF-PAYMENT', 'Hidden payment alert', 'Sensitive finance notice.', 'Payment', 0, '2026-11-13 10:02:00'
    ).lastInsertRowid);
    salesNotificationIds.due = Number(insertNotification.run(
      salesId, 'history-sales-due', 'SALES-REF-DUE', 'Hidden due alert', 'Sensitive due notice.', 'Payment Due', 0, '2026-11-13 10:03:00'
    ).lastInsertRowid);

    const firstResponse = await api('/api/auth/notifications/history?view=all&limit=2');
    assert.equal(firstResponse.status, 200);
    assert.equal(firstResponse.headers.get('cache-control'), 'private, no-store');
    const firstPage = await firstResponse.json();
    assert.deepEqual(firstPage.entries.map(({ id }) => id), ownIds.slice().reverse().slice(0, 2));
    assert.equal(firstPage.has_more, true);
    assert.equal(firstPage.next_cursor, ownIds[1]);
    assert.deepEqual(Object.keys(firstPage.entries[0]).sort(), ['id', 'title', 'message', 'type', 'is_read', 'created_at'].sort());
    for (const privateField of ['user_id', 'dedupe_key', 'reference_id']) {
      assert.equal(Object.hasOwn(firstPage.entries[0], privateField), false);
    }

    const secondResponse = await api(`/api/auth/notifications/history?view=all&limit=2&cursor=${firstPage.next_cursor}`);
    const secondPage = await secondResponse.json();
    assert.deepEqual(secondPage.entries.map(({ id }) => id), [ownIds[0]]);
    assert.equal(secondPage.has_more, false);
    assert.equal(secondPage.next_cursor, null);

    const unreadResponse = await api('/api/auth/notifications/history?view=unread&limit=10');
    const unreadPage = await unreadResponse.json();
    assert.deepEqual(unreadPage.entries.map(({ id }) => id), [ownIds[2], ownIds[0]]);
    assert.ok(unreadPage.entries.every(({ is_read }) => is_read === 0));
    const readResponse = await api('/api/auth/notifications/history?view=read&limit=10');
    assert.deepEqual((await readResponse.json()).entries.map(({ id }) => id), [ownIds[1]]);

    const searchResponse = await api('/api/auth/notifications/history?view=all&limit=10&q=old%20unread');
    assert.deepEqual((await searchResponse.json()).entries.map(({ id }) => id), [ownIds[0]]);

    const salesResponse = await api('/api/auth/notifications/history?view=all&limit=10', { authToken: salesToken });
    const salesHistory = await salesResponse.json();
    assert.deepEqual(salesHistory.entries.map(({ title }) => title), ['Another system alert', 'Sales system update']);

    const filteredReadResponse = await api('/api/auth/notifications/read-all?q=sales', { method: 'PATCH', authToken: salesToken });
    assert.equal(filteredReadResponse.status, 200);
    assert.equal((await filteredReadResponse.json()).updated_count, 1);
    assert.equal(db.prepare('SELECT is_read FROM notifications WHERE id = ?').get(salesNotificationIds.visible).is_read, 1,
      'the matching visible alert is marked read');
    assert.equal(db.prepare('SELECT is_read FROM notifications WHERE id = ?').get(salesNotificationIds.other).is_read, 0,
      'a nonmatching visible alert remains unread');

    const hiddenReadResponse = await api(`/api/auth/notifications/${salesNotificationIds.payment}/read`, {
      method: 'PATCH', authToken: salesToken
    });
    assert.equal(hiddenReadResponse.status, 404, 'roles without financial access cannot mutate hidden payment alerts');
    assert.equal(db.prepare('SELECT is_read FROM notifications WHERE id = ?').get(salesNotificationIds.payment).is_read, 0);

    const allVisibleReadResponse = await api('/api/auth/notifications/read-all', { method: 'PATCH', authToken: salesToken });
    assert.equal((await allVisibleReadResponse.json()).updated_count, 1);
    assert.equal(db.prepare('SELECT is_read FROM notifications WHERE id = ?').get(salesNotificationIds.other).is_read, 1);
    assert.equal(db.prepare('SELECT is_read FROM notifications WHERE id = ?').get(salesNotificationIds.due).is_read, 0,
      'bulk read preserves payment-due alerts hidden from the current role');
    assert.equal(db.prepare('SELECT is_read FROM notifications WHERE id = ?').get(salesNotificationIds.payment).is_read, 0,
      'bulk read also preserves payment alerts hidden from the current role');

    const invalidBulkRead = await api(`/api/auth/notifications/read-all?q=${'x'.repeat(101)}`, {
      method: 'PATCH', authToken: salesToken
    });
    assert.equal(invalidBulkRead.status, 400, 'bulk search validation matches history search validation');

    for (const invalidQuery of [
      'view=archived', 'limit=0', 'limit=101', 'cursor=0', 'cursor=not-a-number', `q=${'x'.repeat(101)}`
    ]) {
      const invalidResponse = await api(`/api/auth/notifications/history?${invalidQuery}`);
      assert.equal(invalidResponse.status, 400, `expected invalid query ${invalidQuery} to be rejected`);
    }
  } finally {
    db.prepare('DELETE FROM notifications WHERE dedupe_key LIKE ?').run('history-%');
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(salesId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(salesId, otherId);
  }
});

test('customer payment notices are delivered to financial roles and hidden from former or unrelated roles', async () => {
  const accountingId = 'EMP-NOTIFICATION-ACCOUNTING-001';
  const salesId = 'EMP-NOTIFICATION-SALES-001';
  const insertStaff = db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, department, is_active)
    VALUES (?, ?, 'synthetic-test-hash', ?, ?, ?, 1)
  `);
  insertStaff.run(accountingId, 'notification-accounting', 'Synthetic Accounting Recipient', JSON.stringify(['Accounting']), 'Finance');
  insertStaff.run(salesId, 'notification-sales', 'Synthetic Sales Recipient', JSON.stringify(['Sales']), 'Commercial');
  const salesToken = createTestToken({ id: salesId, username: 'notification-sales', roles: ['Sales'], fullname: 'Synthetic Sales Recipient' });

  const financialCustomer = {
    id: 'CUS-NOTIFICATION-001',
    name: 'Synthetic Financial Customer',
    voix_no: 'VN-NOTIFY-001'
  };
  const invoiceNumber = 'NOTIFY-REF-001';
  try {
    notifyPaymentReceived({ customer: financialCustomer, amount: 12500, invoiceNumber });
    const recipientIds = db.prepare(`
      SELECT user_id FROM notifications
      WHERE dedupe_key LIKE ? AND type = 'Payment'
      ORDER BY user_id
    `).all(`payment-received:${invoiceNumber}:%`).map(({ user_id }) => user_id);
    assert.ok(recipientIds.includes(accountingId), 'accounting receives payment notices');
    assert.equal(recipientIds.includes(salesId), false, 'sales does not receive customer payment details');

    const insertNotification = db.prepare(`
      INSERT INTO notifications (user_id, dedupe_key, reference_id, title, message, type)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertNotification.run(salesId, 'stale-payment-notification', financialCustomer.id, 'Old payment notice', 'Sensitive historical notice.', 'Payment');
    insertNotification.run(salesId, 'stale-due-notification', financialCustomer.id, 'Old due notice', 'Sensitive historical notice.', 'Payment Due');
    insertNotification.run(salesId, 'own-system-notification', null, 'System update', 'Synthetic non-financial message.', 'System');

    const feedResponse = await api('/api/auth/notifications', { authToken: salesToken });
    assert.equal(feedResponse.status, 200);
    assert.equal(feedResponse.headers.get('cache-control'), 'private, no-store');
    const feed = await feedResponse.json();
    assert.deepEqual(feed.map((notification) => notification.type), ['System']);
  } finally {
    db.prepare('DELETE FROM notifications WHERE dedupe_key LIKE ?').run(`payment-received:${invoiceNumber}:%`);
    db.prepare(`DELETE FROM notifications WHERE user_id = ? AND dedupe_key IN (?, ?, ?)`)
      .run(salesId, 'stale-payment-notification', 'stale-due-notification', 'own-system-notification');
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(salesId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(accountingId, salesId);
  }
});

test('sales and deployment reads enforce role-scoped projections and summary access', async () => {
  const salesToken = createTestToken({ id: 'EMP-000', username: 'sales.viewer', roles: ['Sales'], fullname: 'Sales Viewer' });
  const hrToken = createTestToken({ id: 'EMP-000', username: 'hr.viewer', roles: ['HR'], fullname: 'HR Viewer' });
  const accountingToken = createTestToken({ id: 'EMP-000', username: 'accounting.viewer', roles: ['Accounting'], fullname: 'Accounting Viewer' });
  const fiberToken = createTestToken({ id: 'EMP-000', username: 'fiber.viewer', roles: ['Fiber'], fullname: 'Fiber Viewer' });

  const pipelineSummaryBeforeResponse = await api('/api/sales/summary', { authToken: hrToken });
  assert.equal(pipelineSummaryBeforeResponse.status, 200);
  assert.equal(pipelineSummaryBeforeResponse.headers.get('cache-control'), 'private, no-store');
  const pipelineSummaryBefore = await pipelineSummaryBeforeResponse.json();
  assert.deepEqual(Object.keys(pipelineSummaryBefore), ['pipeline_value']);

  db.prepare(`
    INSERT INTO sales_pipeline (
      id, customer_name, customer_type, contact_email, contact_phone, location,
      survey_details, proposed_plan, amount, stage, sales_rep_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'SALE-ACCESS-ACTIVE', 'Pipeline Access Customer', 'Enterprise',
    'pipeline-private@example.test', '+2348000000201', 'Ikoyi, Lagos',
    'Private survey notes', 'Dedicated 80Mbps', 4321, 'Proposal', 'EMP-000'
  );
  db.prepare(`
    INSERT INTO sales_pipeline (id, customer_name, location, proposed_plan, amount, stage)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('SALE-ACCESS-WON', 'Won Access Customer', 'Ikeja, Lagos', 'FTTH 50Mbps', 6000, 'Closing/Won');
  db.prepare(`
    INSERT INTO sales_pipeline (id, customer_name, location, proposed_plan, amount, stage)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('SALE-ACCESS-LOST', 'Lost Access Customer', 'Lekki, Lagos', 'FTTH 30Mbps', 9000, 'Lost');

  const deniedSalesPipeline = await api('/api/sales/pipeline', { authToken: hrToken });
  assert.equal(deniedSalesPipeline.status, 403);
  const salesPipelineResponse = await api('/api/sales/pipeline', { authToken: salesToken });
  assert.equal(salesPipelineResponse.status, 200);
  assert.equal(salesPipelineResponse.headers.get('cache-control'), 'private, no-store');
  const activeSale = (await salesPipelineResponse.json()).find((sale) => sale.id === 'SALE-ACCESS-ACTIVE');
  assert.deepEqual(Object.keys(activeSale).sort(), [
    'id', 'customer_name', 'customer_type', 'contact_email', 'contact_phone', 'location', 'proposed_plan', 'amount', 'stage'
  ].sort());
  assert.equal(activeSale.contact_email, 'pipeline-private@example.test');
  assert.equal(activeSale.amount, 4321);

  const pipelineSummaryAfterResponse = await api('/api/sales/summary', { authToken: accountingToken });
  assert.equal(pipelineSummaryAfterResponse.status, 200);
  const pipelineSummaryAfter = await pipelineSummaryAfterResponse.json();
  assert.ok(Math.abs(pipelineSummaryAfter.pipeline_value - pipelineSummaryBefore.pipeline_value - 4321) < 0.001);

  const deploymentSummaryBeforeResponse = await api('/api/deployments/summary', { authToken: hrToken });
  assert.equal(deploymentSummaryBeforeResponse.status, 200);
  assert.equal(deploymentSummaryBeforeResponse.headers.get('cache-control'), 'private, no-store');
  const deploymentSummaryBefore = await deploymentSummaryBeforeResponse.json();
  assert.deepEqual(Object.keys(deploymentSummaryBefore), ['pending_count']);

  db.prepare(`
    INSERT INTO deployments (
      id, external_ref, customer_name, customer_type, email, phone, location, plan, amount,
      payment_mode, status, fat_box, splitter_port, onu_mac, assigned_ip, date_of_payment,
      priority, start_date, end_date, sales_made_by, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'DEP-ACCESS-PENDING', 'EXT-ACCESS-001', 'Deployment Access Customer', 'Enterprise',
    'deployment-private@example.test', '+2348000000202', 'Victoria Island, Lagos', 'Dedicated 80Mbps',
    76543, 'Cash', 'Awaiting Splicing', 'PRIVATE-FAT', 'PRIVATE-PORT', 'PRIVATE-ONU', '10.0.0.10',
    '2026-11-13', 'P0 (Critical)', '2026-11-13', null, 'EMP-PRIVATE', 'Private deployment notes'
  );
  db.prepare(`
    INSERT INTO deployments (id, customer_name, location, plan, amount, status)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('DEP-ACCESS-COMPLETE', 'Completed Access Customer', 'Ikeja, Lagos', 'FTTH 30Mbps', 25000, 'Completed');

  const deniedHrDeployments = await api('/api/deployments', { authToken: hrToken });
  assert.equal(deniedHrDeployments.status, 403);
  const salesDeploymentsResponse = await api('/api/deployments', { authToken: salesToken });
  assert.equal(salesDeploymentsResponse.status, 200);
  assert.equal(salesDeploymentsResponse.headers.get('cache-control'), 'private, no-store');
  const commercialDeployment = (await salesDeploymentsResponse.json()).find((deployment) => deployment.id === 'DEP-ACCESS-PENDING');
  assert.deepEqual(Object.keys(commercialDeployment).sort(), [
    'id', 'external_ref', 'customer_name', 'customer_type', 'location', 'plan',
    'amount', 'payment_mode', 'date_of_payment', 'priority', 'status'
  ].sort());
  assert.equal(commercialDeployment.amount, 76543);

  for (const operationalToken of [nocToken, fiberToken]) {
    const operationalResponse = await api('/api/deployments', { authToken: operationalToken });
    assert.equal(operationalResponse.status, 200);
    assert.equal(operationalResponse.headers.get('cache-control'), 'private, no-store');
    const operationalDeployment = (await operationalResponse.json()).find((deployment) => deployment.id === 'DEP-ACCESS-PENDING');
    assert.deepEqual(Object.keys(operationalDeployment).sort(), [
      'id', 'external_ref', 'customer_name', 'customer_type', 'location', 'plan', 'priority', 'status'
    ].sort());
    for (const sensitiveField of [
      'email', 'phone', 'amount', 'payment_mode', 'date_of_payment', 'sales_made_by', 'notes',
      'customer_id', 'sale_id', 'fat_box', 'splitter_port', 'onu_mac', 'assigned_ip'
    ]) {
      assert.equal(Object.hasOwn(operationalDeployment, sensitiveField), false, `operational projection omits ${sensitiveField}`);
    }
  }

  const deploymentSummaryAfterResponse = await api('/api/deployments/summary', { authToken: accountingToken });
  assert.equal(deploymentSummaryAfterResponse.status, 200);
  const deploymentSummaryAfter = await deploymentSummaryAfterResponse.json();
  assert.equal(deploymentSummaryAfter.pending_count, deploymentSummaryBefore.pending_count + 1);
});

test('deployment creation and completion do not guess between duplicate customer names', async () => {
  const uniqueCustomerId = 'CUST-DEP-UNIQUE-001';
  const uniqueCustomerName = 'Synthetic Unique Deployment Customer';
  db.prepare('INSERT INTO customers (id, voix_no, name) VALUES (?, ?, ?)')
    .run(uniqueCustomerId, 'VN-DEP-UNIQUE-001', uniqueCustomerName);
  const uniqueCreation = await api('/api/deployments', {
    method: 'POST',
    body: { customer_name: uniqueCustomerName, location: 'Yaba, Lagos', plan: 'Synthetic 30Mbps', amount: 8000 }
  });
  assert.equal(uniqueCreation.status, 201);
  const uniqueDeployment = await uniqueCreation.json();
  assert.equal(db.prepare('SELECT customer_id FROM deployments WHERE id = ?').get(uniqueDeployment.id).customer_id, uniqueCustomerId,
    'a unique legacy name still links to its existing customer');
  const malformedCompletion = await api(`/api/deployments/${uniqueDeployment.id}/resolve`, {
    method: 'PATCH',
    body: []
  });
  assert.equal(malformedCompletion.status, 400);
  assert.equal((await malformedCompletion.json()).message, 'Deployment completion data must be a JSON object.');
  assert.equal(db.prepare('SELECT status FROM deployments WHERE id = ?').get(uniqueDeployment.id).status, 'Awaiting Splicing');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounting_ledger WHERE reference_id = ?').get(uniqueDeployment.id).count, 0);

  const uniqueCompletion = await api(`/api/deployments/${uniqueDeployment.id}/resolve`, {
    method: 'PATCH',
    body: { fat_box: 'FAT-TEST-02' }
  });
  assert.equal(uniqueCompletion.status, 200);
  assert.equal((await uniqueCompletion.json()).customer.id, uniqueCustomerId);

  const explicitLink = await api('/api/deployments', {
    method: 'POST',
    body: {
      customer_id: uniqueCustomerId,
      customer_name: 'Mismatched Untrusted Label',
      customer_type: 'FTTH',
      location: 'Yaba, Lagos',
      plan: 'Synthetic 30Mbps',
      amount: 4000
    }
  });
  assert.equal(explicitLink.status, 201);
  const explicitDeployment = await explicitLink.json();
  assert.equal(db.prepare('SELECT customer_id, customer_name, customer_type FROM deployments WHERE id = ?').get(explicitDeployment.id).customer_id, uniqueCustomerId);
  assert.deepEqual(db.prepare('SELECT customer_id, customer_name, customer_type FROM deployments WHERE id = ?').get(explicitDeployment.id), {
    customer_id: uniqueCustomerId,
    customer_name: uniqueCustomerName,
    customer_type: 'FTTH'
  });

  const duplicateName = 'Synthetic Duplicate Deployment Account';
  const duplicateIds = ['CUST-DEP-DUP-001', 'CUST-DEP-DUP-002'];
  for (const [index, id] of duplicateIds.entries()) {
    db.prepare('INSERT INTO customers (id, voix_no, name) VALUES (?, ?, ?)')
      .run(id, `VN-DEP-DUP-${index + 1}`, duplicateName);
  }

  const invalidExplicitCustomer = await api('/api/deployments', {
    method: 'POST',
    body: {
      customer_id: 'CUST-DEP-MISSING',
      customer_name: duplicateName,
      location: 'Ikeja, Lagos',
      plan: 'Synthetic 50Mbps',
      amount: 10000
    }
  });
  assert.equal(invalidExplicitCustomer.status, 400, 'an explicitly selected missing customer must not silently become an unlinked deployment');

  const creation = await api('/api/deployments', {
    method: 'POST',
    body: {
      customer_name: duplicateName,
      location: 'Ikeja, Lagos',
      plan: 'Synthetic 50Mbps',
      amount: 10000,
      date_of_payment: '2026-11-13'
    }
  });
  assert.equal(creation.status, 201);
  const deployment = await creation.json();
  assert.equal(db.prepare('SELECT customer_id FROM deployments WHERE id = ?').get(deployment.id).customer_id, null,
    'duplicate names do not link the deployment to either existing customer');

  const completionResponse = await api(`/api/deployments/${deployment.id}/resolve`, {
    method: 'PATCH',
    body: { fat_box: 'FAT-TEST-01', splitter_port: 'Port 1' }
  });
  assert.equal(completionResponse.status, 200);
  const completion = await completionResponse.json();
  assert.ok(completion.customer.id);
  assert.equal(duplicateIds.includes(completion.customer.id), false,
    'completion must not attach this deployment to either same-name account arbitrarily');
  assert.equal(db.prepare('SELECT customer_id FROM deployments WHERE id = ?').get(deployment.id).customer_id, completion.customer.id);
  const generatedVoixNumber = db.prepare('SELECT voix_no FROM customers WHERE id = ?').get(completion.customer.id).voix_no;
  assert.match(generatedVoixNumber, /^VX-\d{6}$/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM customers WHERE voix_no = ?').get(generatedVoixNumber).count, 1);
  assert.equal(db.prepare('SELECT customer_id FROM accounting_ledger WHERE reference_id = ?').get(deployment.id).customer_id, completion.customer.id,
    'the initial payment follows the safely resolved customer profile');
});

test('deployment completion keeps CRM fields private from operational roles', async () => {
  db.prepare(`
    INSERT INTO deployments (
      id, customer_name, customer_type, email, phone, location, plan, amount,
      payment_mode, status, date_of_payment, priority, sales_made_by, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'DEP-NOC-COMPLETION-001', 'Operational Completion Customer', 'Enterprise',
    'private-completion@example.test', '+2348000000203', 'Yaba, Lagos', 'Enterprise 50Mbps',
    88000, 'Bank Transfer', 'Awaiting Splicing', '2026-11-13', 'P1', 'PRIVATE-STAFF-ID', 'Private notes'
  );

  const completionResponse = await api('/api/deployments/DEP-NOC-COMPLETION-001/resolve', {
    method: 'PATCH',
    authToken: nocToken,
    body: { fat_box: 'FAT-YB-01', splitter_port: 'Port 4', onu_mac: 'AA:BB:CC:DD:EE:03', assigned_ip: '10.0.0.13' }
  });
  assert.equal(completionResponse.status, 200);
  assert.equal(completionResponse.headers.get('cache-control'), 'private, no-store');
  const completion = await completionResponse.json();
  assert.equal(completion.payment_created, true);
  assert.deepEqual(Object.keys(completion.deployment).sort(), [
    'id', 'external_ref', 'customer_name', 'customer_type', 'location', 'plan', 'priority', 'status'
  ].sort());
  assert.equal(completion.deployment.status, 'Completed');
  assert.deepEqual(Object.keys(completion.customer).sort(), ['id', 'name', 'customer_type', 'status'].sort());
  for (const privateField of ['email', 'phone', 'amount', 'payment_mode', 'date_of_payment', 'sales_made_by', 'customer_id', 'fat_box', 'splitter_port', 'onu_mac', 'assigned_ip']) {
    assert.equal(Object.hasOwn(completion.deployment, privateField), false, `operational completion omits ${privateField}`);
  }
  for (const privateField of ['email', 'phone', 'address', 'ip_address', 'mac_address', 'amount_paid', 'outstanding_balance']) {
    assert.equal(Object.hasOwn(completion.customer, privateField), false, `operational completion omits customer ${privateField}`);
  }
  const storedCustomer = db.prepare('SELECT email, phone FROM customers WHERE id = ?').get(completion.customer.id);
  assert.equal(storedCustomer.email, 'private-completion@example.test');
  assert.equal(storedCustomer.phone, '+2348000000203');

  const deniedNocProfile = await api(`/api/crm/customers/${encodeURIComponent(completion.customer.id)}/profile`, { authToken: nocToken });
  assert.equal(deniedNocProfile.status, 403);
});

test('sales win creates one deployment and completion records the initial payment on the customer profile', async () => {
  const leadResponse = await api('/api/sales/pipeline', {
    method: 'POST',
    body: {
      customer_name: 'E2E Deployment Customer',
      customer_type: 'Enterprise',
      contact_email: 'customer@example.test',
      contact_phone: '+2348000000101',
      location: 'Victoria Island, Lagos',
      survey_details: 'Fiber available at the premises',
      proposed_plan: 'Dedicated 100Mbps',
      amount: '48000',
      stage: 'Lead'
    }
  });
  assert.equal(leadResponse.status, 201);
  const lead = await leadResponse.json();

  const wonResponse = await api(`/api/sales/pipeline/${lead.id}/stage`, {
    method: 'PATCH',
    body: { stage: 'Closing/Won' }
  });
  assert.equal(wonResponse.status, 200);
  const won = await wonResponse.json();
  assert.ok(won.deployment_id);

  const duplicateWinResponse = await api(`/api/sales/pipeline/${lead.id}/stage`, {
    method: 'PATCH',
    body: { stage: 'Closing/Won' }
  });
  assert.equal(duplicateWinResponse.status, 200);
  assert.equal(duplicateWinResponse.headers.get('content-type')?.includes('application/json'), true);
  assert.equal(db.prepare('SELECT count(*) AS count FROM deployments WHERE sale_id = ?').get(lead.id).count, 1);

  const deploymentsResponse = await api('/api/deployments');
  assert.equal(deploymentsResponse.status, 200);
  const deployments = await deploymentsResponse.json();
  const deployment = deployments.find((record) => record.id === won.deployment_id);
  assert.ok(deployment);
  assert.equal(deployment.amount, 48000);
  assert.equal(deployment.customer_type, 'Enterprise');
  assert.equal(Object.hasOwn(deployment, 'email'), false);
  assert.equal(db.prepare('SELECT email FROM deployments WHERE id = ?').get(deployment.id).email, 'customer@example.test');
  assert.equal(deployment.payment_mode, 'Bank Transfer');
  assert.equal(deployment.date_of_payment, getBusinessDateIso());

  const completionResponse = await api(`/api/deployments/${deployment.id}/resolve`, {
    method: 'PATCH',
    body: { fat_box: 'FAT-VI-02', splitter_port: 'Port 7', onu_mac: 'AA:BB:CC:DD:EE:01', assigned_ip: '10.20.0.11' }
  });
  assert.equal(completionResponse.status, 200);
  const completion = await completionResponse.json();
  assert.equal(completion.payment_created, true);
  assert.equal(completion.deployment.status, 'Completed');
  assert.ok(completion.customer.id);

  db.prepare(`
    INSERT INTO accounting_ledger (
      customer_id, entry_date, inv_no, customer_name, customer_type, type, category,
      description, gross_amount, net_amount, payment_mode
    ) VALUES (?, '2999-12-31', 'TEST-FUTURE-SUBSCRIPTION', ?, 'FTTH', 'Income',
      'Monthly Bandwidth Subscription', 'Later subscription payment', 12000, 12000, 'Bank Transfer')
  `).run(completion.customer.id, completion.customer.name);

  const profileResponse = await api(`/api/crm/customers/${encodeURIComponent(completion.customer.id)}/profile`);
  assert.equal(profileResponse.status, 200);
  const profile = await profileResponse.json();
  assert.equal(profile.customer.amount_paid, 48000);
  assert.equal(profile.customer.customer_type, 'Enterprise');
  assert.equal(profile.customer.email, 'customer@example.test');
  assert.equal(profile.customer.last_payment_date, deployment.date_of_payment);
  assert.equal(profile.payments.length, 2);
  assert.deepEqual(Object.keys(profile.payments[0]).sort(), [
    'id', 'entry_date', 'inv_no', 'type', 'category', 'description', 'gross_amount',
    'vat_amount', 'net_amount', 'payment_mode', 'duration_months', 'next_due_date',
    'received_by', 'approved_by'
  ].sort());
  assert.equal(Object.hasOwn(profile.payments[0], 'customer_id'), false);
  assert.equal(Object.hasOwn(profile.payments[0], 'reference_id'), false);
  const storedInitialPayment = db.prepare('SELECT customer_id, reference_id FROM accounting_ledger WHERE reference_id = ?').get(deployment.id);
  assert.deepEqual(storedInitialPayment, { customer_id: profile.customer.id, reference_id: deployment.id });
  assert.equal(profile.payments[0].category, 'Installation & Setup Fee');
  assert.equal(profile.payments[0].gross_amount, 48000);
  assert.equal(profile.payments[0].payment_mode, 'Bank Transfer');
  assert.equal(profile.payments[1].category, 'Monthly Bandwidth Subscription');

  const repeatCompletionResponse = await api(`/api/deployments/${deployment.id}/resolve`, {
    method: 'PATCH',
    body: { fat_box: 'FAT-VI-02', splitter_port: 'Port 7' }
  });
  assert.equal(repeatCompletionResponse.status, 200);
  assert.equal((await repeatCompletionResponse.json()).payment_created, false);
  assert.equal(db.prepare('SELECT count(*) AS count FROM accounting_ledger WHERE reference_id = ?').get(deployment.id).count, 1);
  assert.equal(db.prepare('SELECT amount_paid FROM customers WHERE id = ?').get(profile.customer.id).amount_paid, 48000);

  const manualDeploymentResponse = await api('/api/deployments', {
    method: 'POST',
    body: {
      customer_name: 'Manual E2E Deployment Customer',
      customer_type: 'Enterprise',
      email: 'manual.customer@example.test',
      phone: '+2348000000102',
      location: 'Ikeja, Lagos',
      plan: 'Enterprise 50Mbps',
      amount: 12000,
      payment_mode: 'Cash',
      date_of_payment: '2026-11-13',
      sales_made_by: 'Manual Test'
    }
  });
  assert.equal(manualDeploymentResponse.status, 201);
  const manualDeployment = await manualDeploymentResponse.json();
  const manualCompletionResponse = await api(`/api/deployments/${manualDeployment.id}/resolve`, {
    method: 'PATCH',
    body: { fat_box: 'FAT-IK-01' }
  });
  assert.equal(manualCompletionResponse.status, 200);
  const manualCompletion = await manualCompletionResponse.json();
  const manualProfileResponse = await api(`/api/crm/customers/${encodeURIComponent(manualCompletion.customer.id)}/profile`);
  const manualProfile = await manualProfileResponse.json();
  assert.equal(manualProfile.customer.email, 'manual.customer@example.test');
  assert.equal(manualProfile.customer.customer_type, 'Enterprise');
  assert.equal(manualProfile.payments[0].category, 'Installation & Setup Fee');
  assert.equal(manualProfile.payments[0].gross_amount, 12000);
  const manualProfileDeployment = manualProfile.deployments.find((deployment) => deployment.id === manualDeployment.id);
  assert.ok(manualProfileDeployment);
  assert.deepEqual(Object.keys(manualProfileDeployment).sort(), [
    'id', 'external_ref', 'status', 'plan', 'customer_type', 'location', 'start_date', 'end_date', 'notes'
  ].sort());
  for (const privateField of ['email', 'phone', 'amount', 'payment_mode', 'date_of_payment', 'sales_made_by', 'customer_id', 'fat_box', 'onu_mac', 'assigned_ip']) {
    assert.equal(Object.hasOwn(manualProfileDeployment, privateField), false, `customer deployment history omits ${privateField}`);
  }
});

test('sales and ticket endpoints reject invalid data and return created ticket IDs', async () => {
  const badSale = await api('/api/sales/pipeline', {
    method: 'POST',
    body: { customer_name: 'Bad Sale', location: 'Lagos', proposed_plan: 'Plan', amount: 'NaN' }
  });
  assert.equal(badSale.status, 400);

  const invalidStage = await api('/api/sales/pipeline/does-not-matter/stage', { method: 'PATCH', body: [] });
  assert.equal(invalidStage.status, 400);
  assert.equal(invalidStage.headers.get('content-type')?.includes('application/json'), true);
  assert.equal((await invalidStage.json()).message, 'Select a valid sales stage.');

  const validSale = {
    customer_name: 'Synthetic Validation Lead',
    customer_type: 'FTTH',
    contact_email: 'validation@example.test',
    contact_phone: '+2348000000150',
    location: 'TEST-ONLY validation lab',
    survey_details: 'Synthetic test only.',
    proposed_plan: 'Synthetic 30 Mbps',
    amount: '100.00',
    stage: 'Lead'
  };
  const invalidSales = [
    { contact_email: 'not-an-email' },
    { customer_name: 'L'.repeat(161) },
    { location: 'X'.repeat(241) },
    { survey_details: 'S'.repeat(2001) },
    { contact_phone: `+2348000000${String.fromCharCode(1)}` },
    { amount: '1000000000000.01' }
  ];
  for (const invalidFields of invalidSales) {
    const response = await api('/api/sales/pipeline', {
      method: 'POST',
      body: { ...validSale, ...invalidFields }
    });
    assert.equal(response.status, 400);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM sales_pipeline WHERE customer_name = ?').get(validSale.customer_name).count, 0);

  const zeroPaymentDeployment = await api('/api/deployments', {
    method: 'POST',
    body: { customer_name: 'Unpaid Deployment', location: 'Lagos', plan: 'FTTH 50Mbps', amount: 0 }
  });
  assert.equal(zeroPaymentDeployment.status, 400);

  const ticketCountBeforeMalformedCreate = db.prepare('SELECT COUNT(*) AS count FROM tickets').get().count;
  const malformedTicket = await api('/api/tickets', { method: 'POST', body: [] });
  assert.equal(malformedTicket.status, 400);
  assert.equal((await malformedTicket.json()).message, 'Ticket request must be a JSON object.');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tickets').get().count, ticketCountBeforeMalformedCreate);

  const ticketResponse = await api('/api/tickets', {
    method: 'POST',
    body: {
      customer_name: 'Support Test Customer',
      title: 'No internet access',
      category: 'Connectivity',
      date_received: '2026-11-13',
      location: 'Ikeja, Lagos',
      description: 'Test ticket created by the isolated integration suite'
    }
  });
  assert.equal(ticketResponse.status, 201);
  const ticket = await ticketResponse.json();
  assert.match(ticket.id, /^TKT-/);
  assert.ok(db.prepare('SELECT id FROM tickets WHERE id = ?').get(ticket.id));

  const ticketWithoutDateResponse = await api('/api/tickets', {
    method: 'POST',
    body: {
      customer_name: 'Business Date Test Customer',
      title: 'Ticket with default date',
      location: 'Lagos',
      description: 'Synthetic default date test'
    }
  });
  assert.equal(ticketWithoutDateResponse.status, 201);
  const ticketWithoutDate = await ticketWithoutDateResponse.json();
  assert.equal(
    db.prepare('SELECT date_received FROM tickets WHERE id = ?').get(ticketWithoutDate.id).date_received,
    getBusinessDateIso()
  );

  db.prepare("UPDATE tickets SET status = 'Pending Review' WHERE id = ?").run(ticket.id);
  const invalidEscalation = await api(`/api/tickets/${ticket.id}/escalate`, { method: 'PATCH' });
  assert.equal(invalidEscalation.status, 409);
});

test('ticket dispatch, materials requisition, inventory issue, work-order completion and fiber report are retry-safe', async () => {
  const staffRows = [
    ['EMP-FIBER-LEAD', 'fiber.lead', 'Fiber Lead', ['HOD Fiber']],
    ['EMP-FIBER-TECH-1', 'fiber.tech1', 'Fiber Technician One', ['Fiber']],
    ['EMP-FIBER-TECH-2', 'fiber.tech2', 'Fiber Technician Two', ['Fiber']]
  ];
  for (const [id, username, fullname, roles] of staffRows) {
    db.prepare(`
      INSERT INTO users (id, username, password, fullname, roles, department, is_active)
      VALUES (?, ?, 'test-password-hash', ?, ?, 'Fiber', 1)
    `).run(id, username, fullname, JSON.stringify(roles));
  }

  const teamResponse = await api('/api/teams/daily', {
    method: 'POST',
    body: {
      name: 'Integration Fiber Team',
      leader_id: 'EMP-FIBER-LEAD',
      member_ids: ['EMP-FIBER-TECH-1', 'EMP-FIBER-TECH-2'],
      assigned_vehicle: 'Test vehicle'
    }
  });
  assert.equal(teamResponse.status, 201);
  const originalTeam = await teamResponse.json();
  assert.equal(
    db.prepare('SELECT created_date FROM daily_teams WHERE id = ?').get(originalTeam.id).created_date,
    getBusinessDateIso()
  );
  const dailyTeamsResponse = await api('/api/teams/daily', { authToken: nocToken });
  assert.equal(dailyTeamsResponse.status, 200);
  assert.ok((await dailyTeamsResponse.json()).some((team) => team.id === originalTeam.id));

  const splitResponse = await api(`/api/teams/daily/${originalTeam.id}/split`, {
    method: 'POST',
    body: {
      detach_member_ids: ['EMP-FIBER-TECH-1', 'EMP-FIBER-TECH-2'],
      new_team: {
        name: 'Integration Fiber Sub-Team',
        leader_id: 'EMP-FIBER-TECH-1',
        member_ids: ['EMP-FIBER-TECH-2'],
        assigned_vehicle: 'Test van'
      }
    }
  });
  assert.equal(splitResponse.status, 201);
  const subTeam = await splitResponse.json();
  assert.equal(
    db.prepare('SELECT created_date FROM daily_teams WHERE id = ?').get(subTeam.id).created_date,
    getBusinessDateIso()
  );
  assert.deepEqual(JSON.parse(db.prepare('SELECT member_ids FROM daily_teams WHERE id = ?').get(originalTeam.id).member_ids), []);

  const stockResponse = await api('/api/inventory', {
    method: 'POST',
    body: { item_name: 'Integration Drop Cable', category: 'Drop Cable', qty: 5, unit_cost: 1200, min_alert_qty: 1 }
  });
  assert.equal(stockResponse.status, 201);
  const stock = await stockResponse.json();

  const ticketResponse = await api('/api/tickets', {
    method: 'POST',
    body: {
      customer_name: 'Fiber Workflow Customer',
      title: 'Drop cable damage',
      category: 'Fiber Cut',
      priority: 'High',
      date_received: '2026-11-13',
      location: 'Ikeja, Lagos',
      description: 'Fiber cut reported near the customer site'
    }
  });
  assert.equal(ticketResponse.status, 201);
  const ticket = await ticketResponse.json();

  const dispatchResponse = await api(`/api/tickets/${ticket.id}/convert-to-work-order`, {
    method: 'POST',
    authToken: nocToken,
    body: { team_id: subTeam.id, objective: 'Repair drop cable', location: 'Ikeja, Lagos', assigned_materials: [] }
  });
  assert.equal(dispatchResponse.status, 201);
  const workOrder = await dispatchResponse.json();
  const duplicateDispatchResponse = await api(`/api/tickets/${ticket.id}/convert-to-work-order`, {
    method: 'POST',
    authToken: nocToken,
    body: { team_id: subTeam.id, objective: 'Repair drop cable', location: 'Ikeja, Lagos', assigned_materials: [] }
  });
  assert.equal(duplicateDispatchResponse.status, 200);
  assert.equal((await duplicateDispatchResponse.json()).id, workOrder.id);

  const unsupportedTicketResponse = await api('/api/tickets', {
    method: 'POST',
    body: { customer_name: 'Unsupported Status Customer', query_type: 'General inquiry', location: 'Ikeja, Lagos', date_received: '2026-11-13' }
  });
  const unsupportedTicket = await unsupportedTicketResponse.json();
  db.prepare("UPDATE tickets SET status = 'Pending Review' WHERE id = ?").run(unsupportedTicket.id);
  const unsupportedDispatchResponse = await api(`/api/tickets/${unsupportedTicket.id}/convert-to-work-order`, {
    method: 'POST',
    authToken: nocToken,
    body: { team_id: subTeam.id, objective: 'Review ticket status', location: 'Ikeja, Lagos', assigned_materials: [] }
  });
  assert.equal(unsupportedDispatchResponse.status, 409);
  assert.equal(db.prepare('SELECT count(*) AS count FROM work_orders WHERE ticket_id = ?').get(unsupportedTicket.id).count, 0);

  const requisitionResponse = await api('/api/inventory/requisitions', {
    method: 'POST',
    body: {
      type: 'Materials',
      purpose: 'Replace damaged drop cable',
      work_order_id: workOrder.id,
      materials_list: [{ itemId: stock.id, itemName: 'Integration Drop Cable', qty: 2 }]
    }
  });
  assert.equal(requisitionResponse.status, 201);
  const requisition = await requisitionResponse.json();

  const missingExpectedStage = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
    method: 'PATCH', authToken: accountingToken, body: {}
  });
  assert.equal(missingExpectedStage.status, 400, 'approval actions must include the stage shown to the reviewer');

  // Only accounting may open a requisition. A GM or Dev account reaching for
  // the first signature is refused, because accounting is the desk that pays.
  for (const [label, unauthorized] of [['GM', gmToken], ['Dev', token], ['HR', hrToken], ['Inventory', inventoryToken]]) {
    const refused = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
      method: 'PATCH', authToken: unauthorized, body: { expected_stage: 'Pending Accounting' }
    });
    assert.equal(refused.status, 403, `${label} must not approve the accounting stage`);
  }

  const firstApproval = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
    method: 'PATCH', authToken: accountingToken, body: { expected_stage: 'Pending Accounting' }
  });
  assert.equal(firstApproval.status, 200);
  const duplicateApproval = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
    method: 'PATCH', authToken: accountingToken, body: { expected_stage: 'Pending Accounting' }
  });
  assert.equal(duplicateApproval.status, 409,
    'a repeated approval based on an old stage must not advance a privileged reviewer through multiple steps');
  assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(requisition.id).approval_stage, 'Pending HR');

  // Accounting cannot also sign the HR step it just forwarded to.
  const skipAhead = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
    method: 'PATCH', authToken: accountingToken, body: { expected_stage: 'Pending HR' }
  });
  assert.equal(skipAhead.status, 403, 'a desk cannot approve the stage after its own');

  const staleRejection = await api(`/api/inventory/requisitions/${requisition.id}/reject`, {
    method: 'PATCH', authToken: hrToken, body: { expected_stage: 'Pending Accounting' }
  });
  assert.equal(staleRejection.status, 409, 'a rejection from a stale approval card cannot affect a later stage');
  assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(requisition.id).approval_stage, 'Pending HR');

  // Dev signed the request in the first place, so every stage still moves one
  // desk at a time; the GM step is signed by the GM token only.
  for (const [expected_stage, deskToken] of [['Pending HR', hrToken], ['Pending GM', gmToken]]) {
    const approval = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
      method: 'PATCH', authToken: deskToken, body: { expected_stage }
    });
    assert.equal(approval.status, 200, `${expected_stage} should be approvable by its own desk`);
  }
  assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(requisition.id).approval_stage, 'Pending Inventory');
  const issueResponse = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
    method: 'PATCH', authToken: inventoryToken, body: { expected_stage: 'Pending Inventory' }
  });
  assert.equal(issueResponse.status, 200);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 3);
  assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(requisition.id).approval_stage, 'Completed');

  const retryIssueResponse = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
    method: 'PATCH', authToken: inventoryToken, body: { expected_stage: 'Pending Inventory' }
  });
  assert.equal(retryIssueResponse.status, 200);
  assert.deepEqual(await retryIssueResponse.json(), {
    already_completed: true,
    message: 'Materials were already issued; inventory was not changed again.'
  });
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 3,
    'an issuance retry must never deduct inventory a second time');
  const unauthorizedIssueRetry = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
    method: 'PATCH', authToken: nocToken, body: { expected_stage: 'Pending Inventory' }
  });
  assert.equal(unauthorizedIssueRetry.status, 403,
    'the idempotent result is limited to roles allowed to issue materials');

  const excessiveReturn = await api(`/api/tickets/work-orders/${workOrder.id}/complete`, {
    method: 'PATCH',
    body: { leftover_materials: [{ itemId: stock.id, itemName: 'Integration Drop Cable', qty: 3 }], return_to_inventory: true }
  });
  assert.equal(excessiveReturn.status, 409);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 3);
  assert.equal(db.prepare('SELECT status FROM work_orders WHERE id = ?').get(workOrder.id).status, 'Assigned');

  const completePayload = { leftover_materials: [{ itemId: stock.id, itemName: 'Integration Drop Cable', qty: 1 }], return_to_inventory: true };
  const completeResponse = await api(`/api/tickets/work-orders/${workOrder.id}/complete`, { method: 'PATCH', body: completePayload });
  assert.equal(completeResponse.status, 200);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 4);
  const repeatComplete = await api(`/api/tickets/work-orders/${workOrder.id}/complete`, { method: 'PATCH', body: completePayload });
  assert.equal(repeatComplete.status, 200);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 4);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(ticket.id).status, 'Resolved');
  const completedActivityResponse = await api(`/api/tickets/${ticket.id}/activity`);
  assert.equal(completedActivityResponse.status, 200);
  const completedActivity = await completedActivityResponse.json();
  assert.deepEqual(completedActivity.map((entry) => entry.action), [
    'ticket_created', 'work_order_dispatched', 'work_order_completed', 'ticket_status_updated'
  ]);
  assert.equal(completedActivity[2].from_status, 'Assigned');
  assert.equal(completedActivity[2].to_status, 'Fulfilled');
  assert.equal(completedActivity.at(-1).from_status, 'Converted to Work Order');
  assert.equal(completedActivity.at(-1).to_status, 'Resolved');

  const fiberTicketResponse = await api('/api/tickets', {
    method: 'POST',
    body: {
      customer_name: 'Fiber Report Customer',
      title: 'Core ring splice repair',
      category: 'Fiber Cut',
      date_received: '2026-11-13',
      location: 'Surulere, Lagos',
      description: 'Splicing team required'
    }
  });
  const fiberTicket = await fiberTicketResponse.json();
  const fiberWorkOrderResponse = await api(`/api/tickets/${fiberTicket.id}/convert-to-work-order`, {
    method: 'POST',
    body: { team_id: subTeam.id, objective: 'Repair core ring', location: 'Surulere, Lagos' }
  });
  assert.equal(fiberWorkOrderResponse.status, 201);
  const fiberWorkOrder = await fiberWorkOrderResponse.json();

  const fiberRequisitionResponse = await api('/api/inventory/requisitions', {
    method: 'POST',
    body: {
      type: 'Materials',
      purpose: 'Repair core ring splice',
      work_order_id: fiberWorkOrder.id,
      materials_list: [{ itemId: stock.id, itemName: 'Integration Drop Cable', qty: 1 }]
    }
  });
  assert.equal(fiberRequisitionResponse.status, 201);
  const fiberRequisition = await fiberRequisitionResponse.json();
  for (const [expected_stage, deskToken] of [['Pending Accounting', accountingToken], ['Pending HR', hrToken], ['Pending GM', gmToken]]) {
    const approval = await api(`/api/inventory/requisitions/${fiberRequisition.id}/approve`, {
      method: 'PATCH', authToken: deskToken, body: { expected_stage }
    });
    assert.equal(approval.status, 200);
  }
  const fiberIssueResponse = await api(`/api/inventory/requisitions/${fiberRequisition.id}/approve`, {
    method: 'PATCH', authToken: inventoryToken, body: { expected_stage: 'Pending Inventory' }
  });
  assert.equal(fiberIssueResponse.status, 200);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 3);

  const reportData = {
    work_order_id: fiberWorkOrder.id,
    report_date: '2026-11-12',
    vehicle_route: 'Route B',
    ticket_no: fiberTicket.id,
    time_arrived: '09:30 AM',
    splicer_name: 'Fiber Technician Two',
    closure_location_gps: '6.50, 3.35',
    failure_point_desc: 'Damaged core splice',
    manipulations_made: 'Re-spliced and tested the core',
    route_segment: 'Surulere trunk',
    otdr_distance_meters: 275,
    leftover_materials: [{ itemId: stock.id, itemName: 'Integration Drop Cable', qty: 1 }],
    return_to_inventory: true
  };
  for (const [field, value] of [
    ['vehicle_route', ' '], ['time_arrived', ''], ['ticket_no', ' '], ['route_segment', '']
  ]) {
    const incompleteReportResponse = await api('/api/teams/fiber-report', {
      method: 'POST',
      body: { ...reportData, [field]: value }
    });
    assert.equal(incompleteReportResponse.status, 400);
  }
  for (const leftover_materials of [
    [{ itemName: 'Uncoded leftover cable', qty: 1 }],
    [{ itemId: stock.id, itemName: 'Integration Drop Cable', qty: true }],
    [{ itemId: stock.id, itemName: 'Integration Drop Cable', qty: 1.5 }],
    'not-a-list'
  ]) {
    const invalidReportResponse = await api('/api/teams/fiber-report', {
      method: 'POST',
      body: { ...reportData, leftover_materials }
    });
    assert.equal(invalidReportResponse.status, 400);
  }
  assert.equal(db.prepare('SELECT count(*) AS count FROM fiber_splicing_reports WHERE work_order_id = ?').get(fiberWorkOrder.id).count, 0);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 3);

  for (const [field, badValue] of [['return_to_inventory', 'true'], ['return_to_inventory', {}]]) {
    const invalidFlagResponse = await api('/api/teams/fiber-report', {
      method: 'POST',
      body: { ...reportData, [field]: badValue }
    });
    assert.equal(invalidFlagResponse.status, 400);
  }
  const unissuedMaterialResponse = await api('/api/teams/fiber-report', {
    method: 'POST',
    body: {
      ...reportData,
      leftover_materials: [{ itemId: 'INV-NOT-ISSUED', qty: 0 }]
    }
  });
  assert.equal(unissuedMaterialResponse.status, 409);
  const excessiveFiberReturnResponse = await api('/api/teams/fiber-report', {
    method: 'POST',
    body: {
      ...reportData,
      leftover_materials: [{ itemId: stock.id, qty: 2 }]
    }
  });
  assert.equal(excessiveFiberReturnResponse.status, 409);
  assert.equal(db.prepare('SELECT count(*) AS count FROM fiber_splicing_reports WHERE work_order_id = ?').get(fiberWorkOrder.id).count, 0);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 3);

  const reportResponse = await api('/api/teams/fiber-report', {
    method: 'POST',
    // Submitted the way a field team types it; the API must normalise to metres.
    body: { ...reportData, otdr_distance_meters: '1.45km' }
  });
  assert.equal(reportResponse.status, 201);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 4);
  const report = await reportResponse.json();
  assert.equal(db.prepare('SELECT report_date FROM fiber_splicing_reports WHERE id = ?').get(report.id).report_date, '2026-11-12');
  assert.equal(db.prepare('SELECT otdr_distance_meters FROM fiber_splicing_reports WHERE id = ?').get(report.id).otdr_distance_meters, 1450);
  // Filing the report leaves a metadata-only audit trail for the ticket evidence.
  const reportAudit = db.prepare("SELECT action, entity_type, entity_id FROM audit_logs WHERE entity_type = 'fiber_report' AND entity_id = ?").all(report.id);
  assert.deepEqual(reportAudit.map((entry) => entry.action), ['fiber_report_filed']);
  assert.equal(db.prepare('SELECT status FROM work_orders WHERE id = ?').get(fiberWorkOrder.id).status, 'Fulfilled');
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(fiberTicket.id).status, 'Resolved');
  const fiberReportActivityResponse = await api(`/api/tickets/${fiberTicket.id}/activity`);
  assert.equal(fiberReportActivityResponse.status, 200);
  const fiberReportActivity = await fiberReportActivityResponse.json();
  assert.deepEqual(fiberReportActivity.map((entry) => entry.action), [
    'ticket_created', 'work_order_dispatched', 'work_order_completed', 'ticket_status_updated'
  ]);
  assert.equal(fiberReportActivity.at(-2).from_status, 'Assigned');
  assert.equal(fiberReportActivity.at(-2).to_status, 'Fulfilled');
  assert.equal(fiberReportActivity.at(-1).from_status, 'Converted to Work Order');
  assert.equal(fiberReportActivity.at(-1).to_status, 'Resolved');

  const reportRetry = await api('/api/teams/fiber-report', { method: 'POST', body: reportData });
  assert.equal(reportRetry.status, 200);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(stock.id).qty, 4);

  const closedFiberTicketResponse = await api('/api/tickets', {
    method: 'POST',
    body: { customer_name: 'Closed Fiber Ticket Customer', title: 'Closed fiber follow-up', category: 'Fiber Cut', date_received: '2026-11-13' }
  });
  assert.equal(closedFiberTicketResponse.status, 201);
  const closedFiberTicket = await closedFiberTicketResponse.json();
  const closedFiberWorkOrderResponse = await api(`/api/tickets/${closedFiberTicket.id}/convert-to-work-order`, {
    method: 'POST',
    body: { team_id: subTeam.id, objective: 'Closed ticket report follow-up' }
  });
  assert.equal(closedFiberWorkOrderResponse.status, 201);
  const closedFiberWorkOrder = await closedFiberWorkOrderResponse.json();
  db.prepare("UPDATE tickets SET status = 'Closed' WHERE id = ?").run(closedFiberTicket.id);
  const closedFiberReportResponse = await api('/api/teams/fiber-report', {
    method: 'POST',
    body: {
      ...reportData,
      work_order_id: closedFiberWorkOrder.id,
      ticket_no: closedFiberTicket.id,
      leftover_materials: [],
      return_to_inventory: false
    }
  });
  assert.equal(closedFiberReportResponse.status, 201);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(closedFiberTicket.id).status, 'Closed');
  const closedFiberActivityResponse = await api(`/api/tickets/${closedFiberTicket.id}/activity`);
  assert.equal(closedFiberActivityResponse.status, 200);
  assert.deepEqual((await closedFiberActivityResponse.json()).map((entry) => entry.action), [
    'ticket_created', 'work_order_dispatched', 'work_order_completed'
  ]);

  assert.equal((await api('/api/teams/fiber-reports')).status, 200);
  assert.equal(db.prepare('SELECT count(*) AS count FROM fiber_splicing_reports WHERE work_order_id = ?').get(fiberWorkOrder.id).count, 1);
});

test('requisition rejection applies once against the stage the reviewer saw', async () => {
  const creation = await api('/api/inventory/requisitions', {
    method: 'POST',
    body: { type: 'Cash', purpose: 'Synthetic rejection stage check', amount: '25.50' }
  });
  assert.equal(creation.status, 201);
  const { id } = await creation.json();
  assert.equal(db.prepare('SELECT amount FROM requisitions WHERE id = ?').get(id).amount, 25.5);

  const rejection = await api(`/api/inventory/requisitions/${id}/reject`, {
    method: 'PATCH', authToken: accountingToken, body: { expected_stage: 'Pending Accounting' }
  });
  assert.equal(rejection.status, 200);
  assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(id).approval_stage, 'Rejected');

  const duplicateRejection = await api(`/api/inventory/requisitions/${id}/reject`, {
    method: 'PATCH', authToken: accountingToken, body: { expected_stage: 'Pending Accounting' }
  });
  assert.equal(duplicateRejection.status, 409);
  assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(id).approval_stage, 'Rejected');
});

test('cash requisitions reject amounts that cannot be represented safely in kobo', async () => {
  const invalidAmounts = [true, 0, -1, '1.001', '1e3', '90071992547409.92', Number.MAX_SAFE_INTEGER];
  for (let index = 0; index < invalidAmounts.length; index += 1) {
    const response = await api('/api/inventory/requisitions', {
      method: 'POST',
      body: {
        type: 'Cash',
        purpose: `Unsafe Cash Amount ${index}`,
        amount: invalidAmounts[index]
      }
    });
    assert.equal(response.status, 400, `unsafe cash amount at index ${index} must be rejected`);
    assert.ok((await response.json()).message);
  }

  const malformedBody = await api('/api/inventory/requisitions', { method: 'POST', body: null });
  assert.equal(malformedBody.status, 400, 'non-object request bodies receive a validation response');
  assert.equal(db.prepare("SELECT count(*) AS count FROM requisitions WHERE purpose LIKE 'Unsafe Cash Amount %'").get().count, 0);
});

test('payment-due trigger applies the notice window without returning customer details', async () => {
  const originalReminderDays = process.env.PAYMENT_DUE_NOTICE_DAYS;
  process.env.PAYMENT_DUE_NOTICE_DAYS = '3';
  try {
    const dateAtOffset = (days) => {
      const date = new Date(`${getBusinessDateIso()}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().slice(0, 10);
    };
    const customers = [
      ['CUST-DUE-ACTIVE', 'Active Due Customer', dateAtOffset(3), 'Active'],
      ['CUST-DUE-OVERDUE', 'Active Overdue Customer', dateAtOffset(-1), 'Active'],
      ['CUST-DUE-INACTIVE', 'Inactive Customer', dateAtOffset(1), 'Inactive'],
      ['CUST-DUE-SUSPENDED', 'Suspended Customer', dateAtOffset(1), 'Suspended'],
      ['CUST-DUE-EXPIRED', 'Expired Customer', dateAtOffset(1), 'Expired'],
      ['CUST-DUE-OUTSIDE', 'Outside Window Customer', dateAtOffset(4), 'Active']
    ];
    const insertCustomer = db.prepare(`
      INSERT INTO customers (id, voix_no, name, next_due_date, status)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const [id, name, dueDate, status] of customers) {
      insertCustomer.run(id, `VN-${id}`, name, dueDate, status);
    }

    const response = await api('/api/crm/customers/payment-due');
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.notice_days, 3);
    assert.deepEqual(Object.keys(result), ['notice_days']);
    const dueNotifications = db.prepare(`
      SELECT DISTINCT reference_id FROM notifications
      WHERE type = 'Payment Due' AND reference_id IN (?, ?, ?, ?, ?, ?)
    `).all(...customers.map(([id]) => id)).map(({ reference_id }) => reference_id).sort();
    assert.deepEqual(dueNotifications, ['CUST-DUE-ACTIVE', 'CUST-DUE-OVERDUE']);
    assert.equal(db.prepare(`
      SELECT count(*) AS count FROM notifications
      WHERE type = 'Payment Due' AND reference_id IN (?, ?)
    `).get('CUST-DUE-ACTIVE', 'CUST-DUE-OVERDUE').count, 2);
    assert.equal(db.prepare(`
      SELECT count(*) AS count FROM notifications
      WHERE type = 'Payment Due' AND reference_id IN (?, ?, ?)
    `).get('CUST-DUE-INACTIVE', 'CUST-DUE-SUSPENDED', 'CUST-DUE-EXPIRED').count, 0);

    const feedResponse = await api('/api/auth/notifications');
    assert.equal(feedResponse.status, 200);
    // Other workflow alerts may already be present in this shared feed.
    const feed = (await feedResponse.json()).filter((notification) => notification.type === 'Payment Due');
    assert.equal(feed.length, 2);

    const markReadResponse = await api(`/api/auth/notifications/${feed[0].id}/read`, { method: 'PATCH' });
    assert.equal(markReadResponse.status, 200);
    const refreshedFeed = await api('/api/auth/notifications');
    assert.equal((await refreshedFeed.json()).filter((notification) => notification.type === 'Payment Due').length, 1);
  } finally {
    if (originalReminderDays === undefined) delete process.env.PAYMENT_DUE_NOTICE_DAYS;
    else process.env.PAYMENT_DUE_NOTICE_DAYS = originalReminderDays;
  }
});

test('inventory stock creation rejects unsafe quantities and alert thresholds', async () => {
  const invalidStock = [
    { qty: true },
    { qty: Number.MAX_SAFE_INTEGER + 1 },
    { qty: 1, min_alert_qty: Number.MAX_SAFE_INTEGER + 1 },
    { unit_cost: 0 },
    { unit_cost: '1.999' },
    { unit_cost: '1e308' },
    { qty: Number.MAX_SAFE_INTEGER, unit_cost: '2.00' }
  ];
  for (let index = 0; index < invalidStock.length; index += 1) {
    const response = await api('/api/inventory', {
      method: 'POST',
      body: {
        item_name: `Unsafe Stock Quantity ${index}`,
        category: 'Cable',
        unit_cost: 80,
        ...invalidStock[index]
      }
    });
    assert.equal(response.status, 400);
    assert.ok((await response.json()).message);
  }
  assert.equal(db.prepare("SELECT count(*) AS count FROM inventory WHERE item_name LIKE 'Unsafe Stock Quantity %'").get().count, 0);
});

test('inventory procurement records an exact kobo-based total in the expense ledger', async () => {
  const response = await api('/api/inventory', {
    method: 'POST',
    body: { item_name: 'Synthetic Decimal Procurement', category: 'Cable', qty: 3, unit_cost: '12.34' }
  });
  assert.equal(response.status, 201);
  const { id } = await response.json();
  const stock = db.prepare('SELECT qty, unit_cost FROM inventory WHERE id = ?').get(id);
  const expense = db.prepare(`
    SELECT entry_date, gross_amount, net_amount, category
    FROM accounting_ledger WHERE reference_id = ?
  `).get(id);
  assert.equal(stock.qty, 3);
  assert.equal(stock.unit_cost, 12.34);
  assert.equal(expense.entry_date, getBusinessDateIso());
  assert.equal(expense.gross_amount, 37.02);
  assert.equal(expense.net_amount, 37.02);
  assert.equal(expense.category, 'Inventory Stock Procurement');
});

test('materials requisitions reject unsafe and malformed quantities before saving', async () => {
  const inventoryId = 'INV-REQUISITION-VALIDATION-001';
  db.prepare(`
    INSERT INTO inventory (id, item_name, category, qty, unit_cost)
    VALUES (?, ?, ?, ?, ?)
  `).run(inventoryId, 'Synthetic Requisition Cable', 'Cable', 5, 80);

  const invalidMaterials = [
    [{ itemId: inventoryId, qty: true }],
    [{ itemId: inventoryId, qty: '' }],
    [{ itemId: inventoryId, qty: 1.5 }],
    [{ itemId: inventoryId, qty: Number.MAX_SAFE_INTEGER + 1 }],
    [
      { itemId: inventoryId, qty: Number.MAX_SAFE_INTEGER },
      { itemId: inventoryId, qty: 1 }
    ]
  ];
  for (const materials_list of invalidMaterials) {
    const response = await api('/api/inventory/requisitions', {
      method: 'POST',
      body: { type: 'Materials', purpose: 'Unsafe quantity validation', materials_list }
    });
    assert.equal(response.status, 400);
    assert.ok((await response.json()).message);
  }
  assert.equal(db.prepare("SELECT count(*) AS count FROM requisitions WHERE purpose = 'Unsafe quantity validation'").get().count, 0);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(inventoryId).qty, 5);
});

test('inventory issuance refuses to overflow a linked work-order allocation', async () => {
  const workOrderId = 'WO-ALLOCATION-OVERFLOW-001';
  const inventoryId = 'INV-ALLOCATION-OVERFLOW-001';
  const issuedMaterials = JSON.stringify([
    { itemId: inventoryId, itemName: 'Synthetic Drop Cable', qty: Number.MAX_SAFE_INTEGER }
  ]);
  db.prepare(`
    INSERT INTO inventory (id, item_name, category, qty, unit_cost)
    VALUES (?, ?, ?, ?, ?)
  `).run(inventoryId, 'Synthetic Drop Cable', 'Cable', 5, 125);
  db.prepare(`
    INSERT INTO work_orders (id, objective, location, assigned_materials, status)
    VALUES (?, ?, ?, ?, 'Assigned')
  `).run(workOrderId, 'Synthetic allocation overflow', 'Ikeja, Lagos', issuedMaterials);

  const requisitionResponse = await api('/api/inventory/requisitions', {
    method: 'POST',
    body: {
      type: 'Materials',
      purpose: 'Prevent overflowing issued allocation',
      work_order_id: workOrderId,
      materials_list: [{ itemId: inventoryId, itemName: 'Synthetic Drop Cable', qty: 1 }]
    }
  });
  assert.equal(requisitionResponse.status, 201);
  const requisition = await requisitionResponse.json();
  for (const [expected_stage, deskToken] of [['Pending Accounting', accountingToken], ['Pending HR', hrToken], ['Pending GM', gmToken]]) {
    const approval = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
      method: 'PATCH', authToken: deskToken, body: { expected_stage }
    });
    assert.equal(approval.status, 200);
  }

  const issueResponse = await api(`/api/inventory/requisitions/${requisition.id}/approve`, {
    method: 'PATCH', authToken: inventoryToken, body: { expected_stage: 'Pending Inventory' }
  });
  assert.equal(issueResponse.status, 409);
  assert.match((await issueResponse.json()).message, /combined issued-material quantity/i);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(inventoryId).qty, 5);
  assert.equal(db.prepare('SELECT assigned_materials FROM work_orders WHERE id = ?').get(workOrderId).assigned_materials, issuedMaterials);
  assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(requisition.id).approval_stage, 'Pending Inventory');
});

test('work-order completion validates every leftover and records canonical inventory labels', async () => {
  const workOrderId = 'WO-LEFTOVER-VALIDATION-001';
  const inventoryId = 'INV-LEFTOVER-VALIDATION-001';
  db.prepare(`
    INSERT INTO inventory (id, item_name, category, qty, unit_cost)
    VALUES (?, ?, ?, ?, ?)
  `).run(inventoryId, 'Synthetic Fiber Drop Cable', 'Cable', 4, 125);
  db.prepare(`
    INSERT INTO work_orders (id, objective, location, assigned_materials, status)
    VALUES (?, ?, ?, ?, 'Assigned')
  `).run(
    workOrderId,
    'Synthetic cable repair',
    'Ikeja, Lagos',
    JSON.stringify([{ itemId: inventoryId, itemName: 'Synthetic Fiber Drop Cable', qty: 3 }])
  );

  const invalidSubmissions = [
    { payload: { leftover_materials: 'not-a-list', return_to_inventory: true }, status: 400 },
    { payload: { leftover_materials: [null], return_to_inventory: true }, status: 400 },
    { payload: { leftover_materials: [{ itemId: inventoryId, qty: true }], return_to_inventory: true }, status: 400 },
    { payload: { leftover_materials: [{ itemId: inventoryId, qty: 1.5 }], return_to_inventory: true }, status: 400 },
    { payload: { leftover_materials: [{ itemId: inventoryId, qty: Number.MAX_SAFE_INTEGER + 1 }], return_to_inventory: true }, status: 400 },
    { payload: { leftover_materials: [{ itemId: inventoryId, qty: Number.MAX_SAFE_INTEGER }, { itemId: inventoryId, qty: 1 }], return_to_inventory: true }, status: 400 },
    { payload: { leftover_materials: [{ itemId: inventoryId, qty: 2 }, { itemId: inventoryId, qty: 2 }], return_to_inventory: true }, status: 409 },
    { payload: { leftover_materials: [{ itemId: 'INV-NOT-ISSUED', qty: 0 }], return_to_inventory: true }, status: 409 },
    { payload: { leftover_materials: [], return_to_inventory: 'true' }, status: 400 }
  ];
  for (const { payload, status } of invalidSubmissions) {
    const response = await api(`/api/tickets/work-orders/${workOrderId}/complete`, {
      method: 'PATCH', body: payload
    });
    assert.equal(response.status, status);
    assert.ok((await response.json()).message);
  }
  assert.equal(db.prepare('SELECT status FROM work_orders WHERE id = ?').get(workOrderId).status, 'Assigned');
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(inventoryId).qty, 4);

  const validPayload = {
    leftover_materials: [{ itemId: inventoryId, itemName: 'Untrusted Client Label', qty: 2 }],
    return_to_inventory: true
  };
  const completed = await api(`/api/tickets/work-orders/${workOrderId}/complete`, {
    method: 'PATCH', body: validPayload
  });
  assert.equal(completed.status, 200);
  assert.equal(db.prepare('SELECT status FROM work_orders WHERE id = ?').get(workOrderId).status, 'Fulfilled');
  assert.deepEqual(JSON.parse(db.prepare('SELECT leftover_materials FROM work_orders WHERE id = ?').get(workOrderId).leftover_materials), [
    { itemId: inventoryId, itemName: 'Synthetic Fiber Drop Cable', qty: 2 }
  ]);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(inventoryId).qty, 6);

  const retry = await api(`/api/tickets/work-orders/${workOrderId}/complete`, {
    method: 'PATCH', body: validPayload
  });
  assert.equal(retry.status, 200);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(inventoryId).qty, 6);
});

test('work-order completion prevents returned stock from overflowing the safe quantity limit', async () => {
  const workOrderId = 'WO-STOCK-OVERFLOW-001';
  const inventoryId = 'INV-STOCK-OVERFLOW-001';
  const issuedMaterials = JSON.stringify([
    { itemId: inventoryId, itemName: 'Synthetic Fiber Cable', qty: 1 }
  ]);
  db.prepare(`
    INSERT INTO inventory (id, item_name, category, qty, unit_cost)
    VALUES (?, ?, ?, ?, ?)
  `).run(inventoryId, 'Synthetic Fiber Cable', 'Cable', Number.MAX_SAFE_INTEGER, 125);
  db.prepare(`
    INSERT INTO work_orders (id, objective, location, assigned_materials, status)
    VALUES (?, ?, ?, ?, 'Assigned')
  `).run(workOrderId, 'Stock overflow guard', 'Ikeja, Lagos', issuedMaterials);

  const response = await api(`/api/tickets/work-orders/${workOrderId}/complete`, {
    method: 'PATCH',
    body: {
      leftover_materials: [{ itemId: inventoryId, qty: 1 }],
      return_to_inventory: true
    }
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /exceed the supported stock quantity/i);
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(inventoryId).qty, Number.MAX_SAFE_INTEGER);
  assert.equal(db.prepare('SELECT status FROM work_orders WHERE id = ?').get(workOrderId).status, 'Assigned');
});

test('deployment summary returns safe JSON when its database query fails', async () => {
  db.exec('ALTER TABLE deployments RENAME TO deployments_unavailable_for_test');
  const previousConsoleError = console.error;
  const logMessages = [];
  console.error = (message) => logMessages.push(message);

  try {
    const response = await api('/api/deployments/summary');
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('content-type')?.includes('application/json'), true);
    assert.deepEqual(await response.json(), { message: 'Deployment summary could not be loaded.' });
    assert.equal(logMessages.length, 1);
    assert.equal(JSON.parse(logMessages[0]).event, 'deployment_summary_could_not_be_loaded');
  } finally {
    console.error = previousConsoleError;
    db.exec('ALTER TABLE deployments_unavailable_for_test RENAME TO deployments');
  }
});

test('sales summary returns safe JSON when its database query fails', async () => {
  db.exec('ALTER TABLE sales_pipeline RENAME TO sales_pipeline_unavailable_for_test');
  const previousConsoleError = console.error;
  const logMessages = [];
  console.error = (message) => logMessages.push(message);

  try {
    const response = await api('/api/sales/summary');
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('content-type')?.includes('application/json'), true);
    assert.deepEqual(await response.json(), { message: 'Sales pipeline summary could not be loaded.' });
    assert.equal(logMessages.length, 1);
    assert.equal(JSON.parse(logMessages[0]).event, 'sales_pipeline_summary_could_not_be_loaded');
  } finally {
    console.error = previousConsoleError;
    db.exec('ALTER TABLE sales_pipeline_unavailable_for_test RENAME TO sales_pipeline');
  }
});

test('HR and Dev can reset non-privileged staff passwords; privileged targets stay management-only', async () => {
  const fiberId = 'EMP-RESET-FIBER-001';
  const devId = 'EMP-RESET-DEV-001';
  const oldFiberHash = await bcrypt.hash('Old.password-123', 10);
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, department, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(fiberId, 'reset-fiber-fixture', oldFiberHash, 'Synthetic Fiber Target', JSON.stringify(['Fiber']), 'Field Operations');
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, department, is_active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(devId, 'reset-dev-fixture', oldFiberHash, 'Synthetic Dev Target', JSON.stringify(['Dev']), 'Information Technology');

  const hrToken = createTestToken({ id: 'EMP-000', username: 'hr.reset-desk', roles: ['HR'], fullname: 'HR Reset Desk' });
  const devToken = createTestToken({ id: 'EMP-000', username: 'dev.reset-desk', roles: ['Dev'], fullname: 'Dev Reset Desk' });
  const targetSessionId = createTestToken({ id: fiberId, username: 'reset-fiber-fixture', roles: ['Fiber'], fullname: 'Synthetic Fiber Target' });
  const targetSession = jwt.verify(targetSessionId, process.env.JWT_SECRET).sid;

  // NOC is not an allowed role for a password reset.
  assert.equal((await api(`/api/auth/staff/${fiberId}/password`, {
    method: 'POST', authToken: nocToken, body: { newPassword: 'Reset.password-456' }
  })).status, 403);

  // Unknown target 404s.
  assert.equal((await api('/api/auth/staff/EMP-NO-SUCH/password', {
    method: 'POST', authToken: hrToken, body: { newPassword: 'Reset.password-456' }
  })).status, 404);

  // Short passwords and re-using the old password are refused.
  assert.equal((await api(`/api/auth/staff/${fiberId}/password`, {
    method: 'POST', authToken: hrToken, body: { newPassword: 'short' }
  })).status, 400);
  assert.equal((await api(`/api/auth/staff/${fiberId}/password`, {
    method: 'POST', authToken: hrToken, body: { newPassword: 'Old.password-123' }
  })).status, 400);

  // HR cannot reset a privileged (Dev) target; Dev can.
  assert.equal((await api(`/api/auth/staff/${devId}/password`, {
    method: 'POST', authToken: hrToken, body: { newPassword: 'Reset.password-456' }
  })).status, 403);
  const devReset = await api(`/api/auth/staff/${devId}/password`, {
    method: 'POST', authToken: devToken, body: { newPassword: 'Reset.password-456' }
  });
  assert.equal(devReset.status, 200);
  assert.equal((await devReset.json()).target.fullname, 'Synthetic Dev Target');

  // HR resets the non-privileged target: the password changes, sessions die,
  // and an audit event is written. HR may not read the new password.
  const hrReset = await api(`/api/auth/staff/${fiberId}/password`, {
    method: 'POST', authToken: hrToken, body: { newPassword: 'Reset.password-456' }
  });
  assert.equal(hrReset.status, 200);
  assert.equal((await hrReset.json()).otherSessionsRevoked, 1);
  const changedHash = db.prepare('SELECT password FROM users WHERE id = ?').get(fiberId).password;
  assert.notEqual(changedHash, oldFiberHash);
  assert.equal(await bcrypt.compare('Reset.password-456', changedHash), true);
  assert.ok(db.prepare('SELECT revoked_at FROM user_sessions WHERE id = ?').get(targetSession).revoked_at);
  const audit = db.prepare("SELECT action, actor_label, new_value_json FROM audit_logs WHERE entity_type = 'user_security' AND entity_id = ? AND action = 'password_reset_by_admin'").get(fiberId);
  assert.ok(audit, 'expected audit row');
  assert.equal(audit.actor_label, 'HR Reset Desk');
  assert.deepEqual(JSON.parse(audit.new_value_json), { otherSessionsRevoked: 1 });
  assert.doesNotMatch(JSON.stringify(audit), /Reset\\.password-456/);
  assert.equal((await api('/api/auth/login', {
    method: 'POST', authToken: '', body: { username: 'reset-fiber-fixture', password: 'Old.password-123' }
  })).status, 401);
  assert.equal((await api('/api/auth/login', {
    method: 'POST', authToken: '', body: { username: 'reset-fiber-fixture', password: 'Reset.password-456' }
  })).status, 200);
});
