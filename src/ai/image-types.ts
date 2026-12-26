// Pure, erasable TypeScript contract for optional reader-chosen image providers.
// Keep this module free of non-erasable TypeScript syntax (enums, namespaces,
// constructor parameter properties) so Node 22 can import it directly without a build step.

import type { AiProviderRequestOptions } from './types';

export type SelectableImageProviderId = 'openai' | 'google' | 'stability';
export type ImageProviderId = SelectableImageProviderId | 'fixture';

export type SceneIllustrationSize = '512x512' | '768x1024' | '1024x768' | '1024x1024';

export type SceneIllustrationMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';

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
