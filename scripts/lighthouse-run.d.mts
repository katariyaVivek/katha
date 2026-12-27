export const DEFAULT_MIN_SCORE: number;
export const DEFAULT_SCORE_FILE: string;

export interface LighthouseCliArgs {
  skipBuild: boolean;
  assertMin: number | null;
  runs: number;
}

export interface LighthouseStepSummary {
  scores: Record<string, number | null | undefined>;
  metrics?: Record<string, { score: number | null; displayValue: string; numericValue: number | null }>;
  issues?: Array<{
    id: string;
    title: string;
    score: number | null;
    displayValue: string;
    description: string;
  }>;
}

export interface LighthousePwaSummary {
  score: number | null | undefined;
  passedCount?: number;
  totalCount?: number;
  checks?: Array<{
    id: string;
    title: string;
    score: number;
    passed: boolean;
    detail: string;
  }>;
}

export interface LighthouseSummary {
  timestamp: string;
  basePath: string;
  lighthouseVersion: string;
  fixtureBook: string;
  runs?: number;
  runScores?: Array<{
    library: Record<string, number | null | undefined>;
    openBook: Record<string, number | null | undefined>;
    reading: Record<string, number | null | undefined>;
    pwa: number | null | undefined;
  }>;
  library: LighthouseStepSummary;
  openBook: LighthouseStepSummary;
  reading: LighthouseStepSummary;
  pwa: LighthousePwaSummary;
}

export interface ThresholdCategoryResult {
  metric: string;
  passed: boolean;
}

export interface ThresholdEvaluation {
  minScore: number;
  passed: boolean;
  categories: {
    performance: ThresholdCategoryResult;
    accessibility: ThresholdCategoryResult;
    bestPractices: ThresholdCategoryResult;
    pwa: ThresholdCategoryResult;
  };
  failures: string[];
}

export type ScoreEntry = {
  value: number;
  better: 'higher' | 'lower';
};

export type LighthouseScoreMap = Record<
  | 'lighthouse.performance.min95'
  | 'lighthouse.accessibility.min95'
  | 'lighthouse.bestPractices.min95'
  | 'lighthouse.pwa.min95',
  ScoreEntry
>;

export function parseArgs(argv?: string[]): LighthouseCliArgs;
export function bestScore(values: Array<number | null | undefined>): number | null;
export function worstScore(values: Array<number | null | undefined>): number | null;
export function aggregateRunSummaries(summaries: LighthouseSummary[]): LighthouseSummary;
export function evaluateThresholds(summary: LighthouseSummary, minScore?: number): ThresholdEvaluation;
export function buildLighthouseScoreMap(
  summary: LighthouseSummary,
  minScore?: number,
): LighthouseScoreMap;
export function removeStaleScoreFile(scoreFile?: string): void;
export function writeLighthouseScoreFile(
  scoreMap: LighthouseScoreMap,
  scoreFile?: string,
): LighthouseScoreMap;
export function runLighthouse(options?: {
  skipBuild?: boolean;
  assertMin?: number | null;
  runs?: number;
  scoreFile?: string;
  jsonReportPath?: string;
  mdReportPath?: string;
  auditRunner?: (
    runIndex: number,
    totalRuns: number,
  ) => Promise<{ summary: LighthouseSummary; flowResult?: unknown }>;
}): Promise<{
  summary: LighthouseSummary;
  scoreMap: LighthouseScoreMap;
  evaluation: ThresholdEvaluation | null;
}>;
