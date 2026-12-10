/**
 * learned Grouping Model (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestFromLearnedNames } from './learnedGroupingModel.js';

const groups = [
  { id: 'n', parent_id: null, name: 'Synthetic network', group_type: 'network' },
  { id: 'l', parent_id: 'n', name: 'Synthetic line', group_type: 'line' },
  { id: 'e', parent_id: 'l', name: 'Synthetic estate', group_type: 'estate' },
  { id: 'other', parent_id: 'l', name: 'Other estate', group_type: 'estate' }
];
const examples = [1, 2, 3].map((id) => ({ id, name: `Wonderland Garden Unit ${id}`, group_id: 'e' }));
const customer = { id: 'pending', name: 'Wonderland Garden Unit 4', voix_no: 'VN-EXAMPLE' };

test('local supervised model learns from assigned neighbors and leaves house unset', () => {
  const result = suggestFromLearnedNames([customer], examples, groups);
  assert.equal(result.length, 1);
  assert.deepEqual([result[0].network, result[0].line, result[0].estate, result[0].house], ['Synthetic network', 'Synthetic line', 'Synthetic estate', '']);
  assert.match(result[0].reason, /3 assigned accounts/);
});

test('local model abstains for insufficient, weak, conflicting and malformed evidence', () => {
  assert.deepEqual(suggestFromLearnedNames([customer], examples.slice(0, 2), groups), []);
  assert.deepEqual(suggestFromLearnedNames([{ ...customer, name: 'Wonderland' }], examples, groups), []);
  assert.deepEqual(suggestFromLearnedNames([customer], [...examples, { id: 4, name: 'Wonderland Garden Different', group_id: 'other' }], groups), []);
  assert.deepEqual(suggestFromLearnedNames([customer], examples, groups.filter((group) => group.id !== 'l')), []);
  assert.deepEqual(suggestFromLearnedNames([{ ...customer, name: null }], examples, groups), []);
});
