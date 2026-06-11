import { Router } from 'express';
import { z } from 'zod';
import { randomInt, createHash } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db } from '../lib/db';
import { redis } from '../lib/redis';
import { auditLog } from '../lib/audit';
import { logger } from '../lib/logger';
import { ApiError } from '../lib/errors';
import { validateJWT, requireRole } from '../lib/auth';
import type { AuthenticatedUser } from '../lib/auth';

export const verifyRouter = Router();

// ── Constants ─────────────────────────────────────────────────────────────────
const OTP_TTL_SECONDS = 600;          // 10-minute OTP validity
const MAX_OTP_ATTEMPTS = 5;           // Lock after 5 failed attempts
const OTP_LOCK_TTL_SECONDS = 1800;    // 30-minute lockout duration

// Redis key helpers
const otpKey = (voterId: string) => `otp:aadhaar:${voterId}`;
const attemptsKey = (voterId: string) => `otp:attempts:${voterId}`;
const lockKey = (voterId: string) => `otp:lock:${voterId}`;

// ── Schemas ───────────────────────────────────────────────────────────────────

/**
 * Aadhaar OTP initiate request schema.
 * Validates 12-digit Aadhaar number format.
 * Requirements: 1.1, 1.2
 */
const initiateSchema = z.object({
  aadhaarNumber: z
    .string()
    .regex(/^\d{12}$/, 'Aadhaar number must be exactly 12 digits'),
});

/**
 * Aadhaar OTP confirm request schema.
 * Requirements: 1.3, 1.4
 */
const confirmSchema = z.object({
  otp: z
    .string()
    .regex(/^\d{6}$/, 'OTP must be exactly 6 digits'),
});

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Generate a cryptographically random 6-digit OTP.
 */
function generateOTP(): string {
  return String(randomInt(100000, 999999));
}

/**
 * Mask Aadhaar: show only last 4 digits (XXXX XXXX 1234).
 */
function maskAadhaar(aadhaar: string): string {
  return `XXXX XXXX ${aadhaar.slice(-4)}`;
}

// ── POST /api/v1/verify/aadhaar/initiate ──────────────────────────────────────

/**
 * Initiate Aadhaar OTP verification.
 *
 * Flow:
 * 1. Validate JWT (voter role required)
 * 2. Validate 12-digit Aadhaar format
 * 3. Check voter is not currently locked out
 * 4. Generate a 6-digit OTP
 * 5. Store OTP in Redis: key `otp:aadhaar:{voterId}` with 600s TTL
 * 6. Log to audit log (action: AADHAAR_OTP_INITIATED)
 * 7. Return masked Aadhaar confirmation
 *
 * Requirements: 1.1, 1.2
 */
verifyRouter.post(
  '/aadhaar/initiate',
  validateJWT,
  requireRole('voter'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const ip_address = req.ip ?? req.socket?.remoteAddress ?? null;
    const user_agent = req.headers['user-agent'] ?? null;
    const voter = req.user as AuthenticatedUser;
    const voterId = voter.id;

    try {
      // Step 1: Validate request body
      const { aadhaarNumber } = initiateSchema.parse(req.body);

      logger.info({ requestId, voterId }, 'Aadhaar OTP initiation requested');

      // Step 2: Check if voter is currently locked out
      const locked = await redis.get(lockKey(voterId));
      if (locked) {
        const ttl = await redis.ttl(lockKey(voterId));

        await auditLog.create({
          user_id: voterId,
          user_role: 'voter',
          action_type: 'AADHAAR_OTP_INITIATED',
          entity_type: 'voter_verification',
          entity_id: voterId,
          ip_address,
          user_agent,
          result: 'blocked',
          metadata: { reason: 'locked_out', retry_after: ttl > 0 ? ttl : OTP_LOCK_TTL_SECONDS },
        });

        throw new ApiError(
          429,
          'OTP_LOCKED',
          'Too many failed attempts. Please try again later.',
          ttl > 0 ? ttl : OTP_LOCK_TTL_SECONDS,
        );
      }

      // Step 3: (UIDAI stub) In production, call UIDAI OTP dispatch API here.
      // For this implementation, we generate the OTP locally.
      const otp = generateOTP();

      // Step 4: Store OTP in Redis with 10-minute TTL
      await redis.setex(otpKey(voterId), OTP_TTL_SECONDS, otp);

      logger.debug({ requestId, voterId }, 'OTP generated and stored in Redis');

      // Step 5: Log to audit
      await auditLog.create({
        user_id: voterId,
        user_role: 'voter',
        action_type: 'AADHAAR_OTP_INITIATED',
        entity_type: 'voter_verification',
        entity_id: voterId,
        ip_address,
        user_agent,
        result: 'success',
        metadata: {
          masked_aadhaar: maskAadhaar(aadhaarNumber),
          expires_in: OTP_TTL_SECONDS,
          request_id: requestId,
        },
      });

      res.status(200).json({
        message: 'OTP sent to registered mobile number.',
        maskedAadhaar: maskAadhaar(aadhaarNumber),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.warn({ requestId, errors: error.errors }, 'Aadhaar initiate validation error');

        res.status(400).json({
          error: 'Validation failed',
          code: 'VALIDATION_ERROR',
          details: error.errors.map((e) => ({
            field: e.path.join('.'),
            message: e.message,
          })),
          request_id: requestId,
        });
        return;
      }

      next(error);
    }
  },
);

// ── POST /api/v1/verify/aadhaar/confirm ───────────────────────────────────────

/**
 * Confirm Aadhaar OTP verification.
 *
 * Flow:
 * 1. Validate JWT (voter role required)
 * 2. Validate 6-digit OTP format
 * 3. Check voter is not locked out (Redis lock key)
 * 4. Retrieve stored OTP from Redis
 * 5. If no OTP found: return 400 (expired or not initiated)
 * 6. Compare submitted OTP against stored OTP
 *    - Match: mark aadhaar_verified=true in voter_verifications, clear Redis keys, log success
 *    - No match: increment attempt counter; if >= MAX_OTP_ATTEMPTS, set lock; log failure
 * 7. Return appropriate response
 *
 * Requirements: 1.3, 1.4, 1.5
 */
verifyRouter.post(
  '/aadhaar/confirm',
  validateJWT,
  requireRole('voter'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const ip_address = req.ip ?? req.socket?.remoteAddress ?? null;
    const user_agent = req.headers['user-agent'] ?? null;
    const voter = req.user as AuthenticatedUser;
    const voterId = voter.id;

    try {
      // Step 1: Validate request body
      const { otp: submittedOtp } = confirmSchema.parse(req.body);

      logger.info({ requestId, voterId }, 'Aadhaar OTP confirmation requested');

      // Step 2: Check lockout
      const locked = await redis.get(lockKey(voterId));
      if (locked) {
        const ttl = await redis.ttl(lockKey(voterId));

        await auditLog.create({
          user_id: voterId,
          user_role: 'voter',
          action_type: 'AADHAAR_OTP_FAILED',
          entity_type: 'voter_verification',
          entity_id: voterId,
          ip_address,
          user_agent,
          result: 'blocked',
          metadata: { reason: 'locked_out', retry_after: ttl > 0 ? ttl : OTP_LOCK_TTL_SECONDS },
        });

        throw new ApiError(
          429,
          'OTP_LOCKED',
          'Too many failed attempts. Please try again later.',
          ttl > 0 ? ttl : OTP_LOCK_TTL_SECONDS,
        );
      }

      // Step 3: Retrieve stored OTP from Redis
      const storedOtp = await redis.get(otpKey(voterId));

      if (!storedOtp) {
        // OTP expired or never initiated
        await auditLog.create({
          user_id: voterId,
          user_role: 'voter',
          action_type: 'AADHAAR_OTP_FAILED',
          entity_type: 'voter_verification',
          entity_id: voterId,
          ip_address,
          user_agent,
          result: 'failure',
          metadata: { reason: 'otp_expired_or_not_initiated', request_id: requestId },
        });

        throw new ApiError(400, 'OTP_EXPIRED', 'OTP has expired or was never initiated. Please request a new OTP.');
      }

      // Step 4: Compare OTPs
      if (submittedOtp !== storedOtp) {
        // Increment attempt counter
        const attempts = await redis.incr(attemptsKey(voterId));

        // Set TTL on attempts key if this is the first attempt
        if (attempts === 1) {
          await redis.expire(attemptsKey(voterId), OTP_LOCK_TTL_SECONDS);
        }

        const remainingAttempts = Math.max(0, MAX_OTP_ATTEMPTS - attempts);

        if (attempts >= MAX_OTP_ATTEMPTS) {
          // Lock the voter out
          await redis.setex(lockKey(voterId), OTP_LOCK_TTL_SECONDS, '1');
          // Clear OTP so it can't be brute-forced
          await redis.del(otpKey(voterId));

          logger.warn({ requestId, voterId, attempts }, 'Aadhaar OTP verification locked out');

          await auditLog.create({
            user_id: voterId,
            user_role: 'voter',
            action_type: 'AADHAAR_OTP_FAILED',
            entity_type: 'voter_verification',
            entity_id: voterId,
            ip_address,
            user_agent,
            result: 'blocked',
            metadata: {
              reason: 'max_attempts_exceeded',
              attempts,
              locked_for_seconds: OTP_LOCK_TTL_SECONDS,
              request_id: requestId,
            },
          });

          throw new ApiError(
            429,
            'OTP_MAX_ATTEMPTS',
            `Too many failed attempts. Locked for ${OTP_LOCK_TTL_SECONDS} seconds.`,
            OTP_LOCK_TTL_SECONDS,
          );
        }

        logger.warn({ requestId, voterId, attempts, remainingAttempts }, 'Aadhaar OTP mismatch');

        await auditLog.create({
          user_id: voterId,
          user_role: 'voter',
          action_type: 'AADHAAR_OTP_FAILED',
          entity_type: 'voter_verification',
          entity_id: voterId,
          ip_address,
          user_agent,
          result: 'failure',
          metadata: {
            reason: 'otp_mismatch',
            attempts,
            remaining_attempts: remainingAttempts,
            request_id: requestId,
          },
        });

        res.status(400).json({
          error: 'Invalid OTP. Please try again.',
          code: 'OTP_INVALID',
          attempts_remaining: remainingAttempts,
          request_id: requestId,
        });
        return;
      }

      // Step 5: OTP matched — mark aadhaar_verified=true in DB
      await db.query(
        `UPDATE voter_verifications
            SET aadhaar_verified = true,
                aadhaar_verified_at = NOW(),
                updated_at = NOW()
          WHERE voter_id = $1`,
        [voterId],
      );

      // Step 6: Clear Redis keys (OTP + attempt counter + lock if any)
      await redis.del(otpKey(voterId), attemptsKey(voterId), lockKey(voterId));

      logger.info({ requestId, voterId }, 'Aadhaar OTP verified successfully');

      // Step 7: Log success to audit
      await auditLog.create({
        user_id: voterId,
        user_role: 'voter',
        action_type: 'AADHAAR_OTP_VERIFIED',
        entity_type: 'voter_verification',
        entity_id: voterId,
        after_value: { aadhaar_verified: true },
        ip_address,
        user_agent,
        result: 'success',
        metadata: { request_id: requestId },
      });

      res.status(200).json({
        verified: true,
        next_step: 'pan',
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.warn({ requestId, errors: error.errors }, 'Aadhaar confirm validation error');

        res.status(400).json({
          error: 'Validation failed',
          code: 'VALIDATION_ERROR',
          details: error.errors.map((e) => ({
            field: e.path.join('.'),
            message: e.message,
          })),
          request_id: requestId,
        });
        return;
      }

      next(error);
    }
  },
);

// ── POST /api/v1/verify/pan ───────────────────────────────────────────────────

/**
 * PAN card verification schema.
 * PAN format: 5 uppercase letters, 4 digits, 1 uppercase letter (e.g. ABCDE1234F).
 * Requirements: 2.1, 2.2
 */
const panSchema = z.object({
  panNumber: z
    .string()
    .regex(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/, 'PAN must be in the format ABCDE1234F (5 letters, 4 digits, 1 letter)'),
});

/**
 * Verify PAN card — second step in the multi-level verification flow.
 *
 * Flow:
 * 1. Validate JWT (voter role required)
 * 2. Validate PAN format (5 uppercase letters + 4 digits + 1 uppercase letter)
 * 3. Guard: ensure aadhaar_verified = true in voter_verifications (sequential ordering)
 * 4. Stub the Income Tax / NSDL PAN API call (format validation is the stub)
 * 5. On success: set pan_verified = true, pan_verified_at = NOW(), pan_hash = SHA-256(pan)
 * 6. Log audit events: PAN_VERIFICATION_INITIATED, PAN_VERIFIED, PAN_VERIFICATION_FAILED
 * 7. Return { verified: true, next_step: 'face' }
 *
 * Requirements: 2.1–2.4, 13.2
 */
verifyRouter.post(
  '/pan',
  validateJWT,
  requireRole('voter'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const ip_address = req.ip ?? req.socket?.remoteAddress ?? null;
    const user_agent = req.headers['user-agent'] ?? null;
    const voter = req.user as AuthenticatedUser;
    const voterId = voter.id;

    try {
      // Step 1: Validate request body
      const { panNumber } = panSchema.parse(req.body);

      logger.info({ requestId, voterId }, 'PAN verification initiated');

      // Step 2: Log initiation audit event
      await auditLog.create({
        user_id: voterId,
        user_role: 'voter',
        action_type: 'PAN_VERIFICATION_INITIATED',
        entity_type: 'voter_verification',
        entity_id: voterId,
        ip_address,
        user_agent,
        result: 'success',
        metadata: { request_id: requestId },
      });

      // Step 3: Guard — aadhaar must be verified first (sequential ordering requirement)
      const verificationResult = await db.query<{ aadhaar_verified: boolean }>(
        'SELECT aadhaar_verified FROM voter_verifications WHERE voter_id = $1',
        [voterId],
      );

      const verificationRow = verificationResult.rows[0];
      if (!verificationRow || !verificationRow.aadhaar_verified) {
        logger.warn({ requestId, voterId }, 'PAN verification attempted before Aadhaar verification');

        await auditLog.create({
          user_id: voterId,
          user_role: 'voter',
          action_type: 'PAN_VERIFICATION_FAILED',
          entity_type: 'voter_verification',
          entity_id: voterId,
          ip_address,
          user_agent,
          result: 'failure',
          metadata: { reason: 'aadhaar_not_verified', request_id: requestId },
        });

        throw new ApiError(
          400,
          'AADHAAR_NOT_VERIFIED',
          'Aadhaar verification must be completed before PAN verification.',
        );
      }

      // Step 4: Stub — NSDL PAN API call (format validated above; stub returns success)
      logger.debug({ requestId, voterId }, 'NSDL PAN API stub: validation passed');

      // Step 5: Compute SHA-256 hash of PAN (never store plaintext)
      const panHash = createHash('sha256').update(panNumber).digest('hex');

      // Step 6: Update voter_verifications
      await db.query(
        `UPDATE voter_verifications
            SET pan_verified = true,
                pan_verified_at = NOW(),
                pan_hash = $2,
                updated_at = NOW()
          WHERE voter_id = $1`,
        [voterId, panHash],
      );

      logger.info({ requestId, voterId }, 'PAN verified successfully');

      // Step 7: Log success audit event
      await auditLog.create({
        user_id: voterId,
        user_role: 'voter',
        action_type: 'PAN_VERIFIED',
        entity_type: 'voter_verification',
        entity_id: voterId,
        after_value: { pan_verified: true },
        ip_address,
        user_agent,
        result: 'success',
        metadata: { request_id: requestId },
      });

      res.status(200).json({
        verified: true,
        next_step: 'face',
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.warn({ requestId, errors: error.errors }, 'PAN verification validation error');

        // Log format validation failure to audit
        auditLog
          .create({
            user_id: voterId,
            user_role: 'voter',
            action_type: 'PAN_VERIFICATION_FAILED',
            entity_type: 'voter_verification',
            entity_id: voterId,
            ip_address,
            user_agent,
            result: 'failure',
            metadata: {
              reason: 'invalid_pan_format',
              request_id: requestId,
            },
          })
          .catch((auditErr) => {
            logger.error({ auditErr }, 'Failed to log PAN validation failure to audit');
          });

        res.status(400).json({
          error: 'Validation failed',
          code: 'VALIDATION_ERROR',
          details: error.errors.map((e) => ({
            field: e.path.join('.'),
            message: e.message,
          })),
          request_id: requestId,
        });
        return;
      }

      next(error);
    }
  },
);

// ── POST /api/v1/verify/face ──────────────────────────────────────────────────

/**
 * Face eKYC verification schema.
 * Accepts a base64-encoded face image.
 * Max allowed size: ~5 MB of base64 data (~6.7 MB base64 string, but we cap at 5 MB of binary equiv).
 * Base64 size = ceil(binaryBytes / 3) * 4, so 5 MB binary → ≤ 6,864,135 base64 chars.
 * We use 7_000_000 chars as the upper bound.
 * Requirements: 3.1–3.6, 13.3
 */
const faceSchema = z.object({
  face_image: z
    .string()
    .min(1, 'face_image must not be empty')
    .max(7_000_000, 'face_image exceeds maximum allowed size of 5 MB'),
});

/**
 * Stub: AWS Rekognition / Azure Face API CompareFaces call.
 * Returns a deterministic confidence score of 0.92 (always passes the 0.85 threshold).
 *
 * In production, replace this function body with a real call:
 *   const result = await rekognitionClient.send(new CompareFacesCommand({
 *     SourceImage: { Bytes: Buffer.from(faceImage, 'base64') },
 *     TargetImage: { Bytes: aadhaarPhotoBytes },
 *     SimilarityThreshold: 85,
 *   }));
 *   return (result.FaceMatches?.[0]?.Similarity ?? 0) / 100;
 */
export function stubFaceMatchConfidence(): number {
  // Deterministic stub — always returns 0.92 (above the 0.85 pass threshold).
  // Replace with real AWS Rekognition / Azure Face API CompareFaces call in production.
  return 0.92;
}

/**
 * Indirection layer for face match confidence so tests can vi.spyOn this object.
 * The route handler calls faceMatchStub.getConfidence() rather than calling
 * stubFaceMatchConfidence() directly, enabling test-time overrides.
 */
export const faceMatchStub = {
  getConfidence: stubFaceMatchConfidence,
};

/**
 * Verify face eKYC — third step in the multi-level verification flow.
 *
 * Flow:
 * 1. Validate JWT (voter role required)
 * 2. Validate faceImage — non-empty, max 5 MB equivalent
 * 3. Guard: ensure pan_verified = true in voter_verifications (sequential ordering)
 * 4. Log FACE_VERIFICATION_INITIATED audit event
 * 5. Stub face match API: generate a random confidence score (0.0 – 1.0)
 * 6a. confidence >= 0.85: set face_verified = true, face_verified_at = NOW() in DB
 *     Log FACE_VERIFIED; respond { verified: true, confidence, next_step: 'voter-id' }
 * 6b. confidence < 0.85: log FACE_VERIFICATION_FAILED; respond 400 with code FACE_MATCH_FAILED
 *
 * Requirements: 3.1–3.6, 13.3
 */
verifyRouter.post(
  '/face',
  validateJWT,
  requireRole('voter'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const ip_address = req.ip ?? req.socket?.remoteAddress ?? null;
    const user_agent = req.headers['user-agent'] ?? null;
    const voter = req.user as AuthenticatedUser;
    const voterId = voter.id;

    try {
      // Step 1: Validate request body
      const { face_image } = faceSchema.parse(req.body);

      logger.info({ requestId, voterId }, 'Face eKYC verification initiated');

      // Step 2: Log initiation audit event
      await auditLog.create({
        user_id: voterId,
        user_role: 'voter',
        action_type: 'FACE_VERIFICATION_INITIATED',
        entity_type: 'voter_verification',
        entity_id: voterId,
        ip_address,
        user_agent,
        result: 'success',
        metadata: {
          image_size_chars: face_image.length,
          request_id: requestId,
        },
      });

      // Step 3: Guard — PAN must be verified before face (sequential ordering requirement)
      const verificationResult = await db.query<{ pan_verified: boolean }>(
        'SELECT pan_verified FROM voter_verifications WHERE voter_id = $1',
        [voterId],
      );

      const verificationRow = verificationResult.rows[0];
      if (!verificationRow || !verificationRow.pan_verified) {
        logger.warn({ requestId, voterId }, 'Face verification attempted before PAN verification');

        await auditLog.create({
          user_id: voterId,
          user_role: 'voter',
          action_type: 'FACE_VERIFICATION_FAILED',
          entity_type: 'voter_verification',
          entity_id: voterId,
          ip_address,
          user_agent,
          result: 'failure',
          metadata: { reason: 'pan_not_verified', request_id: requestId },
        });

        throw new ApiError(
          400,
          'PAN_NOT_VERIFIED',
          'PAN verification must be completed before face eKYC verification.',
        );
      }

      // Step 4: Stub face match API — returns deterministic 0.92 confidence
      const confidence = faceMatchStub.getConfidence();

      logger.debug({ requestId, voterId, confidence }, 'Face match confidence score generated');

      // Step 5a: confidence >= 0.85 — verification passes
      if (confidence >= 0.85) {
        // Update voter_verifications
        await db.query(
          `UPDATE voter_verifications
              SET face_verified = true,
                  face_verified_at = NOW(),
                  updated_at = NOW()
            WHERE voter_id = $1`,
          [voterId],
        );

        logger.info({ requestId, voterId, confidence }, 'Face eKYC verified successfully');

        await auditLog.create({
          user_id: voterId,
          user_role: 'voter',
          action_type: 'FACE_VERIFIED',
          entity_type: 'voter_verification',
          entity_id: voterId,
          after_value: { face_verified: true },
          ip_address,
          user_agent,
          result: 'success',
          metadata: { confidence, request_id: requestId },
        });

        res.status(200).json({
          verified: true,
          confidence,
          next_step: 'voter-id',
        });
        return;
      }

      // Step 5b: confidence < 0.85 — face match failed
      logger.warn({ requestId, voterId, confidence }, 'Face eKYC verification failed — low confidence');

      await auditLog.create({
        user_id: voterId,
        user_role: 'voter',
        action_type: 'FACE_VERIFICATION_FAILED',
        entity_type: 'voter_verification',
        entity_id: voterId,
        ip_address,
        user_agent,
        result: 'failure',
        metadata: { reason: 'low_confidence', confidence, request_id: requestId },
      });

      // Respond directly (not via errorHandler) so we can include the confidence score
      res.status(400).json({
        error: 'Face match confidence is too low. Please try again with a clearer image.',
        code: 'FACE_MATCH_FAILED',
        confidence,
        request_id: requestId,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.warn({ requestId, errors: error.errors }, 'Face verification validation error');

        auditLog
          .create({
            user_id: voterId,
            user_role: 'voter',
            action_type: 'FACE_VERIFICATION_FAILED',
            entity_type: 'voter_verification',
            entity_id: voterId,
            ip_address,
            user_agent,
            result: 'failure',
            metadata: {
              reason: 'invalid_input',
              request_id: requestId,
            },
          })
          .catch((auditErr) => {
            logger.error({ auditErr }, 'Failed to log face validation failure to audit');
          });

        res.status(400).json({
          error: 'Validation failed',
          code: 'VALIDATION_ERROR',
          details: error.errors.map((e) => ({
            field: e.path.join('.'),
            message: e.message,
          })),
          request_id: requestId,
        });
        return;
      }

      next(error);
    }
  },
);

// ── POST /api/v1/verify/voter-id ──────────────────────────────────────────────

/**
 * Voter ID validation schema.
 * Format: 3 uppercase letters followed by 7 digits (e.g. ABC1234567).
 * Requirements: 4.1, 4.2
 */
const voterIdSchema = z.object({
  voterIdNumber: z
    .string()
    .regex(/^[A-Z]{3}[0-9]{7}$/, 'Voter ID must be in the format ABC1234567 (3 uppercase letters, 7 digits)'),
});

/**
 * Stub location data extracted from ECI Voter Roll API.
 * In production, replace with a real API call to the Election Commission of India.
 */
const stubLocation = {
  state: 'Maharashtra',
  district: 'Pune',
  constituency: 'Kasba',
  municipality: 'Pune Municipal Corporation',
  village: 'Shivajinagar',
  ward: 'Ward-5',
};

/**
 * Validate Voter ID — fourth and final step in the multi-level verification flow.
 *
 * Flow:
 * 1. Validate JWT (voter role required)
 * 2. Validate Voter ID format (/^[A-Z]{3}[0-9]{7}$/)
 * 3. Log VOTER_ID_VERIFICATION_INITIATED audit event
 * 4. Guard: ensure face_verified = true in voter_verifications (sequential ordering)
 * 5. Stub ECI Voter Roll API: format validation is the stub; extract stub location data
 * 6. Update voter_verifications: voter_id_verified=true, voter_id_hash=SHA256(voterIdNumber), voter_id_verified_at=NOW()
 * 7. Update voters table with stub location data: state, district, constituency, municipality, village, ward
 * 8. Check if ALL 4 verifications are complete (aadhaar + pan + face + voter_id all true)
 * 9. If all complete: set voters.registration_status = 'approved'
 * 10. Enqueue approval notification (BullMQ) — stubbed as comment; queue not wired yet
 * 11. Log VOTER_ID_VERIFIED audit event
 * 12. Return { verified: true, registrationStatus: 'approved', next_step: null }
 *
 * Requirements: 4.1–4.5, 13.4, 13.5
 */
verifyRouter.post(
  '/voter-id',
  validateJWT,
  requireRole('voter'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const ip_address = req.ip ?? req.socket?.remoteAddress ?? null;
    const user_agent = req.headers['user-agent'] ?? null;
    const voter = req.user as AuthenticatedUser;
    const voterId = voter.id;

    try {
      // Step 1: Validate request body
      const { voterIdNumber } = voterIdSchema.parse(req.body);

      logger.info({ requestId, voterId }, 'Voter ID verification initiated');

      // Step 2: Log initiation audit event
      await auditLog.create({
        user_id: voterId,
        user_role: 'voter',
        action_type: 'VOTER_ID_VERIFICATION_INITIATED',
        entity_type: 'voter_verification',
        entity_id: voterId,
        ip_address,
        user_agent,
        result: 'success',
        metadata: { request_id: requestId },
      });

      // Step 3: Guard — face must be verified before voter ID (sequential ordering requirement)
      const verificationResult = await db.query<{ face_verified: boolean }>(
        'SELECT face_verified FROM voter_verifications WHERE voter_id = $1',
        [voterId],
      );

      const verificationRow = verificationResult.rows[0];
      if (!verificationRow || !verificationRow.face_verified) {
        logger.warn({ requestId, voterId }, 'Voter ID verification attempted before face verification');

        await auditLog.create({
          user_id: voterId,
          user_role: 'voter',
          action_type: 'VOTER_ID_VERIFICATION_FAILED',
          entity_type: 'voter_verification',
          entity_id: voterId,
          ip_address,
          user_agent,
          result: 'failure',
          metadata: { reason: 'face_not_verified', request_id: requestId },
        });

        throw new ApiError(
          400,
          'FACE_NOT_VERIFIED',
          'Face eKYC verification must be completed before Voter ID validation.',
        );
      }

      // Step 4: Stub — ECI Voter Roll API call
      // In production, call ECI API with voterIdNumber to validate voter roll membership
      // and extract location data. Format validation above serves as the stub.
      logger.debug({ requestId, voterId }, 'ECI Voter Roll API stub: format validation passed');

      // Step 5: Compute SHA-256 hash of Voter ID (never store plaintext)
      const voterIdHash = createHash('sha256').update(voterIdNumber).digest('hex');

      // Step 6: Update voter_verifications
      await db.query(
        `UPDATE voter_verifications
            SET voter_id_verified = true,
                voter_id_hash = $2,
                voter_id_verified_at = NOW(),
                updated_at = NOW()
          WHERE voter_id = $1`,
        [voterId, voterIdHash],
      );

      // Step 7: Update voters table with stub location data
      await db.query(
        `UPDATE voters
            SET state = $2,
                district = $3,
                constituency = $4,
                municipality = $5,
                village = $6,
                ward = $7,
                updated_at = NOW()
          WHERE id = $1`,
        [
          voterId,
          stubLocation.state,
          stubLocation.district,
          stubLocation.constituency,
          stubLocation.municipality,
          stubLocation.village,
          stubLocation.ward,
        ],
      );

      // Step 8: Check if ALL 4 verifications are now complete
      const allVerificationsResult = await db.query<{
        aadhaar_verified: boolean;
        pan_verified: boolean;
        face_verified: boolean;
        voter_id_verified: boolean;
      }>(
        'SELECT aadhaar_verified, pan_verified, face_verified, voter_id_verified FROM voter_verifications WHERE voter_id = $1',
        [voterId],
      );

      const allVerRow = allVerificationsResult.rows[0];
      const allComplete =
        allVerRow?.aadhaar_verified === true &&
        allVerRow?.pan_verified === true &&
        allVerRow?.face_verified === true &&
        allVerRow?.voter_id_verified === true;

      let registrationStatus = 'pending';

      if (allComplete) {
        // Step 9: Approve voter
        await db.query(
          `UPDATE voters
              SET registration_status = 'approved',
                  updated_at = NOW()
            WHERE id = $1`,
          [voterId],
        );

        registrationStatus = 'approved';

        logger.info({ requestId, voterId }, 'All 4 verifications complete — voter approved');

        // Step 10: TODO — Enqueue approval notification (BullMQ)
        // await notificationQueue.add('send-approval-notification', {
        //   voter_id: voterId,
        //   channel: ['email', 'sms'],
        //   template: 'voter_approved',
        // });
      }

      // Step 11: Log success audit event
      await auditLog.create({
        user_id: voterId,
        user_role: 'voter',
        action_type: 'VOTER_ID_VERIFIED',
        entity_type: 'voter_verification',
        entity_id: voterId,
        after_value: { voter_id_verified: true, registration_status: registrationStatus },
        ip_address,
        user_agent,
        result: 'success',
        metadata: {
          all_verifications_complete: allComplete,
          request_id: requestId,
        },
      });

      res.status(200).json({
        verified: true,
        registrationStatus,
        next_step: null,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.warn({ requestId, errors: error.errors }, 'Voter ID verification validation error');

        auditLog
          .create({
            user_id: voterId,
            user_role: 'voter',
            action_type: 'VOTER_ID_VERIFICATION_FAILED',
            entity_type: 'voter_verification',
            entity_id: voterId,
            ip_address,
            user_agent,
            result: 'failure',
            metadata: {
              reason: 'invalid_voter_id_format',
              request_id: requestId,
            },
          })
          .catch((auditErr) => {
            logger.error({ auditErr }, 'Failed to log voter ID validation failure to audit');
          });

        res.status(400).json({
          error: 'Validation failed',
          code: 'VALIDATION_ERROR',
          details: error.errors.map((e) => ({
            field: e.path.join('.'),
            message: e.message,
          })),
          request_id: requestId,
        });
        return;
      }

      next(error);
    }
  },
);
