import { describe, expect, it } from 'vitest';
import { EMPTY_AI_BOOK_CORRECTIONS } from '../ai/corrections-types';
import { mergeAiAnalysisWithRules } from '../ai/story-refinement';
import { createStoryAnalysisRunner } from './analysis-runner';
import {
  analyzeStory,
  analyzeStoryWithQuotations,
  buildStoryTimeline,
  splitPrefixIntoChapters,
} from './index';
import {
  buildWhosWhoCharacters,
  buildWhosWhoFamilyTree,
  computeCharacterImportance,
  computeSectionPrefixStarts,
  findCharacterBySelectedName,
  mapPrefixOffsetToLocation,
  normalizeNameQuery,
  sortWhosWhoCharacters,
  type WhosWhoCharacter,
} from './whos-who';

describe("Who's who analysis helpers", () => {
  it('maps prefix offsets back to section index, section character offset, and section title', () => {
    const ch1 = 'a'.repeat(50);
    const ch2 = 'b'.repeat(68);
    const prefixSections = [ch1, ch2];
    const bookSections = [
      { index: 0, id: 'ch1', title: 'Chapter 1: The Old Sea-dog' },
      { index: 1, id: 'ch2', title: 'Chapter 2: Black Dog Appears' },
    ];

    expect(mapPrefixOffsetToLocation(prefixSections, bookSections, 12)).toEqual({
      sectionIndex: 0,
      characterOffset: 12,
      sectionTitle: 'Chapter 1: The Old Sea-dog',
    });

    expect(mapPrefixOffsetToLocation(prefixSections, bookSections, 70)).toEqual({
      sectionIndex: 1,
      characterOffset: 19,
      sectionTitle: 'Chapter 2: Black Dog Appears',
    });

    // Offset at the end of section 0 maps to section 0 end
    expect(mapPrefixOffsetToLocation(prefixSections, bookSections, 50)).toEqual({
      sectionIndex: 0,
      characterOffset: 50,
      sectionTitle: 'Chapter 1: The Old Sea-dog',
    });
  });

  it('builds Who’s who characters with main name, aliases, and first/last appearance locations', () => {
    const ch1 =
      'Jim Hawkins watched Billy Bones pace the inn. "Bring rum," said Billy Bones. ' +
      'Jim nodded quietly while Captain Bones sang his sea song. Dr. Livesey arrived at dusk.';
    const ch2 =
      'Later, Dr. Livesey spoke with Squire Trelawney. John Silver joined Jim Hawkins at the dock. ' +
      '"Welcome aboard," said John Silver to Jim. Silver smiled warmly.';

    const combined = `${ch1}\n${ch2}`;
    const prefixSections = [ch1, ch2];
    const bookSections = [
      { index: 0, id: 'ch1', title: 'Chapter 1: At the Benbow Inn' },
      { index: 1, id: 'ch2', title: 'Chapter 2: At the Bristol Docks' },
    ];

    const result = analyzeStory({ text: combined });
    const characters = buildWhosWhoCharacters(result, prefixSections, bookSections);

    expect(characters.length).toBeGreaterThanOrEqual(3);

    const jim = characters.find((c) => c.mainName.includes('Jim'));
    expect(jim).toBeDefined();
    expect(jim?.firstAppearance.sectionIndex).toBe(0);
    expect(jim?.firstAppearance.sectionTitle).toBe('Chapter 1: At the Benbow Inn');
    expect(jim?.lastAppearance.sectionIndex).toBe(1);
    expect(jim?.lastAppearance.sectionTitle).toBe('Chapter 2: At the Bristol Docks');

    const silver = characters.find((c) => c.mainName.includes('Silver'));
    expect(silver).toBeDefined();
    expect(silver?.firstAppearance.sectionIndex).toBe(1);
    expect(silver?.lastAppearance.sectionIndex).toBe(1);
  });

  it('maps curated character relations with resolved passage locations in buildWhosWhoCharacters', () => {
    const ch1 = [
      'Jim Hawkins and Dr. Livesey arrived early at the Benbow Inn.',
      'Jim Hawkins watched his friend Dr. Livesey enter the Benbow Inn.',
      '"Bring rum, Jim," said Billy Bones.',
      '"Right away, Billy Bones," replied Jim Hawkins while Dr. Livesey watched.',
    ].join('\n');
    const ch2 = [
      'At the dock, Squire Trelawney greeted Long John Silver and Jim Hawkins.',
      '"Welcome aboard, Jim Hawkins," said Long John Silver.',
      'Squire Trelawney smiled at Long John Silver.',
    ].join('\n');

    const combined = `${ch1}\n${ch2}`;
    const prefixSections = [ch1, ch2];
    const bookSections = [
      { index: 0, id: 'ch1', title: 'Chapter 1: At the Benbow Inn' },
      { index: 1, id: 'ch2', title: 'Chapter 2: At the Bristol Docks' },
    ];

    const result = analyzeStory({ text: combined });
    const characters = buildWhosWhoCharacters(result, prefixSections, bookSections);

    const jim = characters.find((c) => c.mainName.includes('Jim'));
    expect(jim).toBeDefined();
    expect(jim?.relations?.length).toBeGreaterThan(0);

    const liveseyRel = jim?.relations?.find(
      (r) => r.kind === 'explicit' && r.targetName.includes('Livesey'),
    );
    expect(liveseyRel).toBeDefined();
    expect(liveseyRel?.passage.sectionIndex).toBe(0);
    expect(liveseyRel?.passage.sectionTitle).toBe('Chapter 1: At the Benbow Inn');

    const talksRel = jim?.relations?.find((r) => r.kind === 'talks-to');
    expect(talksRel).toBeDefined();
    expect(talksRel?.passage.sectionTitle).toBeTruthy();
  });

  it('matches selected character names and aliases while ignoring full sentences', () => {
    const characters = [
      {
        id: 'char-1',
        mainName: 'Jim Hawkins',
        aliases: ['Jim', 'Master Hawkins'],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 100,
        mentionCount: 5,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 1, characterOffset: 40, sectionTitle: 'Chapter 2' },
      },
      {
        id: 'char-2',
        mainName: 'Long John Silver',
        aliases: ['Silver', 'John Silver'],
        firstAppearanceOffset: 70,
        lastAppearanceOffset: 140,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 1, characterOffset: 10, sectionTitle: 'Chapter 2' },
        lastAppearance: { sectionIndex: 1, characterOffset: 80, sectionTitle: 'Chapter 2' },
      },
    ];

    expect(normalizeNameQuery('  “Jim Hawkins,” ')).toBe('jim hawkins');
    expect(normalizeNameQuery("Silver's")).toBe('silver');

    expect(findCharacterBySelectedName(characters, 'Jim Hawkins')?.id).toBe('char-1');
    expect(findCharacterBySelectedName(characters, 'Master Hawkins,')?.id).toBe('char-1');
    expect(findCharacterBySelectedName(characters, "Silver's")?.id).toBe('char-2');
    expect(findCharacterBySelectedName(characters, 'Hawkins')?.id).toBe('char-1');

    // Full sentences must NOT match a character so normal passage highlights are unaffected
    expect(
      findCharacterBySelectedName(characters, 'Jim Hawkins watched the ship sail into Bristol harbor.'),
    ).toBeNull();
    expect(findCharacterBySelectedName(characters, '   ')).toBeNull();
  });

  it('runs story analysis via the idle fallback runner when Worker is unavailable', async () => {
    const runner = createStoryAnalysisRunner();
    try {
      const result = await runner.analyze(
        'Jim Hawkins met Billy Bones at the inn. Billy Bones asked Jim Hawkins for a glass of rum.',
      );
      expect(result.characters.length).toBeGreaterThanOrEqual(2);
      expect(result.characters.some((c) => c.mainName.includes('Jim'))).toBe(true);
    } finally {
      runner.destroy();
    }
  });

  it('clamps oversized section titles in resolved appearance locations without splitting surrogate pairs', () => {
    const hugeTitle = `Chapter 1: ${'A'.repeat(4096)}`;
    const surrogateTitle = `${'B'.repeat(255)}😀trailing`;
    const prefixSections = ['Jim Hawkins walked into the inn.', 'Billy Bones greeted Jim Hawkins.'];
    const bookSections = [
      { index: 0, id: 'ch1', title: `   ${hugeTitle}   ` },
      { index: 1, id: 'ch2', title: surrogateTitle },
    ];

    const loc0 = mapPrefixOffsetToLocation(prefixSections, bookSections, 5);
    expect(loc0.sectionTitle.length).toBeLessThanOrEqual(256);
    expect(loc0.sectionTitle).toBe(hugeTitle.slice(0, 256));

    const loc1 = mapPrefixOffsetToLocation(prefixSections, bookSections, prefixSections[0]!.length + 5);
    expect(loc1.sectionTitle.length).toBe(255);
    expect(loc1.sectionTitle).toBe('B'.repeat(255));

    const result = analyzeStory({ text: prefixSections.join('\n') });
    const characters = buildWhosWhoCharacters(result, prefixSections, bookSections);
    expect(characters.length).toBeGreaterThan(0);
    for (const character of characters) {
      expect(character.firstAppearance.sectionTitle.length).toBeLessThanOrEqual(256);
      expect(character.lastAppearance.sectionTitle.length).toBeLessThanOrEqual(256);
      for (const rel of character.relations ?? []) {
        expect(rel.passage.sectionTitle.length).toBeLessThanOrEqual(256);
      }
    }
  });

  it('ranks characters by importance so far (speaking lines, mentions, relations) and supports sorting by first appearance', () => {
    const minorEarly: WhosWhoCharacter = {
      id: 'char-minor',
      mainName: 'Orson Fenwick',
      aliases: [],
      firstAppearanceOffset: 10,
      lastAppearanceOffset: 30,
      mentionCount: 1,
      speakingLineCount: 0,
      totalRelationCount: 0,
      firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'CHAPTER I.' },
      lastAppearance: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'CHAPTER I.' },
    };
    const leadLater: WhosWhoCharacter = {
      id: 'char-lead',
      mainName: 'Maren Halstead',
      aliases: ['Maren'],
      firstAppearanceOffset: 180,
      lastAppearanceOffset: 900,
      mentionCount: 12,
      speakingLineCount: 5,
      totalRelationCount: 3,
      firstAppearance: { sectionIndex: 0, characterOffset: 180, sectionTitle: 'CHAPTER I.' },
      lastAppearance: { sectionIndex: 0, characterOffset: 900, sectionTitle: 'CHAPTER II.' },
    };
    const activeMid: WhosWhoCharacter = {
      id: 'char-mid',
      mainName: 'Corbin Vane',
      aliases: [],
      firstAppearanceOffset: 90,
      lastAppearanceOffset: 600,
      mentionCount: 6,
      speakingLineCount: 2,
      totalRelationCount: 1,
      firstAppearance: { sectionIndex: 0, characterOffset: 90, sectionTitle: 'CHAPTER I.' },
      lastAppearance: { sectionIndex: 0, characterOffset: 600, sectionTitle: 'CHAPTER II.' },
    };

    expect(computeCharacterImportance(leadLater)).toBeGreaterThan(computeCharacterImportance(activeMid));
    expect(computeCharacterImportance(activeMid)).toBeGreaterThan(computeCharacterImportance(minorEarly));

    const byImportance = sortWhosWhoCharacters([minorEarly, leadLater, activeMid], 'importance');
    expect(byImportance.map((c) => c.id)).toEqual(['char-lead', 'char-mid', 'char-minor']);

    const byFirstAppearance = sortWhosWhoCharacters([leadLater, activeMid, minorEarly], 'first-appearance');
    expect(byFirstAppearance.map((c) => c.id)).toEqual(['char-minor', 'char-mid', 'char-lead']);
  });

  it('synthesizes deterministic offline descriptionSoFar with descriptionSource "rules" strictly from prefix facts', () => {
    const ch1 = [
      'Jim Hawkins watched Billy Bones enter the Admiral Benbow inn.',
      'Jim Hawkins greeted his friend Dr. Livesey near the hearth.',
      '"Bring rum, Hawkins," said Billy Bones.',
      '"Right away, Billy Bones," replied Jim Hawkins while Dr. Livesey listened.',
    ].join('\n');
    const ch2 = [
      'Weeks later, Long John Silver betrayed Jim Hawkins on Treasure Island.',
      '"You will never leave the island, Hawkins," shouted Long John Silver.',
    ].join('\n');

    const prefixResult = analyzeStory({ text: ch1 });
    expect(prefixResult.characters.length).toBeGreaterThanOrEqual(3);

    for (const ch of prefixResult.characters) {
      expect(ch.descriptionSoFar).toBeTruthy();
      expect(ch.descriptionSource).toBe('rules');
      // Zero spoilers from unread Chapter 2
      expect(ch.descriptionSoFar).not.toContain('Silver');
      expect(ch.descriptionSoFar).not.toContain('Treasure Island');
    }

    const prefixCharacters = buildWhosWhoCharacters(
      prefixResult,
      [ch1],
      [{ index: 0, title: 'Chapter 1' }],
    );
    const jim = prefixCharacters.find((c) => c.mainName.includes('Jim'));
    expect(jim?.descriptionSource).toBe('rules');
    expect(jim?.descriptionSoFar).toMatch(/Mentioned \d+ times/);
    expect(jim?.descriptionSoFar).toMatch(/speaks \d+ line/);

    // Determinism & no-spoiler prefix invariance: re-running on the same prefix yields identical summary
    const prefixResultRepeat = analyzeStory({ text: ch1 });
    expect(prefixResultRepeat.characters.map((c) => c.descriptionSoFar)).toEqual(
      prefixResult.characters.map((c) => c.descriptionSoFar),
    );

    // Analyzing ch1 + ch2 adds Silver only after ch2 is read
    const fullResult = analyzeStory({ text: `${ch1}\n${ch2}` });
    const silver = fullResult.characters.find((c) => c.mainName.includes('Silver'));
    expect(silver?.descriptionSoFar).toBeTruthy();
    expect(silver?.descriptionSource).toBe('rules');
  });

  it('preserves AI-generated and user-edited descriptions over the offline rules baseline', () => {
    const text = [
      'Jim Hawkins watched Billy Bones enter the Admiral Benbow inn.',
      '"Bring rum, Hawkins," said Billy Bones.',
      '"Right away," replied Jim Hawkins.',
    ].join('\n');

    const ruleResult = analyzeStory({ text });
    const jimRule = ruleResult.characters.find((c) => c.mainName.includes('Jim'))!;
    const bonesRule = ruleResult.characters.find((c) => c.mainName.includes('Bones'))!;
    expect(jimRule.descriptionSource).toBe('rules');
    expect(bonesRule.descriptionSource).toBe('rules');

    const mergedAi = mergeAiAnalysisWithRules(
      ruleResult,
      {
        provider: 'fixture',
        model: 'test-model',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [
          {
            characterId: jimRule.id,
            mainName: jimRule.mainName,
            descriptionSoFar: 'Helps run the Admiral Benbow inn and watches Billy Bones.',
          },
        ],
      },
      { prefixText: text },
    );

    const jimAi = mergedAi.characters.find((c) => c.id === jimRule.id)!;
    const bonesAi = mergedAi.characters.find((c) => c.id === bonesRule.id)!;
    expect(jimAi.descriptionSource).toBe('ai');
    expect(jimAi.descriptionSoFar).toBe('Helps run the Admiral Benbow inn and watches Billy Bones.');
    // Characters without an AI suggestion retain their offline rule summary
    expect(bonesAi.descriptionSource).toBe('rules');
    expect(bonesAi.descriptionSoFar).toBe(bonesRule.descriptionSoFar);

    const mergedUser = mergeAiAnalysisWithRules(
      ruleResult,
      {
        provider: 'fixture',
        model: 'test-model',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [
          {
            characterId: jimRule.id,
            mainName: jimRule.mainName,
            descriptionSoFar: 'Helps run the Admiral Benbow inn and watches Billy Bones.',
          },
        ],
      },
      {
        prefixText: text,
        corrections: {
          ...EMPTY_AI_BOOK_CORRECTIONS,
          descriptions: {
            [jimRule.id]: { action: 'edit', text: 'The young narrator at the Admiral Benbow inn.' },
          },
        },
      },
    );

    const jimUser = mergedUser.characters.find((c) => c.id === jimRule.id)!;
    expect(jimUser.descriptionSource).toBe('user');
    expect(jimUser.descriptionSoFar).toBe('The young narrator at the Admiral Benbow inn.');
  });

  it('produces identical characters, family tree, and timeline when reusing precomputed chapterSpans, sectionPrefixStarts, and extractedQuotations', () => {
    const ch1 = [
      'Jim Hawkins watched Billy Bones pace the inn.',
      'Jim Hawkins greeted his mother Sarah Hawkins by the hearth.',
      '"Bring rum, Jim," said Billy Bones.',
      '"Right away," replied Jim Hawkins while Dr. Livesey arrived.',
    ].join('\n');
    const ch2 = [
      'Later, Dr. Livesey met Squire Trelawney at the harbor.',
      '"Welcome aboard, Jim Hawkins," said Long John Silver.',
      'Squire Trelawney departed with Jim Hawkins at dawn.',
    ].join('\n');

    const prefixSections = [ch1, ch2];
    const bookSections = [
      { index: 0, id: 'ch1', title: 'Chapter 1: At the Benbow Inn' },
      { index: 1, id: 'ch2', title: 'Chapter 2: At the Bristol Docks' },
    ];
    const matterOptions = { authors: ['Robert Louis Stevenson'], bookTitle: 'Treasure Island' };
    const combined = prefixSections.join('\n');

    const { result, extractedQuotations } = analyzeStoryWithQuotations({
      text: combined,
      ...matterOptions,
    });
    const chapterSpans = splitPrefixIntoChapters(prefixSections, bookSections, matterOptions);
    const sectionPrefixStarts = computeSectionPrefixStarts(prefixSections);
    const precomputed = { chapterSpans, sectionPrefixStarts };

    const charsDefault = buildWhosWhoCharacters(result, prefixSections, bookSections, matterOptions);
    const charsPrecomputed = buildWhosWhoCharacters(
      result,
      prefixSections,
      bookSections,
      matterOptions,
      precomputed,
    );
    expect(charsPrecomputed).toEqual(charsDefault);

    const familyDefault = buildWhosWhoFamilyTree(result, prefixSections, bookSections, matterOptions);
    const familyPrecomputed = buildWhosWhoFamilyTree(
      result,
      prefixSections,
      bookSections,
      matterOptions,
      precomputed,
    );
    expect(familyPrecomputed).toEqual(familyDefault);

    const timelineDefault = buildStoryTimeline({
      prefixSections,
      sectionInfos: bookSections,
      analysisResult: result,
      ...matterOptions,
    });
    const timelinePrecomputed = buildStoryTimeline({
      prefixSections,
      sectionInfos: bookSections,
      analysisResult: result,
      ...matterOptions,
      chapterSpans,
      sectionPrefixStarts,
      extractedQuotations,
    });
    expect(timelinePrecomputed).toEqual(timelineDefault);
    expect(timelinePrecomputed.chapters).toHaveLength(2);
  });
});
