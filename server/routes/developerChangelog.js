/**
 * developer Changelog
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import express from 'express';
import { authenticateToken, requireRoles } from './auth.js';
import { changelogEntries as entries } from '../data/changelogIndex.js';

// This is a versioned build artifact, not a live GitHub API or audit trail.
// Reading at startup also works when the deployment has no .git directory.
// Entries are one file each under `server/data/changelog/` — a single array file
// made every pull request rewrite the same first line, which broke `git pull`
// for anyone with a local edit to it.
const router = express.Router();

router.get('/', authenticateToken, requireRoles(['Admin', 'Dev', 'Management', 'GM']), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ entries });
});

export default router;
