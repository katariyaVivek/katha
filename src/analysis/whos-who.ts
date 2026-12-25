import type { SectionInfo } from '../renderer/contract';
import type { DiscoveredCharacter, StoryAnalysisResult } from './types';

export interface CharacterAppearanceLocation {
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
}

export interface WhosWhoCharacter {
  readonly id: string;
  readonly mainName: string;
  readonly aliases: readonly string[];
  readonly firstAppearanceOffset: number;
  readonly lastAppearanceOffset: number;
  readonly mentionCount: number;
  readonly firstAppearance: CharacterAppearanceLocation;
  readonly lastAppearance: CharacterAppearanceLocation;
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

function resolveSectionTitle(
  sections: readonly Pick<SectionInfo, 'index' | 'title'>[],
  sectionIndex: number,
): string {
  const rawTitle = sections[sectionIndex]?.title;
  if (typeof rawTitle === 'string') {
    const trimmed = rawTitle.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return `Section ${sectionIndex + 1}`;
}

/**
 * Maps a character offset in `prefix.text` (the `\n`-joined `prefix.sections`)
 * back to its exact `(sectionIndex, characterOffset, sectionTitle)` in the book.
 */
export function mapPrefixOffsetToLocation(
  prefixSections: readonly string[],
  sectionInfos: readonly Pick<SectionInfo, 'index' | 'title'>[],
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
 * Converts a `StoryAnalysisResult` computed from a no-spoiler prefix into
 * UI-ready `WhosWhoCharacter` entries with resolved section appearance links.
 */
export function buildWhosWhoCharacters(
  result: StoryAnalysisResult,
  prefixSections: readonly string[],
  sectionInfos: readonly Pick<SectionInfo, 'index' | 'title'>[],
): WhosWhoCharacter[] {
  return result.characters.map((character: DiscoveredCharacter) => ({
    id: character.id,
    mainName: character.mainName,
    aliases: [...character.aliases],
    firstAppearanceOffset: character.firstAppearanceOffset,
    lastAppearanceOffset: character.lastAppearanceOffset,
    mentionCount: character.mentionCount,
    firstAppearance: mapPrefixOffsetToLocation(
      prefixSections,
      sectionInfos,
      character.firstAppearanceOffset,
    ),
    lastAppearance: mapPrefixOffsetToLocation(
      prefixSections,
      sectionInfos,
      character.lastAppearanceOffset,
    ),
  }));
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
