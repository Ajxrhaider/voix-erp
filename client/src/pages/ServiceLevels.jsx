/**
 * ServiceLevels
 *
 * The service-level clock for the support desk: which tickets are inside their
 * committed window, which are about to miss it, and how this month compares with
 * the commitment printed in the customer-care manual.
 *
 * Everything numeric on this page comes from `/api/sla/summary`, which evaluates
 * the tickets with the same `shared/sla.js` engine the browser uses for the
 * countdown — so the table and the counters can never disagree.
 */
import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { Timer, AlertTriangle, CheckCircle2, RefreshCw, ExternalLink, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  DEFAULT_SLA_POLICY,
  evaluateTicketSla,
  formatSlaDuration,
  summariseSla
} from '../../../shared/sla.js';
import { getBusinessIsoDate } from '../utils/billingDates.js';

const STATE_STYLES = {
  breached: { label: 'Breached', badge: 'bg-rose-100 text-rose-900 ring-rose-200', bar: 'bg-rose-500' },
  at_risk: { label: 'At risk', badge: 'bg-amber-100 text-amber-900 ring-amber-200', bar: 'bg-amber-500' },
  on_track: { label: 'On track', badge: 'bg-emerald-100 text-emerald-900 ring-emerald-200', bar: 'bg-emerald-500' },
  met: { label: 'Met', badge: 'bg-slate-100 text-slate-700 ring-slate-200', bar: 'bg-slate-400' }
};

const STATE_FILTERS = [
  { id: 'all', label: 'All tickets' },
  { id: 'breached', label: 'Breached' },
  { id: 'at_risk', label: 'At risk' },
  { id: 'on_track', label: 'On track' },
  { id: 'met', label: 'Closed in time' }
];

const WINDOW_OPTIONS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' }
];

/** "3h 20m" style remaining time, or the overdue amount with a sign. */
function remainingLabel(minutes) {
  const value = Number(minutes) || 0;
  return value < 0 ? `${formatSlaDuration(Math.abs(value))} over` : `${formatSlaDuration(value)} left`;
}

export default function ServiceLevels() {
  const { authFetch } = useContext(AppContext);
  const [report, setReport] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [days, setDays] = useState(90);
  const [includeClosed, setIncludeClosed] = useState(true);
  const [stateFilter, setStateFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [now, setNow] = useState(() => Date.now());

  // A live clock keeps the countdowns honest without refetching the whole report
  // every second; the API result is re-evaluated against "now" in the browser.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    setIsLoading(true);
    setError('');
    try {
      const response = await authFetch(`/api/sla/summary?days=${days}&includeClosed=${includeClosed}`);
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The service-level report could not be loaded.');
      setReport(body);
    } catch (loadError) {
      setError(loadError.message || 'The service-level report could not be loaded.');
      setReport(null);
    } finally {
      setIsLoading(false);
    }
  }, [authFetch, days, includeClosed]);

  useEffect(() => { load(); }, [load]);

  // Re-evaluate on the ticking clock so a ticket that goes past its window while
  // the page is open turns red on its own.
  const tickets = useMemo(() => {
    const rows = Array.isArray(report?.tickets) ? report.tickets : [];
    return rows.map((ticket) => ({ ...ticket, sla: evaluateTicketSla(ticket, { now }) }));
  }, [report, now]);

  const summary = useMemo(() => summariseSla(tickets), [tickets]);
  const policy = report?.policy || DEFAULT_SLA_POLICY;

  const visibleTickets = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return tickets
      .filter((ticket) => stateFilter === 'all' || ticket.sla?.state === stateFilter)
      .filter((ticket) => !query || [ticket.id, ticket.customer_name, ticket.title, ticket.category, ticket.assigned_to]
        .some((value) => String(value || '').toLowerCase().includes(query)))
      .sort((left, right) => {
        // Most urgent first: breaches, then risk, then soonest due.
        const rank = { breached: 0, at_risk: 1, on_track: 2, met: 3 };
        const byState = (rank[left.sla?.state] ?? 4) - (rank[right.sla?.state] ?? 4);
        if (byState !== 0) return byState;
        return Date.parse(left.sla?.resolution_due_at || 0) - Date.parse(right.sla?.resolution_due_at || 0);
      });
  }, [tickets, stateFilter, searchQuery]);

  const kpis = useMemo(() => [
    {
      title: 'Breached now',
      value: summary.breached,
      colorClass: summary.breached > 0 ? 'text-rose-600' : 'text-slate-900'
    },
    {
      title: 'At risk (75% used)',
      value: summary.at_risk,
      colorClass: summary.at_risk > 0 ? 'text-amber-600' : 'text-slate-900'
    },
    {
      title: 'Compliance (closed)',
      value: summary.compliance_rate === null ? '—' : `${summary.compliance_rate}%`,
      colorClass: summary.compliance_rate === null
        ? 'text-slate-500'
        : summary.compliance_rate >= 90 ? 'text-emerald-600' : 'text-rose-600'
    },
    {
      title: 'Avg. time to close',
      value: summary.average_resolution_minutes === null
        ? '—'
        : formatSlaDuration(summary.average_resolution_minutes),
      colorClass: 'text-slate-900'
    }
  ], [summary]);

  const csvExport = useMemo(() => ({
    filename: `sla-report-${getBusinessIsoDate()}`,
    label: 'Export SLA report',
    rows: visibleTickets.map((ticket) => ({
      ticket_id: ticket.id,
      customer: ticket.customer_name || '',
      title: ticket.title || '',
      priority: ticket.sla?.priority || ticket.priority || '',
      status: ticket.status || '',
      state: ticket.sla?.state || 'no clock',
      opened: ticket.sla?.opened_at || '',
      response_due: ticket.sla?.response_due_at || '',
      resolution_due: ticket.sla?.resolution_due_at || '',
      elapsed_minutes: ticket.sla?.elapsed_minutes ?? '',
      remaining_minutes: ticket.sla?.remaining_minutes ?? '',
      response_state: ticket.sla?.response_state || '',
      assigned_to: ticket.assigned_to || ''
    })),
    columns: [
      { key: 'ticket_id', label: 'Ticket' },
      { key: 'customer', label: 'Customer' },
      { key: 'title', label: 'Title' },
      { key: 'priority', label: 'Priority' },
      { key: 'status', label: 'Status' },
      { key: 'state', label: 'SLA state' },
      { key: 'opened', label: 'Opened (UTC)' },
      { key: 'response_due', label: 'Response due (UTC)' },
      { key: 'resolution_due', label: 'Resolution due (UTC)' },
      { key: 'elapsed_minutes', label: 'Business minutes used' },
      { key: 'remaining_minutes', label: 'Business minutes left' },
      { key: 'response_state', label: 'Response' },
      { key: 'assigned_to', label: 'Owner' }
    ]
  }), [visibleTickets]);

  return (
    <ModuleLayout
      print
      title="Service Levels"
      badgeText={`${policy.length} commitments`}
      subtitle="The clock behind every customer query: committed response and restoration windows by priority, with breach reporting that uses business hours."
      icon={<Timer className="h-6 w-6" />}
      kpis={kpis}
      compactKpis
      csvExport={csvExport}
      headerActions={(
        <button
          type="button"
          onClick={load}
          disabled={isLoading}
          className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-50"
        >
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          {isLoading ? 'Refreshing' : 'Refresh'}
        </button>
      )}
      filterBar={(
        <div className="no-print flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-center">
          <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
            Window
            <select
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
              className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm font-semibold text-slate-900"
            >
              {WINDOW_OPTIONS.map((option) => (
                <option key={option.days} value={option.days}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700">
            <input
              type="checkbox"
              checked={includeClosed}
              onChange={(event) => setIncludeClosed(event.target.checked)}
              className="h-4 w-4 rounded border-slate-400"
            />
            Include closed tickets
          </label>
          <div className="relative min-w-0 flex-1 sm:min-w-[16rem]">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Ticket, customer, category or owner"
              aria-label="Search tickets by reference, customer, category or owner"
              className="min-h-10 w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500"
            />
          </div>
          <div role="group" aria-label="Filter by SLA state" className="flex flex-wrap gap-1">
            {STATE_FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={stateFilter === filter.id}
                onClick={() => setStateFilter(filter.id)}
                className={`min-h-10 rounded-lg px-3 py-2 text-xs font-bold transition ${
                  stateFilter === filter.id ? 'bg-slate-950 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {filter.label}
              </button>
            ))}
          </div>
        </div>
      )}
    >
      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-900">
          {error}
          <button type="button" onClick={load} className="ml-2 underline">Try again</button>
        </div>
      )}

      {/* Policy table: the commitment being measured, in policy order. */}
      <section aria-labelledby="sla-policy-title" className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 id="sla-policy-title" className="text-sm font-black text-slate-900">The commitment by priority</h2>
        <p className="mt-1 text-xs text-slate-600">
          Measured in business hours (Mon–Sat, 08:00–18:00 WAT). Nights and Sundays do not count against the desk,
          and a ticket that closes inside its window stays “Met” for good.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="erp-readable-table w-full min-w-[620px] text-left text-sm">
            <caption className="sr-only">Response and resolution targets by priority with this period’s performance</caption>
            <thead>
              <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-600">
                <th scope="col" className="py-2 pr-3">Priority</th>
                <th scope="col" className="py-2 pr-3">First response</th>
                <th scope="col" className="py-2 pr-3">Restore service</th>
                <th scope="col" className="py-2 pr-3">In window</th>
                <th scope="col" className="py-2 pr-3">Breached</th>
                <th scope="col" className="py-2">Met</th>
              </tr>
            </thead>
            <tbody>
              {policy.map((entry) => {
                const stats = (report?.by_priority || []).find((row) => row.priority === entry.priority)
                  || { total: 0, breached: 0, at_risk: 0, met: 0 };
                return (
                  <tr key={entry.priority} className="border-b border-slate-100 last:border-0">
                    <th scope="row" className="py-2 pr-3 font-bold text-slate-900">{entry.priority}</th>
                    <td className="py-2 pr-3 text-slate-700">{formatSlaDuration(entry.responseMinutes)}</td>
                    <td className="py-2 pr-3 text-slate-700">{entry.label} ({formatSlaDuration(entry.resolutionMinutes)})</td>
                    <td className="py-2 pr-3 text-slate-700">{stats.total}</td>
                    <td className={`py-2 pr-3 font-bold ${stats.breached > 0 ? 'text-rose-700' : 'text-slate-700'}`}>{stats.breached}</td>
                    <td className="py-2 text-emerald-700">{stats.met}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="sla-tickets-title" className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-4">
          <div>
            <h2 id="sla-tickets-title" className="text-sm font-black text-slate-900">Tickets by urgency</h2>
            <p aria-live="polite" className="mt-1 text-xs text-slate-600">
              {isLoading ? 'Loading tickets…' : `${visibleTickets.length} of ${tickets.length} ticket${tickets.length === 1 ? '' : 's'} shown`}
              {summary.response_breached > 0 && ` · ${summary.response_breached} missed the first-response promise`}
            </p>
          </div>
          <Link to="/cs" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-slate-950 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800">
            Open the query board <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
          </Link>
        </div>

        {isLoading && !report ? (
          <p role="status" className="p-6 text-center text-sm font-semibold text-slate-600">Loading the service-level report…</p>
        ) : visibleTickets.length === 0 ? (
          <p role="status" className="p-6 text-center text-sm font-semibold text-slate-600">
            {tickets.length === 0
              ? 'No tickets were opened in this window.'
              : 'No ticket matches this filter and search.'}
          </p>
        ) : (
          <>
            {/* Desktop: a scannable table. */}
            <div className="hidden overflow-x-auto md:block">
              <table className="erp-readable-table w-full min-w-[860px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-600">
                    <th scope="col" className="p-3">Ticket</th>
                    <th scope="col" className="p-3">Priority</th>
                    <th scope="col" className="p-3">State</th>
                    <th scope="col" className="p-3">Window used</th>
                    <th scope="col" className="p-3">Resolution due</th>
                    <th scope="col" className="p-3">Owner</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleTickets.map((ticket) => {
                    const sla = ticket.sla;
                    const style = STATE_STYLES[sla?.state] || STATE_STYLES.on_track;
                    const usedPercent = Math.min(100, Math.round((sla?.consumed_ratio || 0) * 100));
                    return (
                      <tr key={ticket.id} className="border-b border-slate-100 align-top last:border-0">
                        <th scope="row" className="p-3 font-normal">
                          <span className="block font-mono text-xs font-bold text-slate-900">{ticket.id}</span>
                          <span className="mt-0.5 block max-w-[22rem] truncate text-xs text-slate-700">{ticket.title || ticket.category || 'Customer query'}</span>
                          <span className="block text-[11px] text-slate-500">{ticket.customer_name}</span>
                        </th>
                        <td className="p-3 text-slate-800">{sla?.priority || ticket.priority}</td>
                        <td className="p-3">
                          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset ${style.badge}`}>
                            {sla?.state === 'breached' && <AlertTriangle aria-hidden="true" className="h-3 w-3" />}
                            {sla?.state === 'met' && <CheckCircle2 aria-hidden="true" className="h-3 w-3" />}
                            {style.label}
                          </span>
                        </td>
                        <td className="p-3">
                          <div
                            role="progressbar"
                            aria-valuenow={usedPercent}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={`${usedPercent}% of the ${sla?.priority} window used`}
                            className="h-1.5 w-32 overflow-hidden rounded-full bg-slate-200"
                          >
                            <div className={`h-full ${style.bar}`} style={{ width: `${usedPercent}%` }} />
                          </div>
                          <span className="mt-1 block text-[11px] text-slate-600">{remainingLabel(sla?.remaining_minutes)}</span>
                        </td>
                        <td className="p-3 text-xs text-slate-700">
                          {sla?.resolution_due_at
                            ? new Date(sla.resolution_due_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })
                            : '—'}
                        </td>
                        <td className="p-3 text-xs text-slate-700">{ticket.assigned_to || <span className="text-slate-500">Unassigned</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile: cards, because a six-column table is unreadable on a phone. */}
            <ul className="divide-y divide-slate-100 md:hidden">
              {visibleTickets.map((ticket) => {
                const sla = ticket.sla;
                const style = STATE_STYLES[sla?.state] || STATE_STYLES.on_track;
                const usedPercent = Math.min(100, Math.round((sla?.consumed_ratio || 0) * 100));
                return (
                  <li key={ticket.id} className="space-y-2 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-bold text-slate-900">{ticket.id}</p>
                        <p className="truncate text-sm font-semibold text-slate-800">{ticket.title || ticket.category || 'Customer query'}</p>
                        <p className="truncate text-xs text-slate-600">{ticket.customer_name}</p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset ${style.badge}`}>{style.label}</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div className={`h-full ${style.bar}`} style={{ width: `${usedPercent}%` }} />
                    </div>
                    <div className="flex flex-wrap justify-between gap-1 text-[11px] text-slate-600">
                      <span>{sla?.priority} · {remainingLabel(sla?.remaining_minutes)}</span>
                      <span>{sla?.resolution_due_at ? new Date(sla.resolution_due_at).toLocaleString('en-NG', { dateStyle: 'short', timeStyle: 'short' }) : 'No clock'}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      <p className="no-print mt-3 text-[11px] text-slate-500">
        Generated {report?.generated_at ? new Date(report.generated_at).toLocaleString('en-NG') : '—'} · values refresh every 30 seconds ·
        counts exclude tickets opened before the selected window.
        {summary.open > 0 && ` ${summary.open} ticket${summary.open === 1 ? '' : 's'} still open.`}
      </p>
    </ModuleLayout>
  );
}
