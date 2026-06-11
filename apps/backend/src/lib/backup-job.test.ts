import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Unit tests for the Database Backup Job
 *
 * Tests `processBackup`, `startBackupJob`, and `stopBackupJob` by mocking:
 *   - bullmq (Queue + Worker)  — avoids Redis connections
 *   - logger                   — suppresses output / enables assertions
 *
 * Requirements: 21.2
 */

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock('bullmq', () => {
  const Queue = vi.fn().mockImplementation(() => ({
    add: vi.fn().mockResolvedValue({}),
    close: vi.fn().mockResolvedValue(undefined),
    getRepeatableJobs: vi.fn().mockResolvedValue([]),
    removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
  }));

  const Worker = vi.fn().mockImplementation(() => ({
    on: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  }));

  return { Queue, Worker };
});

vi.mock('./logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Build a minimal fake Job object for processBackup */
function makeJob() {
  return { id: 'backup-job-1', name: 'database-backup', data: {} } as Parameters<
    typeof import('./backup-job').processBackup
  >[0];
}

// ── processBackup tests ───────────────────────────────────────────────────────

describe('processBackup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('logs that the backup was triggered', async () => {
    const { logger } = await import('./logger');
    const { processBackup } = await import('./backup-job');

    await processBackup(makeJob());

    const logCalls = vi.mocked(logger.info).mock.calls.map((c) => String(c[0]));
    const triggeredLog = logCalls.find((msg) =>
      msg.includes('triggered'),
    );
    expect(triggeredLog).toBeDefined();
  });

  it('logs the pg_dump command that would run in production (stub)', async () => {
    const { logger } = await import('./logger');
    const { processBackup } = await import('./backup-job');

    await processBackup(makeJob());

    // One of the logger.info calls should carry an object with a `command` key
    const infoCallsWithObj = vi.mocked(logger.info).mock.calls.filter(
      (c) => typeof c[0] === 'object' && c[0] !== null && 'command' in (c[0] as object),
    );
    expect(infoCallsWithObj.length).toBeGreaterThan(0);

    const commandArg = (infoCallsWithObj[0]![0] as { command: string }).command;
    expect(commandArg).toContain('pg_dump');
  });

  it('logs that the backup completed', async () => {
    const { logger } = await import('./logger');
    const { processBackup } = await import('./backup-job');

    await processBackup(makeJob());

    const logCalls = vi.mocked(logger.info).mock.calls.map((c) => String(c[0]));
    const completedLog = logCalls.find((msg) =>
      msg.includes('completed'),
    );
    expect(completedLog).toBeDefined();
  });

  it('resolves without throwing', async () => {
    const { processBackup } = await import('./backup-job');

    await expect(processBackup(makeJob())).resolves.toBeUndefined();
  });
});

// ── startBackupJob / stopBackupJob lifecycle tests ───────────────────────────

describe('startBackupJob / stopBackupJob', () => {
  afterEach(async () => {
    // Always stop the job after each test to reset internal state
    const { stopBackupJob } = await import('./backup-job');
    await stopBackupJob();
    vi.clearAllMocks();
  });

  it('creates a BullMQ Worker with the correct queue name', async () => {
    const bullmq = await import('bullmq');
    const { startBackupJob, QUEUE_NAME } = await import('./backup-job');

    await startBackupJob();

    expect(bullmq.Worker).toHaveBeenCalledWith(
      QUEUE_NAME,
      expect.any(Function),
      expect.any(Object),
    );
    expect(QUEUE_NAME).toBe('backup');
  });

  it('creates a BullMQ Queue with the correct queue name', async () => {
    const bullmq = await import('bullmq');
    const { startBackupJob, QUEUE_NAME } = await import('./backup-job');

    await startBackupJob();

    expect(bullmq.Queue).toHaveBeenCalledWith(QUEUE_NAME, expect.any(Object));
  });

  it('schedules a repeating database-backup job with 24h interval', async () => {
    const bullmq = await import('bullmq');
    const { startBackupJob, JOB_NAME, REPEAT_EVERY_MS } = await import('./backup-job');

    const mockQueueInstance = {
      add: vi.fn().mockResolvedValue({}),
      close: vi.fn().mockResolvedValue(undefined),
      getRepeatableJobs: vi.fn().mockResolvedValue([]),
      removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
    };
    vi.mocked(bullmq.Queue).mockImplementationOnce(() => mockQueueInstance as never);

    await startBackupJob();

    expect(mockQueueInstance.add).toHaveBeenCalledWith(
      JOB_NAME,
      {},
      expect.objectContaining({
        repeat: expect.objectContaining({ every: REPEAT_EVERY_MS }),
      }),
    );
    expect(JOB_NAME).toBe('database-backup');
    expect(REPEAT_EVERY_MS).toBe(86_400_000);
  });

  it('stopBackupJob closes the worker', async () => {
    const bullmq = await import('bullmq');
    const { startBackupJob, stopBackupJob } = await import('./backup-job');

    const mockWorkerClose = vi.fn().mockResolvedValue(undefined);
    vi.mocked(bullmq.Worker).mockImplementationOnce(
      () => ({ on: vi.fn(), close: mockWorkerClose }) as never,
    );
    vi.mocked(bullmq.Queue).mockImplementationOnce(
      () => ({
        add: vi.fn().mockResolvedValue({}),
        close: vi.fn().mockResolvedValue(undefined),
        getRepeatableJobs: vi.fn().mockResolvedValue([]),
        removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
      }) as never,
    );

    await startBackupJob();
    await stopBackupJob();

    expect(mockWorkerClose).toHaveBeenCalled();
  });

  it('stopBackupJob closes the queue', async () => {
    const bullmq = await import('bullmq');
    const { startBackupJob, stopBackupJob } = await import('./backup-job');

    const mockQueueClose = vi.fn().mockResolvedValue(undefined);
    vi.mocked(bullmq.Worker).mockImplementationOnce(
      () => ({ on: vi.fn(), close: vi.fn().mockResolvedValue(undefined) }) as never,
    );
    vi.mocked(bullmq.Queue).mockImplementationOnce(
      () => ({
        add: vi.fn().mockResolvedValue({}),
        close: mockQueueClose,
        getRepeatableJobs: vi.fn().mockResolvedValue([]),
        removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
      }) as never,
    );

    await startBackupJob();
    await stopBackupJob();

    expect(mockQueueClose).toHaveBeenCalled();
  });

  it('is idempotent — calling start twice does not create duplicate queues', async () => {
    const bullmq = await import('bullmq');
    const { startBackupJob } = await import('./backup-job');

    await startBackupJob();
    const callCountAfterFirst = vi.mocked(bullmq.Queue).mock.calls.length;

    await startBackupJob(); // second call — should be a no-op
    const callCountAfterSecond = vi.mocked(bullmq.Queue).mock.calls.length;

    expect(callCountAfterSecond).toBe(callCountAfterFirst);
  });

  it('can be restarted after being stopped', async () => {
    const bullmq = await import('bullmq');
    const { startBackupJob, stopBackupJob } = await import('./backup-job');

    const callsBefore = vi.mocked(bullmq.Queue).mock.calls.length;

    await startBackupJob();
    await stopBackupJob();
    await startBackupJob(); // should not throw

    const callsAfter = vi.mocked(bullmq.Queue).mock.calls.length;
    // Queue constructor should have been called exactly 2 more times
    expect(callsAfter - callsBefore).toBe(2);
  });

  it('stopBackupJob resolves even when never started', async () => {
    const { stopBackupJob } = await import('./backup-job');
    await expect(stopBackupJob()).resolves.toBeUndefined();
  });
});
