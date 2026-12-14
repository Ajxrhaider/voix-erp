/**
 * Print Button (UI test)
 *
 * Shared UI building block reused across modules.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PrintButton from './PrintButton.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * jsdom has no print dialog: `window.print` either does nothing or logs
 * "Not implemented". Stub it so a press is observable and cannot emit noise.
 */
function stubPrint() {
  const print = vi.fn();
  const original = window.print;
  window.print = print;
  return {
    print,
    restore: () => { window.print = original; }
  };
}

describe('shared print control', () => {
  it('opens the print dialog with a dated, page-specific document title', () => {
    // Run timers synchronously so the 60 ms paint delay never depends on wall time.
    vi.useFakeTimers();
    const { print, restore } = stubPrint();
    try {
      const originalTitle = document.title;
      document.title = 'Voix ERP';
      render(<PrintButton title="Customer Profiles" />);

      fireEvent.click(screen.getByRole('button', { name: 'Print Customer Profiles' }));
      expect(print).not.toHaveBeenCalled();

      vi.advanceTimersByTime(60);
      expect(print).toHaveBeenCalledTimes(1);
      // The Save-as-PDF filename stem comes from document.title.
      expect(document.title).toMatch(/^Customer Profiles - \d{4}-\d{2}-\d{2}$/);

      // Simulate the browser closing the print dialog and restoring the tab name.
      window.dispatchEvent(new Event('afterprint'));
      expect(document.title).toBe('Voix ERP');
      document.title = originalTitle;
    } finally {
      restore();
    }
  });

  it('cancels the print when beforePrint refuses, so an incomplete sheet never prints', () => {
    vi.useFakeTimers();
    const { print, restore } = stubPrint();
    const beforePrint = vi.fn(() => false);
    try {
      render(<PrintButton title="Form C" beforePrint={beforePrint} />);
      fireEvent.click(screen.getByRole('button', { name: 'Print Form C' }));

      vi.advanceTimersByTime(200);
      expect(beforePrint).toHaveBeenCalledTimes(1);
      expect(print).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it('is not pressable while disabled and explains why in its tooltip', () => {
    render(<PrintButton title="Payments" disabled />);
    const button = screen.getByRole('button', { name: 'Print Payments' });
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('Printing is not available right now');
  });
});
