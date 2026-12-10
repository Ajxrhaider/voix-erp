/**
 * login Rate Limit (test)
 *
 * Express middleware.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { requestContext } from './requestContext.js';
import { createLoginRateLimiter } from './loginRateLimit.js';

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

function createLoginTestApp(limiter) {
  const app = express();
  app.use(requestContext);
  app.use(express.json());
  app.post('/login', limiter.middleware, (req, res) => {
    if (req.body.password === 'correct') {
      limiter.clearAttempts(req);
      return res.json({ status: 'authenticated' });
    }
    return res.status(401).json({ message: 'Invalid credentials.' });
  });
  return app;
}

test('login limiter blocks repeated guesses per IP and returns a bounded retry delay', async () => {
  let now = 10_000;
  const limiter = createLoginRateLimiter({ maxAttemptsPerAccount: 2, maxAttemptsPerIp: 2, windowMs: 60_000, now: () => now });
  const app = createLoginTestApp(limiter);

  await withTestServer(app, async (origin) => {
    const first = await fetch(`${origin}/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Admin', password: 'wrong-one' })
    });
    const second = await fetch(`${origin}/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong-two' })
    });
    const blocked = await fetch(`${origin}/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'other-user', password: 'wrong-three' })
    });
    const body = await blocked.json();

    assert.equal(first.status, 401);
    assert.equal(second.status, 401);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '60');
    assert.equal(body.retryAfterSeconds, 60);
    assert.equal(body.requestId, blocked.headers.get('x-request-id'));

    now += 60_001;
    const afterWindow = await fetch(`${origin}/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'other-user', password: 'wrong-four' })
    });
    assert.equal(afterWindow.status, 401);
  });
});

test('an account bucket throttles repeated guesses without prematurely locking a shared office IP', async () => {
  const limiter = createLoginRateLimiter({
    maxAttemptsPerAccount: 2,
    maxAttemptsPerIp: 3,
    windowMs: 60_000
  });
  const app = createLoginTestApp(limiter);

  await withTestServer(app, async (origin) => {
    const post = (username, password) => fetch(`${origin}/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });

    assert.equal((await post('employee-one', 'wrong-one')).status, 401);
    assert.equal((await post('employee-one', 'wrong-two')).status, 401);
    const accountBlocked = await post('employee-one', 'wrong-three');
    assert.equal(accountBlocked.status, 429);
    assert.equal((await post('employee-two', 'wrong-one')).status, 401);
  });
});

test('a successful login clears the account attempt bucket', async () => {
  const limiter = createLoginRateLimiter({ maxAttemptsPerAccount: 3, windowMs: 60_000 });
  const app = createLoginTestApp(limiter);

  await withTestServer(app, async (origin) => {
    const post = (password) => fetch(`${origin}/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'staff-user', password })
    });

    assert.equal((await post('wrong-one')).status, 401);
    assert.equal((await post('wrong-two')).status, 401);
    assert.equal((await post('correct')).status, 200);
    assert.equal((await post('wrong-after-login')).status, 401);
  });
});

test('limiter keys can protect authenticated account actions across changing IP addresses', () => {
  const limiter = createLoginRateLimiter({
    maxAttemptsPerAccount: 2,
    maxAttemptsPerIp: 3,
    windowMs: 60_000,
    message: 'Too many account-action attempts.',
    getKeys: (req) => [`ip:${req.ip}`, `account:${req.user.id}`]
  });
  const invoke = (ip) => {
    let status = 200;
    let body;
    const response = {
      setHeader() { return this; },
      status(nextStatus) { status = nextStatus; return this; },
      json(nextBody) { body = nextBody; return this; }
    };
    limiter.middleware({ ip, user: { id: 'EMP-SYNTHETIC-1' } }, response, () => {});
    return { status, body };
  };

  assert.equal(invoke('192.0.2.10').status, 200);
  assert.equal(invoke('192.0.2.11').status, 200);
  const blocked = invoke('192.0.2.12');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.message, 'Too many account-action attempts.');
});

test('login attempt storage stays bounded when usernames are churned', () => {
  const limiter = createLoginRateLimiter({ maxAttemptsPerAccount: 3, maxBuckets: 100 });
  const response = {
    setHeader() { return this; },
    status() { return this; },
    json() { return this; }
  };

  for (let index = 0; index < 300; index += 1) {
    limiter.middleware({ ip: '127.0.0.1', body: { username: `user-${index}` } }, response, () => {});
  }

  assert.ok(limiter.bucketCount <= 100);
});


test('successful logins cannot reset the shared IP budget', async () => {
  const limiter = createLoginRateLimiter({ maxAttemptsPerAccount: 3, maxAttemptsPerIp: 3, windowMs: 60_000 });
  await withTestServer(createLoginTestApp(limiter), async (origin) => {
    const post = (username, password) => fetch(`${origin}/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    assert.equal((await post('victim', 'wrong')).status, 401);
    assert.equal((await post('known-account', 'correct')).status, 200);
    assert.equal((await post('other-victim', 'wrong')).status, 401);
    assert.equal((await post('another-victim', 'wrong')).status, 429);
  });
});


test('capacity pressure cannot evict active lockouts and recovers after expiry', () => {
  let now = 1_000;
  const limiter = createLoginRateLimiter({ maxBuckets: 100, maxAttemptsPerAccount: 1, maxAttemptsPerIp: 2, windowMs: 60_000, now: () => now });
  const invoke = (ip, username) => {
    let status = 200;
    const headers = {};
    const res = { setHeader(k, v) { headers[k] = v; }, status(v) { status = v; return this; }, json() { return this; } };
    limiter.middleware({ ip, body: { username } }, res, () => {});
    return { status, headers };
  };
  assert.equal(invoke('192.0.2.1', 'target').status, 200);
  for (let i = 0; i < 60; i += 1) invoke(`198.51.100.${i}`, `user-${i}`);
  assert.equal(limiter.bucketCount, 100);
  assert.equal(invoke('192.0.2.1', 'target').status, 429);
  const saturated = invoke('203.0.113.1', 'new');
  assert.equal(saturated.status, 429);
  assert.equal(saturated.headers['Retry-After'], '60');
  now += 60_001;
  assert.equal(invoke('203.0.113.1', 'new').status, 200);
});

test('a delayed success does not erase newer concurrent attempts', () => {
  const limiter = createLoginRateLimiter({ maxAttemptsPerAccount: 2, maxAttemptsPerIp: 20 });
  const res = { setHeader() {}, status(code) { this.code = code; return this; }, json() { return this; } };
  const request = () => ({ ip: '192.0.2.1', body: { username: 'staff' } });
  const older = request();
  limiter.middleware(older, res, () => {});
  limiter.middleware(request(), res, () => {});
  limiter.clearAttempts(older);
  let allowed = false;
  limiter.middleware(request(), res, () => { allowed = true; });
  assert.equal(allowed, true);
  res.code = undefined;
  limiter.middleware(request(), res, () => assert.fail('newer failures must remain counted'));
  assert.equal(res.code, 429);
});

test('retry-after reflects the last of multiple active lockouts to expire', () => {
  let now = 0;
  const limiter = createLoginRateLimiter({ maxAttemptsPerAccount: 1, maxAttemptsPerIp: 1, windowMs: 10_000, now: () => now,
    getKeys: (req) => [`ip:${req.ip}`, `account:${req.user}`] });
  const res = { headers: {}, setHeader(key, value) { this.headers[key] = value; }, status() { return this; }, json() { return this; } };
  const run = (ip, user) => limiter.middleware({ ip, user }, res, () => {});
  run('a', 'first');
  now = 5_000;
  run('b', 'second');
  run('a', 'second');
  assert.equal(res.headers['Retry-After'], '10');
});
