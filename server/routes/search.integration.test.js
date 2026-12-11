/**
 * search.integration (test)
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

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-global-search-'));
process.env.DB_PATH = path.join(tempDirectory, 'global-search-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_global_search_secret';

const { default: db } = await import('../db.js');
const { default: searchRoutes } = await import('./search.js');
const { getBusinessDateIso } = await import('../utils/businessDate.js');

const app = express();
app.use(express.json());
app.use('/api/search', searchRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
let tokenSequence = 0;

db.prepare(`
  INSERT INTO users (id, username, password, fullname, email, phone, roles, department, is_active)
  VALUES (?, ?, 'synthetic-test-hash', ?, ?, ?, ?, ?, 1)
`).run(
  'EMP-SEARCH-AUTH', 'search.auth', 'Search Authorization User',
  'private-search@example.test', '+2348000000000', JSON.stringify(['Dev']), 'Synthetic Operations'
);
db.prepare(`
  INSERT INTO users (id, username, password, fullname, roles, department, is_active)
  VALUES (?, ?, 'synthetic-test-hash', ?, ?, ?, 1)
`).run('EMP-SEARCH-STAFF', 'needle.staff', 'Needle Directory Staff', JSON.stringify(['HR']), 'People Operations');

db.prepare(`
  INSERT INTO customers (id, voix_no, name, email, phone, service_plan, status)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`).run('CUST-SEARCH-001', 'VN-SEARCH-001', 'Needle Customer', 'customer-private@example.test', '+2348111111111', 'Needle Home Plan', 'Active');
db.prepare(`
  INSERT INTO tickets (id, external_ref, customer_name, title, description, category, priority, status, location)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run('TKT-SEARCH-001', 'VNQ-SEARCH-001', 'Needle Customer', 'Needle fiber query', 'Needle ticket detail', 'Fiber Cut', 'High', 'Open', 'Ikeja');
db.prepare(`
  INSERT INTO work_orders (id, ticket_id, objective, location, assigned_materials, status)
  VALUES (?, ?, ?, ?, '[]', ?)
`).run('WO-SEARCH-001', 'TKT-SEARCH-001', 'Needle cable repair', 'Ikeja', 'Assigned');
db.prepare(`
  INSERT INTO deployments (id, external_ref, customer_name, location, plan, status, email, phone, amount)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run('DEP-SEARCH-001', 'VND-SEARCH-001', 'Needle Deployment Customer', 'Ikeja', 'Needle Enterprise Plan', 'Awaiting Splicing', 'deployment-private@example.test', '+2348222222222', 990000);
db.prepare(`
  INSERT INTO accounting_ledger (
    entry_date, inv_no, customer_name, customer_type, type, category, description,
    gross_amount, is_vat_exempt, vat_rate, vat_amount, net_amount, payment_mode, duration_months, received_by
  ) VALUES (date('now'), ?, ?, 'FTTH', 'Income', ?, ?, 107500, 0, 7.5, 7500, 100000, 'Bank Transfer', 1, ?)
`).run('LED-SEARCH-001', 'Needle Ledger Customer', 'Subscription', 'Needle ledger subscription', 'Search Finance User');
db.prepare(`
  INSERT INTO invoices (
    id, invoice_number, customer_name, company_name, invoice_date, due_date,
    subtotal_kobo, vat_rate_bps, vat_kobo, total_kobo, vat_exempt
  ) VALUES (?, ?, ?, 'Voix ERP', date('now'), date('now', '+14 days'), 100000, 750, 7500, 107500, 0)
`).run('INV-SEARCH-001', 'INV-SEARCH-001', 'Needle Invoice Customer');
db.prepare(`
  INSERT INTO sales_pipeline (id, customer_name, location, proposed_plan, amount, stage, contact_email, contact_phone)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('SALE-SEARCH-001', 'Needle Prospect', 'Ikeja', 'Needle Business Plan', 880000, 'Proposal', 'prospect-private@example.test', '+2348333333333');
db.prepare(`
  INSERT INTO inventory (id, item_name, category, qty, unit_cost)
  VALUES (?, ?, ?, ?, ?)
`).run('INV-SEARCH-001', 'Needle Fiber Cable', 'Passive Fiber', 17, 3500);
db.prepare(`
  INSERT INTO requisitions (id, type, purpose, amount, approval_stage, work_order_id)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('REQ-SEARCH-001', 'Materials', 'Needle stock replacement', 99000, 'Pending Inventory', 'WO-SEARCH-001');
db.prepare(`
  INSERT INTO requisitions (id, type, purpose, amount, approval_stage, work_order_id)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('REQ-SEARCH-COMPLETE-001', 'Materials', 'Needle completed stock replacement', 99000, 'Completed', 'WO-SEARCH-001');
db.prepare(`
  INSERT INTO daily_teams (id, name, leader_id, member_ids, assigned_vehicle, created_date, is_active)
  VALUES (?, ?, ?, '[]', ?, ?, 1)
`).run('TEAM-SEARCH-001', 'Needle Fiber Team', 'EMP-SEARCH-STAFF', 'Needle Van', getBusinessDateIso());
db.prepare(`
  INSERT INTO fiber_splicing_reports (
    id, work_order_id, report_date, team_lead, vehicle_route, time_arrived, ticket_no,
    splicer_name, closure_location_gps, failure_point_desc, manipulations_made,
    route_segment, otdr_distance_meters, leftover_materials
  ) VALUES (?, ?, date('now'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]')
`).run(
  'RPT-SEARCH-001', 'WO-SEARCH-001', 'Needle Team Lead', 'Needle Route', '09:00',
  'TKT-SEARCH-001', 'Needle Splicer', 'Ikeja', 'Needle splice issue', 'Needle repair', 'Needle trunk', 125
);

function createToken(roles) {
  const sessionId = `SEARCH-SESSION-${++tokenSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, 'EMP-SEARCH-AUTH', Date.now());
  return jwt.sign({
    id: 'EMP-SEARCH-AUTH',
    username: 'search.auth',
    fullname: 'Search Authorization User',
    roles,
    sid: sessionId
  }, process.env.JWT_SECRET);
}

async function api(pathname, { roles, authToken, method = 'GET' } = {}) {
  const token = authToken || (roles ? createToken(roles) : '');
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('global search validates bounded queries and requires an active authenticated role', async () => {
  const unauthenticated = await api('/api/search?q=needle');
  assert.equal(unauthenticated.status, 401);

  const denied = await api('/api/search?q=needle', { roles: ['Contractor'] });
  assert.equal(denied.status, 403);

  for (const query of ['', 'n', 'a'.repeat(81)]) {
    const response = await api(`/api/search?q=${encodeURIComponent(query)}`, { roles: ['Sales'] });
    assert.equal(response.status, 400);
    assert.ok((await response.json()).message);
  }
});

test('global search returns only records available in the user’s module scope', async () => {
  const response = await api('/api/search?q=needle', { roles: ['Customer Service'] });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const { results } = await response.json();
  const types = new Set(results.map((result) => result.type));
  for (const type of ['Customer', 'Ticket', 'Work order', 'Requisition']) assert.ok(types.has(type), `expected ${type} search result`);
  for (const type of ['Sales lead', 'Deployment', 'Inventory item', 'Staff member', 'Field team', 'Fiber report', 'Invoice', 'Ledger entry']) {
    assert.ok(!types.has(type), `Customer Service should not search ${type} records`);
  }
  assert.ok(results.every((result) => ['id', 'type', 'title', 'subtitle', 'path'].every((field) => Object.hasOwn(result, field))));
  assert.ok(results.every((result) => !['email', 'phone', 'amount', 'description'].some((field) => Object.hasOwn(result, field))));
  assert.ok(results.some((result) => result.path === '/customers'));
  assert.ok(results.some((result) => result.path === '/cs'));
  assert.ok(results.some((result) => result.path === '/work-orders'));
  assert.ok(!results.some((result) => result.id === 'REQ-SEARCH-COMPLETE-001'));
});

test('global search omits CRM and finance details from Sales users while preserving authorized NOC lookup', async () => {
  const salesResponse = await api('/api/search?q=needle', { roles: ['Sales'] });
  assert.equal(salesResponse.status, 200);
  const salesResults = (await salesResponse.json()).results;
  assert.ok(salesResults.some((result) => result.type === 'Sales lead'));
  assert.ok(salesResults.some((result) => result.type === 'Deployment'));
  assert.ok(!salesResults.some((result) => ['Customer', 'Ticket', 'Work order', 'Inventory item', 'Staff member', 'Invoice', 'Ledger entry'].includes(result.type)));
  assert.ok(salesResults.every((result) => !result.subtitle.includes('private@example.test') && !result.subtitle.includes('+234')));

  const nocResponse = await api('/api/search?q=needle', { roles: ['NOC'] });
  assert.equal(nocResponse.status, 200);
  const nocResults = (await nocResponse.json()).results;
  assert.ok(nocResults.some((result) => result.type === 'Ticket'));
  assert.ok(nocResults.some((result) => result.type === 'Work order'));
  assert.ok(nocResults.some((result) => result.type === 'Deployment'));
  assert.ok(nocResults.some((result) => result.type === 'Customer' && result.path === '/noc'));
  assert.ok(nocResults.some((result) => result.type === 'Staff member' && result.path === '/fiber'));
  assert.ok(!nocResults.some((result) => ['Sales lead', 'Inventory item'].includes(result.type)));
  assert.ok(nocResults.every((result) => !result.subtitle.includes('private@example.test') && !result.subtitle.includes('+234')));

  const hodResponse = await api('/api/search?q=needle', { roles: ['HOD NOC'] });
  assert.equal(hodResponse.status, 200);
  const hodResults = (await hodResponse.json()).results;
  const hodTeam = hodResults.find((result) => result.type === 'Field team');
  assert.ok(hodTeam);
  assert.equal(hodTeam.path, '/noc');
  assert.equal(hodTeam.subtitle, 'TEAM-SEARCH-001');
  assert.ok(!hodResults.some((result) => result.type === 'Customer'));
  assert.ok(hodResults.some((result) => result.type === 'Ticket' && result.path === '/cs'));
});

test('global search includes invoices and ledger entries only in the Accounting module scope', async () => {
  const accountingResponse = await api('/api/search?q=needle', { roles: ['Accounting'] });
  assert.equal(accountingResponse.status, 200);
  const accountingResults = (await accountingResponse.json()).results;
  const invoice = accountingResults.find((result) => result.type === 'Invoice');
  const ledger = accountingResults.find((result) => result.type === 'Ledger entry');
  assert.equal(invoice?.title, 'INV-SEARCH-001');
  assert.equal(invoice?.path, '/accounting');
  assert.equal(ledger?.title, 'LED-SEARCH-001');
  assert.equal(ledger?.path, '/accounting');
  assert.ok(accountingResults.every((result) => !/107500|7500|100000/.test(result.subtitle)));

  const customerServiceResponse = await api('/api/search?q=needle', { roles: ['Customer Service'] });
  assert.equal(customerServiceResponse.status, 200);
  const customerServiceTypes = new Set((await customerServiceResponse.json()).results.map((result) => result.type));
  assert.ok(!customerServiceTypes.has('Invoice'));
  assert.ok(!customerServiceTypes.has('Ledger entry'));
});

test('global search finds current field teams using the Lagos business date', async () => {
  const response = await api('/api/search?q=needle', { roles: ['Management'] });
  assert.equal(response.status, 200);
  const fieldTeam = (await response.json()).results.find((result) => result.type === 'Field team');
  assert.equal(fieldTeam?.id, 'TEAM-SEARCH-001');
  assert.equal(fieldTeam?.title, 'Needle Fiber Team');
});

test('global search escapes LIKE wildcards and caps response size', async () => {
  const wildcard = await api('/api/search?q=%25%25', { roles: ['Sales'] });
  assert.equal(wildcard.status, 200);
  assert.deepEqual((await wildcard.json()).results, []);

  const broad = await api('/api/search?q=needle', { roles: ['Management'] });
  assert.equal(broad.status, 200);
  const results = (await broad.json()).results;
  assert.ok(results.length <= 36);
  assert.ok(results.some((result) => result.type === 'Staff member'));
  assert.ok(results.some((result) => result.type === 'Field team'));
});

test('global search finds field work plans and daily returns for authorized roles', async () => {
  db.prepare(`INSERT INTO field_work_plans (id, plan_date, title, prepared_by, lines_json, item_count, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    'FPA-SEARCH-1', getBusinessDateIso(), 'Needle restoration plan', 'Search Lead',
    JSON.stringify([{ ticket_id: 'TKT-SEARCH-001', team: 'Needle team' }]), 1, 'EMP-SEARCH-AUTH'
  );
  db.prepare(`INSERT INTO field_daily_activities (id, work_date, technician_id, activities_json, materials_json, issues_challenges, created_by)
    VALUES (?, ?, ?, ?, '{}', ?, ?)`).run(
    'FDA-SEARCH-1', getBusinessDateIso(), 'EMP-SEARCH-STAFF',
    JSON.stringify(['TKT-SEARCH-001']), 'Needle access blocked', 'EMP-SEARCH-AUTH'
  );

  const response = await api('/api/search?q=needle', { roles: ['Management'] });
  assert.equal(response.status, 200);
  const results = (await response.json()).results;
  const plan = results.find((result) => result.type === 'Work plan');
  const activity = results.find((result) => result.type === 'Daily activity');
  assert.equal(plan?.path, '/field-ops');
  assert.match(plan?.title || '', /Needle restoration plan/);
  assert.equal(activity?.path, '/field-ops');
  assert.match(activity?.subtitle || '', /Has blockers/);

  // A Sales user has no field-ops scope, so neither record may leak.
  const salesResponse = await api('/api/search?q=needle', { roles: ['Sales'] });
  assert.equal(salesResponse.status, 200);
  const salesResults = (await salesResponse.json()).results;
  assert.ok(salesResults.every((result) => !['Work plan', 'Daily activity'].includes(result.type)));
});
