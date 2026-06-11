import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { QueryResult } from 'pg';

/**
 * Unit tests for the Notification Worker
 *
 * Tests the `processNotificationJob`, `startNotificationWorker`, and
 * `stopNotificationWorker` functions by mocking:
 *   - bullmq (Queue, Worker)  — avoids Redis connections
 *   - db (pg Pool)            — avoids PostgreSQL connections
 *   - logger                  — suppresses output
 *
 * Requirements: 12.5, 22.5
 */

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock('bullmq', () => {
  const Worker = vi.fn().mockImplementation(() => ({
    on: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  }));

  return { Worker };
});

vi.mock('./logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('./db', () => ({
  db: {
    query: vi.fn(),
  },
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Build a minimal fake Job object for processNotificationJob */
function makeEmailJob(overrides: Partial<{
  id: string;
  notificationId: string;
  to: string;
  subject: string;
  body: string;
}> = {}) {
  const data = {
    type: 'email' as const,
    notificationId: overrides.notificationId ?? 'notif-001',
    to: overrides.to ?? 'user@example.com',
    subject: overrides.subject ?? 'Test Subject',
    body: overrides.body ?? 'Test body content',
  };
  return { id: overrides.id ?? 'job-email-1', name: 'email', data } as Parameters<
    typeof import('./notification-worker').processNotificationJob
  >[0];
}

function makeSmsJob(overrides: Partial<{
  id: string;
  notificationId: string;
  to: string;
  message: string;
}> = {}) {
  const data = {
    type: 'sms' as const,
    notificationId: overrides.notificationId ?? 'notif-002',
    to: overrides.to ?? '+919876543210',
    message: overrides.message ?? 'Your OTP is 123456',
  };
  return { id: overrides.id ?? 'job-sms-1', name: 'sms', data } as Parameters<
    typeof import('./notification-worker').processNotificationJob
  >[0];
}

// ── processNotificationJob tests ──────────────────────────────────────────────

describe('processNotificationJob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('email job: calls email stub and updates notifications table to sent', async () => {
    const { db } = await import('./db');
    const { processNotificationJob } = await import('./notification-worker');

    vi.mocked(db.query).mockResolvedValue({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const job = makeEmailJob({
      notificationId: 'notif-email-001',
      to: 'voter@example.com',
      subject: 'Registration Confirmed',
      body: 'Welcome to the voting system',
    });

    await processNotificationJob(job);

    // DB should be updated with status='sent'
    const updateCall = vi.mocked(db.query).mock.calls[0];
    expect(updateCall?.[0]).toContain("status='sent'");
    expect(updateCall?.[0]).toContain('sent_at=NOW()');
    expect(updateCall?.[1]).toContain('notif-email-001');
  });

  it('email job: logs the email send before updating DB', async () => {
    const { db } = await import('./db');
    const { logger } = await import('./logger');
    const { processNotificationJob } = await import('./notification-worker');

    vi.mocked(db.query).mockResolvedValue({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const job = makeEmailJob({ to: 'test@example.com', subject: 'Hello' });

    await processNotificationJob(job);

    // Logger info should have been called (stub logs the send)
    expect(logger.info).toHaveBeenCalled();
  });

  it('sms job: calls SMS stub and updates notifications table to sent', async () => {
    const { db } = await import('./db');
    const { processNotificationJob } = await import('./notification-worker');

    vi.mocked(db.query).mockResolvedValue({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const job = makeSmsJob({
      notificationId: 'notif-sms-001',
      to: '+919876543210',
      message: 'Your OTP is 654321',
    });

    await processNotificationJob(job);

    // DB should be updated with status='sent'
    const updateCall = vi.mocked(db.query).mock.calls[0];
    expect(updateCall?.[0]).toContain("status='sent'");
    expect(updateCall?.[0]).toContain('sent_at=NOW()');
    expect(updateCall?.[1]).toContain('notif-sms-001');
  });

  it('sms job: logs the SMS send', async () => {
    const { db } = await import('./db');
    const { logger } = await import('./logger');
    const { processNotificationJob } = await import('./notification-worker');

    vi.mocked(db.query).mockResolvedValue({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const job = makeSmsJob({ to: '+911234567890', message: 'Vote confirmed' });

    await processNotificationJob(job);

    expect(logger.info).toHaveBeenCalled();
  });

  it('failed email job: updates status to failed with error message', async () => {
    const { db } = await import('./db');
    const { logger } = await import('./logger');
    const { processNotificationJob } = await import('./notification-worker');

    // Inject a failing email stub via the optional _stubs parameter
    const failingEmailStub = vi.fn().mockRejectedValueOnce(new Error('SES connection timeout'));

    vi.mocked(db.query).mockResolvedValue({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const job = makeEmailJob({ notificationId: 'notif-fail-001' });

    await expect(
      processNotificationJob(job, { sendEmailStub: failingEmailStub }),
    ).rejects.toThrow('SES connection timeout');

    // DB should be updated with status='failed' and the error message
    const updateCall = vi.mocked(db.query).mock.calls[0];
    expect(updateCall?.[0]).toContain("status='failed'");
    expect(updateCall?.[1]).toContain('notif-fail-001');
    expect(updateCall?.[1]).toContain('SES connection timeout');

    // Error should be logged
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ notificationId: 'notif-fail-001' }),
      expect.any(String),
    );
  });

  it('failed sms job: updates status to failed with error message', async () => {
    const { db } = await import('./db');
    const { processNotificationJob } = await import('./notification-worker');

    const failingSmsStub = vi.fn().mockRejectedValueOnce(new Error('Twilio rate limit exceeded'));

    vi.mocked(db.query).mockResolvedValue({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const job = makeSmsJob({ notificationId: 'notif-sms-fail-001' });

    await expect(
      processNotificationJob(job, { sendSmsStub: failingSmsStub }),
    ).rejects.toThrow('Twilio rate limit exceeded');

    const updateCall = vi.mocked(db.query).mock.calls[0];
    expect(updateCall?.[0]).toContain("status='failed'");
    expect(updateCall?.[1]).toContain('notif-sms-fail-001');
    expect(updateCall?.[1]).toContain('Twilio rate limit exceeded');
  });

  it('rethrows the error so BullMQ can apply retry logic', async () => {
    const { db } = await import('./db');
    const { processNotificationJob } = await import('./notification-worker');

    const failingEmailStub = vi.fn().mockRejectedValueOnce(new Error('Transient failure'));

    vi.mocked(db.query).mockResolvedValue({ rows: [], rowCount: 1 } as unknown as QueryResult);

    const job = makeEmailJob();

    // Must re-throw so BullMQ retries the job
    await expect(
      processNotificationJob(job, { sendEmailStub: failingEmailStub }),
    ).rejects.toThrow('Transient failure');
  });

  it('continues and rethrows even when the DB update for failure itself fails', async () => {
    const { db } = await import('./db');
    const { logger } = await import('./logger');
    const { processNotificationJob } = await import('./notification-worker');

    const failingEmailStub = vi.fn().mockRejectedValueOnce(new Error('Provider error'));

    // DB update also fails
    vi.mocked(db.query).mockRejectedValueOnce(new Error('DB down'));

    const job = makeEmailJob({ notificationId: 'notif-db-fail-001' });

    // Should still throw the original error
    await expect(
      processNotificationJob(job, { sendEmailStub: failingEmailStub }),
    ).rejects.toThrow('Provider error');

    // Should log the DB failure as well
    expect(logger.error).toHaveBeenCalledTimes(2);
  });
});

// ── sendEmailStub / sendSmsStub tests ─────────────────────────────────────────

describe('sendEmailStub', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves without throwing', async () => {
    const { sendEmailStub } = await import('./notification-worker');
    await expect(sendEmailStub('a@b.com', 'Subject', 'Body')).resolves.toBeUndefined();
  });

  it('logs the send attempt', async () => {
    const { logger } = await import('./logger');
    const { sendEmailStub } = await import('./notification-worker');
    await sendEmailStub('voter@test.com', 'Test Subject', 'Test Body');
    expect(logger.info).toHaveBeenCalled();
  });
});

describe('sendSmsStub', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves without throwing', async () => {
    const { sendSmsStub } = await import('./notification-worker');
    await expect(sendSmsStub('+911234567890', 'Test message')).resolves.toBeUndefined();
  });

  it('logs the send attempt', async () => {
    const { logger } = await import('./logger');
    const { sendSmsStub } = await import('./notification-worker');
    await sendSmsStub('+911234567890', 'Your vote is confirmed');
    expect(logger.info).toHaveBeenCalled();
  });
});

// ── Worker lifecycle tests ────────────────────────────────────────────────────

describe('startNotificationWorker / stopNotificationWorker', () => {
  afterEach(async () => {
    // Always stop the worker after each test to reset internal state
    const { stopNotificationWorker } = await import('./notification-worker');
    await stopNotificationWorker();
    vi.clearAllMocks();
  });

  it('exports startNotificationWorker as a function', async () => {
    const { startNotificationWorker } = await import('./notification-worker');
    expect(typeof startNotificationWorker).toBe('function');
  });

  it('exports stopNotificationWorker as a function', async () => {
    const { stopNotificationWorker } = await import('./notification-worker');
    expect(typeof stopNotificationWorker).toBe('function');
  });

  it('creates a BullMQ Worker with the notifications queue name', async () => {
    const bullmq = await import('bullmq');
    const { startNotificationWorker, QUEUE_NAME } = await import('./notification-worker');

    startNotificationWorker();

    expect(bullmq.Worker).toHaveBeenCalledWith(
      QUEUE_NAME,
      expect.any(Function),
      expect.any(Object),
    );
    expect(QUEUE_NAME).toBe('notifications');
  });

  it('is idempotent — calling start twice does not create duplicate workers', async () => {
    const bullmq = await import('bullmq');
    const { startNotificationWorker } = await import('./notification-worker');

    startNotificationWorker();
    const callCountAfterFirst = vi.mocked(bullmq.Worker).mock.calls.length;

    startNotificationWorker(); // second call should be a no-op
    const callCountAfterSecond = vi.mocked(bullmq.Worker).mock.calls.length;

    expect(callCountAfterSecond).toBe(callCountAfterFirst);
  });

  it('logs a warning when start is called while already running', async () => {
    const { logger } = await import('./logger');
    const { startNotificationWorker } = await import('./notification-worker');

    startNotificationWorker();
    startNotificationWorker(); // second call

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('already running'),
    );
  });

  it('stops cleanly — closes the worker', async () => {
    const bullmq = await import('bullmq');
    const { startNotificationWorker, stopNotificationWorker } = await import('./notification-worker');

    const mockWorkerClose = vi.fn().mockResolvedValue(undefined);

    vi.mocked(bullmq.Worker).mockImplementationOnce(
      () => ({ on: vi.fn(), close: mockWorkerClose }) as never,
    );

    startNotificationWorker();
    await stopNotificationWorker();

    expect(mockWorkerClose).toHaveBeenCalled();
  });

  it('can be restarted after being stopped', async () => {
    const bullmq = await import('bullmq');
    const { startNotificationWorker, stopNotificationWorker } = await import('./notification-worker');

    const callsBefore = vi.mocked(bullmq.Worker).mock.calls.length;

    startNotificationWorker();
    await stopNotificationWorker();
    startNotificationWorker(); // should not throw

    const callsAfter = vi.mocked(bullmq.Worker).mock.calls.length;
    // Worker constructor called twice (once per start)
    expect(callsAfter - callsBefore).toBe(2);
  });

  it('stopNotificationWorker resolves even when worker was never started', async () => {
    const { stopNotificationWorker } = await import('./notification-worker');
    // stopNotificationWorker without ever calling start should be a no-op
    await expect(stopNotificationWorker()).resolves.toBeUndefined();
  });
});

// ── Constants tests ───────────────────────────────────────────────────────────

describe('notification worker constants', () => {
  it('QUEUE_NAME is notifications', async () => {
    const { QUEUE_NAME } = await import('./notification-worker');
    expect(QUEUE_NAME).toBe('notifications');
  });

  it('MAX_RETRIES is 3', async () => {
    const { MAX_RETRIES } = await import('./notification-worker');
    expect(MAX_RETRIES).toBe(3);
  });

  it('RETRY_DELAYS_MS are [10s, 60s, 300s]', async () => {
    const { RETRY_DELAYS_MS } = await import('./notification-worker');
    expect(RETRY_DELAYS_MS).toEqual([10_000, 60_000, 300_000]);
  });
});
