import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import { Server } from 'socket.io';

// Import modular feature routes.
import authRoutes from './routes/auth.js';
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
import inventoryRoutes from './routes/inventory.js';
import accountingRoutes from './routes/accounting.js';
import paymentWebhookRoutes from './routes/paymentWebhooks.js';
import testDataResetRoutes from './routes/testDataReset.js';

const app = express();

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
  else callback(new Error('CORS Blocking: Origin unauthorized.'));
};

app.use(cors({ origin: isAllowedOrigin, credentials: true }));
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

// Pass IO instance to all routes for real-time syncing
app.use((req, res, next) => {
  req.io = io;
  next();
});

io.on('connection', (socket) => {
  console.log(`Real-time engine sync link node online: ${socket.id}`);
});

// Mount Modular Endpoints
app.use('/api/auth', authRoutes);
// Keep the original CRM root available while matching the customer URLs used
// by the current frontend and the legacy Sales dashboard.
app.use('/api/crm', customerRoutes);
app.use('/api/crm/customers', customerRoutes);
app.use('/api/sales', salesRoutes);
app.use('/api/deployments', deploymentRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/teams', teamRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/accounting', accountingRoutes);
app.use('/api/webhooks/payments', paymentWebhookRoutes);
app.use('/api/admin/test-data-reset', testDataResetRoutes);

// Fallback error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ message: 'Internal server error' });
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'voix-erp-api', time: new Date().toISOString() });
});

const APP_PORT = Number(process.env.PORT) || 5000;
startPaymentReminderScheduler(io);
startCustomerPaymentEmailReminderScheduler();
startEncryptedDatabaseBackupScheduler();
startPendingPaymentReceiptScheduler();
server.listen(APP_PORT, '0.0.0.0', () => console.log(`Voix ERP API online on port ${APP_PORT}`));