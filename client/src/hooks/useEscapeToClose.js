/**
 * useEscapeToClose
 *
 * One keyboard contract for every dialog in the app: pressing Escape closes the
 * dialog that is currently on top, and nothing underneath it.
 *
 * Why a shared hook rather than a listener per modal:
 *
 *  - Before this, only a handful of dialogs (the customer import confirmation,
 *    the search overlay, Form D, the feedback confirmations) handled Escape.
 *    Every other modal — income, expense, ticket, deployment, fibre report,
 *    staff registration, role editor — had to be closed with the mouse, which
 *    is a dead end on a keyboard and a trap on a phone with a hardware keyboard.
 *  - Several pages legitimately show two dialogs at once (a customer profile
 *    with a payment sheet over it). Each dialog adding a plain `keydown`
 *    listener would close *both* on one Escape. A module-level stack keeps only
 *    the most recently opened dialog responsible for the key.
 *
 * The hook never steals Escape from a dialog that is already handling it: the
 * other consumers (Header search, FeedbackProvider confirmations) call
 * `event.preventDefault()` before closing, and that is respected here.
 *
 * Focus contract (added 2026-12): the dialog that opens always remembers what
 * had focus; when it closes, focus returns to it. When the dialog is opened
 * with a `containerRef`, the first editable control inside the dialog takes
 * focus on open — the operator lands in the form they came to fill out. This
 * must never fight a dialog that renders its own focus management: pages that
 * already focus their own controls keep them by simply omitting the ref.
 *
 * Usage:
 *   useEscapeToClose(isModalOpen, () => setIsModalOpen(false), { enabled: !isSaving });
 *   useEscapeToClose(isModalOpen, () => setIsModalOpen(false), { enabled: !isSaving, containerRef: dialogRef });
 *
 * `enabled` exists so a dialog with a request in flight can refuse to vanish
 * mid-save — the same rule the customer import dialog follows.
 */
import { useEffect, useRef } from 'react';

/**
 * Open dialog tokens, most recently opened last. Kept at module scope so every
 * mounted dialog shares one ordering; entries are removed when the dialog closes
 * or unmounts.
 */
const openDialogStack = [];

/**
 * The element that had focus when this dialog's effect ran. Only the top-most
 * dialog remembers it; a restored focus always targets a connected element so
 * a stale reference can never throw.
 */
const dialogReturnFocus = new Map();

/**
 * The first writable control inside a dialog — the natural landing spot on
 * open. Buttons and links come second; the dialog itself is never focused
 * because it carries no control target of its own.
 */
function focusFirstEditable(container) {
  const target = container.querySelector('input:not([disabled]):not([readonly]), textarea:not([disabled]), select:not([disabled])')
    || container.querySelector('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])');
  target?.focus();
}

export function useEscapeToClose(isOpen, onClose, { enabled = true, containerRef = null } = {}) {
  // Keep the latest callback in a ref so a re-render that passes a fresh arrow
  // function does not re-register the listener (and so the stack position is
  // stable for the lifetime of the open dialog).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const tokenRef = useRef(null);
  if (tokenRef.current === null) tokenRef.current = {};

  useEffect(() => {
    if (!isOpen) return undefined;
    const token = tokenRef.current;
    if (!openDialogStack.includes(token)) openDialogStack.push(token);

    // Remember what had focus so it can be restored when the dialog closes.
    // The top-most dialog owns this slot — a stacked dialog leaving behind a
    // stale remembered element would strand focus on a hidden surface.
    const isTopMost = openDialogStack[openDialogStack.length - 1] === token;
    if (isTopMost && document.activeElement instanceof HTMLElement) {
      dialogReturnFocus.set(token, document.activeElement);
    }

    if (containerRef?.current) focusFirstEditable(containerRef.current);

    const handleKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Only the top-most open dialog reacts, so stacked sheets close one at a
      // time instead of all at once.
      if (openDialogStack[openDialogStack.length - 1] !== token) return;
      if (!enabled) return;
      event.preventDefault();
      onCloseRef.current?.();
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      const index = openDialogStack.indexOf(token);
      if (index !== -1) openDialogStack.splice(index, 1);
      if (isTopMost) {
        const remembered = dialogReturnFocus.get(token);
        dialogReturnFocus.delete(token);
        if (remembered && remembered.isConnected) remembered.focus();
      }
    };
  }, [isOpen, enabled, containerRef]);
}

/** Test-only escape hatch: how many dialogs currently hold an Escape token. */
export function getOpenDialogCount() {
  return openDialogStack.length;
}
