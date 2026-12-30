import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  assertKeyNotLeaked,
  assertPrefixInvariance,
  assertPrefixOnlyPrompt,
  assertStrictEpubCsp,
} from '../../test/security/contract';
import { STRICT_EPUB_CSP } from '../renderer';
import {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_MESSAGES_URL,
  ANTHROPIC_MODEL_OPTIONS,
  AnthropicProviderError,
  DEFAULT_ANTHROPIC_MAX_TOKENS,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_ANTHROPIC_TIMEOUT_MS,
  TEST_KEY_MAX_TOKENS,
  buildAnthropicStoryAnalysisPrompt,
  createAnthropicAiProvider,
  normalizeAnthropicModel,
  parseAndValidateAnthropicStoryResponse,
  redactApiKey,
  supportsAnthropicEffort,
  testAnthropicApiKey,
} from './anthropic-provider';
import { parseAndValidateStoryAnalysisJson } from './story-prompt';
import type { AiStoryAnalysisRequest, AiStoryAnalysisResponse } from './types';

function createSampleRequest(prefixText = '"Where is the logbook?" asked Rowan. "In the boathouse," Clara replied.'): AiStoryAnalysisRequest {
  return {
    chapterTextUpToPosition: prefixText,
    quotations: [
      { id: 'q1', text: 'Where is the logbook?', spans: [{ start: 0, end: 23 }] },
      { id: 'q2', text: 'In the boathouse,', spans: [{ start: 37, end: 56 }] },
    ],
    ruleBasedCharacters: [
      {
        id: 'char-rowan',
        mainName: 'Captain Rowan',
        aliases: ['Rowan'],
        mentionCount: 2,
        firstAppearanceOffset: 24,
        lastAppearanceOffset: 30,
      },
      {
        id: 'char-clara',
        mainName: 'Clara Vance',
        aliases: ['Clara'],
        mentionCount: 1,
        firstAppearanceOffset: 57,
        lastAppearanceOffset: 62,
      },
    ],
    ruleBasedAttributions: [
      { quoteId: 'q1', speaker: 'Captain Rowan', characterId: 'char-rowan' },
      { quoteId: 'q2', speaker: 'Clara Vance', characterId: 'char-clara' },
    ],
  };
}

function createValidStoryResponse(model = DEFAULT_ANTHROPIC_MODEL): AiStoryAnalysisResponse {
  return {
    provider: 'anthropic',
    model,
    source: 'ai',
    speakerSuggestions: [
      {
        quoteId: 'q1',
        speaker: 'Captain Rowan',
        characterId: 'char-rowan',
        confidence: 'high',
        rationale: 'Explicit dialogue tag.',
      },
    ],
    characterSuggestions: [
      {
        characterId: 'char-rowan',
        mainName: 'Captain Rowan',
        aliases: ['Rowan'],
        descriptionSoFar: 'Looking for the logbook.',
      },
    ],
  };
}

function createMockResponse(status: number, body: unknown): Response {
  const serialized = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => serialized,
  } as Response;
}

describe('Anthropic AiProvider', () => {
  it('defaults to claude-sonnet-5-6, 8192 maxTokens, 1024 test-key maxTokens, and 60s timeout and exposes model options', () => {
    expect(DEFAULT_ANTHROPIC_MODEL).toBe('claude-sonnet-5-6');
    expect(DEFAULT_ANTHROPIC_MAX_TOKENS).toBe(8192);
    expect(TEST_KEY_MAX_TOKENS).toBe(1024);
    expect(DEFAULT_ANTHROPIC_TIMEOUT_MS).toBe(60_000);
    expect(ANTHROPIC_MODEL_OPTIONS[0]?.id).toBe('claude-sonnet-5-6');
    expect(normalizeAnthropicModel('claude-haiku-4-5')).toBe('claude-haiku-4-5');
    expect(normalizeAnthropicModel('unknown-model')).toBe('claude-sonnet-5-6');
    expect(normalizeAnthropicModel(undefined)).toBe('claude-sonnet-5-6');
  });

  it('gates output_config.effort capability by model ID', () => {
    expect(supportsAnthropicEffort('claude-sonnet-5-6')).toBe(true);
    expect(supportsAnthropicEffort('claude-opus-4-6')).toBe(true);
    expect(supportsAnthropicEffort('claude-sonnet-5-7')).toBe(true);
    expect(supportsAnthropicEffort('claude-opus-5-0')).toBe(true);
    expect(supportsAnthropicEffort('claude-5-sonnet')).toBe(true);
    expect(supportsAnthropicEffort('claude-haiku-4-5')).toBe(false);
    expect(supportsAnthropicEffort('claude-3-5-sonnet-20241022')).toBe(false);
    expect(supportsAnthropicEffort('claude-sonnet-4-5')).toBe(false);
    expect(supportsAnthropicEffort('custom-unknown-model')).toBe(false);
    expect(supportsAnthropicEffort('   ')).toBe(false);
  });

  it('never calls fetch when AI is turned off or API key is missing', async () => {
    const mockFetch = vi.fn<typeof globalThis.fetch>();

    const disabledProvider = createAnthropicAiProvider({
      enabled: false,
      apiKey: 'sk-ant-test-key-disabled-1234',
      fetch: mockFetch,
    });
    await expect(disabledProvider.suggestStoryAnalysis(createSampleRequest())).rejects.toMatchObject({
      name: 'AnthropicProviderError',
      code: 'AI_DISABLED',
    });

    const missingKeyProvider = createAnthropicAiProvider({
      enabled: true,
      apiKey: '   ',
      fetch: mockFetch,
    });
    await expect(missingKeyProvider.suggestStoryAnalysis(createSampleRequest())).rejects.toMatchObject({
      name: 'AnthropicProviderError',
      code: 'MISSING_API_KEY',
    });

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('POSTs to https://api.anthropic.com/v1/messages with every required header, default model, and max_tokens, and validates response', async () => {
    const apiKey = 'sk-ant-api03-example-browser-key-7890';
    const expectedAnswer = createValidStoryResponse(DEFAULT_ANTHROPIC_MODEL);
    const mockFetch = vi.fn<typeof globalThis.fetch>(async () =>
      createMockResponse(200, {
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        model: DEFAULT_ANTHROPIC_MODEL,
        content: [{ type: 'text', text: JSON.stringify(expectedAnswer) }],
      }),
    );

    const provider = createAnthropicAiProvider({
      enabled: true,
      apiKey,
      fetch: mockFetch,
    });

    const result = await provider.suggestStoryAnalysis(createSampleRequest());
    expect(result).toEqual(expectedAnswer);
    expect(result.source).toBe('ai');
    expect(result.provider).toBe('anthropic');

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_API_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
      'content-type': 'application/json',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.model).toBe('claude-sonnet-5-6');
    expect(body.max_tokens).toBe(DEFAULT_ANTHROPIC_MAX_TOKENS);
    expect(typeof body.system).toBe('string');
    expect(Array.isArray(body.messages)).toBe(true);
  });

  it('sends the selected custom model and maxTokens override', async () => {
    const expectedAnswer = createValidStoryResponse('claude-haiku-4-5');
    const mockFetch = vi.fn<typeof globalThis.fetch>(async () =>
      createMockResponse(200, {
        id: 'msg_custom',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-4-5',
        content: [{ type: 'text', text: JSON.stringify(expectedAnswer) }],
      }),
    );

    const provider = createAnthropicAiProvider({
      enabled: true,
      apiKey: 'sk-ant-custom-model-key',
      model: 'claude-haiku-4-5',
      maxTokens: 1024,
      fetch: mockFetch,
    });

    const result = await provider.suggestStoryAnalysis(createSampleRequest());
    expect(result.model).toBe('claude-haiku-4-5');
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body.model).toBe('claude-haiku-4-5');
    expect(body.max_tokens).toBe(1024);
  });

  it('enforces SEC-06 prefix-only no-spoiler prompt construction and suffix invariance', () => {
    const prefix = 'Chapter 1: Captain Rowan arrived at the harbor at dusk.';
    const suffixA = ' In chapter 12, Rowan betrays Clara.';
    const suffixB = ' In chapter 12, Clara leaves for Lisbon.';

    const buildPromptForBook = (bookText: string, readingPosition: number): string => {
      const request = createSampleRequest(bookText.slice(0, readingPosition));
      const { system, user } = buildAnthropicStoryAnalysisPrompt(request, DEFAULT_ANTHROPIC_MODEL);
      return `${system}\n${user}`;
    };

    const fullBook = prefix + suffixA;
    const prompt = buildPromptForBook(fullBook, prefix.length);
    assertPrefixOnlyPrompt({ fullText: fullBook, readingPosition: prefix.length, promptText: prompt });
    assertPrefixInvariance(buildPromptForBook, prefix, suffixA, suffixB);
  });

  it('compacts prompt payload to focus on eligible quotations and concise characters while preserving medium-confidence eligibility', () => {
    const manyCharacters = Array.from({ length: 75 }, (_, i) => ({
      id: `char-${i + 1}`,
      mainName: i === 0 ? 'Captain Rowan' : i === 1 ? 'Clara Vance' : `Bystander ${i + 1}`,
      aliases: i === 0 ? ['Rowan', 'Captain', 'Cap', 'Skipper', 'Master', 'Chief'] : [],
      mentionCount: 100 - i,
      firstAppearanceOffset: i * 5,
      lastAppearanceOffset: i * 5 + 4,
    }));

    const request: AiStoryAnalysisRequest = {
      chapterTextUpToPosition:
        '"Where is the logbook?" asked Captain Rowan. "In the boathouse," Clara Vance replied. "Check the tide."',
      quotations: [
        { id: 'q-locked', text: 'Where is the logbook?', spans: [{ start: 0, end: 23 }] },
        { id: 'q-medium', text: 'In the boathouse,', spans: [{ start: 45, end: 64 }] },
        { id: 'q-unattributed', text: 'Check the tide.', spans: [{ start: 86, end: 103 }] },
      ],
      ruleBasedCharacters: manyCharacters,
      ruleBasedAttributions: [
        {
          quoteId: 'q-locked',
          speaker: 'Captain Rowan',
          characterId: 'char-1',
          confidence: 'high',
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-2',
          addresseeConfidence: 'high',
        },
        {
          quoteId: 'q-medium',
          speaker: 'Clara Vance',
          characterId: 'char-2',
          confidence: 'medium',
        },
        {
          quoteId: 'q-unattributed',
          speaker: null,
          characterId: null,
        },
      ],
    };

    const { system, user } = buildAnthropicStoryAnalysisPrompt(request, DEFAULT_ANTHROPIC_MODEL);
    expect(system).toContain('low or medium confidence');

    const jsonStart = user.indexOf('{');
    const payload = JSON.parse(user.slice(jsonStart)) as {
      quotations: Array<{ id: string; text: string; spans?: unknown }>;
      ruleBasedCharacters: Array<{ id: string; mainName: string; aliases?: string[] }>;
      ruleBasedAttributions: Array<{ quoteId: string }>;
    };

    // Locked high-confidence speaker+addressee quote is omitted; medium and unattributed quotes remain
    expect(payload.quotations.map((q) => q.id)).toEqual(['q-medium', 'q-unattributed']);
    expect(payload.quotations[0]?.spans).toBeUndefined();
    expect(payload.ruleBasedAttributions.map((a) => a.quoteId)).toEqual(['q-medium', 'q-unattributed']);

    // Character list is compacted to <= 60 entries, omits empty aliases, and caps aliases per character
    expect(payload.ruleBasedCharacters.length).toBeLessThanOrEqual(60);
    const rowan = payload.ruleBasedCharacters.find((c) => c.id === 'char-1');
    const clara = payload.ruleBasedCharacters.find((c) => c.id === 'char-2');
    expect(rowan?.aliases).toHaveLength(5);
    expect(clara?.aliases).toBeUndefined();
  });

  it('parses valid raw JSON and markdown-fenced JSON responses in parseAndValidateAnthropicStoryResponse', () => {
    const expected = createValidStoryResponse(DEFAULT_ANTHROPIC_MODEL);
    const rawJson = JSON.stringify(expected);

    const fencedVariants = [
      rawJson,
      `\`\`\`json\n${rawJson}\n\`\`\``,
      `\`\`\`JSON\r\n${rawJson}\r\n\`\`\``,
      `\`\`\`\n${rawJson}\n\`\`\``,
      `  \`\`\`json  \n${rawJson}\n\`\`\`  `,
    ];

    for (const text of fencedVariants) {
      const parsed = parseAndValidateAnthropicStoryResponse({
        content: [{ type: 'text', text }],
      });
      expect(parsed).toEqual(expected);
    }
  });

  it('classifies HTTP 401, 403, 429, 529, 503 overloaded, 500, and offline network errors without leaking API key', async () => {
    const secretKey = 'sk-ant-secret-key-never-leak-4242';

    const cases: ReadonlyArray<{
      readonly name: string;
      readonly mockFetch: typeof globalThis.fetch;
      readonly expectedCode: string;
      readonly expectedStatus?: number;
      readonly messagePattern: RegExp;
    }> = [
      {
        name: '401 bad key',
        mockFetch: vi.fn(async () =>
          createMockResponse(401, {
            type: 'error',
            error: { type: 'authentication_error', message: `invalid x-api-key ${secretKey}` },
          }),
        ),
        expectedCode: 'BAD_KEY',
        expectedStatus: 401,
        messagePattern: /401|API key/i,
      },
      {
        name: '403 forbidden key',
        mockFetch: vi.fn(async () =>
          createMockResponse(403, {
            type: 'error',
            error: { type: 'permission_error', message: `forbidden ${secretKey}` },
          }),
        ),
        expectedCode: 'BAD_KEY',
        expectedStatus: 403,
        messagePattern: /403|denied/i,
      },
      {
        name: '429 rate limit',
        mockFetch: vi.fn(async () =>
          createMockResponse(429, {
            type: 'error',
            error: { type: 'rate_limit_error', message: 'rate limit exceeded' },
          }),
        ),
        expectedCode: 'RATE_LIMIT',
        expectedStatus: 429,
        messagePattern: /429|rate limit/i,
      },
      {
        name: '529 overloaded',
        mockFetch: vi.fn(async () =>
          createMockResponse(529, {
            type: 'error',
            error: { type: 'overloaded_error', message: 'Overloaded' },
          }),
        ),
        expectedCode: 'OVERLOADED',
        expectedStatus: 529,
        messagePattern: /overloaded/i,
      },
      {
        name: '503 overloaded',
        mockFetch: vi.fn(async () =>
          createMockResponse(503, {
            type: 'error',
            error: { type: 'overloaded_error', message: 'Service unavailable' },
          }),
        ),
        expectedCode: 'OVERLOADED',
        expectedStatus: 503,
        messagePattern: /overloaded/i,
      },
      {
        name: '500 server error',
        mockFetch: vi.fn(async () =>
          createMockResponse(500, {
            type: 'error',
            error: { type: 'api_error', message: `Internal error for ${secretKey}` },
          }),
        ),
        expectedCode: 'HTTP_ERROR',
        expectedStatus: 500,
        messagePattern: /HTTP 500/i,
      },
      {
        name: 'offline / network TypeError',
        mockFetch: vi.fn(async () => {
          throw new TypeError(`Failed to fetch with ${secretKey}`);
        }),
        expectedCode: 'OFFLINE',
        messagePattern: /offline|network/i,
      },
    ];

    for (const testCase of cases) {
      const provider = createAnthropicAiProvider({
        enabled: true,
        apiKey: secretKey,
        fetch: testCase.mockFetch,
      });

      let caught: unknown;
      try {
        await provider.suggestStoryAnalysis(createSampleRequest());
      } catch (err) {
        caught = err;
      }

      expect(caught, testCase.name).toBeInstanceOf(AnthropicProviderError);
      const err = caught as AnthropicProviderError;
      expect(err.code, testCase.name).toBe(testCase.expectedCode);
      if (testCase.expectedStatus !== undefined) {
        expect(err.status, testCase.name).toBe(testCase.expectedStatus);
      }
      expect(err.message, testCase.name).toMatch(testCase.messagePattern);
      assertKeyNotLeaked([err.message], secretKey);
    }
  });

  it('rejects every invalid response shape via validateAiStoryAnalysisResponse', async () => {
    const secretKey = 'sk-ant-invalid-response-key-9999';
    const invalidPayloads: ReadonlyArray<{ readonly name: string; readonly response: Response }> = [
      { name: 'non-JSON HTTP body', response: createMockResponse(200, 'not json at all') },
      { name: 'null envelope', response: createMockResponse(200, null) },
      { name: 'empty content array', response: createMockResponse(200, { content: [] }) },
      {
        name: 'non-text content block',
        response: createMockResponse(200, { content: [{ type: 'tool_use', id: '1' }] }),
      },
      {
        name: 'prose instead of JSON',
        response: createMockResponse(200, { content: [{ type: 'text', text: 'Here is the analysis...' }] }),
      },
      {
        name: 'unclosed markdown fence',
        response: createMockResponse(200, {
          content: [{ type: 'text', text: '```json\n' + JSON.stringify(createValidStoryResponse()) }],
        }),
      },
      {
        name: 'prose before markdown fenced JSON',
        response: createMockResponse(200, {
          content: [
            {
              type: 'text',
              text: 'Here is the JSON:\n```json\n' + JSON.stringify(createValidStoryResponse()) + '\n```',
            },
          ],
        }),
      },
      {
        name: 'malformed JSON inside markdown fence',
        response: createMockResponse(200, {
          content: [{ type: 'text', text: '```json\n{ "provider": "anthropic", \n```' }],
        }),
      },
      {
        name: 'JSON array instead of object',
        response: createMockResponse(200, { content: [{ type: 'text', text: '[]' }] }),
      },
      {
        name: 'wrong source field',
        response: createMockResponse(200, {
          content: [{ type: 'text', text: JSON.stringify({ ...createValidStoryResponse(), source: 'rule' }) }],
        }),
      },
      {
        name: 'wrong provider field (fixture)',
        response: createMockResponse(200, {
          content: [{ type: 'text', text: JSON.stringify({ ...createValidStoryResponse(), provider: 'fixture' }) }],
        }),
      },
      {
        name: 'missing speakerSuggestions array',
        response: createMockResponse(200, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                provider: 'anthropic',
                model: DEFAULT_ANTHROPIC_MODEL,
                source: 'ai',
                characterSuggestions: [],
              }),
            },
          ],
        }),
      },
      {
        name: 'invalid confidence value',
        response: createMockResponse(200, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ...createValidStoryResponse(),
                speakerSuggestions: [
                  { quoteId: 'q1', speaker: 'Rowan', characterId: 'char-rowan', confidence: 'certain' },
                ],
              }),
            },
          ],
        }),
      },
      {
        name: 'empty quoteId',
        response: createMockResponse(200, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ...createValidStoryResponse(),
                speakerSuggestions: [{ quoteId: '   ', speaker: 'Rowan', characterId: 'char-rowan' }],
              }),
            },
          ],
        }),
      },
    ];

    for (const testCase of invalidPayloads) {
      const mockFetch = vi.fn<typeof globalThis.fetch>(async () => testCase.response);
      const provider = createAnthropicAiProvider({
        enabled: true,
        apiKey: secretKey,
        fetch: mockFetch,
      });

      let caught: unknown;
      try {
        await provider.suggestStoryAnalysis(createSampleRequest());
      } catch (err) {
        caught = err;
      }

      expect(caught, testCase.name).toBeInstanceOf(AnthropicProviderError);
      expect((caught as AnthropicProviderError).code, testCase.name).toBe('INVALID_RESPONSE');
      assertKeyNotLeaked([(caught as AnthropicProviderError).message], secretKey);
    }
  });

  it('supports pre-aborted and mid-flight AbortSignal and request timeout', async () => {
    const preAbortedController = new AbortController();
    preAbortedController.abort();
    const neverCalledFetch = vi.fn<typeof globalThis.fetch>();

    const provider = createAnthropicAiProvider({
      enabled: true,
      apiKey: 'sk-ant-abort-test-key',
      fetch: neverCalledFetch,
    });

    await expect(
      provider.suggestStoryAnalysis(createSampleRequest(), { signal: preAbortedController.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
      code: 'ABORTED',
    });
    expect(neverCalledFetch).not.toHaveBeenCalled();

    // Mid-flight caller abort
    const midController = new AbortController();
    const hangingFetch = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    );

    const midProvider = createAnthropicAiProvider({
      enabled: true,
      apiKey: 'sk-ant-abort-mid-key',
      timeoutMs: 10_000,
      fetch: hangingFetch,
    });

    const midPromise = midProvider.suggestStoryAnalysis(createSampleRequest(), { signal: midController.signal });
    midController.abort();
    await expect(midPromise).rejects.toMatchObject({
      name: 'AbortError',
      code: 'ABORTED',
    });

    // Timeout
    const timeoutProvider = createAnthropicAiProvider({
      enabled: true,
      apiKey: 'sk-ant-timeout-key',
      timeoutMs: 25,
      fetch: hangingFetch,
    });

    await expect(timeoutProvider.suggestStoryAnalysis(createSampleRequest())).rejects.toMatchObject({
      name: 'AnthropicProviderError',
      code: 'TIMEOUT',
    });
  });

  it('redactApiKey strips exact key and sk-ant-* tokens', () => {
    const key = 'custom-browser-key-5555';
    expect(redactApiKey(`Error using ${key} and sk-ant-api03-abcdef1234`, key)).toBe(
      'Error using [REDACTED] and [REDACTED]',
    );
  });

  it('testAnthropicApiKey sends one tiny request with required headers and handles success/errors', async () => {
    const apiKey = 'sk-ant-test-button-key-8888';
    const mockFetch = vi.fn<typeof globalThis.fetch>(async () =>
      createMockResponse(200, {
        id: 'msg_ping',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-6',
        content: [{ type: 'text', text: 'OK' }],
      }),
    );

    const res = await testAnthropicApiKey({
      apiKey,
      fetch: mockFetch,
    });
    expect(res).toEqual({ ok: true, model: 'claude-sonnet-5-6' });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const [url, init] = mockFetch.mock.calls[0]!;
    expect(url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_API_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
      'content-type': 'application/json',
    });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.model).toBe('claude-sonnet-5-6');
    expect(body.max_tokens).toBe(TEST_KEY_MAX_TOKENS);
    expect(body.output_config).toEqual({ effort: 'low' });

    // Rejects blank key without calling fetch
    const emptyFetch = vi.fn<typeof globalThis.fetch>();
    await expect(testAnthropicApiKey({ apiKey: '', fetch: emptyFetch })).rejects.toMatchObject({
      code: 'MISSING_API_KEY',
    });
    expect(emptyFetch).not.toHaveBeenCalled();

    // Rejects invalid response payload
    const badFetch = vi.fn<typeof globalThis.fetch>(async () => createMockResponse(200, { content: [] }));
    await expect(testAnthropicApiKey({ apiKey, fetch: badFetch })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('testAnthropicApiKey sends output_config.effort only for effort-capable models and omits it for haiku/unknown models', async () => {
    const apiKey = 'sk-ant-effort-gating-key-1234';

    const makeMockFetch = (model: string) =>
      vi.fn<typeof globalThis.fetch>(async () =>
        createMockResponse(200, {
          id: 'msg_ping',
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: 'OK' }],
        }),
      );

    for (const effortModel of ['claude-sonnet-5-6', 'claude-opus-4-6']) {
      const mockFetch = makeMockFetch(effortModel);
      const res = await testAnthropicApiKey({ apiKey, model: effortModel, fetch: mockFetch });
      expect(res).toEqual({ ok: true, model: effortModel });
      const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
      expect(body.output_config, effortModel).toEqual({ effort: 'low' });
    }

    for (const nonEffortModel of ['claude-haiku-4-5', 'custom-legacy-model']) {
      const mockFetch = makeMockFetch(nonEffortModel);
      const res = await testAnthropicApiKey({ apiKey, model: nonEffortModel, fetch: mockFetch });
      expect(res).toEqual({ ok: true, model: nonEffortModel });
      const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
      expect('output_config' in body, nonEffortModel).toBe(false);
    }
  });

  it('surfaces clear redacted INVALID_RESPONSE errors when stop_reason is max_tokens for thinking-only or truncated JSON responses', async () => {
    const secretKey = 'sk-ant-truncation-secret-key-5678';

    // 1. Thinking-only response with stop_reason: max_tokens in testAnthropicApiKey
    const thinkingOnlyEnvelope = {
      id: 'msg_thinking_only',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-6',
      stop_reason: 'max_tokens',
      content: [{ type: 'thinking', thinking: `Evaluating request with ${secretKey}...` }],
    };
    const thinkingOnlyFetch = vi.fn<typeof globalThis.fetch>(async () =>
      createMockResponse(200, thinkingOnlyEnvelope),
    );

    let testKeyErr: unknown;
    try {
      await testAnthropicApiKey({ apiKey: secretKey, fetch: thinkingOnlyFetch });
    } catch (err) {
      testKeyErr = err;
    }
    expect(testKeyErr).toBeInstanceOf(AnthropicProviderError);
    expect((testKeyErr as AnthropicProviderError).code).toBe('INVALID_RESPONSE');
    expect((testKeyErr as AnthropicProviderError).message).toMatch(/output token limit/i);
    assertKeyNotLeaked([(testKeyErr as AnthropicProviderError).message], secretKey);

    // 2. Thinking-only response with stop_reason: max_tokens in suggestStoryAnalysis
    const thinkingProvider = createAnthropicAiProvider({
      enabled: true,
      apiKey: secretKey,
      fetch: thinkingOnlyFetch,
    });
    let storyThinkingErr: unknown;
    try {
      await thinkingProvider.suggestStoryAnalysis(createSampleRequest());
    } catch (err) {
      storyThinkingErr = err;
    }
    expect(storyThinkingErr).toBeInstanceOf(AnthropicProviderError);
    expect((storyThinkingErr as AnthropicProviderError).code).toBe('INVALID_RESPONSE');
    expect((storyThinkingErr as AnthropicProviderError).message).toMatch(/output token limit/i);
    assertKeyNotLeaked([(storyThinkingErr as AnthropicProviderError).message], secretKey);

    // 3. Truncated JSON response with stop_reason: max_tokens in suggestStoryAnalysis / parseAndValidateAnthropicStoryResponse
    const truncatedJsonEnvelope = {
      id: 'msg_truncated_json',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-6',
      stop_reason: 'max_tokens',
      content: [
        { type: 'thinking', thinking: 'Planning speaker attribution...' },
        {
          type: 'text',
          text: `{"provider":"anthropic","model":"claude-sonnet-5-6","source":"ai","speakerSuggestions":[{"quoteId":"q1","speaker":"Rowan"`,
        },
      ],
    };
    const truncatedFetch = vi.fn<typeof globalThis.fetch>(async () =>
      createMockResponse(200, truncatedJsonEnvelope),
    );
    const truncatedProvider = createAnthropicAiProvider({
      enabled: true,
      apiKey: secretKey,
      fetch: truncatedFetch,
    });

    let truncatedErr: unknown;
    try {
      await truncatedProvider.suggestStoryAnalysis(createSampleRequest());
    } catch (err) {
      truncatedErr = err;
    }
    expect(truncatedErr).toBeInstanceOf(AnthropicProviderError);
    expect((truncatedErr as AnthropicProviderError).code).toBe('INVALID_RESPONSE');
    expect((truncatedErr as AnthropicProviderError).message).toMatch(/output token limit/i);
    expect((truncatedErr as AnthropicProviderError).message).toMatch(/JSON/i);
    assertKeyNotLeaked([(truncatedErr as AnthropicProviderError).message], secretKey);
  });

  it('still succeeds when stop_reason is max_tokens if complete text or valid JSON was returned', async () => {
    const apiKey = 'sk-ant-complete-at-limit-key-4321';

    const okAtLimitFetch = vi.fn<typeof globalThis.fetch>(async () =>
      createMockResponse(200, {
        id: 'msg_ok_at_limit',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-6',
        stop_reason: 'max_tokens',
        content: [{ type: 'text', text: 'OK' }],
      }),
    );
    const keyRes = await testAnthropicApiKey({ apiKey, fetch: okAtLimitFetch });
    expect(keyRes).toEqual({ ok: true, model: 'claude-sonnet-5-6' });

    const expected = createValidStoryResponse('claude-sonnet-5-6');
    const parsed = parseAndValidateAnthropicStoryResponse(
      {
        id: 'msg_json_at_limit',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-6',
        stop_reason: 'max_tokens',
        content: [{ type: 'text', text: JSON.stringify(expected) }],
      },
      apiKey,
    );
    expect(parsed).toEqual(expected);
  });

  it('enforces redirect:error and rejects redirect errors, 3xx statuses, opaqueredirect, redirected responses, and origin mismatches', async () => {
    const apiKey = ['test', 'key', 'anthropic', 'redir', '1111'].join('-');
    let capturedRedirect: RequestRedirect | undefined;

    const redirectTypeErrorFetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      capturedRedirect = init?.redirect;
      throw new TypeError('Failed to fetch: redirect mode is error');
    });
    await expect(
      testAnthropicApiKey({ apiKey, fetch: redirectTypeErrorFetch }),
    ).rejects.toMatchObject({ name: 'AnthropicProviderError', code: 'REDIRECT_BLOCKED' });
    expect(capturedRedirect).toBe('error');

    const redirectCases: ReadonlyArray<Response> = [
      { ok: false, status: 302, headers: new Headers(), text: async () => '' } as Response,
      { ok: false, status: 0, type: 'opaqueredirect', headers: new Headers(), text: async () => '' } as Response,
      { ok: true, status: 200, redirected: true, headers: new Headers(), text: async () => '{}' } as Response,
      {
        ok: true,
        status: 200,
        redirected: false,
        type: 'cors',
        url: 'https://evil-anthropic-mirror.example.test/v1/messages',
        headers: new Headers(),
        text: async () => '{}',
      } as Response,
    ];

    for (const mockResp of redirectCases) {
      const mockFetch = vi.fn<typeof globalThis.fetch>(async () => mockResp);
      await expect(testAnthropicApiKey({ apiKey, fetch: mockFetch })).rejects.toMatchObject({
        name: 'AnthropicProviderError',
        code: 'REDIRECT_BLOCKED',
      });
    }
  });

  it('cancels an oversized chunked ReadableStream early (>1 MiB) and throws INVALID_RESPONSE', async () => {
    const apiKey = ['test', 'key', 'anthropic', 'stream', '2222'].join('-');
    let chunksPulled = 0;
    let streamCanceled = false;

    const chunkedFetch = vi.fn<typeof globalThis.fetch>(async () => {
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            chunksPulled += 1;
            if (chunksPulled > 100) {
              controller.close();
              return;
            }
            // 600 KiB per chunk: chunk 1 (600 KiB) fits, chunk 2 (1200 KiB) exceeds 1 MiB.
            controller.enqueue(new Uint8Array(600 * 1024).fill(0x61));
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

    await expect(testAnthropicApiKey({ apiKey, fetch: chunkedFetch })).rejects.toMatchObject({
      name: 'AnthropicProviderError',
      code: 'INVALID_RESPONSE',
    });
    expect(streamCanceled).toBe(true);
    expect(chunksPulled).toBe(2);
  });

  it('triggers TIMEOUT when the Anthropic response body stalls after headers arrive', async () => {
    const apiKey = ['test', 'key', 'anthropic', 'stall', '3333'].join('-');
    let streamCanceled = false;

    const stalledStreamFetch = vi.fn<typeof globalThis.fetch>(async () => {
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
      testAnthropicApiKey({ apiKey, timeoutMs: 25, fetch: stalledStreamFetch }),
    ).rejects.toMatchObject({ name: 'AnthropicProviderError', code: 'TIMEOUT' });
    expect(streamCanceled).toBe(true);
  });

  it('redacts API keys, strips control characters, and clamps server-returned model to 160 chars in testAnthropicApiKey', async () => {
    const secretKey = ['sk', 'ant', 'api03', 'echoedAnthropicSecret9999'].join('-');
    const oversizedSuffix = 'z'.repeat(220);

    const echoFetch = vi.fn<typeof globalThis.fetch>(async () =>
      createMockResponse(200, {
        id: 'msg_echo',
        type: 'message',
        role: 'assistant',
        model: `claude-sonnet\u0000\n-${secretKey}-${oversizedSuffix}`,
        content: [{ type: 'text', text: 'OK' }],
      }),
    );

    const result = await testAnthropicApiKey({ apiKey: secretKey, fetch: echoFetch });
    expect(result.ok).toBe(true);
    expect(result.model).not.toContain(secretKey);
    expect(result.model).toContain('[REDACTED]');
    expect(result.model).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(result.model.length).toBeLessThanOrEqual(160);
    assertKeyNotLeaked([result.model], secretKey);
  });

  it('normalizes and sanitizes story response models in priority order (requestedModel -> envelopeModel -> JSON model) and rejects empty sanitized models', () => {
    const secretKey = ['sk', 'ant', 'model-norm-key', '1234'].join('-');
    const jsonWithSnapshotModel = JSON.stringify({
      ...createValidStoryResponse(`Claude Sonnet 5.6\u0000\n-${secretKey}`),
    });

    // 1. requestedModel wins over envelopeModel and JSON model
    const withRequested = parseAndValidateStoryAnalysisJson(jsonWithSnapshotModel, {
      provider: 'anthropic',
      requestedModel: '  claude-sonnet-5-6\u0007  ',
      envelopeModel: 'claude-sonnet-5-6-20260401',
      apiKey: secretKey,
    });
    expect(withRequested.model).toBe('claude-sonnet-5-6');

    // 2. envelopeModel wins over JSON model when requestedModel is omitted
    const withEnvelope = parseAndValidateStoryAnalysisJson(jsonWithSnapshotModel, {
      provider: 'anthropic',
      envelopeModel: `claude-sonnet-5-6-20260401\u0000`,
      apiKey: secretKey,
    });
    expect(withEnvelope.model).toBe('claude-sonnet-5-6-20260401');

    // 3. Falls back to sanitized JSON model when both requestedModel and envelopeModel are omitted
    const withJsonOnly = parseAndValidateStoryAnalysisJson(jsonWithSnapshotModel, {
      provider: 'anthropic',
      apiKey: secretKey,
    });
    expect(withJsonOnly.model).toBe('Claude Sonnet 5.6-[REDACTED]');
    expect(withJsonOnly.model).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    assertKeyNotLeaked([withJsonOnly.model], secretKey);

    // 4. Rejects with INVALID_RESPONSE when all model candidates become empty after sanitization
    const controlOnlyJson = JSON.stringify({
      ...createValidStoryResponse('\u0000\u0007\u001f'),
    });
    expect(() =>
      parseAndValidateStoryAnalysisJson(controlOnlyJson, {
        provider: 'anthropic',
        requestedModel: '\u0000',
        envelopeModel: '\u0007',
        apiKey: secretKey,
      }),
    ).toThrowError(/empty model identifier/i);

    // 5. parseAndValidateAnthropicStoryResponse forwards requestedModel and envelopeModel
    const parsedFromEnvelope = parseAndValidateAnthropicStoryResponse(
      {
        id: 'msg_model_norm',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-6-20260401',
        content: [{ type: 'text', text: jsonWithSnapshotModel }],
      },
      secretKey,
      'claude-sonnet-5-6',
    );
    expect(parsedFromEnvelope.model).toBe('claude-sonnet-5-6');

    // Backward-compatible call without requestedModel falls back to sanitized envelope model
    const parsedWithoutRequested = parseAndValidateAnthropicStoryResponse(
      {
        id: 'msg_model_env',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-6-20260401',
        content: [{ type: 'text', text: jsonWithSnapshotModel }],
      },
      secretKey,
    );
    expect(parsedWithoutRequested.model).toBe('claude-sonnet-5-6-20260401');
  });

  it('caps adaptive thinking effort in createAnthropicAiProvider only for effort-capable models and normalizes returned model to requested model', async () => {
    const apiKey = ['sk', 'ant', 'effort-cap-test', '5678'].join('-');
    const capturedBodies: Record<string, unknown>[] = [];

    const mockFetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      capturedBodies.push(body);
      return createMockResponse(200, {
        id: 'msg_effort',
        type: 'message',
        role: 'assistant',
        model: `${String(body.model)}-20260401`,
        content: [
          {
            type: 'text',
            text: JSON.stringify(createValidStoryResponse('Claude Display Name')),
          },
        ],
      });
    });

    // Effort-capable model includes output_config: { effort: 'low' }
    expect(supportsAnthropicEffort('claude-sonnet-5-6')).toBe(true);
    const sonnetProvider = createAnthropicAiProvider({
      enabled: true,
      apiKey,
      model: 'claude-sonnet-5-6',
      fetch: mockFetch,
    });
    const sonnetRes = await sonnetProvider.suggestStoryAnalysis(createSampleRequest());
    expect(sonnetRes.model).toBe('claude-sonnet-5-6');
    expect(capturedBodies[0]!['output_config']).toEqual({ effort: 'low' });

    // Non-effort model omits output_config
    expect(supportsAnthropicEffort('claude-haiku-4-5')).toBe(false);
    const haikuProvider = createAnthropicAiProvider({
      enabled: true,
      apiKey,
      model: 'claude-haiku-4-5',
      fetch: mockFetch,
    });
    const haikuRes = await haikuProvider.suggestStoryAnalysis(createSampleRequest());
    expect(haikuRes.model).toBe('claude-haiku-4-5');
    expect(capturedBodies[1]!['output_config']).toBeUndefined();
  });
});

describe('CSP boundary between app shell (index.html) and book frames (STRICT_EPUB_CSP)', () => {
  it('allows https://api.anthropic.com only in index.html connect-src and keeps STRICT_EPUB_CSP at connect-src none', () => {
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

    // App shell CSP opens connect-src ONLY to 'self', https:, and loopback http://localhost:* / http://127.0.0.1:*
    expect(directives.get('connect-src')).toBe(
      "'self' https: http://localhost:* http://127.0.0.1:*",
    );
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
    for (const [directive, value] of directives.entries()) {
      if (directive !== 'connect-src') {
        expect(value, `directive ${directive} must not allow external origins`).not.toMatch(/https?:\/\//i);
      }
    }

    // Book frame CSP remains completely untouched with connect-src 'none'
    assertStrictEpubCsp(STRICT_EPUB_CSP);
    expect(STRICT_EPUB_CSP).toContain("connect-src 'none'");
    expect(STRICT_EPUB_CSP).not.toContain('api.anthropic.com');
  });
});
