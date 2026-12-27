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
  testAnthropicApiKey,
} from './anthropic-provider';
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
  it('defaults to claude-sonnet-5-6, 4096 maxTokens, and 60s timeout and exposes model options', () => {
    expect(DEFAULT_ANTHROPIC_MODEL).toBe('claude-sonnet-5-6');
    expect(DEFAULT_ANTHROPIC_MAX_TOKENS).toBe(4096);
    expect(DEFAULT_ANTHROPIC_TIMEOUT_MS).toBe(60_000);
    expect(ANTHROPIC_MODEL_OPTIONS[0]?.id).toBe('claude-sonnet-5-6');
    expect(normalizeAnthropicModel('claude-haiku-4-5')).toBe('claude-haiku-4-5');
    expect(normalizeAnthropicModel('unknown-model')).toBe('claude-sonnet-5-6');
    expect(normalizeAnthropicModel(undefined)).toBe('claude-sonnet-5-6');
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

    // App shell CSP opens connect-src ONLY to the exact optional BYO-key AI and image provider origins
    expect(directives.get('connect-src')).toBe(
      "'self' https://api.anthropic.com https://api.openai.com https://generativelanguage.googleapis.com https://api.stability.ai",
    );
    expect(directives.get('default-src')).toBe("'self'");
    expect(directives.get('script-src')).toBe("'self'");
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
