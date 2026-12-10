/**
 * csv Export (test)
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeCsvFilename, serializeCsv } from './csvExport.js';

test('CSV export quotes delimiters and neutralizes spreadsheet formulas', () => {
  const csv = serializeCsv([
    { name: 'A, B "Network"', note: '=HYPERLINK("https://example.test","open")', detail: 'line one\nline two', amount: -250 },
    { name: 'Synthetic Customer', note: '  +SUM(1,2)', detail: null, amount: 0 }
  ], [
    { label: 'Customer', key: 'name' },
    { label: 'Note', key: 'note' },
    { label: 'Details', key: 'detail' },
    { label: 'Amount', key: 'amount' }
  ]);

  assert.equal(csv, '\uFEFF"Customer","Note","Details","Amount"\r\n"A, B ""Network""","\'=HYPERLINK(""https://example.test"",""open"")","line one\nline two","-250"\r\n"Synthetic Customer","\'  +SUM(1,2)","","0"\r\n');
});

test('CSV export neutralizes formulas after tabs and Unicode whitespace', () => {
  const csv = serializeCsv([
    { input: '\t=1+1' },
    { input: '\uFEFF@SUM(1,2)' },
    { input: 'Plain text' }
  ], [{ label: 'Value', key: 'input' }]);

  assert.equal(csv, '\uFEFF"Value"\r\n"\'\t=1+1"\r\n"\'\uFEFF@SUM(1,2)"\r\n"Plain text"\r\n');
});

test('CSV export handles empty, structured, and circular values without throwing', () => {
  const circular = [];
  circular.push(circular);
  const csv = serializeCsv([{ tags: ['Fiber', 'Ikeja'], metadata: { safe: true }, value: undefined, circular }], [
    { label: 'Tags', key: 'tags' },
    { label: 'Metadata', key: 'metadata' },
    { label: 'Value', key: 'value' },
    { label: 'Circular', key: 'circular' }
  ]);
  assert.equal(csv, '\uFEFF"Tags","Metadata","Value","Circular"\r\n"Fiber; Ikeja","{""safe"":true}","","[Circular]"\r\n');
  assert.equal(serializeCsv([], []), '\uFEFF');
  assert.equal(serializeCsv([{ value: { toJSON: () => undefined } }], [{ label: 'Value', key: 'value' }]), '\uFEFF"Value"\r\n"[unavailable]"\r\n');
});

test('CSV filenames discard paths and unsafe characters', () => {
  assert.equal(normalizeCsvFilename('../../customer list?.csv'), 'customer-list-.csv');
  assert.equal(normalizeCsvFilename(''), 'export.csv');
  assert.equal(normalizeCsvFilename('work-orders'), 'work-orders.csv');
});
