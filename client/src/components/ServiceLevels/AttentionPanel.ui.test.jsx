/**
 * AttentionPanel (UI test)
 *
 * The dashboard strip must be honest in both directions: it lists the worst
 * tickets when there are some, and it says "everything is fine" — not nothing —
 * when there are none.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AttentionPanel, { selectTicketsNeedingAttention } from './AttentionPanel.jsx';

afterEach(() => cleanup());

// Fixture dates are resolved at *business-day* granularity (UTC+1), because the
// SLA clock treats a date-only value as the start of that business day. Using
// UTC midnight put the oldest "same day" ticket outside working hours in some
// runs, so a ticket that should be healthy could register as a breach.
const WAT_OFFSET_MS = 60 * 60 * 1000;
const day = (offset) => new Date(Date.now() + WAT_OFFSET_MS - offset * 86400000).toISOString().slice(0, 10);

const ticket = (id, overrides = {}) => ({
  id,
  customer_name: `${id} Customer`,
  title: `Issue ${id}`,
  priority: 'Critical',
  status: 'Open',
  date_received: day(0),
  ...overrides
});

function renderPanel(tickets) {
  render(
    <MemoryRouter>
      <AttentionPanel tickets={tickets} />
    </MemoryRouter>
  );
}

describe('selectTicketsNeedingAttention', () => {
  it('ignores closed tickets and worked tickets that are inside their window', () => {
    const selection = selectTicketsNeedingAttention([
      ticket('TKT-CLOSED', { status: 'Closed', date_received: day(10) }),
      ticket('TKT-FINE', { priority: 'Low', status: 'In Progress', date_received: day(0) })
    ]);
    expect(selection.total).toBe(0);
  });

  it('orders breaches before at-risk work and overall by remaining time', () => {
    // The ordering is the contract, so assert it directly. Picking a date that
    // is "surely at risk" makes this test depend on the weekday and the hour it
    // runs at: a Medium ticket received yesterday is still inside its window on
    // a Monday morning and past it on a Saturday, and the assertion then fails
    // for a reason that has nothing to do with sorting.
    const selection = selectTicketsNeedingAttention([
      ticket('TKT-RISK-LOW', { priority: 'Medium', date_received: day(1) }),
      ticket('TKT-BREACHED', { date_received: day(9) })
    ], { limit: 5 });

    expect(selection.rows[0].ticket.id).toBe('TKT-BREACHED');
    expect(selection.rows[0].sla.state).toBe('breached');

    const rank = (state) => (state === 'breached' ? 0 : state === 'at_risk' ? 1 : 2);
    const ranks = selection.rows.map((row) => rank(row.sla.state));
    expect(ranks).toEqual([...ranks].sort((left, right) => left - right));

    // And within the same rank, the least time left comes first.
    for (let index = 1; index < selection.rows.length; index += 1) {
      const previous = selection.rows[index - 1];
      const current = selection.rows[index];
      if (rank(previous.sla.state) !== rank(current.sla.state)) continue;
      expect(previous.sla.remaining_minutes).toBeLessThanOrEqual(current.sla.remaining_minutes);
    }
  });

  it('restricts the preview to the requested limit', () => {
    const selection = selectTicketsNeedingAttention([
      ticket('A', { date_received: day(9) }),
      ticket('B', { date_received: day(8) }),
      ticket('C', { date_received: day(7) }),
      ticket('D', { date_received: day(6) })
    ], { limit: 3 });
    expect(selection.total).toBe(4);
    expect(selection.rows).toHaveLength(3);
  });
});

describe('AttentionPanel', () => {
  it('lists the worst tickets with a link to the full report', () => {
    renderPanel([
      ticket('TKT-OLD', { date_received: day(9) }),
      ticket('TKT-NEWER', { date_received: day(5) })
    ]);
    expect(screen.getByRole('heading', { name: /Needs attention/i })).toBeTruthy();
    expect(screen.getByText('TKT-OLD')).toBeTruthy();
    // Both tickets fit in the preview, so nothing is held back.
    expect(screen.queryByText(/more tickets? on the Service Levels report/)).toBeNull();
    expect(screen.getByRole('link', { name: /Service Levels/i }).getAttribute('href')).toBe('/sla');
  });

  it('counts the tickets it did not print', () => {
    renderPanel([
      ticket('A', { date_received: day(9) }),
      ticket('B', { date_received: day(8) }),
      ticket('C', { date_received: day(7) }),
      ticket('D', { date_received: day(6) }),
      ticket('E', { date_received: day(5) })
    ]);
    expect(screen.getByText(/2 more tickets on the Service Levels report/)).toBeTruthy();
  });

  it('says everything is inside its window when nothing is late', () => {
    // "In Progress" is the honest healthy fixture: an untouched Open ticket has
    // no first response yet, so the panel would (correctly) flag it.
    renderPanel([ticket('TKT-FINE', { priority: 'Low', status: 'In Progress' })]);
    expect(screen.getByText(/Every open ticket is inside its committed response and restoration window/i)).toBeTruthy();
  });
});
