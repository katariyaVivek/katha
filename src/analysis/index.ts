// Pure TypeScript entry point for offline, deterministic story analysis.
// Executed directly by Node 22 via native type-stripping (zero build step,
// zero network calls, zero AI models, zero corpus data).
import { analyzeCharactersPass } from './characters.ts';
import { attributeQuotationsWithPairs, extractQuotations } from './quotations.ts';
import { extractCharacterRelations } from './relations.ts';
import type {
  AnalyzeStoryInput,
  StoryAnalysisResult,
} from './types.ts';

export { discoverCharacters } from './characters.ts';
export { extractQuotations } from './quotations.ts';
export { extractCharacterRelations } from './relations.ts';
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

/**
 * Analyzes plain text up to the reader's current position and attributes
 * quotations (provided or extracted from `text`) and character relations
 * to discovered characters.
 */
export function analyzeStory(input: AnalyzeStoryInput): StoryAnalysisResult {
  const characterPass = analyzeCharactersPass(input.text);
  const inputQuotations = input.quotations ?? extractQuotations(input.text);
  const { attributions: quotations, dialoguePairs } = attributeQuotationsWithPairs(
    input.text,
    inputQuotations,
    characterPass,
  );
  const relations = extractCharacterRelations(input.text, characterPass, dialoguePairs);

  if (relations.length === 0) {
    return {
      characters: characterPass.characters,
      quotations,
    };
  }

  return {
    characters: characterPass.characters,
    quotations,
    relations,
  };
}
