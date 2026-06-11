import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express, { Application } from 'express';
import request from 'supertest';
import { generateJWT, validateJWT, requireRole, invalidateJWT } from './auth';
import { errorHandler } from './errors';

// Mock Redis for integration tests
vi.mock('./redis', () => ({
  redis: {
    get: vi.fn().mockResolvedValue(null),
    setex: vi.fn().mockResolvedValue('OK'),
    connect: vi.fn().mockResolvedValue(undefined),
    quit: vi.fn().mockResolvedValue(undefined),
  },
}));

// Mock logger
vi.mock('./logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock audit log
vi.mock('./audit', () => ({
  auditLog: {
    create: vi.fn().mockResolvedValue(undefined),
  },
}));

/**
 * Integration tests for JWT authentication middleware
 * Tests the complete request flow through Express
 */

describe('JWT Authentication Integration', () => {
  let app: Application;

  beforeAll(async () => {
    // Redis is mocked, no actual connection needed

    // Create Express app with authentication
    app = express();
    app.use(express.json());

    // Public route (no auth required)
    app.get('/public', (_req, res) => {
      res.json({ message: 'Public endpoint' });
    });

    // Protected route (any authenticated user)
    app.get('/protected', validateJWT, (req, res) => {
      res.json({
        message: 'Protected endpoint',
        user: (req as any).user,
      });
    });

    // Admin-only route
    app.post('/admin/election', validateJWT, requireRole('admin'), (req, res) => {
      res.json({
        message: 'Election created',
        user: (req as any).user,
      });
    });

    // Voter-only route
    app.post('/voter/vote', validateJWT, requireRole('voter'), (req, res) => {
      res.json({
        message: 'Vote cast',
        user: (req as any).user,
      });
    });

    // Multi-role route
    app.get('/profile', validateJWT, requireRole('voter', 'admin'), (req, res) => {
      res.json({
        message: 'Profile data',
        user: (req as any).user,
      });
    });

    // Logout endpoint
    app.post('/logout', validateJWT, async (req, res) => {
      const user = (req as any).user;
      await invalidateJWT(user.jti, user.exp ?? Math.floor(Date.now() / 1000) + 3600);
      res.json({ message: 'Logged out successfully' });
    });

    // Error handler
    app.use(errorHandler);
  });

  afterAll(async () => {
    // Redis is mocked, no cleanup needed
  });

  describe('Public routes', () => {
    it('should access public route without authentication', async () => {
      const response = await request(app).get('/public');

      expect(response.status).toBe(200);
      expect(response.body.message).toBe('Public endpoint');
    });
  });

  describe('Protected routes', () => {
    it('should access protected route with valid JWT', async () => {
      const token = generateJWT({
        userId: 'voter-123',
        role: 'voter',
        verificationComplete: true,
      });

      const response = await request(app)
        .get('/protected')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.message).toBe('Protected endpoint');
      expect(response.body.user.id).toBe('voter-123');
      expect(response.body.user.role).toBe('voter');
    });

    it('should reject protected route without JWT', async () => {
      const response = await request(app).get('/protected');

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('MISSING_TOKEN');
    });

    it('should reject protected route with invalid JWT', async () => {
      const response = await request(app)
        .get('/protected')
        .set('Authorization', 'Bearer invalid.token.here');

      expect(response.status).toBe(401);
    });
  });

  describe('Role-based access control', () => {
    it('should allow admin to access admin route', async () => {
      const token = generateJWT({
        userId: 'admin-456',
        role: 'admin',
      });

      const response = await request(app)
        .post('/admin/election')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Test Election' });

      expect(response.status).toBe(200);
      expect(response.body.message).toBe('Election created');
      expect(response.body.user.role).toBe('admin');
    });

    it('should deny voter access to admin route', async () => {
      const token = generateJWT({
        userId: 'voter-789',
        role: 'voter',
        verificationComplete: true,
      });

      const response = await request(app)
        .post('/admin/election')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Test Election' });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe('INSUFFICIENT_PERMISSIONS');
    });

    it('should allow voter to access voter route', async () => {
      const token = generateJWT({
        userId: 'voter-101',
        role: 'voter',
        verificationComplete: true,
      });

      const response = await request(app)
        .post('/voter/vote')
        .set('Authorization', `Bearer ${token}`)
        .send({ electionId: 'election-1', candidateId: 'candidate-1' });

      expect(response.status).toBe(200);
      expect(response.body.message).toBe('Vote cast');
    });

    it('should deny admin access to voter-only route', async () => {
      const token = generateJWT({
        userId: 'admin-202',
        role: 'admin',
      });

      const response = await request(app)
        .post('/voter/vote')
        .set('Authorization', `Bearer ${token}`)
        .send({ electionId: 'election-1', candidateId: 'candidate-1' });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe('INSUFFICIENT_PERMISSIONS');
    });

    it('should allow both voter and admin to access multi-role route', async () => {
      const voterToken = generateJWT({
        userId: 'voter-303',
        role: 'voter',
        verificationComplete: true,
      });

      const voterResponse = await request(app)
        .get('/profile')
        .set('Authorization', `Bearer ${voterToken}`);

      expect(voterResponse.status).toBe(200);
      expect(voterResponse.body.user.role).toBe('voter');

      const adminToken = generateJWT({
        userId: 'admin-404',
        role: 'admin',
      });

      const adminResponse = await request(app)
        .get('/profile')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(adminResponse.status).toBe(200);
      expect(adminResponse.body.user.role).toBe('admin');
    });
  });

  describe('Token invalidation (logout)', () => {
    it('should invalidate token on logout', async () => {
      const { redis } = await import('./redis');
      
      const token = generateJWT({
        userId: 'voter-505',
        role: 'voter',
        verificationComplete: true,
      });

      // First request should succeed
      const firstResponse = await request(app)
        .get('/protected')
        .set('Authorization', `Bearer ${token}`);

      expect(firstResponse.status).toBe(200);

      // Logout
      const logoutResponse = await request(app)
        .post('/logout')
        .set('Authorization', `Bearer ${token}`);

      expect(logoutResponse.status).toBe(200);
      expect(logoutResponse.body.message).toBe('Logged out successfully');

      // Update mock to return blacklist entry
      const parts = token.split('.');
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      vi.mocked(redis.get).mockImplementation((key: string) => {
        if (key === `jwt:blacklist:${payload.jti}`) {
          return Promise.resolve('1');
        }
        return Promise.resolve(null);
      });

      // Subsequent request should fail
      const secondResponse = await request(app)
        .get('/protected')
        .set('Authorization', `Bearer ${token}`);

      expect(secondResponse.status).toBe(401);
      expect(secondResponse.body.code).toBe('TOKEN_REVOKED');
      
      // Reset mock
      vi.mocked(redis.get).mockResolvedValue(null);
    });
  });

  describe('Error handling', () => {
    it('should return proper error format for authentication errors', async () => {
      const response = await request(app).get('/protected');

      expect(response.status).toBe(401);
      expect(response.body).toHaveProperty('error');
      expect(response.body).toHaveProperty('code');
      expect(response.body).toHaveProperty('request_id');
      expect(response.body.code).toBe('MISSING_TOKEN');
    });

    it('should return proper error format for authorization errors', async () => {
      const token = generateJWT({
        userId: 'voter-606',
        role: 'voter',
        verificationComplete: true,
      });

      const response = await request(app)
        .post('/admin/election')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Test' });

      expect(response.status).toBe(403);
      expect(response.body).toHaveProperty('error');
      expect(response.body).toHaveProperty('code');
      expect(response.body).toHaveProperty('request_id');
      expect(response.body.code).toBe('INSUFFICIENT_PERMISSIONS');
    });
  });

  describe('JWT payload attributes', () => {
    it('should include verification_complete for voters', async () => {
      const token = generateJWT({
        userId: 'voter-707',
        role: 'voter',
        verificationComplete: true,
      });

      const response = await request(app)
        .get('/protected')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.user.verificationComplete).toBe(true);
    });

    it('should not include verification_complete for admins', async () => {
      const token = generateJWT({
        userId: 'admin-808',
        role: 'admin',
      });

      const response = await request(app)
        .get('/protected')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.user.verificationComplete).toBeUndefined();
    });

    it('should include jti for token tracking', async () => {
      const token = generateJWT({
        userId: 'voter-909',
        role: 'voter',
      });

      const response = await request(app)
        .get('/protected')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.user.jti).toBeDefined();
      expect(typeof response.body.user.jti).toBe('string');
    });
  });
});
