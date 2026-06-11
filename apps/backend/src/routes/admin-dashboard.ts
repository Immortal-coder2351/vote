import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { db, dbReplica } from '../lib/db';
import { redis } from '../lib/redis';
import { validateJWTMiddleware, requireRole } from '../middleware/auth';
import { logger } from '../lib/logger';

export const adminDashboardRouter = Router();

interface DashboardStats {
  total_voters: number;
  active_elections: number;
  completed_elections: number;
  total_verified_voters: number;
  verified_voters: number;
  pending_verification: number;
  total_votes_cast: number;
  total_fraudulent_flagged_votes: number;
  total_devices_flagged: number;
  generated_at: string;
}

/**
 * Get admin dashboard statistics
 * GET /api/v1/admin/dashboard/stats
 *
 * Returns aggregated system statistics for admin dashboard:
 * - total_voters: count of all voters
 * - active_elections: count where status='live' (currently 'active' in DB)
 * - completed_elections: count where status='ended'
 * - verified_voters: count where all verification flags are true
 * - pending_verification: count where not all verification flags are true
 * - total_votes_cast: sum of all votes
 * - total_fraudulent_flagged_votes: count of votes with fraud_flags
 * - total_devices_flagged: count of device_fingerprints where flagged=true
 *
 * Strategy:
 * 1. Check Redis cache (admin:stats) — return if present (60s TTL)
 * 2. Run 9 queries in parallel with Promise.all
 * 3. Aggregate results into response object
 * 4. Cache in Redis with 60s TTL
 * 5. Protected with validateJWT + requireRole('admin')
 *
 * Requirements: 17.1–17.5
 */
adminDashboardRouter.get(
  '/stats',
  validateJWTMiddleware,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const cacheKey = 'admin:stats';
      const cacheTTL = 60; // 60 seconds

      // 1. Check Redis cache
      const cachedStats = await redis.get(cacheKey);
      if (cachedStats) {
        logger.debug({ requestId: req.headers['x-request-id'] }, 'Dashboard stats served from cache');
        res.status(200).json(JSON.parse(cachedStats));
        return;
      }

      // 2. Run 9 queries in parallel
      const [
        totalVotersResult,
        activeElectionsResult,
        completedElectionsResult,
        totalVotersVerifiedResult,
        verifiedVotersResult,
        pendingVerificationResult,
        totalVotesCastResult,
        fraudulentVotesResult,
        flaggedDevicesResult,
      ] = await Promise.all([
        // Query 1: total_voters
        dbReplica.query<{ count: string }>(
          'SELECT COUNT(*) as count FROM voters',
        ),

        // Query 2: active_elections (status='active')
        dbReplica.query<{ count: string }>(
          "SELECT COUNT(*) as count FROM elections WHERE status='active'",
        ),

        // Query 3: completed_elections (status='ended')
        dbReplica.query<{ count: string }>(
          "SELECT COUNT(*) as count FROM elections WHERE status='ended'",
        ),

        // Query 4: total verified voters (for reference in response)
        dbReplica.query<{ count: string }>(
          `SELECT COUNT(DISTINCT vv.voter_id) as count FROM voter_verifications vv
           WHERE vv.aadhaar_verified = true
           AND vv.pan_verified = true
           AND vv.face_verified = true
           AND vv.voter_id_verified = true`,
        ),

        // Query 5: verified_voters (with registration_status='approved')
        dbReplica.query<{ count: string }>(
          `SELECT COUNT(DISTINCT vv.voter_id) as count FROM voter_verifications vv
           INNER JOIN voters v ON vv.voter_id = v.id
           WHERE vv.aadhaar_verified = true
           AND vv.pan_verified = true
           AND vv.face_verified = true
           AND vv.voter_id_verified = true
           AND v.registration_status='approved'`,
        ),

        // Query 6: pending_verification (voters without all verifications complete)
        dbReplica.query<{ count: string }>(
          `SELECT COUNT(DISTINCT v.id) as count FROM voters v
           LEFT JOIN voter_verifications vv ON v.id = vv.voter_id
           WHERE NOT (vv.aadhaar_verified = true
           AND vv.pan_verified = true
           AND vv.face_verified = true
           AND vv.voter_id_verified = true)`,
        ),

        // Query 7: total_votes_cast (count of vote_records)
        dbReplica.query<{ count: string }>(
          'SELECT COUNT(*) as count FROM vote_records',
        ),

        // Query 8: total_fraudulent_flagged_votes
        // Note: vote_records table doesn't have a fraud_flags column per the schema
        // Using device_fingerprint flagging as proxy: count votes from flagged devices
        dbReplica.query<{ count: string }>(
          `SELECT COUNT(DISTINCT vr.id) as count FROM vote_records vr
           INNER JOIN device_fingerprints df ON vr.election_id = df.election_id
           WHERE df.flagged = true`,
        ),

        // Query 9: total_devices_flagged
        dbReplica.query<{ count: string }>(
          'SELECT COUNT(*) as count FROM device_fingerprints WHERE flagged=true',
        ),
      ]);

      // 3. Aggregate results
      const stats: DashboardStats = {
        total_voters: parseInt(totalVotersResult.rows[0]?.count ?? '0', 10),
        active_elections: parseInt(activeElectionsResult.rows[0]?.count ?? '0', 10),
        completed_elections: parseInt(completedElectionsResult.rows[0]?.count ?? '0', 10),
        total_verified_voters: parseInt(totalVotersVerifiedResult.rows[0]?.count ?? '0', 10),
        verified_voters: parseInt(verifiedVotersResult.rows[0]?.count ?? '0', 10),
        pending_verification: parseInt(pendingVerificationResult.rows[0]?.count ?? '0', 10),
        total_votes_cast: parseInt(totalVotesCastResult.rows[0]?.count ?? '0', 10),
        total_fraudulent_flagged_votes: parseInt(fraudulentVotesResult.rows[0]?.count ?? '0', 10),
        total_devices_flagged: parseInt(flaggedDevicesResult.rows[0]?.count ?? '0', 10),
        generated_at: new Date().toISOString(),
      };

      // 4. Cache in Redis with 60s TTL
      await redis.setex(cacheKey, cacheTTL, JSON.stringify(stats));

      logger.debug(
        {
          requestId: req.headers['x-request-id'],
          stats,
        },
        'Dashboard stats generated and cached',
      );

      // 5. Return response
      res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  },
);
