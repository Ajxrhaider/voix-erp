/**
 * payment Reminders
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import db from '../db.js';
import { getBusinessDateIso } from '../utils/businessDate.js';

export const CUSTOMER_FINANCIAL_NOTIFICATION_ROLES = Object.freeze([
  'Customer Service', 'Accounting', 'Admin', 'Management', 'GM', 'Dev'
]);

const CUSTOMER_FINANCIAL_NOTIFICATION_ROLE_SET = new Set(CUSTOMER_FINANCIAL_NOTIFICATION_ROLES);
const REMINDER_ROLES = new Set(['Customer Service', 'Accounting', 'Management', 'GM', 'Dev']);

function normalizeRoles(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function canViewCustomerPaymentNotifications(value) {
  return normalizeRoles(value).some((role) => CUSTOMER_FINANCIAL_NOTIFICATION_ROLE_SET.has(role));
}

export function getPaymentReminderDays() {
  const configured = Number.parseInt(process.env.PAYMENT_DUE_NOTICE_DAYS || '7', 10);
  return Number.isFinite(configured) ? Math.min(Math.max(configured, 1), 60) : 7;
}

function toUtcDate(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function syncUpcomingPaymentNotifications(io, now = new Date()) {
  const todayIso = getBusinessDateIso(now);
  const todayUtc = toUtcDate(todayIso);
  if (!todayUtc) return 0;
  const lastNoticeDate = new Date(todayUtc);
  lastNoticeDate.setUTCDate(lastNoticeDate.getUTCDate() + getPaymentReminderDays());
  const lastNoticeIso = lastNoticeDate.toISOString().slice(0, 10);

  const recipients = db.prepare('SELECT id, roles FROM users WHERE is_active = 1').all()
    .filter((staff) => normalizeRoles(staff.roles).some((role) => REMINDER_ROLES.has(role)));

  const dueCustomers = db.prepare(`
    SELECT id, name, voix_no, next_due_date
    FROM customers
    WHERE next_due_date IS NOT NULL
      AND trim(next_due_date) <> ''
      AND date(next_due_date) <= date(?)
      AND lower(trim(coalesce(status, ''))) = 'active'
    ORDER BY date(next_due_date) ASC
  `).all(lastNoticeIso);

  const insertNotification = db.prepare(`
    INSERT OR IGNORE INTO notifications
      (user_id, dedupe_key, reference_id, title, message, type, is_read)
    VALUES (?, ?, ?, ?, ?, 'Payment Due', 0)
  `);
  const updateUnreadReminder = db.prepare(`
    UPDATE notifications SET title = ?, message = ?
    WHERE user_id = ? AND dedupe_key = ? AND type = 'Payment Due' AND is_read = 0
      AND (title IS NOT ? OR message IS NOT ?)
  `);
  const selectUnreadReminders = db.prepare(`
    SELECT id, user_id, reference_id, dedupe_key
    FROM notifications
    WHERE type = 'Payment Due' AND is_read = 0 AND dedupe_key LIKE 'payment-due:%'
  `);
  const deleteUnreadReminder = db.prepare(`
    DELETE FROM notifications WHERE id = ? AND is_read = 0
  `);

  const currentDueDates = new Map();
  const activeRecipientIds = new Set(recipients.map((recipient) => recipient.id));
  let inserted = 0;
  let updated = 0;
  let removedStale = 0;
  const reconcileReminders = db.transaction(() => {
    for (const customer of dueCustomers) {
      const dueDate = toUtcDate(customer.next_due_date);
      if (!dueDate) continue;
      const dueDateText = String(customer.next_due_date).slice(0, 10);
      currentDueDates.set(customer.id, dueDateText);

      const daysUntilDue = Math.round((dueDate.getTime() - todayUtc.getTime()) / 86400000);
      const dueText = daysUntilDue < 0
        ? `overdue by ${Math.abs(daysUntilDue)} day${Math.abs(daysUntilDue) === 1 ? '' : 's'}`
        : daysUntilDue === 0
          ? 'due today'
          : `due in ${daysUntilDue} day${daysUntilDue === 1 ? '' : 's'}`;
      const title = daysUntilDue < 0 ? 'Subscription payment overdue' : 'Subscription payment due soon';
      const account = customer.voix_no ? ` (${customer.voix_no})` : '';
      const message = `${customer.name}${account} is ${dueText}. Next due date: ${dueDateText}.`;

      for (const recipient of recipients) {
        const dedupeKey = `payment-due:${customer.id}:${dueDateText}:${recipient.id}`;
        const result = insertNotification.run(recipient.id, dedupeKey, customer.id, title, message);
        inserted += result.changes;
        // Keep unread alerts accurate as the due date approaches or passes,
        // while preserving already-read notifications as historical records.
        if (!result.changes) {
          updated += updateUnreadReminder.run(title, message, recipient.id, dedupeKey, title, message).changes;
        }
      }
    }

    // A subscription can be paid, rescheduled, deactivated, or have its
    // reminder role removed after an alert was created. Reconcile unread
    // reminders against the current due window so the feed never advertises
    // an obsolete date or exposes an old reminder to a newly ineligible user.
    for (const notification of selectUnreadReminders.all()) {
      const dueDate = currentDueDates.get(notification.reference_id);
      const expectedKey = dueDate && activeRecipientIds.has(notification.user_id)
        ? `payment-due:${notification.reference_id}:${dueDate}:${notification.user_id}`
        : '';
      if (notification.dedupe_key !== expectedKey) {
        removedStale += deleteUnreadReminder.run(notification.id).changes;
      }
    }
  });

  reconcileReminders();
  if (inserted > 0 || updated > 0 || removedStale > 0) io?.emit('erp-data-changed');
  return inserted;
}

/**
 * Format a payment amount the way every screen and document spells it.
 *
 * The notification used to build `₦12,500` inline. The naira sign is missing
 * from some Windows/mobile fonts (it renders as a blank box) and the same rule
 * that moved every screen to `NGN` — the ISO code — applies to a message a
 * finance user reads in the notification feed. Two decimals also matter here:
 * a payment is money, and `12,500` reads like an estimate next to `NGN 12,500.00`
 * on the ledger.
 */
export function formatPaymentNoticeAmount(amount) {
  // A caller may hand over a string that still carries thousands separators
  // ("12,500"); Number() would turn that into NaN and print NGN 0.00 for a
  // real payment, so strip separators before parsing.
  const numeric = typeof amount === 'string' ? Number(amount.replace(/[\s,]/g, '')) : Number(amount);
  const safe = Number.isFinite(numeric) ? numeric : 0;
  return `NGN ${safe.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function notifyPaymentReceived({ customer, amount, invoiceNumber }, io) {
  const recipients = db.prepare('SELECT id, roles FROM users WHERE is_active = 1').all()
    .filter((staff) => canViewCustomerPaymentNotifications(staff.roles));
  const message = `${formatPaymentNoticeAmount(amount)} payment recorded for ${customer.name}${customer.voix_no ? ` (${customer.voix_no})` : ''}.`;
  const insertNotification = db.prepare(`
    INSERT OR IGNORE INTO notifications
      (user_id, dedupe_key, reference_id, title, message, type, is_read)
    VALUES (?, ?, ?, 'Subscription payment received', ?, 'Payment', 0)
  `);
  const insertForAll = db.transaction(() => {
    for (const recipient of recipients) {
      insertNotification.run(
        recipient.id,
        `payment-received:${invoiceNumber}:${recipient.id}`,
        customer.id,
        message
      );
    }
  });
  insertForAll();
  io?.emit('erp-data-changed');
}

export function startPaymentReminderScheduler(io) {
  const runSweep = () => {
    try {
      syncUpcomingPaymentNotifications(io);
    } catch (error) {
      logServerError('payment_reminder_sweep_failed', error);
    }
  };

  // Run on boot and regularly, with an API-triggered sweep as a fallback when
  // a free hosting instance has been sleeping.
  runSweep();
  const timer = setInterval(runSweep, 6 * 60 * 60 * 1000);
  timer.unref?.();
  return timer;
}
