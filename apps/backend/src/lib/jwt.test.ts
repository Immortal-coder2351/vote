import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { generateJWT, validateJWT, blacklistJWT } from './jwt';
import { redis } from './redis';

describe('JWT Authentication', () => {
  beforeAll(async () => {
    // Ensure Redis connection is established
    if (redis.status !== 'ready') {
      await redis.connect();
    }
  });

  afterAll(async () => {
    // Clean up Redis test data
    const keys = await redis.keys('jwt:blacklist:*');
    if (keys.length > 0) {
      await redis.del(...keys);
    }
    await redis.quit();
  });

  describe('generateJWT', () => {
    it('should generate a valid JWT with voter role', () => {
      const token = generateJWT({
        sub: 'voter-123',
        role: 'voter',
        verification_complete: true,
      });

      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3); // JWT has 3 parts
    });

    it('should generate a valid JWT with admin role', () => {
      const token = generateJWT({
        sub: 'admin-456',
        role: 'admin',
      });

      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3);
    });

    it('should set expiration to iat + 3600 seconds', async () => {
      const beforeIat = Math.floor(Date.now() / 1000);
      
      const token = generateJWT({
        sub: 'voter-123',
        role: 'voter',
      });

      const decoded = await validateJWT(token);
      expect(decoded).not.toBeNull();
      
      if (decoded) {
        expect(decoded.exp).toBe(decoded.iat + 3600);
        expect(decoded.iat).toBeGreaterThanOrEqual(beforeIat);
        expect(decoded.iat).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
      }
    });

    it('should include jti claim', async () => {
      const token = generateJWT({
        sub: 'voter-123',
        role: 'voter',
      });

      const decoded = await validateJWT(token);
      expect(decoded).not.toBeNull();
      
      if (decoded) {
        expect(decoded.jti).toBeDefined();
        expect(typeof decoded.jti).toBe('string');
        expect(decoded.jti.length).toBeGreaterThan(0);
      }
    });

    it('should include verification_complete when provided', async () => {
      const token = generateJWT({
        sub: 'voter-123',
        role: 'voter',
        verification_complete: true,
      });

      const decoded = await validateJWT(token);
      expect(decoded).not.toBeNull();
      
      if (decoded) {
        expect(decoded.verification_complete).toBe(true);
      }
    });

    it('should not include verification_complete when not provided', async () => {
      const token = generateJWT({
        sub: 'admin-456',
        role: 'admin',
      });

      const decoded = await validateJWT(token);
      expect(decoded).not.toBeNull();
      
      if (decoded) {
        expect(decoded.verification_complete).toBeUndefined();
      }
    });
  });

  describe('validateJWT', () => {
    it('should validate a valid JWT and return payload', async () => {
      const token = generateJWT({
        sub: 'voter-789',
        role: 'voter',
        verification_complete: true,
      });

      const decoded = await validateJWT(token);

      expect(decoded).not.toBeNull();
      expect(decoded?.sub).toBe('voter-789');
      expect(decoded?.role).toBe('voter');
      expect(decoded?.verification_complete).toBe(true);
    });

    it('should return null for invalid signature', async () => {
      const token = generateJWT({ sub: 'voter-123', role: 'voter' });
      // Tamper with the token by changing the last character
      const tamperedToken = token.slice(0, -1) + 'X';

      const decoded = await validateJWT(tamperedToken);

      expect(decoded).toBeNull();
    });

    it('should return null for malformed token', async () => {
      const decoded = await validateJWT('not.a.valid.jwt');

      expect(decoded).toBeNull();
    });

    it('should return null for expired token', async () => {
      // Mock an expired token by setting JWT_EXPIRY_SECONDS to a negative value
      const originalExpiry = process.env['JWT_EXPIRY_SECONDS'];
      process.env['JWT_EXPIRY_SECONDS'] = '-1';

      const token = generateJWT({ sub: 'voter-123', role: 'voter' });

      // Wait a brief moment to ensure expiration
      await new Promise((resolve) => setTimeout(resolve, 10));

      const decoded = await validateJWT(token);

      expect(decoded).toBeNull();

      // Restore original expiry
      if (originalExpiry) {
        process.env['JWT_EXPIRY_SECONDS'] = originalExpiry;
      }
    });

    it('should return null for blacklisted token', async () => {
      const token = generateJWT({ sub: 'voter-123', role: 'voter' });
      const decoded = await validateJWT(token);
      expect(decoded).not.toBeNull();

      // Blacklist the token
      if (decoded) {
        await blacklistJWT(decoded.jti, decoded.exp);
      }

      // Validate again - should now be null
      const decodedAfterBlacklist = await validateJWT(token);
      expect(decodedAfterBlacklist).toBeNull();
    });
  });

  describe('blacklistJWT', () => {
    it('should blacklist a token with valid expiration', async () => {
      const token = generateJWT({ sub: 'voter-123', role: 'voter' });
      const decoded = await validateJWT(token);
      expect(decoded).not.toBeNull();

      if (decoded) {
        await blacklistJWT(decoded.jti, decoded.exp);

        // Check if token is in Redis blacklist
        const exists = await redis.exists(`jwt:blacklist:${decoded.jti}`);
        expect(exists).toBe(1);
      }
    });

    it('should set appropriate TTL for blacklisted token', async () => {
      const token = generateJWT({ sub: 'voter-123', role: 'voter' });
      const decoded = await validateJWT(token);
      expect(decoded).not.toBeNull();

      if (decoded) {
        await blacklistJWT(decoded.jti, decoded.exp);

        // Check TTL (should be close to 3600 seconds)
        const ttl = await redis.ttl(`jwt:blacklist:${decoded.jti}`);
        expect(ttl).toBeGreaterThan(3500); // Allow some margin
        expect(ttl).toBeLessThanOrEqual(3600);
      }
    });

    it('should not blacklist already expired token', async () => {
      const pastExp = Math.floor(Date.now() / 1000) - 100; // 100 seconds ago
      const jti = 'expired-jti-123';

      await blacklistJWT(jti, pastExp);

      // Should not exist in Redis since it's already expired
      const exists = await redis.exists(`jwt:blacklist:${jti}`);
      expect(exists).toBe(0);
    });
  });

  describe('RS256 signature verification', () => {
    it('should use RS256 algorithm', async () => {
      const token = generateJWT({ sub: 'voter-123', role: 'voter' });
      
      // Decode header without verification
      const [headerB64] = token.split('.');
      const header = JSON.parse(Buffer.from(headerB64, 'base64').toString());

      expect(header.alg).toBe('RS256');
      expect(header.typ).toBe('JWT');
    });

    it('should verify token with public key', async () => {
      const token = generateJWT({ sub: 'voter-123', role: 'voter' });
      const decoded = await validateJWT(token);

      expect(decoded).not.toBeNull();
      expect(decoded?.sub).toBe('voter-123');
    });
  });

  describe('edge cases', () => {
    it('should handle empty string token', async () => {
      const decoded = await validateJWT('');
      expect(decoded).toBeNull();
    });

    it('should handle token with no Bearer prefix', async () => {
      const token = generateJWT({ sub: 'voter-123', role: 'voter' });
      const decoded = await validateJWT(token);
      expect(decoded).not.toBeNull();
    });

    it('should generate unique jti for each token', async () => {
      const token1 = generateJWT({ sub: 'voter-123', role: 'voter' });
      const token2 = generateJWT({ sub: 'voter-123', role: 'voter' });

      const decoded1 = await validateJWT(token1);
      const decoded2 = await validateJWT(token2);

      expect(decoded1?.jti).not.toBe(decoded2?.jti);
    });
  });
});
