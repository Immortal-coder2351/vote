import { Queue, Worker, type Job } from 'bullmq';
import { db } from './db';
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

export const QUEUE_NAME = 'election-lifecycle';
export const JOB_NAME = 'check-transitions';
export const REPEAT_EVERY_MS = 60_000; // 1 minute

// ── Internals (exposed for testing / cleanup) ─────────────────────────────────

let lifecycleQueue: Queue | null = null;
let lifecycleWorker: Worker | null = null;

// ── Job processor ─────────────────────────────────────────────────────────────

/**
 * Finds elections that need a status transition based on current time and
 * performs the DB update + audit log for each one.
 *
 * Two transitions are handled:
 *   published → active  : when start_time <= NOW()
 *   active    → ended   : when end_time   <= NOW()
 *
 * Requirements: 20.1–20.5
 */
export async function processElectionTransitions(_job: Job): Promise<void> {
  logger.info('Election scheduler: checking for lifecycle transitions');

  // ── 1. Activate published elections whose start_time has passed ─────────────
  let toActivate: Array<{ id: string; name: string }> = [];
  try {
    const result = await db.query<{ id: string; name: string }>(
      `SELECT id, name
       FROM elections
       WHERE status = 'published'
         AND start_time <= NOW()`,
    );
    toActivate = result.rows;
  } catch (err) {
    logger.error({ err }, 'Election scheduler: failed to query elections to activate');
    // Do not rethrow — let the ended-elections block still run
  }

  for (const election of toActivate) {
    try {
      await db.query(
        `UPDATE elections SET status = 'active', updated_at = NOW() WHERE id = $1`,
        [election.id],
      );

      await auditLog.create({
        user_id: null,
        user_role: 'system',
        action_type: 'ELECTION_AUTO_ACTIVATED',
        entity_type: 'election',
        entity_id: election.id,
        before_value: { status: 'published' },
        after_value: { status: 'active' },
        result: 'success',
        metadata: { election_name: election.name, triggered_by: 'scheduler' },
      });

      logger.info(
        { electionId: election.id, electionName: election.name },
        'Election scheduler: election activated',
      );
    } catch (err) {
      // Log but continue — one failure should not prevent other transitions
      logger.error(
        { err, electionId: election.id },
        'Election scheduler: failed to activate election',
      );
    }
  }

  // ── 2. End active elections whose end_time has passed ───────────────────────
  let toEnd: Array<{ id: string; name: string }> = [];
  try {
    const result = await db.query<{ id: string; name: string }>(
      `SELECT id, name
       FROM elections
       WHERE status = 'active'
         AND end_time <= NOW()`,
    );
    toEnd = result.rows;
  } catch (err) {
    logger.error({ err }, 'Election scheduler: failed to query elections to end');
  }

  for (const election of toEnd) {
    try {
      await db.query(
        `UPDATE elections SET status = 'ended', updated_at = NOW() WHERE id = $1`,
        [election.id],
      );

      await auditLog.create({
        user_id: null,
        user_role: 'system',
        action_type: 'ELECTION_AUTO_ENDED',
        entity_type: 'election',
        entity_id: election.id,
        before_value: { status: 'active' },
        after_value: { status: 'ended' },
        result: 'success',
        metadata: { election_name: election.name, triggered_by: 'scheduler' },
      });

      logger.info(
        { electionId: election.id, electionName: election.name },
        'Election scheduler: election ended',
      );
    } catch (err) {
      logger.error(
        { err, electionId: election.id },
        'Election scheduler: failed to end election',
      );
    }
  }

  logger.info(
    { activated: toActivate.length, ended: toEnd.length },
    'Election scheduler: transition check complete',
  );
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Start the election lifecycle scheduler.
 *
 * Creates a BullMQ Queue + Worker pair. The queue schedules a repeating
 * `check-transitions` job every 60 seconds. The worker processes each job
 * by calling `processElectionTransitions`.
 *
 * Safe to call multiple times — subsequent calls are no-ops if already started.
 *
 * Requirements: 20.1–20.5
 */
export async function startElectionScheduler(): Promise<void> {
  if (DEMO_MODE) {
    logger.info('⚠️  DEMO_MODE: Election scheduler disabled (Redis not required)');
    return;
  }

  if (lifecycleQueue !== null) {
    logger.warn('Election scheduler already running — skipping duplicate start');
    return;
  }

  const connection = redisConnection();

  // Create the queue
  lifecycleQueue = new Queue(QUEUE_NAME, { connection });

  // Remove any stale repeating jobs before registering the new one
  // (guards against duplicate schedules across restarts)
  const existingRepeatables = await lifecycleQueue.getRepeatableJobs();
  for (const job of existingRepeatables) {
    if (job.name === JOB_NAME) {
      await lifecycleQueue.removeRepeatableByKey(job.key);
    }
  }

  // Schedule the repeating job
  await lifecycleQueue.add(
    JOB_NAME,
    {}, // no payload needed
    {
      repeat: { every: REPEAT_EVERY_MS },
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 100 },
    },
  );

  // Create the worker
  lifecycleWorker = new Worker(QUEUE_NAME, processElectionTransitions, {
    connection: redisConnection(), // fresh connection for the worker
    concurrency: 1, // only one transition check at a time
  });

  lifecycleWorker.on('completed', (job: Job) => {
    logger.debug({ jobId: job.id }, 'Election scheduler job completed');
  });

  lifecycleWorker.on('failed', (job: Job | undefined, err: Error) => {
    logger.error({ jobId: job?.id, err }, 'Election scheduler job failed');
  });

  lifecycleWorker.on('error', (err: Error) => {
    logger.error({ err }, 'Election scheduler worker error');
  });

  logger.info(
    { queueName: QUEUE_NAME, repeatEveryMs: REPEAT_EVERY_MS },
    'Election scheduler started',
  );
}

/**
 * Stop the election lifecycle scheduler gracefully.
 *
 * Closes the worker (waits for the current job to finish) and then closes
 * the queue connection. Resets internal state so `startElectionScheduler`
 * can be called again.
 *
 * Requirements: 20.1–20.5
 */
export async function stopElectionScheduler(): Promise<void> {
  if (lifecycleWorker) {
    await lifecycleWorker.close();
    lifecycleWorker = null;
  }
  if (lifecycleQueue) {
    await lifecycleQueue.close();
    lifecycleQueue = null;
  }
  logger.info('Election scheduler stopped');
}
