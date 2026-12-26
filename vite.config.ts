import { defineConfig } from 'vitest/config';
import { kathaPrecachePlugin } from './src/pwa/precache-plugin.js';

function resolveBasePath(mode: string): string {
  const envBase = process.env.VITE_BASE?.trim();
  if (envBase) {
    return envBase.endsWith('/') ? envBase : `${envBase}/`;
  }
  return mode === 'pages' ? '/katha/' : './';
}

export default defineConfig(({ mode }) => ({
  base: resolveBasePath(mode),
  plugins: [kathaPrecachePlugin()],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['./src/test-setup.ts'],
  },
}));
