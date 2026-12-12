/**
 * Form C requisition sheet (UI test)
 *
 * The sheet exists to stop figures and words from disagreeing, so these tests
 * are about the total, the generated words and the refusal to print a bad
 * amount — not about pixels.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import RequisitionFormC, { createBlankFormC, totalFormC } from './RequisitionFormC.jsx';

afterEach(() => cleanup());

describe('totalFormC', () => {
  it('adds the line items and the cash box together', () => {
    const result = totalFormC([
      { id: 'a', amount: '12,500.50' },
      { id: 'b', amount: '1000' },
      { id: 'c', amount: '' }
    ], '250.75');
    // 12,500.50 + 1,000 + 250.75
    expect(result.totalKobo).toBe(1375125);
    expect(result.hasError).toBe(false);
  });

  it('refuses to silently drop a bad line', () => {
    const result = totalFormC([{ id: 'a', amount: '12,50' }], '');
    expect(result.hasError).toBe(true);
    expect(result.errors.a).toMatch(/amount like/);
  });

  it('reports a bad cash amount separately from the lines', () => {
    const result = totalFormC([{ id: 'a', amount: '100' }], 'ten thousand');
    expect(result.errors.__cash).toBeTruthy();
    expect(result.totalKobo).toBe(10000);
  });
});

describe('Form C sheet', () => {
  it('starts blank with today\'s date and three empty lines', () => {
    const blank = createBlankFormC('Ada Splicer');
    expect(blank.requester).toBe('Ada Splicer');
    expect(blank.lines).toHaveLength(3);
    expect(blank.requestDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('writes the total in words as the figures change', () => {
    render(<RequisitionFormC requester="Ada Splicer" />);
    expect(screen.getByTestId('form-c-words').textContent).toBe('Zero Naira Only');

    fireEvent.change(screen.getByLabelText('Line 1 amount'), { target: { value: '21,500' } });
    expect(screen.getByTestId('form-c-total').textContent).toBe('NGN 21,500.00');
    expect(screen.getByTestId('form-c-words').textContent).toBe('Twenty-One Thousand, Five Hundred Naira Only');

    // The cash box adds to the same total, and kobo reach the words.
    fireEvent.change(screen.getByLabelText('Cash requested'), { target: { value: '500.50' } });
    expect(screen.getByTestId('form-c-total').textContent).toBe('NGN 22,000.50');
    expect(screen.getByTestId('form-c-words').textContent)
      .toBe('Twenty-Two Thousand Naira, Fifty Kobo Only');
  });

  it('shows the requesters name and lets a line be added and removed', () => {
    render(<RequisitionFormC requester="Bala Lead" />);
    // The requester and the prepared-by signature both start from the signed-in
    // user, so the name appears twice on a fresh sheet.
    expect(screen.getAllByDisplayValue('Bala Lead')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /add line/i }));
    expect(screen.getByLabelText('Line 4 amount')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove line 4' }));
    expect(screen.queryByLabelText('Line 4 amount')).toBeNull();
  });

  it('blocks printing and flags the offending amount', () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    render(<RequisitionFormC />);
    fireEvent.change(screen.getByLabelText('Line 1 amount'), { target: { value: '1,2,3' } });
    fireEvent.click(screen.getByRole('button', { name: /print form c/i }));

    expect(printSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/Fix the highlighted amounts before printing/i)).toBeTruthy();
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    printSpy.mockRestore();
  });

  it('prints a valid sheet', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    render(<RequisitionFormC />);
    fireEvent.change(screen.getByLabelText('Line 1 amount'), { target: { value: '8000' } });
    fireEvent.click(screen.getByRole('button', { name: /print form c/i }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it('clears the sheet back to blank', () => {
    render(<RequisitionFormC />);
    fireEvent.change(screen.getByLabelText('Line 1 amount'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /clear sheet/i }));
    expect(screen.getByTestId('form-c-words').textContent).toBe('Zero Naira Only');
  });
});
