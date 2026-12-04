import React, { useState, useContext, useMemo } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { PackageSearch, Plus, ArrowRightSquare, Search, X } from 'lucide-react';
import { parseJsonObjectArray } from '../../../shared/safeJson.js';

export default function Inventory() {
  const { inventory, requisitions, authFetch, refreshSystemData, hasRole } = useContext(AppContext);
  const { notify } = useFeedback();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState({ item_name: '', category: 'Active Equipment', qty: '', unit_cost: '', min_alert_qty: 5 });
  const [errorMessage, setErrorMessage] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [stockFilter, setStockFilter] = useState('all');
  const inventoryRows = Array.isArray(inventory) ? inventory : [];

  const pendingIssuances = requisitions.filter(r => r.approval_stage === 'Pending Inventory' && r.type === 'Materials');
  const canViewFinancialInventory = hasRole(['Accounting', 'Admin', 'Inventory', 'Management', 'GM', 'Dev']);
  const filteredInventory = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return inventoryRows.filter((item) => {
      const isLow = Number(item.qty || 0) <= Number(item.min_alert_qty || 0);
      const matchesStock = stockFilter === 'all' || (stockFilter === 'low' ? isLow : !isLow);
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
    { label: 'Stock status', value: (item) => Number(item.qty || 0) <= Number(item.min_alert_qty || 0) ? 'LOW STOCK' : 'HEALTHY' }
  ];

  const readResponse = async (response, fallback) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || fallback);
    return body;
  };

  const handleAddItem = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    try {
      const response = await authFetch('/api/inventory', { method: 'POST', body: JSON.stringify(formData) });
      await readResponse(response, 'Inventory stock could not be added.');
      setIsModalOpen(false);
      setFormData({ item_name: '', category: 'Active Equipment', qty: '', unit_cost: '', min_alert_qty: 5 });
      await refreshSystemData();
      notify('Inventory stock added and expense recorded.', { type: 'success' });
    } catch (error) {
      setErrorMessage(error.message || 'Inventory stock could not be added.');
    }
  };

  const handleIssueMaterials = async (id) => {
    setErrorMessage('');
    try {
      const response = await authFetch(`/api/inventory/requisitions/${encodeURIComponent(id)}/approve`, { method: 'PATCH' });
      const body = await readResponse(response, 'Materials could not be issued.');
      await refreshSystemData();
      notify(body.message || 'Materials issued and inventory stock updated.', { type: 'success' });
    } catch (error) {
      setErrorMessage(error.message || 'Materials could not be issued.');
    }
  };

  return (
    <ModuleLayout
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
        hasRole(['Accounting', 'Management', 'Admin', 'Dev']) && (
          <button onClick={() => setIsModalOpen(true)} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><Plus className="w-4 h-4"/> Add Stock (Auto-Expense)</button>
        )
      }
    >
      {errorMessage && <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>}
      {pendingIssuances.length > 0 && hasRole(['Inventory', 'Management', 'GM', 'Dev']) && (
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
                  <button onClick={() => handleIssueMaterials(req.id)} className="bg-slate-900 hover:bg-blue-600 text-white px-4 py-2.5 sm:py-2 rounded-lg text-xs font-bold transition w-full sm:w-auto shadow-sm">Issue Materials</button>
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
                  <td className="p-3 text-right font-mono text-slate-700 whitespace-nowrap">₦{Number(item.unit_cost || 0).toLocaleString()}</td>
                  <td className="p-3 text-center whitespace-nowrap">
                    {item.qty <= item.min_alert_qty ? <span className="px-2 py-1 bg-red-100 text-red-900 rounded text-[10px] font-bold">LOW STOCK</span> : <span className="px-2 py-1 bg-emerald-100 text-emerald-900 rounded text-[10px] font-bold">HEALTHY</span>}
                  </td>
                </>}
              </tr>
            ))}
            {filteredInventory.length === 0 && <tr><td colSpan={canViewFinancialInventory ? 6 : 3} className="p-8 text-center text-slate-600 font-medium">{inventoryRows.length === 0 ? 'No items in inventory.' : 'No items match these filters.'}</td></tr>}
          </tbody>
        </table>
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 className="font-bold text-lg mb-2 text-slate-900 border-b border-slate-200 pb-2">Procure New Stock</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <p className="text-[11px] sm:text-xs text-amber-900 font-bold mb-4 bg-amber-50 p-3 rounded-lg border border-amber-300 leading-tight">Strict Rule: You are authorized as Accounting. This action automatically posts the total cost to the Accounting Expense Ledger.</p>
            <form onSubmit={handleAddItem} className="space-y-4">
              <div><label className="text-[10px] font-bold text-slate-900 block mb-1">Item Name</label><input type="text" required placeholder="Item Name" onChange={e => setFormData({...formData, item_name: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              <div><label className="text-[10px] font-bold text-slate-900 block mb-1">Category</label><select onChange={e => setFormData({...formData, category: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold"><option>Active Equipment</option><option>Passive Fiber</option><option>Drop Cable</option><option>Accessories</option></select></div>
              <div className="grid grid-cols-2 gap-3">
                <div><label className="text-[10px] font-bold text-slate-900 block mb-1">Quantity</label><input type="number" required placeholder="Qty" onChange={e => setFormData({...formData, qty: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400 font-mono font-bold" /></div>
                <div><label className="text-[10px] font-bold text-slate-900 block mb-1">Cost/Unit (₦)</label><input type="number" required placeholder="Cost/Unit (₦)" onChange={e => setFormData({...formData, unit_cost: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400 font-mono font-bold" /></div>
              </div>
              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" onClick={() => setIsModalOpen(false)} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                <button type="submit" className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition">Add & Post Expense</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </ModuleLayout>
  );
}