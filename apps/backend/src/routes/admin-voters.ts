import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { db } from '../lib/db';
import { logger } from '../lib/logger';
import { ApiError } from '../lib/errors';
import { validateJWT, requireRole } from '../lib/auth';
import { auditLog } from '../lib/audit';

export const adminVotersRouter = Router();

// ── GET /api/v1/admin/voters ──────────────────────────────────────────────────
/**
 * Paginated voter list with optional filters.
 *
 * Query params:
 * - registration_status: 'pending' | 'approved' | 'rejected'
 * - email: partial or exact match
 * - mobile: partial or exact match
 * - page: number (default: 1)
 * - limit: number (default: 10, max: 100)
 *
 * Response: { voters, total, page, limit }
 *
 * Requirements: 22.1–22.5
 */
adminVotersRouter.get(
  '/',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { registration_status, email, mobile, page = '1', limit = '10' } = req.query;

    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 10));
    const offset = (pageNum - 1) * limitNum;

    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      let paramIndex = 1;

      if (registration_status) {
        conditions.push(`registration_status = $${paramIndex++}`);
        params.push(registration_status);
      }

      if (email) {
        conditions.push(`email ILIKE $${paramIndex++}`);
        params.push(`%${email}%`);
      }

      if (mobile) {
        conditions.push(`mobile ILIKE $${paramIndex++}`);
        params.push(`%${mobile}%`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const countQuery = `SELECT COUNT(*) AS count FROM voters ${whereClause}`;
      const countResult = await db.query<{ count: string }>(countQuery, params);
      const total = parseInt(countResult.rows[0]?.count ?? '0', 10);

      const dataQuery = `
        SELECT id, email, mobile, registration_status, created_at
        FROM voters
        ${whereClause}
        ORDER BY created_at DESC
        LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
      `;
      const dataParams = [...params, limitNum, offset];
      const votersResult = await db.query<{
        id: string;
        email: string;
        mobile: string;
        registration_status: string;
        created_at: string;
      }>(dataQuery, dataParams);

      logger.debug({ requestId, pageNum, total }, 'Admin: voters list fetched');

      res.status(200).json({
        voters: votersResult.rows,
        total,
        page: pageNum,
        limit: limitNum,
      });
    } catch (error) {
      next(error);
    }
  },
);

// ── GET /api/v1/admin/voters/:id ───────────────────────────────────────────────
/**
 * Get voter detail with verification status (LEFT JOIN).
 *
 * Response: { voter, verification }
 * Error: 404 VOTER_NOT_FOUND
 *
 * Requirements: 22.1–22.5
 */
adminVotersRouter.get(
  '/:id',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { id: voterId } = req.params;

    try {
      const result = await db.query<{
        id: string;
        email: string;
        mobile: string;
        registration_status: string;
        state: string | null;
        district: string | null;
        constituency: string | null;
        municipality: string | null;
        village: string | null;
        ward: string | null;
        rejection_reason: string | null;
        created_at: string;
        updated_at: string;
        aadhaar_verified: boolean | null;
        pan_verified: boolean | null;
        face_verified: boolean | null;
        voter_id_verified: boolean | null;
      }>(
        `SELECT
           v.id, v.email, v.mobile, v.registration_status,
           v.state, v.district, v.constituency, v.municipality,
           v.village, v.ward, v.rejection_reason,
           v.created_at, v.updated_at,
           vv.aadhaar_verified, vv.pan_verified,
           vv.face_verified, vv.voter_id_verified
         FROM voters v
         LEFT JOIN voter_verifications vv ON v.id = vv.voter_id
         WHERE v.id = $1`,
        [voterId],
      );

      if (result.rows.length === 0) {
        throw ApiError.notFound(`Voter '${voterId}' not found`, 'VOTER_NOT_FOUND');
      }

      const row = result.rows[0]!;

      const voter = {
        id: row.id,
        email: row.email,
        mobile: row.mobile,
        registration_status: row.registration_status,
        state: row.state,
        district: row.district,
        constituency: row.constituency,
        municipality: row.municipality,
        village: row.village,
        ward: row.ward,
        rejection_reason: row.rejection_reason,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };

      const verification = {
        aadhaar_verified: row.aadhaar_verified ?? false,
        pan_verified: row.pan_verified ?? false,
        face_verified: row.face_verified ?? false,
        voter_id_verified: row.voter_id_verified ?? false,
      };

      logger.debug({ requestId, voterId }, 'Admin: voter detail fetched');

      res.status(200).json({ voter, verification });
    } catch (error) {
      next(error);
    }
  },
);

// ── POST /api/v1/admin/voters/:id/approve ──────────────────────────────────────
/**
 * Approve a voter registration.
 * Sets registration_status = 'approved'; logs VOTER_APPROVED audit event.
 *
 * Response: { success: true, registration_status: 'approved' }
 * Error: 404 VOTER_NOT_FOUND
 *
 * Requirements: 22.1–22.5
 */
adminVotersRouter.post(
  '/:id/approve',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { id: voterId } = req.params;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const adminId = (req as any).user?.id ?? null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const adminRole = (req as any).user?.role ?? 'admin';

    const ipAddress =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ??
      req.socket?.remoteAddress ??
      null;
    const userAgent = req.headers['user-agent'] ?? null;

    try {
      const voterResult = await db.query<{ registration_status: string }>(
        `SELECT registration_status FROM voters WHERE id = $1`,
        [voterId],
      );

      if (voterResult.rows.length === 0) {
        throw ApiError.notFound(`Voter '${voterId}' not found`, 'VOTER_NOT_FOUND');
      }

      const prevStatus = voterResult.rows[0]!.registration_status;

      await db.query(
        `UPDATE voters SET registration_status = 'approved', updated_at = NOW() WHERE id = $1`,
        [voterId],
      );

      // Append-only audit log via auditLog service
      await auditLog.create({
        user_id: adminId,
        user_role: adminRole,
        action_type: 'VOTER_APPROVED',
        entity_type: 'voter',
        entity_id: voterId,
        before_value: { registration_status: prevStatus },
        after_value: { registration_status: 'approved' },
        ip_address: ipAddress,
        user_agent: userAgent,
        result: 'success',
      });

      logger.info({ requestId, voterId }, 'Admin: voter approved');

      res.status(200).json({ success: true, registration_status: 'approved' });
    } catch (error) {
      next(error);
    }
  },
);

// ── POST /api/v1/admin/voters/:id/reject ────────────────────────────────────────
/**
 * Reject a voter registration.
 * Requires `reason` in request body.
 * Sets registration_status = 'rejected'; logs VOTER_REJECTED audit event.
 *
 * Response: { success: true, registration_status: 'rejected' }
 * Error: 400 MISSING_REASON, 404 VOTER_NOT_FOUND
 *
 * Requirements: 22.1–22.5
 */
adminVotersRouter.post(
  '/:id/reject',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const requestId = req.headers['x-request-id'] as string;
    const { id: voterId } = req.params;
    const { reason } = req.body as { reason?: string };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const adminId = (req as any).user?.id ?? null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const adminRole = (req as any).user?.role ?? 'admin';

    const ipAddress =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ??
      req.socket?.remoteAddress ??
      null;
    const userAgent = req.headers['user-agent'] ?? null;

    try {
      if (!reason || reason.trim() === '') {
        throw ApiError.badRequest('reason is required', 'MISSING_REASON');
      }

      const voterResult = await db.query<{ registration_status: string }>(
        `SELECT registration_status FROM voters WHERE id = $1`,
        [voterId],
      );

      if (voterResult.rows.length === 0) {
        throw ApiError.notFound(`Voter '${voterId}' not found`, 'VOTER_NOT_FOUND');
      }

      const prevStatus = voterResult.rows[0]!.registration_status;

      await db.query(
        `UPDATE voters SET registration_status = 'rejected', updated_at = NOW() WHERE id = $1`,
        [voterId],
      );

      // Append-only audit log via auditLog service
      await auditLog.create({
        user_id: adminId,
        user_role: adminRole,
        action_type: 'VOTER_REJECTED',
        entity_type: 'voter',
        entity_id: voterId,
        before_value: { registration_status: prevStatus },
        after_value: { registration_status: 'rejected' },
        ip_address: ipAddress,
        user_agent: userAgent,
        result: 'success',
        metadata: { reason },
      });

      logger.info({ requestId, voterId, reason }, 'Admin: voter rejected');

      res.status(200).json({ success: true, registration_status: 'rejected' });
    } catch (error) {
      next(error);
    }
  },
);
