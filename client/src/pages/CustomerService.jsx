/**
 * Customer Service
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { customerSelectionLabel, resolveCustomerSelection } from '../utils/customerSelection.js';
import React, { useState, useContext, useEffect, useMemo, useRef } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import CustomerGroupScopeSelect from '../components/CRM/CustomerGroupScopeSelect';
import DowntimeCreditReviewModal from '../components/CRM/DowntimeCreditReviewModal.jsx';
import TicketActivityModal from '../components/TicketActivityModal.jsx';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { canEscalateTicket } from '../utils/ticketFilters.js';
import { addMonthsClamped, getBusinessIsoDate } from '../utils/billingDates.js';
import { formatDowntimeDuration, getElapsedDowntimeSeconds, localDateTimeToIso, toLocalDateTimeValue } from '../utils/downtime.js';
import { Headset, Plus, AlertTriangle, FileText, Printer, Trash2, CreditCard, History, Search, X } from 'lucide-react';
import { parseJsonObject, parseJsonObjectArray } from '../../../shared/safeJson.js';
import { evaluateTicketSla, formatSlaDuration } from '../../../shared/sla.js';
import { formatMoney } from '../utils/money.js';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';

const CC_REPORT_ACCESS_ROLES = ['Customer Service', 'Management', 'GM', 'Dev'];

function reportText(value, fallback = 'N/A') {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function reportNumber(value) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

const blankTicketForm = () => ({
  date_received: getBusinessIsoDate(), time_received: '', customer_ip: '', customer_name: '', query_type: '',
  location: '', service_type: 'FTTH', description: '', whatsapp_sos_sent: false, assigned_to: '', priority: 'Medium', scope_group_ids: [],
  is_full_outage: false, outage_start_at: ''
});

export default function CustomerService() {
  const { tickets, customers, authFetch, refreshSystemData, hasRole, user } = useContext(AppContext);
  const { confirm, notify } = useFeedback();
  const [activeTab, setActiveTab] = useState('queries');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [ticketSaving, setTicketSaving] = useState(false);
  const [ticketOutcomeUnknown, setTicketOutcomeUnknown] = useState(false);
  const ticketSavePending = useRef(false);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentOutcomeUnknown, setPaymentOutcomeUnknown] = useState(false);
  const paymentSavingRef = useRef(false);
  const [closingTicket, setClosingTicket] = useState(null);
  const [activityTicket, setActivityTicket] = useState(null);
  const [reviewingDowntimeTicket, setReviewingDowntimeTicket] = useState(null);
  const [ccReports, setCcReports] = useState([]);
  const [ccReportsLoading, setCcReportsLoading] = useState(false);
  const [ticketCountsLoading, setTicketCountsLoading] = useState(false);
  const [viewingReport, setViewingReport] = useState(null);
  // Escape closes the top-most support dialog; saves in flight keep their sheet
  // open so a half-saved payment or ticket can never be dismissed by accident.
  // The containerRef each dialog passes focuses the first editable field on
  // open and returns focus to the opener when the dialog closes.
  const paymentDialogRef = useRef(null);
  const queryDialogRef = useRef(null);
  const closeTicketDialogRef = useRef(null);
  useEscapeToClose(Boolean(viewingReport), () => setViewingReport(null));
  useEscapeToClose(Boolean(closingTicket), () => { setClosingTicket(null); setErrorMessage(''); }, { enabled: !ticketSaving, containerRef: closeTicketDialogRef });
  useEscapeToClose(isPaymentModalOpen, () => setIsPaymentModalOpen(false), { enabled: !paymentSaving, containerRef: paymentDialogRef });
  useEscapeToClose(isModalOpen, () => { setIsModalOpen(false); setErrorMessage(''); }, { enabled: !ticketSaving, containerRef: queryDialogRef });
  const [reportSearch, setReportSearch] = useState('');
  const [reportFrom, setReportFrom] = useState('');
  const [reportTo, setReportTo] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [ticketSearchQuery, setTicketSearchQuery] = useState('');
  const [ticketStatusFilter, setTicketStatusFilter] = useState('all');
  // Quick triage chips: the reference workflow expects NOC/Customer Care to
  // clear "SLA at risk" work first, so it gets a one-click filter.
  const [ticketQuickFilter, setTicketQuickFilter] = useState('all');
  
  const [formData, setFormData] = useState(blankTicketForm);
  const closingDowntimeSeconds = closingTicket?.is_full_outage
    ? getElapsedDowntimeSeconds(closingTicket.outage_start_at, closingTicket.outage_restored_at)
    : null;
  // Triage dates are computed once per render so the memo lists stay stable.
  const visibleQueryTickets = useMemo(() => tickets.filter((ticket) => ticket.status !== 'Closed'
    || (ticket.is_full_outage && Number(ticket.downtime_credit_applied_count || 0) < Number(ticket.downtime_record_count || 0))), [tickets]);
  // The SLA clock is evaluated once per render pass (not per card) so a list of a
  // hundred queries does not run the business-hour walk a hundred times inside
  // its own map. Keys are ticket ids, which are unique.
  //
  // "At risk" here means the same thing the Service Levels page shows: inside
  // the business-hour window but already late, or 75% of it used (which also
  // covers a ticket that has blown its first-response target). Keeping one
  // definition stops the board and the report from disagreeing.
  const slaByTicket = useMemo(() => {
    const now = Date.now();
    return new Map(visibleQueryTickets.map((ticket) => [ticket.id, evaluateTicketSla(ticket, { now })]));
  }, [visibleQueryTickets]);
  const isTicketSlaAtRisk = (ticket) => {
    const sla = slaByTicket.get(ticket.id);
    return Boolean(sla) && (sla.state === 'breached' || sla.state === 'at_risk' || sla.response_state === 'breached');
  };
  const queryTicketStatuses = useMemo(() => [...new Set(visibleQueryTickets.map((ticket) => String(ticket.status || '').trim()).filter(Boolean))].sort(), [visibleQueryTickets]);
  const filteredQueryTickets = useMemo(() => {
    const query = ticketSearchQuery.trim().toLocaleLowerCase();
    return visibleQueryTickets.filter((ticket) => {
      const normalizedStatus = String(ticket.status || '').trim().toLowerCase();
      const matchesStatus = ticketStatusFilter === 'all' || normalizedStatus === ticketStatusFilter.slice('status:'.length);
      const matchesQuick = ticketQuickFilter === 'all'
        || (ticketQuickFilter === 'sla' && isTicketSlaAtRisk(ticket))
        || (ticketQuickFilter === 'unassigned' && !String(ticket.assigned_to || '').trim())
        || (ticketQuickFilter === 'outage' && Boolean(ticket.is_full_outage));
      const matchesSearch = !query || [ticket.id, ticket.external_ref, ticket.customer_name, ticket.query_type, ticket.category, ticket.location, ticket.description, ticket.assigned_to, ticket.priority]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
      return matchesStatus && matchesQuick && matchesSearch;
    });
  }, [slaByTicket, ticketQuickFilter, ticketSearchQuery, ticketStatusFilter, visibleQueryTickets]);
  // Counts drive the chip labels; they ignore the status/search filters so a
  // chip always advertises how much work exists, not how much is left.
  const openQueryCount = useMemo(
    () => visibleQueryTickets.filter((ticket) => ['open', 'escalated', 'on hold'].includes(String(ticket.status || '').trim().toLowerCase())).length,
    [visibleQueryTickets]
  );
  const slaAtRiskCount = useMemo(
    () => visibleQueryTickets.filter((ticket) => isTicketSlaAtRisk(ticket)).length,
    // Re-derived whenever the clock map changes, which it does when a ticket is
    // added, edited or refreshed from the server.
    [slaByTicket, visibleQueryTickets]
  );
  const unassignedQueryCount = useMemo(
    () => visibleQueryTickets.filter((ticket) => !String(ticket.assigned_to || '').trim()).length,
    [visibleQueryTickets]
  );
  const hasActiveTicketFilters = Boolean(ticketSearchQuery.trim()) || ticketStatusFilter !== 'all' || ticketQuickFilter !== 'all';
  const clearTicketFilters = () => { setTicketSearchQuery(''); setTicketStatusFilter('all'); setTicketQuickFilter('all'); };
  const canViewCustomerCareReports = hasRole(CC_REPORT_ACCESS_ROLES);
  const canOverrideTicketClosure = hasRole(['Management']);
  const viewingReportDetails = useMemo(() => viewingReport ? ({
    channels: parseJsonObject(viewingReport.channels_json),
    interactions: parseJsonObjectArray(viewingReport.interaction_log),
    ticketing: parseJsonObject(viewingReport.ticketing_json),
    financial: parseJsonObject(viewingReport.financial_json),
    social: parseJsonObject(viewingReport.social_json),
    summary: parseJsonObject(viewingReport.summary_json)
  }) : null, [viewingReport]);

  // Archive filtering stays client-side because the API returns the full
  // archive; the same predicate feeds the KPI strip, the list and the export.
  const filteredCcReports = useMemo(() => {
    const query = reportSearch.trim().toLocaleLowerCase();
    return ccReports.filter((report) => {
      const date = String(report.report_date || '').slice(0, 10);
      if (reportFrom && date && date < reportFrom) return false;
      if (reportTo && date && date > reportTo) return false;
      if (!query) return true;
      if (String(report.fullname || '').toLocaleLowerCase().includes(query)) return true;
      if (date.includes(query)) return true;
      const summary = parseJsonObject(report.summary_json);
      return [summary.highlights, summary.action_items]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
    });
  }, [ccReports, reportFrom, reportSearch, reportTo]);

  // KPI roll-up for the archive header. Money and counts are coerced here so a
  // malformed archived row can never render "NaN" on the dashboard.
  const ccReportTotals = useMemo(() => filteredCcReports.reduce((totals, report) => {
    const interactions = parseJsonObjectArray(report.interaction_log);
    const financial = parseJsonObject(report.financial_json);
    const ticketing = parseJsonObject(report.ticketing_json);
    totals.interactions += interactions.length;
    totals.payments += reportNumber(financial.received);
    totals.value += reportNumber(financial.value);
    totals.resolved += reportNumber(ticketing.resolved);
    totals.pending += interactions.filter((entry) => String(entry.status || '').trim().toUpperCase() === 'OPEN').length;
    return totals;
  }, { interactions: 0, payments: 0, value: 0, resolved: 0, pending: 0 }), [filteredCcReports]);

  const [paymentData, setPaymentData] = useState({
    customer_id: '', customer_name: '', expected_customer_name: '', expected_voix_no: null, date: getBusinessIsoDate(), amount: '',
    method: 'Bank Transfer', reference: '', durationMonths: 1, customMonths: '', isVatExempt: false, vatCalculationType: 'INCLUSIVE',
    receivedBy: user?.fullname || 'Customer Service'
  });

  const getInitialReportData = () => ({
    report_date: getBusinessIsoDate(),
    channels: { 
      phone: { success: 0, pending: 0 }, 
      whatsapp: { success: 0, pending: 0 }, 
      email: { success: 0, pending: 0 }, 
      in_person: { success: 0, pending: 0 } 
    },
    interactions: [], 
    ticketing: { new: 0, resolved: 0, escalated: 0, top_issues: '' },
    financial: { received: 0, value: 0, methods: '', discrepancies: 'NONE' },
    social: { posts: 0, replies: 0, followers: 0, platforms: '' },
    summary: { highlights: '', action_items: '' }
  });

  const [reportData, setReportData] = useState(getInitialReportData());

  useEffect(() => {
    if (activeTab !== 'report-history') return undefined;
    if (!canViewCustomerCareReports) {
      setCcReports([]);
      setViewingReport(null);
      setCcReportsLoading(false);
      return undefined;
    }
    let cancelled = false;
    setCcReportsLoading(true);
    setErrorMessage('');
    authFetch('/api/tickets/cc-reports')
      .then(async response => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message || 'Could not load report history.');
        return body;
      })
      .then(reports => { if (!cancelled) setCcReports(Array.isArray(reports) ? reports : []); })
      .catch(error => { if (!cancelled) setErrorMessage(error.message || 'Could not load report history.'); })
      .finally(() => { if (!cancelled) setCcReportsLoading(false); });
    return () => { cancelled = true; };
  }, [activeTab, authFetch, canViewCustomerCareReports]);

  const readResponse = async (response, fallback) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || fallback);
    return body;
  };

  const handleCreateTicket = async (e) => {
    e.preventDefault();
    if (ticketSavePending.current || ticketOutcomeUnknown) return;
    ticketSavePending.current = true;
    setTicketSaving(true);
    setErrorMessage('');
    try {
      const { response, body } = await authFetch('/api/tickets', {
        method: 'POST',
        body: JSON.stringify({
          ...formData,
          outage_start_at: formData.is_full_outage ? localDateTimeToIso(formData.outage_start_at) : null
        }),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408) {
          setErrorMessage(body.message || 'The customer query was rejected.');
        } else {
          setTicketOutcomeUnknown(true);
          setErrorMessage('Save status is unknown. Check the query list before retrying to avoid a duplicate.');
        }
        return;
      }
      if (typeof body?.id !== 'string' || !body.id.trim()) throw new Error('Invalid response');
      setIsModalOpen(false);
      setFormData(blankTicketForm());
      const warnings = Array.isArray(body.warnings) ? body.warnings.filter((warning) => typeof warning === 'string') : [];
      try {
        await refreshSystemData();
      } catch {
        warnings.push('The query was saved, but the list could not be refreshed. Refresh before trying again.');
      }
      if (warnings.length) setErrorMessage(warnings.join(' '));
      else notify(`Query ${body.id} saved.`, { type: 'success' });
    } catch {
      setTicketOutcomeUnknown(true);
      setErrorMessage('Save status is unknown. Check the query list before retrying to avoid a duplicate.');
    } finally {
      ticketSavePending.current = false;
      setTicketSaving(false);
    }
  };

  const handleCloseTicket = async (e) => {
    e.preventDefault();
    setErrorMessage('');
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
    } catch (error) {
      setErrorMessage(error.message || 'The ticket could not be updated.');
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
    try {
      const response = await authFetch(`/api/tickets/${encodeURIComponent(id)}/escalate`, { method: 'PATCH' });
      await readResponse(response, 'The ticket could not be escalated.');
      await refreshSystemData();
      notify('Ticket escalated to Management.', { type: 'success' });
    } catch (error) {
      setErrorMessage(error.message || 'The ticket could not be escalated.');
    }
  };

  const handleAddInteraction = () => {
    setReportData({
      ...reportData,
      interactions: [...reportData.interactions, { account_id: '', issue: '', recorded_in: 'NIL', profile_updated: 'NIL', vncl_updated: 'NIL', status: 'OPEN' }]
    });
  };

  const handleUpdateInteraction = (index, field, value) => {
    const newInteractions = [...reportData.interactions];
    newInteractions[index][field] = value;
    setReportData({ ...reportData, interactions: newInteractions });
  };

  const handleUpdateChannel = (channel, field, value) => {
    setReportData({
      ...reportData,
      channels: { ...reportData.channels, [channel]: { ...reportData.channels[channel], [field]: value } }
    });
  };

  const handleRemoveInteraction = (index) => {
    const newInteractions = reportData.interactions.filter((_, i) => i !== index);
    setReportData({ ...reportData, interactions: newInteractions });
  };

  // Loading is explicit because replacing the draft counts can discard edits.
  const loadTicketCounts = async () => {
    if (ticketCountsLoading || !reportData.report_date) return;
    const date = reportData.report_date;
    if (!await confirm({ title: 'Replace ticket counts?', message: 'This replaces the three ticket counts with your recorded activity for this date. Other report fields stay unchanged.', confirmLabel: 'Replace counts' })) return;
    setTicketCountsLoading(true);
    setErrorMessage('');
    try {
      const response = await authFetch(`/api/tickets/cc-reports/ticket-counts?date=${encodeURIComponent(date)}`);
      const result = await readResponse(response, 'Could not load ticket counts.');
      if (result.date !== date || !['new', 'resolved', 'escalated'].every((key) => Number.isSafeInteger(result.ticketing?.[key]) && result.ticketing[key] >= 0)) throw new Error('Ticket count response was invalid.');
      setReportData((current) => current.report_date === date
        ? { ...current, ticketing: { ...current.ticketing, ...result.ticketing } }
        : current);
    } catch (error) {
      setErrorMessage(error.message || 'Could not load ticket counts.');
    } finally {
      setTicketCountsLoading(false);
    }
  };

  const handleSubmitCCReport = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    try {
      const response = await authFetch('/api/tickets/cc-reports', { method: 'POST', body: JSON.stringify(reportData) });
      const result = await readResponse(response, 'The Customer Care report could not be saved.');
      const warnings = Array.isArray(result.warnings) ? result.warnings.filter((warning) => typeof warning === 'string') : [];
      notify(warnings.length ? warnings.join(' ') : 'Customer Care activity report saved.', { type: warnings.length ? 'info' : 'success' });
      setReportData(getInitialReportData());
      setActiveTab(canViewCustomerCareReports ? 'report-history' : 'report-new');
    } catch (error) {
      setErrorMessage(error.message || 'The Customer Care report could not be saved.');
    }
  };

  const parseChannel = (data) => {
    if (!data) return { success: 0, pending: 0 };
    if (typeof data === 'object') return { success: data.success || 0, pending: data.pending || 0 };
    return { success: data || 0, pending: 0 };
  };

  // Payment Logic Engine
  const calculatedDueDate = useMemo(() => {
    const monthsToAdd = paymentData.durationMonths === -1
      ? (parseInt(paymentData.customMonths, 10) || 0)
      : Number(paymentData.durationMonths);
    if (!paymentData.date || monthsToAdd <= 0) return '';
    const linkedCustomer = customers.find(customer => customer.id === paymentData.customer_id);
    const baseDate = linkedCustomer?.next_due_date && linkedCustomer.next_due_date > paymentData.date
      ? linkedCustomer.next_due_date
      : paymentData.date;
    return addMonthsClamped(baseDate, monthsToAdd);
  }, [customers, paymentData.customer_id, paymentData.date, paymentData.durationMonths, paymentData.customMonths]);

  const calculatedTax = useMemo(() => {
    const gross = parseFloat(paymentData.amount) || 0;
    if (gross <= 0) return { gross: 0, vat: 0, net: 0 };
    if (paymentData.isVatExempt) return { gross, vat: 0, net: gross };
    if (paymentData.vatCalculationType === 'INCLUSIVE') {
      const net = gross / 1.075; return { gross, vat: gross - net, net };
    } else {
      const vat = gross * 0.075; return { gross: gross + vat, vat, net: gross };
    }
  }, [paymentData.amount, paymentData.isVatExempt, paymentData.vatCalculationType]);

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    if (paymentSavingRef.current || paymentOutcomeUnknown) return;
    const selectedCustomer = customers.find((item) => item.id === paymentData.customer_id);
    if (!selectedCustomer) {
      notify('Select a valid customer from the list before recording payment.', { type: 'error' });
      return;
    }

    if (selectedCustomer.name !== paymentData.expected_customer_name || (selectedCustomer.voix_no ?? null) !== paymentData.expected_voix_no) {
      setErrorMessage('Customer details changed. Select the customer again before posting.');
      return;
    }

    const customMonths = Number(paymentData.customMonths);
    if (paymentData.durationMonths === -1
      && (!Number.isSafeInteger(customMonths) || customMonths < 1 || customMonths > 120)) {
      notify('Custom subscription duration must be a whole number from 1 to 120 months.', { type: 'error' });
      return;
    }
    const monthsNum = paymentData.durationMonths === -1 ? customMonths : paymentData.durationMonths;
    const custType = customers.find(c => c.id === paymentData.customer_id)?.customer_type || 'FTTH';

    paymentSavingRef.current = true;
    setPaymentSaving(true);
    setErrorMessage('');
    try {
      const { response, body: result } = await authFetch(`/api/crm/customers/${encodeURIComponent(paymentData.customer_id)}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          entry_date: paymentData.date,
          expected_customer_name: paymentData.expected_customer_name,
          expected_voix_no: paymentData.expected_voix_no,
          inv_no: paymentData.reference || undefined,
          customer_name: paymentData.customer_name,
          customer_type: custType,
          category: 'Monthly Bandwidth Subscription',
          description: `Subscription renewal (${monthsNum || 'one-off'} month${monthsNum === 1 ? '' : 's'})`,
          gross_amount: calculatedTax.gross,
          is_vat_exempt: paymentData.isVatExempt ? 1 : 0,
          vat_rate: paymentData.isVatExempt ? 0 : 7.5,
          vat_amount: calculatedTax.vat,
          net_amount: calculatedTax.net,
          payment_mode: paymentData.method,
          duration_months: monthsNum,
          next_due_date: calculatedDueDate,
          received_by: paymentData.receivedBy || user?.fullname || 'Customer Service'
        }),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408) {
          setErrorMessage(result.message || 'Payment was rejected.');
        } else {
          setPaymentOutcomeUnknown(true);
          setErrorMessage('Payment status is unknown. Check the customer ledger before retrying to avoid a duplicate.');
        }
        return;
      }
      if (!result || !Number.isSafeInteger(result.payment_id)) throw new Error('Invalid payment response');
      setIsPaymentModalOpen(false);
      setPaymentData({ customer_id: '', customer_name: '', expected_customer_name: '', expected_voix_no: null, date: getBusinessIsoDate(), amount: '', method: 'Bank Transfer', reference: '', durationMonths: 1, customMonths: '', isVatExempt: false, vatCalculationType: 'INCLUSIVE', receivedBy: user?.fullname || 'Customer Service' });
      const warnings = Array.isArray(result.warnings) ? result.warnings.filter((warning) => typeof warning === 'string') : [];
      try { await refreshSystemData(); } catch { warnings.push('The payment was saved, but the list could not be refreshed. Refresh before trying again.'); }
      if (warnings.length) setErrorMessage(warnings.join(' '));
      else notify('Payment saved to the customer profile and accounting ledger.', { type: 'success' });
    } catch {
      setPaymentOutcomeUnknown(true);
      setErrorMessage('Payment status is unknown. Check the customer ledger before retrying to avoid a duplicate.');
    } finally {
      paymentSavingRef.current = false;
      setPaymentSaving(false);
    }
  };

  return (
    <ModuleLayout
      print
      title="Customer Service & Queries"
      subtitle="Ticketing, Triage, and Official CC Reports"
      icon={<Headset className="w-6 h-6" />}
      csvExport={activeTab === 'report-history' ? {
        // One row per archived shift so the paper trail can leave the system.
        filename: `customer-care-reports-${getBusinessIsoDate()}`,
        label: 'Export reports',
        rows: filteredCcReports,
        columns: [
          { label: 'Report ID', key: 'id' },
          { label: 'Report date', value: (report) => String(report.report_date || '').slice(0, 10) },
          { label: 'Representative', key: 'fullname' },
          { label: 'Logged interactions', value: (report) => parseJsonObjectArray(report.interaction_log).length },
          { label: 'Open follow-ups', value: (report) => parseJsonObjectArray(report.interaction_log).filter((entry) => String(entry.status || '').trim().toUpperCase() === 'OPEN').length },
          { label: 'Ticket categories', value: (report) => reportText(parseJsonObject(report.ticketing_json).top_issues, '') },
          { label: 'Payments received', value: (report) => reportNumber(parseJsonObject(report.financial_json).received) },
          { label: 'Value documented (NGN)', value: (report) => reportNumber(parseJsonObject(report.financial_json).value) },
          { label: 'Key highlights', value: (report) => reportText(parseJsonObject(report.summary_json).highlights, '') },
          { label: 'Action items', value: (report) => reportText(parseJsonObject(report.summary_json).action_items, '') }
        ]
      } : activeTab === 'queries' ? {
        filename: 'customer-support-queries',
        rows: filteredQueryTickets,
        columns: [
          { label: 'Ticket reference', value: (ticket) => ticket.external_ref || ticket.id },
          { label: 'Customer', key: 'customer_name' },
          { label: 'Service type', key: 'service_type' },
          { label: 'Query type', value: (ticket) => ticket.query_type || ticket.category },
          { label: 'Location', key: 'location' },
          { label: 'Description', key: 'description' },
          { label: 'Priority', key: 'priority' },
          { label: 'Status', key: 'status' },
          { label: 'Assigned to', key: 'assigned_to' },
          { label: 'Date received', value: (ticket) => `${ticket.date_received || ''}${ticket.time_received ? ` ${ticket.time_received}` : ''}` },
          { label: 'Full outage', value: (ticket) => ticket.is_full_outage ? 'Yes' : 'No' },
          { label: 'Affected customers', value: (ticket) => ticket.is_full_outage ? Number(ticket.affected_customer_count || 0) : '' },
          { label: 'Downtime', value: (ticket) => ticket.is_full_outage ? (ticket.downtime_seconds === null ? 'Ongoing' : formatDowntimeDuration(ticket.downtime_seconds)) : '' }
        ]
      } : null}
      filterBar={activeTab === 'queries' ? (
        <div className="flex w-full flex-col gap-3">
          <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-end">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search customer queries</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input type="search" aria-label="Search customer queries" value={ticketSearchQuery} onChange={(event) => setTicketSearchQuery(event.target.value)} placeholder="Search ticket, customer, location, issue, or assignee" className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-voix-600" />
          </label>
          <label className="min-w-0 sm:min-w-44">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Query status</span>
            <select aria-label="Filter customer queries by status" value={ticketStatusFilter} onChange={(event) => setTicketStatusFilter(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900">
              <option value="all">All visible statuses</option>
              {queryTicketStatuses.map((status) => <option key={status} value={`status:${status.toLowerCase()}`}>{status}</option>)}
            </select>
          </label>
          <div role="group" aria-label="Quick query filters" className="flex w-full flex-wrap gap-1.5 lg:w-auto">
            {[
              { id: 'all', label: `All visible (${visibleQueryTickets.length})` },
              { id: 'sla', label: `SLA at risk (${slaAtRiskCount})` },
              { id: 'unassigned', label: `Unassigned (${unassignedQueryCount})` },
              { id: 'outage', label: 'Full outage' }
            ].map((chip) => (
              <button
                key={chip.id}
                type="button"
                aria-pressed={ticketQuickFilter === chip.id}
                onClick={() => setTicketQuickFilter(chip.id)}
                className={`min-h-10 rounded-full border px-3 py-1.5 text-xs font-bold transition ${ticketQuickFilter === chip.id ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={clearTicketFilters} disabled={!hasActiveTicketFilters} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"><X aria-hidden="true" className="h-4 w-4" /> Clear filters</button>
          <p className="shrink-0 text-xs font-semibold text-slate-600" role="status" aria-live="polite">Showing {filteredQueryTickets.length} of {visibleQueryTickets.length} queries · {openQueryCount} still open</p>
          </div>
        </div>
      ) : null}
      tabs={[
        { id: 'queries', label: 'Active Queries' },
        ...(canViewCustomerCareReports ? [
          { id: 'report-new', label: 'Log Daily Activity' },
          { id: 'report-history', label: 'Report Archives' }
        ] : [])
      ]}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      headerActions={
        activeTab === 'queries' && hasRole(['NOC', 'Customer Service', 'Management', 'Dev']) && (
          <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
            <button type="button" onClick={() => { setPaymentOutcomeUnknown(false); setErrorMessage(''); setIsPaymentModalOpen(true); }} className="bg-emerald-700 hover:bg-emerald-600 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><CreditCard className="w-4 h-4"/> Record Subscription Payment</button>
            <button type="button" onClick={() => { setFormData(blankTicketForm()); setErrorMessage(''); setTicketOutcomeUnknown(false); setIsModalOpen(true); }} className="bg-emerald-500 hover:bg-emerald-400 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><Plus className="w-4 h-4"/> Log New Query</button>
          </div>
        )
      }
    >
      {errorMessage && !isModalOpen && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>}
      {/* TAB: ACTIVE QUERIES */}
      {activeTab === 'queries' && (
        <div className="erp-readable-list grid grid-cols-1 md:grid-cols-2 gap-4 w-full">
          {filteredQueryTickets.map(t => (
            <div key={t.id} className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-sm flex flex-col justify-between transition hover:shadow-md">
              <div>
                <div className="flex items-center gap-2 mb-1 justify-between">
                  <p className="font-mono text-[11px] sm:text-xs font-bold text-slate-600">{t.external_ref || t.id} • {t.query_type || t.category}</p>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider whitespace-nowrap ${t.status === 'Resolved' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}>{t.status}</span>
                </div>
                {(() => {
                  // A one-glance SLA chip: the clock the manager will ask about,
                  // printed on the card where the decision is actually made.
                  const sla = slaByTicket.get(t.id);
                  if (!sla) return null;
                  const tone = sla.state === 'breached'
                    ? 'border-rose-200 bg-rose-50 text-rose-900'
                    : sla.state === 'at_risk'
                      ? 'border-amber-200 bg-amber-50 text-amber-900'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-900';
                  return (
                    <p className={`mb-2 inline-flex flex-wrap items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-bold ${tone}`}>
                      <span className="uppercase tracking-wide">SLA {sla.state.replace('_', ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold">
                        {sla.remaining_minutes < 0
                          ? `${formatSlaDuration(Math.abs(sla.remaining_minutes))} over`
                          : `${formatSlaDuration(sla.remaining_minutes)} left`}
                      </span>
                      <span className="font-medium">({sla.priority} · {sla.policy.label})</span>
                    </p>
                  );
                })()}
                <h3 className="font-bold text-slate-900 text-lg mb-1 leading-tight">{t.customer_name}</h3>
                <p className="text-sm text-slate-700">{t.description}</p>
                <div className="text-[11px] sm:text-xs text-slate-600 mt-3 bg-slate-50 p-2 rounded-lg border border-slate-100 flex flex-wrap gap-x-4 gap-y-1">
                  <span className="font-medium"><strong className="text-slate-800">Loc:</strong> {t.location}</span>
                  {t.scope_group_path && <span className="font-medium text-violet-800"><strong>Impact:</strong> {t.scope_group_path} · {t.affected_customer_count || 0} customer(s)</span>}
                  {t.is_full_outage === 1 && <span className="font-bold text-rose-700">Full outage · {t.downtime_seconds === null ? 'ongoing' : formatDowntimeDuration(t.downtime_seconds)}</span>}
                  <span className="font-medium"><strong className="text-slate-800">IP:</strong> <span className="font-mono">{t.customer_ip}</span></span>
                  {t.priority === 'High' && <span className="font-bold text-red-700">URGENT PRIORITY</span>}
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 mt-4 pt-4 border-t border-slate-200">
                <button
                  type="button"
                  aria-label={`View activity for ${t.external_ref || t.id}`}
                  onClick={() => setActivityTicket(t)}
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-voix-500 w-full sm:w-auto"
                >
                  <History aria-hidden="true" className="h-3.5 w-3.5" /> History
                </button>
                {canEscalateTicket(t) && (
                  <button type="button" onClick={() => handleEscalate(t.id)} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-xs transition flex items-center justify-center gap-1 shadow-sm w-full sm:w-auto"><AlertTriangle className="w-3.5 h-3.5"/> Escalate</button>
                )}
                {t.is_full_outage === 1
                  && ['Resolved', 'Closed'].includes(t.status)
                  && Number(t.downtime_record_count || 0) > Number(t.downtime_credit_applied_count || 0)
                  && hasRole(['Customer Service', 'Accounting', 'Admin', 'NOC', 'HOD NOC', 'HOD Fiber', 'Management', 'GM', 'Dev']) && (
                    <button type="button" onClick={() => setReviewingDowntimeTicket(t)} className="bg-violet-700 hover:bg-violet-600 text-white font-bold px-4 py-2.5 sm:py-2 rounded-lg text-xs transition shadow-sm w-full sm:w-auto">Review downtime credits</button>
                )}
                {t.status !== 'Closed' && (t.status === 'Resolved' || hasRole(['Management', 'Dev'])) && (
                  <button type="button" onClick={() => {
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
                  }} className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-4 py-2.5 sm:py-2 rounded-lg text-xs transition shadow-sm w-full sm:w-auto">Close Query</button>
                )}
              </div>
            </div>
          ))}
          {filteredQueryTickets.length === 0 && <p role="status" className="text-slate-600 font-medium p-4 col-span-2">{visibleQueryTickets.length === 0 ? 'No active queries or pending downtime reviews found.' : 'No queries match these filters.'}</p>}
        </div>
      )}

      {activeTab === 'report-history' && canViewCustomerCareReports && (
        <section aria-label="Archived Customer Care reports" className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Daily Customer Care Reports</h2>
                <p className="mt-1 text-sm text-slate-600">Filter the archive, then open a report to review or print its recorded activity.</p>
              </div>
              <span role="status" aria-live="polite" className="w-fit rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700">
                {ccReportsLoading ? 'Loading…' : `${filteredCcReports.length} of ${ccReports.length} reports`}
              </span>
            </div>
            {ccReports.length > 0 && (
              <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Logged interactions</p>
                  <p className="mt-1 text-lg font-black text-slate-900">{ccReportTotals.interactions}</p>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-amber-900">Open follow-ups</p>
                  <p className="mt-1 text-lg font-black text-amber-950">{ccReportTotals.pending}</p>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">Payments documented</p>
                  <p className="mt-1 text-lg font-black text-emerald-950">{ccReportTotals.payments}</p>
                  <p className="text-[11px] text-emerald-800">{formatMoney(ccReportTotals.value, { maximumFractionDigits: 0 })}</p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Tickets resolved</p>
                  <p className="mt-1 text-lg font-black text-slate-900">{ccReportTotals.resolved}</p>
                </div>
              </div>
            )}
            {ccReports.length > 0 && (
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="min-w-0 sm:col-span-2">
                  <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Search reports</span>
                  <span className="relative block">
                    <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                    <input type="search" aria-label="Search archived reports" value={reportSearch} onChange={(event) => setReportSearch(event.target.value)} placeholder="Representative, date, highlight, or action item" className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-voix-600" />
                    {reportSearch && <button type="button" aria-label="Clear archived report search" onClick={() => setReportSearch('')} className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"><X aria-hidden="true" className="h-4 w-4" /></button>}
                  </span>
                </label>
                <label className="min-w-0">
                  <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">From date</span>
                  <input type="date" aria-label="Archived reports from date" value={reportFrom} max={reportTo || undefined} onChange={(event) => setReportFrom(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900" />
                </label>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <label className="min-w-0 flex-1">
                    <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">To date</span>
                    <input type="date" aria-label="Archived reports to date" value={reportTo} min={reportFrom || undefined} onChange={(event) => setReportTo(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900" />
                  </label>
                  <button type="button" onClick={() => { setReportSearch(''); setReportFrom(''); setReportTo(''); }} disabled={!reportSearch && !reportFrom && !reportTo} className="min-h-10 shrink-0 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50">Clear</button>
                </div>
              </div>
            )}
          </div>
          {ccReportsLoading ? (
            <p role="status" className="rounded-xl border border-slate-200 bg-white p-5 text-sm font-semibold text-slate-600">Loading report archives…</p>
          ) : ccReports.length === 0 ? (
            <div className="rounded-xl border-2 border-dashed border-slate-200 bg-white p-6 text-center">
              <FileText aria-hidden="true" className="mx-auto mb-2 h-8 w-8 text-slate-400" />
              <p className="font-semibold text-slate-800">No daily reports have been archived yet.</p>
              <p className="mt-1 text-sm text-slate-600">Reports submitted by Customer Care staff will appear here.</p>
            </div>
          ) : filteredCcReports.length === 0 ? (
            <p role="status" className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm font-semibold text-slate-600">No archived report matches this search and date range.</p>
          ) : (
            <ul className="erp-readable-list grid grid-cols-1 gap-3 md:grid-cols-2">
              {filteredCcReports.map((report, index) => {
                const representative = reportText(report.fullname, 'Unknown representative');
                const reportDate = String(report.report_date || 'Date unavailable').slice(0, 10);
                const interactions = parseJsonObjectArray(report.interaction_log);
                const openFollowUps = interactions.filter((entry) => String(entry.status || '').trim().toUpperCase() === 'OPEN').length;
                const financial = parseJsonObject(report.financial_json);
                return (
                  <li key={report.id || `${reportDate}-${index}`}>
                    <article className="flex h-full flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center">
                      <div className="min-w-0">
                        <h3 className="font-bold text-slate-900">{reportDate}</h3>
                        <p className="mt-1 text-sm text-slate-700">Representative: <span className="font-semibold">{representative}</span></p>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-bold">
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">{interactions.length} interaction{interactions.length === 1 ? '' : 's'}</span>
                          {openFollowUps > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900">{openFollowUps} open</span>}
                          {reportNumber(financial.received) > 0 && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-800">{formatMoney(financial.value, { maximumFractionDigits: 0 })} documented</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`View report for ${representative} on ${reportDate}`}
                        onClick={() => setViewingReport(report)}
                        className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white transition hover:bg-slate-700"
                      >
                        <FileText aria-hidden="true" className="h-4 w-4" /> View report
                      </button>
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {activityTicket && <TicketActivityModal ticket={activityTicket} authFetch={authFetch} onClose={() => setActivityTicket(null)} />}

      {reviewingDowntimeTicket && <DowntimeCreditReviewModal
        ticket={reviewingDowntimeTicket}
        authFetch={authFetch}
        onClose={() => setReviewingDowntimeTicket(null)}
        onApplied={refreshSystemData}
      />}

      {/* RECORD PAYMENT MODAL */}
      {isPaymentModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={paymentDialogRef} role="dialog" aria-modal="true" aria-labelledby="cs-payment-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-2xl max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="cs-payment-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900 flex items-center gap-2"><CreditCard className="w-5 h-5 text-emerald-600"/> Record Subscription Payment</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleRecordPayment} aria-busy={paymentSaving} className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
              <fieldset disabled={paymentSaving} className="contents">
              <div className="sm:col-span-2">
                <label htmlFor="pages-customerservice-1" className="text-[10px] font-bold text-slate-900 block mb-1">Search Customer Profile</label>
                <input id="pages-customerservice-1" list="pay-customers" required placeholder="Type customer name or Voix No..." value={paymentData.customer_name} onChange={e => {
                  const match = resolveCustomerSelection(customers, e.target.value);
                  setPaymentData({...paymentData, customer_name: e.target.value, customer_id: match?.id || '', expected_customer_name: match?.name || '', expected_voix_no: match?.voix_no ?? null });
                }} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 placeholder-slate-400 font-bold" />
                <datalist id="pay-customers">{customers.map(c => <option key={c.id} value={customerSelectionLabel(c)} />)}</datalist>
                <p className="mt-1 break-words text-xs text-slate-600">{customers.find((item) => item.id === paymentData.customer_id) ? `Selected: ${customerSelectionLabel(customers.find((item) => item.id === paymentData.customer_id))}` : 'Select a unique customer; use a listed name and ID when names or Voix numbers are shared.'}</p>
              </div>

              <div><label htmlFor="pages-customerservice-2" className="text-[10px] font-bold text-slate-900 block mb-1">Payment Date</label><input id="pages-customerservice-2" type="date" required value={paymentData.date} onChange={e => setPaymentData({...paymentData, date: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold" /></div>
              <div>
                <label htmlFor="pages-customerservice-3" className="text-[10px] font-bold text-slate-900 block mb-1">Payment Method</label>
                <select id="pages-customerservice-3" value={paymentData.method} onChange={e => setPaymentData({...paymentData, method: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold">
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="Card Payment">Card Payment</option>
                  <option value="Direct Debit">Direct Debit</option>
                  <option value="Cheque">Cheque</option>
                  <option value="Cash">Cash</option>
                </select>
              </div>
              
              <div><label htmlFor="pages-customerservice-4" className="text-[10px] font-bold text-slate-900 block mb-1">Reference / Receipt No.</label><input id="pages-customerservice-4" type="text" placeholder="Auto-generated if blank" value={paymentData.reference} onChange={e => setPaymentData({...paymentData, reference: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400 font-mono" /></div>
              <div>
                <label htmlFor="pages-customerservice-5" className="text-[10px] font-bold text-slate-900 block mb-1">Duration Cycle</label>
                <select id="pages-customerservice-5" value={paymentData.durationMonths} onChange={e => setPaymentData({...paymentData, durationMonths: parseInt(e.target.value, 10)})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold">
                  <option value={1}>1 Month (Monthly)</option>
                  <option value={3}>3 Months (Quarterly)</option>
                  <option value={6}>6 Months (Bi-Annual)</option>
                  <option value={12}>12 Months (1 Year)</option>
                  <option value={0}>One-off Payment</option>
                  <option value={-1}>Custom Duration</option>
                </select>
              </div>

              {paymentData.durationMonths === -1 && (
                <div><label htmlFor="pages-customerservice-6" className="text-[10px] font-bold text-slate-900 block mb-1">Custom Months</label><input id="pages-customerservice-6" type="number" min="1" max="120" step="1" required value={paymentData.customMonths} onChange={e => setPaymentData({...paymentData, customMonths: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold" /></div>
              )}

              <div className={paymentData.durationMonths === -1 ? '' : 'sm:col-span-2'}>
                <label htmlFor="pages-customerservice-7" className="text-[10px] font-bold text-slate-900 block mb-1">Next Due Date (Auto-Calculated)</label>
                <input id="pages-customerservice-7" type="date" readOnly value={calculatedDueDate} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-200 text-slate-800 font-bold" />
              </div>

              <div className="sm:col-span-2 bg-amber-50 border border-amber-200 p-3.5 rounded-xl space-y-3 mt-2">
                <div className="flex items-center justify-between"><span className="text-[11px] sm:text-xs font-bold text-amber-900">💰 Amount & Auto-VAT Engine</span><label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={paymentData.isVatExempt} onChange={e => setPaymentData({...paymentData, isVatExempt: e.target.checked})} className="rounded text-emerald-600 border-slate-400" /><span className="text-[11px] font-bold text-slate-900">VAT Exempt</span></label></div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label htmlFor="pages-customerservice-8" className="text-[10px] font-bold text-slate-900 block mb-1">Gross amount (NGN)</label><input id="pages-customerservice-8" type="number" required placeholder="0.00" value={paymentData.amount} onChange={e => setPaymentData({...paymentData, amount: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 font-mono font-bold placeholder-slate-400" /></div>
                  <div><label htmlFor="pages-customerservice-9" className="text-[10px] font-bold text-slate-900 block mb-1">Calculation Type</label><select id="pages-customerservice-9" disabled={paymentData.isVatExempt} value={paymentData.vatCalculationType} onChange={e => setPaymentData({...paymentData, vatCalculationType: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white disabled:bg-slate-100 text-slate-900 font-bold"><option value="INCLUSIVE">Inclusive (7.5% Inside Total)</option><option value="EXCLUSIVE">Exclusive (+7.5% Added)</option></select></div>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-amber-200 font-mono text-[10px] sm:text-xs text-slate-900 whitespace-nowrap">
                  <div className="font-bold">Gross: {formatMoney(calculatedTax.gross)}</div>
                  <div className="text-amber-800 font-bold">VAT: {formatMoney(calculatedTax.vat)}</div>
                  <div className="text-emerald-800 font-bold">Net: {formatMoney(calculatedTax.net)}</div>
                </div>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="pages-customerservice-10" className="text-[10px] font-bold text-slate-900 block mb-1">Received By</label>
                <input id="pages-customerservice-10" type="text" required value={paymentData.receivedBy} onChange={e => setPaymentData({...paymentData, receivedBy: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 font-bold" />
              </div>

              <div className="sm:col-span-2 flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" onClick={() => setIsPaymentModalOpen(false)} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                {paymentOutcomeUnknown && <button type="button" onClick={() => { setPaymentOutcomeUnknown(false); setErrorMessage(''); }} className="rounded-lg border border-amber-500 px-4 py-2.5 text-sm font-bold text-amber-900">I checked the ledger; allow retry</button>}
                <button type="submit" disabled={paymentSaving || paymentOutcomeUnknown} className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:opacity-50">{paymentSaving ? 'Posting payment…' : 'Post Payment'}</button>
              </div>
              </fieldset>
            </form>
          </div>
        </div>
      )}

      {/* TAB: NEW DAILY REPORT */}
      {activeTab === 'report-new' && canViewCustomerCareReports && (
        <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 shadow-sm w-full">
          <div className="border-b border-slate-200 pb-3 mb-6 flex flex-col sm:flex-row sm:items-center justify-between">
            <h3 className="font-bold text-lg sm:text-xl text-slate-900">Create Daily Customer Care Activity Report</h3>
            <p className="text-xs font-bold text-slate-600 mt-2 sm:mt-0">Rep: <span className="text-slate-900">{user?.fullname}</span></p>
          </div>

          <form onSubmit={handleSubmitCCReport} className="space-y-6 text-sm">
            <div className="flex gap-4">
              <div>
                <label htmlFor="pages-customerservice-11" className="text-xs font-bold block mb-1 text-slate-900">Report Date</label>
                <input id="pages-customerservice-11" type="date" required value={reportData.report_date} onChange={e => setReportData({...reportData, report_date: e.target.value})} className="border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900" />
              </div>
            </div>

            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-slate-800">
              <p>Load your audited ticket creations, escalations and closures for this date (Africa/Lagos). Existing records without activity logs are not counted. Calls, payments, social activity and notes still need manual entry and review.</p>
              <button type="button" disabled={ticketCountsLoading || !reportData.report_date} onClick={() => void loadTicketCounts()} className="mt-3 min-h-11 rounded-lg bg-blue-700 px-4 py-2 font-bold text-white hover:bg-blue-800 disabled:opacity-50">{ticketCountsLoading ? 'Loading ticket counts…' : 'Load my ticket counts'}</button>
            </div>

            {/* 1. Interaction Channels */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
               <h4 className="sm:col-span-2 md:col-span-4 font-bold text-slate-900 mb-1">1. Interaction Overview</h4>
               
               {['phone', 'whatsapp', 'email', 'in_person'].map(ch => (
                 <div key={ch} className="bg-white p-3 rounded-lg border border-slate-200 shadow-sm">
                   <p className="font-bold text-[11px] text-slate-800 uppercase mb-2 border-b pb-1">{ch.replace('_', ' ')}</p>
                   <div className="grid grid-cols-2 gap-2">
                     <div>
                       <label htmlFor="pages-customerservice-12" className="text-[9px] font-bold text-slate-600 block mb-1">Successful</label>
                       <input id="pages-customerservice-12" type="number" min="0" value={reportData.channels[ch].success} onChange={e => handleUpdateChannel(ch, 'success', e.target.value)} className="w-full border border-slate-300 p-2 rounded text-xs bg-slate-50 text-slate-900" />
                     </div>
                     <div>
                       <label htmlFor="pages-customerservice-13" className="text-[9px] font-bold text-slate-600 block mb-1">Pending</label>
                       <input id="pages-customerservice-13" type="number" min="0" value={reportData.channels[ch].pending} onChange={e => handleUpdateChannel(ch, 'pending', e.target.value)} className="w-full border border-slate-300 p-2 rounded text-xs bg-slate-50 text-slate-900" />
                     </div>
                   </div>
                 </div>
               ))}
            </div>

            {/* 2. Customer Interaction Log */}
            <div className="bg-white p-4 rounded-xl border border-slate-200">
              <div className="flex justify-between items-center mb-4">
                <h4 className="font-bold text-slate-900">2. Customer Interaction Log</h4>
                <button type="button" onClick={handleAddInteraction} className="bg-slate-200 hover:bg-slate-300 text-slate-900 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 shadow-sm"><Plus className="w-3 h-3"/> Add Entry</button>
              </div>
              <div className="overflow-x-auto custom-scrollbar">
                <table className="erp-readable-table w-full text-left text-xs min-w-[900px]">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="p-2 w-8 text-slate-900 font-bold">S/N</th>
                      <th className="p-2 min-w-[150px] text-slate-900 font-bold">ID / Account Number</th>
                      <th className="p-2 min-w-[200px] text-slate-900 font-bold">Issue / Nature of Interaction</th>
                      <th className="p-2 text-slate-900 font-bold">VNQ / VND</th>
                      <th className="p-2 text-slate-900 font-bold">Update Profile</th>
                      <th className="p-2 text-slate-900 font-bold">Update VNCL</th>
                      <th className="p-2 text-center text-slate-900 font-bold">Status</th>
                      <th className="p-2 text-center w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reportData.interactions.map((interaction, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="p-2 font-mono text-slate-600 font-bold">{idx + 1}</td>
                        <td className="p-2">
                          <input list="customers-list" type="text" placeholder="VN-..." value={interaction.account_id} onChange={(e) => handleUpdateInteraction(idx, 'account_id', e.target.value)} className="w-full border border-slate-300 p-2 rounded-lg font-mono text-[10px] text-slate-900 bg-white placeholder-slate-400" />
                        </td>
                        <td className="p-2">
                          <input type="text" placeholder="Describe interaction..." value={interaction.issue} onChange={(e) => handleUpdateInteraction(idx, 'issue', e.target.value)} className="w-full border border-slate-300 p-2 rounded-lg text-slate-900 bg-white placeholder-slate-400" />
                        </td>
                        <td className="p-2">
                          <select value={interaction.recorded_in} onChange={(e) => handleUpdateInteraction(idx, 'recorded_in', e.target.value)} className="w-full border border-slate-300 p-2 rounded-lg text-slate-900 bg-white font-bold"><option>NIL</option><option>VNQ</option><option>VND</option></select>
                        </td>
                        <td className="p-2">
                          <select value={interaction.profile_updated} onChange={(e) => handleUpdateInteraction(idx, 'profile_updated', e.target.value)} className="w-full border border-slate-300 p-2 rounded-lg text-slate-900 bg-white font-bold"><option>NIL</option><option>YES</option></select>
                        </td>
                        <td className="p-2">
                          <select value={interaction.vncl_updated} onChange={(e) => handleUpdateInteraction(idx, 'vncl_updated', e.target.value)} className="w-full border border-slate-300 p-2 rounded-lg text-slate-900 bg-white font-bold"><option>NIL</option><option>YES</option></select>
                        </td>
                        <td className="p-2">
                          <select value={interaction.status} onChange={(e) => handleUpdateInteraction(idx, 'status', e.target.value)} className="w-full border border-slate-300 p-2 rounded-lg font-bold text-slate-900 bg-white"><option>OPEN</option><option>CLOSED</option></select>
                        </td>
                        <td className="p-2 text-center">
                          <button type="button" onClick={() => handleRemoveInteraction(idx)} className="text-red-500 hover:text-red-700 bg-red-50 p-1.5 rounded transition"><Trash2 className="w-4 h-4"/></button>
                        </td>
                      </tr>
                    ))}
                    {reportData.interactions.length === 0 && <tr><td colSpan="8" className="p-4 text-center text-slate-500 font-medium">No interactions logged yet.</td></tr>}
                  </tbody>
                </table>
              </div>
              <datalist id="customers-list">
                {customers?.map(c => <option key={c.id} value={c.voix_no}>{c.name}</option>)}
              </datalist>
            </div>
            
            {/* 3. Ticketing */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 bg-blue-50 p-4 rounded-xl border border-blue-200">
               <h4 className="sm:col-span-2 md:col-span-4 font-bold text-blue-900 mb-1">3. Ticketing & Issue Tracking</h4>
               <div><label htmlFor="pages-customerservice-14" className="text-[10px] font-bold block mb-1 text-slate-900">New Raised</label><input id="pages-customerservice-14" type="number" min="0" value={reportData.ticketing.new} onChange={e => setReportData({...reportData, ticketing: {...reportData.ticketing, new: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 font-mono" /></div>
               <div><label htmlFor="pages-customerservice-15" className="text-[10px] font-bold block mb-1 text-slate-900">Resolved</label><input id="pages-customerservice-15" type="number" min="0" value={reportData.ticketing.resolved} onChange={e => setReportData({...reportData, ticketing: {...reportData.ticketing, resolved: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 font-mono" /></div>
               <div><label htmlFor="pages-customerservice-16" className="text-[10px] font-bold block mb-1 text-slate-900">Escalated</label><input id="pages-customerservice-16" type="number" min="0" value={reportData.ticketing.escalated} onChange={e => setReportData({...reportData, ticketing: {...reportData.ticketing, escalated: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 font-mono" /></div>
               <div><label htmlFor="pages-customerservice-17" className="text-[10px] font-bold block mb-1 text-slate-900">Top 3 Issue Categories</label><input id="pages-customerservice-17" type="text" placeholder="e.g. Service outage, Slow speeds" value={reportData.ticketing.top_issues} onChange={e => setReportData({...reportData, ticketing: {...reportData.ticketing, top_issues: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 placeholder-slate-400" /></div>
            </div>

            {/* 4. Financial & 5. Social */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-emerald-50 p-4 rounded-xl border border-emerald-200 space-y-3">
                <h4 className="font-bold text-emerald-900 mb-1">4. Financial Transactions</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div><label htmlFor="pages-customerservice-18" className="text-[10px] font-bold block mb-1 text-slate-900">Total Payments</label><input id="pages-customerservice-18" type="number" min="0" value={reportData.financial.received} onChange={e => setReportData({...reportData, financial: {...reportData.financial, received: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 font-mono" /></div>
                  <div><label htmlFor="pages-customerservice-19" className="text-[10px] font-bold block mb-1 text-slate-900">Value documented (NGN)</label><input id="pages-customerservice-19" type="number" min="0" value={reportData.financial.value} onChange={e => setReportData({...reportData, financial: {...reportData.financial, value: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 font-mono" /></div>
                </div>
                <div><label htmlFor="pages-customerservice-20" className="text-[10px] font-bold block mb-1 text-slate-900">Payment Methods</label><input id="pages-customerservice-20" type="text" placeholder="e.g. BANK TRANSFER" value={reportData.financial.methods} onChange={e => setReportData({...reportData, financial: {...reportData.financial, methods: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 placeholder-slate-400" /></div>
                <div><label htmlFor="pages-customerservice-21" className="text-[10px] font-bold block mb-1 text-red-900">Discrepancies / Failed Attempts</label><input id="pages-customerservice-21" type="text" placeholder="NONE" value={reportData.financial.discrepancies} onChange={e => setReportData({...reportData, financial: {...reportData.financial, discrepancies: e.target.value}})} className="w-full border border-red-300 p-2.5 rounded-lg bg-red-50 text-slate-900 placeholder-slate-500" /></div>
              </div>

              <div className="bg-purple-50 p-4 rounded-xl border border-purple-200 space-y-3">
                <h4 className="font-bold text-purple-900 mb-1">5. Social Media Engagement</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div><label htmlFor="pages-customerservice-22" className="text-[10px] font-bold block mb-1 text-slate-900">New Posts</label><input id="pages-customerservice-22" type="number" min="0" value={reportData.social.posts} onChange={e => setReportData({...reportData, social: {...reportData.social, posts: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 font-mono" /></div>
                  <div><label htmlFor="pages-customerservice-23" className="text-[10px] font-bold block mb-1 text-slate-900">Replies/Comments</label><input id="pages-customerservice-23" type="number" min="0" value={reportData.social.replies} onChange={e => setReportData({...reportData, social: {...reportData.social, replies: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 font-mono" /></div>
                  <div><label htmlFor="pages-customerservice-24" className="text-[10px] font-bold block mb-1 text-slate-900">New Followers</label><input id="pages-customerservice-24" type="number" min="0" value={reportData.social.followers} onChange={e => setReportData({...reportData, social: {...reportData.social, followers: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 font-mono" /></div>
                </div>
                <div><label htmlFor="pages-customerservice-25" className="text-[10px] font-bold block mb-1 text-slate-900">Platforms Active</label><input id="pages-customerservice-25" type="text" placeholder="e.g. Instagram, LinkedIn, Twitter" value={reportData.social.platforms} onChange={e => setReportData({...reportData, social: {...reportData.social, platforms: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 placeholder-slate-400" /></div>
              </div>
            </div>

            {/* 6. Summary */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
               <h4 className="md:col-span-2 font-bold text-slate-900 mb-1">6. Summary & Observations</h4>
               <div>
                 <label htmlFor="pages-customerservice-26" className="text-[10px] font-bold block mb-1 text-slate-900">Key Highlights</label>
                 <textarea id="pages-customerservice-26" required value={reportData.summary.highlights} onChange={e => setReportData({...reportData, summary: {...reportData.summary, highlights: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 h-20 placeholder-slate-400" />
               </div>
               <div>
                 <label htmlFor="pages-customerservice-27" className="text-[10px] font-bold block mb-1 text-slate-900">Action Items for Tomorrow</label>
                 <textarea id="pages-customerservice-27" required value={reportData.summary.action_items} onChange={e => setReportData({...reportData, summary: {...reportData.summary, action_items: e.target.value}})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 h-20 placeholder-slate-400" />
               </div>
            </div>

            <div className="text-right border-t border-slate-200 pt-4 mt-2">
              <button type="submit" className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-6 py-3 rounded-xl w-full sm:w-auto shadow-sm transition">Save Official Report</button>
            </div>
          </form>
        </div>
      )}

      {/* NEW QUERY MODAL */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={queryDialogRef} role="dialog" aria-modal="true" aria-busy={ticketSaving} aria-labelledby="new-query-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-3xl max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="new-query-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Log Customer Query</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleCreateTicket} className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <fieldset disabled={ticketSaving} className="contents">
              <p className="sm:col-span-2 md:col-span-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">Customer name and IP are used to match an existing profile. If they are ambiguous or conflict, the query is not automatically linked to a reporting customer. Selected impact groups can still link their affected customers.</p>
              <div className="sm:col-span-2"><label htmlFor="new-query-customer-name" className="text-[10px] font-bold block mb-1 text-slate-900">Customer Name (Optional)</label><input id="new-query-customer-name" type="text" placeholder="Customer Name" onChange={e => setFormData({...formData, customer_name: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              <div><label htmlFor="pages-customerservice-28" className="text-[10px] font-bold block mb-1 text-slate-900">Date Received</label><input id="pages-customerservice-28" type="date" required value={formData.date_received} onChange={e => setFormData({...formData, date_received: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900" /></div>
              <div><label htmlFor="pages-customerservice-29" className="text-[10px] font-bold block mb-1 text-slate-900">Time</label><input id="pages-customerservice-29" type="text" placeholder="e.g. 09:15 AM" onChange={e => setFormData({...formData, time_received: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              
              <div className="sm:col-span-2"><label htmlFor="new-query-customer-ip" className="text-[10px] font-bold block mb-1 text-slate-900">Customer IP Number</label><input id="new-query-customer-ip" type="text" placeholder="IP Address" onChange={e => setFormData({...formData, customer_ip: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400 font-mono" /></div>
              <div className="sm:col-span-2"><label htmlFor="pages-customerservice-30" className="text-[10px] font-bold block mb-1 text-slate-900">Query Type</label><input id="pages-customerservice-30" type="text" required placeholder="Nature of Query" onChange={e => setFormData({...formData, query_type: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              
              <div className="sm:col-span-2"><label htmlFor="pages-customerservice-31" className="text-[10px] font-bold block mb-1 text-slate-900">Location</label><input id="pages-customerservice-31" type="text" required placeholder="Location" onChange={e => setFormData({...formData, location: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              <CustomerGroupScopeSelect authFetch={authFetch} value={formData.scope_group_ids} onChange={(scope_group_ids) => setFormData({ ...formData, scope_group_ids })} />
              <div className="sm:col-span-2 md:col-span-4 rounded-lg border border-rose-200 bg-rose-50 p-3">
                <label className="flex items-start gap-2 text-xs font-bold text-rose-900">
                  <input type="checkbox" checked={formData.is_full_outage} onChange={(event) => setFormData({ ...formData, is_full_outage: event.target.checked, outage_start_at: event.target.checked ? formData.outage_start_at : '' })} className="mt-0.5 h-4 w-4 rounded border-rose-300 text-rose-700" />
                  <span>Full service outage for the selected customer group(s)</span>
                </label>
                <p className="mt-1 text-[10px] text-rose-800">Mark only when affected customers had no service. The elapsed start-to-restoration time is recorded on every affected profile.</p>
                {formData.is_full_outage && <label className="mt-3 block text-[10px] font-bold text-rose-900">Actual outage start date and time<input type="datetime-local" required value={formData.outage_start_at} onChange={(event) => setFormData({ ...formData, outage_start_at: event.target.value })} className="mt-1 w-full rounded-lg border border-rose-300 bg-white p-2.5 text-sm text-slate-900" /></label>}
              </div>
              <div><label htmlFor="pages-customerservice-32" className="text-[10px] font-bold block mb-1 text-slate-900">Service Type</label><select id="pages-customerservice-32" value={formData.service_type} onChange={e => setFormData({...formData, service_type: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 font-bold"><option>FTTH</option><option>Enterprise</option></select></div>
              <div><label htmlFor="pages-customerservice-33" className="text-[10px] font-bold block mb-1 text-slate-900">Priority</label><select id="pages-customerservice-33" value={formData.priority} onChange={e => setFormData({...formData, priority: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 font-bold"><option>Low</option><option>Medium</option><option>High</option></select></div>
              
              <div className="sm:col-span-2 md:col-span-4"><label htmlFor="pages-customerservice-34" className="text-[10px] font-bold block mb-1 text-slate-900">Issue Description</label><textarea id="pages-customerservice-34" required placeholder="Detailed Issue Description" onChange={e => setFormData({...formData, description: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg h-24 bg-white text-slate-900 placeholder-slate-400" /></div>
              
              <div className="sm:col-span-2 flex items-center gap-2 bg-slate-50 p-2.5 rounded-lg border border-slate-300"><input type="checkbox" checked={formData.whatsapp_sos_sent} onChange={e => setFormData({...formData, whatsapp_sos_sent: e.target.checked})} className="w-5 h-5 sm:w-4 sm:h-4 rounded text-emerald-600 border-slate-400"/> <label className="text-[11px] font-bold text-slate-900">WhatsApp SOS Sent</label></div>
              <div className="sm:col-span-2"><label htmlFor="pages-customerservice-35" className="text-[10px] font-bold block mb-1 text-slate-900">Assigned To (Internal Team)</label><input id="pages-customerservice-35" type="text" placeholder="Assigned To (Fiber/NOC Team)" onChange={e => setFormData({...formData, assigned_to: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              
              <div className="sm:col-span-2 md:col-span-4"><label htmlFor="pages-customerservice-36" className="text-[10px] font-bold block mb-1 text-slate-900">Ticket Opened By</label><input id="pages-customerservice-36" type="text" value={user?.fullname || 'System'} readOnly className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-200 text-slate-700 font-bold" /></div>
              
              <div className="sm:col-span-2 md:col-span-4 flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                {ticketOutcomeUnknown && <button type="button" onClick={() => { setTicketOutcomeUnknown(false); setErrorMessage(''); }} className="px-4 py-2.5 rounded-lg border border-amber-600 text-amber-900 font-bold text-sm w-full sm:w-auto">I checked the list; allow retry</button>}
                <button type="submit" disabled={ticketSaving || ticketOutcomeUnknown} className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:opacity-50">{ticketSaving ? 'Saving…' : 'Log Query'}</button>
              </div>
              </fieldset>
            </form>
          </div>
        </div>
      )}

      {/* CLOSE QUERY MODAL */}
      {closingTicket && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={closeTicketDialogRef} role="dialog" aria-modal="true" aria-busy={ticketSaving} aria-labelledby="cs-close-ticket-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-2xl max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="cs-close-ticket-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Close Ticket: {closingTicket.id}</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleCloseTicket} className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-sm">
              <div><label htmlFor="pages-customerservice-37" className="text-[10px] font-bold block mb-1 text-slate-900">Query Status</label><select id="pages-customerservice-37" required disabled={!canOverrideTicketClosure} value={closingTicket.status} onChange={e => setClosingTicket({...closingTicket, status: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 font-bold">{canOverrideTicketClosure ? <><option value="Resolved">Resolved</option><option value="Closed">Closed</option></> : <option value="Closed">Closed</option>}</select></div>
              <div><label htmlFor="pages-customerservice-38" className="text-[10px] font-bold block mb-1 text-slate-900">Resolution Date/Time</label><input id="pages-customerservice-38" type="datetime-local" value={closingTicket.resolution_datetime || ''} onChange={e => setClosingTicket({...closingTicket, resolution_datetime: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900" /></div>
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
              
              <div><label htmlFor="pages-customerservice-39" className="text-[10px] font-bold block mb-1 text-slate-900">Mean Time to Resolve (MTTR)</label><input id="pages-customerservice-39" type="text" placeholder="e.g. 2 Hours" onChange={e => setClosingTicket({...closingTicket, mttr: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-500" /></div>
              <div><label htmlFor="pages-customerservice-40" className="text-[10px] font-bold block mb-1 text-slate-900">Resolved By (Tech Name)</label><input id="pages-customerservice-40" type="text" placeholder="Technician Name" onChange={e => setClosingTicket({...closingTicket, resolution_by: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-50 text-slate-900 placeholder-slate-500" /></div>
              
              <div className="sm:col-span-2"><label htmlFor="pages-customerservice-41" className="text-[10px] font-bold block mb-1 text-slate-900">Customer Feedback</label><textarea id="pages-customerservice-41" placeholder="Customer Feedback / Notes" onChange={e => setClosingTicket({...closingTicket, customer_feedback: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 h-20 placeholder-slate-500" /></div>
              <div className="sm:col-span-2"><label htmlFor="pages-customerservice-42" className="text-[10px] font-bold block mb-1 text-slate-900">Official Closure Notes</label><textarea id="pages-customerservice-42" required placeholder="Detailed Closure Notes" onChange={e => setClosingTicket({...closingTicket, closure_notes: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg bg-white text-slate-900 h-20 placeholder-slate-500" /></div>
              
              <div className="sm:col-span-2"><label htmlFor="pages-customerservice-43" className="text-[10px] font-bold block mb-1 text-slate-900">Ticket Closed By</label><input id="pages-customerservice-43" type="text" value={user?.fullname || 'System'} readOnly className="w-full border border-slate-300 p-2.5 rounded-lg bg-slate-200 text-slate-700 font-bold" /></div>
              
              <div className="sm:col-span-2 flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" onClick={() => setClosingTicket(null)} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                <button type="submit" className="px-4 py-2.5 sm:py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition">Formally Close Ticket</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* VIEW / PRINT DAILY REPORT MODAL */}
      {viewingReport && canViewCustomerCareReports && (
        <div className="fixed inset-0 bg-slate-900/80 flex items-center justify-center p-2 sm:p-6 z-[100] print:p-0 print:bg-white">
          <div role="dialog" aria-modal="true" aria-labelledby="cc-report-viewer-title" className="bg-white rounded-xl w-full max-w-4xl max-h-[90vh] sm:max-h-[85vh] flex flex-col overflow-hidden shadow-2xl print:shadow-none print:max-h-none print:h-auto print:rounded-none">
            
            <div className="p-4 sm:p-6 border-b border-slate-200 flex flex-col sm:flex-row justify-between sm:items-center gap-3 bg-slate-50 no-print shrink-0">
              <h2 id="cc-report-viewer-title" className="font-bold text-xl text-slate-900 flex items-center gap-2"><FileText className="text-blue-700"/> Document Viewer</h2>
              <div className="flex gap-2">
                <button type="button" onClick={() => window.print()} className="bg-slate-800 hover:bg-slate-700 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><Printer className="w-4 h-4"/> Print</button>
                <button type="button" onClick={() => setViewingReport(null)} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Close</button>
              </div>
            </div>

            <div className="p-6 sm:p-10 overflow-y-auto custom-scrollbar text-sm print:overflow-visible print:p-4 text-black font-sans print-document">
              
              <div className="text-center mb-8 border-b-2 border-slate-800 pb-4">
                <h1 className="text-xl sm:text-2xl font-black uppercase tracking-wider mb-2 text-slate-900">Daily Customer Care Activity Report</h1>
                <div className="flex justify-between font-bold text-sm sm:text-base mt-4 text-slate-900">
                  <p>Date: <span className="font-normal">{viewingReport.report_date}</span></p>
                  <p>Representative: <span className="font-normal uppercase">{viewingReport.fullname}</span></p>
                </div>
              </div>

              <div className="mb-6">
                <h3 className="font-bold text-lg border-b border-slate-300 pb-1 mb-3 text-slate-900">1. Interaction Overview</h3>
                <p className="text-xs mb-2 text-slate-800">Total volume of customer touchpoints across all primary channels.</p>
                <div className="overflow-x-auto w-full">
                  <table className="erp-readable-table w-full text-left border-collapse border border-slate-400 min-w-[500px]">
                    <thead className="bg-slate-100">
                      <tr>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold">Channel</th>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold text-center">Successful Interactions</th>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold text-center">Pending/Follow-up</th>
                      </tr>
                    </thead>
                    <tbody className="text-slate-900">
                      {['phone', 'whatsapp', 'email', 'in_person'].map(ch => {
                        const parsedChannels = viewingReportDetails.channels;
                        const data = parsedChannels[ch] || { success: 0, pending: 0 };
                        // Fallback for older data that only had a single number per channel
                        const success = typeof data === 'object' ? reportNumber(data.success) : reportNumber(data);
                        const pending = typeof data === 'object' ? reportNumber(data.pending) : 0;
                        
                        return (
                          <tr key={ch}>
                            <td className="border border-slate-400 p-2 font-bold uppercase text-[11px]">{ch.replace('_', ' ')}</td>
                            <td className="border border-slate-400 p-2 text-center font-mono">{success}</td>
                            <td className="border border-slate-400 p-2 text-center font-mono text-red-700 font-bold">{pending}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="mb-6">
                <h3 className="font-bold text-lg border-b border-slate-300 pb-1 mb-3 text-slate-900">2. Customer Interaction Log</h3>
                <p className="text-xs mb-2 text-slate-800">Detailed record of every customer touchpoint, including identification and specific concerns.</p>
                <div className="overflow-x-auto w-full">
                  <table className="erp-readable-table w-full text-left border-collapse border border-slate-400 text-xs min-w-[700px]">
                    <thead className="bg-slate-100">
                      <tr>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold">S/N</th>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold">ID / Account Number</th>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold">Issue / Nature of Interaction</th>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold text-center">VNQ or VND</th>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold text-center">Update Profile</th>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold text-center">Update VNCL</th>
                        <th className="border border-slate-400 p-2 text-slate-900 font-bold text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="text-slate-900">
                      {viewingReportDetails.interactions.map((log, i) => (
                        <tr key={i}>
                          <td className="border border-slate-400 p-2 text-center font-bold">{i + 1}</td>
                          <td className="border border-slate-400 p-2 font-mono font-bold text-blue-800">{reportText(log.account_id, '')}</td>
                          <td className="border border-slate-400 p-2 uppercase">{reportText(log.issue, '')}</td>
                          <td className="border border-slate-400 p-2 text-center font-bold">{reportText(log.recorded_in, '')}</td>
                          <td className="border border-slate-400 p-2 text-center font-bold">{reportText(log.profile_updated, '')}</td>
                          <td className="border border-slate-400 p-2 text-center font-bold">{reportText(log.vncl_updated, '')}</td>
                          <td className="border border-slate-400 p-2 text-center font-bold">{reportText(log.status, '')}</td>
                        </tr>
                      ))}
                      {viewingReportDetails.interactions.length === 0 && <tr><td colSpan="7" className="border border-slate-400 p-4 text-center font-medium">No individual interactions logged.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 mb-6 text-slate-900">
                <div>
                  <h3 className="font-bold text-lg border-b border-slate-300 pb-1 mb-3">3. Ticketing & Issue Tracking</h3>
                  <ul className="erp-readable-list space-y-1.5 text-sm">
                    <li><span className="font-bold">New Tickets Raised:</span> {reportNumber(viewingReportDetails.ticketing.new)}</li>
                    <li><span className="font-bold">Tickets Resolved:</span> {reportNumber(viewingReportDetails.ticketing.resolved)}</li>
                    <li><span className="font-bold">Escalated to Technical/Billing:</span> {reportNumber(viewingReportDetails.ticketing.escalated)}</li>
                    <li className="pt-2"><span className="font-bold">Top 3 Issue Categories:</span> <br/><span className="uppercase text-slate-700">{reportText(viewingReportDetails.ticketing.top_issues)}</span></li>
                  </ul>
                </div>
                <div>
                  <h3 className="font-bold text-lg border-b border-slate-300 pb-1 mb-3">4. Financial Transactions</h3>
                  <ul className="erp-readable-list space-y-1.5 text-sm">
                    <li><span className="font-bold">Total Payments Received:</span> {reportNumber(viewingReportDetails.financial.received)}</li>
                    <li><span className="font-bold">Total Value Documented:</span> {formatMoney(viewingReportDetails.financial.value, { maximumFractionDigits: 0 })}</li>
                    <li className="pt-2"><span className="font-bold">Payment Methods Used:</span> <br/><span className="uppercase text-slate-700">{reportText(viewingReportDetails.financial.methods)}</span></li>
                    <li className="pt-2"><span className="font-bold text-red-800">Discrepancies/Failed Attempts:</span> <br/><span className="uppercase text-red-700 font-bold">{reportText(viewingReportDetails.financial.discrepancies, 'NONE')}</span></li>
                  </ul>
                </div>
              </div>

              <div className="mb-6 text-slate-900">
                <h3 className="font-bold text-lg border-b border-slate-300 pb-1 mb-3">5. Social Media Engagement</h3>
                <ul className="erp-readable-list space-y-1 text-sm">
                  <li><span className="font-bold">How many social media posts:</span> {reportNumber(viewingReportDetails.social.posts)}</li>
                  <li><span className="font-bold">Comments/Public Replies:</span> {reportNumber(viewingReportDetails.social.replies)}</li>
                  <li><span className="font-bold">How many likes and followers:</span> {reportNumber(viewingReportDetails.social.followers)}</li>
                  <li className="pt-2"><span className="font-bold">List platforms:</span> <br/><span className="text-slate-700">{reportText(viewingReportDetails.social.platforms)}</span></li>
                </ul>
              </div>

              <div className="mb-6 bg-slate-100 p-5 border border-slate-300 text-slate-900 rounded-lg">
                <h3 className="font-bold text-lg border-b border-slate-300 pb-2 mb-3">6. Summary & Observations</h3>
                <p className="mb-4"><span className="font-bold block mb-1">Key Highlights:</span> <span className="uppercase text-slate-800 leading-relaxed block">{reportText(viewingReportDetails.summary.highlights)}</span></p>
                <p><span className="font-bold block mb-1">Action Items for Tomorrow:</span> <span className="uppercase text-slate-800 leading-relaxed block">{reportText(viewingReportDetails.summary.action_items)}</span></p>
              </div>

              <div className="mt-16 pt-8 border-t-2 border-slate-800 text-center font-bold text-slate-900">
                <p className="mx-auto w-64 border-b-2 border-slate-800 mb-2"></p>
                <p>Customer Service Representative Signature</p>
              </div>

            </div>
          </div>
        </div>
      )}

    </ModuleLayout>
  );
}