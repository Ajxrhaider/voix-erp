/**
 * Sales (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Sales from './Sales.jsx';

afterEach(() => cleanup());

const baseSale = {
  id: 'SALE-DEMO-001',
  customer_name: 'Synthetic Example Customer',
  contact_phone: '+234-800-000-0001',
  contact_email: 'customer@example.test',
  location: 'Synthetic Lagos Test Zone',
  amount: 32500,
  customer_type: 'FTTH',
  proposed_plan: 'FTTH 30 Mbps',
  stage: 'Negotiation'
};

function renderSales(sales = [baseSale], { authFetch: providedAuthFetch } = {}) {
  const authFetch = providedAuthFetch || vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  const refreshSystemData = vi.fn(async () => {});

  render(
    <FeedbackProvider>
      <AppContext.Provider value={{
        sales,
        authFetch,
        refreshSystemData,
        hasRole: () => true
      }}>
        <Sales />
      </AppContext.Provider>
    </FeedbackProvider>
  );

  return { authFetch, refreshSystemData };
}

describe('sales pipeline filters and metrics', () => {
  it('searches across deal fields and filters by stage with a clear action', () => {
    const sales = [
      baseSale,
      {
        ...baseSale,
        id: 'SALE-DEMO-002',
        customer_name: 'Synthetic Orchid Business',
        location: 'TEST-ONLY Demo Business Park',
        amount: 45000,
        stage: 'Proposal'
      },
      {
        ...baseSale,
        id: 'SALE-DEMO-003',
        customer_name: 'Synthetic Closed Example',
        amount: 12000,
        stage: 'Lost'
      }
    ];
    renderSales(sales);

    expect(screen.getByRole('status').textContent).toContain('Showing 3 of 3 deals');
    expect(screen.getByText('NGN 77,500.00')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search sales pipeline' }), {
      target: { value: 'Business Park' }
    });
    expect(screen.getByText('Synthetic Orchid Business')).toBeTruthy();
    expect(screen.queryByText('Synthetic Example Customer')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Showing 1 of 3 deals');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search sales pipeline' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by sales stage' }), { target: { value: 'Lost' } });
    expect(screen.getByText('Synthetic Closed Example')).toBeTruthy();
    expect(screen.queryByText('Synthetic Orchid Business')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('status').textContent).toContain('Showing 3 of 3 deals');
    expect(screen.getByText('Synthetic Orchid Business')).toBeTruthy();
  });

  it('distinguishes an empty pipeline from filters with no matches', () => {
    renderSales([]);
    expect(screen.getByText('No sales leads have been added yet.')).toBeTruthy();
    cleanup();

    renderSales([baseSale]);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search sales pipeline' }), {
      target: { value: 'not in this pipeline' }
    });
    expect(screen.getByText('No deals match the current search or stage filter.')).toBeTruthy();
  });
});

describe('sales pipeline confirmation and lead entry flows', () => {
  it('locks stage controls while a stage update is pending', async () => {
    let resolveStageUpdate;
    const authFetch = vi.fn(() => new Promise((resolve) => { resolveStageUpdate = resolve; }));
    renderSales([baseSale], { authFetch });
    const stageSelect = screen.getByRole('combobox', { name: 'Change stage for Synthetic Example Customer' });

    fireEvent.change(stageSelect, { target: { value: 'Proposal' } });

    expect(stageSelect.disabled).toBe(true);
    expect(stageSelect.getAttribute('aria-busy')).toBe('true');
    expect(authFetch).toHaveBeenCalledOnce();
    resolveStageUpdate({ ok: true, json: async () => ({}) });
    await waitFor(() => expect(stageSelect.disabled).toBe(false));
    expect(stageSelect.getAttribute('aria-busy')).toBe('false');
  });

  it('requires confirmation before a Won stage can create a deployment', async () => {
    const { authFetch, refreshSystemData } = renderSales();
    const dealStageSelect = screen.getAllByRole('combobox')
      .find((select) => select.getAttribute('aria-label') !== 'Filter by sales stage');

    expect(dealStageSelect).toBeTruthy();
    fireEvent.change(dealStageSelect, { target: { value: 'Closing/Won' } });
    expect(await screen.findByRole('alertdialog', { name: 'Mark deal as won?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(authFetch).not.toHaveBeenCalled();

    fireEvent.change(dealStageSelect, { target: { value: 'Closing/Won' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as won' }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith(
      '/api/sales/pipeline/SALE-DEMO-001/stage',
      expect.objectContaining({ method: 'PATCH' })
    ));
    await waitFor(() => expect(screen.getAllByRole('status').some((status) => status.textContent.includes('deployment created'))).toBe(true));
    expect(refreshSystemData).toHaveBeenCalledOnce();
  });

  it('uses controlled fields so successful lead submission clears the next form', async () => {
    const authFetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'SALE-DEMO-NEW' }) }));
    renderSales([], { authFetch });

    fireEvent.click(screen.getByRole('button', { name: 'Log New Deal' }));
    const dialog = screen.getByRole('dialog', { name: 'Register Sales Lead' });
    fireEvent.change(screen.getByLabelText('Customer / Enterprise Name'), { target: { value: 'Synthetic Test Lead' } });
    fireEvent.change(screen.getByLabelText('Contact Phone'), { target: { value: '+2348000000009' } });
    fireEvent.change(screen.getByLabelText('Exact Location / Address'), { target: { value: 'TEST-ONLY Demo Zone' } });
    fireEvent.change(screen.getByLabelText('Proposed Plan'), { target: { value: 'Synthetic 25 Mbps' } });
    fireEvent.change(screen.getByLabelText('Deployment amount / initial payment (NGN)'), { target: { value: '50000' } });
    fireEvent.submit(dialog.querySelector('form'));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Register Sales Lead' })).toBeNull());
    expect(authFetch).toHaveBeenCalledWith('/api/sales/pipeline', expect.objectContaining({ method: 'POST' }));
    fireEvent.click(screen.getByRole('button', { name: 'Log New Deal' }));
    expect(screen.getByLabelText('Customer / Enterprise Name').value).toBe('');
    expect(screen.getByLabelText('Contact Phone').value).toBe('');
    expect(screen.getByLabelText('Deployment amount / initial payment (NGN)').value).toBe('');
  });
});
