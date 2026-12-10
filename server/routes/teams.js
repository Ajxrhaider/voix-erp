/**
 * teams
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import express from 'express';
import db, { generateId } from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { sendEmail } from '../utils/mailer.js';
import { parseJsonArray, parseJsonStringArray } from '../../shared/safeJson.js';
import { writeAuditLog } from '../services/auditLog.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import { parseOtdrDistance } from '../../shared/otdrDistance.js';
import {
  canonicalizeLeftoverMaterials,
  normalizeLeftoverMaterials,
  reconcileWorkOrderMaterials
} from '../services/workOrderMaterials.js';

const router = express.Router();
const CAN_VIEW_DAILY_TEAMS = ['NOC', 'HOD NOC', 'Fiber', 'HOD Fiber'];
const CAN_VIEW_TEAM_ROSTER = ['NOC', 'Fiber', 'HOD Fiber'];
const CAN_VIEW_FIBER_REPORTS = ['NOC', 'Fiber', 'HOD Fiber'];
const CAN_MANAGE_FIBER = ['HOD Fiber', 'Management', 'GM', 'Dev'];

function emitChange(req) {
  req.io?.emit('erp-data-changed');
}

function validIsoDate(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === value ? value : null;
}

function validMemberIds(value, leaderId = '') {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !id.trim())) return null;
  const ids = [...new Set(value.map((id) => id.trim()))].filter((id) => id !== leaderId);
  return ids;
}

router.get('/daily', authenticateToken, requireRoles(CAN_VIEW_DAILY_TEAMS), (req, res) => {
  const today = getBusinessDateIso();
  const teams = db.prepare(`
    SELECT id, name, leader_id, member_ids, assigned_vehicle
    FROM daily_teams
    WHERE created_date = ? AND is_active = 1
    ORDER BY name COLLATE NOCASE
  `).all(today);
  const roles = parseJsonStringArray(req.user.roles);
  const canViewRoster = roles.some((role) => [
    ...CAN_VIEW_TEAM_ROSTER, 'Management', 'GM', 'Dev'
  ].includes(role));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(teams.map((team) => canViewRoster
    ? team
    : { id: team.id, name: team.name }));
});

router.post('/daily', authenticateToken, requireRoles(CAN_MANAGE_FIBER), (req, res) => {
  const name = String(req.body.name || '').trim();
  const leaderId = String(req.body.leader_id || '').trim();
  const memberIds = validMemberIds(req.body.member_ids, leaderId);
  const assignedVehicle = String(req.body.assigned_vehicle || '').trim();
  if (!name || !leaderId || !memberIds || memberIds.length === 0) {
    return res.status(400).json({ message: 'Team name, appointed team leader, and at least one additional member are required.' });
  }

  const staffIds = [...new Set([leaderId, ...memberIds])];
  const existingStaff = db.prepare(`SELECT id FROM users WHERE id IN (${staffIds.map(() => '?').join(',')}) AND is_active = 1`).all(...staffIds);
  if (existingStaff.length !== staffIds.length) {
    return res.status(400).json({ message: 'The team leader and every team member must be active staff.' });
  }

  try {
    const teamId = generateId('team', 'TEAM');
    const today = getBusinessDateIso();
    db.prepare(`
      INSERT INTO daily_teams (id, name, leader_id, member_ids, assigned_vehicle, created_date, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(teamId, name, leaderId, JSON.stringify(memberIds), assignedVehicle || 'Hilux Field Unit 1', today);
    emitChange(req);
    res.status(201).json({ id: teamId, message: 'Daily field team mobilized.' });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The team could not be created because a linked staff record is invalid.' });
    }
    logServerError('daily_team_creation_failed', error, req);
    res.status(500).json({ message: 'The daily team could not be created.' });
  }
});

router.post('/daily/:id/split', authenticateToken, requireRoles(CAN_MANAGE_FIBER), (req, res) => {
  const newTeam = req.body.new_team || {};
  const name = String(newTeam.name || '').trim();
  const leaderId = String(newTeam.leader_id || '').trim();
  const vehicle = String(newTeam.assigned_vehicle || '').trim();
  const detachIds = validMemberIds(req.body.detach_member_ids, '');
  const newMemberIds = validMemberIds(newTeam.member_ids, leaderId);
  if (!name || !leaderId || !vehicle || !detachIds || detachIds.length === 0 || !newMemberIds || !detachIds.includes(leaderId)) {
    return res.status(400).json({ message: 'Provide a name, vehicle, sub-team leader, and at least one member to detach.' });
  }
  if (newMemberIds.length !== detachIds.length - 1 || newMemberIds.some((id) => !detachIds.includes(id))) {
    return res.status(400).json({ message: 'The new team roster must match the selected members, excluding its leader.' });
  }

  try {
    const splitTeam = db.transaction(() => {
      const original = db.prepare('SELECT * FROM daily_teams WHERE id = ? AND is_active = 1').get(req.params.id);
      if (!original) return { notFound: true };
      const originalMembers = parseJsonArray(original.member_ids || '[]', null);
      if (!originalMembers || originalMembers.some((id) => typeof id !== 'string' || !id.trim())) {
        return { invalidRoster: true };
      }
      const originalMemberSet = new Set(originalMembers);
      if (detachIds.some((id) => !originalMemberSet.has(id))) return { invalidRoster: true };

      const allStaffIds = [...new Set([leaderId, ...newMemberIds])];
      const activeStaff = db.prepare(`
        SELECT id FROM users WHERE id IN (${allStaffIds.map(() => '?').join(',')}) AND is_active = 1
      `).all(...allStaffIds);
      if (activeStaff.length !== allStaffIds.length) return { invalidStaff: true };

      const remainingMembers = originalMembers.filter((id) => !detachIds.includes(id));
      db.prepare('UPDATE daily_teams SET member_ids = ? WHERE id = ?')
        .run(JSON.stringify(remainingMembers), original.id);

      const teamId = generateId('team', 'TEAM');
      db.prepare(`
        INSERT INTO daily_teams (id, name, leader_id, member_ids, assigned_vehicle, created_date, is_active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
      `).run(
        teamId,
        name,
        leaderId,
        JSON.stringify(newMemberIds),
        vehicle,
        getBusinessDateIso()
      );
      return { id: teamId, remainingMembers };
    });

    const result = splitTeam();
    if (result.notFound) return res.status(404).json({ message: 'Active field team not found.' });
    if (result.invalidRoster) return res.status(409).json({ message: 'The selected members are no longer on this team.' });
    if (result.invalidStaff) return res.status(400).json({ message: 'Every sub-team member must be active staff.' });
    emitChange(req);
    res.status(201).json({ id: result.id, message: 'Field team split and sub-team mobilized.' });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The team split could not be saved because a linked staff record is invalid.' });
    }
    logServerError('field_team_split_failed', error, req);
    res.status(500).json({ message: 'The field team could not be split.' });
  }
});

router.patch('/daily/:id', authenticateToken, requireRoles(CAN_MANAGE_FIBER), (req, res) => {
  const team = db.prepare('SELECT * FROM daily_teams WHERE id = ? AND is_active = 1').get(req.params.id);
  if (!team) return res.status(404).json({ message: 'Active field team not found.' });

  const leaderId = req.body.leader_id === undefined ? team.leader_id : String(req.body.leader_id || '').trim();
  const storedMemberIds = req.body.member_ids === undefined
    ? parseJsonArray(team.member_ids || '[]', null)
    : null;
  if (req.body.member_ids === undefined && (!storedMemberIds || storedMemberIds.some((id) => typeof id !== 'string' || !id.trim()))) {
    return res.status(409).json({ message: 'The saved team roster is invalid. Review its members before restructuring the team.' });
  }
  const memberIds = req.body.member_ids === undefined
    ? storedMemberIds
    : validMemberIds(req.body.member_ids, leaderId);
  if (!leaderId || !memberIds) return res.status(400).json({ message: 'Provide a valid team leader and member list.' });

  const staffIds = [...new Set([leaderId, ...memberIds])];
  const existingStaff = staffIds.length
    ? db.prepare(`SELECT id FROM users WHERE id IN (${staffIds.map(() => '?').join(',')}) AND is_active = 1`).all(...staffIds)
    : [];
  if (existingStaff.length !== staffIds.length) return res.status(400).json({ message: 'Every assigned team member must be active staff.' });

  db.prepare('UPDATE daily_teams SET leader_id = ?, member_ids = ? WHERE id = ?')
    .run(leaderId, JSON.stringify(memberIds), team.id);
  emitChange(req);
  res.json({ message: 'Team restructured successfully.' });
});

router.get('/fiber-reports', authenticateToken, requireRoles(CAN_VIEW_FIBER_REPORTS), (_req, res) => {
  const reports = db.prepare(`
    SELECT id, work_order_id, report_date, ticket_no, splicer_name, vehicle_route,
      failure_point_desc, closure_location_gps, otdr_distance_meters, manipulations_made
    FROM fiber_splicing_reports
    ORDER BY report_date DESC, created_at DESC, id DESC
  `).all();
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(reports);
});

router.post('/fiber-report', authenticateToken, requireRoles(CAN_MANAGE_FIBER), (req, res) => {
  const {
    work_order_id, time_arrived, ticket_no, splicer_name,
    closure_location_gps, failure_point_desc, manipulations_made,
    route_segment, otdr_distance_meters, leftover_materials, vehicle_route
  } = req.body;
  const reportDate = validIsoDate(req.body.report_date);
  // Field teams type "1,452m" or "1.45km"; the column stores metres only, so
  // the shared parser normalises whatever format the browser allowed through.
  const distance = parseOtdrDistance(otdr_distance_meters);
  const cleanVehicleRoute = String(vehicle_route || '').trim();
  const cleanTimeArrived = String(time_arrived || '').trim();
  const cleanTicketNo = String(ticket_no || '').trim();
  const cleanRouteSegment = String(route_segment || '').trim();
  const cleanSplicer = String(splicer_name || '').trim();
  const cleanLocation = String(closure_location_gps || '').trim();
  const cleanManipulations = String(manipulations_made || '').trim();
  const cleanFailure = String(failure_point_desc || '').trim();
  const normalizedLeftovers = normalizeLeftoverMaterials(
    leftover_materials === undefined ? [] : leftover_materials
  );
  if (!normalizedLeftovers.ok) {
    return res.status(normalizedLeftovers.status).json({ message: normalizedLeftovers.message });
  }
  const rawReturnToInventory = req.body.return_to_inventory;
  if (rawReturnToInventory !== undefined && ![true, false, 0, 1].includes(rawReturnToInventory)) {
    return res.status(400).json({ message: 'Choose whether leftover materials should be returned to inventory.' });
  }
  const returnToInventory = rawReturnToInventory === true || rawReturnToInventory === 1;

  if (!reportDate) return res.status(400).json({ message: 'Enter a valid report date.' });
  if (!cleanVehicleRoute || !cleanTimeArrived || !cleanTicketNo || !cleanRouteSegment
    || !cleanSplicer || !cleanLocation || !cleanManipulations || !cleanFailure
    || !Number.isFinite(distance) || distance <= 0) {
    return res.status(400).json({ message: 'Vehicle route, arrival time, ticket number, route segment, splicer, closure location, failure description, manipulations, and a positive OTDR distance are required.' });
  }
  if (work_order_id && !db.prepare('SELECT id FROM work_orders WHERE id = ?').get(work_order_id)) {
    return res.status(404).json({ message: 'The associated work order was not found.' });
  }

  let result;
  try {
    const submitReport = db.transaction(() => {
      const workOrder = work_order_id ? db.prepare('SELECT * FROM work_orders WHERE id = ?').get(work_order_id) : null;
      const existingReport = workOrder
        ? db.prepare('SELECT id FROM fiber_splicing_reports WHERE work_order_id = ? ORDER BY created_at ASC LIMIT 1').get(workOrder.id)
        : null;
      let savedLeftovers = normalizedLeftovers.items;
      if (workOrder) {
        const reconciliation = reconcileWorkOrderMaterials(
          db,
          workOrder,
          normalizedLeftovers.items,
          returnToInventory && workOrder.status !== 'Fulfilled'
        );
        if (!reconciliation.ok) return { materialError: reconciliation };
        savedLeftovers = reconciliation.items;
      } else {
        const canonical = canonicalizeLeftoverMaterials(db, normalizedLeftovers.items);
        if (!canonical.ok) return { materialError: canonical };
        savedLeftovers = canonical.items;
      }

      const reportId = existingReport?.id || generateId('report', 'RPT');
      if (!existingReport) {
        db.prepare(`
          INSERT INTO fiber_splicing_reports (
            id, work_order_id, report_date, team_lead, vehicle_route, time_arrived,
            ticket_no, splicer_name, closure_location_gps, failure_point_desc,
            manipulations_made, route_segment, otdr_distance_meters, leftover_materials
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          reportId,
          work_order_id || null,
          reportDate,
          req.user.fullname || req.user.username || 'System User',
          cleanVehicleRoute,
          cleanTimeArrived,
          cleanTicketNo,
          cleanSplicer,
          cleanLocation,
          cleanFailure,
          cleanManipulations,
          cleanRouteSegment,
          distance,
          JSON.stringify(savedLeftovers)
        );
      }

      if (workOrder && workOrder.status !== 'Fulfilled') {
        db.prepare("UPDATE work_orders SET status = 'Fulfilled', leftover_materials = ? WHERE id = ?")
          .run(JSON.stringify(savedLeftovers), workOrder.id);
        if (workOrder.ticket_id) {
          writeAuditLog({
            actorUserId: req.user.id,
            actorLabel: req.user.fullname || req.user.username || 'Staff',
            entityType: 'ticket',
            entityId: workOrder.ticket_id,
            action: 'work_order_completed',
            oldValue: { status: workOrder.status },
            newValue: { status: 'Fulfilled', work_order_id: workOrder.id }
          });
          const linkedTicket = db.prepare('SELECT status FROM tickets WHERE id = ?').get(workOrder.ticket_id);
          const normalizedStatus = String(linkedTicket?.status || '').trim().toLowerCase();
          if (linkedTicket && !['closed', 'resolved'].includes(normalizedStatus)) {
            const ticketUpdate = db.prepare("UPDATE tickets SET status = 'Resolved' WHERE id = ? AND status IS ?")
              .run(workOrder.ticket_id, linkedTicket.status);
            if (ticketUpdate.changes === 1) {
              writeAuditLog({
                actorUserId: req.user.id,
                actorLabel: req.user.fullname || req.user.username || 'Staff',
                entityType: 'ticket',
                entityId: workOrder.ticket_id,
                action: 'ticket_status_updated',
                oldValue: { status: linkedTicket.status },
                newValue: { status: 'Resolved' }
              });
            }
          }
        }
      }
      // Field reports are part of the evidence trail for a resolved ticket, so
      // filing one is recorded even when no work order was attached.
      if (!existingReport) {
        writeAuditLog({
          actorUserId: req.user.id,
          actorLabel: req.user.fullname || req.user.username || 'Staff',
          entityType: 'fiber_report',
          entityId: reportId,
          action: 'fiber_report_filed',
          oldValue: null,
          newValue: {
            report_date: reportDate,
            work_order_id: work_order_id || null,
            ticket_no: cleanTicketNo,
            otdr_distance_meters: distance,
            closure_location: cleanLocation
          }
        });
      }
      return { id: reportId, reportAlreadyExists: Boolean(existingReport), workOrder };
    });
    result = submitReport();
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The report could not be saved because a linked record is invalid.' });
    }
    logServerError('fiber_report_submission_failed', error, req);
    return res.status(500).json({ message: 'The fiber report could not be saved.' });
  }

  if (result.materialError) {
    return res.status(result.materialError.status).json({ message: result.materialError.message });
  }
  if (result.workOrder?.ticket_id && result.workOrder.status !== 'Fulfilled') {
    const recipients = db.prepare(`
      SELECT email FROM users
      WHERE (roles LIKE '%\"NOC\"%' OR roles LIKE '%\"Customer Service\"%')
        AND email IS NOT NULL AND email <> ''
    `).all();
    const emails = recipients.map((person) => person.email).join(',');
    if (emails) sendEmail(emails, 'Field Work Order Resolved', `Work Order ${result.workOrder.id} has been fulfilled for related Ticket ${result.workOrder.ticket_id}. Review the ticket record for its current status.`);
  }

  emitChange(req);
  res.status(result.reportAlreadyExists ? 200 : 201).json({
    id: result.id,
    message: result.workOrder?.status === 'Fulfilled'
      ? 'Fiber report attached to the already fulfilled work order; inventory was not adjusted again.'
      : result.workOrder
        ? 'Fiber report saved, leftover stock reconciled, and the associated work order marked fulfilled.'
        : 'Fiber restoration and splicing report submitted successfully.'
  });
});

export default router;
