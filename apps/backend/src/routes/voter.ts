import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { z } from 'zod';
import { logger } from '../lib/logger';
import { 
  voters as demoVoters, 
  voterVerifications as demoVoterVerifications,
  DEMO_MODE 
} from '../lib/demo-store';

export const voterRouter = Router();

/**
 * Get voter ID from JWT token
 */
function getVoterIdFromToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null;
  
  if (!token) {
    return null;
  }

  try {
    const decoded = jwt.decode(token);
    if (decoded && typeof decoded === 'object') {
      const payload = decoded as JwtPayload;
      return typeof payload.sub === 'string' ? payload.sub : null;
    }
  } catch (error) {
    logger.warn({ error }, 'Failed to decode JWT token');
  }

  return null;
}

/**
 * Authentication middleware for voter routes
 */
function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const voterId = getVoterIdFromToken(req);
  
  if (!voterId) {
    res.status(401).json({
      error: 'Authentication required',
      code: 'UNAUTHORIZED'
    });
    return;
  }

  // Store voterId in request for use in handlers
  (req as any).voterId = voterId;
  next();
}

/**
 * GET /profile - Get voter profile information
 */
voterRouter.get('/profile', requireAuth, (req: Request, res: Response): void => {
  const voterId = (req as any).voterId;

  if (DEMO_MODE) {
    // Get voter from demo store
    const voter = demoVoters.get(voterId);
    const verification = demoVoterVerifications.get(voterId);

    if (!voter) {
      res.status(404).json({
        error: 'Voter profile not found',
        code: 'VOTER_NOT_FOUND'
      });
      return;
    }

    res.json({
      id: voter.id,
      name: voter.name_encrypted, // In demo mode, this is not actually encrypted
      email: voter.email,
      mobile: voter.mobile,
      date_of_birth: voter.dob_encrypted, // In demo mode, this is not actually encrypted
      registration_status: voter.registration_status,
      aadhaar_verified: verification?.aadhaar_verified || false,
      pan_verified: verification?.pan_verified || false,
      face_verified: verification?.face_verified || false,
      voter_id_verified: verification?.voter_id_verified || false,
      state: voter.state,
      district: voter.district
    });
  } else {
    // TODO: Implement database query for production mode
    res.status(500).json({
      error: 'Database mode not implemented',
      code: 'NOT_IMPLEMENTED'
    });
  }
});

/**
 * POST /data-export - Request data export (GDPR compliance)
 */
voterRouter.post('/data-export', requireAuth, (req: Request, res: Response): void => {
  // Mock implementation for demo
  res.json({
    download_url: '/api/v1/voter/download/mock-export.zip',
    status: 'processing',
    message: 'Your data export will be ready within 48 hours'
  });
});

/**
 * POST /delete-request - Request account deletion (GDPR compliance)
 */
voterRouter.post('/delete-request', requireAuth, (req: Request, res: Response): void => {
  const voterId = (req as any).voterId;

  if (DEMO_MODE) {
    // In demo mode, just remove from stores
    demoVoters.delete(voterId);
    demoVoterVerifications.delete(voterId);

    logger.info({ voterId }, 'Voter account deleted (demo mode)');

    res.json({
      success: true,
      message: 'Account deletion completed'
    });
  } else {
    // TODO: Implement proper account deletion for production
    res.json({
      success: true,
      message: 'Account deletion request received. Processing within 7 days as required by data protection regulations.'
    });
  }
});