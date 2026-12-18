/**
 * Invoice Generator (UI test)
 *
 * Accounting surfaces: ledger entry, invoices, trends and the audit trail.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

    expect(await screen.findByText(/was voided\./)).toBeTruthy();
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
    // The customer is chosen with a search box, not a 335-option select: type
    // part of the name, then click the match.
    await user.type(screen.getByLabelText('Customer'), 'Synthetic Invoice');
    await user.click(screen.getByRole('button', { name: /Synthetic Invoice Customer/ }));
    await user.type(screen.getByRole('textbox', { name: 'Line item description' }), 'Monthly service');
    await user.clear(screen.getByRole('spinbutton', { name: 'Line item quantity' }));
    await user.type(screen.getByRole('spinbutton', { name: 'Line item quantity' }), '2');
    await user.type(screen.getByRole('spinbutton', { name: 'Line item unit price in naira' }), '100');
    await user.type(screen.getByRole('textbox', { name: 'Notes / payment terms' }), 'Synthetic UI test only');

    expect(screen.getByText('NGN 215.00')).toBeTruthy();
    const invoiceDate = screen.getByLabelText('Invoice date').value;
    const dueDate = screen.getByLabelText('Due date').value;
    await user.click(screen.getByRole('button', { name: 'Issue & download PDF' }));

    expect(await screen.findByText(/issued\. It was not posted as a payment or receipt\./)).toBeTruthy();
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

  it('reports a load failure and retries in place', async () => {
    let attempts = 0;
    const authFetch = vi.fn(async (url) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url === '/api/accounting/invoices') {
        attempts += 1;
        if (attempts === 1) return jsonResponse({ message: 'Synthetic invoice register outage.' }, false);
        return jsonResponse([issuedInvoice]);
      }
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    expect(await screen.findByText('Synthetic invoice register outage.')).toBeTruthy();
    // The fetch is abortable so leaving the panel cannot update state later.
    expect(authFetch).toHaveBeenCalledWith('/api/accounting/invoices', expect.objectContaining({ signal: expect.any(AbortSignal) }));

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('row', { name: /INV-2026-000001/ })).toBeTruthy();
    expect(screen.queryByText('Synthetic invoice register outage.')).toBeNull();
  });

  it('flags an issued invoice whose due date has passed and exports the register', async () => {
    const overdueInvoice = {
      ...issuedInvoice,
      id: 'INV-2026-000042',
      invoice_number: 'INV-2026-000042',
      invoice_date: '2026-01-05',
      due_date: '2026-01-19',
      status: 'issued'
    };
    const settledInvoice = {
      ...issuedInvoice,
      id: 'INV-2026-000043',
      invoice_number: 'INV-2026-000043',
      due_date: '2999-12-31'
    };
    const authFetch = vi.fn(async (url) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url === '/api/accounting/invoices') return jsonResponse([overdueInvoice, settledInvoice]);
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    const overdueRow = await screen.findByRole('row', { name: /INV-2026-000042/ });
    // Overdue is derived, so a past due date alone marks the row.
    expect(within(overdueRow).getByText(/overdue \d+d/)).toBeTruthy();
    const settledRow = screen.getByRole('row', { name: /INV-2026-000043/ });
    expect(within(settledRow).queryByText(/overdue/i)).toBeNull();

    // The summary card carries the same count the filter uses.
    expect(screen.getAllByText('Overdue').length).toBeGreaterThan(0);
    // 21500 kobo = NGN 215.00, rendered with the panel's naira formatter.
    expect(screen.getByText(/215\.00 past due/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Filter invoices by status'), { target: { value: 'overdue' } });
    expect(screen.getByRole('row', { name: /INV-2026-000042/ })).toBeTruthy();
    expect(screen.queryByRole('row', { name: /INV-2026-000043/ })).toBeNull();

    let csv = '';
    const RealBlob = globalThis.Blob;
    globalThis.Blob = class extends RealBlob {
      constructor(parts, options) {
        super(parts, options);
        csv = parts.join('');
      }
    };
    const realCreateObjectUrl = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:synthetic-register';
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Export register (1 rows)' }));
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = realCreateObjectUrl;
      globalThis.Blob = RealBlob;
    }

    // The export follows the filter, so only the overdue invoice is included.
    expect(csv).toContain('INV-2026-000042');
    expect(csv).not.toContain('INV-2026-000043');
    expect(csv).toContain('Overdue');
  });
});

describe('invoice settlement', () => {
  const partPaid = {
    ...issuedInvoice,
    amount_paid_kobo: 5000,
    outstanding_kobo: 16500,
    settlement_status: 'part_paid'
  };

  it('shows what is still owed on each invoice and offers to record the rest', async () => {
    const authFetch = vi.fn(async (url) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url === '/api/accounting/invoices') return jsonResponse([partPaid]);
      if (url.endsWith('/payments')) return jsonResponse({ payments: [{ id: 'pay-1', amount_kobo: 5000, paid_on: '2026-11-20', method: 'Transfer' }] });
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    // The balance column carries the outstanding figure, not the invoice total.
    expect(await screen.findByText('part paid')).toBeTruthy();
    // The same figure appears in the KPI tile and the row; both must be right.
    expect(screen.getAllByText('NGN 165.00').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('NGN 50.00 paid')).toBeTruthy();
    expect(screen.getByRole('button', { name: /payment/i })).toBeTruthy();
  });

  it('pre-fills the outstanding amount and posts the payment, then reloads', async () => {
    const user = userEvent.setup();
    let invoices = [issuedInvoice];
    let posted;
    const authFetch = vi.fn(async (url, options = {}) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url.endsWith('/payments') && options.method === 'POST') {
        posted = JSON.parse(options.body);
        invoices = [{ ...issuedInvoice, amount_paid_kobo: 21500, outstanding_kobo: 0, settlement_status: 'paid' }];
        return jsonResponse({ message: 'INV-2026-000001 is now paid in full.', settlement_status: 'paid' }, true);
      }
      if (url.endsWith('/payments')) return jsonResponse({ payments: [] });
      if (url === '/api/accounting/invoices') return jsonResponse(invoices);
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    await user.click(await screen.findByRole('button', { name: /payment/i }));
    const dialog = await screen.findByRole('dialog', { name: /record payment/i });
    const amount = within(dialog).getByLabelText(/amount received/i);
    // The dialog opens pre-filled with the full outstanding balance.
    expect(amount.value).toBe('215.00');

    fireEvent.change(within(dialog).getByLabelText(/reference/i), { target: { value: 'TRF-9001' } });
    await user.click(within(dialog).getByRole('button', { name: /^record payment$/i }));

    await waitFor(() => expect(posted).toBeTruthy());
    expect(posted.amount).toBe('215.00');
    expect(posted.reference).toBe('TRF-9001');
    expect(await screen.findByText('INV-2026-000001 is now paid in full.')).toBeTruthy();
  });

  it('reverses a received payment after typing a reason, never through a native prompt', async () => {
    const user = userEvent.setup();
    let deleted;
    const authFetch = vi.fn(async (url, options = {}) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url.endsWith('/payments/pay-1') && options.method === 'DELETE') {
        deleted = { url, body: JSON.parse(options.body) };
        return jsonResponse({ message: 'The payment was reversed.', amount_paid_kobo: 0 });
      }
      if (url.endsWith('/payments')) return jsonResponse({ payments: [{ id: 'pay-1', amount_kobo: 5000, paid_on: '2026-11-20', method: 'Transfer' }] });
      if (url === '/api/accounting/invoices') return jsonResponse([partPaid]);
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    await user.click(await screen.findByRole('button', { name: /payment/i }));
    const dialog = await screen.findByRole('dialog', { name: /record payment/i });
    // Opening the dialog fetches the payment list before the rows render.
    await within(dialog).findByRole('button', { name: /Reverse the NGN 50\.00 payment dated 2026-11-20/ });
    await user.click(within(dialog).getByRole('button', { name: /Reverse the NGN 50\.00 payment dated 2026-11-20/ }));

    const reason = within(dialog).getByLabelText(/why is this payment being reversed/i);
    expect(reason).toBeTruthy();
    await user.type(reason, 'Duplicate recording');
    await user.click(within(dialog).getByRole('button', { name: /confirm reversal/i }));

    await waitFor(() => expect(deleted).toBeTruthy());
    expect(deleted.body.reason).toBe('Duplicate recording');
    expect(deleted.url).toContain('/payments/pay-1');
    // The row list re-renders without the reversed payment once the server confirms.
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: /Reverse the NGN 50\.00 payment/ })).toBeNull());
  });

  it('focuses the first amount field on open and restores focus to the payment button on Escape', async () => {
    const user = userEvent.setup();
    const authFetch = vi.fn(async (url) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url.endsWith('/payments')) return jsonResponse({ payments: [] });
      if (url === '/api/accounting/invoices') return jsonResponse([issuedInvoice]);
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    const paymentButton = await screen.findByRole('button', { name: /payment/i });
    await user.click(paymentButton);
    const dialog = await screen.findByRole('dialog', { name: /record payment/i });
    const amount = within(dialog).getByLabelText(/amount received/i);
    await waitFor(() => expect(document.activeElement).toBe(amount));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /record payment/i })).toBeNull());
    expect(document.activeElement).toBe(paymentButton);
  });

  it('keeps the dialog open with the server message when a payment is refused', async () => {
    const user = userEvent.setup();
    const authFetch = vi.fn(async (url, options = {}) => {
      if (url === '/api/crm/customers') return jsonResponse([customer]);
      if (url.endsWith('/payments') && options.method === 'POST') {
        return jsonResponse({ message: 'The payment is more than the outstanding balance on this invoice.' }, false);
      }
      if (url.endsWith('/payments')) return jsonResponse({ payments: [] });
      if (url === '/api/accounting/invoices') return jsonResponse([issuedInvoice]);
      return jsonResponse({ message: 'Unexpected request' }, false);
    });
    renderInvoiceGenerator({ authFetch });

    await user.click(await screen.findByRole('button', { name: /payment/i }));
    const dialog = await screen.findByRole('dialog', { name: /record payment/i });
    await user.click(within(dialog).getByRole('button', { name: /^record payment$/i }));

    expect(await screen.findByRole('alert')).toHaveProperty('textContent',
      'The payment is more than the outstanding balance on this invoice.');
    // Still open: the operator must be able to correct the figure, not start over.
    expect(screen.getByRole('dialog', { name: /record payment/i })).toBeTruthy();
  });
});
