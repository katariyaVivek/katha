// Multi-provider browser-direct and Node-compatible text AI providers
// implementing Katha's spoiler-free `AiProvider` contract.
// Pure, erasable TypeScript so Node 22 can import it directly without a build step.

import {
  ANTHROPIC_API_VERSION,
  DEFAULT_ANTHROPIC_MAX_TOKENS,
  DEFAULT_ANTHROPIC_TIMEOUT_MS,
  TEST_KEY_MAX_TOKENS,
  TEST_KEY_TIMEOUT_MS,
  createAnthropicAiProvider,
  testAnthropicApiKey,
} from './anthropic-provider.ts';
import { sanitizeAiModelName } from './http-transport.ts';
import {
  STORY_ANALYSIS_GEMINI_RESPONSE_SCHEMA,
  STORY_ANALYSIS_OPENAI_JSON_SCHEMA,
  TextAiProviderError,
  buildStoryAnalysisPrompt,
  getTextAiJson,
  normalizePositiveInt,
  parseAndValidateStoryAnalysisJson,
  postTextAiJson,
} from './story-prompt.ts';
import {
  ANTHROPIC_MODELS_URL,
  GOOGLE_GEMINI_API_BASE,
  OPENAI_CHAT_COMPLETIONS_URL,
  buildLocalChatCompletionsUrl,
  getTextAiModelsUrl,
  getTextAiProviderDisplayName,
  getTextAiProviderOption,
  isOpenAiCompatiblePresetId,
  normalizeLocalAiHost,
  normalizeLocalAiPort,
  normalizeTextAiModel,
  normalizeTextAiProvider,
  validateAndNormalizeCustomBaseUrl,
  type LocalAiHost,
  type TextAiModelSuggestion,
} from './text-provider-catalog.ts';
import type {
  AiProvider,
  AiProviderRequestOptions,
  AiStoryAnalysisRequest,
  AiStoryAnalysisResponse,
  OpenAiCompatiblePresetId,
  SelectableAiProviderId,
} from './types.ts';

export { TextAiProviderError, redactApiKey } from './story-prompt.ts';

export const DEFAULT_TEXT_AI_MAX_TOKENS = DEFAULT_ANTHROPIC_MAX_TOKENS;
export const DEFAULT_TEXT_AI_TIMEOUT_MS = DEFAULT_ANTHROPIC_TIMEOUT_MS;
export const DEFAULT_TEXT_AI_TEST_KEY_TIMEOUT_MS = TEST_KEY_TIMEOUT_MS;
export const OPENAI_TEST_KEY_MAX_TOKENS = TEST_KEY_MAX_TOKENS;
export const GEMINI_TEST_KEY_MAX_TOKENS = TEST_KEY_MAX_TOKENS;

export interface BaseTextAiProviderOptions {
  /** Must be `true` for `suggestStoryAnalysis` to contact the provider. */
  readonly enabled: boolean;
  /** The reader's API key from browser-only storage (optional for `'local'`). */
  readonly apiKey: string | null;
  /** Free-text model ID. Falls back to the provider's default model when blank. */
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

export interface LocalTextAiProviderOptions extends BaseTextAiProviderOptions {
  /** Loopback host (`'localhost'` or `'127.0.0.1'`). Defaults to `'localhost'`. */
  readonly localHost?: LocalAiHost | string;
  /** Loopback port (1–65535). Defaults to `11434` (Ollama). */
  readonly localPort?: number | string;
}

export interface CustomOpenAiTextProviderOptions extends BaseTextAiProviderOptions {
  /** Reader-supplied OpenAI-compatible base URL (`https://`, or `http://localhost` / `http://127.0.0.1`). */
  readonly customBaseUrl?: string;
  /**
   * Optional exact origin the `apiKey` was saved for (e.g. `https://api.example.com`).
   * When provided alongside a non-empty `apiKey`, the request is refused with `ORIGIN_MISMATCH`
   * if `customBaseUrl`'s normalized origin does not match `apiKeyOrigin`.
   */
  readonly apiKeyOrigin?: string | null;
  /** Optional response size cap in bytes (defaults to `MAX_TEXT_AI_RESPONSE_BYTES`). */
  readonly maxResponseBytes?: number;
}

export interface CreateTextAiProviderOptions
  extends LocalTextAiProviderOptions,
    CustomOpenAiTextProviderOptions {
  readonly provider: SelectableAiProviderId;
}

export interface TestTextAiConnectionOptions {
  readonly provider: SelectableAiProviderId;
  readonly apiKey: string | null;
  readonly model?: string;
  readonly localHost?: LocalAiHost | string;
  readonly localPort?: number | string;
  readonly customBaseUrl?: string;
  readonly apiKeyOrigin?: string | null;
  readonly maxResponseBytes?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetch?: typeof globalThis.fetch;
}

export interface TestTextAiConnectionResult {
  readonly ok: true;
  readonly provider: SelectableAiProviderId;
  readonly model: string;
}

export interface ListTextAiModelsOptions {
  readonly provider: SelectableAiProviderId;
  readonly apiKey: string | null;
  readonly customBaseUrl?: string;
  readonly apiKeyOrigin?: string | null;
  readonly localHost?: LocalAiHost | string;
  readonly localPort?: number | string;
  readonly maxResponseBytes?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetch?: typeof globalThis.fetch;
}

const MAX_GEMINI_MODEL_PAGES = 10;
const OPENAI_CHAT_MODEL_INCLUDE_PATTERN = /^(?:gpt-|o\d|chatgpt-)/i;
const OPENAI_CHAT_MODEL_EXCLUDE_PATTERN =
  /(?:embedding|tts|whisper|dall-e|moderation|image|audio|transcribe|realtime)/i;

function isOpenAiChatCapableModelId(modelId: string): boolean {
  return (
    OPENAI_CHAT_MODEL_INCLUDE_PATTERN.test(modelId) &&
    !OPENAI_CHAT_MODEL_EXCLUDE_PATTERN.test(modelId)
  );
}

function finalizeModelList(entries: ReadonlyArray<TextAiModelSuggestion>): TextAiModelSuggestion[] {
  const byId = new Map<string, TextAiModelSuggestion>();
  for (const entry of entries) {
    if (entry.id.length === 0) {
      continue;
    }
    const existing = byId.get(entry.id);
    if (!existing || (existing.label === existing.id && entry.label !== entry.id)) {
      byId.set(entry.id, {
        id: entry.id,
        label: entry.label.length > 0 ? entry.label : entry.id,
      });
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function parseOpenAiStyleModelList(
  provider: SelectableAiProviderId,
  envelope: unknown,
  apiKey: string | null,
  filterFn?: (id: string) => boolean,
): TextAiModelSuggestion[] {
  const providerName = getTextAiProviderDisplayName(provider);
  let items: unknown[] | null = null;
  if (Array.isArray(envelope)) {
    items = envelope;
  } else if (envelope && typeof envelope === 'object') {
    const data = (envelope as Record<string, unknown>).data;
    if (Array.isArray(data)) {
      items = data;
    }
  }
  if (!items) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an unexpected model list format.`,
      { provider, apiKey },
    );
  }

  const parsed: TextAiModelSuggestion[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const id = sanitizeAiModelName(record.id, apiKey);
    if (id.length === 0) {
      continue;
    }
    if (filterFn && !filterFn(id)) {
      continue;
    }
    const rawLabel =
      typeof record.display_name === 'string' && record.display_name.trim().length > 0
        ? record.display_name
        : typeof record.name === 'string' && record.name.trim().length > 0
          ? record.name
          : id;
    const label = sanitizeAiModelName(rawLabel, apiKey) || id;
    parsed.push({ id, label });
  }

  return finalizeModelList(parsed);
}

/**
 * Fetches available chat/text models for the chosen provider using Katha's
 * bounded JSON transport (redirect-blocked, size-capped, timeout-bounded, and redacted).
 *
 * Returns a sorted, deduplicated list of `{ id, label }` entries.
 * Throws `TextAiProviderError` on failure with the same redacted error messages
 * as `testTextAiProviderConnection`.
 */
export async function listTextAiModels(
  options: ListTextAiModelsOptions,
): Promise<TextAiModelSuggestion[]> {
  const provider = normalizeTextAiProvider(options.provider);
  const providerOption = getTextAiProviderOption(provider);
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';

  if (providerOption.requiresApiKey && apiKey.length === 0) {
    throw new TextAiProviderError(
      'MISSING_API_KEY',
      `Save a ${providerOption.shortLabel} API key before loading available models.`,
      { provider },
    );
  }

  const timeoutMs = normalizePositiveInt(
    options.timeoutMs,
    DEFAULT_TEXT_AI_TEST_KEY_TIMEOUT_MS,
    60_000,
  );
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const maxResponseBytesArg =
    options.maxResponseBytes !== undefined ? { maxResponseBytes: options.maxResponseBytes } : {};

  if (provider === 'google') {
    const collected: TextAiModelSuggestion[] = [];
    const seenTokens = new Set<string>();
    let pageToken: string | null = null;

    for (let page = 0; page < MAX_GEMINI_MODEL_PAGES; page += 1) {
      const url =
        pageToken !== null
          ? `${GOOGLE_GEMINI_API_BASE}?pageToken=${encodeURIComponent(pageToken)}`
          : GOOGLE_GEMINI_API_BASE;
      const envelope = await getTextAiJson({
        provider: 'google',
        url,
        headers: {
          'x-goog-api-key': apiKey,
        },
        apiKey,
        timeoutMs,
        ...maxResponseBytesArg,
        signal: options.signal,
        fetchImpl,
      });

      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
        throw new TextAiProviderError(
          'INVALID_RESPONSE',
          'Google Gemini returned an unexpected model list format.',
          { provider: 'google', apiKey },
        );
      }

      const record = envelope as Record<string, unknown>;
      const models = record.models;
      if (!Array.isArray(models)) {
        throw new TextAiProviderError(
          'INVALID_RESPONSE',
          'Google Gemini returned an unexpected model list format.',
          { provider: 'google', apiKey },
        );
      }

      for (const item of models) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          continue;
        }
        const entry = item as Record<string, unknown>;
        const methods = entry.supportedGenerationMethods;
        if (!Array.isArray(methods) || !methods.includes('generateContent')) {
          continue;
        }
        const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
        const strippedId = sanitizeAiModelName(rawName.replace(/^models\//, ''), apiKey);
        if (strippedId.length === 0) {
          continue;
        }
        const rawDisplayName =
          typeof entry.displayName === 'string' && entry.displayName.trim().length > 0
            ? entry.displayName
            : strippedId;
        const label = sanitizeAiModelName(rawDisplayName, apiKey) || strippedId;
        collected.push({ id: strippedId, label });
      }

      const nextToken =
        typeof record.nextPageToken === 'string' ? record.nextPageToken.trim() : '';
      if (nextToken.length === 0 || seenTokens.has(nextToken)) {
        break;
      }
      seenTokens.add(nextToken);
      pageToken = nextToken;
    }

    return finalizeModelList(collected);
  }

  if (provider === 'anthropic') {
    const envelope = await getTextAiJson({
      provider: 'anthropic',
      url: ANTHROPIC_MODELS_URL,
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_API_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      apiKey,
      timeoutMs,
      ...maxResponseBytesArg,
      signal: options.signal,
      fetchImpl,
    });
    return parseOpenAiStyleModelList('anthropic', envelope, apiKey);
  }

  if (provider === 'custom') {
    const validated = validateAndNormalizeCustomBaseUrl(options.customBaseUrl);
    if (!validated.ok) {
      throw new TextAiProviderError('INVALID_URL', validated.message, {
        provider: 'custom',
        apiKey: apiKey.length > 0 ? apiKey : null,
      });
    }
    if (
      apiKey.length > 0 &&
      options.apiKeyOrigin !== undefined &&
      options.apiKeyOrigin !== validated.origin
    ) {
      throw new TextAiProviderError(
        'ORIGIN_MISMATCH',
        `Refused to send an API key saved for a different origin to ${validated.origin}.`,
        { provider: 'custom', apiKey },
      );
    }
    const url = getTextAiModelsUrl('custom', { customBaseUrl: validated.normalizedBaseUrl })!;
    const headers: Record<string, string> = {};
    if (apiKey.length > 0) {
      headers.authorization = `Bearer ${apiKey}`;
    }
    const envelope = await getTextAiJson({
      provider: 'custom',
      url,
      headers,
      apiKey: apiKey.length > 0 ? apiKey : null,
      timeoutMs,
      ...maxResponseBytesArg,
      signal: options.signal,
      fetchImpl,
    });
    return parseOpenAiStyleModelList('custom', envelope, apiKey.length > 0 ? apiKey : null);
  }

  const url = getTextAiModelsUrl(provider, {
    localHost: options.localHost,
    localPort: options.localPort,
  })!;
  const headers: Record<string, string> = {};
  if (apiKey.length > 0) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  const envelope = await getTextAiJson({
    provider,
    url,
    headers,
    apiKey: apiKey.length > 0 ? apiKey : null,
    timeoutMs,
    ...maxResponseBytesArg,
    signal: options.signal,
    fetchImpl,
  });

  if (provider === 'openai') {
    return parseOpenAiStyleModelList('openai', envelope, apiKey, isOpenAiChatCapableModelId);
  }
  return parseOpenAiStyleModelList(provider, envelope, apiKey.length > 0 ? apiKey : null);
}

function extractOpenAiChatTextContent(
  provider: SelectableAiProviderId,
  envelope: unknown,
  apiKey?: string | null,
): { readonly text: string; readonly model: string; readonly finishReason: string | null } {
  const providerName = getTextAiProviderDisplayName(provider);
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an unexpected response format that Katha could not verify.`,
      { provider, apiKey },
    );
  }
  const record = envelope as Record<string, unknown>;
  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an empty or invalid response that Katha could not verify.`,
      { provider, apiKey },
    );
  }

  const first = choices[0];
  if (!first || typeof first !== 'object' || Array.isArray(first)) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an invalid choice entry that Katha could not verify.`,
      { provider, apiKey },
    );
  }

  const choiceRecord = first as Record<string, unknown>;
  const finishReason =
    typeof choiceRecord.finish_reason === 'string' && choiceRecord.finish_reason.trim().length > 0
      ? choiceRecord.finish_reason.trim()
      : null;

  const message = choiceRecord.message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned a response with no message content.`,
      { provider, apiKey },
    );
  }

  const rawContent = (message as Record<string, unknown>).content;
  let combined = '';
  if (typeof rawContent === 'string') {
    combined = rawContent.trim();
  } else if (Array.isArray(rawContent)) {
    const parts: string[] = [];
    for (const part of rawContent) {
      if (part && typeof part === 'object') {
        const recordPart = part as Record<string, unknown>;
        const partType = recordPart.type;
        if (
          (partType === undefined || partType === 'text' || partType === 'output_text') &&
          typeof recordPart.text === 'string'
        ) {
          parts.push(recordPart.text);
        }
      }
    }
    combined = parts.join('').trim();
  }

  if (combined.length === 0) {
    if (finishReason === 'length') {
      throw new TextAiProviderError(
        'INVALID_RESPONSE',
        `${providerName} hit the output token limit before returning text.`,
        { provider, apiKey },
      );
    }
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned a response with no text content.`,
      { provider, apiKey },
    );
  }

  const model = sanitizeAiModelName(record.model, apiKey);

  return { text: combined, model, finishReason };
}

function extractGeminiTextContent(
  envelope: unknown,
  apiKey?: string | null,
): { readonly text: string; readonly model: string; readonly finishReason: string | null } {
  const provider: SelectableAiProviderId = 'google';
  const providerName = getTextAiProviderDisplayName(provider);
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an unexpected response format that Katha could not verify.`,
      { provider, apiKey },
    );
  }
  const record = envelope as Record<string, unknown>;
  const candidates = record.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an empty or invalid response that Katha could not verify.`,
      { provider, apiKey },
    );
  }

  const first = candidates[0];
  if (!first || typeof first !== 'object' || Array.isArray(first)) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an invalid candidate entry that Katha could not verify.`,
      { provider, apiKey },
    );
  }

  const candidate = first as Record<string, unknown>;
  const finishReason =
    typeof candidate.finishReason === 'string' && candidate.finishReason.trim().length > 0
      ? candidate.finishReason.trim()
      : null;

  const content = candidate.content;
  const parts =
    content && typeof content === 'object' && !Array.isArray(content)
      ? (content as Record<string, unknown>).parts
      : null;

  const textParts: string[] = [];
  if (Array.isArray(parts)) {
    for (const part of parts) {
      if (
        part &&
        typeof part === 'object' &&
        (part as Record<string, unknown>).thought !== true &&
        typeof (part as Record<string, unknown>).text === 'string'
      ) {
        textParts.push((part as Record<string, unknown>).text as string);
      }
    }
  }

  const combined = textParts.join('').trim();
  if (combined.length === 0) {
    if (finishReason === 'MAX_TOKENS') {
      throw new TextAiProviderError(
        'INVALID_RESPONSE',
        `${providerName} hit the output token limit before returning text.`,
        { provider, apiKey },
      );
    }
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned a response with no text content.`,
      { provider, apiKey },
    );
  }

  const model = sanitizeAiModelName(record.modelVersion, apiKey);

  return { text: combined, model, finishReason };
}

/**
 * Parses an OpenAI or OpenAI-compatible Chat Completions response envelope and
 * validates the structured JSON answer with the shared story-analysis validator.
 */
export function parseAndValidateOpenAiChatStoryResponse(
  provider: SelectableAiProviderId,
  envelope: unknown,
  apiKey?: string | null,
  requestedModel?: string | null,
): AiStoryAnalysisResponse {
  const { text, model: envelopeModel, finishReason } = extractOpenAiChatTextContent(
    provider,
    envelope,
    apiKey,
  );
  return parseAndValidateStoryAnalysisJson(text, {
    provider,
    requestedModel,
    envelopeModel,
    stopReason: finishReason,
    apiKey,
  });
}

/**
 * Parses a Google Gemini `generateContent` response envelope and validates the
 * structured JSON answer with the shared story-analysis validator.
 */
export function parseAndValidateGeminiStoryResponse(
  envelope: unknown,
  apiKey?: string | null,
  requestedModel?: string | null,
): AiStoryAnalysisResponse {
  const { text, model: envelopeModel, finishReason } = extractGeminiTextContent(envelope, apiKey);
  return parseAndValidateStoryAnalysisJson(text, {
    provider: 'google',
    requestedModel,
    envelopeModel,
    stopReason: finishReason,
    apiKey,
  });
}

function buildOpenAiAuthHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (apiKey && apiKey.length > 0) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

/**
 * Creates a browser-direct OpenAI Chat Completions `AiProvider`
 * (`https://api.openai.com/v1/chat/completions`) using strict JSON schema output.
 */
export function createOpenAiTextProvider(options: BaseTextAiProviderOptions): AiProvider {
  const model = normalizeTextAiModel('openai', options.model);
  const maxTokens = normalizePositiveInt(options.maxTokens, DEFAULT_TEXT_AI_MAX_TOKENS, 16_384);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_TEXT_AI_TIMEOUT_MS, 120_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: 'openai',
    displayName: options.displayName ?? getTextAiProviderDisplayName('openai'),
    async suggestStoryAnalysis(
      request: AiStoryAnalysisRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<AiStoryAnalysisResponse> {
      const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
      if (!options.enabled) {
        throw new TextAiProviderError(
          'AI_DISABLED',
          'AI assistance is turned off. Enable AI assistance in Settings › AI first.',
          { provider: 'openai', apiKey },
        );
      }
      if (apiKey.length === 0) {
        throw new TextAiProviderError(
          'MISSING_API_KEY',
          'No OpenAI API key is saved. Save a key in Settings › AI first.',
          { provider: 'openai' },
        );
      }

      const { system, user } = buildStoryAnalysisPrompt(request, { provider: 'openai', model });
      const envelope = await postTextAiJson({
        provider: 'openai',
        url: OPENAI_CHAT_COMPLETIONS_URL,
        headers: buildOpenAiAuthHeaders(apiKey),
        body: {
          model,
          max_completion_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: STORY_ANALYSIS_OPENAI_JSON_SCHEMA,
          },
        },
        apiKey,
        timeoutMs,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      return parseAndValidateOpenAiChatStoryResponse('openai', envelope, apiKey, model);
    },
  };
}

/**
 * Creates a browser-direct Google Gemini `AiProvider`
 * (`https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`).
 * Sends the API key strictly in the `x-goog-api-key` header (never in URLs)
 * and requests structured JSON output via `generationConfig.responseSchema`.
 */
export function createGoogleGeminiTextProvider(options: BaseTextAiProviderOptions): AiProvider {
  const model = normalizeTextAiModel('google', options.model);
  const maxTokens = normalizePositiveInt(options.maxTokens, DEFAULT_TEXT_AI_MAX_TOKENS, 16_384);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_TEXT_AI_TIMEOUT_MS, 120_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: 'google',
    displayName: options.displayName ?? getTextAiProviderDisplayName('google'),
    async suggestStoryAnalysis(
      request: AiStoryAnalysisRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<AiStoryAnalysisResponse> {
      const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
      if (!options.enabled) {
        throw new TextAiProviderError(
          'AI_DISABLED',
          'AI assistance is turned off. Enable AI assistance in Settings › AI first.',
          { provider: 'google', apiKey },
        );
      }
      if (apiKey.length === 0) {
        throw new TextAiProviderError(
          'MISSING_API_KEY',
          'No Google Gemini API key is saved. Save a key in Settings › AI first.',
          { provider: 'google' },
        );
      }

      const { system, user } = buildStoryAnalysisPrompt(request, { provider: 'google', model });
      const url = `${GOOGLE_GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
      const envelope = await postTextAiJson({
        provider: 'google',
        url,
        headers: {
          'x-goog-api-key': apiKey,
          'content-type': 'application/json',
        },
        body: {
          systemInstruction: {
            parts: [{ text: system }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: user }],
            },
          ],
          generationConfig: {
            maxOutputTokens: maxTokens,
            responseMimeType: 'application/json',
            responseSchema: STORY_ANALYSIS_GEMINI_RESPONSE_SCHEMA,
          },
        },
        apiKey,
        timeoutMs,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      return parseAndValidateGeminiStoryResponse(envelope, apiKey, model);
    },
  };
}

/**
 * Creates a browser-direct OpenAI-compatible preset `AiProvider` using a fixed,
 * CSP-allowlisted base URL (`openrouter`, `groq`, `mistral`, `deepseek`, `xai`, `together`).
 */
export function createOpenAiCompatibleTextProvider(
  provider: OpenAiCompatiblePresetId,
  options: BaseTextAiProviderOptions,
): AiProvider {
  const providerOption = getTextAiProviderOption(provider);
  const model = normalizeTextAiModel(provider, options.model);
  const maxTokens = normalizePositiveInt(options.maxTokens, DEFAULT_TEXT_AI_MAX_TOKENS, 16_384);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_TEXT_AI_TIMEOUT_MS, 120_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: provider,
    displayName: options.displayName ?? providerOption.shortLabel,
    async suggestStoryAnalysis(
      request: AiStoryAnalysisRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<AiStoryAnalysisResponse> {
      const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
      if (!options.enabled) {
        throw new TextAiProviderError(
          'AI_DISABLED',
          'AI assistance is turned off. Enable AI assistance in Settings › AI first.',
          { provider, apiKey },
        );
      }
      if (apiKey.length === 0) {
        throw new TextAiProviderError(
          'MISSING_API_KEY',
          `No ${providerOption.shortLabel} API key is saved. Save a key in Settings › AI first.`,
          { provider },
        );
      }

      const { system, user } = buildStoryAnalysisPrompt(request, { provider, model });
      const envelope = await postTextAiJson({
        provider,
        url: providerOption.endpoint,
        headers: buildOpenAiAuthHeaders(apiKey),
        body: {
          model,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          response_format: { type: 'json_object' },
        },
        apiKey,
        timeoutMs,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      return parseAndValidateOpenAiChatStoryResponse(provider, envelope, apiKey, model);
    },
  };
}

/**
 * Creates a browser-direct local model `AiProvider` for Ollama or LM Studio
 * restricted strictly to `http://localhost:<port>` or `http://127.0.0.1:<port>`.
 */
export function createLocalTextProvider(options: LocalTextAiProviderOptions): AiProvider {
  const model = normalizeTextAiModel('local', options.model);
  const localHost = normalizeLocalAiHost(options.localHost);
  const localPort = normalizeLocalAiPort(options.localPort);
  const endpoint = buildLocalChatCompletionsUrl(localHost, localPort);
  const maxTokens = normalizePositiveInt(options.maxTokens, DEFAULT_TEXT_AI_MAX_TOKENS, 16_384);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_TEXT_AI_TIMEOUT_MS, 120_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: 'local',
    displayName: options.displayName ?? getTextAiProviderDisplayName('local'),
    async suggestStoryAnalysis(
      request: AiStoryAnalysisRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<AiStoryAnalysisResponse> {
      const apiKey = typeof options.apiKey === 'string' && options.apiKey.trim().length > 0
        ? options.apiKey.trim()
        : null;
      if (!options.enabled) {
        throw new TextAiProviderError(
          'AI_DISABLED',
          'AI assistance is turned off. Enable AI assistance in Settings › AI first.',
          { provider: 'local', apiKey },
        );
      }

      const { system, user } = buildStoryAnalysisPrompt(request, { provider: 'local', model });
      const envelope = await postTextAiJson({
        provider: 'local',
        url: endpoint,
        headers: buildOpenAiAuthHeaders(apiKey),
        body: {
          model,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          response_format: { type: 'json_object' },
        },
        apiKey,
        timeoutMs,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      return parseAndValidateOpenAiChatStoryResponse('local', envelope, apiKey, model);
    },
  };
}

/**
 * Creates a browser-direct custom OpenAI-compatible `AiProvider` for any validated
 * HTTPS endpoint (or `http://localhost` / `http://127.0.0.1`).
 *
 * Enforces URL validation, per-origin key binding (`apiKeyOrigin`), redirect blocking,
 * response size limits, timeouts, and strict untrusted-JSON validation.
 */
export function createCustomOpenAiTextProvider(options: CustomOpenAiTextProviderOptions): AiProvider {
  const model = normalizeTextAiModel('custom', options.model);
  const maxTokens = normalizePositiveInt(options.maxTokens, DEFAULT_TEXT_AI_MAX_TOKENS, 16_384);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_TEXT_AI_TIMEOUT_MS, 120_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: 'custom',
    displayName: options.displayName ?? getTextAiProviderDisplayName('custom'),
    async suggestStoryAnalysis(
      request: AiStoryAnalysisRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<AiStoryAnalysisResponse> {
      const apiKey =
        typeof options.apiKey === 'string' && options.apiKey.trim().length > 0
          ? options.apiKey.trim()
          : null;
      if (!options.enabled) {
        throw new TextAiProviderError(
          'AI_DISABLED',
          'AI assistance is turned off. Enable AI assistance in Settings › AI first.',
          { provider: 'custom', apiKey },
        );
      }

      const validated = validateAndNormalizeCustomBaseUrl(options.customBaseUrl);
      if (!validated.ok) {
        throw new TextAiProviderError('INVALID_URL', validated.message, {
          provider: 'custom',
          apiKey,
        });
      }

      if (apiKey !== null && options.apiKeyOrigin !== undefined && options.apiKeyOrigin !== validated.origin) {
        throw new TextAiProviderError(
          'ORIGIN_MISMATCH',
          `Refused to send an API key saved for a different origin to ${validated.origin}.`,
          { provider: 'custom', apiKey },
        );
      }

      const { system, user } = buildStoryAnalysisPrompt(request, { provider: 'custom', model });
      const envelope = await postTextAiJson({
        provider: 'custom',
        url: validated.endpointUrl,
        headers: buildOpenAiAuthHeaders(apiKey),
        body: {
          model,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          response_format: { type: 'json_object' },
        },
        apiKey,
        timeoutMs,
        ...(options.maxResponseBytes !== undefined ? { maxResponseBytes: options.maxResponseBytes } : {}),
        signal: requestOptions?.signal,
        fetchImpl,
      });

      return parseAndValidateOpenAiChatStoryResponse('custom', envelope, apiKey, model);
    },
  };
}

/**
 * Unified factory returning the `AiProvider` for any reader-selectable text AI provider.
 */
export function createTextAiProvider(options: CreateTextAiProviderOptions): AiProvider {
  const provider = normalizeTextAiProvider(options.provider);
  if (provider === 'anthropic') {
    return createAnthropicAiProvider(options);
  }
  if (provider === 'openai') {
    return createOpenAiTextProvider(options);
  }
  if (provider === 'google') {
    return createGoogleGeminiTextProvider(options);
  }
  if (provider === 'local') {
    return createLocalTextProvider(options);
  }
  if (provider === 'custom') {
    return createCustomOpenAiTextProvider(options);
  }
  if (isOpenAiCompatiblePresetId(provider)) {
    return createOpenAiCompatibleTextProvider(provider, options);
  }
  return createAnthropicAiProvider(options);
}

/**
 * Sends one tiny request to verify the reader's saved API key (or local model server).
 * Only call this in direct response to the reader pressing "Test key" / "Test connection".
 */
export async function testTextAiProviderConnection(
  options: TestTextAiConnectionOptions,
): Promise<TestTextAiConnectionResult> {
  const provider = normalizeTextAiProvider(options.provider);
  const providerOption = getTextAiProviderOption(provider);
  const model = normalizeTextAiModel(provider, options.model);

  if (provider === 'anthropic') {
    const res = await testAnthropicApiKey({
      apiKey: options.apiKey,
      model,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    });
    return { ok: true, provider: 'anthropic', model: sanitizeAiModelName(res.model || model, options.apiKey) };
  }

  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  if (providerOption.requiresApiKey && apiKey.length === 0) {
    throw new TextAiProviderError(
      'MISSING_API_KEY',
      `Save a ${providerOption.shortLabel} API key before testing the connection.`,
      { provider },
    );
  }

  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_TEXT_AI_TEST_KEY_TIMEOUT_MS, 60_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  if (provider === 'google') {
    const url = `${GOOGLE_GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
    const envelope = await postTextAiJson({
      provider: 'google',
      url,
      headers: {
        'x-goog-api-key': apiKey,
        'content-type': 'application/json',
      },
      body: {
        contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
        generationConfig: { maxOutputTokens: GEMINI_TEST_KEY_MAX_TOKENS },
      },
      apiKey,
      timeoutMs,
      signal: options.signal,
      fetchImpl,
    });
    const { model: responseModel } = extractGeminiTextContent(envelope, apiKey);
    return { ok: true, provider: 'google', model: sanitizeAiModelName(responseModel || model, apiKey) };
  }

  let url: string;
  if (provider === 'local') {
    url = buildLocalChatCompletionsUrl(options.localHost, options.localPort);
  } else if (provider === 'custom') {
    const validated = validateAndNormalizeCustomBaseUrl(options.customBaseUrl);
    if (!validated.ok) {
      throw new TextAiProviderError('INVALID_URL', validated.message, {
        provider: 'custom',
        apiKey: apiKey.length > 0 ? apiKey : null,
      });
    }
    if (apiKey.length > 0 && options.apiKeyOrigin !== undefined && options.apiKeyOrigin !== validated.origin) {
      throw new TextAiProviderError(
        'ORIGIN_MISMATCH',
        `Refused to send an API key saved for a different origin to ${validated.origin}.`,
        { provider: 'custom', apiKey },
      );
    }
    url = validated.endpointUrl;
  } else {
    url = providerOption.endpoint;
  }

  const body: Record<string, unknown> =
    provider === 'openai'
      ? {
          model,
          max_completion_tokens: OPENAI_TEST_KEY_MAX_TOKENS,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
        }
      : {
          model,
          max_tokens: OPENAI_TEST_KEY_MAX_TOKENS,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
        };

  const envelope = await postTextAiJson({
    provider,
    url,
    headers: buildOpenAiAuthHeaders(apiKey.length > 0 ? apiKey : null),
    body,
    apiKey: apiKey.length > 0 ? apiKey : null,
    timeoutMs,
    ...(options.maxResponseBytes !== undefined ? { maxResponseBytes: options.maxResponseBytes } : {}),
    signal: options.signal,
    fetchImpl,
  });

  const { model: responseModel } = extractOpenAiChatTextContent(
    provider,
    envelope,
    apiKey.length > 0 ? apiKey : null,
  );
  return {
    ok: true,
    provider,
    model: sanitizeAiModelName(responseModel || model, apiKey.length > 0 ? apiKey : null),
  };
}
