import { base64ToBytes, validateSceneIllustrationResponse } from './fixture-image-provider';
import {
  AiHttpTransportError,
  MAX_IMAGE_AI_RESPONSE_BYTES,
  MAX_TEXT_AI_RESPONSE_BYTES,
  fetchBoundedJson,
  sanitizeAiModelName,
} from './http-transport.ts';
import {
  MAX_SCENE_ILLUSTRATION_BYTES,
  getImageModelsForProvider,
  getImageProviderDisplayName,
  isSceneIllustrationMimeType,
  matchesIllustrationMagicBytes,
  normalizeImageModelForProvider,
  normalizeImageProvider,
  normalizeSelectableImageModel,
  type ImageModelOption,
  type ImageProvider,
  type SceneIllustrationMimeType,
  type SceneIllustrationRequest,
  type SceneIllustrationResponse,
  type SceneIllustrationSize,
  type SelectableImageProviderId,
} from './image-types';
import type { AiProviderRequestOptions } from './types';

export const OPENAI_IMAGES_URL = 'https://api.openai.com/v1/images/generations';
export const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
export const GOOGLE_IMAGEN_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const STABILITY_GENERATE_CORE_URL = 'https://api.stability.ai/v2beta/stable-image/generate/core';
export const STABILITY_GENERATE_ULTRA_URL = 'https://api.stability.ai/v2beta/stable-image/generate/ultra';
export const STABILITY_ACCOUNT_URL = 'https://api.stability.ai/v1/user/account';

export const ALLOWED_IMAGE_PROVIDER_ORIGINS = [
  'https://api.openai.com',
  'https://generativelanguage.googleapis.com',
  'https://api.stability.ai',
] as const;

export { MAX_IMAGE_AI_RESPONSE_BYTES };

export const DEFAULT_IMAGE_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_IMAGE_TEST_KEY_TIMEOUT_MS = 15_000;

export type ImageProviderErrorCode =
  | 'ILLUSTRATIONS_DISABLED'
  | 'MISSING_API_KEY'
  | 'REDIRECT_BLOCKED'
  | 'BAD_KEY'
  | 'QUOTA'
  | 'CONTENT_REFUSED'
  | 'OFFLINE'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'ABORTED'
  | 'HTTP_ERROR';

const KEY_TOKEN_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /AIza[A-Za-z0-9_-]{10,}/g,
  /Bearer\s+[A-Za-z0-9._-]{8,}/gi,
];

/**
 * Removes any occurrence of the reader's image provider API key (or common key
 * token shapes) from text before it can appear in errors, UI announcements, or logs.
 */
export function redactImageApiKey(text: string, apiKey?: string | null): string {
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

export class ImageProviderError extends Error {
  readonly code: ImageProviderErrorCode;
  readonly provider?: SelectableImageProviderId;
  readonly status?: number;

  constructor(
    code: ImageProviderErrorCode,
    message: string,
    options?: {
      readonly provider?: SelectableImageProviderId | undefined;
      readonly status?: number | undefined;
      readonly apiKey?: string | null | undefined;
    },
  ) {
    super(redactImageApiKey(message, options?.apiKey));
    this.name = code === 'ABORTED' ? 'AbortError' : 'ImageProviderError';
    this.code = code;
    if (options?.provider !== undefined) {
      this.provider = options.provider;
    }
    if (options?.status !== undefined) {
      this.status = options.status;
    }
  }
}

export interface BrowserImageProviderBaseOptions {
  /** Must be `true` for `generateSceneIllustration` to contact the provider. */
  readonly enabled: boolean;
  /** The reader's API key from browser-only storage. */
  readonly apiKey: string | null;
  /** Model ID for the chosen provider. */
  readonly model?: string;
  /** Request timeout in milliseconds. Defaults to `60_000`. */
  readonly timeoutMs?: number;
  /** Optional display name override. */
  readonly displayName?: string;
  /** Optional `fetch` implementation for dependency injection in tests. */
  readonly fetch?: typeof globalThis.fetch;
}

export interface BrowserImageProviderOptions extends BrowserImageProviderBaseOptions {
  readonly provider: SelectableImageProviderId;
}

export interface TestImageProviderApiKeyOptions {
  readonly provider: SelectableImageProviderId;
  readonly apiKey: string | null;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetch?: typeof globalThis.fetch;
}

export interface TestImageProviderApiKeyResult {
  readonly ok: true;
  readonly provider: SelectableImageProviderId;
  readonly model: string;
}

export interface ListImageProviderModelsOptions {
  readonly provider: SelectableImageProviderId;
  readonly apiKey: string | null;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetch?: typeof globalThis.fetch;
}

function normalizePositiveInt(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(value), max);
}

/**
 * Builds the spoiler-free prompt sent to an image provider strictly from
 * `request.sceneDescription` (built from text up to the reader's position)
 * plus optional `request.styleHint`.
 */
export function buildProviderScenePrompt(request: SceneIllustrationRequest): string {
  const description = request.sceneDescription.trim();
  const style = request.styleHint?.trim();
  if (style && style.length > 0) {
    return `${description} Style: ${style}.`;
  }
  return description;
}

function assertProviderReady(
  provider: SelectableImageProviderId,
  enabled: boolean,
  rawApiKey: string | null,
  request: SceneIllustrationRequest,
): { readonly apiKey: string; readonly prompt: string } {
  const apiKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
  const providerName = getImageProviderDisplayName(provider);
  if (!enabled) {
    throw new ImageProviderError(
      'ILLUSTRATIONS_DISABLED',
      'Scene illustrations are turned off. Enable scene illustrations in Settings › AI › Illustrations first.',
      { provider, apiKey },
    );
  }
  if (apiKey.length === 0) {
    throw new ImageProviderError(
      'MISSING_API_KEY',
      `No ${providerName} API key is saved. Save a key in Settings › AI › Illustrations first.`,
      { provider },
    );
  }
  const prompt = buildProviderScenePrompt(request);
  if (prompt.length === 0) {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      'Scene description is empty. Open a chapter with text before illustrating a scene.',
      { provider, apiKey },
    );
  }
  return { apiKey, prompt };
}

function extractErrorDetails(bodyText: string): {
  readonly code: string;
  readonly type: string;
  readonly status: string;
  readonly message: string;
} {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const errObj =
      parsed.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)
        ? (parsed.error as Record<string, unknown>)
        : parsed;
    const errorsArray = Array.isArray(parsed.errors)
      ? parsed.errors.filter((item): item is string => typeof item === 'string').join(' ')
      : '';
    return {
      code: typeof errObj.code === 'string' ? errObj.code : '',
      type: typeof errObj.type === 'string' ? errObj.type : typeof parsed.name === 'string' ? parsed.name : '',
      status: typeof errObj.status === 'string' ? errObj.status : '',
      message:
        typeof errObj.message === 'string'
          ? errObj.message
          : errorsArray || (typeof parsed.message === 'string' ? parsed.message : ''),
    };
  } catch {
    return { code: '', type: '', status: '', message: bodyText };
  }
}

function classifyProviderHttpError(
  provider: SelectableImageProviderId,
  status: number,
  bodyText: string,
  apiKey: string,
): ImageProviderError {
  const providerName = getImageProviderDisplayName(provider);
  const details = extractErrorDetails(bodyText);
  const combined = `${details.code} ${details.type} ${details.status} ${details.message}`.toLowerCase();

  if (status === 401) {
    return new ImageProviderError(
      'BAD_KEY',
      `${providerName} rejected your API key (401). Check that the key is valid and active, then try again.`,
      { provider, status, apiKey },
    );
  }

  if (provider === 'google' && status === 400 && /api.?key|api_key_invalid/.test(combined)) {
    return new ImageProviderError(
      'BAD_KEY',
      `${providerName} rejected your API key (400). Check that the key is valid and active, then try again.`,
      { provider, status, apiKey },
    );
  }

  if (
    provider === 'stability' &&
    status === 403 &&
    /content|moderation|flagged|nsfw|safety|filtered/.test(combined)
  ) {
    return new ImageProviderError(
      'CONTENT_REFUSED',
      `${providerName} refused to generate this scene because of its content policy. Try a different passage.`,
      { provider, status, apiKey },
    );
  }

  if (status === 403) {
    return new ImageProviderError(
      'BAD_KEY',
      `${providerName} denied access for this API key (403). Check your key permissions and try again.`,
      { provider, status, apiKey },
    );
  }

  if (
    status === 429 ||
    status === 402 ||
    details.code === 'insufficient_quota' ||
    details.code === 'rate_limit_exceeded' ||
    details.status === 'RESOURCE_EXHAUSTED' ||
    /quota|billing|insufficient.?credits|rate.?limit/.test(combined)
  ) {
    return new ImageProviderError(
      'QUOTA',
      `${providerName} quota or rate limit reached (${status}). Check your account billing or wait a moment and try again.`,
      { provider, status, apiKey },
    );
  }

  if (
    details.code === 'content_policy_violation' ||
    details.type === 'image_generation_user_error' ||
    /content.?policy|safety|moderation|refused|blocked|filtered|prohibited|responsible ai|rai/.test(combined)
  ) {
    return new ImageProviderError(
      'CONTENT_REFUSED',
      `${providerName} refused to generate this scene because of its content policy. Try a different passage.`,
      { provider, status, apiKey },
    );
  }

  return new ImageProviderError(
    'HTTP_ERROR',
    `${providerName} request failed (HTTP ${status}). Please try again.`,
    { provider, status, apiKey },
  );
}

async function performProviderJsonFetch(params: {
  readonly provider: SelectableImageProviderId;
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Record<string, string>;
  readonly body?: string | FormData;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly maxResponseBytes?: number;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl: typeof globalThis.fetch;
}): Promise<unknown> {
  const { provider, url, method, headers, body, apiKey, timeoutMs, signal, fetchImpl } = params;
  const maxResponseBytes = normalizePositiveInt(
    params.maxResponseBytes,
    MAX_TEXT_AI_RESPONSE_BYTES,
    MAX_IMAGE_AI_RESPONSE_BYTES,
  );
  const providerName = getImageProviderDisplayName(provider);

  try {
    const result = await fetchBoundedJson({
      url,
      method,
      headers,
      body,
      timeoutMs,
      maxResponseBytes,
      signal,
      fetchImpl,
    });
    if (!result.ok) {
      throw classifyProviderHttpError(provider, result.status, result.bodyText, apiKey);
    }
    return result.data;
  } catch (err) {
    if (err instanceof ImageProviderError) {
      throw err;
    }
    if (err instanceof AiHttpTransportError) {
      if (err.code === 'TIMEOUT') {
        throw new ImageProviderError(
          'TIMEOUT',
          `The request to ${providerName} timed out. Check your connection and try again.`,
          { provider, apiKey },
        );
      }
      if (err.code === 'ABORTED') {
        throw new ImageProviderError('ABORTED', `The ${providerName} request was canceled.`, {
          provider,
          apiKey,
        });
      }
      if (err.code === 'REDIRECT_BLOCKED') {
        throw new ImageProviderError(
          'REDIRECT_BLOCKED',
          `Blocked a redirect from ${providerName} so your API key and prompt are never sent to another server.`,
          { provider, status: err.status, apiKey },
        );
      }
      if (err.code === 'RESPONSE_TOO_LARGE') {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          `${providerName} returned a response larger than Katha's size limit.`,
          { provider, status: err.status, apiKey },
        );
      }
      if (err.code === 'BODY_READ_ERROR') {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          `Could not read the response from ${providerName}.`,
          { provider, status: err.status, apiKey },
        );
      }
      if (err.code === 'INVALID_JSON') {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          `${providerName} returned an unexpected response (not valid JSON).`,
          { provider, status: err.status, apiKey },
        );
      }
      throw new ImageProviderError(
        'OFFLINE',
        `Could not reach ${providerName} because you appear to be offline or the network request failed. Check your connection and try again.`,
        { provider, apiKey },
      );
    }
    throw err;
  }
}

function mapOpenAiSize(size: SceneIllustrationSize, model: string): string {
  if (size === '768x1024') {
    return model === 'dall-e-3' ? '1024x1792' : '1024x1536';
  }
  if (size === '1024x768') {
    return model === 'dall-e-3' ? '1792x1024' : '1536x1024';
  }
  return '1024x1024';
}

function mapGoogleAspectRatio(size: SceneIllustrationSize): string {
  if (size === '768x1024') return '3:4';
  if (size === '1024x768') return '4:3';
  return '1:1';
}

function mapStabilityAspectRatio(size: SceneIllustrationSize): string {
  if (size === '768x1024') return '4:5';
  if (size === '1024x768') return '5:4';
  return '1:1';
}

const MAX_SCENE_ILLUSTRATION_BASE64_LENGTH = Math.ceil(MAX_SCENE_ILLUSTRATION_BYTES / 3) * 4;

function normalizeMimeType(
  provider: SelectableImageProviderId,
  raw: unknown,
  apiKey: string,
): SceneIllustrationMimeType {
  if (raw === undefined || raw === null) {
    return 'image/png';
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return 'image/png';
    }
    if (isSceneIllustrationMimeType(trimmed)) {
      return trimmed;
    }
  }
  const providerName = getImageProviderDisplayName(provider);
  throw new ImageProviderError(
    'INVALID_RESPONSE',
    `${providerName} returned an unsupported image format. Only PNG, JPEG, and WebP illustrations are allowed.`,
    { provider, apiKey },
  );
}

function decodeImageBytesOrThrow(
  provider: SelectableImageProviderId,
  base64: unknown,
  mimeType: SceneIllustrationMimeType,
  apiKey: string,
): Uint8Array {
  const providerName = getImageProviderDisplayName(provider);
  if (typeof base64 !== 'string') {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an empty or invalid image payload.`,
      { provider, apiKey },
    );
  }
  const cleaned = base64.replace(/\s+/g, '');
  if (cleaned.length === 0) {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an empty or invalid image payload.`,
      { provider, apiKey },
    );
  }
  if (cleaned.length > MAX_SCENE_ILLUSTRATION_BASE64_LENGTH) {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an image that exceeds the 10 MiB size limit.`,
      { provider, apiKey },
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(cleaned);
  } catch {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned image data that Katha could not decode.`,
      { provider, apiKey },
    );
  }
  if (bytes.byteLength === 0) {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an empty or invalid image payload.`,
      { provider, apiKey },
    );
  }
  if (bytes.byteLength > MAX_SCENE_ILLUSTRATION_BYTES) {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned an image that exceeds the 10 MiB size limit.`,
      { provider, apiKey },
    );
  }
  if (!matchesIllustrationMagicBytes(bytes, mimeType)) {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      `${providerName} returned image data that does not match the expected ${mimeType} format.`,
      { provider, apiKey },
    );
  }
  return bytes;
}

/**
 * Creates a browser-direct OpenAI Images API `ImageProvider` (`https://api.openai.com`).
 * Uses `Authorization: Bearer <key>` header and returns base64-decoded image bytes.
 */
export function createOpenAiImageProvider(options: BrowserImageProviderBaseOptions): ImageProvider {
  const model = normalizeSelectableImageModel('openai', options.model);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_IMAGE_REQUEST_TIMEOUT_MS, 180_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: 'openai',
    displayName: options.displayName ?? getImageProviderDisplayName('openai'),
    async generateSceneIllustration(
      request: SceneIllustrationRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<SceneIllustrationResponse> {
      const { apiKey, prompt } = assertProviderReady('openai', options.enabled, options.apiKey, request);
      const size = mapOpenAiSize(request.size, model);
      const payload: Record<string, unknown> =
        model === 'dall-e-3'
          ? { model, prompt, n: 1, size, response_format: 'b64_json' }
          : { model, prompt, n: 1, size, output_format: 'png' };

      const envelope = await performProviderJsonFetch({
        provider: 'openai',
        url: OPENAI_IMAGES_URL,
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        apiKey,
        timeoutMs,
        maxResponseBytes: MAX_IMAGE_AI_RESPONSE_BYTES,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          'OpenAI returned an unexpected response format.',
          { provider: 'openai', apiKey },
        );
      }
      const data = (envelope as Record<string, unknown>).data;
      if (!Array.isArray(data) || data.length === 0) {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          'OpenAI returned no generated image.',
          { provider: 'openai', apiKey },
        );
      }
      const first = data[0];
      if (!first || typeof first !== 'object' || Array.isArray(first)) {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          'OpenAI returned an invalid image entry.',
          { provider: 'openai', apiKey },
        );
      }
      const imageBytes = decodeImageBytesOrThrow(
        'openai',
        (first as Record<string, unknown>).b64_json,
        'image/png',
        apiKey,
      );

      return validateSceneIllustrationResponse({
        provider: 'openai',
        model,
        source: 'ai',
        mimeType: 'image/png',
        imageBytes,
        promptUsed: prompt,
      });
    },
  };
}

/**
 * Creates a browser-direct Google Imagen (Gemini API) `ImageProvider`
 * (`https://generativelanguage.googleapis.com`).
 * Sends the API key strictly in the `x-goog-api-key` header (never in URLs).
 */
export function createGoogleImagenProvider(options: BrowserImageProviderBaseOptions): ImageProvider {
  const model = normalizeSelectableImageModel('google', options.model);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_IMAGE_REQUEST_TIMEOUT_MS, 180_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: 'google',
    displayName: options.displayName ?? getImageProviderDisplayName('google'),
    async generateSceneIllustration(
      request: SceneIllustrationRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<SceneIllustrationResponse> {
      const { apiKey, prompt } = assertProviderReady('google', options.enabled, options.apiKey, request);
      const url = `${GOOGLE_IMAGEN_API_BASE}/${encodeURIComponent(model)}:predict`;
      const payload = {
        instances: [{ prompt }],
        parameters: {
          sampleCount: 1,
          aspectRatio: mapGoogleAspectRatio(request.size),
        },
      };

      const envelope = await performProviderJsonFetch({
        provider: 'google',
        url,
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        apiKey,
        timeoutMs,
        maxResponseBytes: MAX_IMAGE_AI_RESPONSE_BYTES,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          'Google Imagen returned an unexpected response format.',
          { provider: 'google', apiKey },
        );
      }
      const predictions = (envelope as Record<string, unknown>).predictions;
      if (!Array.isArray(predictions)) {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          'Google Imagen returned a response without predictions.',
          { provider: 'google', apiKey },
        );
      }
      if (predictions.length === 0) {
        throw new ImageProviderError(
          'CONTENT_REFUSED',
          'Google Imagen refused to generate this scene because of its content policy. Try a different passage.',
          { provider: 'google', apiKey },
        );
      }
      const first = predictions[0];
      if (!first || typeof first !== 'object' || Array.isArray(first)) {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          'Google Imagen returned an invalid prediction entry.',
          { provider: 'google', apiKey },
        );
      }
      const prediction = first as Record<string, unknown>;
      if (typeof prediction.raiFilteredReason === 'string' && prediction.raiFilteredReason.trim().length > 0) {
        throw new ImageProviderError(
          'CONTENT_REFUSED',
          'Google Imagen refused to generate this scene because of its content policy. Try a different passage.',
          { provider: 'google', apiKey },
        );
      }
      const mimeType = normalizeMimeType('google', prediction.mimeType, apiKey);
      const imageBytes = decodeImageBytesOrThrow('google', prediction.bytesBase64Encoded, mimeType, apiKey);

      return validateSceneIllustrationResponse({
        provider: 'google',
        model,
        source: 'ai',
        mimeType,
        imageBytes,
        promptUsed: prompt,
      });
    },
  };
}

/**
 * Creates a browser-direct Stability AI `ImageProvider` (`https://api.stability.ai`).
 * Uses `Authorization: Bearer <key>` and `Accept: application/json` headers with a
 * `multipart/form-data` body (`FormData`).
 */
export function createStabilityImageProvider(options: BrowserImageProviderBaseOptions): ImageProvider {
  const model = normalizeImageModelForProvider('stability', options.model);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_IMAGE_REQUEST_TIMEOUT_MS, 180_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    id: 'stability',
    displayName: options.displayName ?? getImageProviderDisplayName('stability'),
    async generateSceneIllustration(
      request: SceneIllustrationRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<SceneIllustrationResponse> {
      const { apiKey, prompt } = assertProviderReady('stability', options.enabled, options.apiKey, request);
      const url = model === 'stable-image-ultra' ? STABILITY_GENERATE_ULTRA_URL : STABILITY_GENERATE_CORE_URL;

      const formData = new FormData();
      formData.append('prompt', prompt);
      formData.append('output_format', 'png');
      formData.append('aspect_ratio', mapStabilityAspectRatio(request.size));

      const envelope = await performProviderJsonFetch({
        provider: 'stability',
        url,
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          accept: 'application/json',
        },
        body: formData,
        apiKey,
        timeoutMs,
        maxResponseBytes: MAX_IMAGE_AI_RESPONSE_BYTES,
        signal: requestOptions?.signal,
        fetchImpl,
      });

      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
        throw new ImageProviderError(
          'INVALID_RESPONSE',
          'Stability AI returned an unexpected response format.',
          { provider: 'stability', apiKey },
        );
      }
      const record = envelope as Record<string, unknown>;
      if (record.finish_reason === 'CONTENT_FILTERED') {
        throw new ImageProviderError(
          'CONTENT_REFUSED',
          'Stability AI refused to generate this scene because of its content policy. Try a different passage.',
          { provider: 'stability', apiKey },
        );
      }
      const imageBytes = decodeImageBytesOrThrow('stability', record.image, 'image/png', apiKey);

      return validateSceneIllustrationResponse({
        provider: 'stability',
        model,
        source: 'ai',
        mimeType: 'image/png',
        imageBytes,
        promptUsed: prompt,
      });
    },
  };
}

/**
 * Factory returning the browser-direct `ImageProvider` for the reader's chosen provider.
 */
export function createBrowserImageProvider(options: BrowserImageProviderOptions): ImageProvider {
  const provider = normalizeImageProvider(options.provider);
  if (provider === 'google') {
    return createGoogleImagenProvider(options);
  }
  if (provider === 'stability') {
    return createStabilityImageProvider(options);
  }
  return createOpenAiImageProvider(options);
}

/**
 * Sends one lightweight metadata/account request to verify the reader's saved
 * image provider API key without generating a billable image.
 * Only call this in direct response to the reader pressing "Test key".
 */
export async function testImageProviderApiKey(
  options: TestImageProviderApiKeyOptions,
): Promise<TestImageProviderApiKeyResult> {
  const provider = normalizeImageProvider(options.provider);
  const providerName = getImageProviderDisplayName(provider);
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  if (apiKey.length === 0) {
    throw new ImageProviderError(
      'MISSING_API_KEY',
      `Save a ${providerName} API key before testing the connection.`,
      { provider },
    );
  }

  const model = normalizeSelectableImageModel(provider, options.model);
  const timeoutMs = normalizePositiveInt(options.timeoutMs, DEFAULT_IMAGE_TEST_KEY_TIMEOUT_MS, 60_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  if (provider === 'openai') {
    const envelope = await performProviderJsonFetch({
      provider,
      url: OPENAI_MODELS_URL,
      method: 'GET',
      headers: {
        authorization: `Bearer ${apiKey}`,
      },
      apiKey,
      timeoutMs,
      signal: options.signal,
      fetchImpl,
    });
    if (
      !envelope ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      !Array.isArray((envelope as Record<string, unknown>).data)
    ) {
      throw new ImageProviderError(
        'INVALID_RESPONSE',
        'OpenAI returned an unexpected response while checking your API key.',
        { provider, apiKey },
      );
    }
    return { ok: true, provider, model };
  }

  if (provider === 'google') {
    const envelope = await performProviderJsonFetch({
      provider,
      url: GOOGLE_IMAGEN_API_BASE,
      method: 'GET',
      headers: {
        'x-goog-api-key': apiKey,
      },
      apiKey,
      timeoutMs,
      signal: options.signal,
      fetchImpl,
    });
    if (
      !envelope ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      !Array.isArray((envelope as Record<string, unknown>).models)
    ) {
      throw new ImageProviderError(
        'INVALID_RESPONSE',
        'Google Imagen returned an unexpected response while checking your API key.',
        { provider, apiKey },
      );
    }
    return { ok: true, provider, model };
  }

  const envelope = await performProviderJsonFetch({
    provider: 'stability',
    url: STABILITY_ACCOUNT_URL,
    method: 'GET',
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
    },
    apiKey,
    timeoutMs,
    signal: options.signal,
    fetchImpl,
  });
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    Array.isArray(envelope) ||
    (typeof (envelope as Record<string, unknown>).id !== 'string' &&
      typeof (envelope as Record<string, unknown>).email !== 'string')
  ) {
    throw new ImageProviderError(
      'INVALID_RESPONSE',
      'Stability AI returned an unexpected response while checking your API key.',
      { provider: 'stability', apiKey },
    );
  }
  return { ok: true, provider: 'stability', model };
}

const MAX_GOOGLE_IMAGE_MODEL_PAGES = 10;
const OPENAI_IMAGE_MODEL_PATTERN = /^(?:gpt-image-|dall-e-)/i;

function finalizeImageModelList(entries: ReadonlyArray<ImageModelOption>): ImageModelOption[] {
  const byId = new Map<string, ImageModelOption>();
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

function isGoogleImageModelEntry(id: string, entry: Record<string, unknown>): boolean {
  const lowerId = id.toLowerCase();
  const methods = Array.isArray(entry.supportedGenerationMethods)
    ? entry.supportedGenerationMethods.filter((m): m is string => typeof m === 'string')
    : [];
  const outputModalities = Array.isArray(entry.outputModalities)
    ? entry.outputModalities.filter((m): m is string => typeof m === 'string').map((m) => m.toUpperCase())
    : [];

  if (lowerId.startsWith('imagen-')) {
    return methods.length === 0 || methods.includes('predict') || methods.includes('generateImages');
  }

  if (methods.includes('generateContent')) {
    if (outputModalities.includes('IMAGE')) {
      return true;
    }
    if (lowerId.startsWith('gemini-') && lowerId.includes('image')) {
      return true;
    }
  }

  return false;
}

/**
 * Fetches available image models for providers that expose a list endpoint
 * (`openai`, `google`). `stability` has no list endpoint and returns its static list
 * without making any network request.
 */
export async function listImageProviderModels(
  options: ListImageProviderModelsOptions,
): Promise<ImageModelOption[]> {
  const provider = normalizeImageProvider(options.provider);
  if (provider === 'stability') {
    return [...getImageModelsForProvider('stability')];
  }

  const providerName = getImageProviderDisplayName(provider);
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  if (apiKey.length === 0) {
    throw new ImageProviderError(
      'MISSING_API_KEY',
      `Save a ${providerName} API key before loading available models.`,
      { provider },
    );
  }

  const timeoutMs = normalizePositiveInt(
    options.timeoutMs,
    DEFAULT_IMAGE_TEST_KEY_TIMEOUT_MS,
    60_000,
  );
  const fetchImpl = options.fetch ?? globalThis.fetch;

  if (provider === 'openai') {
    const envelope = await performProviderJsonFetch({
      provider: 'openai',
      url: OPENAI_MODELS_URL,
      method: 'GET',
      headers: {
        authorization: `Bearer ${apiKey}`,
      },
      apiKey,
      timeoutMs,
      signal: options.signal,
      fetchImpl,
    });
    if (
      !envelope ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      !Array.isArray((envelope as Record<string, unknown>).data)
    ) {
      throw new ImageProviderError(
        'INVALID_RESPONSE',
        'OpenAI returned an unexpected model list format.',
        { provider: 'openai', apiKey },
      );
    }
    const items = (envelope as Record<string, unknown>).data as unknown[];
    const models: ImageModelOption[] = [];
    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        continue;
      }
      const id = sanitizeAiModelName((item as Record<string, unknown>).id, apiKey);
      if (id.length === 0 || !OPENAI_IMAGE_MODEL_PATTERN.test(id)) {
        continue;
      }
      models.push({ id, label: id });
    }
    return finalizeImageModelList(models);
  }

  const collected: ImageModelOption[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | null = null;

  for (let page = 0; page < MAX_GOOGLE_IMAGE_MODEL_PAGES; page += 1) {
    const url =
      pageToken !== null
        ? `${GOOGLE_IMAGEN_API_BASE}?pageToken=${encodeURIComponent(pageToken)}`
        : GOOGLE_IMAGEN_API_BASE;
    const envelope = await performProviderJsonFetch({
      provider: 'google',
      url,
      method: 'GET',
      headers: {
        'x-goog-api-key': apiKey,
      },
      apiKey,
      timeoutMs,
      signal: options.signal,
      fetchImpl,
    });
    if (
      !envelope ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      !Array.isArray((envelope as Record<string, unknown>).models)
    ) {
      throw new ImageProviderError(
        'INVALID_RESPONSE',
        'Google Imagen returned an unexpected model list format.',
        { provider: 'google', apiKey },
      );
    }
    const record = envelope as Record<string, unknown>;
    const items = record.models as unknown[];
    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        continue;
      }
      const entry = item as Record<string, unknown>;
      const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
      const strippedId = sanitizeAiModelName(rawName.replace(/^models\//, ''), apiKey);
      if (strippedId.length === 0 || !isGoogleImageModelEntry(strippedId, entry)) {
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

  return finalizeImageModelList(collected);
}
