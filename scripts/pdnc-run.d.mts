import type { AiProvider, SelectableAiProviderId } from '../src/ai/types.ts';
import type {
  AnalyzeStoryInput,
  StoryAnalysisResult,
  TextSpan,
} from '../src/analysis/types.ts';
import type { NovelAiScoreResult } from './pdnc-ai.d.mts';

export type PdncSplit = 'dev' | 'heldOut';

export interface PdncRunArgs {
  corpusDir: string;
  scoreFile: string;
  fixturesDir?: string;
  strictFixtures?: boolean;
  allowFixtureFallback?: boolean;
  allowPartialCorpus?: boolean;
  providerId?: SelectableAiProviderId;
}

export interface PdncCharacterRecord {
  id: string;
  mainName: string;
  aliases: string[];
  normalizedNames: Set<string>;
}

export interface ParsedCharacterInfo {
  characters: PdncCharacterRecord[];
  aliasToCanonicalId: Map<string, string>;
}

export interface PdncQuotationRecord {
  id: string;
  text: string;
  spans: TextSpan[];
  speaker: string;
  canonicalSpeakerId: string;
  addressees: string[];
  canonicalAddresseeIds: string[];
}

export interface ScoreNovelInput {
  slug: string;
  novelText: string;
  characters: readonly PdncCharacterRecord[];
  aliasToCanonicalId: ReadonlyMap<string, string>;
  quotations: readonly PdncQuotationRecord[];
  analyze?: (input: AnalyzeStoryInput) => StoryAnalysisResult;
}

export interface NovelScoreResult {
  slug: string;
  split: PdncSplit;
  correctSpeakers: number;
  totalQuotations: number;
  speakerAccuracy: number;
  recalledCharacters: number;
  totalCharacters: number;
  characterRecall: number;
  validCharacterClusters: number;
  discoveredCharacters: number;
  characterPrecision: number;
  characterF1: number;
  agreeingMapEdges: number;
  totalMapEdges: number;
  totalGtAddresseePairs: number;
  mapEdgeAgreement: number;
}

export interface SplitTotals {
  novels: number;
  correctSpeakers: number;
  totalQuotations: number;
  recalledCharacters: number;
  totalCharacters: number;
  validCharacterClusters: number;
  discoveredCharacters: number;
  agreeingMapEdges: number;
  totalMapEdges: number;
  totalGtAddresseePairs: number;
}

export interface ScoreEntry {
  value: number;
  better: 'higher' | 'lower';
}

export interface RunPdncScoringOptions {
  corpusDir?: string;
  scoreFile?: string;
  analyze?: (input: AnalyzeStoryInput) => StoryAnalysisResult;
  quiet?: boolean;
  writeScoreFile?: boolean;
  allowPartialCorpus?: boolean;
}

export interface RunPdncScoringResult {
  scores: Record<string, ScoreEntry>;
  novelResults: NovelScoreResult[];
  totals: {
    overall: SplitTotals;
    dev: SplitTotals;
    heldOut: SplitTotals;
  };
}

export declare const DEFAULT_CORPUS_DIR: string;
export declare const DEFAULT_SCORE_FILE: string;
export declare const EXPECTED_PDNC_DEV_NOVEL_SLUGS: readonly string[];
export declare const EXPECTED_PDNC_NOVEL_SLUGS: readonly string[];

export declare function normalizeEntityName(name: string | null | undefined): string;
export declare function isHeldOutNovel(slug: string): boolean;
export declare function roundScore(numerator: number, denominator: number): number;
export declare function computeF1(precision: number, recall: number): number;
export declare function parsePdncRunArgs(argv?: readonly string[]): PdncRunArgs;
export declare function parseQuoteByteSpans(raw: string, source?: string): TextSpan[];
export declare function parseCharacterInfoCsv(
  content: string,
  source?: string,
): ParsedCharacterInfo;
export declare function parseQuotationInfoCsv(
  content: string,
  aliasToCanonicalId: ReadonlyMap<string, string>,
  source?: string,
): PdncQuotationRecord[];
export declare function scoreNovel(input: ScoreNovelInput): NovelScoreResult;
export declare function listPdncNovels(corpusDir?: string): string[];
export declare function validatePdncCorpusSlugs(
  slugs: readonly string[],
  corpusDir?: string,
): void;
export interface RunPdncScoringWithAiOptions extends RunPdncScoringOptions {
  fixturesDir?: string;
  strictFixtures?: boolean;
  allowFixtureFallback?: boolean;
  providerId?: SelectableAiProviderId;
  maxChapterChars?: number;
  providerForNovel?: (slug: string) => AiProvider | null;
}

export interface AiSplitTotals {
  novels: number;
  correctSpeakers: number;
  totalQuotations: number;
  agreeingMapEdges: number;
  totalMapEdges: number;
  totalGtAddresseePairs: number;
  chaptersWithAi: number;
  chaptersFallback: number;
}

export interface RunPdncScoringWithAiResult extends RunPdncScoringResult {
  aiNovelResults: NovelAiScoreResult[];
  aiTotals: {
    overall: AiSplitTotals;
    dev: AiSplitTotals;
    heldOut: AiSplitTotals;
  };
}

export declare function runPdncScoring(options?: RunPdncScoringOptions): RunPdncScoringResult;
export declare function runPdncScoringWithAi(
  options?: RunPdncScoringWithAiOptions,
): Promise<RunPdncScoringWithAiResult>;
