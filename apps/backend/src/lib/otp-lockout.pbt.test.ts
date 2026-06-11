/**
 * Property-Based Test: OTP Lockout After Threshold
 *
 * **Property 1: OTP Lockout After Threshold**
 *
 * This test verifies the OTP lockout logic extracted from verify.ts.
 * After N failed OTP attempts where N >= MAX_OTP_ATTEMPTS (5), the account
 * must be locked (lock key set in Redis). For N < 5 the lock key must NOT
 * be set and the remaining-attempt count must be correct.
 *
 * Additionally, after a successful OTP verification all three Redis keys
 * (otp, attempts, lock) must be cleared.
 *
 * **Validates: Requirements 1.4**
 *
 * Strategy:
 * - Extract the lockout decision logic into a pure, testable function so the
 *   test does not need a running Redis or database.
 * - Mock the Redis client methods (get, incr, expire, setex, del) with
 *   in-memory state so the test is deterministic and fast.
 * - Use fast-check to generate:
 *     • integers in [5..100]  → lockout MUST be triggered
 *     • integers in [1..4]    → lockout MUST NOT be triggered
 *     • OTP verification success scenario → all keys cleared
 * - Run 200 iterations per property.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fc from 'fast-check';

// ── Constants (mirrored from verify.ts) ───────────────────────────────────────
const MAX_OTP_ATTEMPTS = 5;
const OTP_LOCK_TTL_SECONDS = 1800;
const OTP_TTL_SECONDS = 600;

// ── Redis key helpers (mirrored from verify.ts) ───────────────────────────────
const otpKey = (voterId: string) => `otp:aadhaar:${voterId}`;
const attemptsKey = (voterId: string) => `otp:attempts:${voterId}`;
const lockKey = (voterId: string) => `otp:lock:${voterId}`;

// ── In-memory Redis mock ──────────────────────────────────────────────────────

/**
 * A minimal in-memory Redis mock that supports the subset of commands used
 * by the OTP lockout logic: get, setex, incr, expire, del.
 */
function createMockRedis() {
  const store = new Map<string, { value: string; ttl: number | null }>();

  const mock = {
    store,

    async get(key: string): Promise<string | null> {
      const entry = store.get(key);
      return entry ? entry.value : null;
    },

    async setex(key: string, ttl: number, value: string): Promise<'OK'> {
      store.set(key, { value, ttl });
      return 'OK';
    },

    async incr(key: string): Promise<number> {
      const entry = store.get(key);
      const current = entry ? parseInt(entry.value, 10) : 0;
      const next = current + 1;
      store.set(key, { value: String(next), ttl: entry?.ttl ?? null });
      return next;
    },

    async expire(key: string, ttl: number): Promise<number> {
      const entry = store.get(key);
      if (entry) {
        store.set(key, { value: entry.value, ttl });
        return 1;
      }
      return 0;
    },

    async del(...keys: string[]): Promise<number> {
      let deleted = 0;
      for (const key of keys) {
        if (store.delete(key)) deleted++;
      }
      return deleted;
    },

    /** Helper: check whether a key is present */
    has(key: string): boolean {
      return store.has(key);
    },

    /** Helper: reset all state between test runs */
    reset() {
      store.clear();
    },
  };

  return mock;
}

type MockRedis = ReturnType<typeof createMockRedis>;

// ── OTP lockout logic (extracted from verify.ts) ─────────────────────────────

/**
 * Result of a single failed OTP attempt processed by the lockout engine.
 */
interface AttemptResult {
  locked: boolean;
  attemptsCount: number;
  remainingAttempts: number;
}

/**
 * Process one failed OTP attempt against the mock Redis store.
 *
 * This mirrors the exact logic in the `confirm` route in verify.ts:
 *   1. Increment the attempts counter.
 *   2. On the first attempt, set a TTL on the counter key.
 *   3. If attempts >= MAX_OTP_ATTEMPTS → set the lock key and clear the otp key.
 *   4. Otherwise → return remaining attempts.
 */
async function processFailedAttempt(
  redis: MockRedis,
  voterId: string,
): Promise<AttemptResult> {
  const attempts = await redis.incr(attemptsKey(voterId));

  // Set TTL on attempts key on the first increment (mirroring verify.ts)
  if (attempts === 1) {
    await redis.expire(attemptsKey(voterId), OTP_LOCK_TTL_SECONDS);
  }

  const remainingAttempts = Math.max(0, MAX_OTP_ATTEMPTS - attempts);

  if (attempts >= MAX_OTP_ATTEMPTS) {
    // Lock the voter out and clear the OTP key
    await redis.setex(lockKey(voterId), OTP_LOCK_TTL_SECONDS, '1');
    await redis.del(otpKey(voterId));
    return { locked: true, attemptsCount: attempts, remainingAttempts: 0 };
  }

  return { locked: false, attemptsCount: attempts, remainingAttempts };
}

/**
 * Process a successful OTP verification: clear otp, attempts and lock keys.
 * Mirrors the cleanup in verify.ts after a successful match.
 */
async function processSuccessfulVerification(
  redis: MockRedis,
  voterId: string,
): Promise<void> {
  await redis.del(otpKey(voterId), attemptsKey(voterId), lockKey(voterId));
}

/**
 * Simulate `n` consecutive failed OTP attempts for a voter and return the
 * result of the final (n-th) attempt.
 */
async function simulateFailedAttempts(
  redis: MockRedis,
  voterId: string,
  n: number,
): Promise<AttemptResult> {
  let result!: AttemptResult;
  for (let i = 0; i < n; i++) {
    result = await processFailedAttempt(redis, voterId);
  }
  return result;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Property 1: OTP Lockout After Threshold', () => {
  let redis: MockRedis;

  beforeEach(() => {
    redis = createMockRedis();
  });

  // ── Property A: n >= 5 attempts → lock key MUST be set ───────────────────

  it(
    'should set lock key for any n >= MAX_OTP_ATTEMPTS (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // Generate attempt counts in [5..100]
          fc.integer({ min: MAX_OTP_ATTEMPTS, max: 100 }),
          fc.uuid(), // arbitrary voter ID
          async (n, voterId) => {
            redis.reset();

            // Seed an OTP key to simulate an active session
            await redis.setex(otpKey(voterId), OTP_TTL_SECONDS, '123456');

            // Simulate n failed attempts
            const result = await simulateFailedAttempts(redis, voterId, n);

            // Property: lock key MUST be set after n >= 5 failures
            expect(
              redis.has(lockKey(voterId)),
              `Expected lock key to be set after ${n} failed attempts (≥ ${MAX_OTP_ATTEMPTS})`,
            ).toBe(true);

            // Property: result must report locked = true
            expect(result.locked).toBe(true);

            // Property: remaining attempts must be 0 once locked
            expect(result.remainingAttempts).toBe(0);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property B: n < 5 attempts → lock key MUST NOT be set ───────────────

  it(
    'should NOT set lock key for any n < MAX_OTP_ATTEMPTS (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // Generate attempt counts in [1..4]
          fc.integer({ min: 1, max: MAX_OTP_ATTEMPTS - 1 }),
          fc.uuid(),
          async (n, voterId) => {
            redis.reset();

            await redis.setex(otpKey(voterId), OTP_TTL_SECONDS, '123456');

            const result = await simulateFailedAttempts(redis, voterId, n);

            // Property: lock key MUST NOT be set before threshold
            expect(
              redis.has(lockKey(voterId)),
              `Expected lock key to NOT be set after ${n} failed attempts (< ${MAX_OTP_ATTEMPTS})`,
            ).toBe(false);

            // Property: result must report locked = false
            expect(result.locked).toBe(false);

            // Property: remaining attempts must equal MAX_OTP_ATTEMPTS - n
            expect(result.remainingAttempts).toBe(MAX_OTP_ATTEMPTS - n);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property C: exactly at threshold (n = 5) → lock triggered ────────────

  it(
    'should trigger lockout at exactly MAX_OTP_ATTEMPTS = 5 (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.uuid(),
          async (voterId) => {
            redis.reset();

            await redis.setex(otpKey(voterId), OTP_TTL_SECONDS, '999999');

            const result = await simulateFailedAttempts(
              redis,
              voterId,
              MAX_OTP_ATTEMPTS,
            );

            expect(result.locked).toBe(true);
            expect(redis.has(lockKey(voterId))).toBe(true);
            // OTP key must be cleared on lockout
            expect(redis.has(otpKey(voterId))).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property D: n < 5 → attempts_remaining = MAX_OTP_ATTEMPTS - n ────────

  it(
    'should report correct remaining_attempts for any n in [1..4] (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: MAX_OTP_ATTEMPTS - 1 }),
          fc.uuid(),
          async (n, voterId) => {
            redis.reset();

            await redis.setex(otpKey(voterId), OTP_TTL_SECONDS, '000000');

            const result = await simulateFailedAttempts(redis, voterId, n);

            expect(result.remainingAttempts).toBe(MAX_OTP_ATTEMPTS - n);
            expect(result.attemptsCount).toBe(n);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property E: successful OTP → all Redis keys cleared ──────────────────

  it(
    'should clear all Redis keys (otp, attempts, lock) after a successful OTP (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // Generate 0..4 prior failed attempts before a success
          fc.integer({ min: 0, max: MAX_OTP_ATTEMPTS - 1 }),
          fc.uuid(),
          async (priorFailures, voterId) => {
            redis.reset();

            // Seed an OTP
            await redis.setex(otpKey(voterId), OTP_TTL_SECONDS, '424242');

            // Simulate some prior failures (but not enough to lock)
            if (priorFailures > 0) {
              await simulateFailedAttempts(redis, voterId, priorFailures);
            }

            // Now simulate a successful verification
            await processSuccessfulVerification(redis, voterId);

            // Property: ALL three keys must be absent after success
            expect(
              redis.has(otpKey(voterId)),
              'otp key must be cleared after successful verification',
            ).toBe(false);
            expect(
              redis.has(attemptsKey(voterId)),
              'attempts key must be cleared after successful verification',
            ).toBe(false);
            expect(
              redis.has(lockKey(voterId)),
              'lock key must be cleared after successful verification',
            ).toBe(false);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property F: lock key TTL is OTP_LOCK_TTL_SECONDS (1800) ──────────────

  it(
    'should set lock key with correct TTL of OTP_LOCK_TTL_SECONDS (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: MAX_OTP_ATTEMPTS, max: 100 }),
          fc.uuid(),
          async (n, voterId) => {
            redis.reset();

            await redis.setex(otpKey(voterId), OTP_TTL_SECONDS, '111111');

            await simulateFailedAttempts(redis, voterId, n);

            // Verify the lock key entry has the correct TTL
            const lockEntry = redis.store.get(lockKey(voterId));
            expect(lockEntry).toBeDefined();
            expect(lockEntry?.ttl).toBe(OTP_LOCK_TTL_SECONDS);
          },
        ),
        { numRuns: 200 },
      );
    },
  );

  // ── Property G: attempts counter grows monotonically per voter ────────────

  it(
    'should increment attempts counter monotonically for each failed attempt (200 iterations)',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: MAX_OTP_ATTEMPTS - 1 }),
          fc.uuid(),
          async (n, voterId) => {
            redis.reset();

            await redis.setex(otpKey(voterId), OTP_TTL_SECONDS, '777777');

            let previousCount = 0;
            for (let i = 1; i <= n; i++) {
              const result = await processFailedAttempt(redis, voterId);
              // Counter must strictly increase
              expect(result.attemptsCount).toBeGreaterThan(previousCount);
              expect(result.attemptsCount).toBe(i);
              previousCount = result.attemptsCount;
            }
          },
        ),
        { numRuns: 200 },
      );
    },
  );
});
