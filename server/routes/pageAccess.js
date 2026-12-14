/**
 * page Access
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keeps behaviour changes covered by server/routes/pageAccess.integration.test.js;
 * the README describes how the client, server and shared modules fit together.
 *
 * Grants are additive (shared/moduleAccess.js explains why), so this API only
 * ever creates and deletes rows. Deleting a row returns a page to the audience
 * its role gives it, which is why "remove" can never lock a desk out of its own
 * workspace.
 */
import express from 'express';
import { authenticateToken, requireRoles } from './auth.js';
import { writeAuditLog } from '../services/auditLog.js';
import {
  CAN_MANAGE_PAGE_ACCESS,
  addPageGrant,
  findUser,
  listPageGrants,
  removePageGrant,
  validateGrantInput,
  visibleRoleNames
} from '../services/pageAccess.js';

const router = express.Router();

router.get('/', authenticateToken, requireRoles(CAN_MANAGE_PAGE_ACCESS), (_req, res) => {
  res.json(listPageGrants());
});

router.post('/', authenticateToken, requireRoles(CAN_MANAGE_PAGE_ACCESS), (req, res) => {
  const input = validateGrantInput(req.body || {});
  if (input.error) return res.status(400).json({ message: input.error });

  // A grant to a role nobody holds would look like it works and quietly do
  // nothing, which is worse than a rejection the administrator can read.
  if (input.subjectType === 'role' && !visibleRoleNames().includes(input.subject)) {
    return res.status(400).json({ message: `No active staff member holds the ${input.subject} role.` });
  }
  if (input.subjectType === 'user') {
    const user = findUser(input.subject);
    if (!user) return res.status(404).json({ message: 'That staff account no longer exists.' });
    if (!user.is_active) return res.status(400).json({ message: 'That staff account is deactivated.' });
  }

  const result = addPageGrant({ ...input, grantedBy: req.user?.id || null });
  if (!result.created) {
    return res.status(409).json({
      message: 'That page is already shared with them.',
      grant: { id: result.id, ...input }
    });
  }

  writeAuditLog({
    actorUserId: req.user?.id || null,
    actorLabel: req.user?.fullname || req.user?.username || 'Administrator',
    entityType: 'page_access_grant',
    entityId: result.id,
    action: 'page_access.granted',
    newValue: { ...input, grantedBy: req.user?.id || null }
  });

  req.io?.emit('erp-data-changed');
  return res.status(201).json({ message: 'Page access granted.', grant: { id: result.id, ...input } });
});

router.delete('/:id', authenticateToken, requireRoles(CAN_MANAGE_PAGE_ACCESS), (req, res) => {
  const removed = removePageGrant(req.params.id);
  if (!removed) return res.status(404).json({ message: 'That grant no longer exists.' });

  writeAuditLog({
    actorUserId: req.user?.id || null,
    actorLabel: req.user?.fullname || req.user?.username || 'Administrator',
    entityType: 'page_access_grant',
    entityId: removed.id,
    action: 'page_access.revoked',
    oldValue: removed
  });

  req.io?.emit('erp-data-changed');
  return res.json({ message: 'Page returned to its default access.', removed });
});

export default router;
