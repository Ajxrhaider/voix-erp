/**
 * Fibre technician daily KPI scoring — shared by the API and the browser.
 *
 * The rules come from the "Voix Networks Fibre Technician KPI" workbook in the
 * reference folder. One row per technician per workday scores six weighted
 * areas that total 100 points:
 *
 *   attendance & punctuality  10  (resumption /5, departure /5)
 *   field readiness           10  (work order 3, requisition 3, tools 4)
 *   work-order completion     25  (25 x completed / assigned)
 *   time management           15  (15 x target minutes / actual minutes, capped)
 *   technical competence      25  (average 1–5 rating / 5 x 25)
 *   customer experience       15  (average 1–5 rating / 5 x 15)
 *
 * Keeping the arithmetic here (rather than only in a React component) means the
 * API can recompute a stored score for the audit trail, the browser can preview
 * a score before saving, and the unit tests can pin the workbook's examples.
 * The workbook itself says deductions are KPI points only — never wages — so
 * nothing in this module touches money.
 */

/** Weights from the workbook's "Daily KPI weights" row. */
export const KPI_WEIGHTS = Object.freeze({
  attendance: 10,
  readiness: 10,
  completion: 25,
  timeManagement: 15,
  technical: 25,
  customer: 15
});

/** Total points available in a perfect day. */
export const KPI_MAX_SCORE = Object.values(KPI_WEIGHTS).reduce((sum, weight) => sum + weight, 0);

/** Late grace boundary: technicians should be on premises by 08:00. */
export const RESUMPTION_TIME = '08:00';
/** Departure boundary: teams should leave for site by 09:00. */
export const DEPARTURE_TIME = '09:00';

/** Minutes deducted per completed quarter hour late (1 point per 15 minutes). */
const MINUTES_PER_DEDUCTION = 15;

/** Performance bands used by the workbook's Monthly Summary sheet. */
export const PERFORMANCE_BANDS = Object.freeze([
  { min: 90, band: 'Excellent', tone: 'emerald' },
  { min: 75, band: 'Very Good', tone: 'teal' },
  { min: 60, band: 'Good', tone: 'amber' },
  { min: 45, band: 'Needs Improvement', tone: 'orange' },
  { min: 0, band: 'Poor', tone: 'rose' }
]);

/**
 * Parse `HH:MM` (or `HH:MM:SS`) into minutes since midnight.
 * @param {string} value Time as typed by a team lead.
 * @returns {number|null} Minutes, or null when the value is not a real time.
 */
export function parseClockMinutes(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] === undefined ? 0 : Number(match[3]);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return hours * 60 + minutes + (seconds >= 30 ? 1 : 0);
}

/**
 * Score punctuality against a boundary time.
 *
 * The workbook rewards being at or before the boundary with the full points
 * and removes one point for every completed 15-minute period late, floored at
 * zero. A missing time scores zero rather than guessing.
 *
 * @param {string} actual   Actual clock time (`08:12`).
 * @param {string} boundary Expected clock time (`08:00`).
 * @param {number} maxPoints Points available for this half of punctuality.
 * @returns {{ score: number, minutesLate: number, recorded: boolean }}
 */
export function scorePunctuality(actual, boundary, maxPoints = 5) {
  const actualMinutes = parseClockMinutes(actual);
  const boundaryMinutes = parseClockMinutes(boundary);
  if (actualMinutes === null || boundaryMinutes === null) {
    return { score: 0, minutesLate: 0, recorded: false };
  }
  const minutesLate = Math.max(0, actualMinutes - boundaryMinutes);
  const deductions = Math.floor(minutesLate / MINUTES_PER_DEDUCTION);
  return {
    score: Math.max(0, Math.min(maxPoints, maxPoints - deductions)),
    minutesLate,
    recorded: true
  };
}

/**
 * Field readiness: work order collected (3), requisition completed (3) and
 * tools/materials checked (4). Booleans only — the workbook asks HR for Yes/No.
 *
 * @param {{workOrderCollected?: boolean, requisitionCompleted?: boolean, toolsReady?: boolean}} readiness
 * @returns {number} 0–10
 */
export function scoreReadiness({ workOrderCollected, requisitionCompleted, toolsReady } = {}) {
  return (workOrderCollected === true ? 3 : 0)
    + (requisitionCompleted === true ? 3 : 0)
    + (toolsReady === true ? 4 : 0);
}

/**
 * Work-order completion: 25 x completed / assigned, never above 25 and never
 * below zero. Unresolved tickets stay in the denominator by design.
 *
 * @param {number} assigned  Tickets assigned for the day.
 * @param {number} completed Tickets actually resolved and recorded.
 * @returns {number} 0–25
 */
export function scoreCompletion(assigned, completed) {
  const total = Number(assigned);
  const done = Number(completed);
  if (!Number.isFinite(total) || total <= 0) return 0;
  if (!Number.isFinite(done) || done <= 0) return 0;
  return Math.min(KPI_WEIGHTS.completion, (KPI_WEIGHTS.completion * Math.min(done, total)) / total);
}

/**
 * Time management: 15 x target / actual, capped at 15. Missing target or actual
 * minutes leaves the area unscored (null) exactly as the workbook describes.
 *
 * @param {number} targetMinutes Agreed standard minutes per ticket.
 * @param {number} actualMinutes Measured minutes per ticket.
 * @returns {number|null} 0–15 or null when unavailable.
 */
export function scoreTimeManagement(targetMinutes, actualMinutes) {
  const target = Number(targetMinutes);
  const actual = Number(actualMinutes);
  if (!Number.isFinite(target) || target <= 0 || !Number.isFinite(actual) || actual <= 0) return null;
  return Math.min(KPI_WEIGHTS.timeManagement, (KPI_WEIGHTS.timeManagement * target) / actual);
}

/**
 * Convert a set of 1–5 ratings into weighted points.
 *
 * @param {number[]} ratings Individual ratings (1 poor … 5 excellent).
 * @param {number} weight  Points available for the area.
 * @returns {number|null} Points, or null when no valid rating was supplied.
 */
export function scoreRatings(ratings, weight) {
  const valid = (Array.isArray(ratings) ? ratings : [])
    .map(Number)
    .filter((rating) => Number.isFinite(rating) && rating >= 1 && rating <= 5);
  if (!valid.length) return null;
  const average = valid.reduce((sum, rating) => sum + rating, 0) / valid.length;
  return (average / 5) * weight;
}

/**
 * Technical assessment (Team Lead): fault detection, OTDR, fault tracing and
 * splicing, each rated 1–5.
 */
export function scoreTechnical({ faultDetection, otdr, faultTracing, splicing } = {}) {
  return scoreRatings([faultDetection, otdr, faultTracing, splicing], KPI_WEIGHTS.technical);
}

/**
 * Customer experience (Customer Care): promptness, communication, courtesy and
 * care of property, each rated 1–5.
 */
export function scoreCustomer({ promptness, communication, courtesy, housekeeping } = {}) {
  return scoreRatings([promptness, communication, courtesy, housekeeping], KPI_WEIGHTS.customer);
}

/**
 * Map a total score to the workbook's performance band.
 *
 * @param {number} score Total out of 100.
 * @returns {{band: string, tone: string}}
 */
export function performanceBand(score) {
  // Explicitly unwrap the band so the threshold (`min`) never leaks into a
  // scorecard payload or a CSV column.
  const value = typeof score === 'number' ? score : Number(score);
  if (!Number.isFinite(value)) return { band: 'Unscored', tone: 'slate' };
  const match = PERFORMANCE_BANDS.find((entry) => value >= entry.min)
    || PERFORMANCE_BANDS[PERFORMANCE_BANDS.length - 1];
  return { band: match.band, tone: match.tone };
}

/** Round to one decimal place without floating-point noise in the display. */
export function roundScore(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : 0;
}

/**
 * Compute a complete daily scorecard.
 *
 * Every area returns its own points plus the inputs that produced them, so the
 * UI can explain a low score instead of only showing the number. Areas with no
 * data come back as `null` and are omitted from the total; the remaining weight
 * is reported as `maxAvailable` so a partially assessed day stays comparable.
 *
 * @param {object} input Daily inputs collected from HR, Team Lead and Care.
 * @returns {object} Scorecard with per-area points, total, band and coverage.
 */
export function computeDailyKpi(input = {}) {
  const resumption = scorePunctuality(input.resumptionTime, RESUMPTION_TIME, KPI_WEIGHTS.attendance / 2);
  const departure = scorePunctuality(input.departureTime, DEPARTURE_TIME, KPI_WEIGHTS.attendance / 2);
  const attendance = resumption.score + departure.score;
  const readiness = scoreReadiness(input.readiness);
  const completion = scoreCompletion(input.ticketsAssigned, input.ticketsCompleted);
  const timeManagement = scoreTimeManagement(input.targetMinutesPerTicket, input.actualMinutesPerTicket);
  const technical = scoreTechnical(input.technical);
  const customer = scoreCustomer(input.customer);

  const areas = {
    attendance: { points: attendance, weight: KPI_WEIGHTS.attendance, available: true },
    readiness: { points: readiness, weight: KPI_WEIGHTS.readiness, available: true },
    completion: { points: completion, weight: KPI_WEIGHTS.completion, available: true },
    timeManagement: { points: timeManagement, weight: KPI_WEIGHTS.timeManagement, available: timeManagement !== null },
    technical: { points: technical, weight: KPI_WEIGHTS.technical, available: technical !== null },
    customer: { points: customer, weight: KPI_WEIGHTS.customer, available: customer !== null }
  };

  let total = 0;
  let maxAvailable = 0;
  for (const area of Object.values(areas)) {
    total += area.available ? Number(area.points) || 0 : 0;
    maxAvailable += area.available ? area.weight : 0;
  }

  const roundedTotal = roundScore(total);
  // Band a partial day on the share of the weight it could actually score (a
  // day missing only the customer ratings is not "Poor" for scoring 85/85).
  // The raw total is still returned so nothing is silently inflated.
  const percentage = maxAvailable > 0 ? roundScore((total / maxAvailable) * 100) : 0;
  return {
    areas: Object.fromEntries(Object.entries(areas).map(([key, area]) => [key, {
      ...area,
      points: area.available ? roundScore(Number(area.points) || 0) : null
    }])),
    punctuality: { resumption, departure },
    total: roundedTotal,
    maxAvailable,
    // Percentage keeps a partially assessed day meaningful; it equals the raw
    // total whenever every area was scored.
    percentage,
    ...performanceBand(percentage),
    unresolvedTickets: Math.max(0, (Number(input.ticketsAssigned) || 0) - (Number(input.ticketsCompleted) || 0))
  };
}

/**
 * Average several daily scores into the monthly summary the workbook builds.
 *
 * Each day is normalised to its percentage of the weight that was actually
 * assessed (`max` / `max_available`), so one incompletely rated day cannot
 * drag a technician's month down. Fully assessed days are unaffected because
 * their percentage equals their raw score.
 *
 * @param {Array<{total?: number, total_score?: number, max?: number, max_available?: number}>} days
 * @returns {{average: number, daysScored: number, band: string, tone: string}}
 */
export function summariseKpiDays(days = []) {
  const scores = (Array.isArray(days) ? days : [])
    // Accept the engine's `total`/`max` and the API's `total_score`/`max_available`;
    // `Number(null)` is 0, which would drag an average down for a day never
    // scored, so require a real stored number.
    .map((day) => {
      if (!day || typeof day !== 'object') return null;
      const total = day.total === undefined ? day.total_score : day.total;
      const max = day.max === undefined ? day.max_available : day.max;
      if (total === null || total === undefined || total === '') return null;
      const score = Number(total);
      if (!Number.isFinite(score) || score < 0) return null;
      const available = Number(max);
      return Number.isFinite(available) && available > 0 && available < KPI_MAX_SCORE
        ? roundScore((score / available) * 100)
        : score;
    })
    .filter((score) => score !== null);
  if (!scores.length) return { average: 0, daysScored: 0, band: 'Unscored', tone: 'slate' };
  const average = roundScore(scores.reduce((sum, score) => sum + score, 0) / scores.length);
  return { average, daysScored: scores.length, ...performanceBand(average) };
}
