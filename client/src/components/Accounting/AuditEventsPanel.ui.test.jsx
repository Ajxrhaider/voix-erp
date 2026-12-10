/**
 * Audit Events Panel (UI test)
 *
 * Accounting surfaces: ledger entry, invoices, trends and the audit trail.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AuditEventsPanel from './AuditEventsPanel.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const auditEvent = (id, action, entityId = `CUS-AUDIT-${id}`) => ({
  id,
  actor_label: `Audit Operator ${id}`,
  entity_type: 'customer_financials',
  entity_id: entityId,
  action,
  created_at: `2026-05-0${id} 10:00:00`
});

const page = (entries, hasMore = false, nextCursor = null) => ({
  entries,
  has_more: hasMore,
  next_cursor: nextCursor
});

const jsonResponse = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data
});

describe('accounting audit event explorer', () => {
  it('loads a metadata-only page and appends older events through a cursor', async () => {
    const authFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(page([auditEvent(3, 'BALANCE_UPDATED'), auditEvent(2, 'PAYMENT_RECORDED')], true, 42)))
      .mockResolvedValueOnce(jsonResponse(page([auditEvent(1, 'PROFILE_UPDATED')])));
    render(<AuditEventsPanel authFetch={authFetch} />);

    expect(await screen.findByText('Audit Operator 3')).toBeTruthy();
    expect(screen.getByText('Loaded 2 events')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export loaded events (2 rows)' })).toBeTruthy();
    expect(screen.queryByText(/PRIVATE-AUDIT-(?:EMAIL|SECRET|DESCRIPTION)/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Load older events' }));
    expect(await screen.findByText('Audit Operator 1')).toBeTruthy();
    expect(screen.getByText('Loaded 3 events')).toBeTruthy();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch.mock.calls[1][0]).toContain('cursor=42');
    expect(screen.queryByRole('button', { name: 'Load older events' })).toBeNull();
  });

  it('applies bounded text/date filters and validates reversed date ranges locally', async () => {
    const authFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(page([])))
      .mockResolvedValueOnce(jsonResponse(page([auditEvent(2, 'TICKET_RESOLVED', 'TKT-2026-002')])));
    render(<AuditEventsPanel authFetch={authFetch} />);
    await screen.findByText('No audit events match these filters.');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search audit events' }), { target: { value: 'ticket' } });
    fireEvent.change(screen.getByLabelText('Audit start date'), { target: { value: '2026-05-01' } });
    fireEvent.change(screen.getByLabelText('Audit end date'), { target: { value: '2026-05-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));

    expect(await screen.findByText('Audit Operator 2')).toBeTruthy();
    const requestUrl = new URL(authFetch.mock.calls[1][0], 'http://localhost');
    expect(requestUrl.searchParams.get('q')).toBe('ticket');
    expect(requestUrl.searchParams.get('from')).toBe('2026-05-01');
    expect(requestUrl.searchParams.get('to')).toBe('2026-05-31');

    fireEvent.change(screen.getByLabelText('Audit start date'), { target: { value: '2026-06-01' } });
    fireEvent.change(screen.getByLabelText('Audit end date'), { target: { value: '2026-05-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(screen.getByRole('alert').textContent).toMatch(/on or before/i);
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('shows API failures without presenting a false empty-state success', async () => {
    const authFetch = vi.fn().mockResolvedValue(jsonResponse({ message: 'Audit service is temporarily unavailable.' }, 503));
    render(<AuditEventsPanel authFetch={authFetch} />);

    expect((await screen.findByRole('alert')).textContent).toContain('Audit service is temporarily unavailable.');
    expect(screen.queryByText('No audit events match these filters.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
  });
});
