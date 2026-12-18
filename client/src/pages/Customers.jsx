/**
 * Customers
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { customerSelectionLabel, resolveCustomerSelection } from '../utils/customerSelection.js';
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CreditCard, LoaderCircle, MapPin, Plus, Search, Upload, Users, X } from 'lucide-react';
import { AppContext } from '../context/AppContext';
import ModuleLayout from '../components/layout/ModuleLayout';
import { useEscapeToClose } from '../hooks/useEscapeToClose.js';
import CustomerProfileModal from '../components/CRM/CustomerProfileModal';
import { addMonthsClamped, getBusinessIsoDate } from '../utils/billingDates.js';
import { EMPTY_CUSTOMER_FILTERS, filterAndSortCustomers } from '../utils/customerFilters.js';
import { formatMoney } from '../utils/money.js';

const ARCHIVED_SOURCE_URL_RELEASE_DELAY_MS = 1_000;
const todayIso = getBusinessIsoDate;

const blankCustomer = () => ({
  voix_no: '', name: '', mac_address: '', customer_type: 'FTTH', service_plan: '', ip_address: '',
  payment_schedule: 'Monthly', amount_payable: '', amount_paid: '', bank_received: '',
  last_payment_date: '', next_due_date: '', outstanding_balance: '', address: '', email: '',
  phone: '', status: 'Active', group_id: ''
});

const initialPayment = (user) => ({
  customer_id: '', customer_name: '', expected_customer_name: '', expected_voix_no: null, date: todayIso(), amount: '', method: 'Bank Transfer',
  reference: '', durationMonths: 1, customMonths: '', isVatExempt: false,
  vatCalculationType: 'INCLUSIVE', receivedBy: user?.fullname || 'Customer Service',
  // Empty means "do not settle an invoice" — the server never allocates on its
  // own, because a guessed allocation is indistinguishable from an error.
  invoiceId: ''
});

function parseDate(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const iso = raw.slice(0, 10);
    const date = new Date(`${iso}T00:00:00`);
    const actual = Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return actual === iso ? date : null;
  }
  const match = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    const date = new Date(year, month - 1, day);
    return !Number.isNaN(date.getTime()) && date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
  }
  return null;
}

function dueLabel(dateValue, noticeDays = 7) {
  const due = parseDate(dateValue);
  if (!due) return null;
  const today = parseDate(todayIso());
  const days = Math.round((due.getTime() - today.getTime()) / 86400000);
  if (days < 0) return { text: `Overdue ${Math.abs(days)}d`, classes: 'bg-rose-100 text-rose-800' };
  if (days === 0) return { text: 'Due today', classes: 'bg-amber-100 text-amber-900' };
  if (days <= noticeDays) return { text: `Due in ${days}d`, classes: 'bg-amber-100 text-amber-900' };
  return { text: `Due ${due.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}`, classes: 'bg-emerald-100 text-emerald-800' };
}

function dateText(value) {
  const date = parseDate(value);
  return date ? date.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}

function Field({ label, children, className = '' }) {
  return (
    <label className={`block text-[11px] font-bold text-slate-700 ${className}`}>
      <span className="mb-1 block">{label}</span>
      {children}
    </label>
  );
}

const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-voix-500 focus:ring-2 focus:ring-voix-100';

export default function Customers() {
  const { customers, authFetch, refreshSystemData, hasRole, user } = useContext(AppContext);
  const fileInputRef = useRef(null);
  const importButtonRef = useRef(null);
  const importDialogRef = useRef(null);
  const importCancelRef = useRef(null);
  const importInFlight = useRef(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [accountFilter, setAccountFilter] = useState('all');
  const [advancedFilters, setAdvancedFilters] = useState({ ...EMPTY_CUSTOMER_FILTERS });
  const [activeProfile, setActiveProfile] = useState(null);
  const [profileData, setProfileData] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState('');
  const profileRequestRef = useRef({ sequence: 0, controller: null });
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
  const [isCustomerSaving, setIsCustomerSaving] = useState(false);
  const customerCreatePendingRef = useRef(false);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isPaymentSaving, setIsPaymentSaving] = useState(false);
  const paymentSavingRef = useRef(false);
  const [paymentOutcomeUnknown, setPaymentOutcomeUnknown] = useState(false);
  const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
  const [isGroupSaving, setIsGroupSaving] = useState(false);
  const [groupSuggestions, setGroupSuggestions] = useState([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionMethod, setSuggestionMethod] = useState('learned');
  const [suggestionBusy, setSuggestionBusy] = useState('');
  const [suggestionCursor, setSuggestionCursor] = useState(null);
  const [suggestionExamined, setSuggestionExamined] = useState(null);
  const suggestionsPending = useRef(false);
  const suggestionApplyPending = useRef(false);
  const [groupForm, setGroupForm] = useState({ name: '', group_type: 'line', parent_id: '' });
  const [customerGroups, setCustomerGroups] = useState([]);
  const [groupAssignmentsPending, setGroupAssignmentsPending] = useState({});
  const groupAssignmentsInFlight = useRef(new Set());
  const [isImporting, setIsImporting] = useState(false);

  // Escape closes the customer form, payment sheet and group dialog one at a
  // time (newest on top). Saves in flight keep their dialog open; the legacy
  // import confirmation keeps its own listener because it also traps Tab.
  const paymentDialogRef = useRef(null);
  const customerDialogRef = useRef(null);
  const groupDialogRef = useRef(null);
  // Escape closes the newest modal; saves in flight keep theirs open. Passing a
  // containerRef focuses the first field inside each dialog on open and returns
  // focus to the opener when the dialog closes.
  useEscapeToClose(isGroupModalOpen, () => setIsGroupModalOpen(false), { containerRef: groupDialogRef });
  useEscapeToClose(isPaymentModalOpen, () => setIsPaymentModalOpen(false), { enabled: !isPaymentSaving, containerRef: paymentDialogRef });
  useEscapeToClose(isCustomerModalOpen, () => cancelCustomerModal(), { enabled: !isCustomerSaving, containerRef: customerDialogRef });
  const [pendingImportFiles, setPendingImportFiles] = useState([]);
  const [importAcknowledged, setImportAcknowledged] = useState(false);
  const [customerForm, setCustomerForm] = useState(blankCustomer);
  const [paymentData, setPaymentData] = useState(() => initialPayment(user));
  const [message, setMessage] = useState(null);
  const [formError, setFormError] = useState('');
  const [importSummary, setImportSummary] = useState(null);
  // Generated staff passwords are shown once, so the report offers a copy action
  // rather than expecting an operator to retype twelve random characters.
  const [copiedCredentials, setCopiedCredentials] = useState('');
  // Invoices this customer could still settle, loaded when the payment form opens
  // for a known customer. The clerk picks one instead of memorising a number.
  const [openInvoices, setOpenInvoices] = useState([]);
  const [invoicesLoading, setInvoicesLoading] = useState(false);

  /**
   * Copy generated staff credentials to the clipboard as `username,password,roles`
   * — the shape that pastes cleanly into a hand-over sheet.
   *
   * Falls back to a hidden textarea because `navigator.clipboard` is unavailable
   * on plain-HTTP origins (an office LAN address, which is exactly where an
   * administrator imports a roster) and inside some kiosk browsers.
   */
  const copyStaffCredentials = useCallback(async (accounts, source) => {
    const text = (accounts || []).map((account) => `${account.username},${account.password},${(account.roles || []).join(';')}`).join('\n');
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const holder = document.createElement('textarea');
        holder.value = text;
        holder.setAttribute('readonly', '');
        holder.style.position = 'fixed';
        holder.style.opacity = '0';
        document.body.appendChild(holder);
        holder.select();
        document.execCommand('copy');
        document.body.removeChild(holder);
      }
      setCopiedCredentials(source);
      setMessage({ type: 'success', text: 'Copied the generated passwords. Paste them somewhere safe now — they cannot be shown again.' });
    } catch {
      setMessage({ type: 'error', text: 'Copying was blocked by the browser. Select the list and copy it manually.' });
    }
  }, []);
  const [paymentReminderDays, setPaymentReminderDays] = useState(7);

  // Keep keyboard users within the confirmation and return them to the import
  // action on close. Escape cannot dismiss a request while it is in flight.
  const importDialogOpen = pendingImportFiles.length > 0;
  useEffect(() => {
    if (!importDialogOpen) return undefined;
    importCancelRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !importInFlight.current) {
        event.preventDefault();
        setPendingImportFiles([]);
        setImportAcknowledged(false);
      }
      if (event.key !== 'Tab') return;
      const controls = [...(importDialogRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled)') || [])];
      if (!controls.length) { event.preventDefault(); return; }
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('keydown', onKeyDown); importButtonRef.current?.focus(); };
  }, [importDialogOpen]);

  const loadCustomerGroups = useCallback(async () => {
    const response = await authFetch('/api/crm/customers/customer-groups');
    const body = await response.json().catch(() => []);
    if (!response.ok) throw new Error(body.message || 'Could not load customer location groups.');
    setCustomerGroups(Array.isArray(body) ? body : []);
  }, [authFetch]);

  useEffect(() => {
    loadCustomerGroups().catch((error) => setMessage({ type: 'error', text: error.message || 'Could not load customer location groups.' }));
  }, [loadCustomerGroups]);

  useEffect(() => {
    let isCurrent = true;
    authFetch('/api/crm/customers/payment-due')
      .then(async (response) => {
        if (!response.ok) return null;
        // A proxy error page or empty body is not JSON; treat it as "no
        // preference found" rather than an unhandled rejection.
        const data = await response.json().catch(() => ({}));
        if (isCurrent && Number.isInteger(data.notice_days)) {
          setPaymentReminderDays(data.notice_days);
        }
        return null;
      })
      .catch(() => {});
    return () => { isCurrent = false; };
  }, [authFetch]);

  const canManageCustomers = hasRole(['Customer Service', 'Accounting', 'Management', 'GM', 'Admin', 'Dev']);
  const activePaymentCustomer = customers.find((customer) => customer.id === paymentData.customer_id) || activeProfile;

  const filteredCustomers = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const base = customers.filter((customer) => {
      const matchesSearch = !query || [
        customer.name, customer.voix_no, customer.mac_address, customer.phone,
        customer.email, customer.ip_address, customer.address, customer.service_plan, customer.group_path
      ].some((value) => String(value || '').toLowerCase().includes(query));
      if (!matchesSearch) return false;

      const isActive = String(customer.status || '').trim().toLowerCase() === 'active';
      const due = dueLabel(customer.next_due_date, paymentReminderDays);
      const isDue = isActive && due && (
        due.text.startsWith('Overdue') || due.text === 'Due today' || due.text.startsWith('Due in ')
      );
      if (accountFilter === 'active') return isActive;
      if (accountFilter === 'inactive') return !isActive;
      if (accountFilter === 'due') return Boolean(isDue);
      if (accountFilter === 'overdue') return Boolean(isDue && due.text.startsWith('Overdue'));
      return true;
    });
    return filterAndSortCustomers(base, advancedFilters, customerGroups);
  }, [customers, searchQuery, accountFilter, paymentReminderDays, advancedFilters, customerGroups]);

  const filterOptions = useMemo(() => Object.fromEntries(['status', 'customer_type', 'service_plan', 'payment_schedule'].map((field) => [field,
    [...new Set(customers.map((customer) => customer[field]).filter((value) => typeof value === 'string' && value.trim()))].sort((a, b) => a.localeCompare(b))
  ])), [customers]);
  const updateAdvancedFilter = (field, value) => setAdvancedFilters((current) => ({ ...current, [field]: value }));

  const dueCustomers = useMemo(() => customers.filter((customer) => {
    if (String(customer.status || '').trim().toLowerCase() !== 'active') return false;
    const due = dueLabel(customer.next_due_date, paymentReminderDays);
    return due && (due.text.startsWith('Overdue') || due.text === 'Due today' || due.text.startsWith('Due in '));
  }), [customers, paymentReminderDays]);

  const cancelProfileRequest = useCallback(() => {
    const currentRequest = profileRequestRef.current;
    currentRequest.controller?.abort();
    profileRequestRef.current = { sequence: currentRequest.sequence + 1, controller: null };
    setProfileLoading(false);
  }, []);

  useEffect(() => () => {
    const currentRequest = profileRequestRef.current;
    currentRequest.controller?.abort();
    profileRequestRef.current = { sequence: currentRequest.sequence + 1, controller: null };
  }, []);

  const loadProfile = useCallback(async (customer) => {
    const previousRequest = profileRequestRef.current;
    previousRequest.controller?.abort();
    const sequence = previousRequest.sequence + 1;
    const controller = new AbortController();
    profileRequestRef.current = { sequence, controller };
    setActiveProfile(customer);
    setProfileData(null);
    setProfileError('');
    setProfileLoading(true);
    try {
      const { response, body } = await authFetch(`/api/crm/customers/${encodeURIComponent(customer.id)}/profile`, {
        signal: controller.signal,
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (sequence !== profileRequestRef.current.sequence || controller.signal.aborted) return;
      if (!response.ok) throw new Error(body.message || 'Could not load this customer profile.');
      if (!body?.customer || body.customer.id !== customer.id) throw new Error('The server returned an invalid customer profile.');
      if (sequence !== profileRequestRef.current.sequence || controller.signal.aborted) return;
      setProfileData(body);
    } catch (error) {
      if (sequence === profileRequestRef.current.sequence && !controller.signal.aborted) {
        setProfileError(error.message || 'Could not load this customer profile.');
      }
    } finally {
      if (sequence === profileRequestRef.current.sequence) {
        profileRequestRef.current = { sequence, controller: null };
        setProfileLoading(false);
      }
    }
  }, [authFetch]);

  const calculatedDueDate = useMemo(() => {
    const selectedMonths = paymentData.durationMonths === -1
      ? Number(paymentData.customMonths)
      : Number(paymentData.durationMonths);
    if (!paymentData.date || selectedMonths === 0) return activePaymentCustomer?.next_due_date || '';
    if (!Number.isSafeInteger(selectedMonths) || selectedMonths < 1 || selectedMonths > 120) return '';
    const currentDue = parseDate(activePaymentCustomer?.next_due_date);
    const paymentDate = parseDate(paymentData.date);
    const baseDate = currentDue && paymentDate && currentDue > paymentDate
      ? activePaymentCustomer.next_due_date
      : paymentData.date;
    return addMonthsClamped(baseDate, selectedMonths);
  }, [activePaymentCustomer?.next_due_date, paymentData.date, paymentData.durationMonths, paymentData.customMonths]);

  const calculatedTax = useMemo(() => {
    const enteredAmount = Number.parseFloat(paymentData.amount) || 0;
    if (enteredAmount <= 0) return { gross: 0, vat: 0, net: 0 };
    if (paymentData.isVatExempt) return { gross: enteredAmount, vat: 0, net: enteredAmount };
    if (paymentData.vatCalculationType === 'INCLUSIVE') {
      const net = enteredAmount / 1.075;
      return { gross: enteredAmount, vat: enteredAmount - net, net };
    }
    const vat = enteredAmount * 0.075;
    return { gross: enteredAmount + vat, vat, net: enteredAmount };
  }, [paymentData.amount, paymentData.isVatExempt, paymentData.vatCalculationType]);

  const handleManualAdd = async (event) => {
    event.preventDefault();
    if (customerCreatePendingRef.current) return;
    customerCreatePendingRef.current = true;
    setIsCustomerSaving(true);
    setFormError('');
    try {
      const response = await authFetch('/api/crm/customers', { method: 'POST', body: JSON.stringify(customerForm) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'Customer profile could not be created.');
      customerCreatePendingRef.current = false;
      setIsCustomerSaving(false);
      setIsCustomerModalOpen(false);
      setCustomerForm(blankCustomer());
      setMessage({ type: 'success', text: 'Customer profile created.' });
      try {
        await refreshSystemData();
      } catch (refreshError) {
        const detail = refreshError.message ? `: ${refreshError.message}` : '';
        setMessage({ type: 'error', text: `Customer profile was created, but the customer list could not be refreshed${detail}.` });
      }
    } catch (error) {
      setFormError(error.message || 'Customer profile could not be created.');
    } finally {
      customerCreatePendingRef.current = false;
      setIsCustomerSaving(false);
    }
  };

  const openCustomerModal = () => {
    setCustomerForm(blankCustomer());
    setFormError('');
    setIsCustomerModalOpen(true);
  };

  const cancelCustomerModal = () => {
    if (isCustomerSaving) return;
    setCustomerForm(blankCustomer());
    setFormError('');
    setIsCustomerModalOpen(false);
  };

  const handleGroupSave = async (event) => {
    event.preventDefault();
    setFormError('');
    setIsGroupSaving(true);
    try {
      const response = await authFetch('/api/crm/customers/customer-groups', {
        method: 'POST',
        body: JSON.stringify({ ...groupForm, parent_id: groupForm.parent_id || null })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'Customer group could not be saved.');
      setIsGroupModalOpen(false);
      setGroupForm({ name: '', group_type: 'line', parent_id: '' });
      await loadCustomerGroups();
      setMessage({ type: 'success', text: 'Network location group saved.' });
    } catch (error) {
      setFormError(error.message || 'Customer group could not be saved.');
    } finally {
      setIsGroupSaving(false);
    }
  };

  const handleAssignCustomerGroup = async (customer, groupId) => {
    if (groupAssignmentsInFlight.current.has(customer.id)) return;
    groupAssignmentsInFlight.current.add(customer.id);
    setGroupAssignmentsPending((current) => ({ ...current, [customer.id]: true }));
    try {
      const { response, body } = await authFetch(`/api/crm/customers/${encodeURIComponent(customer.id)}/group`, {
        method: 'PATCH',
        body: JSON.stringify({ group_id: groupId || null, expected_group_id: customer.group_id || null }),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        if (response.status === 409) {
          try { await refreshSystemData(); } catch { /* The conflict is still reported below. */ }
        }
        const error = new Error(body.message || 'Customer location could not be updated.');
        error.rejected = true;
        throw error;
      }
      try {
        await refreshSystemData();
        setMessage({ type: body.warning ? 'error' : 'success', text: body.warning || `Location group updated for ${customer.name}.` });
      } catch {
        setMessage({ type: 'error', text: 'The location was saved, but the customer list could not be refreshed. Refresh before trying again.' });
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.rejected ? error.message : 'The location update status is unknown. Refresh customer data before trying again.' });
    } finally {
      groupAssignmentsInFlight.current.delete(customer.id);
      setGroupAssignmentsPending((current) => {
        const next = { ...current }; delete next[customer.id]; return next;
      });
    }
  };

  const loadGroupSuggestions = async (afterId = '') => {
    if (suggestionsPending.current) return;
    suggestionsPending.current = true;
    setSuggestionsLoading(true);
    setFormError('');
    setGroupSuggestions([]);
    try {
      const { response, body } = await authFetch('/api/crm/customers/customer-groups/suggestions', {
        method: 'POST', body: JSON.stringify({ after_id: afterId, method: suggestionMethod }), timeoutMs: 75_000,
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) throw new Error(body.message || 'Suggestions could not be generated.');
      setGroupSuggestions(Array.isArray(body.suggestions) ? body.suggestions : []);
      setSuggestionCursor(body.next_cursor || null);
      setSuggestionExamined(body.examined);
    } catch (error) {
      setFormError(error.message || 'Suggestions could not be generated.');
    } finally {
      suggestionsPending.current = false;
      setSuggestionsLoading(false);
    }
  };

  const applyGroupSuggestion = async (suggestion) => {
    if (suggestionApplyPending.current) return;
    suggestionApplyPending.current = true;
    setSuggestionBusy(suggestion.customer_id);
    setFormError('');
    try {
      const { response, body } = await authFetch('/api/crm/customers/customer-groups/apply-suggestion', {
        method: 'POST', body: JSON.stringify(suggestion),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        const error = new Error(body.message || 'Suggestion could not be applied.');
        error.rejected = true;
        throw error;
      }
      if (!body.group_id) throw new Error('Invalid assignment response.');
      setGroupSuggestions((items) => items.filter((item) => item.customer_id !== suggestion.customer_id));
      try {
        await Promise.all([loadCustomerGroups(), refreshSystemData()]);
        setMessage({ type: 'success', text: 'Customer location group assigned.' });
      } catch {
        setFormError('The assignment was saved, but the list could not be refreshed. Refresh before retrying.');
      }
    } catch (error) {
      setFormError(error.rejected ? error.message : 'Assignment status is unknown. Refresh customer data before retrying.');
    } finally {
      suggestionApplyPending.current = false;
      setSuggestionBusy('');
    }
  };

  const availableGroupParents = customerGroups.filter((group) => {
    if (groupForm.group_type === 'line') return group.group_type === 'network';
    if (groupForm.group_type === 'estate') return ['network', 'line'].includes(group.group_type);
    if (groupForm.group_type === 'house') return group.group_type === 'estate';
    return false;
  });

  const downloadArchivedSource = async (archiveId, suggestedName) => {
    try {
      const response = await authFetch(`/api/crm/customers/import-archives/${encodeURIComponent(archiveId)}/download`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || 'Archived source file could not be downloaded.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = suggestedName || 'source-file';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), ARCHIVED_SOURCE_URL_RELEASE_DELAY_MS);
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Archived source file could not be downloaded.' });
    }
  };

  const selectImportFiles = (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = ''; // Allow selecting the same file again after cancel.
    if (!files.length || importInFlight.current) return;
    setImportAcknowledged(false);
    setPendingImportFiles(files);
  };

  const handleBulkImport = async () => {
    if (!pendingImportFiles.length || !importAcknowledged || importInFlight.current) return;
    const selectedFiles = pendingImportFiles;
    importInFlight.current = true;
    setIsImporting(true);
    setImportSummary(null);
    setMessage(null);

    try {
      const payload = new FormData();
      selectedFiles.forEach((file) => payload.append('files', file));
      payload.append('acknowledge_overwrite', 'true');
      const { response, body } = await authFetch('/api/crm/customers/import', {
        method: 'POST',
        body: payload,
        timeoutMs: 120_000,
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        const error = new Error(body?.message || 'Import failed.');
        error.importRejected = response.status >= 400 && response.status < 500 && response.status !== 408;
        throw error;
      }
      if (!body || !Array.isArray(body.summaries) || !body.totals || typeof body.totals !== 'object') {
        throw new Error('Invalid import report.');
      }
      setImportSummary(body);
      const importedCustomers = body.totals?.customersCreated || 0;
      const importedTickets = body.totals?.queriesCreated || 0;
      const needsReview = (Array.isArray(body.warnings) && body.warnings.length > 0) || body.summaries.some((summary) =>
        summary.type === 'Import error' || summary.type === 'Not recognized' || summary.type === 'Formula review' || summary.type === 'CSV error review'
        || summary.rowsSkipped > 0 || summary.profileTabsFailed > 0 || summary.unlinkedProfiles > 0 || summary.unlinkedCustomers > 0 || summary.ambiguousPayments > 0 || summary.invoiceConflicts > 0
      );
      setMessage({ type: needsReview ? 'error' : 'success', text: needsReview
        ? `Import finished with items needing review. ${importedCustomers} new customers, ${importedTickets} new queries. See the import report below.`
        : `Import complete: ${importedCustomers} new customers, ${importedTickets} new queries. See the import report below.` });
      try {
        await Promise.all([refreshSystemData(), loadCustomerGroups()]);
      } catch {
        setMessage({ type: 'error', text: 'The import finished, but the customer list could not be refreshed. Review the report before trying again.' });
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.importRejected ? error.message : 'Import status is unknown because the response was not received. Check the customer data and archived files before retrying.' });
    } finally {
      importInFlight.current = false;
      setIsImporting(false);
      setPendingImportFiles([]);
      setImportAcknowledged(false);
    }
  };

  const openPaymentModal = (customer = null) => {
    const initial = initialPayment(user);
    setPaymentData({
      ...initial,
      customer_id: customer?.id || '',
      customer_name: customer?.name || '',
      expected_customer_name: customer?.name || '',
      expected_voix_no: customer?.voix_no ?? null
    });
    setFormError('');
    setPaymentOutcomeUnknown(false);
    setIsPaymentModalOpen(true);
    loadOpenInvoices(customer?.id || '');
  };

  /**
   * Load the customer's open invoices for the payment form.
   *
   * Failure is deliberately silent: an invoice list is a convenience, and a
   * clerk must still be able to record money received if the lookup fails. The
   * selector simply renders disabled with an explanation.
   */
  const loadOpenInvoices = useCallback(async (customerId) => {
    if (!customerId) { setOpenInvoices([]); return; }
    setInvoicesLoading(true);
    try {
      // `authFetch` resolves to a raw Response here (it is destructured in some
      // screens, but not this one). Reading `.body` off it yields a ReadableStream,
      // which silently produced an empty list.
      const response = await authFetch(`/api/crm/customers/${encodeURIComponent(customerId)}/open-invoices`);
      const body = response?.ok ? await response.json() : null;
      setOpenInvoices(Array.isArray(body?.invoices) ? body.invoices : []);
    } catch {
      setOpenInvoices([]);
    } finally {
      setInvoicesLoading(false);
    }
  }, [authFetch]);

  const handleRecordPayment = async (event) => {
    event.preventDefault();
    if (paymentSavingRef.current || paymentOutcomeUnknown) return;
    setFormError('');
    const selectedCustomer = customers.find((item) => item.id === paymentData.customer_id);
    if (!selectedCustomer) {
      setFormError('Select an unambiguous customer profile from the suggestions before posting a payment.');
      return;
    }
    if (selectedCustomer.name !== paymentData.expected_customer_name || (selectedCustomer.voix_no ?? null) !== paymentData.expected_voix_no) {
      setFormError('Customer details changed. Select the customer again before posting.');
      return;
    }
    if (calculatedTax.gross <= 0) {
      setFormError('Enter a payment amount greater than zero.');
      return;
    }

    const durationMonths = paymentData.durationMonths === -1
      ? Number(paymentData.customMonths)
      : Number(paymentData.durationMonths);
    if (paymentData.durationMonths === -1
      && (!Number.isSafeInteger(durationMonths) || durationMonths < 1 || durationMonths > 120)) {
      setFormError('Custom payment duration must be a whole number from 1 to 120 months.');
      return;
    }

    paymentSavingRef.current = true;
    setIsPaymentSaving(true);
    try {
      const { response, body } = await authFetch(`/api/crm/customers/${encodeURIComponent(paymentData.customer_id)}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          entry_date: paymentData.date,
          expected_customer_name: paymentData.expected_customer_name,
          expected_voix_no: paymentData.expected_voix_no,
          inv_no: paymentData.reference || undefined,
          // Optional. When set the server settles that invoice in the same
          // transaction, so receivables and the CRM balance cannot disagree.
          invoice_id: paymentData.invoiceId || undefined,
          category: 'Monthly Bandwidth Subscription',
          description: `Subscription renewal (${durationMonths || 'one-off'} month${durationMonths === 1 ? '' : 's'})`,
          gross_amount: calculatedTax.gross,
          is_vat_exempt: paymentData.isVatExempt ? 1 : 0,
          vat_rate: paymentData.isVatExempt ? 0 : 7.5,
          vat_amount: calculatedTax.vat,
          net_amount: calculatedTax.net,
          payment_mode: paymentData.method,
          duration_months: durationMonths,
          next_due_date: calculatedDueDate,
          received_by: paymentData.receivedBy || user?.fullname || 'Customer Service'
        }),
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408) {
          setFormError(body.message || 'Payment was rejected.');
        } else {
          setPaymentOutcomeUnknown(true);
          setFormError('Payment status is unknown. Check the customer ledger before retrying to avoid a duplicate.');
        }
        return;
      }
      if (!body || !Number.isSafeInteger(body.payment_id)) throw new Error('Invalid payment response');
      setIsPaymentModalOpen(false);
      setPaymentData(initialPayment(user));
      setOpenInvoices([]);
      const warnings = Array.isArray(body.warnings) ? body.warnings.filter((warning) => typeof warning === 'string') : [];
      try {
        await refreshSystemData();
        if (activeProfile) await loadProfile(activeProfile);
      } catch {
        warnings.push('The payment was saved, but the customer list could not be refreshed. Refresh before trying again.');
      }
      setMessage({ type: warnings.length ? 'error' : 'success', text: warnings.length ? warnings.join(' ') : `Payment recorded. Next due date: ${dateText(body.next_due_date)}.` });
    } catch {
      setPaymentOutcomeUnknown(true);
      setFormError('Payment status is unknown. Check the customer ledger before retrying to avoid a duplicate.');
    } finally {
      paymentSavingRef.current = false;
      setIsPaymentSaving(false);
    }
  };

  const updateCustomerField = (field, value) => setCustomerForm((current) => ({ ...current, [field]: value }));
  /**
   * Update one payment field.
   *
   * Changing the customer must reload the invoice list: the header button opens
   * the form with nobody selected, so the list is fetched when the customer is
   * actually chosen, not when the dialog opens. Without this the selector stays
   * on "Do not settle a specific invoice" for every customer — the form looked
   * complete and silently could not settle anything.
   */
  const updatePaymentField = (field, value) => {
    setPaymentData((current) => ({ ...current, [field]: value }));
    if (field === 'customer_id') {
      // A different customer cannot inherit the previous selection or its list.
      setPaymentData((current) => ({ ...current, invoiceId: '' }));
      loadOpenInvoices(value);
    }
  };

  return (
    <ModuleLayout
      print
      title="Customer Profiles"
      subtitle="Subscriber accounts, support history, subscription payments and due reminders"
      wide
      icon={<Users className="h-6 w-6" />}
      csvExport={{
        filename: 'customer-accounts',
        rows: filteredCustomers,
        columns: [
          { label: 'Voix number', key: 'voix_no' },
          { label: 'Customer', key: 'name' },
          { label: 'Service plan', value: (customer) => customer.service_plan || customer.customer_type },
          { label: 'Network location', key: 'group_path' },
          { label: 'Payment schedule', key: 'payment_schedule' },
          { label: 'Payable (NGN)', key: 'amount_payable' },
          { label: 'Next due date', key: 'next_due_date' },
          { label: 'Outstanding balance (NGN)', key: 'outstanding_balance' }
        ]
      }}
      headerActions={canManageCustomers && (
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <button type="button" onClick={() => openPaymentModal()} className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-600 sm:w-auto">
            <CreditCard className="h-4 w-4" /> Record payment
          </button>
          <button type="button" onClick={() => { setFormError(''); setGroupForm({ name: '', group_type: 'line', parent_id: '' }); setIsGroupModalOpen(true); }} className="flex w-full items-center justify-center gap-2 rounded-lg bg-violet-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-violet-600 sm:w-auto">
            <MapPin className="h-4 w-4" /> Location groups
          </button>
          <button type="button" onClick={openCustomerModal} className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-500 sm:w-auto">
            <Plus className="h-4 w-4" /> Add customer
          </button>
          <input ref={fileInputRef} type="file" disabled={isImporting} accept=".csv,.xlsx,.xls,.html,.htm" multiple onChange={selectImportFiles} className="hidden" />
          <button type="button" ref={importButtonRef} onClick={() => fileInputRef.current?.click()} disabled={isImporting} title="Download Google Sheets as Excel files first; this imports a snapshot and does not sync changes." className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-800 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-slate-700 disabled:cursor-wait disabled:opacity-60 sm:w-auto">
            <Upload className="h-4 w-4" /> {isImporting ? 'Importing…' : 'Import legacy sheets'}
          </button>
        </div>
      )}
    >
      {message && (
        <div role="status" className={`mb-4 flex items-start justify-between gap-3 rounded-xl border p-3 text-sm ${message.type === 'error' ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900'}`}>
          <p>{message.text}</p>
          <button type="button" onClick={() => setMessage(null)} aria-label="Dismiss message" className="rounded p-0.5 opacity-70 hover:opacity-100"><X className="h-4 w-4" /></button>
        </div>
      )}

      {canManageCustomers && <p className="mb-4 text-xs text-slate-600">Legacy imports may overwrite matching records after confirmation. A complete conflict-by-conflict preview is not yet available; back up the database and test on a non-production copy before importing.</p>}

      {importSummary && (
        <section className="mb-5 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold">Legacy import report</h3>
            <p className="text-xs text-blue-800">Import a downloaded Excel or CSV snapshot; this does not sync live Google Sheets. Successfully archived uploads are retained unchanged.</p>
          </div>
          {importSummary.warnings?.map((warning, index) => <p key={index} className="mt-2 text-xs text-rose-700">{warning}</p>)}
          <div className="erp-readable-list mt-3 space-y-2">
            {importSummary.summaries?.map((summary, index) => (
              <div key={`${summary.source}-${index}`} className="rounded-lg border border-blue-100 bg-white/80 px-3 py-2">
                <p className="font-semibold">{summary.source} <span className="font-normal text-blue-700">· {summary.type}</span></p>
                {summary.type === 'Staff accounts' && (
                  <div className="mt-2 space-y-2 text-xs">
                    {summary.newAccounts?.length > 0 && (
                      <div className="rounded-md border border-amber-300 bg-amber-50 p-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-amber-950">
                            Temporary passwords — shown once, not stored anywhere. Hand them over securely.
                          </p>
                          <button
                            type="button"
                            onClick={() => copyStaffCredentials(summary.newAccounts, summary.source)}
                            className="rounded border border-amber-400 bg-white px-2 py-1 font-semibold text-amber-900 hover:bg-amber-100"
                          >
                            {copiedCredentials === summary.source ? 'Copied' : 'Copy all'}
                          </button>
                        </div>
                        {/* Stacked on a phone, inline on a desktop. `break-all` is
                            confined to the two machine-readable tokens so a role
                            name never splits mid-word, which is what made an
                            earlier version read "Cust omer Service". */}
                        <ul className="mt-1.5 space-y-1.5 text-amber-950">
                          {summary.newAccounts.map((account) => (
                            <li key={account.username} className="flex flex-col gap-0.5 sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-2">
                              <span className="font-mono break-all">{account.username}</span>
                              <span className="font-mono break-all font-semibold">{account.password}</span>
                              <span className="break-words text-amber-800">{account.roles?.join(', ')}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {summary.rejectedRows?.length > 0 && (
                      <div className="rounded-md border border-rose-200 bg-rose-50 p-2 text-rose-900">
                        <p className="font-semibold">Rows not imported</p>
                        <ul className="mt-1 space-y-0.5">
                          {summary.rejectedRows.map((entry) => (
                            <li key={`${summary.source}-${entry.row}`}>Row {entry.row}: {entry.reason}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {summary.demotedPrivileges?.length > 0 && (
                      <p className="text-blue-800">
                        Privileged roles were not granted from the file — an upload is not an authorisation. Grant them deliberately in HR:
                        {' '}{summary.demotedPrivileges.map((entry) => `${entry.name} (${entry.roles.join(', ')})`).join('; ')}
                      </p>
                    )}
                    {summary.unmappedRoles?.length > 0 && (
                      <p className="text-blue-800">
                        Unrecognised role text, imported with an operational role: {summary.unmappedRoles.map((entry) => `${entry.name} (${entry.roles.join(', ')})`).join('; ')}
                      </p>
                    )}
                    {summary.inactiveAccounts?.length > 0 && (
                      <p className="text-blue-800">Imported as inactive: {summary.inactiveAccounts.join(', ')}</p>
                    )}
                  </div>
                )}
                {summary.message && (
                  <p className={`mt-0.5 text-xs ${
                    summary.type === 'Staff accounts' && (summary.staffCreated || summary.staffUpdated)
                      ? 'text-blue-800'
                      : 'text-rose-700'
                  }`}>
                    {summary.message}
                  </p>
                )}
                <p className="mt-1 text-xs text-blue-800">
                  {summary.customersCreated !== undefined && `${summary.customersCreated} created · ${summary.customersUpdated || 0} merged`}
                  {summary.customersGrouped !== undefined && ` · ${summary.customersGrouped} assigned to a network location group`}
                  {summary.paymentEntriesImported !== undefined && ` · ${summary.paymentEntriesImported} payment periods`}
                  {summary.paymentRowsImported !== undefined && ` · ${summary.paymentRowsImported} profile payment rows`}
                  {summary.supportRowsImported !== undefined && ` · ${summary.supportRowsImported} profile support rows`}
                  {summary.profileTabsImported !== undefined && ` · ${summary.profileTabsImported} profile tabs`}
                  {summary.profileTabsFailed > 0 && ` · ${summary.profileTabsFailed} profile tabs failed`}
                  {summary.unlinkedProfiles > 0 && ` · ${summary.unlinkedProfiles} profiles unlinked; review customer identities`}
                  {summary.unlinkedCustomers > 0 && ` · ${summary.unlinkedCustomers} records unlinked; review customer identities`}
                  {summary.ambiguousPayments > 0 && ` · ${summary.ambiguousPayments} deployment payments need ledger review`}
                  {summary.invoiceConflicts > 0 && ` · ${summary.invoiceConflicts} invoice conflicts skipped; review ledger entries`}
                  {summary.type === 'Formula review' && `${summary.formulaCells} formula cells · ${summary.unavailableFormulaCells} missing or error results${summary.importBlocked ? ' · workbook not imported' : ' · saved results used'}`}
                  {summary.type === 'CSV error review' && `${summary.errorCells} spreadsheet error cells · CSV not imported`}
                  {summary.queriesCreated !== undefined && `${summary.queriesCreated} queries created · ${summary.queriesUpdated || 0} updated`}
                  {summary.deploymentsCreated !== undefined && `${summary.deploymentsCreated} deployments created · ${summary.deploymentsUpdated || 0} updated`}
                  {summary.salesCreated !== undefined && `${summary.salesCreated} leads created · ${summary.salesUpdated || 0} updated`}
                  {summary.staffCreated !== undefined && `${summary.staffCreated} accounts created · ${summary.staffUpdated || 0} updated`}
                  {summary.unknownStages > 0 && ` · ${summary.unknownStages} rows had an unknown stage and were imported as Lead`}
                  {summary.ledgerEntriesImported !== undefined && `${summary.ledgerEntriesImported} ledger rows imported`}
                  {summary.rowsSkipped > 0 && ` · ${summary.rowsSkipped} ${summary.rejectedRows ? 'row(s) refused, see below' : 'empty, invalid, or ambiguous rows skipped'}`}
                </p>
                {summary.type === 'Not recognized' && summary.observedHeaders?.length > 0 && (
                  <p className="mt-2 break-words text-xs text-rose-800">
                    <span className="font-bold">Columns found:</span> {summary.observedHeaders.slice(0, 15).join(', ')}
                    {summary.observedHeaders.length > 15 ? `, and ${summary.observedHeaders.length - 15} more` : ''}
                  </p>
                )}
                {summary.type === 'Formula review' && summary.formulaLocations?.length > 0 && <p className="mt-2 break-words text-xs text-rose-800">Cells to check (up to 20): {summary.formulaLocations.map((item) => `${item.sheet}!${item.cell}`).join(', ')}</p>}
                {summary.type === 'CSV error review' && summary.errorLocations?.length > 0 && <p className="mt-2 break-words text-xs text-rose-800">Cells to check (up to 20): {summary.errorLocations.map((item) => `${item.sheet}!${item.cell}`).join(', ')}</p>}
                {summary.type === 'Original file archived' && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-blue-50 px-2.5 py-2 text-xs text-blue-900">
                    <span>{summary.fileBytes?.toLocaleString()} bytes · {summary.sheetsArchived} sheets · {summary.sourceRowsPreserved?.toLocaleString()} source rows retained</span>
                    <button type="button" onClick={() => downloadArchivedSource(summary.archiveId, summary.originalName)} className="rounded-md border border-blue-200 bg-white px-2.5 py-1.5 font-bold text-blue-800 hover:bg-blue-100">Download original</button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-blue-800">Successfully archived XLSX, XLS, CSV and HTML uploads are retained unchanged; the report notes any indexing errors. Staff rosters become real accounts with generated passwords shown once — privileged roles such as Management or Admin are never granted from a file. Mapped imports include the customer profile workbook’s individual payments and support logs, client and enterprise lists, query logs, deployments, day books, sales pipeline exports, staff rosters and the HTML income records. Unmapped cells remain in the downloadable original.</p>
        </section>
      )}

      {dueCustomers.length > 0 && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          <div>
            <p className="font-bold">Payment follow-up: {dueCustomers.length} active account{dueCustomers.length === 1 ? '' : 's'} due or overdue</p>
            <p className="mt-1 text-xs text-amber-900">In-app reminders are sent to Customer Service, Accounting and management users for accounts due within the {paymentReminderDays}-day notice window or already overdue.</p>
          </div>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:mb-6 sm:p-4">
        <Search className="h-5 w-5 shrink-0 text-slate-400" />
        <input
          type="search"
          aria-label="Search customer accounts"
          placeholder="Search name, Voix No., MAC, phone, email, IP, or address…"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          className="min-w-48 flex-1 bg-transparent text-sm font-medium text-slate-900 outline-none placeholder:text-slate-400"
        />
        <select
          aria-label="Filter customer accounts"
          value={accountFilter}
          onChange={(event) => setAccountFilter(event.target.value)}
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 sm:w-auto"
        >
          <option value="all">All accounts</option>
          <option value="due">Due or overdue</option>
          <option value="overdue">Overdue only</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
        <span aria-live="polite" className="whitespace-nowrap text-xs font-semibold text-slate-500">{filteredCustomers.length} accounts</span>
      </div>

      <details className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <summary className="cursor-pointer font-bold text-slate-800">More filters and sorting</summary>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['status', 'Account status', 'status'], ['type', 'Customer type', 'customer_type'],
            ['plan', 'Service plan', 'service_plan'], ['schedule', 'Payment schedule', 'payment_schedule']
          ].map(([key, label, field]) => <Field key={key} label={label}>
            <select value={advancedFilters[key]} onChange={(event) => updateAdvancedFilter(key, event.target.value)} className={inputClass}>
              <option value="">All</option>{filterOptions[field].map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </Field>)}
          <Field label="Network location (includes descendants)">
            <select value={advancedFilters.group} onChange={(event) => updateAdvancedFilter('group', event.target.value)} className={inputClass}>
              <option value="">All locations</option><option value="__unassigned__">Not assigned</option>
              {customerGroups.map((group) => <option key={group.id} value={group.id}>{group.path || group.name}</option>)}
            </select>
          </Field>
          <Field label="Next due on or after"><input type="date" value={advancedFilters.dueFrom} onChange={(event) => updateAdvancedFilter('dueFrom', event.target.value)} className={inputClass} /></Field>
          <Field label="Next due on or before"><input type="date" value={advancedFilters.dueTo} onChange={(event) => updateAdvancedFilter('dueTo', event.target.value)} className={inputClass} /></Field>
          <Field label="Minimum outstanding balance"><input type="number" step="0.01" value={advancedFilters.minBalance} onChange={(event) => updateAdvancedFilter('minBalance', event.target.value)} className={inputClass} /></Field>
          <Field label="Maximum outstanding balance"><input type="number" step="0.01" value={advancedFilters.maxBalance} onChange={(event) => updateAdvancedFilter('maxBalance', event.target.value)} className={inputClass} /></Field>
          <Field label="Sort customers by"><select value={advancedFilters.sort} onChange={(event) => updateAdvancedFilter('sort', event.target.value)} className={inputClass}>
            <option value="name">Customer name</option><option value="voix_no">Voix number</option><option value="customer_type">Customer type</option><option value="service_plan">Service plan</option><option value="group_path">Location</option><option value="status">Status</option><option value="next_due_date">Next due date</option><option value="last_payment_date">Last payment date</option><option value="outstanding_balance">Outstanding balance</option><option value="amount_payable">Amount payable</option><option value="amount_paid">Amount paid</option>
          </select></Field>
          <Field label="Sort direction"><select value={advancedFilters.direction} onChange={(event) => updateAdvancedFilter('direction', event.target.value)} className={inputClass}><option value="asc">Ascending</option><option value="desc">Descending</option></select></Field>
          <div className="flex items-end"><button type="button" onClick={() => { setSearchQuery(''); setAccountFilter('all'); setAdvancedFilters({ ...EMPTY_CUSTOMER_FILTERS }); }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700">Clear all filters</button></div>
        </div>
        <p className="mt-3 text-xs text-slate-600">Filters combine; missing dates and balances are excluded from ranges. Missing sort values appear last. CSV export uses the filtered order.</p>
      </details>

      <p className="mb-2 text-xs text-slate-600 sm:hidden">Swipe across the customer table to see location, billing and profile actions.</p>
      <div role="region" aria-label="Customer accounts table, scroll horizontally for all columns" tabIndex={0} className="w-full overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600">
        {/* Column widths are percentages, not fixed pixels: a fixed 1340px table
            forced a horizontal scroll on a 1440px laptop and pushed the Profile
            action off the edge, which is the complaint that started this. Every
            cell already truncates with a title tooltip, so the columns can share
            whatever width the viewport gives them. The 900px floor keeps a phone
            readable by scrolling instead of crushing eight columns. */}
        <table className="erp-readable-table w-full min-w-[900px] table-fixed text-left text-sm">
          <colgroup>
            <col style={{ width: '9%' }} />
            <col style={{ width: '17%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '19%' }} />
            <col style={{ width: '13%' }} />
            <col style={{ width: '11%' }} />
            <col style={{ width: '9%' }} />
            <col style={{ width: '8%' }} />
          </colgroup>
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-700">
            <tr>
              <th scope="col" className="whitespace-nowrap p-3 font-bold">Voix No.</th>
              <th scope="col" className="p-3 font-bold">Customer</th>
              <th scope="col" className="p-3 font-bold">Service</th>
              <th scope="col" className="p-3 font-bold">Network location</th>
              <th scope="col" className="whitespace-nowrap p-3 font-bold">Subscription</th>
              <th scope="col" className="whitespace-nowrap p-3 font-bold">Next due</th>
              <th scope="col" className="whitespace-nowrap p-3 text-right font-bold">Balance</th>
              <th scope="col" className="p-3 text-right font-bold">Profile</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredCustomers.map((customer) => {
              const due = dueLabel(customer.next_due_date, paymentReminderDays);
              return (
                <tr key={customer.id} className="transition hover:bg-slate-50">
                  <td className="whitespace-nowrap p-3 font-mono text-xs font-bold text-blue-800">
                    <span className="block w-full truncate" title={customer.voix_no || '—'}>{customer.voix_no || '—'}</span>
                  </td>
                  <td className="p-3">
                    <p className="truncate font-bold text-slate-900" title={customer.name}>{customer.name}</p>
                    <p className="mt-0.5 truncate text-xs text-slate-500" title={customer.phone || customer.email || customer.address || ''}>{customer.phone || customer.email || customer.address || 'Contact details not added'}</p>
                  </td>
                  <td className="p-3">
                    <p className="truncate font-semibold text-slate-800" title={customer.service_plan || customer.customer_type || ''}>{customer.service_plan || customer.customer_type || '—'}</p>
                    <p className="mt-0.5 truncate text-xs text-slate-500" title={`${customer.ip_address || 'No IP assigned'} · ${customer.mac_address || 'No MAC recorded'}`}>{customer.ip_address || 'No IP assigned'} · {customer.mac_address || 'No MAC recorded'}</p>
                  </td>
                  <td className="p-3">
                    {canManageCustomers ? (
                      <select
                        value={customer.group_id || ''}
                        disabled={Boolean(groupAssignmentsPending[customer.id])}
                        aria-busy={Boolean(groupAssignmentsPending[customer.id])}
                        onChange={(event) => handleAssignCustomerGroup(customer, event.target.value)}
                        aria-label={`Network location group for ${customer.name}`}
                        className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs text-slate-900"
                      >
                        <option value="">Not assigned</option>
                        {customerGroups.map((group) => <option key={group.id} value={group.id}>{group.path || group.name}</option>)}
                      </select>
                    ) : <span className="block truncate text-xs font-semibold text-slate-700" title={customer.group_path || 'Not assigned'}>{customer.group_path || 'Not assigned'}</span>}
                  </td>
                  <td className="p-3">
                    <p className="truncate font-semibold text-slate-800" title={customer.payment_schedule || '—'}>{customer.payment_schedule || '—'}</p>
                    <p className="mt-0.5 whitespace-nowrap text-xs text-slate-500">Payable {formatMoney(customer.amount_payable, { maximumFractionDigits: 0 })}</p>
                  </td>
                  <td className="p-3">
                    <span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-[10px] font-bold ${due?.classes || 'bg-slate-100 text-slate-600'}`}>
                      {due?.text || dateText(customer.next_due_date)}
                    </span>
                    <p className="mt-1 whitespace-nowrap text-xs text-slate-500">{dateText(customer.next_due_date)}</p>
                  </td>
                  <td className="whitespace-nowrap p-3 text-right font-mono font-bold text-slate-900">{formatMoney(customer.outstanding_balance, { maximumFractionDigits: 0 })}</td>
                  <td className="p-3 text-right">
                    <button type="button"
                      onClick={() => loadProfile(customer)}
                      aria-label={`View full profile for ${customer.name}`}
                      title="View full profile"
                      className="w-full rounded-lg bg-slate-900 px-2 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-slate-700"
                    >
                      {/* The column is ~100px wide on a laptop: "View full
                          profile" wrapped onto three lines and made every row
                          taller. The label is short, the tooltip and accessible
                          name still say exactly what it does. */}
                      View
                    </button>
                  </td>
                </tr>
              );
            })}
            {filteredCustomers.length === 0 && <tr><td colSpan="8" className="p-8 text-center font-medium text-slate-500">No customer accounts match the current search and filter.</td></tr>}
          </tbody>
        </table>
      </div>

      {pendingImportFiles.length > 0 && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-2 sm:p-4">
          <section ref={importDialogRef} role="dialog" aria-modal="true" aria-labelledby="import-confirm-title" aria-busy={isImporting} className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6">
            <h2 id="import-confirm-title" className="text-lg font-black text-slate-900">Confirm legacy import</h2>
            <p className="mt-2 text-sm text-rose-900">Importing can overwrite existing records. A conflict-by-conflict preview is not available. Back up the database and test on a non-production copy first.</p>
            <p className="mt-2 text-sm font-semibold text-rose-900">Do not upload employee lists here. Use the HR staff importer; files uploaded here are archived for CRM import access.</p>
            <p className="mt-2 text-sm text-slate-700">Formulas are not recalculated. Saved spreadsheet results may be stale, and scripts, macros and custom functions are not converted or executed. Recalculate and verify exports before importing; CSV files containing recognized spreadsheet error values are archived but not imported.</p>
            <p className="mt-3 text-sm font-bold text-slate-800">Selected files ({pendingImportFiles.length})</p>
            <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-2 text-sm text-slate-700">
              {pendingImportFiles.map((file, index) => <li key={`${index}-${file.name}`} className="break-all">{file.name} · {file.size.toLocaleString()} bytes</li>)}
            </ul>
            <label className="mt-4 flex items-start gap-2 text-sm font-semibold text-slate-800">
              <input type="checkbox" checked={importAcknowledged} disabled={isImporting} onChange={(event) => setImportAcknowledged(event.target.checked)} className="mt-1 h-4 w-4" />
              <span>I understand existing records may be overwritten without a detailed conflict preview.</span>
            </label>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button ref={importCancelRef} type="button" disabled={isImporting} onClick={() => { setPendingImportFiles([]); setImportAcknowledged(false); }} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold disabled:opacity-50">Cancel</button>
              <button type="button" disabled={isImporting || !importAcknowledged} onClick={handleBulkImport} className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{isImporting ? 'Importing…' : 'Confirm and import'}</button>
            </div>
          </section>
        </div>
      )}

      {activeProfile && (
        <CustomerProfileModal
          key={activeProfile.id}
          customer={activeProfile}
          profileData={profileData}
          loading={profileLoading}
          profileError={profileError}
          onRetry={() => loadProfile(activeProfile)}
          onClose={() => { cancelProfileRequest(); setActiveProfile(null); setProfileData(null); }}
          onRecordPayment={openPaymentModal}
          authFetch={authFetch}
          hasRole={hasRole}
        />
      )}

      {isPaymentModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-2 sm:p-4" onMouseDown={(event) => event.target === event.currentTarget && !isPaymentSaving && setIsPaymentModalOpen(false)}>
          <section ref={paymentDialogRef} role="dialog" aria-modal="true" aria-labelledby="payment-modal-title" className="max-h-[94vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6">
            <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 id="payment-modal-title" className="flex items-center gap-2 text-lg font-black text-slate-900"><CreditCard className="h-5 w-5 text-emerald-700" /> Record subscription payment</h2>
                <p className="mt-1 text-xs text-slate-500">Payment and profile balance are saved together with an accounting ledger record.</p>
              </div>
              <button type="button" onClick={() => setIsPaymentModalOpen(false)} disabled={isPaymentSaving} aria-label="Close payment dialog" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:cursor-wait disabled:opacity-50"><X className="h-4 w-4" /></button>
            </div>

            {formError && <p role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{formError}</p>}
            <form onSubmit={handleRecordPayment} aria-busy={isPaymentSaving}>
              <fieldset disabled={isPaymentSaving} className="grid min-w-0 grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2 sm:gap-4">
                <Field label="Customer / enterprise" className="sm:col-span-2">
                  <input
                    list="payment-customers"
                    required
                    placeholder="Type a customer name or Voix Number…"
                    value={paymentData.customer_name}
                    onChange={(event) => {
                      const selectedName = event.target.value;
                      const customer = resolveCustomerSelection(customers, selectedName);
                      setPaymentData((current) => ({
                        ...current,
                        customer_name: selectedName,
                        customer_id: customer?.id || '',
                        expected_customer_name: customer?.name || '',
                        expected_voix_no: customer?.voix_no ?? null,
                        // A different customer cannot inherit the previous invoice.
                        invoiceId: ''
                      }));
                      // This control writes state directly (it is a datalist-backed
                      // text input), so the invoice reload has to happen here as
                      // well as in updatePaymentField.
                      loadOpenInvoices(customer?.id || '');
                    }}
                    className={inputClass}
                  />
                  <datalist id="payment-customers">
                    {customers.map((customer) => <option key={customer.id} value={customerSelectionLabel(customer)} />)}
                  </datalist>
                  <span className="mt-1 block text-xs text-slate-600">{paymentData.customer_id && activePaymentCustomer ? `Selected: ${customerSelectionLabel(activePaymentCustomer)}` : 'Select a unique customer; use a listed name and ID when names or Voix numbers are shared.'}</span>
                </Field>

                <Field label="Payment date">
                  <input type="date" required value={paymentData.date} onChange={(event) => updatePaymentField('date', event.target.value)} className={inputClass} />
                </Field>
                <Field label="Payment method">
                  <select value={paymentData.method} onChange={(event) => updatePaymentField('method', event.target.value)} className={inputClass}>
                    <option>Bank Transfer</option><option>Cash</option><option>Card Payment</option><option>POS</option><option>Other</option>
                  </select>
                </Field>
                <Field label="Payment reference (optional)">
                  <input type="text" placeholder="Receipt or transfer reference" value={paymentData.reference} onChange={(event) => updatePaymentField('reference', event.target.value)} className={inputClass} />
                </Field>
                <Field label="Subscription duration">
                  <select value={paymentData.durationMonths} onChange={(event) => updatePaymentField('durationMonths', Number(event.target.value))} className={inputClass}>
                    <option value={1}>1 month · Monthly</option>
                    <option value={2}>2 months</option>
                    <option value={3}>3 months · Quarterly</option>
                    <option value={6}>6 months · Biannual</option>
                    <option value={12}>12 months · Annual</option>
                    <option value={0}>One-off payment</option>
                    <option value={-1}>Custom duration</option>
                  </select>
                </Field>
                {paymentData.durationMonths === -1 && (
                  <Field label="Custom duration in months">
                    <input type="number" min="1" max="120" required value={paymentData.customMonths} onChange={(event) => updatePaymentField('customMonths', event.target.value)} className={inputClass} />
                  </Field>
                )}
                <Field label="Next due date (calculated)">
                  <input type="date" readOnly value={calculatedDueDate} className={`${inputClass} bg-slate-100 text-slate-700`} />
                </Field>

                <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs font-bold text-amber-950">Payment amount and VAT</p>
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                      <input type="checkbox" checked={paymentData.isVatExempt} onChange={(event) => updatePaymentField('isVatExempt', event.target.checked)} className="rounded border-slate-400 text-emerald-600 focus:ring-emerald-500" />
                      VAT exempt
                    </label>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="Amount received (NGN)">
                      <input type="number" required min="0.01" step="0.01" placeholder="0.00" value={paymentData.amount} onChange={(event) => updatePaymentField('amount', event.target.value)} className={inputClass} />
                    </Field>
                    <Field label="VAT calculation">
                      <select disabled={paymentData.isVatExempt} value={paymentData.vatCalculationType} onChange={(event) => updatePaymentField('vatCalculationType', event.target.value)} className={`${inputClass} disabled:bg-slate-100`}>
                        <option value="INCLUSIVE">Inclusive · within total</option>
                        <option value="EXCLUSIVE">Exclusive · add 7.5%</option>
                      </select>
                    </Field>
                  </div>
                  <div className="grid grid-cols-3 gap-2 border-t border-amber-200 pt-2 text-xs font-bold text-slate-800">
                    <p>Gross: {formatMoney(calculatedTax.gross)}</p>
                    <p>VAT: {formatMoney(calculatedTax.vat)}</p>
                    <p>Net: {formatMoney(calculatedTax.net)}</p>
                  </div>
                </div>

                <Field label="Settle an invoice (optional)" className="sm:col-span-2">
                  <select
                    value={paymentData.invoiceId}
                    onChange={(event) => updatePaymentField('invoiceId', event.target.value)}
                    className={inputClass}
                    aria-describedby="invoice-link-help"
                  >
                    <option value="">
                      {invoicesLoading ? 'Loading invoices…' : 'Do not settle a specific invoice'}
                    </option>
                    {openInvoices.map((invoice) => (
                      <option key={invoice.id} value={invoice.id}>
                        {invoice.invoice_number} · {formatMoney(invoice.outstanding_kobo / 100)} outstanding · due {new Date(`${invoice.due_date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}
                      </option>
                    ))}
                  </select>
                  <p id="invoice-link-help" className="mt-1 text-xs text-slate-600">
                    {invoicesLoading
                      ? 'Checking this customer’s open invoices…'
                      : openInvoices.length
                        ? 'Choosing an invoice settles it in Accounting and moves the customer balance in one step. The amount must not exceed what it owes.'
                        : 'This customer has no open invoices. The payment still updates the customer balance and the ledger.'}
                  </p>
                </Field>

                <Field label="Received by" className="sm:col-span-2">
                  <input type="text" required value={paymentData.receivedBy} onChange={(event) => updatePaymentField('receivedBy', event.target.value)} className={inputClass} />
                </Field>

                <div className="flex flex-col-reverse gap-2 border-t border-slate-200 pt-4 sm:col-span-2 sm:flex-row sm:justify-end">
                  <button type="button" onClick={() => setIsPaymentModalOpen(false)} className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-200 disabled:cursor-wait disabled:opacity-60">Cancel</button>
                  {paymentOutcomeUnknown && <button type="button" onClick={() => { setPaymentOutcomeUnknown(false); setFormError(''); }} className="rounded-lg border border-amber-500 px-4 py-2.5 text-sm font-bold text-amber-900">I checked the ledger; allow retry</button>}
                  <button type="submit" disabled={isPaymentSaving || paymentOutcomeUnknown} className="rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60">
                    {isPaymentSaving ? 'Posting payment…' : 'Post payment'}
                  </button>
                </div>
              </fieldset>
            </form>
          </section>
        </div>
      )}

      {isCustomerModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-2 sm:p-4" onMouseDown={(event) => event.target === event.currentTarget && !isCustomerSaving && cancelCustomerModal()}>
          <section ref={customerDialogRef} role="dialog" aria-modal="true" aria-labelledby="customer-create-title" aria-busy={isCustomerSaving} className="max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6">
            <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 id="customer-create-title" className="text-lg font-black text-slate-900">Create customer profile</h2>
                <p className="mt-1 text-xs text-slate-500">Keep service, contact and billing data together in one account.</p>
              </div>
              <button type="button" onClick={cancelCustomerModal} disabled={isCustomerSaving} aria-label="Close customer form" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:cursor-wait disabled:opacity-50"><X className="h-4 w-4" /></button>
            </div>

            {formError && <p role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{formError}</p>}
            <form onSubmit={handleManualAdd} aria-busy={isCustomerSaving}>
              <fieldset disabled={isCustomerSaving} className="grid grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Voix Number"><input type="text" placeholder="Optional · auto-generated" value={customerForm.voix_no} onChange={(event) => updateCustomerField('voix_no', event.target.value)} className={inputClass} /></Field>
              <Field label="Customer name" className="sm:col-span-2"><input type="text" required value={customerForm.name} onChange={(event) => updateCustomerField('name', event.target.value)} className={inputClass} /></Field>
              <Field label="Customer type">
                <select value={customerForm.customer_type} onChange={(event) => updateCustomerField('customer_type', event.target.value)} className={inputClass}><option>FTTH</option><option>Enterprise</option></select>
              </Field>
              <Field label="Service plan / bandwidth"><input type="text" placeholder="e.g. 50 Mbps Fiber" value={customerForm.service_plan} onChange={(event) => updateCustomerField('service_plan', event.target.value)} className={inputClass} /></Field>
              <Field label="Account status">
                <select value={customerForm.status} onChange={(event) => updateCustomerField('status', event.target.value)} className={inputClass}><option>Active</option><option>Inactive</option><option>Suspended</option></select>
              </Field>
              <Field label="Location group">
                <select value={customerForm.group_id || ''} onChange={(event) => updateCustomerField('group_id', event.target.value)} className={inputClass}>
                  <option value="">Not assigned</option>
                  {customerGroups.map((group) => <option key={group.id} value={group.id}>{group.path || group.name}</option>)}
                </select>
              </Field>
              <Field label="Phone number"><input type="tel" value={customerForm.phone} onChange={(event) => updateCustomerField('phone', event.target.value)} className={inputClass} /></Field>
              <Field label="Email address"><input type="email" value={customerForm.email} onChange={(event) => updateCustomerField('email', event.target.value)} className={inputClass} /></Field>
              <Field label="MAC address"><input type="text" value={customerForm.mac_address} onChange={(event) => updateCustomerField('mac_address', event.target.value)} className={inputClass} /></Field>
              <Field label="IP address"><input type="text" value={customerForm.ip_address} onChange={(event) => updateCustomerField('ip_address', event.target.value)} className={inputClass} /></Field>
              <Field label="Payment schedule">
                <select value={customerForm.payment_schedule} onChange={(event) => updateCustomerField('payment_schedule', event.target.value)} className={inputClass}><option>Monthly</option><option>2 Months</option><option>Quarterly</option><option>Biannually</option><option>Annually</option></select>
              </Field>
              <Field label="Amount payable (NGN)"><input type="number" min="0" step="0.01" value={customerForm.amount_payable} onChange={(event) => updateCustomerField('amount_payable', event.target.value)} className={inputClass} /></Field>
              <Field label="Last payment amount (NGN)"><input type="number" min="0" step="0.01" value={customerForm.amount_paid} onChange={(event) => updateCustomerField('amount_paid', event.target.value)} className={inputClass} /></Field>
              <Field label="Outstanding balance (NGN)"><input type="number" min="0" step="0.01" value={customerForm.outstanding_balance} onChange={(event) => updateCustomerField('outstanding_balance', event.target.value)} className={inputClass} /></Field>
              <Field label="Bank received"><input type="text" value={customerForm.bank_received} onChange={(event) => updateCustomerField('bank_received', event.target.value)} className={inputClass} /></Field>
              <Field label="Last payment date"><input type="date" value={customerForm.last_payment_date} onChange={(event) => updateCustomerField('last_payment_date', event.target.value)} className={inputClass} /></Field>
              <Field label="Next due date"><input type="date" value={customerForm.next_due_date} onChange={(event) => updateCustomerField('next_due_date', event.target.value)} className={inputClass} /></Field>
              <Field label="Physical address" className="sm:col-span-2 lg:col-span-3"><input type="text" value={customerForm.address} onChange={(event) => updateCustomerField('address', event.target.value)} className={inputClass} /></Field>
              <div className="flex flex-col-reverse gap-2 border-t border-slate-200 pt-4 sm:col-span-2 sm:flex-row sm:justify-end lg:col-span-3">
                <button type="button" onClick={cancelCustomerModal} className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-200 disabled:cursor-wait disabled:opacity-60">Cancel</button>
                <button type="submit" disabled={isCustomerSaving} className="inline-flex items-center justify-center rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60">
                  {isCustomerSaving && <LoaderCircle aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />}
                  {isCustomerSaving ? 'Creating profile…' : 'Create profile'}
                </button>
              </div>
              </fieldset>
            </form>
          </section>
        </div>
      )}

      {isGroupModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-2 sm:p-4" onMouseDown={(event) => event.target === event.currentTarget && setIsGroupModalOpen(false)}>
          <section ref={groupDialogRef} role="dialog" aria-modal="true" aria-labelledby="customer-groups-title" className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6">
            <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 id="customer-groups-title" className="text-lg font-black text-slate-900">Network location groups</h2>
                <p className="mt-1 text-xs text-slate-500">Build Main 1 → line → estate → house. Estates can also sit directly under Main 1.</p>
              </div>
              <button type="button" onClick={() => setIsGroupModalOpen(false)} aria-label="Close location group manager" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>

            <div className="mb-4 flex flex-wrap gap-2 text-[10px] font-bold text-slate-700">
              {['network', 'line', 'estate', 'house'].map((type) => (
                <span key={type} className="rounded-full bg-slate-100 px-2.5 py-1">{type}: {customerGroups.filter((group) => group.group_type === type).length}</span>
              ))}
            </div>
            {formError && <p role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{formError}</p>}
            <section aria-label="AI grouping assistant" className="mb-5 rounded-xl border border-violet-200 bg-violet-50 p-3">
              <h3 className="font-bold text-violet-950">Customer grouping assistant</h3>
              <p className="mt-1 text-xs text-slate-700">Review each suggestion before applying. Existing assignments are never replaced.</p>
              <label className="mt-3 block text-xs font-bold text-slate-800">Suggestion method
                <select value={suggestionMethod} disabled={suggestionsLoading || Boolean(suggestionBusy)} onChange={(event) => { setSuggestionMethod(event.target.value); setGroupSuggestions([]); setSuggestionCursor(null); setSuggestionExamined(null); }} className={`${inputClass} mt-1`}>
                  <option value="learned">Local learning model (no setup)</option>
                  <option value="builtin">Voix prefix matcher (no setup)</option>
                  <option value="ollama">Local Ollama language model (setup required)</option>
                </select>
              </label>
              <p className="mt-2 text-xs text-slate-700">{suggestionMethod === 'learned' ? 'The local model learns from similar names in existing assigned accounts. It is not a language model, needs at least three agreeing examples, and never infers houses. Incorrect or insufficient examples can produce wrong or no suggestions.' : suggestionMethod === 'builtin' ? 'The prefix matcher uses existing assignments and never infers houses; uncertain matches are omitted.' : 'Sends up to 20 unassigned customer names and Voix IDs to the locally configured Ollama service.'}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={suggestionsLoading || Boolean(suggestionBusy)} onClick={() => loadGroupSuggestions()} className="rounded bg-violet-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-60">{suggestionsLoading ? 'Generating…' : 'Generate suggestions'}</button>
                {suggestionCursor && <button type="button" disabled={suggestionsLoading || Boolean(suggestionBusy)} onClick={() => loadGroupSuggestions(suggestionCursor)} className="rounded border border-violet-300 px-3 py-2 text-xs font-bold disabled:opacity-60">Next batch</button>}
              </div>
              {suggestionExamined !== null && <p className="mt-2 text-xs text-slate-600">Examined {suggestionExamined}; suggested {groupSuggestions.length}. Ordered by customer ID; regenerate to revisit earlier customers.</p>}
              {suggestionExamined > 0 && groupSuggestions.length === 0 && !suggestionsLoading && <p className="mt-2 text-xs text-slate-700">No confident suggestions in this batch. Try the next batch or select another method. The local learning model needs at least three similar accounts already assigned to the same estate.</p>}
              <ul className="mt-3 space-y-2">
                {groupSuggestions.map((item) => <li key={item.customer_id} className="rounded border border-violet-200 bg-white p-2 text-xs">
                  <p className="break-words font-bold">{item.name} {item.voix_no ? `· ${item.voix_no}` : ''}</p>
                  {item.reason && <p className="mt-1 break-words text-slate-600">{item.reason}</p>}
                  <div className="my-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {['network', 'line', 'estate', 'house'].map((field) => <label key={field} className="font-semibold capitalize">{field}
                      <input aria-label={`${field} for ${item.name}`} maxLength={100} value={item[field]} disabled={Boolean(suggestionBusy) || suggestionsLoading} onChange={(event) => {
                        const value = event.target.value;
                        setGroupSuggestions((items) => items.map((entry) => entry.customer_id === item.customer_id ? { ...entry, [field]: value } : entry));
                      }} className={`${inputClass} mt-1`} />
                    </label>)}
                  </div>
                  <button type="button" disabled={Boolean(suggestionBusy) || suggestionsLoading} onClick={() => applyGroupSuggestion(item)} className="rounded bg-violet-700 px-2 py-1 font-bold text-white disabled:opacity-60">{suggestionBusy === item.customer_id ? 'Applying…' : 'Apply this suggestion'}</button>
                </li>)}
              </ul>
            </section>
            <form onSubmit={handleGroupSave} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Group type">
                <select value={groupForm.group_type} onChange={(event) => setGroupForm({ ...groupForm, group_type: event.target.value, parent_id: '' })} className={inputClass}>
                  <option value="network">Network (Main 1)</option>
                  <option value="line">Line</option>
                  <option value="estate">Estate</option>
                  <option value="house">House</option>
                </select>
              </Field>
              <Field label="Group name">
                <input required autoFocus value={groupForm.name} onChange={(event) => setGroupForm({ ...groupForm, name: event.target.value })} placeholder={groupForm.group_type === 'network' ? 'Main 1' : 'Enter the group name'} className={inputClass} />
              </Field>
              {groupForm.group_type !== 'network' && (
                <Field label="Parent group" className="sm:col-span-2">
                  <select required value={groupForm.parent_id} onChange={(event) => setGroupForm({ ...groupForm, parent_id: event.target.value })} className={inputClass}>
                    <option value="">Select parent…</option>
                    {availableGroupParents.map((group) => <option key={group.id} value={group.id}>{group.path || group.name}</option>)}
                  </select>
                </Field>
              )}
              <p className="text-xs leading-relaxed text-slate-600 sm:col-span-2">
                Select customers’ house, estate or line groups when logging an issue. A Main 1 impact includes every customer, even if their individual location has not been assigned yet.
              </p>
              <div className="flex flex-col-reverse gap-2 border-t border-slate-200 pt-4 sm:col-span-2 sm:flex-row sm:justify-end">
                <button type="button" onClick={() => setIsGroupModalOpen(false)} className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-200">Cancel</button>
                <button type="submit" disabled={isGroupSaving} className="rounded-lg bg-violet-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-violet-800 disabled:opacity-60">{isGroupSaving ? 'Saving…' : 'Save group'}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </ModuleLayout>
  );
}
