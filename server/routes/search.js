/**
 * search
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import express from 'express';
import db from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { MODULE_ACCESS_ROLES, hasModuleAccess } from '../../shared/moduleAccess.js';
import { parseJsonStringArray } from '../../shared/safeJson.js';
import { logServerError } from '../utils/safeLogger.js';
import { getBusinessDateIso } from '../utils/businessDate.js';

const router = express.Router();
const SEARCH_ACCESS_ROLES = [...new Set(Object.values(MODULE_ACCESS_ROLES).flat().filter((role) => role !== 'All'))];
const RESULTS_PER_TYPE = 3;
const MAX_RESULTS = 36;

function searchPattern(query) {
  const escaped = query.toLowerCase().replace(/[!%_]/g, (character) => `!${character}`);
  return `%${escaped}%`;
}

function addResults(results, type, rows, path, getTitle, getSubtitle) {
  for (const row of rows) {
    results.push({
      id: String(row.id),
      type,
      title: String(getTitle(row) || row.id),
      subtitle: String(getSubtitle(row) || ''),
      path
    });
  }
}

function selectSearchRows(sql, pattern, matchCount = 4) {
  return db.prepare(sql).all(...Array(matchCount).fill(pattern));
}

router.get('/', authenticateToken, requireRoles(SEARCH_ACCESS_ROLES), (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (query.length < 2) return res.status(400).json({ message: 'Enter at least two characters to search.' });
  if (query.length > 80) return res.status(400).json({ message: 'Search text must be 80 characters or fewer.' });

  const pattern = searchPattern(query);
  const roles = parseJsonStringArray(req.user?.roles);
  const canOpen = (path) => hasModuleAccess(roles, path);
  const results = [];

  try {
    const ticketPath = canOpen('/cs') ? '/cs' : canOpen('/noc') ? '/noc' : null;
    if (ticketPath) {
      const rows = selectSearchRows(`
        SELECT id, external_ref, customer_name, title, query_type, location, status
        FROM tickets
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(external_ref, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(customer_name, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(title, '')) LIKE ? ESCAPE '!'
        ORDER BY created_at DESC, id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Ticket', rows, ticketPath,
        (row) => row.external_ref || row.id,
        (row) => [row.customer_name, row.query_type || row.title, row.status].filter(Boolean).join(' · '));
    }

    if (canOpen('/work-orders')) {
      const rows = selectSearchRows(`
        SELECT id, ticket_id, objective, location, status
        FROM work_orders
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(ticket_id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(objective, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(location, '')) LIKE ? ESCAPE '!'
        ORDER BY created_at DESC, id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Work order', rows, '/work-orders',
        (row) => row.id,
        (row) => [row.objective, row.location, row.status].filter(Boolean).join(' · '));
    }

    const customerPath = canOpen('/customers') ? '/customers' : roles.includes('NOC') ? '/noc' : null;
    if (customerPath) {
      const rows = selectSearchRows(`
        SELECT id, voix_no, name, service_plan, status
        FROM customers
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(voix_no, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(name, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(service_plan, '')) LIKE ? ESCAPE '!'
        ORDER BY name COLLATE NOCASE, id
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Customer', rows, customerPath,
        (row) => row.name,
        (row) => [row.voix_no, row.service_plan, row.status].filter(Boolean).join(' · '));
    }

    if (canOpen('/deployments')) {
      const rows = selectSearchRows(`
        SELECT id, external_ref, customer_name, location, plan, status
        FROM deployments
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(external_ref, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(customer_name, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(location, '')) LIKE ? ESCAPE '!'
        ORDER BY created_at DESC, id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Deployment', rows, '/deployments',
        (row) => row.external_ref || row.id,
        (row) => [row.customer_name, row.location, row.status].filter(Boolean).join(' · '));
    }

    if (canOpen('/accounting')) {
      const invoices = selectSearchRows(`
        SELECT id, invoice_number, customer_name, invoice_date, due_date, status
        FROM invoices
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(invoice_number, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(customer_name, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(status, '')) LIKE ? ESCAPE '!'
        ORDER BY invoice_date DESC, invoice_number DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Invoice', invoices, '/accounting',
        (row) => row.invoice_number || row.id,
        (row) => [row.customer_name, row.invoice_date, row.status].filter(Boolean).join(' · '));

      const ledgerEntries = selectSearchRows(`
        SELECT id, entry_date, inv_no, customer_name, type, category, description
        FROM accounting_ledger
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(inv_no, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(customer_name, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(category, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(description, '')) LIKE ? ESCAPE '!'
        ORDER BY entry_date DESC, id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern, 5);
      addResults(results, 'Ledger entry', ledgerEntries, '/accounting',
        (row) => row.inv_no || `Ledger ${row.id}`,
        (row) => [row.customer_name, row.category, row.type, row.entry_date].filter(Boolean).join(' · '));
    }

    if (canOpen('/sales')) {
      const rows = selectSearchRows(`
        SELECT id, customer_name, location, proposed_plan, stage
        FROM sales_pipeline
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(customer_name, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(location, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(proposed_plan, '')) LIKE ? ESCAPE '!'
        ORDER BY created_at DESC, id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Sales lead', rows, '/sales',
        (row) => row.customer_name,
        (row) => [row.id, row.location, row.stage].filter(Boolean).join(' · '));
    }

    if (canOpen('/inventory')) {
      const rows = selectSearchRows(`
        SELECT id, item_name, category
        FROM inventory
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(item_name, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(category, '')) LIKE ? ESCAPE '!'
        ORDER BY item_name COLLATE NOCASE, id
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern, 3);
      addResults(results, 'Inventory item', rows, '/inventory',
        (row) => row.item_name,
        (row) => [row.id, row.category].filter(Boolean).join(' · '));
    }

    if (canOpen('/requisitions')) {
      const rows = selectSearchRows(`
        SELECT id, type, purpose, approval_stage, work_order_id
        FROM requisitions
        WHERE approval_stage NOT IN ('Completed', 'Rejected')
          AND (lower(coalesce(id, '')) LIKE ? ESCAPE '!'
            OR lower(coalesce(purpose, '')) LIKE ? ESCAPE '!'
            OR lower(coalesce(work_order_id, '')) LIKE ? ESCAPE '!'
            OR lower(coalesce(type, '')) LIKE ? ESCAPE '!')
        ORDER BY created_at DESC, id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Requisition', rows, '/requisitions',
        (row) => row.id,
        (row) => [row.type, row.approval_stage, row.work_order_id].filter(Boolean).join(' · '));
    }

    const staffPath = canOpen('/hr') ? '/hr' : canOpen('/fiber') ? '/fiber' : canOpen('/noc') ? '/noc' : null;
    if (staffPath) {
      const rows = selectSearchRows(`
        SELECT id, fullname, roles, department, is_active
        FROM users
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(fullname, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(roles, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(department, '')) LIKE ? ESCAPE '!'
        ORDER BY fullname COLLATE NOCASE, id
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Staff member', rows, staffPath,
        (row) => row.fullname || row.id,
        (row) => [row.id, parseJsonStringArray(row.roles).join(', '), row.is_active ? 'Active' : 'Inactive']
          .filter(Boolean).join(' · '));
    }

    const teamPath = canOpen('/fiber') ? '/fiber' : roles.includes('HOD NOC') ? '/noc' : null;
    if (teamPath) {
      const today = getBusinessDateIso();
      const canViewTeamRoster = roles.some((role) => ['NOC', 'Fiber', 'HOD Fiber', 'Management', 'GM', 'Dev'].includes(role));
      const teamRows = canViewTeamRoster
        ? db.prepare(`
          SELECT id, name, assigned_vehicle, leader_id, member_ids
          FROM daily_teams
          WHERE created_date = ? AND is_active = 1
            AND (lower(coalesce(id, '')) LIKE ? ESCAPE '!'
              OR lower(coalesce(name, '')) LIKE ? ESCAPE '!'
              OR lower(coalesce(assigned_vehicle, '')) LIKE ? ESCAPE '!'
              OR lower(coalesce(leader_id, '')) LIKE ? ESCAPE '!'
              OR lower(coalesce(member_ids, '')) LIKE ? ESCAPE '!')
          ORDER BY name COLLATE NOCASE, id
          LIMIT ${RESULTS_PER_TYPE}
        `).all(today, pattern, pattern, pattern, pattern, pattern)
        : db.prepare(`
          SELECT id, name
          FROM daily_teams
          WHERE created_date = ? AND is_active = 1
            AND (lower(coalesce(id, '')) LIKE ? ESCAPE '!'
              OR lower(coalesce(name, '')) LIKE ? ESCAPE '!')
          ORDER BY name COLLATE NOCASE, id
          LIMIT ${RESULTS_PER_TYPE}
        `).all(today, pattern, pattern);
      addResults(results, 'Field team', teamRows, teamPath,
        (row) => row.name,
        (row) => canViewTeamRoster ? [row.id, row.assigned_vehicle].filter(Boolean).join(' · ') : row.id);
    }

    // Technician scorecards: HR and management search by technician or band.
    if (canOpen('/fiber-kpi')) {
      const kpiRows = selectSearchRows(`
        SELECT k.id, k.work_date, k.performance_band, k.total_score, k.max_available, u.fullname
        FROM fiber_kpi_days k
        LEFT JOIN users u ON u.id = k.technician_id
        WHERE lower(coalesce(u.fullname, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(k.technician_id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(k.work_date, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(k.performance_band, '')) LIKE ? ESCAPE '!'
        ORDER BY k.work_date DESC, k.id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'KPI scorecard', kpiRows, '/fiber-kpi',
        (row) => `${row.fullname || row.id} · ${row.work_date}`,
        (row) => [row.performance_band, `${row.total_score}/${row.max_available}`, 'Daily KPI'].filter(Boolean).join(' · '));
    }

    // Field forms (A / D): a supervisor searching a ticket number should find
    // the plan that scheduled it and the return that recorded it.
    if (canOpen('/field-ops')) {
      const planRows = selectSearchRows(`
        SELECT id, plan_date, title, prepared_by, lines_json
        FROM field_work_plans
        WHERE lower(coalesce(title, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(prepared_by, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(lines_json, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(plan_date, '')) LIKE ? ESCAPE '!'
        ORDER BY plan_date DESC, id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Work plan', planRows, '/field-ops',
        (row) => `${row.title || 'Work plan'} · ${row.plan_date}`,
        (row) => [row.prepared_by, 'Form A'].filter(Boolean).join(' · '));

      const activityRows = selectSearchRows(`
        SELECT a.id, a.work_date, a.activities_json, a.issues_challenges, u.fullname
        FROM field_daily_activities a
        LEFT JOIN users u ON u.id = a.technician_id
        WHERE lower(coalesce(u.fullname, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(a.activities_json, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(a.work_date, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(a.issues_challenges, '')) LIKE ? ESCAPE '!'
        ORDER BY a.work_date DESC, a.id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Daily activity', activityRows, '/field-ops',
        (row) => `${row.fullname || 'Daily return'} · ${row.work_date}`,
        (row) => [row.issues_challenges ? 'Has blockers' : 'No blockers', 'Form D'].join(' · '));
    }

    if (canOpen('/fiber')) {
      const reportRows = selectSearchRows(`
        SELECT id, work_order_id, ticket_no, report_date, splicer_name, failure_point_desc
        FROM fiber_splicing_reports
        WHERE lower(coalesce(id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(work_order_id, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(ticket_no, '')) LIKE ? ESCAPE '!'
          OR lower(coalesce(splicer_name, '')) LIKE ? ESCAPE '!'
        ORDER BY report_date DESC, created_at DESC, id DESC
        LIMIT ${RESULTS_PER_TYPE}
      `, pattern);
      addResults(results, 'Fiber report', reportRows, '/fiber',
        (row) => row.work_order_id || row.ticket_no || row.id,
        (row) => [row.report_date, row.splicer_name, row.failure_point_desc].filter(Boolean).join(' · '));
    }
  } catch (error) {
    logServerError('global_search_failed', error, req);
    return res.status(500).json({ message: 'Search could not be completed.' });
  }

  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({ query, results: results.slice(0, MAX_RESULTS) });
});

export default router;
