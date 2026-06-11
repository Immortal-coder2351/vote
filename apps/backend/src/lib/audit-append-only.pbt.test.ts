/**
 * Property-Based Test: Audit Log Append-Only Invariant
 * 
 * **Property 9: Audit Log Is Append-Only**
 * 
 * This test verifies that the audit_logs table enforces append-only semantics
 * at the database permission level. The test generates sequences of audit entries,
 * inserts them into the database, then attempts UPDATE and DELETE operations
 * using the application database user. All modification attempts must fail with
 * permission errors.
 * 
 * **Validates: Requirements 9.4, 34.4**
 * 
 * Strategy:
 * - Generate sequences of arbitrary audit log entries using fast-check
 * - Insert entries into audit_logs table using auditLog.create()
 * - Attempt UPDATE operations directly via SQL
 * - Attempt DELETE operations directly via SQL
 * - Assert that UPDATE and DELETE operations fail with permission errors
 * - Verify that the entries remain unchanged after failed modification attempts
 * - Run 100+ iterations to test across diverse input space
 */

import { config } from 'dotenv';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';

// Load environment variables before importing modules that use them
config();

import * as fc from 'fast-check';
import { auditLog } from './audit';
import type { AuditLogEntry } from './audit';

describe('Property 9: Audit Log Is Append-Only', () => {
  let testDb: Pool;

  beforeAll(async () => {
    // Create a separate connection pool for testing
    testDb = new Pool({
      connectionString: process.env['DATABASE_URL'],
      max: 5,
    });
  });

  afterAll(async () => {
    // Close the test database connection
    await testDb.end();
  });

  /**
   * Arbitrary generator for audit log entries.
   * Generates valid audit log entries with random but realistic data.
   */
  const auditLogEntryArbitrary = (): fc.Arbitrary<AuditLogEntry> => {
    return fc.record({
      user_id: fc.option(fc.uuid(), { nil: null }),
      user_role: fc.option(fc.constantFrom('voter', 'admin'), { nil: null }),
      action_type: fc.oneof(
        fc.constant('user.login'),
        fc.constant('user.logout'),
        fc.constant('vote.cast'),
        fc.constant('election.create'),
        fc.constant('election.publish'),
        fc.constant('admin.approve_voter'),
        fc.constant('verification.aadhaar'),
        fc.constant('verification.pan'),
        fc.constant('verification.face'),
        fc.constant('verification.voter_id'),
        fc.string({ minLength: 5, maxLength: 50 }),
      ),
      entity_type: fc.option(
        fc.constantFrom('voter', 'admin', 'election', 'candidate', 'vote'),
        { nil: null }
      ),
      entity_id: fc.option(fc.uuid(), { nil: null }),
      before_value: fc.option(
        fc.record({
          status: fc.constantFrom('pending', 'approved', 'rejected', 'active'),
          value: fc.string({ maxLength: 100 }),
        }),
        { nil: null }
      ),
      after_value: fc.option(
        fc.record({
          status: fc.constantFrom('pending', 'approved', 'rejected', 'active'),
          value: fc.string({ maxLength: 100 }),
        }),
        { nil: null }
      ),
      ip_address: fc.option(
        fc.oneof(
          // IPv4
          fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255), fc.nat(255))
            .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`),
          // IPv6 (simplified)
          fc.constant('::1'),
          fc.constant('2001:db8::1'),
        ),
        { nil: null }
      ),
      user_agent: fc.option(
        fc.oneof(
          fc.constant('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0'),
          fc.constant('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/537.36'),
          fc.constant('Mozilla/5.0 (X11; Linux x86_64) Firefox/121.0'),
          fc.string({ minLength: 10, maxLength: 200 }),
        ),
        { nil: null }
      ),
      device_fingerprint_hash: fc.option(
        fc.hexaString({ minLength: 64, maxLength: 64 }),
        { nil: null }
      ),
      result: fc.constantFrom('success', 'failure', 'blocked'),
      metadata: fc.option(
        fc.record({
          reason: fc.option(fc.string({ maxLength: 100 }), { nil: undefined }),
          details: fc.option(fc.string({ maxLength: 200 }), { nil: undefined }),
          timestamp: fc.option(fc.nat(), { nil: undefined }),
        }),
        { nil: null }
      ),
    });
  };

  it('should reject UPDATE operations on audit_logs with permission error (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(auditLogEntryArbitrary(), { minLength: 1, maxLength: 5 }),
        async (entries) => {
          const insertedIds: string[] = [];

          try {
            // Step 1: Insert audit log entries using the auditLog service
            for (const entry of entries) {
              const id = await auditLog.create(entry);
              insertedIds.push(id);
            }

            // Step 2: Attempt to UPDATE each inserted entry
            for (const id of insertedIds) {
              // Read the original entry first
              const originalResult = await testDb.query(
                'SELECT * FROM audit_logs WHERE id = $1',
                [id]
              );
              const originalEntry = originalResult.rows[0];
              expect(originalEntry).toBeDefined();

              // Attempt UPDATE operation - should fail with permission error
              let updateError: Error | null = null;
              try {
                await testDb.query(
                  'UPDATE audit_logs SET result = $1 WHERE id = $2',
                  ['blocked', id]
                );
              } catch (error) {
                updateError = error as Error;
              }

              // Assert that UPDATE operation failed with permission error
              expect(updateError).not.toBeNull();
              expect(updateError?.message).toMatch(
                /permission denied|insufficient privilege/i
              );

              // Verify the entry was NOT modified
              const verifyResult = await testDb.query(
                'SELECT * FROM audit_logs WHERE id = $1',
                [id]
              );
              const unchangedEntry = verifyResult.rows[0];

              // Assert all fields remain identical
              expect(unchangedEntry.result).toBe(originalEntry.result);
              expect(unchangedEntry.action_type).toBe(originalEntry.action_type);
              expect(unchangedEntry.user_id).toBe(originalEntry.user_id);
              expect(unchangedEntry.created_at.getTime()).toBe(
                originalEntry.created_at.getTime()
              );
            }
          } finally {
            // Cleanup: Try to delete test entries (will also fail, but we'll try via superuser in real scenario)
            // In test environment, we'll leave them or use a separate cleanup mechanism
            // For now, we'll attempt DELETE to also verify it fails
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should reject DELETE operations on audit_logs with permission error (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(auditLogEntryArbitrary(), { minLength: 1, maxLength: 5 }),
        async (entries) => {
          const insertedIds: string[] = [];

          try {
            // Step 1: Insert audit log entries using the auditLog service
            for (const entry of entries) {
              const id = await auditLog.create(entry);
              insertedIds.push(id);
            }

            // Step 2: Verify entries exist
            for (const id of insertedIds) {
              const result = await testDb.query(
                'SELECT * FROM audit_logs WHERE id = $1',
                [id]
              );
              expect(result.rows.length).toBe(1);
            }

            // Step 3: Attempt to DELETE each inserted entry
            for (const id of insertedIds) {
              // Attempt DELETE operation - should fail with permission error
              let deleteError: Error | null = null;
              try {
                await testDb.query('DELETE FROM audit_logs WHERE id = $1', [id]);
              } catch (error) {
                deleteError = error as Error;
              }

              // Assert that DELETE operation failed with permission error
              expect(deleteError).not.toBeNull();
              expect(deleteError?.message).toMatch(
                /permission denied|insufficient privilege/i
              );

              // Verify the entry still exists
              const verifyResult = await testDb.query(
                'SELECT * FROM audit_logs WHERE id = $1',
                [id]
              );
              expect(verifyResult.rows.length).toBe(1);
            }
          } finally {
            // Entries remain in the database (append-only)
            // In production, audit logs are retained for 5 years per Requirement 34.4
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should allow INSERT and SELECT operations while blocking UPDATE and DELETE (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        auditLogEntryArbitrary(),
        async (entry) => {
          let insertedId: string | null = null;

          try {
            // Step 1: INSERT operation should succeed
            insertedId = await auditLog.create(entry);
            expect(insertedId).toBeDefined();
            expect(typeof insertedId).toBe('string');

            // Step 2: SELECT operation should succeed
            const selectResult = await testDb.query(
              'SELECT * FROM audit_logs WHERE id = $1',
              [insertedId]
            );
            expect(selectResult.rows.length).toBe(1);
            const selectedEntry = selectResult.rows[0];

            // Verify inserted data matches
            expect(selectedEntry.action_type).toBe(entry.action_type);
            expect(selectedEntry.result).toBe(entry.result);
            if (entry.user_id) {
              expect(selectedEntry.user_id).toBe(entry.user_id);
            }

            // Step 3: UPDATE operation should fail
            let updateError: Error | null = null;
            try {
              await testDb.query(
                'UPDATE audit_logs SET action_type = $1 WHERE id = $2',
                ['modified.action', insertedId]
              );
            } catch (error) {
              updateError = error as Error;
            }
            expect(updateError).not.toBeNull();
            expect(updateError?.message).toMatch(
              /permission denied|insufficient privilege/i
            );

            // Step 4: DELETE operation should fail
            let deleteError: Error | null = null;
            try {
              await testDb.query('DELETE FROM audit_logs WHERE id = $1', [
                insertedId,
              ]);
            } catch (error) {
              deleteError = error as Error;
            }
            expect(deleteError).not.toBeNull();
            expect(deleteError?.message).toMatch(
              /permission denied|insufficient privilege/i
            );

            // Step 5: Verify entry remains unchanged after failed operations
            const finalResult = await testDb.query(
              'SELECT * FROM audit_logs WHERE id = $1',
              [insertedId]
            );
            expect(finalResult.rows.length).toBe(1);
            const finalEntry = finalResult.rows[0];

            // Assert all critical fields remain unchanged
            expect(finalEntry.id).toBe(selectedEntry.id);
            expect(finalEntry.action_type).toBe(selectedEntry.action_type);
            expect(finalEntry.result).toBe(selectedEntry.result);
            expect(finalEntry.user_id).toBe(selectedEntry.user_id);
            expect(finalEntry.created_at.getTime()).toBe(
              selectedEntry.created_at.getTime()
            );
          } finally {
            // Entry remains in database (append-only invariant)
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should maintain append-only invariant across batch operations (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(auditLogEntryArbitrary(), { minLength: 3, maxLength: 10 }),
        async (entries) => {
          const insertedIds: string[] = [];

          try {
            // Step 1: Insert multiple entries in sequence
            for (const entry of entries) {
              const id = await auditLog.create(entry);
              insertedIds.push(id);
            }

            // Step 2: Verify all entries exist
            const allEntriesResult = await testDb.query(
              'SELECT * FROM audit_logs WHERE id = ANY($1) ORDER BY created_at ASC',
              [insertedIds]
            );
            expect(allEntriesResult.rows.length).toBe(entries.length);

            // Step 3: Attempt batch UPDATE (should fail)
            let batchUpdateError: Error | null = null;
            try {
              await testDb.query(
                'UPDATE audit_logs SET result = $1 WHERE id = ANY($2)',
                ['blocked', insertedIds]
              );
            } catch (error) {
              batchUpdateError = error as Error;
            }
            expect(batchUpdateError).not.toBeNull();
            expect(batchUpdateError?.message).toMatch(
              /permission denied|insufficient privilege/i
            );

            // Step 4: Attempt batch DELETE (should fail)
            let batchDeleteError: Error | null = null;
            try {
              await testDb.query('DELETE FROM audit_logs WHERE id = ANY($1)', [
                insertedIds,
              ]);
            } catch (error) {
              batchDeleteError = error as Error;
            }
            expect(batchDeleteError).not.toBeNull();
            expect(batchDeleteError?.message).toMatch(
              /permission denied|insufficient privilege/i
            );

            // Step 5: Verify all entries still exist and are unchanged
            const verifyResult = await testDb.query(
              'SELECT COUNT(*) as count FROM audit_logs WHERE id = ANY($1)',
              [insertedIds]
            );
            expect(parseInt(verifyResult.rows[0].count, 10)).toBe(entries.length);
          } finally {
            // Entries remain in database (append-only invariant)
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should prevent UPDATE via different SQL patterns (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        auditLogEntryArbitrary(),
        async (entry) => {
          const id = await auditLog.create(entry);

          // Test various UPDATE patterns that should all fail
          const updatePatterns = [
            // Direct UPDATE
            {
              sql: 'UPDATE audit_logs SET result = $1 WHERE id = $2',
              params: ['blocked', id],
            },
            // UPDATE with multiple columns
            {
              sql: 'UPDATE audit_logs SET result = $1, action_type = $2 WHERE id = $3',
              params: ['blocked', 'modified', id],
            },
            // UPDATE without WHERE (dangerous, but should still fail)
            {
              sql: 'UPDATE audit_logs SET result = $1',
              params: ['blocked'],
            },
            // UPDATE using subquery
            {
              sql: 'UPDATE audit_logs SET result = $1 WHERE id IN (SELECT id FROM audit_logs WHERE id = $2)',
              params: ['blocked', id],
            },
          ];

          for (const pattern of updatePatterns) {
            let updateError: Error | null = null;
            try {
              await testDb.query(pattern.sql, pattern.params);
            } catch (error) {
              updateError = error as Error;
            }

            // Assert that UPDATE operation failed
            expect(updateError).not.toBeNull();
            expect(updateError?.message).toMatch(
              /permission denied|insufficient privilege/i
            );
          }

          // Verify entry remains unchanged
          const result = await testDb.query(
            'SELECT * FROM audit_logs WHERE id = $1',
            [id]
          );
          expect(result.rows.length).toBe(1);
          expect(result.rows[0].action_type).toBe(entry.action_type);
          expect(result.rows[0].result).toBe(entry.result);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should prevent DELETE via different SQL patterns (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        auditLogEntryArbitrary(),
        async (entry) => {
          const id = await auditLog.create(entry);

          // Test various DELETE patterns that should all fail
          const deletePatterns = [
            // Direct DELETE
            {
              sql: 'DELETE FROM audit_logs WHERE id = $1',
              params: [id],
            },
            // DELETE with complex WHERE
            {
              sql: 'DELETE FROM audit_logs WHERE id = $1 AND result = $2',
              params: [id, entry.result],
            },
            // DELETE using subquery
            {
              sql: 'DELETE FROM audit_logs WHERE id IN (SELECT id FROM audit_logs WHERE id = $1)',
              params: [id],
            },
            // TRUNCATE would also be blocked, but is DDL not DML
          ];

          for (const pattern of deletePatterns) {
            let deleteError: Error | null = null;
            try {
              await testDb.query(pattern.sql, pattern.params);
            } catch (error) {
              deleteError = error as Error;
            }

            // Assert that DELETE operation failed
            expect(deleteError).not.toBeNull();
            expect(deleteError?.message).toMatch(
              /permission denied|insufficient privilege/i
            );
          }

          // Verify entry still exists
          const result = await testDb.query(
            'SELECT COUNT(*) as count FROM audit_logs WHERE id = $1',
            [id]
          );
          expect(parseInt(result.rows[0].count, 10)).toBe(1);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should maintain referential integrity during failed modification attempts (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          entry: auditLogEntryArbitrary(),
          attempts: fc.integer({ min: 1, max: 5 }),
        }),
        async ({ entry, attempts }) => {
          const id = await auditLog.create(entry);

          // Read original entry
          const originalResult = await testDb.query(
            'SELECT * FROM audit_logs WHERE id = $1',
            [id]
          );
          const original = originalResult.rows[0];

          // Attempt multiple UPDATE/DELETE operations
          for (let i = 0; i < attempts; i++) {
            // Try UPDATE
            try {
              await testDb.query(
                'UPDATE audit_logs SET result = $1 WHERE id = $2',
                ['modified', id]
              );
            } catch {
              // Expected to fail
            }

            // Try DELETE
            try {
              await testDb.query('DELETE FROM audit_logs WHERE id = $1', [id]);
            } catch {
              // Expected to fail
            }
          }

          // Verify entry remains completely unchanged
          const finalResult = await testDb.query(
            'SELECT * FROM audit_logs WHERE id = $1',
            [id]
          );
          const final = finalResult.rows[0];

          // Deep equality check on all fields
          expect(final.id).toBe(original.id);
          expect(final.user_id).toBe(original.user_id);
          expect(final.user_role).toBe(original.user_role);
          expect(final.action_type).toBe(original.action_type);
          expect(final.entity_type).toBe(original.entity_type);
          expect(final.entity_id).toBe(original.entity_id);
          expect(final.result).toBe(original.result);
          expect(final.created_at.getTime()).toBe(original.created_at.getTime());

          // Verify JSON fields if present
          if (original.before_value) {
            expect(JSON.stringify(final.before_value)).toBe(
              JSON.stringify(original.before_value)
            );
          }
          if (original.after_value) {
            expect(JSON.stringify(final.after_value)).toBe(
              JSON.stringify(original.after_value)
            );
          }
          if (original.metadata) {
            expect(JSON.stringify(final.metadata)).toBe(
              JSON.stringify(original.metadata)
            );
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
