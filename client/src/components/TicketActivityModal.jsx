/**
 * Ticket Activity Modal
 *
 * Shared UI building block reused across modules.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useEffect, useRef, useState } from 'react';
import { History, LoaderCircle, X } from 'lucide-react';

const ACTIVITY_LABELS = {
  ticket_created: 'Ticket created',
  ticket_escalated: 'Ticket escalated',
  work_order_dispatched: 'Work order dispatched',
  work_order_completed: 'Work order completed',
  ticket_status_updated: 'Ticket status updated'
};

function activityTimestamp(value) {
  if (typeof value !== 'string' || !value) return 'Time unavailable';
  const normalized = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export default function TicketActivityModal({ ticket, authFetch, onClose }) {
  const [activity, setActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!ticket) return undefined;
    const controller = new AbortController();
    let active = true;
    setActivity([]);
    setError('');
    setLoading(true);

    authFetch(`/api/tickets/${encodeURIComponent(ticket.id)}/activity`, { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message || 'Ticket activity could not be loaded.');
        if (!Array.isArray(body)) throw new Error('Ticket activity returned an invalid response.');
        if (active) setActivity(body);
      })
      .catch((loadError) => {
        if (active && !controller.signal.aborted) {
          setError(loadError.message || 'Ticket activity could not be loaded.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [authFetch, ticket]);

  useEffect(() => {
    const opener = document.activeElement;
    closeButtonRef.current?.focus();

    const handleDialogKeys = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll('button:not([disabled])');
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleDialogKeys);
    return () => {
      document.removeEventListener('keydown', handleDialogKeys);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  if (!ticket) return null;
  const ticketLabel = ticket.external_ref || ticket.id;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-3 sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ticket-activity-title"
        aria-busy={loading}
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl bg-white p-5 shadow-2xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-3">
          <div>
            <h2 id="ticket-activity-title" className="flex items-center gap-2 text-lg font-extrabold text-slate-950"><History aria-hidden="true" className="h-4 w-4 text-voix-700" />Ticket activity</h2>
            <p className="mt-1 text-xs text-slate-600">{ticketLabel} · {ticket.customer_name || 'Unidentified customer'}</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="Close ticket activity"
            onClick={() => onClose?.()}
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-voix-500"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        {error && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{error}</p>}
        {loading && <p role="status" className="mt-4 flex items-center gap-2 text-sm font-semibold text-slate-600"><LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />Loading ticket activity…</p>}
        {!loading && !error && activity.length === 0 && <p role="status" className="mt-4 rounded-lg bg-slate-50 px-3 py-4 text-sm text-slate-600">No tracked activity is available for this ticket yet.</p>}
        {activity.length > 0 && (
          <ol className="mt-4 space-y-3" aria-label="Ticket activity history">
            {activity.map((event) => (
              <li key={event.id} className="relative rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-sm font-bold text-slate-900">{ACTIVITY_LABELS[event.action] || 'Ticket updated'}</p>
                  <time className="text-[10px] font-medium text-slate-600">{activityTimestamp(event.created_at)}</time>
                </div>
                <p className="mt-1 text-xs text-slate-700">
                  {event.from_status && event.to_status ? `${event.from_status} → ${event.to_status}` : event.to_status || 'Activity recorded'}
                  {event.category ? ` · Category: ${event.category}` : ''}
                  {event.priority ? ` · Priority: ${event.priority}` : ''}
                  {event.work_order_id ? ` · Work order ${event.work_order_id}` : ''}
                </p>
                <p className="mt-1 text-[10px] text-slate-600">By {event.actor_label || 'System'}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
