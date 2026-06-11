import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { generateJWT } from '../lib/jwt';
import { logger } from '../lib/logger';
import {
  voters as demoVoters,
  voterVerifications as demoVoterVerifications,
  demoNow,
} from '../lib/demo-store';

/**
 * Mock Auth Router for Testing (No Database Required)
 * Used when PostgreSQL is unavailable
 */

export const mockAuthRouter = Router();

// Mock storage
const mockVoters = new Map<string, any>();
const mockVerifications = new Map<string, any>();
const mockOtpSessions = new Map<string, {
  voterId: string | null;
  otp: string;
  attempts: number;
  expiresAt: number;
}>();

const MOCK_OTP = '000000';
const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

const registerSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  mobile: z.string().min(10),
  date_of_birth: z.string().date(),
});

function getMockVoterId(req: Request): string | null {
  const headerVoterId = req.headers['x-voter-id'];
  if (typeof headerVoterId === 'string' && headerVoterId.length > 0) {
    return headerVoterId;
  }

  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null;
  if (!token) {
    return null;
  }

  const decoded = jwt.decode(token);
  if (decoded && typeof decoded === 'object') {
    const payload = decoded as JwtPayload;
    return typeof payload.sub === 'string' ? payload.sub : null;
  }

  return null;
}

// ── POST /mock/auth/register ───────────────────────────────────────────────
mockAuthRouter.post('/register', (req: Request, res: Response, next: NextFunction): void => {
  try {
    console.log('Register endpoint called with body:', req.body);
    const validatedData = registerSchema.parse(req.body);
    console.log('Validation passed:', validatedData);
    const { name, email, mobile, date_of_birth } = validatedData;

    // Check for duplicates
    const exists = Array.from(mockVoters.values()).find(
      (v: any) => v.email === email || v.mobile === mobile
    );

    if (exists) {
      res.status(409).json({
        error: 'Email or mobile already registered',
        code: 'DUPLICATE_REGISTRATION',
      });
      return;
    }

    // Create voter
    const voterId = uuidv4();
    mockVoters.set(voterId, {
      id: voterId,
      name,
      email,
      mobile,
      date_of_birth,
      registration_status: 'pending',
    });

    demoVoters.set(voterId, {
      id: voterId,
      email,
      mobile,
      name_encrypted: name,
      dob_encrypted: date_of_birth,
      registration_status: 'pending',
      state: null,
      district: null,
      constituency: null,
      municipality: null,
      village: null,
      ward: null,
      created_at: demoNow(),
      updated_at: demoNow(),
    });

    // Create verification record
    mockVerifications.set(voterId, {
      voter_id: voterId,
      aadhaar_verified: false,
      pan_verified: false,
      face_verified: false,
      voter_id_verified: false,
    });

    demoVoterVerifications.set(voterId, {
      voter_id: voterId,
      aadhaar_verified: false,
      pan_verified: false,
      pan_hash: null,
      face_verified: false,
      voter_id_verified: false,
      voter_id_hash: null,
      aadhaar_verified_at: null,
      pan_verified_at: null,
      face_verified_at: null,
      voter_id_verified_at: null,
      updated_at: demoNow(),
    });

    // Generate verification token
    const verificationToken = generateJWT({
      sub: voterId,
      role: 'voter',
    });

    logger.info({ email, mobile }, 'Voter registered (mock)');

    res.status(201).json({
      voter_id: voterId,
      verification_token: verificationToken,
      message: 'Registration successful. Proceed to verification.',
    });
  } catch (error) {
    console.error('Register error:', error);
    next(error);
  }
});

// ── POST /mock/auth/login ──────────────────────────────────────────────────
mockAuthRouter.post('/login', (req: Request, res: Response): void => {
  const { email, password } = req.body;

  // Mock: any email works, password ignored
  const voter = Array.from(mockVoters.values()).find((v: any) => v.email === email);

  if (!voter) {
    res.status(401).json({
      error: 'Invalid credentials',
      code: 'INVALID_CREDENTIALS',
    });
    return;
  }

  const authToken = generateJWT({
    sub: voter.id,
    role: 'voter',
  });

  res.json({
    user_id: voter.id,
    token: authToken,
    role: 'voter',
  });
});

// ── POST /mock/verify/aadhaar/initiate ─────────────────────────────────────
mockAuthRouter.post('/verify/aadhaar/initiate', (req: Request, res: Response): void => {
  const { aadhaar } = req.body;
  const voterId = getMockVoterId(req);

  if (!aadhaar || aadhaar.length !== 12) {
    res.status(400).json({ error: 'Invalid Aadhaar format' });
    return;
  }

  const otpSessionId = uuidv4();
  mockOtpSessions.set(otpSessionId, {
    voterId,
    otp: MOCK_OTP,
    attempts: 0,
    expiresAt: Date.now() + OTP_TTL_MS,
  });

  res.json({
    otp_session_id: otpSessionId,
    message: 'OTP sent to registered mobile (mock)',
    mock_otp: MOCK_OTP,
  });
});

// ── POST /mock/verify/aadhaar/confirm ──────────────────────────────────────
mockAuthRouter.post('/verify/aadhaar/confirm', (req: Request, res: Response): void => {
  const { otp, otp_session_id } = req.body;
  const voterId = getMockVoterId(req);
  const sessionId = typeof otp_session_id === 'string' ? otp_session_id : null;
  const session = sessionId ? mockOtpSessions.get(sessionId) : undefined;

  if (!sessionId || !session) {
    res.status(400).json({
      error: 'OTP has expired or was never initiated. Please request a new OTP.',
      code: 'OTP_EXPIRED',
    });
    return;
  }

  if (session.expiresAt <= Date.now()) {
    mockOtpSessions.delete(sessionId);
    res.status(400).json({
      error: 'OTP has expired or was never initiated. Please request a new OTP.',
      code: 'OTP_EXPIRED',
    });
    return;
  }

  if (session.voterId && voterId && session.voterId !== voterId) {
    res.status(403).json({
      error: 'OTP session does not belong to this voter.',
      code: 'OTP_SESSION_MISMATCH',
    });
    return;
  }

  if (otp !== session.otp) {
    session.attempts += 1;
    const attemptsRemaining = Math.max(0, MAX_OTP_ATTEMPTS - session.attempts);

    if (attemptsRemaining === 0) {
      mockOtpSessions.delete(sessionId);
      res.status(429).json({
        error: 'Too many failed attempts. Please request a new OTP.',
        code: 'OTP_MAX_ATTEMPTS',
        attempts_remaining: attemptsRemaining,
      });
      return;
    }

    res.status(400).json({
      error: 'Invalid OTP. Please try again.',
      code: 'OTP_INVALID',
      attempts_remaining: attemptsRemaining,
    });
    return;
  }

  // Mark Aadhaar as verified
  const verification = voterId ? mockVerifications.get(voterId) : undefined;
  if (verification) {
    verification.aadhaar_verified = true;
  }

  const demoVerification = voterId ? demoVoterVerifications.get(voterId) : undefined;
  if (demoVerification) {
    demoVerification.aadhaar_verified = true;
    demoVerification.aadhaar_verified_at = demoNow();
    demoVerification.updated_at = demoNow();
  }

  mockOtpSessions.delete(sessionId);

  res.json({ verified: true, success: true, message: 'Aadhaar verified', next_step: 'pan' });
});

// ── POST /mock/verify/pan ──────────────────────────────────────────────────
mockAuthRouter.post('/verify/pan', (req: Request, res: Response): void => {
  const { pan } = req.body;
  const voterId = getMockVoterId(req);

  if (!pan || !/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(pan)) {
    res.status(400).json({ error: 'Invalid PAN format' });
    return;
  }

  // Mark PAN as verified
  const verification = voterId ? mockVerifications.get(voterId) : undefined;
  if (verification) {
    verification.pan_verified = true;
  }

  const demoVerification = voterId ? demoVoterVerifications.get(voterId) : undefined;
  if (demoVerification) {
    demoVerification.pan_verified = true;
    demoVerification.pan_verified_at = demoNow();
    demoVerification.updated_at = demoNow();
  }

  res.json({ verified: true, success: true, message: 'PAN verified', next_step: 'face' });
});

// ── POST /mock/verify/face ────────────────────────────────────────────────
mockAuthRouter.post('/verify/face', (req: Request, res: Response): void => {
  const voterId = getMockVoterId(req);

  // Mark face as verified
  const verification = voterId ? mockVerifications.get(voterId) : undefined;
  if (verification) {
    verification.face_verified = true;
  }

  const demoVerification = voterId ? demoVoterVerifications.get(voterId) : undefined;
  if (demoVerification) {
    demoVerification.face_verified = true;
    demoVerification.face_verified_at = demoNow();
    demoVerification.updated_at = demoNow();
  }

  res.json({
    verified: true,
    success: true,
    message: 'Face verified',
    confidence: 95.5,
    next_step: 'voter-id',
  });
});

// ── POST /mock/verify/voter-id ─────────────────────────────────────────────
mockAuthRouter.post('/verify/voter-id', (req: Request, res: Response): void => {
  const { voter_id } = req.body;
  const voterId = getMockVoterId(req);

  if (!voter_id || !/^[A-Z]{3}[0-9]{7}$/.test(voter_id)) {
    res.status(400).json({ error: 'Invalid Voter ID format' });
    return;
  }

  // Mark voter_id as verified
  const verification = voterId ? mockVerifications.get(voterId) : undefined;
  if (verification) {
    verification.aadhaar_verified = true;
    verification.pan_verified = true;
    verification.face_verified = true;
    verification.voter_id_verified = true;
  }

  const demoVerification = voterId ? demoVoterVerifications.get(voterId) : undefined;
  if (demoVerification) {
    demoVerification.aadhaar_verified = true;
    demoVerification.pan_verified = true;
    demoVerification.face_verified = true;
    demoVerification.voter_id_verified = true;
    demoVerification.voter_id_verified_at = demoNow();
    demoVerification.updated_at = demoNow();
  }

  // Mark voter as approved
  const voter = voterId ? mockVoters.get(voterId) : undefined;
  if (voter) {
    voter.registration_status = 'approved';
  }

  const demoVoter = voterId ? demoVoters.get(voterId) : undefined;
  if (demoVoter) {
    demoVoter.registration_status = 'approved';
    demoVoter.state = 'Maharashtra';
    demoVoter.district = 'Pune';
    demoVoter.constituency = 'Kasba';
    demoVoter.municipality = 'Pune Municipal Corporation';
    demoVoter.village = 'Shivajinagar';
    demoVoter.ward = 'Ward-5';
    demoVoter.updated_at = demoNow();
  }

  // Generate full auth token
  const authToken = generateJWT({
    sub: voterId ?? uuidv4(),
    role: 'voter',
    verification_complete: true,
  });

  res.json({
    verified: true,
    success: true,
    message: 'Verification complete',
    registrationStatus: 'approved',
    next_step: null,
    token: authToken,
    voter_id: voterId,
  });
});

// ── GET /mock/auth/me ──────────────────────────────────────────────────────
mockAuthRouter.get('/me', (req: Request, res: Response): void => {
  const voterId = (req.headers['x-voter-id'] as string) || uuidv4();
  const voter = mockVoters.get(voterId);

  if (!voter) {
    res.status(404).json({ error: 'Voter not found' });
    return;
  }

  const verification = mockVerifications.get(voterId) || {};

  res.json({
    id: voter.id,
    name: voter.name,
    email: voter.email,
    mobile: voter.mobile,
    registration_status: voter.registration_status,
    verification,
  });
});

// ── GET /mock/voters (for testing) ─────────────────────────────────────────
mockAuthRouter.get('/voters', (_req: Request, res: Response): void => {
  const voters = Array.from(mockVoters.values()).map((v: any) => ({
    id: v.id,
    name: v.name,
    email: v.email,
    mobile: v.mobile,
    status: v.registration_status,
  }));

  res.json({ voters, count: voters.length });
});
