/**
 * Service-level agreements (SLA)
 *
 * Every mature service desk works to a clock, not a feeling: a P1 fibre cut in
 * the capital has to be restored within four hours, a P4 billing question can
 * wait three days. This module is that clock for Voix ERP.
 *
 * It is deliberately pure: given a ticket, the business clock and the policy
 * table it returns the due time, how much of the window has been used, whether
 * the ticket is on track / at risk / breaching, and what the response clock did.
 * The same function runs in the browser (live countdowns) and on the API
 * (breach reporting), so the two can never disagree.
 *
 * Timezone: Voix operates on West Africa Time (UTC+1, no daylight saving). All
 * comparisons are done on epoch milliseconds, and the business date is passed in
 * by the caller so tests are deterministic.
 */

/**
 * Default response and resolution targets, in *business* minutes, by priority.
 *
 * `response` is the first meaningful reply to the customer; `resolution` is the
 * restoration of service. Numbers come from the Voix service commitment the
 * customer-care manual describes (HH = hours, MM = minutes).
 */
export const DEFAULT_SLA_POLICY = [
  { priority: 'Critical', responseMinutes: 30, resolutionMinutes: 240, label: '4 hours' },
  { priority: 'High', responseMinutes: 60, resolutionMinutes: 480, label: '8 hours' },
  { priority: 'Medium', responseMinutes: 120, resolutionMinutes: 1440, label: '24 hours' },
  { priority: 'Low', responseMinutes: 240, resolutionMinutes: 2880, label: '2 days' }
];

/** State thresholds: a ticket is "at risk" once this share of the window is gone. */
export const SLA_AT_RISK_RATIO = 0.75;

/** Working hours used by the business clock, in West Africa Time. */
export const BUSINESS_HOURS = { startHour: 8, endHour: 18, workdays: [1, 2, 3, 4, 5, 6] };

/** Statuses that stop the resolution clock. */
const PAUSED_STATUSES = new Set(['resolved', 'closed', 'cancelled', 'canceled']);
/** Statuses that stop the response clock (somebody answered). */
const RESPONDED_STATUSES = new Set(['escalated', 'on hold', 'in progress', 'resolved', 'closed', 'converted to work order']);

/** Normalise a priority string to a policy entry, defaulting to Medium. */
export function policyForPriority(priority) {
  const key = String(priority || '').trim().toLowerCase();
  return DEFAULT_SLA_POLICY.find((entry) => entry.priority.toLowerCase() === key) || DEFAULT_SLA_POLICY[2];
}

/** Normalise "2026-12-10", "2026-12-10 09:15:00" or ISO to epoch ms (UTC+1). */
export function toSlaTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const raw = String(value).trim();
  // `YYYY-MM-DD` alone is a date, not an instant: treat it as the start of that
  // business day so a date-only legacy row still produces a defensible due time.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return Date.parse(`${raw}T00:00:00+01:00`);
  }
  // SQLite's CURRENT_TIMESTAMP is UTC without a zone marker.
  const normalised = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(normalised) ? normalised : `${normalised}Z`;
  const parsed = Date.parse(withZone);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Add business minutes to an instant, skipping nights and (optionally) Sundays.
 * Exported because the API's breach report and the browser countdown must use
 * the identical clock.
 */
export function addBusinessMinutes(startMs, minutes, hours = BUSINESS_HOURS) {
  const total = Math.max(0, Number(minutes) || 0);
  if (total === 0) return startMs;
  const start = new Date(startMs);
  // Work in UTC+1 (WAT has no DST, so a fixed offset is exact).
  const offsetMs = 60 * 60 * 1000;
  let cursor = new Date(startMs + offsetMs);
  let remaining = total;

  for (let guard = 0; guard < 10_000; guard += 1) {
    const day = cursor.getUTCDay();
    if (!hours.workdays.includes(day)) {
      cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1, hours.startHour, 0, 0, 0));
      continue;
    }
    const hour = cursor.getUTCHours() + cursor.getUTCMinutes() / 60 + cursor.getUTCSeconds() / 3600;
    if (hour < hours.startHour) {
      cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate(), hours.startHour, 0, 0, 0));
      continue;
    }
    if (hour >= hours.endHour) {
      cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1, hours.startHour, 0, 0, 0));
      continue;
    }
    const minutesLeftToday = (hours.endHour - hour) * 60;
    if (remaining <= minutesLeftToday) {
      cursor = new Date(cursor.getTime() + remaining * 60_000);
      remaining = 0;
      break;
    }
    remaining -= minutesLeftToday;
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1, hours.startHour, 0, 0, 0));
  }
  return cursor.getTime() - offsetMs;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WAT_OFFSET_MS = 60 * 60 * 1000;

/** Shift an instant into "office wall clock" milliseconds (WAT, no DST). */
function wallMs(isoMs) {
  return isoMs + WAT_OFFSET_MS;
}

/**
 * Overlap between [startMs, endMs) and working hours *on the start day only*,
 * in minutes. `businessMinutesBetween` walks the days; this function is the
 * per-day building block and is exported for tests.
 *
 * The trick that keeps it simple: shift every instant by the fixed WAT offset
 * and then read it with plain arithmetic. West Africa Time has no daylight
 * saving, so the shifted value is exactly the clock on the office wall and day
 * boundaries become clean multiples of 24 hours.
 */
export function businessMinutesSegment(startMs, endMs, hours = BUSINESS_HOURS) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
  const shiftedStart = wallMs(startMs);
  const startDay = Math.floor(shiftedStart / DAY_MS);
  const dayStartWall = startDay * DAY_MS;
  const dayEndMs = (startDay + 1) * DAY_MS - WAT_OFFSET_MS;
  const clippedEndWall = Math.min(wallMs(endMs), (startDay + 1) * DAY_MS);

  // The weekday belongs to the office calendar, so read it from the WAT wall
  // date (dayStartWall) rather than the raw UTC instant.
  const dayOfWeek = new Date(dayStartWall).getUTCDay();
  if (!hours.workdays.includes(dayOfWeek)) return 0;

  const fromMinute = Math.max((shiftedStart - dayStartWall) / 60_000, hours.startHour * 60);
  const toMinute = Math.min((clippedEndWall - dayStartWall) / 60_000, hours.endHour * 60);
  if (!(toMinute > fromMinute)) return 0;
  // Never count past the real end of the range (the caller may stop mid-day).
  return Math.min(toMinute - fromMinute, (endMs - startMs) / 60_000, (dayEndMs - startMs) / 60_000);
}

/** Business minutes actually elapsed between two instants (clamped at zero). */
export function businessMinutesBetween(startMs, endMs, hours = BUSINESS_HOURS) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
  let total = 0;
  let cursor = startMs;
  // One iteration per calendar day. The guard only exists so a corrupt date
  // (year 275760 and beyond) can never spin forever.
  for (let guard = 0; guard < 4000 && cursor < endMs; guard += 1) {
    total += businessMinutesSegment(cursor, endMs, hours);
    const nextDayStart = (Math.floor(wallMs(cursor) / DAY_MS) + 1) * DAY_MS - WAT_OFFSET_MS;
    cursor = nextDayStart > cursor ? nextDayStart : endMs;
  }
  return Math.round(total * 100) / 100;
}

/** Format a duration in minutes as "3h 20m" / "2d 4h" for the UI. */
export function formatSlaDuration(minutes) {
  const value = Math.max(0, Math.round(Number(minutes) || 0));
  if (value < 60) return `${value}m`;
  if (value < 1440) {
    const hours = Math.floor(value / 60);
    const rest = value % 60;
    return rest ? `${hours}h ${rest}m` : `${hours}h`;
  }
  const days = Math.floor(value / 1440);
  const hours = Math.round((value % 1440) / 60);
  return hours ? `${days}d ${hours}h` : `${days}d`;
}

/**
 * Evaluate one ticket against the SLA clock.
 *
 * Returns `null` when the ticket carries no usable opened date — better to show
 * "no clock" than a fabricated breach.
 */
export function evaluateTicketSla(ticket, { now = Date.now(), policy = null } = {}) {
  const openedMs = toSlaTimestamp(ticket?.date_received || ticket?.created_at);
  if (!openedMs) return null;

  const entry = policy || policyForPriority(ticket?.priority);
  const status = String(ticket?.status || '').trim().toLowerCase();
  const paused = PAUSED_STATUSES.has(status);

  // The resolution clock stops when the ticket is resolved/closed: measure the
  // stored closing instant if there is one, otherwise "now" while it is open.
  const resolvedMs = paused
    ? (toSlaTimestamp(ticket?.resolution_datetime) || now)
    : null;
  const measuredUntil = paused && resolvedMs ? Math.max(openedMs, resolvedMs) : Math.max(openedMs, now);

  const resolutionDueMs = addBusinessMinutes(openedMs, entry.resolutionMinutes);
  const responseDueMs = addBusinessMinutes(openedMs, entry.responseMinutes);
  const responded = RESPONDED_STATUSES.has(status);

  const elapsedMinutes = businessMinutesBetween(openedMs, measuredUntil);
  // Remaining time is signed: negative means the ticket has already overrun its
  // window, which is exactly what the UI prints as "2h 15m over".
  const remainingMinutes = measuredUntil > resolutionDueMs
    ? -businessMinutesBetween(resolutionDueMs, measuredUntil)
    : businessMinutesBetween(measuredUntil, resolutionDueMs);
  const totalWindow = Math.max(1, entry.resolutionMinutes);
  const consumedRatio = Math.min(1.5, elapsedMinutes / totalWindow);

  let state;
  if (paused) {
    state = measuredUntil <= resolutionDueMs ? 'met' : 'breached';
  } else if (measuredUntil > resolutionDueMs) {
    state = 'breached';
  } else if (consumedRatio >= SLA_AT_RISK_RATIO) {
    state = 'at_risk';
  } else {
    state = 'on_track';
  }

  return {
    priority: entry.priority,
    policy: entry,
    opened_at: new Date(openedMs).toISOString(),
    response_due_at: new Date(responseDueMs).toISOString(),
    resolution_due_at: new Date(resolutionDueMs).toISOString(),
    responded,
    response_state: responded
      ? 'met'
      : measuredUntil > responseDueMs ? 'breached' : 'pending',
    elapsed_minutes: Math.round(elapsedMinutes),
    remaining_minutes: Math.round(remainingMinutes),
    consumed_ratio: Math.round(consumedRatio * 1000) / 1000,
    state,
    // A human sentence the page can print without re-deriving the clock.
    summary: paused
      ? `${state === 'met' ? 'Closed within SLA' : 'Closed after the SLA window'} (${formatSlaDuration(elapsedMinutes)} against ${formatSlaDuration(totalWindow)})`
      : remainingMinutes < 0
        ? `${formatSlaDuration(Math.abs(remainingMinutes))} over a ${formatSlaDuration(totalWindow)} window`
        : `${formatSlaDuration(remainingMinutes)} left of ${formatSlaDuration(totalWindow)}`
  };
}

/**
 * Roll a list of evaluated tickets into the counters a support manager wants.
 * `evaluated` rows carry the ticket's own fields plus its `sla` object.
 */
export function summariseSla(rows = []) {
  const summary = {
    total: 0,
    open: 0,
    met: 0,
    breached: 0,
    at_risk: 0,
    on_track: 0,
    response_breached: 0,
    by_priority: {},
    compliance_rate: null,
    average_resolution_minutes: null
  };
  const resolvedDurations = [];
  let closedMet = 0;
  let closedCount = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const sla = row?.sla;
    if (!sla) continue;
    summary.total += 1;
    const bucket = summary.by_priority[sla.priority] ||= { total: 0, breached: 0, at_risk: 0, met: 0 };
    bucket.total += 1;
    if (sla.state === 'breached') { summary.breached += 1; bucket.breached += 1; }
    if (sla.state === 'at_risk') { summary.at_risk += 1; bucket.at_risk += 1; }
    if (sla.state === 'on_track') summary.on_track += 1;
    if (sla.state === 'met') { summary.met += 1; bucket.met += 1; resolvedDurations.push(sla.elapsed_minutes); }
    const closed = PAUSED_STATUSES.has(String(row.status || '').trim().toLowerCase());
    if (closed) {
      closedCount += 1;
      if (sla.state === 'met') closedMet += 1;
    }
    if (sla.response_state === 'breached') summary.response_breached += 1;
    if (!PAUSED_STATUSES.has(String(row.status || '').trim().toLowerCase())) summary.open += 1;
  }
  // Compliance is a statement about *closed* work: an open ticket that is
  // currently late has not yet had its chance to be rescued.
  summary.closed = closedCount;
  summary.compliance_rate = closedCount ? Math.round((closedMet / closedCount) * 1000) / 10 : null;
  summary.average_resolution_minutes = resolvedDurations.length
    ? Math.round(resolvedDurations.reduce((sum, value) => sum + value, 0) / resolvedDurations.length)
    : null;
  return summary;
}
