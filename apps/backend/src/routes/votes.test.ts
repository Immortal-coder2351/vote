import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { votesRouter } from './votes';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import { auditLog } from '../lib/audit';
import type { QueryResult } from 'pg';

/**
 * Unit tests for vote eligibility check endpoint
 *
 * GET /api/v1/votes/eligibility/:electionId
 *
 * Checks all 5 conditions conjunctively:
 *   1. registration_status = 'approved'
 *   2. All 4 verifications complete (aadhaar + pan + face + voter_id)
 *   3. Election status = 'active'
 *   4. has_voted = false (or no row exists)
 *   5. Location eligibility (National | State match | Local match)
 *
 * Requirements: 16.1–16.5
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

const ELECTION_ID = 'election-active-001';

/** Fully approved voter with all verifications and location set */
const APPROVED_VOTER = {
  registration_status: 'approved',
  state: 'Maharashtra',
  district: 'Pune',
  municipality: 'Pune Municipal Corporation',
  constituency: 'Kasba',
};

/** All 4 verifications complete */
const ALL_VERIFIED = {
  aadhaar_verified: true,
  pan_verified: true,
  face_verified: true,
  voter_id_verified: true,
};

/** Active National election */
const NATIONAL_ELECTION_ACTIVE = {
  id: ELECTION_ID,
  status: 'active',
  category: 'National',
  state: null,
  municipality: null,
  constituency: null,
};

/** Active State election matching voter */
const STATE_ELECTION_ACTIVE = {
  id: ELECTION_ID,
  status: 'active',
  category: 'State',
  state: 'Maharashtra',
  municipality: null,
  constituency: null,
};

/** Active Local election matching voter */
const LOCAL_ELECTION_ACTIVE = {
  id: ELECTION_ID,
  status: 'active',
  category: 'Local',
  state: 'Maharashtra',
  municipality: 'Pune Municipal Corporation',
  constituency: 'Kasba',
};

// ── App builder ───────────────────────────────────────────────────────────────

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.headers['x-request-id'] = req.headers['x-request-id'] ?? 'test-request-id';
    next();
  });
  app.use('/api/v1/votes', votesRouter);
  app.use(errorHandler);
  return app;
}

// ── Mock helpers ──────────────────────────────────────────────────────────────

/**
 * Set up the standard 4-query mock sequence:
 * 1. voters lookup
 * 2. voter_verifications lookup
 * 3. elections lookup
 * 4. vote_cast_status lookup
 */
function mockEligibilityQueries(
  voter: object,
  verifications: object | null,
  election: object | null,
  vcsRow: object | null = null,
): void {
  const dbMock = vi.mocked(db.query);

  // Query 1: voters
  dbMock.mockResolvedValueOnce({ rows: [voter] } as QueryResult);

  // Query 2: voter_verifications (empty rows if null — simulates no record)
  dbMock.mockResolvedValueOnce({
    rows: verifications ? [verifications] : [],
  } as QueryResult);

  // Query 3: elections
  dbMock.mockResolvedValueOnce({
    rows: election ? [election] : [],
  } as QueryResult);

  // Query 4: vote_cast_status
  dbMock.mockResolvedValueOnce({
    rows: vcsRow ? [vcsRow] : [],
  } as QueryResult);
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('GET /api/v1/votes/eligibility/:electionId', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.query).mockReset();
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Happy path — all conditions pass ───────────────────────────────────────

  it('should return eligible=true with all conditions true for a valid national election voter', async () => {
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      eligible: true,
      conditions: {
        registration_approved: true,
        all_verified: true,
        election_active: true,
        not_yet_voted: true,
        location_eligible: true,
      },
      failed_condition: null,
    });
  });

  it('should return eligible=true for state election when voter state matches', async () => {
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, STATE_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(true);
    expect(res.body.conditions.location_eligible).toBe(true);
    expect(res.body.failed_condition).toBeNull();
  });

  it('should return eligible=true for local election when voter municipality and constituency match', async () => {
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, LOCAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(true);
    expect(res.body.conditions.location_eligible).toBe(true);
  });

  it('should return eligible=true when no vote_cast_status row exists (voter has not voted)', async () => {
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, NATIONAL_ELECTION_ACTIVE, null);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(true);
    expect(res.body.conditions.not_yet_voted).toBe(true);
  });

  // ── Condition 1: registration_approved ────────────────────────────────────

  it('should fail registration_approved when voter status is pending', async () => {
    const pendingVoter = { ...APPROVED_VOTER, registration_status: 'pending' };
    mockEligibilityQueries(pendingVoter, ALL_VERIFIED, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(false);
    expect(res.body.conditions.registration_approved).toBe(false);
    expect(res.body.failed_condition).toBe('registration_approved');
  });

  it('should fail registration_approved when voter status is rejected', async () => {
    const rejectedVoter = { ...APPROVED_VOTER, registration_status: 'rejected' };
    mockEligibilityQueries(rejectedVoter, ALL_VERIFIED, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(false);
    expect(res.body.conditions.registration_approved).toBe(false);
    expect(res.body.failed_condition).toBe('registration_approved');
  });

  // ── Condition 2: all_verified ──────────────────────────────────────────────

  it('should fail all_verified when aadhaar_verified is false', async () => {
    const partialVerif = { ...ALL_VERIFIED, aadhaar_verified: false };
    mockEligibilityQueries(APPROVED_VOTER, partialVerif, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(false);
    expect(res.body.conditions.all_verified).toBe(false);
    expect(res.body.failed_condition).toBe('all_verified');
  });

  it('should fail all_verified when pan_verified is false', async () => {
    const partialVerif = { ...ALL_VERIFIED, pan_verified: false };
    mockEligibilityQueries(APPROVED_VOTER, partialVerif, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.all_verified).toBe(false);
    expect(res.body.failed_condition).toBe('all_verified');
  });

  it('should fail all_verified when face_verified is false', async () => {
    const partialVerif = { ...ALL_VERIFIED, face_verified: false };
    mockEligibilityQueries(APPROVED_VOTER, partialVerif, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.all_verified).toBe(false);
    expect(res.body.failed_condition).toBe('all_verified');
  });

  it('should fail all_verified when voter_id_verified is false', async () => {
    const partialVerif = { ...ALL_VERIFIED, voter_id_verified: false };
    mockEligibilityQueries(APPROVED_VOTER, partialVerif, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.all_verified).toBe(false);
    expect(res.body.failed_condition).toBe('all_verified');
  });

  it('should fail all_verified when voter_verifications row does not exist', async () => {
    mockEligibilityQueries(APPROVED_VOTER, null, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.all_verified).toBe(false);
  });

  // ── Condition 3: election_active ───────────────────────────────────────────

  it('should fail election_active when election status is draft', async () => {
    const draftElection = { ...NATIONAL_ELECTION_ACTIVE, status: 'draft' };
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, draftElection);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(false);
    expect(res.body.conditions.election_active).toBe(false);
    expect(res.body.failed_condition).toBe('election_active');
  });

  it('should fail election_active when election status is published', async () => {
    const publishedElection = { ...NATIONAL_ELECTION_ACTIVE, status: 'published' };
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, publishedElection);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.election_active).toBe(false);
    expect(res.body.failed_condition).toBe('election_active');
  });

  it('should fail election_active when election status is ended', async () => {
    const endedElection = { ...NATIONAL_ELECTION_ACTIVE, status: 'ended' };
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, endedElection);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.election_active).toBe(false);
    expect(res.body.failed_condition).toBe('election_active');
  });

  it('should fail election_active when election status is suspended', async () => {
    const suspendedElection = { ...NATIONAL_ELECTION_ACTIVE, status: 'suspended' };
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, suspendedElection);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.election_active).toBe(false);
  });

  // ── Condition 4: not_yet_voted ─────────────────────────────────────────────

  it('should fail not_yet_voted when has_voted = true', async () => {
    mockEligibilityQueries(
      APPROVED_VOTER,
      ALL_VERIFIED,
      NATIONAL_ELECTION_ACTIVE,
      { has_voted: true },
    );

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(false);
    expect(res.body.conditions.not_yet_voted).toBe(false);
    expect(res.body.failed_condition).toBe('not_yet_voted');
  });

  it('should pass not_yet_voted when has_voted = false (row exists but not voted)', async () => {
    mockEligibilityQueries(
      APPROVED_VOTER,
      ALL_VERIFIED,
      NATIONAL_ELECTION_ACTIVE,
      { has_voted: false },
    );

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.not_yet_voted).toBe(true);
  });

  // ── Condition 5: location_eligible ────────────────────────────────────────

  it('should fail location_eligible for state election when voter state does not match', async () => {
    const wrongStateElection = { ...STATE_ELECTION_ACTIVE, state: 'Karnataka' };
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, wrongStateElection);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(false);
    expect(res.body.conditions.location_eligible).toBe(false);
    expect(res.body.failed_condition).toBe('location_eligible');
  });

  it('should fail location_eligible for local election when municipality does not match', async () => {
    const wrongLocalElection = {
      ...LOCAL_ELECTION_ACTIVE,
      municipality: 'Other Municipality',
    };
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, wrongLocalElection);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.location_eligible).toBe(false);
    expect(res.body.failed_condition).toBe('location_eligible');
  });

  it('should fail location_eligible for local election when constituency does not match', async () => {
    const wrongLocalElection = {
      ...LOCAL_ELECTION_ACTIVE,
      constituency: 'Other Constituency',
    };
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, wrongLocalElection);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.location_eligible).toBe(false);
    expect(res.body.failed_condition).toBe('location_eligible');
  });

  it('should fail location_eligible for local election when voter municipality is null', async () => {
    const voterNoLocation = { ...APPROVED_VOTER, municipality: null, constituency: null };
    mockEligibilityQueries(voterNoLocation, ALL_VERIFIED, LOCAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.location_eligible).toBe(false);
  });

  it('should pass location_eligible for national election regardless of voter location', async () => {
    const voterNoLocation = {
      ...APPROVED_VOTER,
      state: null,
      municipality: null,
      constituency: null,
    };
    mockEligibilityQueries(voterNoLocation, ALL_VERIFIED, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.conditions.location_eligible).toBe(true);
  });

  // ── Multiple failing conditions ────────────────────────────────────────────

  it('should report the first failing condition when multiple conditions fail', async () => {
    const pendingVoter = { ...APPROVED_VOTER, registration_status: 'pending' };
    const draftElection = { ...NATIONAL_ELECTION_ACTIVE, status: 'draft' };
    mockEligibilityQueries(pendingVoter, ALL_VERIFIED, draftElection, { has_voted: true });

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(false);
    // registration_approved is checked first
    expect(res.body.failed_condition).toBe('registration_approved');
    expect(res.body.conditions.registration_approved).toBe(false);
    expect(res.body.conditions.election_active).toBe(false);
    expect(res.body.conditions.not_yet_voted).toBe(false);
  });

  // ── 404 cases ──────────────────────────────────────────────────────────────

  it('should return 404 when voter profile is not found', async () => {
    vi.mocked(db.query).mockResolvedValueOnce({ rows: [] } as QueryResult);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('VOTER_NOT_FOUND');
  });

  it('should return 404 when election is not found', async () => {
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [APPROVED_VOTER] } as QueryResult)  // voter
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)    // verifications
      .mockResolvedValueOnce({ rows: [] } as QueryResult);                // election not found

    const res = await request(app)
      .get('/api/v1/votes/eligibility/nonexistent-election-id')
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('ELECTION_NOT_FOUND');
  });

  // ── Response shape ─────────────────────────────────────────────────────────

  it('should always return 200 even when voter is ineligible', async () => {
    const rejectedVoter = { ...APPROVED_VOTER, registration_status: 'rejected' };
    mockEligibilityQueries(rejectedVoter, ALL_VERIFIED, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    // Returns 200, not 403
    expect(res.status).toBe(200);
    expect(res.body.eligible).toBe(false);
  });

  it('should include all 5 condition keys in response', async () => {
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.body.conditions).toHaveProperty('registration_approved');
    expect(res.body.conditions).toHaveProperty('all_verified');
    expect(res.body.conditions).toHaveProperty('election_active');
    expect(res.body.conditions).toHaveProperty('not_yet_voted');
    expect(res.body.conditions).toHaveProperty('location_eligible');
  });

  it('should have failed_condition = null when eligible=true', async () => {
    mockEligibilityQueries(APPROVED_VOTER, ALL_VERIFIED, NATIONAL_ELECTION_ACTIVE);

    const res = await request(app)
      .get(`/api/v1/votes/eligibility/${ELECTION_ID}`)
      .set('Authorization', 'Bearer fake.voter.token');

    expect(res.body.eligible).toBe(true);
    expect(res.body.failed_condition).toBeNull();
  });
});
