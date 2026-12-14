/**
 * Header
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, LogOut, Menu, Search, User, X } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { MODULE_NAV_ITEMS, hasModuleAccess } from '../../utils/moduleAccess.js';
import { getRoleWorkspaceBySlug } from '../../../../shared/roleWorkspaces.js';
import ServiceStatus from './ServiceStatus.jsx';
import RealtimeStatus from './RealtimeStatus.jsx';

function getPageTitle(pathname) {
  if (pathname === '/profile') return 'My account';
  const roleOverviewMatch = pathname.match(/^\/roles\/([^/]+)$/);
  if (roleOverviewMatch) {
    const workspace = getRoleWorkspaceBySlug(roleOverviewMatch[1]);
    if (workspace) return `${workspace.title} overview`;
  }
  return MODULE_NAV_ITEMS.find((item) => item.path === pathname)?.name || 'Workspace';
}

export default function Header({ setIsMobileMenuOpen, isMobileMenuOpen = false, menuButtonRef }) {
  const { user, logout, authFetch, pageGrants } = useContext(AppContext);
  const navigate = useNavigate();
  const location = useLocation();
  const [notifications, setNotifications] = useState([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [notificationError, setNotificationError] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [selectedSearchIndex, setSelectedSearchIndex] = useState(0);
  const notificationRequestRef = useRef({ sequence: 0, controller: null });
  const panelRef = useRef(null);
  const triggerRef = useRef(null);
  const searchTriggerRef = useRef(null);
  const searchInputRef = useRef(null);
  const searchDialogRef = useRef(null);
  const searchWasOpenRef = useRef(false);
  const pageTitle = getPageTitle(location.pathname);
  const primaryRole = (user?.roles || [])[0] || 'User';
  const pageCommands = [
    ...MODULE_NAV_ITEMS.filter((item) => hasModuleAccess(user?.roles, item.path, pageGrants, user?.id)),
    ...(hasModuleAccess(user?.roles, '/profile') ? [{ name: 'My account', path: '/profile' }] : [])
  ].map((item) => ({
    id: `page:${item.path}`,
    type: 'Page',
    title: item.name,
    subtitle: 'Open module',
    path: item.path
  }));
  const normalizedSearchQuery = searchQuery.trim().toLowerCase();
  const matchingPageCommands = normalizedSearchQuery
    ? pageCommands.filter((item) => `${item.title} ${item.subtitle}`.toLowerCase().includes(normalizedSearchQuery)).slice(0, 5)
    : pageCommands.slice(0, 6);
  const searchItems = [...matchingPageCommands, ...searchResults];

  const loadNotifications = useCallback(async () => {
    const previousRequest = notificationRequestRef.current;
    previousRequest.controller?.abort();
    const sequence = previousRequest.sequence + 1;
    const controller = new AbortController();
    notificationRequestRef.current = { sequence, controller };

    if (!user?.id) {
      setNotifications([]);
      setNotificationError('');
      setNotificationsLoading(false);
      notificationRequestRef.current = { sequence, controller: null };
      return;
    }

    setNotificationsLoading(true);
    try {
      const response = await authFetch('/api/auth/notifications', { signal: controller.signal });
      const body = await response.json().catch(() => ({}));
      if (sequence !== notificationRequestRef.current.sequence || controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(body)) throw new Error(body.message || 'Could not load notifications.');
      setNotifications(body);
      setNotificationError('');
    } catch {
      if (sequence === notificationRequestRef.current.sequence && !controller.signal.aborted) {
        setNotificationError('Notifications are temporarily unavailable.');
      }
    } finally {
      if (sequence === notificationRequestRef.current.sequence) {
        notificationRequestRef.current = { sequence, controller: null };
        setNotificationsLoading(false);
      }
    }
  }, [authFetch, user?.id]);

  const cancelNotificationLoad = useCallback(() => {
    const currentRequest = notificationRequestRef.current;
    currentRequest.controller?.abort();
    notificationRequestRef.current = { sequence: currentRequest.sequence + 1, controller: null };
    setNotificationsLoading(false);
  }, []);

  useEffect(() => {
    void loadNotifications();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void loadNotifications();
    }, 60_000);
    const refreshOnReturn = () => {
      if (document.visibilityState === 'visible') void loadNotifications();
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshOnReturn);
      const currentRequest = notificationRequestRef.current;
      currentRequest.controller?.abort();
      notificationRequestRef.current = { sequence: currentRequest.sequence + 1, controller: null };
    };
  }, [loadNotifications]);

  const openSearch = useCallback(() => {
    setNotificationsOpen(false);
    setSearchQuery('');
    setSearchOpen(true);
  }, []);

  useEffect(() => {
    const openFromShortcut = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openSearch();
      }
    };
    document.addEventListener('keydown', openFromShortcut);
    return () => document.removeEventListener('keydown', openFromShortcut);
  }, [openSearch]);

  useEffect(() => {
    const query = searchQuery.trim();
    let active = true;
    setSearchError('');
    setSearchResults([]);
    setSelectedSearchIndex(0);
    if (!searchOpen || query.length < 2) {
      setSearchLoading(false);
      return () => { active = false; };
    }

    const controller = new AbortController();
    setSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const response = await authFetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: controller.signal });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message || 'Search is temporarily unavailable.');
        if (active) setSearchResults(Array.isArray(body.results) ? body.results : []);
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setSearchError(error.message || 'Search is temporarily unavailable.');
        }
      } finally {
        if (active) setSearchLoading(false);
      }
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [authFetch, searchOpen, searchQuery]);

  useEffect(() => {
    if (!searchOpen) {
      if (searchWasOpenRef.current) searchTriggerRef.current?.focus();
      searchWasOpenRef.current = false;
      return undefined;
    }

    searchWasOpenRef.current = true;
    searchInputRef.current?.focus();
    const handleDialogKeys = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setSearchOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...(searchDialogRef.current?.querySelectorAll('input:not([disabled]), button:not([disabled])') || [])];
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleDialogKeys);
    return () => document.removeEventListener('keydown', handleDialogKeys);
  }, [searchOpen]);

  useEffect(() => {
    if (!notificationsOpen) return undefined;
    const dismissOnOutsideClick = (event) => {
      if (!panelRef.current?.contains(event.target) && !triggerRef.current?.contains(event.target)) {
        setNotificationsOpen(false);
      }
    };
    const dismissOnEscape = (event) => {
      if (event.key === 'Escape') {
        setNotificationsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismissOnOutsideClick);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOnOutsideClick);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [notificationsOpen]);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const selectSearchResult = (item) => {
    if (!item) return;
    setSearchOpen(false);
    navigate(item.path);
  };

  const handleSearchInputKeyDown = (event) => {
    if (event.key === 'ArrowDown' && searchItems.length > 0) {
      event.preventDefault();
      setSelectedSearchIndex((current) => (current + 1) % searchItems.length);
    } else if (event.key === 'ArrowUp' && searchItems.length > 0) {
      event.preventDefault();
      setSelectedSearchIndex((current) => (current - 1 + searchItems.length) % searchItems.length);
    } else if (event.key === 'Enter' && searchItems.length > 0) {
      event.preventDefault();
      selectSearchResult(searchItems[selectedSearchIndex]);
    }
  };

  const markAsRead = async (notificationId) => {
    cancelNotificationLoad();
    setNotificationError('');
    try {
      const response = await authFetch(`/api/auth/notifications/${notificationId}/read`, { method: 'PATCH' });
      if (response.ok) {
        setNotifications((current) => current.filter((item) => item.id !== notificationId));
        setNotificationError('');
      } else {
        setNotificationError('This notification could not be marked as read. Try again.');
      }
    } catch {
      setNotificationError('This notification could not be marked as read. Try again.');
    }
  };

  const markAllRead = async () => {
    cancelNotificationLoad();
    setNotificationError('');
    try {
      const response = await authFetch('/api/auth/notifications/read-all', { method: 'PATCH' });
      if (response.ok) {
        setNotifications([]);
        setNotificationError('');
      } else {
        setNotificationError('Notifications could not be cleared. Try again.');
      }
    } catch {
      setNotificationError('Notifications could not be cleared. Try again.');
    }
  };

  const displayName = user?.fullname || user?.username || 'Voix user';
  const avatarInitial = displayName.trim().charAt(0).toUpperCase() || 'V';

  return (
    <header className="sticky top-0 z-30 flex min-h-16 w-full shrink-0 items-center justify-between border-b border-slate-200/80 bg-white/90 px-3 shadow-sm backdrop-blur-xl sm:px-5 md:px-6 no-print">
      <div className="flex min-w-0 items-center gap-3">
        <button
          ref={menuButtonRef}
          type="button"
          onClick={() => setIsMobileMenuOpen?.(true)}
          aria-label={isMobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={isMobileMenuOpen}
          aria-controls="primary-navigation"
          className="-ml-1 rounded-xl p-2 text-slate-600 transition hover:bg-slate-100 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-voix-500 md:hidden"
        >
          {isMobileMenuOpen ? <X aria-hidden="true" className="h-5 w-5" /> : <Menu aria-hidden="true" className="h-5 w-5" />}
        </button>
        <div className="min-w-0">
          <p className="hidden truncate text-[9px] font-bold uppercase tracking-[0.18em] text-slate-400 sm:block">Voix ERP <span className="px-1 text-slate-300">/</span> Workspace</p>
          <p className="truncate text-sm font-extrabold tracking-tight text-slate-900 sm:mt-0.5 sm:text-base" aria-current="page">{pageTitle}</p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-3 md:gap-5">
        {/* On a phone the two status pills collapse to dots and crowd out the
            page title, so they are hidden below the small breakpoint. */}
        <div className="hidden items-center gap-1.5 sm:flex sm:gap-3">
          <ServiceStatus />
          <RealtimeStatus />
        </div>
        <button
          ref={searchTriggerRef}
          type="button"
          aria-label="Search pages and records"
          aria-haspopup="dialog"
          aria-expanded={searchOpen}
          aria-controls="global-search-dialog"
          aria-keyshortcuts="Control+K Meta+K"
          onClick={openSearch}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-600 shadow-sm transition hover:border-voix-200 hover:bg-voix-50 hover:text-voix-800 focus-visible:ring-2 focus-visible:ring-voix-500 sm:px-3"
        >
          <Search aria-hidden="true" className="h-4 w-4" />
          <span className="hidden sm:inline">Search</span>
          <kbd className="hidden rounded border border-slate-200 bg-slate-50 px-1 py-0.5 font-mono text-[9px] text-slate-500 lg:inline">Ctrl K</kbd>
        </button>
        <div className="relative">
          <button
            ref={triggerRef}
            type="button"
            aria-label={`Notifications${notifications.length ? `, ${notifications.length} unread` : ''}`}
            aria-expanded={notificationsOpen}
            aria-controls="notification-panel"
            aria-haspopup="dialog"
            onClick={() => setNotificationsOpen((open) => !open)}
            className="relative rounded-xl p-2 text-slate-600 transition hover:bg-slate-100 hover:text-voix-700 focus-visible:ring-2 focus-visible:ring-voix-500"
          >
            <Bell aria-hidden="true" className="h-[18px] w-[18px]" />
            {notifications.length > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full border-2 border-white bg-rose-600 px-1 text-[9px] font-extrabold leading-none text-white">
                {notifications.length > 99 ? '99+' : notifications.length}
              </span>
            )}
          </button>

          <div
            id="notification-panel"
            ref={panelRef}
            role="dialog"
            aria-label="Notifications"
            hidden={!notificationsOpen}
            // On phone widths `absolute right-0` anchored the panel to the bell
            // button — which sits ~130px from the right edge because of the
            // search and account controls — so a 400px panel started at a
            // negative x and was clipped off the left of the screen. Below the
            // `sm` breakpoint the panel is `fixed` to the header box (the header
            // establishes a containing block through `backdrop-blur`), keeping
            // it inside the viewport; from `sm` up there is room to anchor it to
            // the bell again.
            className={`${notificationsOpen ? 'floating-panel-enter ' : ''}fixed right-3 top-full z-50 mt-3 w-[min(25rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-950/10 sm:absolute sm:right-0 sm:w-[min(25rem,calc(100vw-1.25rem))]`}
          >
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3.5">
                <div className="min-w-0">
                  <h2 className="text-sm font-extrabold text-slate-950">Notifications</h2>
                  <p className="mt-0.5 text-xs text-slate-500">Payment reminders and account updates</p>
                </div>
                {notifications.length > 0 && (
                  <button type="button" onClick={markAllRead} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-bold text-voix-700 transition hover:bg-voix-50 focus-visible:ring-2 focus-visible:ring-voix-500">
                    <CheckCheck aria-hidden="true" className="h-3.5 w-3.5" /> Clear all
                  </button>
                )}
              </div>
              {notificationError && (
                <div role="status" className="flex items-center justify-between gap-3 border-b border-amber-100 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900">
                  <p>{notificationError}</p>
                  <button
                    type="button"
                    disabled={notificationsLoading}
                    onClick={() => void loadNotifications()}
                    className="shrink-0 rounded-md px-2 py-1 font-bold text-amber-950 underline decoration-amber-500 underline-offset-2 hover:bg-amber-100 focus-visible:ring-2 focus-visible:ring-amber-600 disabled:cursor-wait disabled:opacity-60"
                  >
                    {notificationsLoading ? 'Retrying…' : 'Retry notifications'}
                  </button>
                </div>
              )}
              <div className="erp-readable-list custom-scrollbar max-h-[min(26rem,65vh)] overflow-y-auto divide-y divide-slate-100">
                {notifications.length === 0 ? notificationsLoading ? (
                  <div role="status" aria-live="polite" className="px-5 py-9 text-center text-sm font-semibold text-slate-500">
                    <span aria-hidden="true" className="mx-auto mb-3 block h-5 w-5 animate-spin rounded-full border-2 border-voix-600 border-t-transparent" />
                    Loading notifications…
                  </div>
                ) : (
                  <div className="px-5 py-9 text-center">
                    <span className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
                      <CheckCheck aria-hidden="true" className="h-4 w-4" />
                    </span>
                    <p className="text-sm font-bold text-slate-800">You’re all caught up</p>
                    <p className="mt-1 text-xs text-slate-500">New alerts will show here.</p>
                  </div>
                ) : notifications.map((notification) => (
                  <button
                    key={notification.id}
                    type="button"
                    onClick={() => markAsRead(notification.id)}
                    className="block w-full px-4 py-3.5 text-left transition hover:bg-slate-50 focus-visible:bg-slate-50"
                  >
                    <span className="flex items-start gap-3">
                      <span
                        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                          notification.type === 'SLA' && /^SLA breached/i.test(notification.title || '')
                            ? 'bg-rose-500'
                            : notification.type === 'SLA' || notification.type === 'Payment Due'
                              ? 'bg-amber-500'
                              : 'bg-emerald-500'
                        }`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-bold text-slate-900">{notification.title}</span>
                        <span className="mt-1 block text-xs leading-relaxed text-slate-600">{notification.message}</span>
                        <span className="mt-1.5 block text-[10px] text-slate-400">
                          {notification.created_at ? new Date(`${notification.created_at.replace(' ', 'T')}Z`).toLocaleString() : 'Just now'}
                        </span>
                      </span>
                    </span>
                  </button>
                ))}
              </div>
              <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-2.5">
                <Link
                  to="/notifications"
                  onClick={() => setNotificationsOpen(false)}
                  className="flex items-center justify-between rounded-lg px-2 py-1.5 text-xs font-bold text-voix-700 transition hover:bg-voix-50 hover:text-voix-900 focus-visible:ring-2 focus-visible:ring-voix-500"
                >
                  View notification history
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
          </div>
        </div>

        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-voix-100 bg-voix-50 text-xs font-extrabold text-voix-800 sm:h-9 sm:w-9">
            {avatarInitial}
          </span>
          <div className="hidden max-w-40 text-right md:block">
            <p className="truncate text-xs font-bold text-slate-900">{displayName}</p>
            <p className="mt-0.5 truncate text-[9px] font-bold uppercase tracking-wider text-voix-700">{primaryRole}</p>
          </div>
          <div className="ml-0.5 flex items-center gap-0.5 border-l border-slate-200 pl-2 sm:ml-1 sm:gap-1 sm:pl-3">
            <Link to="/profile" aria-label="My account" title="My Account" className="rounded-xl p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-voix-500">
              <User aria-hidden="true" className="h-[17px] w-[17px]" />
            </Link>
            <button type="button" onClick={handleLogout} aria-label="Sign out" title="Sign out" className="rounded-xl p-2 text-slate-500 transition hover:bg-rose-50 hover:text-rose-700 focus-visible:ring-2 focus-visible:ring-rose-500">
              <LogOut aria-hidden="true" className="h-[17px] w-[17px]" />
            </button>
          </div>
        </div>
      </div>

      {searchOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-start justify-center bg-slate-950/50 px-3 pt-[min(12vh,6rem)] backdrop-blur-sm sm:px-6"
          onMouseDown={(event) => { if (event.target === event.currentTarget) setSearchOpen(false); }}
        >
          <div
            id="global-search-dialog"
            ref={searchDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="global-search-title"
            className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-950/30"
          >
            <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
              <Search aria-hidden="true" className="h-5 w-5 shrink-0 text-voix-600" />
              <h2 id="global-search-title" className="sr-only">Search pages and records</h2>
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={handleSearchInputKeyDown}
                placeholder="Search pages, tickets, customers, work orders…"
                aria-label="Search pages and records"
                role="combobox"
                aria-expanded={searchOpen}
                aria-haspopup="listbox"
                aria-controls="global-search-results"
                aria-activedescendant={searchItems[selectedSearchIndex] ? `global-search-option-${selectedSearchIndex}` : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                maxLength={80}
                className="min-w-0 flex-1 border-0 bg-transparent py-2 text-sm font-semibold text-slate-900 outline-none placeholder:font-normal placeholder:text-slate-400 focus:ring-0"
              />
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label="Close search"
                className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-voix-500"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-4 py-2 text-[10px] font-semibold text-slate-500 sm:px-5">
              <span>Search accessible modules and records</span>
              <span className="hidden sm:inline">Use ↑ ↓ to move · Enter to open · Esc to close</span>
            </div>
            {searchError && <p role="alert" className="border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800 sm:px-5">{searchError}</p>}
            <div className="custom-scrollbar max-h-[min(60vh,34rem)] overflow-y-auto p-2">
              <div id="global-search-results" role="listbox" aria-label="Search results">
                {searchItems.map((item, index) => (
                  <button
                    key={`${item.type}:${item.id}`}
                    id={`global-search-option-${index}`}
                    type="button"
                    role="option"
                    aria-selected={selectedSearchIndex === index}
                    onMouseEnter={() => setSelectedSearchIndex(index)}
                    onClick={() => selectSearchResult(item)}
                    className={`flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition ${selectedSearchIndex === index ? 'bg-voix-50 ring-1 ring-inset ring-voix-100' : 'hover:bg-slate-50'}`}
                  >
                    <span aria-hidden="true" className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                      {item.type === 'Page' ? <Search className="h-4 w-4" /> : <span className="text-[9px] font-extrabold">{item.type.slice(0, 2).toUpperCase()}</span>}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-bold text-slate-900">{item.title}</span>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-slate-600">{item.type}</span>
                      </span>
                      <span className="mt-1 block truncate text-xs text-slate-600">{item.subtitle}</span>
                    </span>
                  </button>
                ))}
              </div>
              {!searchLoading && searchQuery.trim().length >= 2 && searchItems.length === 0 && !searchError && (
                <p role="status" className="px-4 py-8 text-center text-sm font-medium text-slate-500">No pages or records match “{searchQuery.trim()}”.</p>
              )}
              {searchQuery.trim().length < 2 && searchItems.length === 0 && (
                <p className="px-4 py-8 text-center text-sm font-medium text-slate-500">No modules are available for this account.</p>
              )}
              {searchLoading && <p role="status" aria-live="polite" className="px-4 py-3 text-center text-xs font-semibold text-slate-500">Searching records…</p>}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
