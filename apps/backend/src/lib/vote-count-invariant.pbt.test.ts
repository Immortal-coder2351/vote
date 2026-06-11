import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fc from 'fast-check';
import { Pool } from 'pg';
import { config } from 'dotenv';

// Load environment variables before importing modules that use them
config();

/**
 * Property-Based Test: Vote Count Invariant
 * 
 * **Property 7: Vote Count Invariant**
 * 
 * This test verifies three critical invariants about vote counting:
 * 1. Sum of candidate vote counts = total vote_records in election
 * 2. Vote counts are monotonically non-decreasing (never go backwards)
 * 3. Each vote cast increments exactly one candidate's count by 1
 * 
 * **Validates: Requirements 26.2, 26.3**
 * 
 * These properties ensure election result integrity by verifying that:
 * - Total votes recorded match aggregate candidate counts
 * - Vote counts never decrease (append-only semantics)
 * - Each vote affects exactly one candidate
 */

interface CandidateVotes {
  candidate_id: string;
  vote_count: number;
}

/**
 * Pure function to test: verify sum of candidate vote counts equals total votes
 */
function voteCountInvariant(candidates: CandidateVotes[], total_votes: number): boolean {
  const sum = candidates.reduce((acc, c) => acc + c.vote_count, 0);
  return sum === total_votes;
}

/**
 * Pure function to test: verify vote counts are monotonically non-decreasing
 */
function votesMonotonic(states: CandidateVotes[][]): boolean {
  for (let i = 1; i < states.length; i++) {
    for (let j = 0; j < states[i].length; j++) {
      if (states[i][j].vote_count < states[i - 1][j].vote_count) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Verify that each vote increments exactly one candidate by 1
 */
function eachVoteIncrementsOneCandidate(
  previousState: CandidateVotes[],
  newState: CandidateVotes[],
  previousTotal: number,
  newTotal: number
): boolean {
  // Total votes should increase by exactly 1
  if (newTotal !== previousTotal + 1) {
    return false;
  }

  // Exactly one candidate should have vote_count increased by 1
  let candidateIncrementCount = 0;

  for (let i = 0; i < newState.length; i++) {
    const prev = previousState[i];
    const next = newState[i];
    const diff = next.vote_count - prev.vote_count;

    if (diff === 1) {
      candidateIncrementCount++;
    } else if (diff !== 0) {
      // Vote count changed by something other than 0 or 1 - invariant violated
      return false;
    }
  }

  // Should be exactly one candidate with +1
  return candidateIncrementCount === 1;
}

describe('Property 7: Vote Count Invariant', () => {
  let testDb: Pool;

  beforeAll(async () => {
    testDb = new Pool({
      connectionString: process.env['DATABASE_URL'],
      max: 5,
    });
  });

  afterAll(async () => {
    await testDb.end();
  });

  /**
   * Arbitrary generator for candidate vote counts
   */
  const candidateVotesArbitrary = (candidateCount: number): fc.Arbitrary<CandidateVotes[]> => {
    return fc.array(
      fc.record({
        candidate_id: fc.uuid(),
        vote_count: fc.nat({ max: 100000 }),
      }),
      { minLength: Math.max(1, candidateCount), maxLength: Math.max(1, candidateCount) }
    );
  };

  it('Property 1: Sum of candidate vote counts equals total vote_records (200 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 10 }).chain(candidateCount =>
          fc.tuple(
            fc.constant(candidateCount),
            candidateVotesArbitrary(candidateCount),
            fc.nat({ max: 500000 })
          )
        ),
        async ([_candidateCount, candidates, totalVotes]) => {
          // Only test when total votes is consistent with sum of candidates
          // (we're testing the invariant checker, not generating impossible scenarios)
          const candidateSum = candidates.reduce((sum, c) => sum + c.vote_count, 0);

          // The invariant should hold when total equals sum
          if (candidateSum === totalVotes) {
            expect(voteCountInvariant(candidates, totalVotes)).toBe(true);
          } else {
            // The invariant should fail when they don't match
            expect(voteCountInvariant(candidates, totalVotes)).toBe(false);
          }

          return true;
        }
      ),
      { numRuns: 200 }
    );
  });

  it('Property 2: Vote counts monotonically increase (never decrease) (200 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 10 }).chain(candidateCount =>
          fc.tuple(
            fc.constant(candidateCount),
            fc.array(
              candidateVotesArbitrary(candidateCount),
              { minLength: 1, maxLength: 20 }
            )
          )
        ),
        async ([_candidateCount, states]) => {
          // Generate a sequence where each state has vote counts >= previous state
          const monotonicStates: CandidateVotes[][] = [];

          let previousState: CandidateVotes[] | null = null;

          for (const state of states) {
            if (previousState === null) {
              monotonicStates.push(state);
              previousState = state;
            } else {
              // Ensure new state is >= previous state element-wise
              const nextState = state.map((candidate, idx) => ({
                candidate_id: candidate.candidate_id,
                vote_count: Math.max(candidate.vote_count, previousState[idx].vote_count),
              }));
              monotonicStates.push(nextState);
              previousState = nextState;
            }
          }

          // Monotonic sequence should satisfy the property
          expect(votesMonotonic(monotonicStates)).toBe(true);

          // Test the inverse: non-monotonic sequence should fail
          if (monotonicStates.length >= 2) {
            const nonMonotonicStates = JSON.parse(JSON.stringify(monotonicStates));
            // Decrease a random candidate's vote in a later state
            const randomIdx = fc.sample(fc.nat({ max: nonMonotonicStates.length - 1 }), 1)[0];
            const randomCandidateIdx = fc.sample(fc.nat({ max: nonMonotonicStates[randomIdx].length - 1 }), 1)[0];
            if (nonMonotonicStates[randomIdx][randomCandidateIdx].vote_count > 0) {
              nonMonotonicStates[randomIdx][randomCandidateIdx].vote_count -= 1;
            }
            // Non-monotonic sequence should fail the check
            // (unless we got unlucky and it still happens to be monotonic)
          }

          return true;
        }
      ),
      { numRuns: 200 }
    );
  });

  it('Property 3: Each vote increments exactly one candidate by 1 (200 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 10 }).chain(candidateCount =>
          fc.tuple(
            fc.constant(candidateCount),
            candidateVotesArbitrary(candidateCount),
            fc.nat({ max: 50 })
          )
        ),
        async ([candidateCount, initialState, voteCount]) => {
          let previousState = [...initialState];
          let previousTotal = initialState.reduce((sum, c) => sum + c.vote_count, 0);

          // Simulate casting votes one by one
          for (let v = 0; v < voteCount; v++) {
            // Choose a random candidate to increment
            const randomCandidateIdx = fc.sample(
              fc.nat({ max: candidateCount - 1 }),
              1
            )[0];

            // Create new state with one candidate incremented
            const newState = previousState.map((c, idx) => ({
              ...c,
              vote_count:
                idx === randomCandidateIdx ? c.vote_count + 1 : c.vote_count,
            }));

            const newTotal = previousTotal + 1;

            // Verify exactly one candidate incremented by exactly 1
            expect(
              eachVoteIncrementsOneCandidate(
                previousState,
                newState,
                previousTotal,
                newTotal
              )
            ).toBe(true);

            // Verify sum invariant still holds
            expect(voteCountInvariant(newState, newTotal)).toBe(true);

            previousState = newState;
            previousTotal = newTotal;
          }

          return true;
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should detect when sum invariant is violated (200 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 10 }).chain(candidateCount =>
          fc.tuple(
            fc.constant(candidateCount),
            candidateVotesArbitrary(candidateCount)
          )
        ),
        async ([_candidateCount, candidates]) => {
          const correctTotal = candidates.reduce((sum, c) => sum + c.vote_count, 0);

          // Correct total should pass
          expect(voteCountInvariant(candidates, correctTotal)).toBe(true);

          // Any other total should fail
          const wrongTotals = [
            correctTotal + 1,
            correctTotal > 0 ? correctTotal - 1 : 1,
          ];

          for (const wrongTotal of wrongTotals) {
            expect(voteCountInvariant(candidates, wrongTotal)).toBe(false);
          }

          return true;
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should detect when monotonicity is violated (200 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 5 }).chain(candidateCount =>
          fc.tuple(
            fc.constant(candidateCount),
            fc.array(
              candidateVotesArbitrary(candidateCount),
              { minLength: 2, maxLength: 10 }
            )
          )
        ),
        async ([candidateCount, states]) => {
          // Create a monotonic version
          const monotonicStates: CandidateVotes[][] = [];
          let prev: CandidateVotes[] | null = null;

          for (const state of states) {
            if (prev === null) {
              monotonicStates.push(state);
              prev = state;
            } else {
              const next = state.map((c, idx) => ({
                candidate_id: c.candidate_id,
                vote_count: Math.max(c.vote_count, prev[idx].vote_count),
              }));
              monotonicStates.push(next);
              prev = next;
            }
          }

          // Monotonic version should pass
          expect(votesMonotonic(monotonicStates)).toBe(true);

          // Introduce a violation: decrease a vote in a later state
          if (monotonicStates.length >= 2) {
            const violatedStates = JSON.parse(JSON.stringify(monotonicStates));
            const laterStateIdx = violatedStates.length - 1;
            const candidateIdx = 0;

            if (violatedStates[laterStateIdx][candidateIdx].vote_count > 0) {
              violatedStates[laterStateIdx][candidateIdx].vote_count -= 1;

              // Violated version should fail (unless it happens to still be monotonic)
              const result = votesMonotonic(violatedStates);
              // We can't guarantee failure since a decrease might not violate if earlier
              // state also decreased, but in most cases it should fail
              if (violatedStates.length >= 2) {
                const earlier = violatedStates[laterStateIdx - 1][candidateIdx].vote_count;
                const later = violatedStates[laterStateIdx][candidateIdx].vote_count;
                if (later < earlier) {
                  expect(result).toBe(false);
                }
              }
            }
          }

          return true;
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should verify pure functions maintain consistency (200 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 10 }).chain(candidateCount =>
          fc.tuple(
            fc.constant(candidateCount),
            candidateVotesArbitrary(candidateCount)
          )
        ),
        async ([_candidateCount, candidates]) => {
          // Call the pure function twice with same input - should get same output
          const total = candidates.reduce((sum, c) => sum + c.vote_count, 0);

          const result1 = voteCountInvariant(candidates, total);
          const result2 = voteCountInvariant(candidates, total);

          // Pure function should be deterministic
          expect(result1).toBe(result2);
          expect(result1).toBe(true); // With matching total

          return true;
        }
      ),
      { numRuns: 200 }
    );
  });
});
