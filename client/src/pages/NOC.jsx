/**
 * NOC
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext, useMemo, useRef, useState } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import TicketActivityModal from '../components/TicketActivityModal.jsx';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { canEscalateTicket, isDispatchableTicket, isTechnicalTicket } from '../utils/ticketFilters.js';
import { Activity, AlertTriangle, History, LoaderCircle, Search, Wrench, X } from 'lucide-react';

const INITIAL_WORK_ORDER = { team_id: '', objective: '', location: '', assigned_materials: [] };

export default function NOC() {
  const { tickets, authFetch, refreshSystemData, teams, hasRole } = useContext(AppContext);
  const { confirm, notify } = useFeedback();
  const [convertTicket, setConvertTicket] = useState(null);
  const [woData, setWoData] = useState(INITIAL_WORK_ORDER);
  const [errorMessage, setErrorMessage] = useState('');
  const [isDispatching, setIsDispatching] = useState(false);
  const [escalatingTicketId, setEscalatingTicketId] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [activityTicket, setActivityTicket] = useState(null);
  // Escape closes the dispatch dialog unless the work order is being created.
  const dispatchDialogRef = useRef(null);
  useEscapeToClose(Boolean(convertTicket), () => { setConvertTicket(null); setErrorMessage(''); }, { enabled: !isDispatching, containerRef: dispatchDialogRef });

  const canEscalateTickets = typeof hasRole === 'function' && hasRole(['NOC', 'HOD NOC']);
  const networkTickets = useMemo(
    () => tickets.filter((ticket) => isTechnicalTicket(ticket) && isDispatchableTicket(ticket)),
    [tickets]
  );
  const kpis = useMemo(() => [
    { title: 'Critical Outages', value: networkTickets.filter((ticket) => ticket.priority === 'Critical').length, colorClass: 'text-red-600' },
    { title: 'Technical Tickets', value: networkTickets.length, colorClass: 'text-amber-600' },
    { title: 'Active Field Teams', value: teams.length, colorClass: 'text-blue-600' }
  ], [networkTickets, teams]);
  const filteredTickets = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLocaleLowerCase();
    return networkTickets.filter((ticket) => {
      const matchesSearch = !normalizedQuery || [
        ticket.external_ref, ticket.id, ticket.customer_name, ticket.title,
        ticket.query_type, ticket.category, ticket.location, ticket.description
      ].filter(Boolean).join(' ').toLocaleLowerCase().includes(normalizedQuery);
      const matchesStatus = statusFilter === 'all' || String(ticket.status || '').trim().toLowerCase() === statusFilter;
      const matchesPriority = priorityFilter === 'all' || String(ticket.priority || '').trim().toLowerCase() === priorityFilter;
      return matchesSearch && matchesStatus && matchesPriority;
    });
  }, [networkTickets, priorityFilter, searchQuery, statusFilter]);
  const hasActiveFilters = Boolean(searchQuery.trim()) || statusFilter !== 'all' || priorityFilter !== 'all';
  // Export exactly what the operator is looking at, so the CSV stays consistent
  // with the on-screen filter summary above the queue. The shared CSV writer
  // already neutralizes spreadsheet formulas and quotes delimiters.
  const ticketExportColumns = [
    { label: 'Ticket reference', value: (ticket) => ticket.external_ref || ticket.id || '' },
    { label: 'Internal ID', key: 'id' },
    { label: 'Customer', key: 'customer_name' },
    { label: 'Location', key: 'location' },
    { label: 'Technical category', value: (ticket) => ticket.query_type || ticket.category || '' },
    { label: 'Priority', key: 'priority' },
    { label: 'Status', key: 'status' },
    // Escalation is an action still available on Open/On Hold tickets; an
    // Escalated ticket has already been sent to Management for review.
    { label: 'Awaiting escalation', value: (ticket) => (canEscalateTicket(ticket) ? 'Yes' : 'No') }
  ];

  const clearFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setPriorityFilter('all');
  };

  const handleDispatchWO = async (event) => {
    event.preventDefault();
    if (!convertTicket || isDispatching) return;
    setErrorMessage('');
    setIsDispatching(true);
    try {
      const response = await authFetch(`/api/tickets/${encodeURIComponent(convertTicket.id)}/convert-to-work-order`, {
        method: 'POST',
        body: JSON.stringify(woData)
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The work order could not be dispatched.');

      setConvertTicket(null);
      setWoData(INITIAL_WORK_ORDER);
      notify(body.message || 'Work order dispatched to the field team.', { type: 'success' });
      try {
        await refreshSystemData();
      } catch {
        notify('The work order was dispatched, but the ticket list could not be refreshed. Refresh the page to confirm it appears.', { type: 'error' });
      }
    } catch (error) {
      setErrorMessage(error.message || 'The work order could not be dispatched.');
    } finally {
      setIsDispatching(false);
    }
  };

  const handleEscalate = async (ticket) => {
    const ticketLabel = ticket.external_ref || ticket.id;
    const shouldEscalate = await confirm({
      title: 'Escalate ticket?',
      message: `Escalate ${ticketLabel} to Management for review? Its status and priority will be updated.`,
      confirmLabel: 'Escalate ticket',
      tone: 'danger'
    });
    if (!shouldEscalate || escalatingTicketId) return;

    setErrorMessage('');
    setEscalatingTicketId(ticket.id);
    try {
      const response = await authFetch(`/api/tickets/${encodeURIComponent(ticket.id)}/escalate`, { method: 'PATCH' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The ticket could not be escalated.');
      notify(body.message === 'Ticket is already escalated.' ? body.message : 'Ticket escalated to Management.', { type: 'success' });
      try {
        await refreshSystemData();
      } catch {
        notify('The ticket was escalated, but the queue could not be refreshed. Refresh the page to confirm its new status.', { type: 'error' });
      }
    } catch (error) {
      setErrorMessage(error.message || 'The ticket could not be escalated.');
    } finally {
      setEscalatingTicketId(null);
    }
  };

  const openDispatchDialog = (ticket) => {
    setErrorMessage('');
    setWoData({
      ...INITIAL_WORK_ORDER,
      objective: `Investigate ${ticket.query_type || ticket.category || 'network fault'}`,
      location: ticket.location || ''
    });
    setConvertTicket(ticket);
  };

  return (
    <ModuleLayout
      print
      title="NOC Operations"
      subtitle="Monitor dispatchable network faults, review ticket history, and coordinate field response"
      icon={<Activity aria-hidden="true" className="h-6 w-6" />}
      kpis={kpis}
      compactKpis
      csvExport={{
        filename: 'noc-dispatch-queue',
        label: 'Export queue',
        rows: filteredTickets,
        columns: ticketExportColumns
      }}
      filterBar={(
        <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-end">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search NOC dispatch queue</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              aria-label="Search NOC dispatch queue"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search ticket, customer, fault, or location"
              className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            />
          </label>
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-end lg:w-auto">
            <label className="min-w-0 flex-1 sm:min-w-36">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Status</span>
              <select
                aria-label="Filter NOC tickets by status"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                <option value="all">All active statuses</option>
                <option value="open">Open</option>
                <option value="escalated">Escalated</option>
                <option value="on hold">On hold</option>
              </select>
            </label>
            <label className="min-w-0 flex-1 sm:min-w-36">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Priority</span>
              <select
                aria-label="Filter NOC tickets by priority"
                value={priorityFilter}
                onChange={(event) => setPriorityFilter(event.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                <option value="all">All priorities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </label>
            <button
              type="button"
              onClick={clearFilters}
              disabled={!hasActiveFilters}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X aria-hidden="true" className="h-4 w-4" />
              Clear filters
            </button>
          </div>
          <p className="shrink-0 text-xs font-semibold text-slate-600" role="status" aria-live="polite">
            Showing {filteredTickets.length} of {networkTickets.length} dispatchable technical tickets
          </p>
        </div>
      )}
    >
      {errorMessage && !convertTicket && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm custom-scrollbar">
        <table className="erp-readable-table w-full min-w-[920px] text-left text-sm">
          <thead className="border-b bg-slate-50">
            <tr>
              <th scope="col" className="p-3">Ticket ID</th>
              <th scope="col" className="p-3">Fault Location / Client</th>
              <th scope="col" className="p-3">Technical Category</th>
              <th scope="col" className="p-3">Priority</th>
              <th scope="col" className="p-3 text-center">Status</th>
              <th scope="col" className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredTickets.map((ticket) => {
              const ticketLabel = ticket.external_ref || ticket.id;
              const isEscalating = escalatingTicketId === ticket.id;
              return (
                <tr key={ticket.id} className="hover:bg-slate-50">
                  <td className="p-3 font-mono font-bold text-slate-700">{ticketLabel}</td>
                  <td className="p-3">
                    <p className="font-bold text-slate-900">{ticket.customer_name || 'Unidentified customer'}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{ticket.location || 'Location not recorded'}</p>
                  </td>
                  <td className="p-3">
                    <span className={`rounded border px-2 py-0.5 text-xs font-medium ${ticket.category === 'Fiber Cut' ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 bg-slate-100 text-slate-700'}`}>
                      {ticket.query_type || ticket.category || 'Technical issue'}
                    </span>
                  </td>
                  <td className="p-3">
                    <span className={`inline-flex items-center gap-1 text-xs font-bold ${ticket.priority === 'Critical' ? 'text-red-700' : ticket.priority === 'High' ? 'text-amber-700' : 'text-slate-700'}`}>
                      {ticket.priority === 'Critical' && <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />}
                      {ticket.priority || 'Unassigned'}
                    </span>
                  </td>
                  <td className="p-3 text-center"><span className="rounded bg-blue-50 px-2 py-1 text-xs font-bold text-blue-800">{ticket.status}</span></td>
                  <td className="p-3">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <button
                        type="button"
                        aria-label={`View activity for ${ticketLabel}`}
                        onClick={() => setActivityTicket(ticket)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-voix-500"
                      >
                        <History aria-hidden="true" className="h-3.5 w-3.5" /> History
                      </button>
                      {canEscalateTickets && canEscalateTicket(ticket) && (
                        <button
                          type="button"
                          aria-label={`Escalate ticket ${ticketLabel}`}
                          disabled={Boolean(escalatingTicketId)}
                          onClick={() => handleEscalate(ticket)}
                          className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-800 transition hover:bg-rose-100 focus-visible:ring-2 focus-visible:ring-rose-500 disabled:cursor-wait disabled:opacity-60"
                        >
                          {isEscalating ? <LoaderCircle aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />}
                          Escalate
                        </button>
                      )}
                      {isDispatchableTicket(ticket) && (
                        <button
                          type="button"
                          aria-label={`Dispatch ticket ${ticketLabel}`}
                          disabled={isDispatching}
                          onClick={() => openDispatchDialog(ticket)}
                          className="inline-flex items-center gap-1 rounded bg-amber-600 px-2.5 py-1.5 text-xs font-bold text-white transition hover:bg-amber-500 focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-wait disabled:opacity-60"
                        >
                          <Wrench aria-hidden="true" className="h-3.5 w-3.5" /> Dispatch
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {filteredTickets.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-sm font-medium text-slate-600">
                  {networkTickets.length === 0
                    ? 'No dispatchable technical tickets are waiting in the queue.'
                    : 'No tickets match these filters. Clear the filters or try another search.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {convertTicket && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4">
          <div ref={dispatchDialogRef} role="dialog" aria-modal="true" aria-labelledby="noc-dispatch-title" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-5 shadow-2xl sm:p-6">
            <h2 id="noc-dispatch-title" className="text-lg font-extrabold text-slate-950">Dispatch work order</h2>
            <p className="mt-1 text-sm text-slate-600">Assign <span className="font-mono font-bold">{convertTicket.external_ref || convertTicket.id}</span> to an active field team.</p>
            {errorMessage && <div role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleDispatchWO} aria-busy={isDispatching} className="mt-4 space-y-4">
              <label htmlFor="noc-dispatch-team" className="block text-xs font-bold text-slate-800">
                Active field team
                <select
                  id="noc-dispatch-team"
                  required
                  disabled={isDispatching || teams.length === 0}
                  value={woData.team_id}
                  onChange={(event) => setWoData((current) => ({ ...current, team_id: event.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm font-semibold text-slate-900 disabled:cursor-not-allowed disabled:bg-slate-100"
                >
                  <option value="">Select active daily team…</option>
                  {teams.map((team) => <option key={team.id} value={team.id}>{team.name || team.id}</option>)}
                </select>
              </label>
              {teams.length === 0 && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">No active field teams are available. Mobilize a team in Fiber before dispatching.</p>}
              <label htmlFor="noc-work-order-objective" className="block text-xs font-bold text-slate-800">
                Work objective
                <input
                  id="noc-work-order-objective"
                  type="text"
                  required
                  maxLength={200}
                  disabled={isDispatching}
                  value={woData.objective}
                  onChange={(event) => setWoData((current) => ({ ...current, objective: event.target.value }))}
                  placeholder="Describe the repair or investigation"
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm font-medium text-slate-900 placeholder:text-slate-500 disabled:cursor-wait disabled:opacity-60"
                />
              </label>
              <label htmlFor="noc-work-order-location" className="block text-xs font-bold text-slate-800">
                Location details
                <input
                  id="noc-work-order-location"
                  type="text"
                  maxLength={300}
                  disabled={isDispatching}
                  value={woData.location}
                  onChange={(event) => setWoData((current) => ({ ...current, location: event.target.value }))}
                  placeholder="Optional—defaults to the ticket location"
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm font-medium text-slate-900 placeholder:text-slate-500 disabled:cursor-wait disabled:opacity-60"
                />
              </label>
              <div className="flex flex-col-reverse justify-end gap-2 border-t border-slate-200 pt-4 sm:flex-row">
                <button type="button" disabled={isDispatching} onClick={() => { setConvertTicket(null); setErrorMessage(''); }} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isDispatching || teams.length === 0} className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-500 disabled:cursor-wait disabled:opacity-60">
                  {isDispatching && <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />}
                  {isDispatching ? 'Dispatching…' : 'Issue work order'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {activityTicket && <TicketActivityModal ticket={activityTicket} authFetch={authFetch} onClose={() => setActivityTicket(null)} />}
    </ModuleLayout>
  );
}
