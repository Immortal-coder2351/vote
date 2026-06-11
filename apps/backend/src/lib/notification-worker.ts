import { Worker, type Job } from 'bullmq';
import { db } from './db';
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

export const QUEUE_NAME = 'notifications';

/**
 * Exponential backoff delays for retry attempts (in milliseconds).
 * Attempt 1: 10s, Attempt 2: 60s, Attempt 3: 300s
 *
 * Requirements: 12.5, 22.5
 */
export const RETRY_DELAYS_MS = [10_000, 60_000, 300_000];
export const MAX_RETRIES = 3;

// ── Job payload types ─────────────────────────────────────────────────────────

export interface EmailJobData {
  type: 'email';
  notificationId: string;
  to: string;
  subject: string;
  body: string;
}

export interface SmsJobData {
  type: 'sms';
  notificationId: string;
  to: string;
  message: string;
}

export type NotificationJobData = EmailJobData | SmsJobData;

// ── Internals ─────────────────────────────────────────────────────────────────

let notificationWorker: Worker | null = null;

// ── Stub integrations ─────────────────────────────────────────────────────────

/**
 * Stub for SES/SendGrid email dispatch.
 * In production this would call the real email provider SDK.
 *
 * Requirements: 12.5
 */
export async function sendEmailStub(to: string, subject: string, body: string): Promise<void> {
  logger.info({ to, subject }, '[NotificationWorker] Sending email to ' + to);
  // Stub: log and return success — replace with real SES/SendGrid call in production
  logger.info({ to, subject, bodyLength: body.length }, 'Notification worker: email sent (stub)');
}

/**
 * Stub for Twilio/SNS SMS dispatch.
 * In production this would call the real SMS provider SDK.
 *
 * Requirements: 12.5, 22.5
 */
export async function sendSmsStub(to: string, message: string): Promise<void> {
  logger.info({ to }, '[NotificationWorker] Sending SMS to ' + to);
  // Stub: log and return success — replace with real Twilio/SNS call in production
  logger.info({ to, messageLength: message.length }, 'Notification worker: SMS sent (stub)');
}

// ── DB helpers ────────────────────────────────────────────────────────────────

async function markNotificationSent(notificationId: string): Promise<void> {
  await db.query(
    `UPDATE notifications SET status='sent', sent_at=NOW(), updated_at=NOW() WHERE id=$1`,
    [notificationId],
  );
}

async function markNotificationFailed(notificationId: string, errorMessage: string): Promise<void> {
  await db.query(
    `UPDATE notifications SET status='failed', error=$2, updated_at=NOW() WHERE id=$1`,
    [notificationId, errorMessage],
  );
}

// ── Job processor ─────────────────────────────────────────────────────────────

/**
 * Processes a single notification job (email or sms).
 *
 * On success: updates notifications.status = 'sent', sent_at = NOW()
 * On failure: updates notifications.status = 'failed', error = message;
 *             re-throws the original error so BullMQ applies exponential backoff retries.
 *
 * Requirements: 12.5, 22.5
 */
export async function processNotificationJob(
  job: Job<NotificationJobData>,
  _stubs?: {
    sendEmailStub?: (to: string, subject: string, body: string) => Promise<void>;
    sendSmsStub?: (to: string, message: string) => Promise<void>;
  },
): Promise<void> {
  const { data } = job;

  logger.info(
    { jobId: job.id, type: data.type, notificationId: data.notificationId },
    'Notification worker: processing job',
  );

  // Allow test injection; fall back to module-level stubs
  const emailFn = _stubs?.sendEmailStub ?? sendEmailStub;
  const smsFn = _stubs?.sendSmsStub ?? sendSmsStub;

  let originalError: unknown;

  try {
    if (data.type === 'email') {
      await emailFn(data.to, data.subject, data.body);
    } else if (data.type === 'sms') {
      await smsFn(data.to, data.message);
    } else {
      throw new Error(`Unknown notification type: ${(data as NotificationJobData).type}`);
    }

    await markNotificationSent(data.notificationId);

    logger.info(
      { jobId: job.id, type: data.type, notificationId: data.notificationId },
      'Notification worker: job completed successfully',
    );
  } catch (err) {
    // Capture original error before any secondary operations that might throw
    originalError = err;
    const errorMessage = err instanceof Error ? err.message : String(err);

    logger.error(
      { jobId: job.id, type: data.type, notificationId: data.notificationId, err },
      'Notification worker: job failed',
    );

    // Update status to failed in DB (best-effort; never suppress the original throw)
    try {
      await markNotificationFailed(data.notificationId, errorMessage);
    } catch (dbErr) {
      logger.error(
        { jobId: job.id, notificationId: data.notificationId, err: dbErr },
        'Notification worker: failed to update notification status to failed',
      );
    }

    // Re-throw the original error so BullMQ handles retry with exponential backoff
    throw originalError;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Start the notification worker.
 *
 * Creates a BullMQ Worker that processes jobs from the `notifications` queue.
 * Jobs are retried up to 3 times with exponential backoff delays: [10s, 60s, 300s].
 *
 * Safe to call multiple times — subsequent calls are no-ops if already started.
 *
 * Requirements: 12.5, 22.5
 */
export function startNotificationWorker(): void {
  if (DEMO_MODE) {
    logger.info('⚠️  DEMO_MODE: Notification worker disabled (Redis not required)');
    return;
  }

  if (notificationWorker !== null) {
    logger.warn('Notification worker already running — skipping duplicate start');
    return;
  }

  notificationWorker = new Worker<NotificationJobData>(
    QUEUE_NAME,
    async (job: Job<NotificationJobData>) => {
      await processNotificationJob(job);
    },
    {
      connection: redisConnection(),
      concurrency: 5,
    },
  );

  notificationWorker.on('completed', (job: Job) => {
    logger.debug({ jobId: job.id }, 'Notification worker: job completed');
  });

  notificationWorker.on('failed', (job: Job | undefined, err: Error) => {
    logger.error({ jobId: job?.id, err }, 'Notification worker: job failed');
  });

  notificationWorker.on('error', (err: Error) => {
    logger.error({ err }, 'Notification worker: worker error');
  });

  logger.info({ queueName: QUEUE_NAME }, 'Notification worker started');
}

/**
 * Stop the notification worker gracefully.
 *
 * Closes the worker (waits for any in-progress job to finish) and resets
 * internal state so `startNotificationWorker` can be called again.
 *
 * Requirements: 12.5, 22.5
 */
export async function stopNotificationWorker(): Promise<void> {
  if (notificationWorker) {
    await notificationWorker.close();
    notificationWorker = null;
  }
  logger.info('Notification worker stopped');
}
