// Offline, deterministic, single-pass character discovery engine.
// Pure erasable TypeScript (Node 22 native type-stripping compatible).
// Processes text strictly left-to-right so every prefix analysis is independent
// of later text (no-spoiler guarantee by construction).
import type { DiscoveredCharacter } from './types.ts';
import {
  areGivenNamesEquivalent,
  areTitleGroupsCompatible,
  canonicalizeTitle,
  FUNCTION_STOPWORDS,
  GENERIC_ROLE_NOUNS,
  getDiminutiveEquivalents,
  GIVEN_NAME_COMPATIBLE_TITLES,
  getTitleGroup,
  HONORIFIC_GROUPS,
  inferGenderFromNameWords,
  NAME_PARTICLES,
  NON_PERSON_SUFFIXES,
  NON_TERMINAL_ABBREVIATIONS,
  PERSON_SIGNAL_VERBS,
  ROLE_ADJECTIVES,
  STOPWORDS,
  type InferredGender,
  type TitleGroup,
} from './resources.ts';

export interface ClusterSnapshot {
  readonly offset: number;
  readonly speakerName: string;
  readonly gender: InferredGender;
}

export interface ClusterCausalInfo {
  readonly id: string | null;
  readonly promotedAtOffset: number;
  readonly snapshots: readonly ClusterSnapshot[];
}

export interface CharacterMentionRecord {
  readonly start: number;
  readonly end: number;
  readonly surface: string;
  readonly isPossessive: boolean;
  readonly insideQuotes: boolean;
  readonly clusterIndex: number;
}

export interface CharacterAnalysisPass {
  readonly characters: DiscoveredCharacter[];
  readonly mentions: readonly CharacterMentionRecord[];
  readonly clusters: readonly ClusterCausalInfo[];
}

interface Token {
  readonly raw: string;
  readonly base: string;
  readonly lower: string;
  readonly start: number;
  readonly end: number;
  readonly isWord: boolean;
  readonly isCapitalized: boolean;
  readonly isAllCaps: boolean;
  readonly isSingleUpperLetter: boolean;
  readonly hasPeriod: boolean;
  readonly isPossessive: boolean;
  readonly sentenceStart: boolean;
  readonly insideQuotes: boolean;
  readonly newlineBreakBefore: boolean;
}

interface ParsedMention {
  readonly surface: string;
  readonly normalizedKey: string;
  readonly start: number;
  readonly end: number;
  readonly isPossessive: boolean;
  readonly insideQuotes: boolean;
  readonly title: string | null;
  readonly titleGroup: TitleGroup | null;
  readonly isRolePhrase: boolean;
  readonly given: string | null;
  readonly surname: string | null;
  readonly singleWord: string | null;
  readonly nameWords: readonly string[];
}

interface CharacterCluster {
  id: string | null;
  promoted: boolean;
  promotedAtOffset: number;
  firstAppearanceOffset: number;
  lastAppearanceOffset: number;
  mentionCount: number;
  readonly titles: Set<string>;
  titleGroup: TitleGroup | null;
  inferredGender: InferredGender;
  malePronounVotes: number;
  femalePronounVotes: number;
  readonly snapshots: ClusterSnapshot[];
  readonly givens: Set<string>;
  readonly surnames: Set<string>;
  readonly singleWords: Set<string>;
  readonly rolePhrases: Set<string>;
  readonly normalizedKeys: Set<string>;
  readonly surfaceCounts: Map<string, { display: string; count: number; firstOrder: number; wordCount: number; hasTitle: boolean; hasFullName: boolean }>;
  surfaceOrderCounter: number;
}

const MIN_MENTIONS_FOR_PROMOTION = 2;

const SPEECH_VERBS_FOR_ROLE: ReadonlySet<string> = new Set([
  'said', 'says', 'asked', 'asks', 'replied', 'replies', 'answered', 'answers',
  'cried', 'cries', 'exclaimed', 'whispered', 'murmured', 'muttered', 'shouted',
  'called', 'added', 'continued', 'interrupted', 'observed', 'remarked',
  'declared', 'explained', 'insisted', 'repeated', 'suggested', 'agreed',
  'protested', 'demanded', 'inquired', 'enquired', 'responded', 'returned',
  'retorted', 'snapped', 'sighed', 'groaned', 'laughed', 'smiled', 'spoke',
]);

const PLACE_PRONE_TITLES: ReadonlySet<string> = new Set([
  'king', 'queen', 'prince', 'princess', 'duke', 'duchess', 'lord', 'lady',
  'saint', 'st', 'count', 'baron', 'earl',
]);

const WORD_CHAR_RE = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]/;
const UPPER_START_RE = /^[A-Z\u00C0-\u00D6\u00D8-\u00DE]/;
const HAS_LOWER_RE = /[a-z\u00DF-\u00F6\u00F8-\u00FF]/;
const VALID_NAME_WORD_RE =
  /^[A-Z\u00C0-\u00D6\u00D8-\u00DE](?:[a-z\u00DF-\u00F6\u00F8-\u00FF]+(?:[-'\u2019][A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]+)*|['\u2019][A-Z\u00C0-\u00D6\u00D8-\u00DE][a-z\u00DF-\u00F6\u00F8-\u00FF]+(?:[-'\u2019][A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]+)*)$/;

function isWordChar(ch: string): boolean {
  return WORD_CHAR_RE.test(ch);
}

function isQuoteChar(ch: string): boolean {
  return ch === '"' || ch === '\u201C' || ch === '\u201D';
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const len = text.length;
  let i = 0;
  let sentenceStart = true;
  let insideQuotes = false;
  let newlineCountSinceLastToken = 0;

  while (i < len) {
    const ch = text[i]!;

    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      newlineCountSinceLastToken += 1;
      if (newlineCountSinceLastToken >= 2) {
        sentenceStart = true;
      }
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\u00A0') {
      i += 1;
      continue;
    }

    if (isQuoteChar(ch)) {
      if (ch === '\u201C') {
        insideQuotes = true;
      } else if (ch === '\u201D') {
        insideQuotes = false;
      } else {
        insideQuotes = !insideQuotes;
      }
      tokens.push({
        raw: ch,
        base: ch,
        lower: ch,
        start: i,
        end: i + 1,
        isWord: false,
        isCapitalized: false,
        isAllCaps: false,
        isSingleUpperLetter: false,
        hasPeriod: false,
        isPossessive: false,
        sentenceStart: false,
        insideQuotes,
        newlineBreakBefore: newlineCountSinceLastToken > 0,
      });
      newlineCountSinceLastToken = 0;
      i += 1;
      continue;
    }

    if (isWordChar(ch)) {
      const start = i;
      i += 1;
      while (i < len) {
        const cur = text[i]!;
        if (isWordChar(cur)) {
          i += 1;
        } else if (
          (cur === '-' || cur === "'" || cur === '\u2019') &&
          i + 1 < len &&
          isWordChar(text[i + 1]!)
        ) {
          i += 2;
        } else {
          break;
        }
      }

      const rawWord = text.slice(start, i);
      let base = rawWord;
      let isPossessive = false;
      let end = i;

      if (
        rawWord.length > 2 &&
        (rawWord.endsWith("'s") || rawWord.endsWith('\u2019s') || rawWord.endsWith("'S") || rawWord.endsWith('\u2019S'))
      ) {
        base = rawWord.slice(0, -2);
        isPossessive = true;
        end = i - 2;
      }

      const lower = base.toLowerCase();
      const isSingleUpperLetter = base.length === 1 && UPPER_START_RE.test(base);
      const isCapitalized = UPPER_START_RE.test(base) && HAS_LOWER_RE.test(base);
      const isAllCaps = base.length >= 2 && UPPER_START_RE.test(base) && !HAS_LOWER_RE.test(base);

      let hasPeriod = false;
      if (
        !isPossessive &&
        i < len &&
        text[i] === '.' &&
        (NON_TERMINAL_ABBREVIATIONS.has(lower) || isSingleUpperLetter)
      ) {
        hasPeriod = true;
        i += 1;
        end = i;
      }

      tokens.push({
        raw: hasPeriod ? `${rawWord}.` : rawWord,
        base,
        lower,
        start,
        end,
        isWord: true,
        isCapitalized,
        isAllCaps,
        isSingleUpperLetter,
        hasPeriod,
        isPossessive,
        sentenceStart,
        insideQuotes,
        newlineBreakBefore: newlineCountSinceLastToken > 0,
      });

      sentenceStart = false;
      newlineCountSinceLastToken = 0;
      continue;
    }

    // Punctuation or other non-word character
    const punctStart = i;
    i += 1;
    tokens.push({
      raw: ch,
      base: ch,
      lower: ch,
      start: punctStart,
      end: i,
      isWord: false,
      isCapitalized: false,
      isAllCaps: false,
      isSingleUpperLetter: false,
      hasPeriod: ch === '.',
      isPossessive: false,
      sentenceStart: false,
      insideQuotes,
      newlineBreakBefore: newlineCountSinceLastToken > 0,
    });

    if (ch === '.' || ch === '!' || ch === '?') {
      sentenceStart = true;
    }
    newlineCountSinceLastToken = 0;
  }

  return tokens;
}

function isValidNameToken(token: Token): boolean {
  if (!token.isWord || token.isAllCaps) return false;
  return VALID_NAME_WORD_RE.test(token.base);
}

function isNameInitialToken(token: Token): boolean {
  return token.isWord && token.isSingleUpperLetter && token.hasPeriod;
}

function normalizeSurfaceKey(surface: string): string {
  return surface
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\./g, '')
    .toLowerCase();
}

function buildParsedMention(
  surface: string,
  start: number,
  end: number,
  isPossessive: boolean,
  insideQuotes: boolean,
  title: string | null,
  titleGroup: TitleGroup | null,
  nameWords: readonly string[],
  isRolePhrase: boolean,
): ParsedMention {
  const normalizedKey = normalizeSurfaceKey(surface);
  let given: string | null = null;
  let surname: string | null = null;
  let singleWord: string | null = null;

  if (!isRolePhrase) {
    if (nameWords.length === 1) {
      singleWord = nameWords[0]!;
      if (title !== null && !GIVEN_NAME_COMPATIBLE_TITLES.has(title)) {
        surname = singleWord;
      }
    } else if (nameWords.length >= 2) {
      given = nameWords[0]!;
      surname = nameWords[nameWords.length - 1]!;
    }
  }

  return {
    surface,
    normalizedKey,
    start,
    end,
    isPossessive,
    insideQuotes,
    title,
    titleGroup,
    isRolePhrase,
    given,
    surname,
    singleWord,
    nameWords,
  };
}

function isPrevTokenSpeechVerb(tokens: readonly Token[], index: number): boolean {
  if (index <= 0) return false;
  const prev = tokens[index - 1]!;
  return prev.isWord && SPEECH_VERBS_FOR_ROLE.has(prev.lower);
}

function isNextTokenVerb(tokens: readonly Token[], endIndex: number, verbSet: ReadonlySet<string>): boolean {
  if (endIndex >= tokens.length) return false;
  const next = tokens[endIndex]!;
  return next.isWord && verbSet.has(next.lower);
}

const DISTINCT_SURNAME_TITLES: ReadonlySet<string> = new Set([
  'sir', 'lord', 'lady', 'duke', 'duchess', 'count', 'countess', 'baron', 'baroness',
  'earl', 'viscount', 'marquis', 'marquess', 'marchioness', 'archduke',
  'king', 'queen', 'prince', 'princess', 'squire',
  'captain', 'colonel', 'major', 'general', 'lieutenant', 'sergeant', 'corporal',
  'admiral', 'commander', 'brigadier', 'inspector', 'detective',
  'saint',
]);

function isClusterCompatibleWithMention(cluster: CharacterCluster, mention: ParsedMention): boolean {
  if (!areTitleGroupsCompatible(cluster.titleGroup, mention.titleGroup)) {
    return false;
  }

  // Never merge "St./Saint X" with a non-saint character cluster (e.g. "St. Jude" vs "Mr. Jude Novak")
  const clusterIsSaint = cluster.titles.has('saint');
  const mentionIsSaint = mention.title === 'saint';
  if (clusterIsSaint !== mentionIsSaint) {
    return false;
  }

  // Prevent distinct honorific/military/noble titles from merging on surname alone
  // without a shared given name (e.g. "Mr. Novak" vs "Captain Novak" vs "General Novak",
  // "Sir Alden Vance" vs "Mr. Vance", "Admiral Mercer" vs "Mr. Mercer").
  const mentionGivenCandidate =
    mention.given ??
    (mention.title !== null &&
    mention.singleWord !== null &&
    GIVEN_NAME_COMPATIBLE_TITLES.has(mention.title)
      ? mention.singleWord
      : null);
  const sharedGiven =
    mentionGivenCandidate !== null &&
    (clusterHasGivenMatch(cluster, mentionGivenCandidate) ||
      clusterHasSingleWordMatch(cluster, mentionGivenCandidate));

  if (
    !mention.isRolePhrase &&
    mention.title !== null &&
    cluster.titles.size > 0 &&
    !cluster.titles.has(mention.title)
  ) {
    const involvesDistinctTitle =
      DISTINCT_SURNAME_TITLES.has(mention.title) ||
      Array.from(cluster.titles).some((t) => DISTINCT_SURNAME_TITLES.has(t));
    if (involvesDistinctTitle && !sharedGiven) {
      return false;
    }
  }

  // Enforce causal gender compatibility when:
  // 1. An untitled cluster with an explicit given name meets an incoming opposite-gender title
  //    (e.g. never merge "Mrs. Vance" into "Julian Vance" or "Mr. Vance" into "Clara Vance"), OR
  // 2. A married-female cluster ("Mrs. X") meets an incoming untitled full name with a male given name
  //    (e.g. never merge "Julian Novak" into "Mrs. Novak").
  const hasGenderedTitle = (group: TitleGroup | null): boolean =>
    group === 'male' ||
    group === 'female-married' ||
    group === 'female-unmarried' ||
    group === 'female-any';
  const shouldCheckGender =
    (cluster.titleGroup === null && cluster.givens.size > 0 && hasGenderedTitle(mention.titleGroup)) ||
    (cluster.titleGroup === 'female-married' && mention.titleGroup === null && mention.given !== null);
  if (shouldCheckGender) {
    const clusterGender = getEffectiveClusterGender(cluster);
    const mentionGender = inferGenderFromNameWords(
      mention.titleGroup,
      mention.given,
      null,
      null,
    );
    if (
      clusterGender !== 'unknown' &&
      mentionGender !== 'unknown' &&
      clusterGender !== mentionGender
    ) {
      return false;
    }
  }

  if (mention.given !== null && cluster.givens.size > 0) {
    let anyGivenMatch = false;
    for (const g of cluster.givens) {
      if (areGivenNamesEquivalent(g, mention.given)) {
        anyGivenMatch = true;
        break;
      }
    }
    if (!anyGivenMatch) return false;
  }

  if (mention.surname !== null && cluster.surnames.size > 0) {
    if (!cluster.surnames.has(mention.surname)) {
      return false;
    }
  }

  return true;
}

function clusterHasGivenMatch(cluster: CharacterCluster, word: string): boolean {
  for (const g of cluster.givens) {
    if (areGivenNamesEquivalent(g, word)) return true;
  }
  return false;
}

function clusterHasSingleWordMatch(cluster: CharacterCluster, word: string): boolean {
  for (const s of cluster.singleWords) {
    if (areGivenNamesEquivalent(s, word)) return true;
  }
  return false;
}

function pickBestCluster(
  candidates: readonly CharacterCluster[],
): CharacterCluster | null {
  if (candidates.length === 0) return null;
  let best = candidates[0]!;
  for (let i = 1; i < candidates.length; i += 1) {
    const cur = candidates[i]!;
    // Prefer promoted clusters over unpromoted; tie-break by most recent mention
    if (cur.promoted !== best.promoted) {
      if (cur.promoted) best = cur;
    } else if (cur.lastAppearanceOffset > best.lastAppearanceOffset) {
      best = cur;
    }
  }
  return best;
}

function chooseClusterMainName(cluster: CharacterCluster): string {
  let best:
    | { display: string; count: number; firstOrder: number; wordCount: number; hasTitle: boolean; hasFullName: boolean }
    | null = null;
  for (const entry of cluster.surfaceCounts.values()) {
    if (best === null) {
      best = entry;
      continue;
    }
    // Prefer the most frequently used surface so rare/noisy 1-off phrases do not override the character's primary name
    if (entry.count !== best.count) {
      if (entry.count > best.count) best = entry;
      continue;
    }
    if (entry.hasFullName !== best.hasFullName) {
      if (entry.hasFullName) best = entry;
      continue;
    }
    if (entry.hasTitle !== best.hasTitle) {
      if (entry.hasTitle) best = entry;
      continue;
    }
    if (entry.wordCount !== best.wordCount) {
      if (entry.wordCount > best.wordCount) best = entry;
      continue;
    }
    if (entry.display.length !== best.display.length) {
      if (entry.display.length > best.display.length) best = entry;
      continue;
    }
    if (entry.firstOrder < best.firstOrder) {
      best = entry;
    }
  }
  return best ? best.display : '';
}

function getEffectiveClusterGender(cluster: CharacterCluster): InferredGender {
  if (cluster.inferredGender !== 'unknown') return cluster.inferredGender;
  if (cluster.malePronounVotes > cluster.femalePronounVotes && cluster.malePronounVotes >= 1) {
    return 'male';
  }
  if (cluster.femalePronounVotes > cluster.malePronounVotes && cluster.femalePronounVotes >= 1) {
    return 'female';
  }
  return 'unknown';
}

function recordClusterSnapshot(cluster: CharacterCluster, offset: number): void {
  const speakerName = chooseClusterMainName(cluster);
  const gender = getEffectiveClusterGender(cluster);
  const last = cluster.snapshots[cluster.snapshots.length - 1];
  if (last && last.speakerName === speakerName && last.gender === gender) {
    return;
  }
  cluster.snapshots.push({ offset, speakerName, gender });
}

function addMentionToCluster(cluster: CharacterCluster, mention: ParsedMention): void {
  cluster.mentionCount += 1;
  if (mention.start > cluster.lastAppearanceOffset) {
    cluster.lastAppearanceOffset = mention.start;
  }
  if (mention.title !== null) {
    cluster.titles.add(mention.title);
  }
  if (mention.titleGroup !== null) {
    if (cluster.titleGroup === null || cluster.titleGroup === 'neutral' || cluster.titleGroup === 'female-any') {
      if (mention.titleGroup !== 'neutral' || cluster.titleGroup === null) {
        cluster.titleGroup = mention.titleGroup;
      }
    }
  }
  const mentionGender = inferGenderFromNameWords(
    mention.titleGroup,
    mention.given,
    mention.singleWord,
    mention.isRolePhrase ? mention.normalizedKey : null,
  );
  if (mentionGender !== 'unknown' && cluster.inferredGender === 'unknown') {
    cluster.inferredGender = mentionGender;
  } else if (mention.titleGroup === 'male') {
    cluster.inferredGender = 'male';
  } else if (
    mention.titleGroup === 'female-married' ||
    mention.titleGroup === 'female-unmarried' ||
    mention.titleGroup === 'female-any'
  ) {
    cluster.inferredGender = 'female';
  }
  if (mention.given !== null) {
    cluster.givens.add(mention.given);
  }
  if (mention.surname !== null) {
    cluster.surnames.add(mention.surname);
  }
  if (mention.singleWord !== null) {
    cluster.singleWords.add(mention.singleWord);
  }
  if (mention.isRolePhrase) {
    cluster.rolePhrases.add(mention.normalizedKey);
  }
  cluster.normalizedKeys.add(mention.normalizedKey);

  const surfaceKey = mention.surface.toLowerCase();
  const existing = cluster.surfaceCounts.get(surfaceKey);
  if (existing) {
    existing.count += 1;
  } else {
    cluster.surfaceOrderCounter += 1;
    cluster.surfaceCounts.set(surfaceKey, {
      display: mention.surface,
      count: 1,
      firstOrder: cluster.surfaceOrderCounter,
      wordCount: mention.surface.split(' ').length,
      hasTitle: mention.title !== null && !mention.isRolePhrase,
      hasFullName: mention.given !== null && mention.surname !== null,
    });
  }

  recordClusterSnapshot(cluster, mention.start);
}

function absorbUnpromotedCluster(target: CharacterCluster, source: CharacterCluster): void {
  target.mentionCount += source.mentionCount;
  if (!target.promoted && source.firstAppearanceOffset < target.firstAppearanceOffset) {
    target.firstAppearanceOffset = source.firstAppearanceOffset;
  }
  if (source.lastAppearanceOffset > target.lastAppearanceOffset) {
    target.lastAppearanceOffset = source.lastAppearanceOffset;
  }
  for (const t of source.titles) target.titles.add(t);
  if (source.titleGroup !== null && areTitleGroupsCompatible(target.titleGroup, source.titleGroup)) {
    if (target.titleGroup === null || target.titleGroup === 'neutral' || target.titleGroup === 'female-any') {
      if (source.titleGroup !== 'neutral' || target.titleGroup === null) {
        target.titleGroup = source.titleGroup;
      }
    }
  }
  if (target.inferredGender === 'unknown' && source.inferredGender !== 'unknown') {
    target.inferredGender = source.inferredGender;
  }
  target.malePronounVotes += source.malePronounVotes;
  target.femalePronounVotes += source.femalePronounVotes;
  for (const g of source.givens) target.givens.add(g);
  for (const s of source.surnames) target.surnames.add(s);
  for (const w of source.singleWords) target.singleWords.add(w);
  for (const r of source.rolePhrases) target.rolePhrases.add(r);
  for (const k of source.normalizedKeys) target.normalizedKeys.add(k);
  for (const [key, entry] of source.surfaceCounts) {
    const existing = target.surfaceCounts.get(key);
    if (existing) {
      existing.count += entry.count;
    } else {
      target.surfaceOrderCounter += 1;
      target.surfaceCounts.set(key, {
        ...entry,
        firstOrder: target.surfaceOrderCounter,
      });
    }
  }
}

function finalizeCluster(cluster: CharacterCluster): DiscoveredCharacter {
  const entries = Array.from(cluster.surfaceCounts.values());
  entries.sort((a, b) => {
    // Prefer full name (given + surname), then titled name, then higher count, then longer, then earlier
    if (a.hasFullName !== b.hasFullName) return a.hasFullName ? -1 : 1;
    if (a.hasTitle !== b.hasTitle) return a.hasTitle ? -1 : 1;
    if (a.count !== b.count) return b.count - a.count;
    if (a.wordCount !== b.wordCount) return b.wordCount - a.wordCount;
    if (a.display.length !== b.display.length) return b.display.length - a.display.length;
    return a.firstOrder - b.firstOrder;
  });

  const mainEntry = entries[0]!;
  const aliasEntries = entries.slice(1).sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    return a.firstOrder - b.firstOrder;
  });

  return {
    id: cluster.id!,
    mainName: mainEntry.display,
    aliases: aliasEntries.map((e) => e.display),
    firstAppearanceOffset: cluster.firstAppearanceOffset,
    lastAppearanceOffset: cluster.lastAppearanceOffset,
    mentionCount: cluster.mentionCount,
  };
}

/**
 * Discovers characters from plain text read so far in a single deterministic
 * left-to-right pass (strict no-spoiler guarantee).
 */
export function discoverCharacters(text: string): DiscoveredCharacter[] {
  return analyzeCharactersPass(text).characters;
}

/**
 * Single-pass character discovery returning both the discovered character list
 * and the causal mention timeline used by offline rule-based speaker attribution.
 */
export function analyzeCharactersPass(text: string): CharacterAnalysisPass {
  if (!text || text.trim().length === 0) {
    return { characters: [], mentions: [], clusters: [] };
  }

  const tokens = tokenize(text);
  const clusters: CharacterCluster[] = [];
  const absorbedInto = new Map<CharacterCluster, CharacterCluster>();
  const rawMentions: Array<{
    start: number;
    end: number;
    surface: string;
    isPossessive: boolean;
    insideQuotes: boolean;
    cluster: CharacterCluster;
  }> = [];
  const seenLowercase = new Set<string>();
  const knownCandidateWords = new Set<string>();
  let promotedCounter = 0;

  // Track the sole narrative character mentioned in the current/previous sentence for causal gender cues
  const sentenceState: {
    subject: CharacterCluster | null;
    mentionCount: number;
    prevSentenceSubject: CharacterCluster | null;
  } = {
    subject: null,
    mentionCount: 0,
    prevSentenceSubject: null,
  };

  function registerMention(mention: ParsedMention): void {
    for (const w of mention.nameWords) {
      knownCandidateWords.add(w);
    }

    let matched: CharacterCluster | null = null;

    // 1. Exact normalized surface match (respecting title compatibility)
    const exactMatches = clusters.filter(
      (c) => c.normalizedKeys.has(mention.normalizedKey) && isClusterCompatibleWithMention(c, mention),
    );
    matched = pickBestCluster(exactMatches);

    // 2. Role phrase matching ("the Captain" -> "Captain Orlov" or existing "the Captain")
    if (matched === null && mention.isRolePhrase && mention.title !== null) {
      const roleMatches = clusters.filter(
        (c) =>
          (c.rolePhrases.has(mention.normalizedKey) || c.titles.has(mention.title!)) &&
          isClusterCompatibleWithMention(c, mention),
      );
      matched = pickBestCluster(roleMatches);
    }

    // 3. Full name (given + surname): match existing full name, titled surname, or given-only cluster
    if (matched === null && mention.given !== null && mention.surname !== null) {
      const fullMatches = clusters.filter(
        (c) =>
          isClusterCompatibleWithMention(c, mention) &&
          clusterHasGivenMatch(c, mention.given!) &&
          c.surnames.has(mention.surname!),
      );
      matched = pickBestCluster(fullMatches);

      if (matched === null) {
        const partialMatches = clusters.filter((c) => {
          if (!isClusterCompatibleWithMention(c, mention)) return false;
          const matchesSurname =
            c.surnames.has(mention.surname!) ||
            (c.singleWords.has(mention.surname!) && c.givens.size === 0);
          const matchesGiven =
            clusterHasGivenMatch(c, mention.given!) ||
            (clusterHasSingleWordMatch(c, mention.given!) && c.surnames.size === 0);
          return matchesSurname || matchesGiven;
        });

        matched = pickBestCluster(partialMatches);

        // If the matched cluster is unpromoted, also merge any other compatible unpromoted partial matches
        // (e.g., 1 mention of "Clara" + 1 mention of "Miss Vance" when "Miss Clara Vance" arrives).
        // Never absorb into an already-promoted cluster to keep firstAppearanceOffset strictly immutable.
        if (matched !== null && !matched.promoted && partialMatches.length > 1) {
          for (const other of partialMatches) {
            if (other !== matched && !other.promoted && isClusterCompatibleWithMention(matched, mention)) {
              absorbUnpromotedCluster(matched, other);
              absorbedInto.set(other, matched);
              const idx = clusters.indexOf(other);
              if (idx >= 0) clusters.splice(idx, 1);
            }
          }
        }
      }
    }

    // 4. Titled single name (e.g., "Miss Vance", "Mr. Novak", "Lady Mara", "Miss Clara")
    if (matched === null && mention.title !== null && mention.singleWord !== null && !mention.isRolePhrase) {
      const word = mention.singleWord;
      // 4a. Match by surname first (most common: "Mr. Novak", "Miss Vance")
      const surnameMatches = clusters.filter(
        (c) =>
          isClusterCompatibleWithMention(c, mention) &&
          (c.surnames.has(word) || (c.singleWords.has(word) && c.givens.size === 0 && c.titles.size > 0)),
      );
      matched = pickBestCluster(surnameMatches);

      // 4b. For titles that commonly precede given names ("Miss Clara", "Lady Mara", "Sir Alden")
      if (matched === null && GIVEN_NAME_COMPATIBLE_TITLES.has(mention.title)) {
        const givenMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            (clusterHasGivenMatch(c, word) || clusterHasSingleWordMatch(c, word)),
        );
        matched = pickBestCluster(givenMatches);
      }

      // 4c. Match untitled single-word surname cluster (e.g. "Novak" seen before "Mr. Novak")
      if (matched === null) {
        const untitledMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            c.singleWords.has(word) &&
            c.givens.size === 0 &&
            c.titles.size === 0,
        );
        matched = pickBestCluster(untitledMatches);
      }
    }

    // 5. Untitled single name (e.g., "Clara", "Meg", "Novak")
    if (matched === null && mention.title === null && mention.singleWord !== null && !mention.isRolePhrase) {
      const word = mention.singleWord;
      // 5a. Match by given name or diminutive first
      const givenMatches = clusters.filter(
        (c) =>
          isClusterCompatibleWithMention(c, mention) &&
          (clusterHasGivenMatch(c, word) ||
            (clusterHasSingleWordMatch(c, word) &&
              (c.titles.size === 0 || Array.from(c.titles).some((t) => GIVEN_NAME_COMPATIBLE_TITLES.has(t))))),
      );
      matched = pickBestCluster(givenMatches);

      // 5b. Match by surname (e.g., "Novak" -> "Mr. Novak" / "Julian Novak")
      if (matched === null) {
        const surnameMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            (c.surnames.has(word) || c.singleWords.has(word)),
        );
        matched = pickBestCluster(surnameMatches);
      }
    }

    let targetCluster: CharacterCluster;
    if (matched !== null) {
      addMentionToCluster(matched, mention);
      if (!matched.promoted && matched.mentionCount >= MIN_MENTIONS_FOR_PROMOTION) {
        promotedCounter += 1;
        matched.promoted = true;
        matched.promotedAtOffset = mention.start;
        matched.id = `char-${promotedCounter}`;
      }
      targetCluster = matched;
    } else {
      const fresh: CharacterCluster = {
        id: null,
        promoted: false,
        promotedAtOffset: Number.POSITIVE_INFINITY,
        firstAppearanceOffset: mention.start,
        lastAppearanceOffset: mention.start,
        mentionCount: 0,
        titles: new Set<string>(),
        titleGroup: mention.titleGroup,
        inferredGender: 'unknown',
        malePronounVotes: 0,
        femalePronounVotes: 0,
        snapshots: [],
        givens: new Set<string>(),
        surnames: new Set<string>(),
        singleWords: new Set<string>(),
        rolePhrases: new Set<string>(),
        normalizedKeys: new Set<string>(),
        surfaceCounts: new Map(),
        surfaceOrderCounter: 0,
      };
      addMentionToCluster(fresh, mention);
      clusters.push(fresh);
      targetCluster = fresh;
    }

    rawMentions.push({
      start: mention.start,
      end: mention.end,
      surface: mention.surface,
      isPossessive: mention.isPossessive,
      insideQuotes: mention.insideQuotes,
      cluster: targetCluster,
    });

    if (!mention.insideQuotes) {
      sentenceState.mentionCount += 1;
      sentenceState.subject = sentenceState.mentionCount === 1 ? targetCluster : null;
    }
  }

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;

    if (tok.sentenceStart) {
      sentenceState.prevSentenceSubject =
        sentenceState.mentionCount === 1 ? sentenceState.subject : null;
      sentenceState.subject = null;
      sentenceState.mentionCount = 0;
    }

    if (!tok.isWord) {
      i += 1;
      continue;
    }

    // Causal gender cue: sentence-initial "He" / "She" right after a single-character narrative sentence
    if (
      tok.sentenceStart &&
      !tok.insideQuotes &&
      sentenceState.prevSentenceSubject !== null &&
      (tok.lower === 'he' || tok.lower === 'she')
    ) {
      if (tok.lower === 'he') {
        sentenceState.prevSentenceSubject.malePronounVotes += 1;
      } else {
        sentenceState.prevSentenceSubject.femalePronounVotes += 1;
      }
      recordClusterSnapshot(sentenceState.prevSentenceSubject, tok.start);
    }

    // Track lowercase words strictly before future tokens (no-spoiler)
    if (!tok.isCapitalized && !tok.isAllCaps && !tok.isSingleUpperLetter) {
      seenLowercase.add(tok.lower);

      // Causal contextual gender cue: sole narrative character in the current sentence followed by his/himself/him or her/herself
      if (!tok.insideQuotes && sentenceState.subject !== null && sentenceState.mentionCount === 1) {
        if (tok.lower === 'his' || tok.lower === 'himself') {
          sentenceState.subject.malePronounVotes += 1;
          recordClusterSnapshot(sentenceState.subject, tok.start);
        } else if (tok.lower === 'her' || tok.lower === 'herself') {
          sentenceState.subject.femalePronounVotes += 1;
          recordClusterSnapshot(sentenceState.subject, tok.start);
        }
      }

      // Pattern 2b: lowercase "the" + capitalized role/title OR lowercase role adjacent to speech verb
      if (tok.lower === 'the' && i + 1 < tokens.length) {
        const next = tokens[i + 1]!;
        if (next.isWord && !next.newlineBreakBefore) {
          // "the Captain", "the Duchess", "the Night Watchman"
          if (isValidNameToken(next) && !STOPWORDS.has(next.lower)) {
            let endIdx = i + 2;
            const roleWords: string[] = [next.base];
            while (endIdx < tokens.length && roleWords.length < 2) {
              const cur = tokens[endIdx]!;
              if (
                cur.isWord &&
                !cur.newlineBreakBefore &&
                isValidNameToken(cur) &&
                !STOPWORDS.has(cur.lower)
              ) {
                roleWords.push(cur.base);
                endIdx += 1;
              } else {
                break;
              }
            }

            const lastLower = roleWords[roleWords.length - 1]!.toLowerCase();
            const isKnownRole = GENERIC_ROLE_NOUNS.has(lastLower) || HONORIFIC_GROUPS.has(lastLower);
            const hasVerbContext =
              isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, endIdx, PERSON_SIGNAL_VERBS);
            const surface = `the ${roleWords.join(' ')}`;
            const normKey = normalizeSurfaceKey(surface);
            const alreadyKnown = clusters.some((c) => c.normalizedKeys.has(normKey));

            if (!NON_PERSON_SUFFIXES.has(lastLower) && (isKnownRole || hasVerbContext || alreadyKnown)) {
              const canonTitle = HONORIFIC_GROUPS.has(lastLower) ? canonicalizeTitle(lastLower) : null;
              const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
              const lastTok = tokens[endIdx - 1]!;
              registerMention(
                buildParsedMention(surface, tok.start, lastTok.end, lastTok.isPossessive, tok.insideQuotes, canonTitle, titleGroup, [], true),
              );
              i = endIdx;
              continue;
            }
          }

          // "said the doctor", "the boy walked", "the old man said"
          if (!next.isCapitalized && !next.isAllCaps) {
            if (
              GENERIC_ROLE_NOUNS.has(next.lower) &&
              (isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, i + 2, PERSON_SIGNAL_VERBS))
            ) {
              const surface = `the ${next.base}`;
              const canonTitle = HONORIFIC_GROUPS.has(next.lower) ? canonicalizeTitle(next.lower) : null;
              const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
              registerMention(
                buildParsedMention(surface, tok.start, next.end, next.isPossessive, tok.insideQuotes, canonTitle, titleGroup, [], true),
              );
              seenLowercase.add(next.lower);
              i += 2;
              continue;
            }

            if (ROLE_ADJECTIVES.has(next.lower) && i + 2 < tokens.length) {
              const roleTok = tokens[i + 2]!;
              if (
                roleTok.isWord &&
                !roleTok.newlineBreakBefore &&
                !roleTok.isCapitalized &&
                !roleTok.isAllCaps &&
                GENERIC_ROLE_NOUNS.has(roleTok.lower) &&
                (isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, i + 3, PERSON_SIGNAL_VERBS))
              ) {
                const surface = `the ${next.base} ${roleTok.base}`;
                registerMention(
                  buildParsedMention(surface, tok.start, roleTok.end, roleTok.isPossessive, tok.insideQuotes, null, null, [], true),
                );
                seenLowercase.add(next.lower);
                seenLowercase.add(roleTok.lower);
                i += 3;
                continue;
              }
            }
          }
        }
      }

      i += 1;
      continue;
    }

    // Skip all-caps words (chapter headings, acronyms, shouting)
    if (tok.isAllCaps) {
      i += 1;
      continue;
    }

    // Pattern 2a: sentence-start "The <Role>" or "The <adj> <role>" when followed by a person signal verb
    if (tok.lower === 'the' && tok.isCapitalized && i + 1 < tokens.length) {
      const next = tokens[i + 1]!;
      if (next.isWord && !next.newlineBreakBefore) {
        if (isValidNameToken(next) && !STOPWORDS.has(next.lower)) {
          let endIdx = i + 2;
          const roleWords: string[] = [next.base];
          while (endIdx < tokens.length && roleWords.length < 2) {
            const cur = tokens[endIdx]!;
            if (
              cur.isWord &&
              !cur.newlineBreakBefore &&
              isValidNameToken(cur) &&
              !STOPWORDS.has(cur.lower)
            ) {
              roleWords.push(cur.base);
              endIdx += 1;
            } else {
              break;
            }
          }
          const lastLower = roleWords[roleWords.length - 1]!.toLowerCase();
          const isKnownRole = GENERIC_ROLE_NOUNS.has(lastLower) || HONORIFIC_GROUPS.has(lastLower);
          const surface = `The ${roleWords.join(' ')}`;
          const normKey = normalizeSurfaceKey(surface);
          const alreadyKnown = clusters.some((c) => c.normalizedKeys.has(normKey));

          if (
            !NON_PERSON_SUFFIXES.has(lastLower) &&
            (alreadyKnown || (isKnownRole && isNextTokenVerb(tokens, endIdx, PERSON_SIGNAL_VERBS)))
          ) {
            const canonTitle = HONORIFIC_GROUPS.has(lastLower) ? canonicalizeTitle(lastLower) : null;
            const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
            const lastTok = tokens[endIdx - 1]!;
            registerMention(
              buildParsedMention(surface, tok.start, lastTok.end, lastTok.isPossessive, tok.insideQuotes, canonTitle, titleGroup, [], true),
            );
            i = endIdx;
            continue;
          }
        } else if (!next.isCapitalized && !next.isAllCaps) {
          if (
            GENERIC_ROLE_NOUNS.has(next.lower) &&
            isNextTokenVerb(tokens, i + 2, PERSON_SIGNAL_VERBS)
          ) {
            const surface = `the ${next.base}`;
            const canonTitle = HONORIFIC_GROUPS.has(next.lower) ? canonicalizeTitle(next.lower) : null;
            const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
            registerMention(
              buildParsedMention(surface, tok.start, next.end, next.isPossessive, tok.insideQuotes, canonTitle, titleGroup, [], true),
            );
            seenLowercase.add(next.lower);
            i += 2;
            continue;
          }
          if (ROLE_ADJECTIVES.has(next.lower) && i + 2 < tokens.length) {
            const roleTok = tokens[i + 2]!;
            if (
              roleTok.isWord &&
              !roleTok.newlineBreakBefore &&
              !roleTok.isCapitalized &&
              !roleTok.isAllCaps &&
              GENERIC_ROLE_NOUNS.has(roleTok.lower) &&
              isNextTokenVerb(tokens, i + 3, PERSON_SIGNAL_VERBS)
            ) {
              const surface = `the ${next.base} ${roleTok.base}`;
              registerMention(
                buildParsedMention(surface, tok.start, roleTok.end, roleTok.isPossessive, tok.insideQuotes, null, null, [], true),
              );
              seenLowercase.add(next.lower);
              seenLowercase.add(roleTok.lower);
              i += 3;
              continue;
            }
          }
        }
      }
      i += 1;
      continue;
    }

    // Pattern 1: Honorific + Name ("Mr. Novak", "Miss Clara Vance", "Dr. Reyes", "Lady de Montfort", "M. Laurent")
    const isFrenchM = tok.isSingleUpperLetter && tok.lower === 'm' && tok.hasPeriod;
    const titleGroup = isFrenchM ? 'male' : getTitleGroup(tok.lower);
    if (titleGroup !== null && (tok.isCapitalized || tok.hasPeriod)) {
      const canonTitle = canonicalizeTitle(tok.lower);
      const displayParts: string[] = [tok.raw];
      const nameWords: string[] = [];
      let endIdx = i + 1;

      // Consume up to 3 name words (allowing particles like "de", "la", "van" and middle initials like "J.")
      while (endIdx < tokens.length && nameWords.length < 3) {
        const cur = tokens[endIdx]!;
        if (!cur.isWord || cur.newlineBreakBefore) break;

        if (
          NAME_PARTICLES.has(cur.lower) &&
          !cur.isCapitalized &&
          endIdx + 1 < tokens.length &&
          isValidNameToken(tokens[endIdx + 1]!) &&
          !tokens[endIdx + 1]!.newlineBreakBefore
        ) {
          displayParts.push(cur.base);
          endIdx += 1;
          continue;
        }

        if (isNameInitialToken(cur) && nameWords.length >= 1) {
          displayParts.push(cur.raw);
          endIdx += 1;
          continue;
        }

        if (isValidNameToken(cur) && !FUNCTION_STOPWORDS.has(cur.lower) && !HONORIFIC_GROUPS.has(cur.lower)) {
          displayParts.push(cur.base);
          nameWords.push(cur.lower);
          endIdx += 1;
          if (cur.isPossessive) break;
          continue;
        }

        break;
      }

      if (nameWords.length >= 1) {
        const lastWord = nameWords[nameWords.length - 1]!;
        const isPlace = PLACE_PRONE_TITLES.has(canonTitle) && NON_PERSON_SUFFIXES.has(lastWord);
        if (!isPlace) {
          const surface = displayParts.join(' ');
          const lastTok = tokens[endIdx - 1]!;
          registerMention(
            buildParsedMention(surface, tok.start, lastTok.end, lastTok.isPossessive, tok.insideQuotes, canonTitle, titleGroup, nameWords, false),
          );
          i = endIdx;
          continue;
        }
      }

      i += 1;
      continue;
    }

    // Pattern 3 & 4: Multi-word or single-word capitalized proper name
    if (isValidNameToken(tok) && !STOPWORDS.has(tok.lower) && !HONORIFIC_GROUPS.has(tok.lower)) {
      const displayParts: string[] = [tok.base];
      const nameWords: string[] = [tok.lower];
      let endIdx = i + 1;

      if (!tok.isPossessive) {
        while (endIdx < tokens.length && nameWords.length < 3) {
          const cur = tokens[endIdx]!;
          if (!cur.isWord || cur.newlineBreakBefore) break;

          if (
            NAME_PARTICLES.has(cur.lower) &&
            !cur.isCapitalized &&
            endIdx + 1 < tokens.length &&
            isValidNameToken(tokens[endIdx + 1]!) &&
            !tokens[endIdx + 1]!.newlineBreakBefore
          ) {
            displayParts.push(cur.base);
            endIdx += 1;
            continue;
          }

          if (isNameInitialToken(cur) && nameWords.length === 1) {
            displayParts.push(cur.raw);
            endIdx += 1;
            continue;
          }

          if (isValidNameToken(cur) && !FUNCTION_STOPWORDS.has(cur.lower) && !HONORIFIC_GROUPS.has(cur.lower)) {
            displayParts.push(cur.base);
            nameWords.push(cur.lower);
            endIdx += 1;
            if (cur.isPossessive) break;
            continue;
          }

          break;
        }
      }

      const lastWord = nameWords[nameWords.length - 1]!;

      if (nameWords.length >= 2) {
        // Multi-word capitalized name (e.g. "Clara Vance", "Julian H. Novak")
        if (!NON_PERSON_SUFFIXES.has(lastWord)) {
          const surface = displayParts.join(' ');
          const lastTok = tokens[endIdx - 1]!;
          registerMention(
            buildParsedMention(surface, tok.start, lastTok.end, lastTok.isPossessive, tok.insideQuotes, null, null, nameWords, false),
          );
          i = endIdx;
          continue;
        }
        i = endIdx;
        continue;
      }

      // Single capitalized word
      const word = tok.lower;
      let isKnownWord = knownCandidateWords.has(word);
      if (!isKnownWord) {
        const equivalents = getDiminutiveEquivalents(word);
        if (equivalents) {
          for (const eq of equivalents) {
            if (knownCandidateWords.has(eq)) {
              isKnownWord = true;
              break;
            }
          }
        }
      }
      const hasSpeechVerb =
        isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE) || isPrevTokenSpeechVerb(tokens, i);
      const isCommonLowercase = seenLowercase.has(word) && !isKnownWord && !hasSpeechVerb;

      if (!isCommonLowercase && !NON_PERSON_SUFFIXES.has(word)) {
        const nextTok = endIdx < tokens.length ? tokens[endIdx] : undefined;
        const isVocativeInQuotes =
          tok.insideQuotes &&
          nextTok !== undefined &&
          !nextTok.isWord &&
          (nextTok.raw === ',' || nextTok.raw === '!');
        const hasSignalVerb =
          hasSpeechVerb || isNextTokenVerb(tokens, endIdx, PERSON_SIGNAL_VERBS);

        if (!tok.sentenceStart || isKnownWord || hasSignalVerb || isVocativeInQuotes) {
          registerMention(
            buildParsedMention(tok.base, tok.start, tok.end, tok.isPossessive, tok.insideQuotes, null, null, [word], false),
          );
        }
      }

      i = endIdx;
      continue;
    }

    i += 1;
  }

  const clusterToIndex = new Map<CharacterCluster, number>();
  const clusterInfos: ClusterCausalInfo[] = clusters.map((c, idx) => {
    clusterToIndex.set(c, idx);
    return {
      id: c.promoted ? c.id : null,
      promotedAtOffset: c.promoted ? c.promotedAtOffset : Number.POSITIVE_INFINITY,
      snapshots: c.snapshots,
    };
  });

  function resolveClusterIndex(cluster: CharacterCluster): number {
    let cur = cluster;
    while (absorbedInto.has(cur)) {
      cur = absorbedInto.get(cur)!;
    }
    return clusterToIndex.get(cur) ?? -1;
  }

  const mentions: CharacterMentionRecord[] = [];
  for (const m of rawMentions) {
    const clusterIndex = resolveClusterIndex(m.cluster);
    if (clusterIndex >= 0) {
      mentions.push({
        start: m.start,
        end: m.end,
        surface: m.surface,
        isPossessive: m.isPossessive,
        insideQuotes: m.insideQuotes,
        clusterIndex,
      });
    }
  }

  const characters = clusters
    .filter((c) => c.promoted && c.id !== null)
    .sort((a, b) => {
      if (a.firstAppearanceOffset !== b.firstAppearanceOffset) {
        return a.firstAppearanceOffset - b.firstAppearanceOffset;
      }
      return (a.id ?? '').localeCompare(b.id ?? '');
    })
    .map(finalizeCluster);

  return {
    characters,
    mentions,
    clusters: clusterInfos,
  };
}
