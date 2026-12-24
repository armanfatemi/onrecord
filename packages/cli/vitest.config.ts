import { defineConfig } from 'vitest/config';

// Nearly every test starts the built binary and waits for it, so run them side by side.
export default defineConfig({ test: { sequence: { concurrent: true }, maxConcurrency: 8 } });
