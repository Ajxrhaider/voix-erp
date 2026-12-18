/**
 * Operating brief route
 *
 * Builds the one-page operating brief an executive asks for: the same numbers
 * shown in the dashboard's executive snapshot — open items, gross revenue and
 * pipeline value — plus a watch list of what is waiting on a person. The PDF is
 * read-only: generating it must never move money, change a status or
 * acknowledge a payment it cannot see.
 *
 * The counts are computed server-side from the same tables the dashboard reads,
 * so the brief always reflects what the database says on the day it is
 * generated. Terminal statuses are matched case-insensitively, the same way the
 * dashboard's pending-work strip does, because the data arrives from imports
 * and seed scripts that disagree on casing.
 */
import express from 'express';
import db from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { logServerError } from '../utils/safeLogger.js';
import { getBusinessDateIso } from '../utils/businessDate.js';
import { generateOperatingBriefPdf } from '../services/briefPdf.js';

const router = express.Router();

// The executive snapshot on the dashboard is for these roles; the brief is the
// same audience, so a role that can see the numbers on screen can print them.
const CAN_VIEW_BRIEF = ['GM', 'Management', 'HR', 'Accounting', 'Sales'];

const CLOSED_TICKET_STATUSES = ['closed', 'resolved', 'converted to work order', 'cancelled', 'canceled'];
const TERMINAL_WORK_ORDER_STATUSES = ['fulfilled', 'closed', 'completed', 'cancelled', 'canceled'];
const TERMINAL_DEPLOYMENT_STATUSES = ['completed', 'cancelled', 'canceled'];
const TERMINAL_REQUISITION_STAGES = ['completed', 'rejected'];

function countOpenTickets() {
  const placeholders = CLOSED_TICKET_STATUSES.map(() => '?').join(',');
  return db.prepare(`
    SELECT count(*) AS count FROM tickets
    WHERE lower(trim(status)) NOT IN (${placeholders})
  `).get(...CLOSED_TICKET_STATUSES).count;
}

function countActiveWorkOrders() {
  const placeholders = TERMINAL_WORK_ORDER_STATUSES.map(() => '?').join(',');
  return db.prepare(`
    SELECT count(*) AS count FROM work_orders
    WHERE lower(trim(status)) NOT IN (${placeholders})
  `).get(...TERMINAL_WORK_ORDER_STATUSES).count;
}

function countPendingDeployments() {
  const placeholders = TERMINAL_DEPLOYMENT_STATUSES.map(() => '?').join(',');
  return db.prepare(`
    SELECT count(*) AS count FROM deployments
    WHERE lower(trim(status)) NOT IN (${placeholders})
  `).get(...TERMINAL_DEPLOYMENT_STATUSES).count;
}

function countPendingRequisitions() {
  const placeholders = TERMINAL_REQUISITION_STAGES.map(() => '?').join(',');
  return db.prepare(`
    SELECT count(*) AS count FROM requisitions
    WHERE lower(trim(approval_stage)) NOT IN (${placeholders})
  `).get(...TERMINAL_REQUISITION_STAGES).count;
}

function countActiveSubscribers() {
  return db.prepare(`
    SELECT count(*) AS count FROM customers WHERE lower(trim(status)) = 'active'
  `).get().count;
}

/** Gross income recorded across the whole ledger, in naira. */
function grossIncome() {
  const row = db.prepare(`
    SELECT coalesce(sum(gross_amount), 0) AS total
    FROM accounting_ledger
    WHERE type = 'Income'
  `).get();
  return Number(row?.total || 0);
}

/** Open pipeline value (lead through negotiation stages, not Won/Lost). */
function pipelineValue() {
  const row = db.prepare(`
    SELECT coalesce(sum(amount), 0) AS total
    FROM sales_pipeline
    WHERE stage NOT IN ('Closing/Won', 'Lost')
  `).get();
  return Number(row?.total || 0);
}

function naira(amount) {
  return Number.isFinite(amount) ? amount.toLocaleString('en-NG', { maximumFractionDigits: 0 }) : '0';
}

function watchItems() {
  const tickets = db.prepare(`
    SELECT id, title, priority, status, date_received
    FROM tickets
    WHERE lower(trim(status)) NOT IN (${CLOSED_TICKET_STATUSES.map(() => '?').join(',')})
    ORDER BY COALESCE(created_at, '') DESC
    LIMIT 5
  `).all(...CLOSED_TICKET_STATUSES);
  const workOrders = db.prepare(`
    SELECT id, objective, status, location
    FROM work_orders
    WHERE lower(trim(status)) NOT IN (${TERMINAL_WORK_ORDER_STATUSES.map(() => '?').join(',')})
    ORDER BY COALESCE(created_at, '') DESC
    LIMIT 3
  `).all(...TERMINAL_WORK_ORDER_STATUSES);

  const items = tickets.map((ticket) => ({
    label: `${ticket.id} — ${ticket.title || 'Untitled ticket'}`,
    value: ticket.priority || 'Medium',
    meta: `${ticket.status || 'Open'}${ticket.date_received ? ` · received ${ticket.date_received}` : ''}`
  }));
  for (const workOrder of workOrders) {
    items.push({
      label: `${workOrder.id} — ${workOrder.objective}`,
      value: workOrder.status || 'Assigned',
      meta: workOrder.location ? `Location ${workOrder.location}` : null
    });
  }
  return items.slice(0, 8);
}

router.get('/brief.pdf', authenticateToken, requireRoles(CAN_VIEW_BRIEF), async (req, res) => {
  try {
    const businessDate = getBusinessDateIso();

    const metrics = [
      { title: 'Open service tickets', value: String(countOpenTickets()), detail: 'Awaiting resolution' },
      { title: 'Work orders in progress', value: String(countActiveWorkOrders()), detail: 'Assigned or on site' },
      { title: 'Installations pending', value: String(countPendingDeployments()), detail: 'Not yet completed' },
      { title: 'Requisitions awaiting action', value: String(countPendingRequisitions()), detail: 'Not approved, issued or rejected' },
      { title: 'Active subscribers', value: String(countActiveSubscribers()), detail: 'Current customer accounts' },
      { title: 'Gross revenue', value: `NGN ${naira(grossIncome())}`, detail: 'Recorded income' },
      { title: 'Sales pipeline', value: `NGN ${naira(pipelineValue())}`, detail: 'Open deal value' }
    ];

    const pdf = await generateOperatingBriefPdf({
      businessDate,
      generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' ') + 'Z',
      operator: String(req.user?.fullname || req.user?.name || '').trim() || 'Executive review',
      metrics,
      watch: watchItems(),
      watchTitle: 'WHAT NEEDS A PERSON'
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="operating-brief-${businessDate}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send(pdf);
  } catch (error) {
    logServerError('operating_brief_generation_failed', error, req);
    return res.status(500).json({ message: 'The operating brief could not be generated.' });
  }
});

export default router;
