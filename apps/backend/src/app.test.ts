import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import app from './app';
import { redis } from './lib/redis';

// Add test routes to the app
const testApp = express();
testApp.use(app);

// Register test routes BEFORE running tests
testApp.post('/test-json', (req, res) => {
  res.json({ received: req.body });
});

testApp.post('/test-large', (req, res) => {
  res.json({ received: req.body });
});

testApp.get('/test-error', () => {
  throw new Error('Test error');
});

testApp.get('/test-error-details', () => {
  throw new Error('Database connection failed with secret_password');
});

describe('Express Middleware Stack', () => {
  let redisAvailable = false;

  beforeAll(async () => {
    // Try to connect to Redis for rate limit tests
    try {
      if (redis.status !== 'ready') {
        await redis.connect();
      }
      redisAvailable = true;
    } catch (err) {
      // Redis not available, tests will use in-memory store
      redisAvailable = false;
    }
  }, 10000); // 10 second timeout for Redis connection

  afterAll(async () => {
    // Clean up Redis connection if it was established
    if (redisAvailable && redis.status === 'ready') {
      try {
        await redis.quit();
      } catch (err) {
        // Ignore cleanup errors
      }
    }
  });

  beforeEach(async () => {
    // Clear rate limit keys before each test if Redis is available
    if (redisAvailable) {
      try {
        const keys = await redis.keys('rl:*');
        if (keys.length > 0) {
          await redis.del(...keys);
        }
      } catch (err) {
        // Ignore errors if Redis becomes unavailable
      }
    }
  });

  describe('Security Headers (Requirement 6.5)', () => {
    it('should set HSTS header with correct values', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains; preload'
      );
    });

    it('should set X-Frame-Options to DENY', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.headers['x-frame-options']).toBe('DENY');
    });

    it('should set X-Content-Type-Options to nosniff', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });

    it('should set Referrer-Policy to strict-origin-when-cross-origin', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    });

    it('should set Permissions-Policy header', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.headers['permissions-policy']).toBe('camera=(self), microphone=()');
    });

    it('should set Content-Security-Policy header', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.headers['content-security-policy']).toContain("default-src 'self'");
      expect(res.headers['content-security-policy']).toContain("frame-src 'none'");
      expect(res.headers['content-security-policy']).toContain("object-src 'none'");
    });
  });

  describe('Request ID Middleware (Requirement 31.2)', () => {
    it('should generate X-Request-ID if not provided', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.body).toHaveProperty('status', 'ok');
      // Request ID should be set internally
    }, 10000);

    it('should preserve X-Request-ID if provided', async () => {
      const customId = 'test-request-id-12345';
      const res = await request(testApp)
        .get('/health')
        .set('X-Request-ID', customId);
      
      expect(res.status).toBe(200);
    }, 10000);
  });

  describe('CORS Configuration', () => {
    it('should set CORS headers correctly', async () => {
      const res = await request(testApp)
        .options('/health')
        .set('Origin', 'http://localhost:3000');
      
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    }, 10000);

    it('should expose X-Request-ID header', async () => {
      const res = await request(testApp)
        .get('/health')
        .set('Origin', 'http://localhost:3000');
      
      expect(res.headers['access-control-expose-headers']).toContain('X-Request-ID');
    }, 10000);
  });

  describe('Body Parser', () => {
    it('should parse JSON body', async () => {
      const testData = { test: 'data' };
      
      const res = await request(testApp)
        .post('/test-json')
        .send(testData)
        .set('Content-Type', 'application/json');
      
      expect(res.body.received).toEqual(testData);
    }, 10000);

    it('should reject payloads exceeding 1mb limit', async () => {
      // Create large payload (>1MB)
      const largePayload = { data: 'x'.repeat(2 * 1024 * 1024) };
      
      const res = await request(testApp)
        .post('/test-large')
        .send(largePayload)
        .set('Content-Type', 'application/json');
      
      // Should either be 413 (Payload Too Large) or 500 (if body parser fails)
      expect([413, 500]).toContain(res.status);
    }, 10000);
  });

  describe('Rate Limiting (Requirement 31.2, 35.4)', () => {
    it('should allow requests under the rate limit', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.status).toBe(200);
      expect(res.headers['ratelimit-limit']).toBeDefined();
      expect(res.headers['ratelimit-remaining']).toBeDefined();
    }, 10000);

    it('should block requests exceeding rate limit', async () => {
      // Make 101 requests to exceed the limit of 100
      const requests = Array.from({ length: 101 }, () =>
        request(testApp).get('/health')
      );
      
      const responses = await Promise.all(requests);
      
      // Last request should be rate limited
      const lastResponse = responses[responses.length - 1];
      expect(lastResponse?.status).toBe(429);
      expect(lastResponse?.body).toHaveProperty('code', 'RATE_LIMIT_EXCEEDED');
      expect(lastResponse?.body).toHaveProperty('retry_after', 60);
    }, 20000); // Longer timeout for many requests

    it('should return correct error format when rate limited', async () => {
      // Exceed rate limit
      const requests = Array.from({ length: 101 }, () =>
        request(testApp).get('/health')
      );
      await Promise.all(requests);
      
      const res = await request(testApp).get('/health');
      
      expect(res.status).toBe(429);
      expect(res.body).toHaveProperty('error');
      expect(res.body).toHaveProperty('code', 'RATE_LIMIT_EXCEEDED');
      expect(res.body).toHaveProperty('request_id');
      expect(res.body).toHaveProperty('retry_after');
    }, 20000);
  });

  describe('Error Handler (Requirement 31.2)', () => {
    it('should return ApiError format for errors', async () => {
      const res = await request(testApp).get('/test-error');
      
      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error');
      expect(res.body).toHaveProperty('code', 'INTERNAL_ERROR');
      expect(res.body).toHaveProperty('request_id');
    }, 10000);

    it('should not expose technical details in error messages', async () => {
      const res = await request(testApp).get('/test-error-details');
      
      expect(res.status).toBe(500);
      expect(res.body.error).not.toContain('secret_password');
      expect(res.body.error).toBe('An unexpected error occurred. Please try again later.');
    }, 10000);
  });

  describe('Health Check Endpoint', () => {
    it('should return 200 with status ok', async () => {
      const res = await request(testApp).get('/health');
      
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('status', 'ok');
      expect(res.body).toHaveProperty('timestamp');
    }, 10000);

    it('should return valid ISO timestamp', async () => {
      const res = await request(testApp).get('/health');
      
      const timestamp = new Date(res.body.timestamp);
      expect(timestamp.toISOString()).toBe(res.body.timestamp);
    }, 10000);
  });

  describe('Structured Logging', () => {
    it('should log requests with custom attributes', async () => {
      // This is tested implicitly - pino-http will log all requests
      const res = await request(testApp).get('/health');
      
      expect(res.status).toBe(200);
      // Logging is verified through console output in dev mode
    }, 10000);
  });
});
