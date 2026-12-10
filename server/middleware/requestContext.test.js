/**
 * request Context (test)
 *
 * Express middleware.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { apiErrorHandler, notFoundHandler, requestContext } from './requestContext.js';

async function withTestServer(app, run) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function createTestApp() {
  const app = express();
  app.use(requestContext);
  app.use(express.json());
  app.get('/request', (req, res) => res.json({ requestId: req.requestId }));
  app.post('/body', (req, res) => res.json({ body: req.body, requestId: req.requestId }));
  app.get('/bad-request', (_req, _res, next) => {
    const error = new Error('private parser detail');
    error.status = 400;
    next(error);
  });
  app.get('/failure', (_req, _res, next) => next(new Error('private database path')));
  app.use(notFoundHandler);
  app.use(apiErrorHandler);
  return app;
}

test('request context assigns a response ID and ignores client-supplied IDs', async () => {
  const app = createTestApp();
  await withTestServer(app, async (origin) => {
    const first = await fetch(`${origin}/request`, { headers: { 'X-Request-ID': 'spoofed-id' } });
    const firstBody = await first.json();
    const second = await fetch(`${origin}/request`);
    const secondBody = await second.json();

    assert.equal(first.status, 200);
    assert.match(first.headers.get('x-request-id'), /^[0-9a-f-]{36}$/i);
    assert.equal(firstBody.requestId, first.headers.get('x-request-id'));
    assert.notEqual(firstBody.requestId, 'spoofed-id');
    assert.notEqual(secondBody.requestId, firstBody.requestId);
  });
});

test('not-found and client errors include a request ID without exposing internal details', async (t) => {
  const app = createTestApp();
  t.mock.method(console, 'error', () => {});

  await withTestServer(app, async (origin) => {
    const missing = await fetch(`${origin}/missing`);
    const missingBody = await missing.json();
    assert.equal(missing.status, 404);
    assert.equal(missingBody.message, 'Route not found.');
    assert.equal(missingBody.requestId, missing.headers.get('x-request-id'));

    const invalid = await fetch(`${origin}/bad-request`);
    const invalidBody = await invalid.json();
    assert.equal(invalid.status, 400);
    assert.equal(invalidBody.message, 'Invalid request body.');
    assert.equal(JSON.stringify(invalidBody).includes('private parser detail'), false);

    const malformedJson = await fetch(`${origin}/body`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json'
    });
    const malformedBody = await malformedJson.json();
    assert.equal(malformedJson.status, 400);
    assert.equal(malformedBody.message, 'Invalid request body.');
    assert.equal(malformedBody.requestId, malformedJson.headers.get('x-request-id'));
  });
});

test('unexpected API errors return a safe message and a correlation ID', async (t) => {
  const app = createTestApp();
  t.mock.method(console, 'error', () => {});

  await withTestServer(app, async (origin) => {
    const response = await fetch(`${origin}/failure`);
    const body = await response.json();
    assert.equal(response.status, 500);
    assert.equal(body.message, 'Internal server error.');
    assert.equal(body.requestId, response.headers.get('x-request-id'));
    assert.equal(JSON.stringify(body).includes('private database path'), false);
  });
});
