// Pure, erasable TypeScript contract for offline, deterministic story analysis.
// Keep this module free of non-erasable TypeScript syntax (enums, namespaces,
// constructor parameter properties) so Node 22 executes it directly without a build step.

export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

export interface AnalysisQuotationInput {
  readonly id: string;
  readonly text: string;
  readonly spans: readonly TextSpan[];
}

export interface AnalyzeStoryInput {
  /** Plain text read by the reader up to the current position (no-spoiler prefix). */
  readonly text: string;
  /** Optional pre-segmented quotation spans to attribute within `text`. */
  readonly quotations?: readonly AnalysisQuotationInput[] | undefined;
}

export interface DiscoveredCharacter {
  readonly id: string;
  readonly mainName: string;
  readonly aliases: readonly string[];
  readonly firstAppearanceOffset: number;
  readonly lastAppearanceOffset: number;
  readonly mentionCount: number;
}

export interface QuotationAttribution {
  readonly quoteId: string;
  readonly speaker: string | null;
  readonly characterId: string | null;
}

export type CharacterRelationKind = 'explicit' | 'talks-to' | 'appears-with';

export interface CharacterRelation {
  readonly sourceCharacterId: string;
  readonly targetCharacterId: string;
  readonly kind: CharacterRelationKind;
  readonly label: string;
  readonly count: number;
  readonly evidenceOffset: number;
}

export interface StoryAnalysisResult {
  readonly characters: readonly DiscoveredCharacter[];
  readonly quotations: readonly QuotationAttribution[];
  readonly relations?: readonly CharacterRelation[];
}
