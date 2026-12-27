// Shared spoiler-free prompt builder, strict JSON schemas, response parser,
// error classification, and API key redaction for all text AI providers.
// Pure, erasable TypeScript so Node 22 can import it directly without a build step.

import { validateAiStoryAnalysisResponse } from './fixture-provider.ts';
import { getTextAiProviderDisplayName } from './text-provider-catalog.ts';
import type {
  AiStoryAnalysisRequest,
  AiStoryAnalysisResponse,
  SelectableAiProviderId,
} from './types.ts';

export type TextAiProviderErrorCode =
  | 'AI_DISABLED'
  | 'MISSING_API_KEY'
  | 'INVALID_URL'
  | 'ORIGIN_MISMATCH'
  | 'REDIRECT_BLOCKED'
  | 'BAD_KEY'
  | 'RATE_LIMIT'
  | 'OVERLOADED'
  | 'OFFLINE'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'ABORTED'
  | 'HTTP_ERROR';

/** Maximum accepted response body size (1 MiB) when reading untrusted AI provider responses. */
export const MAX_TEXT_AI_RESPONSE_BYTES = 1_048_576;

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

export class TextAiProviderError extends Error {
  readonly code: TextAiProviderErrorCode;
  readonly provider?: SelectableAiProviderId;
  readonly status?: number;

  constructor(
    code: TextAiProviderErrorCode,
    message: string,
    options?: {
      readonly provider?: SelectableAiProviderId | undefined;
      readonly status?: number | undefined;
      readonly apiKey?: string | null | undefined;
    },
  ) {
    super(redactApiKey(message, options?.apiKey));
    this.name = code === 'ABORTED' ? 'AbortError' : 'TextAiProviderError';
    this.code = code;
    if (options?.provider !== undefined) {
      this.provider = options.provider;
    }
    if (options?.status !== undefined) {
      this.status = options.status;
    }
  }
}

export function normalizePositiveInt(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(value), max);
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
 * Builds the spoiler-free system and user prompt shared across all text AI providers.
 *
 * No-spoiler invariant (SEC-06): only `chapterTextUpToPosition`, `quotations`,
 * `ruleBasedCharacters`, and `ruleBasedAttributions` are serialized into the prompt.
 */
export function buildStoryAnalysisPrompt(
  request: AiStoryAnalysisRequest,
  options: { readonly provider: SelectableAiProviderId; readonly model: string },
): { readonly system: string; readonly user: string } {
  const { provider, model } = options;
  const system = [
    'You are a careful literary assistant helping an e-book reader track characters and dialogue speakers.',
    "CRITICAL NO-SPOILER RULE: Base every suggestion strictly on the provided chapter text up to the reader's current position. Never invent or infer events, names, or facts beyond the provided text.",
    'Focus on: (1) speakers for quotations the rules left unattributed (speaker: null) or marked low or medium confidence (never override high-confidence rule speakers), (2) addressees (addressee, addresseeCharacterId, addresseeConfidence) for quotations where rules left addressee missing or marked low or medium confidence (never override high-confidence rule addressees, and never set addressee equal to speaker), (3) merges (mergeWithCharacterId) or splits (splitFromCharacterId) of rule-based characters, and (4) a concise one-sentence descriptionSoFar for each character based only on the provided text.',
    'Return ONLY a single raw JSON object (no markdown fences, no commentary) matching this exact schema:',
    JSON.stringify({
      provider,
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

/**
 * OpenAI Structured Outputs strict JSON Schema for `AiStoryAnalysisResponse`.
 */
export const STORY_ANALYSIS_OPENAI_JSON_SCHEMA = {
  name: 'katha_story_analysis',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['provider', 'model', 'source', 'speakerSuggestions', 'characterSuggestions'],
    properties: {
      provider: { type: 'string' },
      model: { type: 'string' },
      source: { type: 'string', enum: ['ai'] },
      speakerSuggestions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'quoteId',
            'speaker',
            'characterId',
            'confidence',
            'addressee',
            'addresseeCharacterId',
            'addresseeConfidence',
            'rationale',
          ],
          properties: {
            quoteId: { type: 'string' },
            speaker: { type: ['string', 'null'] },
            characterId: { type: ['string', 'null'] },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            addressee: { type: ['string', 'null'] },
            addresseeCharacterId: { type: ['string', 'null'] },
            addresseeConfidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            rationale: { type: 'string' },
          },
        },
      },
      characterSuggestions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'characterId',
            'mainName',
            'aliases',
            'descriptionSoFar',
            'mergeWithCharacterId',
            'splitFromCharacterId',
          ],
          properties: {
            characterId: { type: 'string' },
            mainName: { type: 'string' },
            aliases: { type: 'array', items: { type: 'string' } },
            descriptionSoFar: { type: 'string' },
            mergeWithCharacterId: { type: ['string', 'null'] },
            splitFromCharacterId: { type: ['string', 'null'] },
          },
        },
      },
    },
  },
} as const;

/**
 * Google Gemini `generationConfig.responseSchema` for `AiStoryAnalysisResponse`.
 */
export const STORY_ANALYSIS_GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['provider', 'model', 'source', 'speakerSuggestions', 'characterSuggestions'],
  properties: {
    provider: { type: 'STRING' },
    model: { type: 'STRING' },
    source: { type: 'STRING', enum: ['ai'] },
    speakerSuggestions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['quoteId', 'speaker', 'characterId'],
        properties: {
          quoteId: { type: 'STRING' },
          speaker: { type: 'STRING', nullable: true },
          characterId: { type: 'STRING', nullable: true },
          confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
          addressee: { type: 'STRING', nullable: true },
          addresseeCharacterId: { type: 'STRING', nullable: true },
          addresseeConfidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
          rationale: { type: 'STRING' },
        },
      },
    },
    characterSuggestions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['characterId', 'mainName'],
        properties: {
          characterId: { type: 'STRING' },
          mainName: { type: 'STRING' },
          aliases: { type: 'ARRAY', items: { type: 'STRING' } },
          descriptionSoFar: { type: 'STRING' },
          mergeWithCharacterId: { type: 'STRING', nullable: true },
          splitFromCharacterId: { type: 'STRING', nullable: true },
        },
      },
    },
  },
} as const;

export function stripMarkdownCodeFences(text: string): string {
  const trimmed = text.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
  if (fencedMatch) {
    return fencedMatch[1]!.trim();
  }
  return trimmed;
}

export interface ParseStoryAnalysisJsonOptions {
  readonly provider: SelectableAiProviderId;
  readonly stopReason?: string | null | undefined;
  readonly apiKey?: string | null | undefined;
  readonly createError?: (
    code: TextAiProviderErrorCode,
    message: string,
    apiKey?: string | null,
  ) => Error;
}

/**
 * Shared strict JSON parser and validator for all text AI providers.
 * Treats all model output as untrusted text and rejects anything that does not
 * match `validateAiStoryAnalysisResponse` and the expected `provider`.
 */
export function parseAndValidateStoryAnalysisJson(
  rawText: string,
  options: ParseStoryAnalysisJsonOptions,
): AiStoryAnalysisResponse {
  const { provider, stopReason, apiKey } = options;
  const providerName = getTextAiProviderDisplayName(provider);
  const makeError =
    options.createError ??
    ((code: TextAiProviderErrorCode, message: string) =>
      new TextAiProviderError(code, message, { provider, apiKey }));

  const jsonText = stripMarkdownCodeFences(rawText);

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    if (stopReason === 'max_tokens' || stopReason === 'length' || stopReason === 'MAX_TOKENS') {
      throw makeError(
        'INVALID_RESPONSE',
        `${providerName} reached the output token limit before finishing the JSON response.`,
        apiKey,
      );
    }
    throw makeError(
      'INVALID_RESPONSE',
      `${providerName} returned an invalid answer (not valid JSON).`,
      apiKey,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw makeError(
      'INVALID_RESPONSE',
      `${providerName} returned an invalid answer (expected a JSON object).`,
      apiKey,
    );
  }

  let validated: AiStoryAnalysisResponse;
  try {
    validated = validateAiStoryAnalysisResponse(parsed);
  } catch {
    throw makeError(
      'INVALID_RESPONSE',
      `${providerName} returned an invalid answer that did not match the expected story analysis format.`,
      apiKey,
    );
  }

  if (validated.provider !== provider) {
    throw makeError(
      'INVALID_RESPONSE',
      `${providerName} returned an invalid answer with an unexpected provider value.`,
      apiKey,
    );
  }

  return validated;
}

function extractErrorType(bodyText: string): {
  readonly type: string;
  readonly code: string;
  readonly status: string;
  readonly message: string;
} {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const errObj =
      parsed?.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)
        ? (parsed.error as Record<string, unknown>)
        : parsed;
    return {
      type: typeof errObj.type === 'string' ? errObj.type : '',
      code: typeof errObj.code === 'string' ? errObj.code : '',
      status: typeof errObj.status === 'string' ? errObj.status : '',
      message: typeof errObj.message === 'string' ? errObj.message : '',
    };
  } catch {
    return { type: '', code: '', status: '', message: '' };
  }
}

export function classifyTextAiHttpError(
  provider: SelectableAiProviderId,
  status: number,
  bodyText: string,
  apiKey?: string | null,
): TextAiProviderError {
  const providerName = getTextAiProviderDisplayName(provider);
  const details = extractErrorType(bodyText);
  const combined = `${details.type} ${details.code} ${details.status} ${details.message}`.toLowerCase();

  if (status === 401) {
    return new TextAiProviderError(
      'BAD_KEY',
      `${providerName} rejected your API key (401). Check that the key is valid and active, then try again.`,
      { provider, status, apiKey },
    );
  }

  if (provider === 'google' && status === 400 && /api.?key|api_key_invalid/.test(combined)) {
    return new TextAiProviderError(
      'BAD_KEY',
      `${providerName} rejected your API key (400). Check that the key is valid and active, then try again.`,
      { provider, status, apiKey },
    );
  }

  if (status === 403) {
    return new TextAiProviderError(
      'BAD_KEY',
      `${providerName} denied access for this API key (403). Check your key permissions and try again.`,
      { provider, status, apiKey },
    );
  }

  if (
    status === 429 ||
    details.type === 'rate_limit_error' ||
    details.code === 'rate_limit_exceeded' ||
    details.status === 'RESOURCE_EXHAUSTED'
  ) {
    return new TextAiProviderError(
      'RATE_LIMIT',
      `${providerName} rate limit reached (429). Wait a moment and try again.`,
      { provider, status, apiKey },
    );
  }

  if (status === 529 || status === 503 || details.type === 'overloaded_error' || details.status === 'UNAVAILABLE') {
    return new TextAiProviderError(
      'OVERLOADED',
      `${providerName} is temporarily overloaded. Wait a moment and try again.`,
      { provider, status, apiKey },
    );
  }

  return new TextAiProviderError(
    'HTTP_ERROR',
    `${providerName} request failed (HTTP ${status}). Please try again.`,
    { provider, status, apiKey },
  );
}

export async function postTextAiJson(params: {
  readonly provider: SelectableAiProviderId;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
  readonly apiKey?: string | null;
  readonly timeoutMs: number;
  readonly maxResponseBytes?: number;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl: typeof globalThis.fetch;
}): Promise<unknown> {
  const { provider, url, headers, body, apiKey, timeoutMs, signal, fetchImpl } = params;
  const maxResponseBytes = normalizePositiveInt(
    params.maxResponseBytes,
    MAX_TEXT_AI_RESPONSE_BYTES,
    4 * 1_048_576,
  );
  const providerName = getTextAiProviderDisplayName(provider);
  const expectedOrigin = new URL(url).origin;

  if (signal?.aborted) {
    throw new TextAiProviderError('ABORTED', `The ${providerName} request was canceled.`, {
      provider,
      apiKey,
    });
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
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    });
  } catch (err) {
    if (timedOut) {
      throw new TextAiProviderError(
        'TIMEOUT',
        `The request to ${providerName} timed out. Check your connection and try again.`,
        { provider, apiKey },
      );
    }
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new TextAiProviderError('ABORTED', `The ${providerName} request was canceled.`, {
        provider,
        apiKey,
      });
    }
    if (err instanceof Error && /redirect/i.test(err.message)) {
      throw new TextAiProviderError(
        'REDIRECT_BLOCKED',
        `Blocked a redirect from ${providerName} so your API key and book text are never sent to another server.`,
        { provider, apiKey },
      );
    }
    const offlineMessage =
      provider === 'local'
        ? `Could not reach ${providerName}. Check that your local server (Ollama or LM Studio) is running on the configured port with CORS enabled.`
        : `Could not reach ${providerName} because you appear to be offline or the network request failed. Check your connection and try again.`;
    throw new TextAiProviderError('OFFLINE', offlineMessage, { provider, apiKey });
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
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
    throw new TextAiProviderError(
      'REDIRECT_BLOCKED',
      `Blocked a redirect from ${providerName} so your API key and book text are never sent to another server.`,
      { provider, status: response.status, apiKey },
    );
  }

  const contentLengthHeader =
    typeof response.headers?.get === 'function' ? response.headers.get('content-length') : null;
  if (contentLengthHeader !== null) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxResponseBytes) {
      throw new TextAiProviderError(
        'INVALID_RESPONSE',
        `${providerName} returned a response larger than Katha's size limit.`,
        { provider, status: response.status, apiKey },
      );
    }
  }

  let responseText: string;
  try {
    responseText = await response.text();
  } catch {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `Could not read the response from ${providerName}.`,
      { provider, status: response.status, apiKey },
    );
  }

  const responseBytes = new TextEncoder().encode(responseText).byteLength;
  if (responseBytes > maxResponseBytes) {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned a response larger than Katha's size limit.`,
      { provider, status: response.status, apiKey },
    );
  }

  if (!response.ok) {
    throw classifyTextAiHttpError(provider, response.status, responseText, apiKey);
  }

  try {
    return JSON.parse(responseText) as unknown;
  } catch {
    throw new TextAiProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an invalid answer (response was not valid JSON).`,
      { provider, status: response.status, apiKey },
    );
  }
}
