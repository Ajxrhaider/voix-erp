import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import { FeedbackProvider } from '../components/feedback/FeedbackProvider.jsx';
import Sales from './Sales.jsx';

afterEach(() => cleanup());

function renderSales() {
  const authFetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  const refreshSystemData = vi.fn(async () => {});
  const sale = {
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

  render(
    <FeedbackProvider>
      <AppContext.Provider value={{
        sales: [sale],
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

describe('sales pipeline confirmation flow', () => {
  it('requires confirmation before a Won stage can create a deployment', async () => {
    const { authFetch, refreshSystemData } = renderSales();
    const stageSelect = screen.getByRole('combobox');

    fireEvent.change(stageSelect, { target: { value: 'Closing/Won' } });
    expect(await screen.findByRole('alertdialog', { name: 'Mark deal as won?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(authFetch).not.toHaveBeenCalled();

    fireEvent.change(stageSelect, { target: { value: 'Closing/Won' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as won' }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith(
      '/api/sales/pipeline/SALE-DEMO-001/stage',
      expect.objectContaining({ method: 'PATCH' })
    ));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('deployment created'));
    expect(refreshSystemData).toHaveBeenCalledOnce();
  });
});
