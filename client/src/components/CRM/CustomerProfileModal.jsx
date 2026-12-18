/**
 * Customer Profile Modal
 *
 * CRM surfaces: customer profile drill-down, downtime credits and network-location scoping.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useCallback, useEffect, useRef } from 'react';
import { useEscapeToClose } from '../../hooks/useEscapeToClose.js';
import { formatDowntimeDateTime, formatDowntimeDuration } from '../../utils/downtime.js';
import { formatMoney as formatMoneyUtil } from '../../utils/money.js';
import {
  AlertTriangle,
  CalendarClock,
  Cable,
  CreditCard,
  Download,
  LoaderCircle,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  Ticket,
  UserRound,
  X
} from 'lucide-react';

const RECEIPT_OBJECT_URL_RELEASE_DELAY_MS = 1_000;

const emptyValue = (value) => value === null || value === undefined || String(value).trim() === '' ? '—' : value;

const formatMoney = (value) => formatMoneyUtil(value, { maximumFractionDigits: 2 });

function formatDate(value) {
  if (!value) return '—';
  const datePart = String(value).slice(0, 10);
  const date = new Date(`${datePart}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

function dueStatus(dateValue, daysNotice = 7) {
  if (!dateValue) return null;
  const date = new Date(`${String(dateValue).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((date.getTime() - today.getTime()) / 86400000);
  if (days < 0) return { label: `Overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`, style: 'bg-rose-100 text-rose-800 border-rose-200' };
  if (days === 0) return { label: 'Due today', style: 'bg-amber-100 text-amber-900 border-amber-200' };
  if (days <= daysNotice) return { label: `Due in ${days} day${days === 1 ? '' : 's'}`, style: 'bg-amber-100 text-amber-900 border-amber-200' };
  return { label: `Due ${formatDate(dateValue)}`, style: 'bg-emerald-100 text-emerald-900 border-emerald-200' };
}

function Detail({ label, value, icon: Icon }) {
  return (
    <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">
        {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
        {label}
      </div>
      <div className="mt-1 break-words text-sm font-semibold text-slate-900">{emptyValue(value)}</div>
    </div>
  );
}

export default function CustomerProfileModal({ customer, profileData, loading, profileError, onRetry, onClose, onRecordPayment, authFetch, hasRole }) {
  const profile = profileData?.customer || customer;
  const request = useCallback((url, options = {}) => {
    if (authFetch) return authFetch(url, options);
    const token = localStorage.getItem('token');
    return fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }
    });
  }, [authFetch]);
  const [identity, setIdentity] = React.useState(null);
  const [identityLoading, setIdentityLoading] = React.useState(false);
  const [identitySaving, setIdentitySaving] = React.useState(false);
  const [identityVerifying, setIdentityVerifying] = React.useState(false);
  const [identityDraft, setIdentityDraft] = React.useState('');
  const [identityConsent, setIdentityConsent] = React.useState(false);
  const [identityVerificationConsent, setIdentityVerificationConsent] = React.useState(false);
  const [identityError, setIdentityError] = React.useState('');
  const [identityMessage, setIdentityMessage] = React.useState('');
  const [receiptDownloadingId, setReceiptDownloadingId] = React.useState(null);
  const [receiptError, setReceiptError] = React.useState('');
  const [reminderPreferences, setReminderPreferences] = React.useState(null);
  const [reminderPreferencesLoading, setReminderPreferencesLoading] = React.useState(false);
  const [reminderPreferencesSaving, setReminderPreferencesSaving] = React.useState(false);
  const [reminderEnabledDraft, setReminderEnabledDraft] = React.useState(false);
  const [reminderConsentSource, setReminderConsentSource] = React.useState('');
  const [reminderPreferenceError, setReminderPreferenceError] = React.useState('');
  const [reminderPreferenceMessage, setReminderPreferenceMessage] = React.useState('');
  const dialogRef = useRef(null);
  // Escape closes the profile sheet unless an identity action is in flight;
  // the ref focuses the first editable control on open and restores focus on
  // close.
  useEscapeToClose(true, onClose, { enabled: !identitySaving && !identityVerifying, containerRef: dialogRef });
  const canManageIdentity = Boolean(hasRole?.(['Customer Service', 'HR', 'Admin', 'Management', 'GM', 'Dev']));
  const canManagePaymentReminders = Boolean(hasRole?.(['Customer Service', 'Accounting', 'Admin', 'Management', 'GM', 'Dev']));
  const canViewReceipts = Boolean(hasRole?.(['Accounting', 'Customer Service', 'Admin', 'Management', 'GM', 'Dev']));
  // The statement endpoint is finance-report scoped, so the button follows the
  // same gate as the Accounting workspace rather than the (wider) receipt gate.
  const canDownloadStatement = Boolean(hasRole?.(['Accounting', 'Management', 'GM', 'Dev']));
  const [statementDownloading, setStatementDownloading] = React.useState(false);
  const [statementError, setStatementError] = React.useState('');
  const customerId = profile?.id;

  const loadIdentity = useCallback(async () => {
    if (!customerId || !canManageIdentity) return;
    setIdentityLoading(true);
    setIdentityError('');
    try {
      const response = await request(`/api/crm/customers/${encodeURIComponent(customerId)}/nin`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'NIN status could not be loaded.');
      setIdentity(data);
    } catch (error) {
      setIdentityError(error.message || 'NIN status could not be loaded.');
    } finally {
      setIdentityLoading(false);
    }
  }, [customerId, canManageIdentity, request]);

  useEffect(() => {
    setIdentity(null);
    setIdentityDraft('');
    setIdentityConsent(false);
    setIdentityVerificationConsent(false);
    loadIdentity();
  }, [loadIdentity]);

  const loadReminderPreferences = useCallback(async () => {
    if (!customerId || !canManagePaymentReminders) return;
    setReminderPreferencesLoading(true);
    setReminderPreferenceError('');
    try {
      const response = await request(`/api/crm/customers/${encodeURIComponent(customerId)}/payment-reminder-preferences`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Payment reminder preferences could not be loaded.');
      setReminderPreferences(data);
      setReminderEnabledDraft(data.email_reminders_enabled === true);
      setReminderConsentSource(data.email_reminders_enabled === true && data.email_matches_current === true ? data.consent_source || '' : '');
    } catch (error) {
      setReminderPreferenceError(error.message || 'Payment reminder preferences could not be loaded.');
    } finally {
      setReminderPreferencesLoading(false);
    }
  }, [customerId, canManagePaymentReminders, request]);

  useEffect(() => {
    setReminderPreferences(null);
    setReminderEnabledDraft(false);
    setReminderConsentSource('');
    setReminderPreferenceMessage('');
    loadReminderPreferences();
  }, [loadReminderPreferences]);

  const handleSaveReminderPreferences = async (event) => {
    event.preventDefault();
    setReminderPreferenceError('');
    setReminderPreferenceMessage('');
    if (reminderEnabledDraft && (!reminderConsentSource || !reminderPreferences?.customer_email_present)) {
      setReminderPreferenceError(!reminderPreferences?.customer_email_present
        ? 'Add a valid customer email address before recording consent.'
        : 'Select how the customer gave consent.');
      return;
    }

    setReminderPreferencesSaving(true);
    try {
      const response = await request(`/api/crm/customers/${encodeURIComponent(customerId)}/payment-reminder-preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email_reminders_enabled: reminderEnabledDraft,
          consent_confirmed: reminderEnabledDraft,
          consent_source: reminderConsentSource
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Payment reminder preference could not be saved.');
      setReminderPreferences(data.preferences);
      setReminderEnabledDraft(data.preferences.email_reminders_enabled === true);
      setReminderConsentSource(data.preferences.consent_source || '');
      setReminderPreferenceMessage(data.message || 'Payment reminder preference saved.');
    } catch (error) {
      setReminderPreferenceError(error.message || 'Payment reminder preference could not be saved.');
    } finally {
      setReminderPreferencesSaving(false);
    }
  };

  const handleSaveIdentity = async (event) => {
    event.preventDefault();
    setIdentityError('');
    setIdentityMessage('');
    const normalized = identityDraft.replace(/[\s-]/g, '');
    if (!/^\d{11}$/.test(normalized)) {
      setIdentityError('Enter a valid 11-digit NIN.');
      return;
    }
    if (!identityConsent) {
      setIdentityError('Confirm that the customer gave consent before saving their NIN.');
      return;
    }

    setIdentitySaving(true);
    try {
      const response = await request(`/api/crm/customers/${encodeURIComponent(customerId)}/nin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nin: normalized, consent: true })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'NIN could not be saved.');
      setIdentityDraft('');
      setIdentityConsent(false);
      setIdentityVerificationConsent(false);
      setIdentityMessage(data.message || 'NIN securely stored.');
      await loadIdentity();
    } catch (error) {
      setIdentityError(error.message || 'NIN could not be saved.');
    } finally {
      setIdentitySaving(false);
    }
  };

  const handleVerifyIdentity = async () => {
    setIdentityError('');
    setIdentityMessage('');
    if (!identityVerificationConsent) {
      setIdentityError('Confirm that the customer consented to a NIMC verification request.');
      return;
    }

    setIdentityVerifying(true);
    try {
      const response = await request(`/api/crm/customers/${encodeURIComponent(customerId)}/nin/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ consent: true })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'NIMC verification could not be completed.');
      setIdentityVerificationConsent(false);
      setIdentityMessage(data.message || 'NIMC verification completed.');
      await loadIdentity();
    } catch (error) {
      setIdentityError(error.message || 'NIMC verification could not be completed.');
    } finally {
      setIdentityVerifying(false);
    }
  };

  /**
   * Download this account's statement of account (open invoices, aging, total).
   * The support conversation "can you send me a statement?" now ends with a
   * button instead of a screenshot request to finance.
   */
  const handleDownloadStatement = async () => {
    setStatementDownloading(true);
    setStatementError('');
    try {
      const response = await request(`/api/accounting/receivables/${encodeURIComponent(profile.id)}/statement.pdf`);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.message || 'Statement could not be generated.');
      }
      const fileBlob = await response.blob();
      const objectUrl = URL.createObjectURL(fileBlob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `statement-${String(profile.voix_no || profile.id).replace(/[^A-Za-z0-9-]/g, '')}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), RECEIPT_OBJECT_URL_RELEASE_DELAY_MS);
    } catch (error) {
      setStatementError(error.message || 'Statement could not be generated.');
    } finally {
      setStatementDownloading(false);
    }
  };

  const handleDownloadReceipt = async (payment) => {
    setReceiptDownloadingId(payment.id);
    setReceiptError('');
    try {
      const response = await request(`/api/accounting/ledger/${encodeURIComponent(payment.id)}/receipt.pdf`);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.message || 'Receipt could not be downloaded.');
      }
      const fileBlob = await response.blob();
      const objectUrl = URL.createObjectURL(fileBlob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `Voix-receipt-${payment.id}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), RECEIPT_OBJECT_URL_RELEASE_DELAY_MS);
    } catch (error) {
      setReceiptError(error.message || 'Receipt could not be downloaded.');
    } finally {
      setReceiptDownloadingId(null);
    }
  };

  if (!profile) return null;

  const queries = profileData?.queries || [];
  const payments = profileData?.payments || [];
  const downtimeRecords = profileData?.downtime_records || [];
  const downtimePeriods = profileData?.downtime_periods || [];
  const legacyPayments = profileData?.legacy_payments || [];
  const legacySupport = profileData?.legacy_support || [];
  const deployments = profileData?.deployments || [];
  const due = dueStatus(profile.next_due_date);
  const reminderConsentEnabled = reminderPreferences?.email_reminders_enabled === true;
  const reminderEmailMatchesCurrent = reminderPreferences?.email_matches_current === true;
  const reminderPreferenceChanged = reminderEnabledDraft !== reminderConsentEnabled
    || (reminderEnabledDraft && !reminderEmailMatchesCurrent);
  const reminderConsentNeedsRefresh = reminderEnabledDraft && (!reminderConsentEnabled || !reminderEmailMatchesCurrent);
  const reminderSaveDisabled = reminderPreferencesLoading || reminderPreferencesSaving || !reminderPreferenceChanged
    || (reminderEnabledDraft && (!reminderPreferences?.customer_email_present || (reminderConsentNeedsRefresh && !reminderConsentSource)));
  const totalSubscriptionPayments = payments
    .filter((payment) => payment.type === 'Income' && /subscription|bandwidth/i.test(`${payment.category || ''} ${payment.description || ''}`))
    .reduce((total, payment) => total + Number(payment.gross_amount || 0), 0);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-2 sm:p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="customer-profile-title" className="max-h-[94vh] w-full max-w-6xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
        <div className="sticky top-0 z-10 flex flex-col gap-3 border-b border-slate-200 bg-white/95 px-4 py-4 backdrop-blur sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-voix-50 text-voix-700">
              <UserRound className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 id="customer-profile-title" className="break-words text-lg font-black text-slate-900 sm:text-xl">{profile.name}</h2>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="font-mono font-bold text-voix-700">{emptyValue(profile.voix_no)}</span>
                <span>•</span>
                <span>{emptyValue(profile.customer_type)}</span>
                <span>•</span>
                <span>{emptyValue(profile.service_plan)}</span>
                <span className={`rounded-full px-2 py-0.5 font-bold ${String(profile.status).toLowerCase() === 'active' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'}`}>
                  {emptyValue(profile.status)}
                </span>
                {due && <span className={`rounded-full border px-2 py-0.5 font-bold ${due.style}`}>{due.label}</span>}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <button type="button" onClick={() => onRecordPayment(profile)} className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-emerald-700 sm:flex-none sm:px-4 sm:text-sm">
              <CreditCard className="h-4 w-4" /> Record payment
            </button>
            {canDownloadStatement && (
              <button
                type="button"
                onClick={handleDownloadStatement}
                disabled={statementDownloading}
                title="Download this account's statement of account (open invoices, aging and total)"
                className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 sm:px-4 sm:text-sm"
              >
                {statementDownloading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {statementDownloading ? 'Preparing…' : 'Statement'}
              </button>
            )}
            <button type="button" onClick={onClose} aria-label="Close customer profile" className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="space-y-6 p-4 sm:p-6">
          <section aria-label="Subscription summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-blue-800">Amount payable</p>
              <p className="mt-1 text-lg font-black text-blue-950">{formatMoney(profile.amount_payable)}</p>
              <p className="mt-1 text-[11px] text-blue-800">{emptyValue(profile.payment_schedule)} billing cycle</p>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">Amount paid</p>
              <p className="mt-1 text-lg font-black text-emerald-950">{formatMoney(profile.amount_paid)}</p>
              <p className="mt-1 text-[11px] text-emerald-800">Latest payment amount recorded on this account</p>
            </div>
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-rose-800">Outstanding balance</p>
              <p className="mt-1 text-lg font-black text-rose-950">{formatMoney(profile.outstanding_balance ?? profile.balance)}</p>
              <p className="mt-1 text-[11px] text-rose-800">{due?.label || 'Current amount owed'}</p>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-amber-900">Next payment due</p>
              <p className="mt-1 text-lg font-black text-amber-950">{formatDate(profile.next_due_date)}</p>
              <p className="mt-1 text-[11px] text-amber-900">Last payment: {formatDate(profile.last_payment_date)}</p>
            </div>
          </section>

          <section>
            <h3 className="mb-3 text-sm font-black text-slate-900">Customer and service details</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Detail label="Phone number" value={profile.phone} icon={Phone} />
              <Detail label="Email address" value={profile.email} icon={Mail} />
              <Detail label="Physical address / location" value={profile.address} icon={MapPin} />
              <Detail label="Customer / service type" value={`${emptyValue(profile.customer_type)} · ${emptyValue(profile.service_plan)}`} icon={Cable} />
              <Detail label="MAC address" value={profile.mac_address} />
              <Detail label="Assigned IP address" value={profile.ip_address} />
              <Detail label="Payment schedule" value={profile.payment_schedule} icon={CalendarClock} />
              <Detail label="Network group / location path" value={profile.group_path} icon={MapPin} />
              <Detail label="Bank received" value={profile.bank_received} />
              <Detail label="Account created" value={formatDate(profile.created_at)} />
            </div>
          </section>

          {canManagePaymentReminders && (
            <section aria-label="Customer payment reminder email consent" className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <h3 className="flex items-center gap-2 text-sm font-black text-slate-900"><Mail className="h-4 w-4 text-voix-700" /> Payment reminder emails</h3>
                  <p className="mt-1 max-w-2xl text-xs text-slate-600">Record or withdraw the customer’s explicit consent for automated subscription email reminders. The schedule is 7, 3 and 1 day before the due date.</p>
                </div>
                <span className={`w-fit rounded-full px-2.5 py-1 text-[10px] font-bold ${reminderPreferencesLoading ? 'bg-white text-slate-600' : reminderConsentEnabled && reminderEmailMatchesCurrent ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}`}>
                  {reminderPreferencesLoading ? 'Loading…' : reminderConsentEnabled && reminderEmailMatchesCurrent ? 'Consent active' : reminderConsentEnabled ? 'Email changed — reconfirm' : 'Not opted in'}
                </span>
              </div>
              {reminderPreferenceError && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">{reminderPreferenceError}</p>}
              {reminderPreferenceMessage && <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-900">{reminderPreferenceMessage}</p>}
              {reminderPreferences && (
                <>
                  <div className="mt-3 space-y-2 text-xs text-slate-700">
                    {reminderPreferences.email_reminders_enabled && !reminderEmailMatchesCurrent && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">The email address changed after consent was recorded. No reminder will be sent until consent is confirmed for the current address.</p>}
                    {!reminderPreferences.delivery_enabled && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">Outbound email delivery is disabled. Consent can be recorded now, but no email will be sent until the backend reminder flag and SMTP transport are configured.</p>}
                    <p>Reminders are sent only to active customers with a valid, consented email address. A changed due date or withdrawn consent cancels queued messages. No payment link, SMS or WhatsApp message is sent.</p>
                    {reminderPreferences.consent_recorded_at && <p className="text-[11px] text-slate-500">Last consent record: {formatDate(reminderPreferences.consent_recorded_at)} · Source: {(reminderPreferences.consent_source || 'not recorded').replaceAll('_', ' ')}</p>}
                  </div>
                  <form onSubmit={handleSaveReminderPreferences} className="mt-4 space-y-3 border-t border-slate-200 pt-4">
                    <label className="flex items-start gap-2 text-xs leading-relaxed text-slate-800">
                      <input
                        type="checkbox"
                        checked={reminderEnabledDraft}
                        disabled={!reminderPreferences.customer_email_present && !reminderConsentEnabled}
                        onChange={(event) => {
                          const enabled = event.target.checked;
                          setReminderEnabledDraft(enabled);
                          setReminderPreferenceMessage('');
                          if (enabled && (!reminderConsentEnabled || !reminderEmailMatchesCurrent)) setReminderConsentSource('');
                        }}
                        className="mt-0.5 accent-voix-700"
                      />
                      <span>The customer has explicitly consented to automated payment reminders at the current email address ({profile.email || 'no email on file'}).</span>
                    </label>
                    {reminderConsentNeedsRefresh && reminderEnabledDraft && (
                      <label className="block max-w-sm text-xs font-semibold text-slate-700">
                        How was consent recorded?
                        <select required value={reminderConsentSource} onChange={(event) => setReminderConsentSource(event.target.value)} className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900">
                          <option value="">Choose consent source…</option>
                          <option value="written">Written consent</option>
                          <option value="verbal">Verbal consent</option>
                          <option value="customer_request">Customer requested reminders</option>
                        </select>
                      </label>
                    )}
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-[11px] text-slate-500">Saving an opt-out disables queued reminders. Opting in records the staff member, time and consent source in the audit log.</p>
                      <button type="submit" disabled={reminderSaveDisabled} className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50">
                        {reminderPreferencesSaving && <LoaderCircle className="h-4 w-4 animate-spin" />}
                        {reminderPreferencesSaving ? 'Saving…' : reminderEnabledDraft ? 'Save email consent' : 'Withdraw email consent'}
                      </button>
                    </div>
                  </form>
                </>
              )}
            </section>
          )}

          {canManageIdentity && (
            <section aria-label="Customer identity and NIN" className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <h3 className="text-sm font-black text-slate-900">NIN and identity checks</h3>
                  <p className="mt-1 max-w-2xl text-xs text-slate-600">NIN is encrypted before it is saved. The full number cannot be viewed again; only its last four digits are shown.</p>
                </div>
                <span className="w-fit rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-slate-700">
                  {identityLoading ? 'Checking…' : identity?.nin_on_file ? identity.nin_masked : 'No NIN on file'}
                </span>
              </div>
              {identityError && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">{identityError}</p>}
              {identityMessage && <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-900">{identityMessage}</p>}
              {identity?.nin_on_file && <p className="mt-2 text-[11px] text-slate-600">Storage consent recorded {formatDate(identity.consent_recorded_at)} by {identity.consent_recorded_by || 'staff'} · Verification status: <strong>{String(identity.verification_status || 'unverified').replaceAll('_', ' ')}</strong>{identity.verified_at ? ` · Verified ${formatDate(identity.verified_at)}` : ''}</p>}
              {identity && !identity.storage_available && <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">Secure NIN storage is not configured. Set a 32-byte NIN_ENCRYPTION_KEY before collecting identity information.</p>}
              {identity?.nin_on_file && <p className={`mt-2 text-[11px] ${identity.verification_available ? 'text-emerald-800' : 'text-slate-500'}`}>{identity.verification_note || 'NIMC eNVS verification is not configured.'} {identity.verification_available ? 'Only an exact NIN match is marked verified; demographic response data is not stored.' : 'Do not describe an unverified record as verified.'}</p>}
              {identity?.nin_on_file && identity.verification_available && !identityDraft && (
                <div className="mt-3 flex flex-col gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <label className="flex items-start gap-2 text-xs text-emerald-950">
                    <input type="checkbox" checked={identityVerificationConsent} onChange={(event) => setIdentityVerificationConsent(event.target.checked)} className="mt-0.5 accent-emerald-700" />
                    <span>The customer consents to this NIN being sent to NIMC eNVS for verification. Consent is required for each lookup and is audited.</span>
                  </label>
                  <button type="button" onClick={handleVerifyIdentity} disabled={identityVerifying || !identityVerificationConsent} className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-emerald-800 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-50">
                    {identityVerifying ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                    {identityVerifying ? 'Checking with NIMC…' : 'Verify with NIMC'}
                  </button>
                </div>
              )}
              {identity?.storage_available && (
                <form onSubmit={handleSaveIdentity} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <div>
                    <label htmlFor="customer-nin-input" className="mb-1 block text-xs font-bold text-slate-700">{identity?.nin_on_file ? 'Replace NIN' : 'Customer NIN'}</label>
                    <input
                      id="customer-nin-input"
                      type="password"
                      autoComplete="off"
                      inputMode="numeric"
                      maxLength={13}
                      value={identityDraft}
                      onChange={(event) => {
                        setIdentityDraft(event.target.value);
                        setIdentityVerificationConsent(false);
                      }}
                      placeholder="Enter 11-digit NIN"
                      aria-describedby="nin-consent-note"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-mono focus:border-voix-500 focus:outline-none focus:ring-2 focus:ring-voix-100"
                    />
                    <label id="nin-consent-note" className="mt-2 flex items-start gap-2 text-xs text-slate-600">
                      <input type="checkbox" checked={identityConsent} onChange={(event) => setIdentityConsent(event.target.checked)} className="mt-0.5 accent-voix-600" />
                      <span>The customer has given consent for their NIN to be securely stored for KYC purposes.</span>
                    </label>
                  </div>
                  <button type="submit" disabled={identitySaving || identityDraft.replace(/[\s-]/g, '').length !== 11 || !identityConsent} className="flex h-fit items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 sm:mt-6">
                    {identitySaving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
                    {identitySaving ? 'Saving securely…' : identity?.nin_on_file ? 'Replace NIN' : 'Save encrypted NIN'}
                  </button>
                </form>
              )}
            </section>
          )}

          {loading ? (
            <p role="status" className="rounded-lg bg-slate-50 p-4 text-sm text-slate-700">Loading full customer history…</p>
          ) : profileError || !profileData ? (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
              <p>Full customer history could not be loaded. The summary above may be out of date; history is unavailable, not necessarily empty.</p>
              {profileError && <p className="mt-1 break-words">{profileError}</p>}
              {onRetry && <button type="button" onClick={onRetry} className="mt-3 rounded-lg bg-rose-900 px-3 py-2 font-bold text-white hover:bg-rose-800">Retry loading profile</button>}
            </div>
          ) : <>
          <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">For safety, unlinked legacy payment and deployment records may be omitted when their customer identity is ambiguous or their reference cannot be resolved.</p>
          <section>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900"><Ticket className="h-4 w-4 text-rose-600" /> Query and support history</h3>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">{queries.length} record{queries.length === 1 ? '' : 's'}</span>
            </div>
            {loading ? (
              <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-500">Loading customer history…</p>
            ) : queries.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500">No query or ticket history is linked to this customer yet.</p>
            ) : (
              <div className="erp-readable-list space-y-3">
                {queries.map((query) => (
                  <article key={query.id} className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-bold text-slate-900">{query.title || query.query_type || 'Customer query'}</p>
                        <p className="mt-1 text-xs text-slate-500">
                          <span className="font-mono font-bold text-voix-700">{query.external_ref || query.id}</span>
                          {' · '}{formatDate(query.date_received || query.created_at)}
                          {query.time_received ? ` · ${query.time_received}` : ''}
                          {query.location ? ` · ${query.location}` : ''}
                        </p>
                        {query.scope_group_path && (
                          <p className="mt-1 text-[11px] font-semibold text-violet-700">
                            Impact scope: {query.scope_group_path}
                          </p>
                        )}
                      </div>
                      <span className={`w-fit rounded-full px-2.5 py-1 text-[10px] font-bold uppercase ${['resolved', 'closed'].includes(String(query.status).toLowerCase()) ? 'bg-emerald-100 text-emerald-800' : String(query.status).toLowerCase() === 'escalated' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-900'}`}>
                        {query.status || 'Open'}
                      </span>
                    </div>
                    <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{query.description || 'No issue description recorded.'}</p>
                    <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
                      {query.service_type && <span>Service: <strong className="text-slate-800">{query.service_type}</strong></span>}
                      {query.customer_ip && <span>IP: <strong className="font-mono text-slate-800">{query.customer_ip}</strong></span>}
                      {query.opened_by && <span>Opened by: <strong className="text-slate-800">{query.opened_by}</strong></span>}
                      {query.assigned_to && <span>Assigned to: <strong className="text-slate-800">{query.assigned_to}</strong></span>}
                      {query.mttr && <span>MTTR: <strong className="text-slate-800">{query.mttr}</strong></span>}
                      {query.resolution_by && <span>Resolved by: <strong className="text-slate-800">{query.resolution_by}</strong></span>}
                    </div>
                    {(query.customer_feedback || query.closure_notes) && (
                      <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                        {query.customer_feedback && <p><strong>Customer feedback:</strong> {query.customer_feedback}</p>}
                        {query.closure_notes && <p className={query.customer_feedback ? 'mt-1' : ''}><strong>Closure notes:</strong> {query.closure_notes}</p>}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
            {legacySupport.length > 0 && (
              <div className="mt-5 border-t border-slate-200 pt-4">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <h4 className="text-xs font-black uppercase tracking-wide text-slate-700">Imported profile-sheet interaction log</h4>
                  <span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-bold text-violet-800">{legacySupport.length} record{legacySupport.length === 1 ? '' : 's'}</span>
                </div>
                <div className="erp-readable-list space-y-2">
                  {legacySupport.map((event) => (
                    <article key={event.id} className="rounded-lg border border-violet-100 bg-violet-50/50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-bold text-slate-900">{event.issue_category || 'Support interaction'}</p>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-slate-700">{event.status || '—'}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">
                        {formatDate(event.event_date || event.event_date_raw)}{event.event_time ? ` · ${event.event_time}` : ''}
                        {event.logged_by ? ` · Logged by ${event.logged_by}` : ''}
                      </p>
                      {event.details && <p className="mt-2 whitespace-pre-wrap text-xs text-slate-700">{event.details}</p>}
                      {event.action_taken && <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600"><strong>Action:</strong> {event.action_taken}</p>}
                    </article>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section aria-label="Downtime and subscription-cycle history">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900"><AlertTriangle className="h-4 w-4 text-rose-600" /> Downtime by subscription cycle</h3>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">{downtimePeriods.length} cycle{downtimePeriods.length === 1 ? '' : 's'}</span>
            </div>
            {loading ? (
              <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-500">Loading downtime history…</p>
            ) : downtimePeriods.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500">No full-service outage records are linked to this customer yet.</p>
            ) : (
              <div className="erp-readable-list space-y-3">
                {downtimePeriods.map((period) => {
                  const periodRecords = downtimeRecords.filter((record) => record.subscription_period_key === period.subscription_period_key);
                  return (
                    <article key={period.subscription_period_key} className="rounded-xl border border-slate-200 bg-white p-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <p className="text-sm font-bold text-slate-900">Subscription cycle</p>
                          <p className="mt-1 text-xs text-slate-600">
                            {period.subscription_start_date ? formatDate(period.subscription_start_date) : 'Start date unavailable'}
                            {' → '}
                            {period.subscription_due_date ? formatDate(period.subscription_due_date) : 'Due date unavailable'}
                          </p>
                          <p className="mt-1 text-[11px] text-slate-500">Downtime is the union of recorded outage intervals in this payment cycle; overlapping incidents are not double-counted.</p>
                        </div>
                        <div className="flex flex-wrap gap-2 text-[10px] font-bold">
                          <span className="rounded-full bg-rose-50 px-2.5 py-1 text-rose-800">{formatDowntimeDuration(period.total_downtime_seconds)} total · {period.full_downtime_days} complete 24h day{period.full_downtime_days === 1 ? '' : 's'}</span>
                          <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-800">{period.due_date_extension_days} due-date day{period.due_date_extension_days === 1 ? '' : 's'} applied</span>
                          {period.pending_credit_review_count > 0 && <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-900">{period.pending_credit_review_count} incident{period.pending_credit_review_count === 1 ? '' : 's'} pending review</span>}
                        </div>
                      </div>
                      <div className="erp-readable-list mt-3 space-y-2 border-t border-slate-100 pt-3">
                        {periodRecords.map((record) => (
                          <div key={record.id} className="rounded-lg bg-slate-50 p-3 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="font-bold text-slate-900">{record.external_ref || record.ticket_id} · {record.ticket_title || 'Full outage'}</p>
                              <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${record.credit_applied_at ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>
                                {record.credit_applied_at ? 'Applied' : 'Pending review'}
                              </span>
                            </div>
                            <p className="mt-1 text-slate-600">{formatDowntimeDateTime(record.outage_start_at)} → {formatDowntimeDateTime(record.outage_restored_at)} · {formatDowntimeDuration(record.downtime_seconds)} downtime</p>
                            <p className="mt-1 text-slate-600">Ticket status: <strong className="text-slate-800">{record.ticket_status || '—'}</strong>
                              {Number(record.credited_days || 0) > 0 && <> · {record.credited_days} due-date day{Number(record.credited_days) === 1 ? '' : 's'} added ({formatDate(record.due_date_before)} → {formatDate(record.due_date_after)})</>}
                            </p>
                            {record.credit_applied_at && <p className="mt-1 text-[10px] text-slate-500">Credit applied {formatDowntimeDateTime(record.credit_applied_at)} by {record.credit_applied_by || 'staff'}</p>}
                          </div>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900"><CreditCard className="h-4 w-4 text-emerald-700" /> Payment and accounting history</h3>
              <div className="flex flex-wrap justify-end gap-2">
                <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800">Subscription payments: {formatMoney(totalSubscriptionPayments)}</span>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">{payments.length} record{payments.length === 1 ? '' : 's'}</span>
              </div>
            </div>
            {loading ? (
              <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-500">Loading payment history…</p>
            ) : payments.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500">No payment or financial history is linked to this customer yet.</p>
            ) : (
              <>
              {receiptError && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">{receiptError}</p>}
              {statementError && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">{statementError}</p>}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="erp-readable-table w-full min-w-[850px] text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="p-3 font-bold">Date</th>
                      <th className="p-3 font-bold">Reference / description</th>
                      <th className="p-3 font-bold">Method</th>
                      <th className="p-3 text-right font-bold">Gross amount</th>
                      <th className="p-3 text-right font-bold">VAT</th>
                      <th className="p-3 font-bold">Coverage / due date</th>
                      <th className="p-3 font-bold">Received by</th>
                      {canViewReceipts && <th className="p-3 font-bold">Receipt</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {payments.map((payment) => (
                      <tr key={payment.id} className="align-top text-slate-700">
                        <td className="whitespace-nowrap p-3 font-medium">{formatDate(payment.entry_date)}</td>
                        <td className="max-w-sm p-3">
                          <span className="font-mono font-bold text-voix-700">{payment.inv_no || '—'}</span>
                          <p className="mt-1 whitespace-normal text-slate-600">{payment.description || payment.category || 'Financial transaction'}</p>
                          {payment.category && <p className="mt-1 text-[10px] text-slate-400">{payment.type || 'Income'} · {payment.category}</p>}
                        </td>
                        <td className="p-3">{payment.payment_mode || '—'}</td>
                        <td className="whitespace-nowrap p-3 text-right font-bold text-emerald-800">{formatMoney(payment.gross_amount)}</td>
                        <td className="whitespace-nowrap p-3 text-right">{formatMoney(payment.vat_amount)}</td>
                        <td className="p-3">
                          {payment.duration_months > 0 ? `${payment.duration_months} month${payment.duration_months === 1 ? '' : 's'}` : '—'}
                          {payment.next_due_date && <p className="mt-1 text-slate-500">Due {formatDate(payment.next_due_date)}</p>}
                        </td>
                        <td className="p-3">{payment.received_by || payment.approved_by || '—'}</td>
                        {canViewReceipts && (
                          <td className="p-3">
                            {String(payment.type || '').toLowerCase() === 'income' ? (
                              <button
                                type="button"
                                onClick={() => handleDownloadReceipt(payment)}
                                disabled={receiptDownloadingId === payment.id}
                                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[10px] font-bold text-voix-700 hover:bg-voix-50 disabled:opacity-50"
                              >
                                {receiptDownloadingId === payment.id ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                                {receiptDownloadingId === payment.id ? 'Preparing…' : 'PDF receipt'}
                              </button>
                            ) : '—'}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
            <p className="mt-2 text-[11px] text-slate-500">Legacy monthly spreadsheet amounts are retained as month-level totals; the original sheets did not provide individual payment references or exact dates.</p>
          </section>

          {legacyPayments.length > 0 && (
            <section>
              <div className="mb-3 flex items-center justify-between gap-3">
                <h3 className="flex items-center gap-2 text-sm font-black text-slate-900"><CreditCard className="h-4 w-4 text-violet-700" /> Imported profile-sheet payment tracking</h3>
                <span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-bold text-violet-800">{legacyPayments.length} record{legacyPayments.length === 1 ? '' : 's'}</span>
              </div>
              <p className="mb-3 text-[11px] text-slate-500">Original per-payment rows are shown separately from accounting-ledger totals; blank or unparseable amounts remain available from the archived source file.</p>
              <div className="erp-readable-list space-y-2">
                {legacyPayments.map((payment) => (
                  <article key={payment.id} className="grid grid-cols-1 gap-2 rounded-lg border border-violet-100 bg-violet-50/50 p-3 sm:grid-cols-5 sm:items-center">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Date paid</p>
                      <p className="text-xs font-semibold text-slate-900">{formatDate(payment.date_paid || payment.date_paid_raw)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Amount</p>
                      <p className="text-xs font-bold text-emerald-800">{payment.amount === null ? emptyValue(payment.amount_raw) : formatMoney(payment.amount)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Method</p>
                      <p className="text-xs text-slate-800">{emptyValue(payment.payment_method)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Reference</p>
                      <p className="break-words text-xs font-mono text-slate-800">{emptyValue(payment.reference_no)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Expiry date</p>
                      <p className="text-xs text-slate-800">{formatDate(payment.expiry_date || payment.expiry_date_raw)}</p>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          <section>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-sm font-black text-slate-900"><Cable className="h-4 w-4 text-blue-700" /> Deployment history</h3>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">{deployments.length} record{deployments.length === 1 ? '' : 's'}</span>
            </div>
            {deployments.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500">No deployment history is linked to this profile.</p>
            ) : (
              <div className="erp-readable-list grid grid-cols-1 gap-3 md:grid-cols-2">
                {deployments.map((deployment) => (
                  <div key={deployment.id} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-mono text-xs font-bold text-voix-700">{deployment.external_ref || deployment.id}</p>
                      <span className="rounded-full bg-white px-2 py-1 text-[10px] font-bold text-slate-700">{deployment.status}</span>
                    </div>
                    <p className="mt-2 text-sm font-bold text-slate-900">{deployment.plan || deployment.customer_type}</p>
                    <p className="mt-1 text-xs text-slate-600">{deployment.location || 'Location not recorded'}</p>
                    <p className="mt-2 text-xs text-slate-500">Started {formatDate(deployment.start_date)} · Completed {formatDate(deployment.end_date)}</p>
                    {deployment.notes && <p className="mt-2 whitespace-pre-wrap text-xs text-slate-600">{deployment.notes}</p>}
                  </div>
                ))}
              </div>
            )}
          </section>

          </>}

          {due && due.label.startsWith('Overdue') && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>This account is overdue. Check the reminder settings and follow your collection process.</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
