/**
 * Role Workspace
 *
 * Top-level routed page rendered inside the authenticated shell.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import React, { useContext, useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, BriefcaseBusiness, Building2, CheckCircle2, ClipboardList, Layers3, RefreshCw, Users } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { AppContext } from '../context/AppContext.jsx';
import { hasModuleAccess, normalizeRoles } from '../utils/moduleAccess.js';
import { getRoleWorkspaceBySlug } from '../../../shared/roleWorkspaces.js';
import { formatMoney } from '../utils/money.js';

function formatMetric(metric) {
  if (metric.available === false || metric.value === null) return 'Unavailable';
  const value = Number(metric.value || 0);
  // Shared formatter: `Intl`'s `style: 'currency'` renders the naira glyph,
  // which several installed fonts do not have, so the amount printed with no
  // currency at all. formatMoney uses the ISO code.
  if (metric.format === 'currency') return formatMoney(value, { maximumFractionDigits: 0 });
  return (Number.isFinite(value) ? value : 0).toLocaleString('en-NG');
}

function FunctionCard({ icon: Icon, title, description, detail }) {
  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-voix-50 text-voix-700">
        <Icon aria-hidden="true" className="h-5 w-5" />
      </span>
      <h2 className="mt-4 text-xs font-extrabold uppercase tracking-[0.13em] text-slate-500">{title}</h2>
      <p className="mt-2 text-sm font-bold leading-relaxed text-slate-900">{description}</p>
      {detail && <p className="mt-2 border-t border-slate-100 pt-2 text-xs leading-relaxed text-slate-500">{detail}</p>}
    </article>
  );
}

export default function RoleWorkspace() {
  const { slug = '' } = useParams();
  const { authFetch, user, pageGrants } = useContext(AppContext);
  const [responseData, setResponseData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const catalogWorkspace = getRoleWorkspaceBySlug(slug);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setResponseData(null);
    setLoading(true);
    setError('');

    const loadOverview = async () => {
      try {
        const response = await authFetch(`/api/workspace/roles/${encodeURIComponent(slug)}`, {
          signal: controller.signal
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message || 'The role overview could not be loaded.');
        if (active) setResponseData(body);
      } catch (loadError) {
        if (active && loadError?.name !== 'AbortError') {
          setError(loadError.message || 'The role overview could not be loaded.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadOverview();
    return () => {
      active = false;
      controller.abort();
    };
  }, [authFetch, slug, retry]);

  if (!catalogWorkspace) {
    return (
      <section className="mx-auto max-w-3xl rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-950" role="alert">
        <h1 className="text-lg font-extrabold">Role overview unavailable</h1>
        <p className="mt-2 text-sm">This role does not have a workspace guide yet.</p>
        <Link to="/" className="mt-4 inline-flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm font-bold text-slate-800 shadow-sm ring-1 ring-amber-200">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" /> Back to dashboard
        </Link>
      </section>
    );
  }

  const workspace = responseData?.workspace || catalogWorkspace;
  const userRoles = normalizeRoles(user?.roles);
  const tools = Array.isArray(responseData?.workspace?.tools)
    ? responseData.workspace.tools
    : catalogWorkspace.tools.filter((tool) => hasModuleAccess(userRoles, tool.path, pageGrants, user?.id));
  const metrics = Array.isArray(responseData?.metrics) ? responseData.metrics : [];
  const actualDepartment = responseData?.actualDepartment || user?.department || 'Not assigned';
  const generatedAt = responseData?.generatedAt ? new Date(responseData.generatedAt) : null;
  const generatedLabel = generatedAt && !Number.isNaN(generatedAt.getTime())
    ? generatedAt.toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit' })
    : '';

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6 pb-10">
      <Link to="/" className="inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm font-bold text-slate-600 transition hover:bg-white hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-voix-500">
        <ArrowLeft aria-hidden="true" className="h-4 w-4" /> Dashboard
      </Link>

      <section className="relative overflow-hidden rounded-[1.6rem] bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 p-5 text-white shadow-xl shadow-slate-900/10 sm:rounded-[1.8rem] sm:p-7 lg:p-8">
        <div className="relative z-10 flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
          <div className="max-w-3xl">
            <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.07] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-slate-300">
              <BriefcaseBusiness aria-hidden="true" className="h-3.5 w-3.5 text-voix-300" /> Role workspace · {workspace.role}
            </p>
            <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl lg:text-4xl">{workspace.title}</h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-300 sm:text-base">{workspace.mandate}</p>
          </div>
          <div className="shrink-0 rounded-xl border border-white/10 bg-white/[0.06] px-4 py-3 text-sm">
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Your assigned department</p>
            <p className="mt-1 font-bold text-white">{actualDepartment}</p>
          </div>
        </div>
      </section>

      {error && (
        <div role="alert" className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm font-semibold">{error} {responseData ? 'Showing the role guide while live metrics are unavailable.' : 'Live metrics are unavailable; retry to refresh.'}</p>
          <button
            type="button"
            onClick={() => setRetry((value) => value + 1)}
            className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100 focus-visible:ring-2 focus-visible:ring-amber-700"
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" /> Retry overview
          </button>
        </div>
      )}

      <section aria-label="Role, team, and department functions" className="grid gap-3 md:grid-cols-3">
        <FunctionCard icon={BriefcaseBusiness} title="Role function" description={workspace.roleFunction} detail={workspace.mandate} />
        <FunctionCard icon={Layers3} title="Team function" description={workspace.teamFunction} detail="Coordinate the day-to-day work and handoffs for this team." />
        <FunctionCard icon={Building2} title="Department function" description={workspace.departmentFunction} detail={`Your assigned department: ${actualDepartment}`} />
      </section>

      <section aria-labelledby="role-metrics-title" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2 px-1">
          <div>
            <h2 id="role-metrics-title" className="text-base font-extrabold tracking-tight text-slate-950">Operational overview</h2>
            <p className="mt-0.5 text-xs text-slate-500">Aggregated information for this role; underlying records remain protected by the relevant module permissions.</p>
          </div>
          <span className="text-[10px] font-semibold text-slate-400">
            {loading ? 'Refreshing…' : generatedLabel ? `Updated ${generatedLabel}` : 'Live summary'}
          </span>
        </div>
        {loading && metrics.length === 0 ? (
          <div role="status" className="rounded-2xl border border-slate-200 bg-white p-5 text-sm font-semibold text-slate-600">Loading your role overview…</div>
        ) : metrics.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {metrics.map((metric) => {
              const content = (
                <>
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-voix-50 text-voix-700">
                    <ClipboardList aria-hidden="true" className="h-4 w-4" />
                  </span>
                  <span className="mt-4 block text-[10px] font-extrabold uppercase tracking-[0.13em] text-slate-500">{metric.label}</span>
                  <span className="mt-1 block text-2xl font-black tracking-tight text-slate-950">{formatMetric(metric)}</span>
                  <span className="mt-1 block text-xs leading-relaxed text-slate-500">{metric.description}</span>
                </>
              );
              return metric.href ? (
                <Link key={metric.id} to={metric.href} className="group rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-voix-200 hover:shadow-md focus-visible:ring-2 focus-visible:ring-voix-500">
                  {content}
                  <span className="sr-only">Open {metric.label}</span>
                </Link>
              ) : (
                <article key={metric.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">{content}</article>
              );
            })}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-5 text-sm text-slate-600">No overview metrics are available for this role right now.</div>
        )}
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <section aria-labelledby="responsibilities-title" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><CheckCircle2 aria-hidden="true" className="h-4 w-4" /></span>
            <div>
              <h2 id="responsibilities-title" className="text-base font-extrabold text-slate-950">Role responsibilities</h2>
              <p className="mt-0.5 text-xs text-slate-500">Core functions and accountable outcomes</p>
            </div>
          </div>
          <ul className="mt-4 space-y-2.5">
            {workspace.responsibilities.map((item) => <li key={item} className="flex gap-2.5 text-sm leading-relaxed text-slate-700"><CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{item}</li>)}
          </ul>
        </section>

        <section aria-labelledby="workflow-title" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-700"><ClipboardList aria-hidden="true" className="h-4 w-4" /></span>
            <div>
              <h2 id="workflow-title" className="text-base font-extrabold text-slate-950">Suggested workflow</h2>
              <p className="mt-0.5 text-xs text-slate-500">A practical sequence for the team’s daily work</p>
            </div>
          </div>
          <ol className="mt-4 space-y-3">
            {workspace.workflow.map((item, index) => (
              <li key={item} className="flex gap-3 text-sm leading-relaxed text-slate-700">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[11px] font-extrabold text-slate-700">{index + 1}</span>
                {item}
              </li>
            ))}
          </ol>
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="deliverables-title" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <h2 id="deliverables-title" className="text-base font-extrabold text-slate-950">Expected outputs</h2>
          <p className="mt-1 text-xs text-slate-500">Records and outcomes this role is responsible for maintaining.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {workspace.deliverables.map((item) => <span key={item} className="rounded-full border border-emerald-100 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900">{item}</span>)}
          </div>
        </section>
        <section aria-labelledby="partners-title" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex items-center gap-2">
            <Users aria-hidden="true" className="h-4 w-4 text-voix-700" />
            <h2 id="partners-title" className="text-base font-extrabold text-slate-950">Team handoffs</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">Teams and partners this role commonly coordinates with.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {workspace.partners.map((partner) => <span key={partner} className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700">{partner}</span>)}
          </div>
        </section>
      </div>

      <section aria-labelledby="role-tools-title" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2 px-1">
          <div>
            <h2 id="role-tools-title" className="text-base font-extrabold tracking-tight text-slate-950">Role tools</h2>
            <p className="mt-0.5 text-xs text-slate-500">Open a tool to perform work. Each module and API enforces its own permission checks.</p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-slate-400"><Users aria-hidden="true" className="h-3.5 w-3.5" />Permission-aware</span>
        </div>
        {tools.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {tools.map((tool) => (
              <Link key={`${tool.path}-${tool.label}`} to={tool.path} className="group flex min-h-24 items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:-translate-y-0.5 hover:border-voix-200 hover:shadow-md focus-visible:ring-2 focus-visible:ring-voix-500">
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-slate-900">{tool.label}</span>
                  <span className="mt-1.5 block text-xs leading-relaxed text-slate-500">{tool.description}</span>
                </span>
                <ArrowUpRight aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-voix-700" />
              </Link>
            ))}
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-600">No tools are available for this role in your current permission scope.</p>
        )}
      </section>
    </div>
  );
}
