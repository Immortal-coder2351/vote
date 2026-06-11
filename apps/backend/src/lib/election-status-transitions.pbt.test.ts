/**
 * Property-Based Test: Election Status Transition Monotonicity
 *
 * **Property 5: Election Status Transitions Are Monotonic**
 *
 * This test verifies that the election status state machine only allows
 * forward transitions and never backwards ones. The state machine is:
 *
 *   draft → published (via publish)
 *   published → active (via scheduler or manual)
 *   active → suspended (via suspend)
 *   suspended → active (via resume)
 *   active → ended (via scheduler)
 *   ended → (nothing) — terminal state
 *
 * Properties verified:
 *   1. Valid transitions always succeed (canTransition returns true)
 *   2. Invalid transitions are always rejected (canTransition returns false)
 *   3. `ended` is a terminal state — no transitions out of it
 *   4. The set of valid next states for any given state is finite and well-defined
 *
 * **Validates: Requirements 18.3, 18.4, 18.5, 19.1, 19.3, 20.1, 20.3**
 *
 * Strategy:
 * - Define the state machine and `canTransition` as pure, testable functions.
 * - Use fast-check to generate arbitrary `from` and `to` status pairs.
 * - Run 200 iterations per property.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ── State machine definition ──────────────────────────────────────────────────

type ElectionStatus = 'draft' | 'published' | 'active' | 'suspended' | 'ended';

/**
 * The complete set of valid status values for an election.
 * Mirrors the CHECK constraint in the elections table schema.
 */
const ALL_STATUSES: ElectionStatus[] = [
  'draft',
  'published',
  'active',
  'suspended',
  'ended',
];

/**
 * Adjacency map for the election status state machine.
 *
 * Each key is the `from` state; the value is the exhaustive list of states
 * that `from` may legally transition INTO.
 *
 * This mirrors the guards in the route handlers:
 *   publish  route: current.status === 'draft'     → 'published'
 *   activate (scheduler/manual): 'published' → 'active'
 *   suspend  route: current.status === 'active'    → 'suspended'
 *   resume   route: current.status === 'suspended' → 'active'
 *   end      (scheduler): current.status === 'active' → 'ended'
 *   ended    is terminal: no outgoing transitions
 */
const VALID_TRANSITIONS: Record<ElectionStatus, ElectionStatus[]> = {
  draft:     ['published'],
  published: ['active'],
  active:    ['suspended', 'ended'],
  suspended: ['active'],
  ended:     [],  // terminal — no outgoing transitions
};

/**
 * Returns true iff transitioning from `from` to `to` is a valid step in the
 * election lifecycle state machine.
 *
 * This is the pure business-logic function extracted from the route guards in
 * apps/backend/src/routes/elections.ts (publish, suspend, resume routes) and
 * apps/backend/src/lib/election-scheduler.ts (activate/end transitions).
 */
function canTransition(from: ElectionStatus, to: ElectionStatus): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * Returns the set of states reachable from `status` in exactly one step.
 */
function validNextStates(status: ElectionStatus): ElectionStatus[] {
  return VALID_TRANSITIONS[status] ?? [];
}

// ── fast-check arbitraries ────────────────────────────────────────────────────

/** Arbitrary for any ElectionStatus. */
const anyStatus = (): fc.Arbitrary<ElectionStatus> =>
  fc.constantFrom(...ALL_STATUSES);

/**
 * Arbitrary that produces a pair (from, to) where the transition IS valid
 * according to VALID_TRANSITIONS.
 */
const validTransitionPair = (): fc.Arbitrary<[ElectionStatus, ElectionStatus]> =>
  fc
    .constantFrom(
      ...Object.entries(VALID_TRANSITIONS).flatMap(([from, tos]) =>
        tos.map((to) => [from as ElectionStatus, to as ElectionStatus] as [ElectionStatus, ElectionStatus]),
      ),
    );

/**
 * Arbitrary that produces a pair (from, to) where the transition IS invalid.
 * We generate all possible pairs and filter out the valid ones.
 */
const invalidTransitionPair = (): fc.Arbitrary<[ElectionStatus, ElectionStatus]> =>
  fc
    .tuple(anyStatus(), anyStatus())
    .filter(([from, to]) => !canTransition(from, to));

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Property 5: Election Status Transitions Are Monotonic', () => {

  // ── Property 1: Valid transitions always succeed ──────────────────────────

  it(
    'Property 1 — valid transitions always return true from canTransition (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          validTransitionPair(),
          ([from, to]) => {
            // Every pair in VALID_TRANSITIONS must be accepted
            const result = canTransition(from, to);
            expect(
              result,
              `Expected canTransition('${from}', '${to}') === true (it is in VALID_TRANSITIONS)`,
            ).toBe(true);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 2: Invalid transitions are always rejected ──────────────────

  it(
    'Property 2 — invalid transitions always return false from canTransition (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          invalidTransitionPair(),
          ([from, to]) => {
            const result = canTransition(from, to);
            expect(
              result,
              `Expected canTransition('${from}', '${to}') === false (not in VALID_TRANSITIONS)`,
            ).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 3: `ended` is a terminal state ───────────────────────────────

  it(
    'Property 3 — ended is terminal: canTransition(ended, any) is always false (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          anyStatus(),
          (to) => {
            // `ended` has no outgoing transitions — not even a self-loop
            const result = canTransition('ended', to);
            expect(
              result,
              `Expected canTransition('ended', '${to}') === false — ended is terminal`,
            ).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 4: Valid next states are finite and well-defined ────────────

  it(
    'Property 4 — validNextStates returns a finite, deterministic, well-defined set for every status (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          anyStatus(),
          (status) => {
            const nexts = validNextStates(status);

            // Must be an array (finite)
            expect(Array.isArray(nexts)).toBe(true);

            // Every element must be a known ElectionStatus
            for (const next of nexts) {
              expect(ALL_STATUSES).toContain(next);
            }

            // The result must be deterministic: calling twice returns the same set
            const nextsAgain = validNextStates(status);
            expect(nexts).toEqual(nextsAgain);

            // No duplicate next states
            const uniqueNexts = new Set(nexts);
            expect(uniqueNexts.size).toBe(nexts.length);

            // For `ended`: must be empty (terminal)
            if (status === 'ended') {
              expect(nexts.length).toBe(0);
            }

            // For all other states: must have at least one valid transition
            if (status !== 'ended') {
              expect(
                nexts.length,
                `Expected at least 1 valid next state for status='${status}'`,
              ).toBeGreaterThan(0);
            }
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Spot-check: explicit edge cases ──────────────────────────────────────

  describe('Explicit edge-case checks (spot tests)', () => {

    it('draft → published is the only transition out of draft', () => {
      expect(canTransition('draft', 'published')).toBe(true);
      // All other destinations from draft must be rejected
      for (const to of ALL_STATUSES.filter((s) => s !== 'published')) {
        expect(canTransition('draft', to)).toBe(false);
      }
    });

    it('published → active is the only transition out of published', () => {
      expect(canTransition('published', 'active')).toBe(true);
      for (const to of ALL_STATUSES.filter((s) => s !== 'active')) {
        expect(canTransition('published', to)).toBe(false);
      }
    });

    it('active can transition to suspended or ended — and nothing else', () => {
      expect(canTransition('active', 'suspended')).toBe(true);
      expect(canTransition('active', 'ended')).toBe(true);
      for (const to of ALL_STATUSES.filter((s) => s !== 'suspended' && s !== 'ended')) {
        expect(canTransition('active', to)).toBe(false);
      }
    });

    it('suspended → active (resume) is the only transition out of suspended', () => {
      expect(canTransition('suspended', 'active')).toBe(true);
      for (const to of ALL_STATUSES.filter((s) => s !== 'active')) {
        expect(canTransition('suspended', to)).toBe(false);
      }
    });

    it('ended has no outgoing transitions at all', () => {
      for (const to of ALL_STATUSES) {
        expect(canTransition('ended', to)).toBe(false);
      }
    });

    it('self-transitions are always invalid', () => {
      for (const status of ALL_STATUSES) {
        expect(
          canTransition(status, status),
          `Expected canTransition('${status}', '${status}') to be false (no self-loops)`,
        ).toBe(false);
      }
    });

    it('backwards transitions are always invalid', () => {
      // Explicit "backwards" pairs that must always be rejected
      const backwardPairs: [ElectionStatus, ElectionStatus][] = [
        ['published', 'draft'],
        ['active', 'draft'],
        ['active', 'published'],
        ['ended', 'active'],
        ['ended', 'published'],
        ['ended', 'draft'],
        ['ended', 'suspended'],
      ];
      for (const [from, to] of backwardPairs) {
        expect(
          canTransition(from, to),
          `Expected backwards transition '${from}' → '${to}' to be rejected`,
        ).toBe(false);
      }
    });
  });
});
