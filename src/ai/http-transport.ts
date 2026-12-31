// Shared bounded JSON HTTP transport, API-key redaction, and model-string
// sanitization for all browser-direct and Node-compatible AI providers.
// Pure, erasable TypeScript so Node 22 can import it directly without a build step.

import { MAX_TEXT_AI_MODEL_LENGTH } from './text-provider-catalog.ts';

/** Maximum accepted response body size (1 MiB) for text AI, Anthropic, and key-test responses. */
export const MAX_TEXT_AI_RESPONSE_BYTES = 1_048_576;

/** Maximum accepted response body size (16 MiB) for base64 image generation JSON envelopes. */
export const MAX_IMAGE_AI_RESPONSE_BYTES = 16 * 1_048_576;

const KEY_TOKEN_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]+/g,
  /sk-or-[A-Za-z0-9_-]+/g,
  /sk-[A-Za-z0-9_-]{8,}/g,
  /AIza[A-Za-z0-9_-]{10,}/g,
  /gsk_[A-Za-z0-9_-]{8,}/g,
  /xai-[A-Za-z0-9_-]{8,}/g,
  /tgp_v1_[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._-]{8,}/gi,
];

// Matches ASCII C0 controls, DEL, and C1 controls.
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * Removes any occurrence of the reader's API key (or known provider key token shapes)
 * from text before it can appear in errors, UI announcements, or logs.
 */
export function redactApiKey(text: string, apiKey?: string | null): string {
  let sanitized = text;
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (trimmedKey.length > 0) {
    sanitized = sanitized.split(trimmedKey).join('[REDACTED]');
  }
  for (const pattern of KEY_TOKEN_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }
  return sanitized;
}

/**
 * Sanitizes a server-returned or fallback model identifier before it can be
 * returned to callers or rendered in UI status banners:
 * - strips ASCII/Unicode control characters,
 * - redacts any embedded API key or known key token shape,
 * - trims surrounding whitespace, and
 * - clamps the length to `MAX_TEXT_AI_MODEL_LENGTH` (160 characters).
 */
export function sanitizeAiModelName(rawModel: unknown, apiKey?: string | null): string {
  if (typeof rawModel !== 'string') {
    return '';
  }
  const withoutControlChars = rawModel.replace(CONTROL_CHAR_PATTERN, '');
  const redacted = redactApiKey(withoutControlChars, apiKey).trim();
  if (redacted.length <= MAX_TEXT_AI_MODEL_LENGTH) {
    return redacted;
  }
  return redacted.slice(0, MAX_TEXT_AI_MODEL_LENGTH);
}

export type AiHttpTransportErrorCode =
  | 'ABORTED'
  | 'TIMEOUT'
  | 'REDIRECT_BLOCKED'
  | 'OFFLINE'
  | 'RESPONSE_TOO_LARGE'
  | 'BODY_READ_ERROR'
  | 'INVALID_JSON';

export class AiHttpTransportError extends Error {
  readonly code: AiHttpTransportErrorCode;
  readonly status?: number;

  constructor(
    code: AiHttpTransportErrorCode,
    options?: { readonly status?: number | undefined },
  ) {
    super(code);
    this.name = code === 'ABORTED' ? 'AbortError' : 'AiHttpTransportError';
    this.code = code;
    if (options?.status !== undefined) {
      this.status = options.status;
    }
  }
}

export interface FetchBoundedJsonOptions {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Record<string, string>;
  readonly body?: string | FormData | undefined;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl: typeof globalThis.fetch;
}

export type FetchBoundedJsonResult =
  | { readonly ok: true; readonly status: number; readonly data: unknown }
  | { readonly ok: false; readonly status: number; readonly bodyText: string };

async function readBoundedResponseText(
  response: Response,
  maxResponseBytes: number,
  abortSignal: AbortSignal,
  isTimedOut: () => boolean,
  isExternalAborted: () => boolean,
): Promise<string> {
  if (abortSignal.aborted) {
    void response.body?.cancel?.().catch(() => {});
    throw new AiHttpTransportError(isTimedOut() ? 'TIMEOUT' : 'ABORTED');
  }

  let onAbortCleanup: (() => void) | undefined;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const abortPromise = new Promise<never>((_, reject) => {
    const onAbort = (): void => {
      if (activeReader) {
        void activeReader.cancel().catch(() => {});
      } else {
        void response.body?.cancel?.().catch(() => {});
      }
      reject(new AiHttpTransportError(isTimedOut() ? 'TIMEOUT' : 'ABORTED'));
    };
    if (abortSignal.aborted) {
      onAbort();
      return;
    }
    abortSignal.addEventListener('abort', onAbort, { once: true });
    onAbortCleanup = () => {
      abortSignal.removeEventListener('abort', onAbort);
    };
  });

  const readPromise = (async (): Promise<string> => {
    const body = response.body;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      activeReader = reader;
      const decoder = new TextDecoder();
      let totalBytes = 0;
      let text = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (value === undefined) {
            continue;
          }
          const chunk =
            value instanceof Uint8Array
              ? value
              : typeof value === 'string'
                ? new TextEncoder().encode(value)
                : new Uint8Array(value);
          totalBytes += chunk.byteLength;
          if (totalBytes > maxResponseBytes) {
            await reader.cancel().catch(() => {});
            throw new AiHttpTransportError('RESPONSE_TOO_LARGE', { status: response.status });
          }
          text += decoder.decode(chunk, { stream: true });
        }
        text += decoder.decode();
        return text;
      } finally {
        activeReader = null;
        try {
          reader.releaseLock();
        } catch {
          // Ignore if the reader lock was already released.
        }
      }
    }

    const responseText = await response.text();
    const responseBytes = new TextEncoder().encode(responseText).byteLength;
    if (responseBytes > maxResponseBytes) {
      throw new AiHttpTransportError('RESPONSE_TOO_LARGE', { status: response.status });
    }
    return responseText;
  })();

  // Prevent unhandled rejections if the losing branch settles after Promise.race.
  readPromise.catch(() => {});
  abortPromise.catch(() => {});

  try {
    return await Promise.race([readPromise, abortPromise]);
  } catch (err) {
    if (err instanceof AiHttpTransportError) {
      throw err;
    }
    if (isTimedOut()) {
      throw new AiHttpTransportError('TIMEOUT');
    }
    if (isExternalAborted() || (err instanceof Error && err.name === 'AbortError')) {
      throw new AiHttpTransportError('ABORTED');
    }
    throw new AiHttpTransportError('BODY_READ_ERROR', { status: response.status });
  } finally {
    onAbortCleanup?.();
  }
}

/**
 * Shared bounded JSON HTTP transport for AI providers.
 *
 * Enforces:
 * - `credentials: 'omit'` and `referrerPolicy: 'no-referrer'` so same-origin
 *   or custom endpoints never receive browser cookies or `Referer` headers;
 * - `redirect: 'error'` plus defense-in-depth checks on status, `opaqueredirect`,
 *   `response.redirected`, and response origin;
 * - one `AbortController` timeout timer and external `AbortSignal` listener kept
 *   active across both headers and body reads and cleaned up in one outer `finally`;
 * - upfront `Content-Length` rejection plus streaming `getReader()` byte-cap
 *   enforcement (with `response.text()` fallback for mocks without `response.body`).
 */
export async function fetchBoundedJson(
  options: FetchBoundedJsonOptions,
): Promise<FetchBoundedJsonResult> {
  const { url, method, headers, body, timeoutMs, maxResponseBytes, signal, fetchImpl } = options;
  const expectedOrigin = new URL(url).origin;

  if (signal?.aborted) {
    throw new AiHttpTransportError('ABORTED');
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = (): void => {
    controller.abort();
  };

  if (signal) {
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let response: Response;
    try {
      const init: RequestInit = {
        method,
        headers,
        signal: controller.signal,
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        ...(body !== undefined ? { body } : {}),
      };
      response = await fetchImpl(url, init);
    } catch (err) {
      if (timedOut) {
        throw new AiHttpTransportError('TIMEOUT');
      }
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw new AiHttpTransportError('ABORTED');
      }
      if (err instanceof Error && /redirect/i.test(err.message)) {
        throw new AiHttpTransportError('REDIRECT_BLOCKED');
      }
      throw new AiHttpTransportError('OFFLINE');
    }

    // Defense-in-depth redirect check: never accept redirected responses or cross-origin response URLs.
    const isRedirectStatus = response.status >= 300 && response.status < 400;
    let responseOriginMismatch = false;
    if (typeof response.url === 'string' && response.url.length > 0) {
      try {
        responseOriginMismatch = new URL(response.url).origin !== expectedOrigin;
      } catch {
        responseOriginMismatch = true;
      }
    }
    if (
      isRedirectStatus ||
      response.type === 'opaqueredirect' ||
      response.redirected === true ||
      responseOriginMismatch
    ) {
      void response.body?.cancel?.().catch(() => {});
      throw new AiHttpTransportError('REDIRECT_BLOCKED', { status: response.status });
    }

    const contentLengthHeader =
      typeof response.headers?.get === 'function' ? response.headers.get('content-length') : null;
    if (contentLengthHeader !== null) {
      const declaredBytes = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxResponseBytes) {
        void response.body?.cancel?.().catch(() => {});
        throw new AiHttpTransportError('RESPONSE_TOO_LARGE', { status: response.status });
      }
    }

    const responseText = await readBoundedResponseText(
      response,
      maxResponseBytes,
      controller.signal,
      () => timedOut,
      () => Boolean(signal?.aborted),
    );

    if (!response.ok) {
      return { ok: false, status: response.status, bodyText: responseText };
    }

    try {
      return { ok: true, status: response.status, data: JSON.parse(responseText) as unknown };
    } catch {
      throw new AiHttpTransportError('INVALID_JSON', { status: response.status });
    }
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
