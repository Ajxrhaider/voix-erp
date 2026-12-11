/**
 * Trial balance, profit & loss and balance-sheet aggregates built from the ledger.
 *
 * The reference workbook kept twelve monthly transaction sheets and a "Daily
 * Record" tab that consolidated them by account code. This module is the same
 * consolidation, computed on demand from `accounting_ledger` so it can never be
 * out of date and needs no spreadsheet.
 *
 * Conventions:
 *  - The ledger stores whole naira with two decimals; every amount here is
 *    rounded to kobo (2 dp) and reported in naira to match the rest of the app.
 *  - Income and expense rows carry VAT separately. The gross amount settles to
 *    Cash & Bank, the VAT portion to the VAT accounts and the net amount to the
 *    category account. That keeps the trial balance balanced without inventing
 *    journal rows, and matches how the day book already reads.
 *  - A category with no account mapping falls back to a suspense account; the
 *    response flags it so the UI can ask finance to tidy the category rather than
 *    silently publishing a wrong report.
 */

import {
  CASH_ACCOUNT_CODE,
  INPUT_VAT_ACCOUNT_CODE,
  OUTPUT_VAT_ACCOUNT_CODE,
  getAccount,
  resolveAccount
} from '../../shared/chartOfAccounts.js';

/** Round to two decimals without float drift (0.1 + 0.2 style). */
export function roundMoney(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/** Deal with amounts stored as text or null in imported data. */
function amountOf(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

/**
 * Build one debit/credit line per account touched by the given ledger rows.
 *
 * @param {Array<{type?: string, category?: string, gross_amount?: number, vat_amount?: number, net_amount?: number}>} rows
 * @returns {{accounts: Array<object>, suspense: Array<object>, totals: object}}
 */
export function buildTrialBalance(rows = []) {
  /** @type {Map<string, {code: string, name: string, type: string, statement: string, section: string, normalBalance: string, debit: number, credit: number}>} */
  const byCode = new Map();
  /** @type {Map<string, {category: string, type: string, amount: number, entries: number}>} */
  const suspenseByCategory = new Map();

  const touch = (code) => {
    const account = getAccount(code);
    if (!account) return null;
    let entry = byCode.get(account.code);
    if (!entry) {
      entry = {
        code: account.code,
        name: account.name,
        type: account.type,
        statement: account.statement,
        section: account.section,
        normalBalance: account.normalBalance,
        debit: 0,
        credit: 0
      };
      byCode.set(account.code, entry);
    }
    return entry;
  };

  // Accounts are only created once an amount actually lands on them, so a
  // category with no VAT does not leave a phantom zero-balance line on the report.
  const debit = (code, amount) => {
    const value = roundMoney(Math.abs(amount));
    if (value === 0) return;
    const entry = touch(code);
    if (entry) entry.debit = roundMoney(entry.debit + value);
  };
  const credit = (code, amount) => {
    const value = roundMoney(Math.abs(amount));
    if (value === 0) return;
    const entry = touch(code);
    if (entry) entry.credit = roundMoney(entry.credit + value);
  };

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const gross = amountOf(row.gross_amount);
    if (gross === 0) continue;
    const isExpense = String(row.type || '').toLowerCase() === 'expense';
    // Imported rows sometimes only carry a gross figure, so derive the split.
    const vat = Math.min(Math.abs(amountOf(row.vat_amount)), Math.abs(gross));
    const net = roundMoney(Math.abs(gross) - vat);
    const mapped = resolveAccount(row);

    if (mapped.suspense) {
      const key = `${String(row.type || '').toLowerCase()}|${String(row.category || '').trim().toLowerCase()}`;
      const existing = suspenseByCategory.get(key) || {
        category: String(row.category || '(blank category)').trim() || '(blank category)',
        type: isExpense ? 'Expense' : 'Income',
        amount: 0,
        entries: 0
      };
      existing.amount = roundMoney(existing.amount + net);
      existing.entries += 1;
      suspenseByCategory.set(key, existing);
    }

    // A negative ledger amount is a reversal (refund, credit note or correcting
    // entry). It must flip sides; taking the absolute value would book it as a
    // second sale or a second cost and quietly overstate the period.
    const reversed = gross < 0;
    const post = (side, code, amount) => {
      const target = reversed ? (side === 'debit' ? credit : debit) : (side === 'debit' ? debit : credit);
      target(code, amount);
    };

    if (isExpense) {
      // Money leaves the bank; the net cost and any recoverable VAT take the debit.
      post('credit', CASH_ACCOUNT_CODE, gross);
      post('debit', mapped.code, net);
      post('debit', INPUT_VAT_ACCOUNT_CODE, vat);
    } else {
      // Money arrives; the net revenue and output VAT are credited.
      post('debit', CASH_ACCOUNT_CODE, gross);
      post('credit', mapped.code, net);
      post('credit', OUTPUT_VAT_ACCOUNT_CODE, vat);
    }
  }

  const accounts = [...byCode.values()]
    .map((entry) => {
      const signed = roundMoney(entry.debit - entry.credit);
      const balance = roundMoney(Math.abs(signed));
      // The side the balance actually sits on, which is not always the account's
      // normal side (a refunded customer can leave receivables on the credit side).
      const balanceType = signed === 0 ? 'Zero' : signed > 0 ? 'Debit' : 'Credit';
      return {
        ...entry,
        balance,
        balanceType,
        normalSide: entry.normalBalance === 'Debit' ? balanceType === 'Debit' : balanceType === 'Credit',
        abnormal: balance !== 0 && (entry.normalBalance === 'Debit' ? balanceType === 'Credit' : balanceType === 'Debit')
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const totalDebit = roundMoney(accounts.reduce((sum, entry) => sum + entry.debit, 0));
  const totalCredit = roundMoney(accounts.reduce((sum, entry) => sum + entry.credit, 0));

  return {
    accounts,
    suspense: [...suspenseByCategory.values()].sort((a, b) => b.amount - a.amount),
    totals: {
      debit: totalDebit,
      credit: totalCredit,
      difference: roundMoney(totalDebit - totalCredit),
      // Double-entry check: a trial balance that does not balance is a bug in the
      // mapping, so it is reported rather than hidden behind a rounded zero.
      balanced: Math.abs(roundMoney(totalDebit - totalCredit)) < 0.005
    }
  };
}

/**
 * Profit & loss for a period: income and expense accounts with their balances and
 * the resulting surplus or deficit.
 *
 * @param {Array<object>} rows Ledger rows already filtered to the period.
 */
export function buildProfitAndLoss(rows = []) {
  const { accounts } = buildTrialBalance(rows);
  const income = accounts.filter((entry) => entry.type === 'Income');
  const expense = accounts.filter((entry) => entry.type === 'Expense');
  const incomeTotal = roundMoney(income.reduce((sum, entry) => sum + entry.balance, 0));
  const expenseTotal = roundMoney(expense.reduce((sum, entry) => sum + entry.balance, 0));
  const net = roundMoney(incomeTotal - expenseTotal);

  const groupBySection = (entries) => {
    const sections = [];
    for (const entry of entries) {
      let section = sections.find((item) => item.section === entry.section);
      if (!section) {
        section = { section: entry.section, accounts: [], total: 0 };
        sections.push(section);
      }
      section.accounts.push(entry);
      section.total = roundMoney(section.total + entry.balance);
    }
    return sections;
  };

  return {
    income: groupBySection(income),
    expense: groupBySection(expense),
    incomeTotal,
    expenseTotal,
    net,
    // A deficit is shown as a negative figure rather than relabelled, so exports
    // and the screen always agree on the sign.
    position: net >= 0 ? 'Surplus' : 'Deficit'
  };
}

/**
 * Balance sheet as at the end of the period. Assets, liabilities and equity are
 * reported on their own side; the retained result of the period plus any prior
 * surplus closes the sheet, which is what the workbook's TOTAL row did.
 */
export function buildBalanceSheet(rows = []) {
  const { accounts } = buildTrialBalance(rows);
  const pick = (type) => accounts.filter((entry) => entry.type === type);
  const signedBalance = (entry) => (entry.balanceType === 'Credit' ? -entry.balance : entry.balance);
  const sum = (entries) => roundMoney(entries.reduce((total, entry) => total + signedBalance(entry), 0));

  const assets = pick('Asset');
  const liabilities = pick('Liability');
  const equity = pick('Equity');
  const assetTotal = roundMoney(sum(assets));
  const liabilityTotal = roundMoney(-sum(liabilities));
  const equityTotal = roundMoney(-sum(equity));
  const profitAndLoss = buildProfitAndLoss(rows);
  const resultForPeriod = profitAndLoss.net;

  return {
    assets: assets.map((entry) => ({ ...entry, signed: signedBalance(entry) })),
    liabilities: liabilities.map((entry) => ({ ...entry, signed: signedBalance(entry) })),
    equity: equity.map((entry) => ({ ...entry, signed: signedBalance(entry) })),
    assetTotal,
    liabilityTotal,
    equityTotal,
    resultForPeriod,
    // Assets must equal liabilities + equity + the period result. Reported so a
    // mapping mistake is visible instead of producing a sheet that "looks fine".
    difference: roundMoney(assetTotal - (liabilityTotal + equityTotal + resultForPeriod)),
    balanced: Math.abs(roundMoney(assetTotal - (liabilityTotal + equityTotal + resultForPeriod))) < 0.05
  };
}

/** Inclusive date filter for a `YYYY-MM` month, returned as ISO strings. */
export function monthRange(month) {
  const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) return null;
  const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
  const nextYear = monthNumber === 12 ? year + 1 : year;
  return {
    from: `${match[1]}-${match[2]}-01`,
    until: `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`
  };
}
