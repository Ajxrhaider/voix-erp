/**
 * Staff Import
 *
 * Drags a roster file (CSV, XLS or XLSX) into the app and creates staff accounts.
 *
 * Design rules, each one deliberate:
 *
 * 1. **The roster is validated in the browser, all-or-nothing.** A file that
 *    does not parse becomes an error with the actual headers found, not a
 *    half-imported directory of one good row and nine unknowns.
 * 2. **The header row is located, not assumed.** Real sheets start with a
 *    title line, a report-generated stamp or a blank row; a sheet whose real
 *    header is on row two was previously rejected as invalid because the
 *    parse always looked at row one and reported the same message for every
 *    possible cause. The importer now scans the first ten rows, finds the row
 *    that carries the required columns, and reports precisely what is missing
 *    otherwise.
 * 3. **Passwords never travel outside the review step.** The sheet is parsed
 *    into memory, shown back for review with passwords masked, and only
 *    submitted after the operator confirms. Nothing goes anywhere silently.
 * 4. **Nothing is guessed.** If the file does not contain the required columns
 *    the import refuses; it does not invent a column or silently import a
 *    partial roster.
 */
import React, { useRef, useState } from 'react';
import { Upload } from 'lucide-react';

const REQUIRED_COLUMNS = ['fullname', 'username', 'password', 'roles'];
const MAX_ROWS = 50;
const MAX_COLUMNS = 30;
const HEADER_SCAN_ROWS = 10;

// Header aliases, written in the *normalised* form (see normalizeHeader):
// lowercase, punctuation collapsed to spaces, diacritics stripped. Real
// exports say "Full Name", "Employee Name", "Staff Name", "User Name",
// "Password(s)", "Role"/"Roles" and "Email Address" — one alias table must
// cover all of them.
const COLUMN_ALIASES = {
  fullname: ['fullname', 'full name', 'name', 'employee name', 'staff name', 'personnel name'],
  username: ['username', 'user name', 'login', 'login id', 'account name', 'user'],
  password: ['password', 'passwords', 'pass', 'passwd', 'pwd', 'initial password', 'initial pw'],
  roles: ['roles', 'role', 'designation', 'job title', 'position', 'title', 'access level'],
  email: ['email', 'email address', 'e mail', 'e mail address', 'mail'],
  department: ['department', 'unit', 'team', 'division']
};

function normalizeHeader(value) {
  return String(value ?? '')
    .replace(/\uFEFF/g, '') // strip a UTF-8 byte-order mark from the first cell
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Maps a normalized header cell to its target column ('fullname', …) or null.
function resolveAlias(normalized) {
  for (const [target, aliases] of Object.entries(COLUMN_ALIASES)) {
    if (aliases.includes(normalized)) return target;
  }
  return null;
}

// Find the header row. Scans the first ten rows of the sheet and returns the
// first row that carries any recognized column name, so a sheet that starts
// with a title line, a stamp or a blank row still finds its header row on row
// two instead of being rejected with "the file could not be read". Rows with
// no recognized column at all never become the header: those are title rows.
function findHeaderRow(rows) {
  const scan = Math.min(HEADER_SCAN_ROWS, rows.length);
  let bestIndex = -1;
  let bestScore = 0;
  for (let index = 0; index < scan; index += 1) {
    const cells = (rows[index] || []).map((cell) => normalizeHeader(cell));
    const found = new Set();
    for (const cell of cells) {
      const target = resolveAlias(cell);
      if (target) found.add(target);
    }
    const score = REQUIRED_COLUMNS.filter((column) => found.has(column)).length;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }
  return bestIndex >= 0 ? bestIndex : null;
}

export default function StaffImport({ authFetch, refreshSystemData }) {
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const pending = useRef(false);

  async function loadFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    setRows([]); setError(''); setStatus(''); setFileName('');
    if (!file) return;
    if (!/\.(csv|xlsx|xls)$/i.test(file.name) || file.size > 1024 * 1024) {
      setError('Choose a CSV, XLS or XLSX file no larger than 1 MB.'); return;
    }
    setFileName(file.name);
    try {
      const XLSX = await import('xlsx');
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellFormula: false });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      if (!sheet || !sheet['!ref']) throw new Error('The first sheet is empty.');
      const range = XLSX.utils.decode_range(sheet['!ref']);
      if (range.e.r - range.s.r > MAX_ROWS || range.e.c - range.s.c > MAX_COLUMNS) throw new Error(`Use at most ${MAX_ROWS} staff rows and ${MAX_COLUMNS + 1} columns on the first sheet.`);
      const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });

      const headerIndex = findHeaderRow(data);
      if (headerIndex === null) {
        const seen = data.slice(0, Math.min(HEADER_SCAN_ROWS, data.length))
          .map((row) => (row || []).map((cell) => String(cell ?? '').trim()).filter(Boolean).join(' | '))
          .filter(Boolean)
          .slice(0, 3)
          .join('  ➠  ');
        throw new Error(`The roster must start with a header row carrying fullname, username, password and roles columns. First rows found: ${seen || '(empty)'}.`);
      }

      const normalized = (data[headerIndex] || []).map((cell) => normalizeHeader(cell));
      const targets = normalized.map((cell) => resolveAlias(cell) || cell);
      const indexByTarget = new Map();
      for (let column = 0; column < targets.length; column += 1) {
        const target = targets[column];
        if (!target) continue;
        if (!indexByTarget.has(target)) indexByTarget.set(target, column);
      }

      const duplicateRequired = REQUIRED_COLUMNS.filter((column) => {
        const hits = targets.filter((target) => target === column).length;
        return hits > 1;
      });
      if (duplicateRequired.length) {
        const details = duplicateRequired.map((column) => {
          const raws = [...new Set(normalized.map((cell, index) => (targets[index] === column ? String(data[headerIndex][index]).trim() : null)).filter(Boolean))];
          return `${column} (${raws.join(', ')})`;
        }).join('; ');
        throw new Error(`The header row must have unique fullname, username, password and roles columns. Duplicate: ${details}.`);
      }
      const missing = REQUIRED_COLUMNS.filter((column) => !indexByTarget.has(column));
      if (missing.length) {
        const found = [...indexByTarget.keys()].join(', ') || '(none recognized)';
        throw new Error(`The header row must have unique fullname, username, password and roles columns. Missing: ${missing.join(', ')}. Found: ${found}.`);
      }

      const get = (row, key) => String(row[indexByTarget.get(key)] ?? '').replace(/\uFEFF/g, '').trim();
      const values = data.slice(headerIndex + 1).filter((row) => row.some((value) => String(value).trim())).map((row) => ({
        fullname: get(row, 'fullname'),
        username: get(row, 'username'),
        password: String(row[indexByTarget.get('password')] ?? ''),
        roles: get(row, 'roles').split(';').map((role) => role.trim()).filter(Boolean),
        email: get(row, 'email'),
        department: get(row, 'department')
      }));

      if (!values.length || values.length > MAX_ROWS) throw new Error(`The file must contain 1 to ${MAX_ROWS} staff rows.`);
      setRows(values);
    } catch (failure) { setError(failure.message || 'The file could not be read.'); }
  }

  async function submit() {
    if (pending.current || !rows.length || uncertain) return;
    pending.current = true; setBusy(true); setError(''); setStatus('');
    try {
      const { response, body } = await authFetch('/api/auth/staff/import', {
        method: 'POST', body: JSON.stringify({ rows }),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408) setError(body.message || 'Import was rejected.');
        else { setUncertain(true); setError('Import outcome is unknown. Review the staff directory before attempting another import.'); }
        return;
      }
      if (!Number.isInteger(body.count) || body.count !== rows.length) throw new Error('Invalid response');
      setRows([]); setFileName('');
      setStatus(`${body.count} staff accounts created. ${(body.warnings || []).join(' ')}`);
      try { await refreshSystemData(); } catch { setStatus(`${body.count} staff accounts created. Refresh the directory to see them.`); }
    } catch {
      setUncertain(true); setError('Import outcome is unknown. Review the staff directory before attempting another import.');
    } finally { pending.current = false; setBusy(false); }
  }

  return <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3" aria-labelledby="staff-import-title">
    <h2 id="staff-import-title" className="font-bold text-slate-900">Import staff accounts</h2>
    <p className="text-sm text-slate-700">First sheet: fullname, username, password, roles; optional email and department. Separate roles with semicolons. Up to 50 rows; all rows must be valid or none are created. Passwords require at least 12 characters and at most 72 UTF-8 bytes. Accounts are active immediately; no forced password change is provided. Handle and delete credential files securely.</p>
    <p className="text-sm text-slate-700">Use exact ERP role names. HR cannot assign privileged roles. Existing usernames or emails are never updated.</p>
    <div className="flex flex-wrap items-center gap-3">
      <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border-2 border-emerald-700 bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700 focus-within:ring-2 focus-within:ring-emerald-500 focus-within:ring-offset-2">
        <Upload aria-hidden="true" className="h-4 w-4" />
        Choose staff file
        <input type="file" accept=".csv,.xls,.xlsx" disabled={busy || uncertain} onChange={loadFile} className="sr-only" aria-label="Staff file (CSV, XLS or XLSX)" />
      </label>
      {fileName && <p className="text-xs font-semibold text-slate-600" role="status">Selected: {fileName}</p>}
    </div>
    {error && <p role="alert" className="text-sm font-semibold text-red-800">{error}</p>}
    {status && <p role="status" className="text-sm font-semibold text-emerald-800">{status}</p>}
    {rows.length > 0 && <><p className="text-sm font-bold">Review {rows.length} accounts before creating them. Passwords are not displayed.</p>
      <div className="max-h-64 overflow-auto"><table className="min-w-[500px] w-full text-left text-sm"><thead><tr><th>Name</th><th>Username</th><th>Email</th><th>Department</th><th>Roles</th></tr></thead><tbody>{rows.map((row, i) => <tr key={i}><td>{row.fullname}</td><td>{row.username}</td><td>{row.email}</td><td>{row.department || 'General'}</td><td>{row.roles.join(', ')}</td></tr>)}</tbody></table></div>
      <button type="button" disabled={busy || uncertain} onClick={submit} className="min-h-11 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Importing…' : `Create ${rows.length} accounts`}</button></>}
    {uncertain && <p className="text-sm font-semibold">Do not retry until you have verified the directory. Reload this page only after review.</p>}
  </section>;
}
