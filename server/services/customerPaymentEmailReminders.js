/**
 * customer Payment Email Reminders
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import db from '../db.js';
import { writeAuditLog } from './auditLog.js';
import { sendEmail } from '../utils/mailer.js';
import { getBusinessDateIso } from '../utils/businessDate.js';

const REMINDER_DAYS = [7, 3, 1];
const MAX_ATTEMPTS = 5;
const STALE_CLAIM_MINUTES = 5;

export function areCustomerPaymentEmailRemindersEnabled(env = process.env) {
  return env.CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED === 'true'
    && Boolean(String(env.SMTP_HOST || '').trim())
    && Boolean(String(env.SMTP_USER || '').trim());
}

function isoDate(date) {
  return getBusinessDateIso(date);
}

function addUtcDays(iso, days) {
  const date = new Date(`${iso}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(startIso, endIso) {
  const start = new Date(`${startIso}T00:00:00.000Z`).getTime();
  const end = new Date(`${endIso}T00:00:00.000Z`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.round((end - start) / 86400000);
}

function normalizedEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validEmail(value) {
  const email = String(value || '').trim();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function maskEmail(value) {
  const email = String(value || '').trim();
  const at = email.indexOf('@');
  if (at < 1) return '***';
  const local = email.slice(0, at);
  return `${local.slice(0, Math.min(2, local.length))}***${email.slice(at)}`;
}

function formatDueDate(iso) {
  return new Date(`${iso}T00:00:00.000Z`).toLocaleDateString('en-NG', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
  });
}

function reminderEmail(customer, dueDate, daysBefore) {
  const companyName = String(process.env.COMPANY_NAME || 'Voix Networks').trim() || 'Voix Networks';
  const dayLabel = `${daysBefore} day${daysBefore === 1 ? '' : 's'}`;
  const subject = `Subscription payment due in ${dayLabel} — ${companyName}`;
  const customerName = String(customer.name || '').trim() || 'Customer';
  const dueDateText = formatDueDate(dueDate);
  const account = customer.voix_no ? ` (account ${customer.voix_no})` : '';
  const text = [
    `Hello ${customerName},`,
    '',
    `This is a reminder that your Voix Networks subscription${account} is due on ${dueDateText}.`,
    '',
    'If you have already made payment or arranged a renewal, please disregard this reminder. This email is not a receipt and does not confirm a balance or payment.',
    'For payment options or assistance, please contact Voix Networks using the contact details on your service documents.',
    '',
    'You are receiving this message because your account has recorded consent for email payment reminders. Contact Customer Service to update your reminder preference.',
    '',
    `Regards,\n${companyName}`
  ].join('\n');
  return { subject, text };
}

function enqueueDueReminders(now) {
  const today = isoDate(now);
  const lastDate = addUtcDays(today, Math.max(...REMINDER_DAYS));
  const eligibleCustomers = db.prepare(`
    SELECT customers.id, customers.name, customers.voix_no, customers.email,
      customers.next_due_date, preferences.consented_email
    FROM customers
    JOIN customer_payment_reminder_preferences AS preferences
      ON preferences.customer_id = customers.id
    WHERE preferences.email_enabled = 1
      AND trim(coalesce(customers.email, '')) <> ''
      AND lower(trim(customers.email)) = lower(trim(preferences.consented_email))
      AND lower(trim(coalesce(customers.status, ''))) = 'active'
      AND date(customers.next_due_date) BETWEEN date(?) AND date(?)
    ORDER BY date(customers.next_due_date), customers.id
  `).all(today, lastDate);

  const insertReminder = db.prepare(`
    INSERT INTO customer_payment_reminder_outbox (
      customer_id, due_date, days_before, recipient_email, status
    ) VALUES (?, ?, ?, ?, 'pending')
    ON CONFLICT(customer_id, due_date, days_before) DO UPDATE SET
      recipient_email = excluded.recipient_email,
      status = 'pending', attempt_count = 0, last_attempt_at = NULL,
      sent_at = NULL, last_error = NULL
    WHERE customer_payment_reminder_outbox.status = 'cancelled'
      OR (customer_payment_reminder_outbox.status = 'pending'
        AND customer_payment_reminder_outbox.recipient_email <> excluded.recipient_email)
  `);

  const insert = db.transaction(() => {
    let queued = 0;
    for (const customer of eligibleCustomers) {
      const dueDate = String(customer.next_due_date || '').slice(0, 10);
      const daysBefore = daysBetween(today, dueDate);
      if (!REMINDER_DAYS.includes(daysBefore) || !validEmail(customer.consented_email)) continue;
      const result = insertReminder.run(customer.id, dueDate, daysBefore, String(customer.consented_email).trim());
      queued += result.changes;
    }
    return queued;
  });

  return insert();
}

function cancelReminder(reminderId, reason) {
  db.prepare(`
    UPDATE customer_payment_reminder_outbox
    SET status = 'cancelled', last_error = ?
    WHERE id = ? AND status IN ('pending', 'sending')
  `).run(reason, reminderId);
}

async function dispatchReminder(reminderId, { now, emailSender }) {
  const reminder = db.prepare(`
    SELECT outbox.*, customers.name, customers.voix_no, customers.email,
      customers.status AS customer_status, customers.next_due_date,
      preferences.email_enabled, preferences.consented_email
    FROM customer_payment_reminder_outbox AS outbox
    JOIN customers ON customers.id = outbox.customer_id
    LEFT JOIN customer_payment_reminder_preferences AS preferences
      ON preferences.customer_id = outbox.customer_id
    WHERE outbox.id = ?
  `).get(reminderId);
  if (!reminder || ['sent', 'failed', 'cancelled'].includes(reminder.status)) return { sent: false, failed: false };

  const today = isoDate(now);
  const currentDueDate = String(reminder.next_due_date || '').slice(0, 10);
  const actualDaysBefore = daysBetween(today, currentDueDate);
  const emailMatchesConsent = normalizedEmail(reminder.email) === normalizedEmail(reminder.consented_email)
    && normalizedEmail(reminder.email) === normalizedEmail(reminder.recipient_email);
  const stillEligible = reminder.email_enabled === 1
    && String(reminder.customer_status || '').trim().toLowerCase() === 'active'
    && currentDueDate === reminder.due_date
    && actualDaysBefore === reminder.days_before
    && emailMatchesConsent
    && validEmail(reminder.recipient_email);

  if (!stillEligible) {
    cancelReminder(reminderId, 'Customer status, due date, email, or consent changed before delivery.');
    return { sent: false, failed: false };
  }

  const claimed = db.prepare(`
    UPDATE customer_payment_reminder_outbox
    SET status = 'sending', attempt_count = attempt_count + 1, last_attempt_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status IN ('pending', 'sending') AND attempt_count < ?
      AND (last_attempt_at IS NULL OR datetime(last_attempt_at) <= datetime('now', ?))
    RETURNING attempt_count
  `).get(reminderId, MAX_ATTEMPTS, `-${STALE_CLAIM_MINUTES} minutes`);
  if (!claimed) return { sent: false, failed: false };

  let sent = false;
  try {
    const { subject, text } = reminderEmail(reminder, reminder.due_date, reminder.days_before);
    sent = (await emailSender(reminder.recipient_email, subject, text)) === true;
  } catch (error) {
    logServerError('customer_payment_reminder_email_failed', error);
  }

  if (sent) {
    const result = db.prepare(`
      UPDATE customer_payment_reminder_outbox
      SET status = 'sent', sent_at = CURRENT_TIMESTAMP, last_error = NULL
      WHERE id = ? AND status IN ('sending', 'cancelled')
    `).run(reminderId);
    if (!result.changes) return { sent: true, failed: false };
    try {
      writeAuditLog({
        actorLabel: 'system:payment-reminder',
        entityType: 'customer_payment_reminder',
        entityId: reminderId,
        action: 'CUSTOMER_PAYMENT_REMINDER_EMAIL_SENT',
        newValue: {
          customer_id: reminder.customer_id,
          due_date: reminder.due_date,
          days_before: reminder.days_before,
          recipient_email_masked: maskEmail(reminder.recipient_email)
        }
      });
    } catch (error) {
      logServerError('customer_payment_reminder_audit_record_failed', error);
    }
    return { sent: true, failed: false };
  }

  const status = claimed.attempt_count >= MAX_ATTEMPTS ? 'failed' : 'pending';
  db.prepare(`
    UPDATE customer_payment_reminder_outbox
    SET status = ?, last_error = 'SMTP delivery failed'
    WHERE id = ? AND status = 'sending'
  `).run(status, reminderId);
  return { sent: false, failed: status === 'failed' };
}

export async function syncCustomerPaymentEmailReminders({ now = new Date(), emailSender = sendEmail } = {}) {
  if (!areCustomerPaymentEmailRemindersEnabled()) return { queued: 0, sent: 0, failed: 0, disabled: true };

  const queued = enqueueDueReminders(now);
  db.prepare(`
    UPDATE customer_payment_reminder_outbox
    SET status = 'failed', last_error = 'Maximum delivery attempts reached'
    WHERE (status = 'pending' AND attempt_count >= ?)
      OR (status = 'sending' AND attempt_count >= ?
        AND datetime(last_attempt_at) <= datetime('now', ?))
  `).run(MAX_ATTEMPTS, MAX_ATTEMPTS, `-${STALE_CLAIM_MINUTES} minutes`);
  const pending = db.prepare(`
    SELECT id FROM customer_payment_reminder_outbox
    WHERE (status = 'pending' AND attempt_count < ?
        AND (last_attempt_at IS NULL OR datetime(last_attempt_at) <= datetime('now', ?)))
      OR (status = 'sending' AND attempt_count < ?
        AND datetime(last_attempt_at) <= datetime('now', ?))
    ORDER BY id ASC
    LIMIT 50
  `).all(MAX_ATTEMPTS, `-${STALE_CLAIM_MINUTES} minutes`, MAX_ATTEMPTS, `-${STALE_CLAIM_MINUTES} minutes`);

  let sent = 0;
  let failed = 0;
  for (const reminder of pending) {
    const result = await dispatchReminder(reminder.id, { now, emailSender });
    if (result.sent) sent += 1;
    if (result.failed) failed += 1;
  }
  return { queued, sent, failed, disabled: false };
}

export function startCustomerPaymentEmailReminderScheduler() {
  if (!areCustomerPaymentEmailRemindersEnabled()) return null;
  const runSweep = () => {
    syncCustomerPaymentEmailReminders().catch((error) => {
      logServerError('customer_payment_reminder_sweep_failed', error);
    });
  };
  runSweep();
  const timer = setInterval(runSweep, 5 * 60 * 1000);
  timer.unref?.();
  return timer;
}
