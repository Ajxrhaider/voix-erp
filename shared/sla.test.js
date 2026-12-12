/**
 * SLA engine (shared) — unit tests
 *
 * The property that matters: the same ticket evaluated in the browser and on
 * the API must produce the same state, and the business clock must ignore
 * nights and leave tickets that closed in time alone.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_SLA_POLICY,
  addBusinessMinutes,
  businessMinutesBetween,
  businessMinutesSegment,
  evaluateTicketSla,
  formatSlaDuration,
  policyForPriority,
  summariseSla,
  toSlaTimestamp
} from './sla.js';

// A Wednesday, 09:00 West Africa Time.
const WED_9AM = Date.parse('2026-12-09T09:00:00+01:00');
const iso = (ms) => new Date(ms).toISOString();

test('policy lookup is case-insensitive and falls back to Medium', () => {
  assert.equal(policyForPriority('CRITICAL').resolutionMinutes, 240);
  assert.equal(policyForPriority(' high ').responseMinutes, 60);
  assert.equal(policyForPriority(undefined).priority, 'Medium');
  assert.equal(DEFAULT_SLA_POLICY.length, 4);
});

test('timestamps accept SQLite, ISO and date-only values', () => {
  assert.equal(toSlaTimestamp('2026-12-09 08:00:00'), Date.parse('2026-12-09T08:00:00Z'));
  assert.equal(toSlaTimestamp('2026-12-09T08:00:00Z'), Date.parse('2026-12-09T08:00:00Z'));
  assert.equal(toSlaTimestamp('2026-12-09'), Date.parse('2026-12-09T00:00:00+01:00'));
  assert.equal(toSlaTimestamp('nonsense'), null);
  assert.equal(toSlaTimestamp(null), null);
});

test('business minutes skip the night and the next opening', () => {
  // 09:00 + 4 business hours = 13:00 the same day (18:00 close is later).
  assert.equal(iso(addBusinessMinutes(WED_9AM, 240)), '2026-12-09T12:00:00.000Z'); // 13:00 WAT
  // 17:00 + 4 hours must roll to the next morning: 1h today, 3h tomorrow.
  const fivePm = Date.parse('2026-12-09T17:00:00+01:00');
  assert.equal(iso(addBusinessMinutes(fivePm, 240)), '2026-12-10T10:00:00.000Z'); // 11:00 WAT Thu (1h + 3h)
});

test('elapsed business minutes ignore evenings', () => {
  // 17:00 Wednesday to 09:00 Thursday is two business hours (17:00-18:00 and
  // 08:00-09:00), not the sixteen wall-clock hours in between.
  const fivePm = Date.parse('2026-12-09T17:00:00+01:00');
  const nineAmNext = Date.parse('2026-12-10T09:00:00+01:00');
  assert.equal(businessMinutesBetween(fivePm, nineAmNext), 120);
  assert.equal(businessMinutesSegment(fivePm, nineAmNext), 60);
  // Overnight into a Sunday is skipped by the default workday list.
  const satSixPm = Date.parse('2026-12-12T18:00:00+01:00');
  const monNineAm = Date.parse('2026-12-14T09:00:00+01:00');
  assert.equal(businessMinutesBetween(satSixPm, monNineAm), 60);
  // A whole working day of overlap when the range covers all of Monday.
  assert.equal(businessMinutesBetween(satSixPm, Date.parse('2026-12-14T18:00:00+01:00')), 600);
});

test('an open ticket inside its window is on track', () => {
  const sla = evaluateTicketSla(
    { priority: 'High', status: 'Open', date_received: '2026-12-09', created_at: '2026-12-09 08:00:00' },
    { now: WED_9AM }
  );
  assert.equal(sla.priority, 'High');
  // Opened 08:00 UTC (09:00 WAT) with an 8-hour window that started at the
  // calendar day boundary: still comfortably inside it.
  assert.ok(['on_track', 'at_risk'].includes(sla.state));
  assert.equal(sla.response_state, 'pending');
  assert.match(sla.summary, /left of/);
});

test('a ticket past its window is breached and says so in words', () => {
  const sla = evaluateTicketSla(
    { priority: 'Critical', status: 'Open', date_received: '2026-12-01', created_at: '2026-12-01 08:00:00' },
    { now: WED_9AM }
  );
  assert.equal(sla.state, 'breached');
  assert.equal(sla.response_state, 'breached');
  assert.ok(sla.remaining_minutes < 0, 'an overrun is reported as negative time left');
});

test('a resolved ticket keeps the clock it closed on', () => {
  const closedInTime = evaluateTicketSla({
    priority: 'Critical',
    status: 'Closed',
    date_received: '2026-12-09',
    created_at: '2026-12-09 08:00:00',
    resolution_datetime: '2026-12-09 10:00:00'
  }, { now: WED_9AM + 7 * 24 * 3_600_000 });
  assert.equal(closedInTime.state, 'met');
  assert.match(closedInTime.summary, /Closed within SLA/);

  const closedLate = evaluateTicketSla({
    priority: 'Critical',
    status: 'Resolved',
    date_received: '2026-12-01',
    created_at: '2026-12-01 08:00:00',
    resolution_datetime: '2026-12-05 10:00:00'
  }, { now: WED_9AM });
  assert.equal(closedLate.state, 'breached');
  assert.match(closedLate.summary, /Closed after the SLA window/);
});

test('an escalated ticket counts as responded but keeps its resolution clock', () => {
  const sla = evaluateTicketSla(
    { priority: 'Low', status: 'Escalated', created_at: '2026-12-09 08:00:00' },
    { now: WED_9AM }
  );
  assert.equal(sla.responded, true);
  assert.equal(sla.response_state, 'met');
  assert.ok(['on_track', 'at_risk'].includes(sla.state));
});

test('a ticket with no usable opening date has no clock', () => {
  assert.equal(evaluateTicketSla({ status: 'Open' }, { now: WED_9AM }), null);
});

test('durations read naturally', () => {
  assert.equal(formatSlaDuration(0), '0m');
  assert.equal(formatSlaDuration(45), '45m');
  assert.equal(formatSlaDuration(60), '1h');
  assert.equal(formatSlaDuration(200), '3h 20m');
  assert.equal(formatSlaDuration(1500), '1d 1h');
});

test('the summary separates open work from closed compliance', () => {
  const now = WED_9AM;
  const rows = [
    { status: 'Open', sla: evaluateTicketSla({ priority: 'Critical', status: 'Open', created_at: '2026-12-01 08:00:00' }, { now }) },
    { status: 'Open', sla: evaluateTicketSla({ priority: 'High', status: 'Open', created_at: '2026-12-09 08:00:00' }, { now }) },
    { status: 'Closed', sla: evaluateTicketSla({ priority: 'Medium', status: 'Closed', created_at: '2026-12-08 08:00:00', resolution_datetime: '2026-12-08 09:00:00' }, { now }) },
    { status: 'Open', sla: null }
  ];
  const summary = summariseSla(rows);
  assert.equal(summary.total, 3);
  assert.equal(summary.open, 2);
  assert.equal(summary.breached, 1);
  assert.equal(summary.met, 1);
  assert.equal(summary.compliance_rate, 100);
  assert.equal(summary.closed, 1);
  assert.equal(summary.by_priority.Critical.breached, 1);
  assert.ok(summary.average_resolution_minutes > 0);
});
