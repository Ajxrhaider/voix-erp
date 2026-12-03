import React, { useEffect, useState, useContext } from 'react';
import { LoaderCircle } from 'lucide-react';
import { AppContext } from '../context/AppContext';
import { apiUrl } from '../utils/api';

export default function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState(0);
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
      try {
        response = await fetch(apiUrl('/api/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
      } catch {
        throw new Error('Unable to reach the Voix ERP API. Check your connection and try again.');
      }
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        if (response.status === 429) {
          const retryHeader = Number(response.headers?.get?.('Retry-After'));
          const retryDelay = Number(data.retryAfterSeconds ?? retryHeader);
          if (Number.isFinite(retryDelay) && retryDelay > 0) {
            setRetryAfterSeconds(Math.ceil(retryDelay));
          }
        }

        const requestId = data.requestId || response.headers?.get?.('X-Request-ID');
        const message = data.message || data.error || 'Unable to sign in. Check your credentials and try again.';
        throw new Error(requestId ? `${message} Reference: ${requestId}` : message);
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
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-slate-900 rounded-2xl shadow-2xl border border-slate-800 p-8">
        <div className="text-center mb-8">
          <div className="w-16 h-16 bg-voix-600 rounded-2xl flex items-center justify-center mx-auto mb-4 p-2 shadow-lg shadow-voix-600/30">
            <img src="/voix-logo.png" alt="Voix Network" className="w-full h-full object-contain" />
          </div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Voix ERP Portal</h1>
          <p className="text-slate-400 text-sm mt-1">Enterprise Operations &amp; Management</p>
        </div>

        {error && (
          <div role="alert" aria-live="assertive" className="mb-6 p-3 bg-red-500/10 border border-red-500/30 rounded-xl text-red-300 text-sm text-center">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5" aria-busy={isSubmitting}>
          <div>
            <label htmlFor="login-username" className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
              Username
            </label>
            <input
              id="login-username"
              name="username"
              type="text"
              maxLength={128}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="e.g. admin"
              autoComplete="username"
              disabled={isSubmitting || retryAfterSeconds > 0}
              className="w-full px-4 py-3 bg-slate-950 border border-slate-700 rounded-xl text-white placeholder-slate-400 focus:outline-none focus:border-voix-500 focus:ring-1 focus:ring-voix-500 disabled:cursor-not-allowed disabled:opacity-60 transition-colors"
              required
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
              Password
            </label>
            <input
              id="login-password"
              name="password"
              type="password"
              maxLength={1024}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="••••••••"
              autoComplete="current-password"
              disabled={isSubmitting || retryAfterSeconds > 0}
              className="w-full px-4 py-3 bg-slate-950 border border-slate-700 rounded-xl text-white placeholder-slate-400 focus:outline-none focus:border-voix-500 focus:ring-1 focus:ring-voix-500 disabled:cursor-not-allowed disabled:opacity-60 transition-colors"
              required
            />
          </div>

          <button
            type="submit"
            disabled={isSubmitting || retryAfterSeconds > 0}
            className="w-full py-3.5 bg-voix-600 hover:bg-voix-700 text-white font-semibold rounded-xl transition-all shadow-lg shadow-voix-600/25 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-voix-600"
          >
            {isSubmitting && <LoaderCircle aria-hidden="true" className="mr-2 inline h-4 w-4 animate-spin" />}
            {submitLabel}
          </button>
        </form>
      </div>
    </div>
  );
}
