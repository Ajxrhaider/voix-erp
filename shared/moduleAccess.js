/**
 * module Access
 *
 * Code imported by both the browser bundle and the API, so behaviour cannot drift.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
export const MODULE_ACCESS_ROLES = {
  '/': ['All'],
  '/sales': ['Sales', 'Management', 'GM', 'Dev'],
  '/deployments': ['Sales', 'NOC', 'HOD NOC', 'Fiber', 'HOD Fiber', 'Management', 'GM', 'Dev'],
  '/customers': ['Customer Service', 'Management', 'GM', 'Accounting', 'Admin', 'Dev'],
  '/cs': ['Customer Service', 'NOC', 'HOD NOC', 'Management', 'GM', 'Dev'],
  '/noc': ['NOC', 'HOD NOC', 'HOD Fiber', 'Management', 'GM', 'Dev'],
  '/fiber': ['Fiber', 'HOD Fiber', 'NOC', 'Management', 'GM', 'Dev'],
  '/work-orders': ['Fiber', 'HOD Fiber', 'NOC', 'HOD NOC', 'Customer Service', 'Management', 'Dev'],
  // Technician scorecards: HR owns the workbook, the Team Lead and Customer Care
  // contribute ratings, and management reviews the monthly summary.
  '/fiber-kpi': ['HR', 'HOD Fiber', 'Fiber', 'NOC', 'HOD NOC', 'Management', 'GM', 'Dev'],
  // Forms A / B / D. Field teams file them, NOC and Customer Service read them so
  // they can confirm a ticket is genuinely closed, and management reviews plans.
  '/field-ops': [
    'Fiber', 'HOD Fiber', 'NOC', 'HOD NOC', 'Customer Service', 'Management', 'GM', 'Dev'
  ],
  '/inventory': ['Inventory', 'Accounting', 'Admin', 'Management', 'GM', 'Dev'],
  '/requisitions': [
    'GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber', 'Fiber',
    'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'
  ],
  '/accounting': ['Accounting', 'Admin', 'Management', 'GM', 'Dev'],
  // Service-level clock: the same people who can read the query board, plus HR
  // and management, who report on it.
  '/sla': [
    'Customer Service', 'NOC', 'HOD NOC', 'HOD Fiber', 'Management', 'GM', 'HR', 'Dev'
  ],
  '/hr': ['HR', 'Management', 'GM', 'Dev'],
  '/management': ['Management', 'GM', 'Dev'],
  '/admin': ['Admin', 'Dev', 'Management', 'GM'],
  '/profile': ['All'],
  '/notifications': ['All']
};

export const OVERRIDE_ROLES = new Set(['Management', 'GM', 'Dev']);

export const MODULE_NAV_ITEMS = [
  { name: 'Dashboard', path: '/' },
  { name: 'Notifications', path: '/notifications' },
  { name: 'Sales Pipeline', path: '/sales' },
  { name: 'Deployments', path: '/deployments' },
  { name: 'CRM Profiles', path: '/customers' },
  { name: 'Customer Service', path: '/cs' },
  { name: 'NOC Desk', path: '/noc' },
  { name: 'Fiber Teams', path: '/fiber' },
  { name: 'Work Orders', path: '/work-orders' },
  { name: 'Technician KPI', path: '/fiber-kpi' },
  { name: 'Field Forms', path: '/field-ops' },
  { name: 'Inventory', path: '/inventory' },
  { name: 'Requisitions', path: '/requisitions' },
  { name: 'Accounting', path: '/accounting' },
  { name: 'Service Levels', path: '/sla' },
  { name: 'HR Directory', path: '/hr' },
  { name: 'Management', path: '/management' },
  { name: 'IT Admin', path: '/admin' }
];

export function normalizeRoles(userRoles) {
  if (Array.isArray(userRoles)) return userRoles.filter((role) => typeof role === 'string');
  if (typeof userRoles !== 'string') return [];
  try {
    const roles = JSON.parse(userRoles);
    return Array.isArray(roles) ? roles.filter((role) => typeof role === 'string') : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Per-page grants
//
// MODULE_ACCESS_ROLES above is the *default*: it says which roles may open a
// page out of the box, and it stays the source of truth for the seeded
// configuration. Page grants are the part that an administrator edits, and they
// are deliberately additive-only.
//
// Why additive: the guarantee "a desk can always reach its own workspace" is
// what makes the rest of the permission model understandable. If grants could
// revoke, a single click on Accounting could lock the Accounting desk out of
// accounting and the only repair would be another administrator — who may be
// the person who was locked out. So a grant can open a page that the role map
// would have refused, and the "remove" action is "return this page to its
// default", which is always reachable.
//
// `'All'` pages (dashboard, profile, notifications) are not grantable: everybody
// holds them, so a checkbox for them would do nothing.
// ---------------------------------------------------------------------------

/** Pages whose access can be granted to a role or to one person. */
export function isGrantablePage(modulePath) {
  const defaultRoles = MODULE_ACCESS_ROLES[modulePath];
  if (!Array.isArray(defaultRoles)) return false;
  return !defaultRoles.includes('All');
}

/**
 * Grants, normalised into `{ roles: Set, users: Set<{ id, pages: Set }> }`.
 *
 * Accepted shapes, all of which the API can return:
 *   [{ subject_type: 'role', subject: 'Sales', page: '/accounting' }]
 *   { pageGrants: [...], userPageGrants: { 'EMP-1': ['/accounting'] } }
 *
 * Anything unrecognised is ignored rather than throwing: an access check that
 * crashes must not be the reason a page white-screens.
 */
export function normalizePageGrants(rawGrants) {
  const roleGrants = new Map();
  const userGrants = new Map();

  const addRole = (role, page) => {
    if (typeof role !== 'string' || typeof page !== 'string') return;
    if (!isGrantablePage(page)) return;
    if (!roleGrants.has(role)) roleGrants.set(role, new Set());
    roleGrants.get(role).add(page);
  };
  const addUser = (userId, page) => {
    if (typeof userId !== 'string' || typeof page !== 'string') return;
    if (!isGrantablePage(page)) return;
    if (!userGrants.has(userId)) userGrants.set(userId, new Set());
    userGrants.get(userId).add(page);
  };

  if (Array.isArray(rawGrants)) {
    for (const grant of rawGrants) {
      if (!grant || typeof grant !== 'object') continue;
      if (grant.subjectType === 'role' || grant.subject_type === 'role') {
        addRole(grant.subject, grant.page);
      } else if (grant.subjectType === 'user' || grant.subject_type === 'user') {
        addUser(grant.subject, grant.page);
      }
    }
    return { roleGrants, userGrants };
  }

  if (!rawGrants || typeof rawGrants !== 'object') return { roleGrants, userGrants };

  for (const [role, pages] of Object.entries(rawGrants.roleGrants || {})) {
    for (const page of Array.isArray(pages) ? pages : []) addRole(role, page);
  }
  for (const [userId, pages] of Object.entries(rawGrants.userPageGrants || {})) {
    for (const page of Array.isArray(pages) ? pages : []) addUser(userId, page);
  }
  return { roleGrants, userGrants };
}

// The grant list is a stable array from context state and the sidebar asks
// about every nav item on every render, so normalise each list once. Keyed by
// the array itself: a new grants payload is a new object, which is exactly the
// moment the cache should be dropped.
const normalizedGrantCache = new WeakMap();

function grantsFor(pageGrants) {
  if (!pageGrants) return null;
  if (pageGrants instanceof Map) return null;
  if (typeof pageGrants === 'object' && !Array.isArray(pageGrants)
    && pageGrants.roleGrants instanceof Map && pageGrants.userGrants instanceof Map) {
    return pageGrants;
  }
  if (typeof pageGrants === 'object') {
    const cached = normalizedGrantCache.get(pageGrants);
    if (cached && cached.source === pageGrants) return cached.value;
    const value = normalizePageGrants(pageGrants);
    normalizedGrantCache.set(pageGrants, { source: pageGrants, value });
    return value;
  }
  return null;
}

/**
 * The one place access is decided. Both the browser route guard and the API
 * gate call this, so a page a person can open is a page whose data they can
 * load — the two cannot disagree.
 *
 * `pageGrants` is optional; without it this is exactly the behaviour the app
 * had before page grants existed, which keeps every existing session working
 * while the grants load.
 */
/**
 * Access that comes *only* from a grant — the default role map and the
 * management override are ignored.
 *
 * The API needs this distinction. A route's `requireRoles` list is often
 * narrower than "whoever can open the page": `/api/tickets` deliberately refuses
 * Admin and Sales even though they can open the Customer Service page, because
 * the ticket list is not theirs to enumerate. Admitting anything the page check
 * likes would quietly overrule every one of those decisions. So a shared page
 * admits reads only when somebody actually shared it.
 */
export function hasGrantedPageAccess(userRoles, modulePath, pageGrants, userId = null) {
  if (typeof modulePath !== 'string' || !modulePath) return false;
  if (!isGrantablePage(modulePath)) return false;
  const grants = grantsFor(pageGrants);
  if (!grants) return false;
  if (userId && grants.userGrants.get(userId)?.has(modulePath)) return true;
  return normalizeRoles(userRoles).some((role) => grants.roleGrants.get(role)?.has(modulePath));
}

export function hasModuleAccess(userRoles, modulePath, pageGrants = null, userId = null) {
  if (typeof modulePath !== 'string' || !modulePath) return false;
  const allowedRoles = MODULE_ACCESS_ROLES[modulePath] || [];
  if (allowedRoles.includes('All')) return true;

  const roles = normalizeRoles(userRoles);
  if (roles.some((role) => OVERRIDE_ROLES.has(role))) return true;

  // A direct grant belongs to one account, so it survives a role change — the
  // point of granting a page to a person rather than to their desk.
  const grants = grantsFor(pageGrants);
  if (grants && userId && grants.userGrants.get(userId)?.has(modulePath)) return true;

  if (roles.some((role) => allowedRoles.includes(role))) return true;

  if (grants && roles.some((role) => grants.roleGrants.get(role)?.has(modulePath))) return true;

  return false;
}

export function hasRoleWorkspaceAccess(userRoles, targetRole) {
  if (typeof targetRole !== 'string' || !targetRole) return false;
  const roles = normalizeRoles(userRoles);
  return roles.includes(targetRole) || roles.some((role) => OVERRIDE_ROLES.has(role));
}
