/**
 * Field operations routes — Forms A / B / D from the reference folder.
 *
 * - `GET/POST /api/field-ops/work-plans` — Form A morning work plans.
 * - `GET /api/field-ops/work-order-sheets/:id` — Form B printable sheet built
 *   from the work order that already exists (no duplicate record is created).
 * - `GET/POST/DELETE /api/field-ops/daily-activities` — Form D end-of-day
 *   returns, one per technician per day, with team-lead approval.
 * - `GET /api/field-ops/summary` — the roll-up the supervisor screen needs.
 *
 * Reads are role-scoped to the field/operations roles; writes are audited.
 * Every validation rule lives in `shared/fieldOps.js` so the browser form
 * rejects exactly what the API would.
 */
import express from 'express';
import db, { generateId } from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { writeAuditLog } from '../services/auditLog.js';
import { logServerError } from '../utils/safeLogger.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import {
  FIELD_OPS_APPROVE_ROLES,
  FIELD_OPS_MANAGE_ROLES,
  FIELD_OPS_VIEW_ROLES,
  buildWorkOrderSheet,
  summariseDailyActivities,
  validateDailyActivity,
  validateWorkPlan
} from '../../shared/fieldOps.js';

const router = express.Router();

/** Hard ceiling on rows returned in one list call. */
const MAX_ROWS = 500;

/** Parse a stored JSON column, falling back to `fallback` on corruption. */
function readJson(value, fallback) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

/** Shape a `field_work_plans` row for the client. */
function toPlan(row) {
  return {
    id: row.id,
    plan_date: row.plan_date,
    title: row.title || 'Daily work plan',
    prepared_by: row.prepared_by || '',
    notes: row.notes || '',
    items: readJson(row.lines_json, []),
    item_count: row.item_count,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by_name: row.created_by_name || ''
  };
}

/** Shape a `field_daily_activities` row for the client. */
function toActivity(row) {
  return {
    id: row.id,
    work_date: row.work_date,
    technician_id: row.technician_id,
    technician_name: row.technician_name || row.technician_id,
    department: row.department || '',
    left_for_duties_at: row.left_for_duties_at || '',
    closed_at: row.closed_at || '',
    activities: readJson(row.activities_json, []),
    teammates: readJson(row.teammates_json, []),
    materials: readJson(row.materials_json, {}),
    task_completion: row.task_completion || '',
    task_pending: row.task_pending || '',
    project_update: row.project_update || '',
    network_performance: row.network_performance || '',
    issues_challenges: row.issues_challenges || '',
    other_information: row.other_information || '',
    approved_by: row.approved_by || '',
    approved_at: row.approved_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

/**
 * `month=YYYY-MM` query validation shared by both lists. Defaults to the current
 * business month; an out-of-range month is a 400 rather than an empty result
 * that looks like "nothing was planned".
 */
function resolveMonth(rawMonth) {
  const month = typeof rawMonth === 'string' && rawMonth ? rawMonth : getBusinessDateIso().slice(0, 7);
  const monthNumber = Number(month.slice(5, 7));
  if (!/^\d{4}-\d{2}$/.test(month) || monthNumber < 1 || monthNumber > 12) return null;
  return month;
}

/** Free-text search needle, capped so a huge query cannot be echoed back. */
function searchNeedle(value) {
  return typeof value === 'string' ? value.trim().slice(0, 80).toLocaleLowerCase() : '';
}

// ---------------------------------------------------------------------------
// Form A — Work plans
// ---------------------------------------------------------------------------

router.get('/work-plans', authenticateToken, requireRoles(FIELD_OPS_VIEW_ROLES), (req, res) => {
  const month = resolveMonth(req.query.month);
  if (!month) return res.status(400).json({ message: 'Choose a month in YYYY-MM format.' });
  const needle = searchNeedle(req.query.q);
  const monthStart = `${month}-01`;

  try {
    const rows = db.prepare(`
      SELECT p.*, u.fullname AS created_by_name
      FROM field_work_plans p
      LEFT JOIN users u ON u.id = p.created_by
      WHERE p.plan_date >= ? AND p.plan_date < date(?, '+1 month')
      ORDER BY p.plan_date DESC, p.created_at DESC
      LIMIT ?
    `).all(monthStart, monthStart, MAX_ROWS);

    const plans = rows.map(toPlan).filter((plan) => {
      if (!needle) return true;
      const haystack = [
        plan.title, plan.prepared_by, plan.notes, plan.plan_date,
        ...plan.items.flatMap((item) => [item.ticket_id, item.team, item.nature_of_job, item.tools, item.labour])
      ].join(' ').toLocaleLowerCase();
      return haystack.includes(needle);
    });

    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({
      month,
      plans,
      totals: {
        plans: plans.length,
        lines: plans.reduce((sum, plan) => sum + plan.item_count, 0),
        teams: new Set(plans.flatMap((plan) => plan.items.map((item) => item.team).filter(Boolean))).size
      }
    });
  } catch (error) {
    logServerError('field_work_plans_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'The work plans could not be loaded.' });
  }
});

router.post('/work-plans', authenticateToken, requireRoles(FIELD_OPS_MANAGE_ROLES), (req, res) => {
  const { errors, plan } = validateWorkPlan(req.body || {}, { today: getBusinessDateIso() });
  if (errors.length) return res.status(400).json({ message: errors[0], errors });

  try {
    const id = generateId('field_plan', 'FPA');
    db.prepare(`
      INSERT INTO field_work_plans (id, plan_date, title, prepared_by, notes, lines_json, item_count, created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, plan.planDate, plan.title, plan.preparedBy || null, plan.notes || null,
      JSON.stringify(plan.items), plan.items.length, req.user.id, req.user.id
    );
    writeAuditLog({
      actorUserId: req.user.id,
      actorLabel: req.user.fullname || req.user.username || 'Staff',
      entityType: 'field_work_plan',
      entityId: id,
      action: 'field_work_plan_created',
      newValue: { plan_date: plan.planDate, lines: plan.items.length }
    });
    req.io?.emit('erp-data-changed');
    return res.status(201).json({
      id,
      message: 'Work plan saved.',
      plan: toPlan(db.prepare('SELECT * FROM field_work_plans WHERE id = ?').get(id))
    });
  } catch (error) {
    logServerError('field_work_plan_could_not_be_saved', error, req);
    return res.status(500).json({ message: 'The work plan could not be saved.' });
  }
});

router.delete('/work-plans/:id', authenticateToken, requireRoles(FIELD_OPS_MANAGE_ROLES), (req, res) => {
  const id = String(req.params.id || '').trim().slice(0, 64);
  const existing = db.prepare('SELECT id, plan_date FROM field_work_plans WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ message: 'That work plan no longer exists.' });

  try {
    db.prepare('DELETE FROM field_work_plans WHERE id = ?').run(id);
    writeAuditLog({
      actorUserId: req.user.id,
      actorLabel: req.user.fullname || req.user.username || 'Staff',
      entityType: 'field_work_plan',
      entityId: id,
      action: 'field_work_plan_deleted',
      oldValue: { plan_date: existing.plan_date }
    });
    req.io?.emit('erp-data-changed');
    return res.json({ message: 'Work plan removed.' });
  } catch (error) {
    logServerError('field_work_plan_could_not_be_deleted', error, req);
    return res.status(500).json({ message: 'The work plan could not be removed.' });
  }
});

// ---------------------------------------------------------------------------
// Form B — Work order sheet (derived, never stored twice)
// ---------------------------------------------------------------------------

router.get('/work-order-sheets/:id', authenticateToken, requireRoles(FIELD_OPS_VIEW_ROLES), (req, res) => {
  const id = String(req.params.id || '').trim().slice(0, 64);
  try {
    const workOrder = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id);
    if (!workOrder) return res.status(404).json({ message: 'That work order no longer exists.' });

    const team = workOrder.team_id
      ? db.prepare('SELECT id, name, leader_id FROM daily_teams WHERE id = ?').get(workOrder.team_id)
      : null;
    const leader = team?.leader_id
      ? db.prepare('SELECT fullname FROM users WHERE id = ?').get(team.leader_id)
      : null;

    const sheet = buildWorkOrderSheet(workOrder, {
      teamName: team?.name || workOrder.team_id || 'Unassigned team',
      assignedBy: req.user.fullname || req.user.username || '',
      issuedBy: leader?.fullname || ''
    });
    sheet.status = workOrder.status || '';
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ sheet, generated_at: new Date().toISOString() });
  } catch (error) {
    logServerError('field_work_order_sheet_could_not_be_built', error, req);
    return res.status(500).json({ message: 'The work order sheet could not be printed.' });
  }
});

// ---------------------------------------------------------------------------
// Form D — Daily activities
// ---------------------------------------------------------------------------

router.get('/daily-activities', authenticateToken, requireRoles(FIELD_OPS_VIEW_ROLES), (req, res) => {
  const month = resolveMonth(req.query.month);
  if (!month) return res.status(400).json({ message: 'Choose a month in YYYY-MM format.' });
  const needle = searchNeedle(req.query.q);
  const technician = typeof req.query.technician === 'string' ? req.query.technician.trim().slice(0, 64) : '';
  const monthStart = `${month}-01`;

  try {
    const rows = db.prepare(`
      SELECT a.*, u.fullname AS technician_name
      FROM field_daily_activities a
      LEFT JOIN users u ON u.id = a.technician_id
      WHERE a.work_date >= ? AND a.work_date < date(?, '+1 month')
        AND (? = '' OR a.technician_id = ?)
      ORDER BY a.work_date DESC, u.fullname COLLATE NOCASE
      LIMIT ?
    `).all(monthStart, monthStart, technician, technician, MAX_ROWS);

    // Team-member filters hidden from some roles would be a data leak; the
    // query above is scoped by role at the router level, so a plain map is safe.
    const activities = rows.map(toActivity).filter((activity) => {
      if (!needle) return true;
      const haystack = [
        activity.technician_name, activity.department, activity.work_date,
        activity.task_completion, activity.task_pending, activity.issues_challenges,
        ...activity.activities
      ].join(' ').toLocaleLowerCase();
      return haystack.includes(needle);
    });

    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ month, activities, totals: summariseDailyActivities(activities) });
  } catch (error) {
    logServerError('field_daily_activities_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'The daily activities could not be loaded.' });
  }
});

router.post('/daily-activities', authenticateToken, requireRoles(FIELD_OPS_MANAGE_ROLES), (req, res) => {
  // Validate against the live staff directory so a teammate id cannot be
  // invented by a client that skipped the picker.
  const staffRows = db.prepare('SELECT id FROM users WHERE is_active = 1').all();
  const staffIds = new Set(staffRows.map((row) => row.id));
  const { errors, activity } = validateDailyActivity(req.body || {}, {
    today: getBusinessDateIso(),
    staffIds
  });
  if (errors.length) return res.status(400).json({ message: errors[0], errors });

  try {
    const save = db.transaction(() => {
      const existing = db.prepare(
        'SELECT id, approved_at, approved_by FROM field_daily_activities WHERE technician_id = ? AND work_date = ?'
      ).get(activity.technicianId, activity.workDate);
      const id = existing?.id || generateId('field_activity', 'FDA');

      // Approval is a separate, privileged act: a field member saving a sheet
      // must never grant their own sign-off.
      const roles = Array.isArray(req.user.roles) ? req.user.roles : readJson(req.user.roles, []);
      const canApprove = (Array.isArray(roles) ? roles : []).some((role) => FIELD_OPS_APPROVE_ROLES.includes(role));
      const requestedApproval = Boolean(String(activity.approvedBy || '').trim());
      // Only a role in FIELD_OPS_APPROVE_ROLES can set or clear the sign-off;
      // anyone else keeps whatever signature was already stored.
      const approvedAt = canApprove
        ? (requestedApproval ? (existing?.approved_at || new Date().toISOString()) : null)
        : (existing?.approved_at || null);
      const approvedBy = canApprove
        ? (requestedApproval ? activity.approvedBy : null)
        : (existing?.approved_by || null);

      const values = [
        activity.department || null,
        activity.leftForDutiesAt || null,
        activity.closedAt || null,
        JSON.stringify(activity.activities),
        JSON.stringify(activity.teammates),
        JSON.stringify(activity.materials),
        activity.taskCompletion || null,
        activity.taskPending || null,
        activity.projectUpdate || null,
        activity.networkPerformance || null,
        activity.issuesChallenges || null,
        activity.otherInformation || null,
        approvedBy,
        approvedAt
      ];

      if (existing) {
        db.prepare(`
          UPDATE field_daily_activities SET
            department = ?, left_for_duties_at = ?, closed_at = ?,
            activities_json = ?, teammates_json = ?, materials_json = ?,
            task_completion = ?, task_pending = ?, project_update = ?,
            network_performance = ?, issues_challenges = ?, other_information = ?,
            approved_by = ?, approved_at = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(...values, req.user.id, id);
      } else {
        db.prepare(`
          INSERT INTO field_daily_activities (
            department, left_for_duties_at, closed_at,
            activities_json, teammates_json, materials_json,
            task_completion, task_pending, project_update,
            network_performance, issues_challenges, other_information,
            approved_by, approved_at, id, work_date, technician_id, created_by, updated_by
          ) VALUES (${Array(values.length + 5).fill('?').join(', ')})
        `).run(...values, id, activity.workDate, activity.technicianId, req.user.id, req.user.id);
      }

      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'Staff',
        entityType: 'field_daily_activity',
        entityId: id,
        action: existing ? 'field_daily_activity_updated' : 'field_daily_activity_created',
        oldValue: existing ? { work_date: activity.workDate } : null,
        newValue: {
          work_date: activity.workDate,
          technician_id: activity.technicianId,
          tickets: activity.activities.length,
          approved: Boolean(approvedAt)
        }
      });

      return { id, created: !existing };
    });

    const result = save();
    req.io?.emit('erp-data-changed');
    return res.status(result.created ? 201 : 200).json({
      id: result.id,
      message: result.created ? 'Daily activity recorded.' : 'Daily activity updated.',
      activity: toActivity(db.prepare(`
        SELECT a.*, u.fullname AS technician_name FROM field_daily_activities a
        LEFT JOIN users u ON u.id = a.technician_id WHERE a.id = ?
      `).get(result.id))
    });
  } catch (error) {
    logServerError('field_daily_activity_could_not_be_saved', error, req);
    return res.status(500).json({ message: 'The daily activity could not be saved.' });
  }
});

router.delete('/daily-activities/:id', authenticateToken, requireRoles(FIELD_OPS_MANAGE_ROLES), (req, res) => {
  const id = String(req.params.id || '').trim().slice(0, 64);
  const existing = db.prepare('SELECT id, work_date, technician_id FROM field_daily_activities WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ message: 'That daily activity no longer exists.' });

  try {
    db.prepare('DELETE FROM field_daily_activities WHERE id = ?').run(id);
    writeAuditLog({
      actorUserId: req.user.id,
      actorLabel: req.user.fullname || req.user.username || 'Staff',
      entityType: 'field_daily_activity',
      entityId: id,
      action: 'field_daily_activity_deleted',
      oldValue: { work_date: existing.work_date, technician_id: existing.technician_id }
    });
    req.io?.emit('erp-data-changed');
    return res.json({ message: 'Daily activity removed.' });
  } catch (error) {
    logServerError('field_daily_activity_could_not_be_deleted', error, req);
    return res.status(500).json({ message: 'The daily activity could not be removed.' });
  }
});

export default router;
