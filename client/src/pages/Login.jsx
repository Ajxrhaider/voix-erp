/**
 * Login
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useEffect, useState, useContext } from 'react';
import { LoaderCircle } from 'lucide-react';
import { AppContext } from '../context/AppContext';
import { apiUrl } from '../utils/api';
import { fetchWithTimeout } from '../utils/fetchWithTimeout.js';

export default function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState(0);
  // Set by the IT Admin test-data wipe, which signs the user out mid-request.
  const [notice] = useState(() => {
    try {
      const message = sessionStorage.getItem('voix_reset_notice') || '';
      if (message) sessionStorage.removeItem('voix_reset_notice');
      return message;
    } catch {
      return '';
    }
  });
  const { login } = useContext(AppContext) || {};

  useEffect(() => {
    if (retryAfterSeconds <= 0) return undefined;
    const timer = window.setTimeout(() => {
      setRetryAfterSeconds((remaining) => Math.max(0, remaining - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [retryAfterSeconds]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting || retryAfterSeconds > 0) return;

    setError('');
    setIsSubmitting(true);
    try {
      let response;
      let data;
      try {
        ({ response, data } = await fetchWithTimeout(apiUrl('/api/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        }, undefined, async (result) => ({ response: result, data: await result.json().catch(() => ({})) })));
      } catch (requestError) {
        if (requestError?.name === 'TimeoutError') throw requestError;
        throw new Error('Unable to reach the Voix ERP API. Check your connection and try again.');
      }

      if (!response.ok) {
        // Respect the server rate-limit window instead of sending repeated login attempts.
        if (response.status === 429) {
          const retryHeader = Number(response.headers?.get?.('Retry-After'));
          const retryDelay = Number(data.retryAfterSeconds ?? retryHeader);
          if (Number.isFinite(retryDelay) && retryDelay > 0) {
            setRetryAfterSeconds(Math.ceil(retryDelay));
          }
        }

        const message = data.message || data.error || 'Unable to sign in. Check your credentials and try again.';
        // A support reference belongs on its own line, after a full stop. It used
        // to be appended straight onto the message, so a normal sign-in mistake
        // read "Invalid credentials Reference: cd735d70-…" — a UUID in the middle
        // of a sentence, on the first screen anyone sees.
        const requestId = data.requestId || response.headers?.get?.('X-Request-ID');
        throw new Error(requestId ? `${message.replace(/\.?$/, '.')} Reference: ${requestId}` : message);
      }

      if (!data.token || !data.user) throw new Error('The API returned an invalid sign-in response.');
      if (login) login(data.token, data.user);
    } catch (submitError) {
      setError(submitError.message || 'Unable to sign in. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const submitLabel = isSubmitting
    ? 'Signing in…'
    : retryAfterSeconds > 0
      ? `Try again in ${retryAfterSeconds}s`
      : 'Sign In';

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-950 p-3 sm:p-6">
      <div aria-hidden="true" className="pointer-events-none absolute -left-24 -top-20 h-80 w-80 rounded-full bg-voix-600/20 blur-3xl" />
      <div aria-hidden="true" className="pointer-events-none absolute -bottom-32 -right-20 h-96 w-96 rounded-full bg-teal-500/10 blur-3xl" />

      <div className="relative grid w-full max-w-5xl overflow-hidden rounded-[1.75rem] border border-white/10 bg-slate-900/90 shadow-2xl shadow-black/30 backdrop-blur-xl lg:grid-cols-[1fr_0.94fr]">
        <section className="relative hidden min-h-[38rem] flex-col justify-between overflow-hidden border-r border-white/10 bg-gradient-to-br from-slate-900 via-slate-900 to-slate-800 p-10 text-white lg:flex xl:p-12">
          <div aria-hidden="true" className="pointer-events-none absolute -right-20 top-24 h-64 w-64 rounded-full border border-voix-400/20" />
          <div aria-hidden="true" className="pointer-events-none absolute -right-5 top-40 h-36 w-36 rounded-full border border-voix-400/20" />
          <div className="relative flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-voix-600 p-2 shadow-lg shadow-voix-600/25">
              <img src="/voix-logo.png" alt="" className="h-full w-full object-contain" />
            </span>
            <span className="text-lg font-extrabold tracking-wide">Voix <span className="text-voix-400">ERP</span></span>
          </div>
          <div className="relative max-w-md">
            <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-emerald-300/15 bg-emerald-300/[0.08] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-200">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Operations workspace
            </p>
            <h2 className="text-4xl font-black leading-[1.1] tracking-tight xl:text-5xl">Your operations, <span className="text-voix-400">in focus.</span></h2>
            <p className="mt-5 max-w-sm text-sm leading-7 text-slate-300">
              One secure workspace for customer care, network operations, provisioning, finance, and your team.
            </p>
          </div>
          <p className="relative text-xs font-medium text-slate-500">Role-based access · Session protection · Voix Networks</p>
        </section>

        <section className="flex min-h-[36rem] flex-col justify-center p-5 sm:p-8 lg:p-10 xl:p-12" aria-labelledby="login-title">
          <div className="mx-auto w-full max-w-md">
            <div className="mb-8 text-center lg:text-left">
              <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-voix-600 p-2.5 shadow-lg shadow-voix-600/25 lg:hidden">
                <img src="/voix-logo.png" alt="Voix Networks" className="h-full w-full object-contain" />
              </div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-voix-300">Welcome back</p>
              <h1 id="login-title" className="text-2xl font-extrabold tracking-tight text-white sm:text-3xl">Sign in to Voix ERP</h1>
              <p className="mt-2 text-sm text-slate-400">Use your work account to continue.</p>
            </div>

            {notice && !error && (
              <div role="status" aria-live="polite" className="mb-5 rounded-xl border border-emerald-400/25 bg-emerald-500/10 p-3.5 text-sm leading-relaxed text-emerald-200">
                {notice}
              </div>
            )}

            {error && (
              <div role="alert" aria-live="assertive" className="mb-5 rounded-xl border border-rose-400/25 bg-rose-500/10 p-3.5 text-sm leading-relaxed text-rose-200">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-5" aria-busy={isSubmitting}>
              <div>
                <label htmlFor="login-username" className="mb-2 block text-xs font-bold text-slate-300">
                  Username
                </label>
                <input
                  id="login-username"
                  name="username"
                  type="text"
                  maxLength={128}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="Enter your username"
                  autoComplete="username"
                  disabled={isSubmitting || retryAfterSeconds > 0}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/80 px-4 py-3.5 text-sm text-white placeholder:text-slate-500 focus:border-voix-500 focus:outline-none focus:ring-2 focus:ring-voix-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  required
                />
              </div>

              <div>
                <label htmlFor="login-password" className="mb-2 block text-xs font-bold text-slate-300">
                  Password
                </label>
                <input
                  id="login-password"
                  name="password"
                  type="password"
                  maxLength={1024}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  disabled={isSubmitting || retryAfterSeconds > 0}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/80 px-4 py-3.5 text-sm text-white placeholder:text-slate-500 focus:border-voix-500 focus:outline-none focus:ring-2 focus:ring-voix-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting || retryAfterSeconds > 0}
                className="flex min-h-12 w-full items-center justify-center rounded-xl bg-gradient-to-r from-voix-600 to-voix-500 px-4 py-3 text-sm font-extrabold text-white shadow-lg shadow-voix-600/20 transition duration-200 hover:-translate-y-0.5 hover:from-voix-500 hover:to-amber-500 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0"
              >
                {isSubmitting && <LoaderCircle aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />}
                {submitLabel}
              </button>
            </form>

            <p className="mt-6 text-center text-[11px] leading-relaxed text-slate-500 lg:text-left">
              Sessions end after 10 minutes of inactivity. If you need access, contact your administrator.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
