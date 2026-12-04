import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AppContext } from '../../context/AppContext.jsx';
import RealtimeStatus from './RealtimeStatus.jsx';

afterEach(() => cleanup());

function renderStatus(realtimeStatus) {
  return render(
    <AppContext.Provider value={{ realtimeStatus }}>
      <RealtimeStatus />
    </AppContext.Provider>
  );
}

describe('authenticated live-update status', () => {
  it('announces when secure live updates are connected', () => {
    renderStatus('connected');
    const indicator = screen.getByRole('status', { name: 'Live updates: Live updates on' });
    expect(indicator.getAttribute('data-realtime-status')).toBe('connected');
    expect(indicator.getAttribute('title')).toContain('connected');
  });

  it('explains that periodic refreshes continue while live updates reconnect', () => {
    renderStatus('reconnecting');
    const indicator = screen.getByRole('status', { name: 'Live updates: Live updates reconnecting' });
    expect(indicator.getAttribute('data-realtime-status')).toBe('reconnecting');
    expect(indicator.getAttribute('title')).toContain('Data refreshes periodically');
  });

  it('does not show a signed-in connection badge after disconnect', () => {
    renderStatus('disconnected');
    expect(screen.queryByRole('status')).toBeNull();
  });
});
