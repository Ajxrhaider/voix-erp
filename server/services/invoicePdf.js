/**
 * invoice Pdf
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import PDFDocument from 'pdfkit';
import { buildInvoiceLetterhead, letterheadSummaryLine, sanitizePdfText } from '../../shared/invoiceLetterhead.js';
import { koboToWords } from '../../shared/numberToWords.js';

/**
 * Text that is safe for the built-in Helvetica encoding.
 *
 * A dash is used as the on-page placeholder for a genuinely empty *line item*
 * (a blank description is a data problem worth seeing); letterhead fields go
 * through `buildInvoiceLetterhead` instead, where an empty field simply does
 * not print.
 */
const safeText = (value, fallback = '—') => sanitizePdfText(value, { maxLength: 400 }) || fallback;

export function formatNairaFromKobo(amountKobo) {
  return `NGN ${(Number(amountKobo || 0) / 100).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatDate(value) {
  const isoDate = String(value || '').slice(0, 10);
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (!isoDate || Number.isNaN(date.getTime())) return safeText(value);
  return date.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
}

function formatQuantity(quantityMilli) {
  return (Number(quantityMilli || 0) / 1000).toLocaleString('en-NG', { maximumFractionDigits: 3 });
}

export function generateInvoicePdf(invoice, items) {
  if (!invoice?.invoice_number || !Array.isArray(items) || items.length === 0) {
    throw new Error('An invoice and at least one line item are required to generate its PDF.');
  }

  return new Promise((resolve, reject) => {
    // Company details come from environment variables, which in practice are
    // pasted out of spreadsheets and signatures. Normalise them once so the
    // letterhead can never print an error token, an emoji glyph or a bare dash.
    const letterhead = buildInvoiceLetterhead(invoice);
    const companyName = letterhead.name;
    const document = new PDFDocument({
      size: 'A4',
      margin: 50,
      // Pages are buffered so a page footer ("Page 2 of 3") can be stamped after
      // the last line item is known. An enterprise invoice often runs to several
      // pages, and an unfastened page is a page that goes missing.
      bufferPages: true,
      info: { Title: `Invoice ${invoice.invoice_number}`, Author: companyName }
    });
    const chunks = [];
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    const left = document.page.margins.left;
    const width = document.page.width - left - document.page.margins.right;
    const right = left + width;
    let y = 0;

    document.rect(0, 0, document.page.width, 142).fill('#062c43');
    document.fillColor('#a8f0d1').font('Helvetica-Bold').fontSize(10)
      .text(companyName.toUpperCase(), left, 33, { width: width * 0.8, characterSpacing: 1.2 });
    // Only the street line and the contacts under the brand; the rest of the
    // address belongs with the invoice metadata, not in the 8pt band.
    const companyDetails = letterheadSummaryLine({
      addressLines: letterhead.addressLines.slice(0, 2),
      email: letterhead.email,
      taxId: letterhead.taxId
    });
    if (companyDetails) {
      document.fillColor('#d5e7ef').font('Helvetica').fontSize(8).text(companyDetails, left, 50, { width: width * 0.65 });
    }
    const voided = invoice.status === 'void';
    document.fillColor(voided ? '#fecaca' : '#ffffff').font('Helvetica-Bold').fontSize(24)
      .text(voided ? 'VOID INVOICE' : 'INVOICE', left, 78);
    document.fillColor('#d5e7ef').font('Helvetica').fontSize(10)
      .text(`Invoice number  ${invoice.invoice_number}`, left, 112);

    y = 166;
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text('BILL TO', left, y);
    document.fillColor('#475569').font('Helvetica').fontSize(9);
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(13)
      .text(safeText(invoice.customer_name, 'Customer'), left, y + 17, { width: width * 0.55 });
    document.fillColor('#475569').font('Helvetica').fontSize(9);
    let customerY = y + 36;
    // The customer's own ID/Voix number is what the customer quotes back on the
    // phone, so it belongs on the invoice — the blank "CUSTOMER ID : -" field on
    // the paper template is exactly the gap this closes.
    const customerReference = sanitizePdfText(
      invoice.customer_voix_no || invoice.customer_id || invoice.customer_external_ref || '',
      { maxLength: 60 }
    );
    if (customerReference) {
      document.fillColor('#475569').font('Helvetica-Bold').fontSize(9)
        .text(`CUSTOMER ID  ${customerReference}`, left, customerY, { width: width * 0.53 });
      customerY += 14;
    }
    document.fillColor('#475569').font('Helvetica').fontSize(9);
    for (const detail of [
      sanitizePdfText(invoice.customer_address, { maxLength: 300 }),
      sanitizePdfText(invoice.customer_email, { maxLength: 160 }),
      sanitizePdfText(invoice.customer_phone, { maxLength: 80 })
    ]) {
      if (!detail) continue;
      const detailHeight = document.heightOfString(String(detail), { width: width * 0.53, fontSize: 9 });
      document.text(String(detail), left, customerY, { width: width * 0.53, fontSize: 9 });
      customerY += Math.max(detailHeight, 12) + 2;
    }

    const metaX = left + width * 0.66;
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('INVOICE DATE', metaX, y, { width: width * 0.34 });
    document.fillColor('#334155').font('Helvetica').fontSize(10).text(formatDate(invoice.invoice_date), metaX, y + 15, { width: width * 0.34 });
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('DUE DATE', metaX, y + 43, { width: width * 0.34 });
    // Same day means "due on receipt", which is what the customer's own invoice
    // template prints — a due date equal to the invoice date is not information.
    const dueOnReceipt = String(invoice.due_date || '').slice(0, 10) === String(invoice.invoice_date || '').slice(0, 10);
    document.fillColor('#334155').font('Helvetica-Bold').fontSize(11)
      .text(dueOnReceipt ? 'On receipt' : formatDate(invoice.due_date), metaX, y + 59, { width: width * 0.34 });
    document.fillColor('#475569').font('Helvetica').fontSize(9).text('Currency: NGN', metaX, y + 82, { width: width * 0.34 });

    y = Math.max(customerY + 14, y + 116);
    const descriptionWidth = width * 0.48;
    const quantityWidth = width * 0.12;
    const unitWidth = width * 0.19;
    const amountWidth = width - descriptionWidth - quantityWidth - unitWidth;
    const columnX = [left, left + descriptionWidth, left + descriptionWidth + quantityWidth, left + descriptionWidth + quantityWidth + unitWidth];

    const drawTableHeader = () => {
      document.rect(left, y, width, 27).fill('#0f172a');
      document.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8);
      document.text('DESCRIPTION', columnX[0] + 8, y + 9, { width: descriptionWidth - 16 });
      document.text('QTY', columnX[1], y + 9, { width: quantityWidth, align: 'right' });
      document.text('UNIT PRICE', columnX[2], y + 9, { width: unitWidth - 6, align: 'right' });
      document.text('AMOUNT', columnX[3], y + 9, { width: amountWidth - 8, align: 'right' });
      y += 27;
    };
    const drawContinuationHeader = () => {
      document.fillColor('#64748b').font('Helvetica-Bold').fontSize(9)
        .text(`INVOICE ${invoice.invoice_number} · CONTINUED`, left, y);
      y += 18;
      drawTableHeader();
    };

    drawTableHeader();
    items.forEach((item, index) => {
      const description = safeText(item.description, 'Service or product');
      document.font('Helvetica').fontSize(9);
      const rowHeight = Math.max(30, document.heightOfString(description, { width: descriptionWidth - 16, fontSize: 9 }) + 14);
      if (y + rowHeight > document.page.height - 100) {
        document.addPage();
        y = 50;
        drawContinuationHeader();
      }
      document.rect(left, y, width, rowHeight).fill(index % 2 === 0 ? '#f8fafc' : '#ffffff');
      document.fillColor('#0f172a').font('Helvetica').fontSize(9)
        .text(description, columnX[0] + 8, y + 7, { width: descriptionWidth - 16 });
      document.fillColor('#334155').text(formatQuantity(item.quantity_milli), columnX[1], y + 9, { width: quantityWidth, align: 'right' });
      document.text(formatNairaFromKobo(item.unit_price_kobo), columnX[2], y + 9, { width: unitWidth - 6, align: 'right' });
      document.fillColor('#0f172a').font('Helvetica-Bold')
        .text(formatNairaFromKobo(item.line_subtotal_kobo), columnX[3], y + 9, { width: amountWidth - 8, align: 'right' });
      document.moveTo(left, y + rowHeight).lineTo(right, y + rowHeight).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      y += rowHeight;
    });

    const totalsHeight = 103;
    if (y + totalsHeight > document.page.height - 100) {
      document.addPage();
      y = 50;
      document.fillColor('#64748b').font('Helvetica-Bold').fontSize(9)
        .text(`INVOICE ${invoice.invoice_number} · TOTALS`, left, y);
      y += 22;
    }
    y += 15;
    document.moveTo(left + width * 0.49, y).lineTo(right, y).strokeColor('#cbd5e1').lineWidth(1).stroke();
    // Payment details sit beside the totals, the way the customer's own invoice
    // template lays them out: the reader looks for the amount and the account in
    // one glance. Never invented — an unset bank account prints nothing.
    const bankName = sanitizePdfText(process.env.COMPANY_BANK_NAME, { maxLength: 120 });
    const bankAccountName = sanitizePdfText(process.env.COMPANY_BANK_ACCOUNT_NAME, { maxLength: 160 });
    const bankAccountNumber = sanitizePdfText(process.env.COMPANY_BANK_ACCOUNT_NUMBER, { maxLength: 40 });
    if (bankName || bankAccountNumber) {
      const panelX = left;
      const panelWidth = width * 0.44;
      const panelTop = y + 3;
      document.rect(panelX, panelTop, panelWidth, 72).fillAndStroke('#f1f5f9', '#cbd5e1');
      document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8)
        .text('PAYMENT DETAILS', panelX + 10, panelTop + 9, { width: panelWidth - 20 });
      document.fillColor('#475569').font('Helvetica').fontSize(8);
      let panelY = panelTop + 23;
      for (const line of [
        bankName ? `Bank: ${bankName}` : '',
        bankAccountName ? `Account name: ${bankAccountName}` : '',
        bankAccountNumber ? `Account number: ${bankAccountNumber}` : '',
        `Payment reference: ${sanitizePdfText(invoice.invoice_number, { maxLength: 60 })}`
      ]) {
        if (!line) continue;
        document.text(line, panelX + 10, panelY, { width: panelWidth - 20 });
        panelY += 12;
      }
    }
    y += 13;
    const labelX = left + width * 0.52;
    const valueX = left + width * 0.72;
    const valueWidth = width * 0.28;
    const totals = [
      ['Subtotal', invoice.subtotal_kobo],
      [invoice.vat_exempt ? 'VAT · exempt' : `VAT (${(Number(invoice.vat_rate_bps || 0) / 100).toFixed(1)}%)`, invoice.vat_kobo],
      ['TOTAL DUE', invoice.total_kobo]
    ];
    totals.forEach(([label, amount], index) => {
      const bold = index === totals.length - 1;
      document.fillColor(bold ? '#0f172a' : '#475569')
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(bold ? 12 : 10)
        .text(label, labelX, y, { width: width * 0.2 });
      document.text(formatNairaFromKobo(amount), valueX, y, { width: valueWidth, align: 'right' });
      y += bold ? 26 : 20;
    });

    // The total in words, as it appears on a Nigerian commercial invoice: if the
    // figures are altered after the fact, the words no longer agree and the
    // document is void on its face. Shares `koboToWords` with the printable Form
    // C requisition, so the two can never word an amount differently.
    document.fillColor('#475569').font('Helvetica-Oblique').fontSize(8.5)
      .text(koboToWords(invoice.total_kobo, { currency: 'Naira', subunit: 'Kobo' }), left, y - 6, { width: width * 0.5 });
    y += 12;

    if (invoice.vat_exempt_reason) {
      document.fillColor('#64748b').font('Helvetica').fontSize(8)
        .text(`VAT exemption reason: ${invoice.vat_exempt_reason}`, left, y + 4, { width });
      y += document.heightOfString(`VAT exemption reason: ${invoice.vat_exempt_reason}`, { width, fontSize: 8 }) + 10;
    }
    if (invoice.notes) {
      // The heading already says "NOTES / TERMS"; the body should not repeat it.
      const noteBody = sanitizePdfText(String(invoice.notes).replace(/^notes\s*\/\s*terms\s*:\s*/i, ''), { maxLength: 1000 });
      const noteText = noteBody || sanitizePdfText(invoice.notes, { maxLength: 1000 });
      const noteHeight = document.heightOfString(noteText, { width, fontSize: 9 });
      if (y + noteHeight + 35 > document.page.height - document.page.margins.bottom) {
        document.addPage();
        y = 55;
      }
      document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('NOTES / TERMS', left, y);
      y += 14;
      document.fillColor('#475569').font('Helvetica').fontSize(9).text(noteText, left, y, { width });
      y += noteHeight + 10;
    }

    if (y + 40 > document.page.height - document.page.margins.bottom) {
      document.addPage();
      y = 55;
    }
    document.moveTo(left, y + 5).lineTo(right, y + 5).strokeColor('#cbd5e1').lineWidth(0.75).stroke();
    document.fillColor('#475569').font('Helvetica-Bold').fontSize(8)
      .text(companyName, left, y + 13, { width });
    document.fillColor('#64748b').font('Helvetica').fontSize(8)
      .text('This invoice requests payment; it is not proof of payment.', left, y + 27, { width });
    // Bank details are in the payment panel beside the totals above; repeating
    // them at the foot of every page is how two invoices end up with two
    // different account numbers.

    // Page stamp on every page. `bottom` is zeroed while stamping so PDFKit does
    // not treat the footer as overflow and start another page.
    const range = document.bufferedPageRange();
    for (let index = 0; index < range.count; index += 1) {
      document.switchToPage(range.start + index);
      const pageBottom = document.page.margins.bottom;
      document.page.margins.bottom = 0;
      const stampY = document.page.height - 40;
      document.moveTo(left, stampY - 6).lineTo(right, stampY - 6)
        .strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      document.fillColor('#94a3b8').font('Helvetica').fontSize(7.5)
        .text(`${companyName} · ${invoice.invoice_number}`, left, stampY, { width: width * 0.6, lineBreak: false });
      if (range.count > 1) {
        document.text(`Page ${index + 1} of ${range.count}`, left, stampY, { width, align: 'right', lineBreak: false });
      }
      document.page.margins.bottom = pageBottom;
    }

    document.end();
  });
}
