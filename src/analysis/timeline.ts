// Pure, erasable TypeScript module for deterministic, no-spoiler story timelines.
// Node 22 native type-stripping compatible (no enums, namespaces, or parameter properties).
// Builds a per-chapter timeline strictly from the chapters read so far:
// - characters who first appear in each chapter
// - main speakers in each chapter (from rule-based quotation attribution)
// - short verbatim sentences from the book itself (never generated text) that name events,
//   each linking back to its exact passage offset.
import { splitPrefixIntoChapters, type ChapterSpan } from './chapters.ts';
import { maskNonStoryMatter, type DetectMatterOptions } from './matter.ts';
import { extractQuotations } from './quotations.ts';
import type {
  AnalysisQuotationInput,
  DiscoveredCharacter,
  StoryAnalysisResult,
  StoryItemSource,
  TextSpan,
} from './types.ts';

export interface TimelinePassageLocation {
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
}

export interface TimelineCharacterAppearance {
  readonly characterId: string;
  readonly name: string;
  readonly passage: TimelinePassageLocation;
  readonly source?: StoryItemSource;
  readonly aiMerged?: boolean;
}

export interface TimelineSpeaker {
  readonly characterId: string;
  readonly name: string;
  readonly quoteCount: number;
  readonly passage: TimelinePassageLocation;
  readonly source?: StoryItemSource;
  readonly aiMerged?: boolean;
  readonly hasAiAttribution?: boolean;
}

export interface TimelineEvent {
  /** Verbatim short sentence taken directly from the book text (never generated). */
  readonly text: string;
  readonly passage: TimelinePassageLocation;
}

export interface TimelineChapter {
  readonly sectionIndex: number;
  readonly sectionTitle: string;
  readonly firstAppearances: readonly TimelineCharacterAppearance[];
  readonly mainSpeakers: readonly TimelineSpeaker[];
  readonly events: readonly TimelineEvent[];
}

export interface StoryTimeline {
  readonly chapters: readonly TimelineChapter[];
}

export interface TimelineSectionInfo {
  readonly index: number;
  readonly title?: string | undefined;
}

export interface BuildStoryTimelineInput {
  readonly prefixSections: readonly string[];
  readonly sectionInfos: readonly TimelineSectionInfo[];
  readonly analysisResult: StoryAnalysisResult;
  readonly authors?: readonly string[] | undefined;
  readonly bookTitle?: string | undefined;
  readonly excludedRanges?: readonly TextSpan[] | undefined;
  readonly chapterSpans?: readonly ChapterSpan[] | undefined;
  readonly sectionPrefixStarts?: readonly number[] | undefined;
  readonly extractedQuotations?: readonly AnalysisQuotationInput[] | undefined;
}

const MAX_SPEAKERS_PER_CHAPTER = 5;
const MAX_EVENTS_PER_CHAPTER = 3;
const MIN_EVENT_SENTENCE_CHARS = 24;
const MAX_EVENT_SENTENCE_CHARS = 190;

// Generic English narrative event verbs (zero corpus data).
const EVENT_VERB_RE =
  /\b(?:arrived|departed|left|returned|entered|escaped|fled|travelled|traveled|sailed|rode|marched|boarded|landed|met|married|wed|born|died|killed|murdered|arrested|attacked|fought|discovered|found|stole|opened|closed|broke|burned|fell|rose|promised|agreed|refused|warned|confessed|revealed|announced|declared|decided|signed|wrote|sent|received|visited|invited|welcomed|greeted|introduced|hired|examined|disappeared|vanished|awakened|woke|collapsed|survived|rescued|saved|captured|surrendered|won|lost|inherited|betrayed|accused|forgave|struck|fired|shot|wounded|healed|buried|crowned|banished|exiled|summoned|challenged|threatened|protected|hid|locked|unlocked|bolted|knocked|rang|began|ended|started|finished|stopped|changed|happened|occurred|journeyed|crossed|reached|climbed|jumped|rushed|hurried|shouted|cried|wept|laughed|whispered|pointed|shook|handed|gave|took|brought|carried|delivered|built|destroyed)\b/i;

// Generic English temporal / scene-transition cues (zero corpus data).
const TEMPORAL_CUE_RE =
  /\b(?:that\s+(?:evening|morning|night|afternoon|day)|the\s+next\s+(?:day|morning|evening|night|week)|(?:days|weeks|months|years|hours)\s+later|at\s+(?:dawn|dusk|midnight|noon|sunset|sunrise)|suddenly|meanwhile|soon\s+after|before\s+long|at\s+last|finally|shortly\s+after|on\s+the\s+following\s+day)\b/i;

interface RawSentenceSpan {
  readonly text: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

const ABBREVIATION_END_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|Capt|Col|Maj|Gen|Lt|Sgt|Rev|St|Jr|Sr|vs|etc)\.$/i;

/**
 * Splits a single chapter's read-so-far text into complete verbatim sentences with
 * exact start/end character offsets. Incomplete trailing fragments without terminal
 * punctuation are omitted so partial mid-sentence cutoffs are never displayed.
 */
function extractVerbatimSentences(sectionText: string): RawSentenceSpan[] {
  const results: RawSentenceSpan[] = [];
  const len = sectionText.length;
  let i = 0;

  while (i < len) {
    // Skip leading whitespace
    while (i < len && /\s/.test(sectionText[i]!)) {
      i += 1;
    }
    if (i >= len) {
      break;
    }

    const start = i;
    let end = -1;

    while (i < len) {
      const ch = sectionText[i]!;
      // Paragraph break ends a candidate unit
      if (ch === '\n' || ch === '\r') {
        // Only keep if there is terminal punctuation before the newline
        let back = i - 1;
        while (back >= start && /\s/.test(sectionText[back]!)) {
          back -= 1;
        }
        if (back >= start && (sectionText[back] === '.' || sectionText[back] === '!' || sectionText[back] === '?')) {
          end = back + 1;
        }
        i += 1;
        break;
      }

      if (ch === '.' || ch === '!' || ch === '?') {
        const candidateSlice = sectionText.slice(start, i + 1);
        if (ch === '.' && ABBREVIATION_END_RE.test(candidateSlice)) {
          i += 1;
          continue;
        }
        // Consume any closing quote or parenthesis right after terminal punctuation
        let closeIdx = i + 1;
        while (
          closeIdx < len &&
          (sectionText[closeIdx] === '"' ||
            sectionText[closeIdx] === '\u201D' ||
            sectionText[closeIdx] === "'" ||
            sectionText[closeIdx] === '\u2019' ||
            sectionText[closeIdx] === ')' ||
            sectionText[closeIdx] === ']')
        ) {
          closeIdx += 1;
        }
        // Sentence boundary requires end-of-text or following whitespace
        if (closeIdx >= len || /\s/.test(sectionText[closeIdx]!)) {
          end = closeIdx;
          i = closeIdx;
          break;
        }
      }

      i += 1;
    }

    if (end > start) {
      const raw = sectionText.slice(start, end).trim();
      if (raw.length > 0) {
        results.push({
          text: raw,
          startOffset: start,
          endOffset: end,
        });
      }
    }
  }

  return results;
}

function isDialogueSentence(sentence: string): boolean {
  const trimmed = sentence.trim();
  return (
    trimmed.startsWith('"') ||
    trimmed.startsWith('\u201C') ||
    trimmed.startsWith('\u2018')
  );
}

function buildNameNeedles(characters: readonly DiscoveredCharacter[]): string[] {
  const needles: string[] = [];
  for (const ch of characters) {
    if (ch.mainName.trim().length >= 3) {
      needles.push(ch.mainName.trim());
    }
  }
  return needles;
}

function selectChapterEvents(
  sectionText: string,
  sectionIndex: number,
  sectionTitle: string,
  causalCharacters: readonly DiscoveredCharacter[],
  sectionStartOffset = 0,
): TimelineEvent[] {
  if (!sectionText.trim()) {
    return [];
  }

  const normalizedTitle = sectionTitle.trim().toLowerCase();
  const sentences = extractVerbatimSentences(sectionText);
  if (sentences.length === 0) {
    return [];
  }

  const nameNeedles = buildNameNeedles(causalCharacters);

  interface ScoredSentence {
    readonly span: RawSentenceSpan;
    readonly score: number;
  }

  const scored: ScoredSentence[] = [];
  for (const span of sentences) {
    const trimmed = span.text;
    if (trimmed.length < MIN_EVENT_SENTENCE_CHARS || trimmed.length > MAX_EVENT_SENTENCE_CHARS) {
      continue;
    }
    if (trimmed.toLowerCase() === normalizedTitle) {
      continue;
    }
    // Never select a sentence that spans a newline (keep single-paragraph verbatim sentences)
    if (/[\r\n]/.test(trimmed)) {
      continue;
    }
    // Avoid dialogue-led lines; narrative event sentences carry the story action
    if (isDialogueSentence(trimmed)) {
      continue;
    }

    let score = 0;
    const hasEventVerb = EVENT_VERB_RE.test(trimmed);
    const hasTemporalCue = TEMPORAL_CUE_RE.test(trimmed);
    if (!hasEventVerb && !hasTemporalCue) {
      continue;
    }

    if (hasEventVerb) {
      score += 3;
    }
    if (hasTemporalCue) {
      score += 2;
    }

    // Bonus for mentioning known characters discovered up to the end of this chapter (causal)
    let mentionedChars = 0;
    for (const needle of nameNeedles) {
      if (trimmed.includes(needle)) {
        mentionedChars += 1;
        if (mentionedChars >= 2) break;
      }
    }
    score += mentionedChars * 2;

    // Slight preference for concise, readable sentences (40..140 chars)
    if (trimmed.length >= 40 && trimmed.length <= 140) {
      score += 1;
    }

    scored.push({ span, score });
  }

  if (scored.length === 0) {
    return [];
  }

  // Pick top MAX_EVENTS_PER_CHAPTER by score descending, then earliest offset
  scored.sort((a, b) => {
    if (a.score !== b.score) {
      return b.score - a.score;
    }
    return a.span.startOffset - b.span.startOffset;
  });

  const chosen = scored.slice(0, MAX_EVENTS_PER_CHAPTER);
  // Display chosen events in chronological order within the chapter
  chosen.sort((a, b) => a.span.startOffset - b.span.startOffset);

  return chosen.map((item) => ({
    text: item.span.text,
    passage: {
      sectionIndex,
      characterOffset: sectionStartOffset + item.span.startOffset,
      sectionTitle,
    },
  }));
}

/**
 * Builds a deterministic, spoiler-free chapter-by-chapter timeline from the
 * text read so far:
 * - Splits spine sections by in-file chapter headings and excludes front/back matter
 * - Each chapter lists the characters who first appear in it
 * - The main speakers in that chapter (with quote counts)
 * - Short verbatim sentences from the book itself that name events
 *
 * Every item cites its exact passage `(sectionIndex, characterOffset, sectionTitle)`.
 */
export function buildStoryTimeline(input: BuildStoryTimelineInput): StoryTimeline {
  const { prefixSections, sectionInfos, analysisResult, authors, bookTitle, excludedRanges } = input;
  if (prefixSections.length === 0) {
    return { chapters: [] };
  }

  const matterOptions: DetectMatterOptions = {
    ...(authors !== undefined ? { authors } : {}),
    ...(bookTitle !== undefined ? { bookTitle } : {}),
    ...(excludedRanges !== undefined ? { excludedRanges } : {}),
  };

  const allSpans =
    input.chapterSpans ?? splitPrefixIntoChapters(prefixSections, sectionInfos, matterOptions);
  const storySpans = allSpans.filter((span) => span.hasStoryText);
  if (storySpans.length === 0) {
    return { chapters: [] };
  }

  // Track exact start offset of each spine section in the `\n`-joined prefix text
  let sectionPrefixStarts: readonly number[];
  if (input.sectionPrefixStarts !== undefined) {
    sectionPrefixStarts = input.sectionPrefixStarts;
  } else {
    const computedStarts: number[] = [];
    let sectionCursor = 0;
    for (let i = 0; i < prefixSections.length; i += 1) {
      computedStarts.push(sectionCursor);
      sectionCursor += (prefixSections[i]?.length ?? 0) + 1;
    }
    sectionPrefixStarts = computedStarts;
  }

  const charById = new Map<string, DiscoveredCharacter>();
  for (const ch of analysisResult.characters) {
    charById.set(ch.id, ch);
  }

  // Map attributed quotations to their start offset in the masked prefix text
  let extractedQuotes: readonly AnalysisQuotationInput[];
  if (input.extractedQuotations !== undefined) {
    extractedQuotes = input.extractedQuotations;
  } else {
    const { maskedText: maskedJoined } = maskNonStoryMatter(prefixSections.join('\n'), matterOptions);
    extractedQuotes = extractQuotations(maskedJoined);
  }
  const quoteStartById = new Map<string, number>();
  for (const q of extractedQuotes) {
    const start = q.spans[0]?.start;
    if (typeof start === 'number') {
      quoteStartById.set(q.id, start);
    }
  }

  const locateSpanIndex = (offset: number): number => {
    for (let i = 0; i < storySpans.length; i += 1) {
      const span = storySpans[i]!;
      const isLast = i === storySpans.length - 1;
      if (
        offset >= span.prefixStartOffset &&
        (offset < span.prefixEndOffset ||
          (offset === span.prefixEndOffset &&
            (isLast || storySpans[i + 1]!.sectionIndex !== span.sectionIndex)))
      ) {
        return i;
      }
      if (offset < span.prefixStartOffset) {
        return i;
      }
    }
    return storySpans.length - 1;
  };

  // Group first appearances by chapter span
  const firstAppearancesBySpan: TimelineCharacterAppearance[][] = storySpans.map(() => []);
  const orderedChars = [...analysisResult.characters].sort((a, b) => {
    if (a.firstAppearanceOffset !== b.firstAppearanceOffset) {
      return a.firstAppearanceOffset - b.firstAppearanceOffset;
    }
    return a.id.localeCompare(b.id);
  });

  for (const ch of orderedChars) {
    const spanIdx = locateSpanIndex(ch.firstAppearanceOffset);
    const span = storySpans[spanIdx]!;
    const sectionStart = sectionPrefixStarts[span.sectionIndex] ?? 0;
    const sectionLen = (prefixSections[span.sectionIndex] ?? '').length;
    const relOffset = Math.max(0, Math.min(ch.firstAppearanceOffset - sectionStart, sectionLen));
    const aiMerged = (ch.aiMergedFrom?.length ?? 0) > 0;
    firstAppearancesBySpan[spanIdx]!.push({
      characterId: ch.id,
      name: ch.mainName,
      passage: {
        sectionIndex: span.sectionIndex,
        characterOffset: relOffset,
        sectionTitle: span.title,
      },
      ...(ch.source !== undefined ? { source: ch.source } : {}),
      ...(aiMerged ? { aiMerged: true } : {}),
    });
  }

  // Group attributed speaker counts by chapter span
  interface SpeakerAcc {
    readonly characterId: string;
    readonly name: string;
    readonly source?: StoryItemSource;
    readonly aiMerged?: boolean;
    hasAiAttribution: boolean;
    count: number;
    firstQuoteOffset: number;
  }
  const speakerAccBySpan: Array<Map<string, SpeakerAcc>> = storySpans.map(() => new Map());

  for (const attr of analysisResult.quotations) {
    if (!attr.characterId) {
      continue;
    }
    const ch = charById.get(attr.characterId);
    if (!ch) {
      continue;
    }
    const quoteOffset = quoteStartById.get(attr.quoteId);
    if (quoteOffset === undefined) {
      continue;
    }
    const spanIdx = locateSpanIndex(quoteOffset);
    const span = storySpans[spanIdx]!;
    const sectionStart = sectionPrefixStarts[span.sectionIndex] ?? 0;
    const sectionLen = (prefixSections[span.sectionIndex] ?? '').length;
    const relOffset = Math.max(0, Math.min(quoteOffset - sectionStart, sectionLen));
    const isAiAttribution = attr.source === 'ai';
    const spanMap = speakerAccBySpan[spanIdx]!;
    const existing = spanMap.get(ch.id);
    if (existing) {
      existing.count += 1;
      if (relOffset < existing.firstQuoteOffset) {
        existing.firstQuoteOffset = relOffset;
      }
      if (isAiAttribution) {
        existing.hasAiAttribution = true;
      }
    } else {
      const aiMerged = (ch.aiMergedFrom?.length ?? 0) > 0;
      spanMap.set(ch.id, {
        characterId: ch.id,
        name: ch.mainName,
        ...(ch.source !== undefined ? { source: ch.source } : {}),
        ...(aiMerged ? { aiMerged: true } : {}),
        hasAiAttribution: isAiAttribution,
        count: 1,
        firstQuoteOffset: relOffset,
      });
    }
  }

  const chapters: TimelineChapter[] = [];
  for (let spanIdx = 0; spanIdx < storySpans.length; spanIdx += 1) {
    const span = storySpans[spanIdx]!;

    const speakers: TimelineSpeaker[] = Array.from(speakerAccBySpan[spanIdx]!.values())
      .sort((a, b) => {
        if (a.count !== b.count) {
          return b.count - a.count;
        }
        if (a.firstQuoteOffset !== b.firstQuoteOffset) {
          return a.firstQuoteOffset - b.firstQuoteOffset;
        }
        return a.characterId.localeCompare(b.characterId);
      })
      .slice(0, MAX_SPEAKERS_PER_CHAPTER)
      .map((s) => ({
        characterId: s.characterId,
        name: s.name,
        quoteCount: s.count,
        passage: {
          sectionIndex: span.sectionIndex,
          characterOffset: s.firstQuoteOffset,
          sectionTitle: span.title,
        },
        ...(s.source !== undefined ? { source: s.source } : {}),
        ...(s.aiMerged ? { aiMerged: true } : {}),
        ...(s.hasAiAttribution ? { hasAiAttribution: true } : {}),
      }));

    // Strictly causal character subset for scoring events in this chapter:
    // only characters who have appeared on or before the end of this chapter.
    const causalChars = orderedChars.filter((c) => c.firstAppearanceOffset <= span.prefixEndOffset);
    const events = selectChapterEvents(
      span.maskedText,
      span.sectionIndex,
      span.title,
      causalChars,
      span.sectionStartOffset,
    );

    chapters.push({
      sectionIndex: span.sectionIndex,
      sectionTitle: span.title,
      firstAppearances: firstAppearancesBySpan[spanIdx]!,
      mainSpeakers: speakers,
      events,
    });
  }

  return { chapters };
}
