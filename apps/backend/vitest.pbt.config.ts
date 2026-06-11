import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Vitest config dedicated to property-based test suites (fast-check).
 * Only includes **\/*.pbt.test.ts files as required by Task 1.
 * Requirements: 28.1–28.5
 */
export default defineConfig({
  test: {
    include: ['**/*.pbt.test.ts'],
    exclude: ['node_modules/**', 'dist/**'],
    globals: true,
    environment: 'node',
    // PBT suites can be slow — give each test file a generous timeout
    testTimeout: 60_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      exclude: ['node_modules', 'dist'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@voting/shared': path.resolve(__dirname, '../../packages/shared/src'),
    },
  },
});
