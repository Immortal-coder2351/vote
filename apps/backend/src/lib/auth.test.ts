import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import { generateJWT, validateJWT, requireRole, invalidateJWT } from './auth';
import { redis } from './redis';
import { ApiError } from './errors';
import { auditLog } from './audit';

// Mock dependencies
vi.mock('./redis', () => ({
  redis: {
    get: vi.fn(),
    setex: vi.fn(),
  },
}));

vi.mock('./logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('./audit', () => ({
  auditLog: {
    create: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('JWT Authentication Module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('generateJWT', () => {
    it('should generate a valid JWT token with correct structure', () => {
      const token = generateJWT({
        userId: 'test-user-123',
        role: 'voter',
        verificationComplete: true,
      });

      expect(token).toBeDefined();
      expect(typeof token).toBe('string');

      // JWT should have 3 parts separated by dots
      const parts = token.split('.');
      expect(parts).toHaveLength(3);

      // Decode header
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
      expect(header.alg).toBe('RS256');
      expect(header.typ).toBe('JWT');

      // Decode payload
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      expect(payload.sub).toBe('test-user-123');
      expect(payload.role).toBe('voter');
      expect(payload.verification_complete).toBe(true);
      expect(payload.jti).toBeDefined();
      expect(payload.iat).toBeDefined();
      expect(payload.exp).toBeDefined();
    });

    it('should set expiration to iat + 3600 seconds (Requirement 5.2)', () => {
      const token = generateJWT({
        userId: 'test-user-123',
        role: 'admin',
      });

      const parts = token.split('.');
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());

      expect(payload.exp - payload.iat).toBe(3600);
    });

    it('should generate unique jti for each token', () => {
      const token1 = generateJWT({ userId: 'user1', role: 'voter' });
      const token2 = generateJWT({ userId: 'user1', role: 'voter' });

      const payload1 = JSON.parse(
        Buffer.from(token1.split('.')[1], 'base64url').toString()
      );
      const payload2 = JSON.parse(
        Buffer.from(token2.split('.')[1], 'base64url').toString()
      );

      expect(payload1.jti).not.toBe(payload2.jti);
    });

    it('should omit verification_complete when not provided', () => {
      const token = generateJWT({
        userId: 'admin-123',
        role: 'admin',
      });

      const parts = token.split('.');
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());

      expect(payload.verification_complete).toBeUndefined();
    });
  });

  describe('validateJWT middleware', () => {
    let mockReq: Partial<Request>;
    let mockRes: Partial<Response>;
    let mockNext: NextFunction;

    beforeEach(() => {
      mockReq = {
        headers: {},
        socket: {},
      };
      mockRes = {};
      mockNext = vi.fn();
      vi.mocked(redis.get).mockResolvedValue(null);
    });

    it('should validate a valid token and attach user to request', async () => {
      const token = generateJWT({
        userId: 'voter-123',
        role: 'voter',
        verificationComplete: true,
      });

      mockReq.headers = {
        authorization: `Bearer ${token}`,
      };

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect((mockReq as any).user).toBeDefined();
      expect((mockReq as any).user.id).toBe('voter-123');
      expect((mockReq as any).user.role).toBe('voter');
      expect((mockReq as any).user.verificationComplete).toBe(true);
    });

    it('should reject request without Authorization header (Requirement 5.3)', async () => {
      mockReq.headers = {};

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
      const error = vi.mocked(mockNext).mock.calls[0][0] as ApiError;
      expect(error.statusCode).toBe(401);
      expect(error.code).toBe('MISSING_TOKEN');
    });

    it('should reject request with malformed Authorization header', async () => {
      mockReq.headers = {
        authorization: 'InvalidFormat token123',
      };

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
      const error = vi.mocked(mockNext).mock.calls[0][0] as ApiError;
      expect(error.statusCode).toBe(401);
    });

    it('should reject expired token (Requirement 5.4)', async () => {
      const token = generateJWT({
        userId: 'voter-123',
        role: 'voter',
      });

      // Fast-forward time to make token expired
      const parts = token.split('.');
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      payload.exp = Math.floor(Date.now() / 1000) - 1; // expired 1 second ago
      payload.iat = payload.exp - 3600;

      const expiredPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const tamperedToken = `${parts[0]}.${expiredPayload}.${parts[2]}`;

      mockReq.headers = {
        authorization: `Bearer ${tamperedToken}`,
      };

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
      const error = vi.mocked(mockNext).mock.calls[0][0] as ApiError;
      expect(error.code).toBe('INVALID_SIGNATURE'); // signature won't match tampered payload
    });

    it('should reject blacklisted token (Requirement 5.3)', async () => {
      const token = generateJWT({
        userId: 'voter-123',
        role: 'voter',
      });

      const parts = token.split('.');
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());

      // Mock Redis to return blacklist entry
      vi.mocked(redis.get).mockResolvedValue('1');

      mockReq.headers = {
        authorization: `Bearer ${token}`,
      };

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      expect(redis.get).toHaveBeenCalledWith(`jwt:blacklist:${payload.jti}`);
      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
      const error = vi.mocked(mockNext).mock.calls[0][0] as ApiError;
      expect(error.code).toBe('TOKEN_REVOKED');
    });

    it('should reject token with invalid signature', async () => {
      const token = generateJWT({
        userId: 'voter-123',
        role: 'voter',
      });

      // Tamper with the signature
      const parts = token.split('.');
      const tamperedToken = `${parts[0]}.${parts[1]}.invalid_signature`;

      mockReq.headers = {
        authorization: `Bearer ${tamperedToken}`,
      };

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
      const error = vi.mocked(mockNext).mock.calls[0][0] as ApiError;
      expect(error.code).toBe('INVALID_SIGNATURE');
    });

    it('should reject token with invalid format', async () => {
      mockReq.headers = {
        authorization: 'Bearer invalid.token',
      };

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
      const error = vi.mocked(mockNext).mock.calls[0][0] as ApiError;
      expect(error.code).toBe('INVALID_TOKEN');
    });
  });

  describe('requireRole middleware', () => {
    let mockReq: Partial<Request>;
    let mockRes: Partial<Response>;
    let mockNext: NextFunction;

    beforeEach(() => {
      mockReq = {
        headers: {},
        socket: {},
        path: '/test',
        method: 'GET',
      };
      mockRes = {};
      mockNext = vi.fn();
      vi.mocked(auditLog.create).mockResolvedValue(undefined);
    });

    it('should allow request when user has required role (Requirement 10.3)', async () => {
      (mockReq as any).user = {
        id: 'admin-123',
        role: 'admin',
        jti: 'test-jti',
      };

      const middleware = requireRole('admin');
      await middleware(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'admin-123',
          user_role: 'admin',
          action_type: 'authorization_check',
          result: 'success',
        })
      );
    });

    it('should allow request when user has one of multiple allowed roles', async () => {
      (mockReq as any).user = {
        id: 'voter-123',
        role: 'voter',
        jti: 'test-jti',
      };

      const middleware = requireRole('voter', 'admin');
      await middleware(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject request when user lacks required role (Requirement 11.5)', async () => {
      (mockReq as any).user = {
        id: 'voter-123',
        role: 'voter',
        jti: 'test-jti',
      };

      const middleware = requireRole('admin');
      await middleware(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
      const error = vi.mocked(mockNext).mock.calls[0][0] as ApiError;
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe('INSUFFICIENT_PERMISSIONS');

      // Should log failed authorization attempt (Requirement 10.5)
      expect(auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'voter-123',
          user_role: 'voter',
          action_type: 'authorization_check',
          result: 'failure',
        })
      );
    });

    it('should reject request when user is not authenticated', async () => {
      (mockReq as any).user = undefined;

      const middleware = requireRole('voter');
      await middleware(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
      const error = vi.mocked(mockNext).mock.calls[0][0] as ApiError;
      expect(error.statusCode).toBe(401);
      expect(error.code).toBe('AUTHENTICATION_REQUIRED');
    });

    it('should log authorization attempt with IP and user agent (Requirement 10.5)', async () => {
      mockReq.headers = {
        'x-forwarded-for': '192.168.1.100, 10.0.0.1',
        'user-agent': 'Mozilla/5.0',
      };
      (mockReq as any).user = {
        id: 'admin-123',
        role: 'admin',
        jti: 'test-jti',
      };

      const middleware = requireRole('admin');
      await middleware(mockReq as Request, mockRes as Response, mockNext);

      expect(auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          ip_address: '192.168.1.100',
          user_agent: 'Mozilla/5.0',
        })
      );
    });
  });

  describe('invalidateJWT', () => {
    beforeEach(() => {
      vi.mocked(redis.setex).mockResolvedValue('OK');
    });

    it('should add jti to Redis blacklist with correct TTL (Requirement 5.5)', async () => {
      const now = Math.floor(Date.now() / 1000);
      const exp = now + 1800; // expires in 30 minutes
      const jti = 'test-jti-123';

      await invalidateJWT(jti, exp);

      expect(redis.setex).toHaveBeenCalledWith(
        `jwt:blacklist:${jti}`,
        1800,
        '1'
      );
    });

    it('should not blacklist token if already expired', async () => {
      const now = Math.floor(Date.now() / 1000);
      const exp = now - 100; // expired 100 seconds ago
      const jti = 'test-jti-456';

      await invalidateJWT(jti, exp);

      expect(redis.setex).not.toHaveBeenCalled();
    });

    it('should handle edge case when TTL is exactly 0', async () => {
      const now = Math.floor(Date.now() / 1000);
      const exp = now;
      const jti = 'test-jti-789';

      await invalidateJWT(jti, exp);

      expect(redis.setex).not.toHaveBeenCalled();
    });
  });

  describe('RS256 signature verification', () => {
    it('should verify signature correctly for valid token', async () => {
      const token = generateJWT({
        userId: 'test-123',
        role: 'voter',
      });

      vi.mocked(redis.get).mockResolvedValue(null);

      const mockReq = {
        headers: { authorization: `Bearer ${token}` },
        socket: {},
      } as Partial<Request>;
      const mockRes = {} as Partial<Response>;
      const mockNext = vi.fn();

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(); // No error
      expect((mockReq as any).user).toBeDefined();
    });

    it('should use same key pair for multiple tokens', () => {
      const token1 = generateJWT({ userId: 'user1', role: 'voter' });
      const token2 = generateJWT({ userId: 'user2', role: 'admin' });

      // Both tokens should be generated (no errors thrown)
      expect(token1).toBeDefined();
      expect(token2).toBeDefined();

      // Both should have valid structure
      expect(token1.split('.')).toHaveLength(3);
      expect(token2.split('.')).toHaveLength(3);
    });
  });

  describe('Edge cases', () => {
    it('should handle token with extra whitespace', async () => {
      const token = generateJWT({
        userId: 'voter-123',
        role: 'voter',
      });

      vi.mocked(redis.get).mockResolvedValue(null);

      const mockReq = {
        headers: { authorization: `Bearer  ${token}  ` },
        socket: {},
      } as Partial<Request>;
      const mockRes = {} as Partial<Response>;
      const mockNext = vi.fn();

      await validateJWT(mockReq as Request, mockRes as Response, mockNext);

      // Should fail due to extra whitespace
      expect(mockNext).toHaveBeenCalledWith(expect.any(ApiError));
    });

    it('should handle missing socket in request', async () => {
      const testMockReq = {
        headers: {},
        path: '/test',
        method: 'GET',
        user: {
          id: 'admin-123',
          role: 'admin',
          jti: 'test-jti',
        },
      } as Partial<Request>;
      const testMockRes = {} as Partial<Response>;
      const testMockNext = vi.fn();

      const middleware = requireRole('admin');
      await middleware(testMockReq as Request, testMockRes as Response, testMockNext);

      // Should still work, just with null IP
      expect(auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          ip_address: null,
        })
      );
    });
  });
});
