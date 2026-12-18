/**
 * Fibre Technician KPI
 *
 * Routed page that replaces the "Voix Networks Fibre Technician KPI" workbook.
 * HR enters the operational fields, the Team Lead's technical ratings and the
 * Customer Care post-visit ratings in one modal; the server stores and recomputes
 * the score, and this page explains it: per-technician monthly averages, the
 * weighted areas, unresolved tickets and the performance band.
 *
 * All arithmetic comes from `shared/fiberKpi.js`, so the preview shown while
 * typing is exactly what the API will store.
 */
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import CsvExportButton from '../components/CsvExportButton.jsx';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import {
  Activity,
  BadgeCheck,
  Clock3,
  Gauge,
  LoaderCircle,
  RefreshCw,
  Search,
  Trash2,
  UserRound,
  Wrench,
  X
} from 'lucide-react';
import { getBusinessIsoDate } from '../utils/billingDates.js';
import { computeDailyKpi, KPI_WEIGHTS, PERFORMANCE_BANDS } from '../../../shared/fiberKpi.js';

/** Roles allowed to enter or correct scores (mirrors the API's manage list). */
const KPI_MANAGE_ROLES = ['HR', 'Management', 'GM', 'Dev'];

/** Rating labels from the workbook, shared by both rating blocks. */
const RATING_SCALE = [
  { value: 1, label: '1 · Poor' },
  { value: 2, label: '2 · Below standard' },
  { value: 3, label: '3 · Competent' },
  { value: 4, label: '4 · Very good' },
  { value: 5, label: '5 · Excellent' }
];

/** Tailwind classes per performance band, defined once so chips agree. */
const BAND_STYLES = {
  emerald: 'bg-emerald-100 text-emerald-900 border-emerald-200',
  teal: 'bg-teal-100 text-teal-900 border-teal-200',
  amber: 'bg-amber-100 text-amber-900 border-amber-200',
  orange: 'bg-orange-100 text-orange-900 border-orange-200',
  rose: 'bg-rose-100 text-rose-900 border-rose-200',
  slate: 'bg-slate-100 text-slate-700 border-slate-200'
};

/** Empty draft: a fresh day for the technician currently selected. */
function blankDraft(technicianId = '') {
  return {
    technician_id: technicianId,
    work_date: getBusinessIsoDate(),
    team_name: '',
    work_order_id: '',
    tickets_assigned: '',
    tickets_completed: '',
    unresolved_reason: '',
    resumption_time: '',
    departure_time: '',
    work_order_collected: false,
    requisition_completed: false,
    tools_ready: false,
    target_minutes_per_ticket: '',
    actual_minutes_per_ticket: '',
    fault_detection: '',
    otdr_operation: '',
    fault_tracing: '',
    splicing_skill: '',
    technical_comments: '',
    customer_promptness: '',
    customer_courtesy: '',
    customer_communication: '',
    customer_housekeeping: '',
    customer_comments: ''
  };
}

/** Small labelled wrapper so every field in the modal is consistent. */
function Field({ label, hint, children, className = '' }) {
  return (
    <label className={`block min-w-0 text-xs font-bold text-slate-700 ${className}`}>
      <span className="mb-1 block">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] font-normal text-slate-500">{hint}</span>}
    </label>
  );
}

/** 1–5 rating selector; a blank option keeps "not assessed" expressible. */
function RatingSelect({ label, value, onChange, disabled }) {
  return (
    <Field label={label}>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
        className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm font-normal text-slate-900"
      >
        <option value="">Not assessed</option>
        {RATING_SCALE.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </Field>
  );
}

export default function FiberKpi() {
  const { authFetch, hasRole, staff, user } = useContext(AppContext);
  const { confirm, notify } = useFeedback();
  const canManage = hasRole(KPI_MANAGE_ROLES);
  const [month, setMonth] = useState(getBusinessIsoDate().slice(0, 7));
  const [records, setRecords] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [totals, setTotals] = useState({ days: 0, technicians: 0, average: 0, unresolved_tickets: 0 });
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [bandFilter, setBandFilter] = useState('all');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [draft, setDraft] = useState(() => blankDraft());
  // Escape closes the scorecard dialog unless a score is being saved.
  const kpiDialogRef = useRef(null);
  useEscapeToClose(isModalOpen, () => setIsModalOpen(false), { enabled: !isSaving, containerRef: kpiDialogRef });
  const requestGeneration = useRef(0);

  /** Technicians that can be scored: active staff with a field-facing role. */
  const technicians = useMemo(() => (Array.isArray(staff) ? staff : [])
    .filter((person) => (person.roles || []).some((role) => ['Fiber', 'HOD Fiber'].includes(role)))
    .sort((a, b) => String(a.fullname || a.id).localeCompare(String(b.fullname || b.id))), [staff]);

  const loadMonth = useCallback(async (targetMonth = month) => {
    const generation = ++requestGeneration.current;
    setIsLoading(true);
    setErrorMessage('');
    try {
      const response = await authFetch(`/api/fiber-kpi?month=${encodeURIComponent(targetMonth)}`);
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'Technician scorecards could not be loaded.');
      if (generation !== requestGeneration.current) return;
      setRecords(Array.isArray(body.records) ? body.records : []);
      setSummaries(Array.isArray(body.summaries) ? body.summaries : []);
      setTotals(body.totals || { days: 0, technicians: 0, average: 0, unresolved_tickets: 0 });
    } catch (error) {
      if (generation !== requestGeneration.current) return;
      setRecords([]);
      setSummaries([]);
      setErrorMessage(error.message || 'Technician scorecards could not be loaded.');
    } finally {
      if (generation === requestGeneration.current) setIsLoading(false);
    }
  }, [authFetch, month]);

  useEffect(() => { loadMonth(month); }, [loadMonth, month]);

  /** Live preview of the score, computed with the same engine as the API. */
  const draftScore = useMemo(() => computeDailyKpi({
    resumptionTime: draft.resumption_time,
    departureTime: draft.departure_time,
    readiness: {
      workOrderCollected: draft.work_order_collected,
      requisitionCompleted: draft.requisition_completed,
      toolsReady: draft.tools_ready
    },
    ticketsAssigned: Number(draft.tickets_assigned) || 0,
    ticketsCompleted: Number(draft.tickets_completed) || 0,
    targetMinutesPerTicket: draft.target_minutes_per_ticket,
    actualMinutesPerTicket: draft.actual_minutes_per_ticket,
    technical: {
      faultDetection: draft.fault_detection,
      otdr: draft.otdr_operation,
      faultTracing: draft.fault_tracing,
      splicing: draft.splicing_skill
    },
    customer: {
      promptness: draft.customer_promptness,
      courtesy: draft.customer_courtesy,
      communication: draft.customer_communication,
      housekeeping: draft.customer_housekeeping
    }
  }), [draft]);

  const filteredRecords = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return records.filter((record) => {
      const matchesBand = bandFilter === 'all' || record.performance_band === bandFilter;
      const matchesSearch = !query || [record.technician_name, record.technician_id, record.work_date, record.team_name, record.work_order_id]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
      return matchesBand && matchesSearch;
    });
  }, [bandFilter, records, searchQuery]);

  const openScorecard = (record = null) => {
    setErrorMessage('');
    // Editing an existing day pre-fills every stored input so a correction does
    // not silently zero a field the form did not show.
    setDraft(record ? {
      technician_id: record.technician_id,
      work_date: record.work_date,
      team_name: record.team_name || '',
      work_order_id: record.work_order_id || '',
      tickets_assigned: String(record.tickets_assigned ?? ''),
      tickets_completed: String(record.tickets_completed ?? ''),
      unresolved_reason: record.unresolved_reason || '',
      resumption_time: record.resumption_time || '',
      departure_time: record.departure_time || '',
      work_order_collected: Boolean(record.work_order_collected),
      requisition_completed: Boolean(record.requisition_completed),
      tools_ready: Boolean(record.tools_ready),
      target_minutes_per_ticket: record.target_minutes_per_ticket ?? '',
      actual_minutes_per_ticket: record.actual_minutes_per_ticket ?? '',
      fault_detection: record.ratings?.fault_detection ?? '',
      otdr_operation: record.ratings?.otdr_operation ?? '',
      fault_tracing: record.ratings?.fault_tracing ?? '',
      splicing_skill: record.ratings?.splicing_skill ?? '',
      technical_comments: record.technical_comments || '',
      customer_promptness: record.ratings?.customer_promptness ?? '',
      customer_courtesy: record.ratings?.customer_courtesy ?? '',
      customer_communication: record.ratings?.customer_communication ?? '',
      customer_housekeeping: record.ratings?.customer_housekeeping ?? '',
      customer_comments: record.customer_comments || ''
    } : blankDraft(technicians[0]?.id || ''));
    setIsModalOpen(true);
  };

  const handleSave = async (event) => {
    event.preventDefault();
    if (isSaving) return;
    setIsSaving(true);
    setErrorMessage('');
    try {
      const response = await authFetch('/api/fiber-kpi', { method: 'POST', body: JSON.stringify(draft) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = Array.isArray(body.errors) && body.errors.length > 1 ? ` ${body.errors.slice(1).join(' ')}` : '';
        throw new Error(`${body.message || 'The scorecard could not be saved.'}${detail}`);
      }
      notify(body.message || 'Daily KPI scorecard saved.', { type: 'success' });
      setIsModalOpen(false);
      // A scorecard for another month must not vanish from view after saving.
      setMonth(String(draft.work_date).slice(0, 7));
      await loadMonth(String(draft.work_date).slice(0, 7));
    } catch (error) {
      setErrorMessage(error.message || 'The scorecard could not be saved.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (record) => {
    const approved = await confirm({
      title: 'Remove this scorecard?',
      message: `This deletes the ${record.work_date} KPI for ${record.technician_name}. The removal is written to the audit trail.`,
      confirmLabel: 'Remove scorecard',
      tone: 'danger'
    });
    if (!approved) return;
    setErrorMessage('');
    try {
      const response = await authFetch(`/api/fiber-kpi/${encodeURIComponent(record.id)}`, { method: 'DELETE' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The scorecard could not be removed.');
      notify('Scorecard removed.', { type: 'success' });
      await loadMonth(month);
    } catch (error) {
      setErrorMessage(error.message || 'The scorecard could not be removed.');
    }
  };

  const monthLabel = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-NG', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (
    <ModuleLayout
      print
      title="Fibre Technician KPI"
      subtitle="Daily work-order performance: punctuality, readiness, completion, time, technical skill and customer care"
      icon={<Gauge className="w-6 h-6" />}
      csvExport={{
        filename: `fibre-technician-kpi-${month}`,
        label: 'Export scorecards',
        rows: filteredRecords,
        columns: [
          { label: 'Work date', key: 'work_date' },
          { label: 'Technician', key: 'technician_name' },
          { label: 'Staff ID', key: 'technician_id' },
          { label: 'Team', key: 'team_name' },
          { label: 'Work order', key: 'work_order_id' },
          { label: 'Tickets assigned', key: 'tickets_assigned' },
          { label: 'Tickets completed', key: 'tickets_completed' },
          { label: 'Unresolved reason', key: 'unresolved_reason' },
          { label: 'Resumption', key: 'resumption_time' },
          { label: 'Departure', key: 'departure_time' },
          { label: 'Total KPI /100', key: 'total_score' },
          { label: 'Weight available', key: 'max_available' },
          { label: 'Performance band', key: 'performance_band' }
        ]
      }}
      headerActions={canManage && (
        <button
          type="button"
          onClick={() => openScorecard()}
          disabled={technicians.length === 0}
          className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
        >
          <BadgeCheck aria-hidden="true" className="h-4 w-4" /> Score a technician
        </button>
      )}
      filterBar={(
        <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-end">
          <Field label="Month" className="w-full sm:w-44">
            <input
              type="month"
              aria-label="KPI month"
              value={month}
              onChange={(event) => setMonth(event.target.value || getBusinessIsoDate().slice(0, 7))}
              className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900"
            />
          </Field>
          <label className="relative min-w-0 flex-1">
            <span className="mb-1 block text-xs font-bold text-slate-700">Search scorecards</span>
            <span className="relative block">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                aria-label="Search scorecards"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Technician, team, work order, or date"
                className="min-h-10 w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-9 text-sm font-normal text-slate-900 placeholder:text-slate-500"
              />
              {searchQuery && <button type="button" aria-label="Clear scorecard search" onClick={() => setSearchQuery('')} className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"><X aria-hidden="true" className="h-4 w-4" /></button>}
            </span>
          </label>
          <Field label="Performance band" className="w-full sm:w-48">
            <select
              aria-label="Filter scorecards by performance band"
              value={bandFilter}
              onChange={(event) => setBandFilter(event.target.value)}
              className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900"
            >
              <option value="all">All bands</option>
              {PERFORMANCE_BANDS.map((entry) => <option key={entry.band} value={entry.band}>{entry.band}</option>)}
            </select>
          </Field>
          <button
            type="button"
            onClick={() => loadMonth(month)}
            disabled={isLoading}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-50"
          >
            {isLoading ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
            Refresh
          </button>
        </div>
      )}
    >
      {errorMessage && !isModalOpen && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{errorMessage}</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Days scored · {monthLabel}</p>
          <p className="mt-1 text-2xl font-black text-slate-900">{totals.days}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Technicians</p>
          <p className="mt-1 text-2xl font-black text-slate-900">{totals.technicians}</p>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">Team average KPI</p>
          <p className="mt-1 text-2xl font-black text-emerald-950">{totals.average || 0}<span className="text-sm font-bold"> / 100</span></p>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-[10px] font-bold uppercase tracking-wide text-amber-900">Unresolved tickets</p>
          <p className="mt-1 text-2xl font-black text-amber-950">{totals.unresolved_tickets}</p>
          <p className="text-[11px] text-amber-900">Kept in the completion score by design</p>
        </div>
      </div>

      <section aria-label="Technician monthly summary" className="mt-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="flex items-center gap-2 text-sm font-black text-slate-900"><Activity aria-hidden="true" className="h-4 w-4 text-voix-700" /> Monthly summary by technician</h2>
        {isLoading ? (
          <p role="status" className="mt-3 text-sm font-semibold text-slate-600">Loading scorecards…</p>
        ) : summaries.length === 0 ? (
          <p className="mt-3 rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600">No scorecards recorded for {monthLabel} yet.{canManage ? ' Use “Score a technician” to start the month.' : ''}</p>
        ) : (
          <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {summaries.map((entry) => {
              const band = PERFORMANCE_BANDS.find((item) => item.band === entry.band);
              return (
                <li key={entry.technician_id} className={`rounded-lg border p-3 ${BAND_STYLES[band?.tone || 'slate']}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-bold">{entry.technician_name}</p>
                      <p className="text-[11px] font-semibold opacity-80">{entry.daysScored} day{entry.daysScored === 1 ? '' : 's'} scored · {entry.unresolved_tickets} unresolved</p>
                    </div>
                    <span className="shrink-0 rounded-full bg-white/70 px-2 py-0.5 text-sm font-black">{entry.average}</span>
                  </div>
                  <p className="mt-1 text-[11px] font-bold uppercase tracking-wide">{entry.band}</p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Daily KPI scorecards" className="mt-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-black text-slate-900"><Clock3 aria-hidden="true" className="h-4 w-4 text-voix-700" /> Daily scorecards</h2>
          <p role="status" aria-live="polite" className="text-xs font-semibold text-slate-600">Showing {filteredRecords.length} of {records.length}</p>
        </div>
        {!isLoading && records.length > 0 && filteredRecords.length === 0 && (
          <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm font-semibold text-slate-600">No scorecard matches this search and band.</p>
        )}
        <ul className="erp-readable-list space-y-2">
          {filteredRecords.map((record) => {
            const band = PERFORMANCE_BANDS.find((item) => item.band === record.performance_band);
            return (
              <li key={record.id}>
                <article className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="flex items-center gap-1.5 font-bold text-slate-900"><UserRound aria-hidden="true" className="h-4 w-4 text-slate-500" /> {record.technician_name}</h3>
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${BAND_STYLES[band?.tone || 'slate']}`}>{record.performance_band} · {record.total_score}/{record.max_available}</span>
                    </div>
                    <p className="mt-1 text-xs font-semibold text-slate-600">{record.work_date} · {record.team_name || 'No team recorded'}{record.work_order_id ? ` · ${record.work_order_id}` : ''}</p>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {record.tickets_completed} of {record.tickets_assigned} tickets completed
                      {record.tickets_assigned > record.tickets_completed && record.unresolved_reason ? ` · ${record.unresolved_reason}` : ''}
                    </p>
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 gap-2">
                      <button type="button" onClick={() => openScorecard(record)} className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">Edit</button>
                      <button type="button" onClick={() => handleDelete(record)} aria-label={`Remove scorecard for ${record.technician_name} on ${record.work_date}`} className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50"><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /> Remove</button>
                    </div>
                  )}
                </article>
              </li>
            );
          })}
        </ul>
      </section>

      {isModalOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-2 sm:p-4">
          <section ref={kpiDialogRef} role="dialog" aria-modal="true" aria-labelledby="kpi-dialog-title" aria-busy={isSaving} className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h2 id="kpi-dialog-title" className="text-lg font-black text-slate-900">Daily KPI scorecard</h2>
                <p className="mt-1 text-xs text-slate-600">One row per technician per workday. The server recalculates the score from these inputs.</p>
              </div>
              <button type="button" onClick={() => setIsModalOpen(false)} aria-label="Close scorecard" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X aria-hidden="true" className="h-4 w-4" /></button>
            </div>

            {errorMessage && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{errorMessage}</p>}

            <form onSubmit={handleSave} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <fieldset disabled={isSaving} className="contents">
                <Field label="Technician">
                  <select required aria-label="Technician" value={draft.technician_id} onChange={(event) => setDraft({ ...draft, technician_id: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900">
                    <option value="">Select technician…</option>
                    {technicians.map((person) => <option key={person.id} value={person.id}>{person.fullname || person.id}</option>)}
                  </select>
                </Field>
                <Field label="Work date">
                  <input type="date" required aria-label="Work date" max={getBusinessIsoDate()} value={draft.work_date} onChange={(event) => setDraft({ ...draft, work_date: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                </Field>
                <Field label="Team / crew">
                  <input type="text" maxLength={120} value={draft.team_name} onChange={(event) => setDraft({ ...draft, team_name: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                </Field>
                <Field label="Work order number">
                  <input type="text" maxLength={64} value={draft.work_order_id} onChange={(event) => setDraft({ ...draft, work_order_id: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                </Field>

                <div className="sm:col-span-2 mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <h3 className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wide text-slate-700"><Clock3 aria-hidden="true" className="h-3.5 w-3.5" /> Attendance & punctuality · {KPI_WEIGHTS.attendance} pts</h3>
                  <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="Resumption time" hint="Full 5 points at or before 08:00; minus 1 per completed 15 minutes late.">
                      <input type="time" aria-label="Resumption time" value={draft.resumption_time} onChange={(event) => setDraft({ ...draft, resumption_time: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                    </Field>
                    <Field label="Departure time" hint="Full 5 points at or before 09:00; same 15-minute rule.">
                      <input type="time" aria-label="Departure time" value={draft.departure_time} onChange={(event) => setDraft({ ...draft, departure_time: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                    </Field>
                  </div>
                </div>

                <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <h3 className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wide text-slate-700"><Wrench aria-hidden="true" className="h-3.5 w-3.5" /> Field readiness · {KPI_WEIGHTS.readiness} pts</h3>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {[
                      ['work_order_collected', 'Work order collected', '3 pts'],
                      ['requisition_completed', 'Requisition completed', '3 pts'],
                      ['tools_ready', 'Tools & materials ready', '4 pts']
                    ].map(([key, label, points]) => (
                      <label key={key} className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-xs font-semibold text-slate-800">
                        <input type="checkbox" checked={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.checked })} className="h-4 w-4 accent-voix-700" />
                        <span>{label} <span className="text-slate-500">({points})</span></span>
                      </label>
                    ))}
                  </div>
                </div>

                <Field label="Tickets assigned">
                  <input type="number" min="0" step="1" required value={draft.tickets_assigned} onChange={(event) => setDraft({ ...draft, tickets_assigned: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                </Field>
                <Field label="Tickets completed" hint="Unresolved tickets stay in the denominator; record the reason instead.">
                  <input type="number" min="0" step="1" required value={draft.tickets_completed} onChange={(event) => setDraft({ ...draft, tickets_completed: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                </Field>
                <Field label="Unresolved ticket reasons" className="sm:col-span-2" hint="Access issues, customer absence, outages or other blockers.">
                  <input type="text" maxLength={500} value={draft.unresolved_reason} onChange={(event) => setDraft({ ...draft, unresolved_reason: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                </Field>

                <Field label="Target minutes per ticket" hint={`Time management · ${KPI_WEIGHTS.timeManagement} pts (15 × target ÷ actual, capped)`}>
                  <input type="number" min="0.1" step="0.1" value={draft.target_minutes_per_ticket} onChange={(event) => setDraft({ ...draft, target_minutes_per_ticket: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                </Field>
                <Field label="Actual minutes per ticket" hint="Leave both blank when the day was not time-measured.">
                  <input type="number" min="0.1" step="0.1" value={draft.actual_minutes_per_ticket} onChange={(event) => setDraft({ ...draft, actual_minutes_per_ticket: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                </Field>

                <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <h3 className="text-xs font-black uppercase tracking-wide text-slate-700">Team Lead · technical assessment · {KPI_WEIGHTS.technical} pts</h3>
                  <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <RatingSelect label="Fault detection" value={draft.fault_detection} onChange={(value) => setDraft({ ...draft, fault_detection: value })} disabled={isSaving} />
                    <RatingSelect label="OTDR operation" value={draft.otdr_operation} onChange={(value) => setDraft({ ...draft, otdr_operation: value })} disabled={isSaving} />
                    <RatingSelect label="Fault tracing" value={draft.fault_tracing} onChange={(value) => setDraft({ ...draft, fault_tracing: value })} disabled={isSaving} />
                    <RatingSelect label="Splicing skill" value={draft.splicing_skill} onChange={(value) => setDraft({ ...draft, splicing_skill: value })} disabled={isSaving} />
                  </div>
                  <Field label="Team Lead evidence / comments" className="mt-3">
                    <input type="text" maxLength={500} value={draft.technical_comments} onChange={(event) => setDraft({ ...draft, technical_comments: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                  </Field>
                </div>

                <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <h3 className="text-xs font-black uppercase tracking-wide text-slate-700">Customer Care · post-visit feedback · {KPI_WEIGHTS.customer} pts</h3>
                  <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <RatingSelect label="Prompt attendance" value={draft.customer_promptness} onChange={(value) => setDraft({ ...draft, customer_promptness: value })} disabled={isSaving} />
                    <RatingSelect label="Courtesy / respect" value={draft.customer_courtesy} onChange={(value) => setDraft({ ...draft, customer_courtesy: value })} disabled={isSaving} />
                    <RatingSelect label="Communication" value={draft.customer_communication} onChange={(value) => setDraft({ ...draft, customer_communication: value })} disabled={isSaving} />
                    <RatingSelect label="Housekeeping & property care" value={draft.customer_housekeeping} onChange={(value) => setDraft({ ...draft, customer_housekeeping: value })} disabled={isSaving} />
                  </div>
                  <Field label="Customer comments / complaint" className="mt-3">
                    <input type="text" maxLength={500} value={draft.customer_comments} onChange={(event) => setDraft({ ...draft, customer_comments: event.target.value })} className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900" />
                  </Field>
                </div>
              </fieldset>

              {/* Live preview so HR sees the effect of a correction immediately. */}
              <div className="sm:col-span-2 rounded-lg border border-voix-200 bg-voix-50 p-3" role="status" aria-live="polite">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold uppercase tracking-wide text-voix-900">Live score preview</p>
                  <p className="text-sm font-black text-voix-900">
                    {draftScore.total} / {draftScore.maxAvailable} · {draftScore.percentage}% · {draftScore.band}
                  </p>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] font-semibold text-voix-900 sm:grid-cols-3 lg:grid-cols-6">
                  {[
                    ['Attendance', draftScore.areas.attendance],
                    ['Readiness', draftScore.areas.readiness],
                    ['Completion', draftScore.areas.completion],
                    ['Time', draftScore.areas.timeManagement],
                    ['Technical', draftScore.areas.technical],
                    ['Customer', draftScore.areas.customer]
                  ].map(([label, area]) => (
                    <p key={label} className="rounded bg-white/70 px-2 py-1">{label}: {area.points === null ? '—' : area.points}<span className="opacity-70">/{area.weight}</span></p>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-voix-800">Scored areas total {draftScore.maxAvailable} of 100 points; unassessed areas are excluded rather than counted as zero.</p>
              </div>

              <div className="sm:col-span-2 flex flex-col-reverse gap-2 border-t border-slate-200 pt-3 sm:flex-row sm:justify-end">
                <button type="button" onClick={() => setIsModalOpen(false)} disabled={isSaving} className="min-h-10 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold disabled:opacity-50">Cancel</button>
                <button type="submit" disabled={isSaving || !draft.technician_id} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50">
                  {isSaving && <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />}
                  {isSaving ? 'Saving scorecard…' : 'Save scorecard'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </ModuleLayout>
  );
}
