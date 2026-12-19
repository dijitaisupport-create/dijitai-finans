import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { globals: false, include: ['test/**/*.test.ts'], fileParallelism: false, testTimeout: 30000, hookTimeout: 120000, globalSetup: ['test/global-setup.ts'], setupFiles: ['../../packages/core/test/clock-shift.ts'] },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
