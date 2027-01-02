import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAiRequestKey,
  createFixtureAiProvider,
  validateAiStoryAnalysisResponse,
  type AiStoryAnalysisRequest,
  type RecordedAiFixture,
} from './index';

const SAMPLE_FIXTURES: readonly RecordedAiFixture[] = JSON.parse(
  readFileSync(resolve(process.cwd(), 'test/fixtures/ai/sample-story-suggestions.json'), 'utf8'),
) as RecordedAiFixture[];

const SAMPLE_PREFIX_REQUEST: AiStoryAnalysisRequest = {
  chapterTextUpToPosition:
    'Captain Rowan stood at the pier beside Clara Vance as fog rolled over the harbor.\n' +
    '"Did the lantern keeper leave the logbook?" asked Rowan.\n' +
    '"It is locked in the boathouse," Clara replied.\n' +
    '"Then fetch the brass key before the tide turns."',
  quotations: [
    { id: 'q1', text: 'Did the lantern keeper leave the logbook?', spans: [{ start: 82, end: 125 }] },
    { id: 'q2', text: 'It is locked in the boathouse,', spans: [{ start: 139, end: 171 }] },
    { id: 'q3', text: 'Then fetch the brass key before the tide turns.', spans: [{ start: 187, end: 236 }] },
  ],
  ruleBasedCharacters: [
    {
      id: 'char-rowan',
      mainName: 'Captain Rowan',
      aliases: ['Rowan'],
      firstAppearanceOffset: 0,
      lastAppearanceOffset: 132,
      mentionCount: 2,
    },
    {
      id: 'char-clara',
      mainName: 'Clara Vance',
      aliases: ['Clara'],
      firstAppearanceOffset: 34,
      lastAppearanceOffset: 172,
      mentionCount: 2,
    },
  ],
  ruleBasedAttributions: [
    { quoteId: 'q1', speaker: 'Captain Rowan', characterId: 'char-rowan' },
    { quoteId: 'q2', speaker: 'Clara Vance', characterId: 'char-clara' },
    { quoteId: 'q3', speaker: null, characterId: null },
  ],
};

describe('RecordedFixtureAiProvider', () => {
  it('returns deterministic structured speaker and character suggestions from test/fixtures/ai/ with zero network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const provider = createFixtureAiProvider(SAMPLE_FIXTURES);
      expect(provider.id).toBe('fixture');

      const first = await provider.suggestStoryAnalysis(SAMPLE_PREFIX_REQUEST);
      const second = await provider.suggestStoryAnalysis(SAMPLE_PREFIX_REQUEST);

      expect(first).toEqual(second);
      expect(first.source).toBe('ai');
      expect(first.provider).toBe('fixture');
      expect(first.speakerSuggestions).toHaveLength(3);
      expect(first.speakerSuggestions[2]).toMatchObject({
        quoteId: 'q3',
        speaker: 'Captain Rowan',
        characterId: 'char-rowan',
        confidence: 'medium',
      });
      expect(first.characterSuggestions).toHaveLength(2);
      expect(first.characterSuggestions[0]?.descriptionSoFar).toContain('logbook');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('enforces no-spoiler prefix identity: adding later text changes the request key and never alters the prefix response', async () => {
    const provider = createFixtureAiProvider(SAMPLE_FIXTURES);
    const prefixKey = computeAiRequestKey(SAMPLE_PREFIX_REQUEST);
    const extendedRequest: AiStoryAnalysisRequest = {
      ...SAMPLE_PREFIX_REQUEST,
      chapterTextUpToPosition:
        `${SAMPLE_PREFIX_REQUEST.chapterTextUpToPosition}\nLater that night, Captain Rowan revealed he was actually a smuggler.`,
    };
    const extendedKey = computeAiRequestKey(extendedRequest);

    expect(extendedKey).not.toBe(prefixKey);
    await expect(provider.suggestStoryAnalysis(extendedRequest)).rejects.toThrow(
      `No recorded AI fixture found for request key "${extendedKey}"`,
    );

    const prefixResult = await provider.suggestStoryAnalysis(SAMPLE_PREFIX_REQUEST);
    expect(JSON.stringify(prefixResult)).not.toContain('smuggler');
  });

  it('hashes attribution confidence, addressee, and addresseeConfidence while preserving SAMPLE_PREFIX_REQUEST key', () => {
    const baseKey = computeAiRequestKey(SAMPLE_PREFIX_REQUEST);
    expect(baseKey).toBe('req-1d33897787061f93');

    const withFirstAttr = (
      overrides: Partial<AiStoryAnalysisRequest['ruleBasedAttributions'][number]>,
    ): AiStoryAnalysisRequest => ({
      ...SAMPLE_PREFIX_REQUEST,
      ruleBasedAttributions: [
        { ...SAMPLE_PREFIX_REQUEST.ruleBasedAttributions[0]!, ...overrides },
        ...SAMPLE_PREFIX_REQUEST.ruleBasedAttributions.slice(1),
      ],
    });

    const confLow = computeAiRequestKey(withFirstAttr({ confidence: 'low' }));
    const confMedium = computeAiRequestKey(withFirstAttr({ confidence: 'medium' }));
    const confHigh = computeAiRequestKey(withFirstAttr({ confidence: 'high' }));
    expect(new Set([baseKey, confLow, confMedium, confHigh]).size).toBe(4);

    const addresseeNull = computeAiRequestKey(withFirstAttr({ addressee: null }));
    const addresseeClara = computeAiRequestKey(withFirstAttr({ addressee: 'Clara Vance' }));
    const addresseeRowan = computeAiRequestKey(withFirstAttr({ addressee: 'Captain Rowan' }));
    expect(new Set([baseKey, addresseeNull, addresseeClara, addresseeRowan]).size).toBe(4);

    const addrConfLow = computeAiRequestKey(withFirstAttr({ addresseeConfidence: 'low' }));
    const addrConfMedium = computeAiRequestKey(withFirstAttr({ addresseeConfidence: 'medium' }));
    const addrConfHigh = computeAiRequestKey(withFirstAttr({ addresseeConfidence: 'high' }));
    expect(new Set([baseKey, addrConfLow, addrConfMedium, addrConfHigh]).size).toBe(4);

    const fullAttribution = withFirstAttr({
      confidence: 'high',
      addressee: 'Clara Vance',
      addresseeCharacterId: 'char-clara',
      addresseeConfidence: 'medium',
    });
    expect(computeAiRequestKey(fullAttribution)).toBe(computeAiRequestKey(fullAttribution));
    expect(computeAiRequestKey(fullAttribution)).not.toBe(
      computeAiRequestKey(
        withFirstAttr({
          confidence: 'medium',
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'medium',
        }),
      ),
    );
    expect(computeAiRequestKey(fullAttribution)).not.toBe(
      computeAiRequestKey(
        withFirstAttr({
          confidence: 'high',
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'high',
        }),
      ),
    );
  });

  it('honors AbortSignal cancellation before returning a fixture', async () => {
    const provider = createFixtureAiProvider(SAMPLE_FIXTURES);
    const controller = new AbortController();
    controller.abort();

    await expect(
      provider.suggestStoryAnalysis(SAMPLE_PREFIX_REQUEST, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects duplicate request keys and malformed AI response shapes', () => {
    expect(() =>
      createFixtureAiProvider([SAMPLE_FIXTURES[0]!, SAMPLE_FIXTURES[0]!]),
    ).toThrow(/Duplicate recorded AI fixture/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        source: 'rules',
        speakerSuggestions: [],
        characterSuggestions: [],
      }),
    ).toThrow(/source must be "ai"/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        source: 'ai',
        speakerSuggestions: [{ quoteId: '', speaker: null, characterId: null }],
        characterSuggestions: [],
      }),
    ).toThrow(/quoteId must be a non-empty string/);
  });

  it('enforces optional selectable provider, expectedProvider, and expectedModel provenance constraints without breaking synthetic fixtures', () => {
    const syntheticResponse = SAMPLE_FIXTURES[0]!.response;
    expect(syntheticResponse.provider).toBe('fixture');

    // Backward compatible: synthetic 'fixture' passes when requireSelectableProvider is not enabled
    expect(validateAiStoryAnalysisResponse(syntheticResponse).provider).toBe('fixture');

    // Rejects synthetic 'fixture' when requireSelectableProvider is true
    expect(() =>
      validateAiStoryAnalysisResponse(syntheticResponse, { requireSelectableProvider: true }),
    ).toThrow(/not a selectable AI provider/);
    expect(() =>
      createFixtureAiProvider(SAMPLE_FIXTURES, { requireSelectableProvider: true }),
    ).toThrow(/not a selectable AI provider/);

    const validAnthropicResponse = {
      provider: 'anthropic' as const,
      model: 'claude-sonnet-5-6',
      source: 'ai' as const,
      speakerSuggestions: [],
      characterSuggestions: [],
    };

    expect(
      validateAiStoryAnalysisResponse(validAnthropicResponse, {
        requireSelectableProvider: true,
        expectedProvider: 'anthropic',
        expectedModel: 'claude-sonnet-5-6',
      }),
    ).toEqual(validAnthropicResponse);

    expect(() =>
      validateAiStoryAnalysisResponse(validAnthropicResponse, {
        requireSelectableProvider: true,
        expectedProvider: 'openai',
      }),
    ).toThrow(/provider mismatch \(got "anthropic", expected "openai"\)/);

    expect(() =>
      validateAiStoryAnalysisResponse(validAnthropicResponse, {
        requireSelectableProvider: true,
        expectedProvider: 'anthropic',
        expectedModel: 'claude-haiku-4-5',
      }),
    ).toThrow(/model mismatch \(got "claude-sonnet-5-6", expected "claude-haiku-4-5"\)/);
  });

  it('accepts null for optional non-nullable suggestion fields and omits them from validated output while preserving nullable fields', () => {
    const validated = validateAiStoryAnalysisResponse({
      provider: 'openai',
      model: 'gpt-4o-mini',
      source: 'ai',
      speakerSuggestions: [
        {
          quoteId: 'q1',
          speaker: 'Captain Rowan',
          characterId: 'char-rowan',
          confidence: null,
          addressee: null,
          addresseeCharacterId: null,
          addresseeConfidence: null,
          rationale: null,
        },
        {
          quoteId: 'q2',
          speaker: null,
          characterId: null,
          confidence: 'medium',
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: null,
          rationale: null,
        },
      ],
      characterSuggestions: [
        {
          characterId: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: null,
          descriptionSoFar: null,
          mergeWithCharacterId: null,
          splitFromCharacterId: null,
        },
      ],
    });

    expect(validated.speakerSuggestions[0]).toEqual({
      quoteId: 'q1',
      speaker: 'Captain Rowan',
      characterId: 'char-rowan',
      addressee: null,
      addresseeCharacterId: null,
    });
    expect('confidence' in validated.speakerSuggestions[0]!).toBe(false);
    expect('addresseeConfidence' in validated.speakerSuggestions[0]!).toBe(false);
    expect('rationale' in validated.speakerSuggestions[0]!).toBe(false);

    expect(validated.speakerSuggestions[1]).toEqual({
      quoteId: 'q2',
      speaker: null,
      characterId: null,
      confidence: 'medium',
      addressee: 'Clara Vance',
      addresseeCharacterId: 'char-clara',
    });
    expect('addresseeConfidence' in validated.speakerSuggestions[1]!).toBe(false);
    expect('rationale' in validated.speakerSuggestions[1]!).toBe(false);

    expect(validated.characterSuggestions[0]).toEqual({
      characterId: 'char-rowan',
      mainName: 'Captain Rowan',
      mergeWithCharacterId: null,
      splitFromCharacterId: null,
    });
    expect('aliases' in validated.characterSuggestions[0]!).toBe(false);
    expect('descriptionSoFar' in validated.characterSuggestions[0]!).toBe(false);
  });

  it('still rejects invalid non-null optional field values and null required fields', () => {
    const base = {
      provider: 'openai',
      model: 'gpt-4o-mini',
      source: 'ai',
      speakerSuggestions: [],
      characterSuggestions: [],
    };

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        speakerSuggestions: [{ quoteId: 'q1', speaker: null, characterId: null, confidence: 'very-high' }],
      }),
    ).toThrow(/confidence must be high, medium, or low/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        speakerSuggestions: [{ quoteId: 'q1', speaker: null, characterId: null, addresseeConfidence: 'certain' }],
      }),
    ).toThrow(/addresseeConfidence must be high, medium, or low/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        speakerSuggestions: [{ quoteId: 'q1', speaker: null, characterId: null, rationale: 42 }],
      }),
    ).toThrow(/rationale must be a string/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        characterSuggestions: [{ characterId: 'char-rowan', mainName: 'Captain Rowan', aliases: 'Rowan' }],
      }),
    ).toThrow(/aliases must be an array of strings/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        characterSuggestions: [{ characterId: 'char-rowan', mainName: 'Captain Rowan', aliases: ['Rowan', 123] }],
      }),
    ).toThrow(/aliases must be an array of strings/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        characterSuggestions: [{ characterId: 'char-rowan', mainName: 'Captain Rowan', descriptionSoFar: 99 }],
      }),
    ).toThrow(/descriptionSoFar must be a string/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        speakerSuggestions: [{ quoteId: null, speaker: null, characterId: null }],
      }),
    ).toThrow(/quoteId must be a non-empty string/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        characterSuggestions: [{ characterId: null, mainName: 'Captain Rowan' }],
      }),
    ).toThrow(/characterId must be a non-empty string/);

    expect(() =>
      validateAiStoryAnalysisResponse({
        ...base,
        characterSuggestions: [{ characterId: 'char-rowan', mainName: null }],
      }),
    ).toThrow(/mainName must be a non-empty string/);
  });
});
