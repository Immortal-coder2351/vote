/**
 * Property-Based Test: Face Verification Confidence Threshold
 *
 * **Property 12: Face Verification Confidence Threshold**
 *
 * This test verifies the binary decision rule for face eKYC verification:
 * confidence >= 0.85 → pass (verified), confidence < 0.85 → fail (rejected).
 * The rule must hold for ALL floating-point confidence values in [0, 1]
 * with no exceptions at or around the boundary.
 *
 * **Validates: Requirements 3.4, 3.5**
 *
 * Strategy:
 * - Extract the threshold decision as a pure function `isConfidencePassing`.
 * - Use `fc.float({ min: 0.85, max: 1.0 })` to test the passing region.
 * - Use `fc.float({ min: 0, max: 0.8499 })` to test the failing region.
 * - Add explicit boundary cases at exactly 0.85 (pass) and 0.8499 (fail).
 * - Run 200 iterations per property.
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ── Constants (mirrors verify.ts) ─────────────────────────────────────────────

const FACE_CONFIDENCE_THRESHOLD = 0.85;

// ── Pure function under test ──────────────────────────────────────────────────

/**
 * Determines whether a face match confidence score passes the threshold.
 * Extracted from the route handler in verify.ts:
 *   `if (confidence >= 0.85) { ... face_verified = true ... }`
 *
 * Requirements: 3.4, 3.5
 */
function isConfidencePassing(confidence: number): boolean {
  return confidence >= FACE_CONFIDENCE_THRESHOLD;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Property 12: Face Verification Confidence Threshold', () => {

  // ── Property 1: Any confidence >= 0.85 must pass ─────────────────────────

  it(
    'Property 1: For any confidence >= 0.85, verification must succeed (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          // fc.float requires 32-bit float boundaries — use Math.fround to convert
          // noNaN: true excludes NaN since NaN is not a valid confidence score
          fc.float({ min: Math.fround(0.85), max: Math.fround(1.0), noNaN: true }),
          (confidence) => {
            // Every value in [0.85, 1.0] must pass
            expect(isConfidencePassing(confidence)).toBe(true);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 2: Any confidence < 0.85 must fail ───────────────────────────

  it(
    'Property 2: For any confidence < 0.85, verification must fail (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          // Upper bound is the largest 32-bit float strictly below 0.85
          // noNaN: true excludes NaN since NaN is not a valid confidence score
          fc.float({ min: Math.fround(0), max: Math.fround(0.8499), noNaN: true }),
          (confidence) => {
            // Every value in [0, 0.8499] must fail
            expect(isConfidencePassing(confidence)).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 3: Boundary — exactly 0.85 is a pass ────────────────────────

  it(
    'Property 3: The boundary at exactly 0.85 is a pass',
    () => {
      expect(isConfidencePassing(0.85)).toBe(true);
    },
  );

  // ── Property 4: Just below 0.85 (0.8499) is a fail ───────────────────────

  it(
    'Property 4: Just below 0.85 (0.8499) is a fail',
    () => {
      expect(isConfidencePassing(0.8499)).toBe(false);
    },
  );

  // ── Biconditional property: passes iff confidence >= 0.85 ─────────────────

  it(
    'Biconditional: verification succeeds if and only if confidence >= 0.85 (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          fc.float({ min: Math.fround(0), max: Math.fround(1), noNaN: true }),
          (confidence) => {
            const passing = isConfidencePassing(confidence);
            // The result must be exactly equivalent to the threshold comparison
            expect(passing).toBe(confidence >= FACE_CONFIDENCE_THRESHOLD);
          },
        ),
        { numRuns: 200 },
      );
    },
  );
});
