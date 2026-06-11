import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { auditLog } from '../lib/audit';
import { validateJWT, requireRole } from '../lib/auth';
import { logger } from '../lib/logger';

export const auditLogsRouter = Router();

// ── GET /api/v1/admin/audit-logs ──────────────────────────────────────────────
/**
 * Query audit logs with filtering and pagination.
 * Admin-only endpoint protected by JWT authentication and role check.
 *
 * Query params:
 *   user_id      – filter by user UUID (optional)
 *   action_type  – filter by action type string (optional)
 *   from         – ISO 8601 timestamp lower bound for created_at (optional)
 *   to           – ISO 8601 timestamp upper bound for created_at (optional)
 *   ip_address   – filter by IP address (optional)
 *   page         – page number, default 1
 *   limit        – results per page, default 20, max 100
 *
 * Response: { logs, total, page, limit }
 *
 * Requirements: 9.5
 */
auditLogsRouter.get(
  '/',
  validateJWT,
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const {
        user_id,
        action_type,
        from: fromParam,
        to: toParam,
        ip_address,
        page = '1',
        limit = '20',
      } = req.query as Record<string, string | undefined>;

      // Parse and validate pagination params
      const pageNum = Math.max(1, parseInt(page ?? '1', 10) || 1);
      const limitNum = Math.min(100, Math.max(1, parseInt(limit ?? '20', 10) || 20));

      // Parse date filters — return 400 on invalid ISO timestamps
      let fromDate: Date | undefined;
      let toDate: Date | undefined;

      if (fromParam) {
        fromDate = new Date(fromParam);
        if (isNaN(fromDate.getTime())) {
          res.status(400).json({
            error: 'Invalid "from" timestamp. Must be a valid ISO 8601 date.',
            code: 'INVALID_DATE_PARAM',
          });
          return;
        }
      }

      if (toParam) {
        toDate = new Date(toParam);
        if (isNaN(toDate.getTime())) {
          res.status(400).json({
            error: 'Invalid "to" timestamp. Must be a valid ISO 8601 date.',
            code: 'INVALID_DATE_PARAM',
          });
          return;
        }
      }

      const queryOptions: Record<string, any> = {
        page: pageNum,
        limit: limitNum,
      };

      if (user_id) queryOptions.user_id = user_id;
      if (action_type) queryOptions.action_type = action_type;
      if (fromDate) queryOptions.from = fromDate;
      if (toDate) queryOptions.to = toDate;
      if (ip_address) queryOptions.ip_address = ip_address;

      const result = await auditLog.query(queryOptions);

      logger.debug(
        {
          requestId: req.headers['x-request-id'],
          filters: { user_id, action_type, ip_address, from: fromParam, to: toParam },
          page: pageNum,
          limit: limitNum,
          total: result.total,
        },
        'Audit logs queried by admin',
      );

      res.status(200).json({
        logs: result.logs,
        total: result.total,
        page: result.page,
        limit: result.limit,
      });
    } catch (error) {
      next(error);
    }
  },
);
