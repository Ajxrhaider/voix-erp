/**
 * read Access.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getBusinessDateIso } from '../utils/businessDate.js';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-read-access-'));
process.env.DB_PATH = path.join(tempDirectory, 'read-access-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_read_access_secret';

const { default: db } = await import('../db.js');
const { default: inventoryRoutes } = await import('./inventory.js');
const { default: authRoutes } = await import('./auth.js');
const { default: developerChangelogRoutes } = await import('./developerChangelog.js');
const { default: teamRoutes } = await import('./teams.js');
const { default: ticketRoutes } = await import('./tickets.js');

const app = express();
let failLiveUpdates = false;
app.use(express.json());
app.use((req, _res, next) => {
  req.io = { emit() { if (failLiveUpdates) throw new Error('Synthetic live update failure'); } };
  next();
});
app.use('/api/inventory', inventoryRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/admin/developer-changelog', developerChangelogRoutes);
app.use('/api/teams', teamRoutes);
app.use('/api/tickets', ticketRoutes);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let sessionSequence = 0;

function createTestToken(roles, userId = 'EMP-000') {
  const sessionId = `READ-SESSION-${++sessionSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, userId, Date.now());
  return jwt.sign({
    id: userId,
    username: `read-${sessionSequence}`,
    fullname: 'Read Access Test User',
    roles,
    sid: sessionId
  }, process.env.JWT_SECRET);
}

const tokens = {
  customerService: createTestToken(['Customer Service']),
  accounting: createTestToken(['Accounting']),
  admin: createTestToken(['Admin']),
  noc: createTestToken(['NOC']),
  hodNoc: createTestToken(['HOD NOC']),
  hodFiber: createTestToken(['HOD Fiber']),
  fiber: createTestToken(['Fiber']),
  inventory: createTestToken(['Inventory']),
  sales: createTestToken(['Sales']),
  hr: createTestToken(['HR']),
  management: createTestToken(['Management']),
  visitor: createTestToken(['Contractor'])
};

async function api(pathname, { authToken, method = 'GET', body, headers = {} } = {}) {
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...headers,
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function insertUser(id, username, roles, department = 'Operations') {
  db.prepare(`
    INSERT INTO users (id, username, password, fullname, roles, department, is_active)
    VALUES (?, ?, 'synthetic-test-hash', ?, ?, ?, 1)
  `).run(id, username, `Synthetic ${username}`, JSON.stringify(roles), department);
}

insertUser('EMP-READ-REQUESTER', 'read-requester', ['Sales'], 'Sales');
insertUser('EMP-READ-LEAD', 'read-team-lead', ['HOD Fiber'], 'Fiber');
insertUser('EMP-READ-MEMBER', 'read-team-member', ['Fiber'], 'Fiber');
const requesterToken = createTestToken(['Sales'], 'EMP-READ-REQUESTER');

const today = getBusinessDateIso();
db.prepare(`
  INSERT INTO tickets (
    id, external_ref, customer_name, title, description, category, priority, status,
    customer_ip, query_type, location, customer_feedback, closure_notes, service_type,
    opened_by, assigned_to, resolution_datetime, mttr, resolution_by, ticket_closed_by,
    whatsapp_sos_sent, is_full_outage, outage_start_at, outage_restored_at,
    date_received, time_received
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  'TKT-READ-001', 'EXT-READ-001', 'Synthetic Outage Customer', 'Fiber link outage',
  'Customer reports a full fiber outage near the site.', 'Fiber Cut', 'Critical', 'Resolved',
  '10.20.30.40', 'Network outage', 'Ikeja, Lagos', 'Synthetic customer feedback',
  'Synthetic closure notes', 'Enterprise', 'EMP-PRIVATE-OPENER', 'EMP-PRIVATE-ASSIGNEE',
  '2026-11-13T12:00:00.000Z', '2 hours', 'Synthetic technician', 'EMP-PRIVATE-CLOSER',
  1, 1, '2026-11-13T10:00:00.000Z', '2026-11-13T12:00:00.000Z', today, '10:00 AM'
);

db.prepare(`
  INSERT INTO work_orders (
    id, ticket_id, team_id, objective, location, assigned_materials,
    leftover_materials, status
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  'WO-READ-001', 'TKT-READ-001', null, 'Repair the synthetic fiber outage', 'Ikeja, Lagos',
  JSON.stringify([{ itemId: 'INV-READ-001', itemName: 'Synthetic Drop Cable', qty: 2 }]),
  JSON.stringify([{ itemId: 'INV-READ-001', itemName: 'Synthetic Drop Cable', qty: 1 }]), 'Assigned'
);

db.prepare(`
  INSERT INTO daily_teams (id, name, leader_id, member_ids, assigned_vehicle, created_date, is_active)
  VALUES (?, ?, ?, ?, ?, ?, 1)
`).run(
  'TEAM-READ-001', 'Synthetic Fiber Team', 'EMP-READ-LEAD', JSON.stringify(['EMP-READ-MEMBER']),
  'Synthetic Van 01', today
);

db.prepare(`
  INSERT INTO fiber_splicing_reports (
    id, work_order_id, report_date, team_lead, vehicle_route, time_arrived, ticket_no,
    splicer_name, closure_location_gps, failure_point_desc, manipulations_made,
    route_segment, otdr_distance_meters, leftover_materials
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  'FIBER-READ-001', 'WO-READ-001', today, 'Private Team Lead', 'Ikeja to Oregun',
  '10:30', 'TKT-READ-001', 'Synthetic Splicer', '6.6018, 3.3515', 'Damaged fiber joint',
  'Re-spliced and sealed the joint.', 'Private route segment', 250, JSON.stringify([{ itemId: 'INV-READ-001', qty: 1 }])
);

db.prepare(`
  INSERT INTO inventory (id, item_name, category, qty, unit_cost, min_alert_qty)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('INV-READ-001', 'Synthetic Drop Cable', 'Passive Fiber', 12, 5400, 3);
db.prepare(`
  INSERT INTO inventory (id, item_name, category, qty, unit_cost, min_alert_qty)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('INV-READ-LOW', 'Synthetic Low Stock Sleeves', 'Active Equipment', 2, 900, 3);
db.prepare(`
  INSERT INTO inventory (id, item_name, category, qty, unit_cost, min_alert_qty)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('INV-READ-COUNT', 'Synthetic Stocktake Cable', 'Passive Fiber', 12, 700, 3);

db.prepare(`
  INSERT INTO requisitions (
    id, type, requested_by, department, purpose, amount, materials_list,
    approval_stage, work_order_id
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  'REQ-READ-CASH', 'Cash', 'EMP-READ-REQUESTER', 'Sales', 'Synthetic field cash request',
  123456.75, '[]', 'Pending Accounting', null
);
db.prepare(`
  INSERT INTO requisitions (
    id, type, requested_by, department, purpose, amount, materials_list,
    approval_stage, work_order_id
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  'REQ-READ-MATERIALS', 'Materials', 'EMP-READ-REQUESTER', 'Sales', 'Synthetic cable request',
  0, JSON.stringify([{ itemId: 'INV-READ-001', itemName: 'Synthetic Drop Cable', qty: 2 }]),
  'Pending Inventory', 'WO-READ-001'
);
db.prepare(`
  INSERT INTO requisitions (
    id, type, requested_by, department, purpose, amount, materials_list, approval_stage
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('REQ-READ-COMPLETE', 'Cash', 'EMP-READ-REQUESTER', 'Sales', 'Completed synthetic request', 999999, '[]', 'Completed');
db.prepare(`
  INSERT INTO requisitions (
    id, type, requested_by, department, purpose, amount, materials_list, approval_stage
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('REQ-READ-REJECTED', 'Cash', 'EMP-READ-REQUESTER', 'Sales', 'Rejected synthetic request', 888888, '[]', 'Rejected');

db.prepare(`
  INSERT INTO customer_care_reports (
    id, user_id, fullname, report_date, channels_json, interaction_log,
    ticketing_json, financial_json, social_json, summary_json
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  'CCR-READ-001', 'EMP-READ-REQUESTER', 'Synthetic Care Representative', today,
  JSON.stringify({ phone: { success: 4, pending: 1 } }),
  JSON.stringify([{ account_id: 'PRIVATE-ACCOUNT', issue: 'Synthetic issue' }]),
  JSON.stringify({ new: 1, resolved: 2, escalated: 0, top_issues: 'Synthetic issue' }),
  JSON.stringify({ received: 1, value: 2500, methods: 'Transfer', discrepancies: 'NONE' }),
  JSON.stringify({ posts: 0, replies: 0, followers: 0, platforms: '' }),
  JSON.stringify({ highlights: 'Synthetic report', action_items: 'None' })
);

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('ticket and Customer Care report reads enforce role gates and explicit projections', async () => {
  for (const role of ['sales', 'accounting', 'admin']) {
    const deniedTicketRead = await api('/api/tickets', { authToken: tokens[role] });
    assert.equal(deniedTicketRead.status, 403, `${role} cannot enumerate customer-support tickets`);
  }

  const ticketResponse = await api('/api/tickets', { authToken: tokens.customerService });
  assert.equal(ticketResponse.status, 200);
  assert.equal(ticketResponse.headers.get('cache-control'), 'private, no-store');
  const [ticket] = await ticketResponse.json();
  assert.equal(ticket.id, 'TKT-READ-001');
  assert.equal(ticket.customer_name, 'Synthetic Outage Customer');
  assert.equal(ticket.date_received, today);
  assert.equal(ticket.time_received, '10:00 AM');
  assert.equal(ticket.customer_ip, '10.20.30.40');
  assert.equal(ticket.is_full_outage, 1);
  assert.equal(ticket.downtime_seconds, 7200);
  assert.equal(ticket.downtime_record_count, 0);
  assert.equal(ticket.downtime_credit_applied_count, 0);
  assert.deepEqual(Object.keys(ticket).sort(), [
    'id', 'external_ref', 'customer_name', 'title', 'description', 'date_received', 'time_received',
    'category', 'priority', 'status', 'customer_ip', 'query_type', 'location', 'resolution_datetime',
    'mttr', 'resolution_by',
    'customer_feedback', 'closure_notes', 'is_full_outage', 'outage_start_at', 'outage_restored_at',
    'affected_customer_count', 'scope_group_path', 'downtime_seconds', 'downtime_record_count',
    'downtime_credit_applied_count'
  ].sort());
  for (const privateField of [
    'customer_id', 'scope_group_id', 'scope_group_ids', 'scope_group_paths', 'service_type',
    'opened_by', 'assigned_to', 'whatsapp_sos_sent', 'ticket_closed_by', 'created_at',
    'full_downtime_days', 'downtime_days_credited'
  ]) {
    assert.equal(Object.hasOwn(ticket, privateField), false, `ticket projection omits ${privateField}`);
  }

  const deniedReports = await api('/api/tickets/cc-reports', { authToken: tokens.noc });
  assert.equal(deniedReports.status, 403);
  const reportResponse = await api('/api/tickets/cc-reports', { authToken: tokens.customerService });
  assert.equal(reportResponse.status, 200);
  assert.equal(reportResponse.headers.get('cache-control'), 'private, no-store');
  const [report] = await reportResponse.json();
  assert.equal(report.id, 'CCR-READ-001');
  assert.equal(JSON.parse(report.financial_json).value, 2500);
  assert.deepEqual(Object.keys(report).sort(), [
    'id', 'fullname', 'report_date', 'channels_json', 'interaction_log', 'ticketing_json',
    'financial_json', 'social_json', 'summary_json'
  ].sort());
  assert.equal(Object.hasOwn(report, 'user_id'), false, 'report projection omits the internal user foreign key');

  const deniedReportCreate = await api('/api/tickets/cc-reports', {
    authToken: tokens.noc,
    method: 'POST',
    body: { report_date: today }
  });
  assert.equal(deniedReportCreate.status, 403, 'NOC roles cannot create Customer Care report records');

  const createdReportResponse = await api('/api/tickets/cc-reports', {
    authToken: tokens.customerService,
    method: 'POST',
    body: { report_date: today, financial: { value: 100 } }
  });
  assert.equal(createdReportResponse.status, 201);
  const createdReport = await createdReportResponse.json();
  const storedCreatedReport = db.prepare('SELECT user_id, financial_json FROM customer_care_reports WHERE id = ?').get(createdReport.id);
  assert.equal(storedCreatedReport.user_id, 'EMP-000');
  assert.equal(JSON.parse(storedCreatedReport.financial_json).value, 100);
});

test('saved customer care report remains successful when live updates fail', async () => {
  failLiveUpdates = true;
  try {
    const response = await api('/api/tickets/cc-reports', { authToken: tokens.customerService, method: 'POST', body: { report_date: '2026-02-10' } });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.ok(body.warnings?.length);
    assert.ok(db.prepare('SELECT id FROM customer_care_reports WHERE id = ?').get(body.id));
  } finally { failLiveUpdates = false; }
});

test('customer care ticket draft counts use personal audit events and Lagos day boundaries', async () => {
  const insert = db.prepare(`INSERT INTO audit_logs (actor_user_id, entity_type, entity_id, action, new_value_json, created_at)
    VALUES (?, 'ticket', ?, ?, ?, ?)`);
  const add = (actor, id, action, payload, timestamp) => insert.run(actor, id, action, payload, timestamp);
  add('EMP-000', 'A', 'ticket_created', '{}', '2026-02-09 22:59:59');
  add('EMP-000', 'B', 'ticket_created', '{}', '2026-02-09 23:00:00');
  add('EMP-000', 'B', 'ticket_created', '{}', '2026-02-10 09:00:00');
  add('EMP-000', 'B', 'ticket_escalated', '{}', '2026-02-10 09:30:00');
  add('EMP-000', 'B', 'ticket_status_updated', '{"status":"Resolved"}', '2026-02-10 10:00:00');
  add('EMP-000', 'B', 'ticket_status_updated', '{"status":"Closed"}', '2026-02-10 10:30:00');
  add('EMP-000', 'C', 'ticket_status_updated', '{broken', '2026-02-10 11:00:00');
  add('EMP-000', 'D', 'ticket_created', '{}', '2026-02-10 23:00:00');
  add('EMP-READ-REQUESTER', 'E', 'ticket_created', '{}', '2026-02-10 12:00:00');
  const path = '/api/tickets/cc-reports/ticket-counts?date=2026-02-10';
  assert.equal((await api(path, { authToken: tokens.noc })).status, 403);
  const response = await api(path, { authToken: tokens.customerService });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), { date: '2026-02-10', ticketing: { new: 1, resolved: 1, escalated: 1 } });
  for (const date of ['2026-99-99', '2026-02-30', 'invalid']) {
    assert.equal((await api(`/api/tickets/cc-reports/ticket-counts?date=${date}`, { authToken: tokens.customerService })).status, 400);
  }
});

test('ticket and work-order mutations require the right operational role and ticket state', async () => {
  const deniedTicketCreate = await api('/api/tickets', {
    authToken: tokens.sales,
    method: 'POST',
    body: { title: 'Unauthorized ticket', date_received: today }
  });
  assert.equal(deniedTicketCreate.status, 403);

  const createdTicketResponse = await api('/api/tickets', {
    authToken: tokens.customerService,
    method: 'POST',
    body: {
      customer_name: 'Synthetic Ticket Mutation Customer',
      title: 'Synthetic open service issue',
      date_received: today,
      location: 'Ikeja, Lagos',
      description: 'Synthetic role-access test only'
    }
  });
  assert.equal(createdTicketResponse.status, 201);
  const createdTicket = await createdTicketResponse.json();

  const malformedClose = await api(`/api/tickets/${createdTicket.id}/close`, {
    authToken: tokens.management,
    method: 'PATCH',
    body: []
  });
  assert.equal(malformedClose.status, 400);
  assert.equal((await malformedClose.json()).message, 'Ticket update must be a JSON object.');
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(createdTicket.id).status, 'Open');

  const deniedDispatch = await api(`/api/tickets/${createdTicket.id}/convert-to-work-order`, {
    authToken: tokens.sales,
    method: 'POST',
    body: { team_id: 'TEAM-READ-001', objective: 'Unauthorized dispatch' }
  });
  assert.equal(deniedDispatch.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM work_orders WHERE ticket_id = ?').get(createdTicket.id).count, 0);

  const fiberDispatchTicketResponse = await api('/api/tickets', {
    authToken: tokens.customerService,
    method: 'POST',
    body: {
      customer_name: 'Synthetic Fiber Lead Dispatch Customer',
      title: 'Synthetic fiber dispatch test',
      date_received: today,
      location: 'Ikeja, Lagos',
      description: 'Synthetic dispatch authorization test'
    }
  });
  assert.equal(fiberDispatchTicketResponse.status, 201);
  const fiberDispatchTicket = await fiberDispatchTicketResponse.json();
  for (const invalidDispatchBody of [
    { team_id: 'TEAM-READ-001', objective: 'x'.repeat(201) },
    { team_id: 'TEAM-READ-001', objective: 'Malformed allocation input', assigned_materials: '[]' },
    { team_id: 'TEAM-READ-001', objective: 'Objective with a newline\n' },
    { team_id: 'TEAM-READ-001', objective: 'Valid objective', location: 'x'.repeat(301) }
  ]) {
    const invalidFiberDispatch = await api(`/api/tickets/${fiberDispatchTicket.id}/convert-to-work-order`, {
      authToken: tokens.hodFiber,
      method: 'POST',
      body: invalidDispatchBody
    });
    assert.equal(invalidFiberDispatch.status, 400, `dispatch input should be rejected: ${JSON.stringify(invalidDispatchBody)}`);
  }
  assert.equal(db.prepare('SELECT count(*) AS count FROM work_orders WHERE ticket_id = ?').get(fiberDispatchTicket.id).count, 0);

  const fiberLeadDispatch = await api(`/api/tickets/${fiberDispatchTicket.id}/convert-to-work-order`, {
    authToken: tokens.hodFiber,
    method: 'POST',
    body: { team_id: 'TEAM-READ-001', objective: 'Authorized fiber-lead dispatch' }
  });
  assert.equal(fiberLeadDispatch.status, 201, 'the HOD Fiber module access matches its work-order dispatch permission');
  const dispatchedWorkOrder = await fiberLeadDispatch.json();
  const dispatchActivityResponse = await api(`/api/tickets/${fiberDispatchTicket.id}/activity`, { authToken: tokens.hodFiber });
  assert.equal(dispatchActivityResponse.status, 200);
  const dispatchActivity = await dispatchActivityResponse.json();
  assert.deepEqual(dispatchActivity.map((entry) => entry.action), ['ticket_created', 'work_order_dispatched']);
  assert.equal(dispatchActivity[1].from_status, 'Open');
  assert.equal(dispatchActivity[1].to_status, 'Converted to Work Order');
  assert.equal(dispatchActivity[1].work_order_id, dispatchedWorkOrder.id);
  assert.equal(Object.hasOwn(dispatchActivity[1], 'objective'), false, 'activity omits the work-order description');
  db.prepare("UPDATE tickets SET status = 'Closed' WHERE id = ?").run(fiberDispatchTicket.id);
  const completeClosedTicketWorkOrder = await api(`/api/tickets/work-orders/${dispatchedWorkOrder.id}/complete`, {
    authToken: tokens.fiber,
    method: 'PATCH',
    body: { leftover_materials: [], return_to_inventory: false }
  });
  assert.equal(completeClosedTicketWorkOrder.status, 200);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(fiberDispatchTicket.id).status, 'Closed', 'work-order completion must not reopen a closed ticket');
  const closedTicketActivity = await api(`/api/tickets/${fiberDispatchTicket.id}/activity`, { authToken: tokens.hodFiber });
  assert.deepEqual((await closedTicketActivity.json()).map((entry) => entry.action), [
    'ticket_created', 'work_order_dispatched', 'work_order_completed'
  ]);

  const deniedEscalation = await api(`/api/tickets/${createdTicket.id}/escalate`, {
    authToken: tokens.sales, method: 'PATCH'
  });
  assert.equal(deniedEscalation.status, 403);
  const deniedEarlyClose = await api(`/api/tickets/${createdTicket.id}/close`, {
    authToken: tokens.customerService,
    method: 'PATCH',
    body: { status: 'Closed', closure_notes: 'Not resolved yet' }
  });
  assert.equal(deniedEarlyClose.status, 403, 'Customer Service cannot close an unresolved ticket');

  const escalation = await api(`/api/tickets/${createdTicket.id}/escalate`, {
    authToken: tokens.customerService, method: 'PATCH'
  });
  assert.equal(escalation.status, 200);
  const duplicateEscalation = await api(`/api/tickets/${createdTicket.id}/escalate`, {
    authToken: tokens.customerService, method: 'PATCH'
  });
  assert.equal(duplicateEscalation.status, 200);
  assert.equal((await duplicateEscalation.json()).message, 'Ticket is already escalated.');
  assert.equal(db.prepare("SELECT count(*) AS count FROM audit_logs WHERE entity_type = 'ticket' AND entity_id = ? AND action = 'ticket_escalated'").get(createdTicket.id).count, 1);

  const deniedActivity = await api(`/api/tickets/${createdTicket.id}/activity`, { authToken: tokens.sales });
  assert.equal(deniedActivity.status, 403);
  const missingActivity = await api('/api/tickets/TKT-READ-MISSING/activity', { authToken: tokens.customerService });
  assert.equal(missingActivity.status, 404);
  assert.equal(missingActivity.headers.get('cache-control'), 'private, no-store');
  const activityResponse = await api(`/api/tickets/${createdTicket.id}/activity`, { authToken: tokens.customerService });
  assert.equal(activityResponse.status, 200);
  assert.equal(activityResponse.headers.get('cache-control'), 'private, no-store');
  const escalationActivity = await activityResponse.json();
  assert.deepEqual(escalationActivity.map((entry) => entry.action), ['ticket_created', 'ticket_escalated']);
  assert.equal(escalationActivity[0].category, 'General inquiry');
  assert.equal(escalationActivity[0].priority, 'Medium');
  assert.equal(escalationActivity[1].to_status, 'Escalated');
  assert.deepEqual(Object.keys(escalationActivity[0]).sort(), [
    'id', 'action', 'actor_label', 'created_at', 'from_status', 'to_status', 'category', 'priority', 'work_order_id'
  ].sort());
  assert.ok(escalationActivity.every((entry) => !['email', 'phone', 'description', 'amount', 'actor_user_id'].some((field) => Object.hasOwn(entry, field))));

  db.prepare("UPDATE tickets SET status = 'Resolved' WHERE id = ?").run(createdTicket.id);
  const deniedClose = await api(`/api/tickets/${createdTicket.id}/close`, {
    authToken: tokens.sales,
    method: 'PATCH',
    body: { status: 'Closed', closure_notes: 'Unauthorized close' }
  });
  assert.equal(deniedClose.status, 403);
  const closeResolved = await api(`/api/tickets/${createdTicket.id}/close`, {
    authToken: tokens.customerService,
    method: 'PATCH',
    body: { status: 'Closed', closure_notes: 'Synthetic resolved-ticket closure' }
  });
  assert.equal(closeResolved.status, 200);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(createdTicket.id).status, 'Closed');
  const finalActivity = await api(`/api/tickets/${createdTicket.id}/activity`, { authToken: tokens.hodNoc });
  assert.equal(finalActivity.status, 200);
  const finalEvents = await finalActivity.json();
  assert.equal(finalEvents.at(-1).action, 'ticket_status_updated');
  assert.equal(finalEvents.at(-1).from_status, 'Resolved');
  assert.equal(finalEvents.at(-1).to_status, 'Closed');

  const hodNocTicketResponse = await api('/api/tickets', {
    authToken: tokens.customerService,
    method: 'POST',
    body: {
      customer_name: 'Synthetic HOD NOC Closure Customer',
      title: 'Synthetic HOD NOC closure test',
      date_received: today,
      location: 'Ikeja, Lagos',
      description: 'Synthetic closure authorization test'
    }
  });
  assert.equal(hodNocTicketResponse.status, 201);
  const hodNocTicket = await hodNocTicketResponse.json();
  db.prepare("UPDATE tickets SET status = 'Resolved' WHERE id = ?").run(hodNocTicket.id);
  const hodNocClose = await api(`/api/tickets/${hodNocTicket.id}/close`, {
    authToken: tokens.hodNoc,
    method: 'PATCH',
    body: { status: 'Closed', closure_notes: 'Synthetic HOD NOC closure' }
  });
  assert.equal(hodNocClose.status, 200, 'HOD NOC can close a resolved ticket as exposed in its support-module controls');

  const deniedWorkOrderCompletion = await api('/api/tickets/work-orders/WO-READ-001/complete', {
    authToken: tokens.sales,
    method: 'PATCH',
    body: { leftover_materials: [], return_to_inventory: false }
  });
  assert.equal(deniedWorkOrderCompletion.status, 403);
  assert.equal(db.prepare('SELECT status FROM work_orders WHERE id = ?').get('WO-READ-001').status, 'Assigned');
});

test('work-order, daily-team, and fiber-report reads return only operational UI fields', async () => {
  const deniedWorkOrders = await api('/api/tickets/work-orders/list', { authToken: tokens.sales });
  assert.equal(deniedWorkOrders.status, 403);
  const workOrdersResponse = await api('/api/tickets/work-orders/list', { authToken: tokens.fiber });
  assert.equal(workOrdersResponse.status, 200);
  assert.equal(workOrdersResponse.headers.get('cache-control'), 'private, no-store');
  const workOrder = (await workOrdersResponse.json()).find((entry) => entry.id === 'WO-READ-001');
  assert.ok(workOrder, 'fixture work order should appear in the operational list');
  assert.deepEqual(Object.keys(workOrder).sort(), [
    'id', 'ticket_id', 'deployment_id', 'team_id', 'objective', 'location', 'assigned_materials', 'status'
  ].sort());
  assert.equal(workOrder.objective, 'Repair the synthetic fiber outage');
  assert.equal(Object.hasOwn(workOrder, 'leftover_materials'), false);
  assert.equal(Object.hasOwn(workOrder, 'created_at'), false);

  const deniedTeams = await api('/api/teams/daily', { authToken: tokens.sales });
  assert.equal(deniedTeams.status, 403);
  const nocTeamsResponse = await api('/api/teams/daily', { authToken: tokens.noc });
  assert.equal(nocTeamsResponse.status, 200);
  assert.equal(nocTeamsResponse.headers.get('cache-control'), 'private, no-store');
  const [nocTeam] = await nocTeamsResponse.json();
  assert.deepEqual(Object.keys(nocTeam).sort(), ['id', 'name', 'leader_id', 'member_ids', 'assigned_vehicle'].sort());
  const hodNocTeamsResponse = await api('/api/teams/daily', { authToken: tokens.hodNoc });
  const [hodNocTeam] = await hodNocTeamsResponse.json();
  assert.deepEqual(Object.keys(hodNocTeam).sort(), ['id', 'name'].sort());

  const deniedFiberReports = await api('/api/teams/fiber-reports', { authToken: tokens.sales });
  assert.equal(deniedFiberReports.status, 403);
  const reportsResponse = await api('/api/teams/fiber-reports', { authToken: tokens.fiber });
  assert.equal(reportsResponse.status, 200);
  assert.equal(reportsResponse.headers.get('cache-control'), 'private, no-store');
  const [fiberReport] = await reportsResponse.json();
  assert.deepEqual(Object.keys(fiberReport).sort(), [
    'id', 'work_order_id', 'report_date', 'ticket_no', 'splicer_name', 'vehicle_route',
    'failure_point_desc', 'closure_location_gps', 'otdr_distance_meters', 'manipulations_made'
  ].sort());
  for (const privateField of ['team_lead', 'time_arrived', 'route_segment', 'leftover_materials', 'created_at']) {
    assert.equal(Object.hasOwn(fiberReport, privateField), false, `fiber report projection omits ${privateField}`);
  }
});

test('inventory and requisition reads gate roles and minimize cost and approval data', async () => {
  const deniedInventory = await api('/api/inventory', { authToken: tokens.visitor });
  assert.equal(deniedInventory.status, 403);

  const accountingInventoryResponse = await api('/api/inventory', { authToken: tokens.accounting });
  assert.equal(accountingInventoryResponse.status, 200);
  assert.equal(accountingInventoryResponse.headers.get('cache-control'), 'private, no-store');
  const [accountingItem] = await accountingInventoryResponse.json();
  assert.deepEqual(Object.keys(accountingItem).sort(), [
    'id', 'item_name', 'category', 'qty', 'unit_cost', 'min_alert_qty', 'is_low_stock'
  ].sort());
  assert.equal(accountingItem.unit_cost, 5400);
  assert.equal(accountingItem.is_low_stock, 0);
  assert.equal(Object.hasOwn(accountingItem, 'last_updated'), false);

  const salesInventoryResponse = await api('/api/inventory', { authToken: tokens.sales });
  assert.equal(salesInventoryResponse.status, 200, 'all documented staff roles can see stock needed to submit requisitions');
  const salesInventory = await salesInventoryResponse.json();
  const salesItem = salesInventory.find(({ id }) => id === 'INV-READ-001');
  const lowStockItem = salesInventory.find(({ id }) => id === 'INV-READ-LOW');
  assert.deepEqual(Object.keys(salesItem).sort(), ['id', 'item_name', 'qty', 'is_low_stock'].sort());
  assert.equal(salesItem.is_low_stock, 0);
  assert.equal(lowStockItem.is_low_stock, 1, 'operational users receive only a safe low-stock signal');
  for (const costField of ['unit_cost', 'min_alert_qty', 'category', 'last_updated']) {
    assert.equal(Object.hasOwn(lowStockItem, costField), false, `operational inventory projection omits ${costField}`);
  }

  const deniedRequisitions = await api('/api/inventory/requisitions', { authToken: tokens.visitor });
  assert.equal(deniedRequisitions.status, 403);
  const deniedRequisitionCreate = await api('/api/inventory/requisitions', {
    authToken: tokens.visitor,
    method: 'POST',
    body: { type: 'Cash', purpose: 'Unauthorized synthetic request', amount: 999999 }
  });
  assert.equal(deniedRequisitionCreate.status, 403, 'unknown/legacy roles cannot create requisitions through the API');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM requisitions WHERE requested_by = ?').get('EMP-000').count, 0);
  const salesRequisitionsResponse = await api('/api/inventory/requisitions', { authToken: tokens.sales });
  assert.equal(salesRequisitionsResponse.status, 200);
  assert.equal(salesRequisitionsResponse.headers.get('cache-control'), 'private, no-store');
  const salesRequisitions = await salesRequisitionsResponse.json();
  assert.deepEqual(salesRequisitions.map((requisition) => requisition.id).sort(), ['REQ-READ-CASH', 'REQ-READ-MATERIALS']);
  const restrictedCashRequest = salesRequisitions.find((requisition) => requisition.id === 'REQ-READ-CASH');
  assert.equal(Object.hasOwn(restrictedCashRequest, 'amount'), false, 'non-requesters cannot read another department’s cash amount');
  assert.deepEqual(Object.keys(restrictedCashRequest).sort(), [
    'id', 'type', 'requested_by', 'department', 'purpose', 'materials_list', 'approval_stage', 'work_order_id'
  ].sort());
  assert.equal(Object.hasOwn(restrictedCashRequest, 'created_at'), false);

  const ownerRequisitionsResponse = await api('/api/inventory/requisitions', { authToken: requesterToken });
  const ownerCashRequest = (await ownerRequisitionsResponse.json()).find((requisition) => requisition.id === 'REQ-READ-CASH');
  assert.equal(ownerCashRequest.amount, 123456.75, 'the requester can track their own cash request amount');
  const accountingRequisitionsResponse = await api('/api/inventory/requisitions', { authToken: tokens.accounting });
  const accountingCashRequest = (await accountingRequisitionsResponse.json()).find((requisition) => requisition.id === 'REQ-READ-CASH');
  assert.equal(accountingCashRequest.amount, 123456.75, 'approval roles can see amounts needed for review');
  // The requisition queue shows how long a request has waited, so reviewers get
  // the raising date; unrelated departments still do not.
  assert.ok(accountingCashRequest.created_at, 'reviewers can see when the request was raised');
  assert.equal(Object.hasOwn(restrictedCashRequest, 'created_at'), false);
});

test('developer changelog requires an authorized admin role and returns private build records', async () => {
  const anonymous = await api('/api/admin/developer-changelog');
  assert.equal(anonymous.status, 401);
  for (const authToken of [tokens.sales, tokens.inventory, tokens.accounting]) {
    const denied = await api('/api/admin/developer-changelog', { authToken });
    assert.equal(denied.status, 403);
  }
  for (const authToken of [tokens.admin, tokens.management]) {
    const response = await api('/api/admin/developer-changelog', { authToken });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const { entries } = await response.json();
    assert.ok(entries.some((entry) => entry.id === 'admin-developer-changelog'));
    assert.ok(entries.some((entry) => entry.pullRequest === 84));
  }
});

test('decision status is authenticated, minimal, non-cacheable and includes terminal records', async () => {
  assert.equal((await api('/api/inventory/requisitions/REQ-READ-COMPLETE/status')).status, 401);
  assert.equal((await api('/api/inventory/requisitions/REQ-READ-COMPLETE/status', { authToken: tokens.visitor })).status, 403);
  for (const [id, stage] of [['REQ-READ-CASH', 'Pending Accounting'], ['REQ-READ-COMPLETE', 'Completed'], ['REQ-READ-REJECTED', 'Rejected']]) {
    const response = await api(`/api/inventory/requisitions/${id}/status`, { authToken: tokens.accounting });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /private, no-store/);
    assert.deepEqual(await response.json(), { id, approval_stage: stage });
  }
  assert.equal((await api('/api/inventory/requisitions/REQ-READ-COMPLETE/status', { authToken: tokens.sales })).status, 404);
  assert.equal((await api('/api/inventory/requisitions/REQ-READ-COMPLETE/status', { authToken: requesterToken })).status, 200);
  const missing = await api('/api/inventory/requisitions/REQ-NOT-FOUND/status', { authToken: tokens.sales });
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('cache-control'), /no-store/);
});

test('requisition creation keys prevent duplicates and status checks remain creator-scoped', async () => {
  const key = 'a0292ef9-98c2-4120-a245-86cbb1484801';
  const headers = { 'Idempotency-Key': key };
  const details = { type: 'Cash', purpose: 'Synthetic idempotent request', amount: '12.34' };
  const send = () => api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', body: details, headers });
  const responses = await Promise.all([send(), send()]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 201]);
  const results = await Promise.all(responses.map((response) => response.json()));
  assert.equal(results[0].id, results[1].id);
  assert.equal(results.filter((result) => result.replayed === true).length, 1);
  const id = results[0].id;
  assert.equal(db.prepare('SELECT count(*) AS count FROM requisitions WHERE requested_by = ? AND creation_key = ?').get('EMP-READ-REQUESTER', key).count, 1);

  const different = await api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', body: { ...details, amount: '13' }, headers });
  assert.equal(different.status, 409);
  assert.equal((await different.json()).code, 'REQUISITION_KEY_CONFLICT');
  db.prepare("UPDATE requisitions SET approval_stage = 'Completed' WHERE id = ?").run(id);
  const check = await api('/api/inventory/requisitions/creation-status', { authToken: requesterToken, headers });
  assert.equal(check.status, 200);
  assert.match(check.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await check.json(), { found: true, id, approval_stage: 'Completed' });
  const replayAfterCompletion = await send();
  assert.deepEqual(await replayAfterCompletion.json(), { id, replayed: true, approval_stage: 'Completed' });
  const other = await api('/api/inventory/requisitions/creation-status', { authToken: tokens.sales, headers });
  assert.deepEqual(await other.json(), { found: false });
  assert.equal((await api('/api/inventory/requisitions/creation-status', { headers })).status, 401);
  const invalidKey = await api('/api/inventory/requisitions/creation-status', { authToken: requesterToken, headers: { 'Idempotency-Key': 'bad-key' } });
  assert.equal(invalidKey.status, 400);
  assert.match(invalidKey.headers.get('cache-control'), /no-store/);
  assert.equal((await api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', body: details, headers: { 'Idempotency-Key': 'bad-key' } })).status, 400);
});

// Exercise a forged label, a removed item, and a replay against the real API/database.
test('materials requests reject missing IDs and snapshot authoritative names while preserving keyed replay', async () => {
  const itemId = 'INV-READ-VERIFIED';
  db.prepare('INSERT INTO inventory (id, item_name, category, qty, unit_cost) VALUES (?, ?, ?, ?, ?)')
    .run(itemId, 'Synthetic Genuine Item', 'Accessories', 3, 1);
  const key = 'c0292ef9-98c2-4120-a245-86cbb1484801';
  const headers = { 'Idempotency-Key': key };
  const payload = { type: 'Materials', purpose: 'Synthetic name verification', materials_list: [
    { itemId, itemName: 'Misleading Client Label', qty: 1 }, { itemId, itemName: 'Another Label', qty: 1 }
  ] };
  const missing = await api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', headers, body: { ...payload, materials_list: [...payload.materials_list, { itemId: 'INV-DOES-NOT-EXIST', itemName: 'Invalid', qty: 1 }] } });
  assert.equal(missing.status, 409);
  const missingBody = await missing.json();
  assert.equal(missingBody.code, 'INVENTORY_ITEM_MISSING');
  assert.match(missingBody.message, /inventory item.*no longer available/i);
  assert.equal(db.prepare('SELECT count(*) AS count FROM requisitions WHERE creation_key = ?').get(key).count, 0);
  const created = await api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', headers, body: payload });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.deepEqual(JSON.parse(db.prepare('SELECT materials_list FROM requisitions WHERE id = ?').get(id).materials_list), [
    { itemId, itemName: 'Synthetic Genuine Item', qty: 1 }, { itemId, itemName: 'Synthetic Genuine Item', qty: 1 }
  ]);
  // Renames or deletion after submission must not invalidate the original key.
  db.prepare('DELETE FROM inventory WHERE id = ?').run(itemId);
  const replay = await api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', headers, body: payload });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).id, id);
});

test('a linked work-order materials request can be replayed without a duplicate', async () => {
  const headers = { 'Idempotency-Key': 'b0292ef9-98c2-4120-a245-86cbb1484801' };
  const body = { type: 'Materials', purpose: 'Synthetic work-order replay', work_order_id: 'WO-READ-001', materials_list: [{ itemId: 'INV-READ-001', itemName: 'Synthetic Drop Cable', qty: 2 }] };
  const send = () => api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', headers, body });
  const first = await send();
  assert.equal(first.status, 201);
  const { id } = await first.json();
  const second = await send();
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { id, replayed: true, approval_stage: 'Pending Accounting' });
  assert.equal(db.prepare('SELECT count(*) AS count FROM requisitions WHERE purpose = ?').get(body.purpose).count, 1);
});

test('requisition stages notify the appropriate active reviewers and requester exactly once', async () => {
  insertUser('EMP-NOTIFY-ACCOUNTING', 'notify-accounting', ['Accounting']);
  insertUser('EMP-NOTIFY-HR', 'notify-hr', ['HR']);
  insertUser('EMP-NOTIFY-GM', 'notify-gm', ['GM']);
  insertUser('EMP-NOTIFY-INACTIVE', 'notify-inactive', ['Accounting']);
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run('EMP-NOTIFY-INACTIVE');
  const accountToken = createTestToken(['Accounting'], 'EMP-NOTIFY-ACCOUNTING');
  const hrToken = createTestToken(['HR'], 'EMP-NOTIFY-HR');
  const gmToken = createTestToken(['GM'], 'EMP-NOTIFY-GM');
  const key = 'a0292ef9-98c2-4120-a245-86cbb1484821';
  const request = { type: 'Cash', purpose: 'Synthetic notification workflow', amount: '2' };
  const create = () => api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', headers: { 'Idempotency-Key': key }, body: request });
  const response = await create();
  assert.equal(response.status, 201);
  const { id } = await response.json();
  assert.equal((await create()).status, 200);
  const notices = () => db.prepare("SELECT user_id, message, type FROM notifications WHERE reference_id = ? AND type = 'Requisition' ORDER BY id").all(id);
  assert.equal(notices().filter((row) => row.user_id === 'EMP-NOTIFY-ACCOUNTING').length, 1);
  assert.equal(notices().some((row) => ['EMP-NOTIFY-INACTIVE', 'EMP-NOTIFY-HR'].includes(row.user_id)), false);
  const feed = await api('/api/auth/notifications', { authToken: accountToken });
  assert.equal(feed.status, 200);
  assert.ok((await feed.json()).some((row) => row.type === 'Requisition' && row.message.includes(id)));
  for (const [token, from, next, reviewer] of [
    [accountToken, 'Pending Accounting', 'Pending HR', 'EMP-NOTIFY-HR'],
    [hrToken, 'Pending HR', 'Pending GM', 'EMP-NOTIFY-GM'],
    [gmToken, 'Pending GM', 'Completed', null]
  ]) {
    const send = () => api(`/api/inventory/requisitions/${id}/approve`, { authToken: token, method: 'PATCH', body: { expected_stage: from } });
    assert.equal((await send()).status, 200);
    assert.equal(notices().some((row) => row.message.includes(`awaiting ${from.slice(8)} review`)), false);
    const requesterNotice = notices().filter((row) => row.user_id === 'EMP-READ-REQUESTER' && row.message.includes(next === 'Completed' ? 'completed' : next));
    assert.equal(requesterNotice.length, 1);
    if (reviewer) assert.equal(notices().filter((row) => row.user_id === reviewer).length, 1);
    const before = notices().length;
    assert.ok([403, 409].includes((await send()).status));
    assert.equal(notices().length, before);
  }
  assert.ok(notices().every((row) => !row.message.includes('Synthetic notification workflow') && !row.message.includes('2.00')));
  const rejected = await api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', body: { ...request, purpose: 'Synthetic rejected notice' } });
  const rejectedId = (await rejected.json()).id;
  assert.equal((await api(`/api/inventory/requisitions/${rejectedId}/reject`, { authToken: accountToken, method: 'PATCH', body: { expected_stage: 'Pending Accounting' } })).status, 200);
  const rejectNotice = db.prepare("SELECT message FROM notifications WHERE reference_id = ? AND user_id = ? AND type = 'Requisition'").get(rejectedId, 'EMP-READ-REQUESTER');
  assert.match(rejectNotice.message, /rejected/i);
});

test('requisition creation rolls back if durable notification storage fails', async () => {
  db.exec(`CREATE TEMP TRIGGER fail_requisition_notices BEFORE INSERT ON notifications
    WHEN NEW.type = 'Requisition' BEGIN SELECT RAISE(ABORT, 'synthetic notice failure'); END;`);
  try {
    const response = await api('/api/inventory/requisitions', { authToken: requesterToken, method: 'POST', body: { type: 'Cash', purpose: 'Synthetic rollback notice', amount: '2' } });
    assert.ok(response.status >= 400);
    assert.equal(db.prepare("SELECT count(*) AS count FROM requisitions WHERE purpose = 'Synthetic rollback notice'").get().count, 0);
  } finally { db.exec('DROP TRIGGER fail_requisition_notices'); }
});

test('a saved requisition returns a warning rather than a failure when broadcasting fails', async () => {
  failLiveUpdates = true;
  try {
    const response = await api('/api/inventory/requisitions', {
      authToken: requesterToken, method: 'POST',
      body: { type: 'Cash', purpose: 'Synthetic communication failure', amount: '12.34' }
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.match(body.warnings[0], /saved.*live updates/i);
    const request = db.prepare('SELECT purpose, amount, approval_stage FROM requisitions WHERE id = ?').get(body.id);
    assert.deepEqual(request, { purpose: 'Synthetic communication failure', amount: 12.34, approval_stage: 'Pending Accounting' });
  } finally {
    failLiveUpdates = false;
  }
});

// A broadcast error after commit must never disguise an approval or rejection as failed.
test('approval and rejection report committed stages when broadcasting fails', async () => {
  for (const [id, action, expected] of [
    ['REQ-NOTIFY-APPROVE', 'approve', 'Pending HR'],
    ['REQ-NOTIFY-REJECT', 'reject', 'Rejected']
  ]) {
    db.prepare(`INSERT INTO requisitions (id, type, requested_by, department, purpose, amount, materials_list, approval_stage)
      VALUES (?, 'Cash', 'EMP-READ-REQUESTER', 'Sales', 'Synthetic review', 12, '[]', 'Pending Accounting')`).run(id);
    failLiveUpdates = true;
    try {
      const response = await api(`/api/inventory/requisitions/${id}/${action}`, {
        authToken: tokens.accounting, method: 'PATCH', body: { expected_stage: 'Pending Accounting' }
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.match(body.warnings[0], /saved.*live updates/i);
      assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(id).approval_stage, expected);
      const replay = await api(`/api/inventory/requisitions/${id}/${action}`, {
        authToken: tokens.accounting, method: 'PATCH', body: { expected_stage: 'Pending Accounting' }
      });
      assert.ok([403, 409].includes(replay.status));
      assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(id).approval_stage, expected);
    } finally { failLiveUpdates = false; }
  }
});

test('material issuance remains committed and is not duplicated when broadcasting fails', async () => {
  const id = 'REQ-NOTIFY-ISSUE';
  db.prepare(`INSERT INTO requisitions (id, type, requested_by, department, purpose, amount, materials_list, approval_stage)
    VALUES (?, 'Materials', 'EMP-READ-REQUESTER', 'Sales', 'Synthetic issuance', 0, ?, 'Pending Inventory')`)
    .run(id, JSON.stringify([{ itemId: 'INV-READ-001', itemName: 'Synthetic Drop Cable', qty: 2 }]));
  const before = db.prepare('SELECT qty FROM inventory WHERE id = ?').get('INV-READ-001').qty;
  failLiveUpdates = true;
  try {
    const send = () => api(`/api/inventory/requisitions/${id}/approve`, {
      authToken: tokens.inventory, method: 'PATCH', body: { expected_stage: 'Pending Inventory' }
    });
    const response = await send();
    assert.equal(response.status, 200);
    assert.match((await response.json()).warnings[0], /saved.*live updates/i);
    assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get('INV-READ-001').qty, before - 2);
    assert.equal(db.prepare('SELECT approval_stage FROM requisitions WHERE id = ?').get(id).approval_stage, 'Completed');
    const replay = await send();
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).already_completed, true);
    assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get('INV-READ-001').qty, before - 2);
  } finally { failLiveUpdates = false; }
});

test('procurement retains its committed stock and expense when broadcasting fails', async () => {
  failLiveUpdates = true;
  try {
    const response = await api('/api/inventory', {
      authToken: tokens.accounting, method: 'POST',
      body: { item_name: 'Synthetic Broadcast Procurement', category: 'Accessories', qty: 3, unit_cost: '12.34' }
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.match(body.warnings[0], /saved.*live updates/i);
    assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get(body.id).qty, 3);
    const ledger = db.prepare('SELECT gross_amount, net_amount FROM accounting_ledger WHERE reference_id = ?').all(body.id);
    assert.deepEqual(ledger, [{ gross_amount: 37.02, net_amount: 37.02 }]);
  } finally {
    failLiveUpdates = false;
  }
});

test('a committed stock count returns success when the live update fails', async () => {
  db.prepare('INSERT INTO inventory (id, item_name, category, qty, unit_cost, min_alert_qty) VALUES (?, ?, ?, ?, ?, ?)')
    .run('INV-COUNT-NOTIFY', 'Synthetic Count Notify', 'Other', 7, 1, 0);
  failLiveUpdates = true;
  try {
    const response = await api('/api/inventory/INV-COUNT-NOTIFY/adjust', {
      authToken: tokens.inventory, method: 'PATCH',
      body: { counted_qty: 5, expected_qty: 7, reason: 'Physical count' }
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.changed, true);
    assert.match(body.warnings[0], /saved.*live updates/i);
    assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get('INV-COUNT-NOTIFY').qty, 5);
    assert.equal(db.prepare("SELECT count(*) AS count FROM audit_logs WHERE entity_id = ? AND action = 'inventory_stock_adjusted'").get('INV-COUNT-NOTIFY').count, 1);
  } finally {
    failLiveUpdates = false;
  }
});

test('inventory stocktake adjustments are role-gated, validated, and auditable', async () => {
  const denied = await api('/api/inventory/INV-READ-COUNT/adjust', {
    authToken: tokens.sales,
    method: 'PATCH',
    body: { counted_qty: 10, expected_qty: 12, reason: 'Synthetic count' }
  });
  assert.equal(denied.status, 403, 'Sales users can view stock but cannot reconcile inventory');
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get('INV-READ-COUNT').qty, 12);

  for (const body of [
    { counted_qty: -1, expected_qty: 12, reason: 'Negative count' },
    { counted_qty: 1.5, expected_qty: 12, reason: 'Fractional count' },
    { counted_qty: Number.MAX_SAFE_INTEGER + 1, expected_qty: 12, reason: 'Unsafe count' },
    { counted_qty: true, expected_qty: 12, reason: 'Boolean count' },
    { counted_qty: 10, expected_qty: 12, reason: '   ' },
    { counted_qty: 10, expected_qty: 12, reason: `control${String.fromCharCode(10)}character` },
    { counted_qty: 10, reason: 'Missing expected quantity' }
  ]) {
    const response = await api('/api/inventory/INV-READ-COUNT/adjust', {
      authToken: tokens.inventory,
      method: 'PATCH',
      body
    });
    assert.equal(response.status, 400);
  }
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get('INV-READ-COUNT').qty, 12,
    'invalid stocktake input never mutates inventory');

  const adjusted = await api('/api/inventory/INV-READ-COUNT/adjust', {
    authToken: tokens.inventory,
    method: 'PATCH',
    body: { counted_qty: '10', expected_qty: 12, reason: 'Quarterly physical count' }
  });
  assert.equal(adjusted.status, 200);
  assert.deepEqual(await adjusted.json(), {
    id: 'INV-READ-COUNT',
    previous_qty: 12,
    counted_qty: 10,
    delta: -2,
    changed: true,
    message: 'Stock count reconciled and the adjustment was audit logged.'
  });
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get('INV-READ-COUNT').qty, 10);
  const audit = db.prepare(`
    SELECT actor_user_id, action, old_value_json, new_value_json
    FROM audit_logs WHERE entity_type = 'inventory' AND entity_id = ?
    ORDER BY id DESC LIMIT 1
  `).get('INV-READ-COUNT');
  assert.equal(audit.actor_user_id, 'EMP-000');
  assert.equal(audit.action, 'inventory_stock_adjusted');
  assert.deepEqual(JSON.parse(audit.old_value_json), { quantity: 12 });
  assert.deepEqual(JSON.parse(audit.new_value_json), { quantity: 10, delta: -2, reason: 'Quarterly physical count' });

  const staleCount = await api('/api/inventory/INV-READ-COUNT/adjust', {
    authToken: tokens.inventory,
    method: 'PATCH',
    body: { counted_qty: 8, expected_qty: 12, reason: 'Stale count must not overwrite newer stock' }
  });
  assert.equal(staleCount.status, 409, 'a count started against an old balance cannot overwrite newer stock movements');
  assert.equal(db.prepare('SELECT qty FROM inventory WHERE id = ?').get('INV-READ-COUNT').qty, 10);

  const unchanged = await api('/api/inventory/INV-READ-COUNT/adjust', {
    authToken: tokens.inventory,
    method: 'PATCH',
    body: { counted_qty: 10, expected_qty: 10, reason: 'Second count confirms balance' }
  });
  assert.equal(unchanged.status, 200);
  assert.equal((await unchanged.json()).changed, false);
  assert.equal(db.prepare("SELECT count(*) AS count FROM audit_logs WHERE entity_type = 'inventory' AND entity_id = ?").get('INV-READ-COUNT').count, 1,
    'unchanged counts do not generate misleading adjustment audit events');

  const missingItem = await api('/api/inventory/INV-NOT-FOUND/adjust', {
    authToken: tokens.inventory,
    method: 'PATCH',
    body: { counted_qty: 0, expected_qty: 0, reason: 'Synthetic missing item' }
  });
  assert.equal(missingItem.status, 404);
});
