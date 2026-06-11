import type { Request, Response, NextFunction } from 'express';
import { ApiError } from './errors';
import { logger } from './logger';
import { validateJWT as validateJWTFromModule, type JWTPayload } from './jwt';

/**
 * JWT Authentication Middleware
 * Uses JWT validation from lib/jwt.ts
 * Implements Requirements 5.3, 5.4, 11.4
 */

export interface AuthenticatedUser {
  id: string;
  role: 'voter' | 'admin';
  verification_complete?: boolean;
}

/**
 * Express middleware: Validate JWT from Authorization header.
 * Attaches decoded payload to req.user for downstream handlers.
 * Requirement 5.3: Validate JWT on every request
 */
export async function validateJWT(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw ApiError.unauthorized('Missing or invalid Authorization header', 'MISSING_TOKEN');
    }

    const token = authHeader.substring(7);
    const payload = await validateJWTFromModule(token);

    if (!payload) {
      throw ApiError.unauthorized('Invalid token', 'INVALID_TOKEN');
    }

    // Attach user info to request
    (req as Request & { user: AuthenticatedUser }).user = {
      id: payload.sub,
      role: payload.role as 'voter' | 'admin',
      verification_complete: payload.verification_complete,
    };

    next();
  } catch (error) {
    if (error instanceof ApiError) {
      next(error);
    } else {
      logger.error({ error }, 'JWT validation error');
      next(ApiError.unauthorized('Token validation failed', 'INVALID_TOKEN'));
    }
  }
}

/**
 * Express middleware: Require specific role.
 * Must be used after validateJWT middleware.
 * Requirement 5.4: Role-based access control
 */
export function requireRole(role: 'voter' | 'admin'): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = (req as Request & { user?: AuthenticatedUser }).user;

    if (!user) {
      next(ApiError.unauthorized('Authentication required', 'MISSING_AUTH'));
      return;
    }

    if (user.role !== role) {
      next(ApiError.forbidden(`Requires ${role} role`, 'INSUFFICIENT_PERMISSIONS'));
      return;
    }

    next();
  };
}

// Augment Express Request type
declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}
