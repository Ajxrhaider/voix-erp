/**
 * customers
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { suggestFromLearnedNames } from '../services/learnedGroupingModel.js';
import { suggestFromAssignments } from '../services/builtinGroupingModel.js';
import { suggestCustomerGroups, validateGroupProposal, GROUPING_BATCH_LIMIT } from '../services/groupingAssistant.js';
import { randomUUID } from 'node:crypto';
import { logServerError } from '../utils/safeLogger.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import express from 'express';
import multer from 'multer';
import path from 'path';
import db, { generateId } from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { getPaymentReminderDays, notifyPaymentReceived, syncUpcomingPaymentNotifications } from '../services/paymentReminders.js';
import { areCustomerPaymentEmailRemindersEnabled } from '../services/customerPaymentEmailReminders.js';
import { importLegacyFiles } from '../utils/dataMigration.js';
import { getCustomerDowntimeHistory } from '../services/customerDowntime.js';
import { findUniqueCustomerByLegacyIdentifiers, findUniqueCustomerByName } from '../services/customerMatching.js';
import { generateUniqueCustomerVoixNumber } from '../services/customerVoixNumber.js';
import { decryptNin, encryptNin, isNinEncryptionConfigured, maskNin, normalizeNin } from '../services/customerIdentity.js';
import { getNimcEnvsStatus, verifyNinWithNimc } from '../services/nimcEnvs.js';
import { writeAuditLog } from '../services/auditLog.js';
import {
  applyPaymentToInvoice,
  findCustomerInvoice,
  InvoiceApplicationError,
  listOpenInvoices
} from '../services/invoiceApplication.js';
import {
  CUSTOMER_GROUP_TYPES,
  getCustomerGroupPath,
  isValidGroupParent,
  listCustomerGroups,
  getOrCreateCustomerGroup
} from '../services/customerGroups.js';

const router = express.Router();
const CAN_VIEW_CUSTOMER_PROFILES = ['Customer Service', 'Accounting', 'Admin', 'Management', 'GM', 'Dev'];
const CAN_LOOKUP_CUSTOMERS = [...CAN_VIEW_CUSTOMER_PROFILES, 'NOC'];
const CAN_VIEW_CUSTOMER_SUMMARY = [...CAN_VIEW_CUSTOMER_PROFILES, 'Sales', 'HR'];
const CRM_CUSTOMER_COLUMNS = `id, voix_no, name, customer_type, email, phone, address, mac_address,
  service_plan, ip_address, balance, status, payment_schedule, group_id,
  amount_payable, amount_paid, bank_received, last_payment_date, next_due_date,
  outstanding_balance, created_at`;
const CAN_MANAGE_PAYMENT_REMINDER_CONSENT = ['Customer Service', 'Accounting', 'Admin', 'Management', 'GM', 'Dev'];
const PAYMENT_REMINDER_CONSENT_SOURCES = new Set(['written', 'verbal', 'customer_request']);
const allowedImportExtensions = new Set(['.csv', '.xlsx', '.xls', '.html', '.htm']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname || '').toLowerCase();
    if (!allowedImportExtensions.has(extension)) {
      return callback(new Error('Upload CSV, XLSX, XLS, or HTML spreadsheet exports only.'));
    }
    callback(null, true);
  }
});

const importFields = upload.fields([
  { name: 'files', maxCount: 10 },
  { name: 'file', maxCount: 1 }
]);

function handleImportUpload(req, res, next) {
  importFields(req, res, (error) => {
    if (error) return res.status(400).json({ message: error.message });
    next();
  });
}

const numericValue = (value, fallback = 0) => {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(String(value).replace(/[₦,$,\s]/g, ''));
  return Number.isFinite(parsed) ? parsed : fallback;
};

function requireJsonObject(req, res, next) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ message: 'Request body must be a JSON object.' });
  }
  return next();
}

function parseOptionalMoneyAmount(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value).trim();
  if (!raw) return 0;
  const match = raw.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const minorUnits = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(minorUnits) ? minorUnits / 100 : null;
}

function validCustomerEmail(value) {
  const email = String(value || '').trim();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function maskCustomerEmail(value) {
  const email = String(value || '').trim();
  const at = email.indexOf('@');
  if (at < 1) return '***';
  return `${email.slice(0, Math.min(at, 2))}***${email.slice(at)}`;
}

const validIsoDate = (value) => {
  if (!value) return null;
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.toISOString().slice(0, 10) === value ? value : null;
};

function addMonthsClamped(isoDate, months) {
  const baseMatch = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!baseMatch) return null;
  const year = Number(baseMatch[1]);
  const monthIndex = Number(baseMatch[2]) - 1;
  const day = Number(baseMatch[3]);
  const targetMonthIndex = monthIndex + months;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, normalizedMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function emitChange(req) {
  req.io?.emit('erp-data-changed');
}

// Full CRM profiles are limited to CRM, finance, and management roles. NOC
// gets only the fields needed to identify an account while triaging service.
router.get('/', authenticateToken, requireRoles(CAN_LOOKUP_CUSTOMERS), (req, res) => {
  const userRoles = Array.isArray(req.user.roles) ? req.user.roles : [];
  const canViewFullProfiles = userRoles.some((role) => CAN_VIEW_CUSTOMER_PROFILES.includes(role));
  const customers = canViewFullProfiles
    ? db.prepare(`SELECT ${CRM_CUSTOMER_COLUMNS} FROM customers ORDER BY name COLLATE NOCASE ASC`).all()
    : db.prepare(`
      SELECT id, voix_no, name, customer_type, service_plan, ip_address,
        status, next_due_date, group_id
      FROM customers
      ORDER BY name COLLATE NOCASE ASC
    `).all();
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(customers.map((customer) => ({ ...customer, group_path: getCustomerGroupPath(customer.group_id) })));
});

router.get('/summary', authenticateToken, requireRoles(CAN_VIEW_CUSTOMER_SUMMARY), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const activeSubscribers = db.prepare(`
    SELECT count(*) AS count
    FROM customers
    WHERE lower(trim(coalesce(status, ''))) = 'active'
  `).get().count;
  return res.json({ active_subscribers: Number(activeSubscribers) || 0 });
});

router.get('/customer-groups', authenticateToken, requireRoles(CAN_LOOKUP_CUSTOMERS), (_req, res) => {
  res.json(listCustomerGroups());
});

// AI suggestions are preview-only. The local model receives names and Voix numbers
// only after an authorized user explicitly requests a batch.
router.post('/customer-groups/suggestions', authenticateToken, requireRoles(CAN_VIEW_CUSTOMER_PROFILES), requireJsonObject, async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const afterId = req.body.after_id ?? '';
  if (typeof afterId !== 'string' || afterId.length > 120 || /[\x00-\x1f\x7f]/.test(afterId)) return res.status(400).json({ message: 'Invalid batch cursor.' });
  const rows = db.prepare(`SELECT id, name, voix_no FROM customers
    WHERE group_id IS NULL AND id > ? ORDER BY id LIMIT ?`).all(afterId, GROUPING_BATCH_LIMIT + 1);
  const customers = rows.slice(0, GROUPING_BATCH_LIMIT);
  const method = req.body.method ?? 'ollama';
  if (!['builtin', 'learned', 'ollama'].includes(method)) return res.status(400).json({ message: 'Invalid grouping method.' });
  try {
    // Both in-process methods only read existing assignments and return a
    // preview. Applying a suggestion is a separate, guarded operation.
    const suggestions = method === 'ollama'
      ? await suggestCustomerGroups(customers)
      : (method === 'learned' ? suggestFromLearnedNames : suggestFromAssignments)(customers,
        db.prepare('SELECT id, name, voix_no, group_id FROM customers WHERE group_id IS NOT NULL').all(),
        db.prepare('SELECT id, parent_id, name, group_type FROM customer_groups').all());
    res.json({ suggestions, examined: customers.length, next_cursor: rows.length > GROUPING_BATCH_LIMIT ? customers.at(-1).id : null });
  } catch (error) {
    logServerError('grouping_assistant_failed', error, req);
    res.status(503).json({ message: error.code === 'NOT_CONFIGURED'
      ? 'Local grouping assistant is not configured. Ask your administrator to enable a local model.'
      : 'The local grouping assistant could not produce suggestions. Check its availability and model configuration.' });
  }
});

router.post('/customer-groups/apply-suggestion', authenticateToken, requireRoles(CAN_VIEW_CUSTOMER_PROFILES), requireJsonObject, (req, res) => {
  const proposal = validateGroupProposal(req.body);
  const customerId = typeof req.body.customer_id === 'string' ? req.body.customer_id.trim() : '';
  if (!proposal || !customerId || typeof req.body.name !== 'string' || !(typeof req.body.voix_no === 'string' || req.body.voix_no === null)) return res.status(400).json({ message: 'A customer, original identifiers, and valid hierarchy are required.' });
  const apply = db.transaction(() => {
    const customer = db.prepare('SELECT id, name, voix_no, group_id FROM customers WHERE id = ?').get(customerId);
    if (!customer) return 'missing';
    if (customer.group_id) return 'assigned';
    if (customer.name !== req.body.name || customer.voix_no !== req.body.voix_no) return 'stale';
    let parent = getOrCreateCustomerGroup(proposal.network, 'network');
    if (proposal.line) parent = getOrCreateCustomerGroup(proposal.line, 'line', parent);
    if (proposal.estate) parent = getOrCreateCustomerGroup(proposal.estate, 'estate', parent);
    if (proposal.house) parent = getOrCreateCustomerGroup(proposal.house, 'house', parent);
    db.prepare('UPDATE customers SET group_id = ? WHERE id = ?').run(parent, customer.id);
    return parent;
  });
  const result = apply();
  if (result === 'missing') return res.status(404).json({ message: 'Customer not found.' });
  if (result === 'assigned') return res.status(409).json({ message: 'Customer is already assigned. Refresh before making changes.' });
  if (result === 'stale') return res.status(409).json({ message: 'Customer name or Voix ID changed. Generate a fresh suggestion before applying.' });
  try { emitChange(req); } catch (error) { logServerError('grouping_assistant_notification_failed', error, req); }
  res.json({ group_id: result, message: 'Customer group assigned.' });
});

router.get('/import-archives', authenticateToken, requireRoles(CAN_VIEW_CUSTOMER_PROFILES), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const archives = db.prepare(`
    SELECT archives.id, archives.original_name, archives.sha256, archives.mime_type,
      length(archives.file_data) AS file_bytes, archives.created_at, archives.last_imported_at,
      (SELECT count(*) FROM legacy_import_rows WHERE archive_id = archives.id) AS source_rows,
      (SELECT count(DISTINCT sheet_name) FROM legacy_import_rows WHERE archive_id = archives.id) AS sheet_count
    FROM import_archives AS archives
    ORDER BY archives.last_imported_at DESC, archives.id DESC
  `).all();
  res.json(archives);
});

router.get('/import-archives/:id/download', authenticateToken, requireRoles(CAN_VIEW_CUSTOMER_PROFILES), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const archive = db.prepare('SELECT original_name, mime_type, file_data FROM import_archives WHERE id = ?').get(req.params.id);
  if (!archive) return res.status(404).json({ message: 'Archived import file not found.' });
  const safeName = String(archive.original_name || 'source-file').replace(/[\\"\r\n]/g, '_');
  res.setHeader('Content-Type', archive.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.send(archive.file_data);
});

router.post('/customer-groups', authenticateToken, requireRoles(['Customer Service', 'NOC', 'Accounting', 'Admin', 'Management', 'GM', 'Dev']), requireJsonObject, (req, res) => {
  const name = String(req.body.name || '').trim();
  const groupType = String(req.body.group_type || '').trim().toLowerCase();
  const parentId = String(req.body.parent_id || '').trim() || null;
  if (!name) return res.status(400).json({ message: 'Enter a name for the customer group.' });
  if (!CUSTOMER_GROUP_TYPES.includes(groupType)) return res.status(400).json({ message: 'Choose Network, Line, Estate, or House as the group type.' });

  const parent = parentId ? db.prepare('SELECT id, group_type FROM customer_groups WHERE id = ?').get(parentId) : null;
  if (parentId && !parent) return res.status(400).json({ message: 'The selected parent group was not found.' });
  if (!isValidGroupParent(groupType, parent?.group_type || null)) {
    return res.status(400).json({ message: 'Groups must follow Network → Line → Estate → House (an Estate may be directly under a Network).'});
  }

  try {
    const id = getOrCreateCustomerGroup(name, groupType, parentId);
    emitChange(req);
    return res.status(201).json({ id, message: 'Customer group saved.' });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ message: 'A group with that name already exists under this parent.' });
    throw error;
  }
});

router.patch('/customer-groups/:id', authenticateToken, requireRoles(['Customer Service', 'NOC', 'Accounting', 'Admin', 'Management', 'GM', 'Dev']), requireJsonObject, (req, res) => {
  const group = db.prepare('SELECT * FROM customer_groups WHERE id = ?').get(req.params.id);
  if (!group) return res.status(404).json({ message: 'Customer group not found.' });
  const name = String(req.body.name ?? group.name).trim();
  const groupType = String(req.body.group_type ?? group.group_type).trim().toLowerCase();
  const parentId = req.body.parent_id === undefined
    ? group.parent_id
    : String(req.body.parent_id || '').trim() || null;
  if (!name) return res.status(400).json({ message: 'Enter a name for the customer group.' });
  if (!CUSTOMER_GROUP_TYPES.includes(groupType)) return res.status(400).json({ message: 'Choose Network, Line, Estate, or House as the group type.' });

  let ancestorId = parentId;
  while (ancestorId) {
    if (ancestorId === group.id) return res.status(400).json({ message: 'A group cannot be moved under itself or one of its descendants.' });
    ancestorId = db.prepare('SELECT parent_id FROM customer_groups WHERE id = ?').get(ancestorId)?.parent_id || null;
  }
  const parent = parentId ? db.prepare('SELECT id, group_type FROM customer_groups WHERE id = ?').get(parentId) : null;
  if (parentId && !parent) return res.status(400).json({ message: 'The selected parent group was not found.' });
  if (!isValidGroupParent(groupType, parent?.group_type || null)) {
    return res.status(400).json({ message: 'Groups must follow Network → Line → Estate → House (an Estate may be directly under a Network).'});
  }
  const hasChildren = Boolean(db.prepare('SELECT id FROM customer_groups WHERE parent_id = ? LIMIT 1').get(group.id));
  if (hasChildren && groupType !== group.group_type) {
    return res.status(409).json({ message: 'Change or move this group’s children before changing its type.' });
  }

  try {
    db.prepare('UPDATE customer_groups SET name = ?, group_type = ?, parent_id = ? WHERE id = ?')
      .run(name, groupType, parentId, group.id);
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ message: 'A group with that name already exists under this parent.' });
    throw error;
  }
  emitChange(req);
  res.json({ message: 'Customer group updated.' });
});

router.patch('/:id/group', authenticateToken, requireRoles(['Customer Service', 'NOC', 'Accounting', 'Admin', 'Management', 'GM', 'Dev']), requireJsonObject, (req, res) => {
  const customer = db.prepare('SELECT id FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });
  const isGroupId = (value) => value === null || (typeof value === 'string' && value.length <= 120);
  if (!Object.hasOwn(req.body, 'group_id') || !isGroupId(req.body.group_id)
      || (Object.hasOwn(req.body, 'expected_group_id') && !isGroupId(req.body.expected_group_id))) {
    return res.status(400).json({ message: 'Supply valid group identifiers.' });
  }
  const groupId = req.body.group_id?.trim() || null;
  const hasExpected = Object.hasOwn(req.body, 'expected_group_id');
  const expected = req.body.expected_group_id?.trim() || null;
  const update = db.transaction(() => {
    if (groupId && !db.prepare('SELECT id FROM customer_groups WHERE id = ?').get(groupId)) return 'invalid';
    if (hasExpected) {
      return db.prepare('UPDATE customers SET group_id = ? WHERE id = ? AND group_id IS ?').run(groupId, customer.id, expected).changes ? 'saved' : 'conflict';
    }
    db.prepare('UPDATE customers SET group_id = ? WHERE id = ?').run(groupId, customer.id);
    return 'saved';
  });
  const result = update();
  if (result === 'invalid') return res.status(400).json({ message: 'The selected customer group was not found.' });
  if (result === 'conflict') return res.status(409).json({ message: 'This customer location changed elsewhere. Refresh before trying again.' });
  let warning = null;
  try { emitChange(req); } catch (error) {
    logServerError('customer_group_notification_failed', error, req);
    warning = 'The location was saved, but live updates could not be sent to other sessions.';
  }
  res.json({ message: 'Customer location group updated.', group_id: groupId, warning });
});

// Due and overdue accounts for a dashboard reminder list.
/**
 * The invoices this customer could still settle.
 *
 * The payment form needs a list, not a memorised number: a clerk taking a bank
 * transfer should pick "INV-2026-000123, NGN 32,250.00 outstanding, due 12 Jan"
 * from a menu. Returns an empty list rather than a 404 when there is nothing
 * open, because "nothing to pay" is a normal state, not an error.
 */
router.get('/:id/open-invoices', authenticateToken, requireRoles(CAN_VIEW_CUSTOMER_PROFILES), (req, res) => {
  const customer = db.prepare('SELECT id FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });
  res.json({ invoices: listOpenInvoices(customer.id) });
});

router.get('/payment-due', authenticateToken, requireRoles(CAN_VIEW_CUSTOMER_PROFILES), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const requestedDays = Number.parseInt(req.query.days, 10);
  const noticeDays = Number.isFinite(requestedDays)
    ? Math.min(Math.max(requestedDays, 1), 60)
    : getPaymentReminderDays();

  syncUpcomingPaymentNotifications(req.io);
  return res.json({ notice_days: noticeDays });
});

router.get('/:id/payment-reminder-preferences', authenticateToken, requireRoles(CAN_MANAGE_PAYMENT_REMINDER_CONSENT), (req, res) => {
  const customer = db.prepare('SELECT id, email FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });
  const preference = db.prepare(`
    SELECT email_enabled, consented_email, consent_recorded_at, consent_recorded_by, consent_source, updated_at
    FROM customer_payment_reminder_preferences WHERE customer_id = ?
  `).get(customer.id);
  const consentedEmail = String(preference?.consented_email || '').trim();
  const currentEmail = String(customer.email || '').trim();
  return res.json({
    email_reminders_enabled: preference?.email_enabled === 1,
    consent_recorded_at: preference?.consent_recorded_at || null,
    consent_recorded_by: preference?.consent_recorded_by || null,
    consent_source: preference?.consent_source || null,
    customer_email_present: validCustomerEmail(currentEmail),
    email_matches_current: Boolean(consentedEmail && currentEmail && consentedEmail.toLowerCase() === currentEmail.toLowerCase()),
    delivery_enabled: areCustomerPaymentEmailRemindersEnabled(),
    reminder_days_before: [7, 3, 1]
  });
});

router.patch('/:id/payment-reminder-preferences', authenticateToken, requireRoles(CAN_MANAGE_PAYMENT_REMINDER_CONSENT), requireJsonObject, (req, res) => {
  if (typeof req.body?.email_reminders_enabled !== 'boolean') {
    return res.status(400).json({ message: 'Set email_reminders_enabled to true or false.' });
  }
  const enabled = req.body.email_reminders_enabled;
  const customer = db.prepare('SELECT id, email FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });

  let consentSource = null;
  if (enabled) {
    if (req.body.consent_confirmed !== true) {
      return res.status(400).json({ message: 'Confirm that the customer explicitly consented to email payment reminders.' });
    }
    if (!validCustomerEmail(customer.email)) {
      return res.status(400).json({ message: 'Add a valid customer email address before recording email reminder consent.' });
    }
    consentSource = String(req.body.consent_source || '').trim();
    if (!PAYMENT_REMINDER_CONSENT_SOURCES.has(consentSource)) {
      return res.status(400).json({ message: 'Choose whether consent was written, verbal, or requested by the customer.' });
    }
  }

  const previous = db.prepare(`
    SELECT email_enabled, consented_email, consent_recorded_at, consent_source
    FROM customer_payment_reminder_preferences WHERE customer_id = ?
  `).get(customer.id);
  const actorLabel = req.user.fullname || req.user.username || 'Customer Service';
  try {
    const savePreference = db.transaction(() => {
      if (enabled) {
        db.prepare(`
          INSERT INTO customer_payment_reminder_preferences (
            customer_id, email_enabled, consented_email, consent_recorded_at,
            consent_recorded_by, consent_source, updated_at
          ) VALUES (?, 1, ?, CURRENT_TIMESTAMP, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(customer_id) DO UPDATE SET
            email_enabled = 1,
            consented_email = excluded.consented_email,
            consent_recorded_at = CURRENT_TIMESTAMP,
            consent_recorded_by = excluded.consent_recorded_by,
            consent_source = excluded.consent_source,
            updated_at = CURRENT_TIMESTAMP
        `).run(customer.id, String(customer.email).trim(), req.user.id, consentSource);
        db.prepare(`
          UPDATE customer_payment_reminder_outbox
          SET status = 'cancelled', last_error = 'Customer email or consent was updated.'
          WHERE customer_id = ? AND status IN ('pending', 'sending')
            AND lower(recipient_email) <> lower(?)
        `).run(customer.id, String(customer.email).trim());
      } else {
        db.prepare(`
          INSERT INTO customer_payment_reminder_preferences (customer_id, email_enabled, updated_at)
          VALUES (?, 0, CURRENT_TIMESTAMP)
          ON CONFLICT(customer_id) DO UPDATE SET email_enabled = 0, updated_at = CURRENT_TIMESTAMP
        `).run(customer.id);
        db.prepare(`
          UPDATE customer_payment_reminder_outbox
          SET status = 'cancelled', last_error = 'Customer withdrew email reminder consent.'
          WHERE customer_id = ? AND status IN ('pending', 'sending')
        `).run(customer.id);
      }

      const next = {
        email_reminders_enabled: enabled,
        email_masked: enabled ? maskCustomerEmail(customer.email) : null,
        consent_source: enabled ? consentSource : previous?.consent_source || null
      };
      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel,
        entityType: 'customer_payment_reminder_preferences',
        entityId: customer.id,
        action: enabled ? 'CUSTOMER_PAYMENT_EMAIL_REMINDERS_OPTED_IN' : 'CUSTOMER_PAYMENT_EMAIL_REMINDERS_OPTED_OUT',
        oldValue: previous ? {
          email_reminders_enabled: previous.email_enabled === 1,
          email_masked: previous.consented_email ? maskCustomerEmail(previous.consented_email) : null,
          consent_source: previous.consent_source || null
        } : null,
        newValue: next
      });
    });
    savePreference();
    emitChange(req);
    const savedPreference = db.prepare(`
      SELECT email_enabled, consented_email, consent_recorded_at, consent_recorded_by, consent_source
      FROM customer_payment_reminder_preferences WHERE customer_id = ?
    `).get(customer.id);
    const consentedEmail = String(savedPreference?.consented_email || '').trim();
    const currentEmail = String(customer.email || '').trim();
    return res.json({
      message: enabled
        ? 'Email payment reminder consent was recorded. Delivery remains subject to backend email configuration.'
        : 'Email payment reminders were disabled; any queued reminders were cancelled.',
      preferences: {
        email_reminders_enabled: savedPreference?.email_enabled === 1,
        consent_recorded_at: savedPreference?.consent_recorded_at || null,
        consent_recorded_by: savedPreference?.consent_recorded_by || null,
        consent_source: savedPreference?.consent_source || null,
        customer_email_present: validCustomerEmail(currentEmail),
        email_matches_current: Boolean(consentedEmail && currentEmail && consentedEmail.toLowerCase() === currentEmail.toLowerCase()),
        delivery_enabled: areCustomerPaymentEmailRemindersEnabled(),
        reminder_days_before: [7, 3, 1]
      }
    });
  } catch (error) {
    logServerError('customer_payment_reminder_preference_could_not_be_saved', error, req);
    return res.status(500).json({ message: 'Customer email reminder preference could not be saved.' });
  }
});

// The full account view is served from the database, not inferred from the
// current screen's already-filtered lists.
router.get('/:id/profile', authenticateToken, requireRoles(CAN_VIEW_CUSTOMER_PROFILES), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const customer = db.prepare(`SELECT ${CRM_CUSTOMER_COLUMNS} FROM customers WHERE id = ?`).get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found' });
  customer.group_path = getCustomerGroupPath(customer.group_id);

  const ticketSelect = `
    SELECT tickets.id, tickets.external_ref, tickets.scope_group_id,
      tickets.customer_name, tickets.customer_ip, tickets.title, tickets.query_type,
      tickets.date_received, tickets.time_received, tickets.location, tickets.status,
      tickets.description, tickets.service_type, tickets.opened_by, tickets.assigned_to,
      tickets.mttr, tickets.resolution_by, tickets.customer_feedback,
      tickets.closure_notes, tickets.created_at
    FROM tickets
  `;
  const linkedQueries = db.prepare(`
    ${ticketSelect}
    LEFT JOIN ticket_customer_links AS ticket_links ON ticket_links.ticket_id = tickets.id
    WHERE tickets.customer_id = ? OR ticket_links.customer_id = ?
  `).all(customer.id, customer.id);
  const legacyCandidates = db.prepare(`
    ${ticketSelect}
    WHERE tickets.customer_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM ticket_customer_links WHERE ticket_id = tickets.id)
      AND (
        (trim(?) <> '' AND lower(trim(tickets.customer_name)) = lower(trim(?)))
        OR (trim(?) <> '' AND trim(coalesce(tickets.customer_ip, '')) = trim(?))
      )
  `).all(customer.name || '', customer.name || '', customer.ip_address || '', customer.ip_address || '');
  const queriesById = new Map(linkedQueries.map((ticket) => [ticket.id, ticket]));
  for (const ticket of legacyCandidates) {
    if (findUniqueCustomerByLegacyIdentifiers(ticket.customer_name, ticket.customer_ip)?.id === customer.id) {
      queriesById.set(ticket.id, ticket);
    }
  }
  const queries = [...queriesById.values()]
    .sort((left, right) => {
      const leftDate = left.date_received || String(left.created_at || '').slice(0, 10);
      const rightDate = right.date_received || String(right.created_at || '').slice(0, 10);
      return String(rightDate).localeCompare(String(leftDate))
        || String(right.created_at || '').localeCompare(String(left.created_at || ''))
        || String(right.id).localeCompare(String(left.id));
    })
    .map((ticket) => {
      const groupIds = db.prepare('SELECT group_id FROM ticket_scope_groups WHERE ticket_id = ? ORDER BY created_at, group_id')
        .all(ticket.id).map((row) => row.group_id);
      const effectiveGroupIds = groupIds.length ? groupIds : (ticket.scope_group_id ? [ticket.scope_group_id] : []);
      const groupPaths = effectiveGroupIds.map((groupId) => getCustomerGroupPath(groupId)).filter(Boolean);
      return {
        id: ticket.id,
        external_ref: ticket.external_ref,
        title: ticket.title,
        query_type: ticket.query_type,
        date_received: ticket.date_received,
        time_received: ticket.time_received,
        location: ticket.location,
        status: ticket.status,
        description: ticket.description,
        service_type: ticket.service_type,
        customer_ip: ticket.customer_ip,
        opened_by: ticket.opened_by,
        assigned_to: ticket.assigned_to,
        mttr: ticket.mttr,
        resolution_by: ticket.resolution_by,
        customer_feedback: ticket.customer_feedback,
        closure_notes: ticket.closure_notes,
        created_at: ticket.created_at,
        scope_group_path: groupPaths.join('; ')
      };
    });

  // Name-only legacy rows are safe to display only when the name identifies
  // exactly one customer. Never override an explicit link to another account.
  const allowNameFallback = findUniqueCustomerByName(customer.name)?.id === customer.id ? 1 : 0;
  const payments = db.prepare(`
    SELECT id, entry_date, inv_no, type, category, description,
      gross_amount, vat_amount, net_amount, payment_mode, duration_months,
      next_due_date, received_by, approved_by
    FROM accounting_ledger
    WHERE customer_id = ?
      OR (customer_id IS NULL AND reference_id = ?)
      OR (customer_id IS NULL AND trim(coalesce(reference_id, '')) = '' AND ? = 1
          AND lower(trim(coalesce(customer_name, ''))) = lower(trim(?)))
    ORDER BY CASE
      WHEN type = 'Income' AND category = 'Installation & Setup Fee' THEN 0
      ELSE 1
    END, entry_date DESC, id DESC
  `).all(customer.id, customer.id, allowNameFallback, customer.name);

  const deployments = db.prepare(`
    SELECT id, external_ref, status, plan, customer_type, location, start_date, end_date, notes
    FROM deployments
    WHERE customer_id = ? OR (customer_id IS NULL AND ? = 1 AND lower(trim(customer_name)) = lower(trim(?)))
    ORDER BY coalesce(start_date, created_at) DESC, created_at DESC
  `).all(customer.id, allowNameFallback, customer.name);

  const legacyPayments = db.prepare(`
    SELECT id, date_paid, date_paid_raw, amount, amount_raw, payment_method,
      reference_no, expiry_date, expiry_date_raw
    FROM legacy_customer_payments
    WHERE customer_id = ?
    ORDER BY coalesce(date_paid, date(date_paid_raw)) DESC, id DESC
  `).all(customer.id);
  const legacySupport = db.prepare(`
    SELECT id, event_date, event_date_raw, event_time, logged_by,
      issue_category, details, action_taken, status
    FROM legacy_customer_support_history
    WHERE customer_id = ?
    ORDER BY coalesce(event_date, date(event_date_raw)) DESC, event_time DESC, id DESC
  `).all(customer.id);
  const downtimeHistory = getCustomerDowntimeHistory(customer.id);

  res.json({
    customer,
    queries,
    payments,
    deployments,
    legacy_payments: legacyPayments,
    legacy_support: legacySupport,
    downtime_records: downtimeHistory.records,
    downtime_periods: downtimeHistory.periods
  });
});

const CAN_MANAGE_CUSTOMER_NIN = ['Customer Service', 'HR', 'Admin', 'Management', 'GM', 'Dev'];

router.get('/:id/nin', authenticateToken, requireRoles(CAN_MANAGE_CUSTOMER_NIN), (req, res) => {
  const customer = db.prepare('SELECT id FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });
  const record = db.prepare(`
    SELECT nin_last4, consent_recorded_at, consent_recorded_by,
      verification_status, verification_provider, verified_at, updated_at
    FROM customer_nin_records WHERE customer_id = ?
  `).get(customer.id);
  const nimcStatus = getNimcEnvsStatus();
  return res.json({
    nin_on_file: Boolean(record),
    nin_masked: record ? maskNin(`0000000${record.nin_last4}`) : null,
    consent_recorded_at: record?.consent_recorded_at || null,
    consent_recorded_by: record?.consent_recorded_by || null,
    verification_status: record?.verification_status || 'not_collected',
    verification_provider: record?.verification_provider || null,
    verified_at: record?.verified_at || null,
    updated_at: record?.updated_at || null,
    storage_available: isNinEncryptionConfigured(),
    verification_available: nimcStatus.available,
    verification_note: nimcStatus.note
  });
});

router.post('/:id/nin', authenticateToken, requireRoles(CAN_MANAGE_CUSTOMER_NIN), requireJsonObject, (req, res) => {
  const customer = db.prepare('SELECT id FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });
  const nin = normalizeNin(req.body.nin);
  if (!/^\d{11}$/.test(nin)) return res.status(400).json({ message: 'Enter an 11-digit NIN.' });
  if (req.body.consent !== true) return res.status(400).json({ message: 'Record the customer’s consent before storing their NIN.' });

  let encrypted;
  try {
    encrypted = encryptNin(nin);
  } catch (error) {
    logServerError('nin_encryption_configuration_error', error, req);
    return res.status(503).json({ message: 'Secure NIN storage is not configured. No NIN was saved.' });
  }

  try {
    const saveIdentity = db.transaction(() => {
      const previous = db.prepare('SELECT nin_last4, verification_status FROM customer_nin_records WHERE customer_id = ?').get(customer.id);
      db.prepare(`
        INSERT INTO customer_nin_records (
          customer_id, nin_ciphertext, nin_iv, nin_auth_tag, nin_last4,
          consent_recorded_at, consent_recorded_by, verification_status,
          verification_provider, verified_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, 'unverified', NULL, NULL, CURRENT_TIMESTAMP)
        ON CONFLICT(customer_id) DO UPDATE SET
          nin_ciphertext = excluded.nin_ciphertext,
          nin_iv = excluded.nin_iv,
          nin_auth_tag = excluded.nin_auth_tag,
          nin_last4 = excluded.nin_last4,
          consent_recorded_at = CURRENT_TIMESTAMP,
          consent_recorded_by = excluded.consent_recorded_by,
          verification_status = 'unverified',
          verification_provider = NULL,
          verified_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      `).run(
        customer.id,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.authTag,
        encrypted.last4,
        req.user.fullname || req.user.username || req.user.id
      );
      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'Staff',
        entityType: 'customer_identity',
        entityId: customer.id,
        action: previous ? 'NIN_REPLACED' : 'NIN_COLLECTED',
        oldValue: previous ? { nin_masked: `*******${previous.nin_last4}`, verification_status: previous.verification_status } : null,
        newValue: { nin_masked: `*******${encrypted.last4}`, verification_status: 'unverified', consent_recorded: true }
      });
    });
    saveIdentity();
    emitChange(req);
    return res.status(201).json({
      message: 'NIN stored encrypted. Verification is not available until a licensed provider is configured.',
      nin_on_file: true,
      nin_masked: `*******${encrypted.last4}`,
      verification_status: 'unverified',
      verification_available: false
    });
  } catch (error) {
    logServerError('customer_nin_save_failed', error, req);
    return res.status(500).json({ message: 'NIN could not be stored securely.' });
  }
});

router.post('/:id/nin/verify', authenticateToken, requireRoles(CAN_MANAGE_CUSTOMER_NIN), requireJsonObject, async (req, res) => {
  if (req.body?.consent !== true) {
    return res.status(400).json({ message: 'Record the customer’s consent for a NIMC verification request.' });
  }

  const customer = db.prepare('SELECT id FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });

  const record = db.prepare(`
    SELECT nin_ciphertext, nin_iv, nin_auth_tag, nin_last4
    FROM customer_nin_records WHERE customer_id = ?
  `).get(customer.id);
  if (!record) return res.status(409).json({ message: 'Save the customer’s NIN with consent before requesting verification.' });

  const nimcStatus = getNimcEnvsStatus();
  if (!nimcStatus.available) {
    return res.status(503).json({ message: nimcStatus.note, verification_available: false });
  }
  if (!isNinEncryptionConfigured()) {
    return res.status(503).json({ message: 'NIN encryption is unavailable; no verification request was sent.' });
  }

  const recentRequest = db.prepare(`
    SELECT id FROM audit_logs
    WHERE entity_type = 'customer_identity'
      AND entity_id = ?
      AND action = 'NIN_VERIFICATION_REQUESTED'
      AND datetime(created_at) >= datetime('now', '-1 minute')
    LIMIT 1
  `).get(customer.id);
  if (recentRequest) {
    return res.status(429).json({ message: 'A NIMC verification was requested recently. Wait one minute before retrying.' });
  }

  let nin;
  try {
    nin = decryptNin(record);
  } catch {
    return res.status(503).json({ message: 'The stored NIN could not be decrypted safely; no verification request was sent.' });
  }

  const actorLabel = req.user.fullname || req.user.username || 'Staff';
  writeAuditLog({
    actorUserId: req.user.id,
    actorLabel,
    entityType: 'customer_identity',
    entityId: customer.id,
    action: 'NIN_VERIFICATION_REQUESTED',
    oldValue: { nin_masked: `*******${record.nin_last4}` },
    newValue: { provider: 'NIMC eNVS', consent_recorded: true }
  });

  let result;
  try {
    result = await verifyNinWithNimc(nin);
  } catch (error) {
    const statusCode = Number(error.statusCode) >= 400 && Number(error.statusCode) < 600 ? Number(error.statusCode) : 502;
    writeAuditLog({
      actorUserId: req.user.id,
      actorLabel,
      entityType: 'customer_identity',
      entityId: customer.id,
      action: 'NIN_VERIFICATION_FAILED',
      oldValue: { nin_masked: `*******${record.nin_last4}` },
      newValue: { provider: 'NIMC eNVS', reason: error.code || 'provider_unavailable' }
    });
    return res.status(statusCode).json({
      message: error.code === 'not_configured'
        ? error.message
        : 'NIMC verification could not be completed. The existing verification status was not changed.'
    });
  }

  try {
    const saveVerification = db.transaction(() => {
      const current = db.prepare(`
        SELECT nin_ciphertext, nin_iv, nin_auth_tag
        FROM customer_nin_records WHERE customer_id = ?
      `).get(customer.id);
      if (!current
        || current.nin_ciphertext !== record.nin_ciphertext
        || current.nin_iv !== record.nin_iv
        || current.nin_auth_tag !== record.nin_auth_tag) {
        const changedError = new Error('NIN changed during provider request.');
        changedError.code = 'NIN_CHANGED_DURING_VERIFICATION';
        throw changedError;
      }

      db.prepare(`
        UPDATE customer_nin_records
        SET verification_status = ?, verification_provider = ?,
          verified_at = CASE WHEN ? = 'verified' THEN CURRENT_TIMESTAMP ELSE NULL END,
          updated_at = CURRENT_TIMESTAMP
        WHERE customer_id = ?
      `).run(result.verificationStatus, result.provider, result.verificationStatus, customer.id);
      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel,
        entityType: 'customer_identity',
        entityId: customer.id,
        action: 'NIN_VERIFICATION_COMPLETED',
        oldValue: { nin_masked: `*******${record.nin_last4}` },
        newValue: {
          provider: result.provider,
          outcome: result.outcome,
          verification_status: result.verificationStatus
        }
      });
    });
    saveVerification();
  } catch (error) {
    if (error.code === 'NIN_CHANGED_DURING_VERIFICATION') {
      return res.status(409).json({ message: 'The customer NIN changed while verification was in progress. No result was applied; verify the current NIN again.' });
    }
    logServerError('nimc_verification_result_save_failed', error, req);
    return res.status(500).json({ message: 'NIMC responded, but the verification result could not be saved.' });
  }

  emitChange(req);
  const updated = db.prepare(`
    SELECT verification_status, verification_provider, verified_at, updated_at
    FROM customer_nin_records WHERE customer_id = ?
  `).get(customer.id);
  const message = result.outcome === 'match'
    ? 'NIMC eNVS returned the same NIN. The record is marked verified.'
    : result.outcome === 'mismatch'
      ? 'NIMC eNVS returned a different NIN. The record is not verified.'
      : 'NIMC eNVS did not return a comparable NIN. The result is inconclusive and is not marked verified.';
  return res.json({
    message,
    nin_masked: `*******${record.nin_last4}`,
    verification_status: updated.verification_status,
    verification_provider: updated.verification_provider,
    verified_at: updated.verified_at,
    updated_at: updated.updated_at,
    verification_outcome: result.outcome
  });
});

// Create a new customer profile manually.
router.post('/', authenticateToken, requireRoles(['Customer Service', 'Accounting', 'Admin', 'Management', 'GM', 'Dev']), requireJsonObject, (req, res) => {
  const {
    voix_no, name, mac_address, customer_type, service_plan, ip_address,
    payment_schedule, group_id, amount_payable, amount_paid, bank_received,
    last_payment_date, next_due_date, outstanding_balance, address, email,
    phone, status
  } = req.body;

  if (name !== undefined && name !== null && typeof name !== 'string') {
    return res.status(400).json({ message: 'Customer name must be text.' });
  }
  const cleanName = String(name || '').trim();
  if (!cleanName) return res.status(400).json({ message: 'Customer name is required.' });
  if (cleanName.length > 200) return res.status(400).json({ message: 'Customer name must be no longer than 200 characters.' });

  if (email !== undefined && email !== null && typeof email !== 'string') {
    return res.status(400).json({ message: 'Email address must be text.' });
  }
  const cleanEmail = String(email || '').trim();
  if (cleanEmail && !validCustomerEmail(cleanEmail)) {
    return res.status(400).json({ message: 'Enter a valid email address no longer than 254 characters.' });
  }
  const amountPayable = parseOptionalMoneyAmount(amount_payable);
  const amountPaid = parseOptionalMoneyAmount(amount_paid);
  const outstandingBalance = parseOptionalMoneyAmount(outstanding_balance);
  if (amountPayable === null || amountPaid === null || outstandingBalance === null) {
    return res.status(400).json({ message: 'Billing amounts must be non-negative Naira values with no more than two decimal places.' });
  }
  const hasLastPaymentDate = last_payment_date !== undefined && last_payment_date !== null && String(last_payment_date).trim() !== '';
  const hasNextDueDate = next_due_date !== undefined && next_due_date !== null && String(next_due_date).trim() !== '';
  const lastPaymentDate = hasLastPaymentDate ? validIsoDate(last_payment_date) : null;
  const nextDueDate = hasNextDueDate ? validIsoDate(next_due_date) : null;
  if (hasLastPaymentDate && !lastPaymentDate) return res.status(400).json({ message: 'Enter a valid last payment date.' });
  if (hasNextDueDate && !nextDueDate) return res.status(400).json({ message: 'Enter a valid next due date.' });

  const customerGroupId = String(group_id || '').trim() || null;
  if (customerGroupId && !db.prepare('SELECT id FROM customer_groups WHERE id = ?').get(customerGroupId)) {
    return res.status(400).json({ message: 'The selected customer group was not found.' });
  }

  const customerId = generateId('customer', 'CUST');
  const voixNo = String(voix_no || '').trim() || generateUniqueCustomerVoixNumber(db);
  try {
    db.prepare(`
      INSERT INTO customers (
        id, voix_no, name, mac_address, customer_type, service_plan, ip_address,
        payment_schedule, group_id, amount_payable, amount_paid, bank_received,
        last_payment_date, next_due_date, outstanding_balance, address, email,
        phone, status, created_by_user_id, created_by_label
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      customerId,
      voixNo,
      cleanName,
      String(mac_address || '').trim(),
      customer_type || 'FTTH',
      String(service_plan || '').trim(),
      String(ip_address || '').trim() || 'Unassigned',
      payment_schedule || 'Monthly',
      customerGroupId,
      amountPayable,
      amountPaid,
      String(bank_received || '').trim(),
      lastPaymentDate,
      nextDueDate,
      outstandingBalance,
      String(address || '').trim(),
      cleanEmail,
      String(phone || '').trim(),
      status || 'Active',
      req.user.id,
      req.user.fullname || req.user.username || 'Staff'
    );
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'That Voix Number is already assigned to a customer.' });
    }
    throw error;
  }

  emitChange(req);
  res.status(201).json({ id: customerId });
});

// Import and merge the legacy customer, payment, query, deployment and day-book
// sheets. Re-importing a file updates stable source rows instead of duplicating them.
router.post(
  ['/import', '/bulk-import'],
  authenticateToken,
  requireRoles(['Customer Service', 'Accounting', 'Admin', 'Management', 'GM', 'Dev']),
  handleImportUpload,
  async (req, res) => {
    const files = [
      ...(req.files?.files || []),
      ...(req.files?.file || [])
    ];
    if (files.length === 0) return res.status(400).json({ message: 'Select at least one CSV, Excel, or HTML spreadsheet export.' });
    // This is a general risk acknowledgement, not a conflict preview. It must
    // be checked before any archive or database writes, even for API clients.
    if (req.body?.acknowledge_overwrite !== 'true') {
      return res.status(400).json({ message: 'Confirm that this import may overwrite existing records before proceeding.' });
    }

    const result = await importLegacyFiles(files, {
      actor: { id: req.user?.id, label: req.user?.fullname || req.user?.username }
    });
    const successfulImports = result.summaries.filter((summary) => ['Customer accounts', 'Customer profile history', 'Customer queries / tickets', 'Deployments', 'Day book expenses', 'Income day book', 'Staff accounts', 'Sales pipeline'].includes(summary.type));
    const warnings = [];
    if (successfulImports.length > 0) {
      try {
        syncUpcomingPaymentNotifications(req.io);
      } catch (error) {
        logServerError('legacy_import_reminder_sync_failed', error, req);
        warnings.push('The import finished, but payment reminders could not be synchronized.');
      }
      try {
        emitChange(req);
      } catch (error) {
        logServerError('legacy_import_change_notification_failed', error, req);
        warnings.push('The import finished, but live updates could not be sent to other sessions.');
      }
    }
    res.json({ message: 'Legacy data import finished.', ...result, warnings });
  }
);

function recordSubscriptionPayment(req, res) {
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });
  // New clients send the displayed identity. Old API clients remain supported,
  // but a stale selection must not silently post to a changed customer profile.
  if (Object.hasOwn(req.body, 'expected_customer_name') || Object.hasOwn(req.body, 'expected_voix_no')) {
    if (typeof req.body.expected_customer_name !== 'string' || !(req.body.expected_voix_no === null || typeof req.body.expected_voix_no === 'string')) {
      return res.status(400).json({ message: 'Provide valid selected customer details.' });
    }
    if (customer.name !== req.body.expected_customer_name || (customer.voix_no ?? null) !== req.body.expected_voix_no) {
      return res.status(409).json({ message: 'The selected customer details changed. Refresh and select the customer again.' });
    }
  }

  const submittedAmount = numericValue(req.body.gross_amount ?? req.body.amount_paid ?? req.body.amount, NaN);
  const grossKobo = Math.round(submittedAmount * 100);
  if (!Number.isFinite(submittedAmount) || submittedAmount <= 0
    || !Number.isSafeInteger(grossKobo) || grossKobo <= 0) {
    return res.status(400).json({ message: 'Payment amount must be greater than zero and within the supported currency range.' });
  }
  const grossAmount = grossKobo / 100;

  const submittedDate = req.body.entry_date ?? req.body.date;
  const entryDate = submittedDate ? validIsoDate(submittedDate) : getBusinessDateIso();
  if (!entryDate) return res.status(400).json({ message: 'Enter a valid payment date.' });

  const submittedDuration = req.body.duration_months ?? req.body.durationMonths ?? 1;
  const durationMonths = typeof submittedDuration === 'number'
    ? submittedDuration
    : typeof submittedDuration === 'string' && submittedDuration.trim() !== ''
      ? Number(submittedDuration)
      : NaN;
  if (!Number.isSafeInteger(durationMonths) || durationMonths < 0 || durationMonths > 120) {
    return res.status(400).json({ message: 'Subscription duration must be a whole number from 0 to 120 months.' });
  }

  const invoiceNumber = String(req.body.inv_no || req.body.reference || `REC-${randomUUID()}`).trim();
  if (!invoiceNumber || invoiceNumber.length > 128) {
    return res.status(400).json({ message: 'Payment reference must be no longer than 128 characters.' });
  }

  const isVatExempt = req.body.is_vat_exempt === true || req.body.is_vat_exempt === 1 || req.body.isVatExempt === true ? 1 : 0;
  const vatRate = isVatExempt ? 0 : 7.5;
  const vatKobo = isVatExempt ? 0 : Number((BigInt(grossKobo) * 750n + 5375n) / 10750n);
  const vatAmount = vatKobo / 100;
  const netAmount = (grossKobo - vatKobo) / 100;
  const currentDueDate = validIsoDate(customer.next_due_date);
  const nextDueDate = durationMonths > 0
    ? addMonthsClamped(currentDueDate && currentDueDate > entryDate ? currentDueDate : entryDate, durationMonths)
    : currentDueDate;
  const currentBalance = Number(customer.outstanding_balance || customer.balance || 0);
  const remainingBalance = Math.max(0, currentBalance - grossAmount);

  if (db.prepare('SELECT id FROM accounting_ledger WHERE inv_no = ?').get(invoiceNumber)) {
    return res.status(409).json({ message: 'That payment reference has already been recorded.' });
  }

  // An optional invoice link. Resolved before the transaction because a bad or
  // foreign invoice number must refuse the payment outright — recording the
  // ledger row and then failing would leave money that settles nothing.
  let linkedInvoice = null;
  try {
    linkedInvoice = findCustomerInvoice(customer.id, req.body.invoice_id ?? req.body.invoice_number ?? req.body.invoice);
  } catch (error) {
    if (error instanceof InvoiceApplicationError) return res.status(error.status).json({ message: error.message });
    throw error;
  }

  try {
    const insertPayment = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO accounting_ledger (
          customer_id, entry_date, inv_no, customer_name, customer_type, type, category,
          description, gross_amount, is_vat_exempt, vat_rate, vat_amount, net_amount,
          payment_mode, duration_months, next_due_date, received_by, reference_id,
          created_by_user_id, created_by_label
        ) VALUES (?, ?, ?, ?, ?, 'Income', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        customer.id,
        entryDate,
        invoiceNumber,
        customer.name,
        customer.customer_type || 'FTTH',
        req.body.category || 'Monthly Bandwidth Subscription',
        req.body.description || `Subscription renewal (${durationMonths || 'one-off'} month${durationMonths === 1 ? '' : 's'})`,
        grossAmount,
        isVatExempt,
        vatRate,
        vatAmount,
        netAmount,
        req.body.payment_mode || req.body.method || 'Bank Transfer',
        durationMonths,
        nextDueDate,
        req.body.received_by || req.body.receivedBy || 'Customer Service',
        customer.id,
        req.user.id,
        req.user.fullname || req.user.username || 'Staff'
      );

      db.prepare(`
        UPDATE customers
        SET amount_paid = ?,
            outstanding_balance = ?, balance = ?,
            last_payment_date = ?,
            next_due_date = ?,
            status = 'Active',
            updated_by_user_id = ?,
            updated_by_label = ?
        WHERE id = ?
      `).run(grossAmount, remainingBalance, remainingBalance, entryDate, nextDueDate, req.user.id, req.user.fullname || req.user.username || 'Staff', customer.id);
      db.prepare(`
        UPDATE notifications SET is_read = 1
        WHERE reference_id = ? AND type = 'Payment Due' AND is_read = 0
      `).run(customer.id);

      // Settle the named invoice in the same transaction as the ledger row. If
      // the invoice refuses the amount (already paid, over-paid, void) the whole
      // payment rolls back: a ledger row that settles no invoice is exactly the
      // "paid in CRM, overdue on the statement" state this closes.
      const settlement = linkedInvoice
        ? applyPaymentToInvoice({
          invoice: linkedInvoice,
          amountKobo: grossKobo,
          paidOn: entryDate,
          method: req.body.payment_mode || req.body.method || 'Bank Transfer',
          reference: invoiceNumber,
          paymentId: `IPAY-${randomUUID()}`,
          actorUserId: req.user.id,
          actorLabel: req.user.fullname || req.user.username || 'Staff',
          ledgerEntryId: Number(result.lastInsertRowid)
        })
        : null;

      return {
        paymentId: result.lastInsertRowid,
        settlement,
        updatedCustomer: db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id)
      };
    });

    let insertResult;
    try {
      insertResult = insertPayment();
    } catch (error) {
      if (error instanceof InvoiceApplicationError) return res.status(error.status).json({ message: error.message });
      throw error;
    }
    const { paymentId, updatedCustomer, settlement } = insertResult;
    // Payment is committed already. Side-effect failures must not be reported
    // as a failed payment, which could prompt a duplicate retry.
    const warnings = [];
    for (const [event, message, action] of [
      ['payment_notification_failed', 'The payment was saved, but payment notifications may not have been sent.', () => notifyPaymentReceived({ customer: updatedCustomer, amount: grossAmount, invoiceNumber }, req.io)],
      ['payment_reminder_sync_failed', 'The payment was saved, but payment reminders could not be synchronized.', () => syncUpcomingPaymentNotifications(req.io)],
      ['payment_change_notification_failed', 'The payment was saved, but live updates could not be sent to other sessions.', () => emitChange(req)]
    ]) {
      try { action(); } catch (error) { logServerError(event, error, req); warnings.push(message); }
    }
    return res.status(201).json({
      ...(settlement ? { invoice: { id: linkedInvoice.id, number: settlement.invoiceNumber, status: settlement.status, outstanding_kobo: settlement.outstandingKobo } } : {}),
      message: 'Payment saved to the customer profile and accounting ledger.',
      payment_id: paymentId,
      next_due_date: nextDueDate,
      warnings
    });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'That payment reference has already been recorded.' });
    }
    logServerError('payment_recording_failed', error, req);
    return res.status(500).json({ message: 'Could not record the payment.' });
  }
}

router.post(
  '/:id/payments',
  authenticateToken,
  requireRoles(['Customer Service', 'Accounting', 'Admin', 'NOC', 'Management', 'GM', 'Dev']),
  requireJsonObject,
  recordSubscriptionPayment
);

// Backward-compatible balance update for clients running an older frontend.
router.patch('/:id/payment', authenticateToken, requireRoles(['Customer Service', 'Accounting', 'Admin', 'NOC', 'Management', 'GM', 'Dev']), requireJsonObject, (req, res) => {
  const amount = numericValue(req.body.amount_paid, NaN);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: 'Payment amount must be greater than zero.' });
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });

  const nextDue = validIsoDate(req.body.next_due_date) || customer.next_due_date;
  const remainingBalance = Math.max(0, Number(customer.outstanding_balance || customer.balance || 0) - amount);
  db.prepare(`
    UPDATE customers
    SET amount_paid = ?,
        outstanding_balance = ?, balance = ?,
        last_payment_date = ?, next_due_date = ?, status = 'Active',
        updated_by_user_id = ?, updated_by_label = ?
    WHERE id = ?
  `).run(
    amount,
    remainingBalance,
    remainingBalance,
    validIsoDate(req.body.last_payment_date) || getBusinessDateIso(),
    nextDue,
    req.user.id,
    req.user.fullname || req.user.username || 'Staff',
    customer.id
  );
  db.prepare(`
    UPDATE notifications SET is_read = 1
    WHERE reference_id = ? AND type = 'Payment Due' AND is_read = 0
  `).run(customer.id);

  syncUpcomingPaymentNotifications(req.io);
  emitChange(req);
  res.json({ message: 'Customer balance updated.' });
});

export default router;
