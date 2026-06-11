import Redis from 'ioredis';
import { logger } from './logger';
import { DEMO_MODE } from './demo-store';

// ── Demo mode: use mock Redis client ─────────────────────────────────────────

const mockRedis = {
  status: 'ready',
  incr: () => Promise.resolve(1),
  decr: () => Promise.resolve(0),
  del: () => Promise.resolve(1),
  get: () => Promise.resolve(null),
  set: () => Promise.resolve('OK'),
  setex: () => Promise.resolve('OK'),
  expire: () => Promise.resolve(1),
  ttl: () => Promise.resolve(-1),
  exists: () => Promise.resolve(0),
  pexpire: () => Promise.resolve(1),
  pipeline: () => ({
    incr: () => mockRedis.pipeline(),
    pexpire: () => mockRedis.pipeline(),
    exec: () => Promise.resolve([[null, 1], [null, 1]]),
  }),
  on: () => mockRedis,
} as unknown as Redis;

export const redis = DEMO_MODE 
  ? mockRedis
  : new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      lazyConnect: true,
      retryStrategy: (times) => {
        // Only retry up to 3 times, then give up for 30s before trying again
        if (times > 3) return 30_000;
        return Math.min(times * 500, 2000);
      },
    });

if (!DEMO_MODE) {
  let _redisErrorLogged = false;

  redis.on('error', (err) => {
    // Only log the first error to avoid log spam when Redis is unavailable
    if (!_redisErrorLogged) {
      logger.warn({ code: (err as NodeJS.ErrnoException).code }, 'Redis unavailable — caching and rate limiting will use in-memory fallback');
      _redisErrorLogged = true;
    }
  });

  redis.on('connect', () => {
    _redisErrorLogged = false;
    logger.info('Redis connected');
  });

  redis.on('reconnecting', () => {
    // suppress reconnect log spam
  });
}
