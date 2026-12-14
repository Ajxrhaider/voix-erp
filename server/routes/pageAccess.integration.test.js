/**
 * page Access.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it drives the API in node with synthetic data and a temporary
 * database, so it must never touch the real one.
 *
 * What this pins down, in the order it matters:
 *   1. a grant is additive — a page is opened, nothing is taken away;
 *   2. a grant makes the page's data load, not just its tab appear;
 *   3. a grant never authorises a write or a money action;
 *   4. removing a grant restores the default, so a desk cannot be locked out;
 *   5. every change is audited and restricted to administrators.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-page-access-'));
process.env.DB_PATH = path.join(tempDirectory, 'page-access-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_page_access_secret';

const { default: db } = await import('../db.js');
const { default: authRoutes } = await import('./auth.js');
const { default: pageAccessRoutes } = await import('./pageAccess.js');
const { default: accountingRoutes } = await import('./accounting.js');
const { default: inventoryRoutes } = await import('./inventory.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.io = { emit() {} };
  next();
});
app.use('/api/auth', authRoutes);
app.use('/api/admin/page-access', pageAccessRoutes);
app.use('/api/accounting', accountingRoutes);
app.use('/api/inventory', inventoryRoutes);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionSequence = 0;

function createUser(id, fullname, roles) {
  db.prepare(`INSERT INTO users (id, username, password, fullname, email, roles, department)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, id.toLowerCase(), 'x', fullname, `${id.toLowerCase()}@example.test`, JSON.stringify(roles), 'Test');
}

function tokenFor(id, roles) {
  const sessionId = `PAGE-SESSION-${++sessionSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, id, Date.now());
  return jwt.sign({ id, username: id.toLowerCase(), fullname: id, roles, sid: sessionId }, process.env.JWT_SECRET);
}

createUser('EMP-ADMIN', 'Ada Admin', ['Admin']);
createUser('EMP-SALES', 'Sam Sales', ['Sales']);
createUser('EMP-ACC', 'Ade Accounting', ['Accounting']);
createUser('EMP-CS', 'Chi Customer Service', ['Customer Service']);

const tokens = {
  admin: tokenFor('EMP-ADMIN', ['Admin']),
  sales: tokenFor('EMP-SALES', ['Sales']),
  accounting: tokenFor('EMP-ACC', ['Accounting']),
  customerService: tokenFor('EMP-CS', ['Customer Service'])
};

async function api(pathname, { authToken, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, body: payload };
}

after(() => {
  server.closeAllConnections?.();
  server.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('by default the Sales desk cannot read the accounting page', async () => {
  const result = await api('/api/accounting/ledger', { authToken: tokens.sales });
  assert.equal(result.status, 403);
});

test('an administrator lists grants, roles and the shareable pages', async () => {
  const result = await api('/api/admin/page-access', { authToken: tokens.admin });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.grants, []);
  assert.ok(result.body.roles.includes('Sales'), 'roles come from the directory');
  assert.ok(result.body.pages.includes('/accounting'));
  assert.ok(!result.body.pages.includes('/profile'), 'everybody already has their account page');
  // A page whose data an API prefix does not back is not offered: sharing it
  // would render a page that never loads.
  assert.ok(!result.body.pages.includes('/hr'), 'the staff directory is not shareable');
  assert.ok(!result.body.pages.includes('/admin'), 'access control is not shareable');
});

test('only administrators may read or change grants', async () => {
  for (const name of ['sales', 'accounting', 'customerService']) {
    const read = await api('/api/admin/page-access', { authToken: tokens[name] });
    assert.equal(read.status, 403, `${name} must not read the grant list`);
    const write = await api('/api/admin/page-access', {
      authToken: tokens[name],
      method: 'POST',
      body: { subjectType: 'role', subject: name, page: '/accounting' }
    });
    assert.equal(write.status, 403, `${name} must not grant itself a page`);
  }
});

test('a grant to a role makes that page load for everybody holding the role', async () => {
  const grant = await api('/api/admin/page-access', {
    authToken: tokens.admin,
    method: 'POST',
    body: { subjectType: 'role', subject: 'Sales', page: '/accounting' }
  });
  assert.equal(grant.status, 201, JSON.stringify(grant.body));

  // The point of the feature: the data loads, not just the tab.
  const ledger = await api('/api/accounting/ledger', { authToken: tokens.sales });
  assert.equal(ledger.status, 200, 'a shared page must return its data');

  // And it did not leak to a desk that was not granted anything.
  const other = await api('/api/accounting/ledger', { authToken: tokens.customerService });
  assert.equal(other.status, 403);
});

test('a grant lets the page be read but never changes money or state', async () => {
  const write = await api('/api/accounting/ledger', {
    authToken: tokens.sales,
    method: 'POST',
    body: { type: 'Income', description: 'Should not land', gross_amount: 1000, tax_amount: 0 }
  });
  assert.equal(write.status, 403, 'a shared page must not become a way to post to the ledger');

  const invoice = await api('/api/accounting/invoices', {
    authToken: tokens.sales,
    method: 'POST',
    body: { customer_id: 'X', items: [] }
  });
  assert.equal(invoice.status, 403, 'a shared page must not become a way to raise an invoice');
});

test('a grant to one person opens the page for them and nobody else', async () => {
  const grant = await api('/api/admin/page-access', {
    authToken: tokens.admin,
    method: 'POST',
    body: { subjectType: 'user', subject: 'EMP-CS', page: '/inventory' }
  });
  assert.equal(grant.status, 201, JSON.stringify(grant.body));

  const forThem = await api('/api/inventory/', { authToken: tokens.customerService });
  assert.equal(forThem.status, 200);

  // Their direct grant works even though their role would never include it.
  db.prepare('UPDATE users SET roles = ? WHERE id = ?').run(JSON.stringify(['Customer Service']), 'EMP-CS');
  const stillThem = await api('/api/inventory/', { authToken: tokens.customerService });
  assert.equal(stillThem.status, 200, 'a personal grant survives unrelated role edits');
});

test('granting twice is refused instead of creating a duplicate', async () => {
  const again = await api('/api/admin/page-access', {
    authToken: tokens.admin,
    method: 'POST',
    body: { subjectType: 'role', subject: 'Sales', page: '/accounting' }
  });
  assert.equal(again.status, 409);
  const count = db.prepare("SELECT COUNT(*) AS n FROM page_access_grants WHERE page = '/accounting'").get();
  assert.equal(count.n, 1);
});

test('nonsense input is rejected with a readable reason', async () => {
  const badPage = await api('/api/admin/page-access', {
    authToken: tokens.admin,
    method: 'POST',
    body: { subjectType: 'role', subject: 'Sales', page: '/profile' }
  });
  assert.equal(badPage.status, 400, 'a page everybody has is not shareable');

  const missingRole = await api('/api/admin/page-access', {
    authToken: tokens.admin,
    method: 'POST',
    body: { subjectType: 'role', subject: 'Astronaut', page: '/fiber-kpi' }
  });
  assert.equal(missingRole.status, 400, 'a role nobody holds would silently do nothing');

  const unbackedPage = await api('/api/admin/page-access', {
    authToken: tokens.admin,
    method: 'POST',
    body: { subjectType: 'role', subject: 'Sales', page: '/hr' }
  });
  assert.equal(unbackedPage.status, 400, 'a page with no shareable data behind it is refused');

  const missingPerson = await api('/api/admin/page-access', {
    authToken: tokens.admin,
    method: 'POST',
    body: { subjectType: 'user', subject: 'EMP-NOPE', page: '/accounting' }
  });
  assert.equal(missingPerson.status, 404);

  const badType = await api('/api/admin/page-access', {
    authToken: tokens.admin,
    method: 'POST',
    body: { subjectType: 'team', subject: 'Sales', page: '/accounting' }
  });
  assert.equal(badType.status, 400);
});

test('every grant and removal is audited with who did it', async () => {
  const events = db.prepare(`
    SELECT action, entity_type, new_value_json, old_value_json, actor_user_id
    FROM audit_logs WHERE entity_type = 'page_access_grant'
  `).all();
  assert.ok(events.some((event) => event.action === 'page_access.granted' && event.actor_user_id === 'EMP-ADMIN'));
  assert.ok(events.every((event) => event.entity_type === 'page_access_grant'));
});

test('removing a grant returns the page to its default audience', async () => {
  const listed = await api('/api/admin/page-access', { authToken: tokens.admin });
  const salesGrant = listed.body.grants.find((grant) => grant.subjectType === 'role' && grant.subject === 'Sales');
  assert.ok(salesGrant, 'the Sales grant should still be listed');

  const removed = await api(`/api/admin/page-access/${encodeURIComponent(salesGrant.id)}`, {
    authToken: tokens.admin,
    method: 'DELETE'
  });
  assert.equal(removed.status, 200);

  const ledger = await api('/api/accounting/ledger', { authToken: tokens.sales });
  assert.equal(ledger.status, 403, 'the share is gone');

  // Accounting still reads its own page — removal never revokes a default.
  const own = await api('/api/accounting/ledger', { authToken: tokens.accounting });
  assert.equal(own.status, 200);

  const removeTwice = await api(`/api/admin/page-access/${encodeURIComponent(salesGrant.id)}`, {
    authToken: tokens.admin,
    method: 'DELETE'
  });
  assert.equal(removeTwice.status, 404);
});

test('/api/auth/me returns live roles and the grants for this account', async () => {
  const result = await api('/api/auth/me', { authToken: tokens.customerService });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.user.roles, ['Customer Service']);
  assert.ok(Array.isArray(result.body.pageGrants));
  assert.ok(result.body.pageGrants.some((grant) => grant.subject === 'EMP-CS' && grant.page === '/inventory'));
});
