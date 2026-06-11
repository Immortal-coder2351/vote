import { db } from './db';
import { logger } from './logger';
import type { PoolClient } from 'pg';

/**
 * Audit log entry structure matching the audit_logs table schema.
 * Requirements: 9.1–9.5, 34.4
 */
export interface AuditLogEntry {
  user_id?: string | null;
  user_role?: string | null;
  action_type: string;
  entity_type?: string | null;
  entity_id?: string | null;
  before_value?: Record<string, unknown> | null;
  after_value?: Record<string, unknown> | null;
  ip_address?: string | null;
  user_agent?: string | null;
  device_fingerprint_hash?: string | null;
  result: 'success' | 'failure' | 'blocked';
  metadata?: Record<string, unknown> | null;
}

/**
 * Query filter options for audit log retrieval.
 * Requirements: 9.5
 */
export interface AuditLogQueryOptions {
  user_id?: string;
  action_type?: string;
  from?: Date;
  to?: Date;
  ip_address?: string;
  page?: number;
  limit?: number;
}

/**
 * Audit log query result with pagination metadata.
 */
export interface AuditLogQueryResult {
  logs: Array<{
    id: string;
    user_id: string | null;
    user_role: string | null;
    action_type: string;
    entity_type: string | null;
    entity_id: string | null;
    before_value: Record<string, unknown> | null;
    after_value: Record<string, unknown> | null;
    ip_address: string | null;
    user_agent: string | null;
    device_fingerprint_hash: string | null;
    result: string;
    metadata: Record<string, unknown> | null;
    created_at: Date;
  }>;
  total: number;
  page: number;
  limit: number;
}

/**
 * Audit Service - Append-only logging for all system actions.
 * 
 * This service provides two core functions:
 * 1. create() - Insert audit log entries (INSERT only, no UPDATE/DELETE)
 * 2. query() - Query audit logs with filtering and pagination
 * 
 * Requirements: 9.1–9.5, 34.4
 */
export const auditLog = {
  /**
   * Create a new audit log entry.
   * Only performs INSERT operations - append-only invariant enforced by DB permissions.
   * 
   * @param entry - The audit log entry to create
   * @param client - Optional database client (for transaction support)
   * @returns Promise resolving to the created audit log ID
   * 
   * Requirements: 9.1, 9.4, 34.4
   */
  async create(entry: AuditLogEntry, client?: PoolClient): Promise<string> {
    const dbClient = client ?? db;

    try {
      const sql = `
        INSERT INTO audit_logs (
          user_id,
          user_role,
          action_type,
          entity_type,
          entity_id,
          before_value,
          after_value,
          ip_address,
          user_agent,
          device_fingerprint_hash,
          result,
          metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING id
      `;

      const values = [
        entry.user_id ?? null,
        entry.user_role ?? null,
        entry.action_type,
        entry.entity_type ?? null,
        entry.entity_id ?? null,
        entry.before_value ? JSON.stringify(entry.before_value) : null,
        entry.after_value ? JSON.stringify(entry.after_value) : null,
        entry.ip_address ?? null,
        entry.user_agent ?? null,
        entry.device_fingerprint_hash ?? null,
        entry.result,
        entry.metadata ? JSON.stringify(entry.metadata) : null,
      ];

      const result = await dbClient.query<{ id: string }>(sql, values);
      const auditId = result.rows[0]?.id;

      if (!auditId) {
        throw new Error('Failed to retrieve audit log ID after insert');
      }

      logger.debug(
        {
          audit_id: auditId,
          action_type: entry.action_type,
          result: entry.result,
        },
        'Audit log entry created',
      );

      return auditId;
    } catch (error) {
      // Log the error but don't throw - audit failures should not break application flow
      logger.error(
        {
          error,
          action_type: entry.action_type,
          result: entry.result,
        },
        'Failed to create audit log entry',
      );
      throw error;
    }
  },

  /**
   * Query audit logs with filtering and pagination support.
   * 
   * @param options - Query filter options
   * @returns Promise resolving to paginated audit log results
   * 
   * Requirements: 9.5
   */
  async query(options: AuditLogQueryOptions = {}): Promise<AuditLogQueryResult> {
    const {
      user_id,
      action_type,
      from,
      to,
      ip_address,
      page = 1,
      limit = 50,
    } = options;

    // Validate pagination parameters
    const validPage = Math.max(1, page);
    const validLimit = Math.min(Math.max(1, limit), 100); // Cap at 100 items per page
    const offset = (validPage - 1) * validLimit;

    try {
      // Build WHERE clause dynamically based on provided filters
      const conditions: string[] = [];
      const values: unknown[] = [];
      let paramIndex = 1;

      if (user_id) {
        conditions.push(`user_id = $${paramIndex++}`);
        values.push(user_id);
      }

      if (action_type) {
        conditions.push(`action_type = $${paramIndex++}`);
        values.push(action_type);
      }

      if (from) {
        conditions.push(`created_at >= $${paramIndex++}`);
        values.push(from);
      }

      if (to) {
        conditions.push(`created_at <= $${paramIndex++}`);
        values.push(to);
      }

      if (ip_address) {
        conditions.push(`ip_address = $${paramIndex++}`);
        values.push(ip_address);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      // Query for total count (for pagination metadata)
      const countSql = `
        SELECT COUNT(*) as total
        FROM audit_logs
        ${whereClause}
      `;
      const countResult = await db.query<{ total: string }>(countSql, values);
      const total = parseInt(countResult.rows[0]?.total ?? '0', 10);

      // Query for paginated results
      const sql = `
        SELECT
          id,
          user_id,
          user_role,
          action_type,
          entity_type,
          entity_id,
          before_value,
          after_value,
          ip_address,
          user_agent,
          device_fingerprint_hash,
          result,
          metadata,
          created_at
        FROM audit_logs
        ${whereClause}
        ORDER BY created_at DESC, id DESC
        LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
      `;

      const queryValues = [...values, validLimit, offset];
      const result = await db.query(sql, queryValues);

      logger.debug(
        {
          filters: options,
          total,
          returned: result.rows.length,
        },
        'Audit logs queried',
      );

      return {
        logs: result.rows.map((row: {
          id: string;
          user_id: string | null;
          user_role: string | null;
          action_type: string;
          entity_type: string | null;
          entity_id: string | null;
          before_value: Record<string, unknown> | null;
          after_value: Record<string, unknown> | null;
          ip_address: string | null;
          user_agent: string | null;
          device_fingerprint_hash: string | null;
          result: string;
          metadata: Record<string, unknown> | null;
          created_at: string | Date;
        }) => ({
          id: row.id,
          user_id: row.user_id,
          user_role: row.user_role,
          action_type: row.action_type,
          entity_type: row.entity_type,
          entity_id: row.entity_id,
          before_value: row.before_value,
          after_value: row.after_value,
          ip_address: row.ip_address,
          user_agent: row.user_agent,
          device_fingerprint_hash: row.device_fingerprint_hash,
          result: row.result,
          metadata: row.metadata,
          created_at: new Date(row.created_at),
        })),
        total,
        page: validPage,
        limit: validLimit,
      };
    } catch (error) {
      logger.error(
        {
          error,
          options,
        },
        'Failed to query audit logs',
      );
      throw error;
    }
  },
};
