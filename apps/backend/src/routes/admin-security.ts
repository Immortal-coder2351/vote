import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { db } from '../lib/db';
import { logger } from '../lib/logger';
import { validateJWT, requireRole } from '../lib/auth';
import { redis } from '../lib/redis';

export const securityFlagsRouter = Router();

// ── GET /api/v1/admin/security/flags ──────────────────────────────────────────
/**
 * Get system-wide security flags tracking suspicious activity.
 * Admin-only endpoint protected by JWT authentication and role check.
 * Results are cached in Redis with 120s TTL.
 *
 * Response:
 *   {
 *     flags: {
 *       suspicious_device_count: number,           // count of device_fingerprints with flagged=true
 *       duplicate_vote_attempts: number,           // count of unique voters who tried voting twice
 *       verification_failures_24h: number,         // count of failed verification attempts in last 24h
 *       otp_abuse_attempts: number,                // count of OTP rate limit violations
 *       location_mismatch_votes: number            // count of votes with location mismatch flags
 *     },
 *     cached: boolean                              // true if result was served from cache
 *   }
 *
 * Requirements: 8.3, 8.4
 */
securityFlagsRouter.get(
  '/flags',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const requestId = req.headers['x-request-id'] as string;
      const cacheKey = 'security:flags';

      // Try to get from cache first
      const cached = await redis.get(cacheKey);
      if (cached) {
        logger.debug({ requestId, cacheKey }, 'Security flags served from cache');
        res.status(200).json({
          flags: JSON.parse(cached),
          cached: true,
        });
        return;
      }

      // Run 5 DB queries in parallel
      const [
        suspiciousDeviceResult,
        duplicateVoteResult,
        verificationFailuresResult,
        otpAbuseResult,
        locationMismatchResult,
      ] = await Promise.all([
        // 1. Count of device_fingerprints with flagged=true
        db.query<{ count: string }>(
          `SELECT COUNT(*)::int as count FROM device_fingerprints WHERE flagged=true`,
          [],
        ),

        // 2. Count of unique voters who tried voting twice (duplicate vote attempts)
        db.query<{ count: string }>(
          `SELECT COUNT(DISTINCT voter_id)::int as count 
           FROM vote_cast_status 
           WHERE (SELECT COUNT(*) FROM vote_cast_status vcs2 WHERE vcs2.voter_id=vote_cast_status.voter_id) > 1`,
          [],
        ),

        // 3. Count of failed verification attempts in last 24h
        db.query<{ count: string }>(
          `SELECT COUNT(*)::int as count FROM voter_verifications 
           WHERE updated_at >= NOW() - INTERVAL '24 hours' 
           AND (aadhaar_verified=false OR pan_verified=false OR face_verified=false OR voter_id_verified=false)`,
          [],
        ),

        // 4. Count of OTP rate limit violations (locked OTP sessions)
        db.query<{ count: string }>(
          `SELECT COUNT(*)::int as count FROM otp_sessions WHERE locked_until IS NOT NULL AND locked_until > NOW()`,
          [],
        ),

        // 5. Count of votes with location mismatch flags
        db.query<{ count: string }>(
          `SELECT COUNT(*)::int as count FROM vote_records WHERE metadata->>'location_mismatch' = 'true'`,
          [],
        ),
      ]);

      const flags = {
        suspicious_device_count: parseInt(suspiciousDeviceResult.rows[0]?.count || '0', 10),
        duplicate_vote_attempts: parseInt(duplicateVoteResult.rows[0]?.count || '0', 10),
        verification_failures_24h: parseInt(verificationFailuresResult.rows[0]?.count || '0', 10),
        otp_abuse_attempts: parseInt(otpAbuseResult.rows[0]?.count || '0', 10),
        location_mismatch_votes: parseInt(locationMismatchResult.rows[0]?.count || '0', 10),
      };

      // Cache for 120 seconds
      await redis.setex(cacheKey, 120, JSON.stringify(flags));

      logger.debug(
        {
          requestId,
          flags,
        },
        'Security flags retrieved from database',
      );

      res.status(200).json({
        flags,
        cached: false,
      });
    } catch (error) {
      next(error);
    }
  },
);
