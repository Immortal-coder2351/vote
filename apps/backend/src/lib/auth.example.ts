/**
 * Example usage of JWT authentication middleware
 * 
 * This file demonstrates how to use the auth module in Express routes.
 * Not meant to be imported - for documentation purposes only.
 */

import express from 'express';
import { generateJWT, validateJWT, requireRole, invalidateJWT } from './auth';
import { errorHandler } from './errors';

const app = express();
app.use(express.json());

// ============================================================================
// AUTHENTICATION ENDPOINTS
// ============================================================================

/**
 * Login endpoint - generates JWT token
 * POST /api/auth/login
 */
app.post('/api/auth/login', async (req, res, next) => {
  try {
    // Verify credentials (implementation not shown)
    const { email, password } = req.body;
    
    // Assume we validated credentials and got user data
    const user = { id: 'voter-123', role: 'voter' as const, verified: true };
    
    // Generate JWT token
    const token = generateJWT({
      userId: user.id,
      role: user.role,
      verificationComplete: user.verified,
    });
    
    res.json({
      access_token: token,
      token_type: 'Bearer',
      expires_in: 3600,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Admin login endpoint
 * POST /api/auth/admin/login
 */
app.post('/api/auth/admin/login', async (req, res, next) => {
  try {
    // Verify admin credentials
    const { email, password } = req.body;
    
    const admin = { id: 'admin-456', role: 'admin' as const };
    
    const token = generateJWT({
      userId: admin.id,
      role: admin.role,
    });
    
    res.json({
      access_token: token,
      token_type: 'Bearer',
      expires_in: 3600,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Logout endpoint - invalidates JWT token
 * POST /api/auth/logout
 * Requires: Authentication (validateJWT)
 */
app.post('/api/auth/logout', validateJWT, async (req, res, next) => {
  try {
    const user = req.user!;
    
    // Calculate token expiration
    const exp = Math.floor(Date.now() / 1000) + 3600;
    
    // Add token to blacklist
    await invalidateJWT(user.jti, exp);
    
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// VOTER ENDPOINTS
// ============================================================================

/**
 * Get voter profile
 * GET /api/voter/profile
 * Requires: Authentication + Voter role
 */
app.get('/api/voter/profile', 
  validateJWT, 
  requireRole('voter'), 
  async (req, res, next) => {
    try {
      const voterId = req.user!.id;
      
      // Fetch voter profile from database
      res.json({
        id: voterId,
        // ... profile data
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Get eligible elections
 * GET /api/voter/elections
 * Requires: Authentication + Voter role
 */
app.get('/api/voter/elections',
  validateJWT,
  requireRole('voter'),
  async (req, res, next) => {
    try {
      const voterId = req.user!.id;
      
      // Fetch eligible elections for voter
      res.json({
        elections: [
          // ... election data
        ],
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Cast vote
 * POST /api/voter/vote
 * Requires: Authentication + Voter role
 */
app.post('/api/voter/vote',
  validateJWT,
  requireRole('voter'),
  async (req, res, next) => {
    try {
      const voterId = req.user!.id;
      const { electionId, candidateId } = req.body;
      
      // Verify eligibility and cast vote
      res.json({
        success: true,
        receipt_id: 'uuid',
        message: 'Your vote has been cast successfully',
      });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// ADMIN ENDPOINTS
// ============================================================================

/**
 * Admin dashboard statistics
 * GET /api/admin/dashboard/stats
 * Requires: Authentication + Admin role
 */
app.get('/api/admin/dashboard/stats',
  validateJWT,
  requireRole('admin'),
  async (req, res, next) => {
    try {
      // Fetch dashboard statistics
      res.json({
        total_voters: 1250000,
        active_elections: 3,
        votes_last_24h: 45231,
        pending_registrations: 184,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Create election
 * POST /api/admin/election
 * Requires: Authentication + Admin role
 */
app.post('/api/admin/election',
  validateJWT,
  requireRole('admin'),
  async (req, res, next) => {
    try {
      const adminId = req.user!.id;
      const electionData = req.body;
      
      // Create election
      res.status(201).json({
        id: 'uuid',
        status: 'draft',
        created_by: adminId,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Approve voter registration
 * POST /api/admin/voters/:id/approve
 * Requires: Authentication + Admin role
 */
app.post('/api/admin/voters/:id/approve',
  validateJWT,
  requireRole('admin'),
  async (req, res, next) => {
    try {
      const voterId = req.params.id;
      
      // Approve voter registration
      res.json({
        voter_id: voterId,
        registration_status: 'approved',
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Publish election results
 * POST /api/admin/results/:electionId/publish
 * Requires: Authentication + Admin role
 */
app.post('/api/admin/results/:electionId/publish',
  validateJWT,
  requireRole('admin'),
  async (req, res, next) => {
    try {
      const electionId = req.params.electionId;
      
      // Publish results
      res.json({
        election_id: electionId,
        result_status: 'published',
      });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// MULTI-ROLE ENDPOINTS
// ============================================================================

/**
 * View election results (after publication)
 * GET /api/results/:electionId
 * Requires: Authentication (both voters and admins can view)
 */
app.get('/api/results/:electionId',
  validateJWT,
  requireRole('voter', 'admin'),
  async (req, res, next) => {
    try {
      const electionId = req.params.electionId;
      
      // Fetch and return published results
      res.json({
        election_id: electionId,
        result_status: 'published',
        candidates: [
          // ... results data
        ],
      });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// ERROR HANDLER (must be last)
// ============================================================================

app.use(errorHandler);

// Export for testing or mounting in main app
export { app };
