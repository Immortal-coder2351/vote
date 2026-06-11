import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Default Vitest config — runs all unit tests (*.test.ts)
 * but EXCLUDES property-based test files (*.pbt.test.ts).
 * PBT suites are run via vitest.pbt.config.ts.
 */
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['**/*.pbt.test.ts', 'node_modules/**', 'dist/**'],
    globals: true,
    environment: 'node',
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
