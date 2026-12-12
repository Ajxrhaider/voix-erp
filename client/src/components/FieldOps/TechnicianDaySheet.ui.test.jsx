/**
 * Technician day sheet (UI test)
 *
 * The point of the sheet is honesty about gaps: a working day with no return
 * must appear as "No return filed" rather than vanish. These tests pin that,
 * the month totals, and the technician filter.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import TechnicianDaySheet, { buildDaySheet } from './TechnicianDaySheet.jsx';

afterEach(() => cleanup());

/** Two returns for one technician in a 31-day month (Dec 2026 starts Tue). */
const ACTIVITIES = [
  {
    id: 'a1',
    technician_id: 'u1',
    technician_name: 'Ada Obi',
    department: 'Fiber',
    work_date: '2026-12-01',
    activities: ['TKT-1', 'TKT-2'],
    left_for_duties_at: '08:10',
    closed_at: '16:40',
    task_completion: 'Spliced span 14',
    issues_challenges: '',
    materials: { fibre_cable_used: 120, connectors: 4 }
  },
  {
    id: 'a2',
    technician_id: 'u1',
    technician_name: 'Ada Obi',
    department: 'Fiber',
    work_date: '2026-12-02',
    activities: ['TKT-2'],
    left_for_duties_at: '08:00',
    closed_at: '15:00',
    task_completion: '',
    issues_challenges: 'Wrong closure key',
    materials: { fibre_cable_used: 30 }
  },
  {
    id: 'a3',
    technician_id: 'u2',
    technician_name: 'Bala Musa',
    department: 'Fiber',
    work_date: '2026-12-01',
    activities: [],
    materials: {}
  }
];

describe('buildDaySheet', () => {
  it('keeps a row for every calendar day so gaps stay visible', () => {
    const sheet = buildDaySheet(ACTIVITIES, '2026-12');
    const ada = sheet.technicians.find((technician) => technician.name === 'Ada Obi');
    expect(ada.dayRows).toHaveLength(31);
    expect(ada.dayRows[0].record.id).toBe('a1');
    expect(ada.dayRows[2].record).toBeNull();
    expect(ada.filedDays).toBe(2);
    // December 2026 has four Sundays plus the 25th falling on a Friday.
    expect(ada.workingDays).toBe(31 - ada.dayRows.filter((day) => day.weekday === 0).length);
  });

  it('adds up material movement and distinct tickets across the month', () => {
    const sheet = buildDaySheet(ACTIVITIES, '2026-12');
    const ada = sheet.technicians.find((technician) => technician.name === 'Ada Obi');
    expect(ada.materials.fibre_cable_used).toBe(150);
    expect(ada.materials.connectors).toBe(4);
    expect(ada.tickets).toEqual(['TKT-1', 'TKT-2']);
    expect(ada.issues).toBe(1);
  });

  it('narrows to one technician when asked', () => {
    const sheet = buildDaySheet(ACTIVITIES, '2026-12', { technicianId: 'u2' });
    expect(sheet.technicians).toHaveLength(1);
    expect(sheet.technicians[0].name).toBe('Bala Musa');
  });

  it('does not accuse anyone of missing a day that has not happened yet', () => {
    // Printed on the 3rd: the 4th to the 31st are future, not findings.
    const sheet = buildDaySheet(ACTIVITIES, '2026-12', { today: '2026-12-03' });
    const ada = sheet.technicians.find((technician) => technician.name === 'Ada Obi');
    expect(ada.dayRows.find((day) => day.iso === '2026-12-03').isMissing).toBe(true);
    expect(ada.dayRows.find((day) => day.iso === '2026-12-04').isFuture).toBe(true);
    expect(ada.dayRows.find((day) => day.iso === '2026-12-04').isMissing).toBe(false);
    // 1 and 2 December were filed; only the 3rd is outstanding.
    expect(ada.filedDays).toBe(2);
    expect(ada.dueDays).toBe(3);
  });

  it('ignores returns from another month', () => {
    expect(buildDaySheet(ACTIVITIES, '2026-11').technicians).toHaveLength(0);
  });
});

describe('Technician day sheet', () => {
  it('prints the unfilled working days as a gap, not a blank', () => {
    render(<TechnicianDaySheet activities={ACTIVITIES} month="2026-12" monthLabel="December 2026" />);
    const ada = screen.getByRole('article', { name: 'Day sheet for Ada Obi' });
    // 3 December 2026 is a Thursday: a working day with nothing filed.
    expect(within(ada).getAllByText('No return filed').length).toBeGreaterThan(0);
    expect(within(ada).getByText('Spliced span 14')).toBeTruthy();
    expect(within(ada).getByText('Wrong closure key')).toBeTruthy();
  });

  it('shows the month totals and the filed-days count', () => {
    render(<TechnicianDaySheet activities={ACTIVITIES} month="2026-12" monthLabel="December 2026" />);
    const ada = screen.getByRole('article', { name: 'Day sheet for Ada Obi' });
    expect(within(ada).getByText(/2 of \d+ working days filed/)).toBeTruthy();
    expect(within(ada).getByText('150 m')).toBeTruthy();
    expect(within(ada).getByText('TKT-2')).toBeTruthy();
  });

  it('explains itself instead of printing an empty page', () => {
    render(<TechnicianDaySheet activities={[]} month="2026-12" monthLabel="December 2026" />);
    expect(screen.getByText(/no sheet to print/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Print day sheet' })).toBeNull();
  });
});
