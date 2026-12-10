/**
 * customer Downtime
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import db from '../db.js';

export const FULL_DOWNTIME_DAY_SECONDS = 24 * 60 * 60;

export function normalizeIsoDateTime(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export function getElapsedSeconds(startValue, endValue) {
  const start = Date.parse(String(startValue || ''));
  const end = Date.parse(String(endValue || ''));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return Math.floor((end - start) / 1000);
}

function addDays(isoDate, days) {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match || !Number.isInteger(days) || days <= 0) return isoDate || null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.toISOString().slice(0, 10) !== isoDate) return null;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function validIsoDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.toISOString().slice(0, 10) === value ? value : null;
}

function unionDurationSeconds(rows) {
  const intervals = rows.map((row) => ({
    start: Date.parse(row.outage_start_at),
    end: Date.parse(row.outage_restored_at)
  })).filter((interval) => Number.isFinite(interval.start)
    && Number.isFinite(interval.end) && interval.end > interval.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);

  if (intervals.length === 0) return 0;
  let totalMilliseconds = 0;
  let currentStart = intervals[0].start;
  let currentEnd = intervals[0].end;
  for (const interval of intervals.slice(1)) {
    if (interval.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, interval.end);
    } else {
      totalMilliseconds += currentEnd - currentStart;
      currentStart = interval.start;
      currentEnd = interval.end;
    }
  }
  totalMilliseconds += currentEnd - currentStart;
  return Math.floor(totalMilliseconds / 1000);
}

function getSubscriptionPeriod(customerId, outageStartAt) {
  const outageDate = String(outageStartAt).slice(0, 10);
  const payment = db.prepare(`
    SELECT id, entry_date, next_due_date
    FROM accounting_ledger
    WHERE customer_id = ? AND type = 'Income'
      AND duration_months > 0 AND next_due_date IS NOT NULL
      AND date(entry_date) <= date(?)
    ORDER BY date(entry_date) DESC, id DESC
    LIMIT 1
  `).get(customerId, outageDate);

  if (payment) {
    return {
      key: `payment:${payment.id}`,
      startDate: validIsoDate(String(payment.entry_date || '').slice(0, 10)),
      dueDate: validIsoDate(String(payment.next_due_date || '').slice(0, 10))
    };
  }

  const customer = db.prepare('SELECT last_payment_date, next_due_date FROM customers WHERE id = ?').get(customerId);
  const startDate = validIsoDate(String(customer?.last_payment_date || '').slice(0, 10));
  const dueDate = validIsoDate(String(customer?.next_due_date || '').slice(0, 10));
  return {
    key: `legacy:${startDate || 'untracked'}`,
    startDate,
    dueDate
  };
}

export function recordClosedTicketDowntime(ticketId) {
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
  if (!ticket || !ticket.is_full_outage || !['closed', 'resolved'].includes(String(ticket.status || '').toLowerCase())) {
    return { recorded: 0 };
  }
  const outageStartAt = normalizeIsoDateTime(ticket.outage_start_at);
  const outageRestoredAt = normalizeIsoDateTime(ticket.outage_restored_at);
  const downtimeSeconds = getElapsedSeconds(outageStartAt, outageRestoredAt);
  if (downtimeSeconds === null) throw new Error('The full-outage start and restoration times are invalid.');

  const customers = db.prepare(`
    SELECT customers.id
    FROM ticket_customer_links AS links
    JOIN customers ON customers.id = links.customer_id
    WHERE links.ticket_id = ?
    ORDER BY customers.id
  `).all(ticketId);
  const upsert = db.prepare(`
    INSERT INTO customer_downtime_records (
      ticket_id, customer_id, subscription_period_key, subscription_start_date, subscription_due_date,
      outage_start_at, outage_restored_at, downtime_seconds
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(ticket_id, customer_id) DO UPDATE SET
      subscription_period_key = excluded.subscription_period_key,
      subscription_start_date = excluded.subscription_start_date,
      subscription_due_date = excluded.subscription_due_date,
      outage_start_at = excluded.outage_start_at,
      outage_restored_at = excluded.outage_restored_at,
      downtime_seconds = excluded.downtime_seconds
    WHERE customer_downtime_records.credit_applied_at IS NULL
  `);
  let recorded = 0;
  for (const customer of customers) {
    const period = getSubscriptionPeriod(customer.id, outageStartAt);
    recorded += upsert.run(
      ticketId,
      customer.id,
      period.key,
      period.startDate,
      period.dueDate,
      outageStartAt,
      outageRestoredAt,
      downtimeSeconds
    ).changes;
  }
  return { recorded, affectedCustomers: customers.length, downtimeSeconds };
}

export function getTicketDowntimeStats(ticket) {
  const downtimeSeconds = ticket?.is_full_outage
    ? getElapsedSeconds(ticket.outage_start_at, ticket.outage_restored_at)
    : null;
  const records = db.prepare(`
    SELECT count(*) AS total,
      coalesce(sum(CASE WHEN credit_applied_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS applied,
      coalesce(sum(credited_days), 0) AS credited_days
    FROM customer_downtime_records
    WHERE ticket_id = ?
  `).get(ticket?.id || '');
  return {
    downtime_seconds: downtimeSeconds,
    full_downtime_days: downtimeSeconds === null ? 0 : Math.floor(downtimeSeconds / FULL_DOWNTIME_DAY_SECONDS),
    downtime_record_count: records.total,
    downtime_credit_applied_count: records.applied,
    downtime_days_credited: records.credited_days
  };
}

function getTicketRecords(ticketId) {
  return db.prepare(`
    SELECT downtime.*, customers.name AS customer_name, customers.voix_no,
      customers.next_due_date AS current_next_due_date
    FROM customer_downtime_records AS downtime
    JOIN customers ON customers.id = downtime.customer_id
    WHERE downtime.ticket_id = ?
    ORDER BY customers.name COLLATE NOCASE, customers.id
  `).all(ticketId);
}

function calculateCustomerCredit(record, customer) {
  const periodRecords = db.prepare(`
    SELECT * FROM customer_downtime_records
    WHERE customer_id = ? AND subscription_period_key = ?
    ORDER BY outage_start_at, outage_restored_at, ticket_id
  `).all(record.customer_id, record.subscription_period_key);
  const totalSeconds = unionDurationSeconds(periodRecords);
  const eligibleDays = Math.floor(totalSeconds / FULL_DOWNTIME_DAY_SECONDS);
  const daysAlreadyCredited = periodRecords.reduce((total, item) => total + Number(item.credited_days || 0), 0);
  const daysAvailable = Math.max(0, eligibleDays - daysAlreadyCredited);
  const dueDateBefore = validIsoDate(String(customer.next_due_date || '').slice(0, 10));
  let dueDateAfter = dueDateBefore;
  let daysToAdd = 0;
  let notExtendableReason = null;

  if (!dueDateBefore) {
    notExtendableReason = 'No valid next due date is recorded for this customer.';
  } else if (daysAvailable > 0) {
    dueDateAfter = addDays(dueDateBefore, daysAvailable);
    if (!dueDateAfter) {
      dueDateAfter = dueDateBefore;
      notExtendableReason = 'The next due date could not be extended. Verify the customer billing date.';
    } else {
      daysToAdd = daysAvailable;
    }
  }

  return {
    customer_id: customer.id,
    customer_name: customer.name,
    voix_no: customer.voix_no,
    subscription_period_key: record.subscription_period_key,
    subscription_start_date: record.subscription_start_date,
    subscription_due_date: record.subscription_due_date,
    total_downtime_seconds: totalSeconds,
    full_downtime_days: eligibleDays,
    days_already_credited: daysAlreadyCredited,
    days_available: daysAvailable,
    days_to_add: daysToAdd,
    due_date_before: dueDateBefore,
    due_date_after: dueDateAfter,
    incident_count: periodRecords.length,
    already_applied: Boolean(record.credit_applied_at),
    not_extendable_reason: notExtendableReason
  };
}

function getCreditableTicket(ticketId) {
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
  if (!ticket) return { notFound: true };
  if (!ticket.is_full_outage || !['closed', 'resolved'].includes(String(ticket.status || '').toLowerCase())) {
    return { invalid: true, message: 'Only a closed or resolved full-outage ticket can be applied.' };
  }
  const records = getTicketRecords(ticketId);
  if (records.length === 0) return { invalid: true, message: 'This outage has no linked customer profiles to update.' };
  return { ticket, records };
}

export function previewTicketDowntimeCredits(ticketId) {
  const buildPreview = db.transaction(() => {
    const state = getCreditableTicket(ticketId);
    if (state.notFound || state.invalid) return state;
    const { ticket, records } = state;
    const customers = records.map((record) => calculateCustomerCredit(record, {
      id: record.customer_id,
      name: record.customer_name,
      voix_no: record.voix_no,
      next_due_date: record.current_next_due_date
    }));
    const alreadyApplied = records.every((record) => record.credit_applied_at);
    const canApply = customers.every((customer) => !(customer.days_available > 0
      && customer.days_to_add === 0 && customer.not_extendable_reason));
    return {
      alreadyApplied,
      canApply,
      processedCustomers: records.length,
      extendedCustomers: customers.filter((customer) => customer.days_to_add > 0).length,
      totalDaysAdded: customers.reduce((total, customer) => total + customer.days_to_add, 0),
      ticket: {
        id: ticket.id,
        external_ref: ticket.external_ref,
        title: ticket.title,
        status: ticket.status,
        outage_start_at: ticket.outage_start_at,
        outage_restored_at: ticket.outage_restored_at,
        downtime_seconds: getElapsedSeconds(ticket.outage_start_at, ticket.outage_restored_at),
        full_downtime_days: getTicketDowntimeStats(ticket).full_downtime_days
      },
      customers
    };
  });
  return buildPreview();
}

export function applyTicketDowntimeCredits(ticketId, appliedBy, appliedByUserId = null) {
  const applyCredits = db.transaction(() => {
    const state = getCreditableTicket(ticketId);
    if (state.notFound || state.invalid) return state;
    const { records } = state;
    if (records.every((record) => record.credit_applied_at)) {
      return {
        alreadyApplied: true,
        processedCustomers: records.length,
        extendedCustomers: 0,
        totalDaysAdded: 0
      };
    }

    const pending = records.filter((record) => !record.credit_applied_at);
    const calculated = pending.map((record) => {
      const customer = db.prepare('SELECT id, name, voix_no, next_due_date FROM customers WHERE id = ?').get(record.customer_id);
      return { record, customer, credit: customer ? calculateCustomerCredit(record, customer) : null };
    });
    const missingDueDateCredit = calculated.find(({ credit }) => credit?.days_available > 0 && credit.days_to_add === 0);
    if (missingDueDateCredit) {
      return {
        invalid: true,
        message: 'One or more affected customers need a valid next due date before this bulk extension can be applied.'
      };
    }

    const updateCustomerDueDate = db.prepare(`
      UPDATE customers SET next_due_date = ?, updated_by_user_id = ?, updated_by_label = ? WHERE id = ?
    `);
    const markPeriodReviewed = db.prepare(`
      UPDATE customer_downtime_records
      SET credit_applied_at = coalesce(credit_applied_at, CURRENT_TIMESTAMP),
          credit_applied_by = coalesce(credit_applied_by, ?)
      WHERE customer_id = ? AND subscription_period_key = ?
    `);
    const updateCurrentRecord = db.prepare(`
      UPDATE customer_downtime_records
      SET credited_days = credited_days + ?, due_date_before = ?, due_date_after = ?
      WHERE id = ?
    `);
    const updated = [];

    for (const { record, customer, credit } of calculated) {
      if (!customer || !credit) continue;
      if (credit.days_to_add > 0) updateCustomerDueDate.run(credit.due_date_after, appliedByUserId, appliedBy || 'System', customer.id);
      updateCurrentRecord.run(credit.days_to_add, credit.due_date_before, credit.due_date_after, record.id);
      markPeriodReviewed.run(String(appliedBy || 'System'), record.customer_id, record.subscription_period_key);
      updated.push({
        ...credit,
        days_added: credit.days_to_add
      });
    }

    return {
      alreadyApplied: false,
      processedCustomers: updated.length,
      extendedCustomers: updated.filter((item) => item.days_added > 0).length,
      totalDaysAdded: updated.reduce((total, item) => total + item.days_added, 0),
      customers: updated
    };
  });

  return applyCredits();
}

export function getCustomerDowntimeHistory(customerId) {
  const records = db.prepare(`
    SELECT downtime.id, downtime.ticket_id, downtime.subscription_period_key,
      downtime.subscription_start_date, downtime.subscription_due_date,
      downtime.outage_start_at, downtime.outage_restored_at, downtime.downtime_seconds,
      downtime.credited_days, downtime.due_date_before, downtime.due_date_after,
      downtime.credit_applied_at, downtime.credit_applied_by,
      tickets.external_ref, tickets.title AS ticket_title, tickets.status AS ticket_status
    FROM customer_downtime_records AS downtime
    JOIN tickets ON tickets.id = downtime.ticket_id
    WHERE downtime.customer_id = ?
    ORDER BY downtime.outage_start_at DESC, downtime.id DESC
  `).all(customerId);
  const periodMap = new Map();
  for (const record of records) {
    if (!periodMap.has(record.subscription_period_key)) {
      periodMap.set(record.subscription_period_key, {
        subscription_period_key: record.subscription_period_key,
        subscription_start_date: record.subscription_start_date,
        subscription_due_date: record.subscription_due_date,
        intervals: [],
        incidents: 0,
        credited_days: 0,
        reviewed_incidents: 0
      });
    }
    const period = periodMap.get(record.subscription_period_key);
    period.intervals.push(record);
    period.incidents += 1;
    period.credited_days += Number(record.credited_days || 0);
    if (record.credit_applied_at) period.reviewed_incidents += 1;
  }
  const periods = [...periodMap.values()].map((period) => {
    const totalSeconds = unionDurationSeconds(period.intervals);
    return {
      subscription_period_key: period.subscription_period_key,
      subscription_start_date: period.subscription_start_date,
      subscription_due_date: period.subscription_due_date,
      total_downtime_seconds: totalSeconds,
      full_downtime_days: Math.floor(totalSeconds / FULL_DOWNTIME_DAY_SECONDS),
      due_date_extension_days: period.credited_days,
      incident_count: period.incidents,
      reviewed_incident_count: period.reviewed_incidents,
      pending_credit_review_count: period.incidents - period.reviewed_incidents
    };
  }).sort((left, right) => String(right.subscription_start_date || '').localeCompare(String(left.subscription_start_date || '')));

  return { records, periods };
}
