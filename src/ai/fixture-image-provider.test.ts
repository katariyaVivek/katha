import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_PROVIDER,
  IMAGE_PROVIDER_OPTIONS,
  computeImageRequestKey,
  createDefaultFixtureImageProvider,
  createFixtureImageProvider,
  getImageModelsForProvider,
  getImageProviderDisplayName,
  normalizeImageModelForProvider,
  normalizeImageProvider,
  validateSceneIllustrationResponse,
  type SceneIllustrationRequest,
} from './index';

const TINY_VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('ImageProvider catalog and normalization', () => {
  it('exposes curated providers and normalizes unknown provider/model ids to safe defaults', () => {
    expect(IMAGE_PROVIDER_OPTIONS.length).toBeGreaterThanOrEqual(3);
    expect(normalizeImageProvider('openai')).toBe('openai');
    expect(normalizeImageProvider('google')).toBe('google');
    expect(normalizeImageProvider('stability')).toBe('stability');
    expect(normalizeImageProvider('unknown')).toBe(DEFAULT_IMAGE_PROVIDER);

    expect(normalizeImageModelForProvider('openai', 'dall-e-3')).toBe('dall-e-3');
    expect(normalizeImageModelForProvider('openai', 'nonexistent')).toBe(DEFAULT_IMAGE_MODEL);
    expect(normalizeImageModelForProvider('google', 'imagen-3.0-fast-generate-001')).toBe(
      'imagen-3.0-fast-generate-001',
    );
    expect(getImageModelsForProvider('stability').length).toBeGreaterThanOrEqual(2);
    expect(getImageProviderDisplayName('openai')).toBe('OpenAI');
    expect(getImageProviderDisplayName('fixture')).toContain('Fixture');
  });
});

describe('createFixtureImageProvider and createDefaultFixtureImageProvider', () => {
  it('computes deterministic request keys and returns cloned image bytes plus promptUsed with zero network calls', async () => {
    const request: SceneIllustrationRequest = {
      sceneDescription: 'Captain Rowan stood at the pier beside Clara Vance as fog rolled over the harbor.',
      styleHint: 'book-illustration',
      size: '1024x1024',
    };

    const key1 = computeImageRequestKey(request);
    const key2 = computeImageRequestKey({ ...request });
    const keyDifferent = computeImageRequestKey({ ...request, size: '512x512' });

    expect(key1).toBe(key2);
    expect(key1).not.toBe(keyDifferent);

    const provider = createFixtureImageProvider([
      {
        id: 'harbor-pier',
        requestKey: key1,
        response: {
          provider: 'fixture',
          model: 'recorded-fixture-v1',
          source: 'ai',
          mimeType: 'image/png',
          imageBase64: TINY_VALID_PNG_BASE64,
        },
      },
    ]);

    const res1 = await provider.generateSceneIllustration(request);
    expect(res1.source).toBe('ai');
    expect(res1.provider).toBe('fixture');
    expect(res1.mimeType).toBe('image/png');
    expect(res1.imageBytes).toBeInstanceOf(Uint8Array);
    // PNG magic header: 0x89 0x50 0x4E 0x47
    expect(Array.from(res1.imageBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(res1.promptUsed).toContain('Captain Rowan stood at the pier');
    expect(res1.promptUsed).toContain('book-illustration');

    // Mutating returned bytes does not corrupt subsequent calls
    res1.imageBytes[0] = 0x00;
    const res2 = await provider.generateSceneIllustration(request);
    expect(res2.imageBytes[0]).toBe(0x89);
  });

  it('rejects missing fixtures when no fallback is provided, and honors AbortSignal', async () => {
    const provider = createFixtureImageProvider([]);
    const request: SceneIllustrationRequest = {
      sceneDescription: 'A quiet lantern on the pier.',
      size: '1024x1024',
    };

    await expect(provider.generateSceneIllustration(request)).rejects.toThrow(/No recorded image fixture/);

    const controller = new AbortController();
    controller.abort();
    await expect(
      provider.generateSceneIllustration(request, { signal: controller.signal }),
    ).rejects.toThrow(/aborted/i);
  });

  it('validates response payloads strictly and default fixture provider returns valid PNG bytes', async () => {
    expect(() =>
      validateSceneIllustrationResponse({
        provider: 'fixture',
        model: 'v1',
        source: 'human',
        mimeType: 'image/png',
        imageBytes: new Uint8Array([1, 2, 3]),
        promptUsed: 'test',
      }),
    ).toThrow(/source must be "ai"/);

    const defaultProvider = createDefaultFixtureImageProvider({
      providerOverride: 'openai',
      modelOverride: 'gpt-image-1',
    });
    const response = await defaultProvider.generateSceneIllustration({
      sceneDescription: 'Lanterns glowed above the misty harbor.',
      styleHint: 'book-illustration',
      size: '1024x1024',
    });

    expect(response.provider).toBe('openai');
    expect(response.model).toBe('gpt-image-1');
    expect(response.source).toBe('ai');
    expect(response.mimeType).toBe('image/png');
    expect(response.imageBytes.byteLength).toBeGreaterThan(100);
    expect(Array.from(response.imageBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});
