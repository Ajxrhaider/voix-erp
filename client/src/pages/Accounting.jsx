/**
 * Accounting
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useState, useContext, useMemo, useEffect, useRef } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import InvoiceGenerator from '../components/Accounting/InvoiceGenerator';
import AuditEventsPanel from '../components/Accounting/AuditEventsPanel.jsx';
import FinanceTrendChart from '../components/Accounting/FinanceTrendChart.jsx';
import FinancialStatements from '../components/Accounting/FinancialStatements.jsx';
import AccountingRequisitionQueue from '../components/Accounting/AccountingRequisitionQueue.jsx';
import ExpenseEntryModal from '../components/Accounting/ExpenseEntryModal.jsx';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import * as XLSX from 'xlsx';
import { Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { addMonthsClamped, getBusinessIsoDate } from '../utils/billingDates.js';
import { formatKoboAmount, formatMoney, toAmount } from '../utils/money.js';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';

const INCOME_CATEGORIES = [
  "Monthly Bandwidth Subscription",
  "Installation & Setup Fee",
  "Equipment & Router Sales",
  "Dark Fiber Lease",
  "IP Transit & Dedicated Bandwidth",
  "Technical Support & SLA Contract",
  "Miscellaneous Income"
];

const RECEIVABLE_BUCKET_LABELS = {
  current: 'Current',
  '1_30': '1–30 days',
  '31_60': '31–60 days',
  '61_90': '61–90 days',
  '90_plus': '90+ days'
};

export default function Accounting() {
  const { ledger, authFetch, refreshSystemData, user, hasRole, hasAssignedRole } = useContext(AppContext);
  const { notify } = useFeedback();

  const [activeTab, setActiveTab] = useState('excel-grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [customerTypeFilter, setCustomerTypeFilter] = useState('ALL');
  const [vatFilter, setVatFilter] = useState('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  // Expense vouchers use their own modal so the income form stays focused.
  const [isExpenseModalOpen, setIsExpenseModalOpen] = useState(false);
  const [isSavingIncome, setIsSavingIncome] = useState(false);
  const incomeSubmissionInFlight = useRef(false);
  const [agingReport, setAgingReport] = useState(null);
  const [agingLoading, setAgingLoading] = useState(false);
  const [agingError, setAgingError] = useState('');
  const [agingRefreshKey, setAgingRefreshKey] = useState(0);
  const [receiptDownloadingId, setReceiptDownloadingId] = useState(null);
  const [receiptError, setReceiptError] = useState('');
  // Statement downloads are tracked separately from receipts so two buttons in
  // the same table cannot share a spinner and lie about what is in flight.
  const [statementDownloadingId, setStatementDownloadingId] = useState(null);
  const [statementError, setStatementError] = useState('');
  const canViewFinancialReports = hasRole(['Accounting', 'Management', 'GM', 'Dev']);
  const canExportFinancialRecords = hasRole(['Accounting', 'Management', 'GM', 'Dev']);
  // Escape closes the income dialog unless a save is in flight.
  const incomeDialogRef = useRef(null);
  useEscapeToClose(isModalOpen, () => setIsModalOpen(false), { enabled: !isSavingIncome, containerRef: incomeDialogRef });
  const canDownloadReceipts = hasRole(['Accounting', 'Customer Service', 'Admin', 'Management', 'GM', 'Dev']);

  // The aged-receivables fetch aborts when the tab is left or refreshed, so a
  // slow response can never overwrite a newer report or an error state.
  useEffect(() => {
    if (activeTab !== 'aging' || !canViewFinancialReports) return undefined;
    const controller = new AbortController();
    let current = true;
    setAgingLoading(true);
    setAgingError('');
    authFetch('/api/accounting/receivables/aging', { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Aged receivables could not be loaded.');
        if (current) setAgingReport(data);
      })
      .catch((error) => {
        // A cancelled request is not a failure the operator needs to see.
        if (current && !controller.signal.aborted) setAgingError(error.message || 'Aged receivables could not be loaded.');
      })
      .finally(() => { if (current) setAgingLoading(false); });
    return () => { current = false; controller.abort(); };
  }, [activeTab, agingRefreshKey, authFetch, canViewFinancialReports]);

  const incomeRecords = useMemo(() => {
    return ledger.filter(l => l.type === 'Income');
  }, [ledger]);

  const availableMonths = useMemo(() => {
    const months = new Set(incomeRecords.map(r => r.entry_date ? r.entry_date.substring(0, 7) : ''));
    const filtered = Array.from(months).filter(Boolean).sort().reverse();
    return filtered.length > 0 ? filtered : [getBusinessIsoDate().slice(0, 7)];
  }, [incomeRecords]);

  const [selectedMonth, setSelectedMonth] = useState(() => availableMonths[0] || '2026-08');

  useEffect(() => {
    if (!availableMonths.includes(selectedMonth) && availableMonths.length > 0) {
      setSelectedMonth(availableMonths[0]);
    }
  }, [availableMonths]);

  const [formData, setFormData] = useState({
    date: getBusinessIsoDate(),
    invNo: `INV-VN-${new Date().getFullYear()}-${String(incomeRecords.length + 101).padStart(3, '0')}`,
    customerName: '',
    customerType: 'FTTH',
    category: 'Monthly Bandwidth Subscription',
    description: '',
    grossAmount: '',
    isVatExempt: false,
    vatCalculationType: 'INCLUSIVE',
    paymentMode: 'Bank Transfer',
    durationMonths: 1,
    customMonths: '',
    nextDueDate: '',
    receivedBy: user?.fullname || 'Finance Desk'
  });

  const calculatedDueDate = useMemo(() => {
    if (!formData.date || formData.durationMonths === 0) return '-';
    const monthsToAdd = formData.durationMonths === -1
      ? Number(formData.customMonths)
      : formData.durationMonths;
    if (!Number.isSafeInteger(monthsToAdd) || monthsToAdd <= 0 || monthsToAdd > 120) return '-';
    return addMonthsClamped(formData.date, monthsToAdd) || '-';
  }, [formData.date, formData.durationMonths, formData.customMonths]);

  const calculatedTax = useMemo(() => {
    const gross = parseFloat(formData.grossAmount) || 0;
    if (gross <= 0) return { gross: 0, vat: 0, net: 0 };
    if (formData.isVatExempt) return { gross, vat: 0, net: gross };

    if (formData.vatCalculationType === 'INCLUSIVE') {
      const net = gross / 1.075;
      const vat = gross - net;
      return { gross, vat, net };
    } else {
      const vat = gross * 0.075;
      const totalGross = gross + vat;
      return { gross: totalGross, vat, net: gross };
    }
  }, [formData.grossAmount, formData.isVatExempt, formData.vatCalculationType]);

  const handleAddIncome = async (e) => {
    e.preventDefault();
    if (incomeSubmissionInFlight.current) return;

    const rawAmount = Number(formData.grossAmount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      notify('Enter a valid income amount greater than zero.', { type: 'error' });
      return;
    }

    const customMonths = Number(formData.customMonths);
    if (formData.durationMonths === -1
      && (!Number.isSafeInteger(customMonths) || customMonths < 1 || customMonths > 120)) {
      notify('Custom subscription duration must be a whole number from 1 to 120 months.', { type: 'error' });
      return;
    }
    const monthsNum = formData.durationMonths === -1 ? customMonths : formData.durationMonths;
    const nextDue = monthsNum > 0
      ? (formData.durationMonths === -1 ? calculatedDueDate : formData.nextDueDate || calculatedDueDate)
      : '-';

    const payload = {
      entry_date: formData.date,
      inv_no: formData.invNo,
      customer_name: formData.customerName,
      customer_type: formData.customerType,
      type: 'Income',
      category: formData.category,
      description: formData.description,
      gross_amount: calculatedTax.gross,
      is_vat_exempt: formData.isVatExempt ? 1 : 0,
      vat_rate: formData.isVatExempt ? 0 : 7.5,
      vat_amount: calculatedTax.vat,
      net_amount: calculatedTax.net,
      payment_mode: formData.paymentMode,
      duration_months: monthsNum,
      next_due_date: nextDue,
      received_by: formData.receivedBy
    };

    incomeSubmissionInFlight.current = true;
    setIsSavingIncome(true);
    try {
      const response = await authFetch('/api/accounting/ledger', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Income entry could not be saved.');

      setIsModalOpen(false);
      try {
        await refreshSystemData();
        notify('Income entry saved to the ledger.', { type: 'success' });
      } catch (error) {
        const detail = error?.message ? ` ${error.message}` : '';
        notify(`Income entry was saved, but the ledger could not be refreshed.${detail} Refresh the page to confirm it appears.`, { type: 'error' });
      }
    } catch (error) {
      notify(error.message || 'Income entry could not be saved.', { type: 'error' });
    } finally {
      incomeSubmissionInFlight.current = false;
      setIsSavingIncome(false);
    }
  };

  const filteredRecords = useMemo(() => {
    return incomeRecords.filter(r => {
      const matchesSearch =
        (r.customer_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (r.inv_no || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (r.description || '').toLowerCase().includes(searchQuery.toLowerCase());

      const matchesType = customerTypeFilter === 'ALL' || r.customer_type === customerTypeFilter;
      const matchesVat = vatFilter === 'ALL' || (vatFilter === 'EXEMPT' && r.is_vat_exempt) || (vatFilter === 'APPLICABLE' && !r.is_vat_exempt);
      const matchesStart = !startDate || r.entry_date >= startDate;
      const matchesEnd = !endDate || r.entry_date <= endDate;

      return matchesSearch && matchesType && matchesVat && matchesStart && matchesEnd;
    });
  }, [incomeRecords, searchQuery, customerTypeFilter, vatFilter, startDate, endDate]);

  const totals = useMemo(() => {
    // toAmount() coerces legacy/imported strings ("12,500.50") and drops
    // null/undefined/malformed cells to 0, so a single bad row can never turn
    // the totals row into "NaN".
    return filteredRecords.reduce((acc, r) => {
      acc.gross += toAmount(r.gross_amount);
      acc.vat += toAmount(r.vat_amount);
      acc.net += toAmount(r.net_amount);
      if (r.customer_type === 'FTTH') acc.ftthCount++;
      if (r.customer_type === 'Enterprise') acc.enterpriseCount++;
      return acc;
    }, { gross: 0, vat: 0, net: 0, ftthCount: 0, enterpriseCount: 0 });
  }, [filteredRecords]);

  const monthlyRecords = useMemo(() => {
    return incomeRecords.filter(r => r.entry_date && r.entry_date.startsWith(selectedMonth));
  }, [incomeRecords, selectedMonth]);

  const monthlySummaryData = useMemo(() => {
    const totalGross = monthlyRecords.reduce((s, r) => s + toAmount(r.gross_amount), 0);
    const totalVat = monthlyRecords.reduce((s, r) => s + toAmount(r.vat_amount), 0);
    const totalNet = monthlyRecords.reduce((s, r) => s + toAmount(r.net_amount), 0);

    const categoryBreakdown = INCOME_CATEGORIES.map((cat, idx) => {
      const catRecs = monthlyRecords.filter(r => r.category === cat);
      const gross = catRecs.reduce((s, r) => s + toAmount(r.gross_amount), 0);
      const vat = catRecs.reduce((s, r) => s + toAmount(r.vat_amount), 0);
      const net = catRecs.reduce((s, r) => s + toAmount(r.net_amount), 0);
      const percentage = totalGross > 0 ? ((gross / totalGross) * 100).toFixed(1) : "0.0";

      return { id: idx + 1, category: cat, count: catRecs.length, gross, vat, net, percentage: parseFloat(percentage) };
    });

    return { totalGross, totalVat, totalNet, categoryBreakdown };
  }, [monthlyRecords]);

  const dueRegisterRecords = useMemo(() => {
    const todayStr = getBusinessIsoDate();
    return incomeRecords
      .filter(r => r.next_due_date && r.next_due_date !== '-')
      .map(r => {
        const due = new Date(r.next_due_date);
        const today = new Date(todayStr);
        const diffDays = Math.ceil((due - today) / (1000 * 60 * 60 * 24));

        let status = "ACTIVE";
        let badgeClass = "bg-emerald-100 text-emerald-800 border-emerald-300";
        if (diffDays < 0) {
          status = "OVERDUE";
          badgeClass = "bg-red-100 text-red-800 border-red-300 font-bold";
        } else if (diffDays <= 7) {
          status = "DUE SOON";
          badgeClass = "bg-amber-100 text-amber-800 border-amber-300 font-bold";
        }

        return { ...r, diffDays, status, badgeClass };
      })
      .sort((a, b) => a.next_due_date.localeCompare(b.next_due_date));
  }, [incomeRecords]);

  const exportToExcel = () => {
    const detailedRows = filteredRecords.map((r, idx) => ({
      "S/N": idx + 1,
      "Payment Date": r.entry_date,
      "Invoice #": r.inv_no,
      "Customer Name": r.customer_name,
      "Customer Type": r.customer_type,
      "Income Category": r.category,
      "Description": r.description,
      "Gross receipts (NGN)": r.gross_amount,
      "VAT Status": r.is_vat_exempt ? "Exempted" : "7.5% Taxed",
      "Output VAT (NGN)": r.vat_amount,
      "Net revenue (NGN)": r.net_amount,
      "Payment Mode": r.payment_mode,
      "Next Due Date": r.next_due_date,
      "Received By": r.received_by
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detailedRows), "Income Day Book");
    XLSX.writeFile(wb, `Voix_ERP_Income_DayBook_${getBusinessIsoDate()}.xlsx`);
  };

  /**
   * Download one customer's statement of account (the document a customer asks
   * for when they dispute a balance). Read-only on the server: it posts nothing.
   */
  const downloadStatement = async (customer) => {
    setStatementDownloadingId(customer.customer_id);
    setStatementError('');
    try {
      const response = await authFetch(`/api/accounting/receivables/${encodeURIComponent(customer.customer_id)}/statement.pdf`);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.message || 'Statement could not be generated.');
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `statement-${String(customer.voix_no || customer.customer_id).replace(/[^A-Za-z0-9-]/g, '')}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      setStatementError(error.message || 'Statement could not be generated.');
    } finally {
      setStatementDownloadingId(null);
    }
  };

  const downloadReceipt = async (entry) => {
    setReceiptDownloadingId(entry.id);
    setReceiptError('');
    try {
      const response = await authFetch(`/api/accounting/ledger/${encodeURIComponent(entry.id)}/receipt.pdf`);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.message || 'Receipt could not be downloaded.');
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `Voix-receipt-${entry.id}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      setReceiptError(error.message || 'Receipt could not be downloaded.');
    } finally {
      setReceiptDownloadingId(null);
    }
  };

  const csvExport = useMemo(() => {
    // The statements panel owns its own export (three different tables), so the
    // page-level CSV button is not used on those tabs.
    if (!canExportFinancialRecords || ['invoices', 'audit-log', 'statements', 'requisitions'].includes(activeTab)) return null;
    if (activeTab === 'aging') {
      const customers = Array.isArray(agingReport?.customers) ? agingReport.customers : [];
      return {
        filename: `aged-receivables-${agingReport?.as_of || getBusinessIsoDate()}`,
        rows: customers,
        columns: [
          { label: 'Customer', key: 'name' },
          { label: 'Voix number', value: (customer) => customer.voix_no || customer.customer_id },
          { label: 'Phone', key: 'phone' },
          { label: 'Email', key: 'email' },
          { label: 'Next due date', key: 'next_due_date' },
          { label: 'Aging bucket', value: (customer) => RECEIVABLE_BUCKET_LABELS[customer.aging_bucket] || 'Current' },
          { label: 'Days overdue', key: 'days_overdue' },
          // The API reports kobo; the CSV must read as naira, so divide rather
          // than printing the raw integer.
          { label: 'Outstanding balance (NGN)', value: (customer) => (Number(customer.outstanding_balance || 0) / 100).toFixed(2) }
        ]
      };
    }
    if (activeTab === 'monthly') {
      return {
        filename: `monthly-income-vat-${selectedMonth}`,
        rows: monthlySummaryData.categoryBreakdown,
        columns: [
          { label: 'Income category', key: 'category' },
          { label: 'Payment count', key: 'count' },
          { label: 'Gross total (NGN)', key: 'gross' },
          { label: 'Output VAT (NGN)', key: 'vat' },
          { label: 'Net income (NGN)', key: 'net' },
          { label: 'Revenue share (%)', key: 'percentage' }
        ]
      };
    }
    if (activeTab === 'due-register') {
      return {
        filename: 'subscription-renewal-register',
        rows: dueRegisterRecords,
        columns: [
          { label: 'Customer', key: 'customer_name' },
          { label: 'Customer type', key: 'customer_type' },
          { label: 'Invoice', key: 'inv_no' },
          { label: 'Description', key: 'description' },
          { label: 'Next due date', key: 'next_due_date' },
          { label: 'Renewal status', key: 'status' },
          { label: 'Days until due', key: 'diffDays' },
          { label: 'Last gross payment (NGN)', key: 'gross_amount' }
        ]
      };
    }
    return {
      filename: 'income-day-book',
      rows: filteredRecords,
      columns: [
        { label: 'Payment date', key: 'entry_date' },
        { label: 'Invoice', key: 'inv_no' },
        { label: 'Customer', key: 'customer_name' },
        { label: 'Customer type', key: 'customer_type' },
        { label: 'Income category', key: 'category' },
        { label: 'Description', key: 'description' },
        { label: 'Gross receipts (NGN)', key: 'gross_amount' },
        { label: 'VAT status', value: (record) => record.is_vat_exempt ? 'Exempted' : '7.5% Taxed' },
        { label: 'Output VAT (NGN)', key: 'vat_amount' },
        { label: 'Net revenue (NGN)', key: 'net_amount' },
        { label: 'Payment mode', key: 'payment_mode' },
        { label: 'Next due date', key: 'next_due_date' },
        { label: 'Received by', key: 'received_by' }
      ]
    };
  }, [activeTab, agingReport, canExportFinancialRecords, dueRegisterRecords, filteredRecords, monthlySummaryData.categoryBreakdown, selectedMonth]);

  return (
    <ModuleLayout
      print
      title="Accounting & Revenue"
      subtitle="ISP Revenue Ledger • 7.5% Auto-VAT • Subscription Expirations"
      csvExport={csvExport}
      headerActions={!['invoices', 'audit-log', 'statements', 'requisitions'].includes(activeTab) && hasRole(['Accounting', 'Management', 'GM', 'Dev']) && (
        <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
          <button type="button" onClick={() => setIsModalOpen(true)} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center shadow-sm transition w-full sm:w-auto">+ Post Income Entry</button>
          <button type="button" onClick={() => setIsExpenseModalOpen(true)} className="bg-rose-700 hover:bg-rose-600 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center shadow-sm transition w-full sm:w-auto">− Post Expense</button>
          <button type="button" onClick={exportToExcel} className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2.5 sm:py-2 rounded-lg text-sm font-bold flex items-center justify-center shadow-sm transition w-full sm:w-auto">Export Excel (.xlsx)</button>
        </div>
      )}
    >
      {/* Tabs wrap instead of scrolling: a scrollable strip with no visible
          scrollbar looks like missing tabs, and the last one here is the Invoice
          Generator. Role-gated tabs simply are not rendered. */}
      <div className="bg-white p-2 rounded-xl border border-slate-200 flex flex-wrap gap-2 text-xs font-bold mb-6 w-full">
        <button type="button" onClick={() => setActiveTab('requisitions')} aria-label="Requisitions awaiting accounting" className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'requisitions' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>✍️ Requisition Approvals</button>
        <button type="button" onClick={() => setActiveTab('excel-grid')} className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'excel-grid' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>📊 Income Day Book</button>
        <button type="button" onClick={() => setActiveTab('due-register')} className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'due-register' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>⏰ Renewal Register</button>
        <button type="button" onClick={() => setActiveTab('monthly')} className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'monthly' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>📅 Monthly VAT Summary</button>
        {canViewFinancialReports && <button type="button" onClick={() => setActiveTab('trends')} className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'trends' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>📈 Growth Trends</button>}
        {canViewFinancialReports && <button type="button" onClick={() => setActiveTab('aging')} className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'aging' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>📉 Aged Receivables</button>}
        {canViewFinancialReports && <button type="button" onClick={() => setActiveTab('statements')} className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'statements' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>⚖️ Financial Statements</button>}
        {canViewFinancialReports && <button type="button" onClick={() => setActiveTab('audit-log')} className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'audit-log' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>🧾 Audit Trail</button>}
        {hasRole(['Accounting', 'Admin', 'Management', 'GM', 'Dev']) && <button type="button" onClick={() => setActiveTab('invoices')} className={`px-4 py-2.5 sm:py-2 rounded-lg whitespace-nowrap transition ${activeTab === 'invoices' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>🧾 Invoice Generator</button>}
      </div>

      {activeTab === 'requisitions' ? (
        <AccountingRequisitionQueue
          authFetch={authFetch}
          refreshSystemData={refreshSystemData}
          hasRole={hasRole}
          hasAssignedRole={hasAssignedRole}
          today={getBusinessIsoDate()}
        />
      ) : activeTab === 'statements' ? (
        <FinancialStatements authFetch={authFetch} canView={canViewFinancialReports} />
      ) : activeTab === 'audit-log' ? (
        <AuditEventsPanel authFetch={authFetch} />
      ) : activeTab === 'trends' ? (
        <FinanceTrendChart authFetch={authFetch} />
      ) : activeTab === 'invoices' ? (
        <InvoiceGenerator authFetch={authFetch} hasRole={hasRole} />
      ) : (
        <>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6 w-full">
        <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200">
          <p className="text-[11px] sm:text-xs font-bold text-slate-500 uppercase tracking-wider">Gross Revenue Received</p>
          <p className="text-xl sm:text-2xl font-bold text-slate-900 mt-1">{formatMoney(totals.gross)}</p>
        </div>
        <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200">
          <p className="text-[11px] sm:text-xs font-bold text-slate-500 uppercase tracking-wider">7.5% Output VAT Deducted</p>
          <p className="text-xl sm:text-2xl font-bold text-amber-700 mt-1">{formatMoney(totals.vat)}</p>
        </div>
        <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200">
          <p className="text-[11px] sm:text-xs font-bold text-slate-500 uppercase tracking-wider">Net Earned Revenue</p>
          <p className="text-xl sm:text-2xl font-bold text-emerald-700 mt-1">{formatMoney(totals.net)}</p>
        </div>
        <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200">
          <p className="text-[11px] sm:text-xs font-bold text-slate-500 uppercase tracking-wider">Client Ratio</p>
          <p className="text-sm font-bold text-slate-900 mt-2"><span className="text-blue-700">{totals.ftthCount} FTTH</span> / <span className="text-purple-700">{totals.enterpriseCount} Enterprise</span></p>
        </div>
      </div>

      <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 mb-6 flex flex-col lg:flex-row gap-3 items-start lg:items-center justify-between w-full">
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 w-full lg:w-auto">
          <input type="text" placeholder="Search invoice, customer..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="w-full sm:w-auto px-3 py-2 text-sm border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400" />
          <div className="flex gap-2 w-full sm:w-auto">
            <select value={customerTypeFilter} onChange={(e) => setCustomerTypeFilter(e.target.value)} className="w-full sm:w-auto px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-bold"><option value="ALL">All Types</option><option value="FTTH">FTTH (Home)</option><option value="Enterprise">Enterprise</option></select>
            <select value={vatFilter} onChange={(e) => setVatFilter(e.target.value)} className="w-full sm:w-auto px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-bold"><option value="ALL">All Tax Status</option><option value="APPLICABLE">7.5% Taxed</option><option value="EXEMPT">Tax Exempt</option></select>
          </div>
        </div>
      </div>

      {activeTab === 'excel-grid' && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden w-full">
          {receiptError && <p role="alert" className="border-b border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">{receiptError}</p>}
          <div className="overflow-x-auto custom-scrollbar w-full">
            <table className="erp-readable-table w-full text-left text-xs border-collapse font-mono min-w-[1100px]">
              <thead>
                <tr className="bg-slate-900 text-white font-sans text-[11px]">
                  <th className="p-2.5 border-r border-slate-800">Date</th><th className="p-2.5 border-r border-slate-800">Invoice #</th><th className="p-2.5 border-r border-slate-800">Customer Name</th><th className="p-2.5 text-center border-r border-slate-800">Type</th><th className="p-2.5 border-r border-slate-800">Category</th><th className="p-2.5 text-right bg-slate-800 border-r border-slate-800">Gross (NGN)</th><th className="p-2.5 text-center border-r border-slate-800">VAT Status</th><th className="p-2.5 text-right bg-amber-950/60 border-r border-slate-800">7.5% VAT (NGN)</th><th className="p-2.5 text-right bg-emerald-950/60 border-r border-slate-800">Net revenue (NGN)</th><th className="p-2.5 text-center border-r border-slate-800">Next Due</th><th className="p-2.5">Received By</th>{canDownloadReceipts && <th className="p-2.5">Receipt</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-[11px]">
                {filteredRecords.map(r => (
                  <tr key={r.id} className="hover:bg-slate-50 transition">
                    <td className="p-2.5 whitespace-nowrap text-slate-600 border-r border-slate-100">{r.entry_date}</td>
                    <td className="p-2.5 font-bold text-emerald-700 border-r border-slate-100">{r.inv_no}</td>
                    <td className="p-2.5 font-sans font-bold text-slate-900 border-r border-slate-100">{r.customer_name}</td>
                    <td className="p-2.5 text-center font-sans border-r border-slate-100"><span className={`px-2 py-0.5 rounded text-[10px] font-bold ${r.customer_type === 'FTTH' ? 'bg-blue-100 text-blue-900' : 'bg-purple-100 text-purple-900'}`}>{r.customer_type}</span></td>
                    <td className="p-2.5 font-sans text-slate-700 border-r border-slate-100">{r.category}</td>
                    <td className="p-2.5 text-right font-bold text-slate-900 bg-slate-50 border-r border-slate-100">{formatMoney(r.gross_amount)}</td>
                    <td className="p-2.5 text-center font-sans font-bold text-slate-700 border-r border-slate-100">{r.is_vat_exempt ? 'EXEMPT' : '7.5% VAT'}</td>
                    <td className="p-2.5 text-right font-bold text-amber-700 bg-amber-50/50 border-r border-slate-100">{toAmount(r.vat_amount) > 0 ? formatMoney(r.vat_amount) : '-'}</td>
                    <td className="p-2.5 text-right font-bold text-emerald-900 bg-emerald-50/50 border-r border-slate-100">{formatMoney(r.net_amount)}</td>
                    <td className="p-2.5 text-center font-bold text-slate-900 border-r border-slate-100">{r.next_due_date}</td>
                    <td className="p-2.5 font-sans text-slate-600">{r.received_by}</td>
                    {canDownloadReceipts && <td className="p-2.5">
                      <button type="button" onClick={() => downloadReceipt(r)} disabled={receiptDownloadingId === r.id} className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-1.5 font-sans text-[10px] font-bold text-voix-700 hover:bg-voix-50 disabled:opacity-50">
                        {receiptDownloadingId === r.id ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                        {receiptDownloadingId === r.id ? 'Preparing…' : 'PDF'}
                      </button>
                    </td>}
                  </tr>
                ))}
                {filteredRecords.length === 0 && <tr><td colSpan={canDownloadReceipts ? 12 : 11} className="p-8 text-center font-sans text-slate-600 font-medium">No ledger entries found.</td></tr>}
              </tbody>
              <tfoot>
                <tr className="bg-slate-900 text-white font-bold text-right text-xs">
                  <td colSpan="5" className="p-3 text-left font-sans uppercase tracking-wider">TOTAL REVENUE & VAT</td>
                  <td className="p-3 text-white bg-slate-950">{formatMoney(totals.gross)}</td>
                  <td className="border-r border-slate-800"></td>
                  <td className="p-3 text-amber-400 bg-amber-950">{formatMoney(totals.vat)}</td>
                  <td className="p-3 text-emerald-400 bg-emerald-950">{formatMoney(totals.net)}</td>
                  <td colSpan={canDownloadReceipts ? 3 : 2} className="text-left font-sans text-slate-400 text-[10px] pl-3">{filteredRecords.length} Receipts</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'due-register' && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden w-full">
          <div className="overflow-x-auto custom-scrollbar w-full">
            <table className="erp-readable-table w-full text-left text-sm border-collapse min-w-[700px]">
              <thead>
                <tr className="bg-slate-100 text-slate-800 font-bold border-b border-slate-200 text-xs">
                  <th className="p-3">Customer Name</th><th className="p-3">Type</th><th className="p-3">Particulars</th><th className="p-3 font-mono">Next Due Date</th><th className="p-3 text-center">Status</th><th className="p-3 text-right">Last Gross Paid</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {dueRegisterRecords.map(r => (
                  <tr key={r.id} className="hover:bg-slate-50 transition">
                    <td className="p-3 font-bold text-slate-900">{r.customer_name}</td>
                    <td className="p-3 font-bold text-slate-700 text-[10px] uppercase">{r.customer_type}</td>
                    <td className="p-3 text-xs text-slate-600">{r.description}</td>
                    <td className="p-3 font-mono font-bold text-slate-900 bg-slate-50">{r.next_due_date}</td>
                    <td className="p-3 text-center"><span className={`px-2 py-1 rounded-full text-[10px] font-bold border ${r.badgeClass}`}>{r.status} ({r.diffDays}d)</span></td>
                    <td className="p-3 text-right font-mono font-bold text-slate-900">{formatMoney(r.gross_amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'aging' && (
        <section className="space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-lg font-black text-slate-900">Aged receivables</h2>
              <p className="mt-1 text-xs text-slate-600">Outstanding customer balances grouped by days past the next due date.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {agingReport?.as_of && <p className="text-xs font-semibold text-slate-500">As of {agingReport.as_of}</p>}
              <button
                type="button"
                onClick={() => setAgingRefreshKey((key) => key + 1)}
                disabled={agingLoading}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
              >
                <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${agingLoading ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>
          </div>
          {agingError && (
            <div role="alert" className="flex flex-col gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-900 sm:flex-row sm:items-center sm:justify-between">
              <span>{agingError}</span>
              <button type="button" onClick={() => setAgingRefreshKey((key) => key + 1)} className="self-start rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-bold text-rose-900 hover:bg-rose-100">
                Try again
              </button>
            </div>
          )}
          {agingLoading && <p className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-500">Loading receivables report…</p>}
          {!agingLoading && !agingError && agingReport && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
                {[
                  ['Current', 'current'],
                  ['1–30 days', '1_30'],
                  ['31–60 days', '31_60'],
                  ['61–90 days', '61_90'],
                  ['90+ days', '90_plus'],
                  ['Total outstanding', 'total']
                ].map(([label, key]) => (
                  <div key={key} className={`rounded-xl border p-3 ${key === 'total' ? 'border-rose-200 bg-rose-50' : 'border-slate-200 bg-white'}`}>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</p>
                    <p className={`mt-1 text-sm font-black ${key === 'total' ? 'text-rose-800' : 'text-slate-900'}`}>{formatKoboAmount(agingReport.summary?.[key])}</p>
                  </div>
                ))}
              </div>
              {statementError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">{statementError}</p>}
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="erp-readable-table w-full min-w-[950px] text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="p-3 font-bold">Customer / Voix No.</th>
                      <th className="p-3 font-bold">Contact</th>
                      <th className="p-3 font-bold">Next due date</th>
                      <th className="p-3 font-bold">Aging bucket</th>
                      <th className="p-3 text-right font-bold">Days overdue</th>
                      <th className="p-3 text-right font-bold">Outstanding</th>
                      <th className="p-3 text-right font-bold">Statement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(agingReport.customers || []).map((customer) => (
                      <tr key={customer.customer_id} className="text-slate-700 hover:bg-slate-50">
                        <td className="p-3"><p className="font-bold text-slate-900">{customer.name}</p><p className="mt-1 font-mono text-[10px] text-slate-500">{customer.voix_no || customer.customer_id}</p></td>
                        <td className="p-3"><p>{customer.phone || '—'}</p><p className="mt-1 text-[10px] text-slate-500">{customer.email || ''}</p></td>
                        <td className="p-3 font-mono">{customer.next_due_date || '—'}</td>
                        <td className="p-3"><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${customer.aging_bucket === 'current' ? 'bg-emerald-100 text-emerald-800' : customer.aging_bucket === '90_plus' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-900'}`}>{RECEIVABLE_BUCKET_LABELS[customer.aging_bucket] || 'Current'}</span></td>
                        <td className="p-3 text-right">{Number(customer.days_overdue || 0) || '—'}</td>
                        <td className="p-3 text-right font-mono font-bold text-slate-900">
                          {formatKoboAmount(customer.outstanding_balance)}
                          {Number(customer.open_invoice_count || 0) > 0 && (
                            <p className="mt-0.5 text-[10px] font-normal text-slate-500">{customer.open_invoice_count} open invoice{Number(customer.open_invoice_count) === 1 ? '' : 's'}</p>
                          )}
                        </td>
                        <td className="p-3 text-right">
                          <button
                            type="button"
                            onClick={() => downloadStatement(customer)}
                            disabled={statementDownloadingId === customer.customer_id}
                            aria-label={`Download statement of account for ${customer.name}`}
                            title="Download the customer's statement of account as a PDF"
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[10px] font-bold text-voix-700 hover:bg-voix-50 disabled:opacity-50"
                          >
                            {statementDownloadingId === customer.customer_id
                              ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                              : <Download className="h-3.5 w-3.5" />}
                            {statementDownloadingId === customer.customer_id ? 'Preparing…' : 'PDF'}
                          </button>
                        </td>
                      </tr>
                    ))}
                    {(agingReport.customers || []).length === 0 && <tr><td colSpan="7" className="p-8 text-center text-slate-500">No outstanding customer balances.</td></tr>}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-slate-500">Accounts without a valid due date are grouped as current. Confirm balance and due-date data before collections follow-up. A statement lists the invoice, due date and days overdue per account, so a customer can reconcile it line by line; it is a statement, not a demand or a receipt.</p>
            </>
          )}
        </section>
      )}

      {activeTab === 'monthly' && (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-6 w-full overflow-hidden">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center border-b border-slate-200 pb-4 mb-6 gap-4">
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-slate-900">Monthly Income & Tax Report</h2>
              <p className="text-xs text-slate-600 mt-0.5">Selected Month: <span className="font-bold">{selectedMonth}</span></p>
            </div>
            <select value={selectedMonth} onChange={e => setSelectedMonth(e.target.value)} className="w-full sm:w-auto px-3 py-2 text-sm font-bold border border-slate-300 rounded-lg text-slate-900 bg-slate-50">
              {availableMonths.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div className="overflow-x-auto custom-scrollbar w-full">
            <table className="erp-readable-table w-full text-left text-sm border-collapse min-w-[700px]">
              <thead>
                <tr className="bg-slate-100 text-slate-800 font-bold border-y border-slate-200 text-xs">
                  <th className="p-3">Stream Category</th><th className="p-3 text-center">Count</th><th className="p-3 text-right">Gross total (NGN)</th><th className="p-3 text-right text-amber-800">7.5% VAT (NGN)</th><th className="p-3 text-right font-black">Net income (NGN)</th><th className="p-3 text-right">% Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-slate-900">
                {monthlySummaryData.categoryBreakdown.map(item => (
                  <tr key={item.id} className="hover:bg-slate-50 transition">
                    <td className="p-3 font-bold">{item.category}</td>
                    <td className="p-3 text-center font-mono text-slate-600">{item.count}</td>
                    <td className="p-3 text-right font-mono font-medium">{formatMoney(item.gross)}</td>
                    <td className="p-3 text-right font-mono font-bold text-amber-700">{formatMoney(item.vat)}</td>
                    <td className="p-3 text-right font-mono font-bold text-emerald-800">{formatMoney(item.net)}</td>
                    <td className="p-3 text-right font-mono font-bold text-slate-500">{item.percentage}%</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-900 text-white font-bold text-sm">
                  <td className="p-3 uppercase text-xs">TOTAL MONTHLY REVENUE</td>
                  <td className="p-3 text-center font-mono">{monthlyRecords.length}</td>
                  <td className="p-3 text-right font-mono">{formatMoney(monthlySummaryData.totalGross)}</td>
                  <td className="p-3 text-right font-mono text-amber-400">{formatMoney(monthlySummaryData.totalVat)}</td>
                  <td className="p-3 text-right font-mono text-emerald-400">{formatMoney(monthlySummaryData.totalNet)}</td>
                  <td className="p-3 text-right font-mono">100.0%</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {isExpenseModalOpen && (
        <ExpenseEntryModal
          authFetch={authFetch}
          approverName={user?.fullname || ''}
          onClose={() => setIsExpenseModalOpen(false)}
          onSaved={async () => {
            setIsExpenseModalOpen(false);
            try {
              await refreshSystemData();
              notify('Expense voucher posted to the ledger.', { type: 'success' });
            } catch (refreshError) {
              notify(`Expense was saved, but the ledger could not be refreshed.${refreshError?.message ? ` ${refreshError.message}` : ''} Refresh the page to confirm it appears.`, { type: 'error' });
            }
          }}
        />
      )}

      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={incomeDialogRef} role="dialog" aria-modal="true" aria-busy={isSavingIncome} aria-labelledby="income-entry-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-xl max-h-[90vh] overflow-y-auto custom-scrollbar">
            <h3 id="income-entry-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Post Income Payment Receipt</h3>
            <form onSubmit={handleAddIncome} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label htmlFor="pages-accounting-1" className="text-[10px] font-bold text-slate-900 block mb-1">Payment Date</label><input id="pages-accounting-1" type="date" required value={formData.date} onChange={e => setFormData({...formData, date: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-slate-50 text-slate-900" /></div>
                <div><label htmlFor="pages-accounting-2" className="text-[10px] font-bold text-slate-900 block mb-1">Invoice / Receipt #</label><input id="pages-accounting-2" type="text" required value={formData.invNo} onChange={e => setFormData({...formData, invNo: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono font-bold bg-slate-50 text-slate-900" /></div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2"><label htmlFor="pages-accounting-3" className="text-[10px] font-bold text-slate-900 block mb-1">Customer Name</label><input id="pages-accounting-3" type="text" required placeholder="e.g. Zenith Tech Park" value={formData.customerName} onChange={e => setFormData({...formData, customerName: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 placeholder:text-slate-400" /></div>
                <div><label htmlFor="pages-accounting-4" className="text-[10px] font-bold text-slate-900 block mb-1">Customer Type</label><select id="pages-accounting-4" value={formData.customerType} onChange={e => setFormData({...formData, customerType: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-slate-50 text-slate-900 font-bold"><option value="FTTH">FTTH (Home)</option><option value="Enterprise">Enterprise</option></select></div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label htmlFor="pages-accounting-5" className="text-[10px] font-bold text-slate-900 block mb-1">Income Stream Category</label><select id="pages-accounting-5" value={formData.category} onChange={e => setFormData({...formData, category: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-slate-50 text-slate-900 font-bold">{INCOME_CATEGORIES.map(cat => <option key={cat} value={cat}>{cat}</option>)}</select></div>
                <div><label htmlFor="pages-accounting-6" className="text-[10px] font-bold text-slate-900 block mb-1">Payment Mode</label><select id="pages-accounting-6" value={formData.paymentMode} onChange={e => setFormData({...formData, paymentMode: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-slate-50 text-slate-900 font-bold"><option value="Bank Transfer">Bank Transfer</option><option value="Card Payment">Card Payment</option><option value="Cash">Cash</option></select></div>
              </div>

              <div><label htmlFor="pages-accounting-7" className="text-[10px] font-bold text-slate-900 block mb-1">Particulars / Description</label><input id="pages-accounting-7" type="text" required placeholder="e.g. 50Mbps Dedicated Fiber Internet" value={formData.description} onChange={e => setFormData({...formData, description: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 placeholder:text-slate-400" /></div>

              <div className="bg-amber-50 border border-amber-200 p-3.5 rounded-xl space-y-3">
                <div className="flex justify-between items-center"><span className="text-xs font-bold text-amber-900">💰 7.5% Auto-VAT Calculation Engine</span><label className="flex items-center gap-1.5 cursor-pointer text-xs font-bold text-slate-800"><input type="checkbox" checked={formData.isVatExempt} onChange={e => setFormData({...formData, isVatExempt: e.target.checked})} className="w-4 h-4 rounded text-emerald-600 border-slate-400" /><span>VAT Exempt</span></label></div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div><label htmlFor="pages-accounting-8" className="text-[10px] font-bold text-slate-900 block mb-1">Gross amount (NGN)</label><input id="pages-accounting-8" type="number" required min="0.01" step="0.01" placeholder="0.00" value={formData.grossAmount} onChange={e => setFormData({...formData, grossAmount: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono font-bold bg-white text-slate-900 placeholder:text-slate-400" /></div>
                  <div><label htmlFor="pages-accounting-9" className="text-[10px] font-bold text-slate-900 block mb-1">Calculation Type</label><select id="pages-accounting-9" disabled={formData.isVatExempt} value={formData.vatCalculationType} onChange={e => setFormData({...formData, vatCalculationType: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-100 text-slate-900 font-bold"><option value="INCLUSIVE">Inclusive (7.5% Inside Total)</option><option value="EXCLUSIVE">Exclusive (+7.5% Added)</option></select></div>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-amber-200 font-mono text-xs">
                  <div className="text-slate-900 font-bold">Gross: {formatMoney(calculatedTax.gross)}</div>
                  <div className="text-amber-800 font-bold">VAT: {formatMoney(calculatedTax.vat)}</div>
                  <div className="text-emerald-800 font-bold">Net: {formatMoney(calculatedTax.net)}</div>
                </div>
              </div>

              <div className="bg-blue-50 border border-blue-200 p-3.5 rounded-xl space-y-3">
                <p className="text-xs font-bold text-blue-900">🗓️ Duration & Subscription Expiration</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="pages-accounting-10" className="text-[10px] font-bold text-slate-900 block mb-1">Duration Cycle</label>
                    <select id="pages-accounting-10" value={formData.durationMonths} onChange={e => setFormData({...formData, durationMonths: parseInt(e.target.value, 10)})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-bold"><option value={1}>1 Month (Monthly)</option><option value={3}>3 Months (Quarterly)</option><option value={6}>6 Months (Bi-Annual)</option><option value={12}>12 Months (1 Year)</option><option value={0}>One-off / Non-recurring</option><option value={-1}>Custom Months</option></select>
                  </div>
                  {formData.durationMonths === -1 ? (
                    <div><label htmlFor="pages-accounting-11" className="text-[10px] font-bold text-slate-900 block mb-1">Number of Months</label><input id="pages-accounting-11" type="number" min="1" max="120" step="1" required placeholder="e.g. 5" value={formData.customMonths} onChange={e => setFormData({...formData, customMonths: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900" /></div>
                  ) : (
                    <div><label htmlFor="pages-accounting-12" className="text-[10px] font-bold text-slate-900 block mb-1">Next Due Date (Auto)</label><input id="pages-accounting-12" type="date" value={formData.nextDueDate || calculatedDueDate} onChange={e => setFormData({...formData, nextDueDate: e.target.value})} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono font-bold bg-white text-slate-900" /></div>
                  )}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" disabled={isSavingIncome} onClick={() => setIsModalOpen(false)} className="px-4 py-2.5 sm:py-2 bg-slate-200 hover:bg-slate-300 disabled:opacity-60 text-slate-900 font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                <button type="submit" disabled={isSavingIncome} className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 disabled:cursor-wait disabled:opacity-70 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition">{isSavingIncome ? 'Saving…' : 'Post Income & VAT'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
        </>
      )}
    </ModuleLayout>
  );
}