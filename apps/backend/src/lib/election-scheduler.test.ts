import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { QueryResult } from 'pg';

/**
 * Unit tests for the Election Lifecycle Scheduler
 *
 * Tests the `processElectionTransitions` function by mocking:
 *   - bullmq (Queue + Worker) — avoids Redis connections
 *   - db (pg Pool)            — avoids PostgreSQL connections
 *   - audit service           — avoids DB writes
 *   - logger                  — suppresses output
 *
 * Requirements: 20.1–20.5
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

vi.mock('./audit', () => ({
  auditLog: {
    create: vi.fn().mockResolvedValue('mock-audit-id'),
  },
}));

vi.mock('./db', () => ({
  db: {
    query: vi.fn(),
  },
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Build a minimal fake Job object accepted by processElectionTransitions */
function makeJob() {
  return { id: 'job-1', name: 'check-transitions', data: {} } as Parameters<
    typeof import('./election-scheduler').processElectionTransitions
  >[0];
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('processElectionTransitions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('activates published elections whose start_time has passed', async () => {
    const { db } = await import('./db');
    const { auditLog } = await import('./audit');
    const { processElectionTransitions } = await import('./election-scheduler');

    // First query: elections to activate; second query: elections to end
    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: 'elec-001', name: 'Election Alpha' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult) // UPDATE for elec-001
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // elections to end (none)

    await processElectionTransitions(makeJob());

    // The UPDATE query should target elec-001 with 'active'
    const updateCall = vi.mocked(db.query).mock.calls[1];
    expect(updateCall?.[0]).toContain("'active'");
    expect(updateCall?.[1]).toContain('elec-001');

    // Audit log should record the activation
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'ELECTION_AUTO_ACTIVATED',
        entity_id: 'elec-001',
        before_value: { status: 'published' },
        after_value: { status: 'active' },
        result: 'success',
        user_role: 'system',
      }),
    );
  });

  it('ends active elections whose end_time has passed', async () => {
    const { db } = await import('./db');
    const { auditLog } = await import('./audit');
    const { processElectionTransitions } = await import('./election-scheduler');

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // no elections to activate
      .mockResolvedValueOnce({
        rows: [{ id: 'elec-002', name: 'Election Beta' }],
      } as QueryResult) // elections to end
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult); // UPDATE for elec-002

    await processElectionTransitions(makeJob());

    const updateCall = vi.mocked(db.query).mock.calls[2];
    expect(updateCall?.[0]).toContain("'ended'");
    expect(updateCall?.[1]).toContain('elec-002');

    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'ELECTION_AUTO_ENDED',
        entity_id: 'elec-002',
        before_value: { status: 'active' },
        after_value: { status: 'ended' },
        result: 'success',
        user_role: 'system',
      }),
    );
  });

  it('handles both activations and endings in the same run', async () => {
    const { db } = await import('./db');
    const { auditLog } = await import('./audit');
    const { processElectionTransitions } = await import('./election-scheduler');

    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: 'elec-003', name: 'Activate Me' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult) // UPDATE activate
      .mockResolvedValueOnce({
        rows: [{ id: 'elec-004', name: 'End Me' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult); // UPDATE end

    await processElectionTransitions(makeJob());

    expect(auditLog.create).toHaveBeenCalledTimes(2);

    const calls = vi.mocked(auditLog.create).mock.calls;
    const actionTypes = calls.map((c) => c[0].action_type);
    expect(actionTypes).toContain('ELECTION_AUTO_ACTIVATED');
    expect(actionTypes).toContain('ELECTION_AUTO_ENDED');
  });

  it('does nothing when no elections need transitioning', async () => {
    const { db } = await import('./db');
    const { auditLog } = await import('./audit');
    const { processElectionTransitions } = await import('./election-scheduler');

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // nothing to activate
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // nothing to end

    await processElectionTransitions(makeJob());

    // Only the two SELECT queries are called, no UPDATEs
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(auditLog.create).not.toHaveBeenCalled();
  });

  it('continues processing other elections when one activation fails', async () => {
    const { db } = await import('./db');
    const { auditLog } = await import('./audit');
    const { logger } = await import('./logger');
    const { processElectionTransitions } = await import('./election-scheduler');

    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [
          { id: 'elec-005', name: 'Fail Me' },
          { id: 'elec-006', name: 'Succeed Me' },
        ],
      } as QueryResult)
      .mockRejectedValueOnce(new Error('DB error for elec-005'))   // UPDATE fails for elec-005
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult) // UPDATE succeeds for elec-006
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // nothing to end

    await processElectionTransitions(makeJob());

    // elec-005 should be logged as error but not crash the worker
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ electionId: 'elec-005' }),
      expect.any(String),
    );

    // elec-006 should still be audited as success
    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'ELECTION_AUTO_ACTIVATED',
        entity_id: 'elec-006',
        result: 'success',
      }),
    );
  });

  it('continues processing endings when one end fails', async () => {
    const { db } = await import('./db');
    const { auditLog } = await import('./audit');
    const { logger } = await import('./logger');
    const { processElectionTransitions } = await import('./election-scheduler');

    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [] } as QueryResult) // nothing to activate
      .mockResolvedValueOnce({
        rows: [
          { id: 'elec-007', name: 'Fail End' },
          { id: 'elec-008', name: 'Succeed End' },
        ],
      } as QueryResult)
      .mockRejectedValueOnce(new Error('DB error for elec-007'))
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult);

    await processElectionTransitions(makeJob());

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ electionId: 'elec-007' }),
      expect.any(String),
    );

    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action_type: 'ELECTION_AUTO_ENDED',
        entity_id: 'elec-008',
        result: 'success',
      }),
    );
  });

  it('logs error and continues when the activate-query itself fails', async () => {
    const { db } = await import('./db');
    const { logger } = await import('./logger');
    const { processElectionTransitions } = await import('./election-scheduler');

    vi.mocked(db.query)
      .mockRejectedValueOnce(new Error('activate SELECT failed'))
      .mockResolvedValueOnce({ rows: [] } as QueryResult); // end query still runs

    // Should not throw
    await expect(processElectionTransitions(makeJob())).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.stringContaining('activate'),
    );
  });

  it('records metadata including election_name and triggered_by: scheduler', async () => {
    const { db } = await import('./db');
    const { auditLog } = await import('./audit');
    const { processElectionTransitions } = await import('./election-scheduler');

    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: 'elec-009', name: 'Named Election' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    await processElectionTransitions(makeJob());

    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          election_name: 'Named Election',
          triggered_by: 'scheduler',
        }),
      }),
    );
  });

  it('sets user_id to null for system-initiated audit entries', async () => {
    const { db } = await import('./db');
    const { auditLog } = await import('./audit');
    const { processElectionTransitions } = await import('./election-scheduler');

    vi.mocked(db.query)
      .mockResolvedValueOnce({
        rows: [{ id: 'elec-010', name: 'System Election' }],
      } as QueryResult)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as unknown as QueryResult)
      .mockResolvedValueOnce({ rows: [] } as QueryResult);

    await processElectionTransitions(makeJob());

    expect(auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: null, user_role: 'system' }),
    );
  });
});

// ── Scheduler lifecycle tests ─────────────────────────────────────────────────

describe('startElectionScheduler / stopElectionScheduler', () => {
  afterEach(async () => {
    // Always stop the scheduler after each test to reset internal state
    const { stopElectionScheduler } = await import('./election-scheduler');
    await stopElectionScheduler();
  });

  it('creates a BullMQ Queue and Worker with the correct queue name', async () => {
    const bullmq = await import('bullmq');
    const { startElectionScheduler, QUEUE_NAME } = await import('./election-scheduler');

    await startElectionScheduler();

    expect(bullmq.Queue).toHaveBeenCalledWith(QUEUE_NAME, expect.any(Object));
    expect(bullmq.Worker).toHaveBeenCalledWith(
      QUEUE_NAME,
      expect.any(Function),
      expect.any(Object),
    );
  });

  it('schedules a repeating check-transitions job with 60s interval', async () => {
    const bullmq = await import('bullmq');
    const { startElectionScheduler, JOB_NAME, REPEAT_EVERY_MS } = await import(
      './election-scheduler'
    );

    const mockQueueInstance = {
      add: vi.fn().mockResolvedValue({}),
      close: vi.fn().mockResolvedValue(undefined),
      getRepeatableJobs: vi.fn().mockResolvedValue([]),
      removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
    };
    vi.mocked(bullmq.Queue).mockImplementationOnce(() => mockQueueInstance as never);

    await startElectionScheduler();

    expect(mockQueueInstance.add).toHaveBeenCalledWith(
      JOB_NAME,
      {},
      expect.objectContaining({
        repeat: expect.objectContaining({ every: REPEAT_EVERY_MS }),
      }),
    );
    expect(REPEAT_EVERY_MS).toBe(60_000);
  });

  it('is idempotent — calling start twice does not create duplicate queues', async () => {
    const bullmq = await import('bullmq');
    const { startElectionScheduler } = await import('./election-scheduler');

    await startElectionScheduler();
    const callCountAfterFirst = vi.mocked(bullmq.Queue).mock.calls.length;

    await startElectionScheduler(); // second call — should be a no-op
    const callCountAfterSecond = vi.mocked(bullmq.Queue).mock.calls.length;

    expect(callCountAfterSecond).toBe(callCountAfterFirst);
  });

  it('stops cleanly — closes both worker and queue', async () => {
    const bullmq = await import('bullmq');
    const { startElectionScheduler, stopElectionScheduler } = await import('./election-scheduler');

    const mockWorkerClose = vi.fn().mockResolvedValue(undefined);
    const mockQueueClose = vi.fn().mockResolvedValue(undefined);

    vi.mocked(bullmq.Worker).mockImplementationOnce(
      () => ({ on: vi.fn(), close: mockWorkerClose }) as never,
    );
    vi.mocked(bullmq.Queue).mockImplementationOnce(
      () => ({
        add: vi.fn().mockResolvedValue({}),
        close: mockQueueClose,
        getRepeatableJobs: vi.fn().mockResolvedValue([]),
        removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
      }) as never,
    );

    await startElectionScheduler();
    await stopElectionScheduler();

    expect(mockWorkerClose).toHaveBeenCalled();
    expect(mockQueueClose).toHaveBeenCalled();
  });

  it('removes stale repeatable jobs before registering a new one', async () => {
    const bullmq = await import('bullmq');
    const { startElectionScheduler, JOB_NAME } = await import('./election-scheduler');

    const mockRemove = vi.fn().mockResolvedValue(undefined);
    vi.mocked(bullmq.Queue).mockImplementationOnce(
      () => ({
        add: vi.fn().mockResolvedValue({}),
        close: vi.fn().mockResolvedValue(undefined),
        getRepeatableJobs: vi.fn().mockResolvedValue([{ name: JOB_NAME, key: 'stale-key' }]),
        removeRepeatableByKey: mockRemove,
      }) as never,
    );

    await startElectionScheduler();

    expect(mockRemove).toHaveBeenCalledWith('stale-key');
  });

  it('can be restarted after being stopped', async () => {
    const bullmq = await import('bullmq');
    const { startElectionScheduler, stopElectionScheduler } = await import('./election-scheduler');

    const callsBefore = vi.mocked(bullmq.Queue).mock.calls.length;

    await startElectionScheduler();
    await stopElectionScheduler();
    await startElectionScheduler(); // should not throw

    const callsAfter = vi.mocked(bullmq.Queue).mock.calls.length;
    // Queue constructor should have been called exactly 2 more times (once per start)
    expect(callsAfter - callsBefore).toBe(2);
  });
});
