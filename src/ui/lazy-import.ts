export const APP_UPDATED_MESSAGE =
  'Katha was updated while this page was open. Reload to finish updating, then try again.';

const CHUNK_LOAD_MESSAGE_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /failed to load module script/i,
  /loading (?:css )?chunk\b.*\bfailed/i,
  /unable to preload css for/i,
];

export class AppUpdatedError extends Error {
  override readonly name = 'AppUpdatedError';
  override readonly cause?: unknown;

  constructor(cause?: unknown, message: string = APP_UPDATED_MESSAGE) {
    super(message);
    this.cause = cause;
  }
}

export function isAppUpdatedError(err: unknown): err is AppUpdatedError {
  if (err instanceof AppUpdatedError) {
    return true;
  }
  return err instanceof Error && err.name === 'AppUpdatedError';
}

export function isChunkLoadError(err: unknown): boolean {
  if (isAppUpdatedError(err)) {
    return true;
  }
  if (!err || typeof err !== 'object') {
    return false;
  }
  const record = err as { readonly name?: unknown; readonly message?: unknown };
  if (typeof record.name === 'string' && record.name === 'ChunkLoadError') {
    return true;
  }
  if (typeof record.message === 'string') {
    return CHUNK_LOAD_MESSAGE_PATTERNS.some((pattern) => pattern.test(record.message as string));
  }
  return false;
}

export async function lazyImport<T>(loader: () => Promise<T>): Promise<T> {
  try {
    return await loader();
  } catch (err) {
    if (isAppUpdatedError(err)) {
      throw err;
    }
    if (isChunkLoadError(err)) {
      throw new AppUpdatedError(err);
    }
    throw err;
  }
}

export function redactSecret(text: string, secret?: string | null): string {
  const trimmed = typeof secret === 'string' ? secret.trim() : '';
  if (trimmed.length === 0) {
    return text;
  }
  return text.split(trimmed).join('[REDACTED]');
}
