/**
 * security Headers (test)
 *
 * Express middleware.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { createSecurityHeaders } from './securityHeaders.js';

async function withSecurityServer({ production = false } = {}, run) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(createSecurityHeaders({ production }));
  app.get('/status', (_req, res) => res.json({ ok: true }));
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

test('API security headers prevent MIME sniffing, framing, and excess browser permissions', async () => {
  await withSecurityServer({}, async (origin) => {
    const response = await fetch(`${origin}/status`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
    assert.equal(response.headers.get('strict-transport-security'), null);
  });
});

test('production HSTS is only sent for requests Express considers secure', async () => {
  await withSecurityServer({ production: true }, async (origin) => {
    const insecureResponse = await fetch(`${origin}/status`);
    assert.equal(insecureResponse.headers.get('strict-transport-security'), null);

    const secureResponse = await fetch(`${origin}/status`, {
      headers: { 'X-Forwarded-Proto': 'https' }
    });
    assert.equal(secureResponse.headers.get('strict-transport-security'), 'max-age=15552000');
  });
});
