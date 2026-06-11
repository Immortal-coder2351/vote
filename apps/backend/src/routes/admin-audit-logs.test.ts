import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { auditLogsRouter } from './admin-audit-logs';
import { errorHandler } from '../lib/errors';

/**
 * Unit tests for the audit log query endpoint
 * GET /api/v1/admin/audit-logs
 *
 * Requirements tested: 9.5
 */

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock('../lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// Mock lib/auth so validateJWT / requireRole are controllable
vi.mock('../lib/auth', () => {
  const validateJWT = vi.fn((_req: any, _res: any, next: any) => {
    _req.user = { id: 'admin-uuid-001', role: 'admin', jti: 'jti-admin-001' };
    next();
  });
  const requireRole = vi.fn((..._roles: string[]) => {
    return (_req: any, _res: any, next: any) => next();
  });
  return { validateJWT, requireRole };
});

// Mock auditLog so we don't hit a real DB
vi.mock('../lib/audit', () => ({
  auditLog: {
    query: vi.fn(),
  },
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  app.use('/api/v1/admin/audit-logs', auditLogsRouter);
  app.use(errorHandler);
  return app;
}

const MOCK_LOG_ENTRY = {
  id: '1001',
  user_id: 'voter-uuid-abc',
  user_role: 'voter',
  action_type: 'vote_cast',
  entity_type: 'election',
  entity_id: 'election-uuid-xyz',
  before_value: null,
  after_value: null,
  ip_address: '127.0.0.1',
  user_agent: 'Mozilla/5.0',
  device_fingerprint_hash: null,
  result: 'success',
  metadata: null,
  created_at: new Date('2024-04-01T10:00:00Z'),
};

// ── Test suite ────────────────────────────────────────────────────────────────

describe('GET /api/v1/admin/audit-logs', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Happy path ──────────────────────────────────────────────────────────────

  it('should return { logs, total, page, limit } with default pagination', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [MOCK_LOG_ENTRY],
      total: 1,
      page: 1,
      limit: 20,
    });

    const res = await request(app).get('/api/v1/admin/audit-logs');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      logs: expect.any(Array),
      total: 1,
      page: 1,
      limit: 20,
    });
    expect(res.body.logs).toHaveLength(1);
    expect(res.body.logs[0].action_type).toBe('vote_cast');

    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, limit: 20 }),
    );
  });

  it('should pass all filter params to auditLog.query', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 10,
    });

    await request(app).get(
      '/api/v1/admin/audit-logs?user_id=abc&action_type=vote_cast&from=2024-01-01T00:00:00Z&to=2024-12-31T23:59:59Z&ip_address=10.0.0.1&page=1&limit=10',
    );

    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'abc',
        action_type: 'vote_cast',
        from: expect.any(Date),
        to: expect.any(Date),
        ip_address: '10.0.0.1',
        page: 1,
        limit: 10,
      }),
    );
  });

  it('should parse page and limit as numbers', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 150,
      page: 3,
      limit: 50,
    });

    const res = await request(app).get('/api/v1/admin/audit-logs?page=3&limit=50');

    expect(res.status).toBe(200);
    expect(res.body.page).toBe(3);
    expect(res.body.limit).toBe(50);
    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({ page: 3, limit: 50 }),
    );
  });

  it('should cap limit at 100', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 100,
    });

    await request(app).get('/api/v1/admin/audit-logs?limit=9999');

    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 100 }),
    );
  });

  it('should default page to 1 when not provided', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    await request(app).get('/api/v1/admin/audit-logs');

    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1 }),
    );
  });

  it('should return empty logs array when there are no matching entries', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    const res = await request(app).get('/api/v1/admin/audit-logs');

    expect(res.status).toBe(200);
    expect(res.body.logs).toEqual([]);
    expect(res.body.total).toBe(0);
  });

  it('should return multiple log entries', async () => {
    const { auditLog } = await import('../lib/audit');
    const entries = Array.from({ length: 5 }, (_, i) => ({
      ...MOCK_LOG_ENTRY,
      id: String(1000 + i),
      action_type: `action_${i}`,
    }));

    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: entries,
      total: 5,
      page: 1,
      limit: 20,
    });

    const res = await request(app).get('/api/v1/admin/audit-logs');

    expect(res.status).toBe(200);
    expect(res.body.logs).toHaveLength(5);
    expect(res.body.total).toBe(5);
  });

  // ── Date filter validation ──────────────────────────────────────────────────

  it('should return 400 for invalid "from" timestamp', async () => {
    const res = await request(app).get('/api/v1/admin/audit-logs?from=not-a-date');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_DATE_PARAM');
    expect(res.body.error).toContain('"from"');
  });

  it('should return 400 for invalid "to" timestamp', async () => {
    const res = await request(app).get('/api/v1/admin/audit-logs?to=bad-date');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_DATE_PARAM');
    expect(res.body.error).toContain('"to"');
  });

  it('should accept valid ISO 8601 "from" and "to" timestamps', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    const res = await request(app).get(
      '/api/v1/admin/audit-logs?from=2024-01-01T00:00:00Z&to=2024-12-31T23:59:59Z',
    );

    expect(res.status).toBe(200);
  });

  // ── Pagination edge cases ───────────────────────────────────────────────────

  it('should clamp page to minimum of 1 for page=0', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    await request(app).get('/api/v1/admin/audit-logs?page=0');

    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1 }),
    );
  });

  it('should clamp page to minimum of 1 for page=-5', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    await request(app).get('/api/v1/admin/audit-logs?page=-5');

    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1 }),
    );
  });

  it('should clamp limit to minimum of 1 for limit=0', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 1,
    });

    await request(app).get('/api/v1/admin/audit-logs?limit=0');

    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1 }),
    );
  });

  it('should handle non-numeric page/limit gracefully (default to 1/20)', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    await request(app).get('/api/v1/admin/audit-logs?page=abc&limit=xyz');

    expect(auditLog.query).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, limit: 20 }),
    );
  });

  // ── Response shape ──────────────────────────────────────────────────────────

  it('should not include a "pagination" wrapper — uses flat shape { logs, total, page, limit }', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [MOCK_LOG_ENTRY],
      total: 42,
      page: 2,
      limit: 10,
    });

    const res = await request(app).get('/api/v1/admin/audit-logs?page=2&limit=10');

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('logs');
    expect(res.body).toHaveProperty('total', 42);
    expect(res.body).toHaveProperty('page', 2);
    expect(res.body).toHaveProperty('limit', 10);
    // Ensure there's no nested pagination object
    expect(res.body).not.toHaveProperty('pagination');
  });

  // ── Error handling ──────────────────────────────────────────────────────────

  it('should return 500 when auditLog.query throws', async () => {
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.query).mockRejectedValueOnce(new Error('DB connection lost'));

    const res = await request(app).get('/api/v1/admin/audit-logs');

    expect(res.status).toBe(500);
  });

  // ── Authentication / Authorization ─────────────────────────────────────────

  it('should call validateJWT and requireRole("admin") middleware', async () => {
    const authModule = await import('../lib/auth');
    const { auditLog } = await import('../lib/audit');

    vi.mocked(auditLog.query).mockResolvedValueOnce({
      logs: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    await request(app).get('/api/v1/admin/audit-logs');

    expect(authModule.validateJWT).toHaveBeenCalled();
    expect(authModule.requireRole).toHaveBeenCalledWith('admin');
  });

  it('should return 401 when JWT is missing', async () => {
    // Override validateJWT to simulate unauthorized
    const authModule = await import('../lib/auth');
    vi.mocked(authModule.validateJWT).mockImplementationOnce((_req, res, _next) => {
      res.status(401).json({ error: 'Unauthorized', code: 'MISSING_TOKEN' });
    });

    const res = await request(app).get('/api/v1/admin/audit-logs');

    expect(res.status).toBe(401);
  });

  it('should return 403 when user is not an admin', async () => {
    // Override requireRole to simulate forbidden
    const authModule = await import('../lib/auth');
    vi.mocked(authModule.requireRole).mockReturnValueOnce((_req, res, _next) => {
      res.status(403).json({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
    });

    const res = await request(app).get('/api/v1/admin/audit-logs');

    expect(res.status).toBe(403);
  });
});
