// Offline, deterministic, rule-based quotation extraction and speaker attribution.
// Pure erasable TypeScript (Node 22 native type-stripping compatible).
// Strictly causal left-to-right processing ensures the no-spoiler property by construction:
// attributing a quotation depends only on text up to the end of that quotation's sentence.
import type {
  CharacterAnalysisPass,
  CharacterMentionRecord,
  ClusterCausalInfo,
} from './characters.ts';
import {
  ADDRESSEE_ACTION_VERBS,
  ADDRESSEE_PREPOSITIONS,
  ADDRESSEE_SPEECH_VERBS,
  GENERIC_DEMOGRAPHIC_NOUNS,
  MOTION_SPATIAL_WORDS,
  NON_TERMINAL_ABBREVIATIONS,
  PERSON_SIGNAL_VERBS,
  PHRASAL_SPEECH_VERBS,
  PREPOSITIONS_BLOCKING_SUBJECT,
  REPLY_SPEECH_VERBS,
  ROLE_ADJECTIVES,
  SPEECH_VERBS,
  VOCATIVE_LEAD_INS,
  type InferredGender,
} from './resources.ts';
import type {
  AnalysisQuotationInput,
  AttributionConfidence,
  QuotationAttribution,
  TextSpan,
} from './types.ts';

interface CausalCharacterState {
  readonly clusterIndex: number;
  readonly id: string;
  readonly speakerName: string;
  readonly gender: InferredGender;
  readonly isDemographicRole: boolean;
}

type AddresseePronoun = 'him' | 'her' | 'me';

type ClauseItem =
  | {
      readonly kind: 'mention';
      readonly clusterIndex: number;
      readonly isPossessive: boolean;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'pronoun';
      readonly pronoun: 'he' | 'she' | 'i';
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'objPronoun';
      readonly pronoun: AddresseePronoun;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'speechVerb';
      readonly verb: string;
      readonly isAddresseeVerb: boolean;
      readonly isReplyVerb: boolean;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'actionVerb';
      readonly verb: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'prep';
      readonly prep: string;
      readonly isAddresseePrep: boolean;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'punct';
      readonly raw: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'word';
      readonly lower: string;
      readonly start: number;
      readonly end: number;
    };

interface AddresseeMatch {
  readonly clusterIndex: number | null;
  readonly pronoun: AddresseePronoun | null;
  readonly isDirectExplicit?: boolean;
  readonly isDirectObject?: boolean;
}

interface ExplicitTagMatch {
  readonly speakerClusterIndex: number | null;
  readonly speakerPronoun: 'he' | 'she' | 'i' | null;
  readonly speakerIsDemographic?: boolean;
  readonly speakerIsBlockedDemographic?: boolean;
  readonly demographicClusterIndex?: number;
  readonly demographicHeadNoun?: string;
  readonly speakerEvidenceEnd?: number;
  readonly addresseeClusterIndex: number | null;
  readonly addresseePronoun: AddresseePronoun | null;
  readonly addresseeIsDirectExplicit?: boolean;
  readonly addresseeIsDirectObject?: boolean;
  readonly isReplyVerb: boolean;
}

const WORD_CHAR_RE = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]/;
const SCENE_BREAK_RE =
  /(?:^|\n)[ \t]*(?:CHAPTER|BOOK|PART|SECTION|ACT|SCENE)\b|(?:^|\n)[ \t]*(?:\*\s*\*\s*\*|-\s*-\s*-|_\s*_\s*_)|\n[ \t]*\n[ \t]*\n/;
const SCENE_BREAK_GLOBAL_RE =
  /(?:^|\n)[ \t]*(?:CHAPTER|BOOK|PART|SECTION|ACT|SCENE)\b|(?:^|\n)[ \t]*(?:\*\s*\*\s*\*|-\s*-\s*-|_\s*_\s*_)|\n[ \t]*\n[ \t]*\n/g;
const SECOND_PERSON_RE =
  /\b(?:you|your|yours|yourself|yourselves|you['\u2019](?:re|ve|ll|d)|ye|thou|thee|thy|thine)\b/i;
const NARRATOR_SENTINEL = -1;
const FIRST_PERSON_REACTION_RE =
  /\bI\s+(?:nodded|shrugged|smiled|laughed|sighed|frowned|stared|looked|turned|hesitated|paused|waited|bowed|blushed|started|flushed|trembled|felt|thought|knew|saw|heard|understood|realized|wondered|replied|answered|said|asked|could|did|was|had)\b/;
const SELF_INTRO_PREFIX_RE =
  /(?:^|[^A-Za-z\u00C0-\u00FF])(?:my\s+name(?:\s+(?:is|was)|['\u2019]s)|(?:i\s+am|i['\u2019]m)(?:\s+(?:called|named|known\s+as))?|i\s+was\s+(?:called|named|known\s+as)|(?:call|calls|called|calling)\s+me|(?:introduce|introduced|introducing)\s+myself\s+as|(?:address|addressed|addresses)\s+me\s+as)\s+$/i;
const NEGATED_CALL_ME_RE =
  /\b(?:not|never|don['\u2019]t|do\s+not|didn['\u2019]t|did\s+not|won['\u2019]t|will\s+not)\s+(?:call|calls|called|calling)\s+me\s+$/i;
const AUXILIARY_ACTION_VERBS: ReadonlySet<string> = new Set([
  'had', 'was', 'were', 'could', 'would', 'should', 'did',
]);

function isInsideUnclosedQuoteInParagraph(text: string, paraStart: number, offset: number): boolean {
  let straightOpen = false;
  let curlyDepth = 0;
  for (let i = paraStart; i < offset; i += 1) {
    const ch = text[i]!;
    if (ch === '"') {
      straightOpen = !straightOpen;
    } else if (ch === '\u201C') {
      curlyDepth += 1;
    } else if (ch === '\u201D' && curlyDepth > 0) {
      curlyDepth -= 1;
    }
  }
  return straightOpen || curlyDepth > 0;
}

function matchesSelfIntroPrefix(text: string, paraStart: number, mentionStart: number): boolean {
  if (mentionStart <= 0) return false;
  const prefixStart = Math.max(paraStart, mentionStart - 48);
  const prefix = text.slice(prefixStart, mentionStart);
  const match = SELF_INTRO_PREFIX_RE.exec(prefix);
  if (!match) return false;
  if (NEGATED_CALL_ME_RE.test(prefix)) return false;
  const introOffset = prefixStart + match.index;
  if (isInsideUnclosedQuoteInParagraph(text, paraStart, introOffset)) {
    return false;
  }
  return true;
}

const ADVERB_SKIP_WORDS: ReadonlySet<string> = new Set([
  'again', 'also', 'already', 'always', 'angrily', 'anxiously', 'calmly', 'coldly',
  'dryly', 'drily', 'eagerly', 'earnestly', 'faintly', 'fiercely', 'firmly', 'gently',
  'gravely', 'grimly', 'happily', 'hastily', 'hoarsely', 'hotly', 'impatiently',
  'indignantly', 'instantly', 'lightly', 'loudly', 'mildly', 'nervously', 'now',
  'once', 'patiently', 'pleasantly', 'politely', 'presently', 'promptly', 'quickly',
  'quietly', 'rapidly', 'rather', 'sadly', 'sharply', 'shortly', 'shyly', 'simply',
  'slowly', 'smilingly', 'soberly', 'softly', 'solemnly', 'sternly', 'stiffly',
  'still', 'suddenly', 'sweetly', 'tenderly', 'then', 'thoughtfully', 'timidly',
  'too', 'uneasily', 'urgently', 'very', 'warmly', 'wearily', 'wildly', 'wisely',
  'wistfully', 'not', 'never', 'only', 'just', 'almost', 'nearly', 'half', 'quite',
  'on', 'out', 'in', 'up', 'back', 'down', 'away', 'forth', 'further',
]);

function isWordChar(ch: string): boolean {
  return WORD_CHAR_RE.test(ch);
}

/**
 * Binary search: returns index of first mention with `start >= offset`.
 */
function lowerBoundMentions(
  mentions: readonly CharacterMentionRecord[],
  offset: number,
): number {
  let lo = 0;
  let hi = mentions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (mentions[mid]!.start < offset) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Resolves a cluster's strictly causal state at `windowEnd`.
 * Returns `null` if the cluster has not yet been promoted by `windowEnd`.
 */
function getCausalClusterState(
  clusters: readonly ClusterCausalInfo[],
  clusterIndex: number,
  windowEnd: number,
): CausalCharacterState | null {
  const cluster = clusters[clusterIndex];
  if (!cluster || cluster.id === null || cluster.promotedAtOffset > windowEnd) {
    return null;
  }
  const snaps = cluster.snapshots;
  if (snaps.length === 0) return null;

  let lo = 0;
  let hi = snaps.length - 1;
  let bestIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (snaps[mid]!.offset <= windowEnd) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (bestIdx < 0) return null;
  const snap = snaps[bestIdx]!;
  return {
    clusterIndex,
    id: cluster.id,
    speakerName: snap.speakerName,
    gender: snap.gender,
    isDemographicRole: snap.isDemographicRole,
  };
}

/**
 * Returns the end offset of the last explicit scene/chapter break within `[rangeStart, rangeEnd]`,
 * or `rangeStart` when none occurs. Strictly causal because it inspects only text up to `rangeEnd`.
 */
function findLastSceneBreakEnd(text: string, rangeStart: number, rangeEnd: number): number {
  if (rangeEnd <= rangeStart) return rangeStart;
  const slice = text.slice(rangeStart, rangeEnd);
  SCENE_BREAK_GLOBAL_RE.lastIndex = 0;
  let lastEnd = 0;
  let match: RegExpExecArray | null = SCENE_BREAK_GLOBAL_RE.exec(slice);
  while (match !== null) {
    lastEnd = match.index + match[0].length;
    if (match[0].length === 0) {
      SCENE_BREAK_GLOBAL_RE.lastIndex += 1;
    }
    match = SCENE_BREAK_GLOBAL_RE.exec(slice);
  }
  return rangeStart + lastEnd;
}

/**
 * Returns the unique causally promoted non-quoted character cluster mentioned in `[rangeStart, rangeEnd)`
 * excluding `excludeSet`, or `null` if zero or multiple distinct eligible characters appear.
 */
function findUniqueInterveningMention(
  mentions: readonly CharacterMentionRecord[],
  clusters: readonly ClusterCausalInfo[],
  rangeStart: number,
  rangeEnd: number,
  excludeSet: ReadonlySet<number>,
  windowEnd: number,
): number | null {
  if (rangeEnd <= rangeStart) return null;
  let uniqueCandidate: number | null = null;
  let k = lowerBoundMentions(mentions, rangeStart);
  while (k < mentions.length) {
    const m = mentions[k]!;
    if (m.start >= rangeEnd) break;
    k += 1;
    if (m.insideQuotes || m.end > rangeEnd || excludeSet.has(m.clusterIndex)) continue;
    if (getCausalClusterState(clusters, m.clusterIndex, windowEnd) === null) continue;
    if (uniqueCandidate === null) {
      uniqueCandidate = m.clusterIndex;
    } else if (uniqueCandidate !== m.clusterIndex) {
      return null;
    }
  }
  return uniqueCandidate;
}

/**
 * Returns the most recent causally promoted non-quoted character cluster mentioned in `[rangeStart, rangeEnd)`
 * excluding `excludeSet`, or `null` when none exists.
 */
function findMostRecentNarrativeMention(
  mentions: readonly CharacterMentionRecord[],
  clusters: readonly ClusterCausalInfo[],
  rangeStart: number,
  rangeEnd: number,
  excludeSet: ReadonlySet<number>,
  windowEnd: number,
): number | null {
  if (rangeEnd <= rangeStart) return null;
  let mostRecent: number | null = null;
  let k = lowerBoundMentions(mentions, rangeStart);
  while (k < mentions.length) {
    const m = mentions[k]!;
    if (m.start >= rangeEnd) break;
    k += 1;
    if (m.insideQuotes || m.end > rangeEnd || excludeSet.has(m.clusterIndex)) continue;
    if (getCausalClusterState(clusters, m.clusterIndex, windowEnd) === null) continue;
    mostRecent = m.clusterIndex;
  }
  return mostRecent;
}

/**
 * Precomputes paragraph start offsets for fast paragraph-index lookup.
 */
function buildParagraphStarts(text: string): number[] {
  const starts: number[] = [0];
  const re = /\r?\n[ \t]*\r?\n+/g;
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    starts.push(match.index + match[0].length);
    match = re.exec(text);
  }
  return starts;
}

function getParagraphIndex(paragraphStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = paragraphStarts.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (paragraphStarts[mid]! <= offset) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function getParagraphEnd(
  text: string,
  paragraphStarts: readonly number[],
  paragraphIdx: number,
): number {
  if (paragraphIdx + 1 < paragraphStarts.length) {
    return paragraphStarts[paragraphIdx + 1]!;
  }
  return text.length;
}

/**
 * Checks whether a short narration gap between two quoted spans contains a speech verb
 * (used when auto-extracting split quotations like `"Hello," said Clara, "how are you?"`).
 */
function gapContainsSpeechVerb(gap: string): boolean {
  const words = gap.toLowerCase().match(/[a-z]+/g);
  if (!words || words.length === 0 || words.length > 22) return false;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i]!;
    if (SPEECH_VERBS.has(w)) return true;
    const particles = PHRASAL_SPEECH_VERBS.get(w);
    if (particles && i + 1 < words.length && particles.has(words[i + 1]!)) {
      return true;
    }
  }
  return false;
}

function gapHasSentenceTerminator(gap: string): boolean {
  let wordStart = -1;
  for (let i = 0; i < gap.length; i += 1) {
    const ch = gap[i]!;
    if (isWordChar(ch)) {
      if (wordStart < 0) wordStart = i;
      continue;
    }
    if (ch === '.' || ch === '!' || ch === '?') {
      if (ch === '.' && wordStart >= 0) {
        const prevWord = gap.slice(wordStart, i).toLowerCase();
        if (
          NON_TERMINAL_ABBREVIATIONS.has(prevWord) ||
          (i - wordStart === 1 && /^[A-Z]$/.test(gap[wordStart]!))
        ) {
          wordStart = -1;
          continue;
        }
      }
      return true;
    }
    wordStart = -1;
  }
  return false;
}

/**
 * Extracts quotations from plain text in a single deterministic left-to-right pass.
 * Supports straight double quotes (`"..."`) and curly double quotes (`“...”`),
 * multi-paragraph continuation quotes, and merges split quotations separated by
 * an intra-paragraph speech-verb tag.
 */
export function extractQuotations(text: string): AnalysisQuotationInput[] {
  if (!text) return [];

  const rawSpans: TextSpan[] = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text[i]!;
    const isOpenCurly = ch === '\u201C';
    const isStraight = ch === '"';

    if (!isOpenCurly && !isStraight) {
      i += 1;
      continue;
    }

    const contentStart = i + 1;
    let j = contentStart;
    let closedAt = -1;

    while (j < len) {
      const cur = text[j]!;
      if ((isOpenCurly && cur === '\u201D') || (isStraight && cur === '"')) {
        closedAt = j;
        break;
      }

      // Paragraph break inside an open quote: continue if next paragraph re-opens with quote,
      // otherwise close at paragraph end to avoid runaway unclosed quotes.
      if (cur === '\n' || cur === '\r') {
        let k = j;
        let newlines = 0;
        while (k < len && (text[k] === '\n' || text[k] === '\r' || text[k] === ' ' || text[k] === '\t')) {
          if (text[k] === '\n') newlines += 1;
          else if (text[k] === '\r' && text[k + 1] !== '\n') newlines += 1;
          k += 1;
        }
        if (newlines >= 2) {
          if (k >= len) {
            // Trailing paragraph break with no following text yet: cannot know whether the
            // next paragraph continues this open quote, so do not prematurely emit and later mutate it.
            break;
          }
          const nextCh = text[k];
          if (nextCh === '"' || nextCh === '\u201C') {
            j = k + 1;
            continue;
          }
          closedAt = j;
          break;
        }
      }

      j += 1;
    }

    if (closedAt > contentStart) {
      const slice = text.slice(contentStart, closedAt);
      if (slice.trim().length > 0) {
        rawSpans.push({ start: contentStart, end: closedAt });
      }
      i = closedAt + 1;
    } else if (closedAt === contentStart) {
      i = closedAt + 1;
    } else {
      i = contentStart;
    }
  }

  if (rawSpans.length === 0) return [];

  // Merge split quotations separated by an intra-paragraph speech-verb tag
  const grouped: TextSpan[][] = [];
  for (const span of rawSpans) {
    const prevGroup = grouped[grouped.length - 1];
    if (prevGroup) {
      const prevSpan = prevGroup[prevGroup.length - 1]!;
      const gapStart = Math.min(len, prevSpan.end + 1);
      const gapEnd = Math.max(gapStart, span.start - 1);
      const gap = text.slice(gapStart, gapEnd);
      const hasParagraphBreak = /\r?\n[ \t]*\r?\n/.test(gap);
      const prevContent = text.slice(prevSpan.start, prevSpan.end).trimEnd();
      const prevEndedWithCommaOrDash =
        prevContent.endsWith(',') ||
        prevContent.endsWith('--') ||
        prevContent.endsWith('\u2014') ||
        prevContent.endsWith(';') ||
        prevContent.endsWith('?') ||
        prevContent.endsWith('!');
      const gapHasSentenceStop = gapHasSentenceTerminator(gap);

      if (
        !hasParagraphBreak &&
        gap.length > 0 &&
        gap.length <= 140 &&
        prevEndedWithCommaOrDash &&
        !gapHasSentenceStop &&
        gapContainsSpeechVerb(gap)
      ) {
        prevGroup.push(span);
        continue;
      }
    }
    grouped.push([span]);
  }

  return grouped.map((spans, idx) => ({
    id: `quote-${idx + 1}`,
    text: spans.map((s) => text.slice(s.start, s.end)).join(' '),
    spans,
  }));
}

/**
 * Finds the start offset of the final clause in `[sliceStart, sliceEnd)` after any
 * real sentence terminator (`.`, `!`, `?` ignoring abbreviations/initials) or `;`.
 */
function findFinalClauseStart(
  text: string,
  sliceStart: number,
  sliceEnd: number,
): number {
  let clauseStart = sliceStart;
  let wordStart = -1;

  for (let i = sliceStart; i < sliceEnd; i += 1) {
    const ch = text[i]!;
    if (isWordChar(ch)) {
      if (wordStart < 0) wordStart = i;
      continue;
    }

    if (ch === ';') {
      clauseStart = i + 1;
      wordStart = -1;
      continue;
    }

    if (ch === '.' || ch === '!' || ch === '?') {
      if (ch === '.' && wordStart >= 0) {
        const prevWord = text.slice(wordStart, i).toLowerCase();
        if (
          NON_TERMINAL_ABBREVIATIONS.has(prevWord) ||
          (i - wordStart === 1 && /^[A-Z]$/.test(text[wordStart]!))
        ) {
          wordStart = -1;
          continue;
        }
      }
      clauseStart = i + 1;
      wordStart = -1;
      continue;
    }

    wordStart = -1;
  }

  return clauseStart;
}

const POST_QUOTE_CLAUSE_BREAK_CONJUNCTIONS: ReadonlySet<string> = new Set([
  'and',
  'but',
  'while',
  'then',
  'so',
  'yet',
  'or',
]);

const PRE_QUOTE_SUBORDINATING_CONJUNCTIONS: ReadonlySet<string> = new Set([
  'when',
  'as',
  'while',
  'after',
  'before',
  'if',
  'though',
  'although',
  'since',
  'because',
  'until',
  'once',
]);

/**
 * Finds the end of the immediate post-quote tag clause within `[afterQuoteOffset, sentenceWindowEnd)`,
 * stopping at semicolons so a semicolon-separated clause introducing a subsequent quotation or action
 * cannot steal attribution from the current quotation's post-quote tag.
 */
function findPostQuoteTagEnd(
  text: string,
  afterQuoteOffset: number,
  sentenceWindowEnd: number,
): number {
  let i = afterQuoteOffset;
  while (i < sentenceWindowEnd && (text[i] === '"' || text[i] === '\u201D' || text[i] === ' ' || text[i] === '\t')) {
    i += 1;
  }

  while (i < sentenceWindowEnd) {
    if (text[i] === ';') {
      return i + 1;
    }
    i += 1;
  }

  return sentenceWindowEnd;
}

/**
 * Finds the end of the sentence/clause immediately following a quotation's closing mark,
 * bounded by the next quotation's start and the end of the current paragraph.
 * Strictly causal: never crosses into subsequent sentences or paragraphs.
 */
function findPostQuoteWindowEnd(
  text: string,
  afterQuoteOffset: number,
  maxOffset: number,
): number {
  const limit = Math.min(text.length, maxOffset, afterQuoteOffset + 220);
  let i = afterQuoteOffset;

  // Skip closing quotation mark and spaces
  while (i < limit && (text[i] === '"' || text[i] === '\u201D' || text[i] === ' ' || text[i] === '\t')) {
    i += 1;
  }

  let wordStart = -1;
  while (i < limit) {
    const ch = text[i]!;
    if (ch === '\n' || ch === '\r') {
      // Check for paragraph break
      let k = i;
      let newlines = 0;
      while (k < limit && (text[k] === '\n' || text[k] === '\r' || text[k] === ' ' || text[k] === '\t')) {
        if (text[k] === '\n') newlines += 1;
        else if (text[k] === '\r' && text[k + 1] !== '\n') newlines += 1;
        k += 1;
      }
      if (newlines >= 2) {
        return i;
      }
      wordStart = -1;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === '\u201C') {
      return i;
    }

    if (isWordChar(ch)) {
      if (wordStart < 0) wordStart = i;
      i += 1;
      continue;
    }

    if (ch === '.' || ch === '!' || ch === '?') {
      if (ch === '.' && wordStart >= 0) {
        const prevWord = text.slice(wordStart, i).toLowerCase();
        if (NON_TERMINAL_ABBREVIATIONS.has(prevWord) || (i - wordStart === 1 && /^[A-Z]$/.test(text[wordStart]!))) {
          wordStart = -1;
          i += 1;
          continue;
        }
      }
      return i + 1;
    }

    wordStart = -1;
    i += 1;
  }

  return limit;
}

/**
 * Tokenizes a short narration window `[sliceStart, sliceEnd)` into `ClauseItem`s,
 * aligning character mentions from `mentions` as atomic items.
 */
const CONTRASTIVE_DEMOGRAPHIC_ADJECTIVES: ReadonlySet<string> = new Set([
  'strange', 'new', 'other', 'first', 'second', 'third',
]);

const DEMOGRAPHIC_POST_MODIFIERS: ReadonlySet<string> = new Set([
  'who', 'whom', 'whose', 'that', 'which', 'in', 'with', 'from', 'of', 'at', 'on',
]);

function tokenizeClause(
  text: string,
  sliceStart: number,
  sliceEnd: number,
  mentions: readonly CharacterMentionRecord[],
): ClauseItem[] {
  if (sliceEnd <= sliceStart) return [];

  // Collect mentions fully inside [sliceStart, sliceEnd)
  const localMentions: CharacterMentionRecord[] = [];
  let mIdx = lowerBoundMentions(mentions, sliceStart);
  while (mIdx < mentions.length) {
    const m = mentions[mIdx]!;
    if (m.start >= sliceEnd) break;
    if (m.end <= sliceEnd) {
      localMentions.push(m);
    }
    mIdx += 1;
  }

  const items: ClauseItem[] = [];
  let lmCursor = 0;
  let i = sliceStart;

  while (i < sliceEnd) {
    // Advance past any overlapping mention
    while (lmCursor < localMentions.length && localMentions[lmCursor]!.end <= i) {
      lmCursor += 1;
    }
    const curMention = localMentions[lmCursor];
    if (curMention && i >= curMention.start && i < curMention.end) {
      items.push({
        kind: 'mention',
        clusterIndex: curMention.clusterIndex,
        isPossessive: curMention.isPossessive,
        start: curMention.start,
        end: curMention.end,
      });
      i = curMention.end;
      // Skip possessive suffix `'s` / `’s` if present immediately after mention.end
      if (
        curMention.isPossessive &&
        i + 1 < sliceEnd &&
        (text[i] === "'" || text[i] === '\u2019') &&
        (text[i + 1] === 's' || text[i + 1] === 'S')
      ) {
        i += 2;
      }
      lmCursor += 1;
      continue;
    }

    const ch = text[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\u00A0') {
      i += 1;
      continue;
    }

    if (isWordChar(ch)) {
      const start = i;
      i += 1;
      while (i < sliceEnd) {
        const cur = text[i]!;
        if (isWordChar(cur)) {
          i += 1;
        } else if (
          (cur === '-' || cur === "'" || cur === '\u2019') &&
          i + 1 < sliceEnd &&
          isWordChar(text[i + 1]!)
        ) {
          i += 2;
        } else {
          break;
        }
      }

      const raw = text.slice(start, i);
      const lower = raw.toLowerCase();

      if (lower === 'he' || lower === 'she' || lower === 'i') {
        items.push({ kind: 'pronoun', pronoun: lower, start, end: i });
      } else if (lower === 'him' || lower === 'her' || lower === 'me') {
        items.push({ kind: 'objPronoun', pronoun: lower, start, end: i });
      } else if (SPEECH_VERBS.has(lower)) {
        items.push({
          kind: 'speechVerb',
          verb: lower,
          isAddresseeVerb: ADDRESSEE_SPEECH_VERBS.has(lower),
          isReplyVerb: REPLY_SPEECH_VERBS.has(lower),
          start,
          end: i,
        });
      } else if (PREPOSITIONS_BLOCKING_SUBJECT.has(lower)) {
        items.push({
          kind: 'prep',
          prep: lower,
          isAddresseePrep: ADDRESSEE_PREPOSITIONS.has(lower),
          start,
          end: i,
        });
      } else if (PERSON_SIGNAL_VERBS.has(lower) || AUXILIARY_ACTION_VERBS.has(lower)) {
        items.push({ kind: 'actionVerb', verb: lower, start, end: i });
      } else {
        items.push({ kind: 'word', lower, start, end: i });
      }
      continue;
    }

    items.push({ kind: 'punct', raw: ch, start: i, end: i + 1 });
    i += 1;
  }

  // Upgrade phrasal speech verbs ("went on", "broke in", "cried out", "put in", etc.)
  const upgraded: ClauseItem[] = [];
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx]!;
    const next = items[idx + 1];
    if (
      (item.kind === 'word' || item.kind === 'actionVerb' || item.kind === 'speechVerb') &&
      next !== undefined &&
      (next.kind === 'word' || next.kind === 'prep')
    ) {
      const verbWord = item.kind === 'word' ? item.lower : item.verb;
      const particleWord = next.kind === 'word' ? next.lower : next.prep;
      const allowedParticles = PHRASAL_SPEECH_VERBS.get(verbWord);
      if (allowedParticles && allowedParticles.has(particleWord)) {
        upgraded.push({
          kind: 'speechVerb',
          verb: `${verbWord} ${particleWord}`,
          isAddresseeVerb: false,
          isReplyVerb: false,
          start: item.start,
          end: next.end,
        });
        idx += 1;
        continue;
      }
    }
    upgraded.push(item);
  }

  return upgraded;
}

const OBJECT_HER_FOLLOWERS: ReadonlySet<string> = new Set([
  'and', 'but', 'or', 'as', 'while', 'when', 'where', 'that', 'if', 'whether',
  'who', 'whom', 'whose', 'which', 'not', 'here', 'there', 'so', 'off',
]);

function isObjectPronounUse(items: readonly ClauseItem[], index: number): boolean {
  const item = items[index];
  if (!item || item.kind !== 'objPronoun') return false;
  if (item.pronoun === 'him' || item.pronoun === 'me') return true;
  // Distinguish object pronoun "her" ("told her, ...", "said to her and smiled")
  // from possessive determiner "her" ("told her mother", "said to her brother").
  const next = items[index + 1];
  if (!next) return true;
  if (
    next.kind === 'punct' ||
    next.kind === 'prep' ||
    next.kind === 'speechVerb' ||
    next.kind === 'actionVerb' ||
    next.kind === 'pronoun'
  ) {
    return true;
  }
  if (next.kind === 'word') {
    return (
      OBJECT_HER_FOLLOWERS.has(next.lower) ||
      ADVERB_SKIP_WORDS.has(next.lower) ||
      next.lower.endsWith('ly')
    );
  }
  return false;
}

function isPrecededByBlockingPrep(items: readonly ClauseItem[], index: number): boolean {
  let j = index - 1;
  let skipped = 0;
  while (j >= 0 && skipped < 3) {
    const prev = items[j]!;
    if (prev.kind === 'prep') return true;
    if (prev.kind === 'punct' || prev.kind === 'speechVerb' || prev.kind === 'actionVerb') {
      return false;
    }
    if (
      (prev.kind === 'objPronoun' && prev.pronoun === 'her') ||
      (prev.kind === 'word' && (prev.lower === 'the' || prev.lower === 'a' || prev.lower === 'an' || prev.lower === 'his' || prev.lower === 'her' || prev.lower === 'my' || prev.lower === 'dear' || prev.lower === 'old' || prev.lower === 'poor' || prev.lower === 'young'))
    ) {
      j -= 1;
      skipped += 1;
      continue;
    }
    return false;
  }
  return false;
}

function isSubjectEligibleMention(
  item: ClauseItem,
  index: number,
  items: readonly ClauseItem[],
  clusters: readonly ClusterCausalInfo[],
  windowEnd: number,
): boolean {
  if (item.kind !== 'mention' || item.isPossessive) return false;
  if (isPrecededByBlockingPrep(items, index)) return false;
  return getCausalClusterState(clusters, item.clusterIndex, windowEnd) !== null;
}

/**
 * Checks whether an addressee preposition (`to`, `at`, `toward`, `towards`) at `prepIdx`
 * is licensed by a governing speech or gaze/action verb in the same clause rather than
 * a motion/spatial phrase ("walked to <Place>", "arrived at <Place>").
 */
function isAddresseePrepositionLicensed(
  items: readonly ClauseItem[],
  prepIdx: number,
): boolean {
  const minIdx = Math.max(0, prepIdx - 6);
  for (let i = prepIdx - 1; i >= minIdx; i -= 1) {
    const prev = items[i]!;
    if (prev.kind === 'punct') {
      if (
        prev.raw === '.' ||
        prev.raw === '!' ||
        prev.raw === '?' ||
        prev.raw === ';' ||
        prev.raw === ':'
      ) {
        return false;
      }
      continue;
    }
    if (prev.kind === 'speechVerb') {
      return true;
    }
    if (prev.kind === 'actionVerb') {
      if (MOTION_SPATIAL_WORDS.has(prev.verb)) return false;
      if (ADDRESSEE_ACTION_VERBS.has(prev.verb)) return true;
    } else if (prev.kind === 'word') {
      if (MOTION_SPATIAL_WORDS.has(prev.lower)) return false;
      if (ADDRESSEE_ACTION_VERBS.has(prev.lower)) return true;
    }
  }
  return false;
}

const WITH_ADDRESSEE_VERBS: ReadonlySet<string> = new Set([
  'spoke', 'speak', 'speaks', 'speaking', 'spoken',
  'talked', 'talk', 'talks', 'talking',
  'conversed', 'converse', 'converses', 'conversing',
  'chatted', 'chat', 'chats', 'chatting',
  'argued', 'argue', 'argues', 'arguing',
  'pleaded', 'plead', 'pleads', 'pleading',
  'reasoned', 'reason', 'reasons', 'reasoning',
  'remonstrated', 'remonstrate', 'remonstrates', 'remonstrating',
]);

const OF_ADDRESSEE_VERBS: ReadonlySet<string> = new Set([
  'asked', 'ask', 'asks', 'asking',
  'inquired', 'inquire', 'inquires', 'inquiring',
  'enquired', 'enquire', 'enquires', 'enquiring',
  'begged', 'beg', 'begs', 'begging',
  'demanded', 'demand', 'demands', 'demanding',
]);

function isSpecialAddresseePrepLicensed(
  items: readonly ClauseItem[],
  prepIdx: number,
  prep: string,
): boolean {
  const verbSet = prep === 'with' ? WITH_ADDRESSEE_VERBS : prep === 'of' ? OF_ADDRESSEE_VERBS : null;
  if (!verbSet) return false;
  const minIdx = Math.max(0, prepIdx - 4);
  for (let i = prepIdx - 1; i >= minIdx; i -= 1) {
    const prev = items[i]!;
    if (prev.kind === 'punct') {
      if (prev.raw === '.' || prev.raw === '!' || prev.raw === '?' || prev.raw === ';' || prev.raw === ':') {
        return false;
      }
      continue;
    }
    const word = prev.kind === 'speechVerb' || prev.kind === 'actionVerb' ? prev.verb : prev.kind === 'word' ? prev.lower : null;
    if (word !== null && verbSet.has(word)) {
      return true;
    }
  }
  return false;
}

function extractAddresseeFromClause(
  items: readonly ClauseItem[],
  verbIndex: number | null,
  speakerClusterIndex: number | null,
  clusters: readonly ClusterCausalInfo[],
  windowEnd: number,
  options?: { readonly includeSpecialPreps?: boolean; readonly requireLicensedPrep?: boolean },
): AddresseeMatch {
  const checkDirectObjectAfterVerb = (vIdx: number): AddresseeMatch | null => {
    const verbItem = items[vIdx];
    if (!verbItem || verbItem.kind !== 'speechVerb' || !verbItem.isAddresseeVerb) {
      return null;
    }
    for (let j = vIdx + 1; j < Math.min(items.length, vIdx + 4); j += 1) {
      const cur = items[j]!;
      if (cur.kind === 'punct' && (cur.raw === '.' || cur.raw === ';' || cur.raw === '!' || cur.raw === '?')) {
        break;
      }
      if (cur.kind === 'mention' && !cur.isPossessive && cur.clusterIndex !== speakerClusterIndex) {
        if (getCausalClusterState(clusters, cur.clusterIndex, windowEnd) !== null) {
          return { clusterIndex: cur.clusterIndex, pronoun: null, isDirectExplicit: true, isDirectObject: true };
        }
      }
      if (cur.kind === 'objPronoun' && isObjectPronounUse(items, j)) {
        return { clusterIndex: null, pronoun: cur.pronoun, isDirectExplicit: true, isDirectObject: true };
      }
      if (cur.kind === 'prep') break;
    }
    return null;
  };

  // 1. Direct object of an addressee speech verb ("Clara told Julian", "Clara asked her")
  if (verbIndex !== null) {
    const direct = checkDirectObjectAfterVerb(verbIndex);
    if (direct !== null) return direct;
  } else {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i]!.kind === 'speechVerb' && (items[i] as Extract<ClauseItem, { kind: 'speechVerb' }>).isAddresseeVerb) {
        const direct = checkDirectObjectAfterVerb(i);
        if (direct !== null) return direct;
      }
    }
  }

  // 2. Prepositional addressee ("said to Julian", "turning to him", "spoke with Julian", "asked of him")
  const includeSpecial = options?.includeSpecialPreps === true;
  const requireLicensed = options?.requireLicensedPrep === true;
  let sameSentenceStart = 0;
  if (verbIndex !== null) {
    for (let s = verbIndex - 1; s >= 0; s -= 1) {
      const it = items[s]!;
      if (it.kind === 'punct' && (it.raw === '.' || it.raw === '!' || it.raw === '?' || it.raw === ';')) {
        sameSentenceStart = s + 1;
        break;
      }
    }
  }
  let pronounFallback: AddresseePronoun | null = null;
  let pronounFallbackLicensed = false;
  let crossSentenceFallback: { clusterIndex: number; pronoun: null; isDirectExplicit: false } | null = null;
  for (let j = 0; j < items.length - 1; j += 1) {
    const cur = items[j]!;
    const isStandardPrep = cur.kind === 'prep' && cur.isAddresseePrep;
    const isSpecialPrep = includeSpecial && cur.kind === 'prep' && (cur.prep === 'with' || cur.prep === 'of');
    if (isStandardPrep || isSpecialPrep) {
      const inSameSentence = j >= sameSentenceStart;
      const licensed =
        inSameSentence &&
        (isStandardPrep
          ? isAddresseePrepositionLicensed(items, j)
          : isSpecialAddresseePrepLicensed(items, j, cur.prep));
      if (requireLicensed && !licensed) {
        continue;
      }
      if (isSpecialPrep && !licensed) {
        continue;
      }
      for (let k = j + 1; k < Math.min(items.length, j + 4); k += 1) {
        const target = items[k]!;
        if (target.kind === 'mention' && !target.isPossessive && target.clusterIndex !== speakerClusterIndex) {
          if (getCausalClusterState(clusters, target.clusterIndex, windowEnd) !== null) {
            if (inSameSentence) {
              return { clusterIndex: target.clusterIndex, pronoun: null, isDirectExplicit: licensed };
            }
            if (crossSentenceFallback === null) {
              crossSentenceFallback = { clusterIndex: target.clusterIndex, pronoun: null, isDirectExplicit: false };
            }
            break;
          }
        }
        if (target.kind === 'objPronoun' && isObjectPronounUse(items, k) && pronounFallback === null) {
          pronounFallback = target.pronoun;
          pronounFallbackLicensed = licensed;
          break;
        }
        if (target.kind === 'punct' || target.kind === 'speechVerb' || target.kind === 'actionVerb') {
          break;
        }
      }
    }
  }

  if (crossSentenceFallback !== null) {
    return crossSentenceFallback;
  }
  return { clusterIndex: null, pronoun: pronounFallback, isDirectExplicit: pronounFallbackLicensed };
}

function hasDemographicPostModifier(items: readonly ClauseItem[], nounIdx: number): boolean {
  const nextAfterNoun = items[nounIdx + 1];
  return (
    nextAfterNoun !== undefined &&
    ((nextAfterNoun.kind === 'word' && DEMOGRAPHIC_POST_MODIFIERS.has(nextAfterNoun.lower)) ||
      (nextAfterNoun.kind === 'prep' && DEMOGRAPHIC_POST_MODIFIERS.has(nextAfterNoun.prep)))
  );
}

function isBlockedDemographicForward(items: readonly ClauseItem[], startIdx: number): boolean {
  const first = items[startIdx];
  if (!first || first.kind !== 'word' || first.lower !== 'the') return false;
  let cursor = startIdx + 1;
  let adjCount = 0;
  let hasContrastive = false;
  while (cursor < items.length && adjCount < 2) {
    const candidate = items[cursor]!;
    if (candidate.kind === 'word' && (ROLE_ADJECTIVES.has(candidate.lower) || CONTRASTIVE_DEMOGRAPHIC_ADJECTIVES.has(candidate.lower))) {
      if (CONTRASTIVE_DEMOGRAPHIC_ADJECTIVES.has(candidate.lower)) {
        hasContrastive = true;
      }
      cursor += 1;
      adjCount += 1;
    } else {
      break;
    }
  }
  const nounItem = items[cursor];
  if (!nounItem || nounItem.kind !== 'word') return false;
  if (!GENERIC_DEMOGRAPHIC_NOUNS.has(nounItem.lower)) return false;
  return hasContrastive || hasDemographicPostModifier(items, cursor);
}

function matchDemographicForward(
  items: readonly ClauseItem[],
  startIdx: number,
): { readonly pronoun: 'he' | 'she'; readonly end: number } | null {
  const first = items[startIdx];
  if (!first || first.kind !== 'word' || first.lower !== 'the') return null;
  let cursor = startIdx + 1;
  let adjCount = 0;
  while (cursor < items.length && adjCount < 2) {
    const candidate = items[cursor]!;
    if (
      candidate.kind === 'word' &&
      ROLE_ADJECTIVES.has(candidate.lower) &&
      !CONTRASTIVE_DEMOGRAPHIC_ADJECTIVES.has(candidate.lower)
    ) {
      cursor += 1;
      adjCount += 1;
    } else {
      break;
    }
  }
  const nounItem = items[cursor];
  if (!nounItem || nounItem.kind !== 'word' || hasDemographicPostModifier(items, cursor)) {
    return null;
  }
  const gender = GENERIC_DEMOGRAPHIC_NOUNS.get(nounItem.lower);
  if (gender !== 'male' && gender !== 'female') return null;
  return { pronoun: gender === 'male' ? 'he' : 'she', end: nounItem.end };
}

function matchDemographicBackward(
  items: readonly ClauseItem[],
  nounIdx: number,
): { readonly pronoun: 'he' | 'she'; readonly startIdx: number; readonly end: number } | null {
  const nounItem = items[nounIdx];
  if (!nounItem || nounItem.kind !== 'word' || hasDemographicPostModifier(items, nounIdx)) {
    return null;
  }
  const gender = GENERIC_DEMOGRAPHIC_NOUNS.get(nounItem.lower);
  if (gender !== 'male' && gender !== 'female') return null;
  let cursor = nounIdx - 1;
  let adjCount = 0;
  while (cursor >= 0 && adjCount < 2) {
    const candidate = items[cursor]!;
    if (
      candidate.kind === 'word' &&
      ROLE_ADJECTIVES.has(candidate.lower) &&
      !CONTRASTIVE_DEMOGRAPHIC_ADJECTIVES.has(candidate.lower)
    ) {
      cursor -= 1;
      adjCount += 1;
    } else {
      break;
    }
  }
  const det = items[cursor];
  if (!det || det.kind !== 'word' || det.lower !== 'the') return null;
  return { pronoun: gender === 'male' ? 'he' : 'she', startIdx: cursor, end: nounItem.end };
}

function matchDemographicText(raw: string): 'he' | 'she' | null {
  const words = raw.trim().toLowerCase().split(/\s+/);
  if (words.length < 2 || words.length > 4 || words[0] !== 'the') return null;
  for (let i = 1; i < words.length - 1; i += 1) {
    const adj = words[i]!;
    if (!ROLE_ADJECTIVES.has(adj) || CONTRASTIVE_DEMOGRAPHIC_ADJECTIVES.has(adj)) {
      return null;
    }
  }
  const head = words[words.length - 1]!;
  const gender = GENERIC_DEMOGRAPHIC_NOUNS.get(head);
  if (gender !== 'male' && gender !== 'female') return null;
  return gender === 'male' ? 'he' : 'she';
}

function extractDemographicHeadNoun(raw: string): string | null {
  const words = raw.trim().toLowerCase().split(/\s+/);
  if (words.length < 2 || words.length > 4 || words[0] !== 'the') return null;
  const head = words[words.length - 1]!;
  return GENERIC_DEMOGRAPHIC_NOUNS.has(head) ? head : null;
}

function hasRecentIndefiniteDemographicIntro(
  text: string,
  headNoun: string,
  quoteStart: number,
  maxLookback = 1200,
): boolean {
  const lookbackStart = Math.max(0, quoteStart - maxLookback);
  let slice = text.slice(lookbackStart, quoteStart);
  const sceneBreakMatch = SCENE_BREAK_RE.exec(slice);
  if (sceneBreakMatch) {
    let lastBreakEnd = sceneBreakMatch.index + sceneBreakMatch[0].length;
    const globalRe = new RegExp(SCENE_BREAK_RE.source, 'g');
    let m: RegExpExecArray | null = globalRe.exec(slice);
    while (m !== null) {
      lastBreakEnd = m.index + m[0].length;
      m = globalRe.exec(slice);
    }
    slice = slice.slice(lastBreakEnd);
  }
  // Strip quoted spans so predicate nominals inside dialogue ("He is a good man") do not count as introductions
  slice = slice.replace(/["\u201C][^"\u201D]*["\u201D]/g, ' ');
  // Exclude copular predicate nominals describing an already-known person ("she was a girl", "like a man")
  const introRe = new RegExp(
    `(?<!\\b(?:he|she|it|who|as|like)\\s+(?:(?:is|was|were|be|been|being|became|become|seemed)\\s+)?)\\b(?:a|an)\\s+(?:[a-z]+\\s+){0,2}${headNoun}\\b`,
    'i',
  );
  return introRe.test(slice);
}

/**
 * Parses an explicit speech-verb tag from a tokenized clause.
 * Handles both normal (`SUBJECT VERB`) and inverted (`VERB SUBJECT`) orders,
 * with non-inverted taking precedence when a valid subject precedes the verb.
 */
function parseExplicitTagFromItems(
  text: string,
  items: readonly ClauseItem[],
  preferLastVerb: boolean,
  clusters: readonly ClusterCausalInfo[],
  windowEnd: number,
): ExplicitTagMatch | null {
  if (items.length === 0) return null;

  const verbIndices: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (items[i]!.kind === 'speechVerb') {
      verbIndices.push(i);
    }
  }
  if (verbIndices.length === 0) return null;

  if (preferLastVerb) {
    verbIndices.reverse();
  }

  let demographicFallback: ExplicitTagMatch | null = null;

  for (const vIdx of verbIndices) {
    // Pass 1: Non-inverted SUBJECT ... VERB (search backward from vIdx within the same clause)
    let subjMention: number | null = null;
    let subjPronoun: 'he' | 'she' | 'i' | null = null;
    let demoSubj: { readonly pronoun: 'he' | 'she'; readonly end: number; readonly clusterIndex?: number; readonly headNoun?: string } | null = null;
    let commaDepth = 0;
    let seenRelativeWho = false;

    for (let j = vIdx - 1; j >= 0; j -= 1) {
      const cur = items[j]!;
      if (cur.kind === 'punct') {
        if (cur.raw === '.' || cur.raw === '!' || cur.raw === '?' || cur.raw === ';') {
          break;
        }
        if (cur.raw === ',') {
          commaDepth += 1;
          if (commaDepth > 2) break;
        }
        continue;
      }
      if (cur.kind === 'speechVerb') {
        break;
      }
      // Relative pronoun "who" takes the immediately preceding NP as its antecedent even when
      // that NP is a prepositional object in the matrix clause ("glanced at Clara, who said,").
      if (cur.kind === 'word' && cur.lower === 'who') {
        seenRelativeWho = true;
        continue;
      }
      if (
        isSubjectEligibleMention(cur, j, items, clusters, windowEnd) ||
        (seenRelativeWho &&
          cur.kind === 'mention' &&
          !cur.isPossessive &&
          getCausalClusterState(clusters, cur.clusterIndex, windowEnd) !== null)
      ) {
        const mentionItem = cur as Extract<ClauseItem, { kind: 'mention' }>;
        const causalState = getCausalClusterState(clusters, mentionItem.clusterIndex, windowEnd);
        if (causalState !== null && causalState.isDemographicRole && !hasDemographicPostModifier(items, j)) {
          const rawDemo = text.slice(mentionItem.start, mentionItem.end);
          const demoPronoun = matchDemographicText(rawDemo);
          if (demoPronoun !== null) {
            if (demoSubj === null) {
              const headNoun = extractDemographicHeadNoun(rawDemo);
              demoSubj = {
                pronoun: demoPronoun,
                end: mentionItem.end,
                clusterIndex: mentionItem.clusterIndex,
                ...(headNoun !== null ? { headNoun } : {}),
              };
            }
            continue;
          }
        }
        subjMention = mentionItem.clusterIndex;
        break;
      }
      if (
        cur.kind === 'mention' &&
        !cur.isPossessive &&
        demoSubj === null &&
        getCausalClusterState(clusters, cur.clusterIndex, windowEnd) === null &&
        !hasDemographicPostModifier(items, j) &&
        (seenRelativeWho || !isPrecededByBlockingPrep(items, j))
      ) {
        const demoPronoun = matchDemographicText(text.slice(cur.start, cur.end));
        if (demoPronoun !== null) {
          demoSubj = { pronoun: demoPronoun, end: cur.end };
        }
      }
      if (cur.kind === 'pronoun' && !isPrecededByBlockingPrep(items, j)) {
        subjPronoun = cur.pronoun;
        break;
      }
      if (cur.kind === 'word' && demoSubj === null) {
        const demo = matchDemographicBackward(items, j);
        if (demo !== null && (seenRelativeWho || !isPrecededByBlockingPrep(items, demo.startIdx))) {
          demoSubj = { pronoun: demo.pronoun, end: demo.end };
        }
      }
    }

    const verbItem = items[vIdx] as Extract<ClauseItem, { kind: 'speechVerb' }>;

    if (subjMention !== null || subjPronoun !== null) {
      const addressee = extractAddresseeFromClause(items, vIdx, subjMention, clusters, windowEnd);
      return {
        speakerClusterIndex: subjMention,
        speakerPronoun: subjPronoun,
        addresseeClusterIndex: addressee.clusterIndex,
        addresseePronoun: addressee.pronoun,
        ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
        ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
        isReplyVerb: verbItem.isReplyVerb,
      };
    }

    if (demoSubj !== null && demographicFallback === null) {
      const addressee = extractAddresseeFromClause(
        items,
        vIdx,
        demoSubj.clusterIndex ?? null,
        clusters,
        windowEnd,
      );
      demographicFallback = {
        speakerClusterIndex: null,
        speakerPronoun: demoSubj.pronoun,
        speakerIsDemographic: true,
        ...(demoSubj.clusterIndex !== undefined ? { demographicClusterIndex: demoSubj.clusterIndex } : {}),
        ...(demoSubj.headNoun !== undefined ? { demographicHeadNoun: demoSubj.headNoun } : {}),
        speakerEvidenceEnd: demoSubj.end,
        addresseeClusterIndex: addressee.clusterIndex,
        addresseePronoun: addressee.pronoun,
        ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
        ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
        isReplyVerb: verbItem.isReplyVerb,
      };
    }

    // Pass 2: Inverted VERB [adverbs] SUBJECT (e.g. "said Clara", "replied the Captain", "said he")
    let skippedAdverbs = 0;
    for (let j = vIdx + 1; j < items.length; j += 1) {
      const cur = items[j]!;
      if (cur.kind === 'punct') {
        if (cur.raw === ',' && skippedAdverbs === 0) {
          continue;
        }
        break;
      }
      if (cur.kind === 'prep') {
        // e.g. "said with a smile Miss Vance" is rare; usually "said to Julian" is an addressee, not speaker
        break;
      }
      if (cur.kind === 'mention' && !cur.isPossessive) {
        const causalState = getCausalClusterState(clusters, cur.clusterIndex, windowEnd);
        if (causalState !== null && !causalState.isDemographicRole) {
          const addressee = extractAddresseeFromClause(items, vIdx, cur.clusterIndex, clusters, windowEnd);
          return {
            speakerClusterIndex: cur.clusterIndex,
            speakerPronoun: null,
            addresseeClusterIndex: addressee.clusterIndex,
            addresseePronoun: addressee.pronoun,
            ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
            ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
            isReplyVerb: verbItem.isReplyVerb,
          };
        }
        if (demographicFallback === null && !hasDemographicPostModifier(items, j)) {
          const rawDemo = text.slice(cur.start, cur.end);
          const demoPronoun = matchDemographicText(rawDemo);
          if (demoPronoun !== null) {
            const headNoun = extractDemographicHeadNoun(rawDemo);
            const addressee = extractAddresseeFromClause(
              items,
              vIdx,
              causalState !== null ? cur.clusterIndex : null,
              clusters,
              windowEnd,
            );
            demographicFallback = {
              speakerClusterIndex: null,
              speakerPronoun: demoPronoun,
              speakerIsDemographic: true,
              ...(causalState !== null ? { demographicClusterIndex: cur.clusterIndex } : {}),
              ...(headNoun !== null ? { demographicHeadNoun: headNoun } : {}),
              speakerEvidenceEnd: cur.end,
              addresseeClusterIndex: addressee.clusterIndex,
              addresseePronoun: addressee.pronoun,
              ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
              ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
              isReplyVerb: verbItem.isReplyVerb,
            };
            break;
          }
        }
        if (causalState !== null) {
          const addressee = extractAddresseeFromClause(items, vIdx, cur.clusterIndex, clusters, windowEnd);
          return {
            speakerClusterIndex: cur.clusterIndex,
            speakerPronoun: null,
            addresseeClusterIndex: addressee.clusterIndex,
            addresseePronoun: addressee.pronoun,
            ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
            ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
            isReplyVerb: verbItem.isReplyVerb,
          };
        }
        if (
          demographicFallback === null &&
          (() => {
            const words = text.slice(cur.start, cur.end).trim().toLowerCase().split(/\s+/);
            if (words.length < 2 || words.length > 4 || words[0] !== 'the') return false;
            const head = words[words.length - 1]!;
            if (!GENERIC_DEMOGRAPHIC_NOUNS.has(head)) return false;
            let hasContrastive = false;
            for (let wi = 1; wi < words.length - 1; wi += 1) {
              const w = words[wi]!;
              if (CONTRASTIVE_DEMOGRAPHIC_ADJECTIVES.has(w)) {
                hasContrastive = true;
              } else if (!ROLE_ADJECTIVES.has(w)) {
                return false;
              }
            }
            return hasContrastive || hasDemographicPostModifier(items, j);
          })()
        ) {
          const addressee = extractAddresseeFromClause(items, vIdx, null, clusters, windowEnd);
          demographicFallback = {
            speakerClusterIndex: null,
            speakerPronoun: null,
            speakerIsBlockedDemographic: true,
            addresseeClusterIndex: addressee.clusterIndex,
            addresseePronoun: addressee.pronoun,
            ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
            ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
            isReplyVerb: verbItem.isReplyVerb,
          };
        }
        break;
      }
      if (cur.kind === 'pronoun') {
        const addressee = extractAddresseeFromClause(items, vIdx, null, clusters, windowEnd);
        return {
          speakerClusterIndex: null,
          speakerPronoun: cur.pronoun,
          addresseeClusterIndex: addressee.clusterIndex,
          addresseePronoun: addressee.pronoun,
          ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
          ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
          isReplyVerb: verbItem.isReplyVerb,
        };
      }
      if (cur.kind === 'word' && cur.lower === 'the') {
        const demo = matchDemographicForward(items, j);
        if (demo !== null && demographicFallback === null) {
          const addressee = extractAddresseeFromClause(items, vIdx, null, clusters, windowEnd);
          demographicFallback = {
            speakerClusterIndex: null,
            speakerPronoun: demo.pronoun,
            speakerIsDemographic: true,
            speakerEvidenceEnd: demo.end,
            addresseeClusterIndex: addressee.clusterIndex,
            addresseePronoun: addressee.pronoun,
            ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
            ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
            isReplyVerb: verbItem.isReplyVerb,
          };
        } else if (demo === null && demographicFallback === null && isBlockedDemographicForward(items, j)) {
          const addressee = extractAddresseeFromClause(items, vIdx, null, clusters, windowEnd);
          demographicFallback = {
            speakerClusterIndex: null,
            speakerPronoun: null,
            speakerIsBlockedDemographic: true,
            addresseeClusterIndex: addressee.clusterIndex,
            addresseePronoun: addressee.pronoun,
            ...(addressee.isDirectExplicit ? { addresseeIsDirectExplicit: true } : {}),
            ...(addressee.isDirectObject ? { addresseeIsDirectObject: true } : {}),
            isReplyVerb: verbItem.isReplyVerb,
          };
        }
        break;
      }
      if (
        cur.kind === 'word' &&
        (ADVERB_SKIP_WORDS.has(cur.lower) ||
          VOCATIVE_LEAD_INS.has(cur.lower) ||
          cur.lower.endsWith('ly')) &&
        skippedAdverbs < 3
      ) {
        skippedAdverbs += 1;
        continue;
      }
      break;
    }
  }

  return demographicFallback;
}

/**
 * Extracts vocative addressee cluster indices from inside a quotation's spans.
 * A non-possessive promoted mention is treated as a vocative when delimited by
 * initial, medial, or final address punctuation inside the quote.
 */
function extractVocatives(
  text: string,
  spans: readonly TextSpan[],
  mentions: readonly CharacterMentionRecord[],
  clusters: readonly ClusterCausalInfo[],
  windowEnd: number,
): number[] {
  const vocatives: number[] = [];
  const seen = new Set<number>();

  for (const span of spans) {
    let mIdx = lowerBoundMentions(mentions, span.start);
    while (mIdx < mentions.length) {
      const m = mentions[mIdx]!;
      if (m.start >= span.end) break;
      mIdx += 1;

      if (m.end > span.end || m.isPossessive) continue;
      if (getCausalClusterState(clusters, m.clusterIndex, windowEnd) === null) continue;
      if (seen.has(m.clusterIndex)) continue;

      const beforeRaw = text.slice(span.start, m.start);
      const afterRaw = text.slice(m.end, span.end);
      const beforeTrim = beforeRaw.trimEnd();
      const afterTrim = afterRaw.trimStart();

      const afterIsDelim =
        afterTrim.length === 0 ||
        afterTrim[0] === ',' ||
        afterTrim[0] === '!' ||
        afterTrim[0] === '?' ||
        afterTrim[0] === '.' ||
        afterTrim[0] === ';' ||
        afterTrim[0] === ':' ||
        afterTrim[0] === '\u2014' ||
        afterTrim.startsWith('--');

      if (!afterIsDelim) continue;

      // 1. Initial vocative: start of quote or preceded only by generic vocative lead-in words
      const beforeWords = beforeTrim
        .toLowerCase()
        .replace(/[,!?;:\u2014-]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const isInitial =
        beforeWords.length === 0 ||
        (beforeWords.length <= 3 && beforeWords.every((w) => VOCATIVE_LEAD_INS.has(w)));

      // 2. Final or medial vocative: preceded by comma / dash (optionally followed by lead-in words like "my dear")
      let isDelimitedBefore = false;
      if (!isInitial && beforeTrim.length > 0) {
        const lastCommaIdx = Math.max(
          beforeTrim.lastIndexOf(','),
          beforeTrim.lastIndexOf('!'),
          beforeTrim.lastIndexOf('?'),
          beforeTrim.lastIndexOf('\u2014'),
          beforeTrim.lastIndexOf('--'),
        );
        if (lastCommaIdx >= 0) {
          const between = beforeTrim
            .slice(lastCommaIdx + 1)
            .toLowerCase()
            .replace(/[-]+/g, ' ')
            .trim()
            .split(/\s+/)
            .filter(Boolean);
          if (between.length <= 2 && between.every((w) => VOCATIVE_LEAD_INS.has(w))) {
            isDelimitedBefore = true;
          }
        }
      }

      if (isInitial || isDelimitedBefore) {
        seen.add(m.clusterIndex);
        vocatives.push(m.clusterIndex);
      }
    }
  }

  return vocatives;
}

function trimClosingQuoteMark(text: string, offset: number, limit: number): number {
  let i = offset;
  while (i < limit && (text[i] === '"' || text[i] === '\u201D' || text[i] === "'" || text[i] === '\u2019')) {
    i += 1;
  }
  return i;
}

function trimOpeningQuoteMark(text: string, offset: number, minOffset: number): number {
  let i = offset;
  while (i > minOffset && (text[i - 1] === '"' || text[i - 1] === '\u201C' || text[i - 1] === "'" || text[i - 1] === '\u2018')) {
    i -= 1;
  }
  return i;
}

/**
 * Extracts a single narrative action-beat subject (character mention or pronoun, plus optional addressee)
 * from a short narration window in the same paragraph as an untagged quotation.
 */
function parseActionBeat(
  items: readonly ClauseItem[],
  preferLastSentence: boolean,
  vocativeSet: ReadonlySet<number>,
  clusters: readonly ClusterCausalInfo[],
  windowEnd: number,
): {
  speakerClusterIndex: number | null;
  speakerPronoun: 'he' | 'she' | 'i' | null;
  addresseeClusterIndex: number | null;
  addresseePronoun: AddresseePronoun | null;
} | null {
  if (items.length === 0) return null;

  // Split into sentences on `.`, `!`, `?`
  const sentences: ClauseItem[][] = [];
  let current: ClauseItem[] = [];
  for (const item of items) {
    current.push(item);
    if (item.kind === 'punct' && (item.raw === '.' || item.raw === '!' || item.raw === '?')) {
      sentences.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    sentences.push(current);
  }

  const targetSentence = preferLastSentence
    ? sentences[sentences.length - 1]
    : sentences[0];
  if (!targetSentence || targetSentence.length === 0 || targetSentence.length > 30) {
    return null;
  }

  // Reject embedded single-quoted clauses (e.g. `... I should like to know how it affects her,'`)
  const lastItem = targetSentence[targetSentence.length - 1];
  if (lastItem && lastItem.kind === 'punct' && (lastItem.raw === "'" || lastItem.raw === '\u2019')) {
    return null;
  }

  // Must contain at least one verb (action or speech) to be a narrative beat
  let hasVerb = false;
  let hasNonAuxVerb = false;
  let subjectCluster: number | null = null;
  let subjectPronoun: 'he' | 'she' | 'i' | null = null;
  let addresseeCluster: number | null = null;
  let addresseePronoun: AddresseePronoun | null = null;

  for (let i = 0; i < targetSentence.length; i += 1) {
    const cur = targetSentence[i]!;
    if (cur.kind === 'actionVerb' || cur.kind === 'speechVerb') {
      hasVerb = true;
      if (cur.kind === 'speechVerb' || !AUXILIARY_ACTION_VERBS.has(cur.verb)) {
        hasNonAuxVerb = true;
      }
    }
    if (subjectCluster === null && subjectPronoun === null) {
      if (isSubjectEligibleMention(cur, i, targetSentence, clusters, windowEnd)) {
        const cIdx = (cur as Extract<ClauseItem, { kind: 'mention' }>).clusterIndex;
        if (!vocativeSet.has(cIdx)) {
          subjectCluster = cIdx;
        }
      } else if (
        cur.kind === 'pronoun' &&
        (cur.pronoun === 'he' || cur.pronoun === 'she' || cur.pronoun === 'i') &&
        !isPrecededByBlockingPrep(targetSentence, i)
      ) {
        subjectPronoun = cur.pronoun;
      }
    }
    if (cur.kind === 'prep' && cur.isAddresseePrep && i + 1 < targetSentence.length) {
      const next = targetSentence[i + 1]!;
      if (
        next.kind === 'mention' &&
        !next.isPossessive &&
        next.clusterIndex !== subjectCluster &&
        getCausalClusterState(clusters, next.clusterIndex, windowEnd) !== null
      ) {
        addresseeCluster = next.clusterIndex;
      } else if (
        addresseeCluster === null &&
        addresseePronoun === null &&
        next.kind === 'objPronoun' &&
        isObjectPronounUse(targetSentence, i + 1)
      ) {
        addresseePronoun = next.pronoun;
      }
    }
  }

  const verbSatisfied = subjectPronoun === 'i' ? hasNonAuxVerb : hasVerb;
  if (verbSatisfied && (subjectCluster !== null || subjectPronoun !== null)) {
    return {
      speakerClusterIndex: subjectCluster,
      speakerPronoun: subjectPronoun,
      addresseeClusterIndex: addresseeCluster,
      addresseePronoun,
    };
  }
  return null;
}

/**
 * Resolves a pronoun speaker (`he` / `she`) to the nearest fitting promoted character,
 * respecting gender compatibility, two-person turn-taking, and anti-vocative exclusions.
 */
function resolveThirdPersonPronoun(
  text: string,
  pronoun: 'he' | 'she',
  quoteStart: number,
  prevQuoteEnd: number,
  sameParagraphAsPrev: boolean,
  closeToPrev: boolean,
  lastSpeaker: number | null,
  lastAddressee: number | null,
  activePair: readonly [number, number] | null,
  vocativeSet: ReadonlySet<number>,
  mentions: readonly CharacterMentionRecord[],
  clusters: readonly ClusterCausalInfo[],
  windowEnd: number,
  options?: {
    readonly excludeDemographicRoles?: boolean;
    readonly lastAddresseeIsDirectExplicit?: boolean;
  },
): number | null {
  const desiredGender: InferredGender = pronoun === 'he' ? 'male' : 'female';
  const excludeDemographicRoles = options?.excludeDemographicRoles === true;
  const lastAddresseeIsDirectExplicit = options?.lastAddresseeIsDirectExplicit === true;

  function fitsGender(cIdx: number): 'exact' | 'unknown' | 'mismatch' {
    const state = getCausalClusterState(clusters, cIdx, windowEnd);
    if (!state) return 'mismatch';
    if (excludeDemographicRoles && state.isDemographicRole) return 'mismatch';
    if (state.gender === desiredGender) return 'exact';
    if (state.gender === 'unknown' && !excludeDemographicRoles) return 'unknown';
    return 'mismatch';
  }

  // 1. Check narrative mentions between prevQuoteEnd and quoteStart (immediate pre-quote context),
  //    splitting into clauses and ranking same-sex candidates by immediate action-beat / clause
  //    proximity and syntactic subject role (before the clause verb and not preceded by a blocking
  //    preposition) rather than letting direct/prepositional objects overwrite subjects.
  let preAnyExact: number | null = null;
  let preSubjectUnknown: number | null = null;
  if (quoteStart > prevQuoteEnd) {
    const preSliceStart = Math.max(0, prevQuoteEnd, quoteStart - 300);
    const preItems = tokenizeClause(text, preSliceStart, quoteStart, mentions);
    const clauses: { items: ClauseItem[]; isCoordinatedVp: boolean }[] = [];
    let currentClause: ClauseItem[] = [];
    let nextIsCoordinated = false;
    for (let pIdx = 0; pIdx < preItems.length; pIdx += 1) {
      const item = preItems[pIdx]!;
      const nextItem = preItems[pIdx + 1];
      const next2Item = preItems[pIdx + 2];
      const isRelativeWord = (it: ClauseItem | undefined): boolean =>
        it !== undefined &&
        it.kind === 'word' &&
        (it.lower === 'who' ||
          it.lower === 'whom' ||
          it.lower === 'whose' ||
          it.lower === 'which' ||
          it.lower === 'that');
      const isRelativeComma =
        item.kind === 'punct' &&
        item.raw === ',' &&
        (isRelativeWord(nextItem) ||
          ((nextItem?.kind === 'prep' ||
            (nextItem?.kind === 'word' &&
              (nextItem.lower === 'during' || nextItem.lower === 'through' || nextItem.lower === 'under'))) &&
            isRelativeWord(next2Item)));
      if (
        item.kind === 'punct' &&
        (item.raw === '.' ||
          item.raw === '!' ||
          item.raw === '?' ||
          item.raw === ';' ||
          item.raw === ':' ||
          (item.raw === ',' && !isRelativeComma))
      ) {
        currentClause.push(item);
        clauses.push({ items: currentClause, isCoordinatedVp: nextIsCoordinated });
        currentClause = [];
        nextIsCoordinated = item.raw === ',';
        continue;
      }
      if (
        item.kind === 'word' &&
        (item.lower === 'and' ||
          item.lower === 'but' ||
          item.lower === 'while' ||
          item.lower === 'when' ||
          item.lower === 'then')
      ) {
        if (currentClause.length > 0) {
          clauses.push({ items: currentClause, isCoordinatedVp: nextIsCoordinated });
          currentClause = [];
        }
        nextIsCoordinated = item.lower === 'and' || item.lower === 'but';
        continue;
      }
      currentClause.push(item);
    }
    if (currentClause.length > 0) {
      clauses.push({ items: currentClause, isCoordinatedVp: nextIsCoordinated });
    }

    let subjectExact: number | null = null;
    let crossedSentenceBoundary = false;
    for (let cIdx = clauses.length - 1; cIdx >= 0; cIdx -= 1) {
      const { items: clause, isCoordinatedVp } = clauses[cIdx]!;
      const lastToken = clause[clause.length - 1];
      if (
        cIdx < clauses.length - 1 &&
        lastToken !== undefined &&
        lastToken.kind === 'punct' &&
        (lastToken.raw === '.' || lastToken.raw === '!' || lastToken.raw === '?')
      ) {
        crossedSentenceBoundary = true;
      }
      const firstToken = clause[0];
      const startsWithCoordinatedVerb =
        isCoordinatedVp &&
        firstToken !== undefined &&
        (firstToken.kind === 'actionVerb' || firstToken.kind === 'speechVerb');
      let seenSubjectBeforeVerb = startsWithCoordinatedVerb;
      let seenVerbAfterSubject = false;
      let clauseSubjectExact: number | null = null;
      let clauseSubjectUnknown: number | null = null;
      let clauseAnyExact: number | null = null;

      for (let i = 0; i < clause.length; i += 1) {
        const item = clause[i]!;
        if (item.kind === 'actionVerb' || item.kind === 'speechVerb') {
          if (seenSubjectBeforeVerb) {
            seenVerbAfterSubject = true;
          }
          continue;
        }
        if (
          (item.kind === 'pronoun' ||
            (item.kind === 'word' && (item.lower === 'who' || item.lower === 'that' || item.lower === 'which'))) &&
          !isPrecededByBlockingPrep(clause, i)
        ) {
          if (!seenVerbAfterSubject) {
            seenSubjectBeforeVerb = true;
          }
          continue;
        }
        if (item.kind !== 'mention' || item.isPossessive || vocativeSet.has(item.clusterIndex)) {
          continue;
        }
        const fit = fitsGender(item.clusterIndex);
        const isBlockingPrep = isPrecededByBlockingPrep(clause, i);
        const isSubj = !seenVerbAfterSubject && !isBlockingPrep;
        if (isSubj) {
          seenSubjectBeforeVerb = true;
        }
        if (fit === 'exact') {
          if (!crossedSentenceBoundary || !isBlockingPrep || !sameParagraphAsPrev) {
            clauseAnyExact = item.clusterIndex;
          }
          if (isSubj && clauseSubjectExact === null) {
            clauseSubjectExact = item.clusterIndex;
          }
        } else if (fit === 'unknown' && isSubj && clauseSubjectUnknown === null) {
          clauseSubjectUnknown = item.clusterIndex;
        }
      }

      if (subjectExact === null && clauseSubjectExact !== null) {
        subjectExact = clauseSubjectExact;
        break;
      }
      if (preAnyExact === null && clauseAnyExact !== null) {
        preAnyExact = clauseAnyExact;
      }
      if (preSubjectUnknown === null && clauseSubjectUnknown !== null) {
        preSubjectUnknown = clauseSubjectUnknown;
      }
    }

    if (subjectExact !== null) return subjectExact;
    if (preAnyExact !== null) return preAnyExact;
    if (preSubjectUnknown !== null && sameParagraphAsPrev) return preSubjectUnknown;
  }

  // 2. If starting a new paragraph closely after previous quote, prefer the turn-taking partner
  //    when their gender matches the pronoun
  if (!sameParagraphAsPrev && closeToPrev) {
    if (
      lastAddressee !== null &&
      lastAddressee !== lastSpeaker &&
      !vocativeSet.has(lastAddressee) &&
      fitsGender(lastAddressee) === 'exact'
    ) {
      return lastAddressee;
    }
    if (activePair !== null && lastSpeaker !== null) {
      const other =
        activePair[0] === lastSpeaker
          ? activePair[1]
          : activePair[1] === lastSpeaker
            ? activePair[0]
            : null;
      if (other !== null && !vocativeSet.has(other) && fitsGender(other) === 'exact') {
        return other;
      }
    }
  }

  // 3. Same paragraph continuation: if lastSpeaker fits gender and is not a vocative, prefer lastSpeaker
  if (
    sameParagraphAsPrev &&
    lastSpeaker !== null &&
    !vocativeSet.has(lastSpeaker) &&
    fitsGender(lastSpeaker) === 'exact'
  ) {
    return lastSpeaker;
  }

  // 4. General recency search backward from quoteStart:
  //    strictly prefer narrative mentions (!insideQuotes) with exact gender match over dialogue-internal mentions
  const searchEndIdx = lowerBoundMentions(mentions, quoteStart);
  const maxExactWindow = excludeDemographicRoles ? 800 : 2500;
  const maxUnknownWindow = 600;
  let sceneFloor = Math.max(0, quoteStart - maxExactWindow);
  if (excludeDemographicRoles) {
    const windowSlice = text.slice(sceneFloor, quoteStart);
    const globalBreakRe = new RegExp(SCENE_BREAK_RE.source, 'g');
    let bm: RegExpExecArray | null = globalBreakRe.exec(windowSlice);
    while (bm !== null) {
      sceneFloor = Math.max(sceneFloor, Math.max(0, quoteStart - maxExactWindow) + bm.index + bm[0].length);
      bm = globalBreakRe.exec(windowSlice);
    }
  }
  let fallbackQuoteExact: number | null = null;
  let fallbackUnknown: number | null = null;

  for (let i = searchEndIdx - 1; i >= 0; i -= 1) {
    const m = mentions[i]!;
    if (m.end < sceneFloor) break;
    const dist = quoteStart - m.end;
    if (dist > maxExactWindow) break;
    if (vocativeSet.has(m.clusterIndex)) continue;

    const fit = fitsGender(m.clusterIndex);
    if (fit === 'exact') {
      if (m.insideQuotes) {
        if (!excludeDemographicRoles && fallbackQuoteExact === null && dist <= 800) {
          fallbackQuoteExact = m.clusterIndex;
        }
        continue;
      }
      // When the previous turn addressed a listener via a vocative/turn-addressee that did not
      // match this pronoun's gender (checked in step 2), keep lastSpeaker instead of jumping back
      // up to 800 chars to an unrelated same-gender character outside the exchange.
      const hasNonDirectAddressee = lastAddressee !== null && !lastAddresseeIsDirectExplicit;
      if (
        !sameParagraphAsPrev &&
        closeToPrev &&
        !hasNonDirectAddressee &&
        m.clusterIndex === lastSpeaker
      ) {
        let alternateExact: number | null = null;
        for (let k = i - 1; k >= 0; k -= 1) {
          const prevM = mentions[k]!;
          if (quoteStart - prevM.end > 800) break;
          if (prevM.insideQuotes || prevM.clusterIndex === lastSpeaker || vocativeSet.has(prevM.clusterIndex)) {
            continue;
          }
          if (fitsGender(prevM.clusterIndex) === 'exact') {
            alternateExact = prevM.clusterIndex;
            break;
          }
        }
        return alternateExact ?? m.clusterIndex;
      }
      return m.clusterIndex;
    }

    if (fit === 'unknown' && fallbackUnknown === null && dist <= maxUnknownWindow && !m.insideQuotes) {
      fallbackUnknown = m.clusterIndex;
    }
  }

  return fallbackQuoteExact ?? fallbackUnknown;
}

/**
 * Resolves an object-pronoun addressee (`him`, `her`, or `me`) strictly causally
 * to the nearest fitting promoted character other than `speakerClusterIndex`.
 */
function resolveAddresseePronoun(
  pronoun: AddresseePronoun,
  speakerClusterIndex: number,
  quoteStart: number,
  prevQuoteEnd: number,
  sceneBreak: boolean,
  closeToPrev: boolean,
  lastSpeaker: number | null,
  activePair: readonly [number, number] | null,
  firstPersonNarrator: number | null,
  mentions: readonly CharacterMentionRecord[],
  clusters: readonly ClusterCausalInfo[],
  windowEnd: number,
): number | null {
  if (pronoun === 'me') {
    if (
      firstPersonNarrator !== null &&
      firstPersonNarrator !== speakerClusterIndex &&
      getCausalClusterState(clusters, firstPersonNarrator, windowEnd) !== null
    ) {
      return firstPersonNarrator;
    }
    return null;
  }

  const desiredGender: InferredGender = pronoun === 'him' ? 'male' : 'female';

  function fitsGender(cIdx: number): 'exact' | 'unknown' | 'mismatch' {
    if (cIdx === speakerClusterIndex) return 'mismatch';
    const state = getCausalClusterState(clusters, cIdx, windowEnd);
    if (!state) return 'mismatch';
    if (state.gender === desiredGender) return 'exact';
    if (state.gender === 'unknown') return 'unknown';
    return 'mismatch';
  }

  // 1. Check immediate pre-quote narrative mentions since the previous quotation first
  //    (e.g. `Dr. Elena Reyes checked the compass while Captain Orlov asked her, "..."`)
  if (quoteStart > prevQuoteEnd) {
    const preSliceStart = Math.max(0, prevQuoteEnd, quoteStart - 300);
    const searchEndIdx = lowerBoundMentions(mentions, quoteStart);
    for (let i = searchEndIdx - 1; i >= 0; i -= 1) {
      const m = mentions[i]!;
      if (m.end <= preSliceStart) break;
      if (m.insideQuotes || m.clusterIndex === speakerClusterIndex) continue;
      if (fitsGender(m.clusterIndex) === 'exact') {
        return m.clusterIndex;
      }
    }
  }

  // 2. Prefer the immediately preceding speaker in an ongoing conversation if gender fits
  if (!sceneBreak && closeToPrev && lastSpeaker !== null && fitsGender(lastSpeaker) === 'exact') {
    return lastSpeaker;
  }

  // 3. Prefer the active two-person conversation partner if gender fits
  if (!sceneBreak && activePair !== null) {
    const other =
      activePair[0] === speakerClusterIndex
        ? activePair[1]
        : activePair[1] === speakerClusterIndex
          ? activePair[0]
          : null;
    if (other !== null && fitsGender(other) === 'exact') {
      return other;
    }
  }

  // 4. Search backward for the nearest fitting non-speaker mention before quoteStart
  const searchEndIdx = lowerBoundMentions(mentions, quoteStart);
  const maxExactWindow = 1500;
  const maxQuoteWindow = 600;
  const maxUnknownWindow = 400;
  let fallbackQuoteExact: number | null = null;
  let fallbackUnknown: number | null = null;

  for (let i = searchEndIdx - 1; i >= 0; i -= 1) {
    const m = mentions[i]!;
    const dist = quoteStart - m.end;
    if (dist > maxExactWindow) break;
    if (m.clusterIndex === speakerClusterIndex) continue;

    const fit = fitsGender(m.clusterIndex);
    if (fit === 'exact') {
      if (m.insideQuotes) {
        if (fallbackQuoteExact === null && dist <= maxQuoteWindow) {
          fallbackQuoteExact = m.clusterIndex;
        }
        continue;
      }
      return m.clusterIndex;
    }
    if (fit === 'unknown' && fallbackUnknown === null && dist <= maxUnknownWindow && !m.insideQuotes) {
      fallbackUnknown = m.clusterIndex;
    }
  }

  return fallbackQuoteExact ?? fallbackUnknown;
}

export type DialoguePairSource =
  | 'direct'
  | 'explicit'
  | 'vocative'
  | 'turn'
  | 'speculative'
  | 'highCoSpeak'
  | 'sceneCoSpeak'
  | 'paraNarr';

export interface DialoguePairEvidence {
  readonly speakerClusterIndex: number;
  readonly addresseeClusterIndex: number;
  readonly evidenceOffset: number;
  readonly isDirectExplicit?: boolean;
  readonly source?: DialoguePairSource;
  readonly speakerVerified?: boolean;
}

export interface ResolvedConversationTurn {
  readonly conversationId: number;
  readonly turnIndex: number;
  readonly speakerClusterIndex: number;
  readonly evidenceOffset: number;
  readonly confidence?: AttributionConfidence;
}

export interface QuotationAttributionPassResult {
  readonly attributions: QuotationAttribution[];
  readonly dialoguePairs: readonly DialoguePairEvidence[];
  readonly conversationTurns?: readonly ResolvedConversationTurn[];
  readonly firstSpokeOffsets?: ReadonlyMap<number, number>;
  readonly firstNonLowSpokeOffsets?: ReadonlyMap<number, number>;
  readonly firstHighSpokeOffsets?: ReadonlyMap<number, number>;
}

/**
 * Attributes each quotation in `quotations` to a discovered character using strictly causal,
 * offline, deterministic rules. Leaves `speaker` and `characterId` as `null` when unsure.
 */
export function attributeQuotations(
  text: string,
  quotations: readonly AnalysisQuotationInput[],
  characterPass: CharacterAnalysisPass,
): QuotationAttribution[] {
  return attributeQuotationsWithPairs(text, quotations, characterPass).attributions;
}

/**
 * Same strictly causal speaker attribution pass as `attributeQuotations`, also returning
 * speaker-addressee pairs derived from explicit addressees, vocatives, and turn-taking.
 */
export function attributeQuotationsWithPairs(
  text: string,
  quotations: readonly AnalysisQuotationInput[],
  characterPass: CharacterAnalysisPass,
): QuotationAttributionPassResult {
  if (quotations.length === 0) return { attributions: [], dialoguePairs: [] };

  const { mentions, clusters } = characterPass;
  const paragraphStarts = buildParagraphStarts(text);

  // Order quotations by their first span start while preserving original order for output
  const indexed = quotations.map((q, origIdx) => {
    const sortedSpans = [...q.spans].sort((a, b) => a.start - b.start);
    const firstStart = sortedSpans[0]?.start ?? 0;
    const lastEnd = sortedSpans[sortedSpans.length - 1]?.end ?? firstStart;
    return { q, origIdx, spans: sortedSpans, firstStart, lastEnd };
  });
  indexed.sort((a, b) => a.firstStart - b.firstStart || a.origIdx - b.origIdx);

  const results = new Array<QuotationAttribution>(quotations.length);
  const dialoguePairs: DialoguePairEvidence[] = [];
  const conversationTurns: ResolvedConversationTurn[] = [];

  // Causal conversation state
  let conversationId = 0;
  let conversationTurnIndex = 0;
  let lastSpeaker: number | null = null;
  let lastNonFallbackSpeaker: number | null = null;
  let lastSpeakerWasBootstrap = false;
  let lastSpeakerWasRecoveredFallback = false;
  let lastSpeakerWasNarrativeGuess = false;
  let lastAddressee: number | null = null;
  let lastAddresseeIsDirectExplicit = false;
  let lastAddresseeVotedForNarrator = false;
  let lastQuoteVocative: number | null = null;
  let explicitFirstPersonTurnCount = 0;
  let lastTurnAddressee: number | null = null;
  let activePair: [number, number] | null = null;
  let activePairIsBootstrap = false;
  let activeDialoguePair: [number, number] | null = null;
  let lastQuoteEnd = 0;
  let lastAttributionEnd = 0;
  let lastParagraphIdx = -1;
  let consecutiveNullTurns = 0;
  const recentTurnSpeakers: number[] = [];
  const sceneParticipants = new Map<number, number>();
  const activeSpeakersAndAddressees = new Set<number>();
  let sceneMentionCursor = 0;
  const firstSpokeOffsets = new Map<number, number>();
  const firstNonLowSpokeOffsets = new Map<number, number>();
  const firstHighSpokeOffsets = new Map<number, number>();
  const explicitThirdPersonSpeakers = new Set<number>();
  const recentSceneSpeakers: Array<{
    readonly clusterIndex: number;
    readonly endOffset: number;
    readonly evidenceOffset: number;
  }> = [];
  const recentHighSpeakers: Array<{
    readonly clusterIndex: number;
    readonly endOffset: number;
    readonly evidenceOffset: number;
  }> = [];
  const sceneCoSpeakCounts = new Map<string, number>();
  const dialogueParaCoCounts = new Map<string, number>();

  // Causal first-person narrator tracker (multi-cue: high-confidence narrative/quoted
  // self-introductions kept separate from indirect vocative replies on explicit "I" tags,
  // action beats, and "to me" + vocative turns)
  const selfIntroVotes = new Map<number, number>();
  const vocativeVotes = new Map<number, number>();
  let totalSelfIntroVotes = 0;
  let totalVocativeVotes = 0;
  let establishedNarrator: number | null = null;
  let establishedNarratorSource: 'self-intro' | 'vocative' | null = null;
  let narratorMentionCursor = 0;
  let narratorScanOffset = 0;

  function recordFirstPersonVote(clusterIndex: number, weight: number, isSelfIntro = false): void {
    if (clusterIndex === NARRATOR_SENTINEL || weight <= 0) return;
    if (isSelfIntro) {
      selfIntroVotes.set(clusterIndex, (selfIntroVotes.get(clusterIndex) ?? 0) + weight);
      totalSelfIntroVotes += weight;
    } else {
      // Characters already attributed via explicit third-person speech tags are not the first-person narrator
      if (explicitThirdPersonSpeakers.has(clusterIndex)) return;
      vocativeVotes.set(clusterIndex, (vocativeVotes.get(clusterIndex) ?? 0) + weight);
      totalVocativeVotes += weight;
    }
  }

  function scanNarrativeSelfIntros(rangeStart: number, rangeEnd: number): void {
    if (rangeEnd <= rangeStart) return;
    if (narratorMentionCursor < mentions.length && mentions[narratorMentionCursor]!.start < rangeStart) {
      narratorMentionCursor = lowerBoundMentions(mentions, rangeStart);
    }
    while (narratorMentionCursor < mentions.length) {
      const m = mentions[narratorMentionCursor]!;
      if (m.start >= rangeEnd) break;
      narratorMentionCursor += 1;
      if (m.end > rangeEnd || m.insideQuotes || m.isPossessive) continue;
      const mParaStart = paragraphStarts[getParagraphIndex(paragraphStarts, m.start)] ?? 0;
      if (matchesSelfIntroPrefix(text, mParaStart, m.start)) {
        recordFirstPersonVote(m.clusterIndex, 2, true);
      }
    }
  }

  function scanQuotedSelfIntros(quoteSpans: readonly TextSpan[]): void {
    for (const span of quoteSpans) {
      let mIdx = lowerBoundMentions(mentions, span.start);
      while (mIdx < mentions.length) {
        const m = mentions[mIdx]!;
        if (m.start >= span.end) break;
        mIdx += 1;
        if (m.end > span.end || m.isPossessive) continue;
        if (matchesSelfIntroPrefix(text, span.start, m.start)) {
          recordFirstPersonVote(m.clusterIndex, 2, true);
        }
      }
    }
  }

  function getFirstPersonNarrator(windowEnd: number): number | null {
    if (totalSelfIntroVotes < 2 && totalVocativeVotes < 2) return null;

    // 1. High-confidence self-introductions always take precedence over indirect vocative votes,
    //    allowing causal override of an earlier noisy vocative winner.
    if (totalSelfIntroVotes >= 2) {
      let bestSelfCluster: number | null = null;
      let bestSelfVotes = 0;
      let bestSelfVocTiebreak = 0;
      let secondSelfVotes = 0;
      for (const [cIdx, votes] of selfIntroVotes) {
        if (getCausalClusterState(clusters, cIdx, windowEnd) === null) continue;
        const vocTie = vocativeVotes.get(cIdx) ?? 0;
        if (
          votes > bestSelfVotes ||
          (votes === bestSelfVotes && vocTie > bestSelfVocTiebreak)
        ) {
          secondSelfVotes = bestSelfVotes;
          bestSelfVotes = votes;
          bestSelfVocTiebreak = vocTie;
          bestSelfCluster = cIdx;
        } else if (votes > secondSelfVotes) {
          secondSelfVotes = votes;
        }
      }
      if (bestSelfCluster !== null && bestSelfVotes >= 2) {
        if (
          bestSelfVotes > secondSelfVotes ||
          establishedNarrator === null ||
          establishedNarratorSource !== 'self-intro'
        ) {
          establishedNarrator = bestSelfCluster;
          establishedNarratorSource = 'self-intro';
          return bestSelfCluster;
        }
      }
      if (
        establishedNarrator !== null &&
        establishedNarratorSource === 'self-intro' &&
        getCausalClusterState(clusters, establishedNarrator, windowEnd) !== null
      ) {
        return establishedNarrator;
      }
    }

    // 2. Indirect vocative consensus (excluding explicit third-person speakers).
    //    Re-evaluate causally so an earlier noisy vocative vote cannot permanently lock the narrator.
    let bestVocCluster: number | null = null;
    let bestVocVotes = 0;
    let secondVocVotes = 0;
    for (const [cIdx, votes] of vocativeVotes) {
      if (explicitThirdPersonSpeakers.has(cIdx)) continue;
      if (getCausalClusterState(clusters, cIdx, windowEnd) === null) continue;
      if (votes > bestVocVotes) {
        secondVocVotes = bestVocVotes;
        bestVocVotes = votes;
        bestVocCluster = cIdx;
      } else if (votes > secondVocVotes) {
        secondVocVotes = votes;
      }
    }

    if (bestVocCluster !== null && bestVocVotes >= 2 && bestVocVotes >= secondVocVotes * 2) {
      establishedNarrator = bestVocCluster;
      establishedNarratorSource = 'vocative';
      return bestVocCluster;
    }

    if (
      establishedNarrator !== null &&
      establishedNarratorSource === 'vocative' &&
      !explicitThirdPersonSpeakers.has(establishedNarrator) &&
      getCausalClusterState(clusters, establishedNarrator, windowEnd) !== null
    ) {
      return establishedNarrator;
    }

    return null;
  }

  function promoteNarratorSentinel(narratorCluster: number): void {
    if (lastSpeaker === NARRATOR_SENTINEL) {
      lastSpeaker = narratorCluster;
    }
    if (lastNonFallbackSpeaker === NARRATOR_SENTINEL) {
      lastNonFallbackSpeaker = narratorCluster;
    }
    if (lastAddressee === NARRATOR_SENTINEL) {
      lastAddressee = narratorCluster;
    }
    if (lastTurnAddressee === NARRATOR_SENTINEL) {
      lastTurnAddressee = narratorCluster;
    }
    for (let i = 0; i < recentTurnSpeakers.length; i += 1) {
      if (recentTurnSpeakers[i] === NARRATOR_SENTINEL) {
        recentTurnSpeakers[i] = narratorCluster;
      }
    }
    if (activePair !== null) {
      const a = activePair[0] === NARRATOR_SENTINEL ? narratorCluster : activePair[0];
      const b = activePair[1] === NARRATOR_SENTINEL ? narratorCluster : activePair[1];
      activePair = a !== b ? [a, b] : null;
    }
    if (activeDialoguePair !== null) {
      const a = activeDialoguePair[0] === NARRATOR_SENTINEL ? narratorCluster : activeDialoguePair[0];
      const b = activeDialoguePair[1] === NARRATOR_SENTINEL ? narratorCluster : activeDialoguePair[1];
      activeDialoguePair = a !== b ? [a, b] : null;
    }
  }

  for (let idx = 0; idx < indexed.length; idx += 1) {
    const entry = indexed[idx]!;
    const { q, origIdx, spans, firstStart, lastEnd } = entry;

    if (spans.length === 0) {
      results[origIdx] = { quoteId: q.id, speaker: null, characterId: null };
      continue;
    }

    const startParaIdx = getParagraphIndex(paragraphStarts, firstStart);
    const endParaIdx = getParagraphIndex(paragraphStarts, lastEnd);
    const endParaEnd = getParagraphEnd(text, paragraphStarts, endParaIdx);
    const nextQuoteStart = idx + 1 < indexed.length ? indexed[idx + 1]!.firstStart : text.length;
    const postMaxOffset = Math.min(endParaEnd, nextQuoteStart);
    const quoteTail = text
      .slice(Math.max(firstStart, lastEnd - 6), lastEnd)
      .trimEnd()
      .replace(/["\u201D'\u2019]+$/, '')
      .trimEnd();
    const prevQuoteEndedMidSentence =
      quoteTail.endsWith(',') || quoteTail.endsWith('--') || quoteTail.endsWith('\u2014');
    const windowEnd = findPostQuoteWindowEnd(text, lastEnd, postMaxOffset);

    // Check for scene/chapter break since the previous quotation
    const gapSincePrev = idx > 0 ? firstStart - lastQuoteEnd : Number.POSITIVE_INFINITY;
    const hasExplicitSceneBreak =
      gapSincePrev > 0 && SCENE_BREAK_RE.test(text.slice(lastQuoteEnd, firstStart));
    const sceneBreak = idx === 0 || gapSincePrev > 1200 || hasExplicitSceneBreak;
    const coSpeakSceneBreak = idx === 0 || gapSincePrev > 2500 || hasExplicitSceneBreak;

    if (sceneBreak) {
      conversationId += 1;
      conversationTurnIndex = 0;
      lastSpeaker = null;
      lastNonFallbackSpeaker = null;
      lastSpeakerWasBootstrap = false;
      lastSpeakerWasRecoveredFallback = false;
      lastSpeakerWasNarrativeGuess = false;
      lastAddressee = null;
      lastAddresseeIsDirectExplicit = false;
      lastAddresseeVotedForNarrator = false;
      lastQuoteVocative = null;
      lastTurnAddressee = null;
      activePair = null;
      activePairIsBootstrap = false;
      activeDialoguePair = null;
      consecutiveNullTurns = 0;
      recentTurnSpeakers.length = 0;
      sceneParticipants.clear();
      // Seed scene participants from immediate pre-quote narrative context (up to 600 chars before quote),
      // stopping at any explicit chapter/scene break marker within that window.
      const sceneSeedStart = findLastSceneBreakEnd(text, Math.max(0, firstStart - 600), firstStart);
      sceneMentionCursor = lowerBoundMentions(mentions, sceneSeedStart);
    }
    if (coSpeakSceneBreak) {
      recentSceneSpeakers.length = 0;
      recentHighSpeakers.length = 0;
    }

    // Advance causal scene participant tracker using narrative mentions up to firstStart
    while (sceneMentionCursor < mentions.length && mentions[sceneMentionCursor]!.start < firstStart) {
      const m = mentions[sceneMentionCursor]!;
      sceneMentionCursor += 1;
      if (!m.insideQuotes && getCausalClusterState(clusters, m.clusterIndex, windowEnd) !== null) {
        sceneParticipants.set(m.clusterIndex, m.end);
      }
    }

    // Advance causal narrative self-introduction scanner up to firstStart (outside quotes)
    if (firstStart > narratorScanOffset) {
      scanNarrativeSelfIntros(narratorScanOffset, firstStart);
    }
    const postScanStart = trimClosingQuoteMark(text, lastEnd, windowEnd);
    if (windowEnd > postScanStart) {
      scanNarrativeSelfIntros(Math.max(narratorScanOffset, postScanStart), windowEnd);
    }
    narratorScanOffset = Math.max(narratorScanOffset, windowEnd);

    // Causal narrative "I <reaction>" following a third-person quote that used a vocative:
    // gated on explicitFirstPersonTurnCount >= 2 so third-person novels with quoted letters are unaffected.
    if (
      explicitFirstPersonTurnCount >= 2 &&
      !sceneBreak &&
      idx > 0 &&
      lastQuoteVocative !== null &&
      !lastAddresseeVotedForNarrator &&
      lastSpeaker !== null &&
      lastSpeaker !== NARRATOR_SENTINEL &&
      gapSincePrev <= 250 &&
      firstStart > lastAttributionEnd &&
      !explicitThirdPersonSpeakers.has(lastQuoteVocative) &&
      getCausalClusterState(clusters, lastQuoteVocative, windowEnd) !== null &&
      FIRST_PERSON_REACTION_RE.test(text.slice(lastAttributionEnd, firstStart))
    ) {
      recordFirstPersonVote(lastQuoteVocative, 1, false);
      lastAddresseeVotedForNarrator = true;
    }

    // If narrator identity is now causally established, map any sentinel in turn-taking state
    const knownNarratorAtStart = getFirstPersonNarrator(windowEnd);
    if (knownNarratorAtStart !== null) {
      promoteNarratorSentinel(knownNarratorAtStart);
    }

    const sameParagraphAsPrev = !sceneBreak && idx > 0 && startParaIdx === lastParagraphIdx;
    const closeToPrev =
      !sceneBreak &&
      idx > 0 &&
      gapSincePrev <= 450 &&
      startParaIdx - lastParagraphIdx <= 2;

    // Extract vocatives inside this quotation (addressee cue + anti-vocative exclusion)
    const vocatives = extractVocatives(text, spans, mentions, clusters, windowEnd);
    const vocativeSet = new Set<number>(vocatives);

    let attributedCluster: number | null = null;
    let attributionConfidence: AttributionConfidence | undefined = undefined;
    let detectedAddressee: number | null = vocatives[0] ?? null;
    let detectedAddresseePronoun: AddresseePronoun | null = null;
    let detectedAddresseeIsDirectExplicit = false;
    let detectedAddresseeIsDirectObject = false;
    let addressedToMe = false;
    let votedAddresseeForNarrator = false;
    let explicitPronoun: 'he' | 'she' | 'i' | null = null;
    let explicitPronounIsDemographic = false;
    let explicitBlockedDemographic = false;
    let demographicFallbackCluster: number | null = null;
    let demographicFallbackHeadNoun: string | null = null;
    let demographicFallbackEvidenceOffset: number | null = null;
    let demographicIsReplyTag = false;
    let preBeatPronoun: 'he' | 'she' | 'i' | null = null;
    let isFirstPersonTurn = false;
    let attributedBySceneBootstrap = false;
    let isRecoveredFallback = false;
    let isNarrativeGuess = false;
    let isReplyTag = false;
    let postItemsCache: ClauseItem[] | null = null;
    let preItemsCache: ClauseItem[] | null = null;
    let speakerEvidenceOffset = Math.min(text.length - 1, lastEnd);
    let addresseeEvidenceOffset = Math.min(text.length - 1, lastEnd);

    // 1. Inter-span (mid-quote) explicit speech-verb tag
    if (spans.length > 1) {
      for (let s = 0; s < spans.length - 1; s += 1) {
        const interStart = trimClosingQuoteMark(text, spans[s]!.end, spans[s + 1]!.start);
        const interEnd = trimOpeningQuoteMark(text, spans[s + 1]!.start, interStart);
        if (interEnd > interStart && interEnd - interStart <= 200) {
          const interItems = tokenizeClause(text, interStart, interEnd, mentions);
          const tag = parseExplicitTagFromItems(text, interItems, false, clusters, windowEnd);
          if (tag) {
            // Skip first-person pronoun matches inside multi-paragraph inter-span blocks (e.g., embedded verse)
            if (
              tag.speakerClusterIndex === null &&
              tag.speakerPronoun === 'i' &&
              /\r?\n[ \t]*\r?\n/.test(text.slice(interStart, interEnd))
            ) {
              continue;
            }
            if (tag.speakerClusterIndex !== null) {
              attributedCluster = tag.speakerClusterIndex;
              attributionConfidence = getCausalClusterState(clusters, tag.speakerClusterIndex, windowEnd)
                ?.isDemographicRole
                ? 'low'
                : 'high';
              explicitPronoun = null;
              explicitPronounIsDemographic = false;
              demographicFallbackCluster = null;
            } else if (tag.speakerPronoun !== null) {
              if (tag.speakerIsDemographic) {
                if (explicitPronoun === null) {
                  explicitPronoun = tag.speakerPronoun;
                  explicitPronounIsDemographic = true;
                  demographicIsReplyTag = tag.isReplyVerb;
                  demographicFallbackCluster = tag.demographicClusterIndex ?? null;
                  demographicFallbackHeadNoun = tag.demographicHeadNoun ?? null;
                }
                continue;
              }
              explicitPronoun = tag.speakerPronoun;
              explicitPronounIsDemographic = false;
              demographicFallbackCluster = null;
              demographicFallbackHeadNoun = null;
            } else if (tag.speakerIsBlockedDemographic) {
              explicitBlockedDemographic = true;
              continue;
            }
            if (tag.addresseePronoun === 'me') {
              addressedToMe = true;
            }
            if (tag.addresseeClusterIndex !== null) {
              detectedAddressee = tag.addresseeClusterIndex;
              detectedAddresseeIsDirectExplicit = tag.addresseeIsDirectExplicit === true;
              detectedAddresseeIsDirectObject = tag.addresseeIsDirectObject === true;
            } else if (tag.addresseePronoun !== null && detectedAddressee === null) {
              detectedAddresseePronoun = tag.addresseePronoun;
              detectedAddresseeIsDirectExplicit = tag.addresseeIsDirectExplicit === true;
              detectedAddresseeIsDirectObject = tag.addresseeIsDirectObject === true;
            }
            if (tag.isReplyVerb) {
              isReplyTag = true;
            }
            break;
          }
        }
      }
    }

    // Compute pre-quote window bounds (same paragraph, or previous paragraph ending in `:` / `,`)
    const paraStart = paragraphStarts[startParaIdx] ?? 0;
    const minPrevQuoteBoundary = idx > 0 ? Math.max(trimClosingQuoteMark(text, lastQuoteEnd, firstStart), lastAttributionEnd) : 0;
    let preStart = Math.max(paraStart, minPrevQuoteBoundary, firstStart - 240);
    const preEnd = trimOpeningQuoteMark(text, firstStart, Math.max(minPrevQuoteBoundary, firstStart - 240));
    if (preEnd <= paraStart && startParaIdx > 0) {
      const prevParaStart = paragraphStarts[startParaIdx - 1] ?? 0;
      const beforeQuoteTrim = text.slice(Math.max(prevParaStart, minPrevQuoteBoundary), preEnd).trimEnd();
      if (beforeQuoteTrim.endsWith(':') || beforeQuoteTrim.endsWith(',')) {
        preStart = Math.max(prevParaStart, minPrevQuoteBoundary, preEnd - 180);
      }
    }

    // 1b. Explicit named introductory pre-quote tag ending with `:` or `,`.
    //     Checked before Step 2 (post-quote) when:
    //       - the pre-quote clause ends with `:` (after a non-mid-sentence quote),
    //       - the pre-quote clause ends with `,` and the post-quote window directly introduces
    //         the next same-paragraph quotation (ending with `,` or `:`), or
    //       - the pre-quote clause ends with `,` and the post-quote text begins with a
    //         coordinating/clause-breaking conjunction (`and`, `but`, etc.) that would otherwise
    //         attribute the quote to a different named speaker.
    let attributedByIntroPreTag = false;
    const postWindowTrim = windowEnd > lastEnd ? text.slice(lastEnd, windowEnd).trimEnd() : '';
    const nextQuoteOpenOffset =
      nextQuoteStart < endParaEnd ? trimOpeningQuoteMark(text, nextQuoteStart, lastEnd) : -1;
    const postWindowIntroducesNextQuote =
      nextQuoteOpenOffset >= 0 &&
      windowEnd >= nextQuoteOpenOffset &&
      windowEnd <= nextQuoteStart &&
      (postWindowTrim.endsWith(',') || postWindowTrim.endsWith(':'));
    const postFirstWord =
      /^\s*(?:["\u201D]\s*)?([A-Za-z]+)/.exec(text.slice(lastEnd, windowEnd))?.[1]?.toLowerCase() ?? '';
    const postStartsWithClauseBreakConj = POST_QUOTE_CLAUSE_BREAK_CONJUNCTIONS.has(postFirstWord);

    let deferredCoordIntroTag: ReturnType<typeof parseExplicitTagFromItems> = null;
    if (
      attributedCluster === null &&
      (explicitPronoun === null || explicitPronounIsDemographic) &&
      preEnd > preStart
    ) {
      const preTrimmed = text.slice(preStart, preEnd).trimEnd();
      const isColonIntro = preTrimmed.endsWith(':') && !prevQuoteEndedMidSentence;
      const isNextQuoteCommaIntro =
        preTrimmed.endsWith(',') && !prevQuoteEndedMidSentence && postWindowIntroducesNextQuote;
      const isCoordCommaIntro = preTrimmed.endsWith(',') && postStartsWithClauseBreakConj;

      if (isColonIntro || isNextQuoteCommaIntro || isCoordCommaIntro) {
        const introClauseStart = findFinalClauseStart(text, preStart, preEnd);
        const introFirstWord =
          /^\s*([A-Za-z]+)/.exec(text.slice(introClauseStart, preEnd))?.[1]?.toLowerCase() ?? '';
        if (
          preEnd > introClauseStart &&
          !PRE_QUOTE_SUBORDINATING_CONJUNCTIONS.has(introFirstWord)
        ) {
          const introItems = tokenizeClause(text, introClauseStart, preEnd, mentions);
          const introTag = parseExplicitTagFromItems(text, introItems, true, clusters, windowEnd);
          if (
            introTag &&
            introTag.speakerClusterIndex !== null &&
            !getCausalClusterState(clusters, introTag.speakerClusterIndex, windowEnd)?.isDemographicRole
          ) {
            if (isColonIntro || isNextQuoteCommaIntro) {
              attributedCluster = introTag.speakerClusterIndex;
              attributionConfidence = 'high';
              attributedByIntroPreTag = true;
              explicitPronoun = null;
              explicitPronounIsDemographic = false;
              demographicFallbackCluster = null;
              if (introTag.addresseePronoun === 'me') {
                addressedToMe = true;
              }
              if (introTag.addresseeClusterIndex !== null && detectedAddressee === null) {
                detectedAddressee = introTag.addresseeClusterIndex;
                detectedAddresseeIsDirectExplicit = introTag.addresseeIsDirectExplicit === true;
                detectedAddresseeIsDirectObject = introTag.addresseeIsDirectObject === true;
              } else if (
                introTag.addresseePronoun !== null &&
                detectedAddressee === null &&
                detectedAddresseePronoun === null
              ) {
                detectedAddresseePronoun = introTag.addresseePronoun;
                detectedAddresseeIsDirectExplicit = introTag.addresseeIsDirectExplicit === true;
                detectedAddresseeIsDirectObject = introTag.addresseeIsDirectObject === true;
              }
              if (introTag.isReplyVerb) {
                isReplyTag = true;
              }
            } else {
              deferredCoordIntroTag = introTag;
            }
          }
        }
      }
    }

    // 2. Immediate post-quote explicit speech-verb tag (bounded at semicolon)
    const postStart = postScanStart;
    const postTagEnd = findPostQuoteTagEnd(text, lastEnd, windowEnd);
    if (
      attributedCluster === null &&
      (explicitPronoun === null || explicitPronounIsDemographic) &&
      postTagEnd > postStart
    ) {
      const postTagItems = tokenizeClause(text, postStart, postTagEnd, mentions);
      if (postTagEnd === windowEnd) {
        postItemsCache = postTagItems;
      }
      const tag = parseExplicitTagFromItems(text, postTagItems, false, clusters, windowEnd);
      if (
        deferredCoordIntroTag &&
        deferredCoordIntroTag.speakerClusterIndex !== null &&
        tag &&
        tag.speakerClusterIndex !== null &&
        tag.speakerClusterIndex !== deferredCoordIntroTag.speakerClusterIndex
      ) {
        attributedCluster = deferredCoordIntroTag.speakerClusterIndex;
        attributionConfidence = 'high';
        attributedByIntroPreTag = true;
        explicitPronoun = null;
        explicitPronounIsDemographic = false;
        demographicFallbackCluster = null;
        if (deferredCoordIntroTag.addresseePronoun === 'me') {
          addressedToMe = true;
        }
        if (deferredCoordIntroTag.addresseeClusterIndex !== null && detectedAddressee === null) {
          detectedAddressee = deferredCoordIntroTag.addresseeClusterIndex;
          detectedAddresseeIsDirectExplicit = deferredCoordIntroTag.addresseeIsDirectExplicit === true;
          detectedAddresseeIsDirectObject = deferredCoordIntroTag.addresseeIsDirectObject === true;
        } else if (
          deferredCoordIntroTag.addresseePronoun !== null &&
          detectedAddressee === null &&
          detectedAddresseePronoun === null
        ) {
          detectedAddresseePronoun = deferredCoordIntroTag.addresseePronoun;
          detectedAddresseeIsDirectExplicit = deferredCoordIntroTag.addresseeIsDirectExplicit === true;
          detectedAddresseeIsDirectObject = deferredCoordIntroTag.addresseeIsDirectObject === true;
        }
        if (deferredCoordIntroTag.isReplyVerb) {
          isReplyTag = true;
        }
      } else if (tag) {
        if (tag.speakerClusterIndex !== null) {
          attributedCluster = tag.speakerClusterIndex;
          attributionConfidence = getCausalClusterState(clusters, tag.speakerClusterIndex, windowEnd)
            ?.isDemographicRole
            ? 'low'
            : 'high';
          explicitPronoun = null;
          explicitPronounIsDemographic = false;
          demographicFallbackCluster = null;
          const spItem = postTagItems.find(
            (it) => it.kind === 'mention' && it.clusterIndex === tag.speakerClusterIndex,
          );
          speakerEvidenceOffset = Math.max(speakerEvidenceOffset, spItem?.start ?? postStart);
        } else if (tag.speakerPronoun !== null) {
          if (tag.speakerIsDemographic) {
            if (explicitPronoun === null) {
              explicitPronoun = tag.speakerPronoun;
              explicitPronounIsDemographic = true;
              demographicIsReplyTag = tag.isReplyVerb;
              demographicFallbackCluster = tag.demographicClusterIndex ?? null;
              demographicFallbackHeadNoun = tag.demographicHeadNoun ?? null;
              if (tag.demographicClusterIndex !== undefined) {
                const spItem = postTagItems.find(
                  (it) => it.kind === 'mention' && it.clusterIndex === tag.demographicClusterIndex,
                );
                demographicFallbackEvidenceOffset = spItem?.start ?? postStart;
              }
            }
          } else {
            explicitPronoun = tag.speakerPronoun;
            explicitPronounIsDemographic = false;
            demographicFallbackCluster = null;
            demographicFallbackHeadNoun = null;
            const prItem = postTagItems.find(
              (it) => it.kind === 'pronoun' && it.pronoun === tag.speakerPronoun,
            );
            speakerEvidenceOffset = Math.max(speakerEvidenceOffset, prItem?.start ?? postStart);
          }
        } else if (tag.speakerIsBlockedDemographic) {
          explicitBlockedDemographic = true;
        }
        if (!explicitPronounIsDemographic) {
          if (tag.addresseePronoun === 'me') {
            addressedToMe = true;
          }
          if (tag.addresseeClusterIndex !== null && detectedAddressee === null) {
            detectedAddressee = tag.addresseeClusterIndex;
            detectedAddresseeIsDirectExplicit = tag.addresseeIsDirectExplicit === true;
            detectedAddresseeIsDirectObject = tag.addresseeIsDirectObject === true;
            const adItem = postTagItems.find(
              (it) => it.kind === 'mention' && it.clusterIndex === tag.addresseeClusterIndex,
            );
            addresseeEvidenceOffset = Math.max(addresseeEvidenceOffset, adItem?.start ?? postStart);
          } else if (
            tag.addresseePronoun !== null &&
            detectedAddressee === null &&
            detectedAddresseePronoun === null
          ) {
            detectedAddresseePronoun = tag.addresseePronoun;
            detectedAddresseeIsDirectExplicit = tag.addresseeIsDirectExplicit === true;
            detectedAddresseeIsDirectObject = tag.addresseeIsDirectObject === true;
            const adPrItem = postTagItems.find(
              (it) => it.kind === 'objPronoun' && it.pronoun === tag.addresseePronoun,
            );
            addresseeEvidenceOffset = Math.max(addresseeEvidenceOffset, adPrItem?.start ?? postStart);
          }
          if (tag.isReplyVerb) {
            isReplyTag = true;
          }
        }
      }
    }

    // 3. Immediate pre-quote explicit speech-verb tag (same paragraph, or previous paragraph ending in `:` / `,`)
    if (
      attributedCluster === null &&
      (explicitPronoun === null || explicitPronounIsDemographic) &&
      preEnd > preStart
    ) {
      preItemsCache = tokenizeClause(text, preStart, preEnd, mentions);
      const tag = parseExplicitTagFromItems(text, preItemsCache, true, clusters, windowEnd);
      if (tag) {
        if (tag.speakerClusterIndex !== null) {
          attributedCluster = tag.speakerClusterIndex;
          attributionConfidence = getCausalClusterState(clusters, tag.speakerClusterIndex, windowEnd)
            ?.isDemographicRole
            ? 'low'
            : 'high';
          explicitPronoun = null;
          explicitPronounIsDemographic = false;
          demographicFallbackCluster = null;
        } else if (tag.speakerPronoun !== null) {
          explicitPronoun = tag.speakerPronoun;
          explicitPronounIsDemographic = tag.speakerIsDemographic === true;
          if (explicitPronounIsDemographic) {
            demographicIsReplyTag = tag.isReplyVerb;
            demographicFallbackCluster = tag.demographicClusterIndex ?? null;
            demographicFallbackHeadNoun = tag.demographicHeadNoun ?? null;
          } else {
            demographicFallbackCluster = null;
            demographicFallbackHeadNoun = null;
          }
        } else if (tag.speakerIsBlockedDemographic) {
          explicitBlockedDemographic = true;
        }
        if (!explicitPronounIsDemographic) {
          if (tag.addresseePronoun === 'me') {
            addressedToMe = true;
          }
          if (tag.addresseeClusterIndex !== null && detectedAddressee === null) {
            detectedAddressee = tag.addresseeClusterIndex;
            detectedAddresseeIsDirectExplicit = tag.addresseeIsDirectExplicit === true;
            detectedAddresseeIsDirectObject = tag.addresseeIsDirectObject === true;
          } else if (
            tag.addresseePronoun !== null &&
            detectedAddressee === null &&
            detectedAddresseePronoun === null
          ) {
            detectedAddresseePronoun = tag.addresseePronoun;
            detectedAddresseeIsDirectExplicit = tag.addresseeIsDirectExplicit === true;
            detectedAddresseeIsDirectObject = tag.addresseeIsDirectObject === true;
          }
          if (tag.isReplyVerb) {
            isReplyTag = true;
          }
        }
      }
    }

    // 4. Resolve explicit pronoun speaker (`he`, `she`, or `I`) — non-demographic pronouns take precedence over beats/turn-taking
    if (attributedCluster === null && explicitPronoun !== null && !explicitPronounIsDemographic) {
      if (explicitPronoun === 'i') {
        isFirstPersonTurn = true;
        explicitFirstPersonTurnCount += 1;
        // Record causal evidence if previous turn addressed a specific character right before "I" replied
        if (
          !sameParagraphAsPrev &&
          closeToPrev &&
          !lastAddresseeVotedForNarrator &&
          lastAddressee !== null &&
          lastAddressee !== NARRATOR_SENTINEL &&
          lastAddressee !== lastSpeaker &&
          !vocativeSet.has(lastAddressee)
        ) {
          recordFirstPersonVote(lastAddressee, 1, false);
        } else if (
          !sameParagraphAsPrev &&
          closeToPrev &&
          activePair !== null &&
          lastSpeaker !== null &&
          lastSpeaker !== NARRATOR_SENTINEL
        ) {
          // Corroborate an existing narrator candidate when "I" replies directly to its activePair partner
          const pairOther =
            activePair[0] === lastSpeaker
              ? activePair[1]
              : activePair[1] === lastSpeaker
                ? activePair[0]
                : null;
          if (
            pairOther !== null &&
            pairOther !== NARRATOR_SENTINEL &&
            !vocativeSet.has(pairOther) &&
            (vocativeVotes.get(pairOther) ?? 0) >= 1
          ) {
            recordFirstPersonVote(pairOther, 1, false);
          }
        }
        // Check for quoted self-introduction spoken by "I"
        scanQuotedSelfIntros(spans);
        const narrator = getFirstPersonNarrator(windowEnd);
        if (narrator !== null) {
          promoteNarratorSentinel(narrator);
          attributedCluster = narrator;
        }
      } else {
        const excludedForPronoun = new Set<number>(vocativeSet);
        if (detectedAddressee !== null && detectedAddresseeIsDirectExplicit) {
          excludedForPronoun.add(detectedAddressee);
        }
        if (
          explicitPronounIsDemographic &&
          !sameParagraphAsPrev &&
          closeToPrev &&
          isReplyTag &&
          lastSpeaker !== null &&
          lastSpeaker !== NARRATOR_SENTINEL
        ) {
          excludedForPronoun.add(lastSpeaker);
        }
        attributedCluster = resolveThirdPersonPronoun(
          text,
          explicitPronoun,
          firstStart,
          minPrevQuoteBoundary,
          sameParagraphAsPrev,
          closeToPrev,
          lastSpeakerWasNarrativeGuess ? lastNonFallbackSpeaker : lastSpeaker,
          lastAddressee,
          activePair,
          excludedForPronoun,
          mentions,
          clusters,
          windowEnd,
          { lastAddresseeIsDirectExplicit },
        );
      }
      if (attributedCluster !== null) {
        attributionConfidence = 'medium';
      }
    }

    // 5. Same-paragraph action beat (before or after quote) when no explicit speech verb was found
    if (attributedCluster === null && !explicitBlockedDemographic && (explicitPronoun === null || explicitPronounIsDemographic)) {
      let beatPronoun: 'he' | 'she' | 'i' | null = null;
      if (preEnd > preStart) {
        preItemsCache ??= tokenizeClause(text, preStart, preEnd, mentions);
        const beat = parseActionBeat(preItemsCache, true, vocativeSet, clusters, windowEnd);
        if (beat) {
          if (
            beat.speakerClusterIndex !== null &&
            !(explicitPronounIsDemographic && getCausalClusterState(clusters, beat.speakerClusterIndex, windowEnd)?.isDemographicRole)
          ) {
            attributedCluster = beat.speakerClusterIndex;
            attributionConfidence = 'medium';
          } else if (beat.speakerPronoun !== null) {
            beatPronoun = beat.speakerPronoun;
            preBeatPronoun = beat.speakerPronoun;
          }
          if (beat.addresseePronoun === 'me') {
            addressedToMe = true;
          }
          if (beat.addresseeClusterIndex !== null && detectedAddressee === null) {
            detectedAddressee = beat.addresseeClusterIndex;
          } else if (
            beat.addresseePronoun !== null &&
            detectedAddressee === null &&
            detectedAddresseePronoun === null
          ) {
            detectedAddresseePronoun = beat.addresseePronoun;
          }
        }
      }
      if (attributedCluster === null && beatPronoun === null && !explicitPronounIsDemographic && windowEnd > postStart) {
        postItemsCache ??= tokenizeClause(text, postStart, windowEnd, mentions);
        const beat = parseActionBeat(postItemsCache, false, vocativeSet, clusters, windowEnd);
        if (beat) {
          if (beat.speakerClusterIndex !== null) {
            attributedCluster = beat.speakerClusterIndex;
            attributionConfidence = 'medium';
            const spItem = postItemsCache.find(
              (it) => it.kind === 'mention' && it.clusterIndex === beat.speakerClusterIndex,
            );
            speakerEvidenceOffset = Math.max(speakerEvidenceOffset, spItem?.start ?? postStart);
          } else if (beat.speakerPronoun !== null) {
            beatPronoun = beat.speakerPronoun;
            const prItem = postItemsCache.find(
              (it) => it.kind === 'pronoun' && it.pronoun === beat.speakerPronoun,
            );
            speakerEvidenceOffset = Math.max(speakerEvidenceOffset, prItem?.start ?? postStart);
          }
          if (beat.addresseePronoun === 'me') {
            addressedToMe = true;
          }
          if (beat.addresseeClusterIndex !== null && detectedAddressee === null) {
            detectedAddressee = beat.addresseeClusterIndex;
            const adItem = postItemsCache.find(
              (it) => it.kind === 'mention' && it.clusterIndex === beat.addresseeClusterIndex,
            );
            addresseeEvidenceOffset = Math.max(addresseeEvidenceOffset, adItem?.start ?? postStart);
          } else if (
            beat.addresseePronoun !== null &&
            detectedAddressee === null &&
            detectedAddresseePronoun === null
          ) {
            detectedAddresseePronoun = beat.addresseePronoun;
            const adPrItem = postItemsCache.find(
              (it) => it.kind === 'objPronoun' && it.pronoun === beat.addresseePronoun,
            );
            addresseeEvidenceOffset = Math.max(addresseeEvidenceOffset, adPrItem?.start ?? postStart);
          }
        }
      }
      if (attributedCluster === null && beatPronoun !== null) {
        if (beatPronoun === 'i') {
          isFirstPersonTurn = true;
          if (
            !sameParagraphAsPrev &&
            closeToPrev &&
            !lastAddresseeVotedForNarrator &&
            lastAddressee !== null &&
            lastAddressee !== NARRATOR_SENTINEL &&
            lastAddressee !== lastSpeaker &&
            !vocativeSet.has(lastAddressee)
          ) {
            recordFirstPersonVote(lastAddressee, 1, false);
          }
          scanQuotedSelfIntros(spans);
          const narrator = getFirstPersonNarrator(windowEnd);
          if (narrator !== null) {
            promoteNarratorSentinel(narrator);
            attributedCluster = narrator;
          }
        } else {
          const excludedForBeatPronoun =
            detectedAddressee !== null &&
            detectedAddresseeIsDirectExplicit &&
            !vocativeSet.has(detectedAddressee)
              ? new Set<number>([...vocativeSet, detectedAddressee])
              : vocativeSet;
          attributedCluster = resolveThirdPersonPronoun(
            text,
            beatPronoun,
            firstStart,
            minPrevQuoteBoundary,
            sameParagraphAsPrev,
            closeToPrev,
            lastSpeaker,
            lastAddressee,
            activePair,
            excludedForBeatPronoun,
            mentions,
            clusters,
            windowEnd,
            { lastAddresseeIsDirectExplicit },
          );
        }
        if (attributedCluster !== null) {
          attributionConfidence = 'low';
        }
      }
    }

    const tryResolveDemographicTag = (): void => {
      if (
        attributedCluster !== null ||
        isFirstPersonTurn ||
        !explicitPronounIsDemographic ||
        (explicitPronoun !== 'he' && explicitPronoun !== 'she')
      ) {
        return;
      }
      const preferPromotedDemographic =
        demographicFallbackCluster !== null &&
        !vocativeSet.has(demographicFallbackCluster) &&
        getCausalClusterState(clusters, demographicFallbackCluster, windowEnd) !== null &&
        (lastSpeaker === demographicFallbackCluster ||
          (activePair !== null &&
            (activePair[0] === demographicFallbackCluster || activePair[1] === demographicFallbackCluster)) ||
          (demographicFallbackHeadNoun !== null &&
            hasRecentIndefiniteDemographicIntro(text, demographicFallbackHeadNoun, firstStart)));

      if (preferPromotedDemographic) {
        attributedCluster = demographicFallbackCluster;
        attributionConfidence = 'low';
        if (demographicFallbackEvidenceOffset !== null) {
          speakerEvidenceOffset = Math.max(speakerEvidenceOffset, demographicFallbackEvidenceOffset);
        }
        return;
      }

      const excludedForDemographic = new Set<number>(vocativeSet);
      if (detectedAddressee !== null && detectedAddresseeIsDirectExplicit) {
        excludedForDemographic.add(detectedAddressee);
      }
      if (
        !sameParagraphAsPrev &&
        closeToPrev &&
        demographicIsReplyTag &&
        lastSpeaker !== null &&
        lastSpeaker !== NARRATOR_SENTINEL
      ) {
        excludedForDemographic.add(lastSpeaker);
      }
      const resolvedDemographic = resolveThirdPersonPronoun(
        text,
        explicitPronoun,
        firstStart,
        minPrevQuoteBoundary,
        sameParagraphAsPrev,
        closeToPrev,
        lastSpeaker,
        lastAddressee,
        activePair,
        excludedForDemographic,
        mentions,
        clusters,
        windowEnd,
        { excludeDemographicRoles: true },
      );
      if (resolvedDemographic !== null) {
        attributedCluster = resolvedDemographic;
        attributionConfidence = 'low';
      } else if (
        demographicFallbackCluster !== null &&
        !vocativeSet.has(demographicFallbackCluster) &&
        getCausalClusterState(clusters, demographicFallbackCluster, windowEnd) !== null
      ) {
        attributedCluster = demographicFallbackCluster;
        attributionConfidence = 'low';
        if (demographicFallbackEvidenceOffset !== null) {
          speakerEvidenceOffset = Math.max(speakerEvidenceOffset, demographicFallbackEvidenceOffset);
        }
      }
    };

    // 6. Turn-taking in two-person exchanges and same-paragraph continuation
    if (
      attributedCluster === null &&
      !explicitBlockedDemographic &&
      (explicitPronoun === null || explicitPronounIsDemographic) &&
      !isFirstPersonTurn
    ) {
      const recentDistinctSpeakers = new Set<number>(recentTurnSpeakers);
      const isMultiPartyWindow = recentDistinctSpeakers.size >= 3;
      const interveningRangeStart = Math.max(lastQuoteEnd, lastAttributionEnd);

      if (sameParagraphAsPrev && lastSpeaker !== null) {
        if (vocativeSet.has(lastSpeaker)) {
          // Vocative addresses lastSpeaker in the same paragraph: fall back to non-bootstrap activePair partner if valid.
          if (activePair !== null && !activePairIsBootstrap && firstStart - lastQuoteEnd <= 80) {
            const other: number | null =
              activePair[0] === lastSpeaker
                ? activePair[1]
                : activePair[1] === lastSpeaker
                  ? activePair[0]
                  : null;
            if (other === NARRATOR_SENTINEL) {
              isFirstPersonTurn = true;
            } else if (
              other !== null &&
              !vocativeSet.has(other) &&
              getCausalClusterState(clusters, other, windowEnd) !== null
            ) {
              attributedCluster = other;
              attributionConfidence = 'low';
              isRecoveredFallback = true;
            }
          }
        } else {
          // Same paragraph continuation: retain last speaker unless another promoted character
          // or a conflicting pronoun speaker cue appeared in the intervening narrative text.
          let interveningOther = false;
          let latestInterveningCandidate: number | null = null;
          const mStart = lowerBoundMentions(mentions, lastQuoteEnd);
          for (let k = mStart; k < mentions.length; k += 1) {
            const m = mentions[k]!;
            if (m.start >= firstStart) break;
            if (!m.insideQuotes && m.clusterIndex !== lastSpeaker) {
              if (getCausalClusterState(clusters, m.clusterIndex, windowEnd) !== null) {
                interveningOther = true;
                if (!vocativeSet.has(m.clusterIndex)) {
                  latestInterveningCandidate = m.clusterIndex;
                }
              }
            }
          }
          let blockedByPreBeatPronoun = false;
          if (!interveningOther && preBeatPronoun !== null && preEnd - preStart <= 80) {
            const preSlice = text.slice(preStart, preEnd);
            const isNarrativeAuxClause = /\b(?:was|were|had|would|could|should)\b/i.test(preSlice);
            if (!isNarrativeAuxClause) {
              const lastGender =
                lastSpeaker === NARRATOR_SENTINEL
                  ? 'unknown'
                  : getCausalClusterState(clusters, lastSpeaker, windowEnd)?.gender ?? 'unknown';
              const currentNarrator = getFirstPersonNarrator(windowEnd);
              if (
                (preBeatPronoun === 'i' &&
                  lastSpeaker !== NARRATOR_SENTINEL &&
                  lastSpeaker !== currentNarrator) ||
                (preBeatPronoun === 'he' && lastGender === 'female') ||
                (preBeatPronoun === 'she' && lastGender === 'male')
              ) {
                interveningOther = true;
                blockedByPreBeatPronoun = true;
              }
            }
          }
          if (!interveningOther) {
            if (lastSpeaker === NARRATOR_SENTINEL) {
              isFirstPersonTurn = true;
            } else {
              attributedCluster = lastSpeaker;
              attributionConfidence = 'low';
            }
          } else if (blockedByPreBeatPronoun && preBeatPronoun !== null) {
            if (preBeatPronoun === 'i') {
              isFirstPersonTurn = true;
              isRecoveredFallback = true;
              scanQuotedSelfIntros(spans);
              const narrator = getFirstPersonNarrator(windowEnd);
              if (narrator !== null) {
                promoteNarratorSentinel(narrator);
                attributedCluster = narrator;
                attributionConfidence = 'low';
              }
            } else {
              const excludedForBeat = new Set<number>(vocativeSet);
              if (lastSpeaker !== NARRATOR_SENTINEL) {
                excludedForBeat.add(lastSpeaker);
              }
              const resolvedBeat = resolveThirdPersonPronoun(
                text,
                preBeatPronoun,
                firstStart,
                minPrevQuoteBoundary,
                sameParagraphAsPrev,
                closeToPrev,
                lastSpeaker,
                lastAddressee,
                activePair,
                excludedForBeat,
                mentions,
                clusters,
                windowEnd,
                { lastAddresseeIsDirectExplicit },
              );
              if (resolvedBeat !== null) {
                attributedCluster = resolvedBeat;
                attributionConfidence = 'low';
                isRecoveredFallback = true;
              }
            }
          } else if (latestInterveningCandidate !== null) {
            attributedCluster = latestInterveningCandidate;
            attributionConfidence = 'low';
            isRecoveredFallback = true;
          }
        }
      } else if (!sameParagraphAsPrev && closeToPrev) {
        const conflictingAddressee =
          activePair !== null &&
          lastAddressee !== null &&
          !lastAddresseeIsDirectExplicit &&
          lastAddressee !== lastSpeaker &&
          lastAddressee !== activePair[0] &&
          lastAddressee !== activePair[1] &&
          (lastAddressee === NARRATOR_SENTINEL ||
            getCausalClusterState(clusters, lastAddressee, windowEnd) !== null);
        const suppressMultiPartyPair =
          isMultiPartyWindow && (activePairIsBootstrap || conflictingAddressee);
        if (suppressMultiPartyPair) {
          activePair = null;
          activePairIsBootstrap = false;
        }

        // 6a. Previous turn explicitly addressed someone (vocative or `said to X`)
        if (
          lastAddressee !== null &&
          lastAddressee !== lastSpeaker &&
          !vocativeSet.has(lastAddressee) &&
          (lastAddressee === NARRATOR_SENTINEL ||
            getCausalClusterState(clusters, lastAddressee, windowEnd) !== null)
        ) {
          if (lastAddressee === NARRATOR_SENTINEL) {
            isFirstPersonTurn = true;
          } else {
            attributedCluster = lastAddressee;
            attributionConfidence = 'low';
          }
        }

        // 6d. Gendered demographic dialogue tag ("said the old man", "replied the girl")
        // runs before 6b turn-active-pair and 6c turn-scene-bootstrap, restricting antecedents
        // to non-demographic clusters and falling back to the promoted demographic cluster only
        // when no matching-gender named speaker exists in the causal scene window.
        tryResolveDemographicTag();

        // 6b. Active two-person exchange alternation (including bounded null-turn parity recovery)
        if (attributedCluster === null && !isFirstPersonTurn && activePair !== null && lastSpeaker !== null) {
          const other: number | null =
            activePair[0] === lastSpeaker
              ? activePair[1]
              : activePair[1] === lastSpeaker
                ? activePair[0]
                : null;
          if (consecutiveNullTurns === 0 || consecutiveNullTurns === 2) {
            if (other === NARRATOR_SENTINEL) {
              isFirstPersonTurn = true;
            } else if (
              other !== null &&
              !vocativeSet.has(other) &&
              getCausalClusterState(clusters, other, windowEnd) !== null
            ) {
              attributedCluster = other;
              attributionConfidence = 'low';
            }
          } else if (consecutiveNullTurns === 1) {
            if (lastSpeaker === NARRATOR_SENTINEL) {
              isFirstPersonTurn = true;
            } else if (
              !vocativeSet.has(lastSpeaker) &&
              getCausalClusterState(clusters, lastSpeaker, windowEnd) !== null
            ) {
              attributedCluster = lastSpeaker;
              attributionConfidence = 'low';
            } else if (
              vocativeSet.has(lastSpeaker) &&
              other !== null &&
              (other === NARRATOR_SENTINEL ||
                (!vocativeSet.has(other) &&
                  getCausalClusterState(clusters, other, windowEnd) !== null))
            ) {
              if (other === NARRATOR_SENTINEL) {
                isFirstPersonTurn = true;
              } else {
                attributedCluster = other;
                attributionConfidence = 'low';
              }
            }
          } else {
            // consecutiveNullTurns > 2: stop parity guessing; only recover from a unique causal narrative mention
            const uniqueIntervening = findUniqueInterveningMention(
              mentions,
              clusters,
              interveningRangeStart,
              firstStart,
              vocativeSet,
              windowEnd,
            );
            if (uniqueIntervening !== null) {
              attributedCluster = uniqueIntervening;
              attributionConfidence = 'low';
              isRecoveredFallback = true;
            }
          }
        }
        // 6b-fallback. When suppressMultiPartyPair cleared activePair, try causal fallback via
        // activeDialoguePair or a unique intervening narrative mention before giving up.
        else if (
          attributedCluster === null &&
          !isFirstPersonTurn &&
          suppressMultiPartyPair &&
          lastSpeaker !== null
        ) {
          if (consecutiveNullTurns <= 2 && activeDialoguePair !== null && !conflictingAddressee) {
            const dialogueOther: number | null =
              activeDialoguePair[0] === lastSpeaker
                ? activeDialoguePair[1]
                : activeDialoguePair[1] === lastSpeaker
                  ? activeDialoguePair[0]
                  : null;
            const candidate: number | null = consecutiveNullTurns === 1 ? lastSpeaker : dialogueOther;
            if (candidate === NARRATOR_SENTINEL) {
              isFirstPersonTurn = true;
            } else if (
              candidate !== null &&
              !vocativeSet.has(candidate) &&
              getCausalClusterState(clusters, candidate, windowEnd) !== null
            ) {
              attributedCluster = candidate;
              attributionConfidence = 'low';
              isRecoveredFallback = true;
            }
          }
          if (attributedCluster === null && !isFirstPersonTurn) {
            const excludeIntervening = new Set<number>(vocativeSet);
            if (lastSpeaker !== NARRATOR_SENTINEL) {
              excludeIntervening.add(lastSpeaker);
            }
            const uniqueIntervening = findUniqueInterveningMention(
              mentions,
              clusters,
              interveningRangeStart,
              firstStart,
              excludeIntervening,
              windowEnd,
            );
            if (uniqueIntervening !== null) {
              attributedCluster = uniqueIntervening;
              attributionConfidence = 'low';
              isRecoveredFallback = true;
            }
          }
        }
        // 6c. Bootstrap two-person exchange from immediate narrative mentions
        else if (
          attributedCluster === null &&
          !isFirstPersonTurn &&
          !suppressMultiPartyPair &&
          !explicitPronounIsDemographic &&
          lastSpeaker !== null &&
          lastSpeaker !== NARRATOR_SENTINEL
        ) {
          const excludeIntervening = new Set<number>(vocativeSet);
          excludeIntervening.add(lastSpeaker);
          const uniqueIntervening = findUniqueInterveningMention(
            mentions,
            clusters,
            interveningRangeStart,
            firstStart,
            excludeIntervening,
            windowEnd,
          );
          if (uniqueIntervening !== null) {
            attributedCluster = uniqueIntervening;
            attributionConfidence = 'low';
            attributedBySceneBootstrap = true;
            isRecoveredFallback = true;
          } else if (consecutiveNullTurns <= 2 && !isMultiPartyWindow) {
            for (const windowSize of [250, 500]) {
              const recentOthers = new Set<number>();
              let mostRecentEligible: number | null = null;
              const rawLookbackStart = Math.max(0, firstStart - windowSize);
              const lookbackStart = findLastSceneBreakEnd(text, rawLookbackStart, firstStart);
              let k = lowerBoundMentions(mentions, lookbackStart);
              while (k < mentions.length) {
                const m = mentions[k]!;
                if (m.start >= firstStart) break;
                k += 1;
                if (m.insideQuotes || m.clusterIndex === lastSpeaker) continue;
                if (getCausalClusterState(clusters, m.clusterIndex, windowEnd) !== null) {
                  recentOthers.add(m.clusterIndex);
                  if (!vocativeSet.has(m.clusterIndex)) {
                    mostRecentEligible = m.clusterIndex;
                  }
                }
              }
              if (recentOthers.size === 1) {
                const [soleOther] = recentOthers;
                if (soleOther !== undefined && !vocativeSet.has(soleOther)) {
                  attributedCluster = soleOther;
                  attributionConfidence = 'low';
                  attributedBySceneBootstrap = true;
                }
                break;
              }
              if (recentOthers.size > 1) {
                if (mostRecentEligible !== null) {
                  attributedCluster = mostRecentEligible;
                  attributionConfidence = 'low';
                  attributedBySceneBootstrap = true;
                  isRecoveredFallback = true;
                }
                break;
              }
            }
          }
        }
      } else if (!sceneBreak && !sameParagraphAsPrev && !closeToPrev) {
        // 6e. Mid-scene continuation across 451..1200 char narrative beat or >2 paragraphs
        if (
          lastAddressee !== null &&
          lastAddressee !== lastSpeaker &&
          !vocativeSet.has(lastAddressee) &&
          (lastAddressee === NARRATOR_SENTINEL ||
            getCausalClusterState(clusters, lastAddressee, windowEnd) !== null)
        ) {
          if (lastAddressee === NARRATOR_SENTINEL) {
            isFirstPersonTurn = true;
          } else {
            attributedCluster = lastAddressee;
            attributionConfidence = 'low';
          }
        }

        tryResolveDemographicTag();

        if (attributedCluster === null && !isFirstPersonTurn && explicitPronoun === null) {
          const uniqueMidScene = findUniqueInterveningMention(
            mentions,
            clusters,
            interveningRangeStart,
            firstStart,
            vocativeSet,
            windowEnd,
          );
          const recentNarrative =
            uniqueMidScene ??
            findMostRecentNarrativeMention(
              mentions,
              clusters,
              Math.max(interveningRangeStart, firstStart - 300),
              firstStart,
              vocativeSet,
              windowEnd,
            );
          if (recentNarrative !== null) {
            attributedCluster = recentNarrative;
            attributionConfidence = 'low';
            isRecoveredFallback = true;
            isNarrativeGuess = true;
          } else if (
            activePair !== null &&
            !activePairIsBootstrap &&
            lastSpeaker !== null &&
            gapSincePrev <= 900 &&
            consecutiveNullTurns === 0
          ) {
            const other: number | null =
              activePair[0] === lastSpeaker
                ? activePair[1]
                : activePair[1] === lastSpeaker
                  ? activePair[0]
                  : null;
            if (other === NARRATOR_SENTINEL) {
              isFirstPersonTurn = true;
            } else if (
              other !== null &&
              !vocativeSet.has(other) &&
              getCausalClusterState(clusters, other, windowEnd) !== null
            ) {
              attributedCluster = other;
              attributionConfidence = 'low';
              isRecoveredFallback = true;
            }
          }
        }
      }
    }

    // 6d (non-adjacent / scene-opening). Gendered demographic dialogue tag when not in a close turn exchange.
    tryResolveDemographicTag();

    // 6f. Causal scene-opening fallback from pre-quote sceneParticipants (600-char window, 300-char priority)
    if (
      sceneBreak &&
      attributedCluster === null &&
      !isFirstPersonTurn &&
      explicitPronoun === null &&
      !explicitBlockedDemographic &&
      sceneParticipants.size > 0
    ) {
      let bestNearCluster: number | null = null;
      let bestNearOffset = -1;
      let bestFarCluster: number | null = null;
      let bestFarOffset = -1;
      for (const [cIdx, mentionEnd] of sceneParticipants) {
        if (vocativeSet.has(cIdx)) continue;
        if (getCausalClusterState(clusters, cIdx, windowEnd) === null) continue;
        if (firstStart - mentionEnd <= 300) {
          if (mentionEnd > bestNearOffset) {
            bestNearOffset = mentionEnd;
            bestNearCluster = cIdx;
          }
        } else if (mentionEnd > bestFarOffset) {
          bestFarOffset = mentionEnd;
          bestFarCluster = cIdx;
        }
      }
      const chosenSceneOpener = bestNearCluster ?? bestFarCluster;
      if (chosenSceneOpener !== null) {
        attributedCluster = chosenSceneOpener;
        attributionConfidence = 'low';
        attributedBySceneBootstrap = true;
        isRecoveredFallback = true;
        isNarrativeGuess = true;
      }
    }

    // Resolve final causal character state
    const resolvedState: CausalCharacterState | null =
      attributedCluster !== null
        ? getCausalClusterState(clusters, attributedCluster, windowEnd)
        : null;

    let resolvedTurnPrimaryAddressee: number | null = null;
    let effectiveLastAddressee: number | null = detectedAddressee;

    if (resolvedState !== null) {
      // Supplement addressee detection from surrounding post/pre-quote clauses even when
      // speaker attribution succeeded in an earlier step (e.g. `Clara turned to Julian. "Wait," she said.`).
      let extraAddressee: number | null = detectedAddressee;
      let extraPronoun: AddresseePronoun | null = detectedAddresseePronoun;
      let extraAddresseeIsDirectExplicit = detectedAddresseeIsDirectExplicit;
      let extraAddresseeIsDirectObject = detectedAddresseeIsDirectObject;

      if ((extraAddressee === null && extraPronoun === null || (!addressedToMe && vocatives.length > 0)) && windowEnd > postStart) {
        postItemsCache ??= tokenizeClause(text, postStart, windowEnd, mentions);
        const postAddr = extractAddresseeFromClause(
          postItemsCache,
          null,
          resolvedState.clusterIndex,
          clusters,
          windowEnd,
          { includeSpecialPreps: true },
        );
        if (postAddr.pronoun === 'me') {
          addressedToMe = true;
        }
        if (extraAddressee === null && extraPronoun === null) {
          if (postAddr.clusterIndex !== null) {
            extraAddressee = postAddr.clusterIndex;
            extraAddresseeIsDirectExplicit = postAddr.isDirectExplicit === true;
            extraAddresseeIsDirectObject = postAddr.isDirectObject === true;
          } else if (postAddr.pronoun !== null) {
            extraPronoun = postAddr.pronoun;
            extraAddresseeIsDirectExplicit = postAddr.isDirectExplicit === true;
            extraAddresseeIsDirectObject = postAddr.isDirectObject === true;
          }
        }
      }

      if ((extraAddressee === null && extraPronoun === null || (!addressedToMe && vocatives.length > 0)) && preEnd > preStart) {
        preItemsCache ??= tokenizeClause(text, preStart, preEnd, mentions);
        const preAddr = extractAddresseeFromClause(
          preItemsCache,
          null,
          resolvedState.clusterIndex,
          clusters,
          windowEnd,
          { includeSpecialPreps: true },
        );
        if (preAddr.pronoun === 'me') {
          addressedToMe = true;
        }
        if (extraAddressee === null && extraPronoun === null) {
          if (preAddr.clusterIndex !== null) {
            extraAddressee = preAddr.clusterIndex;
            extraAddresseeIsDirectExplicit = preAddr.isDirectExplicit === true;
            extraAddresseeIsDirectObject = preAddr.isDirectObject === true;
          } else if (preAddr.pronoun !== null) {
            extraPronoun = preAddr.pronoun;
            extraAddresseeIsDirectExplicit = preAddr.isDirectExplicit === true;
            extraAddresseeIsDirectObject = preAddr.isDirectObject === true;
          }
        }
      }

      // If this turn is addressed to pronoun "me" and includes a vocative, or is a close
      // new-paragraph reply immediately following an unnamed first-person narrator turn,
      // vote that vocative as an indirect narrator candidate.
      if (addressedToMe && vocatives.length > 0) {
        const primaryVocative = vocatives[0]!;
        if (
          primaryVocative !== resolvedState.clusterIndex &&
          !explicitThirdPersonSpeakers.has(primaryVocative) &&
          getCausalClusterState(clusters, primaryVocative, windowEnd) !== null
        ) {
          recordFirstPersonVote(primaryVocative, 1, false);
          votedAddresseeForNarrator = true;
          const newlyKnownNarrator = getFirstPersonNarrator(windowEnd);
          if (newlyKnownNarrator !== null) {
            promoteNarratorSentinel(newlyKnownNarrator);
          }
        }
      } else if (
        !sceneBreak &&
        closeToPrev &&
        !sameParagraphAsPrev &&
        lastSpeaker === NARRATOR_SENTINEL &&
        vocatives.length > 0
      ) {
        const primaryVocative = vocatives[0]!;
        if (
          primaryVocative !== resolvedState.clusterIndex &&
          !explicitThirdPersonSpeakers.has(primaryVocative) &&
          getCausalClusterState(clusters, primaryVocative, windowEnd) !== null
        ) {
          recordFirstPersonVote(primaryVocative, 1, false);
          votedAddresseeForNarrator = true;
          const newlyKnownNarrator = getFirstPersonNarrator(windowEnd);
          if (newlyKnownNarrator !== null) {
            promoteNarratorSentinel(newlyKnownNarrator);
          }
        }
      }

      // Resolve pronoun addressee (`him`, `her`, `me`) to the nearest fitting character
      let resolvedFromPronoun = false;
      if (extraAddressee === null && extraPronoun !== null) {
        extraAddressee = resolveAddresseePronoun(
          extraPronoun,
          resolvedState.clusterIndex,
          firstStart,
          minPrevQuoteBoundary,
          sceneBreak,
          closeToPrev,
          lastSpeaker,
          activePair,
          getFirstPersonNarrator(windowEnd),
          mentions,
          clusters,
          windowEnd,
        );
        if (extraAddressee !== null) {
          resolvedFromPronoun = true;
        }
      }

      if (effectiveLastAddressee === null && addressedToMe) {
        const narrator = getFirstPersonNarrator(windowEnd);
        if (narrator !== null && narrator !== resolvedState.clusterIndex) {
          effectiveLastAddressee = narrator;
        } else if (narrator === null) {
          effectiveLastAddressee = NARRATOR_SENTINEL;
        }
      }

      // Record causal speaker-addressee evidence from explicit addressees, pronoun addressees,
      // vocatives, reply verbs (`replied X`), multi-turn carry, active pair, or scene participants ('you').
      const turnAddressees = new Set<number>();
      let addresseeConfidence: AttributionConfidence | undefined = undefined;
      let explicitTarget: number | null = null;

      if (
        extraAddressee !== null &&
        extraAddressee !== resolvedState.clusterIndex &&
        getCausalClusterState(clusters, extraAddressee, windowEnd) !== null
      ) {
        turnAddressees.add(extraAddressee);
        explicitTarget = extraAddressee;
        addresseeConfidence = resolvedFromPronoun ? 'medium' : 'high';
      }
      for (const vocCluster of vocatives) {
        if (
          vocCluster !== resolvedState.clusterIndex &&
          getCausalClusterState(clusters, vocCluster, windowEnd) !== null
        ) {
          turnAddressees.add(vocCluster);
          if (explicitTarget === null) {
            explicitTarget = vocCluster;
          }
          addresseeConfidence ??= 'high';
        }
      }

      // Multi-turn exchange & scene carry when no explicit addressee or vocative was found
      let speculativeAddressee = false;
      if (turnAddressees.size === 0 && !sceneBreak) {
        const prevSpeakerForAddressee: number | null = lastSpeakerWasRecoveredFallback
          ? lastNonFallbackSpeaker
          : lastSpeaker;
        if (
          prevSpeakerForAddressee !== null &&
          prevSpeakerForAddressee !== resolvedState.clusterIndex &&
          (isReplyTag ||
            closeToPrev ||
            (activePair !== null &&
              (activePair[0] === resolvedState.clusterIndex ||
                activePair[1] === resolvedState.clusterIndex))) &&
          getCausalClusterState(clusters, prevSpeakerForAddressee, windowEnd) !== null
        ) {
          turnAddressees.add(prevSpeakerForAddressee);
          addresseeConfidence = isReplyTag ? 'medium' : 'low';
          if (
            attributedBySceneBootstrap ||
            lastSpeakerWasBootstrap ||
            isRecoveredFallback ||
            (lastSpeakerWasRecoveredFallback && attributionConfidence === 'low') ||
            consecutiveNullTurns > 0
          ) {
            speculativeAddressee = true;
          }
        } else if (
          lastSpeaker === resolvedState.clusterIndex &&
          lastTurnAddressee !== null &&
          lastTurnAddressee !== resolvedState.clusterIndex &&
          (sameParagraphAsPrev || closeToPrev) &&
          getCausalClusterState(clusters, lastTurnAddressee, windowEnd) !== null
        ) {
          // Same speaker continuing across turns: carry the previous addressee
          turnAddressees.add(lastTurnAddressee);
          addresseeConfidence = 'low';
          speculativeAddressee = true;
        } else if (
          activeDialoguePair !== null &&
          firstStart - lastQuoteEnd <= 500 &&
          (activeDialoguePair[0] === resolvedState.clusterIndex ||
            activeDialoguePair[1] === resolvedState.clusterIndex)
        ) {
          const partner =
            activeDialoguePair[0] === resolvedState.clusterIndex
              ? activeDialoguePair[1]
              : activeDialoguePair[0];
          if (
            partner !== resolvedState.clusterIndex &&
            getCausalClusterState(clusters, partner, windowEnd) !== null
          ) {
            turnAddressees.add(partner);
            addresseeConfidence = 'low';
            speculativeAddressee = true;
          }
        }
      }

      // Resolve 'you' / second-person address against immediate scene participants (<= 350 chars)
      if (turnAddressees.size === 0 && SECOND_PERSON_RE.test(q.text)) {
        // Also incorporate narrative mentions in the post-quote window up to windowEnd
        let postMCursor = lowerBoundMentions(mentions, lastEnd);
        while (postMCursor < mentions.length && mentions[postMCursor]!.start < windowEnd) {
          const pm = mentions[postMCursor]!;
          postMCursor += 1;
          if (!pm.insideQuotes && getCausalClusterState(clusters, pm.clusterIndex, windowEnd) !== null) {
            sceneParticipants.set(pm.clusterIndex, pm.end);
          }
        }

        const immediateOthers: number[] = [];
        for (const [cIdx, seenAt] of sceneParticipants) {
          if (
            cIdx !== resolvedState.clusterIndex &&
            activeSpeakersAndAddressees.has(cIdx) &&
            firstStart - seenAt <= 350 &&
            getCausalClusterState(clusters, cIdx, windowEnd) !== null
          ) {
            immediateOthers.push(cIdx);
          }
        }
        if (immediateOthers.length === 1) {
          turnAddressees.add(immediateOthers[0]!);
          addresseeConfidence = 'low';
          speculativeAddressee = true;
        }
      }

      // Record causal first-spoke and first-high-confidence-spoke offsets for this speaker cluster
      const speakerPromotedAtNow = clusters[resolvedState.clusterIndex]?.promotedAtOffset ?? firstStart;
      const causalSpeakerOffset =
        text.length > 0
          ? Math.min(text.length - 1, Math.max(firstStart, speakerEvidenceOffset, speakerPromotedAtNow))
          : 0;
      if (!firstSpokeOffsets.has(resolvedState.clusterIndex)) {
        firstSpokeOffsets.set(resolvedState.clusterIndex, causalSpeakerOffset);
      }
      if (
        (attributionConfidence === 'high' || attributionConfidence === 'medium') &&
        !firstNonLowSpokeOffsets.has(resolvedState.clusterIndex)
      ) {
        firstNonLowSpokeOffsets.set(resolvedState.clusterIndex, causalSpeakerOffset);
      }
      if (attributionConfidence === 'high') {
        explicitThirdPersonSpeakers.add(resolvedState.clusterIndex);
        if (
          establishedNarrator === resolvedState.clusterIndex &&
          establishedNarratorSource === 'vocative'
        ) {
          establishedNarrator = null;
          establishedNarratorSource = null;
        }
      }
      const isVerifiedExplicitSpeaker =
        attributionConfidence === 'high' ||
        (explicitPronoun === 'i' && attributionConfidence === 'medium');
      if (isVerifiedExplicitSpeaker && !firstHighSpokeOffsets.has(resolvedState.clusterIndex)) {
        firstHighSpokeOffsets.set(resolvedState.clusterIndex, causalSpeakerOffset);
      }

      conversationTurns.push({
        conversationId,
        turnIndex: conversationTurnIndex,
        speakerClusterIndex: resolvedState.clusterIndex,
        evidenceOffset: causalSpeakerOffset,
        ...(attributionConfidence !== undefined ? { confidence: attributionConfidence } : {}),
      });

      for (const addresseeClusterIndex of turnAddressees) {
        const speakerPromotedAt = clusters[resolvedState.clusterIndex]?.promotedAtOffset ?? firstStart;
        const addresseePromotedAt = clusters[addresseeClusterIndex]?.promotedAtOffset ?? firstStart;
        const rawEvidenceOffset = Math.max(
          firstStart,
          speakerEvidenceOffset,
          addresseeEvidenceOffset,
          speakerPromotedAt,
          addresseePromotedAt,
        );
        const evidenceOffset =
          text.length > 0 ? Math.min(text.length - 1, rawEvidenceOffset) : 0;
        // Skip unlicensed non-vocative prepositional addressees (e.g. spatial "walked to X")
        // from dialoguePairs so they do not pollute talks-to edges.
        const isUnlicensedExplicit =
          addresseeClusterIndex === extraAddressee &&
          !extraAddresseeIsDirectExplicit &&
          !resolvedFromPronoun &&
          !vocativeSet.has(addresseeClusterIndex);
        if (!isUnlicensedExplicit) {
          const isDirectExplicit =
            isVerifiedExplicitSpeaker &&
            !speculativeAddressee &&
            addresseeClusterIndex === extraAddressee &&
            extraAddresseeIsDirectExplicit &&
            (!resolvedFromPronoun || extraAddresseeIsDirectObject);
          const pairSource: DialoguePairSource = isDirectExplicit
            ? 'direct'
            : vocativeSet.has(addresseeClusterIndex)
              ? 'vocative'
              : addresseeClusterIndex === extraAddressee
                ? 'explicit'
                : speculativeAddressee
                  ? 'speculative'
                  : 'turn';
          if (!isRecoveredFallback && !(consecutiveNullTurns > 0 && pairSource === 'speculative')) {
            dialoguePairs.push({
              speakerClusterIndex: resolvedState.clusterIndex,
              addresseeClusterIndex,
              evidenceOffset,
              ...(isDirectExplicit ? { isDirectExplicit: true } : {}),
              source: pairSource,
              ...(isVerifiedExplicitSpeaker && !(pairSource === 'speculative' && lastSpeakerWasRecoveredFallback)
                ? { speakerVerified: true }
                : {}),
            });
          }
        }
        sceneParticipants.set(addresseeClusterIndex, windowEnd);
        if (addresseeConfidence === 'high' || addresseeConfidence === 'medium') {
          activeSpeakersAndAddressees.add(addresseeClusterIndex);
        }
      }

      // Multi-participant scene co-speaking: capture 3+ participant conversations within a scene
      // (reset on scene breaks). Two explicit speakers (`high` or confirmed first-person `"I said"`)
      // within 6000 chars and 20 explicit turns establish a scene dialogue pair directly; pairs
      // involving `medium`-confidence turns require corroboration (>= 2 co-speaking instances
      // within 10000 chars and 24 turns).
      const emittedCoSpeakThisTurn = new Set<number>();
      if (isVerifiedExplicitSpeaker) {
        const seenHighPartners = new Set<number>();
        for (let rIdx = recentHighSpeakers.length - 1; rIdx >= 0; rIdx -= 1) {
          const prev = recentHighSpeakers[rIdx]!;
          if (firstStart - prev.endOffset > 6000) break;
          if (
            prev.clusterIndex === resolvedState.clusterIndex ||
            seenHighPartners.has(prev.clusterIndex)
          ) {
            continue;
          }
          seenHighPartners.add(prev.clusterIndex);
          if (
            !turnAddressees.has(prev.clusterIndex) &&
            getCausalClusterState(clusters, prev.clusterIndex, windowEnd) !== null
          ) {
            const partnerPromotedAt = clusters[prev.clusterIndex]?.promotedAtOffset ?? firstStart;
            const rawCoOffset = Math.max(
              causalSpeakerOffset,
              prev.evidenceOffset,
              partnerPromotedAt,
            );
            const coEvidenceOffset =
              text.length > 0 ? Math.min(text.length - 1, rawCoOffset) : 0;
            dialoguePairs.push({
              speakerClusterIndex: resolvedState.clusterIndex,
              addresseeClusterIndex: prev.clusterIndex,
              evidenceOffset: coEvidenceOffset,
              source: 'highCoSpeak',
            });
            emittedCoSpeakThisTurn.add(prev.clusterIndex);
          }
        }
        recentHighSpeakers.push({
          clusterIndex: resolvedState.clusterIndex,
          endOffset: lastEnd,
          evidenceOffset: causalSpeakerOffset,
        });
        if (recentHighSpeakers.length > 20) {
          recentHighSpeakers.shift();
        }
      }
      if (attributionConfidence === 'high' || attributionConfidence === 'medium') {
        const seenPartnersThisTurn = new Set<number>();
        for (let rIdx = recentSceneSpeakers.length - 1; rIdx >= 0; rIdx -= 1) {
          const prev = recentSceneSpeakers[rIdx]!;
          if (firstStart - prev.endOffset > 10000) break;
          if (
            prev.clusterIndex === resolvedState.clusterIndex ||
            seenPartnersThisTurn.has(prev.clusterIndex)
          ) {
            continue;
          }
          seenPartnersThisTurn.add(prev.clusterIndex);
          const lo = Math.min(resolvedState.clusterIndex, prev.clusterIndex);
          const hi = Math.max(resolvedState.clusterIndex, prev.clusterIndex);
          const pairKey = `${lo}|${hi}`;
          const nextCount = (sceneCoSpeakCounts.get(pairKey) ?? 0) + 1;
          sceneCoSpeakCounts.set(pairKey, nextCount);
          if (
            nextCount >= 2 &&
            !turnAddressees.has(prev.clusterIndex) &&
            !emittedCoSpeakThisTurn.has(prev.clusterIndex) &&
            getCausalClusterState(clusters, prev.clusterIndex, windowEnd) !== null
          ) {
            const partnerPromotedAt = clusters[prev.clusterIndex]?.promotedAtOffset ?? firstStart;
            const rawCoOffset = Math.max(
              causalSpeakerOffset,
              prev.evidenceOffset,
              partnerPromotedAt,
            );
            const coEvidenceOffset =
              text.length > 0 ? Math.min(text.length - 1, rawCoOffset) : 0;
            dialoguePairs.push({
              speakerClusterIndex: resolvedState.clusterIndex,
              addresseeClusterIndex: prev.clusterIndex,
              evidenceOffset: coEvidenceOffset,
              source: 'sceneCoSpeak',
            });
          }
        }
        recentSceneSpeakers.push({
          clusterIndex: resolvedState.clusterIndex,
          endOffset: lastEnd,
          evidenceOffset: causalSpeakerOffset,
        });
        if (recentSceneSpeakers.length > 24) {
          recentSceneSpeakers.shift();
        }

        // Causal dialogue-paragraph narration co-presence: when a speaker speaks (`high`/`medium`)
        // and another promoted character appears in the narration of the same or immediately preceding
        // paragraph (strictly up to `windowEnd`), corroborate (>= 3 turns) as a scene dialogue pair.
        const coParaStart =
          startParaIdx > 0 && !coSpeakSceneBreak ? (paragraphStarts[startParaIdx - 1] ?? paraStart) : paraStart;
        const seenParaNarr = new Set<number>();
        let pnIdx = lowerBoundMentions(mentions, coParaStart);
        while (pnIdx < mentions.length) {
          const pm = mentions[pnIdx]!;
          if (pm.start >= windowEnd) break;
          pnIdx += 1;
          if (
            pm.end > windowEnd ||
            pm.insideQuotes ||
            pm.clusterIndex === resolvedState.clusterIndex ||
            seenParaNarr.has(pm.clusterIndex)
          ) {
            continue;
          }
          if (getCausalClusterState(clusters, pm.clusterIndex, windowEnd) === null) {
            continue;
          }
          seenParaNarr.add(pm.clusterIndex);
          const lo = Math.min(resolvedState.clusterIndex, pm.clusterIndex);
          const hi = Math.max(resolvedState.clusterIndex, pm.clusterIndex);
          const pairKey = `${lo}|${hi}`;
          const nextCount = (dialogueParaCoCounts.get(pairKey) ?? 0) + 1;
          dialogueParaCoCounts.set(pairKey, nextCount);
          if (
            nextCount >= 3 &&
            !turnAddressees.has(pm.clusterIndex) &&
            !emittedCoSpeakThisTurn.has(pm.clusterIndex)
          ) {
            const partnerPromotedAt = clusters[pm.clusterIndex]?.promotedAtOffset ?? firstStart;
            const rawParaOffset = Math.max(causalSpeakerOffset, pm.end, partnerPromotedAt);
            const paraEvidenceOffset =
              text.length > 0 ? Math.min(text.length - 1, rawParaOffset) : 0;
            dialoguePairs.push({
              speakerClusterIndex: resolvedState.clusterIndex,
              addresseeClusterIndex: pm.clusterIndex,
              evidenceOffset: paraEvidenceOffset,
              source: 'paraNarr',
            });
          }
        }
      }

      sceneParticipants.set(resolvedState.clusterIndex, windowEnd);
      if (!isRecoveredFallback) {
        activeSpeakersAndAddressees.add(resolvedState.clusterIndex);
      }

      const firstAddresseeCluster = turnAddressees.values().next().value;
      resolvedTurnPrimaryAddressee =
        typeof firstAddresseeCluster === 'number' ? firstAddresseeCluster : null;
      const primaryAddresseeState =
        resolvedTurnPrimaryAddressee !== null
          ? getCausalClusterState(clusters, resolvedTurnPrimaryAddressee, windowEnd)
          : null;

      results[origIdx] = {
        quoteId: q.id,
        speaker: resolvedState.speakerName,
        characterId: resolvedState.id,
        ...(attributionConfidence !== undefined ? { confidence: attributionConfidence } : {}),
        ...(primaryAddresseeState !== null
          ? {
              addressee: primaryAddresseeState.speakerName,
              addresseeCharacterId: primaryAddresseeState.id,
              ...(addresseeConfidence !== undefined ? { addresseeConfidence } : {}),
            }
          : {}),
      };

      // Track recent active scene speakers (bounded 3-turn window) for multi-party detection
      if (
        recentTurnSpeakers.length === 0 ||
        recentTurnSpeakers[recentTurnSpeakers.length - 1] !== resolvedState.clusterIndex
      ) {
        recentTurnSpeakers.push(resolvedState.clusterIndex);
        if (recentTurnSpeakers.length > 3) {
          recentTurnSpeakers.shift();
        }
      }

      // Update speaker-attribution activePair:
      // - Low-confidence bootstrap attributions do not lock activePair in multi-party scenes,
      //   and pairs formed with a prior bootstrap speaker remain marked as bootstrap
      const distinctRecentNow = new Set<number>(recentTurnSpeakers).size;
      if (lastSpeaker !== null && lastSpeaker !== resolvedState.clusterIndex && !sceneBreak) {
        if (!attributedBySceneBootstrap || (activePair === null && distinctRecentNow < 3)) {
          activePair = [lastSpeaker, resolvedState.clusterIndex];
          activePairIsBootstrap =
            attributedBySceneBootstrap ||
            (lastSpeakerWasBootstrap && attributionConfidence === 'low');
        }
      } else if (
        effectiveLastAddressee !== null &&
        effectiveLastAddressee !== resolvedState.clusterIndex
      ) {
        activePair = [resolvedState.clusterIndex, effectiveLastAddressee];
        activePairIsBootstrap = attributedBySceneBootstrap;
      }

      // Update addressee-tracking activeDialoguePair (explicit addressee takes precedence)
      if (!isRecoveredFallback) {
        if (explicitTarget !== null && explicitTarget !== resolvedState.clusterIndex) {
          activeDialoguePair = [resolvedState.clusterIndex, explicitTarget];
        } else if (
          lastSpeaker !== null &&
          lastSpeaker !== NARRATOR_SENTINEL &&
          lastSpeaker !== resolvedState.clusterIndex &&
          !sceneBreak
        ) {
          activeDialoguePair = [lastSpeaker, resolvedState.clusterIndex];
        } else if (
          resolvedTurnPrimaryAddressee !== null &&
          resolvedTurnPrimaryAddressee !== resolvedState.clusterIndex
        ) {
          activeDialoguePair = [resolvedState.clusterIndex, resolvedTurnPrimaryAddressee];
        }
      }
      lastSpeaker = resolvedState.clusterIndex;
      if (!isRecoveredFallback) {
        lastNonFallbackSpeaker = resolvedState.clusterIndex;
      }
      lastSpeakerWasBootstrap = attributedBySceneBootstrap;
      lastSpeakerWasRecoveredFallback = isRecoveredFallback;
      lastSpeakerWasNarrativeGuess = isNarrativeGuess;
      consecutiveNullTurns = 0;
    } else {
      results[origIdx] = {
        quoteId: q.id,
        speaker: null,
        characterId: null,
      };
      if (isFirstPersonTurn) {
        if (
          recentTurnSpeakers.length === 0 ||
          recentTurnSpeakers[recentTurnSpeakers.length - 1] !== NARRATOR_SENTINEL
        ) {
          recentTurnSpeakers.push(NARRATOR_SENTINEL);
          if (recentTurnSpeakers.length > 3) {
            recentTurnSpeakers.shift();
          }
        }
        // Preserve turn-taking state with the narrator sentinel so subsequent untagged partner turns alternate back
        if (detectedAddressee !== null && detectedAddressee !== NARRATOR_SENTINEL) {
          activePair = [NARRATOR_SENTINEL, detectedAddressee];
          activePairIsBootstrap = false;
        } else if (lastSpeaker !== null && lastSpeaker !== NARRATOR_SENTINEL && !sceneBreak) {
          activePair = [lastSpeaker, NARRATOR_SENTINEL];
          activePairIsBootstrap = false;
        }
        lastSpeaker = NARRATOR_SENTINEL;
        if (!isRecoveredFallback) {
          lastNonFallbackSpeaker = NARRATOR_SENTINEL;
        }
        lastSpeakerWasBootstrap = false;
        lastSpeakerWasRecoveredFallback = isRecoveredFallback;
        lastSpeakerWasNarrativeGuess = false;
        consecutiveNullTurns = 0;
      } else if (!sceneBreak) {
        consecutiveNullTurns += 1;
      }
    }

    conversationTurnIndex += 1;
    lastAddressee = effectiveLastAddressee;
    lastAddresseeIsDirectExplicit = detectedAddresseeIsDirectExplicit;
    lastAddresseeVotedForNarrator = votedAddresseeForNarrator;
    lastQuoteVocative = vocatives[0] ?? null;
    lastTurnAddressee = resolvedTurnPrimaryAddressee ?? effectiveLastAddressee;
    lastQuoteEnd = lastEnd;
    const postRemainderTrim = postTagEnd < windowEnd ? text.slice(postTagEnd, windowEnd).trimEnd() : '';
    const postRemainderIntroducesNextQuote =
      postTagEnd < windowEnd &&
      (postRemainderTrim.endsWith(',') || postRemainderTrim.endsWith(':'));
    lastAttributionEnd =
      attributedByIntroPreTag && postWindowIntroducesNextQuote
        ? lastEnd
        : postRemainderIntroducesNextQuote
          ? postTagEnd
          : windowEnd;
    lastParagraphIdx = endParaIdx;
  }

  return {
    attributions: results,
    dialoguePairs,
    conversationTurns,
    firstSpokeOffsets,
    firstNonLowSpokeOffsets,
    firstHighSpokeOffsets,
  };
}
