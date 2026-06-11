import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { db } from './db';
import { auditLog, type AuditLogEntry } from './audit';

describe('Audit Service', () => {
  // Clean up audit logs before and after tests
  beforeEach(async () => {
    await db.query('DELETE FROM audit_logs WHERE action_type LIKE $1', ['test_%']);
  });

  afterAll(async () => {
    await db.query('DELETE FROM audit_logs WHERE action_type LIKE $1', ['test_%']);
    await db.end();
  });

  describe('auditLog.create', () => {
    it('should create an audit log entry with all fields', async () => {
      const entry: AuditLogEntry = {
        user_id: '123e4567-e89b-12d3-a456-426614174000',
        user_role: 'voter',
        action_type: 'test_vote_cast',
        entity_type: 'vote',
        entity_id: '223e4567-e89b-12d3-a456-426614174000',
        before_value: null,
        after_value: { election_id: '323e4567-e89b-12d3-a456-426614174000' },
        ip_address: '192.168.1.1',
        user_agent: 'Mozilla/5.0',
        device_fingerprint_hash: 'abc123def456',
        result: 'success',
        metadata: { test: true },
      };

      const auditId = await auditLog.create(entry);

      expect(auditId).toBeDefined();
      expect(typeof auditId).toBe('string');

      // Verify the entry was created correctly
      const result = await db.query('SELECT * FROM audit_logs WHERE id = $1', [auditId]);
      expect(result.rows).toHaveLength(1);

      const row = result.rows[0];
      expect(row.user_id).toBe(entry.user_id);
      expect(row.user_role).toBe(entry.user_role);
      expect(row.action_type).toBe(entry.action_type);
      expect(row.entity_type).toBe(entry.entity_type);
      expect(row.entity_id).toBe(entry.entity_id);
      expect(row.after_value).toEqual(entry.after_value);
      expect(row.ip_address).toBe(entry.ip_address);
      expect(row.user_agent).toBe(entry.user_agent);
      expect(row.device_fingerprint_hash).toBe(entry.device_fingerprint_hash);
      expect(row.result).toBe(entry.result);
      expect(row.metadata).toEqual(entry.metadata);
      expect(row.created_at).toBeInstanceOf(Date);
    });

    it('should create an audit log entry with minimal required fields', async () => {
      const entry: AuditLogEntry = {
        action_type: 'test_minimal_action',
        result: 'success',
      };

      const auditId = await auditLog.create(entry);

      expect(auditId).toBeDefined();

      // Verify the entry was created correctly with nulls
      const result = await db.query('SELECT * FROM audit_logs WHERE id = $1', [auditId]);
      expect(result.rows).toHaveLength(1);

      const row = result.rows[0];
      expect(row.user_id).toBeNull();
      expect(row.user_role).toBeNull();
      expect(row.action_type).toBe(entry.action_type);
      expect(row.entity_type).toBeNull();
      expect(row.entity_id).toBeNull();
      expect(row.before_value).toBeNull();
      expect(row.after_value).toBeNull();
      expect(row.ip_address).toBeNull();
      expect(row.user_agent).toBeNull();
      expect(row.device_fingerprint_hash).toBeNull();
      expect(row.result).toBe(entry.result);
      expect(row.metadata).toBeNull();
    });

    it('should create audit log entries with different result types', async () => {
      const results: Array<'success' | 'failure' | 'blocked'> = ['success', 'failure', 'blocked'];

      for (const result of results) {
        const entry: AuditLogEntry = {
          action_type: `test_result_${result}`,
          result,
        };

        const auditId = await auditLog.create(entry);
        expect(auditId).toBeDefined();

        const dbResult = await db.query('SELECT result FROM audit_logs WHERE id = $1', [auditId]);
        expect(dbResult.rows[0].result).toBe(result);
      }
    });

    it('should handle system events with null user_id', async () => {
      const entry: AuditLogEntry = {
        user_id: null,
        user_role: null,
        action_type: 'test_system_event',
        entity_type: 'system',
        result: 'success',
        metadata: { automated: true },
      };

      const auditId = await auditLog.create(entry);

      expect(auditId).toBeDefined();

      const result = await db.query('SELECT * FROM audit_logs WHERE id = $1', [auditId]);
      expect(result.rows[0].user_id).toBeNull();
      expect(result.rows[0].metadata).toEqual({ automated: true });
    });

    it('should properly serialize complex JSON in before_value and after_value', async () => {
      const entry: AuditLogEntry = {
        action_type: 'test_complex_json',
        entity_type: 'election',
        before_value: {
          status: 'draft',
          candidates: [{ id: 1, name: 'Alice' }],
          nested: { deep: { value: 42 } },
        },
        after_value: {
          status: 'published',
          candidates: [
            { id: 1, name: 'Alice' },
            { id: 2, name: 'Bob' },
          ],
          nested: { deep: { value: 99 } },
        },
        result: 'success',
      };

      const auditId = await auditLog.create(entry);

      const result = await db.query('SELECT * FROM audit_logs WHERE id = $1', [auditId]);
      expect(result.rows[0].before_value).toEqual(entry.before_value);
      expect(result.rows[0].after_value).toEqual(entry.after_value);
    });
  });

  describe('auditLog.query', () => {
    // Seed test data
    beforeAll(async () => {
      const testEntries: AuditLogEntry[] = [
        {
          user_id: '111e4567-e89b-12d3-a456-426614174000',
          user_role: 'voter',
          action_type: 'test_query_vote_cast',
          ip_address: '192.168.1.100',
          result: 'success',
        },
        {
          user_id: '111e4567-e89b-12d3-a456-426614174000',
          user_role: 'voter',
          action_type: 'test_query_vote_cast',
          ip_address: '192.168.1.100',
          result: 'success',
        },
        {
          user_id: '222e4567-e89b-12d3-a456-426614174000',
          user_role: 'admin',
          action_type: 'test_query_election_created',
          ip_address: '192.168.1.200',
          result: 'success',
        },
        {
          user_id: '111e4567-e89b-12d3-a456-426614174000',
          user_role: 'voter',
          action_type: 'test_query_login_failed',
          ip_address: '192.168.1.100',
          result: 'failure',
        },
      ];

      for (const entry of testEntries) {
        await auditLog.create(entry);
      }

      // Add a small delay to ensure timestamps are distinct
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    it('should query all audit logs without filters', async () => {
      const result = await auditLog.query({ limit: 100 });

      expect(result.logs).toBeDefined();
      expect(Array.isArray(result.logs)).toBe(true);
      expect(result.logs.length).toBeGreaterThanOrEqual(4);
      expect(result.total).toBeGreaterThanOrEqual(4);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(100);
    });

    it('should filter audit logs by user_id', async () => {
      const result = await auditLog.query({
        user_id: '111e4567-e89b-12d3-a456-426614174000',
      });

      expect(result.logs).toBeDefined();
      expect(result.logs.length).toBeGreaterThanOrEqual(3);
      expect(result.logs.every((log) => log.user_id === '111e4567-e89b-12d3-a456-426614174000')).toBe(
        true,
      );
    });

    it('should filter audit logs by action_type', async () => {
      const result = await auditLog.query({
        action_type: 'test_query_vote_cast',
      });

      expect(result.logs).toBeDefined();
      expect(result.logs.length).toBe(2);
      expect(result.logs.every((log) => log.action_type === 'test_query_vote_cast')).toBe(true);
    });

    it('should filter audit logs by ip_address', async () => {
      const result = await auditLog.query({
        ip_address: '192.168.1.200',
      });

      expect(result.logs).toBeDefined();
      expect(result.logs.length).toBeGreaterThanOrEqual(1);
      expect(result.logs.every((log) => log.ip_address === '192.168.1.200')).toBe(true);
    });

    it('should filter audit logs by date range', async () => {
      const now = new Date();
      const oneHourAgo = new Date(now.getTime() - 3600 * 1000);

      const result = await auditLog.query({
        from: oneHourAgo,
        to: now,
      });

      expect(result.logs).toBeDefined();
      expect(result.logs.length).toBeGreaterThanOrEqual(4);
      expect(
        result.logs.every(
          (log) => log.created_at >= oneHourAgo && log.created_at <= now,
        ),
      ).toBe(true);
    });

    it('should filter audit logs by multiple criteria', async () => {
      const result = await auditLog.query({
        user_id: '111e4567-e89b-12d3-a456-426614174000',
        action_type: 'test_query_vote_cast',
        ip_address: '192.168.1.100',
      });

      expect(result.logs).toBeDefined();
      expect(result.logs.length).toBe(2);
      expect(
        result.logs.every(
          (log) =>
            log.user_id === '111e4567-e89b-12d3-a456-426614174000' &&
            log.action_type === 'test_query_vote_cast' &&
            log.ip_address === '192.168.1.100',
        ),
      ).toBe(true);
    });

    it('should support pagination', async () => {
      // Get first page
      const page1 = await auditLog.query({
        action_type: 'test_query_vote_cast',
        page: 1,
        limit: 1,
      });

      expect(page1.logs).toHaveLength(1);
      expect(page1.total).toBe(2);
      expect(page1.page).toBe(1);
      expect(page1.limit).toBe(1);

      // Get second page
      const page2 = await auditLog.query({
        action_type: 'test_query_vote_cast',
        page: 2,
        limit: 1,
      });

      expect(page2.logs).toHaveLength(1);
      expect(page2.total).toBe(2);
      expect(page2.page).toBe(2);
      expect(page2.limit).toBe(1);

      // Ensure pages have different entries
      expect(page1.logs[0].id).not.toBe(page2.logs[0].id);
    });

    it('should return logs in descending order by created_at', async () => {
      const result = await auditLog.query({
        user_id: '111e4567-e89b-12d3-a456-426614174000',
        limit: 10,
      });

      expect(result.logs.length).toBeGreaterThanOrEqual(2);

      // Verify descending order
      for (let i = 0; i < result.logs.length - 1; i++) {
        const current = result.logs[i].created_at.getTime();
        const next = result.logs[i + 1].created_at.getTime();
        expect(current).toBeGreaterThanOrEqual(next);
      }
    });

    it('should cap limit at 100 items per page', async () => {
      const result = await auditLog.query({
        limit: 500, // Request more than max
      });

      expect(result.limit).toBe(100); // Should be capped at 100
    });

    it('should handle invalid page numbers gracefully', async () => {
      const result = await auditLog.query({
        page: -5, // Invalid negative page
        limit: 10,
      });

      expect(result.page).toBe(1); // Should default to page 1
      expect(result.logs).toBeDefined();
    });

    it('should return empty results for non-existent filters', async () => {
      const result = await auditLog.query({
        user_id: 'nonexistent-uuid',
      });

      expect(result.logs).toHaveLength(0);
      expect(result.total).toBe(0);
    });

    it('should include all expected fields in query results', async () => {
      const result = await auditLog.query({
        action_type: 'test_query_vote_cast',
        limit: 1,
      });

      expect(result.logs).toHaveLength(1);

      const log = result.logs[0];
      expect(log).toHaveProperty('id');
      expect(log).toHaveProperty('user_id');
      expect(log).toHaveProperty('user_role');
      expect(log).toHaveProperty('action_type');
      expect(log).toHaveProperty('entity_type');
      expect(log).toHaveProperty('entity_id');
      expect(log).toHaveProperty('before_value');
      expect(log).toHaveProperty('after_value');
      expect(log).toHaveProperty('ip_address');
      expect(log).toHaveProperty('user_agent');
      expect(log).toHaveProperty('device_fingerprint_hash');
      expect(log).toHaveProperty('result');
      expect(log).toHaveProperty('metadata');
      expect(log).toHaveProperty('created_at');
      expect(log.created_at).toBeInstanceOf(Date);
    });
  });

  describe('Audit log append-only behavior', () => {
    it('should successfully INSERT audit log entries', async () => {
      const entry: AuditLogEntry = {
        action_type: 'test_append_only',
        result: 'success',
      };

      const auditId = await auditLog.create(entry);
      expect(auditId).toBeDefined();

      // Verify entry exists
      const result = await db.query('SELECT * FROM audit_logs WHERE id = $1', [auditId]);
      expect(result.rows).toHaveLength(1);
    });

    it('should prevent UPDATE operations on audit_logs (database-level enforcement)', async () => {
      // Create an entry
      const entry: AuditLogEntry = {
        action_type: 'test_update_prevention',
        result: 'success',
      };

      const auditId = await auditLog.create(entry);

      // Attempt to UPDATE directly via database (should fail due to DB permissions)
      // Note: This test validates the migration script grants only INSERT permission
      await expect(
        db.query('UPDATE audit_logs SET result = $1 WHERE id = $2', ['failure', auditId]),
      ).rejects.toThrow();
    });

    it('should prevent DELETE operations on audit_logs (database-level enforcement)', async () => {
      // Create an entry
      const entry: AuditLogEntry = {
        action_type: 'test_delete_prevention',
        result: 'success',
      };

      const auditId = await auditLog.create(entry);

      // Attempt to DELETE directly via database (should fail due to DB permissions)
      // Note: This test validates the migration script grants only INSERT permission
      await expect(db.query('DELETE FROM audit_logs WHERE id = $1', [auditId])).rejects.toThrow();
    });
  });
});
