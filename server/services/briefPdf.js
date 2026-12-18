/**
 * Operating brief PDF (executive summary)
 *
 * The dashboard already shows the same numbers on screen, but a screenshot
 * carries no letterhead, no date stamp and no way to attach it to a meeting
 * pack. This service turns one structured brief — the same counts the
 * dashboard displays — into a single branded A4 sheet that an executive can
 * print or forward.
 *
 * The service is deliberately pure: it receives a plain object and returns a
 * Buffer, never touching the database or the request. The route is responsible
 * for fetching and gating the data, so the same service can be exercised with
 * synthetic data and a bad input cannot crash a request mid-response.
 *
 * Every string that is printed goes through the shared PDF sanitizer, which
 * strips unprintable characters and spreadsheet error values, so a bad value
 * degrades into a shorter line instead of a black box or an aborted render.
 */
import PDFDocument from 'pdfkit';
import { buildInvoiceLetterhead, sanitizePdfText } from '../../shared/invoiceLetterhead.js';

const safeText = (value, fallback = '—') => sanitizePdfText(value, { maxLength: 400 }) || fallback;

function formatBusinessDate(value) {
  const isoDate = String(value || '').slice(0, 10);
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (!isoDate || Number.isNaN(date.getTime())) return safeText(value, '');
  return date.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * @param {object} brief
 * @param {string} brief.businessDate  YYYY-MM-DD, required — the day the brief covers.
 * @param {string} [brief.generatedAt]  ISO/datetime string of generation time.
 * @param {string} [brief.operator]     Name of the signed-in operator.
 * @param {string} [brief.title]        Sheet title override.
 * @param {Array<{title: string, value: string, detail?: string}>} [brief.metrics]
 *   1–8 tiles rendered in a two-column grid. Titles and values are sanitized.
 * @param {Array<{label: string, value: string, meta?: string}>} [brief.watch]
 *   Up to 8 watch rows rendered as a compact list. `meta` is the small secondary line.
 * @param {string} [brief.watchTitle]   Heading for the watch list (defaults to "What needs a person").
 * @returns {Promise<Buffer>}
 */
export function generateOperatingBriefPdf(brief) {
  return new Promise((resolve, reject) => {
    if (!brief || typeof brief !== 'object') {
      reject(new Error('An operating brief is required to generate the brief.'));
      return;
    }
    const businessDate = String(brief.businessDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      reject(new Error('An operating brief needs a business date (YYYY-MM-DD).'));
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

    const generatedAt = String(brief.generatedAt || '').trim();
    const title = safeText(brief.title, 'OPERATING BRIEF').toUpperCase();
    const operator = safeText(brief.operator, '');
    const metrics = (Array.isArray(brief.metrics) ? brief.metrics : []).slice(0, 8);
    const watch = (Array.isArray(brief.watch) ? brief.watch : []).slice(0, 8);
    const watchTitle = safeText(brief.watchTitle, 'WHAT NEEDS A PERSON').toUpperCase();

    const document = new PDFDocument({
      size: 'A4',
      margin: 50,
      bufferPages: true,
      info: { Title: `${title} - ${businessDate}`, Author: companyName }
    });
    const chunks = [];
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    const left = document.page.margins.left;
    const right = document.page.width - document.page.margins.right;
    const width = right - left;

    // ---- Letterhead ------------------------------------------------------
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(17).text(companyName, left, 46, { width: width * 0.62 });
    if (letterhead.addressLines.length) {
      document.fillColor('#64748b').font('Helvetica').fontSize(8.5)
        .text(letterhead.addressLines.join(', '), left, 68, { width: width * 0.62 });
    }
    const contactLine = [letterhead.email, letterhead.phone].filter(Boolean).join(' · ');
    if (contactLine) {
      document.fillColor('#64748b').font('Helvetica').fontSize(8.5).text(contactLine, left, 88, { width: width * 0.62 });
    }
    document.fillColor('#1e293b').font('Helvetica-Bold').fontSize(15)
      .text(title, left, 46, { width, align: 'right' });
    document.fillColor('#475569').font('Helvetica').fontSize(9)
      .text(`Business date  ${formatBusinessDate(businessDate)}`, left, 68, { width, align: 'right' });
    document.fillColor('#64748b').font('Helvetica').fontSize(8)
      .text(generatedAt ? `Generated ${safeText(generatedAt)}` : 'Generated by the Voix ERP', left, 84, { width, align: 'right' });

    let y = 112;
    document.moveTo(left, y).lineTo(right, y).strokeColor('#0f172a').lineWidth(1.2).stroke();
    y += 18;

    if (operator) {
      document.fillColor('#0f172a').font('Helvetica').fontSize(9)
        .text(`Prepared for ${operator}`, left, y, { width });
      y += 20;
    }

    // ---- Metrics grid ------------------------------------------------------
    document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10)
      .text('SNAPSHOT', left, y, { width });
    y += 16;
    if (metrics.length === 0) {
      document.fillColor('#475569').font('Helvetica-Oblique').fontSize(9)
        .text('No metrics available for this brief.', left, y, { width });
      y += 24;
    } else {
      const tileWidth = (width - 10) / 2;
      const tileHeight = 52;
      const maxY = document.page.height - document.page.margins.bottom - 70;
      let gridY = y;
      // Tiles flow left-to-right, top-to-bottom; when a tile cannot fit the
      // page it breaks cleanly and the grid restarts at the top of the next
      // page, so the watch list below is never pushed off the bottom.
      const drawTile = (metric, x, ty) => {
        document.roundedRect(x, ty, tileWidth, tileHeight, 4).fillAndStroke('#f8fafc', '#e2e8f0');
        document.fillColor('#475569').font('Helvetica-Bold').fontSize(7.5)
          .text(safeText(metric?.title, 'Metric').toUpperCase(), x + 10, ty + 8, { width: tileWidth - 20 });
        document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(14)
          .text(safeText(metric?.value, '—'), x + 10, ty + 22, { width: tileWidth - 20 });
        if (metric?.detail) {
          document.fillColor('#64748b').font('Helvetica').fontSize(7.5)
            .text(safeText(metric.detail), x + 10, ty + 38, { width: tileWidth - 20 });
        }
      };
      const rowCount = Math.ceil(metrics.length / 2);
      for (let row = 0; row < rowCount; row += 1) {
        const tiles = metrics.slice(row * 2, row * 2 + 2);
        if (gridY + tileHeight > maxY) {
          document.addPage();
          gridY = 50;
        }
        tiles.forEach((metric, indexInRow) => {
          const x = left + indexInRow * (tileWidth + 10);
          drawTile(metric, x, gridY);
        });
        gridY += tileHeight + 8;
      }
      y = gridY;
    }

    y += 10;

    // ---- Watch list ---------------------------------------------------------
    function drawWatchHeader(top) {
      document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text(watchTitle, left, top, { width });
      return top + 16;
    }

    y = drawWatchHeader(y);
    if (watch.length === 0) {
      document.fillColor('#475569').font('Helvetica-Oblique').fontSize(9)
        .text('Nothing is waiting on a person right now.', left, y, { width });
      y += 24;
    } else {
      for (const item of watch) {
        if (y + 34 > document.page.height - document.page.margins.bottom - 40) {
          document.addPage();
          y = 50;
          y = drawWatchHeader(y);
        }
        document.moveTo(left, y).lineTo(right, y).strokeColor('#e2e8f0').lineWidth(0.75).stroke();
        y += 5;
        document.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9)
          .text(safeText(item?.label, '—'), left, y, { width: width * 0.6, lineBreak: false });
        document.fillColor('#1e293b').font('Helvetica').fontSize(8.5)
          .text(safeText(item?.value, '—'), left + width * 0.62, y, { width: width * 0.38, align: 'right', lineBreak: false });
        y += 13;
        if (item?.meta) {
          document.fillColor('#64748b').font('Helvetica').fontSize(7.5)
            .text(safeText(item.meta), left, y, { width, lineBreak: false });
          y += 11;
        }
        y += 3;
      }
    }

    // ---- Page stamps ------------------------------------------------------
    const range = document.bufferedPageRange();
    for (let index = 0; index < range.count; index += 1) {
      document.switchToPage(range.start + index);
      const stampY = document.page.height - 38;
      document.moveTo(left, stampY - 8).lineTo(right, stampY - 8).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      document.fillColor('#94a3b8').font('Helvetica').fontSize(7.5)
        .text(`${companyName} · Operating brief (${formatBusinessDate(businessDate)})`, left, stampY, { width: width * 0.6, lineBreak: false });
      if (range.count > 1) {
        document.text(`Page ${index + 1} of ${range.count}`, left, stampY, { width, align: 'right', lineBreak: false });
      }
    }

    document.end();
  });
}
