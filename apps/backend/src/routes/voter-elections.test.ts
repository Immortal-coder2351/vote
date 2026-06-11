import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { voterElectionsRouter } from './voter-elections';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import { auditLog } from '../lib/audit';
import type { QueryResult } from 'pg';

/**
 * Unit tests for voter-scoped elections list endpoint
 *
 * GET /api/v1/elections — Returns elections the authenticated voter is eligible for,
 *                         filtered by location (National/State/Local), paginated.
 *
 * Requirements: 15.1–15.5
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

// Mock auth so tests can control the authenticated voter
vi.mock('../lib/auth', () => {
  const validateJWT = vi.fn((_req: any, _res: any, next: any) => {
    _req.user = { id: 'voter-uuid-001', role: 'voter', jti: 'jti-voter-001' };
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

// ── Fixtures ──────────────────────────────────────────────────────────────────

const NOW = new Date();
const START = new Date(NOW.getTime() + 86400 * 1000).toISOString();  // +1 day
const END   = new Date(NOW.getTime() + 2 * 86400 * 1000).toISOString(); // +2 days

const VOTER_LOCATION = {
  state: 'Maharashtra',
  district: 'Pune',
  municipality: 'Pune Municipal Corporation',
  constituency: 'Kasba',
};

const NATIONAL_ELECTION = {
  id: 'election-national-001',
  name: 'General Election 2025',
  description: 'National election',
  category: 'National',
  status: 'active',
  start_time: START,
  end_time: END,
  state: null,
  district: null,
  municipality: null,
  constituency: null,
  total_votes: 1000,
};

const STATE_ELECTION = {
  id: 'election-state-001',
  name: 'Maharashtra Assembly Election 2025',
  description: 'State election',
  category: 'State',
  status: 'published',
  start_time: START,
  end_time: END,
  state: 'Maharashtra',
  district: 'Pune',
  municipality: null,
  constituency: null,
  total_votes: 500,
};

const LOCAL_ELECTION = {
  id: 'election-local-001',
  name: 'Pune Municipal Corporation Election 2025',
  description: 'Local election',
  category: 'Local',
  status: 'published',
  start_time: START,
  end_time: END,
  state: 'Maharashtra',
  district: 'Pune',
  municipality: 'Pune Municipal Corporation',
  constituency: 'Kasba',
  total_votes: 200,
};

// ── App builder ───────────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  app.use('/api/v1/elections', voterElectionsRouter);
  app.use(errorHandler);
  return app;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Set up the standard 3-query mock sequence:
 * 1. voters lookup → voterLocation
 * 2. COUNT query   → total
 * 3. elections list → rows
 * 4. vote_cast_status → hasVoted rows (optional override)
 */
function mockStandardQueries(
  elections: object[],
  total = elections.length,
  vcsRows: object[] = [],
): void {
  vi.mocked(db.query)
    .mockResolvedValueOnce({ rows: [VOTER_LOCATION] } as QueryResult)               // voter profile
    .mockResolvedValueOnce({ rows: [{ total: String(total) }] } as QueryResult)     // count
    .mockResolvedValueOnce({ rows: elections } as QueryResult)                       // elections list
    .mockResolvedValueOnce({ rows: vcsRows } as QueryResult);                        // vote_cast_status
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('GET /api/v1/elections (voter-scoped)', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset db.query mock implementation to prevent bleed between tests
    vi.mocked(db.query).mockReset();
    // Ensure auditLog.create always returns a Promise (errorHandler uses .catch())
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Response shape ──────────────────────────────────────────────────────────

  it('should return 200 with elections, total, page, and limit', async () => {
    mockStandardQueries([NATIONAL_ELECTION]);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      elections: expect.any(Array),
      total: 1,
      page: 1,
      limit: 20,
    });
  });

  it('should include has_voted=false when voter has not voted', async () => {
    mockStandardQueries([NATIONAL_ELECTION], 1, []);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.elections[0]).toMatchObject({
      id: 'election-national-001',
      has_voted: false,
    });
  });

  it('should include has_voted=true when voter has already voted', async () => {
    mockStandardQueries(
      [NATIONAL_ELECTION],
      1,
      [{ election_id: 'election-national-001', has_voted: true }],
    );

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.elections[0].has_voted).toBe(true);
  });

  it('should return election fields: id, name, description, category, status, start_time, end_time, total_votes', async () => {
    mockStandardQueries([NATIONAL_ELECTION]);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    const election = res.body.elections[0];
    expect(election).toHaveProperty('id');
    expect(election).toHaveProperty('name');
    expect(election).toHaveProperty('description');
    expect(election).toHaveProperty('category');
    expect(election).toHaveProperty('status');
    expect(election).toHaveProperty('start_time');
    expect(election).toHaveProperty('end_time');
    expect(election).toHaveProperty('total_votes');
    expect(election).toHaveProperty('has_voted');
  });

  // ── Pagination ──────────────────────────────────────────────────────────────

  it('should default to page=1 and limit=20', async () => {
    mockStandardQueries([], 0);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.page).toBe(1);
    expect(res.body.limit).toBe(20);
  });

  it('should respect page and limit query params', async () => {
    mockStandardQueries([], 50);

    const res = await request(app)
      .get('/api/v1/elections?page=3&limit=10')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.page).toBe(3);
    expect(res.body.limit).toBe(10);
  });

  it('should cap limit at 100', async () => {
    mockStandardQueries([], 0);

    const res = await request(app)
      .get('/api/v1/elections?limit=9999')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(100);
  });

  it('should floor page to 1 for invalid page values', async () => {
    mockStandardQueries([], 0);

    const res = await request(app)
      .get('/api/v1/elections?page=-5')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.page).toBe(1);
  });

  it('should pass correct LIMIT and OFFSET to the elections query', async () => {
    mockStandardQueries([], 50);

    await request(app)
      .get('/api/v1/elections?page=2&limit=10')
      .set('Authorization', 'Bearer fake.voter.token');

    // The 3rd db.query call is the elections list query
    const electionsQueryArgs = vi.mocked(db.query).mock.calls[2];
    const params = electionsQueryArgs?.[1] as unknown[];
    // $4 = limit (10), $5 = offset (10)
    expect(params).toContain(10);   // limit
    expect(params).toContain(10);   // offset = (2-1)*10 = 10
  });

  // ── Location eligibility ────────────────────────────────────────────────────

  it('should pass voter state, municipality, constituency to the eligibility SQL', async () => {
    mockStandardQueries([]);

    await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    // COUNT query (2nd call) and elections query (3rd call) both receive location params
    const countParams = vi.mocked(db.query).mock.calls[1]?.[1] as unknown[];
    expect(countParams).toContain('Maharashtra');                   // state
    expect(countParams).toContain('Pune Municipal Corporation');    // municipality
    expect(countParams).toContain('Kasba');                        // constituency
  });

  it('should return national election for any voter regardless of location', async () => {
    mockStandardQueries([NATIONAL_ELECTION]);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.body.elections).toHaveLength(1);
    expect(res.body.elections[0].category).toBe('National');
  });

  it('should return state election when voter state matches', async () => {
    mockStandardQueries([STATE_ELECTION]);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.body.elections).toHaveLength(1);
    expect(res.body.elections[0].category).toBe('State');
  });

  it('should return local election when voter municipality and constituency match', async () => {
    mockStandardQueries([LOCAL_ELECTION]);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.body.elections).toHaveLength(1);
    expect(res.body.elections[0].category).toBe('Local');
  });

  it('should return all three eligible elections together', async () => {
    mockStandardQueries(
      [NATIONAL_ELECTION, STATE_ELECTION, LOCAL_ELECTION],
      3,
      [{ election_id: 'election-national-001', has_voted: true }],
    );

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.body.total).toBe(3);
    expect(res.body.elections).toHaveLength(3);

    // has_voted populated correctly
    const national = res.body.elections.find((e: any) => e.id === 'election-national-001');
    const state    = res.body.elections.find((e: any) => e.id === 'election-state-001');
    expect(national.has_voted).toBe(true);
    expect(state.has_voted).toBe(false);
  });

  it('should return empty list when voter has no eligible elections', async () => {
    mockStandardQueries([], 0);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.elections).toHaveLength(0);
    expect(res.body.total).toBe(0);
  });

  // ── Voter not found ─────────────────────────────────────────────────────────

  it('should return 404 when voter profile is not found in the database', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult); // voters query returns nothing

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('VOTER_NOT_FOUND');
  });

  // ── Empty election list skips vote_cast_status query ───────────────────────

  it('should not query vote_cast_status when there are no eligible elections', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [VOTER_LOCATION] } as QueryResult) // voter profile
      .mockResolvedValueOnce({ rows: [{ total: '0' }] } as QueryResult)  // count
      .mockResolvedValueOnce({ rows: [] } as QueryResult);               // empty elections list

    await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    // Only 3 queries total (no 4th for vote_cast_status)
    expect(vi.mocked(db.query)).toHaveBeenCalledTimes(3);
  });

  // ── Voter with null location fields ────────────────────────────────────────

  it('should handle voter with null location fields gracefully', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ state: null, district: null, municipality: null, constituency: null }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ total: '1' }] } as QueryResult)
      .mockResolvedValueOnce({ rows: [NATIONAL_ELECTION] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const res = await request(app)
      .get('/api/v1/elections')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    // National elections still returned even with null location
    expect(res.body.elections).toHaveLength(1);
  });
});
