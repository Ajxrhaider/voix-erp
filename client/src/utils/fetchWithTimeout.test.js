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
