/**
 * Invoice Generator
 *
 * Accounting surfaces: ledger entry, invoices, trends and the audit trail.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEscapeToClose } from '../../hooks/useEscapeToClose.js';
import { Ban, Download, FilePlus2, FileText, LoaderCircle, Plus, Trash2, Undo2, Wallet, X } from 'lucide-react';
import { getBusinessIsoDate } from '../../utils/billingDates.js';
import CsvExportButton from '../CsvExportButton.jsx';
import { formatKoboAmount } from '../../utils/money.js';

const FINANCE_ROLES = ['Accounting', 'Admin', 'Management', 'GM', 'Dev'];

// A standalone invoice has no payment record attached (posting one is a
// separate workflow), so "overdue" can only mean: still issued, and the due
// date has passed. Voided invoices are never overdue.
function overdueDays(invoice, today) {
  if (invoice.status !== 'issued' || !invoice.due_date) return 0;
  // The API computes this against the business date; the local fallback keeps
  // older servers and optimistic rows consistent.
  const fromServer = Number(invoice.days_overdue);
  if (Number.isFinite(fromServer) && fromServer > 0) return fromServer;
  if (String(invoice.due_date).slice(0, 10) >= today) return 0;
  return Math.max(1, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${String(invoice.due_date).slice(0, 10)}T00:00:00Z`)) / 86400000));
}

function isOverdue(invoice, today) {
  return overdueDays(invoice, today) > 0;
}

function dateString(date = new Date()) {
  return getBusinessIsoDate(date);
}

function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function moneyFromKobo(amountKobo) {
  return formatKoboAmount(amountKobo);
}

// Line-item keys only need to be stable per render cycle; a counter keeps two
// rows added in the same millisecond distinct without a random draw.
let nextLineKey = 1;
function newLine() {
  return { key: `line-${nextLineKey++}`, description: '', quantity: '1', unitPrice: '' };
}

function blankInvoiceForm() {
  const today = dateString();
  return {
    customerId: '',
    invoiceDate: today,
    dueDate: addDays(today, 14),
    vatExempt: false,
    vatExemptReason: '',
    notes: '',
    items: [newLine()]
  };
}

function previewLineSubtotal(item) {
  const quantity = Number(item.quantity);
  const unitPriceKobo = Math.round(Number(item.unitPrice) * 100);
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPriceKobo) || unitPriceKobo < 0) return 0;
  return Math.round(Math.round(quantity * 1000) * unitPriceKobo / 1000);
}

export default function InvoiceGenerator({ authFetch, hasRole }) {
  const canManage = Boolean(hasRole?.(FINANCE_ROLES));
  const [customers, setCustomers] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  /** Free-text customer finder. 300+ accounts in a <select> is unusable. */
  const [customerQuery, setCustomerQuery] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(blankInvoiceForm);
  const [saving, setSaving] = useState(false);
  const [downloadingId, setDownloadingId] = useState('');
  const [voidTarget, setVoidTarget] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);
  /**
   * Settlement state.
   *
   * `paymentTarget` is the invoice the operator is recording money against;
   * `paymentTargetPayments` caches what has already been received so the dialog
   * can show the running balance and offer a reversal without a second fetch.
   */
  const [paymentTarget, setPaymentTarget] = useState(null);
  const [paymentTargetPayments, setPaymentTargetPayments] = useState([]);
  const [paymentForm, setPaymentForm] = useState({ amount: '', paid_on: '', method: 'Transfer', reference: '', note: '' });
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentError, setPaymentError] = useState('');
  const [reversingId, setReversingId] = useState('');
  // Inline reversal state. A native window.prompt is both inaccessible and
  // jarring, so the reason is typed into the list row instead.
  const [reversalFor, setReversalFor] = useState(null);
  const [reversalReason, setReversalReason] = useState('');
  // Escape closes the newest invoice dialog; saves in flight keep theirs open.
  // Passing a containerRef makes the dialog focus its first editable control on
  // open, so the operator lands in the form they came to fill out.
  const voidDialogRef = useRef(null);
  const paymentDialogRef = useRef(null);
  useEscapeToClose(Boolean(voidTarget), () => setVoidTarget(null), { enabled: !voiding, containerRef: voidDialogRef });
  useEscapeToClose(Boolean(paymentTarget), () => setPaymentTarget(null), { enabled: !paymentSaving, containerRef: paymentDialogRef });
  useEscapeToClose(formOpen, () => setFormOpen(false), { enabled: !saving });

  // Both requests share one signal so closing the tab or unmounting the panel
  // cannot leave a state update behind; a failure is retryable in place.
  const loadData = useCallback(async (signal) => {
    setLoading(true);
    setLoadError('');
    try {
      const [customerResponse, invoiceResponse] = await Promise.all([
        authFetch('/api/crm/customers', signal ? { signal } : undefined),
        authFetch('/api/accounting/invoices', signal ? { signal } : undefined)
      ]);
      const [customerData, invoiceData] = await Promise.all([
        customerResponse.json().catch(() => []),
        invoiceResponse.json().catch(() => [])
      ]);
      if (signal?.aborted) return;
      if (!customerResponse.ok) throw new Error(customerData.message || 'Customers could not be loaded.');
      if (!invoiceResponse.ok) throw new Error(invoiceData.message || 'Invoices could not be loaded.');
      setCustomers(Array.isArray(customerData) ? customerData : []);
      setInvoices(Array.isArray(invoiceData) ? invoiceData : []);
    } catch (error) {
      if (signal?.aborted) return;
      setLoadError(error.message || 'Invoices could not be loaded.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  // "Today" is recomputed on render; the register is short-lived enough that a
  // page left open across midnight simply refreshes on the next interaction.
  const today = dateString();

  const filteredInvoices = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();
    return invoices.filter((invoice) => {
      const matchesSearch = !normalizedSearch
        || String(invoice.invoice_number || '').toLowerCase().includes(normalizedSearch)
        || String(invoice.customer_name || '').toLowerCase().includes(normalizedSearch);
      // Settlement states (unpaid / part paid / paid) are derived from the
      // money, not stored, so they are matched against the derived value rather
      // than `invoice.status`, which only ever says issued or void.
      const settlement = invoice.settlement_status
        || (Number(invoice.amount_paid_kobo || 0) <= 0
          ? 'unpaid'
          : Number(invoice.amount_paid_kobo || 0) >= Number(invoice.total_kobo || 0) ? 'paid' : 'part_paid');
      const matchesStatus = statusFilter === 'all'
        || (statusFilter === 'overdue' ? isOverdue(invoice, today) : settlement === statusFilter || invoice.status === statusFilter);
      return matchesSearch && matchesStatus;
    });
  }, [invoices, search, statusFilter, today]);

  // Search customers by the things accounting actually holds: name, Voix
  // number, email. Enterprise accounts are the long names, so substring search
  // matters more than a prefix match. Capped, because rendering 300 options in
  // a list on a phone is slower than typing.
  const matchedCustomers = useMemo(() => {
    const needle = customerQuery.trim().toLowerCase();
    if (!needle) return customers.slice(0, 40);
    return customers
      // NOC-scoped accounts only get id/voix_no/name, so a missing field must
      // not throw a finder that is otherwise perfectly usable.
      .filter((customer) => [customer.name, customer.voix_no, customer.email, customer.customer_type]
        .some((field) => String(field || '').toLowerCase().includes(needle)))
      .slice(0, 40);
  }, [customers, customerQuery]);

  const selectedCustomer = useMemo(
    () => customers.find((customer) => customer.id === form.customerId) || null,
    [customers, form.customerId]
  );

  const preview = useMemo(() => {
    const subtotalKobo = form.items.reduce((total, item) => total + previewLineSubtotal(item), 0);
    const vatKobo = form.vatExempt ? 0 : Math.round(subtotalKobo * 750 / 10000);
    return { subtotalKobo, vatKobo, totalKobo: subtotalKobo + vatKobo };
  }, [form.items, form.vatExempt]);

  const setLine = (key, field, value) => {
    setForm((current) => ({
      ...current,
      items: current.items.map((item) => item.key === key ? { ...item, [field]: value } : item)
    }));
  };

  const downloadInvoice = async (invoice) => {
    setDownloadingId(invoice.id);
    setActionError('');
    try {
      const response = await authFetch(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/pdf`);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.message || 'Invoice PDF could not be downloaded.');
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `${invoice.invoice_number}${invoice.status === 'void' ? '-VOID' : ''}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      setActionError(error.message || 'Invoice PDF could not be downloaded.');
    } finally {
      setDownloadingId('');
    }
  };

  const createInvoice = async (event) => {
    event.preventDefault();
    setActionError('');
    setNotice('');
    if (!form.customerId) {
      setActionError('Select a customer before issuing the invoice.');
      return;
    }
    if (form.dueDate < form.invoiceDate) {
      setActionError('The due date cannot be before the invoice date.');
      return;
    }
    if (form.vatExempt && form.vatExemptReason.trim().length < 3) {
      setActionError('Enter the reason for VAT exemption.');
      return;
    }
    const items = form.items.map((item) => ({
      description: item.description.trim(),
      quantity: item.quantity,
      unit_price_kobo: Math.round(Number(item.unitPrice) * 100)
    }));
    if (items.some((item) => !item.description || !Number.isSafeInteger(item.unit_price_kobo) || item.unit_price_kobo < 0)) {
      setActionError('Complete each line description and enter a valid unit price.');
      return;
    }

    setSaving(true);
    try {
      const response = await authFetch('/api/accounting/invoices', {
        method: 'POST',
        body: JSON.stringify({
          customer_id: form.customerId,
          invoice_date: form.invoiceDate,
          due_date: form.dueDate,
          vat_exempt: form.vatExempt,
          vat_exempt_reason: form.vatExempt ? form.vatExemptReason.trim() : '',
          notes: form.notes.trim(),
          items
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Invoice could not be issued.');
      setFormOpen(false);
      setCustomerQuery('');
      setForm(blankInvoiceForm());
      setNotice(`${data.invoice.invoice_number} issued. It was not posted as a payment or receipt.`);
      await loadData();
      await downloadInvoice(data.invoice);
    } catch (error) {
      setActionError(error.message || 'Invoice could not be issued.');
    } finally {
      setSaving(false);
    }
  };

  const voidInvoice = async (event) => {
    event.preventDefault();
    if (!voidTarget) return;
    setActionError('');
    setVoiding(true);
    try {
      const response = await authFetch(`/api/accounting/invoices/${encodeURIComponent(voidTarget.id)}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason.trim() })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Invoice could not be voided.');
      setNotice(data.message || `${voidTarget.invoice_number} was voided.`);
      setVoidTarget(null);
      setVoidReason('');
      await loadData();
    } catch (error) {
      setActionError(error.message || 'Invoice could not be voided.');
    } finally {
      setVoiding(false);
    }
  };

  /**
   * Open the record-payment dialog for one invoice.
   *
   * The dialog pre-fills the full outstanding amount because that is what
   * happens most of the time — an operator recording a bank transfer that
   * settles the invoice should not have to retype the figure and risk a typo.
   */
  const openPaymentDialog = async (invoice) => {
    setActionError('');
    setPaymentError('');
    setPaymentTarget(invoice);
    setPaymentTargetPayments([]);
    setPaymentForm({
      amount: (outstandingOf(invoice) / 100).toFixed(2),
      paid_on: today,
      method: 'Transfer',
      reference: '',
      note: ''
    });
    try {
      const response = await authFetch(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/payments`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return;
      setPaymentTargetPayments(Array.isArray(data.payments) ? data.payments : []);
    } catch {
      // The list is a convenience; recording a payment must still work offline
      // of it, so a failed lookup is silent here.
    }
  };

  const recordPayment = async (event) => {
    event.preventDefault();
    if (!paymentTarget) return;
    setPaymentError('');
    setPaymentSaving(true);
    try {
      const response = await authFetch(`/api/accounting/invoices/${encodeURIComponent(paymentTarget.id)}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amount: paymentForm.amount,
          paid_on: paymentForm.paid_on || today,
          method: paymentForm.method,
          reference: paymentForm.reference,
          note: paymentForm.note
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'The payment could not be recorded.');
      setNotice(data.message || 'Payment recorded.');
      setPaymentTarget(null);
      setPaymentTargetPayments([]);
      await loadData();
    } catch (error) {
      setPaymentError(error.message || 'The payment could not be recorded.');
    } finally {
      setPaymentSaving(false);
    }
  };

  /**
   * Reverse a payment. A reversal always needs a reason: it is the only record
   * of why money disappeared from an invoice, and a silent delete destroys the
   * audit trail that makes the ledger defensible. The reason is typed into the
   * list row before the reversal runs, never through a native prompt.
   */
  const reversePayment = async (payment, reason) => {
    if (!paymentTarget) return;
    setPaymentError('');
    setReversingId(payment.id);
    try {
      const response = await authFetch(
        `/api/accounting/invoices/${encodeURIComponent(paymentTarget.id)}/payments/${encodeURIComponent(payment.id)}`,
        { method: 'DELETE', body: JSON.stringify({ reason: reason.trim() }) }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'The payment could not be reversed.');
      setNotice('The payment was reversed.');
      setPaymentTargetPayments((current) => current.filter((entry) => entry.id !== payment.id));
      setReversalFor(null);
      setReversalReason('');
      await loadData();
      // Refresh the dialog's own invoice copy so the pre-filled amount matches
      // the new balance instead of the one the operator already settled.
      setPaymentTarget((current) => (current
        ? { ...current, amount_paid_kobo: data.amount_paid_kobo, outstanding_kobo: Math.max(0, Number(current.total_kobo || 0) - Number(data.amount_paid_kobo || 0)) }
        : current));
      setPaymentForm((current) => ({ ...current, amount: (Math.max(0, Number(paymentTarget.total_kobo || 0) - Number(data.amount_paid_kobo || 0)) / 100).toFixed(2) }));
    } catch (error) {
      setPaymentError(error.message || 'The payment could not be reversed.');
    } finally {
      setReversingId('');
    }
  };

  const startReversal = (payment) => {
    setPaymentError('');
    setReversalReason('');
    setReversalFor(payment);
  };

  const issuedCount = invoices.filter((invoice) => invoice.status === 'issued').length;
  const voidCount = invoices.filter((invoice) => invoice.status === 'void').length;
  const overdueInvoices = invoices.filter((invoice) => isOverdue(invoice, today));
  // Money still owed across issued invoices. The API sends `outstanding_kobo`;
  // older payloads only carry `total_kobo`, and a payment already recorded by
  // hand must not be counted twice, so fall back to total minus paid.
  const outstandingOf = (invoice) => (invoice.outstanding_kobo !== undefined
    ? Number(invoice.outstanding_kobo || 0)
    : Math.max(0, Number(invoice.total_kobo || 0) - Number(invoice.amount_paid_kobo || 0)));
  const openInvoices = invoices.filter((invoice) => invoice.status === 'issued' && outstandingOf(invoice) > 0);
  const outstandingTotalKobo = openInvoices.reduce((total, invoice) => total + outstandingOf(invoice), 0);
  const paidTotalKobo = invoices
    .filter((invoice) => invoice.status === 'issued')
    .reduce((total, invoice) => total + Number(invoice.amount_paid_kobo || 0), 0);

  return (
    <section className="space-y-5" aria-labelledby="invoice-generator-title">
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-voix-700">Standalone billing</p>
          <h2 id="invoice-generator-title" className="mt-1 text-xl font-black text-slate-950">Invoice generator</h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">Issue and download itemized invoices, then record the money received against them. A recorded payment reduces the customer's account balance and the invoice's outstanding amount, and every payment and reversal is written to the audit trail.</p>
        </div>
        {canManage && (
          <button type="button" onClick={() => { setActionError(''); setForm(blankInvoiceForm()); setFormOpen(true); }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-voix-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-voix-800">
            <FilePlus2 className="h-4 w-4" /> New invoice
          </button>
        )}
      </div>

      {loadError && (
        <div role="alert" className="flex flex-col gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-900 sm:flex-row sm:items-center sm:justify-between">
          <span>{loadError}</span>
          <button type="button" onClick={() => void loadData()} className="self-start rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-bold text-rose-900 hover:bg-rose-100">Try again</button>
        </div>
      )}
      {actionError && !formOpen && !voidTarget && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{actionError}</p>}
      {notice && !formOpen && !voidTarget && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">{notice}</p>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className={`col-span-2 rounded-xl border p-4 sm:col-span-1 ${outstandingTotalKobo > 0 ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-white'}`}>
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Outstanding</p>
          <p className={`mt-1 text-xl font-black sm:text-2xl ${outstandingTotalKobo > 0 ? 'text-amber-900' : 'text-slate-950'}`}>{moneyFromKobo(outstandingTotalKobo)}</p>
          <p className="mt-0.5 text-[11px] font-semibold text-slate-600">
            {paidTotalKobo > 0 ? `${moneyFromKobo(paidTotalKobo)} received so far` : 'No payments received yet'}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Issued</p>
          <p className="mt-1 text-2xl font-black text-slate-950">{issuedCount}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Voided</p>
          <p className="mt-1 text-2xl font-black text-slate-950">{voidCount}</p>
        </div>
        <div className={`col-span-2 rounded-xl border p-4 sm:col-span-1 ${overdueInvoices.length ? 'border-rose-200 bg-rose-50' : 'border-slate-200 bg-white'}`}>
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Overdue</p>
          <p className={`mt-1 text-2xl font-black ${overdueInvoices.length ? 'text-rose-800' : 'text-slate-950'}`}>{overdueInvoices.length}</p>
          <p className="mt-0.5 text-[11px] font-semibold text-slate-600">
            {overdueInvoices.length
              ? `${moneyFromKobo(overdueInvoices.reduce((total, invoice) => total + Number(invoice.total_kobo || 0), 0))} past due`
              : 'All issued invoices are within terms'}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input aria-label="Search invoices" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search invoice or customer" className="min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-900 placeholder:text-slate-500 sm:w-72" />
          <select aria-label="Filter invoices by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900">
            <option value="all">All statuses</option>
            <option value="issued">Issued</option>
            <option value="overdue">Overdue</option>
            <option value="unpaid">Unpaid</option>
            <option value="part_paid">Part paid</option>
            <option value="paid">Paid</option>
            <option value="void">Void</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" aria-live="polite" className="text-xs text-slate-600">{filteredInvoices.length} invoice{filteredInvoices.length === 1 ? '' : 's'}</p>
          <CsvExportButton
            filename={`invoice-register-${today}`}
            label="Export register"
            rows={filteredInvoices}
            columns={[
              { label: 'Invoice', key: 'invoice_number' },
              { label: 'Customer', key: 'customer_name' },
              { label: 'Invoice date', key: 'invoice_date' },
              { label: 'Due date', key: 'due_date' },
              { label: 'Subtotal (NGN)', value: (invoice) => (Number(invoice.subtotal_kobo || 0) / 100).toFixed(2) },
              { label: 'VAT (NGN)', value: (invoice) => (Number(invoice.vat_kobo || 0) / 100).toFixed(2) },
              { label: 'Total (NGN)', value: (invoice) => (Number(invoice.total_kobo || 0) / 100).toFixed(2) },
              { label: 'Paid (NGN)', value: (invoice) => (Number(invoice.amount_paid_kobo || 0) / 100).toFixed(2) },
              { label: 'Outstanding (NGN)', value: (invoice) => (outstandingOf(invoice) / 100).toFixed(2) },
              { label: 'Settlement', value: (invoice) => invoice.settlement_status || (outstandingOf(invoice) > 0 ? 'unpaid' : 'paid') },
              { label: 'Status', key: 'status' },
              { label: 'Overdue', value: (invoice) => (isOverdue(invoice, today) ? 'Yes' : 'No') },
              { label: 'Days overdue', value: (invoice) => overdueDays(invoice, today) }
            ]}
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        {loading ? (
          <div className="flex items-center gap-2 p-6 text-sm font-semibold text-slate-600"><LoaderCircle className="h-4 w-4 animate-spin" /> Loading invoices…</div>
        ) : filteredInvoices.length === 0 ? (
          <div className="p-8 text-center">
            <FileText className="mx-auto h-8 w-8 text-slate-400" />
            <p className="mt-2 font-bold text-slate-900">No invoices found</p>
            <p className="mt-1 text-sm text-slate-600">Create a standalone invoice when you are ready to bill a customer.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="erp-readable-table w-full min-w-[1040px] text-left text-sm">
              <thead className="bg-slate-900 text-white">
                <tr>
                  <th className="p-3 font-bold">Invoice</th>
                  <th className="p-3 font-bold">Customer</th>
                  <th className="p-3 font-bold">Issued</th>
                  <th className="p-3 font-bold">Due</th>
                  <th className="p-3 text-right font-bold">Subtotal</th>
                  <th className="p-3 text-right font-bold">VAT</th>
                  <th className="p-3 text-right font-bold">Total</th>
                  <th className="p-3 text-right font-bold">Balance</th>
                  <th className="p-3 font-bold">Status</th>
                  <th className="p-3 text-right font-bold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredInvoices.map((invoice) => (
                  <tr key={invoice.id} className="text-slate-800 hover:bg-slate-50">
                    <td className="p-3 font-mono font-bold text-voix-800">{invoice.invoice_number}</td>
                    <td className="p-3 font-semibold text-slate-950">{invoice.customer_name}</td>
                    <td className="p-3 whitespace-nowrap">{invoice.invoice_date}</td>
                    <td className="p-3 whitespace-nowrap">{invoice.due_date}</td>
                    <td className="p-3 text-right font-mono">{moneyFromKobo(invoice.subtotal_kobo)}</td>
                    <td className="p-3 text-right font-mono">{moneyFromKobo(invoice.vat_kobo)}</td>
                    <td className="p-3 text-right font-mono font-bold text-slate-950">{moneyFromKobo(invoice.total_kobo)}</td>
                    <td className="p-3 text-right font-mono">
                      {invoice.status === 'void'
                        ? <span className="text-slate-400">—</span>
                        : (
                          <>
                            <span className={outstandingOf(invoice) > 0 ? 'font-bold text-amber-900' : 'font-bold text-emerald-800'}>
                              {moneyFromKobo(outstandingOf(invoice))}
                            </span>
                            {Number(invoice.amount_paid_kobo || 0) > 0 && (
                              <p className="mt-0.5 text-[10px] font-normal text-slate-500">{moneyFromKobo(invoice.amount_paid_kobo)} paid</p>
                            )}
                          </>
                        )}
                    </td>
                    <td className="p-3">
                      {/* Overdue is a derived state, not a stored status: the
                          invoice is still issued, the due date has just passed.
                          Both chips stay on one line so the row height is stable. */}
                      <div className="flex flex-wrap items-center gap-1 whitespace-nowrap">
                        <span className={`rounded-full px-2 py-1 text-xs font-bold ${invoice.status === 'void' ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-900'}`}>{invoice.status}</span>
                        {invoice.status === 'issued' && outstandingOf(invoice) <= 0 && (
                          <span className="rounded-full bg-emerald-600 px-2 py-1 text-xs font-bold text-white">paid</span>
                        )}
                        {invoice.status === 'issued' && outstandingOf(invoice) > 0 && Number(invoice.amount_paid_kobo || 0) > 0 && (
                          <span className="rounded-full bg-sky-100 px-2 py-1 text-xs font-bold text-sky-900">part paid</span>
                        )}
                        {isOverdue(invoice, today) && (
                          <span className="rounded-full bg-rose-100 px-2 py-1 text-xs font-bold text-rose-900">
                            overdue {overdueDays(invoice, today)}d
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-3">
                      <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => downloadInvoice(invoice)} disabled={downloadingId === invoice.id} className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50">
                          {downloadingId === invoice.id ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                          PDF
                        </button>
                        {canManage && invoice.status === 'issued' && outstandingOf(invoice) > 0 && (
                          <button
                            type="button"
                            onClick={() => void openPaymentDialog(invoice)}
                            title="Record money received against this invoice"
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                          >
                            <Wallet className="h-3.5 w-3.5" /> Payment
                          </button>
                        )}
                        {canManage && invoice.status === 'issued' && <button type="button" onClick={() => { setVoidTarget(invoice); setVoidReason(''); setActionError(''); }} className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2.5 text-xs font-bold text-rose-800 hover:bg-rose-100"><Ban className="h-3.5 w-3.5" /> Void</button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {formOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-slate-950/70 p-3" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="new-invoice-title" className="my-auto w-full max-w-4xl rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-5">
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-voix-700">New billing document</p>
                <h3 id="new-invoice-title" className="mt-1 text-lg font-black text-slate-950">Issue an invoice</h3>
                <p className="mt-1 text-sm text-slate-600">Issuing assigns a permanent number and prepares a PDF. This does not record payment.</p>
              </div>
              <button type="button" onClick={() => setFormOpen(false)} disabled={saving} aria-label="Close invoice form" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"><X className="h-5 w-5" /></button>
            </div>
            {actionError && <p role="alert" className="mx-5 mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{actionError}</p>}
            <form onSubmit={createInvoice} className="max-h-[75vh] space-y-5 overflow-y-auto p-5">
              {customers.length === 0 ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Create a customer profile before issuing an invoice.</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="block text-sm font-semibold text-slate-800 sm:col-span-1">
                    <label htmlFor="invoice-customer-search">Customer</label>
                    {selectedCustomer ? (
                      <div className="mt-1.5 rounded-lg border border-slate-300 bg-slate-50 p-2.5">
                        <p className="truncate text-sm font-bold text-slate-950" title={selectedCustomer.name}>{selectedCustomer.name}</p>
                        <p className="mt-0.5 truncate text-xs font-semibold text-slate-600">
                          {[selectedCustomer.voix_no, selectedCustomer.customer_type, selectedCustomer.service_plan].filter(Boolean).join(' · ') || 'No Voix number recorded'}
                        </p>
                        <button
                          type="button"
                          onClick={() => setForm((current) => ({ ...current, customerId: '' }))}
                          className="mt-1.5 text-xs font-bold text-voix-700 underline hover:text-voix-800"
                        >
                          Change customer
                        </button>
                      </div>
                    ) : (
                      <>
                        <input
                          id="invoice-customer-search"
                          type="search"
                          autoComplete="off"
                          value={customerQuery}
                          onChange={(event) => setCustomerQuery(event.target.value)}
                          placeholder="Search name, Voix no. or email"
                          aria-describedby="invoice-customer-hint"
                          className="mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-normal text-slate-950 placeholder:text-slate-500"
                        />
                        <p id="invoice-customer-hint" className="mt-1 text-xs font-normal text-slate-500">
                          {customerQuery.trim()
                            ? `${matchedCustomers.length} of ${customers.length} accounts match`
                            : `Showing the first ${matchedCustomers.length} of ${customers.length} accounts — type to narrow`}
                        </p>
                        <ul aria-label="Matching customers" className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                          {matchedCustomers.map((customer) => (
                            <li key={customer.id}>
                              <button
                                type="button"
                                // The hidden input below keeps the form's `required` rule honest.
                                onClick={() => setForm((current) => ({ ...current, customerId: customer.id }))}
                                className="flex w-full items-baseline justify-between gap-2 px-2.5 py-2 text-left text-sm font-normal text-slate-900 hover:bg-voix-50 focus:bg-voix-50 focus:outline-none"
                              >
                                <span className="truncate font-semibold" title={customer.name}>{customer.name}</span>
                                <span className="shrink-0 font-mono text-[11px] text-slate-500">{customer.voix_no || '—'}</span>
                              </button>
                            </li>
                          ))}
                          {matchedCustomers.length === 0 && (
                            <li className="px-2.5 py-2 text-xs font-normal text-slate-600">
                              No account matches “{customerQuery.trim()}”. Clear the search or create the customer first.
                            </li>
                          )}
                        </ul>
                      </>
                    )}
                    <input type="hidden" required value={form.customerId} readOnly aria-label="Selected customer" />
                  </div>
                  <label className="block text-sm font-semibold text-slate-800">
                    Invoice date
                    <input required type="date" value={form.invoiceDate} onChange={(event) => setForm((current) => ({ ...current, invoiceDate: event.target.value, dueDate: current.dueDate < event.target.value ? event.target.value : current.dueDate }))} className="mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-950" />
                  </label>
                  <label className="block text-sm font-semibold text-slate-800">
                    Due date
                    <input required type="date" min={form.invoiceDate} value={form.dueDate} onChange={(event) => setForm((current) => ({ ...current, dueDate: event.target.value }))} className="mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-950" />
                  </label>
                </div>
              )}

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="erp-readable-table w-full min-w-[720px] text-left text-sm">
                  <thead className="bg-slate-50 text-slate-700">
                    <tr><th className="p-3 font-bold">Description</th><th className="p-3 font-bold">Quantity</th><th className="p-3 font-bold">Unit price (NGN)</th><th className="p-3 text-right font-bold">Line total</th><th className="p-3 text-right font-bold">Remove</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {form.items.map((item) => (
                      <tr key={item.key}>
                        <td className="p-2"><input required maxLength={240} aria-label="Line item description" value={item.description} onChange={(event) => setLine(item.key, 'description', event.target.value)} placeholder="Service or product" className="min-h-10 w-full rounded-md border border-slate-300 px-2.5 text-sm text-slate-950 placeholder:text-slate-500" /></td>
                        <td className="p-2"><input required type="number" min="0.001" max="1000000" step="0.001" aria-label="Line item quantity" value={item.quantity} onChange={(event) => setLine(item.key, 'quantity', event.target.value)} className="min-h-10 w-28 rounded-md border border-slate-300 px-2.5 text-sm text-slate-950" /></td>
                        <td className="p-2"><input required type="number" min="0" step="0.01" aria-label="Line item unit price in naira" value={item.unitPrice} onChange={(event) => setLine(item.key, 'unitPrice', event.target.value)} placeholder="0.00" className="min-h-10 w-36 rounded-md border border-slate-300 px-2.5 text-right font-mono text-sm text-slate-950 placeholder:text-slate-500" /></td>
                        <td className="p-2 text-right font-mono font-bold text-slate-950">{moneyFromKobo(previewLineSubtotal(item))}</td>
                        <td className="p-2 text-right"><button type="button" onClick={() => setForm((current) => ({ ...current, items: current.items.filter((line) => line.key !== item.key) }))} disabled={form.items.length === 1} aria-label="Remove line item" className="rounded-md p-2 text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:text-slate-400"><Trash2 className="h-4 w-4" /></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button type="button" onClick={() => setForm((current) => ({ ...current, items: [...current.items, newLine()] }))} disabled={form.items.length >= 25} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"><Plus className="h-4 w-4" /> Add line item</button>

              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
                <div className="space-y-3">
                  <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                    <input type="checkbox" checked={form.vatExempt} onChange={(event) => setForm((current) => ({ ...current, vatExempt: event.target.checked }))} className="mt-0.5 accent-amber-700" />
                    <span><strong>VAT exempt</strong><span className="block text-xs">Use only when the invoice is legally exempt; the standard rate is 7.5%.</span></span>
                  </label>
                  {form.vatExempt && <label className="block text-sm font-semibold text-slate-800">Exemption reason<input required maxLength={250} value={form.vatExemptReason} onChange={(event) => setForm((current) => ({ ...current, vatExemptReason: event.target.value }))} className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-950" /></label>}
                  <label className="block text-sm font-semibold text-slate-800">Notes / payment terms<textarea rows={3} maxLength={1000} value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} placeholder="Optional invoice notes or payment terms" className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-950 placeholder:text-slate-500" /></label>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <h4 className="font-bold text-slate-900">Invoice totals</h4>
                  <div className="mt-3 space-y-2 text-sm">
                    <div className="flex justify-between gap-3 text-slate-700"><span>Subtotal</span><strong>{moneyFromKobo(preview.subtotalKobo)}</strong></div>
                    <div className="flex justify-between gap-3 text-slate-700"><span>{form.vatExempt ? 'VAT exempt' : 'VAT · 7.5%'}</span><strong>{moneyFromKobo(preview.vatKobo)}</strong></div>
                    <div className="flex justify-between gap-3 border-t border-slate-300 pt-2 text-base font-black text-slate-950"><span>Total due</span><strong>{moneyFromKobo(preview.totalKobo)}</strong></div>
                  </div>
                  <p className="mt-3 text-xs text-slate-600">Prices are entered before VAT. Tax is calculated on the item subtotal and rounded to the nearest kobo.</p>
                </div>
              </div>

              <div className="flex flex-col-reverse gap-2 border-t border-slate-200 pt-4 sm:flex-row sm:justify-end">
                <button type="button" onClick={() => setFormOpen(false)} disabled={saving} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">Cancel</button>
                <button type="submit" disabled={saving || customers.length === 0 || !canManage} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-voix-700 px-4 text-sm font-bold text-white hover:bg-voix-800 disabled:cursor-not-allowed disabled:opacity-50">
                  {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />}
                  {saving ? 'Issuing invoice…' : 'Issue & download PDF'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {paymentTarget && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/70 p-4" role="presentation">
          <section ref={paymentDialogRef} role="dialog" aria-modal="true" aria-labelledby="record-payment-title" className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-emerald-200 bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="record-payment-title" className="text-lg font-black text-slate-950">Record payment</h3>
                <p className="mt-1 text-sm text-slate-600">
                  {paymentTarget.invoice_number} · {paymentTarget.customer_name}
                </p>
              </div>
              <button type="button" onClick={() => setPaymentTarget(null)} disabled={paymentSaving} aria-label="Close record payment dialog" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"><X className="h-5 w-5" /></button>
            </div>

            {/* The three figures an operator needs before typing: what was
                billed, what has arrived, and what is still owed. */}
            <dl className="mt-4 grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
              <div>
                <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Invoiced</dt>
                <dd className="mt-0.5 font-mono text-sm font-bold text-slate-900">{moneyFromKobo(paymentTarget.total_kobo)}</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Received</dt>
                <dd className="mt-0.5 font-mono text-sm font-bold text-emerald-800">{moneyFromKobo(paymentTarget.amount_paid_kobo)}</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Outstanding</dt>
                <dd className="mt-0.5 font-mono text-sm font-black text-amber-900">{moneyFromKobo(outstandingOf(paymentTarget))}</dd>
              </div>
            </dl>

            {paymentError && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{paymentError}</p>}

            <form onSubmit={recordPayment} className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-sm font-semibold text-slate-800">
                  Amount received (NGN)
                  <input
                    required
                    inputMode="decimal"
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={paymentForm.amount}
                    onChange={(event) => setPaymentForm((current) => ({ ...current, amount: event.target.value }))}
                    className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-950"
                  />
                </label>
                <label className="block text-sm font-semibold text-slate-800">
                  Date received
                  <input
                    required
                    type="date"
                    value={paymentForm.paid_on}
                    onChange={(event) => setPaymentForm((current) => ({ ...current, paid_on: event.target.value }))}
                    className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-950"
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-sm font-semibold text-slate-800">
                  Method
                  <select
                    value={paymentForm.method}
                    onChange={(event) => setPaymentForm((current) => ({ ...current, method: event.target.value }))}
                    className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-950"
                  >
                    {['Transfer', 'Cash', 'Cheque', 'POS', 'USSD', 'Other'].map((method) => <option key={method} value={method}>{method}</option>)}
                  </select>
                </label>
                <label className="block text-sm font-semibold text-slate-800">
                  Reference / teller number
                  <input
                    type="text"
                    maxLength={120}
                    value={paymentForm.reference}
                    onChange={(event) => setPaymentForm((current) => ({ ...current, reference: event.target.value }))}
                    placeholder="Optional"
                    className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-950"
                  />
                </label>
              </div>
              <label className="block text-sm font-semibold text-slate-800">
                Note
                <input
                  type="text"
                  maxLength={500}
                  value={paymentForm.note}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, note: event.target.value }))}
                  placeholder="Optional"
                  className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-950"
                />
              </label>

              {paymentTargetPayments.length > 0 && (
                <div className="rounded-lg border border-slate-200">
                  <p className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-600">Already received</p>
                  <ul className="divide-y divide-slate-100">
                    {paymentTargetPayments.map((payment) => (
                      <li key={payment.id} className="px-3 py-2 text-xs">
                        {reversalFor?.id === payment.id ? (
                          <div className="space-y-2">
                            <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-600" htmlFor={`reversal-reason-${payment.id}`}>Why is this payment being reversed? (3–500 chars)</label>
                            <textarea
                              id={`reversal-reason-${payment.id}`}
                              required
                              minLength={3}
                              maxLength={500}
                              value={reversalReason}
                              onChange={(event) => setReversalReason(event.target.value)}
                              className="min-h-16 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-950"
                              placeholder="Reason for reversal"
                            />
                            <div className="flex justify-end gap-2">
                              <button type="button" onClick={() => { setReversalFor(null); setReversalReason(''); setPaymentError(''); }} disabled={reversingId === payment.id} className="inline-flex min-h-8 items-center gap-1 rounded border border-slate-300 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
                              <button
                                type="button"
                                disabled={reversingId === payment.id || reversalReason.trim().length < 3}
                                onClick={() => {
                                  if (reversalReason.trim().length < 3) {
                                    setPaymentError('Enter at least 3 characters explaining the reversal.');
                                    return;
                                  }
                                  void reversePayment(payment, reversalReason);
                                }}
                                className="inline-flex min-h-8 items-center gap-1 rounded bg-slate-900 px-3 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                              >
                                {reversingId === payment.id ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <Undo2 className="h-3 w-3" />} Confirm reversal
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-bold text-slate-900">{moneyFromKobo(payment.amount_kobo)}</span>
                            <span className="text-slate-600">{payment.paid_on}{payment.method ? ` · ${payment.method}` : ''}{payment.reference ? ` · ${payment.reference}` : ''}</span>
                            <button
                              type="button"
                              onClick={() => startReversal(payment)}
                              disabled={reversingId === payment.id}
                              aria-label={`Reverse the ${moneyFromKobo(payment.amount_kobo)} payment dated ${payment.paid_on}`}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              {reversingId === payment.id ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <Undo2 className="h-3 w-3" />} Reverse
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setPaymentTarget(null)} disabled={paymentSaving} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">Cancel</button>
                <button type="submit" disabled={paymentSaving || !paymentForm.amount} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-50">
                  {paymentSaving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Wallet className="h-4 w-4" />}
                  {paymentSaving ? 'Recording…' : 'Record payment'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {voidTarget && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/70 p-4" role="presentation">
          <section ref={voidDialogRef} role="dialog" aria-modal="true" aria-labelledby="void-invoice-title" className="w-full max-w-lg rounded-2xl border border-rose-200 bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="void-invoice-title" className="text-lg font-black text-slate-950">Void {voidTarget.invoice_number}?</h3>
                <p className="mt-1 text-sm text-slate-600">The original remains in history and its PDF will be marked VOID. This will not create or reverse a payment.</p>
              </div>
              <button type="button" onClick={() => setVoidTarget(null)} disabled={voiding} aria-label="Close void invoice dialog" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"><X className="h-5 w-5" /></button>
            </div>
            {actionError && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{actionError}</p>}
            <form onSubmit={voidInvoice} className="mt-4 space-y-4">
              <label className="block text-sm font-semibold text-slate-800">Reason for voiding<textarea required minLength={3} maxLength={500} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} className="mt-1.5 min-h-24 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-950" /></label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setVoidTarget(null)} disabled={voiding} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">Keep invoice</button>
                <button type="submit" disabled={voiding || voidReason.trim().length < 3} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-rose-700 px-4 text-sm font-bold text-white hover:bg-rose-800 disabled:opacity-50">{voiding ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}{voiding ? 'Voiding…' : 'Void invoice'}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}
