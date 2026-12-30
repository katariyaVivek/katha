import {
  ANTHROPIC_MODEL_OPTIONS,
  DEFAULT_ANTHROPIC_MODEL,
  isAnthropicModelId,
  normalizeAnthropicModel,
  supportsAnthropicEffort,
  type AnthropicModelOption,
} from './anthropic-models.ts';
import {
  AiHttpTransportError,
  MAX_TEXT_AI_RESPONSE_BYTES,
  fetchBoundedJson,
  sanitizeAiModelName,
} from './http-transport.ts';
import {
  TextAiProviderError,
  buildStoryAnalysisPrompt,
  normalizePositiveInt,
  parseAndValidateStoryAnalysisJson,
  redactApiKey,
  type TextAiProviderErrorCode,
} from './story-prompt.ts';
import type {
  AiProvider,
  AiProviderRequestOptions,
  AiStoryAnalysisRequest,
  AiStoryAnalysisResponse,
} from './types.ts';

export {
  ANTHROPIC_MODEL_OPTIONS,
  DEFAULT_ANTHROPIC_MODEL,
  isAnthropicModelId,
  normalizeAnthropicModel,
  redactApiKey,
  supportsAnthropicEffort,
  type AnthropicModelOption,
};

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_API_VERSION = '2023-06-01';
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 8192;
export const DEFAULT_ANTHROPIC_TIMEOUT_MS = 60_000;
export const TEST_KEY_MAX_TOKENS = 1024;
export const TEST_KEY_TIMEOUT_MS = 15_000;

export type AnthropicProviderErrorCode = TextAiProviderErrorCode;

export class AnthropicProviderError extends TextAiProviderError {
  constructor(
    code: AnthropicProviderErrorCode,
    message: string,
    options?: { readonly status?: number | undefined; readonly apiKey?: string | null | undefined },
  ) {
    super(code, message, { provider: 'anthropic', status: options?.status, apiKey: options?.apiKey });
    this.name = code === 'ABORTED' ? 'AbortError' : 'AnthropicProviderError';
  }
}

export interface AnthropicAiProviderOptions {
  /** Must be `true` for `suggestStoryAnalysis` to contact Anthropic. */
  readonly enabled: boolean;
  /** The reader's Anthropic API key from browser-only storage. */
  readonly apiKey: string | null;
  /** Model ID to request. Defaults to `claude-sonnet-5-6`. */
  readonly model?: string;
  /** Maximum output tokens for analysis responses. Defaults to `8192`. */
  readonly maxTokens?: number;
  /** Request timeout in milliseconds. Defaults to `60_000`. */
  readonly timeoutMs?: number;
  /** Optional display name override. */
  readonly displayName?: string;
  /** Optional `fetch` implementation for dependency injection in tests. */
  readonly fetch?: typeof globalThis.fetch;
}

export interface TestAnthropicApiKeyOptions {
  /** The reader's saved Anthropic API key. */
  readonly apiKey: string | null;
  /** Model ID to test. Defaults to `claude-sonnet-5-6`. */
  readonly model?: string;
  /** Request timeout in milliseconds. Defaults to `15_000`. */
  readonly timeoutMs?: number;
  /** Optional AbortSignal to cancel the test request. */
  readonly signal?: AbortSignal;
  /** Optional `fetch` implementation for dependency injection in tests. */
  readonly fetch?: typeof globalThis.fetch;
}

export interface TestAnthropicApiKeyResult {
  readonly ok: true;
  readonly model: string;
}

function buildAnthropicHeaders(apiKey: string): Record<string, string> {
  return {
    'x-api-key': apiKey,
    'anthropic-version': ANTHROPIC_API_VERSION,
    'anthropic-dangerous-direct-browser-access': 'true',
    'content-type': 'application/json',
  };
}

/**
 * Builds the spoiler-free system and user prompt from `AiStoryAnalysisRequest`.
 *
 * No-spoiler invariant (SEC-06): only `chapterTextUpToPosition`, `quotations`,
 * `ruleBasedCharacters`, and `ruleBasedAttributions` are serialized into the prompt.
 */
export function buildAnthropicStoryAnalysisPrompt(
  request: AiStoryAnalysisRequest,
  model: string,
): { readonly system: string; readonly user: string } {
  return buildStoryAnalysisPrompt(request, { provider: 'anthropic', model });
}

function extractAnthropicTextContent(envelope: unknown, apiKey?: string | null): {
  readonly text: string;
  readonly model: string;
  readonly stopReason: string | null;
} {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Anthropic returned an unexpected response format that Katha could not verify.',
      { apiKey },
    );
  }
  const record = envelope as Record<string, unknown>;
  const stopReason =
    typeof record.stop_reason === 'string' && record.stop_reason.trim().length > 0
      ? record.stop_reason.trim()
      : null;

  if (!Array.isArray(record.content) || record.content.length === 0) {
    if (Array.isArray(record.content) && stopReason === 'max_tokens') {
      throw new AnthropicProviderError(
        'INVALID_RESPONSE',
        'Anthropic hit the output token limit before returning text.',
        { apiKey },
      );
    }
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Anthropic returned an empty or invalid response that Katha could not verify.',
      { apiKey },
    );
  }

  const textParts: string[] = [];
  for (const block of record.content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as Record<string, unknown>).type === 'text' &&
      typeof (block as Record<string, unknown>).text === 'string'
    ) {
      textParts.push((block as Record<string, unknown>).text as string);
    }
  }

  const combined = textParts.join('').trim();
  if (combined.length === 0) {
    if (stopReason === 'max_tokens') {
      throw new AnthropicProviderError(
        'INVALID_RESPONSE',
        'Anthropic hit the output token limit before returning text.',
        { apiKey },
      );
    }
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Anthropic returned a response with no text content.',
      { apiKey },
    );
  }

  const model = sanitizeAiModelName(record.model, apiKey);

  return { text: combined, model, stopReason };
}

/**
 * Parses an Anthropic Messages API response envelope and validates the
 * structured JSON answer with `validateAiStoryAnalysisResponse`, rejecting
 * anything else.
 */
export function parseAndValidateAnthropicStoryResponse(
  envelope: unknown,
  apiKey?: string | null,
  requestedModel?: string | null,
): AiStoryAnalysisResponse {
  const { text, model: envelopeModel, stopReason } = extractAnthropicTextContent(envelope, apiKey);
  return parseAndValidateStoryAnalysisJson(text, {
    provider: 'anthropic',
    requestedModel,
    envelopeModel,
    stopReason,
    apiKey,
    createError: (code, message, key) => new AnthropicProviderError(code, message, { apiKey: key }),
  });
}

function extractAnthropicErrorType(bodyText: string): string | null {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const errObj = parsed?.error;
    if (errObj && typeof errObj === 'object' && typeof (errObj as Record<string, unknown>).type === 'string') {
      return (errObj as Record<string, unknown>).type as string;
    }
  } catch {
    // Non-JSON error body
  }
  return null;
}

function classifyHttpError(status: number, bodyText: string, apiKey: string): AnthropicProviderError {
  const errorType = extractAnthropicErrorType(bodyText);

  if (status === 401) {
    return new AnthropicProviderError(
      'BAD_KEY',
      'Anthropic rejected your API key (401). Check that the key is valid and active, then try again.',
      { status, apiKey },
    );
  }

  if (status === 403) {
    return new AnthropicProviderError(
      'BAD_KEY',
      'Anthropic denied access for this API key (403). Check your key permissions and try again.',
      { status, apiKey },
    );
  }

  if (status === 429 || errorType === 'rate_limit_error') {
    return new AnthropicProviderError(
      'RATE_LIMIT',
      'Anthropic rate limit reached (429). Wait a moment and try again.',
      { status, apiKey },
    );
  }

  if (status === 529 || errorType === 'overloaded_error' || status === 503) {
    return new AnthropicProviderError(
      'OVERLOADED',
      'Anthropic is temporarily overloaded. Wait a moment and try again.',
      { status, apiKey },
    );
  }

  return new AnthropicProviderError(
    'HTTP_ERROR',
    `Anthropic request failed (HTTP ${status}). Please try again.`,
    { status, apiKey },
  );
}

async function postAnthropicMessages(params: {
  readonly apiKey: string;
  readonly body: Record<string, unknown>;
  readonly timeoutMs: number;
  readonly maxResponseBytes?: number;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl: typeof globalThis.fetch;
}): Promise<unknown> {
  const { apiKey, body, timeoutMs, signal, fetchImpl } = params;
  const maxResponseBytes = normalizePositiveInt(
    params.maxResponseBytes,
    MAX_TEXT_AI_RESPONSE_BYTES,
    4 * 1_048_576,
  );

  try {
    const result = await fetchBoundedJson({
      url: ANTHROPIC_MESSAGES_URL,
      method: 'POST',
      headers: buildAnthropicHeaders(apiKey),
      body: JSON.stringify(body),
      timeoutMs,
      maxResponseBytes,
      signal,
      fetchImpl,
    });
    if (!result.ok) {
      throw classifyHttpError(result.status, result.bodyText, apiKey);
    }
    return result.data;
  } catch (err) {
    if (err instanceof AnthropicProviderError) {
      throw err;
    }
    if (err instanceof AiHttpTransportError) {
      if (err.code === 'TIMEOUT') {
        throw new AnthropicProviderError(
          'TIMEOUT',
          'The request to Anthropic timed out. Check your connection and try again.',
          { apiKey },
        );
      }
      if (err.code === 'ABORTED') {
        throw new AnthropicProviderError('ABORTED', 'The Anthropic request was canceled.', { apiKey });
      }
      if (err.code === 'REDIRECT_BLOCKED') {
        throw new AnthropicProviderError(
          'REDIRECT_BLOCKED',
          'Blocked a redirect from Anthropic so your API key and book text are never sent to another server.',
          { status: err.status, apiKey },
        );
      }
      if (err.code === 'RESPONSE_TOO_LARGE') {
        throw new AnthropicProviderError(
          'INVALID_RESPONSE',
          "Anthropic returned a response larger than Katha's size limit.",
          { status: err.status, apiKey },
        );
      }
      if (err.code === 'BODY_READ_ERROR') {
        throw new AnthropicProviderError(
          'INVALID_RESPONSE',
          'Could not read the response from Anthropic.',
          { status: err.status, apiKey },
        );
      }
      if (err.code === 'INVALID_JSON') {
        throw new AnthropicProviderError(
          'INVALID_RESPONSE',
          'Anthropic returned an invalid answer (response was not valid JSON).',
          { status: err.status, apiKey },
        );
      }
      throw new AnthropicProviderError(
        'OFFLINE',
        'Could not reach Anthropic because you appear to be offline or the network request failed. Check your connection and try again.',
        { apiKey },
      );
    }
    throw err;
  }
}

/**
 * Creates an Anthropic Messages API implementation of `AiProvider`.
 *
 * Only contacts `https://api.anthropic.com/v1/messages` when `enabled === true`
 * and a non-empty `apiKey` is provided.
 */
export function createAnthropicAiProvider(options: AnthropicAiProviderOptions): AiProvider {
  const model =
    typeof options.model === 'string' && options.model.trim().length > 0
      ? options.model.trim()
      : DEFAULT_ANTHROPIC_MODEL;
  const maxTokens = normalizePositiveInt(options.maxTokens, DEFAULT_ANTHROPIC_MAX_TOKENS, 16_384);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_ANTHROPIC_TIMEOUT_MS, 120_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: 'anthropic',
    displayName: options.displayName ?? 'Anthropic Claude',
    async suggestStoryAnalysis(
      request: AiStoryAnalysisRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<AiStoryAnalysisResponse> {
      const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
      if (!options.enabled) {
        throw new AnthropicProviderError(
          'AI_DISABLED',
          'AI assistance is turned off. Enable AI assistance in Settings › AI first.',
          { apiKey },
        );
      }
      if (apiKey.length === 0) {
        throw new AnthropicProviderError(
          'MISSING_API_KEY',
          'No Anthropic API key is saved. Save a key in Settings › AI first.',
        );
      }

      const { system, user } = buildAnthropicStoryAnalysisPrompt(request, model);
      const body: Record<string, unknown> = {
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: user }],
      };
      if (supportsAnthropicEffort(model)) {
        body.output_config = { effort: 'low' };
      }

      const envelope = await postAnthropicMessages({
        apiKey,
        body,
        timeoutMs,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      return parseAndValidateAnthropicStoryResponse(envelope, apiKey, model);
    },
  };
}

/**
 * Sends one tiny request to Anthropic to verify the reader's saved API key.
 * Only call this in direct response to the reader pressing "Test key".
 */
export async function testAnthropicApiKey(
  options: TestAnthropicApiKeyOptions,
): Promise<TestAnthropicApiKeyResult> {
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  if (apiKey.length === 0) {
    throw new AnthropicProviderError(
      'MISSING_API_KEY',
      'Save an Anthropic API key before testing the connection.',
    );
  }

  const model =
    typeof options.model === 'string' && options.model.trim().length > 0
      ? options.model.trim()
      : DEFAULT_ANTHROPIC_MODEL;
  const timeoutMs = normalizePositiveInt(options.timeoutMs, TEST_KEY_TIMEOUT_MS, 60_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  const body: Record<string, unknown> = {
    model,
    max_tokens: TEST_KEY_MAX_TOKENS,
    messages: [{ role: 'user', content: 'Reply with OK.' }],
  };
  if (supportsAnthropicEffort(model)) {
    body.output_config = { effort: 'low' };
  }

  const envelope = await postAnthropicMessages({
    apiKey,
    body,
    timeoutMs,
    signal: options.signal,
    fetchImpl,
  });

  const { model: responseModel } = extractAnthropicTextContent(envelope, apiKey);
  return {
    ok: true,
    model: sanitizeAiModelName(responseModel || model, apiKey),
  };
}
