/**
 * tickets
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
import { parseJsonStringArray } from '../../shared/safeJson.js';
import { listAuditLogs, writeAuditLog } from '../services/auditLog.js';
import { syncUpcomingPaymentNotifications } from '../services/paymentReminders.js';
import { normalizeLeftoverMaterials, reconcileWorkOrderMaterials } from '../services/workOrderMaterials.js';
import { findUniqueCustomerByLegacyIdentifiers } from '../services/customerMatching.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import {
  getCustomerGroupPath,
  getCustomerIdsInGroup,
  linkTicketToScope
} from '../services/customerGroups.js';
import {
  applyTicketDowntimeCredits,
  getTicketDowntimeStats,
  previewTicketDowntimeCredits,
  getElapsedSeconds,
  normalizeIsoDateTime,
  recordClosedTicketDowntime
} from '../services/customerDowntime.js';

const router = express.Router();
const CAN_VIEW_TICKETS = ['Customer Service', 'NOC', 'HOD NOC', 'HOD Fiber'];
const CAN_CREATE_TICKETS = ['Customer Service', 'NOC'];
const CAN_ESCALATE_TICKETS = ['Customer Service', 'NOC', 'HOD NOC'];
const CAN_CLOSE_TICKETS = ['Customer Service', 'NOC', 'HOD NOC'];
const CAN_VIEW_WORK_ORDERS = ['Customer Service', 'NOC', 'HOD NOC', 'Fiber', 'HOD Fiber'];
const CAN_COMPLETE_WORK_ORDERS = ['NOC', 'HOD NOC', 'Fiber', 'HOD Fiber'];
const CAN_ACCESS_CC_REPORTS = ['Customer Service'];
const CAN_DISPATCH_WORK_ORDER = ['NOC', 'HOD NOC', 'HOD Fiber'];
const CAN_APPLY_DOWNTIME_CREDIT = ['Customer Service', 'Accounting', 'Admin', 'NOC', 'HOD NOC', 'HOD Fiber'];
const TICKET_STATUS_OVERRIDE_ROLES = new Set(['Management', 'GM', 'Dev']);
const DISPATCHABLE_TICKET_STATUSES = new Set(['open', 'escalated', 'on hold']);
const ESCALATABLE_TICKET_STATUSES = new Set(['open', 'on hold']);
const TICKET_ACTIVITY_ACTIONS = new Set([
  'ticket_created', 'ticket_escalated', 'work_order_dispatched', 'work_order_completed', 'ticket_status_updated'
]);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const MAX_WORK_ORDER_OBJECTIVE_LENGTH = 200;
const MAX_WORK_ORDER_LOCATION_LENGTH = 300;

function emitChange(req) {
  req.io?.emit('erp-data-changed');
}

function validIsoDate(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

router.get('/', authenticateToken, requireRoles(CAN_VIEW_TICKETS), (_req, res) => {
  const tickets = db.prepare(`
    SELECT tickets.id, tickets.external_ref, tickets.scope_group_id, tickets.customer_name,
      tickets.title, tickets.description, tickets.category, tickets.priority, tickets.status,
      tickets.date_received, tickets.time_received, tickets.customer_ip, tickets.query_type,
      tickets.location, tickets.resolution_datetime,
      tickets.mttr, tickets.resolution_by, tickets.customer_feedback, tickets.closure_notes,
      tickets.is_full_outage, tickets.outage_start_at, tickets.outage_restored_at,
      count(DISTINCT ticket_links.customer_id) AS affected_customer_count
    FROM tickets
    LEFT JOIN ticket_customer_links AS ticket_links ON ticket_links.ticket_id = tickets.id
    GROUP BY tickets.id
    ORDER BY tickets.created_at DESC, tickets.id DESC
  `).all();
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(tickets.map((ticket) => {
    const scopeGroupIds = db.prepare('SELECT group_id FROM ticket_scope_groups WHERE ticket_id = ? ORDER BY created_at, group_id')
      .all(ticket.id).map((row) => row.group_id);
    const effectiveScopeIds = scopeGroupIds.length ? scopeGroupIds : (ticket.scope_group_id ? [ticket.scope_group_id] : []);
    const scopeGroupPath = effectiveScopeIds.map((id) => getCustomerGroupPath(id)).filter(Boolean).join('; ');
    const downtimeStats = getTicketDowntimeStats(ticket);
    return {
      id: ticket.id,
      external_ref: ticket.external_ref,
      customer_name: ticket.customer_name,
      title: ticket.title,
      description: ticket.description,
      date_received: ticket.date_received,
      time_received: ticket.time_received,
      category: ticket.category,
      priority: ticket.priority,
      status: ticket.status,
      customer_ip: ticket.customer_ip,
      query_type: ticket.query_type,
      location: ticket.location,
      resolution_datetime: ticket.resolution_datetime,
      mttr: ticket.mttr,
      resolution_by: ticket.resolution_by,
      customer_feedback: ticket.customer_feedback,
      closure_notes: ticket.closure_notes,
      is_full_outage: ticket.is_full_outage,
      outage_start_at: ticket.outage_start_at,
      outage_restored_at: ticket.outage_restored_at,
      affected_customer_count: ticket.affected_customer_count,
      scope_group_path: scopeGroupPath,
      downtime_seconds: downtimeStats.downtime_seconds,
      downtime_record_count: downtimeStats.downtime_record_count,
      downtime_credit_applied_count: downtimeStats.downtime_credit_applied_count
    };
  }));
});

router.get('/:id/activity', authenticateToken, requireRoles(CAN_VIEW_TICKETS), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const ticket = db.prepare('SELECT id FROM tickets WHERE id = ?').get(req.params.id);
  if (!ticket) return res.status(404).json({ message: 'Ticket not found.' });

  try {
    const activity = listAuditLogs({ entityType: 'ticket', entityId: ticket.id, limit: 50 })
      .filter((entry) => TICKET_ACTIVITY_ACTIONS.has(entry.action))
      .reverse()
      .map((entry) => {
        const oldValue = entry.old_value && typeof entry.old_value === 'object' && !Array.isArray(entry.old_value)
          ? entry.old_value
          : {};
        const newValue = entry.new_value && typeof entry.new_value === 'object' && !Array.isArray(entry.new_value)
          ? entry.new_value
          : {};
        return {
          id: String(entry.id),
          action: entry.action,
          actor_label: String(entry.actor_label || 'System').slice(0, 120),
          created_at: entry.created_at,
          from_status: typeof oldValue.status === 'string' ? oldValue.status.slice(0, 80) : null,
          to_status: typeof newValue.status === 'string' ? newValue.status.slice(0, 80) : null,
          category: typeof newValue.category === 'string' ? newValue.category.slice(0, 120) : null,
          priority: typeof newValue.priority === 'string' ? newValue.priority.slice(0, 40) : null,
          work_order_id: typeof newValue.work_order_id === 'string' ? newValue.work_order_id.slice(0, 160) : null
        };
      });
    return res.json(activity);
  } catch (error) {
    logServerError('ticket_activity_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Ticket activity could not be loaded.' });
  }
});

router.post('/', authenticateToken, requireRoles(CAN_CREATE_TICKETS), (req, res) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
  if (!body) return res.status(400).json({ message: 'Ticket request must be a JSON object.' });
  const {
    customer_id, customer_name, title, description, category, priority,
    date_received, time_received, customer_ip, query_type, location,
    service_type, whatsapp_sos_sent, assigned_to, scope_group_id, scope_group_ids,
    is_full_outage, outage_start_at
  } = body;
  const requestedGroupIds = [...new Set([
    ...(Array.isArray(scope_group_ids) ? scope_group_ids : []),
    scope_group_id
  ].map((id) => String(id || '').trim()).filter(Boolean))];
  const scopeGroups = requestedGroupIds.map((id) => db.prepare('SELECT id, name FROM customer_groups WHERE id = ?').get(id));
  if (scopeGroups.some((group) => !group)) return res.status(400).json({ message: 'One or more selected impact groups were not found.' });
  const scopeGroupPaths = scopeGroups.map((group) => getCustomerGroupPath(group.id));

  const rawName = String(customer_name || '').trim();
  const cleanName = rawName || (scopeGroupPaths.length ? scopeGroupPaths.join('; ') : 'Unidentified customer');
  const cleanTitle = String(title || query_type || '').trim() || 'Customer query';
  const cleanCategory = String(category || query_type || '').trim() || 'General inquiry';
  const cleanPriority = String(priority || 'Medium').trim() || 'Medium';
  const receivedDate = date_received ? validIsoDate(date_received) : getBusinessDateIso();
  if (!receivedDate) return res.status(400).json({ message: 'Enter a valid date received.' });

  const linkedCustomer = customer_id
    ? db.prepare('SELECT id FROM customers WHERE id = ?').get(customer_id)
    : findUniqueCustomerByLegacyIdentifiers(rawName, customer_ip);
  if (customer_id && !linkedCustomer) return res.status(400).json({ message: 'Selected customer profile was not found.' });
  if (linkedCustomer && scopeGroups.length > 0
    && !scopeGroups.some((group) => getCustomerIdsInGroup(group.id).includes(linkedCustomer.id))) {
    return res.status(400).json({ message: 'The reporting customer must belong to at least one selected impact group.' });
  }
  const fullOutage = is_full_outage === true || is_full_outage === 1 || ['1', 'true'].includes(String(is_full_outage || '').toLowerCase());
  const outageStartAt = fullOutage ? normalizeIsoDateTime(outage_start_at) : null;
  if (fullOutage && !outageStartAt) {
    return res.status(400).json({ message: 'Enter the actual date and time the full outage began.' });
  }
  if (fullOutage && requestedGroupIds.length === 0 && !linkedCustomer) {
    return res.status(400).json({ message: 'A full-outage record needs a linked customer or affected group.' });
  }
  const locationLabel = String(location || '').trim() || scopeGroupPaths.join('; ');

  try {
    const createTicket = db.transaction(() => {
      const ticketId = generateId('ticket', 'TKT');
      db.prepare(`
        INSERT INTO tickets (
          id, customer_id, scope_group_id, customer_name, title, description, category, priority, status,
          date_received, time_received, customer_ip, query_type, location, service_type,
          opened_by, whatsapp_sos_sent, assigned_to, is_full_outage, outage_start_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        ticketId,
        linkedCustomer?.id || null,
        requestedGroupIds[0] || null,
        cleanName,
        cleanTitle,
        String(description || '').trim(),
        cleanCategory,
        cleanPriority,
        receivedDate,
        String(time_received || '').trim(),
        String(customer_ip || '').trim(),
        String(query_type || '').trim(),
        locationLabel,
        String(service_type || 'FTTH').trim(),
        req.user.fullname || req.user.username || 'System',
        whatsapp_sos_sent ? 1 : 0,
        String(assigned_to || '').trim(),
        fullOutage ? 1 : 0,
        outageStartAt
      );
      linkTicketToScope(ticketId, { customerId: linkedCustomer?.id || null, groupIds: requestedGroupIds });
      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'Staff',
        entityType: 'ticket',
        entityId: ticketId,
        action: 'ticket_created',
        newValue: { status: 'Open', category: cleanCategory, priority: cleanPriority }
      });
      const affectedCustomerCount = db.prepare('SELECT count(*) AS count FROM ticket_customer_links WHERE ticket_id = ?').get(ticketId).count;
      return { ticketId, affectedCustomerCount };
    });
    const { ticketId, affectedCustomerCount } = createTicket();
    const warnings = [];
    if (!linkedCustomer && (rawName || String(customer_ip || '').trim())) {
      warnings.push('No reporting customer profile was linked. Check the name and IP; selected impact groups may still link affected customers.');
    }
    // Broadcast failures happen after commit and must not make a saved ticket
    // look unsaved, otherwise users may accidentally create duplicates.
    try { emitChange(req); } catch (error) {
      logServerError('ticket_creation_notification_failed', error, req);
      warnings.push('The query was saved, but live updates could not be sent to other sessions.');
    }
    res.status(201).json({
      id: ticketId,
      warnings,
      scope_group_id: requestedGroupIds[0] || null,
      scope_group_ids: requestedGroupIds,
      scope_group_paths: scopeGroupPaths,
      affected_customer_count: affectedCustomerCount,
      is_full_outage: fullOutage ? 1 : 0,
      outage_start_at: outageStartAt
    });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The ticket could not be saved because a linked record is invalid.' });
    }
    logServerError('ticket_creation_failed', error, req);
    res.status(500).json({ message: 'The ticket could not be saved.' });
  }
});

router.patch('/:id/escalate', authenticateToken, requireRoles(CAN_ESCALATE_TICKETS), (req, res) => {
  let outcome;
  try {
    const escalateTicket = db.transaction(() => {
      const ticket = db.prepare('SELECT id, status, priority, customer_name FROM tickets WHERE id = ?').get(req.params.id);
      if (!ticket) return { notFound: true };

      const currentStatus = String(ticket.status || '').trim().toLowerCase();
      if (currentStatus === 'escalated') return { alreadyEscalated: true, ticket };
      if (!ESCALATABLE_TICKET_STATUSES.has(currentStatus)) return { conflict: true };

      const update = db.prepare(`
        UPDATE tickets SET status = 'Escalated', priority = 'High'
        WHERE id = ? AND lower(trim(coalesce(status, ''))) IN ('open', 'on hold')
      `).run(ticket.id);
      if (update.changes !== 1) {
        const latest = db.prepare('SELECT id, status, priority, customer_name FROM tickets WHERE id = ?').get(ticket.id);
        return latest && String(latest.status || '').trim().toLowerCase() === 'escalated'
          ? { alreadyEscalated: true, ticket: latest }
          : { conflict: true };
      }

      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'Staff',
        entityType: 'ticket',
        entityId: ticket.id,
        action: 'ticket_escalated',
        oldValue: { status: ticket.status },
        newValue: { status: 'Escalated', priority: 'High' }
      });
      return { ticket, updated: true };
    });
    outcome = escalateTicket.immediate();
  } catch (error) {
    logServerError('ticket_escalation_failed', error, req);
    return res.status(500).json({ message: 'The ticket could not be escalated.' });
  }

  if (outcome.notFound) return res.status(404).json({ message: 'Ticket not found.' });
  if (outcome.conflict) return res.status(409).json({ message: 'Only open or on-hold tickets can be escalated.' });
  if (outcome.alreadyEscalated) return res.json({ message: 'Ticket is already escalated.' });

  const managers = db.prepare(`
    SELECT email FROM users
    WHERE (roles LIKE '%"Management"%' OR roles LIKE '%"GM"%')
      AND email IS NOT NULL AND email <> ''
  `).all();
  const emails = managers.map((manager) => manager.email).join(',');
  if (emails) {
    sendEmail(emails, `URGENT ESCALATION: Ticket ${outcome.ticket.id}`, `Ticket for ${outcome.ticket.customer_name} has been escalated by ${req.user.fullname || req.user.username}. Immediate attention required.`);
  }
  emitChange(req);
  return res.json({ message: 'Ticket escalated.' });
});

router.post('/:id/convert-to-work-order', authenticateToken, requireRoles(CAN_DISPATCH_WORK_ORDER), (req, res) => {
  const input = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const rawTeamId = typeof input.team_id === 'string' ? input.team_id : '';
  const rawObjective = typeof input.objective === 'string' ? input.objective : '';
  const rawLocation = typeof input.location === 'string' ? input.location : '';
  const teamId = rawTeamId.trim();
  const cleanObjective = rawObjective.trim();
  const cleanLocation = rawLocation.trim();
  const untrackedMaterials = input.assigned_materials;
  if (!teamId || !cleanObjective) {
    return res.status(400).json({ message: 'Select a field team and provide a work-order objective.' });
  }
  if (teamId.length > 160 || cleanObjective.length > MAX_WORK_ORDER_OBJECTIVE_LENGTH
    || cleanLocation.length > MAX_WORK_ORDER_LOCATION_LENGTH
    || CONTROL_CHARACTERS.test(rawTeamId) || CONTROL_CHARACTERS.test(rawObjective) || CONTROL_CHARACTERS.test(rawLocation)) {
    return res.status(400).json({ message: 'Work-order team, objective, or location text is invalid or too long.' });
  }
  if (untrackedMaterials !== undefined && (!Array.isArray(untrackedMaterials) || untrackedMaterials.length > 0)) {
    return res.status(400).json({ message: 'Request materials through a linked inventory requisition so stock is tracked correctly.' });
  }

  let result;
  try {
    const dispatch = db.transaction(() => {
      const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(req.params.id);
      if (!ticket) return { notFound: true };

      const existing = db.prepare('SELECT id FROM work_orders WHERE ticket_id = ? ORDER BY created_at DESC LIMIT 1').get(ticket.id);
      if (existing) return { id: existing.id, alreadyDispatched: true };

      if (!DISPATCHABLE_TICKET_STATUSES.has(String(ticket.status || '').trim().toLowerCase())) {
        return { conflict: true, message: 'Only open, escalated, or on-hold tickets without an existing work order can be dispatched.' };
      }

      const team = db.prepare('SELECT * FROM daily_teams WHERE id = ? AND is_active = 1').get(teamId);
      if (!team) return { invalidTeam: true };

      const workOrderId = generateId('work_order', 'WO');
      db.prepare(`
        INSERT INTO work_orders (id, ticket_id, team_id, objective, location, assigned_materials, status)
        VALUES (?, ?, ?, ?, ?, ?, 'Assigned')
      `).run(workOrderId, ticket.id, team.id, cleanObjective, cleanLocation || ticket.location || 'On-Site Location', '[]');
      db.prepare("UPDATE tickets SET status = 'Converted to Work Order' WHERE id = ?").run(ticket.id);
      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'Staff',
        entityType: 'ticket',
        entityId: ticket.id,
        action: 'work_order_dispatched',
        oldValue: { status: ticket.status },
        newValue: { status: 'Converted to Work Order', work_order_id: workOrderId }
      });
      return { id: workOrderId, team, objective: cleanObjective, location: cleanLocation || ticket.location || 'On-Site Location' };
    });
    result = dispatch();
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The work order could not be created because a linked record is invalid.' });
    }
    logServerError('work_order_dispatch_failed', error, req);
    return res.status(500).json({ message: 'The work order could not be created.' });
  }

  if (result.notFound) return res.status(404).json({ message: 'Ticket not found.' });
  if (result.invalidTeam) return res.status(400).json({ message: 'The selected field team is not active.' });
  if (result.conflict) return res.status(409).json({ message: result.message });
  if (result.alreadyDispatched) return res.json({ id: result.id, message: 'A work order already exists for this ticket.' });

  const members = parseJsonStringArray(result.team.member_ids);
  const staffIds = [...new Set([result.team.leader_id, ...members].filter(Boolean))];
  if (staffIds.length > 0) {
    const staff = db.prepare(`SELECT id, email FROM users WHERE id IN (${staffIds.map(() => '?').join(',')})`).all(...staffIds);
    for (const person of staff) {
      db.prepare("INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, 'Work Order')")
        .run(person.id, 'New Work Order', `Assigned ${result.id}: ${result.objective}`);
    }
    const emails = staff.filter((person) => person.email).map((person) => person.email).join(',');
    if (emails) sendEmail(emails, 'New Work Order Dispatch', `Your team (${result.team.name}) has been assigned Work Order ${result.id}: ${result.objective} at ${result.location}.`);
  }

  emitChange(req);
  res.status(201).json({ id: result.id });
});

router.get('/work-orders/list', authenticateToken, requireRoles(CAN_VIEW_WORK_ORDERS), (_req, res) => {
  const workOrders = db.prepare(`
    SELECT id, ticket_id, deployment_id, team_id, objective, location, assigned_materials, status
    FROM work_orders ORDER BY created_at DESC, id DESC
  `).all();
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(workOrders);
});

router.patch('/work-orders/:id/complete', authenticateToken, requireRoles(CAN_COMPLETE_WORK_ORDERS), (req, res) => {
  const submittedLeftovers = req.body.leftover_materials;
  const normalizedLeftovers = normalizeLeftoverMaterials(
    submittedLeftovers === undefined ? [] : submittedLeftovers
  );
  if (!normalizedLeftovers.ok) {
    return res.status(normalizedLeftovers.status).json({ message: normalizedLeftovers.message });
  }
  const rawReturnToInventory = req.body.return_to_inventory;
  if (rawReturnToInventory !== undefined && ![true, false, 0, 1].includes(rawReturnToInventory)) {
    return res.status(400).json({ message: 'Choose whether leftover materials should be returned to inventory.' });
  }
  const returnToInventory = rawReturnToInventory === true || rawReturnToInventory === 1;

  let result;
  try {
    const complete = db.transaction(() => {
      const workOrder = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(req.params.id);
      if (!workOrder) return { notFound: true };
      if (workOrder.status === 'Fulfilled') return { alreadyCompleted: true };

      const reconciliation = reconcileWorkOrderMaterials(
        db, workOrder, normalizedLeftovers.items, returnToInventory
      );
      if (!reconciliation.ok) return { materialError: reconciliation };

      db.prepare("UPDATE work_orders SET status = 'Fulfilled', leftover_materials = ? WHERE id = ?")
        .run(JSON.stringify(reconciliation.items), workOrder.id);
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
      return { workOrder };
    });
    result = complete();
  } catch (error) {
    logServerError('work_order_completion_failed', error, req);
    return res.status(500).json({ message: 'The work order could not be completed.' });
  }

  if (result.notFound) return res.status(404).json({ message: 'Work order not found.' });
  if (result.materialError) {
    return res.status(result.materialError.status).json({ message: result.materialError.message });
  }
  if (result.alreadyCompleted) return res.json({ message: 'Work order was already fulfilled.' });

  const workOrder = result.workOrder;
  if (workOrder.ticket_id) {
    const supportUsers = db.prepare(`
      SELECT email FROM users
      WHERE (roles LIKE '%"NOC"%' OR roles LIKE '%"Customer Service"%')
        AND email IS NOT NULL AND email <> ''
    `).all();
    const emails = supportUsers.map((person) => person.email).join(',');
    if (emails) {
      sendEmail(emails, 'Field Work Order Resolved', `Work Order ${workOrder.id} has been fulfilled for related Ticket ${workOrder.ticket_id}. Review the ticket record for its current status.`);
    }
  }
  emitChange(req);
  res.json({ message: 'Work order fulfilled.' });
});

router.patch('/:id/close', authenticateToken, requireRoles(CAN_CLOSE_TICKETS), (req, res) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
  if (!body) return res.status(400).json({ message: 'Ticket update must be a JSON object.' });
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(req.params.id);
  if (!ticket) return res.status(404).json({ message: 'Ticket not found.' });
  const requestedStatus = body.status || 'Closed';
  if (!['Closed', 'Resolved'].includes(requestedStatus)) {
    return res.status(400).json({ message: 'Ticket status must be Closed or Resolved.' });
  }

  const currentStatus = String(ticket.status || '').trim().toLowerCase();
  if (currentStatus === 'closed') return res.status(409).json({ message: 'Closed tickets cannot be edited.' });
  const userRoles = parseJsonStringArray(req.user.roles);
  const canOverrideTicketStatus = userRoles.some((role) => TICKET_STATUS_OVERRIDE_ROLES.has(role));
  if (!canOverrideTicketStatus && (currentStatus !== 'resolved' || requestedStatus !== 'Closed')) {
    return res.status(403).json({ message: 'Customer Service and NOC can close resolved tickets; management is required to resolve an open ticket.' });
  }

  const isFullOutage = body.is_full_outage === undefined
    ? Boolean(ticket.is_full_outage)
    : (body.is_full_outage === true || body.is_full_outage === 1
      || ['1', 'true'].includes(String(body.is_full_outage || '').toLowerCase()));
  const outageStartAt = isFullOutage
    ? normalizeIsoDateTime(Object.hasOwn(body, 'outage_start_at') ? body.outage_start_at : ticket.outage_start_at)
    : null;
  const outageRestoredAt = isFullOutage
    ? normalizeIsoDateTime(Object.hasOwn(body, 'outage_restored_at') ? body.outage_restored_at : ticket.outage_restored_at)
    : null;
  if (isFullOutage && !outageStartAt) {
    return res.status(400).json({ message: 'Enter the actual date and time the full outage began.' });
  }
  if (isFullOutage && !outageRestoredAt) {
    return res.status(400).json({ message: 'Enter the date and time service was restored before closing this full-outage ticket.' });
  }
  if (isFullOutage && getElapsedSeconds(outageStartAt, outageRestoredAt) === null) {
    return res.status(400).json({ message: 'Service restoration must be later than the full-outage start time.' });
  }

  const outageRecords = db.prepare('SELECT * FROM customer_downtime_records WHERE ticket_id = ?').all(ticket.id);
  const hasAppliedCredits = outageRecords.some((record) => record.credit_applied_at);
  const outageChanged = Boolean(ticket.is_full_outage) !== isFullOutage
    || (isFullOutage && (
      normalizeIsoDateTime(ticket.outage_start_at) !== outageStartAt
      || normalizeIsoDateTime(ticket.outage_restored_at) !== outageRestoredAt
    ));
  if (hasAppliedCredits && outageChanged) {
    return res.status(409).json({ message: 'Downtime credits have already been applied; the outage interval can no longer be changed.' });
  }

  const { resolution_datetime, mttr, customer_feedback, closure_notes, resolution_by } = body;
  try {
    const closeTicket = db.transaction(() => {
      db.prepare(`
        UPDATE tickets
        SET status = ?, resolution_datetime = ?, mttr = ?, resolution_by = ?,
            customer_feedback = ?, closure_notes = ?, ticket_closed_by = ?,
            is_full_outage = ?, outage_start_at = ?, outage_restored_at = ?
        WHERE id = ?
      `).run(
        requestedStatus,
        String(resolution_datetime || new Date().toISOString().replace('T', ' ').slice(0, 19)),
        String(mttr || ''),
        String(resolution_by || ''),
        String(customer_feedback || ''),
        String(closure_notes || ''),
        req.user.fullname || req.user.username || 'System',
        isFullOutage ? 1 : 0,
        outageStartAt,
        outageRestoredAt,
        ticket.id
      );
      if (isFullOutage) recordClosedTicketDowntime(ticket.id);
      else if (outageRecords.length > 0) db.prepare('DELETE FROM customer_downtime_records WHERE ticket_id = ?').run(ticket.id);
      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'Staff',
        entityType: 'ticket',
        entityId: ticket.id,
        action: 'ticket_status_updated',
        oldValue: { status: ticket.status },
        newValue: { status: requestedStatus }
      });
    });
    closeTicket();
  } catch (error) {
    logServerError('ticket_closure_failed', error, req);
    return res.status(500).json({ message: 'The ticket could not be closed.' });
  }
  emitChange(req);
  res.json({ message: 'Ticket updated.', is_full_outage: isFullOutage ? 1 : 0 });
});

router.get('/:id/downtime-credit-preview', authenticateToken, requireRoles(CAN_APPLY_DOWNTIME_CREDIT), (req, res) => {
  try {
    const result = previewTicketDowntimeCredits(req.params.id);
    if (result.notFound) return res.status(404).json({ message: 'Ticket not found.' });
    if (result.invalid) return res.status(400).json({ message: result.message });
    return res.json(result);
  } catch (error) {
    logServerError('downtime_credit_preview_failed', error, req);
    return res.status(500).json({ message: 'The downtime review could not be loaded.' });
  }
});

router.post('/:id/apply-downtime-credit', authenticateToken, requireRoles(CAN_APPLY_DOWNTIME_CREDIT), (req, res) => {
  try {
    const result = applyTicketDowntimeCredits(req.params.id, req.user.fullname || req.user.username || 'System', req.user.id);
    if (result.notFound) return res.status(404).json({ message: 'Ticket not found.' });
    if (result.invalid) return res.status(400).json({ message: result.message });
    if (!result.alreadyApplied) {
      try {
        syncUpcomingPaymentNotifications(req.io);
      } catch (error) {
        logServerError('payment_reminders_could_not_be_refreshed_after_downtime_credit', error, req);
      }
      emitChange(req);
    }
    const message = result.alreadyApplied
      ? 'Downtime credits for this ticket were already reviewed and applied.'
      : `Applied reviewed downtime for ${result.processedCustomers} customer(s); extended ${result.extendedCustomers} due date(s) by ${result.totalDaysAdded} day(s).`;
    return res.json({ message, ...result });
  } catch (error) {
    logServerError('downtime_credit_application_failed', error, req);
    return res.status(500).json({ message: 'Downtime credits could not be applied.' });
  }
});

// Draft counts are deliberately limited to this representative's audited ticket
// events; they are not a substitute for unrecorded calls, payments or social activity.
router.get('/cc-reports/ticket-counts', authenticateToken, requireRoles(CAN_ACCESS_CC_REPORTS), (req, res) => {
  const date = validIsoDate(req.query.date);
  if (!date) return res.status(400).json({ message: 'Enter a valid report date.' });
  // Audit timestamps are UTC. Business days in Africa/Lagos start at 23:00 UTC.
  const rows = db.prepare(`
    SELECT action, entity_id, new_value_json FROM audit_logs
    WHERE actor_user_id = ? AND entity_type = 'ticket'
      AND created_at >= datetime(?, '-1 hour')
      AND created_at < datetime(?, '+1 day', '-1 hour')
      AND action IN ('ticket_created', 'ticket_escalated', 'ticket_status_updated')
  `).all(req.user.id, date, date);
  const created = new Set();
  const escalated = new Set();
  const closed = new Set();
  for (const row of rows) {
    if (row.action === 'ticket_created') created.add(row.entity_id);
    if (row.action === 'ticket_escalated') escalated.add(row.entity_id);
    if (row.action === 'ticket_status_updated') {
      try {
        if (JSON.parse(row.new_value_json)?.status === 'Closed') closed.add(row.entity_id);
      } catch { /* Ignore malformed legacy event payloads. */ }
    }
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ date, ticketing: { new: created.size, resolved: closed.size, escalated: escalated.size } });
});

router.get('/cc-reports', authenticateToken, requireRoles(CAN_ACCESS_CC_REPORTS), (_req, res) => {
  const reports = db.prepare(`
    SELECT id, fullname, report_date, channels_json, interaction_log,
      ticketing_json, financial_json, social_json, summary_json
    FROM customer_care_reports ORDER BY created_at DESC, id DESC
  `).all();
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(reports);
});

router.post('/cc-reports', authenticateToken, requireRoles(CAN_ACCESS_CC_REPORTS), (req, res) => {
  const reportDate = validIsoDate(req.body.report_date);
  if (!reportDate) return res.status(400).json({ message: 'Enter a valid report date.' });

  try {
    const reportId = generateId('cc_report', 'CCR');
    db.prepare(`
      INSERT INTO customer_care_reports (
        id, user_id, fullname, report_date, channels_json, interaction_log,
        ticketing_json, financial_json, social_json, summary_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      reportId,
      req.user.id,
      req.user.fullname || req.user.username || 'System',
      reportDate,
      JSON.stringify(req.body.channels || {}),
      JSON.stringify(req.body.interactions || []),
      JSON.stringify(req.body.ticketing || {}),
      JSON.stringify(req.body.financial || {}),
      JSON.stringify(req.body.social || {}),
      JSON.stringify(req.body.summary || {})
    );
    // The report is already committed: a failed broadcast must not invite a duplicate retry.
    const warnings = [];
    try { emitChange(req); } catch (error) {
      logServerError('customer_care_report_notification_failed', error, req);
      warnings.push('The report was saved, but live updates could not be sent to other sessions.');
    }
    res.status(201).json({ id: reportId, message: 'Daily customer-care report logged.', ...(warnings.length ? { warnings } : {}) });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The report could not be saved because a linked record is invalid.' });
    }
    logServerError('customer_care_report_creation_failed', error, req);
    res.status(500).json({ message: 'The report could not be saved.' });
  }
});

export default router;
