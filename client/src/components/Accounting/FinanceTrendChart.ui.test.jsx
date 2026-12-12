/**
 * Finance Trend Chart (UI test)
 *
 * Accounting surfaces: ledger entry, invoices, trends and the audit trail.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FinanceTrendChart from './FinanceTrendChart.jsx';

afterEach(() => cleanup());

function trendPayload(overrides = {}) {
  return {
    currency: 'NGN',
    months: [
      { month: '2026-01', income_total: 100000, expense_total: 40000, net_total: 60000, transaction_count: 3 },
      { month: '2026-02', income_total: 0, expense_total: 0, net_total: 0, transaction_count: 0 },
      { month: '2026-03', income_total: 250000, expense_total: 90000, net_total: 160000, transaction_count: 5 }
    ],
    totals: { income_total: 350000, expense_total: 130000, net_total: 220000, transaction_count: 8 },
    from_month: '2026-01',
    to_month: '2026-03',
    best_income_month: '2026-03',
    ...overrides
  };
}

function jsonResponse(payload, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => payload };
}

describe('finance trend chart', () => {
  it('requests the default window and renders totals, best month, and bars', async () => {
    const authFetch = vi.fn(async () => jsonResponse(trendPayload()));
    render(<FinanceTrendChart authFetch={authFetch} />);

    expect(await screen.findByText('Income vs expense trend')).toBeTruthy();
    expect(authFetch).toHaveBeenCalledWith('/api/accounting/trends?months=6', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getByText('NGN 350,000')).toBeTruthy();
    expect(screen.getByText('NGN 130,000')).toBeTruthy();
    expect(screen.getByText(/Strongest month: Mar 26/)).toBeTruthy();
    // Every month in the window is labelled, including the empty one. A window
    // inside one calendar year drops the redundant year from the bar captions.
    expect(screen.getByText('Jan')).toBeTruthy();
    expect(screen.getByText('Feb')).toBeTruthy();
    expect(screen.getByText('Mar')).toBeTruthy();
    // Values are printed under each bar so touch users are not left with tooltips.
    expect(screen.getByText('NGN 100k')).toBeTruthy();
    expect(screen.getByText('NGN 250k')).toBeTruthy();
    expect(screen.getByText('NGN 0')).toBeTruthy();
    expect(screen.getByRole('img', { name: /Income and expense by month from Jan 26 to Mar 26/ })).toBeTruthy();
  });

  it('keeps the year on bars when the window crosses a year boundary', async () => {
    const authFetch = vi.fn(async () => jsonResponse(trendPayload({
      months: [
        { month: '2025-11', income_total: 900000, expense_total: 0, net_total: 900000, transaction_count: 1 },
        { month: '2025-12', income_total: 1200000, expense_total: 500000, net_total: 700000, transaction_count: 2 },
        { month: '2026-01', income_total: 1500000, expense_total: 400000, net_total: 1100000, transaction_count: 2 }
      ],
      from_month: '2025-11',
      to_month: '2026-01',
      best_income_month: '2026-01'
    })));
    render(<FinanceTrendChart authFetch={authFetch} />);

    expect(await screen.findByText('Nov 25')).toBeTruthy();
    expect(screen.getByText('Dec 25')).toBeTruthy();
    expect(screen.getByText('Jan 26')).toBeTruthy();
    // Millions keep one decimal below ten million and drop it above.
    expect(screen.getByText('NGN 1.2m')).toBeTruthy();
    expect(screen.getByText('NGN 1.5m')).toBeTruthy();
    expect(screen.getByText('NGN 900k')).toBeTruthy();
  });

  it('re-requests the trend when a different window is selected', async () => {
    const authFetch = vi.fn(async () => jsonResponse(trendPayload()));
    render(<FinanceTrendChart authFetch={authFetch} />);
    await screen.findByText('Income vs expense trend');

    fireEvent.change(screen.getByLabelText('Window'), { target: { value: '12' } });
    await waitFor(() => expect(authFetch).toHaveBeenLastCalledWith('/api/accounting/trends?months=12', expect.anything()));
  });

  it('shows an actionable error and retries on demand', async () => {
    const authFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'Synthetic trend outage.' }, false))
      .mockResolvedValueOnce(jsonResponse(trendPayload()));
    render(<FinanceTrendChart authFetch={authFetch} />);

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Synthetic trend outage.'));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(await screen.findByText('NGN 350,000')).toBeTruthy();
    expect(authFetch).toHaveBeenCalledTimes(2);
  });
});
