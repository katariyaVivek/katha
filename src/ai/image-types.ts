// Pure, erasable TypeScript contract for optional reader-chosen image providers.
// Keep this module free of non-erasable TypeScript syntax (enums, namespaces,
// constructor parameter properties) so Node 22 can import it directly without a build step.

import type { AiProviderRequestOptions } from './types';

export type SelectableImageProviderId = 'openai' | 'google' | 'stability';
export type ImageProviderId = SelectableImageProviderId | 'fixture';

export type SceneIllustrationSize = '512x512' | '768x1024' | '1024x768' | '1024x1024';

export const ALLOWED_ILLUSTRATION_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export type SceneIllustrationMimeType = (typeof ALLOWED_ILLUSTRATION_MIME_TYPES)[number];

/** Maximum allowed decoded byte size for a single scene illustration (10 MiB). */
export const MAX_SCENE_ILLUSTRATION_BYTES = 10 * 1024 * 1024;

export function isSceneIllustrationMimeType(value: unknown): value is SceneIllustrationMimeType {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/webp';
}

export function matchesIllustrationMagicBytes(
  bytes: Uint8Array,
  mimeType: SceneIllustrationMimeType,
): boolean {
  if (mimeType === 'image/png') {
    return (
      bytes.byteLength >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mimeType === 'image/jpeg') {
    return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    return (
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  return false;
}

export interface ImageModelOption {
  readonly id: string;
  readonly label: string;
}

export interface ImageProviderOption {
  readonly id: SelectableImageProviderId;
  readonly label: string;
  readonly hostLabel: string;
  readonly keyPlaceholder: string;
  readonly defaultModel: string;
  readonly models: readonly ImageModelOption[];
}

export const IMAGE_PROVIDER_OPTIONS: readonly ImageProviderOption[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    hostLabel: 'OpenAI (api.openai.com)',
    keyPlaceholder: 'sk-...',
    defaultModel: 'gpt-image-1',
    models: [
      { id: 'gpt-image-1', label: 'GPT Image 1' },
      { id: 'dall-e-3', label: 'DALL-E 3' },
    ],
  },
  {
    id: 'google',
    label: 'Google Imagen',
    hostLabel: 'Google (generativelanguage.googleapis.com)',
    keyPlaceholder: 'AIza...',
    defaultModel: 'imagen-3.0-generate-002',
    models: [
      { id: 'imagen-3.0-generate-002', label: 'Imagen 3' },
      { id: 'imagen-3.0-fast-generate-001', label: 'Imagen 3 Fast' },
    ],
  },
  {
    id: 'stability',
    label: 'Stability AI',
    hostLabel: 'Stability AI (api.stability.ai)',
    keyPlaceholder: 'sk-...',
    defaultModel: 'stable-image-core',
    models: [
      { id: 'stable-image-core', label: 'Stable Image Core' },
      { id: 'stable-image-ultra', label: 'Stable Image Ultra' },
    ],
  },
];

export const DEFAULT_IMAGE_PROVIDER: SelectableImageProviderId = 'openai';
export const DEFAULT_IMAGE_MODEL = 'gpt-image-1';
export const DEFAULT_SCENE_ILLUSTRATION_SIZE: SceneIllustrationSize = '1024x1024';

export function isSelectableImageProviderId(value: unknown): value is SelectableImageProviderId {
  return value === 'openai' || value === 'google' || value === 'stability';
}

export function isImageProviderId(value: unknown): value is ImageProviderId {
  return isSelectableImageProviderId(value) || value === 'fixture';
}

export function normalizeImageProvider(value: unknown): SelectableImageProviderId {
  return isSelectableImageProviderId(value) ? value : DEFAULT_IMAGE_PROVIDER;
}

export function getImageProviderOption(provider: SelectableImageProviderId): ImageProviderOption {
  return IMAGE_PROVIDER_OPTIONS.find((item) => item.id === provider) ?? IMAGE_PROVIDER_OPTIONS[0]!;
}

export function getImageModelsForProvider(provider: SelectableImageProviderId): readonly ImageModelOption[] {
  return getImageProviderOption(provider).models;
}

export const MAX_IMAGE_MODEL_LENGTH = 160;

export function normalizeImageModelForProvider(
  provider: SelectableImageProviderId,
  model: unknown,
): string {
  const option = getImageProviderOption(provider);
  if (typeof model === 'string') {
    const trimmed = model.trim();
    if (option.models.some((m) => m.id === trimmed)) {
      return trimmed;
    }
  }
  return option.defaultModel;
}

/**
 * Normalizes a reader-selected image model ID for providers that support
 * dynamically fetched or custom model IDs (`openai`, `google`), while keeping
 * `stability` restricted to its static catalog models.
 */
export function normalizeSelectableImageModel(
  provider: SelectableImageProviderId,
  model: unknown,
): string {
  if (provider === 'stability') {
    return normalizeImageModelForProvider(provider, model);
  }
  const option = getImageProviderOption(provider);
  if (typeof model === 'string') {
    const trimmed = model.trim();
    if (trimmed.length > 0 && trimmed.length <= MAX_IMAGE_MODEL_LENGTH) {
      return trimmed;
    }
  }
  return option.defaultModel;
}

export function getImageProviderDisplayName(provider: ImageProviderId): string {
  if (provider === 'fixture') {
    return 'Recorded Fixture Image Provider';
  }
  return getImageProviderOption(provider).label;
}

/**
 * Input sent to an optional reader-chosen image provider.
 *
 * No-spoiler invariant: `sceneDescription` must be built strictly from the
 * book's own text up to the reader's current position.
 */
export interface SceneIllustrationRequest {
  /** Short scene description written strictly from text up to the reader's position. */
  readonly sceneDescription: string;
  /** Optional artistic style hint (for example, `'book-illustration'`). */
  readonly styleHint?: string;
  /** Requested output image dimensions. */
  readonly size: SceneIllustrationSize;
}

export interface SceneIllustrationResponse {
  readonly provider: ImageProviderId;
  readonly model: string;
  /** Always `'ai'` so callers mark AI output honestly per PRODUCT.md. */
  readonly source: 'ai';
  readonly mimeType: SceneIllustrationMimeType;
  /** Encoded image bytes (for example PNG or WebP). */
  readonly imageBytes: Uint8Array;
  /** Exact prompt sent to or used by the image provider. */
  readonly promptUsed: string;
}

export interface ImageProvider {
  readonly id: ImageProviderId;
  readonly displayName: string;
  generateSceneIllustration(
    request: SceneIllustrationRequest,
    options?: AiProviderRequestOptions,
  ): Promise<SceneIllustrationResponse>;
}
