/**
 * Feedback Provider (UI test)
 *
 * App-wide feedback: toasts and confirmation dialogs.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FeedbackProvider, useFeedback } from './FeedbackProvider.jsx';

afterEach(() => cleanup());

function FeedbackControls() {
  const { notify, confirm } = useFeedback();
  const [confirmationResult, setConfirmationResult] = React.useState('');

  return (
    <div>
      <button type="button" onClick={() => notify('Record saved.', { type: 'success', duration: 0 })}>
        Show success
      </button>
      <button type="button" onClick={() => notify('Please check the amount.', { type: 'error', duration: 0 })}>
        Show error
      </button>
      <button
        type="button"
        onClick={async () => {
          const accepted = await confirm({
            title: 'Approve requisition?',
            message: 'This action will notify the requester.',
            confirmLabel: 'Approve',
            tone: 'danger'
          });
          setConfirmationResult(accepted ? 'approved' : 'cancelled');
        }}
      >
        Ask for confirmation
      </button>
      <p>{confirmationResult}</p>
    </div>
  );
}

function renderFeedback() {
  return render(
    <FeedbackProvider>
      <FeedbackControls />
    </FeedbackProvider>
  );
}

describe('shared accessible feedback', () => {
  it('announces success and error notifications with the right live-region roles', () => {
    renderFeedback();

    fireEvent.click(screen.getByRole('button', { name: 'Show success' }));
    expect(screen.getByRole('status').textContent).toContain('Record saved.');

    fireEvent.click(screen.getByRole('button', { name: 'Show error' }));
    expect(screen.getByRole('alert').textContent).toContain('Please check the amount.');

    fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss notification' })[1]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('uses an accessible confirmation dialog and resolves approval or cancellation', async () => {
    renderFeedback();
    const trigger = screen.getByRole('button', { name: 'Ask for confirmation' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('alertdialog', { name: 'Approve requisition?' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByText('approved')).toBeTruthy());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.getByText('cancelled')).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
