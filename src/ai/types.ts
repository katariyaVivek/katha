// Pure, erasable TypeScript contract for optional AI story-analysis providers.
// Keep this module free of non-erasable TypeScript syntax (enums, namespaces,
// constructor parameter properties) so Node 22 can import it directly without a build step.

import type {
  AnalysisQuotationInput,
  DiscoveredCharacter,
  QuotationAttribution,
} from '../analysis/types.ts';

export type OpenAiCompatiblePresetId =
  | 'openrouter'
  | 'groq'
  | 'mistral'
  | 'deepseek'
  | 'xai'
  | 'together';

export type SelectableAiProviderId =
  | 'anthropic'
  | 'openai'
  | 'google'
  | OpenAiCompatiblePresetId
  | 'local'
  | 'custom';

export type AiProviderId = SelectableAiProviderId | 'fixture';

export type AiSuggestionConfidence = 'high' | 'medium' | 'low';

/**
 * Input sent to an AI story-analysis provider.
 *
 * No-spoiler invariant: `chapterTextUpToPosition`, `quotations`,
 * `ruleBasedCharacters`, and `ruleBasedAttributions` must only reflect text
 * up to the reader's current position.
 */
export interface AiStoryAnalysisRequest {
  /** Chapter text up to the reader's current position (no-spoiler prefix). */
  readonly chapterTextUpToPosition: string;
  /** Optional pre-segmented quotation inputs within `chapterTextUpToPosition`. */
  readonly quotations?: readonly AnalysisQuotationInput[];
  /** Rule-based characters discovered from the text read so far. */
  readonly ruleBasedCharacters: readonly DiscoveredCharacter[];
  /** Rule-based quotation speaker attributions computed from the text read so far. */
  readonly ruleBasedAttributions: readonly QuotationAttribution[];
}

export interface AiSpeakerSuggestion {
  readonly quoteId: string;
  readonly speaker: string | null;
  readonly characterId: string | null;
  readonly confidence?: AiSuggestionConfidence;
  readonly addressee?: string | null;
  readonly addresseeCharacterId?: string | null;
  readonly addresseeConfidence?: AiSuggestionConfidence;
  readonly rationale?: string;
}

export interface AiCharacterSuggestion {
  readonly characterId: string;
  readonly mainName: string;
  readonly aliases?: readonly string[];
  /** Short spoiler-free one-sentence description based only on text read so far. */
  readonly descriptionSoFar?: string;
  /** Optional merge target when two rule-based clusters represent the same character. */
  readonly mergeWithCharacterId?: string | null;
  /** Optional source cluster ID when one rule-based cluster should be split into two distinct characters. */
  readonly splitFromCharacterId?: string | null;
}

export interface AiStoryAnalysisResponse {
  readonly provider: AiProviderId;
  readonly model: string;
  /** Always `'ai'` so callers can mark AI output honestly per PRODUCT.md. */
  readonly source: 'ai';
  readonly speakerSuggestions: readonly AiSpeakerSuggestion[];
  readonly characterSuggestions: readonly AiCharacterSuggestion[];
}

export interface AiProviderRequestOptions {
  readonly signal?: AbortSignal;
}

export interface AiProvider {
  readonly id: AiProviderId;
  readonly displayName: string;
  suggestStoryAnalysis(
    request: AiStoryAnalysisRequest,
    options?: AiProviderRequestOptions,
  ): Promise<AiStoryAnalysisResponse>;
}
