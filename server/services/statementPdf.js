/**
 * Customer statement of account (PDF).
 *
 * Every ISP collects from accounts that owe money, and the conversation always
 * starts the same way: "send me a statement". Until now the only way to produce
 * one was a screenshot of the Aged Receivables tab, which carries no due dates,
 * no running balance and no way for the customer to reconcile it.
 *
 * This builds the document the customer actually asks for:
 *   - letterhead, statement number, statement date, customer reference (Voix no.)
 *   - the account as the system currently holds it (balance, next due date)
 *   - every open invoice against that account, oldest first, with days overdue
 *     and an aging bucket, plus a running total
 *   - the aging summary the finance team already works to
 *   - a payment panel with the reference to quote, when bank details are set
 *
 * Deliberately read-only: generating a statement must never look like it moves
 * money or acknowledges a payment it cannot see.
 */
import PDFDocument from 'pdfkit';
import { buildInvoiceLetterhead, sanitizePdfText } from '../../shared/invoiceLetterhead.js';
import { formatNairaFromKobo } from './invoicePdf.js';
import { AGING_BUCKETS } from '../../shared/invoiceSettlement.js';

/**
 * Local money helper working in naira. `formatNairaFromKobo` is the invoice
 * document's own formatter, so a statement and an invoice can never disagree
 * about how an amount looks (ISO `NGN`, not a glyph some fonts lack).
 */
const money = (naira) => formatNairaFromKobo(Math.round(Number(naira || 0) * 100));

/**
 * Human labels for the aging buckets the API reports.
 *
 * Derived from the shared bucket list so a new bucket (or a wording change)
 * cannot appear on screen and stay stale on paper — a statement that disagrees
 * with the dashboard is worse than either one alone.
 */
export const AGING_BUCKET_LABELS = Object.freeze(
  Object.fromEntries(AGING_BUCKETS.map((bucket) => [bucket.key, bucket.key === 'current' ? 'Not yet due' : bucket.range]))
);

const safeText = (value, fallback = '—') => sanitizePdfText(value, { maxLength: 300 }) || fallback;

function formatDate(value) {
  const isoDate = String(value || '').slice(0, 10);
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (!isoDate || Number.isNaN(date.getTime())) return safeText(value);
  return date.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * @param {object} statement
 * @param {object} statement.customer   { name, voix_no, email, phone, address }
 * @param {string} statement.as_of      Business date the balances are stated at.
 * @param {number} statement.total_kobo Outstanding total, in kobo.
 * @param {Array}  statement.lines      Open invoices:
 *   { invoice_number, invoice_date, due_date, total_kobo, days_overdue, aging_bucket }
 * @param {object} [statement.bank]     { name, account_name, account_number } — omit to hide the panel.
 * @returns {Promise<Buffer>}
 */
export function generateCustomerStatementPdf(statement) {
  return new Promise((resolve, reject) => {
    const asOf = String(statement?.as_of || '').slice(0, 10);
    const customer = statement?.customer || {};
    if (!customer.name || !asOf) {
      reject(new Error('A customer and a statement date are required to generate a statement.'));
      return;
    }

    const letterhead = buildInvoiceLetterhead({
      company_name: process.env.COMPANY_NAME,
      company_address: process.env.COMPANY_ADDRESS,
      company_email: process.env.COMPANY_EMAIL,
      company_phone: process.env.COMPANY_PHONE,
      company_tax_id: process.env.COMPANY_TAX_ID
    });
    const companyName = letterhead.name;
    const statementNumber = `STM-${asOf.replaceAll('-', '')}-${String(customer.voix_no || customer.name).replace(/[^A-Za-z0-9]/g, '').slice(-8).toUpperCase()}`;

    const document = new PDFDocument({
      size: 'A4',
      margin: 50,
      bufferPages: true,
      info: { Title: `Statement of account ${statementNumber}`, Author: companyName }
    });
    const chunks = [];
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    const left = document.page.margins.left;
    const right = document.page.width - document.page.margins.right;
    const width = right - left;

    // ---- Letterhead -------------------------------------------------------
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(18).text(companyName, left, 48, { width: width * 0.6 });
    if (letterhead.addressLines.length) {
      document.fillColor('#64748b').font('Helvetica').fontSize(8.5)
        .text(letterhead.addressLines.join(', '), left, 72, { width: width * 0.6 });
    }
    const contactLine = [letterhead.email, letterhead.phone].filter(Boolean).join(' · ');
    if (contactLine) {
      document.fillColor('#64748b').font('Helvetica').fontSize(8.5).text(contactLine, left, 86, { width: width * 0.6 });
    }
    document.fillColor('#1e293b').font('Helvetica-Bold').fontSize(16)
      .text('STATEMENT OF ACCOUNT', left, 48, { width, align: 'right' });
    document.fillColor('#475569').font('Helvetica').fontSize(9)
      .text(`Statement no. ${statementNumber}`, left, 70, { width, align: 'right' })
      .text(`As at ${formatDate(asOf)}`, left, 84, { width, align: 'right' });

    let y = 118;
    document.moveTo(left, y).lineTo(right, y).strokeColor('#0f172a').lineWidth(1.2).stroke();
    y += 16;

    // ---- Who the statement is for ----------------------------------------
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('STATEMENT FOR', left, y);
    y += 14;
    document.font('Helvetica-Bold').fontSize(11).text(safeText(customer.name), left, y, { width: width * 0.55 });
    y += 15;
    document.font('Helvetica').fontSize(8.5).fillColor('#475569');
    if (customer.voix_no) { document.text(`Customer ID  ${customer.voix_no}`, left, y, { width: width * 0.55 }); y += 12; }
    for (const line of [customer.address, customer.email, customer.phone].filter(Boolean)) {
      document.text(safeText(line), left, y, { width: width * 0.55 });
      y += 12;
    }

    // Outstanding summary block, right aligned beside the customer block.
    const summaryY = 148;
    const summaryX = left + width * 0.6;
    const summaryWidth = width * 0.4;
    document.roundedRect(summaryX, summaryY, summaryWidth, 54, 4).fillAndStroke('#f8fafc', '#e2e8f0');
    document.fillColor('#475569').font('Helvetica-Bold').fontSize(8).text('TOTAL OUTSTANDING', summaryX + 12, summaryY + 10, { width: summaryWidth - 24 });
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(16)
      .text(money(Number(statement.total_kobo || 0) / 100), summaryX + 12, summaryY + 22, { width: summaryWidth - 24 });
    if (statement.customer?.next_due_date) {
      document.fillColor('#475569').font('Helvetica').fontSize(8)
        .text(`Next due ${formatDate(statement.customer.next_due_date)}`, summaryX + 12, summaryY + 42, { width: summaryWidth - 24 });
    }
    y = Math.max(y, summaryY + 66) + 8;

    // ---- Open invoices table ---------------------------------------------
    // Column geometry is fixed once so the header, every row and the total all
    // line up, which is the whole point of a statement.
    const columns = [
      { key: 'invoice_number', label: 'INVOICE', x: left, width: width * 0.19, align: 'left' },
      { key: 'invoice_date', label: 'ISSUED', x: left + width * 0.19, width: width * 0.15, align: 'left' },
      { key: 'due_date', label: 'DUE', x: left + width * 0.34, width: width * 0.15, align: 'left' },
      { key: 'days_overdue', label: 'OVERDUE', x: left + width * 0.49, width: width * 0.15, align: 'left' },
      { key: 'invoice_total_kobo', label: 'INVOICED', x: left + width * 0.64, width: width * 0.16, align: 'right' },
      { key: 'paid_kobo', label: 'PAID', x: left + width * 0.80, width: width * 0.10, align: 'right' },
      { key: 'outstanding_kobo', label: 'BALANCE', x: left + width * 0.90, width: width * 0.10, align: 'right' }
    ];

    const drawTableHeader = (top) => {
      document.rect(left, top, width, 20).fill('#0f172a');
      document.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8);
      for (const column of columns) {
        document.text(column.label, column.x + 6, top + 6, { width: column.width - 12, align: column.align });
      }
      return top + 20;
    };

    y = drawTableHeader(y);
    const lines = Array.isArray(statement.lines) ? statement.lines : [];
    if (lines.length === 0) {
      document.rect(left, y, width, 28).fill('#f8fafc');
      document.fillColor('#475569').font('Helvetica-Oblique').fontSize(9)
        .text('No unsettled invoices at this date.', left + 6, y + 9, { width: width - 12 });
      y += 28;
    } else {
      lines.forEach((line, index) => {
        if (y + 22 > document.page.height - document.page.margins.bottom - 40) {
          document.addPage();
          y = 50;
          y = drawTableHeader(y);
        }
        if (index % 2 === 1) document.rect(left, y, width, 20).fill('#f8fafc');
        document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8.5);
        document.text(safeText(line.invoice_number), columns[0].x + 6, y + 6, { width: columns[0].width - 12, lineBreak: false });
        document.font('Helvetica').fillColor('#334155');
        document.text(formatDate(line.invoice_date), columns[1].x + 6, y + 6, { width: columns[1].width - 12, lineBreak: false });
        document.text(formatDate(line.due_date), columns[2].x + 6, y + 6, { width: columns[2].width - 12, lineBreak: false });
        const overdueDays = Math.max(0, Number(line.days_overdue || 0));
        document.fillColor(overdueDays > 0 ? '#b91c1c' : '#047857')
          .text(overdueDays > 0 ? `${overdueDays} day${overdueDays === 1 ? '' : 's'}` : 'Not due', columns[3].x + 6, y + 6, { width: columns[3].width - 12, lineBreak: false });
        // A partly paid invoice shows its own figures: what was billed, what was
        // received and what is left. Printing only the balance makes customers
        // ask "I paid part of this — where is my payment?".
        const paidKobo = Math.max(0, Number(line.amount_paid_kobo || 0));
        const outstandingKobo = line.outstanding_kobo !== undefined
          ? Math.max(0, Number(line.outstanding_kobo || 0))
          : Math.max(0, Number(line.total_kobo || 0) - paidKobo);
        document.fillColor('#334155').font('Helvetica')
          .text(money(Number(line.total_kobo || 0) / 100), columns[4].x, y + 6, { width: columns[4].width - 6, align: 'right', lineBreak: false });
        document.fillColor(paidKobo > 0 ? '#047857' : '#94a3b8')
          .text(paidKobo > 0 ? money(paidKobo / 100) : '—', columns[5].x, y + 6, { width: columns[5].width - 6, align: 'right', lineBreak: false });
        document.fillColor('#0f172a').font('Helvetica-Bold')
          .text(money(outstandingKobo / 100), columns[6].x, y + 6, { width: columns[6].width - 6, align: 'right', lineBreak: false });
        y += 20;
      });
    }

    // Total line.
    y += 2;
    document.moveTo(left, y).lineTo(right, y).strokeColor('#cbd5e1').lineWidth(0.75).stroke();
    y += 8;
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10)
      .text('TOTAL OUTSTANDING', left, y, { width: width * 0.6 })
      .text(money(Number(statement.total_kobo || 0) / 100), left + width * 0.6, y, { width: width * 0.4, align: 'right' });
    y += 24;

    // ---- Aging summary ----------------------------------------------------
    if (statement.aging && typeof statement.aging === 'object') {
      const entries = Object.entries(AGING_BUCKET_LABELS)
        .map(([key, label]) => [label, Number(statement.aging[key] || 0)])
        .filter(([, amount]) => amount > 0);
      if (entries.length) {
        if (y + entries.length * 14 + 30 > document.page.height - document.page.margins.bottom - 40) {
          document.addPage();
          y = 50;
        }
        document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('AGEING SUMMARY', left, y);
        y += 14;
        for (const [label, amount] of entries) {
          document.fillColor('#475569').font('Helvetica').fontSize(8.5).text(label, left, y, { width: width * 0.6 });
          document.fillColor('#0f172a').font('Helvetica-Bold')
            .text(money(amount / 100), left + width * 0.6, y, { width: width * 0.4, align: 'right' });
          y += 14;
        }
        y += 8;
      }
    }

    // ---- Payment panel ----------------------------------------------------
    const bank = statement.bank || {};
    if (bank.name && bank.account_number) {
      if (y + 90 > document.page.height - document.page.margins.bottom - 40) {
        document.addPage();
        y = 50;
      }
      document.roundedRect(left, y, width, 74, 4).fillAndStroke('#f8fafc', '#e2e8f0');
      document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('HOW TO PAY', left + 12, y + 10);
      document.fillColor('#475569').font('Helvetica').fontSize(8.5);
      let payY = y + 24;
      for (const [label, value] of [
        ['Bank', bank.name],
        ['Account name', bank.account_name],
        ['Account number', bank.account_number],
        ['Payment reference', customer.voix_no || statementNumber]
      ].filter(([, value]) => value)) {
        document.text(`${label}: `, left + 12, payY, { continued: true, width: width - 24 });
        document.fillColor('#0f172a').font('Helvetica-Bold').text(String(value), { continued: false });
        document.fillColor('#475569').font('Helvetica');
        payY += 12;
      }
      y += 86;
    }

    if (y + 34 < document.page.height - document.page.margins.bottom) {
      document.moveTo(left, y).lineTo(right, y).strokeColor('#cbd5e1').lineWidth(0.75).stroke();
      document.fillColor('#64748b').font('Helvetica').fontSize(8)
        .text('This is a statement of unsettled invoices on our records. If a payment is missing, quote the reference above and we will reconcile it. It is not a demand for payment nor a receipt.', left, y + 10, { width });
    }

    // ---- Page stamps ------------------------------------------------------
    // Numbers only where there is more than one page; a single sheet does not
    // need "Page 1 of 1" and printing it makes the document look generated.
    const range = document.bufferedPageRange();
    for (let index = 0; index < range.count; index += 1) {
      document.switchToPage(range.start + index);
      const pageBottom = document.page.margins.bottom;
      document.page.margins.bottom = 0;
      const stampY = document.page.height - 40;
      document.moveTo(left, stampY - 6).lineTo(right, stampY - 6).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      document.fillColor('#94a3b8').font('Helvetica').fontSize(7.5)
        .text(`${companyName} · ${statementNumber}`, left, stampY, { width: width * 0.6, lineBreak: false });
      if (range.count > 1) {
        document.text(`Page ${index + 1} of ${range.count}`, left, stampY, { width, align: 'right', lineBreak: false });
      }
      document.page.margins.bottom = pageBottom;
    }

    document.end();
  });
}
