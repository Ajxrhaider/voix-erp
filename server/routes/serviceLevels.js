/**
 * serviceLevels
 *
 * Service-level agreement (SLA) reporting API, mounted under /api/sla.
 *
 * The arithmetic lives in `shared/sla.js` so the browser countdown and this
 * breach report are computed by the same code. This module only decides who may
 * read, which tickets to load, and how to shape the answer.
 *
 * Reads are role-scoped: the same roles that can open the query board, plus HR
 * and management, who report on support performance without touching tickets.
 */
import express from 'express';
import db from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { logServerError } from '../utils/safeLogger.js';
import { evaluateTicketSla, DEFAULT_SLA_POLICY, summariseSla } from '../../shared/sla.js';

const router = express.Router();

const CAN_VIEW_SLA = [
  'Customer Service', 'NOC', 'HOD NOC', 'HOD Fiber', 'Management', 'GM', 'HR', 'Dev'
];

/**
 * Load the tickets that could possibly matter to the SLA report.
 *
 * Only the columns the clock needs are selected, and the caller may narrow the
 * window with `days` (default: everything from the last 90 business days) so a
 * million-row ledger never has to be walked for a support dashboard.
 */
function loadSlaTickets({ days = 90, includeClosed = true } = {}) {
  const windowStart = new Date(Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const filters = [`date(coalesce(date_received, created_at)) >= date(?)`];
  if (!includeClosed) filters.push(`lower(trim(coalesce(status, ''))) NOT IN ('closed', 'resolved', 'cancelled', 'canceled')`);
  return db.prepare(`
    SELECT id, external_ref, customer_name, title, category, priority, status,
      date_received, created_at, assigned_to, resolution_datetime, mttr, location
    FROM tickets
    WHERE ${filters.join(' AND ')}
    ORDER BY date(coalesce(date_received, created_at)) DESC, id DESC
    LIMIT 5000
  `).all(windowStart);
}

/**
 * GET /api/sla/summary
 *
 * Everything the Service Levels page needs in one round trip: the evaluated
 * tickets (each carrying its own `sla` object), the rolled-up counters, and the
 * policy table so the UI can print the commitment it is measuring against.
 */
router.get('/summary', authenticateToken, requireRoles(CAN_VIEW_SLA), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const requestedDays = Number.parseInt(req.query.days, 10);
    const days = Number.isFinite(requestedDays) ? Math.min(Math.max(requestedDays, 1), 365) : 90;
    const includeClosed = String(req.query.includeClosed ?? 'true') !== 'false';
    const tickets = loadSlaTickets({ days, includeClosed });
    const now = Date.now();

    // One evaluation per ticket; the same object is reused for the roll-up and
    // the drill-down list so the table and the counters cannot disagree.
    const evaluated = tickets.map((ticket) => ({ ...ticket, sla: evaluateTicketSla(ticket, { now }) }));
    const summary = summariseSla(evaluated);

    // Priority buckets in policy order, so the page renders a stable table even
    // when a priority has no tickets this period.
    const byPriority = DEFAULT_SLA_POLICY.map((policy) => ({
      ...policy,
      ...(summary.by_priority[policy.priority] || { total: 0, breached: 0, at_risk: 0, met: 0 })
    }));

    res.json({
      generated_at: new Date(now).toISOString(),
      window_days: days,
      include_closed: includeClosed,
      policy: DEFAULT_SLA_POLICY,
      summary: { ...summary, by_priority: undefined },
      by_priority: byPriority,
      tickets: evaluated
    });
  } catch (error) {
    logServerError('sla_summary_could_not_be_built', error, req);
    res.status(500).json({ message: 'The service-level report could not be built.' });
  }
});

export default router;
