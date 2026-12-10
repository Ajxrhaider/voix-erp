/**
 * grouping Assistant (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestCustomerGroups, validateGroupProposal } from './groupingAssistant.js';

test('local assistant sends minimal bounded data and filters untrusted output', async () => {
  const previous = process.env.GROUPING_AI_ENABLED;
  process.env.GROUPING_AI_ENABLED = 'true';
  try {
    let sent;
    const customers = Array.from({ length: 22 }, (_, index) => ({ id: `C${index}`, name: `Fixture ${index}`, voix_no: `VN-${index}`, email: 'private@example.test' }));
    const result = await suggestCustomerGroups(customers, { model: 'fixture:latest', fetchImpl: async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:11434/api/generate');
      sent = JSON.parse(options.body);
      return { ok: true, json: async () => ({ response: JSON.stringify({ suggestions: [
        { id: 'C0', network: 'Main 1', line: 'Wonderland OLT', estate: 'Wonderland', house: 'House 4' },
        { id: 'C0', network: 'duplicate', line: '', estate: '', house: '' },
        { id: 'C21', network: 'outside batch', line: '', estate: '', house: '' },
        { id: 'C1', network: 'Main 1', line: '', estate: '', house: 'House without estate' }
      ] }) }) };
    } });
    assert.equal(JSON.parse(sent.prompt).customers.length, 20);
    assert.equal(JSON.stringify(sent).includes('private@example.test'), false);
    assert.deepEqual(result, [{ customer_id: 'C0', name: 'Fixture 0', voix_no: 'VN-0', network: 'Main 1', line: 'Wonderland OLT', estate: 'Wonderland', house: 'House 4' }]);
    assert.equal(validateGroupProposal({ network: 'Main', line: '', estate: '', house: 'House' }), null);
  } finally {
    if (previous === undefined) delete process.env.GROUPING_AI_ENABLED; else process.env.GROUPING_AI_ENABLED = previous;
  }
});

test('assistant remains disabled without explicit configuration', async () => {
  const previous = process.env.GROUPING_AI_ENABLED;
  delete process.env.GROUPING_AI_ENABLED;
  try {
    await assert.rejects(suggestCustomerGroups([{ id: 'C1', name: 'Synthetic', voix_no: '' }], { model: 'fixture', fetchImpl: () => { throw new Error('must not call'); } }), { code: 'NOT_CONFIGURED' });
  } finally {
    if (previous === undefined) delete process.env.GROUPING_AI_ENABLED; else process.env.GROUPING_AI_ENABLED = previous;
  }
});

test('malformed model output becomes a clean error instead of a crash', async () => {
  const previous = process.env.GROUPING_AI_ENABLED;
  process.env.GROUPING_AI_ENABLED = 'true';
  try {
    await assert.rejects(
      suggestCustomerGroups([{ id: 'C1', name: 'Synthetic', voix_no: '' }], {
        model: 'fixture',
        fetchImpl: async () => ({ ok: true, json: async () => ({ response: '{"suggestions": [{' }) })
      }),
      (error) => {
        // The route maps this to a 503; a raw SyntaxError would surface as a 500.
        assert.equal(error instanceof SyntaxError, false);
        assert.equal(error.message, 'Invalid local model response.');
        return true;
      }
    );
  } finally {
    if (previous === undefined) delete process.env.GROUPING_AI_ENABLED; else process.env.GROUPING_AI_ENABLED = previous;
  }
});
