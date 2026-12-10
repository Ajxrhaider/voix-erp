/**
 * Staff Import
 *
 * Shared UI building block reused across modules.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useRef, useState } from 'react';

// The spreadsheet stays in this browser until an administrator confirms import.
export default function StaffImport({ authFetch, refreshSystemData }) {
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const pending = useRef(false);

  async function loadFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    setRows([]); setError(''); setStatus('');
    if (!file) return;
    if (!/\.(csv|xlsx|xls)$/i.test(file.name) || file.size > 1024 * 1024) {
      setError('Choose a CSV, XLS or XLSX file no larger than 1 MB.'); return;
    }
    try {
      const XLSX = await import('xlsx');
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellFormula: false });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      if (!sheet || !sheet['!ref']) throw new Error('The first sheet is empty.');
      const range = XLSX.utils.decode_range(sheet['!ref']);
      if (range.e.r - range.s.r > 50 || range.e.c - range.s.c > 30) throw new Error('Use at most 50 staff rows and 31 columns on the first sheet.');
      const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
      // Normalize common roster headers, but never infer roles or credentials.
      const aliases = { 'full name': 'fullname', 'employee name': 'fullname', 'staff name': 'fullname', 'name': 'fullname', 'user name': 'username', 'email address': 'email', 'role': 'roles' };
      const headers = data[0].map((value) => {
        const header = String(value).trim().toLowerCase();
        return aliases[header] || header;
      });
      const required = ['fullname', 'username', 'password', 'roles'];
      if (new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length || required.some((header) => !headers.includes(header))) throw new Error('The first row must have unique fullname, username, password and roles columns.');
      const values = data.slice(1).filter((row) => row.some((value) => String(value).trim())).map((row) => {
        const get = (key) => String(row[headers.indexOf(key)] || '').trim();
        return { fullname: get('fullname'), username: get('username'), password: String(row[headers.indexOf('password')] || ''), roles: get('roles').split(';').map((role) => role.trim()).filter(Boolean), email: get('email'), department: get('department') };
      });
      if (!values.length || values.length > 50) throw new Error('The file must contain 1 to 50 staff rows.');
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
      setRows([]);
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
    <label className="block text-sm font-bold text-slate-900">Staff file (CSV, XLS or XLSX)
      <input type="file" accept=".csv,.xls,.xlsx" disabled={busy || uncertain} onChange={loadFile} className="mt-2 block max-w-full text-sm" />
    </label>
    {error && <p role="alert" className="text-sm font-semibold text-red-800">{error}</p>}
    {status && <p role="status" className="text-sm font-semibold text-emerald-800">{status}</p>}
    {rows.length > 0 && <><p className="text-sm font-bold">Review {rows.length} accounts before creating them. Passwords are not displayed.</p>
      <div className="max-h-64 overflow-auto"><table className="min-w-[500px] w-full text-left text-sm"><thead><tr><th>Name</th><th>Username</th><th>Email</th><th>Department</th><th>Roles</th></tr></thead><tbody>{rows.map((row, i) => <tr key={i}><td>{row.fullname}</td><td>{row.username}</td><td>{row.email}</td><td>{row.department || 'General'}</td><td>{row.roles.join(', ')}</td></tr>)}</tbody></table></div>
      <button type="button" disabled={busy || uncertain} onClick={submit} className="min-h-11 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Importing…' : `Create ${rows.length} accounts`}</button></>}
    {uncertain && <p className="text-sm font-semibold">Do not retry until you have verified the directory. Reload this page only after review.</p>}
  </section>;
}
