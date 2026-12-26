export const DEFAULT_SCORES_PATH: string;
export const DEFAULT_SUITES_MANIFEST: string;
export const DEFAULT_OUTPUT_PATH: string;
export const PDNC_SECTION_START: string;
export const PDNC_SECTION_END: string;

export interface PdncSplitSummary {
  novels: number;
  speakerAccuracy: number;
  aiSpeakerAccuracy?: number;
  characterRecall: number;
  characterPrecision: number;
  characterF1: number;
  mapEdgeAgreement: number;
  aiMapEdgeAgreement?: number;
}

export interface PdncNovelScore {
  slug: string;
  split: 'dev' | 'held-out';
  speakerAccuracy: number;
}

export interface PdncScoresData {
  overall: PdncSplitSummary;
  dev: PdncSplitSummary;
  heldOut: PdncSplitSummary;
  novels: PdncNovelScore[];
}

export function extractPdncScores(
  scoreMap: Record<string, { value: number; better: 'higher' | 'lower' }>,
  source?: string,
): PdncScoresData;

export function buildPdncScoresMarkdown(params: {
  pdnc: PdncScoresData;
  commitSha?: string;
  sourcePath?: string;
}): string;

export function extractMarkedPdncSection(markdown: string): string | null;

export function mergePdncSection(existingMarkdown: string, pdncSection: string): string;

export function parseScoresReportArgs(argv?: string[]): {
  scoresPath: string;
  outputPath: string;
  check: boolean;
};

export function generateScoresReport(options?: {
  cwd?: string;
  scoresPath?: string;
  outputPath?: string;
  commitSha?: string;
  check?: boolean;
  quiet?: boolean;
}): {
  outputPath: string;
  markdown: string;
  pdnc: PdncScoresData;
  updated: boolean;
};
