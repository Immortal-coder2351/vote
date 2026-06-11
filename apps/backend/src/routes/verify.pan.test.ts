import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { verifyRouter } from './verify';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import type { QueryResult } from 'pg';

/**
 * Unit tests for PAN card verification endpoint.
 *
 * POST /api/v1/verify/pan
 *
 * Requirements tested: 2.1–2.4, 13.2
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
    create: vi.fn().mockResolvedValue('audit-id-pan'),
  },
}));

// Control validateJWT / requireRole so tests run without a real JWT
vi.mock('../lib/auth', () => {
  const validateJWT = vi.fn((_req: any, _res: any, next: any) => {
    _req.user = { id: 'voter-uuid-001', role: 'voter', jti: 'jti-pan-001' };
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

/** Default DB mock — aadhaar already verified. */
function mockAadhaarVerified(): void {
  vi.mocked(db.query).mockImplementation(async (sql: string) => {
    if (typeof sql === 'string' && sql.includes('SELECT aadhaar_verified')) {
      return { rows: [{ aadhaar_verified: true }], rowCount: 1 } as unknown as QueryResult;
    }
    // UPDATE pan_verified
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

/** DB mock — aadhaar NOT yet verified. */
function mockAadhaarNotVerified(): void {
  vi.mocked(db.query).mockImplementation(async (sql: string) => {
    if (typeof sql === 'string' && sql.includes('SELECT aadhaar_verified')) {
      return { rows: [{ aadhaar_verified: false }], rowCount: 1 } as unknown as QueryResult;
    }
    return { rows: [], rowCount: 1 } as unknown as QueryResult;
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/v1/verify/pan', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    // Re-install audit mock after clearAllMocks
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-pan');
    // Default: aadhaar verified
    mockAadhaarVerified();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Happy path ──────────────────────────────────────────────────────────────

  it('should verify PAN and return { verified: true, next_step: "face" }', async () => {
    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    expect(response.status).toBe(200);
    expect(response.body.verified).toBe(true);
    expect(response.body.next_step).toBe('face');
  });

  it('should set pan_verified=true in voter_verifications on success (Requirement 2.3)', async () => {
    await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('pan_verified = true'),
      expect.arrayContaining(['voter-uuid-001']),
    );
  });

  it('should store SHA-256 pan_hash alongside pan_verified (Requirement 2.3)', async () => {
    await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    // The update call should pass both voter_id and a 64-char hex hash
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('pan_hash'),
      expect.arrayContaining([
        'voter-uuid-001',
        expect.stringMatching(/^[a-f0-9]{64}$/),
      ]),
    );
  });

  it('should log PAN_VERIFICATION_INITIATED then PAN_VERIFIED on success', async () => {
    await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    const { auditLog } = await import('../lib/audit');
    const calls = vi.mocked(auditLog.create).mock.calls.map((c) => c[0].action_type);

    expect(calls).toContain('PAN_VERIFICATION_INITIATED');
    expect(calls).toContain('PAN_VERIFIED');
  });

  it('should log PAN_VERIFIED with result=success and after_value.pan_verified=true', async () => {
    await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'voter-uuid-001',
        action_type: 'PAN_VERIFIED',
        result: 'success',
        after_value: { pan_verified: true },
      }),
    );
  });

  it('should accept various valid PAN formats', async () => {
    const validPANs = ['ABCDE1234F', 'ZZZZZ9999Z', 'AABCD1234A', 'PANPA1234Q'];

    for (const pan of validPANs) {
      vi.clearAllMocks();
      const { auditLog } = await import('../lib/audit');
      vi.mocked(auditLog.create).mockResolvedValue('audit-id-pan');
      mockAadhaarVerified();

      const response = await request(app)
        .post('/api/v1/verify/pan')
        .set('Authorization', 'Bearer fake.jwt.token')
        .send({ panNumber: pan });

      expect(response.status).toBe(200, `Expected 200 for PAN: ${pan}`);
    }
  });

  // ── Sequential ordering guard ───────────────────────────────────────────────

  it('should return 400 AADHAAR_NOT_VERIFIED when aadhaar_verified=false (Requirement 13.2)', async () => {
    mockAadhaarNotVerified();

    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('AADHAAR_NOT_VERIFIED');
  });

  it('should return 400 AADHAAR_NOT_VERIFIED when no voter_verifications row exists', async () => {
    // Simulates a voter_verifications row not yet created
    vi.mocked(db.query).mockImplementation(async (sql: string) => {
      if (typeof sql === 'string' && sql.includes('SELECT aadhaar_verified')) {
        return { rows: [], rowCount: 0 } as unknown as QueryResult;
      }
      return { rows: [], rowCount: 1 } as unknown as QueryResult;
    });

    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('AADHAAR_NOT_VERIFIED');
  });

  it('should NOT update pan_verified when aadhaar_verified=false', async () => {
    mockAadhaarNotVerified();

    await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    // Only the SELECT should have been called — no UPDATE
    const updateCalls = vi.mocked(db.query).mock.calls.filter(
      ([sql]) => typeof sql === 'string' && sql.includes('pan_verified = true'),
    );
    expect(updateCalls).toHaveLength(0);
  });

  it('should log PAN_VERIFICATION_FAILED when aadhaar not verified', async () => {
    mockAadhaarNotVerified();

    await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE1234F' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'PAN_VERIFICATION_FAILED',
        result: 'failure',
        metadata: expect.objectContaining({ reason: 'aadhaar_not_verified' }),
      }),
    );
  });

  // ── PAN format validation ───────────────────────────────────────────────────

  it('should return 400 VALIDATION_ERROR for PAN shorter than 10 chars', async () => {
    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE123' }); // only 8 chars

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.details[0].field).toBe('panNumber');
  });

  it('should return 400 VALIDATION_ERROR for PAN longer than 10 chars', async () => {
    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE12345F' }); // 11 chars

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR when first 5 chars are not uppercase letters', async () => {
    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'abcde1234F' }); // lowercase

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR when middle 4 chars are not digits', async () => {
    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDEABCDF' }); // letters where digits expected

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR when last char is not uppercase letter', async () => {
    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'ABCDE12345' }); // ends with digit

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR for missing panNumber field', async () => {
    const response = await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should not call DB when PAN format is invalid', async () => {
    await request(app)
      .post('/api/v1/verify/pan')
      .set('Authorization', 'Bearer fake.jwt.token')
      .send({ panNumber: 'INVALID' });

    expect(db.query).not.toHaveBeenCalled();
  });
});
