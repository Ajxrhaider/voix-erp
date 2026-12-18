/**
 * Tickets (legacy, unrouted)
 *
 * An earlier standalone implementation of the log / close / dispatch flow that
 * the Customer Service module (`/cs`, `client/src/pages/CustomerService.jsx`)
 * supersedes. There is no route for it and no navigation entry, by design:
 * exposing it would give staff two overlapping ticket boards that disagree on
 * the same data. It stays in the tree so its UI tests keep covering the shared
 * ticket/downtime logic the Customer Service page relies on.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useMemo, useRef, useState, useContext } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import CustomerGroupScopeSelect from '../components/CRM/CustomerGroupScopeSelect';
import DowntimeCreditReviewModal from '../components/CRM/DowntimeCreditReviewModal.jsx';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { canEscalateTicket, isDispatchableTicket } from '../utils/ticketFilters.js';
import { formatDowntimeDuration, getElapsedDowntimeSeconds, localDateTimeToIso, toLocalDateTimeValue } from '../utils/downtime.js';
import { getBusinessIsoDate } from '../utils/billingDates.js';
import { AlertCircle, Plus, Wrench, Search, X } from 'lucide-react';

const blankTicketForm = () => ({
  date_received: getBusinessIsoDate(),
  time_received: '',
  customer_ip: '',
  customer_name: '',
  query_type: '',
  location: '',
  service_type: 'FTTH',
  description: '',
  whatsapp_sos_sent: false,
  assigned_to: '',
  priority: 'Medium',
  scope_group_ids: [],
  is_full_outage: false,
  outage_start_at: ''
});

export default function Tickets() {
  const { tickets, teams, authFetch, refreshSystemData, hasRole, user } = useContext(AppContext);
  const { confirm, notify } = useFeedback();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [closingTicket, setClosingTicket] = useState(null);
  const [reviewingDowntimeTicket, setReviewingDowntimeTicket] = useState(null);
  const [convertingTicket, setConvertingTicket] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  // Escape closes the top-most ticket dialog; a save in flight keeps it open.
  const createDialogRef = useRef(null);
  const closeDialogRef = useRef(null);
  const dispatchDialogRef = useRef(null);
  useEscapeToClose(isModalOpen, () => { setIsModalOpen(false); setFormData(blankTicketForm()); setErrorMessage(''); }, { enabled: !isSaving, containerRef: createDialogRef });
  useEscapeToClose(Boolean(closingTicket), () => { setClosingTicket(null); setErrorMessage(''); }, { enabled: !isSaving, containerRef: closeDialogRef });
  useEscapeToClose(Boolean(convertingTicket), () => { setConvertingTicket(null); setErrorMessage(''); }, { enabled: !isSaving, containerRef: dispatchDialogRef });
  const [ticketSearch, setTicketSearch] = useState('');
  const [ticketStatusFilter, setTicketStatusFilter] = useState('active');

  const [formData, setFormData] = useState(blankTicketForm);

  const [woData, setWoData] = useState({ team_id: '', objective: '', location: '' });
  const closingDowntimeSeconds = closingTicket?.is_full_outage
    ? getElapsedDowntimeSeconds(closingTicket.outage_start_at, closingTicket.outage_restored_at)
    : null;
  const canOverrideTicketStatus = hasRole(['Management']);

  const readResponse = async (response, fallback) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || fallback);
    return body;
  };

  const handleCreateTicket = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    setIsSaving(true);
    try {
      const response = await authFetch('/api/tickets', {
        method: 'POST',
        body: JSON.stringify({
          ...formData,
          outage_start_at: formData.is_full_outage ? localDateTimeToIso(formData.outage_start_at) : null
        })
      });
      await readResponse(response, 'The customer query could not be created.');
      setIsModalOpen(false);
      setFormData(blankTicketForm());
      await refreshSystemData();
      notify('Customer query created.', { type: 'success' });
    } catch (error) {
      setErrorMessage(error.message || 'The customer query could not be created.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCloseTicket = async (e) => {
    e.preventDefault();
    if (!closingTicket) return;
    setErrorMessage('');
    setIsSaving(true);
    try {
      const response = await authFetch(`/api/tickets/${encodeURIComponent(closingTicket.id)}/close`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...closingTicket,
          outage_start_at: closingTicket.is_full_outage ? localDateTimeToIso(closingTicket.outage_start_at) : null,
          outage_restored_at: closingTicket.is_full_outage ? localDateTimeToIso(closingTicket.outage_restored_at) : null
        })
      });
      await readResponse(response, 'The ticket could not be updated.');
      setClosingTicket(null);
      await refreshSystemData();
      notify('Ticket updated.', { type: 'success' });
    } catch (error) {
      setErrorMessage(error.message || 'The ticket could not be updated.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleEscalate = async (id) => {
    const shouldEscalate = await confirm({
      title: 'Escalate this ticket?',
      message: 'The ticket will be sent to Management for review.',
      confirmLabel: 'Escalate ticket',
      tone: 'danger'
    });
    if (!shouldEscalate) return;
    setErrorMessage('');
    setIsSaving(true);
    try {
      const response = await authFetch(`/api/tickets/${encodeURIComponent(id)}/escalate`, { method: 'PATCH' });
      await readResponse(response, 'The ticket could not be escalated.');
      await refreshSystemData();
      notify('Ticket escalated to Management.', { type: 'success' });
    } catch (error) {
      setErrorMessage(error.message || 'The ticket could not be escalated.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConvertToWO = async (e) => {
    e.preventDefault();
    if (!convertingTicket) return;
    setErrorMessage('');
    setIsSaving(true);
    try {
      const response = await authFetch(`/api/tickets/${encodeURIComponent(convertingTicket.id)}/convert-to-work-order`, {
        method: 'POST',
        body: JSON.stringify(woData)
      });
      await readResponse(response, 'The work order could not be dispatched.');
      setConvertingTicket(null);
      await refreshSystemData();
    } catch (error) {
      setErrorMessage(error.message || 'The work order could not be dispatched.');
    } finally {
      setIsSaving(false);
    }
  };

  const visibleTickets = useMemo(() => (tickets || []).filter((ticket) => String(ticket.status || '').toLowerCase() !== 'closed'
    || (ticket.is_full_outage && Number(ticket.downtime_credit_applied_count || 0) < Number(ticket.downtime_record_count || 0))), [tickets]);
  const filteredTickets = useMemo(() => {
    const source = ticketStatusFilter === 'active' ? visibleTickets : (tickets || []);
    const query = ticketSearch.trim().toLocaleLowerCase();
    return source.filter((ticket) => {
      const status = String(ticket.status || '').trim().toLowerCase();
      const statusMatches = ticketStatusFilter === 'active' || ticketStatusFilter === 'all'
        || (ticketStatusFilter === 'open' && ['open', 'escalated', 'on hold'].includes(status))
        || (ticketStatusFilter === 'resolved' && status === 'resolved')
        || (ticketStatusFilter === 'closed' && status === 'closed');
      if (!statusMatches) return false;
      if (!query) return true;
      return [ticket.id, ticket.external_ref, ticket.customer_name, ticket.title, ticket.query_type,
        ticket.category, ticket.location, ticket.scope_group_path, ticket.status, ticket.priority,
        ticket.date_received, ticket.time_received]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
    });
  }, [tickets, visibleTickets, ticketSearch, ticketStatusFilter]);

  return (
    <ModuleLayout
      print
      title="NOC Support Desk"
      subtitle="Manage network alerts, detailed queries, and field dispatches"
      icon={<AlertCircle className="w-6 h-6" />}
      csvExport={{
        filename: 'support-tickets',
        label: 'Export tickets',
        rows: filteredTickets,
        columns: [
          { label: 'Ticket ID', key: 'id' },
          { label: 'External reference', key: 'external_ref' },
          { label: 'Customer', key: 'customer_name' },
          { label: 'Date received', key: 'date_received' },
          { label: 'Time received', key: 'time_received' },
          { label: 'Category', key: 'category' },
          { label: 'Issue', key: 'query_type' },
          { label: 'Location', key: 'location' },
          { label: 'Impact groups', key: 'scope_group_path' },
          { label: 'Affected customers', key: 'affected_customer_count' },
          { label: 'Priority', key: 'priority' },
          { label: 'Status', key: 'status' },
          { label: 'Full outage', value: (ticket) => ticket.is_full_outage ? 'Yes' : 'No' },
          { label: 'Outage duration', value: (ticket) => ticket.downtime_seconds == null ? '' : formatDowntimeDuration(ticket.downtime_seconds) }
        ]
      }}
      headerActions={hasRole(['NOC', 'Management', 'GM', 'Dev', 'Customer Service']) && (
        <button type="button" onClick={() => { setErrorMessage(''); setFormData(blankTicketForm()); setIsModalOpen(true); }} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><Plus className="w-4 h-4"/> Log New Query</button>
      )}
    >
      {errorMessage && !isModalOpen && !closingTicket && !convertingTicket && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>
      )}
      <section aria-label="Ticket filters" className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_13rem_auto] sm:items-end">
          <label className="block text-xs font-bold text-slate-700">
            Search tickets
            <span className="relative mt-1 block">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input type="search" aria-label="Search tickets" value={ticketSearch} onChange={(event) => setTicketSearch(event.target.value)} placeholder="ID, customer, issue, location…" className="min-h-11 w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-9 text-sm text-slate-950 placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-600" />
              {ticketSearch && <button type="button" aria-label="Clear ticket search" onClick={() => setTicketSearch('')} className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"><X aria-hidden="true" className="h-4 w-4" /></button>}
            </span>
          </label>
          <label className="block text-xs font-bold text-slate-700">
            Status
            <select aria-label="Filter tickets by status" value={ticketStatusFilter} onChange={(event) => setTicketStatusFilter(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-600">
              <option value="active">Open + resolved</option>
              <option value="open">Open / escalated / on hold</option>
              <option value="resolved">Resolved</option>
              <option value="closed">Closed</option>
              <option value="all">All statuses</option>
            </select>
          </label>
          <p aria-live="polite" className="text-xs font-semibold text-slate-500 sm:pb-3">{filteredTickets.length} ticket{filteredTickets.length === 1 ? '' : 's'}</p>
        </div>
      </section>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-x-auto custom-scrollbar w-full">
        <table className="erp-readable-table w-full text-left text-sm min-w-[1000px]">
          <thead className="bg-slate-50 border-b border-slate-200">
            <tr>
              <th className="p-3 text-slate-900 font-bold whitespace-nowrap">VNQ ID</th>
              <th className="p-3 text-slate-900 font-bold">Date & Time</th>
              <th className="p-3 text-slate-900 font-bold">Customer</th>
              <th className="p-3 text-slate-900 font-bold">Query Type</th>
              <th className="p-3 text-slate-900 font-bold">Location</th>
              <th className="p-3 text-center text-slate-900 font-bold">Status</th>
              <th className="p-3 text-center text-slate-900 font-bold">Priority</th>
              <th className="p-3 text-right text-slate-900 font-bold">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredTickets.map(t => (
              <tr key={t.id} className="hover:bg-slate-50 transition">
                <td className="p-3 font-mono font-bold text-slate-600 whitespace-nowrap">{t.external_ref || t.id}</td>
                <td className="p-3">
                  <span className="block font-bold text-slate-900 whitespace-nowrap">{t.date_received}</span>
                  <span className="block text-[10px] text-slate-500 font-mono mt-0.5">{t.time_received || '--:--'}</span>
                </td>
                <td className="p-3 font-bold text-slate-900">
                  <span className="whitespace-nowrap">{t.customer_name || 'N/A'}</span>
                  {t.scope_group_path && <span className="mt-1 block max-w-[260px] whitespace-normal text-[10px] font-semibold text-violet-700">Impact: {t.scope_group_path} · {t.affected_customer_count || 0} customer(s)</span>}
                  {t.is_full_outage === 1 && <span className="mt-1 block text-[10px] font-bold text-rose-700">Full outage · {t.downtime_seconds === null ? 'ongoing' : formatDowntimeDuration(t.downtime_seconds)}</span>}
                </td>
                <td className="p-3 text-slate-900 font-medium">{t.query_type}</td>
                <td className="p-3 text-xs text-slate-700 min-w-[150px]">{t.location}</td>
                <td className="p-3 text-center">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider whitespace-nowrap ${t.status === 'Resolved' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}>{t.status}</span>
                </td>
                <td className="p-3 text-center">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase whitespace-nowrap ${t.priority === 'High' ? 'bg-red-100 text-red-900' : 'bg-slate-100 text-slate-800'}`}>{t.priority || 'Medium'}</span>
                </td>
                <td className="p-3 text-right whitespace-nowrap">
                  <div className="flex items-center justify-end gap-1.5">
                    {isDispatchableTicket(t) && hasRole(['NOC', 'Management', 'Dev', 'HOD NOC', 'HOD Fiber']) && (
                      <button type="button" onClick={() => { setErrorMessage(''); setConvertingTicket(t); setWoData({ team_id: '', objective: t.description || t.query_type || '', location: t.location || '' }); }} disabled={isSaving} className="bg-blue-600 hover:bg-blue-500 text-white px-2.5 py-1.5 rounded text-[10px] font-bold shadow-sm transition disabled:opacity-50" title="Convert to Work Order">Convert WO</button>
                    )}
                    {canEscalateTicket(t) && hasRole(['NOC', 'Management', 'Dev', 'HOD NOC']) && (
                      <button type="button" onClick={() => handleEscalate(t.id)} disabled={isSaving} className="bg-red-50 hover:bg-red-100 text-red-800 border border-red-200 px-2.5 py-1.5 rounded text-[10px] font-bold shadow-sm transition disabled:opacity-50" title="Escalate Ticket">Escalate</button>
                    )}
                    {t.is_full_outage === 1
                      && ['Resolved', 'Closed'].includes(t.status)
                      && Number(t.downtime_record_count || 0) > Number(t.downtime_credit_applied_count || 0)
                      && hasRole(['Customer Service', 'Accounting', 'Admin', 'NOC', 'HOD NOC', 'HOD Fiber', 'Management', 'GM', 'Dev']) && (
                        <button type="button" onClick={() => setReviewingDowntimeTicket(t)} disabled={isSaving} className="bg-violet-700 hover:bg-violet-600 text-white px-2.5 py-1.5 rounded text-[10px] font-bold shadow-sm transition disabled:opacity-50" title="Review subscription-cycle totals before applying audited due-date extensions">Review downtime</button>
                    )}
                    {t.status !== 'Closed' && (t.status === 'Resolved' || canOverrideTicketStatus) && (
                      <button type="button" disabled={isSaving} onClick={() => {
                        setErrorMessage('');
                        setClosingTicket({
                          ...t,
                          status: t.status === 'Resolved' ? 'Closed' : 'Resolved',
                          resolution_datetime: '',
                          mttr: t.mttr || '',
                          resolution_by: t.resolution_by || '',
                          customer_feedback: t.customer_feedback || '',
                          closure_notes: t.closure_notes || '',
                          is_full_outage: Boolean(t.is_full_outage),
                          outage_start_at: toLocalDateTimeValue(t.outage_start_at),
                          outage_restored_at: toLocalDateTimeValue(t.outage_restored_at) || (t.is_full_outage ? toLocalDateTimeValue(new Date().toISOString()) : '')
                        });
                      }} className="bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-1.5 rounded text-[10px] font-bold shadow-sm transition" title="Close Ticket">Close</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {filteredTickets.length === 0 && <tr><td colSpan="8" className="p-8 text-center text-slate-600 font-medium">{ticketSearch || ticketStatusFilter !== 'active' ? 'No tickets match these filters.' : 'No active tickets or pending downtime credits.'}</td></tr>}
          </tbody>
        </table>
      </div>

      {reviewingDowntimeTicket && <DowntimeCreditReviewModal
        ticket={reviewingDowntimeTicket}
        authFetch={authFetch}
        onClose={() => setReviewingDowntimeTicket(null)}
        onApplied={refreshSystemData}
      />}

      {/* NEW QUERY MODAL */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={createDialogRef} role="dialog" aria-modal="true" aria-busy={isSaving} aria-labelledby="ticket-create-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-3xl max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="ticket-create-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Log Customer Query</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleCreateTicket} className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <div className="sm:col-span-2"><label htmlFor="pages-tickets-1" className="text-[10px] font-bold block mb-1 text-slate-900">Customer Name (Optional)</label><input id="pages-tickets-1" type="text" placeholder="Customer Name" onChange={e => setFormData({...formData, customer_name: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              <div><label htmlFor="pages-tickets-2" className="text-[10px] font-bold block mb-1 text-slate-900">Date Received</label><input id="pages-tickets-2" type="date" required value={formData.date_received} onChange={e => setFormData({...formData, date_received: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900" /></div>
              <div><label htmlFor="pages-tickets-3" className="text-[10px] font-bold block mb-1 text-slate-900">Time Received</label><input id="pages-tickets-3" type="text" placeholder="e.g. 09:15 AM" onChange={e => setFormData({...formData, time_received: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              
              <div className="sm:col-span-2"><label htmlFor="pages-tickets-4" className="text-[10px] font-bold block mb-1 text-slate-900">Customer IP NUMBER</label><input id="pages-tickets-4" type="text" placeholder="IP Address" onChange={e => setFormData({...formData, customer_ip: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400 font-mono" /></div>
              <div className="sm:col-span-2"><label htmlFor="pages-tickets-5" className="text-[10px] font-bold block mb-1 text-slate-900">Query Type</label><input id="pages-tickets-5" type="text" required placeholder="Nature of Query" onChange={e => setFormData({...formData, query_type: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              
              <div className="sm:col-span-2"><label htmlFor="pages-tickets-6" className="text-[10px] font-bold block mb-1 text-slate-900">Location</label><input id="pages-tickets-6" type="text" required placeholder="Location" onChange={e => setFormData({...formData, location: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              <CustomerGroupScopeSelect authFetch={authFetch} value={formData.scope_group_ids} onChange={(scope_group_ids) => setFormData({ ...formData, scope_group_ids })} />
              <div className="sm:col-span-2 md:col-span-4 rounded-lg border border-rose-200 bg-rose-50 p-3">
                <label className="flex items-start gap-2 text-xs font-bold text-rose-900">
                  <input type="checkbox" checked={formData.is_full_outage} onChange={(event) => setFormData({ ...formData, is_full_outage: event.target.checked, outage_start_at: event.target.checked ? formData.outage_start_at : '' })} className="mt-0.5 h-4 w-4 rounded border-rose-300 text-rose-700" />
                  <span>Full service outage for the selected customer group(s)</span>
                </label>
                <p className="mt-1 text-[10px] text-rose-800">Mark only when affected customers had no service. The elapsed start-to-restoration time is recorded on every affected profile.</p>
                {formData.is_full_outage && <label className="mt-3 block text-[10px] font-bold text-rose-900">Actual outage start date and time<input type="datetime-local" required value={formData.outage_start_at} onChange={(event) => setFormData({ ...formData, outage_start_at: event.target.value })} className="mt-1 w-full rounded-lg border border-rose-300 bg-white p-2.5 text-sm text-slate-900" /></label>}
              </div>
              <div><label htmlFor="pages-tickets-7" className="text-[10px] font-bold block mb-1 text-slate-900">Service Type</label><select id="pages-tickets-7" value={formData.service_type} onChange={e => setFormData({...formData, service_type: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 font-bold"><option>FTTH</option><option>Enterprise</option></select></div>
              <div><label htmlFor="pages-tickets-8" className="text-[10px] font-bold block mb-1 text-slate-900">Priority</label><select id="pages-tickets-8" value={formData.priority} onChange={e => setFormData({...formData, priority: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 font-bold"><option>Low</option><option>Medium</option><option>High</option></select></div>
              
              <div className="sm:col-span-2 md:col-span-4"><label htmlFor="pages-tickets-9" className="text-[10px] font-bold block mb-1 text-slate-900">Issue Description (Customer's Words OR ERROR Message)</label><textarea id="pages-tickets-9" required placeholder="Detailed Issue Description" onChange={e => setFormData({...formData, description: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg h-24 bg-white text-slate-900 placeholder-slate-400" /></div>
              
              <div className="sm:col-span-2 flex items-center gap-2 bg-slate-50 p-2.5 rounded-lg border border-slate-300"><input type="checkbox" checked={formData.whatsapp_sos_sent} onChange={e => setFormData({...formData, whatsapp_sos_sent: e.target.checked})} className="w-5 h-5 sm:w-4 sm:h-4 rounded text-emerald-600 border-slate-400"/> <label className="text-[11px] font-bold text-slate-900">WhatsApp SOS Sent (Y/N)</label></div>
              <div className="sm:col-span-2"><label htmlFor="pages-tickets-10" className="text-[10px] font-bold block mb-1 text-slate-900">Assigned To (Internal Team)</label><input id="pages-tickets-10" type="text" placeholder="Assigned To (Fiber/NOC Team)" onChange={e => setFormData({...formData, assigned_to: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              
              <div className="sm:col-span-2 md:col-span-4"><label htmlFor="pages-tickets-11" className="text-[10px] font-bold block mb-1 text-slate-900">Ticket Opened By</label><input id="pages-tickets-11" type="text" value={user?.fullname || 'System'} readOnly className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-200 text-slate-700 font-bold" /></div>
              
              <div className="sm:col-span-2 md:col-span-4 flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" disabled={isSaving} onClick={() => { setIsModalOpen(false); setFormData(blankTicketForm()); setErrorMessage(''); }} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isSaving} className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:cursor-not-allowed disabled:opacity-60">{isSaving ? 'Saving…' : 'Log Query'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CLOSE QUERY MODAL */}
      {closingTicket && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={closeDialogRef} role="dialog" aria-modal="true" aria-busy={isSaving} aria-labelledby="ticket-close-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-2xl max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="ticket-close-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Close Ticket: {closingTicket.id}</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleCloseTicket} className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-sm">
              <div><label htmlFor="pages-tickets-12" className="text-[10px] font-bold block mb-1 text-slate-900">Query Status</label><select id="pages-tickets-12" required disabled={!canOverrideTicketStatus} value={closingTicket.status} onChange={e => setClosingTicket({...closingTicket, status: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 font-bold">{canOverrideTicketStatus ? <><option value="Resolved">Resolved</option><option value="Closed">Closed</option></> : <option value="Closed">Closed</option>}</select></div>
              <div><label htmlFor="pages-tickets-13" className="text-[10px] font-bold block mb-1 text-slate-900">Resolution Date/Time</label><input id="pages-tickets-13" type="datetime-local" value={closingTicket.resolution_datetime || ''} onChange={e => setClosingTicket({...closingTicket, resolution_datetime: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900" /></div>
              <div className="sm:col-span-2 rounded-lg border border-rose-200 bg-rose-50 p-3">
                <label className="flex items-start gap-2 text-xs font-bold text-rose-900">
                  <input type="checkbox" checked={Boolean(closingTicket.is_full_outage)} onChange={(event) => setClosingTicket({ ...closingTicket, is_full_outage: event.target.checked, outage_start_at: event.target.checked ? closingTicket.outage_start_at : '', outage_restored_at: event.target.checked ? closingTicket.outage_restored_at : '' })} className="mt-0.5 h-4 w-4 rounded border-rose-300 text-rose-700" />
                  <span>This ticket documented a full service outage for affected customers</span>
                </label>
                {closingTicket.is_full_outage && <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="text-[10px] font-bold text-rose-900">Actual outage started<input type="datetime-local" required value={closingTicket.outage_start_at || ''} onChange={(event) => setClosingTicket({ ...closingTicket, outage_start_at: event.target.value })} className="mt-1 w-full rounded-lg border border-rose-300 bg-white p-2.5 text-sm text-slate-900" /></label>
                  <label className="text-[10px] font-bold text-rose-900">Service restored at<input type="datetime-local" required value={closingTicket.outage_restored_at || ''} onChange={(event) => setClosingTicket({ ...closingTicket, outage_restored_at: event.target.value })} className="mt-1 w-full rounded-lg border border-rose-300 bg-white p-2.5 text-sm text-slate-900" /></label>
                  <p className="text-[10px] text-rose-900 sm:col-span-2"><strong>Review recorded duration:</strong> {closingDowntimeSeconds === null ? 'enter a restoration time later than the outage start.' : `${formatDowntimeDuration(closingDowntimeSeconds)} total · ${Math.floor(closingDowntimeSeconds / 86400)} complete 24-hour day(s).`}</p>
                  <p className="text-[10px] text-rose-800 sm:col-span-2">Saving records this interval for every affected customer. Their due dates will not change until staff explicitly select Apply downtime after closure.</p>
                </div>}
              </div>
              
              <div><label className="text-[10px] font-bold block mb-1 text-slate-900">Mean Time to Resolve (MTTR)</label><input aria-label="Mean Time to Resolve (MTTR)" type="text" value={closingTicket.mttr || ''} placeholder="e.g. 2 Hours" onChange={e => setClosingTicket({...closingTicket, mttr: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-500" /></div>
              <div><label className="text-[10px] font-bold block mb-1 text-slate-900">Resolved By (Tech Name)</label><input aria-label="Resolved By (Tech Name)" type="text" value={closingTicket.resolution_by || ''} placeholder="Technician Name" onChange={e => setClosingTicket({...closingTicket, resolution_by: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-500" /></div>
              
              <div className="sm:col-span-2"><label className="text-[10px] font-bold block mb-1 text-slate-900">Customer Feedback</label><textarea aria-label="Customer Feedback" value={closingTicket.customer_feedback || ''} placeholder="Customer Feedback / Notes" onChange={e => setClosingTicket({...closingTicket, customer_feedback: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 h-20 placeholder-slate-500" /></div>
              <div className="sm:col-span-2"><label className="text-[10px] font-bold block mb-1 text-slate-900">Official Closure Notes</label><textarea aria-label="Official Closure Notes" required value={closingTicket.closure_notes || ''} placeholder="Detailed Closure Notes" onChange={e => setClosingTicket({...closingTicket, closure_notes: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 h-20 placeholder-slate-500" /></div>
              
              <div className="sm:col-span-2"><label htmlFor="pages-tickets-18" className="text-[10px] font-bold block mb-1 text-slate-900">Ticket Closed By</label><input id="pages-tickets-18" type="text" value={user?.fullname || 'System'} readOnly className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-200 text-slate-700 font-bold" /></div>
              
              <div className="sm:col-span-2 flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" disabled={isSaving} onClick={() => { setClosingTicket(null); setErrorMessage(''); }} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isSaving} className="px-4 py-2.5 sm:py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:cursor-not-allowed disabled:opacity-60">{isSaving ? 'Saving…' : 'Save Ticket Status'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CONVERT TO WO MODAL */}
      {convertingTicket && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={dispatchDialogRef} role="dialog" aria-modal="true" aria-busy={isSaving} aria-labelledby="ticket-dispatch-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="ticket-dispatch-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Dispatch Work Order for {convertingTicket.id}</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleConvertToWO} className="space-y-4">
              <div>
                <label htmlFor="pages-tickets-19" className="text-[10px] font-bold block mb-1 text-slate-900">Assign to Field Team</label>
                <select id="pages-tickets-19" required onChange={e => setWoData({...woData, team_id: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold">
                  <option value="">Select Team...</option>
                  {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="pages-tickets-20" className="text-[10px] font-bold block mb-1 text-slate-900">Work Order Objective</label>
                <textarea id="pages-tickets-20" required value={woData.objective} onChange={e => setWoData({...woData, objective: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 h-20 placeholder-slate-400" placeholder="Dispatch objective..." />
              </div>
              <div>
                <label htmlFor="pages-tickets-21" className="text-[10px] font-bold block mb-1 text-slate-900">Exact Location / Coordinates</label>
                <input id="pages-tickets-21" type="text" required value={woData.location} onChange={e => setWoData({...woData, location: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" />
              </div>

              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" disabled={isSaving} onClick={() => { setConvertingTicket(null); setErrorMessage(''); }} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isSaving} className="px-4 py-2.5 sm:py-2 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:cursor-not-allowed disabled:opacity-60">{isSaving ? 'Dispatching…' : 'Dispatch Team'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </ModuleLayout>
  );
}