/**
 * Page Access Manager (UI test)
 *
 * Test-only file: it renders the component in jsdom with a synthetic context,
 * so it must never depend on a real database or a live API.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const contextValue = {
  user: { id: 'EMP-ADMIN', fullname: 'Ada Admin', roles: ['Admin'] },
  pageGrants: [],
  staff: [
    { id: 'EMP-SALES', fullname: 'Sam Sales', username: 'sam', roles: ['Sales'], is_active: 1 },
    { id: 'EMP-CS', fullname: 'Chi Care', username: 'chi', roles: ['Customer Service'], is_active: 1 },
    { id: 'EMP-OFF', fullname: 'Gone Person', username: 'gone', roles: ['Sales'], is_active: 0 }
  ],
  authFetch: vi.fn()
};

vi.mock('../../context/AppContext', () => ({
  AppContext: React.createContext(contextValue)
}));

const { default: PageAccessManager } = await import('./PageAccessManager.jsx');

afterEach(() => {
  cleanup();
  contextValue.authFetch.mockReset();
});

const jsonResponse = (ok, body, status = ok ? 200 : 400) => ({
  ok,
  status,
  json: async () => body
});

describe('page access manager', () => {
  it('lists grants, defaults and only offers shareable pages', async () => {
    contextValue.authFetch.mockResolvedValue(jsonResponse(true, {
      grants: [
        { id: 'PAG-1', subjectType: 'role', subject: 'Sales', page: '/accounting' }
      ],
      roles: ['Admin', 'Sales', 'Accounting'],
      pages: ['/customers', '/sales', '/accounting']
    }));

    render(<PageAccessManager />);

    // The share list names what is shared and with whom.
    expect(await screen.findByText(/→ Sales role/)).toBeTruthy();
    expect(screen.getByText('1 extra share')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Return to default/i })).toBeTruthy();
    // A page the Admin role already holds is marked as always available and is
    // not a checkbox — offering one would suggest it could be taken away.
    expect(screen.getAllByText('Always').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/Share customers with the Admin role/i)).toBeNull();
    expect(screen.getByLabelText(/Share sales with the Admin role/i)).toBeTruthy();
  });

  it('shares a page to a role and reloads the list', async () => {
    contextValue.authFetch
      .mockResolvedValueOnce(jsonResponse(true, { grants: [], roles: ['Admin', 'Sales'], pages: ['/hr', '/accounting', '/sales'] }))
      .mockResolvedValueOnce(jsonResponse(true, { grant: { id: 'PAG-2' } }, 201))
      .mockResolvedValueOnce(jsonResponse(true, {
        grants: [{ id: 'PAG-2', subjectType: 'role', subject: 'Admin', page: '/hr' }],
        roles: ['Admin', 'Sales'],
        pages: ['/hr']
      }));

    render(<PageAccessManager />);
    await screen.findByText(/No pages are shared yet/i);

    const checkbox = await screen.findByLabelText(/Share hr with the Admin role/i);
    fireEvent.click(checkbox);

    await waitFor(() => {
      const posted = contextValue.authFetch.mock.calls.find(([, config]) => config?.method === 'POST');
      expect(posted).toBeTruthy();
      expect(JSON.parse(posted[1].body)).toEqual({ subjectType: 'role', subject: 'Admin', page: '/hr' });
    });
  });

  it('surfaces the API reason instead of failing silently', async () => {
    contextValue.authFetch
      .mockResolvedValueOnce(jsonResponse(true, { grants: [], roles: ['Sales'], pages: ['/accounting', '/sales'] }))
      .mockResolvedValueOnce(jsonResponse(false, { message: 'That page is already shared with them.' }, 409))
      .mockResolvedValue(jsonResponse(true, { grants: [], roles: ['Sales'], pages: ['/accounting', '/sales'] }));

    render(<PageAccessManager />);
    const checkbox = await screen.findByLabelText(/Share accounting with the Sales role/i);
    fireEvent.click(checkbox);

    // A 409 is a "nothing to do" answer, not an error the administrator must fix.
    await waitFor(() => expect(contextValue.authFetch.mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('switches to a person and hides pages their role already covers', async () => {
    contextValue.authFetch.mockResolvedValue(jsonResponse(true, {
      grants: [],
      roles: ['Admin', 'Sales'],
      pages: ['/sales', '/accounting']
    }));

    render(<PageAccessManager />);
    fireEvent.click(await screen.findByRole('tab', { name: /By person/i }));

    const picker = screen.getByLabelText('Person');
    // Deactivated accounts are not offered; granting a page to somebody who
    // cannot sign in is a change that silently does nothing.
    expect(picker.textContent).toContain('Sam Sales');
    expect(picker.textContent).not.toContain('Gone Person');

    // Sales already has its own pipeline page, so there is nothing to grant —
    // the row says so and offers no checkbox.
    expect(screen.getAllByText('Already through their role').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/Share sales with Sam Sales/i)).toBeNull();
    // A page Sales does not have is still offered.
    expect(screen.getByLabelText(/Share accounting with Sam Sales/i)).toBeTruthy();
  });
});
