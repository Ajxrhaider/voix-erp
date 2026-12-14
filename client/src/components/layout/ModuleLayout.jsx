/**
 * Module Layout
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React from 'react';
import CsvExportButton from '../CsvExportButton.jsx';
import PrintButton from '../PrintButton.jsx';

/**
 * Page chrome shared by every module.
 *
 * `compactKpis` asks for a two-up KPI grid on phones. Modules whose figures are
 * short (counters, percentages, durations) should set it; modules that print
 * long currency values keep one card per row so nothing has to shrink or clip.
 *
 * `print` adds a print control to the hero. Pass `true` to print the whole
 * module ("Print <title>") or an object `{ label, title, beforePrint }` to
 * override the caption, the Save-as-PDF filename stem, or to validate first.
 * Pass `false` (or omit) on pages whose printable artefact is a separate sheet
 * with its own button (Form C, a ticket report), so there is never a second
 * print control competing with it.
 */
export default function ModuleLayout({
  title, badgeText, subtitle, icon, headerActions, csvExport, print = false, tabs, activeTab,
  onTabChange, kpis, filterBar, compactKpis = false, wide = false, children
}) {
  const printOptions = print === true ? {} : (print && typeof print === 'object' ? print : null);
  // `max-w-7xl` (1280px) is right for prose and forms, but wrong for a wide
  // data table: on a 1440px screen it leaves ~150px of dead space on each side
  // while the table clips its last column. Pages with wide tables ask for
  // `wide`, which uses the canvas width and only caps at 1800px.
  return (
    <div className={`mx-auto w-full space-y-4 pb-10 sm:space-y-6 ${wide ? 'max-w-[1800px]' : 'max-w-7xl'}`}>
      {/* The hero must survive *four* action buttons on a 1280px screen: the
          action row is allowed to shrink, gives the title a floor, and wraps its
          own buttons before the whole row drops below the heading. Without the
          `min-w-0` on both sides the CSV export was pushed onto a second line
          inside the hero while the three buttons above it stayed put. */}
      <header className="module-hero no-print flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6 md:flex-row md:items-start lg:items-center">
        <div className="module-hero-content flex min-w-0 flex-1 items-center gap-3 sm:gap-4 md:basis-[22rem]">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-voix-50 text-voix-700 ring-1 ring-inset ring-voix-100 shadow-sm sm:h-12 sm:w-12">
            {icon || (
              <svg aria-hidden="true" className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
              </svg>
            )}
          </div>
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2 text-lg font-extrabold tracking-tight text-slate-950 sm:text-xl">
              <span>{title}</span>
              {badgeText && (
                <span className="rounded-full border border-voix-200 bg-voix-50 px-2.5 py-0.5 text-[10px] font-bold text-voix-800 sm:text-xs">
                  {badgeText}
                </span>
              )}
            </h1>
            {subtitle && <p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-600 sm:text-sm">{subtitle}</p>}
          </div>
        </div>

        {(headerActions || csvExport || printOptions) && (
          <div className="module-hero-content flex w-full min-w-0 flex-wrap items-center gap-2 md:w-auto md:max-w-[62%] md:justify-end lg:max-w-none">
            {headerActions}
            {/* The export is placed after the module's primary actions: on a
                phone the hero wraps, and a CSV download should never be the
                first button a thumb lands on. */}
            {csvExport && <CsvExportButton {...csvExport} />}
            {/* Print sits last: it is the quietest action and, when the page
                has a form, the one a thumb is least likely to hit by accident. */}
            {printOptions && (
              <PrintButton
                title={printOptions.title || title}
                label={printOptions.label || 'Print'}
                beforePrint={printOptions.beforePrint}
                className={printOptions.className || ''}
              />
            )}
          </div>
        )}
      </header>

      {tabs && tabs.length > 0 && (
        // Tabs wrap rather than scroll: a horizontally scrolling strip looks
        // identical to a clipped one (no scrollbar on macOS/mobile), so the last
        // section — "Financial Statements" on Accounting — simply appeared to be
        // missing. Wrapping keeps every section reachable at any width.
        <nav aria-label={`${title} sections`} className="no-print flex w-full flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={activeTab === tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`min-h-10 rounded-lg px-3.5 py-2 text-xs font-bold transition-colors sm:px-4 sm:text-sm ${
                activeTab === tab.id
                  ? 'bg-slate-950 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      )}

      {kpis && kpis.length > 0 && (
        <div className={`erp-readable-list no-print grid w-full gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4 ${compactKpis ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {kpis.map((kpi) => (
            <article key={kpi.title} className="erp-stat-card rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 sm:text-xs">{kpi.title}</p>
              <p className={`mt-1 text-xl font-extrabold tracking-tight sm:text-2xl ${kpi.colorClass || 'text-slate-950'}`}>{kpi.value}</p>
              {kpi.subtitle && <p className="mt-1 text-xs text-slate-500">{kpi.subtitle}</p>}
            </article>
          ))}
        </div>
      )}

      {filterBar && (
        <div className="no-print flex w-full flex-col items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4 lg:flex-row lg:items-center">
          {filterBar}
        </div>
      )}

      <div className="w-full">{children}</div>
    </div>
  );
}
