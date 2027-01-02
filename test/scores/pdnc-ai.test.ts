import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProviderError } from '../../src/ai/anthropic-provider.ts';
import type { AiProvider, AiStoryAnalysisRequest, AiStoryAnalysisResponse } from '../../src/ai/types.ts';
import type { AnalyzeStoryInput } from '../../src/analysis/types.ts';
import { HELD_OUT_NOVEL_SLUGS } from '../../scripts/check-pdnc-leakage.mjs';
import {
  assertFixtureContainsNoSecrets,
  buildPdncFixtureId,
  createPdncFixtureProviderForNovel,
  evaluateNovelWithAi,
  loadNovelAiFixtures,
  loadPdncFixtureManifest,
  parseNovelAiFixtureFile,
  parsePdncFixtureManifest,
  splitNovelIntoChapters,
  verifyFilesContainNoSecrets,
} from '../../scripts/pdnc-ai.mjs';
import {
  DEFAULT_RECORD_MAX_TOKENS,
  DEFAULT_RECORD_TIMEOUT_MS,
  ROADMAP_M4_AI_SCORE_CHECKED,
  ROADMAP_M4_AI_SCORE_UNCHECKED,
  ROADMAP_M5_MAP_AGREEMENT_CHECKED,
  ROADMAP_M5_MAP_AGREEMENT_UNCHECKED,
  parseRecordArgs,
  recordPdncAiFixtures,
  updateBaselineFromReplayedScores,
} from '../../scripts/pdnc-record-ai.mjs';
import {
  parseCharacterInfoCsv,
  parsePdncRunArgs,
  parseQuotationInfoCsv,
  roundScore,
  runPdncScoringWithAi,
} from '../../scripts/pdnc-run.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const RECORD_SCRIPT = join(REPO_ROOT, 'scripts', 'pdnc-record-ai.mjs');
const RUN_SCRIPT = join(REPO_ROOT, 'scripts', 'pdnc-run.mjs');
const CHECK_SCORES_SCRIPT = join(REPO_ROOT, 'scripts', 'check-scores.mjs');
const LIVE_WORKFLOW_PATH = join(REPO_ROOT, '.github', 'workflows', 'pdnc-ai-eval.yml');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-pdnc-ai-test-'));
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

describe('scripts/pdnc-ai.mjs chapter splitting and secret guard', () => {
  it('splits novels deterministically on chapter headings with contiguous coverage', () => {
    const ch1 = `CHAPTER I\n\n${'Captain Orlov watched the fog roll over the pier. '.repeat(10)}\n\n`;
    const ch2 = `CHAPTER II\n\n${'Clara Vane checked the brass compass on deck. '.repeat(10)}\n`;
    const novelText = ch1 + ch2;

    const chapters = splitNovelIntoChapters(novelText);
    expect(chapters).toHaveLength(2);
    expect(chapters[0]).toEqual({ chapter: 1, startOffset: 0, endOffset: ch1.length });
    expect(chapters[1]).toEqual({
      chapter: 2,
      startOffset: ch1.length,
      endOffset: novelText.length,
    });
    expect(novelText.slice(chapters[0]!.startOffset, chapters[0]!.endOffset)).toBe(ch1);
    expect(novelText.slice(chapters[1]!.startOffset, chapters[1]!.endOffset)).toBe(ch2);
  });

  it('splits oversized chapters at paragraph boundaries within maxChapterChars', () => {
    const para = 'The harbor bells rang softly in the dusk. '.repeat(10);
    const novelText = [para, para, para, para].join('\n\n');

    const chapters = splitNovelIntoChapters(novelText, { maxChapterChars: 600 });
    expect(chapters.length).toBeGreaterThan(1);
    expect(chapters[0]!.startOffset).toBe(0);
    expect(chapters[chapters.length - 1]!.endOffset).toBe(novelText.length);
    for (let i = 1; i < chapters.length; i += 1) {
      expect(chapters[i]!.startOffset).toBe(chapters[i - 1]!.endOffset);
    }
  });

  it('rejects any fixture payload containing an API key or secret header', () => {
    const dummyKey = ['sk', 'ant', 'placeholder1234'].join('-');
    expect(() => assertFixtureContainsNoSecrets(`{"note":"${dummyKey}"}`)).toThrow(
      /secret or API key pattern/i,
    );
    expect(() => assertFixtureContainsNoSecrets('{"header":"x-api-key"}')).toThrow(
      /secret or API key pattern/i,
    );
    expect(() => assertFixtureContainsNoSecrets('{"env":"ANTHROPIC_API_KEY"}')).toThrow(
      /secret or API key pattern/i,
    );
    expect(() => assertFixtureContainsNoSecrets('{"token":"live-secret-val"}', 'live-secret-val')).toThrow(
      /live API key/i,
    );
    expect(() => assertFixtureContainsNoSecrets('{"provider":"anthropic","source":"ai"}')).not.toThrow();
  });

  it('rejects malformed fixture files with clear schema errors', () => {
    expect(() => parseNovelAiFixtureFile('[]', 'bad.json')).toThrow(/expected a JSON object/);
    expect(() =>
      parseNovelAiFixtureFile(JSON.stringify({ schemaVersion: 99, novel: 'X', chapters: [] }), 'bad.json'),
    ).toThrow(/unsupported schemaVersion/);
    expect(() =>
      parseNovelAiFixtureFile(
        JSON.stringify({ schemaVersion: 1, novel: 'OtherNovel', chapters: [] }),
        'bad.json',
        'ExpectedNovel',
      ),
    ).toThrow(/novel slug mismatch/);
  });
});

describe('no-spoiler chapter-by-chapter PDNC AI evaluation', () => {
  it('sends strictly only text up to each chapter end; adding a later chapter never alters earlier requests', async () => {
    const ch1Text =
      'CHAPTER I\n\n' +
      'Captain Orlov stood beside Clara Vane on the pier. '.repeat(5) +
      '\n"Hold the lantern steady."\n"We sail before dawn."\n\n';
    const ch2Text =
      'CHAPTER II\n\n' +
      'Doctor Corvus arrived at midnight with a secret map of the hidden lighthouse. '.repeat(5) +
      '\n"The lighthouse is ours."\n';

    const q1Start = ch1Text.indexOf('Hold the lantern steady.');
    const q1End = q1Start + 'Hold the lantern steady.'.length;
    const q2Start = ch1Text.indexOf('We sail before dawn.');
    const q2End = q2Start + 'We sail before dawn.'.length;

    const { aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
        `2,Doctor Corvus,"{'Doctor Corvus', 'Corvus'}",M,minor`,
      ].join('\n'),
    );

    const ch1OnlyQuotes = parseQuotationInfoCsv(
      [
        'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
        `Q0,"Hold the lantern steady.","['Hold the lantern steady.']","[[${q1Start}, ${q1End}]]",Captain Orlov,"['Clara Vane']",Implicit,nan,[[]],[[]],[[]]`,
        `Q1,"We sail before dawn.","['We sail before dawn.']","[[${q2Start}, ${q2End}]]",Clara Vane,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
      ].join('\n'),
      aliasToCanonicalId,
    );

    const fullText = ch1Text + ch2Text;
    const q3Start = fullText.indexOf('The lighthouse is ours.');
    const q3End = q3Start + 'The lighthouse is ours.'.length;
    const fullQuotes = parseQuotationInfoCsv(
      [
        'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
        `Q0,"Hold the lantern steady.","['Hold the lantern steady.']","[[${q1Start}, ${q1End}]]",Captain Orlov,"['Clara Vane']",Implicit,nan,[[]],[[]],[[]]`,
        `Q1,"We sail before dawn.","['We sail before dawn.']","[[${q2Start}, ${q2End}]]",Clara Vane,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
        `Q2,"The lighthouse is ours.","['The lighthouse is ours.']","[[${q3Start}, ${q3End}]]",Doctor Corvus,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
      ].join('\n'),
      aliasToCanonicalId,
    );

    const seenKeysCh1Only: string[] = [];
    const seenRequestsCh1Only: AiStoryAnalysisRequest[] = [];
    const seenKeysFull: string[] = [];
    const seenRequestsFull: AiStoryAnalysisRequest[] = [];

    const stubProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Test Stub Provider',
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        return {
          provider: 'anthropic',
          model: 'test-model',
          source: 'ai',
          speakerSuggestions: [],
          characterSuggestions: [],
        };
      },
    };

    await evaluateNovelWithAi({
      slug: 'ClockworkHarbor',
      novelText: ch1Text,
      aliasToCanonicalId,
      quotations: ch1OnlyQuotes,
      provider: stubProvider,
      onChapter: (info) => {
        seenKeysCh1Only.push(info.requestKey);
        seenRequestsCh1Only.push(info.request);
      },
    });

    await evaluateNovelWithAi({
      slug: 'ClockworkHarbor',
      novelText: fullText,
      aliasToCanonicalId,
      quotations: fullQuotes,
      provider: stubProvider,
      onChapter: (info) => {
        seenKeysFull.push(info.requestKey);
        seenRequestsFull.push(info.request);
      },
    });

    // Chapter 1 request and requestKey must be byte-for-byte identical even when Chapter 2 exists.
    expect(seenKeysCh1Only).toHaveLength(1);
    expect(seenKeysFull).toHaveLength(2);
    expect(seenKeysFull[0]).toBe(seenKeysCh1Only[0]);
    expect(seenRequestsFull[0]).toEqual(seenRequestsCh1Only[0]);
    expect(seenRequestsFull[0]!.chapterTextUpToPosition).not.toContain('Doctor Corvus');
    expect(seenRequestsFull[0]!.chapterTextUpToPosition).not.toContain('hidden lighthouse');
    expect(JSON.stringify(seenRequestsFull[0]!.ruleBasedCharacters)).not.toContain('Corvus');
  });

  it('suppresses cross-scene adjacent-turn talks-to edges in chapter 2 while preserving same-scene edges', async () => {
    const ch1Text =
      'CHAPTER I\n\n' +
      'Captain Orlov stood beside Clara Vane and Doctor Corvus on the pier. '.repeat(4) +
      '\n"The harbor is quiet."\n\n';
    const ch2Text =
      'CHAPTER II\n\n' +
      'Captain Orlov checked the compass while Clara Vane watched the channel. ' +
      'Doctor Corvus waited near the lighthouse gate.\n' +
      '"Check the compass before we dock."\n' +
      '"The tide is turning fast."\n' +
      '* * *\n' +
      '"The beacon is dark tonight."\n';

    const fullText = ch1Text + ch2Text;
    const quoteSpecs = [
      { id: 'Q0', text: 'The harbor is quiet.', speaker: 'Clara Vane', addressees: '[]' },
      {
        id: 'Q1',
        text: 'Check the compass before we dock.',
        speaker: 'Clara Vane',
        addressees: "['Captain Orlov']",
      },
      {
        id: 'Q2',
        text: 'The tide is turning fast.',
        speaker: 'Captain Orlov',
        addressees: "['Clara Vane']",
      },
      { id: 'Q3', text: 'The beacon is dark tonight.', speaker: 'Doctor Corvus', addressees: '[]' },
    ];

    const { aliasToCanonicalId } = parseCharacterInfoCsv(
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
        `2,Doctor Corvus,"{'Doctor Corvus', 'Corvus'}",M,major`,
      ].join('\n'),
    );

    const quotations = parseQuotationInfoCsv(
      [
        'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionTextsList,mentionSpansList,mentionEntitiesList',
        ...quoteSpecs.map((spec) => {
          const start = fullText.indexOf(spec.text);
          const end = start + spec.text.length;
          return `${spec.id},"${spec.text}","['${spec.text}']","[[${start}, ${end}]]",${spec.speaker},"${spec.addressees}",Implicit,nan,[[]],[[]],[[]]`;
        }),
      ].join('\n'),
      aliasToCanonicalId,
    );

    const seenChapterStartOffsets: number[] = [];
    const seenChapter2Requests: AiStoryAnalysisRequest[] = [];

    const stubProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Multi-Chapter Scene-Break Stub',
      async suggestStoryAnalysis(req): Promise<AiStoryAnalysisResponse> {
        const byName = (needle: string) =>
          req.ruleBasedCharacters.find((c) => c.mainName.includes(needle))!;
        const speakerByQuoteId: Record<string, string> = {
          Q0: 'Clara',
          Q1: 'Clara',
          Q2: 'Orlov',
          Q3: 'Corvus',
        };
        const speakerSuggestions = (req.quotations ?? [])
          .filter((q) => speakerByQuoteId[q.id] !== undefined)
          .map((q) => {
            const character = byName(speakerByQuoteId[q.id]!);
            return {
              quoteId: q.id,
              speaker: character.mainName,
              characterId: character.id,
              confidence: 'high' as const,
            };
          });
        return {
          provider: 'anthropic',
          model: 'test-model',
          source: 'ai',
          speakerSuggestions,
          characterSuggestions: [],
        };
      },
    };

    const result = await evaluateNovelWithAi({
      slug: 'BeaconSceneBreak',
      novelText: fullText,
      aliasToCanonicalId,
      quotations,
      provider: stubProvider,
      onChapter: (info) => {
        seenChapterStartOffsets.push(info.startOffset);
        if (info.chapter === 2) {
          seenChapter2Requests.push(info.request);
        }
      },
    });

    // Ensure chapter 2 actually starts at a non-zero novel offset and keeps chapter-relative request spans.
    expect(seenChapterStartOffsets).toHaveLength(2);
    expect(seenChapterStartOffsets[1]).toBeGreaterThan(0);
    expect(seenChapter2Requests).toHaveLength(1);
    const ch2ReqQuotes = seenChapter2Requests[0]!.quotations ?? [];
    expect(ch2ReqQuotes).toHaveLength(3);
    expect(ch2ReqQuotes[0]!.spans[0]!.start).toBeLessThan(seenChapterStartOffsets[1]!);

    // Same-scene pair (Clara Vane <-> Captain Orlov) in chapter 2 must produce 1 edge,
    // while the cross-scene pair (Captain Orlov <-> Doctor Corvus) across '* * *' must be suppressed.
    expect(result.chaptersWithAi).toBe(2);
    expect(result.totalGtAddresseePairs).toBe(1);
    expect(result.agreeingMapEdges).toBe(1);
    expect(result.totalMapEdges).toBe(1);
    expect(result.mapEdgeAgreement).toBe(1);
  });
});

describe('end-to-end record -> fixture file -> offline replay -> score pipeline', () => {
  it('records synthetic sample fixtures, replays them offline with zero network calls, and raises AI speaker accuracy above rules', async () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const fixturesDir = join(dir, 'fixtures');
    const scoreFile = join(dir, '.scores', 'pdnc.json');
    const heldOutSlug = HELD_OUT_NOVEL_SLUGS[0]!;

    const devText =
      'CHAPTER I\n\n' +
      'Captain Orlov stood with Clara Vane on the pier. '.repeat(5) +
      '\n"Hold the lantern steady."\n"We sail before dawn."\n';
    const d0Start = devText.indexOf('Hold the lantern steady.');
    const d0End = d0Start + 'Hold the lantern steady.'.length;
    const d1Start = devText.indexOf('We sail before dawn.');
    const d1End = d1Start + 'We sail before dawn.'.length;

    writeSyntheticNovel(corpusDir, 'ClockworkHarbor', {
      text: devText,
      characterRows: [
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
      ],
      quotationRows: [
        `Q0,"Hold the lantern steady.","['Hold the lantern steady.']","[[${d0Start}, ${d0End}]]",Captain Orlov,"['Clara Vane']",Implicit,nan,[[]],[[]],[[]]`,
        `Q1,"We sail before dawn.","['We sail before dawn.']","[[${d1Start}, ${d1End}]]",Clara Vane,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
      ],
    });

    const heldOutText =
      'CHAPTER I\n\n' +
      'Doctor Corvus examined the brass astrolabe beside Inspector Hale. '.repeat(5) +
      '\n"The tide is turning."\n';
    const h0Start = heldOutText.indexOf('The tide is turning.');
    const h0End = h0Start + 'The tide is turning.'.length;

    writeSyntheticNovel(corpusDir, heldOutSlug, {
      text: heldOutText,
      characterRows: [
        `0,Doctor Corvus,"{'Doctor Corvus', 'Corvus'}",M,major`,
        `1,Inspector Hale,"{'Inspector Hale', 'Hale'}",M,major`,
      ],
      quotationRows: [
        `Q0,"The tide is turning.","['The tide is turning.']","[[${h0Start}, ${h0End}]]",Doctor Corvus,"['Inspector Hale']",Implicit,nan,[[]],[[]],[[]]`,
      ],
    });

    // Synthetic rule analyzer: discovers characters, leaves Q1 (dev) and Q0 (heldOut) unattributed.
    const syntheticAnalyze = ({ text, quotations = [] }: AnalyzeStoryInput) => {
      if (text.includes('Doctor Corvus')) {
        return {
          characters: [
            {
              id: 'char-corvus',
              mainName: 'Doctor Corvus',
              aliases: ['Corvus'],
              firstAppearanceOffset: 0,
              lastAppearanceOffset: 20,
              mentionCount: 5,
            },
          ],
          quotations: quotations.map((q) => ({ quoteId: q.id, speaker: null, characterId: null })),
        };
      }
      return {
        characters: [
          {
            id: 'char-orlov',
            mainName: 'Captain Orlov',
            aliases: ['Orlov'],
            firstAppearanceOffset: 0,
            lastAppearanceOffset: 20,
            mentionCount: 5,
          },
          {
            id: 'char-clara',
            mainName: 'Clara Vane',
            aliases: ['Clara'],
            firstAppearanceOffset: 25,
            lastAppearanceOffset: 40,
            mentionCount: 5,
          },
        ],
        quotations: quotations.map((q) =>
          q.id === 'Q0'
            ? { quoteId: 'Q0', speaker: 'Captain Orlov', characterId: 'char-orlov', confidence: 'high' as const }
            : { quoteId: q.id, speaker: null, characterId: null },
        ),
      };
    };

    // Fake model provider used only during the recording step (zero network).
    const fakeRecorderProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Fake Recorded Model',
      async suggestStoryAnalysis(request): Promise<AiStoryAnalysisResponse> {
        const speakerSuggestions = request.ruleBasedAttributions
          .filter((a) => a.characterId === null)
          .map((a) => {
            const clara = request.ruleBasedCharacters.find((c) => c.id === 'char-clara');
            const corvus = request.ruleBasedCharacters.find((c) => c.id === 'char-corvus');
            const target = clara ?? corvus ?? request.ruleBasedCharacters[0]!;
            return {
              quoteId: a.quoteId,
              speaker: target.mainName,
              characterId: target.id,
              confidence: 'high' as const,
              rationale: 'Contextual speaker attribution from chapter prefix.',
            };
          });
        return {
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          source: 'ai',
          speakerSuggestions,
          characterSuggestions: [],
        };
      },
    };

    // 1. Record fixtures into versioned JSON files.
    const recorded = await recordPdncAiFixtures({
      corpusDir,
      fixturesDir,
      model: 'claude-sonnet-5-6',
      provider: fakeRecorderProvider,
      analyze: syntheticAnalyze,
      recordedAt: '2026-01-01T00:00:00.000Z',
      quiet: true,
    });

    expect(recorded.skipped).toBe(false);
    expect(recorded.novelsRecorded).toBe(2);
    expect(recorded.chaptersRecorded).toBe(2);
    expect(existsSync(join(fixturesDir, 'manifest.json'))).toBe(true);
    expect(existsSync(join(fixturesDir, 'ClockworkHarbor.json'))).toBe(true);
    expect(existsSync(join(fixturesDir, `${heldOutSlug}.json`))).toBe(true);

    // Verify recorded fixture structure (keyed by novel, chapter, requestKey; no novel text or API key).
    const devFixture = loadNovelAiFixtures(fixturesDir, 'ClockworkHarbor');
    expect(devFixture?.chapters).toHaveLength(1);
    const chFixture = devFixture!.chapters[0]!;
    expect(chFixture.id).toBe(buildPdncFixtureId('ClockworkHarbor', 1, chFixture.requestKey));
    expect(readFileSync(join(fixturesDir, 'ClockworkHarbor.json'), 'utf8')).not.toContain(
      'Hold the lantern steady.',
    );

    // 2. Replay strictly offline with a network guard that fails any globalThis.fetch call.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('NETWORK GUARD: real network request attempted during offline fixture replay!');
    });

    try {
      const replay = await runPdncScoringWithAi({
        corpusDir,
        scoreFile,
        fixturesDir,
        strictFixtures: true,
        allowPartialCorpus: true,
        analyze: syntheticAnalyze,
        quiet: true,
      });

      expect(fetchSpy).not.toHaveBeenCalled();

      // Rule-based scores: dev = 1/2 (0.5), heldOut = 0/1 (0), overall = 1/3.
      expect(replay.scores['pdnc.speakerAccuracy.dev']!.value).toBe(0.5);
      expect(replay.scores['pdnc.speakerAccuracy.heldOut']!.value).toBe(0);
      expect(replay.scores['pdnc.speakerAccuracy']!.value).toBe(roundScore(1, 3));

      // AI-replayed scores: dev = 2/2 (1), heldOut = 1/1 (1), overall = 3/3 (1).
      expect(replay.scores['pdnc.speakerAccuracy.ai.dev']).toEqual({ value: 1, better: 'higher' });
      expect(replay.scores['pdnc.speakerAccuracy.ai.heldOut']).toEqual({ value: 1, better: 'higher' });
      expect(replay.scores['pdnc.speakerAccuracy.ai']).toEqual({ value: 1, better: 'higher' });
      expect(replay.aiTotals.overall.chaptersWithAi).toBe(2);
      expect(replay.aiTotals.overall.chaptersFallback).toBe(0);

      // Verify fixture provider returns null cleanly for an unrecorded novel.
      expect(createPdncFixtureProviderForNovel(fixturesDir, 'UnrecordedNovel')).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('CLI contracts, check-scores regression gate, and live workflow guardrails', () => {
  it('exits 0 with "skipped: no key" when ANTHROPIC_API_KEY is unset', () => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;

    const res = spawnSync(process.execPath, [RECORD_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env,
    });

    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('skipped: no key');
  });

  it('parses optional --fixtures-dir and --strict-fixtures flags in pdnc-run.mjs and pdnc-record-ai.mjs', () => {
    expect(parsePdncRunArgs(['--fixtures-dir', '/tmp/fx', '--strict-fixtures'])).toEqual({
      corpusDir: '.suites/pdnc/data',
      scoreFile: '.scores/pdnc.json',
      fixturesDir: '/tmp/fx',
      strictFixtures: true,
    });
    expect(parsePdncRunArgs(['--fixtures-dir=/tmp/fx2'])).toEqual({
      corpusDir: '.suites/pdnc/data',
      scoreFile: '.scores/pdnc.json',
      fixturesDir: '/tmp/fx2',
    });
    expect(parsePdncRunArgs(['--provider', 'openai', '--strict-fixtures'])).toEqual({
      corpusDir: '.suites/pdnc/data',
      scoreFile: '.scores/pdnc.json',
      providerId: 'openai',
      strictFixtures: true,
    });
    expect(parsePdncRunArgs(['--provider=google'])).toEqual({
      corpusDir: '.suites/pdnc/data',
      scoreFile: '.scores/pdnc.json',
      providerId: 'google',
    });
    expect(parsePdncRunArgs(['--allow-fixture-fallback', '--provider', 'openai'])).toEqual({
      corpusDir: '.suites/pdnc/data',
      scoreFile: '.scores/pdnc.json',
      allowFixtureFallback: true,
      providerId: 'openai',
    });
    expect(() => parsePdncRunArgs(['--strict-fixtures', '--allow-fixture-fallback'])).toThrow(
      /Cannot combine --strict-fixtures and --allow-fixture-fallback/,
    );
    expect(() => parsePdncRunArgs(['--provider'])).toThrow(/supported provider ID/);
    expect(() => parsePdncRunArgs(['--provider=bogus'])).toThrow(/supported provider ID/);
    expect(() => parsePdncRunArgs(['--fixtures-dir'])).toThrow(/requires a directory path/);

    expect(parseRecordArgs(['--novels', 'Emma,DaisyMiller', '--max-chapters', '2', '--resume'])).toMatchObject({
      novels: ['Emma', 'DaisyMiller'],
      maxChapters: 2,
      resume: true,
    });
    expect(parseRecordArgs([])).toMatchObject({ resume: false });
    expect(() => parseRecordArgs(['--max-chapters', '0'])).toThrow(/positive integer/);
    expect(() => parseRecordArgs(['--unknown'])).toThrow(/Unknown argument/);
  });

  it('runs pdnc-run.mjs CLI with --strict-fixtures and fails clearly when fixtures are missing', () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const scoreFile = join(dir, '.scores', 'pdnc.json');
    const fixturesDir = join(dir, 'empty-fixtures');
    mkdirSync(fixturesDir, { recursive: true });

    writeSyntheticNovel(corpusDir, 'ClockworkHarbor', {
      text: '"Set sail," said Captain Orlov.',
      characterRows: [`0,Captain Orlov,"{'Captain Orlov'}",M,major`],
      quotationRows: [
        `Q0,"Set sail,","['Set sail,']","[[1, 10]]",Captain Orlov,"[]",Explicit,said Orlov,[[]],[[]],[[]]`,
      ],
    });

    const res = spawnSync(
      process.execPath,
      [
        RUN_SCRIPT,
        '--corpus-dir',
        corpusDir,
        '--score-file',
        scoreFile,
        '--fixtures-dir',
        fixturesDir,
        '--strict-fixtures',
        '--allow-partial-corpus',
      ],
      { cwd: dir, encoding: 'utf8' },
    );

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('Missing recorded AI fixture');
  });

  it('causes check-scores.mjs to fail when pdnc.speakerAccuracy.ai drops below baseline', () => {
    const dir = createTempDir();
    mkdirSync(join(dir, 'scores'), { recursive: true });
    writeFileSync(
      join(dir, 'scores', 'baseline.json'),
      JSON.stringify({
        'pdnc.speakerAccuracy': { value: 0.56, better: 'higher' },
        'pdnc.speakerAccuracy.ai': { value: 0.72, better: 'higher' },
        'pdnc.speakerAccuracy.ai.dev': { value: 0.71, better: 'higher' },
        'pdnc.speakerAccuracy.ai.heldOut': { value: 0.78, better: 'higher' },
      }),
    );
    writeFileSync(
      join(dir, 'scores', 'latest.json'),
      JSON.stringify({
        'pdnc.speakerAccuracy': { value: 0.56, better: 'higher' },
        'pdnc.speakerAccuracy.ai': { value: 0.70, better: 'higher' },
        'pdnc.speakerAccuracy.ai.dev': { value: 0.71, better: 'higher' },
        'pdnc.speakerAccuracy.ai.heldOut': { value: 0.78, better: 'higher' },
      }),
    );

    const res = spawnSync(process.execPath, [CHECK_SCORES_SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).not.toBe(0);
    expect(res.stdout).toContain('FAIL pdnc.speakerAccuracy.ai');
  });

  it('configures .github/workflows/pdnc-ai-eval.yml as workflow_dispatch only, supports multi-provider selection, guards partial runs, and verifies secrets safely', () => {
    const workflow = readFileSync(LIVE_WORKFLOW_PATH, 'utf8');
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).not.toMatch(/^\s*pull_request:/m);
    expect(workflow).not.toMatch(/^\s*push:/m);
    expect(workflow).toMatch(/^permissions:\s*\{\}/m);
    expect(workflow).toContain('concurrency:');
    expect(workflow).not.toContain('persist-credentials: true');
    const checkoutSteps = workflow.match(/uses:\s*actions\/checkout@/g) ?? [];
    expect(checkoutSteps.length).toBeGreaterThanOrEqual(2);
    const persistFalseMatches = workflow.match(/persist-credentials:\s*false/g) ?? [];
    expect(persistFalseMatches).toHaveLength(checkoutSteps.length);
    for (const block of workflow.split(/(?=- uses:\s*actions\/checkout@)/).slice(1)) {
      const nextStep = block.slice(1).search(/\n\s*-\s+(?:name|uses):/);
      const checkoutStep = nextStep === -1 ? block : block.slice(0, nextStep + 1);
      expect(checkoutStep).toMatch(/persist-credentials:\s*false/);
    }
    expect(workflow).toContain('GITHUB_TOKEN: ${{ github.token }}');
    expect(workflow).not.toMatch(/(?:echo|printf)\s+.*\$\{?GITHUB_TOKEN/);
    expect(workflow).not.toMatch(/(?:echo|printf)\s+.*github\.token/);
    expect(workflow).toContain('git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic ${auth_header}" push origin');
    expect(workflow).toContain('skipped: no key');

    // Provider choice input with all 9 cloud providers and default anthropic; empty model default
    expect(workflow).toMatch(/^\s*provider:\s*$/m);
    expect(workflow).toMatch(/^\s*type:\s*choice\s*$/m);
    expect(workflow).toMatch(/^\s*default:\s*anthropic\s*$/m);
    for (const provider of [
      'anthropic',
      'openai',
      'google',
      'openrouter',
      'groq',
      'mistral',
      'deepseek',
      'xai',
      'together',
    ]) {
      expect(workflow).toMatch(new RegExp(`^\\s*-\\s+${provider}\\s*$`, 'm'));
    }
    expect(workflow).toMatch(/model:\s*\n(?:\s+.*\n)*?\s+default:\s*''/);

    // Secret-safe per-provider mapping: all provider secrets wired conditionally and never echoed
    for (const secretName of [
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'OPENROUTER_API_KEY',
      'GROQ_API_KEY',
      'MISTRAL_API_KEY',
      'DEEPSEEK_API_KEY',
      'XAI_API_KEY',
      'TOGETHER_API_KEY',
    ]) {
      expect(workflow).toContain(`secrets.${secretName}`);
      expect(workflow).not.toMatch(new RegExp(`(?:echo|printf)\\s+.*\\$\\{?${secretName}`));
      expect(workflow).not.toMatch(new RegExp(`(?:echo|printf)\\s+.*secrets\\.${secretName}`));
    }

    // Provider propagation and optional --model
    expect(workflow).toContain('args=(--provider "$EVAL_PROVIDER")');
    expect(workflow).toContain('args+=(--model "$EVAL_MODEL")');
    expect(workflow).toContain('npm run scores:pdnc -- --strict-fixtures --provider "$EVAL_PROVIDER"');
    expect(workflow).toContain(
      'npm run scores:pdnc -- --allow-fixture-fallback --provider "$EVAL_PROVIDER"',
    );

    // Partial-run guard: --apply-replayed-scores runs only when inputs.novels == ''
    expect(workflow).toContain("if: steps.check-key.outputs.has_key == 'true' && inputs.novels == ''");
    expect(workflow).toContain("if: steps.check-key.outputs.has_key == 'true' && inputs.novels != ''");
    expect(workflow).toContain('--apply-replayed-scores');
    expect(workflow).toContain('--provider "$EVAL_PROVIDER"');

    // Expanded --verify-no-secrets coverage in both live-eval and publish-fixtures
    expect(workflow.match(/--verify-no-secrets/g) ?? []).toHaveLength(2);
    expect(workflow.match(/--check-file ROADMAP\.md/g) ?? []).toHaveLength(2);
    expect(workflow).toContain('if [ -f .scores/pdnc.json ]; then');
    expect(workflow).toContain('--check-file .scores/pdnc.json');
    expect(workflow).toContain('if [ -f /tmp/pdnc-ai-artifact/.scores/pdnc.json ]; then');
    expect(workflow).toContain('--check-file /tmp/pdnc-ai-artifact/.scores/pdnc.json');
    expect(workflow).toContain('--check-file .scores/pdnc-ai-report.md');
    expect(workflow).toContain('--check-file /tmp/pdnc-ai-artifact/.scores/pdnc-ai-report.md');

    // Ensure contents: write is granted only to the final publish job
    const writeMatches = workflow.match(/contents:\s*write/g) ?? [];
    expect(writeMatches).toHaveLength(1);
    expect(workflow).toContain('actions/upload-artifact@');
    expect(workflow).toContain('actions/download-artifact@');
    expect(workflow).toContain('pdnc-ai-fixtures/${{ github.run_id }}');
    expect(workflow).toContain('timeout-minutes: 180');
    expect(workflow).toMatch(/^\s*resume:\s*$/m);
    expect(workflow).toContain('--resume');
    expect(workflow).not.toContain('gh pr create');
    expect(workflow).not.toContain('create-pull-request');

    // Secret-checked partial artifact retention on live-eval failure (always()),
    // while keeping publish-fixtures gated on live-eval success without always().
    expect(workflow).toContain('id: verify-no-secrets');
    expect(workflow).toContain("if: always() && steps.check-key.outputs.has_key == 'true'");
    expect(
      workflow.match(
        /if: always\(\) && steps\.check-key\.outputs\.has_key == 'true' && steps\.verify-no-secrets\.outcome == 'success'/g,
      ) ?? [],
    ).toHaveLength(2);
    expect(workflow).toContain('if-no-files-found: warn');
    expect(workflow).not.toContain('if-no-files-found: error');
    const publishSection = workflow.slice(workflow.indexOf('publish-fixtures:'));
    expect(publishSection).toContain("if: needs.live-eval.outputs.has_key == 'true'");
    expect(publishSection).not.toContain('always()');
  });

  it('passes verifyFilesContainNoSecrets on repository manifest, baseline, SCORES.md, and ROADMAP.md', () => {
    const manifestPath = join(REPO_ROOT, 'scores', 'fixtures', 'pdnc', 'manifest.json');
    const baselinePath = join(REPO_ROOT, 'scores', 'baseline.json');
    const scoresDocPath = join(REPO_ROOT, 'docs', 'SCORES.md');
    const roadmapPath = join(REPO_ROOT, 'ROADMAP.md');
    const result = verifyFilesContainNoSecrets([manifestPath, baselinePath, scoresDocPath, roadmapPath]);
    expect(result.filesChecked).toEqual([manifestPath, baselinePath, scoresDocPath, roadmapPath]);
  });

  it('passes explicit maxTokens (8192) and timeoutMs (90_000) overrides to Anthropic provider during recording', async () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const fixturesDir = join(dir, 'fixtures');
    const text =
      'CHAPTER I\n\nCaptain Orlov stood beside Clara Vane on the pier. '.repeat(5) +
      '\n"Hold the lantern steady."\n';
    const qStart = text.indexOf('Hold the lantern steady.');
    const qEnd = qStart + 'Hold the lantern steady.'.length;

    writeSyntheticNovel(corpusDir, 'ClockworkHarbor', {
      text,
      characterRows: [
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
      ],
      quotationRows: [
        `Q0,"Hold the lantern steady.","['Hold the lantern steady.']","[[${qStart}, ${qEnd}]]",Captain Orlov,"['Clara Vane']",Implicit,nan,[[]],[[]],[[]]`,
      ],
    });

    let capturedBody: Record<string, unknown> | null = null;
    const mockFetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const responsePayload: AiStoryAnalysisResponse = {
        provider: 'anthropic',
        model: 'claude-sonnet-5-6',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [],
      };
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            id: 'msg_record',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5-6',
            content: [{ type: 'text', text: JSON.stringify(responsePayload) }],
          }),
      } as Response;
    });

    expect(DEFAULT_RECORD_MAX_TOKENS).toBe(8192);
    expect(DEFAULT_RECORD_TIMEOUT_MS).toBe(90_000);

    const recorded = await recordPdncAiFixtures({
      corpusDir,
      fixturesDir,
      apiKey: 'sk-ant-test-record-overrides-1234',
      fetch: mockFetch,
      quiet: true,
    });

    expect(recorded.skipped).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!['max_tokens']).toBe(8192);
  });

  it('retries RATE_LIMIT, OVERLOADED, and TIMEOUT errors with bounded exponential backoff and fails immediately on non-retryable errors', async () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const fixturesDir = join(dir, 'fixtures');
    const text =
      'CHAPTER I\n\nCaptain Orlov stood beside Clara Vane on the pier. '.repeat(5) +
      '\n"Hold the lantern steady."\n';
    const qStart = text.indexOf('Hold the lantern steady.');
    const qEnd = qStart + 'Hold the lantern steady.'.length;

    writeSyntheticNovel(corpusDir, 'ClockworkHarbor', {
      text,
      characterRows: [
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
      ],
      quotationRows: [
        `Q0,"Hold the lantern steady.","['Hold the lantern steady.']","[[${qStart}, ${qEnd}]]",Captain Orlov,"['Clara Vane']",Implicit,nan,[[]],[[]],[[]]`,
      ],
    });

    const delays: number[] = [];
    let callCount = 0;
    const flakyProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Flaky Provider',
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        callCount += 1;
        if (callCount === 1) {
          throw new AnthropicProviderError('RATE_LIMIT', '429 rate limited', { status: 429 });
        }
        if (callCount === 2) {
          throw new AnthropicProviderError('OVERLOADED', '529 overloaded', { status: 529 });
        }
        if (callCount === 3) {
          throw new AnthropicProviderError('TIMEOUT', 'request timed out');
        }
        return {
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          source: 'ai',
          speakerSuggestions: [],
          characterSuggestions: [],
        };
      },
    };

    const recorded = await recordPdncAiFixtures({
      corpusDir,
      fixturesDir,
      provider: flakyProvider,
      maxRetries: 3,
      retryBaseDelayMs: 100,
      retryMaxDelayMs: 250,
      sleep: async (ms) => {
        delays.push(ms);
      },
      quiet: true,
    });

    expect(recorded.skipped).toBe(false);
    expect(callCount).toBe(4);
    expect(delays).toEqual([100, 200, 250]);

    // Non-retryable error (BAD_KEY) must not retry
    let badKeyCalls = 0;
    const badKeyProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Bad Key Provider',
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        badKeyCalls += 1;
        throw new AnthropicProviderError('BAD_KEY', '401 invalid key', { status: 401 });
      },
    };

    await expect(
      recordPdncAiFixtures({
        corpusDir,
        fixturesDir: join(dir, 'fixtures-bad-key'),
        provider: badKeyProvider,
        maxRetries: 3,
        retryBaseDelayMs: 10,
        sleep: async () => {},
        quiet: true,
      }),
    ).rejects.toMatchObject({ code: 'BAD_KEY' });
    expect(badKeyCalls).toBe(1);

    // INVALID_RESPONSE and OFFLINE are retried up to maxRetries, while AI_DISABLED fails fast
    const transientDelays: number[] = [];
    let transientCalls = 0;
    const transientProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Transient Truncation/Offline Provider',
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        transientCalls += 1;
        if (transientCalls === 1) {
          throw new AnthropicProviderError('INVALID_RESPONSE', 'truncated JSON response');
        }
        if (transientCalls === 2) {
          throw new AnthropicProviderError('OFFLINE', 'transient network blip');
        }
        return {
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          source: 'ai',
          speakerSuggestions: [],
          characterSuggestions: [],
        };
      },
    };

    const transientRecorded = await recordPdncAiFixtures({
      corpusDir,
      fixturesDir: join(dir, 'fixtures-transient'),
      provider: transientProvider,
      maxRetries: 3,
      retryBaseDelayMs: 50,
      retryMaxDelayMs: 200,
      sleep: async (ms) => {
        transientDelays.push(ms);
      },
      quiet: true,
    });
    expect(transientRecorded.skipped).toBe(false);
    expect(transientCalls).toBe(3);
    expect(transientDelays).toEqual([50, 100]);

    let disabledCalls = 0;
    const disabledProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Disabled Provider',
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        disabledCalls += 1;
        throw new AnthropicProviderError('AI_DISABLED', 'AI assistance is turned off');
      },
    };
    await expect(
      recordPdncAiFixtures({
        corpusDir,
        fixturesDir: join(dir, 'fixtures-disabled'),
        provider: disabledProvider,
        maxRetries: 3,
        retryBaseDelayMs: 10,
        sleep: async () => {},
        quiet: true,
      }),
    ).rejects.toMatchObject({ code: 'AI_DISABLED' });
    expect(disabledCalls).toBe(1);
  });

  it('reloads existing valid fixtures and skips already-recorded chapters when --resume is enabled', async () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const fixturesDir = join(dir, 'fixtures');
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

    // First run records only chapter 1 (--max-chapters 1)
    let firstRunCalls = 0;
    const provider1: AiProvider = {
      id: 'anthropic',
      displayName: 'Run 1 Provider',
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        firstRunCalls += 1;
        return {
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          source: 'ai',
          speakerSuggestions: [],
          characterSuggestions: [],
        };
      },
    };

    const first = await recordPdncAiFixtures({
      corpusDir,
      fixturesDir,
      provider: provider1,
      maxChapters: 1,
      quiet: true,
    });
    expect(first.chaptersRecorded).toBe(1);
    expect(first.chaptersSkipped).toBe(0);
    expect(firstRunCalls).toBe(1);

    // Second run with resume: true covers both chapters, skipping chapter 1 and calling provider only for chapter 2
    let secondRunCalls = 0;
    const provider2: AiProvider = {
      id: 'anthropic',
      displayName: 'Run 2 Provider',
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        secondRunCalls += 1;
        return {
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          source: 'ai',
          speakerSuggestions: [],
          characterSuggestions: [],
        };
      },
    };

    const resumed = await recordPdncAiFixtures({
      corpusDir,
      fixturesDir,
      provider: provider2,
      resume: true,
      quiet: true,
    });
    expect(resumed.chaptersRecorded).toBe(2);
    expect(resumed.chaptersSkipped).toBe(1);
    expect(secondRunCalls).toBe(1);

    const loaded = loadNovelAiFixtures(fixturesDir, 'ClockworkHarbor');
    expect(loaded?.chapters).toHaveLength(2);
  });
});

describe('recorder baseline update, ROADMAP ticking, and pre-commit secret verification', () => {
  function createMinimalBaseline(overrides: Record<string, number> = {}) {
    const defaults: Record<string, number> = {
      'pdnc.speakerAccuracy': 0.56,
      'pdnc.speakerAccuracy.dev': 0.55,
      'pdnc.speakerAccuracy.heldOut': 0.70,
      'pdnc.speakerAccuracy.ai': 0.56,
      'pdnc.speakerAccuracy.ai.dev': 0.55,
      'pdnc.speakerAccuracy.ai.heldOut': 0.70,
      'pdnc.characterRecall': 0.66,
      'pdnc.characterRecall.dev': 0.67,
      'pdnc.characterRecall.heldOut': 0.62,
      'pdnc.characterPrecision': 0.25,
      'pdnc.characterPrecision.dev': 0.24,
      'pdnc.characterPrecision.heldOut': 0.35,
      'pdnc.characterF1': 0.36,
      'pdnc.characterF1.dev': 0.35,
      'pdnc.characterF1.heldOut': 0.45,
      'pdnc.mapEdgeAgreement': 0.26,
      'pdnc.mapEdgeAgreement.dev': 0.27,
      'pdnc.mapEdgeAgreement.heldOut': 0.21,
      'pdnc.speakerAccuracy.ClockworkHarbor': 0.55,
      [`pdnc.speakerAccuracy.${HELD_OUT_NOVEL_SLUGS[0]!}`]: 0.70,
      ...overrides,
    };
    return Object.fromEntries(
      Object.entries(defaults).map(([k, value]) => [k, { value, better: 'higher' as const }]),
    );
  }

  function setupUpdateWorkspace(
    baselineOverrides: Record<string, number>,
    replayedOverrides: Record<string, number>,
  ) {
    const dir = createTempDir();
    mkdirSync(join(dir, 'scores'), { recursive: true });
    mkdirSync(join(dir, '.scores'), { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });

    const baselinePath = join(dir, 'scores', 'baseline.json');
    const replayedPath = join(dir, '.scores', 'pdnc.json');
    const scoresDocPath = join(dir, 'docs', 'SCORES.md');
    const roadmapPath = join(dir, 'ROADMAP.md');
    const stepSummaryPath = join(dir, 'step-summary.md');

    const baselineRaw = JSON.stringify(createMinimalBaseline(baselineOverrides), null, 2) + '\n';
    writeFileSync(baselinePath, baselineRaw);
    writeFileSync(
      replayedPath,
      JSON.stringify(createMinimalBaseline(replayedOverrides), null, 2) + '\n',
    );
    writeFileSync(scoresDocPath, '# Scores\n');
    writeFileSync(
      roadmapPath,
      `# Roadmap\n\n## M4\n\n${ROADMAP_M4_AI_SCORE_UNCHECKED}\n`,
    );

    return { dir, baselinePath, replayedPath, scoresDocPath, roadmapPath, stepSummaryPath, baselineRaw };
  }

  it('leaves baseline, SCORES.md, and ROADMAP.md unchanged and writes clearly to step summary when AI overall is not above rule-based', () => {
    const ws = setupUpdateWorkspace(
      {},
      {
        'pdnc.speakerAccuracy.ai': 0.56,
        'pdnc.speakerAccuracy.ai.dev': 0.55,
        'pdnc.speakerAccuracy.ai.heldOut': 0.70,
      },
    );

    const res = updateBaselineFromReplayedScores({
      cwd: ws.dir,
      stepSummaryPath: ws.stepSummaryPath,
      quiet: true,
    });

    expect(res.aiAboveRuleOverall).toBe(false);
    expect(res.updatedBaseline).toBe(false);
    expect(res.updatedScoresDoc).toBe(false);
    expect(res.tickedRoadmap).toBe(false);
    expect(readFileSync(ws.baselinePath, 'utf8')).toBe(ws.baselineRaw);
    expect(readFileSync(ws.scoresDocPath, 'utf8')).toBe('# Scores\n');
    expect(readFileSync(ws.roadmapPath, 'utf8')).toContain(ROADMAP_M4_AI_SCORE_UNCHECKED);
    expect(readFileSync(ws.stepSummaryPath, 'utf8')).toContain('not above the rule-based');
  });

  it('never lowers an existing baseline score and leaves ROADMAP unticked when only one split beats rule-based', () => {
    const ws = setupUpdateWorkspace(
      {
        'pdnc.speakerAccuracy.ai': 0.60,
        'pdnc.speakerAccuracy.ai.dev': 0.59,
        'pdnc.speakerAccuracy.ai.heldOut': 0.74,
      },
      {
        // Overall and dev improve, but heldOut is below both rule-based (0.70) and baseline (0.74).
        'pdnc.speakerAccuracy.ai': 0.65,
        'pdnc.speakerAccuracy.ai.dev': 0.66,
        'pdnc.speakerAccuracy.ai.heldOut': 0.68,
      },
    );

    const res = updateBaselineFromReplayedScores({
      cwd: ws.dir,
      stepSummaryPath: ws.stepSummaryPath,
      quiet: true,
    });

    expect(res.aiAboveRuleOverall).toBe(true);
    expect(res.aiAboveRuleDev).toBe(true);
    expect(res.aiAboveRuleHeldOut).toBe(false);
    expect(res.updatedBaseline).toBe(true);
    expect(res.tickedRoadmap).toBe(false);

    const updatedBaseline = JSON.parse(readFileSync(ws.baselinePath, 'utf8')) as Record<
      string,
      { value: number }
    >;
    expect(updatedBaseline['pdnc.speakerAccuracy.ai']!.value).toBe(0.65);
    expect(updatedBaseline['pdnc.speakerAccuracy.ai.dev']!.value).toBe(0.66);
    // Must NEVER lower heldOut from 0.74 to 0.68.
    expect(updatedBaseline['pdnc.speakerAccuracy.ai.heldOut']!.value).toBe(0.74);
    // SCORES.md regenerated with the updated baseline.
    expect(readFileSync(ws.scoresDocPath, 'utf8')).toContain('Speaker Accuracy (AI)');
    // ROADMAP.md M4 score box stays unticked because heldOut did not beat rule-based.
    expect(readFileSync(ws.roadmapPath, 'utf8')).toContain(ROADMAP_M4_AI_SCORE_UNCHECKED);
  });

  it('raises baseline scores, regenerates SCORES.md, and ticks ROADMAP.md only when AI beats rule-based on both dev and held-out', () => {
    const ws = setupUpdateWorkspace(
      {},
      {
        'pdnc.speakerAccuracy.ai': 0.72,
        'pdnc.speakerAccuracy.ai.dev': 0.71,
        'pdnc.speakerAccuracy.ai.heldOut': 0.78,
      },
    );

    const res = updateBaselineFromReplayedScores({
      cwd: ws.dir,
      stepSummaryPath: ws.stepSummaryPath,
      quiet: true,
    });

    expect(res.aiAboveRuleOverall).toBe(true);
    expect(res.aiAboveRuleDev).toBe(true);
    expect(res.aiAboveRuleHeldOut).toBe(true);
    expect(res.updatedBaseline).toBe(true);
    expect(res.tickedRoadmap).toBe(true);

    const updatedBaseline = JSON.parse(readFileSync(ws.baselinePath, 'utf8')) as Record<
      string,
      { value: number }
    >;
    expect(updatedBaseline['pdnc.speakerAccuracy.ai']!.value).toBe(0.72);
    expect(updatedBaseline['pdnc.speakerAccuracy.ai.dev']!.value).toBe(0.71);
    expect(updatedBaseline['pdnc.speakerAccuracy.ai.heldOut']!.value).toBe(0.78);
    expect(readFileSync(ws.scoresDocPath, 'utf8')).toContain('72.0%');
    expect(readFileSync(ws.roadmapPath, 'utf8')).toContain(ROADMAP_M4_AI_SCORE_CHECKED);
    expect(readFileSync(ws.roadmapPath, 'utf8')).not.toContain(ROADMAP_M4_AI_SCORE_UNCHECKED);
  });

  it('verifies every file in fixtures directory with assertFixtureContainsNoSecrets and fails on any secret', () => {
    const dir = createTempDir();
    const fixturesDir = join(dir, 'fixtures');
    mkdirSync(fixturesDir, { recursive: true });
    writeFileSync(join(fixturesDir, 'manifest.json'), JSON.stringify({ schemaVersion: 1, novels: {} }));
    writeFileSync(join(fixturesDir, 'ClockworkHarbor.json'), JSON.stringify({ schemaVersion: 1, chapters: [] }));

    const clean = verifyFilesContainNoSecrets([fixturesDir]);
    expect(clean.filesChecked).toHaveLength(2);

    const dummyKey = ['sk', 'ant', 'placeholder9999'].join('-');
    writeFileSync(join(fixturesDir, 'Leaky.json'), JSON.stringify({ leak: dummyKey }));
    expect(() => verifyFilesContainNoSecrets([fixturesDir])).toThrow(/Leaky\.json/);
  });

  it('raises pdnc.mapEdgeAgreement.ai metrics and ticks M5 roadmap box only when both dev and held-out reach >= 70%', () => {
    const ws = setupUpdateWorkspace(
      {
        'pdnc.mapEdgeAgreement.ai': 0.30,
        'pdnc.mapEdgeAgreement.ai.dev': 0.31,
        'pdnc.mapEdgeAgreement.ai.heldOut': 0.25,
      },
      {
        'pdnc.mapEdgeAgreement.ai': 0.72,
        'pdnc.mapEdgeAgreement.ai.dev': 0.71,
        'pdnc.mapEdgeAgreement.ai.heldOut': 0.74,
      },
    );
    writeFileSync(
      ws.roadmapPath,
      `# Roadmap\n\n## M4\n\n${ROADMAP_M4_AI_SCORE_UNCHECKED}\n\n## M5\n\n${ROADMAP_M5_MAP_AGREEMENT_UNCHECKED}\n`,
    );

    const res = updateBaselineFromReplayedScores({
      cwd: ws.dir,
      stepSummaryPath: ws.stepSummaryPath,
      quiet: true,
    });

    expect(res.updatedBaseline).toBe(true);
    expect(res.tickedRoadmap).toBe(true);
    const updatedBaseline = JSON.parse(readFileSync(ws.baselinePath, 'utf8')) as Record<
      string,
      { value: number }
    >;
    expect(updatedBaseline['pdnc.mapEdgeAgreement.ai']!.value).toBe(0.72);
    expect(updatedBaseline['pdnc.mapEdgeAgreement.ai.dev']!.value).toBe(0.71);
    expect(updatedBaseline['pdnc.mapEdgeAgreement.ai.heldOut']!.value).toBe(0.74);
    expect(readFileSync(ws.scoresDocPath, 'utf8')).toContain('Map Edge Agreement (AI)');
    expect(readFileSync(ws.roadmapPath, 'utf8')).toContain(ROADMAP_M5_MAP_AGREEMENT_CHECKED);
    expect(readFileSync(ws.roadmapPath, 'utf8')).not.toContain(ROADMAP_M5_MAP_AGREEMENT_UNCHECKED);
    // M4 stays unticked because speakerAccuracy.ai did not beat rule-based
    expect(readFileSync(ws.roadmapPath, 'utf8')).toContain(ROADMAP_M4_AI_SCORE_UNCHECKED);
  });

  it('writes missing emitted AI metrics to baseline even when a group does not beat rule-based, without lowering existing values or falsely ticking ROADMAP.md', () => {
    const ws = setupUpdateWorkspace(
      {
        // Baseline has speakerAccuracy.ai* already, but is missing mapEdgeAgreement.ai*
        'pdnc.speakerAccuracy.ai': 0.60,
        'pdnc.speakerAccuracy.ai.dev': 0.59,
        'pdnc.speakerAccuracy.ai.heldOut': 0.72,
      },
      {
        // Speaker AI is lower than existing baseline (0.58 < 0.60) and below rule on heldOut;
        // Map AI is emitted for the first time and is below rule-based (0.22 < 0.26).
        'pdnc.speakerAccuracy.ai': 0.58,
        'pdnc.speakerAccuracy.ai.dev': 0.57,
        'pdnc.speakerAccuracy.ai.heldOut': 0.69,
        'pdnc.mapEdgeAgreement.ai': 0.22,
        'pdnc.mapEdgeAgreement.ai.dev': 0.23,
        'pdnc.mapEdgeAgreement.ai.heldOut': 0.19,
      },
    );

    const res = updateBaselineFromReplayedScores({
      cwd: ws.dir,
      stepSummaryPath: ws.stepSummaryPath,
      quiet: true,
    });

    expect(res.updatedBaseline).toBe(true);
    expect(res.updatedScoresDoc).toBe(true);
    expect(res.tickedRoadmap).toBe(false);

    const updatedBaseline = JSON.parse(readFileSync(ws.baselinePath, 'utf8')) as Record<
      string,
      { value: number }
    >;
    // Existing speakerAccuracy.ai* values must NEVER be lowered
    expect(updatedBaseline['pdnc.speakerAccuracy.ai']!.value).toBe(0.60);
    expect(updatedBaseline['pdnc.speakerAccuracy.ai.dev']!.value).toBe(0.59);
    expect(updatedBaseline['pdnc.speakerAccuracy.ai.heldOut']!.value).toBe(0.72);
    // Missing mapEdgeAgreement.ai* values ARE emitted so strict scores:check passes
    expect(updatedBaseline['pdnc.mapEdgeAgreement.ai']!.value).toBe(0.22);
    expect(updatedBaseline['pdnc.mapEdgeAgreement.ai.dev']!.value).toBe(0.23);
    expect(updatedBaseline['pdnc.mapEdgeAgreement.ai.heldOut']!.value).toBe(0.19);
    // ROADMAP.md M4 remains unticked
    expect(readFileSync(ws.roadmapPath, 'utf8')).toContain(ROADMAP_M4_AI_SCORE_UNCHECKED);
    expect(readFileSync(ws.scoresDocPath, 'utf8')).toContain('Map Edge Agreement (AI)');
  });

  it('replays AI addressee suggestions to improve pdnc.mapEdgeAgreement.ai in runPdncScoringWithAi', async () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const fixturesDir = join(dir, 'fixtures');
    const slug = 'HarborExchange';
    const novelDir = join(corpusDir, slug);
    mkdirSync(novelDir, { recursive: true });

    const novelText = [
      'Chapter 1',
      '',
      'Clara Vance, Julian Novak, and Captain Orlov waited on the stone quay.',
      'Clara Vance nodded to Julian Novak while Captain Orlov checked the ropes.',
      '"Check the rigging."',
      '"The wind is rising."',
    ].join('\n');

    writeFileSync(join(novelDir, 'novel_text.txt'), novelText);
    writeFileSync(
      join(novelDir, 'character_info.csv'),
      [
        'Main Name,Aliases,Category',
        'Clara Vance,"Clara Vance;Clara",major',
        'Julian Novak,"Julian Novak;Julian",major',
        'Captain Orlov,"Captain Orlov;Orlov",major',
      ].join('\n'),
    );
    const q1 = '"Check the rigging."';
    const q2 = '"The wind is rising."';
    const q1Start = novelText.indexOf(q1);
    const q2Start = novelText.indexOf(q2);
    writeFileSync(
      join(novelDir, 'quotation_info.csv'),
      [
        'quoteID,quoteText,subQuotationList,quoteByteSpans,speaker,addressees,quoteType,referringExpression,mentionByteSpans',
        `Q0,"${q1.replaceAll('"', '""')}","['Check the rigging.']","[[${q1Start}, ${q1Start + q1.length}]]",Clara Vance,"['Captain Orlov']",Explicit,,`,
        `Q1,"${q2.replaceAll('"', '""')}","['The wind is rising.']","[[${q2Start}, ${q2Start + q2.length}]]",Captain Orlov,"['Clara Vance']",Explicit,,`,
      ].join('\n'),
    );

    const mockProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Mock Addressee Provider',
      suggestStoryAnalysis: async (req: AiStoryAnalysisRequest): Promise<AiStoryAnalysisResponse> => {
        const clara = req.ruleBasedCharacters.find((c) => c.mainName.includes('Clara'))!;
        const orlov = req.ruleBasedCharacters.find((c) => c.mainName.includes('Orlov'))!;
        const quotes = req.quotations ?? [];
        return {
          provider: 'anthropic',
          model: 'claude-sonnet-5-6',
          source: 'ai',
          speakerSuggestions: [
            {
              quoteId: quotes[0]!.id,
              speaker: clara.mainName,
              characterId: clara.id,
              confidence: 'high',
              addressee: orlov.mainName,
              addresseeCharacterId: orlov.id,
              addresseeConfidence: 'high',
            },
            {
              quoteId: quotes[1]!.id,
              speaker: orlov.mainName,
              characterId: orlov.id,
              confidence: 'high',
              addressee: clara.mainName,
              addresseeCharacterId: clara.id,
              addresseeConfidence: 'high',
            },
          ],
          characterSuggestions: [],
        };
      },
    };

    const recorded = await recordPdncAiFixtures({
      corpusDir,
      fixturesDir,
      provider: mockProvider,
      quiet: true,
    });
    expect(recorded.skipped).toBe(false);
    expect(recorded.summary?.mapEdgeAgreement?.overall).toBeGreaterThan(0);

    const replayed = await runPdncScoringWithAi({
      corpusDir,
      fixturesDir,
      scoreFile: join(dir, 'out.json'),
      strictFixtures: true,
      allowPartialCorpus: true,
      quiet: true,
    });
    expect(replayed.scores['pdnc.mapEdgeAgreement.ai']?.value).toBeGreaterThan(
      replayed.scores['pdnc.mapEdgeAgreement']?.value ?? 0,
    );
    expect(replayed.scores['pdnc.mapEdgeAgreement.ai.dev']?.value).toBe(
      replayed.scores['pdnc.mapEdgeAgreement.ai']?.value,
    );
  });

  it('supports recording and replaying per-provider fixtures (OpenAI, Gemini) without altering rule-based or Anthropic scores', async () => {
    // Secret scrubbing catches OpenAI, Gemini, Groq, xAI, and header patterns
    const fakeOpenAiKey = ['sk', 'proj', '0'.repeat(12)].join('-');
    const fakeGeminiKey = ['AIza', 'Sy', '0'.repeat(24)].join('');
    expect(() => assertFixtureContainsNoSecrets(JSON.stringify({ key: fakeOpenAiKey }))).toThrow();
    expect(() => assertFixtureContainsNoSecrets(JSON.stringify({ key: fakeGeminiKey }))).toThrow();
    expect(() => assertFixtureContainsNoSecrets('{"header":"x-goog-api-key"}')).toThrow();
    expect(() => assertFixtureContainsNoSecrets('{"header":"Authorization: Bearer secret"}')).toThrow();

    // CLI arg parsing for --provider, --local-host, --local-port
    const openAiArgs = parseRecordArgs(['--provider', 'openai']);
    expect(openAiArgs.providerId).toBe('openai');
    expect(openAiArgs.fixturesDir).toBe(join('scores/fixtures/pdnc', 'openai'));
    expect(openAiArgs.model).toBe('gpt-4.1');

    const localArgs = parseRecordArgs(['--provider=local', '--local-host=127.0.0.1', '--local-port=1234']);
    expect(localArgs.providerId).toBe('local');
    expect(localArgs.localHost).toBe('127.0.0.1');
    expect(localArgs.localPort).toBe(1234);

    // Record OpenAI fixtures into fixturesDir/openai using a mocked OpenAI fetch
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const fixturesDir = join(dir, 'fixtures');
    const q1 = '"Check the compass," said Clara Vane.';
    const q2 = '"Steady north," replied Captain Orlov.';
    const text = `CHAPTER I\n\nClara Vane stood beside Captain Orlov.\n\n${q1}\n\n${q2}\n`;
    const q1Start = text.indexOf('"Check the compass,"');
    const q1End = q1Start + '"Check the compass,"'.length;
    const q2Start = text.indexOf('"Steady north,"');
    const q2End = q2Start + '"Steady north,"'.length;

    writeSyntheticNovel(corpusDir, 'MultiProviderTestNovel', {
      text,
      characterRows: [
        'c1,Clara Vane,"[\'Clara Vane\', \'Clara\']",F,major',
        'c2,Captain Orlov,"[\'Captain Orlov\', \'Orlov\']",M,major',
      ],
      quotationRows: [
        `Q1,"Check the compass,",[],"[[${q1Start}, ${q1End}]]",Clara Vane,"['Captain Orlov']",Explicit,,[],[],[]`,
        `Q2,"Steady north,",[],"[[${q2Start}, ${q2End}]]",Captain Orlov,"['Clara Vane']",Explicit,,[],[],[]`,
      ],
    });

    const mockOpenAiFetch: typeof fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ content?: string }>;
      };
      const userPrompt = body.messages?.[1]?.content ?? '';
      const qIds = Array.from(userPrompt.matchAll(/"id":\s*"(q-\d+)"/g)).map((m) => m[1]!);
      const responseObj = {
        provider: 'openai',
        model: 'gpt-4.1-mini',
        source: 'ai',
        speakerSuggestions: [
          {
            quoteId: qIds[0] ?? 'q-1',
            speaker: 'Clara Vane',
            characterId: null,
            confidence: 'high',
            addressee: 'Captain Orlov',
            addresseeCharacterId: null,
            addresseeConfidence: 'high',
          },
          {
            quoteId: qIds[1] ?? 'q-2',
            speaker: 'Captain Orlov',
            characterId: null,
            confidence: 'high',
            addressee: 'Clara Vane',
            addresseeCharacterId: null,
            addresseeConfidence: 'high',
          },
        ],
        characterSuggestions: [],
      };
      return new Response(
        JSON.stringify({
          model: 'gpt-4.1-mini',
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(responseObj) } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const recorded = await recordPdncAiFixtures({
      corpusDir,
      providerId: 'openai',
      model: 'gpt-4.1-mini',
      fixturesDir: join(fixturesDir, 'openai'),
      apiKey: ['test', 'key', 'pdnc', 'openai'].join('-'),
      fetch: mockOpenAiFetch,
      quiet: true,
    });
    expect(recorded.skipped).toBe(false);
    expect(recorded.chaptersRecorded).toBeGreaterThan(0);

    // Replay corpus: emits per-provider metrics alongside rule-based metrics, omitting unbacked default AI metrics
    const replayed = await runPdncScoringWithAi({
      corpusDir,
      fixturesDir,
      scoreFile: join(dir, 'scores.json'),
      allowPartialCorpus: true,
      quiet: true,
    });
    expect(replayed.scores['pdnc.speakerAccuracy.ai.openai']?.value).toBe(1);
    expect(replayed.scores['pdnc.speakerAccuracy.ai.openai.dev']?.value).toBe(1);
    expect(replayed.scores['pdnc.mapEdgeAgreement.ai.openai']?.value).toBeGreaterThan(0);
    // Default Anthropic AI metrics are omitted when root fixturesDir has zero recorded Anthropic fixtures
    expect(replayed.scores['pdnc.speakerAccuracy.ai']).toBeUndefined();
    expect(replayed.scores['pdnc.speakerAccuracy.ai.dev']).toBeUndefined();
    expect(replayed.scores['pdnc.speakerAccuracy.ai.heldOut']).toBeUndefined();
    expect(replayed.scores['pdnc.mapEdgeAgreement.ai']).toBeUndefined();
    expect(replayed.scores['pdnc.mapEdgeAgreement.ai.dev']).toBeUndefined();
    expect(replayed.scores['pdnc.mapEdgeAgreement.ai.heldOut']).toBeUndefined();
  });

  it('enforces strict replay by default for every recorded provider, supports --allow-fixture-fallback, and writes .scores/pdnc.json atomically', async () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const fixturesDir = join(dir, 'fixtures');

    for (const slug of ['HarborOne', 'HarborTwo']) {
      const text =
        `CHAPTER I\n\nClara Vane stood beside Captain Orlov in ${slug}. `.repeat(4) +
        '\n"Hold the lantern steady."\n"We sail before dawn."\n';
      const q1Start = text.indexOf('Hold the lantern steady.');
      const q1End = q1Start + 'Hold the lantern steady.'.length;
      const q2Start = text.indexOf('We sail before dawn.');
      const q2End = q2Start + 'We sail before dawn.'.length;

      writeSyntheticNovel(corpusDir, slug, {
        text,
        characterRows: [
          `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
          `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
        ],
        quotationRows: [
          `Q0,"Hold the lantern steady.","['Hold the lantern steady.']","[[${q1Start}, ${q1End}]]",Captain Orlov,"['Clara Vane']",Implicit,nan,[[]],[[]],[[]]`,
          `Q1,"We sail before dawn.","['We sail before dawn.']","[[${q2Start}, ${q2End}]]",Clara Vane,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
        ],
      });
    }

    const stubProvider = (providerId: 'anthropic' | 'openai'): AiProvider => ({
      id: providerId,
      displayName: `Stub ${providerId}`,
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        return {
          provider: providerId,
          model: `${providerId}-test`,
          source: 'ai',
          speakerSuggestions: [],
          characterSuggestions: [],
        };
      },
    });

    // 0. Empty manifest (zero fixtures): omits all AI metrics and succeeds cleanly
    const emptyFixturesDir = join(dir, 'zero-fixtures');
    mkdirSync(emptyFixturesDir, { recursive: true });
    writeFileSync(
      join(emptyFixturesDir, 'manifest.json'),
      JSON.stringify({ schemaVersion: 1, provider: 'anthropic', model: null, recordedAt: null, novels: {} }, null, 2) + '\n',
    );
    const zeroScoreFile = join(dir, 'zero-fixtures-scores.json');
    const zeroRun = await runPdncScoringWithAi({
      corpusDir,
      fixturesDir: emptyFixturesDir,
      scoreFile: zeroScoreFile,
      allowPartialCorpus: true,
      quiet: true,
    });
    expect(existsSync(zeroScoreFile)).toBe(true);
    expect(zeroRun.scores['pdnc.speakerAccuracy']).toBeDefined();
    expect(zeroRun.scores['pdnc.speakerAccuracy.ai']).toBeUndefined();
    expect(zeroRun.scores['pdnc.speakerAccuracy.ai.dev']).toBeUndefined();
    expect(zeroRun.scores['pdnc.speakerAccuracy.ai.heldOut']).toBeUndefined();
    expect(zeroRun.scores['pdnc.mapEdgeAgreement.ai']).toBeUndefined();
    expect(zeroRun.scores['pdnc.mapEdgeAgreement.ai.dev']).toBeUndefined();
    expect(zeroRun.scores['pdnc.mapEdgeAgreement.ai.heldOut']).toBeUndefined();

    // 1. Complete Anthropic fixtures + partial OpenAI fixtures (only HarborOne recorded)
    await recordPdncAiFixtures({
      corpusDir,
      fixturesDir,
      providerId: 'anthropic',
      model: 'anthropic-test',
      provider: stubProvider('anthropic'),
      quiet: true,
    });
    await recordPdncAiFixtures({
      corpusDir,
      fixturesDir: join(fixturesDir, 'openai'),
      providerId: 'openai',
      model: 'openai-test',
      novels: ['HarborOne'],
      provider: stubProvider('openai'),
      quiet: true,
    });

    // Default replay fails strictly because recorded openai/ provider is missing HarborTwo,
    // and leaves NO partial or stale scoreFile on disk.
    const defaultFailScoreFile = join(dir, 'default-fail.json');
    writeFileSync(defaultFailScoreFile, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    await expect(
      runPdncScoringWithAi({
        corpusDir,
        fixturesDir,
        scoreFile: defaultFailScoreFile,
        allowPartialCorpus: true,
        quiet: true,
      }),
    ).rejects.toThrow(/Missing recorded AI fixture for novel "HarborTwo" chapter 1/);
    expect(existsSync(defaultFailScoreFile)).toBe(false);

    // Explicit allowFixtureFallback allows partial openai/ replay, emits complete Anthropic AI metrics,
    // and omits incomplete OpenAI AI metrics.
    const fallbackScoreFile = join(dir, 'fallback-ok.json');
    const withFallback = await runPdncScoringWithAi({
      corpusDir,
      fixturesDir,
      scoreFile: fallbackScoreFile,
      allowFixtureFallback: true,
      allowPartialCorpus: true,
      quiet: true,
    });
    expect(existsSync(fallbackScoreFile)).toBe(true);
    expect(withFallback.scores['pdnc.speakerAccuracy.ai']).toBeDefined();
    expect(withFallback.scores['pdnc.mapEdgeAgreement.ai']).toBeDefined();
    expect(withFallback.scores['pdnc.speakerAccuracy.ai.openai']).toBeUndefined();
    expect(withFallback.scores['pdnc.mapEdgeAgreement.ai.openai']).toBeUndefined();

    // Strict replay for 'google' fails clearly because fixturesDir/google does not exist, leaving no score file
    const googleFailScoreFile = join(dir, 'google-missing-strict.json');
    await expect(
      runPdncScoringWithAi({
        corpusDir,
        fixturesDir,
        scoreFile: googleFailScoreFile,
        strictFixtures: true,
        allowPartialCorpus: true,
        providerId: 'google',
        quiet: true,
      }),
    ).rejects.toThrow(/Missing recorded AI fixtures for provider "google"/);
    expect(existsSync(googleFailScoreFile)).toBe(false);

    // 2. Stale/mismatched requestKey in default provider fails by default with novel, chapter, and requestKey,
    // and leaves no scoreFile on disk.
    const staleFixturesDir = join(dir, 'stale-default-fixtures');
    await recordPdncAiFixtures({
      corpusDir,
      fixturesDir: staleFixturesDir,
      providerId: 'anthropic',
      model: 'anthropic-test',
      provider: stubProvider('anthropic'),
      quiet: true,
    });
    const harborOnePath = join(staleFixturesDir, 'HarborOne.json');
    const harborOneJson = JSON.parse(readFileSync(harborOnePath, 'utf8')) as {
      chapters: Array<{ requestKey: string }>;
    };
    harborOneJson.chapters[0]!.requestKey = 'req-stale0000000000';
    writeFileSync(harborOnePath, JSON.stringify(harborOneJson, null, 2) + '\n');

    const staleScoreFile = join(dir, 'stale-fail.json');
    writeFileSync(staleScoreFile, JSON.stringify({ stale: { value: 1, better: 'higher' } }));
    await expect(
      runPdncScoringWithAi({
        corpusDir,
        fixturesDir: staleFixturesDir,
        scoreFile: staleScoreFile,
        allowPartialCorpus: true,
        quiet: true,
      }),
    ).rejects.toThrow(/HarborOne.*chapter 1.*req-[0-9a-f]{16}/);
    expect(existsSync(staleScoreFile)).toBe(false);

    // 3. Complete OpenAI fixtures with NO Anthropic fixtures at all
    const openAiOnlyFixturesDir = join(dir, 'openai-only-fixtures');
    await recordPdncAiFixtures({
      corpusDir,
      fixturesDir: join(openAiOnlyFixturesDir, 'openai'),
      providerId: 'openai',
      model: 'openai-test',
      provider: stubProvider('openai'),
      quiet: true,
    });

    const strictOpenAi = await runPdncScoringWithAi({
      corpusDir,
      fixturesDir: openAiOnlyFixturesDir,
      scoreFile: join(dir, 'openai-complete-strict.json'),
      strictFixtures: true,
      allowPartialCorpus: true,
      providerId: 'openai',
      quiet: true,
    });
    expect(strictOpenAi.scores['pdnc.speakerAccuracy.ai.openai']).toBeDefined();
    expect(strictOpenAi.scores['pdnc.mapEdgeAgreement.ai.openai']).toBeDefined();
    expect(strictOpenAi.scores['pdnc.speakerAccuracy.ai']).toBeUndefined();
    expect(strictOpenAi.scores['pdnc.mapEdgeAgreement.ai']).toBeUndefined();
  });
});

describe('PDNC fixture provenance validation and --resume safety', () => {
  function makeChapterEntry(
    novel: string,
    chapter: number,
    requestKey: string,
    provider: 'anthropic' | 'openai' | 'fixture',
    model: string,
  ) {
    return {
      id: buildPdncFixtureId(novel, chapter, requestKey),
      novel,
      chapter,
      requestKey,
      response: {
        provider,
        model,
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [],
      },
    };
  }

  it('validates manifest.json schema, selectable provider, placeholder state, and expected provenance', () => {
    // Valid placeholder manifest (model: null, novels: {})
    const placeholder = parsePdncFixtureManifest(
      JSON.stringify({
        schemaVersion: 1,
        provider: 'anthropic',
        model: null,
        recordedAt: null,
        novels: {},
      }),
      'manifest.json',
      { expectedProvider: 'anthropic', expectedModel: 'claude-sonnet-5-6', requireRecorded: false },
    );
    expect(placeholder.provider).toBe('anthropic');
    expect(placeholder.model).toBeNull();
    expect(placeholder.novels).toEqual({});

    // Rejects placeholder when requireRecorded is true
    expect(() =>
      parsePdncFixtureManifest(
        JSON.stringify({
          schemaVersion: 1,
          provider: 'anthropic',
          model: null,
          recordedAt: null,
          novels: {},
        }),
        'manifest.json',
        { expectedProvider: 'anthropic', requireRecorded: true },
      ),
    ).toThrow(/"model" must be a non-empty string for recorded fixtures/);

    // Rejects model: null when novels is non-empty
    expect(() =>
      parsePdncFixtureManifest(
        JSON.stringify({
          schemaVersion: 1,
          provider: 'anthropic',
          model: null,
          recordedAt: null,
          novels: { ClockworkHarbor: { split: 'dev' } },
        }),
      ),
    ).toThrow(/"model" must be a non-empty string when novels are recorded/);

    // Rejects synthetic 'fixture' provider
    expect(() =>
      parsePdncFixtureManifest(
        JSON.stringify({
          schemaVersion: 1,
          provider: 'fixture',
          model: 'mock-v1',
          recordedAt: null,
          novels: {},
        }),
      ),
    ).toThrow(/selectable AI provider ID/);

    // Rejects provider and model mismatches
    expect(() =>
      parsePdncFixtureManifest(
        JSON.stringify({
          schemaVersion: 1,
          provider: 'openai',
          model: 'gpt-4.1',
          recordedAt: '2026-01-01T00:00:00.000Z',
          novels: {},
        }),
        'manifest.json',
        { expectedProvider: 'anthropic' },
      ),
    ).toThrow(/provider mismatch/);

    expect(() =>
      parsePdncFixtureManifest(
        JSON.stringify({
          schemaVersion: 1,
          provider: 'anthropic',
          model: 'claude-haiku-4-5',
          recordedAt: '2026-01-01T00:00:00.000Z',
          novels: {},
        }),
        'manifest.json',
        { expectedProvider: 'anthropic', expectedModel: 'claude-sonnet-5-6' },
      ),
    ).toThrow(/model mismatch/);

    // Missing manifest returns null by default and throws when required: true
    const emptyDir = createTempDir();
    expect(loadPdncFixtureManifest(emptyDir)).toBeNull();
    expect(() => loadPdncFixtureManifest(emptyDir, { required: true })).toThrow(
      /Missing PDNC fixture manifest/,
    );
  });

  it('rejects synthetic fixture provider, mismatched provider/model, and mixed models in parseNovelAiFixtureFile and createPdncFixtureProviderForNovel', () => {
    const dir = createTempDir();

    // 1. Synthetic 'fixture' provider rejected by default
    const syntheticJson = JSON.stringify({
      schemaVersion: 1,
      novel: 'ClockworkHarbor',
      chapters: [makeChapterEntry('ClockworkHarbor', 1, 'req-1111111111111111', 'fixture', 'mock-v1')],
    });
    expect(() => parseNovelAiFixtureFile(syntheticJson, 'ClockworkHarbor.json', 'ClockworkHarbor')).toThrow(
      /not a selectable AI provider/,
    );

    writeFileSync(join(dir, 'SyntheticNovel.json'), JSON.stringify({
      schemaVersion: 1,
      novel: 'SyntheticNovel',
      chapters: [makeChapterEntry('SyntheticNovel', 1, 'req-1111111111111111', 'fixture', 'mock-v1')],
    }));
    expect(() => createPdncFixtureProviderForNovel(dir, 'SyntheticNovel')).toThrow(
      /not a selectable AI provider/,
    );

    // 2. Mixed models across chapters rejected even without explicit expectedModel
    const mixedModelJson = JSON.stringify({
      schemaVersion: 1,
      novel: 'ClockworkHarbor',
      chapters: [
        makeChapterEntry('ClockworkHarbor', 1, 'req-1111111111111111', 'anthropic', 'claude-sonnet-5-6'),
        makeChapterEntry('ClockworkHarbor', 2, 'req-2222222222222222', 'anthropic', 'claude-haiku-4-5'),
      ],
    });
    expect(() => parseNovelAiFixtureFile(mixedModelJson, 'ClockworkHarbor.json', 'ClockworkHarbor')).toThrow(
      /chapters\[1\] model mismatch/,
    );

    // 3. Mismatched expectedProvider / expectedModel rejected
    const validAnthropicJson = JSON.stringify({
      schemaVersion: 1,
      novel: 'ClockworkHarbor',
      chapters: [
        makeChapterEntry('ClockworkHarbor', 1, 'req-1111111111111111', 'anthropic', 'claude-sonnet-5-6'),
      ],
    });
    expect(() =>
      parseNovelAiFixtureFile(validAnthropicJson, 'ClockworkHarbor.json', 'ClockworkHarbor', {
        expectedProvider: 'openai',
      }),
    ).toThrow(/provider mismatch/);
    expect(() =>
      parseNovelAiFixtureFile(validAnthropicJson, 'ClockworkHarbor.json', 'ClockworkHarbor', {
        expectedProvider: 'anthropic',
        expectedModel: 'claude-opus-4-6',
      }),
    ).toThrow(/model mismatch/);
  });

  it('allows --resume onto the placeholder manifest, fails fast on manifest or cached chapter mismatch without overwriting files, and preserves later cached chapters on mid-novel abort', async () => {
    const dir = createTempDir();
    const corpusDir = join(dir, 'corpus');
    const ch1 =
      'CHAPTER I\n\n' +
      'Captain Orlov stood beside Clara Vane on the pier. '.repeat(6) +
      '\n"Hold the lantern steady."\n\n';
    const ch2 =
      'CHAPTER II\n\n' +
      'Captain Orlov checked the brass compass beside Clara Vane. '.repeat(6) +
      '\n"We sail before dawn."\n\n';
    const ch3 =
      'CHAPTER III\n\n' +
      'Clara Vane signaled the harbor pilot beside Captain Orlov. '.repeat(6) +
      '\n"Drop the anchor now."\n';
    const novelText = ch1 + ch2 + ch3;

    const q1Start = novelText.indexOf('Hold the lantern steady.');
    const q1End = q1Start + 'Hold the lantern steady.'.length;
    const q2Start = novelText.indexOf('We sail before dawn.');
    const q2End = q2Start + 'We sail before dawn.'.length;
    const q3Start = novelText.indexOf('Drop the anchor now.');
    const q3End = q3Start + 'Drop the anchor now.'.length;

    writeSyntheticNovel(corpusDir, 'ClockworkHarbor', {
      text: novelText,
      characterRows: [
        `0,Captain Orlov,"{'Captain Orlov', 'Orlov'}",M,major`,
        `1,Clara Vane,"{'Clara Vane', 'Clara'}",F,major`,
      ],
      quotationRows: [
        `Q0,"Hold the lantern steady.","['Hold the lantern steady.']","[[${q1Start}, ${q1End}]]",Captain Orlov,"['Clara Vane']",Implicit,nan,[[]],[[]],[[]]`,
        `Q1,"We sail before dawn.","['We sail before dawn.']","[[${q2Start}, ${q2End}]]",Clara Vane,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
        `Q2,"Drop the anchor now.","['Drop the anchor now.']","[[${q3Start}, ${q3End}]]",Clara Vane,"['Captain Orlov']",Implicit,nan,[[]],[[]],[[]]`,
      ],
    });

    const makeStubProvider = (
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

    // 1. Resuming onto the unrecorded placeholder manifest succeeds cleanly
    const placeholderDir = join(dir, 'placeholder-fixtures');
    mkdirSync(placeholderDir, { recursive: true });
    writeFileSync(
      join(placeholderDir, 'manifest.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          provider: 'anthropic',
          model: null,
          recordedAt: null,
          novels: {},
        },
        null,
        2,
      ) + '\n',
    );

    const resumedPlaceholder = await recordPdncAiFixtures({
      corpusDir,
      fixturesDir: placeholderDir,
      providerId: 'anthropic',
      model: 'claude-sonnet-5-6',
      provider: makeStubProvider('anthropic', 'claude-sonnet-5-6'),
      resume: true,
      quiet: true,
    });
    expect(resumedPlaceholder.chaptersRecorded).toBe(3);

    // 2. Resuming with a different model or provider fails fast BEFORE overwriting manifest or novel files
    const originalManifestRaw = readFileSync(join(placeholderDir, 'manifest.json'), 'utf8');
    const originalNovelRaw = readFileSync(join(placeholderDir, 'ClockworkHarbor.json'), 'utf8');

    await expect(
      recordPdncAiFixtures({
        corpusDir,
        fixturesDir: placeholderDir,
        providerId: 'anthropic',
        model: 'claude-haiku-4-5',
        provider: makeStubProvider('anthropic', 'claude-haiku-4-5'),
        resume: true,
        quiet: true,
      }),
    ).rejects.toThrow(/model mismatch/);
    expect(readFileSync(join(placeholderDir, 'manifest.json'), 'utf8')).toBe(originalManifestRaw);
    expect(readFileSync(join(placeholderDir, 'ClockworkHarbor.json'), 'utf8')).toBe(originalNovelRaw);

    await expect(
      recordPdncAiFixtures({
        corpusDir,
        fixturesDir: placeholderDir,
        providerId: 'openai',
        model: 'gpt-4.1',
        provider: makeStubProvider('openai', 'gpt-4.1'),
        resume: true,
        quiet: true,
      }),
    ).rejects.toThrow(/provider mismatch/);
    expect(readFileSync(join(placeholderDir, 'manifest.json'), 'utf8')).toBe(originalManifestRaw);
    expect(readFileSync(join(placeholderDir, 'ClockworkHarbor.json'), 'utf8')).toBe(originalNovelRaw);

    // 3. Cached chapter belonging to a different model fails fast BEFORE overwriting files
    const mismatchedChapterDir = join(dir, 'mismatched-chapter-fixtures');
    mkdirSync(mismatchedChapterDir, { recursive: true });
    writeFileSync(join(mismatchedChapterDir, 'manifest.json'), originalManifestRaw);
    const parsedOriginal = JSON.parse(originalNovelRaw) as {
      schemaVersion: number;
      novel: string;
      chapters: Array<{ response: { model: string; provider: string } }>;
    };
    const tamperedNovel = structuredClone(parsedOriginal);
    tamperedNovel.chapters[0]!.response.model = 'claude-haiku-4-5';
    const tamperedNovelRaw = JSON.stringify(tamperedNovel, null, 2) + '\n';
    writeFileSync(join(mismatchedChapterDir, 'ClockworkHarbor.json'), tamperedNovelRaw);

    await expect(
      recordPdncAiFixtures({
        corpusDir,
        fixturesDir: mismatchedChapterDir,
        providerId: 'anthropic',
        model: 'claude-sonnet-5-6',
        provider: makeStubProvider('anthropic', 'claude-sonnet-5-6'),
        resume: true,
        quiet: true,
      }),
    ).rejects.toThrow(/model mismatch/);
    expect(readFileSync(join(mismatchedChapterDir, 'ClockworkHarbor.json'), 'utf8')).toBe(
      tamperedNovelRaw,
    );

    // 4. Mid-novel abort during --resume preserves later previously cached chapters (e.g. chapter 3)
    const midAbortDir = join(dir, 'mid-abort-fixtures');
    mkdirSync(midAbortDir, { recursive: true });
    writeFileSync(join(midAbortDir, 'manifest.json'), originalManifestRaw);
    // Seed only chapter 3 as previously cached (chapters 1 and 2 missing)
    const ch3Only = {
      schemaVersion: 1,
      novel: 'ClockworkHarbor',
      chapters: [parsedOriginal.chapters[2]!],
    };
    writeFileSync(join(midAbortDir, 'ClockworkHarbor.json'), JSON.stringify(ch3Only, null, 2) + '\n');

    let abortRunCalls = 0;
    const abortingProvider: AiProvider = {
      id: 'anthropic',
      displayName: 'Mid-Novel Aborting Provider',
      async suggestStoryAnalysis(): Promise<AiStoryAnalysisResponse> {
        abortRunCalls += 1;
        if (abortRunCalls === 1) {
          // Chapter 1 succeeds
          return {
            provider: 'anthropic',
            model: 'claude-sonnet-5-6',
            source: 'ai',
            speakerSuggestions: [],
            characterSuggestions: [],
          };
        }
        // Chapter 2 aborts unexpectedly
        throw new Error('Simulated mid-novel abort on chapter 2');
      },
    };

    await expect(
      recordPdncAiFixtures({
        corpusDir,
        fixturesDir: midAbortDir,
        providerId: 'anthropic',
        model: 'claude-sonnet-5-6',
        provider: abortingProvider,
        resume: true,
        quiet: true,
      }),
    ).rejects.toThrow(/Simulated mid-novel abort on chapter 2/);

    const preserved = loadNovelAiFixtures(midAbortDir, 'ClockworkHarbor', {
      expectedProvider: 'anthropic',
      expectedModel: 'claude-sonnet-5-6',
    });
    expect(preserved?.chapters.map((c) => c.chapter)).toEqual([1, 3]);
  });
});
