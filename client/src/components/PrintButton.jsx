/**
 * Print Button
 *
 * Shared UI building block reused across modules.
 *
 * Every module already had a CSV export; printing the page meant using the
 * browser menu and hoping the screen chrome (hero, tabs, filters, sidebar) did
 * not end up on the sheet. The print stylesheet in `index.css` already hides
 * `.no-print` furniture and compacts `.erp-readable-table`, so the only missing
 * piece was a control that triggers it — and that gives the printed PDF a
 * readable name instead of whatever the tab happened to be called.
 *
 * Keep behaviour changes covered by the matching *.ui.test.jsx file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Printer } from 'lucide-react';
import { getBusinessIsoDate } from '../utils/billingDates.js';

/**
 * A labelled "Print" control for the page currently on screen.
 *
 * `beforePrint` may return `false` to cancel: a page with required fields (Form
 * C, a ticket report) validates first so an incomplete sheet never reaches the
 * printer. Returning anything else (or nothing) prints.
 *
 * The document title is swapped for the duration of the print job so the
 * browser's "Save as PDF" default filename is `Customer list - 2026-12-10`
 * rather than a generic app title, then restored on `afterprint`. Without the
 * restore, every printed tab would keep wearing the export name.
 */
export default function PrintButton({
  title = 'page',
  label = 'Print',
  className = '',
  disabled = false,
  beforePrint
}) {
  const [status, setStatus] = useState('');
  const previousTitleRef = useRef(null);
  const restoreTimerRef = useRef(null);

  /** Put the tab's own title back, once, whatever triggered the print. */
  const restoreTitle = useCallback(() => {
    if (restoreTimerRef.current) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    if (previousTitleRef.current !== null) {
      document.title = previousTitleRef.current;
      previousTitleRef.current = null;
    }
  }, []);

  // A print dialog that is cancelled still fires `afterprint`; the timer is a
  // belt-and-braces restore for environments that never fire it at all.
  useEffect(() => {
    window.addEventListener('afterprint', restoreTitle);
    return () => {
      window.removeEventListener('afterprint', restoreTitle);
      restoreTitle();
    };
  }, [restoreTitle]);

  const handlePrint = () => {
    if (disabled) return;
    if (typeof beforePrint === 'function' && beforePrint() === false) return;
    if (typeof window === 'undefined' || typeof window.print !== 'function') {
      setStatus('Printing is not available in this browser.');
      return;
    }
    try {
      previousTitleRef.current = document.title;
      // The em dash matches the browser's own "Page title - date" convention
      // and is stripped to a safe filename by every Save-as-PDF dialog.
      const cleanTitle = String(title || 'page').trim() || 'page';
      document.title = `${cleanTitle} - ${getBusinessIsoDate()}`;
      setStatus('Preparing the print view…');
      // A frame of delay lets the status text paint and, on pages that
      // validate on print, lets the error state settle before capture.
      window.setTimeout(() => {
        try {
          window.print();
        } finally {
          // Some browsers return from print() only when the dialog closes; the
          // afterprint listener (and this timer) restore the title either way.
          restoreTimerRef.current = window.setTimeout(restoreTitle, 1000);
        }
      }, 60);
    } catch {
      restoreTitle();
      setStatus('Unable to open the print dialog. Please try again.');
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handlePrint}
        disabled={disabled}
        aria-label={`Print ${title}`}
        title={disabled ? 'Printing is not available right now' : `Print the current view of ${title}`}
        className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-500 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
      >
        <Printer aria-hidden="true" className="h-4 w-4" />
        {label}
      </button>
      <span aria-live="polite" className={status.startsWith('Unable') || status.startsWith('Printing') ? 'text-xs text-red-700' : 'sr-only'}>
        {status}
      </span>
    </>
  );
}
