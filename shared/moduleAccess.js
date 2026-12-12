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

export function hasModuleAccess(userRoles, modulePath) {
  const allowedRoles = MODULE_ACCESS_ROLES[modulePath] || [];
  if (allowedRoles.includes('All')) return true;
  const roles = normalizeRoles(userRoles);
  return roles.some((role) => allowedRoles.includes(role) || OVERRIDE_ROLES.has(role));
}

export function hasRoleWorkspaceAccess(userRoles, targetRole) {
  if (typeof targetRole !== 'string' || !targetRole) return false;
  const roles = normalizeRoles(userRoles);
  return roles.includes(targetRole) || roles.some((role) => OVERRIDE_ROLES.has(role));
}
