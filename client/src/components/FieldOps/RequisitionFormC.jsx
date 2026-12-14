/**
 * RequisitionFormC
 *
 * The printable cash / material requisition sheet (Form C in the field pack).
 *
 * A field team leader fills this in at the start of a job: what the money is
 * for, how much, and — the part that matters on paper — the same amount in
 * words. The words are generated from the figures with the shared
 * `numberToWords` module, so the two can never disagree, which is exactly the
 * mistake a hand-written sheet makes.
 *
 * The sheet is deliberately plain: it prints on A4 with no application chrome,
 * the signature blocks are empty, and the totals are boxed the way the paper
 * form is. Nothing on this page is stored by the ERP — it is a print artefact,
 * which is why it has no submit button.
 */
import React, { useMemo, useState } from 'react';
import { Printer, RotateCcw } from 'lucide-react';
import { formatKobo, koboToWords, parseNairaToKobo } from '../../../../shared/numberToWords.js';
import { getBusinessIsoDate } from '../../utils/billingDates.js';
import { buildPrintFooter, footerText } from '../../../../shared/printDocument.js';

// Line-item keys only need to be stable within the session; a counter keeps
// two rows added in the same millisecond distinct without a random draw.
let nextLineKey = 1;
const BLANK_LINE_ITEM = () => ({ id: `line-${nextLineKey++}`, description: '', amount: '' });

/** A blank sheet, with today's date and the requester's name pre-filled. */
export function createBlankFormC(requester = '') {
  return {
    requestDate: getBusinessIsoDate(),
    requester,
    department: '',
    workOrderRef: '',
    purpose: '',
    lines: [BLANK_LINE_ITEM(), BLANK_LINE_ITEM(), BLANK_LINE_ITEM()],
    cashAmount: '',
    materials: '',
    payee: '',
    preparedBy: requester,
    checkedBy: '',
    approvedBy: ''
  };
}

/**
 * Add up the money on the sheet.
 *
 * Each line must be either a valid amount or empty; one bad line invalidates the
 * total rather than being skipped, because a requisition that silently drops a
 * line underpays a technician at the site.
 */
export function totalFormC(lines = [], cashAmount = '') {
  let totalKobo = 0;
  const errors = {};
  lines.forEach((line) => {
    const text = String(line?.amount ?? '').trim();
    if (!text) return;
    const kobo = parseNairaToKobo(text);
    if (kobo === null) {
      errors[line.id] = 'Enter an amount like 12,500.50';
      return;
    }
    totalKobo += kobo;
  });
  const cashText = String(cashAmount ?? '').trim();
  if (cashText) {
    const cashKobo = parseNairaToKobo(cashText);
    if (cashKobo === null) errors.__cash = 'Enter an amount like 12,500.50';
    else totalKobo += cashKobo;
  }
  return { totalKobo, errors, hasError: Object.keys(errors).length > 0 };
}

export default function RequisitionFormC({ requester = '' }) {
  const [form, setForm] = useState(() => createBlankFormC(requester));
  const [showValidation, setShowValidation] = useState(false);

  const { totalKobo, errors, hasError } = useMemo(
    () => totalFormC(form.lines, form.cashAmount),
    [form.lines, form.cashAmount]
  );
  // The words are the point of the sheet, so they are computed even when the
  // total is zero — "Zero Naira Only" is more honest than a blank line.
  const amountInWords = useMemo(() => {
    try {
      return koboToWords(totalKobo);
    } catch {
      return 'Amount too large to write in words';
    }
  }, [totalKobo]);

  // "12 December 2026" reads on paper; "2026-12-12" needs translating.
  const formattedRequestDate = useMemo(() => {
    const parsed = new Date(`${form.requestDate || ''}T00:00:00Z`);
    if (!form.requestDate || Number.isNaN(parsed.getTime())) return form.requestDate || '—';
    return parsed.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }, [form.requestDate]);

  // "December 2026" for the printed footer, from the request date.
  const monthForFooter = useMemo(() => {
    const parsed = new Date(`${form.requestDate || ''}T00:00:00Z`);
    if (!form.requestDate || Number.isNaN(parsed.getTime())) return '';
    return parsed.toLocaleDateString('en-NG', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }, [form.requestDate]);

  const update = (field, value) => setForm((current) => ({ ...current, [field]: value }));
  const updateLine = (id, field, value) => setForm((current) => ({
    ...current,
    lines: current.lines.map((line) => (line.id === id ? { ...line, [field]: value } : line))
  }));
  const addLine = () => setForm((current) => ({ ...current, lines: [...current.lines, BLANK_LINE_ITEM()] }));
  const removeLine = (id) => setForm((current) => ({ ...current, lines: current.lines.filter((line) => line.id !== id) }));

  const handlePrint = () => {
    setShowValidation(true);
    if (hasError) return;
    // Give React a frame to paint the "no errors" state before the print dialog
    // captures the page, so a stale error never lands on paper.
    window.setTimeout(() => window.print(), 60);
  };

  const lineError = (id) => (showValidation ? errors[id] : '');
  const cashError = showValidation ? errors.__cash : '';

  return (
    <div className="space-y-4">
      {/* Controls: never printed. */}
      <div className="no-print flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handlePrint}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-slate-950 px-4 py-2 text-sm font-bold text-white transition hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-voix-500"
        >
          <Printer aria-hidden="true" className="h-4 w-4" /> Print Form C
        </button>
        <button
          type="button"
          onClick={() => { setForm(createBlankFormC(requester)); setShowValidation(false); }}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
        >
          <RotateCcw aria-hidden="true" className="h-4 w-4" /> Clear sheet
        </button>
        <p role="status" aria-live="polite" className={`text-xs font-semibold ${hasError && showValidation ? 'text-rose-700' : 'text-slate-600'}`}>
          {hasError && showValidation
            ? 'Fix the highlighted amounts before printing.'
            : `Total NGN ${formatKobo(totalKobo)} · ${amountInWords}`}
        </p>
      </div>

      <article aria-label="Cash and material requisition form C" className="mx-auto w-full max-w-3xl rounded-xl border border-slate-300 bg-white p-5 text-slate-900 shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none sm:p-8">
        <header className="border-b-2 border-slate-900 pb-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Voix Networks Ltd</p>
          <h2 className="mt-1 text-lg font-black uppercase tracking-wide">Cash / Material Requisition</h2>
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-600">Form C · Field operations</p>
        </header>

        <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block font-bold uppercase tracking-wide text-slate-600">Date</span>
            <input type="date" value={form.requestDate} onChange={(event) => update('requestDate', event.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm print:hidden" />
            {/* A native date input prints as an empty box with a picker icon, so
                the sheet shows the date it stands for, in full. */}
            <span className="hidden text-sm print:inline">{formattedRequestDate}</span>
          </label>
          <label className="block">
            <span className="mb-1 block font-bold uppercase tracking-wide text-slate-600">Requester</span>
            <input value={form.requester} onChange={(event) => update('requester', event.target.value)} placeholder="Full name" className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm placeholder:text-slate-400 print:border-0 print:border-b print:border-slate-400 print:px-0" />
          </label>
          <label className="block">
            <span className="mb-1 block font-bold uppercase tracking-wide text-slate-600">Department / team</span>
            <input value={form.department} onChange={(event) => update('department', event.target.value)} placeholder="e.g. Fiber team A" className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm placeholder:text-slate-400 print:border-0 print:border-b print:border-slate-400 print:px-0" />
          </label>
          <label className="block sm:col-span-2">
            <span className="mb-1 block font-bold uppercase tracking-wide text-slate-600">Work order / ticket reference</span>
            <input value={form.workOrderRef} onChange={(event) => update('workOrderRef', event.target.value)} placeholder="WO-… or TKT-…" className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm placeholder:text-slate-400 print:border-0 print:border-b print:border-slate-400 print:px-0" />
          </label>
          <label className="block">
            <span className="mb-1 block font-bold uppercase tracking-wide text-slate-600">Payee</span>
            <input value={form.payee} onChange={(event) => update('payee', event.target.value)} placeholder="Who is paid" className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm placeholder:text-slate-400 print:border-0 print:border-b print:border-slate-400 print:px-0" />
          </label>
        </div>

        <label className="mt-3 block text-xs">
          <span className="mb-1 block font-bold uppercase tracking-wide text-slate-600">Purpose of the requisition</span>
          <textarea
            value={form.purpose}
            onChange={(event) => update('purpose', event.target.value)}
            rows={2}
            placeholder="What the money buys, and why the job needs it now"
            className="w-full resize-none rounded border border-slate-300 px-2 py-1.5 text-sm placeholder:text-slate-400 print:border-0 print:border-b print:border-slate-400 print:px-0"
          />
        </label>

        <table className="erp-readable-table mt-4 w-full border-collapse text-left text-xs">
          <caption className="sr-only">Items, cash and materials requested</caption>
          <thead>
            <tr className="border-y-2 border-slate-900 bg-slate-50">
              <th scope="col" className="w-8 py-2 pl-2">#</th>
              <th scope="col" className="py-2">Description (item, material or cash purpose)</th>
              <th scope="col" className="w-32 py-2 text-right">Amount (<span className="font-sans">NGN</span>)</th>
              <th scope="col" className="w-10 py-2 no-print"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {form.lines.map((line, index) => {
              const error = lineError(line.id);
              return (
                <tr key={line.id} className="border-b border-slate-200 align-top">
                  <td className="py-1.5 pl-2 font-mono text-slate-500">{index + 1}</td>
                  <td className="py-1.5 pr-2">
                    <input
                      aria-label={`Line ${index + 1} description`}
                      value={line.description}
                      onChange={(event) => updateLine(line.id, 'description', event.target.value)}
                      className="w-full border-0 px-1 py-1 text-sm focus:ring-1 focus:ring-voix-400 print:p-0"
                      placeholder="e.g. Drop cable 100 m"
                    />
                  </td>
                  <td className="py-1.5">
                    <input
                      aria-label={`Line ${index + 1} amount`}
                      aria-invalid={Boolean(error)}
                      inputMode="decimal"
                      value={line.amount}
                      onChange={(event) => updateLine(line.id, 'amount', event.target.value)}
                      placeholder="0.00"
                      className={`w-full rounded border px-1 py-1 text-right text-sm tabular-nums print:border-0 print:p-0 ${error ? 'border-rose-400 bg-rose-50' : 'border-transparent'}`}
                    />
                    {error && <span role="alert" className="mt-0.5 block text-[10px] font-bold text-rose-700 no-print">{error}</span>}
                  </td>
                  <td className="py-1.5 pr-1 text-center no-print">
                    <button
                      type="button"
                      aria-label={`Remove line ${index + 1}`}
                      onClick={() => removeLine(line.id)}
                      disabled={form.lines.length <= 1}
                      className="rounded px-1 text-slate-500 hover:bg-slate-100 hover:text-rose-700 disabled:opacity-30"
                    >
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div className="no-print mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={addLine} className="rounded border border-slate-300 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50">+ Add line</button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-xs">
            <span className="mb-1 block font-bold uppercase tracking-wide text-slate-600">Cash requested</span>
            <input
              inputMode="decimal"
              aria-label="Cash requested"
              aria-invalid={Boolean(cashError)}
              value={form.cashAmount}
              onChange={(event) => update('cashAmount', event.target.value)}
              placeholder="0.00"
              className={`w-full rounded border px-2 py-1.5 text-right text-sm tabular-nums print:border-0 print:border-b print:border-slate-400 print:px-0 ${cashError ? 'border-rose-400 bg-rose-50' : 'border-slate-300'}`}
            />
            {cashError && <span role="alert" className="mt-0.5 block text-[10px] font-bold text-rose-700 no-print">{cashError}</span>}
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-bold uppercase tracking-wide text-slate-600">Materials requested</span>
            <input value={form.materials} onChange={(event) => update('materials', event.target.value)} placeholder="e.g. 2 × drop cable, 4 × connectors" className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm placeholder:text-slate-400 print:border-0 print:border-b print:border-slate-400 print:px-0" />
          </label>
        </div>

        {/* The boxed total, exactly as the paper form has it. */}
        <div className="mt-4 rounded border-2 border-slate-900">
          <div className="flex items-center justify-between border-b border-slate-900 bg-slate-50 px-3 py-2">
            <span className="text-xs font-black uppercase tracking-wide">Total requested</span>
            {/* "NGN" rather than the naira glyph: the symbol is missing from some
                installed fonts, and a printed total without its currency is
                worse than a plain code. */}
            <span className="text-base font-black tabular-nums" data-testid="form-c-total">NGN {formatKobo(totalKobo)}</span>
          </div>
          <div className="px-3 py-2">
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-600">Amount in words</p>
            <p className="mt-0.5 text-sm font-bold" data-testid="form-c-words">{amountInWords}</p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-3">
          {[
            { key: 'preparedBy', label: 'Prepared by' },
            { key: 'checkedBy', label: 'Checked by' },
            { key: 'approvedBy', label: 'Approved by' }
          ].map((field) => (
            <label key={field.key} className="block text-xs">
              <input
                value={form[field.key]}
                onChange={(event) => update(field.key, event.target.value)}
                placeholder="Name"
                className="w-full border-0 border-b border-slate-400 px-0 py-1 text-sm placeholder:text-slate-400"
              />
              <span className="mt-1 block border-t border-dashed border-slate-300 pt-1 text-[10px] font-bold uppercase tracking-wide text-slate-600">
                {field.label} · signature &amp; date
              </span>
            </label>
          ))}
        </div>

        <p className="mt-5 border-t border-slate-200 pt-2 text-[10px] text-slate-500">
          The amount in words is generated from the figures above and takes precedence if the two disagree.
          Retain the approved copy with the job file.
        </p>
        <p className="mt-1 text-[9px] font-semibold uppercase tracking-wide text-slate-500">
          {footerText(buildPrintFooter({ kind: 'form-c', reference: form.workOrderRef || '', period: monthForFooter }))}
          {' · '}printed {getBusinessIsoDate()}
        </p>
      </article>
    </div>
  );
}
