import { describe, expect, it, vi } from 'vitest';
import {
  buildAiRelationCorrectionKey,
  buildChapterAiAnalysisRequest,
  computeAiRequestKey,
  createFixtureAiProvider,
  EMPTY_AI_BOOK_CORRECTIONS,
  getTargetQuotationsForAi,
  mergeAiAnalysisWithRules,
  normalizeSingleSentenceDescription,
  validateAndFilterAiResponse,
  type AiBookCorrections,
  type AiStoryAnalysisResponse,
  type RecordedAiFixture,
} from '../src/ai';
import { analyzeStory, extractQuotations } from '../src/analysis';

const CHAPTER_1 = [
  'Jim Hawkins kept watch by the hearth of the Benbow Inn when Billy Bones arrived with his heavy sea-chest.',
  '"Bring me a glass of rum, lad," said Billy Bones, and Jim Hawkins hurried to obey.',
  '"We have only cider left tonight."',
  'The fire crackled softly in the parlor.',
  'Doctor Livesey stepped through the doorway and examined the innkeeper.',
  '"Keep your temper in check," said Doctor Livesey.',
  '"You have no authority over me here."',
].join('\n\n');

const CHAPTER_2_SPOILER = [
  'Weeks later, Long John Silver betrayed Squire Trelawney aboard the Hispaniola and seized the hidden gold.',
  '"The treasure belongs to me," cried Long John Silver.',
  'Ben Gunn emerged from the pines on Skeleton Island.',
].join('\n');

function makeAiResponse(
  partial: Pick<AiStoryAnalysisResponse, 'speakerSuggestions' | 'characterSuggestions'>,
): AiStoryAnalysisResponse {
  return {
    provider: 'fixture',
    model: 'fixture-v1',
    source: 'ai',
    speakerSuggestions: partial.speakerSuggestions,
    characterSuggestions: partial.characterSuggestions,
  };
}

describe('AI chapter request building (no-spoiler boundary)', () => {
  it('sends only chapter text up to positionOffset and filters out later quotations and characters', () => {
    const fullChapter = `${CHAPTER_1}\n${CHAPTER_2_SPOILER}`;
    const cutoff = CHAPTER_1.length;

    const fullAnalysis = analyzeStory({ text: fullChapter });
    const fullQuotations = extractQuotations(fullChapter);

    const request = buildChapterAiAnalysisRequest({
      chapterText: fullChapter,
      positionOffset: cutoff,
      prefixText: CHAPTER_1,
      quotations: fullQuotations,
      ruleBasedCharacters: fullAnalysis.characters,
      ruleBasedAttributions: fullAnalysis.quotations,
    });

    expect(request.chapterTextUpToPosition).toBe(CHAPTER_1);
    expect(request.chapterTextUpToPosition).not.toContain('Long John Silver');
    expect(request.chapterTextUpToPosition).not.toContain('Skeleton Island');
    expect(request.chapterTextUpToPosition).not.toContain('Ben Gunn');

    // Every quotation span must stay within chapterTextUpToPosition
    for (const q of request.quotations ?? []) {
      for (const span of q.spans) {
        expect(span.start).toBeGreaterThanOrEqual(0);
        expect(span.end).toBeLessThanOrEqual(request.chapterTextUpToPosition.length);
      }
      expect(q.text).not.toContain('treasure belongs to me');
    }

    // No character first appearing past cutoff may be included
    const charNames = request.ruleBasedCharacters.map((c) => c.mainName);
    expect(charNames).not.toContain('Long John Silver');
    expect(charNames).not.toContain('Ben Gunn');
    expect(charNames).not.toContain('Squire Trelawney');

    // Every attribution must refer to an included quotation ID
    const includedQuoteIds = new Set((request.quotations ?? []).map((q) => q.id));
    for (const attr of request.ruleBasedAttributions) {
      expect(includedQuoteIds.has(attr.quoteId)).toBe(true);
    }
  });

  it('selects unattributed, low-confidence, and medium-confidence quotations as AI targets while protecting high-confidence', () => {
    const targets = getTargetQuotationsForAi([
      { quoteId: 'quote-1', speaker: 'Billy Bones', characterId: 'char-1', confidence: 'high' },
      { quoteId: 'quote-2', speaker: 'Doctor Livesey', characterId: 'char-2', confidence: 'medium' },
      { quoteId: 'quote-3', speaker: 'Jim Hawkins', characterId: 'char-3', confidence: 'low' },
      { quoteId: 'quote-4', speaker: null, characterId: null },
    ]);

    expect(targets.map((t) => t.quoteId)).toEqual(['quote-2', 'quote-3', 'quote-4']);
  });
});

describe('strict AI response validation', () => {
  it('drops unknown quote IDs, unknown characters, high-confidence overrides, ungrounded aliases, and spoiler descriptions', () => {
    const ruleResult = analyzeStory({ text: CHAPTER_1 });
    const quotations = extractQuotations(CHAPTER_1);
    const request = buildChapterAiAnalysisRequest({
      chapterText: CHAPTER_1,
      positionOffset: CHAPTER_1.length,
      prefixText: CHAPTER_1,
      quotations,
      ruleBasedCharacters: ruleResult.characters,
      ruleBasedAttributions: ruleResult.quotations,
    });

    const jim = ruleResult.characters.find((c) => c.mainName.includes('Jim'))!;
    const billy = ruleResult.characters.find((c) => c.mainName.includes('Billy'))!;
    const livesey = ruleResult.characters.find((c) => c.mainName.includes('Livesey'))!;
    expect(jim).toBeDefined();
    expect(billy).toBeDefined();
    expect(livesey).toBeDefined();

    const highConfQuote = ruleResult.quotations.find((q) => q.confidence === 'high')!;
    expect(highConfQuote).toBeDefined();

    const targetQuote = getTargetQuotationsForAi(ruleResult.quotations)[0]!;
    expect(targetQuote).toBeDefined();

    const maliciousResponse = makeAiResponse({
      speakerSuggestions: [
        // Attempt to override a high-confidence rule-based attribution -> MUST DROP
        { quoteId: highConfQuote.quoteId, speaker: jim.mainName, characterId: jim.id, confidence: 'high' },
        // Unknown quote ID -> MUST DROP
        { quoteId: 'quote-999', speaker: jim.mainName, characterId: jim.id, confidence: 'high' },
        // Unknown character ID -> MUST DROP
        { quoteId: targetQuote.quoteId, speaker: 'Ghost', characterId: 'char-nonexistent', confidence: 'high' },
        // Valid improvement on low/unattributed quote -> KEEP
        { quoteId: targetQuote.quoteId, speaker: jim.mainName, characterId: jim.id, confidence: 'medium' },
      ],
      characterSuggestions: [
        {
          characterId: jim.id,
          mainName: jim.mainName,
          // Multi-sentence description with only grounded names -> normalized to 1 sentence
          descriptionSoFar:
            'Keeps watch by the hearth of the Benbow Inn. He later sails away.',
          // Mix of grounded alias and ungrounded spoiler alias
          aliases: ['Jim', 'Captain Flint'],
        },
        {
          characterId: billy.id,
          mainName: billy.mainName,
          // Spoiler description mentioning a future character not in prefix -> MUST DROP description
          descriptionSoFar: 'Hides a map from Long John Silver on Skeleton Island.',
        },
        {
          characterId: livesey.id,
          mainName: livesey.mainName,
          // Self-merge -> MUST DROP mergeWithCharacterId
          mergeWithCharacterId: livesey.id,
          descriptionSoFar: 'A doctor who warns Billy Bones to keep his temper in check.',
        },
        {
          // Unknown character without valid splitFromCharacterId -> MUST DROP
          characterId: 'char-hallucinated',
          mainName: 'Long John Silver',
          descriptionSoFar: 'A pirate cook.',
        },
      ],
    });

    const validated = validateAndFilterAiResponse(request, maliciousResponse, {
      prefixText: CHAPTER_1,
    });

    // Only the valid target quote speaker survives
    expect(validated.speakerSuggestions).toEqual([
      { quoteId: targetQuote.quoteId, speaker: jim.mainName, characterId: jim.id, confidence: 'medium' },
    ]);

    const jimSuggestion = validated.characterSuggestions.find((c) => c.characterId === jim.id);
    expect(jimSuggestion?.descriptionSoFar).toBe('Keeps watch by the hearth of the Benbow Inn.');
    expect(jimSuggestion?.aliases).toEqual(['Jim']);

    // Spoiler description on Billy Bones was stripped
    const billySuggestion = validated.characterSuggestions.find((c) => c.characterId === billy.id);
    expect(billySuggestion?.descriptionSoFar).toBeUndefined();

    // Self-merge stripped, grounded description kept
    const liveseySuggestion = validated.characterSuggestions.find((c) => c.characterId === livesey.id);
    expect(liveseySuggestion?.mergeWithCharacterId).toBeUndefined();
    expect(liveseySuggestion?.descriptionSoFar).toBe(
      'A doctor who warns Billy Bones to keep his temper in check.',
    );

    // Hallucinated character dropped completely
    expect(validated.characterSuggestions.some((c) => c.characterId === 'char-hallucinated')).toBe(false);
  });

  it('normalizes multi-sentence descriptions to a single concise sentence', () => {
    expect(
      normalizeSingleSentenceDescription(
        'Dr. Livesey is the local physician. He also serves as magistrate.',
      ),
    ).toBe('Dr. Livesey is the local physician.');
    expect(normalizeSingleSentenceDescription('   ')).toBeNull();
  });
});

describe('rule-preserving merging and reader corrections', () => {
  it('never overrides high-confidence rule attributions, applies AI speakers, merges, splits, descriptions, and relations', () => {
    const text = [
      'Clara Vance met Captain Rowan at the pier while Captain Rowan watched the harbor.',
      '"Check the lantern," said Clara Vance.',
      '"The fog is lifting already."',
      'Rain drummed across the timber pier.',
      'Clara Vance and Captain Rowan waited by the dock.',
    ].join('\n\n');

    const ruleResult = analyzeStory({ text });
    const quotations = extractQuotations(text);

    const clara = ruleResult.characters.find((c) => c.mainName.includes('Clara'))!;
    const captainRowan = ruleResult.characters.find((c) => c.mainName.includes('Rowan'))!;
    expect(clara).toBeDefined();
    expect(captainRowan).toBeDefined();

    const highQuote = ruleResult.quotations.find((q) => q.confidence === 'high')!;
    const targetQuote = getTargetQuotationsForAi(ruleResult.quotations)[0]!;
    expect(highQuote).toBeDefined();
    expect(targetQuote).toBeDefined();

    const rawAi = makeAiResponse({
      speakerSuggestions: [
        // Even if passed directly to merge without pre-filter, high-confidence rule attribution must NOT be overridden
        { quoteId: highQuote.quoteId, speaker: captainRowan.mainName, characterId: captainRowan.id, confidence: 'high' },
        { quoteId: targetQuote.quoteId, speaker: captainRowan.mainName, characterId: captainRowan.id, confidence: 'high' },
      ],
      characterSuggestions: [
        {
          characterId: clara.id,
          mainName: clara.mainName,
          descriptionSoFar: 'Meets Captain Rowan at the pier to check the lantern.',
        },
        {
          characterId: 'ai-split-harbor-watch',
          splitFromCharacterId: captainRowan.id,
          mainName: 'Rowan',
          descriptionSoFar: 'Watches the harbor from the dock.',
        },
      ],
    });

    const merged = mergeAiAnalysisWithRules(ruleResult, rawAi, {
      prefixText: text,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    // High-confidence rule attribution is preserved intact
    const mergedHigh = merged.quotations.find((q) => q.quoteId === highQuote.quoteId)!;
    expect(mergedHigh.characterId).toBe(highQuote.characterId);
    expect(mergedHigh.source).toBe('rules');

    // Target quotation was improved by AI
    const mergedTarget = merged.quotations.find((q) => q.quoteId === targetQuote.quoteId)!;
    expect(mergedTarget.characterId).toBe(captainRowan.id);
    expect(mergedTarget.source).toBe('ai');

    // Description is tagged as AI
    const mergedClara = merged.characters.find((c) => c.id === clara.id)!;
    expect(mergedClara.descriptionSoFar).toBe('Meets Captain Rowan at the pier to check the lantern.');
    expect(mergedClara.descriptionSource).toBe('ai');

    // Split character is added and tagged as AI
    const splitChar = merged.characters.find((c) => c.id === 'ai-split-harbor-watch');
    expect(splitChar).toBeDefined();
    expect(splitChar?.source).toBe('ai');
    expect(splitChar?.descriptionSource).toBe('ai');

    // AI-derived talks-to relation exists between Clara and Captain Rowan
    const aiRel = (merged.relations ?? []).find(
      (r) =>
        (r.sourceCharacterId === clara.id && r.targetCharacterId === captainRowan.id) ||
        (r.sourceCharacterId === captainRowan.id && r.targetCharacterId === clara.id),
    );
    expect(aiRel).toBeDefined();

    // Apply reader corrections: edit description, remove split character, remove AI relation
    const relKey = buildAiRelationCorrectionKey(clara.id, captainRowan.id);
    const corrections: AiBookCorrections = {
      descriptions: {
        [clara.id]: { action: 'edit', text: 'Harbor keeper inspecting the pier lantern.' },
      },
      removedCharacterIds: ['ai-split-harbor-watch'],
      renamedCharacters: {},
      undoneMergeIds: [],
      relations: aiRel?.source === 'ai' ? { [relKey]: { action: 'remove' } } : {},
    };

    const corrected = mergeAiAnalysisWithRules(ruleResult, rawAi, {
      prefixText: text,
      quotations,
      corrections,
    });

    const correctedClara = corrected.characters.find((c) => c.id === clara.id)!;
    expect(correctedClara.descriptionSoFar).toBe('Harbor keeper inspecting the pier lantern.');
    expect(correctedClara.descriptionSource).toBe('user');
    expect(corrected.characters.some((c) => c.id === 'ai-split-harbor-watch')).toBe(false);
    if (aiRel?.source === 'ai') {
      expect(
        (corrected.relations ?? []).some(
          (r) =>
            r.source === 'ai' &&
            ((r.sourceCharacterId === clara.id && r.targetCharacterId === captainRowan.id) ||
              (r.sourceCharacterId === captainRowan.id && r.targetCharacterId === clara.id)),
        ),
      ).toBe(false);
    }
  });

  it('supports AI character merge and reader undo of AI merge', () => {
    const text = [
      'When Alice Vance walked into the garden, the gardener bowed to Lady Ashford.',
      '"What a fine morning," said Alice Vance, while Lady Ashford smiled across the terrace.',
      'The gardener spoke again with Alice Vance and Lady Ashford beside the roses.',
    ].join('\n\n');

    const ruleResult = analyzeStory({ text });
    const quotations = extractQuotations(text);
    expect(ruleResult.characters.length).toBeGreaterThanOrEqual(2);
    const first = ruleResult.characters[0]!;
    const second = ruleResult.characters[1]!;

    const mergeResponse = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: second.id,
          mainName: second.mainName,
          mergeWithCharacterId: first.id,
          descriptionSoFar: 'Walks in the garden and greets the gardener.',
        },
      ],
    });

    const merged = mergeAiAnalysisWithRules(ruleResult, mergeResponse, {
      prefixText: text,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    expect(merged.characters.some((c) => c.id === second.id)).toBe(false);
    const mergedFirst = merged.characters.find((c) => c.id === first.id)!;
    expect(mergedFirst.aiMergedFrom).toContain(second.id);
    expect(mergedFirst.aliases).toContain(second.mainName);

    // Undo the AI merge via reader correction
    const undone = mergeAiAnalysisWithRules(ruleResult, mergeResponse, {
      prefixText: text,
      quotations,
      corrections: {
        ...EMPTY_AI_BOOK_CORRECTIONS,
        undoneMergeIds: [first.id],
      },
    });

    expect(undone.characters.some((c) => c.id === first.id)).toBe(true);
    expect(undone.characters.some((c) => c.id === second.id)).toBe(true);
  });

  it('refines medium-confidence rule speakers and addressees with validated AI suggestions, protects high-confidence, and falls back to rules when AI omits or returns null', () => {
    const ruleResult = {
      characters: [
        {
          id: 'char-clara',
          mainName: 'Clara Vance',
          aliases: ['Clara'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: 20,
          mentionCount: 4,
        },
        {
          id: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: ['Rowan'],
          firstAppearanceOffset: 25,
          lastAppearanceOffset: 45,
          mentionCount: 4,
        },
        {
          id: 'char-julian',
          mainName: 'Julian Novak',
          aliases: ['Julian'],
          firstAppearanceOffset: 50,
          lastAppearanceOffset: 70,
          mentionCount: 2,
        },
      ],
      quotations: [
        {
          quoteId: 'q-high',
          speaker: 'Clara Vance',
          characterId: 'char-clara',
          confidence: 'high' as const,
          addressee: 'Captain Rowan',
          addresseeCharacterId: 'char-rowan',
          addresseeConfidence: 'high' as const,
        },
        {
          quoteId: 'q-med-refined',
          speaker: 'Clara Vance',
          characterId: 'char-clara',
          confidence: 'medium' as const,
          addressee: 'Captain Rowan',
          addresseeCharacterId: 'char-rowan',
          addresseeConfidence: 'medium' as const,
        },
        {
          quoteId: 'q-med-null',
          speaker: 'Captain Rowan',
          characterId: 'char-rowan',
          confidence: 'medium' as const,
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'medium' as const,
        },
        {
          quoteId: 'q-med-omitted',
          speaker: 'Julian Novak',
          characterId: 'char-julian',
          confidence: 'medium' as const,
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'medium' as const,
        },
      ],
    };

    const request = {
      chapterTextUpToPosition:
        'Clara Vance, Captain Rowan, and Julian Novak spoke at the pier.',
      quotations: ruleResult.quotations.map((q, idx) => ({
        id: q.quoteId,
        text: `Quote ${idx + 1}`,
        spans: [{ start: 0, end: 5 }],
      })),
      ruleBasedCharacters: ruleResult.characters,
      ruleBasedAttributions: ruleResult.quotations,
    };

    const rawAi = makeAiResponse({
      speakerSuggestions: [
        // High-confidence speaker & addressee must NOT be overridden
        {
          quoteId: 'q-high',
          speaker: 'Julian Novak',
          characterId: 'char-julian',
          confidence: 'high',
          addressee: 'Julian Novak',
          addresseeCharacterId: 'char-julian',
          addresseeConfidence: 'high',
        },
        // Medium-confidence speaker & addressee accept validated AI refinement
        {
          quoteId: 'q-med-refined',
          speaker: 'Captain Rowan',
          characterId: 'char-rowan',
          confidence: 'high',
          addressee: 'Julian Novak',
          addresseeCharacterId: 'char-julian',
          addresseeConfidence: 'high',
        },
        // Medium-confidence quote where AI returns null -> falls back to rule speaker/addressee
        {
          quoteId: 'q-med-null',
          speaker: null,
          characterId: null,
          addressee: null,
          addresseeCharacterId: null,
        },
        // q-med-omitted is intentionally omitted by AI -> falls back to rule speaker/addressee
      ],
      characterSuggestions: [],
    });

    const validated = validateAndFilterAiResponse(request, rawAi, {
      prefixText: request.chapterTextUpToPosition,
    });
    expect(validated.speakerSuggestions.map((s) => s.quoteId)).toEqual(['q-med-refined']);

    const merged = mergeAiAnalysisWithRules(ruleResult, validated, {
      prefixText: request.chapterTextUpToPosition,
      quotations: request.quotations,
    });

    const qHigh = merged.quotations.find((q) => q.quoteId === 'q-high')!;
    expect(qHigh.characterId).toBe('char-clara');
    expect(qHigh.addresseeCharacterId).toBe('char-rowan');
    expect(qHigh.source).toBe('rules');

    const qRefined = merged.quotations.find((q) => q.quoteId === 'q-med-refined')!;
    expect(qRefined.characterId).toBe('char-rowan');
    expect(qRefined.speaker).toBe('Captain Rowan');
    expect(qRefined.addresseeCharacterId).toBe('char-julian');
    expect(qRefined.addressee).toBe('Julian Novak');
    expect(qRefined.source).toBe('ai');

    const qNull = merged.quotations.find((q) => q.quoteId === 'q-med-null')!;
    expect(qNull.characterId).toBe('char-rowan');
    expect(qNull.confidence).toBe('medium');
    expect(qNull.addresseeCharacterId).toBe('char-clara');
    expect(qNull.source).toBe('rules');

    const qOmitted = merged.quotations.find((q) => q.quoteId === 'q-med-omitted')!;
    expect(qOmitted.characterId).toBe('char-julian');
    expect(qOmitted.confidence).toBe('medium');
    expect(qOmitted.addresseeCharacterId).toBe('char-clara');
    expect(qOmitted.source).toBe('rules');
  });
});

describe('no-spoiler property test with AI on (fixture provider only, zero network)', () => {
  it('produces identical requests and merged results regardless of future text appended past the reader position', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Network call must never happen during fixture AI tests');
    });

    try {
      const cutoffs = [
        CHAPTER_1.indexOf('\n') + 1,
        Math.floor(CHAPTER_1.length * 0.6),
        CHAPTER_1.length,
      ];

      for (const cutoff of cutoffs) {
        const prefixOnly = CHAPTER_1.slice(0, cutoff);
        const withFutureBook = `${prefixOnly}\n${CHAPTER_2_SPOILER}`;

        const rulePrefix = analyzeStory({ text: prefixOnly });
        const quotesPrefix = extractQuotations(prefixOnly);
        const reqPrefix = buildChapterAiAnalysisRequest({
          chapterText: prefixOnly,
          positionOffset: prefixOnly.length,
          prefixText: prefixOnly,
          quotations: quotesPrefix,
          ruleBasedCharacters: rulePrefix.characters,
          ruleBasedAttributions: rulePrefix.quotations,
        });

        const ruleFull = analyzeStory({ text: withFutureBook });
        const quotesFull = extractQuotations(withFutureBook);
        const reqFromFull = buildChapterAiAnalysisRequest({
          chapterText: withFutureBook,
          positionOffset: cutoff,
          prefixText: prefixOnly,
          quotations: quotesFull,
          ruleBasedCharacters: ruleFull.characters,
          ruleBasedAttributions: ruleFull.quotations,
        });

        // Request built from prefix alone vs full book at cutoff must be identical
        expect(reqFromFull).toEqual(reqPrefix);
        expect(computeAiRequestKey(reqFromFull)).toBe(computeAiRequestKey(reqPrefix));

        // Even if the fixture tries to return a spoiler description, validation strips it
        const firstChar = reqPrefix.ruleBasedCharacters[0];
        const targetQuote = getTargetQuotationsForAi(reqPrefix.ruleBasedAttributions)[0];
        const recordedResponse = makeAiResponse({
          speakerSuggestions:
            firstChar && targetQuote
              ? [{ quoteId: targetQuote.quoteId, speaker: firstChar.mainName, characterId: firstChar.id, confidence: 'medium' }]
              : [],
          characterSuggestions: firstChar
            ? [
                {
                  characterId: firstChar.id,
                  mainName: firstChar.mainName,
                  descriptionSoFar: `${firstChar.mainName} appears at the Benbow Inn.`,
                },
                {
                  characterId: 'char-future-leak',
                  mainName: 'Long John Silver',
                  descriptionSoFar: 'Seizes the gold on Skeleton Island.',
                },
              ]
            : [],
        });

        const fixtures: RecordedAiFixture[] = [
          {
            id: `no-spoiler-${cutoff}`,
            requestKey: computeAiRequestKey(reqPrefix),
            response: recordedResponse,
          },
        ];
        const provider = createFixtureAiProvider(fixtures);

        const rawPrefix = await provider.suggestStoryAnalysis(reqPrefix);
        const rawFull = await provider.suggestStoryAnalysis(reqFromFull);

        const validatedPrefix = validateAndFilterAiResponse(reqPrefix, rawPrefix, {
          prefixText: prefixOnly,
        });
        const validatedFull = validateAndFilterAiResponse(reqFromFull, rawFull, {
          prefixText: prefixOnly,
        });

        const mergedPrefix = mergeAiAnalysisWithRules(rulePrefix, validatedPrefix, {
          prefixText: prefixOnly,
          quotations: quotesPrefix,
        });
        const mergedFull = mergeAiAnalysisWithRules(
          rulePrefix,
          validatedFull,
          {
            prefixText: prefixOnly,
            quotations: quotesPrefix,
          },
        );

        expect(mergedFull).toEqual(mergedPrefix);
        const serialized = JSON.stringify(mergedFull);
        expect(serialized).not.toContain('Long John Silver');
        expect(serialized).not.toContain('Skeleton Island');
        expect(serialized).not.toContain('Ben Gunn');
        expect(serialized).not.toContain('Squire Trelawney');
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('AI addressee validation and talks-to relation merging', () => {
  it('validates AI addressees, rejects self/unknown/high-confidence addressee overrides, and emits AI talks-to relations', () => {
    const text = [
      'Clara Vance and Julian Novak waited beside the pier while Captain Orlov stood nearby.',
      'Captain Orlov watched the harbor lights as the tide turned.',
      '"Bring the lantern," said Clara Vance.',
      '"Here it is, Clara," replied Julian Novak.',
      '"Keep watch on the tide."',
    ].join('\n\n');

    const ruleResult = analyzeStory({ text });
    const quotations = extractQuotations(text);
    const clara = ruleResult.characters.find((c) => c.mainName.includes('Clara'))!;
    const julian = ruleResult.characters.find((c) => c.mainName.includes('Julian'))!;
    const orlov = ruleResult.characters.find((c) => c.mainName.includes('Orlov'))!;
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();

    const firstQuote = ruleResult.quotations[0]!;
    const secondQuote = ruleResult.quotations[1]!;
    const thirdQuote = ruleResult.quotations[2]!;

    const request = buildChapterAiAnalysisRequest({
      chapterText: text,
      positionOffset: text.length,
      prefixText: text,
      quotations,
      ruleBasedCharacters: ruleResult.characters,
      ruleBasedAttributions: ruleResult.quotations,
    });

    const rawAi = makeAiResponse({
      speakerSuggestions: [
        // Self-addressee and unknown addressee on firstQuote -> stripped/dropped
        {
          quoteId: firstQuote.quoteId,
          speaker: clara.mainName,
          characterId: clara.id,
          confidence: 'medium',
          addressee: clara.mainName,
          addresseeCharacterId: clara.id,
          addresseeConfidence: 'high',
        },
        // Attempt to override high-confidence vocative addressee on secondQuote -> dropped
        {
          quoteId: secondQuote.quoteId,
          speaker: julian.mainName,
          characterId: julian.id,
          confidence: 'medium',
          addressee: orlov.mainName,
          addresseeCharacterId: orlov.id,
          addresseeConfidence: 'high',
        },
        // Valid AI speaker + addressee on thirdQuote (Clara -> Captain Orlov)
        {
          quoteId: thirdQuote.quoteId,
          speaker: clara.mainName,
          characterId: clara.id,
          confidence: 'high',
          addressee: orlov.mainName,
          addresseeCharacterId: orlov.id,
          addresseeConfidence: 'high',
        },
      ],
      characterSuggestions: [],
    });

    const validated = validateAndFilterAiResponse(request, rawAi, { prefixText: text });
    // Self-addressee on high-confidence speaker quote has neither valid speaker nor valid addressee -> dropped
    expect(validated.speakerSuggestions.some((s) => s.quoteId === firstQuote.quoteId)).toBe(false);
    // High-confidence vocative addressee override on secondQuote -> dropped
    expect(validated.speakerSuggestions.some((s) => s.quoteId === secondQuote.quoteId)).toBe(false);
    // Valid thirdQuote speaker + addressee survives
    const thirdSuggestion = validated.speakerSuggestions.find((s) => s.quoteId === thirdQuote.quoteId);
    expect(thirdSuggestion).toBeDefined();
    expect(thirdSuggestion?.addresseeCharacterId).toBe(orlov.id);

    const merged = mergeAiAnalysisWithRules(ruleResult, validated, {
      prefixText: text,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    const mergedThird = merged.quotations.find((q) => q.quoteId === thirdQuote.quoteId)!;
    expect(mergedThird.characterId).toBe(clara.id);
    expect(mergedThird.addresseeCharacterId).toBe(orlov.id);

    // Emits talks-to relation between Clara and Captain Orlov tagged with source: 'ai'
    const claraOrlovRel = (merged.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        ((r.sourceCharacterId === clara.id && r.targetCharacterId === orlov.id) ||
          (r.sourceCharacterId === orlov.id && r.targetCharacterId === clara.id)),
    );
    expect(claraOrlovRel).toBeDefined();
    expect(claraOrlovRel?.source).toBe('ai');
  });
});

describe('sequential multi-chapter merge preservation', () => {
  const makeTwoChapterRuleResult = () => ({
    characters: [
      {
        id: 'char-clara',
        mainName: 'Clara Vance',
        aliases: ['Clara'],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 120,
        mentionCount: 6,
      },
      {
        id: 'char-rowan',
        mainName: 'Captain Rowan',
        aliases: ['Rowan'],
        firstAppearanceOffset: 20,
        lastAppearanceOffset: 140,
        mentionCount: 5,
      },
      {
        id: 'char-julian',
        mainName: 'Julian Novak',
        aliases: ['Julian'],
        firstAppearanceOffset: 40,
        lastAppearanceOffset: 160,
        mentionCount: 4,
      },
    ],
    quotations: [
      // Chapter 1 quotes
      {
        quoteId: 'ch1-q1',
        speaker: 'Clara Vance',
        characterId: 'char-clara',
        confidence: 'high' as const,
      },
      {
        quoteId: 'ch1-q2',
        speaker: null,
        characterId: null,
      },
      {
        quoteId: 'ch1-q3',
        speaker: null,
        characterId: null,
      },
      // Chapter 2 quotes
      {
        quoteId: 'ch2-q1',
        speaker: 'Julian Novak',
        characterId: 'char-julian',
        confidence: 'high' as const,
      },
      {
        quoteId: 'ch2-q2',
        speaker: null,
        characterId: null,
      },
    ],
  });

  const makeTwoChapterQuotations = () => [
    { id: 'ch1-q1', text: 'Check the lantern.', spans: [{ start: 10, end: 28 }] },
    { id: 'ch1-q2', text: 'The fog is lifting.', spans: [{ start: 35, end: 54 }] },
    { id: 'ch1-q3', text: 'Keep watch on the tide.', spans: [{ start: 60, end: 83 }] },
    { id: 'ch2-q1', text: 'Bring the chart.', spans: [{ start: 100, end: 116 }] },
    { id: 'ch2-q2', text: 'Course is set.', spans: [{ start: 125, end: 139 }] },
  ];

  const prefixText =
    'Clara Vance, Captain Rowan, and Julian Novak spoke at the pier before sailing across the harbor.';

  it('refreshes AI descriptions in later chapters, preserves AI speaker labels, and counts talks-to relations once', () => {
    const ruleResult = makeTwoChapterRuleResult();
    const quotations = makeTwoChapterQuotations();

    const ch1Ai = makeAiResponse({
      speakerSuggestions: [
        // High-confidence AI speaker (adjacent to ch1-q1 Clara -> derives Clara<->Rowan talks-to once)
        {
          quoteId: 'ch1-q2',
          speaker: 'Captain Rowan',
          characterId: 'char-rowan',
          confidence: 'high',
        },
        // Medium-confidence AI speaker with explicit addressee (derives Julian<->Clara talks-to once)
        {
          quoteId: 'ch1-q3',
          speaker: 'Julian Novak',
          characterId: 'char-julian',
          confidence: 'medium',
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'medium',
        },
      ],
      characterSuggestions: [
        {
          characterId: 'char-clara',
          mainName: 'Clara Vance',
          descriptionSoFar: 'Checks the lantern at the pier.',
        },
        {
          characterId: 'char-rowan',
          mainName: 'Captain Rowan',
          descriptionSoFar: 'Watches the fog from the harbor.',
        },
      ],
    });

    const ch2Ai = makeAiResponse({
      speakerSuggestions: [
        // Chapter 2 AI speaker (adjacent to ch2-q1 Clara -> adds 1 more Clara<->Rowan talks-to)
        {
          quoteId: 'ch2-q2',
          speaker: 'Captain Rowan',
          characterId: 'char-rowan',
          confidence: 'medium',
        },
      ],
      characterSuggestions: [
        {
          characterId: 'char-clara',
          mainName: 'Clara Vance',
          descriptionSoFar: 'Checks the lantern and prepares the harbor chart.',
        },
      ],
    });

    const afterCh1 = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    const afterCh2 = mergeAiAnalysisWithRules(afterCh1, ch2Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    // Chapter 2 updates Clara's AI description; Rowan keeps Chapter 1's AI description
    const clara = afterCh2.characters.find((c) => c.id === 'char-clara')!;
    expect(clara.descriptionSoFar).toBe('Checks the lantern and prepares the harbor chart.');
    expect(clara.descriptionSource).toBe('ai');

    const rowan = afterCh2.characters.find((c) => c.id === 'char-rowan')!;
    expect(rowan.descriptionSoFar).toBe('Watches the fog from the harbor.');
    expect(rowan.descriptionSource).toBe('ai');

    // Chapter 1 AI speaker labels (both high and medium confidence) survive Chapter 2 merge
    const ch1Q1 = afterCh2.quotations.find((q) => q.quoteId === 'ch1-q1')!;
    const ch1Q2 = afterCh2.quotations.find((q) => q.quoteId === 'ch1-q2')!;
    const ch1Q3 = afterCh2.quotations.find((q) => q.quoteId === 'ch1-q3')!;
    const ch2Q1 = afterCh2.quotations.find((q) => q.quoteId === 'ch2-q1')!;
    const ch2Q2 = afterCh2.quotations.find((q) => q.quoteId === 'ch2-q2')!;

    expect(ch1Q1.source).toBe('rules');
    expect(ch1Q2.source).toBe('ai');
    expect(ch1Q3.source).toBe('ai');
    expect(ch2Q1.source).toBe('rules');
    expect(ch2Q2.source).toBe('ai');

    // Prior-chapter AI relations are NOT double-counted:
    // Julian<->Clara came only from ch1-q3 explicit addressee => count 1
    const julianToClara = (afterCh2.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        r.sourceCharacterId === 'char-julian' &&
        r.targetCharacterId === 'char-clara',
    );
    expect(julianToClara?.count).toBe(1);
    expect(julianToClara?.source).toBe('ai');

    // Rowan<->Clara came only from ch1-q2 adjacent to ch1-q1 => count 1 (not double-counted in ch2)
    const rowanToClara = (afterCh2.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        r.sourceCharacterId === 'char-rowan' &&
        r.targetCharacterId === 'char-clara',
    );
    expect(rowanToClara?.count).toBe(1);
    expect(rowanToClara?.source).toBe('ai');

    // Rowan<->Julian came from ch2-q2 adjacent to ch2-q1 => count 1
    const rowanToJulian = (afterCh2.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        r.sourceCharacterId === 'char-rowan' &&
        r.targetCharacterId === 'char-julian',
    );
    expect(rowanToJulian?.count).toBe(1);
    expect(rowanToJulian?.source).toBe('ai');
  });

  it('preserves reader description edits and removals across sequential chapter merges', () => {
    const ruleResult = makeTwoChapterRuleResult();
    const quotations = makeTwoChapterQuotations();

    const ch1Ai = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-clara',
          mainName: 'Clara Vance',
          descriptionSoFar: 'Chapter 1 AI note for Clara.',
        },
        {
          characterId: 'char-rowan',
          mainName: 'Captain Rowan',
          descriptionSoFar: 'Chapter 1 AI note for Rowan.',
        },
      ],
    });

    const ch2Ai = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-clara',
          mainName: 'Clara Vance',
          descriptionSoFar: 'Chapter 2 AI note for Clara.',
        },
        {
          characterId: 'char-rowan',
          mainName: 'Captain Rowan',
          descriptionSoFar: 'Chapter 2 AI note for Rowan.',
        },
      ],
    });

    const corrections: AiBookCorrections = {
      ...EMPTY_AI_BOOK_CORRECTIONS,
      descriptions: {
        'char-clara': { action: 'edit', text: 'Reader custom note for Clara.' },
        'char-rowan': { action: 'remove' },
      },
    };

    const afterCh1 = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      quotations,
      corrections,
    });
    const afterCh2 = mergeAiAnalysisWithRules(afterCh1, ch2Ai, {
      prefixText,
      quotations,
      corrections,
    });

    const clara = afterCh2.characters.find((c) => c.id === 'char-clara')!;
    expect(clara.descriptionSoFar).toBe('Reader custom note for Clara.');
    expect(clara.descriptionSource).toBe('user');

    const rowan = afterCh2.characters.find((c) => c.id === 'char-rowan')!;
    expect(rowan.descriptionSoFar).toBeUndefined();
    expect(rowan.descriptionSource).toBeUndefined();
  });

  it('remaps earlier quote speakers on later-chapter character merge without duplicating untouched AI relations', () => {
    const ruleResult = {
      characters: [
        {
          id: 'char-clara',
          mainName: 'Clara Vance',
          aliases: ['Clara'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: 100,
          mentionCount: 4,
        },
        {
          id: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: ['Rowan'],
          firstAppearanceOffset: 20,
          lastAppearanceOffset: 100,
          mentionCount: 3,
        },
        {
          id: 'char-mariner',
          mainName: 'The Mariner',
          aliases: [],
          firstAppearanceOffset: 40,
          lastAppearanceOffset: 100,
          mentionCount: 2,
        },
        {
          id: 'char-julian',
          mainName: 'Julian Novak',
          aliases: ['Julian'],
          firstAppearanceOffset: 60,
          lastAppearanceOffset: 100,
          mentionCount: 2,
        },
      ],
      quotations: [
        {
          quoteId: 'q1',
          speaker: 'Clara Vance',
          characterId: 'char-clara',
          confidence: 'high' as const,
        },
        {
          quoteId: 'q2',
          speaker: null,
          characterId: null,
        },
        {
          quoteId: 'q3',
          speaker: 'The Mariner',
          characterId: 'char-mariner',
          confidence: 'high' as const,
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'high' as const,
        },
      ],
    };

    const quotations = [
      { id: 'q1', text: 'Hello.', spans: [{ start: 0, end: 6 }] },
      { id: 'q2', text: 'Good evening.', spans: [{ start: 10, end: 23 }] },
      { id: 'q3', text: 'Set sail.', spans: [{ start: 30, end: 39 }] },
    ];

    // Chapter 1: AI attributes q2 to Julian with addressee Clara
    const ch1Ai = makeAiResponse({
      speakerSuggestions: [
        {
          quoteId: 'q2',
          speaker: 'Julian Novak',
          characterId: 'char-julian',
          confidence: 'medium',
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'medium',
        },
      ],
      characterSuggestions: [],
    });

    // Chapter 2: AI merges "The Mariner" into "Captain Rowan"
    const ch2Ai = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          mergeWithCharacterId: 'char-rowan',
        },
      ],
    });

    const afterCh1 = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    const afterCh2 = mergeAiAnalysisWithRules(afterCh1, ch2Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    // Untouched q2 keeps source: 'ai' and its Julian<->Clara relation stays at count 1
    const q2 = afterCh2.quotations.find((q) => q.quoteId === 'q2')!;
    expect(q2.source).toBe('ai');
    const julianToClara = (afterCh2.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        r.sourceCharacterId === 'char-julian' &&
        r.targetCharacterId === 'char-clara',
    );
    expect(julianToClara?.count).toBe(1);

    // Remapped q3 now points to Captain Rowan with source: 'ai' and derives Rowan<->Clara relation
    const q3 = afterCh2.quotations.find((q) => q.quoteId === 'q3')!;
    expect(q3.characterId).toBe('char-rowan');
    expect(q3.source).toBe('ai');
    const rowanToClara = (afterCh2.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        r.sourceCharacterId === 'char-rowan' &&
        r.targetCharacterId === 'char-clara',
    );
    expect(rowanToClara?.count).toBe(1);
    expect(rowanToClara?.source).toBe('ai');
  });

  it('preserves remapped rule talks-to counts without double-counting or creating cross-scene edges on character merge', () => {
    const filler = 'The tide rolled slowly past the stone jetty. '.repeat(50); // > 2,000 chars
    const sceneText =
      '"Check the rigging," The Mariner told Clara Vance.\n\n***\n\n' +
      filler +
      '\n\n"The harbor is quiet," Julian Novak remarked.';
    const quotations = extractQuotations(sceneText);
    expect(quotations).toHaveLength(2);
    const [q1, q2] = quotations;

    const ruleResult = {
      characters: [
        {
          id: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: ['Rowan'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: 200,
          mentionCount: 4,
        },
        {
          id: 'char-mariner',
          mainName: 'The Mariner',
          aliases: [],
          firstAppearanceOffset: 20,
          lastAppearanceOffset: 100,
          mentionCount: 2,
        },
        {
          id: 'char-clara',
          mainName: 'Clara Vance',
          aliases: ['Clara'],
          firstAppearanceOffset: 30,
          lastAppearanceOffset: 120,
          mentionCount: 3,
        },
        {
          id: 'char-julian',
          mainName: 'Julian Novak',
          aliases: ['Julian'],
          firstAppearanceOffset: sceneText.indexOf('Julian Novak'),
          lastAppearanceOffset: sceneText.length,
          mentionCount: 2,
        },
      ],
      quotations: [
        {
          quoteId: q1!.id,
          speaker: 'The Mariner',
          characterId: 'char-mariner',
          confidence: 'high' as const,
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'high' as const,
        },
        {
          quoteId: q2!.id,
          speaker: 'Julian Novak',
          characterId: 'char-julian',
          confidence: 'high' as const,
        },
      ],
      relations: [
        {
          sourceCharacterId: 'char-rowan',
          targetCharacterId: 'char-clara',
          kind: 'talks-to' as const,
          label: 'talks with',
          count: 2,
          evidenceOffset: 10,
          source: 'rules' as const,
        },
        {
          sourceCharacterId: 'char-clara',
          targetCharacterId: 'char-rowan',
          kind: 'talks-to' as const,
          label: 'talks with',
          count: 2,
          evidenceOffset: 10,
          source: 'rules' as const,
        },
        {
          sourceCharacterId: 'char-mariner',
          targetCharacterId: 'char-clara',
          kind: 'talks-to' as const,
          label: 'talks with',
          count: 1,
          evidenceOffset: q1!.spans[0]!.start,
          source: 'rules' as const,
        },
        {
          sourceCharacterId: 'char-clara',
          targetCharacterId: 'char-mariner',
          kind: 'talks-to' as const,
          label: 'talks with',
          count: 1,
          evidenceOffset: q1!.spans[0]!.start,
          source: 'rules' as const,
        },
      ],
    };

    const aiMerge = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          mergeWithCharacterId: 'char-rowan',
        },
      ],
    });

    const merged = mergeAiAnalysisWithRules(ruleResult, aiMerge, {
      prefixText: sceneText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    // Rule counts 2 (Rowan<->Clara) + 1 (Mariner<->Clara) merge cleanly to 3 without double-counting
    const rowanToClara = (merged.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        r.sourceCharacterId === 'char-rowan' &&
        r.targetCharacterId === 'char-clara',
    );
    expect(rowanToClara?.count).toBe(3);

    // No spurious adjacent-turn edge created between remapped Rowan and Julian across the scene break
    const rowanToJulian = (merged.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        ((r.sourceCharacterId === 'char-rowan' && r.targetCharacterId === 'char-julian') ||
          (r.sourceCharacterId === 'char-julian' && r.targetCharacterId === 'char-rowan')),
    );
    expect(rowanToJulian).toBeUndefined();
  });

  it('suppresses adjacent-turn AI talks-to edges across scene breaks and gaps > 1,200 chars while keeping same-scene edges', () => {
    const longGap = 'Rain tapped steadily against the harbor windows. '.repeat(30); // > 1,400 chars
    const storyText =
      '"Raise the lantern," Clara Vance said.\n' +
      '"Right away."\n\n' +
      '***\n\n' +
      '"Who is at the gate?"\n\n' +
      longGap +
      '\n\n"Only the night watch."';
    const quotations = extractQuotations(storyText);
    expect(quotations).toHaveLength(4);
    const [q1, q2, q3, q4] = quotations;

    const ruleResult = {
      characters: [
        {
          id: 'char-clara',
          mainName: 'Clara Vance',
          aliases: ['Clara'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: storyText.length,
          mentionCount: 3,
        },
        {
          id: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: ['Rowan'],
          firstAppearanceOffset: 40,
          lastAppearanceOffset: storyText.length,
          mentionCount: 3,
        },
        {
          id: 'char-julian',
          mainName: 'Julian Novak',
          aliases: ['Julian'],
          firstAppearanceOffset: 80,
          lastAppearanceOffset: storyText.length,
          mentionCount: 3,
        },
      ],
      quotations: [
        { quoteId: q1!.id, speaker: 'Clara Vance', characterId: 'char-clara', confidence: 'high' as const },
        { quoteId: q2!.id, speaker: null, characterId: null },
        { quoteId: q3!.id, speaker: null, characterId: null },
        { quoteId: q4!.id, speaker: null, characterId: null },
      ],
      relations: [],
    };

    const aiResponse = makeAiResponse({
      speakerSuggestions: [
        // Same scene as q1 (Clara) -> valid Clara<->Rowan edge
        { quoteId: q2!.id, speaker: 'Captain Rowan', characterId: 'char-rowan', confidence: 'medium' },
        // Separated from q2 (Rowan) by `***` scene break -> must NOT emit Rowan<->Julian
        { quoteId: q3!.id, speaker: 'Julian Novak', characterId: 'char-julian', confidence: 'medium' },
        // Separated from q3 (Julian) by > 1,200 chars -> must NOT emit Julian<->Clara
        { quoteId: q4!.id, speaker: 'Clara Vance', characterId: 'char-clara', confidence: 'medium' },
      ],
      characterSuggestions: [],
    });

    const merged = mergeAiAnalysisWithRules(ruleResult, aiResponse, {
      prefixText: storyText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    const hasPair = (a: string, b: string) =>
      (merged.relations ?? []).some(
        (r) => r.kind === 'talks-to' && r.sourceCharacterId === a && r.targetCharacterId === b,
      );

    expect(hasPair('char-clara', 'char-rowan')).toBe(true);
    expect(hasPair('char-rowan', 'char-clara')).toBe(true);
    expect(hasPair('char-rowan', 'char-julian')).toBe(false);
    expect(hasPair('char-julian', 'char-clara')).toBe(false);

    // Also verify missing quotation spans skip adjacent-turn edge creation
    const mergedWithoutSpans = mergeAiAnalysisWithRules(ruleResult, aiResponse, {
      prefixText: storyText,
      quotations: [],
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    expect(mergedWithoutSpans.relations ?? []).toHaveLength(0);

    // Chapter-relative spans against a multi-chapter prefixText that happens to have `***`
    // at chapter-1 offsets still allow same-scene turns and still block gaps > 1,200 chars
    const multiChapterPrefix = 'Chapter 1 intro.\n\n***\n\nEarlier text.\n\n' + storyText;
    const chapter2RelativeQuotes = [
      { id: q1!.id, text: 'Raise the lantern,', spans: [{ start: 1, end: 19 }] },
      { id: q2!.id, text: 'Right away.', spans: [{ start: 40, end: 51 }] },
      { id: q3!.id, text: 'Who is at the gate?', spans: [{ start: 1300, end: 1319 }] },
    ];
    const chapter2RuleResult = {
      characters: ruleResult.characters,
      quotations: ruleResult.quotations.slice(0, 3),
      relations: [],
    };
    const chapter2Ai = makeAiResponse({
      speakerSuggestions: [
        { quoteId: q2!.id, speaker: 'Captain Rowan', characterId: 'char-rowan', confidence: 'medium' },
        { quoteId: q3!.id, speaker: 'Julian Novak', characterId: 'char-julian', confidence: 'medium' },
      ],
      characterSuggestions: [],
    });
    const mergedChapter2 = mergeAiAnalysisWithRules(chapter2RuleResult, chapter2Ai, {
      prefixText: multiChapterPrefix,
      quotations: chapter2RelativeQuotes,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    expect(
      (mergedChapter2.relations ?? []).some(
        (r) =>
          r.kind === 'talks-to' &&
          r.sourceCharacterId === 'char-clara' &&
          r.targetCharacterId === 'char-rowan',
      ),
    ).toBe(true);
    expect(
      (mergedChapter2.relations ?? []).some(
        (r) =>
          r.kind === 'talks-to' &&
          r.sourceCharacterId === 'char-rowan' &&
          r.targetCharacterId === 'char-julian',
      ),
    ).toBe(false);
  });

  it('resolves later-chapter speakers, addressees, descriptions, and aliases targeting an earlier-merged character ID', () => {
    const ruleResult = {
      characters: [
        {
          id: 'char-clara',
          mainName: 'Clara Vance',
          aliases: ['Clara'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: 200,
          mentionCount: 5,
        },
        {
          id: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: ['Rowan'],
          firstAppearanceOffset: 10,
          lastAppearanceOffset: 200,
          mentionCount: 4,
        },
        {
          id: 'char-mariner',
          mainName: 'The Mariner',
          aliases: ['Mariner'],
          firstAppearanceOffset: 30,
          lastAppearanceOffset: 180,
          mentionCount: 2,
        },
      ],
      quotations: [
        {
          quoteId: 'ch1-q1',
          speaker: 'Clara Vance',
          characterId: 'char-clara',
          confidence: 'high' as const,
        },
        {
          quoteId: 'ch2-q1',
          speaker: null,
          characterId: null,
        },
        {
          quoteId: 'ch2-q2',
          speaker: null,
          characterId: null,
        },
      ],
    };

    const quotations = [
      { id: 'ch1-q1', text: 'Check the compass.', spans: [{ start: 0, end: 18 }] },
      { id: 'ch2-q1', text: 'Hold the helm steady.', spans: [{ start: 60, end: 81 }] },
      { id: 'ch2-q2', text: 'I see the lighthouse ahead.', spans: [{ start: 90, end: 117 }] },
    ];

    // Chapter 1 merges char-mariner (B) into char-rowan (A)
    const ch1Ai = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          mergeWithCharacterId: 'char-rowan',
        },
      ],
    });

    // Chapter 2 (built against unmerged ruleResult.characters) references char-mariner for
    // speaker attribution, addressee, description, and aliases
    const ch2Ai = makeAiResponse({
      speakerSuggestions: [
        {
          quoteId: 'ch2-q1',
          speaker: 'The Mariner',
          characterId: 'char-mariner',
          confidence: 'medium',
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'medium',
        },
        {
          quoteId: 'ch2-q2',
          speaker: 'Clara Vance',
          characterId: 'char-clara',
          confidence: 'medium',
          addressee: 'The Mariner',
          addresseeCharacterId: 'char-mariner',
          addresseeConfidence: 'medium',
        },
      ],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          aliases: ['Old Salt'],
          descriptionSoFar: 'Steers the vessel safely past the reef.',
        },
      ],
    });

    const afterCh1 = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    const afterCh2 = mergeAiAnalysisWithRules(afterCh1, ch2Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    // Canonical character A receives the Chapter 2 description and alias originally targeting B
    expect(afterCh2.characters.find((c) => c.id === 'char-mariner')).toBeUndefined();
    const rowan = afterCh2.characters.find((c) => c.id === 'char-rowan')!;
    expect(rowan.aiMergedFrom).toEqual(['char-mariner']);
    expect(rowan.aliases).toContain('The Mariner');
    expect(rowan.aliases).toContain('Old Salt');
    expect(rowan.descriptionSoFar).toBe('Steers the vessel safely past the reef.');
    expect(rowan.descriptionSource).toBe('ai');

    // Chapter 2 speaker attribution targeting B resolves to canonical A
    const ch2Q1 = afterCh2.quotations.find((q) => q.quoteId === 'ch2-q1')!;
    expect(ch2Q1.characterId).toBe('char-rowan');
    expect(ch2Q1.speaker).toBe('Captain Rowan');
    expect(ch2Q1.source).toBe('ai');

    // Chapter 2 addressee targeting B resolves to canonical A
    const ch2Q2 = afterCh2.quotations.find((q) => q.quoteId === 'ch2-q2')!;
    expect(ch2Q2.characterId).toBe('char-clara');
    expect(ch2Q2.addresseeCharacterId).toBe('char-rowan');
    expect(ch2Q2.addressee).toBe('Captain Rowan');

    // Derived talks-to relation uses canonical char-rowan
    const rowanToClara = (afterCh2.relations ?? []).find(
      (r) =>
        r.kind === 'talks-to' &&
        r.sourceCharacterId === 'char-rowan' &&
        r.targetCharacterId === 'char-clara',
    );
    expect(rowanToClara?.count).toBe(2);
    expect(rowanToClara?.source).toBe('ai');
  });

  it('preserves transitive merges and full aiMergedFrom lineage across three chapters', () => {
    const ruleResult = {
      characters: [
        {
          id: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: ['Rowan'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: 100,
          mentionCount: 4,
        },
        {
          id: 'char-mariner',
          mainName: 'The Mariner',
          aliases: [],
          firstAppearanceOffset: 20,
          lastAppearanceOffset: 120,
          mentionCount: 2,
        },
        {
          id: 'char-pilot',
          mainName: 'Harbor Pilot',
          aliases: ['Pilot'],
          firstAppearanceOffset: 40,
          lastAppearanceOffset: 160,
          mentionCount: 3,
        },
      ],
      quotations: [
        { quoteId: 'ch3-q1', speaker: null, characterId: null },
        { quoteId: 'ch3-q2', speaker: null, characterId: null },
      ],
    };

    const quotations = [
      { id: 'ch3-q1', text: 'Drop the anchor.', spans: [{ start: 10, end: 26 }] },
      { id: 'ch3-q2', text: 'Sound the bell.', spans: [{ start: 40, end: 55 }] },
    ];

    // Chapter 1: merge char-mariner (B) into char-rowan (A)
    const ch1Ai = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          mergeWithCharacterId: 'char-rowan',
        },
      ],
    });

    // Chapter 2: merge char-mariner (B, already merged into A) into char-pilot (C)
    const ch2Ai = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          mergeWithCharacterId: 'char-pilot',
        },
      ],
    });

    // Chapter 3: reference both char-mariner (B) and char-rowan (A)
    const ch3Ai = makeAiResponse({
      speakerSuggestions: [
        {
          quoteId: 'ch3-q1',
          speaker: 'The Mariner',
          characterId: 'char-mariner',
          confidence: 'medium',
        },
        {
          quoteId: 'ch3-q2',
          speaker: 'Captain Rowan',
          characterId: 'char-rowan',
          confidence: 'medium',
        },
      ],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          aliases: ['Sea Guide'],
          descriptionSoFar: 'Guides ships through the outer harbor channel.',
        },
      ],
    });

    const afterCh1 = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    const afterCh2 = mergeAiAnalysisWithRules(afterCh1, ch2Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    const afterCh3 = mergeAiAnalysisWithRules(afterCh2, ch3Ai, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });

    // Only Harbor Pilot (C) survives, carrying both char-rowan and char-mariner in aiMergedFrom
    expect(afterCh3.characters).toHaveLength(1);
    const pilot = afterCh3.characters[0]!;
    expect(pilot.id).toBe('char-pilot');
    expect(pilot.aiMergedFrom).toEqual(expect.arrayContaining(['char-rowan', 'char-mariner']));
    expect(pilot.aiMergedFrom).toHaveLength(2);
    expect(pilot.aliases).toContain('Captain Rowan');
    expect(pilot.aliases).toContain('The Mariner');
    expect(pilot.aliases).toContain('Sea Guide');
    expect(pilot.descriptionSoFar).toBe('Guides ships through the outer harbor channel.');
    expect(pilot.mentionCount).toBe(9);

    // Chapter 3 quotes referencing B and A both resolve to canonical C
    const q1 = afterCh3.quotations.find((q) => q.quoteId === 'ch3-q1')!;
    const q2 = afterCh3.quotations.find((q) => q.quoteId === 'ch3-q2')!;
    expect(q1.characterId).toBe('char-pilot');
    expect(q1.speaker).toBe('Harbor Pilot');
    expect(q2.characterId).toBe('char-pilot');
    expect(q2.speaker).toBe('Harbor Pilot');

    // Also verify reverse direction: Chapter 2 merges C into B (which resolves to A)
    const ch2ReverseAi = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-pilot',
          mainName: 'Harbor Pilot',
          mergeWithCharacterId: 'char-mariner',
        },
      ],
    });
    const afterCh2Reverse = mergeAiAnalysisWithRules(afterCh1, ch2ReverseAi, {
      prefixText,
      quotations,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    expect(afterCh2Reverse.characters).toHaveLength(1);
    expect(afterCh2Reverse.characters[0]!.id).toBe('char-rowan');
    expect(afterCh2Reverse.characters[0]!.aiMergedFrom).toEqual(
      expect.arrayContaining(['char-mariner', 'char-pilot']),
    );
  });

  it('honors undoneMergeIds across chapters and guards against corrupted aiMergedFrom links', () => {
    const ruleResult = {
      characters: [
        {
          id: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: ['Rowan'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: 100,
          mentionCount: 4,
        },
        {
          id: 'char-mariner',
          mainName: 'The Mariner',
          aliases: [],
          firstAppearanceOffset: 20,
          lastAppearanceOffset: 120,
          mentionCount: 2,
        },
        {
          id: 'char-pilot',
          mainName: 'Harbor Pilot',
          aliases: [],
          firstAppearanceOffset: 40,
          lastAppearanceOffset: 140,
          mentionCount: 3,
        },
      ],
      quotations: [{ quoteId: 'q1', speaker: null, characterId: null }],
    };

    const ch1Ai = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          mergeWithCharacterId: 'char-rowan',
        },
      ],
    });

    const ch2Ai = makeAiResponse({
      speakerSuggestions: [
        {
          quoteId: 'q1',
          speaker: 'The Mariner',
          characterId: 'char-mariner',
          confidence: 'medium',
        },
      ],
      characterSuggestions: [
        {
          characterId: 'char-pilot',
          mainName: 'Harbor Pilot',
          mergeWithCharacterId: 'char-mariner',
        },
      ],
    });

    // When undoneMergeIds includes char-mariner, neither Ch1 nor Ch2 merges involving it apply
    const undoneMariner: AiBookCorrections = {
      ...EMPTY_AI_BOOK_CORRECTIONS,
      undoneMergeIds: ['char-mariner'],
    };
    const afterCh1Undone = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      corrections: undoneMariner,
    });
    const afterCh2Undone = mergeAiAnalysisWithRules(afterCh1Undone, ch2Ai, {
      prefixText,
      corrections: undoneMariner,
    });
    expect(afterCh2Undone.characters.map((c) => c.id)).toEqual([
      'char-rowan',
      'char-mariner',
      'char-pilot',
    ]);
    expect(afterCh2Undone.quotations[0]!.characterId).toBe('char-mariner');

    // Even when prior aiMergedFrom is already present on char-rowan, undoneMergeIds containing
    // either the raw merged ID or the canonical target ID blocks seeding and transitive merges
    const afterCh1Merged = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      corrections: EMPTY_AI_BOOK_CORRECTIONS,
    });
    const blockedByCanonical = mergeAiAnalysisWithRules(afterCh1Merged, ch2Ai, {
      prefixText,
      corrections: { ...EMPTY_AI_BOOK_CORRECTIONS, undoneMergeIds: ['char-rowan'] },
    });
    expect(blockedByCanonical.characters.map((c) => c.id)).toEqual(['char-rowan', 'char-pilot']);
    expect(blockedByCanonical.quotations[0]!.characterId).toBeNull();

    // Corrupted aiMergedFrom (self-loop, duplicates, active character ID, overlapping merged ID)
    // must not create cycles or merge unrelated active characters
    const corruptedRuleResult = {
      characters: [
        {
          id: 'char-rowan',
          mainName: 'Captain Rowan',
          aliases: ['Rowan'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: 100,
          mentionCount: 4,
          aiMergedFrom: ['char-rowan', 'char-mariner', 'char-mariner', 'char-pilot'],
        },
        {
          id: 'char-pilot',
          mainName: 'Harbor Pilot',
          aliases: [],
          firstAppearanceOffset: 40,
          lastAppearanceOffset: 140,
          mentionCount: 3,
          aiMergedFrom: ['char-mariner', 'char-rowan'],
        },
      ],
      quotations: [{ quoteId: 'q1', speaker: null, characterId: null }],
    };
    const corruptedRes = mergeAiAnalysisWithRules(
      corruptedRuleResult,
      makeAiResponse({
        speakerSuggestions: [
          {
            quoteId: 'q1',
            speaker: 'The Mariner',
            characterId: 'char-mariner',
            confidence: 'medium',
          },
        ],
        characterSuggestions: [],
      }),
      { prefixText, corrections: EMPTY_AI_BOOK_CORRECTIONS },
    );
    expect(corruptedRes.characters.map((c) => c.id)).toEqual(['char-rowan', 'char-pilot']);
    expect(corruptedRes.characters[0]!.aiMergedFrom).not.toContain('char-rowan');
    expect(corruptedRes.quotations[0]!.characterId).toBe('char-rowan');
  });
});

describe('AI-scoped relation corrections', () => {
  const prefixText =
    'Clara Vance and Captain Rowan stood beside the pier while Julian Novak watched the harbor.';

  const makeCharacters = () => [
    {
      id: 'char-clara',
      mainName: 'Clara Vance',
      aliases: ['Clara'],
      firstAppearanceOffset: 0,
      lastAppearanceOffset: 100,
      mentionCount: 4,
    },
    {
      id: 'char-rowan',
      mainName: 'Captain Rowan',
      aliases: ['Rowan'],
      firstAppearanceOffset: 20,
      lastAppearanceOffset: 100,
      mentionCount: 4,
    },
    {
      id: 'char-julian',
      mainName: 'Julian Novak',
      aliases: ['Julian'],
      firstAppearanceOffset: 40,
      lastAppearanceOffset: 100,
      mentionCount: 2,
    },
  ];

  it('applies remove and edit corrections only to AI-sourced relations while preserving rule-based kinship relations for the same pair', () => {
    const ruleResult = {
      characters: makeCharacters(),
      quotations: [
        {
          quoteId: 'q1',
          speaker: 'Clara Vance',
          characterId: 'char-clara',
          confidence: 'high' as const,
        },
        {
          quoteId: 'q2',
          speaker: null,
          characterId: null,
        },
      ],
      relations: [
        {
          sourceCharacterId: 'char-clara',
          targetCharacterId: 'char-rowan',
          kind: 'explicit' as const,
          label: 'sister of',
          count: 1,
          evidenceOffset: 5,
          source: 'rules' as const,
        },
        {
          sourceCharacterId: 'char-rowan',
          targetCharacterId: 'char-clara',
          kind: 'explicit' as const,
          label: 'brother of',
          count: 1,
          evidenceOffset: 5,
        },
      ],
    };

    const quotations = [
      { id: 'q1', text: 'Check the lantern.', spans: [{ start: 10, end: 28 }] },
      { id: 'q2', text: 'The fog is lifting.', spans: [{ start: 35, end: 54 }] },
    ];

    const aiResponse = makeAiResponse({
      speakerSuggestions: [
        {
          quoteId: 'q2',
          speaker: 'Captain Rowan',
          characterId: 'char-rowan',
          confidence: 'medium',
          addressee: 'Clara Vance',
          addresseeCharacterId: 'char-clara',
          addresseeConfidence: 'medium',
        },
      ],
      characterSuggestions: [],
    });

    const pairKey = buildAiRelationCorrectionKey('char-clara', 'char-rowan');

    // Remove correction drops AI talks-to links but keeps rule-based kinship links intact
    const removed = mergeAiAnalysisWithRules(ruleResult, aiResponse, {
      prefixText,
      quotations,
      corrections: {
        ...EMPTY_AI_BOOK_CORRECTIONS,
        relations: { [pairKey]: { action: 'remove' } },
      },
    });

    const removedRels = removed.relations ?? [];
    expect(removedRels.some((r) => r.kind === 'talks-to')).toBe(false);
    expect(removedRels.some((r) => r.source === 'ai')).toBe(false);
    expect(
      removedRels.find(
        (r) =>
          r.sourceCharacterId === 'char-clara' &&
          r.targetCharacterId === 'char-rowan' &&
          r.kind === 'explicit',
      ),
    ).toMatchObject({ label: 'sister of', source: 'rules' });
    expect(
      removedRels.find(
        (r) =>
          r.sourceCharacterId === 'char-rowan' &&
          r.targetCharacterId === 'char-clara' &&
          r.kind === 'explicit',
      ),
    ).toMatchObject({ label: 'brother of', source: 'rules' });

    // Edit correction rewrites only the AI talks-to links to source: 'user' and leaves rule kinship unchanged
    const edited = mergeAiAnalysisWithRules(ruleResult, aiResponse, {
      prefixText,
      quotations,
      corrections: {
        ...EMPTY_AI_BOOK_CORRECTIONS,
        relations: { [pairKey]: { action: 'edit', label: '  co-captains with  ' } },
      },
    });

    const editedRels = edited.relations ?? [];
    const editedTalks = editedRels.filter((r) => r.kind === 'talks-to');
    expect(editedTalks).toHaveLength(2);
    for (const rel of editedTalks) {
      expect(rel.label).toBe('co-captains with');
      expect(rel.source).toBe('user');
    }
    expect(
      editedRels.find(
        (r) =>
          r.sourceCharacterId === 'char-clara' &&
          r.targetCharacterId === 'char-rowan' &&
          r.kind === 'explicit',
      ),
    ).toMatchObject({ label: 'sister of', source: 'rules' });
    expect(
      editedRels.find(
        (r) =>
          r.sourceCharacterId === 'char-rowan' &&
          r.targetCharacterId === 'char-clara' &&
          r.kind === 'explicit',
      ),
    ).toMatchObject({ label: 'brother of', source: 'rules' });
  });

  it('allows removing an AI-remapped rule relation while preserving unremapped rule relations for the same pair', () => {
    const ruleResult = {
      characters: [
        ...makeCharacters(),
        {
          id: 'char-mariner',
          mainName: 'The Mariner',
          aliases: [],
          firstAppearanceOffset: 30,
          lastAppearanceOffset: 90,
          mentionCount: 2,
        },
      ],
      quotations: [],
      relations: [
        // Unremapped rule kinship relation between Clara and Rowan -> stays source: 'rules'
        {
          sourceCharacterId: 'char-clara',
          targetCharacterId: 'char-rowan',
          kind: 'explicit' as const,
          label: 'sister of',
          count: 1,
          evidenceOffset: 5,
          source: 'rules' as const,
        },
        // Rule relation on The Mariner that will be remapped to Captain Rowan by AI -> tagged source: 'ai'
        {
          sourceCharacterId: 'char-mariner',
          targetCharacterId: 'char-clara',
          kind: 'appears-with' as const,
          label: 'appears with',
          count: 1,
          evidenceOffset: 30,
          source: 'rules' as const,
        },
      ],
    };

    const aiMerge = makeAiResponse({
      speakerSuggestions: [],
      characterSuggestions: [
        {
          characterId: 'char-mariner',
          mainName: 'The Mariner',
          mergeWithCharacterId: 'char-rowan',
        },
      ],
    });

    const pairKey = buildAiRelationCorrectionKey('char-clara', 'char-rowan');

    const removed = mergeAiAnalysisWithRules(ruleResult, aiMerge, {
      prefixText,
      quotations: [],
      corrections: {
        ...EMPTY_AI_BOOK_CORRECTIONS,
        relations: { [pairKey]: { action: 'remove' } },
      },
    });

    const rels = removed.relations ?? [];
    // Remapped relation (tagged source: 'ai') is removed
    expect(rels.some((r) => r.kind === 'appears-with')).toBe(false);
    // Unremapped rule kinship relation survives
    expect(
      rels.find(
        (r) =>
          r.sourceCharacterId === 'char-clara' &&
          r.targetCharacterId === 'char-rowan' &&
          r.kind === 'explicit',
      ),
    ).toMatchObject({ label: 'sister of', source: 'rules' });
  });

  it('preserves rule relations and deduplicates edited relations across sequential multi-chapter merges', () => {
    const ruleResult = {
      characters: makeCharacters(),
      quotations: [
        { quoteId: 'ch1-q1', speaker: null, characterId: null },
        { quoteId: 'ch2-q1', speaker: null, characterId: null },
      ],
      relations: [
        {
          sourceCharacterId: 'char-clara',
          targetCharacterId: 'char-rowan',
          kind: 'explicit' as const,
          label: 'sister of',
          count: 1,
          evidenceOffset: 5,
          source: 'rules' as const,
        },
      ],
    };

    const quotations = [
      { id: 'ch1-q1', text: 'Watch the harbor.', spans: [{ start: 20, end: 37 }] },
      { id: 'ch2-q1', text: 'Set the sails.', spans: [{ start: 120, end: 134 }] },
    ];

    const ch1Ai = makeAiResponse({
      speakerSuggestions: [
        {
          quoteId: 'ch1-q1',
          speaker: 'Clara Vance',
          characterId: 'char-clara',
          confidence: 'medium',
          addressee: 'Captain Rowan',
          addresseeCharacterId: 'char-rowan',
          addresseeConfidence: 'medium',
        },
      ],
      characterSuggestions: [],
    });

    const ch2Ai = makeAiResponse({
      speakerSuggestions: [
        {
          quoteId: 'ch2-q1',
          speaker: 'Clara Vance',
          characterId: 'char-clara',
          confidence: 'medium',
          addressee: 'Captain Rowan',
          addresseeCharacterId: 'char-rowan',
          addresseeConfidence: 'medium',
        },
      ],
      characterSuggestions: [],
    });

    const pairKey = buildAiRelationCorrectionKey('char-clara', 'char-rowan');

    // Sequential merges under 'remove': rule kinship survives both passes, AI links filtered in both
    const removeCorrections: AiBookCorrections = {
      ...EMPTY_AI_BOOK_CORRECTIONS,
      relations: { [pairKey]: { action: 'remove' } },
    };
    const afterCh1Remove = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      quotations,
      corrections: removeCorrections,
    });
    const afterCh2Remove = mergeAiAnalysisWithRules(afterCh1Remove, ch2Ai, {
      prefixText,
      quotations,
      corrections: removeCorrections,
    });

    expect(afterCh2Remove.relations).toEqual([
      {
        sourceCharacterId: 'char-clara',
        targetCharacterId: 'char-rowan',
        kind: 'explicit',
        label: 'sister of',
        count: 1,
        evidenceOffset: 5,
        source: 'rules',
      },
    ]);

    // Sequential merges under 'edit': user-edited links are deduplicated with combined count and min evidenceOffset
    const editCorrections: AiBookCorrections = {
      ...EMPTY_AI_BOOK_CORRECTIONS,
      relations: { [pairKey]: { action: 'edit', label: 'allies with' } },
    };
    const afterCh1Edit = mergeAiAnalysisWithRules(ruleResult, ch1Ai, {
      prefixText,
      quotations,
      corrections: editCorrections,
    });
    const afterCh2Edit = mergeAiAnalysisWithRules(afterCh1Edit, ch2Ai, {
      prefixText,
      quotations,
      corrections: editCorrections,
    });

    const editRels = afterCh2Edit.relations ?? [];
    // Rule kinship relation is still untouched
    expect(
      editRels.find(
        (r) =>
          r.sourceCharacterId === 'char-clara' &&
          r.targetCharacterId === 'char-rowan' &&
          r.kind === 'explicit',
      ),
    ).toMatchObject({ label: 'sister of', source: 'rules', count: 1, evidenceOffset: 5 });

    // Exactly one directed edited link per direction (no duplicates across chapters)
    const claraToRowanEdited = editRels.filter(
      (r) =>
        r.sourceCharacterId === 'char-clara' &&
        r.targetCharacterId === 'char-rowan' &&
        r.kind === 'talks-to',
    );
    expect(claraToRowanEdited).toHaveLength(1);
    expect(claraToRowanEdited[0]).toMatchObject({
      label: 'allies with',
      source: 'user',
      count: 2,
      evidenceOffset: 20,
    });

    const rowanToClaraEdited = editRels.filter(
      (r) =>
        r.sourceCharacterId === 'char-rowan' &&
        r.targetCharacterId === 'char-clara' &&
        r.kind === 'talks-to',
    );
    expect(rowanToClaraEdited).toHaveLength(1);
    expect(rowanToClaraEdited[0]).toMatchObject({
      label: 'allies with',
      source: 'user',
      count: 2,
      evidenceOffset: 20,
    });
  });
});
