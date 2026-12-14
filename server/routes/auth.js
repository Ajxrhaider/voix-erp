/**
 * auth
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import express from 'express';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import db, { generateId } from '../db.js';
import { canViewCustomerPaymentNotifications, syncUpcomingPaymentNotifications } from '../services/paymentReminders.js';
import { syncSlaNotifications } from '../services/slaNotifications.js';
import { writeAuditLog } from '../services/auditLog.js';
import { createLoginRateLimiter, loginRateLimiter } from '../middleware/loginRateLimit.js';
import { emitSessionRevoked } from '../middleware/socketAuthentication.js';
import { validateNewPassword } from '../utils/passwordPolicy.js';
import { logServerError } from '../utils/safeLogger.js';
import { parseJsonStringArray } from '../../shared/safeJson.js';
import { loadPageGrants } from '../services/pageAccess.js';
import { readGrantForRequest } from '../middleware/pageAccessGuard.js';

const router = express.Router();
const SESSION_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const DUMMY_LOGIN_PASSWORD_HASH = bcrypt.hashSync(randomBytes(32).toString('hex'), 10);
const CAN_VIEW_STAFF_DIRECTORY = ['HR', 'Management', 'GM', 'Dev'];
const CAN_LOOKUP_STAFF = [...CAN_VIEW_STAFF_DIRECTORY, 'HOD Fiber', 'Fiber', 'NOC', 'HOD NOC'];
const VALID_STAFF_ROLES = new Set([
  'GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber',
  'Fiber', 'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'
]);
const PRIVILEGED_STAFF_ROLES = new Set(['GM', 'Management', 'Dev', 'Admin']);
const STAFF_ROLE_ADMINISTRATORS = new Set(['GM', 'Management', 'Dev']);

function rolesForUser(user) {
  return parseJsonStringArray(user?.roles);
}

function canManagePrivilegedStaffRoles(user) {
  return rolesForUser(user).some((role) => STAFF_ROLE_ADMINISTRATORS.has(role));
}

function positiveIntegerQuery(value, maximum) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= maximum ? parsed : null;
}

const JWT_SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'voix_erp_dev_secret_key_2026');
if (!JWT_SECRET) throw new Error('JWT_SECRET must be set before starting the API in production.');

export function validateActiveSessionToken(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
    return { valid: false, reason: 'invalid' };
  }

  let claims;
  try {
    claims = jwt.verify(token, JWT_SECRET);
  } catch {
    return { valid: false, reason: 'invalid' };
  }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
    return { valid: false, reason: 'invalid' };
  }
  if (typeof claims.id !== 'string' || !claims.id
    || typeof claims.sid !== 'string' || !claims.sid) {
    return { valid: false, reason: 'missing_session', claims };
  }

  let session;
  try {
    session = db.prepare(`
      SELECT id, user_id, last_activity_ms, revoked_at
      FROM user_sessions
      WHERE id = ? AND user_id = ?
    `).get(claims.sid, claims.id);
  } catch (error) {
    return { valid: false, reason: 'unavailable', error };
  }

  if (!session || session.revoked_at) return { valid: false, reason: 'revoked', claims };

  const lastActivity = Number(session.last_activity_ms);
  if (!Number.isFinite(lastActivity) || lastActivity <= 0 || now - lastActivity >= SESSION_IDLE_TIMEOUT_MS) {
    try {
      db.prepare('UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND revoked_at IS NULL')
        .run(session.id);
    } catch (error) {
      return { valid: false, reason: 'unavailable', error };
    }
    return { valid: false, reason: 'expired', claims };
  }

  return { valid: true, claims };
}

const passwordChangeRateLimiter = createLoginRateLimiter({
  maxAttemptsPerAccount: 5,
  message: 'Too many password-change attempts. Try again shortly.',
  getKeys: (req) => {
    const ipAddress = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
    const userId = String(req.user?.id || 'unknown').slice(0, 128);
    return [`password-ip:${ipAddress}`, `password-account:${userId}`];
  }
});

// A reset is an administrative act, not a second password guess: its own
// bucket, keyed on the operator so an admin can reset a whole directory without
// racing a self-service lockout, while a scripted loop still gets throttled.
const adminPasswordResetLimiter = createLoginRateLimiter({
  maxAttemptsPerAccount: 30,
  maxAttemptsPerIp: 100,
  windowMs: 15 * 60 * 1000,
  message: 'Too many password-reset attempts. Try again shortly.',
  getKeys: (req) => {
    const ipAddress = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
    const userId = String(req.user?.id || 'unknown').slice(0, 128);
    return [`reset-ip:${ipAddress}`, `reset-account:${userId}`];
  }
});

export const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = typeof authHeader === 'string' ? authHeader.split(' ')[1] : '';
  if (!token) return res.status(401).json({ message: 'Authentication required' });

  const validation = validateActiveSessionToken(token);
  if (!validation.valid) {
    if (validation.reason === 'unavailable') return next(validation.error);
    if (validation.reason === 'expired') {
      emitSessionRevoked(req.io, [validation.claims?.sid]);
      return res.status(401).json({ message: 'Your session expired after 10 minutes of inactivity. Please sign in again.' });
    }
    if (validation.reason === 'invalid') return res.status(401).json({ message: 'Session expired or invalid' });
    return res.status(401).json({ message: 'Session expired. Please sign in again.' });
  }

  req.user = validation.claims;
  return next();
};

export const requireRoles = (allowedRoles = []) => {
  return (req, res, next) => {
    const userRoles = parseJsonStringArray(req.user?.roles);

    // GM, Management, AND Dev have master override access
    const hasAccess = userRoles.some(role => allowedRoles.includes(role))
      || userRoles.includes('Management')
      || userRoles.includes('GM')
      || userRoles.includes('Dev')
      // Last, because it is the only branch that touches the database: a page
      // shared with this account admits a READ of that page's API and nothing
      // more. Writes keep the role list above.
      || Boolean(readGrantForRequest(req));

    if (!hasAccess) return res.status(403).json({ message: 'Access denied. Insufficient administrative privileges.' });
    next();
  };
};

router.post('/login', loginRateLimiter.middleware, async (req, res, next) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string'
    || !username.trim() || !password) {
    return res.status(400).json({ message: 'Username and password required' });
  }
  if (username.length > 128 || password.length > 1024) {
    return res.status(400).json({ message: 'Username or password is too long.' });
  }

  try {
    const normalizedUsername = username.trim();
    const user = db.prepare('SELECT * FROM users WHERE username = ? OR id = ?')
      .get(normalizedUsername.toLowerCase(), normalizedUsername);
    const passwordMatches = await bcrypt.compare(password, user?.password || DUMMY_LOGIN_PASSWORD_HASH);
    if (!user || !passwordMatches) return res.status(401).json({ message: 'Invalid credentials' });
    if (!user.is_active) return res.status(403).json({ message: 'Profile is deactivated. Contact HR.' });

    const rolesArray = parseJsonStringArray(user.roles);
    if (rolesArray.length === 0) {
      return res.status(403).json({ message: 'Profile roles are not configured correctly. Contact an administrator.' });
    }
    const sessionId = generateId('auth_session', 'SES');
    const now = Date.now();
    db.prepare('DELETE FROM user_sessions WHERE revoked_at IS NOT NULL OR last_activity_ms < ?')
      .run(now - (30 * 24 * 60 * 60 * 1000));
    db.prepare('INSERT INTO user_sessions (id, user_id, last_activity_ms) VALUES (?, ?, ?)')
      .run(sessionId, user.id, now);
    const token = jwt.sign({
      id: user.id,
      username: user.username,
      roles: rolesArray,
      fullname: user.fullname,
      department: user.department,
      sid: sessionId
    }, JWT_SECRET, { expiresIn: '24h' });

    loginRateLimiter.clearAttempts(req);
    return res.json({ token, user: { id: user.id, username: user.username, fullname: user.fullname, email: user.email, roles: rolesArray, department: user.department } });
  } catch (error) {
    return next(error);
  }
});

router.post('/activity', authenticateToken, (req, res) => {
  const now = Date.now();
  const result = db.prepare(`
    UPDATE user_sessions
    SET last_activity_ms = ?
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL
  `).run(now, req.user.sid, req.user.id);
  if (result.changes === 0) return res.status(401).json({ message: 'Session expired. Please sign in again.' });
  res.json({ last_activity_ms: now });
});

router.post('/logout', authenticateToken, (req, res) => {
  const result = db.prepare(`
    UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL
  `).run(req.user.sid, req.user.id);
  if (result.changes > 0) emitSessionRevoked(req.io, [req.user.sid]);
  res.json({ message: 'Signed out.' });
});

router.get('/staff', authenticateToken, requireRoles(CAN_LOOKUP_STAFF), (req, res) => {
  const userRoles = parseJsonStringArray(req.user.roles);
  const canViewPrivateDirectoryFields = userRoles.some((role) => CAN_VIEW_STAFF_DIRECTORY.includes(role));
  const staff = canViewPrivateDirectoryFields
    ? db.prepare(`
      SELECT id, fullname, email, roles, department, is_active
      FROM users ORDER BY id ASC
    `).all()
    : db.prepare(`
      SELECT id, fullname, roles, department, is_active
      FROM users ORDER BY id ASC
    `).all();
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(staff.map((person) => ({ ...person, roles: parseJsonStringArray(person.roles) })));
});

// Bulk provisioning accepts explicit credentials and roles only; it never treats
// a customer import as an account request or silently grants a default role.
router.post('/staff/import', authenticateToken, requireRoles(['GM', 'HR', 'Management']), async (req, res, next) => {
  const rows = req.body?.rows;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 50) return res.status(400).json({ message: 'Provide between 1 and 50 staff rows.' });
  const names = new Set();
  const emails = new Set();
  const normalized = [];
  for (const [index, row] of rows.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return res.status(400).json({ message: `Row ${index + 2}: invalid row.` });
    const { username, fullname, password, email, department, roles } = row;
    if (typeof username !== 'string' || !/^[a-z0-9._-]{3,64}$/.test(username.trim().toLowerCase()) || typeof fullname !== 'string' || !fullname.trim() || fullname.trim().length > 120) {
      return res.status(400).json({ message: `Row ${index + 2}: provide a full name and a 3–64 character username using letters, numbers, dot, underscore or hyphen.` });
    }
    const passwordError = validateNewPassword(password);
    if (passwordError) return res.status(400).json({ message: `Row ${index + 2}: ${passwordError}` });
    if (!Array.isArray(roles) || !roles.length || roles.some((role) => typeof role !== 'string' || !VALID_STAFF_ROLES.has(role.trim()))) return res.status(400).json({ message: `Row ${index + 2}: select recognized roles.` });
    const nextRoles = [...new Set(roles.map((role) => role.trim()))];
    if (!canManagePrivilegedStaffRoles(req.user) && nextRoles.some((role) => PRIVILEGED_STAFF_ROLES.has(role))) return res.status(403).json({ message: `Row ${index + 2}: only management can assign privileged roles.` });
    const user = username.trim().toLowerCase();
    if (email != null && typeof email !== 'string') return res.status(400).json({ message: `Row ${index + 2}: invalid email.` });
    const mail = (email || '').trim().toLowerCase();
    if (mail && (mail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail))) return res.status(400).json({ message: `Row ${index + 2}: invalid email.` });
    if (department != null && (typeof department !== 'string' || department.length > 120)) return res.status(400).json({ message: `Row ${index + 2}: invalid department.` });
    if (names.has(user) || (mail && emails.has(mail))) return res.status(409).json({ message: `Row ${index + 2}: duplicate username or email in file; nothing was imported.` });
    names.add(user); if (mail) emails.add(mail);
    normalized.push({ username: user, fullname: fullname.trim(), password, email: mail || null, department: department?.trim() || 'General', roles: nextRoles });
  }
  try {
    // Hash outside the write transaction; recheck collisions while holding it.
    const prepared = [];
    for (const row of normalized) prepared.push({ ...row, hash: await bcrypt.hash(row.password, 10) });
    const insertBatch = db.transaction(() => {
      const exists = db.prepare('SELECT id FROM users WHERE lower(username) = ? OR (? IS NOT NULL AND lower(email) = ?)');
      for (const row of prepared) if (exists.get(row.username, row.email, row.email)) return false;
      const insert = db.prepare('INSERT INTO users (id, username, password, fullname, email, roles, department) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const row of prepared) {
        const id = generateId('staff', 'EMP');
        insert.run(id, row.username, row.hash, row.fullname, row.email, JSON.stringify(row.roles), row.department);
        writeAuditLog({ actorUserId: req.user.id, actorLabel: req.user.fullname || req.user.username, entityType: 'staff', entityId: id, action: 'staff_imported' });
      }
      return true;
    });
    if (!insertBatch.immediate()) return res.status(409).json({ message: 'A username or email already exists; nothing was imported. Review the staff directory.' });
    const warnings = [];
    try { req.io?.emit('erp-data-changed'); } catch (error) {
      logServerError('staff_import_notification_failed', error, req);
      warnings.push('Accounts were created, but live updates could not be sent.');
    }
    return res.status(201).json({ count: prepared.length, ...(warnings.length ? { warnings } : {}) });
  } catch (error) {
    if (String(error?.code || '').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ message: 'The staff list conflicts with existing accounts; nothing was imported.' });
    return next(error);
  }
});

router.post('/staff', authenticateToken, requireRoles(['GM', 'HR', 'Management']), async (req, res, next) => {
  const { username, password, fullname, email, phone, roles, department } = req.body || {};
  if (!username || !password || !fullname) return res.status(400).json({ message: 'Missing required fields' });
  const passwordError = validateNewPassword(password);
  if (passwordError) return res.status(400).json({ message: passwordError });
  if (!Array.isArray(roles) || roles.length === 0
    || roles.some((role) => typeof role !== 'string' || !VALID_STAFF_ROLES.has(role.trim()))) {
    return res.status(400).json({ message: 'Select one or more recognized staff roles.' });
  }
  const nextRoles = [...new Set(roles.map((role) => role.trim()))];
  if (!canManagePrivilegedStaffRoles(req.user) && nextRoles.some((role) => PRIVILEGED_STAFF_ROLES.has(role))) {
    return res.status(403).json({ message: 'Only management roles can assign privileged staff roles.' });
  }

  try {
    const newEmpId = generateId('staff', 'EMP');
    const hash = await bcrypt.hash(password, 10);
    db.prepare(`INSERT INTO users (id, username, password, fullname, email, phone, roles, department) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(newEmpId, username.toLowerCase().trim(), hash, fullname, email, phone || '', JSON.stringify(nextRoles), department || 'General');
    res.status(201).json({ message: 'Staff created' });
  } catch (error) {
    if (String(error?.code || '').startsWith('SQLITE_CONSTRAINT')) {
      return res.status(400).json({ message: 'Username or Email already registered' });
    }
    return next(error);
  }
});

router.patch('/staff/:id/role', authenticateToken, requireRoles(['GM', 'HR', 'Management']), (req, res) => {
  const { roles, department } = req.body;
  if (!Array.isArray(roles) || roles.length === 0
    || roles.some((role) => typeof role !== 'string' || !VALID_STAFF_ROLES.has(role.trim()))) {
    return res.status(400).json({ message: 'Provide at least one recognized staff role.' });
  }
  const nextRoles = [...new Set(roles.map((role) => role.trim()))];
  const mayManagePrivilegedRoles = canManagePrivilegedStaffRoles(req.user);
  const roleSignature = (values) => JSON.stringify([...new Set(values)].sort());

  const updateRole = db.transaction(() => {
    const target = db.prepare('SELECT id, roles FROM users WHERE id = ?').get(req.params.id);
    if (!target) return { notFound: true };

    const currentRoles = parseJsonStringArray(target.roles)
      .map((role) => role.trim())
      .filter(Boolean);
    if (!mayManagePrivilegedRoles
      && [...currentRoles, ...nextRoles].some((role) => PRIVILEGED_STAFF_ROLES.has(role))) {
      return { forbidden: true };
    }
    const roleChanged = roleSignature(currentRoles) !== roleSignature(nextRoles);
    db.prepare('UPDATE users SET roles = ?, department = COALESCE(?, department) WHERE id = ?')
      .run(JSON.stringify(nextRoles), department, target.id);
    let revokedSessionIds = [];
    if (roleChanged) {
      revokedSessionIds = db.prepare(`
        SELECT id FROM user_sessions
        WHERE user_id = ? AND revoked_at IS NULL
      `).all(target.id).map((session) => session.id);
      db.prepare(`
        UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND revoked_at IS NULL
      `).run(target.id);
    }
    return { roleChanged, revokedSessionIds };
  });

  const result = updateRole();
  if (result.notFound) return res.status(404).json({ message: 'Staff account not found.' });
  if (result.forbidden) return res.status(403).json({ message: 'Only management roles can assign or edit privileged staff roles.' });
  emitSessionRevoked(req.io, result.revokedSessionIds);
  req.io?.emit('erp-data-changed');
  return res.json({ message: 'Roles updated.' });
});

// Live session refresh. The token carries the roles a person had at sign-in;
// page grants can change while they are signed in, so the client re-reads both
// from here instead of trusting a stale payload. Roles are re-read from the
// database too: if an administrator changed them, the API (which checks the
// database-linked session on every request) is already enforcing the new ones.
router.get('/me', authenticateToken, (req, res) => {
  const user = db.prepare('SELECT id, username, fullname, email, roles, department, is_active FROM users WHERE id = ?')
    .get(req.user.id);
  if (!user) return res.status(401).json({ message: 'Session expired. Please sign in again.' });
  if (!user.is_active) return res.status(403).json({ message: 'Profile is deactivated. Contact HR.' });

  res.json({
    user: {
      id: user.id,
      username: user.username,
      fullname: user.fullname,
      email: user.email,
      roles: parseJsonStringArray(user.roles),
      department: user.department
    },
    pageGrants: loadPageGrants()
  });
});

router.get('/notifications', authenticateToken, (req, res) => {
  // Free instances may sleep between scheduled sweeps; refresh due-payment and
  // service-level alerts whenever a signed-in user opens the notification feed.
  syncUpcomingPaymentNotifications(req.io);
  syncSlaNotifications(req.io);
  const financialNotificationFilter = canViewCustomerPaymentNotifications(req.user.roles)
    ? ''
    : "AND lower(type) NOT IN ('payment', 'payment due')";
  const notifs = db.prepare(`
    SELECT id, title, message, type, created_at
    FROM notifications
    WHERE user_id = ? AND is_read = 0
      ${financialNotificationFilter}
    ORDER BY created_at DESC, id DESC
    LIMIT 50
  `).all(req.user.id);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(notifs);
});

router.get('/notifications/history', authenticateToken, (req, res) => {
  const view = req.query.view === undefined ? 'all' : req.query.view;
  const rawQuery = req.query.q === undefined ? '' : req.query.q;
  if (typeof view !== 'string' || !['all', 'read', 'unread'].includes(view)) {
    return res.status(400).json({ message: 'Choose all, read, or unread notifications.' });
  }
  if (typeof rawQuery !== 'string' || rawQuery.length > 100) {
    return res.status(400).json({ message: 'Notification search must be a text value of at most 100 characters.' });
  }

  const limit = req.query.limit === undefined ? 30 : positiveIntegerQuery(req.query.limit, 100);
  const cursor = req.query.cursor === undefined
    ? null
    : positiveIntegerQuery(req.query.cursor, Number.MAX_SAFE_INTEGER);
  if (!limit || (req.query.cursor !== undefined && !cursor)) {
    return res.status(400).json({ message: 'Notification page limit must be 1–100 and cursor must be a positive integer.' });
  }

  try {
    // The history page can be opened directly on a sleeping free-tier instance,
    // so refresh the same due-payment and SLA feeds that the header uses.
    syncUpcomingPaymentNotifications(req.io);
    syncSlaNotifications(req.io);
    const filters = ['user_id = ?'];
    const values = [req.user.id];
    if (view === 'read') filters.push('is_read = 1');
    if (view === 'unread') filters.push('is_read = 0');
    if (!canViewCustomerPaymentNotifications(req.user.roles)) {
      filters.push("lower(type) NOT IN ('payment', 'payment due')");
    }
    const search = rawQuery.trim();
    if (search) {
      filters.push("instr(lower(coalesce(title, '') || ' ' || coalesce(message, '')), lower(?)) > 0");
      values.push(search);
    }
    if (cursor) {
      filters.push('id < ?');
      values.push(cursor);
    }

    const rows = db.prepare(`
      SELECT id, title, message, type, is_read, created_at
      FROM notifications
      WHERE ${filters.join(' AND ')}
      ORDER BY id DESC
      LIMIT ?
    `).all(...values, limit + 1);
    const hasMore = rows.length > limit;
    const entries = rows.slice(0, limit);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({
      entries,
      has_more: hasMore,
      next_cursor: hasMore && entries.length ? entries.at(-1).id : null
    });
  } catch (error) {
    logServerError('notifications_history_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Notification history could not be loaded.' });
  }
});

router.patch('/notifications/:id/read', authenticateToken, (req, res) => {
  const financialNotificationFilter = canViewCustomerPaymentNotifications(req.user.roles)
    ? ''
    : "AND lower(type) NOT IN ('payment', 'payment due')";
  const result = db.prepare(`
    UPDATE notifications SET is_read = 1
    WHERE id = ? AND user_id = ? ${financialNotificationFilter}
  `).run(req.params.id, req.user.id);
  if (result.changes === 0) return res.status(404).json({ message: 'Notification not found.' });
  res.json({ message: 'Notification marked as read.' });
});

router.patch('/notifications/read-all', authenticateToken, (req, res) => {
  const rawQuery = req.query.q === undefined ? '' : req.query.q;
  if (typeof rawQuery !== 'string' || rawQuery.length > 100) {
    return res.status(400).json({ message: 'Notification search must be a text value of at most 100 characters.' });
  }

  const filters = ['user_id = ?', 'is_read = 0'];
  const values = [req.user.id];
  if (!canViewCustomerPaymentNotifications(req.user.roles)) {
    filters.push("lower(type) NOT IN ('payment', 'payment due')");
  }
  const search = rawQuery.trim();
  if (search) {
    filters.push("instr(lower(coalesce(title, '') || ' ' || coalesce(message, '')), lower(?)) > 0");
    values.push(search);
  }
  const result = db.prepare(`
    UPDATE notifications SET is_read = 1
    WHERE ${filters.join(' AND ')}
  `).run(...values);
  res.json({ message: 'Notifications marked as read.', updated_count: result.changes });
});

router.patch('/profile', authenticateToken, (req, res, next) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ message: 'Provide profile details as a JSON object.' });
  }

  const existing = db.prepare('SELECT fullname, email, phone FROM users WHERE id = ?').get(req.user.id);
  if (!existing) return res.status(404).json({ message: 'User profile not found.' });

  const fullname = Object.hasOwn(body, 'fullname')
    ? (typeof body.fullname === 'string' ? body.fullname.trim() : null)
    : existing.fullname;
  if (!fullname || fullname.length > 120) {
    return res.status(400).json({ message: 'Full name is required and must be no longer than 120 characters.' });
  }

  let email = existing.email;
  if (Object.hasOwn(body, 'email')) {
    if (body.email !== null && typeof body.email !== 'string') {
      return res.status(400).json({ message: 'Enter a valid email address.' });
    }
    email = String(body.email || '').trim().toLowerCase() || null;
    if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      return res.status(400).json({ message: 'Enter a valid email address.' });
    }
    if (email && db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id <> ?').get(email, req.user.id)) {
      return res.status(409).json({ message: 'That email address is already associated with another account.' });
    }
  }

  let phone = existing.phone;
  if (Object.hasOwn(body, 'phone')) {
    if (body.phone !== null && typeof body.phone !== 'string') {
      return res.status(400).json({ message: 'Phone number must be text no longer than 40 characters.' });
    }
    phone = String(body.phone || '').trim() || null;
    if (phone && (phone.length > 40 || /[\u0000-\u001f\u007f]/.test(phone))) {
      return res.status(400).json({ message: 'Phone number must be text no longer than 40 characters.' });
    }
  }

  try {
    db.prepare('UPDATE users SET fullname = ?, email = ?, phone = ? WHERE id = ?')
      .run(fullname, email, phone, req.user.id);
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ message: 'That email address is already associated with another account.' });
    }
    return next(error);
  }

  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({
    message: 'Profile updated.',
    user: { fullname, email, phone }
  });
});

router.post('/change-password', authenticateToken, passwordChangeRateLimiter.middleware, async (req, res, next) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== 'string' || currentPassword.length === 0 || currentPassword.length > 1024) {
    return res.status(400).json({ message: 'Enter your current password.' });
  }

  const passwordError = validateNewPassword(newPassword);
  if (passwordError) return res.status(400).json({ message: passwordError });

  try {
    const user = db.prepare('SELECT password FROM users WHERE id = ?').get(req.user.id);
    if (!user?.password) return res.status(401).json({ message: 'Session expired. Please sign in again.' });

    const currentPasswordMatches = await bcrypt.compare(currentPassword, user.password);
    if (!currentPasswordMatches) return res.status(403).json({ message: 'Current password incorrect.' });

    if (await bcrypt.compare(newPassword, user.password)) {
      return res.status(400).json({ message: 'Choose a password you have not used for this account.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    const changedAt = Date.now();
    const changePassword = db.transaction(() => {
      const activeSession = db.prepare(`
        SELECT id FROM user_sessions
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL
      `).get(req.user.sid, req.user.id);
      if (!activeSession) return { status: 'session_expired' };

      const updatePassword = db.prepare(`
        UPDATE users SET password = ?
        WHERE id = ? AND password = ?
      `).run(passwordHash, req.user.id, user.password);
      if (updatePassword.changes === 0) return { status: 'credentials_changed' };

      const revokedSessionIds = db.prepare(`
        SELECT id FROM user_sessions
        WHERE user_id = ? AND id <> ? AND revoked_at IS NULL
      `).all(req.user.id, req.user.sid).map((session) => session.id);
      const revokedSessions = db.prepare(`
        UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND id <> ? AND revoked_at IS NULL
      `).run(req.user.id, req.user.sid).changes;
      db.prepare(`
        UPDATE user_sessions SET last_activity_ms = ?
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL
      `).run(changedAt, req.user.sid, req.user.id);

      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'User',
        entityType: 'user_security',
        entityId: req.user.id,
        action: 'password_changed',
        newValue: { otherSessionsRevoked: revokedSessions }
      });
      return { status: 'changed', revokedSessions, revokedSessionIds };
    });

    const result = changePassword.immediate();
    if (result.status === 'session_expired') {
      return res.status(401).json({ message: 'Session expired. Please sign in again.' });
    }
    if (result.status === 'credentials_changed') {
      return res.status(409).json({ message: 'Your password changed in another session. Sign in with your new password.' });
    }

    passwordChangeRateLimiter.clearAttempts(req);
    emitSessionRevoked(req.io, result.revokedSessionIds);
    return res.json({
      message: 'Password updated. Other active sessions have been signed out.',
      otherSessionsRevoked: result.revokedSessions
    });
  } catch (error) {
    return next(error);
  }
});

// Admin password reset. A staff account is a security object: when HR or Dev
// resets one, every live session for the account must die (the person holds a
// credential nothing can verify), the action must be audited with the actor's
// identity, and a privilege-gated target may only be reset by someone
// entitled to grant that role. The target's own client never learns the new
// password; the operator hands it over out of band.
router.post('/staff/:id/password', authenticateToken, adminPasswordResetLimiter.middleware, requireRoles(['GM', 'Management', 'HR', 'Dev']), async (req, res, next) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ message: 'Provide a new password.' });
  }
  const newPassword = body.newPassword;
  const passwordError = validateNewPassword(newPassword);
  if (passwordError) return res.status(400).json({ message: passwordError });

  try {
    const targetId = String(req.params.id || '').trim().slice(0, 160);
    if (!targetId) return res.status(400).json({ message: 'Provide a staff ID.' });
    const target = db.prepare('SELECT id, fullname, roles FROM users WHERE id = ?').get(targetId);
    if (!target) return res.status(404).json({ message: 'Staff account not found.' });

    const targetRoles = parseJsonStringArray(target.roles);
    if (targetRoles.some((role) => PRIVILEGED_STAFF_ROLES.has(role))
      && !canManagePrivilegedStaffRoles(req.user)) {
      return res.status(403).json({ message: 'Only management, GM or Dev can reset privileged staff passwords.' });
    }

    const storedHash = db.prepare('SELECT password FROM users WHERE id = ?').get(targetId).password;
    if (await bcrypt.compare(newPassword, storedHash)) {
      return res.status(400).json({ message: 'Choose a password you have not used for this account.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    const actorLabel = req.user.fullname || req.user.username || 'Staff';
    const selfReset = req.user.id === targetId;
    const revokedSessionIds = selfReset
      ? db.prepare(`
        SELECT id FROM user_sessions
        WHERE user_id = ? AND id <> ? AND revoked_at IS NULL
      `).all(targetId, req.user.sid).map((session) => session.id)
      : db.prepare(`
        SELECT id FROM user_sessions
        WHERE user_id = ? AND revoked_at IS NULL
      `).all(targetId).map((session) => session.id);

    const reset = db.transaction(() => {
      db.prepare('UPDATE users SET password = ? WHERE id = ?').run(passwordHash, targetId);
      if (revokedSessionIds.length) {
        const placeholders = revokedSessionIds.map(() => '?').join(', ');
        db.prepare(`UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`).run(...revokedSessionIds);
      }
      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel,
        entityType: 'user_security',
        entityId: targetId,
        action: 'password_reset_by_admin',
        newValue: { otherSessionsRevoked: revokedSessionIds.length }
      });
    });
    reset.immediate();
    adminPasswordResetLimiter.clearAttempts(req);
    emitSessionRevoked(req.io, revokedSessionIds);
    return res.json({
      message: `Password reset for ${target.fullname}. Live sign-in sessions have been revoked.`,
      otherSessionsRevoked: revokedSessionIds.length,
      target: { id: target.id, fullname: target.fullname }
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
