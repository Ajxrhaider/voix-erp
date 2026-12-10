/**
 * Staff Import (UI test)
 *
 * Shared UI building block reused across modules.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import StaffImport from './StaffImport.jsx';

vi.mock('xlsx', () => ({
  read: () => ({ SheetNames: ['Staff'], Sheets: { Staff: { '!ref': 'A1:E2' } } }),
  utils: {
    decode_range: () => ({ s: { r: 0, c: 0 }, e: { r: 1, c: 4 } }),
    sheet_to_json: () => [
      ['fullname', 'username', 'password', 'roles', 'email'],
      ['Synthetic Employee', 'synthetic.user', 'synthetic-password', 'Sales; Fiber', 'synthetic@example.test']
    ]
  }
}));
afterEach(cleanup);

it('previews without exposing passwords and creates accounts only after confirmation', async () => {
  const authFetch = vi.fn(async (_path, config) => config.consumeResponse({ ok: true, status: 201, json: async () => ({ count: 1 }) }));
  const refresh = vi.fn();
  render(<StaffImport authFetch={authFetch} refreshSystemData={refresh} />);
  const file = new File(['fake'], 'staff.xlsx');
  file.arrayBuffer = async () => new ArrayBuffer(4);
  fireEvent.change(screen.getByLabelText(/Staff file/), { target: { files: [file] } });
  expect(await screen.findByText('Synthetic Employee')).toBeTruthy();
  expect(screen.queryByText('synthetic-password')).toBeNull();
  expect(authFetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 accounts' }));
  await screen.findByText(/1 staff accounts created/);
  expect(JSON.parse(authFetch.mock.calls[0][1].body).rows[0].roles).toEqual(['Sales', 'Fiber']);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
});

it('blocks retries when the import outcome is unknown', async () => {
  const authFetch = vi.fn().mockRejectedValue(new Error('offline'));
  render(<StaffImport authFetch={authFetch} refreshSystemData={vi.fn()} />);
  const file = new File(['fake'], 'staff.xlsx'); file.arrayBuffer = async () => new ArrayBuffer(4);
  fireEvent.change(screen.getByLabelText(/Staff file/), { target: { files: [file] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Create 1 accounts' }));
  expect((await screen.findByRole('alert')).textContent).toContain('unknown');
  expect(screen.getByRole('button', { name: 'Create 1 accounts' }).disabled).toBe(true);
});
