// Pure TypeScript entry point for offline, deterministic story analysis.
// Executed directly by Node 22 via native type-stripping (zero build step,
// zero network calls, zero AI models, zero corpus data).
import type {
  AnalyzeStoryInput,
  QuotationAttribution,
  StoryAnalysisResult,
} from './types.ts';

export type {
  AnalysisQuotationInput,
  AnalyzeStoryInput,
  DiscoveredCharacter,
  QuotationAttribution,
  StoryAnalysisResult,
  TextSpan,
} from './types.ts';

/**
 * Analyzes plain text up to the reader's current position and attributes any
 * provided quotations to discovered characters.
 *
 * Step 1 baseline contract: returns an empty character list and unattributed
 * quotations so downstream evaluation harnesses can establish an honest initial
 * baseline before character discovery and speaker attribution heuristics land.
 */
export function analyzeStory(input: AnalyzeStoryInput): StoryAnalysisResult {
  const inputQuotations = input.quotations ?? [];
  const quotations: QuotationAttribution[] = inputQuotations.map((quotation) => ({
    quoteId: quotation.id,
    speaker: null,
    characterId: null,
  }));

  return {
    characters: [],
    quotations,
  };
}
