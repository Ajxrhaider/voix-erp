/**
 * Page API map
 *
 * Code imported by both the browser bundle and the API, so behaviour cannot drift.
 *
 * One table, asked by two callers with different needs:
 *
 *   - the API guard (server/middleware/pageAccessGuard.js) needs "which page does
 *     this request read?" to decide whether a share admits it;
 *   - the admin panel needs "which pages can be shared at all?" so that it never
 *     offers a checkbox whose page would open but never load.
 *
 * Keeping them in one list is what makes those two answers agree. A page is
 * shareable exactly when something backs it here: a page whose data comes from
 * an API that is not in this table (the staff directory, for instance) is not
 * offered, because sharing it would render an empty page and blame the data.
 */
export const PAGE_API_PREFIXES = [
  { prefix: '/accounting', page: '/accounting' },
  { prefix: '/crm', page: '/customers' },
  { prefix: '/sales', page: '/sales' },
  { prefix: '/deployments', page: '/deployments' },
  { prefix: '/tickets/work-orders', page: '/work-orders' },
  { prefix: '/tickets', page: '/cs' },
  { prefix: '/teams', page: '/fiber' },
  // Requisitions and Work Orders live under the inventory router, so the
  // narrower path has to win or sharing one page would open the other.
  { prefix: '/inventory/requisitions', page: '/requisitions' },
  { prefix: '/inventory', page: '/inventory' },
  // Requisitions is the page the old frontend used; kept for completeness.
  { prefix: '/requisitions', page: '/requisitions' },
  { prefix: '/fiber-kpi', page: '/fiber-kpi' },
  { prefix: '/field-ops', page: '/field-ops' },
  { prefix: '/sla', page: '/sla' }
];

/**
 * Pages that can be shared, in navigation order, de-duplicated.
 * The first prefix that matches a path wins, so narrower entries come first.
 */
export function shareablePagePaths() {
  return [...new Set(PAGE_API_PREFIXES.map((entry) => entry.page))];
}

/** The page an API path backs, or null when it is not shareable. */
export function pageForApiPath(apiPath) {
  const path = String(apiPath || '');
  const match = PAGE_API_PREFIXES.find(({ prefix }) => path === prefix || path.startsWith(`${prefix}/`));
  return match ? match.page : null;
}
