/**
 * App
 *
 * Client entry point and cross-cutting wiring.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { lazy, Suspense, useContext } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AppProvider, AppContext } from './context/AppContext';
import MainLayout from './components/layout/MainLayout';
import RoleProtectedRoute from './components/layout/RoleProtectedRoute';
import RoleWorkspaceRoute from './components/layout/RoleWorkspaceRoute.jsx';
import AppErrorBoundary from './components/layout/AppErrorBoundary.jsx';
import { FeedbackProvider } from './components/feedback/FeedbackProvider.jsx';

// Load each module only when its route is opened to keep the initial bundle small.
const Login = lazy(() => import('./pages/Login.jsx'));
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const Notifications = lazy(() => import('./pages/Notifications.jsx'));
const Sales = lazy(() => import('./pages/Sales.jsx'));
const Deployments = lazy(() => import('./pages/Deployments.jsx'));
const Customers = lazy(() => import('./pages/Customers.jsx'));
const CustomerService = lazy(() => import('./pages/CustomerService.jsx'));
const NOC = lazy(() => import('./pages/NOC.jsx'));
const Fiber = lazy(() => import('./pages/Fiber.jsx'));
const WorkOrders = lazy(() => import('./pages/WorkOrders.jsx'));
const FiberKpi = lazy(() => import('./pages/FiberKpi.jsx'));
const FieldOperations = lazy(() => import('./pages/FieldOperations.jsx'));
const Inventory = lazy(() => import('./pages/Inventory.jsx'));
const Requisitions = lazy(() => import('./pages/Requisitions.jsx'));
const Accounting = lazy(() => import('./pages/Accounting.jsx'));
const HR = lazy(() => import('./pages/HR.jsx'));
const ServiceLevels = lazy(() => import('./pages/ServiceLevels.jsx'));
const Management = lazy(() => import('./pages/Management.jsx'));
const Admin = lazy(() => import('./pages/Admin.jsx'));
const Profile = lazy(() => import('./pages/Profile.jsx'));
const RoleWorkspace = lazy(() => import('./pages/RoleWorkspace.jsx'));

const PageLoading = () => (
  <div role="status" aria-live="polite" className="flex min-h-[45vh] flex-col items-center justify-center gap-4 text-sm text-slate-600">
    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white shadow-md ring-1 ring-slate-200">
      <img src="/voix-logo.png" alt="" className="h-8 w-8 object-contain" />
    </span>
    <span className="h-6 w-6 animate-spin rounded-full border-[3px] border-voix-600 border-t-transparent" />
    <span className="font-semibold">Preparing your workspace…</span>
  </div>
);

const ProtectedRoute = ({ children }) => {
  const { user, token, loading } = useContext(AppContext);

  if (loading) return <PageLoading />;

  return (user && token) ? children : <Navigate to="/login" replace />;
};

const PublicRoute = ({ children }) => {
  const { user, token, loading } = useContext(AppContext);

  if (loading) return <PageLoading />;
  return (!user || !token) ? children : <Navigate to="/" replace />;
};

export default function App() {
  return (
    <FeedbackProvider>
      <AppErrorBoundary>
        <AppProvider>
          <Router>
            <Suspense fallback={<PageLoading />}>
              <Routes>
                <Route path="/login" element={<PublicRoute><Login /></PublicRoute>} />

                <Route path="/" element={<ProtectedRoute><MainLayout /></ProtectedRoute>}>
                  <Route index element={<Dashboard />} />
                  <Route path="notifications" element={<RoleProtectedRoute modulePath="/notifications"><Notifications /></RoleProtectedRoute>} />
                  <Route path="roles/:slug" element={<RoleWorkspaceRoute><RoleWorkspace /></RoleWorkspaceRoute>} />
                  <Route path="sales" element={<RoleProtectedRoute modulePath="/sales"><Sales /></RoleProtectedRoute>} />
                  <Route path="deployments" element={<RoleProtectedRoute modulePath="/deployments"><Deployments /></RoleProtectedRoute>} />
                  <Route path="customers" element={<RoleProtectedRoute modulePath="/customers"><Customers /></RoleProtectedRoute>} />
                  <Route path="cs" element={<RoleProtectedRoute modulePath="/cs"><CustomerService /></RoleProtectedRoute>} />
                  <Route path="noc" element={<RoleProtectedRoute modulePath="/noc"><NOC /></RoleProtectedRoute>} />
                  <Route path="fiber" element={<RoleProtectedRoute modulePath="/fiber"><Fiber /></RoleProtectedRoute>} />
                  <Route path="work-orders" element={<RoleProtectedRoute modulePath="/work-orders"><WorkOrders /></RoleProtectedRoute>} />
                  <Route path="fiber-kpi" element={<RoleProtectedRoute modulePath="/fiber-kpi"><FiberKpi /></RoleProtectedRoute>} />
                  <Route path="field-ops" element={<RoleProtectedRoute modulePath="/field-ops"><FieldOperations /></RoleProtectedRoute>} />
                  <Route path="inventory" element={<RoleProtectedRoute modulePath="/inventory"><Inventory /></RoleProtectedRoute>} />
                  <Route path="requisitions" element={<RoleProtectedRoute modulePath="/requisitions"><Requisitions /></RoleProtectedRoute>} />
                  <Route path="accounting" element={<RoleProtectedRoute modulePath="/accounting"><Accounting /></RoleProtectedRoute>} />
                  <Route path="sla" element={<RoleProtectedRoute modulePath="/sla"><ServiceLevels /></RoleProtectedRoute>} />
                  <Route path="hr" element={<RoleProtectedRoute modulePath="/hr"><HR /></RoleProtectedRoute>} />
                  <Route path="management" element={<RoleProtectedRoute modulePath="/management"><Management /></RoleProtectedRoute>} />
                  <Route path="admin" element={<RoleProtectedRoute modulePath="/admin"><Admin /></RoleProtectedRoute>} />
                  <Route path="profile" element={<RoleProtectedRoute modulePath="/profile"><Profile /></RoleProtectedRoute>} />
                </Route>

                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </Router>
        </AppProvider>
      </AppErrorBoundary>
    </FeedbackProvider>
  );
}
