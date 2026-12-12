/**
 * inventory
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import express from 'express';
import { createHash } from 'node:crypto';
import db, { generateId } from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { sendEmail } from '../utils/mailer.js';
import { parseJsonArray, parseJsonStringArray } from '../../shared/safeJson.js';
import { writeAuditLog } from '../services/auditLog.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import {
  REQUISITION_STAGE_ROLE,
  REQUISITION_VIEW_ROLES,
  canApproveRequisitionStage
} from '../../shared/requisitionPolicy.js';

const router = express.Router();
const ERP_READ_ROLES = [
  'GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber', 'Fiber',
  'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'
];
const CAN_VIEW_INVENTORY = ERP_READ_ROLES;
const CAN_VIEW_INVENTORY_COSTS = ['Accounting', 'Admin', 'Inventory', 'Management', 'GM', 'Dev'];
// Who may read a requisition, and who may sign each stage, both come from the
// shared policy module so the client's buttons and this enforcement agree.
const CAN_VIEW_REQUISITIONS = REQUISITION_VIEW_ROLES;
const CAN_VIEW_REQUISITION_AMOUNTS = ['Accounting', 'HR', 'Admin', 'Management', 'GM', 'Dev'];
// Derived, not re-declared: one role owns each stage and nothing else can sign
// it. Previously Management, GM and Dev could approve any stage, which let one
// desk walk a request from "raised" to "paid" without a second signature, and
// let management sign the accounting step it was meant to check.
const APPROVAL_ROLES = Object.freeze(
  Object.fromEntries(Object.entries(REQUISITION_STAGE_ROLE).map(([stage, role]) => [stage, [role]]))
);

function userRoles(user) {
  return parseJsonStringArray(user?.roles);
}

function canApproveStage(user, stage) {
  return canApproveRequisitionStage(userRoles(user), stage);
}

function emitChange(req) {
  req.io?.emit('erp-data-changed');
}

// Call inside the same transaction as the stage change. The dedupe key makes
// replays harmless and messages avoid exposing amounts or request details.
function notifyRequisitionReviewers(id, stage) {
  const roles = APPROVAL_ROLES[stage] || [];
  if (!roles.length) return;
  const recipients = db.prepare('SELECT id, roles FROM users WHERE is_active = 1').all()
    .filter((user) => parseJsonStringArray(user.roles).some((role) => roles.includes(role)));
  const insert = db.prepare(`INSERT OR IGNORE INTO notifications
    (user_id, dedupe_key, reference_id, title, message, type)
    VALUES (?, ?, ?, ?, ?, 'Requisition')`);
  for (const recipient of recipients) {
    insert.run(recipient.id, `req-review:${id}:${stage}:${recipient.id}`, id,
      'Requisition awaiting review', `Requisition ${id} is awaiting ${roles[0]} review.`);
  }
}

// Pending work is no longer actionable after another reviewer decides it.
// Keep read notifications as history but remove stale unread assignments.
function clearPendingRequisitionReview(id) {
  db.prepare("DELETE FROM notifications WHERE reference_id = ? AND type = 'Requisition' AND title = 'Requisition awaiting review' AND is_read = 0").run(id);
}

function notifyRequisitionRequester(id, requesterId, stage) {
  if (!requesterId || !db.prepare('SELECT id FROM users WHERE id = ?').get(requesterId)) return;
  const message = stage === 'Rejected' ? `Requisition ${id} was rejected.`
    : stage === 'Completed' ? `Requisition ${id} was completed.`
      : `Requisition ${id} was approved and moved to ${stage}.`;
  db.prepare(`INSERT OR IGNORE INTO notifications
    (user_id, dedupe_key, reference_id, title, message, type)
    VALUES (?, ?, ?, 'Requisition update', ?, 'Requisition')`)
    .run(requesterId, `req-decision:${id}:${stage}:${requesterId}`, id, message);
}

function parseSafeInteger(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
}

function parseMoneyMinorUnits(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const match = String(value).trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const wholeUnits = Number(match[1]);
  const fractionalUnits = Number((match[2] || '').padEnd(2, '0'));
  const minorUnits = wholeUnits * 100 + fractionalUnits;
  return Number.isSafeInteger(minorUnits) && minorUnits > 0 ? minorUnits : null;
}

function parseMaterials(materials) {
  if (!Array.isArray(materials) || materials.length === 0) return null;
  const normalized = [];
  const quantityTotals = new Map();
  for (const item of materials) {
    const itemId = String(item?.itemId || '').trim();
    const quantity = parseSafeInteger(item?.qty);
    if (!itemId || !Number.isSafeInteger(quantity) || quantity < 1) return null;
    const total = (quantityTotals.get(itemId) || 0) + quantity;
    if (!Number.isSafeInteger(total)) return null;
    quantityTotals.set(itemId, total);
    normalized.push({ itemId, itemName: String(item.itemName || '').trim(), qty: quantity });
  }
  return normalized;
}

router.get('/', authenticateToken, requireRoles(CAN_VIEW_INVENTORY), (req, res) => {
  const roles = userRoles(req.user);
  const canViewCosts = roles.some((role) => CAN_VIEW_INVENTORY_COSTS.includes(role));
  const inventory = canViewCosts
    ? db.prepare(`
      SELECT id, item_name, category, qty, unit_cost, min_alert_qty,
        CASE WHEN qty <= min_alert_qty THEN 1 ELSE 0 END AS is_low_stock
      FROM inventory ORDER BY item_name COLLATE NOCASE, id
    `).all()
    : db.prepare(`
      SELECT id, item_name, qty,
        CASE WHEN qty <= min_alert_qty THEN 1 ELSE 0 END AS is_low_stock
      FROM inventory ORDER BY item_name COLLATE NOCASE, id
    `).all();
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(inventory);
});

router.post('/', authenticateToken, requireRoles(['Accounting', 'Admin']), (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ message: 'Provide stock details as a JSON object.' });
  }
  const itemName = String(req.body.item_name || '').trim();
  const category = String(req.body.category || 'Active Equipment').trim();
  const quantity = parseSafeInteger(req.body.qty);
  const unitCostMinorUnits = parseMoneyMinorUnits(req.body.unit_cost);
  const minAlertQty = req.body.min_alert_qty === undefined || req.body.min_alert_qty === ''
    ? 5
    : parseSafeInteger(req.body.min_alert_qty);

  if (!itemName || !category || !Number.isSafeInteger(quantity) || quantity < 1) {
    return res.status(400).json({ message: 'Enter an item name, category, and a positive whole-number quantity.' });
  }
  if (unitCostMinorUnits === null) {
    return res.status(400).json({ message: 'Unit cost must be a positive amount with no more than two decimal places.' });
  }
  const totalCostMinorUnits = quantity * unitCostMinorUnits;
  if (!Number.isSafeInteger(totalCostMinorUnits)) {
    return res.status(400).json({ message: 'Total procurement cost exceeds the supported amount.' });
  }
  if (!Number.isSafeInteger(minAlertQty) || minAlertQty < 0) {
    return res.status(400).json({ message: 'Minimum alert quantity must be zero or a positive whole number.' });
  }

  const unitCost = unitCostMinorUnits / 100;
  const totalCost = totalCostMinorUnits / 100;
  try {
    const createStock = db.transaction(() => {
      const itemId = generateId('inventory', 'INV');
      db.prepare(`
        INSERT INTO inventory (id, item_name, category, qty, unit_cost, min_alert_qty)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(itemId, itemName, category, quantity, unitCost, minAlertQty);

      const today = getBusinessDateIso();
      db.prepare(`
        INSERT INTO accounting_ledger (
          entry_date, inv_no, type, category, description, gross_amount,
          net_amount, is_vat_exempt, received_by, reference_id, created_by_user_id, created_by_label
        ) VALUES (?, ?, 'Expense', 'Inventory Stock Procurement', ?, ?, ?, 1, ?, ?, ?, ?)
      `).run(
        today,
        `EXP-INV-${itemId}`,
        `Procured ${quantity} units of ${itemName}`,
        totalCost,
        totalCost,
        req.user.fullname || 'Finance Desk',
        itemId,
        req.user.id,
        req.user.fullname || req.user.username || 'Staff'
      );
      return itemId;
    });

    const id = createStock();
    // The stock and ledger transaction has already committed; a socket failure
    // must not make the client believe it is safe to post the expense again.
    const warnings = [];
    try {
      emitChange(req);
    } catch (error) {
      logServerError('inventory_procurement_notification_failed', error, req);
      warnings.push('Stock and expense were saved, but live updates could not be sent to other sessions.');
    }
    res.status(201).json({ id, message: 'Stock added and procurement expense posted.', ...(warnings.length ? { warnings } : {}) });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'Stock could not be added because a linked record already exists.' });
    }
    logServerError('inventory_stock_creation_failed', error, req);
    res.status(500).json({ message: 'Stock could not be added.' });
  }
});

router.patch('/:id/adjust', authenticateToken, requireRoles(['Inventory', 'Accounting', 'Admin', 'Management', 'GM', 'Dev']), (req, res) => {
  const countedQuantity = parseSafeInteger(req.body?.counted_qty);
  const expectedQuantity = parseSafeInteger(req.body?.expected_qty);
  const reason = String(req.body?.reason || '').trim();
  if (!Number.isSafeInteger(countedQuantity) || countedQuantity < 0) {
    return res.status(400).json({ message: 'Counted quantity must be a non-negative whole number within the supported range.' });
  }
  if (!Number.isSafeInteger(expectedQuantity) || expectedQuantity < 0) {
    return res.status(400).json({ message: 'Refresh the stock record and submit the quantity you counted against its current balance.' });
  }
  if (!reason || reason.length > 500 || Array.from(reason).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  })) {
    return res.status(400).json({ message: 'Enter a reason of no more than 500 characters without control characters.' });
  }

  try {
    const reconcileStock = db.transaction(() => {
      const item = db.prepare('SELECT id, item_name, qty FROM inventory WHERE id = ?').get(req.params.id);
      if (!item) return { notFound: true };
      if (!Number.isSafeInteger(item.qty) || item.qty < 0) return { invalidCurrentQuantity: true };
      if (item.qty !== expectedQuantity) return { conflict: true };
      if (item.qty === countedQuantity) return { unchanged: true, item };

      const update = db.prepare(`
        UPDATE inventory SET qty = ?, last_updated = CURRENT_TIMESTAMP
        WHERE id = ? AND qty = ?
      `).run(countedQuantity, item.id, expectedQuantity);
      if (update.changes !== 1) return { conflict: true };

      const delta = countedQuantity - item.qty;
      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: req.user.fullname || req.user.username || 'Inventory Staff',
        entityType: 'inventory',
        entityId: item.id,
        action: 'inventory_stock_adjusted',
        oldValue: { quantity: item.qty },
        newValue: { quantity: countedQuantity, delta, reason }
      });
      return { item, previousQuantity: item.qty, countedQuantity, delta };
    });
    const result = reconcileStock.immediate();
    if (result.notFound) return res.status(404).json({ message: 'Inventory item not found.' });
    if (result.invalidCurrentQuantity) return res.status(409).json({ message: 'The current stock quantity needs review before it can be reconciled.' });
    if (result.conflict) return res.status(409).json({ message: 'Stock changed after this count was opened. Refresh the item and recount before saving.' });
    if (result.unchanged) {
      return res.json({
        id: result.item.id,
        counted_qty: result.item.qty,
        delta: 0,
        changed: false,
        message: 'The physical count matches the current stock quantity; no adjustment was needed.'
      });
    }

    // The transaction has committed; a failed broadcast must not be reported
    // as a failed adjustment that operators might try to repeat.
    const warnings = [];
    try {
      emitChange(req);
    } catch (error) {
      logServerError('inventory_adjustment_notification_failed', error, req);
      warnings.push('The stock count was saved, but live updates could not be sent to other sessions.');
    }
    return res.json({
      ...(warnings.length ? { warnings } : {}),
      id: result.item.id,
      previous_qty: result.previousQuantity,
      counted_qty: result.countedQuantity,
      delta: result.delta,
      changed: true,
      message: 'Stock count reconciled and the adjustment was audit logged.'
    });
  } catch (error) {
    logServerError('inventory_stock_adjustment_failed', error, req);
    return res.status(500).json({ message: 'Stock count could not be saved.' });
  }
});

router.get('/requisitions', authenticateToken, requireRoles(CAN_VIEW_REQUISITIONS), (req, res) => {
  const requisitions = db.prepare(`
    SELECT id, type, requested_by, department, purpose, amount, materials_list,
      approval_stage, work_order_id, created_at
    FROM requisitions
    WHERE approval_stage NOT IN ('Completed', 'Rejected')
    ORDER BY created_at DESC, id DESC
  `).all();
  const roles = userRoles(req.user);
  const canViewAllAmounts = roles.some((role) => CAN_VIEW_REQUISITION_AMOUNTS.includes(role));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(requisitions.map((requisition) => {
    const projected = {
      id: requisition.id,
      type: requisition.type,
      requested_by: requisition.requested_by,
      department: requisition.department,
      purpose: requisition.purpose,
      materials_list: requisition.materials_list,
      approval_stage: requisition.approval_stage,
      work_order_id: requisition.work_order_id
    };
    // The raising date is operational detail for the people who review or own
    // the request — it makes an ageing queue visible. Other departments see the
    // request but not its paperwork, which keeps the read response as narrow as
    // the rest of this endpoint.
    if (canViewAllAmounts || requisition.requested_by === req.user.id) {
      projected.created_at = requisition.created_at;
    }
    if (canViewAllAmounts || requisition.requested_by === req.user.id) projected.amount = requisition.amount;
    return projected;
  }));
});

// Lookup uses a header rather than a URL so request keys are not retained in
// access logs. A key is scoped to its creator, never a cross-user search.
function readCreationKey(req) {
  const key = req.get('Idempotency-Key');
  if (key === undefined) return null;
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(key) ? key.toLowerCase() : false;
}

router.get('/requisitions/creation-status', authenticateToken, requireRoles(CAN_VIEW_REQUISITIONS), (req, res) => {
  // Keep both successful and invalid-key responses out of browser and proxy caches.
  res.setHeader('Cache-Control', 'private, no-store');
  const key = readCreationKey(req);
  if (!key) return res.status(400).json({ message: 'A valid request key is required.' });
  const record = db.prepare('SELECT id, approval_stage FROM requisitions WHERE requested_by = ? AND creation_key = ?').get(req.user.id, key);
  return res.json(record ? { found: true, id: record.id, approval_stage: record.approval_stage } : { found: false });
});

// Decision recovery only exposes the stage, including terminal records omitted
// from the active list; a current stage does not prove a prior request finished.
router.get('/requisitions/:id/status', authenticateToken, requireRoles(CAN_VIEW_REQUISITIONS), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const record = db.prepare('SELECT id, approval_stage, requested_by FROM requisitions WHERE id = ?').get(req.params.id);
  const mayReview = record && (record.requested_by === req.user.id || Object.keys(APPROVAL_ROLES).some((stage) => canApproveStage(req.user, stage)));
  if (!mayReview) return res.status(404).json({ message: 'Requisition not found.' });
  return res.json({ id: record.id, approval_stage: record.approval_stage });
});

router.post('/requisitions', authenticateToken, requireRoles(CAN_VIEW_REQUISITIONS), (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ message: 'Provide requisition details as a JSON object.' });
  }
  const creationKey = readCreationKey(req);
  if (creationKey === false) return res.status(400).json({ message: 'The request key must be a valid UUID v4.' });
  const type = req.body.type;
  const purpose = String(req.body.purpose || '').trim();
  const amountMinorUnits = type === 'Cash' ? parseMoneyMinorUnits(req.body.amount) : 0;
  const materials = type === 'Materials' ? parseMaterials(req.body.materials_list) : [];
  const workOrderId = String(req.body.work_order_id || '').trim();

  if (!['Cash', 'Materials'].includes(type) || !purpose) {
    return res.status(400).json({ message: 'Select a valid requisition type and enter a purpose.' });
  }
  if (type === 'Cash' && amountMinorUnits === null) {
    return res.status(400).json({ message: 'Cash requisition amount must be positive and no more than two decimal places.' });
  }
  if (type === 'Materials' && !materials) {
    return res.status(400).json({ message: 'Add one or more valid inventory items and quantities.' });
  }
  // Hash normalized submitted fields before inventory lookup so replay remains
  // stable if an item is renamed or removed after the original request.
  const creationHash = creationKey ? createHash('sha256').update(JSON.stringify({ type, purpose, amountMinorUnits, materials, workOrderId })).digest('hex') : null;
  try {
    const createRequest = db.transaction(() => {
      if (creationKey) {
        const previous = db.prepare('SELECT id, creation_hash, approval_stage FROM requisitions WHERE requested_by = ? AND creation_key = ?').get(req.user.id, creationKey);
        if (previous) return previous.creation_hash === creationHash ? { id: previous.id, replayed: true, approval_stage: previous.approval_stage } : { keyConflict: true };
      }
      if (workOrderId && !db.prepare('SELECT id FROM work_orders WHERE id = ?').get(workOrderId)) return { missingWorkOrder: true };
      // Client labels are not authoritative: snapshot the actual inventory name
      // for approvers and reject deleted IDs before anything is persisted.
      const inventoryNames = new Map();
      const getInventoryItem = db.prepare('SELECT item_name FROM inventory WHERE id = ?');
      const verifiedMaterials = [];
      for (const material of materials) {
        if (!inventoryNames.has(material.itemId)) {
          const item = getInventoryItem.get(material.itemId);
          if (!item) return { missingInventory: true };
          inventoryNames.set(material.itemId, item.item_name);
        }
        verifiedMaterials.push({ ...material, itemName: inventoryNames.get(material.itemId) });
      }
      const requisitionId = generateId('requisition', 'REQ');
      const requester = db.prepare('SELECT department FROM users WHERE id = ?').get(req.user.id);
      db.prepare(`
        INSERT INTO requisitions (
          id, type, requested_by, department, purpose, amount, materials_list,
          approval_stage, work_order_id, creation_key, creation_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Pending Accounting', ?, ?, ?)
      `).run(
        requisitionId,
        type,
        req.user.id,
        requester?.department || 'General',
        purpose,
        type === 'Cash' ? amountMinorUnits / 100 : 0,
        JSON.stringify(verifiedMaterials),
        workOrderId || null,
        creationKey,
        creationHash
      );
      notifyRequisitionReviewers(requisitionId, 'Pending Accounting');
      return { id: requisitionId, replayed: false };
    });

    const result = createRequest.immediate();
    if (result.keyConflict) return res.status(409).json({ code: 'REQUISITION_KEY_CONFLICT', message: 'This request key was already used for different requisition details.' });
    if (result.missingWorkOrder) return res.status(404).json({ message: 'The linked work order was not found.' });
    if (result.missingInventory) return res.status(409).json({ code: 'INVENTORY_ITEM_MISSING', message: 'An inventory item is no longer available. Refresh inventory and review the request before submitting.' });
    if (result.replayed) return res.json({ id: result.id, replayed: true, approval_stage: result.approval_stage });
    const { id } = result;
    // This transaction is committed. Notification failure must not invite a
    // duplicate requisition by presenting the saved request as a failure.
    const warnings = [];
    try {
      emitChange(req);
    } catch (error) {
      logServerError('requisition_creation_notification_failed', error, req);
      warnings.push('The requisition was saved, but live updates could not be sent to other sessions.');
    }
    res.status(201).json({ id, ...(warnings.length ? { warnings } : {}) });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The requisition could not be saved because a linked record is invalid.' });
    }
    logServerError('requisition_creation_failed', error, req);
    res.status(500).json({ message: 'The requisition could not be saved.' });
  }
});

router.patch('/requisitions/:id/reject', authenticateToken, (req, res) => {
  let result;
  try {
    const rejectRequest = db.transaction(() => {
      const requisition = db.prepare('SELECT * FROM requisitions WHERE id = ?').get(req.params.id);
      if (!requisition) return { notFound: true };
      const currentStage = requisition.approval_stage;
      const expectedStage = req.body?.expected_stage;
      // Order matters: a reviewer acting on a card that has already moved must
      // be told the request changed (409), not that they lack permission (403),
      // which would send them to an administrator for a problem they can fix by
      // refreshing.
      if (!APPROVAL_ROLES[currentStage]) return { conflict: true };
      if (typeof expectedStage !== 'string' || !APPROVAL_ROLES[expectedStage]) return { invalidExpectedStage: true };
      if (expectedStage !== currentStage) return { stale: true };
      if (!canApproveStage(req.user, currentStage)) return { forbidden: true };
      db.prepare("UPDATE requisitions SET approval_stage = 'Rejected' WHERE id = ?").run(requisition.id);
      clearPendingRequisitionReview(requisition.id);
      notifyRequisitionRequester(requisition.id, requisition.requested_by, 'Rejected');
      return { requisition };
    });
    result = rejectRequest();
  } catch (error) {
    logServerError('requisition_rejection_failed', error, req);
    return res.status(500).json({ message: 'The requisition could not be rejected.' });
  }

  if (result.notFound) return res.status(404).json({ message: 'Requisition not found.' });
  if (result.forbidden) return res.status(403).json({ message: 'You are not authorized to reject this approval stage.' });
  if (result.invalidExpectedStage) return res.status(400).json({ message: 'The approval stage is required to reject this requisition.' });
  if (result.stale || result.conflict) return res.status(409).json({ message: 'This requisition changed. Refresh it and review the current approval stage before acting.' });

  // The stage change has committed. Notification problems must not report it as
  // a failed rejection; email remains best-effort and is not delivery proof.
  const warnings = [];
  try {
    const requester = db.prepare('SELECT email FROM users WHERE id = ?').get(result.requisition.requested_by);
    if (requester?.email) void sendEmail(requester.email, 'Requisition Rejected', `Your requisition ${result.requisition.id} has been formally rejected.`);
  } catch (error) {
    logServerError('requisition_rejection_email_setup_failed', error, req);
    warnings.push('The rejection was saved, but the email notification could not be started.');
  }
  try { emitChange(req); } catch (error) {
    logServerError('requisition_rejection_notification_failed', error, req);
    warnings.push('The rejection was saved, but live updates could not be sent to other sessions.');
  }
  res.json({ message: 'Requisition rejected.', ...(warnings.length ? { warnings } : {}) });
});

router.patch('/requisitions/:id/approve', authenticateToken, (req, res) => {
  let result;
  try {
    const approveRequest = db.transaction(() => {
      const requisition = db.prepare('SELECT * FROM requisitions WHERE id = ?').get(req.params.id);
      if (!requisition) return { notFound: true };
      const currentStage = requisition.approval_stage;
      const expectedStage = req.body?.expected_stage;
      if (currentStage === 'Completed' && requisition.type === 'Materials') {
        if (!canApproveStage(req.user, 'Pending Inventory')) return { forbidden: true };
        if (typeof expectedStage !== 'string' || !APPROVAL_ROLES[expectedStage]) return { invalidExpectedStage: true };
        if (expectedStage !== 'Pending Inventory') return { stale: true };
        return { alreadyCompleted: true };
      }
      // Same ordering rule as rejection: staleness before authorization, so a
      // reviewer whose card is out of date gets "refresh and re-review" rather
      // than a permission error.
      if (!APPROVAL_ROLES[currentStage]) return { conflict: true };
      if (typeof expectedStage !== 'string' || !APPROVAL_ROLES[expectedStage]) return { invalidExpectedStage: true };
      if (expectedStage !== currentStage) return { stale: true };
      if (!canApproveStage(req.user, currentStage)) return { forbidden: true };

      const requester = db.prepare('SELECT email FROM users WHERE id = ?').get(requisition.requested_by);
      let nextStage;
      let message;
      let notification = null;

      if (currentStage === 'Pending Accounting') {
        nextStage = 'Pending HR';
        message = 'Accounting approved. Forwarded to HR.';
      } else if (currentStage === 'Pending HR') {
        nextStage = 'Pending GM';
        message = 'HR approved. Forwarded to GM.';
      } else if (currentStage === 'Pending GM' && requisition.type === 'Cash') {
        nextStage = 'Completed';
        const today = getBusinessDateIso();
        db.prepare(`
          INSERT INTO accounting_ledger (
            entry_date, inv_no, type, category, description, gross_amount,
            net_amount, is_vat_exempt, received_by, reference_id, created_by_user_id, created_by_label
          ) VALUES (?, ?, 'Expense', 'Approved Cash Requisition', ?, ?, ?, 1, ?, ?, ?, ?)
        `).run(
          today,
          `EXP-CASH-${requisition.id}`,
          `${requisition.purpose} (${requisition.department})`,
          requisition.amount,
          requisition.amount,
          req.user.fullname || 'Finance Desk',
          requisition.id,
          req.user.id,
          req.user.fullname || req.user.username || 'Staff'
        );
        message = 'Cash requisition fully approved and posted to the expense ledger.';
        if (requester?.email) notification = { to: requester.email, subject: 'Requisition Approved', body: `Your Cash Requisition ${requisition.id} has been fully approved.` };
      } else if (currentStage === 'Pending GM') {
        nextStage = 'Pending Inventory';
        message = 'GM approved. The materials request is pending Inventory issuance.';
        if (requester?.email) notification = { to: requester.email, subject: 'Requisition Approved', body: `Your Materials Requisition ${requisition.id} has been approved and is pending Inventory issuance.` };
      } else if (currentStage === 'Pending Inventory') {
        const materials = parseMaterials(parseJsonArray(requisition.materials_list || '[]', null));
        if (!materials) return { conflict: true, detail: 'The materials list is empty or invalid.' };

        const workOrder = requisition.work_order_id
          ? db.prepare('SELECT assigned_materials, team_id FROM work_orders WHERE id = ?').get(requisition.work_order_id)
          : null;
        if (requisition.work_order_id && !workOrder) {
          return { conflict: true, detail: 'The linked work order no longer exists.' };
        }
        const assigned = workOrder
          ? parseJsonArray(workOrder.assigned_materials || '[]', null)
          : null;
        const normalizedAssigned = workOrder && Array.isArray(assigned)
          ? (assigned.length === 0 ? [] : parseMaterials(assigned))
          : null;
        if (workOrder && (!normalizedAssigned || !Array.isArray(assigned))) {
          return { conflict: true, detail: 'The linked work order has invalid issued-material data.' };
        }

        const quantities = new Map();
        for (const material of materials) quantities.set(material.itemId, (quantities.get(material.itemId) || 0) + material.qty);
        if (workOrder) {
          const combinedAllocations = new Map();
          for (const material of [...normalizedAssigned, ...materials]) {
            const total = (combinedAllocations.get(material.itemId) || 0) + material.qty;
            if (!Number.isSafeInteger(total)) {
              return { conflict: true, detail: 'The combined issued-material quantity would exceed the supported limit.' };
            }
            combinedAllocations.set(material.itemId, total);
          }
        }

        const stock = [];
        for (const [itemId, quantity] of quantities) {
          const item = db.prepare('SELECT id, item_name, qty FROM inventory WHERE id = ?').get(itemId);
          if (!item) return { conflict: true, detail: `Inventory item ${itemId} no longer exists.` };
          if (!Number.isSafeInteger(item.qty) || item.qty < 0) {
            return { conflict: true, detail: `Inventory item ${item.item_name} has an unsupported stock quantity.` };
          }
          if (item.qty < quantity) return { insufficientStock: true, itemName: item.item_name, available: item.qty, requested: quantity };
          stock.push({ ...item, quantity });
        }

        for (const item of stock) {
          db.prepare('UPDATE inventory SET qty = qty - ?, last_updated = CURRENT_TIMESTAMP WHERE id = ?')
            .run(item.quantity, item.id);
        }

        if (workOrder) {
          assigned.push(...materials);
          db.prepare('UPDATE work_orders SET assigned_materials = ? WHERE id = ?')
            .run(JSON.stringify(assigned), requisition.work_order_id);
          if (workOrder.team_id) {
            const team = db.prepare('SELECT leader_id FROM daily_teams WHERE id = ?').get(workOrder.team_id);
            if (team?.leader_id) {
              db.prepare(`
                INSERT INTO notifications (user_id, title, message, type)
                VALUES (?, 'Materials Issued', ?, 'Materials')
              `).run(team.leader_id, `Materials for ${requisition.work_order_id} have been issued.`);
              const lead = db.prepare('SELECT email FROM users WHERE id = ?').get(team.leader_id);
              if (lead?.email) notification = { to: lead.email, subject: 'Materials Issued to Work Order', body: `Inventory issued the requested materials for Work Order ${requisition.work_order_id}.` };
            }
          }
        }

        nextStage = 'Completed';
        message = 'Materials issued and inventory stock updated.';
        if (!notification && requester?.email) notification = { to: requester.email, subject: 'Materials Issued', body: `Inventory issued the materials for Requisition ${requisition.id}.` };
      }

      if (!nextStage) return { conflict: true };
      db.prepare('UPDATE requisitions SET approval_stage = ? WHERE id = ?').run(nextStage, requisition.id);
      clearPendingRequisitionReview(requisition.id);
      notifyRequisitionRequester(requisition.id, requisition.requested_by, nextStage);
      notifyRequisitionReviewers(requisition.id, nextStage);
      return { requisition, message, notification };
    });
    result = approveRequest();
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The requisition could not be approved because of a duplicate or invalid linked record.' });
    }
    logServerError('requisition_approval_failed', error, req);
    return res.status(500).json({ message: 'The requisition could not be approved.' });
  }

  if (result.notFound) return res.status(404).json({ message: 'Requisition not found.' });
  if (result.forbidden) return res.status(403).json({ message: 'You are not authorized to approve this stage.' });
  if (result.invalidExpectedStage) return res.status(400).json({ message: 'The approval stage is required to approve this requisition.' });
  if (result.stale) return res.status(409).json({ message: 'This requisition changed. Refresh it and review the current approval stage before acting.' });
  if (result.alreadyCompleted) {
    return res.json({ already_completed: true, message: 'Materials were already issued; inventory was not changed again.' });
  }
  if (result.insufficientStock) {
    return res.status(409).json({ message: `Not enough ${result.itemName} in stock: ${result.available} available, ${result.requested} requested.` });
  }
  if (result.conflict) return res.status(409).json({ message: result.detail || 'This requisition is no longer awaiting approval.' });

  // Approval, inventory, and ledger changes have already committed here.
  if (result.notification) void sendEmail(result.notification.to, result.notification.subject, result.notification.body);
  const warnings = [];
  try { emitChange(req); } catch (error) {
    logServerError('requisition_approval_notification_failed', error, req);
    warnings.push('The approval was saved, but live updates could not be sent to other sessions.');
  }
  res.json({ message: result.message, ...(warnings.length ? { warnings } : {}) });
});

export default router;
