/**
 * safe Logger (test)
 *
 * Server helper used by routes and services.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logServerError, logServerInfo } from './safeLogger.js';

function captureConsole(method, run) {
  const original = console[method];
  const messages = [];
  console[method] = (message) => messages.push(message);
  try {
    run();
  } finally {
    console[method] = original;
  }
  return messages;
}

test('structured server errors retain request correlation without logging sensitive error details', () => {
  const secret = 'private-customer@example.test with payment reference REF-PRIVATE-123';
  const messages = captureConsole('error', () => logServerError(
    'payment_recording_failed',
    new Error(secret),
    {
      requestId: '01234567-89ab-cdef-0123-456789abcdef',
      method: 'POST',
      body: { password: 'not-for-logs' }
    }
  ));

  assert.equal(messages.length, 1);
  assert.deepEqual(JSON.parse(messages[0]), {
    event: 'payment_recording_failed',
    requestId: '01234567-89ab-cdef-0123-456789abcdef',
    method: 'POST',
    errorName: 'Error'
  });
  assert.equal(messages[0].includes(secret), false);
  assert.equal(messages[0].includes('not-for-logs'), false);
});

test('server log metadata rejects unsafe event names, request identifiers, methods, and error names', () => {
  const messages = captureConsole('error', () => logServerError(
    'customer email user@example.test',
    { name: 'SensitiveAccount-555' },
    { requestId: 'untrusted customer id', method: 'POST /private?token=secret' }
  ));
  assert.deepEqual(JSON.parse(messages[0]), {
    event: 'server_error',
    errorName: 'Error'
  });
});

test('informational server events log only safe event metadata', () => {
  const messages = captureConsole('info', () => logServerInfo('email_delivery_skipped'));
  assert.deepEqual(JSON.parse(messages[0]), { event: 'email_delivery_skipped' });
});
