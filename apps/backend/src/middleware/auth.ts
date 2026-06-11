import type { Request, Response, NextFunction } from 'express';
import { validateJWT, type JWTPayload } from '../lib/jwt';
import { auditLog } from '../lib/audit';
import { logger } from '../lib/logger';

/**
 * Extended Express Request with authenticated user context
 */
export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    role: 'voter' | 'admin';
    jti: string;
    verificationComplete?: boolean;
  };
}

/**
 * JWT authentication middleware.
 * 
 * Validates JWT from Authorization header:
 * 1. Extract Bearer token
 * 2. Verify RS256 signature
 * 3. Check expiration
 * 4. Check jti blacklist
 * 
 * If validation succeeds, attaches decoded payload to req.user
 * If validation fails, returns 401 Unauthorized
 * 
 * Requirements: 5.3, 5.4
 */
export async function validateJWTMiddleware(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    logger.warn({ path: req.path }, 'Missing or invalid Authorization header');
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing or invalid Authorization header',
    });
    return;
  }

  const token = authHeader.substring(7); // Remove 'Bearer ' prefix

  const payload = await validateJWT(token);

  if (!payload) {
    logger.warn({ path: req.path }, 'JWT validation failed');
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Invalid or expired token',
    });
    return;
  }

  // Attach user context to request
  const userObj: {
    id: string;
    role: 'voter' | 'admin';
    jti: string;
    verificationComplete?: boolean;
  } = {
    id: payload.sub,
    role: payload.role,
    jti: payload.jti,
  };

  if (payload.verification_complete !== undefined) {
    userObj.verificationComplete = payload.verification_complete;
  }

  req.user = userObj;

  logger.debug(
    {
      user_id: req.user?.id,
      role: req.user?.role,
      path: req.path,
    },
    'Request authenticated',
  );

  next();
}

/**
 * Role-based authorization middleware factory.
 * 
 * Creates middleware that:
 * 1. Validates JWT role claim matches required role
 * 2. Logs authorization attempt to audit trail
 * 3. Returns 403 Forbidden if role doesn't match
 * 
 * Usage:
 *   router.get('/admin/dashboard', requireRole('admin'), dashboardHandler);
 *   router.post('/votes/cast', requireRole('voter'), castVoteHandler);
 * 
 * Requirements: 10.3, 11.4
 */
export function requireRole(role: 'voter' | 'admin') {
  return async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    if (!req.user) {
      // This should never happen if validateJWTMiddleware is used first
      logger.error({ path: req.path }, 'requireRole called without user context');
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Authentication required',
      });
      return;
    }

    const hasRequiredRole = req.user.role === role;

    // Log authorization attempt to audit trail (Requirement 10.3)
    try {
      await auditLog.create({
        user_id: req.user.id,
        user_role: req.user.role,
        action_type: 'authorization_check',
        entity_type: 'route',
        entity_id: req.path,
        ip_address: req.ip ?? req.socket.remoteAddress ?? null,
        user_agent: req.headers['user-agent'] ?? null,
        result: hasRequiredRole ? 'success' : 'blocked',
        metadata: {
          required_role: role,
          actual_role: req.user.role,
          method: req.method,
        },
      });
    } catch (error) {
      // Log audit failure but don't block the request
      logger.error({ error }, 'Failed to log authorization attempt to audit trail');
    }

    if (!hasRequiredRole) {
      logger.warn(
        {
          user_id: req.user.id,
          actual_role: req.user.role,
          required_role: role,
          path: req.path,
        },
        'Authorization failed: insufficient role',
      );

      res.status(403).json({
        error: 'Forbidden',
        message: `Access denied. Required role: ${role}`,
      });
      return;
    }

    logger.debug(
      {
        user_id: req.user.id,
        role: req.user.role,
        path: req.path,
      },
      'Authorization successful',
    );

    next();
  };
}
