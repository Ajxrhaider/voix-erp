/**
 * Realtime Status
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext } from 'react';
import { AppContext } from '../../context/AppContext.jsx';

const STATUS_PRESENTATION = {
  connecting: {
    label: 'Live updates connecting',
    compactLabel: 'Connecting',
    detail: 'Secure live updates are connecting.',
    style: 'border-sky-200 bg-sky-50 text-sky-800',
    dot: 'bg-sky-500 animate-pulse'
  },
  connected: {
    label: 'Live updates on',
    compactLabel: 'Live',
    detail: 'Secure live updates are connected.',
    style: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    dot: 'bg-emerald-500'
  },
  reconnecting: {
    label: 'Live updates reconnecting',
    compactLabel: 'Reconnecting',
    detail: 'Live updates are reconnecting. Data refreshes periodically until the connection returns.',
    style: 'border-amber-200 bg-amber-50 text-amber-900',
    dot: 'bg-amber-500 animate-pulse'
  },
  offline: {
    label: 'Offline sync',
    compactLabel: 'Offline',
    detail: 'This device is offline. Live updates and data refresh will resume when it reconnects.',
    style: 'border-rose-200 bg-rose-50 text-rose-800',
    dot: 'bg-rose-500'
  }
};

export default function RealtimeStatus() {
  const { realtimeStatus } = useContext(AppContext);
  const presentation = STATUS_PRESENTATION[realtimeStatus];
  if (!presentation) return null;

  return (
    <span
      role="status"
      aria-label={`Live updates: ${presentation.label}`}
      title={presentation.detail}
      data-realtime-status={realtimeStatus}
      className={`inline-flex min-h-7 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-1 text-[10px] font-bold sm:px-2.5 sm:text-xs ${presentation.style}`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${presentation.dot}`} />
      <span className="hidden sm:inline">{presentation.label}</span>
      <span className="sr-only sm:hidden">{presentation.compactLabel}</span>
    </span>
  );
}
