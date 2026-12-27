import defaultFixtureData from '../../test/fixtures/ai/sample-scene-illustrations.json';
import type {
  ImageProvider,
  ImageProviderId,
  SceneIllustrationMimeType,
  SceneIllustrationRequest,
  SceneIllustrationResponse,
} from './image-types';
import {
  MAX_SCENE_ILLUSTRATION_BYTES,
  isImageProviderId,
  isSceneIllustrationMimeType,
  matchesIllustrationMagicBytes,
} from './image-types';
import type { AiProviderRequestOptions } from './types';

export interface RecordedImageFixturePayload {
  readonly id?: string;
  readonly description?: string;
  readonly provider: ImageProviderId;
  readonly model: string;
  readonly source: 'ai';
  readonly mimeType: SceneIllustrationMimeType;
  readonly imageBase64: string;
  readonly promptUsed?: string;
}

export interface RecordedImageFixture {
  readonly id: string;
  readonly description?: string;
  readonly requestKey: string;
  readonly response: RecordedImageFixturePayload;
}

export interface FixtureImageProviderOptions {
  readonly displayName?: string;
  /** Optional fallback fixture used when no exact `requestKey` matches. */
  readonly fallbackFixture?: RecordedImageFixturePayload;
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Computes a deterministic, synchronous request key from a canonicalized
 * `SceneIllustrationRequest`.
 */
export function computeImageRequestKey(request: SceneIllustrationRequest): string {
  const canonical = JSON.stringify({
    sceneDescription: request.sceneDescription.trim(),
    styleHint: request.styleHint?.trim() ?? '',
    size: request.size,
  });
  const hi = fnv1a32(canonical, 0x811c9dc5).toString(16).padStart(8, '0');
  const lo = fnv1a32(canonical, 0x9e3779b9).toString(16).padStart(8, '0');
  return `img-${hi}${lo}`;
}

/**
 * Decodes a base64 string into a fresh `Uint8Array` without Node-only APIs so
 * it works identically in browsers and Node 22.
 */
export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (cleaned.length === 0) {
    throw new Error('Invalid image fixture: imageBase64 must be a non-empty base64 string.');
  }
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  // Fallback for environments without global atob
  const bufferCtor = (globalThis as { Buffer?: { from(str: string, enc: string): Uint8Array } }).Buffer;
  if (bufferCtor) {
    const decoded = bufferCtor.from(cleaned, 'base64');
    return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength).slice();
  }
  throw new Error('Base64 decoding is unavailable in this environment.');
}

export function buildSceneIllustrationPrompt(request: SceneIllustrationRequest): string {
  const description = request.sceneDescription.trim();
  const style = request.styleHint?.trim();
  if (style && style.length > 0) {
    return `${description} (Style: ${style}; size: ${request.size})`;
  }
  return `${description} (Size: ${request.size})`;
}

/**
 * Validates and clones a `SceneIllustrationResponse` so malformed fixtures or
 * future provider payloads fail loudly with clear errors.
 */
export function validateSceneIllustrationResponse(value: unknown): SceneIllustrationResponse {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid scene illustration response: expected an object.');
  }
  const record = value as Record<string, unknown>;
  if (!isImageProviderId(record.provider)) {
    throw new Error('Invalid scene illustration response: unsupported provider.');
  }
  if (typeof record.model !== 'string' || record.model.trim().length === 0) {
    throw new Error('Invalid scene illustration response: model must be a non-empty string.');
  }
  if (record.source !== 'ai') {
    throw new Error('Invalid scene illustration response: source must be "ai".');
  }
  if (!isSceneIllustrationMimeType(record.mimeType)) {
    throw new Error('Invalid scene illustration response: unsupported mimeType.');
  }
  if (!(record.imageBytes instanceof Uint8Array) || record.imageBytes.byteLength === 0) {
    throw new Error('Invalid scene illustration response: imageBytes must be a non-empty Uint8Array.');
  }
  if (record.imageBytes.byteLength > MAX_SCENE_ILLUSTRATION_BYTES) {
    throw new Error(
      `Invalid scene illustration response: imageBytes exceeds the ${MAX_SCENE_ILLUSTRATION_BYTES} byte limit.`,
    );
  }
  if (!matchesIllustrationMagicBytes(record.imageBytes, record.mimeType)) {
    throw new Error(
      `Invalid scene illustration response: imageBytes do not match expected ${record.mimeType} signature.`,
    );
  }
  if (typeof record.promptUsed !== 'string' || record.promptUsed.trim().length === 0) {
    throw new Error('Invalid scene illustration response: promptUsed must be a non-empty string.');
  }

  return {
    provider: record.provider,
    model: record.model.trim(),
    source: 'ai',
    mimeType: record.mimeType,
    imageBytes: record.imageBytes.slice(),
    promptUsed: record.promptUsed.trim(),
  };
}

function hydrateFixturePayload(
  payload: RecordedImageFixturePayload,
  request: SceneIllustrationRequest,
): SceneIllustrationResponse {
  const imageBytes = base64ToBytes(payload.imageBase64);
  const promptUsed =
    typeof payload.promptUsed === 'string' && payload.promptUsed.trim().length > 0
      ? payload.promptUsed.trim()
      : buildSceneIllustrationPrompt(request);

  return validateSceneIllustrationResponse({
    provider: payload.provider,
    model: payload.model,
    source: payload.source,
    mimeType: payload.mimeType,
    imageBytes,
    promptUsed,
  });
}

function createAbortError(): Error {
  const err = new Error('Scene illustration request was aborted.');
  err.name = 'AbortError';
  return err;
}

/**
 * Creates a deterministic, offline `ImageProvider` backed by recorded fixtures.
 * Never performs any network request.
 */
export function createFixtureImageProvider(
  fixtures: readonly RecordedImageFixture[],
  options: FixtureImageProviderOptions = {},
): ImageProvider {
  const byRequestKey = new Map<string, RecordedImageFixturePayload>();

  for (const fixture of fixtures) {
    if (!fixture || typeof fixture.requestKey !== 'string' || fixture.requestKey.trim().length === 0) {
      throw new Error('Recorded image fixture must have a non-empty requestKey.');
    }
    if (byRequestKey.has(fixture.requestKey)) {
      throw new Error(`Duplicate recorded image fixture for requestKey "${fixture.requestKey}".`);
    }
    // Validate base64 and fields eagerly
    base64ToBytes(fixture.response.imageBase64);
    byRequestKey.set(fixture.requestKey, fixture.response);
  }

  if (options.fallbackFixture) {
    base64ToBytes(options.fallbackFixture.imageBase64);
  }

  return {
    id: 'fixture',
    displayName: options.displayName ?? 'Recorded Fixture Image Provider',
    async generateSceneIllustration(
      request: SceneIllustrationRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<SceneIllustrationResponse> {
      if (requestOptions?.signal?.aborted) {
        throw createAbortError();
      }
      const trimmedDescription = request.sceneDescription.trim();
      if (trimmedDescription.length === 0) {
        throw new Error('Scene description must be non-empty.');
      }

      const key = computeImageRequestKey(request);
      const matched = byRequestKey.get(key) ?? options.fallbackFixture;
      if (!matched) {
        throw new Error(`No recorded image fixture found for request key "${key}".`);
      }
      return hydrateFixturePayload(matched, request);
    },
  };
}

/**
 * Creates the default offline recorded-fixture image provider backed by
 * `test/fixtures/ai/sample-scene-illustrations.json`. Never performs any network call.
 */
export function createDefaultFixtureImageProvider(
  options: { readonly providerOverride?: ImageProviderId; readonly modelOverride?: string } = {},
): ImageProvider {
  const rawFallback = defaultFixtureData.defaultFixture as RecordedImageFixturePayload;
  const fallback: RecordedImageFixturePayload = {
    ...rawFallback,
    provider: options.providerOverride ?? rawFallback.provider,
    model: options.modelOverride ?? rawFallback.model,
  };
  const fixtures = (defaultFixtureData.fixtures ?? []) as readonly RecordedImageFixture[];
  return createFixtureImageProvider(fixtures, { fallbackFixture: fallback });
}
