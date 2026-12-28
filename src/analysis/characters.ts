// Offline, deterministic, single-pass character discovery engine.
// Pure erasable TypeScript (Node 22 native type-stripping compatible).
// Processes text strictly left-to-right so every prefix analysis is independent
// of later text (no-spoiler guarantee by construction).
import type { DiscoveredCharacter } from './types.ts';
import {
  areGivenNamesEquivalent,
  areTitleGroupsCompatible,
  canonicalizeTitle,
  FEMALE_GIVEN_NAMES,
  FUNCTION_STOPWORDS,
  GENERIC_ROLE_NOUNS,
  getDiminutiveEquivalents,
  GIVEN_NAME_COMPATIBLE_TITLES,
  getTitleGroup,
  HONORIFIC_GROUPS,
  inferGenderFromNameWords,
  MALE_GIVEN_NAMES,
  NAME_PARTICLES,
  NON_PERSON_SUFFIXES,
  NON_TERMINAL_ABBREVIATIONS,
  PERSON_SIGNAL_VERBS,
  ROLE_ADJECTIVES,
  SPATIAL_PREPOSITIONS,
  STOPWORDS,
  VOCATIVE_LEAD_INS,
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
  readonly hasSpeechVerb: boolean;
  readonly hasPersonSignalVerb: boolean;
  readonly isVocative: boolean;
  readonly precededBySpatialPrep: boolean;
}

interface CharacterCluster {
  id: string | null;
  promoted: boolean;
  promotedAtOffset: number;
  firstAppearanceOffset: number;
  lastAppearanceOffset: number;
  mentionCount: number;
  speechVerbCount: number;
  personSignalVerbCount: number;
  vocativeCount: number;
  spatialPrepCount: number;
  nonSpatialCount: number;
  hasKnownGivenName: boolean;
  hasFullName: boolean;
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
  readonly surfaceCounts: Map<string, { display: string; count: number; firstOrder: number; wordCount: number; hasTitle: boolean; hasFullName: boolean; isRolePhrase: boolean }>;
  surfaceOrderCounter: number;
}

const MIN_MENTIONS_FOR_PROMOTION = 2;
const CORROBORATED_SURFACE_MIN_COUNT = 2;

const EXTRA_VOCATIVE_LEAD_INS: ReadonlySet<string> = new Set([
  'aha', 'alas', 'darling', 'sweetheart', 'beloved', 'precious',
  'damn', 'damned', 'cursed', 'blasted', 'wretched', 'miserable',
  'hey', 'hi', 'ahoy', 'good-bye', 'good-by', 'bravo', 'hurrah', 'hush', 'hark',
]);

// Epithet/age adjectives in VOCATIVE_LEAD_INS that can legitimately form part of a
// character's sobriquet or distinguish relatives (e.g. "Old Thomas", "Young Vance").
const EPITHET_ADJECTIVES: ReadonlySet<string> = new Set([
  'old', 'young', 'little', 'good', 'poor', 'fair', 'sweet',
]);

function isVocativeLeadIn(lower: string): boolean {
  return (VOCATIVE_LEAD_INS.has(lower) && !EPITHET_ADJECTIVES.has(lower)) || EXTRA_VOCATIVE_LEAD_INS.has(lower);
}

function isHyphenatedStopwordCompound(lower: string): boolean {
  const hyphenIdx = lower.indexOf('-');
  if (hyphenIdx <= 0) return false;
  const firstPart = lower.slice(0, hyphenIdx);
  return STOPWORDS.has(firstPart) || isVocativeLeadIn(firstPart);
}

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

const ROLE_COPULAR_AUX_VERBS: ReadonlySet<string> = new Set([
  'had', 'was', 'were', 'could', 'would', 'should', 'did',
]);

// Additional non-auxiliary, non-copular human action verbs used for causal character
// mention gating without re-adding generic auxiliary/copular verbs to PERSON_SIGNAL_VERBS.
const EXTRA_PERSON_ACTION_VERBS: ReadonlySet<string> = new Set([
  'came', 'went', 'read', 'wrote', 'promised', 'refused', 'decided',
  'guessed', 'supposed', 'imagined', 'realized', 'noticed', 'recognized',
  'understood', 'forgot', 'chatted', 'chuckled', 'giggled', 'blinked',
  'shivered', 'trembled', 'strolled',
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

const CONTRACTION_SUFFIX_RE = /['\u2019](?:ll|ve|re|t|m|d)$/i;

function isValidNameToken(token: Token): boolean {
  if (!token.isWord || token.isAllCaps) return false;
  if (CONTRACTION_SUFFIX_RE.test(token.base)) return false;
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
  hasSpeechVerb = false,
  hasPersonSignalVerb = false,
  isVocative = false,
  precededBySpatialPrep = false,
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
      const candidateGiven = nameWords[0]!;
      surname = nameWords[nameWords.length - 1]!;
      // Under historical married-woman naming ("Mrs. Julian Mercer"), the husband's
      // male given name should not be stored as the wife's own given name.
      const isHusbandGivenConvention =
        titleGroup === 'female-married' &&
        MALE_GIVEN_NAMES.has(candidateGiven) &&
        !FEMALE_GIVEN_NAMES.has(candidateGiven);
      given = isHusbandGivenConvention ? null : candidateGiven;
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
    hasSpeechVerb,
    hasPersonSignalVerb,
    isVocative,
    precededBySpatialPrep,
  };
}

function isPrevTokenSpatialPrep(tokens: readonly Token[], index: number, isPossessive = false): boolean {
  if (isPossessive || index <= 0) return false;
  const prev = tokens[index - 1]!;
  return prev.isWord && !prev.newlineBreakBefore && SPATIAL_PREPOSITIONS.has(prev.lower);
}

function isVocativeContext(tokens: readonly Token[], startIndex: number, endIndex: number): boolean {
  const startTok = tokens[startIndex];
  if (!startTok || !startTok.insideQuotes) return false;
  if (isVocativeLeadIn(startTok.lower) || STOPWORDS.has(startTok.lower)) return false;
  const nextTok = endIndex < tokens.length ? tokens[endIndex] : undefined;
  return nextTok !== undefined && !nextTok.isWord && (nextTok.raw === ',' || nextTok.raw === '!');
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

function isNextTokenPersonSignalVerb(tokens: readonly Token[], endIndex: number): boolean {
  if (endIndex >= tokens.length) return false;
  const next = tokens[endIndex]!;
  return next.isWord && (PERSON_SIGNAL_VERBS.has(next.lower) || EXTRA_PERSON_ACTION_VERBS.has(next.lower));
}

function isNextTokenRoleVerb(tokens: readonly Token[], endIndex: number): boolean {
  if (endIndex >= tokens.length) return false;
  const next = tokens[endIndex]!;
  return (
    next.isWord &&
    (PERSON_SIGNAL_VERBS.has(next.lower) ||
      EXTRA_PERSON_ACTION_VERBS.has(next.lower) ||
      ROLE_COPULAR_AUX_VERBS.has(next.lower))
  );
}

const DISTINCT_SURNAME_TITLES: ReadonlySet<string> = new Set([
  'sir', 'lord', 'lady', 'duke', 'duchess', 'count', 'countess', 'baron', 'baroness',
  'earl', 'viscount', 'marquis', 'marquess', 'marchioness', 'archduke',
  'king', 'queen', 'prince', 'princess', 'squire',
  'captain', 'colonel', 'major', 'general', 'lieutenant', 'sergeant', 'corporal',
  'admiral', 'commander', 'brigadier', 'inspector', 'detective',
  'saint',
]);

const NOBLE_OR_KNIGHT_TITLES: ReadonlySet<string> = new Set([
  'sir', 'lord', 'lady', 'duke', 'duchess', 'count', 'countess', 'baron', 'baroness',
  'earl', 'viscount', 'marquis', 'marquess', 'marchioness', 'archduke',
  'king', 'queen', 'prince', 'princess',
]);

const COMMONER_TITLES: ReadonlySet<string> = new Set(['mr', 'mrs', 'miss', 'ms']);

const MARRIED_FEMALE_TITLES: ReadonlySet<string> = new Set([
  'mrs', 'madam', 'madame', 'signora', 'frau', 'dona', 'mistress', 'lady', 'widow',
]);

const PROFESSIONAL_NEUTRAL_TITLES: ReadonlySet<string> = new Set([
  'doctor', 'professor', 'reverend', 'judge', 'magistrate',
  'bishop', 'archbishop', 'archdeacon', 'deacon', 'canon', 'dean', 'vicar', 'parson',
  'rector', 'curate', 'pastor', 'abbot', 'cardinal', 'pope',
]);

function hasTitleConflict(
  titlesA: ReadonlySet<string>,
  titlesB: ReadonlySet<string>,
  sharedGiven: boolean,
  sharedSurname: boolean,
): boolean {
  if (titlesA.size === 0 || titlesB.size === 0) return false;
  for (const t of titlesA) {
    if (titlesB.has(t)) return false;
  }

  // Never merge a noble/knight title (e.g. "Sir Alden") with a commoner title ("Mr. Alden Mercer")
  // unless they also share a surname.
  const aHasNoble = Array.from(titlesA).some((t) => NOBLE_OR_KNIGHT_TITLES.has(t));
  const bHasNoble = Array.from(titlesB).some((t) => NOBLE_OR_KNIGHT_TITLES.has(t));
  const aHasCommoner = Array.from(titlesA).some((t) => COMMONER_TITLES.has(t));
  const bHasCommoner = Array.from(titlesB).some((t) => COMMONER_TITLES.has(t));
  if (((aHasNoble && bHasCommoner) || (bHasNoble && aHasCommoner)) && !sharedSurname) {
    return true;
  }

  // Prevent married-female titles ("Mrs. Vance") from merging with neutral professional/clerical
  // titles ("Dr. Vance", "Professor Vance", "Vicar Vance") on surname alone without a shared given name.
  const aHasMarriedFemale = Array.from(titlesA).some((t) => MARRIED_FEMALE_TITLES.has(t));
  const bHasMarriedFemale = Array.from(titlesB).some((t) => MARRIED_FEMALE_TITLES.has(t));
  const aHasProfNeutral = Array.from(titlesA).some((t) => PROFESSIONAL_NEUTRAL_TITLES.has(t));
  const bHasProfNeutral = Array.from(titlesB).some((t) => PROFESSIONAL_NEUTRAL_TITLES.has(t));
  if (((aHasMarriedFemale && bHasProfNeutral) || (bHasMarriedFemale && aHasProfNeutral)) && !sharedGiven) {
    return true;
  }

  const involvesDistinctTitle =
    Array.from(titlesA).some((t) => DISTINCT_SURNAME_TITLES.has(t)) ||
    Array.from(titlesB).some((t) => DISTINCT_SURNAME_TITLES.has(t));
  if (involvesDistinctTitle && !sharedGiven) {
    return true;
  }

  return false;
}

function isClusterCompatibleWithMention(
  cluster: CharacterCluster,
  mention: ParsedMention,
): boolean {
  if (!areTitleGroupsCompatible(cluster.titleGroup, mention.titleGroup)) {
    return false;
  }

  // Never merge "St./Saint X" with a non-saint character cluster (e.g. "St. Jude" vs "Mr. Jude Novak")
  const clusterIsSaint = cluster.titles.has('saint');
  const mentionIsSaint = mention.title === 'saint';
  if (clusterIsSaint !== mentionIsSaint) {
    return false;
  }

  // Prevent distinct honorific/military/noble/professional titles from merging on surname alone
  // without a shared given name (e.g. "Mr. Novak" vs "Captain Novak", "Mrs. Vance" vs "Dr. Vance",
  // "Sir Alden" vs "Mr. Alden Mercer").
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
  const sharedSurname =
    mention.surname !== null &&
    (cluster.surnames.has(mention.surname) || cluster.singleWords.has(mention.surname));

  if (!mention.isRolePhrase && mention.title !== null && cluster.titles.size > 0) {
    if (hasTitleConflict(cluster.titles, new Set([mention.title]), sharedGiven, sharedSurname)) {
      return false;
    }
  }

  // Prevent a surname-only "Mrs. X" from merging into an already-promoted untitled cluster
  // that was introduced by bare first name alone (e.g., "Clara" + "Clara Vance" vs "Mrs. Vance").
  if (
    cluster.promoted &&
    cluster.titleGroup === null &&
    cluster.titles.size === 0 &&
    cluster.givens.size > 0 &&
    mention.given === null &&
    !(cluster.surfaceCounts.values().next().value?.hasFullName) &&
    mention.title === 'mrs'
  ) {
    return false;
  }

  // Enforce causal gender compatibility when:
  // 1. An untitled or neutral-titled cluster with an explicit given name meets an incoming opposite-gender title, OR
  // 2. A gendered-title cluster ("Mr. X", "Mrs. X", "Miss X", "Lady X", "Ms. X") meets an incoming
  //    non-gendered-title full name with an opposite-gender given name (e.g. "Miss Vance" vs "Freddy Vance"), OR
  // 3. Two explicit given names have opposite known genders.
  const hasGenderedTitle = (group: TitleGroup | null): boolean =>
    group === 'male' ||
    group === 'female-married' ||
    group === 'female-unmarried' ||
    group === 'female-any';
  const shouldCheckGender =
    (!hasGenderedTitle(cluster.titleGroup) && cluster.givens.size > 0 && hasGenderedTitle(mention.titleGroup)) ||
    (hasGenderedTitle(cluster.titleGroup) && !hasGenderedTitle(mention.titleGroup) && mention.given !== null) ||
    (cluster.givens.size > 0 && mention.given !== null);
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

function areClustersCompatible(a: CharacterCluster, b: CharacterCluster): boolean {
  if (!areTitleGroupsCompatible(a.titleGroup, b.titleGroup)) {
    return false;
  }

  if (a.titles.has('saint') !== b.titles.has('saint')) {
    return false;
  }

  const genderA = getEffectiveClusterGender(a);
  const genderB = getEffectiveClusterGender(b);
  if (genderA !== 'unknown' && genderB !== 'unknown' && genderA !== genderB) {
    return false;
  }

  let sharedGiven = false;
  if (a.givens.size > 0 && b.givens.size > 0) {
    for (const ga of a.givens) {
      for (const gb of b.givens) {
        if (areGivenNamesEquivalent(ga, gb)) {
          sharedGiven = true;
          break;
        }
      }
      if (sharedGiven) break;
    }
    if (!sharedGiven) return false;
  }

  let sharedSurname = false;
  if (a.surnames.size > 0 && b.surnames.size > 0) {
    for (const sa of a.surnames) {
      if (b.surnames.has(sa)) {
        sharedSurname = true;
        break;
      }
    }
    if (!sharedSurname) return false;
  }

  if (hasTitleConflict(a.titles, b.titles, sharedGiven, sharedSurname)) {
    return false;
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

function compareSurfaceEntriesByFrequency(
  a: { display: string; count: number; firstOrder: number; wordCount: number; hasTitle: boolean; hasFullName: boolean; isRolePhrase: boolean },
  b: { display: string; count: number; firstOrder: number; wordCount: number; hasTitle: boolean; hasFullName: boolean; isRolePhrase: boolean },
): number {
  if (a.count !== b.count) return b.count - a.count;
  if (a.hasFullName !== b.hasFullName) return a.hasFullName ? -1 : 1;
  if (a.hasTitle !== b.hasTitle) return a.hasTitle ? -1 : 1;
  if (a.wordCount !== b.wordCount) return b.wordCount - a.wordCount;
  if (a.display.length !== b.display.length) return b.display.length - a.display.length;
  return a.firstOrder - b.firstOrder;
}

function chooseClusterMainName(cluster: CharacterCluster): string {
  type SurfaceEntry = {
    display: string;
    count: number;
    firstOrder: number;
    wordCount: number;
    hasTitle: boolean;
    hasFullName: boolean;
    isRolePhrase: boolean;
  };
  let freqBest: SurfaceEntry | null = null;
  for (const entry of cluster.surfaceCounts.values()) {
    if (freqBest === null || compareSurfaceEntriesByFrequency(entry, freqBest) < 0) {
      freqBest = entry;
    }
  }
  if (!freqBest) return '';

  // Upgrade ambiguous bare surnames, generic role phrases, or bare single-word surfaces
  // when a corroborated untitled full name with a known given name (e.g. "Clara Vance",
  // "Julian Novak") is established in the text read so far.
  const freqLower = freqBest.display.toLowerCase();
  const isBareSurname =
    freqBest.wordCount === 1 &&
    !freqBest.hasTitle &&
    !freqBest.hasFullName &&
    !freqBest.isRolePhrase &&
    cluster.surnames.has(freqLower) &&
    !cluster.givens.has(freqLower);
  const canUpgradeToFullName =
    isBareSurname ||
    freqBest.isRolePhrase ||
    (freqBest.wordCount === 1 && !freqBest.hasTitle && !freqBest.hasFullName);

  if (!canUpgradeToFullName) {
    return freqBest.display;
  }

  let corroboratedBest: SurfaceEntry | null = null;
  let corroboratedTier = 0;
  for (const entry of cluster.surfaceCounts.values()) {
    if (entry.count < CORROBORATED_SURFACE_MIN_COUNT) continue;
    let tier = 0;
    if (entry.hasFullName && !entry.hasTitle && entry.wordCount === 2) {
      const entryWords = entry.display.toLowerCase().split(' ');
      const firstWord = entryWords[0] ?? '';
      const secondWord = entryWords[1] ?? '';
      if (isVocativeLeadIn(firstWord) || STOPWORDS.has(firstWord)) continue;
      const knownGiven = isKnownGivenWord(firstWord);
      if (!isBareSurname && !freqBest.isRolePhrase) {
        if (firstWord !== freqLower) continue;
        if (entry.count < 4 || entry.count * 8 < freqBest.count || !knownGiven) continue;
      } else if (isBareSurname) {
        if (secondWord !== freqLower) continue;
        if (cluster.givens.size > 1) continue;
        if (entry.count < 5) continue;
      } else {
        if (!knownGiven && entry.count < 3) continue;
      }
      tier = 2;
    } else if (
      freqBest.isRolePhrase &&
      entry.hasTitle &&
      !entry.hasFullName &&
      entry.count * 5 >= freqBest.count
    ) {
      tier = 1;
    }
    if (tier === 0) continue;
    if (
      corroboratedBest === null ||
      tier > corroboratedTier ||
      (tier === corroboratedTier && compareSurfaceEntriesByFrequency(entry, corroboratedBest) < 0)
    ) {
      corroboratedBest = entry;
      corroboratedTier = tier;
    }
  }

  return corroboratedBest ? corroboratedBest.display : freqBest.display;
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

function isKnownGivenWord(word: string | null): boolean {
  if (word === null) return false;
  return MALE_GIVEN_NAMES.has(word) || FEMALE_GIVEN_NAMES.has(word);
}

function shouldPromoteCluster(cluster: CharacterCluster): boolean {
  if (cluster.promoted) return false;

  const hasRolePhrase = cluster.rolePhrases.size > 0;

  // Causal 1-mention speaking-character promotion: promote a full name (given + surname)
  // immediately when directly supported by an adjacent speech verb, avoiding premature
  // promotion of partial names or generic/occupational role phrases that can split or steal turns.
  if (cluster.mentionCount === 1) {
    return cluster.speechVerbCount >= 1 && cluster.hasFullName;
  }

  if (cluster.mentionCount < MIN_MENTIONS_FOR_PROMOTION) {
    return false;
  }

  // Clusters with explicit person structure (title, full name, known given name, or role phrase)
  // promote normally at MIN_MENTIONS_FOR_PROMOTION.
  if (cluster.titles.size > 0 || cluster.hasFullName || cluster.hasKnownGivenName || hasRolePhrase) {
    return true;
  }

  // For untitled single-word clusters with an unknown given name (the main source of bare-word
  // place/institution noise), require causal speech, strong person-signal-verb, or valid vocative
  // evidence (with a passing spatial ratio), or strong repeated strictly non-spatial evidence
  // rather than promoting on two bare non-spatial mentions.
  if (cluster.speechVerbCount >= 1) {
    return true;
  }
  const spatialRatioOk =
    cluster.spatialPrepCount >= 2
      ? cluster.spatialPrepCount * 2 < cluster.nonSpatialCount
      : cluster.spatialPrepCount <= cluster.nonSpatialCount;
  const hasGenderedPronoun =
    cluster.spatialPrepCount === 0 && cluster.malePronounVotes + cluster.femalePronounVotes >= 2;
  if ((cluster.personSignalVerbCount >= 1 || cluster.vocativeCount >= 1 || hasGenderedPronoun) && spatialRatioOk) {
    return true;
  }
  return cluster.nonSpatialCount >= 5 && cluster.spatialPrepCount === 0;
}

function addMentionToCluster(cluster: CharacterCluster, mention: ParsedMention): void {
  cluster.mentionCount += 1;
  if (mention.hasSpeechVerb) cluster.speechVerbCount += 1;
  if (mention.hasPersonSignalVerb) cluster.personSignalVerbCount += 1;
  if (mention.isVocative) cluster.vocativeCount += 1;
  if (mention.precededBySpatialPrep) {
    cluster.spatialPrepCount += 1;
  } else {
    cluster.nonSpatialCount += 1;
  }
  if (isKnownGivenWord(mention.given) || (mention.title === null && isKnownGivenWord(mention.singleWord))) {
    cluster.hasKnownGivenName = true;
  }
  const mentionHasFullName =
    (mention.given !== null && mention.surname !== null) ||
    (mention.titleGroup === 'female-married' && mention.nameWords.length >= 2 && mention.surname !== null);
  if (mentionHasFullName) {
    cluster.hasFullName = true;
  }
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
      hasFullName: mentionHasFullName,
      isRolePhrase: mention.isRolePhrase,
    });
  }

  recordClusterSnapshot(cluster, mention.start);
}

function absorbUnpromotedCluster(target: CharacterCluster, source: CharacterCluster): void {
  target.mentionCount += source.mentionCount;
  target.speechVerbCount += source.speechVerbCount;
  target.personSignalVerbCount += source.personSignalVerbCount;
  target.vocativeCount += source.vocativeCount;
  target.spatialPrepCount += source.spatialPrepCount;
  target.nonSpatialCount += source.nonSpatialCount;
  if (source.hasKnownGivenName) target.hasKnownGivenName = true;
  if (source.hasFullName) target.hasFullName = true;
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
      const exactRoleMatches = clusters.filter(
        (c) =>
          c.rolePhrases.has(mention.normalizedKey) &&
          isClusterCompatibleWithMention(c, mention),
      );
      if (exactRoleMatches.length > 0) {
        matched = pickBestCluster(exactRoleMatches);
      } else {
        const titleRoleMatches = clusters.filter(
          (c) =>
            c.titles.has(mention.title!) &&
            isClusterCompatibleWithMention(c, mention),
        );
        if (titleRoleMatches.length === 1) {
          matched = titleRoleMatches[0]!;
        }
      }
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
        const givenPartialMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            (clusterHasGivenMatch(c, mention.given!) ||
              (clusterHasSingleWordMatch(c, mention.given!) && c.surnames.size === 0)),
        );
        const surnamePartialMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            (c.surnames.has(mention.surname!) ||
              (c.singleWords.has(mention.surname!) && c.givens.size === 0)),
        );
        const primaryGivenPartialMatches = givenPartialMatches.filter(
          (c) =>
            c.givens.has(mention.given!) ||
            (c.singleWords.has(mention.given!) &&
              c.surnames.size === 0 &&
              chooseClusterMainName(c).toLowerCase() === mention.given!),
        );
        if (primaryGivenPartialMatches.length > 0) {
          matched = pickBestCluster(primaryGivenPartialMatches);
        } else if (surnamePartialMatches.length === 1) {
          matched = surnamePartialMatches[0]!;
        } else if (surnamePartialMatches.length === 0 && givenPartialMatches.length > 0) {
          matched = pickBestCluster(givenPartialMatches);
        }

        const absorbCandidates = Array.from(
          new Set([
            ...givenPartialMatches,
            ...(surnamePartialMatches.length === 1 ? surnamePartialMatches : []),
          ]),
        );

        // If the matched cluster is unpromoted, also merge any other mutually compatible unpromoted partial matches
        // (e.g., 1 mention of "Clara" + 1 mention of "Miss Vance" when "Miss Clara Vance" arrives).
        // Never absorb into an already-promoted cluster to keep firstAppearanceOffset strictly immutable.
        if (matched !== null && !matched.promoted && absorbCandidates.length > 1) {
          for (const other of absorbCandidates) {
            if (
              other !== matched &&
              !other.promoted &&
              isClusterCompatibleWithMention(matched, mention) &&
              areClustersCompatible(matched, other)
            ) {
              absorbUnpromotedCluster(matched, other);
              absorbedInto.set(other, matched);
              const idx = clusters.indexOf(other);
              if (idx >= 0) clusters.splice(idx, 1);
            }
          }
        }
      }
    }

    // 4. Titled single name or married husband-name ("Miss Vance", "Mr. Novak", "Mrs. Julian Mercer")
    const titledLookupWord = mention.singleWord ?? (mention.given === null ? mention.surname : null);
    if (matched === null && mention.title !== null && titledLookupWord !== null && !mention.isRolePhrase) {
      const word = titledLookupWord;
      // 4a. Match by surname first (most common: "Mr. Novak", "Miss Vance", "Mrs. Julian Mercer")
      const surnameMatches = clusters.filter(
        (c) =>
          isClusterCompatibleWithMention(c, mention) &&
          (c.surnames.has(word) || (c.singleWords.has(word) && c.givens.size === 0 && c.titles.size > 0)),
      );
      if (surnameMatches.length === 1) {
        matched = surnameMatches[0]!;
      } else if (surnameMatches.length > 1) {
        const bareSurnameOwners = surnameMatches.filter((c) => c.singleWords.has(word));
        if (bareSurnameOwners.length === 1) {
          matched = bareSurnameOwners[0]!;
        } else {
          const mentionGender = inferGenderFromNameWords(mention.titleGroup, null, null, null);
          if (mentionGender !== 'unknown') {
            const genderConfirmed = surnameMatches.filter(
              (c) => getEffectiveClusterGender(c) === mentionGender,
            );
            const othersAreUnknownNoise = surnameMatches.every(
              (c) =>
                getEffectiveClusterGender(c) === mentionGender ||
                (!c.hasKnownGivenName && c.titles.size === 0),
            );
            if (genderConfirmed.length === 1 && othersAreUnknownNoise) {
              matched = genderConfirmed[0]!;
            }
          }
        }
      }

      // 4b. For titles that commonly precede given names ("Miss Clara", "Lady Mara", "Sir Alden")
      if (
        matched === null &&
        surnameMatches.length === 0 &&
        mention.singleWord !== null &&
        GIVEN_NAME_COMPATIBLE_TITLES.has(mention.title)
      ) {
        const givenMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            (clusterHasGivenMatch(c, word) || clusterHasSingleWordMatch(c, word)),
        );
        matched = pickBestCluster(givenMatches);
      }

      // 4c. Match untitled single-word surname cluster (e.g. "Novak" seen before "Mr. Novak")
      if (matched === null && surnameMatches.length === 0) {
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
      // 5a. Match by given name or diminutive first (prefer exact given-name matches over diminutives)
      const givenMatches = clusters.filter(
        (c) =>
          isClusterCompatibleWithMention(c, mention) &&
          (clusterHasGivenMatch(c, word) ||
            (clusterHasSingleWordMatch(c, word) &&
              (c.titles.size === 0 || Array.from(c.titles).some((t) => GIVEN_NAME_COMPATIBLE_TITLES.has(t))))),
      );
      const exactGivenMatches = givenMatches.filter(
        (c) => c.givens.has(word) || c.singleWords.has(word),
      );
      matched = pickBestCluster(exactGivenMatches.length > 0 ? exactGivenMatches : givenMatches);

      // 5b. Match by surname (e.g., "Novak" -> "Mr. Novak" / "Julian Novak")
      if (matched === null) {
        const surnameMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            (c.surnames.has(word) || c.singleWords.has(word)),
        );
        const nonFemaleTitled = surnameMatches.filter(
          (c) =>
            c.titleGroup !== 'female-married' &&
            c.titleGroup !== 'female-unmarried' &&
            c.titleGroup !== 'female-any',
        );
        matched = pickBestCluster(nonFemaleTitled.length > 0 ? nonFemaleTitled : surnameMatches);
      }
    }

    let targetCluster: CharacterCluster;
    if (matched !== null) {
      addMentionToCluster(matched, mention);
      if (shouldPromoteCluster(matched)) {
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
        speechVerbCount: 0,
        personSignalVerbCount: 0,
        vocativeCount: 0,
        spatialPrepCount: 0,
        nonSpatialCount: 0,
        hasKnownGivenName: false,
        hasFullName: false,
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
      if (shouldPromoteCluster(fresh)) {
        promotedCounter += 1;
        fresh.promoted = true;
        fresh.promotedAtOffset = mention.start;
        fresh.id = `char-${promotedCounter}`;
      }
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
          // "the Captain", "the Duchess", "the General", "the Night Watchman"
          const nextIsHonorificRole =
            HONORIFIC_GROUPS.has(next.lower) && GENERIC_ROLE_NOUNS.has(next.lower);
          if (isValidNameToken(next) && (nextIsHonorificRole || !STOPWORDS.has(next.lower))) {
            let endIdx = i + 2;
            const roleWords: string[] = [next.base];
            while (endIdx < tokens.length && roleWords.length < 2) {
              const cur = tokens[endIdx]!;
              if (
                cur.isWord &&
                !cur.newlineBreakBefore &&
                isValidNameToken(cur) &&
                (!STOPWORDS.has(cur.lower) ||
                  GENERIC_ROLE_NOUNS.has(cur.lower) ||
                  HONORIFIC_GROUPS.has(cur.lower))
              ) {
                roleWords.push(cur.base);
                endIdx += 1;
              } else {
                break;
              }
            }

            const lastLower = roleWords[roleWords.length - 1]!.toLowerCase();
            const isKnownRole = GENERIC_ROLE_NOUNS.has(lastLower);
            const hasSpeechVerb =
              isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE);
            const hasPersonSignalVerb = hasSpeechVerb || isNextTokenRoleVerb(tokens, endIdx);
            const surface = `the ${roleWords.join(' ')}`;
            const normKey = normalizeSurfaceKey(surface);
            const alreadyKnown = clusters.some((c) => c.normalizedKeys.has(normKey));

            if (!NON_PERSON_SUFFIXES.has(lastLower) && (isKnownRole || hasPersonSignalVerb || alreadyKnown)) {
              const canonTitle = HONORIFIC_GROUPS.has(lastLower) ? canonicalizeTitle(lastLower) : null;
              const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
              const lastTok = tokens[endIdx - 1]!;
              registerMention(
                buildParsedMention(
                  surface,
                  tok.start,
                  lastTok.end,
                  lastTok.isPossessive,
                  tok.insideQuotes,
                  canonTitle,
                  titleGroup,
                  [],
                  true,
                  hasSpeechVerb,
                  hasPersonSignalVerb,
                  false,
                  isPrevTokenSpatialPrep(tokens, i),
                ),
              );
              i = endIdx;
              continue;
            }
          }

          // "said the doctor", "the boy walked", "the old man said"
          if (!next.isCapitalized && !next.isAllCaps) {
            if (
              GENERIC_ROLE_NOUNS.has(next.lower) &&
              (isPrevTokenSpeechVerb(tokens, i) || isNextTokenRoleVerb(tokens, i + 2))
            ) {
              const hasSpeechVerb =
                isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, i + 2, SPEECH_VERBS_FOR_ROLE);
              const surface = `the ${next.base}`;
              const canonTitle = HONORIFIC_GROUPS.has(next.lower) ? canonicalizeTitle(next.lower) : null;
              const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
              registerMention(
                buildParsedMention(
                  surface,
                  tok.start,
                  next.end,
                  next.isPossessive,
                  tok.insideQuotes,
                  canonTitle,
                  titleGroup,
                  [],
                  true,
                  hasSpeechVerb,
                  true,
                  false,
                  isPrevTokenSpatialPrep(tokens, i),
                ),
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
                (isPrevTokenSpeechVerb(tokens, i) || isNextTokenRoleVerb(tokens, i + 3))
              ) {
                const hasSpeechVerb =
                  isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, i + 3, SPEECH_VERBS_FOR_ROLE);
                const surface = `the ${next.base} ${roleTok.base}`;
                registerMention(
                  buildParsedMention(
                    surface,
                    tok.start,
                    roleTok.end,
                    roleTok.isPossessive,
                    tok.insideQuotes,
                    null,
                    null,
                    [],
                    true,
                    hasSpeechVerb,
                    true,
                    false,
                    isPrevTokenSpatialPrep(tokens, i),
                  ),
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
        const nextIsHonorificRole =
          HONORIFIC_GROUPS.has(next.lower) && GENERIC_ROLE_NOUNS.has(next.lower);
        if (isValidNameToken(next) && (nextIsHonorificRole || !STOPWORDS.has(next.lower))) {
          let endIdx = i + 2;
          const roleWords: string[] = [next.base];
          while (endIdx < tokens.length && roleWords.length < 2) {
            const cur = tokens[endIdx]!;
            if (
              cur.isWord &&
              !cur.newlineBreakBefore &&
              isValidNameToken(cur) &&
              (!STOPWORDS.has(cur.lower) ||
                GENERIC_ROLE_NOUNS.has(cur.lower) ||
                HONORIFIC_GROUPS.has(cur.lower))
            ) {
              roleWords.push(cur.base);
              endIdx += 1;
            } else {
              break;
            }
          }
          const lastLower = roleWords[roleWords.length - 1]!.toLowerCase();
          const isKnownRole = GENERIC_ROLE_NOUNS.has(lastLower);
          const hasSpeechVerb = isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE);
          const hasPersonSignalVerb = hasSpeechVerb || isNextTokenRoleVerb(tokens, endIdx);
          const surface = `The ${roleWords.join(' ')}`;
          const normKey = normalizeSurfaceKey(surface);
          const alreadyKnown = clusters.some((c) => c.normalizedKeys.has(normKey));

          if (
            !NON_PERSON_SUFFIXES.has(lastLower) &&
            (alreadyKnown || (isKnownRole && hasPersonSignalVerb))
          ) {
            const canonTitle = HONORIFIC_GROUPS.has(lastLower) ? canonicalizeTitle(lastLower) : null;
            const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
            const lastTok = tokens[endIdx - 1]!;
            registerMention(
              buildParsedMention(
                surface,
                tok.start,
                lastTok.end,
                lastTok.isPossessive,
                tok.insideQuotes,
                canonTitle,
                titleGroup,
                [],
                true,
                hasSpeechVerb,
                hasPersonSignalVerb,
                false,
                false,
              ),
            );
            i = endIdx;
            continue;
          }
        } else if (!next.isCapitalized && !next.isAllCaps) {
          if (
            GENERIC_ROLE_NOUNS.has(next.lower) &&
            isNextTokenRoleVerb(tokens, i + 2)
          ) {
            const hasSpeechVerb = isNextTokenVerb(tokens, i + 2, SPEECH_VERBS_FOR_ROLE);
            const surface = `the ${next.base}`;
            const canonTitle = HONORIFIC_GROUPS.has(next.lower) ? canonicalizeTitle(next.lower) : null;
            const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
            registerMention(
              buildParsedMention(
                surface,
                tok.start,
                next.end,
                next.isPossessive,
                tok.insideQuotes,
                canonTitle,
                titleGroup,
                [],
                true,
                hasSpeechVerb,
                true,
                false,
                false,
              ),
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
              isNextTokenRoleVerb(tokens, i + 3)
            ) {
              const hasSpeechVerb = isNextTokenVerb(tokens, i + 3, SPEECH_VERBS_FOR_ROLE);
              const surface = `the ${next.base} ${roleTok.base}`;
              registerMention(
                buildParsedMention(
                  surface,
                  tok.start,
                  roleTok.end,
                  roleTok.isPossessive,
                  tok.insideQuotes,
                  null,
                  null,
                  [],
                  true,
                  hasSpeechVerb,
                  true,
                  false,
                  false,
                ),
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
          const hasSpeechVerb =
            isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE) || isPrevTokenSpeechVerb(tokens, i);
          const hasPersonSignalVerb =
            hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, endIdx);
          registerMention(
            buildParsedMention(
              surface,
              tok.start,
              lastTok.end,
              lastTok.isPossessive,
              tok.insideQuotes,
              canonTitle,
              titleGroup,
              nameWords,
              false,
              hasSpeechVerb,
              hasPersonSignalVerb,
              isVocativeContext(tokens, i, endIdx),
              isPrevTokenSpatialPrep(tokens, i, lastTok.isPossessive),
            ),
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
        // If a multi-word sequence starts with a vocative lead-in or hyphenated stopword
        // compound (e.g. "Dearest Clara", "Darling Julian", "Cold-hearted Clara"), do not
        // form a spurious multi-word full name.
        if (isVocativeLeadIn(nameWords[0]!) || isHyphenatedStopwordCompound(nameWords[0]!)) {
          const isInClauseVocative =
            endIdx + 1 < tokens.length &&
            !tokens[endIdx]!.isWord &&
            tokens[endIdx]!.raw === ',' &&
            tokens[endIdx + 1]!.isWord;
          if (nameWords.length >= 3 || (isKnownGivenWord(nameWords[1]!) && isInClauseVocative)) {
            i += 1;
          } else {
            i = endIdx;
          }
          continue;
        }
        // Multi-word capitalized name (e.g. "Clara Vance", "Julian H. Novak")
        if (!NON_PERSON_SUFFIXES.has(lastWord)) {
          const surface = displayParts.join(' ');
          const lastTok = tokens[endIdx - 1]!;
          const hasSpeechVerb =
            isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE) || isPrevTokenSpeechVerb(tokens, i);
          const hasPersonSignalVerb =
            hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, endIdx);
          registerMention(
            buildParsedMention(
              surface,
              tok.start,
              lastTok.end,
              lastTok.isPossessive,
              tok.insideQuotes,
              null,
              null,
              nameWords,
              false,
              hasSpeechVerb,
              hasPersonSignalVerb,
              isVocativeContext(tokens, i, endIdx),
              isPrevTokenSpatialPrep(tokens, i, lastTok.isPossessive),
            ),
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
        const isVocativeInQuotes = isVocativeContext(tokens, i, endIdx);
        const hasSignalVerb =
          hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, endIdx);
        const hasSentenceStartSubjectVerb =
          hasSignalVerb || isNextTokenVerb(tokens, endIdx, ROLE_COPULAR_AUX_VERBS);

        if (
          !tok.sentenceStart ||
          isKnownWord ||
          isKnownGivenWord(word) ||
          hasSentenceStartSubjectVerb ||
          isVocativeInQuotes
        ) {
          registerMention(
            buildParsedMention(
              tok.base,
              tok.start,
              tok.end,
              tok.isPossessive,
              tok.insideQuotes,
              null,
              null,
              [word],
              false,
              hasSpeechVerb,
              hasSignalVerb,
              isVocativeInQuotes,
              isPrevTokenSpatialPrep(tokens, i, tok.isPossessive),
            ),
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
