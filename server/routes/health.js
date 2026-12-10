/**
 * health
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import express from 'express';

export function createHealthRouter(database) {
  const router = express.Router();

  router.get('/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      service: 'voix-erp-api',
      uptimeSeconds: Math.floor(process.uptime()),
      time: new Date().toISOString(),
      requestId: req.requestId || null
    });
  });

  router.get('/health/ready', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      // SELECT 1 does not read the database file and can report readiness for
      // an empty or misconfigured database. Check the core schema instead.
      const { count } = database.prepare(`
        SELECT COUNT(*) AS count FROM sqlite_schema
        WHERE type = 'table' AND name IN (
          'users', 'user_sessions', 'customers', 'tickets', 'inventory',
          'accounting_ledger', 'notifications'
        )
      `).get();
      if (count !== 7) throw new Error('Core schema unavailable');
      return res.json({
        status: 'ready',
        service: 'voix-erp-api',
        uptimeSeconds: Math.floor(process.uptime()),
        checks: { database: 'ok' },
        time: new Date().toISOString(),
        requestId: req.requestId || null
      });
    } catch {
      return res.status(503).json({
        status: 'not_ready',
        service: 'voix-erp-api',
        uptimeSeconds: Math.floor(process.uptime()),
        checks: { database: 'unavailable' },
        requestId: req.requestId || null
      });
    }
  });

  return router;
}
