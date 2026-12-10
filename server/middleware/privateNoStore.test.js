/**
 * private No Store (test)
 *
 * Express middleware.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { privateNoStore } from './privateNoStore.js';

test('private API responses are never stored by browsers or shared caches', async () => {
  const app = express();
  app.use('/api', privateNoStore);
  app.get('/api/private', (_req, res) => res.json({ ok: true }));
  app.get('/api/denied', (_req, res) => res.status(403).json({ message: 'Denied' }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const [pathname, expectedStatus] of [['/api/private', 200], ['/api/denied', 403]]) {
      const response = await fetch(`${origin}${pathname}`);
      assert.equal(response.status, expectedStatus);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
