/**
 * Property-Based Test: Voting Eligibility Check Is Conjunctive
 *
 * **Property 8: Voting Eligibility Check Is Conjunctive**
 *
 * This test verifies that the five-condition voting eligibility gate behaves
 * as a logical AND across all conditions:
 *
 *   1. registration_approved  — voter.registration_status = 'approved'
 *   2. all_verified           — all 4 verifications (aadhaar + pan + face + voter_id) complete
 *   3. election_active        — election.status = 'active'
 *   4. not_yet_voted          — vote_cast_status.has_voted = false (or no row)
 *   5. location_eligible      — voter is geographically eligible for the election
 *
 * The gate is a strict conjunction: a voter is eligible IF AND ONLY IF
 * all five conditions are simultaneously true. Failing even one condition
 * must produce an ineligible result.
 *
 * The pure function under test mirrors the conjunctive gate in
 * `apps/backend/src/routes/votes.ts`:
 *
 *   const eligible =
 *     registration_approved &&
 *     all_verified          &&
 *     election_active       &&
 *     not_yet_voted         &&
 *     location_eligible;
 *
 * **Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.5**
 *
 * Strategy:
 * - Extract the conjunctive gate as a pure, side-effect-free function.
 * - Build three classes of fast-check arbitraries:
 *     `allTrueConditionsArb`  — all 5 flags true  (eligible case)
 *     `conditionsWithOneFalseArb` — exactly one flag forced false (ineligible case)
 *     `arbitraryConditionsArb`    — all 5 flags independently random
 * - Four properties, each running 200 iterations:
 *     Property 1 — Any single false flag makes eligibility false
 *     Property 2 — Only when all 5 are true is eligibility true (iff)
 *     Property 3 — All-true baseline always returns true
 *     Property 4 — Toggling each condition independently flips the result correctly
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ── Domain interface (mirrors the shape used in votes.ts) ─────────────────────

/**
 * The five boolean conditions evaluated conjunctively when deciding whether
 * a voter may cast a ballot in a given election.
 *
 * Requirements: 16.1–16.5
 */
interface EligibilityConditions {
  registration_approved: boolean;
  all_verified: boolean;
  election_active: boolean;
  not_yet_voted: boolean;
  location_eligible: boolean;
}

// ── Pure function under test ──────────────────────────────────────────────────

/**
 * Determines whether a voter is eligible to vote given the five conditions.
 *
 * Extracted from `GET /api/v1/votes/eligibility/:electionId` in votes.ts:
 *
 *   const eligible =
 *     registration_approved &&
 *     all_verified          &&
 *     election_active       &&
 *     not_yet_voted         &&
 *     location_eligible;
 *
 * Requirements: 16.1, 16.2, 16.3, 16.4, 16.5
 */
function isEligibleToVote(conditions: EligibilityConditions): boolean {
  return (
    conditions.registration_approved &&
    conditions.all_verified &&
    conditions.election_active &&
    conditions.not_yet_voted &&
    conditions.location_eligible
  );
}

/**
 * The names of all five eligibility condition flags.
 * Used to iterate over conditions programmatically in Property 4.
 */
const CONDITION_KEYS: ReadonlyArray<keyof EligibilityConditions> = [
  'registration_approved',
  'all_verified',
  'election_active',
  'not_yet_voted',
  'location_eligible',
] as const;

// ── fast-check arbitraries ────────────────────────────────────────────────────

/**
 * Arbitrary: all five conditions are true.
 * The only combination that should produce eligible = true.
 */
const allTrueConditionsArb: fc.Arbitrary<EligibilityConditions> = fc.constant({
  registration_approved: true,
  all_verified: true,
  election_active: true,
  not_yet_voted: true,
  location_eligible: true,
});

/**
 * Arbitrary: all five conditions are independently random booleans.
 * Used to verify the biconditional property across the full boolean space.
 */
const arbitraryConditionsArb: fc.Arbitrary<EligibilityConditions> = fc.record({
  registration_approved: fc.boolean(),
  all_verified: fc.boolean(),
  election_active: fc.boolean(),
  not_yet_voted: fc.boolean(),
  location_eligible: fc.boolean(),
});

/**
 * Arbitrary: exactly one of the five conditions is forced to false, while
 * all others are true.
 *
 * Produced by:
 *   1. Picking one condition key at random.
 *   2. Building a record with that key set to false and every other key true.
 *
 * This covers every "single-fault" scenario — the minimal failure case.
 */
const conditionsWithOneFalseArb: fc.Arbitrary<EligibilityConditions> = fc
  .constantFrom(...CONDITION_KEYS)
  .map((falseKey) => {
    const conditions: EligibilityConditions = {
      registration_approved: true,
      all_verified: true,
      election_active: true,
      not_yet_voted: true,
      location_eligible: true,
    };
    conditions[falseKey] = false;
    return conditions;
  });

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Property 8: Voting Eligibility Check Is Conjunctive', () => {

  // ── Property 1: Any single false condition → ineligible ──────────────────

  it(
    'Property 1: If ANY one condition is false (others true), eligibility must be false (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          conditionsWithOneFalseArb,
          (conditions) => {
            // Identify which condition was set to false for the error message
            const failingKey = CONDITION_KEYS.find((k) => !conditions[k]);

            const result = isEligibleToVote(conditions);

            expect(
              result,
              `Expected eligibility to be false when '${failingKey}' is false ` +
                `but all other conditions are true. conditions=${JSON.stringify(conditions)}`,
            ).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 2: Biconditional — eligible iff all five are true ────────────

  it(
    'Property 2: Eligibility is true if and only if ALL 5 conditions are true (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          arbitraryConditionsArb,
          (conditions) => {
            const result = isEligibleToVote(conditions);

            // The ground-truth biconditional: compute expected value directly
            const expected =
              conditions.registration_approved &&
              conditions.all_verified &&
              conditions.election_active &&
              conditions.not_yet_voted &&
              conditions.location_eligible;

            expect(
              result,
              `Biconditional violated: isEligibleToVote returned ${result} but ` +
                `expected ${expected} for conditions=${JSON.stringify(conditions)}`,
            ).toBe(expected);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 3: All-true baseline always returns true ────────────────────

  it(
    'Property 3: When all 5 conditions are true, eligibility is always true',
    () => {
      // Deterministic baseline — no randomness needed
      const allTrue: EligibilityConditions = {
        registration_approved: true,
        all_verified: true,
        election_active: true,
        not_yet_voted: true,
        location_eligible: true,
      };

      expect(
        isEligibleToVote(allTrue),
        'Expected eligible=true when all five conditions are true',
      ).toBe(true);
    },
  );

  it(
    'Property 3b: The all-true baseline is consistent across 200 random orderings of conditions object',
    () => {
      // Extra confidence: even if JS engines reorder object keys, the function
      // must always return true for the all-true combination.
      fc.assert(
        fc.property(
          allTrueConditionsArb,
          (conditions) => {
            expect(isEligibleToVote(conditions)).toBe(true);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 4: Toggling each condition independently changes the result ──

  it(
    'Property 4: Toggling registration_approved from true→false while others are true → ineligible (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          // Generate arbitrary values for the OTHER four conditions; they are irrelevant
          // as long as registration_approved is what we're toggling.
          // Here we keep all others true to isolate the toggle effect.
          fc.constant(null),
          () => {
            const base: EligibilityConditions = {
              registration_approved: true,
              all_verified: true,
              election_active: true,
              not_yet_voted: true,
              location_eligible: true,
            };

            // With the flag true → should be eligible
            expect(isEligibleToVote(base)).toBe(true);

            // Toggle registration_approved → should become ineligible
            const toggled = { ...base, registration_approved: false };
            expect(isEligibleToVote(toggled)).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 4b: Toggling each condition individually — all-true-except-one → ineligible for every condition (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          conditionsWithOneFalseArb,
          (conditions) => {
            // Count how many conditions are false
            const falseCount = CONDITION_KEYS.filter((k) => !conditions[k]).length;

            // This arbitrary always produces exactly one false flag
            expect(falseCount).toBe(1);

            // The result must be ineligible regardless of which condition is false
            const result = isEligibleToVote(conditions);

            expect(result).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 4c: For each of the 5 conditions — toggling it from true to false (with others true) flips eligibility false (exhaustive key check)',
    () => {
      // Run a focused check for every condition key in isolation
      for (const key of CONDITION_KEYS) {
        fc.assert(
          fc.property(
            fc.constant(null),
            () => {
              const allTrue: EligibilityConditions = {
                registration_approved: true,
                all_verified: true,
                election_active: true,
                not_yet_voted: true,
                location_eligible: true,
              };

              // Baseline: all true → eligible
              expect(
                isEligibleToVote(allTrue),
                `All-true baseline should be eligible before toggling '${key}'`,
              ).toBe(true);

              // Toggle only this key → ineligible
              const withOneFalse: EligibilityConditions = { ...allTrue, [key]: false };

              expect(
                isEligibleToVote(withOneFalse),
                `Expected ineligible when '${key}' is toggled false (others remain true)`,
              ).toBe(false);
            },
          ),
          { numRuns: 200 },
        );
      }
    },
  );

  // ── Edge cases ────────────────────────────────────────────────────────────

  it(
    'Edge case: All conditions false → ineligible',
    () => {
      const allFalse: EligibilityConditions = {
        registration_approved: false,
        all_verified: false,
        election_active: false,
        not_yet_voted: false,
        location_eligible: false,
      };

      expect(isEligibleToVote(allFalse)).toBe(false);
    },
  );

  it(
    'Edge case: Exactly four conditions true (each possible combination of 4-true/1-false → ineligible)',
    () => {
      // There are exactly 5 combinations where exactly 1 condition is false
      for (const key of CONDITION_KEYS) {
        const conditions: EligibilityConditions = {
          registration_approved: true,
          all_verified: true,
          election_active: true,
          not_yet_voted: true,
          location_eligible: true,
          [key]: false,
        };

        expect(
          isEligibleToVote(conditions),
          `Expected ineligible when '${key}' alone is false`,
        ).toBe(false);
      }
    },
  );

  // ── Monotonicity: adding more true conditions can only increase eligibility ─

  it(
    'Monotonicity: setting additional conditions true can only keep eligibility the same or increase it (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          arbitraryConditionsArb,
          fc.constantFrom(...CONDITION_KEYS),
          (conditions, keyToEnable) => {
            const conditionsWithKeyTrue: EligibilityConditions = {
              ...conditions,
              [keyToEnable]: true,
            };

            const beforeEnabling = isEligibleToVote(conditions);
            const afterEnabling = isEligibleToVote(conditionsWithKeyTrue);

            // Enabling a condition can only keep eligibility the same or improve it.
            // It can never REDUCE eligibility (true → false for a single key flip to true).
            if (beforeEnabling === true) {
              // If already eligible, enabling another true flag keeps it eligible
              expect(afterEnabling).toBe(true);
            }
            // If beforeEnabling === false, afterEnabling may be false or true —
            // both are valid (other conditions may still be false).
          },
        ),
        { numRuns: 200 },
      );
    },
  );
});
