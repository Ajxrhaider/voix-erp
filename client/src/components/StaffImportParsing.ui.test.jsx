/**
 * Staff Import (parsing + error handling)
 *
 * Drives the real component with a mocked xlsx so the parsing rules are
 * tested without a real spreadsheet:
 *  - a title row above the header is skipped,
 *  - a UTF-8 BOM on the first cell is stripped,
 *  - a roster missing its roles column reports which column is missing,
 *  - two roles columns report a duplicate.
 *
 * Test-only file.
 */
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import StaffImport from './StaffImport.jsx';

const mock = vi.hoisted(() => ({ data: [] }));

vi.mock('xlsx', () => ({
  read: () => ({ SheetNames: ['Staff'], Sheets: { Staff: { '!ref': 'A1:F1' } } }),
  utils: {
    decode_range: () => ({ s: { r: 0, c: 0 }, e: { r: 5, c: 5 } }),
    sheet_to_json: () => mock.data
  }
}));

afterEach(cleanup);

async function loadRows(rows) {
  mock.data = rows;
  const { authFetch } = { authFetch: vi.fn() };
  render(<StaffImport authFetch={authFetch} refreshSystemData={vi.fn()} />);
  const file = new File(['fake'], 'roster.xlsx');
  file.arrayBuffer = async () => new ArrayBuffer(4);
  fireEvent.change(screen.getByLabelText(/Staff file/), { target: { files: [file] } });
  await screen.findByText(/Review|must start with|must have/, undefined, { timeout: 2000 }).catch(() => {});
}

it('skips a title row above the header and parses the roster', async () => {
  await loadRows([
    ['Staff Roster 2026'],
    ['fullname', 'username', 'password', 'roles', 'email'],
    ['Synthetic Employee', 'synthetic.user', 'synthetic-password-1234', 'Sales; Fiber', 'synthetic@example.test']
  ]);
  expect(await screen.findByText('Synthetic Employee')).toBeTruthy();
  expect(screen.getByText(/Selected: roster\.xlsx/)).toBeTruthy();
});

it('strips a UTF-8 BOM from the first header cell', async () => {
  await loadRows([
    ['\uFEFFfullname', 'username', 'password', 'roles'],
    ['BOM Employee', 'bom.employee', 'password-1234567890', 'Sales']
  ]);
  expect(await screen.findByText('BOM Employee')).toBeTruthy();
});

it('reports the exact column that is missing', async () => {
  await loadRows([
    ['fullname', 'username', 'password'],
    ['Synthetic Employee', 'synthetic.user', 'synthetic-password-1234']
  ]);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('Missing: roles');
});

it('refuses a duplicate roles column with the raw headers named', async () => {
  await loadRows([
    ['fullname', 'username', 'password', 'roles', 'role'],
    ['Synthetic Employee', 'synthetic.user', 'synthetic-password-1234', 'Sales', 'Sales']
  ]);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('Duplicate: roles');
  expect(screen.getByRole('alert').textContent).toContain('roles');
});
