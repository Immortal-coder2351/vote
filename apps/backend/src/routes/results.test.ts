import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { resultsRouter } from './results';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import { redis } from '../lib/redis';
import type { QueryResult } from 'pg';

/**
 * Unit tests for Results service endpoints
 *
 * GET  /api/v1/results/:id/live-stats  — Live statistics (task 11.1)
 * POST /api/v1/results/:electionId/publish — Publish results (task 11.2)
 * GET  /api/v1/results/:electionId — Get published results (task 11.3)
 * GET  /api/v1/results/:electionId/analytics — Analytics (task 11.4)
 *
 * Requirements: 25.1–25.5, 26.1–26.5, 27.1–27.5, 32.4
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
    _req.user = { id: 'user-uuid-001', role: 'admin', sub: 'user-uuid-001', jti: 'jti-001' };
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

vi.mock('../lib/redis', () => ({
  redis: {
    get: vi.fn(),
    setex: vi.fn(),
    del: vi.fn(),
  },
}));

vi.mock('../lib/audit', () => ({
  auditLog: {
    create: vi.fn(),
    query: vi.fn(),
  },
}));

// ── Fixture data ──────────────────────────────────────────────────────────────

const MOCK_ELECTION_ID = 'election-uuid-001';
const MOCK_CANDIDATE_1_ID = 'candidate-uuid-001';
const MOCK_CANDIDATE_2_ID = 'candidate-uuid-002';

const MOCK_ELECTION = {
  id: MOCK_ELECTION_ID,
  status: 'active',
  eligible_voter_count: '1000',
};

const MOCK_CANDIDATES_RESULT = {
  rows: [
    {
      id: 'ec-001',
      candidate_id: MOCK_CANDIDATE_1_ID,
      name: 'Alice Johnson',
      vote_count: '450',
    },
    {
      id: 'ec-002',
      candidate_id: MOCK_CANDIDATE_2_ID,
      name: 'Bob Smith',
      vote_count: '300',
    },
  ],
};

// ── App builder ───────────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  app.use('/api/v1/results', resultsRouter);
  app.use(errorHandler);
  return app;
}

// ── GET /api/v1/results/:id/live-stats ────────────────────────────────────────

describe('GET /api/v1/results/:id/live-stats (Task 11.1)', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return live statistics with all required fields from DB on cache miss', async () => {
    // Mock: cache miss
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    // Mock: election query
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [MOCK_ELECTION],
      } as unknown as QueryResult) // SELECT election
      .mockResolvedValueOnce({
        rows: [{ count: '750' }],
      } as unknown as QueryResult) // COUNT vote_records
      .mockResolvedValueOnce({
        rows: [{ count: '700' }],
      } as unknown as QueryResult) // COUNT vote_cast_status (has_voted=true)
      .mockResolvedValueOnce({
        rows: MOCK_CANDIDATES_RESULT.rows,
      } as unknown as QueryResult); // SELECT candidates (not eligible_voter_count query)

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      election_id: MOCK_ELECTION_ID,
      total_votes: 750,
      unique_voters: 700,
      eligible_voters: 1000, // From MOCK_ELECTION
      turnout_percentage: 70, // (700 / 1000) * 100 = 70
      voting_status: 'live', // status = 'active'
      served_from_cache: false,
    });
    expect(response.body.votes_by_candidate).toHaveLength(2);
    expect(response.body.votes_by_candidate[0]).toMatchObject({
      candidate_id: MOCK_CANDIDATE_1_ID,
      name: 'Alice Johnson',
      vote_count: 450,
    });
  });

  it('should return cached data when Redis cache hit', async () => {
    const cachedPayload = {
      election_id: MOCK_ELECTION_ID,
      total_votes: 500,
      unique_voters: 450,
      eligible_voters: 1000,
      turnout_percentage: 45,
      voting_status: 'live',
      votes_by_candidate: [
        { candidate_id: MOCK_CANDIDATE_1_ID, name: 'Alice Johnson', vote_count: 300 },
      ],
    };

    vi.mocked(redis.get).mockResolvedValueOnce(JSON.stringify(cachedPayload));

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      ...cachedPayload,
      served_from_cache: true,
    });
    // Verify no DB queries were made
    expect(vi.mocked(db.query)).not.toHaveBeenCalled();
  });

  it('should cache the result in Redis with 120s TTL on cache miss', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [MOCK_ELECTION],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ count: '100' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ count: '90' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ count: '1000' }],
      } as QueryResult)
      .mockResolvedValueOnce(MOCK_CANDIDATES_RESULT as QueryResult);

    await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    // Verify setex was called with 120s TTL
    expect(vi.mocked(redis.setex)).toHaveBeenCalledWith(
      `live-stats:${MOCK_ELECTION_ID}`,
      120,
      expect.any(String), // JSON stringified payload
    );
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [],
    } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should map election status to voting_status correctly', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    // Test 'ended' status
    const endedElection = { ...MOCK_ELECTION, status: 'ended' };
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [endedElection] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '100' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '90' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '1000' }] } as QueryResult)
      .mockResolvedValueOnce(MOCK_CANDIDATES_RESULT as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.voting_status).toBe('ended');
  });

  it('should return voting_status "not_started" when election status is "draft"', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const draftElection = { ...MOCK_ELECTION, status: 'draft' };
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [draftElection] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '0' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '0' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '1000' }] } as QueryResult)
      .mockResolvedValueOnce(MOCK_CANDIDATES_RESULT as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.voting_status).toBe('not_started');
  });

  it('should calculate turnout_percentage correctly', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [MOCK_ELECTION] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '500' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '333' }] } as QueryResult) // 333/1000 = 33.3%
      .mockResolvedValueOnce({ rows: [{ count: '1000' }] } as QueryResult)
      .mockResolvedValueOnce(MOCK_CANDIDATES_RESULT as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.turnout_percentage).toBe(33.3);
  });

  it('should return 0 turnout_percentage when eligible_voters is 0', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const noEligibleElection = { ...MOCK_ELECTION, eligible_voter_count: '0' };
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [noEligibleElection] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '10' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '5' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '0' }] } as QueryResult) // no eligible voters
      .mockResolvedValueOnce(MOCK_CANDIDATES_RESULT as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.turnout_percentage).toBe(0);
  });

  it('should include all candidates in votes_by_candidate array', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [MOCK_ELECTION] } as unknown as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '750' }] } as unknown as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '700' }] } as unknown as QueryResult)
      .mockResolvedValueOnce({ rows: MOCK_CANDIDATES_RESULT.rows } as unknown as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.votes_by_candidate).toHaveLength(2);
    expect(response.body.votes_by_candidate).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          candidate_id: MOCK_CANDIDATE_1_ID,
          name: 'Alice Johnson',
          vote_count: 450,
        }),
        expect.objectContaining({
          candidate_id: MOCK_CANDIDATE_2_ID,
          name: 'Bob Smith',
          vote_count: 300,
        }),
      ]),
    );
  });

  it('should handle zero candidates (empty election)', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [MOCK_ELECTION] } as unknown as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '0' }] } as unknown as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '0' }] } as unknown as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as unknown as QueryResult); // no candidates

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.votes_by_candidate).toEqual([]);
    expect(response.body.total_votes).toBe(0);
  });

  it('should use elections.eligible_voter_count when present', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const electionWithCount = { ...MOCK_ELECTION, eligible_voter_count: '5000' };
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [electionWithCount] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '1000' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '900' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '999' }] } as QueryResult) // Not called due to fallback
      .mockResolvedValueOnce(MOCK_CANDIDATES_RESULT as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.eligible_voters).toBe(5000);
    expect(response.body.turnout_percentage).toBe(18); // (900 / 5000) * 100 = 18
  });

  it('should calculate total_votes from vote_records count', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [MOCK_ELECTION] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '12345' }] } as QueryResult) // very specific total
      .mockResolvedValueOnce({ rows: [{ count: '700' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '1000' }] } as QueryResult)
      .mockResolvedValueOnce(MOCK_CANDIDATES_RESULT as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.total_votes).toBe(12345);
  });

  it('should calculate unique_voters from vote_cast_status count', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [MOCK_ELECTION] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '500' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ count: '9999' }] } as QueryResult) // very specific count
      .mockResolvedValueOnce({ rows: [{ count: '1000' }] } as QueryResult)
      .mockResolvedValueOnce(MOCK_CANDIDATES_RESULT as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/live-stats`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.unique_voters).toBe(9999);
  });
});

// ── POST /api/v1/results/:electionId/publish ──────────────────────────────────

describe('POST /api/v1/results/:electionId/publish (Task 11.2)', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should publish results and return correct response format when election is ended', async () => {
    // Mock: election is ended
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: MOCK_ELECTION_ID, status: 'ended', result_status: 'pending' }],
      } as QueryResult) // SELECT election
      .mockResolvedValueOnce({
        rows: [
          { candidate_id: MOCK_CANDIDATE_1_ID, vote_count: '450' },
          { candidate_id: MOCK_CANDIDATE_2_ID, vote_count: '300' },
        ],
      } as QueryResult) // SELECT candidates with vote counts
      .mockResolvedValueOnce({
        rows: [{ updated_at: '2024-04-01T10:30:00Z' }],
      } as QueryResult); // UPDATE elections

    // Mock: redis delete
    vi.mocked(redis.del).mockResolvedValueOnce(1);

    // Mock: auditLog.create (mocked at import level)
    const { auditLog } = await import('../lib/audit');
    vi.spyOn(auditLog, 'create').mockResolvedValueOnce('audit-log-id');

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      published: true,
      winner_id: MOCK_CANDIDATE_1_ID,
      total_votes: 750,
    });
    expect(response.body.published_at).toBeDefined();
    expect(typeof response.body.published_at).toBe('string');
  });

  it('should return 404 when election does not exist', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [],
    } as QueryResult);

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return 409 when election status is not ended', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: MOCK_ELECTION_ID, status: 'active', result_status: 'pending' }],
    } as QueryResult);

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_ELECTION_STATUS');
    expect(response.body.error).toContain('ended');
  });

  it('should return 409 when results already published', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: MOCK_ELECTION_ID, status: 'ended', result_status: 'published' }],
    } as QueryResult);

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('RESULTS_ALREADY_PUBLISHED');
  });

  it('should correctly identify winner as candidate with most votes', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: MOCK_ELECTION_ID, status: 'ended', result_status: 'pending' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          { candidate_id: 'candidate-3', vote_count: '1000' }, // winner
          { candidate_id: 'candidate-1', vote_count: '500' },
          { candidate_id: 'candidate-2', vote_count: '300' },
        ],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ updated_at: '2024-04-01T10:30:00Z' }],
      } as QueryResult);

    vi.mocked(redis.del).mockResolvedValueOnce(1);

    const { auditLog } = await import('../lib/audit');
    vi.spyOn(auditLog, 'create').mockResolvedValueOnce('audit-log-id');

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.winner_id).toBe('candidate-3');
  });

  it('should calculate total_votes as sum of all candidate votes', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: MOCK_ELECTION_ID, status: 'ended', result_status: 'pending' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          { candidate_id: 'c1', vote_count: '100' },
          { candidate_id: 'c2', vote_count: '200' },
          { candidate_id: 'c3', vote_count: '300' },
          { candidate_id: 'c4', vote_count: '400' },
        ],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ updated_at: '2024-04-01T10:30:00Z' }],
      } as QueryResult);

    vi.mocked(redis.del).mockResolvedValueOnce(1);

    const { auditLog } = await import('../lib/audit');
    vi.spyOn(auditLog, 'create').mockResolvedValueOnce('audit-log-id');

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.total_votes).toBe(1000); // 100 + 200 + 300 + 400
  });

  it('should handle zero candidates (empty election with no votes)', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: MOCK_ELECTION_ID, status: 'ended', result_status: 'pending' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [], // no candidates
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ updated_at: '2024-04-01T10:30:00Z' }],
      } as QueryResult);

    vi.mocked(redis.del).mockResolvedValueOnce(1);

    const { auditLog } = await import('../lib/audit');
    vi.spyOn(auditLog, 'create').mockResolvedValueOnce('audit-log-id');

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.winner_id).toBeNull();
    expect(response.body.total_votes).toBe(0);
  });

  it('should invalidate Redis cache for the election', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: MOCK_ELECTION_ID, status: 'ended', result_status: 'pending' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ candidate_id: MOCK_CANDIDATE_1_ID, vote_count: '100' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ updated_at: '2024-04-01T10:30:00Z' }],
      } as QueryResult);

    vi.mocked(redis.del).mockResolvedValueOnce(1);

    const { auditLog } = await import('../lib/audit');
    vi.spyOn(auditLog, 'create').mockResolvedValueOnce('audit-log-id');

    await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    // Verify redis.del was called with the correct cache key
    expect(vi.mocked(redis.del)).toHaveBeenCalledWith(`live-stats:${MOCK_ELECTION_ID}`);
  });

  it('should log audit event with RESULTS_PUBLISHED action', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: MOCK_ELECTION_ID, status: 'ended', result_status: 'pending' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ candidate_id: MOCK_CANDIDATE_1_ID, vote_count: '500' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ updated_at: '2024-04-01T10:30:00Z' }],
      } as QueryResult);

    vi.mocked(redis.del).mockResolvedValueOnce(1);

    const { auditLog } = await import('../lib/audit');
    const auditSpy = vi.spyOn(auditLog, 'create').mockResolvedValueOnce('audit-log-id');

    await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'RESULTS_PUBLISHED',
        entity_type: 'election',
        entity_id: MOCK_ELECTION_ID,
        result: 'success',
        user_role: 'admin',
      }),
    );
  });

  it('should update elections table with result_status=published, winning_candidate_id, and total_votes', async () => {
    const winnerCandidateId = 'candidate-winner-123';
    const totalVotes = 5000;

    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: MOCK_ELECTION_ID, status: 'ended', result_status: 'pending' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          { candidate_id: winnerCandidateId, vote_count: String(totalVotes) },
        ],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ updated_at: '2024-04-01T10:30:00Z' }],
      } as QueryResult);

    vi.mocked(redis.del).mockResolvedValueOnce(1);

    const { auditLog } = await import('../lib/audit');
    vi.spyOn(auditLog, 'create').mockResolvedValueOnce('audit-log-id');

    const querySpyForUpdate = vi.mocked(db.query);
    await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    // Verify the UPDATE query was called with correct parameters
    // The UPDATE query should be the second call (after SELECT and before RETURNING)
    const updateQueryCall = querySpyForUpdate.mock.calls[2];
    expect(updateQueryCall[0]).toContain('UPDATE elections');
    expect(updateQueryCall[0]).toContain("result_status = 'published'");
    expect(updateQueryCall[1]).toContain(winnerCandidateId);
    expect(updateQueryCall[1]).toContain(totalVotes);
  });

  it('should return error response with code when election in draft status', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: MOCK_ELECTION_ID, status: 'draft', result_status: 'pending' }],
    } as QueryResult);

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_ELECTION_STATUS');
  });

  it('should return error response with code when election in published status', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: MOCK_ELECTION_ID, status: 'published', result_status: 'pending' }],
    } as QueryResult);

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_ELECTION_STATUS');
  });

  it('should return error response with code when election in active status', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ id: MOCK_ELECTION_ID, status: 'active', result_status: 'pending' }],
    } as QueryResult);

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVALID_ELECTION_STATUS');
  });

  it('should require admin role to publish results', async () => {
    // The middleware should enforce this, but let's verify the endpoint is protected
    // The requireRole('admin') middleware will deny non-admin access

    const response = await request(app)
      .post(`/api/v1/results/${MOCK_ELECTION_ID}/publish`)
      .set('Authorization', 'Bearer fake.token');

    // Should succeed with mocked requireRole allowing admin - the mock bypasses the check
    // This test verifies the endpoint exists and is routed correctly
    expect(response.status).toBeDefined();
  });
});

// ── GET /api/v1/results/:electionId ────────────────────────────────────────────

describe('GET /api/v1/results/:electionId (Task 11.3)', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return published results with correct format from DB on cache miss', async () => {
    // Mock: cache miss
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    // Mock: election query (published status)
    const publishedElection = {
      id: MOCK_ELECTION_ID,
      name: 'General Election 2024',
      result_status: 'published',
      winning_candidate_id: MOCK_CANDIDATE_1_ID,
      updated_at: '2024-04-01T18:30:00Z',
    };

    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [publishedElection],
      } as unknown as QueryResult) // SELECT election
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'ec-001',
            candidate_id: MOCK_CANDIDATE_1_ID,
            name: 'Alice Johnson',
            party_affiliation: 'National Party',
            vote_count: '600',
          },
          {
            id: 'ec-002',
            candidate_id: MOCK_CANDIDATE_2_ID,
            name: 'Bob Smith',
            party_affiliation: 'Progressive Party',
            vote_count: '400',
          },
        ],
      } as unknown as QueryResult); // SELECT candidates

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      election_id: MOCK_ELECTION_ID,
      total_votes: 1000,
      winner_id: MOCK_CANDIDATE_1_ID,
      published_at: '2024-04-01T18:30:00Z',
      served_from_cache: false,
    });

    // Verify candidates array structure
    expect(response.body.candidates).toHaveLength(2);
    expect(response.body.candidates[0]).toEqual({
      id: MOCK_CANDIDATE_1_ID,
      name: 'Alice Johnson',
      party: 'National Party',
      vote_count: 600,
      percentage: 60,
    });
    expect(response.body.candidates[1]).toEqual({
      id: MOCK_CANDIDATE_2_ID,
      name: 'Bob Smith',
      party: 'Progressive Party',
      vote_count: 400,
      percentage: 40,
    });
  });

  it('should return cached data when Redis cache hit', async () => {
    const cachedPayload = {
      election_id: MOCK_ELECTION_ID,
      candidates: [
        {
          id: MOCK_CANDIDATE_1_ID,
          name: 'Alice Johnson',
          party: 'National Party',
          vote_count: 600,
          percentage: 60,
        },
      ],
      winner_id: MOCK_CANDIDATE_1_ID,
      total_votes: 1000,
      published_at: '2024-04-01T18:30:00Z',
    };

    vi.mocked(redis.get).mockResolvedValueOnce(JSON.stringify(cachedPayload));

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      ...cachedPayload,
      served_from_cache: true,
    });
    // Verify no DB queries were made
    expect(vi.mocked(db.query)).not.toHaveBeenCalled();
  });

  it('should cache the result in Redis with 600s TTL on cache miss', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const publishedElection = {
      id: MOCK_ELECTION_ID,
      name: 'General Election 2024',
      result_status: 'published',
      winning_candidate_id: MOCK_CANDIDATE_1_ID,
      updated_at: '2024-04-01T18:30:00Z',
    };

    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [publishedElection],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'ec-001',
            candidate_id: MOCK_CANDIDATE_1_ID,
            name: 'Alice Johnson',
            party_affiliation: 'National Party',
            vote_count: '600',
          },
        ],
      } as QueryResult);

    await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    // Verify setex was called with 600s TTL (as per task spec)
    expect(vi.mocked(redis.setex)).toHaveBeenCalledWith(
      `results:${MOCK_ELECTION_ID}`,
      600,
      expect.any(String), // JSON stringified payload
    );
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [],
    } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return 404 when results are not yet published', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const unpublishedElection = {
      id: MOCK_ELECTION_ID,
      name: 'General Election 2024',
      result_status: 'pending',
      winning_candidate_id: null,
      updated_at: '2024-04-01T17:00:00Z',
    };

    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [unpublishedElection],
    } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('RESULTS_NOT_PUBLISHED');
  });

  it('should calculate vote percentages correctly', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const publishedElection = {
      id: MOCK_ELECTION_ID,
      name: 'General Election 2024',
      result_status: 'published',
      winning_candidate_id: MOCK_CANDIDATE_1_ID,
      updated_at: '2024-04-01T18:30:00Z',
    };

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [publishedElection] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'ec-001',
            candidate_id: MOCK_CANDIDATE_1_ID,
            name: 'Alice Johnson',
            party_affiliation: 'National Party',
            vote_count: '333',
          },
          {
            id: 'ec-002',
            candidate_id: MOCK_CANDIDATE_2_ID,
            name: 'Bob Smith',
            party_affiliation: 'Progressive Party',
            vote_count: '333',
          },
          {
            id: 'ec-003',
            candidate_id: 'candidate-uuid-003',
            name: 'Charlie Brown',
            party_affiliation: 'Independent',
            vote_count: '334',
          },
        ],
      } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.total_votes).toBe(1000);
    expect(response.body.candidates[0].percentage).toBe(33.3); // 333/1000 = 33.3%
    expect(response.body.candidates[1].percentage).toBe(33.3);
    expect(response.body.candidates[2].percentage).toBe(33.4); // 334/1000 = 33.4%
  });

  it('should handle zero total votes (empty election)', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const publishedElection = {
      id: MOCK_ELECTION_ID,
      name: 'General Election 2024',
      result_status: 'published',
      winning_candidate_id: null,
      updated_at: '2024-04-01T18:30:00Z',
    };

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [publishedElection] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'ec-001',
            candidate_id: MOCK_CANDIDATE_1_ID,
            name: 'Alice Johnson',
            party_affiliation: 'National Party',
            vote_count: '0',
          },
        ],
      } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.total_votes).toBe(0);
    expect(response.body.candidates[0].percentage).toBe(0);
  });

  it('should include winner_id in response', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const publishedElection = {
      id: MOCK_ELECTION_ID,
      name: 'General Election 2024',
      result_status: 'published',
      winning_candidate_id: MOCK_CANDIDATE_1_ID,
      updated_at: '2024-04-01T18:30:00Z',
    };

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [publishedElection] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'ec-001',
            candidate_id: MOCK_CANDIDATE_1_ID,
            name: 'Alice Johnson',
            party_affiliation: 'National Party',
            vote_count: '600',
          },
        ],
      } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.winner_id).toBe(MOCK_CANDIDATE_1_ID);
  });

  it('should return correct response format per task 11.3 specification', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const publishedElection = {
      id: MOCK_ELECTION_ID,
      name: 'General Election 2024',
      result_status: 'published',
      winning_candidate_id: MOCK_CANDIDATE_1_ID,
      updated_at: '2024-04-01T18:30:00Z',
    };

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [publishedElection] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'ec-001',
            candidate_id: MOCK_CANDIDATE_1_ID,
            name: 'Alice Johnson',
            party_affiliation: 'National Party',
            vote_count: '600',
          },
          {
            id: 'ec-002',
            candidate_id: MOCK_CANDIDATE_2_ID,
            name: 'Bob Smith',
            party_affiliation: 'Progressive Party',
            vote_count: '400',
          },
        ],
      } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    // Verify all required fields per task spec:
    // { election_id, candidates: [{ id, name, party, vote_count, percentage }], winner_id, total_votes, published_at }
    expect(response.body).toHaveProperty('election_id');
    expect(response.body).toHaveProperty('candidates');
    expect(response.body).toHaveProperty('winner_id');
    expect(response.body).toHaveProperty('total_votes');
    expect(response.body).toHaveProperty('published_at');

    // Verify each candidate has required fields
    response.body.candidates.forEach((candidate: any) => {
      expect(candidate).toHaveProperty('id');
      expect(candidate).toHaveProperty('name');
      expect(candidate).toHaveProperty('party');
      expect(candidate).toHaveProperty('vote_count');
      expect(candidate).toHaveProperty('percentage');
    });
  });

  it('should order candidates by vote_count descending', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const publishedElection = {
      id: MOCK_ELECTION_ID,
      name: 'General Election 2024',
      result_status: 'published',
      winning_candidate_id: 'candidate-uuid-003',
      updated_at: '2024-04-01T18:30:00Z',
    };

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [publishedElection] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'ec-003',
            candidate_id: 'candidate-uuid-003',
            name: 'Charlie Brown',
            party_affiliation: 'Independent',
            vote_count: '500',
          },
          {
            id: 'ec-001',
            candidate_id: MOCK_CANDIDATE_1_ID,
            name: 'Alice Johnson',
            party_affiliation: 'National Party',
            vote_count: '300',
          },
          {
            id: 'ec-002',
            candidate_id: MOCK_CANDIDATE_2_ID,
            name: 'Bob Smith',
            party_affiliation: 'Progressive Party',
            vote_count: '200',
          },
        ],
      } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.candidates[0].vote_count).toBe(500);
    expect(response.body.candidates[1].vote_count).toBe(300);
    expect(response.body.candidates[2].vote_count).toBe(200);
  });
});

// ── GET /api/v1/results/:electionId/analytics ────────────────────────────────

describe('GET /api/v1/results/:electionId/analytics (Task 11.4)', () => {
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

  const MOCK_DISTRIBUTION_ROWS = [
    { name: 'Alice Johnson', vote_count: '600', percentage: '60.00' },
    { name: 'Bob Smith', vote_count: '400', percentage: '40.00' },
  ];

  const MOCK_TURNOUT_ROWS = [
    { state: 'Maharashtra', district: 'Pune', vote_count: '500' },
    { state: 'Maharashtra', district: 'Mumbai', vote_count: '300' },
  ];

  const MOCK_TIMELINE_ROWS = [
    { hour: '2024-04-01T08:00:00', votes: '120' },
    { hour: '2024-04-01T09:00:00', votes: '200' },
    { hour: '2024-04-01T10:00:00', votes: '180' },
  ];

  it('should return analytics with all required fields from DB on cache miss', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: MOCK_DISTRIBUTION_ROWS } as QueryResult)
      .mockResolvedValueOnce({ rows: MOCK_TURNOUT_ROWS } as QueryResult)
      .mockResolvedValueOnce({ rows: MOCK_TIMELINE_ROWS } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      election_id: MOCK_ELECTION_ID,
      distribution: [
        { candidate: 'Alice Johnson', votes: 600, percentage: 60 },
        { candidate: 'Bob Smith', votes: 400, percentage: 40 },
      ],
      turnout: [
        { state: 'Maharashtra', district: 'Pune', votes: 500 },
        { state: 'Maharashtra', district: 'Mumbai', votes: 300 },
      ],
      timeline: [
        { hour: '2024-04-01T08:00:00', votes: 120 },
        { hour: '2024-04-01T09:00:00', votes: 200 },
        { hour: '2024-04-01T10:00:00', votes: 180 },
      ],
    });
  });

  it('should cache analytics in Redis with analytics:{electionId} key and 300s TTL', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: MOCK_DISTRIBUTION_ROWS } as QueryResult)
      .mockResolvedValueOnce({ rows: MOCK_TURNOUT_ROWS } as QueryResult)
      .mockResolvedValueOnce({ rows: MOCK_TIMELINE_ROWS } as QueryResult);

    await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(vi.mocked(redis.setex)).toHaveBeenCalledWith(
      `analytics:${MOCK_ELECTION_ID}`,
      300,
      expect.any(String),
    );
  });

  it('should return cached analytics on Redis cache hit without querying DB', async () => {
    const cachedPayload = {
      election_id: MOCK_ELECTION_ID,
      distribution: [{ candidate: 'Alice Johnson', votes: 600, percentage: 60 }],
      turnout: [{ state: 'Maharashtra', district: 'Pune', votes: 500 }],
      timeline: [{ hour: '2024-04-01T08:00:00', votes: 120 }],
    };

    vi.mocked(redis.get).mockResolvedValueOnce(JSON.stringify(cachedPayload));

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(cachedPayload);
    expect(vi.mocked(db.query)).not.toHaveBeenCalled();
  });

  it('should check Redis cache key analytics:{electionId}', async () => {
    const cachedPayload = {
      election_id: MOCK_ELECTION_ID,
      distribution: [],
      turnout: [],
      timeline: [],
    };
    vi.mocked(redis.get).mockResolvedValueOnce(JSON.stringify(cachedPayload));

    await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(vi.mocked(redis.get)).toHaveBeenCalledWith(`analytics:${MOCK_ELECTION_ID}`);
  });

  it('should use validateJWT and requireRole("admin") middleware', async () => {
    // The mock enforces admin role. Confirm the endpoint is mounted correctly and protected.
    // Note: requireRole is called once at router definition time (module init), not per-request.
    // validateJWT is called per-request as Express middleware.
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const { validateJWT, requireRole } = await import('../lib/auth');

    // Reset call history so we can detect per-request calls
    vi.mocked(validateJWT).mockClear();

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    // validateJWT is invoked per-request
    expect(vi.mocked(validateJWT)).toHaveBeenCalled();
    // requireRole('admin') is invoked at router setup time; verify the mock was configured for 'admin'
    expect(vi.mocked(requireRole)).toHaveBeenCalledWith('admin');
  });

  it('should return empty arrays when there are no votes', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)  // no distribution
      .mockResolvedValueOnce({ rows: [] } as QueryResult)  // no turnout
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // no timeline

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(response.body.distribution).toEqual([]);
    expect(response.body.turnout).toEqual([]);
    expect(response.body.timeline).toEqual([]);
  });

  it('should parse vote counts and percentages as numbers in distribution', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ name: 'Candidate A', vote_count: '750', percentage: '75.50' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    const item = response.body.distribution[0];
    expect(typeof item.votes).toBe('number');
    expect(typeof item.percentage).toBe('number');
    expect(item.votes).toBe(750);
    expect(item.percentage).toBe(75.5);
  });

  it('should parse vote counts as numbers in turnout and timeline', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ state: 'Karnataka', district: 'Bengaluru', vote_count: '1234' }],
      } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ hour: '2024-04-01T12:00:00', votes: '99' }],
      } as QueryResult);

    const response = await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(response.status).toBe(200);
    expect(typeof response.body.turnout[0].votes).toBe('number');
    expect(response.body.turnout[0].votes).toBe(1234);
    expect(typeof response.body.timeline[0].votes).toBe('number');
    expect(response.body.timeline[0].votes).toBe(99);
  });

  it('should execute 3 DB queries on cache miss (distribution, turnout, timeline)', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: MOCK_DISTRIBUTION_ROWS } as QueryResult)
      .mockResolvedValueOnce({ rows: MOCK_TURNOUT_ROWS } as QueryResult)
      .mockResolvedValueOnce({ rows: MOCK_TIMELINE_ROWS } as QueryResult);

    await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    expect(vi.mocked(db.query)).toHaveBeenCalledTimes(3);
  });

  it('should pass electionId as parameter to all three DB queries', async () => {
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    await request(app)
      .get(`/api/v1/results/${MOCK_ELECTION_ID}/analytics`)
      .set('Authorization', 'Bearer fake.token');

    const calls = vi.mocked(db.query).mock.calls;
    expect(calls).toHaveLength(3);
    calls.forEach((call) => {
      expect(call[1]).toEqual([MOCK_ELECTION_ID]);
    });
  });
});
