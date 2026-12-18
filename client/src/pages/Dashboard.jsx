/**
 * Dashboard
 *
 * Landing screen for the authenticated shell: an at-a-glance slice of the work
 * queues (tickets, work orders, cash/income, deployments, inventory) plus the
 * per-role workspace bar and the service-level attention panel. Reads aggregate
 * snapshots, so numbers may be stale during refresh; the panels below show
 * per-queue detail with the exact timestamps.
 */
import React, { useCallback, useContext, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Banknote,
  CalendarDays,
  ClipboardList,
  FileSignature,
  FileText,
  Headset,
  PackageSearch,
  Server,
  Sparkles,
  TrendingUp,
  Users,
  Wrench
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppContext } from '../context/AppContext';
import RoleWorkspaceBar from '../components/RoleWorkspaceBar.jsx';
import AttentionPanel from '../components/ServiceLevels/AttentionPanel.jsx';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { MODULE_NAV_ITEMS, hasModuleAccess } from '../utils/moduleAccess.js';
import { downloadBlob } from '../utils/downloadBlob.js';
import { formatMoney } from '../utils/money.js';
import { buildPendingWork, pendingWorkTotal } from '../utils/pendingWork.js';

const isActiveTicket = (ticket) => !['closed', 'resolved', 'converted to work order'].includes(String(ticket.status || '').trim().toLowerCase());
const isActiveWorkOrder = (workOrder) => !['fulfilled', 'closed', 'cancelled', 'canceled'].includes(String(workOrder.status || '').trim().toLowerCase());

// Summary endpoints and ledger rows are external data: a missing, null or
// malformed amount must render as 0, never as "NaN" on the dashboard.
const toFiniteAmount = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
};

const MODULE_ICONS = {
  '/sales': TrendingUp,
  '/deployments': Server,
  '/customers': Users,
  '/cs': Headset,
  '/noc': Activity,
  '/fiber': Server,
  '/work-orders': Wrench,
  '/fiber-kpi': Activity,
  '/field-ops': ClipboardList,
  '/inventory': PackageSearch,
  '/requisitions': FileSignature,
  '/accounting': Banknote,
  '/hr': Users,
  '/management': TrendingUp,
  '/admin': Server
};

function MetricCard({ title, value, detail, icon: Icon, tone, href, index }) {
  const cardClass = `erp-stat-card app-stagger-item group flex min-h-36 flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm sm:min-h-40 sm:p-5 ${href ? 'cursor-pointer hover:border-voix-200 focus-visible:ring-2 focus-visible:ring-voix-500' : ''}`;
  const content = (
    <>
      <div className="flex items-start justify-between gap-3">
        <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${tone}`}>
          <Icon aria-hidden="true" className="h-[18px] w-[18px]" />
        </span>
        {href && <ArrowUpRight aria-hidden="true" className="h-4 w-4 text-slate-300 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-voix-600" />}
      </div>
      <div className="mt-4">
        <p className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-slate-500">{title}</p>
        <p className="mt-1 text-2xl font-black tracking-tight text-slate-950 sm:text-[1.75rem]">{value}</p>
        <p className="mt-1 text-xs text-slate-500">{detail}</p>
      </div>
    </>
  );

  return href
    ? <Link to={href} style={{ '--stagger-index': index }} className={cardClass}>{content}</Link>
    : <article style={{ '--stagger-index': index }} className={cardClass}>{content}</article>;
}

export default function Dashboard() {
  const {
    user,
    customers,
    customerSummary,
    sales,
    salesSummary,
    deployments,
    deploymentSummary,
    tickets,
    workOrders,
    requisitions,
    ledger,
    revenueSummary,
    authFetch,
    hasRole,
    pageGrants
  } = useContext(AppContext);
  const { notify } = useFeedback();
  const [briefDownloading, setBriefDownloading] = useState(false);

  // The operating brief is a server-rendered A4 PDF — the same numbers shown in
  // the executive snapshot, stamped with the company letterhead and the date.
  const downloadBrief = useCallback(async () => {
    if (!authFetch || briefDownloading) return;
    setBriefDownloading(true);
    try {
      const response = await authFetch('/api/dashboard/brief.pdf');
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || 'The operating brief could not be downloaded.');
      }
      const blob = await response.blob();
      // Use the server-supplied filename (business date, not the browser's
      // clock) so the download matches the stamp inside the PDF.
      const disposition = response.headers?.get?.('content-disposition') || '';
      const filenameMatch = disposition.match(/filename="?([^";]+)"?/);
      const fallbackDate = new Date().toISOString().slice(0, 10);
      downloadBlob(blob, filenameMatch ? filenameMatch[1].trim() : `operating-brief-${fallbackDate}.pdf`);
      notify('The operating brief is downloading.', { type: 'success' });
    } catch (error) {
      notify(error.message || 'The operating brief could not be downloaded.', { type: 'error' });
    } finally {
      setBriefDownloading(false);
    }
  }, [authFetch, briefDownloading, notify]);

  const kpis = {
    activeSubscribers: customerSummary
      ? toFiniteAmount(customerSummary.active_subscribers)
      : (customers || []).filter((customer) => customer.status === 'Active').length,
    openTickets: (tickets || []).filter(isActiveTicket).length,
    activeWorkOrders: (workOrders || []).filter(isActiveWorkOrder).length,
    pendingDeployments: deploymentSummary
      ? toFiniteAmount(deploymentSummary.pending_count)
      : (deployments || []).filter((deployment) => deployment.status !== 'Completed').length,
    pipelineValue: salesSummary
      ? toFiniteAmount(salesSummary.pipeline_value)
      : (sales || []).filter((sale) => sale.stage !== 'Closing/Won' && sale.stage !== 'Lost').reduce((sum, sale) => sum + toFiniteAmount(sale.amount), 0),
    grossIncome: revenueSummary
      ? toFiniteAmount(revenueSummary.gross_income_kobo) / 100
      : (ledger || []).filter((entry) => entry.type === 'Income').reduce((sum, entry) => sum + toFiniteAmount(entry.gross_amount), 0)
  };

  const isExecutive = hasRole(['GM', 'Management', 'HR', 'Accounting', 'Sales']);
  // Only roles that can open the Service Levels report get its headline strip;
  // showing a warning about a page somebody cannot open would be a dead end.
  const canSeeSla = hasModuleAccess(user?.roles, '/sla', pageGrants, user?.id);
  const canOpen = (path) => hasModuleAccess(user?.roles, path, pageGrants, user?.id);
  const currentDate = new Date().toLocaleDateString('en-NG', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  });
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const firstName = String(user?.fullname || '').trim().split(/\s+/)[0] || 'there';
  const quickLinks = MODULE_NAV_ITEMS
    .filter((item) => item.path !== '/' && hasModuleAccess(user?.roles, item.path, pageGrants, user?.id))
    .slice(0, 6);
  const activeAssignments = (workOrders || [])
    .filter((workOrder) => workOrder.status === 'Assigned' || workOrder.status === 'On Site')
    .slice(0, 4);
  // "All pending tasks on the dashboard" from the requirements checklist: one
  // role-scoped strip of everything still waiting on somebody, with a link to
  // the page where each item is acted on. Only pages the account can open are
  // offered, so the section never becomes a dead end.
  const pendingCards = buildPendingWork({
    tickets,
    workOrders,
    deployments,
    requisitions,
    canOpen
  }).filter((card) => card.count > 0);
  const pendingTotal = pendingWorkTotal(pendingCards);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6 pb-10">
      <section className="dashboard-hero relative rounded-[1.6rem] bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 p-5 text-white shadow-xl shadow-slate-900/10 sm:rounded-[1.8rem] sm:p-7 lg:p-8">
        <div className="relative z-10 flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div className="max-w-2xl">
            <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-slate-300">
              <CalendarDays aria-hidden="true" className="h-3.5 w-3.5 text-voix-300" />
              {currentDate}
            </p>
            <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl lg:text-4xl">
              {greeting}, {firstName}
              <span aria-hidden="true" className="text-voix-400">.</span>
            </h1>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-300 sm:text-base">
              Your workspace at a glance. Pick up where your team left off.
            </p>
            <ul className="mt-4 flex flex-wrap gap-2" aria-label="Your assigned roles">
              {(user?.roles || []).map((role) => (
                <li key={role} className="list-none rounded-full border border-emerald-300/20 bg-emerald-300/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-emerald-200">
                  {role}
                </li>
              ))}
            </ul>
          </div>
          <Link to="/profile" className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 self-start rounded-xl border border-white/15 bg-white/[0.07] px-4 py-2.5 text-sm font-bold text-white transition hover:border-white/25 hover:bg-white/[0.12] focus-visible:ring-2 focus-visible:ring-voix-300 lg:self-auto">
            <Sparkles aria-hidden="true" className="h-4 w-4 text-voix-300" />
            Account profile
            <ArrowUpRight aria-hidden="true" className="h-4 w-4 text-slate-400" />
          </Link>
        </div>
      </section>

      <RoleWorkspaceBar />

      {canSeeSla && <AttentionPanel tickets={tickets || []} />}

      {pendingCards.length > 0 && (
        <section aria-labelledby="pending-work-title" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2 px-1">
            <div>
              <h2 id="pending-work-title" className="text-base font-extrabold tracking-tight text-slate-950">Pending work</h2>
              <p className="mt-0.5 text-xs text-slate-500">Everything still waiting on a person, scoped to the pages you can open</p>
            </div>
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[10px] font-bold text-amber-900">
              {pendingTotal.toLocaleString('en-NG')} open item{pendingTotal === 1 ? '' : 's'}
            </span>
          </div>
          <div className="erp-readable-list grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {pendingCards.map((card, index) => {
              const Icon = card.href === '/deployments' ? Server
                : card.href === '/work-orders' ? Wrench
                  : card.href === '/cs' ? Headset : FileSignature;
              return (
                <Link
                  key={card.id}
                  to={card.href}
                  style={{ '--stagger-index': index }}
                  className="app-stagger-item group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md focus-visible:ring-2 focus-visible:ring-voix-500"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${card.tone}`}>
                      <Icon aria-hidden="true" className="h-4 w-4" />
                    </span>
                    <ArrowUpRight aria-hidden="true" className="h-4 w-4 text-slate-300 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-voix-600" />
                  </span>
                  <span className="mt-3 block text-2xl font-black tracking-tight text-slate-950">{card.count.toLocaleString('en-NG')}</span>
                  <span className="mt-0.5 block text-xs font-bold text-slate-700">{card.title}</span>
                  <span className="mt-1 block text-[11px] leading-snug text-slate-500">{card.detail}</span>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {isExecutive && (
        <section aria-labelledby="executive-snapshot-title" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2 px-1">
            <div>
              <h2 id="executive-snapshot-title" className="text-base font-extrabold tracking-tight text-slate-950">Executive snapshot</h2>
              <p className="mt-0.5 text-xs text-slate-500">Key numbers from the data available to your role</p>
            </div>
            <span className="flex items-center gap-2">
              <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[10px] font-bold text-slate-500">Live workspace data</span>
              <button
                type="button"
                onClick={downloadBrief}
                disabled={briefDownloading || !authFetch}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-800 transition hover:bg-slate-100 disabled:cursor-wait disabled:opacity-50"
                aria-label="Download the operating brief as a PDF"
              >
                <FileText aria-hidden="true" className="h-3.5 w-3.5 text-slate-600" />
                {briefDownloading ? 'Preparing…' : 'Download brief'}
              </button>
            </span>
          </div>
          <div className="erp-readable-list app-stagger grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Gross revenue"
              value={formatMoney(kpis.grossIncome, { maximumFractionDigits: 0 })}
              detail="Recorded income"
              icon={Banknote}
              tone="bg-emerald-50 text-emerald-700"
              href={canOpen('/accounting') ? '/accounting' : undefined}
              index={0}
            />
            <MetricCard
              title="Active subscribers"
              value={kpis.activeSubscribers.toLocaleString('en-NG')}
              detail="Current customer accounts"
              icon={Users}
              tone="bg-blue-50 text-blue-700"
              href={canOpen('/customers') ? '/customers' : undefined}
              index={1}
            />
            <MetricCard
              title="Sales pipeline"
              value={formatMoney(kpis.pipelineValue, { maximumFractionDigits: 0 })}
              detail="Open deal value"
              icon={TrendingUp}
              tone="bg-amber-50 text-amber-700"
              href={canOpen('/sales') ? '/sales' : undefined}
              index={2}
            />
            <MetricCard
              title="Pending installs"
              value={kpis.pendingDeployments.toLocaleString('en-NG')}
              detail="Awaiting completion"
              icon={Server}
              tone="bg-voix-50 text-voix-700"
              href={canOpen('/deployments') ? '/deployments' : undefined}
              index={3}
            />
          </div>
        </section>
      )}

      {hasRole(['HOD NOC', 'NOC', 'Customer Service']) && (
        <section aria-labelledby="support-snapshot-title" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <h2 id="support-snapshot-title" className="text-base font-extrabold tracking-tight text-slate-950">Network &amp; support</h2>
              <p className="mt-0.5 text-xs text-slate-500">Open service work in your operational view</p>
            </div>
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700"><Activity aria-hidden="true" className="h-4 w-4" /></span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Link to="/cs" className="group flex items-center justify-between rounded-xl border border-rose-100 bg-rose-50/60 p-4 transition hover:border-rose-200 hover:bg-rose-50 focus-visible:ring-2 focus-visible:ring-rose-500">
              <span className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white text-rose-700 shadow-sm"><Headset aria-hidden="true" className="h-4 w-4" /></span>
                <span><span className="block text-xs font-bold text-slate-600">Active queries</span><span className="mt-0.5 block text-2xl font-black tracking-tight text-slate-950">{kpis.openTickets.toLocaleString('en-NG')}</span></span>
              </span>
              <ArrowUpRight aria-hidden="true" className="h-4 w-4 text-slate-400 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-rose-700" />
            </Link>
            <Link to="/work-orders" className="group flex items-center justify-between rounded-xl border border-amber-100 bg-amber-50/60 p-4 transition hover:border-amber-200 hover:bg-amber-50 focus-visible:ring-2 focus-visible:ring-amber-500">
              <span className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white text-amber-700 shadow-sm"><Wrench aria-hidden="true" className="h-4 w-4" /></span>
                <span><span className="block text-xs font-bold text-slate-600">Field work orders</span><span className="mt-0.5 block text-2xl font-black tracking-tight text-slate-950">{kpis.activeWorkOrders.toLocaleString('en-NG')}</span></span>
              </span>
              <ArrowUpRight aria-hidden="true" className="h-4 w-4 text-slate-400 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-amber-700" />
            </Link>
          </div>
        </section>
      )}

      {hasRole(['HOD Fiber', 'Fiber']) && (
        <section aria-labelledby="field-assignments-title" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <h2 id="field-assignments-title" className="text-base font-extrabold tracking-tight text-slate-950">My field assignments</h2>
              <p className="mt-0.5 text-xs text-slate-500">Jobs currently assigned to your team</p>
            </div>
            <Link to="/work-orders" className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-bold text-voix-700 transition hover:bg-voix-50">
              All work orders <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </div>
          {activeAssignments.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-600">
              No active splicing jobs are assigned to your team right now.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {activeAssignments.map((workOrder, index) => (
                <article key={workOrder.id} style={{ '--stagger-index': index }} className="app-stagger-item flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <div className="flex min-w-0 gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-amber-700 shadow-sm"><Wrench aria-hidden="true" className="h-4 w-4" /></span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-bold text-slate-900">{workOrder.objective}</span>
                      <span className="mt-1 flex items-center gap-1 text-xs text-slate-500"><span className="truncate">{workOrder.location}</span></span>
                    </span>
                  </div>
                  <span className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-900">{workOrder.status}</span>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {quickLinks.length > 0 && (
        <section aria-labelledby="quick-access-title" className="space-y-3">
          <div className="flex items-end justify-between gap-3 px-1">
            <div>
              <h2 id="quick-access-title" className="text-base font-extrabold tracking-tight text-slate-950">Quick access</h2>
              <p className="mt-0.5 text-xs text-slate-500">Shortcuts to the modules available to you</p>
            </div>
            <span className="hidden text-xs font-semibold text-slate-400 sm:block">Role-scoped</span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {quickLinks.map((item, index) => {
              const Icon = MODULE_ICONS[item.path] || Activity;
              return (
                <Link key={item.path} to={item.path} style={{ '--stagger-index': index }} className="app-stagger-item group flex min-h-[6.5rem] flex-col justify-between rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md focus-visible:ring-2 focus-visible:ring-voix-500 sm:p-4">
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700 transition group-hover:bg-voix-50 group-hover:text-voix-700"><Icon aria-hidden="true" className="h-4 w-4" /></span>
                    <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 text-slate-300 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-voix-600" />
                  </span>
                  <span className="mt-3 text-xs font-bold leading-snug text-slate-700 group-hover:text-slate-950">{item.name}</span>
                </Link>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
