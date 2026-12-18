/**
 * Fiber
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useState, useContext, useEffect, useMemo, useRef } from 'react';
import { AppContext } from '../context/AppContext';
import { getBusinessIsoDate } from '../utils/billingDates.js';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import { Users, FileText, UserPlus, SplitSquareHorizontal, Search, X, CircleAlert, CircleCheck } from 'lucide-react';
import { parseJsonObjectArray, parseJsonStringArray } from '../../../shared/safeJson.js';
import {
  checkClosureLocation,
  checkManipulations,
  formatOtdrDistance,
  parseOtdrDistance,
  summariseFiberReport,
  summariseFiberReports
} from '../utils/fiberRestoration.js';

const FIBER_REPORT_VIEW_ROLES = ['NOC', 'Fiber', 'HOD Fiber'];

const blankReportData = () => ({
  work_order_id: '', report_date: getBusinessIsoDate(), vehicle_route: '', ticket_no: '',
  time_arrived: '', splicer_name: '', closure_location_gps: '', failure_point_desc: '',
  manipulations_made: '', route_segment: '', otdr_distance_meters: '', leftover_materials: []
});

export default function Fiber() {
  const { teams, staff, workOrders, inventory, authFetch, refreshSystemData, hasRole, user } = useContext(AppContext);
  const [activeTab, setActiveTab] = useState('teams');
  const [isTeamModal, setIsTeamModal] = useState(false);
  const [isReportModal, setIsReportModal] = useState(false);
  const [isReportSubmitting, setIsReportSubmitting] = useState(false);
  const [splittingTeam, setSplittingTeam] = useState(null);
  // Escape closes the team / split / report dialogs; a report submission in
  // flight keeps its dialog open.
  const teamDialogRef = useRef(null);
  const splitDialogRef = useRef(null);
  const reportDialogRef = useRef(null);
  useEscapeToClose(Boolean(splittingTeam), () => setSplittingTeam(null), { containerRef: splitDialogRef });
  useEscapeToClose(isTeamModal, () => setIsTeamModal(false), { containerRef: teamDialogRef });
  useEscapeToClose(isReportModal, () => setIsReportModal(false), { enabled: !isReportSubmitting, containerRef: reportDialogRef });
  const [fiberReports, setFiberReports] = useState([]);
  const [reportSearch, setReportSearch] = useState('');
  const [reportReviewFilter, setReportReviewFilter] = useState('all');
  const [reportAttempted, setReportAttempted] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [selectedLeftoverItem, setSelectedLeftoverItem] = useState('');
  const [selectedLeftoverQty, setSelectedLeftoverQty] = useState('');
  
  const [teamData, setTeamData] = useState({ name: '', leader_id: '', member_ids: [], assigned_vehicle: '' });
  const [reportData, setReportData] = useState(blankReportData);

  const fiberStaff = staff.filter(s => (s.roles || []).includes('Fiber') || (s.roles || []).includes('HOD Fiber'));
  const canViewFiberReports = hasRole(FIBER_REPORT_VIEW_ROLES);
  const selectedReportWorkOrder = workOrders.find(order => order.id === reportData.work_order_id);
  const assignedMaterialIds = new Set(
    parseJsonObjectArray(selectedReportWorkOrder?.assigned_materials)
      .map(item => item.itemId)
      .filter(Boolean)
  );
  const issuedInventoryItems = inventory.filter(item => assignedMaterialIds.has(item.id));

  useEffect(() => {
    if (activeTab !== 'reports') return undefined;
    if (!canViewFiberReports) {
      setFiberReports([]);
      return undefined;
    }
    let cancelled = false;
    authFetch('/api/teams/fiber-reports')
      .then(async response => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message || 'Could not load fiber reports.');
        return Array.isArray(body) ? body : [];
      })
      .then(reports => { if (!cancelled) setFiberReports(reports); })
      .catch(error => { if (!cancelled) setErrorMessage(error.message || 'Could not load fiber reports.'); });
    return () => { cancelled = true; };
  }, [activeTab, authFetch, canViewFiberReports]);

  const filteredFiberReports = useMemo(() => {
    const query = reportSearch.trim().toLocaleLowerCase();
    if (!query) return fiberReports;
    return fiberReports.filter((report) => [
      report.id, report.work_order_id, report.ticket_no, report.report_date,
      report.splicer_name, report.vehicle_route, report.closure_location_gps,
      report.failure_point_desc, report.manipulations_made
    ].some((value) => String(value || '').toLocaleLowerCase().includes(query)));
  }, [fiberReports, reportSearch]);

  // Archive quality roll-up: the reference restoration template rejects vague
  // entries, so supervisors get a count of reports that still need a fix.
  const reportTotals = useMemo(() => summariseFiberReports(fiberReports), [fiberReports]);
  const visibleReportTotals = useMemo(() => summariseFiberReports(filteredFiberReports), [filteredFiberReports]);
  const reviewOnly = reportReviewFilter === 'review';
  const visibleReports = useMemo(
    () => (reviewOnly ? filteredFiberReports.filter((report) => !summariseFiberReport(report).isComplete) : filteredFiberReports),
    [filteredFiberReports, reviewOnly]
  );
  // Live guidance under the OTDR field so a splicer sees the metric form of
  // whatever they typed ("1.45km" -> "1.45 km / 1,450 m").
  const otdrPreview = useMemo(() => parseOtdrDistance(reportData.otdr_distance_meters), [reportData.otdr_distance_meters]);
  const closureCheck = useMemo(() => checkClosureLocation(reportData.closure_location_gps), [reportData.closure_location_gps]);
  const manipulationCheck = useMemo(() => checkManipulations(reportData.manipulations_made), [reportData.manipulations_made]);

  const readResponse = async (response, fallback) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || fallback);
    return body;
  };

  const handleCreateTeam = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    const cleanMembers = teamData.member_ids.filter(id => id !== teamData.leader_id);
    try {
      const response = await authFetch('/api/teams/daily', {
        method: 'POST',
        body: JSON.stringify({ ...teamData, member_ids: cleanMembers })
      });
      await readResponse(response, 'Field team could not be mobilized.');
      setIsTeamModal(false);
      await refreshSystemData();
    } catch (error) {
      setErrorMessage(error.message || 'Field team could not be mobilized.');
    }
  };

  const handleSplitTeam = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    const cleanSubTeamMembers = teamData.member_ids.filter(id => id !== teamData.leader_id);
    try {
      const response = await authFetch(`/api/teams/daily/${encodeURIComponent(splittingTeam.id)}/split`, {
        method: 'POST',
        body: JSON.stringify({
          detach_member_ids: teamData.member_ids,
          new_team: { ...teamData, member_ids: cleanSubTeamMembers }
        })
      });
      await readResponse(response, 'The field team could not be split.');
      setSplittingTeam(null);
      await refreshSystemData();
    } catch (error) {
      setErrorMessage(error.message || 'The field team could not be split.');
    }
  };

  const addReportLeftover = () => {
    const inventoryItem = inventory.find(item => item.id === selectedLeftoverItem);
    const quantity = Number(selectedLeftoverQty);
    if (!inventoryItem || !Number.isSafeInteger(quantity) || quantity < 1) {
      setErrorMessage('Select an issued inventory item and enter a positive whole-number quantity.');
      return;
    }

    const assignedMaterials = workOrders.find(order => order.id === reportData.work_order_id)?.assigned_materials || '[]';
    const parsedAssignedMaterials = parseJsonObjectArray(assignedMaterials, null);
    if (!parsedAssignedMaterials) {
      setErrorMessage('The linked work order has invalid issued-material data.');
      return;
    }
    const issuedQuantity = parsedAssignedMaterials
      .filter(item => item.itemId === inventoryItem.id)
      .reduce((total, item) => total + Number(item.qty || 0), 0);
    const alreadyListed = reportData.leftover_materials
      .filter(item => item.itemId === inventoryItem.id)
      .reduce((total, item) => total + Number(item.qty || 0), 0);
    const combinedQuantity = quantity + alreadyListed;
    if (!Number.isSafeInteger(issuedQuantity) || !Number.isSafeInteger(alreadyListed)
      || !Number.isSafeInteger(combinedQuantity)) {
      setErrorMessage('The issued or leftover quantity exceeds the supported inventory limit.');
      return;
    }
    if (combinedQuantity > issuedQuantity) {
      setErrorMessage(`Only ${Math.max(0, issuedQuantity - alreadyListed)} ${inventoryItem.item_name} unit(s) were issued to this work order.`);
      return;
    }

    setReportData(current => ({
      ...current,
      leftover_materials: [...current.leftover_materials, {
        itemId: inventoryItem.id,
        itemName: inventoryItem.item_name,
        qty: quantity
      }]
    }));
    setSelectedLeftoverItem('');
    setSelectedLeftoverQty('');
    setErrorMessage('');
  };

  const handleSubmitReport = async (e) => {
    e.preventDefault();
    if (isReportSubmitting) return;
    setReportAttempted(true);
    // Supervisor-quality gate from the reference restoration template: a
    // closure with no identifier and a vague manipulation note are rejected
    // here so the report never reaches the archive unverifiable.
    const blockingIssues = [];
    if (!closureCheck.ok) blockingIssues.push(closureCheck.message);
    if (!manipulationCheck.ok) blockingIssues.push(manipulationCheck.message);
    if (otdrPreview === null) blockingIssues.push('Enter the OTDR distance to the cut, e.g. 1452, 1,452m or 1.45km.');
    if (blockingIssues.length) {
      setErrorMessage(blockingIssues.join(' '));
      return;
    }
    setErrorMessage('');
    setIsReportSubmitting(true);
    try {
      const response = await authFetch('/api/teams/fiber-report', {
        method: 'POST',
        body: JSON.stringify({ ...reportData, return_to_inventory: true })
      });
      await readResponse(response, 'The fiber report could not be submitted.');
      setIsReportModal(false);
      setReportData(blankReportData());
      setReportAttempted(false);
      setSelectedLeftoverItem('');
      setSelectedLeftoverQty('');
      setIsReportSubmitting(false);
      try {
        await refreshSystemData();
        if (activeTab === 'reports') {
          const reportsResponse = await authFetch('/api/teams/fiber-reports');
          const reportsBody = await readResponse(reportsResponse, 'The report was saved, but the archive could not be refreshed.');
          setFiberReports(Array.isArray(reportsBody) ? reportsBody : []);
        }
      } catch (error) {
        setErrorMessage(error.message || 'The report was saved, but the work-order list could not be refreshed.');
      }
    } catch (error) {
      setErrorMessage(error.message || 'The fiber report could not be submitted.');
    } finally {
      setIsReportSubmitting(false);
    }
  };

  return (
    <ModuleLayout
      print
      title="Field Operations"
      subtitle="Dynamic routing teams & Official splicing reports"
      icon={<Users className="w-6 h-6" />}
      csvExport={activeTab === 'reports' && canViewFiberReports ? {
        // The export mirrors the visible list, so the same search box decides
        // both what is on screen and what leaves the system.
        filename: `fiber-splicing-reports-${getBusinessIsoDate()}`,
        label: 'Export reports',
        rows: visibleReports,
        columns: [
          { label: 'Report ID', key: 'id' },
          { label: 'Work order', key: 'work_order_id' },
          { label: 'Ticket', key: 'ticket_no' },
          { label: 'Report date', key: 'report_date' },
          { label: 'Time arrived', key: 'time_arrived' },
          // Team leads are shown to operators as names; the export should not
          // require a second lookup to know who filed the report.
          { label: 'Team lead', value: (report) => staff.find((person) => person.id === report.team_lead)?.fullname || report.team_lead || '' },
          { label: 'Splicer', key: 'splicer_name' },
          { label: 'Vehicle / route', key: 'vehicle_route' },
          { label: 'Failure point', key: 'failure_point_desc' },
          { label: 'Route segment', key: 'route_segment' },
          { label: 'Closure location', key: 'closure_location_gps' },
          { label: 'OTDR distance (m)', key: 'otdr_distance_meters' },
          // A metric reading removes the "1.45km vs 1,450m" ambiguity when the
          // file is opened in a spreadsheet.
          { label: 'OTDR distance (metric)', value: (report) => formatOtdrDistance(parseOtdrDistance(report.otdr_distance_meters)) },
          { label: 'Work performed', key: 'manipulations_made' },
          { label: 'Quality issues', value: (report) => summariseFiberReport(report).issues.join('; ') }
        ]
      } : undefined}
      tabs={[
        { id: 'teams', label: 'Daily Active Teams' },
        ...(canViewFiberReports ? [{ id: 'reports', label: 'Fiber Reports' }] : [])
      ]}
      activeTab={activeTab}
      onTabChange={(tab) => { setActiveTab(tab); setErrorMessage(''); }}
      filterBar={activeTab === 'reports' && canViewFiberReports && (
        <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-end">
          <label className="relative min-w-0 flex-1 text-xs font-bold text-slate-700">
            Search fiber reports
            <span className="relative mt-1 block">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                aria-label="Search fiber reports"
                value={reportSearch}
                onChange={(event) => setReportSearch(event.target.value)}
                placeholder="Ticket, work order, splicer, location, or issue"
                className="min-h-11 w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-10 text-sm font-normal text-slate-900 placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-600"
              />
              {reportSearch && <button type="button" aria-label="Clear fiber report search" onClick={() => setReportSearch('')} className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"><X aria-hidden="true" className="h-4 w-4" /></button>}
            </span>
          </label>
          <label className="shrink-0 text-xs font-bold text-slate-700">
            Quality check
            <select
              aria-label="Filter fiber reports by quality check"
              value={reportReviewFilter}
              onChange={(event) => setReportReviewFilter(event.target.value)}
              className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 sm:w-56"
            >
              <option value="all">All reports</option>
              <option value="review">Needs review ({reportTotals.needsReview})</option>
            </select>
          </label>
          <p role="status" aria-live="polite" className="shrink-0 pb-3 text-xs font-semibold text-slate-600">
            Showing {visibleReports.length} of {fiberReports.length} reports
          </p>
        </div>
      )}
      headerActions={hasRole(['HOD Fiber', 'Management', 'GM', 'Dev']) && (
        <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
          <button type="button" onClick={() => {setErrorMessage(''); setTeamData({ name: '', leader_id: '', member_ids: [], assigned_vehicle: '' }); setIsTeamModal(true);}} className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><UserPlus className="w-4 h-4"/> Mobilize Team</button>
          <button type="button" onClick={() => { setErrorMessage(''); setReportData(blankReportData()); setReportAttempted(false); setSelectedLeftoverItem(''); setSelectedLeftoverQty(''); setIsReportModal(true); }} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><FileText className="w-4 h-4"/> Submit Report</button>
        </div>
      )}
    >
      {errorMessage && !isTeamModal && !splittingTeam && !isReportModal && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>}
      {activeTab === 'teams' || !canViewFiberReports ? (
        <div className="erp-readable-list grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 w-full">
          {teams.map(t => (
            <div key={t.id} className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-sm border-t-4 border-t-blue-500 relative flex flex-col justify-between">
              <div>
                <div className="flex justify-between items-start mb-2">
                  <h3 className="font-bold text-slate-900 text-lg">{t.name}</h3>
                  {hasRole(['HOD Fiber', 'Management', 'GM', 'Dev']) && (
                    <button type="button" onClick={() => { setSplittingTeam(t); setTeamData({ name: `${t.name} (Sub)`, leader_id: '', member_ids: [], assigned_vehicle: '' }); }} className="text-slate-500 hover:text-blue-700 transition p-1.5 bg-slate-100 hover:bg-blue-50 rounded" title="Split Team"><SplitSquareHorizontal className="w-5 h-5"/></button>
                  )}
                </div>
                <p className="text-[11px] sm:text-xs text-slate-500 font-mono mb-4">{t.id} • {t.assigned_vehicle}</p>
                <div className="bg-slate-50 p-3 sm:p-4 rounded-lg border border-slate-200">
                  <p className="text-[10px] sm:text-xs font-bold text-slate-600 uppercase mb-2">Team Roster</p>
                  <p className="text-sm font-bold text-blue-700">⭐ {staff.find(s => s.id === t.leader_id)?.fullname || t.leader_id} (Lead)</p>
                  <div className="erp-readable-list text-xs sm:text-sm text-slate-700 mt-2 space-y-1">
                    {parseJsonStringArray(t.member_ids).map(mId => <p key={mId}>• {staff.find(s => s.id === mId)?.fullname || mId}</p>)}
                  </div>
                </div>
              </div>
            </div>
          ))}
          {teams.length === 0 && <p className="text-slate-600 font-medium p-4">No field teams mobilized for today.</p>}
        </div>
      ) : (
        <div className="erp-readable-list space-y-3">
          {/* Archive KPI strip: totals come from the whole archive so the
              "needs review" number stays stable while a search is typed. */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Reports filed</p>
              <p className="mt-1 text-xl font-black text-slate-900">{reportTotals.total}</p>
              <p className="text-[11px] text-slate-500">{visibleReportTotals.total} in current view</p>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">Supervisor-ready</p>
              <p className="mt-1 text-xl font-black text-emerald-900">{reportTotals.complete}</p>
              <p className="text-[11px] text-emerald-800">Identifiable closure, traced route, specific work</p>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wide text-amber-900">Needs review</p>
              <p className="mt-1 text-xl font-black text-amber-950">{reportTotals.needsReview}</p>
              <button type="button" onClick={() => setReportReviewFilter(reportTotals.needsReview ? 'review' : 'all')} disabled={!reportTotals.needsReview} className="mt-1 text-[11px] font-bold text-amber-900 underline decoration-amber-400 underline-offset-2 disabled:no-underline disabled:opacity-60">
                {reportTotals.needsReview ? 'Show only these reports' : 'Nothing to fix'}
              </button>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Distance surveyed</p>
              <p className="mt-1 text-xl font-black text-slate-900">{formatOtdrDistance(reportTotals.totalMetres) || '—'}</p>
              <p className="text-[11px] text-slate-500">Sum of recorded OTDR distances</p>
            </div>
          </div>
          {visibleReports.map((report) => {
            const quality = summariseFiberReport(report);
            return (
            <article key={report.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="break-words font-bold text-slate-900">{report.work_order_id || report.ticket_no || report.id}</h3>
                <div className="flex flex-wrap items-center gap-2">
                  {quality.isComplete ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-800">
                      <CircleCheck aria-hidden="true" className="h-3.5 w-3.5" /> Supervisor-ready
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-bold text-amber-900">
                      <CircleAlert aria-hidden="true" className="h-3.5 w-3.5" /> Needs review
                    </span>
                  )}
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700">{report.report_date}</span>
                </div>
              </div>
              <p className="mt-1 text-sm font-semibold text-emerald-800">{report.splicer_name} · {report.vehicle_route}</p>
              <p className="mt-2 text-sm text-slate-700">{report.failure_point_desc}</p>
              <p className="mt-1 text-xs text-slate-600">{report.closure_location_gps} · {quality.distanceLabel || 'no distance'} OTDR</p>
              <p className="mt-2 whitespace-pre-wrap text-xs text-slate-600">{report.manipulations_made}</p>
              {!quality.isComplete && (
                <ul className="mt-3 flex flex-wrap gap-1.5 border-t border-amber-100 pt-3">
                  {quality.issues.map((issue) => (
                    <li key={issue} className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">{issue}</li>
                  ))}
                </ul>
              )}
            </article>
            );
          })}
          {visibleReports.length === 0 && filteredFiberReports.length > 0 && (
            <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">
              Every report matching this search passed the quality check. Choose “All reports” to see them again.
            </p>
          )}
          {filteredFiberReports.length === 0 && (
            <div className="bg-white p-6 sm:p-12 text-center border-2 border-dashed border-slate-200 rounded-xl text-slate-500 w-full">
              <FileText className="w-10 h-10 mx-auto mb-3 text-slate-300" />
              <p className="font-semibold text-slate-700">{fiberReports.length === 0 ? 'No fiber restoration reports have been submitted yet.' : 'No reports match this search.'}</p>
              <p className="text-xs sm:text-sm mt-1">{fiberReports.length === 0 ? 'Submitted reports will be archived here.' : 'Try another ticket, work order, splicer, location, or issue.'}</p>
            </div>
          )}
        </div>
      )}

      {/* TEAM CREATION MODAL */}
      {isTeamModal && !splittingTeam && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={teamDialogRef} role="dialog" aria-modal="true" aria-labelledby="fiber-team-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar">
            <h3 id="fiber-team-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Mobilize Daily Team</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleCreateTeam} className="space-y-4">
              <div>
                <label htmlFor="pages-fiber-1" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Team Name</label>
                <input id="pages-fiber-1" type="text" required placeholder="Team Name (e.g. Wuse Alpha Team)" onChange={e => setTeamData({...teamData, name: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500" />
              </div>
              <div>
                <label htmlFor="pages-fiber-2" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Assigned Vehicle</label>
                <input id="pages-fiber-2" type="text" required placeholder="Assigned Vehicle" onChange={e => setTeamData({...teamData, assigned_vehicle: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500" />
              </div>
              <div>
                <label htmlFor="pages-fiber-3" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Team Leader</label>
                <select id="pages-fiber-3" required onChange={e => setTeamData({...teamData, leader_id: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold">
                  <option value="">Select Appointed Team Leader...</option>
                  {fiberStaff.map(s => <option key={s.id} value={s.id}>{s.fullname}</option>)}
                </select>
              </div>
              <div>
                <label className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Select Splicers & Engineers</label>
                <p className="text-[9px] text-slate-500 mb-1 leading-tight">Hold Ctrl (Windows) or Cmd (Mac) to select multiple members.</p>
                <select multiple onChange={e => setTeamData({...teamData, member_ids: Array.from(e.target.selectedOptions, option => option.value)})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 h-32">
                  {fiberStaff.map(s => <option key={s.id} value={s.id}>{s.fullname}</option>)}
                </select>
              </div>
              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" onClick={() => setIsTeamModal(false)} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                <button type="submit" className="px-4 py-2.5 sm:py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm font-bold shadow-sm w-full sm:w-auto transition">Mobilize Team</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TEAM SPLITTING MODAL */}
      {splittingTeam && (
         <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
         <div ref={splitDialogRef} role="dialog" aria-modal="true" aria-labelledby="fiber-split-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar">
           <h3 id="fiber-split-title" className="font-bold text-lg mb-2 border-b border-slate-200 pb-2 text-slate-900">Split Team: {splittingTeam.name}</h3>
           {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
           <p className="text-[11px] sm:text-xs text-slate-600 mb-4 font-medium">Select members to detach and form a new temporary sub-team.</p>
           <form onSubmit={handleSplitTeam} className="space-y-4">
             <div>
               <label htmlFor="pages-fiber-4" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">New Sub-Team Name</label>
               <input id="pages-fiber-4" type="text" required placeholder="New Sub-Team Name" value={teamData.name} onChange={e => setTeamData({...teamData, name: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500" />
             </div>
             <div>
               <label htmlFor="pages-fiber-5" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Assigned Vehicle</label>
               <input id="pages-fiber-5" type="text" required placeholder="Assigned Vehicle / Transport" onChange={e => setTeamData({...teamData, assigned_vehicle: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500" />
             </div>
             
             <div>
               <label className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Members to Detach</label>
               <p className="text-[9px] text-slate-500 mb-1 leading-tight">Hold Ctrl (Windows) or Cmd (Mac) to select multiple members.</p>
               <select multiple required onChange={e => setTeamData({...teamData, member_ids: Array.from(e.target.selectedOptions, option => option.value)})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 h-24">
                 {parseJsonStringArray(splittingTeam.member_ids).map(mId => (
                   <option key={mId} value={mId}>{staff.find(s => s.id === mId)?.fullname || mId}</option>
                 ))}
               </select>
             </div>
             
             <div>
               <label htmlFor="pages-fiber-6" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Sub-Team Leader</label>
               <select id="pages-fiber-6" required onChange={e => setTeamData({...teamData, leader_id: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold">
                 <option value="">Promote Sub-Team Leader...</option>
                 {teamData.member_ids.map(mId => <option key={mId} value={mId}>{staff.find(s => s.id === mId)?.fullname || mId}</option>)}
               </select>
             </div>

             <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
               <button type="button" onClick={() => setSplittingTeam(null)} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
               <button type="submit" className="px-4 py-2.5 sm:py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm font-bold shadow-sm w-full sm:w-auto transition">Split & Mobilize</button>
             </div>
           </form>
         </div>
       </div>
      )}

      {/* OFFICIAL FIBER REPORT MODAL */}
      {isReportModal && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={reportDialogRef} role="dialog" aria-modal="true" aria-labelledby="fiber-report-modal-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-2xl max-h-[90vh] overflow-y-auto custom-scrollbar">
            <h3 id="fiber-report-modal-title" className="font-bold text-lg sm:text-xl border-b border-slate-200 pb-3 mb-4 sm:mb-5 text-slate-900">Daily Fiber Restoration & Splicing Report</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleSubmitReport} aria-busy={isReportSubmitting} className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
              
              <div className="sm:col-span-2">
                <label htmlFor="pages-fiber-7" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Associated Work Order</label>
                <select id="pages-fiber-7" required disabled={isReportSubmitting} value={reportData.work_order_id} onChange={e => {
                  const wo = workOrders.find(w => w.id === e.target.value);
                  setReportData({ ...reportData, work_order_id: e.target.value, ticket_no: wo?.ticket_id || '', leftover_materials: [] });
                  setSelectedLeftoverItem('');
                  setSelectedLeftoverQty('');
                }} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold">
                  <option value="">Select Work Order...</option>
                  {workOrders.filter(w => w.status !== 'Closed').map(w => <option key={w.id} value={w.id}>{w.id} - {w.objective}{w.status === 'Fulfilled' ? ' (already fulfilled; report only)' : ''}</option>)}
                </select>
                {selectedReportWorkOrder?.status === 'Fulfilled' && <p className="mt-1 text-[11px] text-amber-800">This work order is already fulfilled. The report will be attached without changing inventory stock again.</p>}
              </div>

              <div>
                <label htmlFor="pages-fiber-8" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Report Date</label>
                <input id="pages-fiber-8" type="date" required disabled={isReportSubmitting} value={reportData.report_date} onChange={e => setReportData({...reportData, report_date: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 disabled:cursor-wait disabled:opacity-60" />
              </div>
              <div>
                <label htmlFor="pages-fiber-9" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Team Lead</label>
                <input id="pages-fiber-9" type="text" readOnly value={user?.fullname || 'System User'} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-200 text-slate-600 font-bold" />
              </div>
              
              <div>
                <label htmlFor="pages-fiber-10" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Assigned Vehicle/Route</label>
                <input id="pages-fiber-10" type="text" required disabled={isReportSubmitting} placeholder="e.g. Route A / Hilux 2" onChange={e => setReportData({...reportData, vehicle_route: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500 disabled:cursor-wait disabled:opacity-60" />
              </div>
              <div>
                <label htmlFor="pages-fiber-11" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Restoration Ticket No.</label>
                <input id="pages-fiber-11" type="text" required disabled={isReportSubmitting} placeholder="Ticket No" value={reportData.ticket_no} onChange={e => setReportData({...reportData, ticket_no: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold placeholder-slate-500 disabled:cursor-wait disabled:opacity-60" />
              </div>
              
              <div>
                <label htmlFor="pages-fiber-12" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Time Arrived</label>
                <input id="pages-fiber-12" type="text" required disabled={isReportSubmitting} placeholder="e.g. 08:45 AM" onChange={e => setReportData({...reportData, time_arrived: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500 disabled:cursor-wait disabled:opacity-60" />
              </div>
              <div>
                <label htmlFor="pages-fiber-13" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Splicer Responsible</label>
                <input id="pages-fiber-13" type="text" required disabled={isReportSubmitting} placeholder="Exact Technician Name" onChange={e => setReportData({...reportData, splicer_name: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500 disabled:cursor-wait disabled:opacity-60" />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="pages-fiber-14" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Closure Location & GPS / Identifier</label>
                <input id="pages-fiber-14" type="text" required disabled={isReportSubmitting} placeholder="e.g. Manhole 12, Wuse Zone 5" onChange={e => setReportData({...reportData, closure_location_gps: e.target.value})} aria-describedby="closure-location-hint" className={`w-full border p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500 disabled:cursor-wait disabled:opacity-60 ${reportAttempted && !closureCheck.ok ? 'border-rose-400' : 'border-slate-300'}`} />
                <p id="closure-location-hint" className={`mt-1 text-[11px] ${reportAttempted && !closureCheck.ok ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>
                  {reportData.closure_location_gps ? closureCheck.message : 'Use a manhole, pole, cabinet or OLT identifier — not only a neighbourhood.'}
                </p>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="pages-fiber-15" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Failure Point Description</label>
                <input id="pages-fiber-15" type="text" required disabled={isReportSubmitting} placeholder="e.g. Total fiber cut / High loss on Core 4" onChange={e => setReportData({...reportData, failure_point_desc: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500 disabled:cursor-wait disabled:opacity-60" />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="pages-fiber-16" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Manipulations & Changes Made</label>
                <textarea id="pages-fiber-16" required disabled={isReportSubmitting} placeholder="e.g. Spliced cores 1-12; replaced damaged tray..." onChange={e => setReportData({...reportData, manipulations_made: e.target.value})} aria-describedby="manipulations-hint" className={`w-full border p-2.5 rounded-lg text-sm bg-white text-slate-900 h-20 placeholder-slate-500 disabled:cursor-wait disabled:opacity-60 ${reportAttempted && !manipulationCheck.ok ? 'border-rose-400' : 'border-slate-300'}`} />
                <p id="manipulations-hint" className={`mt-1 text-[11px] ${reportAttempted && !manipulationCheck.ok ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>
                  {reportData.manipulations_made ? manipulationCheck.message : 'Exact work only: which cores, hardware or closures changed. “Fixed cable” is rejected.'}
                </p>
              </div>

              <div>
                <label htmlFor="pages-fiber-17" className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Route Segment</label>
                <input id="pages-fiber-17" type="text" required disabled={isReportSubmitting} placeholder="e.g. Node A to Wuse Hub" onChange={e => setReportData({...reportData, route_segment: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-500 disabled:cursor-wait disabled:opacity-60" />
              </div>
              <div>
                <label className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">OTDR Distance to Cut</label>
                {/* Free text on purpose: field teams type 1452, 1,452m or 1.45km
                    and the stored value is normalised to metres on submit. */}
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  disabled={isReportSubmitting}
                  value={reportData.otdr_distance_meters}
                  aria-describedby="otdr-distance-hint"
                  placeholder="e.g. 1,452 m or 1.45 km"
                  onChange={e => setReportData({...reportData, otdr_distance_meters: e.target.value})}
                  className={`w-full border p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-mono placeholder-slate-500 disabled:cursor-wait disabled:opacity-60 ${reportAttempted && otdrPreview === null ? 'border-rose-400' : 'border-slate-300'}`}
                />
                <p id="otdr-distance-hint" className={`mt-1 text-[11px] ${reportAttempted && otdrPreview === null ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>
                  {otdrPreview === null
                    ? 'Metres or kilometres; commas are fine. The stored value is always in metres.'
                    : `Saved as ${otdrPreview.toLocaleString('en-NG')} m (${formatOtdrDistance(otdrPreview)}) once submitted.`}
                </p>
              </div>

              <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <label className="text-[10px] sm:text-xs font-bold text-slate-900 mb-1 block">Leftover issued materials (optional)</label>
                <p className="mb-2 text-[11px] text-slate-600">Choose materials issued to this work order so returned quantities can be reconciled against inventory.</p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <select disabled={isReportSubmitting} value={selectedLeftoverItem} onChange={e => setSelectedLeftoverItem(e.target.value)} className="min-w-0 flex-1 border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 disabled:cursor-wait disabled:opacity-60">
                    <option value="">Select an issued item...</option>
                    {issuedInventoryItems.map(item => <option key={item.id} value={item.id}>{item.item_name}</option>)}
                  </select>
                  <input type="number" min="1" step="1" disabled={isReportSubmitting} aria-label="Leftover quantity" value={selectedLeftoverQty} onChange={e => setSelectedLeftoverQty(e.target.value)} placeholder="Qty" className="w-full sm:w-24 border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 disabled:cursor-wait disabled:opacity-60" />
                </div>
                <button type="button" onClick={addReportLeftover} disabled={!selectedReportWorkOrder || isReportSubmitting} className="mt-2 w-full rounded-lg bg-blue-600 py-2 text-xs font-bold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Add leftover</button>
                {reportData.leftover_materials.length > 0 && (
                  <ul className="erp-readable-list mt-3 space-y-1 rounded-lg border border-slate-200 bg-white p-2">
                    {reportData.leftover_materials.map((item, index) => (
                      <li key={`${item.itemId}-${index}`} className="flex items-center justify-between gap-2 py-1 text-xs">
                        <span className="font-semibold text-slate-800">{item.itemName} <span className="font-mono text-blue-800">×{item.qty}</span></span>
                        <button type="button" disabled={isReportSubmitting} aria-label={`Remove ${item.itemName}`} onClick={() => setReportData(current => ({ ...current, leftover_materials: current.leftover_materials.filter((_, itemIndex) => itemIndex !== index) }))} className="rounded bg-rose-50 px-2 py-1 font-bold text-rose-700 hover:bg-rose-100 disabled:cursor-wait disabled:opacity-60">Remove</button>
                      </li>
                    ))}
                  </ul>
                )}
                {selectedReportWorkOrder && issuedInventoryItems.length === 0 && <p className="mt-2 text-[11px] text-slate-500">No inventory materials are linked to this work order.</p>}
              </div>
              
              <div className="sm:col-span-2 flex flex-col sm:flex-row justify-end gap-2 sm:gap-3 pt-4 sm:pt-5 border-t border-slate-200 mt-2">
                <button type="button" disabled={isReportSubmitting} onClick={() => setIsReportModal(false)} className="px-5 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isReportSubmitting} className="px-5 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg shadow-sm w-full sm:w-auto transition disabled:cursor-wait disabled:opacity-60">{isReportSubmitting ? 'Submitting report…' : 'Submit Official Document'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </ModuleLayout>
  );
}