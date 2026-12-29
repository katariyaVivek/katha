import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeStory } from '../../src/analysis/index.ts';
import { HELD_OUT_NOVEL_SLUGS } from '../../scripts/check-pdnc-leakage.mjs';
import {
  DEFAULT_CORPUS_DIR,
  DEFAULT_SCORE_FILE,
  EXPECTED_PDNC_DEV_NOVEL_SLUGS,
  EXPECTED_PDNC_NOVEL_SLUGS,
  computeF1,
  isHeldOutNovel,
  normalizeEntityName,
  parseCharacterInfoCsv,
  parsePdncRunArgs,
  parseQuotationInfoCsv,
  parseQuoteByteSpans,
  roundScore,
  runPdncScoring,
  runPdncScoringWithAi,
  scoreNovel,
} from '../../scripts/pdnc-run.mjs';
import { recordPdncAiFixtures } from '../../scripts/pdnc-record-ai.mjs';
import type { AiProvider, AiStoryAnalysisResponse } from '../../src/ai/types.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const RUN_SCRIPT = join(REPO_ROOT, 'scripts', 'pdnc-run.mjs');
const PRELOAD_SCRIPT = join(REPO_ROOT, 'scripts', 'pdnc-offline-preload.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-pdnc-runner-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeSyntheticNovel(
  corpusDir: string,
  slug: string,
  options: {
    text: string;
    characterRows: string[];
    quotationRows: string[];
  },
): void {
  const novelDir = join(corpusDir, slug);
  mkdirSync(novelDir, { recursive: true });
  writeFileSync(join(novelDir, 'novel_text.txt'), options.text);
  writeFileSync(
    join(novelDir, 'character_info.csv'),
    ['Character ID,Main Name,Aliases,Gender,Category', ...options.characterRows].join('\n') + '\n',
  );
  writeFileSync(
    join(novelDir, 'quotation_info.csv'),
    [
      'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
      ...options.quotationRows,
    ].join('\n') + '\n',
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('src/analysis/index.ts baseline contract', () => {
  it('returns deterministic empty characters and unattributed quotations offline', () => {
    const input = {
      text: '"Hold fast," said Captain Orlov. "We sail at dawn."',
      quotations: [
        { id: 'Q0', text: 'Hold fast,', spans: [{ start: 1, end: 11 }] },
        { id: 'Q1', text: 'We sail at dawn.', spans: [{ start: 33, end: 49 }] },
      ],
    };

    const first = analyzeStory(input);
    const second = analyzeStory(input);

    expect(first).toEqual({
      characters: [],
      quotations: [
        { quoteId: 'Q0', speaker: null, characterId: null },
        { quoteId: 'Q1', speaker: null, characterId: null },
      ],
    });
    expect(second).toEqual(first);
  });

  it('handles omitted quotations gracefully', () => {
    expect(analyzeStory({ text: 'A quiet harbor at twilight.' })).toEqual({
      characters: [],
      quotations: [],
    });
  });
});

describe('scripts/pdnc-run.mjs argument parsing and split classification', () => {
  it('parses default and custom CLI arguments and rejects invalid flags', () => {
    expect(parsePdncRunArgs([])).toEqual({
      corpusDir: DEFAULT_CORPUS_DIR,
      scoreFile: DEFAULT_SCORE_FILE,
    });
    expect(
      parsePdncRunArgs(['--corpus-dir', '/tmp/corpus', '--score-file', '/tmp/out.json']),
    ).toEqual({
      corpusDir: '/tmp/corpus',
      scoreFile: '/tmp/out.json',
    });
    expect(
      parsePdncRunArgs(['--corpus-dir=/tmp/corpus-a', '--score-file=/tmp/out-a.json']),
    ).toEqual({
      corpusDir: '/tmp/corpus-a',
      scoreFile: '/tmp/out-a.json',
    });
    expect(parsePdncRunArgs(['--allow-partial-corpus'])).toEqual({
      corpusDir: DEFAULT_CORPUS_DIR,
      scoreFile: DEFAULT_SCORE_FILE,
      allowPartialCorpus: true,
    });

    expect(() => parsePdncRunArgs(['--corpus-dir'])).toThrow(/requires a directory path/);
    expect(() => parsePdncRunArgs(['--corpus-dir='])).toThrow(/requires a directory path/);
    expect(() => parsePdncRunArgs(['--score-file'])).toThrow(/requires a file path/);
    expect(() => parsePdncRunArgs(['--score-file='])).toThrow(/requires a file path/);
    expect(() => parsePdncRunArgs(['--unknown'])).toThrow(/Unknown argument/);
  });

  it('classifies held-out vs development novels using HELD_OUT_NOVEL_SLUGS', () => {
    for (const heldOutSlug of HELD_OUT_NOVEL_SLUGS) {
      expect(isHeldOutNovel(heldOutSlug)).toBe(true);
    }
    expect(isHeldOutNovel('SyntheticDevNovel')).toBe(false);
    expect(isHeldOutNovel('ClockworkHarbor')).toBe(false);
  });
});

describe('scripts/pdnc-run.mjs CSV parsing and alias-aware scoring', () => {
  it('parses character_info.csv and quotation_info.csv with alias resolution', () => {
    const charCsv = [
      'Character ID,Main Name,Aliases,Gender,Category',
      `0,Captain Orlov,"{'Captain Orlov', 'Orlov', 'The Captain'}",M,major`,
      `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
    ].join('\n');

    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(charCsv);
    expect(characters).toHaveLength(2);
    expect(aliasToCanonicalId.get(normalizeEntityName('Captain Orlov'))).toBe('0');
    expect(aliasToCanonicalId.get(normalizeEntityName('The Captain'))).toBe('0');
    expect(aliasToCanonicalId.get(normalizeEntityName('Miss Vane'))).toBe('1');

    const quoteCsv = [
      'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
      `Q0,"All hands on deck.","['All hands on deck.']","[[1, 19]]",The Captain,"['Clara Vane']",Explicit,said the Captain,[[]],[[]],[[]]`,
      `Q1,"Aye, sir.","['Aye, sir.']","[[25, 34]]",Miss Vane,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
    ].join('\n');

    const quotations = parseQuotationInfoCsv(quoteCsv, aliasToCanonicalId);
    expect(quotations).toHaveLength(2);
    expect(quotations[0]?.canonicalSpeakerId).toBe('0');
    expect(quotations[0]?.canonicalAddresseeIds).toEqual(['1']);
    expect(quotations[0]?.spans).toEqual([{ start: 1, end: 19 }]);
    expect(quotations[1]?.canonicalSpeakerId).toBe('1');
    expect(quotations[1]?.canonicalAddresseeIds).toEqual(['0']);
  });

  it('scores speaker accuracy and character recall via Main Name and Aliases', () => {
    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
        `2,Doctor Corvus,"{'Doctor Corvus', 'Corvus'}",M,minor`,
      ].join('\n'),
    );

    const quotations = parseQuotationInfoCsv(
      [
        'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
        `Q0,"Ready.","['Ready.']","[[0, 6]]",Captain Orlov,"['Clara Vane']",Explicit,said Orlov,[[]],[[]],[[]]`,
        `Q1,"Confirmed.","['Confirmed.']","[[10, 20]]",Miss Vane,"['Captain Orlov']",Explicit,said Clara,[[]],[[]],[[]]`,
        `Q2,"Wait.","['Wait.']","[[25, 30]]",Doctor Corvus,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
      ].join('\n'),
      aliasToCanonicalId,
    );

    const result = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'Ready. Confirmed. Wait.',
      characters,
      aliasToCanonicalId,
      quotations,
      analyze: () => ({
        characters: [
          {
            id: 'c0',
            mainName: 'orlov',
            aliases: ['Captain Orlov'],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 5,
            mentionCount: 1,
          },
          {
            id: 'c1',
            mainName: 'Miss Vane',
            aliases: [],
            firstAppearanceOffset: 10,
            lastAppearanceOffset: 15,
            mentionCount: 1,
          },
        ],
        quotations: [
          // Matches via alias ("Orlov" -> canonical ID "0")
          { quoteId: 'Q0', speaker: '  orlov  ', characterId: 'c0' },
          // Matches via Main Name ("Clara Vane" -> canonical ID "1", ground truth was "Miss Vane")
          { quoteId: 'Q1', speaker: 'Clara Vane', characterId: 'c1' },
          // Unattributed -> incorrect
          { quoteId: 'Q2', speaker: null, characterId: null },
        ],
      }),
    });

    expect(result.split).toBe('dev');
    expect(result.correctSpeakers).toBe(2);
    expect(result.totalQuotations).toBe(3);
    expect(result.speakerAccuracy).toBe(roundScore(2, 3));
    expect(result.recalledCharacters).toBe(2);
    expect(result.totalCharacters).toBe(3);
    expect(result.characterRecall).toBe(roundScore(2, 3));
    expect(result.validCharacterClusters).toBe(2);
    expect(result.discoveredCharacters).toBe(2);
    expect(result.characterPrecision).toBe(1);
    expect(result.characterF1).toBe(computeF1(1, roundScore(2, 3)));
  });

  it('registers all Main Name entries before Aliases so earlier aliases never hijack later Main Names', () => {
    const charCsv = [
      'Character ID,Main Name,Aliases,Gender,Category',
      `0,Captain Orlov,"{'Captain Orlov', 'Miss Vane', 'The Captain'}",M,major`,
      `1,Miss Vane,"['Miss Vane', 'Clara Vane']",F,major`,
    ].join('\n');

    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(charCsv);
    expect(aliasToCanonicalId.get(normalizeEntityName('Captain Orlov'))).toBe('0');
    expect(aliasToCanonicalId.get(normalizeEntityName('The Captain'))).toBe('0');
    // Earlier row listed "Miss Vane" as an alias, but row 1 owns "Miss Vane" as its Main Name.
    expect(aliasToCanonicalId.get(normalizeEntityName('Miss Vane'))).toBe('1');
    expect(aliasToCanonicalId.get(normalizeEntityName('Clara Vane'))).toBe('1');

    const quoteCsv = [
      'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
      `Q0,"Steady.","['Steady.']","[[0, 7]]",Miss Vane,"['Captain Orlov']",Explicit,said Miss Vane,[[]],[[]],[[]]`,
    ].join('\n');

    const quotations = parseQuotationInfoCsv(quoteCsv, aliasToCanonicalId);
    expect(quotations[0]?.canonicalSpeakerId).toBe('1');

    const result = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'Steady.',
      characters,
      aliasToCanonicalId,
      quotations,
      analyze: () => ({
        characters: [
          {
            id: 'c1',
            mainName: 'Clara Vane',
            aliases: ['Miss Vane'],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 7,
            mentionCount: 1,
          },
        ],
        quotations: [{ quoteId: 'Q0', speaker: 'Clara Vane', characterId: 'c1' }],
      }),
    });

    expect(result.correctSpeakers).toBe(1);
    expect(result.speakerAccuracy).toBe(1);
    expect(result.validCharacterClusters).toBe(1);
    expect(result.discoveredCharacters).toBe(1);
    expect(result.characterPrecision).toBe(1);
  });

  it('scores a conflated cluster with 3 ground-truth characters and 1,000 noise strings as 0 precision and 0 F1', () => {
    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
        `2,Doctor Corvus,"{'Doctor Corvus', 'Corvus'}",M,minor`,
      ].join('\n'),
    );

    const noiseAliases = Array.from({ length: 1000 }, (_, i) => `NoiseEntity_${i}`);
    const result = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'A crowded harbor.',
      characters,
      aliasToCanonicalId,
      quotations: [],
      analyze: () => ({
        characters: [
          {
            id: 'mega-cluster',
            mainName: 'Captain Orlov',
            aliases: ['Clara Vane', 'Doctor Corvus', ...noiseAliases],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 10,
            mentionCount: 1003,
          },
        ],
        quotations: [],
      }),
    });

    // Flat-set recall still sees all 3 characters, while cluster precision and F1 drop to 0.
    expect(result.recalledCharacters).toBe(3);
    expect(result.characterRecall).toBe(1);
    expect(result.validCharacterClusters).toBe(0);
    expect(result.discoveredCharacters).toBe(1);
    expect(result.characterPrecision).toBe(0);
    expect(result.characterF1).toBe(0);
  });

  it('reduces precision and F1 proportionally when 50 extra noise clusters appear beside valid clusters', () => {
    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
        `2,Doctor Corvus,"{'Doctor Corvus', 'Corvus'}",M,minor`,
      ].join('\n'),
    );

    const noiseClusters = Array.from({ length: 50 }, (_, i) => ({
      id: `noise-${i}`,
      mainName: `NoiseCandidate_${i}`,
      aliases: [],
      firstAppearanceOffset: i,
      lastAppearanceOffset: i + 1,
      mentionCount: 1,
    }));

    const result = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'A noisy harbor.',
      characters,
      aliasToCanonicalId,
      quotations: [],
      analyze: () => ({
        characters: [
          {
            id: 'c0',
            mainName: 'Captain Orlov',
            aliases: ['Orlov'],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 5,
            mentionCount: 2,
          },
          {
            id: 'c1',
            mainName: 'Clara Vane',
            aliases: [],
            firstAppearanceOffset: 6,
            lastAppearanceOffset: 10,
            mentionCount: 1,
          },
          ...noiseClusters,
        ],
        quotations: [],
      }),
    });

    const expectedRecall = roundScore(2, 3);
    const expectedPrecision = roundScore(2, 52);
    const expectedF1 = computeF1(expectedPrecision, expectedRecall);

    expect(result.recalledCharacters).toBe(2);
    expect(result.characterRecall).toBe(expectedRecall);
    expect(result.validCharacterClusters).toBe(2);
    expect(result.discoveredCharacters).toBe(52);
    expect(result.characterPrecision).toBe(expectedPrecision);
    expect(result.characterF1).toBe(expectedF1);
  });

  it('penalizes splitting 2 characters into 5 clusters beside 10 noise clusters instead of inflating precision and F1', () => {
    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov', 'Skipper Orlov'}",M,major`,
        `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
      ].join('\n'),
    );

    const noiseClusters = Array.from({ length: 10 }, (_, i) => ({
      id: `noise-${i}`,
      mainName: `NoiseCandidate_${i}`,
      aliases: [],
      firstAppearanceOffset: 100 + i,
      lastAppearanceOffset: 101 + i,
      mentionCount: 1,
    }));

    const mergedResult = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'A split harbor.',
      characters,
      aliasToCanonicalId,
      quotations: [],
      analyze: () => ({
        characters: [
          {
            id: 'c0',
            mainName: 'Captain Orlov',
            aliases: ['Orlov', 'Skipper Orlov'],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 5,
            mentionCount: 3,
          },
          {
            id: 'c1',
            mainName: 'Clara Vane',
            aliases: ['Miss Vane'],
            firstAppearanceOffset: 6,
            lastAppearanceOffset: 10,
            mentionCount: 2,
          },
          ...noiseClusters,
        ],
        quotations: [],
      }),
    });

    const splitResult = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'A split harbor.',
      characters,
      aliasToCanonicalId,
      quotations: [],
      analyze: () => ({
        characters: [
          {
            id: 'c0-a',
            mainName: 'Captain Orlov',
            aliases: [],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 2,
            mentionCount: 1,
          },
          {
            id: 'c0-b',
            mainName: 'Orlov',
            aliases: [],
            firstAppearanceOffset: 3,
            lastAppearanceOffset: 4,
            mentionCount: 1,
          },
          {
            id: 'c0-c',
            mainName: 'Skipper Orlov',
            aliases: [],
            firstAppearanceOffset: 5,
            lastAppearanceOffset: 6,
            mentionCount: 1,
          },
          {
            id: 'c1-a',
            mainName: 'Clara Vane',
            aliases: [],
            firstAppearanceOffset: 7,
            lastAppearanceOffset: 8,
            mentionCount: 1,
          },
          {
            id: 'c1-b',
            mainName: 'Miss Vane',
            aliases: [],
            firstAppearanceOffset: 9,
            lastAppearanceOffset: 10,
            mentionCount: 1,
          },
          ...noiseClusters,
        ],
        quotations: [],
      }),
    });

    expect(mergedResult.validCharacterClusters).toBe(2);
    expect(mergedResult.discoveredCharacters).toBe(12);
    expect(mergedResult.characterPrecision).toBe(roundScore(2, 12));
    expect(mergedResult.characterF1).toBe(computeF1(roundScore(2, 12), 1));

    expect(splitResult.recalledCharacters).toBe(2);
    expect(splitResult.characterRecall).toBe(1);
    expect(splitResult.validCharacterClusters).toBe(2);
    expect(splitResult.discoveredCharacters).toBe(15);
    expect(splitResult.characterPrecision).toBe(roundScore(2, 15));
    expect(splitResult.characterF1).toBe(computeF1(roundScore(2, 15), 1));
    expect(splitResult.characterPrecision).toBeLessThan(mergedResult.characterPrecision);
    expect(splitResult.characterF1).toBeLessThan(mergedResult.characterF1);
  });

  it('bounds validCharacterClusters to 1 when 20 duplicate clusters match the same character beside 10 noise clusters', () => {
    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
      ].join('\n'),
    );

    const noiseClusters = Array.from({ length: 10 }, (_, i) => ({
      id: `noise-${i}`,
      mainName: `NoiseCandidate_${i}`,
      aliases: [],
      firstAppearanceOffset: 100 + i,
      lastAppearanceOffset: 101 + i,
      mentionCount: 1,
    }));

    const duplicateOrlovClusters = Array.from({ length: 20 }, (_, i) => ({
      id: `orlov-${i}`,
      mainName: i % 2 === 0 ? 'Captain Orlov' : 'Orlov',
      aliases: [],
      firstAppearanceOffset: i,
      lastAppearanceOffset: i + 1,
      mentionCount: 1,
    }));

    const singleResult = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'A duplicated harbor.',
      characters,
      aliasToCanonicalId,
      quotations: [],
      analyze: () => ({
        characters: [
          {
            id: 'orlov-0',
            mainName: 'Captain Orlov',
            aliases: ['Orlov'],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 5,
            mentionCount: 20,
          },
          ...noiseClusters,
        ],
        quotations: [],
      }),
    });

    const duplicatedResult = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'A duplicated harbor.',
      characters,
      aliasToCanonicalId,
      quotations: [],
      analyze: () => ({
        characters: [...duplicateOrlovClusters, ...noiseClusters],
        quotations: [],
      }),
    });

    const expectedRecall = roundScore(1, 2);
    const expectedPrecision = roundScore(1, 30);
    const expectedF1 = computeF1(expectedPrecision, expectedRecall);

    expect(duplicatedResult.recalledCharacters).toBe(1);
    expect(duplicatedResult.characterRecall).toBe(expectedRecall);
    expect(duplicatedResult.validCharacterClusters).toBe(1);
    expect(duplicatedResult.discoveredCharacters).toBe(30);
    expect(duplicatedResult.characterPrecision).toBe(expectedPrecision);
    expect(duplicatedResult.characterF1).toBe(expectedF1);
    expect(duplicatedResult.characterPrecision).toBeLessThan(singleResult.characterPrecision);
    expect(duplicatedResult.characterF1).toBeLessThan(singleResult.characterF1);
  });

  it('still resolves mapEdgeAgreement edges from split clusters after deduplicating validCharacterClusters', () => {
    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
      ].join('\n'),
    );

    const quotations = parseQuotationInfoCsv(
      [
        'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
        `Q0,"Ready.","['Ready.']","[[0, 6]]",Captain Orlov,"['Clara Vane']",Explicit,said Orlov,[[]],[[]],[[]]`,
      ].join('\n'),
      aliasToCanonicalId,
    );

    const result = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'Ready.',
      characters,
      aliasToCanonicalId,
      quotations,
      analyze: () => ({
        characters: [
          {
            id: 'c0-primary',
            mainName: 'Captain Orlov',
            aliases: [],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 3,
            mentionCount: 1,
          },
          {
            id: 'c0-split',
            mainName: 'Orlov',
            aliases: [],
            firstAppearanceOffset: 4,
            lastAppearanceOffset: 6,
            mentionCount: 1,
          },
          {
            id: 'c1',
            mainName: 'Clara Vane',
            aliases: [],
            firstAppearanceOffset: 7,
            lastAppearanceOffset: 10,
            mentionCount: 1,
          },
        ],
        quotations: [],
        relations: [
          {
            sourceCharacterId: 'c0-split',
            targetCharacterId: 'c1',
            kind: 'talks-to',
            label: 'talks with',
            evidenceOffset: 0,
            count: 1,
          },
        ],
      }),
    });

    expect(result.validCharacterClusters).toBe(2);
    expect(result.discoveredCharacters).toBe(3);
    expect(result.characterPrecision).toBe(roundScore(2, 3));
    expect(result.agreeingMapEdges).toBe(1);
    expect(result.totalMapEdges).toBe(1);
    expect(result.totalGtAddresseePairs).toBe(1);
    expect(result.mapEdgeAgreement).toBe(1);
  });

  it('scores relationship map edge agreement against PDNC speaker-addressee pairs', () => {
    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
        `2,Doctor Corvus,"{'Doctor Corvus', 'Corvus'}",M,minor`,
      ].join('\n'),
    );

    const quotations = parseQuotationInfoCsv(
      [
        'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
        `Q0,"Ready.","['Ready.']","[[0, 6]]",Captain Orlov,"['Clara Vane']",Explicit,said Orlov,[[]],[[]],[[]]`,
        `Q1,"Confirmed.","['Confirmed.']","[[10, 20]]",Miss Vane,"['Captain Orlov']",Explicit,said Clara,[[]],[[]],[[]]`,
        `Q2,"Wait.","['Wait.']","[[25, 30]]",Doctor Corvus,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
      ].join('\n'),
      aliasToCanonicalId,
    );

    // GT unordered addressee pairs: (0,1) and (0,2) => 2 pairs.
    // Predicted relations:
    // - (c0, c1) talks-to (+ explicit kinship) => talks-to edge agrees with (0,1)
    // - (c1, c2) talks-to => does not match any GT pair (false positive)
    // - (c0, cNoise) talks-to => noise edge (false positive)
    // - (c0, c2) appears-with only => NOT counted by score (co-appearance is excluded)
    // - (c1, cNoise) explicit only => NOT counted by score (kinship is excluded)
    const result = scoreNovel({
      slug: 'ClockworkHarbor',
      novelText: 'Ready. Confirmed. Wait.',
      characters,
      aliasToCanonicalId,
      quotations,
      analyze: () => ({
        characters: [
          {
            id: 'c0',
            mainName: 'Captain Orlov',
            aliases: [],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 5,
            mentionCount: 2,
          },
          {
            id: 'c1',
            mainName: 'Clara Vane',
            aliases: [],
            firstAppearanceOffset: 10,
            lastAppearanceOffset: 15,
            mentionCount: 2,
          },
          {
            id: 'c2',
            mainName: 'Doctor Corvus',
            aliases: [],
            firstAppearanceOffset: 20,
            lastAppearanceOffset: 25,
            mentionCount: 1,
          },
          {
            id: 'cNoise',
            mainName: 'Unknown Harbor',
            aliases: [],
            firstAppearanceOffset: 30,
            lastAppearanceOffset: 35,
            mentionCount: 1,
          },
        ],
        quotations: [],
        relations: [
          {
            sourceCharacterId: 'c0',
            targetCharacterId: 'c1',
            kind: 'explicit',
            label: 'father of',
            evidenceOffset: 0,
            count: 1,
          },
          {
            sourceCharacterId: 'c0',
            targetCharacterId: 'c1',
            kind: 'talks-to',
            label: 'talks with',
            evidenceOffset: 0,
            count: 2,
          },
          {
            sourceCharacterId: 'c1',
            targetCharacterId: 'c2',
            kind: 'talks-to',
            label: 'talks with',
            evidenceOffset: 10,
            count: 1,
          },
          {
            sourceCharacterId: 'c0',
            targetCharacterId: 'cNoise',
            kind: 'talks-to',
            label: 'talks with',
            evidenceOffset: 20,
            count: 1,
          },
          {
            sourceCharacterId: 'c0',
            targetCharacterId: 'c2',
            kind: 'appears-with',
            label: 'appears with',
            evidenceOffset: 25,
            count: 3,
          },
          {
            sourceCharacterId: 'c1',
            targetCharacterId: 'cNoise',
            kind: 'explicit',
            label: 'friend of',
            evidenceOffset: 30,
            count: 1,
          },
        ],
      }),
    });

    // 1 agreeing talks-to edge, 3 total talks-to map edges (appears-with and explicit excluded),
    // 2 GT addressee pairs => F1 = 2*1 / (3 + 2) = 0.4
    expect(result.agreeingMapEdges).toBe(1);
    expect(result.totalMapEdges).toBe(3);
    expect(result.totalGtAddresseePairs).toBe(2);
    expect(result.mapEdgeAgreement).toBe(roundScore(2, 5));
  });

  it('rejects malformed quoteByteSpans and invalid score ratios', () => {
    expect(() => parseQuoteByteSpans('not-json', 'test')).toThrow(/invalid quoteByteSpans JSON/);
    expect(() => parseQuoteByteSpans('{}', 'test')).toThrow(/must be a JSON array/);
    expect(() => parseQuoteByteSpans('[[10, 5]]', 'test')).toThrow(/invalid span/);
    expect(roundScore(0, 0)).toBe(0);
    expect(() => roundScore(1, -1)).toThrow(/Invalid score ratio/);
  });
});

describe('scripts/pdnc-run.mjs stale cleanup, error handling, and Node 22 CLI execution', () => {
  it('removes stale .scores/pdnc.json and exits non-zero when corpus directory is missing', () => {
    const dir = createTempDir();
    mkdirSync(join(dir, '.scores'), { recursive: true });
    const staleScorePath = join(dir, '.scores', 'pdnc.json');
    writeFileSync(
      staleScorePath,
      JSON.stringify({ 'pdnc.speakerAccuracy': { value: 0.99, better: 'higher' } }),
    );

    const res = spawnSync(process.execPath, [RUN_SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('Missing PDNC corpus');
    expect(existsSync(staleScorePath)).toBe(false);
  });

  it('fails clearly and does not write a score file when a novel is missing required files', () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const scoreFile = join(dir, '.scores', 'pdnc.json');
    mkdirSync(join(corpusDir, 'BrokenNovel'), { recursive: true });
    writeFileSync(join(corpusDir, 'BrokenNovel', 'novel_text.txt'), 'Hello.');

    expect(() =>
      runPdncScoring({ corpusDir, scoreFile, quiet: true, allowPartialCorpus: true }),
    ).toThrow(/Missing required PDNC file/);
    expect(existsSync(scoreFile)).toBe(false);
  });

  it('aggregates dev and held-out splits separately and writes valid score JSON', () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const scoreFile = join(dir, '.scores', 'pdnc.json');
    const heldOutSlug = HELD_OUT_NOVEL_SLUGS[0]!;

    writeSyntheticNovel(corpusDir, 'ClockworkHarbor', {
      text: '"Set sail." "Yes."',
      characterRows: [
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane'}",F,major`,
      ],
      quotationRows: [
        `Q0,"Set sail.","['Set sail.']","[[1, 10]]",Captain Orlov,"['Clara Vane']",Explicit,said Orlov,[[]],[[]],[[]]`,
        `Q1,"Yes.","['Yes.']","[[13, 17]]",Clara Vane,"['Captain Orlov']",Explicit,said Clara,[[]],[[]],[[]]`,
      ],
    });

    writeSyntheticNovel(corpusDir, heldOutSlug, {
      text: '"Welcome."',
      characterRows: [`0,Doctor Corvus,"{'Doctor Corvus'}",M,major`],
      quotationRows: [
        `Q0,"Welcome.","['Welcome.']","[[1, 9]]",Doctor Corvus,"[]",Explicit,said Corvus,[[]],[[]],[[]]`,
      ],
    });

    const { scores } = runPdncScoring({
      corpusDir,
      scoreFile,
      quiet: true,
      allowPartialCorpus: true,
      analyze: ({ quotations }) => {
        const isHeldOut = (quotations?.length ?? 0) === 1;
        if (isHeldOut) {
          return {
            characters: [
              {
                id: 'h0',
                mainName: 'Doctor Corvus',
                aliases: [],
                firstAppearanceOffset: 0,
                lastAppearanceOffset: 5,
                mentionCount: 1,
              },
            ],
            quotations: [{ quoteId: 'Q0', speaker: 'Doctor Corvus', characterId: 'h0' }],
          };
        }
        return {
          characters: [
            {
              id: 'd0',
              mainName: 'Orlov',
              aliases: [],
              firstAppearanceOffset: 0,
              lastAppearanceOffset: 5,
              mentionCount: 1,
            },
          ],
          quotations: [
            { quoteId: 'Q0', speaker: 'Orlov', characterId: 'd0' },
            { quoteId: 'Q1', speaker: null, characterId: null },
          ],
        };
      },
    });

    expect(scores['pdnc.speakerAccuracy.dev']).toEqual({ value: 0.5, better: 'higher' });
    expect(scores['pdnc.speakerAccuracy.heldOut']).toEqual({ value: 1, better: 'higher' });
    expect(scores['pdnc.speakerAccuracy']).toEqual({
      value: roundScore(2, 3),
      better: 'higher',
    });
    expect(scores['pdnc.speakerAccuracy.ClockworkHarbor']).toEqual({
      value: 0.5,
      better: 'higher',
    });
    expect(scores[`pdnc.speakerAccuracy.${heldOutSlug}`]).toEqual({
      value: 1,
      better: 'higher',
    });
    expect(scores['pdnc.characterRecall.dev']).toEqual({ value: 0.5, better: 'higher' });
    expect(scores['pdnc.characterRecall.heldOut']).toEqual({ value: 1, better: 'higher' });
    expect(scores['pdnc.characterRecall']).toEqual({
      value: roundScore(2, 3),
      better: 'higher',
    });
    expect(scores['pdnc.characterPrecision.dev']).toEqual({ value: 1, better: 'higher' });
    expect(scores['pdnc.characterPrecision.heldOut']).toEqual({ value: 1, better: 'higher' });
    expect(scores['pdnc.characterPrecision']).toEqual({ value: 1, better: 'higher' });
    expect(scores['pdnc.characterF1.dev']).toEqual({
      value: computeF1(1, 0.5),
      better: 'higher',
    });
    expect(scores['pdnc.characterF1.heldOut']).toEqual({ value: 1, better: 'higher' });
    expect(scores['pdnc.characterF1']).toEqual({
      value: computeF1(1, roundScore(2, 3)),
      better: 'higher',
    });
    expect(scores['pdnc.mapEdgeAgreement.dev']).toEqual({ value: 0, better: 'higher' });
    expect(scores['pdnc.mapEdgeAgreement.heldOut']).toEqual({ value: 0, better: 'higher' });
    expect(scores['pdnc.mapEdgeAgreement']).toEqual({ value: 0, better: 'higher' });
  });

  it('runs directly via Node 22 CLI against synthetic corpus and produces deterministic output', () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const scoreFileA = join(dir, '.scores', 'pdnc-a.json');
    const scoreFileB = join(dir, '.scores', 'pdnc-b.json');

    writeSyntheticNovel(corpusDir, 'ClockworkHarbor', {
      text: '"Set sail," said Captain Orlov.',
      characterRows: [`0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`],
      quotationRows: [
        `Q0,"Set sail,","['Set sail,']","[[1, 10]]",Captain Orlov,"[]",Explicit,said Captain Orlov,[[]],[[]],[[]]`,
      ],
    });

    const runA = spawnSync(
      process.execPath,
      [
        '--import',
        PRELOAD_SCRIPT,
        RUN_SCRIPT,
        '--corpus-dir',
        corpusDir,
        '--score-file',
        scoreFileA,
        '--allow-partial-corpus',
      ],
      { cwd: dir, encoding: 'utf8' },
    );
    const runB = spawnSync(
      process.execPath,
      [
        '--import',
        PRELOAD_SCRIPT,
        RUN_SCRIPT,
        '--corpus-dir',
        corpusDir,
        '--score-file',
        scoreFileB,
        '--allow-partial-corpus',
      ],
      { cwd: dir, encoding: 'utf8' },
    );

    expect(runA.status, runA.stderr).toBe(0);
    expect(runB.status, runB.stderr).toBe(0);
    expect(runA.stdout).toContain('PDNC overall');
    expect(runA.stdout).toContain('PDNC dev');
    expect(runA.stdout).toContain('PDNC heldOut');

    const rawA = readFileSync(scoreFileA, 'utf8');
    const rawB = readFileSync(scoreFileB, 'utf8');
    expect(rawA).toBe(rawB);

    const parsed = JSON.parse(rawA) as Record<string, { value: number; better: string }>;
    expect(parsed['pdnc.speakerAccuracy']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.speakerAccuracy.dev']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.speakerAccuracy.heldOut']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.speakerAccuracy.ClockworkHarbor']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterRecall']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterRecall.dev']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterRecall.heldOut']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterPrecision']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterPrecision.dev']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterPrecision.heldOut']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterF1']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterF1.dev']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.characterF1.heldOut']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.mapEdgeAgreement']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.mapEdgeAgreement.dev']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.mapEdgeAgreement.heldOut']).toEqual({ value: 0, better: 'higher' });
    expect(parsed['pdnc.speakerAccuracy.ai']).toBeUndefined();
    expect(parsed['pdnc.mapEdgeAgreement.ai']).toBeUndefined();
  });
});

function writeFullSynthetic28NovelCorpus(
  corpusDir: string,
  options?: { omitHeldOutAddressees?: boolean },
): void {
  for (const slug of EXPECTED_PDNC_NOVEL_SLUGS) {
    const addressees =
      options?.omitHeldOutAddressees && isHeldOutNovel(slug) ? '[]' : "['Clara Vane']";
    writeSyntheticNovel(corpusDir, slug, {
      text: '"Set sail," said Captain Orlov. "Aye," replied Clara Vane.',
      characterRows: [
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
      ],
      quotationRows: [
        `Q0,"Set sail,","['Set sail,']","[[1, 10]]",Captain Orlov,"${addressees}",Explicit,said Captain Orlov,[[]],[[]],[[]]`,
      ],
    });
  }
}

describe('scripts/pdnc-offline-preload.mjs and strict PDNC corpus completeness', () => {
  it('configures package.json scores:pdnc to preload scripts/pdnc-offline-preload.mjs via node --import', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['scores:pdnc']).toBe(
      'node --import ./scripts/pdnc-offline-preload.mjs scripts/pdnc-run.mjs',
    );
  });

  it('blocks outbound fetch, WebSocket, http/https/http2, net, tls, dgram, dns, dns/promises, and worker_threads via --import preload', () => {
    const probeScript = `
      import dgram from 'node:dgram';
      import dns, { lookup as namedDnsLookup } from 'node:dns';
      import dnsPromises, { lookup as namedDnsPromisesLookup } from 'node:dns/promises';
      import http, { request as namedHttpRequest, get as namedHttpGet } from 'node:http';
      import http2, { connect as namedHttp2Connect } from 'node:http2';
      import https, { request as namedHttpsRequest, get as namedHttpsGet } from 'node:https';
      import net, { connect as namedNetConnect, createConnection as namedNetCreateConnection } from 'node:net';
      import tls, { connect as namedTlsConnect } from 'node:tls';
      import workerThreads, { Worker as NamedWorker } from 'node:worker_threads';

      const checks = [
        ['fetch', () => globalThis.fetch('https://example.com')],
        ['WebSocket', () => new globalThis.WebSocket('wss://example.com')],
        ['http.request', () => http.request('http://example.com')],
        ['http.request (named)', () => namedHttpRequest('http://example.com')],
        ['http.get', () => http.get('http://example.com')],
        ['http.get (named)', () => namedHttpGet('http://example.com')],
        ['https.request', () => https.request('https://example.com')],
        ['https.request (named)', () => namedHttpsRequest('https://example.com')],
        ['https.get', () => https.get('https://example.com')],
        ['https.get (named)', () => namedHttpsGet('https://example.com')],
        ['http2.connect', () => http2.connect('https://example.com')],
        ['http2.connect (named)', () => namedHttp2Connect('https://example.com')],
        ['net.connect', () => net.connect(443, 'example.com')],
        ['net.connect (named)', () => namedNetConnect(443, 'example.com')],
        ['net.createConnection', () => net.createConnection({ port: 443, host: 'example.com' })],
        ['net.createConnection (named)', () => namedNetCreateConnection({ port: 443, host: 'example.com' })],
        ['net.Socket.prototype.connect', () => new net.Socket().connect(443, 'example.com')],
        ['tls.connect', () => tls.connect(443, 'example.com')],
        ['tls.connect (named)', () => namedTlsConnect(443, 'example.com')],
        ['dgram.createSocket', () => dgram.createSocket('udp4')],
        ['dgram.Socket', () => new dgram.Socket('udp4')],
        ['dns.lookup', () => dns.lookup('example.com', () => {})],
        ['dns.lookup (named)', () => namedDnsLookup('example.com', () => {})],
        ['dns.resolve4', () => dns.resolve4('example.com', () => {})],
        ['dns.lookupService', () => dns.lookupService('1.1.1.1', 53, () => {})],
        ['dns.Resolver.resolve4', () => new dns.Resolver().resolve4('example.com', () => {})],
        ['dns/promises.lookup', () => dnsPromises.lookup('example.com')],
        ['dns/promises.lookup (named)', () => namedDnsPromisesLookup('example.com')],
        ['dns/promises.lookupService', () => dnsPromises.lookupService('1.1.1.1', 53)],
        ['dns/promises.Resolver.resolve4', () => new dnsPromises.Resolver().resolve4('example.com')],
        ['worker_threads.Worker', () => new workerThreads.Worker(new URL('file:///tmp/noop.mjs'))],
        ['worker_threads.Worker (named)', () => new NamedWorker(new URL('file:///tmp/noop.mjs'))],
      ];

      for (const [label, fn] of checks) {
        let blocked = false;
        try {
          await fn();
        } catch (err) {
          blocked = err instanceof Error && err.message.includes('PDNC offline guard blocked');
        }
        if (!blocked) {
          console.error('NOT BLOCKED:', label);
          process.exit(1);
        }
      }
      console.log('ALL_BLOCKED:' + checks.length);
    `;

    const res = spawnSync(
      process.execPath,
      ['--import', PRELOAD_SCRIPT, '--input-type=module', '-e', probeScript],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );

    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('ALL_BLOCKED:32');
  });

  it('fails pdnc-run.mjs and leaves no .scores/pdnc.json when an outbound network call is attempted', () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const scoreFile = join(dir, '.scores', 'pdnc.json');
    mkdirSync(join(dir, '.scores'), { recursive: true });
    writeFileSync(scoreFile, JSON.stringify({ stale: { value: 1, better: 'higher' } }));

    writeFullSynthetic28NovelCorpus(corpusDir);

    // Programmatic runPdncScoring blocks outbound network calls inside analyze and deletes stale scoreFile.
    expect(() =>
      runPdncScoring({
        corpusDir,
        scoreFile,
        quiet: true,
        analyze: () => {
          void new WebSocket('wss://example.com');
          return { characters: [], quotations: [] };
        },
      }),
    ).toThrow(/offline/i);
    expect(existsSync(scoreFile)).toBe(false);

    // Preloaded CLI run fails immediately if any module attempts fetch before/during scoring, leaving no scoreFile.
    writeFileSync(scoreFile, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    const networkTriggerScript = join(dir, 'trigger-network.mjs');
    writeFileSync(
      networkTriggerScript,
      `
        import { runPdncScoring } from ${JSON.stringify(RUN_SCRIPT)};
        import http from 'node:http';
        runPdncScoring({
          corpusDir: ${JSON.stringify(corpusDir)},
          scoreFile: ${JSON.stringify(scoreFile)},
          quiet: true,
          analyze: () => {
            http.get('http://example.com');
            return { characters: [], quotations: [] };
          },
        });
      `,
    );

    const cliRes = spawnSync(
      process.execPath,
      ['--import', PRELOAD_SCRIPT, networkTriggerScript],
      { cwd: dir, encoding: 'utf8' },
    );

    expect(cliRes.status).not.toBe(0);
    expect(cliRes.stderr).toContain('PDNC offline guard blocked outbound network request via node:http.get');
    expect(existsSync(scoreFile)).toBe(false);

    // Direct invocation WITHOUT --import still installs the offline guard inside runPdncScoring and deletes stale scoreFile.
    writeFileSync(scoreFile, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    const directRes = spawnSync(process.execPath, [networkTriggerScript], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(directRes.status).not.toBe(0);
    expect(directRes.stderr).toContain(
      'PDNC offline guard blocked outbound network request via node:http.get',
    );
    expect(existsSync(scoreFile)).toBe(false);
  });

  it('rejects partial corpora, missing held-out novels, and unexpected directories by default and deletes stale .scores/pdnc.json', () => {
    expect(EXPECTED_PDNC_DEV_NOVEL_SLUGS).toHaveLength(25);
    expect(EXPECTED_PDNC_NOVEL_SLUGS).toHaveLength(28);

    // 1. Single-novel synthetic corpus rejected by default CLI run (without --allow-partial-corpus)
    const partialDir = createTempDir();
    const partialCorpus = join(partialDir, 'corpus');
    const partialScore = join(partialDir, '.scores', 'pdnc.json');
    mkdirSync(join(partialDir, '.scores'), { recursive: true });
    writeFileSync(partialScore, JSON.stringify({ stale: { value: 0.99, better: 'higher' } }));
    writeSyntheticNovel(partialCorpus, 'ClockworkHarbor', {
      text: '"Set sail," said Captain Orlov.',
      characterRows: [`0,Captain Orlov,"{'Captain Orlov'}",M,major`],
      quotationRows: [
        `Q0,"Set sail,","['Set sail,']","[[1, 10]]",Captain Orlov,"[]",Explicit,said Orlov,[[]],[[]],[[]]`,
      ],
    });

    const partialRes = spawnSync(
      process.execPath,
      ['--import', PRELOAD_SCRIPT, RUN_SCRIPT, '--corpus-dir', partialCorpus, '--score-file', partialScore],
      { cwd: partialDir, encoding: 'utf8' },
    );
    expect(partialRes.status).not.toBe(0);
    expect(partialRes.stderr).toContain('Incomplete PDNC corpus');
    expect(partialRes.stderr).toContain('missing 3 held-out novel(s)');
    expect(existsSync(partialScore)).toBe(false);

    // 2. All 25 dev novels present, but held-out split missing
    const noHeldOutDir = createTempDir();
    const noHeldOutCorpus = join(noHeldOutDir, 'corpus');
    const noHeldOutScore = join(noHeldOutDir, '.scores', 'pdnc.json');
    mkdirSync(join(noHeldOutDir, '.scores'), { recursive: true });
    writeFileSync(noHeldOutScore, JSON.stringify({ stale: { value: 0.99, better: 'higher' } }));
    for (const devSlug of EXPECTED_PDNC_DEV_NOVEL_SLUGS) {
      writeSyntheticNovel(noHeldOutCorpus, devSlug, {
        text: '"Set sail," said Captain Orlov.',
        characterRows: [
          `0,Captain Orlov,"{'Captain Orlov'}",M,major`,
          `1,Clara Vane,"{'Clara Vane'}",F,major`,
        ],
        quotationRows: [
          `Q0,"Set sail,","['Set sail,']","[[1, 10]]",Captain Orlov,"['Clara Vane']",Explicit,said Orlov,[[]],[[]],[[]]`,
        ],
      });
    }

    expect(() =>
      runPdncScoring({ corpusDir: noHeldOutCorpus, scoreFile: noHeldOutScore, quiet: true }),
    ).toThrow(/missing 3 held-out novel\(s\)/);
    expect(existsSync(noHeldOutScore)).toBe(false);

    // 3. All 28 expected novels plus an unexpected extra directory
    const extraDir = createTempDir();
    const extraCorpus = join(extraDir, 'corpus');
    const extraScore = join(extraDir, '.scores', 'pdnc.json');
    mkdirSync(join(extraDir, '.scores'), { recursive: true });
    writeFileSync(extraScore, JSON.stringify({ stale: { value: 0.99, better: 'higher' } }));
    writeFullSynthetic28NovelCorpus(extraCorpus);
    writeSyntheticNovel(extraCorpus, 'UnexpectedExtraNovel', {
      text: '"Extra."',
      characterRows: [`0,Captain Orlov,"{'Captain Orlov'}",M,major`],
      quotationRows: [
        `Q0,"Extra.","['Extra.']","[[1, 7]]",Captain Orlov,"[]",Explicit,said Orlov,[[]],[[]],[[]]`,
      ],
    });

    expect(() =>
      runPdncScoring({ corpusDir: extraCorpus, scoreFile: extraScore, quiet: true }),
    ).toThrow(/unexpected novel directory\(ies\): UnexpectedExtraNovel/);
    expect(existsSync(extraScore)).toBe(false);
  });

  it('rejects empty novel_text.txt, header-only CSVs, and zero split denominators while deleting stale .scores/pdnc.json', () => {
    // Direct CSV parser checks
    expect(() =>
      parseCharacterInfoCsv('Character ID,Main Name,Aliases,Gender,Category\n'),
    ).toThrow(/no character rows/);
    expect(() =>
      parseQuotationInfoCsv(
        'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees\n',
        new Map(),
      ),
    ).toThrow(/no quotation rows/);

    // 1. Empty novel_text.txt
    const emptyTextDir = createTempDir();
    const emptyTextCorpus = join(emptyTextDir, 'corpus');
    const emptyTextScore = join(emptyTextDir, '.scores', 'pdnc.json');
    mkdirSync(join(emptyTextDir, '.scores'), { recursive: true });
    writeFileSync(emptyTextScore, JSON.stringify({ stale: { value: 0.99, better: 'higher' } }));
    writeSyntheticNovel(emptyTextCorpus, 'ClockworkHarbor', {
      text: '   \n\t  ',
      characterRows: [`0,Captain Orlov,"{'Captain Orlov'}",M,major`],
      quotationRows: [
        `Q0,"Set sail.","['Set sail.']","[[1, 10]]",Captain Orlov,"[]",Explicit,said Orlov,[[]],[[]],[[]]`,
      ],
    });
    expect(() =>
      runPdncScoring({
        corpusDir: emptyTextCorpus,
        scoreFile: emptyTextScore,
        quiet: true,
        allowPartialCorpus: true,
      }),
    ).toThrow(/novel_text\.txt is empty/);
    expect(existsSync(emptyTextScore)).toBe(false);

    // 2. Header-only character_info.csv
    const headerCharDir = createTempDir();
    const headerCharCorpus = join(headerCharDir, 'corpus');
    const headerCharScore = join(headerCharDir, '.scores', 'pdnc.json');
    mkdirSync(join(headerCharDir, '.scores'), { recursive: true });
    writeFileSync(headerCharScore, JSON.stringify({ stale: { value: 0.99, better: 'higher' } }));
    writeSyntheticNovel(headerCharCorpus, 'ClockworkHarbor', {
      text: '"Set sail."',
      characterRows: [],
      quotationRows: [
        `Q0,"Set sail.","['Set sail.']","[[1, 10]]",Captain Orlov,"[]",Explicit,said Orlov,[[]],[[]],[[]]`,
      ],
    });
    expect(() =>
      runPdncScoring({
        corpusDir: headerCharCorpus,
        scoreFile: headerCharScore,
        quiet: true,
        allowPartialCorpus: true,
      }),
    ).toThrow(/no character rows/);
    expect(existsSync(headerCharScore)).toBe(false);

    // 3. Header-only quotation_info.csv
    const headerQuoteDir = createTempDir();
    const headerQuoteCorpus = join(headerQuoteDir, 'corpus');
    const headerQuoteScore = join(headerQuoteDir, '.scores', 'pdnc.json');
    mkdirSync(join(headerQuoteDir, '.scores'), { recursive: true });
    writeFileSync(headerQuoteScore, JSON.stringify({ stale: { value: 0.99, better: 'higher' } }));
    writeSyntheticNovel(headerQuoteCorpus, 'ClockworkHarbor', {
      text: '"Set sail."',
      characterRows: [`0,Captain Orlov,"{'Captain Orlov'}",M,major`],
      quotationRows: [],
    });
    expect(() =>
      runPdncScoring({
        corpusDir: headerQuoteCorpus,
        scoreFile: headerQuoteScore,
        quiet: true,
        allowPartialCorpus: true,
      }),
    ).toThrow(/no quotation rows/);
    expect(existsSync(headerQuoteScore)).toBe(false);

    // 4. Zero denominator in held-out split mapEdgeAgreement (all 28 novels present, held-out has 0 addressees & 0 map edges)
    const zeroDenomDir = createTempDir();
    const zeroDenomCorpus = join(zeroDenomDir, 'corpus');
    const zeroDenomScore = join(zeroDenomDir, '.scores', 'pdnc.json');
    mkdirSync(join(zeroDenomDir, '.scores'), { recursive: true });
    writeFileSync(zeroDenomScore, JSON.stringify({ stale: { value: 0.99, better: 'higher' } }));
    writeFullSynthetic28NovelCorpus(zeroDenomCorpus, { omitHeldOutAddressees: true });

    expect(() =>
      runPdncScoring({
        corpusDir: zeroDenomCorpus,
        scoreFile: zeroDenomScore,
        quiet: true,
        analyze: () => ({ characters: [], quotations: [] }),
      }),
    ).toThrow(/Invalid zero denominator for pdnc\.mapEdgeAgreement\.heldOut/);
    expect(existsSync(zeroDenomScore)).toBe(false);
  });

  it('completes cleanly in default strict mode on a complete 28-novel corpus via --import preload CLI', () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const scoreFile = join(dir, '.scores', 'pdnc.json');
    writeFullSynthetic28NovelCorpus(corpusDir);

    const res = spawnSync(
      process.execPath,
      ['--import', PRELOAD_SCRIPT, RUN_SCRIPT, '--corpus-dir', corpusDir, '--score-file', scoreFile],
      { cwd: dir, encoding: 'utf8' },
    );

    expect(res.status, res.stderr).toBe(0);
    expect(existsSync(scoreFile)).toBe(true);
    const parsed = JSON.parse(readFileSync(scoreFile, 'utf8')) as Record<
      string,
      { value: number; better: string }
    >;
    expect(parsed['pdnc.speakerAccuracy']).toBeDefined();
    expect(parsed['pdnc.speakerAccuracy.dev']).toBeDefined();
    expect(parsed['pdnc.speakerAccuracy.heldOut']).toBeDefined();
    for (const slug of EXPECTED_PDNC_NOVEL_SLUGS) {
      expect(parsed[`pdnc.speakerAccuracy.${slug}`]).toBeDefined();
    }
  });

  it('fails runPdncScoringWithAi before writing .scores/pdnc.json on missing/mismatched manifest, synthetic fixture provider, wrong provider, or mixed models', async () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const ch1 =
      'CHAPTER I\n\n' +
      'Captain Orlov stood beside Clara Vane on the pier. '.repeat(6) +
      '\n"Hold the lantern steady."\n\n';
    const ch2 =
      'CHAPTER II\n\n' +
      'Captain Orlov checked the brass compass beside Clara Vane. '.repeat(6) +
      '\n"We sail before dawn."\n';
    const novelText = ch1 + ch2;
    const q1Start = novelText.indexOf('Hold the lantern steady.');
    const q1End = q1Start + 'Hold the lantern steady.'.length;
    const q2Start = novelText.indexOf('We sail before dawn.');
    const q2End = q2Start + 'We sail before dawn.'.length;

    writeSyntheticNovel(corpusDir, 'ClockworkHarbor', {
      text: novelText,
      characterRows: [
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
      ],
      quotationRows: [
        `Q0,"Hold the lantern steady.","['Hold the lantern steady.']","[[${q1Start}, ${q1End}]]",Captain Orlov,"['Clara Vane']",Implicit,nan,[[]],[[]],[[]]`,
        `Q1,"We sail before dawn.","['We sail before dawn.']","[[${q2Start}, ${q2End}]]",Clara Vane,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
      ],
    });

    const makeProvider = (
      providerId: 'anthropic' | 'openai',
      modelName: string,
    ): AiProvider => ({
      id: providerId,
      displayName: `Stub ${providerId}`,
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        return {
          provider: providerId,
          model: modelName,
          source: 'ai',
          speakerSuggestions: [],
          characterSuggestions: [],
        };
      },
    });

    const seedValidAnthropic = async (targetDir: string) => {
      await recordPdncAiFixtures({
        corpusDir,
        fixturesDir: targetDir,
        providerId: 'anthropic',
        model: 'claude-sonnet-5-6',
        provider: makeProvider('anthropic', 'claude-sonnet-5-6'),
        quiet: true,
      });
    };

    const seedValidOpenAi = async (targetDir: string) => {
      await recordPdncAiFixtures({
        corpusDir,
        fixturesDir: join(targetDir, 'openai'),
        providerId: 'openai',
        model: 'gpt-4.1',
        provider: makeProvider('openai', 'gpt-4.1'),
        quiet: true,
      });
    };

    // 1. Missing manifest.json in default fixture directory
    const missingManifestDir = join(dir, 'missing-manifest');
    await seedValidAnthropic(missingManifestDir);
    rmSync(join(missingManifestDir, 'manifest.json'));
    const missingManifestScore = join(dir, 'missing-manifest.json');
    writeFileSync(missingManifestScore, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    await expect(
      runPdncScoringWithAi({
        corpusDir,
        fixturesDir: missingManifestDir,
        scoreFile: missingManifestScore,
        allowPartialCorpus: true,
        quiet: true,
      }),
    ).rejects.toThrow(/Missing PDNC fixture manifest/);
    expect(existsSync(missingManifestScore)).toBe(false);

    // 2. Mismatched manifest.json provider in default directory
    const wrongManifestDir = join(dir, 'wrong-manifest');
    await seedValidAnthropic(wrongManifestDir);
    const manifestObj = JSON.parse(readFileSync(join(wrongManifestDir, 'manifest.json'), 'utf8')) as {
      provider: string;
    };
    manifestObj.provider = 'openai';
    writeFileSync(join(wrongManifestDir, 'manifest.json'), JSON.stringify(manifestObj, null, 2) + '\n');
    const wrongManifestScore = join(dir, 'wrong-manifest.json');
    writeFileSync(wrongManifestScore, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    await expect(
      runPdncScoringWithAi({
        corpusDir,
        fixturesDir: wrongManifestDir,
        scoreFile: wrongManifestScore,
        allowPartialCorpus: true,
        quiet: true,
      }),
    ).rejects.toThrow(/provider mismatch/);
    expect(existsSync(wrongManifestScore)).toBe(false);

    // 3. Synthetic 'fixture' provider inside chapter response
    const syntheticChapterDir = join(dir, 'synthetic-chapter');
    await seedValidAnthropic(syntheticChapterDir);
    const synNovel = JSON.parse(
      readFileSync(join(syntheticChapterDir, 'ClockworkHarbor.json'), 'utf8'),
    ) as { chapters: Array<{ response: { provider: string } }> };
    synNovel.chapters[0]!.response.provider = 'fixture';
    writeFileSync(
      join(syntheticChapterDir, 'ClockworkHarbor.json'),
      JSON.stringify(synNovel, null, 2) + '\n',
    );
    const syntheticScore = join(dir, 'synthetic-chapter.json');
    writeFileSync(syntheticScore, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    await expect(
      runPdncScoringWithAi({
        corpusDir,
        fixturesDir: syntheticChapterDir,
        scoreFile: syntheticScore,
        allowPartialCorpus: true,
        quiet: true,
      }),
    ).rejects.toThrow(/not a selectable AI provider/);
    expect(existsSync(syntheticScore)).toBe(false);

    // 4. Mixed-model chapters in default directory
    const mixedModelDir = join(dir, 'mixed-model');
    await seedValidAnthropic(mixedModelDir);
    const mixedNovel = JSON.parse(
      readFileSync(join(mixedModelDir, 'ClockworkHarbor.json'), 'utf8'),
    ) as { chapters: Array<{ response: { model: string } }> };
    mixedNovel.chapters[1]!.response.model = 'claude-haiku-4-5';
    writeFileSync(
      join(mixedModelDir, 'ClockworkHarbor.json'),
      JSON.stringify(mixedNovel, null, 2) + '\n',
    );
    const mixedScore = join(dir, 'mixed-model.json');
    writeFileSync(mixedScore, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    await expect(
      runPdncScoringWithAi({
        corpusDir,
        fixturesDir: mixedModelDir,
        scoreFile: mixedScore,
        allowPartialCorpus: true,
        quiet: true,
      }),
    ).rejects.toThrow(/model mismatch/);
    expect(existsSync(mixedScore)).toBe(false);

    // 5. Per-provider subdirectory (openai/) with wrong provider response fails before writing score file
    const subWrongProviderDir = join(dir, 'sub-wrong-provider');
    await seedValidOpenAi(subWrongProviderDir);
    const subNovel = JSON.parse(
      readFileSync(join(subWrongProviderDir, 'openai', 'ClockworkHarbor.json'), 'utf8'),
    ) as { chapters: Array<{ response: { provider: string } }> };
    subNovel.chapters[0]!.response.provider = 'anthropic';
    writeFileSync(
      join(subWrongProviderDir, 'openai', 'ClockworkHarbor.json'),
      JSON.stringify(subNovel, null, 2) + '\n',
    );
    const subScore = join(dir, 'sub-wrong-provider.json');
    writeFileSync(subScore, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    await expect(
      runPdncScoringWithAi({
        corpusDir,
        fixturesDir: subWrongProviderDir,
        scoreFile: subScore,
        allowPartialCorpus: true,
        quiet: true,
      }),
    ).rejects.toThrow(/provider mismatch/);
    expect(existsSync(subScore)).toBe(false);
  });
});
