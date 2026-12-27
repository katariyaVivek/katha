// Pure, erasable TypeScript module for splitting spine sections by in-file chapter headings.
// Node 22 native type-stripping compatible (no enums, namespaces, or parameter properties).
// Enables books that pack multiple chapters into one spine file (such as Project Gutenberg
// EPUBs) to report the active chapter heading for appearances, relations, family links,
// and timeline entries while preserving exact spine section indices and character offsets.
import { maskNonStoryMatter, STORY_CHAPTER_HEADING_RE, type DetectMatterOptions } from './matter.ts';

export interface ChapterSectionInfo {
  readonly index: number;
  readonly title?: string | undefined;
}

export interface ChapterHeadingMatch {
  /** Cleaned heading label (e.g. `CHAPTER I.`, `Chapter 1: At the Harbor`). */
  readonly title: string;
  /** 0-based character offset of the heading line start inside the input text. */
  readonly offset: number;
  /** 0-based character offset of the heading line end inside the input text. */
  readonly endOffset: number;
}

export interface ChapterSpan {
  /** Real spine section index in the book (for exact `goToCharacterOffset` navigation). */
  readonly sectionIndex: number;
  /** Cleaned chapter title (in-file heading when present, otherwise spine section title). */
  readonly title: string;
  /** Start offset inside `prefixSections[sectionIndex]`. */
  readonly sectionStartOffset: number;
  /** End offset (exclusive) inside `prefixSections[sectionIndex]`. */
  readonly sectionEndOffset: number;
  /** Start offset inside the `\n`-joined `prefix.text`. */
  readonly prefixStartOffset: number;
  /** End offset (exclusive) inside the `\n`-joined `prefix.text`. */
  readonly prefixEndOffset: number;
  /** Masked story text for this chapter span (same length as raw slice). */
  readonly maskedText: string;
  /** True when the span contains non-whitespace story text after masking front/back matter. */
  readonly hasStoryText: boolean;
}

export const MAX_CHAPTER_TITLE_LENGTH = 256;

const DIALOGUE_QUOTE_RE = /["\u201C\u201D]/;

function clampChapterTitle(value: string, maxLength: number = MAX_CHAPTER_TITLE_LENGTH): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  let end = maxLength;
  const lastCodeUnit = collapsed.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return collapsed.slice(0, end).trimEnd();
}

function resolveFallbackSectionTitle(
  sectionInfos: readonly ChapterSectionInfo[],
  sectionIndex: number,
): string {
  const raw = sectionInfos[sectionIndex]?.title;
  if (typeof raw === 'string') {
    const clamped = clampChapterTitle(raw);
    if (clamped.length > 0) {
      return clamped;
    }
  }
  return `Section ${sectionIndex + 1}`;
}

/**
 * Finds standalone in-file chapter headings inside `text` (expected to already have
 * front/back matter masked if tables of contents may be present).
 */
export function findChapterHeadings(text: string): ChapterHeadingMatch[] {
  if (text.length === 0) {
    return [];
  }

  const matches: ChapterHeadingMatch[] = [];
  let lineStart = 0;

  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text[i] === '\n') {
      const rawLine = text.slice(lineStart, i);
      const cleanLine = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      const trimmed = cleanLine.trim();

      if (
        trimmed.length > 0 &&
        trimmed.length <= 120 &&
        !DIALOGUE_QUOTE_RE.test(trimmed) &&
        STORY_CHAPTER_HEADING_RE.test(trimmed)
      ) {
        const leadingSpaces = cleanLine.length - cleanLine.trimStart().length;
        matches.push({
          title: clampChapterTitle(trimmed),
          offset: lineStart + leadingSpaces,
          endOffset: i,
        });
      }

      lineStart = i + 1;
    }
  }

  return matches;
}

/**
 * Splits `prefixSections` into chapter spans by detecting in-file chapter headings
 * after masking front and back matter.
 *
 * - Spine sections with multiple chapter headings produce one `ChapterSpan` per heading.
 * - Spine sections with a single chapter heading adopt that heading's title for text from
 *   the heading onward.
 * - Spine sections with no chapter headings retain their `sectionInfos[i].title` fallback.
 * - Every span preserves exact spine `sectionIndex` and section/prefix character offsets.
 */
export function splitPrefixIntoChapters(
  prefixSections: readonly string[],
  sectionInfos: readonly ChapterSectionInfo[],
  matterOptions?: DetectMatterOptions,
): ChapterSpan[] {
  if (prefixSections.length === 0) {
    return [];
  }

  const joined = prefixSections.join('\n');
  const { maskedText: maskedJoined } = maskNonStoryMatter(joined, matterOptions);

  const spans: ChapterSpan[] = [];
  let prefixCursor = 0;

  for (let sectionIndex = 0; sectionIndex < prefixSections.length; sectionIndex += 1) {
    const rawSection = prefixSections[sectionIndex] ?? '';
    const sectionPrefixStart = prefixCursor;
    const sectionPrefixEnd = sectionPrefixStart + rawSection.length;
    const maskedSection = maskedJoined.slice(sectionPrefixStart, sectionPrefixEnd);
    const fallbackTitle = resolveFallbackSectionTitle(sectionInfos, sectionIndex);

    const headings = findChapterHeadings(maskedSection);

    if (headings.length === 0) {
      spans.push({
        sectionIndex,
        title: fallbackTitle,
        sectionStartOffset: 0,
        sectionEndOffset: rawSection.length,
        prefixStartOffset: sectionPrefixStart,
        prefixEndOffset: sectionPrefixEnd,
        maskedText: maskedSection,
        hasStoryText: maskedSection.trim().length > 0,
      });
    } else {
      const firstHeading = headings[0]!;
      if (firstHeading.offset > 0) {
        const preambleMasked = maskedSection.slice(0, firstHeading.offset);
        if (preambleMasked.trim().length > 0) {
          spans.push({
            sectionIndex,
            title: fallbackTitle,
            sectionStartOffset: 0,
            sectionEndOffset: firstHeading.offset,
            prefixStartOffset: sectionPrefixStart,
            prefixEndOffset: sectionPrefixStart + firstHeading.offset,
            maskedText: preambleMasked,
            hasStoryText: true,
          });
        }
      }

      for (let h = 0; h < headings.length; h += 1) {
        const heading = headings[h]!;
        const startOffset = heading.offset;
        const endOffset = h + 1 < headings.length ? headings[h + 1]!.offset : rawSection.length;
        const chapterMasked = maskedSection.slice(startOffset, endOffset);
        spans.push({
          sectionIndex,
          title: heading.title,
          sectionStartOffset: startOffset,
          sectionEndOffset: endOffset,
          prefixStartOffset: sectionPrefixStart + startOffset,
          prefixEndOffset: sectionPrefixStart + endOffset,
          maskedText: chapterMasked,
          hasStoryText: chapterMasked.trim().length > 0,
        });
      }
    }

    prefixCursor = sectionPrefixEnd + 1; // '\n' joiner
  }

  return spans;
}
