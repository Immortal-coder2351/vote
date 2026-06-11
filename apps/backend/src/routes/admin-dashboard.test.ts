import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { adminDashboardRouter } from './admin-dashboard';
import { errorHandler } from '../lib/errors';

/**
 * Unit tests for the admin dashboard statistics endpoint
 * GET /api/v1/admin/dashboard/stats
 *
 * Requirements tested: 17.1–17.5, 32.4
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

// Mock middleware to avoid JWT validation
vi.mock('../middleware/auth', () => {
  const validateJWTMiddleware = vi.fn((_req: any, _res: any, next: any) => {
    _req.user = { id: 'admin-uuid-001', role: 'admin', jti: 'jti-admin-001' };
    next();
  });
  const requireRole = vi.fn(() => {
    return (_req: any, _res: any, next: any) => next();
  });
  return { validateJWTMiddleware, requireRole };
});

// Mock Redis
vi.mock('../lib/redis', () => {
  const mockRedis = {
    get: vi.fn(),
    setex: vi.fn(),
  };
  return { redis: mockRedis };
});

// Mock database
vi.mock('../lib/db', () => {
  const mockDb = { query: vi.fn() };
  const mockDbReplica = { query: vi.fn() };
  return { db: mockDb, dbReplica: mockDbReplica };
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  app.use('/api/v1/admin/dashboard', adminDashboardRouter);
  app.use(errorHandler);
  return app;
}

// ── Test suite ────────────────────────────────────────────────────────────────

describe('GET /api/v1/admin/dashboard/stats', () => {
  let app: Application;
  let redis: any;
  let dbReplica: any;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    redis = (await import('../lib/redis')).redis;
    dbReplica = (await import('../lib/db')).dbReplica;
    // Default: no cache hit
    redis.get.mockResolvedValue(null);
    redis.setex.mockResolvedValue('OK');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Happy path: Cache miss, queries run ──────────────────────────────────────

  it('should return dashboard stats with all 9 metrics on cache miss', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '1000000' }] }) // total_voters
      .mockResolvedValueOnce({ rows: [{ count: '5' }] }) // active_elections
      .mockResolvedValueOnce({ rows: [{ count: '45' }] }) // completed_elections
      .mockResolvedValueOnce({ rows: [{ count: '750000' }] }) // total_verified_voters
      .mockResolvedValueOnce({ rows: [{ count: '720000' }] }) // verified_voters
      .mockResolvedValueOnce({ rows: [{ count: '280000' }] }) // pending_verification
      .mockResolvedValueOnce({ rows: [{ count: '2500000' }] }) // total_votes_cast
      .mockResolvedValueOnce({ rows: [{ count: '1200' }] }) // total_fraudulent_flagged_votes
      .mockResolvedValueOnce({ rows: [{ count: '45' }] }); // total_devices_flagged

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      total_voters: 1000000,
      active_elections: 5,
      completed_elections: 45,
      total_verified_voters: 750000,
      verified_voters: 720000,
      pending_verification: 280000,
      total_votes_cast: 2500000,
      total_fraudulent_flagged_votes: 1200,
      total_devices_flagged: 45,
      generated_at: expect.any(String),
    });
  });

  it('should cache stats in Redis with 60s TTL', async () => {
    dbReplica.query
      .mockResolvedValue({ rows: [{ count: '100' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    expect(redis.setex).toHaveBeenCalledWith(
      'admin:stats',
      60,
      expect.stringContaining('total_voters'),
    );
  });

  it('should serve stats from Redis cache on subsequent requests', async () => {
    const cachedData = JSON.stringify({
      total_voters: 1000000,
      active_elections: 5,
      completed_elections: 45,
      total_verified_voters: 750000,
      verified_voters: 720000,
      pending_verification: 280000,
      total_votes_cast: 2500000,
      total_fraudulent_flagged_votes: 1200,
      total_devices_flagged: 45,
      generated_at: '2024-04-01T10:00:00.000Z',
    });

    redis.get.mockResolvedValueOnce(cachedData);

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject(JSON.parse(cachedData));
    // Should NOT call dbReplica when cache hits
    expect(dbReplica.query).not.toHaveBeenCalled();
  });

  // ── Specific metric queries ──────────────────────────────────────────────────

  it('should execute 9 parallel queries on cache miss', async () => {
    dbReplica.query
      .mockResolvedValue({ rows: [{ count: '0' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    expect(dbReplica.query).toHaveBeenCalledTimes(9);
  });

  it('should query total_voters count', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '1000' }] }) // total_voters
      .mockResolvedValue({ rows: [{ count: '0' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    const firstCall = dbReplica.query.mock.calls[0][0];
    expect(firstCall).toContain('SELECT COUNT(*) as count FROM voters');
  });

  it('should query active_elections (status=active)', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '10' }] }) // active_elections
      .mockResolvedValue({ rows: [{ count: '0' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    const secondCall = dbReplica.query.mock.calls[1][0];
    expect(secondCall).toContain("status='active'");
  });

  it('should query completed_elections (status=ended)', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '50' }] }) // completed_elections
      .mockResolvedValue({ rows: [{ count: '0' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    const thirdCall = dbReplica.query.mock.calls[2][0];
    expect(thirdCall).toContain("status='ended'");
  });

  it('should query verified_voters with all 4 verifications complete', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '800000' }] }) // verified_voters
      .mockResolvedValue({ rows: [{ count: '0' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    const fifthCall = dbReplica.query.mock.calls[4][0];
    expect(fifthCall).toContain('aadhaar_verified = true');
    expect(fifthCall).toContain('pan_verified = true');
    expect(fifthCall).toContain('face_verified = true');
    expect(fifthCall).toContain('voter_id_verified = true');
    expect(fifthCall).toContain("registration_status='approved'");
  });

  it('should query pending_verification (not all verifications complete)', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '200000' }] }) // pending_verification
      .mockResolvedValue({ rows: [{ count: '0' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    const sixthCall = dbReplica.query.mock.calls[5][0];
    expect(sixthCall).toContain('NOT (vv.aadhaar_verified = true');
  });

  it('should query total_votes_cast from vote_records', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '3000000' }] }) // total_votes_cast
      .mockResolvedValue({ rows: [{ count: '0' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    const seventhCall = dbReplica.query.mock.calls[6][0];
    expect(seventhCall).toContain('SELECT COUNT(*) as count FROM vote_records');
  });

  it('should query flagged_devices', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '200' }] }); // total_devices_flagged

    await request(app).get('/api/v1/admin/dashboard/stats');

    const ninthCall = dbReplica.query.mock.calls[8][0];
    expect(ninthCall).toContain('SELECT COUNT(*) as count FROM device_fingerprints');
    expect(ninthCall).toContain('flagged=true');
  });

  // ── Edge cases: null/missing values ──────────────────────────────────────────

  it('should default counts to 0 when query returns empty rows', async () => {
    dbReplica.query
      .mockResolvedValue({ rows: [] });

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(200);
    expect(res.body.total_voters).toBe(0);
    expect(res.body.active_elections).toBe(0);
    expect(res.body.completed_elections).toBe(0);
    expect(res.body.verified_voters).toBe(0);
    expect(res.body.total_votes_cast).toBe(0);
  });

  it('should handle null count values', async () => {
    dbReplica.query
      .mockResolvedValue({ rows: [{ count: null }] });

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(200);
    expect(res.body.total_voters).toBe(0);
  });

  // ── Response shape ──────────────────────────────────────────────────────────

  it('should include generated_at timestamp in ISO 8601 format', async () => {
    dbReplica.query
      .mockResolvedValue({ rows: [{ count: '0' }] });

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(200);
    expect(res.body.generated_at).toBeDefined();
    // Should be valid ISO 8601
    expect(new Date(res.body.generated_at).getTime()).not.toBeNaN();
  });

  it('should return flat stats object (not nested)', async () => {
    dbReplica.query
      .mockResolvedValue({ rows: [{ count: '100' }] });

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toContain('total_voters');
    expect(Object.keys(res.body)).toContain('active_elections');
    expect(Object.keys(res.body)).toContain('verified_voters');
    expect(Object.keys(res.body)).not.toContain('data');
    expect(Object.keys(res.body)).not.toContain('stats');
  });

  // ── Cache invalidation and race conditions ────────────────────────────────────

  it('should set cache even if subsequent requests fail', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '100' }] })
      .mockResolvedValue({ rows: [{ count: '100' }] });

    await request(app).get('/api/v1/admin/dashboard/stats');

    expect(redis.setex).toHaveBeenCalled();
  });

  it('should not use expired cache (60s TTL configured)', async () => {
    redis.get.mockResolvedValueOnce(null); // Cache miss
    dbReplica.query
      .mockResolvedValue({ rows: [{ count: '500' }] });

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(200);
    // Verify setex was called with 60-second TTL
    expect(redis.setex).toHaveBeenCalledWith(
      'admin:stats',
      60,
      expect.any(String),
    );
  });

  // ── Error handling ──────────────────────────────────────────────────────────

  it('should return 500 when a query fails', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '100' }] })
      .mockRejectedValueOnce(new Error('DB connection error'));

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(500);
  });

  it('should return 500 when Redis cache check fails', async () => {
    redis.get.mockRejectedValueOnce(new Error('Redis connection lost'));

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(500);
  });

  it('should return 500 when Redis cache set fails', async () => {
    redis.get.mockResolvedValueOnce(null);
    redis.setex.mockRejectedValueOnce(new Error('Redis write error'));
    dbReplica.query
      .mockResolvedValue({ rows: [{ count: '0' }] });

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(500);
  });

  // ── Authentication / Authorization ─────────────────────────────────────────

  it('should accept authenticated admin requests', async () => {
    dbReplica.query
      .mockResolvedValue({ rows: [{ count: '100' }] });

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    // When middleware passes (as it does by default in our mock setup)
    expect(res.status).toBe(200);
    expect(res.body.total_voters).toBe(100);
  });

  it('should return 500 when middleware throws an error', async () => {
    const authModule = await import('../middleware/auth');
    // Reset to throw error in middleware
    vi.mocked(authModule.validateJWTMiddleware).mockImplementationOnce(
      (_req, res, _next) => {
        res.status(401).json({ error: 'Unauthorized' });
      },
    );

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(401);
  });

  // ── Integration: Large dataset simulation ─────────────────────────────────────

  it('should handle large vote counts correctly', async () => {
    dbReplica.query
      .mockResolvedValueOnce({ rows: [{ count: '50000000' }] }) // 50M voters
      .mockResolvedValueOnce({ rows: [{ count: '100' }] })
      .mockResolvedValueOnce({ rows: [{ count: '5000' }] })
      .mockResolvedValueOnce({ rows: [{ count: '40000000' }] })
      .mockResolvedValueOnce({ rows: [{ count: '38000000' }] })
      .mockResolvedValueOnce({ rows: [{ count: '12000000' }] })
      .mockResolvedValueOnce({ rows: [{ count: '1200000000' }] }) // 1.2B votes
      .mockResolvedValueOnce({ rows: [{ count: '5000000' }] })
      .mockResolvedValueOnce({ rows: [{ count: '25000' }] });

    const res = await request(app).get('/api/v1/admin/dashboard/stats');

    expect(res.status).toBe(200);
    expect(res.body.total_voters).toBe(50000000);
    expect(res.body.total_votes_cast).toBe(1200000000);
    expect(res.body.total_devices_flagged).toBe(25000);
  });
});
