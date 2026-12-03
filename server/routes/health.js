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
      database.prepare('SELECT 1 AS ok').get();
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
