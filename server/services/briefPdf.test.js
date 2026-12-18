/**
 * Operating brief PDF (regression test)
 *
 * Builds a real PDF and reads the text layer back out of it, the same way the
 * invoice and statement PDFs are verified — these assertions are about what an
 * executive would actually see, not which functions were called.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { generateOperatingBriefPdf } from './briefPdf.js';

/** Pull the visible text out of a pdfkit document. */
function extractText(buffer) {
  const raw = buffer.toString('latin1');
  let text = '';
  let cursor = 0;
  while ((cursor = raw.indexOf('stream', cursor)) !== -1) {
    let start = cursor + 'stream'.length;
    while (raw[start] === '\r' || raw[start] === '\n') start += 1;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const content = inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
      for (const match of content.matchAll(/\[(.*?)\]\s*TJ/g)) {
        text += [...match[1].matchAll(/<([0-9a-fA-F]+)>/g)]
          .map((hex) => Buffer.from(hex[1], 'hex').toString('latin1'))
          .join('') + '\n';
      }
    } catch {
      // Not a flate stream (the font data is not text); ignore it.
    }
    cursor = end + 'endstream'.length;
  }
  return text;
}

const sampleBrief = {
  businessDate: '2026-12-18',
  generatedAt: '2026-12-18T11:30:00Z',
  operator: 'Group Head',
  metrics: [
    { title: 'Open service tickets', value: '12', detail: '4 high priority' },
    { title: 'Active subscribers', value: '328', detail: '11 renewing next week' },
    { title: 'Gross income (month)', value: 'NGN 1.2M', detail: 'Income recorded so far' },
    { title: 'Sales pipeline', value: 'NGN 870K', detail: '6 open deals' }
  ],
  watch: [
    { label: 'TKT-2026-042', value: 'High priority', meta: 'Aged 4 days' },
    { label: 'WO-2026-007', value: 'Assigned', meta: 'Awaiting splicing' }
  ]
};

test('rejects a brief without a business date', async () => {
  await assert.rejects(() => generateOperatingBriefPdf({}), /business date/i);
  await assert.rejects(() => generateOperatingBriefPdf({ businessDate: '18/12/2026' }), /business date/i);
  await assert.rejects(() => generateOperatingBriefPdf(null), /operating brief/i);
});

test('renders the letterhead, metrics and watch list on a real PDF', async () => {
  const pdf = await generateOperatingBriefPdf(sampleBrief);
  assert.ok(Buffer.isBuffer(pdf) && pdf.length > 1000, 'expected a real PDF buffer');
  assert.match(pdf.toString('latin1').slice(0, 8), /%PDF-/);
  const text = extractText(pdf);
  assert.match(text, /OPERATING BRIEF/);
  assert.match(text, /18 December 2026/);
  assert.match(text, /Prepared for Group Head/);
  assert.match(text, /OPEN SERVICE TICKETS/);
  assert.match(text, /12/);
  assert.match(text, /4 high priority/);
  assert.match(text, /ACTIVE SUBSCRIBERS/);
  assert.match(text, /GROSS INCOME \(MONTH\)/);
  assert.match(text, /SALES PIPELINE/);
  assert.match(text, /TKT-2026-042/);
  assert.match(text, /WO-2026-007/);
  assert.match(text, /What needs a person|WHAT NEEDS A PERSON/);
});

test('sanitizes broken values instead of printing them', async () => {
  const pdf = await generateOperatingBriefPdf({
    businessDate: '2026-12-18',
    metrics: [{ title: '#VALUE!', value: '🚀 12', detail: '  ' }],
    watch: [{ label: '#REF!', value: '\u0007', meta: 'nope' }]
  });
  const text = extractText(pdf);
  assert.doesNotMatch(text, /#VALUE!/);
  assert.doesNotMatch(text, /#REF!/);
  // The watch row label and metric title can never carry the raw error values.
  // The bad metric title falls back to a generic label and the bad emoji value
  // degrades to the remaining text rather than a black box.
  assert.match(text, /METRIC/);
  assert.match(text, /12/);
});

test('renders an empty snapshot gracefully', async () => {
  const pdf = await generateOperatingBriefPdf({ businessDate: '2026-12-18', metrics: [], watch: [] });
  const text = extractText(pdf);
  assert.match(text, /No metrics available/);
  assert.match(text, /Nothing is waiting on a person/);
});
