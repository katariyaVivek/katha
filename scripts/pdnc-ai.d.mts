import type {
  AiProvider,
  AiProviderId,
  AiStoryAnalysisRequest,
  AiStoryAnalysisResponse,
  SelectableAiProviderId,
} from '../src/ai/types.ts';
import type { AnalyzeStoryInput, StoryAnalysisResult } from '../src/analysis/types.ts';
import type { PdncCharacterRecord, PdncQuotationRecord, PdncSplit } from './pdnc-run.d.mts';

export const DEFAULT_PDNC_FIXTURES_DIR: string;
export const DEFAULT_MAX_CHAPTER_CHARS: number;
export const PDNC_FIXTURE_SCHEMA_VERSION: number;

export interface NovelChapterSlice {
  chapter: number;
  startOffset: number;
  endOffset: number;
}

export interface RecordedPdncChapterFixture {
  id: string;
  novel: string;
  chapter: number;
  startOffset?: number;
  endOffset?: number;
  requestKey: string;
  response: AiStoryAnalysisResponse;
}

export interface RecordedPdncNovelFixtureFile {
  schemaVersion: number;
  novel: string;
  chapters: RecordedPdncChapterFixture[];
}

export interface PdncFixtureProvenanceOptions {
  expectedProvider?: AiProviderId | null;
  expectedModel?: string | null;
  requireSelectableProvider?: boolean;
}

export interface PdncFixtureManifestOptions {
  expectedProvider?: SelectableAiProviderId | null;
  expectedModel?: string | null;
  requireRecorded?: boolean;
  required?: boolean;
}

export interface PdncFixtureManifest {
  schemaVersion: number;
  provider: SelectableAiProviderId;
  model: string | null;
  recordedAt: string | null;
  note?: string;
  novels: Record<string, Record<string, unknown>>;
}

export interface PdncAiChapterCallbackPayload {
  slug: string;
  chapter: number;
  startOffset: number;
  endOffset: number;
  request: AiStoryAnalysisRequest;
  requestKey: string;
  targetCount: number;
  response: AiStoryAnalysisResponse | null;
  usedAi: boolean;
  usedFallback: boolean;
}

export interface EvaluateNovelWithAiInput {
  slug: string;
  novelText: string;
  characters?: readonly PdncCharacterRecord[] | null;
  aliasToCanonicalId: ReadonlyMap<string, string>;
  quotations: readonly PdncQuotationRecord[];
  provider?: AiProvider | null;
  analyze?: (input: AnalyzeStoryInput) => StoryAnalysisResult;
  maxChapterChars?: number;
  maxChapters?: number | null;
  strictFixtures?: boolean;
  onChapter?: ((payload: PdncAiChapterCallbackPayload) => void) | null;
}

export interface NovelAiScoreResult {
  slug: string;
  split: PdncSplit;
  correctSpeakers: number;
  totalQuotations: number;
  speakerAccuracy: number;
  agreeingMapEdges: number;
  totalMapEdges: number;
  totalGtAddresseePairs: number;
  mapEdgeAgreement: number;
  chaptersTotal: number;
  chaptersEvaluated: number;
  chaptersWithAi: number;
  chaptersFallback: number;
}

export function assertFixtureContainsNoSecrets(
  serializedText: string,
  apiKey?: string | null,
): void;

export function verifyFilesContainNoSecrets(
  targets: readonly string[],
  options?: { cwd?: string; apiKey?: string | null },
): { filesChecked: string[] };

export function buildPdncFixtureId(
  slug: string,
  chapterNumber: number,
  requestKey: string,
): string;

export function splitNovelIntoChapters(
  novelText: string,
  options?: { maxChapterChars?: number },
): NovelChapterSlice[];

export function parsePdncFixtureManifest(
  rawJson: string,
  source?: string,
  options?: PdncFixtureManifestOptions,
): PdncFixtureManifest;

export function loadPdncFixtureManifest(
  fixturesDir: string,
  options?: PdncFixtureManifestOptions & { required: true },
): PdncFixtureManifest;
export function loadPdncFixtureManifest(
  fixturesDir: string,
  options?: PdncFixtureManifestOptions,
): PdncFixtureManifest | null;

export function parseNovelAiFixtureFile(
  rawJson: string,
  source?: string,
  expectedSlug?: string | null,
  options?: PdncFixtureProvenanceOptions,
): RecordedPdncNovelFixtureFile;

export function hasRecordedPdncFixtures(fixturesDir: string): boolean;

export function loadNovelAiFixtures(
  fixturesDir: string,
  slug: string,
  options?: PdncFixtureProvenanceOptions,
): RecordedPdncNovelFixtureFile | null;

export function writeNovelAiFixtures(
  fixturesDir: string,
  record: {
    novel: string;
    chapters: readonly (Omit<RecordedPdncChapterFixture, 'id'> & { id?: string })[];
  },
  options?: { apiKey?: string | null },
): string;

export function writePdncFixtureManifest(
  fixturesDir: string,
  manifest: Record<string, unknown>,
  options?: { apiKey?: string | null },
): string;

export function createPdncFixtureProviderForNovel(
  fixturesDir: string,
  slug: string,
  options?: PdncFixtureProvenanceOptions,
): AiProvider | null;

export function evaluateNovelWithAi(
  input: EvaluateNovelWithAiInput,
): Promise<NovelAiScoreResult>;
