/**
 * Fiber restoration helpers.
 *
 * The field template in the reference folder ("Daily Fiber Restoration.pdf")
 * asks for an OTDR distance to the cut, the route segment that distance maps
 * to, the closure identifier and the exact manipulations performed. These
 * helpers turn the free-text notes typed by a splicer into a structured
 * summary so supervisors can spot vague entries before the report is filed,
 * and so the same rules drive the on-screen hints and the CSV export.
 *
 * Everything here is pure and dependency-free, which keeps it unit-testable
 * and reusable by both the report modal and the archive table.
 */

/**
 * Words that describe *no* actual work. The reference document explicitly says
 * "fixed cable" style entries are not accepted, so these are treated as filler
 * when checking whether a manipulation note says anything useful.
 */
const VAGUE_MANIPULATION_PHRASES = [
  'fixed cable',
  'fixed the cable',
  'fixed it',
  'fixed',
  'done',
  'ok',
  'checked',
  'checked it',
  'worked on it',
  'attended to it',
  'solved',
  'resolved',
  'repaired',
  'n a',
  'na'
];

/** Minimum characters before a note is considered descriptive rather than filler. */
const MIN_MANIPULATION_LENGTH = 12;

import { formatOtdrDistance, parseOtdrDistance } from '../../../shared/otdrDistance.js';

// Distance parsing lives in `shared/` because the API normalises the same field
// before storing it; re-exported here so the UI keeps a single import site.
export { formatOtdrDistance, parseOtdrDistance };

/**
 * Score how specific a closure / failure description is.
 *
 * A closure location must carry a real identifier (manhole, pole, cabinet,
 * OLT, coordinates) rather than only a neighbourhood name. The check is
 * deliberately generous: any digit, known identifier keyword or coordinate
 * pair counts, because false warnings are more annoying than missed ones.
 *
 * @param {string} value Operator-entered closure location.
 * @returns {{ ok: boolean, message: string }} Guidance to show under the field.
 */
export function checkClosureLocation(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return { ok: false, message: 'Add the closure identifier, e.g. “Manhole 12, Wuse Zone 5”.' };
  const hasDigit = /\d/.test(raw);
  const hasIdentifier = /\b(manhole|mh|pole|poles|cabinet|closure|joint|handhole|hh|olt|odf|splitter|chamber|duct|tray|rack|node|pop|cross-?connect)\b/i.test(raw);
  const hasCoordinates = /-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/.test(raw);
  if (hasCoordinates) return { ok: true, message: 'Coordinates captured — the team can navigate directly to the closure.' };
  if (hasDigit || hasIdentifier) return { ok: true, message: 'Identifiable closure recorded.' };
  return { ok: false, message: 'Neighbourhood names alone are not enough. Add the manhole, pole or cabinet number.' };
}

/**
 * Validate the manipulation note against the "no vague entries" rule.
 *
 * @param {string} value Operator-entered work performed.
 * @returns {{ ok: boolean, message: string, wordCount: number }}
 */
export function checkManipulations(value) {
  const raw = String(value ?? '').trim();
  const wordCount = raw ? raw.split(/\s+/).filter(Boolean).length : 0;
  if (!raw) {
    return { ok: false, message: 'Describe the exact work, e.g. “Spliced cores 1–12; replaced damaged tray”.', wordCount };
  }
  const normalised = raw.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  // Filler is reported as filler even when it is also very short, because the
  // more specific message is the one that teaches the field team what to write.
  if (VAGUE_MANIPULATION_PHRASES.includes(normalised)) {
    return { ok: false, message: 'Vague entries such as “fixed cable” are rejected. Record what was physically changed.', wordCount };
  }
  if (normalised.length < MIN_MANIPULATION_LENGTH) {
    return { ok: false, message: 'Too short to be auditable. State the cores, hardware or closures touched.', wordCount };
  }
  return { ok: true, message: `${wordCount} word${wordCount === 1 ? '' : 's'} recorded.`, wordCount };
}

/**
 * Summarise a report row into the four compliance signals a supervisor needs.
 * Used by the archive tab to render "needs attention" chips.
 *
 * @param {object} report A row from `GET /api/teams/fiber-reports`.
 * @returns {{ issues: string[], distanceLabel: string, isComplete: boolean }}
 */
export function summariseFiberReport(report = {}) {
  const issues = [];
  const distance = parseOtdrDistance(report.otdr_distance_meters);

  if (distance === null) issues.push('OTDR distance missing or invalid');
  if (!String(report.route_segment || '').trim()) issues.push('Route segment not traced');
  if (!checkClosureLocation(report.closure_location_gps).ok) issues.push('Closure not identifiable');
  if (!checkManipulations(report.manipulations_made).ok) issues.push('Work description too vague');
  if (!String(report.ticket_no || '').trim()) issues.push('No restoration ticket linked');

  return {
    issues,
    distanceLabel: formatOtdrDistance(distance),
    isComplete: issues.length === 0
  };
}

/**
 * Small KPI roll-up for the restoration archive header: how many reports were
 * filed and how many of them would pass a supervisor's quality check.
 *
 * @param {object[]} reports Rows from the fiber report archive.
 * @returns {{ total: number, complete: number, needsReview: number, totalMetres: number }}
 */
export function summariseFiberReports(reports = []) {
  let complete = 0;
  let totalMetres = 0;
  for (const report of Array.isArray(reports) ? reports : []) {
    const summary = summariseFiberReport(report);
    if (summary.isComplete) complete += 1;
    const distance = parseOtdrDistance(report?.otdr_distance_meters);
    if (distance !== null) totalMetres += distance;
  }
  const total = Array.isArray(reports) ? reports.length : 0;
  return {
    total,
    complete,
    needsReview: total - complete,
    totalMetres: Math.round(totalMetres * 10) / 10
  };
}
