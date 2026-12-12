/**
 * accounting
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import express from 'express';
import db from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { listAuditEventPage, listAuditLogs, writeAuditLog } from '../services/auditLog.js';
import { generatePaymentReceiptPdf, paymentReceiptNumber } from '../services/receiptPdf.js';
import { generateCustomerStatementPdf } from '../services/statementPdf.js';
import { generateInvoicePdf } from '../services/invoicePdf.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import { buildMonthlyTrend, clampTrendMonthCount, shiftIsoMonth } from '../services/financeTrends.js';
import { buildBalanceSheet, buildProfitAndLoss, buildTrialBalance, monthRange } from '../services/trialBalance.js';
import { groupedChartOfAccounts } from '../../shared/chartOfAccounts.js';

const router = express.Router();
const CAN_VIEW_RECEIPTS = ['Accounting', 'Customer Service', 'Admin', 'Management', 'GM', 'Dev'];
const CAN_VIEW_LEDGER = ['Accounting', 'Admin', 'Management', 'GM', 'Dev'];
const CAN_VIEW_REVENUE_SUMMARY = [...CAN_VIEW_LEDGER, 'HR', 'Sales'];
const CAN_MANAGE_INVOICES = ['Accounting', 'Admin', 'Management', 'GM', 'Dev'];
const CAN_VIEW_FINANCIAL_REPORTS = ['Accounting', 'Management', 'GM', 'Dev'];

function validIsoDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.toISOString().slice(0, 10) === value ? value : null;
}

function ledgerNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return Number.NaN;
}

function isLedgerMoney(value) {
  const amount = ledgerNumber(value);
  return Number.isFinite(amount)
    && amount >= 0
    && Number.isSafeInteger(Math.round(amount * 100));
}

function positiveIntegerQuery(value, maximum) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : null;
}

function emitChange(req) {
  req.io?.emit('erp-data-changed');
}

function parseInvoiceItems(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 25) {
    return { error: 'Add between 1 and 25 invoice line items.' };
  }

  let subtotal = 0n;
  const items = [];
  for (const [index, item] of value.entries()) {
    const description = String(item?.description || '').trim();
    const quantityText = String(item?.quantity ?? '').trim();
    const unitPriceKobo = Number(item?.unit_price_kobo);
    if (!description || description.length > 240) {
      return { error: `Line ${index + 1} needs a description of 1–240 characters.` };
    }
    if (!/^\d{1,6}(?:\.\d{1,3})?$/.test(quantityText)) {
      return { error: `Line ${index + 1} quantity must be greater than zero and use at most three decimal places.` };
    }
    const quantityMilli = Math.round(Number(quantityText) * 1000);
    if (!Number.isSafeInteger(quantityMilli) || quantityMilli < 1 || quantityMilli > 1_000_000_000) {
      return { error: `Line ${index + 1} quantity is outside the supported range.` };
    }
    if (!Number.isSafeInteger(unitPriceKobo) || unitPriceKobo < 0) {
      return { error: `Line ${index + 1} unit price must be a non-negative whole number of kobo.` };
    }

    const lineSubtotal = (BigInt(quantityMilli) * BigInt(unitPriceKobo) + 500n) / 1000n;
    if (lineSubtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      return { error: `Line ${index + 1} total is too large.` };
    }
    subtotal += lineSubtotal;
    if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) return { error: 'Invoice subtotal is too large.' };
    items.push({
      lineNumber: index + 1,
      description,
      quantityMilli,
      unitPriceKobo,
      lineSubtotalKobo: Number(lineSubtotal)
    });
  }

  return { items, subtotalKobo: Number(subtotal) };
}

router.get('/summary', authenticateToken, requireRoles(CAN_VIEW_REVENUE_SUMMARY), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const grossIncomeKobo = db.prepare(`
      SELECT coalesce(sum(round(gross_amount * 100)), 0) AS total_kobo
      FROM accounting_ledger
      WHERE type = 'Income'
    `).get().total_kobo;
    return res.json({ gross_income_kobo: Number(grossIncomeKobo) || 0 });
  } catch (error) {
    logServerError('accounting_revenue_summary_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Accounting revenue summary could not be loaded.' });
  }
});

router.get('/ledger', authenticateToken, requireRoles(CAN_VIEW_LEDGER), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    return res.json(db.prepare(`
      SELECT id, entry_date, inv_no, customer_name, customer_type, type,
        category, description, gross_amount, is_vat_exempt, vat_amount,
        net_amount, payment_mode, duration_months, next_due_date,
        received_by, approved_by
      FROM accounting_ledger
      ORDER BY entry_date DESC, id DESC
    `).all());
  } catch (error) {
    logServerError('accounting_ledger_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Accounting ledger could not be loaded.' });
  }
});

router.post('/ledger', authenticateToken, requireRoles(['Accounting', 'Management', 'GM', 'Dev']), (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ message: 'A ledger entry object is required.' });
  }
  const {
    customer_id, entry_date, inv_no, customer_name, customer_type, type, category,
    description, gross_amount, is_vat_exempt, vat_rate, vat_amount, net_amount,
    payment_mode, duration_months, next_due_date, received_by, approved_by, reference_id
  } = req.body;
  const amount = ledgerNumber(gross_amount);
  const normalizedType = type || 'Income';
  const normalizedDate = validIsoDate(entry_date);
  const cleanText = (value) => typeof value === 'string' ? value.trim() : '';
  const customerName = cleanText(customer_name);
  const entryDescription = cleanText(description);
  const entryCategory = cleanText(category) || 'General';
  const normalizedCustomerId = customer_id == null || customer_id === ''
    ? null
    : typeof customer_id === 'string' ? customer_id.trim() : null;
  const normalizedInvoiceNumber = cleanText(inv_no);
  const normalizedVatExempt = is_vat_exempt === true || is_vat_exempt === 1;
  const normalizedVatRate = vat_rate == null || vat_rate === '' ? 7.5 : ledgerNumber(vat_rate);
  const normalizedVatAmount = vat_amount == null || vat_amount === '' ? 0 : ledgerNumber(vat_amount);
  const normalizedNetAmount = net_amount == null || net_amount === '' ? amount : ledgerNumber(net_amount);
  const normalizedPaymentMode = cleanText(payment_mode) || 'Bank Transfer';
  const normalizedMonths = duration_months == null || duration_months === '' ? 0 : ledgerNumber(duration_months);
  const normalizedNextDueDate = next_due_date == null || next_due_date === '' ? null : validIsoDate(next_due_date);

  if (!normalizedDate || !Number.isFinite(amount) || amount <= 0 || !isLedgerMoney(amount)
    || !['Income', 'Expense'].includes(normalizedType)
    || !customerName || customerName.length > 200
    || !entryDescription || entryDescription.length > 1000
    || entryCategory.length > 120 || normalizedPaymentMode.length > 120
    || normalizedInvoiceNumber.length > 100
    || !Number.isFinite(normalizedVatRate) || normalizedVatRate < 0 || normalizedVatRate > 100
    || !isLedgerMoney(normalizedVatAmount) || !isLedgerMoney(normalizedNetAmount)
    || Math.abs(amount - normalizedVatAmount - normalizedNetAmount) > 0.0100001
    || !Number.isSafeInteger(normalizedMonths) || normalizedMonths < 0 || normalizedMonths > 120
    || (next_due_date != null && next_due_date !== '' && !normalizedNextDueDate)
    || ![true, false, 1, 0, undefined, null].includes(is_vat_exempt)
    || (customer_id != null && customer_id !== '' && !normalizedCustomerId)) {
    return res.status(400).json({ message: 'Enter a valid date, transaction type, customer, description, and supported financial amounts.' });
  }
  const validCustomer = normalizedCustomerId
    ? db.prepare('SELECT id FROM customers WHERE id = ?').get(normalizedCustomerId)
    : null;
  if (normalizedCustomerId && !validCustomer) return res.status(400).json({ message: 'The selected customer profile was not found.' });

  try {
    const result = db.prepare(`
      INSERT INTO accounting_ledger (
        customer_id, entry_date, inv_no, customer_name, customer_type, type,
        category, description, gross_amount, is_vat_exempt, vat_rate,
        vat_amount, net_amount, payment_mode, duration_months, next_due_date,
        received_by, approved_by, reference_id, created_by_user_id, created_by_label
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      normalizedCustomerId,
      normalizedDate,
      normalizedInvoiceNumber || null,
      customerName,
      typeof customer_type === 'string' && customer_type.trim() ? customer_type.trim().slice(0, 80) : 'FTTH',
      normalizedType,
      entryCategory,
      entryDescription,
      amount,
      normalizedVatExempt ? 1 : 0,
      normalizedVatRate,
      normalizedVatAmount,
      normalizedNetAmount,
      normalizedPaymentMode,
      normalizedMonths,
      normalizedNextDueDate,
      cleanText(received_by).slice(0, 200) || req.user.fullname || 'Finance Desk',
      cleanText(approved_by).slice(0, 200) || null,
      cleanText(reference_id).slice(0, 200) || normalizedCustomerId || null,
      req.user.id,
      req.user.fullname || req.user.username || 'Accounting'
    );
    emitChange(req);
    return res.status(201).json({ id: result.lastInsertRowid, message: 'Transaction posted to General Ledger.' });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'That invoice/reference number has already been recorded.' });
    }
    logServerError('accounting_ledger_entry_could_not_be_posted', error, req);
    return res.status(500).json({ message: 'Transaction could not be posted to the ledger.' });
  }
});

router.get('/invoices', authenticateToken, requireRoles(CAN_MANAGE_INVOICES), (req, res) => {
  try {
    // `days_overdue` is computed against the business date so clients and
    // exports agree on what "overdue" means; void invoices are never overdue.
    const today = getBusinessDateIso();
    const invoices = db.prepare(`
      SELECT id, invoice_number, customer_name, invoice_date, due_date,
        subtotal_kobo, vat_kobo, total_kobo, status,
        CASE
          WHEN status = 'issued' AND date(due_date) < date(?) AND due_date IS NOT NULL
            THEN CAST(julianday(date(?)) - julianday(date(due_date)) AS INTEGER)
          ELSE 0
        END AS days_overdue
      FROM invoices
      ORDER BY invoice_date DESC, invoice_number DESC
    `).all(today, today);
    return res.json(invoices);
  } catch (error) {
    logServerError('invoice_list_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Invoices could not be loaded.' });
  }
});

router.post('/invoices', authenticateToken, requireRoles(CAN_MANAGE_INVOICES), (req, res) => {
  const customerId = String(req.body?.customer_id || '').trim();
  const invoiceDate = validIsoDate(req.body?.invoice_date);
  const dueDate = validIsoDate(req.body?.due_date);
  if (!customerId) return res.status(400).json({ message: 'Select a customer for this invoice.' });
  if (!invoiceDate || !dueDate) return res.status(400).json({ message: 'Enter a valid invoice date and due date.' });
  if (dueDate < invoiceDate) return res.status(400).json({ message: 'The due date cannot be before the invoice date.' });

  const parsedItems = parseInvoiceItems(req.body?.items);
  if (parsedItems.error) return res.status(400).json({ message: parsedItems.error });
  if (parsedItems.subtotalKobo <= 0) return res.status(400).json({ message: 'Invoice total must be greater than zero.' });

  const vatExempt = req.body?.vat_exempt === true;
  const exemptionReason = String(req.body?.vat_exempt_reason || '').trim();
  if (vatExempt && (exemptionReason.length < 3 || exemptionReason.length > 250)) {
    return res.status(400).json({ message: 'Enter a 3–250 character reason for VAT exemption.' });
  }
  const notes = String(req.body?.notes || '').trim();
  if (notes.length > 1000) return res.status(400).json({ message: 'Invoice notes must be 1,000 characters or fewer.' });

  const customer = db.prepare('SELECT id, name, email, phone, address FROM customers WHERE id = ?').get(customerId);
  if (!customer) return res.status(404).json({ message: 'The selected customer was not found.' });

  const vatRateBps = vatExempt ? 0 : 750;
  const vatKobo = Number((BigInt(parsedItems.subtotalKobo) * BigInt(vatRateBps) + 5000n) / 10000n);
  const totalKobo = parsedItems.subtotalKobo + vatKobo;
  if (!Number.isSafeInteger(totalKobo)) return res.status(400).json({ message: 'Invoice total is outside the supported range.' });

  const companyName = String(process.env.COMPANY_NAME || 'Voix Networks').trim().slice(0, 200);
  const companyAddress = String(process.env.COMPANY_ADDRESS || '').trim().slice(0, 500) || null;
  const companyEmail = String(process.env.COMPANY_EMAIL || '').trim().slice(0, 200) || null;
  const companyTaxId = String(process.env.COMPANY_TAX_ID || '').trim().slice(0, 100) || null;
  const createdByLabel = req.user.fullname || req.user.username || 'Accounting';

  try {
    const createInvoice = db.transaction(() => {
      const invoiceYear = Number(invoiceDate.slice(0, 4));
      const sequence = db.prepare(`
        INSERT INTO invoice_sequences (invoice_year, next_number)
        VALUES (?, 1)
        ON CONFLICT(invoice_year) DO UPDATE SET next_number = invoice_sequences.next_number + 1
        RETURNING next_number
      `).get(invoiceYear).next_number;
      const invoiceNumber = `INV-${invoiceYear}-${String(sequence).padStart(6, '0')}`;

      db.prepare(`
        INSERT INTO invoices (
          id, invoice_number, customer_id, customer_name, customer_email, customer_phone,
          customer_address, company_name, company_address, company_email, company_tax_id,
          invoice_date, due_date, currency, subtotal_kobo, vat_rate_bps, vat_kobo,
          total_kobo, vat_exempt, vat_exempt_reason, notes, status,
          created_by_user_id, created_by_label
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NGN', ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?)
      `).run(
        invoiceNumber,
        invoiceNumber,
        customer.id,
        customer.name,
        customer.email || null,
        customer.phone || null,
        customer.address || null,
        companyName,
        companyAddress,
        companyEmail,
        companyTaxId,
        invoiceDate,
        dueDate,
        parsedItems.subtotalKobo,
        vatRateBps,
        vatKobo,
        totalKobo,
        vatExempt ? 1 : 0,
        vatExempt ? exemptionReason : null,
        notes || null,
        req.user.id,
        createdByLabel
      );

      const insertItem = db.prepare(`
        INSERT INTO invoice_items (
          invoice_id, line_number, description, quantity_milli,
          unit_price_kobo, line_subtotal_kobo
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const item of parsedItems.items) {
        insertItem.run(
          invoiceNumber,
          item.lineNumber,
          item.description,
          item.quantityMilli,
          item.unitPriceKobo,
          item.lineSubtotalKobo
        );
      }

      writeAuditLog({
        actorUserId: req.user.id,
        actorLabel: createdByLabel,
        entityType: 'invoice',
        entityId: invoiceNumber,
        action: 'INVOICE_ISSUED',
        newValue: {
          invoice_number: invoiceNumber,
          customer_id: customer.id,
          invoice_date: invoiceDate,
          due_date: dueDate,
          subtotal_kobo: parsedItems.subtotalKobo,
          vat_kobo: vatKobo,
          total_kobo: totalKobo,
          vat_exempt: vatExempt,
          item_count: parsedItems.items.length
        }
      });
      return invoiceNumber;
    });

    const invoiceNumber = createInvoice();
    emitChange(req);
    return res.status(201).json({
      message: 'Invoice issued. No payment or receipt was recorded.',
      invoice: {
        id: invoiceNumber,
        invoice_number: invoiceNumber,
        customer_id: customer.id,
        customer_name: customer.name,
        invoice_date: invoiceDate,
        due_date: dueDate,
        subtotal_kobo: parsedItems.subtotalKobo,
        vat_rate_bps: vatRateBps,
        vat_kobo: vatKobo,
        total_kobo: totalKobo,
        vat_exempt: vatExempt ? 1 : 0,
        status: 'issued'
      }
    });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The invoice could not be issued because a unique value conflicted.' });
    }
    logServerError('invoice_could_not_be_issued', error, req);
    return res.status(500).json({ message: 'Invoice could not be issued.' });
  }
});

router.get('/invoices/:id/pdf', authenticateToken, requireRoles(CAN_MANAGE_INVOICES), async (req, res) => {
  const invoiceId = String(req.params.id || '').trim();
  if (!/^INV-\d{4}-\d{6,}$/.test(invoiceId)) return res.status(400).json({ message: 'Enter a valid invoice number.' });
  // The customer's Voix number is printed on the document (it is what the
  // customer quotes back when they call), so join it in rather than showing an
  // internal CRM row id.
  const invoice = db.prepare(`
    SELECT invoices.*, customers.voix_no AS customer_voix_no
    FROM invoices
    LEFT JOIN customers ON customers.id = invoices.customer_id
    WHERE invoices.id = ?
  `).get(invoiceId);
  if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });
  const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY line_number').all(invoiceId);
  try {
    const pdf = await generateInvoicePdf(invoice, items);
    const suffix = invoice.status === 'void' ? '-VOID' : '';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoice_number}${suffix}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send(pdf);
  } catch (error) {
    logServerError('invoice_pdf_generation_failed', error, req);
    return res.status(500).json({ message: 'Invoice PDF could not be generated.' });
  }
});

router.post('/invoices/:id/void', authenticateToken, requireRoles(CAN_MANAGE_INVOICES), (req, res) => {
  const invoiceId = String(req.params.id || '').trim();
  if (!/^INV-\d{4}-\d{6,}$/.test(invoiceId)) return res.status(400).json({ message: 'Enter a valid invoice number.' });
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 3 || reason.length > 500) return res.status(400).json({ message: 'Enter a 3–500 character reason for voiding this invoice.' });
  const invoice = db.prepare('SELECT id, invoice_number, status, total_kobo FROM invoices WHERE id = ?').get(invoiceId);
  if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });
  if (invoice.status === 'void') return res.status(409).json({ message: 'This invoice is already void.' });

  const actorLabel = req.user.fullname || req.user.username || 'Accounting';
  const voidInvoice = db.transaction(() => {
    const result = db.prepare(`
      UPDATE invoices
      SET status = 'void', voided_at = CURRENT_TIMESTAMP, voided_by_user_id = ?, void_reason = ?
      WHERE id = ? AND status = 'issued'
    `).run(req.user.id, reason, invoiceId);
    if (!result.changes) return false;
    writeAuditLog({
      actorUserId: req.user.id,
      actorLabel,
      entityType: 'invoice',
      entityId: invoiceId,
      action: 'INVOICE_VOIDED',
      oldValue: { status: 'issued', total_kobo: invoice.total_kobo },
      newValue: { status: 'void', reason }
    });
    return true;
  });
  if (!voidInvoice()) return res.status(409).json({ message: 'This invoice was already changed.' });
  emitChange(req);
  return res.json({ message: `${invoice.invoice_number} was marked void.`, invoice_number: invoice.invoice_number, status: 'void' });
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
    logServerError('payment_receipt_generation_failed', error, req);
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
    logServerError('audit_log_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Audit log could not be loaded.' });
  }
});

router.get('/audit-events', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), (req, res) => {
  const rawQuery = req.query.q === undefined ? '' : req.query.q;
  if (typeof rawQuery !== 'string' || rawQuery.trim().length > 120) {
    return res.status(400).json({ message: 'Audit search must be a text value of at most 120 characters.' });
  }

  const rawFrom = req.query.from === undefined || req.query.from === '' ? null : req.query.from;
  const rawTo = req.query.to === undefined || req.query.to === '' ? null : req.query.to;
  const from = rawFrom === null ? null : typeof rawFrom === 'string' ? validIsoDate(rawFrom) : null;
  const to = rawTo === null ? null : typeof rawTo === 'string' ? validIsoDate(rawTo) : null;
  if ((rawFrom !== null && !from) || (rawTo !== null && !to)) {
    return res.status(400).json({ message: 'Use valid YYYY-MM-DD dates for the audit date range.' });
  }
  if (from && to && from > to) {
    return res.status(400).json({ message: 'Audit start date must be on or before the end date.' });
  }

  const limit = req.query.limit === undefined ? 50 : positiveIntegerQuery(req.query.limit, 100);
  const cursor = req.query.cursor === undefined ? null : positiveIntegerQuery(req.query.cursor, Number.MAX_SAFE_INTEGER);
  if (!limit || (req.query.cursor !== undefined && !cursor)) {
    return res.status(400).json({ message: 'Audit page limit must be 1–100 and cursor must be a positive integer.' });
  }

  try {
    const page = listAuditEventPage({ query: rawQuery.trim(), from, to, beforeId: cursor, limit });
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json(page);
  } catch (error) {
    logServerError('audit_events_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Audit events could not be loaded.' });
  }
});

// Income vs expense by month for the finance trend chart and CSV export. The
// window always includes empty months so a quiet period is visible, not skipped.
router.get('/trends', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const rawMonths = req.query.months === undefined ? 6 : req.query.months;
  if (typeof rawMonths !== 'string' || !/^\d{1,2}$/.test(rawMonths)) {
    return res.status(400).json({ message: 'Choose a trend window of 3–24 months.' });
  }
  const months = clampTrendMonthCount(Number(rawMonths));
  const rawEnd = req.query.end_month === undefined || req.query.end_month === ''
    ? getBusinessDateIso().slice(0, 7)
    : req.query.end_month;
  const endMonth = typeof rawEnd === 'string' && /^\d{4}-\d{2}$/.test(rawEnd) && shiftIsoMonth(rawEnd, 0)
    ? rawEnd
    : null;
  if (!endMonth) return res.status(400).json({ message: 'Use a valid YYYY-MM end month for the trend report.' });

  const fromMonth = shiftIsoMonth(endMonth, -(months - 1));
  try {
    const rows = db.prepare(`
      SELECT type, entry_date, gross_amount
      FROM accounting_ledger
      WHERE type IN ('Income', 'Expense')
        AND entry_date >= ? AND entry_date < ?
    `).all(`${fromMonth}-01`, `${shiftIsoMonth(endMonth, 1)}-01`);
    return res.json({ currency: 'NGN', months, ...buildMonthlyTrend(rows, { endMonth, months }) });
  } catch (error) {
    logServerError('finance_trends_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'The income and expense trend could not be loaded.' });
  }
});

/**
 * Ledger rows for a report window. `from`/`until` are half-open ISO dates so the
 * last day of a month is always included. Rows without a readable date are
 * excluded rather than being silently dated to today.
 */
function ledgerRowsForRange(from, until) {
  return db.prepare(`
    SELECT type, category, gross_amount, vat_amount, net_amount, entry_date
    FROM accounting_ledger
    WHERE entry_date >= ? AND entry_date < ?
  `).all(from, until);
}

/** Resolve and validate the `month`/`from`/`until` query into a window. */
function resolveReportWindow(query) {
  const month = typeof query.month === 'string' && query.month ? query.month : null;
  if (month) {
    const range = monthRange(month);
    return range ? { ...range, label: month } : null;
  }
  const from = validIsoDate(query.from);
  const untilExclusiveRaw = validIsoDate(query.until);
  if (!from || !untilExclusiveRaw) return null;
  if (untilExclusiveRaw <= from) return null;
  return { from, until: untilExclusiveRaw, label: `${from} to ${untilExclusiveRaw}` };
}

// The chart of accounts the day book posts against, grouped by statement. The
// reference workbook kept this on a separate tab; the ERP ships it as an API so
// the picker and the trial balance can never use different account lists.
router.get('/chart-of-accounts', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({ currency: 'NGN', statements: groupedChartOfAccounts() });
});

// Trial balance for a month (or an explicit date window).
router.get('/trial-balance', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const window = resolveReportWindow(req.query);
  if (!window) {
    return res.status(400).json({ message: 'Choose a valid month (YYYY-MM) or an inclusive from/until date window.' });
  }
  try {
    const rows = ledgerRowsForRange(window.from, window.until);
    const report = buildTrialBalance(rows);
    return res.json({
      currency: 'NGN',
      period: { from: window.from, until: window.until, label: window.label },
      entries: rows.length,
      ...report
    });
  } catch (error) {
    logServerError('trial_balance_could_not_be_built', error, req);
    return res.status(500).json({ message: 'The trial balance could not be built.' });
  }
});

// Profit & loss and balance sheet for the same window, in one round trip: the
// two statements are derived from the same rows, so they can never disagree.
router.get('/financial-statements', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const window = resolveReportWindow(req.query);
  if (!window) {
    return res.status(400).json({ message: 'Choose a valid month (YYYY-MM) or an inclusive from/until date window.' });
  }
  try {
    const rows = ledgerRowsForRange(window.from, window.until);
    return res.json({
      currency: 'NGN',
      period: { from: window.from, until: window.until, label: window.label },
      entries: rows.length,
      profitAndLoss: buildProfitAndLoss(rows),
      balanceSheet: buildBalanceSheet(rows)
    });
  } catch (error) {
    logServerError('financial_statements_could_not_be_built', error, req);
    return res.status(500).json({ message: 'The profit and loss and balance sheet could not be built.' });
  }
});

/**
 * One customer's statement of account, as a PDF.
 *
 * Built from exactly the same three facts the Aged Receivables screen uses — the
 * customer's outstanding balance and their issued, unpaid invoices — so the
 * document a customer receives cannot disagree with the report finance reads.
 * Read-only: a statement is not a receipt and this route posts nothing.
 */
router.get('/receivables/:id/statement.pdf', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), async (req, res) => {
  const customerId = String(req.params.id || '').trim();
  if (!customerId) return res.status(400).json({ message: 'Select a customer for this statement.' });
  const customer = db.prepare(`
    SELECT id, voix_no, name, email, phone, address, next_due_date,
      CASE WHEN coalesce(outstanding_balance, 0) = 0
        THEN coalesce(balance, 0) ELSE outstanding_balance END AS outstanding_balance
    FROM customers WHERE id = ?
  `).get(customerId);
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });

  const asOf = getBusinessDateIso();
  try {
    const lines = db.prepare(`
      SELECT invoice_number, invoice_date, due_date, total_kobo,
        CASE WHEN date(due_date) < date(?) AND due_date IS NOT NULL
          THEN CAST(julianday(date(?)) - julianday(date(due_date)) AS INTEGER)
          ELSE 0 END AS days_overdue
      FROM invoices
      WHERE customer_id = ? AND status = 'issued' AND coalesce(total_kobo, 0) > 0
      ORDER BY date(coalesce(due_date, invoice_date)), invoice_number
    `).all(asOf, asOf, customer.id).map((row) => {
      const days = Math.max(0, Number(row.days_overdue || 0));
      const aging_bucket = days === 0 ? 'current' : days <= 30 ? '1_30' : days <= 60 ? '31_60' : days <= 90 ? '61_90' : '90_plus';
      return { ...row, days_overdue: days, aging_bucket };
    });

    // The aging split is over the invoices actually listed, so the summary and
    // the table always add up to the same money.
    const aging = lines.reduce((totals, line) => {
      totals[line.aging_bucket] = (totals[line.aging_bucket] || 0) + Number(line.total_kobo || 0);
      return totals;
    }, { current: 0, '1_30': 0, '31_60': 0, '61_90': 0, '90_plus': 0 });

    // Prefer the invoice total when there are open invoices (it is the itemised,
    // defensible figure); otherwise fall back to the CRM account balance.
    const invoiceTotalKobo = lines.reduce((sum, line) => sum + Number(line.total_kobo || 0), 0);
    const accountBalanceKobo = Math.round(Number(customer.outstanding_balance || 0) * 100);
    const totalKobo = invoiceTotalKobo > 0 ? invoiceTotalKobo : accountBalanceKobo;

    const pdf = await generateCustomerStatementPdf({
      customer,
      as_of: asOf,
      total_kobo: totalKobo,
      lines,
      aging,
      bank: {
        name: process.env.COMPANY_BANK_NAME || '',
        account_name: process.env.COMPANY_BANK_ACCOUNT_NAME || '',
        account_number: process.env.COMPANY_BANK_ACCOUNT_NUMBER || ''
      }
    });

    const safeReference = String(customer.voix_no || customer.id).replace(/[^A-Za-z0-9-]/g, '');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="statement-${safeReference}-${asOf}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send(pdf);
  } catch (error) {
    logServerError('customer_statement_generation_failed', error, req);
    return res.status(500).json({ message: 'The customer statement could not be generated.' });
  }
});

router.get('/receivables/aging', authenticateToken, requireRoles(CAN_VIEW_FINANCIAL_REPORTS), (req, res) => {
  const asOf = getBusinessDateIso();
  try {
    const customers = db.prepare(`
      SELECT id AS customer_id, voix_no, name, email, phone, next_due_date,
        CASE WHEN coalesce(outstanding_balance, 0) = 0
          THEN coalesce(balance, 0) ELSE outstanding_balance END AS outstanding_balance,
        CASE WHEN date(next_due_date) < date(?)
          THEN CAST(julianday(date(?)) - julianday(date(next_due_date)) AS INTEGER)
          ELSE 0 END AS days_overdue
      FROM customers
      WHERE CASE WHEN coalesce(outstanding_balance, 0) = 0
        THEN coalesce(balance, 0) ELSE outstanding_balance END > 0
      ORDER BY days_overdue DESC, name COLLATE NOCASE
    `).all(asOf, asOf).map((customer) => {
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
    return res.json({ as_of: asOf, summary, customers });
  } catch (error) {
    logServerError('aged_receivables_report_failed', error, req);
    return res.status(500).json({ message: 'Aged receivables report could not be loaded.' });
  }
});

export default router;
