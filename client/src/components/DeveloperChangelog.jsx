/**
 * Developer Changelog
 *
 * Shared UI building block reused across modules.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, RefreshCw } from 'lucide-react';
import ChangelogDrafter from './Admin/ChangelogDrafter.jsx';

const PAGE_SIZE = 10;

export default function DeveloperChangelog({ authFetch, canDraft = false }) {
  const [entries, setEntries] = useState([]);
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    // Do not keep stale results after a failed refresh or a session change.
    setEntries([]);
    (async () => {
      try {
        const { response, body } = await authFetch('/api/admin/developer-changelog', {
          signal: controller.signal,
          consumeResponse: async (response) => ({ response, body: await response.json() })
        });
        if (!response.ok || !Array.isArray(body?.entries)) throw new Error('Developer changelog could not be loaded.');
        if (active) setEntries(body.entries);
      } catch {
        if (active) setError('Developer changelog could not be loaded. Try again.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [authFetch, retry]);

  const matches = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return entries.filter((entry) => !term || [entry.title, entry.summary, entry.kind, entry.pullRequest ? `#${entry.pullRequest}` : '']
      .some((value) => String(value || '').toLocaleLowerCase().includes(term)));
  }, [entries, query]);
  const updateQuery = useCallback((event) => { setQuery(event.target.value); setVisible(PAGE_SIZE); }, []);

  return (
    <section aria-labelledby="developer-changelog-title" className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-3"><BookOpen aria-hidden="true" className="h-5 w-5 text-voix-700" /><h3 id="developer-changelog-title" className="text-lg font-bold text-slate-950">Developer changelog</h3></div>
          <p className="mt-2 text-sm text-slate-600">Records bundled with this build, including historical merged pull request titles. This is not a deployment history or audit log; details and older changes may be missing. Developers must maintain it with each change; the draft tool below reads commits but only saves what a person approves.</p>
        </div>
        <button type="button" disabled={loading} onClick={() => { setVisible(PAGE_SIZE); setRetry((value) => value + 1); }} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><RefreshCw aria-hidden="true" className="h-4 w-4" /> Refresh</button>
      </div>
      {canDraft && <ChangelogDrafter onSaved={() => setRetry((value) => value + 1)} />}

      <label className="mt-4 block text-sm font-semibold text-slate-800" htmlFor="developer-changelog-search">Search changes</label>
      <input id="developer-changelog-search" type="search" value={query} onChange={updateQuery} placeholder="Title, summary, or PR number" className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-voix-600" />
      {loading ? <p role="status" className="mt-4 text-sm text-slate-600">Loading changelog…</p> : error ? <p role="alert" className="mt-4 text-sm font-semibold text-rose-700">{error}</p> : (
        <>
          <p role="status" aria-live="polite" className="mt-3 text-xs text-slate-600">Showing {Math.min(visible, matches.length)} of {matches.length} records</p>
          <ol className="mt-3 space-y-3">
            {matches.slice(0, visible).map((entry) => (
              <li key={entry.id} className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:p-4">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-slate-600"><span>{entry.kind}</span><span aria-hidden="true">·</span><span>{entry.mergedAt ? `${entry.mergedAt.slice(0, 10)} UTC` : 'Included in this build'}</span>{entry.pullRequest && <span>· PR #{entry.pullRequest}</span>}</div>
                <p className="mt-1 break-words text-sm font-bold text-slate-950">{entry.title}</p>
                {entry.summary && <p className="mt-1 break-words text-sm text-slate-700">{entry.summary}</p>}
                {Number.isSafeInteger(entry.pullRequest) && entry.pullRequest > 0 && <a href={`https://github.com/Ajxrhaider/voix-erp/pull/${entry.pullRequest}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-10 items-center text-sm font-bold text-voix-700 underline underline-offset-2">View pull request #{entry.pullRequest}<span className="sr-only"> (opens in a new tab)</span></a>}
              </li>
            ))}
          </ol>
          {matches.length === 0 && <p className="mt-4 text-sm text-slate-600">No records match your search.</p>}
          {visible < matches.length && <button type="button" onClick={() => setVisible((value) => value + PAGE_SIZE)} className="mt-4 min-h-11 w-full rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold text-slate-800 hover:bg-slate-50 sm:w-auto">Show more changes</button>}
        </>
      )}
    </section>
  );
}
