import { splitPrefixIntoChapters, type ChapterSpan } from './chapters';
import {
  buildFamilyTree,
  type FamilyGroup,
  type FamilyLink,
  type FamilyTree,
} from './family-tree';
import type { DetectMatterOptions } from './matter';
import type {
  CharacterRelation,
  CharacterRelationKind,
  DiscoveredCharacter,
  StoryAnalysisResult,
  StoryItemSource,
} from './types';

export type WhosWhoSortOrder = 'importance' | 'first-appearance';

export interface CharacterAppearanceLocation {
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
}

export interface WhosWhoFamilyLink extends FamilyLink {
  readonly passage: CharacterAppearanceLocation;
}

export interface WhosWhoFamilyGroup extends Omit<FamilyGroup, 'links'> {
  readonly links: readonly WhosWhoFamilyLink[];
}

export interface WhosWhoFamilyTree {
  readonly families: readonly WhosWhoFamilyGroup[];
}

export interface WhosWhoCharacterRelation {
  readonly targetCharacterId: string;
  readonly targetName: string;
  readonly kind: CharacterRelationKind;
  readonly label: string;
  readonly count: number;
  readonly evidenceOffset: number;
  readonly passage: CharacterAppearanceLocation;
  readonly source?: StoryItemSource;
}

export interface WhosWhoCharacter {
  readonly id: string;
  readonly mainName: string;
  readonly aliases: readonly string[];
  readonly firstAppearanceOffset: number;
  readonly lastAppearanceOffset: number;
  readonly mentionCount: number;
  readonly speakingLineCount?: number;
  readonly totalRelationCount?: number;
  readonly firstAppearance: CharacterAppearanceLocation;
  readonly lastAppearance: CharacterAppearanceLocation;
  readonly relations?: readonly WhosWhoCharacterRelation[];
  readonly descriptionSoFar?: string;
  readonly descriptionSource?: StoryItemSource;
  readonly source?: StoryItemSource;
  readonly aiMergedFrom?: readonly string[];
}

const HONORIFIC_TOKENS = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'doctor',
  'prof',
  'professor',
  'sir',
  'lady',
  'lord',
  'capt',
  'captain',
  'col',
  'colonel',
  'maj',
  'major',
  'gen',
  'general',
  'lt',
  'lieutenant',
  'sgt',
  'sergeant',
  'rev',
  'reverend',
  'father',
  'mother',
  'brother',
  'sister',
  'squire',
  'king',
  'queen',
  'prince',
  'princess',
  'duke',
  'duchess',
  'count',
  'baron',
  'the',
]);

export const MAX_SECTION_TITLE_LENGTH = 256;

function clampSectionTitle(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  let end = maxLength;
  const lastCodeUnit = trimmed.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return trimmed.slice(0, end).trimEnd();
}

export interface WhosWhoSectionInfo {
  readonly index: number;
  readonly title?: string | undefined;
}

function resolveSectionTitle(
  sections: readonly WhosWhoSectionInfo[],
  sectionIndex: number,
): string {
  const rawTitle = sections[sectionIndex]?.title;
  if (typeof rawTitle === 'string') {
    const clamped = clampSectionTitle(rawTitle, MAX_SECTION_TITLE_LENGTH);
    if (clamped.length > 0) {
      return clamped;
    }
  }
  return `Section ${sectionIndex + 1}`;
}

export interface PrecomputedChapterLayout {
  readonly chapterSpans?: readonly ChapterSpan[] | undefined;
  readonly sectionPrefixStarts?: readonly number[] | undefined;
}

export function computeSectionPrefixStarts(prefixSections: readonly string[]): number[] {
  const starts: number[] = [];
  let cursor = 0;
  for (let i = 0; i < prefixSections.length; i += 1) {
    starts.push(cursor);
    cursor += (prefixSections[i]?.length ?? 0) + 1;
  }
  return starts;
}

function mapPrefixOffsetWithChapters(
  chapterSpans: readonly ChapterSpan[],
  sectionPrefixStarts: readonly number[],
  prefixSections: readonly string[],
  sectionInfos: readonly WhosWhoSectionInfo[],
  offset: number,
): CharacterAppearanceLocation {
  if (prefixSections.length === 0) {
    return {
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: resolveSectionTitle(sectionInfos, 0),
    };
  }

  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;

  if (chapterSpans.length > 0) {
    for (let i = 0; i < chapterSpans.length; i += 1) {
      const span = chapterSpans[i]!;
      const isLast = i === chapterSpans.length - 1;
      const inSpan =
        safeOffset >= span.prefixStartOffset &&
        (safeOffset < span.prefixEndOffset ||
          (safeOffset === span.prefixEndOffset &&
            (isLast || chapterSpans[i + 1]!.sectionIndex !== span.sectionIndex)));
      if (inSpan || isLast) {
        const sectionText = prefixSections[span.sectionIndex] ?? '';
        const sectionStart = sectionPrefixStarts[span.sectionIndex] ?? 0;
        const relativeOffset = Math.max(0, Math.min(safeOffset - sectionStart, sectionText.length));
        return {
          sectionIndex: span.sectionIndex,
          characterOffset: relativeOffset,
          sectionTitle: span.title,
        };
      }
      if (safeOffset < span.prefixStartOffset) {
        // Offset fell in a skipped leading preamble before the first chapter span
        break;
      }
    }
  }

  let cursor = 0;
  for (let i = 0; i < prefixSections.length; i += 1) {
    const sectionText = prefixSections[i] ?? '';
    const sectionStart = cursor;
    const sectionEnd = sectionStart + sectionText.length;

    if (safeOffset <= sectionEnd || i === prefixSections.length - 1) {
      const relativeOffset = Math.max(0, Math.min(safeOffset - sectionStart, sectionText.length));
      return {
        sectionIndex: i,
        characterOffset: relativeOffset,
        sectionTitle: resolveSectionTitle(sectionInfos, i),
      };
    }

    // Account for the single '\n' separator added by extractPrefixText
    cursor = sectionEnd + 1;
  }

  const lastIndex = prefixSections.length - 1;
  return {
    sectionIndex: lastIndex,
    characterOffset: Math.max(0, (prefixSections[lastIndex] ?? '').length),
    sectionTitle: resolveSectionTitle(sectionInfos, lastIndex),
  };
}

/**
 * Maps a character offset in `prefix.text` (the `\n`-joined `prefix.sections`)
 * back to its exact `(sectionIndex, characterOffset, sectionTitle)` in the book,
 * resolving in-file chapter headings when a spine file contains multiple chapters.
 */
export function mapPrefixOffsetToLocation(
  prefixSections: readonly string[],
  sectionInfos: readonly WhosWhoSectionInfo[],
  offset: number,
  matterOptions?: DetectMatterOptions,
): CharacterAppearanceLocation {
  const chapterSpans = splitPrefixIntoChapters(prefixSections, sectionInfos, matterOptions);
  const sectionPrefixStarts = computeSectionPrefixStarts(prefixSections);
  return mapPrefixOffsetWithChapters(
    chapterSpans,
    sectionPrefixStarts,
    prefixSections,
    sectionInfos,
    offset,
  );
}

/**
 * Computes a deterministic, strictly no-spoiler importance score for a character
 * from speaking lines, mentions, and relations discovered up to the reader's position.
 */
export function computeCharacterImportance(
  character: Pick<
    WhosWhoCharacter,
    'mentionCount' | 'speakingLineCount' | 'totalRelationCount' | 'relations'
  >,
): number {
  const speakingLines = character.speakingLineCount ?? 0;
  const mentions = character.mentionCount;
  const relationCount = character.totalRelationCount ?? (character.relations?.length ?? 0);
  return speakingLines * 3 + mentions + relationCount * 2;
}

/**
 * Sorts Who's who characters deterministically either by importance so far
 * (speaking lines, mentions, relations) or by first appearance order.
 */
export function sortWhosWhoCharacters<T extends WhosWhoCharacter>(
  characters: readonly T[],
  order: WhosWhoSortOrder = 'importance',
): T[] {
  const sorted = [...characters];
  if (order === 'first-appearance') {
    sorted.sort((a, b) => {
      if (a.firstAppearanceOffset !== b.firstAppearanceOffset) {
        return a.firstAppearanceOffset - b.firstAppearanceOffset;
      }
      return a.id.localeCompare(b.id);
    });
    return sorted;
  }

  sorted.sort((a, b) => {
    const scoreDiff = computeCharacterImportance(b) - computeCharacterImportance(a);
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    const speakingDiff = (b.speakingLineCount ?? 0) - (a.speakingLineCount ?? 0);
    if (speakingDiff !== 0) {
      return speakingDiff;
    }
    if (b.mentionCount !== a.mentionCount) {
      return b.mentionCount - a.mentionCount;
    }
    if (a.firstAppearanceOffset !== b.firstAppearanceOffset) {
      return a.firstAppearanceOffset - b.firstAppearanceOffset;
    }
    return a.id.localeCompare(b.id);
  });
  return sorted;
}

const MAX_DISPLAY_RELATIONS_PER_CHARACTER = 5;

function curateRelationsForCharacter(
  characterId: string,
  allRelations: readonly CharacterRelation[] | undefined,
  nameById: ReadonlyMap<string, string>,
  resolveOffset: (offset: number) => CharacterAppearanceLocation,
): WhosWhoCharacterRelation[] {
  if (!allRelations || allRelations.length === 0) {
    return [];
  }

  const mine = allRelations.filter(
    (rel) =>
      rel.sourceCharacterId === characterId &&
      rel.targetCharacterId !== characterId &&
      nameById.has(rel.targetCharacterId),
  );
  if (mine.length === 0) {
    return [];
  }

  const explicit = mine.filter((rel) => rel.kind === 'explicit');
  const talksTo = mine.filter((rel) => rel.kind === 'talks-to');
  const appearsWith = mine.filter((rel) => rel.kind === 'appears-with');

  const selected: CharacterRelation[] = [];
  const talkedToTargets = new Set<string>();

  for (const rel of explicit) {
    if (selected.length >= MAX_DISPLAY_RELATIONS_PER_CHARACTER) break;
    selected.push(rel);
  }
  for (const rel of talksTo) {
    if (selected.length >= MAX_DISPLAY_RELATIONS_PER_CHARACTER) break;
    selected.push(rel);
    talkedToTargets.add(rel.targetCharacterId);
  }
  for (const rel of appearsWith) {
    if (selected.length >= MAX_DISPLAY_RELATIONS_PER_CHARACTER) break;
    if (talkedToTargets.has(rel.targetCharacterId)) {
      continue;
    }
    selected.push(rel);
  }

  return selected.map((rel) => ({
    targetCharacterId: rel.targetCharacterId,
    targetName: nameById.get(rel.targetCharacterId) ?? rel.targetCharacterId,
    kind: rel.kind,
    label: rel.label,
    count: rel.count,
    evidenceOffset: rel.evidenceOffset,
    passage: resolveOffset(rel.evidenceOffset),
    ...(rel.source !== undefined ? { source: rel.source } : {}),
  }));
}

/**
 * Converts a `StoryAnalysisResult` computed from a no-spoiler prefix into
 * UI-ready `WhosWhoCharacter` entries with resolved chapter appearance,
 * speaking/relation counts for importance ranking, and relation passage links.
 */
export function buildWhosWhoCharacters(
  result: StoryAnalysisResult,
  prefixSections: readonly string[],
  sectionInfos: readonly WhosWhoSectionInfo[],
  matterOptions?: DetectMatterOptions,
  precomputed?: PrecomputedChapterLayout,
): WhosWhoCharacter[] {
  const chapterSpans =
    precomputed?.chapterSpans ??
    splitPrefixIntoChapters(prefixSections, sectionInfos, matterOptions);
  const sectionPrefixStarts =
    precomputed?.sectionPrefixStarts ?? computeSectionPrefixStarts(prefixSections);
  const resolveOffset = (offset: number): CharacterAppearanceLocation =>
    mapPrefixOffsetWithChapters(
      chapterSpans,
      sectionPrefixStarts,
      prefixSections,
      sectionInfos,
      offset,
    );

  const nameById = new Map<string, string>();
  for (const character of result.characters) {
    nameById.set(character.id, character.mainName);
  }

  const speakingCountById = new Map<string, number>();
  for (const quote of result.quotations) {
    if (quote.characterId && nameById.has(quote.characterId)) {
      speakingCountById.set(quote.characterId, (speakingCountById.get(quote.characterId) ?? 0) + 1);
    }
  }

  const relationTargetsById = new Map<string, Set<string>>();
  for (const rel of result.relations ?? []) {
    if (
      rel.sourceCharacterId === rel.targetCharacterId ||
      !nameById.has(rel.sourceCharacterId) ||
      !nameById.has(rel.targetCharacterId)
    ) {
      continue;
    }
    let setA = relationTargetsById.get(rel.sourceCharacterId);
    if (!setA) {
      setA = new Set<string>();
      relationTargetsById.set(rel.sourceCharacterId, setA);
    }
    setA.add(rel.targetCharacterId);

    let setB = relationTargetsById.get(rel.targetCharacterId);
    if (!setB) {
      setB = new Set<string>();
      relationTargetsById.set(rel.targetCharacterId, setB);
    }
    setB.add(rel.sourceCharacterId);
  }

  return result.characters.map((character: DiscoveredCharacter) => ({
    id: character.id,
    mainName: character.mainName,
    aliases: [...character.aliases],
    firstAppearanceOffset: character.firstAppearanceOffset,
    lastAppearanceOffset: character.lastAppearanceOffset,
    mentionCount: character.mentionCount,
    speakingLineCount: speakingCountById.get(character.id) ?? 0,
    totalRelationCount: relationTargetsById.get(character.id)?.size ?? 0,
    firstAppearance: resolveOffset(character.firstAppearanceOffset),
    lastAppearance: resolveOffset(character.lastAppearanceOffset),
    relations: curateRelationsForCharacter(character.id, result.relations, nameById, resolveOffset),
    ...(character.descriptionSoFar !== undefined ? { descriptionSoFar: character.descriptionSoFar } : {}),
    ...(character.descriptionSource !== undefined ? { descriptionSource: character.descriptionSource } : {}),
    ...(character.source !== undefined ? { source: character.source } : {}),
    ...(character.aiMergedFrom !== undefined && character.aiMergedFrom.length > 0
      ? { aiMergedFrom: [...character.aiMergedFrom] }
      : {}),
  }));
}

function attachFamilyPassages(
  tree: FamilyTree,
  resolvePassage: (link: FamilyLink) => CharacterAppearanceLocation,
): WhosWhoFamilyTree {
  return {
    families: tree.families.map((family) => ({
      ...family,
      links: family.links.map((link) => ({
        ...link,
        passage: resolvePassage(link),
      })),
    })),
  };
}

/**
 * Builds a UI-ready `WhosWhoFamilyTree` from a `StoryAnalysisResult` computed
 * strictly from the no-spoiler prefix, resolving every link's `evidenceOffset`
 * to its exact book passage location.
 */
export function buildWhosWhoFamilyTree(
  result: StoryAnalysisResult,
  prefixSections: readonly string[],
  sectionInfos: readonly WhosWhoSectionInfo[],
  matterOptions?: DetectMatterOptions,
  precomputed?: PrecomputedChapterLayout,
): WhosWhoFamilyTree {
  const chapterSpans =
    precomputed?.chapterSpans ??
    splitPrefixIntoChapters(prefixSections, sectionInfos, matterOptions);
  const sectionPrefixStarts =
    precomputed?.sectionPrefixStarts ?? computeSectionPrefixStarts(prefixSections);
  const tree = buildFamilyTree(result);
  return attachFamilyPassages(tree, (link) =>
    mapPrefixOffsetWithChapters(
      chapterSpans,
      sectionPrefixStarts,
      prefixSections,
      sectionInfos,
      link.evidenceOffset,
    ),
  );
}

/**
 * Fallback helper that builds a `WhosWhoFamilyTree` directly from already-resolved
 * `WhosWhoCharacter` entries (e.g. when loaded from IndexedDB cache or unit tests).
 */
export function buildWhosWhoFamilyTreeFromCharacters(
  characters: readonly WhosWhoCharacter[],
): WhosWhoFamilyTree {
  const relations: CharacterRelation[] = [];
  const passageByKey = new Map<string, CharacterAppearanceLocation>();
  const charById = new Map<string, WhosWhoCharacter>();

  for (const character of characters) {
    charById.set(character.id, character);
    for (const rel of character.relations ?? []) {
      relations.push({
        sourceCharacterId: character.id,
        targetCharacterId: rel.targetCharacterId,
        kind: rel.kind,
        label: rel.label,
        count: rel.count,
        evidenceOffset: rel.evidenceOffset,
        ...(rel.source !== undefined ? { source: rel.source } : {}),
      });
      passageByKey.set(`${character.id}|${rel.targetCharacterId}`, rel.passage);
      if (!passageByKey.has(`${rel.targetCharacterId}|${character.id}`)) {
        passageByKey.set(`${rel.targetCharacterId}|${character.id}`, rel.passage);
      }
    }
  }

  const tree = buildFamilyTree({ characters, relations });
  return attachFamilyPassages(tree, (link) => {
    const exact = passageByKey.get(`${link.sourceId}|${link.targetId}`);
    if (exact) {
      return exact;
    }
    const target = charById.get(link.targetId);
    const source = charById.get(link.sourceId);
    if (target && source) {
      return target.firstAppearanceOffset >= source.firstAppearanceOffset
        ? target.firstAppearance
        : source.firstAppearance;
    }
    return (
      target?.firstAppearance ??
      source?.firstAppearance ?? { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Section 1' }
    );
  });
}

/**
 * Normalizes a selected text span or character name for case-insensitive
 * matching: strips surrounding punctuation/quotes and possessive endings.
 */
export function normalizeNameQuery(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    return '';
  }
  let cleaned = collapsed
    .replace(/^[\s"'“”‘’()[\]{},.;:!?—–-]+/u, '')
    .replace(/[\s"'“”‘’()[\]{},.;:!?—–-]+$/u, '');
  cleaned = cleaned.replace(/(?:'s|\u2019s|['\u2019])$/iu, '');
  cleaned = cleaned.replace(/[\s"'“”‘’()[\]{},.;:!?—–-]+$/u, '');
  return cleaned.replace(/\./g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function tokenizeNameParts(normalizedName: string): string[] {
  return normalizedName
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * Matches a short selected text span from chapter content against characters
 * discovered up to the reader's current position (strictly no-spoiler).
 *
 * Returns `null` for multi-sentence passages so normal highlight selections
 * are never mistaken for character name lookups.
 */
export function findCharacterBySelectedName(
  characters: readonly WhosWhoCharacter[],
  selectedText: string,
): WhosWhoCharacter | null {
  if (characters.length === 0) {
    return null;
  }

  const trimmed = selectedText.trim();
  if (trimmed.length === 0 || trimmed.length > 80 || /[\r\n!?]/.test(trimmed)) {
    return null;
  }

  const query = normalizeNameQuery(trimmed);
  if (query.length === 0) {
    return null;
  }

  const queryParts = tokenizeNameParts(query);
  if (queryParts.length === 0 || queryParts.length > 6) {
    return null;
  }

  // 1. Exact match against mainName or any alias
  for (const character of characters) {
    if (normalizeNameQuery(character.mainName) === query) {
      return character;
    }
    for (const alias of character.aliases) {
      if (normalizeNameQuery(alias) === query) {
        return character;
      }
    }
  }

  // 2. Unique single-word name token match (e.g. selecting "Livesey" when mainName is "Dr. Livesey")
  if (queryParts.length === 1) {
    const token = queryParts[0]!;
    if (token.length >= 3 && !HONORIFIC_TOKENS.has(token)) {
      const tokenMatches: WhosWhoCharacter[] = [];
      for (const character of characters) {
        const allNames = [character.mainName, ...character.aliases];
        const hasToken = allNames.some((name) => {
          const parts = tokenizeNameParts(normalizeNameQuery(name));
          return parts.some((part) => part === token && !HONORIFIC_TOKENS.has(part));
        });
        if (hasToken) {
          tokenMatches.push(character);
        }
      }
      if (tokenMatches.length === 1) {
        return tokenMatches[0]!;
      }
    }
  }

  return null;
}
