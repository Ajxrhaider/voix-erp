export const MODULE_ACCESS_ROLES = {
  '/': ['All'],
  '/sales': ['Sales', 'Management', 'GM', 'Dev'],
  '/deployments': ['Sales', 'NOC', 'HOD NOC', 'Fiber', 'HOD Fiber', 'Management', 'GM', 'Dev'],
  '/customers': ['Customer Service', 'Management', 'GM', 'Accounting', 'Admin', 'Dev'],
  '/cs': ['Customer Service', 'NOC', 'HOD NOC', 'Management', 'GM', 'Dev'],
  '/noc': ['NOC', 'HOD NOC', 'HOD Fiber', 'Management', 'GM', 'Dev'],
  '/fiber': ['Fiber', 'HOD Fiber', 'NOC', 'Management', 'GM', 'Dev'],
  '/work-orders': ['Fiber', 'HOD Fiber', 'NOC', 'HOD NOC', 'Customer Service', 'Management', 'Dev'],
  '/inventory': ['Inventory', 'Accounting', 'Admin', 'Management', 'GM', 'Dev'],
  '/requisitions': [
    'GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber', 'Fiber',
    'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'
  ],
  '/accounting': ['Accounting', 'Admin', 'Management', 'GM', 'Dev'],
  '/hr': ['HR', 'Management', 'GM', 'Dev'],
  '/management': ['Management', 'GM', 'Dev'],
  '/admin': ['Admin', 'Dev', 'Management', 'GM'],
  '/profile': ['All']
};

const OVERRIDE_ROLES = new Set(['Management', 'GM', 'Dev']);

export const MODULE_NAV_ITEMS = [
  { name: 'Dashboard', path: '/' },
  { name: 'Sales Pipeline', path: '/sales' },
  { name: 'Deployments', path: '/deployments' },
  { name: 'CRM Profiles', path: '/customers' },
  { name: 'Customer Service', path: '/cs' },
  { name: 'NOC Desk', path: '/noc' },
  { name: 'Fiber Teams', path: '/fiber' },
  { name: 'Work Orders', path: '/work-orders' },
  { name: 'Inventory', path: '/inventory' },
  { name: 'Requisitions', path: '/requisitions' },
  { name: 'Accounting', path: '/accounting' },
  { name: 'HR Directory', path: '/hr' },
  { name: 'Management', path: '/management' },
  { name: 'IT Admin', path: '/admin' }
];

export function hasModuleAccess(userRoles, modulePath) {
  const allowedRoles = MODULE_ACCESS_ROLES[modulePath] || [];
  if (allowedRoles.includes('All')) return true;
  const roles = Array.isArray(userRoles) ? userRoles : [];
  return roles.some((role) => allowedRoles.includes(role) || OVERRIDE_ROLES.has(role));
}
