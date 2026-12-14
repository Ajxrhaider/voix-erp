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
 * Usage:
 *   useEscapeToClose(isModalOpen, () => setIsModalOpen(false), { enabled: !isSaving });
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

export function useEscapeToClose(isOpen, onClose, { enabled = true } = {}) {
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
    };
  }, [isOpen, enabled]);
}

/** Test-only escape hatch: how many dialogs currently hold an Escape token. */
export function getOpenDialogCount() {
  return openDialogStack.length;
}
