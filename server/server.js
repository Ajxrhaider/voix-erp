/**
 * server
 *
 * Server entry points and SQLite schema/migration definitions.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import { Server } from 'socket.io';
import db from './db.js';
import { requestContext, notFoundHandler, apiErrorHandler } from './middleware/requestContext.js';
import { createSecurityHeaders } from './middleware/securityHeaders.js';
import {
  createSocketAuthenticationMiddleware,
  authenticatedSessionRoom,
  startSocketSessionMonitor
} from './middleware/socketAuthentication.js';
import { createHealthRouter } from './routes/health.js';

// Import modular feature routes.
import authRoutes, { validateActiveSessionToken } from './routes/auth.js';
import { privateNoStore } from './middleware/privateNoStore.js';
import { startPaymentReminderScheduler } from './services/paymentReminders.js';
import { startCustomerPaymentEmailReminderScheduler } from './services/customerPaymentEmailReminders.js';
import { startEncryptedDatabaseBackupScheduler } from './services/encryptedDatabaseBackup.js';
import { startPendingPaymentReceiptScheduler } from './services/paymentReconciliation.js';
import customerRoutes from './routes/customers.js';
import salesRoutes from './routes/sales.js';
import deploymentRoutes from './routes/deployments.js';
import ticketRoutes from './routes/tickets.js';
import teamRoutes from './routes/teams.js';
import fiberKpiRoutes from './routes/fiberKpi.js';
import fieldOpsRoutes from './routes/fieldOps.js';
import inventoryRoutes from './routes/inventory.js';
import accountingRoutes from './routes/accounting.js';
import paymentWebhookRoutes from './routes/paymentWebhooks.js';
import pageAccessRoutes from './routes/pageAccess.js';
import testDataResetRoutes from './routes/testDataReset.js';
import developerChangelogRoutes from './routes/developerChangelog.js';
import workspaceRoutes from './routes/workspaces.js';
import searchRoutes from './routes/search.js';
import serviceLevelRoutes from './routes/serviceLevels.js';
import briefRoutes from './routes/brief.js';

const app = express();
app.disable('x-powered-by');
app.use(createSecurityHeaders({ production: process.env.NODE_ENV === 'production' }));
const configuredTrustProxyHops = process.env.TRUST_PROXY_HOPS;
const trustProxyHops = configuredTrustProxyHops === undefined
  ? (process.env.NODE_ENV === 'production' ? 1 : 0)
  : Number(configuredTrustProxyHops);
if (!Number.isSafeInteger(trustProxyHops) || trustProxyHops < 0) {
  throw new Error('TRUST_PROXY_HOPS must be a non-negative integer.');
}
app.set('trust proxy', trustProxyHops);
app.use(requestContext);

const allowedOrigins = new Set([
  'http://localhost:5173',
  'http://localhost:3000',
  'https://voix-erp.vercel.app',
  process.env.FRONTEND_URL
].filter(Boolean));

const isAllowedOrigin = (origin, callback) => {
  const isVercelPreview = /^https:\/\/voix-(?:erp-[a-z0-9-]+|[a-z0-9-]+-ajxrhaiders-projects)\.vercel\.app$/i.test(origin || '');
  const isArenaPreview = process.env.NODE_ENV !== 'production'
    && /^https:\/\/\d+-[a-z0-9-]+\.e2b\.app$/i.test(origin || '');
  if (!origin || allowedOrigins.has(origin) || isVercelPreview || isArenaPreview) callback(null, true);
  else callback(Object.assign(new Error('CORS Blocking: Origin unauthorized.'), { status: 403 }));
};

app.use(cors({ origin: isAllowedOrigin, credentials: true, exposedHeaders: ['X-Request-ID'] }));
app.use('/api', privateNoStore);
app.use(express.json({
  limit: '2mb',
  verify(req, _res, buffer) {
    if (req.originalUrl.startsWith('/api/webhooks/payments/')) req.rawBody = Buffer.from(buffer);
  }
}));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: isAllowedOrigin, credentials: true }
});
io.use(createSocketAuthenticationMiddleware(validateActiveSessionToken));

// Pass IO instance to all routes for real-time syncing
app.use((req, res, next) => {
  req.io = io;
  next();
});

io.on('connection', (socket) => {
  socket.join(authenticatedSessionRoom(socket.data.sessionId));
  startSocketSessionMonitor(socket, validateActiveSessionToken);
});

// Mount Modular Endpoints
app.use('/api/auth', authRoutes);
app.use('/api/workspace', workspaceRoutes);
app.use('/api/search', searchRoutes);
// Keep the original CRM root available while matching the customer URLs used
// by the current frontend and the legacy Sales dashboard.
app.use('/api/crm', customerRoutes);
app.use('/api/crm/customers', customerRoutes);
app.use('/api/sales', salesRoutes);
app.use('/api/deployments', deploymentRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/teams', teamRoutes);
app.use('/api/fiber-kpi', fiberKpiRoutes);
// Forms A / B / D from the field-operations reference set: work plans, printable
// work-order sheets and the daily activity return.
app.use('/api/field-ops', fieldOpsRoutes);
// Service-level clock: due times, breach reporting and compliance rates.
app.use('/api/sla', serviceLevelRoutes);
// Executive operating brief: today's numbers plus a watch list, as a PDF.
app.use('/api/dashboard', briefRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/accounting', accountingRoutes);
app.use('/api/webhooks/payments', paymentWebhookRoutes);
app.use('/api/admin/test-data-reset', testDataResetRoutes);
app.use('/api/admin/developer-changelog', developerChangelogRoutes);
app.use('/api/admin/page-access', pageAccessRoutes);

// Health endpoints expose only liveness/readiness and never leak database details.
app.use(createHealthRouter(db));
app.use(notFoundHandler);
app.use(apiErrorHandler);

const APP_PORT = Number(process.env.PORT) || 5000;
startPaymentReminderScheduler(io);
startCustomerPaymentEmailReminderScheduler();
startEncryptedDatabaseBackupScheduler();
startPendingPaymentReceiptScheduler();
server.listen(APP_PORT, '0.0.0.0', () => console.log(`Voix ERP API online on port ${APP_PORT}`));