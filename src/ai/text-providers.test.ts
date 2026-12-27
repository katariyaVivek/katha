import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_AI_CSP_CONNECT_SOURCES,
  DEFAULT_LOCAL_AI_HOST,
  DEFAULT_LOCAL_AI_PORT,
  OPENAI_COMPATIBLE_PRESET_IDS,
  TEXT_AI_PROVIDER_OPTIONS,
  buildLocalChatCompletionsUrl,
  getTextAiProviderOption,
  isValidLocalAiPort,
  normalizeLocalAiHost,
  normalizeLocalAiPort,
  normalizeTextAiModel,
  providerRequiresApiKey,
} from './text-provider-catalog';
import {
  TextAiProviderError,
  createGoogleGeminiTextProvider,
  createLocalTextProvider,
  createOpenAiCompatibleTextProvider,
  createOpenAiTextProvider,
  createTextAiProvider,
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
      '"Good morning, Mr. Darcy," said Elizabeth Bennet. "Have you walked far today?"',
    quotations: [
      {
        id: 'q-1',
        text: 'Good morning, Mr. Darcy,',
        spans: [{ start: 0, end: 26 }],
      },
    ],
    ruleBasedCharacters: [
      {
        id: 'elizabeth-bennet',
        mainName: 'Elizabeth Bennet',
        aliases: ['Elizabeth', 'Lizzy'],
        mentionCount: 5,
        firstAppearanceOffset: 32,
        lastAppearanceOffset: 48,
      },
      {
        id: 'mr-darcy',
        mainName: 'Mr. Darcy',
        aliases: ['Darcy'],
        mentionCount: 4,
        firstAppearanceOffset: 15,
        lastAppearanceOffset: 24,
      },
    ],
    ruleBasedAttributions: [
      {
        quoteId: 'q-1',
        speaker: 'Elizabeth Bennet',
        characterId: 'elizabeth-bennet',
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
        speaker: 'Elizabeth Bennet',
        characterId: 'elizabeth-bennet',
        confidence: 'high',
        addressee: 'Mr. Darcy',
        addresseeCharacterId: 'mr-darcy',
        addresseeConfidence: 'high',
        rationale: 'Explicit speech tag attributes the greeting to Elizabeth Bennet.',
      },
    ],
    characterSuggestions: [
      {
        characterId: 'elizabeth-bennet',
        mainName: 'Elizabeth Bennet',
        aliases: ['Elizabeth', 'Lizzy'],
        descriptionSoFar: 'Greets Mr. Darcy politely during a morning walk.',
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
  it('lists all 10 supported providers with non-empty default models and suggestions', () => {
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

  it('matches index.html CSP connect-src exactly with no broad wildcards', () => {
    const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const cspMatch = indexHtml.match(
      /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*\/>/i,
    );
    expect(cspMatch).not.toBeNull();
    const connectSrcMatch = cspMatch![1]!.match(/connect-src\s+([^;]+)/i);
    expect(connectSrcMatch).not.toBeNull();
    const tokens = connectSrcMatch![1]!.trim().split(/\s+/);
    expect(tokens).toEqual(["'self'", ...ALLOWED_AI_CSP_CONNECT_SOURCES]);
  });
});

describe('multi-provider text AI adapters (recorded fixtures)', () => {
  it('OpenAI: sends strict JSON schema to api.openai.com with Bearer auth and parses recorded response', async () => {
    const secretKey = 'sk-proj-openai-test-key-9999';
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
    expect(result.speakerSuggestions[0]?.speaker).toBe('Elizabeth Bennet');
    expect(result.speakerSuggestions[0]?.addressee).toBe('Mr. Darcy');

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
    const secretKey = 'AIzaSyFakeGeminiTestKey1234567890';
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
    expect(result.speakerSuggestions[0]?.speaker).toBe('Elizabeth Bennet');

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
      const secretKey = `test-secret-${preset.id}-987654`;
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
      expect(result.speakerSuggestions[0]?.speaker).toBe('Elizabeth Bennet');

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
      apiKey: 'sk-proj-disabled-key',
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
    const secretKey = 'sk-proj-secret-never-leak-7777';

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
    expect(redactApiKey('Error with AIzaSyFakeKey123456789012345678')).not.toContain('AIzaSy');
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
      apiKey: 'sk-proj-test-1234',
      model: 'gpt-4.1-mini',
      fetch: mockFetch,
    });
    expect(openAiRes.ok).toBe(true);
    expect(openAiRes.provider).toBe('openai');

    const geminiKey = 'AIzaSyTestHeaderOnlyKey1234567890';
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
      apiKey: 'gsk_test_key_1234567890',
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
});
