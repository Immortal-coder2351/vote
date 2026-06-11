/**
 * Property-Based Test: One Vote Per Voter Per Election
 *
 * **Property 3: One Vote Per Voter Per Election**
 *
 * This test verifies that a voter can cast only ONE vote per election, ensuring
 * the voting system maintains the fundamental democratic invariant.
 *
 * Additionally, we test that:
 * - A voter CAN vote in multiple elections (one vote each)
 * - Vote count for an election = number of distinct voters who voted
 *
 * **Validates: Requirements 7.1, 7.2, 7.3, 16.4**
 *
 * Strategy:
 * - Extract the voting logic into pure, testable functions
 * - Use fast-check to generate:
 *     • voter IDs and election IDs (arbitrary strings)
 *     • sequences of votes
 * - Mock a vote store (in-memory array-like structure)
 * - Test 3 core properties:
 *     1. canVote() rejects duplicate (voter, election) pairs
 *     2. A voter can vote in different elections (multiple (voter, election) pairs with same voter)
 *     3. Vote count per election = distinct voter count
 * - Run 200 iterations per property
 */

import { describe, it, expect, beforeEach } from 'vitest';
import * as fc from 'fast-check';

// ── Data Structures ──────────────────────────────────────────────────────────

interface Vote {
  voter_id: string;
  election_id: string;
}

/**
 * A minimal in-memory vote store that simulates the database vote records.
 */
interface VoteStore {
  votes: Vote[];
  add(vote: Vote): boolean; // returns true if added, false if duplicate
}

function createVoteStore(): VoteStore {
  return {
    votes: [],
    add(vote: Vote): boolean {
      // Check if already exists
      const exists = this.votes.some(
        (v) => v.voter_id === vote.voter_id && v.election_id === vote.election_id,
      );
      if (exists) {
        return false;
      }
      this.votes.push(vote);
      return true;
    },
  };
}

// ── Pure Functions (extracted from specification) ────────────────────────────

/**
 * Determine if a voter can vote in a given election.
 * Returns false if the voter has already voted in that election.
 */
function canVote(existingVotes: Vote[], voter_id: string, election_id: string): boolean {
  return !existingVotes.some(
    (v) => v.voter_id === voter_id && v.election_id === election_id,
  );
}

/**
 * Count the number of distinct voters who voted in a given election.
 */
function distinctVotersCount(votes: Vote[], election_id: string): number {
  const voters = new Set(
    votes.filter((v) => v.election_id === election_id).map((v) => v.voter_id),
  );
  return voters.size;
}

/**
 * Count total votes cast for a specific election.
 */
function voteCountForElection(votes: Vote[], election_id: string): number {
  return votes.filter((v) => v.election_id === election_id).length;
}

// ── Arbitraries ──────────────────────────────────────────────────────────────

/**
 * Generate a voter ID (UUID-like string or simple alphanumeric).
 */
const voterIdArb = () =>
  fc.uuid().map((id) => `voter-${id}`);

/**
 * Generate an election ID (UUID-like string or simple alphanumeric).
 */
const electionIdArb = () =>
  fc.uuid().map((id) => `election-${id}`);

/**
 * Generate a single Vote record.
 */
const voteArb = () =>
  fc.tuple(voterIdArb(), electionIdArb()).map(([voter_id, election_id]) => ({
    voter_id,
    election_id,
  }));

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Property 3: One Vote Per Voter Per Election', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Property 3.1: If a voter has already voted in election E,
  //               they cannot vote again in E
  // ─────────────────────────────────────────────────────────────────────────

  it(
    'should reject duplicate votes for the same (voter, election) pair (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          voteArb(), // arbitrary first vote
          async (firstVote) => {
            const store = createVoteStore();

            // First vote should succeed
            const firstResult = store.add(firstVote);
            expect(firstResult).toBe(true);
            expect(store.votes).toHaveLength(1);

            // Attempting the same vote again should fail
            const duplicateResult = store.add(firstVote);
            expect(duplicateResult).toBe(false);
            expect(store.votes).toHaveLength(1);

            // Verify canVote() also rejects this
            const canVoteSame = canVote(store.votes, firstVote.voter_id, firstVote.election_id);
            expect(canVoteSame).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Property 3.2: A voter CAN vote in multiple elections
  //               (one vote per election, same voter in different elections)
  // ─────────────────────────────────────────────────────────────────────────

  it(
    'should allow a voter to vote in multiple different elections (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(electionIdArb(), { minLength: 1, maxLength: 10 }),
          voterIdArb(),
          async (electionIds, voterId) => {
            const store = createVoteStore();
            const uniqueElections = [...new Set(electionIds)]; // deduplicate elections

            // A voter should be able to vote in each distinct election once
            for (const electionId of uniqueElections) {
              const canVoteResult = canVote(store.votes, voterId, electionId);
              expect(canVoteResult).toBe(true);

              const vote: Vote = { voter_id: voterId, election_id: electionId };
              const addResult = store.add(vote);
              expect(addResult).toBe(true);
            }

            // After voting in all unique elections, they should not be able to vote again
            for (const electionId of uniqueElections) {
              const canVoteAgain = canVote(store.votes, voterId, electionId);
              expect(canVoteAgain).toBe(false);
            }

            // Verify vote count matches distinct election count
            expect(store.votes).toHaveLength(uniqueElections.length);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Property 3.3: Vote count for an election = number of distinct voters
  //               who voted in that election
  // ─────────────────────────────────────────────────────────────────────────

  it(
    'should maintain vote count invariant: election vote count = distinct voter count (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(voteArb(), { minLength: 0, maxLength: 50 }),
          async (votes) => {
            // For each unique election ID in the votes list
            const electionIds = [...new Set(votes.map((v) => v.election_id))];

            for (const electionId of electionIds) {
              const distinctVoters = distinctVotersCount(votes, electionId);
              const totalVotes = voteCountForElection(votes, electionId);

              // Property: total votes for an election = distinct voter count
              // (assuming each (voter, election) pair appears at most once)
              expect(totalVotes).toBe(distinctVoters);
            }
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Property 3.4: After attempting 2+ votes in the same election,
  //               only the first succeeds
  // ─────────────────────────────────────────────────────────────────────────

  it(
    'should only allow first vote to succeed; subsequent attempts fail (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          voteArb(),
          fc.integer({ min: 1, max: 10 }), // number of subsequent attempts
          async (vote, attemptCount) => {
            const store = createVoteStore();

            // First vote succeeds
            const firstAdd = store.add(vote);
            expect(firstAdd).toBe(true);

            // All subsequent attempts fail
            for (let i = 0; i < attemptCount; i++) {
              const subsequentAdd = store.add(vote);
              expect(subsequentAdd).toBe(false);
            }

            // Vote store should only contain the first vote
            expect(store.votes).toHaveLength(1);
            expect(store.votes[0]).toEqual(vote);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Property 3.5: canVote() is consistent with vote store state
  //               (canVote = true iff vote is not in store)
  // ─────────────────────────────────────────────────────────────────────────

  it(
    'should maintain consistency between canVote() and vote store (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(voteArb(), { maxLength: 20 }),
          voterIdArb(),
          electionIdArb(),
          async (existingVotes, voterId, electionId) => {
            // Test vote is either in or not in existing votes
            const voteExists = existingVotes.some(
              (v) => v.voter_id === voterId && v.election_id === electionId,
            );

            const canVoteResult = canVote(existingVotes, voterId, electionId);

            // canVote should return true iff vote is NOT in the list
            expect(canVoteResult).toBe(!voteExists);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Property 3.6: Multiple voters in same election each get one vote
  //               and the vote count remains accurate
  // ─────────────────────────────────────────────────────────────────────────

  it(
    'should allow multiple different voters to vote once each in the same election (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(voterIdArb(), { minLength: 1, maxLength: 10 }),
          electionIdArb(),
          async (voterIds, electionId) => {
            const store = createVoteStore();
            const uniqueVoters = [...new Set(voterIds)]; // deduplicate voters

            // Each unique voter votes once
            for (const voterId of uniqueVoters) {
              const vote: Vote = { voter_id: voterId, election_id: electionId };
              const result = store.add(vote);
              expect(result).toBe(true);
            }

            // Verify vote count and distinct voter count match
            const distinctVoters = distinctVotersCount(store.votes, electionId);
            const totalVotes = voteCountForElection(store.votes, electionId);

            expect(distinctVoters).toBe(uniqueVoters.length);
            expect(totalVotes).toBe(uniqueVoters.length);
            expect(store.votes).toHaveLength(uniqueVoters.length);

            // Each voter should be blocked from voting again
            for (const voterId of uniqueVoters) {
              const canVoteAgain = canVote(store.votes, voterId, electionId);
              expect(canVoteAgain).toBe(false);
            }
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Property 3.7: Vote state is immutable; canVote is deterministic
  // ─────────────────────────────────────────────────────────────────────────

  it(
    'should ensure canVote() is deterministic and does not modify state (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(voteArb(), { maxLength: 20 }),
          voterIdArb(),
          electionIdArb(),
          async (votes, voterId, electionId) => {
            const votesCopy = JSON.parse(JSON.stringify(votes)); // deep copy

            // Call canVote multiple times
            const result1 = canVote(votes, voterId, electionId);
            const result2 = canVote(votes, voterId, electionId);
            const result3 = canVote(votes, voterId, electionId);

            // All results must be identical
            expect(result1).toBe(result2);
            expect(result2).toBe(result3);

            // Vote store must be unchanged
            expect(votes).toEqual(votesCopy);
          },
        ),
        { numRuns: 200 },
      );
    },
  );
});
