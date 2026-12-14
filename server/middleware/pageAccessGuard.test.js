/**
 * page Access Guard (test)
 *
 * Test-only file: it drives the pure helpers and the middleware with synthetic
 * requests, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readGrantForRequest, allowPageAccess } from './pageAccessGuard.js';
import { pageForApiPath, shareablePagePaths } from '../../shared/pageApiMap.js';

const request = (method, originalUrl, roles) => ({
  method,
  originalUrl,
  user: roles ? { id: 'EMP-1', roles } : null
});

test('each backed page maps to its own API prefix', () => {
  assert.equal(pageForApiPath('/accounting/ledger'), '/accounting');
  assert.equal(pageForApiPath('/accounting'), '/accounting');
  assert.equal(pageForApiPath('/crm/customers'), '/customers');
  assert.equal(pageForApiPath('/tickets/1/activity'), '/cs');
  assert.equal(pageForApiPath('/teams/daily'), '/fiber');
  assert.equal(pageForApiPath('/requisitions/1/status'), '/requisitions');
});

test('pages that share a router stay distinct', () => {
  // Requisitions and Work Orders both live under other routers. Sharing one
  // page must not open the other, so the narrow path has to win.
  assert.equal(pageForApiPath('/inventory/requisitions'), '/requisitions');
  assert.equal(pageForApiPath('/inventory/requisitions/creation-status'), '/requisitions');
  assert.equal(pageForApiPath('/inventory/'), '/inventory');
  assert.equal(pageForApiPath('/tickets/work-orders/7'), '/work-orders');
  assert.equal(pageForApiPath('/tickets/7/activity'), '/cs');
});

test('the shareable page list is what the panel offers', () => {
  const pages = shareablePagePaths();
  assert.ok(pages.includes('/accounting'));
  assert.ok(pages.includes('/requisitions'), 'a page under another router is still offerable');
  assert.ok(!pages.includes('/hr'), 'the staff directory has no shareable data behind it');
  assert.equal(new Set(pages).size, pages.length, 'no page is offered twice');
});

test('an unrelated prefix is never shareable', () => {
  // These back staff records and access control itself. A page grant must not
  // become a route into either.
  assert.equal(pageForApiPath('/auth/staff'), null);
  assert.equal(pageForApiPath('/admin/page-access'), null);
  assert.equal(pageForApiPath('/auth/me'), null);
});

test('a prefix must match a whole segment, not a lookalike', () => {
  assert.equal(pageForApiPath('/accountingx'), null);
  assert.equal(pageForApiPath('/salesforce'), null);
});

test('a read of a shareable page is not granted to a desk that never got it', () => {
  const req = request('GET', '/api/accounting/ledger', ['Sales']);
  assert.equal(readGrantForRequest(req), null);
});

test('a write is never treated as a shared read', () => {
  const req = request('POST', '/api/accounting/ledger', ['Accounting']);
  assert.equal(readGrantForRequest(req), null, 'a grant must not authorise money writes');
});

test('a route outside the shareable prefixes is never granted', () => {
  assert.equal(readGrantForRequest(request('GET', '/api/auth/staff', ['Sales'])), null);
  assert.equal(readGrantForRequest(request('GET', '/api/admin/page-access', ['Sales'])), null);
});

test('an unauthenticated request is left for authenticateToken to refuse', () => {
  assert.equal(readGrantForRequest(request('GET', '/api/accounting/ledger', null)), null);
});

test('the router guard admits a listed role and refuses an unlisted one', () => {
  const guard = allowPageAccess('/accounting', ['Accounting']);
  let admitted = false;
  guard(request('GET', '/api/accounting/summary', ['Accounting']), {}, () => { admitted = true; });
  assert.equal(admitted, true);

  let status = null;
  guard(request('GET', '/api/accounting/summary', ['Contractor']), { status(code) { status = code; return this; }, json() {} }, () => {});
  assert.equal(status, 403);
});
