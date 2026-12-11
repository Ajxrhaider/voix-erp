/**
 * Financial statements (trial balance, P&L, balance sheet) integration tests.
 *
 * Drives the real Express router against a temporary SQLite database so the SQL
 * window, role gate and response shape are all exercised. Test-only file: it
 * never touches the production database.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-statements-'));
process.env.DB_PATH = path.join(tempDirectory, 'statements-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_financial_statements_secret';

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
function createTestToken(roles, userId) {
  const sessionId = `STMT-SESSION-${++sessionSequence}`;
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, email, roles)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(userId, `stmt-user-${sessionSequence}`, 'not-used-in-this-test', 'Statement Test User', `stmt-${sessionSequence}@example.test`, JSON.stringify(roles));
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, userId, Date.now());
  return jwt.sign({ id: userId, username: `stmt-${sessionSequence}`, fullname: 'Statement Test User', roles, sid: sessionId }, process.env.JWT_SECRET);
}

const tokens = {
  accounting: createTestToken(['Accounting'], 'EMP-STMT-ACCT'),
  management: createTestToken(['Management'], 'EMP-STMT-MGMT'),
  sales: createTestToken(['Sales'], 'EMP-STMT-SALES')
};

function insertLedgerEntry({ type, entryDate, category, gross, vat, net }) {
  db.prepare(`
    INSERT INTO accounting_ledger (
      entry_date, customer_name, type, category, description, gross_amount,
      is_vat_exempt, vat_rate, vat_amount, net_amount, payment_mode, duration_months
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 7.5, ?, ?, 'Synthetic', 1)
  `).run(entryDate, 'Synthetic Statement Customer', type, category, 'Synthetic statement entry',
    gross, vat === 0 ? 1 : 0, vat, net);
}

const get = (token, query) => fetch(`${baseUrl}/api/accounting/${query}`, { headers: { Authorization: `Bearer ${token}` } });

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('trial balance is role gated', async () => {
  assert.equal((await get(tokens.sales, 'trial-balance?month=2026-11')).status, 403);
  assert.equal((await get(tokens.management, 'trial-balance?month=2026-11')).status, 200);
});

test('chart of accounts is available to finance roles only', async () => {
  const ok = await get(tokens.accounting, 'chart-of-accounts');
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.currency, 'NGN');
  assert.deepEqual(body.statements.map((entry) => entry.statement), ['Balance Sheet', 'Profit & Loss']);
  const codes = body.statements.flatMap((entry) => entry.sections).flatMap((section) => section.accounts).map((account) => account.code);
  assert.ok(codes.includes('1010') && codes.includes('6770'));
  assert.equal((await get(tokens.sales, 'chart-of-accounts')).status, 403);
});

test('trial balance reports the month, balances, and ignores other months', async () => {
  insertLedgerEntry({ type: 'Income', entryDate: '2026-11-05', category: 'Monthly Bandwidth Subscription', gross: 107500, vat: 7500, net: 100000 });
  insertLedgerEntry({ type: 'Expense', entryDate: '2026-11-30', category: 'Direct field labour', gross: 40000, vat: 0, net: 40000 });
  // Outside the window: must not leak into November.
  insertLedgerEntry({ type: 'Income', entryDate: '2026-12-01', category: 'Monthly Bandwidth Subscription', gross: 50000, vat: 0, net: 50000 });

  const response = await get(tokens.accounting, 'trial-balance?month=2026-11');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.period, { from: '2026-11-01', until: '2026-12-01', label: '2026-11' });
  assert.equal(body.entries, 2);
  assert.equal(body.totals.balanced, true);
  assert.equal(body.accounts.find((account) => account.code === '1010').balance, 67500);
  assert.equal(body.accounts.find((account) => account.code === '4010').balance, 100000);
  assert.equal(body.accounts.find((account) => account.code === '5040').balance, 40000);
  assert.equal(body.accounts.find((account) => account.code === '2050').balance, 7500);
  // The December row is only visible in December.
  const december = await (await get(tokens.accounting, 'trial-balance?month=2026-12')).json();
  assert.equal(december.entries, 1);
});

test('an unmapped category is reported as suspense and keeps the report balanced', async () => {
  insertLedgerEntry({ type: 'Income', entryDate: '2026-10-02', category: 'Zzz unknown revenue', gross: 1000, vat: 0, net: 1000 });
  const body = await (await get(tokens.accounting, 'trial-balance?month=2026-10')).json();
  assert.equal(body.totals.balanced, true);
  assert.deepEqual(body.suspense, [{ category: 'Zzz unknown revenue', type: 'Income', amount: 1000, entries: 1 }]);
  assert.ok(body.accounts.some((account) => account.code === '4090' && account.balance === 1000));
});

test('invalid periods are rejected with a helpful message', async () => {
  for (const query of ['trial-balance?month=2026-13', 'trial-balance?month=2026-1', 'trial-balance', 'trial-balance?from=2026-01-10&until=2026-01-01']) {
    const response = await get(tokens.accounting, query);
    assert.equal(response.status, 400, query);
    assert.match((await response.json()).message, /valid month|date window/i);
  }
  // An explicit window is inclusive of the whole `until` day minus one second,
  // i.e. half-open, so the same start/end keeps the single day.
  const singleDay = await get(tokens.accounting, 'trial-balance?from=2026-11-05&until=2026-11-06');
  assert.equal(singleDay.status, 200);
  assert.equal((await singleDay.json()).entries, 1);
});

test('financial statements return a P&L and a balance sheet for the same window', async () => {
  const response = await get(tokens.accounting, 'financial-statements?month=2026-11');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.period.label, '2026-11');
  assert.equal(body.profitAndLoss.incomeTotal, 100000);
  assert.equal(body.profitAndLoss.expenseTotal, 40000);
  assert.equal(body.profitAndLoss.net, 60000);
  assert.equal(body.profitAndLoss.position, 'Surplus');
  assert.equal(body.balanceSheet.balanced, true);
  assert.equal(body.balanceSheet.assetTotal, 67500);
  assert.equal((await get(tokens.sales, 'financial-statements?month=2026-11')).status, 403);
});
