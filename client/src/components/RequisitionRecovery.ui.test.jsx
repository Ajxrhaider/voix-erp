/**
 * Requisition Recovery (UI test)
 *
 * Shared UI building block reused across modules.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import RequisitionRecovery from './RequisitionRecovery.jsx';

afterEach(() => cleanup());

it('ignores a late status response after the pending key changes', async () => {
  let finish;
  const authFetch = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
  const { rerender } = render(<RequisitionRecovery pendingKey="first" authFetch={authFetch} onAcknowledge={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Check previous request status' }));
  rerender(<RequisitionRecovery pendingKey="second" authFetch={authFetch} onAcknowledge={() => {}} />);
  await act(async () => finish({ response: { ok: true }, body: { found: true, id: 'REQ-OLD', approval_stage: 'Completed' } }));
  expect(screen.queryByText(/REQ-OLD/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Check previous request status' }).disabled).toBe(false);
});
