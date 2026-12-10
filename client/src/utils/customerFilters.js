/**
 * customer Filters
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

export const EMPTY_CUSTOMER_FILTERS = Object.freeze({ status: '', type: '', plan: '', schedule: '', group: '', dueFrom: '', dueTo: '', minBalance: '', maxBalance: '', sort: 'name', direction: 'asc' });

function finiteNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function isoDate(value) {
  const text = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text ? null : text;
}

export function filterAndSortCustomers(customers, filters, groups = []) {
  // Include descendants so selecting a network or estate also includes its customers.
  const groupIds = new Set(filters.group && filters.group !== '__unassigned__' ? [filters.group] : []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of groups) {
      if (groupIds.has(group.parent_id) && !groupIds.has(group.id)) { groupIds.add(group.id); changed = true; }
    }
  }
  const min = finiteNumber(filters.minBalance);
  const max = finiteNumber(filters.maxBalance);
  const dateFrom = isoDate(filters.dueFrom);
  const dateTo = isoDate(filters.dueTo);
  const compareText = (a, b) => collator.compare(String(a), String(b));
  const filtered = customers.filter((customer) => {
    if (filters.status && customer.status !== filters.status) return false;
    if (filters.type && customer.customer_type !== filters.type) return false;
    if (filters.plan && customer.service_plan !== filters.plan) return false;
    if (filters.schedule && customer.payment_schedule !== filters.schedule) return false;
    if (filters.group === '__unassigned__' && customer.group_id) return false;
    if (filters.group && filters.group !== '__unassigned__' && !groupIds.has(customer.group_id)) return false;
    const date = isoDate(customer.next_due_date);
    if (dateFrom && (!date || date < dateFrom)) return false;
    if (dateTo && (!date || date > dateTo)) return false;
    const balance = finiteNumber(customer.outstanding_balance);
    if (min !== null && (balance === null || balance < min)) return false;
    if (max !== null && (balance === null || balance > max)) return false;
    return true;
  });
  const numeric = new Set(['outstanding_balance', 'amount_payable', 'amount_paid']);
  const dates = new Set(['next_due_date', 'last_payment_date']);
  const sortField = ['name', 'voix_no', 'customer_type', 'service_plan', 'group_path', 'status', 'outstanding_balance', 'amount_payable', 'amount_paid', 'next_due_date', 'last_payment_date'].includes(filters.sort) ? filters.sort : 'name';
  const direction = filters.direction === 'desc' ? -1 : 1;
  const key = (customer) => {
    const value = customer[sortField];
    if (numeric.has(sortField)) return finiteNumber(value);
    if (dates.has(sortField)) return isoDate(value);
    return value === null || value === undefined || String(value).trim() === '' ? null : String(value);
  };
  return filtered.slice().sort((a, b) => {
    const left = key(a), right = key(b);
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    const result = left === null ? 0 : numeric.has(sortField) ? left - right : compareText(left, right);
    return result * direction || compareText(a.name || '', b.name || '') || compareText(a.id || '', b.id || '');
  });
}
