/**
 * Management (UI test)
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppContext } from '../context/AppContext.jsx';
import Management from './Management.jsx';

afterEach(() => cleanup());

const ledger = [
  { id: 1, type: 'Income', gross_amount: 800000 },
  { id: 2, type: 'Income', gross_amount: 200000 },
  { id: 3, type: 'Expense', gross_amount: 100000 }
];

function renderManagement(overrides = {}) {
  const contextValue = {
    ledger,
    sales: [
      { id: 'LEAD-1', stage: 'Proposal', amount: 50000 },
      { id: 'LEAD-2', stage: 'Closing/Won', amount: 90000 },
      { id: 'LEAD-3', stage: 'Lost', amount: 70000 }
    ],
    deployments: [
      { id: 'DEP-1', status: 'Scheduled' },
      { id: 'DEP-2', status: 'Completed' }
    ],
    customers: [{ id: 'CUS-1' }, { id: 'CUS-2' }],
    ...overrides
  };
  render(
    <MemoryRouter>
      <AppContext.Provider value={contextValue}>
        <Management />
      </AppContext.Provider>
    </MemoryRouter>
  );
}

describe('executive management summary', () => {
  it('shows a signed net position and the open deployment count', () => {
    renderManagement();

    // Income 1,000,000 – expenses 100,000.
    expect(screen.getByText('NGN 1,000,000')).toBeTruthy();
    expect(screen.getByText('NGN 900,000')).toBeTruthy();
    // Only deals that are neither won nor lost count toward pipeline value.
    expect(screen.getByText('NGN 50,000')).toBeTruthy();
    expect(screen.getByText('Open Deployments')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
  });

  it('marks a net loss instead of showing an unsigned figure', () => {
    renderManagement({
      ledger: [
        { id: 1, type: 'Income', gross_amount: 100000 },
        { id: 2, type: 'Expense', gross_amount: 350000 }
      ]
    });

    expect(screen.getByText('-NGN 250,000')).toBeTruthy();
  });

  it('exports the same figures shown on the dashboard', () => {
    renderManagement();

    let captured = '';
    const RealBlob = globalThis.Blob;
    globalThis.Blob = class extends RealBlob {
      constructor(parts, options) {
        super(parts, options);
        captured = parts.join('');
      }
    };
    const realCreateObjectUrl = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:synthetic-summary';
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Export summary (1 rows)' }));
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = realCreateObjectUrl;
      globalThis.Blob = RealBlob;
    }

    expect(captured).toContain('Net position (NGN)');
    expect(captured).toContain('900000');
    expect(captured).toContain('Gross income (NGN)');
    expect(captured).toContain('1000000');
  });
});
