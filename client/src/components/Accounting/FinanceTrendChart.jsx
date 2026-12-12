/**
 * Finance Trend Chart
 *
 * Accounting surfaces: ledger entry, invoices, trends and the audit trail.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, LoaderCircle, RefreshCw } from 'lucide-react';
import CsvExportButton from '../CsvExportButton.jsx';
import { formatMoney } from '../../utils/money.js';

// Income and expense are drawn side by side for each month. The bars are plain
// elements rather than a charting dependency so the panel stays light and every
// value remains available to screen readers and CSV exports.
const WINDOW_OPTIONS = [3, 6, 12, 24];

const naira = (value) => formatMoney(value, { maximumFractionDigits: 0 });

// Compact form for the bar caption: NGN 3.6m / NGN 702k. The exact amount stays in
// the tooltip and in the screen-reader line under each bar.
const shortNaira = (value) => {
  const amount = Number(value || 0);
  if (!amount) return 'NGN 0';
  if (Math.abs(amount) >= 1000000) return `NGN ${(amount / 1000000).toFixed(Math.abs(amount) >= 10000000 ? 0 : 1)}m`;
  if (Math.abs(amount) >= 1000) return `NGN ${Math.round(amount / 1000)}k`;
  return formatMoney(amount, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
};

// Bar captions drop the year when the whole window sits inside one calendar
// year; the panel heading and CSV already carry the full period.
const axisLabel = (isoMonth, spansYears) => (spansYears ? monthLabel(isoMonth) : monthLabel(isoMonth).split(' ')[0]);

function monthLabel(isoMonth) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(isoMonth || ''));
  if (!match) return String(isoMonth || '');
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  // en-US keeps every month abbreviation three letters long ("Sep"), so bar
  // captions and the strongest-month sentence stay the same width on mobile.
  return new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(date);
}

async function readTrendResponse(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || 'The income and expense trend could not be loaded.');
  if (!body || !Array.isArray(body.months)) throw new Error('The trend report returned an invalid response.');
  return body;
}

export default function FinanceTrendChart({ authFetch }) {
  const [months, setMonths] = useState(6);
  const [trend, setTrend] = useState(null);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const requestGeneration = useRef(0);

  useEffect(() => {
    if (typeof authFetch !== 'function') {
      setIsLoading(false);
      setError('The finance trend is unavailable in this session.');
      return undefined;
    }
    const generation = ++requestGeneration.current;
    const controller = new AbortController();
    let current = true;
    setIsLoading(true);
    setError('');

    authFetch(`/api/accounting/trends?months=${months}`, { signal: controller.signal })
      .then(readTrendResponse)
      .then((body) => {
        // Ignore a slow response from a window the operator already replaced.
        if (!current || generation !== requestGeneration.current) return;
        setTrend(body);
      })
      .catch((requestError) => {
        if (current && !controller.signal.aborted) {
          setError(requestError.message || 'The income and expense trend could not be loaded.');
        }
      })
      .finally(() => {
        if (current) setIsLoading(false);
      });

    return () => {
      current = false;
      controller.abort();
    };
  }, [authFetch, months, refreshKey]);

  const chartScale = useMemo(() => {
    const rows = Array.isArray(trend?.months) ? trend.months : [];
    const highest = rows.reduce((max, row) => Math.max(max, Number(row.income_total || 0), Number(row.expense_total || 0)), 0);
    // Keep a floor so a tiny ledger still renders readable bars.
    return Math.max(highest, 1);
  }, [trend]);

  const exportRows = useMemo(() => {
    const rows = Array.isArray(trend?.months) ? trend.months : [];
    return rows.map((row) => ({ ...row, label: monthLabel(row.month) }));
  }, [trend]);

  // A window that crosses a new year needs the year on every bar; an
  // all-in-one-year window reads fine with month names alone.
  const spansYears = useMemo(() => {
    const rows = Array.isArray(trend?.months) ? trend.months : [];
    return new Set(rows.map((row) => String(row.month || '').slice(0, 4))).size > 1;
  }, [trend]);

  const retry = useCallback(() => setRefreshKey((key) => key + 1), []);

  const summary = trend?.totals || { income_total: 0, expense_total: 0, net_total: 0, transaction_count: 0 };

  return (
    <section aria-labelledby="finance-trend-title" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 id="finance-trend-title" className="flex items-center gap-2 text-base font-black text-slate-900">
            <BarChart3 aria-hidden="true" className="h-5 w-5 text-voix-700" /> Income vs expense trend
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Monthly gross income and expenses from the ledger. Months without transactions are shown as zero, not skipped.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="finance-trend-window" className="text-[10px] font-bold uppercase tracking-wide text-slate-600">
            Window
            <select
              id="finance-trend-window"
              value={months}
              onChange={(event) => setMonths(Number(event.target.value))}
              className="ml-2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-900"
            >
              {WINDOW_OPTIONS.map((option) => (
                <option key={option} value={option}>{option} months</option>
              ))}
            </select>
          </label>
          <CsvExportButton
            filename={`income-expense-trend-${trend?.from_month || 'current'}-to-${trend?.to_month || 'current'}`}
            label="Export trend"
            rows={exportRows}
            columns={[
              { label: 'Month', key: 'label' },
              { label: 'Income (NGN)', key: 'income_total' },
              { label: 'Expense (NGN)', key: 'expense_total' },
              { label: 'Net (NGN)', key: 'net_total' },
              { label: 'Transactions', key: 'transaction_count' }
            ]}
          />
          <button
            type="button"
            onClick={retry}
            disabled={isLoading}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="mt-4 flex flex-col gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-900 sm:flex-row sm:items-center sm:justify-between">
          <span>{error}</span>
          <button type="button" onClick={retry} className="self-start rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-bold text-rose-900 hover:bg-rose-100">
            Try again
          </button>
        </div>
      )}

      {isLoading && !trend && (
        <p role="status" className="mt-4 flex items-center gap-2 text-sm text-slate-600">
          <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading the finance trend…
        </p>
      )}

      {trend && (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ['Income', summary.income_total, 'text-emerald-700'],
              ['Expenses', summary.expense_total, 'text-rose-700'],
              ['Net', summary.net_total, summary.net_total < 0 ? 'text-rose-700' : 'text-slate-900'],
              ['Transactions', summary.transaction_count, 'text-slate-900']
            ].map(([label, value, tone]) => (
              <div key={label} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</dt>
                <dd className={`mt-0.5 text-sm font-black ${tone}`}>
                  {label === 'Transactions' ? Number(value || 0).toLocaleString() : naira(value)}
                </dd>
              </div>
            ))}
          </dl>

          {trend.best_income_month && (
            <p className="mt-2 text-xs font-semibold text-slate-600">
              Strongest month: {monthLabel(trend.best_income_month)} ({naira(trend.months.find((row) => row.month === trend.best_income_month)?.income_total)} income).
            </p>
          )}

          {exportRows.length > 0 && (
            <div className="mt-4" role="img" aria-label={`Income and expense by month from ${monthLabel(trend.from_month)} to ${monthLabel(trend.to_month)}`}>
              {/* Six bars fit a 390px phone once the gaps tighten; wider windows
                  scroll sideways instead of squeezing the captions. */}
              <div className="flex items-end gap-1 overflow-x-auto pb-2 custom-scrollbar sm:gap-2" style={{ minHeight: '9rem' }}>
                {exportRows.map((row) => {
                  const incomeHeight = Math.round((Number(row.income_total || 0) / chartScale) * 100);
                  const expenseHeight = Math.round((Number(row.expense_total || 0) / chartScale) * 100);
                  return (
                    <div key={row.month} className="flex min-w-[2.6rem] flex-1 flex-col items-center gap-1">
                      <div className="flex h-24 w-full items-end justify-center gap-1" aria-hidden="true">
                        <span
                          title={`${row.label} income ${naira(row.income_total)}`}
                          className="w-1/3 rounded-t bg-emerald-500"
                          style={{ height: `${Math.max(incomeHeight, row.income_total > 0 ? 4 : 0)}%` }}
                        />
                        <span
                          title={`${row.label} expenses ${naira(row.expense_total)}`}
                          className="w-1/3 rounded-t bg-rose-400"
                          style={{ height: `${Math.max(expenseHeight, row.expense_total > 0 ? 4 : 0)}%` }}
                        />
                      </div>
                      {/* The value stays on screen too: a tooltip is unreachable on touch. */}
                      <span className="whitespace-nowrap text-[10px] font-bold text-slate-600">{axisLabel(row.month, spansYears)}</span>
                      <span className="whitespace-nowrap text-[9px] font-semibold tabular-nums text-slate-500">{shortNaira(row.income_total)}</span>
                      <span className="sr-only">{`Income ${naira(row.income_total)}, expenses ${naira(row.expense_total)}, net ${naira(row.net_total)}.`}</span>
                    </div>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center gap-4 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Income</span>
                <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-rose-400" /> Expenses</span>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
