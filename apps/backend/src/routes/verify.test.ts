import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { verifyRouter } from './verify';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import { redis } from '../lib/redis';
import type { QueryResult } from 'pg';

/**
 * Unit tests for Aadhaar OTP verification endpoints.
 * 
 * POST /api/v1/verify/aadhaar/initiate
 * POST /api/v1/verify/aadhaar/confirm
 * 
 * Requirements tested: 1.1–1.5
 */

// ── Mocks ────────────────────────────────────────────────────────────────────

vi.mock('../lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../lib/audit', () => ({
  auditLog: {
    create: vi.fn().mockResolvedValue('audit-id-123'),
  },
}));

// Mock the full lib/auth module so validateJWT / requireRole are controllable
vi.mock('../lib/auth', () => {
  const validateJWT = vi.fn((_req: any, _res: any, next: any) => {
    // Attach a default authenticated voter
    _req.user = { id: 'voter-uuid-001', role: 'voter', jti: 'jti-001' };
    next();
  });

  const requireRole = vi.fn((..._roles: string[]) => {
    return (_req: any, _res: any, next: any) => next();
  });

  return { validateJWT, requireRole };
});

vi.mock('../lib/redis', () => ({
  redis: {
    get: vi.fn(),
    setex: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    incr: vi.fn(),
    expire: vi.fn(),
    ttl: vi.fn(),
    exists: vi.fn(),
  },
}));

vi.mock('../lib/db', () => ({
  db: {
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
  app.use('/api/v1/verify', verifyRouter);
  app.use(errorHandler);
  return app;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/v1/verify/aadhaar/initiate', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    // Re-install audit mock after clearAllMocks (errorHandler calls .catch() on the return value)
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
    // Default: not locked
    vi.mocked(redis.get).mockResolvedValue(null);
    vi.mocked(redis.setex).mockResolvedValue('OK');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should accept a valid 12-digit Aadhaar number and return masked confirmation', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/initiate')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ aadhaarNumber: '123456789012' });

    expect(response.status).toBe(200);
    expect(response.body.message).toContain('OTP sent');
    expect(response.body.maskedAadhaar).toBe('XXXX XXXX 9012');
  });

  it('should store OTP in Redis with 600s TTL (Requirement 1.2)', async () => {
    await request(app)
      .post('/api/v1/verify/aadhaar/initiate')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ aadhaarNumber: '123456789012' });

    expect(redis.setex).toHaveBeenCalledWith(
      'otp:aadhaar:voter-uuid-001',
      600,
      expect.stringMatching(/^\d{6}$/),
    );
  });

  it('should log AADHAAR_OTP_INITIATED to audit on success', async () => {
    await request(app)
      .post('/api/v1/verify/aadhaar/initiate')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ aadhaarNumber: '123456789012' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'voter-uuid-001',
        action_type: 'AADHAAR_OTP_INITIATED',
        result: 'success',
      }),
    );
  });

  it('should reject Aadhaar with fewer than 12 digits', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/initiate')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ aadhaarNumber: '12345' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.details[0].field).toBe('aadhaarNumber');
  });

  it('should reject Aadhaar with more than 12 digits', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/initiate')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ aadhaarNumber: '1234567890123' }); // 13 digits

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should reject Aadhaar with non-numeric characters', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/initiate')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ aadhaarNumber: 'ABCD56789012' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 429 and audit blocked when voter is locked out (Requirement 1.4)', async () => {
    vi.mocked(redis.get).mockResolvedValue('1'); // Locked
    vi.mocked(redis.ttl).mockResolvedValue(900);

    const response = await request(app)
      .post('/api/v1/verify/aadhaar/initiate')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ aadhaarNumber: '123456789012' });

    expect(response.status).toBe(429);
    expect(response.body.code).toBe('OTP_LOCKED');
    expect(response.body.retry_after).toBe(900);

    // Should NOT store a new OTP while locked
    expect(redis.setex).not.toHaveBeenCalled();

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'AADHAAR_OTP_INITIATED',
        result: 'blocked',
      }),
    );
  });

  it('should reject missing aadhaarNumber field', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/initiate')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('POST /api/v1/verify/aadhaar/confirm', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    // Re-install audit mock after clearAllMocks (errorHandler calls .catch() on the return value)
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
    // Default state: not locked, stored OTP is "123456"
    vi.mocked(redis.get).mockImplementation(async (key: string) => {
      if (key === 'otp:lock:voter-uuid-001') return null;          // not locked
      if (key === 'otp:aadhaar:voter-uuid-001') return '123456';   // valid OTP stored
      return null;
    });
    vi.mocked(redis.ttl).mockResolvedValue(500);
    vi.mocked(redis.incr).mockResolvedValue(1);
    vi.mocked(redis.expire).mockResolvedValue(1);
    vi.mocked(redis.del).mockResolvedValue(1);
    vi.mocked(db.query).mockResolvedValue({ rows: [], rowCount: 1 } as unknown as QueryResult);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Success path ────────────────────────────────────────────────────────────

  it('should verify successfully with matching OTP', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '123456' });

    expect(response.status).toBe(200);
    expect(response.body.verified).toBe(true);
    expect(response.body.next_step).toBe('pan');
  });

  it('should set aadhaar_verified=true in voter_verifications on success (Requirement 1.3)', async () => {
    await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '123456' });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('aadhaar_verified = true'),
      ['voter-uuid-001'],
    );
  });

  it('should clear Redis OTP, attempts, and lock keys on success', async () => {
    await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '123456' });

    expect(redis.del).toHaveBeenCalledWith(
      'otp:aadhaar:voter-uuid-001',
      'otp:attempts:voter-uuid-001',
      'otp:lock:voter-uuid-001',
    );
  });

  it('should log AADHAAR_OTP_VERIFIED on success', async () => {
    await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '123456' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'voter-uuid-001',
        action_type: 'AADHAAR_OTP_VERIFIED',
        result: 'success',
        after_value: { aadhaar_verified: true },
      }),
    );
  });

  // ── Wrong OTP path ──────────────────────────────────────────────────────────

  it('should return 400 with attempts_remaining on wrong OTP', async () => {
    vi.mocked(redis.incr).mockResolvedValue(1); // first attempt

    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '000000' }); // Wrong

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('OTP_INVALID');
    expect(response.body.attempts_remaining).toBe(4); // 5 - 1
  });

  it('should log AADHAAR_OTP_FAILED on wrong OTP', async () => {
    vi.mocked(redis.incr).mockResolvedValue(2);

    await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '000000' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'AADHAAR_OTP_FAILED',
        result: 'failure',
      }),
    );
  });

  it('should increment attempt counter on wrong OTP', async () => {
    vi.mocked(redis.incr).mockResolvedValue(1);

    await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '000000' });

    expect(redis.incr).toHaveBeenCalledWith('otp:attempts:voter-uuid-001');
  });

  // ── Lockout path (5th failed attempt) ──────────────────────────────────────

  it('should lock voter out after 5 failed attempts and return 429 (Requirement 1.4)', async () => {
    vi.mocked(redis.incr).mockResolvedValue(5); // 5th attempt
    vi.mocked(redis.setex).mockResolvedValue('OK');
    vi.mocked(redis.del).mockResolvedValue(1);

    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '000000' });

    expect(response.status).toBe(429);
    expect(response.body.code).toBe('OTP_MAX_ATTEMPTS');
    expect(response.body.retry_after).toBe(1800);
  });

  it('should set lock key in Redis when max attempts reached', async () => {
    vi.mocked(redis.incr).mockResolvedValue(5);
    vi.mocked(redis.setex).mockResolvedValue('OK');

    await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '000000' });

    expect(redis.setex).toHaveBeenCalledWith(
      'otp:lock:voter-uuid-001',
      1800,
      '1',
    );
  });

  it('should clear the OTP from Redis when max attempts reached', async () => {
    vi.mocked(redis.incr).mockResolvedValue(5);
    vi.mocked(redis.setex).mockResolvedValue('OK');

    await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '000000' });

    // OTP key should be deleted to prevent brute-force
    expect(redis.del).toHaveBeenCalledWith('otp:aadhaar:voter-uuid-001');
  });

  it('should log AADHAAR_OTP_FAILED with blocked result on lockout', async () => {
    vi.mocked(redis.incr).mockResolvedValue(5);
    vi.mocked(redis.setex).mockResolvedValue('OK');

    await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '000000' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'AADHAAR_OTP_FAILED',
        result: 'blocked',
        metadata: expect.objectContaining({ reason: 'max_attempts_exceeded' }),
      }),
    );
  });

  // ── Already locked ──────────────────────────────────────────────────────────

  it('should reject confirm request when voter is already locked out', async () => {
    vi.mocked(redis.get).mockImplementation(async (key: string) => {
      if (key === 'otp:lock:voter-uuid-001') return '1'; // locked
      return null;
    });
    vi.mocked(redis.ttl).mockResolvedValue(1200);

    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '123456' });

    expect(response.status).toBe(429);
    expect(response.body.code).toBe('OTP_LOCKED');
    expect(response.body.retry_after).toBe(1200);

    // Should not touch the stored OTP at all
    expect(db.query).not.toHaveBeenCalled();
  });

  // ── Expired OTP ─────────────────────────────────────────────────────────────

  it('should return 400 when OTP has expired (not in Redis)', async () => {
    vi.mocked(redis.get).mockImplementation(async (key: string) => {
      if (key === 'otp:lock:voter-uuid-001') return null;    // not locked
      if (key === 'otp:aadhaar:voter-uuid-001') return null; // OTP expired
      return null;
    });

    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '123456' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('OTP_EXPIRED');
  });

  // ── Validation errors ───────────────────────────────────────────────────────

  it('should reject OTP shorter than 6 digits', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '1234' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.details[0].field).toBe('otp');
  });

  it('should reject OTP longer than 6 digits', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: '1234567' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should reject OTP with non-numeric characters', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ otp: 'abc123' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should reject missing OTP field', async () => {
    const response = await request(app)
      .post('/api/v1/verify/aadhaar/confirm')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });
});
