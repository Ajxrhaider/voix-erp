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

  const pruneExpired = (timestamp) => {
    for (const [key, bucket] of attempts) {
      if (bucket.resetAt <= timestamp) attempts.delete(key);
    }
  };

  const clearAttempts = (req) => {
    // A successful action resets its account bucket, but not the shared IP
    // budget: otherwise an attacker with one valid account can repeatedly
    // reset the IP limit while guessing other users.
    const [, accountKey] = getKeys(req);
    if (accountKey) attempts.delete(accountKey);
  };

  const storeAttempt = (key, timestamp) => {
    const current = attempts.get(key);
    const bucket = current && current.resetAt > timestamp
      ? { count: current.count + 1, resetAt: current.resetAt }
      : { count: 1, resetAt: timestamp + safeWindowMs };

    attempts.set(key, bucket);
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
    ].find(({ bucket, limit }) => bucket && bucket.resetAt > timestamp && bucket.count >= limit)?.bucket;

    if (blockedBucket) {
      const retryAfterSeconds = Math.max(1, Math.ceil((blockedBucket.resetAt - timestamp) / 1000));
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
    return next();
  };

  return { middleware, clearAttempts, get bucketCount() { return attempts.size; } };
}

export const loginRateLimiter = createLoginRateLimiter();
