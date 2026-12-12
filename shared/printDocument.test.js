/**
 * Printable-document helpers (tests)
 *
 * These decisions are small but user-visible on every printed sheet, so they are
 * pinned: the label is human, the reference and period are trimmed, and a
 * one-page document never claims to be "page 1 of 1".
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrintFooter, footerText, DOCUMENT_KIND_LABELS } from './printDocument.js';

test('a known kind gets its human label', () => {
  const footer = buildPrintFooter({ kind: 'form-c' });
  assert.equal(footer.label, 'Cash / material requisition');
  assert.equal(footer.reference, '');
  assert.equal(footer.pages, null);
});

test('an unknown kind still prints something readable', () => {
  assert.equal(buildPrintFooter({ kind: 'form-z' }).label, 'form-z');
  assert.equal(buildPrintFooter().label, 'Document');
});

test('reference and period are trimmed and keep their order', () => {
  const footer = buildPrintFooter({
    kind: 'form-d',
    reference: '  WO-1042  ',
    period: ' December 2026 '
  });
  assert.equal(footerText(footer), 'Technician daily activity record · WO-1042 · December 2026');
});

test('a single page is not numbered', () => {
  assert.equal(footerText(buildPrintFooter({ kind: 'invoice', pages: 1 })), 'Invoice');
  assert.equal(footerText(buildPrintFooter({ kind: 'invoice', pages: 0 })), 'Invoice');
  assert.equal(footerText(buildPrintFooter({ kind: 'invoice', pages: 'nonsense' })), 'Invoice');
});

test('a multi-page document says how many pages', () => {
  const footer = buildPrintFooter({ kind: 'invoice', reference: 'INV-9', pages: 3.7 });
  assert.equal(footer.pages, 3);
  assert.equal(footerText(footer), 'Invoice · INV-9 · page 1 of 3');
});

test('empty parts never leave stray separators', () => {
  assert.equal(footerText(buildPrintFooter({ kind: 'receipt', reference: '   ' })), 'Receipt');
  assert.equal(footerText(undefined), '');
});

test('every documented kind has a label', () => {
  for (const [kind, label] of Object.entries(DOCUMENT_KIND_LABELS)) {
    assert.ok(label.length > 2, `${kind} needs a readable label`);
    assert.equal(buildPrintFooter({ kind }).label, label);
  }
});
