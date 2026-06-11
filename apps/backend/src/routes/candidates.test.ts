import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { candidatesRouter } from './candidates';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import type { QueryResult } from 'pg';

/**
 * Unit tests for Candidate Management endpoints
 *
 * POST   /api/v1/admin/elections/:id/candidates        — Add candidate to election
 * GET    /api/v1/admin/elections/:id/candidates        — List candidates for election
 * DELETE /api/v1/admin/elections/:id/candidates/:cid  — Remove candidate (draft only)
 *
 * Requirements: 21.1–21.5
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

// ── Fixture data ──────────────────────────────────────────────────────────────

const ELECTION_DRAFT = {
  id: 'election-uuid-001',
  status: 'draft',
};

const ELECTION_PUBLISHED = {
  id: 'election-uuid-002',
  status: 'published',
};

const ELECTION_ACTIVE = {
  id: 'election-uuid-003',
  status: 'active',
};

const MOCK_CANDIDATE = {
  id: 'candidate-uuid-001',
  name: 'Priya Verma',
  party: 'National Progressive Party',
  symbol: 'lotus',
  bio: 'Experienced politician',
  photo_url: 'https://example.com/photo.jpg',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  election_candidate_id: 'ec-uuid-001',
  vote_count: 0,
  linked_at: new Date().toISOString(),
};

const VALID_ADD_BODY = {
  name: 'Priya Verma',
  party: 'National Progressive Party',
  symbol: 'lotus',
  bio: 'Experienced politician',
  photo_url: 'https://example.com/photo.jpg',
};

// ── App builder ───────────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  // Mount with :id param so mergeParams resolves correctly
  app.use('/api/v1/admin/elections/:id/candidates', candidatesRouter);
  app.use(errorHandler);
  return app;
}

// ── POST /api/v1/admin/elections/:id/candidates ───────────────────────────────

describe('POST /api/v1/admin/elections/:id/candidates', () => {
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

  it('should add a candidate to a draft election and return 201', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [ELECTION_DRAFT] } as QueryResult)          // SELECT election
      .mockResolvedValueOnce({ rows: [{ id: 'candidate-uuid-001' }] } as QueryResult) // INSERT candidate
      .mockResolvedValueOnce({ rows: [{ id: 'ec-uuid-001' }] } as QueryResult);  // INSERT election_candidates

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/candidates')
      .set('Authorization', 'Bearer fake.admin.token')
      .send(VALID_ADD_BODY);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      id: 'candidate-uuid-001',
      election_candidate_id: 'ec-uuid-001',
      name: 'Priya Verma',
      party: 'National Progressive Party',
      symbol: 'lotus',
    });
  });

  it('should add a candidate to a published election and return 201', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [ELECTION_PUBLISHED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ id: 'candidate-uuid-002' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ id: 'ec-uuid-002' }] } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-002/candidates')
      .set('Authorization', 'Bearer fake.admin.token')
      .send({ name: 'Arjun Sharma', party: 'People\'s Party', symbol: 'hand' });

    expect(response.status).toBe(201);
  });

  it('should log CANDIDATE_ADDED to audit on success', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [ELECTION_DRAFT] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ id: 'candidate-uuid-001' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ id: 'ec-uuid-001' }] } as QueryResult);

    await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/candidates')
      .set('Authorization', 'Bearer fake.admin.token')
      .send(VALID_ADD_BODY);

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'admin-uuid-001',
        user_role: 'admin',
        action_type: 'CANDIDATE_ADDED',
        entity_type: 'election_candidate',
        result: 'success',
      }),
    );
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/non-existent-uuid/candidates')
      .set('Authorization', 'Bearer fake.admin.token')
      .send(VALID_ADD_BODY);

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return 409 when election status is active', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [ELECTION_ACTIVE] } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-003/candidates')
      .set('Authorization', 'Bearer fake.admin.token')
      .send(VALID_ADD_BODY);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ELECTION_NOT_EDITABLE');
  });

  it('should return 409 when election status is ended', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: 'election-uuid-004', status: 'ended' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-004/candidates')
      .set('Authorization', 'Bearer fake.admin.token')
      .send(VALID_ADD_BODY);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ELECTION_NOT_EDITABLE');
  });

  it('should return 409 when candidate is already linked', async () => {
    const uniqueViolationErr = Object.assign(new Error('duplicate key value'), { code: '23505' });

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [ELECTION_DRAFT] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ id: 'candidate-uuid-001' }] } as QueryResult)
      .mockRejectedValueOnce(uniqueViolationErr);

    const response = await request(app)
      .post('/api/v1/admin/elections/election-uuid-001/candidates')
      .set('Authorization', 'Bearer fake.admin.token')
      .send(VALID_ADD_BODY);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('CANDIDATE_ALREADY_LINKED');
  });

  describe('Validation errors', () => {
    it('should return 400 when name is missing', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections/election-uuid-001/candidates')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({ party: 'Some Party', symbol: 'star' });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'name' })]),
      );
    });

    it('should return 400 when party is missing', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections/election-uuid-001/candidates')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({ name: 'Test Candidate', symbol: 'star' });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'party' })]),
      );
    });

    it('should return 400 when symbol is missing', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections/election-uuid-001/candidates')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({ name: 'Test Candidate', party: 'Some Party' });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'symbol' })]),
      );
    });

    it('should return 400 when name exceeds 255 characters', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections/election-uuid-001/candidates')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({ name: 'A'.repeat(256), party: 'Some Party', symbol: 'star' });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should return 400 when symbol exceeds 100 characters', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections/election-uuid-001/candidates')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({ name: 'Test', party: 'Some Party', symbol: 'S'.repeat(101) });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should return 400 when photo_url is not a valid URL', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections/election-uuid-001/candidates')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({ name: 'Test', party: 'Some Party', symbol: 'star', photo_url: 'not-a-url' });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'photo_url' })]),
      );
    });

    it('should return 400 when bio exceeds 5000 characters', async () => {
      const response = await request(app)
        .post('/api/v1/admin/elections/election-uuid-001/candidates')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({ name: 'Test', party: 'Some Party', symbol: 'star', bio: 'B'.repeat(5001) });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should succeed when bio and photo_url are omitted (optional fields)', async () => {
      vi.mocked(db.query)
        .mockResolvedValueOnce({ rows: [ELECTION_DRAFT] } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'candidate-uuid-new' }] } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'ec-uuid-new' }] } as QueryResult);

      const response = await request(app)
        .post('/api/v1/admin/elections/election-uuid-001/candidates')
        .set('Authorization', 'Bearer fake.admin.token')
        .send({ name: 'Minimal Candidate', party: 'Some Party', symbol: 'star' });

      expect(response.status).toBe(201);
      expect(response.body.bio).toBeNull();
      expect(response.body.photo_url).toBeNull();
    });
  });
});

// ── GET /api/v1/admin/elections/:id/candidates ────────────────────────────────

describe('GET /api/v1/admin/elections/:id/candidates', () => {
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

  it('should return list of candidates for an election', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-001' }] } as QueryResult) // election check
      .mockResolvedValueOnce({ rows: [MOCK_CANDIDATE] } as QueryResult);              // candidates list

    const response = await request(app)
      .get('/api/v1/admin/elections/election-uuid-001/candidates')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      election_id: 'election-uuid-001',
      candidates: expect.any(Array),
      total: 1,
    });
    expect(response.body.candidates[0]).toMatchObject({
      name: 'Priya Verma',
      party: 'National Progressive Party',
    });
  });

  it('should return empty candidates array when election has no candidates', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-001' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections/election-uuid-001/candidates')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body.candidates).toEqual([]);
    expect(response.body.total).toBe(0);
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections/non-existent-uuid/candidates')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return multiple candidates in created order', async () => {
    const candidates = [
      { ...MOCK_CANDIDATE, id: 'candidate-1', name: 'First Candidate' },
      { ...MOCK_CANDIDATE, id: 'candidate-2', name: 'Second Candidate' },
      { ...MOCK_CANDIDATE, id: 'candidate-3', name: 'Third Candidate' },
    ];

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: 'election-uuid-001' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: candidates } as QueryResult);

    const response = await request(app)
      .get('/api/v1/admin/elections/election-uuid-001/candidates')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(3);
    expect(response.body.candidates).toHaveLength(3);
  });
});

// ── DELETE /api/v1/admin/elections/:id/candidates/:candidateId ────────────────

describe('DELETE /api/v1/admin/elections/:id/candidates/:candidateId', () => {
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

  it('should remove candidate from a draft election and return 200', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [ELECTION_DRAFT] } as QueryResult)              // SELECT election
      .mockResolvedValueOnce({                                                         // SELECT link
        rows: [{ id: 'ec-uuid-001', candidate_id: 'candidate-uuid-001', name: 'Priya Verma' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);   // DELETE

    const response = await request(app)
      .delete('/api/v1/admin/elections/election-uuid-001/candidates/candidate-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      message: expect.stringContaining('removed'),
      election_id: 'election-uuid-001',
      candidate_id: 'candidate-uuid-001',
    });
  });

  it('should log CANDIDATE_REMOVED to audit on success', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [ELECTION_DRAFT] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ id: 'ec-uuid-001', candidate_id: 'candidate-uuid-001', name: 'Priya Verma' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await request(app)
      .delete('/api/v1/admin/elections/election-uuid-001/candidates/candidate-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    const { auditLog } = await import('../lib/audit');
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'admin-uuid-001',
        user_role: 'admin',
        action_type: 'CANDIDATE_REMOVED',
        entity_type: 'election_candidate',
        entity_id: 'ec-uuid-001',
        before_value: expect.objectContaining({
          election_id: 'election-uuid-001',
          candidate_id: 'candidate-uuid-001',
          name: 'Priya Verma',
        }),
        after_value: null,
        result: 'success',
      }),
    );
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .delete('/api/v1/admin/elections/non-existent-uuid/candidates/candidate-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return 409 when election is published (not draft)', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [ELECTION_PUBLISHED] } as QueryResult);

    const response = await request(app)
      .delete('/api/v1/admin/elections/election-uuid-002/candidates/candidate-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ELECTION_NOT_EDITABLE');
    expect(response.body.error).toContain('published');
  });

  it('should return 409 when election is active', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [ELECTION_ACTIVE] } as QueryResult);

    const response = await request(app)
      .delete('/api/v1/admin/elections/election-uuid-003/candidates/candidate-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ELECTION_NOT_EDITABLE');
  });

  it('should return 404 when candidate is not linked to the election', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [ELECTION_DRAFT] } as QueryResult) // election exists
      .mockResolvedValueOnce({ rows: [] } as QueryResult);               // link not found

    const response = await request(app)
      .delete('/api/v1/admin/elections/election-uuid-001/candidates/unlinked-candidate-uuid')
      .set('Authorization', 'Bearer fake.admin.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('CANDIDATE_NOT_FOUND');
  });

  it('should not call DELETE when election is not found (no queries beyond SELECT election)', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    await request(app)
      .delete('/api/v1/admin/elections/ghost-election/candidates/candidate-uuid-001')
      .set('Authorization', 'Bearer fake.admin.token');

    // Only 1 query: the election SELECT. No DELETE attempted.
    expect(vi.mocked(db.query)).toHaveBeenCalledTimes(1);
  });
});
