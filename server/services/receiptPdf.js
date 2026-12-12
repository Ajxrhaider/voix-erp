/**
 * receipt Pdf
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import PDFDocument from 'pdfkit';
import { buildInvoiceLetterhead, letterheadSummaryLine, sanitizePdfText } from '../../shared/invoiceLetterhead.js';

const money = (amount) => `NGN ${Number(amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Receipts share the invoice letterhead, so they share its protection against
// spreadsheet error tokens, emoji and placeholder dashes in the branding.
const safeText = (value, fallback = '—') => sanitizePdfText(value, { maxLength: 300 }) || fallback;

export function paymentReceiptNumber(payment) {
  const year = String(payment.entry_date || payment.created_at || new Date().toISOString()).slice(0, 4);
  return `RCPT-${year}-${String(payment.id).padStart(8, '0')}`;
}

export function generatePaymentReceiptPdf(payment) {
  if (!payment || String(payment.type).toLowerCase() !== 'income') {
    throw new Error('A receipt can only be generated for an income ledger entry.');
  }

  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 54, info: { Title: `Payment receipt ${paymentReceiptNumber(payment)}`, Author: process.env.COMPANY_NAME || 'Voix Networks' } });
    const chunks = [];
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    const left = document.page.margins.left;
    const width = document.page.width - left - document.page.margins.right;
    const receiptNo = paymentReceiptNumber(payment);
    const letterhead = buildInvoiceLetterhead({
      company_name: process.env.COMPANY_NAME,
      company_address: process.env.COMPANY_ADDRESS,
      company_email: process.env.COMPANY_EMAIL,
      company_tax_id: process.env.COMPANY_TAX_ID
    });
    const companyName = letterhead.name;
    const companyAddress = letterhead.addressLines.slice(0, 2).join(', ');
    const companyEmail = letterhead.email;
    const taxId = letterhead.taxId;

    document.rect(0, 0, document.page.width, 150).fill('#062c43');
    document.fillColor('#a8f0d1').font('Helvetica-Bold').fontSize(10).text(companyName.toUpperCase(), left, 38, { characterSpacing: 1.5 });
    document.fillColor('#ffffff').font('Helvetica-Bold').fontSize(25).text('PAYMENT RECEIPT', left, 62);
    document.fillColor('#d5e7ef').font('Helvetica').fontSize(10).text(`Receipt number  ${receiptNo}`, left, 104);
    document.text(`Issued  ${new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' })}`, left, 120);

    let y = 184;
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11).text('RECEIVED FROM', left, y);
    y += 20;
    document.font('Helvetica-Bold').fontSize(16).text(safeText(payment.customer_name, 'Customer'), left, y, { width: width * 0.58 });
    document.font('Helvetica').fontSize(10).fillColor('#475569');
    if (payment.voix_no) document.text(`Voix number: ${payment.voix_no}`, left, y + 23);
    if (payment.email) document.text(`Email: ${payment.email}`, left, y + (payment.voix_no ? 39 : 23));

    const rightX = left + width * 0.64;
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text('PAYMENT DETAILS', rightX, 184);
    document.fillColor('#475569').font('Helvetica').fontSize(10);
    document.text(`Payment date: ${safeText(payment.entry_date)}`, rightX, 204);
    document.text(`Method: ${safeText(payment.payment_mode)}`, rightX, 221);
    document.text(`Reference: ${safeText(payment.inv_no)}`, rightX, 238, { width: width * 0.36 });

    y = 300;
    document.moveTo(left, y).lineTo(left + width, y).strokeColor('#cbd5e1').lineWidth(1).stroke();
    y += 16;
    document.fillColor('#64748b').font('Helvetica-Bold').fontSize(9);
    document.text('DESCRIPTION', left, y, { width: width * 0.54 });
    document.text('COVERAGE', left + width * 0.56, y, { width: width * 0.19 });
    document.text('AMOUNT', left + width * 0.76, y, { width: width * 0.24, align: 'right' });
    y += 18;
    document.moveTo(left, y).lineTo(left + width, y).strokeColor('#e2e8f0').stroke();
    y += 12;

    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11).text(safeText(payment.description || payment.category, 'Payment received'), left, y, { width: width * 0.53 });
    document.fillColor('#475569').font('Helvetica').fontSize(9).text(safeText(payment.category), left, y + 17, { width: width * 0.53 });
    const coverage = Number(payment.duration_months || 0) > 0
      ? `${payment.duration_months} month${Number(payment.duration_months) === 1 ? '' : 's'}${payment.next_due_date ? `\nDue ${payment.next_due_date}` : ''}`
      : 'One-time';
    document.font('Helvetica').fontSize(10).text(coverage, left + width * 0.56, y, { width: width * 0.19 });
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11).text(money(payment.gross_amount), left + width * 0.76, y, { width: width * 0.24, align: 'right' });

    y += 86;
    document.moveTo(left, y).lineTo(left + width, y).strokeColor('#cbd5e1').stroke();
    y += 17;
    const labelX = left + width * 0.57;
    const valueX = left + width * 0.76;
    const valueWidth = width * 0.24;
    const totals = [
      ['Net amount', payment.net_amount],
      [`VAT (${Number(payment.vat_rate || 0).toFixed(1)}%)${payment.is_vat_exempt ? ' · exempt' : ''}`, payment.vat_amount],
      ['Total received', payment.gross_amount]
    ];
    totals.forEach(([label, amount], index) => {
      const bold = index === totals.length - 1;
      document.fillColor(bold ? '#0f172a' : '#475569').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 10);
      document.text(label, labelX, y, { width: width * 0.18 });
      document.text(money(amount), valueX, y, { width: valueWidth, align: 'right' });
      y += bold ? 26 : 19;
      if (index === 1) document.moveTo(labelX, y - 5).lineTo(left + width, y - 5).strokeColor('#e2e8f0').stroke();
    });

    const words = money(payment.gross_amount);
    y += 20;
    document.roundedRect(left, y, width, 54, 8).fill('#ecfdf5');
    document.fillColor('#166534').font('Helvetica-Bold').fontSize(9).text('AMOUNT RECEIVED', left + 14, y + 11);
    document.fillColor('#064e3b').font('Helvetica-Bold').fontSize(18).text(words, left + 14, y + 25);

    const footerY = document.page.height - 104;
    document.moveTo(left, footerY).lineTo(left + width, footerY).strokeColor('#cbd5e1').stroke();
    document.fillColor('#475569').font('Helvetica-Bold').fontSize(9).text(companyName, left, footerY + 13);
    const footerDetails = letterheadSummaryLine({ addressLines: letterhead.addressLines.slice(0, 2), email: companyEmail, taxId });
    if (footerDetails) document.font('Helvetica').fontSize(8).text(footerDetails, left, footerY + 27, { width });
    document.font('Helvetica').fontSize(8).text('Computer-generated receipt. Please retain this document for your records.', left, footerY + 48, { width });
    document.end();
  });
}
