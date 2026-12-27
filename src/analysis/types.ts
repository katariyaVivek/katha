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
  /** Optional book authors from EPUB metadata to distinguish author vs non-author prefaces. */
  readonly authors?: readonly string[] | undefined;
  /** Optional book title from EPUB metadata to assist title-page detection. */
  readonly bookTitle?: string | undefined;
  /** Optional explicit non-story character ranges marked by EPUB semantics (e.g. `epub:type`). */
  readonly excludedRanges?: readonly TextSpan[] | undefined;
}

export type AttributionConfidence = 'high' | 'medium' | 'low';

export type StoryItemSource = 'rules' | 'ai' | 'user';

export interface DiscoveredCharacter {
  readonly id: string;
  readonly mainName: string;
  readonly aliases: readonly string[];
  readonly firstAppearanceOffset: number;
  readonly lastAppearanceOffset: number;
  readonly mentionCount: number;
  readonly descriptionSoFar?: string;
  readonly descriptionSource?: StoryItemSource;
  readonly source?: StoryItemSource;
  readonly aiMergedFrom?: readonly string[];
}

export interface QuotationAttribution {
  readonly quoteId: string;
  readonly speaker: string | null;
  readonly characterId: string | null;
  readonly confidence?: AttributionConfidence;
  readonly addressee?: string | null;
  readonly addresseeCharacterId?: string | null;
  readonly addresseeConfidence?: AttributionConfidence;
  readonly source?: StoryItemSource;
}

export type CharacterRelationKind = 'explicit' | 'talks-to' | 'appears-with';

export interface CharacterRelation {
  readonly sourceCharacterId: string;
  readonly targetCharacterId: string;
  readonly kind: CharacterRelationKind;
  readonly label: string;
  readonly count: number;
  readonly evidenceOffset: number;
  readonly source?: StoryItemSource;
}

export interface StoryAnalysisResult {
  readonly characters: readonly DiscoveredCharacter[];
  readonly quotations: readonly QuotationAttribution[];
  readonly relations?: readonly CharacterRelation[];
}
