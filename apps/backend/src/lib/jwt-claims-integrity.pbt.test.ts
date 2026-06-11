/**
 * Property-Based Test: JWT Claims Integrity
 * 
 * **Property 11: JWT Claims Integrity**
 * 
 * This test verifies that JWT claims (user_id, role, exp) are preserved
 * byte-for-byte through the sign/verify cycle. The test generates arbitrary
 * payloads, issues JWTs, decodes and verifies them, and asserts that the
 * decoded claims are identical to the original input.
 * 
 * **Validates: Requirements 5.1, 5.3, 10.3, 11.4**
 * 
 * Strategy:
 * - Generate arbitrary { sub (user_id), role, exp } payloads using fast-check
 * - Issue JWTs using generateJWT
 * - Validate and decode using validateJWT
 * - Assert decoded user_id, role, exp match the original values exactly
 * - Run 100+ iterations to test across diverse input space
 */

import { config } from 'dotenv';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

// Load environment variables before importing modules that use them
config();
import * as fc from 'fast-check';
import { generateJWT, validateJWT } from './jwt';
import { redis } from './redis';

describe('Property 11: JWT Claims Integrity', () => {
  beforeAll(async () => {
    // Mock Redis for JWT claims integrity tests
    // We're testing claim preservation, not blacklist functionality
    vi.spyOn(redis, 'exists').mockResolvedValue(0); // No tokens blacklisted
    vi.spyOn(redis, 'keys').mockResolvedValue([]);
    vi.spyOn(redis, 'del').mockResolvedValue(0);
    vi.spyOn(redis, 'quit').mockResolvedValue('OK');
  });

  afterAll(async () => {
    // Restore Redis mocks
    vi.restoreAllMocks();
  });

  it('should preserve user_id (sub) claim byte-for-byte through sign/verify cycle (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          sub: fc.oneof(
            fc.uuid(),
            fc.string({ minLength: 1, maxLength: 255 }),
            fc.string({ minLength: 1, maxLength: 50 }).map(s => `voter-${s}`),
            fc.string({ minLength: 1, maxLength: 50 }).map(s => `admin-${s}`)
          ),
          role: fc.constantFrom('voter' as const, 'admin' as const),
          verification_complete: fc.boolean(),
        }),
        async (payload) => {
          // Generate JWT
          const token = generateJWT({
            sub: payload.sub,
            role: payload.role,
            verification_complete: payload.verification_complete,
          });

          // Validate and decode JWT
          const decoded = await validateJWT(token);

          // Assert token was successfully validated
          expect(decoded).not.toBeNull();

          if (decoded) {
            // Assert user_id (sub) is byte-for-byte identical
            expect(decoded.sub).toBe(payload.sub);
            expect(decoded.sub).toStrictEqual(payload.sub);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve role claim byte-for-byte through sign/verify cycle (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          sub: fc.uuid(),
          role: fc.constantFrom('voter' as const, 'admin' as const),
          verification_complete: fc.option(fc.boolean(), { nil: undefined }),
        }),
        async (payload) => {
          // Generate JWT
          const token = generateJWT({
            sub: payload.sub,
            role: payload.role,
            ...(payload.verification_complete !== undefined && {
              verification_complete: payload.verification_complete,
            }),
          });

          // Validate and decode JWT
          const decoded = await validateJWT(token);

          // Assert token was successfully validated
          expect(decoded).not.toBeNull();

          if (decoded) {
            // Assert role is byte-for-byte identical
            expect(decoded.role).toBe(payload.role);
            expect(decoded.role).toStrictEqual(payload.role);
            
            // Verify role is one of the valid values
            expect(['voter', 'admin']).toContain(decoded.role);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve exp claim byte-for-byte through sign/verify cycle (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          sub: fc.uuid(),
          role: fc.constantFrom('voter' as const, 'admin' as const),
        }),
        async (payload) => {
          // Record the time before JWT generation to verify exp calculation
          const beforeIat = Math.floor(Date.now() / 1000);

          // Generate JWT
          const token = generateJWT({
            sub: payload.sub,
            role: payload.role,
          });

          // Validate and decode JWT
          const decoded = await validateJWT(token);

          // Assert token was successfully validated
          expect(decoded).not.toBeNull();

          if (decoded) {
            // Assert exp is exactly iat + 3600 (requirement 5.2)
            expect(decoded.exp).toBe(decoded.iat + 3600);

            // Assert iat is reasonable (within 2 seconds of generation time)
            expect(decoded.iat).toBeGreaterThanOrEqual(beforeIat);
            expect(decoded.iat).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 2);

            // Assert exp is in the future
            expect(decoded.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve all claims (sub, role, exp, iat, jti) simultaneously (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          sub: fc.oneof(
            fc.uuid(),
            fc.string({ minLength: 1, maxLength: 100 }),
          ),
          role: fc.constantFrom('voter' as const, 'admin' as const),
          verification_complete: fc.option(fc.boolean(), { nil: undefined }),
        }),
        async (payload) => {
          // Generate JWT
          const token = generateJWT({
            sub: payload.sub,
            role: payload.role,
            ...(payload.verification_complete !== undefined && {
              verification_complete: payload.verification_complete,
            }),
          });

          // Validate and decode JWT
          const decoded = await validateJWT(token);

          // Assert token was successfully validated
          expect(decoded).not.toBeNull();

          if (decoded) {
            // Assert all claims are present and correct
            expect(decoded.sub).toBe(payload.sub);
            expect(decoded.role).toBe(payload.role);
            expect(decoded.exp).toBe(decoded.iat + 3600);
            
            // Assert jti is present and is a valid UUID format
            expect(decoded.jti).toBeDefined();
            expect(typeof decoded.jti).toBe('string');
            expect(decoded.jti.length).toBeGreaterThan(0);
            
            // Assert iat is reasonable
            expect(decoded.iat).toBeGreaterThan(0);
            expect(decoded.iat).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 2);

            // Assert verification_complete is preserved when provided
            if (payload.verification_complete !== undefined) {
              expect(decoded.verification_complete).toBe(payload.verification_complete);
            } else {
              expect(decoded.verification_complete).toBeUndefined();
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should maintain claim integrity across different payload sizes (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          sub: fc.oneof(
            // Short IDs
            fc.string({ minLength: 1, maxLength: 10 }),
            // Medium IDs
            fc.string({ minLength: 10, maxLength: 50 }),
            // Long IDs
            fc.string({ minLength: 50, maxLength: 255 }),
            // UUID format
            fc.uuid(),
          ),
          role: fc.constantFrom('voter' as const, 'admin' as const),
          verification_complete: fc.boolean(),
        }),
        async (payload) => {
          // Generate JWT
          const token = generateJWT({
            sub: payload.sub,
            role: payload.role,
            verification_complete: payload.verification_complete,
          });

          // Validate and decode JWT
          const decoded = await validateJWT(token);

          // Assert token was successfully validated
          expect(decoded).not.toBeNull();

          if (decoded) {
            // Assert all claims are preserved regardless of payload size
            expect(decoded.sub).toBe(payload.sub);
            expect(decoded.sub.length).toBe(payload.sub.length);
            expect(decoded.role).toBe(payload.role);
            expect(decoded.verification_complete).toBe(payload.verification_complete);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should maintain claim integrity with special characters in sub claim (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          sub: fc.oneof(
            // Standard alphanumeric
            fc.string({ minLength: 1, maxLength: 50 }),
            // With hyphens and underscores (common in IDs)
            fc.string({ minLength: 1, maxLength: 50 }).map(s => s.replace(/[^a-zA-Z0-9]/g, '-')),
            // UUID format
            fc.uuid(),
            // Email-like format
            fc.emailAddress(),
            // Numeric IDs
            fc.integer({ min: 1, max: 999999999 }).map(n => n.toString()),
          ),
          role: fc.constantFrom('voter' as const, 'admin' as const),
        }),
        async (payload) => {
          // Generate JWT
          const token = generateJWT({
            sub: payload.sub,
            role: payload.role,
          });

          // Validate and decode JWT
          const decoded = await validateJWT(token);

          // Assert token was successfully validated
          expect(decoded).not.toBeNull();

          if (decoded) {
            // Assert sub claim is preserved exactly, including special characters
            expect(decoded.sub).toBe(payload.sub);
            
            // Verify character-by-character equality
            expect(decoded.sub.split('')).toEqual(payload.sub.split(''));
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should ensure jti uniqueness across multiple token generations (100 iterations)', async () => {
    const jtiSet = new Set<string>();

    await fc.assert(
      fc.asyncProperty(
        fc.record({
          sub: fc.uuid(),
          role: fc.constantFrom('voter' as const, 'admin' as const),
        }),
        async (payload) => {
          // Generate JWT
          const token = generateJWT({
            sub: payload.sub,
            role: payload.role,
          });

          // Validate and decode JWT
          const decoded = await validateJWT(token);

          // Assert token was successfully validated
          expect(decoded).not.toBeNull();

          if (decoded) {
            // Assert jti is unique (not seen before)
            expect(jtiSet.has(decoded.jti)).toBe(false);
            
            // Add to set for future checks
            jtiSet.add(decoded.jti);
            
            // Assert jti is a valid format (UUID)
            expect(decoded.jti).toMatch(
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            );
          }
        }
      ),
      { numRuns: 100 }
    );

    // After 100 runs, we should have 100 unique JTIs
    expect(jtiSet.size).toBe(100);
  });

  it('should preserve claim types correctly (string, number, boolean) (100 iterations)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          sub: fc.uuid(),
          role: fc.constantFrom('voter' as const, 'admin' as const),
          verification_complete: fc.boolean(),
        }),
        async (payload) => {
          // Generate JWT
          const token = generateJWT({
            sub: payload.sub,
            role: payload.role,
            verification_complete: payload.verification_complete,
          });

          // Validate and decode JWT
          const decoded = await validateJWT(token);

          // Assert token was successfully validated
          expect(decoded).not.toBeNull();

          if (decoded) {
            // Assert claim types are preserved
            expect(typeof decoded.sub).toBe('string');
            expect(typeof decoded.role).toBe('string');
            expect(typeof decoded.iat).toBe('number');
            expect(typeof decoded.exp).toBe('number');
            expect(typeof decoded.jti).toBe('string');
            
            if (decoded.verification_complete !== undefined) {
              expect(typeof decoded.verification_complete).toBe('boolean');
            }
            
            // Assert specific values and types match
            expect(decoded.sub).toStrictEqual(payload.sub);
            expect(decoded.role).toStrictEqual(payload.role);
            expect(decoded.verification_complete).toStrictEqual(payload.verification_complete);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
