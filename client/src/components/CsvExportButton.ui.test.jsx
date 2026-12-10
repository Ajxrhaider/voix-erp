/**
 * Csv Export Button (UI test)
 *
 * Shared UI building block reused across modules.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import CsvExportButton from './CsvExportButton.jsx';

let originalUrlMethods;

beforeEach(() => {
  originalUrlMethods = {
    createObjectURL: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
    revokeObjectURL: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const [method, descriptor] of Object.entries(originalUrlMethods || {})) {
    if (descriptor) Object.defineProperty(URL, method, descriptor);
    else delete URL[method];
  }
});

describe('CSV export control', () => {
  it('downloads the supplied visible rows using a safe filename', async () => {
    const createObjectURL = vi.fn(() => 'blob:synthetic-csv');
    const revokeObjectURL = vi.fn();
    const pendingTimeouts = [];
    vi.spyOn(window, 'setTimeout').mockImplementation((callback) => {
      pendingTimeouts.push(callback);
      return 0;
    });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL });
    const downloadedFiles = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function captureDownload() {
      downloadedFiles.push({ filename: this.download, url: this.href });
    });

    render(
      <CsvExportButton
        filename="../customer list.csv"
        rows={[{ id: 'CUS-CSV-001', name: '=Synthetic Formula' }]}
        columns={[{ label: 'Customer ID', key: 'id' }, { label: 'Name', key: 'name' }]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV (1 rows)' }));
    expect(screen.getByText('CSV download started for 1 row.')).toBeTruthy();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob);
    expect(createObjectURL.mock.calls[0][0].type).toBe('text/csv;charset=utf-8');
    expect(createObjectURL.mock.calls[0][0].size).toBeGreaterThan(0);
    expect(downloadedFiles).toEqual([{ filename: 'customer-list.csv', url: 'blob:synthetic-csv' }]);
    const exportedCsv = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error('CSV blob could not be read.'));
      reader.readAsText(createObjectURL.mock.calls[0][0]);
    });
    expect(exportedCsv).toContain("'=Synthetic Formula");
    pendingTimeouts.forEach((callback) => callback());
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:synthetic-csv');
  });

  it('disables export when there are no rows or columns', () => {
    render(<CsvExportButton rows={[]} columns={[{ label: 'ID', key: 'id' }]} />);
    expect(screen.getByRole('button', { name: 'Export CSV (0 rows)' }).disabled).toBe(true);
  });

  it('announces download failures and allows retry', () => {
    const createObjectURL = vi.fn().mockImplementationOnce(() => { throw new Error('unavailable'); }).mockReturnValue('blob:retry');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<CsvExportButton rows={[{ id: 1 }]} columns={[{ key: 'id' }]} />);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText(/unable to start/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText(/download started/i)).toBeTruthy();
  });

});
