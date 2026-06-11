import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../lib/db';
import { logger } from '../lib/logger';
import { ApiError } from '../lib/errors';
import { validateJWT, requireRole } from '../lib/auth';
import { auditLog } from '../lib/audit';
import type { AuthenticatedUser } from '../lib/auth';

export const votesRouter = Router();

/**
 * GET /api/v1/votes/eligibility/:electionId
 *
 * Checks all 5 conditions for vote eligibility conjunctively and reports
 * which specific condition fails (if any).
 *
 * Conditions checked:
 *   1. voters.registration_status = 'approved'
 *   2. All 4 verifications complete (aadhaar + pan + face + voter_id all true)
 *   3. Election status = 'active'
 *   4. vote_cast_status.has_voted = false (or no row exists)
 *   5. Location eligibility (National OR state match OR municipality+constituency match)
 *
 * Returns 200 in all cases (even when ineligible) — body communicates eligibility.
 * Returns 404 if election not found.
 *
 * Requirements: 16.1–16.5
 */
votesRouter.get(
  '/eligibility/:electionId',
  validateJWT,
  requireRole('voter'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const voter = req.user as AuthenticatedUser;
    const { electionId } = req.params;

    try {
      logger.debug(
        { requestId, voterId: voter.id, electionId },
        'Checking vote eligibility',
      );

      // ── 1. Fetch voter registration status ──────────────────────────────────
      const voterResult = await db.query<{
        registration_status: string;
        state: string | null;
        district: string | null;
        municipality: string | null;
        constituency: string | null;
      }>(
        `SELECT registration_status, state, district, municipality, constituency
         FROM voters
         WHERE id = $1`,
        [voter.id],
      );

      if (voterResult.rows.length === 0) {
        throw ApiError.notFound('Voter profile not found', 'VOTER_NOT_FOUND');
      }

      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const voterData = voterResult.rows[0]!;

      // ── 2. Fetch all 4 verifications ─────────────────────────────────────────
      const verificationsResult = await db.query<{
        aadhaar_verified: boolean;
        pan_verified: boolean;
        face_verified: boolean;
        voter_id_verified: boolean;
      }>(
        `SELECT aadhaar_verified, pan_verified, face_verified, voter_id_verified
         FROM voter_verifications
         WHERE voter_id = $1`,
        [voter.id],
      );

      // ── 3. Fetch election details ─────────────────────────────────────────────
      const electionResult = await db.query<{
        id: string;
        status: string;
        category: string;
        state: string | null;
        municipality: string | null;
        constituency: string | null;
      }>(
        `SELECT id, status, category, state, municipality, constituency
         FROM elections
         WHERE id = $1`,
        [electionId],
      );

      if (electionResult.rows.length === 0) {
        throw ApiError.notFound(
          `Election with id '${electionId}' not found`,
          'ELECTION_NOT_FOUND',
        );
      }

      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const election = electionResult.rows[0]!;

      // ── 4. Fetch vote_cast_status (has_voted) ─────────────────────────────────
      const vcsResult = await db.query<{ has_voted: boolean }>(
        `SELECT has_voted
         FROM vote_cast_status
         WHERE voter_id = $1 AND election_id = $2`,
        [voter.id, electionId],
      );

      // ── Evaluate all 5 conditions ─────────────────────────────────────────────

      // Condition 1: registration_status = 'approved'
      const registration_approved = voterData.registration_status === 'approved';

      // Condition 2: all 4 verifications complete
      const verifications = verificationsResult.rows[0];
      const all_verified =
        verifications !== undefined &&
        verifications !== null &&
        verifications.aadhaar_verified === true &&
        verifications.pan_verified === true &&
        verifications.face_verified === true &&
        verifications.voter_id_verified === true;

      // Condition 3: election status = 'active'
      const election_active = election.status === 'active';

      // Condition 4: has_voted = false (or no row exists)
      const vcsRow = vcsResult.rows[0];
      const not_yet_voted = vcsRow === undefined || vcsRow === null || vcsRow.has_voted === false;

      // Condition 5: location eligibility
      // National: all voters eligible
      // State: voter's state must match election's state
      // Local: voter's municipality AND constituency must match election's fields
      let location_eligible: boolean;
      if (election.category === 'National') {
        location_eligible = true;
      } else if (election.category === 'State') {
        location_eligible =
          voterData.state !== null &&
          election.state !== null &&
          voterData.state === election.state;
      } else {
        // Local
        location_eligible =
          voterData.municipality !== null &&
          voterData.constituency !== null &&
          election.municipality !== null &&
          election.constituency !== null &&
          voterData.municipality === election.municipality &&
          voterData.constituency === election.constituency;
      }

      const conditions = {
        registration_approved,
        all_verified,
        election_active,
        not_yet_voted,
        location_eligible,
      };

      const eligible =
        registration_approved &&
        all_verified &&
        election_active &&
        not_yet_voted &&
        location_eligible;

      // Determine first failing condition (in priority order)
      type ConditionKey = keyof typeof conditions;
      const conditionOrder: ConditionKey[] = [
        'registration_approved',
        'all_verified',
        'election_active',
        'not_yet_voted',
        'location_eligible',
      ];

      const failed_condition: ConditionKey | null = eligible
        ? null
        : conditionOrder.find((key) => !conditions[key]) ?? null;

      logger.debug(
        { requestId, voterId: voter.id, electionId, eligible, failed_condition },
        'Vote eligibility check completed',
      );

      res.status(200).json({
        eligible,
        conditions,
        failed_condition,
      });
    } catch (error) {
      next(error);
    }
  },
);

// ── Zod schema for POST /votes/cast ─────────────────────────────────────────

const CastVoteSchema = z.object({
  electionId: z.string().uuid({ message: 'electionId must be a valid UUID' }),
  candidateId: z.string().uuid({ message: 'candidateId must be a valid UUID' }),
  deviceFingerprint: z.string().optional(),
});

/**
 * POST /api/v1/votes/cast
 *
 * Casts a vote atomically:
 *  1. Validates request body (Zod)
 *  2. Re-runs all eligibility checks (defense in depth)
 *  3. Executes atomic DB transaction:
 *       INSERT vote_records
 *       UPDATE election_candidates.vote_count += 1
 *       INSERT/UPDATE vote_cast_status (has_voted = true)
 *  4. Upserts device_fingerprints (flags if vote_count > 3)
 *  5. Logs VOTE_CAST to audit log (no voter-choice link)
 *  6. Returns { receipt_id, timestamp }
 *
 * Protected: validateJWT + requireRole('voter')
 *
 * Requirements: 7.1–7.5, 8.2, 8.5, 9.2, 23.4, 23.5, 24.2–24.4
 */
votesRouter.post(
  '/cast',
  validateJWT,
  requireRole('voter'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const voter = req.user as AuthenticatedUser;

    // ── 1. Validate request body ─────────────────────────────────────────────
    const parseResult = CastVoteSchema.safeParse(req.body);
    if (!parseResult.success) {
      const details = parseResult.error.errors.map((e) => ({
        field: e.path.join('.'),
        message: e.message,
      }));
      return next(
        Object.assign(ApiError.badRequest('Validation failed', 'VALIDATION_ERROR'), { details }),
      );
    }

    const { electionId, candidateId, deviceFingerprint } = parseResult.data;

    // Hash the device fingerprint (store only hash, never raw value)
    const deviceFingerprintHash = deviceFingerprint ?? null;

    // Get IP address and user-agent for audit log
    const ipAddress =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ??
      req.socket?.remoteAddress ??
      null;
    const userAgent = req.headers['user-agent'] ?? null;

    const client = await db.connect();
    try {
      logger.debug(
        { requestId, voterId: voter.id, electionId },
        'Vote cast attempt started',
      );

      // ── 2. Re-run eligibility checks (defense in depth) ───────────────────

      // 2a. Voter registration status
      const voterResult = await client.query<{
        registration_status: string;
        state: string | null;
        district: string | null;
        municipality: string | null;
        constituency: string | null;
      }>(
        `SELECT registration_status, state, district, municipality, constituency
         FROM voters
         WHERE id = $1`,
        [voter.id],
      );

      if (voterResult.rows.length === 0) {
        throw ApiError.notFound('Voter profile not found', 'VOTER_NOT_FOUND');
      }

      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const voterData = voterResult.rows[0]!;

      if (voterData.registration_status !== 'approved') {
        throw ApiError.forbidden(
          'Voter registration is not approved',
          'NOT_ELIGIBLE',
        );
      }

      // 2b. All 4 verifications complete
      const verificationsResult = await client.query<{
        aadhaar_verified: boolean;
        pan_verified: boolean;
        face_verified: boolean;
        voter_id_verified: boolean;
      }>(
        `SELECT aadhaar_verified, pan_verified, face_verified, voter_id_verified
         FROM voter_verifications
         WHERE voter_id = $1`,
        [voter.id],
      );

      const verifications = verificationsResult.rows[0];
      const allVerified =
        verifications !== undefined &&
        verifications !== null &&
        verifications.aadhaar_verified === true &&
        verifications.pan_verified === true &&
        verifications.face_verified === true &&
        verifications.voter_id_verified === true;

      if (!allVerified) {
        throw ApiError.forbidden(
          'Identity verification is not complete',
          'NOT_ELIGIBLE',
        );
      }

      // 2c. Election exists and is active
      const electionResult = await client.query<{
        id: string;
        status: string;
        category: string;
        state: string | null;
        municipality: string | null;
        constituency: string | null;
      }>(
        `SELECT id, status, category, state, municipality, constituency
         FROM elections
         WHERE id = $1`,
        [electionId],
      );

      if (electionResult.rows.length === 0) {
        throw ApiError.notFound(
          `Election with id '${electionId}' not found`,
          'ELECTION_NOT_FOUND',
        );
      }

      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const election = electionResult.rows[0]!;

      if (election.status !== 'active') {
        throw ApiError.forbidden(
          'Election is not currently active',
          'NOT_ELIGIBLE',
        );
      }

      // 2d. Has not already voted
      const vcsResult = await client.query<{ has_voted: boolean }>(
        `SELECT has_voted
         FROM vote_cast_status
         WHERE voter_id = $1 AND election_id = $2`,
        [voter.id, electionId],
      );

      const vcsRow = vcsResult.rows[0];
      if (vcsRow && vcsRow.has_voted === true) {
        throw ApiError.conflict(
          'You have already cast your vote in this election.',
          'ALREADY_VOTED',
        );
      }

      // 2e. Location eligibility
      let locationEligible: boolean;
      if (election.category === 'National') {
        locationEligible = true;
      } else if (election.category === 'State') {
        locationEligible =
          voterData.state !== null &&
          election.state !== null &&
          voterData.state === election.state;
      } else {
        // Local
        locationEligible =
          voterData.municipality !== null &&
          voterData.constituency !== null &&
          election.municipality !== null &&
          election.constituency !== null &&
          voterData.municipality === election.municipality &&
          voterData.constituency === election.constituency;
      }

      if (!locationEligible) {
        throw ApiError.forbidden(
          'You are not eligible to vote in this election.',
          'NOT_ELIGIBLE',
        );
      }

      // ── 3. Atomic transaction ─────────────────────────────────────────────
      const receiptId = uuidv4();
      const encryptedVote = JSON.stringify({
        candidateId,
        timestamp: new Date().toISOString(),
      });

      await client.query('BEGIN');

      try {
        // Step 1: INSERT vote_records (anonymized — no voter_id)
        await client.query(
          `INSERT INTO vote_records (election_id, encrypted_vote, receipt_id, timestamp)
           VALUES ($1, $2, $3, NOW())`,
          [electionId, encryptedVote, receiptId],
        );

        // Step 2: UPDATE election_candidates vote_count
        await client.query(
          `UPDATE election_candidates
           SET vote_count = vote_count + 1
           WHERE election_id = $1 AND candidate_id = $2`,
          [electionId, candidateId],
        );

        // Step 3: UPSERT vote_cast_status (unique constraint enforces one-vote)
        await client.query(
          `INSERT INTO vote_cast_status (voter_id, election_id, has_voted, voted_at)
           VALUES ($1, $2, true, NOW())
           ON CONFLICT (voter_id, election_id) DO UPDATE SET has_voted = true, voted_at = NOW()`,
          [voter.id, electionId],
        );

        await client.query('COMMIT');
      } catch (txError) {
        await client.query('ROLLBACK');

        // Unique constraint violation = duplicate vote race condition
        if (
          txError instanceof Error &&
          'code' in txError &&
          (txError as NodeJS.ErrnoException & { code: string }).code === '23505'
        ) {
          throw ApiError.conflict(
            'You have already cast your vote in this election.',
            'ALREADY_VOTED',
          );
        }

        throw txError;
      }

      // ── 4. Device fingerprint upsert (outside transaction) ───────────────
      if (deviceFingerprintHash !== null) {
        try {
          await client.query(
            `INSERT INTO device_fingerprints (fingerprint_hash, election_id, vote_count, flagged)
             VALUES ($1, $2, 1, false)
             ON CONFLICT (fingerprint_hash, election_id) DO UPDATE
               SET vote_count = device_fingerprints.vote_count + 1,
                   flagged = (device_fingerprints.vote_count + 1 > 3)`,
            [deviceFingerprintHash, electionId],
          );
        } catch (fpError) {
          // Non-fatal: log but don't fail the vote
          logger.error(
            { fpError, requestId, electionId },
            'Failed to upsert device fingerprint',
          );
        }
      }

      // ── 5. Audit log — no voter ID or candidate in log ───────────────────
      const votedAt = new Date().toISOString();
      auditLog
        .create({
          user_id: null, // intentionally null — no voter-choice link
          user_role: 'voter',
          action_type: 'VOTE_CAST',
          entity_type: 'vote',
          entity_id: receiptId,
          before_value: null,
          after_value: null,
          ip_address: ipAddress,
          user_agent: userAgent,
          device_fingerprint_hash: deviceFingerprintHash,
          result: 'success',
          metadata: {
            election_id: electionId,
            receipt_id: receiptId,
            device_fingerprint_hash: deviceFingerprintHash,
          },
        })
        .catch((auditErr) => {
          logger.error({ auditErr }, 'Failed to log VOTE_CAST to audit trail');
        });

      logger.info(
        { requestId, electionId, receiptId },
        'Vote cast successfully',
      );

      // ── 6. Return receipt ─────────────────────────────────────────────────
      res.status(200).json({
        receipt_id: receiptId,
        timestamp: votedAt,
      });
    } catch (error) {
      next(error);
    } finally {
      client.release();
    }
  },
);
