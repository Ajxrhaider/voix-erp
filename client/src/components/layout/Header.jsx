import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, LogOut, Menu, User, X } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { MODULE_NAV_ITEMS } from '../../utils/moduleAccess.js';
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
  const { user, logout, authFetch } = useContext(AppContext);
  const navigate = useNavigate();
  const location = useLocation();
  const [notifications, setNotifications] = useState([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationError, setNotificationError] = useState('');
  const panelRef = useRef(null);
  const triggerRef = useRef(null);
  const pageTitle = getPageTitle(location.pathname);
  const primaryRole = (user?.roles || [])[0] || 'User';

  const loadNotifications = useCallback(async () => {
    if (!user?.id) return;
    try {
      const response = await authFetch('/api/auth/notifications');
      if (response.ok) {
        setNotifications(await response.json());
        setNotificationError('');
      }
    } catch {
      setNotificationError('Notifications are temporarily unavailable.');
    }
  }, [authFetch, user?.id]);

  useEffect(() => {
    loadNotifications();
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
    };
  }, [loadNotifications]);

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

  const markAsRead = async (notificationId) => {
    try {
      const response = await authFetch(`/api/auth/notifications/${notificationId}/read`, { method: 'PATCH' });
      if (response.ok) setNotifications((current) => current.filter((item) => item.id !== notificationId));
      else setNotificationError('This notification could not be marked as read. Try again.');
    } catch {
      setNotificationError('This notification could not be marked as read. Try again.');
    }
  };

  const markAllRead = async () => {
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
        <ServiceStatus />
        <RealtimeStatus />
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
            className={`${notificationsOpen ? 'floating-panel-enter ' : ''}absolute right-0 top-full z-50 mt-3 w-[min(25rem,calc(100vw-1.25rem))] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-950/10`}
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
              {notificationError && <p role="status" className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900">{notificationError}</p>}
              <div className="erp-readable-list custom-scrollbar max-h-[min(26rem,65vh)] overflow-y-auto divide-y divide-slate-100">
                {notifications.length === 0 ? (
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
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${notification.type === 'Payment Due' ? 'bg-amber-500' : 'bg-emerald-500'}`} />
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
    </header>
  );
}
