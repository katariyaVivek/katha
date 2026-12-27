export const DEFAULT_RUNS: number;
export const DEFAULT_MAX_MS: number;
export const DEFAULT_SCORE_FILE: string;

export interface BenchOpenCliArgs {
  runs: number;
  skipBuild: boolean;
  skipLighthouse: boolean;
  assertMaxMs: number | null;
}

export interface MetricStats {
  median: number;
  worst: number;
  best: number;
  runs: number[];
}

export interface LighthouseOpenBookSummary {
  performanceScore: MetricStats;
  totalBlockingTimeMs: MetricStats;
  cumulativeLayoutShift: MetricStats;
}

export interface BenchOpenSummary {
  timestamp: string;
  epubBytes: number;
  runs: number;
  coldOpenMs: MetricStats;
  reopenMs: MetricStats;
  lighthouseOpenBook: LighthouseOpenBookSummary | null;
}

export interface OpenThresholdEvaluation {
  maxMs: number;
  passed: boolean;
  coldPassed: boolean;
  reopenPassed: boolean;
  failures: string[];
}

export type ScoreEntry = {
  value: number;
  better: 'higher' | 'lower';
};

export type BenchOpenScoreMap = Record<'benchOpen.underOneSecond', ScoreEntry>;

export function parseBenchOpenArgs(argv?: string[]): BenchOpenCliArgs;
export function evaluateOpenThresholds(
  summary: Pick<BenchOpenSummary, 'coldOpenMs' | 'reopenMs'>,
  maxMs?: number,
): OpenThresholdEvaluation;
export function buildBenchOpenScoreMap(
  summary: Pick<BenchOpenSummary, 'coldOpenMs' | 'reopenMs'>,
  maxMs?: number,
): BenchOpenScoreMap;
export function removeStaleScoreFile(scoreFile?: string): void;
export function writeBenchOpenScoreFile(
  scoreMap: BenchOpenScoreMap,
  scoreFile?: string,
): BenchOpenScoreMap;
export function runBenchOpen(options?: {
  runs?: number;
  skipBuild?: boolean;
  skipLighthouse?: boolean;
  assertMaxMs?: number | null;
  scoreFile?: string;
  jsonReportPath?: string;
  openRunner?: (runs: number) => Promise<{
    coldOpenMs: MetricStats;
    reopenMs: MetricStats;
    epubBytes?: number;
  }>;
  lighthouseRunner?: (runs: number) => Promise<LighthouseOpenBookSummary>;
}): Promise<{
  summary: BenchOpenSummary;
  evaluation: OpenThresholdEvaluation | null;
  scoreMap: BenchOpenScoreMap | null;
}>;
