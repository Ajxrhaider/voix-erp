/**
 * Changelog Drafter (UI test)
 *
 * Test-only file: it renders the component in jsdom with a synthetic context,
 * so it must never depend on a real repository or a live API.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const contextValue = {
  user: { id: 'EMP-DEV', fullname: 'Dee Dev', roles: ['Dev'] },
  authFetch: vi.fn()
};

vi.mock('../../context/AppContext', () => ({
  AppContext: React.createContext(contextValue)
}));

const { default: ChangelogDrafter } = await import('./ChangelogDrafter.jsx');

afterEach(() => {
  cleanup();
  contextValue.authFetch.mockReset();
});

const jsonResponse = (ok, body, status = ok ? 200 : 400) => ({ ok, status, json: async () => body });

const draft = (overrides = {}) => ({
  suggestedId: 'fix-the-ledger-total',
  notes: ['No commit body was available, so the summary is the subject line restated.'],
  entry: {
    id: 'fix-the-ledger-total',
    title: 'Fix the ledger total',
    kind: 'Fix',
    summary: 'The change is described by its commit as: “Fix the ledger total”.',
    details: ['areas touched: the API', '20 lines added, 0 lines removed'],
    sourceCommits: ['abc1234def'],
    sequence: 144,
    ...overrides
  }
});

describe('changelog drafter', () => {
  it('writes nothing until asked, then shows the draft with its limits', async () => {
    contextValue.authFetch.mockResolvedValue(jsonResponse(true, { drafts: [draft()] }));
    render(<ChangelogDrafter />);

    // Nothing is fetched on mount: producing a draft is an explicit action.
    expect(contextValue.authFetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Draft entry/i }));

    expect(await screen.findByDisplayValue('Fix the ledger total')).toBeTruthy();
    // The warning is not decoration: a draft that hides what it could not confirm
    // reads as a complete account of the change.
    expect(screen.getByText(/What this draft could not confirm/i)).toBeTruthy();
    expect(screen.getByText(/No commit body was available/i)).toBeTruthy();
    expect(screen.getByText('abc1234')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Save entry/i })).toBeTruthy();
  });

  it('saves only on an explicit click, sending the edited entry', async () => {
    contextValue.authFetch
      .mockResolvedValueOnce(jsonResponse(true, { drafts: [draft()] }))
      .mockResolvedValueOnce(jsonResponse(true, { nextSteps: 'Commit server/data/changelog/fix-the-ledger-total.json.' }, 201));

    render(<ChangelogDrafter />);
    fireEvent.click(screen.getByRole('button', { name: /Draft entry/i }));
    const title = await screen.findByDisplayValue('Fix the ledger total');

    fireEvent.change(title, { target: { value: 'Correct the ledger total' } });
    fireEvent.click(screen.getByRole('button', { name: /Save entry/i }));

    await waitFor(() => {
      expect(contextValue.authFetch.mock.calls.some(([url]) => url === '/api/admin/developer-changelog')).toBe(true);
    });

    const saveCall = contextValue.authFetch.mock.calls.find(([url]) => url === '/api/admin/developer-changelog');
    expect(saveCall).toBeTruthy();
    const sent = JSON.parse(saveCall[1].body);
    expect(sent.entry.title).toBe('Correct the ledger total');
    expect(sent.entry.id).toBe('fix-the-ledger-total');

    // After saving it tells the developer the one thing a file cannot do.
    expect(await screen.findByText(/Commit server\/data\/changelog/i)).toBeTruthy();
    // And the saved draft is gone from the list.
    expect(screen.queryByDisplayValue('Correct the ledger total')).toBeNull();
  });

  it('explains an empty result instead of showing a blank panel', async () => {
    contextValue.authFetch.mockResolvedValue(jsonResponse(true, {
      drafts: [],
      message: 'Every recent commit is already recorded in the changelog.'
    }));
    render(<ChangelogDrafter />);
    fireEvent.click(screen.getByRole('button', { name: /Draft entry/i }));
    expect(await screen.findByText(/already recorded/i)).toBeTruthy();
  });

  it('reports a repository without git history as a reason, not a failure', async () => {
    contextValue.authFetch.mockResolvedValue(jsonResponse(false, {
      message: 'This deployment has no git history to read. Drafts can only be written where the repository is present.'
    }, 409));
    render(<ChangelogDrafter />);
    fireEvent.click(screen.getByRole('button', { name: /Draft entry/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/no git history/i);
  });

  it('keeps the draft on screen when saving is refused', async () => {
    contextValue.authFetch
      .mockResolvedValueOnce(jsonResponse(true, { drafts: [draft()] }))
      .mockResolvedValueOnce(jsonResponse(false, { message: 'An entry with that id already exists.' }, 409));

    render(<ChangelogDrafter />);
    fireEvent.click(screen.getByRole('button', { name: /Draft entry/i }));
    await screen.findByDisplayValue('Fix the ledger total');
    fireEvent.click(screen.getByRole('button', { name: /Save entry/i }));

    // The text must survive: losing an edited draft because a save was refused
    // is how work gets rewritten from memory.
    expect(await screen.findByText(/already exists/i)).toBeTruthy();
    expect(screen.getByDisplayValue('Fix the ledger total')).toBeTruthy();
  });

  it('lets a draft be discarded without saving', async () => {
    contextValue.authFetch.mockResolvedValue(jsonResponse(true, { drafts: [draft()] }));
    render(<ChangelogDrafter />);
    fireEvent.click(screen.getByRole('button', { name: /Draft entry/i }));
    await screen.findByDisplayValue('Fix the ledger total');

    fireEvent.click(screen.getByRole('button', { name: /Discard draft 1/i }));
    expect(screen.queryByDisplayValue('Fix the ledger total')).toBeNull();
    // Discarding is local: nothing was sent.
    expect(contextValue.authFetch.mock.calls.filter(([, config]) => config?.method === 'POST')).toHaveLength(1);
  });
});
