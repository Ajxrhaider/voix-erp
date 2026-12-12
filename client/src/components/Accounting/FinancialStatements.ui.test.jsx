/**
 * Financial Statements (UI test)
 *
 * Renders the trial balance / P&L / balance sheet panel against synthetic API
 * payloads: the three tabs, the suspense warning, the out-of-balance warning,
 * role gating and a load failure.
 *
 * Test-only file: it renders the component in jsdom with synthetic data, so it
 * must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FinancialStatements from './FinancialStatements.jsx';

afterEach(() => cleanup());

const trialBalance = {
  currency: 'NGN',
  period: { from: '2026-11-01', until: '2026-12-01', label: '2026-11' },
  entries: 3,
  accounts: [
    { code: '1010', name: 'Cash & Bank', type: 'Asset', statement: 'Balance Sheet', section: 'Current Assets', normalBalance: 'Debit', debit: 147500, credit: 40000, balance: 107500, balanceType: 'Debit', normalSide: true, abnormal: false },
    { code: '4010', name: 'Fiber Internet Subscription Income', type: 'Income', statement: 'Profit & Loss', section: 'Operating Income', normalBalance: 'Credit', debit: 0, credit: 100000, balance: 100000, balanceType: 'Credit', normalSide: true, abnormal: false },
    { code: '2050', name: 'VAT Payable (Output)', type: 'Liability', statement: 'Balance Sheet', section: 'Current Liabilities', normalBalance: 'Credit', debit: 0, credit: 7500, balance: 7500, balanceType: 'Credit', normalSide: true, abnormal: false },
    { code: '5040', name: 'Direct Field Labour', type: 'Expense', statement: 'Profit & Loss', section: 'Direct Costs', normalBalance: 'Debit', debit: 40000, credit: 0, balance: 40000, balanceType: 'Debit', normalSide: true, abnormal: false }
  ],
  suspense: [{ category: 'Zzz unknown revenue', type: 'Income', amount: 1000, entries: 1 }],
  totals: { debit: 147500, credit: 147500, difference: 0, balanced: true }
};

const statements = {
  currency: 'NGN',
  period: { from: '2026-11-01', until: '2026-12-01', label: '2026-11' },
  entries: 3,
  profitAndLoss: {
    income: [{ section: 'Operating Income', accounts: [{ code: '4010', name: 'Fiber Internet Subscription Income', balance: 100000, type: 'Income' }], total: 100000 }],
    expense: [{ section: 'Direct Costs', accounts: [{ code: '5040', name: 'Direct Field Labour', balance: 40000, type: 'Expense' }], total: 40000 }],
    incomeTotal: 100000,
    expenseTotal: 40000,
    net: 60000,
    position: 'Surplus'
  },
  balanceSheet: {
    assets: [{ code: '1010', name: 'Cash & Bank', balance: 107500, type: 'Asset' }],
    liabilities: [{ code: '2050', name: 'VAT Payable (Output)', balance: 7500, type: 'Liability' }],
    equity: [],
    assetTotal: 107500,
    liabilityTotal: 7500,
    equityTotal: 0,
    resultForPeriod: 100000,
    difference: 0,
    balanced: true
  }
};

function renderPanel({ canView = true, payloads = { trialBalance, statements } } = {}) {
  const authFetch = vi.fn(async (url) => {
    if (!payloads) return { ok: false, status: 500, json: async () => ({ message: 'The trial balance could not be loaded.' }) };
    if (url.includes('/trial-balance')) return { ok: true, status: 200, json: async () => payloads.trialBalance };
    return { ok: true, status: 200, json: async () => payloads.statements };
  });
  render(<FinancialStatements authFetch={authFetch} canView={canView} />);
  return { authFetch };
}

describe('financial statements panel', () => {
  it('shows the trial balance with totals and suspense warning', async () => {
    const { authFetch } = renderPanel();
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith(expect.stringContaining('/api/accounting/trial-balance?month='), expect.anything()));

    expect((await screen.findAllByText(/Cash & Bank/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText('NGN 147,500.00').length).toBeGreaterThan(0);
    expect(screen.getByText('Categories placed in suspense')).toBeTruthy();
    expect(screen.getByText('Zzz unknown revenue')).toBeTruthy();
    expect(screen.getAllByText('Balanced').length).toBeGreaterThan(0);
  });

  it('switches to the profit & loss and reports the surplus', async () => {
    renderPanel();
    await screen.findAllByText(/Cash & Bank/);
    fireEvent.click(screen.getByRole('tab', { name: 'Profit & loss' }));

    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText('Operating Income')).toBeTruthy();
    // The heading uses the period selected on screen, not the payload label.
    expect(within(panel).getByText(/Surplus for \w+ 2026: NGN 60,000.00/)).toBeTruthy();
    expect(within(panel).getByText(/Income NGN 100,000.00 minus expenses NGN 40,000.00/)).toBeTruthy();
  });

  it('switches to the balance sheet and shows the closing equation', async () => {
    renderPanel();
    await screen.findAllByText(/Cash & Bank/);
    fireEvent.click(screen.getByRole('tab', { name: 'Balance sheet' }));
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText(/Assets NGN 107,500.00 = Liabilities NGN 7,500.00/)).toBeTruthy();
    expect(within(panel).getByText('The sheet closes within one kobo.')).toBeTruthy();
  });

  it('warns when the trial balance does not balance', async () => {
    renderPanel({
      payloads: {
        trialBalance: { ...trialBalance, totals: { debit: 147500, credit: 147000, difference: 500, balanced: false } },
        statements
      }
    });
    const alert = await screen.findByText(/out of balance by NGN 500.00/);
    expect(alert).toBeTruthy();
  });

  it('reports a load failure instead of showing stale figures', async () => {
    const authFetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ message: 'The trial balance could not be loaded.' }) }));
    render(<FinancialStatements authFetch={authFetch} canView />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('trial balance could not be loaded');
    expect(screen.queryByText(/Cash & Bank/)).toBeNull();
  });

  it('refuses to render the statements for roles without finance access', async () => {
    const { authFetch } = renderPanel({ canView: false });
    expect(screen.getByRole('alert').textContent).toContain('Accounting, Management and Dev');
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('reloads when another period is chosen', async () => {
    const { authFetch } = renderPanel();
    await screen.findAllByText(/Cash & Bank/);
    const select = screen.getByLabelText('Period');
    const previous = select.value;
    const older = Array.from(select.options).map((option) => option.value).find((value) => value !== previous);
    fireEvent.change(select, { target: { value: older } });
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith(expect.stringContaining(`month=${older}`), expect.anything()));
  });
});
