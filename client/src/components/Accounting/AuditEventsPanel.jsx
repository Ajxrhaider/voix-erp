/**
 * Audit Events Panel
 *
 * Accounting surfaces: ledger entry, invoices, trends and the audit trail.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Clock3, LoaderCircle, RefreshCw, Search } from 'lucide-react';
import CsvExportButton from '../CsvExportButton.jsx';

const PAGE_SIZE = 50;
const EMPTY_FILTERS = { query: '', from: '', to: '' };

function auditEventsUrl(filters, cursor = null) {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (filters.query) params.set('q', filters.query);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (cursor !== null && cursor !== undefined) params.set('cursor', String(cursor));
  return `/api/accounting/audit-events?${params.toString()}`;
}

async function readAuditPage(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'Audit events could not be loaded.');
  if (!data || !Array.isArray(data.entries)) throw new Error('Audit events returned an invalid response.');
  return data;
}

export default function AuditEventsPanel({ authFetch }) {
  const [draftFilters, setDraftFilters] = useState(EMPTY_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState(EMPTY_FILTERS);
  const [validationError, setValidationError] = useState('');
  const [error, setError] = useState('');
  const [events, setEvents] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const requestGeneration = useRef(0);
  const loadMoreController = useRef(null);
  const loadMoreLock = useRef(false);

  useEffect(() => {
    const generation = ++requestGeneration.current;
    const controller = new AbortController();
    let current = true;
    loadMoreController.current?.abort();
    loadMoreController.current = null;
    loadMoreLock.current = false;
    setEvents([]);
    setNextCursor(null);
    setHasMore(false);
    setIsLoadingMore(false);
    setIsLoading(true);
    setError('');

    authFetch(auditEventsUrl(appliedFilters), { signal: controller.signal })
      .then(readAuditPage)
      .then((page) => {
        if (!current) return;
        setEvents(page.entries);
        setNextCursor(page.next_cursor ?? null);
        setHasMore(Boolean(page.has_more));
      })
      .catch((requestError) => {
        if (current && !controller.signal.aborted) setError(requestError.message || 'Audit events could not be loaded.');
      })
      .finally(() => {
        if (current) setIsLoading(false);
      });

    return () => {
      current = false;
      controller.abort();
      loadMoreController.current?.abort();
      loadMoreController.current = null;
      loadMoreLock.current = false;
      if (requestGeneration.current === generation) requestGeneration.current += 1;
    };
  }, [appliedFilters, authFetch, refreshKey]);

  const applyFilters = (event) => {
    event.preventDefault();
    const query = draftFilters.query.trim();
    if (query.length > 120) {
      setValidationError('Search must be 120 characters or fewer.');
      return;
    }
    if (draftFilters.from && draftFilters.to && draftFilters.from > draftFilters.to) {
      setValidationError('Start date must be on or before the end date.');
      return;
    }
    setValidationError('');
    setAppliedFilters({ query, from: draftFilters.from, to: draftFilters.to });
  };

  const clearFilters = () => {
    setDraftFilters({ ...EMPTY_FILTERS });
    setValidationError('');
    setAppliedFilters({ ...EMPTY_FILTERS });
  };

  const loadOlderEvents = async () => {
    if (!hasMore || nextCursor === null || isLoadingMore || loadMoreLock.current) return;
    const generation = requestGeneration.current;
    const controller = new AbortController();
    loadMoreController.current = controller;
    loadMoreLock.current = true;
    setIsLoadingMore(true);
    try {
      const response = await authFetch(auditEventsUrl(appliedFilters, nextCursor), { signal: controller.signal });
      const page = await readAuditPage(response);
      if (generation !== requestGeneration.current || controller.signal.aborted) return;
      setEvents((current) => [...current, ...page.entries]);
      setNextCursor(page.next_cursor ?? null);
      setHasMore(Boolean(page.has_more));
      setError('');
    } catch (requestError) {
      if (generation === requestGeneration.current && !controller.signal.aborted) {
        setError(requestError.message || 'Older audit events could not be loaded.');
      }
    } finally {
      if (generation === requestGeneration.current) {
        setIsLoadingMore(false);
        loadMoreLock.current = false;
      }
      if (loadMoreController.current === controller) loadMoreController.current = null;
    }
  };

  return (
    <section aria-labelledby="audit-events-title" className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 id="audit-events-title" className="flex items-center gap-2 text-lg font-black text-slate-900">
            <Clock3 aria-hidden="true" className="h-5 w-5 text-voix-700" /> Audit trail
          </h2>
          <p className="mt-1 text-xs text-slate-600">Review who changed which record and when. Sensitive before/after values are not included; timestamps use UTC.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <CsvExportButton
            filename="audit-events"
            label="Export loaded events"
            rows={events}
            columns={[
              { label: 'Event ID', key: 'id' },
              { label: 'Actor', key: 'actor_label' },
              { label: 'Entity type', key: 'entity_type' },
              { label: 'Entity ID', key: 'entity_id' },
              { label: 'Action', key: 'action' },
              { label: 'Timestamp', key: 'created_at' }
            ]}
          />
          <button type="button" onClick={() => setRefreshKey((current) => current + 1)} disabled={isLoading || isLoadingMore} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-50">
            {isLoading ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
            Refresh
          </button>
        </div>
      </div>

      <form onSubmit={applyFilters} className="grid w-full grid-cols-1 items-end gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:grid-cols-2 lg:grid-cols-5">
        <label className="relative min-w-0 lg:col-span-2">
          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">Search audit events</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-[2.55rem] h-4 w-4 text-slate-500" />
          <input type="search" maxLength={120} value={draftFilters.query} onChange={(event) => setDraftFilters((current) => ({ ...current, query: event.target.value }))} placeholder="Actor, action, entity type, or record ID" className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-voix-600" />
        </label>
        <label className="min-w-0">
          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">From date</span>
          <input aria-label="Audit start date" type="date" value={draftFilters.from} onChange={(event) => setDraftFilters((current) => ({ ...current, from: event.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900" />
        </label>
        <label className="min-w-0">
          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-600">To date</span>
          <input aria-label="Audit end date" type="date" value={draftFilters.to} onChange={(event) => setDraftFilters((current) => ({ ...current, to: event.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900" />
        </label>
        <div className="flex gap-2">
          <button type="submit" disabled={isLoading} className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:cursor-wait disabled:opacity-50">
            <Search aria-hidden="true" className="h-4 w-4" /> Apply filters
          </button>
          <button type="button" onClick={clearFilters} disabled={isLoading || (!draftFilters.query && !draftFilters.from && !draftFilters.to && !appliedFilters.query && !appliedFilters.from && !appliedFilters.to)} className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50">Clear</button>
        </div>
        {validationError && <p role="alert" className="text-xs font-semibold text-rose-700 sm:col-span-2 lg:col-span-5">{validationError}</p>}
      </form>

      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-900">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600" role="status" aria-live="polite">
        <span>{isLoading ? 'Loading audit events…' : `Loaded ${events.length} event${events.length === 1 ? '' : 's'}`}</span>
        {hasMore && !isLoading && <span>More events available</span>}
      </div>

      {isLoading ? (
        <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-8 text-sm font-semibold text-slate-600">
          <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading audit events…
        </div>
      ) : error && events.length === 0 ? null : events.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm font-medium text-slate-600">No audit events match these filters.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="p-3 font-bold">Event</th>
                <th scope="col" className="p-3 font-bold">Actor</th>
                <th scope="col" className="p-3 font-bold">Action</th>
                <th scope="col" className="p-3 font-bold">Record</th>
                <th scope="col" className="p-3 font-bold">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {events.map((entry) => {
                const timestamp = String(entry.created_at || '');
                const isoTimestamp = timestamp.includes('T') ? timestamp : `${timestamp.replace(' ', 'T')}Z`;
                return (
                  <tr key={entry.id} className="align-top text-slate-700 hover:bg-slate-50">
                    <td className="p-3 font-mono font-bold text-slate-500">#{entry.id}</td>
                    <td className="p-3 font-semibold text-slate-900">{entry.actor_label || 'System'}</td>
                    <td className="p-3">
                      <span className="font-bold text-slate-900">{entry.action}</span>
                      <span className="mt-1 block text-[10px] text-slate-500">{entry.entity_type}</span>
                    </td>
                    <td className="p-3 font-mono text-slate-700">{entry.entity_id}</td>
                    <td className="p-3 whitespace-nowrap"><time dateTime={isoTimestamp}>{timestamp ? `${timestamp.replace('T', ' ')} UTC` : '—'}</time></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {hasMore && !isLoading && (
        <div className="flex justify-center">
          <button type="button" onClick={loadOlderEvents} disabled={isLoadingMore} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-50">
            {isLoadingMore && <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />}
            {isLoadingMore ? 'Loading older events…' : 'Load older events'}
          </button>
        </div>
      )}
    </section>
  );
}
