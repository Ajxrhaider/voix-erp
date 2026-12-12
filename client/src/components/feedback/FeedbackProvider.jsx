/**
 * Feedback Provider
 *
 * App-wide feedback: toasts and confirmation dialogs.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

const FeedbackContext = createContext(null);
const TOAST_DURATION_MS = 5_000;
const MAX_VISIBLE_TOASTS = 4;

const TOAST_STYLES = {
  success: {
    icon: CheckCircle2,
    container: 'border-emerald-200 bg-white text-slate-900',
    iconColor: 'text-emerald-700'
  },
  error: {
    icon: AlertCircle,
    container: 'border-rose-200 bg-white text-slate-900',
    iconColor: 'text-rose-700'
  },
  info: {
    icon: Info,
    container: 'border-sky-200 bg-white text-slate-900',
    iconColor: 'text-sky-700'
  }
};

export function FeedbackProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [confirmationQueue, setConfirmationQueue] = useState([]);
  const nextIdRef = useRef(0);
  const toastTimersRef = useRef(new Map());
  const confirmationResolversRef = useRef(new Map());
  const dialogRef = useRef(null);
  const cancelButtonRef = useRef(null);
  const returnFocusRef = useRef(null);

  const dismissToast = useCallback((id) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) clearTimeout(timer);
    toastTimersRef.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback((message, options = {}) => {
    const normalizedMessage = String(message ?? '').trim();
    if (!normalizedMessage) return null;

    const type = Object.hasOwn(TOAST_STYLES, options.type) ? options.type : 'success';
    const id = `feedback-${Date.now()}-${++nextIdRef.current}`;
    const duration = Number.isFinite(options.duration)
      ? Math.max(0, options.duration)
      : TOAST_DURATION_MS;
    const toast = { id, message: normalizedMessage, type };

    setToasts((current) => [...current, toast].slice(-MAX_VISIBLE_TOASTS));
    if (duration > 0) {
      toastTimersRef.current.set(id, setTimeout(() => dismissToast(id), duration));
    }
    return id;
  }, [dismissToast]);

  const confirm = useCallback((options = {}) => new Promise((resolve) => {
    if (confirmationResolversRef.current.size === 0) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    }

    const id = `confirmation-${Date.now()}-${++nextIdRef.current}`;
    const confirmation = {
      id,
      title: String(options.title || 'Please confirm'),
      message: String(options.message || 'Are you sure you want to continue?'),
      confirmLabel: String(options.confirmLabel || 'Confirm'),
      cancelLabel: String(options.cancelLabel || 'Cancel'),
      tone: options.tone === 'danger' ? 'danger' : 'primary'
    };
    confirmationResolversRef.current.set(id, resolve);
    setConfirmationQueue((current) => [...current, confirmation]);
  }), []);

  const resolveConfirmation = useCallback((id, accepted) => {
    const resolve = confirmationResolversRef.current.get(id);
    if (!resolve) return;
    confirmationResolversRef.current.delete(id);
    setConfirmationQueue((current) => current.filter((confirmation) => confirmation.id !== id));
    resolve(accepted);
  }, []);

  const activeConfirmation = confirmationQueue[0] || null;

  useEffect(() => {
    if (!activeConfirmation) {
      const returnFocusTo = returnFocusRef.current;
      returnFocusRef.current = null;
      if (returnFocusTo?.isConnected) returnFocusTo.focus();
      return undefined;
    }

    cancelButtonRef.current?.focus();

    const handleDialogKeys = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        resolveConfirmation(activeConfirmation.id, false);
        return;
      }

      if (event.key !== 'Tab') return;
      const buttons = dialogRef.current?.querySelectorAll('button:not([disabled])');
      if (!buttons?.length) return;
      const firstButton = buttons[0];
      const lastButton = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === firstButton) {
        event.preventDefault();
        lastButton.focus();
      } else if (!event.shiftKey && document.activeElement === lastButton) {
        event.preventDefault();
        firstButton.focus();
      }
    };

    document.addEventListener('keydown', handleDialogKeys);
    return () => document.removeEventListener('keydown', handleDialogKeys);
  }, [activeConfirmation, resolveConfirmation]);

  useEffect(() => () => {
    for (const timer of toastTimersRef.current.values()) clearTimeout(timer);
    toastTimersRef.current.clear();
    for (const resolve of confirmationResolversRef.current.values()) resolve(false);
    confirmationResolversRef.current.clear();
  }, []);

  return (
    <FeedbackContext.Provider value={{ notify, confirm }}>
      {children}

      <div data-feedback-toast-stack className="no-print pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        {toasts.map((toast) => {
          const style = TOAST_STYLES[toast.type];
          const Icon = style.icon;
          return (
            <div
              key={toast.id}
              role={toast.type === 'error' ? 'alert' : 'status'}
              aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
              aria-atomic="true"
              className={`pointer-events-auto flex items-start gap-3 rounded-xl border px-4 py-3 shadow-lg ${style.container}`}
            >
              <Icon aria-hidden="true" className={`mt-0.5 h-5 w-5 shrink-0 ${style.iconColor}`} />
              <p className="min-w-0 flex-1 text-sm font-semibold leading-5">{toast.message}</p>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => dismissToast(toast.id)}
                className="-mr-1 -mt-1 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>

      {activeConfirmation && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) resolveConfirmation(activeConfirmation.id, false);
          }}
        >
          <section
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`${activeConfirmation.id}-title`}
            aria-describedby={`${activeConfirmation.id}-message`}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6"
          >
            <h2 id={`${activeConfirmation.id}-title`} className="text-lg font-bold text-slate-900">
              {activeConfirmation.title}
            </h2>
            <p id={`${activeConfirmation.id}-message`} className="mt-2 text-sm leading-6 text-slate-700">
              {activeConfirmation.message}
            </p>
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                ref={cancelButtonRef}
                type="button"
                onClick={() => resolveConfirmation(activeConfirmation.id, false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500"
              >
                {activeConfirmation.cancelLabel}
              </button>
              <button
                type="button"
                onClick={() => resolveConfirmation(activeConfirmation.id, true)}
                className={`rounded-lg px-4 py-2.5 text-sm font-bold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${activeConfirmation.tone === 'danger'
                  ? 'bg-rose-700 hover:bg-rose-800 focus-visible:ring-rose-600'
                  : 'bg-emerald-700 hover:bg-emerald-800 focus-visible:ring-emerald-600'}`}
              >
                {activeConfirmation.confirmLabel}
              </button>
            </div>
          </section>
        </div>
      )}
    </FeedbackContext.Provider>
  );
}

export function useFeedback() {
  const feedback = useContext(FeedbackContext);
  if (!feedback) throw new Error('useFeedback must be used inside FeedbackProvider.');
  return feedback;
}
