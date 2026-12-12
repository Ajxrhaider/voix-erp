/**
 * Csv Export Button
 *
 * Shared UI building block reused across modules.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { normalizeCsvFilename, serializeCsv } from '../utils/csvExport.js';

/**
 * A labelled CSV download for the rows currently on screen.
 *
 * Excel does not parse a UTF-8 CSV that begins with a BOM when it is opened by
 * double-click from the Downloads folder *if* the file is labelled `text/csv`
 * only: it falls back to the ANSI code page and mangles any non-ASCII name.
 * `text/csv;charset=utf-8` plus the BOM that `serializeCsv` writes keeps Excel,
 * Numbers and LibreOffice in agreement, which matters because the export is
 * routinely the artefact that gets mailed to a customer.
 */
export default function CsvExportButton({
  rows = [],
  columns = [],
  filename = 'export.csv',
  label = 'Export CSV',
  className = ''
}) {
  const [status, setStatus] = useState('');
  const canExport = Array.isArray(rows) && rows.length > 0 && Array.isArray(columns) && columns.length > 0;

  const handleExport = () => {
    if (!canExport) return;
    let url;
    let link;
    try {
      const blob = new Blob([serializeCsv(rows, columns)], { type: 'text/csv;charset=utf-8' });
      url = URL.createObjectURL(blob);
      link = document.createElement('a');
      link.href = url;
      link.download = normalizeCsvFilename(filename);
      link.hidden = true;
      document.body.appendChild(link);
      link.click();
      setStatus(`CSV download started for ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}.`);
    } catch {
      setStatus('Unable to start CSV download. Please try again.');
    } finally {
      // Release the temporary object URL after the browser has started the download.
      link?.remove();
      if (url) window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };

  return (
    <>
    <button
      type="button"
      onClick={handleExport}
      disabled={!canExport}
      aria-label={`${label} (${Array.isArray(rows) ? rows.length : 0} rows)`}
      title={canExport ? `Download ${rows.length} currently displayed rows as CSV` : 'No rows are available to export'}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-500 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      <Download aria-hidden="true" className="h-4 w-4" />
      {label}
    </button>
    <span aria-live="polite" className={status.startsWith('Unable') ? 'text-xs text-red-700' : 'sr-only'}>{status}</span>
    </>
  );
}
