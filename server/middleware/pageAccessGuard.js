/**
 * page Access Guard
 *
 * Express middleware.
 *
 * Keeps behaviour changes covered by server/middleware/pageAccessGuard.test.js;
 * the README describes how the client, server and shared modules fit together.
 *
 * Why this exists: opening a page is a client-side route decision, but the page
 * is useless unless its data loads. If grants only changed the sidebar, a
 * granted Accounting tab would render and then fail every request — the feature
 * would look broken to exactly the person it was given to.
 *
 * The rule this enforces is deliberately narrow:
 *
 *   a page grant lets you READ the page. It never lets you change money or
 *   state, because every write route keeps its own `requireRoles` list.
 *
 * So the guard only ever sets `req.pageGranted` for safe methods (GET/HEAD) and
 * `requireRoles` treats that flag as a reason to admit a read it would otherwise
 * refuse. A POST to /api/accounting/ledger still needs the Accounting role even
 * if Accounting has shared its page with you.
 */
import { userCanOpenPage } from '../services/pageAccess.js';
import { pageForApiPath } from '../../shared/pageApiMap.js';
import { hasGrantedPageAccess } from '../../shared/moduleAccess.js';
import { loadPageGrants } from '../services/pageAccess.js';

/**
 * Which page an API prefix backs. Order matters: the first matching prefix
 * wins, so the more specific entries come first.
 *
 * A prefix that is missing from this list simply cannot be reached through a
 * grant — that is the safe default, and it is why /api/auth and /api/admin are
 * absent: staff records and access control are not shareable pages.
 */


const SAFE_METHODS = new Set(['GET', 'HEAD']);



/**
 * The page a request is reading, if a share admits it — otherwise null.
 *
 * This is asked by `requireRoles` rather than by an app-level middleware: the
 * user is only known after `authenticateToken` has run, which happens inside
 * each router, so a middleware mounted earlier cannot answer the question and
 * would silently grant nothing. Asking it from `requireRoles` also means there
 * is exactly one place in the server that can say yes.
 *
 * Reads only. A write keeps its `requireRoles` list: sharing a page must never
 * become a way to post to the ledger or raise an invoice.
 */
export function readGrantForRequest(req) {
  if (!SAFE_METHODS.has(String(req?.method || '').toUpperCase())) return null;
  if (!req?.user) return null;
  const fullPath = String(req.originalUrl || req.url || '').split('?')[0];
  const page = pageForApiPath(fullPath.startsWith('/api/') ? fullPath.slice(4) : fullPath);
  if (!page) return null;
  // Grant-derived only. See hasGrantedPageAccess: the route's own role list is
  // allowed to be narrower than the page, and a blanket "they can open the page"
  // would overrule it.
  return hasGrantedPageAccess(req.user.roles, page, loadPageGrants(), req.user.id) ? page : null;
}

/**
 * Router-level helper for a module that owns a page but whose routes are gated
 * by several different role lists. Admitted, then `next()`.
 */
export function allowPageAccess(page, defaultRoles = []) {
  const defaults = new Set(defaultRoles);
  return (req, res, next) => {
    const roles = Array.isArray(req.user?.roles) ? req.user.roles : [];
    if (roles.some((role) => defaults.has(role))) return next();
    if (userCanOpenPage(req.user, page)) return next();
    return res.status(403).json({
      message: `This page has not been shared with your account. Ask an administrator for access to ${page}.`
    });
  };
}
