// Pure, erasable TypeScript module for heuristic front- and back-matter detection.
// Node 22 native type-stripping compatible (no enums, namespaces, or parameter properties).
// Detects unmarked front and back matter (Project Gutenberg headers/licences/markers,
// title pages, publisher imprints, contents & illustration lists, transcriber/editor notes,
// and prefaces/introductions signed by someone other than the author) and masks excluded
// ranges with spaces (preserving '\n') so every story character offset stays identical.
import type { TextSpan } from './types.ts';

export type MatterCategory =
  | 'gutenberg-header'
  | 'gutenberg-licence'
  | 'title-page'
  | 'publisher-imprint'
  | 'contents'
  | 'illustrations'
  | 'caption-credit'
  | 'transcriber-note'
  | 'editor-note'
  | 'non-author-preface'
  | 'epub-marked';

export interface ExcludedMatterSpan {
  readonly start: number;
  readonly end: number;
  readonly category: MatterCategory;
}

export interface DetectMatterOptions {
  /** Known book author names from EPUB metadata (used to distinguish author vs non-author prefaces). */
  readonly authors?: readonly string[] | undefined;
  /** Known book title from EPUB metadata (optional hint for title-page detection). */
  readonly bookTitle?: string | undefined;
  /** Explicit non-story ranges marked by EPUB semantics (e.g. `epub:type`). */
  readonly excludedRanges?: readonly TextSpan[] | undefined;
}

export interface MaskNonStoryMatterResult {
  /** Text with excluded front/back matter replaced by spaces (newlines preserved; exact same length). */
  readonly maskedText: string;
  /** Merged, sorted excluded spans in `text`. */
  readonly excludedSpans: readonly ExcludedMatterSpan[];
  /** Inferred author names (provided authors plus any `By <Author>` discovered on title page). */
  readonly inferredAuthors: readonly string[];
}

interface LineInfo {
  readonly text: string;
  readonly trimmed: string;
  readonly start: number;
  readonly end: number;
}

// --- Explicit Project Gutenberg markers ---
const PG_START_MARKER_RE =
  /^\*{2,}\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK\b.*$/i;
const PG_END_MARKER_RE =
  /^(?:\*{2,}\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK\b.*|End of (?:the )?Project Gutenberg(?:'s)?\b.*)$/i;
const PG_LICENCE_HEADING_RE =
  /^(?:START:\s*FULL LICENSE|THE FULL PROJECT GUTENBERG LICENSE|PROJECT GUTENBERG(?:\u2122|TM)?\s+LICENSE|Section\s+1\.\s+General Terms of Use and Redistributing Project Gutenberg)\b/i;

// --- Chapter / story start headings ---
export const STORY_CHAPTER_HEADING_RE =
  /^(?:(?:CHAPTER|CHAP\.?|CH\.?)\s+(?:[IVXLCDM]+|\d+|[A-Z][a-z]+(?:-[A-Z]?[a-z]+)?)\b(?:\s*[.:\u2014\u2013-]\s*[^\n]{0,100})?\.?|(?:PROLOGUE|EPILOGUE|INTERLUDE)\b(?:\s*[.:\u2014\u2013-]\s*[^\n]{0,100})?\.?|(?:BOOK|PART|VOLUME|LETTER|CANTO|ACT|SCENE)\s+(?:[IVXLCDM]+|\d+|[A-Z][a-z]+(?:-[A-Z]?[a-z]+)?)\b(?:\s*[.:\u2014\u2013-]\s*[^\n]{0,100})?\.?)$/i;

// --- Front/back matter section headings ---
const CONTENTS_HEADING_RE =
  /^(?:TABLE OF )?CONTENTS\.?$|^LIST OF CHAPTERS\.?$/i;
const ILLUSTRATIONS_HEADING_RE =
  /^(?:LIST OF )?(?:ILLUSTRATIONS|PLATES|FIGURES|ENGRAVINGS)\.?$/i;
const TRANSCRIBER_NOTE_HEADING_RE =
  /^(?:TRANSCRIBER(?:'|\u2019)?S\s+NOTES?|TRANSCRIBERS(?:'|\u2019)\s+NOTES?|NOTE\s+BY\s+THE\s+TRANSCRIBER)\s*[:.]?$/i;
const EDITOR_NOTE_HEADING_RE =
  /^(?:EDITOR(?:'|\u2019)?S\s+NOTES?|EDITORIAL\s+NOTES?|PUBLISHER(?:'|\u2019)?S\s+NOTES?|TEXTUAL\s+NOTES?|BIBLIOGRAPHICAL\s+NOTES?|NOTE\s+ON\s+THE\s+TEXT|TRANSLATOR(?:'|\u2019)?S\s+NOTES?)\s*[:.]?$/i;
const PREFACE_HEADING_RE =
  /^(?:(?:THE|CRITICAL|EDITOR(?:'|\u2019)?S|TRANSLATOR(?:'|\u2019)?S|BIOGRAPHICAL|HISTORICAL|GENERAL|PUBLISHER(?:'|\u2019)?S|AUTHOR(?:'|\u2019)?S)\s+)?(?:PREFACE|INTRODUCTION|FOREWORD|INTRODUCTORY\s+NOTE)(?:\s+BY\s+.{2,80})?\.?$/i;
const EXPLICIT_NON_AUTHOR_PREFACE_HEADING_RE =
  /^(?:(?:CRITICAL|EDITOR(?:'|\u2019)?S|TRANSLATOR(?:'|\u2019)?S|BIOGRAPHICAL|PUBLISHER(?:'|\u2019)?S)\s+(?:PREFACE|INTRODUCTION|FOREWORD|INTRODUCTORY\s+NOTE)|(?:PREFACE|INTRODUCTION|FOREWORD)\s+BY\s+(.{2,80}))\.?$/i;
const AUTHOR_PREFACE_HEADING_RE =
  /^AUTHOR(?:'|\u2019)?S\s+(?:PREFACE|INTRODUCTION|FOREWORD)\.?$/i;
const BACK_MATTER_HEADING_RE =
  /^(?:COLOPHON|INDEX|BIBLIOGRAPHY|ADVERTISEMENTS?|PUBLISHER(?:'|\u2019)?S\s+CATALOGUE|LIST\s+OF\s+BOOKS)\.?$/i;
const END_OF_STORY_MARKER_RE = /^(?:THE\s+END|FINIS)\.?$/i;

// --- Inline boilerplate & imprint cues ---
const PG_HEADER_LINE_RE =
  /^(?:The Project Gutenberg eBook of\b|This ebook is for the use of anyone anywhere\b|Project Gutenberg(?:'s)?\b|Produced by\b|Updated editions will replace the previous one\b|Title:\s|Author:\s|Release date:\s|Most recently updated:\s|Language:\s|Credits:\s)/i;
const TRANSCRIBER_INLINE_RE =
  /^\[?\s*(?:Transcriber(?:'|\u2019)?s\s+Note\s*:|Produced\s+by\s+[A-Z]|This\s+eBook\s+was\s+produced\s+by\b)/i;
const EDITOR_INLINE_RE =
  /^\[?\s*(?:Editor(?:'|\u2019)?s\s+Note\s*:|Editorial\s+Note\s*:|Publisher(?:'|\u2019)?s\s+Note\s*:|Translator(?:'|\u2019)?s\s+Note\s*:)/i;
const COPYRIGHT_CREDIT_LINE_RE =
  /^(?:[\[(]\s*)?(?:copyright(?:\s*,\s*|\s+)(?:\u00a9\s*)?(?:\d{4}\b|by\b|all\s+rights\s+reserved\b)|\u00a9\s*\d{4}\b|\(c\)\s*\d{4}\b|all\s+rights\s+reserved\b|entered\s+(?:according\s+to\s+act\s+of\s+congress|at\s+stationers['\u2019]?\s+hall)\b)[^\n]{0,180}$/i;
const PUBLISHER_OR_ILLUSTRATION_CREDIT_LINE_RE =
  /^(?:[\[(]\s*)?(?:(?:published|printed|illustrated|illustrations?|frontispiece|engraved|engraving|photographed|reproduced)\s+(?:by|for|at)\s+[A-Z][^\n]{1,120}|courtesy\s+of\s+[A-Z][^\n]{1,120}|(?:illustration|frontispiece|plate)\s*(?:[IVXLCDM\d]+)?\s*(?:[:.\-\u2014\u2013]\s*[^\n]{0,160})?[\])]\.?)$/i;
const INLINE_BRACKETED_CREDIT_RE =
  /\[\s*(?:copyright\b|\u00a9|\(c\)\s*\d{4}\b|(?:illustration|frontispiece|plate)(?:\s*[IVXLCDM\d]+)?(?:\s*[:.\-\u2014\u2013]|\s*\])|(?:published|printed|illustrated|illustrations?|engraved|drawn)\s+by\s+)[^\]]{0,200}\]|\(\s*(?:copyright\b|\u00a9)[^)]{0,160}\)/gi;
const BY_AUTHOR_LINE_RE = /^(?:by|written\s+by)\s+([A-Z][A-Za-z.'\u2019 -]{1,80}?)\.?$/i;
const STANDALONE_BY_LINE_RE = /^(?:by|written\s+by)$/i;
const AUTHOR_NAME_LINE_RE =
  /^(?:[A-Z][A-Za-z.'\u2019-]*)(?:\s+[A-Z][A-Za-z.'\u2019-]*){1,4}\.?$/;
const STANDALONE_ROMAN_CHAPTER_RE =
  /^(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII|XIII|XIV|XV|XVI|XVII|XVIII|XIX|XX|XXI|XXII|XXIII|XXIV|XXV|XXX|XL|L)\.?$/;
const TITLE_PAGE_CREDIT_RE =
  /\b(?:with\s+(?:a\s+)?(?:preface|introduction|foreword|notes?|illustrations?)\s+by|illustrated\s+by|illustrations\s+by|edited\s+by|translated\s+by|introduced\s+by|new\s+edition|first\s+published|first\s+edition|illustrated\s+edition)\b/i;
const IMPRINT_LINE_RE =
  /\b(?:published\s+by|printed\s+by|printed\s+in|printed\s+at|press\b|publishers?\b|publishing\b|copyright\b|\u00a9|all\s+rights\s+reserved|isbn\b|charing\s+cross|paternoster\s+row|tooks\s+court|chancery\s+lane|university\s+press|&\s*co\.?|and\s+co\.?|sons\b|ltd\.?|inc\.?)\b/i;
const CITY_OR_YEAR_LINE_RE =
  /^(?:(?:LONDON|NEW YORK|BOSTON|EDINBURGH|PARIS|OXFORD|CAMBRIDGE|PHILADELPHIA|CHICAGO|TORONTO|GLASGOW|DUBLIN)\b[,.:;\s\d-]*|\d{4}\.?|[MDCLXVI]{4,}\.?)$/i;
const SIGNATURE_NAME_RE =
  /^(?:[\u2014\u2013-]\s*)?(?:[A-Z][a-z.'\u2019-]+(?:\s+[A-Z][a-z.'\u2019-]+){1,3}|[A-Z]{2,}(?:\s+[A-Z]{2,}){1,3}|[A-Z]\.\s*[A-Z]\.(?:\s*[A-Z]\.)?)\.?$/;
const DIALOGUE_QUOTE_RE = /["\u201C\u201D]/;

function stripEmphasisWrapper(trimmed: string): string {
  if (trimmed.length >= 3) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '_' && last === '_') || (first === '*' && last === '*')) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

function matchByAuthorAtLine(
  nonEmptyLines: readonly LineInfo[],
  index: number,
): { readonly author: string; readonly consumedNext: boolean } | null {
  const current = stripEmphasisWrapper(nonEmptyLines[index]!.trimmed);
  const inlineMatch = BY_AUTHOR_LINE_RE.exec(current);
  if (inlineMatch && inlineMatch[1]) {
    return { author: inlineMatch[1].trim(), consumedNext: false };
  }
  if (STANDALONE_BY_LINE_RE.test(current) && index + 1 < nonEmptyLines.length) {
    const nextText = stripEmphasisWrapper(nonEmptyLines[index + 1]!.trimmed);
    if (nextText.length <= 80 && !DIALOGUE_QUOTE_RE.test(nextText) && AUTHOR_NAME_LINE_RE.test(nextText)) {
      return { author: nextText.replace(/\.$/, '').trim(), consumedNext: true };
    }
  }
  return null;
}

function isStandaloneRomanChapterAt(
  lines: readonly LineInfo[],
  index: number,
  scanLineStart: number,
  scanLineEnd: number,
): boolean {
  const trimmed = lines[index]!.trimmed;
  if (!STANDALONE_ROMAN_CHAPTER_RE.test(trimmed)) {
    return false;
  }
  // Must be preceded by a blank line (or start of scan range)
  if (index > scanLineStart && lines[index - 1]!.trimmed.length > 0) {
    return false;
  }
  // Must be followed by a blank line (or a short non-dialogue subtitle then blank line)
  if (index + 1 >= scanLineEnd) {
    return false;
  }
  if (lines[index + 1]!.trimmed.length === 0) {
    return true;
  }
  const nextTrimmed = lines[index + 1]!.trimmed;
  if (
    nextTrimmed.length <= 80
    && !DIALOGUE_QUOTE_RE.test(nextTrimmed)
    && (index + 2 >= scanLineEnd || lines[index + 2]!.trimmed.length === 0)
  ) {
    return true;
  }
  return false;
}

function splitLinesWithOffsets(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text[i] === '\n') {
      const raw = text.slice(start, i);
      const lineText = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      lines.push({
        text: lineText,
        trimmed: lineText.trim(),
        start,
        end: i,
      });
      start = i + 1;
    }
  }
  return lines;
}

function normalizePersonTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);
}

function normalizeInitials(name: string): string {
  const parts = name
    .replace(/[^A-Za-z\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0);
  return parts.map((p) => p[0]!.toLowerCase()).join('');
}

function namesMatchAnyAuthor(candidate: string, authors: readonly string[]): boolean {
  if (authors.length === 0) {
    return false;
  }
  const candTokens = normalizePersonTokens(candidate);
  const candInitials = normalizeInitials(candidate);
  const isInitialsOnly = /^(?:[A-Za-z]\.\s*){2,4}$/.test(candidate.trim());

  for (const author of authors) {
    const authorTokens = normalizePersonTokens(author);
    if (authorTokens.length === 0) {
      continue;
    }
    if (isInitialsOnly) {
      if (candInitials.length >= 2 && candInitials === normalizeInitials(author)) {
        return true;
      }
      continue;
    }
    const authorSet = new Set(authorTokens);
    const surname = authorTokens[authorTokens.length - 1]!;
    if (candTokens.includes(surname)) {
      // Require surname match plus either single-token or at least one other matching token / initial
      if (candTokens.length === 1 || candTokens.some((t) => t !== surname && authorSet.has(t))) {
        return true;
      }
    }
  }
  return false;
}

function isStoryChapterHeadingLine(trimmed: string): boolean {
  if (trimmed.length === 0 || trimmed.length > 120) {
    return false;
  }
  if (DIALOGUE_QUOTE_RE.test(trimmed)) {
    return false;
  }
  return STORY_CHAPTER_HEADING_RE.test(trimmed);
}

type SegmentHeadingKind =
  | 'none'
  | 'story-chapter'
  | 'contents'
  | 'illustrations'
  | 'transcriber-note'
  | 'editor-note'
  | 'preface'
  | 'back-matter'
  | 'pg-licence'
  | 'end-of-story';

function classifyHeadingLine(trimmed: string): SegmentHeadingKind {
  if (trimmed.length === 0) {
    return 'none';
  }
  if (PG_LICENCE_HEADING_RE.test(trimmed)) {
    return 'pg-licence';
  }
  if (trimmed.length > 120) {
    return 'none';
  }
  // Real section headings never begin with a lowercase letter (prevents wrapped
  // prose lines like "contents." or "illustrations." from splitting a chapter).
  if (/^[a-z]/.test(trimmed)) {
    return 'none';
  }
  if (END_OF_STORY_MARKER_RE.test(trimmed)) {
    return 'end-of-story';
  }
  if (CONTENTS_HEADING_RE.test(trimmed)) {
    return 'contents';
  }
  if (ILLUSTRATIONS_HEADING_RE.test(trimmed)) {
    return 'illustrations';
  }
  if (TRANSCRIBER_NOTE_HEADING_RE.test(trimmed)) {
    return 'transcriber-note';
  }
  if (EDITOR_NOTE_HEADING_RE.test(trimmed)) {
    return 'editor-note';
  }
  if (PREFACE_HEADING_RE.test(trimmed)) {
    return 'preface';
  }
  if (BACK_MATTER_HEADING_RE.test(trimmed)) {
    return 'back-matter';
  }
  if (isStoryChapterHeadingLine(trimmed)) {
    return 'story-chapter';
  }
  return 'none';
}

function isLikelyTitlePageOrImprintBlock(
  blockLines: readonly LineInfo[],
  authors: readonly string[],
  bookTitle?: string,
): 'title-page' | 'publisher-imprint' | null {
  const nonEmpty = blockLines.filter((l) => l.trimmed.length > 0);
  if (nonEmpty.length === 0) {
    return null;
  }

  // Never classify narrative prose or dialogue as a title page or imprint
  let narrativeProseLines = 0;
  let proseSentenceEnds = 0;
  let totalChars = 0;
  let hasDialogue = false;
  let hasByAuthor = false;
  let hasCredit = false;
  let hasImprint = false;
  let hasCityOrYear = false;
  let matchesTitleOrAuthor = false;

  const normBookTitle = (bookTitle ?? '').trim().toLowerCase();

  for (let i = 0; i < nonEmpty.length; i += 1) {
    const line = nonEmpty[i]!;
    const t = line.trimmed;
    totalChars += t.length;
    if (DIALOGUE_QUOTE_RE.test(t)) {
      hasDialogue = true;
    }
    // Count multi-sentence / long prose lines (> 120 chars with sentence punctuation)
    if (t.length > 120 && /[.!?]\s+[A-Z]/.test(t)) {
      narrativeProseLines += 1;
    }
    const byAuthorMatch = matchByAuthorAtLine(nonEmpty, i);
    const isByAuthor = byAuthorMatch !== null;
    const isCredit = TITLE_PAGE_CREDIT_RE.test(t);
    const isImprint = IMPRINT_LINE_RE.test(t);
    const isCityOrYear = CITY_OR_YEAR_LINE_RE.test(t);
    if (isByAuthor) {
      hasByAuthor = true;
      if (byAuthorMatch.consumedNext) {
        i += 1;
        totalChars += nonEmpty[i]!.trimmed.length;
        continue;
      }
    }
    if (isCredit) {
      hasCredit = true;
    }
    if (isImprint) {
      hasImprint = true;
    }
    if (isCityOrYear) {
      hasCityOrYear = true;
    }
    if (!isByAuthor && !isCredit && !isImprint && !isCityOrYear && /[a-z][.!?](?:\s|$)/.test(t)) {
      proseSentenceEnds += 1;
    }
    if (normBookTitle.length >= 3 && t.toLowerCase().includes(normBookTitle)) {
      matchesTitleOrAuthor = true;
    }
    if (authors.length > 0 && namesMatchAnyAuthor(t, authors)) {
      matchesTitleOrAuthor = true;
    }
  }

  if (hasDialogue || narrativeProseLines >= 2 || totalChars > 1200 || (!hasImprint && proseSentenceEnds >= 4)) {
    return null;
  }
  // Reject if a single long narrative paragraph (> 180 chars) without strong imprint/title cues
  const maxLineLen = Math.max(...nonEmpty.map((l) => l.trimmed.length));
  if (maxLineLen > 220 && !hasImprint && !hasCredit) {
    return null;
  }

  if (hasByAuthor || hasCredit || (matchesTitleOrAuthor && (hasImprint || hasCityOrYear))) {
    return 'title-page';
  }
  if (hasImprint) {
    return 'publisher-imprint';
  }
  return null;
}

function isLikelyPgHeaderBlock(blockLines: readonly LineInfo[]): boolean {
  const nonEmpty = blockLines.filter((l) => l.trimmed.length > 0);
  if (nonEmpty.length === 0 || nonEmpty.length > 40) {
    return false;
  }
  if (nonEmpty.some((l) => DIALOGUE_QUOTE_RE.test(l.trimmed))) {
    return false;
  }
  let pgCueCount = 0;
  for (const line of nonEmpty) {
    if (PG_HEADER_LINE_RE.test(line.trimmed)) {
      pgCueCount += 1;
    }
  }
  if (pgCueCount >= 2) {
    return true;
  }
  return nonEmpty.some((l) =>
    /^(?:The Project Gutenberg eBook of\b|This ebook is for the use of anyone anywhere\b)/i.test(
      l.trimmed,
    ),
  );
}

function isNonAuthorPrefaceBlock(
  headingLine: LineInfo,
  bodyLines: readonly LineInfo[],
  authors: readonly string[],
): boolean {
  const heading = headingLine.trimmed;
  if (AUTHOR_PREFACE_HEADING_RE.test(heading)) {
    return false;
  }

  const explicitMatch = EXPLICIT_NON_AUTHOR_PREFACE_HEADING_RE.exec(heading);
  if (explicitMatch) {
    const namedInHeading = explicitMatch[1]?.trim();
    if (namedInHeading) {
      return !namesMatchAnyAuthor(namedInHeading, authors);
    }
    return true;
  }

  // Check opening sub-heading line (e.g. "PREFACE.\nBy Herbert Bellamy")
  const nonEmptyBody = bodyLines.filter((l) => l.trimmed.length > 0);
  if (nonEmptyBody.length === 0) {
    return false;
  }
  const firstBody = nonEmptyBody[0]!.trimmed;
  const firstByMatch = BY_AUTHOR_LINE_RE.exec(firstBody);
  if (firstByMatch && firstByMatch[1]) {
    return !namesMatchAnyAuthor(firstByMatch[1].trim(), authors);
  }

  // Check closing signature lines (last 3 non-empty lines of the preface/introduction)
  const tailLines = nonEmptyBody.slice(-3);
  for (let i = tailLines.length - 1; i >= 0; i -= 1) {
    const candidate = tailLines[i]!.trimmed;
    if (candidate.length === 0 || candidate.length > 60) {
      continue;
    }
    if (DIALOGUE_QUOTE_RE.test(candidate)) {
      continue;
    }
    // Skip pure date/place lines (e.g. "July, 1894." or "London, 1894.") and keep checking above them
    if (/^(?:[A-Z][a-z]+,?\s+)?\d{4}\.?$/.test(candidate) || CITY_OR_YEAR_LINE_RE.test(candidate)) {
      continue;
    }
    if (SIGNATURE_NAME_RE.test(candidate)) {
      const cleaned = candidate.replace(/^[\u2014\u2013-]\s*/, '').replace(/\.$/, '').trim();
      if (cleaned.length >= 2) {
        return !namesMatchAnyAuthor(cleaned, authors);
      }
    }
    // Stop scanning upward if we hit a normal sentence
    if (candidate.length > 45 || /[.!?]\s+[A-Z]/.test(candidate)) {
      break;
    }
  }

  return false;
}

function mergeExcludedSpans(
  spans: readonly ExcludedMatterSpan[],
  textLength: number,
): ExcludedMatterSpan[] {
  const valid = spans
    .map((s) => ({
      start: Math.max(0, Math.min(textLength, Math.floor(s.start))),
      end: Math.max(0, Math.min(textLength, Math.floor(s.end))),
      category: s.category,
    }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));

  const merged: ExcludedMatterSpan[] = [];
  for (const span of valid) {
    const prev = merged[merged.length - 1];
    if (prev && span.start <= prev.end) {
      if (span.end > prev.end) {
        merged[merged.length - 1] = {
          start: prev.start,
          end: span.end,
          category: prev.category,
        };
      }
    } else {
      merged.push(span);
    }
  }
  return merged;
}

/**
 * Heuristically detects unmarked front and back matter spans in plain text
 * (plus any explicit `epub:type` excluded ranges passed in `options.excludedRanges`).
 *
 * Strictly causal / left-to-right: once a story chapter heading is reached,
 * earlier story chapters are never retroactively excluded by later text, and
 * back-matter markers only exclude from their own start offset onward.
 */
export function detectNonStoryMatter(
  text: string,
  options?: DetectMatterOptions,
): { readonly excludedSpans: readonly ExcludedMatterSpan[]; readonly inferredAuthors: readonly string[] } {
  if (text.length === 0) {
    return { excludedSpans: [], inferredAuthors: options?.authors ?? [] };
  }

  const lines = splitLinesWithOffsets(text);
  const spans: ExcludedMatterSpan[] = [];
  const inferredAuthors: string[] = [...(options?.authors ?? [])];

  if (options?.excludedRanges) {
    for (const range of options.excludedRanges) {
      if (range.end > range.start) {
        spans.push({ start: range.start, end: range.end, category: 'epub-marked' });
      }
    }
  }

  // 1. Check for explicit Project Gutenberg START / END markers
  let scanLineStart = 0;
  let scanLineEnd = lines.length;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trimmed;
    if (PG_START_MARKER_RE.test(trimmed)) {
      spans.push({ start: 0, end: lines[i]!.end, category: 'gutenberg-header' });
      scanLineStart = i + 1;
      break;
    }
    // Only search for START marker in the early portion of the text (first 120 lines)
    if (i >= 120) {
      break;
    }
  }

  for (let i = scanLineStart; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trimmed;
    if (PG_END_MARKER_RE.test(trimmed)) {
      spans.push({ start: lines[i]!.start, end: text.length, category: 'gutenberg-licence' });
      scanLineEnd = i;
      break;
    }
  }

  // 2. Partition remaining lines [scanLineStart, scanLineEnd) into structural segments
  interface StructuralSegment {
    readonly headingKind: SegmentHeadingKind;
    readonly startLine: number;
    readonly endLine: number; // exclusive
  }

  const segments: StructuralSegment[] = [];
  let segStart = scanLineStart;
  let segKind: SegmentHeadingKind = 'none';

  for (let i = scanLineStart; i < scanLineEnd; i += 1) {
    const trimmed = lines[i]!.trimmed;
    let lineKind = classifyHeadingLine(trimmed);
    if (lineKind === 'none' && isStandaloneRomanChapterAt(lines, i, scanLineStart, scanLineEnd)) {
      lineKind = 'story-chapter';
    }
    if (lineKind !== 'none') {
      // Inside a Table of Contents block, do not break out on TOC chapter listings
      // (lines with trailing page numbers or consecutive chapter headings with no prose).
      if (segKind === 'contents' && lineKind === 'story-chapter') {
        const hasPageNumber = /(?:\.{2,}|\s{2,}|\t)\s*(?:\d+|[ivxlcdm]+)\s*$/i.test(trimmed)
          || /\s+\d+\s*$/.test(trimmed);
        if (hasPageNumber) {
          continue;
        }
        // Check if the next non-empty line is also a heading (consecutive TOC entries)
        let nextNonEmptyIdx = i + 1;
        while (nextNonEmptyIdx < scanLineEnd && lines[nextNonEmptyIdx]!.trimmed.length === 0) {
          nextNonEmptyIdx += 1;
        }
        if (nextNonEmptyIdx < scanLineEnd) {
          const nextKind = classifyHeadingLine(lines[nextNonEmptyIdx]!.trimmed);
          if (nextKind !== 'none') {
            continue;
          }
        }
      }
      if (i > segStart) {
        segments.push({ headingKind: segKind, startLine: segStart, endLine: i });
      }
      segStart = i;
      segKind = lineKind;
    }
  }
  if (segStart < scanLineEnd) {
    segments.push({ headingKind: segKind, startLine: segStart, endLine: scanLineEnd });
  }

  // 3. Also detect standalone inline Transcriber's / Editor's note lines and
  //    copyright / publisher / illustration credit lines anywhere in the scan range
  for (let i = scanLineStart; i < scanLineEnd; i += 1) {
    const line = lines[i]!;
    if (line.trimmed.length === 0) {
      continue;
    }
    if (TRANSCRIBER_INLINE_RE.test(line.trimmed)) {
      spans.push({ start: line.start, end: line.end, category: 'transcriber-note' });
      continue;
    }
    if (EDITOR_INLINE_RE.test(line.trimmed)) {
      spans.push({ start: line.start, end: line.end, category: 'editor-note' });
      continue;
    }
    const isBracketedLine =
      (line.trimmed.startsWith('[') && line.trimmed.endsWith(']')) ||
      (line.trimmed.startsWith('(') && line.trimmed.endsWith(')'));
    const hasDialogueQuote = DIALOGUE_QUOTE_RE.test(line.trimmed);
    if (
      line.trimmed.length <= 200 &&
      (isBracketedLine || !hasDialogueQuote) &&
      (COPYRIGHT_CREDIT_LINE_RE.test(line.trimmed) ||
        PUBLISHER_OR_ILLUSTRATION_CREDIT_LINE_RE.test(line.trimmed))
    ) {
      spans.push({ start: line.start, end: line.end, category: 'caption-credit' });
      continue;
    }

    // Mask inline bracketed/parenthesized copyright or illustration credit spans
    // (e.g. "[Copyright 1894 by ...]" or "[Illustration: ...]") without masking prose
    if (line.text.includes('[') || line.text.includes('(')) {
      INLINE_BRACKETED_CREDIT_RE.lastIndex = 0;
      let match: RegExpExecArray | null = INLINE_BRACKETED_CREDIT_RE.exec(line.text);
      while (match !== null) {
        spans.push({
          start: line.start + match.index,
          end: line.start + match.index + match[0].length,
          category: 'caption-credit',
        });
        match = INLINE_BRACKETED_CREDIT_RE.exec(line.text);
      }
    }
  }

  // 4. Classify each segment strictly left-to-right
  let seenStoryChapter = false;
  let seenEndOfStory = false;

  for (const seg of segments) {
    const segLines = lines.slice(seg.startLine, seg.endLine);
    const segStartOffset = lines[seg.startLine]!.start;
    const segEndOffset = lines[seg.endLine - 1]!.end;

    // Collect inferred author from `By <Author>` lines before story begins
    if (!seenStoryChapter) {
      const nonEmptySeg = segLines.filter((l) => l.trimmed.length > 0);
      for (let i = 0; i < nonEmptySeg.length; i += 1) {
        const byMatch = matchByAuthorAtLine(nonEmptySeg, i);
        if (byMatch) {
          const candidate = byMatch.author;
          if (candidate.length >= 2 && !inferredAuthors.includes(candidate)) {
            inferredAuthors.push(candidate);
          }
          if (byMatch.consumedNext) {
            i += 1;
          }
        }
      }
    }

    if (seg.headingKind === 'pg-licence') {
      spans.push({ start: segStartOffset, end: text.length, category: 'gutenberg-licence' });
      break;
    }

    if (seg.headingKind === 'end-of-story') {
      seenEndOfStory = true;
      // Only mask trailing imprint/colophon after THE END, not the story before it
      const afterEndLines = segLines.slice(1);
      const imprintKind = isLikelyTitlePageOrImprintBlock(
        afterEndLines,
        inferredAuthors,
        options?.bookTitle,
      );
      if (imprintKind !== null) {
        spans.push({ start: segStartOffset, end: segEndOffset, category: 'publisher-imprint' });
      }
      continue;
    }

    if (seg.headingKind === 'contents') {
      if (!seenStoryChapter || seenEndOfStory) {
        spans.push({ start: segStartOffset, end: segEndOffset, category: 'contents' });
      }
      continue;
    }

    if (seg.headingKind === 'illustrations') {
      if (!seenStoryChapter || seenEndOfStory) {
        spans.push({ start: segStartOffset, end: segEndOffset, category: 'illustrations' });
      }
      continue;
    }

    if (seg.headingKind === 'transcriber-note') {
      spans.push({ start: segStartOffset, end: segEndOffset, category: 'transcriber-note' });
      continue;
    }

    if (seg.headingKind === 'editor-note') {
      spans.push({ start: segStartOffset, end: segEndOffset, category: 'editor-note' });
      continue;
    }

    if (seg.headingKind === 'back-matter') {
      spans.push({ start: segStartOffset, end: segEndOffset, category: 'publisher-imprint' });
      continue;
    }

    if (seg.headingKind === 'preface') {
      if (!seenStoryChapter || seenEndOfStory) {
        const headingLine = segLines[0]!;
        const bodyLines = segLines.slice(1);
        if (isNonAuthorPrefaceBlock(headingLine, bodyLines, inferredAuthors)) {
          spans.push({ start: segStartOffset, end: segEndOffset, category: 'non-author-preface' });
        }
      }
      continue;
    }

    if (seg.headingKind === 'story-chapter') {
      seenStoryChapter = true;
      continue;
    }

    // seg.headingKind === 'none': check leading/inline boilerplate, title page, or imprint
    if (!seenStoryChapter || seenEndOfStory) {
      if (isLikelyPgHeaderBlock(segLines)) {
        spans.push({ start: segStartOffset, end: segEndOffset, category: 'gutenberg-header' });
        continue;
      }

      const firstNonEmpty = segLines.find((l) => l.trimmed.length > 0);
      if (firstNonEmpty && TRANSCRIBER_INLINE_RE.test(firstNonEmpty.trimmed)) {
        spans.push({ start: segStartOffset, end: segEndOffset, category: 'transcriber-note' });
        continue;
      }
      if (firstNonEmpty && EDITOR_INLINE_RE.test(firstNonEmpty.trimmed)) {
        spans.push({ start: segStartOffset, end: segEndOffset, category: 'editor-note' });
        continue;
      }

      const titleOrImprint = isLikelyTitlePageOrImprintBlock(
        segLines,
        inferredAuthors,
        options?.bookTitle,
      );
      if (titleOrImprint !== null) {
        spans.push({ start: segStartOffset, end: segEndOffset, category: titleOrImprint });
        continue;
      }
    }
  }

  return {
    excludedSpans: mergeExcludedSpans(spans, text.length),
    inferredAuthors,
  };
}

/**
 * Masks all excluded front- and back-matter spans in `text` with spaces while
 * preserving every `'\n'` character so `maskedText.length === text.length` and
 * all story character offsets remain 100% aligned with the original book text.
 */
export function maskNonStoryMatter(
  text: string,
  options?: DetectMatterOptions,
): MaskNonStoryMatterResult {
  const { excludedSpans, inferredAuthors } = detectNonStoryMatter(text, options);
  if (excludedSpans.length === 0) {
    return {
      maskedText: text,
      excludedSpans,
      inferredAuthors,
    };
  }

  const chunks: string[] = [];
  let cursor = 0;
  for (const span of excludedSpans) {
    if (span.start > cursor) {
      chunks.push(text.slice(cursor, span.start));
    }
    const excludedSlice = text.slice(span.start, span.end);
    chunks.push(excludedSlice.replace(/[^\n]/g, ' '));
    cursor = span.end;
  }
  if (cursor < text.length) {
    chunks.push(text.slice(cursor));
  }

  return {
    maskedText: chunks.join(''),
    excludedSpans,
    inferredAuthors,
  };
}
