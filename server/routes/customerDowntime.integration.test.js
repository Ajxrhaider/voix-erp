/**
 * customer Downtime.integration (test)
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

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-customer-downtime-'));
process.env.DB_PATH = path.join(tempDirectory, 'customer-downtime-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_customer_downtime_secret';

const { default: db } = await import('../db.js');
const { default: customerRoutes } = await import('./customers.js');
const { default: ticketRoutes } = await import('./tickets.js');
const { FULL_DOWNTIME_DAY_SECONDS, getElapsedSeconds } = await import('../services/customerDowntime.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.io = { emit() {} };
  next();
});
app.use('/api/crm/customers', customerRoutes);
app.use('/api/tickets', ticketRoutes);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let tokenSequence = 0;

function createTestToken(roles, fullname = 'Downtime Test Operator') {
  const sessionId = `DOWNTIME-SESSION-${++tokenSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, 'EMP-000', Date.now());
  return jwt.sign({
    id: 'EMP-000',
    username: 'downtime-test-user',
    fullname,
    roles,
    sid: sessionId
  }, process.env.JWT_SECRET);
}

const staffToken = createTestToken(['Dev']);
const reviewerToken = createTestToken(['Customer Service'], 'Outage Review Operator');
const viewerToken = createTestToken(['Sales'], 'Read Only Operator');

async function api(pathname, { method = 'GET', body, authToken = staffToken } = {}) {
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${authToken}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

async function createGroup(name, group_type, parent_id = null) {
  const response = await api('/api/crm/customers/customer-groups', {
    method: 'POST', body: { name, group_type, parent_id }
  });
  if (response.status !== 201) throw new Error(`could not create group ${name}: ${await response.text()}`);
  return response.json();
}

async function createCustomer(name, voix_no, group_id) {
  const response = await api('/api/crm/customers', {
    method: 'POST', body: { name, voix_no, group_id }
  });
  if (response.status !== 201) throw new Error(`could not create customer ${name}: ${await response.text()}`);
  return response.json();
}

async function recordPayment(customerId, entryDate, invoiceNumber) {
  const response = await api(`/api/crm/customers/${encodeURIComponent(customerId)}/payments`, {
    method: 'POST',
    body: {
      entry_date: entryDate,
      gross_amount: 100,
      duration_months: 1,
      inv_no: invoiceNumber,
      is_vat_exempt: true
    }
  });
  if (response.status !== 201) throw new Error(`could not record payment ${invoiceNumber}: ${await response.text()}`);
  return response.json();
}

async function createTicket({ title, customer_id = null, scope_group_ids = [], is_full_outage = false, outage_start_at = null }) {
  const response = await api('/api/tickets', {
    method: 'POST',
    body: {
      customer_id,
      title,
      description: `${title} test details`,
      category: is_full_outage ? 'Network outage' : 'Customer support',
      query_type: is_full_outage ? 'Full service outage' : 'Customer query',
      location: 'Test location',
      scope_group_ids,
      is_full_outage,
      outage_start_at
    }
  });
  if (response.status !== 201) throw new Error(`could not create ticket ${title}: ${await response.text()}`);
  return response.json();
}

async function closeTicket(ticketId, outage_start_at, outage_restored_at) {
  const response = await api(`/api/tickets/${encodeURIComponent(ticketId)}/close`, {
    method: 'PATCH',
    body: {
      status: 'Closed',
      closure_notes: 'Test closure',
      is_full_outage: true,
      outage_start_at,
      outage_restored_at
    }
  });
  if (response.status !== 200) throw new Error(`could not close ticket ${ticketId}: ${await response.text()}`);
  return response.json();
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('outage records are scoped to affected profiles and subscription cycles, and bulk credits are audited and idempotent', async () => {
  assert.equal(FULL_DOWNTIME_DAY_SECONDS, 86400);
  assert.equal(getElapsedSeconds('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'), 86400);
  const justUnderOneDay = getElapsedSeconds('2026-01-01T00:00:00.000Z', '2026-01-01T23:59:59.000Z');
  assert.equal(justUnderOneDay, 86399);
  assert.equal(Math.floor(justUnderOneDay / FULL_DOWNTIME_DAY_SECONDS), 0, '23 hours and 59 minutes does not earn a full day');
  const justUnderTwoDays = getElapsedSeconds('2026-01-01T00:00:00.000Z', '2026-01-02T23:59:59.000Z');
  assert.equal(justUnderTwoDays, 172799);
  assert.equal(Math.floor(justUnderTwoDays / FULL_DOWNTIME_DAY_SECONDS), 1);
  assert.equal(getElapsedSeconds('2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z'), null);

  const network = await createGroup('Downtime Network', 'network');
  const line = await createGroup('Downtime Line', 'line', network.id);
  const firstCustomer = await createCustomer('Downtime Customer One', 'VN-DOWN-001', line.id);
  const secondCustomer = await createCustomer('Downtime Customer Two', 'VN-DOWN-002', line.id);
  const firstPayment = await recordPayment(firstCustomer.id, '2026-01-01', 'DOWN-PAY-001');
  const secondCustomerPayment = await recordPayment(secondCustomer.id, '2026-01-01', 'DOWN-PAY-002');
  assert.equal(firstPayment.next_due_date, '2026-02-01');
  assert.equal(secondCustomerPayment.next_due_date, '2026-02-01');

  const unrelatedIssue = await createTicket({ title: 'Separate router issue', customer_id: firstCustomer.id });
  const firstOutageStart = '2026-01-10T00:00:00.000Z';
  const firstOutageEnd = '2026-01-11T12:00:00.000Z';
  const secondOutageStart = '2026-01-11T00:00:00.000Z';
  const secondOutageEnd = '2026-01-12T00:00:00.000Z';
  const firstOutage = await createTicket({
    title: 'First group outage',
    scope_group_ids: [line.id],
    is_full_outage: true,
    outage_start_at: firstOutageStart
  });
  const secondOutage = await createTicket({
    title: 'Overlapping group outage',
    scope_group_ids: [line.id],
    is_full_outage: true,
    outage_start_at: secondOutageStart
  });
  assert.equal(firstOutage.affected_customer_count, 2, 'group ticket scope links every affected customer profile');
  assert.equal(secondOutage.affected_customer_count, 2);
  const invalidRestoreResponse = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/close`, {
    method: 'PATCH',
    body: {
      status: 'Closed',
      is_full_outage: true,
      outage_start_at: firstOutageStart,
      outage_restored_at: 'not-a-timestamp'
    }
  });
  assert.equal(invalidRestoreResponse.status, 400, 'invalid restoration timestamps must not silently fall back to stale values');
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(firstOutage.id).status, 'Open');
  await closeTicket(firstOutage.id, firstOutageStart, firstOutageEnd);
  await closeTicket(secondOutage.id, secondOutageStart, secondOutageEnd);

  const firstProfileResponse = await api(`/api/crm/customers/${encodeURIComponent(firstCustomer.id)}/profile`);
  assert.equal(firstProfileResponse.status, 200);
  let firstProfile = await firstProfileResponse.json();
  const firstOutageHistory = firstProfile.queries.find((ticket) => ticket.id === firstOutage.id);
  assert.ok(firstOutageHistory, 'group outage is visible in the first affected customer profile');
  assert.deepEqual(Object.keys(firstOutageHistory).sort(), [
    'id', 'external_ref', 'title', 'query_type', 'date_received', 'time_received',
    'location', 'status', 'description', 'service_type', 'customer_ip', 'opened_by',
    'assigned_to', 'mttr', 'resolution_by', 'customer_feedback', 'closure_notes',
    'created_at', 'scope_group_path'
  ].sort());
  assert.equal(Object.hasOwn(firstOutageHistory, 'customer_id'), false);
  assert.equal(Object.hasOwn(firstOutageHistory, 'ticket_closed_by'), false);
  assert.ok(firstProfile.queries.some((ticket) => ticket.id === secondOutage.id));
  assert.equal(firstProfile.downtime_records.length, 2);
  assert.deepEqual(Object.keys(firstProfile.downtime_records[0]).sort(), [
    'id', 'ticket_id', 'subscription_period_key', 'subscription_start_date',
    'subscription_due_date', 'outage_start_at', 'outage_restored_at', 'downtime_seconds',
    'credited_days', 'due_date_before', 'due_date_after', 'credit_applied_at',
    'credit_applied_by', 'external_ref', 'ticket_title', 'ticket_status'
  ].sort());
  assert.equal(Object.hasOwn(firstProfile.downtime_records[0], 'customer_id'), false);
  assert.equal(Object.hasOwn(firstProfile.downtime_records[0], 'created_at'), false);
  assert.equal(firstProfile.downtime_periods.length, 1);
  assert.equal(firstProfile.downtime_periods[0].subscription_period_key, `payment:${firstPayment.payment_id}`);
  assert.equal(firstProfile.downtime_periods[0].subscription_start_date, '2026-01-01');
  assert.equal(firstProfile.downtime_periods[0].subscription_due_date, '2026-02-01');
  assert.equal(firstProfile.downtime_periods[0].total_downtime_seconds, 172800, 'overlapping incident intervals are unioned, not double-counted');
  assert.equal(firstProfile.downtime_periods[0].full_downtime_days, 2);
  assert.equal(firstProfile.downtime_periods[0].pending_credit_review_count, 2);

  const secondProfileResponse = await api(`/api/crm/customers/${encodeURIComponent(secondCustomer.id)}/profile`);
  assert.equal(secondProfileResponse.status, 200);
  const secondProfile = await secondProfileResponse.json();
  assert.equal(secondProfile.downtime_records.length, 2, 'group downtime is separately recorded for every linked profile');
  assert.equal(secondProfile.downtime_periods[0].total_downtime_seconds, 172800);

  db.prepare('UPDATE customers SET next_due_date = NULL WHERE id = ?').run(secondCustomer.id);
  const blockedPreviewResponse = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/downtime-credit-preview`, {
    authToken: reviewerToken
  });
  assert.equal(blockedPreviewResponse.status, 200);
  const blockedPreview = await blockedPreviewResponse.json();
  assert.equal(blockedPreview.canApply, false, 'the bulk review cannot leave one affected customer without a valid extension');
  const blockedApplyResponse = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/apply-downtime-credit`, {
    method: 'POST', authToken: reviewerToken
  });
  assert.equal(blockedApplyResponse.status, 400);
  assert.equal(db.prepare('SELECT next_due_date FROM customers WHERE id = ?').get(firstCustomer.id).next_due_date, '2026-02-01', 'a blocked bulk update does not partially extend other customers');
  assert.equal(db.prepare('SELECT count(*) AS count FROM customer_downtime_records WHERE ticket_id = ? AND credit_applied_at IS NOT NULL').get(firstOutage.id).count, 0);
  db.prepare('UPDATE customers SET next_due_date = ? WHERE id = ?').run('2026-02-01', secondCustomer.id);

  const deniedPreview = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/downtime-credit-preview`, {
    authToken: viewerToken
  });
  assert.equal(deniedPreview.status, 403, 'read-only roles cannot preview due-date credits');
  const previewResponse = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/downtime-credit-preview`, {
    authToken: reviewerToken
  });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.canApply, true);
  assert.equal(preview.ticket.downtime_seconds, 129600);
  assert.equal(preview.processedCustomers, 2);
  assert.equal(preview.totalDaysAdded, 4);
  assert.equal(preview.customers.every((customer) => customer.total_downtime_seconds === 172800), true);
  assert.equal(preview.customers.every((customer) => customer.full_downtime_days === 2 && customer.days_to_add === 2), true);
  assert.equal(preview.customers.every((customer) => customer.due_date_before === '2026-02-01' && customer.due_date_after === '2026-02-03'), true);
  assert.equal(db.prepare('SELECT next_due_date FROM customers WHERE id = ?').get(firstCustomer.id).next_due_date, '2026-02-01', 'preview has no side effects');

  const deniedApply = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/apply-downtime-credit`, {
    method: 'POST', authToken: viewerToken
  });
  assert.equal(deniedApply.status, 403, 'only an authorized staff role can approve due-date credits');

  const applyResponse = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/apply-downtime-credit`, {
    method: 'POST', authToken: reviewerToken
  });
  assert.equal(applyResponse.status, 200);
  const applied = await applyResponse.json();
  assert.equal(applied.processedCustomers, 2);
  assert.equal(applied.extendedCustomers, 2);
  assert.equal(applied.totalDaysAdded, 4);
  assert.equal(applied.customers.every((customer) => customer.days_added === 2), true);
  assert.equal(applied.customers.every((customer) => customer.due_date_before === '2026-02-01' && customer.due_date_after === '2026-02-03'), true);

  for (const customer of [firstCustomer, secondCustomer]) {
    const audit = db.prepare(`
      SELECT count(*) AS total,
        sum(CASE WHEN credit_applied_at IS NOT NULL THEN 1 ELSE 0 END) AS reviewed,
        sum(credited_days) AS credited_days,
        min(credit_applied_by) AS reviewer,
        min(due_date_before) AS due_date_before,
        max(due_date_after) AS due_date_after
      FROM customer_downtime_records WHERE customer_id = ?
    `).get(customer.id);
    assert.equal(audit.total, 2);
    assert.equal(audit.reviewed, 2);
    assert.equal(audit.credited_days, 2);
    assert.equal(audit.reviewer, 'Outage Review Operator');
    assert.equal(audit.due_date_before, '2026-02-01');
    assert.equal(audit.due_date_after, '2026-02-03');
    assert.equal(db.prepare('SELECT next_due_date FROM customers WHERE id = ?').get(customer.id).next_due_date, '2026-02-03');
  }

  const editCreditedOutageResponse = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/close`, {
    method: 'PATCH',
    body: {
      status: 'Closed',
      closure_notes: 'Attempt to change audited outage',
      is_full_outage: true,
      outage_start_at: firstOutageStart,
      outage_restored_at: '2026-01-11T12:01:00.000Z'
    }
  });
  assert.equal(editCreditedOutageResponse.status, 409, 'an applied outage interval is immutable to preserve the audit');

  const repeatApplyResponse = await api(`/api/tickets/${encodeURIComponent(firstOutage.id)}/apply-downtime-credit`, {
    method: 'POST', authToken: reviewerToken
  });
  assert.equal(repeatApplyResponse.status, 200);
  const repeatApplied = await repeatApplyResponse.json();
  assert.equal(repeatApplied.alreadyApplied, true);
  assert.equal(repeatApplied.totalDaysAdded, 0);
  assert.equal(db.prepare('SELECT next_due_date FROM customers WHERE id = ?').get(firstCustomer.id).next_due_date, '2026-02-03', 'repeated review does not extend the date twice');

  const ticketListResponse = await api('/api/tickets');
  assert.equal(ticketListResponse.status, 200);
  const listedTickets = await ticketListResponse.json();
  assert.equal(listedTickets.find((ticket) => ticket.id === unrelatedIssue.id).status, 'Open', 'closing a group outage must not close a separate open customer issue');
  assert.equal(listedTickets.find((ticket) => ticket.id === firstOutage.id).downtime_credit_applied_count, 2);

  const nextPayment = await recordPayment(firstCustomer.id, '2026-02-01', 'DOWN-PAY-003');
  assert.equal(nextPayment.next_due_date, '2026-03-03', 'the following subscription starts after the audited due-date extension');
  const nextCycleStart = '2026-02-05T00:00:00.000Z';
  const nextCycleEnd = '2026-02-06T01:00:00.000Z';
  const nextCycleOutage = await createTicket({
    title: 'Next-cycle customer outage',
    customer_id: firstCustomer.id,
    is_full_outage: true,
    outage_start_at: nextCycleStart
  });
  assert.equal(nextCycleOutage.affected_customer_count, 1, 'a customer-scoped outage is linked only to that customer profile');
  await closeTicket(nextCycleOutage.id, nextCycleStart, nextCycleEnd);

  const nextCycleProfileResponse = await api(`/api/crm/customers/${encodeURIComponent(firstCustomer.id)}/profile`);
  assert.equal(nextCycleProfileResponse.status, 200);
  firstProfile = await nextCycleProfileResponse.json();
  assert.equal(firstProfile.downtime_periods.length, 2, 'a new subscription payment starts a separate downtime total');
  const newestPeriod = firstProfile.downtime_periods[0];
  assert.equal(newestPeriod.subscription_period_key, `payment:${nextPayment.payment_id}`);
  assert.equal(newestPeriod.subscription_start_date, '2026-02-01');
  assert.equal(newestPeriod.subscription_due_date, '2026-03-03');
  assert.equal(newestPeriod.total_downtime_seconds, 90000);
  assert.equal(newestPeriod.full_downtime_days, 1);
  assert.equal(newestPeriod.pending_credit_review_count, 1);
  assert.ok(firstProfile.queries.some((ticket) => ticket.id === nextCycleOutage.id));

  const unaffectedProfileResponse = await api(`/api/crm/customers/${encodeURIComponent(secondCustomer.id)}/profile`);
  assert.equal(unaffectedProfileResponse.status, 200);
  const unaffectedProfile = await unaffectedProfileResponse.json();
  assert.equal(unaffectedProfile.downtime_records.length, 2, 'a customer-scoped ticket does not add downtime to other group members');
  assert.equal(unaffectedProfile.queries.some((ticket) => ticket.id === nextCycleOutage.id), false);

  const secondCycleApply = await api(`/api/tickets/${encodeURIComponent(nextCycleOutage.id)}/apply-downtime-credit`, {
    method: 'POST', authToken: reviewerToken
  });
  assert.equal(secondCycleApply.status, 200);
  const secondCycleApplied = await secondCycleApply.json();
  assert.equal(secondCycleApplied.totalDaysAdded, 1);
  assert.equal(db.prepare('SELECT next_due_date FROM customers WHERE id = ?').get(firstCustomer.id).next_due_date, '2026-03-04');

  const unrelatedAfterAll = db.prepare('SELECT status FROM tickets WHERE id = ?').get(unrelatedIssue.id);
  assert.equal(unrelatedAfterAll.status, 'Open', 'downtime credit application leaves other open tickets untouched');
});
