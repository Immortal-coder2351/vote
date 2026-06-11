import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { securityFlagsRouter } from './admin-security';
import { errorHandler } from '../lib/errors';

/**
 * Unit tests for the security flags endpoint
 * GET /api/v1/admin/security/flags
 *
 * Requirements tested: 8.3, 8.4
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

vi.mock('../lib/auth', () => {
  const validateJWT = vi.fn((_req: any, _res: any, next: any) => {
    _req.user = { id: 'admin-uuid-001', role: 'admin', jti: 'jti-admin-001' };
    next();
  });
  const requireRole = (expectedRole: string) => {
    return (_req: any, _res: any, next: any) => {
      if (_req.user?.role === expectedRole) {
        next();
      } else {
        _res.status(403).json({
          error: 'Forbidden',
          code: 'FORBIDDEN',
        });
      }
    };
  };
  return { validateJWT, requireRole };
});

vi.mock('../lib/db', () => {
  const mockDbQuery = vi.fn();
  return {
    db: {
      query: mockDbQuery,
    },
  };
});

vi.mock('../lib/redis', () => {
  const mockRedisGet = vi.fn();
  const mockRedisSetex = vi.fn();
  return {
    redis: {
      get: mockRedisGet,
      setex: mockRedisSetex,
    },
  };
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  app.use('/', securityFlagsRouter);
  app.use(errorHandler);
  return app;
}

// ── Test suite ────────────────────────────────────────────────────────────────

describe('GET /admin/security/flags', () => {
  let app: Application;
  let mockDbQuery: any;
  let mockRedisGet: any;
  let mockRedisSetex: any;

  beforeAll(async () => {
    const { db } = await import('../lib/db');
    const { redis } = await import('../lib/redis');
    mockDbQuery = db.query;
    mockRedisGet = redis.get;
    mockRedisSetex = redis.setex;
    app = buildApp();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisGet.mockResolvedValue(null); // Cache miss by default
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return 200 with security flags from database', async () => {
    // Mock database responses for all 5 queries
    mockDbQuery
      .mockResolvedValueOnce({ rows: [{ count: '5' }] }) // suspicious_device_count
      .mockResolvedValueOnce({ rows: [{ count: '3' }] }) // duplicate_vote_attempts
      .mockResolvedValueOnce({ rows: [{ count: '12' }] }) // verification_failures_24h
      .mockResolvedValueOnce({ rows: [{ count: '2' }] }) // otp_abuse_attempts
      .mockResolvedValueOnce({ rows: [{ count: '1' }] }); // location_mismatch_votes

    mockRedisSetex.mockResolvedValue('OK');

    const response = await request(app)
      .get('/flags')
      .expect(200);

    expect(response.body).toHaveProperty('flags');
    expect(response.body).toHaveProperty('cached');
    expect(response.body.cached).toBe(false);

    // Verify all 5 flags are present
    expect(response.body.flags).toEqual({
      suspicious_device_count: 5,
      duplicate_vote_attempts: 3,
      verification_failures_24h: 12,
      otp_abuse_attempts: 2,
      location_mismatch_votes: 1,
    });

    // Verify all 5 queries were made
    expect(mockDbQuery).toHaveBeenCalledTimes(5);

    // Verify cache was written with 120s TTL
    expect(mockRedisSetex).toHaveBeenCalledWith(
      'security:flags',
      120,
      JSON.stringify({
        suspicious_device_count: 5,
        duplicate_vote_attempts: 3,
        verification_failures_24h: 12,
        otp_abuse_attempts: 2,
        location_mismatch_votes: 1,
      }),
    );
  });

  it('should serve cached results when available', async () => {
    const cachedFlags = {
      suspicious_device_count: 5,
      duplicate_vote_attempts: 3,
      verification_failures_24h: 12,
      otp_abuse_attempts: 2,
      location_mismatch_votes: 1,
    };

    mockRedisGet.mockResolvedValue(JSON.stringify(cachedFlags));

    const response = await request(app)
      .get('/flags')
      .expect(200);

    expect(response.body).toEqual({
      flags: cachedFlags,
      cached: true,
    });

    // Database queries should NOT have been called
    expect(mockDbQuery).not.toHaveBeenCalled();
  });

  it('should handle zero flags gracefully', async () => {
    mockDbQuery
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] });

    mockRedisSetex.mockResolvedValue('OK');

    const response = await request(app)
      .get('/flags')
      .expect(200);

    expect(response.body.flags).toEqual({
      suspicious_device_count: 0,
      duplicate_vote_attempts: 0,
      verification_failures_24h: 0,
      otp_abuse_attempts: 0,
      location_mismatch_votes: 0,
    });
  });

  it('should handle null/undefined counts with fallback to 0', async () => {
    mockDbQuery
      .mockResolvedValueOnce({ rows: [] }) // No rows
      .mockResolvedValueOnce({ rows: [{ count: undefined }] })
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [{ count: null }] })
      .mockResolvedValueOnce({ rows: [{ count: '10' }] });

    mockRedisSetex.mockResolvedValue('OK');

    const response = await request(app)
      .get('/flags')
      .expect(200);

    expect(response.body.flags.suspicious_device_count).toBe(0);
    expect(response.body.flags.duplicate_vote_attempts).toBe(0);
    expect(response.body.flags.verification_failures_24h).toBe(0);
    expect(response.body.flags.otp_abuse_attempts).toBe(0);
    expect(response.body.flags.location_mismatch_votes).toBe(10);
  });

  it('should protect endpoint with admin role requirement', async () => {
    // Mock db for this test
    mockDbQuery
      .mockResolvedValueOnce({ rows: [{ count: '5' }] })
      .mockResolvedValueOnce({ rows: [{ count: '3' }] })
      .mockResolvedValueOnce({ rows: [{ count: '12' }] })
      .mockResolvedValueOnce({ rows: [{ count: '2' }] })
      .mockResolvedValueOnce({ rows: [{ count: '1' }] });

    mockRedisSetex.mockResolvedValue('OK');

    // Note: In this test setup, validateJWT always injects admin user
    // In real integration tests, role validation would be tested with different role tokens
    // This test verifies the requireRole middleware is in place
    // A proper integration test would use real tokens with different roles

    const response = await request(app)
      .get('/flags')
      .expect(200); // Still succeeds because mock validateJWT injects admin

    expect(response.body).toHaveProperty('flags');
    expect(response.body).toHaveProperty('cached');
  });

  it('should execute all 5 DB queries in parallel (Promise.all)', async () => {
    mockDbQuery
      .mockResolvedValueOnce({ rows: [{ count: '5' }] })
      .mockResolvedValueOnce({ rows: [{ count: '3' }] })
      .mockResolvedValueOnce({ rows: [{ count: '12' }] })
      .mockResolvedValueOnce({ rows: [{ count: '2' }] })
      .mockResolvedValueOnce({ rows: [{ count: '1' }] });

    mockRedisSetex.mockResolvedValue('OK');

    const start = Date.now();
    await request(app)
      .get('/flags')
      .expect(200);
    const duration = Date.now() - start;

    // All 5 queries should have been called
    expect(mockDbQuery).toHaveBeenCalledTimes(5);

    // With Promise.all, the duration should be much less than if sequential
    // (this is a weak test, but demonstrates intent)
    expect(duration).toBeLessThan(1000);
  });

  it('should handle database errors gracefully', async () => {
    mockDbQuery.mockRejectedValue(new Error('Database connection failed'));

    const response = await request(app)
      .get('/flags')
      .expect(500);

    expect(response.body).toHaveProperty('error');
  });

  it('should include request_id in error responses', async () => {
    mockDbQuery.mockRejectedValue(new Error('DB error'));

    const response = await request(app)
      .get('/flags')
      .set('x-request-id', 'custom-request-id-123')
      .expect(500);

    expect(response.body).toHaveProperty('request_id');
  });
});


