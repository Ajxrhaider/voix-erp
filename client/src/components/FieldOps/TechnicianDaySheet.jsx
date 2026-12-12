/**
 * TechnicianDaySheet
 *
 * A printable record of one technician's month, built from the Form D returns
 * the field teams already file. HR and the field leads use it in review
 * meetings: the same figures they can see on screen, on paper, with a signature
 * block, so a conversation about output does not depend on somebody's memory.
 *
 * It renders from data the page has already loaded (no extra request) and is
 * deliberately honest about missing days: a working day with no return is shown
 * as "No return filed", not skipped, because the gap is the finding.
 */
import React, { useMemo } from 'react';
import { Printer } from 'lucide-react';
import { DAILY_ACTIVITY_MATERIALS } from '../../../../shared/fieldOps.js';
import { getBusinessIsoDate } from '../../utils/billingDates.js';
import { buildPrintFooter, footerText } from '../../../../shared/printDocument.js';

/** Every calendar day of the month, so gaps are visible. */
function monthDays(month) {
  const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return [];
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return Array.from({ length: lastDay }, (_, index) => {
    const day = index + 1;
    const iso = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return { iso, day, weekday: new Date(`${iso}T00:00:00Z`).getUTCDay() };
  });
}

/**
 * Group the month's returns by technician and by date, and total the material
 * movement. `technicianId` narrows the sheet to one person; without it the sheet
 * covers everyone who filed that month.
 */
export function buildDaySheet(activities = [], month, { technicianId = null, today = getBusinessIsoDate() } = {}) {
  const relevant = (Array.isArray(activities) ? activities : [])
    .filter((activity) => String(activity?.work_date || '').startsWith(month))
    .filter((activity) => !technicianId || activity.technician_id === technicianId);

  const byTechnician = new Map();
  for (const activity of relevant) {
    const key = activity.technician_id || activity.technician_name || 'unknown';
    if (!byTechnician.has(key)) {
      byTechnician.set(key, {
        id: key,
        name: activity.technician_name || 'Technician',
        department: activity.department || 'Fiber',
        returns: [],
        tickets: new Set(),
        materials: Object.fromEntries(DAILY_ACTIVITY_MATERIALS.map((field) => [field.key, 0])),
        issues: 0
      });
    }
    const entry = byTechnician.get(key);
    entry.returns.push(activity);
    for (const ticket of Array.isArray(activity.activities) ? activity.activities : []) {
      if (ticket) entry.tickets.add(String(ticket));
    }
    if (String(activity.issues_challenges || '').trim()) entry.issues += 1;
    for (const field of DAILY_ACTIVITY_MATERIALS) {
      const value = Number(activity.materials?.[field.key] ?? activity[field.key] ?? 0);
      if (Number.isFinite(value)) entry.materials[field.key] += value;
    }
  }

  const days = monthDays(month);
  const technicians = [...byTechnician.values()]
    .map((entry) => ({
      ...entry,
      tickets: [...entry.tickets].sort(),
      // One row per calendar day, so a missing return is visible as a gap. A day
      // is only "missing" if it is a working day that has already happened; a
      // sheet printed on the 3rd must not accuse anyone of missing the 28th.
      dayRows: days.map((day) => {
        const record = entry.returns.find((activity) => activity.work_date === day.iso) || null;
        return {
          ...day,
          record,
          isWorkingDay: day.weekday !== 0,
          isPast: day.iso <= today,
          isMissing: !record && day.weekday !== 0 && day.iso <= today,
          isFuture: !record && day.weekday !== 0 && day.iso > today
        };
      }),
      filedDays: entry.returns.filter((activity) => String(activity.work_date || '') <= today).length,
      // Days that could have been filed by the print date.
      dueDays: days.filter((day) => day.weekday !== 0 && day.iso <= today).length,
      workingDays: days.filter((day) => day.weekday !== 0).length
    }))
    .sort((left, right) => left.name.localeCompare(right.name, 'en-NG'));

  return { month, days, technicians };
}

export default function TechnicianDaySheet({ activities = [], month, technicianId = null, monthLabel = '' }) {
  const sheet = useMemo(
    () => buildDaySheet(activities, month, { technicianId }),
    [activities, month, technicianId]
  );

  if (sheet.technicians.length === 0) {
    return (
      <section aria-label="Technician day sheet" className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center">
        <p className="text-sm font-semibold text-slate-700">No daily returns in this month, so there is no sheet to print.</p>
        <p className="mt-1 text-xs text-slate-500">File a Form D return first — the sheet is built from them.</p>
      </section>
    );
  }

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-slate-950 px-4 py-2 text-sm font-bold text-white transition hover:bg-slate-800"
        >
          <Printer aria-hidden="true" className="h-4 w-4" /> Print day sheet
        </button>
        <p className="text-xs font-semibold text-slate-600">
          {sheet.technicians.length} technician{sheet.technicians.length === 1 ? '' : 's'} · {monthLabel || month}
        </p>
      </div>

      {sheet.technicians.map((technician) => (
        <article
          key={technician.id}
          aria-label={`Day sheet for ${technician.name}`}
          className="rounded-xl border border-slate-300 bg-white p-4 text-slate-900 shadow-sm print:break-before-page print:rounded-none print:border-0 print:p-0 print:shadow-none first:print:break-before-auto sm:p-6"
        >
          <header className="flex flex-wrap items-end justify-between gap-2 border-b-2 border-slate-900 pb-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Voix Networks Ltd</p>
              <h3 className="text-base font-black uppercase tracking-wide">Technician daily activity record</h3>
              <p className="text-xs font-bold text-slate-700">{technician.name} · {technician.department} · {monthLabel || month}</p>
            </div>
            <p className="text-xs font-bold text-slate-700">
              {technician.filedDays} of {technician.dueDays} working days filed
            </p>
          </header>

          <table className="erp-readable-table mt-3 w-full border-collapse text-left text-[11px]">
            <caption className="sr-only">Daily returns for {technician.name} in {monthLabel || month}</caption>
            <thead>
              <tr className="border-y border-slate-400 bg-slate-50 text-[10px] uppercase tracking-wide">
                <th scope="col" className="w-20 py-1.5 pl-1">Date</th>
                <th scope="col" className="py-1.5">Tickets / activities</th>
                {/* A phone gets date, work and blockers; the timestamps are a
                    detail that can wait for the printed A4 sheet. */}
                <th scope="col" className="hidden w-20 py-1.5 sm:table-cell">Start</th>
                <th scope="col" className="hidden w-20 py-1.5 sm:table-cell">Closed</th>
                <th scope="col" className="py-1.5">Completion note</th>
                <th scope="col" className="py-1.5 pr-1">Blockers</th>
              </tr>
            </thead>
            <tbody>
              {technician.dayRows.map((day) => {
                const record = day.record;
                const isSunday = day.weekday === 0;
                return (
                  <tr
                    key={day.iso}
                    className={`border-b border-slate-200 align-top ${isSunday ? 'text-slate-400' : ''}`}
                  >
                    <th scope="row" className="py-1.5 pl-1 font-mono text-[10px] font-bold">
                      {day.iso.slice(8)} {new Date(`${day.iso}T00:00:00Z`).toLocaleDateString('en-NG', { weekday: 'short', timeZone: 'UTC' })}
                    </th>
                    <td className="py-1.5">
                      {record
                        ? (record.activities?.length ? record.activities.join(', ') : 'None recorded')
                        // Only a past working day counts as missing. A future
                        // day is not a finding, and a wall of red on a sheet
                        // printed on the 3rd would be ignored by everyone.
                        : (isSunday || day.isFuture ? '—' : <span className="font-bold text-rose-700">No return filed</span>)}
                    </td>
                    <td className="hidden py-1.5 tabular-nums sm:table-cell">{record?.left_for_duties_at || ''}</td>
                    <td className="hidden py-1.5 tabular-nums sm:table-cell">{record?.closed_at || ''}</td>
                    <td className="py-1.5">{record?.task_completion || ''}</td>
                    <td className="py-1.5 pr-1">{record?.issues_challenges || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <p className="text-[10px] font-black uppercase tracking-wide text-slate-600">Material movement</p>
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                {DAILY_ACTIVITY_MATERIALS.filter((field) => technician.materials[field.key] !== 0).map((field) => (
                  <div key={field.key} className="flex justify-between border-b border-dotted border-slate-200">
                    <dt>{field.label}</dt>
                    <dd className="font-bold tabular-nums">{technician.materials[field.key].toLocaleString('en-NG')} {field.unit}</dd>
                  </div>
                ))}
                {DAILY_ACTIVITY_MATERIALS.every((field) => technician.materials[field.key] === 0) && (
                  <p className="col-span-2 text-slate-500">No materials recorded this month.</p>
                )}
              </dl>
            </div>
            <div className="text-[11px]">
              <p className="text-[10px] font-black uppercase tracking-wide text-slate-600">Month summary</p>
              <dl className="mt-1 space-y-1">
                <div className="flex justify-between border-b border-dotted border-slate-200">
                  <dt>Distinct tickets</dt><dd className="font-bold">{technician.tickets.length}</dd>
                </div>
                <div className="flex justify-between border-b border-dotted border-slate-200">
                  <dt>Returns with blockers</dt><dd className="font-bold">{technician.issues}</dd>
                </div>
                <div className="flex justify-between border-b border-dotted border-slate-200">
                  <dt>Working days not filed</dt>
                  <dd className="font-bold">{Math.max(0, technician.dueDays - technician.filedDays)}</dd>
                </div>
                <div className="flex justify-between border-b border-dotted border-slate-200">
                  <dt>Remaining working days</dt>
                  <dd className="font-bold">{Math.max(0, technician.workingDays - technician.dueDays)}</dd>
                </div>
              </dl>
            </div>
          </div>

          <p className="mt-3 border-t border-slate-300 pt-1 text-[9px] font-semibold uppercase tracking-wide text-slate-500">
            {footerText(buildPrintFooter({
              kind: 'form-d',
              reference: technician.name,
              period: monthLabel || month
            }))}
            {' · '}printed {getBusinessIsoDate()}
          </p>

          <div className="mt-5 grid grid-cols-2 gap-6 text-[11px]">
            {['Prepared by (team lead)', 'Reviewed by (HR / management)'].map((label) => (
              <div key={label}>
                <div className="h-8 border-b border-slate-400" />
                <p className="mt-1 text-[10px] font-bold uppercase tracking-wide text-slate-600">{label} · signature &amp; date</p>
              </div>
            ))}
          </div>
        </article>
      ))}
    </div>
  );
}
