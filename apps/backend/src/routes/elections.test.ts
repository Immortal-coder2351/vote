import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { electionsRouter } from './elections';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import type { QueryResult } from 'pg';

/**
 * Unit tests for Election CRUD endpoints
 *
 * POST   /api/v1/admin/elections      — Create election
 * GET    /api/v1/admin/elections      — List elections (paginated + filtered)
 * GET    /api/v1/admin/elections/:id  — Get single election
 * PUT    /api/v1/admin/elections/:id  — Update election (draft only)
 * DELETE /api/v1/admin/elections/:id  — Soft-delete/cancel election (draft only)
 *
 * Requirements: 14.1–14.5, 18.1–18.5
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
    create: vi.fn().mockResolvedValue('audit-id-123'),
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

vi.mock('../lib/db', () => ({
  db: {
    query: vi.fn(),
  },
}));

// ── Fixture data ──────────────────────────────────────────────────────────────

const FUTURE_START = new Date(Date.now() + 86400 * 1000).toISOString(); // +1 day
const FUTURE_END   = new Date(Date.now() + 2 * 86400 * 1000).toISOString(); // +2 days

const MOCK_ELECTION = {
  id: 'election-uuid-001',
  name: 'General Election 2025',
  description: 'Annual national election',
  category: 'National',
  status: 'draft',
  start_time: FUTURE_START,
  end_time: FUTURE_END,
  state: null,
  district: null,
  municipality: null,
  village: null,
  ward: null,
  constituency: null,
  result_status: 'pending',
  winning_candidate_id: null,
  total_votes: 0,
  created_by: 'admin-uuid-001',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

// ── App builder ───────────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  app.use('/api/v1/admin/elections', electionsRouter);
  app.use(errorHandler);
  return app;
}

// ── POST /api/v1/admin/elections ─────────────────────────────────────────────

describe('POST /api/v1/admin/elections', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should create a National election and return 201 with id and status', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-001', status: 'draft' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({
        name: 'General Election 2025',
        description: 'Annual national election',
        category: 'National',
        start_time: FUTURE_START,
        end_time: FUTURE_END,
      });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({ id: 'election-uuid-001', status: 'draft' });
  });

  it('should insert election with status = draft', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-002', status: 'draft' }],
    } as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({
        name: 'Test Election',
        category: 'National',
        start_time: FUTURE_START,
        end_time: FUTURE_END,
      });

    const insertCall = vi.mocked(db.query).mock.calls[0];
    expect(insertCall?.[0]).toContain("'draft'");
  });

  it('should create a State election with state and district', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-003', status: 'draft' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({
        name: 'Maharashtra State Election',
        category: 'State',
        start_time: FUTURE_START,
        end_time: FUTURE_END,
        state: 'Maharashtra',
        district: 'Pune',
      });

    expect(response.status).toBe(201);
  });

  it('should create a Local election with full location fields', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-004', status: 'draft' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({
        name: 'Pune Municipal Corporation Election',
        category: 'Local',
        start_time: FUTURE_START,
        end_time: FUTURE_END,
        municipality: 'Pune Municipal Corporation',
        village: 'Shivajinagar',
        ward: 'Ward-5',
        constituency: 'Kasba',
      });

    expect(response.status).toBe(201);
  });

  it('should log ELECTION_CREATED to audit on success', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-005', status: 'draft' }],
    } as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({
        name: 'Audit Test Election',
        category: 'National',
        start_time: FUTURE_START,
        end_time: FUTURE_END,
      });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'admin-uuid-001',
        user_role: 'admin',
        action_type: 'ELECTION_CREATED',
        entity_type: 'election',
        entity_id: 'election-uuid-005',
        result: 'success',
      }),
    );
  });

  describe('Validation errors', () => {
    it('should reject with 400 when name is missing', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({
          category: 'National',
          start_time: FUTURE_START,
          end_time: FUTURE_END,
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'name' }),
        ]),
      );
    });

    it('should reject with 400 when category is invalid', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({
          name: 'Test Election',
          category: 'Municipal', // invalid
          start_time: FUTURE_START,
          end_time: FUTURE_END,
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should reject when end_time is before start_time', async () => {
      const start = new Date(Date.now() + 2 * 86400 * 1000).toISOString();
      const end   = new Date(Date.now() + 86400 * 1000).toISOString(); // before start

      const response = await request(app)
        .post('/api/v1/admin/elections')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({
          name: 'Bad Times Election',
          category: 'National',
          start_time: start,
          end_time: end,
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: 'end_time must be after start_time' }),
        ]),
      );
    });

    it('should reject when start_time is in the past', async () => {
      const pastStart = new Date(Date.now() - 86400 * 1000).toISOString();
      const futureEnd = new Date(Date.now() + 86400 * 1000).toISOString();

      const response = await request(app)
        .post('/api/v1/admin/elections')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({
          name: 'Past Election',
          category: 'National',
          start_time: pastStart,
          end_time: futureEnd,
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should reject State election without state field', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({
          name: 'State Election Missing State',
          category: 'State',
          start_time: FUTURE_START,
          end_time: FUTURE_END,
          district: 'Pune',
          // missing state
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should reject Local election with missing location fields', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({
          name: 'Incomplete Local Election',
          category: 'Local',
          start_time: FUTURE_START,
          end_time: FUTURE_END,
          municipality: 'PMC',
          // missing village, ward, constituency
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });
  });
});

// ── GET /api/v1/admin/elections ───────────────────────────────────────────────

describe('GET /api/v1/admin/elections', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return paginated list with total count', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ total: '3' }] } as QueryResult) // count
      .mockResolvedValueOnce({ rows: [MOCK_ELECTION] } as QueryResult); // list

    const response = await request(app)
      .get('/api/v1/admin/elections')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      elections: expect.any(Array),
      total: 3,
      page: 1,
      limit: 20,
    });
  });

  it('should respect page and limit query params', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ total: '50' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections?page=3&limit=10')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body.page).toBe(3);
    expect(response.body.limit).toBe(10);
  });

  it('should filter by status when status query param is provided', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ total: '1' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ ...MOCK_ELECTION, status: 'published' }] } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections?status=published')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    // Verify SQL includes WHERE status = $1
    const countQuerySql = vi.mocked(db.query).mock.calls[0]?.[0] as string;
    expect(countQuerySql).toContain('status');
    const countQueryVals = vi.mocked(db.query).mock.calls[0]?.[1] as unknown[];
    expect(countQueryVals).toContain('published');
  });

  it('should reject invalid status filter with 400', async () => {
    const response = await request(app)
      .get('/api/v1/admin/elections?status=invalid_status')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INVALID_STATUS_FILTER');
  });

  it('should cap limit at 100', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ total: '5' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections?limit=999')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body.limit).toBe(100);
  });

  it('should default page to 1 when not provided', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ total: '0' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body.page).toBe(1);
  });
});

// ── GET /api/v1/admin/elections/:id ──────────────────────────────────────────

describe('GET /api/v1/admin/elections/:id', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return the full election record when found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [MOCK_ELECTION],
    } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body.id).toBe('election-uuid-001');
    expect(response.body.name).toBe('General Election 2025');
    expect(response.body.status).toBe('draft');
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [],
    } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections/non-existent-uuid')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });
});

// ── PUT /api/v1/admin/elections/:id ──────────────────────────────────────────

describe('PUT /api/v1/admin/elections/:id', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should update a draft election and return updated record', async () => {
    const updatedElection = { ...MOCK_ELECTION, name: 'Updated Election Name' };

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [MOCK_ELECTION] } as QueryResult) // SELECT current
      .mockResolvedValueOnce({ rows: [updatedElection] } as QueryResult); // UPDATE RETURNING

    const response = await request(app)
      .put('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({ name: 'Updated Election Name' });

    expect(response.status).toBe(200);
    expect(response.body.name).toBe('Updated Election Name');
  });

  it('should return 409 when election is not in draft status', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ ...MOCK_ELECTION, status: 'published' }],
    } as QueryResult);

    const response = await request(app)
      .put('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({ name: 'Cannot Update' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ELECTION_NOT_DRAFT');
    expect(response.body.error).toContain('published');
  });

  it('should return 409 when election status is active', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ ...MOCK_ELECTION, status: 'active' }],
    } as QueryResult);

    const response = await request(app)
      .put('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({ name: 'Active Election Update' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ELECTION_NOT_DRAFT');
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .put('/api/v1/admin/elections/non-existent-uuid')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({ name: 'Ghost Election' });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should log ELECTION_UPDATED with before/after values to audit', async () => {
    const updatedElection = { ...MOCK_ELECTION, name: 'New Name' };

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [MOCK_ELECTION] } as QueryResult)
      .mockResolvedValueOnce({ rows: [updatedElection] } as QueryResult);

    await request(app)
      .put('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({ name: 'New Name' });

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'ELECTION_UPDATED',
        entity_type: 'election',
        entity_id: 'election-uuid-001',
        before_value: expect.objectContaining({ name: 'General Election 2025' }),
        after_value: expect.objectContaining({ name: 'New Name' }),
        result: 'success',
      }),
    );
  });

  it('should return 400 when end_time is before start_time in update', async () => {
    const start = new Date(Date.now() + 2 * 86400 * 1000).toISOString();
    const end   = new Date(Date.now() + 1 * 86400 * 1000).toISOString(); // earlier than start

    const response = await request(app)
      .put('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({ start_time: start, end_time: end });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 200 with current state when no fields to update are provided', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [MOCK_ELECTION],
    } as QueryResult);

    const response = await request(app)
      .put('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({}); // empty body

    expect(response.status).toBe(200);
  });
});

// ── DELETE /api/v1/admin/elections/:id ───────────────────────────────────────

describe('DELETE /api/v1/admin/elections/:id', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should soft-delete a draft election and return 200', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-001', name: 'Test', status: 'draft' }] } as QueryResult) // SELECT
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult); // UPDATE

    const response = await request(app)
      .delete('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body.id).toBe('election-uuid-001');
    expect(response.body.message).toContain('cancelled');
  });

  it('should return 409 when election is not in draft status', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-001', name: 'Published', status: 'published' }],
    } as QueryResult);

    const response = await request(app)
      .delete('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ELECTION_NOT_DRAFT');
    expect(response.body.error).toContain('published');
  });

  it('should return 409 when election status is active', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-001', name: 'Active', status: 'active' }],
    } as QueryResult);

    const response = await request(app)
      .delete('/api/v1/admin/elections/election-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ELECTION_NOT_DRAFT');
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .delete('/api/v1/admin/elections/non-existent-uuid')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should log ELECTION_DELETED to audit on success', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-del', name: 'To Delete', status: 'draft' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await request(app)
      .delete('/api/v1/admin/elections/election-uuid-del')
      .set('Authorization', 'Bearer fake.admin.token');

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'ELECTION_DELETED',
        entity_type: 'election',
        entity_id: 'election-uuid-del',
        before_value: expect.objectContaining({ status: 'draft' }),
        result: 'success',
      }),
    );
  });

  it('should not modify the DB when election is not found (no UPDATE called)', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    await request(app)
      .delete('/api/v1/admin/elections/ghost-uuid')
      .set('Authorization', 'Bearer fake.admin.token');

    // Only SELECT was called (once), no UPDATE
    expect(vi.mocked(db.query)).toHaveBeenCalledTimes(1);
  });
});
