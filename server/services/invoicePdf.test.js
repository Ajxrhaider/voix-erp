/**
 * Invoice PDF (regression test)
 *
 * Builds a real PDF and reads the text layer back out of it, so these assertions
 * are about what a customer would actually see on paper — not about which
 * functions were called.
 *
 * The cases come from a printed Voix invoice that was filed back to us from the
 * Drive "ERP files" folder:
 *   - the letterhead began with "#VALUE!" because the company name came from a
 *     broken spreadsheet cell;
 *   - the street address printed above the company name, as its own line;
 *   - the customer's ID line read "CUSTOMER ID : -" for a named customer;
 *   - the notes heading repeated the words "Notes / terms:" twice.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { generateInvoicePdf } from './invoicePdf.js';

/**
 * Pull the visible text out of a pdfkit document.
 *
 * pdfkit writes one compressed content stream of show-text operators; each
 * glyph run is a hex string, so decoding them in order reconstructs the page.
 */
function extractText(buffer) {
  const raw = buffer.toString('latin1');
  let text = '';
  let cursor = 0;
  while ((cursor = raw.indexOf('stream', cursor)) !== -1) {
    // Skip the "\n" or "\r\n" that always follows the `stream` keyword.
    let start = cursor + 'stream'.length;
    while (raw[start] === '\r' || raw[start] === '\n') start += 1;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const content = inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
      for (const match of content.matchAll(/\[(.*?)\]\s*TJ/g)) {
        // Each <hex> run is a glyph string; the numbers between runs are kerning.
        text += [...match[1].matchAll(/<([0-9a-fA-F]+)>/g)]
          .map((hex) => Buffer.from(hex[1], 'hex').toString('latin1'))
          .join('') + '\n';
      }
    } catch {
      // Not a flate stream (the font files are not text); ignore it.
    }
    cursor = end + 'endstream'.length;
  }
  return text;
}

const items = [
  { description: 'Monthly Subscription', quantity_milli: 1000, unit_price_kobo: 3_000_000, line_subtotal_kobo: 3_000_000 }
];

const brokenInvoice = {
  invoice_number: 'INV-2026-000777',
  status: 'issued',
  invoice_date: '2026-12-11',
  due_date: '2027-01-11',
  customer_name: 'KAMMENIX NIG LIMITED',
  customer_id: 'VN-C-GRK-OLT01-260262',
  customer_address: 'FCT, Abuja.',
  // Everything below is the kind of value that arrives from a spreadsheet.
  company_name: '#VALUE!',
  company_address: '15, Kolda Link Street, Off Adetokunbo Ademola, Wuse II, Abuja.',
  company_email: 'accounts@voix-networks.net',
  company_phone: '+234 8056498204',
  company_tax_id: '#N/A',
  subtotal_kobo: 3_000_000,
  vat_rate_bps: 750,
  vat_kobo: 225_000,
  total_kobo: 3_225_000,
  vat_exempt: 0,
  notes: 'Notes / terms: Payment is due on receipt.'
};

test('a broken letterhead prints the brand and a clean address, never an error token', async () => {
  const text = extractText(await generateInvoicePdf(brokenInvoice, items));

  assert.ok(!text.includes('#VALUE!'), 'the spreadsheet error must not reach the paper');
  assert.ok(!text.includes('#N/A'), 'a broken tax ID must not reach the paper');
  assert.match(text, /VOIX NETWORKS/);
  // The street number keeps its street, and the address never precedes the brand.
  assert.ok(text.indexOf('VOIX NETWORKS') < text.indexOf('Kolda Link Street'));
  assert.match(text, /15, Kolda Link Street/);
  // The phone number is a letterhead fact; it belongs on the summary line.
  assert.match(text, /accounts@voix-networks\.net/);
});

test('the customer ID is printed for a named customer', async () => {
  const text = extractText(await generateInvoicePdf(brokenInvoice, items));
  assert.match(text, /CUSTOMER ID {2}VN-C-GRK-OLT01-260262/);
  assert.ok(!text.includes('CUSTOMER ID : -'), 'a known customer must not print an empty ID field');
  assert.match(text, /KAMMENIX NIG LIMITED/);
});

test('money, VAT and totals survive the round trip', async () => {
  const text = extractText(await generateInvoicePdf(brokenInvoice, items));
  assert.match(text, /NGN 30,000\.00/);
  assert.match(text, /VAT \(7\.5%\)/);
  assert.match(text, /NGN 2,250\.00/);
  assert.match(text, /TOTAL DUE/);
  assert.match(text, /NGN 32,250\.00/);
  // The total is also written in words: if the figures are altered after
  // printing, the words no longer agree and the invoice is void on its face.
  assert.match(text, /Thirty-Two Thousand, Two Hundred Fifty Naira Only/);
  assert.match(text, /11 Dec 2026/);
  assert.match(text, /11 Jan 2027/);
});

test('the notes heading is not repeated in the body', async () => {
  const text = extractText(await generateInvoicePdf(brokenInvoice, items));
  assert.match(text, /NOTES \/ TERMS/);
  assert.match(text, /Payment is due on receipt\./);
  assert.ok(!/Notes \/ terms: Payment is due/.test(text), 'the body must not repeat the heading');
});

test('an empty invoice is refused instead of printing a blank page', () => {
  // Thrown synchronously, before any stream is created.
  assert.throws(() => generateInvoicePdf(brokenInvoice, []), /at least one line item/);
  assert.throws(() => generateInvoicePdf({}, items), /at least one line item|invoice_number/);
});

test('a void invoice is unmistakable', async () => {
  const text = extractText(await generateInvoicePdf({ ...brokenInvoice, status: 'void' }, items));
  assert.match(text, /VOID INVOICE/);
});

// The customer's own enterprise invoice (Drive: "ERP files") prints the bank
// details beside the totals so the payer does not have to hunt for them. These
// tests pin the behaviour without ever inventing an account: unset variables
// must print nothing at all.
test('payment details print beside the totals when they are configured', async () => {
  const original = {
    name: process.env.COMPANY_BANK_NAME,
    accountName: process.env.COMPANY_BANK_ACCOUNT_NAME,
    accountNumber: process.env.COMPANY_BANK_ACCOUNT_NUMBER
  };
  process.env.COMPANY_BANK_NAME = 'Fidelity Bank';
  process.env.COMPANY_BANK_ACCOUNT_NAME = 'Voix Networks Ltd';
  process.env.COMPANY_BANK_ACCOUNT_NUMBER = '4010815497';
  try {
    const text = extractText(await generateInvoicePdf(brokenInvoice, items));
    assert.match(text, /PAYMENT DETAILS/);
    assert.match(text, /Bank: Fidelity Bank/);
    assert.match(text, /Account name: Voix Networks Ltd/);
    assert.match(text, /Account number: 4010815497/);
    // A payer who forgets the reference is the common cause of unmatched money.
    assert.match(text, /Payment reference: INV-2026-000777/);
    assert.equal(text.match(/4010815497/g).length, 1, 'the account number prints once, not twice');
  } finally {
    for (const [key, value] of [
      ['COMPANY_BANK_NAME', original.name],
      ['COMPANY_BANK_ACCOUNT_NAME', original.accountName],
      ['COMPANY_BANK_ACCOUNT_NUMBER', original.accountNumber]
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('an unconfigured bank account prints no payment panel at all', async () => {
  const saved = process.env.COMPANY_BANK_NAME;
  delete process.env.COMPANY_BANK_NAME;
  try {
    const text = extractText(await generateInvoicePdf(brokenInvoice, items));
    assert.ok(!text.includes('PAYMENT DETAILS'), 'a wrong account number is worse than none');
  } finally {
    if (saved !== undefined) process.env.COMPANY_BANK_NAME = saved;
  }
});

test('due date equal to invoice date reads as due on receipt', async () => {
  const text = extractText(await generateInvoicePdf(
    { ...brokenInvoice, due_date: brokenInvoice.invoice_date },
    items
  ));
  assert.match(text, /On receipt/);
});

test('every page is stamped with the invoice number, and paginated when long', async () => {
  const manyItems = Array.from({ length: 40 }, (_, index) => ({
    description: `Enterprise circuit ${index + 1} — monthly bandwidth`,
    quantity_milli: 1000,
    unit_price_kobo: 3_000_000,
    line_subtotal_kobo: 3_000_000
  }));
  const buffer = await generateInvoicePdf(brokenInvoice, manyItems);
  const raw = buffer.toString('latin1');
  const pageCount = (raw.match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.ok(pageCount > 1, `expected a multi-page invoice, got ${pageCount} page(s)`);
  const text = extractText(buffer);
  assert.match(text, /Page 1 of \d+/);
  assert.match(text, /Page 2 of \d+/);
  // The company and invoice number appear on each page, so a stray sheet is identifiable.
  assert.ok((text.match(/INV-2026-000777/g) || []).length >= pageCount);
});
