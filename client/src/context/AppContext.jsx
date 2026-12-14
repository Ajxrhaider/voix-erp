/**
 * App Context
 *
 * Client entry point and cross-cutting wiring.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { createContext, useState, useEffect, useCallback, useRef } from 'react';
import { io } from 'socket.io-client';
import { SOCKET_ENDPOINT, apiUrl } from '../utils/api';
import { fetchWithTimeout } from '../utils/fetchWithTimeout.js';
import {
  getSessionTimeRemaining,
  isSessionIdle,
  SESSION_ACTIVITY_STORAGE_KEY,
  SESSION_ACTIVITY_SYNC_INTERVAL_MS
} from '../utils/sessionTimeout.js';
import { parseJsonObject, parseJsonStringArray } from '../../../shared/safeJson.js';

export const AppContext = createContext();

const LOCAL_ACTIVITY_WRITE_INTERVAL_MS = 2_000;
const IDLE_CHECK_RESCHEDULE_INTERVAL_MS = 1_000;
const LEDGER_VIEW_ROLES = ['Accounting', 'Admin', 'Management', 'GM', 'Dev'];
const CUSTOMER_LOOKUP_ROLES = ['Customer Service', 'Accounting', 'Admin', 'Management', 'GM', 'Dev', 'NOC'];
const STAFF_LOOKUP_ROLES = ['HR', 'Management', 'GM', 'Dev', 'HOD Fiber', 'Fiber', 'NOC', 'HOD NOC'];
const SALES_PIPELINE_VIEW_ROLES = ['Sales', 'Management', 'GM', 'Dev'];
const DEPLOYMENT_VIEW_ROLES = ['Sales', 'NOC', 'HOD NOC', 'Fiber', 'HOD Fiber', 'Management', 'GM', 'Dev'];
const TICKET_VIEW_ROLES = ['Customer Service', 'NOC', 'HOD NOC', 'HOD Fiber'];
const WORK_ORDER_VIEW_ROLES = ['Customer Service', 'NOC', 'HOD NOC', 'Fiber', 'HOD Fiber'];
const DAILY_TEAM_VIEW_ROLES = ['NOC', 'HOD NOC', 'Fiber', 'HOD Fiber'];
const ERP_OPERATIONAL_READ_ROLES = [
  'GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber', 'Fiber',
  'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'
];
const EXECUTIVE_SUMMARY_ROLES = ['Accounting', 'HR'];

function isRecordPayload(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRecordListPayload(value) {
  return Array.isArray(value) && value.every(isRecordPayload);
}

function normalizeUserData(value) {
  const parsedUser = parseJsonObject(value, null);
  if (!parsedUser) return null;
  const roles = parseJsonStringArray(parsedUser.roles);
  const legacyRole = typeof parsedUser.role === 'string' && parsedUser.role.trim()
    ? [parsedUser.role]
    : [];
  return { ...parsedUser, roles: roles.length ? roles : legacyRole };
}

function clearStoredSession() {
  localStorage.removeItem('token');
  localStorage.removeItem('user');
  localStorage.removeItem(SESSION_ACTIVITY_STORAGE_KEY);
}

function loadStoredSession() {
  const sessionToken = localStorage.getItem('token') || '';
  const lastActivityAt = Number(localStorage.getItem(SESSION_ACTIVITY_STORAGE_KEY));
  const sessionUser = normalizeUserData(localStorage.getItem('user'));

  if (!sessionToken || !sessionUser || isSessionIdle(lastActivityAt)) {
    clearStoredSession();
    return { token: '', user: null, lastActivityAt: 0 };
  }

  return { token: sessionToken, user: sessionUser, lastActivityAt };
}

export function AppProvider({ children }) {
  const [storedSession] = useState(loadStoredSession);
  const [token, setToken] = useState(storedSession.token);
  const [user, setUser] = useState(storedSession.user);
  // Pages shared with this account beyond its role's defaults. Loaded after
  // sign-in and refreshed when an administrator changes them, so the sidebar,
  // the route guards and the API all read from the same list.
  const [pageGrants, setPageGrants] = useState([]);
  const [realtimeStatus, setRealtimeStatus] = useState(() => storedSession.token ? 'connecting' : 'disconnected');

  // Strict boot-loading flag plus observable role-scoped data refresh state.
  const [loading, setLoading] = useState(true);
  const [dataSync, setDataSync] = useState(() => ({
    status: storedSession.token ? 'syncing' : 'idle',
    failedRequests: 0,
    lastSyncedAt: null
  }));

  const [staff, setStaff] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [customerSummary, setCustomerSummary] = useState(null);
  const [sales, setSales] = useState([]);
  const [salesSummary, setSalesSummary] = useState(null);
  const [deployments, setDeployments] = useState([]);
  const [deploymentSummary, setDeploymentSummary] = useState(null);
  const [tickets, setTickets] = useState([]);
  const [teams, setTeams] = useState([]);
  const [workOrders, setWorkOrders] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [ledger, setLedger] = useState([]);
  const [revenueSummary, setRevenueSummary] = useState(null);
  const [requisitions, setRequisitions] = useState([]);

  const clearCachedData = useCallback(() => {
    setStaff([]);
    setCustomers([]);
    setCustomerSummary(null);
    setSales([]);
    setSalesSummary(null);
    setDeployments([]);
    setDeploymentSummary(null);
    setTickets([]);
    setTeams([]);
    setWorkOrders([]);
    setInventory([]);
    setLedger([]);
    setRevenueSummary(null);
    setRequisitions([]);
  }, []);

  // Physical locks to prevent infinite loops and stale async auth responses.
  const tokenRef = useRef(token);
  const socketRef = useRef(null);
  const refreshSystemDataRef = useRef(null);
  const logoutRef = useRef(null);
  const isSyncing = useRef(false);
  const refreshQueueRef = useRef(null);
  const lastDataAccessKeyRef = useRef('');
  const dataAccessGenerationRef = useRef(0);
  const idleTimerRef = useRef(null);
  const lastActivityRef = useRef(storedSession.lastActivityAt);
  const lastLocalActivityWriteAtRef = useRef(storedSession.lastActivityAt);
  const lastServerActivitySyncAtRef = useRef(storedSession.lastActivityAt);
  const lastIdleCheckScheduledAtRef = useRef(0);
  const activitySyncInFlightRef = useRef(false);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  const logout = useCallback(() => {
    dataAccessGenerationRef.current += 1;
    const currentToken = tokenRef.current;
    if (currentToken) {
      void fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${currentToken}` },
        keepalive: true
      }).catch(() => {});
    }

    clearStoredSession();
    tokenRef.current = '';
    lastActivityRef.current = 0;
    lastLocalActivityWriteAtRef.current = 0;
    lastServerActivitySyncAtRef.current = 0;
    setToken('');
    setUser(null);
    setPageGrants([]);
    clearCachedData();
    setLoading(false);
    setDataSync({ status: 'idle', failedRequests: 0, lastSyncedAt: null });
    setRealtimeStatus('disconnected');
    isSyncing.current = false;

    // Sever the real-time link completely on logout.
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
  }, [clearCachedData]);

  const login = useCallback((sessionToken, userData) => {
    const normalizedUser = normalizeUserData(userData) || {};

    const now = Date.now();
    localStorage.setItem('token', sessionToken);
    localStorage.setItem('user', JSON.stringify(normalizedUser));
    localStorage.setItem(SESSION_ACTIVITY_STORAGE_KEY, String(now));
    tokenRef.current = sessionToken;
    lastActivityRef.current = now;
    lastLocalActivityWriteAtRef.current = now;
    lastServerActivitySyncAtRef.current = now;
    dataAccessGenerationRef.current += 1;
    setLoading(true);
    setDataSync((current) => ({ ...current, status: 'syncing', failedRequests: 0 }));
    setRealtimeStatus('connecting');
    setToken(sessionToken);
    setUser(normalizedUser);
  }, []);

  /**
   * "Can this person use this workspace?" — management, GM and Dev are treated
   * as supervisors and pass every gate. That is right for opening a page and
   * wrong for a signature: supervisors must not be able to approve money stages
   * on behalf of the desk that owns them.
   */
  const hasRole = useCallback((allowedRoles = []) => {
    if (!user || !user.roles) return false;
    if (user.roles.includes('GM') || user.roles.includes('Management') || user.roles.includes('Dev')) return true;
    return user.roles.some(r => allowedRoles.includes(r));
  }, [user]);

  /**
   * "Does this person hold one of these roles?" — no supervisor override. Use
   * this for any gate that changes money or state (approvals, issuance) so the
   * client never offers an action the API will refuse.
   */
  const hasAssignedRole = useCallback((allowedRoles = []) => {
    if (!user || !Array.isArray(user.roles)) return false;
    return user.roles.some((role) => allowedRoles.includes(role));
  }, [user]);

  const authFetch = useCallback(async (route, config = {}) => {
    const requestToken = tokenRef.current;
    const headers = new Headers(config.headers || {});
    if (requestToken) headers.set('Authorization', `Bearer ${requestToken}`);

    if (config.body instanceof FormData) {
      headers.delete('Content-Type');
    } else if (config.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const { timeoutMs, consumeResponse, ...requestConfig } = config || {};
    return fetchWithTimeout(apiUrl(route), { ...requestConfig, headers }, timeoutMs, (response) => {
      if (response.status === 401 && requestToken && tokenRef.current === requestToken) logout();
      return consumeResponse ? consumeResponse(response) : response;
    });
  }, [logout]);

  /**
   * Re-read the live session: roles as they are now, and the page grants that
   * apply to this account. Grants are additive (shared/moduleAccess.js), so a
   * failure here only withholds extra pages — it never takes away a page the
   * role already gives.
   */
  const refreshSessionAccess = useCallback(async () => {
    if (!tokenRef.current) return;
    try {
      const { res, data } = await authFetch('/api/auth/me', {
        consumeResponse: async (response) => ({
          res: response,
          data: response.ok ? await response.json().catch(() => null) : null
        })
      });
      if (!res.ok || !data) return;
      if (Array.isArray(data.pageGrants)) setPageGrants(data.pageGrants);
      if (data.user && Array.isArray(data.user.roles)) {
        setUser((current) => {
          if (!current) return current;
          const rolesChanged = JSON.stringify(current.roles || []) !== JSON.stringify(data.user.roles);
          const next = { ...current, ...data.user };
          if (!rolesChanged) return current;
          return next;
        });
      }
    } catch {
      // Offline or a transient API error: keep the grants already held.
    }
  }, [authFetch]);

  const refreshSessionAccessRef = useRef(null);
  useEffect(() => {
    refreshSessionAccessRef.current = refreshSessionAccess;
  }, [refreshSessionAccess]);

  const refreshSystemData = useCallback(async () => {
    const syncToken = tokenRef.current;
    const syncAccessGeneration = dataAccessGenerationRef.current;
    if (!syncToken) {
      setLoading(false);
      setDataSync({ status: 'idle', failedRequests: 0, lastSyncedAt: null });
      return;
    }

    const previousRefresh = refreshQueueRef.current || Promise.resolve();
    const syncPromise = previousRefresh.catch(() => {}).then(async () => {
      // A queued refresh belongs to the session that requested it. Do not let
      // an old session populate the next user's context after logout/login.
      if (tokenRef.current !== syncToken || dataAccessGenerationRef.current !== syncAccessGeneration) return;
      isSyncing.current = true;
      setDataSync((current) => ({ ...current, status: 'syncing', failedRequests: 0 }));

      const safeFetch = async (route, setter, validatePayload = isRecordListPayload) => {
        try {
          const { res, data } = await authFetch(route, {
            consumeResponse: async (res) => ({ res, data: res.ok ? await res.json() : null })
          });
          if (!res.ok || tokenRef.current !== syncToken || dataAccessGenerationRef.current !== syncAccessGeneration) return false;
          if (!validatePayload(data) || tokenRef.current !== syncToken || dataAccessGenerationRef.current !== syncAccessGeneration) return false;
          setter(data);
          return true;
        } catch {
          return false;
        }
      };

      try {
        const dataRequests = [];
        const loadRoleScopedData = (allowedRoles, route, setter) => {
          if (hasRole(allowedRoles)) dataRequests.push(safeFetch(route, setter));
          else setter([]);
        };

        loadRoleScopedData(TICKET_VIEW_ROLES, '/api/tickets', setTickets);
        loadRoleScopedData(WORK_ORDER_VIEW_ROLES, '/api/tickets/work-orders/list', setWorkOrders);
        loadRoleScopedData(DAILY_TEAM_VIEW_ROLES, '/api/teams/daily', setTeams);
        loadRoleScopedData(ERP_OPERATIONAL_READ_ROLES, '/api/inventory', setInventory);
        loadRoleScopedData(ERP_OPERATIONAL_READ_ROLES, '/api/inventory/requisitions', setRequisitions);

        if (hasRole(STAFF_LOOKUP_ROLES)) {
          dataRequests.push(safeFetch('/api/auth/staff', setStaff));
        } else {
          setStaff([]);
        }

        if (hasRole(SALES_PIPELINE_VIEW_ROLES)) {
          dataRequests.push(safeFetch('/api/sales/pipeline', setSales));
          setSalesSummary(null);
        } else {
          setSales([]);
          setSalesSummary(null);
          if (hasRole(EXECUTIVE_SUMMARY_ROLES)) {
            dataRequests.push(safeFetch('/api/sales/summary', setSalesSummary, isRecordPayload));
          }
        }

        if (hasRole(DEPLOYMENT_VIEW_ROLES)) {
          dataRequests.push(safeFetch('/api/deployments', setDeployments));
          setDeploymentSummary(null);
        } else {
          setDeployments([]);
          setDeploymentSummary(null);
          if (hasRole(EXECUTIVE_SUMMARY_ROLES)) {
            dataRequests.push(safeFetch('/api/deployments/summary', setDeploymentSummary, isRecordPayload));
          }
        }

        if (hasRole(CUSTOMER_LOOKUP_ROLES)) {
          dataRequests.push(safeFetch('/api/crm/customers', setCustomers));
          setCustomerSummary(null);
        } else {
          setCustomers([]);
          setCustomerSummary(null);
          if (hasRole(['Sales', 'HR'])) {
            dataRequests.push(safeFetch('/api/crm/summary', setCustomerSummary, isRecordPayload));
          }
        }

        if (hasRole(LEDGER_VIEW_ROLES)) {
          dataRequests.push(safeFetch('/api/accounting/ledger', setLedger));
          setRevenueSummary(null);
        } else {
          setLedger([]);
          setRevenueSummary(null);
          if (hasRole(['Sales', 'HR'])) {
            dataRequests.push(safeFetch('/api/accounting/summary', setRevenueSummary, isRecordPayload));
          }
        }

        const requestResults = await Promise.all(dataRequests);
        if (tokenRef.current === syncToken && dataAccessGenerationRef.current === syncAccessGeneration) {
          const failedRequests = requestResults.filter((succeeded) => !succeeded).length;
          setDataSync((current) => ({
            status: failedRequests === 0
              ? 'ready'
              : failedRequests === requestResults.length
                ? 'error'
                : 'partial',
            failedRequests,
            lastSyncedAt: failedRequests === 0 ? Date.now() : current.lastSyncedAt
          }));
          setLoading(false);
        }
      } finally {
        isSyncing.current = false;
      }
    });
    refreshQueueRef.current = syncPromise;

    try {
      await syncPromise;
    } finally {
      if (refreshQueueRef.current === syncPromise) refreshQueueRef.current = null;
    }
  }, [authFetch, hasRole]);

  useEffect(() => {
    refreshSystemDataRef.current = refreshSystemData;
    logoutRef.current = logout;
  }, [refreshSystemData, logout]);

  useEffect(() => {
    if (!token) {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
      return undefined;
    }

    const getLatestActivity = () => {
      const stored = Number(localStorage.getItem(SESSION_ACTIVITY_STORAGE_KEY));
      const local = Number.isFinite(stored) && stored > 0 ? stored : 0;
      return Math.max(lastActivityRef.current || 0, local);
    };

    const checkIdleTimeout = () => {
      const lastActivityAt = getLatestActivity();
      lastActivityRef.current = lastActivityAt;
      if (isSessionIdle(lastActivityAt)) {
        logout();
        return;
      }

      idleTimerRef.current = window.setTimeout(
        checkIdleTimeout,
        getSessionTimeRemaining(lastActivityAt) + 25
      );
    };

    const scheduleIdleCheck = () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      checkIdleTimeout();
    };

    const syncActivityWithServer = (now) => {
      if (activitySyncInFlightRef.current || now - lastServerActivitySyncAtRef.current < SESSION_ACTIVITY_SYNC_INTERVAL_MS) return;
      const activityToken = tokenRef.current;
      if (!activityToken) return;

      activitySyncInFlightRef.current = true;
      void fetchWithTimeout(apiUrl('/api/auth/activity'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${activityToken}` }
      }).then((response) => {
        if (response.status === 401 && tokenRef.current === activityToken) {
          logout();
        } else if (response.ok) {
          lastServerActivitySyncAtRef.current = now;
        }
      }).catch(() => {}).finally(() => {
        activitySyncInFlightRef.current = false;
      });
    };

    const recordUserActivity = () => {
      const now = Date.now();
      lastActivityRef.current = now;

      if (now - lastLocalActivityWriteAtRef.current >= LOCAL_ACTIVITY_WRITE_INTERVAL_MS) {
        localStorage.setItem(SESSION_ACTIVITY_STORAGE_KEY, String(now));
        lastLocalActivityWriteAtRef.current = now;
      }

      if (now - lastIdleCheckScheduledAtRef.current >= IDLE_CHECK_RESCHEDULE_INTERVAL_MS) {
        lastIdleCheckScheduledAtRef.current = now;
        scheduleIdleCheck();
      }
      syncActivityWithServer(now);
    };

    const handleStorageChange = (event) => {
      if (event.key === null) {
        if (!localStorage.getItem('token')) logout();
        return;
      }
      if (event.key === SESSION_ACTIVITY_STORAGE_KEY && event.newValue) {
        const activityAt = Number(event.newValue);
        if (Number.isFinite(activityAt)) {
          lastActivityRef.current = Math.max(lastActivityRef.current || 0, activityAt);
          scheduleIdleCheck();
        }
        return;
      }

      if (event.key === 'token') {
        // Storage events can be delivered after a later sign-in or sign-out.
        // Never let an obsolete event clear or replace the current session.
        if (localStorage.getItem('token') !== event.newValue) return;
        if (!event.newValue) {
          logout();
          return;
        }
        if (event.newValue !== tokenRef.current) {
          dataAccessGenerationRef.current += 1;
          clearCachedData();
          setDataSync({ status: 'syncing', failedRequests: 0, lastSyncedAt: null });
          tokenRef.current = event.newValue;
          setToken(event.newValue);
          const activityAt = Number(localStorage.getItem(SESSION_ACTIVITY_STORAGE_KEY));
          if (Number.isFinite(activityAt)) {
            lastActivityRef.current = activityAt;
            lastLocalActivityWriteAtRef.current = activityAt;
            lastServerActivitySyncAtRef.current = activityAt;
          }
          try {
            const nextUser = normalizeUserData(localStorage.getItem('user'));
            if (!nextUser) throw new Error('missing user');
            setUser(nextUser);
          } catch {
            logout();
            return;
          }
        }
        return;
      }

      if (event.key === 'user' && event.newValue && tokenRef.current) {
        if (localStorage.getItem('user') !== event.newValue || localStorage.getItem('token') !== tokenRef.current) return;
        try {
          const nextUser = normalizeUserData(event.newValue);
          if (!nextUser) throw new Error('missing user');
          const nextAccessKey = `${tokenRef.current}:${nextUser.roles.slice().sort().join(',')}`;
          if (nextAccessKey !== lastDataAccessKeyRef.current) {
            dataAccessGenerationRef.current += 1;
            clearCachedData();
          }
          setUser(nextUser);
        } catch {
          logout();
        }
      }
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) scheduleIdleCheck();
    };

    const activityEvents = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart', 'click', 'input'];
    for (const eventName of activityEvents) {
      document.addEventListener(eventName, recordUserActivity, { capture: true, passive: true });
    }
    window.addEventListener('storage', handleStorageChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    scheduleIdleCheck();

    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
      for (const eventName of activityEvents) {
        document.removeEventListener(eventName, recordUserActivity, true);
      }
      window.removeEventListener('storage', handleStorageChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [token, logout, clearCachedData]);

  useEffect(() => {
    if (!token) {
      lastDataAccessKeyRef.current = '';
      setLoading(false);
      return;
    }

    const accessKey = `${token}:${(Array.isArray(user?.roles) ? user.roles : []).slice().sort().join(',')}`;
    if (lastDataAccessKeyRef.current !== accessKey) {
      lastDataAccessKeyRef.current = accessKey;
      clearCachedData();
      void refreshSessionAccessRef.current?.().catch(() => {});
      void refreshSystemData().catch(() => {});
    }
  }, [token, user, refreshSystemData, clearCachedData]);

  useEffect(() => {
    if (!token) {
      setRealtimeStatus('disconnected');
      const staleSocket = socketRef.current;
      socketRef.current = null;
      staleSocket?.disconnect();
      return undefined;
    }

    const socket = io(SOCKET_ENDPOINT, {
      withCredentials: true,
      auth: { token }
    });
    socketRef.current = socket;
    setRealtimeStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'connecting');
    let needsRefreshAfterReconnect = false;

    const handleConnect = () => {
      if (socketRef.current !== socket) return;
      setRealtimeStatus('connected');
      if (needsRefreshAfterReconnect) {
        needsRefreshAfterReconnect = false;
        void refreshSystemDataRef.current?.().catch(() => {});
      }
    };
    const handleDisconnect = () => {
      if (socketRef.current !== socket) return;
      needsRefreshAfterReconnect = true;
      setRealtimeStatus(!tokenRef.current
        ? 'disconnected'
        : typeof navigator !== 'undefined' && navigator.onLine === false
          ? 'offline'
          : 'reconnecting');
    };
    const handleConnectError = (error) => {
      if (socketRef.current !== socket) return;
      if (error?.data?.code === 'AUTH_REQUIRED') {
        logoutRef.current?.();
        return;
      }
      needsRefreshAfterReconnect = true;
      setRealtimeStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting');
    };
    const handleDataChanged = () => {
      void refreshSessionAccessRef.current?.().catch(() => {});
      void refreshSystemDataRef.current?.().catch(() => {});
    };
    const handleSessionRevoked = () => {
      logoutRef.current?.();
    };
    const handleBrowserOnline = () => {
      if (socketRef.current !== socket) return;
      setRealtimeStatus('connecting');
      if (!socket.connected) socket.connect();
    };
    const handleBrowserOffline = () => {
      if (socketRef.current === socket) setRealtimeStatus('offline');
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('erp-data-changed', handleDataChanged);
    socket.on('session-revoked', handleSessionRevoked);
    window.addEventListener('online', handleBrowserOnline);
    window.addEventListener('offline', handleBrowserOffline);

    // Keep the dashboard usable if live updates are blocked by a network or
    // proxy. Normal connected clients continue to rely on pushed changes.
    const fallbackRefreshTimer = window.setInterval(() => {
      if (socket.connected || (typeof navigator !== 'undefined' && navigator.onLine === false)
        || document.visibilityState === 'hidden') return;
      void refreshSystemDataRef.current?.().catch(() => {});
    }, 90_000);

    return () => {
      window.clearInterval(fallbackRefreshTimer);
      window.removeEventListener('online', handleBrowserOnline);
      window.removeEventListener('offline', handleBrowserOffline);
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('erp-data-changed', handleDataChanged);
      socket.off('session-revoked', handleSessionRevoked);
      if (socketRef.current === socket) socketRef.current = null;
      socket.disconnect();
    };
  }, [token]);

  return (
    <AppContext.Provider value={{
      token, user, staff, customers, customerSummary, sales, salesSummary, deployments, deploymentSummary, tickets, teams,
      workOrders, inventory, ledger, revenueSummary, requisitions, loading, dataSync, realtimeStatus,
      authFetch, refreshSystemData, refreshSessionAccess, login, logout, hasRole, hasAssignedRole,
      pageGrants
    }}>
      {children}
    </AppContext.Provider>
  );
}
