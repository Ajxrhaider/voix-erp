import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import AppErrorBoundary from './AppErrorBoundary.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function BrokenModule() {
  throw new Error('synthetic render failure');
}

describe('application error boundary', () => {
  it('shows a safe recovery screen when a module throws during render', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const suppressJsdomError = (event) => event.preventDefault();
    window.addEventListener('error', suppressJsdomError);
    render(
      <AppErrorBoundary>
        <BrokenModule />
      </AppErrorBoundary>
    );
    window.removeEventListener('error', suppressJsdomError);

    expect(screen.getByRole('alert').textContent).toContain('This page couldn’t load');
    expect(screen.getByRole('button', { name: 'Reload app' })).toBeTruthy();
    expect(screen.queryByText('synthetic render failure')).toBeNull();
  });
});
