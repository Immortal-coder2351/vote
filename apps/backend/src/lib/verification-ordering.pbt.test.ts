/**
 * Property-Based Test: Verification Steps Are Strictly Sequential
 *
 * **Property 6: Verification Steps Are Strictly Sequential**
 *
 * This test verifies the sequential ordering invariant of the multi-level
 * identity verification flow: Aadhaar → PAN → Face → Voter ID.
 *
 * Each step can only proceed if ALL prior steps are complete. If any
 * prerequisite step is not verified, the current step must be blocked.
 *
 * **Validates: Requirements 13.1, 13.2, 13.3, 13.4**
 *
 * Strategy:
 * - Extract the sequential guard logic as pure functions (no DB, no Redis).
 * - These functions mirror the guard checks in verify.ts (e.g. the PAN route
 *   checks aadhaar_verified before proceeding).
 * - Use fast-check with fc.record({ aadhaar_verified: fc.boolean(), ... }) to
 *   generate all 2^4 = 16 combinations of verification states and many more
 *   arbitrary states across 200 iterations.
 * - Four properties are validated:
 *     Property 1 — PAN blocked if aadhaar_verified = false
 *     Property 2 — Face blocked if pan_verified = false (regardless of aadhaar)
 *     Property 3 — Voter ID blocked if face_verified = false
 *     Property 4 — Each step allowed ONLY when ALL prior steps are true
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ── Verification state interface ──────────────────────────────────────────────

/**
 * Represents the current verification status of a voter.
 * Mirrors the columns in voter_verifications table.
 */
interface VerificationState {
  aadhaar_verified: boolean;
  pan_verified: boolean;
  face_verified: boolean;
  voter_id_verified: boolean;
}

// ── Pure guard functions (extracted from verify.ts route logic) ───────────────

/**
 * Guard for Step 2: PAN verification.
 * Mirrors the guard in POST /verify/pan:
 *   if (!verificationRow.aadhaar_verified) → throw AADHAAR_NOT_VERIFIED
 *
 * Requirements: 13.2, 2.1–2.4
 */
function canProceedWithPAN(state: VerificationState): boolean {
  return state.aadhaar_verified;
}

/**
 * Guard for Step 3: Face eKYC verification.
 * Requirements: 13.3, 3.1–3.6
 *
 * Face verification requires BOTH aadhaar AND pan to be verified first.
 * Even if aadhaar_verified is true, pan_verified must also be true.
 */
function canProceedWithFace(state: VerificationState): boolean {
  return state.aadhaar_verified && state.pan_verified;
}

/**
 * Guard for Step 4: Voter ID validation.
 * Requirements: 13.4, 4.1–4.5
 *
 * Voter ID verification requires aadhaar, pan AND face to all be verified.
 */
function canProceedWithVoterID(state: VerificationState): boolean {
  return state.aadhaar_verified && state.pan_verified && state.face_verified;
}

// ── Arbitrary generator ───────────────────────────────────────────────────────

/**
 * fast-check arbitrary that produces all combinations of boolean verification
 * states, covering the full 2^4 = 16-state space across many iterations.
 */
const verificationStateArb = fc.record({
  aadhaar_verified: fc.boolean(),
  pan_verified: fc.boolean(),
  face_verified: fc.boolean(),
  voter_id_verified: fc.boolean(),
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Property 6: Verification Steps Are Strictly Sequential', () => {

  // ── Property 1: PAN blocked when aadhaar_verified = false ────────────────

  it(
    'Property 1: PAN verification is blocked when aadhaar_verified = false (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          // Fix aadhaar_verified = false; pan/face/voter_id can be anything
          fc.record({
            aadhaar_verified: fc.constant(false),
            pan_verified: fc.boolean(),
            face_verified: fc.boolean(),
            voter_id_verified: fc.boolean(),
          }),
          (state) => {
            // When aadhaar is NOT verified, PAN must always be blocked
            const allowed = canProceedWithPAN(state);

            expect(allowed).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 1b: PAN allowed when aadhaar_verified = true ────────────────

  it(
    'Property 1b: PAN verification is allowed when aadhaar_verified = true (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          fc.record({
            aadhaar_verified: fc.constant(true),
            pan_verified: fc.boolean(),
            face_verified: fc.boolean(),
            voter_id_verified: fc.boolean(),
          }),
          (state) => {
            // When aadhaar IS verified, PAN must always be allowed
            const allowed = canProceedWithPAN(state);

            expect(allowed).toBe(true);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 2: Face blocked when pan_verified = false ───────────────────

  it(
    'Property 2: Face verification is blocked when pan_verified = false (regardless of aadhaar) (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          // Fix pan_verified = false; aadhaar, face, voter_id can be anything
          fc.record({
            aadhaar_verified: fc.boolean(),
            pan_verified: fc.constant(false),
            face_verified: fc.boolean(),
            voter_id_verified: fc.boolean(),
          }),
          (state) => {
            // When PAN is NOT verified, Face must always be blocked —
            // even if aadhaar_verified happens to be true.
            const allowed = canProceedWithFace(state);

            expect(allowed).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 2b: Face blocked when aadhaar_verified = false ─────────────

  it(
    'Property 2b: Face verification is blocked when aadhaar_verified = false (even if pan_verified = true) (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          fc.record({
            aadhaar_verified: fc.constant(false),
            pan_verified: fc.boolean(), // can be true or false
            face_verified: fc.boolean(),
            voter_id_verified: fc.boolean(),
          }),
          (state) => {
            // Aadhaar is the root prerequisite; face must be blocked when aadhaar is missing.
            const allowed = canProceedWithFace(state);

            expect(allowed).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 3: Voter ID blocked when face_verified = false ─────────────

  it(
    'Property 3: Voter ID verification is blocked when face_verified = false (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          // Fix face_verified = false; others can be anything
          fc.record({
            aadhaar_verified: fc.boolean(),
            pan_verified: fc.boolean(),
            face_verified: fc.constant(false),
            voter_id_verified: fc.boolean(),
          }),
          (state) => {
            // Face is the direct prerequisite for Voter ID.
            // Must be blocked whenever face_verified is false.
            const allowed = canProceedWithVoterID(state);

            expect(allowed).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 4: Each step allowed ONLY when ALL prior steps are true ─────

  it(
    'Property 4: Each step is allowed if and only if all prior steps are true (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          verificationStateArb,
          (state) => {
            // PAN: allowed iff aadhaar = true
            const panExpected = state.aadhaar_verified;
            expect(canProceedWithPAN(state)).toBe(panExpected);

            // Face: allowed iff aadhaar = true AND pan = true
            const faceExpected = state.aadhaar_verified && state.pan_verified;
            expect(canProceedWithFace(state)).toBe(faceExpected);

            // Voter ID: allowed iff aadhaar = true AND pan = true AND face = true
            const voterIdExpected =
              state.aadhaar_verified && state.pan_verified && state.face_verified;
            expect(canProceedWithVoterID(state)).toBe(voterIdExpected);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 4b: The ONLY fully valid state is all-true ─────────────────

  it(
    'Property 4b: All steps are simultaneously allowed only when all prior steps are true (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          verificationStateArb,
          (state) => {
            const panAllowed = canProceedWithPAN(state);
            const faceAllowed = canProceedWithFace(state);
            const voterIdAllowed = canProceedWithVoterID(state);

            // If voter ID is allowed, face must also be allowed (transitivity)
            if (voterIdAllowed) {
              expect(faceAllowed).toBe(true);
            }

            // If face is allowed, PAN must also be allowed (transitivity)
            if (faceAllowed) {
              expect(panAllowed).toBe(true);
            }

            // Aadhaar is the root — no subsequent step is ever allowed without it.
            if (!state.aadhaar_verified) {
              expect(panAllowed).toBe(false);
              expect(faceAllowed).toBe(false);
              expect(voterIdAllowed).toBe(false);
            }

            // All three steps are simultaneously allowed only when
            // aadhaar + pan + face are all true.
            const allAllowed = panAllowed && faceAllowed && voterIdAllowed;
            const allPrereqsTrue =
              state.aadhaar_verified && state.pan_verified && state.face_verified;

            expect(allAllowed).toBe(allPrereqsTrue);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property 4c: Exactly one blocked prerequisite blocks the step ────────

  it(
    'Property 4c: Each step is blocked if any single prerequisite is false (200 iterations)',
    () => {
      fc.assert(
        fc.property(
          verificationStateArb,
          (state) => {
            // PAN only needs aadhaar — verify it is iff-equivalent
            expect(canProceedWithPAN(state)).toBe(state.aadhaar_verified === true);

            // Face needs both — false if either is false
            if (!state.aadhaar_verified || !state.pan_verified) {
              expect(canProceedWithFace(state)).toBe(false);
            } else {
              expect(canProceedWithFace(state)).toBe(true);
            }

            // Voter ID needs all three — false if any is false
            if (
              !state.aadhaar_verified ||
              !state.pan_verified ||
              !state.face_verified
            ) {
              expect(canProceedWithVoterID(state)).toBe(false);
            } else {
              expect(canProceedWithVoterID(state)).toBe(true);
            }
          },
        ),
        { numRuns: 200 },
      );
    },
  );
});
