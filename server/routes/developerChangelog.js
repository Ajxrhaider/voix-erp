import express from 'express';
import { readFileSync } from 'node:fs';
import { authenticateToken, requireRoles } from './auth.js';

// This is a versioned build artifact, not a live GitHub API or audit trail.
// Reading at startup also works when the deployment has no .git directory.
const entries = JSON.parse(readFileSync(new URL('../data/developerChangelog.json', import.meta.url), 'utf8'));
const router = express.Router();

router.get('/', authenticateToken, requireRoles(['Admin', 'Dev', 'Management', 'GM']), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ entries });
});

export default router;
