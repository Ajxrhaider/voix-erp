/**
 * Field Operations (Forms A / B / D)
 *
 * The three field forms from the reference folder, in one routed page:
 *
 * - **Form A — Work plan**: build the morning plan line by line (ticket, team,
 *   tools, nature of job, labour) and print it exactly as written.
 * - **Form B — Work order sheet**: pick an existing work order and print the
 *   maintenance sheet with its ticket, location and issued materials. Nothing
 *   is stored twice: the sheet is derived from the work order.
 * - **Form D — Daily activities**: the end-of-day return per technician, with
 *   the material movement table, blockers and team-lead approval.
 *
 * Validation rules come from `shared/fieldOps.js`, the same module the API
 * uses, so the browser rejects exactly what the server would.
 */
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import {
  CalendarDays,
  ClipboardList,
  LoaderCircle,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Trash2,
  Truck,
  X
} from 'lucide-react';
import { getBusinessIsoDate } from '../utils/billingDates.js';
import {
  DAILY_ACTIVITY_MATERIALS,
  FIELD_OPS_MANAGE_ROLES,
  buildWorkOrderSheet,
  summariseDailyActivities,
  validateDailyActivity,
  validateWorkPlan
} from '../../../shared/fieldOps.js';
import RequisitionFormC from '../components/FieldOps/RequisitionFormC.jsx';
import TechnicianDaySheet from '../components/FieldOps/TechnicianDaySheet.jsx';

/** Tab identifiers, in the order the forms are used during a working day. */
const TABS = [
  { id: 'work-plan', label: 'Form A · Work plan' },
  { id: 'work-orders', label: 'Form B · Work order' },
  { id: 'daily', label: 'Form D · Daily activities' },
  // Form C is a printable sheet, not a stored record: the field teams fill it in
  // and hand it to finance, so it lives beside the other forms for convenience.
  { id: 'requisition', label: 'Form C · Requisition' }
];

/** One blank Form A line. */
const blankPlanLine = () => ({ ticket_id: '', team: '', tools: '', nature_of_job: '', labour: '' });

/** A fresh Form A draft for the current business date. */
const blankPlan = (preparedBy = '') => ({
  plan_date: getBusinessIsoDate(),
  title: 'Daily work plan',
  prepared_by: preparedBy,
  notes: '',
  items: [blankPlanLine()]
});

/** A fresh Form D draft; `technicianId` defaults to the signed-in user. */
const blankActivity = (technicianId = '') => ({
  work_date: getBusinessIsoDate(),
  technician_id: technicianId,
  department: 'Fiber',
  left_for_duties_at: '',
  closed_at: '',
  activitiesText: '',
  teammates: [],
  materials: Object.fromEntries(DAILY_ACTIVITY_MATERIALS.map((field) => [field.key, ''])),
  task_completion: '',
  task_pending: '',
  project_update: '',
  network_performance: '',
  issues_challenges: '',
  other_information: '',
  approved_by: ''
});

/** Small labelled wrapper so every field in the page is consistent. */
function Field({ label, hint, children, className = '' }) {
  return (
    <label className={`block min-w-0 text-xs font-bold text-slate-700 ${className}`}>
      <span className="mb-1 block">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] font-normal text-slate-500">{hint}</span>}
    </label>
  );
}

const inputClass = 'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 placeholder:text-slate-500';

/** Shared print header so every exported sheet identifies the company and date. */
function PrintHeader({ formLabel, title, meta = [] }) {
  return (
    <header className="mb-4 border-b-2 border-slate-900 pb-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[11px] font-black uppercase tracking-[0.18em] text-slate-600">Voix Networks</p>
          <h2 className="text-lg font-black text-slate-950">{formLabel} — {title}</h2>
        </div>
        <p className="text-[11px] font-semibold text-slate-600">Printed {new Date().toLocaleString('en-NG')}</p>
      </div>
      {meta.length > 0 && (
        <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
          {meta.map(([label, value]) => (
            <div key={label} className="flex gap-1">
              <dt className="font-bold text-slate-700">{label}:</dt>
              <dd className="truncate text-slate-900">{value || '—'}</dd>
            </div>
          ))}
        </dl>
      )}
    </header>
  );
}

export default function FieldOperations() {
  const { authFetch, staff, workOrders, teams, user, hasRole } = useContext(AppContext);
  const { confirm, notify } = useFeedback();
  const canManage = hasRole(FIELD_OPS_MANAGE_ROLES);

  const [activeTab, setActiveTab] = useState('work-plan');
  const [month, setMonth] = useState(getBusinessIsoDate().slice(0, 7));
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const [plans, setPlans] = useState([]);
  const [planTotals, setPlanTotals] = useState({ plans: 0, lines: 0, teams: 0 });
  const [planDraft, setPlanDraft] = useState(() => blankPlan(user?.fullname || ''));
  const [openPlan, setOpenPlan] = useState(null);

  const [activities, setActivities] = useState([]);
  const [activityTotals, setActivityTotals] = useState(() => summariseDailyActivities([]));
  const [activityDraft, setActivityDraft] = useState(() => blankActivity());
  const [isActivityModalOpen, setIsActivityModalOpen] = useState(false);
  const [draftErrors, setDraftErrors] = useState([]);

  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState('');
  const requestGeneration = useRef(0);

  /** Which technician the printable day sheet covers; '' = everyone. */
  const [daySheetTechnician, setDaySheetTechnician] = useState('');

  /** Active staff who can own a Form D return. */
  const teamMembers = useMemo(() => (Array.isArray(staff) ? staff : [])
    .filter((person) => person.is_active === undefined || person.is_active === 1 || person.is_active === true)
    .sort((a, b) => String(a.fullname || a.id).localeCompare(String(b.fullname || b.id))), [staff]);

  const teamNameById = useMemo(() => new Map(
    (Array.isArray(teams) ? teams : []).map((team) => [team.id, team.name])
  ), [teams]);

  /** Load the tab that is open; each tab owns one endpoint. */
  const loadMonth = useCallback(async (targetMonth = month) => {
    const generation = ++requestGeneration.current;
    setIsLoading(true);
    setErrorMessage('');
    try {
      const query = `month=${encodeURIComponent(targetMonth)}${searchQuery.trim() ? `&q=${encodeURIComponent(searchQuery.trim())}` : ''}`;
      if (activeTab === 'work-plan') {
        const response = await authFetch(`/api/field-ops/work-plans?${query}`);
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message || 'Work plans could not be loaded.');
        if (generation !== requestGeneration.current) return;
        setPlans(Array.isArray(body.plans) ? body.plans : []);
        setPlanTotals(body.totals || { plans: 0, lines: 0, teams: 0 });
      } else if (activeTab === 'daily') {
        const response = await authFetch(`/api/field-ops/daily-activities?${query}`);
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message || 'Daily activities could not be loaded.');
        if (generation !== requestGeneration.current) return;
        setActivities(Array.isArray(body.activities) ? body.activities : []);
        setActivityTotals(body.totals || summariseDailyActivities([]));
      }
    } catch (error) {
      if (generation !== requestGeneration.current) return;
      setErrorMessage(error.message || 'The field records could not be loaded.');
      if (activeTab === 'work-plan') setPlans([]);
      if (activeTab === 'daily') {
        setActivities([]);
        setActivityTotals(summariseDailyActivities([]));
      }
    } finally {
      if (generation === requestGeneration.current) setIsLoading(false);
    }
  }, [activeTab, authFetch, month, searchQuery]);

  useEffect(() => { loadMonth(month); }, [loadMonth, month]);

  // Escape closes the Form D composer, matching the other dialogs in the app.
  useEffect(() => {
    if (!isActivityModalOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setIsActivityModalOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isActivityModalOpen]);

  // Form B renders instantly from context and Form C is a blank printable sheet,
  // so neither ever holds the spinner.
  useEffect(() => {
    if (activeTab === 'work-orders' || activeTab === 'requisition') setIsLoading(false);
  }, [activeTab]);

  const monthLabel = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-NG', {
    month: 'long', year: 'numeric', timeZone: 'UTC'
  });

  // ---------------------------------------------------------------- Form A ---

  /**
   * Live line-level checks. A blank row is not an error until the author presses
   * Save, so only rows with any content are reported here; the submit path
   * validates the whole plan with the same shared rules.
   */
  const planPreview = useMemo(() => {
    const started = planDraft.items.filter((line) => Object.values(line).some((value) => String(value || '').trim()));
    if (started.length === 0) return { errors: [] };
    const { errors } = validateWorkPlan({ ...planDraft, items: started }, {});
    return { errors };
  }, [planDraft]);

  const updatePlanLine = (index, patch) => {
    setPlanDraft((current) => ({
      ...current,
      items: current.items.map((line, position) => (position === index ? { ...line, ...patch } : line))
    }));
  };

  const addPlanLine = () => setPlanDraft((current) => ({ ...current, items: [...current.items, blankPlanLine()] }));

  const removePlanLine = (index) => setPlanDraft((current) => ({
    ...current,
    items: current.items.length === 1
      ? [blankPlanLine()]
      : current.items.filter((_line, position) => position !== index)
  }));

  const handleSavePlan = async (event) => {
    event.preventDefault();
    if (isSaving) return;
    const { errors } = validateWorkPlan({ ...planDraft }, { today: getBusinessIsoDate() });
    if (errors.length) {
      setDraftErrors(errors);
      setErrorMessage(errors[0]);
      return;
    }
    setDraftErrors([]);
    setIsSaving(true);
    setErrorMessage('');
    try {
      const response = await authFetch('/api/field-ops/work-plans', { method: 'POST', body: JSON.stringify(planDraft) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const extra = Array.isArray(body.errors) && body.errors.length > 1 ? ` ${body.errors.slice(1).join(' ')}` : '';
        throw new Error(`${body.message || 'The work plan could not be saved.'}${extra}`);
      }
      notify(body.message || 'Work plan saved.', { type: 'success' });
      setPlanDraft(blankPlan(user?.fullname || ''));
      await loadMonth(String(planDraft.plan_date).slice(0, 7));
    } catch (error) {
      setErrorMessage(error.message || 'The work plan could not be saved.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeletePlan = async (plan) => {
    const approved = await confirm({
      title: 'Remove this work plan?',
      message: `This deletes the ${plan.plan_date} work plan and its ${plan.item_count} line(s). The removal is written to the audit trail.`,
      confirmLabel: 'Remove plan',
      tone: 'danger'
    });
    if (!approved) return;
    setErrorMessage('');
    try {
      const response = await authFetch(`/api/field-ops/work-plans/${encodeURIComponent(plan.id)}`, { method: 'DELETE' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The work plan could not be removed.');
      notify('Work plan removed.', { type: 'success' });
      if (openPlan?.id === plan.id) setOpenPlan(null);
      await loadMonth(month);
    } catch (error) {
      setErrorMessage(error.message || 'The work plan could not be removed.');
    }
  };

  // ---------------------------------------------------------------- Form B ---

  const workOrderRows = useMemo(() => (Array.isArray(workOrders) ? workOrders : []), [workOrders]);
  const activeWorkOrders = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    const terminal = ['fulfilled', 'closed', 'cancelled', 'canceled'];
    return workOrderRows
      .filter((workOrder) => !terminal.includes(String(workOrder.status || '').toLocaleLowerCase()))
      .filter((workOrder) => !query || [workOrder.id, workOrder.objective, workOrder.location, workOrder.team_id]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query)));
  }, [workOrderRows, searchQuery]);

  const selectedWorkOrder = useMemo(
    () => workOrderRows.find((workOrder) => workOrder.id === selectedWorkOrderId) || null,
    [selectedWorkOrderId, workOrderRows]
  );

  const workOrderSheet = useMemo(
    () => (selectedWorkOrder
      ? buildWorkOrderSheet(selectedWorkOrder, {
        teamName: teamNameById.get(selectedWorkOrder.team_id) || selectedWorkOrder.team_id || '',
        assignedBy: user?.fullname || user?.username || '',
        issuedBy: ''
      })
      : null),
    [selectedWorkOrder, teamNameById, user]
  );

  // ---------------------------------------------------------------- Form D ---

  const openActivity = (record = null) => {
    setDraftErrors([]);
    setErrorMessage('');
    if (record) {
      setActivityDraft({
        work_date: record.work_date,
        technician_id: record.technician_id,
        department: record.department || 'Fiber',
        left_for_duties_at: record.left_for_duties_at || '',
        closed_at: record.closed_at || '',
        activitiesText: (record.activities || []).join('\n'),
        teammates: record.teammates || [],
        materials: Object.fromEntries(DAILY_ACTIVITY_MATERIALS.map((field) => [
          field.key,
          record.materials?.[field.key] === undefined ? '' : String(record.materials[field.key])
        ])),
        task_completion: record.task_completion || '',
        task_pending: record.task_pending || '',
        project_update: record.project_update || '',
        network_performance: record.network_performance || '',
        issues_challenges: record.issues_challenges || '',
        other_information: record.other_information || '',
        approved_by: record.approved_by || ''
      });
    } else {
      setActivityDraft(blankActivity(user?.id || teamMembers[0]?.id || ''));
    }
    setIsActivityModalOpen(true);
  };

  const handleSaveActivity = async (event) => {
    event.preventDefault();
    if (isSaving) return;
    const payload = {
      ...activityDraft,
      activities: activityDraft.activitiesText.split(/[\n,;]+/),
      materials: activityDraft.materials
    };
    const { errors } = validateDailyActivity(payload, { today: getBusinessIsoDate() });
    if (errors.length) {
      setDraftErrors(errors);
      setErrorMessage(errors[0]);
      return;
    }
    setDraftErrors([]);
    setIsSaving(true);
    setErrorMessage('');
    try {
      const response = await authFetch('/api/field-ops/daily-activities', { method: 'POST', body: JSON.stringify(payload) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const extra = Array.isArray(body.errors) && body.errors.length > 1 ? ` ${body.errors.slice(1).join(' ')}` : '';
        throw new Error(`${body.message || 'The daily activity could not be saved.'}${extra}`);
      }
      notify(body.message || 'Daily activity recorded.', { type: 'success' });
      setIsActivityModalOpen(false);
      setMonth(String(activityDraft.work_date).slice(0, 7));
      await loadMonth(String(activityDraft.work_date).slice(0, 7));
    } catch (error) {
      setErrorMessage(error.message || 'The daily activity could not be saved.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteActivity = async (record) => {
    const approved = await confirm({
      title: 'Remove this daily activity?',
      message: `This deletes the ${record.work_date} return for ${record.technician_name}. The removal is written to the audit trail.`,
      confirmLabel: 'Remove return',
      tone: 'danger'
    });
    if (!approved) return;
    setErrorMessage('');
    try {
      const response = await authFetch(`/api/field-ops/daily-activities/${encodeURIComponent(record.id)}`, { method: 'DELETE' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The daily activity could not be removed.');
      notify('Daily activity removed.', { type: 'success' });
      await loadMonth(month);
    } catch (error) {
      setErrorMessage(error.message || 'The daily activity could not be removed.');
    }
  };

  // --------------------------------------------------------------- render ---

  const csvExport = activeTab === 'requisition' ? null : activeTab === 'work-plan'
    ? {
      filename: `field-work-plan-${month}`,
      label: 'Export plans',
      rows: plans.flatMap((plan) => plan.items.map((item) => ({ ...item, plan_date: plan.plan_date, prepared_by: plan.prepared_by }))),
      columns: [
        { label: 'Plan date', key: 'plan_date' },
        { label: 'Prepared by', key: 'prepared_by' },
        { label: 'Ticket ID', key: 'ticket_id' },
        { label: 'Team assigned', key: 'team' },
        { label: 'Tools / materials', key: 'tools' },
        { label: 'Nature of job', key: 'nature_of_job' },
        { label: 'Labour needed', key: 'labour' }
      ]
    }
    : activeTab === 'daily'
      ? {
        filename: `field-daily-activities-${month}`,
        label: 'Export activities',
        rows: activities.map((record) => ({
          ...record,
          activities: record.activities.join(' | '),
          teammates: record.teammates.join(' | '),
          ...Object.fromEntries(DAILY_ACTIVITY_MATERIALS.map((field) => [field.key, record.materials?.[field.key] ?? 0]))
        })),
        columns: [
          { label: 'Work date', key: 'work_date' },
          { label: 'Technician', key: 'technician_name' },
          { label: 'Department', key: 'department' },
          { label: 'Tickets', key: 'activities' },
          { label: 'Teammates', key: 'teammates' },
          { label: 'Left for duties', key: 'left_for_duties_at' },
          { label: 'Closed at', key: 'closed_at' },
          ...DAILY_ACTIVITY_MATERIALS.map((field) => ({ label: `${field.label} (${field.unit})`, key: field.key })),
          { label: 'Issues & challenges', key: 'issues_challenges' },
          { label: 'Approved by', key: 'approved_by' }
        ]
      }
      : null;

  return (
    <ModuleLayout
      title="Field Forms"
      subtitle="The morning work plan (Form A), the printable work-order sheet (Form B), the cash and material requisition (Form C) and the end-of-day activity return (Form D)"
      icon={<Truck className="w-6 h-6" />}
      tabs={TABS}
      activeTab={activeTab}
      onTabChange={(tab) => { setActiveTab(tab); setErrorMessage(''); setSearchQuery(''); }}
      csvExport={csvExport}
      headerActions={canManage && activeTab === 'daily' && (
        <button
          type="button"
          onClick={() => openActivity()}
          className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-500 sm:w-auto"
        >
          <Plus aria-hidden="true" className="h-4 w-4" /> New daily return
        </button>
      )}
      filterBar={activeTab === 'work-orders' || activeTab === 'requisition' ? null : (
        <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-end">
          <Field label="Month" className="w-full sm:w-44">
            <input
              type="month"
              aria-label="Field records month"
              value={month}
              onChange={(event) => setMonth(event.target.value || getBusinessIsoDate().slice(0, 7))}
              className={inputClass}
            />
          </Field>
          <label className="relative min-w-0 flex-1">
            <span className="mb-1 block text-xs font-bold text-slate-700">
              {activeTab === 'work-plan' ? 'Search plans' : 'Search returns'}
            </span>
            <span className="relative block">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                aria-label={activeTab === 'work-plan' ? 'Search work plans' : 'Search daily activities'}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={activeTab === 'work-plan' ? 'Ticket, team, or nature of job' : 'Technician, ticket, or issue'}
                className={`${inputClass} pl-9 pr-9`}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </button>
              )}
            </span>
          </label>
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
      {errorMessage && (
        <p role="alert" className="no-print mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">
          {errorMessage}
        </p>
      )}

      {/* ------------------------------------------------------- Form A ---- */}
      {activeTab === 'work-plan' && (
        <div className="space-y-4">
          <div className="no-print grid grid-cols-1 gap-3 sm:grid-cols-3">
            <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Plans this month</p>
              <p className="mt-1 text-2xl font-black text-slate-950">{planTotals.plans}</p>
            </article>
            <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Ticket lines planned</p>
              <p className="mt-1 text-2xl font-black text-slate-950">{planTotals.lines}</p>
            </article>
            <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Teams deployed</p>
              <p className="mt-1 text-2xl font-black text-slate-950">{planTotals.teams}</p>
            </article>
          </div>

          {canManage && (
            <section aria-labelledby="plan-composer-title" className="no-print rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h2 id="plan-composer-title" className="flex items-center gap-2 text-sm font-black text-slate-900">
                <ClipboardList aria-hidden="true" className="h-4 w-4 text-voix-700" /> Build a work plan
              </h2>
              <form onSubmit={handleSavePlan} className="mt-3 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field label="Plan date">
                    <input
                      type="date"
                      required
                      aria-label="Plan date"
                      max={getBusinessIsoDate()}
                      value={planDraft.plan_date}
                      onChange={(event) => setPlanDraft({ ...planDraft, plan_date: event.target.value })}
                      className={inputClass}
                    />
                  </Field>
                  <Field label="Title">
                    <input
                      type="text"
                      maxLength={160}
                      aria-label="Plan title"
                      value={planDraft.title}
                      onChange={(event) => setPlanDraft({ ...planDraft, title: event.target.value })}
                      className={inputClass}
                    />
                  </Field>
                  <Field label="Prepared by">
                    <input
                      type="text"
                      maxLength={160}
                      aria-label="Prepared by"
                      value={planDraft.prepared_by}
                      onChange={(event) => setPlanDraft({ ...planDraft, prepared_by: event.target.value })}
                      placeholder={user?.fullname || 'Team lead'}
                      className={inputClass}
                    />
                  </Field>
                </div>

                <div className="space-y-2">
                  {planDraft.items.map((line, index) => (
                    <fieldset key={index} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <legend className="px-1 text-[11px] font-black uppercase tracking-wide text-slate-600">Line {index + 1}</legend>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                        <Field label="Ticket ID">
                          <input
                            type="text"
                            maxLength={64}
                            aria-label={`Line ${index + 1} ticket ID`}
                            value={line.ticket_id}
                            onChange={(event) => updatePlanLine(index, { ticket_id: event.target.value })}
                            className={inputClass}
                          />
                        </Field>
                        <Field label="Team assigned">
                          <input
                            type="text"
                            maxLength={160}
                            aria-label={`Line ${index + 1} team`}
                            value={line.team}
                            onChange={(event) => updatePlanLine(index, { team: event.target.value })}
                            placeholder="Godwin, Bashir, Joseph"
                            className={inputClass}
                          />
                        </Field>
                        <Field label="Labour needed">
                          <input
                            type="text"
                            maxLength={400}
                            aria-label={`Line ${index + 1} labour`}
                            value={line.labour}
                            onChange={(event) => updatePlanLine(index, { labour: event.target.value })}
                            placeholder="4 splicers"
                            className={inputClass}
                          />
                        </Field>
                        <Field label="Tools / materials">
                          <input
                            type="text"
                            maxLength={400}
                            aria-label={`Line ${index + 1} tools`}
                            value={line.tools}
                            onChange={(event) => updatePlanLine(index, { tools: event.target.value })}
                            placeholder="OTDR, 2 splicing machines, VFL"
                            className={inputClass}
                          />
                        </Field>
                        <Field label="Nature of job" className="sm:col-span-2 lg:col-span-4">
                          <textarea
                            rows={2}
                            maxLength={400}
                            aria-label={`Line ${index + 1} nature of job`}
                            value={line.nature_of_job}
                            onChange={(event) => updatePlanLine(index, { nature_of_job: event.target.value })}
                            placeholder="Restoration of Gilmor Kubwa and NCC; survey plan for Wonderland"
                            className={`${inputClass} min-h-16`}
                          />
                        </Field>
                      </div>
                      <div className="mt-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() => removePlanLine(index)}
                          aria-label={`Remove line ${index + 1}`}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-50"
                        >
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" /> Remove line
                        </button>
                      </div>
                    </fieldset>
                  ))}
                </div>

                <Field label="Notes for the teams (optional)">
                  <textarea
                    rows={2}
                    maxLength={1000}
                    aria-label="Plan notes"
                    value={planDraft.notes}
                    onChange={(event) => setPlanDraft({ ...planDraft, notes: event.target.value })}
                    className={`${inputClass} min-h-16`}
                  />
                </Field>

                {planPreview.errors.length > 0 && (
                  <ul className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                    {planPreview.errors.slice(0, 6).map((message) => <li key={message}>• {message}</li>)}
                  </ul>
                )}

                <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                  <button
                    type="button"
                    onClick={addPlanLine}
                    className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    <Plus aria-hidden="true" className="h-4 w-4" /> Add line
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-wait disabled:opacity-60"
                  >
                    {isSaving ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <CalendarDays aria-hidden="true" className="h-4 w-4" />}
                    Save work plan
                  </button>
                </div>
              </form>
            </section>
          )}

          <section aria-label="Saved work plans" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-black text-slate-900">Work plans · {monthLabel}</h2>
              <p role="status" aria-live="polite" className="text-xs font-semibold text-slate-600">Showing {plans.length}</p>
            </div>
            {isLoading ? (
              <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm font-semibold text-slate-600">Loading work plans…</p>
            ) : plans.length === 0 ? (
              <p className="rounded-xl border-2 border-dashed border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
                No work plan recorded for {monthLabel}. {canManage ? 'Build one above; it becomes the printable Form A for the day.' : ''}
              </p>
            ) : (
              <ul className="space-y-2">
                {plans.map((plan) => (
                  <li key={plan.id} className={openPlan?.id === plan.id ? '' : 'print:hidden'}>
                    <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="font-bold text-slate-900">{plan.title}</h3>
                          <p className="mt-0.5 text-xs font-semibold text-slate-600">
                            {plan.plan_date} · {plan.item_count} line{plan.item_count === 1 ? '' : 's'}
                            {plan.prepared_by ? ` · prepared by ${plan.prepared_by}` : ''}
                          </p>
                        </div>
                        <div className="no-print flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setOpenPlan(openPlan?.id === plan.id ? null : plan)}
                            className="min-h-9 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                          >
                            {openPlan?.id === plan.id ? 'Hide lines' : 'View lines'}
                          </button>
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => handleDeletePlan(plan)}
                              aria-label={`Remove work plan for ${plan.plan_date}`}
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-50"
                            >
                              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" /> Remove
                            </button>
                          )}
                        </div>
                      </div>
                      {openPlan?.id === plan.id && (
                        <div className="mt-3 rounded-lg border border-slate-200 p-3 print:border-0 print:p-0">
                          <PrintHeader
                            formLabel="Form A"
                            title={plan.title}
                            meta={[
                              ['Work plan date', plan.plan_date],
                              ['Prepared by', plan.prepared_by],
                              ['Lines', String(plan.item_count)]
                            ]}
                          />
                          <div className="overflow-x-auto">
                            <table className="erp-readable-table w-full min-w-[38rem] border-collapse text-left text-xs">
                              <thead>
                                <tr className="bg-slate-100">
                                  <th className="border border-slate-300 px-2 py-1">Ticket ID</th>
                                  <th className="border border-slate-300 px-2 py-1">Team assigned</th>
                                  <th className="border border-slate-300 px-2 py-1">Tools / materials</th>
                                  <th className="border border-slate-300 px-2 py-1">Nature of job</th>
                                  <th className="border border-slate-300 px-2 py-1">Labour</th>
                                </tr>
                              </thead>
                              <tbody>
                                {plan.items.map((item, index) => (
                                  <tr key={`${plan.id}-${index}`} className="align-top">
                                    <td className="border border-slate-300 px-2 py-1 font-semibold">{item.ticket_id}</td>
                                    <td className="border border-slate-300 px-2 py-1">{item.team}</td>
                                    <td className="border border-slate-300 px-2 py-1 whitespace-pre-wrap">{item.tools}</td>
                                    <td className="border border-slate-300 px-2 py-1 whitespace-pre-wrap">{item.nature_of_job}</td>
                                    <td className="border border-slate-300 px-2 py-1">{item.labour}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {plan.notes && <p className="mt-2 whitespace-pre-wrap text-xs text-slate-700">{plan.notes}</p>}
                          <div className="mt-3 flex justify-end print:hidden">
                            <button
                              type="button"
                              onClick={() => window.print()}
                              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                            >
                              <Printer aria-hidden="true" className="h-3.5 w-3.5" /> Print Form A
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* ------------------------------------------------------- Form B ---- */}
      {activeTab === 'work-orders' && (
        <div className="space-y-4">
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <Field label="Work order" className="min-w-0 flex-1">
                <select
                  aria-label="Select work order"
                  value={selectedWorkOrderId}
                  onChange={(event) => setSelectedWorkOrderId(event.target.value)}
                  className={inputClass}
                >
                  <option value="">Select an open work order…</option>
                  {activeWorkOrders.map((workOrder) => (
                    <option key={workOrder.id} value={workOrder.id}>
                      {workOrder.id} · {workOrder.objective} ({workOrder.status})
                    </option>
                  ))}
                </select>
              </Field>
              <p className="text-xs font-semibold text-slate-600">{activeWorkOrders.length} open work order(s)</p>
            </div>
          </section>

          {!workOrderSheet ? (
            <p className="rounded-xl border-2 border-dashed border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
              Pick a work order to print its Form B maintenance sheet. The sheet is generated from the work order and its issued materials, so it can never drift from what was dispatched.
            </p>
          ) : (
            <section aria-label="Work order sheet" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm print:border-0 print:shadow-none">
              <PrintHeader
                formLabel="Form B"
                title="Maintenance work order"
                meta={[
                  ['Work order', workOrderSheet.id],
                  ['Date', getBusinessIsoDate()],
                  ['Assigned to (team)', workOrderSheet.teamName],
                  ['Department', 'Fiber'],
                  ['Ticket(s)', workOrderSheet.ticketIds.join(', ')],
                  ['Status', workOrderSheet.status]
                ]}
              />

              <div className="flex flex-wrap gap-4 text-xs font-bold text-slate-800">
                {workOrderSheet.natures.map((nature) => (
                  <label key={nature.key} className="inline-flex items-center gap-1.5">
                    <input type="checkbox" readOnly checked={false} aria-label={nature.label} className="h-3.5 w-3.5" />
                    {nature.label}
                  </label>
                ))}
              </div>

              <div className="mt-3 overflow-x-auto">
                <table className="erp-readable-table w-full min-w-[34rem] border-collapse text-left text-xs">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-300 px-2 py-1">S/N</th>
                      <th className="border border-slate-300 px-2 py-1">Ticket ID</th>
                      <th className="border border-slate-300 px-2 py-1">Job location</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(workOrderSheet.ticketIds.length ? workOrderSheet.ticketIds : ['—']).map((ticketId, index) => (
                      <tr key={`${ticketId}-${index}`}>
                        <td className="border border-slate-300 px-2 py-1">{index + 1}</td>
                        <td className="border border-slate-300 px-2 py-1 font-semibold">{ticketId}</td>
                        <td className="border border-slate-300 px-2 py-1">{workOrderSheet.location}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-4 overflow-x-auto">
                <table className="erp-readable-table w-full min-w-[36rem] border-collapse text-left text-xs">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-300 px-2 py-1">S/N</th>
                      <th className="border border-slate-300 px-2 py-1">Materials / tools / equipment</th>
                      <th className="border border-slate-300 px-2 py-1">Qty requested</th>
                      <th className="border border-slate-300 px-2 py-1">Qty received</th>
                      <th className="border border-slate-300 px-2 py-1">Returned</th>
                      <th className="border border-slate-300 px-2 py-1">Consumed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workOrderSheet.materials.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="border border-slate-300 px-2 py-2 text-center text-slate-600">
                          No materials have been issued to this work order yet.
                        </td>
                      </tr>
                    ) : workOrderSheet.materials.map((material) => (
                      <tr key={material.serial}>
                        <td className="border border-slate-300 px-2 py-1">{material.serial}</td>
                        <td className="border border-slate-300 px-2 py-1">{material.itemName}</td>
                        <td className="border border-slate-300 px-2 py-1">{material.requested}</td>
                        <td className="border border-slate-300 px-2 py-1">{material.received}</td>
                        <td className="border border-slate-300 px-2 py-1">{material.returned}</td>
                        <td className="border border-slate-300 px-2 py-1">{material.consumed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <dl className="mt-4 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 p-2">
                  <dt className="font-bold text-slate-700">Assigned by</dt>
                  <dd className="mt-3 border-t border-dashed border-slate-400 pt-1 text-slate-900">{workOrderSheet.assignedBy || ' '}</dd>
                </div>
                <div className="rounded-lg border border-slate-200 p-2">
                  <dt className="font-bold text-slate-700">Issued by</dt>
                  <dd className="mt-3 border-t border-dashed border-slate-400 pt-1 text-slate-900">{workOrderSheet.issuedBy || ' '}</dd>
                </div>
              </dl>

              <div className="mt-3 flex justify-end print:hidden">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-slate-950 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800"
                >
                  <Printer aria-hidden="true" className="h-4 w-4" /> Print Form B
                </button>
              </div>
            </section>
          )}
        </div>
      )}

      {/* ------------------------------------------------------- Form D ---- */}
      {activeTab === 'requisition' && <RequisitionFormC requester={user?.fullname || user?.username || ''} />}

      {activeTab === 'daily' && (
        <div className="space-y-4">
          {/* Screen summary. Printing the tab produces the day sheet, not this
              dashboard — the sheet already carries the totals that matter. */}
          <div className="grid grid-cols-2 gap-3 print:hidden lg:grid-cols-4">
            <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Returns this month</p>
              <p className="mt-1 text-2xl font-black text-slate-950">{activityTotals.days}</p>
            </article>
            <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Technicians reporting</p>
              <p className="mt-1 text-2xl font-black text-slate-950">{activityTotals.technicians}</p>
            </article>
            <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Distinct tickets</p>
              <p className="mt-1 text-2xl font-black text-slate-950">{activityTotals.tickets}</p>
            </article>
            <article className="rounded-xl border border-amber-200 bg-amber-50 p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-900">Returns with blockers</p>
              <p className="mt-1 text-2xl font-black text-amber-950">{activityTotals.openIssues}</p>
            </article>
          </div>

          <section aria-label="Material movement" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm print:hidden">
            <h2 className="text-sm font-black text-slate-900">Material movement · {monthLabel}</h2>
            <p className="mt-0.5 text-xs text-slate-600">Totals from the Form D returns, which is what inventory reconciles against.</p>
            <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {DAILY_ACTIVITY_MATERIALS.map((field) => (
                <div key={field.key} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{field.label}</dt>
                  <dd className="mt-0.5 text-sm font-black text-slate-900">
                    {(activityTotals.materials?.[field.key] ?? 0).toLocaleString('en-NG')} <span className="text-[10px] font-semibold text-slate-500">{field.unit}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          <section aria-label="Daily activity returns" className="space-y-3 print:hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-black text-slate-900">Daily returns</h2>
              <p role="status" aria-live="polite" className="text-xs font-semibold text-slate-600">Showing {activities.length}</p>
            </div>
            {isLoading ? (
              <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm font-semibold text-slate-600">Loading daily returns…</p>
            ) : activities.length === 0 ? (
              <p className="rounded-xl border-2 border-dashed border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
                No daily return recorded for {monthLabel}. {canManage ? 'Use “New daily return” to file one.' : ''}
              </p>
            ) : (
              <ul className="space-y-2">
                {activities.map((record) => (
                  <li key={record.id}>
                    <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="font-bold text-slate-900">{record.technician_name}</h3>
                          <p className="mt-0.5 text-xs font-semibold text-slate-600">
                            {record.work_date} · {record.department || 'Fiber'}
                            {record.left_for_duties_at || record.closed_at
                              ? ` · ${record.left_for_duties_at || '—'} → ${record.closed_at || '—'}`
                              : ''}
                          </p>
                          <p className="mt-1 text-xs text-slate-600">
                            Tickets: {record.activities.length ? record.activities.join(', ') : 'none recorded'}
                          </p>
                          {record.issues_challenges && (
                            <p className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900">
                              Blocker: {record.issues_challenges}
                            </p>
                          )}
                          <p className="mt-1 text-[11px] text-slate-500">
                            {record.approved_at
                              ? `Approved by ${record.approved_by || 'team lead'}`
                              : 'Awaiting team-lead approval'}
                          </p>
                        </div>
                        {canManage && (
                          <div className="no-print flex shrink-0 gap-2">
                            <button
                              type="button"
                              onClick={() => openActivity(record)}
                              className="min-h-9 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteActivity(record)}
                              aria-label={`Remove daily return for ${record.technician_name} on ${record.work_date}`}
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-50"
                            >
                              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" /> Remove
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* The month on paper. Built from the returns above, so the sheet and
              the screen can never disagree — and a missing day shows as a gap
              instead of quietly disappearing. */}
          <section aria-label="Printable day sheet" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm print:break-before-page print:border-0 print:p-0 print:shadow-none">
            <div className="no-print flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-sm font-black text-slate-900">Technician day sheet · {monthLabel}</h2>
                <p className="mt-0.5 text-xs text-slate-600">One page per technician for review meetings. Unfiled working days are printed as gaps.</p>
              </div>
              <label className="text-xs font-bold text-slate-700">
                <span className="mb-1 block uppercase tracking-wide text-slate-500">Technician</span>
                <select
                  value={daySheetTechnician}
                  onChange={(event) => setDaySheetTechnician(event.target.value)}
                  className={inputClass}
                >
                  <option value="">Everyone who filed</option>
                  {teamMembers.map((person) => (
                    <option key={person.id} value={person.id}>{person.fullname || person.id}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-3">
              <TechnicianDaySheet
                activities={activities}
                month={month}
                monthLabel={monthLabel}
                technicianId={daySheetTechnician || null}
              />
            </div>
          </section>
        </div>
      )}

      {/* --------------------------------------------- Form D composer ---- */}
      {isActivityModalOpen && (
        <div className="no-print fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-2 sm:p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="daily-return-title"
            aria-busy={isSaving}
            className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h2 id="daily-return-title" className="text-lg font-black text-slate-900">Form D · Daily activities</h2>
                <p className="mt-1 text-xs text-slate-600">One return per technician per day. Saving again corrects the same day instead of duplicating it.</p>
              </div>
              <button
                type="button"
                onClick={() => setIsActivityModalOpen(false)}
                aria-label="Close daily return"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>

            {draftErrors.length > 0 && (
              <ul role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">
                {draftErrors.slice(0, 8).map((message) => <li key={message}>• {message}</li>)}
              </ul>
            )}

            <form onSubmit={handleSaveActivity} className="mt-4 space-y-4">
              <fieldset disabled={isSaving} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Technician filing the return">
                    <select
                      required
                      aria-label="Technician"
                      value={activityDraft.technician_id}
                      onChange={(event) => setActivityDraft({ ...activityDraft, technician_id: event.target.value })}
                      className={inputClass}
                    >
                      <option value="">Select team member…</option>
                      {teamMembers.map((person) => (
                        <option key={person.id} value={person.id}>{person.fullname || person.id}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Activity date">
                    <input
                      type="date"
                      required
                      aria-label="Activity date"
                      max={getBusinessIsoDate()}
                      value={activityDraft.work_date}
                      onChange={(event) => setActivityDraft({ ...activityDraft, work_date: event.target.value })}
                      className={inputClass}
                    />
                  </Field>
                  <Field label="Department">
                    <input
                      type="text"
                      maxLength={120}
                      value={activityDraft.department}
                      onChange={(event) => setActivityDraft({ ...activityDraft, department: event.target.value })}
                      className={inputClass}
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Time left for duties">
                      <input
                        type="time"
                        value={activityDraft.left_for_duties_at}
                        onChange={(event) => setActivityDraft({ ...activityDraft, left_for_duties_at: event.target.value })}
                        className={inputClass}
                      />
                    </Field>
                    <Field label="Time closed">
                      <input
                        type="time"
                        value={activityDraft.closed_at}
                        onChange={(event) => setActivityDraft({ ...activityDraft, closed_at: event.target.value })}
                        className={inputClass}
                      />
                    </Field>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Activities by ticket number" hint="One ticket per line.">
                    <textarea
                      rows={3}
                      aria-label="Activities by ticket number"
                      value={activityDraft.activitiesText}
                      onChange={(event) => setActivityDraft({ ...activityDraft, activitiesText: event.target.value })}
                      placeholder={'TKT-001\nTKT-002'}
                      className={`${inputClass} min-h-20`}
                    />
                  </Field>
                  <Field label="Teammates" hint="Pick several with Ctrl/Cmd on a computer; tap each name on a phone.">
                    <select
                      multiple
                      aria-label="Teammates"
                      value={activityDraft.teammates}
                      onChange={(event) => setActivityDraft({
                        ...activityDraft,
                        teammates: Array.from(event.target.selectedOptions, (option) => option.value)
                      })}
                      className="min-h-20 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm font-normal text-slate-900"
                    >
                      {teamMembers
                        .filter((person) => person.id !== activityDraft.technician_id)
                        .map((person) => <option key={person.id} value={person.id}>{person.fullname || person.id}</option>)}
                    </select>
                  </Field>
                </div>

                <fieldset className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <legend className="px-1 text-xs font-black uppercase tracking-wide text-slate-700">Materials / tools used for the day</legend>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                    {DAILY_ACTIVITY_MATERIALS.map((field) => (
                      <Field key={field.key} label={`${field.label} (${field.unit})`}>
                        <input
                          type="number"
                          min="0"
                          step={field.unit === 'm' ? '0.1' : '1'}
                          aria-label={field.label}
                          value={activityDraft.materials[field.key]}
                          onChange={(event) => setActivityDraft({
                            ...activityDraft,
                            materials: { ...activityDraft.materials, [field.key]: event.target.value }
                          })}
                          className={inputClass}
                        />
                      </Field>
                    ))}
                  </div>
                </fieldset>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Task completion">
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={activityDraft.task_completion}
                      onChange={(event) => setActivityDraft({ ...activityDraft, task_completion: event.target.value })}
                      className={`${inputClass} min-h-16`}
                    />
                  </Field>
                  <Field label="Task pending">
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={activityDraft.task_pending}
                      onChange={(event) => setActivityDraft({ ...activityDraft, task_pending: event.target.value })}
                      className={`${inputClass} min-h-16`}
                    />
                  </Field>
                  <Field label="Project update">
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={activityDraft.project_update}
                      onChange={(event) => setActivityDraft({ ...activityDraft, project_update: event.target.value })}
                      className={`${inputClass} min-h-16`}
                    />
                  </Field>
                  <Field label="Network performance">
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={activityDraft.network_performance}
                      onChange={(event) => setActivityDraft({ ...activityDraft, network_performance: event.target.value })}
                      className={`${inputClass} min-h-16`}
                    />
                  </Field>
                  <Field label="Issues & challenges" hint="Outline any roadblock hindering progress.">
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={activityDraft.issues_challenges}
                      onChange={(event) => setActivityDraft({ ...activityDraft, issues_challenges: event.target.value })}
                      className={`${inputClass} min-h-16`}
                    />
                  </Field>
                  <Field label="Any other relevant information">
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={activityDraft.other_information}
                      onChange={(event) => setActivityDraft({ ...activityDraft, other_information: event.target.value })}
                      className={`${inputClass} min-h-16`}
                    />
                  </Field>
                </div>

                <Field label="Team lead approval" hint="Only a team lead, HOD or management account can sign a return off.">
                  <input
                    type="text"
                    maxLength={160}
                    value={activityDraft.approved_by}
                    onChange={(event) => setActivityDraft({ ...activityDraft, approved_by: event.target.value })}
                    placeholder="Name of approving team lead"
                    className={inputClass}
                  />
                </Field>
              </fieldset>

              <div className="flex flex-col gap-2 border-t border-slate-200 pt-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setIsActivityModalOpen(false)}
                  className="min-h-10 rounded-lg bg-slate-200 px-4 py-2.5 text-sm font-bold text-slate-900 hover:bg-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-wait disabled:opacity-60"
                >
                  {isSaving ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <ClipboardList aria-hidden="true" className="h-4 w-4" />}
                  Save daily return
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </ModuleLayout>
  );
}
