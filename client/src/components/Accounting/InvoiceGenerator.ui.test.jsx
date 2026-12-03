import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InvoiceGenerator from './InvoiceGenerator.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const customer = {
  id: 'CUS-UI-INV-001',
  voix_no: 'VN-UI-INV-001',
  name: 'Synthetic Invoice Customer'
};

const issuedInvoice = {
  id: 'INV-2026-000001',
  invoice_number: 'INV-2026-000001',
  customer_name: customer.name,
  invoice_date: '2026-11-13',
  due_date: '2026-11-27',
  subtotal_kobo: 20000,
  vat_kobo: 1500,
  total_kobo: 21500,
  status: 'issued'
};

function jsonResponse(body, ok = true) {
  return { ok, json: async () => body };
}

function renderInvoiceGenerator({ roles = ['Accounting'], authFetch } = {}) {
  const fetcher = authFetch || vi.fn(async (url, options = {}) => {
    if (url === '/api/crm/customers') return jsonResponse([customer]);
    if (url === '/api/accounting/invoices' && options.method === 'POST') {
      return jsonResponse({ invoice: issuedInvoice, message: 'Invoice issued. No payment or receipt was recorded.' });
    }
    if (url === '/api/accounting/invoices') return jsonResponse([]);
    if (url.endsWith('/pdf')) return { ok: true, blob: async () => new Blob(['synthetic invoice PDF']) };
    return jsonResponse({ message: 'Unexpected request' }, false);
  });
  const hasRole = (allowedRoles) => allowedRoles.some((role) => roles.includes(role));
  render(<InvoiceGenerator authFetch={fetcher} hasRole={hasRole} />);
  return { authFetch: fetcher };
}

describe('standalone invoice generator controls', () => {
  it('hides issuance controls from unauthorized roles', async () => {
    renderInvoiceGenerator({ roles: ['Sales'] });

    expect(await screen.findByText('No invoices found')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /new invoice/i })).toBeNull();
  });

  it('requires a reason to void an invoice and updates its status without touching the ledger', async () => {
    const user = userEvent.setup();
    let invoices = [issuedInvoice];
    let voidPayload;
    const authFetch = vi.fn(async (url, options = {}) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url.endsWith('/void') && options.method === 'POST') {
        voidPayload = JSON.parse(options.body);
        invoices = [{ ...issuedInvoice, status: 'void' }];
        return jsonResponse({ message: 'INV-2026-000001 was voided.' });
      }
      if (url === '/api/accounting/invoices') return jsonResponse(invoices);
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    const invoiceRow = await screen.findByRole('row', { name: /INV-2026-000001/ });
    await user.click(within(invoiceRow).getByRole('button', { name: /void/i }));
    const dialog = screen.getByRole('dialog', { name: /void INV-2026-000001/i });
    const confirmButton = within(dialog).getByRole('button', { name: 'Void invoice' });
    expect(confirmButton.disabled).toBe(true);

    await user.type(within(dialog).getByLabelText('Reason for voiding'), 'Duplicate invoice');
    expect(confirmButton.disabled).toBe(false);
    await user.click(confirmButton);

    expect(await screen.findByRole('status')).toBeTruthy();
    const updatedRow = await screen.findByRole('row', { name: /INV-2026-000001/ });
    expect(within(updatedRow).getByText('void')).toBeTruthy();
    expect(within(updatedRow).queryByRole('button', { name: /void/i })).toBeNull();
    expect(voidPayload).toEqual({ reason: 'Duplicate invoice' });
    expect(authFetch.mock.calls.some(([url]) => url === '/api/accounting/ledger')).toBe(false);
  });

  it('previews VAT, submits an invoice without posting a payment, and downloads its PDF', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => 'blob:synthetic-invoice');
    const revokeObjectURL = vi.fn();
    class DownloadUrl extends URL {}
    DownloadUrl.createObjectURL = createObjectURL;
    DownloadUrl.revokeObjectURL = revokeObjectURL;
    vi.stubGlobal('URL', DownloadUrl);
    const downloadedNames = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() {
      downloadedNames.push(this.download);
    });

    let persistedInvoices = [];
    let issuedPayload;
    const authFetch = vi.fn(async (url, options = {}) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url === '/api/accounting/invoices' && options.method === 'POST') {
        issuedPayload = JSON.parse(options.body);
        persistedInvoices = [issuedInvoice];
        return jsonResponse({ invoice: issuedInvoice, message: 'Invoice issued. No payment or receipt was recorded.' });
      }
      if (url === '/api/accounting/invoices') return jsonResponse(persistedInvoices);
      if (url.endsWith('/pdf')) return { ok: true, blob: async () => new Blob(['synthetic invoice PDF']) };
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    await user.click(await screen.findByRole('button', { name: /new invoice/i }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Customer' }), customer.id);
    await user.type(screen.getByRole('textbox', { name: 'Line item description' }), 'Monthly service');
    await user.clear(screen.getByRole('spinbutton', { name: 'Line item quantity' }));
    await user.type(screen.getByRole('spinbutton', { name: 'Line item quantity' }), '2');
    await user.type(screen.getByRole('spinbutton', { name: 'Line item unit price in naira' }), '100');
    await user.type(screen.getByRole('textbox', { name: 'Notes / payment terms' }), 'Synthetic UI test only');

    expect(screen.getByText('₦215.00')).toBeTruthy();
    const invoiceDate = screen.getByLabelText('Invoice date').value;
    const dueDate = screen.getByLabelText('Due date').value;
    await user.click(screen.getByRole('button', { name: 'Issue & download PDF' }));

    expect(await screen.findByRole('status')).toBeTruthy();
    await waitFor(() => expect(downloadedNames).toEqual(['INV-2026-000001.pdf']));
    expect(issuedPayload).toEqual({
      customer_id: customer.id,
      invoice_date: invoiceDate,
      due_date: dueDate,
      vat_exempt: false,
      vat_exempt_reason: '',
      notes: 'Synthetic UI test only',
      items: [{ description: 'Monthly service', quantity: '2', unit_price_kobo: 10000 }]
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => window.setTimeout(resolve, 1100));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:synthetic-invoice');
    expect(authFetch.mock.calls.some(([url]) => url === '/api/accounting/ledger')).toBe(false);
    expect(authFetch.mock.calls.some(([url]) => url === '/api/accounting/invoices/INV-2026-000001/pdf')).toBe(true);
  });
});
