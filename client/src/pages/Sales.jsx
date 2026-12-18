/**
 * Sales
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
import { TrendingUp, Plus, MapPin, Search, X, LoaderCircle } from 'lucide-react';
import { formatMoney } from '../utils/money.js';

const SALES_STAGES = ['Lead', 'Qualification', 'Proposal', 'Negotiation', 'Closing/Won', 'Lost'];
const TERMINAL_STAGES = new Set(['Closing/Won', 'Lost']);
const NEW_DEAL_FORM = {
  customer_name: '', customer_type: 'FTTH', contact_email: '', contact_phone: '', location: '',
  survey_details: '', proposed_plan: '', amount: '', stage: 'Lead'
};

function formatNaira(value) {
  return formatMoney(value, { maximumFractionDigits: 2 });
}

export default function Sales() {
  const { sales, authFetch, refreshSystemData, hasRole } = useContext(AppContext);
  const { confirm, notify } = useFeedback();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // Escape closes the new-lead dialog unless the lead is being saved.
  const leadDialogRef = useRef(null);
  useEscapeToClose(isModalOpen, () => setIsModalOpen(false), { enabled: !isSaving, containerRef: leadDialogRef });
  const [updatingDealId, setUpdatingDealId] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [stageFilter, setStageFilter] = useState('all');
  const [formData, setFormData] = useState(NEW_DEAL_FORM);
  const dealRows = Array.isArray(sales) ? sales : [];
  const activeDeals = dealRows.filter((sale) => !TERMINAL_STAGES.has(sale.stage));
  const wonDeals = dealRows.filter((sale) => sale.stage === 'Closing/Won');
  const lostDeals = dealRows.filter((sale) => sale.stage === 'Lost');
  const pipelineValue = activeDeals.reduce((total, sale) => total + (Number(sale.amount) || 0), 0);
  const filteredDeals = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return dealRows.filter((sale) => {
      if (stageFilter !== 'all' && sale.stage !== stageFilter) return false;
      if (!query) return true;
      return [sale.id, sale.customer_name, sale.contact_phone, sale.contact_email, sale.location, sale.proposed_plan]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
    });
  }, [dealRows, searchQuery, stageFilter]);
  const hasActiveFilters = Boolean(searchQuery.trim()) || stageFilter !== 'all';
  const clearFilters = () => {
    setSearchQuery('');
    setStageFilter('all');
  };
  const kpis = [
    { title: 'Open pipeline value', value: formatNaira(pipelineValue), subtitle: 'Excludes won and lost deals', colorClass: 'text-emerald-700' },
    { title: 'Active deals', value: activeDeals.length, subtitle: 'Leads currently in progress', colorClass: 'text-blue-700' },
    { title: 'Won deals', value: wonDeals.length, subtitle: 'Provisioning is created on win', colorClass: 'text-violet-700' },
    { title: 'Lost deals', value: lostDeals.length, subtitle: 'Closed without conversion', colorClass: 'text-slate-600' }
  ];

  const handleAddDeal = async (e) => {
    e.preventDefault();
    if (isSaving) return;
    setErrorMessage('');
    setIsSaving(true);
    try {
      const response = await authFetch('/api/sales/pipeline', { method: 'POST', body: JSON.stringify(formData) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The sales lead could not be saved.');
      setIsModalOpen(false);
      setFormData(NEW_DEAL_FORM);
      await refreshSystemData();
      notify('Sales lead added to the pipeline.', { type: 'success' });
    } catch (error) {
      setErrorMessage(error.message || 'The sales lead could not be saved.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleStageChange = async (id, newStage) => {
    if (updatingDealId) return;
    setUpdatingDealId(id);
    try {
      if (newStage === 'Closing/Won') {
        const shouldCreateDeployment = await confirm({
          title: 'Mark deal as won?',
          message: 'This immediately creates a provisioning deployment for the customer.',
          confirmLabel: 'Mark as won',
          tone: 'primary'
        });
        if (!shouldCreateDeployment) return;
      }
      setErrorMessage('');
      const response = await authFetch(`/api/sales/pipeline/${encodeURIComponent(id)}/stage`, { method: 'PATCH', body: JSON.stringify({ stage: newStage }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The deal stage could not be changed.');
      await refreshSystemData();
      notify(newStage === 'Closing/Won' ? 'Deal marked won and deployment created.' : 'Deal stage updated.', { type: 'success' });
    } catch (error) {
      setErrorMessage(error.message || 'The deal stage could not be changed.');
    } finally {
      setUpdatingDealId('');
    }
  };

  return (
    <ModuleLayout
      print
      title="Sales Pipeline"
      subtitle="Track leads, surveys, and closed CRM deals"
      icon={<TrendingUp className="w-6 h-6" />}
      csvExport={{
        filename: 'sales-pipeline',
        rows: filteredDeals,
        columns: [
          { label: 'Deal ID', key: 'id' },
          { label: 'Customer', key: 'customer_name' },
          { label: 'Customer type', key: 'customer_type' },
          { label: 'Phone', key: 'contact_phone' },
          { label: 'Email', key: 'contact_email' },
          { label: 'Location', key: 'location' },
          { label: 'Plan', key: 'proposed_plan' },
          { label: 'Value (NGN)', key: 'amount' },
          { label: 'Stage', key: 'stage' }
        ]
      }}
      headerActions={hasRole(['Sales', 'Management', 'GM', 'Dev']) && (
        <button type="button" onClick={() => { setErrorMessage(''); setIsModalOpen(true); }} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm transition"><Plus className="w-4 h-4"/> Log New Deal</button>
      )}
      kpis={kpis}
      filterBar={(
        <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-end">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search sales pipeline</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              aria-label="Search sales pipeline"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search customer, deal ID, location, or plan"
              className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            />
          </label>
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-end lg:w-auto">
            <label className="min-w-0 flex-1 sm:min-w-48">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Stage</span>
              <select
                aria-label="Filter by sales stage"
                value={stageFilter}
                onChange={(event) => setStageFilter(event.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
              >
                <option value="all">All stages</option>
                {SALES_STAGES.map((stage) => <option key={stage} value={stage}>{stage}</option>)}
              </select>
            </label>
            <button
              type="button"
              onClick={clearFilters}
              disabled={!hasActiveFilters}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X aria-hidden="true" className="h-4 w-4" />
              Clear filters
            </button>
          </div>
          <p className="shrink-0 text-xs font-semibold text-slate-600" role="status" aria-live="polite">
            Showing {filteredDeals.length} of {dealRows.length} deals
          </p>
        </div>
      )}
    >
      {errorMessage && !isModalOpen && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{errorMessage}</div>}

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-x-auto custom-scrollbar w-full">
        <table className="erp-readable-table w-full text-left text-sm min-w-[900px]">
          <thead className="bg-slate-50 border-b border-slate-200">
            <tr>
              <th className="p-3 text-slate-900 font-bold">Deal ID</th>
              <th className="p-3 text-slate-900 font-bold">Customer & Contact</th>
              <th className="p-3 text-slate-900 font-bold">Location</th>
              <th className="p-3 text-slate-900 font-bold">Plan & Value</th>
              <th className="p-3 text-slate-900 font-bold">Current Stage</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredDeals.map(sale => (
              <tr key={sale.id} className="hover:bg-slate-50 transition">
                <td className="p-3 font-mono font-bold text-slate-600 whitespace-nowrap">{sale.id}</td>
                <td className="p-3">
                  <p className="font-bold text-slate-900">{sale.customer_name || 'Unknown Client'}</p>
                  <p className="text-[10px] sm:text-xs text-slate-700">{[sale.contact_phone, sale.contact_email].filter(Boolean).join(' • ') || 'No contact details'}</p>
                </td>
                <td className="p-3 text-xs text-slate-800 flex items-center gap-1 mt-2 sm:mt-0"><MapPin className="w-3 h-3 text-slate-500"/> {sale.location}</td>
                <td className="p-3">
                  <p className="font-bold text-emerald-700 whitespace-nowrap">{formatMoney(sale.amount, { maximumFractionDigits: 0 })}</p>
                  <p className="text-[10px] sm:text-xs text-slate-700">{sale.customer_type || 'FTTH'} · {sale.proposed_plan}</p>
                </td>
                <td className="p-3">
                  <select
                    aria-label={`Change stage for ${sale.customer_name || sale.id}`}
                    value={sale.stage} 
                    disabled={Boolean(updatingDealId) || sale.stage === 'Closing/Won' || sale.stage === 'Lost'}
                    aria-busy={updatingDealId === sale.id}
                    onChange={(e) => handleStageChange(sale.id, e.target.value)} 
                    className="w-full border border-slate-300 p-1.5 sm:p-1 rounded text-xs font-bold bg-white text-slate-900 cursor-pointer disabled:bg-slate-100 disabled:text-slate-500"
                  >
                    {SALES_STAGES.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </td>
              </tr>
            ))}
            {filteredDeals.length === 0 && (
              <tr>
                <td colSpan="5" className="p-8 text-center text-slate-600 font-medium">
                  {dealRows.length === 0
                    ? 'No sales leads have been added yet.'
                    : 'No deals match the current search or stage filter.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={leadDialogRef} role="dialog" aria-modal="true" aria-labelledby="sales-lead-dialog-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-2xl max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="sales-lead-dialog-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Register Sales Lead</h3>
            {errorMessage && <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{errorMessage}</div>}
            <form onSubmit={handleAddDeal} aria-busy={isSaving} className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
              <div className="sm:col-span-2">
                <label htmlFor="sales-customer-name" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Customer / Enterprise Name</label>
                <input id="sales-customer-name" type="text" required maxLength={160} value={formData.customer_name} placeholder="Customer Name" onChange={e => setFormData({...formData, customer_name: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" />
              </div>
              <div>
                <label htmlFor="sales-customer-type" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Customer Type</label>
                <select id="sales-customer-type" value={formData.customer_type} onChange={e => setFormData({ ...formData, customer_type: e.target.value })} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 font-bold"><option value="FTTH">FTTH</option><option value="Enterprise">Enterprise</option></select>
              </div>
              
              <div>
                <label htmlFor="sales-contact-phone" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Contact Phone</label>
                <input id="sales-contact-phone" type="tel" required maxLength={64} autoComplete="tel" value={formData.contact_phone} placeholder="Phone Number" onChange={e => setFormData({...formData, contact_phone: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" />
              </div>
              <div>
                <label htmlFor="sales-contact-email" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Contact Email</label>
                <input id="sales-contact-email" type="email" maxLength={254} autoComplete="email" value={formData.contact_email} placeholder="Email Address" onChange={e => setFormData({...formData, contact_email: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" />
              </div>
              
              <div className="sm:col-span-2">
                <label htmlFor="sales-location" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Exact Location / Address</label>
                <input id="sales-location" type="text" required maxLength={240} value={formData.location} placeholder="Location" onChange={e => setFormData({...formData, location: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" />
              </div>
              
              <div className="sm:col-span-2">
                <label htmlFor="sales-survey-details" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Survey Details</label>
                <textarea id="sales-survey-details" maxLength={2000} value={formData.survey_details} placeholder="Optical Survey notes, LOS feasibility..." onChange={e => setFormData({...formData, survey_details: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-white text-slate-900 placeholder-slate-400 h-20" />
              </div>
              
              <div>
                <label htmlFor="sales-proposed-plan" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Proposed Plan</label>
                <input id="sales-proposed-plan" type="text" required maxLength={120} value={formData.proposed_plan} placeholder="e.g. 100Mbps Dedicated" onChange={e => setFormData({...formData, proposed_plan: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" />
              </div>
              <div>
                <label htmlFor="sales-amount" className="text-[10px] sm:text-xs font-bold text-slate-900 block mb-1">Deployment amount / initial payment (NGN)</label>
                <input id="sales-amount" type="number" min="0.01" max="1000000000000" step="0.01" required value={formData.amount} placeholder="Initial deployment amount" onChange={e => setFormData({...formData, amount: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400 font-mono font-bold" />
              </div>

              <div className="sm:col-span-2 flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" disabled={isSaving} onClick={() => setIsModalOpen(false)} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                <button type="submit" disabled={isSaving} className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition inline-flex items-center justify-center disabled:cursor-not-allowed disabled:opacity-60">
                  {isSaving && <LoaderCircle aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />}
                  {isSaving ? 'Adding lead…' : 'Add to Pipeline'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </ModuleLayout>
  );
}