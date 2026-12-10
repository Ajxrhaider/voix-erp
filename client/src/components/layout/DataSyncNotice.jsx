/**
 * Data Sync Notice
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext } from 'react';
import { AlertTriangle, LoaderCircle, RefreshCw } from 'lucide-react';
import { AppContext } from '../../context/AppContext.jsx';

function formatSyncTime(value) {
  if (!Number.isFinite(value) || value <= 0) return '';
  return new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export default function DataSyncNotice() {
  const { dataSync, refreshSystemData } = useContext(AppContext);
  if (!dataSync || ['idle', 'ready'].includes(dataSync.status)) return null;

  // Partial refreshes keep some previous data visible, so explicitly warn it may be stale.
  const isSyncing = dataSync.status === 'syncing';
  const isPartial = dataSync.status === 'partial';
  const Icon = isSyncing ? LoaderCircle : AlertTriangle;
  const lastSyncedAt = formatSyncTime(dataSync.lastSyncedAt);

  return (
    <div
      role={isSyncing ? 'status' : 'alert'}
      aria-live={isSyncing ? 'polite' : 'assertive'}
      aria-atomic="true"
      data-sync-status={dataSync.status}
      className={`flex flex-col gap-3 border-b px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6 ${isSyncing
        ? 'border-sky-200 bg-sky-50 text-sky-950'
        : isPartial
          ? 'border-amber-200 bg-amber-50 text-amber-950'
          : 'border-rose-200 bg-rose-50 text-rose-950'}`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${isSyncing ? 'animate-spin' : ''}`} />
        <div className="min-w-0">
          <p className="text-sm font-bold">
            {isSyncing ? 'Refreshing ERP data…' : isPartial ? 'Some ERP data could not be refreshed.' : 'ERP data could not be refreshed.'}
          </p>
          <p className="mt-0.5 text-xs leading-5">
            {isSyncing
              ? 'Your latest changes are being loaded.'
              : isPartial
                ? `${dataSync.failedRequests} data source${dataSync.failedRequests === 1 ? '' : 's'} failed. Displayed information may be out of date.`
                : 'Dashboard data may be incomplete. Check the API connection and retry.'}
            {lastSyncedAt && !isSyncing && <span className="ml-1">Last full refresh: {lastSyncedAt}.</span>}
          </p>
        </div>
      </div>

      {!isSyncing && (
        <button
          type="button"
          onClick={() => { void refreshSystemData().catch(() => {}); }}
          className="inline-flex shrink-0 items-center justify-center gap-2 self-start rounded-lg border border-current/20 bg-white/80 px-3 py-2 text-xs font-bold transition hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-current sm:self-center"
        >
          <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
          Retry data refresh
        </button>
      )}
    </div>
  );
}
