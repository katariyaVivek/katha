import type { AiProvider, SelectableAiProviderId } from '../src/ai/types.ts';
import type { LocalAiHost } from '../src/ai/text-provider-catalog.ts';
import type { AnalyzeStoryInput, StoryAnalysisResult } from '../src/analysis/types.ts';

export const DEFAULT_ROADMAP_PATH: string;
export const DEFAULT_RECORD_MAX_TOKENS: number;
export const DEFAULT_RECORD_TIMEOUT_MS: number;
export const DEFAULT_RETRY_MAX_RETRIES: number;
export const DEFAULT_RETRY_BASE_DELAY_MS: number;
export const DEFAULT_RETRY_MAX_DELAY_MS: number;
export const ROADMAP_M4_AI_SCORE_UNCHECKED: string;
export const ROADMAP_M4_AI_SCORE_CHECKED: string;
export const ROADMAP_M5_MAP_AGREEMENT_UNCHECKED: string;
export const ROADMAP_M5_MAP_AGREEMENT_CHECKED: string;
export const M5_MAP_AGREEMENT_TARGET: number;

export const PROVIDER_ENV_VARS: Readonly<Record<SelectableAiProviderId, readonly string[]>>;

export interface RecordPdncArgs {
  corpusDir: string;
  providerId: SelectableAiProviderId;
  fixturesDir: string;
  model: string;
  localHost: LocalAiHost;
  localPort: number;
  novels: string[] | null;
  maxChapters: number | null;
  maxChapterChars: number;
  resume: boolean;
  applyReplayedScores: boolean;
  verifyNoSecrets: boolean;
  replayedScoresPath: string;
  baselinePath: string;
  scoresDocPath: string;
  roadmapPath: string;
  reportPath: string | null;
  stepSummaryPath: string | null;
  checkFiles: string[];
}

export interface RecordPdncAiOptions {
  corpusDir?: string;
  providerId?: SelectableAiProviderId;
  fixturesDir?: string;
  model?: string;
  localHost?: LocalAiHost;
  localPort?: number;
  apiKey?: string;
  novels?: readonly string[] | null;
  maxChapters?: number | null;
  maxChapterChars?: number;
  maxTokens?: number;
  timeoutMs?: number;
  resume?: boolean;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  provider?: AiProvider | null;
  analyze?: (input: AnalyzeStoryInput) => StoryAnalysisResult;
  fetch?: typeof globalThis.fetch;
  recordedAt?: string;
  quiet?: boolean;
}

export interface RecordPdncAiResult {
  skipped: boolean;
  reason?: string;
  novelsRecorded: number;
  chaptersRecorded: number;
  chaptersSkipped?: number;
  summary?: {
    overall: number;
    dev: number;
    heldOut: number;
    mapEdgeAgreement?: {
      overall: number;
      dev: number;
      heldOut: number;
    };
  };
}

export interface UpdateBaselineFromReplayedScoresOptions {
  cwd?: string;
  providerId?: SelectableAiProviderId;
  replayedScoresPath?: string;
  baselinePath?: string;
  scoresDocPath?: string;
  roadmapPath?: string;
  reportPath?: string | null;
  stepSummaryPath?: string | null;
  quiet?: boolean;
}

export interface UpdatedBaselineMetric {
  metric: string;
  before: number | null;
  after: number;
}

export interface UpdateBaselineFromReplayedScoresResult {
  aiAboveRuleOverall: boolean;
  aiAboveRuleDev: boolean;
  aiAboveRuleHeldOut: boolean;
  updatedMetrics: UpdatedBaselineMetric[];
  updatedBaseline: boolean;
  updatedScoresDoc: boolean;
  tickedRoadmap: boolean;
  summaryMarkdown: string;
}

export function getProviderApiKeyFromEnv(
  providerId?: SelectableAiProviderId,
  env?: Readonly<Record<string, string | undefined>>,
): string;
export function getDefaultFixturesDirForProvider(providerId?: SelectableAiProviderId): string;
export function parseRecordArgs(argv?: readonly string[]): RecordPdncArgs;
export function recordPdncAiFixtures(options?: RecordPdncAiOptions): Promise<RecordPdncAiResult>;
export function updateBaselineFromReplayedScores(
  options?: UpdateBaselineFromReplayedScoresOptions,
): UpdateBaselineFromReplayedScoresResult;
