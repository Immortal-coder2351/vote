import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { redis } from './redis';
import { logger } from './logger';

/**
 * JWT payload structure
 * Requirements: 5.1, 5.3
 */
export interface JWTPayload {
  sub: string; // user_id (voter or admin)
  jti: string; // unique token identifier for blacklist support
  role: 'voter' | 'admin';
  iat: number; // issued at timestamp
  exp: number; // expiration timestamp
  verification_complete?: boolean; // for voters: all 4 levels complete
}

/**
 * Stub KMS implementation for local development.
 * In production, this would integrate with AWS KMS or Azure Key Vault.
 * 
 * For local dev: Reads RS256 key pair from filesystem (node:crypto generated keys)
 * Requirements: 3.2 task specification
 */
class KeyManagementStub {
  private privateKey: string | null = null;
  private publicKey: string | null = null;

  /**
   * Load private key for JWT signing.
   * In production: fetch from KMS with proper IAM/RBAC
   * For dev: read from filesystem path specified in env
   */
  getPrivateKey(): string {
    if (this.privateKey) {
      return this.privateKey;
    }

    const keyPath = process.env['JWT_PRIVATE_KEY_PATH'];
    if (!keyPath) {
      throw new Error('JWT_PRIVATE_KEY_PATH not configured');
    }

    try {
      this.privateKey = readFileSync(keyPath, 'utf-8');
      logger.info({ keyPath }, 'Loaded JWT private key');
      return this.privateKey;
    } catch (error) {
      logger.error({ error, keyPath }, 'Failed to load JWT private key');
      throw new Error('Failed to load JWT private key');
    }
  }

  /**
   * Load public key for JWT verification.
   * In production: fetch from KMS or public key endpoint
   * For dev: read from filesystem path specified in env
   */
  getPublicKey(): string {
    if (this.publicKey) {
      return this.publicKey;
    }

    const keyPath = process.env['JWT_PUBLIC_KEY_PATH'];
    if (!keyPath) {
      throw new Error('JWT_PUBLIC_KEY_PATH not configured');
    }

    try {
      this.publicKey = readFileSync(keyPath, 'utf-8');
      logger.info({ keyPath }, 'Loaded JWT public key');
      return this.publicKey;
    } catch (error) {
      logger.error({ error, keyPath }, 'Failed to load JWT public key');
      throw new Error('Failed to load JWT public key');
    }
  }
}

const kms = new KeyManagementStub();

/**
 * Generate a JWT with RS256 signature.
 * Sets exp = iat + 3600 seconds as per requirement 5.2.
 * 
 * @param payload - User data to encode in JWT (sub, role, verification_complete)
 * @returns Signed JWT string
 * 
 * Requirements: 5.1, 5.2, 10.3
 */
export function generateJWT(payload: {
  sub: string;
  role: 'voter' | 'admin';
  verification_complete?: boolean;
}): string {
  const jti = randomUUID();
  const iat = Math.floor(Date.now() / 1000);
  const expirySeconds = parseInt(process.env['JWT_EXPIRY_SECONDS'] ?? '3600', 10);
  const exp = iat + expirySeconds;

  const fullPayload: JWTPayload = {
    sub: payload.sub,
    jti,
    role: payload.role,
    iat,
    exp,
    ...(payload.verification_complete !== undefined && {
      verification_complete: payload.verification_complete,
    }),
  };

  const privateKey = kms.getPrivateKey();

  const token = jwt.sign(fullPayload, privateKey, {
    algorithm: 'RS256',
    header: {
      alg: 'RS256',
      typ: 'JWT',
    },
  });

  logger.debug(
    {
      sub: payload.sub,
      role: payload.role,
      jti,
      exp: new Date(exp * 1000).toISOString(),
    },
    'JWT generated',
  );

  return token;
}

/**
 * Validate JWT token.
 * Performs:
 * 1. RS256 signature verification against public key
 * 2. Expiration check (exp claim)
 * 3. Blacklist check (jti against Redis)
 * 
 * @param token - JWT string to validate
 * @returns Decoded JWT payload if valid, null if invalid
 * 
 * Requirements: 5.3, 5.4, 5.5
 */
export async function validateJWT(token: string): Promise<JWTPayload | null> {
  try {
    const publicKey = kms.getPublicKey();

    // Verify signature and decode payload
    const decoded = jwt.verify(token, publicKey, {
      algorithms: ['RS256'],
    }) as JWTPayload;

    // Check expiration (jwt.verify already does this, but explicit check for clarity)
    const now = Math.floor(Date.now() / 1000);
    if (decoded.exp <= now) {
      logger.warn({ jti: decoded.jti, exp: decoded.exp }, 'JWT expired');
      return null;
    }

    // Check jti against Redis blacklist (for logout support)
    const isBlacklisted = await redis.exists(`jwt:blacklist:${decoded.jti}`);
    if (isBlacklisted) {
      logger.warn({ jti: decoded.jti }, 'JWT blacklisted (logged out)');
      return null;
    }

    logger.debug(
      {
        sub: decoded.sub,
        role: decoded.role,
        jti: decoded.jti,
      },
      'JWT validated successfully',
    );

    return decoded;
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      logger.warn({ error: error.message }, 'JWT validation failed');
    } else {
      logger.error({ error }, 'Unexpected error during JWT validation');
    }
    return null;
  }
}

/**
 * Blacklist a JWT token (for logout).
 * Adds jti to Redis blacklist with TTL matching token expiration.
 * 
 * @param jti - JWT ID to blacklist
 * @param exp - Expiration timestamp (to set appropriate TTL)
 * 
 * Requirements: 5.5
 */
export async function blacklistJWT(jti: string, exp: number): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.max(0, exp - now);

  if (ttl > 0) {
    await redis.setex(`jwt:blacklist:${jti}`, ttl, '1');
    logger.info({ jti, ttl }, 'JWT blacklisted');
  } else {
    // Token already expired, no need to blacklist
    logger.debug({ jti }, 'JWT already expired, skipping blacklist');
  }
}
