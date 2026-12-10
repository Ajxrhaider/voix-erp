/**
 * health (test)
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import Database from 'better-sqlite3';
import { requestContext } from '../middleware/requestContext.js';
import { createHealthRouter } from './health.js';

async function withHealthServer(database, run) {
  const app = express();
  app.use(requestContext);
  app.use(createHealthRouter(database));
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

test('health liveness is non-cacheable and does not depend on the database', async () => {
  await withHealthServer(null, async (origin) => {
    const response = await fetch(`${origin}/health`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'voix-erp-api');
    assert.ok(Number.isInteger(body.uptimeSeconds) && body.uptimeSeconds >= 0);
    assert.equal(body.requestId, response.headers.get('x-request-id'));
  });
});

test('readiness reports database health without exposing SQLite errors', async () => {
  const database = { prepare: () => ({ get: () => ({ count: 7 }) }) };
  await withHealthServer(database, async (origin) => {
    const response = await fetch(`${origin}/health/ready`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(body.checks, { database: 'ok' });
    assert.equal(body.status, 'ready');
    assert.ok(Number.isInteger(body.uptimeSeconds) && body.uptimeSeconds >= 0);
    assert.equal(body.requestId, response.headers.get('x-request-id'));
  });

  const unavailableDatabase = { prepare: () => { throw new Error('private database path'); } };
  await withHealthServer(unavailableDatabase, async (origin) => {
    const response = await fetch(`${origin}/health/ready`);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(body.status, 'not_ready');
    assert.deepEqual(body.checks, { database: 'unavailable' });
    assert.equal(body.requestId, response.headers.get('x-request-id'));
    assert.equal(JSON.stringify(body).includes('private database path'), false);
  });
});


test('readiness rejects an empty or incomplete SQLite database', async () => {
  const database = new Database(':memory:');
  try {
    await withHealthServer(database, async (origin) => {
      assert.equal((await fetch(`${origin}/health/ready`)).status, 503);
      for (const name of ['users', 'user_sessions', 'customers', 'tickets', 'inventory', 'accounting_ledger', 'notifications']) {
        database.exec(`CREATE TABLE ${name} (id INTEGER)`);
      }
      assert.equal((await fetch(`${origin}/health/ready`)).status, 200);
      database.exec('DROP TABLE tickets');
      assert.equal((await fetch(`${origin}/health/ready`)).status, 503);
    });
  } finally {
    database.close();
  }
});
