/**
 * login Rate Limit
 *
 * Express middleware.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { createHash } from 'node:crypto';

const DEFAULT_MAX_ATTEMPTS_PER_ACCOUNT = 10;
const DEFAULT_MAX_ATTEMPTS_PER_IP = 50;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_BUCKETS = 20_000;

function getRequestKeys(req) {
  const ipAddress = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
  const username = typeof req.body?.username === 'string'
    ? req.body.username.trim().toLowerCase().slice(0, 128)
    : '';
  const usernameHash = createHash('sha256').update(username || '<missing>').digest('hex');

  // The IP bucket prevents attempts from bypassing throttling by cycling through
  // usernames; the second bucket limits repeated guesses against one account.
  return [`ip:${ipAddress}`, `ip-user:${ipAddress}:${usernameHash}`];
}

export function createLoginRateLimiter({
  maxAttemptsPerAccount = DEFAULT_MAX_ATTEMPTS_PER_ACCOUNT,
  maxAttemptsPerIp = DEFAULT_MAX_ATTEMPTS_PER_IP,
  windowMs = DEFAULT_WINDOW_MS,
  maxBuckets = DEFAULT_MAX_BUCKETS,
  now = Date.now,
  getKeys = getRequestKeys,
  message = 'Too many sign-in attempts. Try again shortly.'
} = {}) {
  const safeMaxAttemptsPerAccount = Number.isInteger(maxAttemptsPerAccount) && maxAttemptsPerAccount > 0
    ? maxAttemptsPerAccount
    : DEFAULT_MAX_ATTEMPTS_PER_ACCOUNT;
  const safeMaxAttemptsPerIp = Number.isInteger(maxAttemptsPerIp) && maxAttemptsPerIp > 0
    ? maxAttemptsPerIp
    : DEFAULT_MAX_ATTEMPTS_PER_IP;
  const safeWindowMs = Number.isFinite(windowMs) && windowMs > 0
    ? windowMs
    : DEFAULT_WINDOW_MS;
  const safeMaxBuckets = Number.isInteger(maxBuckets) && maxBuckets >= 100
    ? maxBuckets
    : DEFAULT_MAX_BUCKETS;
  const attempts = new Map();
  const requestSnapshots = new WeakMap();

  const pruneExpired = (timestamp) => {
    for (const [key, bucket] of attempts) {
      if (bucket.resetAt <= timestamp) attempts.delete(key);
    }
  };

  const clearAttempts = (req) => {
    // Only clear attempts observed when this request entered the limiter.
    // A slower successful request must not erase newer concurrent failures.
    const snapshot = requestSnapshots.get(req);
    requestSnapshots.delete(req);
    if (!snapshot || attempts.get(snapshot.key) !== snapshot.bucket) return;
    snapshot.bucket.clearedThrough = Math.max(snapshot.bucket.clearedThrough, snapshot.count);
    if (snapshot.bucket.count === snapshot.bucket.clearedThrough) attempts.delete(snapshot.key);
  };

  const storeAttempt = (key, timestamp) => {
    let bucket = attempts.get(key);
    if (!bucket || bucket.resetAt <= timestamp) {
      bucket = { count: 0, clearedThrough: 0, resetAt: timestamp + safeWindowMs };
      attempts.set(key, bucket);
    }
    bucket.count += 1;
    return bucket;
  };

  const middleware = (req, res, next) => {
    const timestamp = now();
    pruneExpired(timestamp);
    const keys = getKeys(req);
    const [ipKey, accountKey] = keys;
    const blockedBucket = [
      { bucket: attempts.get(ipKey), limit: safeMaxAttemptsPerIp },
      { bucket: attempts.get(accountKey), limit: safeMaxAttemptsPerAccount }
    ].filter(({ bucket, limit }) => bucket && bucket.resetAt > timestamp && bucket.count - bucket.clearedThrough >= limit).map(({ bucket }) => bucket);

    if (blockedBucket.length) {
      const latestReset = Math.max(...blockedBucket.map((bucket) => bucket.resetAt));
      const retryAfterSeconds = Math.max(1, Math.ceil((latestReset - timestamp) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        message,
        retryAfterSeconds,
        requestId: req.requestId || null
      });
    }

    // Never evict an unexpired bucket to make room: cycling other IPs or
    // usernames could otherwise erase an active lockout. At capacity, fail
    // closed for new keys until the earliest bucket expires.
    const missingKeys = new Set(keys.filter((key) => !attempts.has(key)));
    if (attempts.size + missingKeys.size > safeMaxBuckets) {
      let earliestReset = Infinity;
      for (const bucket of attempts.values()) earliestReset = Math.min(earliestReset, bucket.resetAt);
      const retryAfterSeconds = Math.max(1, Math.ceil((earliestReset - timestamp) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({ message, retryAfterSeconds, requestId: req.requestId || null });
    }

    for (const key of keys) storeAttempt(key, timestamp);
    const bucket = attempts.get(accountKey);
    if (bucket) requestSnapshots.set(req, { key: accountKey, bucket, count: bucket.count });
    return next();
  };

  return { middleware, clearAttempts, get bucketCount() { return attempts.size; } };
}

export const loginRateLimiter = createLoginRateLimiter();
