import { Queue, Worker, type Job } from 'bullmq';
import { logger } from './logger';

// ── BullMQ connection (parsed from REDIS_URL, same pattern as queue.ts) ───────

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

// ── Constants ─────────────────────────────────────────────────────────────────

export const QUEUE_NAME = 'backup';
export const JOB_NAME = 'database-backup';
export const REPEAT_EVERY_MS = 86_400_000; // 24 hours (86400s)

// ── Internals (exposed for testing / cleanup) ─────────────────────────────────

let backupJobQueue: Queue | null = null;
let backupJobWorker: Worker | null = null;

// ── Job processor ─────────────────────────────────────────────────────────────

/**
 * Processes the database backup job (stubbed).
 *
 * In production this would invoke `pg_dump` piped to an offsite store.
 * For now the processor logs the trigger and the command that would run.
 *
 * Requirements: 21.2
 */
export async function processBackup(_job: Job): Promise<void> {
  logger.info('Backup job: database backup triggered');

  // Stub: log the pg_dump command that would run in production
  const dbUrl = process.env['DATABASE_URL'] ?? 'postgres://localhost:5432/voting';
  logger.info(
    { command: `pg_dump "${dbUrl}" | gzip > backup-$(date +%Y%m%d%H%M%S).dump.gz` },
    'Backup job: pg_dump command (stub — not executed in this environment)',
  );

  logger.info('Backup job: database backup completed (stub)');
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Start the database backup job.
 *
 * Creates a BullMQ Queue + Worker pair. The queue schedules a repeating
 * `database-backup` job every 86400 seconds (24 hours). The worker processes
 * each job by calling `processBackup`.
 *
 * Safe to call multiple times — subsequent calls are no-ops if already started.
 *
 * Requirements: 21.2
 */
export async function startBackupJob(): Promise<void> {
  if (backupJobQueue !== null) {
    logger.warn('Backup job already running — skipping duplicate start');
    return;
  }

  const connection = redisConnection();

  // Create the queue
  backupJobQueue = new Queue(QUEUE_NAME, { connection });

  // Remove any stale repeating jobs before registering the new one
  // (guards against duplicate schedules across restarts)
  const existingRepeatables = await backupJobQueue.getRepeatableJobs();
  for (const job of existingRepeatables) {
    if (job.name === JOB_NAME) {
      await backupJobQueue.removeRepeatableByKey(job.key);
    }
  }

  // Schedule the repeating job
  await backupJobQueue.add(
    JOB_NAME,
    {}, // no payload needed
    {
      repeat: { every: REPEAT_EVERY_MS },
      removeOnComplete: { count: 10 },
      removeOnFail: { count: 50 },
    },
  );

  // Create the worker
  backupJobWorker = new Worker(QUEUE_NAME, processBackup, {
    connection: redisConnection(), // fresh connection for the worker
    concurrency: 1, // only one backup at a time
  });

  backupJobWorker.on('completed', (job: Job) => {
    logger.debug({ jobId: job.id }, 'Backup job completed');
  });

  backupJobWorker.on('failed', (job: Job | undefined, err: Error) => {
    logger.error({ jobId: job?.id, err }, 'Backup job failed');
  });

  backupJobWorker.on('error', (err: Error) => {
    logger.error({ err }, 'Backup job worker error');
  });

  logger.info(
    { queueName: QUEUE_NAME, repeatEveryMs: REPEAT_EVERY_MS },
    'Backup job started',
  );
}

/**
 * Stop the database backup job gracefully.
 *
 * Closes the worker (waits for the current job to finish) and then closes
 * the queue connection. Resets internal state so `startBackupJob` can be
 * called again.
 *
 * Requirements: 21.2
 */
export async function stopBackupJob(): Promise<void> {
  if (backupJobWorker) {
    await backupJobWorker.close();
    backupJobWorker = null;
  }
  if (backupJobQueue) {
    await backupJobQueue.close();
    backupJobQueue = null;
  }
  logger.info('Backup job stopped');
}
