export const DEFAULT_RUNS: number;
export const DEFAULT_MAX_MS: number;
export const DEFAULT_SCORE_FILE: string;
export const HOST_RESOLVER_RULES_ARG: string;
export const BENCH_BOOK_TITLE: string;
export const BENCH_FIRST_PAGE_SNIPPET: string;

export interface PlaywrightRouteLike {
  request(): { url(): string };
  continue(): Promise<void>;
  abort(errorCode?: string): Promise<void>;
}

export interface PlaywrightWebSocketRouteLike {
  url(): string;
  connectToServer(): void;
  close(options?: { code?: number; reason?: string }): Promise<void> | void;
}

export interface PlaywrightContextLike {
  route(
    url: string,
    handler: (route: PlaywrightRouteLike) => Promise<void> | void,
  ): Promise<void>;
  routeWebSocket(
    url: string,
    handler: (ws: PlaywrightWebSocketRouteLike) => void,
  ): Promise<void>;
}

export interface PlaywrightOfflineGuard {
  blockedUrls: string[];
  assertNoBlockedRequests(): void;
}

export interface PuppeteerCdpSessionLike {
  on(event: string, handler: (payload: Record<string, unknown>) => void): unknown;
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown> | void>;
  detach(): Promise<void>;
}

export interface PuppeteerPageLike {
  createCDPSession(): Promise<PuppeteerCdpSessionLike>;
}

export interface PuppeteerOfflineGuard {
  blockedUrls: string[];
  assertNoBlockedRequests(): void;
  dispose(): Promise<void>;
}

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

export function createOneMegabyteEpub(): Buffer;
export function isAllowedRequestUrl(rawUrl: string, allowedOrigin: string): boolean;
export function isAllowedWebSocketUrl(rawUrl: string, allowedOrigin: string): boolean;
export function installPlaywrightOfflineGuard(
  context: PlaywrightContextLike,
  allowedOrigin: string,
): Promise<PlaywrightOfflineGuard>;
export function installPuppeteerOfflineGuard(
  page: PuppeteerPageLike,
  allowedOrigin: string,
): Promise<PuppeteerOfflineGuard>;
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
