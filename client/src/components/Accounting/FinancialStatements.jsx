/**
 * Financial Statements
 *
 * Trial balance, profit & loss and balance sheet for a chosen month — the
 * in-app replacement for the "Daily Record" consolidation and trial-balance tabs
 * of the reference accounting workbook.
 *
 * Everything shown here comes from `/api/accounting/trial-balance` and
 * `/api/accounting/financial-statements`, which derive the statements from the
 * same ledger rows, so the three views cannot disagree. Amounts are whole naira.
 *
 * Responsive notes: on phones each statement is a stacked card list (no
 * horizontal scrolling of a wide financial table); from `md` up the same data
 * becomes a table with frozen headings. Every figure is rendered as text, never
 * colour-only, and unbalanced reports are called out in words.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, LoaderCircle, RefreshCw, Scale } from 'lucide-react';
import CsvExportButton from '../CsvExportButton.jsx';
import { getBusinessIsoDate } from '../../utils/billingDates.js';

const naira = (value) => `₦${Number(value || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plain = (value) => Number(value || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** `YYYY-MM` for the business date, used as the default report month. */
function currentMonth() {
  const iso = getBusinessIsoDate();
  return /^\d{4}-\d{2}$/.test(String(iso || '')) ? iso.slice(0, 7) : new Date().toISOString().slice(0, 7);
}

function monthLabel(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!match) return String(month || '');
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)));
}

/**
 * Read a JSON response, turning a non-OK status into an Error with the server's
 * message so the panel can show what actually failed instead of a blank table.
 */
async function readJson(response, fallback) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || fallback);
  return body;
}

export default function FinancialStatements({ authFetch, canView }) {
  const [month, setMonth] = useState(currentMonth);
  const [tab, setTab] = useState('trial-balance');
  const [trialBalance, setTrialBalance] = useState(null);
  const [statements, setStatements] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const requestGeneration = useRef(0);

  useEffect(() => {
    if (!canView || !authFetch) {
      setIsLoading(false);
      setError('Financial statements are available to Accounting, Management and Dev roles.');
      return undefined;
    }
    const generation = ++requestGeneration.current;
    const controller = new AbortController();
    let current = true;
    setIsLoading(true);
    setError('');

    // Both reports share the window, so they are fetched together and a failure
    // in either keeps the previous figures off screen rather than half-updating.
    Promise.all([
      authFetch(`/api/accounting/trial-balance?month=${encodeURIComponent(month)}`, { signal: controller.signal })
        .then((response) => readJson(response, 'The trial balance could not be loaded.')),
      authFetch(`/api/accounting/financial-statements?month=${encodeURIComponent(month)}`, { signal: controller.signal })
        .then((response) => readJson(response, 'The financial statements could not be loaded.'))
    ])
      .then(([trialBalanceBody, statementsBody]) => {
        if (!current || generation !== requestGeneration.current) return;
        setTrialBalance(trialBalanceBody);
        setStatements(statementsBody);
      })
      .catch((requestError) => {
        if (current && !controller.signal.aborted) {
          setTrialBalance(null);
          setStatements(null);
          setError(requestError.message || 'The financial statements could not be loaded.');
        }
      })
      .finally(() => {
        if (current && generation === requestGeneration.current) setIsLoading(false);
      });

    return () => {
      current = false;
      controller.abort();
    };
  }, [authFetch, canView, month, refreshKey]);

  const retry = useCallback(() => setRefreshKey((key) => key + 1), []);

  const accounts = Array.isArray(trialBalance?.accounts) ? trialBalance.accounts : [];
  const profitAndLoss = statements?.profitAndLoss;
  const balanceSheet = statements?.balanceSheet;
  const suspense = Array.isArray(trialBalance?.suspense) ? trialBalance.suspense : [];

  const csvExport = useMemo(() => {
    if (!trialBalance || !canView) return null;
    if (tab === 'trial-balance') {
      return {
        filename: `trial-balance-${month}`,
        rows: accounts,
        columns: [
          { label: 'Code', key: 'code' },
          { label: 'Account', key: 'name' },
          { label: 'Type', key: 'type' },
          { label: 'Section', key: 'section' },
          { label: 'Debit (NGN)', value: (row) => plain(row.debit) },
          { label: 'Credit (NGN)', value: (row) => plain(row.credit) },
          { label: 'Balance (NGN)', value: (row) => plain(row.balance) },
          { label: 'Balance side', key: 'balanceType' }
        ]
      };
    }
    if (tab === 'profit-loss') {
      const rows = [...(profitAndLoss?.income || []), ...(profitAndLoss?.expense || [])]
        .flatMap((section) => section.accounts.map((account) => ({ ...account, statementSection: section.section })));
      return {
        filename: `profit-and-loss-${month}`,
        rows,
        columns: [
          { label: 'Code', key: 'code' },
          { label: 'Account', key: 'name' },
          { label: 'Type', key: 'type' },
          { label: 'Section', key: 'statementSection' },
          { label: 'Amount (NGN)', value: (row) => plain(row.balance) }
        ]
      };
    }
    const rows = [
      ...(balanceSheet?.assets || []).map((row) => ({ ...row, group: 'Asset' })),
      ...(balanceSheet?.liabilities || []).map((row) => ({ ...row, group: 'Liability' })),
      ...(balanceSheet?.equity || []).map((row) => ({ ...row, group: 'Equity' }))
    ];
    return {
      filename: `balance-sheet-${month}`,
      rows,
      columns: [
        { label: 'Group', key: 'group' },
        { label: 'Code', key: 'code' },
        { label: 'Account', key: 'name' },
        { label: 'Amount (NGN)', value: (row) => plain(row.balance) },
        { label: 'Side', key: 'balanceType' }
      ]
    };
  }, [accounts, balanceSheet, canView, month, profitAndLoss, tab, trialBalance]);

  const monthOptions = useMemo(() => {
    // Offer the last 24 months so a finance user can reach a prior period
    // without a date picker that allows impossible months.
    const options = [month];
    const [year, monthNumber] = month.split('-').map(Number);
    if (!Number.isFinite(year) || !Number.isFinite(monthNumber)) return options;
    for (let index = 1; index < 24; index += 1) {
      const date = new Date(Date.UTC(year, monthNumber - 1 - index, 1));
      options.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`);
    }
    return [...new Set(options)];
  }, [month]);

  const tabs = [
    { id: 'trial-balance', label: 'Trial balance' },
    { id: 'profit-loss', label: 'Profit & loss' },
    { id: 'balance-sheet', label: 'Balance sheet' }
  ];

  return (
    <section aria-labelledby="financial-statements-title" className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h2 id="financial-statements-title" className="flex items-center gap-2 text-base font-black text-slate-900">
            <Scale aria-hidden="true" className="h-5 w-5 text-voix-700" /> Financial statements
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            Trial balance, profit &amp; loss and balance sheet for {monthLabel(month)}, computed from the live ledger.
            Amounts are whole naira; VAT is split out of each entry.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="statements-month" className="text-[10px] font-bold uppercase tracking-wide text-slate-600">
            Period
            <select
              id="statements-month"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
              className="ml-2 min-h-10 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-900"
            >
              {monthOptions.map((option) => <option key={option} value={option}>{monthLabel(option)}</option>)}
            </select>
          </label>
          <button
            type="button"
            onClick={retry}
            disabled={isLoading}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          {csvExport && <CsvExportButton {...csvExport} />}
        </div>
      </div>

      <div className="mt-4 flex w-full gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-1.5 custom-scrollbar" role="tablist" aria-label="Financial statement views">
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            aria-controls={`statement-panel-${entry.id}`}
            id={`statement-tab-${entry.id}`}
            onClick={() => setTab(entry.id)}
            className={`min-h-10 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-bold transition-colors sm:text-sm ${
              tab === entry.id ? 'bg-slate-950 text-white shadow-sm' : 'text-slate-600 hover:bg-white'
            }`}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {/* Errors stay above the panel so a stale statement is never mistaken for
          the current one. */}
      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">
          {error}
        </p>
      )}

      {isLoading && (
        <p role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm font-semibold text-slate-700">
          <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> Building the statements…
        </p>
      )}

      {!isLoading && !error && trialBalance && (
        <>
          {!trialBalance.totals?.balanced && (
            <p role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-900">
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              This trial balance is out of balance by {naira(trialBalance.totals?.difference)}. Report it to IT before using these figures.
            </p>
          )}

          {suspense.length > 0 && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <p className="text-xs font-black uppercase tracking-wide text-amber-900">Categories placed in suspense</p>
              <p className="mt-1 text-xs text-amber-900">
                These ledger categories do not match the chart of accounts, so their value sits on {suspense[0]?.type === 'Expense' ? 'Miscellaneous Expenses' : 'Miscellaneous Income'}.
                Recategorise them in the day book to sharpen the statements.
              </p>
              <ul className="erp-readable-list mt-2 space-y-1 text-xs text-amber-900">
                {suspense.map((entry) => (
                  <li key={`${entry.type}-${entry.category}`} className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200 pt-1">
                    <span className="font-bold">{entry.category}</span>
                    <span>{entry.type} · {entry.entries} entr{entry.entries === 1 ? 'y' : 'ies'} · {naira(entry.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {tab === 'trial-balance' && (
            <div id="statement-panel-trial-balance" role="tabpanel" aria-labelledby="statement-tab-trial-balance" className="mt-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
                {[
                  { title: 'Total debit', value: naira(trialBalance.totals?.debit) },
                  { title: 'Total credit', value: naira(trialBalance.totals?.credit) },
                  { title: 'Difference', value: naira(trialBalance.totals?.difference) },
                  { title: 'Ledger entries', value: String(trialBalance.entries ?? 0) }
                ].map((card) => (
                  <div key={card.title} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 sm:p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{card.title}</p>
                    <p className="mt-0.5 break-words text-sm font-black text-slate-900 sm:text-base">{card.value}</p>
                  </div>
                ))}
              </div>

              {accounts.length === 0 ? (
                <p className="mt-4 rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm font-semibold text-slate-600">
                  No ledger entries in {monthLabel(month)}. Post an income or expense entry to build the trial balance.
                </p>
              ) : (
                <>
                  {/* Phone layout: one card per account, no sideways scrolling. */}
                  <ul className="erp-readable-list mt-4 space-y-2 md:hidden">
                    {accounts.map((account) => (
                      <li key={account.code} className="rounded-lg border border-slate-200 p-2.5">
                        <p className="text-sm font-black text-slate-900">{account.code} · {account.name}</p>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{account.type} · {account.section}</p>
                        <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                          <dt className="text-slate-600">Debit</dt><dd className="text-right font-mono text-slate-900">{naira(account.debit)}</dd>
                          <dt className="text-slate-600">Credit</dt><dd className="text-right font-mono text-slate-900">{naira(account.credit)}</dd>
                          <dt className="font-bold text-slate-800">Balance</dt>
                          <dd className="text-right font-mono font-bold text-slate-900">{naira(account.balance)} {account.balanceType !== 'Zero' && `(${account.balanceType})`}</dd>
                        </dl>
                        {account.abnormal && <p className="mt-1 text-[11px] font-bold text-amber-800">Balance sits on the unusual side — review this account.</p>}
                      </li>
                    ))}
                  </ul>

                  {/* Desktop layout: the familiar financial table. */}
                  <div className="mt-4 hidden overflow-x-auto md:block">
                    <table className="erp-readable-table w-full min-w-[720px] border-collapse text-left text-sm">
                      <caption className="sr-only">Trial balance for {monthLabel(month)}</caption>
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                          <th scope="col" className="py-2 pr-3">Code</th>
                          <th scope="col" className="py-2 pr-3">Account</th>
                          <th scope="col" className="py-2 pr-3 text-right">Debit</th>
                          <th scope="col" className="py-2 pr-3 text-right">Credit</th>
                          <th scope="col" className="py-2 pr-3 text-right">Balance</th>
                          <th scope="col" className="py-2 text-right">Side</th>
                        </tr>
                      </thead>
                      <tbody>
                        {accounts.map((account) => (
                          <tr key={account.code} className="border-b border-slate-100">
                            <td className="py-2 pr-3 font-mono font-bold text-slate-800">{account.code}</td>
                            <td className="py-2 pr-3">
                              <span className="font-semibold text-slate-900">{account.name}</span>
                              <span className="block text-[11px] text-slate-500">{account.type} · {account.section}</span>
                            </td>
                            <td className="py-2 pr-3 text-right font-mono">{naira(account.debit)}</td>
                            <td className="py-2 pr-3 text-right font-mono">{naira(account.credit)}</td>
                            <td className="py-2 pr-3 text-right font-mono font-bold">{naira(account.balance)}</td>
                            <td className={`py-2 text-right text-xs font-bold ${account.abnormal ? 'text-amber-800' : 'text-slate-600'}`}>
                              {account.balanceType === 'Zero' ? '—' : account.balanceType}
                              {account.abnormal && <span className="block text-[10px]">unusual</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-slate-300 font-black text-slate-900">
                          <td className="py-2 pr-3" colSpan={2}>Totals</td>
                          <td className="py-2 pr-3 text-right font-mono">{naira(trialBalance.totals?.debit)}</td>
                          <td className="py-2 pr-3 text-right font-mono">{naira(trialBalance.totals?.credit)}</td>
                          <td className="py-2 pr-3 text-right font-mono">{naira(trialBalance.totals?.difference)}</td>
                          <td className="py-2 text-right text-xs">{trialBalance.totals?.balanced ? 'Balanced' : 'Out of balance'}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'profit-loss' && profitAndLoss && (
            <div id="statement-panel-profit-loss" role="tabpanel" aria-labelledby="statement-tab-profit-loss" className="mt-4 space-y-4">
              {[
                { key: 'income', label: 'Income', sections: profitAndLoss.income, total: profitAndLoss.incomeTotal },
                { key: 'expense', label: 'Expenses', sections: profitAndLoss.expense, total: profitAndLoss.expenseTotal }
              ].map((group) => (
                <div key={group.key} className="rounded-lg border border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
                    <h3 className="text-sm font-black text-slate-900">{group.label}</h3>
                    <p className="font-mono text-sm font-black text-slate-900">{naira(group.total)}</p>
                  </div>
                  {group.sections.length === 0
                    ? <p className="px-3 py-3 text-xs font-semibold text-slate-500">No {group.label.toLowerCase()} recorded in this period.</p>
                    : group.sections.map((section) => (
                      <div key={section.section} className="px-3 py-2">
                        <p className="text-[10px] font-black uppercase tracking-wide text-slate-500">{section.section}</p>
                        <ul className="erp-readable-list mt-1 space-y-1 text-sm">
                          {section.accounts.map((account) => (
                            <li key={account.code} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 py-0.5 last:border-0">
                              <span className="min-w-0"><span className="font-mono text-xs text-slate-500">{account.code}</span> {account.name}</span>
                              <span className="font-mono font-semibold text-slate-900">{naira(account.balance)}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                </div>
              ))}
              <div className={`rounded-lg border p-3 ${profitAndLoss.net >= 0 ? 'border-emerald-200 bg-emerald-50' : 'border-rose-200 bg-rose-50'}`}>
                <p className={`text-sm font-black ${profitAndLoss.net >= 0 ? 'text-emerald-900' : 'text-rose-900'}`}>
                  {profitAndLoss.position} for {monthLabel(month)}: {naira(profitAndLoss.net)}
                </p>
                <p className={`mt-1 text-xs ${profitAndLoss.net >= 0 ? 'text-emerald-900' : 'text-rose-900'}`}>
                  Income {naira(profitAndLoss.incomeTotal)} minus expenses {naira(profitAndLoss.expenseTotal)}.
                  {profitAndLoss.net < 0 ? ' A deficit is reported as a negative figure, never relabelled.' : ''}
                </p>
              </div>
            </div>
          )}

          {tab === 'balance-sheet' && balanceSheet && (
            <div id="statement-panel-balance-sheet" role="tabpanel" aria-labelledby="statement-tab-balance-sheet" className="mt-4 space-y-4">
              {[
                { key: 'assets', label: 'Assets', rows: balanceSheet.assets, total: balanceSheet.assetTotal },
                { key: 'liabilities', label: 'Liabilities', rows: balanceSheet.liabilities, total: balanceSheet.liabilityTotal },
                { key: 'equity', label: 'Equity', rows: balanceSheet.equity, total: balanceSheet.equityTotal }
              ].map((group) => (
                <div key={group.key} className="rounded-lg border border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
                    <h3 className="text-sm font-black text-slate-900">{group.label}</h3>
                    <p className="font-mono text-sm font-black text-slate-900">{naira(group.total)}</p>
                  </div>
                  {group.rows.length === 0
                    ? <p className="px-3 py-3 text-xs font-semibold text-slate-500">No {group.label.toLowerCase()} balances in this period.</p>
                    : (
                      <ul className="erp-readable-list px-3 py-2 text-sm">
                        {group.rows.map((account) => (
                          <li key={account.code} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 py-1 last:border-0">
                            <span className="min-w-0"><span className="font-mono text-xs text-slate-500">{account.code}</span> {account.name}</span>
                            <span className="font-mono font-semibold text-slate-900">{naira(account.balance)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                </div>
              ))}
              <div className={`rounded-lg border p-3 ${balanceSheet.balanced ? 'border-emerald-200 bg-emerald-50' : 'border-amber-300 bg-amber-50'}`}>
                <p className={`text-sm font-black ${balanceSheet.balanced ? 'text-emerald-900' : 'text-amber-900'}`}>
                  Assets {naira(balanceSheet.assetTotal)} = Liabilities {naira(balanceSheet.liabilityTotal)} + Equity {naira(balanceSheet.equityTotal)} + Result {naira(balanceSheet.resultForPeriod)}
                </p>
                <p className={`mt-1 text-xs ${balanceSheet.balanced ? 'text-emerald-900' : 'text-amber-900'}`}>
                  {balanceSheet.balanced
                    ? 'The sheet closes within one kobo.'
                    : `The sheet is out by ${naira(balanceSheet.difference)}; a category mapping needs review.`}
                </p>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
