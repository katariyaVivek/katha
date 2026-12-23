import { defineConfig } from 'vitest/config';
import { kathaPrecachePlugin } from './src/pwa/precache-plugin.js';

export default defineConfig({
  base: './',
  plugins: [kathaPrecachePlugin()],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['./src/test-setup.ts'],
  },
});
