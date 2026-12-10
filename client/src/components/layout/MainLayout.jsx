/**
 * Main Layout
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Header from './Header';
import DataSyncNotice from './DataSyncNotice.jsx';
import ModuleOverview from './ModuleOverview.jsx';

export default function MainLayout() {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const location = useLocation();
  const menuTriggerRef = useRef(null);
  const menuCloseRef = useRef(null);
  const menuWasOpenRef = useRef(false);

  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!isMobileMenuOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setIsMobileMenuOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isMobileMenuOpen]);

  useEffect(() => {
    const isMobileViewport = window.matchMedia?.('(max-width: 767px)').matches ?? false;
    if (isMobileViewport && isMobileMenuOpen) menuCloseRef.current?.focus();
    else if (isMobileViewport && menuWasOpenRef.current) menuTriggerRef.current?.focus();
    menuWasOpenRef.current = isMobileMenuOpen;
  }, [isMobileMenuOpen]);

  return (
    <div className="app-shell flex min-h-screen w-full overflow-hidden bg-slate-50">
      <a href="#main-content" className="skip-link rounded-lg bg-slate-950 px-4 py-2 text-sm font-bold text-white shadow-lg">
        Skip to main content
      </a>

      {isMobileMenuOpen && (
        <button
          type="button"
          aria-label="Close navigation menu"
          onClick={() => setIsMobileMenuOpen(false)}
          className="fixed inset-0 z-40 bg-slate-950/55 backdrop-blur-[2px] md:hidden"
        />
      )}

      <Sidebar
        isMobileMenuOpen={isMobileMenuOpen}
        setIsMobileMenuOpen={setIsMobileMenuOpen}
        closeButtonRef={menuCloseRef}
      />

      <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <Header
          setIsMobileMenuOpen={setIsMobileMenuOpen}
          isMobileMenuOpen={isMobileMenuOpen}
          menuButtonRef={menuTriggerRef}
        />
        <DataSyncNotice />
        <main
          id="main-content"
          tabIndex={-1}
          className="app-main-canvas custom-scrollbar relative w-full flex-1 overflow-y-auto p-3 outline-none sm:p-4 md:p-6"
        >
          <div key={location.pathname} className="app-route-enter mx-auto w-full min-w-0">
            <ModuleOverview pathname={location.pathname} />
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
