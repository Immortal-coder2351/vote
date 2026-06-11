import { Router } from 'express';
import { z } from 'zod';
import type { Request, Response, NextFunction } from 'express';
import { db } from '../lib/db';
import { auditLog } from '../lib/audit';
import { logger } from '../lib/logger';
import { ApiError } from '../lib/errors';
import { validateJWT, requireRole } from '../lib/auth';
import type { AuthenticatedUser } from '../lib/auth';

export const candidatesRouter = Router({ mergeParams: true });

// ── Schemas ───────────────────────────────────────────────────────────────────

/**
 * Valid URL regex for photo_url validation.
 * Accepts http and https URLs.
 */
const URL_REGEX = /^https?:\/\/.+/;

/**
 * Validation schema for adding a candidate to an election.
 * Requirements: 21.1–21.5
 */
const addCandidateSchema = z.object({
  name: z
    .string()
    .min(1, 'name is required')
    .max(255, 'name must be at most 255 characters'),
  party: z
    .string()
    .min(1, 'party is required')
    .max(255, 'party must be at most 255 characters'),
  symbol: z
    .string()
    .min(1, 'symbol is required')
    .max(100, 'symbol must be at most 100 characters'),
  bio: z
    .string()
    .max(5000, 'bio must be at most 5000 characters')
    .optional(),
  photo_url: z
    .string()
    .regex(URL_REGEX, 'photo_url must be a valid URL')
    .optional(),
});

// ── POST /:id/candidates ──────────────────────────────────────────────────────

/**
 * Add a candidate to an election (admin only).
 *
 * Flow:
 * 1. Validate JWT (admin role required)
 * 2. Validate request body with Zod
 * 3. Verify election exists
 * 4. Verify election status is draft or published
 * 5. Insert candidate into candidates table
 * 6. Insert into election_candidates table (errors if already linked)
 * 7. Log CANDIDATE_ADDED to audit
 *
 * Requirements: 21.1–21.5
 */
candidatesRouter.post(
  '/',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const ip_address = req.ip ?? null;
    const user_agent = req.headers['user-agent'] ?? null;
    const admin = req.user as AuthenticatedUser;
    const { id: electionId } = req.params as { id: string };

    try {
      const data = addCandidateSchema.parse(req.body);

      // Verify election exists and check status
      const electionResult = await db.query<{ id: string; status: string }>(
        `SELECT id, status FROM elections WHERE id = $1`,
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

      // Only allow adding candidates when election is draft or published
      if (election.status !== 'draft' && election.status !== 'published') {
        throw ApiError.conflict(
          `Cannot add candidate: election status is '${election.status}'. Candidates can only be added to draft or published elections.`,
          'ELECTION_NOT_EDITABLE',
        );
      }

      // Insert candidate into candidates table
      const candidateResult = await db.query<{ id: string }>(
        `INSERT INTO candidates (name, party_affiliation, symbol, bio, photo_url)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [
          data.name,
          data.party,
          data.symbol,
          data.bio ?? null,
          data.photo_url ?? null,
        ],
      );

      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const candidate = candidateResult.rows[0]!;

      // Link candidate to election in election_candidates table
      // The UNIQUE (election_id, candidate_id) constraint handles duplicates
      let linkResult: { id: string };
      try {
        const ecResult = await db.query<{ id: string }>(
          `INSERT INTO election_candidates (election_id, candidate_id)
           VALUES ($1, $2)
           RETURNING id`,
          [electionId, candidate.id],
        );
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        linkResult = ecResult.rows[0]!;
      } catch (err: unknown) {
        // PostgreSQL unique violation error code
        if (
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code: string }).code === '23505'
        ) {
          throw ApiError.conflict(
            'Candidate is already linked to this election',
            'CANDIDATE_ALREADY_LINKED',
          );
        }
        throw err;
      }

      await auditLog.create({
        user_id: admin.id,
        user_role: 'admin',
        action_type: 'CANDIDATE_ADDED',
        entity_type: 'election_candidate',
        entity_id: linkResult.id,
        after_value: {
          election_id: electionId,
          candidate_id: candidate.id,
          name: data.name,
          party: data.party,
          symbol: data.symbol,
        },
        ip_address,
        user_agent,
        result: 'success',
        metadata: { request_id: requestId },
      });

      logger.info(
        { requestId, electionId, candidateId: candidate.id, adminId: admin.id },
        'Candidate added to election',
      );

      res.status(201).json({
        id: candidate.id,
        election_candidate_id: linkResult.id,
        name: data.name,
        party: data.party,
        symbol: data.symbol,
        bio: data.bio ?? null,
        photo_url: data.photo_url ?? null,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.warn({ requestId, errors: error.errors }, 'Add candidate validation error');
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

// ── GET /:id/candidates ───────────────────────────────────────────────────────

/**
 * List all candidates for an election (admin only).
 *
 * Returns the full candidate details joined from candidates + election_candidates.
 * Returns 404 if election not found.
 *
 * Requirements: 21.1–21.5
 */
candidatesRouter.get(
  '/',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { id: electionId } = req.params as { id: string };

    try {
      // Verify election exists
      const electionResult = await db.query<{ id: string }>(
        `SELECT id FROM elections WHERE id = $1`,
        [electionId],
      );

      if (electionResult.rows.length === 0) {
        throw ApiError.notFound(
          `Election with id '${electionId}' not found`,
          'ELECTION_NOT_FOUND',
        );
      }

      // Return candidates with their details
      const result = await db.query(
        `SELECT
           c.id,
           c.name,
           c.party_affiliation AS party,
           c.symbol,
           c.bio,
           c.photo_url,
           c.created_at,
           c.updated_at,
           ec.id AS election_candidate_id,
           ec.vote_count,
           ec.created_at AS linked_at
         FROM election_candidates ec
         JOIN candidates c ON c.id = ec.candidate_id
         WHERE ec.election_id = $1
         ORDER BY ec.created_at ASC`,
        [electionId],
      );

      res.status(200).json({
        election_id: electionId,
        candidates: result.rows,
        total: result.rows.length,
      });
    } catch (error) {
      next(error);
    }
  },
);

// ── DELETE /:id/candidates/:candidateId ───────────────────────────────────────

/**
 * Remove a candidate from an election (admin only, draft elections only).
 *
 * Soft-unlink: removes the row from election_candidates.
 * Guard: election must be in draft status.
 * Returns 404 if election or link not found.
 * Returns 409 if election is not in draft status.
 * Logs CANDIDATE_REMOVED to audit.
 *
 * Requirements: 21.1–21.5
 */
candidatesRouter.delete(
  '/:candidateId',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const ip_address = req.ip ?? null;
    const user_agent = req.headers['user-agent'] ?? null;
    const admin = req.user as AuthenticatedUser;
    const { id: electionId, candidateId } = req.params as {
      id: string;
      candidateId: string;
    };

    try {
      // Verify election exists and check status
      const electionResult = await db.query<{ id: string; status: string }>(
        `SELECT id, status FROM elections WHERE id = $1`,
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

      // Only allow removal when election is draft
      if (election.status !== 'draft') {
        throw ApiError.conflict(
          `Cannot remove candidate: election status is '${election.status}'. Candidates can only be removed from draft elections.`,
          'ELECTION_NOT_EDITABLE',
        );
      }

      // Verify the link exists and fetch candidate name for audit
      const linkResult = await db.query<{
        id: string;
        candidate_id: string;
        name: string;
      }>(
        `SELECT ec.id, ec.candidate_id, c.name
         FROM election_candidates ec
         JOIN candidates c ON c.id = ec.candidate_id
         WHERE ec.election_id = $1 AND ec.candidate_id = $2`,
        [electionId, candidateId],
      );

      if (linkResult.rows.length === 0) {
        throw ApiError.notFound(
          `Candidate with id '${candidateId}' is not linked to election '${electionId}'`,
          'CANDIDATE_NOT_FOUND',
        );
      }

      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const link = linkResult.rows[0]!;

      // Remove the election_candidate link (soft unlink)
      await db.query(
        `DELETE FROM election_candidates WHERE election_id = $1 AND candidate_id = $2`,
        [electionId, candidateId],
      );

      await auditLog.create({
        user_id: admin.id,
        user_role: 'admin',
        action_type: 'CANDIDATE_REMOVED',
        entity_type: 'election_candidate',
        entity_id: link.id,
        before_value: {
          election_id: electionId,
          candidate_id: candidateId,
          name: link.name,
        },
        after_value: null,
        ip_address,
        user_agent,
        result: 'success',
        metadata: { request_id: requestId },
      });

      logger.info(
        { requestId, electionId, candidateId, adminId: admin.id },
        'Candidate removed from election',
      );

      res.status(200).json({
        message: 'Candidate removed from election successfully',
        election_id: electionId,
        candidate_id: candidateId,
      });
    } catch (error) {
      next(error);
    }
  },
);
