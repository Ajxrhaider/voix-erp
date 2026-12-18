/**
 * Work Orders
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
import { Wrench, CheckSquare, PackagePlus, Trash2, Search, X } from 'lucide-react';
import { parseJsonObjectArray } from '../../../shared/safeJson.js';
import RequisitionRecovery, { isDefiniteRequisitionRejection, useRequisitionRecovery } from '../components/RequisitionRecovery.jsx';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';

const parseMaterials = (value) => parseJsonObjectArray(value);

export default function WorkOrders() {
  const { workOrders, inventory, teams, authFetch, refreshSystemData, hasRole, user } = useContext(AppContext);
  const { pendingKey, remember, forget } = useRequisitionRecovery(user?.id);
  const { notify } = useFeedback();
  const canCompleteWorkOrders = hasRole(['NOC', 'HOD NOC', 'Fiber', 'HOD Fiber']);
  const [isMatReqModalOpen, setIsMatReqModalOpen] = useState(false);
  const [isFulfillModalOpen, setIsFulfillModalOpen] = useState(false);
  const [isReqSubmitting, setIsReqSubmitting] = useState(false);
  const reqSubmittingRef = useRef(false);
  const reqUnknownRef = useRef(false);
  const reqKeyRef = useRef(null);
  const statusCheckRef = useRef(false);
  const [reqUnknown, setReqUnknown] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [requestStatus, setRequestStatus] = useState('');
  const [isFulfillSubmitting, setIsFulfillSubmitting] = useState(false);
  // Escape closes the materials / completion dialogs unless a request is in flight.
  const materialDialogRef = useRef(null);
  const fulfillDialogRef = useRef(null);
  useEscapeToClose(isMatReqModalOpen, () => { setErrorMessage(''); setIsMatReqModalOpen(false); }, { enabled: !isReqSubmitting && !checkingStatus, containerRef: materialDialogRef });
  useEscapeToClose(isFulfillModalOpen, () => { setErrorMessage(''); setIsFulfillModalOpen(false); }, { enabled: !isFulfillSubmitting, containerRef: fulfillDialogRef });
  const [activeWO, setActiveWO] = useState(null);
  
  const [reqData, setReqData] = useState({ type: 'Materials', purpose: '', materials_list: [], work_order_id: '' });
  const [fulfillData, setFulfillData] = useState({ leftover_materials: [], return_to_inventory: true });
  
  const [selectedItem, setSelectedItem] = useState('');
  const [selectedQty, setSelectedQty] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const workOrderRows = Array.isArray(workOrders) ? workOrders : [];
  const workOrderStatuses = [...new Set(workOrderRows.map((workOrder) => String(workOrder.status || '').trim()).filter(Boolean))].sort();
  const filteredWorkOrders = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    const terminalStatuses = ['fulfilled', 'complete', 'completed', 'closed', 'cancelled', 'canceled'];
    return workOrderRows.filter((workOrder) => {
      const normalizedStatus = String(workOrder.status || '').trim().toLowerCase();
      const matchesStatus = statusFilter === 'all' || (statusFilter === 'active'
        ? !terminalStatuses.includes(normalizedStatus)
        : normalizedStatus === statusFilter.slice('status:'.length));
      const teamName = teams.find((team) => team.id === workOrder.team_id)?.name || workOrder.team_id;
      const materials = parseMaterials(workOrder.assigned_materials).map((item) => item.itemName).join(' ');
      const matchesSearch = !query || [workOrder.id, workOrder.ticket_id, workOrder.objective, workOrder.location, teamName, workOrder.status, materials]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
      return matchesStatus && matchesSearch;
    });
  }, [searchQuery, statusFilter, teams, workOrderRows]);
  const hasActiveFilters = Boolean(searchQuery.trim()) || statusFilter !== 'all';
  const clearFilters = () => { setSearchQuery(''); setStatusFilter('all'); };

  const handleOpenReq = (wo) => {
    setErrorMessage('');
    setActiveWO(wo);
    setReqData({ type: 'Materials', purpose: `Materials required for ${wo.id}: ${wo.objective}`, materials_list: [], work_order_id: wo.id });
    setSelectedItem(''); setSelectedQty('');
    setIsMatReqModalOpen(true);
  };

  const handleOpenFulfill = (wo) => {
    setErrorMessage('');
    setActiveWO(wo);
    setFulfillData({ leftover_materials: [], return_to_inventory: true });
    setSelectedItem(''); setSelectedQty('');
    setIsFulfillModalOpen(true);
  };

  const handleAddMaterialToCart = (stateSetter, stateData, listKey) => {
    const quantity = Number(selectedQty);
    const invItem = inventory.find(i => i.id === selectedItem);
    if (!invItem || !Number.isSafeInteger(quantity) || quantity < 1) {
      setErrorMessage('Select an inventory item and enter a positive whole-number quantity.');
      return;
    }
    const alreadyListed = stateData[listKey]
      .filter(item => item.itemId === invItem.id)
      .reduce((total, item) => total + Number(item.qty || 0), 0);
    const combinedQuantity = quantity + alreadyListed;
    if (!Number.isSafeInteger(alreadyListed) || !Number.isSafeInteger(combinedQuantity)) {
      setErrorMessage(`Combined ${invItem.item_name} quantity exceeds the supported limit.`);
      return;
    }
    if (listKey === 'leftover_materials') {
      const issuedQuantity = parseMaterials(activeWO?.assigned_materials)
        .filter(item => item.itemId === invItem.id)
        .reduce((total, item) => total + Number(item.qty || 0), 0);
      if (!Number.isSafeInteger(issuedQuantity)) {
        setErrorMessage('The issued material quantity exceeds the supported inventory limit.');
        return;
      }
      if (combinedQuantity > issuedQuantity) {
        setErrorMessage(`Only ${Math.max(0, issuedQuantity - alreadyListed)} ${invItem.item_name} unit(s) were issued to this work order.`);
        return;
      }
    }
    const newEntry = { itemId: invItem.id, itemName: invItem.item_name, qty: quantity };
    stateSetter({ ...stateData, [listKey]: [...stateData[listKey], newEntry] });
    setErrorMessage('');
    setSelectedItem(''); setSelectedQty('');
  };

  const handleRemoveFromCart = (stateSetter, stateData, listKey, index) => {
    const newList = stateData[listKey].filter((_, i) => i !== index);
    stateSetter({ ...stateData, [listKey]: newList });
  };

  const readResponse = async (response, fallback) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || fallback);
    return body;
  };

  const handleSubmitReq = async (e) => {
    e.preventDefault();
    if (reqSubmittingRef.current || reqUnknownRef.current) return;
    if (reqData.materials_list.length === 0) {
      setErrorMessage('Please add at least one material to the request list.');
      return;
    }
    // Keep the key only for this draft: it connects a lost response to the
    // creator-scoped status endpoint without storing work-order data locally.
    if (!reqKeyRef.current && typeof globalThis.crypto?.randomUUID === 'function') reqKeyRef.current = globalThis.crypto.randomUUID();
    if (reqKeyRef.current && !remember(reqKeyRef.current)) {
      setErrorMessage('Resolve the previous requisition submission before creating another.');
      return;
    }
    reqSubmittingRef.current = true;
    setErrorMessage('');
    setIsReqSubmitting(true);
    try {
      const { response, body } = await authFetch('/api/inventory/requisitions', {
        method: 'POST', body: JSON.stringify(reqData),
        ...(reqKeyRef.current ? { headers: { 'Idempotency-Key': reqKeyRef.current } } : {}),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        const error = new Error(body?.message || 'Materials requisition could not be submitted.');
        error.definiteRejection = isDefiniteRequisitionRejection(response.status, body);
        throw error;
      }
      if (typeof body?.id !== 'string' || !body.id.trim()) throw new Error('Invalid requisition response');
      setIsMatReqModalOpen(false);
      forget(reqKeyRef.current);
      reqKeyRef.current = null;
      const warnings = Array.isArray(body.warnings) ? body.warnings : [];
      for (const warning of warnings) notify(warning, { type: 'error' });
      if (!warnings.length) notify(body.replayed ? 'This materials request was already saved; check its current approval stage.' : `Materials requisition linked to ${activeWO.id} and sent for approval.`, { type: 'success' });
      try {
        await refreshSystemData();
      } catch {
        notify('The request was saved, but the work-order list could not be refreshed. Refresh before submitting another.', { type: 'error' });
      }
    } catch (error) {
      if (error.definiteRejection) {
        forget(reqKeyRef.current);
        reqKeyRef.current = null;
        setErrorMessage(error.message);
      } else {
        // The server may already have committed. Freeze the draft until a
        // status check or deliberate review instead of posting it twice.
        reqUnknownRef.current = true;
        setReqUnknown(true);
        setErrorMessage('Materials request status is unknown. Check the request before submitting it again.');
      }
    } finally {
      reqSubmittingRef.current = false;
      setIsReqSubmitting(false);
    }
  };

  const checkReqStatus = async () => {
    if (!reqKeyRef.current || statusCheckRef.current) return;
    statusCheckRef.current = true;
    setCheckingStatus(true);
    setRequestStatus('');
    try {
      const { response, body } = await authFetch('/api/inventory/requisitions/creation-status', {
        headers: { 'Idempotency-Key': reqKeyRef.current },
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok || typeof body?.found !== 'boolean') throw new Error('Status unavailable');
      if (body.found && (typeof body.id !== 'string' || typeof body.approval_stage !== 'string')) throw new Error('Invalid status');
      setRequestStatus(body.found
        ? `Saved as ${body.id} · ${body.approval_stage}. Do not submit it again.`
        : 'No matching request found yet. It may still be processing; check again or review the requisition list.');
    } catch {
      setRequestStatus('Status check unavailable. Review the requisition list before submitting again.');
    } finally {
      statusCheckRef.current = false;
      setCheckingStatus(false);
    }
  };

  const handleFulfill = async (e) => {
    e.preventDefault();
    if (isFulfillSubmitting) return;
    setErrorMessage('');
    setIsFulfillSubmitting(true);
    try {
      const response = await authFetch(`/api/tickets/work-orders/${encodeURIComponent(activeWO.id)}/complete`, { method: 'PATCH', body: JSON.stringify(fulfillData) });
      await readResponse(response, 'Work order could not be completed.');
      setIsFulfillModalOpen(false);
      setIsFulfillSubmitting(false);
      notify('Work order completed and inventory reconciled.', { type: 'success' });
      try {
        await refreshSystemData();
      } catch (error) {
        notify(error.message || 'The work order was completed, but the list could not be refreshed.', { type: 'error' });
      }
    } catch (error) {
      setErrorMessage(error.message || 'Work order could not be completed.');
    } finally {
      setIsFulfillSubmitting(false);
    }
  };

  const returnableItemIds = new Set(parseMaterials(activeWO?.assigned_materials).map(item => item.itemId).filter(Boolean));
  const returnableInventory = inventory.filter(item => returnableItemIds.has(item.id));

  return (
    <ModuleLayout
      print
      title="Field Work Orders"
      subtitle="Track assigned dispatches and manage material allocations"
      icon={<Wrench className="w-6 h-6" />}
      csvExport={{
        filename: 'work-orders',
        rows: filteredWorkOrders,
        columns: [
          { label: 'Work order', key: 'id' },
          { label: 'Source ticket', key: 'ticket_id' },
          { label: 'Objective', key: 'objective' },
          { label: 'Location', key: 'location' },
          { label: 'Assigned team', value: (order) => teams.find((team) => team.id === order.team_id)?.name || order.team_id },
          { label: 'Status', key: 'status' },
          { label: 'Materials issued', value: (order) => parseMaterials(order.assigned_materials).map((item) => `${item.itemName} (${item.qty})`).join('; ') }
        ]
      }}
      filterBar={(
        <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-end">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search work orders</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input type="search" aria-label="Search work orders" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search work order, ticket, location, or materials" className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-voix-600" />
          </label>
          <label className="min-w-0 sm:min-w-48">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Work order status</span>
            <select aria-label="Filter work orders by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900">
              <option value="active">Active work orders</option><option value="all">All statuses</option>
              {workOrderStatuses.map((status) => <option key={status} value={`status:${status.toLowerCase()}`}>{status}</option>)}
            </select>
          </label>
          <button type="button" onClick={clearFilters} disabled={!hasActiveFilters} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"><X aria-hidden="true" className="h-4 w-4" /> Reset filters</button>
          <p className="shrink-0 text-xs font-semibold text-slate-600" role="status" aria-live="polite">Showing {filteredWorkOrders.length} of {workOrderRows.length} work orders</p>
        </div>
      )}
    >
      {pendingKey && !isMatReqModalOpen && <RequisitionRecovery pendingKey={pendingKey} authFetch={authFetch} onAcknowledge={forget} />}
      {errorMessage && !isMatReqModalOpen && !isFulfillModalOpen && <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>}
      <div className="erp-readable-list grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 w-full">
        {filteredWorkOrders.map(wo => {
          const team = teams.find(t => t.id === wo.team_id);
          const mats = parseMaterials(wo.assigned_materials);
          
          return (
            <div key={wo.id} className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-sm flex flex-col justify-between hover:shadow-md transition">
              <div>
                <div className="flex flex-wrap justify-between items-start mb-2 gap-2">
                  <p className="font-mono text-[11px] sm:text-xs font-bold text-slate-600">{wo.id}</p>
                  <span className={`px-2 py-0.5 rounded text-[9px] sm:text-[10px] font-bold uppercase tracking-wider ${wo.status === 'Fulfilled' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}>{wo.status}</span>
                </div>
                <h3 className="font-bold text-slate-900 text-base sm:text-lg mb-1 leading-tight">{wo.objective}</h3>
                <p className="text-xs sm:text-sm text-slate-800 font-medium"><strong>Location:</strong> {wo.location}</p>
                <p className="text-[11px] sm:text-xs text-slate-700 mt-2 font-bold">Assigned Team: {team ? team.name : wo.team_id}</p>
                
                {mats.length > 0 && (
                  <div className="mt-4 bg-blue-50 border border-blue-200 p-2.5 sm:p-3 rounded-lg w-full overflow-x-auto custom-scrollbar">
                    <p className="text-[10px] font-bold text-blue-900 uppercase tracking-wider mb-1.5 border-b border-blue-200 pb-1">Issued Materials Attached</p>
                    <ul className="erp-readable-list text-[11px] sm:text-xs text-blue-900 space-y-1 font-mono whitespace-nowrap font-bold">
                      {mats.map((m, i) => <li key={i}>• {m.qty}x {m.itemName}</li>)}
                    </ul>
                  </div>
                )}
              </div>
              
              {wo.status !== 'Fulfilled' && (
                <div className="flex flex-col xl:flex-row gap-2 mt-4 pt-4 border-t border-slate-200">
                  <button type="button" disabled={Boolean(pendingKey)} onClick={() => handleOpenReq(wo)} className="bg-slate-200 hover:bg-slate-300 text-slate-900 px-3 py-2.5 sm:py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 w-full shadow-sm"><PackagePlus className="w-3.5 h-3.5"/> Request Materials</button>
                  {canCompleteWorkOrders && (
                  <button type="button" onClick={() => handleOpenFulfill(wo)} className="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-2.5 sm:py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 w-full shadow-sm"><CheckSquare className="w-3.5 h-3.5"/> Mark Fulfilled</button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {filteredWorkOrders.length === 0 && <p role="status" className="text-slate-600 font-medium p-4 w-full">{workOrderRows.length === 0 ? 'No work orders are available.' : 'No work orders match these filters.'}</p>}
      </div>

      {/* Materials Requisition Modal */}
      {isMatReqModalOpen && activeWO && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={materialDialogRef} role="dialog" aria-modal="true" aria-busy={isReqSubmitting} aria-labelledby="material-requisition-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="material-requisition-title" className="font-bold text-base sm:text-lg border-b border-slate-200 pb-2 mb-4 leading-tight text-slate-900">Requisition Materials for {activeWO.id}</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleSubmitReq} aria-busy={isReqSubmitting} className="space-y-4">
              <div>
                <label htmlFor="work-order-materials-purpose" className="text-[10px] font-bold text-slate-900 block mb-1">Purpose / Justification</label>
                <textarea id="work-order-materials-purpose" required disabled={isReqSubmitting || reqUnknown} value={reqData.purpose} onChange={e => setReqData({...reqData, purpose: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 h-20 placeholder-slate-400 disabled:cursor-wait disabled:opacity-60" placeholder="Justification..." />
              </div>
              
              <div className="bg-slate-50 p-3 sm:p-4 rounded-lg border border-slate-200">
                <label htmlFor="requisition-inventory-item" className="text-[11px] sm:text-xs font-bold block mb-2 text-slate-900">Add Materials to Request List</label>
                <p className="mb-2 text-xs text-slate-600">Item names are verified against inventory. If an item was removed, refresh and review your request; stock is checked again at issuance.</p>
                <div className="flex flex-col sm:flex-row gap-2 mb-3">
                  <select id="requisition-inventory-item" disabled={isReqSubmitting || reqUnknown} value={selectedItem} onChange={e => setSelectedItem(e.target.value)} className="w-full border border-slate-300 p-2.5 sm:p-2 rounded-lg sm:rounded text-sm bg-white text-slate-900 font-bold disabled:cursor-wait disabled:opacity-60">
                    <option value="">Select Inventory Item...</option>
                    {inventory.map(i => <option key={i.id} value={i.id}>{i.item_name} (Avail: {i.qty})</option>)}
                  </select>
                  <input type="number" min="1" step="1" disabled={isReqSubmitting || reqUnknown} aria-label="Quantity to request" placeholder="Qty" value={selectedQty} onChange={e => setSelectedQty(e.target.value)} className="w-full sm:w-24 border border-slate-300 p-2.5 sm:p-2 rounded-lg sm:rounded text-sm bg-white text-slate-900 placeholder-slate-400 font-mono font-bold disabled:cursor-wait disabled:opacity-60" />
                </div>
                <button type="button" disabled={isReqSubmitting || reqUnknown} onClick={() => handleAddMaterialToCart(setReqData, reqData, 'materials_list')} className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold py-2.5 sm:py-2 rounded-lg sm:rounded text-xs shadow-sm transition disabled:cursor-wait disabled:opacity-60">Add to Request List</button>
                
                {reqData.materials_list.length > 0 && (
                  <ul className="erp-readable-list mt-4 text-[11px] sm:text-xs space-y-1.5 font-mono text-slate-900 bg-white p-2 rounded border border-slate-200">
                    {reqData.materials_list.map((m, i) => (
                      <li key={i} className="flex justify-between items-center border-b border-slate-100 pb-1.5 pt-1">
                        <span className="font-bold">{m.itemName} <span className="text-blue-800 bg-blue-50 px-1.5 rounded">x{m.qty}</span></span>
                        <button type="button" disabled={isReqSubmitting || reqUnknown} aria-label={`Remove ${m.itemName} from request`} onClick={() => handleRemoveFromCart(setReqData, reqData, 'materials_list', i)} className="text-red-600 hover:text-red-800 bg-red-50 p-1.5 rounded transition disabled:cursor-wait disabled:opacity-60"><Trash2 className="w-3.5 h-3.5"/></button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" disabled={isReqSubmitting || reqUnknown} onClick={() => { setErrorMessage(''); setIsMatReqModalOpen(false); }} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isReqSubmitting || reqUnknown} className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:cursor-wait disabled:opacity-60">{isReqSubmitting ? 'Submitting…' : 'Submit Requisition'}</button>
              </div>
              {reqUnknown && <div className="space-y-2">
                {reqKeyRef.current && <button type="button" disabled={checkingStatus} onClick={checkReqStatus} className="min-h-11 w-full rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold text-slate-800 disabled:opacity-60">{checkingStatus ? 'Checking…' : 'Check request status'}</button>}
                {requestStatus && <p role="status" className="break-words rounded-lg bg-amber-50 p-3 text-sm text-amber-950">{requestStatus}</p>}
                <button type="button" disabled={checkingStatus} onClick={() => { forget(reqKeyRef.current); reqKeyRef.current = null; reqUnknownRef.current = false; setReqUnknown(false); setRequestStatus(''); setErrorMessage(''); setIsMatReqModalOpen(false); }} className="min-h-11 w-full rounded-lg border border-amber-700 px-4 py-2 text-sm font-bold text-amber-900 disabled:opacity-60">I checked the requisition list; close</button>
              </div>}
            </form>
          </div>
        </div>
      )}

      {/* Fulfill Work Order Modal */}
      {isFulfillModalOpen && activeWO && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={fulfillDialogRef} role="dialog" aria-modal="true" aria-labelledby="work-order-completion-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="work-order-completion-title" className="font-bold text-base sm:text-lg border-b border-slate-200 pb-2 mb-4 text-slate-900">Complete Work Order {activeWO.id}</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleFulfill} aria-busy={isFulfillSubmitting} className="space-y-4">
              
              <div className="bg-amber-50 p-3 sm:p-4 rounded-lg border border-amber-200">
                <label htmlFor="leftover-inventory-item" className="text-[11px] sm:text-xs font-bold block mb-2 text-amber-900">Record Leftover Materials</label>
                <div className="flex flex-col sm:flex-row gap-2 mb-3">
                  <select id="leftover-inventory-item" disabled={isFulfillSubmitting} value={selectedItem} onChange={e => setSelectedItem(e.target.value)} className="w-full border border-amber-300 p-2.5 sm:p-2 rounded-lg sm:rounded text-sm bg-white text-slate-900 font-bold disabled:cursor-wait disabled:opacity-60">
                    <option value="">Select Leftover Item...</option>
                    {returnableInventory.map(i => <option key={i.id} value={i.id}>{i.item_name} (issued: {parseMaterials(activeWO.assigned_materials).filter(material => material.itemId === i.id).reduce((total, material) => total + Number(material.qty || 0), 0)})</option>)}
                  </select>
                  <input type="number" min="1" step="1" disabled={isFulfillSubmitting} aria-label="Leftover quantity" placeholder="Qty" value={selectedQty} onChange={e => setSelectedQty(e.target.value)} className="w-full sm:w-24 border border-amber-300 p-2.5 sm:p-2 rounded-lg sm:rounded text-sm bg-white text-slate-900 placeholder-slate-400 font-mono font-bold disabled:cursor-wait disabled:opacity-60" />
                </div>
                <button type="button" disabled={isFulfillSubmitting} onClick={() => handleAddMaterialToCart(setFulfillData, fulfillData, 'leftover_materials')} className="w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-2.5 sm:py-2 rounded-lg sm:rounded text-xs shadow-sm transition disabled:cursor-wait disabled:opacity-60">Log Leftover Material</button>
                
                {fulfillData.leftover_materials.length > 0 && (
                  <ul className="erp-readable-list mt-4 text-[11px] sm:text-xs space-y-1.5 font-mono text-amber-900 bg-white p-2 rounded border border-amber-200">
                    {fulfillData.leftover_materials.map((m, i) => (
                      <li key={i} className="flex justify-between items-center border-b border-amber-100 pb-1.5 pt-1">
                        <span className="font-bold">{m.itemName} <span className="bg-amber-100 px-1.5 rounded">x{m.qty}</span></span>
                        <button type="button" disabled={isFulfillSubmitting} aria-label={`Remove ${m.itemName} from leftovers`} onClick={() => handleRemoveFromCart(setFulfillData, fulfillData, 'leftover_materials', i)} className="text-red-600 hover:text-red-800 bg-red-50 p-1.5 rounded transition disabled:cursor-wait disabled:opacity-60"><Trash2 className="w-3.5 h-3.5"/></button>
                      </li>
                    ))}
                  </ul>
                )}
                
                <label className="mt-5 flex items-start sm:items-center gap-2 bg-white p-2.5 rounded border border-amber-200">
                  <input type="checkbox" disabled={isFulfillSubmitting} checked={fulfillData.return_to_inventory} onChange={e => setFulfillData({...fulfillData, return_to_inventory: e.target.checked})} className="w-5 h-5 sm:w-4 sm:h-4 rounded text-emerald-600 border-slate-300 mt-0.5 sm:mt-0 disabled:cursor-wait"/>
                  <span className="text-[11px] sm:text-xs font-bold text-amber-900 leading-tight">Automatically Return Leftovers to Inventory Stock</span>
                </label>
              </div>

              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" disabled={isFulfillSubmitting} onClick={() => { setErrorMessage(''); setIsFulfillModalOpen(false); }} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isFulfillSubmitting} className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:cursor-wait disabled:opacity-60">{isFulfillSubmitting ? 'Completing…' : 'Mark WO Fulfilled'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </ModuleLayout>
  );
}