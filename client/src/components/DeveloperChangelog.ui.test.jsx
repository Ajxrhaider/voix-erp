/**
 * Developer Changelog (UI test)
 *
 * Shared UI building block reused across modules.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import DeveloperChangelog from './DeveloperChangelog.jsx';

afterEach(() => cleanup());
const entries = Array.from({ length: 12 }, (_, index) => ({
  id: `pr-${index + 1}`, title: `Synthetic feature ${index + 1}`, kind: 'Pull request',
  pullRequest: index + 1, mergedAt: '2026-11-16T23:45:07Z'
}));
const result = (payload) => ({ response: { ok: true }, body: payload });

describe('developer changelog', () => {
  it('shows build records with bounded rendering, search, safe links and empty states', async () => {
    const authFetch = vi.fn(async () => result({ entries }));
    render(<DeveloperChangelog authFetch={authFetch} />);
    expect(await screen.findByText('Synthetic feature 1')).toBeTruthy();
    expect(screen.getByText('Showing 10 of 12 records')).toBeTruthy();
    expect(screen.queryByText('Synthetic feature 11')).toBeNull();
    // jsdom 31 joins the visible label and the sr-only hint without a space, so
    // match on the label boundary rather than a literal trailing space.
    const link = screen.getByRole('link', { name: /View pull request #1\b/ });
    expect(link.getAttribute('href')).toBe('https://github.com/Ajxrhaider/voix-erp/pull/1');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    fireEvent.click(screen.getByRole('button', { name: 'Show more changes' }));
    expect(screen.getByText('Synthetic feature 11')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search changes'), { target: { value: '#12' } });
    expect(screen.getByText('Showing 1 of 1 records')).toBeTruthy();
    expect(screen.getByText('Synthetic feature 12')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search changes'), { target: { value: 'not found' } });
    expect(screen.getByText('No records match your search.')).toBeTruthy();
  });

  it('clears stale data on failure and supports retry', async () => {
    const authFetch = vi.fn().mockResolvedValueOnce(result({ entries })).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(result({ entries }));
    render(<DeveloperChangelog authFetch={authFetch} />);
    expect(await screen.findByText('Synthetic feature 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Developer changelog could not be loaded');
    expect(screen.queryByText('Synthetic feature 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Synthetic feature 1')).toBeTruthy();
  });
});
