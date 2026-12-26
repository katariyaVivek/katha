import type { AiProvider } from '../src/ai/types.ts';
import type { AnalyzeStoryInput, StoryAnalysisResult } from '../src/analysis/types.ts';

export interface RecordPdncArgs {
  corpusDir: string;
  fixturesDir: string;
  model: string;
  novels: string[] | null;
  maxChapters: number | null;
  maxChapterChars: number;
}

export interface RecordPdncAiOptions {
  corpusDir?: string;
  fixturesDir?: string;
  model?: string;
  apiKey?: string;
  novels?: readonly string[] | null;
  maxChapters?: number | null;
  maxChapterChars?: number;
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
  summary?: {
    overall: number;
    dev: number;
    heldOut: number;
  };
}

export function parseRecordArgs(argv?: readonly string[]): RecordPdncArgs;
export function recordPdncAiFixtures(options?: RecordPdncAiOptions): Promise<RecordPdncAiResult>;
