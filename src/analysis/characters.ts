// Offline, deterministic, single-pass character discovery engine.
// Pure erasable TypeScript (Node 22 native type-stripping compatible).
// Processes text strictly left-to-right so every prefix analysis is independent
// of later text (no-spoiler guarantee by construction).
import type { DiscoveredCharacter } from './types.ts';
import {
  AMBIGUOUS_GIVEN_NAMES,
  areGivenNamesEquivalent,
  areTitleGroupsCompatible,
  canonicalizeTitle,
  FEMALE_GIVEN_NAMES,
  FUNCTION_STOPWORDS,
  GENERIC_DEMOGRAPHIC_NOUNS,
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
  POST_NOMINAL_FEMALE_HONORIFICS,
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
  readonly isDemographicRole: boolean;
}

export interface ClusterCausalInfo {
  readonly id: string | null;
  readonly promotedAtOffset: number;
  readonly snapshots: readonly ClusterSnapshot[];
  readonly isDemographicRole: boolean;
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
  readonly paragraphBreakBefore: boolean;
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
  readonly husbandGiven: string | null;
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
  readonly husbandGivens: Set<string>;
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

// Strict dialogue-only speech verbs used when discovering an open-vocabulary lowercase
// "the <noun>" speaker (excludes verbs like "continued" or "returned" that commonly take
// non-human subjects such as "the rain continued" or "the weather returned").
const STRICT_SPEECH_VERBS_FOR_OPEN_ROLE: ReadonlySet<string> = new Set([
  'said', 'says', 'asked', 'asks', 'replied', 'replies', 'answered', 'answers',
  'cried', 'cries', 'exclaimed', 'whispered', 'murmured', 'muttered', 'shouted',
  'interrupted', 'observed', 'remarked', 'declared', 'explained', 'insisted',
  'protested', 'demanded', 'inquired', 'enquired', 'responded', 'retorted',
  'snapped', 'spoke',
]);

// Common non-person, collective, demographic, epithet, and anaphoric nouns excluded from
// open-vocabulary lowercase "the <noun>" speech-verb role discovery.
const NON_ROLE_SPEAKER_NOUNS: ReadonlySet<string> = new Set([
  'latter', 'former', 'other', 'others', 'same', 'rest', 'whole', 'first', 'second', 'third',
  'elder', 'younger', 'senior', 'junior',
  'lad', 'lass', 'chap', 'bloke', 'kid', 'babe', 'infant', 'youth',
  'whelp', 'rascal', 'scoundrel', 'villain', 'rogue', 'wretch', 'fool', 'brute', 'beast',
  'creature', 'devil', 'fiend', 'monster',
  'voice', 'voices', 'crowd', 'company', 'party', 'group', 'world', 'people', 'public',
  'letter', 'note', 'paper', 'book', 'clock', 'bell', 'wind', 'door', 'room', 'house',
  'weather', 'time', 'day', 'night', 'year', 'morning', 'evening', 'sun', 'moon',
  'rain', 'snow', 'water', 'fire', 'earth', 'sky', 'air', 'sea', 'ground', 'floor',
  'wall', 'window', 'table', 'chair', 'bed', 'road', 'street', 'way', 'end', 'side',
  'part', 'place', 'thing', 'matter', 'fact', 'case', 'point', 'question', 'answer',
  'word', 'words', 'story', 'tale', 'song', 'sound', 'noise', 'silence', 'light',
  'dark', 'shadow', 'truth', 'law', 'news', 'message', 'report', 'rumor', 'rumour',
  'sign', 'signal', 'name', 'title', 'police',
]);

const INVERTED_ROLE_FOLLOW_WORDS: ReadonlySet<string> = new Set([
  'who', 'as', 'with', 'in', 'to', 'at', 'from', 'and', 'but', 'after', 'before',
]);

function isOpenRoleSpeechHead(
  tokens: readonly Token[],
  theIndex: number,
  nounTok: Token,
  allowInverted: boolean,
): boolean {
  if (
    nounTok.isCapitalized ||
    nounTok.isAllCaps ||
    nounTok.isPossessive ||
    nounTok.insideQuotes ||
    nounTok.lower.length < 3
  ) {
    return false;
  }
  const w = nounTok.lower;
  if (
    STOPWORDS.has(w) ||
    FUNCTION_STOPWORDS.has(w) ||
    ROLE_ADJECTIVES.has(w) ||
    NON_PERSON_SUFFIXES.has(w) ||
    COLLECTIVE_GROUP_NOUNS.has(w) ||
    NON_ROLE_SPEAKER_NOUNS.has(w) ||
    w.endsWith('ly') ||
    w.endsWith('ing') ||
    w.endsWith('ed') ||
    (w.endsWith('s') && !w.endsWith('ss'))
  ) {
    return false;
  }

  // Direct subject: "the <noun> said" / "The <noun> replied"
  if (isNextTokenVerb(tokens, theIndex + 2, STRICT_SPEECH_VERBS_FOR_OPEN_ROLE)) {
    return true;
  }

  // Inverted dialogue tag: '"..." said the <noun>,' / '"..." cried the <noun>.'
  if (allowInverted && isPrevTokenSpeechVerb(tokens, theIndex)) {
    const afterTok = theIndex + 2 < tokens.length ? tokens[theIndex + 2] : undefined;
    if (afterTok === undefined) return true;
    if (!afterTok.isWord) {
      return (
        afterTok.raw === ',' ||
        afterTok.raw === '.' ||
        afterTok.raw === ';' ||
        afterTok.raw === '!' ||
        afterTok.raw === '?' ||
        afterTok.raw === '\u2014' ||
        afterTok.raw === '\u2013' ||
        afterTok.raw === '-' ||
        isQuoteChar(afterTok.raw)
      );
    }
    return INVERTED_ROLE_FOLLOW_WORDS.has(afterTok.lower);
  }

  return false;
}

const PLACE_PRONE_TITLES: ReadonlySet<string> = new Set([
  'king', 'queen', 'prince', 'princess', 'duke', 'duchess', 'lord', 'lady',
  'saint', 'st', 'count', 'baron', 'earl',
]);

// Peerage and noble titles that commonly take "<Title> of <Name>" (e.g. "Duchess of Norfolk",
// "Earl of Kent", "Duke of York").
const PEERAGE_OF_TITLES: ReadonlySet<string> = new Set([
  'king', 'queen', 'prince', 'princess', 'duke', 'duchess', 'earl', 'count', 'countess',
  'marquis', 'marquess', 'marchioness', 'viscount', 'baron', 'baroness', 'knave',
  'bishop', 'archbishop',
]);

// Ultra-generic age, gender, kinship, and anonymous nouns that often refer to different people
// across a novel and must stay gated behind repeated mentions (>= 2) rather than 1-mention
// speech-verb promotion or non-verb accumulation.
const ULTRA_GENERIC_ROLE_NOUNS: ReadonlySet<string> = new Set([
  'boy', 'girl', 'man', 'woman', 'child', 'baby', 'youth', 'gentleman', 'fellow', 'lady',
  'father', 'mother', 'brother', 'sister', 'uncle', 'aunt', 'cousin', 'grandfather',
  'grandmother', 'husband', 'wife', 'son', 'daughter', 'nephew', 'niece',
  'stranger', 'visitor', 'guest', 'traveller', 'traveler', 'passenger', 'widow', 'orphan',
  'student', 'witness', 'prisoner', 'master', 'mistress', 'host', 'hostess',
]);

function isKnownRoleNoun(lower: string): boolean {
  if (GENERIC_ROLE_NOUNS.has(lower)) return true;
  const hyphenIdx = lower.lastIndexOf('-');
  if (hyphenIdx > 0 && hyphenIdx < lower.length - 1) {
    return GENERIC_ROLE_NOUNS.has(lower.slice(hyphenIdx + 1));
  }
  return false;
}

function isSpecificOccupationalRole(rolePhrase: string): boolean {
  if (!rolePhrase.startsWith('the ')) return false;
  const rest = rolePhrase.slice(4);
  if (rest.includes(' ')) return false;
  if (!isKnownRoleNoun(rest)) return false;
  if (ULTRA_GENERIC_ROLE_NOUNS.has(rest) || HONORIFIC_GROUPS.has(rest)) return false;
  return true;
}

// Generic geographic, street, and building head words that signal a following capitalized
// phrase is a place or institution rather than a person (e.g. "Hotel Grand", "Boulevard North",
// "Lake Como", "Mount Blanc", "Rue Royale", "Villa Rosa").
const NON_PERSON_PREFIXES: ReadonlySet<string> = new Set([
  'hotel', 'boulevard', 'avenue', 'street', 'road', 'rue', 'piazza', 'plaza', 'quai', 'quay',
  'parc', 'park', 'cafe', 'mount', 'lake', 'river', 'fort', 'camp', 'port', 'cape',
  'villa', 'palace', 'castle', 'abbey', 'cathedral', 'chapel', 'temple',
  'university', 'college', 'hospital', 'museum', 'theatre', 'theater', 'library', 'station',
  'island', 'bay', 'gulf', 'valley', 'club', 'inn', 'tavern',
]);

// Plural collective nationality/group nouns ("Englishmen", "Americans", "Hindus", "Servants")
// refer to groups of people rather than individual characters.
const COLLECTIVE_GROUP_NOUNS: ReadonlySet<string> = new Set([
  'americans', 'africans', 'asians', 'australians', 'austrians', 'belgians', 'britons',
  'canadians', 'christians', 'dutchmen', 'egyptians', 'englishmen', 'englishwomen',
  'europeans', 'frenchmen', 'frenchwomen', 'germans', 'greeks', 'hindus', 'indians',
  'irishmen', 'italians', 'jews', 'mexicans', 'mohammedans', 'moslems', 'muslims',
  'natives', 'negroes', 'norwegians', 'persians', 'poles', 'romans', 'russians',
  'scots', 'scotsmen', 'servants', 'spaniards', 'swedes', 'turks', 'welshmen',
]);

// Collective plural honorifics ("Mesdames X", "Mesdemoiselles X", "Messieurs X", "Messrs X", "Misses X")
// refer to multiple people rather than an individual character.
const PLURAL_HONORIFIC_PREFIXES: ReadonlySet<string> = new Set([
  'mesdames', 'mesdemoiselles', 'messieurs', 'messrs', 'misses',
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
  'sent', 'brought', 'paid', 'drank', 'ate', 'slept', 'woke',
  'sang', 'danced', 'helped', 'offered', 'accepted', 'received',
]);

const WORD_CHAR_RE = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]/;
const UPPER_START_RE = /^[A-Z\u00C0-\u00D6\u00D8-\u00DE]/;
const HAS_LOWER_RE = /[a-z\u00DF-\u00F6\u00F8-\u00FF]/;
const VALID_NAME_WORD_RE =
  /^(?:(?:Mc|Mac|Fitz|De|La|Le)[A-Z\u00C0-\u00D6\u00D8-\u00DE][a-z\u00DF-\u00F6\u00F8-\u00FF]+(?:[-'\u2019][A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]+)*|[A-Z\u00C0-\u00D6\u00D8-\u00DE](?:[a-z\u00DF-\u00F6\u00F8-\u00FF]+(?:[-'\u2019][A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]+)*|['\u2019][A-Z\u00C0-\u00D6\u00D8-\u00DE][a-z\u00DF-\u00F6\u00F8-\u00FF]+(?:[-'\u2019][A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]+)*))$/;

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
        paragraphBreakBefore: newlineCountSinceLastToken >= 2,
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
        paragraphBreakBefore: newlineCountSinceLastToken >= 2,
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
      paragraphBreakBefore: newlineCountSinceLastToken >= 2,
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

/**
 * Counts 1 or 2 consecutive lowercase surname particles (e.g. "de", "van der", "de la")
 * immediately followed by a valid capitalized name token without newline breaks.
 */
function countFollowingNameParticles(tokens: readonly Token[], startIdx: number): number {
  let count = 0;
  while (count < 2 && startIdx + count < tokens.length) {
    const tok = tokens[startIdx + count]!;
    if (!tok.isWord || tok.paragraphBreakBefore || tok.isCapitalized || !NAME_PARTICLES.has(tok.lower)) {
      break;
    }
    count += 1;
  }
  if (count === 0) return 0;
  const after = tokens[startIdx + count];
  if (after && !after.paragraphBreakBefore && isValidNameToken(after)) {
    return count;
  }
  return 0;
}

function isCompoundSaintSurnamePrefix(tokens: readonly Token[], idx: number): boolean {
  const cur = tokens[idx];
  const next = tokens[idx + 1];
  if (!cur || !next) return false;
  return (
    cur.isWord &&
    !cur.paragraphBreakBefore &&
    cur.isCapitalized &&
    cur.lower === 'st' &&
    next.isWord &&
    !next.paragraphBreakBefore &&
    isValidNameToken(next) &&
    !FUNCTION_STOPWORDS.has(next.lower) &&
    !HONORIFIC_GROUPS.has(next.lower)
  );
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
  let husbandGiven: string | null = null;
  let surname: string | null = null;
  let singleWord: string | null = null;

  if (!isRolePhrase) {
    if (nameWords.length === 1) {
      singleWord = nameWords[0]!;
      if (title !== null && !GIVEN_NAME_COMPATIBLE_TITLES.has(title)) {
        surname = singleWord;
      }
    } else if (
      title === null &&
      nameWords.length >= 2 &&
      POST_NOMINAL_FEMALE_HONORIFICS.has(nameWords[nameWords.length - 1]!)
    ) {
      title = nameWords[nameWords.length - 1]!;
      titleGroup = 'female-married';
      const baseWords = nameWords.slice(0, -1);
      if (baseWords.length === 1) {
        singleWord = baseWords[0]!;
        surname = baseWords[0]!;
      } else {
        given = baseWords[0]!;
        surname = baseWords[baseWords.length - 1]!;
      }
    } else if (nameWords.length >= 2) {
      const candidateGiven = nameWords[0]!;
      surname = nameWords[nameWords.length - 1]!;
      // Under historical married-woman naming ("Mrs. Julian Mercer"), the husband's
      // male given name should not be stored as the wife's own given name, but is
      // tracked separately so distinct wives ("Mrs. Julian Mercer" vs "Mrs. Arthur Mercer"
      // vs matriarch "Mrs. Mercer") are not conflated.
      const isHusbandGivenConvention =
        titleGroup === 'female-married' &&
        MALE_GIVEN_NAMES.has(candidateGiven) &&
        !FEMALE_GIVEN_NAMES.has(candidateGiven);
      given = isHusbandGivenConvention ? null : candidateGiven;
      husbandGiven = isHusbandGivenConvention ? candidateGiven : null;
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
    husbandGiven,
    surname,
    singleWord,
    nameWords,
    hasSpeechVerb,
    hasPersonSignalVerb,
    isVocative,
    precededBySpatialPrep,
  };
}

function isPrevTokenSpatialPrep(
  tokens: readonly Token[],
  index: number,
  isPossessive = false,
  allowInterveningThe = false,
): boolean {
  if (isPossessive || index <= 0) return false;
  const prev = tokens[index - 1]!;
  if (!prev.isWord || prev.newlineBreakBefore) return false;
  if (SPATIAL_PREPOSITIONS.has(prev.lower)) return true;
  if (allowInterveningThe && prev.lower === 'the' && index >= 2) {
    const beforeThe = tokens[index - 2]!;
    if (beforeThe.isWord && !beforeThe.newlineBreakBefore && SPATIAL_PREPOSITIONS.has(beforeThe.lower)) {
      return true;
    }
  }
  return false;
}

// Words that genuinely introduce a vocative address inside quotes without including
// spatial prepositions, articles, determiners, or coordinating conjunctions.
const VOCATIVE_PRECEDING_INTERJECTIONS: ReadonlySet<string> = new Set([
  'oh', 'ah', 'aha', 'alas', 'hey', 'hi', 'hello', 'hallo', 'hullo', 'ahoy',
  'goodbye', 'good-bye', 'good-by', 'farewell',
  'dear', 'dearest', 'darling', 'sweetheart', 'beloved', 'precious',
  'please', 'well', 'yes', 'no', 'nay', 'aye',
  'come', 'look', 'listen', 'wait', 'hark', 'hush',
  'pardon', 'excuse', 'thank', 'thanks', 'bravo', 'hurrah',
]);

function isVocativeBoundaryPunctuation(raw: string): boolean {
  return (
    isQuoteChar(raw) ||
    raw === "'" ||
    raw === '\u2018' ||
    raw === ',' ||
    raw === '.' ||
    raw === '!' ||
    raw === '?' ||
    raw === ';' ||
    raw === ':' ||
    raw === '\u2014' ||
    raw === '\u2013' ||
    raw === '-'
  );
}

function isStandaloneQuoteExclamation(
  tokens: readonly Token[],
  startIndex: number,
  endIndex: number,
): boolean {
  if (endIndex !== startIndex + 1 || startIndex <= 0 || endIndex + 1 >= tokens.length) {
    return false;
  }
  const prevTok = tokens[startIndex - 1]!;
  const punctTok = tokens[endIndex]!;
  const afterPunct = tokens[endIndex + 1]!;
  return (
    !prevTok.isWord &&
    isQuoteChar(prevTok.raw) &&
    !punctTok.isWord &&
    punctTok.raw === '!' &&
    !afterPunct.isWord &&
    isQuoteChar(afterPunct.raw)
  );
}

function isVocativeContext(
  tokens: readonly Token[],
  startIndex: number,
  endIndex: number,
  allowAmbiguousGiven = false,
): boolean {
  const startTok = tokens[startIndex];
  if (!startTok || !startTok.insideQuotes || startIndex <= 0) return false;
  const allowStopwordGiven =
    allowAmbiguousGiven &&
    AMBIGUOUS_GIVEN_NAMES.has(startTok.lower) &&
    startTok.lower !== 'humph' &&
    startTok.lower !== 'mercy';
  if (isVocativeLeadIn(startTok.lower) || (STOPWORDS.has(startTok.lower) && !allowStopwordGiven)) {
    return false;
  }
  const nextTok = endIndex < tokens.length ? tokens[endIndex] : undefined;
  if (nextTok === undefined || nextTok.isWord || (nextTok.raw !== ',' && nextTok.raw !== '!')) {
    return false;
  }
  const prevTok = tokens[startIndex - 1]!;
  if (!prevTok.isWord) {
    return isVocativeBoundaryPunctuation(prevTok.raw);
  }
  return VOCATIVE_PRECEDING_INTERJECTIONS.has(prevTok.lower);
}

const PLURAL_FAMILY_DETERMINERS: ReadonlySet<string> = new Set([
  'the', 'two', 'three', 'four', 'several', 'those', 'these',
]);

const MODAL_COMPLEMENT_WORDS: ReadonlySet<string> = new Set([
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'there', 'this', 'that', 'these', 'those',
  'the', 'a', 'an', 'not', 'be', 'never', 'always', 'soon', 'still', 'just', 'only',
  'also', 'even', 'perhaps', 'possibly', 'probably', 'please', 'some', 'any', 'all',
  'no', 'one', 'my', 'your', 'his', 'her', 'our', 'their',
]);

function isKnownCandidateOrDiminutive(
  word: string,
  knownCandidateWords: ReadonlySet<string>,
): boolean {
  if (knownCandidateWords.has(word)) return true;
  const equivalents = getDiminutiveEquivalents(word);
  if (equivalents) {
    for (const eq of equivalents) {
      if (knownCandidateWords.has(eq)) return true;
    }
  }
  return false;
}

function isKnownPluralizedFamilyStem(
  lastWord: string,
  knownTitledOrSurnameWords: ReadonlySet<string>,
): boolean {
  if (
    lastWord.length < 4 ||
    !lastWord.endsWith('s') ||
    lastWord.endsWith('ss') ||
    lastWord.endsWith('us') ||
    lastWord.endsWith('is') ||
    isKnownGivenWord(lastWord)
  ) {
    return false;
  }
  const stemS = lastWord.slice(0, -1);
  const stemEs = lastWord.endsWith('es') && lastWord.length >= 5 ? lastWord.slice(0, -2) : null;
  return (
    !knownTitledOrSurnameWords.has(lastWord) &&
    (knownTitledOrSurnameWords.has(stemS) ||
      (stemEs !== null && knownTitledOrSurnameWords.has(stemEs)))
  );
}

function isPluralizedFamilySurname(
  tokens: readonly Token[],
  startIdx: number,
  lastWord: string,
  isPossessive: boolean,
  knownTitledOrSurnameWords: ReadonlySet<string>,
): boolean {
  if (
    isPossessive ||
    lastWord.length < 4 ||
    !lastWord.endsWith('s') ||
    lastWord.endsWith('ss') ||
    lastWord.endsWith('us') ||
    lastWord.endsWith('is') ||
    isKnownGivenWord(lastWord) ||
    knownTitledOrSurnameWords.has(lastWord)
  ) {
    return false;
  }

  if (isKnownPluralizedFamilyStem(lastWord, knownTitledOrSurnameWords)) {
    return true;
  }

  if (startIdx > 0) {
    const prev = tokens[startIdx - 1]!;
    if (
      prev.isWord &&
      !prev.newlineBreakBefore &&
      PLURAL_FAMILY_DETERMINERS.has(prev.lower) &&
      !isKnownRoleNoun(lastWord)
    ) {
      return true;
    }
  }

  return false;
}

function isLikelyModalOrNonPersonUsage(tokens: readonly Token[], index: number): boolean {
  const tok = tokens[index]!;
  const word = tok.lower;
  if (word === 'humph') return tok.sentenceStart;
  const next = index + 1 < tokens.length ? tokens[index + 1] : undefined;
  if (word === 'will' || word === 'may') {
    if (next !== undefined && next.isWord && !next.newlineBreakBefore) {
      if (
        MODAL_COMPLEMENT_WORDS.has(next.lower) ||
        (tok.sentenceStart &&
          !next.isCapitalized &&
          !SPEECH_VERBS_FOR_ROLE.has(next.lower) &&
          !PERSON_SIGNAL_VERBS.has(next.lower) &&
          !EXTRA_PERSON_ACTION_VERBS.has(next.lower))
      ) {
        return true;
      }
    }
  }
  if (word === 'may' || word === 'june' || word === 'florence') {
    const prev = index > 0 ? tokens[index - 1] : undefined;
    if (
      prev !== undefined &&
      prev.isWord &&
      !prev.newlineBreakBefore &&
      (prev.lower === 'of' ||
        prev.lower === 'in' ||
        prev.lower === 'during' ||
        prev.lower === 'until' ||
        prev.lower === 'before' ||
        prev.lower === 'after')
    ) {
      return true;
    }
  }
  return false;
}

function hasCausalAmbiguousGivenContext(
  tokens: readonly Token[],
  index: number,
  knownCandidateWords: ReadonlySet<string>,
  seenLowercase: ReadonlySet<string>,
): boolean {
  const tok = tokens[index]!;
  const word = tok.lower;
  if (!AMBIGUOUS_GIVEN_NAMES.has(word)) return false;

  // 1. Adjacent speech verb ("Yes," said May. / Will replied,)
  if (isNextTokenVerb(tokens, index + 1, SPEECH_VERBS_FOR_ROLE) || isPrevTokenSpeechVerb(tokens, index)) {
    return true;
  }

  // 2. Vocative context inside quotes ("Come here, May!" / "Listen, Grace,")
  if (
    isVocativeContext(tokens, index, index + 1, true) ||
    ((word === 'humph' || word === 'mercy') &&
      knownCandidateWords.has(word) &&
      isVocativeContext(tokens, index, index + 1, false))
  ) {
    return true;
  }

  // 3. Full-name pair with causal person context ("May Vance said", "met Will Mercer", "Grace Sterling smiled")
  if (!tok.isPossessive && index + 1 < tokens.length) {
    const next = tokens[index + 1]!;
    if (
      next.isWord &&
      !next.paragraphBreakBefore &&
      isValidNameToken(next) &&
      !STOPWORDS.has(next.lower) &&
      !FUNCTION_STOPWORDS.has(next.lower) &&
      !HONORIFIC_GROUPS.has(next.lower) &&
      !NON_PERSON_SUFFIXES.has(next.lower) &&
      !seenLowercase.has(next.lower)
    ) {
      const pairEndIdx = index + 2;
      const hasPairPersonContext =
        isNextTokenVerb(tokens, pairEndIdx, SPEECH_VERBS_FOR_ROLE) ||
        isNextTokenPersonSignalVerb(tokens, pairEndIdx) ||
        isNextTokenMultiWordPersonActionVerb(tokens, pairEndIdx) ||
        isPrecededByPersonNamingObject(tokens, index) ||
        isCoordinatedWithKnownGivenName(tokens, index) ||
        isPrecededByKinshipAppositive(tokens, index) ||
        isPrecededByPersonInteractionVerb(tokens, index) ||
        isVocativeContext(tokens, index, pairEndIdx, true);
      if (hasPairPersonContext) {
        return true;
      }
    }
  }

  // 4. Prior exact presence in knownCandidateWords (excluding spatial/temporal preps and modal/calendar usages)
  if (
    knownCandidateWords.has(word) &&
    !isPrevTokenSpatialPrep(tokens, index, tok.isPossessive) &&
    !isLikelyModalOrNonPersonUsage(tokens, index)
  ) {
    return true;
  }

  return false;
}

function isPrevTokenSpeechVerb(tokens: readonly Token[], index: number): boolean {
  if (index <= 0) return false;
  const prev = tokens[index - 1]!;
  return prev.isWord && SPEECH_VERBS_FOR_ROLE.has(prev.lower);
}

const PERSON_NAMING_VERBS: ReadonlySet<string> = new Set([
  'call', 'calls', 'called', 'calling',
  'name', 'names', 'named', 'naming',
  'christen', 'christens', 'christened',
  'nickname', 'nicknames', 'nicknamed',
]);

function isPrecededByPersonNamingObject(tokens: readonly Token[], index: number): boolean {
  if (index < 2) return false;
  const pron = tokens[index - 1]!;
  const verb = tokens[index - 2]!;
  return (
    pron.isWord &&
    !pron.newlineBreakBefore &&
    (pron.lower === 'him' || pron.lower === 'her') &&
    verb.isWord &&
    !verb.newlineBreakBefore &&
    PERSON_NAMING_VERBS.has(verb.lower)
  );
}

function isCoordinatedWithKnownGivenName(tokens: readonly Token[], index: number): boolean {
  if (index < 2) return false;
  const conj = tokens[index - 1]!;
  const prevName = tokens[index - 2]!;
  return (
    conj.isWord &&
    !conj.newlineBreakBefore &&
    conj.lower === 'and' &&
    prevName.isWord &&
    !prevName.newlineBreakBefore &&
    prevName.isCapitalized &&
    isKnownGivenWord(prevName.lower)
  );
}

const KINSHIP_APPOSITIVE_NOUNS: ReadonlySet<string> = new Set([
  'father', 'mother', 'brother', 'sister', 'uncle', 'aunt', 'cousin',
  'grandfather', 'grandmother', 'husband', 'wife', 'son', 'daughter',
  'nephew', 'niece', 'friend', 'companion', 'partner', 'widow', 'bride', 'groom',
]);

const POSSESSIVE_DETERMINERS: ReadonlySet<string> = new Set([
  'his', 'her', 'my', 'our', 'your', 'their', 'whose',
]);

function isPrecededByKinshipAppositive(tokens: readonly Token[], index: number): boolean {
  if (index < 2) return false;
  const prev = tokens[index - 1]!;
  // "his sister, Maren Halstead"
  if (!prev.isWord && prev.raw === ',' && index >= 3) {
    const noun = tokens[index - 2]!;
    const det = tokens[index - 3]!;
    if (
      noun.isWord &&
      !noun.newlineBreakBefore &&
      KINSHIP_APPOSITIVE_NOUNS.has(noun.lower) &&
      det.isWord &&
      !det.newlineBreakBefore &&
      (POSSESSIVE_DETERMINERS.has(det.lower) || det.isPossessive)
    ) {
      return true;
    }
  }
  // "his sister Maren Halstead"
  if (prev.isWord && !prev.newlineBreakBefore && KINSHIP_APPOSITIVE_NOUNS.has(prev.lower)) {
    const det = tokens[index - 2]!;
    if (
      det.isWord &&
      !det.newlineBreakBefore &&
      (POSSESSIVE_DETERMINERS.has(det.lower) || det.isPossessive)
    ) {
      return true;
    }
  }
  return false;
}

// Transitive interpersonal verbs whose direct object is typically a person
// (e.g. "greeted Caleb Tarrant", "welcomed Kieran Calloway", "handed Caleb Tarrant").
const PERSON_OBJECT_VERBS: ReadonlySet<string> = new Set([
  'greeted', 'welcomed', 'handed', 'thanked', 'kissed', 'embraced', 'married',
  'introduced', 'congratulated', 'forgave', 'scolded', 'praised',
  'invited', 'accompanied', 'reminded', 'persuaded', 'convinced',
  'comforted', 'reassured',
]);

// Speech and gesture verbs that take a person recipient via "to" or "with"
// (e.g. "nodded to Vespera Dunstan", "called to Linnea Lindholm", "spoke quietly with Alaric Mercer").
const PERSON_PREP_VERBS: ReadonlySet<string> = new Set([
  'nodded', 'bowed', 'waved', 'called', 'spoke', 'talked', 'whispered',
  'murmured', 'muttered', 'shouted', 'replied', 'listened', 'chatted',
  'signalled', 'signaled',
]);

const PERSON_INTERACTION_PREPS: ReadonlySet<string> = new Set(['to', 'with']);

function isDirectlyPrecededByPersonInteractionVerb(tokens: readonly Token[], index: number): boolean {
  if (index <= 0) return false;
  const prev = tokens[index - 1]!;
  if (!prev.isWord || prev.newlineBreakBefore) return false;

  // Direct transitive interpersonal verb: "greeted <Name>", "handed <Name>", "welcomed <Name>"
  if (PERSON_OBJECT_VERBS.has(prev.lower)) {
    return true;
  }

  // Prepositional interpersonal verb: "nodded to <Name>", "called to <Name>", "spoke quietly with <Name>"
  if (PERSON_INTERACTION_PREPS.has(prev.lower) && index >= 2) {
    const beforePrep = tokens[index - 2]!;
    if (beforePrep.isWord && !beforePrep.newlineBreakBefore) {
      if (PERSON_PREP_VERBS.has(beforePrep.lower)) {
        return true;
      }
      // Allow a single manner adverb between verb and preposition (e.g. "spoke quietly with <Name>")
      if (beforePrep.lower.endsWith('ly') && index >= 3) {
        const beforeAdv = tokens[index - 3]!;
        if (beforeAdv.isWord && !beforeAdv.newlineBreakBefore && PERSON_PREP_VERBS.has(beforeAdv.lower)) {
          return true;
        }
      }
    }
  }

  return false;
}

function isPrecededByPersonInteractionVerb(tokens: readonly Token[], index: number): boolean {
  if (isDirectlyPrecededByPersonInteractionVerb(tokens, index)) {
    return true;
  }
  // Coordinated recipient of an interpersonal verb: "called to <Name1> and <Name2>"
  if (index >= 3) {
    const conj = tokens[index - 1]!;
    if (conj.isWord && !conj.newlineBreakBefore && conj.lower === 'and') {
      let scan = index - 2;
      if (scan >= 1 && !tokens[scan]!.isWord && tokens[scan]!.raw === ',') {
        scan -= 1;
      }
      let capWords = 0;
      while (scan >= 0 && capWords < 3) {
        const t = tokens[scan]!;
        if (!t.isWord || !t.isCapitalized || t.newlineBreakBefore) break;
        capWords += 1;
        scan -= 1;
      }
      if (capWords >= 1 && isDirectlyPrecededByPersonInteractionVerb(tokens, scan + 1)) {
        return true;
      }
    }
  }
  return false;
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

// Narrative action verbs checked only on multi-word proper names (Pattern 3)
// so they do not promote generic role phrases or bare single-word nouns.
const MULTI_WORD_PERSON_ACTION_VERBS: ReadonlySet<string> = new Set([
  'departed', 'greeted', 'welcomed', 'handed', 'thanked',
  'bowed', 'waved', 'embraced', 'kissed',
]);

// Transitive human action verbs that can also appear as bare past participles ("Door locked,").
// Only count them as person signals on multi-word names when followed by a direct-object word.
const TRANSITIVE_PERSON_ACTION_VERBS: ReadonlySet<string> = new Set([
  'locked', 'unlocked', 'poured', 'swept', 'opened', 'closed',
]);

function isNextTokenMultiWordPersonActionVerb(tokens: readonly Token[], endIndex: number): boolean {
  if (endIndex >= tokens.length) return false;
  const verb = tokens[endIndex]!;
  if (!verb.isWord || verb.newlineBreakBefore) return false;
  if (MULTI_WORD_PERSON_ACTION_VERBS.has(verb.lower)) {
    return true;
  }
  if (TRANSITIVE_PERSON_ACTION_VERBS.has(verb.lower) && endIndex + 1 < tokens.length) {
    const obj = tokens[endIndex + 1]!;
    return obj.isWord && !obj.newlineBreakBefore;
  }
  return false;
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

const FOREIGN_GENDERED_COURTESY_TITLES: ReadonlySet<string> = new Set([
  'monsieur', 'signor', 'herr', 'don',
  'madame', 'signora', 'frau', 'dona',
  'mademoiselle', 'signorina', 'fraulein',
]);

const PROFESSIONAL_NEUTRAL_TITLES: ReadonlySet<string> = new Set([
  'doctor', 'professor', 'reverend', 'judge', 'magistrate',
  'bishop', 'archbishop', 'archdeacon', 'deacon', 'canon', 'dean', 'vicar', 'parson',
  'rector', 'curate', 'pastor', 'abbot', 'cardinal', 'pope',
]);

const COURTESY_FEMALE_NOBLE_TITLES: ReadonlySet<string> = new Set([
  'countess', 'duchess', 'baroness', 'marchioness',
]);

const COURTESY_MALE_NOBLE_TITLES: ReadonlySet<string> = new Set([
  'marquis', 'marquess', 'count', 'duke', 'baron', 'viscount', 'earl',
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

  // Allow French courtesy titles ("Madame"/"Monsieur") to align with same-gender European noble
  // titles ("Countess"/"Marquis", etc.) when sharing the same surname.
  if (sharedSurname) {
    const aHasMadame = titlesA.has('madame') || titlesA.has('madam');
    const bHasMadame = titlesB.has('madame') || titlesB.has('madam');
    const aHasFemaleNoble = Array.from(titlesA).some((t) => COURTESY_FEMALE_NOBLE_TITLES.has(t));
    const bHasFemaleNoble = Array.from(titlesB).some((t) => COURTESY_FEMALE_NOBLE_TITLES.has(t));
    if ((aHasMadame && bHasFemaleNoble) || (bHasMadame && aHasFemaleNoble)) {
      return false;
    }

    const aHasMonsieur = titlesA.has('monsieur');
    const bHasMonsieur = titlesB.has('monsieur');
    const aHasMaleNoble = Array.from(titlesA).some((t) => COURTESY_MALE_NOBLE_TITLES.has(t));
    const bHasMaleNoble = Array.from(titlesB).some((t) => COURTESY_MALE_NOBLE_TITLES.has(t));
    if ((aHasMonsieur && bHasMaleNoble) || (bHasMonsieur && aHasMaleNoble)) {
      return false;
    }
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

  // Prevent a surname-only "Mrs. X" from merging into an untitled given+surname cluster
  // (e.g., daughter "Catherine Vance" vs mother "Mrs. Vance"), and prevent military/official
  // surname-only titles ("Colonel X") from merging into an already-promoted untitled cluster.
  // Genuine sole-surname pairs are reconciled safely in reconcileSplitClusters Pass 3.
  const isSameScenePair = mention.start - cluster.lastAppearanceOffset <= 1200;
  if (
    cluster.titleGroup === null &&
    cluster.titles.size === 0 &&
    cluster.givens.size > 0 &&
    mention.given === null &&
    mention.title !== null
  ) {
    if (
      (mention.title === 'mrs' && (cluster.promoted || isSameScenePair)) ||
      (cluster.promoted &&
        (mention.title === 'colonel' ||
          mention.title === 'captain' ||
          mention.title === 'major' ||
          mention.title === 'general' ||
          mention.title === 'lieutenant' ||
          mention.title === 'sergeant' ||
          mention.title === 'admiral' ||
          mention.title === 'inspector' ||
          mention.title === 'detective'))
    ) {
      return false;
    }
  }

  // Symmetric guard: prevent a surname-only titled cluster ("Mrs. X", military/official
  // titles) from absorbing an incoming untitled full-name mention on surname alone, and prevent a
  // promoted "Mr. X" cluster from absorbing an incoming titled full name ("Mr. Julian X")
  // which in English fiction distinguishes a junior relative from the senior holder.
  if (
    cluster.givens.size === 0 &&
    cluster.titles.size > 0 &&
    mention.given !== null &&
    mention.surname !== null
  ) {
    const hasStrictGuardedTitle =
      mention.title === null &&
      (cluster.titles.has('mrs') ||
        (cluster.promoted &&
          isKnownGivenWord(mention.given) &&
          Array.from(cluster.titles).some(
            (t) =>
              t === 'colonel' ||
              t === 'captain' ||
              t === 'major' ||
              t === 'general' ||
              t === 'lieutenant' ||
              t === 'sergeant' ||
              t === 'admiral' ||
              t === 'inspector' ||
              t === 'detective',
          )));
    const isSeniorCommonerVsTitledJunior =
      (cluster.promoted || isSameScenePair) &&
      mention.title !== null &&
      cluster.titles.has('mr');
    if (hasStrictGuardedTitle || isSeniorCommonerVsTitledJunior) {
      return false;
    }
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
    // Foreign gendered courtesy honorifics ("Monsieur", "Madame", "Mademoiselle",
    // "Signor", "Signora", "Signorina", "Herr", "Frau", "Fraulein", "Don", "Dona")
    // require confirmed matching gender when paired with an untitled/neutral-titled
    // given-name cluster without a shared given name.
    if (
      !sharedGiven &&
      !hasGenderedTitle(cluster.titleGroup) &&
      cluster.givens.size > 0 &&
      mention.title !== null &&
      FOREIGN_GENDERED_COURTESY_TITLES.has(mention.title) &&
      (clusterGender === 'unknown' || clusterGender !== mentionGender)
    ) {
      return false;
    }
  }

  if (mention.given !== null && cluster.givens.size > 0) {
    const clusterHasSirTitle = cluster.titles.has('sir');
    let anyGivenMatch = false;
    for (const g of cluster.givens) {
      if (
        mention.title === null && clusterHasSirTitle
          ? g === mention.given
          : areGivenNamesEquivalent(g, mention.given)
      ) {
        anyGivenMatch = true;
        break;
      }
    }
    if (!anyGivenMatch) return false;
  }

  // Keep distinct married women using different husbands' given names incompatible
  // ("Mrs. Julian Mercer" vs "Mrs. Arthur Mercer"), and prevent a married woman's
  // "Mrs. <HusbandGiven> <Surname>" cluster from absorbing her untitled husband ("<HusbandGiven> <Surname>").
  if (mention.title === null && mention.given !== null && cluster.husbandGivens.size > 0) {
    for (const hg of cluster.husbandGivens) {
      if (areGivenNamesEquivalent(hg, mention.given)) {
        return false;
      }
    }
  }
  if (mention.husbandGiven !== null && cluster.husbandGivens.size > 0) {
    let anyHusbandMatch = false;
    for (const hg of cluster.husbandGivens) {
      if (areGivenNamesEquivalent(hg, mention.husbandGiven)) {
        anyHusbandMatch = true;
        break;
      }
    }
    if (!anyHusbandMatch) return false;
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

  if (a.husbandGivens.size > 0 && b.titles.size === 0 && b.givens.size > 0) {
    for (const ha of a.husbandGivens) {
      for (const gb of b.givens) {
        if (areGivenNamesEquivalent(ha, gb)) return false;
      }
    }
  }
  if (b.husbandGivens.size > 0 && a.titles.size === 0 && a.givens.size > 0) {
    for (const hb of b.husbandGivens) {
      for (const ga of a.givens) {
        if (areGivenNamesEquivalent(hb, ga)) return false;
      }
    }
  }
  if (a.husbandGivens.size > 0 && b.husbandGivens.size > 0) {
    let sharedHusband = false;
    for (const ha of a.husbandGivens) {
      for (const hb of b.husbandGivens) {
        if (areGivenNamesEquivalent(ha, hb)) {
          sharedHusband = true;
          break;
        }
      }
      if (sharedHusband) break;
    }
    if (!sharedHusband) return false;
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

  // Upgrade ambiguous bare surnames, titled surnames, generic role phrases, or bare single-word surfaces
  // when a corroborated untitled full name (e.g. "Clara Vance", "Julian Novak") is established
  // in the text read so far.
  const freqLower = freqBest.display.toLowerCase();
  const freqWords = freqLower.split(' ');
  const freqLastWord = freqWords[freqWords.length - 1] ?? '';
  const isBareSurname =
    freqBest.wordCount === 1 &&
    !freqBest.hasTitle &&
    !freqBest.hasFullName &&
    !freqBest.isRolePhrase &&
    cluster.surnames.has(freqLower) &&
    !cluster.givens.has(freqLower);
  const isTitledSurname =
    freqBest.hasTitle &&
    !freqBest.hasFullName &&
    !freqBest.isRolePhrase &&
    cluster.surnames.has(freqLastWord) &&
    !cluster.givens.has(freqLastWord);
  const canUpgradeToFullName =
    isBareSurname ||
    isTitledSurname ||
    freqBest.isRolePhrase ||
    (freqBest.wordCount === 1 && !freqBest.hasTitle && !freqBest.hasFullName);

  if (!canUpgradeToFullName) {
    return freqBest.display;
  }

  let corroboratedBest: SurfaceEntry | null = null;
  let corroboratedTier = 0;
  for (const entry of cluster.surfaceCounts.values()) {
    const isCorroboratedByStandaloneGiven =
      isTitledSurname &&
      entry.hasFullName &&
      !entry.hasTitle &&
      entry.wordCount >= 2 &&
      entry.wordCount <= 3 &&
      entry.firstOrder < freqBest.firstOrder &&
      cluster.givens.size <= 1 &&
      (cluster.surfaceCounts.get(entry.display.toLowerCase().split(' ')[0] ?? '')?.count ?? 0) >= 2;
    if (entry.count < CORROBORATED_SURFACE_MIN_COUNT && !isCorroboratedByStandaloneGiven) continue;
    let tier = 0;
    if (entry.hasFullName && !entry.hasTitle && entry.wordCount >= 2 && entry.wordCount <= 3) {
      const entryWords = entry.display.toLowerCase().split(' ');
      const firstWord = entryWords[0] ?? '';
      const lastWord = entryWords[entryWords.length - 1] ?? '';
      if (
        isVocativeLeadIn(firstWord) ||
        EPITHET_ADJECTIVES.has(firstWord) ||
        (STOPWORDS.has(firstWord) && !AMBIGUOUS_GIVEN_NAMES.has(firstWord))
      ) {
        continue;
      }
      if (
        entry.wordCount === 3 &&
        (STOPWORDS.has(entryWords[1] ?? '') || isVocativeLeadIn(entryWords[1] ?? ''))
      ) {
        continue;
      }
      const knownGiven = isKnownGivenWord(firstWord);
      if (!isBareSurname && !isTitledSurname && !freqBest.isRolePhrase) {
        if (firstWord !== freqLower) continue;
        if (!knownGiven) continue;
        if (entry.count < 3) {
          if (cluster.givens.size > 1) continue;
          let hasOtherSurnameSurface = false;
          for (const other of cluster.surfaceCounts.values()) {
            if (other === entry) continue;
            const otherWords = other.display.toLowerCase().split(' ');
            if (otherWords[otherWords.length - 1] === lastWord) {
              hasOtherSurnameSurface = true;
              break;
            }
          }
          if (!hasOtherSurnameSurface) continue;
        }
      } else if (isBareSurname) {
        if (lastWord !== freqLower) continue;
        if (cluster.givens.size > 1) continue;
        const standaloneGivenCount = cluster.surfaceCounts.get(firstWord)?.count ?? 0;
        const hasTitleCorroboration = cluster.givens.size === 1 && cluster.titles.size > 0;
        if (
          !hasTitleCorroboration &&
          entry.count < 4 &&
          entry.firstOrder >= freqBest.firstOrder &&
          standaloneGivenCount < 2
        ) {
          continue;
        }
      } else if (isTitledSurname) {
        if (lastWord !== freqLastWord) continue;
        if (cluster.givens.size > 1) continue;
        const standaloneGivenCount = cluster.surfaceCounts.get(firstWord)?.count ?? 0;
        if (!knownGiven && standaloneGivenCount < 2 && entry.count < 3) continue;
        if (entry.count < 3 && entry.firstOrder >= freqBest.firstOrder && standaloneGivenCount < 2) continue;
      } else {
        if (!knownGiven && entry.count < 3) continue;
      }
      tier = entry.wordCount === 2 ? 3 : 2;
    } else if (
      freqBest.isRolePhrase &&
      entry.hasTitle &&
      !entry.hasFullName
    ) {
      tier = 1;
    } else if (
      isBareSurname &&
      entry.hasTitle &&
      !entry.hasFullName &&
      cluster.givens.size <= 1 &&
      entry.firstOrder < freqBest.firstOrder &&
      entry.count * 2 >= freqBest.count
    ) {
      const entryWords = entry.display.toLowerCase().split(' ');
      const lastWord = entryWords[entryWords.length - 1] ?? '';
      if (lastWord === freqLower) {
        tier = 1;
      }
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

function isLowercaseDemographicRoleCluster(cluster: CharacterCluster): boolean {
  if (
    cluster.rolePhrases.size === 0 ||
    cluster.givens.size > 0 ||
    cluster.surnames.size > 0 ||
    cluster.singleWords.size > 0
  ) {
    return false;
  }
  const hasCapitalizedRole = Array.from(cluster.surfaceCounts.values()).some(
    (entry) => entry.isRolePhrase && entry.display.length > 4 && UPPER_START_RE.test(entry.display.slice(4)),
  );
  if (hasCapitalizedRole) {
    return false;
  }
  for (const phrase of cluster.rolePhrases) {
    const words = phrase.trim().toLowerCase().split(/\s+/);
    const head = words[words.length - 1] ?? '';
    if (!GENERIC_DEMOGRAPHIC_NOUNS.has(head)) {
      return false;
    }
  }
  return true;
}

function recordClusterSnapshot(cluster: CharacterCluster, offset: number): void {
  const speakerName = chooseClusterMainName(cluster);
  const gender = getEffectiveClusterGender(cluster);
  const isDemographicRole = isLowercaseDemographicRoleCluster(cluster);
  const last = cluster.snapshots[cluster.snapshots.length - 1];
  if (
    last &&
    last.speakerName === speakerName &&
    last.gender === gender &&
    last.isDemographicRole === isDemographicRole
  ) {
    return;
  }
  cluster.snapshots.push({ offset, speakerName, gender, isDemographicRole });
}

function isKnownGivenWord(word: string | null): boolean {
  if (word === null) return false;
  return MALE_GIVEN_NAMES.has(word) || FEMALE_GIVEN_NAMES.has(word);
}

function shouldPromoteCluster(cluster: CharacterCluster): boolean {
  if (cluster.promoted) return false;

  const hasRolePhrase = cluster.rolePhrases.size > 0;
  const isPureRoleCluster =
    hasRolePhrase &&
    cluster.givens.size === 0 &&
    cluster.surnames.size === 0 &&
    cluster.singleWords.size === 0;

  // Causal 1-mention speaking-character promotion: promote a full name (given + surname)
  // or a specific occupational role phrase (e.g. "said the butler", "the waiter replied")
  // immediately when directly supported by an adjacent speech verb, avoiding premature
  // promotion of partial names, honorific-aliased titles, or ultra-generic nouns.
  if (cluster.mentionCount === 1) {
    if (cluster.speechVerbCount < 1) return false;
    if (cluster.hasFullName) return true;
    if (isPureRoleCluster) {
      for (const phrase of cluster.rolePhrases) {
        if (isSpecificOccupationalRole(phrase)) return true;
      }
    }
    return false;
  }

  if (cluster.mentionCount < MIN_MENTIONS_FOR_PROMOTION) {
    return false;
  }

  const spatialRatioOk =
    cluster.spatialPrepCount >= 2
      ? cluster.spatialPrepCount * 2 < cluster.nonSpatialCount
      : cluster.spatialPrepCount <= cluster.nonSpatialCount;

  const hasGenderedPronoun =
    cluster.spatialPrepCount === 0 && cluster.malePronounVotes + cluster.femalePronounVotes >= 2;
  const hasPersonCorroboration =
    cluster.personSignalVerbCount >= 1 || cluster.vocativeCount >= 1 || hasGenderedPronoun;

  // Named clusters with an honorific title or a known given name:
  // - Speaking characters promote immediately at MIN_MENTIONS_FOR_PROMOTION.
  // - Non-speaking clusters must pass spatialRatioOk, and bare known-given or place-prone
  //   title clusters with spatial-preposition evidence require person corroboration.
  if ((cluster.titles.size > 0 && !isPureRoleCluster) || cluster.hasKnownGivenName) {
    if (cluster.speechVerbCount >= 1) {
      return true;
    }
    const isPlaceProneTitled =
      cluster.titles.size > 0 && Array.from(cluster.titles).every((t) => PLACE_PRONE_TITLES.has(t));
    const isBareKnownGiven = cluster.titles.size === 0 && !cluster.hasFullName;
    if (
      (isPlaceProneTitled || isBareKnownGiven) &&
      cluster.spatialPrepCount > 0 &&
      !hasPersonCorroboration
    ) {
      return false;
    }
    return spatialRatioOk;
  }

  // Pure role-phrase clusters ("the doctor", "the old man") require dialogue, human-action, or
  // gendered-pronoun corroboration rather than promoting from copular/auxiliary verbs alone.
  // Unmodified lowercase demographic nouns ("the man", "the girl", "the gentleman", "the lady",
  // "the stranger") require dialogue evidence (speech verb or vocative) so non-speaking generic
  // references do not pollute Who's Who.
  // Capitalized role titles ("the Colonel", "the Duchess") with repeated strictly non-spatial
  // mentions or a person-signal verb are also treated as named role characters.
  if (isPureRoleCluster) {
    const hasCapitalizedRole = Array.from(cluster.surfaceCounts.values()).some(
      (entry) => entry.isRolePhrase && entry.display.length > 4 && UPPER_START_RE.test(entry.display.slice(4)),
    );
    const hasKnownRolePhrase = Array.from(cluster.rolePhrases).some((phrase) => {
      const words = phrase.trim().toLowerCase().split(/\s+/);
      const head = words[words.length - 1] ?? '';
      return isKnownRoleNoun(head);
    });
    if (!hasCapitalizedRole && !hasKnownRolePhrase) {
      // Open-vocabulary lowercase "the <noun>" role speakers require repeated direct speech
      // attribution (>= 3 speech-verb mentions) so incidental descriptors do not promote.
      return cluster.speechVerbCount >= 3;
    }
    if (cluster.speechVerbCount >= 1) {
      return true;
    }
    if (cluster.vocativeCount >= 1 && spatialRatioOk) {
      return true;
    }
    if (isLowercaseDemographicRoleCluster(cluster)) {
      const isBareDemographicNoun = Array.from(cluster.rolePhrases).every(
        (phrase) => phrase.trim().split(/\s+/).length <= 2,
      );
      if (isBareDemographicNoun) {
        return false;
      }
    }
    if (hasCapitalizedRole) {
      if (cluster.titles.size > 0) {
        return spatialRatioOk;
      }
      return (
        ((cluster.personSignalVerbCount >= 1 || hasGenderedPronoun) && spatialRatioOk) ||
        (cluster.nonSpatialCount >= 3 && cluster.spatialPrepCount === 0)
      );
    }
    return (cluster.personSignalVerbCount >= 1 || hasGenderedPronoun) && spatialRatioOk;
  }

  // Untitled multi-word clusters without a known given name and bare unknown single-word clusters
  // require causal speech, person-signal verb, valid vocative, or gendered pronoun corroboration
  // (with a passing strict spatial ratio), or strong strictly non-spatial repetition.
  if (cluster.speechVerbCount >= 1) {
    return true;
  }
  const strictSpatialOk =
    cluster.spatialPrepCount === 0
      ? true
      : cluster.spatialPrepCount * 4 < cluster.nonSpatialCount;
  if (cluster.vocativeCount >= 1 && strictSpatialOk) {
    return true;
  }
  if (
    (cluster.personSignalVerbCount >= 1 ||
      (hasGenderedPronoun && (cluster.hasFullName || cluster.mentionCount >= 3))) &&
    strictSpatialOk
  ) {
    return true;
  }
  if (cluster.hasFullName && cluster.nonSpatialCount >= 3 && cluster.spatialPrepCount === 0) {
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
  if (
    mentionHasFullName &&
    (!mention.precededBySpatialPrep || mention.hasSpeechVerb || mention.hasPersonSignalVerb)
  ) {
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
  if (mention.husbandGiven !== null) {
    cluster.husbandGivens.add(mention.husbandGiven);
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
  for (const hg of source.husbandGivens) target.husbandGivens.add(hg);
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

interface RawMentionEntry {
  readonly start: number;
  readonly end: number;
  readonly surface: string;
  readonly isPossessive: boolean;
  readonly insideQuotes: boolean;
  readonly hasSpeechVerb: boolean;
  readonly isVocative: boolean;
  readonly cluster: CharacterCluster;
}

const ALIAS_INTRO_ADVERBS: ReadonlySet<string> = new Set([
  'commonly', 'generally', 'usually', 'better', 'also', 'sometimes',
  'familiarly', 'affectionately', 'popularly', 'always', 'often',
  'universally', 'widely',
]);

const ALIAS_RELATIVE_SUBJECTS: ReadonlySet<string> = new Set([
  'everyone', 'everybody', 'all', 'they', 'people', 'we', 'friends', 'others',
]);

const ALIAS_RELATIVE_MODIFIERS: ReadonlySet<string> = new Set([
  'his', 'her', 'their', 'our', 'the',
]);

const ALIAS_RELATIVE_NOUNS: ReadonlySet<string> = new Set([
  'friends', 'family', 'others', 'boys', 'girls', 'men', 'women',
  'neighbors', 'neighbours', 'villagers', 'townspeople', 'crew', 'servants',
]);

const SCENE_BREAK_GAP_RE =
  /(?:^|\n)[ \t]*(?:CHAPTER|BOOK|PART|SECTION|ACT|SCENE)\b|(?:^|\n)[ \t]*(?:\*\s*\*\s*\*|-\s*-\s*-|_\s*_\s*_)|\n[ \t]*\n[ \t]*\n/;

const COORDINATION_GAP_RE = /^\s*(?:,?\s*and|&|with|beside)\s*$/i;

const INTERACTION_VERB_GAP_RE =
  /\b(?:said\s+to|spoke\s+to|talked\s+to|replied\s+to|answered|asked|told|whispered\s+to|shouted\s+at|cried\s+to|greeted|met|thanked|faced|addressed|handed|married|kissed|hugged|struck|introduced|interrupted|warned|assured|informed|reminded|advised|begged|urged|scolded|teased|reassured|commanded|ordered)\b/i;

function isOpeningOrClosingQuoteToken(tok: Token): boolean {
  return (
    !tok.isWord &&
    (tok.raw === '"' || tok.raw === '\u201C' || tok.raw === '\u201D' || tok.raw === "'" || tok.raw === '\u2018' || tok.raw === '\u2019')
  );
}

/**
 * Attempts to parse an explicit alias introduction immediately following a character
 * mention (e.g. "X, whom everyone called Y", "X, known as Y", "X was nicknamed Y").
 * Strictly operates on tokens already present in the reader's prefix text.
 */
function matchExplicitAliasAfterMention(
  tokens: readonly Token[],
  startIdx: number,
): { readonly aliasMention: ParsedMention; readonly nextIdx: number } | null {
  let idx = startIdx;
  if (idx >= tokens.length) return null;

  let hasComma = false;
  if (!tokens[idx]!.isWord && tokens[idx]!.raw === ',') {
    hasComma = true;
    idx += 1;
  }
  if (idx >= tokens.length || !tokens[idx]!.isWord || tokens[idx]!.newlineBreakBefore) {
    return null;
  }

  let matchedIntro = false;
  const first = tokens[idx]!;

  // Pattern A: "who/whom <everyone/they/his friends> called/knew as/named <Alias>"
  if (first.lower === 'who' || first.lower === 'whom') {
    let cur = idx + 1;
    if (cur < tokens.length && tokens[cur]!.isWord && !tokens[cur]!.newlineBreakBefore) {
      const w1 = tokens[cur]!.lower;
      if (first.lower === 'who' && (w1 === 'was' || w1 === 'is')) {
        cur += 1;
        if (cur < tokens.length && tokens[cur]!.isWord && ALIAS_INTRO_ADVERBS.has(tokens[cur]!.lower)) {
          cur += 1;
        }
        if (cur < tokens.length && tokens[cur]!.isWord && !tokens[cur]!.newlineBreakBefore) {
          const verb = tokens[cur]!.lower;
          if (verb === 'known' && cur + 1 < tokens.length && tokens[cur + 1]!.isWord && tokens[cur + 1]!.lower === 'as') {
            idx = cur + 2;
            matchedIntro = true;
          } else if (verb === 'called' || verb === 'nicknamed' || verb === 'styled' || verb === 'dubbed' || verb === 'named') {
            idx = cur + 1;
            matchedIntro = true;
          }
        }
      } else {
        let subjectOk = false;
        if (ALIAS_RELATIVE_SUBJECTS.has(w1)) {
          cur += 1;
          subjectOk = true;
        } else if (
          ALIAS_RELATIVE_MODIFIERS.has(w1) &&
          cur + 1 < tokens.length &&
          tokens[cur + 1]!.isWord &&
          !tokens[cur + 1]!.newlineBreakBefore &&
          ALIAS_RELATIVE_NOUNS.has(tokens[cur + 1]!.lower)
        ) {
          cur += 2;
          subjectOk = true;
        }
        if (subjectOk && cur < tokens.length && tokens[cur]!.isWord && !tokens[cur]!.newlineBreakBefore) {
          if (ALIAS_INTRO_ADVERBS.has(tokens[cur]!.lower)) {
            cur += 1;
          }
          if (cur < tokens.length && tokens[cur]!.isWord && !tokens[cur]!.newlineBreakBefore) {
            const verb = tokens[cur]!.lower;
            if (verb === 'called' || verb === 'calls' || verb === 'named' || verb === 'nicknamed') {
              idx = cur + 1;
              matchedIntro = true;
            } else if (
              (verb === 'knew' || verb === 'know') &&
              cur + 1 < tokens.length &&
              tokens[cur + 1]!.isWord &&
              tokens[cur + 1]!.lower === 'as'
            ) {
              idx = cur + 2;
              matchedIntro = true;
            }
          }
        }
      }
    }
  }

  // Pattern B: "[was/is] [adverb] known as / called / nicknamed / styled / dubbed <Alias>"
  if (!matchedIntro) {
    let cur = idx;
    let hasCopula = false;
    if (cur < tokens.length && tokens[cur]!.isWord && (tokens[cur]!.lower === 'was' || tokens[cur]!.lower === 'is')) {
      hasCopula = true;
      cur += 1;
    }
    let hasAdverb = false;
    if (cur < tokens.length && tokens[cur]!.isWord && !tokens[cur]!.newlineBreakBefore && ALIAS_INTRO_ADVERBS.has(tokens[cur]!.lower)) {
      hasAdverb = true;
      cur += 1;
    }
    if (cur < tokens.length && tokens[cur]!.isWord && !tokens[cur]!.newlineBreakBefore) {
      const verb = tokens[cur]!.lower;
      if (verb === 'known' && cur + 1 < tokens.length && tokens[cur + 1]!.isWord && tokens[cur + 1]!.lower === 'as') {
        idx = cur + 2;
        matchedIntro = true;
      } else if (verb === 'nicknamed' || verb === 'dubbed') {
        idx = cur + 1;
        matchedIntro = true;
      } else if ((verb === 'called' || verb === 'styled') && (hasComma || hasCopula || hasAdverb)) {
        idx = cur + 1;
        matchedIntro = true;
      }
    }
  }

  if (!matchedIntro || idx >= tokens.length) return null;

  // Optional opening quote around alias
  let openedQuote = false;
  if (isOpeningOrClosingQuoteToken(tokens[idx]!)) {
    openedQuote = true;
    idx += 1;
  }
  if (idx >= tokens.length || !tokens[idx]!.isWord || tokens[idx]!.newlineBreakBefore) {
    return null;
  }

  const aliasStartIdx = idx;
  const startTok = tokens[idx]!;
  let isRolePhrase = false;
  let canonTitle: string | null = null;
  let titleGroup: TitleGroup | null = null;
  const displayParts: string[] = [];
  const nameWords: string[] = [];

  // Handle "the <Capitalized Alias>" (e.g. "known as the Fox")
  if (startTok.lower === 'the' && idx + 1 < tokens.length) {
    const next = tokens[idx + 1]!;
    if (next.isWord && !next.paragraphBreakBefore && isValidNameToken(next) && !STOPWORDS.has(next.lower)) {
      displayParts.push(startTok.base);
      idx += 1;
      isRolePhrase = true;
      while (idx < tokens.length && displayParts.length < 4) {
        const cur = tokens[idx]!;
        if (cur.isWord && !cur.paragraphBreakBefore && isValidNameToken(cur) && !FUNCTION_STOPWORDS.has(cur.lower)) {
          displayParts.push(cur.base);
          idx += 1;
          if (cur.isPossessive) break;
        } else {
          break;
        }
      }
      const lastLower = displayParts[displayParts.length - 1]!.toLowerCase();
      if (NON_PERSON_SUFFIXES.has(lastLower) || displayParts.length < 2) return null;
      if (HONORIFIC_GROUPS.has(lastLower)) {
        canonTitle = canonicalizeTitle(lastLower);
        titleGroup = getTitleGroup(canonTitle);
      }
    } else {
      return null;
    }
  } else {
    // Handle optional honorific title + name words, or 1-3 capitalized name words
    const isFrenchM = startTok.isSingleUpperLetter && startTok.lower === 'm' && startTok.hasPeriod;
    const maybeTitleGroup = isFrenchM ? 'male' : getTitleGroup(startTok.lower);
    if (maybeTitleGroup !== null && (startTok.isCapitalized || startTok.hasPeriod)) {
      canonTitle = canonicalizeTitle(startTok.lower);
      titleGroup = maybeTitleGroup;
      displayParts.push(startTok.raw);
      idx += 1;
    }

    while (idx < tokens.length && nameWords.length < 3) {
      const cur = tokens[idx]!;
      if (!cur.isWord || cur.paragraphBreakBefore) break;
      const particleCount = countFollowingNameParticles(tokens, idx);
      if (particleCount > 0) {
        for (let p = 0; p < particleCount; p += 1) {
          displayParts.push(tokens[idx + p]!.base);
        }
        idx += particleCount;
        continue;
      }
      if (isCompoundSaintSurnamePrefix(tokens, idx)) {
        displayParts.push(cur.raw);
        idx += 1;
        continue;
      }
      if (
        isValidNameToken(cur) &&
        (!FUNCTION_STOPWORDS.has(cur.lower) || AMBIGUOUS_GIVEN_NAMES.has(cur.lower)) &&
        !HONORIFIC_GROUPS.has(cur.lower)
      ) {
        if (
          nameWords.length === 0 &&
          canonTitle === null &&
          STOPWORDS.has(cur.lower) &&
          !AMBIGUOUS_GIVEN_NAMES.has(cur.lower)
        ) {
          break;
        }
        displayParts.push(cur.base);
        nameWords.push(cur.lower);
        idx += 1;
        if (cur.isPossessive) break;
        continue;
      }
      break;
    }

    if (nameWords.length === 0) return null;
    const lastWord = nameWords[nameWords.length - 1]!;
    if (NON_PERSON_SUFFIXES.has(lastWord) && (nameWords.length > 1 || !isKnownGivenWord(lastWord))) {
      return null;
    }
  }

  const lastTok = tokens[idx - 1]!;
  let nextIdx = idx;
  if (openedQuote && nextIdx < tokens.length && isOpeningOrClosingQuoteToken(tokens[nextIdx]!)) {
    nextIdx += 1;
  }

  const surface = displayParts.join(' ');
  const aliasMention = buildParsedMention(
    surface,
    tokens[aliasStartIdx]!.start,
    lastTok.end,
    lastTok.isPossessive,
    tokens[aliasStartIdx]!.insideQuotes,
    canonTitle,
    titleGroup,
    nameWords,
    isRolePhrase,
    false,
    false,
    false,
    false,
  );
  return { aliasMention, nextIdx };
}

function buildSceneDistinctPairs(
  text: string,
  rawMentions: readonly RawMentionEntry[],
): {
  distinct: Map<CharacterCluster, Set<CharacterCluster>>;
  strongDistinct: Map<CharacterCluster, Set<CharacterCluster>>;
} {
  const distinct = new Map<CharacterCluster, Set<CharacterCluster>>();
  const strongDistinct = new Map<CharacterCluster, Set<CharacterCluster>>();
  const markIn = (
    map: Map<CharacterCluster, Set<CharacterCluster>>,
    a: CharacterCluster,
    b: CharacterCluster,
  ): void => {
    if (a === b) return;
    let setA = map.get(a);
    if (!setA) {
      setA = new Set<CharacterCluster>();
      map.set(a, setA);
    }
    setA.add(b);
    let setB = map.get(b);
    if (!setB) {
      setB = new Set<CharacterCluster>();
      map.set(b, setB);
    }
    setB.add(a);
  };
  const markStrongDistinct = (a: CharacterCluster, b: CharacterCluster): void => {
    markIn(distinct, a, b);
    markIn(strongDistinct, a, b);
  };
  const markDistinct = (a: CharacterCluster, b: CharacterCluster): void => {
    markIn(distinct, a, b);
  };

  let prevNarrative: RawMentionEntry | null = null;
  let prevSpeaker: RawMentionEntry | null = null;

  for (let i = 0; i < rawMentions.length; i += 1) {
    const cur = rawMentions[i]!;

    // 1. Vocative inside quotes paired with a nearby narrative speaker in the same paragraph
    if (cur.insideQuotes && cur.isVocative) {
      for (let j = i - 1; j >= 0; j -= 1) {
        const other = rawMentions[j]!;
        if (cur.start - other.end > 140) break;
        if (!other.insideQuotes && other.hasSpeechVerb && other.cluster !== cur.cluster) {
          const gap = text.slice(other.end, cur.start);
          if (!gap.includes('\n\n') && !SCENE_BREAK_GAP_RE.test(gap)) {
            markStrongDistinct(other.cluster, cur.cluster);
          }
          break;
        }
      }
      for (let j = i + 1; j < rawMentions.length; j += 1) {
        const other = rawMentions[j]!;
        if (other.start - cur.end > 140) break;
        if (!other.insideQuotes && other.hasSpeechVerb && other.cluster !== cur.cluster) {
          const gap = text.slice(cur.end, other.start);
          if (!gap.includes('\n\n') && !SCENE_BREAK_GAP_RE.test(gap)) {
            markStrongDistinct(cur.cluster, other.cluster);
          }
          break;
        }
      }
      continue;
    }

    if (cur.insideQuotes) continue;

    // 2. Same-sentence coordination or direct interaction verb between two narrative mentions
    if (prevNarrative !== null && prevNarrative.cluster !== cur.cluster) {
      const gapLen = cur.start - prevNarrative.end;
      if (gapLen >= 0 && gapLen <= 80) {
        const gap = text.slice(prevNarrative.end, cur.start);
        if (!/[.!?\n"\u201C\u201D]/.test(gap)) {
          if (COORDINATION_GAP_RE.test(gap) || INTERACTION_VERB_GAP_RE.test(gap)) {
            markStrongDistinct(prevNarrative.cluster, cur.cluster);
          }
        }
      }
    }
    prevNarrative = cur;

    // 3. Adjacent dialogue turns in the same scene (back-and-forth speakers)
    if (cur.hasSpeechVerb) {
      if (prevSpeaker !== null && prevSpeaker.cluster !== cur.cluster) {
        const gapLen = cur.start - prevSpeaker.end;
        if (gapLen >= 0 && gapLen <= 400) {
          const gap = text.slice(prevSpeaker.end, cur.start);
          if (
            !SCENE_BREAK_GAP_RE.test(gap) &&
            gap.includes('\n') &&
            /["\u201C\u201D]/.test(gap)
          ) {
            markDistinct(prevSpeaker.cluster, cur.cluster);
          }
        }
      }
      prevSpeaker = cur;
    }
  }

  return { distinct, strongDistinct };
}

function getFullNameMentionCount(cluster: CharacterCluster): number {
  let total = 0;
  for (const entry of cluster.surfaceCounts.values()) {
    if (entry.hasFullName) {
      total += entry.count;
    }
  }
  return total;
}

function getTitledSurnameOnlyWord(cluster: CharacterCluster): string | null {
  if (cluster.givens.size > 0 || cluster.titles.size === 0 || cluster.rolePhrases.size > 0) {
    return null;
  }
  if (cluster.surnames.size === 1) {
    return cluster.surnames.values().next().value ?? null;
  }
  if (cluster.surnames.size === 0 && cluster.singleWords.size === 1) {
    const word = cluster.singleWords.values().next().value ?? null;
    if (word !== null && !isKnownGivenWord(word)) {
      return word;
    }
  }
  return null;
}

function getClusterGivenCandidates(cluster: CharacterCluster): string[] {
  const words: string[] = [];
  for (const g of cluster.givens) {
    words.push(g);
  }
  const allowsGivenSingleWord =
    cluster.titles.size === 0 ||
    Array.from(cluster.titles).some((t) => GIVEN_NAME_COMPATIBLE_TITLES.has(t));
  if (allowsGivenSingleWord) {
    for (const w of cluster.singleWords) {
      if (!cluster.surnames.has(w) && !words.includes(w)) {
        words.push(w);
      }
    }
  }
  return words;
}

function wasIntroducedByBareSingleWord(cluster: CharacterCluster): boolean {
  const firstEntry = cluster.surfaceCounts.values().next().value;
  if (!firstEntry) return false;
  return firstEntry.wordCount === 1 && !firstEntry.hasTitle && !firstEntry.hasFullName && !firstEntry.isRolePhrase;
}

function mergePromotedOrLinkedClusters(
  keep: CharacterCluster,
  drop: CharacterCluster,
  distinctPairs: Map<CharacterCluster, Set<CharacterCluster>>,
  absorbedInto: Map<CharacterCluster, CharacterCluster>,
  clusters: CharacterCluster[],
): void {
  const keepHadSurname = keep.surnames.size > 0;
  const dropHadSurname = drop.surnames.size > 0;
  const dropSnapshots = drop.snapshots.slice();
  const nameBefore = chooseClusterMainName(keep);
  const genderBefore = getEffectiveClusterGender(keep);
  const dropPromotedAt = Number.isFinite(drop.promotedAtOffset)
    ? drop.promotedAtOffset
    : drop.firstAppearanceOffset;
  absorbUnpromotedCluster(keep, drop);
  if (drop.promoted && drop.promotedAtOffset < keep.promotedAtOffset) {
    keep.promotedAtOffset = drop.promotedAtOffset;
  }
  const genderAfter = getEffectiveClusterGender(keep);
  const nameAfter = chooseClusterMainName(keep);
  if (!keepHadSurname && dropHadSurname && dropSnapshots.length > 0) {
    // When a bare-first-name cluster absorbs a full-name cluster, transition snapshots
    // to the full-name cluster's snapshots once the full-name cluster is established.
    const firstDropOffset = dropSnapshots[0]!.offset;
    const cutoffIdx = keep.snapshots.findIndex((s) => s.offset >= firstDropOffset);
    if (cutoffIdx >= 0) {
      keep.snapshots.splice(cutoffIdx, keep.snapshots.length - cutoffIdx, ...dropSnapshots);
    } else {
      keep.snapshots.push(...dropSnapshots);
    }
  } else if (
    nameAfter !== nameBefore ||
    (genderBefore === 'unknown' && genderAfter !== 'unknown')
  ) {
    const lastSnapOffset =
      keep.snapshots.length > 0 ? keep.snapshots[keep.snapshots.length - 1]!.offset : 0;
    const snapOffset = Math.max(
      keep.lastAppearanceOffset,
      dropPromotedAt,
      lastSnapOffset,
    );
    recordClusterSnapshot(keep, snapOffset);
  }

  // Propagate scene-distinctness constraints from drop to keep so transitive merges stay safe
  const dropDistinct = distinctPairs.get(drop);
  if (dropDistinct) {
    let keepDistinct = distinctPairs.get(keep);
    if (!keepDistinct) {
      keepDistinct = new Set<CharacterCluster>();
      distinctPairs.set(keep, keepDistinct);
    }
    for (const other of dropDistinct) {
      if (other !== keep) {
        keepDistinct.add(other);
        const otherSet = distinctPairs.get(other);
        if (otherSet) {
          otherSet.delete(drop);
          otherSet.add(keep);
        }
      }
    }
    distinctPairs.delete(drop);
  }

  absorbedInto.set(drop, keep);
  const idx = clusters.indexOf(drop);
  if (idx >= 0) {
    clusters.splice(idx, 1);
  }
}

function hasParentCoupleForSurname(
  promoted: readonly CharacterCluster[],
  surname: string,
  absorbedInto: ReadonlyMap<CharacterCluster, CharacterCluster>,
): boolean {
  let hasMaleSenior = false;
  let hasFemaleMarried = false;
  for (const c of promoted) {
    if (absorbedInto.has(c)) continue;
    const cSurname = getTitledSurnameOnlyWord(c);
    if (cSurname !== surname && !c.surnames.has(surname)) continue;
    if (c.titles.has('mr') || c.titles.has('lord') || c.titles.has('sir')) {
      hasMaleSenior = true;
    }
    if (
      c.titleGroup === 'female-married' ||
      c.titles.has('mrs') ||
      c.titles.has('lady') ||
      c.titles.has('madame')
    ) {
      hasFemaleMarried = true;
    }
  }
  return hasMaleSenior && hasFemaleMarried;
}

function countSameGenderPromotedWithSurname(
  promoted: readonly CharacterCluster[],
  surname: string,
  gender: InferredGender,
  absorbedInto: ReadonlyMap<CharacterCluster, CharacterCluster>,
  referenceCluster?: CharacterCluster,
): number {
  let count = 0;
  for (const c of promoted) {
    if (absorbedInto.has(c)) continue;
    const cSurname = getTitledSurnameOnlyWord(c);
    if (cSurname !== surname && !c.surnames.has(surname)) continue;
    if (
      referenceCluster &&
      c !== referenceCluster &&
      referenceCluster.titles.size > 0 &&
      c.titles.size > 0 &&
      hasTitleConflict(referenceCluster.titles, c.titles, false, true)
    ) {
      continue;
    }
    const g = getEffectiveClusterGender(c);
    if (gender === 'unknown' || g === gender || g === 'unknown') {
      count += 1;
    }
  }
  return count;
}

function hasMissGivenNameSurface(cluster: CharacterCluster): boolean {
  for (const entry of cluster.surfaceCounts.values()) {
    if (entry.hasTitle && !entry.hasFullName && entry.wordCount === 2) {
      const parts = entry.display.toLowerCase().split(' ');
      if (parts[0] === 'miss' && parts[1] && cluster.givens.has(parts[1])) {
        return true;
      }
    }
  }
  return false;
}

function hasTitledFullNameSurface(cluster: CharacterCluster): boolean {
  for (const entry of cluster.surfaceCounts.values()) {
    if (entry.hasFullName && entry.hasTitle) {
      return true;
    }
  }
  return false;
}

function reconcileSplitClusters(
  clusters: CharacterCluster[],
  rawMentions: readonly RawMentionEntry[],
  explicitAliasLinks: readonly (readonly [CharacterCluster, CharacterCluster])[],
  absorbedInto: Map<CharacterCluster, CharacterCluster>,
  text: string,
): void {
  const { distinct: distinctPairs, strongDistinct: strongDistinctPairs } = buildSceneDistinctPairs(
    text,
    rawMentions,
  );

  const resolveActive = (c: CharacterCluster): CharacterCluster => {
    let cur = c;
    while (absorbedInto.has(cur)) {
      cur = absorbedInto.get(cur)!;
    }
    return cur;
  };

  const areDistinct = (a: CharacterCluster, b: CharacterCluster): boolean =>
    distinctPairs.get(a)?.has(b) === true;

  const areStronglyDistinct = (a: CharacterCluster, b: CharacterCluster): boolean =>
    strongDistinctPairs.get(a)?.has(b) === true;

  const chooseKeepDrop = (
    a: CharacterCluster,
    b: CharacterCluster,
  ): [CharacterCluster, CharacterCluster] => {
    if (a.promoted !== b.promoted) {
      return a.promoted ? [a, b] : [b, a];
    }
    if (a.promotedAtOffset !== b.promotedAtOffset) {
      return a.promotedAtOffset < b.promotedAtOffset ? [a, b] : [b, a];
    }
    return a.firstAppearanceOffset <= b.firstAppearanceOffset ? [a, b] : [b, a];
  };

  // Pass 1: Explicit aliases introduced in the text ("X, whom everyone called Y", "known as Y")
  for (const [rawA, rawB] of explicitAliasLinks) {
    const a = resolveActive(rawA);
    const b = resolveActive(rawB);
    if (a === b) continue;
    if (!a.promoted && !b.promoted) continue;
    if (areDistinct(a, b)) continue;
    const genderA = getEffectiveClusterGender(a);
    const genderB = getEffectiveClusterGender(b);
    if (genderA !== 'unknown' && genderB !== 'unknown' && genderA !== genderB) continue;
    if (!areTitleGroupsCompatible(a.titleGroup, b.titleGroup)) continue;
    const [keep, drop] = chooseKeepDrop(a, b);
    mergePromotedOrLinkedClusters(keep, drop, distinctPairs, absorbedInto, clusters);
  }

  // Pass 2: First name alone (or Title + First name) vs Full name (exact given-name match first,
  // then unique diminutive match when no exact match exists)
  let changed = true;
  while (changed) {
    changed = false;
    const promoted = clusters.filter((c) => c.promoted);
    for (const a of promoted) {
      if (absorbedInto.has(a)) continue;
      if (a.surnames.size > 0 || a.rolePhrases.size > 0) continue;
      const aGivens = getClusterGivenCandidates(a);
      if (aGivens.length === 0) continue;

      const exactCandidates = promoted.filter((b) => {
        if (b === a || absorbedInto.has(b)) return false;
        if (b.surnames.size === 0 || b.givens.size === 0) return false;
        if (!areClustersCompatible(a, b)) return false;
        return aGivens.some((w) => b.givens.has(w));
      });

      if (exactCandidates.length === 1) {
        const target = exactCandidates[0]!;
        if (!areDistinct(a, target)) {
          const [keep, drop] = chooseKeepDrop(a, target);
          mergePromotedOrLinkedClusters(keep, drop, distinctPairs, absorbedInto, clusters);
          changed = true;
          break;
        }
      }
    }
  }

  // Pass 3: Title + Surname vs Full name (respecting #234's shared-surname, parent/child, and gender guards)
  changed = true;
  while (changed) {
    changed = false;
    const promoted = clusters.filter((c) => c.promoted);
    for (const a of promoted) {
      if (absorbedInto.has(a)) continue;
      const surname = getTitledSurnameOnlyWord(a);
      if (surname === null) continue;

      // Guard against multi-member families sharing a surname (#234):
      // - For parent/senior titles (Mr./Mrs./Lady/Sir/Lord), skip when a parent couple exists
      //   or when more than two same-gender promoted clusters share this surname.
      // - For unmarried titles (Miss), exclude incompatible married-female (Mrs.) clusters from
      //   the count, and skip when a parent couple exists and the candidate uses the younger-sister
      //   "Miss <FirstName>" form.
      const genderA = getEffectiveClusterGender(a);
      const isParentCouple = hasParentCoupleForSurname(promoted, surname, absorbedInto);
      const isUnmarriedMiss = a.titleGroup === 'female-unmarried';
      const aHasMarriedFemaleTitle = Array.from(a.titles).some((t) => MARRIED_FEMALE_TITLES.has(t));
      const sameGenderCount = countSameGenderPromotedWithSurname(
        promoted,
        surname,
        genderA,
        absorbedInto,
        a,
      );
      const totalPromotedWithSurname = promoted.filter(
        (c) =>
          !absorbedInto.has(c) &&
          (c.surnames.has(surname) || getTitledSurnameOnlyWord(c) === surname),
      ).length;
      const hasDistinctMarriedWifeWithHusbandGiven = promoted.some(
        (c) => !absorbedInto.has(c) && c.surnames.has(surname) && c.husbandGivens.size > 0,
      );
      const isSoleMaleCouple =
        a.titleGroup === 'male' &&
        a.titles.has('mr') &&
        sameGenderCount === 2 &&
        !hasDistinctMarriedWifeWithHusbandGiven;
      if (!isUnmarriedMiss) {
        if (sameGenderCount > 2) continue;
        if (
          isParentCouple &&
          !(aHasMarriedFemaleTitle && sameGenderCount === 2) &&
          !isSoleMaleCouple
        ) {
          continue;
        }
      }

      // All compatible promoted clusters sharing this surname (checked BEFORE scene filter so
      // two same-surname family members remain ambiguous).
      const compatibleWithSurname = promoted.filter(
        (c) => c !== a && !absorbedInto.has(c) && c.surnames.has(surname) && areClustersCompatible(a, c),
      );
      if (compatibleWithSurname.length !== 1) continue;

      const b = compatibleWithSurname[0]!;
      if (b.givens.size === 0 || areDistinct(a, b)) continue;
      if (
        isParentCouple &&
        isSoleMaleCouple &&
        (!b.titles.has('mr') || (totalPromotedWithSurname > 3 && wasIntroducedByBareSingleWord(b)))
      ) {
        continue;
      }
      if ((isUnmarriedMiss || aHasMarriedFemaleTitle) && isParentCouple && hasMissGivenNameSurface(b)) {
        continue;
      }

      // Require confirmed matching gender when the title implies a gender
      const genderB = getEffectiveClusterGender(b);
      if (genderA !== 'unknown' && genderB !== genderA) continue;

      // Do not merge a married-female title ("Mrs. X", "Lady X") into an untitled cluster
      // that was introduced by bare first name alone (often daughter vs mother) unless
      // the full name is corroborated (>= 2 mentions) and either no other family member shares
      // the surname or the married-female cluster appeared first as the sole female with that surname.
      const sharesTitle = Array.from(a.titles).some((t) => b.titles.has(t));
      const isSoleFemaleWifePair =
        aHasMarriedFemaleTitle &&
        sameGenderCount === 2 &&
        getFullNameMentionCount(b) >= 2 &&
        !hasMissGivenNameSurface(b) &&
        a.firstAppearanceOffset < b.firstAppearanceOffset;
      if (
        aHasMarriedFemaleTitle &&
        !sharesTitle &&
        b.titles.size === 0 &&
        wasIntroducedByBareSingleWord(b) &&
        (totalPromotedWithSurname > 2 || getFullNameMentionCount(b) < 2) &&
        !isSoleFemaleWifePair
      ) {
        continue;
      }
      if (isParentCouple && aHasMarriedFemaleTitle && !isSoleFemaleWifePair) {
        continue;
      }

      // Reverse unambiguity: ensure b does not have multiple compatible surname-only titled clusters
      // (e.g. "Miss Mercer" + "Mrs. Mercer" + "Abigail Mercer").
      const compatibleTitledForB = promoted.filter((other) => {
        if (other === b || absorbedInto.has(other)) return false;
        const otherSurname = getTitledSurnameOnlyWord(other);
        return otherSurname === surname && areClustersCompatible(other, b);
      });
      if (compatibleTitledForB.length !== 1) continue;

      // Require either corroborated full-name mentions (>= 2), an explicit titled full name
      // (e.g. "Miss Clara Vance", "Lady Elena Sterling"), or sole-surname-holder uniqueness
      // (only `a` and `b` carry this surname across all promoted clusters, with a known given name,
      // at least 1 full-name mention, and either a non-bare introduction or a male titled cluster
      // established prior to the later full-name/first-name introduction).
      const isSoleSurnamePair =
        totalPromotedWithSurname === 2 &&
        b.hasKnownGivenName &&
        getFullNameMentionCount(b) >= 1 &&
        (!wasIntroducedByBareSingleWord(b) ||
          (a.firstAppearanceOffset < b.firstAppearanceOffset && a.titleGroup === 'male'));
      if (getFullNameMentionCount(b) < 2 && !hasTitledFullNameSurface(b) && !isSoleSurnamePair) {
        continue;
      }

      const [keep, drop] = chooseKeepDrop(a, b);
      mergePromotedOrLinkedClusters(keep, drop, distinctPairs, absorbedInto, clusters);
      changed = true;
      break;
    }
  }

  // Pass 3b: Bare surname alone -> unique full-name cluster carrying that surname.
  // Never merges when two or more promoted clusters share the surname (family members).
  changed = true;
  while (changed) {
    changed = false;
    const promoted = clusters.filter((c) => c.promoted);
    for (const a of promoted) {
      if (absorbedInto.has(a)) continue;
      if (
        a.titles.size > 0 ||
        a.givens.size > 0 ||
        a.surnames.size > 0 ||
        a.rolePhrases.size > 0 ||
        a.singleWords.size !== 1
      ) {
        continue;
      }
      const word = a.singleWords.values().next().value;
      if (!word || isKnownGivenWord(word)) continue;

      const allSurnameHolders = promoted.filter(
        (c) =>
          c !== a &&
          !absorbedInto.has(c) &&
          (c.surnames.has(word) || getTitledSurnameOnlyWord(c) === word),
      );
      if (allSurnameHolders.length !== 1) continue;

      const b = allSurnameHolders[0]!;
      const genderA = getEffectiveClusterGender(a);
      const genderB = getEffectiveClusterGender(b);
      const bIsFemale =
        genderB === 'female' ||
        b.titleGroup === 'female-married' ||
        b.titleGroup === 'female-unmarried' ||
        b.titleGroup === 'female-any';
      if (
        b.givens.size === 0 ||
        getFullNameMentionCount(b) < 2 ||
        !areClustersCompatible(a, b) ||
        areDistinct(a, b) ||
        (bIsFemale && genderA !== 'female')
      ) {
        continue;
      }

      const [keep, drop] = chooseKeepDrop(a, b);
      mergePromotedOrLinkedClusters(keep, drop, distinctPairs, absorbedInto, clusters);
      changed = true;
      break;
    }
  }

  // Pass 4: Definite-article titled-name cluster ("the Countess Vance") -> exact titled cluster ("Countess Vance")
  const promotedAfterPass3 = clusters.filter((c) => c.promoted);
  for (const a of promotedAfterPass3) {
    if (absorbedInto.has(a) || a.rolePhrases.size === 0) continue;
    for (const phrase of a.rolePhrases) {
      if (!phrase.startsWith('the ')) continue;
      const bare = phrase.slice(4);
      const parts = bare.split(' ');
      if (parts.length < 2 || !HONORIFIC_GROUPS.has(parts[0]!) || COMMONER_TITLES.has(parts[0]!)) continue;
      const exactTargets = promotedAfterPass3.filter(
        (b) =>
          b !== a &&
          !absorbedInto.has(b) &&
          b.normalizedKeys.has(bare) &&
          areClustersCompatible(a, b) &&
          !areDistinct(a, b),
      );
      if (exactTargets.length === 1) {
        const [keep, drop] = chooseKeepDrop(a, exactTargets[0]!);
        mergePromotedOrLinkedClusters(keep, drop, distinctPairs, absorbedInto, clusters);
        break;
      }
    }
  }

  // Helper: identify promoted pure-role clusters ("the Captain", "the warden") that have no proper name tokens
  const isPureRoleCluster = (c: CharacterCluster): boolean =>
    c.rolePhrases.size > 0 &&
    c.surnames.size === 0 &&
    c.givens.size === 0 &&
    c.singleWords.size === 0;

  const isProperNameCluster = (c: CharacterCluster): boolean =>
    c.surnames.size > 0 || c.givens.size > 0 || c.singleWords.size > 0;

  // Pass 5: Explicit post-nominal role-appositive and copular role-predicate reconciliation
  // ("Mr. Harlan, the harbor-master, ...", "Harlan the warden", "Toby was a cabin-boy").
  // Links a promoted pure-role cluster only when it maps unambiguously to a single promoted proper-name
  // cluster in the reader's prefix text and passes gender/title compatibility and scene-distinctness.
  const promotedAfterPass4 = clusters.filter((c) => c.promoted && !absorbedInto.has(c));
  const roleByHeadWord = new Map<string, { cluster: CharacterCluster; isCapitalized: boolean }>();
  const ambiguousHeadWords = new Set<string>();
  for (const c of promotedAfterPass4) {
    if (!isPureRoleCluster(c)) continue;
    let isCap = false;
    for (const entry of c.surfaceCounts.values()) {
      if (entry.isRolePhrase && /^the\s+[A-Z\u00C0-\u00DE]/.test(entry.display)) {
        isCap = true;
        break;
      }
    }
    for (const phrase of c.rolePhrases) {
      if (!phrase.startsWith('the ')) continue;
      const head = phrase.slice(4);
      if (!head || head.includes(' ')) continue;
      if (ULTRA_GENERIC_ROLE_NOUNS.has(head)) continue;
      if (head.endsWith('s') && !isKnownRoleNoun(head) && !HONORIFIC_GROUPS.has(head)) continue;
      if (!isKnownRoleNoun(head) && !HONORIFIC_GROUPS.has(head) && !isCap) continue;
      const existing = roleByHeadWord.get(head);
      if (existing && existing.cluster !== c) {
        ambiguousHeadWords.add(head);
      } else {
        roleByHeadWord.set(head, { cluster: c, isCapitalized: isCap });
      }
    }
  }
  for (const head of ambiguousHeadWords) {
    roleByHeadWord.delete(head);
  }

  if (roleByHeadWord.size > 0) {
    const APPOSITIVE_STOP_WORDS = new Set<string>([
      'of', 'at', 'in', 'for', 'from', 'to', 'with', 'by', 'on', 'about', 'near',
      'who', 'whom', 'whose', 'which', 'that', 'where', 'when', 'while', 'as',
      'and', 'or', 'but', 'nor', 'yet', 'so',
      'is', 'are', 'was', 'were', 'be', 'been', 'being', 'had', 'has', 'have',
      'did', 'do', 'does', 'could', 'would', 'should', 'might', 'may', 'must', 'will', 'shall',
      'said', 'asked', 'replied', 'answered', 'cried', 'whispered', 'murmured', 'muttered',
      'laughed', 'smiled', 'looked', 'turned', 'stood', 'sat', 'walked', 'came', 'went',
    ]);
    const LIST_CONTINUATION_RE = /^\s*(?:,\s*(?:[Aa]nd|[Oo]r)\b|,\s*[A-Z\u00C0-\u00DE]|(?:[Aa]nd|[Oo]r)\s+(?:[A-Z\u00C0-\u00DE]|[Tt]he\b))/;
    const APPOSITIVE_CLOSE_RE = /^(?:\s*$|\s*,\s*[a-z\u00DF-\u00FF])/;
    const PP_EXTENSION_RE = /^(?:\s+(?:of|at|in|for|from)\s+(?:the\s+)?[A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*(?:\s+[A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*)?){0,2}/i;

    const roleLinks = new Map<CharacterCluster, Map<CharacterCluster, number>>();
    const recordRoleLink = (
      roleCluster: CharacterCluster,
      nameCluster: CharacterCluster,
      offset: number,
    ): void => {
      let targetMap = roleLinks.get(roleCluster);
      if (!targetMap) {
        targetMap = new Map<CharacterCluster, number>();
        roleLinks.set(roleCluster, targetMap);
      }
      const prevOffset = targetMap.get(nameCluster);
      if (prevOffset === undefined || offset < prevOffset) {
        targetMap.set(nameCluster, offset);
      }
    };

    const extractHeadFromNp = (rawNp: string): string | null => {
      const words = rawNp.trim().split(/\s+/);
      const npWords: string[] = [];
      for (const w of words) {
        const lower = w.toLowerCase();
        if (APPOSITIVE_STOP_WORDS.has(lower)) break;
        npWords.push(lower);
        if (npWords.length >= 3) break;
      }
      if (npWords.length === 0) return null;
      return npWords[npWords.length - 1] ?? null;
    };

    for (const m of rawMentions) {
      if (m.isPossessive || m.isVocative) continue;
      const nameCluster = resolveActive(m.cluster);
      if (!nameCluster.promoted || absorbedInto.has(nameCluster) || !isProperNameCluster(nameCluster)) {
        continue;
      }

      // Same-paragraph window after the proper-name mention (stop at paragraph break, quote, or clause break)
      const rawAfter = text.slice(m.end, Math.min(text.length, m.end + 112));
      const afterCut = rawAfter.search(/(?:\r?\n[ \t]*\r?\n)|["\u201C\u201D.!?;:]/);
      const afterLine = (afterCut >= 0 ? rawAfter.slice(0, afterCut) : rawAfter).replace(/\r?\n/g, ' ');

      // Pattern 5a: Post-nominal comma appositive ("Mr. Harlan, the harbor-master, was...")
      const postCommaMatch = /^,\s+the\s+([A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*(?:\s+[A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*){0,2})/.exec(
        afterLine,
      );
      if (postCommaMatch) {
        const head = extractHeadFromNp(postCommaMatch[1]!);
        const roleInfo = head !== null ? roleByHeadWord.get(head) : undefined;
        if (roleInfo) {
          const headIdxInMatch = postCommaMatch[0].toLowerCase().lastIndexOf(head!);
          const afterHead = afterLine.slice(headIdxInMatch + head!.length);
          const ppMatch = PP_EXTENSION_RE.exec(afterHead);
          const afterAppositive = afterHead.slice(ppMatch ? ppMatch[0].length : 0);
          if (APPOSITIVE_CLOSE_RE.test(afterAppositive) && !LIST_CONTINUATION_RE.test(afterAppositive)) {
            recordRoleLink(roleInfo.cluster, nameCluster, m.end);
          }
        }
      }

      if (m.insideQuotes) continue;

      // Pattern 5b: Direct epithet appositive without comma ("Harlan the warden", "Jack the Fox")
      const directApposMatch = /^\s+the\s+([A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*)(?=[,.;:!?\s]|$)/.exec(
        afterLine,
      );
      if (directApposMatch) {
        const head = directApposMatch[1]!.toLowerCase();
        const roleInfo = roleByHeadWord.get(head);
        if (
          roleInfo &&
          ((isKnownRoleNoun(head) && !ULTRA_GENERIC_ROLE_NOUNS.has(head)) || roleInfo.isCapitalized)
        ) {
          const afterAppositive = afterLine.slice(directApposMatch[0].length);
          if (!LIST_CONTINUATION_RE.test(afterAppositive)) {
            recordRoleLink(roleInfo.cluster, nameCluster, m.end);
          }
        }
      }

      // Pattern 5c: Definite copular role predicate ("Mr. Harlan was the warden")
      const copularMatch = /^\s+(?:was|is)\s+the\s+(?:[A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*\s+)?([A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*)(?=[,.;:!?\s]|$)/.exec(
        afterLine,
      );
      if (copularMatch) {
        const head = copularMatch[1]!.toLowerCase();
        const roleInfo = roleByHeadWord.get(head);
        if (roleInfo && isSpecificOccupationalRole(`the ${head}`)) {
          recordRoleLink(roleInfo.cluster, nameCluster, m.end);
        }
      }

      // Pattern 5d: Strict pre-nominal comma appositive ("the curator, Mr. Vance, who...")
      // Requires APPOSITIVE_CLOSE_RE after the proper name so fronted PPs ("to the magistrate, Mr. X said")
      // and comma lists ("the constable, X, Y, and Z") are never matched.
      if (APPOSITIVE_CLOSE_RE.test(afterLine) && !LIST_CONTINUATION_RE.test(afterLine)) {
        const rawBefore = text.slice(Math.max(0, m.start - 84), m.start);
        const beforeParts = rawBefore.split(/(?:\r?\n[ \t]*\r?\n)|["\u201C\u201D.!?;:]/);
        const beforeLine = (beforeParts[beforeParts.length - 1] ?? '').replace(/\r?\n/g, ' ');
        const preCommaMatch = /(?:^|[^,\s]\s+)[Tt]he\s+([A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*(?:\s+[A-Za-z\u00C0-\u00FF][A-Za-z\u00C0-\u00FF'-]*){0,2}),\s*$/.exec(
          beforeLine,
        );
        if (preCommaMatch) {
          const head = extractHeadFromNp(preCommaMatch[1]!);
          const roleInfo = head !== null ? roleByHeadWord.get(head) : undefined;
          if (roleInfo) {
            recordRoleLink(roleInfo.cluster, nameCluster, m.end);
          }
        }
      }
    }

    for (const [rawRole, rawTargetMap] of roleLinks.entries()) {
      const roleCluster = resolveActive(rawRole);
      if (absorbedInto.has(roleCluster) || !isPureRoleCluster(roleCluster)) continue;
      const resolvedTargets = new Map<CharacterCluster, number>();
      for (const [t, offset] of rawTargetMap.entries()) {
        const rt = resolveActive(t);
        if (rt !== roleCluster && rt.promoted && !absorbedInto.has(rt)) {
          const prevOffset = resolvedTargets.get(rt);
          if (prevOffset === undefined || offset < prevOffset) {
            resolvedTargets.set(rt, offset);
          }
        }
      }
      if (resolvedTargets.size !== 1) continue;
      const [target, linkOffset] = resolvedTargets.entries().next().value!;
      if (areClustersCompatible(roleCluster, target) && !areStronglyDistinct(roleCluster, target)) {
        const [keep, drop] = chooseKeepDrop(roleCluster, target);
        const nameBefore = chooseClusterMainName(keep);
        const snapOffset = Math.max(keep.firstAppearanceOffset, linkOffset);
        mergePromotedOrLinkedClusters(keep, drop, distinctPairs, absorbedInto, clusters);
        const nameAfter = chooseClusterMainName(keep);
        if (nameAfter !== nameBefore) {
          const newGender = getEffectiveClusterGender(keep);
          const newIsDemographicRole = isLowercaseDemographicRoleCluster(keep);
          const cutoffIdx = keep.snapshots.findIndex((s) => s.offset >= snapOffset);
          if (cutoffIdx >= 0) {
            keep.snapshots.splice(cutoffIdx, keep.snapshots.length - cutoffIdx, {
              offset: snapOffset,
              speakerName: nameAfter,
              gender: newGender,
              isDemographicRole: newIsDemographicRole,
            });
          } else {
            keep.snapshots.push({
              offset: snapOffset,
              speakerName: nameAfter,
              gender: newGender,
              isDemographicRole: newIsDemographicRole,
            });
          }
        }
      }
    }
  }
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
  const rawMentions: RawMentionEntry[] = [];
  const explicitAliasLinks: Array<readonly [CharacterCluster, CharacterCluster]> = [];
  const seenLowercase = new Set<string>();
  const knownCandidateWords = new Set<string>();
  const knownTitledOrSurnameWords = new Set<string>();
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

  function registerMention(mention: ParsedMention): CharacterCluster {
    for (const w of mention.nameWords) {
      knownCandidateWords.add(w);
    }
    if (mention.surname !== null && (mention.title !== null || isKnownGivenWord(mention.given))) {
      knownTitledOrSurnameWords.add(mention.surname);
    } else if (
      mention.title !== null &&
      mention.singleWord !== null &&
      !isKnownGivenWord(mention.singleWord)
    ) {
      knownTitledOrSurnameWords.add(mention.singleWord);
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
        const mentionGenderForFull = inferGenderFromNameWords(
          mention.titleGroup,
          mention.given,
          null,
          null,
        );
        const hasMarriedFemaleSameSurname = clusters.some(
          (c) =>
            c.titles.has('mrs') &&
            (c.surnames.has(mention.surname!) || c.singleWords.has(mention.surname!)),
        );
        const surnamePartialMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            !(
              mentionGenderForFull === 'male' &&
              hasMarriedFemaleSameSurname &&
              c.givens.size === 0 &&
              c.titles.has('mr')
            ) &&
            (c.surnames.has(mention.surname!) ||
              (c.singleWords.has(mention.surname!) &&
                c.givens.size === 0 &&
                !(mentionGenderForFull === 'female' && c.titles.size === 0))),
        );
        const hasBlockedMrsConflict =
          mention.title === null &&
          mentionGenderForFull === 'female' &&
          surnamePartialMatches.length === 1 &&
          surnamePartialMatches[0]!.titleGroup === 'female-unmarried' &&
          clusters.some(
            (c) =>
              c.promoted &&
              c.givens.size === 0 &&
              c.titles.has('mrs') &&
              mention.start - c.lastAppearanceOffset <= 250 &&
              (c.surnames.has(mention.surname!) || c.singleWords.has(mention.surname!)),
          );
        const hasMarriedGivenConflict =
          mention.title === null &&
          mentionGenderForFull === 'female' &&
          surnamePartialMatches.length === 1 &&
          surnamePartialMatches[0]!.titleGroup === 'female-unmarried' &&
          surnamePartialMatches[0]!.givens.size === 0 &&
          clusters.some(
            (c) =>
              c.promoted &&
              c.givens.has(mention.given!) &&
              c.surnames.size > 0 &&
              !c.surnames.has(mention.surname!),
          );
        const primaryGivenPartialMatches = givenPartialMatches.filter(
          (c) =>
            c.givens.has(mention.given!) ||
            (c.singleWords.has(mention.given!) &&
              c.surnames.size === 0 &&
              chooseClusterMainName(c).toLowerCase() === mention.given!),
        );
        const isUnambiguousSurnameMatch =
          surnamePartialMatches.length === 1 && !hasBlockedMrsConflict && !hasMarriedGivenConflict;
        if (primaryGivenPartialMatches.length > 0) {
          matched = pickBestCluster(primaryGivenPartialMatches);
        } else if (isUnambiguousSurnameMatch) {
          matched = surnamePartialMatches[0]!;
        } else if (surnamePartialMatches.length === 0 && givenPartialMatches.length > 0) {
          matched = pickBestCluster(givenPartialMatches);
        }

        const absorbCandidates = Array.from(
          new Set([
            ...givenPartialMatches,
            ...(isUnambiguousSurnameMatch ? surnamePartialMatches : []),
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
      // 4a. Match by surname first (most common: "Mr. Novak", "Miss Vance", "Mrs. Julian Mercer").
      // Keep promoted Mrs. <HusbandGiven> <Surname> separate from bare Mrs. <Surname> during streaming.
      const mentionHasHusbandGiven = mention.husbandGiven !== null;
      const isMissSurnameMention = mention.given === null && mention.title === 'miss';
      const isMrSurnameMention = mention.given === null && mention.title === 'mr';
      const hasOtherPromotedUnmarriedFemaleSameSurname = (c: CharacterCluster): boolean =>
        clusters.some(
          (other) =>
            other !== c &&
            other.promoted &&
            other.titleGroup !== 'female-married' &&
            getEffectiveClusterGender(other) === 'female' &&
            (other.surnames.has(word) || other.singleWords.has(word)),
        );
      const hasOtherPromotedMaleSameSurname = (c: CharacterCluster): boolean =>
        clusters.some(
          (other) =>
            other !== c &&
            other.promoted &&
            getEffectiveClusterGender(other) === 'male' &&
            (other.surnames.has(word) || other.singleWords.has(word)),
        );
      const hasPromotedMarriedFemaleSameSurname = clusters.some(
        (other) =>
          other.promoted &&
          other.titles.has('mrs') &&
          (other.surnames.has(word) || other.singleWords.has(word)),
      );
      const surnameMatches = clusters.filter(
        (c) =>
          isClusterCompatibleWithMention(c, mention) &&
          !(
            c.promoted &&
            (c.husbandGivens.size > 0) !== mentionHasHusbandGiven &&
            (c.titleGroup === 'female-married' || mention.titleGroup === 'female-married')
          ) &&
          !(
            isMissSurnameMention &&
            c.promoted &&
            c.givens.size > 0 &&
            (hasMissGivenNameSurface(c) ||
              (wasIntroducedByBareSingleWord(c) && hasOtherPromotedUnmarriedFemaleSameSurname(c)))
          ) &&
          !(
            isMrSurnameMention &&
            c.promoted &&
            c.titles.size === 0 &&
            !c.singleWords.has(word) &&
            wasIntroducedByBareSingleWord(c) &&
            (hasOtherPromotedMaleSameSurname(c) || hasPromotedMarriedFemaleSameSurname)
          ) &&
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

      // 4b. For titles that commonly precede given names ("Miss Clara", "Lady Mara", "Sir Alden").
      // Never let a female title ("Miss Vance", "Miss Mercer") absorb an untitled bare-surname
      // cluster unless the word is a known given name or an established given name on that cluster.
      if (
        matched === null &&
        surnameMatches.length === 0 &&
        mention.singleWord !== null &&
        GIVEN_NAME_COMPATIBLE_TITLES.has(mention.title)
      ) {
        const isFemaleTitleFor4b =
          mention.titleGroup === 'female-married' ||
          mention.titleGroup === 'female-unmarried' ||
          mention.titleGroup === 'female-any';
        const givenMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            (clusterHasGivenMatch(c, word) ||
              (clusterHasSingleWordMatch(c, word) &&
                (!isFemaleTitleFor4b ||
                  isKnownGivenWord(word) ||
                  c.givens.has(word) ||
                  getEffectiveClusterGender(c) === 'female'))),
        );
        matched = pickBestCluster(givenMatches);
      }

      // 4c. Match untitled single-word surname cluster (e.g. "Novak" seen before "Mr. Novak").
      // Never let a female title ("Mrs. Vance", "Miss Vance", "Madame Vance") absorb an
      // untitled bare-surname cluster (which represents a male relative or family surname).
      const isFemaleTitle =
        mention.titleGroup === 'female-married' ||
        mention.titleGroup === 'female-unmarried' ||
        mention.titleGroup === 'female-any';
      if (matched === null && surnameMatches.length === 0 && !isFemaleTitle) {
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
      // 5a. Match by given name or diminutive first (prefer exact given-name matches over diminutives).
      // Never match an untitled diminutive ("Sam", "Willie") into a knight/baronet "Sir <Given>" cluster ("Sir Samuel").
      // Also enforce gender compatibility when the single word is a strictly-gendered given name
      // (e.g. male "Christopher" must not match a confirmed-female unisex "Miss Kit" cluster).
      const singleWordGivenGender = inferGenderFromNameWords(null, null, word, null);
      const givenMatches = clusters.filter((c) => {
        if (!isClusterCompatibleWithMention(c, mention)) return false;
        if (singleWordGivenGender !== 'unknown') {
          const cGender = getEffectiveClusterGender(c);
          if (cGender !== 'unknown' && cGender !== singleWordGivenGender) return false;
        }
        if (c.titles.has('sir') || c.titles.has('father')) {
          return (
            c.givens.has(word) ||
            (c.singleWords.has(word) &&
              Array.from(c.titles).some((t) => GIVEN_NAME_COMPATIBLE_TITLES.has(t)))
          );
        }
        return (
          clusterHasGivenMatch(c, word) ||
          (clusterHasSingleWordMatch(c, word) &&
            (c.titles.size === 0 ||
              ((isKnownGivenWord(word) || c.givens.size > 0) &&
                Array.from(c.titles).some((t) => GIVEN_NAME_COMPATIBLE_TITLES.has(t)))))
        );
      });
      const exactGivenMatches = givenMatches.filter(
        (c) => c.givens.has(word) || c.singleWords.has(word),
      );
      matched = pickBestCluster(exactGivenMatches.length > 0 ? exactGivenMatches : givenMatches);

      // 5b. Match by surname (e.g., "Novak" -> "Mr. Novak" / "Julian Novak").
      // Prefer non-female-titled surname holders; only fall back to a female-titled cluster
      // when it is the sole promoted cluster holding that surname (never pick one female
      // member out of a multi-member family sharing that surname).
      if (matched === null) {
        const surnameMatches = clusters.filter(
          (c) =>
            isClusterCompatibleWithMention(c, mention) &&
            !Array.from(c.titles).some((t) => POST_NOMINAL_FEMALE_HONORIFICS.has(t)) &&
            (c.surnames.has(word) || c.singleWords.has(word)),
        );
        const hasMrSurnameHolder = surnameMatches.some((c) => c.titles.has('mr'));
        const nonFemaleTitled = surnameMatches.filter(
          (c) =>
            c.titleGroup !== 'female-married' &&
            c.titleGroup !== 'female-unmarried' &&
            c.titleGroup !== 'female-any' &&
            !(hasMrSurnameHolder && getEffectiveClusterGender(c) === 'female'),
        );
        if (nonFemaleTitled.length > 0) {
          matched = pickBestCluster(nonFemaleTitled);
        } else {
          const promotedWithSurname = clusters.filter(
            (c) => c.promoted && (c.surnames.has(word) || c.singleWords.has(word)),
          );
          let hasIncompatibleFamily = false;
          for (let i = 0; i < promotedWithSurname.length && !hasIncompatibleFamily; i += 1) {
            for (let j = i + 1; j < promotedWithSurname.length; j += 1) {
              if (!areClustersCompatible(promotedWithSurname[i]!, promotedWithSurname[j]!)) {
                hasIncompatibleFamily = true;
                break;
              }
            }
          }
          if (!hasIncompatibleFamily) {
            matched = pickBestCluster(surnameMatches);
          }
        }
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
        husbandGivens: new Set<string>(),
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
      hasSpeechVerb: mention.hasSpeechVerb,
      isVocative: mention.isVocative,
      cluster: targetCluster,
    });

    if (!mention.insideQuotes) {
      sentenceState.mentionCount += 1;
      sentenceState.subject =
        sentenceState.mentionCount === 1 && !mention.precededBySpatialPrep ? targetCluster : null;
    }

    return targetCluster;
  }

  function applyExplicitAliasIfPresent(targetCluster: CharacterCluster, afterEndIdx: number): number {
    const aliasMatch = matchExplicitAliasAfterMention(tokens, afterEndIdx);
    if (!aliasMatch) return afterEndIdx;
    const { aliasMention, nextIdx } = aliasMatch;

    // Respect gender and title-group compatibility before linking an explicit alias
    if (!areTitleGroupsCompatible(targetCluster.titleGroup, aliasMention.titleGroup)) {
      return afterEndIdx;
    }
    const targetGender = getEffectiveClusterGender(targetCluster);
    const aliasGender = inferGenderFromNameWords(
      aliasMention.titleGroup,
      aliasMention.given,
      aliasMention.singleWord,
      aliasMention.isRolePhrase ? aliasMention.normalizedKey : null,
    );
    if (targetGender !== 'unknown' && aliasGender !== 'unknown' && targetGender !== aliasGender) {
      return afterEndIdx;
    }

    for (const w of aliasMention.nameWords) {
      knownCandidateWords.add(w);
    }

    const existingOwner = clusters.find(
      (c) => c !== targetCluster && c.normalizedKeys.has(aliasMention.normalizedKey),
    );
    if (existingOwner) {
      explicitAliasLinks.push([targetCluster, existingOwner]);
    }

    addMentionToCluster(targetCluster, aliasMention);
    if (shouldPromoteCluster(targetCluster)) {
      promotedCounter += 1;
      targetCluster.promoted = true;
      targetCluster.promotedAtOffset = aliasMention.start;
      targetCluster.id = `char-${promotedCounter}`;
    }
    rawMentions.push({
      start: aliasMention.start,
      end: aliasMention.end,
      surface: aliasMention.surface,
      isPossessive: aliasMention.isPossessive,
      insideQuotes: aliasMention.insideQuotes,
      hasSpeechVerb: false,
      isVocative: false,
      cluster: targetCluster,
    });

    return nextIdx;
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
        const allowSingleNewlineRole =
          !next.paragraphBreakBefore &&
          (HONORIFIC_GROUPS.has(next.lower) || isKnownRoleNoun(next.lower));
        if (next.isWord && (!next.newlineBreakBefore || allowSingleNewlineRole)) {
          // "the Captain", "the Duchess", "the General", "the Night Watchman"
          const nextIsHonorificRole =
            HONORIFIC_GROUPS.has(next.lower) && GENERIC_ROLE_NOUNS.has(next.lower);
          if (isValidNameToken(next) && (nextIsHonorificRole || !STOPWORDS.has(next.lower))) {
            let endIdx = i + 2;
            const roleWords: string[] = [next.base];
            let hasPeerageOf = false;
            if (
              PEERAGE_OF_TITLES.has(next.lower) &&
              endIdx + 1 < tokens.length &&
              tokens[endIdx]!.isWord &&
              !tokens[endIdx]!.paragraphBreakBefore &&
              tokens[endIdx]!.lower === 'of' &&
              !tokens[endIdx]!.isCapitalized &&
              isValidNameToken(tokens[endIdx + 1]!) &&
              !tokens[endIdx + 1]!.paragraphBreakBefore &&
              !NON_PERSON_SUFFIXES.has(tokens[endIdx + 1]!.lower)
            ) {
              roleWords.push(tokens[endIdx]!.base, tokens[endIdx + 1]!.base);
              endIdx += 2;
              hasPeerageOf = true;
            }
            while (!hasPeerageOf && endIdx < tokens.length && roleWords.length < 2) {
              const cur = tokens[endIdx]!;
              if (
                cur.isWord &&
                !cur.paragraphBreakBefore &&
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
            const isKnownRole = hasPeerageOf || isKnownRoleNoun(lastLower);
            const hasSpeechVerb =
              isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE);
            const hasPersonSignalVerb = hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, endIdx);
            const hasRoleVerb = hasPersonSignalVerb || isNextTokenRoleVerb(tokens, endIdx);
            const surface = `the ${roleWords.join(' ')}`;
            const normKey = normalizeSurfaceKey(surface);
            const alreadyKnown = clusters.some((c) => c.normalizedKeys.has(normKey));

            const lastTok = tokens[endIdx - 1]!;
            const isPluralFamilyRole =
              !hasPeerageOf &&
              !isKnownRole &&
              isPluralizedFamilySurname(
                tokens,
                i + 1,
                lastLower,
                lastTok.isPossessive,
                knownTitledOrSurnameWords,
              );

            if (
              !NON_PERSON_SUFFIXES.has(lastLower) &&
              !COLLECTIVE_GROUP_NOUNS.has(lastLower) &&
              !isPluralFamilyRole &&
              (isKnownRole || hasRoleVerb || alreadyKnown)
            ) {
              const canonTitle =
                !hasPeerageOf && HONORIFIC_GROUPS.has(lastLower) ? canonicalizeTitle(lastLower) : null;
              const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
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
            const followedByProperName =
              i + 2 < tokens.length &&
              !tokens[i + 2]!.paragraphBreakBefore &&
              isValidNameToken(tokens[i + 2]!) &&
              !STOPWORDS.has(tokens[i + 2]!.lower) &&
              !NON_PERSON_SUFFIXES.has(tokens[i + 2]!.lower);
            const isOpenSpeechRole =
              !isKnownRoleNoun(next.lower) &&
              !followedByProperName &&
              isOpenRoleSpeechHead(tokens, i, next, true);
            if (
              !followedByProperName &&
              ((isKnownRoleNoun(next.lower) &&
                (isPrevTokenSpeechVerb(tokens, i) || isNextTokenRoleVerb(tokens, i + 2))) ||
                isOpenSpeechRole)
            ) {
              const hasSpeechVerb =
                isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, i + 2, SPEECH_VERBS_FOR_ROLE);
              const hasPersonSignalVerb = hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, i + 2);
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
                  hasPersonSignalVerb,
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
                isKnownRoleNoun(roleTok.lower) &&
                (isPrevTokenSpeechVerb(tokens, i) || isNextTokenRoleVerb(tokens, i + 3))
              ) {
                const hasSpeechVerb =
                  isPrevTokenSpeechVerb(tokens, i) || isNextTokenVerb(tokens, i + 3, SPEECH_VERBS_FOR_ROLE);
                const hasPersonSignalVerb = hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, i + 3);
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
                    hasPersonSignalVerb,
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
      const allowSingleNewlineRole =
        !next.paragraphBreakBefore &&
        (HONORIFIC_GROUPS.has(next.lower) || isKnownRoleNoun(next.lower));
      if (next.isWord && (!next.newlineBreakBefore || allowSingleNewlineRole)) {
        const nextIsHonorificRole =
          HONORIFIC_GROUPS.has(next.lower) && GENERIC_ROLE_NOUNS.has(next.lower);
        if (isValidNameToken(next) && (nextIsHonorificRole || !STOPWORDS.has(next.lower))) {
          let endIdx = i + 2;
          const roleWords: string[] = [next.base];
          let hasPeerageOf = false;
          if (
            PEERAGE_OF_TITLES.has(next.lower) &&
            endIdx + 1 < tokens.length &&
            tokens[endIdx]!.isWord &&
            !tokens[endIdx]!.paragraphBreakBefore &&
            tokens[endIdx]!.lower === 'of' &&
            !tokens[endIdx]!.isCapitalized &&
            isValidNameToken(tokens[endIdx + 1]!) &&
            !tokens[endIdx + 1]!.paragraphBreakBefore &&
            !NON_PERSON_SUFFIXES.has(tokens[endIdx + 1]!.lower)
          ) {
            roleWords.push(tokens[endIdx]!.base, tokens[endIdx + 1]!.base);
            endIdx += 2;
            hasPeerageOf = true;
          }
          while (!hasPeerageOf && endIdx < tokens.length && roleWords.length < 2) {
            const cur = tokens[endIdx]!;
            if (
              cur.isWord &&
              !cur.paragraphBreakBefore &&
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
          const isKnownRole = hasPeerageOf || isKnownRoleNoun(lastLower);
          const hasSpeechVerb = isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE);
          const hasPersonSignalVerb = hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, endIdx);
          const hasRoleVerb = hasPersonSignalVerb || isNextTokenRoleVerb(tokens, endIdx);
          const surface = `The ${roleWords.join(' ')}`;
          const normKey = normalizeSurfaceKey(surface);
          const alreadyKnown = clusters.some((c) => c.normalizedKeys.has(normKey));

          const lastTok = tokens[endIdx - 1]!;
          const isPluralFamilyRole =
            !hasPeerageOf &&
            !isKnownRole &&
            isPluralizedFamilySurname(
              tokens,
              i + 1,
              lastLower,
              lastTok.isPossessive,
              knownTitledOrSurnameWords,
            );

          if (
            !NON_PERSON_SUFFIXES.has(lastLower) &&
            !COLLECTIVE_GROUP_NOUNS.has(lastLower) &&
            !isPluralFamilyRole &&
            (alreadyKnown || (isKnownRole && hasRoleVerb))
          ) {
            const canonTitle =
              !hasPeerageOf && HONORIFIC_GROUPS.has(lastLower) ? canonicalizeTitle(lastLower) : null;
            const titleGroup = canonTitle !== null ? getTitleGroup(canonTitle) : null;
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
          const isOpenSpeechRole =
            !isKnownRoleNoun(next.lower) && isOpenRoleSpeechHead(tokens, i, next, false);
          if (
            (isKnownRoleNoun(next.lower) && isNextTokenRoleVerb(tokens, i + 2)) ||
            isOpenSpeechRole
          ) {
            const hasSpeechVerb = isNextTokenVerb(tokens, i + 2, SPEECH_VERBS_FOR_ROLE);
            const hasPersonSignalVerb = hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, i + 2);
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
                hasPersonSignalVerb,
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
              isKnownRoleNoun(roleTok.lower) &&
              isNextTokenRoleVerb(tokens, i + 3)
            ) {
              const hasSpeechVerb = isNextTokenVerb(tokens, i + 3, SPEECH_VERBS_FOR_ROLE);
              const hasPersonSignalVerb = hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, i + 3);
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
                  hasPersonSignalVerb,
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

      // Consume up to 3 name words (allowing particles like "de", "la", "van der", "St.", "of" for peerage titles, and middle initials like "J.")
      while (endIdx < tokens.length && nameWords.length < 3) {
        const cur = tokens[endIdx]!;
        if (!cur.isWord || cur.paragraphBreakBefore) break;

        if (
          nameWords.length === 0 &&
          PEERAGE_OF_TITLES.has(canonTitle) &&
          cur.lower === 'of' &&
          !cur.isCapitalized &&
          endIdx + 1 < tokens.length &&
          isValidNameToken(tokens[endIdx + 1]!) &&
          !tokens[endIdx + 1]!.paragraphBreakBefore
        ) {
          displayParts.push(cur.base);
          endIdx += 1;
          continue;
        }

        const particleCount = countFollowingNameParticles(tokens, endIdx);
        if (particleCount > 0) {
          for (let p = 0; p < particleCount; p += 1) {
            displayParts.push(tokens[endIdx + p]!.base);
          }
          endIdx += particleCount;
          continue;
        }

        if (isCompoundSaintSurnamePrefix(tokens, endIdx)) {
          displayParts.push(cur.raw);
          endIdx += 1;
          continue;
        }

        if (isNameInitialToken(cur) && nameWords.length >= 1) {
          displayParts.push(cur.raw);
          endIdx += 1;
          continue;
        }

        if (
          isValidNameToken(cur) &&
          (!FUNCTION_STOPWORDS.has(cur.lower) || AMBIGUOUS_GIVEN_NAMES.has(cur.lower)) &&
          !HONORIFIC_GROUPS.has(cur.lower)
        ) {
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
        const lastTok = tokens[endIdx - 1]!;
        const prevTitleTok = i > 0 ? tokens[i - 1] : undefined;
        const precededByPlacePrefix =
          prevTitleTok !== undefined &&
          prevTitleTok.isWord &&
          !prevTitleTok.newlineBreakBefore &&
          (NON_PERSON_PREFIXES.has(prevTitleTok.lower) ||
            prevTitleTok.lower === 'ile' ||
            prevTitleTok.lower === '\u00eele' ||
            prevTitleTok.lower === 'pont' ||
            prevTitleTok.lower === 'place' ||
            prevTitleTok.lower === 'square' ||
            prevTitleTok.lower === 'bridge');
        const isPlace =
          PLACE_PRONE_TITLES.has(canonTitle) &&
          (NON_PERSON_SUFFIXES.has(lastWord) || precededByPlacePrefix);
        const isPluralFamily = isPluralizedFamilySurname(
          tokens,
          i,
          lastWord,
          lastTok.isPossessive,
          knownTitledOrSurnameWords,
        );
        if (!isPlace && !isPluralFamily) {
          const surface = displayParts.join(' ');
          const hasSpeechVerb =
            isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE) || isPrevTokenSpeechVerb(tokens, i);
          const hasPersonSignalVerb =
            hasSpeechVerb || isNextTokenPersonSignalVerb(tokens, endIdx);
          const targetCluster = registerMention(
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
          i = applyExplicitAliasIfPresent(targetCluster, endIdx);
          continue;
        }
        if (isPluralFamily) {
          i = endIdx;
          continue;
        }
      }

      i += 1;
      continue;
    }

    // Pattern 3 & 4: Multi-word or single-word capitalized proper name
    const isAllowedStopwordGiven =
      STOPWORDS.has(tok.lower) &&
      hasCausalAmbiguousGivenContext(tokens, i, knownCandidateWords, seenLowercase);
    if (
      isValidNameToken(tok) &&
      (!STOPWORDS.has(tok.lower) || isAllowedStopwordGiven) &&
      !HONORIFIC_GROUPS.has(tok.lower)
    ) {
      const displayParts: string[] = [tok.base];
      const nameWords: string[] = [tok.lower];
      let endIdx = i + 1;

      if (!tok.isPossessive) {
        while (endIdx < tokens.length && nameWords.length < 3) {
          const cur = tokens[endIdx]!;
          if (!cur.isWord || cur.newlineBreakBefore) break;

          const particleCount = countFollowingNameParticles(tokens, endIdx);
          if (particleCount > 0) {
            for (let p = 0; p < particleCount; p += 1) {
              displayParts.push(tokens[endIdx + p]!.base);
            }
            endIdx += particleCount;
            continue;
          }

          if (isCompoundSaintSurnamePrefix(tokens, endIdx)) {
            displayParts.push(cur.raw);
            endIdx += 1;
            continue;
          }

          if (isNameInitialToken(cur) && nameWords.length === 1) {
            displayParts.push(cur.raw);
            endIdx += 1;
            continue;
          }

          if (
            isValidNameToken(cur) &&
            !FUNCTION_STOPWORDS.has(cur.lower) &&
            !HONORIFIC_GROUPS.has(cur.lower)
          ) {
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
        // Guard against sentence-initial adverbs or common words seen lowercase merging with a
        // following person name (e.g. "Once Clara", "Directly Julian"). Advance past the leading
        // word so the following person name is still extracted cleanly, while preserving
        // multi-word non-person phrases (e.g. "New England", "Great Hall") so they are skipped
        // as a whole rather than exposing their trailing word.
        if (
          tok.sentenceStart &&
          seenLowercase.has(tok.lower) &&
          !NON_PERSON_PREFIXES.has(nameWords[0]!) &&
          !NON_PERSON_SUFFIXES.has(lastWord) &&
          !isKnownGivenWord(tok.lower) &&
          !isKnownRoleNoun(tok.lower) &&
          !knownCandidateWords.has(tok.lower)
        ) {
          const secondWord = nameWords[1]!;
          if (
            isKnownGivenWord(secondWord) ||
            knownCandidateWords.has(secondWord) ||
            (secondWord.length >= 3 && !seenLowercase.has(secondWord))
          ) {
            i += 1;
          } else {
            i = endIdx;
          }
          continue;
        }
        // Multi-word capitalized name (e.g. "Clara Vance", "Julian H. Novak")
        const lastTok = tokens[endIdx - 1]!;
        if (
          !NON_PERSON_SUFFIXES.has(lastWord) &&
          !NON_PERSON_PREFIXES.has(nameWords[0]!) &&
          !PLURAL_HONORIFIC_PREFIXES.has(nameWords[0]!) &&
          !isPluralizedFamilySurname(
            tokens,
            i,
            lastWord,
            lastTok.isPossessive,
            knownTitledOrSurnameWords,
          )
        ) {
          const surface = displayParts.join(' ');
          const hasSpeechVerb =
            isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE) || isPrevTokenSpeechVerb(tokens, i);
          const hasPersonSignalVerb =
            hasSpeechVerb ||
            isNextTokenPersonSignalVerb(tokens, endIdx) ||
            isNextTokenMultiWordPersonActionVerb(tokens, endIdx) ||
            isPrecededByPersonNamingObject(tokens, i) ||
            isCoordinatedWithKnownGivenName(tokens, i) ||
            isPrecededByKinshipAppositive(tokens, i) ||
            isPrecededByPersonInteractionVerb(tokens, i);
          const targetCluster = registerMention(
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
              isVocativeContext(tokens, i, endIdx, isAllowedStopwordGiven),
              isPrevTokenSpatialPrep(tokens, i, lastTok.isPossessive, true),
            ),
          );
          i = applyExplicitAliasIfPresent(targetCluster, endIdx);
          continue;
        }
        i = endIdx;
        continue;
      }

      // Single capitalized word
      const word = tok.lower;
      const isKnownWord = isKnownCandidateOrDiminutive(word, knownCandidateWords);
      const hasSpeechVerb =
        isNextTokenVerb(tokens, endIdx, SPEECH_VERBS_FOR_ROLE) || isPrevTokenSpeechVerb(tokens, i);
      const isVocativeInQuotes =
        isVocativeContext(tokens, i, endIdx, AMBIGUOUS_GIVEN_NAMES.has(word)) &&
        (isKnownGivenWord(word) || isKnownWord || !isStandaloneQuoteExclamation(tokens, i, endIdx));
      const isCommonLowercase =
        seenLowercase.has(word) &&
        !isKnownWord &&
        !hasSpeechVerb &&
        !(isVocativeInQuotes && isKnownGivenWord(word));

      // Skip place-name compounds headed by capitalized "San" or "Santa" (e.g. "San Francisco", "Santa Fe")
      const prevTokForSingle = i > 0 ? tokens[i - 1] : undefined;
      const precededBySanSanta =
        prevTokForSingle !== undefined &&
        prevTokForSingle.isWord &&
        !prevTokForSingle.newlineBreakBefore &&
        prevTokForSingle.isCapitalized &&
        (prevTokForSingle.lower === 'san' || prevTokForSingle.lower === 'santa');

      const isCalendarEve =
        word === 'eve' &&
        prevTokForSingle !== undefined &&
        prevTokForSingle.isWord &&
        !prevTokForSingle.newlineBreakBefore &&
        (prevTokForSingle.lower === 'year' ||
          prevTokForSingle.lower === 'christmas' ||
          prevTokForSingle.lower === 'hallows');

      const blockedByNonPersonSuffix =
        (NON_PERSON_SUFFIXES.has(word) && !isKnownGivenWord(word)) ||
        isCalendarEve ||
        COLLECTIVE_GROUP_NOUNS.has(word);
      const isPluralFamily = isPluralizedFamilySurname(
        tokens,
        i,
        word,
        tok.isPossessive,
        knownTitledOrSurnameWords,
      );

      if (!isCommonLowercase && !blockedByNonPersonSuffix && !precededBySanSanta && !isPluralFamily) {
        const hasSignalVerb =
          hasSpeechVerb ||
          isNextTokenPersonSignalVerb(tokens, endIdx) ||
          isPrecededByPersonNamingObject(tokens, i) ||
          isCoordinatedWithKnownGivenName(tokens, i) ||
          isPrecededByKinshipAppositive(tokens, i);
        const hasSentenceStartSubjectVerb =
          hasSignalVerb || isNextTokenVerb(tokens, endIdx, ROLE_COPULAR_AUX_VERBS);

        if (
          !tok.sentenceStart ||
          isKnownWord ||
          isKnownGivenWord(word) ||
          hasSentenceStartSubjectVerb ||
          isVocativeInQuotes
        ) {
          const targetCluster = registerMention(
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
          i = applyExplicitAliasIfPresent(targetCluster, endIdx);
          continue;
        }
      }

      i = endIdx;
      continue;
    }

    i += 1;
  }

  reconcileSplitClusters(clusters, rawMentions, explicitAliasLinks, absorbedInto, text);

  const clusterToIndex = new Map<CharacterCluster, number>();
  const clusterInfos: ClusterCausalInfo[] = clusters.map((c, idx) => {
    clusterToIndex.set(c, idx);
    return {
      id: c.promoted ? c.id : null,
      promotedAtOffset: c.promoted ? c.promotedAtOffset : Number.POSITIVE_INFINITY,
      snapshots: c.snapshots,
      isDemographicRole: isLowercaseDemographicRoleCluster(c),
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
