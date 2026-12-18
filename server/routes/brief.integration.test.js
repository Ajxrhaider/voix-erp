/**
 * brief.integration (test)
 *
 * HTTP-level tests for the executive operating brief PDF. Renders the route in an
 * Express app against a synthetic temp database, so the PDF is verified over real
 * HTTP — role gating, the PDF content-type, and that the file is not available to
 * roles that should not print it.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-brief-'));
process.env.DB_PATH = path.join(tempDirectory, 'brief-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_brief_secret';

const { default: db } = await import('../db.js');
const { default: briefRoutes } = await import('./brief.js');

const app = express();
app.use(express.json());
app.use('/api/dashboard', briefRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;

let sessionNumber = 0;
function createToken(roles) {
  const sessionId = `BRIEF-SESSION-${++sessionNumber}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, 'EMP-000', Date.now());
  return jwt.sign({ id: 'EMP-000', username: 'brief-reader', fullname: 'Brief Reader', roles, sid: sessionId }, process.env.JWT_SECRET);
}

const executiveToken = createToken(['GM']);
const subscriberRoleToken = createToken(['Subscriber']);

// Seed a small workspace so the brief has real rows to report on.
db.prepare(`
  INSERT INTO customers (id, name, email, phone, status)
  VALUES (?, ?, 'brief@example.com', '+2348000000000', 'Active')
`).run('CUS-BRIEF-1', 'Brief Customer');
db.prepare(`
  INSERT INTO tickets (id, customer_id, customer_name, title, description, category, status, priority, date_received)
  VALUES (?, ?, ?, ?, ?, 'Other', 'Open', 'High', '2026-12-01')
`).run('TKT-BRIEF-1', 'CUS-BRIEF-1', 'Brief Customer', 'Brief ticket', 'Brief description');
db.prepare(`
  INSERT INTO work_orders (id, objective, location, status, created_at)
  VALUES (?, ?, ?, 'Assigned', '2026-12-01 09:00:00')
`).run('WO-BRIEF-1', 'Brief work order', 'Brief location');
db.prepare(`
  INSERT INTO accounting_ledger (entry_date, type, category, description, gross_amount, net_amount)
  VALUES (?, 'Income', 'Subscription', 'Brief income', ?, ?)
`).run('2026-12-05', 12345.5, 12345.5);
db.prepare(`
  INSERT INTO sales_pipeline (id, customer_name, location, proposed_plan, stage, amount, created_at)
  VALUES (?, ?, 'Brief location', 'Brief plan', 'Lead', ?, '2026-12-05')
`).run('SAL-BRIEF-1', 'Brief Customer', 98765.5);

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('the operating brief is role-gated and returns a real PDF', async () => {
  const denied = await fetch(`${baseUrl}/api/dashboard/brief.pdf`, { headers: { Authorization: `Bearer ${subscriberRoleToken}` } });
  assert.equal(denied.status, 403);

  const response = await fetch(`${baseUrl}/api/dashboard/brief.pdf`, { headers: { Authorization: `Bearer ${executiveToken}` } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(response.headers.get('content-disposition') || '', /^attachment; filename="operating-brief-\d{4}-\d{2}-\d{2}\.pdf"$/);

  const buffer = Buffer.from(await response.arrayBuffer());
  assert.ok(buffer.length > 1000, `expected a substantive PDF, got ${buffer.length} bytes`);
  assert.equal(buffer.subarray(0, 5).toString('utf8'), '%PDF-');
});
