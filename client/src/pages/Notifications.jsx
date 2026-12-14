/**
 * Notifications
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlarmClock, Bell, CheckCheck, LoaderCircle, RefreshCw, Search, X } from 'lucide-react';
import { AppContext } from '../context/AppContext.jsx';
import ModuleLayout from '../components/layout/ModuleLayout.jsx';

const PAGE_SIZE = 30;
const NOTIFICATION_TABS = [
  { id: 'all', label: 'All notifications' },
  { id: 'unread', label: 'Unread' },
  { id: 'read', label: 'Read' }
];
const NOTIFICATION_CSV_COLUMNS = [
  { key: 'id', label: 'Notification ID' },
  { key: 'title', label: 'Title' },
  { key: 'message', label: 'Message' },
  { key: 'type', label: 'Type' },
  { key: 'is_read', label: 'Status', value: (notification) => notification.is_read ? 'Read' : 'Unread' },
  { key: 'created_at', label: 'Created at (UTC)' }
];

function formatNotificationDate(value) {
  if (!value) return 'Time unavailable';
  const date = new Date(`${String(value).replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export default function Notifications() {
  const { authFetch } = useContext(AppContext);
  const [view, setView] = useState('all');
  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [pendingReadIds, setPendingReadIds] = useState(() => new Set());
  const [markingAll, setMarkingAll] = useState(false);
  const requestRef = useRef({ sequence: 0, controller: null });
  const latestLoadHistory = useRef(null);
  const mounted = useRef(true);

  const cancelHistoryRequest = useCallback(() => {
    const currentRequest = requestRef.current;
    currentRequest.controller?.abort();
    requestRef.current = { sequence: currentRequest.sequence + 1, controller: null };
    setLoading(false);
    setLoadingMore(false);
  }, []);

  const loadHistory = useCallback(async ({ cursor = null, append = false } = {}) => {
    const previousRequest = requestRef.current;
    previousRequest.controller?.abort();
    const sequence = previousRequest.sequence + 1;
    const controller = new AbortController();
    requestRef.current = { sequence, controller };

    if (append) setLoadingMore(true);
    else {
      setLoading(true);
      setEntries([]);
      setNextCursor(null);
      setHasMore(false);
    }

    const params = new URLSearchParams({ view, limit: String(PAGE_SIZE) });
    if (query) params.set('q', query);
    if (cursor !== null) params.set('cursor', String(cursor));

    try {
      const response = await authFetch(`/api/auth/notifications/history?${params}`, { signal: controller.signal });
      const body = await response.json().catch(() => ({}));
      if (sequence !== requestRef.current.sequence || controller.signal.aborted) return;
      if (!response.ok) throw new Error(body.message || 'Notification history could not be loaded.');
      if (!Array.isArray(body.entries) || typeof body.has_more !== 'boolean'
        || (body.next_cursor !== null && !Number.isSafeInteger(body.next_cursor))) {
        throw new Error('The notification history response was not valid.');
      }

      if (append) {
        setEntries((current) => {
          const currentIds = new Set(current.map((entry) => entry.id));
          return [...current, ...body.entries.filter((entry) => !currentIds.has(entry.id))];
        });
      } else {
        setEntries(body.entries);
      }
      setHasMore(body.has_more);
      setNextCursor(body.next_cursor);
      setError('');
    } catch (requestError) {
      if (sequence === requestRef.current.sequence && !controller.signal.aborted) {
        setError(requestError.message || 'Notification history could not be loaded.');
      }
    } finally {
      if (sequence === requestRef.current.sequence) {
        requestRef.current = { sequence, controller: null };
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [authFetch, query, view]);

  latestLoadHistory.current = loadHistory;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchText.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    void loadHistory();
    return () => {
      const currentRequest = requestRef.current;
      currentRequest.controller?.abort();
      requestRef.current = { sequence: currentRequest.sequence + 1, controller: null };
    };
  }, [loadHistory]);

  const markAsRead = async (notificationId) => {
    if (pendingReadIds.size || markingAll || loading || loadingMore) return;
    cancelHistoryRequest();
    const mutationSequence = requestRef.current.sequence;
    setPendingReadIds((current) => new Set(current).add(notificationId));
    try {
      const response = await authFetch(`/api/auth/notifications/${notificationId}/read`, { method: 'PATCH' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'This notification could not be marked as read.');
      if (!mounted.current) return;
      if (mutationSequence !== requestRef.current.sequence) {
        // Navigation or refresh occurred while the mutation was in flight.
        // Reload the current view rather than applying an old view's update.
        void latestLoadHistory.current();
      } else if (view === 'unread') setEntries((current) => current.filter((entry) => entry.id !== notificationId));
      else setEntries((current) => current.map((entry) => (
        entry.id === notificationId ? { ...entry, is_read: 1 } : entry
      )));
      setError('');
    } catch (requestError) {
      setError(requestError.message || 'This notification could not be marked as read.');
    } finally {
      setPendingReadIds((current) => {
        const next = new Set(current);
        next.delete(notificationId);
        return next;
      });
    }
  };

  const markAllRead = async () => {
    if (markingAll || pendingReadIds.size || loading || loadingMore || searchText.trim() !== query) return;
    cancelHistoryRequest();
    const mutationSequence = requestRef.current.sequence;
    setMarkingAll(true);
    try {
      const params = new URLSearchParams();
      if (query) params.set('q', query);
      const queryString = params.toString();
      const response = await authFetch(`/api/auth/notifications/read-all${queryString ? `?${queryString}` : ''}`, { method: 'PATCH' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'Notifications could not be cleared.');
      if (!mounted.current) return;
      if (mutationSequence !== requestRef.current.sequence) {
        void latestLoadHistory.current();
      } else {
        setEntries([]);
        setNextCursor(null);
        setHasMore(false);
      }
      setError('');
    } catch (requestError) {
      setError(requestError.message || 'Notifications could not be cleared.');
    } finally {
      setMarkingAll(false);
    }
  };

  const canMarkAllRead = view === 'unread';
  const unreadCount = entries.filter((entry) => !entry.is_read).length;

  return (
    <ModuleLayout
      print
      title="Notifications"
      subtitle="Review, search, and export your recent alerts. Financial notices are only shown to roles authorized to view them."
      icon={<Bell aria-hidden="true" className="h-6 w-6" />}
      tabs={NOTIFICATION_TABS}
      activeTab={view}
      onTabChange={setView}
      csvExport={{
        rows: entries,
        columns: NOTIFICATION_CSV_COLUMNS,
        filename: `voix-notifications-${view}`,
        label: 'Export loaded notifications'
      }}
      headerActions={(
        <div className="flex flex-wrap items-center gap-2">
          {canMarkAllRead && (
            <button
              type="button"
              onClick={() => void markAllRead()}
              disabled={markingAll || pendingReadIds.size > 0 || loading || loadingMore || searchText.trim() !== query || entries.length === 0}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:border-slate-400 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-voix-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCheck aria-hidden="true" className="h-4 w-4" />
              {markingAll ? 'Marking read…' : query ? 'Mark matching unread as read' : 'Mark all unread as read'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadHistory()}
            disabled={loading || loadingMore}
            aria-label="Refresh notification history"
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:border-slate-400 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-voix-500 disabled:cursor-wait disabled:opacity-50"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      )}
      filterBar={(
        <div className="flex w-full flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
          <div className="w-full max-w-xl">
            <label htmlFor="notification-history-search" className="mb-1.5 block text-xs font-bold text-slate-600">Search notifications</label>
            <div className="flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 shadow-sm focus-within:ring-2 focus-within:ring-voix-500">
              <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400" />
              <input
                id="notification-history-search"
                type="search"
                value={searchText}
                maxLength={100}
                onChange={(event) => setSearchText(event.target.value)}
                placeholder="Search titles and messages"
                className="min-w-0 flex-1 border-0 bg-transparent py-2 text-sm outline-none focus:ring-0"
              />
              {searchText && (
                <button type="button" onClick={() => setSearchText('')} aria-label="Clear notification search" className="rounded p-1 text-slate-500 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-voix-500">
                  <X aria-hidden="true" className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
          <p role="status" aria-live="polite" className="shrink-0 text-xs font-semibold text-slate-500">
            {loading ? 'Loading notification history…' : `${entries.length} loaded${unreadCount ? ` · ${unreadCount} unread` : ''}`}
          </p>
        </div>
      )}
    >
      {error && (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-900">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void loadHistory()}
            disabled={loading || loadingMore}
            className="rounded-md px-2 py-1 font-bold underline underline-offset-2 hover:bg-rose-100 focus-visible:ring-2 focus-visible:ring-rose-700 disabled:cursor-wait disabled:opacity-60"
          >
            {loading || loadingMore ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      )}

      {loading && entries.length === 0 ? (
        <div role="status" aria-live="polite" className="rounded-xl border border-slate-200 bg-white px-5 py-12 text-center text-sm font-semibold text-slate-500">
          <LoaderCircle aria-hidden="true" className="mx-auto mb-3 h-6 w-6 animate-spin text-voix-600" />
          Loading notification history…
        </div>
      ) : error && entries.length === 0 ? null : entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white px-5 py-12 text-center">
          <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-500">
            <Bell aria-hidden="true" className="h-5 w-5" />
          </span>
          <h2 className="text-sm font-bold text-slate-800">No notifications found</h2>
          <p className="mt-1 text-xs text-slate-500">
            {hasMore
              ? 'There are no notifications on this page. Load more to continue.'
              : query
                ? 'Try a different search or clear the filter.'
                : `There are no ${view === 'all' ? '' : `${view} `}notifications to show.`}
          </p>
        </div>
      ) : (
        <div className="erp-readable-list space-y-3">
          {entries.map((entry) => {
            const unread = !entry.is_read;
            const pending = pendingReadIds.has(entry.id);
            return (
              <article key={entry.id} className={`rounded-xl border bg-white p-4 shadow-sm transition-colors sm:p-5 ${unread ? 'border-voix-200' : 'border-slate-200'}`}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <span
                      aria-hidden="true"
                      className={`mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                        // Colour by urgency, not by source: a service-level breach
                        // is the one alert that means a customer is waiting now.
                        entry.type === 'SLA' && /^SLA breached/i.test(entry.title || '')
                          ? 'bg-rose-50 text-rose-700'
                          : entry.type === 'SLA'
                            ? 'bg-amber-50 text-amber-700'
                            : entry.type === 'Payment Due'
                              ? 'bg-amber-50 text-amber-700'
                              : 'bg-voix-50 text-voix-700'
                      }`}
                    >
                      {entry.type === 'SLA'
                        ? <AlarmClock aria-hidden="true" className="h-4 w-4" />
                        : <Bell aria-hidden="true" className="h-4 w-4" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-extrabold text-slate-900">{entry.title}</h2>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-600">{entry.type || 'System'}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${unread ? 'bg-voix-50 text-voix-800' : 'bg-slate-100 text-slate-600'}`}>
                          {unread ? 'Unread' : 'Read'}
                        </span>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-600">{entry.message}</p>
                      <time className="mt-2 block text-xs text-slate-400" dateTime={entry.created_at ? `${entry.created_at.replace(' ', 'T')}Z` : undefined}>
                        {formatNotificationDate(entry.created_at)}
                      </time>
                    </div>
                  </div>
                  {unread && (
                    <button
                      type="button"
                      onClick={() => void markAsRead(entry.id)}
                      disabled={pendingReadIds.size > 0 || markingAll || loading || loadingMore}
                      aria-label={`Mark ${entry.title} as read`}
                      className="inline-flex min-h-9 shrink-0 items-center justify-center gap-2 self-start rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 transition hover:border-voix-300 hover:bg-voix-50 focus-visible:ring-2 focus-visible:ring-voix-500 disabled:cursor-wait disabled:opacity-60 sm:self-center"
                    >
                      {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <CheckCheck aria-hidden="true" className="h-4 w-4" />}
                      {pending ? 'Saving…' : 'Mark read'}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {hasMore && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={() => void loadHistory({ cursor: nextCursor, append: true })}
            disabled={loading || loadingMore || !nextCursor}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:border-slate-400 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-voix-500 disabled:cursor-wait disabled:opacity-50"
          >
            {loadingMore && <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />}
            {loadingMore ? 'Loading more…' : 'Load more'}
          </button>
        </div>
      )}
    </ModuleLayout>
  );
}
