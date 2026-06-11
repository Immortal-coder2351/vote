import { Router } from 'express';
import { z } from 'zod';
import type { Request, Response, NextFunction } from 'express';
import { db } from '../lib/db';
import { encrypt } from '../lib/crypto';
import { generateJWT } from '../lib/jwt';
import { auditLog } from '../lib/audit';
import { notificationQueue } from '../lib/queue';
import { logger } from '../lib/logger';
import { ApiError } from '../lib/errors';

export const authRouter = Router();

/**
 * Voter registration schema
 * Requirements: 12.1, 6.1
 */
const registerSchema = z.object({
  name: z.string().min(1, 'Name is required').max(255),
  email: z.string().email('Invalid email format').max(255),
  mobile: z
    .string()
    .regex(/^[0-9]{10}$/, 'Mobile must be exactly 10 digits')
    .max(15),
  date_of_birth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be in YYYY-MM-DD format'),
});

type RegisterRequest = z.infer<typeof registerSchema>;

/**
 * POST /api/v1/auth/register
 * 
 * Register a new voter with encrypted personal data.
 * 
 * Flow:
 * 1. Validate request body with Zod
 * 2. Check email and mobile uniqueness (Requirement 12.2, 12.3)
 * 3. Encrypt name and date_of_birth with AES-256-GCM (Requirement 6.1, 12.1)
 * 4. Insert voter record with registration_status='pending' (Requirement 12.4)
 * 5. Insert empty voter_verifications record (Requirement 13.1)
 * 6. Enqueue notification job for confirmation email and SMS (Requirement 12.5)
 * 7. Issue short-lived JWT for verification flow (Requirement 5.1)
 * 8. Log action to audit log (Requirement 9.1)
 * 
 * Requirements: 6.1, 12.1–12.5
 */
authRouter.post(
  '/register',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const ip_address = req.ip ?? null;
    const user_agent = req.headers['user-agent'] ?? null;

    let voterId: string | null | undefined = null;

    try {
      // Step 1: Validate request with Zod
      const validatedData = registerSchema.parse(req.body) as RegisterRequest;
      const { name, email, mobile, date_of_birth } = validatedData;

      logger.info({ requestId, email, mobile }, 'Voter registration initiated');

      // Step 2: Check email and mobile uniqueness (Requirement 12.2, 12.3)
      const duplicateCheck = await db.query(
        `SELECT id, email, mobile FROM voters WHERE email = $1 OR mobile = $2 LIMIT 1`,
        [email, mobile],
      );

      if (duplicateCheck.rows.length > 0) {
        const duplicate = duplicateCheck.rows[0] as { id: string; email: string; mobile: string };
        const field = duplicate.email === email ? 'email' : 'mobile';
        const value = duplicate.email === email ? email : mobile;

        logger.warn(
          { requestId, field, value },
          'Voter registration failed: duplicate detected',
        );

        // Audit log for failed registration (Requirement 9.1)
        await auditLog.create({
          user_id: null,
          user_role: null,
          action_type: 'voter_registration',
          entity_type: 'voter',
          entity_id: null,
          ip_address,
          user_agent,
          result: 'failure',
          metadata: { reason: 'duplicate', field, value },
        });

        throw new ApiError(
          409,
          'DUPLICATE_REGISTRATION',
          `Registration failed: ${field === 'email' ? 'Email' : 'Mobile number'} already registered`,
        );
      }

      // Step 3: Encrypt name and date_of_birth with AES-256-GCM (Requirement 6.1)
      const nameEncrypted = encrypt(name);
      const dobEncrypted = encrypt(date_of_birth);

      // Step 4 & 5: Insert voter and voter_verifications in transaction (Requirement 12.4, 13.1)
      const client = await db.connect();

      try {
        await client.query('BEGIN');

        // Insert voter record with registration_status='pending'
        const insertVoterResult = await client.query<{ id: string }>(
          `
          INSERT INTO voters (
            email,
            mobile,
            name_encrypted,
            dob_encrypted,
            registration_status
          )
          VALUES ($1, $2, $3, $4, $5)
          RETURNING id
          `,
          [email, mobile, nameEncrypted, dobEncrypted, 'pending'],
        );

        voterId = insertVoterResult.rows[0]?.id;

        if (!voterId) {
          throw new Error('Failed to retrieve voter ID after insert');
        }

        // Insert empty voter_verifications record
        await client.query(
          `
          INSERT INTO voter_verifications (voter_id)
          VALUES ($1)
          `,
          [voterId],
        );

        // Audit log for successful registration (Requirement 9.1)
        await auditLog.create(
          {
            user_id: voterId,
            user_role: 'voter',
            action_type: 'voter_registration',
            entity_type: 'voter',
            entity_id: voterId,
            after_value: {
              email,
              mobile,
              registration_status: 'pending',
            },
            ip_address,
            user_agent,
            result: 'success',
            metadata: { request_id: requestId },
          },
          client,
        );

        await client.query('COMMIT');

        logger.info(
          { requestId, voterId, email },
          'Voter registration successful',
        );
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      // Step 6: Enqueue notification job for confirmation email and SMS (Requirement 12.5)
      // Non-fatal: if Redis/BullMQ is unavailable (e.g. local dev without Redis), skip silently
      notificationQueue.add('voter-registration-confirmation', {
        voter_id: voterId,
        email,
        mobile,
        name,
      }).catch((queueErr) => {
        logger.warn({ queueErr, requestId, voterId }, 'Failed to enqueue registration notification (non-fatal)');
      });

      logger.debug(
        { requestId, voterId },
        'Registration confirmation notifications enqueue attempted',
      );

      // Step 7: Issue short-lived JWT for verification flow (Requirement 5.1)
      // This token is used for the subsequent 4-level verification process
      const verificationToken = generateJWT({
        sub: voterId,
        role: 'voter',
        verification_complete: false,
      });

      // Step 8: Response (Requirement 12.5)
      res.status(201).json({
        voter_id: voterId,
        message:
          'Registration successful. Please complete identity verification.',
        verification_token: verificationToken,
      });
    } catch (error) {
      // Handle Zod validation errors
      if (error instanceof z.ZodError) {
        logger.warn({ requestId, errors: error.errors }, 'Validation error');

        // Audit log for validation failure
        if (voterId) {
          await auditLog.create({
            user_id: voterId,
            user_role: null,
            action_type: 'voter_registration',
            entity_type: 'voter',
            entity_id: null,
            ip_address,
            user_agent,
            result: 'failure',
            metadata: {
              reason: 'validation_error',
              errors: error.errors,
            },
          });
        }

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

      // Pass other errors to global error handler
      next(error);
    }
  },
);

