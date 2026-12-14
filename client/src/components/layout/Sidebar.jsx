/**
 * Sidebar
 *
 * The application shell: navigation, header widgets and page chrome shared by every route.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Bell,
  FileSignature,
  Headset,
  PackageSearch,
  Server,
  TrendingUp,
  UserCircle,
  Users,
  Wrench,
  X,
  ClipboardList,
  Gauge,
  Timer
} from 'lucide-react';
import { AppContext } from '../../context/AppContext';
import { MODULE_NAV_ITEMS, hasModuleAccess } from '../../utils/moduleAccess.js';

const NAV_ICONS = {
  '/': BarChart3,
  '/notifications': Bell,
  '/sales': TrendingUp,
  '/deployments': Server,
  '/customers': Users,
  '/cs': Headset,
  '/noc': Activity,
  '/fiber': Server,
  '/work-orders': Wrench,
  '/fiber-kpi': Gauge,
  '/field-ops': ClipboardList,
  '/inventory': PackageSearch,
  '/requisitions': FileSignature,
  '/accounting': BarChart3,
  '/sla': Timer,
  '/hr': Users,
  '/management': BarChart3,
  '/admin': Server
};

export default function Sidebar({ isMobileMenuOpen, setIsMobileMenuOpen, closeButtonRef }) {
  const location = useLocation();
  const { user, pageGrants } = useContext(AppContext);
  const allowedLinks = MODULE_NAV_ITEMS.filter((item) => hasModuleAccess(user?.roles, item.path, pageGrants, user?.id));
  const closeMobileMenu = () => setIsMobileMenuOpen?.(false);
  const displayName = user?.fullname || user?.username || 'Voix user';
  const primaryRole = (user?.roles || [])[0] || 'Workspace member';

  return (
    <aside
      id="primary-navigation"
      aria-label="Application navigation"
      className={`app-sidebar fixed inset-y-0 left-0 z-50 flex h-screen w-[min(18rem,88vw)] shrink-0 flex-col border-r border-slate-800/80 bg-slate-950 text-slate-100 shadow-2xl transition-[transform,visibility] duration-300 ease-out md:static md:visible md:w-64 md:shadow-none ${isMobileMenuOpen ? 'visible translate-x-0' : 'invisible -translate-x-full md:translate-x-0'}`}
    >
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-white/10 px-5">
        <Link to="/" onClick={closeMobileMenu} className="group flex min-w-0 items-center gap-3 rounded-lg focus-visible:outline-white">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-voix-600 p-1 shadow-md shadow-voix-600/25 transition duration-200 group-hover:rotate-[-4deg] group-hover:bg-voix-500">
            <img src="/voix-logo.png" alt="" className="h-full w-full object-contain" />
          </div>
          <span className="truncate text-base font-extrabold tracking-wide text-white">
            Voix <span className="text-voix-400">ERP</span>
          </span>
        </Link>
        <button
          ref={closeButtonRef}
          type="button"
          aria-label="Close navigation menu"
          onClick={closeMobileMenu}
          className="rounded-lg p-2 text-slate-400 transition hover:bg-white/10 hover:text-white focus-visible:outline-white md:hidden"
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </div>

      <nav aria-label="Primary navigation" className="custom-scrollbar flex-1 overflow-y-auto px-3 py-5">
        <p className="mb-3 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Workspace</p>
        <div className="space-y-1">
          {allowedLinks.map((item) => {
            const isActive = location.pathname === item.path;
            const Icon = NAV_ICONS[item.path] || Activity;
            return (
              <Link
                key={item.name}
                to={item.path}
                onClick={closeMobileMenu}
                aria-current={isActive ? 'page' : undefined}
                className={`group relative flex min-h-10 items-center gap-3 rounded-xl border px-3 py-2.5 text-sm font-semibold transition duration-200 ${
                  isActive
                    ? 'border-voix-400/15 bg-voix-500/15 text-white shadow-inner shadow-white/[0.02]'
                    : 'border-transparent text-slate-400 hover:border-white/5 hover:bg-white/[0.06] hover:text-slate-100'
                }`}
              >
                {isActive && <span aria-hidden="true" className="absolute bottom-2 left-0 top-2 w-0.5 rounded-r bg-voix-400" />}
                <Icon aria-hidden="true" className={`h-[17px] w-[17px] shrink-0 transition-colors ${isActive ? 'text-voix-300' : 'text-slate-500 group-hover:text-slate-300'}`} />
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {isActive && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-voix-400 shadow-[0_0_10px_rgba(217,92,39,0.8)]" />}
              </Link>
            );
          })}
        </div>
      </nav>

      <div className="shrink-0 border-t border-white/10 p-3">
        <Link
          to="/profile"
          onClick={closeMobileMenu}
          className="group flex items-center gap-3 rounded-xl p-2.5 transition hover:bg-white/[0.06] focus-visible:outline-white"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-slate-800 text-xs font-extrabold uppercase text-slate-200">
            {(displayName.trim().charAt(0) || 'V').toUpperCase()}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-bold text-slate-100">{displayName}</span>
            <span className="mt-0.5 block truncate text-[10px] font-semibold uppercase tracking-wider text-slate-500">{primaryRole}</span>
          </span>
          <UserCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500 transition group-hover:text-slate-300" />
        </Link>
        <div className="px-3 pb-1 pt-2 text-[10px] font-medium tracking-wide text-slate-600">VOIX NETWORKS · ERP 2.1</div>
      </div>
    </aside>
  );
}
