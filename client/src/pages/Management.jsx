/**
 * Management
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext, useMemo } from 'react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { BarChart3, TrendingUp, Network, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import AttentionPanel from '../components/ServiceLevels/AttentionPanel.jsx';
import { getBusinessIsoDate } from '../utils/billingDates.js';
import { formatMoney, toAmount } from '../utils/money.js';

export default function Management() {
  const { ledger, sales, deployments, customers, tickets } = useContext(AppContext);

  // The KPIs and the export share one calculation so the CSV can never disagree
  // with what management just read on screen.
  const figures = useMemo(() => {
    // Amounts arriving from imports or legacy rows may be strings; toAmount()
    // normalises them so the KPIs and export can never show "NaN".
    const income = ledger.filter(l => l.type === 'Income').reduce((sum, l) => sum + toAmount(l.gross_amount), 0);
    const expenses = ledger.filter(l => l.type === 'Expense').reduce((sum, l) => sum + toAmount(l.gross_amount), 0);
    const pipeline = sales.filter(s => s.stage !== 'Closing/Won' && s.stage !== 'Lost').reduce((sum, s) => sum + toAmount(s.amount), 0);
    const activeDeployments = deployments.filter(row => String(row.status || '').toLowerCase() !== 'completed').length;
    return { income, expenses, pipeline, activeDeployments };
  }, [ledger, sales, deployments]);

  const kpis = useMemo(() => {
    const { income, expenses, pipeline } = figures;
    const net = income - expenses;

    return [
      { title: "Gross Revenue", value: formatMoney(income, { maximumFractionDigits: 0 }), colorClass: "text-emerald-600" },
      { title: "Total OPEX / Expenses", value: formatMoney(expenses, { maximumFractionDigits: 0 }), colorClass: "text-red-600" },
      // A net loss should look like one; formatMoney puts the sign outside the
      // currency code, so "-NGN 250,000" reads correctly.
      { title: "Net Position", value: formatMoney(net, { maximumFractionDigits: 0 }), colorClass: net < 0 ? "text-red-600" : "text-slate-900" },
      { title: "Sales Pipeline Value", value: formatMoney(pipeline, { maximumFractionDigits: 0 }), colorClass: "text-amber-600" },
      { title: "Total Subscriber Base", value: customers.length, colorClass: "text-blue-600" },
      { title: "Open Deployments", value: figures.activeDeployments, colorClass: "text-slate-900" }
    ];
  }, [customers.length, figures]);

  return (
    <ModuleLayout
      print
      title="Executive Management"
      subtitle="Corporate oversight, revenue tracking, and operational health"
      icon={<BarChart3 className="w-6 h-6" />}
      kpis={kpis}
      csvExport={{
        // A one-page executive summary: every figure on screen, plus the
        // operating ratios management asks for after the meeting.
        filename: `executive-summary-${getBusinessIsoDate()}`,
        label: 'Export summary',
        rows: [{
          generated_on: getBusinessIsoDate(),
          gross_income: figures.income,
          expenses: figures.expenses,
          net_position: figures.income - figures.expenses,
          pipeline_value: figures.pipeline,
          subscribers: customers.length,
          active_deployments: figures.activeDeployments
        }],
        columns: [
          { label: 'Generated on', key: 'generated_on' },
          { label: 'Gross income (NGN)', key: 'gross_income' },
          { label: 'Expenses (NGN)', key: 'expenses' },
          { label: 'Net position (NGN)', key: 'net_position' },
          { label: 'Sales pipeline value (NGN)', key: 'pipeline_value' },
          { label: 'Subscriber base', key: 'subscribers' },
          { label: 'Open deployments', key: 'active_deployments' }
        ]
      }}
    >
      {/* The one operational figure management asks about first: are customers
          being served inside the promised window? */}
      <AttentionPanel tickets={tickets || []} className="mb-4" />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Link to="/accounting" className="bg-white p-6 rounded-xl border border-slate-200 hover:shadow-md transition group">
          <div className="bg-emerald-100 p-3 rounded-lg w-12 h-12 flex items-center justify-center mb-4 group-hover:bg-emerald-600 group-hover:text-white transition">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h3 className="font-bold text-slate-900 text-lg">Accounting Ledger</h3>
          <p className="text-sm text-slate-500 mt-1">Review FIRS 7.5% VAT, Income Day Book, and Expense reports.</p>
        </Link>

        <Link to="/sales" className="bg-white p-6 rounded-xl border border-slate-200 hover:shadow-md transition group">
          <div className="bg-amber-100 p-3 rounded-lg w-12 h-12 flex items-center justify-center mb-4 group-hover:bg-amber-600 group-hover:text-white transition">
            <TrendingUp className="w-6 h-6" />
          </div>
          <h3 className="font-bold text-slate-900 text-lg">Commercial Pipeline</h3>
          <p className="text-sm text-slate-500 mt-1">Oversee Bitrix24 deal progression and sales performance.</p>
        </Link>

        <Link to="/deployments" className="bg-white p-6 rounded-xl border border-slate-200 hover:shadow-md transition group">
          <div className="bg-blue-100 p-3 rounded-lg w-12 h-12 flex items-center justify-center mb-4 group-hover:bg-blue-600 group-hover:text-white transition">
            <Network className="w-6 h-6" />
          </div>
          <h3 className="font-bold text-slate-900 text-lg">Deployments Tracker</h3>
          <p className="text-sm text-slate-500 mt-1">Monitor live fiber installations and provisioning metrics.</p>
        </Link>
      </div>
    </ModuleLayout>
  );
}