/**
 * Request context / access log (unit tests).
 *
 * The point of these tests is the privacy contract, not the log format: an
 * access log is only acceptable if it cannot be used to reconstruct who looked
 * at which customer. So the assertions are mostly about what must NOT appear.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { redactPathToPattern, requestContext } from './requestContext.js';

test('identifiers in a path become :id so the log cannot name a customer', () => {
  assert.equal(
    redactPathToPattern('/api/accounting/invoices/INV-2026-000123/payments/9f3c2a10-1111-4222-8333-444455556666'),
    '/api/accounting/invoices/:id/payments/:id'
  );
  assert.equal(redactPathToPattern('/api/crm/customers/CUS-AGING-001/profile'), '/api/crm/customers/:id/profile');
  assert.equal(redactPathToPattern('/api/tickets/42'), '/api/tickets/:id');
  assert.equal(redactPathToPattern('/api/crm/customers'), '/api/crm/customers',
    'a path with no identifiers is left alone');
});

test('the query string never reaches the log', () => {
  // Search terms and filters are personal data: "{name} owes money" is exactly
  // the kind of string a leaked log would expose.
  assert.equal(
    redactPathToPattern('/api/crm/customers?search=Chinonso%20Okafor&status=Suspended'),
    '/api/crm/customers'
  );
  assert.equal(redactPathToPattern('/api/accounting/invoices?search=INV-2026-000123'), '/api/accounting/invoices');
});

test('a request gets an id, an X-Request-ID header, and one log line on finish', () => {
  const lines = [];
  const original = console.info;
  console.info = (line) => lines.push(line);
  try {
    const req = { method: 'GET', originalUrl: '/api/crm/customers/CUS-1?search=secret', user: { id: 'USR-9', roles: ['Accounting'] } };
    const res = new EventEmitter();
    res.setHeader = (name, value) => { res.headers = { ...(res.headers || {}), [name]: value }; };
    res.statusCode = 200;
    let calledNext = false;

    requestContext(req, res, () => { calledNext = true; });
    assert.equal(calledNext, true, 'the middleware must always continue the chain');
    assert.ok(req.requestId, 'a request id is attached for the error handler to echo');
    assert.equal(res.headers['X-Request-ID'], req.requestId);

    // Nothing is logged until the response finishes, so an aborted request does
    // not produce a line claiming a status that never happened.
    assert.equal(lines.length, 0);
    res.emit('finish');

    assert.equal(lines.length, 1);
    const record = JSON.parse(lines[0]);
    assert.equal(record.event, 'request_completed');
    assert.equal(record.method, 'GET');
    assert.equal(record.status, 200);
    assert.equal(record.route, '/api/crm/customers/:id');
    assert.equal(record.userId, 'USR-9');
    assert.equal(record.role, 'Accounting');
    assert.equal(typeof record.durationMs, 'number');
    assert.ok(!lines[0].includes('secret'), 'the query string must not be logged');
    assert.ok(!lines[0].includes('CUS-1'), 'the customer id in the path must not be logged');
  } finally {
    console.info = original;
  }
});

test('an anonymous request logs no user rather than a placeholder id', () => {
  const lines = [];
  const original = console.info;
  console.info = (line) => lines.push(line);
  try {
    const req = { method: 'POST', originalUrl: '/api/auth/login' };
    const res = new EventEmitter();
    res.setHeader = () => {};
    res.statusCode = 401;
    requestContext(req, res, () => {});
    res.emit('finish');
    const record = JSON.parse(lines[0]);
    // Absent rather than null: the logger drops empty fields, so a reader cannot
    // mistake "no user" for a user whose id happens to be falsy.
    assert.equal('userId' in record, false);
    assert.equal('role' in record, false);
    // The password never travels in the URL, but prove the body is not logged.
    assert.ok(!lines[0].includes('password'));
  } finally {
    console.info = original;
  }
});
