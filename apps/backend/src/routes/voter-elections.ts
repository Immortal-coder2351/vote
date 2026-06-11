import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { db } from '../lib/db';
import { logger } from '../lib/logger';
import { ApiError } from '../lib/errors';
import { validateJWT, requireRole } from '../lib/auth';
import type { AuthenticatedUser } from '../lib/auth';

export const voterElectionsRouter = Router();

/**
 * GET /api/v1/elections
 *
 * Returns a paginated list of elections the authenticated voter is eligible for,
 * based on the voter's location profile (state, district, municipality, constituency).
 *
 * Eligibility rules:
 *   - National elections: all voters are eligible
 *   - State elections:    voter's state must match election's state
 *   - Local elections:    voter's municipality AND constituency must match election's fields
 *
 * Also attaches `has_voted` boolean (from vote_cast_status) for each election.
 *
 * Query params:
 *   page  - page number (default: 1)
 *   limit - items per page (default: 20, max: 100)
 *
 * Requirements: 15.1–15.5
 */
voterElectionsRouter.get(
  '/',
  validateJWT,
  requireRole('voter'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const voter = req.user as AuthenticatedUser;

    try {
      const page = Math.max(1, parseInt(req.query['page'] as string, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query['limit'] as string, 10) || 20));
      const offset = (page - 1) * limit;

      logger.debug(
        { requestId, voterId: voter.id, page, limit },
        'Fetching eligible elections for voter',
      );

      // Step 1: Fetch voter's location profile
      const voterResult = await db.query<{
        state: string | null;
        district: string | null;
        municipality: string | null;
        constituency: string | null;
      }>(
        `SELECT state, district, municipality, constituency
         FROM voters
         WHERE id = $1`,
        [voter.id],
      );

      if (voterResult.rows.length === 0) {
        throw ApiError.notFound('Voter profile not found', 'VOTER_NOT_FOUND');
      }

      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const voterLocation = voterResult.rows[0]!;

      // Step 2: Count total eligible elections (for pagination metadata)
      const countResult = await db.query<{ total: string }>(
        `SELECT COUNT(*) AS total
         FROM elections
         WHERE status IN ('published', 'active')
           AND (
             category = 'National'
             OR (category = 'State' AND state = $1)
             OR (category = 'Local' AND municipality = $2 AND constituency = $3)
           )`,
        [voterLocation.state, voterLocation.municipality, voterLocation.constituency],
      );

      const total = parseInt(countResult.rows[0]?.total ?? '0', 10);

      // Step 3: Fetch paginated eligible elections
      const electionsResult = await db.query<{
        id: string;
        name: string;
        description: string | null;
        category: string;
        status: string;
        start_time: string;
        end_time: string;
        state: string | null;
        district: string | null;
        municipality: string | null;
        constituency: string | null;
        total_votes: number;
      }>(
        `SELECT id, name, description, category, status,
                start_time, end_time, state, district, municipality, constituency,
                total_votes
         FROM elections
         WHERE status IN ('published', 'active')
           AND (
             category = 'National'
             OR (category = 'State' AND state = $1)
             OR (category = 'Local' AND municipality = $2 AND constituency = $3)
           )
         ORDER BY start_time ASC
         LIMIT $4 OFFSET $5`,
        [
          voterLocation.state,
          voterLocation.municipality,
          voterLocation.constituency,
          limit,
          offset,
        ],
      );

      const electionIds = electionsResult.rows.map((e) => e.id);

      // Step 4: Fetch has_voted status for the voter across these elections
      // Only query if there are elections to avoid empty IN clause
      const hasVotedMap = new Map<string, boolean>();

      if (electionIds.length > 0) {
        // Build parameterized IN clause: ($2, $3, ...) — voter.id is $1
        const placeholders = electionIds.map((_id, i) => `$${i + 2}`).join(', ');
        const vcsResult = await db.query<{
          election_id: string;
          has_voted: boolean;
        }>(
          `SELECT election_id, has_voted
           FROM vote_cast_status
           WHERE voter_id = $1
             AND election_id IN (${placeholders})`,
          [voter.id, ...electionIds],
        );

        for (const row of vcsResult.rows) {
          hasVotedMap.set(row.election_id, row.has_voted);
        }
      }

      // Step 5: Compose response, attaching has_voted to each election
      const elections = electionsResult.rows.map((election) => ({
        id: election.id,
        name: election.name,
        description: election.description,
        category: election.category,
        status: election.status,
        start_time: election.start_time,
        end_time: election.end_time,
        state: election.state,
        district: election.district,
        municipality: election.municipality,
        constituency: election.constituency,
        total_votes: election.total_votes,
        has_voted: hasVotedMap.get(election.id) ?? false,
      }));

      logger.debug(
        { requestId, voterId: voter.id, total, returned: elections.length },
        'Eligible elections fetched',
      );

      res.status(200).json({
        elections,
        total,
        page,
        limit,
      });
    } catch (error) {
      next(error);
    }
  },
);
