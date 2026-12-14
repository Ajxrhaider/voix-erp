/**
 * page Access
 *
 * Server-side service used by more than one route module.
 *
 * Keeps behaviour changes covered by server/services/pageAccess.test.js; the
 * README describes how the client, server and shared modules fit together.
 *
 * Page grants are the editable half of the permission model. The default
 * audience for every page lives in shared/moduleAccess.js (`MODULE_ACCESS_ROLES`)
 * and is code, not data: it is what the seeded roles mean. A grant adds one
 * page to one role, or to one account, on top of that default.
 */
import db, { generateId } from '../db.js';
import { hasModuleAccess, isGrantablePage } from '../../shared/moduleAccess.js';
import { shareablePagePaths } from '../../shared/pageApiMap.js';

/** Everyone who may change grants. Kept here so the route and the guard agree. */
export const CAN_MANAGE_PAGE_ACCESS = ['Admin', 'Management', 'GM', 'Dev'];

/** Role names that actually exist in the directory. */
export function visibleRoleNames() {
  const rows = db.prepare('SELECT roles FROM users WHERE is_active = 1').all();
  const roles = new Set();
  for (const row of rows) {
    let parsed = [];
    try {
      parsed = JSON.parse(row.roles || '[]');
    } catch {
      parsed = [];
    }
    if (!Array.isArray(parsed)) continue;
    for (const role of parsed) {
      if (typeof role === 'string' && role.trim()) roles.add(role.trim());
    }
  }
  return [...roles].sort();
}

/**
 * Every grant, plus the role names that exist.
 *
 * Roles come from the users table rather than the hardcoded vocabulary on
 * purpose: an administrator should see the desks their company really has, and
 * an empty role list should mean "nobody has been hired yet", not an error.
 */
export function listPageGrants() {
  const rows = db.prepare(`
    SELECT id, subject_type, subject, page, granted_by, created_at
    FROM page_access_grants
    ORDER BY page ASC, subject_type ASC, subject ASC
  `).all();
  return {
    grants: rows.map((row) => ({
      id: row.id,
      subjectType: row.subject_type,
      subject: row.subject,
      page: row.page,
      grantedBy: row.granted_by || null,
      createdAt: row.created_at
    })),
    roles: visibleRoleNames(),
    // Only pages something actually backs. Offering a share for a page whose
    // data would never load produces an empty screen that looks like data loss.
    pages: shareablePagePaths().filter((page) => isGrantablePage(page))
  };
}

/** Grants in the shape `hasModuleAccess` expects. */
export function loadPageGrants() {
  return db.prepare('SELECT subject_type, subject, page FROM page_access_grants').all()
    .map((row) => ({ subject_type: row.subject_type, subject: row.subject, page: row.page }));
}

/**
 * Does this person reach this page? `claims` is the JWT payload (or an
 * equivalent object). Routes must ask this question rather than re-deriving the
 * answer, so the API and the browser guard cannot drift apart.
 */
export function userCanOpenPage(claims, page) {
  return hasModuleAccess(claims?.roles, page, loadPageGrants(), claims?.id);
}

export function validateGrantInput({ subjectType, subject, page } = {}) {
  if (subjectType !== 'role' && subjectType !== 'user') {
    return { error: 'Choose whether the page is shared with a role or with one person.' };
  }
  if (typeof subject !== 'string' || !subject.trim()) {
    return { error: subjectType === 'role' ? 'Choose a role.' : 'Choose a person.' };
  }
  if (typeof page !== 'string' || !isGrantablePage(page)) {
    return { error: 'That page cannot be shared — the dashboard, notifications and My account are open to everybody.' };
  }
  if (!shareablePagePaths().includes(page)) {
    return { error: 'That page has no shareable data yet, so sharing it would open an empty screen.' };
  }
  return { subjectType, subject: subject.trim(), page };
}

/** Grants a page, or reports the grant that already exists. Idempotent. */
export function addPageGrant({ subjectType, subject, page, grantedBy }) {
  const existing = db.prepare(`
    SELECT id, created_at FROM page_access_grants
    WHERE subject_type = ? AND subject = ? AND page = ?
  `).get(subjectType, subject, page);
  if (existing) return { id: existing.id, created: false, createdAt: existing.created_at };

  const id = generateId('page_access_grant', 'PAG');
  db.prepare(`
    INSERT INTO page_access_grants (id, subject_type, subject, page, granted_by)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, subjectType, subject, page, grantedBy || null);
  return { id, created: true };
}

export function removePageGrant(id) {
  const existing = db.prepare(`
    SELECT id, subject_type, subject, page FROM page_access_grants WHERE id = ?
  `).get(id);
  if (!existing) return null;
  db.prepare('DELETE FROM page_access_grants WHERE id = ?').run(id);
  return {
    id: existing.id,
    subjectType: existing.subject_type,
    subject: existing.subject,
    page: existing.page
  };
}

export function findUser(userId) {
  return db.prepare('SELECT id, fullname, username, roles, is_active FROM users WHERE id = ?').get(userId) || null;
}
