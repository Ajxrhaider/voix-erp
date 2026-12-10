/**
 * Field Report Portal
 *
 * Shared UI building block reused across modules.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useState, useContext } from 'react';
import { AppContext } from '../context/AppContext';
import { ClipboardList, Save } from 'lucide-react';
import { tryParseJson } from '../../../shared/safeJson.js';

export default function FieldReportPortal({ woId }) {
  const { authFetch } = useContext(AppContext);
  const [leftovers, setLeftovers] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmitReport = async () => {
    const parsed = tryParseJson(leftovers || '[]');
    if (!parsed.ok || !Array.isArray(parsed.value)) {
      setSuccessMessage('');
      setErrorMessage('Enter leftover materials as a valid JSON array.');
      return;
    }
    const validMaterials = parsed.value.every((item) => (
      item && typeof item === 'object' && !Array.isArray(item)
      && typeof item.itemId === 'string' && item.itemId.trim()
      && Number.isInteger(Number(item.qty)) && Number(item.qty) >= 0
    ));
    if (!validMaterials) {
      setSuccessMessage('');
      setErrorMessage('Each leftover item must include an itemId and a whole-number quantity of zero or more.');
      return;
    }

    setErrorMessage('');
    setSuccessMessage('');
    setIsSubmitting(true);
    try {
      const response = await authFetch(`/api/tickets/work-orders/${encodeURIComponent(woId)}/complete`, {
        method: 'PATCH',
        body: JSON.stringify({ leftover_materials: parsed.value, return_to_inventory: true })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'The field report could not be submitted.');
      setSuccessMessage(body.message || 'Field report submitted and work order closed.');
    } catch (error) {
      setErrorMessage(error.message || 'The field report could not be submitted.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
      <h3 className="text-lg font-bold text-white flex items-center gap-2">
        <ClipboardList aria-hidden="true" className="text-teal-400" /> End-of-Day Field Report
      </h3>
      <p className="text-xs text-slate-300">Reconcile material inventory and close the daily work order loop.</p>

      <div className="space-y-2">
        <label htmlFor={`leftovers-${woId}`} className="text-[10px] font-mono text-slate-300 uppercase">Leftover Materials (JSON Array)</label>
        <textarea
          id={`leftovers-${woId}`}
          aria-invalid={Boolean(errorMessage)}
          aria-describedby={errorMessage ? `leftovers-error-${woId}` : undefined}
          className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-white font-mono text-xs h-32 placeholder:text-slate-400"
          placeholder='[{"itemId":"INV-001","qty":2}]'
          value={leftovers}
          onChange={(event) => {
            setLeftovers(event.target.value);
            setErrorMessage('');
            setSuccessMessage('');
          }}
        />
      </div>

      {errorMessage && <p id={`leftovers-error-${woId}`} role="alert" className="rounded-lg border border-rose-700 bg-rose-950 px-3 py-2 text-sm font-semibold text-rose-200">{errorMessage}</p>}
      {successMessage && <p role="status" className="rounded-lg border border-emerald-700 bg-emerald-950 px-3 py-2 text-sm font-semibold text-emerald-200">{successMessage}</p>}

      <button
        type="button"
        onClick={handleSubmitReport}
        disabled={isSubmitting}
        className="w-full py-3 bg-teal-600 hover:bg-teal-500 disabled:cursor-wait disabled:opacity-60 text-white font-bold rounded-lg flex items-center justify-center gap-2 transition"
      >
        <Save aria-hidden="true" className="w-4 h-4" /> {isSubmitting ? 'Submitting…' : 'Submit & Close Order'}
      </button>
    </div>
  );
}
