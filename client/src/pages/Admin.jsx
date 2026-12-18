/**
 * Admin
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Database, LoaderCircle, LockKeyhole, Server, ShieldAlert, Trash2, UserRoundPlus } from 'lucide-react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import DeveloperChangelog from '../components/DeveloperChangelog.jsx';
import PageAccessManager from '../components/Admin/PageAccessManager.jsx';

const RESET_CONFIRMATION = 'WIPE TEST DATA';
// The server revokes every session — including this one — before it answers the
// wipe request, so the socket logs this tab out while the request is still in
// flight and the success panel here never gets to render. The notice is left in
// sessionStorage (which survives the sign-out) so the login screen can say what
// just happened instead of silently bouncing the user there.
const RESET_NOTICE_STORAGE_KEY = 'voix_reset_notice';

export default function Admin() {
  const { user, authFetch, hasRole, logout } = useContext(AppContext);
  const navigate = useNavigate();
  const [resetStatus, setResetStatus] = useState(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [confirmationText, setConfirmationText] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [resetError, setResetError] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetComplete, setResetComplete] = useState(false);
  const redirectTimer = useRef(null);
  const canUseResetControls = hasRole(['Admin', 'Dev', 'Management', 'GM']);

  const loadResetStatus = useCallback(async () => {
    if (!canUseResetControls) return;
    setStatusLoading(true);
    setStatusError('');
    try {
      const response = await authFetch('/api/admin/test-data-reset/status');
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Test reset status could not be loaded.');
      setResetStatus(data);
    } catch (error) {
      setStatusError(error.message || 'Test reset status could not be loaded.');
    } finally {
      setStatusLoading(false);
    }
  }, [authFetch, canUseResetControls]);

  useEffect(() => {
    void loadResetStatus();
    return () => {
      if (redirectTimer.current) window.clearTimeout(redirectTimer.current);
    };
  }, [loadResetStatus]);

  const closeResetDialog = () => {
    if (resetting) return;
    setResetDialogOpen(false);
    setConfirmationText('');
    setCurrentPassword('');
    setResetError('');
  };
  // Escape dismisses the confirmation dialog without running the reset.
  const resetDialogRef = useRef(null);
  useEscapeToClose(resetDialogOpen, closeResetDialog, { enabled: !resetting, containerRef: resetDialogRef });

  const submitReset = async (event) => {
    event.preventDefault();
    setResetError('');
    setResetting(true);
    try {
      sessionStorage.setItem(RESET_NOTICE_STORAGE_KEY, 'Test data was cleared. Sign in again with an existing account.');
      const response = await authFetch('/api/admin/test-data-reset/wipe', {
        method: 'POST',
        body: JSON.stringify({ confirmationText: confirmationText.trim(), currentPassword })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        sessionStorage.removeItem(RESET_NOTICE_STORAGE_KEY);
        throw new Error(data.message || 'Test data could not be reset.');
      }
      setResetDialogOpen(false);
      setResetComplete(true);
      setConfirmationText('');
      setCurrentPassword('');
      redirectTimer.current = window.setTimeout(() => {
        logout();
        navigate('/login', { replace: true });
      }, 1600);
    } catch (error) {
      setResetError(error.message || 'Test data could not be reset.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <ModuleLayout
      print
      title="IT Admin Center"
      subtitle="System configuration, access controls, and development tools"
      icon={<Server className="w-6 h-6" />}
    >
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className="rounded-xl border border-slate-800 bg-slate-900 p-5 text-white shadow-md sm:p-6">
          <div className="mb-4 flex items-center gap-3">
            <Database className="h-6 w-6 text-emerald-400" />
            <h3 className="text-lg font-bold">Database architecture (SQLite)</h3>
          </div>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <div className="rounded-lg bg-slate-800/80 p-3">
              <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">Status</dt>
              <dd className="mt-1 font-bold text-emerald-300">Online · WAL mode</dd>
            </div>
            <div className="rounded-lg bg-slate-800/80 p-3">
              <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">ID sequences</dt>
              <dd className="mt-1 font-bold text-slate-100">Managed by the database</dd>
            </div>
            <div className="rounded-lg bg-slate-800/80 p-3">
              <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">Backups</dt>
              <dd className="mt-1 font-bold text-slate-100">Optional · environment configured</dd>
            </div>
          </dl>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4 flex items-center gap-3">
            <ShieldAlert className="h-6 w-6 text-amber-600" />
            <h3 className="text-lg font-bold text-slate-900">Security & access</h3>
          </div>
          <p className="text-sm leading-relaxed text-slate-700">
            Signed in as <strong className="text-slate-950">{user?.fullname || user?.username}</strong>
            {' '}(<span className="font-mono text-xs">{user?.id}</span>). Administrative actions require an authorized role and are checked by the API.
          </p>
        </section>
      </div>

      {canUseResetControls && <PageAccessManager />}

      {canUseResetControls && <DeveloperChangelog authFetch={authFetch} canDraft />}

      <section className="mt-5 rounded-2xl border border-rose-200 bg-white p-5 shadow-sm sm:p-6" aria-labelledby="test-data-reset-title">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="max-w-3xl">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-rose-100 p-2 text-rose-700"><Trash2 className="h-5 w-5" /></div>
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-rose-700">Development and testing</p>
                <h3 id="test-data-reset-title" className="text-lg font-bold text-slate-950">Test data reset</h3>
              </div>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-slate-700">
              The active reset clears customer and NIN records, payments and ledger entries, imports and their archived source files,
              tickets, deployments, inventory, work orders, teams, notifications, and audit history. It keeps all user accounts and roles,
              but revokes existing sessions so everyone must sign in again. Encrypted backup files outside the database are not deleted.
            </p>
            <p className="mt-2 text-sm font-semibold text-amber-800">
              Use only with disposable test data. This action cannot be undone from the app.
            </p>
          </div>
          <button
            type="button"
            onClick={() => { setResetDialogOpen(true); setResetError(''); }}
            disabled={!canUseResetControls || statusLoading || !resetStatus?.enabled || resetComplete}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-rose-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-rose-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-rose-200 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none"
          >
            {statusLoading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            Wipe test data · keep users
          </button>
        </div>

        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm" aria-live="polite">
          {resetComplete ? (
            <p className="font-semibold text-emerald-800">Reset complete. Signing you out; log back in with an existing account.</p>
          ) : statusError ? (
            <p className="font-semibold text-rose-800">{statusError}</p>
          ) : statusLoading ? (
            <p className="text-slate-600">Checking whether the server has enabled test reset…</p>
          ) : resetStatus?.enabled ? (
            <p className="font-semibold text-emerald-800">Enabled. It asks for your current password and the exact typed phrase before clearing anything.</p>
          ) : (
            <p className="text-slate-700">
              Disabled on the server. It is switched off by <code className="rounded bg-white px-1.5 py-0.5 font-mono text-xs">ENABLE_TEST_DATA_RESET=false</code> or by
              {' '}<code className="rounded bg-white px-1.5 py-0.5 font-mono text-xs">APP_ENV=production</code>; remove that setting and restart the API to enable it.
            </p>
          )}
        </div>

        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-slate-100 p-2 text-slate-500"><UserRoundPlus className="h-5 w-5" /></div>
            <div>
              <h4 className="font-bold text-slate-800">Full reset + fresh admin</h4>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">This option is intentionally inactive during development/testing. It will not reset data or accounts.</p>
            </div>
          </div>
          <button type="button" disabled className="min-h-10 shrink-0 cursor-not-allowed rounded-lg border border-slate-300 bg-slate-100 px-4 py-2 text-sm font-bold text-slate-500" title="Not active until development and testing are complete">
            Not active yet
          </button>
        </div>
      </section>

      {resetDialogOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-slate-950/70 p-4" role="presentation">
          <section ref={resetDialogRef} role="dialog" aria-modal="true" aria-labelledby="confirm-test-reset-title" className="my-auto w-full max-w-lg rounded-2xl border border-rose-200 bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-start gap-3">
              <div className="rounded-full bg-rose-100 p-2 text-rose-700"><AlertTriangle className="h-5 w-5" /></div>
              <div>
                <h3 id="confirm-test-reset-title" className="text-lg font-bold text-slate-950">Confirm test-data reset</h3>
                <p className="mt-1 text-sm leading-relaxed text-slate-700">All business, imported, and audit data in this database will be permanently cleared. Existing accounts remain, but all sessions will be signed out. Backups on disk are left untouched.</p>
              </div>
            </div>

            <form onSubmit={submitReset} className="mt-5 space-y-4">
              <label className="block text-sm font-semibold text-slate-800">
                Type <span className="rounded bg-rose-50 px-1.5 py-0.5 font-mono font-bold text-rose-800">{RESET_CONFIRMATION}</span>
                <input
                  autoComplete="off"
                  value={confirmationText}
                  onChange={(event) => setConfirmationText(event.target.value)}
                  aria-invalid={confirmationText.trim() !== '' && confirmationText.trim().toUpperCase() !== RESET_CONFIRMATION}
                  className="mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-950 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-200"
                  required
                />
              </label>
              <label className="block text-sm font-semibold text-slate-800">
                Current password
                <span className="relative mt-1.5 block">
                  <LockKeyhole className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                    className="min-h-11 w-full rounded-lg border border-slate-300 bg-white py-2 pl-10 pr-3 text-sm font-medium text-slate-950 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-200"
                    required
                  />
                </span>
              </label>
              {resetError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{resetError}</p>}
              <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
                <button type="button" onClick={closeResetDialog} disabled={resetting} className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button>
                <button
                  type="submit"
                  disabled={resetting || confirmationText.trim().toUpperCase() !== RESET_CONFIRMATION || !currentPassword}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-rose-700 px-4 py-2 text-sm font-bold text-white hover:bg-rose-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-rose-200 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                >
                  {resetting ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  {resetting ? 'Wiping test data…' : 'Confirm wipe'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </ModuleLayout>
  );
}
