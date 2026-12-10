/**
 * finance Trends.integration (test)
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

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-finance-trends-'));
process.env.DB_PATH = path.join(tempDirectory, 'finance-trends-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_finance_trends_secret';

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

let sessionSequence = 0;
function createTestToken(roles, userId = 'EMP-FIN-000') {
  const sessionId = `FIN-SESSION-${++sessionSequence}`;
  // Sessions reference a real user row, so seed one per test user first.
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, email, roles)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(userId, `fin-user-${sessionSequence}`, 'not-used-in-this-test', 'Finance Trend Test User', `fin-${sessionSequence}@example.test`, JSON.stringify(roles));
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, userId, Date.now());
  return jwt.sign({
    id: userId,
    username: `fin-${sessionSequence}`,
    fullname: 'Finance Trend Test User',
    roles,
    sid: sessionId
  }, process.env.JWT_SECRET);
}

const tokens = {
  accounting: createTestToken(['Accounting'], 'EMP-FIN-ACCT'),
  management: createTestToken(['Management'], 'EMP-FIN-MGMT'),
  hr: createTestToken(['HR'], 'EMP-FIN-HR'),
  sales: createTestToken(['Sales'], 'EMP-FIN-SALES')
};

function insertLedgerEntry({ type, entryDate, grossAmount }) {
  db.prepare(`
    INSERT INTO accounting_ledger (
      entry_date, customer_name, type, category, description, gross_amount,
      is_vat_exempt, vat_rate, vat_amount, net_amount, payment_mode, duration_months
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0, ?, 'Synthetic', 1)
  `).run(entryDate, 'Synthetic Trend Customer', type, 'Synthetic', 'Synthetic trend entry', grossAmount, grossAmount);
}

const authHeader = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('monthly trend returns every month in the window with income and expense totals', async () => {
  insertLedgerEntry({ type: 'Income', entryDate: '2026-04-10', grossAmount: 120000 });
  insertLedgerEntry({ type: 'Income', entryDate: '2026-04-28', grossAmount: 30000.5 });
  insertLedgerEntry({ type: 'Expense', entryDate: '2026-04-15', grossAmount: 20000 });
  insertLedgerEntry({ type: 'Expense', entryDate: '2026-06-02', grossAmount: 5000 });
  // Outside the requested window and therefore excluded.
  insertLedgerEntry({ type: 'Income', entryDate: '2025-12-31', grossAmount: 999999 });

  const response = await fetch(`${baseUrl}/api/accounting/trends?months=4&end_month=2026-06`, authHeader(tokens.accounting));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = await response.json();

  assert.equal(body.currency, 'NGN');
  assert.equal(body.from_month, '2026-03');
  assert.equal(body.to_month, '2026-06');
  assert.deepEqual(body.months.map((entry) => entry.month), ['2026-03', '2026-04', '2026-05', '2026-06']);
  assert.deepEqual(body.months[1], {
    month: '2026-04',
    income_total: 150001,
    expense_total: 20000,
    net_total: 130001,
    transaction_count: 3
  });
  assert.deepEqual(body.months[0], { month: '2026-03', income_total: 0, expense_total: 0, net_total: 0, transaction_count: 0 });
  assert.equal(body.totals.income_total, 150001);
  assert.equal(body.totals.expense_total, 25000);
  assert.equal(body.best_income_month, '2026-04');
});

test('monthly trend defaults to the current business month and clamps the window', async () => {
  const response = await fetch(`${baseUrl}/api/accounting/trends?months=99`, authHeader(tokens.management));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.months.length, 24);
  assert.match(body.to_month, /^\d{4}-\d{2}$/);

  const tooSmall = await fetch(`${baseUrl}/api/accounting/trends?months=1`, authHeader(tokens.management));
  assert.equal(tooSmall.status, 200);
  assert.equal((await tooSmall.json()).months.length, 3);
});

test('monthly trend validates its query parameters', async () => {
  for (const query of ['?months=abc', '?months=', '?months=6&end_month=2026-13', '?months=6&end_month=June', '?months=-3']) {
    const response = await fetch(`${baseUrl}/api/accounting/trends${query}`, authHeader(tokens.accounting));
    assert.equal(response.status, 400, `expected 400 for ${query}`);
  }
});

test('monthly trend is limited to financial-report roles', async () => {
  const hrResponse = await fetch(`${baseUrl}/api/accounting/trends`, authHeader(tokens.hr));
  assert.equal(hrResponse.status, 403);
  const salesResponse = await fetch(`${baseUrl}/api/accounting/trends`, authHeader(tokens.sales));
  assert.equal(salesResponse.status, 403);
  const anonymous = await fetch(`${baseUrl}/api/accounting/trends`);
  assert.equal(anonymous.status, 401);
});
