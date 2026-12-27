import {
  ANTHROPIC_MODEL_OPTIONS,
  DEFAULT_ANTHROPIC_MODEL,
  isAnthropicModelId,
  normalizeAnthropicModel,
  supportsAnthropicEffort,
  type AnthropicModelOption,
} from './anthropic-models.ts';
import { validateAiStoryAnalysisResponse } from './fixture-provider.ts';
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
  supportsAnthropicEffort,
  type AnthropicModelOption,
};

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_API_VERSION = '2023-06-01';
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 8192;
export const DEFAULT_ANTHROPIC_TIMEOUT_MS = 60_000;
export const TEST_KEY_MAX_TOKENS = 1024;
export const TEST_KEY_TIMEOUT_MS = 15_000;

export type AnthropicProviderErrorCode =
  | 'AI_DISABLED'
  | 'MISSING_API_KEY'
  | 'BAD_KEY'
  | 'RATE_LIMIT'
  | 'OVERLOADED'
  | 'OFFLINE'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'ABORTED'
  | 'HTTP_ERROR';

const ANTHROPIC_KEY_PATTERN = /sk-ant-[A-Za-z0-9_-]+/g;

/**
 * Removes any occurrence of the reader's API key (or Anthropic key token shape)
 * from text before it can appear in errors, UI announcements, or logs.
 */
export function redactApiKey(text: string, apiKey?: string | null): string {
  let sanitized = text;
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (trimmedKey.length > 0) {
    sanitized = sanitized.split(trimmedKey).join('[REDACTED]');
  }
  sanitized = sanitized.replace(ANTHROPIC_KEY_PATTERN, '[REDACTED]');
  return sanitized;
}

export class AnthropicProviderError extends Error {
  readonly code: AnthropicProviderErrorCode;
  readonly status?: number;

  constructor(
    code: AnthropicProviderErrorCode,
    message: string,
    options?: { readonly status?: number | undefined; readonly apiKey?: string | null | undefined },
  ) {
    super(redactApiKey(message, options?.apiKey));
    this.name = code === 'ABORTED' ? 'AbortError' : 'AnthropicProviderError';
    this.code = code;
    if (options?.status !== undefined) {
      this.status = options.status;
    }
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

function normalizePositiveInt(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(value), max);
}

function buildAnthropicHeaders(apiKey: string): Record<string, string> {
  return {
    'x-api-key': apiKey,
    'anthropic-version': ANTHROPIC_API_VERSION,
    'anthropic-dangerous-direct-browser-access': 'true',
    'content-type': 'application/json',
  };
}

const MAX_PROMPT_CHARACTERS = 60;
const MAX_PROMPT_ALIASES_PER_CHARACTER = 5;

function isLockedHighConfidenceAttribution(
  attr: AiStoryAnalysisRequest['ruleBasedAttributions'][number] | undefined,
): boolean {
  if (!attr) {
    return false;
  }
  const speakerLocked = attr.characterId !== null && attr.confidence === 'high';
  const addresseeLocked =
    typeof attr.addresseeCharacterId === 'string' &&
    attr.addresseeCharacterId.length > 0 &&
    attr.addresseeConfidence === 'high';
  return speakerLocked && addresseeLocked;
}

function selectCompactPromptCharacters(
  request: AiStoryAnalysisRequest,
  eligibleAttributions: AiStoryAnalysisRequest['ruleBasedAttributions'],
): Array<{ readonly id: string; readonly mainName: string; readonly aliases?: readonly string[] }> {
  const formatCharacter = (c: AiStoryAnalysisRequest['ruleBasedCharacters'][number]) => {
    const aliases = c.aliases.slice(0, MAX_PROMPT_ALIASES_PER_CHARACTER);
    return {
      id: c.id,
      mainName: c.mainName,
      ...(aliases.length > 0 ? { aliases } : {}),
    };
  };

  if (request.ruleBasedCharacters.length <= MAX_PROMPT_CHARACTERS) {
    return request.ruleBasedCharacters.map(formatCharacter);
  }

  const chapterLower = request.chapterTextUpToPosition.toLowerCase();
  const referencedIds = new Set<string>();
  for (const attr of eligibleAttributions) {
    if (attr.characterId) referencedIds.add(attr.characterId);
    if (attr.addresseeCharacterId) referencedIds.add(attr.addresseeCharacterId);
  }

  const priorityIds = new Set<string>();
  for (const ch of request.ruleBasedCharacters) {
    if (referencedIds.has(ch.id)) {
      priorityIds.add(ch.id);
      continue;
    }
    const appearsInChapter = [ch.mainName, ...ch.aliases].some((name) => {
      const trimmed = name.trim().toLowerCase();
      return trimmed.length > 0 && chapterLower.includes(trimmed);
    });
    if (appearsInChapter) {
      priorityIds.add(ch.id);
    }
  }

  if (priorityIds.size < MAX_PROMPT_CHARACTERS) {
    const remaining = request.ruleBasedCharacters
      .filter((ch) => !priorityIds.has(ch.id))
      .sort(
        (a, b) =>
          b.mentionCount - a.mentionCount ||
          a.firstAppearanceOffset - b.firstAppearanceOffset ||
          a.id.localeCompare(b.id),
      );
    for (const ch of remaining) {
      if (priorityIds.size >= MAX_PROMPT_CHARACTERS) break;
      priorityIds.add(ch.id);
    }
  }

  return request.ruleBasedCharacters
    .filter((ch) => priorityIds.has(ch.id))
    .map(formatCharacter);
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
  const system = [
    'You are a careful literary assistant helping an e-book reader track characters and dialogue speakers.',
    'CRITICAL NO-SPOILER RULE: Base every suggestion strictly on the provided chapter text up to the reader\'s current position. Never invent or infer events, names, or facts beyond the provided text.',
    'Focus on: (1) speakers for quotations the rules left unattributed (speaker: null) or marked low or medium confidence (never override high-confidence rule speakers), (2) addressees (addressee, addresseeCharacterId, addresseeConfidence) for quotations where rules left addressee missing or marked low or medium confidence (never override high-confidence rule addressees, and never set addressee equal to speaker), (3) merges (mergeWithCharacterId) or splits (splitFromCharacterId) of rule-based characters, and (4) a concise one-sentence descriptionSoFar for each character based only on the provided text.',
    'Return ONLY a single raw JSON object (no markdown fences, no commentary) matching this exact schema:',
    JSON.stringify({
      provider: 'anthropic',
      model,
      source: 'ai',
      speakerSuggestions: [
        {
          quoteId: 'string (non-empty)',
          speaker: 'string or null',
          characterId: 'string or null',
          confidence: 'high | medium | low',
          addressee: 'string or null',
          addresseeCharacterId: 'string or null',
          addresseeConfidence: 'high | medium | low',
          rationale: 'short string',
        },
      ],
      characterSuggestions: [
        {
          characterId: 'string (non-empty)',
          mainName: 'string (non-empty)',
          aliases: ['string'],
          descriptionSoFar: 'one-sentence spoiler-free description based only on the provided text',
          mergeWithCharacterId: 'string or null',
          splitFromCharacterId: 'string or null',
        },
      ],
    }),
  ].join('\n');

  const attributionByQuoteId = new Map(
    request.ruleBasedAttributions.map((attr) => [attr.quoteId, attr] as const),
  );
  const eligibleQuotations = (request.quotations ?? []).filter(
    (q) => !isLockedHighConfidenceAttribution(attributionByQuoteId.get(q.id)),
  );
  const eligibleAttributions = request.ruleBasedAttributions.filter(
    (a) => !isLockedHighConfidenceAttribution(a),
  );

  const payload = {
    chapterTextUpToPosition: request.chapterTextUpToPosition,
    quotations: eligibleQuotations.map((q) => ({
      id: q.id,
      text: q.text,
    })),
    ruleBasedCharacters: selectCompactPromptCharacters(request, eligibleAttributions),
    ruleBasedAttributions: eligibleAttributions.map((a) => ({
      quoteId: a.quoteId,
      speaker: a.speaker,
      characterId: a.characterId,
      ...(a.confidence !== undefined ? { confidence: a.confidence } : {}),
      ...(a.addressee !== undefined ? { addressee: a.addressee } : {}),
      ...(a.addresseeCharacterId !== undefined ? { addresseeCharacterId: a.addresseeCharacterId } : {}),
      ...(a.addresseeConfidence !== undefined ? { addresseeConfidence: a.addresseeConfidence } : {}),
    })),
  };

  const user = `Analyze this spoiler-free reading prefix and return ONLY the JSON object:\n${JSON.stringify(payload)}`;
  return { system, user };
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

  const model =
    typeof record.model === 'string' && record.model.trim().length > 0
      ? record.model.trim()
      : '';

  return { text: combined, model, stopReason };
}

function stripMarkdownCodeFences(text: string): string {
  const trimmed = text.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
  if (fencedMatch) {
    return fencedMatch[1]!.trim();
  }
  return trimmed;
}

/**
 * Parses an Anthropic Messages API response envelope and validates the
 * structured JSON answer with `validateAiStoryAnalysisResponse`, rejecting
 * anything else.
 */
export function parseAndValidateAnthropicStoryResponse(
  envelope: unknown,
  apiKey?: string | null,
): AiStoryAnalysisResponse {
  const { text, stopReason } = extractAnthropicTextContent(envelope, apiKey);
  const jsonText = stripMarkdownCodeFences(text);

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    if (stopReason === 'max_tokens') {
      throw new AnthropicProviderError(
        'INVALID_RESPONSE',
        'Anthropic reached the output token limit before finishing the JSON response.',
        { apiKey },
      );
    }
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Anthropic returned an invalid answer (not valid JSON).',
      { apiKey },
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Anthropic returned an invalid answer (expected a JSON object).',
      { apiKey },
    );
  }

  let validated: AiStoryAnalysisResponse;
  try {
    validated = validateAiStoryAnalysisResponse(parsed);
  } catch {
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Anthropic returned an invalid answer that did not match the expected story analysis format.',
      { apiKey },
    );
  }

  if (validated.provider !== 'anthropic') {
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Anthropic returned an invalid answer with an unexpected provider value.',
      { apiKey },
    );
  }

  return validated;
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
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl: typeof globalThis.fetch;
}): Promise<unknown> {
  const { apiKey, body, timeoutMs, signal, fetchImpl } = params;

  if (signal?.aborted) {
    throw new AnthropicProviderError('ABORTED', 'The Anthropic request was canceled.', { apiKey });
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

  let response: Response;
  try {
    response = await fetchImpl(ANTHROPIC_MESSAGES_URL, {
      method: 'POST',
      headers: buildAnthropicHeaders(apiKey),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new AnthropicProviderError(
        'TIMEOUT',
        'The request to Anthropic timed out. Check your connection and try again.',
        { apiKey },
      );
    }
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new AnthropicProviderError('ABORTED', 'The Anthropic request was canceled.', { apiKey });
    }
    throw new AnthropicProviderError(
      'OFFLINE',
      'Could not reach Anthropic because you appear to be offline or the network request failed. Check your connection and try again.',
      { apiKey },
    );
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }

  let responseText: string;
  try {
    responseText = await response.text();
  } catch {
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Could not read the response from Anthropic.',
      { status: response.status, apiKey },
    );
  }

  if (!response.ok) {
    throw classifyHttpError(response.status, responseText, apiKey);
  }

  try {
    return JSON.parse(responseText) as unknown;
  } catch {
    throw new AnthropicProviderError(
      'INVALID_RESPONSE',
      'Anthropic returned an invalid answer (response was not valid JSON).',
      { status: response.status, apiKey },
    );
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
      const envelope = await postAnthropicMessages({
        apiKey,
        body: {
          model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: 'user', content: user }],
        },
        timeoutMs,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      return parseAndValidateAnthropicStoryResponse(envelope, apiKey);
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
    model: responseModel || model,
  };
}
