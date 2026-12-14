/**
 * Changelog Drafter
 *
 * Shared UI building block reused across modules.
 *
 * Keeps behaviour changes covered by ChangelogDrafter.ui.test.jsx; the README
 * describes how the client, server and shared modules fit together.
 *
 * The model drafts; a person decides. Nothing here is saved automatically, the
 * draft is editable, and the warnings the server returns are shown next to the
 * entry they apply to — a draft that quietly omits "no tests came with this"
 * would be worse than no draft, because it reads as a complete account.
 */
import React, { useCallback, useContext, useMemo, useState } from 'react';
import { AlertTriangle, GitCommitHorizontal, LoaderCircle, Save, Sparkles, X } from 'lucide-react';
import { AppContext } from '../../context/AppContext';

const KINDS = ['Feature', 'Improvement', 'Fix', 'Upgrade', 'Pull request'];

export default function ChangelogDrafter({ onSaved }) {
  const { authFetch } = useContext(AppContext);
  const [drafts, setDrafts] = useState([]);
  const [status, setStatus] = useState('idle'); // idle | drafting | ready | saving
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState({});

  const draft = useCallback(async () => {
    setStatus('drafting');
    setError('');
    setNotice('');
    try {
      const response = await authFetch('/api/admin/developer-changelog/draft', {
        method: 'POST',
        body: JSON.stringify({ limit: 3 })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'A draft could not be produced.');
      setDrafts(Array.isArray(data.drafts) ? data.drafts : []);
      setEditing({});
      setStatus('ready');
      if (data.message) setNotice(data.message);
      else if (!data.drafts?.length) setNotice('There is nothing new to describe.');
    } catch (draftError) {
      setError(draftError.message || 'A draft could not be produced.');
      setStatus('idle');
    }
  }, [authFetch]);

  const patchEntry = (index, patch) => {
    setDrafts((current) => current.map((item, position) => (
      position === index ? { ...item, entry: { ...item.entry, ...patch } } : item
    )));
    setEditing((current) => ({ ...current, [index]: true }));
  };

  const discard = (index) => {
    setDrafts((current) => current.filter((_, position) => position !== index));
    setEditing({});
  };

  const save = async (index) => {
    const item = drafts[index];
    if (!item) return;
    setStatus('saving');
    setError('');
    try {
      const response = await authFetch('/api/admin/developer-changelog', {
        method: 'POST',
        body: JSON.stringify({ entry: item.entry })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'The entry could not be saved.');
      setDrafts((current) => current.filter((_, position) => position !== index));
      setNotice(data.nextSteps || 'Entry saved.');
      onSaved?.();
    } catch (saveError) {
      setError(saveError.message || 'The entry could not be saved.');
    } finally {
      setStatus((current) => (current === 'saving' ? 'ready' : current));
    }
  };

  const busy = status === 'drafting' || status === 'saving';
  const count = useMemo(() => drafts.length, [drafts]);

  return (
    <section className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4" aria-labelledby="changelog-drafter-title">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h4 id="changelog-drafter-title" className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Sparkles aria-hidden="true" className="h-4 w-4 text-voix-700" />
            Draft from commits
          </h4>
          <p className="mt-1 text-sm leading-relaxed text-slate-600">
            Reads recent commits and the files they changed, then proposes an entry you can edit.
            It writes nothing until you save a draft, and it says what it could not tell you.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void draft()}
          disabled={busy}
          className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-bold text-white hover:bg-slate-800 disabled:bg-slate-400"
        >
          {status === 'drafting' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <GitCommitHorizontal className="h-4 w-4" />}
          {status === 'drafting' ? 'Reading commits…' : 'Draft entry'}
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">{error}</p>
      )}
      {notice && !error && (
        <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">{notice}</p>
      )}

      {count === 0 && status === 'ready' && !notice && (
        <p className="mt-3 text-sm text-slate-600">No drafts were produced.</p>
      )}

      <ul className="mt-3 space-y-3">
        {drafts.map((item, index) => (
          <li key={item.suggestedId || index} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">
                  Draft · {item.entry.kind}
                </span>
                <input
                  value={item.entry.title}
                  onChange={(event) => patchEntry(index, { title: event.target.value })}
                  aria-label={`Title for draft ${index + 1}`}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-bold text-slate-950 focus:border-voix-500 focus:outline-none focus:ring-2 focus:ring-voix-200"
                />
              </span>
              <button
                type="button"
                onClick={() => discard(index)}
                aria-label={`Discard draft ${index + 1}`}
                className="shrink-0 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_9rem]">
              <label className="block text-xs font-semibold text-slate-700">
                Summary
                <textarea
                  value={item.entry.summary || ''}
                  rows={4}
                  onChange={(event) => patchEntry(index, { summary: event.target.value })}
                  aria-label={`Summary for draft ${index + 1}`}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-normal text-slate-900 focus:border-voix-500 focus:outline-none focus:ring-2 focus:ring-voix-200"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700">
                Kind
                <select
                  value={item.entry.kind}
                  onChange={(event) => patchEntry(index, { kind: event.target.value })}
                  aria-label={`Kind for draft ${index + 1}`}
                  className="mt-1 block min-h-9 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-normal text-slate-900 focus:border-voix-500 focus:outline-none focus:ring-2 focus:ring-voix-200"
                >
                  {KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                </select>
              </label>
            </div>

            {Array.isArray(item.entry.details) && item.entry.details.length > 0 && (
              <ul className="mt-2 space-y-1">
                {item.entry.details.map((line, lineIndex) => (
                  <li key={`${line}-${lineIndex}`} className="flex gap-1.5 text-xs text-slate-600">
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="min-w-0 break-words">{line}</span>
                  </li>
                ))}
              </ul>
            )}

            {Array.isArray(item.notes) && item.notes.length > 0 && (
              <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2">
                <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                  What this draft could not confirm
                </p>
                <ul className="mt-1 space-y-0.5">
                  {item.notes.map((note) => (
                    <li key={note} className="text-xs leading-relaxed text-amber-900">{note}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-3 flex flex-col gap-2 border-t border-slate-100 pt-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="min-w-0 font-mono text-[11px] text-slate-500">
                {(item.entry.sourceCommits || []).map((hash) => hash.slice(0, 7)).join(', ') || 'no commits'}
              </p>
              <button
                type="button"
                onClick={() => void save(index)}
                disabled={busy || !item.entry.title.trim()}
                className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-voix-600 px-3 py-2 text-sm font-bold text-white hover:bg-voix-700 disabled:bg-slate-400"
              >
                {status === 'saving' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Save entry
              </button>
            </div>
            {editing[index] && (
              <p className="mt-1 text-[11px] text-slate-500">Edited — the saved entry uses your wording.</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
