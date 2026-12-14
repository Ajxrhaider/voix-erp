/**
 * Module Overview
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext, useState } from 'react';
import { ArrowRight, BookOpenText, ChevronDown, ChevronUp, CircleHelp, Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppContext } from '../../context/AppContext.jsx';
import { MODULE_NAV_ITEMS, hasModuleAccess } from '../../utils/moduleAccess.js';
import { formatKoboAmount, formatMoney } from '../../utils/money.js';

const CLOSED_TICKET_STATUSES = new Set(['closed', 'resolved', 'converted to work order', 'cancelled', 'canceled']);
const CLOSED_ORDER_STATUSES = new Set(['fulfilled', 'closed', 'cancelled', 'canceled']);

const PAGE_GUIDES = {
  '/sales': {
    area: 'Commercial · Sales pipeline',
    purpose: 'Qualify and progress opportunities with verified customer, service-plan, location, and value details.',
    focus: 'Review the next action for each open opportunity, then confirm a complete handoff when a deal is won.',
    tools: ['/deployments', '/requisitions']
  },
  '/deployments': {
    area: 'Service delivery · Provisioning',
    purpose: 'Coordinate new installations from a won sales opportunity through field completion and provisioning.',
    focus: 'Prioritize work by status, verify installation details, and keep ownership clear when a blocker is handed off.',
    tools: ['/sales', '/work-orders', '/fiber']
  },
  '/customers': {
    area: 'Customer experience · CRM',
    purpose: 'Maintain authorized customer account, service, contact, and payment-history information.',
    focus: 'Search for the right account before changing information; use profile details and consent records only for an approved purpose.',
    tools: ['/cs', '/accounting', '/deployments']
  },
  '/cs': {
    area: 'Customer experience · Support desk',
    purpose: 'Record customer queries, keep the resolution history clear, and coordinate the next responsible team.',
    focus: 'Triage new or aging requests, verify the customer context, then resolve or make a documented handoff.',
    tools: ['/customers', '/noc', '/work-orders']
  },
  '/noc': {
    area: 'Network operations · NOC',
    purpose: 'Monitor network-impacting incidents and coordinate technical triage, escalation, and dispatch.',
    focus: 'Confirm impact and priority, keep the ticket owner and status current, and follow field work through restoration.',
    tools: ['/cs', '/deployments', '/work-orders']
  },
  '/fiber': {
    area: 'Field operations · Fiber teams',
    purpose: 'Coordinate Fiber team assignments, capture field reports, and reconcile work-related materials.',
    focus: 'Review the work order and material dependencies first, then submit a complete field report for every completed task.',
    tools: ['/work-orders', '/deployments', '/inventory']
  },
  '/work-orders': {
    area: 'Field operations · Work orders',
    purpose: 'Dispatch and track operational tasks linked to a service ticket or installation.',
    focus: 'Make sure each assignment has a clear objective, location, responsible team, and a recorded completion outcome.',
    tools: ['/noc', '/fiber', '/deployments']
  },
  '/field-ops': {
    area: 'Network operations · Field forms A / B / C / D',
    purpose: 'Run the day from the four field sheets: the morning work plan (Form A), the work-order sheet the team carries (Form B), the cash and material requisition that funds the job (Form C), and the end-of-day activity return (Form D).',
    focus: 'Plan the tickets first, print the work-order sheet and the requisition for the team, then file the daily return so NOC and Customer Service can confirm closure.',
    tools: ['/work-orders', '/fiber', '/fiber-kpi', '/inventory']
  },
  '/inventory': {
    area: 'Supply chain · Inventory control',
    purpose: 'Monitor stock levels and fulfill approved material requests with traceable issue and return records.',
    focus: 'Check threshold alerts, confirm request approval and item availability, and reconcile quantities after work.',
    tools: ['/requisitions', '/accounting', '/fiber']
  },
  '/requisitions': {
    area: 'Shared services · Requisitions',
    purpose: 'Route cash and materials requests through the approval sequence assigned to each request type.',
    focus: 'Review the request purpose and supporting details, act only at your approval stage, and keep issue or rejection outcomes recorded.',
    tools: ['/inventory', '/accounting', '/hr']
  },
  '/accounting': {
    area: 'Finance · Accounting',
    purpose: 'Maintain the ledger, invoice trail, receivables, and approved financial-control workflows — including the requisition queue that only accounting can sign off.',
    focus: 'Clear the requisitions waiting on the accounting signature first, then verify supporting records before a change, reconcile customer receipts, and keep each transaction auditable.',
    tools: ['/customers', '/inventory', '/requisitions']
  },
  '/hr': {
    area: 'People & culture · Human resources',
    purpose: 'Maintain staff records and coordinate onboarding and approved role assignments.',
    focus: 'Confirm a staff change with its owner, apply the approved role, and notify the relevant manager.',
    tools: ['/requisitions', '/profile']
  },
  '/management': {
    area: 'Operations · Management',
    purpose: 'Review cross-functional operating signals and coordinate accountable follow-up across departments.',
    focus: 'Use each linked module as the source of truth, then assign an owner and a clear next step for exceptions.',
    tools: ['/sales', '/deployments', '/accounting', '/hr']
  },
  '/admin': {
    area: 'IT & systems · Administration',
    purpose: 'Use the administrative controls available to your role to support safe and auditable operation of the ERP.',
    focus: 'Verify the environment before a privileged action; use test-data tools only in explicitly enabled non-production environments.',
    tools: ['/inventory', '/accounting', '/customers']
  },
  '/profile': {
    area: 'Personal workspace · Account',
    purpose: 'Maintain your own contact details and account security settings.',
    focus: 'Keep your contact information current and use the password-change workflow if your credentials need updating.',
    tools: ['/']
  }
};

function toCount(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function isLowStock(item) {
  if (item?.is_low_stock !== undefined && item?.is_low_stock !== null) {
    return item.is_low_stock === true || toCount(item.is_low_stock) === 1;
  }
  return toCount(item?.qty) <= toCount(item?.min_alert_qty);
}

function getPageSignals(pathname, data) {
  const tickets = Array.isArray(data.tickets) ? data.tickets : [];
  const workOrders = Array.isArray(data.workOrders) ? data.workOrders : [];
  const inventory = Array.isArray(data.inventory) ? data.inventory : [];
  const requisitions = Array.isArray(data.requisitions) ? data.requisitions : [];
  const sales = Array.isArray(data.sales) ? data.sales : [];
  const deployments = Array.isArray(data.deployments) ? data.deployments : [];

  const openTickets = tickets.filter((ticket) => !CLOSED_TICKET_STATUSES.has(String(ticket.status || '').trim().toLowerCase())).length;
  const activeOrders = workOrders.filter((order) => !CLOSED_ORDER_STATUSES.has(String(order.status || '').trim().toLowerCase())).length;
  const lowStock = inventory.filter(isLowStock).length;
  const openRequests = requisitions.filter((request) => /^pending\b/i.test(String(request.approval_stage || '').trim())).length;
  const openSales = sales.filter((sale) => !['closing/won', 'lost'].includes(String(sale.stage || '').trim().toLowerCase()));
  const pendingDeployments = deployments.filter((deployment) => String(deployment.status || '').trim().toLowerCase() !== 'completed').length;

  switch (pathname) {
    case '/sales':
      return [
        { label: 'Open opportunities', value: data.salesSummary ? 'Pipeline summary' : openSales.length.toLocaleString('en-NG') },
        { label: 'Open value', value: formatMoney(data.salesSummary ? data.salesSummary.pipeline_value : openSales.reduce((sum, sale) => sum + toCount(sale.amount), 0), { maximumFractionDigits: 0 }) }
      ];
    case '/deployments':
      return [{ label: 'Pending installs', value: data.deploymentSummary ? toCount(data.deploymentSummary.pending_count).toLocaleString('en-NG') : pendingDeployments.toLocaleString('en-NG') }];
    case '/customers':
      return [{ label: 'Active accounts', value: data.customerSummary ? toCount(data.customerSummary.active_subscribers).toLocaleString('en-NG') : (data.customers || []).filter((customer) => String(customer.status || '').toLowerCase() === 'active').length.toLocaleString('en-NG') }];
    case '/cs':
    case '/noc':
      return [{ label: 'Open tickets in your view', value: openTickets.toLocaleString('en-NG') }, { label: 'Active work orders', value: activeOrders.toLocaleString('en-NG') }];
    case '/fiber':
    case '/work-orders':
      return [{ label: 'Active work orders', value: activeOrders.toLocaleString('en-NG') }, { label: 'Teams in your view', value: (data.teams || []).length.toLocaleString('en-NG') }];
    case '/inventory':
      return [{ label: 'Tracked items', value: inventory.length.toLocaleString('en-NG') }, { label: 'Low-stock alerts', value: lowStock.toLocaleString('en-NG') }];
    case '/requisitions':
      return [{ label: 'Pending requests', value: openRequests.toLocaleString('en-NG') }];
    case '/accounting':
      return data.revenueSummary
        ? [{ label: 'Recorded gross income', value: formatKoboAmount(data.revenueSummary.gross_income_kobo, { maximumFractionDigits: 0 }) }, { label: 'Ledger entries in view', value: (data.ledger || []).length.toLocaleString('en-NG') }]
        : [{ label: 'Ledger entries in view', value: (data.ledger || []).length.toLocaleString('en-NG') }];
    case '/hr':
      return [{ label: 'Staff records in view', value: (data.staff || []).length.toLocaleString('en-NG') }];
    default:
      return [];
  }
}

export default function ModuleOverview({ pathname }) {
  const data = useContext(AppContext);
  // The guide is useful context on a desktop, but on a phone it pushed the page
  // itself below the fold, so it starts collapsed on narrow viewports.
  const [expanded, setExpanded] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return !window.matchMedia('(max-width: 767px)').matches;
  });
  const guide = PAGE_GUIDES[pathname];
  if (!guide) return null;

  const tools = guide.tools
    .filter((path) => path !== pathname
      && hasModuleAccess(data.user?.roles, path, data.pageGrants, data.user?.id))
    .map((path) => ({
      path,
      name: path === '/' ? 'Dashboard' : path === '/profile' ? 'My account' : MODULE_NAV_ITEMS.find((item) => item.path === path)?.name
    }))
    .filter((tool) => tool.name)
    .slice(0, 4);
  const signals = getPageSignals(pathname, data);
  const signalsAreLoading = Boolean(data.loading || data.dataSync?.status === 'syncing');
  const signalsUnavailable = data.dataSync?.status === 'error';
  const signalValue = (signal) => signalsAreLoading
    ? 'Loading…'
    : signalsUnavailable ? 'Unavailable' : signal.value;

  return (
    <section aria-labelledby="module-overview-title" className="no-print mx-auto mb-5 w-full max-w-7xl rounded-2xl border border-voix-100 bg-gradient-to-r from-white via-white to-voix-50/70 p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-950 text-white">
            <Compass aria-hidden="true" className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-voix-700">Page guide · {guide.area}</p>
            <h2 id="module-overview-title" className="mt-0.5 text-sm font-extrabold tracking-tight text-slate-950 sm:text-base">What this workspace is for</h2>
            {/* Collapsed on a phone: one short lead line instead of a full paragraph. */}
            <p className={`mt-1 max-w-4xl text-xs leading-relaxed text-slate-600 sm:text-sm ${expanded ? '' : 'line-clamp-3 md:line-clamp-none'}`}>{guide.purpose}</p>
          </div>
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-bold text-slate-600 transition hover:bg-white hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-voix-500"
        >
          <span>{expanded ? 'Hide overview' : 'Show overview'}</span>
          {expanded ? <ChevronUp aria-hidden="true" className="h-4 w-4" /> : <ChevronDown aria-hidden="true" className="h-4 w-4" />}
        </button>
      </div>

      {expanded && (
        <div id="module-overview-details" className="mt-4 grid gap-3 border-t border-slate-200/80 pt-4 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="space-y-3">
            <p className="flex gap-2 text-xs leading-relaxed text-slate-600 sm:text-sm">
              <BookOpenText aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-voix-700" />
              <span><strong className="text-slate-800">Suggested focus:</strong> {guide.focus}</span>
            </p>
            {signals.length > 0 && (
              <ul aria-label="Role-scoped page summary" className="flex flex-wrap gap-2">
                {signals.map((signal) => (
                  <li key={signal.label} className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                    <span className="block text-[9px] font-extrabold uppercase tracking-[0.12em] text-slate-500">{signal.label}</span>
                    <span className="mt-0.5 block text-sm font-extrabold text-slate-900">{signalValue(signal)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="min-w-0 lg:max-w-sm">
            <p className="mb-2 flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.12em] text-slate-500">
              <CircleHelp aria-hidden="true" className="h-3.5 w-3.5" /> Related tools
            </p>
            {tools.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {tools.map((tool) => (
                  <Link key={tool.path} to={tool.path} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:border-voix-200 hover:text-voix-800 focus-visible:ring-2 focus-visible:ring-voix-500">
                    {tool.name}<ArrowRight aria-hidden="true" className="h-3 w-3" />
                  </Link>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No related tools are available in your current role scope.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
