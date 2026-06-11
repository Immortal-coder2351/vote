import { Pool } from 'pg';
import { logger } from './logger';
import { DEMO_MODE } from './demo-store';
import { demoQuery, demoClient } from './db-demo';

// ── Demo mode: use in-memory storage instead of PostgreSQL ───────────────────

function makeDemoPool() {
  return {
    query: demoQuery,
    connect: () => Promise.resolve(demoClient()),
    on: (_event: string, _cb: unknown) => {},
    end: () => Promise.resolve(),
  };
}

// ── Real PostgreSQL pools ─────────────────────────────────────────────────────

function makeRealPool(connectionString?: string) {
  const pool = new Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  pool.on('error', (err) => {
    logger.error({ err: { code: (err as NodeJS.ErrnoException).code, message: err.message } }, 'DB pool error');
  });
  return pool;
}

// ── Exports ───────────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const db: any = DEMO_MODE
  ? makeDemoPool()
  : makeRealPool(process.env['DATABASE_URL']);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const dbReplica: any = DEMO_MODE
  ? makeDemoPool()
  : makeRealPool(process.env['DATABASE_REPLICA_URL'] ?? process.env['DATABASE_URL']);
