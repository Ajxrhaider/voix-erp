/**
 * builtin Grouping Model (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestFromAssignments } from './builtinGroupingModel.js';

const groups = [
  { id: 'net', parent_id: null, name: 'Main 1', group_type: 'network' },
  { id: 'line', parent_id: 'net', name: 'Wonderland OLT', group_type: 'line' },
  { id: 'estate', parent_id: 'line', name: 'Wonderland', group_type: 'estate' },
  { id: 'house', parent_id: 'estate', name: 'House 4', group_type: 'house' },
  { id: 'other', parent_id: 'line', name: 'Other estate', group_type: 'estate' }
];
const examples = [
  { id: '1', voix_no: 'VN-R-WON-OLT04-001', group_id: 'house' },
  { id: '2', voix_no: 'VN-R-WON-OLT04-002', group_id: 'estate' }
];
const target = { id: '3', name: 'Synthetic Wonderland', voix_no: 'VN-R-WON-OLT04-003' };

test('built-in model infers only an existing estate after two agreeing examples', () => {
  const suggestions = suggestFromAssignments([target], examples, groups);
  assert.equal(suggestions.length, 1);
  assert.deepEqual([suggestions[0].network, suggestions[0].line, suggestions[0].estate, suggestions[0].house], ['Main 1', 'Wonderland OLT', 'Wonderland', '']);
  assert.match(suggestions[0].reason, /2 assigned accounts/);
  assert.equal(suggestFromAssignments([target], examples.slice(0, 1), groups).length, 0);
});

test('built-in model abstains for conflicting evidence, incomplete IDs, unrelated locations and broken ancestry', () => {
  assert.equal(suggestFromAssignments([target], [...examples, { id: '4', voix_no: 'VN-R-WON-OLT04-004', group_id: 'other' }], groups).length, 0);
  assert.equal(suggestFromAssignments([{ ...target, voix_no: 'VN-X-WON-OLT04-003' }, { ...target, voix_no: 'VN-R-WON-OLT04' }], examples, groups).length, 0);
  assert.equal(suggestFromAssignments([target], examples, groups.filter((g) => g.id !== 'line')).length, 0);
});
