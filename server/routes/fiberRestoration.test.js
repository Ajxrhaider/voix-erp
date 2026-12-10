/**
 * Unit tests for the fiber restoration helpers. These cover the free-text
 * formats field teams actually type (commas, km, trailing unit words) and the
 * "no vague entries" rule from the reference restoration template.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkClosureLocation,
  checkManipulations,
  formatOtdrDistance,
  parseOtdrDistance,
  summariseFiberReport,
  summariseFiberReports
} from '../../client/src/utils/fiberRestoration.js';

test('parseOtdrDistance understands the formats field teams type', () => {
  assert.equal(parseOtdrDistance('1452'), 1452);
  assert.equal(parseOtdrDistance('1,452m'), 1452);
  assert.equal(parseOtdrDistance('1 452 metres'), 1452);
  assert.equal(parseOtdrDistance('1.45km'), 1450);
  assert.equal(parseOtdrDistance('0.45 KM'), 450);
  assert.equal(parseOtdrDistance(250), 250);
  assert.equal(parseOtdrDistance('1452.5 m'), 1452.5);
});

test('parseOtdrDistance rejects blanks, zero and nonsense', () => {
  assert.equal(parseOtdrDistance(''), null);
  assert.equal(parseOtdrDistance(null), null);
  assert.equal(parseOtdrDistance('0'), null);
  assert.equal(parseOtdrDistance('-12m'), null);
  assert.equal(parseOtdrDistance('about a kilometre'), null);
  assert.equal(parseOtdrDistance('1.2.3km'), null);
  assert.equal(parseOtdrDistance(Number.NaN), null);
});

test('formatOtdrDistance switches units at a kilometre', () => {
  assert.equal(formatOtdrDistance(250), '250 m');
  assert.equal(formatOtdrDistance(1452), '1.45 km');
  assert.equal(formatOtdrDistance(1000), '1 km');
  assert.equal(formatOtdrDistance(null), '');
});

test('checkClosureLocation wants an identifier, not just a neighbourhood', () => {
  assert.equal(checkClosureLocation('Manhole 12, Wuse Zone 5').ok, true);
  assert.equal(checkClosureLocation('OLT02 cabinet').ok, true);
  assert.equal(checkClosureLocation('9.0578, 7.4951').ok, true);
  assert.equal(checkClosureLocation('Wuse, Abuja').ok, false);
  assert.equal(checkClosureLocation('Wuse Zone 5').ok, true);
  assert.equal(checkClosureLocation('').ok, false);
});

test('checkManipulations rejects filler entries', () => {
  assert.equal(checkManipulations('Spliced cores 1-12; replaced damaged tray').ok, true);
  assert.equal(checkManipulations('fixed cable').ok, false);
  assert.equal(checkManipulations('Done').ok, false);
  assert.equal(checkManipulations('').ok, false);
  assert.equal(checkManipulations('ok').wordCount, 1);
});

test('summariseFiberReport lists every missing field', () => {
  const sparse = summariseFiberReport({ otdr_distance_meters: '0', manipulations_made: 'done' });
  assert.equal(sparse.isComplete, false);
  assert.ok(sparse.issues.length >= 4);

  const good = summariseFiberReport({
    otdr_distance_meters: '1,452m',
    route_segment: 'Route A: POP to Asokoro Distribution',
    closure_location_gps: 'Manhole 12, Wuse Zone 5',
    manipulations_made: 'Spliced cores 1-12; replaced damaged tray; closure rework',
    ticket_no: 'VNQ-1001'
  });
  assert.deepEqual(good.issues, []);
  assert.equal(good.isComplete, true);
  assert.equal(good.distanceLabel, '1.45 km');
});

test('summariseFiberReports rolls the archive up for the KPI strip', () => {
  const totals = summariseFiberReports([
    { otdr_distance_meters: 400, route_segment: 'A', closure_location_gps: 'Pole 4', manipulations_made: 'Re-spliced core 4; cleaned connectors', ticket_no: 'T1' },
    { otdr_distance_meters: '0.6km', route_segment: '', closure_location_gps: 'Asokoro', manipulations_made: 'fixed', ticket_no: '' }
  ]);
  assert.equal(totals.total, 2);
  assert.equal(totals.complete, 1);
  assert.equal(totals.needsReview, 1);
  assert.equal(totals.totalMetres, 1000);
  assert.deepEqual(summariseFiberReports(null), { total: 0, complete: 0, needsReview: 0, totalMetres: 0 });
});
