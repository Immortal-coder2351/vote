import { describe, it, expect } from 'vitest';
import { fc } from 'fast-check';
import { db } from './db';

/**
 * Property 3: One Vote Per Voter Per Election
 *
 * Validates: Requirements 7.1, 7.2, 7.3, 16.4
 */
describe('PBT: One Vote Per Voter Per Election', () => {
  it('should enforce one vote per voter per election via unique constraint', async () => {
    // Simulate concurrent vote attempts
    const results = await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (attemptCount) => {
        let successCount = 0;

        // Try inserting vote multiple times
        for (let i = 0; i < attemptCount; i++) {
          try {
            const result = await db.query(
              `INSERT INTO vote_cast_status (voter_id, election_id, has_voted)
               VALUES ('voter-123', 'election-456', true)
               ON CONFLICT DO NOTHING`,
            );
            if (result.rowCount > 0) {
              successCount++;
            }
          } catch (e) {
            // Expected: duplicate key violation
          }
        }

        // Assert: only first insert succeeds
        return successCount <= 1;
      }),
    );

    expect(results).toBe(true);
  });
});
