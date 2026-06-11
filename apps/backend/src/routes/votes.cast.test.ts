import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { votesRouter } from './votes';
import { errorHandler } from '../lib/errors';
import type { QueryResult } from 'pg';

/**
 * Unit tests for POST /api/v1/votes/cast
 *
 * Covers:
 *  - Zod validation (missing/invalid fields)
 *  - Eligibility guard: voter not found, not approved, verifications incomplete
 *  - Eligibility guard: election not found, not active, location mismatch
 *  - Eligibility guard: already voted (pre-check)
 *  - Atomic transaction: success path returns { receipt_id, timestamp }
 *  - Atomic transaction: pg unique constraint (23505) → 409 ALREADY_VOTED
 *  - Device fingerprint upsert (with and without fingerprint)
 *  - Audit log: VOTE_CAST logged with election_id + receipt_id (no voter_id, no candidate_id)
 *
 * Requirements: 7.1–7.5, 8.2, 8.5, 9.2, 23.4, 23.5, 24.2–24.4
 */

// ── Mock state shared across tests ───────────────────────────────────────────

// The mock client is created fresh each test via a factory function
const mockClientQuery = vi.fn();
const mockClientRelease = vi.fn();

const mockClient = {
  query: mockClientQuery,
  release: mockClientRelease,
};

// ── Module mocks ──────────────────────────────────────────────────────────────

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
    connect: vi.fn(),
  },
}));

// ── Fixture data ──────────────────────────────────────────────────────────────

const VALID_BODY = {
  electionId: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  candidateId: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
  deviceFingerprint: 'fp-hash-abc123',
};

const VOTER_APPROVED = {
  registration_status: 'approved',
  state: 'Maharashtra',
  district: 'Pune',
  municipality: null,
  constituency: null,
};

const ALL_VERIFIED = {
  aadhaar_verified: true,
  pan_verified: true,
  face_verified: true,
  voter_id_verified: true,
};

const ELECTION_ACTIVE_NATIONAL = {
  id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  status: 'active',
  category: 'National',
  state: null,
  municipality: null,
  constituency: null,
};

/**
 * Set up mock client calls for the full success path.
 * Query sequence (called on the PoolClient):
 *   1. SELECT voters (registration_status, location fields)
 *   2. SELECT voter_verifications (4 booleans)
 *   3. SELECT elections (status, category, location)
 *   4. SELECT vote_cast_status (has_voted check)
 *   5. BEGIN
 *   6. INSERT vote_records
 *   7. UPDATE election_candidates
 *   8. INSERT/UPSERT vote_cast_status
 *   9. COMMIT
 *  10. INSERT/UPSERT device_fingerprints
 */
function setupSuccessQueries() {
  mockClientQuery
    .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)           // 1 voters
    .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)             // 2 verifications
    .mockResolvedValueOnce({ rows: [ELECTION_ACTIVE_NATIONAL] } as QueryResult) // 3 elections
    .mockResolvedValueOnce({ rows: [] } as QueryResult)                          // 4 vote_cast_status (no row)
    .mockResolvedValueOnce({ rows: [] } as QueryResult)                          // 5 BEGIN
    .mockResolvedValueOnce({ rows: [] } as QueryResult)                          // 6 INSERT vote_records
    .mockResolvedValueOnce({ rows: [] } as QueryResult)                          // 7 UPDATE election_candidates
    .mockResolvedValueOnce({ rows: [] } as QueryResult)                          // 8 UPSERT vote_cast_status
    .mockResolvedValueOnce({ rows: [] } as QueryResult)                          // 9 COMMIT
    .mockResolvedValueOnce({ rows: [] } as QueryResult);                         // 10 device_fingerprints
}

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

// ── POST /api/v1/votes/cast ───────────────────────────────────────────────────

describe('POST /api/v1/votes/cast', () => {
  let app: Application;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(async () => {
    vi.clearAllMocks();

    // Re-establish db.connect mock after clearAllMocks wipes implementations
    const { db } = await import('../lib/db');
    vi.mocked(db.connect).mockResolvedValue(mockClient as any);

    // Re-establish audit mock
    const { auditLog } = await import('../lib/audit');
    vi.mocked(auditLog.create).mockResolvedValue('audit-id-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Success path ────────────────────────────────────────────────────────────

  it('should return 200 with receipt_id and timestamp on success', async () => {
    setupSuccessQueries();

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      receipt_id: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      ),
      timestamp: expect.any(String),
    });
  });

  it('should release the pool client after a successful vote', async () => {
    setupSuccessQueries();

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(mockClientRelease).toHaveBeenCalledTimes(1);
  });

  it('should execute BEGIN and COMMIT inside the transaction', async () => {
    setupSuccessQueries();

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    const calls = mockClientQuery.mock.calls.map((c) =>
      typeof c[0] === 'string' ? c[0].trim() : '',
    );
    expect(calls).toContain('BEGIN');
    expect(calls).toContain('COMMIT');
  });

  it('should INSERT into vote_records with election_id, encrypted_vote containing candidateId, and receipt_id', async () => {
    setupSuccessQueries();

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    const insertVoteCall = mockClientQuery.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes('INSERT INTO vote_records'),
    );
    expect(insertVoteCall).toBeDefined();
    const params = insertVoteCall![1] as unknown[];
    // Param order: election_id, encrypted_vote, receipt_id
    expect(params[0]).toBe(VALID_BODY.electionId);
    const encryptedVote = JSON.parse(params[1] as string) as { candidateId: string; timestamp: string };
    expect(encryptedVote.candidateId).toBe(VALID_BODY.candidateId);
    expect(typeof encryptedVote.timestamp).toBe('string');
    // receipt_id is param[2] — must be a UUID v4
    expect(params[2]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it('should UPDATE election_candidates vote_count for the correct election and candidate', async () => {
    setupSuccessQueries();

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    const updateCall = mockClientQuery.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes('UPDATE election_candidates'),
    );
    expect(updateCall).toBeDefined();
    const params = updateCall![1] as unknown[];
    expect(params[0]).toBe(VALID_BODY.electionId);
    expect(params[1]).toBe(VALID_BODY.candidateId);
  });

  it('should UPSERT vote_cast_status with the voter_id and election_id', async () => {
    setupSuccessQueries();

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    // Find the vote_cast_status INSERT (not the SELECT) by looking for the ON CONFLICT clause
    const upsertCall = mockClientQuery.mock.calls.find(
      (c) =>
        typeof c[0] === 'string' &&
        c[0].includes('INSERT INTO vote_cast_status') &&
        c[0].includes('ON CONFLICT'),
    );
    expect(upsertCall).toBeDefined();
    const params = upsertCall![1] as unknown[];
    // voter_id = first param, election_id = second param
    expect(params[0]).toBe('voter-uuid-001');
    expect(params[1]).toBe(VALID_BODY.electionId);
  });

  // ── Audit log — anonymity requirement ───────────────────────────────────────

  it('should log VOTE_CAST with election_id and receipt_id — user_id must be null (anonymity)', async () => {
    setupSuccessQueries();

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    // Wait briefly for the fire-and-forget audit promise
    await new Promise((r) => setTimeout(r, 30));

    const { auditLog } = await import('../lib/audit');

    // Find the VOTE_CAST audit call (not the authorization_check call from requireRole)
    const calls = vi.mocked(auditLog.create).mock.calls;
    const voteCastCall = calls.find((c) => c[0].action_type === 'VOTE_CAST');
    expect(voteCastCall).toBeDefined();

    const entry = voteCastCall![0];
    expect(entry.action_type).toBe('VOTE_CAST');
    expect(entry.result).toBe('success');
    expect(entry.metadata).toMatchObject({
      election_id: VALID_BODY.electionId,
      receipt_id: expect.any(String),
    });

    // Anonymity: user_id intentionally null — must NOT link vote to voter
    expect(entry.user_id).toBeNull();

    // Anonymity: metadata must NOT contain candidateId
    const meta = entry.metadata as Record<string, unknown>;
    expect(meta).not.toHaveProperty('candidateId');
    expect(meta).not.toHaveProperty('candidate_id');
  });

  // ── Device fingerprint ──────────────────────────────────────────────────────

  it('should upsert device_fingerprints when deviceFingerprint is provided', async () => {
    setupSuccessQueries();

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    const fpCall = mockClientQuery.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes('device_fingerprints'),
    );
    expect(fpCall).toBeDefined();
    const params = fpCall![1] as unknown[];
    expect(params[0]).toBe(VALID_BODY.deviceFingerprint);
    expect(params[1]).toBe(VALID_BODY.electionId);
  });

  it('should skip device_fingerprints upsert when deviceFingerprint is omitted', async () => {
    // No device fingerprint — 9 calls instead of 10 (no device_fingerprints upsert)
    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ELECTION_ACTIVE_NATIONAL] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // vote_cast_status (no row)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // BEGIN
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // INSERT vote_records
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // UPDATE election_candidates
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // UPSERT vote_cast_status
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // COMMIT

    const body = { electionId: VALID_BODY.electionId, candidateId: VALID_BODY.candidateId };

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(body);

    expect(response.status).toBe(200);

    const fpCall = mockClientQuery.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes('device_fingerprints'),
    );
    expect(fpCall).toBeUndefined();
  });

  // ── Duplicate vote (race condition) ─────────────────────────────────────────

  it('should return 409 ALREADY_VOTED when pg unique constraint fires during transaction', async () => {
    const uniqueViolation = Object.assign(
      new Error('duplicate key value violates unique constraint'),
      { code: '23505' },
    );

    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ELECTION_ACTIVE_NATIONAL] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // vote_cast_status (no row)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // BEGIN
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // INSERT vote_records
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // UPDATE election_candidates
      .mockRejectedValueOnce(uniqueViolation)              // UPSERT vote_cast_status → duplicate
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // ROLLBACK

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ALREADY_VOTED');
  });

  it('should ROLLBACK when a transaction error occurs', async () => {
    const uniqueViolation = Object.assign(new Error('duplicate key value'), { code: '23505' });

    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ELECTION_ACTIVE_NATIONAL] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // vote_cast_status (no row)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // BEGIN
      .mockRejectedValueOnce(uniqueViolation)              // INSERT vote_records → error
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // ROLLBACK

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    const queryCalls = mockClientQuery.mock.calls.map((c) =>
      typeof c[0] === 'string' ? c[0].trim() : '',
    );
    expect(queryCalls).toContain('ROLLBACK');
  });

  it('should return 409 ALREADY_VOTED when pre-check shows voter has already voted', async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ELECTION_ACTIVE_NATIONAL] } as QueryResult)
      .mockResolvedValueOnce({ rows: [{ has_voted: true }] } as QueryResult); // already voted

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ALREADY_VOTED');
  });

  // ── Eligibility guards ──────────────────────────────────────────────────────

  it('should return 404 VOTER_NOT_FOUND when voter row does not exist', async () => {
    mockClientQuery.mockResolvedValueOnce({ rows: [] } as QueryResult); // voters not found

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('VOTER_NOT_FOUND');
  });

  it('should return 403 NOT_ELIGIBLE when voter registration_status is pending', async () => {
    mockClientQuery.mockResolvedValueOnce({
      rows: [{ ...VOTER_APPROVED, registration_status: 'pending' }],
    } as QueryResult);

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('NOT_ELIGIBLE');
  });

  it('should return 403 NOT_ELIGIBLE when identity verifications are incomplete', async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          {
            aadhaar_verified: true,
            pan_verified: false,
            face_verified: false,
            voter_id_verified: false,
          },
        ],
      } as QueryResult); // incomplete

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('NOT_ELIGIBLE');
  });

  it('should return 404 ELECTION_NOT_FOUND when election does not exist', async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // election not found

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ELECTION_NOT_FOUND');
  });

  it('should return 403 NOT_ELIGIBLE when election is not active (draft)', async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ ...ELECTION_ACTIVE_NATIONAL, status: 'draft' }],
      } as QueryResult);

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('NOT_ELIGIBLE');
  });

  it('should return 403 NOT_ELIGIBLE when election has ended', async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ ...ELECTION_ACTIVE_NATIONAL, status: 'ended' }],
      } as QueryResult);

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('NOT_ELIGIBLE');
  });

  it('should return 403 NOT_ELIGIBLE when voter is in wrong state for a State election', async () => {
    mockClientQuery
      .mockResolvedValueOnce({
        rows: [{ ...VOTER_APPROVED, state: 'Karnataka' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [{ ...ELECTION_ACTIVE_NATIONAL, category: 'State', state: 'Maharashtra' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // vote_cast_status

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('NOT_ELIGIBLE');
  });

  it('should return 403 NOT_ELIGIBLE when voter municipality does not match for Local election', async () => {
    mockClientQuery
      .mockResolvedValueOnce({
        rows: [{ ...VOTER_APPROVED, municipality: 'PMC', constituency: 'Kasba' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({
        rows: [
          {
            ...ELECTION_ACTIVE_NATIONAL,
            category: 'Local',
            municipality: 'Different-Corp',
            constituency: 'Kasba',
          },
        ],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('NOT_ELIGIBLE');
  });

  // ── Zod validation errors ────────────────────────────────────────────────────

  it('should return 400 VALIDATION_ERROR when electionId is missing', async () => {
    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send({ candidateId: VALID_BODY.candidateId });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body).toHaveProperty('details');
  });

  it('should return 400 VALIDATION_ERROR when candidateId is missing', async () => {
    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send({ electionId: VALID_BODY.electionId });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body).toHaveProperty('details');
  });

  it('should return 400 VALIDATION_ERROR when electionId is not a valid UUID', async () => {
    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send({ electionId: 'not-a-uuid', candidateId: VALID_BODY.candidateId });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 VALIDATION_ERROR when candidateId is not a valid UUID', async () => {
    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send({ electionId: VALID_BODY.electionId, candidateId: 'bad-uuid' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('should succeed when deviceFingerprint is omitted (optional field)', async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [VOTER_APPROVED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ALL_VERIFIED] } as QueryResult)
      .mockResolvedValueOnce({ rows: [ELECTION_ACTIVE_NATIONAL] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    const response = await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send({ electionId: VALID_BODY.electionId, candidateId: VALID_BODY.candidateId });

    expect(response.status).toBe(200);
    expect(response.body.receipt_id).toBeDefined();
  });

  // ── Pool client resource management ─────────────────────────────────────────

  it('should release the pool client even when an error is thrown during eligibility checks', async () => {
    // voter not found → throws 404, but client.release() must still be called
    mockClientQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

    await request(app)
      .post('/api/v1/votes/cast')
      .set('Authorization', 'Bearer fake.voter.token')
      .send(VALID_BODY);

    expect(mockClientRelease).toHaveBeenCalledTimes(1);
  });
});
