// Pure TypeScript entry point for offline, deterministic story analysis.
// Executed directly by Node 22 via native type-stripping (zero build step,
// zero network calls, zero AI models, zero corpus data).
import { analyzeCharactersPass } from './characters.ts';
import { attachOfflineCharacterDescriptions } from './character-summary.ts';
import { maskNonStoryMatter } from './matter.ts';
import { attributeQuotationsWithPairs, extractQuotations } from './quotations.ts';
import { extractCharacterRelations } from './relations.ts';
import type {
  AnalysisQuotationInput,
  AnalyzeStoryInput,
  StoryAnalysisResult,
} from './types.ts';

export { discoverCharacters } from './characters.ts';
export {
  attachOfflineCharacterDescriptions,
  synthesizeCharacterDescriptionSoFar,
  type CharacterSummaryInput,
  type CharacterSummaryRelation,
} from './character-summary.ts';
export {
  detectNonStoryMatter,
  maskNonStoryMatter,
  STORY_CHAPTER_HEADING_RE,
  type DetectMatterOptions,
  type ExcludedMatterSpan,
  type MaskNonStoryMatterResult,
  type MatterCategory,
} from './matter.ts';
export {
  findChapterHeadings,
  MAX_CHAPTER_TITLE_LENGTH,
  splitPrefixIntoChapters,
  type ChapterHeadingMatch,
  type ChapterSectionInfo,
  type ChapterSpan,
} from './chapters.ts';
export { extractQuotations, type ResolvedConversationTurn } from './quotations.ts';
export {
  buildTurnBasedTalksToEdges,
  extractCharacterRelations,
  type BuildTurnBasedTalksToEdgesOptions,
  type TurnBasedTalksToEdge,
} from './relations.ts';
export {
  buildRelationshipMap,
  type RelationshipMap,
  type RelationshipMapEdge,
  type RelationshipMapInput,
  type RelationshipMapNode,
} from './relationship-map.ts';
export {
  buildFamilyTree,
  extractCharacterSurname,
  type FamilyGroup,
  type FamilyLink,
  type FamilyLinkStrength,
  type FamilyMemberNode,
  type FamilyTree,
  type FamilyTreeCharacterInput,
  type FamilyTreeInput,
} from './family-tree.ts';
export {
  buildStoryTimeline,
  type BuildStoryTimelineInput,
  type StoryTimeline,
  type TimelineChapter,
  type TimelineCharacterAppearance,
  type TimelineEvent,
  type TimelinePassageLocation,
  type TimelineSectionInfo,
  type TimelineSpeaker,
} from './timeline.ts';
export type {
  AnalysisQuotationInput,
  AnalyzeStoryInput,
  AttributionConfidence,
  CharacterRelation,
  CharacterRelationKind,
  DiscoveredCharacter,
  QuotationAttribution,
  StoryAnalysisResult,
  StoryItemSource,
  TextSpan,
} from './types.ts';

export interface StoryAnalysisWithQuotations {
  readonly result: StoryAnalysisResult;
  readonly extractedQuotations: readonly AnalysisQuotationInput[];
}

/**
 * Analyzes plain text up to the reader's current position and returns both the
 * `StoryAnalysisResult` and the extracted quotation spans from the single
 * masking/quotation pass so downstream builders (e.g. timeline) do not repeat it.
 */
export function analyzeStoryWithQuotations(
  input: AnalyzeStoryInput,
): StoryAnalysisWithQuotations {
  const { maskedText } = maskNonStoryMatter(input.text, {
    ...(input.authors !== undefined ? { authors: input.authors } : {}),
    ...(input.bookTitle !== undefined ? { bookTitle: input.bookTitle } : {}),
    ...(input.excludedRanges !== undefined ? { excludedRanges: input.excludedRanges } : {}),
  });
  const characterPass = analyzeCharactersPass(maskedText);
  const inputQuotations = input.quotations ?? extractQuotations(maskedText);
  const {
    attributions: quotations,
    dialoguePairs,
    conversationTurns,
    firstNonLowSpokeOffsets,
    firstHighSpokeOffsets,
  } = attributeQuotationsWithPairs(maskedText, inputQuotations, characterPass);
  const relations = extractCharacterRelations(
    maskedText,
    characterPass,
    dialoguePairs,
    firstHighSpokeOffsets,
    conversationTurns,
    firstNonLowSpokeOffsets,
  );

  const speakingCountById = new Map<string, number>();
  for (const quote of quotations) {
    if (quote.characterId) {
      speakingCountById.set(
        quote.characterId,
        (speakingCountById.get(quote.characterId) ?? 0) + 1,
      );
    }
  }
  const characters = attachOfflineCharacterDescriptions(
    characterPass.characters,
    speakingCountById,
    relations,
  );

  const result: StoryAnalysisResult =
    relations.length === 0
      ? {
          characters,
          quotations,
        }
      : {
          characters,
          quotations,
          relations,
        };

  return {
    result,
    extractedQuotations: inputQuotations,
  };
}

/**
 * Analyzes plain text up to the reader's current position and attributes
 * quotations (provided or extracted from `text`) and character relations
 * to discovered characters.
 */
export function analyzeStory(input: AnalyzeStoryInput): StoryAnalysisResult {
  return analyzeStoryWithQuotations(input).result;
}
