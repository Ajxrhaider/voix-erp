import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CustomerProfileModal from './CustomerProfileModal.jsx';

afterEach(() => cleanup());

const customer = {
  id: 'CUS-UI-REM-001',
  voix_no: 'VN-UI-REM-001',
  name: 'Synthetic Reminder Customer',
  email: 'customer@example.test',
  status: 'Active',
  customer_type: 'FTTH',
  service_plan: 'Home 50 Mbps',
  payment_schedule: 'Monthly',
  amount_payable: 12000,
  amount_paid: 0,
  outstanding_balance: 12000,
  next_due_date: '2026-12-31'
};

const optedOutPreferences = {
  email_reminders_enabled: false,
  consent_recorded_at: null,
  consent_recorded_by: null,
  consent_source: null,
  customer_email_present: true,
  email_matches_current: false,
  delivery_enabled: false,
  reminder_days_before: [7, 3, 1]
};

const optedInPreferences = {
  ...optedOutPreferences,
  email_reminders_enabled: true,
  consent_recorded_at: '2026-11-12 10:00:00',
  consent_recorded_by: 'EMP-UI-REM-001',
  consent_source: 'written',
  email_matches_current: true
};

function response(body, ok = true) {
  return { ok, json: async () => body };
}

function renderProfile({ roles = ['Accounting'], preferences = optedOutPreferences, patchPreferences, customerProfile = customer } = {}) {
  const authFetch = vi.fn(async (_url, options = {}) => {
    if (options.method === 'PATCH') {
      return response({
        message: 'Email payment reminder consent was recorded.',
        preferences: patchPreferences || optedInPreferences
      });
    }
    return response(preferences);
  });
  const hasRole = (allowedRoles) => allowedRoles.some((role) => roles.includes(role));

  render(
    <CustomerProfileModal
      customer={customerProfile}
      profileData={{
        customer: customerProfile,
        queries: [],
        payments: [],
        downtime_records: [],
        downtime_periods: [],
        legacy_payments: [],
        legacy_support: [],
        deployments: []
      }}
      loading={false}
      onClose={vi.fn()}
      onRecordPayment={vi.fn()}
      authFetch={authFetch}
      hasRole={hasRole}
    />
  );

  return { authFetch };
}

describe('customer reminder consent controls', () => {
  it('gates consent management by role and shows disabled delivery state', async () => {
    const { authFetch } = renderProfile();

    expect(await screen.findByText(/Outbound email delivery is disabled/)).toBeTruthy();
    expect(screen.getByText(/7, 3 and 1 day before the due date/)).toBeTruthy();
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe('/api/crm/customers/CUS-UI-REM-001/payment-reminder-preferences');

    cleanup();
    const unauthorized = renderProfile({ roles: ['Sales'] });
    expect(screen.queryByText('Payment reminder emails')).toBeNull();
    expect(unauthorized.authFetch).not.toHaveBeenCalled();
  });

  it('requires a consent source before saving opt-in and submits consent without sending email', async () => {
    const user = userEvent.setup();
    const { authFetch } = renderProfile();

    const consentCheckbox = await screen.findByRole('checkbox', {
      name: /customer has explicitly consented to automated payment reminders/i
    });
    await user.click(consentCheckbox);

    const saveButton = screen.getByRole('button', { name: 'Save email consent' });
    expect(saveButton.disabled).toBe(true);

    await user.selectOptions(screen.getByRole('combobox', { name: 'How was consent recorded?' }), 'verbal');
    expect(saveButton.disabled).toBe(false);
    await user.click(saveButton);

    expect(await screen.findByRole('status')).toBeTruthy();
    const patchCall = authFetch.mock.calls.find(([, options]) => options?.method === 'PATCH');
    expect(patchCall[0]).toBe('/api/crm/customers/CUS-UI-REM-001/payment-reminder-preferences');
    expect(JSON.parse(patchCall[1].body)).toEqual({
      email_reminders_enabled: true,
      consent_confirmed: true,
      consent_source: 'verbal'
    });
    expect(authFetch.mock.calls.some(([url]) => /send|outbox|email/i.test(url))).toBe(false);
  });

  it('shows address-change reconfirmation and allows staff to withdraw existing consent', async () => {
    const user = userEvent.setup();
    const changedEmailPreferences = {
      ...optedInPreferences,
      email_matches_current: false
    };
    const optedOutAfterSave = {
      ...changedEmailPreferences,
      email_reminders_enabled: false,
      consent_source: 'written'
    };
    const { authFetch } = renderProfile({
      preferences: changedEmailPreferences,
      patchPreferences: optedOutAfterSave
    });

    expect(await screen.findByText(/email address changed after consent was recorded/i)).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'How was consent recorded?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save email consent' }).disabled).toBe(true);

    const consentCheckbox = screen.getByRole('checkbox', {
      name: /customer has explicitly consented to automated payment reminders/i
    });
    await user.click(consentCheckbox);
    const withdrawButton = screen.getByRole('button', { name: 'Withdraw email consent' });
    expect(withdrawButton.disabled).toBe(false);
    await user.click(withdrawButton);

    expect(await screen.findByText(/email payment reminder consent was recorded/i)).toBeTruthy();
    const patchCall = authFetch.mock.calls.find(([, options]) => options?.method === 'PATCH');
    expect(JSON.parse(patchCall[1].body)).toEqual({
      email_reminders_enabled: false,
      consent_confirmed: false,
      consent_source: ''
    });
  });

  it('does not allow new consent when no valid current email is on file', async () => {
    const user = userEvent.setup();
    const { authFetch } = renderProfile({
      preferences: { ...optedOutPreferences, customer_email_present: false },
      customerProfile: { ...customer, email: '' }
    });

    const checkbox = await screen.findByRole('checkbox', {
      name: /customer has explicitly consented to automated payment reminders/i
    });
    expect(checkbox.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Withdraw email consent' }).disabled).toBe(true);
    await user.click(checkbox);
    expect(authFetch).toHaveBeenCalledTimes(1);
  });
});
