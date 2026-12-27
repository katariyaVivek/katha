// Pure, erasable TypeScript helper for deterministic, spoiler-free offline character summaries.
// Executed directly by Node 22 via native type-stripping (zero build step, zero AI, zero network).
import type { CharacterRelation, DiscoveredCharacter } from './types.ts';

export interface CharacterSummaryRelation {
  readonly targetName: string;
  readonly kind: CharacterRelation['kind'];
  readonly label: string;
  readonly count: number;
}

export interface CharacterSummaryInput {
  readonly mainName: string;
  readonly aliases: readonly string[];
  readonly mentionCount: number;
  readonly speakingLineCount: number;
  readonly relations: readonly CharacterSummaryRelation[];
}

const MAX_SUMMARY_ALIASES = 2;
const MAX_SUMMARY_RELATIONS = 2;

function normalizeKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function selectSummaryAliases(mainName: string, aliases: readonly string[]): string[] {
  const mainKey = normalizeKey(mainName);
  const seen = new Set<string>([mainKey]);
  const selected: string[] = [];

  for (const raw of aliases) {
    const cleaned = raw.trim().replace(/\s+/g, ' ');
    if (cleaned.length === 0) {
      continue;
    }
    const key = cleaned.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    selected.push(cleaned);
    if (selected.length >= MAX_SUMMARY_ALIASES) {
      break;
    }
  }

  return selected;
}

function selectSummaryRelations(
  relations: readonly CharacterSummaryRelation[],
): CharacterSummaryRelation[] {
  if (relations.length === 0) {
    return [];
  }

  const explicit = relations.filter((rel) => rel.kind === 'explicit');
  const talksTo = relations.filter((rel) => rel.kind === 'talks-to');
  const appearsWith = relations.filter((rel) => rel.kind === 'appears-with');

  const selected: CharacterSummaryRelation[] = [];
  const seenTargets = new Set<string>();

  const tryAdd = (list: readonly CharacterSummaryRelation[]): void => {
    for (const rel of list) {
      if (selected.length >= MAX_SUMMARY_RELATIONS) {
        return;
      }
      const targetName = rel.targetName.trim();
      if (targetName.length === 0) {
        continue;
      }
      const targetKey = normalizeKey(targetName);
      if (seenTargets.has(targetKey)) {
        continue;
      }
      seenTargets.add(targetKey);
      selected.push({ ...rel, targetName });
    }
  };

  tryAdd(explicit);
  tryAdd(talksTo);
  tryAdd(appearsWith);

  return selected;
}

function formatRelationPhrase(rel: CharacterSummaryRelation): string {
  if (rel.kind === 'talks-to') {
    return `talks with ${rel.targetName}`;
  }
  if (rel.kind === 'appears-with') {
    return `appears with ${rel.targetName}`;
  }
  const label = rel.label.trim();
  if (label.length === 0) {
    return `connected to ${rel.targetName}`;
  }
  const lower = label.toLowerCase();
  if (lower.endsWith(' of') || lower.endsWith(' to') || lower.endsWith(' with')) {
    return `${lower} ${rel.targetName}`;
  }
  return `${lower} of ${rel.targetName}`;
}

function capitalizeSentence(text: string): string {
  if (text.length === 0) {
    return text;
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Synthesizes a concise, deterministic, strictly spoiler-free offline summary
 * for a character using only facts extracted from the reader's current prefix.
 */
export function synthesizeCharacterDescriptionSoFar(input: CharacterSummaryInput): string {
  const sentences: string[] = [];

  const aliases = selectSummaryAliases(input.mainName, input.aliases);
  if (aliases.length === 1) {
    sentences.push(`Also called ${aliases[0]}.`);
  } else if (aliases.length >= 2) {
    sentences.push(`Also called ${aliases[0]} and ${aliases[1]}.`);
  }

  const safeMentions = Math.max(1, Math.floor(input.mentionCount));
  const mentionPhrase = safeMentions === 1 ? 'Mentioned once' : `Mentioned ${safeMentions} times`;
  const safeSpeaking = Math.max(0, Math.floor(input.speakingLineCount));

  if (safeSpeaking > 0) {
    const speakingPhrase = safeSpeaking === 1 ? 'speaks 1 line' : `speaks ${safeSpeaking} lines`;
    sentences.push(`${mentionPhrase} and ${speakingPhrase} so far.`);
  } else {
    sentences.push(`${mentionPhrase} so far.`);
  }

  const topRelations = selectSummaryRelations(input.relations);
  if (topRelations.length === 1) {
    const first = topRelations[0]!;
    if (first.kind === 'explicit') {
      sentences.push(`${capitalizeSentence(formatRelationPhrase(first))}.`);
    } else {
      sentences.push(`Frequently ${formatRelationPhrase(first)}.`);
    }
  } else if (topRelations.length >= 2) {
    const first = topRelations[0]!;
    const second = topRelations[1]!;
    if (first.kind === 'explicit') {
      sentences.push(
        `${capitalizeSentence(formatRelationPhrase(first))} and ${formatRelationPhrase(second)}.`,
      );
    } else {
      sentences.push(
        `Frequently ${formatRelationPhrase(first)} and ${formatRelationPhrase(second)}.`,
      );
    }
  }

  return sentences.join(' ');
}

/**
 * Attaches deterministic offline `descriptionSoFar` (`descriptionSource: 'rules'`)
 * to every discovered character using only prefix-derived quotations and relations.
 */
export function attachOfflineCharacterDescriptions(
  characters: readonly DiscoveredCharacter[],
  speakingCountById: ReadonlyMap<string, number>,
  relations: readonly CharacterRelation[],
): DiscoveredCharacter[] {
  const characterById = new Map<string, DiscoveredCharacter>();
  for (const ch of characters) {
    characterById.set(ch.id, ch);
  }

  const relationsBySource = new Map<string, CharacterSummaryRelation[]>();
  for (const rel of relations) {
    if (rel.sourceCharacterId === rel.targetCharacterId) {
      continue;
    }
    const sourceChar = characterById.get(rel.sourceCharacterId);
    const targetChar = characterById.get(rel.targetCharacterId);
    if (!sourceChar || !targetChar) {
      continue;
    }
    // Preserve causal prefix immutability: only include relations involving characters
    // and evidence that occurred at or before the source character's last mention so far.
    if (
      targetChar.firstAppearanceOffset > sourceChar.lastAppearanceOffset ||
      rel.evidenceOffset > sourceChar.lastAppearanceOffset
    ) {
      continue;
    }
    let list = relationsBySource.get(rel.sourceCharacterId);
    if (!list) {
      list = [];
      relationsBySource.set(rel.sourceCharacterId, list);
    }
    list.push({
      targetName: targetChar.mainName,
      kind: rel.kind,
      label: rel.label,
      count: rel.count,
    });
  }

  return characters.map((character) => {
    if (character.descriptionSoFar !== undefined && character.descriptionSoFar.trim().length > 0) {
      return character;
    }
    const descriptionSoFar = synthesizeCharacterDescriptionSoFar({
      mainName: character.mainName,
      aliases: character.aliases,
      mentionCount: character.mentionCount,
      speakingLineCount: speakingCountById.get(character.id) ?? 0,
      relations: relationsBySource.get(character.id) ?? [],
    });
    return {
      ...character,
      descriptionSoFar,
      descriptionSource: 'rules' as const,
    };
  });
}
