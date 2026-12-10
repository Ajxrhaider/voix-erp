/**
 * payment Reconciliation
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import { createHash, createHmac } from 'node:crypto';
import db from '../db.js';
import { notifyPaymentReceived, syncUpcomingPaymentNotifications } from './paymentReminders.js';
import { generatePaymentReceiptPdf } from './receiptPdf.js';
import { sendEmail } from '../utils/mailer.js';

class PaymentWebhookValidationError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

function validIsoDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.toISOString().slice(0, 10) === value ? value : null;
}

function addMonthsClamped(isoDate, months) {
  const base = validIsoDate(isoDate);
  if (!base || !Number.isInteger(months) || months <= 0) return null;
  const [year, month, day] = base.split('-').map(Number);
  const monthIndex = month - 1 + months;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export function paymentWebhookSignature(rawBody, secret = process.env.PAYMENT_WEBHOOK_SECRET) {
  if (!secret || !Buffer.isBuffer(rawBody)) return null;
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

function normalizeWebhookPayment(provider, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new PaymentWebhookValidationError('Webhook body must be a JSON object.');
  const eventId = String(payload.event_id || '').trim();
  const reference = String(payload.reference || '').trim();
  const customerId = String(payload.customer_id || '').trim();
  const amountMinor = Number(payload.amount_minor);
  const durationMonths = payload.duration_months === undefined ? 1 : Number(payload.duration_months);
  const eventType = String(payload.type || '').trim().toLowerCase();
  const currency = String(payload.currency || '').trim().toUpperCase();
  const paidTimestamp = Date.parse(String(payload.paid_at || ''));
  const entryDate = Number.isFinite(paidTimestamp) ? new Date(paidTimestamp).toISOString().slice(0, 10) : null;

  if (!/^[a-z0-9_-]{1,40}$/i.test(provider)) throw new PaymentWebhookValidationError('Provider key must contain only letters, numbers, underscores, and hyphens.');
  if (!/^[a-z0-9._:-]{1,160}$/i.test(eventId)) throw new PaymentWebhookValidationError('A valid provider event_id is required.');
  if (!/^[a-z0-9._:-]{1,160}$/i.test(reference)) throw new PaymentWebhookValidationError('A valid transaction reference is required.');
  if (!customerId || customerId.length > 160) throw new PaymentWebhookValidationError('A valid customer_id is required.');
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > 100_000_000_000) throw new PaymentWebhookValidationError('amount_minor must be a positive integer in kobo.');
  if (!Number.isInteger(durationMonths) || durationMonths < 0 || durationMonths > 120) throw new PaymentWebhookValidationError('duration_months must be a whole number between zero and 120.');
  if (currency !== 'NGN') throw new PaymentWebhookValidationError('Only settled NGN transfers can be reconciled.');
  if (eventType !== 'payment.succeeded') throw new PaymentWebhookValidationError('Only payment.succeeded events can be reconciled.');
  if (!entryDate || !validIsoDate(entryDate)) throw new PaymentWebhookValidationError('paid_at must be a valid ISO timestamp.');
  if (payload.vat_exempt !== undefined && typeof payload.vat_exempt !== 'boolean') throw new PaymentWebhookValidationError('vat_exempt must be a boolean.');

  return {
    provider: provider.toLowerCase(),
    eventId,
    reference,
    customerId,
    grossMinor: amountMinor,
    durationMonths,
    entryDate,
    vatExempt: payload.vat_exempt === true,
    paymentMode: String(payload.payment_channel || 'Bank Transfer').trim().slice(0, 80) || 'Bank Transfer'
  };
}

function splitInclusiveVat(grossMinor, exempt) {
  if (exempt) return { netMinor: grossMinor, vatMinor: 0, vatRate: 0 };
  const netMinor = Math.round(grossMinor / 1.075);
  return { netMinor, vatMinor: grossMinor - netMinor, vatRate: 7.5 };
}

function hasReceiptTransport() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);
}

async function dispatchReceipt(webhookEventId) {
  const record = db.prepare(`
    SELECT webhook.id AS webhook_id, webhook.receipt_status,
      ledger.*, customers.voix_no, customers.email,
      coalesce(customers.name, ledger.customer_name) AS receipt_customer_name
    FROM payment_webhook_events AS webhook
    JOIN accounting_ledger AS ledger ON ledger.id = webhook.ledger_id
    LEFT JOIN customers ON customers.id = webhook.customer_id
    WHERE webhook.id = ?
  `).get(webhookEventId);
  if (!record) return { sent: false, retryable: false };
  if (record.receipt_status === 'sent') return { sent: true, retryable: false };
  if (!record.email || !hasReceiptTransport()) return { sent: false, retryable: false };

  const claim = db.prepare(`
    UPDATE payment_webhook_events
    SET receipt_status = 'sending', receipt_attempts = receipt_attempts + 1,
        receipt_attempted_at = CURRENT_TIMESTAMP
    WHERE id = ? AND (
      (receipt_status = 'pending' AND (receipt_attempted_at IS NULL OR datetime(receipt_attempted_at) < datetime('now', '-5 minutes')))
      OR (receipt_status = 'sending' AND datetime(receipt_attempted_at) < datetime('now', '-5 minutes'))
    )
  `).run(webhookEventId);
  if (claim.changes === 0) {
    const currentStatus = db.prepare('SELECT receipt_status FROM payment_webhook_events WHERE id = ?').get(webhookEventId)?.receipt_status;
    return { sent: currentStatus === 'sent', retryable: currentStatus === 'pending' || currentStatus === 'sending' };
  }

  try {
    const customer = {
      name: record.receipt_customer_name,
      voix_no: record.voix_no,
      email: record.email
    };
    const pdf = await generatePaymentReceiptPdf({ ...record, customer_name: customer.name, email: customer.email });
    const sent = await sendEmail(
      customer.email,
      `Voix Networks payment receipt ${record.inv_no}`,
      `Hello ${customer.name},\n\nWe received your subscription payment. Your receipt is attached.\nReference: ${record.inv_no}\nAmount received: NGN ${Number(record.gross_amount).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.\n\nThank you,\nVoix Networks`,
      [{ filename: `${record.inv_no}.pdf`, content: pdf, contentType: 'application/pdf' }]
    );
    db.prepare(`
      UPDATE payment_webhook_events
      SET receipt_status = ?, receipt_dispatched_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END
      WHERE id = ? AND receipt_status = 'sending'
    `).run(sent ? 'sent' : 'pending', sent ? 1 : 0, webhookEventId);
    return { sent: sent === true, retryable: sent !== true };
  } catch (error) {
    db.prepare(`
      UPDATE payment_webhook_events
      SET receipt_status = 'pending', receipt_dispatched_at = NULL
      WHERE id = ? AND receipt_status = 'sending'
    `).run(webhookEventId);
    logServerError('payment_receipt_dispatch_failed', error);
    return { sent: false, retryable: true };
  }
}

export async function retryPendingPaymentReceipts() {
  if (!hasReceiptTransport()) return 0;
  const events = db.prepare(`
    SELECT webhook.id
    FROM payment_webhook_events AS webhook
    JOIN customers ON customers.id = webhook.customer_id
    WHERE trim(coalesce(customers.email, '')) <> ''
      AND (
        (webhook.receipt_status = 'pending' AND (webhook.receipt_attempted_at IS NULL OR datetime(webhook.receipt_attempted_at) < datetime('now', '-5 minutes')))
        OR (webhook.receipt_status = 'sending' AND datetime(webhook.receipt_attempted_at) < datetime('now', '-5 minutes'))
      )
    ORDER BY webhook.id ASC
    LIMIT 50
  `).all();
  let sent = 0;
  for (const event of events) {
    const result = await dispatchReceipt(event.id);
    if (result.sent) sent += 1;
  }
  return sent;
}

export function startPendingPaymentReceiptScheduler() {
  if (!hasReceiptTransport()) return null;
  const runSweep = () => {
    retryPendingPaymentReceipts().catch((error) => {
      logServerError('pending_payment_receipt_retry_failed', error);
    });
  };
  runSweep();
  const timer = setInterval(runSweep, 5 * 60 * 1000);
  timer.unref?.();
  return timer;
}

export async function reconcileSettledPayment({ provider, payload, io }) {
  const payment = normalizeWebhookPayment(provider, payload);
  const priorEvent = db.prepare(`
    SELECT id, event_id, transaction_reference, ledger_id
    FROM payment_webhook_events WHERE provider = ? AND (event_id = ? OR transaction_reference = ?)
  `).get(payment.provider, payment.eventId, payment.reference);
  if (priorEvent) {
    const receipt = await dispatchReceipt(priorEvent.id);
    return {
      duplicate: true,
      event_id: priorEvent.event_id,
      reference: priorEvent.transaction_reference,
      ledger_id: priorEvent.ledger_id,
      receipt_dispatched: receipt.sent,
      receipt_dispatch_pending: receipt.retryable
    };
  }

  const grossAmount = payment.grossMinor / 100;
  const split = splitInclusiveVat(payment.grossMinor, payment.vatExempt);
  const netAmount = split.netMinor / 100;
  const vatAmount = split.vatMinor / 100;
  const referenceSuffix = payment.reference.length > 135
    ? `${payment.reference.slice(0, 135)}-${createHash('sha256').update(payment.reference).digest('hex').slice(0, 12)}`
    : payment.reference;
  const invoiceNumber = `PAY-${payment.provider}-${referenceSuffix}`;
  const paymentTransaction = db.transaction(() => {
    const existing = db.prepare('SELECT id FROM accounting_ledger WHERE inv_no = ?').get(invoiceNumber);
    if (existing) return { duplicate: true, ledgerId: existing.id };

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(payment.customerId);
    if (!customer) return { invalidCustomer: true };
    const currentDue = validIsoDate(customer.next_due_date);
    const nextDueDate = payment.durationMonths > 0
      ? addMonthsClamped(currentDue && currentDue > payment.entryDate ? currentDue : payment.entryDate, payment.durationMonths)
      : currentDue;
    if (payment.durationMonths > 0 && !nextDueDate) throw new Error('Could not calculate the customer subscription due date.');

    const insertResult = db.prepare(`
      INSERT INTO accounting_ledger (
        customer_id, entry_date, inv_no, customer_name, customer_type, type, category,
        description, gross_amount, is_vat_exempt, vat_rate, vat_amount, net_amount,
        payment_mode, duration_months, next_due_date, received_by, reference_id,
        created_by_label
      ) VALUES (?, ?, ?, ?, ?, 'Income', 'Monthly Bandwidth Subscription', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      customer.id,
      payment.entryDate,
      invoiceNumber,
      customer.name,
      customer.customer_type || 'FTTH',
      `Verified ${payment.provider} payment (${payment.reference})`,
      grossAmount,
      payment.vatExempt ? 1 : 0,
      split.vatRate,
      vatAmount,
      netAmount,
      payment.paymentMode,
      payment.durationMonths,
      nextDueDate,
      `Payment webhook (${payment.provider})`,
      customer.id,
      `payment-webhook:${payment.provider}`
    );

    const outstandingBalance = Math.max(0, Number(customer.outstanding_balance || customer.balance || 0) - grossAmount);
    const terminalStatuses = new Set(['cancelled', 'terminated', 'closed', 'churned']);
    const isTerminal = terminalStatuses.has(String(customer.status || '').trim().toLowerCase());
    const resultingStatus = outstandingBalance <= 0 && !isTerminal ? 'Active' : customer.status;
    db.prepare(`
      UPDATE customers
      SET amount_paid = ?, outstanding_balance = ?, balance = ?, last_payment_date = ?,
          next_due_date = ?, status = ?, updated_by_user_id = NULL,
          updated_by_label = ?
      WHERE id = ?
    `).run(
      grossAmount,
      outstandingBalance,
      outstandingBalance,
      payment.entryDate > String(customer.last_payment_date || '') ? payment.entryDate : customer.last_payment_date,
      nextDueDate || customer.next_due_date,
      resultingStatus,
      `payment-webhook:${payment.provider}`,
      customer.id
    );

    const ledgerEntry = db.prepare('SELECT * FROM accounting_ledger WHERE id = ?').get(insertResult.lastInsertRowid);
    const webhookResult = db.prepare(`
      INSERT INTO payment_webhook_events (
        provider, event_id, transaction_reference, customer_id,
        ledger_id, payload_sha256, processed_at
      ) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `).run(
      payment.provider,
      payment.eventId,
      payment.reference,
      customer.id,
      ledgerEntry.id,
      createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    );
    return { customer, ledgerEntry, nextDueDate, webhookEventId: webhookResult.lastInsertRowid };
  });

  let result;
  try {
    result = paymentTransaction();
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      const duplicate = db.prepare(`
        SELECT id, event_id, transaction_reference, ledger_id
        FROM payment_webhook_events WHERE provider = ? AND (event_id = ? OR transaction_reference = ?)
      `).get(payment.provider, payment.eventId, payment.reference);
      if (duplicate) {
        const receipt = await dispatchReceipt(duplicate.id);
        return {
          duplicate: true,
          event_id: duplicate.event_id,
          reference: duplicate.transaction_reference,
          ledger_id: duplicate.ledger_id,
          receipt_dispatched: receipt.sent,
          receipt_dispatch_pending: receipt.retryable
        };
      }
    }
    throw error;
  }
  if (result.invalidCustomer) return { invalidCustomer: true };
  if (result.duplicate) return { duplicate: true, ledger_id: result.ledgerId, receipt_dispatch_pending: false };

  const { customer, ledgerEntry, nextDueDate, webhookEventId } = result;
  try {
    notifyPaymentReceived({ customer: { ...customer, next_due_date: nextDueDate }, amount: grossAmount, invoiceNumber }, io);
  } catch (error) {
    logServerError('payment_receipt_notification_could_not_be_recorded', error);
  }
  try {
    syncUpcomingPaymentNotifications(io);
  } catch (error) {
    logServerError('payment_reminder_refresh_failed_after_webhook_payment', error);
  }
  io?.emit('erp-data-changed');
  const receipt = await dispatchReceipt(webhookEventId);
  return {
    duplicate: false,
    ledger_id: ledgerEntry.id,
    invoice_number: invoiceNumber,
    customer_id: customer.id,
    gross_amount: grossAmount,
    net_amount: netAmount,
    vat_amount: vatAmount,
    vat_rate: split.vatRate,
    next_due_date: nextDueDate,
    receipt_dispatched: receipt.sent,
    receipt_dispatch_pending: receipt.retryable,
    access_reconnection: 'not_configured'
  };
}
