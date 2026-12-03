import React, { lazy, Suspense, useContext } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AppProvider, AppContext } from './context/AppContext';
import MainLayout from './components/layout/MainLayout';

// Load each module only when its route is opened to keep the initial bundle small.
const Login = lazy(() => import('./pages/Login.jsx'));
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const Sales = lazy(() => import('./pages/Sales.jsx'));
const Deployments = lazy(() => import('./pages/Deployments.jsx'));
const Customers = lazy(() => import('./pages/Customers.jsx'));
const CustomerService = lazy(() => import('./pages/CustomerService.jsx'));
const NOC = lazy(() => import('./pages/NOC.jsx'));
const Fiber = lazy(() => import('./pages/Fiber.jsx'));
const WorkOrders = lazy(() => import('./pages/WorkOrders.jsx'));
const Inventory = lazy(() => import('./pages/Inventory.jsx'));
const Requisitions = lazy(() => import('./pages/Requisitions.jsx'));
const Accounting = lazy(() => import('./pages/Accounting.jsx'));
const HR = lazy(() => import('./pages/HR.jsx'));
const Management = lazy(() => import('./pages/Management.jsx'));
const Admin = lazy(() => import('./pages/Admin.jsx'));
const Profile = lazy(() => import('./pages/Profile.jsx'));

const PageLoading = () => (
  <div role="status" aria-live="polite" className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-sm text-slate-600">
    <div className="h-7 w-7 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
    <span className="font-semibold">Loading module…</span>
  </div>
);

const ProtectedRoute = ({ children }) => {
  const { user, token, loading } = useContext(AppContext);

  if (loading) {
    return (
      <div role="status" aria-live="polite" className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-950 font-sans text-sm text-slate-300">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
        <span className="text-xs font-bold uppercase tracking-widest text-emerald-500">Initializing Core Engine…</span>
      </div>
    );
  }

  return (user && token) ? children : <Navigate to="/login" replace />;
};

const PublicRoute = ({ children }) => {
  const { user, token, loading } = useContext(AppContext);

  if (loading) return <PageLoading />;
  return (!user || !token) ? children : <Navigate to="/" replace />;
};

export default function App() {
  return (
    <AppProvider>
      <Router>
        <Suspense fallback={<PageLoading />}>
          <Routes>
            <Route path="/login" element={<PublicRoute><Login /></PublicRoute>} />

            <Route path="/" element={<ProtectedRoute><MainLayout /></ProtectedRoute>}>
              <Route index element={<Dashboard />} />
              <Route path="sales" element={<Sales />} />
              <Route path="deployments" element={<Deployments />} />
              <Route path="customers" element={<Customers />} />
              <Route path="cs" element={<CustomerService />} />
              <Route path="noc" element={<NOC />} />
              <Route path="fiber" element={<Fiber />} />
              <Route path="work-orders" element={<WorkOrders />} />
              <Route path="inventory" element={<Inventory />} />
              <Route path="requisitions" element={<Requisitions />} />
              <Route path="accounting" element={<Accounting />} />
              <Route path="hr" element={<HR />} />
              <Route path="management" element={<Management />} />
              <Route path="admin" element={<Admin />} />
              <Route path="profile" element={<Profile />} />
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </Router>
    </AppProvider>
  );
}
