import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { pinoHttp } from 'pino-http';
import { v4 as uuidv4 } from 'uuid';
import type { Request, Response, NextFunction } from 'express';
import { logger } from './lib/logger';
import { errorHandler } from './lib/errors';
import { createRateLimitStore } from './lib/rate-limit-store';

const app = express();

// ── Request ID middleware (Requirement 31.2) ──────────────────────────────────
// Generate UUID per request for tracing and error reporting
app.use((req: Request, _res: Response, next: NextFunction) => {
  req.headers['x-request-id'] = (req.headers['x-request-id'] as string | undefined) ?? uuidv4();
  next();
});

// ── Structured JSON logging (Requirement 31.2, 35.4) ──────────────────────────
app.use(
  pinoHttp({
    logger,
    customAttributeKeys: {
      req: 'request',
      res: 'response',
      err: 'error',
      responseTime: 'duration_ms',
    },
    serializers: {
      req: (req) => ({
        id: req.headers['x-request-id'],
        method: req.method,
        url: req.url,
        // Omit sensitive headers
        headers: {
          'user-agent': req.headers['user-agent'],
        },
        remoteAddress: req.socket?.remoteAddress,
      }),
      res: (res) => ({
        statusCode: res.statusCode,
      }),
    },
  }),
);

// ── Security headers (Requirement 6.5, 35.4) ──────────────────────────────────
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        mediaSrc: ["'self'"],
        frameSrc: ["'none'"],
      },
    },
    hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
    frameguard: { action: 'deny' },
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }),
);

// Add Permissions-Policy header (Requirement 6.5)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=()');
  next();
});

// ── CORS ─────────────────────────────────────────────────────────────────────
const frontendOrigin = process.env['FRONTEND_ORIGIN'];
const corsOrigin = frontendOrigin || /^http:\/\/localhost:\d+$/; // Allow any localhost port in dev

app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID'],
    exposedHeaders: ['X-Request-ID'],
  }),
);

// ── Body parsers ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// ── Rate limiting (Requirement 31.2, 35.4) ────────────────────────────────────
// Redis-backed sliding window rate limiter for all routes
const rateLimitStore = createRateLimitStore();
app.use(
  rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 100, // 100 requests per minute per IP
    standardHeaders: true, // Return rate limit info in `RateLimit-*` headers
    legacyHeaders: false, // Disable `X-RateLimit-*` headers
    store: rateLimitStore,
    handler: (_req, res) => {
      const requestId = _req.headers['x-request-id'] as string;
      logger.warn({ requestId, ip: _req.ip }, 'Rate limit exceeded');
      res.status(429).json({
        error: 'Too many requests. Please try again later.',
        code: 'RATE_LIMIT_EXCEEDED',
        request_id: requestId,
        retry_after: 60,
      });
    },
  }),
);

// ── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ── Routes ────────────────────────────────────────────────────────────────────
import { authRouter } from './routes/auth';
app.use('/api/v1/auth', authRouter);

import { mockAuthRouter } from './routes/mock-auth';
app.use('/api/v1/mock/auth', mockAuthRouter);

import { verifyRouter } from './routes/verify';
app.use('/api/v1/verify', verifyRouter);

import { electionsRouter } from './routes/elections';
app.use('/api/v1/admin/elections', electionsRouter);

import { candidatesRouter } from './routes/candidates';
app.use('/api/v1/admin/elections/:id/candidates', candidatesRouter);

import { voterElectionsRouter } from './routes/voter-elections';
app.use('/api/v1/elections', voterElectionsRouter);

import { votesRouter } from './routes/votes';
app.use('/api/v1/votes', votesRouter);

import { resultsRouter } from './routes/results';
app.use('/api/v1/results', resultsRouter);

import { adminVotersRouter } from './routes/admin-voters';
app.use('/api/v1/admin/voters', adminVotersRouter);

import { auditLogsRouter } from './routes/admin-audit-logs';
app.use('/api/v1/admin/audit-logs', auditLogsRouter);

import { securityFlagsRouter } from './routes/admin-security';
app.use('/api/v1/admin/security', securityFlagsRouter);

import { adminDashboardRouter } from './routes/admin-dashboard';
app.use('/api/v1/admin/dashboard', adminDashboardRouter);

import { voterRouter } from './routes/voter';
app.use('/api/v1/voter', voterRouter);

// ── Global error handler (Requirement 31.2) ───────────────────────────────────
// MUST be registered after all routes
app.use(errorHandler);

export default app;
