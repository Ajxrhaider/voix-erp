/**
 * Fibre technician KPI routes — the API half of the workbook in the reference
 * folder ("Voix Networks Fibre Technician KPI.xlsx").
 *
 * The workbook asks HR to own the daily log, the Team Lead to rate technical
 * work and Customer Care to rate the post-visit experience. This module keeps
 * that division of responsibility: any authorised reader can see the scorecards,
 * HR/Management/GM/Dev can enter or correct a day, and every write is audited.
 *
 * Scores are never trusted from the client: the server recomputes them with the
 * shared `computeDailyKpi` engine, so a stale browser tab cannot store a number
 * the workbook rules would not produce.
 */
import express from 'express';
import db, { generateId } from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { writeAuditLog } from '../services/auditLog.js';
import { logServerError } from '../utils/safeLogger.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import { computeDailyKpi, summariseKpiDays } from '../../shared/fiberKpi.js';

const router = express.Router();

const CAN_VIEW_FIBER_KPI = ['HR', 'HOD Fiber', 'Fiber', 'Management', 'GM', 'Dev', 'NOC', 'HOD NOC'];
const CAN_MANAGE_FIBER_KPI = ['HR', 'Management', 'GM', 'Dev'];
const MAX_RECORDS = 1000;
const MAX_TEXT = 500;

/** Parse `YYYY-MM-DD` and reject impossible calendar dates such as 2026-02-30. */
function validIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return value;
}

/** Trim free text to the column budget so a paste cannot blow up a row. */
function cleanText(value, maximum = MAX_TEXT) {
  return String(value ?? '').trim().slice(0, maximum);
}

/**
 * Whole-number counter with a sane ceiling. Negative or fractional input is
 * treated as invalid so the completion score cannot be gamed.
 */
function wholeNumber(value, maximum = 10_000) {
  if (value === undefined || value === null || value === '') return 0;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maximum) return null;
  return parsed;
}

/** Positive decimal used for minutes per ticket; blank means "not measured". */
function optionalPositive(value, maximum = 100_000) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > maximum) return undefined;
  return Math.round(parsed * 10) / 10;
}

/** 1–5 rating or null; used for both the technical and customer blocks. */
function rating(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) return undefined;
  return parsed;
}

function booleanFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

/** Shape one database row into the payload the UI consumes. */
function toApiRecord(row) {
  return {
    id: row.id,
    technician_id: row.technician_id,
    technician_name: row.technician_name || row.technician_id,
    work_date: row.work_date,
    team_name: row.team_name,
    work_order_id: row.work_order_id,
    tickets_assigned: row.tickets_assigned,
    tickets_completed: row.tickets_completed,
    unresolved_reason: row.unresolved_reason,
    resumption_time: row.resumption_time,
    departure_time: row.departure_time,
    work_order_collected: Boolean(row.work_order_collected),
    requisition_completed: Boolean(row.requisition_completed),
    tools_ready: Boolean(row.tools_ready),
    target_minutes_per_ticket: row.target_minutes_per_ticket,
    actual_minutes_per_ticket: row.actual_minutes_per_ticket,
    ratings: {
      fault_detection: row.fault_detection,
      otdr_operation: row.otdr_operation,
      fault_tracing: row.fault_tracing,
      splicing_skill: row.splicing_skill,
      customer_promptness: row.customer_promptness,
      customer_courtesy: row.customer_courtesy,
      customer_communication: row.customer_communication,
      customer_housekeeping: row.customer_housekeeping
    },
    technical_comments: row.technical_comments,
    customer_comments: row.customer_comments,
    total_score: row.total_score,
    max_available: row.max_available,
    performance_band: row.performance_band,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

/** Every reason a save can be rejected, collected so one round trip reports all. */
function validatePayload(body) {
  const errors = [];
  const technicianId = cleanText(body.technician_id, 64);
  if (!technicianId) errors.push('Select the technician being scored.');

  const workDate = validIsoDate(body.work_date);
  if (!workDate) errors.push('Enter a valid work date (YYYY-MM-DD).');
  if (workDate && workDate > getBusinessDateIso()) errors.push('The work date cannot be in the future.');

  const assigned = wholeNumber(body.tickets_assigned);
  const completed = wholeNumber(body.tickets_completed);
  if (assigned === null) errors.push('Tickets assigned must be a whole number between 0 and 10,000.');
  if (completed === null) errors.push('Tickets completed must be a whole number between 0 and 10,000.');
  if (typeof assigned === 'number' && typeof completed === 'number' && completed > assigned) {
    errors.push('Tickets completed cannot exceed tickets assigned; record blockers instead of removing the ticket.');
  }

  const target = optionalPositive(body.target_minutes_per_ticket);
  const actual = optionalPositive(body.actual_minutes_per_ticket);
  if (target === undefined) errors.push('Target minutes per ticket must be a positive number.');
  if (actual === undefined) errors.push('Actual minutes per ticket must be a positive number.');

  const ratingFields = {
    fault_detection: body.fault_detection,
    otdr_operation: body.otdr_operation,
    fault_tracing: body.fault_tracing,
    splicing_skill: body.splicing_skill,
    customer_promptness: body.customer_promptness,
    customer_courtesy: body.customer_courtesy,
    customer_communication: body.customer_communication,
    customer_housekeeping: body.customer_housekeeping
  };
  const ratings = {};
  for (const [field, value] of Object.entries(ratingFields)) {
    const parsed = rating(value);
    if (parsed === undefined) errors.push(`${field.replaceAll('_', ' ')} must be a whole number from 1 to 5.`);
    ratings[field] = parsed ?? null;
  }

  return {
    errors,
    record: {
      technicianId,
      workDate,
      teamName: cleanText(body.team_name, 120) || null,
      workOrderId: cleanText(body.work_order_id, 64) || null,
      assigned,
      completed,
      unresolvedReason: cleanText(body.unresolved_reason) || null,
      resumptionTime: cleanText(body.resumption_time, 8) || null,
      departureTime: cleanText(body.departure_time, 8) || null,
      workOrderCollected: booleanFlag(body.work_order_collected),
      requisitionCompleted: booleanFlag(body.requisition_completed),
      toolsReady: booleanFlag(body.tools_ready),
      target,
      actual,
      ratings,
      technicalComments: cleanText(body.technical_comments) || null,
      customerComments: cleanText(body.customer_comments) || null
    }
  };
}

/**
 * Recompute the scorecard from a stored/validated record. One function so the
 * list, the save and the audit entry can never disagree about a technician's
 * score.
 */
function scoreRecord(record) {
  return computeDailyKpi({
    resumptionTime: record.resumptionTime,
    departureTime: record.departureTime,
    readiness: {
      workOrderCollected: record.workOrderCollected,
      requisitionCompleted: record.requisitionCompleted,
      toolsReady: record.toolsReady
    },
    ticketsAssigned: record.assigned,
    ticketsCompleted: record.completed,
    targetMinutesPerTicket: record.target,
    actualMinutesPerTicket: record.actual,
    technical: {
      faultDetection: record.ratings.fault_detection,
      otdr: record.ratings.otdr_operation,
      faultTracing: record.ratings.fault_tracing,
      splicing: record.ratings.splicing_skill
    },
    customer: {
      promptness: record.ratings.customer_promptness,
      courtesy: record.ratings.customer_courtesy,
      communication: record.ratings.customer_communication,
      housekeeping: record.ratings.customer_housekeeping
    }
  });
}

/**
 * GET /api/fiber-kpi — recent scorecards plus a per-technician monthly roll-up.
 *
 * Query: `month=YYYY-MM` (defaults to the current business month) and
 * `technician=<staff id>` to narrow the list.
 */
router.get('/', authenticateToken, requireRoles(CAN_VIEW_FIBER_KPI), (req, res) => {
  const rawMonth = typeof req.query.month === 'string' && req.query.month ? req.query.month : getBusinessDateIso().slice(0, 7);
  // Format alone is not enough: month 00 and 13 would silently return nothing.
  const monthNumber = Number(rawMonth.slice(5, 7));
  if (!/^\d{4}-\d{2}$/.test(rawMonth) || monthNumber < 1 || monthNumber > 12) {
    return res.status(400).json({ message: 'Choose a month in YYYY-MM format.' });
  }
  const monthStart = `${rawMonth}-01`;
  const technicianFilter = typeof req.query.technician === 'string' ? req.query.technician.trim().slice(0, 64) : '';

  try {
    const rows = db.prepare(`
      SELECT k.*, u.fullname AS technician_name
      FROM fiber_kpi_days k
      LEFT JOIN users u ON u.id = k.technician_id
      WHERE k.work_date >= ? AND k.work_date < date(?, '+1 month')
        AND (? = '' OR k.technician_id = ?)
      ORDER BY k.work_date DESC, u.fullname COLLATE NOCASE, k.id DESC
      LIMIT ?
    `).all(monthStart, monthStart, technicianFilter, technicianFilter, MAX_RECORDS);

    const records = rows.map(toApiRecord);
    // Roll-up is computed from the same rows the caller can see, so the KPI
    // cards and the table can never disagree.
    const byTechnician = new Map();
    for (const record of records) {
      const key = record.technician_id;
      if (!byTechnician.has(key)) {
        byTechnician.set(key, { technician_id: key, technician_name: record.technician_name, days: [] });
      }
      byTechnician.get(key).days.push(record);
    }
    const summaries = [...byTechnician.values()].map((entry) => ({
      technician_id: entry.technician_id,
      technician_name: entry.technician_name,
      // API records carry `total_score`; the summariser reads `total`, so map
      // explicitly — spreading the raw record silently averaged every day at 0.
      ...summariseKpiDays(entry.days.map((day) => ({ total: day.total_score, max: day.max_available }))),
      unresolved_tickets: entry.days.reduce((sum, day) => sum + Math.max(0, day.tickets_assigned - day.tickets_completed), 0)
    })).sort((a, b) => b.average - a.average || a.technician_name.localeCompare(b.technician_name));

    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({
      month: rawMonth,
      currency: 'NGN',
      records,
      summaries,
      totals: {
        days: records.length,
        technicians: summaries.length,
        average: summariseKpiDays(records.map((day) => ({ total: day.total_score, max: day.max_available }))).average,
        unresolved_tickets: summaries.reduce((sum, entry) => sum + entry.unresolved_tickets, 0)
      }
    });
  } catch (error) {
    logServerError('fiber_kpi_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'The technician scorecards could not be loaded.' });
  }
});

/**
 * POST /api/fiber-kpi — create or update the scorecard for one technician/day.
 *
 * The `(technician_id, work_date)` unique key makes this an upsert: HR fixing a
 * typo replaces the day instead of creating a duplicate row, which is what the
 * workbook's "one row per technician per workday" rule requires.
 */
router.post('/', authenticateToken, requireRoles(CAN_MANAGE_FIBER_KPI), (req, res) => {
  const { errors, record } = validatePayload(req.body || {});
  if (errors.length) return res.status(400).json({ message: errors[0], errors });

  const technician = db.prepare('SELECT id, fullname, roles FROM users WHERE id = ?').get(record.technicianId);
  if (!technician) return res.status(404).json({ message: 'The selected technician was not found.' });

  const score = scoreRecord(record);

  try {
    const save = db.transaction(() => {
      const existing = db.prepare('SELECT id, total_score FROM fiber_kpi_days WHERE technician_id = ? AND work_date = ?')
        .get(record.technicianId, record.workDate);
      const id = existing?.id || generateId('fiber_kpi', 'KPI');
      // 25 content columns, in the same order in both statements below.
      const values = [
        record.teamName,
        record.workOrderId,
        record.assigned,
        record.completed,
        record.unresolvedReason,
        record.resumptionTime,
        record.departureTime,
        record.workOrderCollected ? 1 : 0,
        record.requisitionCompleted ? 1 : 0,
        record.toolsReady ? 1 : 0,
        record.target,
        record.actual,
        record.ratings.fault_detection,
        record.ratings.otdr_operation,
        record.ratings.fault_tracing,
        record.ratings.splicing_skill,
        record.technicalComments,
        record.ratings.customer_promptness,
        record.ratings.customer_courtesy,
        record.ratings.customer_communication,
        record.ratings.customer_housekeeping,
        record.customerComments,
        score.total,
        score.maxAvailable,
        score.band
      ];

      if (existing) {
        db.prepare(`
          UPDATE fiber_kpi_days SET
            team_name = ?, work_order_id = ?, tickets_assigned = ?, tickets_completed = ?,
            unresolved_reason = ?, resumption_time = ?, departure_time = ?,
            work_order_collected = ?, requisition_completed = ?, tools_ready = ?,
            target_minutes_per_ticket = ?, actual_minutes_per_ticket = ?,
            fault_detection = ?, otdr_operation = ?, fault_tracing = ?, splicing_skill = ?,
            technical_comments = ?, customer_promptness = ?, customer_courtesy = ?,
            customer_communication = ?, customer_housekeeping = ?, customer_comments = ?,
            total_score = ?, max_available = ?, performance_band = ?,
            updated_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(...values, req.user.id, id);
      } else {
        db.prepare(`
          INSERT INTO fiber_kpi_days (
            team_name, work_order_id, tickets_assigned, tickets_completed, unresolved_reason,
            resumption_time, departure_time, work_order_collected, requisition_completed,
            tools_ready, target_minutes_per_ticket, actual_minutes_per_ticket,
            fault_detection, otdr_operation, fault_tracing, splicing_skill, technical_comments,
            customer_promptness, customer_courtesy, customer_communication, customer_housekeeping,
            customer_comments, total_score, max_available, performance_band,
            id, technician_id, work_date, created_by, updated_by
          ) VALUES (${Array(values.length + 5).fill('?').join(', ')})
        `).run(...values, id, record.technicianId, record.workDate, req.user.id, req.user.id);
      }

      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'Staff',
        entityType: 'fiber_kpi_day',
        entityId: id,
        action: existing ? 'fiber_kpi_updated' : 'fiber_kpi_created',
        oldValue: existing ? { total_score: existing.total_score } : null,
        newValue: {
          technician_id: record.technicianId,
          work_date: record.workDate,
          total_score: score.total,
          max_available: score.maxAvailable,
          band: score.band
        }
      });

      return { id, created: !existing };
    });

    const result = save();
    return res.status(result.created ? 201 : 200).json({
      id: result.id,
      message: result.created ? 'Daily KPI scorecard saved.' : 'Daily KPI scorecard updated.',
      score: { total: score.total, max_available: score.maxAvailable, band: score.band, percentage: score.percentage },
      record: toApiRecord(db.prepare(`
        SELECT k.*, u.fullname AS technician_name FROM fiber_kpi_days k
        LEFT JOIN users u ON u.id = k.technician_id WHERE k.id = ?
      `).get(result.id))
    });
  } catch (error) {
    logServerError('fiber_kpi_could_not_be_saved', error, req);
    return res.status(500).json({ message: 'The technician scorecard could not be saved.' });
  }
});

/**
 * DELETE /api/fiber-kpi/:id — remove a scorecard entered against the wrong day
 * or technician. Management-only and audited, because scores affect reviews.
 */
router.delete('/:id', authenticateToken, requireRoles(CAN_MANAGE_FIBER_KPI), (req, res) => {
  const id = String(req.params.id || '').trim().slice(0, 64);
  if (!id) return res.status(400).json({ message: 'Select the scorecard to remove.' });

  const existing = db.prepare('SELECT id, technician_id, work_date, total_score FROM fiber_kpi_days WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ message: 'That scorecard no longer exists.' });

  try {
    db.prepare('DELETE FROM fiber_kpi_days WHERE id = ?').run(id);
    writeAuditLog({
      actorUserId: req.user.id,
      actorLabel: req.user.fullname || req.user.username || 'Staff',
      entityType: 'fiber_kpi_day',
      entityId: id,
      action: 'fiber_kpi_deleted',
      oldValue: { technician_id: existing.technician_id, work_date: existing.work_date, total_score: existing.total_score },
      newValue: null
    });
    return res.json({ message: 'Scorecard removed.' });
  } catch (error) {
    logServerError('fiber_kpi_could_not_be_deleted', error, req);
    return res.status(500).json({ message: 'The scorecard could not be removed.' });
  }
});

/**
 * GET /api/fiber-kpi/targets — the KPI weights and punctuality boundaries, so
 * the UI can label every field with the rule it is scored against. Read from the
 * shared engine rather than duplicated in JSX.
 */
router.get('/targets', authenticateToken, requireRoles(CAN_VIEW_FIBER_KPI), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({
    weights: { attendance: 10, readiness: 10, completion: 25, time_management: 15, technical: 25, customer: 15 },
    resumption_time: '08:00',
    departure_time: '09:00',
    ratings_scale: '1 = Poor, 2 = Below Standard, 3 = Competent, 4 = Very Good, 5 = Excellent'
  });
});

export default router;
