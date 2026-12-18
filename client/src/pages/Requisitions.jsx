/**
 * Requisitions
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useState, useContext, useMemo, useRef } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { FileSignature, Plus, CheckCircle, Clock, PackagePlus, Trash2, XCircle, Search, X } from 'lucide-react';
import { parseJsonObjectArray } from '../../../shared/safeJson.js';
import RequisitionRecovery, { isDefiniteRequisitionRejection, useRequisitionRecovery } from '../components/RequisitionRecovery.jsx';
import { canApproveRequisitionStage, describeRequisitionAction } from '../../../shared/requisitionPolicy.js';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import { formatMoney } from '../utils/money.js';

function parseMoneyMinorUnits(value) {
  const match = String(value ?? '').trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const minorUnits = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(minorUnits) && minorUnits > 0 ? minorUnits : null;
}

export default function Requisitions() {
  const { requisitions, inventory, workOrders, authFetch, refreshSystemData, hasRole, user } = useContext(AppContext);
  // The signed-in user's roles, parsed once, for the shared approval policy.
  const currentUserRoles = useMemo(() => {
    const raw = user?.roles;
    if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter(Boolean).map(String);
      } catch { return raw.split(',').map((role) => role.trim()).filter(Boolean); }
    }
    return [];
  }, [user?.roles]);
  const { pendingKey, remember, forget } = useRequisitionRecovery(user?.id);
  const { confirm, notify } = useFeedback();
  const inventoryRows = Array.isArray(inventory) ? inventory : [];
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSubmittingRequest, setIsSubmittingRequest] = useState(false);
  // Escape closes the request dialog unless a submission is in flight.
  const requestDialogRef = useRef(null);
  useEscapeToClose(isModalOpen, () => setIsModalOpen(false), { enabled: !isSubmittingRequest, containerRef: requestDialogRef });
  const createRequestPendingRef = useRef(false);
  const createOutcomeUnknownRef = useRef(false);
  const [createOutcomeUnknown, setCreateOutcomeUnknown] = useState(false);
  const creationKeyRef = useRef(null);
  const statusCheckRef = useRef(false);
  const [checkingCreation, setCheckingCreation] = useState(false);
  const [creationStatus, setCreationStatus] = useState('');
  const [formData, setFormData] = useState({ type: 'Cash', purpose: '', amount: '', materials_list: [], work_order_id: '' });
  const [selectedItem, setSelectedItem] = useState('');
  const [selectedQty, setSelectedQty] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [pendingRequestActions, setPendingRequestActions] = useState(() => new Map());
  const pendingRequestActionsRef = useRef(new Map());
  // Keep uncertain decisions separate from the active list, which may refresh
  // away after a completed or rejected decision.
  const [uncertainDecisions, setUncertainDecisions] = useState(() => new Map());
  const uncertainDecisionsRef = useRef(new Map());
  const [checkingDecisions, setCheckingDecisions] = useState(() => new Set());
  const checkingDecisionsRef = useRef(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [stageFilter, setStageFilter] = useState('all');
  const selectedInventoryItem = inventoryRows.find((item) => item.id === selectedItem) || null;
  const cashAmountMinorUnits = formData.type === 'Cash' ? parseMoneyMinorUnits(formData.amount) : null;

  const readDecisionResponse = async (response) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body?.message || 'The decision could not be saved.');
      error.definiteRejection = response.status >= 400 && response.status < 500 && response.status !== 408;
      throw error;
    }
    if (!body || typeof body.message !== 'string' || !body.message.trim()) throw new Error('Invalid decision response');
    return body;
  };

  const handleAddMaterial = () => {
    const item = inventoryRows.find((entry) => entry.id === selectedItem);
    const quantity = Number(selectedQty);
    if (!item || !Number.isInteger(quantity) || quantity < 1) {
      setErrorMessage('Select an inventory item and enter a positive whole-number quantity.');
      return;
    }
    setFormData((current) => ({
      ...current,
      materials_list: [...current.materials_list, { itemId: item.id, itemName: item.item_name, qty: quantity }]
    }));
    setErrorMessage('');
    setSelectedItem('');
    setSelectedQty('');
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (createRequestPendingRef.current || createOutcomeUnknownRef.current) return;
    if (formData.type === 'Cash' && cashAmountMinorUnits === null) {
      setErrorMessage('Enter a positive cash amount with no more than two decimal places.');
      return;
    }
    createRequestPendingRef.current = true;
    // The key lives only for this draft; never persist requisition contents in browser storage.
    if (!creationKeyRef.current && typeof globalThis.crypto?.randomUUID === 'function') creationKeyRef.current = globalThis.crypto.randomUUID();
    if (creationKeyRef.current && !remember(creationKeyRef.current)) {
      setErrorMessage('Resolve the previous requisition submission before creating another.');
      createRequestPendingRef.current = false;
      return;
    }
    setIsSubmittingRequest(true);
    setErrorMessage('');
    try {
      const { response, body } = await authFetch('/api/inventory/requisitions', {
        method: 'POST', body: JSON.stringify(formData),
        ...(creationKeyRef.current ? { headers: { 'Idempotency-Key': creationKeyRef.current } } : {}),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        const error = new Error(body?.message || 'Requisition could not be submitted.');
        error.definiteRejection = isDefiniteRequisitionRejection(response.status, body);
        throw error;
      }
      if (typeof body?.id !== 'string' || !body.id.trim()) throw new Error('Invalid requisition response');
      setIsModalOpen(false);
      forget(creationKeyRef.current);
      creationKeyRef.current = null;
      setCreationStatus('');
      setFormData({ type: 'Cash', purpose: '', amount: '', materials_list: [], work_order_id: '' });
      setSelectedItem('');
      setSelectedQty('');
      const warnings = Array.isArray(body.warnings) ? body.warnings : [];
      for (const warning of warnings) notify(warning, { type: 'error' });
      if (!warnings.length) notify(body.replayed ? 'This requisition was already saved; check its current approval stage.' : 'Requisition submitted for approval.', { type: 'success' });
      try {
        await refreshSystemData();
      } catch {
        notify('The requisition was saved, but the list could not be refreshed. Refresh before submitting again.', { type: 'error' });
      }
    } catch (error) {
      if (error.definiteRejection) {
        forget(creationKeyRef.current);
        creationKeyRef.current = null;
        setErrorMessage(error.message);
      } else {
        // An interrupted response may follow a successful commit. Keep the
        // draft and block retry until the requester checks the current list.
        createOutcomeUnknownRef.current = true;
        setCreateOutcomeUnknown(true);
        setErrorMessage('Requisition status is unknown. Check the requisition list before submitting this request again.');
      }
    } finally {
      createRequestPendingRef.current = false;
      setIsSubmittingRequest(false);
    }
  };

  const checkCreationStatus = async () => {
    if (!creationKeyRef.current || statusCheckRef.current) return;
    statusCheckRef.current = true;
    setCheckingCreation(true);
    setCreationStatus('');
    try {
      const { response, body } = await authFetch('/api/inventory/requisitions/creation-status', {
        headers: { 'Idempotency-Key': creationKeyRef.current },
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok || typeof body?.found !== 'boolean') throw new Error('Status unavailable');
      if (body.found && (typeof body.id !== 'string' || typeof body.approval_stage !== 'string')) throw new Error('Invalid status');
      setCreationStatus(body.found
        ? `Saved as ${body.id} · ${body.approval_stage}. Do not submit it again.`
        : 'No matching request found yet. It may still be processing; check again or review the list before submitting a new request.');
    } catch {
      setCreationStatus('Status check unavailable. Review the requisition list before submitting again.');
    } finally {
      statusCheckRef.current = false;
      setCheckingCreation(false);
    }
  };

  const beginRequestAction = (id, action) => {
    if (pendingRequestActionsRef.current.has(id) || uncertainDecisionsRef.current.has(id)) return false;
    pendingRequestActionsRef.current.set(id, action);
    setPendingRequestActions((current) => new Map(current).set(id, action));
    return true;
  };

  const finishRequestAction = (id) => {
    pendingRequestActionsRef.current.delete(id);
    setPendingRequestActions((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  };

  const markDecisionUncertain = (id, action) => {
    const next = new Map(uncertainDecisionsRef.current).set(id, { action, message: '' });
    uncertainDecisionsRef.current = next;
    setUncertainDecisions(next);
  };

  const checkDecision = async (id) => {
    if (checkingDecisionsRef.current.has(id)) return;
    checkingDecisionsRef.current.add(id);
    setCheckingDecisions(new Set(checkingDecisionsRef.current));
    try {
      const body = await authFetch(`/api/inventory/requisitions/${encodeURIComponent(id)}/status`, {
        consumeResponse: async (response) => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok || data?.id !== id || typeof data.approval_stage !== 'string' || !data.approval_stage.trim()) throw new Error('Status unavailable');
          return data;
        }
      });
      const entry = uncertainDecisionsRef.current.get(id);
      if (entry) {
        const next = new Map(uncertainDecisionsRef.current).set(id, { ...entry, message: `Current stage: ${body.approval_stage}. A decision may still be processing; review before acting again.` });
        uncertainDecisionsRef.current = next;
        setUncertainDecisions(next);
      }
    } catch {
      const entry = uncertainDecisionsRef.current.get(id);
      if (entry) {
        const next = new Map(uncertainDecisionsRef.current).set(id, { ...entry, message: 'Status unavailable. Review the requisition before acting again.' });
        uncertainDecisionsRef.current = next;
        setUncertainDecisions(next);
      }
    } finally {
      checkingDecisionsRef.current.delete(id);
      setCheckingDecisions(new Set(checkingDecisionsRef.current));
    }
  };

  const dismissDecision = (id) => {
    const next = new Map(uncertainDecisionsRef.current);
    next.delete(id);
    uncertainDecisionsRef.current = next;
    setUncertainDecisions(next);
  };

  const handleApprove = async (request) => {
    const { id, approval_stage: expectedStage } = request;
    if (!beginRequestAction(id, 'approve')) return;
    setErrorMessage('');
    try {
      const body = await authFetch(`/api/inventory/requisitions/${encodeURIComponent(id)}/approve`, {
        method: 'PATCH', body: JSON.stringify({ expected_stage: expectedStage }),
        consumeResponse: readDecisionResponse
      });
      notify(body.already_completed ? body.message : 'Requisition approved.', { type: 'success' });
      for (const warning of Array.isArray(body.warnings) ? body.warnings : []) notify(warning, { type: 'error' });
      try {
        await refreshSystemData();
      } catch (refreshError) {
        const detail = refreshError.message ? `: ${refreshError.message}` : '';
        notify(`Approval was saved, but the requisition list could not be refreshed${detail}.`, { type: 'error' });
      }
    } catch (error) {
      if (error.definiteRejection) setErrorMessage(error.message);
      else markDecisionUncertain(id, 'approve');
    } finally {
      finishRequestAction(id);
    }
  };

  const handleReject = async (request) => {
    const shouldReject = await confirm({
      title: 'Reject this requisition?',
      message: 'A notification email will be attempted if the requester has an email address and email is configured.',
      confirmLabel: 'Reject requisition',
      tone: 'danger'
    });
    if (!shouldReject) return;
    const { id, approval_stage: expectedStage } = request;
    if (!beginRequestAction(id, 'reject')) return;
    setErrorMessage('');
    try {
      const body = await authFetch(`/api/inventory/requisitions/${encodeURIComponent(id)}/reject`, {
        method: 'PATCH', body: JSON.stringify({ expected_stage: expectedStage }),
        consumeResponse: readDecisionResponse
      });
      notify('Requisition rejected.', { type: 'info' });
      for (const warning of Array.isArray(body.warnings) ? body.warnings : []) notify(warning, { type: 'error' });
      try {
        await refreshSystemData();
      } catch (refreshError) {
        const detail = refreshError.message ? `: ${refreshError.message}` : '';
        notify(`Rejection was saved, but the requisition list could not be refreshed${detail}.`, { type: 'error' });
      }
    } catch (error) {
      if (error.definiteRejection) setErrorMessage(error.message);
      else markDecisionUncertain(id, 'reject');
    } finally {
      finishRequestAction(id);
    }
  };

  const activeReqs = useMemo(() => requisitions.filter((request) => !['Completed', 'Rejected'].includes(request.approval_stage)), [requisitions]);
  const approvalStages = useMemo(() => [...new Set(activeReqs.map((request) => String(request.approval_stage || '').trim()).filter(Boolean))].sort(), [activeReqs]);
  const filteredReqs = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return activeReqs.filter((request) => {
      const matchesStage = stageFilter === 'all' || String(request.approval_stage || '').trim().toLowerCase() === stageFilter.slice('stage:'.length);
      const materials = parseJsonObjectArray(request.materials_list).map((item) => item.itemName).join(' ');
      const matchesSearch = !query || [request.id, request.type, request.purpose, request.work_order_id, request.requested_by, request.department, request.approval_stage, materials]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
      return matchesStage && matchesSearch;
    });
  }, [activeReqs, searchQuery, stageFilter]);
  const hasActiveFilters = Boolean(searchQuery.trim()) || stageFilter !== 'all';
  const clearFilters = () => { setSearchQuery(''); setStageFilter('all'); };

  const renderProgress = (stage, type) => {
    const stages = type === 'Cash' ? ['Pending Accounting', 'Pending HR', 'Pending GM', 'Completed'] : ['Pending Accounting', 'Pending HR', 'Pending GM', 'Pending Inventory', 'Completed'];
    const currentIndex = stages.indexOf(stage);

    return (
      <div className="flex items-center gap-1 sm:gap-2 mt-4 text-[10px] sm:text-xs font-bold text-slate-800 w-full overflow-x-auto custom-scrollbar pb-2">
        {stages.map((s, i) => (
          <React.Fragment key={s}>
            <div className={`flex items-center gap-1 px-2 py-1.5 sm:py-1 rounded whitespace-nowrap shadow-sm sm:shadow-none ${i < currentIndex ? 'text-emerald-900 bg-emerald-50' : i === currentIndex ? 'text-amber-900 bg-amber-50 ring-1 ring-amber-400' : 'text-slate-600 bg-slate-100'}`}>
              {i < currentIndex ? <CheckCircle className="w-3.5 h-3.5 sm:w-3 sm:h-3" /> : <Clock className="w-3.5 h-3.5 sm:w-3 sm:h-3" />}
              {s.replace('Pending ', '')}
            </div>
            {i < stages.length - 1 && <span className="text-slate-400 shrink-0">→</span>}
          </React.Fragment>
        ))}
      </div>
    );
  };

  return (
    <ModuleLayout
      print
      title="Requisitions Pipeline"
      subtitle="Multi-level approval workflow"
      icon={<FileSignature className="w-6 h-6" />}
      csvExport={{
        filename: 'active-requisitions',
        rows: filteredReqs,
        columns: [
          { label: 'Request ID', key: 'id' },
          { label: 'Type', key: 'type' },
          { label: 'Purpose', key: 'purpose' },
          { label: 'Work order', key: 'work_order_id' },
          { label: 'Requester', key: 'requested_by' },
          { label: 'Department', key: 'department' },
          { label: 'Requested amount (NGN)', value: (request) => request.type === 'Cash' && request.amount !== undefined ? request.amount : request.type === 'Cash' ? 'Restricted' : '' },
          { label: 'Materials', value: (request) => parseJsonObjectArray(request.materials_list).map((item) => `${item.itemName} (${item.qty})`).join('; ') },
          { label: 'Approval stage', key: 'approval_stage' }
        ]
      }}
      filterBar={(
        <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-end">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search requisitions</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input type="search" aria-label="Search requisitions" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search request, purpose, requester, or work order" className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-voix-600" />
          </label>
          <label className="min-w-0 sm:min-w-52">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Approval stage</span>
            <select aria-label="Filter requisitions by approval stage" value={stageFilter} onChange={(event) => setStageFilter(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900">
              <option value="all">All pending stages</option>
              {approvalStages.map((stage) => <option key={stage} value={`stage:${stage.toLowerCase()}`}>{stage}</option>)}
            </select>
          </label>
          <button type="button" onClick={clearFilters} disabled={!hasActiveFilters} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"><X aria-hidden="true" className="h-4 w-4" /> Clear filters</button>
          <p className="shrink-0 text-xs font-semibold text-slate-600" role="status" aria-live="polite">Showing {filteredReqs.length} of {activeReqs.length} pending requests</p>
        </div>
      )}
      headerActions={
        <button type="button" disabled={Boolean(pendingKey)} onClick={() => { setErrorMessage(''); setFormData({ type: 'Cash', purpose: '', amount: '', materials_list: [], work_order_id: '' }); setIsModalOpen(true); }} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><Plus className="w-4 h-4"/> New Request</button>
      }
    >
      {pendingKey && !isModalOpen && <RequisitionRecovery pendingKey={pendingKey} authFetch={authFetch} onAcknowledge={forget} />}
      {[...uncertainDecisions].map(([id, decision]) => (
        <section key={id} aria-label={`Uncertain decision for ${id}`} className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
          <p className="break-words text-sm font-bold">The {decision.action} outcome for {id} is unknown. Check the current stage before acting again.</p>
          {decision.message && <p role="status" className="mt-2 break-words text-sm">{decision.message}</p>}
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button type="button" disabled={checkingDecisions.has(id)} onClick={() => checkDecision(id)} className="min-h-11 rounded-lg border border-amber-700 bg-white px-4 py-2 text-sm font-bold disabled:opacity-60">{checkingDecisions.has(id) ? 'Checking…' : 'Check decision status'}</button>
            <button type="button" disabled={checkingDecisions.has(id)} onClick={() => dismissDecision(id)} className="min-h-11 rounded-lg border border-amber-700 px-4 py-2 text-sm font-bold disabled:opacity-60">I reviewed; dismiss warning</button>
          </div>
        </section>
      ))}
      {errorMessage && !isModalOpen && <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>}
      <div className="erp-readable-list grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 w-full">
        {filteredReqs.map(req => (
          <div key={req.id} className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-sm w-full overflow-hidden flex flex-col justify-between hover:shadow-md transition">
            <div className="flex flex-col sm:flex-row justify-between items-start gap-3 w-full">
              <div className="w-full min-w-0">
                <div className="flex items-center gap-2 mb-1 flex-wrap">
                  <span className="font-mono font-bold text-slate-700 text-xs sm:text-sm">{req.id}</span>
                  <span className={`px-2 py-0.5 rounded text-[9px] sm:text-[10px] font-bold uppercase tracking-wider ${req.type === 'Cash' ? 'bg-green-100 text-green-900' : 'bg-blue-100 text-blue-900'}`}>{req.type}</span>
                  {req.work_order_id && <span className="px-2 py-0.5 rounded text-[9px] sm:text-[10px] font-bold bg-indigo-100 text-indigo-900 border border-indigo-200">WO: {req.work_order_id}</span>}
                </div>
                <p className="font-bold text-slate-900 text-sm sm:text-base leading-tight mt-1">{req.purpose}</p>
                <p className="text-[11px] sm:text-xs text-slate-800 mt-1 font-medium">By: <span className="font-bold text-slate-900">{req.requested_by}</span> • {req.department}</p>
                <p className="mt-1 inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-700">
                  {describeRequisitionAction(req.approval_stage, req.type)}
                </p>
                {req.type === 'Cash' && (
                  <p className="font-mono font-bold text-emerald-800 mt-2 text-lg sm:text-base">
                    {req.amount === undefined ? 'Amount restricted' : formatMoney(req.amount, { maximumFractionDigits: 2 })}
                  </p>
                )}
                
                {req.type === 'Materials' && (
                  <div className="erp-readable-list mt-2 bg-slate-50 p-2 sm:p-2.5 rounded-lg text-[11px] sm:text-xs font-mono text-slate-900 border border-slate-200 overflow-x-auto custom-scrollbar w-full whitespace-nowrap">
                    {parseJsonObjectArray(req.materials_list).map((m, i) => <span key={i} className="mr-3 inline-block font-bold bg-white px-2 py-1 rounded border border-slate-200 shadow-sm text-slate-900">• {m.qty}x {m.itemName}</span>)}
                  </div>
                )}
              </div>
              
              <div className="w-full sm:w-auto flex flex-col gap-2 mt-3 sm:mt-0 justify-end shrink-0 border-t sm:border-t-0 pt-3 sm:pt-0">
                {/* Only the desk that owns the stage sees a decision button. The
                    rule is shared with the server, so this cannot drift into a
                    button the API refuses. */}
                {currentUserRoles.length > 0 && canApproveRequisitionStage(currentUserRoles, req.approval_stage) && (
                  <>
                    <button type="button" onClick={() => handleApprove(req)} disabled={pendingRequestActions.has(req.id) || uncertainDecisions.has(req.id)} aria-busy={pendingRequestActions.get(req.id) === 'approve'} className="bg-slate-900 text-white px-4 py-2.5 sm:py-2 rounded-lg text-xs font-bold hover:bg-emerald-600 transition shadow-sm w-full whitespace-nowrap disabled:cursor-wait disabled:opacity-60">
                      {pendingRequestActions.get(req.id) === 'approve' ? 'Approving…' : req.approval_stage === 'Pending Inventory' ? 'Issue Materials to WO' : 'Sign & Approve'}
                    </button>
                    <button type="button" onClick={() => handleReject(req)} disabled={pendingRequestActions.has(req.id) || uncertainDecisions.has(req.id)} aria-busy={pendingRequestActions.get(req.id) === 'reject'} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-xs transition shadow-sm w-full flex items-center justify-center gap-1.5 disabled:cursor-wait disabled:opacity-60"><XCircle className="w-3.5 h-3.5"/>{pendingRequestActions.get(req.id) === 'reject' ? 'Rejecting…' : 'Reject'}</button>
                  </>
                )}
              </div>
            </div>
            {renderProgress(req.approval_stage, req.type)}
          </div>
        ))}
        {filteredReqs.length === 0 && <p role="status" className="text-slate-700 font-bold p-4 w-full col-span-3 text-center sm:text-left">{activeReqs.length === 0 ? 'No pending requisitions in the pipeline.' : 'No pending requisitions match these filters.'}</p>}
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={requestDialogRef} role="dialog" aria-modal="true" aria-labelledby="requisition-dialog-title" aria-busy={isSubmittingRequest} className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="requisition-dialog-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Submit Requisition</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleCreate} aria-busy={isSubmittingRequest}>
              <fieldset disabled={isSubmittingRequest || createOutcomeUnknown} className="min-w-0 space-y-4 border-0 p-0">
              <div>
                <label className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Requisition Type</label>
                <select aria-label="Requisition Type" value={formData.type} onChange={e => setFormData({...formData, type: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold">
                  <option value="Cash">Cash Requisition</option>
                  <option value="Materials">Materials Requisition</option>
                </select>
              </div>
              <div>
                <label htmlFor="pages-requisitions-2" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Purpose / Justification</label>
                <textarea id="pages-requisitions-2" required value={formData.purpose} placeholder="Detailed justification..." onChange={e => setFormData({...formData, purpose: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 placeholder:text-slate-500 h-20" />
              </div>
              {formData.type === 'Cash' ? (
                <div>
                  <label htmlFor="cash-requisition-amount" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Amount Requested</label>
                  <input id="cash-requisition-amount" type="number" min="0.01" step="0.01" required value={formData.amount} placeholder="Amount (NGN)" onChange={e => setFormData({...formData, amount: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 placeholder:text-slate-500 font-mono font-bold" />
                  <p role="status" aria-live="polite" className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">
                    {cashAmountMinorUnits === null
                      ? 'Enter a positive amount to two decimal places.'
                      : `Cash request: ${formatMoney(cashAmountMinorUnits / 100)}. This amount posts only after the approval workflow is complete.`}
                  </p>
                </div>
              ) : (
                <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <label className="block text-[10px] sm:text-xs font-bold text-slate-900">Linked Work Order (optional)
                    <select value={formData.work_order_id} onChange={e => setFormData({...formData, work_order_id: e.target.value})} className="mt-1 w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900">
                      <option value="">Not linked to a work order</option>
                      {workOrders.filter(order => order.status !== 'Fulfilled').map(order => <option key={order.id} value={order.id}>{order.id} · {order.objective}</option>)}
                    </select>
                  </label>
                  <div>
                    <label className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Requested Inventory Items</label>
                    <p className="mb-2 text-xs text-slate-600">Item names are verified against inventory. If an item was removed, refresh and review your request; stock is checked again at issuance.</p>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <select aria-label="Select inventory item" value={selectedItem} onChange={e => setSelectedItem(e.target.value)} className="min-w-0 flex-1 border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900">
                        <option value="">Select item...</option>
                        {inventoryRows.map((item) => {
                          const lowStock = item.is_low_stock === true || Number(item.is_low_stock) === 1;
                          return (
                            <option key={item.id} value={item.id}>
                              {item.item_name} (stock: {item.qty}){lowStock ? ' · LOW STOCK' : ''}
                            </option>
                          );
                        })}
                      </select>
                      <input type="number" min="1" step="1" value={selectedQty} onChange={e => setSelectedQty(e.target.value)} placeholder="Qty" className="w-full sm:w-24 border border-slate-300 p-2.5 rounded-lg text-sm bg-white font-mono" />
                    </div>
                    {selectedInventoryItem && (
                      <p role="status" className={`mt-2 text-xs font-semibold ${selectedInventoryItem.is_low_stock === true || Number(selectedInventoryItem.is_low_stock) === 1 ? 'text-amber-800' : 'text-slate-600'}`}>
                        {selectedInventoryItem.is_low_stock === true || Number(selectedInventoryItem.is_low_stock) === 1
                          ? `Low stock: only ${selectedInventoryItem.qty} currently available. Inventory approval will recheck live stock.`
                          : `${selectedInventoryItem.qty} currently available. Inventory approval will recheck live stock.`}
                      </p>
                    )}
                    <button type="button" onClick={handleAddMaterial} className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 py-2 text-xs font-bold text-white hover:bg-blue-500"><PackagePlus className="h-4 w-4" /> Add item</button>
                    {formData.materials_list.length > 0 && (
                      <ul className="erp-readable-list mt-3 space-y-1 rounded-lg border border-slate-200 bg-white p-2">
                        {formData.materials_list.map((item, index) => (
                          <li key={`${item.itemId}-${index}`} className="flex items-center justify-between gap-2 border-b border-slate-100 py-1.5 text-xs last:border-0">
                            <span className="font-semibold text-slate-800">{item.itemName} <span className="font-mono text-blue-800">×{item.qty}</span></span>
                            <button type="button" onClick={() => setFormData({...formData, materials_list: formData.materials_list.filter((_, itemIndex) => itemIndex !== index)})} aria-label={`Remove ${item.itemName}`} className="rounded bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100"><Trash2 className="h-3.5 w-3.5" /></button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" onClick={() => setIsModalOpen(false)} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                <button type="submit" disabled={isSubmittingRequest} className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:cursor-wait disabled:opacity-60">{isSubmittingRequest ? 'Submitting…' : 'Submit Request'}</button>
              </div>
              </fieldset>
              {createOutcomeUnknown && <div className="mt-4 space-y-2">
                {creationKeyRef.current && <button type="button" disabled={checkingCreation} onClick={checkCreationStatus} className="min-h-11 w-full rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold text-slate-800 disabled:opacity-60">{checkingCreation ? 'Checking…' : 'Check request status'}</button>}
                {creationStatus && <p role="status" className="break-words rounded-lg bg-amber-50 p-3 text-sm text-amber-950">{creationStatus}</p>}
                <button type="button" disabled={checkingCreation} onClick={() => { forget(creationKeyRef.current); creationKeyRef.current = null; createOutcomeUnknownRef.current = false; setCreateOutcomeUnknown(false); setCreationStatus(''); setErrorMessage(''); setIsModalOpen(false); }} className="min-h-11 w-full rounded-lg border border-amber-700 px-4 py-2 text-sm font-bold text-amber-900 disabled:opacity-60">I checked the requisition list; close</button>
              </div>}
            </form>
          </div>
        </div>
      )}
    </ModuleLayout>
  );
}