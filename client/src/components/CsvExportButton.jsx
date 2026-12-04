import React from 'react';
import { Download } from 'lucide-react';
import { normalizeCsvFilename, serializeCsv } from '../utils/csvExport.js';

export default function CsvExportButton({
  rows = [],
  columns = [],
  filename = 'export.csv',
  label = 'Export CSV',
  className = ''
}) {
  const canExport = Array.isArray(rows) && rows.length > 0 && Array.isArray(columns) && columns.length > 0;

  const handleExport = () => {
    if (!canExport) return;
    const blob = new Blob([serializeCsv(rows, columns)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = normalizeCsvFilename(filename);
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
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
  );
}
