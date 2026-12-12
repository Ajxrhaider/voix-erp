/**
 * Invoice letterhead (shared) — unit tests
 *
 * Every case here is something that has actually been printed on a real Voix
 * document: a spreadsheet error as the brand line, an address before the name,
 * emoji in a company name, a dash standing in for a missing tax ID.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildInvoiceLetterhead,
  letterheadSummaryLine,
  sanitizeEmail,
  sanitizePdfText,
  sanitizePhone,
  splitAddressLines
} from './invoiceLetterhead.js';

test('spreadsheet error values and placeholders are dropped, not printed', () => {
  for (const bad of ['#VALUE!', '#REF!', '#N/A', 'n/a', '-', '—', 'TBD', 'NULL', '   ']) {
    assert.equal(sanitizePdfText(bad), '', `${JSON.stringify(bad)} must not print`);
  }
  // A real value that merely contains a hash is kept.
  assert.equal(sanitizePdfText('Block #4, Wuse'), 'Block #4, Wuse');
});

test('unprintable characters are removed and typography is normalised', () => {
  assert.equal(sanitizePdfText('Voix\u0000 Networks\u001f'), 'Voix Networks');
  assert.equal(sanitizePdfText('Voix 🚀 Networks'), 'Voix Networks');
  assert.equal(sanitizePdfText('Voix\u00A0Networks'), 'Voix Networks');
  assert.equal(sanitizePdfText('Wuse\u2014Zone 4'), 'Wuse-Zone 4');
  assert.equal(sanitizePdfText('\u201CVoix\u201D'), '"Voix"');
});

test('long text is truncated with an ellipsis instead of overflowing', () => {
  const long = sanitizePdfText('A'.repeat(400), { maxLength: 20 });
  assert.equal(long.length, 20);
  assert.ok(long.endsWith('…'));
  assert.equal(sanitizePdfText(null, { fallback: 'Not set' }), 'Not set');
});

test('addresses split into one printable line per part', () => {
  // A house number stays with the street it belongs to.
  assert.deepEqual(
    splitAddressLines('15, Kolda Link Street\nOff Adetokunbo Ademola, Wuse II\nAbuja.'),
    ['15, Kolda Link Street', 'Off Adetokunbo Ademola', 'Wuse II', 'Abuja.']
  );
  // A single comma-separated line splits, and the number keeps its street.
  assert.deepEqual(
    splitAddressLines('15, Kolda Link Street, Off Adetokunbo Ademola, Wuse II, Abuja.'),
    ['15, Kolda Link Street', 'Off Adetokunbo Ademola', 'Wuse II', 'Abuja.']
  );
  // Semicolons are separators too, and empties vanish.
  assert.deepEqual(splitAddressLines('Plot 5;  ;Garki'), ['Plot 5', 'Garki']);
  assert.deepEqual(splitAddressLines(undefined), []);
  assert.equal(splitAddressLines('A,B,C,D,E,F,G,H', { maxLines: 3 }).length, 3);
});

test('email and phone are validated rather than trusted', () => {
  assert.equal(sanitizeEmail('accounts@voix-networks.net'), 'accounts@voix-networks.net');
  assert.equal(sanitizeEmail('#VALUE!'), '');
  assert.equal(sanitizeEmail('not an email'), '');
  assert.equal(sanitizePhone('+234 8056498204'), '+234 8056498204');
  assert.equal(sanitizePhone('call us'), '');
  assert.equal(sanitizePhone('-'), '');
});

test('the letterhead never prints an address as the company name', () => {
  const letterhead = buildInvoiceLetterhead({
    company_name: '15, Kolda Link Street',
    company_address: '15, Kolda Link Street, Off Adetokunbo Ademola, Wuse II, Abuja.',
    company_email: 'accounts@voix-networks.net',
    company_tax_id: '#N/A'
  });
  assert.equal(letterhead.name, 'Voix Networks');
  assert.equal(letterhead.email, 'accounts@voix-networks.net');
  assert.equal(letterhead.taxId, '', 'a broken tax ID must not print');
  assert.deepEqual(letterhead.addressLines, [
    '15, Kolda Link Street', 'Off Adetokunbo Ademola', 'Wuse II', 'Abuja.'
  ]);

  // A genuine company name survives, including one that starts with a number.
  assert.equal(buildInvoiceLetterhead({ company_name: 'Voix Networks Nig Ltd' }).name, 'Voix Networks Nig Ltd');
  assert.equal(buildInvoiceLetterhead({ company_name: '3Com Nigeria Ltd' }).name, '3Com Nigeria Ltd');
  assert.equal(buildInvoiceLetterhead({}).name, 'Voix Networks');
});

test('the summary line joins only what exists', () => {
  const line = letterheadSummaryLine({
    addressLines: ['15, Kolda Link Street', 'Wuse II'],
    phone: '+234 8056498204',
    email: 'accounts@voix-networks.net',
    taxId: ''
  });
  assert.equal(line, '15, Kolda Link Street  |  Wuse II  |  +234 8056498204  |  accounts@voix-networks.net');
  assert.equal(letterheadSummaryLine({ addressLines: [], email: '', taxId: '' }), '');
});
