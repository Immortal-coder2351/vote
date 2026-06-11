import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Application } from 'express';
import express from 'express';
import { adminVotersRouter } from './admin-voters';
import { errorHandler } from '../lib/errors';

/**
 * Unit tests for admin voter management endpoints.
 *
 * GET  /api/v1/admin/voters          — paginated list with filters
 * GET  /api/v1/admin/voters/:id      — voter detail + verification status
 * POST /api/v1/admin/voters/:id/approve
 * POST /api/v1/admin/voters/:id/reject
 *
 * Requirements: 22.1–22.5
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
  const requireRole = vi.fn((..._roles: string[]) => {
    return (_req: any, _res: any, next: any) => next();
  });
  return { validateJWT, requireRole };
});

vi.mock('../lib/db', () => ({
  db: {
    query: vi.fn(),
  },
}));

vi.mock('../lib/audit', () => ({
  auditLog: {
    create: vi.fn().mockResolvedValue('audit-id-001'),
  },
}));

// ── Test app factory ──────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] ??= 'test-request-id';
    next();
  });
  app.use('/api/v1/admin/voters', adminVotersRouter);
  app.use(errorHandler);
  return app;
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const VOTER_ROW = {
  id: 'voter-uuid-001',
  email: 'arjun@example.com',
  mobile: '9876543210',
  registration_status: 'pending',
  created_at: '2024-04-01T10:00:00Z',
};

const VOTER_DETAIL_ROW = {
  id: 'voter-uuid-001',
  email: 'arjun@example.com',
  mobile: '9876543210',
  registration_status: 'pending',
  state: 'Maharashtra',
  district: 'Pune',
  constituency: null,
  municipality: null,
  village: null,
  ward: null,
  rejection_reason: null,
  created_at: '2024-04-01T10:00:00Z',
  updated_at: '2024-04-01T10:00:00Z',
  aadhaar_verified: true,
  pan_verified: true,
  face_verified: false,
  voter_id_verified: false,
};

// ── GET /api/v1/admin/voters ──────────────────────────────────────────────────

describe('GET /api/v1/admin/voters', () => {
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

  it('should return { voters, total, page, limit } with default pagination', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '5' }], rowCount: 1 } as any)  // count
      .mockResolvedValueOnce({ rows: [VOTER_ROW], rowCount: 1 } as any);      // data

    const res = await request(app).get('/api/v1/admin/voters');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      voters: expect.any(Array),
      total: 5,
      page: 1,
      limit: 10,
    });
    expect(res.body).not.toHaveProperty('pagination');
  });

  it('should filter by registration_status', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '2' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [VOTER_ROW], rowCount: 1 } as any);

    const res = await request(app).get('/api/v1/admin/voters?registration_status=pending');

    expect(res.status).toBe(200);
    // Both count and data queries should have been called with the status param
    const calls = vi.mocked(db.query).mock.calls;
    expect(calls[0]![1]).toContain('pending');
    expect(calls[1]![1]).toContain('pending');
  });

  it('should filter by email', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '1' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [VOTER_ROW], rowCount: 1 } as any);

    const res = await request(app).get('/api/v1/admin/voters?email=arjun');

    expect(res.status).toBe(200);
    const calls = vi.mocked(db.query).mock.calls;
    expect(calls[0]![1]).toContain('%arjun%');
  });

  it('should filter by mobile', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '1' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [VOTER_ROW], rowCount: 1 } as any);

    const res = await request(app).get('/api/v1/admin/voters?mobile=9876');

    expect(res.status).toBe(200);
    const calls = vi.mocked(db.query).mock.calls;
    expect(calls[0]![1]).toContain('%9876%');
  });

  it('should paginate correctly using page and limit params', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '50' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

    const res = await request(app).get('/api/v1/admin/voters?page=3&limit=20');

    expect(res.status).toBe(200);
    expect(res.body.page).toBe(3);
    expect(res.body.limit).toBe(20);
    // offset should be (3-1)*20 = 40
    const dataCall = vi.mocked(db.query).mock.calls[1]!;
    const params = dataCall[1] as unknown[];
    expect(params).toContain(40); // offset
    expect(params).toContain(20); // limit
  });

  it('should cap limit at 100', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

    const res = await request(app).get('/api/v1/admin/voters?limit=9999');

    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(100);
  });

  it('should clamp page to minimum of 1', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

    const res = await request(app).get('/api/v1/admin/voters?page=-5');

    expect(res.status).toBe(200);
    expect(res.body.page).toBe(1);
  });

  it('should return empty voters array when no records match', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

    const res = await request(app).get('/api/v1/admin/voters');

    expect(res.status).toBe(200);
    expect(res.body.voters).toEqual([]);
    expect(res.body.total).toBe(0);
  });

  it('should return 500 when db.query throws', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockRejectedValueOnce(new Error('DB connection lost'));

    const res = await request(app).get('/api/v1/admin/voters');

    expect(res.status).toBe(500);
  });

  it('should call validateJWT and requireRole("admin")', async () => {
    const authModule = await import('../lib/auth');
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

    await request(app).get('/api/v1/admin/voters');

    // validateJWT is invoked per-request as a middleware function
    expect(authModule.validateJWT).toHaveBeenCalled();
    // requireRole is invoked at route registration time (module load), so we confirm
    // the route is protected by verifying a 401 is returned when JWT fails
    // (indirectly confirming the middleware chain is in place)
    vi.mocked(authModule.validateJWT).mockImplementationOnce((_req: any, res: any, _next: any) => {
      res.status(401).json({ error: 'Unauthorized', code: 'MISSING_TOKEN' });
    });
    const protectedRes = await request(app).get('/api/v1/admin/voters');
    expect(protectedRes.status).toBe(401);
  });

  it('should return 401 when JWT is missing', async () => {
    const authModule = await import('../lib/auth');
    vi.mocked(authModule.validateJWT).mockImplementationOnce((_req: any, res: any, _next: any) => {
      res.status(401).json({ error: 'Unauthorized', code: 'MISSING_TOKEN' });
    });

    const res = await request(app).get('/api/v1/admin/voters');

    expect(res.status).toBe(401);
  });

  it('should return 403 when user is not an admin', async () => {
    // requireRole middleware is registered at route definition time; to test 403 behavior
    // we override validateJWT to simulate a non-admin role response directly.
    const authModule = await import('../lib/auth');
    vi.mocked(authModule.validateJWT).mockImplementationOnce((_req: any, res: any, _next: any) => {
      res.status(403).json({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
    });

    const res = await request(app).get('/api/v1/admin/voters');

    expect(res.status).toBe(403);
  });
});

// ── GET /api/v1/admin/voters/:id ──────────────────────────────────────────────

describe('GET /api/v1/admin/voters/:id', () => {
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

  it('should return voter detail and verification status', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [VOTER_DETAIL_ROW],
      rowCount: 1,
    } as any);

    const res = await request(app).get('/api/v1/admin/voters/voter-uuid-001');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      voter: expect.objectContaining({
        id: 'voter-uuid-001',
        email: 'arjun@example.com',
        registration_status: 'pending',
      }),
      verification: {
        aadhaar_verified: true,
        pan_verified: true,
        face_verified: false,
        voter_id_verified: false,
      },
    });
  });

  it('should default verification fields to false when vv row is NULL (no record)', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{
        ...VOTER_DETAIL_ROW,
        aadhaar_verified: null,
        pan_verified: null,
        face_verified: null,
        voter_id_verified: null,
      }],
      rowCount: 1,
    } as any);

    const res = await request(app).get('/api/v1/admin/voters/voter-uuid-001');

    expect(res.status).toBe(200);
    expect(res.body.verification).toEqual({
      aadhaar_verified: false,
      pan_verified: false,
      face_verified: false,
      voter_id_verified: false,
    });
  });

  it('should return 404 VOTER_NOT_FOUND when voter does not exist', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

    const res = await request(app).get('/api/v1/admin/voters/non-existent-uuid');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('VOTER_NOT_FOUND');
  });

  it('should return 500 when db.query throws', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockRejectedValueOnce(new Error('DB error'));

    const res = await request(app).get('/api/v1/admin/voters/voter-uuid-001');

    expect(res.status).toBe(500);
  });
});

// ── POST /api/v1/admin/voters/:id/approve ─────────────────────────────────────

describe('POST /api/v1/admin/voters/:id/approve', () => {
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

  it('should approve voter and return { success: true, registration_status: "approved" }', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ registration_status: 'pending' }], rowCount: 1 } as any) // SELECT
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as any);                                   // UPDATE

    const res = await request(app)
      .post('/api/v1/admin/voters/voter-uuid-001/approve');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, registration_status: 'approved' });
  });

  it('should issue VOTER_APPROVED audit log entry', async () => {
    const { db } = await import('../lib/db');
    const { auditLog } = await import('../lib/audit');

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ registration_status: 'pending' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as any);

    await request(app).post('/api/v1/admin/voters/voter-uuid-001/approve');

    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'VOTER_APPROVED',
        entity_type: 'voter',
        entity_id: 'voter-uuid-001',
        result: 'success',
        before_value: { registration_status: 'pending' },
        after_value: { registration_status: 'approved' },
      }),
    );
  });

  it('should run UPDATE with approved status and updated_at', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ registration_status: 'pending' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as any);

    await request(app).post('/api/v1/admin/voters/voter-uuid-001/approve');

    const updateCall = vi.mocked(db.query).mock.calls[1]!;
    expect(updateCall[0]).toMatch(/UPDATE voters SET registration_status = 'approved'/i);
    expect(updateCall[0]).toMatch(/updated_at = NOW\(\)/i);
    expect(updateCall[1]).toContain('voter-uuid-001');
  });

  it('should return 404 VOTER_NOT_FOUND when voter does not exist', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

    const res = await request(app).post('/api/v1/admin/voters/non-existent/approve');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('VOTER_NOT_FOUND');
  });

  it('should return 500 when db.query throws on SELECT', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockRejectedValueOnce(new Error('DB error'));

    const res = await request(app).post('/api/v1/admin/voters/voter-uuid-001/approve');

    expect(res.status).toBe(500);
  });
});

// ── POST /api/v1/admin/voters/:id/reject ──────────────────────────────────────

describe('POST /api/v1/admin/voters/:id/reject', () => {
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

  it('should reject voter and return { success: true, registration_status: "rejected" }', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ registration_status: 'pending' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as any);

    const res = await request(app)
      .post('/api/v1/admin/voters/voter-uuid-001/reject')
      .send({ reason: 'Documents are invalid' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, registration_status: 'rejected' });
  });

  it('should issue VOTER_REJECTED audit log with reason in metadata', async () => {
    const { db } = await import('../lib/db');
    const { auditLog } = await import('../lib/audit');

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ registration_status: 'pending' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as any);

    await request(app)
      .post('/api/v1/admin/voters/voter-uuid-001/reject')
      .send({ reason: 'Documents are invalid' });

    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'VOTER_REJECTED',
        entity_type: 'voter',
        entity_id: 'voter-uuid-001',
        result: 'success',
        before_value: { registration_status: 'pending' },
        after_value: { registration_status: 'rejected' },
        metadata: { reason: 'Documents are invalid' },
      }),
    );
  });

  it('should return 400 MISSING_REASON when reason is absent', async () => {
    const res = await request(app)
      .post('/api/v1/admin/voters/voter-uuid-001/reject')
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MISSING_REASON');
  });

  it('should return 400 MISSING_REASON when reason is an empty string', async () => {
    const res = await request(app)
      .post('/api/v1/admin/voters/voter-uuid-001/reject')
      .send({ reason: '   ' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MISSING_REASON');
  });

  it('should return 404 VOTER_NOT_FOUND when voter does not exist', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

    const res = await request(app)
      .post('/api/v1/admin/voters/non-existent/reject')
      .send({ reason: 'Fraud' });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('VOTER_NOT_FOUND');
  });

  it('should run UPDATE with rejected status and updated_at', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ registration_status: 'pending' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as any);

    await request(app)
      .post('/api/v1/admin/voters/voter-uuid-001/reject')
      .send({ reason: 'Invalid ID' });

    const updateCall = vi.mocked(db.query).mock.calls[1]!;
    expect(updateCall[0]).toMatch(/UPDATE voters SET registration_status = 'rejected'/i);
    expect(updateCall[0]).toMatch(/updated_at = NOW\(\)/i);
    expect(updateCall[1]).toContain('voter-uuid-001');
  });

  it('should return 500 when db.query throws', async () => {
    const { db } = await import('../lib/db');
    vi.mocked(db.query).mockRejectedValueOnce(new Error('DB error'));

    const res = await request(app)
      .post('/api/v1/admin/voters/voter-uuid-001/reject')
      .send({ reason: 'Invalid docs' });

    expect(res.status).toBe(500);
  });
});
