/**
 * Service Status
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, WifiOff } from 'lucide-react';
import { apiUrl } from '../../utils/api.js';

const STATUS_PRESENTATION = {
  checking: {
    label: 'Checking API',
    detail: 'Checking the service and database connection.',
    style: 'border-slate-300 bg-slate-50 text-slate-700',
    Icon: Activity
  },
  ready: {
    label: 'API ready',
    detail: 'The service and database are responding.',
    style: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    Icon: CheckCircle2
  },
  degraded: {
    label: 'API degraded',
    detail: 'The service responded, but it is not ready for requests.',
    style: 'border-amber-200 bg-amber-50 text-amber-900',
    Icon: AlertTriangle
  },
  unreachable: {
    label: 'API unreachable',
    detail: 'The API could not be reached. Existing page data remains available.',
    style: 'border-rose-200 bg-rose-50 text-rose-800',
    Icon: WifiOff
  },
  offline: {
    label: 'Offline',
    detail: 'This device reports that it is offline.',
    style: 'border-rose-200 bg-rose-50 text-rose-800',
    Icon: WifiOff
  }
};

const STATUS_POLL_INTERVAL_MS = 45_000;
const HEALTH_CHECK_TIMEOUT_MS = 8_000;

function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const totalMinutes = Math.floor(seconds / 60);
  if (totalMinutes < 1) return 'API uptime: under a minute';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days) return `API uptime: ${days}d ${hours}h`;
  if (hours) return `API uptime: ${hours}h ${minutes}m`;
  return `API uptime: ${minutes}m`;
}

export default function ServiceStatus() {
  const [service, setService] = useState({ state: 'checking', uptimeSeconds: null });
  const checkServiceRef = useRef(null);

  useEffect(() => {
    let active = true;
    let requestInFlight = false;
    let retryCheckAfterCurrent = false;
    let controller = null;
    let timeoutId = null;

    const updateStatus = (state, uptimeSeconds = null) => {
      if (active) setService({ state, uptimeSeconds });
    };

    const checkService = async () => {
      if (!active) return;
      if (requestInFlight) {
        retryCheckAfterCurrent = true;
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        updateStatus('offline');
        return;
      }

      requestInFlight = true;
      const requestController = new AbortController();
      controller = requestController;
      let timedOut = false;
      let rejectCancellation;
      const cancellation = new Promise((_, reject) => { rejectCancellation = reject; });
      const handleAbort = () => rejectCancellation(new Error('Readiness check cancelled'));
      requestController.signal.addEventListener('abort', handleAbort, { once: true });
      const requestTimeoutId = window.setTimeout(() => {
        timedOut = true;
        requestController.abort();
      }, HEALTH_CHECK_TIMEOUT_MS);
      timeoutId = requestTimeoutId;

      try {
        // Bound both the response and body read. Some transports or test
        // doubles may never settle even after their signal is aborted.
        const request = (async () => {
          const response = await fetch(apiUrl('/health/ready'), {
            method: 'GET',
            cache: 'no-store',
            headers: { Accept: 'application/json' },
            signal: requestController.signal
          });
          const payload = await response.json().catch(() => ({}));
          return { response, payload };
        })();
        const { response, payload } = await Promise.race([request, cancellation]);
        if (!active || requestController.signal.aborted) return;

        if (response.ok && payload.status === 'ready') {
          const uptimeSeconds = Number(payload.uptimeSeconds);
          updateStatus('ready', Number.isFinite(uptimeSeconds) ? uptimeSeconds : null);
        } else {
          updateStatus('degraded');
        }
      } catch {
        if (active && (!requestController.signal.aborted || timedOut)) {
          updateStatus(typeof navigator !== 'undefined' && navigator.onLine === false
            ? 'offline'
            : 'unreachable');
        }
      } finally {
        window.clearTimeout(requestTimeoutId);
        requestController.signal.removeEventListener('abort', handleAbort);
        if (timeoutId === requestTimeoutId) timeoutId = null;
        requestInFlight = false;
        if (controller === requestController) controller = null;
        if (active && retryCheckAfterCurrent) {
          retryCheckAfterCurrent = false;
          void checkService();
        }
      }
    };

    checkServiceRef.current = checkService;

    const handleOnline = () => {
      updateStatus('checking');
      void checkService();
    };
    const handleOffline = () => {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      timeoutId = null;
      controller?.abort();
      updateStatus('offline');
    };
    const handleVisibilityChange = () => {
      if (!document.hidden) void checkService();
    };

    void checkService();
    const timer = window.setInterval(() => {
      if (!document.hidden) void checkService();
    }, STATUS_POLL_INTERVAL_MS);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      active = false;
      checkServiceRef.current = null;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const presentation = STATUS_PRESENTATION[service.state] || STATUS_PRESENTATION.unreachable;
  const { Icon } = presentation;
  const uptime = service.state === 'ready' ? formatUptime(service.uptimeSeconds) : '';

  return (
    <div className="inline-flex items-center gap-1">
    <div
      role="status"
      aria-label={`API status: ${presentation.label}`}
      title={uptime ? `${presentation.detail} ${uptime}.` : presentation.detail}
      data-status={service.state}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1.5 text-[10px] font-bold sm:px-3 sm:text-xs ${presentation.style}`}
    >
      <Icon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 ${service.state === 'checking' ? 'animate-pulse' : ''}`} />
      <span className="hidden sm:inline">{presentation.label}</span>
      <span className="sr-only sm:hidden">{presentation.label}</span>
    </div>
    {['degraded', 'unreachable'].includes(service.state) && (
      <button
        type="button"
        onClick={() => { setService({ state: 'checking', uptimeSeconds: null }); void checkServiceRef.current?.(); }}
        className="rounded px-2 py-1 text-xs font-bold text-slate-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-500"
        aria-label="Retry API readiness check"
      >
        Retry
      </button>
    )}
    </div>
  );
}
