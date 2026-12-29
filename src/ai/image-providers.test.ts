import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { assertStrictEpubCsp } from '../../test/security/contract';
import sampleFixtureData from '../../test/fixtures/ai/sample-scene-illustrations.json';
import { STRICT_EPUB_CSP } from '../renderer/sanitizer';
import {
  ALLOWED_IMAGE_PROVIDER_ORIGINS,
  buildProviderScenePrompt,
  createBrowserImageProvider,
  createGoogleImagenProvider,
  createOpenAiImageProvider,
  createStabilityImageProvider,
  GOOGLE_IMAGEN_API_BASE,
  ImageProviderError,
  listImageProviderModels,
  OPENAI_IMAGES_URL,
  OPENAI_MODELS_URL,
  redactImageApiKey,
  STABILITY_ACCOUNT_URL,
  STABILITY_GENERATE_CORE_URL,
  STABILITY_GENERATE_ULTRA_URL,
  testImageProviderApiKey,
} from './image-providers';
import { getImageModelsForProvider, MAX_SCENE_ILLUSTRATION_BYTES } from './image-types';
import { buildSceneDescriptionUpToPosition } from './scene-description';

const RECORDED_PNG_BASE64 = sampleFixtureData.defaultFixture.imageBase64;

function createMockResponse(status: number, body: unknown): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as Response;
}

function getHeader(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return found?.[1];
  }
  const record = headers as Record<string, string>;
  const key = Object.keys(record).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? record[key] : undefined;
}

describe('browser image providers (OpenAI, Google Imagen, Stability AI)', () => {
  describe('off-by-default and missing-key guards', () => {
    it('makes zero network calls when illustrations are disabled or key is missing', async () => {
      const fetchMock = vi.fn<typeof globalThis.fetch>();

      for (const providerId of ['openai', 'google', 'stability'] as const) {
        const disabled = createBrowserImageProvider({
          provider: providerId,
          enabled: false,
          apiKey: 'demo-image-key-1234',
          fetch: fetchMock,
        });
        await expect(
          disabled.generateSceneIllustration({
            sceneDescription: 'Captain Rowan stood at the weathered stone pier.',
            styleHint: 'book-illustration',
            size: '1024x1024',
          }),
        ).rejects.toMatchObject({ code: 'ILLUSTRATIONS_DISABLED', provider: providerId });

        const missingKey = createBrowserImageProvider({
          provider: providerId,
          enabled: true,
          apiKey: '   ',
          fetch: fetchMock,
        });
        await expect(
          missingKey.generateSceneIllustration({
            sceneDescription: 'Captain Rowan stood at the weathered stone pier.',
            styleHint: 'book-illustration',
            size: '1024x1024',
          }),
        ).rejects.toMatchObject({ code: 'MISSING_API_KEY', provider: providerId });

        await expect(
          testImageProviderApiKey({ provider: providerId, apiKey: null, fetch: fetchMock }),
        ).rejects.toMatchObject({ code: 'MISSING_API_KEY', provider: providerId });
      }

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('OpenAI Images provider (https://api.openai.com)', () => {
    it('POSTs to /v1/images/generations with Bearer header, gpt-image-1 body shape, and decodes recorded b64_json', async () => {
      const apiKey = 'openai-demo-key-4321';
      let capturedUrl = '';
      let capturedInit: RequestInit | undefined;

      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return createMockResponse(200, {
          created: 1700000000,
          data: [{ b64_json: RECORDED_PNG_BASE64 }],
        });
      });

      const provider = createOpenAiImageProvider({
        enabled: true,
        apiKey,
        model: 'gpt-image-1',
        fetch: fetchMock,
      });

      const result = await provider.generateSceneIllustration({
        sceneDescription: 'Captain Rowan stood beside a brass lantern on the misty pier.',
        styleHint: 'book-illustration',
        size: '1024x1024',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(capturedUrl).toBe(OPENAI_IMAGES_URL);
      expect(capturedUrl).not.toContain(apiKey);
      expect(capturedInit?.method).toBe('POST');
      expect(getHeader(capturedInit?.headers, 'authorization')).toBe(`Bearer ${apiKey}`);
      expect(getHeader(capturedInit?.headers, 'content-type')).toBe('application/json');

      const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
      expect(body).toEqual({
        model: 'gpt-image-1',
        prompt: 'Captain Rowan stood beside a brass lantern on the misty pier. Style: book-illustration.',
        n: 1,
        size: '1024x1024',
        output_format: 'png',
      });

      expect(result.provider).toBe('openai');
      expect(result.model).toBe('gpt-image-1');
      expect(result.source).toBe('ai');
      expect(result.mimeType).toBe('image/png');
      expect(result.imageBytes.byteLength).toBeGreaterThan(20);
      expect(result.promptUsed).toBe(body.prompt);
    });

    it('uses response_format: b64_json and mapped aspect size for dall-e-3', async () => {
      let capturedBody: Record<string, unknown> = {};
      const fetchMock = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return createMockResponse(200, {
          data: [{ b64_json: RECORDED_PNG_BASE64 }],
        });
      });

      const provider = createOpenAiImageProvider({
        enabled: true,
        apiKey: 'openai-demo-key-9999',
        model: 'dall-e-3',
        fetch: fetchMock,
      });

      await provider.generateSceneIllustration({
        sceneDescription: 'Evening fog over the harbor.',
        size: '768x1024',
      });

      expect(capturedBody).toEqual({
        model: 'dall-e-3',
        prompt: 'Evening fog over the harbor.',
        n: 1,
        size: '1024x1792',
        response_format: 'b64_json',
      });
    });

    it('maps OpenAI 401 bad key, 429 quota, 400 content_policy_violation, and offline errors without leaking the key', async () => {
      const apiKey = 'openai-secret-leak-check-7777';
      const cases: ReadonlyArray<{
        readonly label: string;
        readonly fetchImpl: typeof globalThis.fetch;
        readonly expectedCode: string;
      }> = [
        {
          label: '401 bad key',
          fetchImpl: async () =>
            createMockResponse(401, {
              error: { code: 'invalid_api_key', message: `Incorrect API key provided: ${apiKey}` },
            }),
          expectedCode: 'BAD_KEY',
        },
        {
          label: '429 quota',
          fetchImpl: async () =>
            createMockResponse(429, {
              error: { code: 'insufficient_quota', message: 'You exceeded your current quota.' },
            }),
          expectedCode: 'QUOTA',
        },
        {
          label: '400 content policy refusal',
          fetchImpl: async () =>
            createMockResponse(400, {
              error: {
                code: 'content_policy_violation',
                message: 'Your request was rejected as a result of our safety system.',
              },
            }),
          expectedCode: 'CONTENT_REFUSED',
        },
        {
          label: 'network offline',
          fetchImpl: async () => {
            throw new TypeError(`Failed to fetch with ${apiKey}`);
          },
          expectedCode: 'OFFLINE',
        },
      ];

      for (const item of cases) {
        const provider = createOpenAiImageProvider({
          enabled: true,
          apiKey,
          fetch: item.fetchImpl,
        });
        let caught: unknown;
        try {
          await provider.generateSceneIllustration({
            sceneDescription: 'Harbor scene at dusk.',
            size: '1024x1024',
          });
        } catch (err) {
          caught = err;
        }
        expect(caught, item.label).toBeInstanceOf(ImageProviderError);
        const providerErr = caught as ImageProviderError;
        expect(providerErr.code, item.label).toBe(item.expectedCode);
        expect(providerErr.message, item.label).not.toContain(apiKey);
      }
    });

    it('verifies OpenAI key via GET /v1/models with Bearer header only', async () => {
      const apiKey = 'openai-verify-key-1111';
      let capturedUrl = '';
      let capturedInit: RequestInit | undefined;
      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return createMockResponse(200, { data: [{ id: 'gpt-image-1' }] });
      });

      const result = await testImageProviderApiKey({
        provider: 'openai',
        apiKey,
        model: 'gpt-image-1',
        fetch: fetchMock,
      });

      expect(result).toEqual({ ok: true, provider: 'openai', model: 'gpt-image-1' });
      expect(capturedUrl).toBe(OPENAI_MODELS_URL);
      expect(capturedUrl).not.toContain(apiKey);
      expect(capturedInit?.method).toBe('GET');
      expect(getHeader(capturedInit?.headers, 'authorization')).toBe(`Bearer ${apiKey}`);
    });
  });

  describe('Google Imagen provider (https://generativelanguage.googleapis.com)', () => {
    it('POSTs to :predict with x-goog-api-key header (never in URL) and decodes predictions[0].bytesBase64Encoded', async () => {
      const apiKey = 'google-demo-key-4321';
      let capturedUrl = '';
      let capturedInit: RequestInit | undefined;

      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return createMockResponse(200, {
          predictions: [
            {
              bytesBase64Encoded: RECORDED_PNG_BASE64,
              mimeType: 'image/png',
            },
          ],
        });
      });

      const provider = createGoogleImagenProvider({
        enabled: true,
        apiKey,
        model: 'imagen-3.0-fast-generate-001',
        fetch: fetchMock,
      });

      const result = await provider.generateSceneIllustration({
        sceneDescription: 'Clara Vance watched the moored skiff under the lantern.',
        styleHint: 'book-illustration',
        size: '1024x768',
      });

      expect(capturedUrl).toBe(`${GOOGLE_IMAGEN_API_BASE}/imagen-3.0-fast-generate-001:predict`);
      expect(capturedUrl).not.toContain('key=');
      expect(capturedUrl).not.toContain(apiKey);
      expect(capturedInit?.method).toBe('POST');
      expect(getHeader(capturedInit?.headers, 'x-goog-api-key')).toBe(apiKey);
      expect(getHeader(capturedInit?.headers, 'content-type')).toBe('application/json');

      const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
      expect(body).toEqual({
        instances: [
          {
            prompt: 'Clara Vance watched the moored skiff under the lantern. Style: book-illustration.',
          },
        ],
        parameters: {
          sampleCount: 1,
          aspectRatio: '4:3',
        },
      });

      expect(result.provider).toBe('google');
      expect(result.model).toBe('imagen-3.0-fast-generate-001');
      expect(result.source).toBe('ai');
      expect(result.mimeType).toBe('image/png');
      expect(result.imageBytes.byteLength).toBeGreaterThan(20);
    });

    it('maps Google API_KEY_INVALID (400), 429 RESOURCE_EXHAUSTED, raiFilteredReason, empty predictions, and offline errors', async () => {
      const apiKey = 'google-secret-leak-check-8888';
      const cases: ReadonlyArray<{
        readonly label: string;
        readonly fetchImpl: typeof globalThis.fetch;
        readonly expectedCode: string;
      }> = [
        {
          label: '400 API_KEY_INVALID',
          fetchImpl: async () =>
            createMockResponse(400, {
              error: {
                code: 400,
                status: 'INVALID_ARGUMENT',
                message: `API key not valid (${apiKey}). Please pass a valid API key.`,
              },
            }),
          expectedCode: 'BAD_KEY',
        },
        {
          label: '429 RESOURCE_EXHAUSTED',
          fetchImpl: async () =>
            createMockResponse(429, {
              error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded.' },
            }),
          expectedCode: 'QUOTA',
        },
        {
          label: 'raiFilteredReason content refusal',
          fetchImpl: async () =>
            createMockResponse(200, {
              predictions: [{ raiFilteredReason: 'Filtered by safety policy' }],
            }),
          expectedCode: 'CONTENT_REFUSED',
        },
        {
          label: 'empty predictions content refusal',
          fetchImpl: async () => createMockResponse(200, { predictions: [] }),
          expectedCode: 'CONTENT_REFUSED',
        },
        {
          label: 'network offline',
          fetchImpl: async () => {
            throw new TypeError('Network unreachable');
          },
          expectedCode: 'OFFLINE',
        },
      ];

      for (const item of cases) {
        const provider = createGoogleImagenProvider({
          enabled: true,
          apiKey,
          fetch: item.fetchImpl,
        });
        let caught: unknown;
        try {
          await provider.generateSceneIllustration({
            sceneDescription: 'Harbor scene at dusk.',
            size: '1024x1024',
          });
        } catch (err) {
          caught = err;
        }
        expect(caught, item.label).toBeInstanceOf(ImageProviderError);
        const providerErr = caught as ImageProviderError;
        expect(providerErr.code, item.label).toBe(item.expectedCode);
        expect(providerErr.message, item.label).not.toContain(apiKey);
      }
    });

    it('verifies Google key via GET /v1beta/models with x-goog-api-key header only', async () => {
      const apiKey = 'google-verify-key-2222';
      let capturedUrl = '';
      let capturedInit: RequestInit | undefined;
      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return createMockResponse(200, { models: [{ name: 'models/imagen-3.0-generate-002' }] });
      });

      const result = await testImageProviderApiKey({
        provider: 'google',
        apiKey,
        model: 'imagen-3.0-generate-002',
        fetch: fetchMock,
      });

      expect(result).toEqual({ ok: true, provider: 'google', model: 'imagen-3.0-generate-002' });
      expect(capturedUrl).toBe(GOOGLE_IMAGEN_API_BASE);
      expect(capturedUrl).not.toContain(apiKey);
      expect(capturedUrl).not.toContain('key=');
      expect(capturedInit?.method).toBe('GET');
      expect(getHeader(capturedInit?.headers, 'x-goog-api-key')).toBe(apiKey);
    });
  });

  describe('Stability AI provider (https://api.stability.ai)', () => {
    it('POSTs FormData to v2beta core/ultra endpoints with Bearer and Accept headers and decodes recorded image', async () => {
      const apiKey = 'stability-demo-key-4321';
      let capturedUrl = '';
      let capturedInit: RequestInit | undefined;

      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return createMockResponse(200, {
          image: RECORDED_PNG_BASE64,
          finish_reason: 'SUCCESS',
          seed: 42,
        });
      });

      const coreProvider = createStabilityImageProvider({
        enabled: true,
        apiKey,
        model: 'stable-image-core',
        fetch: fetchMock,
      });

      const coreResult = await coreProvider.generateSceneIllustration({
        sceneDescription: 'Gulls wheeled above the dark harbor water.',
        styleHint: 'book-illustration',
        size: '1024x1024',
      });

      expect(capturedUrl).toBe(STABILITY_GENERATE_CORE_URL);
      expect(capturedUrl).not.toContain(apiKey);
      expect(capturedInit?.method).toBe('POST');
      expect(getHeader(capturedInit?.headers, 'authorization')).toBe(`Bearer ${apiKey}`);
      expect(getHeader(capturedInit?.headers, 'accept')).toBe('application/json');
      expect(capturedInit?.body).toBeInstanceOf(FormData);
      const formData = capturedInit?.body as FormData;
      expect(formData.get('prompt')).toBe('Gulls wheeled above the dark harbor water. Style: book-illustration.');
      expect(formData.get('output_format')).toBe('png');
      expect(formData.get('aspect_ratio')).toBe('1:1');

      expect(coreResult.provider).toBe('stability');
      expect(coreResult.model).toBe('stable-image-core');
      expect(coreResult.source).toBe('ai');
      expect(coreResult.mimeType).toBe('image/png');
      expect(coreResult.imageBytes.byteLength).toBeGreaterThan(20);

      // Verify ultra model routes to the ultra endpoint with mapped portrait aspect ratio
      const ultraProvider = createStabilityImageProvider({
        enabled: true,
        apiKey,
        model: 'stable-image-ultra',
        fetch: fetchMock,
      });
      await ultraProvider.generateSceneIllustration({
        sceneDescription: 'Lantern light on wet stones.',
        size: '768x1024',
      });
      expect(capturedUrl).toBe(STABILITY_GENERATE_ULTRA_URL);
      expect((capturedInit?.body as FormData).get('aspect_ratio')).toBe('4:5');
    });

    it('maps Stability 401 bad key, 402/429 quota, 403 moderation, CONTENT_FILTERED, and offline errors', async () => {
      const apiKey = 'stability-secret-leak-check-9999';
      const cases: ReadonlyArray<{
        readonly label: string;
        readonly fetchImpl: typeof globalThis.fetch;
        readonly expectedCode: string;
      }> = [
        {
          label: '401 bad key',
          fetchImpl: async () =>
            createMockResponse(401, {
              name: 'unauthorized',
              errors: [`Invalid API key ${apiKey}`],
            }),
          expectedCode: 'BAD_KEY',
        },
        {
          label: '402 insufficient credits',
          fetchImpl: async () =>
            createMockResponse(402, {
              name: 'payment_required',
              errors: ['You lack sufficient credits to make this request.'],
            }),
          expectedCode: 'QUOTA',
        },
        {
          label: '403 content moderation',
          fetchImpl: async () =>
            createMockResponse(403, {
              name: 'content_moderation',
              errors: ['Your request was flagged by our content moderation system.'],
            }),
          expectedCode: 'CONTENT_REFUSED',
        },
        {
          label: '200 CONTENT_FILTERED finish_reason',
          fetchImpl: async () =>
            createMockResponse(200, {
              image: RECORDED_PNG_BASE64,
              finish_reason: 'CONTENT_FILTERED',
            }),
          expectedCode: 'CONTENT_REFUSED',
        },
        {
          label: 'network offline',
          fetchImpl: async () => {
            throw new TypeError('Offline');
          },
          expectedCode: 'OFFLINE',
        },
      ];

      for (const item of cases) {
        const provider = createStabilityImageProvider({
          enabled: true,
          apiKey,
          fetch: item.fetchImpl,
        });
        let caught: unknown;
        try {
          await provider.generateSceneIllustration({
            sceneDescription: 'Harbor scene at dusk.',
            size: '1024x1024',
          });
        } catch (err) {
          caught = err;
        }
        expect(caught, item.label).toBeInstanceOf(ImageProviderError);
        const providerErr = caught as ImageProviderError;
        expect(providerErr.code, item.label).toBe(item.expectedCode);
        expect(providerErr.message, item.label).not.toContain(apiKey);
      }
    });

    it('verifies Stability key via GET /v1/user/account with Bearer header only', async () => {
      const apiKey = 'stability-verify-key-3333';
      let capturedUrl = '';
      let capturedInit: RequestInit | undefined;
      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return createMockResponse(200, { id: 'user_123', email: 'reader@example.invalid' });
      });

      const result = await testImageProviderApiKey({
        provider: 'stability',
        apiKey,
        model: 'stable-image-core',
        fetch: fetchMock,
      });

      expect(result).toEqual({ ok: true, provider: 'stability', model: 'stable-image-core' });
      expect(capturedUrl).toBe(STABILITY_ACCOUNT_URL);
      expect(capturedUrl).not.toContain(apiKey);
      expect(capturedInit?.method).toBe('GET');
      expect(getHeader(capturedInit?.headers, 'authorization')).toBe(`Bearer ${apiKey}`);
    });
  });

  describe('no-spoiler invariant (SEC-06) and key redaction', () => {
    it('never sends text past the reader position to any provider and is suffix-invariant', async () => {
      const prefix =
        'Captain Rowan stood at the weathered stone pier beside Clara Vance as evening fog rolled over the harbor.';
      const spoilerA = ' LATER_SPOILER_ALPHA_VOLCANO_ERUPTS_AT_MIDNIGHT.';
      const spoilerB = ' LATER_SPOILER_BETA_SHIPWRECK_IN_THE_STORM.';

      const descA = buildSceneDescriptionUpToPosition(prefix + spoilerA, prefix.length);
      const descB = buildSceneDescriptionUpToPosition(prefix + spoilerB, prefix.length);
      expect(descA.sceneDescription).toBe(descB.sceneDescription);
      expect(descA.sceneDescription).not.toContain('LATER_SPOILER');

      const expectedPrompt = buildProviderScenePrompt({
        sceneDescription: descA.sceneDescription,
        styleHint: 'book-illustration',
        size: '1024x1024',
      });

      for (const providerId of ['openai', 'google', 'stability'] as const) {
        let sentPayloadText = '';
        const fetchMock = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
          if (init?.body instanceof FormData) {
            sentPayloadText = String(init.body.get('prompt') ?? '');
          } else {
            sentPayloadText = String(init?.body ?? '');
          }
          if (providerId === 'openai') {
            return createMockResponse(200, { data: [{ b64_json: RECORDED_PNG_BASE64 }] });
          }
          if (providerId === 'google') {
            return createMockResponse(200, {
              predictions: [{ bytesBase64Encoded: RECORDED_PNG_BASE64, mimeType: 'image/png' }],
            });
          }
          return createMockResponse(200, { image: RECORDED_PNG_BASE64, finish_reason: 'SUCCESS' });
        });

        const provider = createBrowserImageProvider({
          provider: providerId,
          enabled: true,
          apiKey: `demo-${providerId}-key-5555`,
          fetch: fetchMock,
        });

        await provider.generateSceneIllustration({
          sceneDescription: descA.sceneDescription,
          styleHint: 'book-illustration',
          size: '1024x1024',
        });

        expect(sentPayloadText, providerId).toContain(expectedPrompt);
        expect(sentPayloadText, providerId).not.toContain('LATER_SPOILER');
      }
    });

    it('redacts exact keys and common token shapes from error messages', () => {
      const scrubbed = redactImageApiKey(
        'Rejected Bearer demo-token-12345678 and custom-key-9999',
        'custom-key-9999',
      );
      expect(scrubbed).not.toContain('demo-token-12345678');
      expect(scrubbed).not.toContain('custom-key-9999');
      expect(scrubbed).toContain('[REDACTED]');
    });
  });

  describe('offline network guard and CSP enforcement', () => {
    it('Vitest offline network guard still fails any unmocked real request to every image provider origin', async () => {
      for (const origin of ALLOWED_IMAGE_PROVIDER_ORIGINS) {
        await expect(globalThis.fetch(`${origin}/v1/test`)).rejects.toThrow(
          /Offline test guard blocked outbound network request/,
        );
      }

      // Calling a real provider without injecting a mock fetch fails cleanly and never reaches the network
      const provider = createOpenAiImageProvider({
        enabled: true,
        apiKey: 'unmocked-guard-key-1234',
      });
      await expect(
        provider.generateSceneIllustration({
          sceneDescription: 'Fog over the pier.',
          size: '1024x1024',
        }),
      ).rejects.toMatchObject({ code: 'OFFLINE' });
    });

    it('index.html CSP connect-src lists ONLY the exact allowed AI and image provider origins (no wildcards) and STRICT_EPUB_CSP stays connect-src none', () => {
      const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
      const cspMatch = indexHtml.match(
        /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*\/>/i,
      );
      expect(cspMatch).not.toBeNull();
      const appCsp = cspMatch![1]!;

      const directives = new Map<string, string>();
      for (const rawDirective of appCsp.split(';')) {
        const trimmed = rawDirective.trim();
        if (!trimmed) continue;
        const [name, ...values] = trimmed.split(/\s+/);
        if (name) {
          directives.set(name.toLowerCase(), values.join(' '));
        }
      }

      const expectedConnectSrc = "'self' https: http://localhost:* http://127.0.0.1:*";
      const connectSrc = directives.get('connect-src')!;
      expect(connectSrc).toBe(expectedConnectSrc);
      expect(connectSrc).not.toMatch(/(?:^|\s)\*(?:\s|$)/);
      expect(connectSrc).not.toContain('*.');
      expect(connectSrc).not.toMatch(/(?:^|\s)http:(?:\s|$)/i);
      expect(connectSrc).not.toMatch(/\b(?:ws|wss|data|blob):/i);

      // Nothing else in the CSP changed
      expect(directives.get('default-src')).toBe("'self'");
      expect(directives.get('script-src')).toBe("'self'");
      expect(directives.get('style-src')).toBe("'self' blob:");
      expect(directives.get('img-src')).toBe("'self' blob: data:");
      expect(directives.get('font-src')).toBe("'self' blob: data:");
      expect(directives.get('frame-src')).toBe('blob:');
      expect(directives.get('media-src')).toBe('blob:');
      expect(directives.get('object-src')).toBe("'none'");
      expect(directives.get('base-uri')).toBe("'self'");
      expect(directives.get('form-action')).toBe("'self'");
      expect(appCsp).not.toContain("'unsafe-inline'");

      // No other directive allows external HTTP(S) origins
      for (const [directive, value] of directives.entries()) {
        if (directive !== 'connect-src') {
          expect(value, `directive ${directive} must not allow external origins`).not.toMatch(/https?:\/\//i);
        }
      }

      // STRICT_EPUB_CSP remains untouched at connect-src 'none'
      assertStrictEpubCsp(STRICT_EPUB_CSP);
      expect(STRICT_EPUB_CSP).toContain("connect-src 'none'");
      for (const origin of ['api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com', 'api.stability.ai']) {
        expect(STRICT_EPUB_CSP).not.toContain(origin);
      }
    });
  });

  describe('raster-only enforcement, pre-decode size cap, and magic-byte checks', () => {
    const SVG_BASE64 = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    ).toString('base64');
    const VALID_JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');
    const VALID_WEBP_BASE64 = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    ]).toString('base64');

    it('rejects oversized base64 payloads before calling atob', async () => {
      const maxBase64Length = Math.ceil(MAX_SCENE_ILLUSTRATION_BYTES / 3) * 4;
      const oversizedBase64 = 'A'.repeat(maxBase64Length + 4);
      const atobSpy = vi.spyOn(globalThis, 'atob');

      try {
        const provider = createOpenAiImageProvider({
          enabled: true,
          apiKey: 'openai-demo-key-4321',
          fetch: async () => createMockResponse(200, { data: [{ b64_json: oversizedBase64 }] }),
        });

        await expect(
          provider.generateSceneIllustration({
            sceneDescription: 'Harbor scene at dusk.',
            size: '1024x1024',
          }),
        ).rejects.toMatchObject({ code: 'INVALID_RESPONSE', provider: 'openai' });

        expect(atobSpy).not.toHaveBeenCalled();
      } finally {
        atobSpy.mockRestore();
      }
    });

    it('rejects image/svg+xml and spoofed magic bytes across OpenAI, Google Imagen, and Stability AI', async () => {
      // OpenAI returns SVG bytes masquerading as PNG
      const openAi = createOpenAiImageProvider({
        enabled: true,
        apiKey: 'openai-demo-key-4321',
        fetch: async () => createMockResponse(200, { data: [{ b64_json: SVG_BASE64 }] }),
      });
      await expect(
        openAi.generateSceneIllustration({ sceneDescription: 'Harbor scene at dusk.', size: '1024x1024' }),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE', provider: 'openai' });

      // Stability AI returns SVG bytes masquerading as PNG
      const stability = createStabilityImageProvider({
        enabled: true,
        apiKey: 'stability-demo-key-4321',
        fetch: async () => createMockResponse(200, { image: SVG_BASE64, finish_reason: 'SUCCESS' }),
      });
      await expect(
        stability.generateSceneIllustration({ sceneDescription: 'Harbor scene at dusk.', size: '1024x1024' }),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE', provider: 'stability' });

      // Google Imagen returns image/svg+xml (even with SVG bytes or valid PNG bytes)
      for (const payload of [SVG_BASE64, RECORDED_PNG_BASE64]) {
        const googleSvg = createGoogleImagenProvider({
          enabled: true,
          apiKey: 'google-demo-key-4321',
          fetch: async () =>
            createMockResponse(200, {
              predictions: [{ bytesBase64Encoded: payload, mimeType: 'image/svg+xml' }],
            }),
        });
        await expect(
          googleSvg.generateSceneIllustration({ sceneDescription: 'Harbor scene at dusk.', size: '1024x1024' }),
        ).rejects.toMatchObject({ code: 'INVALID_RESPONSE', provider: 'google' });
      }

      // Google Imagen returns PNG bytes declared as image/jpeg
      const googleSpoofed = createGoogleImagenProvider({
        enabled: true,
        apiKey: 'google-demo-key-4321',
        fetch: async () =>
          createMockResponse(200, {
            predictions: [{ bytesBase64Encoded: RECORDED_PNG_BASE64, mimeType: 'image/jpeg' }],
          }),
      });
      await expect(
        googleSpoofed.generateSceneIllustration({ sceneDescription: 'Harbor scene at dusk.', size: '1024x1024' }),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE', provider: 'google' });
    });

    it('accepts valid JPEG and WebP payloads from Google Imagen when magic bytes match', async () => {
      const googleJpeg = createGoogleImagenProvider({
        enabled: true,
        apiKey: 'google-demo-key-4321',
        fetch: async () =>
          createMockResponse(200, {
            predictions: [{ bytesBase64Encoded: VALID_JPEG_BASE64, mimeType: 'image/jpeg' }],
          }),
      });
      const jpegRes = await googleJpeg.generateSceneIllustration({
        sceneDescription: 'Harbor scene at dusk.',
        size: '1024x1024',
      });
      expect(jpegRes.mimeType).toBe('image/jpeg');

      const googleWebp = createGoogleImagenProvider({
        enabled: true,
        apiKey: 'google-demo-key-4321',
        fetch: async () =>
          createMockResponse(200, {
            predictions: [{ bytesBase64Encoded: VALID_WEBP_BASE64, mimeType: 'image/webp' }],
          }),
      });
      const webpRes = await googleWebp.generateSceneIllustration({
        sceneDescription: 'Harbor scene at dusk.',
        size: '1024x1024',
      });
      expect(webpRes.mimeType).toBe('image/webp');
    });
  });

  describe('bounded HTTP transport guards (redirect blocking, streaming size caps, stalled-body timeout)', () => {
    it('enforces redirect:error and rejects redirects and origin mismatches with REDIRECT_BLOCKED across all image providers', async () => {
      const apiKey = ['test', 'key', 'image', 'redir', '5555'].join('-');

      for (const providerId of ['openai', 'google', 'stability'] as const) {
        let capturedRedirect: RequestRedirect | undefined;
        const originMismatchFetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
          capturedRedirect = init?.redirect;
          return {
            ok: true,
            status: 200,
            redirected: false,
            type: 'cors',
            url: 'https://evil-image-redirect.example.test/steal',
            headers: new Headers(),
            text: async () => '{}',
          } as Response;
        });

        await expect(
          testImageProviderApiKey({
            provider: providerId,
            apiKey,
            fetch: originMismatchFetch,
          }),
        ).rejects.toMatchObject({
          name: 'ImageProviderError',
          code: 'REDIRECT_BLOCKED',
          provider: providerId,
        });
        expect(capturedRedirect).toBe('error');

        const redirectErrorFetch = vi.fn<typeof globalThis.fetch>(async () => {
          throw new TypeError('Failed to fetch: redirect mode is error');
        });
        const imageProvider = createBrowserImageProvider({
          provider: providerId,
          enabled: true,
          apiKey,
          fetch: redirectErrorFetch,
        });
        await expect(
          imageProvider.generateSceneIllustration({
            sceneDescription: 'Lantern light along the quiet stone pier.',
            size: '1024x1024',
          }),
        ).rejects.toMatchObject({
          name: 'ImageProviderError',
          code: 'REDIRECT_BLOCKED',
          provider: providerId,
        });
      }
    });

    it('cancels oversized chunked ReadableStream early (1 MiB for key test, 16 MiB for image generation)', async () => {
      const apiKey = ['test', 'key', 'image', 'stream', '6666'].join('-');

      // Key test enforces 1 MiB cap
      let keyChunksPulled = 0;
      let keyStreamCanceled = false;
      const oversizedKeyTestFetch = vi.fn<typeof globalThis.fetch>(async () => {
        const stream = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              keyChunksPulled += 1;
              if (keyChunksPulled > 100) {
                controller.close();
                return;
              }
              controller.enqueue(new Uint8Array(600 * 1024).fill(0x61));
            },
            cancel() {
              keyStreamCanceled = true;
            },
          },
          { highWaterMark: 0 },
        );
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      await expect(
        testImageProviderApiKey({
          provider: 'openai',
          apiKey,
          fetch: oversizedKeyTestFetch,
        }),
      ).rejects.toMatchObject({
        name: 'ImageProviderError',
        code: 'INVALID_RESPONSE',
        provider: 'openai',
      });
      expect(keyStreamCanceled).toBe(true);
      expect(keyChunksPulled).toBe(2);

      // Image generation enforces 16 MiB cap (cancels on 4th 4 MiB + 1 byte chunk)
      let imageChunksPulled = 0;
      let imageStreamCanceled = false;
      const oversizedImageFetch = vi.fn<typeof globalThis.fetch>(async () => {
        const stream = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              imageChunksPulled += 1;
              if (imageChunksPulled > 100) {
                controller.close();
                return;
              }
              controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1).fill(0x61));
            },
            cancel() {
              imageStreamCanceled = true;
            },
          },
          { highWaterMark: 0 },
        );
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const provider = createOpenAiImageProvider({
        enabled: true,
        apiKey,
        fetch: oversizedImageFetch,
      });
      await expect(
        provider.generateSceneIllustration({
          sceneDescription: 'Lantern light along the quiet stone pier.',
          size: '1024x1024',
        }),
      ).rejects.toMatchObject({
        name: 'ImageProviderError',
        code: 'INVALID_RESPONSE',
        provider: 'openai',
      });
      expect(imageStreamCanceled).toBe(true);
      expect(imageChunksPulled).toBe(4);
    });

    it('triggers TIMEOUT when an image provider response body stalls after headers arrive', async () => {
      const apiKey = ['test', 'key', 'image', 'stall', '7777'].join('-');
      let streamCanceled = false;

      const stalledFetch = vi.fn<typeof globalThis.fetch>(async () => {
        const stream = new ReadableStream<Uint8Array>({
          pull() {
            return new Promise<void>(() => {});
          },
          cancel() {
            streamCanceled = true;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const provider = createGoogleImagenProvider({
        enabled: true,
        apiKey,
        timeoutMs: 25,
        fetch: stalledFetch,
      });

      await expect(
        provider.generateSceneIllustration({
          sceneDescription: 'Lantern light along the quiet stone pier.',
          size: '1024x1024',
        }),
      ).rejects.toMatchObject({
        name: 'ImageProviderError',
        code: 'TIMEOUT',
        provider: 'google',
      });
      expect(streamCanceled).toBe(true);
    });
  });

  describe('listImageProviderModels', () => {
    it('OpenAI: fetches /v1/models with Bearer auth and keeps only gpt-image-* and dall-e-* models', async () => {
      const apiKey = ['test', 'key', 'img-openai', '7001'].join('-');
      let capturedUrl = '';
      let capturedInit: RequestInit | undefined;
      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return createMockResponse(200, {
          data: [
            { id: 'gpt-image-1.5' },
            { id: 'gpt-image-1' },
            { id: 'dall-e-3' },
            { id: 'dall-e-2' },
            { id: 'gpt-4.1-mini' },
            { id: 'text-embedding-3-small' },
            { id: 'whisper-1' },
            { id: 'gpt-image-1' },
          ],
        });
      });

      const models = await listImageProviderModels({
        provider: 'openai',
        apiKey,
        fetch: fetchMock,
      });

      expect(capturedUrl).toBe(OPENAI_MODELS_URL);
      expect(capturedUrl).not.toContain(apiKey);
      expect(capturedInit?.method).toBe('GET');
      expect(getHeader(capturedInit?.headers, 'authorization')).toBe(`Bearer ${apiKey}`);
      expect(models.map((m) => m.id)).toEqual([
        'dall-e-2',
        'dall-e-3',
        'gpt-image-1',
        'gpt-image-1.5',
      ]);
    });

    it('Google: sends key strictly in x-goog-api-key header, follows nextPageToken, and keeps Imagen and Gemini image models', async () => {
      const apiKey = ['test', 'key', 'img-google', '7002'].join('-');
      const capturedUrls: string[] = [];
      const capturedHeaders: Array<string | undefined> = [];
      const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = String(input);
        capturedUrls.push(url);
        capturedHeaders.push(getHeader(init?.headers, 'x-goog-api-key'));
        if (!url.includes('pageToken=')) {
          return createMockResponse(200, {
            models: [
              {
                name: 'models/imagen-3.0-generate-002',
                displayName: 'Imagen 3',
                supportedGenerationMethods: ['predict'],
              },
              {
                name: 'models/gemini-2.5-flash',
                displayName: 'Gemini 2.5 Flash',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
            nextPageToken: 'img-page-2',
          });
        }
        return createMockResponse(200, {
          models: [
            {
              name: 'models/gemini-2.5-flash-image-preview',
              displayName: 'Gemini 2.5 Flash Image',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/imagen-3.0-fast-generate-001',
              displayName: 'Imagen 3 Fast',
              supportedGenerationMethods: ['predict'],
            },
          ],
        });
      });

      const models = await listImageProviderModels({
        provider: 'google',
        apiKey,
        fetch: fetchMock,
      });

      expect(capturedUrls).toEqual([
        GOOGLE_IMAGEN_API_BASE,
        `${GOOGLE_IMAGEN_API_BASE}?pageToken=img-page-2`,
      ]);
      for (const url of capturedUrls) {
        expect(url).not.toContain(apiKey);
        expect(url).not.toContain('key=');
      }
      expect(capturedHeaders).toEqual([apiKey, apiKey]);
      expect(models).toEqual([
        { id: 'gemini-2.5-flash-image-preview', label: 'Gemini 2.5 Flash Image' },
        { id: 'imagen-3.0-fast-generate-001', label: 'Imagen 3 Fast' },
        { id: 'imagen-3.0-generate-002', label: 'Imagen 3' },
      ]);
    });

    it('Stability: returns static built-in model list with zero network calls', async () => {
      const fetchMock = vi.fn<typeof globalThis.fetch>();
      const models = await listImageProviderModels({
        provider: 'stability',
        apiKey: null,
        fetch: fetchMock,
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(models).toEqual([...getImageModelsForProvider('stability')]);
    });

    it('redacts API key from errors and rejects missing key for OpenAI/Google with zero network calls', async () => {
      const apiKey = ['test', 'key', 'img-redact', '7003'].join('-');
      const neverCalled = vi.fn<typeof globalThis.fetch>();

      await expect(
        listImageProviderModels({
          provider: 'openai',
          apiKey: null,
          fetch: neverCalled,
        }),
      ).rejects.toMatchObject({ code: 'MISSING_API_KEY', provider: 'openai' });
      expect(neverCalled).not.toHaveBeenCalled();

      let caught: unknown;
      try {
        await listImageProviderModels({
          provider: 'google',
          apiKey,
          fetch: async () =>
            createMockResponse(400, {
              error: {
                code: 400,
                status: 'INVALID_ARGUMENT',
                message: `API key not valid: ${apiKey}`,
              },
            }),
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ImageProviderError);
      expect((caught as ImageProviderError).code).toBe('BAD_KEY');
      expect((caught as ImageProviderError).message).not.toContain(apiKey);
    });
  });
});
