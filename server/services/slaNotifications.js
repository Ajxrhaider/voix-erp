/**
 * SLA breach notifications
 *
 * A service-level breach is only useful if somebody is told about it while the
 * customer is still angry. This service watches the same tickets the Service
 * Levels page shows and writes one notification per (ticket, state) into the
 * existing notification centre, so a breach appears in the header bell without a
 * new delivery channel.
 *
 * Design notes:
 * - It is idempotent. The `dedupe_key` includes the ticket id and the state, so
 *   refreshing the page, logging in twice, or two operators clicking at the same
 *   moment can only ever create one unread alert.
 * - It is quiet when the work is done. Once a ticket is resolved or closed the
 *   unread alert is withdrawn, because "TKT-1 has breached" is wrong the moment
 *   service is restored.
 * - It never throws into a request. Send failures are logged and swallowed: a
 *   missing reminder must not fail a login or a save.
 */
import db from '../db.js';
import { logServerError } from '../utils/safeLogger.js';
import { evaluateTicketSla, formatSlaDuration } from '../../shared/sla.js';

/** Roles that are told about breaches: the desk, the field leads and oversight. */
export const SLA_NOTIFICATION_ROLES = Object.freeze([
  'Customer Service', 'NOC', 'HOD NOC', 'HOD Fiber', 'Management', 'GM', 'Dev'
]);

const ROLE_SET = new Set(SLA_NOTIFICATION_ROLES);
const OPEN_STATUSES = new Set(['open', 'escalated', 'on hold', 'in progress']);

/** `240` -> "4 hours", for the words inside a notification. */
function formatMinutes(minutes) {
  return formatSlaDuration(minutes).replace(/^(\d+)h$/, '$1 hours').replace(/^(\d+)m$/, '$1 minutes');
}

function normalizeRoles(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Create/withdraw SLA alerts for the tickets opened in the last `days` days.
 * Returns `{ created, withdrawn }` so the caller (and its tests) can assert on
 * what actually changed rather than on a side effect.
 */
export function syncSlaNotifications(io, { now = Date.now(), days = 60 } = {}) {
  try {
    const recipients = db.prepare('SELECT id, roles FROM users WHERE is_active = 1').all()
      .filter((staff) => normalizeRoles(staff.roles).some((role) => ROLE_SET.has(role)));
    if (recipients.length === 0) return { created: 0, withdrawn: 0 };

    const windowStart = new Date(now - Math.max(1, days) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const tickets = db.prepare(`
      SELECT id, customer_name, title, priority, status, date_received, created_at,
        assigned_to, resolution_datetime
      FROM tickets
      WHERE date(coalesce(date_received, created_at)) >= date(?)
      LIMIT 2000
    `).all(windowStart);

    const insertNotification = db.prepare(`
      INSERT OR IGNORE INTO notifications
        (user_id, dedupe_key, reference_id, title, message, type, is_read)
      VALUES (?, ?, ?, ?, ?, 'SLA', 0)
    `);
    const withdrawNotification = db.prepare(`
      DELETE FROM notifications
      WHERE type = 'SLA' AND is_read = 0 AND dedupe_key = ? AND user_id = ?
    `);
    // Any unread SLA alert for a ticket that should no longer shout at us.
    const listOpenAlerts = db.prepare(`
      SELECT id, user_id, reference_id, dedupe_key FROM notifications
      WHERE type = 'SLA' AND is_read = 0 AND dedupe_key LIKE 'sla:%'
    `);

    let created = 0;
    let withdrawn = 0;
    const stillAlerting = new Set();

    const apply = db.transaction(() => {
      for (const ticket of tickets) {
        const sla = evaluateTicketSla(ticket, { now });
        const status = String(ticket.status || '').trim().toLowerCase();
        const open = OPEN_STATUSES.has(status);
        if (!sla || !open) continue;
        // A blown first-response promise is just as urgent as a blown window: the
        // customer has been waiting without an answer, and the ticket may still be
        // comfortably inside its restoration target.
        const breached = sla.state === 'breached';
        const atRisk = sla.state === 'at_risk' || sla.response_state === 'breached';
        if (!breached && !atRisk) continue;
        const state = breached ? 'breached' : 'at_risk';

        const minutes = sla.state === 'breached'
          ? Math.abs(sla.remaining_minutes)
          : sla.remaining_minutes;
        const title = state === 'breached'
          ? `SLA breached: ${ticket.id}`
          : `SLA at risk: ${ticket.id}`;
        const message = state === 'breached'
          ? `${ticket.customer_name || 'Customer'} (${ticket.priority}) has been ${minutes} minutes over its ${sla.policy.label} commitment. ${ticket.assigned_to ? `Owner: ${ticket.assigned_to}.` : 'No owner assigned.'}`
          : sla.response_state === 'breached'
            ? `${ticket.customer_name || 'Customer'} (${ticket.priority}) has had no first response inside ${formatMinutes(sla.policy.responseMinutes)}, and ${minutes} business minutes remain of its ${sla.policy.label} commitment. ${ticket.assigned_to ? `Owner: ${ticket.assigned_to}.` : 'No owner assigned.'}`
            : `${ticket.customer_name || 'Customer'} (${ticket.priority}) has ${minutes} business minutes left of its ${sla.policy.label} commitment. ${ticket.assigned_to ? `Owner: ${ticket.assigned_to}.` : 'No owner assigned.'}`;

        for (const recipient of recipients) {
          const key = `sla:${ticket.id}:${state}:${recipient.id}`;
          stillAlerting.add(key);
          created += insertNotification.run(recipient.id, key, ticket.id, title, message).changes;
        }
      }

      // Withdraw alerts that no longer describe reality (resolved, closed, or no
      // longer in the window) so the bell only ever lists live problems.
      for (const alert of listOpenAlerts.all()) {
        if (!stillAlerting.has(alert.dedupe_key)) {
          withdrawn += withdrawNotification.run(alert.dedupe_key, alert.user_id).changes;
        }
      }
    });

    apply();
    if (created > 0 || withdrawn > 0) io?.emit('erp-data-changed');
    return { created, withdrawn };
  } catch (error) {
    logServerError('sla_notifications_could_not_be_synced', error, null);
    return { created: 0, withdrawn: 0 };
  }
}
