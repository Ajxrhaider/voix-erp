import express from 'express';
import db from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { listAuditLogs } from '../services/auditLog.js';
import { generatePaymentReceiptPdf, paymentReceiptNumber } from '../services/receiptPdf.js';

const router = express.Router();
const CAN_VIEW_RECEIPTS = ['Accounting', 'Customer Service', 'Admin', 'Management', 'GM', 'Dev'];
const CAN_VIEW_FINANCIAL_REPORTS = ['Accounting', 'Management', 'GM', 'Dev'];

function validIsoDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.toISOString().slice(0, 10) === value ? value : null;
}

function emitChange(req) {
  req.io?.emit('erp-data-changed');
}

router.get('/ledger', authenticateToken, (_req, res) => {
  try {
    return res.json(db.prepare('SELECT * FROM accounting_ledger ORDER BY entry_date DESC, id DESC').all());
  } catch (error) {
    console.error('Accounting ledger could not be loaded:', error.message);
    return res.status(500).json({ message: 'Accounting ledger could not be loaded.' });
  }
});

router.post('/ledger', authenticateToken, requireRoles(['Accounting', 'Management', 'GM', 'Dev']), (req, res) => {
  const {
    customer_id, entry_date, inv_no, customer_name, customer_type, type, category,
    description, gross_amount, is_vat_exempt, vat_rate, vat_amount, net_amount,
    payment_mode, duration_months, next_due_date, received_by, approved_by, reference_id
  } = req.body;
  const amount = Number(gross_amount);
  const normalizedType = type || 'Income';
  const normalizedDate = validIsoDate(entry_date);
  if (!normalizedDate || !Number.isFinite(amount) || amount < 0 || !['Income', 'Expense'].includes(normalizedType)) {
    return res.status(400).json({ message: 'A valid date, transaction type, and non-negative amount are required.' });
  }
  const validCustomer = customer_id ? db.prepare('SELECT id FROM customers WHERE id = ?').get(customer_id) : null;
  if (customer_id && !validCustomer) return res.status(400).json({ message: 'The selected customer profile was not found.' });
  const normalizedMonths = Math.max(0, Math.min(120, Number.parseInt(duration_months, 10) || 0));

  try {
    const result = db.prepare(`
      INSERT INTO accounting_ledger (
        customer_id, entry_date, inv_no, customer_name, customer_type, type,
        category, description, gross_amount, is_vat_exempt, vat_rate,
        vat_amount, net_amount, payment_mode, duration_months, next_due_date,
        received_by, approved_by, reference_id, created_by_user_id, created_by_label
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      customer_id || null,
      normalizedDate,
      String(inv_no || '').trim() || null,
      String(customer_name || '').trim(),
      customer_type || 'FTTH',
      normalizedType,
      String(category || 'General').trim(),
      String(description || 'Manual ledger entry').trim(),
      amount,
      is_vat_exempt ? 1 : 0,
      Number.isFinite(Number(vat_rate)) ? Number(vat_rate) : 7.5,
      Number.isFinite(Number(vat_amount)) ? Number(vat_amount) : 0,
      Number.isFinite(Number(net_amount)) ? Number(net_amount) : amount,
      String(payment_mode || 'Bank Transfer').trim(),
      normalizedMonths,
      validIsoDate(next_due_date),
      String(received_by || req.user.fullname || 'Finance Desk'),
      String(approved_by || '') || null,
      String(reference_id || customer_id || '') || null,
      req.user.id,
      req.user.fullname || req.user.username || 'Accounting'
    );
    emitChange(req);
    return res.status(201).json({ id: result.lastInsertRowid, message: 'Transaction posted to General Ledger.' });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'That invoice/reference number has already been recorded.' });
    }
    console.error('Accounting ledger entry could not be posted:', error.message);
    return res.status(500).json({ message: 'Transaction could not be posted to the ledger.' });
  }
});

router.get('/ledger/:id/receipt.pdf', authenticateToken, requireRoles(CAN_VIEW_RECEIPTS), async (req, res) => {
  const ledgerId = Number(req.params.id);
  if (!Number.isSafeInteger(ledgerId) || ledgerId < 1) return res.status(400).json({ message: 'Enter a valid ledger entry ID.' });
  const payment = db.prepare(`
    SELECT ledger.*, customers.voix_no, customers.email
    FROM accounting_ledger AS ledger
    LEFT JOIN customers ON customers.id = ledger.customer_id
    WHERE ledger.id = ?
  `).get(ledgerId);
  if (!payment) return res.status(404).json({ message: 'Payment receipt not found.' });
  if (String(payment.type || '').toLowerCase() !== 'income') {
    return res.status(400).json({ message: 'Receipts are only available for income ledger entries.' });
  }

  try {
    const pdf = await generatePaymentReceiptPdf(payment);
    const filename = `${paymentReceiptNumber(payment)}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send(pdf);
  } catch (error) {
    console.error('Payment receipt generation failed:', error.message);
    return res.status(500).json({ message: 'Payment receipt could not be generated.' });
  }
});

router.get('/audit-log', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), (req, res) => {
  try {
    const entries = listAuditLogs({
      entityType: req.query.entity_type || null,
      entityId: req.query.entity_id || null,
      limit: req.query.limit || 100
    });
    return res.json(entries);
  } catch (error) {
    console.error('Audit log could not be loaded:', error.message);
    return res.status(500).json({ message: 'Audit log could not be loaded.' });
  }
});

router.get('/receivables/aging', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), (_req, res) => {
  try {
    const customers = db.prepare(`
      SELECT id AS customer_id, voix_no, name, email, phone, next_due_date,
        CASE WHEN coalesce(outstanding_balance, 0) = 0
          THEN coalesce(balance, 0) ELSE outstanding_balance END AS outstanding_balance,
        CASE WHEN date(next_due_date) < date('now')
          THEN CAST(julianday(date('now')) - julianday(date(next_due_date)) AS INTEGER)
          ELSE 0 END AS days_overdue
      FROM customers
      WHERE CASE WHEN coalesce(outstanding_balance, 0) = 0
        THEN coalesce(balance, 0) ELSE outstanding_balance END > 0
      ORDER BY days_overdue DESC, name COLLATE NOCASE
    `).all().map((customer) => {
      const days = Math.max(0, Number(customer.days_overdue || 0));
      const bucket = days === 0 ? 'current' : days <= 30 ? '1_30' : days <= 60 ? '31_60' : days <= 90 ? '61_90' : '90_plus';
      return { ...customer, aging_bucket: bucket };
    });
    const summary = customers.reduce((totals, customer) => {
      const amount = Number(customer.outstanding_balance || 0);
      totals.total += amount;
      totals[customer.aging_bucket] += amount;
      totals.account_count += 1;
      return totals;
    }, { current: 0, '1_30': 0, '31_60': 0, '61_90': 0, '90_plus': 0, total: 0, account_count: 0 });
    return res.json({ as_of: new Date().toISOString().slice(0, 10), summary, customers });
  } catch (error) {
    console.error('Aged receivables report failed:', error.message);
    return res.status(500).json({ message: 'Aged receivables report could not be loaded.' });
  }
});

export default router;
