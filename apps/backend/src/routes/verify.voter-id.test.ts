import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { verifyRouter } from './verify';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import type { QueryResult } from 'pg';

/**
 * Unit tests for Voter ID validation endpoint.
 *
 * POST /api/v1/verify/voter-id
 *
 * Requirements tested: 4.1–4.5, 13.4, 13.5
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
    create: vi.fn().mockResolvedValue('audit-id-voter-id'),
  },
}));

// Control validateJWT / requireRole so tests run without a real JWT
vi.mock('../lib/auth', () => {
  const validateJWT = vi.fn((_req: any, _res: any, next: any) => {
    _req.user = { id: 'voter-uuid-001', role: 'voter', jti: 'jti-voter-id-001' };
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

/**
 * Default DB mock — face verified, all 4 verifications complete after voter-id update.
 * Query order from the route handler:
 *   1. SELECT face_verified             → guard check
 *   2. UPDATE voter_verifications       → set voter_id_verified=true
 *   3. UPDATE voters                    → set location fields
 *   4. SELECT all 4 verifications       → completion check
 *   5. UPDATE voters registration_status (only if all complete)
 */
function mockFaceVerifiedAllComplete(): void {
  let callCount = 0;
  vi.mocked(db.query).mockImplementation(async (sql: unknown) => {
    const s = sql as string;
    callCount++;

    if (s.includes('SELECT face_verified')) {
      return { rows: [{ face_verified: true }], rowCount: 1 } as unknown as QueryResult;
    }
    if (s.includes('SELECT aadhaar_verified, pan_verified, face_verified, voter_id_verified')) {
      return {
        rows: [{
          aadhaar_verified: true,
          pan_verified: true,
          face_verified: true,
          voter_id_verified: true,
        }],
        rowCount: 1,
      } as unknown as QueryResult;
    }
    // UPDATE voter_verifications, UPDATE voters location, UPDATE voters registration_status
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

/** DB mock — face NOT yet verified (sequential guard fails). */
function mockFaceNotVerified(): void {
  vi.mocked(db.query).mockImplementation(async (sql: unknown) => {
    if ((sql as string).includes('SELECT face_verified')) {
      return { rows: [{ face_verified: false }], rowCount: 1 } as unknown as QueryResult;
    }
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

/** DB mock — no voter_verifications row at all. */
function mockNoVerificationRow(): void {
  vi.mocked(db.query).mockImplementation(async (sql: unknown) => {
    if ((sql as string).includes('SELECT face_verified')) {
      return { rows: [], rowCount: 0 } as unknown as QueryResult;
    }
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

/**
 * DB mock — face verified but NOT all 4 verifications complete after voter-id update
 * (e.g. aadhaar_verified is still false).
 */
function mockFaceVerifiedNotAllComplete(): void {
  vi.mocked(db.query).mockImplementation(async (sql: unknown) => {
    const s = sql as string;
    if (s.includes('SELECT face_verified')) {
      return { rows: [{ face_verified: true }], rowCount: 1 } as unknown as QueryResult;
    }
    if (s.includes('SELECT aadhaar_verified, pan_verified, face_verified, voter_id_verified')) {
      return {
        rows: [{
          aadhaar_verified: false,
          pan_verified: true,
          face_verified: true,
          voter_id_verified: true,
        }],
        rowCount: 1,
      } as unknown as QueryResult;
    }
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/v1/verify/voter-id', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    // Re-install audit mock after clearAllMocks
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-voter-id');
    // Default: face verified, all complete
    mockFaceVerifiedAllComplete();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Happy path — all verifications complete ─────────────────────────────────

  it('should return { verified: true, registrationStatus: "approved", next_step: null } when all verifications complete (Requirements 4.4, 4.5)', async () => {
    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(response.status).toBe(200);
    expect(response.body.verified).toBe(true);
    expect(response.body.registrationStatus).toBe('approved');
    expect(response.body.next_step).toBeNull();
  });

  it('should set voter_id_verified=true in voter_verifications on success (Requirement 4.3)', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('voter_id_verified = true'),
      expect.arrayContaining(['voter-uuid-001']),
    );
  });

  it('should store SHA-256 voter_id_hash alongside voter_id_verified (Requirement 4.3)', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('voter_id_hash'),
      expect.arrayContaining([
        'voter-uuid-001',
        expect.stringMatching(/^[a-f0-9]{64}$/),
      ]),
    );
  });

  it('should update voters table with stub location data (Requirements 4.3, 4.4)', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('state = $2'),
      expect.arrayContaining([
        'voter-uuid-001',
        'Maharashtra',
        'Pune',
        'Kasba',
        'Pune Municipal Corporation',
        'Shivajinagar',
        'Ward-5',
      ]),
    );
  });

  it('should set registration_status=approved when all 4 verifications complete (Requirement 4.5)', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("registration_status = 'approved'"),
      expect.arrayContaining(['voter-uuid-001']),
    );
  });

  it('should log VOTER_ID_VERIFICATION_INITIATED and VOTER_ID_VERIFIED on success', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    const { auditLog } = await import('../lib/audit');
    const calledTypes = vi.mocked(auditLog.create).mock.calls.map((c) => c[0].action_type);

    expect(calledTypes).toContain('VOTER_ID_VERIFICATION_INITIATED');
    expect(calledTypes).toContain('VOTER_ID_VERIFIED');
  });

  it('should log VOTER_ID_VERIFIED with result=success and correct after_value', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'voter-uuid-001',
        action_type: 'VOTER_ID_VERIFIED',
        result: 'success',
        after_value: expect.objectContaining({ voter_id_verified: true }),
      }),
    );
  });

  it('should accept various valid Voter ID formats (Requirement 4.2)', async () => {
    const validIds = ['ABC1234567', 'ZZZ9999999', 'XYZ0000001', 'AAA1111111'];

    for (const voterId of validIds) {
      vi.clearAllMocks();
      const { auditLog } = await import('../lib/audit');
      vi.mocked(auditLog.create).mockResolvedValue('audit-id-voter-id');
      mockFaceVerifiedAllComplete();

      const response = await request(app)
        .post('/api/v1/verify/voter-id')
        .set('Authorization', 'Bearer fake.jwt.token')
        .send({ voterIdNumber: voterId });

      expect(response.status).toBe(200);
    }
  });

  // ── Partial verification — not all complete ─────────────────────────────────

  it('should return registrationStatus="pending" when not all verifications are complete', async () => {
    mockFaceVerifiedNotAllComplete();

    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(response.status).toBe(200);
    expect(response.body.verified).toBe(true);
    expect(response.body.registrationStatus).toBe('pending');
  });

  it('should NOT set registration_status=approved when some verifications still incomplete', async () => {
    mockFaceVerifiedNotAllComplete();

    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    const approvalCalls = vi.mocked(db.query).mock.calls.filter(
      ([sql]) => typeof sql === 'string' && (sql as string).includes("registration_status = 'approved'"),
    );
    expect(approvalCalls).toHaveLength(0);
  });

  // ── Sequential ordering guard ───────────────────────────────────────────────

  it('should return 400 FACE_NOT_VERIFIED when face_verified=false (Requirement 13.4)', async () => {
    mockFaceNotVerified();

    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('FACE_NOT_VERIFIED');
  });

  it('should return 400 FACE_NOT_VERIFIED when no voter_verifications row exists', async () => {
    mockNoVerificationRow();

    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('FACE_NOT_VERIFIED');
  });

  it('should NOT update voter_id_verified when face_verified=false', async () => {
    mockFaceNotVerified();

    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    const updateCalls = vi.mocked(db.query).mock.calls.filter(
      ([sql]) => typeof sql === 'string' && (sql as string).includes('voter_id_verified = true'),
    );
    expect(updateCalls).toHaveLength(0);
  });

  it('should log VOTER_ID_VERIFICATION_FAILED with face_not_verified reason when face not done', async () => {
    mockFaceNotVerified();

    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'VOTER_ID_VERIFICATION_FAILED',
        result: 'failure',
        metadata: expect.objectContaining({ reason: 'face_not_verified' }),
      }),
    );
  });

  it('should NOT update voters location data when face_verified=false', async () => {
    mockFaceNotVerified();

    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    const locationUpdateCalls = vi.mocked(db.query).mock.calls.filter(
      ([sql]) => typeof sql === 'string' && (sql as string).includes('state = $2'),
    );
    expect(locationUpdateCalls).toHaveLength(0);
  });

  // ── Voter ID format validation ──────────────────────────────────────────────

  it('should return 400 VALIDATION_ERROR for Voter ID shorter than 10 chars (Requirement 4.2)', async () => {
    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC123456' }); // only 9 chars

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.details[0].field).toBe('voterIdNumber');
  });

  it('should return 400 VALIDATION_ERROR for Voter ID longer than 10 chars', async () => {
    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC12345678' }); // 11 chars

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR when first 3 chars are not uppercase letters', async () => {
    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'abc1234567' }); // lowercase letters

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR when last 7 chars are not digits', async () => {
    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABCABCDEFG' }); // letters where digits expected

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR when prefix has 4 letters instead of 3', async () => {
    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABCD123456' }); // 4 letters + 6 digits = 10 chars but wrong pattern

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR for missing voterIdNumber field', async () => {
    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR for empty voterIdNumber string', async () => {
    const response = await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: '' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should NOT call DB when Voter ID format is invalid', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'INVALID' });

    expect(db.query).not.toHaveBeenCalled();
  });

  it('should log VOTER_ID_VERIFICATION_FAILED with invalid_voter_id_format reason on bad input', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'INVALID' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'VOTER_ID_VERIFICATION_FAILED',
        result: 'failure',
        metadata: expect.objectContaining({ reason: 'invalid_voter_id_format' }),
      }),
    );
  });

  // ── Audit event ordering ────────────────────────────────────────────────────

  it('should log VOTER_ID_VERIFICATION_INITIATED as the first audit event', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    const { auditLog } = await import('../lib/audit');
    const calls = vi.mocked(auditLog.create).mock.calls;

    expect(calls[0]?.[0].action_type).toBe('VOTER_ID_VERIFICATION_INITIATED');
  });

  // ── voter_id_verified_at timestamp ────────────────────────────────────────

  it('should set voter_id_verified_at=NOW() alongside voter_id_verified (Requirement 4.3)', async () => {
    await request(app)
      .post('/api/v1/verify/voter-id')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ voterIdNumber: 'ABC1234567' });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('voter_id_verified_at = NOW()'),
      expect.arrayContaining(['voter-uuid-001']),
    );
  });
});
