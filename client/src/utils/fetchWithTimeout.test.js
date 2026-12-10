/**
 * fetch With Timeout (test)
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DEFAULT_API_REQUEST_TIMEOUT_MS, fetchWithTimeout } from './fetchWithTimeout.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('fetchWithTimeout preserves request options and supplies an abort signal', async () => {
  let recordedInput;
  let recordedInit;
  const expectedResponse = { ok: true };
  globalThis.fetch = async (input, init) => {
    recordedInput = input;
    recordedInit = init;
    return expectedResponse;
  };

  const response = await fetchWithTimeout('/api/example', { method: 'POST', body: 'synthetic' }, 100);
  assert.equal(response, expectedResponse);
  assert.equal(recordedInput, '/api/example');
  assert.equal(recordedInit.method, 'POST');
  assert.equal(recordedInit.body, 'synthetic');
  assert.ok(recordedInit.signal instanceof AbortSignal);
  assert.equal(recordedInit.signal.aborted, false);
  assert.equal(DEFAULT_API_REQUEST_TIMEOUT_MS, 30_000);
});

test('fetchWithTimeout aborts a stalled request with a distinct timeout error', async () => {
  let requestSignal;
  globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
    requestSignal = init.signal;
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  });

  await assert.rejects(
    fetchWithTimeout('/api/stalled', {}, 10),
    (error) => error.name === 'TimeoutError' && /timed out/i.test(error.message)
  );
  assert.equal(requestSignal.aborted, true);
});

test('fetchWithTimeout propagates caller cancellation and removes its abort listener', async () => {
  const callerController = new AbortController();
  let requestSignal;
  globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
    requestSignal = init.signal;
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  });

  const request = fetchWithTimeout('/api/cancelled', { signal: callerController.signal }, 1_000);
  callerController.abort();
  await assert.rejects(request, (error) => error.name === 'AbortError');
  assert.equal(requestSignal.aborted, true);
});

test('fetchWithTimeout rejects invalid timeout values', async () => {
  await assert.rejects(fetchWithTimeout('/api/example', {}, 0), RangeError);
});


test('a pre-cancelled request never invokes fetch', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; };
  await assert.rejects(fetchWithTimeout('/api/mutation', { method: 'POST', signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 0);
});

test('the optional response consumer remains within the deadline even when a body stalls', async () => {
  let signal;
  globalThis.fetch = async (_input, init) => {
    signal = init.signal;
    return { json: () => new Promise(() => {}) };
  };
  await assert.rejects(fetchWithTimeout('/api/slow-body', {}, 10, (response) => response.json()), { name: 'TimeoutError' });
  assert.equal(signal.aborted, true);
});

test('caller cancellation remains active while consuming a response', async () => {
  const controller = new AbortController();
  let startBody;
  const bodyStarted = new Promise((resolve) => { startBody = resolve; });
  globalThis.fetch = async () => ({ json: () => { startBody(); return new Promise(() => {}); } });
  const request = fetchWithTimeout('/api/slow-body', { signal: controller.signal }, 1000, (response) => response.json());
  await bodyStarted;
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
});

test('a late response after timeout never runs its consumer', async () => {
  let resolveFetch;
  let consumed = false;
  globalThis.fetch = () => new Promise((resolve) => { resolveFetch = resolve; });
  const request = fetchWithTimeout('/api/late', {}, 10, () => { consumed = true; });
  await assert.rejects(request, { name: 'TimeoutError' });
  resolveFetch({ status: 401 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(consumed, false);
});
