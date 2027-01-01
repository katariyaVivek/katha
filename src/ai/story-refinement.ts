// Pure, erasable TypeScript module for spoiler-free AI story refinement:
// request building, strict validation, rule-preserving merging, and reader corrections.
import { extractQuotations } from '../analysis/quotations.ts';
import type {
  AnalysisQuotationInput,
  CharacterRelation,
  DiscoveredCharacter,
  QuotationAttribution,
  StoryAnalysisResult,
  StoryItemSource,
} from '../analysis/types.ts';
import {
  buildAiRelationCorrectionKey,
  EMPTY_AI_BOOK_CORRECTIONS,
  type AiBookCorrections,
  type AiDescriptionCorrection,
  type AiRelationCorrection,
} from './corrections-types.ts';
import type {
  AiCharacterSuggestion,
  AiSpeakerSuggestion,
  AiStoryAnalysisRequest,
  AiStoryAnalysisResponse,
} from './types.ts';

export {
  buildAiRelationCorrectionKey,
  EMPTY_AI_BOOK_CORRECTIONS,
  type AiBookCorrections,
  type AiDescriptionCorrection,
  type AiRelationCorrection,
};

export const MAX_AI_DESCRIPTION_LENGTH = 240;

const ADJACENT_TURN_MAX_GAP_CHARS = 1200;
const ADJACENT_TURN_SCENE_BREAK_RE =
  /(?:^|\n)[ \t]*(?:CHAPTER|BOOK|PART|SECTION|ACT|SCENE)\b|(?:^|\n)[ \t]*(?:\*\s*\*\s*\*|-\s*-\s*-|_\s*_\s*_)|\n[ \t]*\n[ \t]*\n/;

interface QuoteSpanInfo {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly spans: readonly { readonly start: number; readonly end: number }[];
}

function spansAlignWithText(text: string, info: QuoteSpanInfo): boolean {
  if (
    info.text.length === 0 ||
    info.start < 0 ||
    info.end < info.start ||
    info.end > text.length
  ) {
    return false;
  }
  if (info.spans.length === 1) {
    return text.slice(info.start, info.end) === info.text;
  }
  for (const span of info.spans) {
    if (span.start < 0 || span.end < span.start || span.end > text.length) {
      return false;
    }
  }
  return info.spans.map((span) => text.slice(span.start, span.end)).join(' ') === info.text;
}

export interface BuildChapterAiRequestInput {
  /** Plain text of the chapter currently being read. */
  readonly chapterText: string;
  /** Reader's cutoff character offset within `chapterText` (no-spoiler boundary). */
  readonly positionOffset: number;
  /** Optional full book prefix text up to the reader's position (for multi-chapter books). */
  readonly prefixText?: string;
  /** Optional pre-segmented quotations within the chapter. */
  readonly quotations?: readonly AnalysisQuotationInput[];
  /** Rule-based characters discovered up to the reader's position. */
  readonly ruleBasedCharacters: readonly DiscoveredCharacter[];
  /** Rule-based attributions for quotations within the chapter/prefix. */
  readonly ruleBasedAttributions: readonly QuotationAttribution[];
}

/**
 * Returns rule-based quotations that AI is allowed to improve:
 * unattributed (`characterId === null`), `low` or `medium` speaker confidence,
 * or explicitly missing (`addresseeCharacterId === null`) / `low` or `medium` addressee confidence.
 */
export function getTargetQuotationsForAi(
  attributions: readonly QuotationAttribution[],
): QuotationAttribution[] {
  return attributions.filter(
    (attr) =>
      attr.characterId === null ||
      attr.confidence === 'low' ||
      attr.confidence === 'medium' ||
      attr.addresseeCharacterId === null ||
      attr.addresseeConfidence === 'low' ||
      attr.addresseeConfidence === 'medium',
  );
}

/**
 * Returns rule-based quotations whose addressee is missing or marked `low` or `medium` confidence.
 */
export function getTargetAddresseeQuotationsForAi(
  attributions: readonly QuotationAttribution[],
): QuotationAttribution[] {
  return attributions.filter(
    (attr) =>
      attr.addresseeCharacterId === undefined ||
      attr.addresseeCharacterId === null ||
      attr.addresseeConfidence === 'low' ||
      attr.addresseeConfidence === 'medium',
  );
}

/**
 * Builds one small, strictly no-spoiler structured AI request for the chapter
 * being read. Never includes any text, quotation, or character past the reader's
 * current position.
 */
export function buildChapterAiAnalysisRequest(
  input: BuildChapterAiRequestInput,
): AiStoryAnalysisRequest {
  const safeOffset = Number.isFinite(input.positionOffset)
    ? Math.max(0, Math.min(Math.floor(input.positionOffset), input.chapterText.length))
    : 0;

  const chapterTextUpToPosition = input.chapterText.slice(0, safeOffset);

  const rawQuotations = input.quotations ?? extractQuotations(chapterTextUpToPosition);
  const quotations: AnalysisQuotationInput[] = [];
  const allowedQuoteIds = new Set<string>();

  for (const q of rawQuotations) {
    if (!q || typeof q.id !== 'string' || q.spans.length === 0) {
      continue;
    }
    const lastSpan = q.spans[q.spans.length - 1]!;
    if (lastSpan.start < 0 || lastSpan.end > chapterTextUpToPosition.length) {
      continue;
    }
    quotations.push({
      id: q.id,
      text: q.text,
      spans: q.spans.map((s) => ({ start: s.start, end: s.end })),
    });
    allowedQuoteIds.add(q.id);
  }

  const maxAllowedOffset =
    typeof input.prefixText === 'string'
      ? input.prefixText.length
      : chapterTextUpToPosition.length;

  const ruleBasedCharacters: DiscoveredCharacter[] = [];
  const allowedCharacterIds = new Set<string>();
  for (const ch of input.ruleBasedCharacters) {
    if (ch.firstAppearanceOffset > maxAllowedOffset) {
      continue;
    }
    ruleBasedCharacters.push({
      id: ch.id,
      mainName: ch.mainName,
      aliases: [...ch.aliases],
      firstAppearanceOffset: ch.firstAppearanceOffset,
      lastAppearanceOffset: Math.min(ch.lastAppearanceOffset, maxAllowedOffset),
      mentionCount: ch.mentionCount,
    });
    allowedCharacterIds.add(ch.id);
  }

  const ruleBasedAttributions: QuotationAttribution[] = [];
  for (const attr of input.ruleBasedAttributions) {
    if (!allowedQuoteIds.has(attr.quoteId)) {
      continue;
    }
    const hasKnownChar =
      attr.characterId !== null && allowedCharacterIds.has(attr.characterId);
    const hasKnownAddressee =
      typeof attr.addresseeCharacterId === 'string' &&
      allowedCharacterIds.has(attr.addresseeCharacterId);
    ruleBasedAttributions.push({
      quoteId: attr.quoteId,
      speaker: hasKnownChar ? attr.speaker : null,
      characterId: hasKnownChar ? attr.characterId : null,
      ...(hasKnownChar && attr.confidence !== undefined ? { confidence: attr.confidence } : {}),
      ...(hasKnownAddressee
        ? {
            addressee: attr.addressee ?? null,
            addresseeCharacterId: attr.addresseeCharacterId,
            ...(attr.addresseeConfidence !== undefined
              ? { addresseeConfidence: attr.addresseeConfidence }
              : {}),
          }
        : {}),
    });
  }

  return {
    chapterTextUpToPosition,
    quotations,
    ruleBasedCharacters,
    ruleBasedAttributions,
  };
}

const COMMON_CAPITALIZED_NON_ENTITIES = new Set([
  'the', 'a', 'an', 'and', 'but', 'or', 'for', 'nor', 'yet', 'so',
  'in', 'on', 'at', 'to', 'from', 'by', 'with', 'of', 'as', 'into',
  'he', 'she', 'they', 'we', 'you', 'his', 'her', 'their', 'our',
  'this', 'that', 'these', 'those', 'who', 'whom', 'whose', 'which',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december',
  'chapter', 'section', 'part', 'book',
  'mr', 'mrs', 'ms', 'miss', 'dr', 'doctor', 'captain', 'capt', 'sir',
  'lady', 'lord', 'squire', 'professor', 'prof', 'inspector', 'colonel',
  'major', 'general', 'rev', 'reverend', 'father', 'mother', 'brother', 'sister',
]);

const HONORIFIC_ABBREV_END_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|Capt|Col|Maj|Gen|Lt|Sgt|Rev|St)\.$/i;

/**
 * Clamps and normalizes an AI description to a single clean sentence.
 */
export function normalizeSingleSentenceDescription(raw: string): string | null {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    return null;
  }

  // Extract first sentence, skipping common honorific abbreviations like "Dr." or "Mr."
  let sentenceEnd = -1;
  for (let i = 0; i < collapsed.length; i += 1) {
    const ch = collapsed[i];
    if (ch === '.' || ch === '!' || ch === '?') {
      const next = collapsed[i + 1];
      if (next === undefined || next === ' ') {
        if (ch === '.' && HONORIFIC_ABBREV_END_RE.test(collapsed.slice(0, i + 1))) {
          continue;
        }
        sentenceEnd = i + 1;
        break;
      }
    }
  }

  let single = sentenceEnd > 0 ? collapsed.slice(0, sentenceEnd).trim() : collapsed;
  if (single.length > MAX_AI_DESCRIPTION_LENGTH) {
    single = `${single.slice(0, MAX_AI_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
  }
  return single.length > 0 ? single : null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function appearsInTextCaseInsensitive(text: string, needle: string): boolean {
  const trimmed = needle.trim();
  if (trimmed.length === 0) {
    return false;
  }
  return text.toLowerCase().includes(trimmed.toLowerCase());
}

/**
 * Checks whether a description references any mid-sentence capitalized proper-noun
 * token (length >= 3) that does not appear anywhere in the spoiler-free prefix text
 * or known character names. If so, treats it as potential future/hallucinated text.
 */
function hasUngroundedProperNoun(
  description: string,
  groundingTextLower: string,
  knownNamesLower: ReadonlySet<string>,
): boolean {
  const tokenRe = /\b([A-Z][a-zA-Z'-]{2,})\b/g;
  let match: RegExpExecArray | null = tokenRe.exec(description);
  while (match !== null) {
    const word = match[1]!;
    const idx = match.index;
    const lower = word.toLowerCase();

    // Allow the very first word of the sentence (capitalized by grammar)
    if (idx === 0) {
      match = tokenRe.exec(description);
      continue;
    }

    if (!COMMON_CAPITALIZED_NON_ENTITIES.has(lower) && !knownNamesLower.has(lower)) {
      if (!groundingTextLower.includes(lower)) {
        return true;
      }
    }
    match = tokenRe.exec(description);
  }
  return false;
}

export interface ValidateAiResponseOptions {
  /** Full text up to the reader's current position (defaults to `request.chapterTextUpToPosition`). */
  readonly prefixText?: string;
}

/**
 * Strictly validates and filters an `AiStoryAnalysisResponse` against the
 * no-spoiler request and prefix text.
 *
 * Drops:
 * - Speaker suggestions with unknown quote IDs or unknown character IDs.
 * - Character merges referencing unknown IDs or self-merges.
 * - Character splits referencing unknown parent IDs or names absent from the prefix.
 * - Aliases absent from the prefix text.
 * - Descriptions referencing proper nouns absent from the prefix text (beyond-position text).
 */
export function validateAndFilterAiResponse(
  request: AiStoryAnalysisRequest,
  response: AiStoryAnalysisResponse,
  options?: ValidateAiResponseOptions,
): AiStoryAnalysisResponse {
  const groundingText = options?.prefixText ?? request.chapterTextUpToPosition;
  const groundingTextLower = groundingText.toLowerCase();

  const knownQuoteIds = new Set<string>();
  const highConfidenceQuoteIds = new Set<string>();
  const highConfidenceAddresseeQuoteIds = new Set<string>();
  const ruleSpeakerByQuoteId = new Map<string, string>();
  for (const q of request.quotations ?? []) {
    knownQuoteIds.add(q.id);
  }
  for (const attr of request.ruleBasedAttributions) {
    knownQuoteIds.add(attr.quoteId);
    if (attr.characterId !== null) {
      ruleSpeakerByQuoteId.set(attr.quoteId, attr.characterId);
      if (attr.confidence === 'high') {
        highConfidenceQuoteIds.add(attr.quoteId);
      }
    }
    if (
      typeof attr.addresseeCharacterId === 'string' &&
      attr.addresseeCharacterId.length > 0 &&
      attr.addresseeConfidence === 'high'
    ) {
      highConfidenceAddresseeQuoteIds.add(attr.quoteId);
    }
  }

  const ruleCharById = new Map<string, DiscoveredCharacter>();
  const knownNamesLower = new Set<string>();
  for (const ch of request.ruleBasedCharacters) {
    ruleCharById.set(ch.id, ch);
    for (const name of [ch.mainName, ...ch.aliases]) {
      for (const part of name.toLowerCase().split(/\s+/)) {
        if (part.length >= 2) {
          knownNamesLower.add(part.replace(/[^a-z'-]/g, ''));
        }
      }
    }
  }

  // First pass: validate character suggestions (so valid splits become known character IDs)
  const validSplitIds = new Set<string>();
  const validatedCharacters: AiCharacterSuggestion[] = [];
  const seenCharSuggestionIds = new Set<string>();

  for (const suggestion of response.characterSuggestions) {
    const charId = suggestion.characterId.trim();
    const mainName = suggestion.mainName.trim();
    if (charId.length === 0 || mainName.length === 0) {
      continue;
    }
    if (seenCharSuggestionIds.has(charId)) {
      continue;
    }

    const isKnownRuleChar = ruleCharById.has(charId);
    const splitFrom =
      typeof suggestion.splitFromCharacterId === 'string' &&
      suggestion.splitFromCharacterId.trim().length > 0
        ? suggestion.splitFromCharacterId.trim()
        : null;

    if (splitFrom !== null) {
      // Valid split: must reference a known rule character, create a distinct ID, and be grounded in prefix text
      if (isKnownRuleChar || !ruleCharById.has(splitFrom) || charId === splitFrom) {
        continue;
      }
      if (!appearsInTextCaseInsensitive(groundingText, mainName)) {
        continue;
      }
      validSplitIds.add(charId);
      for (const part of mainName.toLowerCase().split(/\s+/)) {
        if (part.length >= 2) {
          knownNamesLower.add(part.replace(/[^a-z'-]/g, ''));
        }
      }
    } else if (!isKnownRuleChar) {
      // Unknown character without a valid splitFromCharacterId: drop
      continue;
    }

    // Validate mergeWithCharacterId
    let mergeWithCharacterId: string | null | undefined = undefined;
    if (
      typeof suggestion.mergeWithCharacterId === 'string' &&
      suggestion.mergeWithCharacterId.trim().length > 0
    ) {
      const targetId = suggestion.mergeWithCharacterId.trim();
      if (isKnownRuleChar && ruleCharById.has(targetId) && targetId !== charId) {
        mergeWithCharacterId = targetId;
      }
    }

    // Filter aliases: keep only aliases grounded in the prefix text
    const groundedAliases = (suggestion.aliases ?? [])
      .map((a) => a.trim())
      .filter((a) => a.length > 0 && a.toLowerCase() !== mainName.toLowerCase())
      .filter((a) => appearsInTextCaseInsensitive(groundingText, a));

    // Validate descriptionSoFar: single sentence, no ungrounded proper nouns from beyond position
    let descriptionSoFar: string | undefined = undefined;
    if (typeof suggestion.descriptionSoFar === 'string') {
      const normalized = normalizeSingleSentenceDescription(suggestion.descriptionSoFar);
      if (
        normalized !== null &&
        !hasUngroundedProperNoun(normalized, groundingTextLower, knownNamesLower)
      ) {
        descriptionSoFar = normalized;
      }
    }

    // If an existing character suggestion has no valid merge, no valid description, and no grounded aliases, drop it
    if (
      isKnownRuleChar &&
      mergeWithCharacterId === undefined &&
      descriptionSoFar === undefined &&
      groundedAliases.length === 0
    ) {
      continue;
    }

    seenCharSuggestionIds.add(charId);
    validatedCharacters.push({
      characterId: charId,
      mainName: isKnownRuleChar ? ruleCharById.get(charId)!.mainName : mainName,
      ...(groundedAliases.length > 0 ? { aliases: groundedAliases } : {}),
      ...(descriptionSoFar !== undefined ? { descriptionSoFar } : {}),
      ...(mergeWithCharacterId !== undefined ? { mergeWithCharacterId } : {}),
      ...(splitFrom !== null ? { splitFromCharacterId: splitFrom } : {}),
    });
  }

  const allValidCharIds = new Set<string>([...ruleCharById.keys(), ...validSplitIds]);
  const validNameById = new Map<string, string>();
  for (const [id, ch] of ruleCharById) {
    validNameById.set(id, ch.mainName);
  }
  for (const sug of validatedCharacters) {
    if (validSplitIds.has(sug.characterId)) {
      validNameById.set(sug.characterId, sug.mainName);
    }
  }

  // Second pass: validate speaker & addressee suggestions strictly against known quote IDs & known character IDs
  const validatedSpeakers: AiSpeakerSuggestion[] = [];
  const seenQuoteIds = new Set<string>();

  for (const suggestion of response.speakerSuggestions) {
    const quoteId = suggestion.quoteId.trim();
    if (!knownQuoteIds.has(quoteId) || seenQuoteIds.has(quoteId)) {
      continue;
    }

    let validSpeakerId: string | null = null;
    let validSpeakerName: string | null = null;
    if (
      !highConfidenceQuoteIds.has(quoteId) &&
      suggestion.characterId !== null &&
      suggestion.speaker !== null
    ) {
      const charId = suggestion.characterId.trim();
      if (allValidCharIds.has(charId)) {
        const resolvedSpeaker = validNameById.get(charId);
        if (resolvedSpeaker) {
          validSpeakerId = charId;
          validSpeakerName = resolvedSpeaker;
        }
      }
    }

    const effectiveSpeakerId = validSpeakerId ?? ruleSpeakerByQuoteId.get(quoteId) ?? null;
    let validAddresseeId: string | null = null;
    let validAddresseeName: string | null = null;
    if (
      !highConfidenceAddresseeQuoteIds.has(quoteId) &&
      typeof suggestion.addresseeCharacterId === 'string' &&
      suggestion.addresseeCharacterId.trim().length > 0
    ) {
      const addrId = suggestion.addresseeCharacterId.trim();
      if (allValidCharIds.has(addrId) && addrId !== effectiveSpeakerId) {
        const resolvedAddr = validNameById.get(addrId);
        if (resolvedAddr) {
          validAddresseeId = addrId;
          validAddresseeName = resolvedAddr;
        }
      }
    }

    if (validSpeakerId === null && validAddresseeId === null) {
      continue;
    }

    seenQuoteIds.add(quoteId);
    validatedSpeakers.push({
      quoteId,
      characterId: validSpeakerId,
      speaker: validSpeakerName,
      ...(validSpeakerId !== null && suggestion.confidence !== undefined
        ? { confidence: suggestion.confidence }
        : {}),
      ...(validAddresseeId !== null
        ? {
            addressee: validAddresseeName,
            addresseeCharacterId: validAddresseeId,
            ...(suggestion.addresseeConfidence !== undefined
              ? { addresseeConfidence: suggestion.addresseeConfidence }
              : {}),
          }
        : {}),
      ...(suggestion.rationale !== undefined ? { rationale: suggestion.rationale } : {}),
    });
  }

  return {
    provider: response.provider,
    model: response.model,
    source: 'ai',
    speakerSuggestions: validatedSpeakers,
    characterSuggestions: validatedCharacters,
  };
}

function findNameOffsetsInText(text: string, name: string): { first: number; last: number; count: number } | null {
  const escaped = escapeRegExp(name.trim());
  if (escaped.length === 0) {
    return null;
  }
  const re = new RegExp(`\\b${escaped}\\b`, 'gi');
  let first = -1;
  let last = -1;
  let count = 0;
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    if (first < 0) first = match.index;
    last = match.index;
    count += 1;
    match = re.exec(text);
  }
  if (count === 0) {
    const idx = text.toLowerCase().indexOf(name.trim().toLowerCase());
    if (idx < 0) return null;
    return { first: idx, last: idx, count: 1 };
  }
  return { first, last, count };
}

export interface MergeAiAnalysisOptions {
  /** Full text up to the reader's current position (used to ground split offsets). */
  readonly prefixText?: string;
  /** Optional quotations for deriving dialogue relations from newly attributed speakers. */
  readonly quotations?: readonly AnalysisQuotationInput[];
  /** Optional reader corrections to apply during/after merging. */
  readonly corrections?: AiBookCorrections | null;
}

/**
 * Merges a strictly validated AI story analysis response into the rule-based
 * `StoryAnalysisResult`:
 * - Never overrides a high-confidence rule-based quotation attribution.
 * - Fills unattributed, low-confidence, or medium-confidence quotations with AI speaker suggestions (`source: 'ai'`), falling back to rules when AI omits a quote.
 * - Applies character merges and splits (honoring reader undo/remove corrections).
 * - Attaches spoiler-free one-sentence AI character descriptions (`descriptionSource: 'ai'`).
 * - Marks AI-derived relations (`source: 'ai'`) and applies any reader edits/removals.
 */
export function mergeAiAnalysisWithRules(
  ruleResult: StoryAnalysisResult,
  validatedResponse: AiStoryAnalysisResponse,
  options?: MergeAiAnalysisOptions,
): StoryAnalysisResult {
  const corrections = options?.corrections ?? EMPTY_AI_BOOK_CORRECTIONS;
  const undoneMergeSet = new Set(corrections.undoneMergeIds);
  const removedCharSet = new Set(corrections.removedCharacterIds);

  // 1. Build union-find merge map (sourceId -> canonical targetId)
  const ruleCharIds = new Set(ruleResult.characters.map((c) => c.id));
  const parent = new Map<string, string>();
  const findRoot = (id: string): string => {
    let curr = id;
    const visited = new Set<string>();
    while (parent.has(curr) && !visited.has(curr)) {
      visited.add(curr);
      curr = parent.get(curr)!;
    }
    return curr;
  };

  for (const ch of ruleResult.characters) {
    if (!ch.aiMergedFrom || ch.aiMergedFrom.length === 0 || undoneMergeSet.has(ch.id)) {
      continue;
    }
    for (const mergedId of ch.aiMergedFrom) {
      if (
        typeof mergedId !== 'string' ||
        mergedId.length === 0 ||
        mergedId === ch.id ||
        ruleCharIds.has(mergedId) ||
        undoneMergeSet.has(mergedId)
      ) {
        continue;
      }
      const srcRoot = findRoot(mergedId);
      const tgtRoot = findRoot(ch.id);
      if (
        srcRoot !== tgtRoot &&
        !ruleCharIds.has(srcRoot) &&
        !undoneMergeSet.has(srcRoot) &&
        !undoneMergeSet.has(tgtRoot)
      ) {
        parent.set(srcRoot, tgtRoot);
      }
    }
  }

  for (const sug of validatedResponse.characterSuggestions) {
    if (
      typeof sug.mergeWithCharacterId === 'string' &&
      sug.mergeWithCharacterId.length > 0 &&
      !undoneMergeSet.has(sug.characterId) &&
      !undoneMergeSet.has(sug.mergeWithCharacterId)
    ) {
      const srcRoot = findRoot(sug.characterId);
      const tgtRoot = findRoot(sug.mergeWithCharacterId);
      if (
        srcRoot !== tgtRoot &&
        ruleCharIds.has(srcRoot) &&
        ruleCharIds.has(tgtRoot) &&
        !undoneMergeSet.has(srcRoot) &&
        !undoneMergeSet.has(tgtRoot)
      ) {
        parent.set(srcRoot, tgtRoot);
      }
    }
  }

  // 2. Merge characters
  interface MutableChar {
    readonly id: string;
    mainName: string;
    aliases: string[];
    firstAppearanceOffset: number;
    lastAppearanceOffset: number;
    mentionCount: number;
    descriptionSoFar?: string;
    descriptionSource?: StoryItemSource;
    source?: StoryItemSource;
    aiMergedFrom: string[];
  }

  const mergedById = new Map<string, MutableChar>();
  const mergedOrder: string[] = [];

  for (const ch of ruleResult.characters) {
    const canonicalId = findRoot(ch.id);
    const existing = mergedById.get(canonicalId);
    if (!existing) {
      const base = ruleResult.characters.find((c) => c.id === canonicalId) ?? ch;
      mergedById.set(canonicalId, {
        id: canonicalId,
        mainName: base.mainName,
        aliases: [...base.aliases],
        firstAppearanceOffset: base.firstAppearanceOffset,
        lastAppearanceOffset: base.lastAppearanceOffset,
        mentionCount: base.mentionCount,
        ...(base.descriptionSoFar !== undefined ? { descriptionSoFar: base.descriptionSoFar } : {}),
        ...(base.descriptionSource !== undefined ? { descriptionSource: base.descriptionSource } : {}),
        ...(base.source !== undefined ? { source: base.source } : {}),
        aiMergedFrom: [
          ...new Set(
            (base.aiMergedFrom ?? []).filter(
              (priorId) => typeof priorId === 'string' && priorId.length > 0 && priorId !== canonicalId,
            ),
          ),
        ],
      });
      mergedOrder.push(canonicalId);
    }

    if (ch.id !== canonicalId) {
      const target = mergedById.get(canonicalId)!;
      const existingNames = new Set(
        [target.mainName, ...target.aliases].map((n) => n.toLowerCase()),
      );
      for (const candidate of [ch.mainName, ...ch.aliases]) {
        if (!existingNames.has(candidate.toLowerCase())) {
          target.aliases.push(candidate);
          existingNames.add(candidate.toLowerCase());
        }
      }
      target.firstAppearanceOffset = Math.min(target.firstAppearanceOffset, ch.firstAppearanceOffset);
      target.lastAppearanceOffset = Math.max(target.lastAppearanceOffset, ch.lastAppearanceOffset);
      target.mentionCount += ch.mentionCount;
      if (!target.aiMergedFrom.includes(ch.id)) {
        target.aiMergedFrom.push(ch.id);
      }
      for (const priorMergedId of ch.aiMergedFrom ?? []) {
        if (
          typeof priorMergedId === 'string' &&
          priorMergedId.length > 0 &&
          priorMergedId !== canonicalId &&
          !target.aiMergedFrom.includes(priorMergedId)
        ) {
          target.aiMergedFrom.push(priorMergedId);
        }
      }
    }
  }

  // 3. Apply character splits and descriptions
  const groundingText = options?.prefixText ?? '';
  for (const sug of validatedResponse.characterSuggestions) {
    if (
      typeof sug.splitFromCharacterId === 'string' &&
      sug.splitFromCharacterId.length > 0 &&
      !mergedById.has(sug.characterId) &&
      !removedCharSet.has(sug.characterId)
    ) {
      const parentId = findRoot(sug.splitFromCharacterId);
      const parentChar = mergedById.get(parentId);
      const offsets = groundingText.length > 0 ? findNameOffsetsInText(groundingText, sug.mainName) : null;
      const firstOffset = offsets?.first ?? parentChar?.firstAppearanceOffset ?? 0;
      const lastOffset = offsets?.last ?? parentChar?.lastAppearanceOffset ?? firstOffset;
      const mentionCount = offsets?.count ?? 1;

      if (parentChar) {
        const splitLower = sug.mainName.toLowerCase();
        parentChar.aliases = parentChar.aliases.filter((a) => a.toLowerCase() !== splitLower);
      }

      mergedById.set(sug.characterId, {
        id: sug.characterId,
        mainName: sug.mainName,
        aliases: [...(sug.aliases ?? [])],
        firstAppearanceOffset: firstOffset,
        lastAppearanceOffset: lastOffset,
        mentionCount,
        ...(sug.descriptionSoFar !== undefined
          ? { descriptionSoFar: sug.descriptionSoFar, descriptionSource: 'ai' as const }
          : {}),
        source: 'ai',
        aiMergedFrom: [],
      });
      mergedOrder.push(sug.characterId);
      continue;
    }

    const canonicalId = findRoot(sug.characterId);
    const target = mergedById.get(canonicalId);
    if (!target) {
      continue;
    }
    if (sug.aliases && sug.aliases.length > 0) {
      const existingNames = new Set(
        [target.mainName, ...target.aliases].map((n) => n.toLowerCase()),
      );
      for (const alias of sug.aliases) {
        if (!existingNames.has(alias.toLowerCase())) {
          target.aliases.push(alias);
          existingNames.add(alias.toLowerCase());
        }
      }
    }
    if (sug.descriptionSoFar !== undefined && target.descriptionSource !== 'user') {
      target.descriptionSoFar = sug.descriptionSoFar;
      target.descriptionSource = 'ai';
    }
  }

  // 4. Apply reader character renames and description corrections
  for (const id of mergedOrder) {
    const ch = mergedById.get(id)!;
    const renamed = corrections.renamedCharacters[id];
    if (typeof renamed === 'string' && renamed.trim().length > 0) {
      ch.mainName = renamed.trim();
      if (ch.source === 'ai') {
        ch.source = 'user';
      }
    }
    const descCorr = corrections.descriptions[id];
    if (descCorr) {
      if (descCorr.action === 'remove') {
        delete ch.descriptionSoFar;
        delete ch.descriptionSource;
      } else if (descCorr.action === 'edit' && typeof descCorr.text === 'string') {
        const cleaned = normalizeSingleSentenceDescription(descCorr.text);
        if (cleaned !== null) {
          ch.descriptionSoFar = cleaned;
          ch.descriptionSource = 'user';
        }
      }
    }
  }

  // 5. Merge quotation attributions (NEVER override high-confidence rule speakers or addressees)
  const aiSpeakerByQuoteId = new Map<string, AiSpeakerSuggestion>();
  for (const sug of validatedResponse.speakerSuggestions) {
    aiSpeakerByQuoteId.set(sug.quoteId, sug);
  }

  const aiAddresseeQuoteIds = new Set<string>();
  const newlyAiAttributedQuoteIds = new Set<string>();
  const remappedRuleQuoteIds = new Set<string>();
  const mergedQuotations: QuotationAttribution[] = ruleResult.quotations.map((ruleAttr) => {
    const aiSug = aiSpeakerByQuoteId.get(ruleAttr.quoteId);

    const isHighRuleSpeaker =
      ruleAttr.characterId !== null && ruleAttr.confidence === 'high';

    let finalSpeaker: string | null = null;
    let finalCharId: string | null = null;
    let finalConfidence: QuotationAttribution['confidence'] = undefined;
    let finalSource: StoryItemSource | undefined = undefined;

    if (isHighRuleSpeaker) {
      const canonicalId = findRoot(ruleAttr.characterId!);
      const char = mergedById.get(canonicalId);
      finalSpeaker = char?.mainName ?? ruleAttr.speaker;
      finalCharId = char ? canonicalId : ruleAttr.characterId;
      finalConfidence = ruleAttr.confidence;
      const wasRemapped = canonicalId !== ruleAttr.characterId;
      finalSource = wasRemapped ? 'ai' : (ruleAttr.source ?? 'rules');
      if (wasRemapped) {
        remappedRuleQuoteIds.add(ruleAttr.quoteId);
      }
    } else if (aiSug && aiSug.characterId !== null) {
      const canonicalId = findRoot(aiSug.characterId);
      const char = mergedById.get(canonicalId);
      if (char) {
        finalSpeaker = char.mainName;
        finalCharId = canonicalId;
        finalConfidence = aiSug.confidence ?? 'medium';
        finalSource = 'ai';
        newlyAiAttributedQuoteIds.add(ruleAttr.quoteId);
      }
    }

    if (finalCharId === null && ruleAttr.characterId !== null) {
      const canonicalId = findRoot(ruleAttr.characterId);
      const char = mergedById.get(canonicalId);
      finalSpeaker = char?.mainName ?? ruleAttr.speaker;
      finalCharId = char ? canonicalId : ruleAttr.characterId;
      finalConfidence = ruleAttr.confidence;
      const wasRemapped = canonicalId !== ruleAttr.characterId;
      finalSource = wasRemapped ? 'ai' : (ruleAttr.source ?? 'rules');
      if (wasRemapped) {
        remappedRuleQuoteIds.add(ruleAttr.quoteId);
      }
    }

    // Merge addressee (NEVER override high-confidence rule addressee)
    const isHighRuleAddressee =
      typeof ruleAttr.addresseeCharacterId === 'string' &&
      ruleAttr.addresseeCharacterId.length > 0 &&
      ruleAttr.addresseeConfidence === 'high';

    let finalAddressee: string | undefined = undefined;
    let finalAddresseeId: string | undefined = undefined;
    let finalAddresseeConfidence: QuotationAttribution['addresseeConfidence'] = undefined;

    if (isHighRuleAddressee) {
      const canonicalAddrId = findRoot(ruleAttr.addresseeCharacterId!);
      if (canonicalAddrId !== finalCharId) {
        const addrChar = mergedById.get(canonicalAddrId);
        finalAddressee = addrChar?.mainName ?? ruleAttr.addressee ?? undefined;
        finalAddresseeId = addrChar ? canonicalAddrId : ruleAttr.addresseeCharacterId!;
        finalAddresseeConfidence = ruleAttr.addresseeConfidence;
      }
    } else if (
      aiSug &&
      typeof aiSug.addresseeCharacterId === 'string' &&
      aiSug.addresseeCharacterId.length > 0
    ) {
      const canonicalAddrId = findRoot(aiSug.addresseeCharacterId);
      const addrChar = mergedById.get(canonicalAddrId);
      if (addrChar && canonicalAddrId !== finalCharId) {
        finalAddressee = addrChar.mainName;
        finalAddresseeId = canonicalAddrId;
        finalAddresseeConfidence = aiSug.addresseeConfidence ?? 'medium';
        aiAddresseeQuoteIds.add(ruleAttr.quoteId);
      }
    }

    if (
      finalAddresseeId === undefined &&
      typeof ruleAttr.addresseeCharacterId === 'string' &&
      ruleAttr.addresseeCharacterId.length > 0
    ) {
      const canonicalAddrId = findRoot(ruleAttr.addresseeCharacterId);
      if (canonicalAddrId !== finalCharId) {
        const addrChar = mergedById.get(canonicalAddrId);
        finalAddressee = addrChar?.mainName ?? ruleAttr.addressee ?? undefined;
        finalAddresseeId = addrChar ? canonicalAddrId : ruleAttr.addresseeCharacterId;
        finalAddresseeConfidence = ruleAttr.addresseeConfidence;
      }
    }

    return {
      quoteId: ruleAttr.quoteId,
      speaker: finalSpeaker,
      characterId: finalCharId,
      ...(finalConfidence !== undefined ? { confidence: finalConfidence } : {}),
      ...(finalAddresseeId !== undefined
        ? {
            addressee: finalAddressee ?? null,
            addresseeCharacterId: finalAddresseeId,
            ...(finalAddresseeConfidence !== undefined
              ? { addresseeConfidence: finalAddresseeConfidence }
              : {}),
          }
        : {}),
      ...(finalSource !== undefined ? { source: finalSource } : {}),
    };
  });

  // 6. Remap rule-based relations & add AI-derived dialogue relations
  const relationMap = new Map<string, CharacterRelation>();
  const talksToPairs = new Set<string>();
  const makePairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const addRelation = (rel: CharacterRelation): void => {
    if (
      rel.sourceCharacterId === rel.targetCharacterId ||
      !mergedById.has(rel.sourceCharacterId) ||
      !mergedById.has(rel.targetCharacterId)
    ) {
      return;
    }
    if (rel.kind === 'talks-to') {
      talksToPairs.add(makePairKey(rel.sourceCharacterId, rel.targetCharacterId));
    }
    const relKey = `${rel.sourceCharacterId}|${rel.targetCharacterId}|${rel.kind}|${rel.label}`;
    const existing = relationMap.get(relKey);
    if (!existing) {
      relationMap.set(relKey, rel);
    } else {
      relationMap.set(relKey, {
        ...existing,
        count: existing.count + rel.count,
        evidenceOffset: Math.min(existing.evidenceOffset, rel.evidenceOffset),
        ...(existing.source === 'rules' ? { source: 'rules' } : rel.source ? { source: rel.source } : {}),
      });
    }
  };

  for (const rel of ruleResult.relations ?? []) {
    const nextSource = findRoot(rel.sourceCharacterId);
    const nextTarget = findRoot(rel.targetCharacterId);
    const wasRemapped =
      nextSource !== rel.sourceCharacterId || nextTarget !== rel.targetCharacterId;
    addRelation({
      ...rel,
      sourceCharacterId: nextSource,
      targetCharacterId: nextTarget,
      source: wasRemapped ? 'ai' : (rel.source ?? 'rules'),
    });
  }

  // Derive dialogue talks-to relations from AI-suggested addressees and AI-attributed adjacent turns
  const quoteSpanById = new Map<string, QuoteSpanInfo>();
  for (const q of options?.quotations ?? []) {
    if (q.spans.length > 0) {
      const firstSpan = q.spans[0]!;
      const lastSpan = q.spans[q.spans.length - 1]!;
      if (
        Number.isFinite(firstSpan.start) &&
        Number.isFinite(lastSpan.end) &&
        firstSpan.start >= 0 &&
        lastSpan.end >= firstSpan.start
      ) {
        quoteSpanById.set(q.id, {
          start: firstSpan.start,
          end: lastSpan.end,
          text: q.text,
          spans: q.spans,
        });
      }
    }
  }
  const prefixTextForSceneCheck =
    typeof options?.prefixText === 'string' ? options.prefixText : undefined;

  for (let i = 0; i < mergedQuotations.length; i += 1) {
    const curr = mergedQuotations[i]!;
    if (
      curr.characterId !== null &&
      typeof curr.addresseeCharacterId === 'string' &&
      curr.addresseeCharacterId.length > 0 &&
      curr.characterId !== curr.addresseeCharacterId
    ) {
      const shouldEmitExplicit =
        newlyAiAttributedQuoteIds.has(curr.quoteId) ||
        aiAddresseeQuoteIds.has(curr.quoteId) ||
        (remappedRuleQuoteIds.has(curr.quoteId) &&
          !talksToPairs.has(makePairKey(curr.characterId, curr.addresseeCharacterId)));
      if (shouldEmitExplicit) {
        const evidenceOffset =
          quoteSpanById.get(curr.quoteId)?.start ??
          mergedById.get(curr.characterId)?.firstAppearanceOffset ??
          0;
        addRelation({
          sourceCharacterId: curr.characterId,
          targetCharacterId: curr.addresseeCharacterId,
          kind: 'talks-to',
          label: 'talks with',
          count: 1,
          evidenceOffset,
          source: 'ai',
        });
        addRelation({
          sourceCharacterId: curr.addresseeCharacterId,
          targetCharacterId: curr.characterId,
          kind: 'talks-to',
          label: 'talks with',
          count: 1,
          evidenceOffset,
          source: 'ai',
        });
        continue;
      }
    }

    if (i === 0) continue;
    const prev = mergedQuotations[i - 1]!;
    if (
      prev.characterId !== null &&
      curr.characterId !== null &&
      prev.characterId !== curr.characterId &&
      (newlyAiAttributedQuoteIds.has(prev.quoteId) || newlyAiAttributedQuoteIds.has(curr.quoteId))
    ) {
      const prevSpan = quoteSpanById.get(prev.quoteId);
      const currSpan = quoteSpanById.get(curr.quoteId);
      if (!prevSpan || !currSpan) {
        continue;
      }
      const gap = currSpan.start - prevSpan.end;
      if (gap < 0 || gap > ADJACENT_TURN_MAX_GAP_CHARS) {
        continue;
      }
      if (
        prefixTextForSceneCheck !== undefined &&
        gap > 0 &&
        spansAlignWithText(prefixTextForSceneCheck, prevSpan) &&
        spansAlignWithText(prefixTextForSceneCheck, currSpan) &&
        ADJACENT_TURN_SCENE_BREAK_RE.test(
          prefixTextForSceneCheck.slice(prevSpan.end, currSpan.start),
        )
      ) {
        continue;
      }
      const evidenceOffset = currSpan.start;
      addRelation({
        sourceCharacterId: curr.characterId,
        targetCharacterId: prev.characterId,
        kind: 'talks-to',
        label: 'talks with',
        count: 1,
        evidenceOffset,
        source: 'ai',
      });
      addRelation({
        sourceCharacterId: prev.characterId,
        targetCharacterId: curr.characterId,
        kind: 'talks-to',
        label: 'talks with',
        count: 1,
        evidenceOffset,
        source: 'ai',
      });
    }
  }

  // 7. Apply reader relation corrections (remove or edit) to AI-sourced relations only
  const finalRelationMap = new Map<string, CharacterRelation>();
  const pushFinalRelation = (rel: CharacterRelation): void => {
    const relKey = `${rel.sourceCharacterId}|${rel.targetCharacterId}|${rel.kind}|${rel.label}`;
    const existing = finalRelationMap.get(relKey);
    if (!existing) {
      finalRelationMap.set(relKey, rel);
    } else {
      const mergedSource: StoryItemSource | undefined =
        existing.source === 'rules' || rel.source === 'rules'
          ? 'rules'
          : existing.source === 'user' || rel.source === 'user'
            ? 'user'
            : (existing.source ?? rel.source);
      finalRelationMap.set(relKey, {
        ...existing,
        count: existing.count + rel.count,
        evidenceOffset: Math.min(existing.evidenceOffset, rel.evidenceOffset),
        ...(mergedSource !== undefined ? { source: mergedSource } : {}),
      });
    }
  };
  for (const rel of relationMap.values()) {
    if (rel.source !== 'ai') {
      pushFinalRelation(rel);
      continue;
    }
    const pairKey = buildAiRelationCorrectionKey(rel.sourceCharacterId, rel.targetCharacterId);
    const corr = corrections.relations[pairKey];
    if (corr?.action === 'remove') {
      continue;
    }
    if (corr?.action === 'edit' && typeof corr.label === 'string' && corr.label.trim().length > 0) {
      pushFinalRelation({
        ...rel,
        label: corr.label.trim(),
        source: 'user',
      });
    } else {
      pushFinalRelation(rel);
    }
  }
  const finalRelations: CharacterRelation[] = [...finalRelationMap.values()];

  const finalCharacters: DiscoveredCharacter[] = mergedOrder
    .map((id) => mergedById.get(id)!)
    .map((ch) => ({
      id: ch.id,
      mainName: ch.mainName,
      aliases: [...ch.aliases],
      firstAppearanceOffset: ch.firstAppearanceOffset,
      lastAppearanceOffset: ch.lastAppearanceOffset,
      mentionCount: ch.mentionCount,
      ...(ch.descriptionSoFar !== undefined ? { descriptionSoFar: ch.descriptionSoFar } : {}),
      ...(ch.descriptionSource !== undefined ? { descriptionSource: ch.descriptionSource } : {}),
      ...(ch.source !== undefined ? { source: ch.source } : {}),
      ...(ch.aiMergedFrom.length > 0 ? { aiMergedFrom: [...ch.aiMergedFrom] } : {}),
    }));

  if (finalRelations.length === 0) {
    return {
      characters: finalCharacters,
      quotations: mergedQuotations,
    };
  }

  return {
    characters: finalCharacters,
    quotations: mergedQuotations,
    relations: finalRelations,
  };
}
