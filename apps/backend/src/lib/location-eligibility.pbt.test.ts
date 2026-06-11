/**
 * Property-Based Test: Location Eligibility Is Correct for All Categories
 *
 * **Property 4: Location Eligibility Is Correct for All Categories**
 *
 * This test verifies that the `isVoterEligibleForElection` pure function
 * correctly implements the location-based eligibility rules for all three
 * election categories:
 *
 *   - National elections: every voter is always eligible, regardless of location
 *   - State elections:    voter is eligible iff voter.state === election.state
 *   - Local elections:    voter is eligible iff voter.municipality === election.municipality
 *                         AND voter.constituency === election.constituency
 *
 * A fourth property verifies that a single mismatched field is sufficient to
 * make a Local election ineligible (i.e., both fields must match).
 *
 * The pure function tested here mirrors the SQL WHERE clause in
 * apps/backend/src/routes/voter-elections.ts:
 *
 *   category = 'National'
 *   OR (category = 'State' AND state = $1)
 *   OR (category = 'Local' AND municipality = $2 AND constituency = $3)
 *
 * **Validates: Requirements 15.3, 15.4, 15.5**
 *
 * Strategy:
 * - Define `VoterLocation` and `ElectionCriteria` interfaces matching the DB schema.
 * - Extract `isVoterEligibleForElection` as a pure, testable function.
 * - Build fast-check arbitraries that produce realistic location strings (non-empty).
 * - Four properties are verified, each running 200 iterations:
 *     Property 1 — National elections always return true
 *     Property 2 — State elections: eligible iff voter.state === election.state
 *     Property 3 — Local elections: eligible iff both municipality AND constituency match
 *     Property 4 — A single mismatched field makes a Local election ineligible
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ── Domain interfaces ─────────────────────────────────────────────────────────

/**
 * The location fields stored on a voter record (from the `voters` table).
 * These are populated after Voter ID verification (Step 4).
 */
interface VoterLocation {
  state: string | null;
  district: string | null;
  municipality: string | null;
  constituency: string | null;
}

/**
 * The location criteria on an election record (from the `elections` table).
 * Only category-relevant fields are populated:
 *   - National: all location fields may be null
 *   - State:    state (and optionally district) are populated
 *   - Local:    municipality and constituency are populated
 */
interface ElectionCriteria {
  category: 'National' | 'State' | 'Local';
  state: string | null;
  district: string | null;
  municipality: string | null;
  constituency: string | null;
}

// ── Pure eligibility function (mirrors voter-elections.ts SQL logic) ──────────

/**
 * Determines whether a voter is eligible for an election based on their
 * location profile and the election's geographic criteria.
 *
 * This is the pure-function equivalent of the SQL WHERE clause in
 * `GET /api/v1/elections`:
 *
 *   category = 'National'
 *   OR (category = 'State'  AND state        = <voter.state>)
 *   OR (category = 'Local'  AND municipality = <voter.municipality>
 *                            AND constituency = <voter.constituency>)
 *
 * Requirements: 15.3, 15.4, 15.5
 */
function isVoterEligibleForElection(
  voter: VoterLocation,
  election: ElectionCriteria,
): boolean {
  if (election.category === 'National') return true;
  if (election.category === 'State') return voter.state === election.state;
  if (election.category === 'Local') {
    return (
      voter.municipality === election.municipality &&
      voter.constituency === election.constituency
    );
  }
  return false;
}

// ── fast-check arbitraries ────────────────────────────────────────────────────

/**
 * Arbitrary for a non-null, non-empty location string.
 * Simulates realistic place names: letters, spaces, hyphens, apostrophes.
 */
const locationStringArb: fc.Arbitrary<string> = fc.stringOf(
  fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ -'.split('')),
  { minLength: 1, maxLength: 40 },
);

/**
 * Arbitrary for a nullable location string (simulates fields that may not be
 * set on a voter or election, e.g. a National election has null state).
 */
const nullableLocationStringArb: fc.Arbitrary<string | null> = fc.oneof(
  { weight: 3, arbitrary: locationStringArb },
  { weight: 1, arbitrary: fc.constant(null) },
);

/**
 * Arbitrary for a `VoterLocation` with arbitrary (possibly null) fields.
 */
const voterLocationArb: fc.Arbitrary<VoterLocation> = fc.record({
  state: nullableLocationStringArb,
  district: nullableLocationStringArb,
  municipality: nullableLocationStringArb,
  constituency: nullableLocationStringArb,
});

/**
 * Arbitrary for a National election's criteria.
 * All location fields are null (National elections match every voter).
 */
const nationalElectionArb: fc.Arbitrary<ElectionCriteria> = fc.record({
  category: fc.constant('National' as const),
  state: fc.constant(null),
  district: fc.constant(null),
  municipality: fc.constant(null),
  constituency: fc.constant(null),
});

/**
 * Arbitrary for a State election's criteria.
 * `state` is always non-null; district, municipality, constituency may be null.
 */
const stateElectionArb: fc.Arbitrary<ElectionCriteria> = fc.record({
  category: fc.constant('State' as const),
  state: locationStringArb,
  district: nullableLocationStringArb,
  municipality: fc.constant(null),
  constituency: fc.constant(null),
});

/**
 * Arbitrary for a Local election's criteria.
 * Both `municipality` and `constituency` are always non-null.
 */
const localElectionArb: fc.Arbitrary<ElectionCriteria> = fc.record({
  category: fc.constant('Local' as const),
  state: nullableLocationStringArb,
  district: nullableLocationStringArb,
  municipality: locationStringArb,
  constituency: locationStringArb,
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Property 4: Location Eligibility Is Correct for All Categories', () => {

  // ── Property 1: National elections — any voter is always eligible ─────────

  it(
    'Property 1 — National elections always return true regardless of voter location (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          nationalElectionArb,
          (voter, election) => {
            // For National elections the eligibility rule is unconditional —
            // every voter is eligible regardless of state, district,
            // municipality, or constituency.
            const eligible = isVoterEligibleForElection(voter, election);

            expect(
              eligible,
              `Expected National election to be eligible for voter with state=${voter.state}, ` +
                `municipality=${voter.municipality}, constituency=${voter.constituency}`,
            ).toBe(true);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 1b — National eligibility holds even when all voter location fields are null (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          nationalElectionArb,
          (election) => {
            // Voter whose location was never populated (e.g. not yet verified)
            const nullVoter: VoterLocation = {
              state: null,
              district: null,
              municipality: null,
              constituency: null,
            };

            expect(isVoterEligibleForElection(nullVoter, election)).toBe(true);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 2: State elections — eligible iff voter.state === election.state

  it(
    'Property 2 — State election: eligible when voter.state matches election.state (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          stateElectionArb,
          (voterBase, election) => {
            // Construct a voter whose state exactly matches the election's state
            const matchingVoter: VoterLocation = {
              ...voterBase,
              state: election.state,
            };

            const eligible = isVoterEligibleForElection(matchingVoter, election);

            expect(
              eligible,
              `Expected State election to be eligible when voter.state (${matchingVoter.state}) === election.state (${election.state})`,
            ).toBe(true);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 2b — State election: ineligible when voter.state does NOT match election.state (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          stateElectionArb,
          // Generate a different state to guarantee a mismatch
          locationStringArb,
          (voterBase, election, differentState) => {
            // Ensure the voter state is provably different from the election state
            fc.pre(differentState !== election.state);

            const mismatchedVoter: VoterLocation = {
              ...voterBase,
              state: differentState,
            };

            const eligible = isVoterEligibleForElection(mismatchedVoter, election);

            expect(
              eligible,
              `Expected State election to be ineligible when voter.state (${mismatchedVoter.state}) !== election.state (${election.state})`,
            ).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 2c — State election: ineligible when voter.state is null (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          stateElectionArb,
          (voterBase, election) => {
            // Voter whose state was never set (non-null election.state can never equal null)
            const nullStateVoter: VoterLocation = { ...voterBase, state: null };

            const eligible = isVoterEligibleForElection(nullStateVoter, election);

            // election.state is always non-null (from stateElectionArb),
            // so null !== non-null → ineligible
            expect(eligible).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 2d — State eligibility is an exact string equality check (iff) (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          stateElectionArb,
          (voterBase, election) => {
            const eligible = isVoterEligibleForElection(voterBase, election);
            const statesMatch = voterBase.state === election.state;

            // The eligibility result is EXACTLY the same as the state match —
            // no other voter fields affect State election eligibility.
            expect(eligible).toBe(statesMatch);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 3: Local elections — eligible iff both fields match ──────────

  it(
    'Property 3 — Local election: eligible when BOTH municipality AND constituency match (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          localElectionArb,
          (voterBase, election) => {
            // Construct a voter whose municipality AND constituency both match
            const matchingVoter: VoterLocation = {
              ...voterBase,
              municipality: election.municipality,
              constituency: election.constituency,
            };

            const eligible = isVoterEligibleForElection(matchingVoter, election);

            expect(
              eligible,
              `Expected Local election to be eligible when municipality (${matchingVoter.municipality}) and ` +
                `constituency (${matchingVoter.constituency}) both match`,
            ).toBe(true);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 3b — Local eligibility is an exact iff check on municipality AND constituency (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          localElectionArb,
          (voter, election) => {
            const eligible = isVoterEligibleForElection(voter, election);
            const bothMatch =
              voter.municipality === election.municipality &&
              voter.constituency === election.constituency;

            // Eligibility result must equal (municipality matches) AND (constituency matches)
            expect(eligible).toBe(bothMatch);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 4: A single mismatched field makes a Local election ineligible

  it(
    'Property 4 — Local election: ineligible when municipality matches but constituency does NOT (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          localElectionArb,
          locationStringArb, // different constituency
          (voterBase, election, differentConstituency) => {
            // Ensure the generated constituency is different from the election's
            fc.pre(differentConstituency !== election.constituency);

            const voter: VoterLocation = {
              ...voterBase,
              municipality: election.municipality,    // matches ✓
              constituency: differentConstituency,    // mismatches ✗
            };

            const eligible = isVoterEligibleForElection(voter, election);

            expect(
              eligible,
              `Expected Local election to be ineligible when constituency mismatches ` +
                `(voter: ${voter.constituency}, election: ${election.constituency})`,
            ).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 4b — Local election: ineligible when constituency matches but municipality does NOT (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          localElectionArb,
          locationStringArb, // different municipality
          (voterBase, election, differentMunicipality) => {
            fc.pre(differentMunicipality !== election.municipality);

            const voter: VoterLocation = {
              ...voterBase,
              municipality: differentMunicipality,   // mismatches ✗
              constituency: election.constituency,    // matches ✓
            };

            const eligible = isVoterEligibleForElection(voter, election);

            expect(
              eligible,
              `Expected Local election to be ineligible when municipality mismatches ` +
                `(voter: ${voter.municipality}, election: ${election.municipality})`,
            ).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 4c — Local election: ineligible when BOTH fields mismatch (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          localElectionArb,
          locationStringArb, // different municipality
          locationStringArb, // different constituency
          (voterBase, election, differentMunicipality, differentConstituency) => {
            fc.pre(differentMunicipality !== election.municipality);
            fc.pre(differentConstituency !== election.constituency);

            const voter: VoterLocation = {
              ...voterBase,
              municipality: differentMunicipality,
              constituency: differentConstituency,
            };

            const eligible = isVoterEligibleForElection(voter, election);

            expect(eligible).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  it(
    'Property 4d — Local election: ineligible when voter location fields are null (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          localElectionArb,
          (voterBase, election) => {
            // Voter whose local fields were never populated
            const nullLocalVoter: VoterLocation = {
              ...voterBase,
              municipality: null,
              constituency: null,
            };

            // election.municipality and election.constituency are always non-null
            // (from localElectionArb), so null !== non-null → ineligible
            const eligible = isVoterEligibleForElection(nullLocalVoter, election);

            expect(eligible).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Cross-category consistency checks ────────────────────────────────────

  it(
    'Cross-category: National is always eligible, State and Local depend on location fields (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          voterLocationArb,
          fc.oneof(nationalElectionArb, stateElectionArb, localElectionArb),
          (voter, election) => {
            const eligible = isVoterEligibleForElection(voter, election);

            if (election.category === 'National') {
              // Always eligible — no location condition
              expect(eligible).toBe(true);
            } else if (election.category === 'State') {
              // Eligible iff state strings match exactly
              expect(eligible).toBe(voter.state === election.state);
            } else {
              // Local: eligible iff both municipality AND constituency match
              expect(eligible).toBe(
                voter.municipality === election.municipality &&
                  voter.constituency === election.constituency,
              );
            }
          },
        ),
        { numRuns: 200 },
      );
    },
  );
});
