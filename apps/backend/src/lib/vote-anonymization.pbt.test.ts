/**
 * Property-Based Test: Vote Anonymization — No Voter-Choice Link
 * 
 * **Property 2: Vote Anonymization Schema Validation**
 * 
 * This test verifies that the vote_records table schema does NOT contain
 * a voter_id column, ensuring votes cannot be directly linked to voters.
 * 
 * **Validates: Requirements 24.1, 24.3, 24.4**
 * 
 * Strategy:
 * - Query the PostgreSQL information_schema to get all columns in vote_records table
 * - Assert that 'voter_id' is never present in the column list
 * - Use fast-check to generate arbitrary vote record data and verify schema enforcement
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fc from 'fast-check';
import { db } from './db';
import { v4 as uuidv4 } from 'uuid';

describe('Property 2: Vote Anonymization — No Voter-Choice Link', () => {
  let testElectionId: string;
  let testCandidateId: string;
  let testElectionCandidateId: string;

  beforeAll(async () => {
    // Set up test election and candidate for vote record insertion tests
    const electionResult = await db.query(
      `INSERT INTO elections (name, category, status, start_time, end_time, created_by)
       VALUES ($1, $2, $3, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour', $4)
       RETURNING id`,
      ['Test Election PBT', 'National', 'active', uuidv4()]
    );
    testElectionId = electionResult.rows[0].id;

    const candidateResult = await db.query(
      `INSERT INTO candidates (name, party_affiliation, symbol)
       VALUES ($1, $2, $3)
       RETURNING id`,
      ['Test Candidate PBT', 'Test Party', 'symbol.png']
    );
    testCandidateId = candidateResult.rows[0].id;

    const ecResult = await db.query(
      `INSERT INTO election_candidates (election_id, candidate_id)
       VALUES ($1, $2)
       RETURNING id`,
      [testElectionId, testCandidateId]
    );
    testElectionCandidateId = ecResult.rows[0].id;
  });

  afterAll(async () => {
    // Clean up test data
    if (testElectionId) {
      await db.query('DELETE FROM vote_records WHERE election_id = $1', [testElectionId]);
      await db.query('DELETE FROM election_candidates WHERE election_id = $1', [testElectionId]);
      await db.query('DELETE FROM elections WHERE id = $1', [testElectionId]);
    }
    if (testCandidateId) {
      await db.query('DELETE FROM candidates WHERE id = $1', [testCandidateId]);
    }
    await db.end();
  });

  it('should verify vote_records table schema has NO voter_id column', async () => {
    // Query the PostgreSQL information_schema to get all columns in vote_records
    const result = await db.query(
      `SELECT column_name 
       FROM information_schema.columns 
       WHERE table_schema = 'public' 
       AND table_name = 'vote_records'`
    );

    const columns = result.rows.map((row) => row.column_name);

    // Assert voter_id is NOT in the column list
    expect(columns).not.toContain('voter_id');

    // Verify expected columns ARE present (positive validation)
    expect(columns).toContain('id');
    expect(columns).toContain('election_id');
    expect(columns).toContain('election_candidate_id');
    expect(columns).toContain('vote_token');
    expect(columns).toContain('encrypted_vote');
    expect(columns).toContain('encryption_key_id');
    expect(columns).toContain('timestamp');
  });

  it('should reject INSERT attempts with voter_id column (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          voteToken: fc.string({ minLength: 16, maxLength: 64 }),
          encryptedVote: fc.uint8Array({ minLength: 32, maxLength: 256 }),
          encryptionKeyId: fc.string({ minLength: 10, maxLength: 128 }),
        }),
        async (voteData) => {
          // Attempt to insert a vote record with voter_id should fail
          // (The schema doesn't have this column, so INSERT should fail)
          const fakeVoterId = uuidv4();

          try {
            await db.query(
              `INSERT INTO vote_records 
               (election_id, election_candidate_id, vote_token, encrypted_vote, encryption_key_id, voter_id)
               VALUES ($1, $2, $3, $4, $5, $6)`,
              [
                testElectionId,
                testElectionCandidateId,
                `token_${voteData.voteToken}_${Date.now()}_${Math.random()}`,
                Buffer.from(voteData.encryptedVote),
                voteData.encryptionKeyId,
                fakeVoterId,
              ]
            );

            // If we reach here, the schema incorrectly allowed voter_id
            throw new Error('SCHEMA VIOLATION: vote_records table accepted voter_id column');
          } catch (error: any) {
            // Expected: PostgreSQL should reject with 'column "voter_id" does not exist'
            expect(error.message).toMatch(/column "voter_id" (of relation "vote_records" )?does not exist/i);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should successfully INSERT valid vote records WITHOUT voter_id (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          voteToken: fc.string({ minLength: 16, maxLength: 64 }),
          encryptedVote: fc.uint8Array({ minLength: 32, maxLength: 256 }),
          encryptionKeyId: fc.string({ minLength: 10, maxLength: 128 }),
        }),
        async (voteData) => {
          // Insert WITHOUT voter_id should succeed
          const uniqueToken = `token_${voteData.voteToken}_${Date.now()}_${Math.random()}`;

          const result = await db.query(
            `INSERT INTO vote_records 
             (election_id, election_candidate_id, vote_token, encrypted_vote, encryption_key_id)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, election_id, election_candidate_id, vote_token`,
            [
              testElectionId,
              testElectionCandidateId,
              uniqueToken,
              Buffer.from(voteData.encryptedVote),
              voteData.encryptionKeyId,
            ]
          );

          // Verify the insert succeeded
          expect(result.rows).toHaveLength(1);
          expect(result.rows[0].election_id).toBe(testElectionId);
          expect(result.rows[0].election_candidate_id).toBe(testElectionCandidateId);
          expect(result.rows[0].vote_token).toBe(uniqueToken);

          // Clean up the inserted row
          await db.query('DELETE FROM vote_records WHERE id = $1', [result.rows[0].id]);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should verify SELECT queries on vote_records never return voter_id (100 iterations)', async () => {
    // First, insert some test vote records
    const testVoteIds: string[] = [];

    for (let i = 0; i < 5; i++) {
      const result = await db.query(
        `INSERT INTO vote_records 
         (election_id, election_candidate_id, vote_token, encrypted_vote, encryption_key_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [
          testElectionId,
          testElectionCandidateId,
          `select_test_token_${i}_${Date.now()}`,
          Buffer.from(new Uint8Array(32)),
          'test_key_id',
        ]
      );
      testVoteIds.push(result.rows[0].id);
    }

    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        // Query all vote records for the test election
        const result = await db.query(
          `SELECT * FROM vote_records WHERE election_id = $1`,
          [testElectionId]
        );

        // Verify each returned row does NOT have a voter_id property
        for (const row of result.rows) {
          expect(row).not.toHaveProperty('voter_id');

          // Verify expected properties ARE present
          expect(row).toHaveProperty('id');
          expect(row).toHaveProperty('election_id');
          expect(row).toHaveProperty('election_candidate_id');
          expect(row).toHaveProperty('vote_token');
          expect(row).toHaveProperty('encrypted_vote');
          expect(row).toHaveProperty('encryption_key_id');
          expect(row).toHaveProperty('timestamp');
        }
      }),
      { numRuns: 100 }
    );

    // Clean up
    for (const voteId of testVoteIds) {
      await db.query('DELETE FROM vote_records WHERE id = $1', [voteId]);
    }
  });
});
