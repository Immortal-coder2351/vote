import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { verifyRouter, faceMatchStub } from './verify';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import type { QueryResult } from 'pg';

/**
 * Unit tests for face eKYC verification endpoint.
 *
 * POST /api/v1/verify/face
 *
 * Requirements tested: 3.1–3.6, 13.3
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

vi.mock('../lib/audit', () => ({
  auditLog: {
    create: vi.fn().mockResolvedValue('audit-id-face'),
  },
}));

// Control validateJWT / requireRole so tests run without a real JWT
vi.mock('../lib/auth', () => {
  const validateJWT = vi.fn((_req: any, _res: any, next: any) => {
    _req.user = { id: 'voter-uuid-001', role: 'voter', jti: 'jti-face-001' };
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
  app.use(express.json({ limit: '10mb' }));
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  app.use('/api/v1/verify', verifyRouter);
  app.use(errorHandler);
  return app;
}

/** A minimal valid base64 image string (1x1 PNG) */
const VALID_FACE_IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Default DB mock — pan already verified */
function mockPanVerified(): void {
  vi.mocked(db.query).mockImplementation(async (sql: unknown) => {
    if (typeof sql === 'string' && sql.includes('SELECT pan_verified')) {
      return { rows: [{ pan_verified: true }], rowCount: 1 } as unknown as QueryResult;
    }
    // UPDATE face_verified
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

/** DB mock — pan NOT yet verified */
function mockPanNotVerified(): void {
  vi.mocked(db.query).mockImplementation(async (sql: unknown) => {
    if (typeof sql === 'string' && sql.includes('SELECT pan_verified')) {
      return { rows: [{ pan_verified: false }], rowCount: 1 } as unknown as QueryResult;
    }
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

/** DB mock — no voter_verifications row at all */
function mockNoVerificationRow(): void {
  vi.mocked(db.query).mockImplementation(async (sql: unknown) => {
    if (typeof sql === 'string' && sql.includes('SELECT pan_verified')) {
      return { rows: [], rowCount: 0 } as unknown as QueryResult;
    }
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/v1/verify/face', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    // Re-install audit mock after clearAllMocks
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-face');
    // Default: PAN verified
    mockPanVerified();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Happy path ──────────────────────────────────────────────────────────────

  it('should return { verified: true, confidence: 0.92, next_step: "voter-id" } on success (Requirement 3.4)', async () => {
    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(response.status).toBe(200);
    expect(response.body.verified).toBe(true);
    expect(response.body.next_step).toBe('voter-id');
    expect(response.body.confidence).toBe(0.92);
  });

  it('should set face_verified=true in voter_verifications on success (Requirement 3.4)', async () => {
    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('face_verified = true'),
      expect.arrayContaining(['voter-uuid-001']),
    );
  });

  it('should set face_verified_at=NOW() alongside face_verified (Requirement 3.4)', async () => {
    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('face_verified_at = NOW()'),
      expect.arrayContaining(['voter-uuid-001']),
    );
  });

  it('should return deterministic confidence of 0.92 (stub always passes)', async () => {
    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(response.status).toBe(200);
    expect(response.body.confidence).toBe(0.92);
    expect(response.body.confidence).toBeGreaterThanOrEqual(0.85);
  });

  it('should log FACE_VERIFICATION_INITIATED and FACE_VERIFIED on success', async () => {
    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    const { auditLog } = await import('../lib/audit');
    const calledTypes = vi.mocked(auditLog.create).mock.calls.map((c) => c[0].action_type);

    expect(calledTypes).toContain('FACE_VERIFICATION_INITIATED');
    expect(calledTypes).toContain('FACE_VERIFIED');
  });

  it('should log FACE_VERIFIED with result=success and after_value.face_verified=true', async () => {
    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'voter-uuid-001',
        action_type: 'FACE_VERIFIED',
        result: 'success',
        after_value: { face_verified: true },
      }),
    );
  });

  it('should log FACE_VERIFICATION_INITIATED before checking pan_verified', async () => {
    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    const { auditLog } = await import('../lib/audit');
    const calls = vi.mocked(auditLog.create).mock.calls;

    // INITIATED should be the first audit call
    expect(calls[0]?.[0].action_type).toBe('FACE_VERIFICATION_INITIATED');
  });

  // ── Face match failure (low confidence) ────────────────────────────────────

  it('should return 400 FACE_MATCH_FAILED when confidence < 0.85 (Requirement 3.5)', async () => {
    vi.spyOn(faceMatchStub, 'getConfidence').mockReturnValue(0.50);

    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('FACE_MATCH_FAILED');
  });

  it('should include confidence score in FACE_MATCH_FAILED response (Requirement 3.5)', async () => {
    vi.spyOn(faceMatchStub, 'getConfidence').mockReturnValue(0.50);

    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('FACE_MATCH_FAILED');
    expect(typeof response.body.confidence).toBe('number');
    expect(response.body.confidence).toBeLessThan(0.85);
  });

  it('should NOT set face_verified when confidence < 0.85', async () => {
    vi.spyOn(faceMatchStub, 'getConfidence').mockReturnValue(0.50);

    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    const updateCalls = vi.mocked(db.query).mock.calls.filter(
      ([sql]) => typeof sql === 'string' && (sql as string).includes('face_verified = true'),
    );
    expect(updateCalls).toHaveLength(0);
  });

  it('should log FACE_VERIFICATION_FAILED with low_confidence reason when confidence < 0.85', async () => {
    vi.spyOn(faceMatchStub, 'getConfidence').mockReturnValue(0.50);

    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'FACE_VERIFICATION_FAILED',
        result: 'failure',
        metadata: expect.objectContaining({ reason: 'low_confidence' }),
      }),
    );
  });

  it('should treat confidence exactly at 0.85 as passing', async () => {
    vi.spyOn(faceMatchStub, 'getConfidence').mockReturnValue(0.85);

    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(response.status).toBe(200);
    expect(response.body.verified).toBe(true);
  });

  it('should treat confidence just below 0.85 (0.8499) as failing', async () => {
    vi.spyOn(faceMatchStub, 'getConfidence').mockReturnValue(0.8499);

    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('FACE_MATCH_FAILED');
  });

  // ── Sequential ordering guard ───────────────────────────────────────────────

  it('should return 400 PAN_NOT_VERIFIED when pan_verified=false (Requirement 13.3)', async () => {
    mockPanNotVerified();

    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('PAN_NOT_VERIFIED');
  });

  it('should return 400 PAN_NOT_VERIFIED when no voter_verifications row exists', async () => {
    mockNoVerificationRow();

    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('PAN_NOT_VERIFIED');
  });

  it('should NOT update face_verified when pan_verified=false', async () => {
    mockPanNotVerified();

    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    const updateCalls = vi.mocked(db.query).mock.calls.filter(
      ([sql]) => typeof sql === 'string' && (sql as string).includes('face_verified = true'),
    );
    expect(updateCalls).toHaveLength(0);
  });

  it('should log FACE_VERIFICATION_FAILED with pan_not_verified reason when PAN not done', async () => {
    mockPanNotVerified();

    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: VALID_FACE_IMAGE });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'FACE_VERIFICATION_FAILED',
        result: 'failure',
        metadata: expect.objectContaining({ reason: 'pan_not_verified' }),
      }),
    );
  });

  // ── Input validation ────────────────────────────────────────────────────────

  it('should return 400 VALIDATION_ERROR for missing faceImage field', async () => {
    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.details[0].field).toBe('faceImage');
  });

  it('should return 400 VALIDATION_ERROR for empty faceImage string', async () => {
    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: '' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.details[0].field).toBe('faceImage');
  });

  it('should return 400 VALIDATION_ERROR for faceImage exceeding 5 MB equivalent', async () => {
    // 7,000,001 chars > 7,000,000 limit
    const oversized = 'A'.repeat(7_000_001);

    const response = await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: oversized });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should NOT call DB when faceImage is invalid', async () => {
    await request(app)
      .post('/api/v1/verify/face')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ faceImage: '' });

    expect(db.query).not.toHaveBeenCalled();
  });
});
