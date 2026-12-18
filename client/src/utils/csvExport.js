/**
 * CSV export
 *
 * Turns a set of rows into a spreadsheet-safe CSV. Values that look like
 * formulas (=, +, -, @) are prefixed so spreadsheet apps render them as data,
 * not as computed expressions — a stray '=' in a customer name must never
 * become a formula. Circular structures degrade to '[Circular]' instead of
 * throwing, and unreadable cells degrade to '[unavailable]'.
 */
const FORMULA_PREFIX = /^[\s\uFEFF]*[=+\-@]/u;

function valueForColumn(row, column) {
  try {
    if (typeof column?.value === 'function') return column.value(row);
    if (typeof column?.key === 'string') return row?.[column.key];
  } catch {
    return '[unavailable]';
  }
  return '';
}

function normalizeCellValue(value, ancestors = new WeakSet()) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (Array.isArray(value)) {
    if (ancestors.has(value)) return '[Circular]';
    ancestors.add(value);
    const text = value.map((entry) => normalizeCellValue(entry, ancestors)).join('; ');
    ancestors.delete(value);
    return text;
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value) ?? '[unavailable]';
    } catch {
      return '[unavailable]';
    }
  }
  return String(value);
}

function escapeCsvCell(value) {
  const text = normalizeCellValue(value);
  const safeText = typeof value !== 'number' && FORMULA_PREFIX.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

export function serializeCsv(rows, columns) {
  if (!Array.isArray(columns) || columns.length === 0) return '\uFEFF';
  const records = [
    columns.map((column) => escapeCsvCell(column.label || column.key || '')),
    ...(Array.isArray(rows) ? rows : []).map((row) => columns.map((column) => escapeCsvCell(valueForColumn(row, column))))
  ];
  return `\uFEFF${records.map((record) => record.join(',')).join('\r\n')}\r\n`;
}

export function normalizeCsvFilename(filename) {
  const basename = String(filename || 'export')
    .normalize('NFKD')
    .split(/[\\/]/)
    .pop()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^\.+/, '')
    .slice(0, 100);
  const safeBasename = basename || 'export';
  return safeBasename.toLowerCase().endsWith('.csv') ? safeBasename : `${safeBasename}.csv`;
}
