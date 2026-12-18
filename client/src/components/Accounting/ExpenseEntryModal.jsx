/**
 * Expense Entry Modal
 *
 * Posts an expense (voucher) to the same ledger the income day book uses. The
 * reference accounting workbook kept expenses on the same monthly sheets as
 * income; the ERP previously only offered an income form, so costs had to be
 * squeezed in elsewhere or left in a spreadsheet.
 *
 * Details that matter:
 *  - The category drives which account the trial balance debits, so the picker
 *    offers the workbook's expense headings while still accepting free text
 *    (an unmatched category lands in "Miscellaneous Expenses" and is flagged).
 *  - VAT works like the income form: inclusive or exclusive, with a live split.
 *  - The form is a real <form> so Enter submits and mobile keyboards show the
 *    right next action; the dialog traps focus through the shared backdrop.
 */
import React, { useMemo, useRef, useState } from 'react';
import { LoaderCircle, Receipt, X } from 'lucide-react';
import { getBusinessIsoDate } from '../../utils/billingDates.js';
import { formatMoney } from '../../utils/money.js';
import { useEscapeToClose } from '../../hooks/useEscapeToClose.js';

/** Headings from the workbook's expense sections, offered as pick suggestions. */
export const EXPENSE_CATEGORY_SUGGESTIONS = [
  'Upstream Bandwidth Costs',
  'Network Operations & Maintenance',
  'Field Materials & Consumables',
  'Direct Field Labour',
  'Fuel, Transport & Logistics',
  'Salaries & Wages',
  'Rent & Utilities',
  'Marketing & Sales',
  'Professional & Regulatory Fees',
  'Office & Administrative Costs',
  'Miscellaneous Expenses'
];

const PAYMENT_MODES = ['Bank Transfer', 'Cash', 'Cheque', 'Card Payment'];

// Shared formatter: legacy/imported amounts can be null and previously threw.
const money = (value) => formatMoney(value);

function blankExpense() {
  return {
    date: getBusinessIsoDate(),
    voucherNo: '',
    payee: '',
    category: EXPENSE_CATEGORY_SUGGESTIONS[0],
    description: '',
    grossAmount: '',
    vatType: 'inclusive',
    vatExempt: false,
    paymentMode: 'Bank Transfer'
  };
}

export default function ExpenseEntryModal({ authFetch, onClose, onSaved, approverName = '' }) {
  const [form, setForm] = useState(blankExpense);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const dialogRef = useRef(null);
  // Escape dismisses the voucher unless it is being posted; passing the ref
  // focuses the first field on open and returns focus to the opener on close.
  useEscapeToClose(true, onClose, { enabled: !isSaving, containerRef: dialogRef });

  const split = useMemo(() => {
    const gross = Number(form.grossAmount);
    if (!Number.isFinite(gross) || gross <= 0) return { gross: 0, vat: 0, net: 0 };
    if (form.vatExempt) return { gross, vat: 0, net: gross };
    if (form.vatType === 'exclusive') {
      const vat = Math.round(gross * 0.075 * 100) / 100;
      return { gross: Math.round((gross + vat) * 100) / 100, vat, net: gross };
    }
    // Inclusive: VAT is already inside the amount, so back it out without
    // letting float error leave the split a kobo off the gross.
    const net = Math.round((gross / 1.075) * 100) / 100;
    return { gross, vat: Math.round((gross - net) * 100) / 100, net };
  }, [form.grossAmount, form.vatType, form.vatExempt]);

  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const submit = async (event) => {
    event.preventDefault();
    if (submitting.current) return;
    if (split.gross <= 0) {
      setError('Enter the amount paid before posting the expense.');
      return;
    }
    if (!form.payee.trim()) {
      setError('Enter who was paid.');
      return;
    }
    if (!form.description.trim()) {
      setError('Describe what the expense was for.');
      return;
    }
    submitting.current = true;
    setIsSaving(true);
    setError('');
    try {
      const response = await authFetch('/api/accounting/ledger', {
        method: 'POST',
        body: JSON.stringify({
          entry_date: form.date,
          inv_no: form.voucherNo.trim() || null,
          // The ledger stores a counterparty name for both directions; for an
          // expense that is the payee/supplier.
          customer_name: form.payee.trim(),
          customer_type: 'Vendor',
          type: 'Expense',
          category: form.category.trim() || 'Miscellaneous Expenses',
          description: form.description.trim(),
          gross_amount: split.gross,
          is_vat_exempt: form.vatExempt ? 1 : 0,
          vat_rate: form.vatExempt ? 0 : 7.5,
          vat_amount: split.vat,
          net_amount: split.net,
          payment_mode: form.paymentMode,
          duration_months: 0,
          approved_by: approverName || null
        })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The expense could not be posted.');
      onSaved?.(body);
    } catch (submitError) {
      setError(submitError.message || 'The expense could not be posted.');
    } finally {
      submitting.current = false;
      setIsSaving(false);
    }
  };

  const inputClass = 'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100';
  const labelClass = 'mb-1 block text-[11px] font-bold text-slate-800';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 p-0 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="expense-entry-title"
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl custom-scrollbar sm:rounded-2xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <h2 id="expense-entry-title" className="flex items-center gap-2 text-base font-black text-slate-900">
              <Receipt aria-hidden="true" className="h-5 w-5 text-voix-700" /> Post expense voucher
            </h2>
            <p className="mt-1 text-xs text-slate-600">Costs post to the same ledger as income, so the trial balance and profit &amp; loss stay complete.</p>
          </div>
          <button type="button" onClick={onClose} disabled={isSaving} aria-label="Close expense form" className="min-h-10 min-w-10 rounded-lg text-slate-500 hover:bg-slate-100">
            <X aria-hidden="true" className="mx-auto h-5 w-5" />
          </button>
        </div>

        <form onSubmit={submit} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="expense-date" className={labelClass}>Payment date</label>
              <input id="expense-date" type="date" required value={form.date} onChange={(event) => set({ date: event.target.value })} className={inputClass} disabled={isSaving} />
            </div>
            <div>
              <label htmlFor="expense-voucher" className={labelClass}>Voucher / PV number <span className="font-normal text-slate-500">(optional)</span></label>
              <input id="expense-voucher" type="text" maxLength={100} placeholder="e.g. PV-2026-014" value={form.voucherNo} onChange={(event) => set({ voucherNo: event.target.value })} className={`${inputClass} font-mono`} disabled={isSaving} />
            </div>
            <div>
              <label htmlFor="expense-payee" className={labelClass}>Paid to (payee / supplier)</label>
              <input id="expense-payee" type="text" required maxLength={200} placeholder="e.g. Ikeja Cable Supplies" value={form.payee} onChange={(event) => set({ payee: event.target.value })} className={inputClass} disabled={isSaving} />
            </div>
            <div>
              <label htmlFor="expense-mode" className={labelClass}>Payment mode</label>
              <select id="expense-mode" value={form.paymentMode} onChange={(event) => set({ paymentMode: event.target.value })} className={inputClass} disabled={isSaving}>
                {PAYMENT_MODES.map((mode) => <option key={mode} value={mode}>{mode}</option>)}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="expense-category" className={labelClass}>Expense category</label>
            <input
              id="expense-category"
              type="text"
              list="expense-category-options"
              maxLength={120}
              value={form.category}
              onChange={(event) => set({ category: event.target.value })}
              className={inputClass}
              disabled={isSaving}
              aria-describedby="expense-category-hint"
            />
            <datalist id="expense-category-options">
              {EXPENSE_CATEGORY_SUGGESTIONS.map((option) => <option key={option} value={option} />)}
            </datalist>
            <p id="expense-category-hint" className="mt-1 text-[11px] text-slate-600">
              Pick a heading so the cost lands on the right account. Free text is allowed; anything unrecognised is reported as suspense on the trial balance.
            </p>
          </div>

          <div>
            <label htmlFor="expense-description" className={labelClass}>What was it for?</label>
            <input id="expense-description" type="text" required maxLength={1000} placeholder="e.g. 2 drums of 24-core cable for Wuse restoration" value={form.description} onChange={(event) => set({ description: event.target.value })} className={inputClass} disabled={isSaving} />
          </div>

          <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-amber-900">Amount &amp; VAT</span>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs font-bold text-slate-800">
                <input type="checkbox" checked={form.vatExempt} onChange={(event) => set({ vatExempt: event.target.checked })} className="h-4 w-4 rounded border-slate-400 text-emerald-600" disabled={isSaving} />
                <span>No VAT on this cost</span>
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="expense-amount" className={labelClass}>{form.vatType === 'exclusive' && !form.vatExempt ? 'Net amount (NGN)' : 'Amount paid (NGN)'}</label>
                <input
                  id="expense-amount"
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="0.01"
                  required
                  placeholder="0.00"
                  value={form.grossAmount}
                  onChange={(event) => set({ grossAmount: event.target.value })}
                  className={`${inputClass} font-mono font-bold`}
                  disabled={isSaving}
                />
              </div>
              <div>
                <label htmlFor="expense-vat-type" className={labelClass}>VAT treatment</label>
                <select id="expense-vat-type" disabled={form.vatExempt || isSaving} value={form.vatType} onChange={(event) => set({ vatType: event.target.value })} className={inputClass}>
                  <option value="inclusive">Inclusive (7.5% inside total)</option>
                  <option value="exclusive">Exclusive (+7.5% added)</option>
                </select>
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-2 border-t border-amber-200 pt-2 font-mono text-[11px] sm:text-xs">
              <div><dt className="text-slate-700">Total paid</dt><dd className="font-bold text-slate-900">{money(split.gross)}</dd></div>
              <div><dt className="text-amber-800">VAT</dt><dd className="font-bold text-amber-900">{money(split.vat)}</dd></div>
              <div><dt className="text-emerald-800">Net cost</dt><dd className="font-bold text-emerald-900">{money(split.net)}</dd></div>
            </dl>
          </div>

          {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">{error}</p>}

          <div className="flex flex-col-reverse gap-2 border-t border-slate-200 pt-3 sm:flex-row sm:justify-end">
            <button type="button" onClick={onClose} disabled={isSaving} className="min-h-10 rounded-lg bg-slate-200 px-4 py-2.5 text-sm font-bold text-slate-900 hover:bg-slate-300 disabled:opacity-60 sm:w-auto">Cancel</button>
            <button type="submit" disabled={isSaving} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-rose-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-rose-600 disabled:cursor-wait disabled:opacity-70 sm:w-auto">
              {isSaving && <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />}
              {isSaving ? 'Posting…' : 'Post expense'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
