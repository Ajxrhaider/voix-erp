/**
 * AttentionPanel
 *
 * A compact "what will bite us today" strip for pages that are not the Service
 * Levels report itself — the dashboard and the executive summary. It reads the
 * tickets already loaded in `AppContext` (no extra request), runs the shared SLA
 * engine over them and shows the three worst offenders with a link into the
 * full report.
 *
 * Design: quiet when there is nothing to say. If every ticket is inside its
 * window the panel renders a single green line, not an empty table — a manager
 * opening the dashboard should be able to trust a blank panel.
 */
import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, CheckCircle2, Clock } from 'lucide-react';
import { evaluateTicketSla, formatSlaDuration } from '../../../../shared/sla.js';

const OPEN_STATUSES = new Set(['open', 'escalated', 'on hold', 'in progress']);
// A ticket that a technician has already picked up (in progress / escalated /
// on hold) has had its first response. The shared response clock only knows
// statuses that record an answer, so it counted a live, worked ticket as "no
// first response" and pushed it into this panel on the strength of a response
// that had in fact happened. Response-clock breaches are therefore evaluated
// against open tickets only.
const AWAITING_FIRST_RESPONSE = new Set(['open']);
const PREVIEW_LIMIT = 3;

/**
 * Pick the tickets that deserve attention, worst first.
 *
 * "Worst" is: already breached, then at risk, then the smallest remaining window.
 * A blown first-response promise promotes an otherwise healthy ticket, because
 * the customer is the one keeping score.
 */
export function selectTicketsNeedingAttention(tickets = [], { now = Date.now(), limit = PREVIEW_LIMIT } = {}) {
  const rows = [];
  for (const ticket of Array.isArray(tickets) ? tickets : []) {
    const status = String(ticket?.status || '').trim().toLowerCase();
    if (!OPEN_STATUSES.has(status)) continue;
    const sla = evaluateTicketSla(ticket, { now });
    if (!sla) continue;
    const responseBreached = AWAITING_FIRST_RESPONSE.has(status) && sla.response_state === 'breached';
    const urgent = sla.state === 'breached' || sla.state === 'at_risk' || responseBreached;
    if (!urgent) continue;
    rows.push({ ticket, sla });
  }
  const rank = (row) => {
    if (row.sla.state === 'breached') return 0;
    if (row.sla.state === 'at_risk') return 1;
    return 2;
  };
  rows.sort((left, right) => rank(left) - rank(right)
    || left.sla.remaining_minutes - right.sla.remaining_minutes);
  return { total: rows.length, rows: rows.slice(0, Math.max(1, limit)) };
}

export default function AttentionPanel({ tickets = [], className = '' }) {
  // `now` is captured once per mount: this panel is a snapshot, and a clock that
  // ticks underneath a manager reading a dashboard is more distracting than
  // useful. The Service Levels page owns the live countdown.
  const [now] = useState(() => Date.now());
  const { total, rows } = useMemo(
    () => selectTicketsNeedingAttention(tickets, { now }),
    [tickets, now]
  );

  if (total === 0) {
    return (
      <section aria-labelledby="attention-title" className={`rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 sm:p-5 ${className}`}>
        <h2 id="attention-title" className="flex items-center gap-2 text-sm font-black text-emerald-900">
          <CheckCircle2 aria-hidden="true" className="h-4 w-4" /> Service levels
        </h2>
        <p className="mt-1 text-sm text-emerald-900">
          Every open ticket is inside its committed response and restoration window.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="attention-title" className={`rounded-xl border border-amber-200 bg-white p-4 shadow-sm sm:p-5 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="attention-title" className="flex items-center gap-2 text-sm font-black text-slate-900">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 text-amber-600" />
          Needs attention
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">{total}</span>
        </h2>
        <Link to="/sla" className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs font-bold text-voix-800 hover:bg-voix-50">
          Service Levels <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
        </Link>
      </div>
      <ul className="mt-3 divide-y divide-slate-100">
        {rows.map(({ ticket, sla }) => {
          const breached = sla.state === 'breached';
          return (
            <li key={ticket.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-slate-900">
                  <span className="font-mono text-xs">{ticket.id}</span> · {ticket.customer_name || 'Customer'}
                </p>
                <p className="truncate text-xs text-slate-600">{ticket.title || ticket.category || 'Customer query'}</p>
              </div>
              <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset ${
                breached ? 'bg-rose-100 text-rose-900 ring-rose-200' : 'bg-amber-100 text-amber-900 ring-amber-200'
              }`}>
                <Clock aria-hidden="true" className="h-3 w-3" />
                {breached
                  ? `${formatSlaDuration(Math.abs(sla.remaining_minutes))} over`
                  : AWAITING_FIRST_RESPONSE.has(String(ticket?.status || '').trim().toLowerCase()) && sla.response_state === 'breached'
                    ? 'No first response'
                    : `${formatSlaDuration(sla.remaining_minutes)} left`}
              </span>
            </li>
          );
        })}
      </ul>
      {total > rows.length && (
        <p className="mt-2 text-[11px] text-slate-500">
          {total - rows.length} more ticket{total - rows.length === 1 ? '' : 's'} on the Service Levels report.
        </p>
      )}
    </section>
  );
}
