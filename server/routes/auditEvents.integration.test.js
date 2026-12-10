/**
 * audit Events.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-audit-events-'));
process.env.DB_PATH = path.join(tempDirectory, 'audit-events-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_audit_events_secret';

const { default: db } = await import('../db.js');
const { default: accountingRoutes } = await import('./accounting.js');
const app = express();
app.use(express.json());
app.use('/api/accounting', accountingRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionNumber = 0;

function createToken(roles) {
  const sessionId = `AUDIT-SESSION-${++sessionNumber}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, 'EMP-000', Date.now());
  return jwt.sign({ id: 'EMP-000', username: 'audit-reader', fullname: 'Audit Reader', roles, sid: sessionId }, process.env.JWT_SECRET);
}

const financeToken = createToken(['Accounting']);
const salesToken = createToken(['Sales']);

async function api(pathname, authToken = financeToken) {
  return fetch(`${baseUrl}${pathname}`, { headers: { Authorization: `Bearer ${authToken}` } });
}

const insertAuditEvent = db.prepare(`
  INSERT INTO audit_logs (actor_label, entity_type, entity_id, action, old_value_json, new_value_json, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const auditIds = [
  insertAuditEvent.run('Audit Explorer Actor', 'customer_financials', 'CUS-AUDIT-001', 'BALANCE_UPDATED', '{"email":"PRIVATE-AUDIT-EMAIL"}', '{"balance":150}', '2026-05-01 09:00:00').lastInsertRowid,
  insertAuditEvent.run('Audit Explorer Actor', 'invoice', 'INV-AUDIT-002', 'INVOICE_VOIDED', '{"secret":"PRIVATE-AUDIT-SECRET"}', '{"reason":"duplicate"}', '2026-05-02 09:00:00').lastInsertRowid,
  insertAuditEvent.run('Audit Explorer Actor', 'ticket', 'TKT-AUDIT-003', 'TICKET_RESOLVED', '{"description":"PRIVATE-AUDIT-DESCRIPTION"}', null, '2026-05-03 09:00:00').lastInsertRowid
];

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('audit event pages are role-gated, date-filtered, cursor-stable, and metadata-only', async () => {
  const denied = await api('/api/accounting/audit-events', salesToken);
  assert.equal(denied.status, 403);

  const firstResponse = await api('/api/accounting/audit-events?q=Audit%20Explorer&from=2026-05-01&to=2026-05-03&limit=2');
  const firstPage = await firstResponse.json();
  assert.equal(firstResponse.status, 200);
  assert.equal(firstResponse.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(firstPage.entries.map((entry) => entry.id), auditIds.slice(1).reverse());
  assert.equal(firstPage.has_more, true);
  assert.equal(firstPage.next_cursor, auditIds[1]);
  assert.deepEqual(Object.keys(firstPage.entries[0]).sort(), ['action', 'actor_label', 'created_at', 'entity_id', 'entity_type', 'id']);
  assert.doesNotMatch(JSON.stringify(firstPage), /PRIVATE-AUDIT-(?:EMAIL|SECRET|DESCRIPTION)/);

  const lastResponse = await api(`/api/accounting/audit-events?q=Audit%20Explorer&from=2026-05-01&to=2026-05-03&limit=2&cursor=${firstPage.next_cursor}`);
  const lastPage = await lastResponse.json();
  assert.deepEqual(lastPage.entries.map((entry) => entry.id), [auditIds[0]]);
  assert.equal(lastPage.has_more, false);
  assert.equal(lastPage.next_cursor, null);
});

test('audit event filters reject malformed search, dates, limits, and cursors', async () => {
  assert.equal((await api(`/api/accounting/audit-events?q=${'x'.repeat(121)}`)).status, 400);
  assert.equal((await api('/api/accounting/audit-events?from=2026-02-30')).status, 400);
  assert.equal((await api('/api/accounting/audit-events?from=2026-05-03&to=2026-05-01')).status, 400);
  assert.equal((await api('/api/accounting/audit-events?limit=101')).status, 400);
  assert.equal((await api('/api/accounting/audit-events?cursor=not-a-number')).status, 400);
});
