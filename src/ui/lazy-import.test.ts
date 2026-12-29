import { describe, expect, it } from 'vitest';
import {
  APP_UPDATED_MESSAGE,
  AppUpdatedError,
  isAppUpdatedError,
  isChunkLoadError,
  lazyImport,
  redactSecret,
} from './lazy-import';

describe('lazy-import chunk-load error detection', () => {
  it('recognizes Chromium, Safari, Firefox, bundler ChunkLoadError, and CSS preload failures', () => {
    const chunkErrors: unknown[] = [
      new TypeError('Failed to fetch dynamically imported module: https://example.com/katha/assets/text-providers-abc12345.js'),
      new TypeError('Importing a module script failed.'),
      new TypeError('error loading dynamically imported module: https://example.com/katha/assets/image-providers-def67890.js'),
      new TypeError('Failed to load module script: Expected a JavaScript module script'),
      Object.assign(new Error('Loading chunk 42 failed.'), { name: 'ChunkLoadError' }),
      new Error('Loading CSS chunk styles-1234 failed'),
      new Error('Unable to preload CSS for assets/whos-who-panel-12345678.css'),
      { name: 'ChunkLoadError', message: 'chunk missing' },
      new AppUpdatedError(),
    ];

    for (const err of chunkErrors) {
      expect(isChunkLoadError(err), `Expected chunk load error: ${String(err)}`).toBe(true);
    }
  });

  it('does not misclassify ordinary runtime, network, or provider errors as chunk-load failures', () => {
    const nonChunkErrors: unknown[] = [
      null,
      undefined,
      'Failed to fetch dynamically imported module',
      42,
      {},
      new TypeError("Cannot read properties of undefined (reading 'foo')"),
      new TypeError('Failed to fetch'),
      new Error('Google Gemini rejected your API key (400).'),
      Object.assign(new Error('Aborted'), { name: 'AbortError' }),
    ];

    for (const err of nonChunkErrors) {
      expect(isChunkLoadError(err), `Expected non-chunk error: ${String(err)}`).toBe(false);
    }
  });

  it('wraps chunk-load rejections from lazyImport into AppUpdatedError preserving cause', async () => {
    const cause = new TypeError(
      'Failed to fetch dynamically imported module: https://katariyavivek.github.io/katha/assets/text-providers-DLlG9nC0.js',
    );

    let caught: unknown;
    try {
      await lazyImport(() => Promise.reject(cause));
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AppUpdatedError);
    expect(isAppUpdatedError(caught)).toBe(true);
    expect((caught as AppUpdatedError).message).toBe(APP_UPDATED_MESSAGE);
    expect((caught as AppUpdatedError).cause).toBe(cause);
  });

  it('passes through resolved modules and rethrows non-chunk errors unchanged', async () => {
    const mod = { ok: true };
    await expect(lazyImport(() => Promise.resolve(mod))).resolves.toBe(mod);

    const boom = new Error('Unexpected initialization failure');
    await expect(lazyImport(() => Promise.reject(boom))).rejects.toBe(boom);
  });

  it('redacts secret strings without needing provider modules loaded', () => {
    expect(redactSecret('Failed with key AIzaSySecret123456 in message', 'AIzaSySecret123456')).toBe(
      'Failed with key [REDACTED] in message',
    );
    expect(redactSecret('No key here', null)).toBe('No key here');
    expect(redactSecret('Blank key', '   ')).toBe('Blank key');
  });
});
