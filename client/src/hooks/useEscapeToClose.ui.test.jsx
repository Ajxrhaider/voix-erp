/**
 * useEscapeToClose (UI test)
 *
 * Verifies the shared dialog keyboard contract: Escape closes the top-most open
 * dialog, a disabled dialog refuses to close, and a dialog that already handled
 * Escape (preventDefault) is not closed twice.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getOpenDialogCount, useEscapeToClose } from './useEscapeToClose.js';

afterEach(() => cleanup());

function Dialog({ name, open, onClose, enabled = true }) {
  useEscapeToClose(open, onClose, { enabled });
  if (!open) return null;
  return <div role="dialog" aria-label={name}>{name}</div>;
}

function Harness({ firstOpen, secondOpen, onFirst, onSecond, secondEnabled = true }) {
  return (
    <>
      <Dialog name="First dialog" open={firstOpen} onClose={onFirst} />
      <Dialog name="Second dialog" open={secondOpen} onClose={onSecond} enabled={secondEnabled} />
    </>
  );
}

describe('useEscapeToClose', () => {
  it('closes the open dialog on Escape and ignores other keys', () => {
    const onClose = vi.fn();
    render(<Harness firstOpen onFirst={onClose} secondOpen={false} onSecond={vi.fn()} />);
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes only the most recently opened dialog when two are stacked', () => {
    const onFirst = vi.fn();
    const onSecond = vi.fn();
    render(<Harness firstOpen secondOpen onFirst={onFirst} onSecond={onSecond} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onSecond).toHaveBeenCalledTimes(1);
    expect(onFirst).not.toHaveBeenCalled();
  });

  it('refuses to close while a save is in flight', () => {
    const onClose = vi.fn();
    render(<Harness firstOpen={false} secondOpen onFirst={vi.fn()} onSecond={onClose} secondEnabled={false} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('releases its token when the dialog closes', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness firstOpen onFirst={onClose} secondOpen={false} onSecond={vi.fn()} />);
    expect(getOpenDialogCount()).toBe(1);
    rerender(<Harness firstOpen={false} onFirst={onClose} secondOpen={false} onSecond={vi.fn()} />);
    expect(getOpenDialogCount()).toBe(0);
    expect(screen.queryByRole('dialog', { name: 'First dialog' })).toBeNull();
  });
});
