/**
 * Trial balance, profit & loss and balance sheet tests.
 *
 * These pin the arithmetic and the account mapping against the reference
 * workbook's conventions: every ledger row settles against Cash & Bank, VAT is
 * split out, categories map to account codes, and the trial balance always
 * balances. Test-only file: it never touches a real database.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHART_OF_ACCOUNTS,
  CASH_ACCOUNT_CODE,
  EXPENSE_SUSPENSE_CODE,
  INCOME_SUSPENSE_CODE,
  getAccount,
  groupedChartOfAccounts,
  resolveAccount
} from '../../shared/chartOfAccounts.js';
import {
  buildBalanceSheet,
  buildProfitAndLoss,
  buildTrialBalance,
  monthRange,
  roundMoney
} from '../services/trialBalance.js';

const subscriptionSale = {
  type: 'Income',
  category: 'Monthly Bandwidth Subscription',
  gross_amount: 107500,
  vat_amount: 7500,
  net_amount: 100000
};
const fieldLabour = {
  type: 'Expense',
  category: 'Direct field labour — splice crew',
  gross_amount: 50000,
  vat_amount: 0,
  net_amount: 50000
};

test('roundMoney avoids binary float drift', () => {
  assert.equal(roundMoney(0.1 + 0.2), 0.3);
  assert.equal(roundMoney('12.345'), 12.35);
  assert.equal(roundMoney(undefined), 0);
  assert.equal(roundMoney(Number.NaN), 0);
});

test('the chart of accounts is unique, coded and grouped by statement', () => {
  const codes = CHART_OF_ACCOUNTS.map((account) => account.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const account of CHART_OF_ACCOUNTS) {
    assert.match(account.code, /^\d{4}$/);
    assert.ok(account.name);
    assert.ok(['Asset', 'Liability', 'Equity', 'Income', 'Expense'].includes(account.type));
    assert.ok(['Debit', 'Credit'].includes(account.normalBalance));
  }
  const statements = groupedChartOfAccounts();
  assert.deepEqual(statements.map((entry) => entry.statement), ['Balance Sheet', 'Profit & Loss']);
  // Every account lands in exactly one section of its own statement.
  assert.equal(statements.flatMap((entry) => entry.sections).flatMap((section) => section.accounts).length, CHART_OF_ACCOUNTS.length);
});

test('day-book income categories resolve to their workbook account', () => {
  assert.equal(resolveAccount({ type: 'Income', category: 'Monthly Bandwidth Subscription' }).code, '4010');
  assert.equal(resolveAccount({ type: 'Income', category: 'Installation & Setup Fee' }).code, '4020');
  assert.equal(resolveAccount({ type: 'Income', category: 'Equipment & Router Sales' }).code, '4030');
  assert.equal(resolveAccount({ type: 'Income', category: 'Technical Support & SLA Contract' }).code, '4060');
  assert.equal(resolveAccount({ type: 'Income', category: 'miscellaneous   income' }).code, '4090');
});

test('free-text expense categories map by keyword, and labour beats materials', () => {
  assert.equal(resolveAccount({ type: 'Expense', category: 'Fuel for generator run' }).code, '5050');
  assert.equal(resolveAccount({ type: 'Expense', category: 'Splice crew labour' }).code, '5040');
  // "splice" alone would be materials, but labour wording must win.
  assert.equal(resolveAccount({ type: 'Expense', category: 'Field labour for splice team' }).code, '5040');
  assert.equal(resolveAccount({ type: 'Expense', category: 'Patch cord and connector restock' }).code, '5030');
  assert.equal(resolveAccount({ type: 'Expense', category: 'Monthly salaries' }).code, '6010');
  assert.equal(resolveAccount({ type: 'Expense', category: 'Office stationery' }).code, '6050');
});

test('unknown categories fall back to suspense instead of disappearing', () => {
  const income = resolveAccount({ type: 'Income', category: 'Mystery credit' });
  assert.equal(income.code, INCOME_SUSPENSE_CODE);
  assert.equal(income.suspense, true);
  const expense = resolveAccount({ type: 'Expense', category: 'Unknown vendor charge' });
  assert.equal(expense.code, EXPENSE_SUSPENSE_CODE);
  assert.equal(expense.suspense, true);
  assert.equal(getAccount('9999'), null);
});

test('a sale and a cost produce a balanced trial balance with VAT split out', () => {
  const report = buildTrialBalance([subscriptionSale, fieldLabour]);
  assert.equal(report.totals.balanced, true);
  assert.equal(report.totals.difference, 0);
  // Cash in 107,500 minus cash out 50,000.
  assert.equal(report.accounts.find((account) => account.code === CASH_ACCOUNT_CODE).balance, 57500);
  assert.equal(report.accounts.find((account) => account.code === '4010').balance, 100000);
  assert.equal(report.accounts.find((account) => account.code === '2050').balance, 7500);
  assert.equal(report.accounts.find((account) => account.code === '5040').balance, 50000);
  assert.equal(report.suspense.length, 0);
});

test('the trial balance stays balanced when VAT is missing or partial', () => {
  // Imported rows sometimes arrive without a VAT split; the balance must hold.
  const report = buildTrialBalance([
    { type: 'Income', category: 'Monthly Bandwidth Subscription', gross_amount: 10000 },
    { type: 'Expense', category: 'Fuel', gross_amount: '2500.5', vat_amount: 170.49 }
  ]);
  assert.equal(report.totals.balanced, true);
  assert.equal(report.accounts.find((account) => account.code === '2050'), undefined);
  assert.equal(report.accounts.find((account) => account.code === '2060').balance, 170.49);
});

test('abnormal balances are flagged rather than silently netted', () => {
  const report = buildTrialBalance([
    { type: 'Income', category: 'Monthly Bandwidth Subscription', gross_amount: -5000, vat_amount: 0, net_amount: -5000 }
  ]);
  const income = report.accounts.find((account) => account.code === '4010');
  assert.equal(income.balance, 5000);
  assert.equal(income.balanceType, 'Debit');
  assert.equal(income.normalSide, false);
  assert.equal(income.abnormal, true);
  assert.equal(report.totals.balanced, true);
});

test('suspense rows are summarised by category so finance can fix them', () => {
  const report = buildTrialBalance([
    { type: 'Income', category: 'Unmapped A', gross_amount: 1000, vat_amount: 0, net_amount: 1000 },
    { type: 'Income', category: 'Unmapped A', gross_amount: 500, vat_amount: 0, net_amount: 500 },
    { type: 'Income', category: 'Unmapped B', gross_amount: 200, vat_amount: 0, net_amount: 200 }
  ]);
  assert.equal(report.suspense.length, 2);
  assert.deepEqual(report.suspense[0], { category: 'Unmapped A', type: 'Income', amount: 1500, entries: 2 });
});

test('malformed ledger rows are ignored, never coerced into a total', () => {
  const report = buildTrialBalance([null, 'nope', {}, { gross_amount: 'abc' }, { gross_amount: 0, type: 'Income' }]);
  assert.equal(report.accounts.length, 0);
  assert.equal(report.totals.debit, 0);
  assert.equal(report.totals.balanced, true);
});

test('profit and loss groups sections and reports a deficit as negative', () => {
  const profit = buildProfitAndLoss([
    subscriptionSale,
    { type: 'Income', category: 'Installation & Setup Fee', gross_amount: 20000, vat_amount: 0, net_amount: 20000 }
  ]);
  assert.equal(profit.incomeTotal, 120000);
  assert.equal(profit.expenseTotal, 0);
  assert.equal(profit.net, 120000);
  assert.equal(profit.position, 'Surplus');
  assert.deepEqual(profit.income.map((section) => section.section), ['Operating Income']);

  const loss = buildProfitAndLoss([fieldLabour]);
  assert.equal(loss.net, -50000);
  assert.equal(loss.position, 'Deficit');
});

test('the balance sheet closes to assets = liabilities + equity + result', () => {
  const sheet = buildBalanceSheet([subscriptionSale, fieldLabour]);
  assert.equal(sheet.assetTotal, 57500);
  assert.equal(sheet.resultForPeriod, 50000);
  assert.equal(sheet.difference, 0);
  assert.equal(sheet.balanced, true);
});

test('monthRange is half-open, inclusive of the last day and range-checked', () => {
  assert.deepEqual(monthRange('2026-12'), { from: '2026-12-01', until: '2027-01-01' });
  assert.deepEqual(monthRange('2026-02'), { from: '2026-02-01', until: '2026-03-01' });
  assert.equal(monthRange('2026-13'), null);
  assert.equal(monthRange('2026-00'), null);
  assert.equal(monthRange('2026-1'), null);
  assert.equal(monthRange(undefined), null);
});
