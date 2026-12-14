/**
 * test Data Reset
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { emitSessionRevoked } from '../middleware/socketAuthentication.js';
import { isTestDataResetEnabled, resetTestDataPreservingUsers } from '../services/testDataReset.js';

const router = express.Router();
const RESET_CONFIRMATION = 'WIPE TEST DATA';
const CAN_RESET = ['Admin', 'Dev', 'Management', 'GM'];

router.get('/status', authenticateToken, requireRoles(CAN_RESET), (_req, res) => {
  const enabled = isTestDataResetEnabled();
  res.json({
    enabled,
    freshAdminResetEnabled: false,
    confirmationText: RESET_CONFIRMATION,
    message: enabled
      ? 'Test-data reset is enabled. It requires an authorized role, your current password and the exact confirmation phrase.'
      : 'Test-data reset is disabled on this server. Remove ENABLE_TEST_DATA_RESET=false (or APP_ENV=production) and restart the API to enable it.'
  });
});

router.post('/wipe', authenticateToken, requireRoles(CAN_RESET), (req, res) => {
  if (!isTestDataResetEnabled()) {
    return res.status(403).json({ message: 'Test-data reset is disabled for this environment.' });
  }

  // Trim and compare case-insensitively: the phrase is a deliberate act, not a
  // typing test. "wipe test data " from autocomplete or a phone keyboard used to
  // be refused with a message that looked like the press had failed.
  const confirmationText = String(req.body?.confirmationText || '').trim().toUpperCase();
  const currentPassword = String(req.body?.currentPassword || '');
  if (confirmationText !== RESET_CONFIRMATION) {
    return res.status(400).json({ message: `Type ${RESET_CONFIRMATION} exactly to confirm.` });
  }
  if (!currentPassword) return res.status(400).json({ message: 'Enter your current password to confirm the reset.' });

  const actor = db.prepare('SELECT password, roles, is_active FROM users WHERE id = ?').get(req.user.id);
  let actorRoles = [];
  try {
    actorRoles = JSON.parse(actor?.roles || '[]');
  } catch {
    actorRoles = [];
  }
  const hasCurrentResetRole = actorRoles.some((role) => CAN_RESET.includes(role));
  if (!actor || !actor.is_active || !hasCurrentResetRole) {
    return res.status(403).json({ message: 'Your account no longer has permission to reset test data.' });
  }
  if (!bcrypt.compareSync(currentPassword, actor.password)) {
    return res.status(401).json({ message: 'Current password is incorrect.' });
  }

  try {
    const sessionIds = db.prepare('SELECT id FROM user_sessions WHERE revoked_at IS NULL').all()
      .map((session) => session.id);
    const result = resetTestDataPreservingUsers();
    emitSessionRevoked(req.io, sessionIds);
    return res.json({
      message: 'Test data was cleared. User accounts and roles were preserved; all existing sessions were revoked.',
      ...result,
      encryptedBackupFilesPreserved: true,
      freshAdminResetEnabled: false
    });
  } catch (error) {
    logServerError('test_data_reset_failed', error, req);
    return res.status(500).json({ message: 'The test-data reset failed; no partial reset was committed.' });
  }
});

export default router;
