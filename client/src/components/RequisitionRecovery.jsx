/**
 * Requisition Recovery
 *
 * Shared UI building block reused across modules.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';

// Persist only a random request key in this tab, never the requisition payload.
// Storage can be blocked or unavailable, so callers still keep an in-memory key.
const storageName = (userId) => userId ? `voix-requisition-pending:${userId}` : null;
const validKey = (key) => typeof key === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(key);

function readPending(userId) {
  try {
    const key = storageName(userId) && sessionStorage.getItem(storageName(userId));
    return validKey(key) ? key : null;
  } catch { return null; }
}

export function useRequisitionRecovery(userId) {
  const [pendingKey, setPendingKey] = useState(() => readPending(userId));
  const keyRef = useRef(pendingKey);
  useEffect(() => {
    const key = readPending(userId);
    keyRef.current = key;
    setPendingKey(key);
  }, [userId]);

  const remember = useCallback((key) => {
    // Recheck storage to avoid replacing another unresolved draft in this tab.
    const existing = keyRef.current || readPending(userId);
    if (existing && existing !== key) return false;
    if (!validKey(key)) return false;
    keyRef.current = key;
    setPendingKey(key);
    try { if (storageName(userId)) sessionStorage.setItem(storageName(userId), key); } catch { /* Memory-only fallback. */ }
    return true;
  }, [userId]);

  const forget = useCallback((key) => {
    if (!key || keyRef.current !== key) return;
    try {
      const name = storageName(userId);
      if (name && sessionStorage.getItem(name) === key) sessionStorage.removeItem(name);
    } catch { /* Storage may be blocked. */ }
    keyRef.current = null;
    setPendingKey(null);
  }, [userId]);
  return { pendingKey, remember, forget };
}

// A 409 can mean this key already identifies a saved request, not just that
// the new payload failed. Older servers lack codes, so keep those keys too.
export function isDefiniteRequisitionRejection(status, body) {
  return status >= 400 && status < 500 && status !== 408 &&
    (status !== 409 || body?.code === 'INVENTORY_ITEM_MISSING');
}

export default function RequisitionRecovery({ pendingKey, authFetch, onAcknowledge }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const requestInFlight = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    // Ignore late responses if the account/key changes or the panel unmounts.
    generation.current += 1;
    requestInFlight.current = false;
    setBusy(false);
    setMessage('');
    return () => { generation.current += 1; };
  }, [pendingKey]);

  const check = async () => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    const requestGeneration = generation.current;
    setBusy(true);
    setMessage('');
    try {
      const { response, body } = await authFetch('/api/inventory/requisitions/creation-status', {
        headers: { 'Idempotency-Key': pendingKey },
        consumeResponse: async (response) => ({ response, body: await response.json() })
      });
      if (!response.ok || typeof body?.found !== 'boolean' || (body.found && (typeof body.id !== 'string' || typeof body.approval_stage !== 'string'))) throw new Error('Status unavailable');
      if (generation.current === requestGeneration) setMessage(body.found
        ? `Saved as ${body.id} · ${body.approval_stage}. Do not submit it again.`
        : 'No matching request found yet. It may still be processing; check again before creating another request.');
    } catch {
      if (generation.current === requestGeneration) setMessage('Status check unavailable. Review the requisition list before creating another request.');
    } finally {
      if (generation.current === requestGeneration) {
        requestInFlight.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <section aria-labelledby="pending-requisition-title" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
      <h3 id="pending-requisition-title" className="font-bold">Unresolved requisition submission</h3>
      <p className="mt-1 text-sm">A submission in this tab may have been saved. Check its status before creating another request. This recovery key stays in this tab only.</p>
      {message && <p role="status" className="mt-2 break-words text-sm font-semibold">{message}</p>}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <button type="button" disabled={busy} onClick={check} className="min-h-11 rounded-lg border border-amber-700 bg-white px-4 py-2 text-sm font-bold disabled:opacity-60">{busy ? 'Checking…' : 'Check previous request status'}</button>
        <button type="button" disabled={busy} onClick={() => onAcknowledge(pendingKey)} className="min-h-11 rounded-lg border border-amber-700 px-4 py-2 text-sm font-bold disabled:opacity-60">I checked; dismiss recovery</button>
      </div>
    </section>
  );
}
