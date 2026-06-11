import { Queue, Worker, type Job } from 'bullmq';
import { auditLog } from './audit';
import { logger } from './logger';
import { DEMO_MODE } from './demo-store';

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

export const QUEUE_NAME = 'db-backup';
export const JOB_NAME = 'db-backup';
export const REPEAT_EVERY_MS = 86_400_000; // 24 hours

// ── Internals (exposed for testing / cleanup) ─────────────────────────────────

let backupQueue: Queue | null = null;
let backupWorker: Worker | null = null;

// ── Job processor ─────────────────────────────────────────────────────────────

/**
 * Performs a database backup (stubbed).
 *
 * In production this would run `pg_dump` piped to an S3 bucket.
 * For now the backup is stubbed with log messages.
 *
 * On success: writes a DB_BACKUP_COMPLETED audit log entry.
 * On failure: logs the error.
 *
 * Requirements: 33.1–33.5
 */
export async function processBackupJob(_job: Job): Promise<void> {
  logger.info('[BackupWorker] Starting DB backup...');

  try {
    // ── Stub: in production run `pg_dump | aws s3 cp - s3://bucket/backup.dump` ──
    logger.info('[BackupWorker] DB backup completed (stub)');

    await auditLog.create({
      user_id: null,
      user_role: 'system',
      action_type: 'DB_BACKUP_COMPLETED',
      entity_type: null,
      entity_id: null,
      result: 'success',
      metadata: { triggered_by: 'backup-worker', timestamp: new Date().toISOString() },
    });
  } catch (err) {
    logger.error({ err }, '[BackupWorker] DB backup failed');
    throw err;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Start the DB backup worker.
 *
 * Creates a BullMQ Queue + Worker pair. The queue schedules a repeating
 * `db-backup` job every 86400 seconds (24 hours). The worker processes
 * each job by calling `processBackupJob`.
 *
 * Safe to call multiple times — subsequent calls are no-ops if already started.
 *
 * Requirements: 33.1–33.5
 */
export async function startBackupWorker(): Promise<void> {
  if (DEMO_MODE) {
    logger.info('⚠️  DEMO_MODE: Backup worker disabled (Redis not required)');
    return;
  }

  if (backupQueue !== null) {
    logger.warn('Backup worker already running — skipping duplicate start');
    return;
  }

  const connection = redisConnection();

  // Create the queue
  backupQueue = new Queue(QUEUE_NAME, { connection });

  // Remove any stale repeating jobs before registering the new one
  // (guards against duplicate schedules across restarts)
  const existingRepeatables = await backupQueue.getRepeatableJobs();
  for (const job of existingRepeatables) {
    if (job.name === JOB_NAME) {
      await backupQueue.removeRepeatableByKey(job.key);
    }
  }

  // Schedule the repeating job
  await backupQueue.add(
    JOB_NAME,
    {}, // no payload needed
    {
      repeat: { every: REPEAT_EVERY_MS },
      removeOnComplete: { count: 10 },
      removeOnFail: { count: 50 },
    },
  );

  // Create the worker
  backupWorker = new Worker(QUEUE_NAME, processBackupJob, {
    connection: redisConnection(), // fresh connection for the worker
    concurrency: 1, // only one backup at a time
  });

  backupWorker.on('completed', (job: Job) => {
    logger.debug({ jobId: job.id }, 'Backup worker job completed');
  });

  backupWorker.on('failed', (job: Job | undefined, err: Error) => {
    logger.error({ jobId: job?.id, err }, 'Backup worker job failed');
  });

  backupWorker.on('error', (err: Error) => {
    logger.error({ err }, 'Backup worker error');
  });

  logger.info(
    { queueName: QUEUE_NAME, repeatEveryMs: REPEAT_EVERY_MS },
    'Backup worker started',
  );
}

/**
 * Stop the DB backup worker gracefully.
 *
 * Closes the worker (waits for the current job to finish) and then closes
 * the queue connection. Resets internal state so `startBackupWorker`
 * can be called again.
 *
 * Requirements: 33.1–33.5
 */
export async function stopBackupWorker(): Promise<void> {
  if (backupWorker) {
    await backupWorker.close();
    backupWorker = null;
  }
  if (backupQueue) {
    await backupQueue.close();
    backupQueue = null;
  }
  logger.info('Backup worker stopped');
}
