import { Queue, Worker } from 'bullmq';
import { DEMO_MODE } from './demo-store';

/**
 * BullMQ bundles its own ioredis instance, so we pass a plain
 * ConnectionOptions object instead of a shared Redis instance
 * to avoid TypeScript type conflicts between the two ioredis versions.
 */
function redisConnection(): { host: string; port: number; password?: string } {
  const url = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
  try {
    const parsed = new URL(url);
    const conn: { host: string; port: number; password?: string } = {
      host: parsed.hostname || 'localhost',
      port: parseInt(parsed.port || '6379', 10),
    };
    if (parsed.password) conn.password = parsed.password;
    return conn;
  } catch {
    return { host: 'localhost', port: 6379 };
  }
}

// ── Mock Queue for DEMO_MODE ──────────────────────────────────────────────────

const mockQueue = {
  add: () => Promise.resolve({ id: 'mock-job-id' }),
  close: () => Promise.resolve(),
  getRepeatableJobs: () => Promise.resolve([]),
  removeRepeatableByKey: () => Promise.resolve(true),
} as unknown as Queue;

const connection = DEMO_MODE ? undefined : redisConnection();

// ── Queues ────────────────────────────────────────────────────────────────────
export const notificationQueue = DEMO_MODE ? mockQueue : new Queue('notifications', { connection });
export const electionSchedulerQueue = DEMO_MODE ? mockQueue : new Queue('election-scheduler', { connection });
export const analyticsQueue = DEMO_MODE ? mockQueue : new Queue('analytics', { connection });
export const backupQueue = DEMO_MODE ? mockQueue : new Queue('backup', { connection });
export const securityMonitorQueue = DEMO_MODE ? mockQueue : new Queue('security-monitor', { connection });

// Factory helper so individual service modules can create named queues
export function createQueue(name: string): Queue {
  if (DEMO_MODE) return mockQueue;
  return new Queue(name, { connection: redisConnection() });
}

// Factory helper for workers
export function createWorker(
  name: string,
  processor: ConstructorParameters<typeof Worker>[1],
): Worker {
  if (DEMO_MODE) {
    throw new Error('Workers should not be created in DEMO_MODE');
  }
  return new Worker(name, processor, { connection: redisConnection() });
}
