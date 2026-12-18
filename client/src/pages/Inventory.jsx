/**
 * Inventory
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useState, useContext, useMemo, useRef } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { PackageSearch, Plus, ArrowRightSquare, Search, X, ClipboardCheck, LoaderCircle } from 'lucide-react';
import { parseJsonObjectArray } from '../../../shared/safeJson.js';
import { formatMoney } from '../utils/money.js';

const blankInventoryForm = () => ({ item_name: '', category: 'Active Equipment', qty: '', unit_cost: '', min_alert_qty: 5 });

function isLowStock(item) {
  if (item?.is_low_stock !== undefined && item?.is_low_stock !== null) {
    return item.is_low_stock === true || Number(item.is_low_stock) === 1;
  }
  return Number(item?.qty || 0) <= Number(item?.min_alert_qty || 0);
}

export default function Inventory() {
  const { inventory, requisitions, authFetch, refreshSystemData, hasRole, hasAssignedRole } = useContext(AppContext);
  const { notify } = useFeedback();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isAddingItem, setIsAddingItem] = useState(false);
  const addItemRequestRef = useRef(false);
  const procurementUnknownRef = useRef(false);
  const [procurementUnknown, setProcurementUnknown] = useState(false);
  const [adjustingItem, setAdjustingItem] = useState(null);
  const [adjustmentData, setAdjustmentData] = useState({ counted_qty: '', reason: '' });
  const [isAdjusting, setIsAdjusting] = useState(false);
  const adjustmentRequestRef = useRef(false);
  const adjustmentUnknownRef = useRef(false);
  const [adjustmentUnknown, setAdjustmentUnknown] = useState(false);
  const [issuingRequisitionIds, setIssuingRequisitionIds] = useState(() => new Set());
  // Escape closes the count and procurement dialogs unless a save is in flight
  // or an outcome is unknown and needs the operator's explicit acknowledgement.
  const adjustDialogRef = useRef(null);
  const procurementDialogRef = useRef(null);
  useEscapeToClose(Boolean(adjustingItem), () => { setAdjustingItem(null); setErrorMessage(''); }, { enabled: !isAdjusting && !adjustmentUnknown, containerRef: adjustDialogRef });
  useEscapeToClose(isModalOpen, () => setIsModalOpen(false), { enabled: !isAddingItem && !procurementUnknown, containerRef: procurementDialogRef });
  const [formData, setFormData] = useState(blankInventoryForm);
  const [errorMessage, setErrorMessage] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [stockFilter, setStockFilter] = useState('all');
  const inventoryRows = Array.isArray(inventory) ? inventory : [];
  const estimatedProcurementTotal = useMemo(() => {
    const quantity = Number(formData.qty);
    const match = String(formData.unit_cost || '').trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || !match) return null;
    const unitCostMinorUnits = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
    const totalMinorUnits = quantity * unitCostMinorUnits;
    return Number.isSafeInteger(unitCostMinorUnits) && unitCostMinorUnits > 0
      && Number.isSafeInteger(totalMinorUnits)
      ? totalMinorUnits / 100
      : null;
  }, [formData.qty, formData.unit_cost]);

  const pendingIssuances = requisitions.filter(r => r.approval_stage === 'Pending Inventory' && r.type === 'Materials');
  const canViewFinancialInventory = hasRole(['Accounting', 'Admin', 'Inventory', 'Management', 'GM', 'Dev']);
  const canAdjustInventory = hasRole(['Inventory', 'Accounting', 'Admin', 'Management', 'GM', 'Dev']);
  const filteredInventory = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return inventoryRows.filter((item) => {
      const matchesStock = stockFilter === 'all' || (stockFilter === 'low' ? isLowStock(item) : !isLowStock(item));
      const matchesSearch = !query || [item.id, item.item_name, canViewFinancialInventory ? item.category : '']
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
      return matchesStock && matchesSearch;
    });
  }, [canViewFinancialInventory, inventoryRows, searchQuery, stockFilter]);
  const hasActiveFilters = Boolean(searchQuery.trim()) || stockFilter !== 'all';
  const clearFilters = () => { setSearchQuery(''); setStockFilter('all'); };
  const inventoryExportColumns = [
    { label: 'Item ID', key: 'id' },
    { label: 'Item name', key: 'item_name' },
    ...(canViewFinancialInventory ? [
      { label: 'Category', key: 'category' },
      { label: 'Unit cost (NGN)', key: 'unit_cost' },
      { label: 'Minimum alert quantity', key: 'min_alert_qty' }
    ] : []),
    { label: 'Stock quantity', key: 'qty' },
    { label: 'Stock status', value: (item) => isLowStock(item) ? 'LOW STOCK' : 'HEALTHY' }
  ];

  const readResponse = async (response, fallback) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || fallback);
    return body;
  };

  const handleAddItem = async (e) => {
    e.preventDefault();
    if (addItemRequestRef.current || procurementUnknownRef.current) return;
    addItemRequestRef.current = true;
    setIsAddingItem(true);
    setErrorMessage('');
    try {
      const { response, body } = await authFetch('/api/inventory', {
        method: 'POST', body: JSON.stringify(formData),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        const error = new Error(body?.message || 'Inventory stock could not be added.');
        error.definiteRejection = response.status >= 400 && response.status < 500 && response.status !== 408;
        throw error;
      }
      if (typeof body?.id !== 'string' || !body.id.trim()) throw new Error('Invalid procurement response');
      setIsModalOpen(false);
      setFormData(blankInventoryForm());
      const warnings = Array.isArray(body.warnings) ? body.warnings : [];
      for (const warning of warnings) notify(warning, { type: 'error' });
      try {
        await refreshSystemData();
        if (!warnings.length) notify('Inventory stock added and expense recorded.', { type: 'success' });
      } catch {
        notify('Stock and expense were saved, but inventory could not be refreshed. Refresh before posting another item.', { type: 'error' });
      }
    } catch (error) {
      if (error.definiteRejection) {
        setErrorMessage(error.message);
      } else {
        // The server may have committed before a timeout or malformed response.
        // Keep the draft visible and block retries until the operator checks it.
        procurementUnknownRef.current = true;
        setProcurementUnknown(true);
        setErrorMessage('Procurement status is unknown. Check inventory and the expense ledger before posting this item again.');
      }
    } finally {
      addItemRequestRef.current = false;
      setIsAddingItem(false);
    }
  };

  const openProcurementModal = () => {
    setFormData(blankInventoryForm());
    setErrorMessage('');
    setIsModalOpen(true);
  };

  const cancelProcurement = () => {
    if (addItemRequestRef.current || procurementUnknownRef.current) return;
    setFormData(blankInventoryForm());
    setErrorMessage('');
    setIsModalOpen(false);
  };

  const handleIssueMaterials = async (id, expectedStage) => {
    if (issuingRequisitionIds.has(id)) return;
    setIssuingRequisitionIds((current) => new Set(current).add(id));
    setErrorMessage('');
    try {
      const response = await authFetch(`/api/inventory/requisitions/${encodeURIComponent(id)}/approve`, {
        method: 'PATCH', body: JSON.stringify({ expected_stage: expectedStage })
      });
      const body = await readResponse(response, 'Materials could not be issued.');
      notify(body.message || 'Materials issued and inventory stock updated.', { type: 'success' });
      try {
        await refreshSystemData();
      } catch (refreshError) {
        const detail = refreshError.message ? `: ${refreshError.message}` : '';
        notify(`Materials were issued, but inventory data could not be refreshed${detail}.`, { type: 'error' });
      }
    } catch (error) {
      setErrorMessage(error.message || 'Materials could not be issued.');
    } finally {
      setIssuingRequisitionIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const handleAdjustStock = async (event) => {
    event.preventDefault();
    if (!adjustingItem || adjustmentRequestRef.current || adjustmentUnknownRef.current) return;
    adjustmentRequestRef.current = true;
    setErrorMessage('');
    setIsAdjusting(true);
    try {
      const { response, body } = await authFetch(`/api/inventory/${encodeURIComponent(adjustingItem.id)}/adjust`, {
        method: 'PATCH',
        body: JSON.stringify({ ...adjustmentData, expected_qty: Number(adjustingItem.qty) }),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        const error = new Error(body?.message || 'The stock count could not be saved.');
        error.definiteRejection = response.status >= 400 && response.status < 500 && response.status !== 408;
        throw error;
      }
      if (body?.id !== adjustingItem.id || typeof body.changed !== 'boolean' || !Number.isSafeInteger(body.counted_qty)) {
        throw new Error('Invalid stock count response');
      }
      setAdjustingItem(null);
      setAdjustmentData({ counted_qty: '', reason: '' });
      const warnings = Array.isArray(body.warnings) ? body.warnings : [];
      for (const warning of warnings) notify(warning, { type: 'error' });
      try {
        await refreshSystemData();
        if (!warnings.length) notify(body.message || 'Stock count reconciled and audit logged.', { type: 'success' });
      } catch {
        notify('The stock count was saved, but inventory could not be refreshed. Refresh before starting another count.', { type: 'error' });
      }
    } catch (error) {
      if (error.definiteRejection) {
        setErrorMessage(error.message);
      } else {
        // A timeout, server error or malformed response can follow a commit.
        // Require a deliberate check before the operator opens another count.
        adjustmentUnknownRef.current = true;
        setAdjustmentUnknown(true);
        setErrorMessage('Stock count status is unknown. Check the current stock and audit history before starting another count.');
      }
    } finally {
      adjustmentRequestRef.current = false;
      setIsAdjusting(false);
    }
  };

  const openStockCount = (item) => {
    setErrorMessage('');
    adjustmentUnknownRef.current = false;
    setAdjustmentUnknown(false);
    setAdjustmentData({ counted_qty: String(item.qty ?? ''), reason: '' });
    setAdjustingItem(item);
  };

  return (
    <ModuleLayout
      print
      title="Master Inventory"
      subtitle="Stock control & Operations"
      icon={<PackageSearch className="w-6 h-6" />}
      csvExport={{ filename: 'inventory-stock', rows: filteredInventory, columns: inventoryExportColumns }}
      filterBar={(
        <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-end">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search inventory</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input type="search" aria-label="Search inventory" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search item ID, name, or category" className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-voix-600" />
          </label>
          <label className="min-w-0 sm:min-w-40">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Stock status</span>
            <select aria-label="Filter inventory by stock status" value={stockFilter} onChange={(event) => setStockFilter(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900">
              <option value="all">All stock</option><option value="low">Low stock</option><option value="healthy">Healthy stock</option>
            </select>
          </label>
          <button type="button" onClick={clearFilters} disabled={!hasActiveFilters} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"><X aria-hidden="true" className="h-4 w-4" /> Clear filters</button>
          <p className="shrink-0 text-xs font-semibold text-slate-600" role="status" aria-live="polite">Showing {filteredInventory.length} of {inventoryRows.length} items</p>
        </div>
      )}
      headerActions={
        hasRole(['Accounting', 'Admin']) && (
          <button type="button" onClick={openProcurementModal} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><Plus className="w-4 h-4"/> Add Stock (Auto-Expense)</button>
        )
      }
    >
      {errorMessage && !adjustingItem && !isModalOpen && <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>}
      {/* Issuing materials is the inventory desk's signature, so the panel only
          appears for it. Management and Dev could previously see the button and
          then be refused by the API. */}
      {pendingIssuances.length > 0 && hasAssignedRole(['Inventory']) && (
        <div className="mb-6 bg-blue-50 border border-blue-200 rounded-xl p-4 sm:p-5 w-full">
          <h3 className="font-bold text-blue-900 mb-3 flex items-center gap-2"><ArrowRightSquare className="w-5 h-5"/> Pending Material Issuances</h3>
          <div className="erp-readable-list grid grid-cols-1 md:grid-cols-2 gap-4 w-full">
            {pendingIssuances.map(req => (
              <div key={req.id} className="bg-white p-4 rounded-lg shadow-sm border border-blue-200 flex flex-col sm:flex-row justify-between gap-4">
                <div className="w-full overflow-hidden">
                  <p className="font-mono text-xs font-bold text-slate-600 mb-1">{req.id}</p>
                  <p className="font-bold text-slate-900 text-sm leading-tight">{req.purpose}</p>
                  {req.work_order_id && <p className="text-xs font-bold text-blue-800 mt-1">Linked WO: {req.work_order_id}</p>}
                  <ul className="erp-readable-list mt-2 text-[11px] sm:text-xs font-mono text-slate-800 bg-slate-50 p-2 rounded w-full overflow-x-auto custom-scrollbar whitespace-nowrap border border-slate-200">
                    {parseJsonObjectArray(req.materials_list).map((m, i) => <li key={i} className="mb-1 font-bold">• {m.qty}x {m.itemName}</li>)}
                  </ul>
                </div>
                <div className="flex items-end shrink-0 border-t sm:border-t-0 pt-3 sm:pt-0 mt-1 sm:mt-0">
                  <button type="button" onClick={() => handleIssueMaterials(req.id, req.approval_stage)} disabled={issuingRequisitionIds.has(req.id)} aria-busy={issuingRequisitionIds.has(req.id)} className="bg-slate-900 hover:bg-blue-600 text-white px-4 py-2.5 sm:py-2 rounded-lg text-xs font-bold transition w-full sm:w-auto shadow-sm disabled:cursor-wait disabled:opacity-60">{issuingRequisitionIds.has(req.id) ? 'Issuing…' : 'Issue Materials'}</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-x-auto custom-scrollbar w-full">
        <table className="erp-readable-table w-full text-left text-sm min-w-[600px]">
          <thead className="bg-slate-50 border-b border-slate-200">
            <tr>
              <th className="p-3 text-slate-900 font-bold">Item ID</th>
              <th className="p-3 text-slate-900 font-bold">Hardware / Material Name</th>
              {canViewFinancialInventory && <th className="p-3 text-slate-900 font-bold">Category</th>}
              <th className="p-3 text-right text-slate-900 font-bold">Stock Qty</th>
              {canViewFinancialInventory && <>
                <th className="p-3 text-right text-slate-900 font-bold">Unit Cost</th>
                <th className="p-3 text-center text-slate-900 font-bold">Status</th>
              </>}
              {canAdjustInventory && <th className="p-3 text-right text-slate-900 font-bold">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredInventory.map(item => (
              <tr key={item.id} className="hover:bg-slate-50 transition">
                <td className="p-3 font-mono font-bold text-slate-600 whitespace-nowrap">{item.id}</td>
                <td className="p-3 font-bold text-slate-900">{item.item_name}</td>
                {canViewFinancialInventory && <td className="p-3 text-xs text-slate-700">{item.category}</td>}
                <td className="p-3 text-right font-mono font-bold text-lg text-slate-900">{item.qty}</td>
                {canViewFinancialInventory && <>
                  <td className="p-3 text-right font-mono text-slate-700 whitespace-nowrap">{formatMoney(item.unit_cost)}</td>
                  <td className="p-3 text-center whitespace-nowrap">
                    {isLowStock(item) ? <span className="px-2 py-1 bg-red-100 text-red-900 rounded text-[10px] font-bold">LOW STOCK</span> : <span className="px-2 py-1 bg-emerald-100 text-emerald-900 rounded text-[10px] font-bold">HEALTHY</span>}
                  </td>
                </>}
                {canAdjustInventory && <td className="p-3 text-right whitespace-nowrap"><button type="button" aria-label={`Count stock: ${item.item_name}`} onClick={() => openStockCount(item)} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-voix-200 bg-voix-50 px-3 py-2 text-xs font-bold text-voix-800 hover:bg-voix-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-600"><ClipboardCheck aria-hidden="true" className="h-4 w-4" /> Count</button></td>}
              </tr>
            ))}
            {filteredInventory.length === 0 && <tr><td colSpan={(canViewFinancialInventory ? 6 : 3) + (canAdjustInventory ? 1 : 0)} className="p-8 text-center text-slate-600 font-medium">{inventoryRows.length === 0 ? 'No items in inventory.' : 'No items match these filters.'}</td></tr>}
          </tbody>
        </table>
      </div>

      {adjustingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 sm:p-4">
          <div ref={adjustDialogRef} role="dialog" aria-modal="true" aria-busy={isAdjusting} aria-labelledby="inventory-count-title" className="max-h-[90vh] w-[95%] max-w-md overflow-y-auto rounded-xl bg-white p-4 shadow-2xl sm:p-6">
            <h3 id="inventory-count-title" className="mb-1 border-b border-slate-200 pb-2 text-lg font-bold text-slate-950">Reconcile stock count</h3>
            <p className="mb-4 text-sm text-slate-600">{adjustingItem.item_name} · system quantity: <strong>{adjustingItem.qty}</strong></p>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleAdjustStock} className="space-y-4">
              <fieldset disabled={isAdjusting || adjustmentUnknown} className="space-y-4">
              <label htmlFor="inventory-counted-quantity" className="block text-xs font-bold text-slate-800">Physically counted quantity
                <input id="inventory-counted-quantity" aria-label="Physically counted quantity" type="number" min="0" step="1" required value={adjustmentData.counted_qty} onChange={(event) => setAdjustmentData((current) => ({ ...current, counted_qty: event.target.value }))} className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-600" />
              </label>
              {adjustmentData.counted_qty !== '' && Number.isSafeInteger(Number(adjustmentData.counted_qty)) && <p aria-live="polite" className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">Adjustment: <strong className={Number(adjustmentData.counted_qty) - Number(adjustingItem.qty) < 0 ? 'text-rose-700' : 'text-emerald-700'}>{Number(adjustmentData.counted_qty) - Number(adjustingItem.qty) > 0 ? '+' : ''}{Number(adjustmentData.counted_qty) - Number(adjustingItem.qty)}</strong> units</p>}
              <label htmlFor="inventory-count-reason" className="block text-xs font-bold text-slate-800">Reason for adjustment
                <textarea id="inventory-count-reason" aria-label="Reason for adjustment" required maxLength={500} value={adjustmentData.reason} onChange={(event) => setAdjustmentData((current) => ({ ...current, reason: event.target.value }))} rows={3} placeholder="e.g. Physical stocktake found damaged or missing units" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-950 placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-600" />
              </label>
              </fieldset>
              {adjustmentUnknown && <button type="button" onClick={() => { adjustmentUnknownRef.current = false; setAdjustmentUnknown(false); setAdjustingItem(null); setErrorMessage(''); }} className="min-h-11 w-full rounded-lg border border-amber-700 px-4 py-2 text-sm font-bold text-amber-900">I checked stock and audit history; close and recount</button>}
              <div className="flex flex-col justify-end gap-2 border-t border-slate-200 pt-3 sm:flex-row">
                <button type="button" disabled={isAdjusting || adjustmentUnknown} onClick={() => { setAdjustingItem(null); setErrorMessage(''); }} className="min-h-11 rounded-lg bg-slate-200 px-4 py-2 text-sm font-bold text-slate-900 hover:bg-slate-300 disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isAdjusting || adjustmentUnknown} className="min-h-11 rounded-lg bg-voix-700 px-4 py-2 text-sm font-bold text-white hover:bg-voix-800 disabled:cursor-wait disabled:opacity-60">{isAdjusting ? 'Saving count…' : 'Save stock count'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <section ref={procurementDialogRef} role="dialog" aria-modal="true" aria-labelledby="inventory-procurement-title" aria-busy={isAddingItem} className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="inventory-procurement-title" className="font-bold text-lg mb-2 text-slate-900 border-b border-slate-200 pb-2">Procure New Stock</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[11px] font-bold leading-tight text-amber-900 sm:text-xs">The total procurement value will be posted automatically to the Accounting Expense Ledger.</p>
            <form onSubmit={handleAddItem} aria-busy={isAddingItem} className="space-y-4">
              <div><label htmlFor="inventory-new-item-name" className="text-[10px] font-bold text-slate-900 block mb-1">Item Name</label><input id="inventory-new-item-name" type="text" required placeholder="Item Name" value={formData.item_name} disabled={isAddingItem || procurementUnknown} onChange={e => setFormData((current) => ({ ...current, item_name: e.target.value }))} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400 disabled:opacity-60" /></div>
              <div><label htmlFor="inventory-new-item-category" className="text-[10px] font-bold text-slate-900 block mb-1">Category</label><select id="inventory-new-item-category" value={formData.category} disabled={isAddingItem || procurementUnknown} onChange={e => setFormData((current) => ({ ...current, category: e.target.value }))} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold disabled:opacity-60"><option>Active Equipment</option><option>Passive Fiber</option><option>Drop Cable</option><option>Accessories</option></select></div>
              <div className="grid grid-cols-2 gap-3">
                <div><label htmlFor="inventory-new-item-quantity" className="text-[10px] font-bold text-slate-900 block mb-1">Quantity</label><input id="inventory-new-item-quantity" type="number" min="1" step="1" required placeholder="Qty" value={formData.qty} disabled={isAddingItem || procurementUnknown} onChange={e => setFormData((current) => ({ ...current, qty: e.target.value }))} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400 font-mono font-bold disabled:opacity-60" /></div>
                <div><label htmlFor="inventory-new-item-unit-cost" className="text-[10px] font-bold text-slate-900 block mb-1">Cost per unit (NGN)</label><input id="inventory-new-item-unit-cost" type="number" min="0.01" step="0.01" required placeholder="Cost per unit (NGN)" value={formData.unit_cost} disabled={isAddingItem || procurementUnknown} onChange={e => setFormData((current) => ({ ...current, unit_cost: e.target.value }))} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400 font-mono font-bold disabled:opacity-60" /></div>
              </div>
              <p role="status" aria-live="polite" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-900">
                {estimatedProcurementTotal === null
                  ? 'Enter a supported whole quantity and unit cost (up to two decimal places) to preview the total.'
                  : `Total expense to post: ${formatMoney(estimatedProcurementTotal)}`}
              </p>
              {procurementUnknown && <button type="button" onClick={() => { procurementUnknownRef.current = false; setProcurementUnknown(false); setFormData(blankInventoryForm()); setErrorMessage(''); setIsModalOpen(false); }} className="min-h-11 w-full rounded-lg border border-amber-700 px-4 py-2 text-sm font-bold text-amber-900">I checked inventory and the expense ledger; close</button>}
              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" onClick={cancelProcurement} disabled={isAddingItem || procurementUnknown} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-sm w-full sm:w-auto transition shadow-sm disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isAddingItem || procurementUnknown} className="inline-flex items-center justify-center px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition disabled:cursor-wait disabled:opacity-60">
                  {isAddingItem && <LoaderCircle aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />}
                  {isAddingItem ? 'Adding stock…' : 'Add & Post Expense'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </ModuleLayout>
  );
}