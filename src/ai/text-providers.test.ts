import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_AI_CSP_CONNECT_SOURCES,
  DEFAULT_LOCAL_AI_HOST,
  DEFAULT_LOCAL_AI_PORT,
  EXPECTED_APP_CSP_CONNECT_SRC,
  OPENAI_COMPATIBLE_PRESET_IDS,
  TEXT_AI_PROVIDER_OPTIONS,
  buildLocalChatCompletionsUrl,
  buildLocalModelsUrl,
  getTextAiModelsUrl,
  getTextAiProviderOption,
  isValidLocalAiPort,
  normalizeLocalAiHost,
  normalizeLocalAiPort,
  normalizeTextAiModel,
  providerRequiresApiKey,
  resolveApiKeyForOrigin,
  validateAndNormalizeCustomBaseUrl,
} from './text-provider-catalog';
import {
  GEMINI_TEST_KEY_MAX_TOKENS,
  OPENAI_TEST_KEY_MAX_TOKENS,
  TextAiProviderError,
  createCustomOpenAiTextProvider,
  createGoogleGeminiTextProvider,
  createLocalTextProvider,
  createOpenAiCompatibleTextProvider,
  createOpenAiTextProvider,
  createTextAiProvider,
  listTextAiModels,
  parseAndValidateGeminiStoryResponse,
  parseAndValidateOpenAiChatStoryResponse,
  redactApiKey,
  testTextAiProviderConnection,
} from './text-providers';
import type {
  AiStoryAnalysisRequest,
  OpenAiCompatiblePresetId,
  SelectableAiProviderId,
} from './types';

function makeSampleRequest(): AiStoryAnalysisRequest {
  return {
    chapterTextUpToPosition:
      '"Good morning, Captain Rowan," said Nadia Kestrel. "Have you walked far today?"',
    quotations: [
      {
        id: 'q-1',
        text: 'Good morning, Captain Rowan,',
        spans: [{ start: 0, end: 29 }],
      },
    ],
    ruleBasedCharacters: [
      {
        id: 'nadia-kestrel',
        mainName: 'Nadia Kestrel',
        aliases: ['Nadia', 'Kestrel'],
        mentionCount: 5,
        firstAppearanceOffset: 36,
        lastAppearanceOffset: 49,
      },
      {
        id: 'captain-rowan',
        mainName: 'Captain Rowan',
        aliases: ['Rowan'],
        mentionCount: 4,
        firstAppearanceOffset: 15,
        lastAppearanceOffset: 28,
      },
    ],
    ruleBasedAttributions: [
      {
        quoteId: 'q-1',
        speaker: 'Nadia Kestrel',
        characterId: 'nadia-kestrel',
      },
    ],
  };
}

function makeRecordedAnalysisJson(provider: SelectableAiProviderId, model: string): string {
  return JSON.stringify({
    provider,
    model,
    source: 'ai',
    speakerSuggestions: [
      {
        quoteId: 'q-1',
        speaker: 'Nadia Kestrel',
        characterId: 'nadia-kestrel',
        confidence: 'high',
        addressee: 'Captain Rowan',
        addresseeCharacterId: 'captain-rowan',
        addresseeConfidence: 'high',
        rationale: 'Explicit speech tag attributes the greeting to Nadia Kestrel.',
      },
    ],
    characterSuggestions: [
      {
        characterId: 'nadia-kestrel',
        mainName: 'Nadia Kestrel',
        aliases: ['Nadia', 'Kestrel'],
        descriptionSoFar: 'Greets Captain Rowan politely during a morning walk.',
      },
    ],
  });
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('text-provider-catalog and loopback validation', () => {
  it('lists all 11 supported providers with non-empty default models and suggestions', () => {
    const ids = TEXT_AI_PROVIDER_OPTIONS.map((p) => p.id);
    expect(ids).toEqual([
      'anthropic',
      'openai',
      'google',
      'openrouter',
      'groq',
      'mistral',
      'deepseek',
      'xai',
      'together',
      'local',
      'custom',
    ]);
    for (const option of TEXT_AI_PROVIDER_OPTIONS) {
      expect(option.label.length).toBeGreaterThan(0);
      expect(option.defaultModel.length).toBeGreaterThan(0);
      expect(option.suggestedModels.length).toBeGreaterThan(0);
      expect(normalizeTextAiModel(option.id, '')).toBe(option.defaultModel);
      expect(normalizeTextAiModel(option.id, '  custom-model-v1  ')).toBe('custom-model-v1');
    }
    expect(providerRequiresApiKey('local')).toBe(false);
    expect(providerRequiresApiKey('anthropic')).toBe(true);
    expect(providerRequiresApiKey('openai')).toBe(true);
    expect(providerRequiresApiKey('google')).toBe(true);
  });

  it('validates loopback host and port strictly without allowing remote hosts or injection', () => {
    expect(normalizeLocalAiHost('localhost')).toBe('localhost');
    expect(normalizeLocalAiHost('127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeLocalAiHost('  LOCALHOST  ')).toBe('localhost');
    expect(normalizeLocalAiHost('evil.example.com')).toBe(DEFAULT_LOCAL_AI_HOST);
    expect(normalizeLocalAiHost('192.168.1.5')).toBe(DEFAULT_LOCAL_AI_HOST);
    expect(normalizeLocalAiHost('localhost@evil.com')).toBe(DEFAULT_LOCAL_AI_HOST);

    expect(isValidLocalAiPort(11434)).toBe(true);
    expect(isValidLocalAiPort(1234)).toBe(true);
    expect(isValidLocalAiPort('1234')).toBe(false);
    expect(isValidLocalAiPort(0)).toBe(false);
    expect(isValidLocalAiPort(65536)).toBe(false);
    expect(isValidLocalAiPort('abc')).toBe(false);
    expect(normalizeLocalAiPort('1234')).toBe(1234);
    expect(normalizeLocalAiPort('99999')).toBe(DEFAULT_LOCAL_AI_PORT);

    expect(buildLocalChatCompletionsUrl('localhost', 11434)).toBe(
      'http://localhost:11434/v1/chat/completions',
    );
    expect(buildLocalChatCompletionsUrl('127.0.0.1', 1234)).toBe(
      'http://127.0.0.1:1234/v1/chat/completions',
    );
  });

  it('matches index.html CSP connect-src exactly and leaves all other directives unchanged', () => {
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

    const connectSrc = directives.get('connect-src')!;
    expect(connectSrc).toBe(EXPECTED_APP_CSP_CONNECT_SRC);
    expect(connectSrc).toBe("'self' https: http://localhost:* http://127.0.0.1:*");
    expect(connectSrc.split(/\s+/)).toEqual(["'self'", ...ALLOWED_AI_CSP_CONNECT_SOURCES]);
    // Nothing wider in connect-src: no bare http:, no ws:/wss:, no data:, no blob:, no *
    expect(connectSrc).not.toMatch(/(?:^|\s)http:(?:\s|$)/i);
    expect(connectSrc).not.toMatch(/\bws:/i);
    expect(connectSrc).not.toMatch(/\bwss:/i);
    expect(connectSrc).not.toMatch(/\bdata:/i);
    expect(connectSrc).not.toMatch(/\bblob:/i);
    expect(connectSrc).not.toMatch(/(?:^|\s)\*(?:\s|$)/);

    // Every other directive in index.html must remain completely unchanged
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
    expect(directives.size).toBe(11);
  });

  it('validates and normalizes Custom (OpenAI-compatible) base URLs strictly', () => {
    // Valid HTTPS URLs normalize scheme/host and trailing slashes
    const httpsRes = validateAndNormalizeCustomBaseUrl('  HTTPS://API.Example.COM/v1/  ');
    expect(httpsRes).toEqual({
      ok: true,
      normalizedBaseUrl: 'https://api.example.com/v1',
      origin: 'https://api.example.com',
      endpointUrl: 'https://api.example.com/v1/chat/completions',
      isLoopback: false,
    });

    // Does not double-append /chat/completions
    const fullPath = validateAndNormalizeCustomBaseUrl('https://api.example.com/v1/chat/completions/');
    expect(fullPath.ok).toBe(true);
    if (fullPath.ok) {
      expect(fullPath.endpointUrl).toBe('https://api.example.com/v1/chat/completions');
    }

    // http:// allowed ONLY for localhost and 127.0.0.1
    const localHost = validateAndNormalizeCustomBaseUrl('http://localhost:8080/v1');
    expect(localHost).toEqual({
      ok: true,
      normalizedBaseUrl: 'http://localhost:8080/v1',
      origin: 'http://localhost:8080',
      endpointUrl: 'http://localhost:8080/v1/chat/completions',
      isLoopback: true,
    });
    const localIp = validateAndNormalizeCustomBaseUrl('http://127.0.0.1:9000/v1');
    expect(localIp.ok).toBe(true);
    if (localIp.ok) {
      expect(localIp.origin).toBe('http://127.0.0.1:9000');
      expect(localIp.isLoopback).toBe(true);
    }

    // Rejects http:// for non-loopback hosts (including lookalikes)
    for (const badHttp of [
      'http://api.example.com/v1',
      'http://192.168.1.10:8000/v1',
      'http://localhost.evil.test/v1',
      'http://127.0.0.2:8080/v1',
    ]) {
      const res = validateAndNormalizeCustomBaseUrl(badHttp);
      expect(res.ok, badHttp).toBe(false);
      if (!res.ok) expect(res.reason).toBe('INSECURE_HTTP');
    }

    // Rejects credentials in URL
    for (const withCreds of [
      'https://user:pass@api.example.com/v1',
      'https://user@api.example.com/v1',
      'https://:secret@api.example.com/v1',
      'https://@api.example.com/v1',
    ]) {
      const res = validateAndNormalizeCustomBaseUrl(withCreds);
      expect(res.ok, withCreds).toBe(false);
      if (!res.ok) expect(res.reason).toBe('CREDENTIALS_NOT_ALLOWED');
    }

    // Rejects fragments (including bare trailing #)
    for (const withFrag of ['https://api.example.com/v1#section', 'https://api.example.com/v1#']) {
      const res = validateAndNormalizeCustomBaseUrl(withFrag);
      expect(res.ok, withFrag).toBe(false);
      if (!res.ok) expect(res.reason).toBe('FRAGMENT_NOT_ALLOWED');
    }

    // Rejects query strings
    const withQuery = validateAndNormalizeCustomBaseUrl('https://api.example.com/v1?api_key=123');
    expect(withQuery.ok).toBe(false);
    if (!withQuery.ok) expect(withQuery.reason).toBe('QUERY_NOT_ALLOWED');

    // Rejects disallowed protocols
    for (const badProto of ['ftp://api.example.com', 'ws://localhost:8080', 'javascript:alert(1)', 'data:text/plain,hi']) {
      const res = validateAndNormalizeCustomBaseUrl(badProto);
      expect(res.ok, badProto).toBe(false);
      if (!res.ok) expect(res.reason).toBe('DISALLOWED_PROTOCOL');
    }

    // Rejects empty and invalid URLs
    expect(validateAndNormalizeCustomBaseUrl('').ok).toBe(false);
    expect(validateAndNormalizeCustomBaseUrl('not-a-url').ok).toBe(false);
  });

  it('resolves custom API keys strictly per exact origin', () => {
    const keysByOrigin = {
      'https://alpha.example.test': 'dummy-alpha-key-1111',
      'https://alpha.example.test:8443': 'dummy-alpha-port-2222',
    };
    expect(resolveApiKeyForOrigin(keysByOrigin, 'https://alpha.example.test/v1')).toBe('dummy-alpha-key-1111');
    expect(resolveApiKeyForOrigin(keysByOrigin, 'https://ALPHA.example.test/v2/chat/completions')).toBe(
      'dummy-alpha-key-1111',
    );
    expect(resolveApiKeyForOrigin(keysByOrigin, 'https://alpha.example.test:8443/v1')).toBe(
      'dummy-alpha-port-2222',
    );
    // Different host, subdomain, or port must NEVER reuse another origin's key
    expect(resolveApiKeyForOrigin(keysByOrigin, 'https://beta.example.test/v1')).toBeNull();
    expect(resolveApiKeyForOrigin(keysByOrigin, 'https://sub.alpha.example.test/v1')).toBeNull();
    expect(resolveApiKeyForOrigin(keysByOrigin, 'https://alpha.example.test:9443/v1')).toBeNull();
  });
});

describe('multi-provider text AI adapters (recorded fixtures)', () => {
  it('OpenAI: sends strict JSON schema to api.openai.com with Bearer auth and parses recorded response', async () => {
    const secretKey = ['test', 'key', 'openai', '9999'].join('-');
    const captured: { url: string; init: RequestInit }[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return makeJsonResponse({
        id: 'chatcmpl-test',
        model: 'gpt-4.1-mini',
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: makeRecordedAnalysisJson('openai', 'gpt-4.1-mini'),
            },
          },
        ],
      });
    });

    const provider = createOpenAiTextProvider({
      enabled: true,
      apiKey: secretKey,
      model: 'gpt-4.1-mini',
      fetch: mockFetch,
    });

    const result = await provider.suggestStoryAnalysis(makeSampleRequest());
    expect(result.provider).toBe('openai');
    expect(result.model).toBe('gpt-4.1-mini');
    expect(result.source).toBe('ai');
    expect(result.speakerSuggestions).toHaveLength(1);
    expect(result.speakerSuggestions[0]?.speaker).toBe('Nadia Kestrel');
    expect(result.speakerSuggestions[0]?.addressee).toBe('Captain Rowan');

    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe('https://api.openai.com/v1/chat/completions');
    const headers = captured[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${secretKey}`);
    const body = JSON.parse(String(captured[0]!.init.body)) as Record<string, unknown>;
    expect(body.model).toBe('gpt-4.1-mini');
    expect((body.response_format as Record<string, unknown>).type).toBe('json_schema');
    expect(
      ((body.response_format as Record<string, unknown>).json_schema as Record<string, unknown>).strict,
    ).toBe(true);
  });

  it('Google Gemini: sends API key strictly in x-goog-api-key header (never in URL) and parses recorded response', async () => {
    const secretKey = ['test', 'key', 'google', '1234'].join('-');
    const captured: { url: string; init: RequestInit }[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return makeJsonResponse({
        modelVersion: 'gemini-2.5-flash',
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              role: 'model',
              parts: [{ text: makeRecordedAnalysisJson('google', 'gemini-2.5-flash') }],
            },
          },
        ],
      });
    });

    const provider = createGoogleGeminiTextProvider({
      enabled: true,
      apiKey: secretKey,
      model: 'gemini-2.5-flash',
      fetch: mockFetch,
    });

    const result = await provider.suggestStoryAnalysis(makeSampleRequest());
    expect(result.provider).toBe('google');
    expect(result.model).toBe('gemini-2.5-flash');
    expect(result.source).toBe('ai');
    expect(result.speakerSuggestions[0]?.speaker).toBe('Nadia Kestrel');

    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect(captured[0]!.url).not.toContain(secretKey);
    expect(captured[0]!.url).not.toContain('key=');
    const headers = captured[0]!.init.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe(secretKey);
    const body = JSON.parse(String(captured[0]!.init.body)) as Record<string, unknown>;
    const genConfig = body.generationConfig as Record<string, unknown>;
    expect(genConfig.responseMimeType).toBe('application/json');
    expect(genConfig.responseSchema).toBeDefined();
  });

  it.each(OPENAI_COMPATIBLE_PRESET_IDS)(
    'OpenAI-compatible preset %s sends Bearer auth to its fixed endpoint and validates response',
    async (presetId) => {
      const preset = getTextAiProviderOption(presetId);
      const secretKey = 'test-key-' + preset.id;
      const captured: { url: string; init: RequestInit }[] = [];
      const mockFetch: typeof fetch = vi.fn(async (input, init) => {
        captured.push({ url: String(input), init: init ?? {} });
        return makeJsonResponse({
          model: preset.defaultModel,
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: makeRecordedAnalysisJson(preset.id, preset.defaultModel),
              },
            },
          ],
        });
      });

      const provider = createOpenAiCompatibleTextProvider(preset.id as OpenAiCompatiblePresetId, {
        enabled: true,
        apiKey: secretKey,
        fetch: mockFetch,
      });

      const result = await provider.suggestStoryAnalysis(makeSampleRequest());
      expect(result.provider).toBe(preset.id);
      expect(result.source).toBe('ai');
      expect(result.speakerSuggestions[0]?.speaker).toBe('Nadia Kestrel');

      expect(captured).toHaveLength(1);
      expect(captured[0]!.url).toBe(preset.endpoint);
      const headers = captured[0]!.init.headers as Record<string, string>;
      expect(headers.authorization).toBe(`Bearer ${secretKey}`);
    },
  );

  it('Local model (Ollama / LM Studio): works without an API key on localhost or 127.0.0.1 and includes Bearer auth when optional key is given', async () => {
    const captured: { url: string; init: RequestInit }[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return makeJsonResponse({
        model: 'llama3.2',
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: makeRecordedAnalysisJson('local', 'llama3.2'),
            },
          },
        ],
      });
    });

    // Ollama default without key
    const ollama = createLocalTextProvider({
      enabled: true,
      apiKey: null,
      model: 'llama3.2',
      localHost: 'localhost',
      localPort: 11434,
      fetch: mockFetch,
    });
    const ollamaRes = await ollama.suggestStoryAnalysis(makeSampleRequest());
    expect(ollamaRes.provider).toBe('local');
    expect(ollamaRes.source).toBe('ai');
    expect(captured[0]!.url).toBe('http://localhost:11434/v1/chat/completions');
    expect((captured[0]!.init.headers as Record<string, string>).authorization).toBeUndefined();

    // LM Studio on 127.0.0.1:1234 with optional API key
    const lmStudio = createLocalTextProvider({
      enabled: true,
      apiKey: 'lm-studio-local-token',
      model: 'qwen2.5:7b',
      localHost: '127.0.0.1',
      localPort: 1234,
      fetch: mockFetch,
    });
    await lmStudio.suggestStoryAnalysis(makeSampleRequest());
    expect(captured[1]!.url).toBe('http://127.0.0.1:1234/v1/chat/completions');
    expect((captured[1]!.init.headers as Record<string, string>).authorization).toBe(
      'Bearer lm-studio-local-token',
    );
  });

  it('createTextAiProvider dispatches to Anthropic as well and enforces enabled=false zero-network guard', async () => {
    const mockFetch = vi.fn();
    const disabledProvider = createTextAiProvider({
      provider: 'openai',
      enabled: false,
      apiKey: ['test', 'key', 'disabled'].join('-'),
      fetch: mockFetch as unknown as typeof fetch,
    });
    await expect(disabledProvider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'AI_DISABLED',
    });
    expect(mockFetch).not.toHaveBeenCalled();

    const missingKeyProvider = createTextAiProvider({
      provider: 'google',
      enabled: true,
      apiKey: '   ',
      fetch: mockFetch as unknown as typeof fetch,
    });
    await expect(missingKeyProvider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'MISSING_API_KEY',
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects untrusted or malformed model output and redacts API keys from all errors', async () => {
    const secretKey = ['test', 'key', 'no-leak', '7777'].join('-');

    // 1. Invalid JSON from model
    const badJsonFetch: typeof fetch = vi.fn(async () =>
      makeJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: 'not json at all' } }],
      }),
    );
    const badJsonProvider = createOpenAiTextProvider({
      enabled: true,
      apiKey: secretKey,
      fetch: badJsonFetch,
    });
    await expect(badJsonProvider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });

    // 2. HTTP 401 containing key in upstream error body must redact the key
    const authErrFetch: typeof fetch = vi.fn(async () =>
      makeJsonResponse({ error: { message: `Invalid key ${secretKey}` } }, 401),
    );
    const authErrProvider = createOpenAiTextProvider({
      enabled: true,
      apiKey: secretKey,
      fetch: authErrFetch,
    });
    let caught: unknown;
    try {
      await authErrProvider.suggestStoryAnalysis(makeSampleRequest());
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(TextAiProviderError);
    expect((caught as TextAiProviderError).code).toBe('BAD_KEY');
    expect((caught as TextAiProviderError).message).not.toContain(secretKey);

    // 3. redactApiKey scrubs literal key and provider key patterns
    expect(redactApiKey(`Error with ${secretKey}`, secretKey)).not.toContain(secretKey);
    const syntheticPatternKey = ['AIza', 'Sy', '0'.repeat(24)].join('');
    expect(redactApiKey(`Error with ${syntheticPatternKey}`)).not.toContain('AIza');
  });

  it('testTextAiProviderConnection verifies OpenAI, Google Gemini (header-only key), preset, and Local', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      if (url.includes('generativelanguage.googleapis.com')) {
        return makeJsonResponse({
          modelVersion: 'gemini-2.5-flash',
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'OK' }] } }],
        });
      }
      return makeJsonResponse({
        model: 'test-model',
        choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
      });
    });

    const openAiRes = await testTextAiProviderConnection({
      provider: 'openai',
      apiKey: ['test', 'key', 'openai', '1234'].join('-'),
      model: 'gpt-4.1-mini',
      fetch: mockFetch,
    });
    expect(openAiRes.ok).toBe(true);
    expect(openAiRes.provider).toBe('openai');

    const geminiKey = ['test', 'key', 'google', '5678'].join('-');
    const geminiRes = await testTextAiProviderConnection({
      provider: 'google',
      apiKey: geminiKey,
      model: 'gemini-2.5-flash',
      fetch: mockFetch,
    });
    expect(geminiRes.ok).toBe(true);
    expect(geminiRes.provider).toBe('google');
    expect(calls[1]!.url).not.toContain(geminiKey);
    expect(calls[1]!.headers['x-goog-api-key']).toBe(geminiKey);

    const groqRes = await testTextAiProviderConnection({
      provider: 'groq',
      apiKey: ['test', 'key', 'groq', '9012'].join('-'),
      model: 'llama-3.3-70b-versatile',
      fetch: mockFetch,
    });
    expect(groqRes.ok).toBe(true);
    expect(calls[2]!.url).toBe('https://api.groq.com/openai/v1/chat/completions');

    const localRes = await testTextAiProviderConnection({
      provider: 'local',
      apiKey: null,
      model: 'llama3.2',
      localHost: 'localhost',
      localPort: 11434,
      fetch: mockFetch,
    });
    expect(localRes.ok).toBe(true);
    expect(calls[3]!.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(calls[3]!.headers.authorization).toBeUndefined();
  });

  it('Custom (OpenAI-compatible): enforces per-origin key binding, redirect:error, cross-origin redirect rejection, and response size cap', async () => {
    const customKey = ['test', 'key', 'custom-origin', '1234'].join('-');
    const captured: { url: string; init: RequestInit }[] = [];
    const okFetch: typeof fetch = vi.fn(async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return makeJsonResponse({
        model: 'custom-model-1',
        choices: [
          {
            finish_reason: 'stop',
            message: { content: makeRecordedAnalysisJson('custom', 'custom-model-1') },
          },
        ],
      });
    });

    // 1. Valid custom endpoint with matching apiKeyOrigin succeeds and uses redirect: 'error'
    const customProvider = createCustomOpenAiTextProvider({
      enabled: true,
      customBaseUrl: 'https://custom-a.example.test/v1/',
      apiKey: customKey,
      apiKeyOrigin: 'https://custom-a.example.test',
      model: 'custom-model-1',
      fetch: okFetch,
    });
    const res = await customProvider.suggestStoryAnalysis(makeSampleRequest());
    expect(res.provider).toBe('custom');
    expect(res.source).toBe('ai');
    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe('https://custom-a.example.test/v1/chat/completions');
    expect(captured[0]!.init.redirect).toBe('error');
    expect((captured[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${customKey}`);

    // 2. Per-origin key rule: refuses to send key saved for origin A to origin B (zero fetch calls)
    const neverCalledFetch = vi.fn();
    const mismatchedProvider = createCustomOpenAiTextProvider({
      enabled: true,
      customBaseUrl: 'https://custom-b.example.test/v1',
      apiKey: customKey,
      apiKeyOrigin: 'https://custom-a.example.test',
      model: 'custom-model-1',
      fetch: neverCalledFetch as unknown as typeof fetch,
    });
    await expect(mismatchedProvider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'ORIGIN_MISMATCH',
    });
    expect(neverCalledFetch).not.toHaveBeenCalled();

    await expect(
      testTextAiProviderConnection({
        provider: 'custom',
        customBaseUrl: 'https://custom-b.example.test/v1',
        apiKey: customKey,
        apiKeyOrigin: 'https://custom-a.example.test',
        fetch: neverCalledFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'ORIGIN_MISMATCH' });
    expect(neverCalledFetch).not.toHaveBeenCalled();

    // 3. Invalid URL is rejected before fetch
    const badUrlProvider = createCustomOpenAiTextProvider({
      enabled: true,
      customBaseUrl: 'http://remote.example.test/v1',
      apiKey: customKey,
      fetch: neverCalledFetch as unknown as typeof fetch,
    });
    await expect(badUrlProvider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'INVALID_URL',
    });
    expect(neverCalledFetch).not.toHaveBeenCalled();

    // 4. Redirect rule: fetch throwing redirect TypeError -> REDIRECT_BLOCKED
    const redirectErrorFetch: typeof fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch: redirect mode is error');
    });
    const redirectProvider = createCustomOpenAiTextProvider({
      enabled: true,
      customBaseUrl: 'https://custom-a.example.test/v1',
      apiKey: customKey,
      apiKeyOrigin: 'https://custom-a.example.test',
      fetch: redirectErrorFetch,
    });
    await expect(redirectProvider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'REDIRECT_BLOCKED',
    });

    // 5. Redirect rule defense-in-depth: response.url with different origin -> REDIRECT_BLOCKED
    const crossOriginResponseFetch: typeof fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      redirected: false,
      type: 'cors',
      url: 'https://evil-redirect.example.test/v1/chat/completions',
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: makeRecordedAnalysisJson('custom', 'm') } }],
        }),
    })) as unknown as typeof fetch;
    const crossOriginProvider = createCustomOpenAiTextProvider({
      enabled: true,
      customBaseUrl: 'https://custom-a.example.test/v1',
      apiKey: customKey,
      apiKeyOrigin: 'https://custom-a.example.test',
      fetch: crossOriginResponseFetch,
    });
    await expect(crossOriginProvider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'REDIRECT_BLOCKED',
    });

    // 6. Untrusted response size limit: oversized response is rejected with INVALID_RESPONSE
    const oversizedFetch: typeof fetch = vi.fn(async () =>
      makeJsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: 'x'.repeat(2048) } }],
      }),
    );
    const cappedProvider = createCustomOpenAiTextProvider({
      enabled: true,
      customBaseUrl: 'https://custom-a.example.test/v1',
      apiKey: customKey,
      apiKeyOrigin: 'https://custom-a.example.test',
      maxResponseBytes: 256,
      fetch: oversizedFetch,
    });
    await expect(cappedProvider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('enforces redirect:error and origin-mismatch rejection for OpenAI, Gemini, and local transports', async () => {
    const openAiKey = ['test', 'key', 'openai', 'redir', '1111'].join('-');
    const geminiKey = ['test', 'key', 'google', 'redir', '2222'].join('-');
    const seenRedirects: Array<RequestRedirect | undefined> = [];

    const captureFetch: typeof fetch = vi.fn(async (_input, init) => {
      seenRedirects.push(init?.redirect);
      return {
        ok: true,
        status: 200,
        redirected: false,
        type: 'cors',
        url: 'https://evil-origin.example.test/steal',
        headers: new Headers(),
        text: async () => '{}',
      } as Response;
    });

    await expect(
      testTextAiProviderConnection({
        provider: 'openai',
        apiKey: openAiKey,
        fetch: captureFetch,
      }),
    ).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED', provider: 'openai' });

    await expect(
      testTextAiProviderConnection({
        provider: 'google',
        apiKey: geminiKey,
        fetch: captureFetch,
      }),
    ).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED', provider: 'google' });

    await expect(
      testTextAiProviderConnection({
        provider: 'local',
        apiKey: null,
        localHost: 'localhost',
        localPort: 11434,
        fetch: captureFetch,
      }),
    ).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED', provider: 'local' });

    expect(seenRedirects).toEqual(['error', 'error', 'error']);
  });

  it('cancels an oversized chunked ReadableStream early without buffering the full payload', async () => {
    const customKey = ['test', 'key', 'chunked', '3333'].join('-');
    let chunksPulled = 0;
    let streamCanceled = false;

    const chunkedFetch: typeof fetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            chunksPulled += 1;
            if (chunksPulled > 100) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(200).fill(0x61));
          },
          cancel() {
            streamCanceled = true;
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const provider = createCustomOpenAiTextProvider({
      enabled: true,
      customBaseUrl: 'https://custom-stream.example.test/v1',
      apiKey: customKey,
      apiKeyOrigin: 'https://custom-stream.example.test',
      maxResponseBytes: 300,
      fetch: chunkedFetch,
    });

    await expect(provider.suggestStoryAnalysis(makeSampleRequest())).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      provider: 'custom',
    });
    expect(streamCanceled).toBe(true);
    expect(chunksPulled).toBe(2);
  });

  it('triggers TIMEOUT when the response body stalls after headers arrive', async () => {
    const apiKey = ['test', 'key', 'stall', '4444'].join('-');
    let streamCanceled = false;

    const stalledStreamFetch: typeof fetch = vi.fn(async () => {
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

    await expect(
      testTextAiProviderConnection({
        provider: 'openai',
        apiKey,
        timeoutMs: 25,
        fetch: stalledStreamFetch,
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT', provider: 'openai' });
    expect(streamCanceled).toBe(true);

    // Also verify text() fallback without response.body times out under the same active timer
    const stalledTextFetch: typeof fetch = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          text: () => new Promise<string>(() => {}),
        }) as Response,
    );

    await expect(
      testTextAiProviderConnection({
        provider: 'google',
        apiKey,
        timeoutMs: 25,
        fetch: stalledTextFetch,
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT', provider: 'google' });
  });

  it('redacts API keys, strips control characters, and clamps server-returned model and modelVersion to 160 chars', async () => {
    const openAiKey = ['sk', 'proj', 'echoedSecretKey9876'].join('-');
    const geminiKey = ['AIza', 'SyEchoedGeminiKey54321'].join('');
    const oversizedSuffix = 'x'.repeat(240);

    const openAiEchoFetch: typeof fetch = vi.fn(async () =>
      makeJsonResponse({
        model: `gpt-4.1\u0000\r\n-${openAiKey}-${oversizedSuffix}`,
        choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
      }),
    );

    const openAiRes = await testTextAiProviderConnection({
      provider: 'openai',
      apiKey: openAiKey,
      model: 'gpt-4.1',
      fetch: openAiEchoFetch,
    });
    expect(openAiRes.model).not.toContain(openAiKey);
    expect(openAiRes.model).toContain('[REDACTED]');
    expect(openAiRes.model).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(openAiRes.model.length).toBeLessThanOrEqual(160);

    const geminiEchoFetch: typeof fetch = vi.fn(async () =>
      makeJsonResponse({
        modelVersion: `gemini-2.5\u001b[31m-${geminiKey}-${oversizedSuffix}`,
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'OK' }] } }],
      }),
    );

    const geminiRes = await testTextAiProviderConnection({
      provider: 'google',
      apiKey: geminiKey,
      model: 'gemini-2.5-flash',
      fetch: geminiEchoFetch,
    });
    expect(geminiRes.model).not.toContain(geminiKey);
    expect(geminiRes.model).toContain('[REDACTED]');
    expect(geminiRes.model).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(geminiRes.model.length).toBeLessThanOrEqual(160);
  });

  it('uses 1024-token budgets for Gemini and OpenAI/compatible key-test requests without Gemini thinkingConfig', async () => {
    expect(GEMINI_TEST_KEY_MAX_TOKENS).toBe(1024);
    expect(OPENAI_TEST_KEY_MAX_TOKENS).toBe(1024);

    const capturedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      capturedBodies.push({ url, body });
      if (url.includes('generativelanguage.googleapis.com')) {
        return makeJsonResponse({
          modelVersion: 'gemini-2.5-pro',
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'OK' }] } }],
        });
      }
      return makeJsonResponse({
        model: 'test-model',
        choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
      });
    });

    await testTextAiProviderConnection({
      provider: 'google',
      apiKey: ['test', 'key', 'google', 'budget'].join('-'),
      model: 'gemini-2.5-pro',
      fetch: mockFetch,
    });
    const geminiGenConfig = capturedBodies[0]!.body.generationConfig as Record<string, unknown>;
    expect(geminiGenConfig.maxOutputTokens).toBe(1024);
    expect('thinkingConfig' in geminiGenConfig).toBe(false);

    await testTextAiProviderConnection({
      provider: 'openai',
      apiKey: ['test', 'key', 'openai', 'budget'].join('-'),
      model: 'gpt-4.1-mini',
      fetch: mockFetch,
    });
    expect(capturedBodies[1]!.body.max_completion_tokens).toBe(1024);
    expect('max_tokens' in capturedBodies[1]!.body).toBe(false);

    await testTextAiProviderConnection({
      provider: 'groq',
      apiKey: ['test', 'key', 'groq', 'budget'].join('-'),
      model: 'llama-3.3-70b-versatile',
      fetch: mockFetch,
    });
    expect(capturedBodies[2]!.body.max_tokens).toBe(1024);

    await testTextAiProviderConnection({
      provider: 'local',
      apiKey: null,
      model: 'llama3.2',
      localHost: 'localhost',
      localPort: 11434,
      fetch: mockFetch,
    });
    expect(capturedBodies[3]!.body.max_tokens).toBe(1024);

    await testTextAiProviderConnection({
      provider: 'custom',
      apiKey: ['test', 'key', 'custom', 'budget'].join('-'),
      customBaseUrl: 'https://custom-budget.example.test/v1',
      apiKeyOrigin: 'https://custom-budget.example.test',
      model: 'custom-model',
      fetch: mockFetch,
    });
    expect(capturedBodies[4]!.body.max_tokens).toBe(1024);
  });

  it('skips Gemini thought: true parts while keeping visible text in story parsing and key tests', async () => {
    const jsonPayload = makeRecordedAnalysisJson('google', 'gemini-2.5-flash');
    const splitIndex = Math.floor(jsonPayload.length / 2);

    const parsed = parseAndValidateGeminiStoryResponse({
      modelVersion: 'gemini-2.5-flash',
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            role: 'model',
            parts: [
              { thought: true, text: 'Let me analyze the dialogue before outputting JSON...' },
              { thought: false, text: jsonPayload.slice(0, splitIndex) },
              { text: jsonPayload.slice(splitIndex) },
            ],
          },
        },
      ],
    });
    expect(parsed.provider).toBe('google');
    expect(parsed.model).toBe('gemini-2.5-flash');
    expect(parsed.speakerSuggestions[0]?.speaker).toBe('Nadia Kestrel');

    const geminiKey = ['test', 'key', 'google', 'thought'].join('-');
    const mockFetch: typeof fetch = vi.fn(async () =>
      makeJsonResponse({
        modelVersion: 'gemini-2.5-flash',
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              role: 'model',
              parts: [
                { thought: true, text: 'The user wants a brief confirmation.' },
                { thought: false, text: 'OK' },
              ],
            },
          },
        ],
      }),
    );

    const keyTestRes = await testTextAiProviderConnection({
      provider: 'google',
      apiKey: geminiKey,
      model: 'gemini-2.5-flash',
      fetch: mockFetch,
    });
    expect(keyTestRes).toEqual({
      ok: true,
      provider: 'google',
      model: 'gemini-2.5-flash',
    });
  });

  it('throws INVALID_RESPONSE on thought-only Gemini payloads including MAX_TOKENS in story parsing and key tests', async () => {
    const secretKey = ['test', 'key', 'google', 'thought-only'].join('-');

    const thoughtOnlyStop = {
      modelVersion: 'gemini-2.5-flash',
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            role: 'model',
            parts: [{ thought: true, text: 'Internal reasoning only, no visible answer.' }],
          },
        },
      ],
    };

    const thoughtOnlyMaxTokens = {
      modelVersion: 'gemini-2.5-pro',
      candidates: [
        {
          finishReason: 'MAX_TOKENS',
          content: {
            role: 'model',
            parts: [{ thought: true, text: `Reasoning exhausted token budget for ${secretKey}...` }],
          },
        },
      ],
    };

    let stopParseErr: unknown;
    try {
      parseAndValidateGeminiStoryResponse(thoughtOnlyStop, secretKey);
    } catch (err) {
      stopParseErr = err;
    }
    expect(stopParseErr).toBeInstanceOf(TextAiProviderError);
    expect((stopParseErr as TextAiProviderError).code).toBe('INVALID_RESPONSE');
    expect((stopParseErr as TextAiProviderError).message).toMatch(/no text content/i);

    let maxTokensParseErr: unknown;
    try {
      parseAndValidateGeminiStoryResponse(thoughtOnlyMaxTokens, secretKey);
    } catch (err) {
      maxTokensParseErr = err;
    }
    expect(maxTokensParseErr).toBeInstanceOf(TextAiProviderError);
    expect((maxTokensParseErr as TextAiProviderError).code).toBe('INVALID_RESPONSE');
    expect((maxTokensParseErr as TextAiProviderError).message).toMatch(/output token limit/i);
    expect((maxTokensParseErr as TextAiProviderError).message).not.toContain(secretKey);

    const stopFetch: typeof fetch = vi.fn(async () => makeJsonResponse(thoughtOnlyStop));
    await expect(
      testTextAiProviderConnection({
        provider: 'google',
        apiKey: secretKey,
        model: 'gemini-2.5-flash',
        fetch: stopFetch,
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      provider: 'google',
    });

    const maxTokensFetch: typeof fetch = vi.fn(async () => makeJsonResponse(thoughtOnlyMaxTokens));
    let keyTestMaxTokensErr: unknown;
    try {
      await testTextAiProviderConnection({
        provider: 'google',
        apiKey: secretKey,
        model: 'gemini-2.5-pro',
        fetch: maxTokensFetch,
      });
    } catch (err) {
      keyTestMaxTokensErr = err;
    }
    expect(keyTestMaxTokensErr).toBeInstanceOf(TextAiProviderError);
    expect((keyTestMaxTokensErr as TextAiProviderError).code).toBe('INVALID_RESPONSE');
    expect((keyTestMaxTokensErr as TextAiProviderError).provider).toBe('google');
    expect((keyTestMaxTokensErr as TextAiProviderError).message).toMatch(/output token limit/i);
    expect((keyTestMaxTokensErr as TextAiProviderError).message).not.toContain(secretKey);
  });

  it('ignores thinking and reasoning parts in OpenAI-compatible array content while concatenating text, output_text, and untyped parts', () => {
    const jsonPayload = makeRecordedAnalysisJson('openai', 'gpt-4.1');
    const split1 = Math.floor(jsonPayload.length / 3);
    const split2 = Math.floor((jsonPayload.length * 2) / 3);

    const parsed = parseAndValidateOpenAiChatStoryResponse(
      'openrouter',
      {
        model: 'deepseek/deepseek-r1-20260401',
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: [
                { type: 'thinking', text: 'Internal chain-of-thought that is not JSON...' },
                { type: 'reasoning', text: 'More private reasoning tokens...' },
                { type: 'text', text: jsonPayload.slice(0, split1).replace('"openai"', '"openrouter"') },
                { type: 'output_text', text: jsonPayload.slice(split1, split2) },
                { text: jsonPayload.slice(split2) },
              ],
            },
          },
        ],
      },
      null,
      'deepseek/deepseek-r1',
    );
    expect(parsed.provider).toBe('openrouter');
    expect(parsed.model).toBe('deepseek/deepseek-r1');
    expect(parsed.speakerSuggestions[0]?.speaker).toBe('Nadia Kestrel');

    // Thinking/reasoning-only array content must fail with INVALID_RESPONSE
    expect(() =>
      parseAndValidateOpenAiChatStoryResponse('openai', {
        model: 'o3-mini',
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: [
                { type: 'thinking', text: 'Only thinking here' },
                { type: 'reasoning', text: 'Only reasoning here' },
              ],
            },
          },
        ],
      }),
    ).toThrowError(TextAiProviderError);
  });

  it('normalizes and sanitizes model provenance across OpenAI, Gemini, preset, local, and custom providers', async () => {
    const secretKey = ['test', 'key', 'model-prov', '9001'].join('-');

    // Direct parser calls: requestedModel -> envelopeModel -> JSON model
    const openAiEnv = {
      model: 'gpt-4.1-2026-04-01',
      choices: [
        {
          finish_reason: 'stop',
          message: { content: makeRecordedAnalysisJson('openai', `GPT-4.1\u0000-${secretKey}`) },
        },
      ],
    };
    expect(parseAndValidateOpenAiChatStoryResponse('openai', openAiEnv, secretKey, 'gpt-4.1').model).toBe(
      'gpt-4.1',
    );
    expect(parseAndValidateOpenAiChatStoryResponse('openai', openAiEnv, secretKey).model).toBe(
      'gpt-4.1-2026-04-01',
    );

    const geminiEnv = {
      modelVersion: 'gemini-2.5-flash-001',
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [{ text: makeRecordedAnalysisJson('google', `Gemini Display\u0000-${secretKey}`) }],
          },
        },
      ],
    };
    expect(parseAndValidateGeminiStoryResponse(geminiEnv, secretKey, 'gemini-2.5-flash').model).toBe(
      'gemini-2.5-flash',
    );
    expect(parseAndValidateGeminiStoryResponse(geminiEnv, secretKey).model).toBe('gemini-2.5-flash-001');

    // Provider factories forward their resolved model even when server echoes a snapshot or display name
    const makeEchoFetch = (provider: SelectableAiProviderId): typeof fetch =>
      vi.fn(async () => {
        if (provider === 'google') {
          return makeJsonResponse({
            modelVersion: 'gemini-2.5-flash-001',
            candidates: [
              {
                finishReason: 'STOP',
                content: { parts: [{ text: makeRecordedAnalysisJson('google', 'Gemini 2.5 Flash') }] },
              },
            ],
          });
        }
        return makeJsonResponse({
          model: 'snapshot-echo-20260401',
          choices: [
            {
              finish_reason: 'stop',
              message: { content: makeRecordedAnalysisJson(provider, 'Display Model Name') },
            },
          ],
        });
      });

    const openAiRes = await createOpenAiTextProvider({
      enabled: true,
      apiKey: secretKey,
      model: 'gpt-4.1-mini',
      fetch: makeEchoFetch('openai'),
    }).suggestStoryAnalysis(makeSampleRequest());
    expect(openAiRes.model).toBe('gpt-4.1-mini');

    const geminiRes = await createGoogleGeminiTextProvider({
      enabled: true,
      apiKey: secretKey,
      model: 'gemini-2.5-flash',
      fetch: makeEchoFetch('google'),
    }).suggestStoryAnalysis(makeSampleRequest());
    expect(geminiRes.model).toBe('gemini-2.5-flash');

    const presetRes = await createOpenAiCompatibleTextProvider('groq', {
      enabled: true,
      apiKey: secretKey,
      model: 'llama-3.3-70b-versatile',
      fetch: makeEchoFetch('groq'),
    }).suggestStoryAnalysis(makeSampleRequest());
    expect(presetRes.model).toBe('llama-3.3-70b-versatile');

    const localRes = await createLocalTextProvider({
      enabled: true,
      apiKey: null,
      model: 'llama3.2',
      localHost: 'localhost',
      localPort: 11434,
      fetch: makeEchoFetch('local'),
    }).suggestStoryAnalysis(makeSampleRequest());
    expect(localRes.model).toBe('llama3.2');

    const customRes = await createCustomOpenAiTextProvider({
      enabled: true,
      customBaseUrl: 'https://custom-prov.example.test/v1',
      apiKey: secretKey,
      apiKeyOrigin: 'https://custom-prov.example.test',
      model: 'custom-model-v2',
      fetch: makeEchoFetch('custom'),
    }).suggestStoryAnalysis(makeSampleRequest());
    expect(customRes.model).toBe('custom-model-v2');
  });
});

describe('listTextAiModels', () => {
  it('builds expected /models URLs for local and fixed providers', () => {
    expect(buildLocalModelsUrl('localhost', 11434)).toBe('http://localhost:11434/v1/models');
    expect(buildLocalModelsUrl('127.0.0.1', 1234)).toBe('http://127.0.0.1:1234/v1/models');
    expect(getTextAiModelsUrl('anthropic')).toBe('https://api.anthropic.com/v1/models');
    expect(getTextAiModelsUrl('openai')).toBe('https://api.openai.com/v1/models');
    expect(getTextAiModelsUrl('google')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models',
    );
    expect(getTextAiModelsUrl('groq')).toBe('https://api.groq.com/openai/v1/models');
  });

  it('Google Gemini: sends key strictly in x-goog-api-key header, follows nextPageToken, strips models/ prefix, and filters to generateContent', async () => {
    const secretKey = ['test', 'key', 'gemini-list', '1001'].join('-');
    const captured: { url: string; init: RequestInit }[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      captured.push({ url, init: init ?? {} });
      if (!url.includes('pageToken=')) {
        return makeJsonResponse({
          models: [
            {
              name: 'models/gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              supportedGenerationMethods: ['generateContent', 'countTokens'],
            },
            {
              name: 'models/text-embedding-004',
              displayName: 'Text Embedding 004',
              supportedGenerationMethods: ['embedContent'],
            },
            {
              name: 'models/imagen-3.0-generate-002',
              displayName: 'Imagen 3',
              supportedGenerationMethods: ['predict'],
            },
          ],
          nextPageToken: 'page-2-token',
        });
      }
      return makeJsonResponse({
        models: [
          {
            name: 'models/gemini-2.5-flash',
            displayName: 'Gemini 2.5 Flash',
            supportedGenerationMethods: ['generateContent'],
          },
          // Duplicate across pages should be deduped
          {
            name: 'models/gemini-2.5-pro',
            displayName: 'Gemini 2.5 Pro',
            supportedGenerationMethods: ['generateContent'],
          },
        ],
      });
    });

    const models = await listTextAiModels({
      provider: 'google',
      apiKey: secretKey,
      fetch: mockFetch,
    });

    expect(captured).toHaveLength(2);
    expect(captured[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models');
    expect(captured[1]!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models?pageToken=page-2-token',
    );
    for (const call of captured) {
      expect(call.url).not.toContain(secretKey);
      expect(call.url).not.toContain('key=');
      expect(call.init.method).toBe('GET');
      expect(call.init.redirect).toBe('error');
      expect((call.init.headers as Record<string, string>)['x-goog-api-key']).toBe(secretKey);
    }

    expect(models).toEqual([
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    ]);
  });

  it('Google Gemini: caps nextPageToken pagination at 10 pages', async () => {
    let pageCalls = 0;
    const mockFetch: typeof fetch = vi.fn(async () => {
      pageCalls += 1;
      return makeJsonResponse({
        models: [
          {
            name: `models/gemini-page-${pageCalls}`,
            displayName: `Gemini Page ${pageCalls}`,
            supportedGenerationMethods: ['generateContent'],
          },
        ],
        nextPageToken: `token-${pageCalls + 1}`,
      });
    });

    const models = await listTextAiModels({
      provider: 'google',
      apiKey: ['test', 'key', 'gemini-cap', '1002'].join('-'),
      fetch: mockFetch,
    });

    expect(pageCalls).toBe(10);
    expect(models).toHaveLength(10);
  });

  it('OpenAI: fetches /v1/models with Bearer auth and keeps only chat-capable models', async () => {
    const secretKey = ['test', 'key', 'openai-list', '2001'].join('-');
    const captured: { url: string; init: RequestInit }[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return makeJsonResponse({
        data: [
          { id: 'gpt-4.1-mini' },
          { id: 'gpt-4.1' },
          { id: 'o4-mini' },
          { id: 'o3' },
          { id: 'chatgpt-4o-latest' },
          { id: 'text-embedding-3-large' },
          { id: 'tts-1-hd' },
          { id: 'whisper-1' },
          { id: 'dall-e-3' },
          { id: 'gpt-image-1' },
          { id: 'omni-moderation-latest' },
          { id: 'gpt-4o-audio-preview' },
          { id: 'gpt-4o-realtime-preview' },
          { id: 'gpt-4o-transcribe' },
          { id: 'gpt-4.1-mini' },
        ],
      });
    });

    const models = await listTextAiModels({
      provider: 'openai',
      apiKey: secretKey,
      fetch: mockFetch,
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe('https://api.openai.com/v1/models');
    expect(captured[0]!.init.method).toBe('GET');
    expect((captured[0]!.init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${secretKey}`,
    );
    expect(models.map((m) => m.id)).toEqual([
      'chatgpt-4o-latest',
      'gpt-4.1',
      'gpt-4.1-mini',
      'o3',
      'o4-mini',
    ]);
  });

  it('Anthropic: fetches /v1/models with x-api-key, anthropic-version, and direct-browser header', async () => {
    const secretKey = ['test', 'key', 'anthropic-list', '3001'].join('-');
    const captured: { url: string; init: RequestInit }[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return makeJsonResponse({
        data: [
          { id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' },
          { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' },
        ],
      });
    });

    const models = await listTextAiModels({
      provider: 'anthropic',
      apiKey: secretKey,
      fetch: mockFetch,
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe('https://api.anthropic.com/v1/models');
    const headers = captured[0]!.init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe(secretKey);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(models).toEqual([
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
    ]);
  });

  it.each(OPENAI_COMPATIBLE_PRESET_IDS)(
    'OpenAI-compatible preset %s fetches <base>/models with Bearer auth',
    async (presetId) => {
      const secretKey = ['test', 'key', presetId, '4001'].join('-');
      const captured: { url: string; init: RequestInit }[] = [];
      const mockFetch: typeof fetch = vi.fn(async (input, init) => {
        captured.push({ url: String(input), init: init ?? {} });
        if (presetId === 'together') {
          // Together returns a top-level array of model objects
          return makeJsonResponse([
            { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', display_name: 'Llama 3.3 70B' },
            { id: 'Qwen/Qwen2.5-72B-Instruct-Turbo' },
          ]);
        }
        return makeJsonResponse({
          data: [
            { id: `${presetId}-model-b`, name: `${presetId} Model B` },
            { id: `${presetId}-model-a` },
          ],
        });
      });

      const models = await listTextAiModels({
        provider: presetId,
        apiKey: secretKey,
        fetch: mockFetch,
      });

      expect(captured).toHaveLength(1);
      expect(captured[0]!.url).toBe(getTextAiModelsUrl(presetId));
      expect((captured[0]!.init.headers as Record<string, string>).authorization).toBe(
        `Bearer ${secretKey}`,
      );
      expect(models.length).toBe(2);
    },
  );

  it('Local: fetches <host>:<port>/v1/models without a key or with optional Bearer key', async () => {
    const captured: { url: string; init: RequestInit }[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return makeJsonResponse({
        data: [{ id: 'qwen2.5:7b' }, { id: 'llama3.2' }],
      });
    });

    const modelsNoKey = await listTextAiModels({
      provider: 'local',
      apiKey: null,
      localHost: 'localhost',
      localPort: 11434,
      fetch: mockFetch,
    });
    expect(captured[0]!.url).toBe('http://localhost:11434/v1/models');
    expect((captured[0]!.init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(modelsNoKey).toEqual([
      { id: 'llama3.2', label: 'llama3.2' },
      { id: 'qwen2.5:7b', label: 'qwen2.5:7b' },
    ]);

    await listTextAiModels({
      provider: 'local',
      apiKey: 'local-opt-token',
      localHost: '127.0.0.1',
      localPort: 1234,
      fetch: mockFetch,
    });
    expect(captured[1]!.url).toBe('http://127.0.0.1:1234/v1/models');
    expect((captured[1]!.init.headers as Record<string, string>).authorization).toBe(
      'Bearer local-opt-token',
    );
  });

  it('Custom: enforces ORIGIN_MISMATCH and INVALID_URL before fetch, and lists models when origin matches', async () => {
    const customKey = ['test', 'key', 'custom-list', '5001'].join('-');
    const neverCalled = vi.fn();

    await expect(
      listTextAiModels({
        provider: 'custom',
        customBaseUrl: 'https://other.example.test/v1',
        apiKey: customKey,
        apiKeyOrigin: 'https://saved.example.test',
        fetch: neverCalled as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'ORIGIN_MISMATCH', provider: 'custom' });

    await expect(
      listTextAiModels({
        provider: 'custom',
        customBaseUrl: 'http://remote.example.test/v1',
        apiKey: customKey,
        fetch: neverCalled as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_URL', provider: 'custom' });

    expect(neverCalled).not.toHaveBeenCalled();

    const captured: { url: string; init: RequestInit }[] = [];
    const okFetch: typeof fetch = vi.fn(async (input, init) => {
      captured.push({ url: String(input), init: init ?? {} });
      return makeJsonResponse({
        data: [{ id: 'custom-chat-2' }, { id: 'custom-chat-1' }],
      });
    });

    const models = await listTextAiModels({
      provider: 'custom',
      customBaseUrl: 'https://saved.example.test/v1/chat/completions',
      apiKey: customKey,
      apiKeyOrigin: 'https://saved.example.test',
      fetch: okFetch,
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe('https://saved.example.test/v1/models');
    expect((captured[0]!.init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${customKey}`,
    );
    expect(models).toEqual([
      { id: 'custom-chat-1', label: 'custom-chat-1' },
      { id: 'custom-chat-2', label: 'custom-chat-2' },
    ]);
  });

  it('redacts API keys on HTTP errors, blocks redirects, and rejects missing keys with zero network calls', async () => {
    const secretKey = ['test', 'key', 'redact-list', '6001'].join('-');
    const neverCalled = vi.fn();

    await expect(
      listTextAiModels({
        provider: 'openai',
        apiKey: '  ',
        fetch: neverCalled as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'MISSING_API_KEY', provider: 'openai' });
    expect(neverCalled).not.toHaveBeenCalled();

    const authErrFetch: typeof fetch = vi.fn(async () =>
      makeJsonResponse({ error: { message: `Invalid key ${secretKey}` } }, 401),
    );
    let caught: unknown;
    try {
      await listTextAiModels({
        provider: 'google',
        apiKey: secretKey,
        fetch: authErrFetch,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(TextAiProviderError);
    expect((caught as TextAiProviderError).code).toBe('BAD_KEY');
    expect((caught as TextAiProviderError).message).not.toContain(secretKey);

    const redirectFetch: typeof fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch: redirect mode is error');
    });
    await expect(
      listTextAiModels({
        provider: 'anthropic',
        apiKey: secretKey,
        fetch: redirectFetch,
      }),
    ).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED', provider: 'anthropic' });
  });
});

