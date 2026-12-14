/**
 * AccountingRequisitionQueue
 *
 * The accounting desk's answer to "where do the requisitions go?"
 *
 * Requisitions are raised on the Requisitions page, but the first signature is
 * accounting's — and until now accounting had no reason to open that page. This
 * panel puts the queue on the accounting workspace, split into the requests
 * waiting on accounting and the ones accounting has already passed on, so a
 * cash request cannot sit unseen while a job waits for materials.
 *
 * Approvals are made here with the same API and the same stage-echo rule as the
 * Requisitions page (`expected_stage`), so a stale card is refused rather than
 * silently advancing the wrong step.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react';
import { useFeedback } from '../feedback/FeedbackProvider.jsx';
import { buildPrintFooter, footerText } from '../../../../shared/printDocument.js';

function formatNaira(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '0.00';
}

/** "3 days ago" beats a timestamp for judging how long somebody has waited. */
function waitedFor(isoDate, today) {
  if (!isoDate) return '';
  const created = String(isoDate).slice(0, 10);
  if (created >= today) return 'today';
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${created}T00:00:00Z`)) / 86400000);
  if (!Number.isFinite(days) || days <= 0) return 'today';
  return days === 1 ? '1 day' : `${days} days`;
}

export default function AccountingRequisitionQueue({ authFetch, refreshSystemData, hasRole, hasAssignedRole, today }) {
  const { notify } = useFeedback();
  // Exact roles only: management and Dev can open the accounting workspace but
  // cannot sign money stages on accounting's behalf.
  const canDecide = Boolean(hasAssignedRole ? hasAssignedRole(['Accounting']) : hasRole?.(['Accounting']));
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(new Map());

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const response = await authFetch('/api/inventory/requisitions', signal ? { signal } : undefined);
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || 'Requisitions could not be loaded.');
      const data = await response.json().catch(() => []);
      if (signal?.aborted) return;
      setRows(Array.isArray(data) ? data : []);
    } catch (loadError) {
      if (signal?.aborted) return;
      setError(loadError.message || 'Requisitions could not be loaded.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const { awaiting, forwarded } = useMemo(() => {
    const open = rows.filter((row) => !['Completed', 'Rejected'].includes(row.approval_stage));
    return {
      awaiting: open.filter((row) => row.approval_stage === 'Pending Accounting'),
      forwarded: open.filter((row) => row.approval_stage !== 'Pending Accounting')
    };
  }, [rows]);

  const decide = async (request, action) => {
    const id = request.id;
    if (pending.has(id)) return;
    setPending((current) => new Map(current).set(id, action));
    try {
      const body = await authFetch(
        `/api/inventory/requisitions/${encodeURIComponent(id)}/${action}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ expected_stage: request.approval_stage }),
          consumeResponse: async (response) => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) {
              const failure = new Error(payload.message || 'The decision could not be saved.');
              // A 409 means somebody else acted first: the list is stale and the
              // honest thing to do is reload it, not to retry blindly.
              failure.reload = response.status === 409;
              throw failure;
            }
            return payload;
          }
        }
      );
      notify(action === 'approve' ? `Requisition ${id} approved.` : `Requisition ${id} rejected.`, { type: 'success' });
      for (const warning of Array.isArray(body?.warnings) ? body.warnings : []) notify(warning, { type: 'error' });
      await load();
      try { await refreshSystemData?.(); } catch { /* the queue above is already fresh */ }
    } catch (decisionError) {
      notify(decisionError.message, { type: 'error' });
      if (decisionError.reload) await load();
    } finally {
      setPending((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
    }
  };

  const renderRow = (request, { actionable }) => {
    const busy = pending.get(request.id);
    return (
      <li key={request.id} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-bold text-slate-700">{request.id}</span>
              <span className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${request.type === 'Cash' ? 'bg-emerald-100 text-emerald-900' : 'bg-blue-100 text-blue-900'}`}>{request.type}</span>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-700">{request.approval_stage.replace('Pending ', '')}</span>
            </div>
            <p className="mt-1 break-words text-sm font-bold text-slate-900">{request.purpose}</p>
            <p className="mt-0.5 text-xs font-semibold text-slate-600">
              {request.department || 'No department'}
              {request.work_order_id ? ` · WO ${request.work_order_id}` : ''}
              {request.created_at ? ` · raised ${waitedFor(request.created_at, today)} ago` : ''}
            </p>
          </div>
          <div className="text-right">
            <p className="font-mono text-sm font-black text-slate-900">
              {request.type === 'Cash'
                // "NGN" rather than the naira glyph: the symbol is missing from
                // some installed fonts, and an amount without a currency is
                // ambiguous on a payment screen.
                ? (request.amount === undefined ? 'Restricted' : `NGN ${formatNaira(request.amount)}`)
                : 'Materials'}
            </p>
            {actionable && canDecide && (
              <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => decide(request, 'approve')}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-slate-900 px-3 text-xs font-bold text-white hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60"
                >
                  <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                  {busy === 'approve' ? 'Approving…' : 'Approve'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => decide(request, 'reject')}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 px-3 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:cursor-wait disabled:opacity-60"
                >
                  <XCircle aria-hidden="true" className="h-3.5 w-3.5" />
                  {busy === 'reject' ? 'Rejecting…' : 'Reject'}
                </button>
              </div>
            )}
          </div>
        </div>
      </li>
    );
  };

  return (
    <section aria-label="Requisition approval queue" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-black text-slate-900">Requisitions waiting on accounting</h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Cash and material requests are raised elsewhere and land here for the first signature. Approving passes the request to HR.
          </p>
        </div>
        <button
          type="button"
          onClick={() => load()}
          disabled={loading}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {error && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{error}</p>}

      <div className="mt-3 flex flex-wrap gap-2 text-xs font-bold">
        <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 ${awaiting.length ? 'bg-amber-100 text-amber-950' : 'bg-slate-100 text-slate-700'}`}>
          <Clock aria-hidden="true" className="h-3.5 w-3.5" /> {awaiting.length} awaiting your signature
        </span>
        <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">{forwarded.length} already passed on</span>
      </div>

      {loading && rows.length === 0 ? (
        <p role="status" className="mt-3 text-sm font-semibold text-slate-600">Loading requisitions…</p>
      ) : (
        <>
          {awaiting.length === 0 ? (
            <p className="mt-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-sm font-semibold text-slate-600">
              Nothing is waiting on accounting. {canDecide ? 'New requests will appear here as they are raised.' : ''}
            </p>
          ) : (
            <ul className="mt-3 list-none space-y-2 p-0">{awaiting.map((request) => renderRow(request, { actionable: true }))}</ul>
          )}

          {forwarded.length > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-bold uppercase tracking-wide text-slate-600">Already approved by accounting ({forwarded.length})</summary>
              <ul className="mt-2 space-y-2">{forwarded.map((request) => renderRow(request, { actionable: false }))}</ul>
            </details>
          )}
        </>
      )}

      <p className="mt-3 hidden border-t border-slate-200 pt-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500 print:block">
        {footerText(buildPrintFooter({ kind: 'form-c', period: today }))}
      </p>
    </section>
  );
}
