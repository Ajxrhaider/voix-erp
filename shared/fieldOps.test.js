/**
 * Field forms (shared) — unit tests
 *
 * Covers the validation rules the printed sheets depend on: date sanity,
 * quantity coercion, de-duplicated teammate lists, the closing-time guard and
 * the work-order sheet roll-up that turns issued materials into Form B rows.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DAILY_ACTIVITY_MATERIALS,
  buildWorkOrderSheet,
  cleanBlock,
  fieldQuantity,
  stringList,
  summariseDailyActivities,
  validateDailyActivity,
  validateWorkPlan
} from './fieldOps.js';

const TODAY = '2026-12-10';

test('fieldQuantity accepts blanks as zero and rejects impossible numbers', () => {
  assert.equal(fieldQuantity(''), 0);
  assert.equal(fieldQuantity(undefined), 0);
  assert.equal(fieldQuantity('12.5'), 12.5);
  assert.equal(fieldQuantity(-1), null);
  assert.equal(fieldQuantity('abc'), null);
  assert.equal(fieldQuantity(2_000_000), null);
});

test('stringList de-duplicates case-insensitively and accepts a pasted string', () => {
  assert.deepEqual(stringList('WO-1, wo-1; WO-2\nWO-3'), ['WO-1', 'WO-2', 'WO-3']);
  assert.deepEqual(stringList([' Ada ', 'ada'], { maximum: 1 }), ['Ada']);
});

test('cleanBlock keeps line breaks while cleanLine collapses them', () => {
  assert.equal(cleanBlock('  one  \n  two  '), 'one\n  two');
  assert.equal(stringList(['a  b'])[0], 'a b');
});

test('a work plan needs a date, at least one line and a described job', () => {
  const empty = validateWorkPlan({}, { today: TODAY });
  assert.ok(empty.errors.includes('Enter a valid work plan date (YYYY-MM-DD).'));
  assert.ok(empty.errors.includes('Add at least one work plan line.'));

  const future = validateWorkPlan({ plan_date: '2026-12-11', items: [{}] }, { today: TODAY });
  assert.ok(future.errors.includes('The work plan date cannot be in the future.'));

  const complete = validateWorkPlan({
    plan_date: TODAY,
    items: [{
      ticket_id: 'TKT-1',
      team: 'Team A',
      tools: 'OTDR\nSplicing machine',
      nature_of_job: 'Restore Gilmor Kubwa',
      labour: '4 splicers'
    }]
  }, { today: TODAY });
  assert.deepEqual(complete.errors, []);
  assert.equal(complete.plan.items[0].tools, 'OTDR\nSplicing machine');
  assert.equal(complete.plan.title, 'Daily work plan');
});

test('a daily activity needs a technician, a ticket and valid material quantities', () => {
  const staffIds = new Set(['EMP-1', 'EMP-2']);
  const missing = validateDailyActivity({ work_date: TODAY, technician_id: 'EMP-1' }, { today: TODAY, staffIds });
  assert.ok(missing.errors.includes('List at least one ticket worked on today.'));
  assert.deepEqual(missing.activity.materials, Object.fromEntries(
    DAILY_ACTIVITY_MATERIALS.map((field) => [field.key, 0])
  ));

  const badMaterial = validateDailyActivity({
    work_date: TODAY,
    technician_id: 'EMP-1',
    activities: ['TKT-1'],
    materials: { fibre_cable_used: '-5' }
  }, { today: TODAY, staffIds });
  assert.ok(badMaterial.errors.some((message) => message.includes('Fibre cable used')));

  const unknownTeammate = validateDailyActivity({
    work_date: TODAY,
    technician_id: 'EMP-1',
    activities: ['TKT-1'],
    teammates: ['EMP-404']
  }, { today: TODAY, staffIds });
  assert.ok(unknownTeammate.errors.includes('Every teammate must be an active staff member.'));
});

test('closing before departure is rejected', () => {
  const result = validateDailyActivity({
    work_date: TODAY,
    technician_id: 'EMP-1',
    activities: ['TKT-1'],
    left_for_duties_at: '09:00',
    closed_at: '08:00'
  }, { today: TODAY });
  assert.ok(result.errors.some((message) => message.includes('closing time cannot be earlier')));
});

test('summarising daily activities counts unique tickets and totals materials', () => {
  const summary = summariseDailyActivities([
    { technician_id: 'EMP-1', activities: ['TKT-1', 'TKT-2'], materials: { fibre_cable_used: 100, connectors: 4 }, issues_challenges: 'Road closed' },
    { technician_id: 'EMP-2', activities: ['TKT-2'], materials: { fibre_cable_used: 50.5 } }
  ]);
  assert.equal(summary.days, 2);
  assert.equal(summary.technicians, 2);
  assert.equal(summary.tickets, 2);
  assert.equal(summary.materials.fibre_cable_used, 150.5);
  assert.equal(summary.materials.connectors, 4);
  assert.equal(summary.openIssues, 1);
});

test('the Form B sheet derives consumed quantities from leftovers', () => {
  const sheet = buildWorkOrderSheet({
    id: 'WO-1',
    objective: 'Splice break',
    location: 'Wuse',
    ticket_id: 'TKT-9',
    team_id: 'TEAM-A',
    assigned_materials: JSON.stringify([{ itemId: 'INV-1', itemName: 'Patch cord', qty: 10 }]),
    leftover_materials: JSON.stringify([{ itemId: 'INV-1', qty: 3 }])
  }, { teamName: 'Team Alpha', assignedBy: 'NOC', issuedBy: 'Store' });

  assert.equal(sheet.teamName, 'Team Alpha');
  assert.deepEqual(sheet.ticketIds, ['TKT-9']);
  assert.equal(sheet.materials.length, 1);
  assert.equal(sheet.materials[0].requested, 10);
  assert.equal(sheet.materials[0].received, 10);
  assert.equal(sheet.materials[0].returned, 3);
  assert.equal(sheet.materials[0].consumed, 7);
});

test('malformed material JSON degrades to an empty sheet instead of throwing', () => {
  const sheet = buildWorkOrderSheet({ id: 'WO-2', assigned_materials: 'not json' });
  assert.deepEqual(sheet.materials, []);
  assert.equal(sheet.objective, '');
});
