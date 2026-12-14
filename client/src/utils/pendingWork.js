/**
 * Pending work aggregation for the dashboard.
 *
 * The requirements checklist asks for "all pending tasks on the dashboard".
 * Before this module the dashboard counted open tickets and work orders but had
 * no single place that answered "what is waiting on a person right now?" — a
 * requester had to open Requisitions, look at Deployments, then check Work
 * Orders. This module turns the role-scoped lists the client already holds into
 * one short list of pending items, each with the path where it can be acted on.
 *
 * Design notes:
 *  - Pure and framework-free so it can be unit tested in node and rendered in
 *    jsdom without a database.
 *  - Only lists the caller passed in; the page is responsible for filtering by
 *    module access, so a role never sees a link to a page it cannot open.
 *  - Terminal statuses are matched case-insensitively and trimmed, because the
 *    data arrives from imports, seed scripts and multiple routes that disagree
 *    on casing.
 */

const TERMINAL_WORK_ORDER_STATUSES = ['fulfilled', 'closed', 'completed', 'cancelled', 'canceled'];
const TERMINAL_DEPLOYMENT_STATUSES = ['completed', 'cancelled', 'canceled'];
const TERMINAL_REQUISITION_STAGES = ['completed', 'rejected'];

const normalize = (value) => String(value ?? '').trim().toLowerCase();

/** Work orders that still need field work (everything not terminal). */
export function pendingWorkOrders(workOrders) {
  return (Array.isArray(workOrders) ? workOrders : [])
    .filter((order) => order && !TERMINAL_WORK_ORDER_STATUSES.includes(normalize(order.status)));
}

/** Deployments not yet completed. */
export function pendingDeployments(deployments) {
  return (Array.isArray(deployments) ? deployments : [])
    .filter((deployment) => deployment && !TERMINAL_DEPLOYMENT_STATUSES.includes(normalize(deployment.status)));
}

/** Requisitions still waiting at an approval or fulfilment stage. */
export function pendingRequisitions(requisitions) {
  return (Array.isArray(requisitions) ? requisitions : [])
    .filter((request) => request && !TERMINAL_REQUISITION_STAGES.includes(normalize(request.approval_stage)));
}

/**
 * Build the pending-work cards for the dashboard.
 *
 * @param {object} data
 * @param {Array}  data.workOrders
 * @param {Array}  data.deployments
 * @param {Array}  data.requisitions
 * @param {Array}  data.tickets
 * @param {function(string): boolean} [data.canOpen]  Module-access check; when
 *        omitted every card is included.
 * @returns {Array<{id: string, title: string, count: number, detail: string, href: string, tone: string}>}
 */
export function buildPendingWork({ workOrders, deployments, requisitions, tickets, canOpen } = {}) {
  const allowed = typeof canOpen === 'function' ? canOpen : () => true;
  const openTickets = (Array.isArray(tickets) ? tickets : []).filter((ticket) => ticket
    && !['closed', 'resolved', 'converted to work order', 'cancelled', 'canceled'].includes(normalize(ticket.status)));

  const cards = [
    {
      id: 'pending-requisitions',
      title: 'Requisitions awaiting action',
      count: pendingRequisitions(requisitions).length,
      detail: 'Cash or materials requests not yet approved, issued or rejected.',
      href: '/requisitions',
      tone: 'bg-amber-50 text-amber-700'
    },
    {
      id: 'pending-deployments',
      title: 'Installations pending',
      count: pendingDeployments(deployments).length,
      detail: 'Deployments not yet marked completed.',
      href: '/deployments',
      tone: 'bg-voix-50 text-voix-700'
    },
    {
      id: 'pending-work-orders',
      title: 'Work orders in progress',
      count: pendingWorkOrders(workOrders).length,
      detail: 'Field assignments that are not yet fulfilled or closed.',
      href: '/work-orders',
      tone: 'bg-blue-50 text-blue-700'
    },
    {
      id: 'open-tickets',
      title: 'Open service tickets',
      count: openTickets.length,
      detail: 'Customer queries still awaiting resolution.',
      href: '/cs',
      tone: 'bg-rose-50 text-rose-700'
    }
  ];

  return cards.filter((card) => allowed(card.href));
}

/** Total number of pending items across the cards (for the section badge). */
export function pendingWorkTotal(cards) {
  return (Array.isArray(cards) ? cards : []).reduce((sum, card) => sum + (Number(card?.count) || 0), 0);
}
