/**
 * HR
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useState, useContext, useMemo, useRef } from 'react';
import { AppContext } from '../context/AppContext';
import { useFeedback } from '../components/feedback/FeedbackProvider.jsx';
import { Users, UserPlus, Search, X, KeyRound, ShieldCheck } from 'lucide-react';
import StaffImport from '../components/StaffImport.jsx';
import ModuleLayout from '../components/layout/ModuleLayout.jsx';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';

const AVAILABLE_ROLES = ['GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber', 'Fiber', 'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'];
const PRIVILEGED_ROLES = new Set(['GM', 'Management', 'Dev', 'Admin']);
const createEmptyStaffForm = () => ({ fullname: '', username: '', email: '', password: '', roles: [], department: 'Commercial' });

export default function HR() {
  const { staff, authFetch, refreshSystemData, hasRole } = useContext(AppContext);
  const { notify } = useFeedback();
  const canManagePrivilegedRoles = hasRole(['Management']);
  const assignableRoles = canManagePrivilegedRoles
    ? AVAILABLE_ROLES
    : AVAILABLE_ROLES.filter((role) => !PRIVILEGED_ROLES.has(role));
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState(createEmptyStaffForm);
  const [editingRolesFor, setEditingRolesFor] = useState(null);
  const [resetFor, setResetFor] = useState(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [resetError, setResetError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Escape closes whichever HR dialog is on top (role editor first if both are open);
  // each dialog's ref focuses the first editable field on open and restores focus on close.
  const rolesDialogRef = useRef(null);
  const registerDialogRef = useRef(null);
  const resetDialogRef = useRef(null);
  useEscapeToClose(Boolean(editingRolesFor), () => setEditingRolesFor(null), { containerRef: rolesDialogRef });
  useEscapeToClose(isModalOpen, () => { setIsModalOpen(false); setFormData(createEmptyStaffForm()); }, { containerRef: registerDialogRef });
  useEscapeToClose(Boolean(resetFor), () => { setResetFor(null); setResetPassword(''); setResetConfirm(''); setResetError(''); }, { enabled: !isResetting, containerRef: resetDialogRef });

  const filteredStaff = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return staff.filter((person) => !query || [person.id, person.fullname, person.email, person.username, person.department, ...(person.roles || [])]
      .some((value) => String(value || '').toLocaleLowerCase().includes(query)));
  }, [searchQuery, staff]);

  const kpis = useMemo(() => [
    { title: "Total Staff", value: staff.length, color: "text-slate-900" },
    { title: "Active Personnel", value: staff.filter(s => s.is_active).length, color: "text-emerald-700" },
    { title: "Field Technicians", value: staff.filter(s => s.roles?.includes('Fiber')).length, color: "text-amber-700" },
    { title: "Management", value: staff.filter(s => s.roles?.includes('Management') || s.roles?.includes('GM')).length, color: "text-purple-700" }
  ], [staff]);

  const toggleRole = (role) => {
    setFormData(prev => ({
      ...prev,
      roles: prev.roles.includes(role) ? prev.roles.filter(r => r !== role) : [...prev.roles, role]
    }));
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    if (formData.roles.length === 0) {
      notify('Select at least one role for the new staff member.', { type: 'error' });
      return;
    }

    try {
      const response = await authFetch('/api/auth/staff', { method: 'POST', body: JSON.stringify(formData) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Staff account could not be created.');

      setIsModalOpen(false);
      setFormData(createEmptyStaffForm());
      await refreshSystemData();
      notify('Staff account created.', { type: 'success' });
    } catch (error) {
      notify(error.message || 'Staff account could not be created.', { type: 'error' });
    }
  };

  const saveRoles = async (id) => {
    try {
      const response = await authFetch(`/api/auth/staff/${encodeURIComponent(id)}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ roles: editingRolesFor.roles })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Staff roles could not be updated.');

      setEditingRolesFor(null);
      await refreshSystemData();
      notify('Staff roles updated.', { type: 'success' });
    } catch (error) {
      notify(error.message || 'Staff roles could not be updated.', { type: 'error' });
    }
  };

  // Reset an account's password. The server hashes the new password, revokes
  // every live session for the target, and writes an audit event. Passwords are
  // never displayed after entry — the operator hands the new credential over
  // to the user through whatever channel they trust.
  const resetPasswordAction = async () => {
    if (!resetFor || isResetting) return;
    if (resetPassword !== resetConfirm) {
      setResetError('Both passwords must match.');
      return;
    }
    if (resetPassword.length < 12) {
      setResetError('Use at least 12 characters.');
      return;
    }
    setIsResetting(true);
    setResetError('');
    try {
      const response = await authFetch(`/api/auth/staff/${encodeURIComponent(resetFor.id)}/password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: resetPassword })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Password could not be reset.');
      setResetFor(null); setResetPassword(''); setResetConfirm('');
      notify(result.message || 'Password reset.', { type: 'success' });
    } catch (error) {
      setResetError(error.message || 'Password could not be reset.');
    } finally {
      setIsResetting(false);
    }
  };

  return (
    // HR previously carried its own hand-rolled dark header while every other
    // module used ModuleLayout, so its hero, CSV export and print control did
    // not match the rest of the app (and its heading sat inside a card instead
    // of the documented module hero). It now uses the shared layout so the
    // directory gets the same header, export and print behaviour as CRM.
    <ModuleLayout
      title="Human Resources"
      subtitle="Manage the staff directory, employee IDs, and system role access."
      icon={<Users aria-hidden="true" className="h-6 w-6" />}
      csvExport={{
        filename: 'staff-directory',
        rows: filteredStaff,
        columns: [
          { label: 'Staff ID', key: 'id' },
          { label: 'Full name', key: 'fullname' },
          { label: 'Email', key: 'email' },
          { label: 'Roles', value: (person) => (person.roles || []).join('; ') }
        ]
      }}
      print={{ title: 'Staff directory' }}
      headerActions={hasRole(['HR', 'Management', 'GM', 'Dev']) && (
        <button type="button" onClick={() => setIsModalOpen(true)} className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-500 sm:w-auto">
          <UserPlus aria-hidden="true" className="h-4 w-4" /> Add Staff
        </button>
      )}
    >

      {hasRole(['HR', 'Management', 'GM', 'Dev']) && <StaffImport authFetch={authFetch} refreshSystemData={refreshSystemData} />}

      <div className="erp-readable-list grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        {kpis.map(k => (
          <div key={k.title} className="bg-white p-4 rounded-xl shadow-sm border border-slate-200">
            <p className="text-xs font-semibold text-slate-600 uppercase tracking-wider">{k.title}</p>
            <p className={`text-2xl font-bold mt-1 ${k.color}`}>{k.value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:flex-row sm:items-center">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">Search staff directory</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input type="search" aria-label="Search staff directory" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search staff name, ID, email, or role" className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-voix-500" />
        </label>
        <p className="shrink-0 text-xs font-semibold text-slate-600" role="status" aria-live="polite">Showing {filteredStaff.length} of {staff.length} staff</p>
        {searchQuery && <button type="button" onClick={() => setSearchQuery('')} className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700"><X aria-hidden="true" className="h-3.5 w-3.5" /> Clear</button>}
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-x-auto custom-scrollbar w-full">
        <table className="erp-readable-table w-full text-left text-sm min-w-[700px]">
          <thead className="bg-slate-50 border-b border-slate-200">
            <tr>
              <th className="p-3 text-slate-900 font-bold">Staff ID</th>
              <th className="p-3 text-slate-900 font-bold">Name & Email</th>
              <th className="p-3 text-slate-900 font-bold">Assigned Roles</th>
              <th className="p-3 text-right text-slate-900 font-bold">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredStaff.map(s => (
              <tr key={s.id} className="hover:bg-slate-50 transition">
                <td className="p-3 font-mono font-bold text-slate-600 whitespace-nowrap">{s.id}</td>
                <td className="p-3">
                  <p className="font-bold text-slate-900">{s.fullname}</p>
                  <p className="text-xs text-slate-600">{s.email}</p>
                </td>
                <td className="p-3">
                  <div className="flex flex-wrap gap-1">
                    {(s.roles || []).map(r => <span key={r} className="px-2 py-0.5 bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-800 rounded shadow-sm">{r}</span>)}
                  </div>
                </td>
                <td className="p-3">
                  {hasRole(['HR', 'Management', 'GM', 'Dev'])
                    && (canManagePrivilegedRoles || !(s.roles || []).some((role) => PRIVILEGED_ROLES.has(role))) && (
                      <div className="flex flex-wrap justify-end gap-2">
                        <button type="button" onClick={() => setEditingRolesFor(s)} className="text-xs font-bold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-300 px-3 py-1.5 rounded transition shadow-sm">Edit Roles</button>
                        <button type="button" onClick={() => { setResetFor(s); setResetPassword(''); setResetConfirm(''); setResetError(''); }} aria-label={`Reset password for ${s.fullname}`} className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 px-3 py-1.5 rounded transition shadow-sm"><KeyRound aria-hidden="true" className="h-3.5 w-3.5" /> Reset password</button>
                      </div>
                    )}
                </td>
              </tr>
            ))}
            {filteredStaff.length === 0 && <tr><td colSpan={4} className="p-8 text-center text-sm font-medium text-slate-600">{staff.length === 0 ? 'No staff records are available.' : 'No staff records match this search.'}</td></tr>}
          </tbody>
        </table>
      </div>

      {/* Role Assignment Modal */}
      {editingRolesFor && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={rolesDialogRef} role="dialog" aria-modal="true" aria-labelledby="hr-roles-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="hr-roles-title" className="font-bold text-lg mb-4 text-slate-900 border-b border-slate-200 pb-2">Edit Roles for {editingRolesFor.fullname}</h3>
            <div className="grid grid-cols-2 gap-2 bg-slate-50 p-3 rounded-lg border border-slate-300 h-48 overflow-y-auto custom-scrollbar">
              {assignableRoles.map(role => (
                <label key={role} className="flex items-center gap-2 text-[11px] sm:text-xs font-bold text-slate-900 cursor-pointer">
                  <input type="checkbox" checked={(editingRolesFor.roles || []).includes(role)}
                    onChange={() => {
                      const roles = editingRolesFor.roles || [];
                      setEditingRolesFor({ ...editingRolesFor, roles: roles.includes(role) ? roles.filter(r => r !== role) : [...roles, role] });
                    }} className="rounded text-emerald-600 border-slate-400 w-4 h-4" /> {role}
                </label>
              ))}
            </div>
            <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-4">
              <button type="button" onClick={() => setEditingRolesFor(null)} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
              <button type="button" onClick={() => saveRoles(editingRolesFor.id)} className="px-4 py-2.5 sm:py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Save Roles</button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Password Modal — an administrative act, so its text says exactly what it does: the new credential is not shown anywhere, and every live session for the target is revoked. */}
      {resetFor && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={resetDialogRef} role="dialog" aria-modal="true" aria-labelledby="hr-reset-title" aria-busy={isResetting} className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <div className="flex items-center gap-2 mb-4 border-b border-slate-200 pb-2">
              <KeyRound aria-hidden="true" className="h-5 w-5 text-amber-600" />
              <h3 id="hr-reset-title" className="font-bold text-lg text-slate-900">Reset password — {resetFor.fullname}</h3>
            </div>
            <p className="mb-4 text-sm text-slate-700">Choose a new password for this account. Live sign-in sessions will be signed out; the new password is never shown or stored here.</p>
            {resetError && <p role="alert" className="mb-3 text-sm font-semibold text-red-800">{resetError}</p>}
            <form onSubmit={(e) => { e.preventDefault(); resetPasswordAction(); }} className="space-y-4" aria-busy={isResetting}>
              <div>
                <label htmlFor="hr-reset-password" className="block text-[10px] font-bold mb-1 text-slate-900">New password</label>
                <input
                  id="hr-reset-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                  disabled={isResetting}
                  placeholder="Use at least 12 characters"
                  aria-describedby="hr-reset-password-help"
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400"
                />
                <p id="hr-reset-password-help" className="mt-1 text-xs text-slate-500">At least 12 characters; the password must fit bcrypt’s 72-byte limit.</p>
              </div>
              <div>
                <label htmlFor="hr-reset-password-confirm" className="block text-[10px] font-bold mb-1 text-slate-900">Confirm new password</label>
                <input
                  id="hr-reset-password-confirm"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                  disabled={isResetting}
                  placeholder="Re-enter the new password"
                  value={resetConfirm}
                  onChange={(e) => setResetConfirm(e.target.value)}
                  className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400"
                />
              </div>
              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-2 border-t border-slate-200 mt-2">
                <button type="button" disabled={isResetting} onClick={() => { setResetFor(null); setResetPassword(''); setResetConfirm(''); setResetError(''); }} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                <button type="submit" disabled={isResetting} className="inline-flex items-center justify-center gap-2 px-4 py-2.5 sm:py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg text-sm w-full sm:w-auto transition shadow-sm disabled:opacity-60">{isResetting ? 'Resetting…' : 'Reset password'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Staff Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 z-50">
          <div ref={registerDialogRef} role="dialog" aria-modal="true" aria-labelledby="hr-register-title" className="bg-white rounded-xl p-4 sm:p-6 w-[95%] sm:w-full max-w-md max-h-[90vh] overflow-y-auto custom-scrollbar shadow-2xl">
            <h3 id="hr-register-title" className="font-bold text-lg mb-4 border-b border-slate-200 pb-2 text-slate-900">Register New Staff</h3>
            <form onSubmit={handleRegister} className="space-y-4">
              <div><label htmlFor="pages-hr-1" className="text-[10px] font-bold block mb-1 text-slate-900">Full Name</label><input id="pages-hr-1" type="text" required placeholder="Full Name" onChange={e => setFormData({...formData, fullname: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              <div><label htmlFor="pages-hr-2" className="text-[10px] font-bold block mb-1 text-slate-900">Username</label><input id="pages-hr-2" type="text" required placeholder="Username" onChange={e => setFormData({...formData, username: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              <div><label htmlFor="pages-hr-3" className="text-[10px] font-bold block mb-1 text-slate-900">Email Address</label><input id="pages-hr-3" type="email" placeholder="Email Address" onChange={e => setFormData({...formData, email: e.target.value})} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400" /></div>
              <div>
                <label htmlFor="hr-new-staff-password" className="text-[10px] font-bold block mb-1 text-slate-900">Password</label>
                <input
                  id="hr-new-staff-password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                  placeholder="Password"
                  aria-describedby="hr-new-staff-password-help"
                  onChange={e => setFormData({ ...formData, password: e.target.value })}
                  className="w-full border border-slate-300 p-2.5 rounded-lg text-sm bg-slate-50 text-slate-900 placeholder-slate-400"
                />
                <p id="hr-new-staff-password-help" className="mt-1 text-xs leading-5 text-slate-600">
                  Use at least 12 characters; the password must fit bcrypt’s 72-byte limit.
                </p>
              </div>
              
              <div className="pt-2">
                <label className="text-[11px] sm:text-xs font-bold text-slate-900 block mb-2">Assign Operational Roles</label>
                <div className="grid grid-cols-2 gap-2 bg-slate-50 p-3 rounded-lg border border-slate-300 h-32 overflow-y-auto custom-scrollbar">
                  {assignableRoles.map(role => (
                    <label key={role} className="flex items-center gap-2 text-[11px] sm:text-xs font-bold text-slate-900 cursor-pointer">
                      <input type="checkbox" checked={formData.roles.includes(role)} onChange={() => toggleRole(role)} className="rounded text-emerald-600 border-slate-400 w-4 h-4" /> {role}
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-4 border-t border-slate-200 mt-2">
                <button type="button" onClick={() => { setIsModalOpen(false); setFormData(createEmptyStaffForm()); }} className="bg-slate-200 hover:bg-slate-300 text-slate-900 font-bold px-4 py-2.5 sm:py-2 rounded-lg text-sm w-full sm:w-auto transition shadow-sm">Cancel</button>
                <button type="submit" className="px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-sm shadow-sm w-full sm:w-auto transition">Generate EMP ID</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </ModuleLayout>
  );
}
