/**
 * customer Groups.integration (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-customer-groups-'));
process.env.DB_PATH = path.join(tempDirectory, 'customer-groups-test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'voix_test_customer_groups_secret';

const { default: db } = await import('../db.js');
const { default: customerRoutes } = await import('./customers.js');
const { default: ticketRoutes } = await import('./tickets.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.io = { emit() { if (req.headers['x-test-emit-failure'] === 'yes') throw new Error('synthetic socket failure'); } };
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

function createTestToken(roles) {
  const sessionId = `GROUP-SESSION-${++tokenSequence}`;
  db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
    .run(sessionId, 'EMP-000', Date.now());
  return jwt.sign({
    id: 'EMP-000',
    username: 'group-test-user',
    fullname: 'Customer Group Test',
    roles,
    sid: sessionId
  }, process.env.JWT_SECRET);
}

const managerToken = createTestToken(['Dev']);
const viewerToken = createTestToken(['Sales']);

async function api(pathname, { method = 'GET', body, authToken = managerToken } = {}) {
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
    method: 'POST',
    body: { name, group_type, parent_id }
  });
  if (!response.ok) throw new Error(`could not create ${group_type} ${name}: ${await response.text()}`);
  return response.json();
}

async function createCustomer(name, voix_no, group_id = null) {
  const response = await api('/api/crm/customers', {
    method: 'POST',
    body: { name, voix_no, group_id }
  });
  if (!response.ok) throw new Error(`could not create customer ${name}: ${await response.text()}`);
  return { ...(await response.json()), name };
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('manual customer creation rejects malformed billing values, dates, and email instead of silently normalizing them', async () => {
  const invalidPayloads = [
    { name: true },
    { name: 'Synthetic Invalid Manual Customer Boolean Email', email: false },
    { name: 'Synthetic Invalid Manual Customer Amount Precision', amount_payable: '12.345' },
    { name: 'Synthetic Invalid Manual Customer Negative Amount', amount_paid: '-5.00' },
    { name: 'Synthetic Invalid Manual Customer Boolean Amount', outstanding_balance: true },
    { name: 'Synthetic Invalid Manual Customer Unsafe Amount', amount_payable: Number.MAX_SAFE_INTEGER },
    { name: 'Synthetic Invalid Manual Customer Bad Payment Date', last_payment_date: '2026-02-30' },
    { name: 'Synthetic Invalid Manual Customer Bad Due Date', next_due_date: '2026-13-01' },
    { name: 'Synthetic Invalid Manual Customer Bad Email', email: 'not-an-email' }
  ];

  for (const payload of invalidPayloads) {
    const response = await api('/api/crm/customers', { method: 'POST', body: payload });
    assert.equal(response.status, 400, payload.name);
    assert.ok((await response.json()).message);
  }
  assert.equal(db.prepare("SELECT count(*) AS count FROM customers WHERE name LIKE 'Synthetic Invalid Manual Customer%'").get().count, 0);

  const validResponse = await api('/api/crm/customers', {
    method: 'POST',
    body: {
      name: 'Synthetic Valid Manual Customer',
      voix_no: 'VN-MANUAL-VALID-001',
      email: 'manual.valid@example.test',
      amount_payable: '125.50',
      amount_paid: '50.25',
      outstanding_balance: '75.25',
      last_payment_date: '2026-11-13',
      next_due_date: '2026-12-13'
    }
  });
  assert.equal(validResponse.status, 201);
  const { id } = await validResponse.json();
  assert.deepEqual(db.prepare(`
    SELECT email, amount_payable, amount_paid, outstanding_balance,
      last_payment_date, next_due_date
    FROM customers WHERE id = ?
  `).get(id), {
    email: 'manual.valid@example.test',
    amount_payable: 125.5,
    amount_paid: 50.25,
    outstanding_balance: 75.25,
    last_payment_date: '2026-11-13',
    next_due_date: '2026-12-13'
  });
  db.prepare('DELETE FROM customers WHERE id = ?').run(id);
});

test('customer location groups can be built and assigned, and multi-group tickets link affected customers once', async () => {
  const network = await createGroup('Main 1', 'network');
  const lineOne = await createGroup('OLT01', 'line', network.id);
  const estateOne = await createGroup('Palm Estate', 'estate', lineOne.id);
  const houseOne = await createGroup('House 12', 'house', estateOne.id);
  const lineTwo = await createGroup('RB01', 'line', network.id);
  const estateTwo = await createGroup('Ikeja Gardens', 'estate', lineTwo.id);
  const houseTwo = await createGroup('House 4', 'house', estateTwo.id);
  const directEstate = await createGroup('Network-side Estate', 'estate', network.id);

  const invalidLine = await api('/api/crm/customers/customer-groups', {
    method: 'POST', body: { name: 'Invalid Line', group_type: 'line' }
  });
  assert.equal(invalidLine.status, 400, 'a line must have a network parent');
  const invalidHouse = await api('/api/crm/customers/customer-groups', {
    method: 'POST', body: { name: 'Invalid House', group_type: 'house', parent_id: lineOne.id }
  });
  assert.equal(invalidHouse.status, 400, 'a house must have an estate parent');

  const duplicateNetwork = await createGroup('Main 1', 'network');
  assert.equal(duplicateNetwork.id, network.id, 'group creation is idempotent for the same parent, type and name');
  const groupsResponse = await api('/api/crm/customers/customer-groups');
  assert.equal(groupsResponse.status, 200);
  const groups = await groupsResponse.json();
  const listedHouse = groups.find((group) => group.id === houseOne.id);
  assert.deepEqual(Object.keys(listedHouse).sort(), ['id', 'parent_id', 'name', 'group_type', 'path'].sort());
  assert.equal(Object.hasOwn(listedHouse, 'direct_customer_count'), false);
  assert.equal(Object.hasOwn(listedHouse, 'created_at'), false);
  assert.equal(listedHouse.path, 'Main 1 / OLT01 / Palm Estate / House 12');
  assert.equal(groups.find((group) => group.id === directEstate.id)?.path, 'Main 1 / Network-side Estate');

  const firstCustomer = await createCustomer('Group Customer One', 'VN-GROUP-001', houseOne.id);
  const secondCustomer = await createCustomer('Group Customer Two', 'VN-GROUP-002');
  const unassignedCustomer = await createCustomer('Group Customer Unassigned', 'VN-GROUP-003');
  const assignDenied = await api(`/api/crm/customers/${encodeURIComponent(secondCustomer.id)}/group`, {
    method: 'PATCH', authToken: viewerToken, body: { group_id: houseTwo.id }
  });
  assert.equal(assignDenied.status, 403, 'read-only roles cannot assign a customer group');
  const assignResponse = await api(`/api/crm/customers/${encodeURIComponent(secondCustomer.id)}/group`, {
    method: 'PATCH', body: { group_id: houseTwo.id }
  });
  assert.equal(assignResponse.status, 200);
  const invalidAssignment = await api(`/api/crm/customers/${encodeURIComponent(secondCustomer.id)}/group`, {
    method: 'PATCH', body: { group_id: 'MISSING-GROUP' }
  });
  assert.equal(invalidAssignment.status, 400);

  const customersResponse = await api('/api/crm/customers');
  const customers = await customersResponse.json();
  assert.equal(customers.find((customer) => customer.id === firstCustomer.id)?.group_path, 'Main 1 / OLT01 / Palm Estate / House 12');
  assert.equal(customers.find((customer) => customer.id === secondCustomer.id)?.group_path, 'Main 1 / RB01 / Ikeja Gardens / House 4');
  assert.equal(customers.find((customer) => customer.id === unassignedCustomer.id)?.group_path, '');

  const invalidScope = await api('/api/tickets', {
    method: 'POST',
    body: {
      customer_id: firstCustomer.id,
      title: 'Mismatched reporting customer',
      category: 'Network outage',
      scope_group_ids: [houseTwo.id]
    }
  });
  assert.equal(invalidScope.status, 400, 'the reporting customer must belong to one of the selected groups');

  const multiGroupResponse = await api('/api/tickets', {
    method: 'POST',
    body: {
      customer_id: firstCustomer.id,
      title: 'Multi-group fiber outage',
      description: 'Several connected neighborhoods are affected.',
      category: 'Network outage',
      scope_group_ids: [lineOne.id, estateOne.id, estateTwo.id]
    }
  });
  assert.equal(multiGroupResponse.status, 201);
  const multiGroupTicket = await multiGroupResponse.json();
  assert.deepEqual(multiGroupTicket.scope_group_ids, [lineOne.id, estateOne.id, estateTwo.id]);
  assert.equal(multiGroupTicket.affected_customer_count, 2, 'overlapping group scopes do not duplicate affected customers');
  assert.equal(db.prepare('SELECT count(*) AS count FROM ticket_scope_groups WHERE ticket_id = ?').get(multiGroupTicket.id).count, 3);
  assert.equal(db.prepare('SELECT count(*) AS count FROM ticket_customer_links WHERE ticket_id = ?').get(multiGroupTicket.id).count, 2);

  const ticketListResponse = await api('/api/tickets');
  const listedTicket = (await ticketListResponse.json()).find((ticket) => ticket.id === multiGroupTicket.id);
  assert.deepEqual(new Set(listedTicket.scope_group_path.split('; ')), new Set([
    'Main 1 / OLT01',
    'Main 1 / OLT01 / Palm Estate',
    'Main 1 / RB01 / Ikeja Gardens'
  ]));
  assert.equal(Object.hasOwn(listedTicket, 'scope_group_ids'), false);
  assert.equal(Object.hasOwn(listedTicket, 'scope_group_paths'), false);
  assert.equal(listedTicket.affected_customer_count, 2);

  const secondProfileResponse = await api(`/api/crm/customers/${encodeURIComponent(secondCustomer.id)}/profile`);
  assert.equal(secondProfileResponse.status, 200);
  const secondProfile = await secondProfileResponse.json();
  const linkedTicket = secondProfile.queries.find((ticket) => ticket.id === multiGroupTicket.id);
  assert.ok(linkedTicket, 'each affected customer profile should include the multi-group ticket');
  assert.match(linkedTicket.scope_group_path, /Main 1 \/ RB01 \/ Ikeja Gardens/);

  const networkTicketResponse = await api('/api/tickets', {
    method: 'POST',
    body: {
      title: 'Main network incident',
      description: 'The full network is affected.',
      category: 'Network outage',
      scope_group_ids: [network.id]
    }
  });
  assert.equal(networkTicketResponse.status, 201);
  const networkTicket = await networkTicketResponse.json();
  assert.equal(networkTicket.affected_customer_count, 3, 'Main 1 scope includes customers without an assigned location');
  assert.equal(db.prepare('SELECT count(*) AS count FROM ticket_customer_links WHERE ticket_id = ?').get(networkTicket.id).count, 3);

  const regionalNetwork = await createGroup('Regional 2', 'network');
  const regionalCustomer = await createCustomer('Regional Network Customer', 'VN-GROUP-004', regionalNetwork.id);
  const regionalTicketResponse = await api('/api/tickets', {
    method: 'POST',
    body: {
      title: 'Regional network incident',
      category: 'Network outage',
      scope_group_ids: [regionalNetwork.id]
    }
  });
  assert.equal(regionalTicketResponse.status, 201);
  const regionalTicket = await regionalTicketResponse.json();
  assert.equal(regionalTicket.affected_customer_count, 1, 'other network groups only include their own descendants');
  assert.equal(db.prepare('SELECT customer_id FROM ticket_customer_links WHERE ticket_id = ?').get(regionalTicket.id).customer_id, regionalCustomer.id);

  const duplicateNameCustomer = await createCustomer('Group Customer One', 'VN-GROUP-DUP');
  const ambiguousTicketResponse = await api('/api/tickets', {
    method: 'POST',
    body: { customer_name: firstCustomer.name, title: 'Ambiguous legacy-name ticket', category: 'General inquiry' }
  });
  assert.equal(ambiguousTicketResponse.status, 201);
  const ambiguousTicket = await ambiguousTicketResponse.json();
  assert.equal(db.prepare('SELECT customer_id FROM tickets WHERE id = ?').get(ambiguousTicket.id).customer_id, null,
    'ticket creation does not attach a legacy name to an arbitrary duplicate profile');

  const uniqueLegacyCustomer = await createCustomer('Unique Legacy Profile', 'VN-GROUP-005');
  db.prepare(`
    INSERT INTO tickets (id, customer_name, title, category)
    VALUES (?, ?, ?, ?)
  `).run('TKT-LEGACY-UNIQUE-NAME', uniqueLegacyCustomer.name, 'Unique legacy support record', 'General inquiry');

  const firstProfile = await (await api(`/api/crm/customers/${encodeURIComponent(firstCustomer.id)}/profile`)).json();
  const duplicateNameProfile = await (await api(`/api/crm/customers/${encodeURIComponent(duplicateNameCustomer.id)}/profile`)).json();
  assert.ok(firstProfile.queries.some((ticket) => ticket.id === multiGroupTicket.id), 'explicit group links remain visible');
  assert.equal(firstProfile.queries.some((ticket) => ticket.id === ambiguousTicket.id), false);
  assert.equal(duplicateNameProfile.queries.some((ticket) => ticket.id === ambiguousTicket.id), false,
    'ambiguous legacy ticket history is not duplicated across same-name accounts');
  const uniqueLegacyProfile = await (await api(`/api/crm/customers/${encodeURIComponent(uniqueLegacyCustomer.id)}/profile`)).json();
  assert.ok(uniqueLegacyProfile.queries.some((ticket) => ticket.id === 'TKT-LEGACY-UNIQUE-NAME'),
    'unambiguous legacy name matches remain available in profile history');

  const conflictingIdentityCustomer = await createCustomer('Conflicting identity owner', 'VN-GROUP-CONFLICT');
  db.prepare('UPDATE customers SET ip_address = ? WHERE id = ?').run('203.0.113.25', conflictingIdentityCustomer.id);
  const conflictingTicketResponse = await api('/api/tickets', {
    method: 'POST',
    body: {
      customer_name: uniqueLegacyCustomer.name,
      customer_ip: '203.0.113.25',
      title: 'Conflicting legacy identifiers',
      category: 'General inquiry'
    }
  });
  assert.equal(conflictingTicketResponse.status, 201);
  const conflictingTicket = await conflictingTicketResponse.json();
  assert.equal(db.prepare('SELECT customer_id FROM tickets WHERE id = ?').get(conflictingTicket.id).customer_id, null,
    'conflicting unique name and IP identifiers are not linked to either account');
  const refreshedUniqueProfile = await (await api(`/api/crm/customers/${encodeURIComponent(uniqueLegacyCustomer.id)}/profile`)).json();
  const conflictingOwnerProfile = await (await api(`/api/crm/customers/${encodeURIComponent(conflictingIdentityCustomer.id)}/profile`)).json();
  assert.equal(refreshedUniqueProfile.queries.some((ticket) => ticket.id === conflictingTicket.id), false);
  assert.equal(conflictingOwnerProfile.queries.some((ticket) => ticket.id === conflictingTicket.id), false);

  const originalBytes = Buffer.from('unchanged legacy source bytes');
  const originalName = 'Voix customer source.xlsx';
  const fileSha256 = createHash('sha256').update(originalBytes).digest('hex');
  const archiveId = db.prepare(`
    INSERT INTO import_archives (original_name, sha256, mime_type, file_data)
    VALUES (?, ?, ?, ?)
  `).run(originalName, fileSha256, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', originalBytes).lastInsertRowid;
  db.prepare(`
    INSERT INTO legacy_import_rows (archive_id, sheet_name, source_row_number, record_kind, row_data_json)
    VALUES (?, 'Customers', 1, 'customers', '{"name":"Archive test"}')
  `).run(archiveId);
  const archivesResponse = await api('/api/crm/customers/import-archives');
  assert.equal(archivesResponse.status, 200);
  const archive = (await archivesResponse.json()).find((item) => item.id === archiveId);
  assert.equal(archive.original_name, originalName);
  assert.equal(archive.file_bytes, originalBytes.length);
  assert.equal(archive.source_rows, 1);
  assert.equal(archive.sheet_count, 1);
  const downloadResponse = await api(`/api/crm/customers/import-archives/${archiveId}/download`);
  assert.equal(downloadResponse.status, 200);
  assert.equal(downloadResponse.headers.get('content-disposition'), `attachment; filename="${originalName}"`);
  assert.ok(Buffer.from(await downloadResponse.arrayBuffer()).equals(originalBytes));
  assert.equal((await api('/api/crm/customers/import-archives/999999/download')).status, 404);
});


test('legacy import reports post-commit notification failures without hiding the saved data', async () => {
  const form = new FormData();
  form.append('files', new Blob(['Name,VoixNumber,ServiceType\nSynthetic Import Notify,VN-NOTIFY-IMPORT,FTTH\n'], { type: 'text/csv' }), 'notify-fixture.csv');
  form.append('acknowledge_overwrite', 'true');
  const response = await fetch(`${baseUrl}/api/crm/customers/import`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${managerToken}`, 'x-test-emit-failure': 'yes' },
    body: form
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.warnings.some((warning) => warning.includes('live updates')));
  assert.equal(db.prepare('SELECT count(*) AS count FROM customers WHERE voix_no = ?').get('VN-NOTIFY-IMPORT').count, 1);
  assert.ok(body.summaries.some((summary) => summary.type === 'Customer accounts'));
});

test('reviewed grouping proposals create a hierarchy without replacing an existing assignment', async () => {
  const created = await createCustomer('Synthetic AI Group Customer', 'VN-AI-GROUP-1');
  const proposal = { customer_id: created.id, name: 'Synthetic AI Group Customer', voix_no: 'VN-AI-GROUP-1', network: 'Synthetic AI Network', line: 'Wonderland OLT fixture', estate: 'Wonderland fixture', house: 'House 4 fixture' };
  const preview = await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: {} });
  assert.equal(preview.status, 503);
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get(created.id).group_id, null);
  const invalid = await api('/api/crm/customers/customer-groups/apply-suggestion', { method: 'POST', body: { ...proposal, estate: '' } });
  assert.equal(invalid.status, 400);
  const response = await api('/api/crm/customers/customer-groups/apply-suggestion', { method: 'POST', body: proposal });
  assert.equal(response.status, 200);
  const groupId = (await response.json()).group_id;
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get(created.id).group_id, groupId);
  const groups = await (await api('/api/crm/customers/customer-groups')).json();
  assert.equal(groups.find((group) => group.id === groupId).path, 'Synthetic AI Network / Wonderland OLT fixture / Wonderland fixture / House 4 fixture');
  const retry = await api('/api/crm/customers/customer-groups/apply-suggestion', { method: 'POST', body: { ...proposal, house: 'Other house' } });
  assert.equal(retry.status, 409);
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get(created.id).group_id, groupId);
  const forbidden = await api('/api/crm/customers/customer-groups/apply-suggestion', { method: 'POST', body: proposal, authToken: viewerToken });
  assert.equal(forbidden.status, 403);
});

test('grouping suggestions reject changed customer identifiers without creating groups', async () => {
  const created = await createCustomer('Synthetic Stale Group Customer', 'VN-STALE-GROUP');
  const proposal = { customer_id: created.id, name: 'Synthetic Stale Group Customer', voix_no: 'VN-STALE-GROUP', network: 'Stale Network Fixture', line: '', estate: '', house: '' };
  db.prepare('UPDATE customers SET name = ? WHERE id = ?').run('Changed Synthetic Group Customer', created.id);
  const response = await api('/api/crm/customers/customer-groups/apply-suggestion', { method: 'POST', body: proposal });
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /changed/i);
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get(created.id).group_id, null);
  assert.equal(db.prepare('SELECT count(*) AS count FROM customer_groups WHERE name = ?').get('Stale Network Fixture').count, 0);
});

test('grouping cursor advances past a batch even when earlier customers are assigned', async () => {
  const nativeFetch = globalThis.fetch;
  const previousEnabled = process.env.GROUPING_AI_ENABLED;
  const previousModel = process.env.GROUPING_OLLAMA_MODEL;
  process.env.GROUPING_AI_ENABLED = 'true';
  process.env.GROUPING_OLLAMA_MODEL = 'synthetic-model';
  const batches = [];
  globalThis.fetch = async (url, options) => {
    if (url === 'http://127.0.0.1:11434/api/generate') {
      const rows = JSON.parse(JSON.parse(options.body).prompt).customers;
      batches.push(rows.map((row) => row.id));
      return { ok: true, json: async () => ({ response: JSON.stringify({ suggestions: [] }) }) };
    }
    return nativeFetch(url, options);
  };
  try {
    const insert = db.prepare('INSERT INTO customers (id, name, voix_no) VALUES (?, ?, ?)');
    for (let i = 0; i < 25; i += 1) insert.run(`ZZZ-SYNTH-${String(i).padStart(2, '0')}`, `Synthetic cursor ${i}`, `VN-CURSOR-${i}`);
    const first = await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: { after_id: 'ZZZ-SYNTH-' } });
    assert.equal(first.status, 200);
    const page = await first.json();
    assert.equal(page.examined, 20);
    assert.equal(page.next_cursor, 'ZZZ-SYNTH-19');
    const groupId = db.prepare('SELECT id FROM customer_groups LIMIT 1').get().id;
    db.prepare('UPDATE customers SET group_id = ? WHERE id = ?').run(groupId, 'ZZZ-SYNTH-00');
    const second = await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: { after_id: page.next_cursor } });
    const next = await second.json();
    assert.equal(next.examined, 5);
    assert.equal(next.next_cursor, null);
    assert.deepEqual(batches[1], ['ZZZ-SYNTH-20', 'ZZZ-SYNTH-21', 'ZZZ-SYNTH-22', 'ZZZ-SYNTH-23', 'ZZZ-SYNTH-24']);
    assert.equal((await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: { after_id: 17 } })).status, 400);
  } finally {
    globalThis.fetch = nativeFetch;
    if (previousEnabled === undefined) delete process.env.GROUPING_AI_ENABLED; else process.env.GROUPING_AI_ENABLED = previousEnabled;
    if (previousModel === undefined) delete process.env.GROUPING_OLLAMA_MODEL; else process.env.GROUPING_OLLAMA_MODEL = previousModel;
  }
});

test('built-in grouping model runs in process and returns review-only suggestions', async () => {
  const net = await createGroup('Built-in fixture network', 'network');
  const line = await createGroup('Built-in fixture OLT', 'line', net.id);
  const estate = await createGroup('Built-in fixture estate', 'estate', line.id);
  await createCustomer('Built-in example one', 'VN-T-ZZZ-OLT09-001', estate.id);
  await createCustomer('Built-in example two', 'VN-T-ZZZ-OLT09-002', estate.id);
  const pending = await createCustomer('Built-in pending', 'VN-T-ZZZ-OLT09-003');
  const response = await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: { method: 'builtin', after_id: '' } });
  assert.equal(response.status, 200);
  const body = await response.json();
  const suggestion = body.suggestions.find((item) => item.customer_id === pending.id);
  assert.ok(suggestion);
  assert.equal(suggestion.estate, 'Built-in fixture estate');
  assert.equal(suggestion.house, '');
  assert.match(suggestion.reason, /2 assigned accounts/);
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get(pending.id).group_id, null);
  assert.equal((await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: { method: 'unknown' } })).status, 400);
  assert.equal((await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: { method: 'builtin' }, authToken: viewerToken })).status, 403);
});

test('customer group updates reject stale assignments and invalid identifiers', async () => {
  const one = await createGroup('Concurrency fixture one', 'network');
  const two = await createGroup('Concurrency fixture two', 'network');
  const record = await createCustomer('Concurrency fixture customer', 'VN-GROUP-CONCURRENCY', one.id);
  const path = `/api/crm/customers/${encodeURIComponent(record.id)}/group`;
  assert.equal((await api(path, { method: 'PATCH', body: { group_id: two.id, expected_group_id: null } })).status, 409);
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get(record.id).group_id, one.id);
  assert.equal((await api(path, { method: 'PATCH', body: { group_id: {}, expected_group_id: one.id } })).status, 400);
  assert.equal((await api(path, { method: 'PATCH', body: { group_id: two.id, expected_group_id: one.id } })).status, 200);
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get(record.id).group_id, two.id);
  assert.equal((await api(path, { method: 'PATCH', body: { group_id: null, expected_group_id: one.id } })).status, 409);
});

test('group assignment returns saved result even if live notification fails', async () => {
  const customer = await createCustomer('Synthetic notification group customer', 'VN-GROUP-NOTIFY');
  const group = await createGroup('Synthetic notify group', 'network');
  const response = await fetch(`${baseUrl}/api/crm/customers/${encodeURIComponent(customer.id)}/group`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'x-test-emit-failure': 'yes' },
    body: JSON.stringify({ group_id: group.id, expected_group_id: null })
  });
  assert.equal(response.status, 200);
  assert.match((await response.json()).warning, /saved.*live updates/i);
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get(customer.id).group_id, group.id);
});

test('legacy customer matching checks the full name and IP intersection', async () => {
  const sharedName = 'Synthetic intersection shared';
  const sharedIp = '198.51.100.51';
  const first = await createCustomer(sharedName, 'VN-INT-001');
  const second = await createCustomer(sharedName, 'VN-INT-002');
  const third = await createCustomer(sharedName, 'VN-INT-003');
  const other = await createCustomer('Synthetic intersection other', 'VN-INT-004');
  const setIp = db.prepare('UPDATE customers SET ip_address = ? WHERE id = ?');
  setIp.run(sharedIp, other.id);
  setIp.run(sharedIp, third.id);
  const createTicket = async (title) => {
    const response = await api('/api/tickets', { method: 'POST', body: { customer_name: sharedName, customer_ip: sharedIp, title, category: 'General inquiry' } });
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const unique = await createTicket('Synthetic unique full intersection');
  assert.equal(db.prepare('SELECT customer_id FROM tickets WHERE id = ?').get(unique).customer_id, third.id);
  const profile = await (await api(`/api/crm/customers/${third.id}/profile`)).json();
  assert.ok(profile.queries.some((ticket) => ticket.id === unique));
  setIp.run(sharedIp, first.id);
  const falseUnique = await createTicket('Synthetic misleading truncated intersection');
  assert.equal(db.prepare('SELECT customer_id FROM tickets WHERE id = ?').get(falseUnique).customer_id, null,
    'two full intersection matches must not become one after truncating the separate lists');
  setIp.run(sharedIp, second.id);
  const ambiguous = await createTicket('Synthetic ambiguous full intersection');
  assert.equal(db.prepare('SELECT customer_id FROM tickets WHERE id = ?').get(ambiguous).customer_id, null);
  for (const customer of [first, second, third]) {
    const result = await (await api(`/api/crm/customers/${customer.id}/profile`)).json();
    assert.equal(result.queries.some((ticket) => ticket.id === ambiguous), false);
  }
});

test('learned grouping model runs locally without Ollama and only produces reviewable suggestions', async () => {
  const network = await createGroup('Learning fixture network', 'network');
  const estate = await createGroup('Learning fixture estate', 'estate', network.id);
  const insert = db.prepare('INSERT INTO customers (id, name, voix_no, group_id) VALUES (?, ?, ?, ?)');
  for (let i = 1; i <= 3; i += 1) insert.run(`LEARN-TRAIN-${i}`, `Wonderland Garden Unit ${i}`, `VN-LEARN-${i}`, estate.id);
  insert.run('ZZ-LEARN-TARGET', 'Wonderland Garden Unit 4', 'VN-LEARN-4', null);
  const response = await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: { method: 'learned', after_id: 'ZZ-LEARN-' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const result = await response.json();
  const suggestion = result.suggestions.find((item) => item.customer_id === 'ZZ-LEARN-TARGET');
  assert.equal(suggestion.estate, 'Learning fixture estate');
  assert.equal(suggestion.house, '');
  assert.match(suggestion.reason, /3 assigned accounts/);
  assert.equal(db.prepare('SELECT group_id FROM customers WHERE id = ?').get('ZZ-LEARN-TARGET').group_id, null);
  assert.equal((await api('/api/crm/customers/customer-groups/suggestions', { method: 'POST', body: { method: 'learned' }, authToken: viewerToken })).status, 403);
});

test('ticket creation reports committed saves if notification delivery fails', async () => {
  const response = await fetch(`${baseUrl}/api/tickets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'x-test-emit-failure': 'yes' },
    body: JSON.stringify({ customer_name: 'Synthetic unidentified reporter', title: 'Synthetic notification failure ticket', category: 'General inquiry' })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.match(body.warnings.join(' '), /No reporting customer profile was linked/);
  assert.match(body.warnings.join(' '), /saved.*live updates/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM tickets WHERE id = ?').get(body.id).count, 1);
});

test('legacy import requires explicit acknowledgement before any writes', async () => {
  for (const endpoint of ['import', 'bulk-import']) {
    const form = new FormData();
    form.append('files', new Blob(['Name,VoixNumber,ServiceType\nSynthetic Ack Fixture,VN-ACK-FIXTURE,FTTH\n'], { type: 'text/csv' }), 'ack-fixture.csv');
    const before = db.prepare('SELECT count(*) AS count FROM import_archives').get().count;
    const response = await fetch(`${baseUrl}/api/crm/customers/${endpoint}`, { method: 'POST', headers: { Authorization: `Bearer ${managerToken}` }, body: form });
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /Confirm/);
    assert.equal(db.prepare('SELECT count(*) AS count FROM import_archives').get().count, before);
    assert.equal(db.prepare('SELECT count(*) AS count FROM customers WHERE voix_no = ?').get('VN-ACK-FIXTURE').count, 0);
  }
});

test('payment remains committed and successful when live notifications fail', async () => {
  const customer = await createCustomer('Synthetic Payment Notify', 'VN-PAY-NOTIFY');
  const response = await fetch(`${baseUrl}/api/crm/customers/${customer.id}/payments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'x-test-emit-failure': 'yes' },
    body: JSON.stringify({ gross_amount: 125, entry_date: '2026-11-01', inv_no: 'SYNTH-PAY-NOTIFY', duration_months: 1 })
  });
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.match(result.warnings.join(' '), /payment was saved/i);
  assert.equal(db.prepare('SELECT count(*) AS count FROM accounting_ledger WHERE inv_no = ?').get('SYNTH-PAY-NOTIFY').count, 1);
  assert.equal(db.prepare('SELECT amount_paid FROM customers WHERE id = ?').get(customer.id).amount_paid, 125);
  const duplicate = await api(`/api/crm/customers/${customer.id}/payments`, { method: 'POST', body: { gross_amount: 125, inv_no: 'SYNTH-PAY-NOTIFY' } });
  assert.equal(duplicate.status, 409);
});
