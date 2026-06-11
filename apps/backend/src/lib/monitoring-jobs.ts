import { Queue, Worker, type Job } from 'bullmq';
import { db } from './db';
import { logger } from './logger';
import { DEMO_MODE } from './demo-store';

// ── BullMQ connection (parsed from REDIS_URL, same pattern as election-scheduler.ts) ──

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

export const MONITORING_QUEUE_NAME = 'monitoring-jobs';

export const JOB_AUTH_FAILURE = 'monitor-auth-failure-rate';
export const JOB_RESPONSE_TIME = 'monitor-api-response-time';
export const JOB_SYSTEM_HEALTH = 'monitor-db-health';

/** Auth failure rate monitor runs every 60 seconds */
export const AUTH_FAILURE_REPEAT_MS = 60_000;
/** Response time and health monitors run every 300 seconds */
export const HEALTH_REPEAT_MS = 300_000;

/** Alert threshold: if > 20% of recent auth attempts failed, raise a security alert */
export const AUTH_FAILURE_THRESHOLD = 0.2;
/** Alert threshold: if average response time exceeds 1000ms, raise a performance alert */
export const RESPONSE_TIME_THRESHOLD_MS = 1_000;

// ── Internals (exposed for testing / cleanup) ─────────────────────────────────

let monitoringQueue: Queue | null = null;
let monitoringWorker: Worker | null = null;

// ── Job processors ────────────────────────────────────────────────────────────

/**
 * Auth failure rate monitor.
 *
 * Queries audit_logs for failed login/OTP attempts in the last 300 seconds.
 * If the failure count exceeds 20% of all recent auth events, logs a security alert.
 *
 * Requirements: 35.1
 */
export async function processAuthFailureRate(_job: Job): Promise<void> {
  logger.info('Monitoring: checking auth failure rate');

  try {
    const result = await db.query<{ failed_count: string }>(
      `SELECT COUNT(*) AS failed_count
       FROM audit_logs
       WHERE action_type IN ('login_failed', 'AADHAAR_OTP_FAILED')
         AND created_at >= NOW() - INTERVAL '300 seconds'`,
    );

    const failedCount = parseInt(result.rows[0]?.failed_count ?? '0', 10);

    // Derive total auth events in the same window (success + failure)
    const totalResult = await db.query<{ total_count: string }>(
      `SELECT COUNT(*) AS total_count
       FROM audit_logs
       WHERE action_type IN ('login_success', 'login_failed', 'AADHAAR_OTP_VERIFIED', 'AADHAAR_OTP_FAILED')
         AND created_at >= NOW() - INTERVAL '300 seconds'`,
    );

    const totalCount = parseInt(totalResult.rows[0]?.total_count ?? '0', 10);
    const failureRate = totalCount > 0 ? failedCount / totalCount : 0;

    if (failureRate > AUTH_FAILURE_THRESHOLD) {
      logger.warn(
        { failedCount, totalCount, failureRate },
        'SECURITY ALERT: Auth failure rate exceeds 20% threshold',
      );
    } else {
      logger.info(
        { failedCount, totalCount, failureRate },
        'Monitoring: auth failure rate within normal range',
      );
    }
  } catch (err) {
    logger.error({ err }, 'Monitoring: failed to check auth failure rate');
  }
}

/**
 * API response time monitor (stub).
 *
 * In production this would query an APM system (Datadog, New Relic, etc.).
 * Currently logs a warning with a fixed simulated value for local development.
 * If average response time > 1000ms, logs a performance alert.
 *
 * Requirements: 35.2
 */
export async function processApiResponseTime(_job: Job): Promise<void> {
  logger.info('Monitoring: checking API response time');

  // Stub: simulate a fixed average response time for local development.
  // Replace with a real APM query in production.
  const simulatedAvgMs = 250;

  if (simulatedAvgMs > RESPONSE_TIME_THRESHOLD_MS) {
    logger.warn(
      { avgResponseTimeMs: simulatedAvgMs, thresholdMs: RESPONSE_TIME_THRESHOLD_MS },
      'PERFORMANCE ALERT: Average API response time exceeds 1000ms threshold',
    );
  } else {
    logger.info(
      { avgResponseTimeMs: simulatedAvgMs },
      'Monitoring: API response time within normal range (stub)',
    );
  }
}

/**
 * Disk/DB health monitor.
 *
 * Checks DB connectivity with a lightweight `SELECT 1`.
 * If the query fails, logs a critical alert.
 *
 * Requirements: 35.3
 */
export async function processDbHealth(_job: Job): Promise<void> {
  logger.info('Monitoring: checking DB health');

  try {
    await db.query('SELECT 1');
    logger.info('Monitoring: DB health check passed');
  } catch (err) {
    logger.error({ err }, 'CRITICAL ALERT: DB health check failed — database may be unreachable');
  }
}

// ── Dispatcher ────────────────────────────────────────────────────────────────

/**
 * Single worker processor that dispatches to the correct handler based on job name.
 *
 * Requirements: 35.1–35.3
 */
export async function processMonitoringJob(job: Job): Promise<void> {
  switch (job.name) {
    case JOB_AUTH_FAILURE:
      return processAuthFailureRate(job);
    case JOB_RESPONSE_TIME:
      return processApiResponseTime(job);
    case JOB_SYSTEM_HEALTH:
      return processDbHealth(job);
    default:
      logger.warn({ jobName: job.name }, 'Monitoring: unknown job name — skipping');
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Start the system monitoring scheduler.
 *
 * Creates a BullMQ Queue + Worker pair. Three repeating jobs are registered:
 *   1. Auth failure rate check — every 60 seconds
 *   2. API response time check — every 300 seconds
 *   3. DB/disk health check    — every 300 seconds
 *
 * Safe to call multiple times — subsequent calls are no-ops if already started.
 *
 * Requirements: 35.1–35.3
 */
export async function startMonitoringJobs(): Promise<void> {
  if (DEMO_MODE) {
    logger.info('⚠️  DEMO_MODE: Monitoring jobs disabled (Redis not required)');
    return;
  }

  if (monitoringQueue !== null) {
    logger.warn('Monitoring jobs already running — skipping duplicate start');
    return;
  }

  const connection = redisConnection();

  // Create the queue
  monitoringQueue = new Queue(MONITORING_QUEUE_NAME, { connection });

  // Remove stale repeating jobs before registering new ones
  const existingRepeatables = await monitoringQueue.getRepeatableJobs();
  for (const job of existingRepeatables) {
    if (
      job.name === JOB_AUTH_FAILURE ||
      job.name === JOB_RESPONSE_TIME ||
      job.name === JOB_SYSTEM_HEALTH
    ) {
      await monitoringQueue.removeRepeatableByKey(job.key);
    }
  }

  // ── 1. Auth failure rate — every 60s ─────────────────────────────────────
  await monitoringQueue.add(
    JOB_AUTH_FAILURE,
    {},
    {
      repeat: { every: AUTH_FAILURE_REPEAT_MS },
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 100 },
    },
  );

  // ── 2. API response time — every 300s ────────────────────────────────────
  await monitoringQueue.add(
    JOB_RESPONSE_TIME,
    {},
    {
      repeat: { every: HEALTH_REPEAT_MS },
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 100 },
    },
  );

  // ── 3. DB/disk health — every 300s ───────────────────────────────────────
  await monitoringQueue.add(
    JOB_SYSTEM_HEALTH,
    {},
    {
      repeat: { every: HEALTH_REPEAT_MS },
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 100 },
    },
  );

  // Create the worker
  monitoringWorker = new Worker(MONITORING_QUEUE_NAME, processMonitoringJob, {
    connection: redisConnection(),
    concurrency: 3,
  });

  monitoringWorker.on('completed', (job: Job) => {
    logger.debug({ jobId: job.id, jobName: job.name }, 'Monitoring job completed');
  });

  monitoringWorker.on('failed', (job: Job | undefined, err: Error) => {
    logger.error({ jobId: job?.id, jobName: job?.name, err }, 'Monitoring job failed');
  });

  monitoringWorker.on('error', (err: Error) => {
    logger.error({ err }, 'Monitoring worker error');
  });

  logger.info(
    { queueName: MONITORING_QUEUE_NAME },
    'Monitoring jobs started (auth-failure@60s, response-time@300s, db-health@300s)',
  );
}

/**
 * Stop the system monitoring scheduler gracefully.
 *
 * Closes the worker (waits for the current job to finish) and then closes
 * the queue connection. Resets internal state so `startMonitoringJobs` can
 * be called again.
 *
 * Requirements: 35.1–35.3
 */
export async function stopMonitoringJobs(): Promise<void> {
  if (monitoringWorker) {
    await monitoringWorker.close();
    monitoringWorker = null;
  }
  if (monitoringQueue) {
    await monitoringQueue.close();
    monitoringQueue = null;
  }
  logger.info('Monitoring jobs stopped');
}
