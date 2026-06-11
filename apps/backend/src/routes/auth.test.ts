import { describe, it, expect, beforeEach, afterEach, vi, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { Application } from 'express';
import { authRouter } from './auth';
import { errorHandler } from '../lib/errors';
import { db } from '../lib/db';
import type { PoolClient, QueryResult } from 'pg';

/**
 * Integration tests for voter registration endpoint
 * POST /api/v1/auth/register
 * 
 * Requirements tested: 6.1, 12.1–12.5
 */

// Mock dependencies
vi.mock('../lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../lib/audit', () => ({
  auditLog: {
    create: vi.fn().mockResolvedValue('audit-log-id-123'),
  },
}));

vi.mock('../lib/queue', () => ({
  notificationQueue: {
    add: vi.fn().mockResolvedValue({ id: 'job-123' }),
  },
}));

vi.mock('../lib/jwt', () => ({
  generateJWT: vi.fn().mockReturnValue('mock.jwt.token'),
}));

vi.mock('../lib/crypto', () => ({
  encrypt: vi.fn((plaintext: string) => `encrypted:${plaintext}`),
  decrypt: vi.fn((ciphertext: string) => ciphertext.replace('encrypted:', '')),
  sha256Hash: vi.fn((value: string) => `hash:${value}`),
}));

describe('POST /api/v1/auth/register', () => {
  let app: Application;
  let mockDbQuery: ReturnType<typeof vi.fn>;
  let mockDbConnect: ReturnType<typeof vi.fn>;
  let mockClient: Partial<PoolClient>;

  beforeAll(() => {
    // Create Express app
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.headers['x-request-id'] = req.headers['x-request-id'] || 'test-request-id';
      next();
    });
    app.use('/api/v1/auth', authRouter);
    app.use(errorHandler);
  });

  beforeEach(async () => {
    vi.clearAllMocks();

    // Reset audit log mock
    const auditModule = await import('../lib/audit');
    vi.mocked(auditModule.auditLog.create).mockResolvedValue('audit-log-id-123');

    // Reset notification queue mock
    const queueModule = await import('../lib/queue');
    vi.mocked(queueModule.notificationQueue.add).mockResolvedValue({ id: 'job-123' } as any);

    // Reset JWT mock
    const jwtModule = await import('../lib/jwt');
    vi.mocked(jwtModule.generateJWT).mockReturnValue('mock.jwt.token');

    // Mock database client
    mockClient = {
      query: vi.fn(),
      release: vi.fn(),
    };

    // Mock db.query for duplicate checks
    mockDbQuery = vi.fn();
    vi.spyOn(db, 'query').mockImplementation(mockDbQuery);

    // Mock db.connect for transaction
    mockDbConnect = vi.fn().mockResolvedValue(mockClient);
    vi.spyOn(db, 'connect').mockImplementation(mockDbConnect);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.clearAllMocks();
  });

  describe('Successful registration', () => {
    it('should register a new voter with valid data', async () => {
      // Mock: no duplicate found
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      // Mock: successful insert
      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'voter-uuid-123' }] } as QueryResult) // INSERT voter
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult) // INSERT voter_verifications
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult) // audit log
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult); // COMMIT

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Arjun Sharma',
          email: 'arjun@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-05-15',
        });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        voter_id: 'voter-uuid-123',
        message: 'Registration successful. Please complete identity verification.',
        verification_token: 'mock.jwt.token',
      });

      // Verify duplicate check was called
      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining('SELECT id, email, mobile FROM voters WHERE email = $1 OR mobile = $2'),
        ['arjun@example.com', '9876543210'],
      );

      // Verify transaction was used
      expect(mockDbConnect).toHaveBeenCalled();
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');

      // Verify notification was enqueued
      const { notificationQueue } = await import('../lib/queue');
      expect(notificationQueue.add).toHaveBeenCalledWith('voter-registration-confirmation', {
        voter_id: 'voter-uuid-123',
        email: 'arjun@example.com',
        mobile: '9876543210',
        name: 'Arjun Sharma',
      });

      // Verify JWT was generated
      const { generateJWT } = await import('../lib/jwt');
      expect(generateJWT).toHaveBeenCalledWith({
        sub: 'voter-uuid-123',
        role: 'voter',
        verification_complete: false,
      });
    });

    it('should encrypt name and date_of_birth before storing (Requirement 6.1, 12.1)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'voter-uuid-456' }] } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult);

      await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Priya Verma',
          email: 'priya@example.com',
          mobile: '9123456789',
          date_of_birth: '1995-03-20',
        });

      // Verify encrypt was called for name and DOB
      const { encrypt } = await import('../lib/crypto');
      expect(encrypt).toHaveBeenCalledWith('Priya Verma');
      expect(encrypt).toHaveBeenCalledWith('1995-03-20');

      // Verify encrypted values were passed to database
      const insertVoterCall = (mockClient.query as ReturnType<typeof vi.fn>).mock.calls.find(
        (call) => call[0]?.includes('INSERT INTO voters'),
      );
      expect(insertVoterCall).toBeDefined();
      expect(insertVoterCall[1]).toEqual([
        'priya@example.com',
        '9123456789',
        'encrypted:Priya Verma',
        'encrypted:1995-03-20',
        'pending',
      ]);
    });

    it('should create voter with registration_status=pending (Requirement 12.4)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'voter-uuid-789' }] } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult);

      await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Raj Kumar',
          email: 'raj@example.com',
          mobile: '9988776655',
          date_of_birth: '1988-12-10',
        });

      const insertVoterCall = (mockClient.query as ReturnType<typeof vi.fn>).mock.calls.find(
        (call) => call[0]?.includes('INSERT INTO voters'),
      );
      expect(insertVoterCall[1][4]).toBe('pending');
    });

    it('should create empty voter_verifications record (Requirement 13.1)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'voter-uuid-999' }] } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult);

      await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Sita Patel',
          email: 'sita@example.com',
          mobile: '9001122334',
          date_of_birth: '1992-07-25',
        });

      const insertVerificationCall = (mockClient.query as ReturnType<typeof vi.fn>).mock.calls.find(
        (call) => call[0]?.includes('INSERT INTO voter_verifications'),
      );
      expect(insertVerificationCall).toBeDefined();
      expect(insertVerificationCall[1]).toEqual(['voter-uuid-999']);
    });

    it('should log successful registration to audit log (Requirement 9.1)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'voter-uuid-audit' }] } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult);

      await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Amit Singh',
          email: 'amit@example.com',
          mobile: '9111222333',
          date_of_birth: '1985-11-30',
        });

      const { auditLog } = await import('../lib/audit');
      expect(auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'voter-uuid-audit',
          user_role: 'voter',
          action_type: 'voter_registration',
          entity_type: 'voter',
          entity_id: 'voter-uuid-audit',
          result: 'success',
        }),
        mockClient,
      );
    });
  });

  describe('Validation errors (Requirement 12.1)', () => {
    it('should reject registration with missing name', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'test@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('Validation failed');
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'name',
            message: expect.any(String),
          }),
        ]),
      );
    });

    it('should reject registration with invalid email format', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'not-an-email',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'email',
            message: 'Invalid email format',
          }),
        ]),
      );
    });

    it('should reject registration with invalid mobile format', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          mobile: '123', // Too short
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'mobile',
            message: 'Mobile must be exactly 10 digits',
          }),
        ]),
      );
    });

    it('should reject registration with non-numeric mobile', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          mobile: 'abcdefghij',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should reject registration with invalid date_of_birth format', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          mobile: '9876543210',
          date_of_birth: '01-01-1990', // Wrong format
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'date_of_birth',
            message: 'Date of birth must be in YYYY-MM-DD format',
          }),
        ]),
      );
    });

    it('should reject registration with missing date_of_birth', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          mobile: '9876543210',
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should reject registration with empty request body', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({});

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details.length).toBeGreaterThanOrEqual(4);
    });
  });

  describe('Duplicate detection (Requirement 12.2, 12.3)', () => {
    it('should reject registration with duplicate email', async () => {
      // Mock: duplicate email found
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ id: 'existing-voter', email: 'duplicate@example.com', mobile: '9999999999' }],
      } as QueryResult);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'New User',
          email: 'duplicate@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('error');
      expect(response.body.error).toContain('Email');
      expect(response.body.error).toContain('already registered');
      expect(response.body.code).toBe('DUPLICATE_REGISTRATION');

      // Verify audit log was called with failure
      const { auditLog } = await import('../lib/audit');
      expect(auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action_type: 'voter_registration',
          result: 'failure',
          metadata: expect.objectContaining({
            reason: 'duplicate',
            field: 'email',
          }),
        }),
      );
    });

    it('should reject registration with duplicate mobile', async () => {
      // Mock: duplicate mobile found
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ id: 'existing-voter', email: 'different@example.com', mobile: '9876543210' }],
      } as QueryResult);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'New User',
          email: 'new@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('error');
      expect(response.body.error).toContain('Mobile number');
      expect(response.body.error).toContain('already registered');
      expect(response.body.code).toBe('DUPLICATE_REGISTRATION');

      // Verify audit log was called with failure
      const { auditLog } = await import('../lib/audit');
      expect(auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action_type: 'voter_registration',
          result: 'failure',
          metadata: expect.objectContaining({
            reason: 'duplicate',
            field: 'mobile',
          }),
        }),
      );
    });

    it('should return descriptive error message for duplicate email (Requirement 12.3)', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ id: 'existing', email: 'test@example.com', mobile: '9999999999' }],
      } as QueryResult);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test',
          email: 'test@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('error');
      expect(typeof response.body.error).toBe('string');
      expect(response.body.error).toContain('Email');
      expect(response.body.error).toContain('already registered');
    });

    it('should return descriptive error message for duplicate mobile (Requirement 12.3)', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ id: 'existing', email: 'other@example.com', mobile: '9876543210' }],
      } as QueryResult);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test',
          email: 'new@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(409);
      expect(response.body).toHaveProperty('error');
      expect(typeof response.body.error).toBe('string');
      expect(response.body.error).toContain('Mobile number');
      expect(response.body.error).toContain('already registered');
    });
  });

  describe('Transaction handling', () => {
    it('should rollback transaction on database error', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      // Mock: transaction begins, but insert fails
      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockRejectedValueOnce(new Error('Database insert failed'));

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(500);

      // Verify ROLLBACK was called
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');

      // Verify client was released
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('should release database client even on error', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockRejectedValueOnce(new Error('Unexpected error'));

      await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test',
          email: 'test@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(mockClient.release).toHaveBeenCalled();
    });
  });

  describe('Edge cases', () => {
    it('should handle very long name within limit', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'voter-uuid-long' }] } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult);

      const longName = 'A'.repeat(255); // Max length

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: longName,
          email: 'test@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(201);
    });

    it('should handle exactly 10 digit mobile', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'voter-uuid-mobile' }] } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          mobile: '1234567890', // Exactly 10 digits
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(201);
    });

    it('should reject mobile with 11 digits', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          mobile: '12345678901', // 11 digits
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    });

    it('should handle leap year date of birth', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'voter-uuid-leap' }] } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Leap Year Baby',
          email: 'leap@example.com',
          mobile: '9876543210',
          date_of_birth: '2000-02-29', // Leap year
        });

      expect(response.status).toBe(201);
    });
  });

  describe('Response structure', () => {
    it('should return voter_id, message, and verification_token on success', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] } as QueryResult);

      (mockClient.query as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ command: 'BEGIN' } as QueryResult)
        .mockResolvedValueOnce({ rows: [{ id: 'voter-response-test' }] } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'INSERT' } as QueryResult)
        .mockResolvedValueOnce({ command: 'COMMIT' } as QueryResult);

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test User',
          email: 'test@example.com',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.status).toBe(201);
      expect(response.body).toHaveProperty('voter_id');
      expect(response.body).toHaveProperty('message');
      expect(response.body).toHaveProperty('verification_token');
      expect(response.body.voter_id).toBe('voter-response-test');
      expect(response.body.message).toContain('Registration successful');
      expect(response.body.verification_token).toBe('mock.jwt.token');
    });

    it('should include request_id in error responses', async () => {
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Test',
          email: 'invalid-email',
          mobile: '9876543210',
          date_of_birth: '1990-01-01',
        });

      expect(response.body).toHaveProperty('request_id');
      expect(response.body.request_id).toBe('test-request-id');
    });
  });
});
