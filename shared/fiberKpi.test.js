/**
 * Fibre technician KPI scoring (unit test)
 *
 * Pins the arithmetic from the "Voix Networks Fibre Technician KPI" workbook so
 * a future tweak to the weights or rounding cannot silently change what a
 * technician's score means.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KPI_MAX_SCORE,
  computeDailyKpi,
  performanceBand,
  roundScore,
  scoreCompletion,
  scorePunctuality,
  scoreRatings,
  scoreReadiness,
  scoreTimeManagement,
  summariseKpiDays,
  parseClockMinutes
} from './fiberKpi.js';

test('the six weighted areas add up to a 100-point day', () => {
  assert.equal(KPI_MAX_SCORE, 100);
});

test('parseClockMinutes accepts HH:MM and rejects impossible times', () => {
  assert.equal(parseClockMinutes('08:00'), 480);
  assert.equal(parseClockMinutes('9:05'), 545);
  assert.equal(parseClockMinutes('23:59'), 1439);
  assert.equal(parseClockMinutes('24:00'), null);
  assert.equal(parseClockMinutes('08:60'), null);
  assert.equal(parseClockMinutes(''), null);
  assert.equal(parseClockMinutes('8am'), null);
});

test('punctuality loses one point per completed quarter hour late', () => {
  assert.deepEqual(scorePunctuality('07:50', '08:00'), { score: 5, minutesLate: 0, recorded: true });
  assert.deepEqual(scorePunctuality('08:00', '08:00', 5), { score: 5, minutesLate: 0, recorded: true });
  assert.equal(scorePunctuality('08:14', '08:00').score, 5);
  assert.equal(scorePunctuality('08:15', '08:00').score, 4);
  // 08:59 is three completed quarter hours late, so two of five points remain.
  assert.equal(scorePunctuality('08:59', '08:00').score, 2);
  assert.equal(scorePunctuality('10:30', '08:00').score, 0);
  assert.deepEqual(scorePunctuality('', '08:00'), { score: 0, minutesLate: 0, recorded: false });
});

test('readiness is 3 + 3 + 4 for a fully prepared technician', () => {
  assert.equal(scoreReadiness({ workOrderCollected: true, requisitionCompleted: true, toolsReady: true }), 10);
  assert.equal(scoreReadiness({ workOrderCollected: true }), 3);
  assert.equal(scoreReadiness({}), 0);
});

test('completion is proportional and never exceeds 25', () => {
  assert.equal(scoreCompletion(4, 4), 25);
  assert.equal(scoreCompletion(4, 2), 12.5);
  assert.equal(scoreCompletion(4, 0), 0);
  assert.equal(scoreCompletion(0, 0), 0);
  // Unresolved tickets keep the denominator; a miscount above the total caps.
  assert.equal(scoreCompletion(3, 5), 25);
});

test('time management is capped and stays unscored without measurements', () => {
  assert.equal(scoreTimeManagement(60, 60), 15);
  assert.equal(scoreTimeManagement(60, 30), 15);
  assert.equal(scoreTimeManagement(30, 60), 7.5);
  assert.equal(scoreTimeManagement(null, 60), null);
  assert.equal(scoreTimeManagement(60, 0), null);
});

test('ratings average into the area weight', () => {
  assert.equal(scoreRatings([5, 5, 5, 5], 25), 25);
  assert.equal(scoreRatings([3, 3, 3, 3], 15), 9);
  assert.equal(scoreRatings([1], 10), 2);
  assert.equal(scoreRatings([], 10), null);
  assert.equal(scoreRatings([9, 0], 10), null);
});

test('a perfect day scores exactly 100 in the Excellent band', () => {
  const score = computeDailyKpi({
    resumptionTime: '07:45',
    departureTime: '08:40',
    readiness: { workOrderCollected: true, requisitionCompleted: true, toolsReady: true },
    ticketsAssigned: 4,
    ticketsCompleted: 4,
    targetMinutesPerTicket: 60,
    actualMinutesPerTicket: 45,
    technical: { faultDetection: 5, otdr: 5, faultTracing: 5, splicing: 5 },
    customer: { promptness: 5, communication: 5, courtesy: 5, housekeeping: 5 }
  });
  assert.equal(score.total, 100);
  assert.equal(score.maxAvailable, 100);
  assert.equal(score.percentage, 100);
  assert.equal(score.band, 'Excellent');
  assert.equal(score.unresolvedTickets, 0);
});

test('a partially assessed day is reported against the weight it could score', () => {
  const score = computeDailyKpi({
    resumptionTime: '08:00',
    departureTime: '09:00',
    readiness: { workOrderCollected: true, requisitionCompleted: true, toolsReady: true },
    ticketsAssigned: 2,
    ticketsCompleted: 1,
    // No time measurements, no team-lead ratings and no customer feedback yet.
  });
  assert.equal(score.areas.timeManagement.points, null);
  assert.equal(score.areas.technical.points, null);
  assert.equal(score.areas.customer.points, null);
  // 10 attendance + 10 readiness + 12.5 completion = 32.5 out of 45 available.
  assert.equal(score.total, 32.5);
  assert.equal(score.maxAvailable, 45);
  assert.equal(score.percentage, 72.2);
  // The band follows the share of the assessed weight, so a day that is only
  // missing the customer ratings is not reported as failing.
  assert.equal(score.band, 'Good');
  assert.equal(score.unresolvedTickets, 1);
});

test('missing data never produces NaN', () => {
  const score = computeDailyKpi({});
  assert.equal(Number.isNaN(score.total), false);
  assert.equal(score.total, 0);
  assert.equal(score.percentage, 0);
  assert.equal(score.band, 'Poor');
});

test('performance bands follow the workbook thresholds', () => {
  assert.equal(performanceBand(95).band, 'Excellent');
  assert.equal(performanceBand(90).band, 'Excellent');
  assert.equal(performanceBand(89.9).band, 'Very Good');
  assert.equal(performanceBand(75).band, 'Very Good');
  assert.equal(performanceBand(60).band, 'Good');
  assert.equal(performanceBand(45).band, 'Needs Improvement');
  assert.equal(performanceBand(44).band, 'Poor');
  assert.equal(performanceBand('nope').band, 'Unscored');
});

test('monthly summary averages only the scored days', () => {
  assert.deepEqual(summariseKpiDays([{ total: 80 }, { total: 90 }, { total: null }, {}]), {
    average: 85, daysScored: 2, band: 'Very Good', tone: 'teal'
  });
  assert.deepEqual(summariseKpiDays([]), { average: 0, daysScored: 0, band: 'Unscored', tone: 'slate' });
  // A partially assessed day counts as its share of the weight it could score,
  // using the API's column names (`total_score` / `max_available`).
  assert.deepEqual(summariseKpiDays([{ total_score: 32.5, max_available: 45 }, { total_score: 100, max_available: 100 }]), {
    average: 86.1, daysScored: 2, band: 'Very Good', tone: 'teal'
  });
  // A partially assessed day only nudges the average, it never towers over a
  // full day: 85 of 85 available is still 100, not 85 next to a 100.
  assert.deepEqual(summariseKpiDays([{ total: 85, max: 85 }]), {
    average: 100, daysScored: 1, band: 'Excellent', tone: 'emerald'
  });
  assert.equal(roundScore(72.25), 72.3);
});
