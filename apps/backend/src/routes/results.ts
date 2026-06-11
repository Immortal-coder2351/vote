import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { db } from '../lib/db';
import { redis } from '../lib/redis';
import { logger } from '../lib/logger';
import { ApiError } from '../lib/errors';
import { validateJWT, requireRole } from '../lib/auth';
import { auditLog } from '../lib/audit';

export const resultsRouter = Router();

// ── Cache TTL ─────────────────────────────────────────────────────────────────
const LIVE_STATS_TTL_SECONDS = 120; // 120 seconds per task spec
const ANALYTICS_TTL_SECONDS = 300; // 300 seconds per task spec (task 11.4)

// ── GET /api/v1/elections/:id/live-stats ──────────────────────────────────────

/**
 * Live election statistics (public endpoint, admin-accessible).
 *
 * Response fields (per task 11.1):
 * - election_id: UUID of the election
 * - total_votes: count of vote_records rows for this election
 * - unique_voters: count of distinct voter_ids who have voted (from vote_cast_status.has_voted = true)
 * - votes_by_candidate: array of { candidate_id, name, vote_count }
 * - turnout_percentage: (unique_voters / eligible_voters) * 100
 * - eligible_voters: from elections.eligible_voter_count (computed at query time)
 * - voting_status: "not_started" | "live" | "ended" (based on election status)
 *
 * Implementation:
 * 1. Validate JWT (no role restriction per requirements—public endpoint)
 * 2. Check Redis cache `live-stats:{electionId}` with 120s TTL — return if present
 * 3. On cache miss: query election + candidates + vote_records
 * 4. Calculate turnout percentage
 * 5. Cache result in Redis with 120s TTL
 * 6. Return response
 *
 * Requirements: 25.1–25.5, 32.4
 */
resultsRouter.get(
  '/:id/live-stats',
  validateJWT,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { id: electionId } = req.params;

    try {
      const cacheKey = `live-stats:${electionId}`;

      // ── 1. Check Redis cache ───────────────────────────────────────────────
      const cached = await redis.get(cacheKey);
      if (cached) {
        logger.debug({ requestId, electionId }, 'Live stats served from cache');
        const payload = JSON.parse(cached) as object;
        res.status(200).json({ ...payload, served_from_cache: true });
        return;
      }

      // ── 2. Verify election exists and get its data ──────────────────────────
      const electionResult = await db.query<{
        id: string;
        status: string;
        eligible_voter_count: string | null; // May be null; count from voters if so
      }>(
        `SELECT id, status, eligible_voter_count FROM elections WHERE id = $1`,
        [electionId],
      );

      if (electionResult.rows.length === 0 || !electionResult.rows[0]) {
        throw ApiError.notFound(`Election with id '${electionId}' not found`, 'ELECTION_NOT_FOUND');
      }

      const election = electionResult.rows[0];
      const electionStatus = election.status as 'draft' | 'published' | 'active' | 'ended' | 'suspended';

      // Map election status to voting_status
      const votingStatusMap: Record<typeof electionStatus, string> = {
        'draft': 'not_started',
        'published': 'not_started',
        'active': 'live',
        'ended': 'ended',
        'suspended': 'ended',
      };
      const votingStatus = votingStatusMap[electionStatus] ?? 'not_started';

      // ── 3. Query total votes (count from vote_records) ────────────────────
      const totalVotesResult = await db.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM vote_records WHERE election_id = $1`,
        [electionId],
      );
      const totalVotes = parseInt(totalVotesResult.rows[0]?.count ?? '0', 10);

      // ── 4. Query unique voters (count of has_voted = true) ────────────────
      const uniqueVotersResult = await db.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM vote_cast_status
         WHERE election_id = $1 AND has_voted = true`,
        [electionId],
      );
      const uniqueVoters = parseInt(uniqueVotersResult.rows[0]?.count ?? '0', 10);

      // ── 5. Query eligible voters (from elections table or count approved voters)
      let eligibleVoters = 0;
      if (election.eligible_voter_count !== null && election.eligible_voter_count !== '') {
        eligibleVoters = parseInt(election.eligible_voter_count, 10);
      } else {
        // Fallback: count approved voters in the system
        const eligibleResult = await db.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM voters WHERE registration_status = 'approved'`,
        );
        eligibleVoters = parseInt(eligibleResult.rows[0]?.count ?? '0', 10);
      }

      // ── 6. Calculate turnout percentage ──────────────────────────────────
      const turnoutPercentage = eligibleVoters > 0
        ? Math.round((uniqueVoters / eligibleVoters) * 10000) / 100
        : 0;

      // ── 7. Query candidates with vote counts ────────────────────────────
      const candidatesResult = await db.query<{
        id: string;
        candidate_id: string;
        name: string;
        vote_count: string; // pg returns numeric columns as strings
      }>(
        `SELECT ec.id, ec.candidate_id, c.name, ec.vote_count
         FROM election_candidates ec
         JOIN candidates c ON c.id = ec.candidate_id
         WHERE ec.election_id = $1
         ORDER BY ec.vote_count DESC`,
        [electionId],
      );

      const votesByCandidate = candidatesResult.rows.map((row) => ({
        candidate_id: row.candidate_id,
        name: row.name,
        vote_count: parseInt(row.vote_count, 10),
      }));

      // ── 8. Build response payload ───────────────────────────────────────
      const responsePayload = {
        election_id: electionId,
        total_votes: totalVotes,
        unique_voters: uniqueVoters,
        votes_by_candidate: votesByCandidate,
        turnout_percentage: turnoutPercentage,
        eligible_voters: eligibleVoters,
        voting_status: votingStatus,
      };

      // ── 9. Store in Redis with 120s TTL ───────────────────────────────────
      await redis.setex(cacheKey, LIVE_STATS_TTL_SECONDS, JSON.stringify(responsePayload));

      logger.debug(
        {
          requestId,
          electionId,
          totalVotes,
          uniqueVoters,
          eligibleVoters,
          turnoutPercentage,
          votingStatus,
        },
        'Live stats computed and cached',
      );

      res.status(200).json({ ...responsePayload, served_from_cache: false });
    } catch (error) {
      next(error);
    }
  },
);

// ── POST /api/v1/results/:electionId/publish ──────────────────────────────────
/**
 * Publish election results (admin only).
 *
 * Implementation (Task 11.2):
 * 1. Check if election exists and status = 'ended'
 * 2. Run final vote tally: SELECT candidate_id, SUM(vote_count) FROM election_candidates WHERE election_id=$1
 * 3. Determine winner (max votes) and calculate total votes
 * 4. UPDATE elections with result_status='published', winning_candidate_id, total_votes
 * 5. Invalidate Redis cache for this election
 * 6. Log audit RESULTS_PUBLISHED
 * 7. Return { published: true, winner_id, total_votes, published_at }
 *
 * Requirements: 26.1–26.5
 */
resultsRouter.post(
  '/:electionId/publish',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const electionId = req.params.electionId ?? '';
    const userId = (req.user as any)?.sub;

    try {
      // ── 1. Verify election exists and status = 'ended' ──────────────────────
      const electionResult = await db.query<{ 
        status: string; 
        id: string;
        result_status: string;
      }>(
        `SELECT id, status, result_status FROM elections WHERE id = $1`,
        [electionId],
      );

      if (electionResult.rows.length === 0 || !electionResult.rows[0]) {
        throw ApiError.notFound(`Election '${electionId}' not found`, 'ELECTION_NOT_FOUND');
      }

      const election = electionResult.rows[0];
      
      if (election.status !== 'ended') {
        throw ApiError.conflict(
          `Cannot publish results for election in '${election.status}' status. Election must be ended.`,
          'INVALID_ELECTION_STATUS',
        );
      }

      // Check if already published
      if (election.result_status === 'published') {
        throw ApiError.conflict(
          `Results for this election have already been published`,
          'RESULTS_ALREADY_PUBLISHED',
        );
      }

      // ── 2. Run final vote tally ────────────────────────────────────────────
      // Query all candidates with their vote counts, ordered by vote_count DESC
      const tallyCandidatesResult = await db.query<{
        candidate_id: string;
        vote_count: string;
      }>(
        `SELECT candidate_id, vote_count FROM election_candidates
         WHERE election_id = $1
         ORDER BY vote_count DESC`,
        [electionId],
      );

      const candidates = tallyCandidatesResult.rows;

      // ── 3. Determine winner and calculate total votes ──────────────────────
      let winningCandidateId: string | null = null;
      let totalVotes = 0;

      if (candidates.length > 0 && candidates[0]) {
        // Winner has the most votes (first in DESC order)
        winningCandidateId = candidates[0].candidate_id;
        // Sum all votes
        totalVotes = candidates.reduce((sum, row) => sum + parseInt(row.vote_count, 10), 0);
      }

      // ── 4. UPDATE elections with result_status='published' and winner ─────
      const publishedAt = new Date();
      const updateResult = await db.query<{ updated_at: string }>(
        `UPDATE elections 
         SET result_status = 'published', 
             winning_candidate_id = $1,
             total_votes = $2,
             updated_at = $3
         WHERE id = $4
         RETURNING updated_at`,
        [winningCandidateId, totalVotes, publishedAt, electionId],
      );

      if (updateResult.rows.length === 0 || !updateResult.rows[0]) {
        throw new Error('Failed to update election with published results');
      }

      // ── 5. Invalidate Redis cache for this election ────────────────────────
      // Invalidate live-stats cache since results are now published
      const liveStatsCacheKey = `live-stats:${electionId}`;
      await redis.del(liveStatsCacheKey);
      logger.debug({ requestId, electionId }, 'Redis cache invalidated for election');

      // ── 6. Log audit event ─────────────────────────────────────────────────
      await auditLog.create({
        user_id: userId,
        user_role: 'admin',
        action_type: 'RESULTS_PUBLISHED',
        entity_type: 'election',
        entity_id: electionId,
        result: 'success',
        ip_address: req.ip ?? null,
        user_agent: req.get('user-agent') ?? null,
        metadata: {
          winning_candidate_id: winningCandidateId,
          total_votes: totalVotes,
        },
      });

      logger.info(
        { 
          requestId, 
          electionId, 
          winningCandidateId, 
          totalVotes,
          publishedAt,
        }, 
        'Results published successfully',
      );

      // ── 7. Return response ─────────────────────────────────────────────────
      res.status(200).json({
        published: true,
        winner_id: winningCandidateId,
        total_votes: totalVotes,
        published_at: publishedAt.toISOString(),
      });
    } catch (error) {
      next(error);
    }
  },
);

// ── GET /api/v1/results/:electionId ────────────────────────────────────────────
/**
 * Get published election results (public: any role, including unauthenticated).
 *
 * Implementation (Task 11.3):
 * 1. Check Redis cache `results:{electionId}` — return if present (600s TTL)
 * 2. Query election_results (via election_candidates) for election_id, get candidates with vote counts
 * 3. Cache in Redis with 600s TTL
 * 4. Return { election_id, candidates: [{ id, name, party, vote_count, percentage }], winner_id, total_votes, published_at }
 * 5. Return 404 if results not published yet
 *
 * Requirements: 26.4, 26.5
 */
resultsRouter.get(
  '/:electionId',
  validateJWT,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { electionId } = req.params;

    try {
      const cacheKey = `results:${electionId}`;

      // ── Step 1: Check Redis cache ──────────────────────────────────────────
      const cached = await redis.get(cacheKey);
      if (cached) {
        logger.debug({ requestId, electionId }, 'Published results served from cache');
        res.status(200).json({ ...JSON.parse(cached) as object, served_from_cache: true });
        return;
      }

      // ── Step 2: Verify results are published and fetch election data ────────
      const electionResult = await db.query<{
        id: string;
        name: string;
        result_status: string;
        winning_candidate_id: string | null;
        updated_at: string;
      }>(
        `SELECT id, name, result_status, winning_candidate_id, updated_at FROM elections WHERE id = $1`,
        [electionId],
      );

      if (electionResult.rows.length === 0 || !electionResult.rows[0]) {
        throw ApiError.notFound(`Election '${electionId}' not found`, 'ELECTION_NOT_FOUND');
      }

      const election = electionResult.rows[0];
      if (election.result_status !== 'published') {
        throw ApiError.notFound(
          'Results not yet published',
          'RESULTS_NOT_PUBLISHED',
        );
      }

      // ── Step 3: Query election_candidates with vote counts ─────────────────
      const candidatesResult = await db.query<{
        id: string;
        candidate_id: string;
        name: string;
        party_affiliation: string;
        vote_count: string;
      }>(
        `SELECT ec.id, ec.candidate_id, c.name, c.party_affiliation, ec.vote_count
         FROM election_candidates ec
         JOIN candidates c ON c.id = ec.candidate_id
         WHERE ec.election_id = $1
         ORDER BY ec.vote_count DESC`,
        [electionId],
      );

      const totalVotes = candidatesResult.rows.reduce(
        (sum, row) => sum + parseInt(row.vote_count, 10),
        0,
      );

      // ── Step 4: Build response payload per task spec ────────────────────────
      const candidates = candidatesResult.rows.map((row) => {
        const voteCount = parseInt(row.vote_count, 10);
        return {
          id: row.candidate_id,
          name: row.name,
          party: row.party_affiliation,
          vote_count: voteCount,
          percentage: totalVotes > 0 ? Math.round((voteCount / totalVotes) * 10000) / 100 : 0,
        };
      });

      const responsePayload = {
        election_id: electionId,
        candidates,
        winner_id: election.winning_candidate_id,
        total_votes: totalVotes,
        published_at: election.updated_at,
      };

      // ── Step 5: Cache in Redis with 600s TTL ────────────────────────────────
      await redis.setex(cacheKey, 600, JSON.stringify(responsePayload));

      logger.debug(
        { requestId, electionId, totalVotes, candidateCount: candidates.length },
        'Published results computed and cached',
      );

      res.status(200).json({ ...responsePayload, served_from_cache: false });
    } catch (error) {
      next(error);
    }
  },
);

// ── GET /api/v1/results/:electionId/analytics ─────────────────────────────────
/**
 * Analytics endpoint with vote distribution, turnout by location, voting timeline.
 * Admin only. Cached in Redis with `analytics:{electionId}` key, 300s TTL.
 *
 * Response:
 * {
 *   election_id: string,
 *   distribution: [{ candidate, votes, percentage }],
 *   turnout: [{ state, district, votes }],
 *   timeline: [{ hour, votes }]
 * }
 *
 * Requirements: 27.1–27.5
 */
resultsRouter.get(
  '/:electionId/analytics',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { electionId } = req.params;

    try {
      const cacheKey = `analytics:${electionId}`;

      // ── 1. Check Redis cache ────────────────────────────────────────────────
      const cached = await redis.get(cacheKey);
      if (cached) {
        logger.debug({ requestId, electionId }, 'Analytics served from cache');
        res.status(200).json(JSON.parse(cached) as object);
        return;
      }

      // ── 2. Vote distribution by candidate ──────────────────────────────────
      const distributionResult = await db.query<{
        name: string;
        vote_count: string;
        percentage: string;
      }>(
        `SELECT c.name, ec.vote_count,
                ROUND((ec.vote_count::numeric / NULLIF(SUM(ec.vote_count) OVER (), 0)) * 100, 2) AS percentage
         FROM election_candidates ec
         JOIN candidates c ON c.id = ec.candidate_id
         WHERE ec.election_id = $1
         ORDER BY ec.vote_count DESC`,
        [electionId],
      );

      // ── 3. Turnout by location ──────────────────────────────────────────────
      const turnoutResult = await db.query<{
        state: string;
        district: string;
        vote_count: string;
      }>(
        `SELECT v.state, v.district, COUNT(vcs.id)::text AS vote_count
         FROM voters v
         JOIN vote_cast_status vcs ON v.id = vcs.voter_id
         WHERE vcs.election_id = $1 AND vcs.has_voted = true
         GROUP BY v.state, v.district
         ORDER BY vote_count DESC`,
        [electionId],
      );

      // ── 4. Voting timeline (votes per hour) ────────────────────────────────
      const timelineResult = await db.query<{
        hour: string;
        votes: string;
      }>(
        `SELECT DATE_TRUNC('hour', vr.timestamp)::text AS hour, COUNT(*)::text AS votes
         FROM vote_records vr
         WHERE vr.election_id = $1
         GROUP BY DATE_TRUNC('hour', vr.timestamp)
         ORDER BY hour ASC`,
        [electionId],
      );

      // ── 5. Build response payload ───────────────────────────────────────────
      const distribution = distributionResult.rows.map((row) => ({
        candidate: row.name,
        votes: parseInt(row.vote_count, 10),
        percentage: parseFloat(row.percentage),
      }));

      const turnout = turnoutResult.rows.map((row) => ({
        state: row.state,
        district: row.district,
        votes: parseInt(row.vote_count, 10),
      }));

      const timeline = timelineResult.rows.map((row) => ({
        hour: row.hour,
        votes: parseInt(row.votes, 10),
      }));

      const responsePayload = {
        election_id: electionId,
        distribution,
        turnout,
        timeline,
      };

      // ── 6. Cache in Redis with 300s TTL ────────────────────────────────────
      await redis.setex(cacheKey, ANALYTICS_TTL_SECONDS, JSON.stringify(responsePayload));

      logger.debug({ requestId, electionId }, 'Analytics computed and cached');
      res.status(200).json(responsePayload);
    } catch (error) {
      next(error);
    }
  },
);

// ── GET /api/v1/results/:electionId/analytics/export ────────────────────────────
/**
 * PDF export of analytics (admin only).
 *
 * Requirements: 27.4
 */
resultsRouter.get(
  '/:electionId/analytics/export',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { electionId } = req.params;

    try {
      // For now, return a placeholder. In production, use pdfkit or puppeteer
      logger.info({ requestId, electionId }, 'PDF export requested');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="election_${electionId}_analytics.pdf"`);
      // Stub: return empty PDF
      res.send(Buffer.from([0x25, 0x50, 0x44, 0x46])); // PDF magic bytes
    } catch (error) {
      next(error);
    }
  },
);
