/**
 * Downtime Credit Review Modal
 *
 * CRM surfaces: customer profile drill-down, downtime credits and network-location scoping.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useEscapeToClose } from '../../hooks/useEscapeToClose.js';
import { CalendarClock, CheckCircle2, Clock3, LoaderCircle, X } from 'lucide-react';
import { formatDowntimeDate, formatDowntimeDateTime, formatDowntimeDuration } from '../../utils/downtime.js';

async function readResponse(response, fallback) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || fallback);
  return body;
}

export default function DowntimeCreditReviewModal({ ticket, authFetch, onClose, onApplied }) {
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [refreshWarning, setRefreshWarning] = useState('');
  const dialogRef = useRef(null);
  // Escape dismisses the review only when it is not mid-apply; the ref focuses
  // the first editable control on open and restores focus on close.
  useEscapeToClose(true, onClose, { enabled: !saving, containerRef: dialogRef });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setPreview(null);
    setResult(null);
    setRefreshWarning('');
    authFetch(`/api/tickets/${encodeURIComponent(ticket.id)}/downtime-credit-preview`)
      .then((response) => readResponse(response, 'The downtime review could not be loaded.'))
      .then((data) => { if (!cancelled) setPreview(data); })
      .catch((requestError) => { if (!cancelled) setError(requestError.message || 'The downtime review could not be loaded.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [ticket.id, authFetch]);

  const handleApply = async () => {
    setError('');
    setRefreshWarning('');
    setSaving(true);
    try {
      const response = await authFetch(`/api/tickets/${encodeURIComponent(ticket.id)}/apply-downtime-credit`, { method: 'POST' });
      const applied = await readResponse(response, 'The downtime credit could not be applied.');
      setResult(applied);
      try {
        await onApplied?.(applied);
      } catch {
        setRefreshWarning('The credit was saved, but the ticket list could not refresh. Close and reopen this screen to reload it.');
      }
    } catch (requestError) {
      setError(requestError.message || 'The downtime credit could not be applied.');
    } finally {
      setSaving(false);
    }
  };

  const customerRows = preview?.customers || [];
  const totalDays = Number(preview?.totalDaysAdded || 0);

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/65 p-2 sm:p-4" onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="downtime-review-title" className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-6">
          <div>
            <h2 id="downtime-review-title" className="flex items-center gap-2 text-base font-black text-slate-900"><CalendarClock className="h-5 w-5 text-violet-700" /> Review outage due-date credits</h2>
            <p className="mt-1 text-xs text-slate-600">{preview?.ticket?.external_ref || ticket.external_ref || ticket.id} · {preview?.ticket?.title || ticket.title || ticket.query_type || 'Full service outage'}</p>
            {ticket.scope_group_path && <p className="mt-1 text-[11px] font-semibold text-violet-700">Impact scope: {ticket.scope_group_path}</p>}
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close downtime review" className="rounded-lg border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"><X className="h-4 w-4" /></button>
        </header>

        <div className="space-y-4 overflow-y-auto p-4 sm:p-6">
          {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{error}</div>}
          {refreshWarning && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">{refreshWarning}</div>}

          {loading ? (
            <div className="flex items-center justify-center gap-2 rounded-xl bg-slate-50 p-10 text-sm font-semibold text-slate-600"><LoaderCircle className="h-4 w-4 animate-spin" /> Loading customer and subscription-cycle totals…</div>
          ) : preview && (
            <>
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 sm:grid-cols-3">
                <div className="sm:col-span-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-rose-800">Recorded outage interval</p>
                  <p className="mt-1 text-xs font-semibold text-slate-800">{formatDowntimeDateTime(preview.ticket?.outage_start_at)} <span className="text-slate-400">→</span> {formatDowntimeDateTime(preview.ticket?.outage_restored_at)}</p>
                </div>
                <div className="flex items-center gap-2 text-sm font-bold text-rose-900"><Clock3 className="h-4 w-4 shrink-0" /> {formatDowntimeDuration(preview.ticket?.downtime_seconds)} total outage</div>
                <div className="text-sm font-bold text-rose-900">{preview.ticket?.full_downtime_days || 0} complete 24-hour period{preview.ticket?.full_downtime_days === 1 ? '' : 's'} in this incident</div>
                <div className="text-sm font-bold text-violet-900">{preview.processedCustomers} affected customer{preview.processedCustomers === 1 ? '' : 's'}</div>
              </div>

              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-sm font-black text-slate-900">Subscription-cycle review</h3>
                  <p className="text-[11px] text-slate-600">Cycle totals include other recorded incidents for that customer; overlapping intervals are counted once.</p>
                </div>
                <div className="rounded-lg bg-violet-50 px-3 py-2 text-xs font-bold text-violet-900">Proposed total: {totalDays} due-date day{totalDays === 1 ? '' : 's'} across {preview.extendedCustomers || 0} account{preview.extendedCustomers === 1 ? '' : 's'}</div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="erp-readable-table w-full min-w-[900px] text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-600">
                    <tr>
                      <th className="p-3">Affected customer</th>
                      <th className="p-3">Subscription cycle</th>
                      <th className="p-3">Cycle downtime</th>
                      <th className="p-3 text-center">Already credited</th>
                      <th className="p-3">Proposed due date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {customerRows.map((customer) => (
                      <tr key={customer.customer_id} className="align-top">
                        <td className="p-3 font-semibold text-slate-900">{customer.customer_name || 'Customer profile'}<span className="mt-1 block font-mono text-[10px] font-medium text-slate-500">{customer.voix_no || customer.customer_id}</span></td>
                        <td className="p-3 text-slate-700">{formatDowntimeDate(customer.subscription_start_date)} → {formatDowntimeDate(customer.subscription_due_date)}<span className="mt-1 block text-[10px] text-slate-500">{customer.incident_count} recorded incident{customer.incident_count === 1 ? '' : 's'} in cycle</span></td>
                        <td className="p-3 font-semibold text-slate-800">{formatDowntimeDuration(customer.total_downtime_seconds)}<span className="mt-1 block text-[10px] text-slate-500">{customer.full_downtime_days} complete 24-hour day{customer.full_downtime_days === 1 ? '' : 's'}</span></td>
                        <td className="p-3 text-center font-semibold text-slate-700">{customer.days_already_credited} day{customer.days_already_credited === 1 ? '' : 's'}</td>
                        <td className="p-3">
                          <p className="font-bold text-violet-900">{customer.days_to_add} additional day{customer.days_to_add === 1 ? '' : 's'}</p>
                          <p className="mt-1 text-[10px] text-slate-600">{formatDowntimeDate(customer.due_date_before)} → {formatDowntimeDate(customer.due_date_after)}</p>
                          {customer.not_extendable_reason && <p className="mt-1 max-w-xs text-[10px] font-semibold text-rose-700">{customer.not_extendable_reason}</p>}
                        </td>
                      </tr>
                    ))}
                    {customerRows.length === 0 && <tr><td colSpan="5" className="p-6 text-center text-slate-500">No affected customer profiles are linked to this outage.</td></tr>}
                  </tbody>
                </table>
              </div>

              {preview.alreadyApplied && <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">These downtime credits have already been reviewed and applied.</div>}
              {!preview.canApply && !preview.alreadyApplied && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">Resolve the billing-date issue shown above before applying the group-wide credit. No account will be changed until the complete bulk update can be applied.</div>}
              {!result && !preview.alreadyApplied && preview.canApply && <p className="text-[11px] text-slate-600">Applying records this staff member and time, along with each due date before and after the update. It does not close or alter any other ticket.</p>}
              {result && <div role="status" className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{result.message || 'Downtime review saved.'}</div>}
            </>
          )}
        </div>

        <footer className="flex flex-col-reverse gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:justify-end sm:px-6">
          <button type="button" onClick={onClose} disabled={saving} className="rounded-lg bg-white px-4 py-2.5 text-sm font-bold text-slate-700 ring-1 ring-slate-300 transition hover:bg-slate-100 disabled:opacity-50">{result || preview?.alreadyApplied ? 'Done' : 'Cancel'}</button>
          {!result && preview && !preview.alreadyApplied && <button type="button" onClick={handleApply} disabled={loading || saving || !preview.canApply} className="flex items-center justify-center gap-2 rounded-lg bg-violet-700 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-violet-600 disabled:cursor-not-allowed disabled:opacity-50">{saving && <LoaderCircle className="h-4 w-4 animate-spin" />}{saving ? 'Applying…' : totalDays > 0 ? `Apply and audit · ${totalDays} day${totalDays === 1 ? '' : 's'}` : 'Record review (no extension)'}</button>}
        </footer>
      </section>
    </div>
  );
}
