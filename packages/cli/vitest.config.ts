import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Nearly every test starts the built binary and waits for it, so run them side
// by side. A test's time includes waiting for a free core, hence the timeout.
export default defineConfig({
  test: { sequence: { concurrent: true }, maxConcurrency: Math.min(8, Math.max(2, availableParallelism())), testTimeout: 30_000 },
});
