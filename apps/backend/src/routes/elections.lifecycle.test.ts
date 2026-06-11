import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { electionsRouter } from './elections';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import type { QueryResult } from 'pg';

/**
 * Unit tests for Election Lifecycle endpoints
 *
 * POST /api/v1/admin/elections/:id/publish  — draft → published
 * POST /api/v1/admin/elections/:id/suspend  — active → suspended
 * POST /api/v1/admin/elections/:id/resume   — suspended → active
 *
 * Requirements: 19.1–19.5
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

// ── POST /api/v1/admin/elections/:id/publish ─────────────────────────────────

describe('POST /api/v1/admin/elections/:id/publish', () => {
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

  it('should publish a draft election with candidates and return 200 with status=published', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-001', status: 'draft', name: 'Test Election' }] } as QueryResult) // SELECT election
      .mockResolvedValueOnce({ rows: [{ count: '3' }] } as QueryResult)  // COUNT candidates
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult); // UPDATE

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: 'election-uuid-001', status: 'published' });
  });

  it('should set status to published in the UPDATE query', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-001', status: 'draft', name: 'Test' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '1' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    const updateCall = vi.mocked(db.query).mock.calls[2];
    expect(updateCall?.[0]).toContain("'published'");
  });

  it('should log ELECTION_PUBLISHED to audit on success', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-001', status: 'draft', name: 'Test' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '2' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'admin-uuid-001',
        user_role: 'admin',
        action_type: 'ELECTION_PUBLISHED',
        entity_type: 'election',
        entity_id: 'election-uuid-001',
        before_value: { status: 'draft' },
        after_value: { status: 'published' },
        result: 'success',
      }),
    );
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/non-existent/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to publish a published election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-001', status: 'published', name: 'Already Published' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
    expect(response.body.error).toContain('published');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to publish an active election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-001', status: 'active', name: 'Active Election' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to publish a suspended election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-001', status: 'suspended', name: 'Suspended Election' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('should return 409 NO_CANDIDATES when draft election has no candidates', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-001', status: 'draft', name: 'No Candidates' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '0' }] } as QueryResult); // 0 candidates

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('NO_CANDIDATES');
  });

  it('should not call UPDATE when election is not in draft status', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-001', status: 'ended', name: 'Ended Election' }],
    } as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/publish')
      .set('Authorization', 'Bearer fake.admin.token');

    // Only the SELECT was called, no candidate count or UPDATE
    expect(vi.mocked(db.query)).toHaveBeenCalledTimes(1);
  });
});

// ── POST /api/v1/admin/elections/:id/suspend ─────────────────────────────────

describe('POST /api/v1/admin/elections/:id/suspend', () => {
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

  it('should suspend an active election and return 200 with status=suspended', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-002', status: 'active' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-002/suspend')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: 'election-uuid-002', status: 'suspended' });
  });

  it('should set status to suspended in the UPDATE query', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-002', status: 'active' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-002/suspend')
      .set('Authorization', 'Bearer fake.admin.token');

    const updateCall = vi.mocked(db.query).mock.calls[1];
    expect(updateCall?.[0]).toContain("'suspended'");
  });

  it('should log ELECTION_SUSPENDED to audit on success', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-002', status: 'active' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-002/suspend')
      .set('Authorization', 'Bearer fake.admin.token');

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'admin-uuid-001',
        user_role: 'admin',
        action_type: 'ELECTION_SUSPENDED',
        entity_type: 'election',
        entity_id: 'election-uuid-002',
        before_value: { status: 'active' },
        after_value: { status: 'suspended' },
        result: 'success',
      }),
    );
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/non-existent/suspend')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to suspend a draft election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-002', status: 'draft' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-002/suspend')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
    expect(response.body.error).toContain('draft');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to suspend a published election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-002', status: 'published' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-002/suspend')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to suspend an ended election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-002', status: 'ended' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-002/suspend')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to suspend an already-suspended election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-002', status: 'suspended' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-002/suspend')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
  });
});

// ── POST /api/v1/admin/elections/:id/resume ───────────────────────────────────

describe('POST /api/v1/admin/elections/:id/resume', () => {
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

  it('should resume a suspended election and return 200 with status=active', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-003', status: 'suspended' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: 'election-uuid-003', status: 'active' });
  });

  it('should set status to active in the UPDATE query', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-003', status: 'suspended' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    const updateCall = vi.mocked(db.query).mock.calls[1];
    expect(updateCall?.[0]).toContain("'active'");
  });

  it('should log ELECTION_RESUMED to audit on success', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-003', status: 'suspended' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'admin-uuid-001',
        user_role: 'admin',
        action_type: 'ELECTION_RESUMED',
        entity_type: 'election',
        entity_id: 'election-uuid-003',
        before_value: { status: 'suspended' },
        after_value: { status: 'active' },
        result: 'success',
      }),
    );
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/non-existent/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to resume a draft election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-003', status: 'draft' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
    expect(response.body.error).toContain('draft');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to resume an active election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-003', status: 'active' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to resume an ended election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-003', status: 'ended' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('should return 409 INVALID_STATUS_TRANSITION when trying to resume a published election', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-003', status: 'published' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('should not call UPDATE when election is not suspended', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-003', status: 'active' }],
    } as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/resume')
      .set('Authorization', 'Bearer fake.admin.token');

    // Only the SELECT was called
    expect(vi.mocked(db.query)).toHaveBeenCalledTimes(1);
  });
});
