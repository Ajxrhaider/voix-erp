/**
 * Expense Entry Modal (UI test)
 *
 * Covers the VAT split arithmetic, the payload the ledger receives, validation,
 * and the error path. Test-only file: jsdom, synthetic data, no database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ExpenseEntryModal from './ExpenseEntryModal.jsx';

afterEach(() => cleanup());

function renderModal({ response = { ok: true, status: 201, json: async () => ({ id: 1, message: 'ok' }) }, onSaved = vi.fn() } = {}) {
  const authFetch = vi.fn(async () => response);
  render(<ExpenseEntryModal authFetch={authFetch} onClose={vi.fn()} onSaved={onSaved} approverName="Finance Lead" />);
  const dialog = screen.getByRole('dialog', { name: /Post expense voucher/ });
  return { authFetch, dialog, onSaved };
}

const typeInto = (dialog, label, value) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });

describe('expense entry modal', () => {
  it('splits inclusive VAT and posts a balanced payload', async () => {
    const { authFetch, dialog, onSaved } = renderModal();
    typeInto(dialog, /Paid to/, 'Ikeja Cable Supplies');
    typeInto(dialog, /What was it for/, 'Two drums of 24-core cable');
    typeInto(dialog, /Amount paid/, '1075');

    expect(within(dialog).getByText('NGN 1,075.00')).toBeTruthy();
    // 1,075 inclusive of 7.5% = 1,000 net + 75 VAT.
    expect(within(dialog).getByText('NGN 75.00')).toBeTruthy();
    expect(within(dialog).getByText('NGN 1,000.00')).toBeTruthy();

    fireEvent.submit(within(dialog).getByRole('button', { name: 'Post expense' }).closest('form'));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));

    const [url, options] = authFetch.mock.calls[0];
    expect(url).toBe('/api/accounting/ledger');
    expect(options.method).toBe('POST');
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({
      type: 'Expense',
      customer_type: 'Vendor',
      customer_name: 'Ikeja Cable Supplies',
      gross_amount: 1075,
      vat_amount: 75,
      net_amount: 1000,
      is_vat_exempt: 0,
      approved_by: 'Finance Lead'
    });
    // The split must add back up to the gross exactly.
    expect(body.vat_amount + body.net_amount).toBeCloseTo(body.gross_amount, 2);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('adds VAT on top when the amount is exclusive', async () => {
    const { dialog } = renderModal();
    // The amount is entered first; switching to exclusive re-labels the field as
    // the net amount and adds 7.5% on top of whatever is already there.
    typeInto(dialog, /Amount paid/, '1000');
    fireEvent.change(within(dialog).getByLabelText('VAT treatment'), { target: { value: 'exclusive' } });
    expect(within(dialog).getByLabelText(/Net amount/).value).toBe('1000');
    expect(within(dialog).getByText('NGN 1,075.00')).toBeTruthy();
    expect(within(dialog).getByText('NGN 75.00')).toBeTruthy();
  });

  it('drops VAT entirely when the cost is exempt', async () => {
    const { dialog, authFetch } = renderModal();
    fireEvent.click(within(dialog).getByLabelText(/No VAT on this cost/));
    typeInto(dialog, /Paid to/, 'Landlord');
    typeInto(dialog, /What was it for/, 'Office rent');
    typeInto(dialog, /Amount paid/, '250000');
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Post expense' }).closest('form'));
    await waitFor(() => expect(authFetch).toHaveBeenCalled());
    const body = JSON.parse(authFetch.mock.calls[0][1].body);
    expect(body.is_vat_exempt).toBe(1);
    expect(body.vat_amount).toBe(0);
    expect(body.net_amount).toBe(250000);
  });

  it('refuses to post without a payee or description', async () => {
    const { dialog, authFetch } = renderModal();
    typeInto(dialog, /Amount paid/, '500');
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Post expense' }).closest('form'));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('who was paid');
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('keeps the form open and shows the server message when posting fails', async () => {
    const { dialog, onSaved } = renderModal({
      response: { ok: false, status: 400, json: async () => ({ message: 'That invoice/reference number has already been recorded.' }) }
    });
    typeInto(dialog, /Paid to/, 'Vendor');
    typeInto(dialog, /What was it for/, 'Fuel');
    typeInto(dialog, /Amount paid/, '5000');
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Post expense' }).closest('form'));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('already been recorded');
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: /Post expense voucher/ })).toBeTruthy();
  });
});
