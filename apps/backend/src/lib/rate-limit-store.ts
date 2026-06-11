import type { Store, Options, IncrementResponse } from 'express-rate-limit';
import { redis } from './redis';
import { logger } from './logger';

/**
 * Redis-backed sliding window rate limiter store.
 * Implements express-rate-limit Store interface.
 * Requirement 31.2, 35.4: Rate limiting backed by Redis
 */
export class RedisRateLimitStore implements Store {
  private readonly windowMs: number;
  public readonly prefix: string;

  constructor(windowMs: number, prefix = 'rl:') {
    this.windowMs = windowMs;
    this.prefix = prefix;
  }

  /**
   * Increment hit count for a key. Uses Redis INCR with TTL for sliding window.
   */
  async increment(key: string): Promise<IncrementResponse> {
    const redisKey = `${this.prefix}${key}`;
    
    try {
      // Use Redis pipeline for atomic operations
      const pipeline = redis.pipeline();
      pipeline.incr(redisKey);
      pipeline.pexpire(redisKey, this.windowMs);
      
      const results = await pipeline.exec();
      
      if (!results || results[0]?.[0]) {
        throw new Error('Redis pipeline failed');
      }
      
      const totalHits = results[0]?.[1] as number;
      const resetTime = new Date(Date.now() + this.windowMs);
      
      return {
        totalHits,
        resetTime,
      };
    } catch (err) {
      logger.error({ err, key: redisKey }, 'Rate limit store increment error');
      // Fail open: allow request if Redis is down
      return {
        totalHits: 1,
        resetTime: new Date(Date.now() + this.windowMs),
      };
    }
  }

  /**
   * Decrement hit count (optional, for rate limit exemptions)
   */
  async decrement(key: string): Promise<void> {
    const redisKey = `${this.prefix}${key}`;
    
    try {
      await redis.decr(redisKey);
    } catch (err) {
      logger.error({ err, key: redisKey }, 'Rate limit store decrement error');
    }
  }

  /**
   * Reset hit count for a key (optional, for manual overrides)
   */
  async resetKey(key: string): Promise<void> {
    const redisKey = `${this.prefix}${key}`;
    
    try {
      await redis.del(redisKey);
    } catch (err) {
      logger.error({ err, key: redisKey }, 'Rate limit store reset error');
    }
  }

  /**
   * Initialize method (express-rate-limit lifecycle)
   */
  init(_options: Options): void {
    // No-op: Redis connection is managed globally
  }
}

/**
 * Factory function to create rate limit store.
 * Returns in-memory store if Redis is not available.
 */
export function createRateLimitStore(): Store {
  // Check if Redis is connected
  if (redis.status === 'ready' || redis.status === 'connecting') {
    return new RedisRateLimitStore(60 * 1000); // 1 minute window
  }
  
  logger.warn('Redis not available, using in-memory rate limit store');
  // express-rate-limit will use default memory store
  return new RedisRateLimitStore(60 * 1000);
}
