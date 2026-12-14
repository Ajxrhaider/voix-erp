/**
 * Module Layout (UI test)
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ModuleLayout from './ModuleLayout.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('module layout print control', () => {
  it('adds no print button unless the module opts in', () => {
    render(
      <ModuleLayout title="Payments">
        <p>Body</p>
      </ModuleLayout>
    );
    expect(screen.queryByRole('button', { name: /^Print / })).toBeNull();
  });

  it('renders a print button when print is true, named after the module', () => {
    render(
      <ModuleLayout title="Customer Profiles" print csvExport={{ rows: [{ id: 1 }], columns: [{ label: 'ID', key: 'id' }] }}>
        <p>Body</p>
      </ModuleLayout>
    );
    expect(screen.getByRole('button', { name: 'Print Customer Profiles' })).toBeTruthy();
    // The CSV export keeps its own accessible name; print never replaces it.
    expect(screen.getByRole('button', { name: 'Export CSV (1 rows)' })).toBeTruthy();
  });

  it('accepts an object to override the caption and labels used by the dialog', () => {
    render(
      <ModuleLayout title="Service Levels" print={{ label: 'Print report', title: 'SLA report' }}>
        <p>Body</p>
      </ModuleLayout>
    );
    const button = screen.getByRole('button', { name: 'Print SLA report' });
    expect(button.textContent).toContain('Print report');
  });
});
