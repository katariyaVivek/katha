// Pure, erasable TypeScript module for deterministic, no-spoiler story timelines.
// Node 22 native type-stripping compatible (no enums, namespaces, or parameter properties).
// Builds a per-chapter timeline strictly from the chapters read so far:
// - characters who first appear in each chapter
// - main speakers in each chapter (from rule-based quotation attribution)
// - short verbatim sentences from the book itself (never generated text) that name events,
//   each linking back to its exact passage offset.
import { extractQuotations } from './quotations.ts';
import type { DiscoveredCharacter, StoryAnalysisResult } from './types.ts';

export interface TimelinePassageLocation {
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
}

export interface TimelineCharacterAppearance {
  readonly characterId: string;
  readonly name: string;
  readonly passage: TimelinePassageLocation;
}

export interface TimelineSpeaker {
  readonly characterId: string;
  readonly name: string;
  readonly quoteCount: number;
  readonly passage: TimelinePassageLocation;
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
}

const MAX_SECTION_TITLE_LENGTH = 256;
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

function clampTitle(value: string, maxLength: number): string {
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

function resolveChapterTitle(
  sectionInfos: readonly TimelineSectionInfo[],
  sectionIndex: number,
): string {
  const raw = sectionInfos[sectionIndex]?.title;
  if (typeof raw === 'string') {
    const clamped = clampTitle(raw, MAX_SECTION_TITLE_LENGTH);
    if (clamped.length > 0) {
      return clamped;
    }
  }
  return `Section ${sectionIndex + 1}`;
}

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
      characterOffset: item.span.startOffset,
      sectionTitle,
    },
  }));
}

/**
 * Builds a deterministic, spoiler-free chapter-by-chapter timeline from the
 * text read so far:
 * - Each chapter lists the characters who first appear in it
 * - The main speakers in that chapter (with quote counts)
 * - Short verbatim sentences from the book itself that name events
 *
 * Every item cites its exact passage `(sectionIndex, characterOffset, sectionTitle)`.
 */
export function buildStoryTimeline(input: BuildStoryTimelineInput): StoryTimeline {
  const { prefixSections, sectionInfos, analysisResult } = input;
  if (prefixSections.length === 0) {
    return { chapters: [] };
  }

  // Compute exact section offset bounds in the `\n`-joined prefix text
  const sectionBounds: Array<{ readonly start: number; readonly end: number; readonly title: string }> = [];
  let cursor = 0;
  for (let i = 0; i < prefixSections.length; i += 1) {
    const text = prefixSections[i] ?? '';
    const start = cursor;
    const end = start + text.length;
    sectionBounds.push({
      start,
      end,
      title: resolveChapterTitle(sectionInfos, i),
    });
    cursor = end + 1; // '\n' joiner
  }

  const charById = new Map<string, DiscoveredCharacter>();
  for (const ch of analysisResult.characters) {
    charById.set(ch.id, ch);
  }

  // Map attributed quotations to their start offset in the joined prefix text
  const prefixText = prefixSections.join('\n');
  const extractedQuotes = extractQuotations(prefixText);
  const quoteStartById = new Map<string, number>();
  for (const q of extractedQuotes) {
    const start = q.spans[0]?.start;
    if (typeof start === 'number') {
      quoteStartById.set(q.id, start);
    }
  }

  const locateSectionIndex = (offset: number): number => {
    for (let i = 0; i < sectionBounds.length; i += 1) {
      const bound = sectionBounds[i]!;
      if (offset <= bound.end || i === sectionBounds.length - 1) {
        return i;
      }
    }
    return sectionBounds.length - 1;
  };

  // Group first appearances by section
  const firstAppearancesBySection: TimelineCharacterAppearance[][] = prefixSections.map(() => []);
  const orderedChars = [...analysisResult.characters].sort((a, b) => {
    if (a.firstAppearanceOffset !== b.firstAppearanceOffset) {
      return a.firstAppearanceOffset - b.firstAppearanceOffset;
    }
    return a.id.localeCompare(b.id);
  });

  for (const ch of orderedChars) {
    const secIdx = locateSectionIndex(ch.firstAppearanceOffset);
    const bound = sectionBounds[secIdx]!;
    const relOffset = Math.max(0, Math.min(ch.firstAppearanceOffset - bound.start, (prefixSections[secIdx] ?? '').length));
    firstAppearancesBySection[secIdx]!.push({
      characterId: ch.id,
      name: ch.mainName,
      passage: {
        sectionIndex: secIdx,
        characterOffset: relOffset,
        sectionTitle: bound.title,
      },
    });
  }

  // Group attributed speaker counts by section
  interface SpeakerAcc {
    readonly characterId: string;
    readonly name: string;
    count: number;
    firstQuoteOffset: number;
  }
  const speakerAccBySection: Array<Map<string, SpeakerAcc>> = prefixSections.map(() => new Map());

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
    const secIdx = locateSectionIndex(quoteOffset);
    const bound = sectionBounds[secIdx]!;
    const relOffset = Math.max(0, Math.min(quoteOffset - bound.start, (prefixSections[secIdx] ?? '').length));
    const secMap = speakerAccBySection[secIdx]!;
    const existing = secMap.get(ch.id);
    if (existing) {
      existing.count += 1;
      if (relOffset < existing.firstQuoteOffset) {
        existing.firstQuoteOffset = relOffset;
      }
    } else {
      secMap.set(ch.id, {
        characterId: ch.id,
        name: ch.mainName,
        count: 1,
        firstQuoteOffset: relOffset,
      });
    }
  }

  const chapters: TimelineChapter[] = [];
  for (let secIdx = 0; secIdx < prefixSections.length; secIdx += 1) {
    const bound = sectionBounds[secIdx]!;
    const sectionText = prefixSections[secIdx] ?? '';

    const speakers: TimelineSpeaker[] = Array.from(speakerAccBySection[secIdx]!.values())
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
          sectionIndex: secIdx,
          characterOffset: s.firstQuoteOffset,
          sectionTitle: bound.title,
        },
      }));

    // Strictly causal character subset for scoring events in this chapter:
    // only characters who have appeared on or before the end of this chapter.
    const causalChars = orderedChars.filter((c) => c.firstAppearanceOffset <= bound.end);
    const events = selectChapterEvents(sectionText, secIdx, bound.title, causalChars);

    chapters.push({
      sectionIndex: secIdx,
      sectionTitle: bound.title,
      firstAppearances: firstAppearancesBySection[secIdx]!,
      mainSpeakers: speakers,
      events,
    });
  }

  return { chapters };
}
