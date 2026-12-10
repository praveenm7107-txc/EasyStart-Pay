import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { pinoHttp } from 'pino-http';
import { randomUUID } from 'node:crypto';
import { logger } from './services/logger.js';
import { safeRequestPath } from './services/logPaths.js';
import { notFound, errorHandler } from './middleware/errors.js';
import { publicRouter } from './routes/public.js';
import { authRouter } from './routes/auth.js';
import { usersRouter } from './routes/users.js';
import { walletsRouter } from './routes/wallets.js';
import { dashboardRouter } from './routes/dashboard.js';
import { transactionsRouter } from './routes/transactions.js';
import { paymentLinksRouter, qrRouter } from './routes/paymentLinks.js';
import { invoicesRouter } from './routes/invoices.js';
import { paymentsRouter } from './routes/payments.js';
import { adminRouter } from './routes/admin.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  const allowedOrigins = (process.env.CORS_ORIGIN ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (allowedOrigins.length > 0) {
    app.use((req, res, next) => {
      const origin = req.headers.origin;
      if (origin && (allowedOrigins.includes('*') || allowedOrigins.includes(origin))) {
        res.setHeader('Access-Control-Allow-Origin', allowedOrigins.includes('*') ? '*' : origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Firebase-AppCheck,X-Network-Mode,X-Wallet-Address');
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
    });
  }
  app.use(helmet());
  app.use(pinoHttp({ logger, genReqId: () => randomUUID(), serializers: { req(req) { return { id: req.id, method: req.method, path: safeRequestPath(String(req.url)) }; }, res(res) { return { statusCode: res.statusCode }; } } }));
  app.use(express.json({ limit: '32kb', strict: true }));
  app.use('/api/v1', rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false, message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again shortly.' } } }));
  app.use('/api/v1', publicRouter);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/users', usersRouter);
  app.use('/api/v1/wallets', walletsRouter);
  app.use('/api/v1/dashboard', dashboardRouter);
  app.use('/api/v1/transactions', transactionsRouter);
  app.use('/api/v1/payment-links', paymentLinksRouter);
  app.use('/api/v1/invoices', invoicesRouter);
  app.use('/api/v1/payments', paymentsRouter);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1/qr', qrRouter);
  app.get('/', (_req, res) => {
    res.json({ success: true, data: { service: 'easystart-api', status: 'ok', health: '/api/v1/health' } });
  });
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
