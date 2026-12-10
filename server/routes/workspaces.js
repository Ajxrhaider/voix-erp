/**
 * workspaces
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import express from 'express';
import db from '../db.js';
import { hasModuleAccess, hasRoleWorkspaceAccess, normalizeRoles } from '../../shared/moduleAccess.js';
import { getRoleWorkspaceBySlug } from '../../shared/roleWorkspaces.js';
import { logServerError } from '../utils/safeLogger.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import { authenticateToken } from './auth.js';

const router = express.Router();

const ACTIVE_TICKET_FILTER = "lower(trim(coalesce(status, ''))) NOT IN ('closed', 'resolved', 'converted to work order', 'cancelled', 'canceled')";
const ACTIVE_WORK_ORDER_FILTER = "lower(trim(coalesce(status, ''))) NOT IN ('fulfilled', 'closed', 'cancelled', 'canceled')";
const OPEN_PIPELINE_FILTER = "lower(trim(coalesce(stage, ''))) NOT IN ('closing/won', 'lost')";

function readMetric({ id, label, description, sql, params = [], href, format = 'number' }) {
  const row = db.prepare(sql).get(...params);
  const rawValue = Number(row?.value ?? 0);
  const available = Number.isFinite(rawValue);
  return {
    id,
    label,
    description,
    value: available ? rawValue : null,
    ...(!available ? { available: false } : {}),
    format,
    ...(href ? { href } : {})
  };
}

function countMetric(id, label, description, table, filter, href, metricReader = readMetric) {
  return metricReader({
    id,
    label,
    description,
    sql: `SELECT COUNT(*) AS value FROM ${table} WHERE ${filter}`,
    href
  });
}

function getRoleMetrics(role, request) {
  const businessDate = getBusinessDateIso();
  const metricReader = (query) => {
    try {
      return readMetric(query);
    } catch (error) {
      logServerError('role_workspace_metric_could_not_be_loaded', error, request);
      return {
        id: query.id,
        label: query.label,
        description: query.description,
        value: null,
        available: false,
        format: query.format || 'number',
        ...(query.href ? { href: query.href } : {})
      };
    }
  };
  const count = (...args) => countMetric(...args, metricReader);
  const activeCustomers = () => count(
    'active-customers', 'Active customers', 'Accounts currently marked Active.',
    'customers', "lower(trim(status)) = 'active'", '/customers'
  );
  const openTickets = () => count(
    'open-tickets', 'Open service tickets', 'Tickets that still need operational or customer follow-up.',
    'tickets', ACTIVE_TICKET_FILTER, '/cs'
  );
  const pendingDeployments = (href = '/deployments') => count(
    'pending-deployments', 'Pending deployments', 'Installations not yet marked Completed.',
    'deployments', "lower(trim(coalesce(status, ''))) <> 'completed'", href
  );
  const openPipelineCount = () => count(
    'open-opportunities', 'Open opportunities', 'Pipeline items that are not Won or Lost.',
    'sales_pipeline', OPEN_PIPELINE_FILTER, '/sales'
  );
  const openPipelineValue = () => metricReader({
    id: 'pipeline-value',
    label: 'Open pipeline value',
    description: 'Combined value of opportunities that are not Won or Lost.',
    sql: `SELECT COALESCE(SUM(amount), 0) AS value FROM sales_pipeline WHERE ${OPEN_PIPELINE_FILTER}`,
    href: '/sales',
    format: 'currency'
  });
  const activeWorkOrders = () => count(
    'active-work-orders', 'Active work orders', 'Work orders not yet fulfilled, closed, or cancelled.',
    'work_orders', ACTIVE_WORK_ORDER_FILTER, '/work-orders'
  );
  const lowStockItems = () => count(
    'low-stock-items', 'Low-stock items', 'Inventory items at or below their configured alert threshold.',
    'inventory', 'qty <= min_alert_qty', '/inventory'
  );
  const activeStaff = (href = '/hr') => count(
    'active-staff', 'Active staff accounts', 'Staff accounts currently enabled.',
    'users', 'is_active = 1', href
  );
  const pendingRequests = () => count(
    'pending-requisitions', 'Pending requisitions', 'Requests still waiting for an approval or fulfillment step.',
    'requisitions', "lower(trim(approval_stage)) LIKE 'pending%'", '/requisitions'
  );

  switch (role) {
    case 'GM':
    case 'Management':
    case 'Dev':
      return [
        activeCustomers(),
        openTickets(),
        pendingDeployments(),
        openPipelineValue(),
        lowStockItems()
      ];
    case 'HR':
      return [
        activeStaff(),
        metricReader({
          id: 'recent-staff',
          label: 'Staff added in 30 days',
          description: 'New staff records created during the last 30 days.',
          sql: "SELECT COUNT(*) AS value FROM users WHERE created_at >= datetime('now', '-30 days')",
          href: '/hr'
        }),
      ];
    case 'Accounting':
      return [
        metricReader({
          id: 'month-income',
          label: 'Income this month',
          description: 'Gross income recorded from the start of the current calendar month.',
          sql: "SELECT COALESCE(SUM(gross_amount), 0) AS value FROM accounting_ledger WHERE type = 'Income' AND entry_date >= ?",
          params: [`${businessDate.slice(0, 7)}-01`],
          href: '/accounting',
          format: 'currency'
        }),
        metricReader({
          id: 'overdue-invoices',
          label: 'Overdue issued invoices',
          description: 'Issued invoices with a due date before today.',
          sql: "SELECT COUNT(*) AS value FROM invoices WHERE status = 'issued' AND due_date < ?",
          params: [businessDate],
          href: '/accounting'
        }),
        lowStockItems(),
        pendingRequests()
      ];
    case 'HOD NOC':
    case 'NOC':
      return [
        openTickets(),
        pendingDeployments(),
        metricReader({
          id: 'active-teams',
          label: 'Active field teams',
          description: 'Teams currently marked active for daily operations.',
          sql: 'SELECT COUNT(*) AS value FROM daily_teams WHERE is_active = 1 AND created_date = ?',
          params: [businessDate],
          href: '/noc'
        }),
        pendingRequests()
      ];
    case 'HOD Fiber':
    case 'Fiber':
      return [
        activeWorkOrders(),
        pendingDeployments(),
        metricReader({
          id: 'recent-fiber-reports',
          label: 'Reports in the last 7 days',
          description: 'Fiber reports submitted within the last seven calendar days.',
          sql: "SELECT COUNT(*) AS value FROM fiber_splicing_reports WHERE report_date >= date(?, '-7 days')",
          params: [businessDate],
          href: '/fiber'
        }),
        pendingRequests()
      ];
    case 'Customer Service':
      return [
        openTickets(),
        activeCustomers(),
        pendingRequests()
      ];
    case 'Sales':
      return [
        openPipelineCount(),
        openPipelineValue(),
        pendingDeployments()
      ];
    case 'Inventory':
      return [
        count(
          'inventory-items', 'Tracked inventory items', 'Distinct stock items recorded in the inventory register.',
          'inventory', '1 = 1', '/inventory'
        ),
        lowStockItems(),
        pendingRequests()
      ];
    case 'Admin':
      return [
        metricReader({
          id: 'active-sessions',
          label: 'Recently active sessions',
          description: 'Unrevoked sessions with activity within the last ten minutes.',
          sql: 'SELECT COUNT(*) AS value FROM user_sessions WHERE revoked_at IS NULL AND last_activity_ms >= ?',
          params: [Date.now() - 10 * 60 * 1000],
          href: '/admin'
        }),
        lowStockItems()
      ];
    default:
      return [];
  }
}

router.get('/roles/:slug', authenticateToken, (req, res, next) => {
  const workspace = getRoleWorkspaceBySlug(req.params.slug);
  if (!workspace) return res.status(404).json({ message: 'Role overview not found.' });

  const userRoles = normalizeRoles(req.user.roles);
  if (!hasRoleWorkspaceAccess(userRoles, workspace.role)) {
    return res.status(403).json({ message: 'This role overview is not available to your account.' });
  }

  try {
    const tools = workspace.tools
      .filter((entry) => hasModuleAccess(userRoles, entry.path))
      .map((entry) => ({ ...entry }));
    const metrics = getRoleMetrics(workspace.role, req)
      .filter((entry) => !entry.href || hasModuleAccess(userRoles, entry.href));

    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({
      workspace: { ...workspace, tools },
      actualDepartment: String(req.user.department || '').trim() || 'Not assigned',
      metrics,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
