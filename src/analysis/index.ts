// Pure TypeScript entry point for offline, deterministic story analysis.
// Executed directly by Node 22 via native type-stripping (zero build step,
// zero network calls, zero AI models, zero corpus data).
import { analyzeCharactersPass } from './characters.ts';
import { attributeQuotations, extractQuotations } from './quotations.ts';
import type {
  AnalyzeStoryInput,
  StoryAnalysisResult,
} from './types.ts';

export { discoverCharacters } from './characters.ts';
export { extractQuotations } from './quotations.ts';
export type {
  AnalysisQuotationInput,
  AnalyzeStoryInput,
  DiscoveredCharacter,
  QuotationAttribution,
  StoryAnalysisResult,
  TextSpan,
} from './types.ts';

/**
 * Analyzes plain text up to the reader's current position and attributes
 * quotations (provided or extracted from `text`) to discovered characters.
 */
export function analyzeStory(input: AnalyzeStoryInput): StoryAnalysisResult {
  const characterPass = analyzeCharactersPass(input.text);
  const inputQuotations = input.quotations ?? extractQuotations(input.text);
  const quotations = attributeQuotations(input.text, inputQuotations, characterPass);

  return {
    characters: characterPass.characters,
    quotations,
  };
}
