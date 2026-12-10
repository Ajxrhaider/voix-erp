/**
 * Field Report Portal (UI test)
 *
 * Shared UI building block reused across modules.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppContext } from '../context/AppContext.jsx';
import FieldReportPortal from './FieldReportPortal.jsx';

afterEach(() => cleanup());

function renderPortal(authFetch) {
  render(
    <AppContext.Provider value={{ authFetch }}>
      <FieldReportPortal woId="WO-UI-FIELD-001" />
    </AppContext.Provider>
  );
}

describe('field report portal', () => {
  it('shows an inline validation message for malformed JSON without sending a request', () => {
    const authFetch = vi.fn();
    renderPortal(authFetch);

    fireEvent.change(screen.getByLabelText('Leftover Materials (JSON Array)'), { target: { value: '[broken' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit & Close Order' }));

    expect(screen.getByRole('alert').textContent).toMatch(/valid JSON array/i);
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('submits validated leftovers to the work-order completion endpoint', async () => {
    const authFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ message: 'Work order completed.' })
    }));
    renderPortal(authFetch);

    fireEvent.change(screen.getByLabelText('Leftover Materials (JSON Array)'), {
      target: { value: '[{"itemId":"INV-UI-001","qty":2}]' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit & Close Order' }));

    expect((await screen.findByRole('status')).textContent).toContain('Work order completed.');
    expect(authFetch).toHaveBeenCalledWith('/api/tickets/work-orders/WO-UI-FIELD-001/complete', {
      method: 'PATCH',
      body: JSON.stringify({
        leftover_materials: [{ itemId: 'INV-UI-001', qty: 2 }],
        return_to_inventory: true
      })
    });
  });
});
