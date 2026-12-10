/**
 * deployments
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import express from 'express';
import db, { generateId } from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { parseJsonStringArray } from '../../shared/safeJson.js';
import { findUniqueCustomerByName } from '../services/customerMatching.js';
import { generateUniqueCustomerVoixNumber } from '../services/customerVoixNumber.js';

const router = express.Router();
const CAN_VIEW_DEPLOYMENTS = ['Sales', 'NOC', 'HOD NOC', 'Fiber', 'HOD Fiber', 'Management', 'GM', 'Dev'];
const CAN_VIEW_DEPLOYMENT_FINANCIAL_FIELDS = ['Sales', 'Management', 'GM', 'Dev'];
const CAN_VIEW_DEPLOYMENT_SUMMARY = ['Sales', 'Accounting', 'HR', 'Management', 'GM', 'Dev'];
const CAN_CREATE_DEPLOYMENT = ['Sales', 'NOC', 'Management', 'GM', 'Dev'];
const CAN_COMPLETE_DEPLOYMENT = ['HOD NOC', 'NOC', 'HOD Fiber', 'Fiber', 'Management', 'GM', 'Dev'];

const numericValue = (value) => {
  if (value === null || value === undefined || String(value).trim() === '') return NaN;
  return Number(String(value).replace(/[₦,$,\s]/g, ''));
};

function validIsoDate(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.toISOString().slice(0, 10) === value ? value : null;
}

function emitChange(req) {
  req.io?.emit('erp-data-changed');
}

router.get('/', authenticateToken, requireRoles(CAN_VIEW_DEPLOYMENTS), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const userRoles = parseJsonStringArray(req.user.roles);
  const canViewFinancialFields = userRoles.some((role) => CAN_VIEW_DEPLOYMENT_FINANCIAL_FIELDS.includes(role));
  const query = canViewFinancialFields
    ? `
      SELECT id, external_ref, customer_name, customer_type, location, plan,
        amount, payment_mode, date_of_payment, priority, status
      FROM deployments
      ORDER BY created_at DESC
    `
    : `
      SELECT id, external_ref, customer_name, customer_type, location, plan, priority, status
      FROM deployments
      ORDER BY created_at DESC
    `;
  return res.json(db.prepare(query).all());
});

router.get('/summary', authenticateToken, requireRoles(CAN_VIEW_DEPLOYMENT_SUMMARY), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const pendingCount = db.prepare(`
      SELECT count(*) AS count
      FROM deployments
      WHERE coalesce(status, '') <> 'Completed'
    `).get().count;
    return res.json({ pending_count: Number(pendingCount) || 0 });
  } catch (error) {
    logServerError('deployment_summary_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Deployment summary could not be loaded.' });
  }
});

router.post('/', authenticateToken, requireRoles(CAN_CREATE_DEPLOYMENT), (req, res) => {
  const customerName = String(req.body.customer_name || '').trim();
  const email = String(req.body.email || '').trim();
  const location = String(req.body.location || '').trim();
  const plan = String(req.body.plan || '').trim();
  const amount = numericValue(req.body.amount);
  const paymentDate = req.body.date_of_payment ? validIsoDate(req.body.date_of_payment) : null;
  const startDate = req.body.start_date ? validIsoDate(req.body.start_date) : null;
  const endDate = req.body.end_date ? validIsoDate(req.body.end_date) : null;

  if (!customerName || !location || !plan) {
    return res.status(400).json({ message: 'Customer name, exact location, and service plan are required.' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Enter a deployment payment amount greater than zero.' });
  }
  if ((req.body.date_of_payment && !paymentDate) || (req.body.start_date && !startDate) || (req.body.end_date && !endDate)) {
    return res.status(400).json({ message: 'Enter valid deployment dates.' });
  }
  const requestedCustomerId = String(req.body.customer_id || '').trim();
  const selectedCustomer = requestedCustomerId
    ? db.prepare('SELECT id, name, customer_type FROM customers WHERE id = ?').get(requestedCustomerId)
    : null;
  if (requestedCustomerId && !selectedCustomer) {
    return res.status(400).json({ message: 'The selected customer profile was not found.' });
  }

  try {
    const createDeployment = db.transaction(() => {
      const matchedCustomer = selectedCustomer || findUniqueCustomerByName(customerName);
      const existingCustomer = matchedCustomer
        ? db.prepare('SELECT id, name, customer_type FROM customers WHERE id = ?').get(matchedCustomer.id)
        : null;
      if (requestedCustomerId && !existingCustomer) return { invalidCustomer: true };
      const depId = generateId('deployment', 'DEP');
      db.prepare(`
        INSERT INTO deployments (
          id, customer_id, customer_name, customer_type, email, phone, location, plan, amount,
          payment_mode, status, date_of_payment, priority, start_date, end_date,
          sales_made_by, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Awaiting Splicing', ?, ?, ?, ?, ?, ?)
      `).run(
        depId,
        existingCustomer?.id || null,
        existingCustomer?.name || customerName,
        existingCustomer?.customer_type || String(req.body.customer_type || 'FTTH').trim(),
        email,
        String(req.body.phone || '').trim(),
        location,
        plan,
        amount,
        String(req.body.payment_mode || 'Bank Transfer').trim(),
        paymentDate,
        String(req.body.priority || 'Medium').trim(),
        startDate,
        endDate,
        String(req.body.sales_made_by || '').trim(),
        String(req.body.notes || '').trim()
      );
      return { id: depId };
    });

    const result = createDeployment();
    if (result.invalidCustomer) return res.status(400).json({ message: 'The selected customer profile was not found.' });
    emitChange(req);
    res.status(201).json({ id: result.id });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The deployment could not be saved because a linked record is invalid.' });
    }
    logServerError('deployment_creation_failed', error, req);
    res.status(500).json({ message: 'The deployment could not be saved.' });
  }
});

router.patch('/:id/resolve', authenticateToken, requireRoles(CAN_COMPLETE_DEPLOYMENT), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
  if (!body) return res.status(400).json({ message: 'Deployment completion data must be a JSON object.' });
  const invoiceNumber = `INV-DEP-${req.params.id}`;
  const entryDateNow = getBusinessDateIso();

  try {
    const completeDeployment = db.transaction(() => {
      const dep = db.prepare('SELECT * FROM deployments WHERE id = ?').get(req.params.id);
      if (!dep) return { notFound: true };

      const completedAt = validIsoDate(dep.date_of_payment) || entryDateNow;
      const customerById = dep.customer_id
        ? db.prepare('SELECT * FROM customers WHERE id = ?').get(dep.customer_id)
        : null;
      const uniqueNameMatch = customerById ? null : findUniqueCustomerByName(dep.customer_name);
      let customer = customerById || (uniqueNameMatch
        ? db.prepare('SELECT * FROM customers WHERE id = ?').get(uniqueNameMatch.id)
        : null);

      if (!customer) {
        const customerId = generateId('customer', 'CUST');
        const voixNo = generateUniqueCustomerVoixNumber(db);
        db.prepare(`
          INSERT INTO customers (
            id, voix_no, name, customer_type, email, phone, address, mac_address,
            service_plan, ip_address, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')
        `).run(
          customerId,
          voixNo,
          dep.customer_name,
          dep.customer_type || 'FTTH',
          dep.email || '',
          dep.phone || '',
          dep.location || '',
          String(body.onu_mac || '').trim(),
          dep.plan || '',
          String(body.assigned_ip || '').trim() || 'Unassigned'
        );
        customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
      } else if (dep.email && !String(customer.email || '').trim()) {
        db.prepare('UPDATE customers SET email = ? WHERE id = ?').run(dep.email, customer.id);
        customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
      }

      db.prepare(`
        UPDATE deployments
        SET status = 'Completed', customer_id = ?, fat_box = ?, splitter_port = ?,
            onu_mac = ?, assigned_ip = ?
        WHERE id = ?
      `).run(
        customer.id,
        String(body.fat_box || dep.fat_box || 'FAT-01').trim(),
        String(body.splitter_port || dep.splitter_port || 'Port 4').trim(),
        String(body.onu_mac || dep.onu_mac || '').trim(),
        String(body.assigned_ip || dep.assigned_ip || '').trim(),
        dep.id
      );

      let paymentCreated = false;
      if (Number(dep.amount) > 0) {
        const existingPayment = db.prepare(`
          SELECT * FROM accounting_ledger
          WHERE type = 'Income' AND category = 'Installation & Setup Fee'
            AND (reference_id = ? OR inv_no = ?)
          ORDER BY id ASC LIMIT 1
        `).get(dep.id, invoiceNumber);

        if (existingPayment) {
          if (existingPayment.customer_id && existingPayment.customer_id !== customer.id) {
            const conflict = new Error('An installation payment is already linked to a different customer profile.');
            conflict.code = 'PAYMENT_CUSTOMER_CONFLICT';
            throw conflict;
          }
          const paymentWasUnlinked = !existingPayment.customer_id;
          const existingGrossAmount = Number(existingPayment.gross_amount || dep.amount);
          const repairedBalance = paymentWasUnlinked
            ? Math.max(0, Number(customer.outstanding_balance || customer.balance || 0) - existingGrossAmount)
            : Number(customer.outstanding_balance || customer.balance || 0);
          // Repair old completed deployments whose payment was posted before it
          // could be attached to the customer profile, without duplicating it.
          db.prepare(`
            UPDATE accounting_ledger
            SET customer_id = ?, customer_name = ?, customer_type = ?,
                reference_id = coalesce(nullif(reference_id, ''), ?),
                updated_by_user_id = ?, updated_by_label = ?
            WHERE id = ?
          `).run(
            customer.id,
            customer.name,
            customer.customer_type || dep.customer_type || 'FTTH',
            dep.id,
            req.user.id,
            req.user.fullname || req.user.username || 'Staff',
            existingPayment.id
          );
          const priorPaymentDate = validIsoDate(existingPayment.entry_date) || completedAt;
          if (!customer.last_payment_date || priorPaymentDate >= String(customer.last_payment_date).slice(0, 10)) {
            db.prepare(`
              UPDATE customers SET amount_paid = ?, last_payment_date = ?, status = 'Active',
                outstanding_balance = ?, balance = ?,
                updated_by_user_id = ?, updated_by_label = ?
              WHERE id = ?
            `).run(
              existingGrossAmount,
              priorPaymentDate,
              repairedBalance,
              repairedBalance,
              req.user.id,
              req.user.fullname || req.user.username || 'Staff',
              customer.id
            );
          } else if (paymentWasUnlinked) {
            db.prepare(`
              UPDATE customers SET outstanding_balance = ?, balance = ?,
                updated_by_user_id = ?, updated_by_label = ?
              WHERE id = ?
            `).run(
              repairedBalance,
              repairedBalance,
              req.user.id,
              req.user.fullname || req.user.username || 'Staff',
              customer.id
            );
          }
        } else {
          const grossAmount = Number(dep.amount);
          const remainingBalance = Math.max(0, Number(customer.outstanding_balance || customer.balance || 0) - grossAmount);
          const netAmount = grossAmount / 1.075;
          const vatAmount = grossAmount - netAmount;
          db.prepare(`
            INSERT INTO accounting_ledger (
              customer_id, entry_date, inv_no, customer_name, customer_type, type, category,
              description, gross_amount, is_vat_exempt, vat_rate, vat_amount, net_amount,
              payment_mode, duration_months, next_due_date, received_by, reference_id,
              created_by_user_id, created_by_label
            ) VALUES (?, ?, ?, ?, ?, 'Income', 'Installation & Setup Fee', ?, ?, 0, 7.5, ?, ?, ?, 0, NULL, ?, ?, ?, ?)
          `).run(
            customer.id,
            completedAt,
            invoiceNumber,
            customer.name,
            customer.customer_type || dep.customer_type || 'FTTH',
            `Deployment payment for ${dep.location}`,
            grossAmount,
            vatAmount,
            netAmount,
            String(dep.payment_mode || 'Bank Transfer'),
            dep.sales_made_by || 'System Auto',
            dep.id,
            req.user.id,
            req.user.fullname || req.user.username || 'Staff'
          );

          // amount_paid represents the most recently recorded payment in the
          // current customer UI; do not move that summary backward for delayed
          // deployment completion.
          if (!customer.last_payment_date || completedAt >= String(customer.last_payment_date).slice(0, 10)) {
            db.prepare(`
              UPDATE customers
              SET amount_paid = ?, last_payment_date = ?, status = 'Active',
                  outstanding_balance = ?, balance = ?,
                  updated_by_user_id = ?, updated_by_label = ?
              WHERE id = ?
            `).run(
              grossAmount,
              completedAt,
              remainingBalance,
              remainingBalance,
              req.user.id,
              req.user.fullname || req.user.username || 'Staff',
              customer.id
            );
          } else {
            db.prepare(`
              UPDATE customers
              SET outstanding_balance = ?, balance = ?,
                  updated_by_user_id = ?, updated_by_label = ?
              WHERE id = ?
            `).run(
              remainingBalance,
              remainingBalance,
              req.user.id,
              req.user.fullname || req.user.username || 'Staff',
              customer.id
            );
          }
          paymentCreated = true;
        }
      }

      const updatedCustomer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
      const deployment = db.prepare('SELECT * FROM deployments WHERE id = ?').get(dep.id);
      return { deployment, customer: updatedCustomer, paymentCreated };
    });

    const result = completeDeployment();
    if (result.notFound) return res.status(404).json({ message: 'Deployment not found.' });
    emitChange(req);
    res.json({
      message: result.paymentCreated
        ? 'Deployment completed and the initial payment was recorded on the customer profile.'
        : 'Deployment completed and the customer profile is linked.',
      deployment: {
        id: result.deployment.id,
        external_ref: result.deployment.external_ref,
        customer_name: result.deployment.customer_name,
        customer_type: result.deployment.customer_type,
        location: result.deployment.location,
        plan: result.deployment.plan,
        priority: result.deployment.priority,
        status: result.deployment.status
      },
      customer: {
        id: result.customer.id,
        name: result.customer.name,
        customer_type: result.customer.customer_type,
        status: result.customer.status
      },
      payment_created: result.paymentCreated
    });
  } catch (error) {
    if (error.code === 'PAYMENT_CUSTOMER_CONFLICT') {
      return res.status(409).json({ message: error.message });
    }
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The deployment could not be completed because of a duplicate or invalid linked record.' });
    }
    logServerError('deployment_completion_failed', error, req);
    res.status(500).json({ message: 'The deployment could not be completed.' });
  }
});

export default router;
