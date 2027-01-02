import type { BookPosition, BookSentence } from './contract';
import { normalizeReadingPositionCfi } from '../storage/library-db';
import { getTagNameLower, isNonContentElement } from './non-content-tags';
import { fromRange, joinIndir } from './vendor/foliate-js/epubcfi.js';

const NODE_TYPE_ELEMENT = 1;
const NODE_TYPE_TEXT = 3;

const BLOCK_TAG_NAMES = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

export interface SentenceAnchor {
  readonly range: Range;
  readonly node: Text;
  readonly offset: number;
}

function isBlockElement(node: Node): boolean {
  return node.nodeType === NODE_TYPE_ELEMENT && BLOCK_TAG_NAMES.has(getTagNameLower(node));
}

function isSkippedElement(node: Node): boolean {
  return isNonContentElement(node);
}

function collectTextNodes(root: Node, stopAtNestedBlocks: boolean): Text[] {
  const result: Text[] = [];
  const visit = (node: Node, isRoot: boolean): void => {
    if (node.nodeType === NODE_TYPE_TEXT) {
      result.push(node as Text);
      return;
    }
    if (node.nodeType !== NODE_TYPE_ELEMENT) {
      return;
    }
    if (isSkippedElement(node)) {
      return;
    }
    if (!isRoot && stopAtNestedBlocks && isBlockElement(node)) {
      return;
    }
    const children = node.childNodes;
    if (!children) return;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child) {
        visit(child, false);
      }
    }
  };
  visit(root, true);
  return result;
}

function findNextNonWhitespaceTextNode(doc: Document, startNode: Node): Text | null {
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;
  const allText = collectTextNodes(root, false);
  const startIndex = allText.indexOf(startNode as Text);
  if (startIndex !== -1) {
    for (let i = startIndex + 1; i < allText.length; i += 1) {
      const candidate = allText[i]!;
      if ((candidate.nodeValue ?? '').trim().length > 0) {
        return candidate;
      }
    }
    return null;
  }
  return allText.find((n) => (n.nodeValue ?? '').trim().length > 0) ?? null;
}

function resolveStartTextPoint(
  range: Range,
): { doc: Document; node: Text; offset: number } | null {
  const startContainer = range.startContainer;
  if (!startContainer) return null;
  const doc = startContainer.ownerDocument;
  if (!doc) return null;

  if (startContainer.nodeType === NODE_TYPE_TEXT) {
    const textNode = startContainer as Text;
    const raw = textNode.nodeValue ?? '';
    const clamped = Math.max(0, Math.min(range.startOffset, raw.length));
    // If remaining text from clamped offset is purely whitespace, advance to next text node
    if (raw.slice(clamped).trim().length === 0) {
      const next = findNextNonWhitespaceTextNode(doc, textNode);
      if (next) {
        const nextVal = next.nodeValue ?? '';
        const firstNonWs = nextVal.search(/\S/);
        return { doc, node: next, offset: firstNonWs === -1 ? 0 : firstNonWs };
      }
    }
    return { doc, node: textNode, offset: clamped };
  }

  if (startContainer.nodeType === NODE_TYPE_ELEMENT) {
    const children = startContainer.childNodes;
    const childIndex = Math.max(0, Math.min(range.startOffset, children?.length ?? 0));
    if (children) {
      for (let i = childIndex; i < children.length; i += 1) {
        const child = children[i];
        if (!child) continue;
        const nodes = collectTextNodes(child, false);
        const nonEmpty = nodes.find((n) => (n.nodeValue ?? '').trim().length > 0);
        if (nonEmpty) {
          const val = nonEmpty.nodeValue ?? '';
          const firstNonWs = val.search(/\S/);
          return { doc, node: nonEmpty, offset: firstNonWs === -1 ? 0 : firstNonWs };
        }
      }
    }
    const fallback = collectTextNodes(startContainer, false).find(
      (n) => (n.nodeValue ?? '').trim().length > 0,
    );
    if (fallback) {
      const val = fallback.nodeValue ?? '';
      const firstNonWs = val.search(/\S/);
      return { doc, node: fallback, offset: firstNonWs === -1 ? 0 : firstNonWs };
    }
  }

  return null;
}

function findContainingBlock(node: Node, doc: Document): Node {
  let current: Node | null = node.parentNode;
  while (current && current !== doc.documentElement) {
    if (isBlockElement(current)) {
      return current;
    }
    current = current.parentNode;
  }
  return doc.body ?? doc.documentElement ?? node;
}

function skipLeadingWhitespace(text: string, index: number, limit: number): number {
  let pos = index;
  while (pos < limit && /\s/.test(text[pos]!)) {
    pos += 1;
  }
  return pos;
}

interface RawSentenceSpan {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly text: string;
}

const SENTENCE_BOUNDARY_FALLBACK_PATTERN = /[.!?…]["'”’)\]]*\s+/g;

const MAX_SEGMENTER_CACHE_SIZE = 16;
const sentenceSegmenterCache = new Map<string, Intl.Segmenter>();

function getSentenceSegmenter(language?: string): Intl.Segmenter | null {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') {
    return null;
  }
  const key = normalizeLanguageTag(language) ?? 'en';
  const cached = sentenceSegmenterCache.get(key);
  if (cached) {
    return cached;
  }
  try {
    const segmenter = new Intl.Segmenter(key, { granularity: 'sentence' });
    if (sentenceSegmenterCache.size >= MAX_SEGMENTER_CACHE_SIZE) {
      const oldestKey = sentenceSegmenterCache.keys().next().value;
      if (oldestKey !== undefined) {
        sentenceSegmenterCache.delete(oldestKey);
      }
    }
    sentenceSegmenterCache.set(key, segmenter);
    return segmenter;
  } catch {
    return null;
  }
}

function normalizeLanguageTag(language?: string): string | undefined {
  if (typeof language !== 'string') {
    return undefined;
  }
  const trimmed = language.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function pushTrimmedSpan(
  result: RawSentenceSpan[],
  text: string,
  segStart: number,
  segEnd: number,
): void {
  const startOffset = skipLeadingWhitespace(text, segStart, segEnd);
  let endOffset = segEnd;
  while (endOffset > startOffset && /\s/.test(text[endOffset - 1]!)) {
    endOffset -= 1;
  }
  if (endOffset > startOffset) {
    result.push({
      startOffset,
      endOffset,
      text: text.slice(startOffset, endOffset),
    });
  }
}

function segmentSentencesFallback(text: string): RawSentenceSpan[] {
  const result: RawSentenceSpan[] = [];
  const pattern = new RegExp(SENTENCE_BOUNDARY_FALLBACK_PATTERN.source, 'g');
  let cursor = 0;
  let match: RegExpExecArray | null = pattern.exec(text);
  while (match !== null) {
    const segEnd = match.index + match[0].length;
    pushTrimmedSpan(result, text, cursor, segEnd);
    cursor = segEnd;
    match = pattern.exec(text);
  }
  if (cursor < text.length) {
    pushTrimmedSpan(result, text, cursor, text.length);
  }
  return result;
}

/**
 * Segments plain text into ordered, trimmed sentence spans using `Intl.Segmenter`
 * when available and falling back to the deterministic regex scanner otherwise.
 */
export function segmentTextIntoSentences(text: string, language?: string): RawSentenceSpan[] {
  if (text.trim().length === 0) {
    return [];
  }

  const normalizedLang = normalizeLanguageTag(language);
  const segmenter = getSentenceSegmenter(normalizedLang);
  if (segmenter) {
    const result: RawSentenceSpan[] = [];
    for (const seg of segmenter.segment(text)) {
      pushTrimmedSpan(result, text, seg.index, seg.index + seg.segment.length);
    }
    return result;
  }

  return segmentSentencesFallback(text);
}

export interface LanguageRun {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly language?: string;
}

/**
 * Extracts ordered sentences for a section starting from the sentence containing
 * `fromOffset`, matching the exact sentence boundary used by `findSentenceStartOffset`
 * and `buildSentencePosition`.
 */
export function extractSectionSentences(
  sectionIndex: number,
  text: string,
  fromOffset = 0,
  language?: string,
): BookSentence[] {
  const spans = segmentTextIntoSentences(text, language);
  if (spans.length === 0) {
    return [];
  }

  const normalizedLang = normalizeLanguageTag(language);
  const anchorStart = findSentenceStartOffset(text, fromOffset, normalizedLang);
  const startIndex = spans.findIndex((span) => span.endOffset > anchorStart);
  const ordered = startIndex === -1 ? spans.slice(-1) : spans.slice(startIndex);

  return ordered.map((span) => ({
    sectionIndex,
    startOffset: span.startOffset,
    endOffset: span.endOffset,
    text: span.text,
    ...(normalizedLang !== undefined ? { language: normalizedLang } : {}),
  }));
}

/**
 * Extracts ordered sentences while respecting element-level language runs (`lang` / `xml:lang`).
 * When all non-whitespace runs share the same language, delegates directly to `extractSectionSentences`.
 */
export function extractSectionSentencesWithLanguageRuns(
  sectionIndex: number,
  text: string,
  fromOffset = 0,
  defaultLanguage?: string,
  runs?: readonly LanguageRun[],
): BookSentence[] {
  if (!runs || runs.length <= 1) {
    return extractSectionSentences(sectionIndex, text, fromOffset, runs?.[0]?.language ?? defaultLanguage);
  }

  const normalizedDefault = normalizeLanguageTag(defaultLanguage);
  const distinctLanguages = new Set<string | undefined>();
  for (const run of runs) {
    if (text.slice(run.startOffset, run.endOffset).trim().length === 0) {
      continue;
    }
    distinctLanguages.add((normalizeLanguageTag(run.language) ?? normalizedDefault)?.toLowerCase());
  }
  if (distinctLanguages.size <= 1) {
    return extractSectionSentences(sectionIndex, text, fromOffset, defaultLanguage);
  }

  // Merge adjacent runs with the same effective language (attaching pure-whitespace runs to the current run)
  const merged: Array<{ startOffset: number; endOffset: number; language: string | undefined }> = [];
  for (const run of runs) {
    const start = Math.max(0, Math.min(run.startOffset, text.length));
    const end = Math.max(start, Math.min(run.endOffset, text.length));
    if (end <= start) {
      continue;
    }
    const isWhitespaceOnly = text.slice(start, end).trim().length === 0;
    const runLang = normalizeLanguageTag(run.language) ?? normalizedDefault;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.endOffset === start &&
      (isWhitespaceOnly || (prev.language?.toLowerCase() ?? '') === (runLang?.toLowerCase() ?? ''))
    ) {
      prev.endOffset = end;
    } else if (!isWhitespaceOnly) {
      merged.push({ startOffset: start, endOffset: end, language: runLang });
    }
  }

  const allSentences: BookSentence[] = [];
  for (const run of merged) {
    const slice = text.slice(run.startOffset, run.endOffset);
    const spans = segmentTextIntoSentences(slice, run.language);
    for (const span of spans) {
      allSentences.push({
        sectionIndex,
        startOffset: run.startOffset + span.startOffset,
        endOffset: run.startOffset + span.endOffset,
        text: span.text,
        ...(run.language !== undefined ? { language: run.language } : {}),
      });
    }
  }

  if (allSentences.length === 0) {
    return extractSectionSentences(sectionIndex, text, fromOffset, defaultLanguage);
  }

  const clampedFrom = Math.max(0, Math.min(fromOffset, text.length));
  const startIndex = allSentences.findIndex((sentence) => sentence.endOffset > clampedFrom);
  return startIndex === -1 ? allSentences.slice(-1) : allSentences.slice(startIndex);
}

function findSentenceStartFallback(text: string, targetOffset: number): number {
  // Scan backward for sentence-ending punctuation followed by optional closing quotes/brackets and whitespace
  const prefix = text.slice(0, targetOffset);
  const boundaryPattern = new RegExp(SENTENCE_BOUNDARY_FALLBACK_PATTERN.source, 'g');
  let lastBoundaryEnd = 0;
  let match: RegExpExecArray | null = boundaryPattern.exec(prefix);
  while (match !== null) {
    lastBoundaryEnd = match.index + match[0].length;
    match = boundaryPattern.exec(prefix);
  }
  return skipLeadingWhitespace(text, lastBoundaryEnd, text.length);
}

/**
 * Given a block of plain text and a character offset within it, returns the
 * character offset of the start of the sentence containing `offset`.
 *
 * If `offset` lands on whitespace between sentences, it advances to the next
 * non-whitespace character first so the reader anchors to the upcoming sentence.
 */
export function findSentenceStartOffset(
  text: string,
  offset: number,
  language?: string,
): number {
  if (text.length === 0) return 0;

  let target = Math.max(0, Math.min(offset, text.length));

  // If target is at or on whitespace, advance to the start of the next word/sentence
  if (target < text.length && /\s/.test(text[target]!)) {
    const nextNonWs = skipLeadingWhitespace(text, target, text.length);
    if (nextNonWs < text.length) {
      target = nextNonWs;
    } else {
      // Trailing whitespace at end of block: step back to last non-whitespace char
      let prev = target - 1;
      while (prev > 0 && /\s/.test(text[prev]!)) {
        prev -= 1;
      }
      target = Math.max(0, prev);
    }
  } else if (target === text.length && target > 0) {
    let prev = target - 1;
    while (prev > 0 && /\s/.test(text[prev]!)) {
      prev -= 1;
    }
    target = Math.max(0, prev);
  }

  const firstNonWs = skipLeadingWhitespace(text, 0, text.length);
  if (target <= firstNonWs) {
    return firstNonWs;
  }

  const segmenter = getSentenceSegmenter(language);
  if (segmenter) {
    let lastStart = 0;
    for (const seg of segmenter.segment(text)) {
      const segStart = seg.index;
      const segEnd = segStart + seg.segment.length;
      if (target >= segStart && target < segEnd) {
        return skipLeadingWhitespace(text, segStart, segEnd);
      }
      lastStart = segStart;
    }
    return skipLeadingWhitespace(text, lastStart, text.length);
  }

  return findSentenceStartFallback(text, target);
}

/**
 * Snaps the start of a visible DOM Range to the start of its containing sentence
 * and returns a collapsed Range at that sentence boundary.
 */
export function snapRangeToSentenceStart(
  range: Range,
  language?: string,
): SentenceAnchor | null {
  const startPoint = resolveStartTextPoint(range);
  if (!startPoint) return null;

  const { doc, node: startNode, offset: startOffset } = startPoint;
  const block = findContainingBlock(startNode, doc);

  // Collect text nodes in this block; if startNode is inside a nested block, fall back to all text nodes
  let blockTextNodes = collectTextNodes(block, true);
  if (!blockTextNodes.includes(startNode)) {
    blockTextNodes = collectTextNodes(block, false);
  }
  if (!blockTextNodes.includes(startNode)) {
    blockTextNodes = [startNode];
  }

  let flatOffset = 0;
  let blockText = '';
  let foundStart = false;
  for (const textNode of blockTextNodes) {
    const value = textNode.nodeValue ?? '';
    if (textNode === startNode) {
      flatOffset = blockText.length + Math.max(0, Math.min(startOffset, value.length));
      foundStart = true;
    }
    blockText += value;
  }

  if (!foundStart) {
    flatOffset = 0;
  }

  const sentenceFlatOffset = findSentenceStartOffset(blockText, flatOffset, language);

  // Map sentenceFlatOffset back to (Text, nodeOffset)
  let remaining = sentenceFlatOffset;
  let anchorNode: Text = startNode;
  let anchorOffset = startOffset;
  for (const textNode of blockTextNodes) {
    const len = (textNode.nodeValue ?? '').length;
    if (remaining < len || (remaining === len && textNode === blockTextNodes[blockTextNodes.length - 1])) {
      anchorNode = textNode;
      anchorOffset = Math.min(remaining, len);
      break;
    }
    remaining -= len;
  }

  if (typeof doc.createRange !== 'function') {
    return null;
  }

  const collapsed = doc.createRange();
  collapsed.setStart(anchorNode, anchorOffset);
  collapsed.collapse(true);
  return { range: collapsed, node: anchorNode, offset: anchorOffset };
}

function isDescendantOrSelf(ancestor: Node, target: Node): boolean {
  let current: Node | null = target;
  while (current) {
    if (current === ancestor) return true;
    current = current.parentNode;
  }
  return false;
}

function measureVisibleTextLength(root: Node): number {
  let length = 0;
  for (const textNode of collectAllTextNodesInOrder(root)) {
    length += (textNode.nodeValue ?? '').length;
  }
  return length;
}

function collectVisibleRawText(root: Node): string {
  if (!('childNodes' in root) || !root.childNodes) {
    return root.textContent ?? '';
  }
  let rawText = '';
  for (const textNode of collectAllTextNodesInOrder(root)) {
    rawText += textNode.nodeValue ?? '';
  }
  return rawText;
}

/**
 * Computes the character offset from the start of the active section's trimmed
 * plain text (matching `getSectionPlainText`) to `(anchorNode, anchorOffset)`.
 *
 * Guarantees a non-negative integer that never exceeds the current reading
 * position and never changes when text is appended after the anchor.
 */
export function computeSectionCharacterOffset(
  doc: Document,
  anchorNode: Node,
  anchorOffset: number,
): number {
  const root = doc.body ?? doc.documentElement;
  if (!root || isNonContentElement(root)) return 0;

  let rawOffset = 0;
  let leadingTrim = -1;
  let lastNonWsRawEnd = 0;
  let found = false;
  let hasNonWsAfterAnchor = false;
  let done = false;

  const consumeTextPrefix = (value: string, endExclusive: number): void => {
    const len = Math.max(0, Math.min(endExclusive, value.length));
    if (len === 0) return;
    if (leadingTrim === -1) {
      for (let i = 0; i < len; i += 1) {
        if (!/\s/.test(value[i]!)) {
          leadingTrim = rawOffset + i;
          break;
        }
      }
    }
    for (let i = len - 1; i >= 0; i -= 1) {
      if (!/\s/.test(value[i]!)) {
        lastNonWsRawEnd = rawOffset + i + 1;
        break;
      }
    }
    rawOffset += len;
  };

  const hasNonWsInSlice = (value: string, startInclusive: number): boolean => {
    for (let i = startInclusive; i < value.length; i += 1) {
      if (!/\s/.test(value[i]!)) {
        return true;
      }
    }
    return false;
  };

  const consumeSubtreeBeforeAnchor = (node: Node): void => {
    if (isNonContentElement(node)) return;
    if (node.nodeType === NODE_TYPE_TEXT) {
      const value = node.nodeValue ?? '';
      consumeTextPrefix(value, value.length);
      return;
    }
    const children = node.childNodes;
    if (!children) return;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child) {
        consumeSubtreeBeforeAnchor(child);
      }
    }
  };

  const checkDoneAfterAnchor = (): void => {
    if (leadingTrim === -1 || rawOffset <= leadingTrim || rawOffset <= lastNonWsRawEnd) {
      done = true;
    }
  };

  const walk = (node: Node): void => {
    if (done) return;
    if (isNonContentElement(node)) {
      if (!found && isDescendantOrSelf(node, anchorNode)) {
        found = true;
        checkDoneAfterAnchor();
      }
      return;
    }
    if (!found && node === anchorNode) {
      found = true;
      if (node.nodeType === NODE_TYPE_TEXT) {
        const value = node.nodeValue ?? '';
        const clamped = Math.max(0, Math.min(anchorOffset, value.length));
        consumeTextPrefix(value, clamped);
        checkDoneAfterAnchor();
        if (!done && hasNonWsInSlice(value, clamped)) {
          hasNonWsAfterAnchor = true;
          done = true;
        }
      } else if (node.nodeType === NODE_TYPE_ELEMENT) {
        const children = node.childNodes;
        const limit = Math.max(0, Math.min(anchorOffset, children?.length ?? 0));
        for (let i = 0; i < limit; i += 1) {
          const child = children[i];
          if (child) {
            consumeSubtreeBeforeAnchor(child);
          }
        }
        checkDoneAfterAnchor();
        if (!done && children) {
          for (let i = limit; i < children.length; i += 1) {
            const child = children[i];
            if (child) {
              walk(child);
              if (done) return;
            }
          }
        }
      } else {
        checkDoneAfterAnchor();
      }
      return;
    }
    if (node.nodeType === NODE_TYPE_TEXT) {
      const value = node.nodeValue ?? '';
      if (!found) {
        consumeTextPrefix(value, value.length);
      } else if (hasNonWsInSlice(value, 0)) {
        hasNonWsAfterAnchor = true;
        done = true;
      }
      return;
    }
    const children = node.childNodes;
    if (!children) return;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child) {
        walk(child);
        if (done) return;
      }
    }
  };

  walk(root);

  if (!found || leadingTrim === -1 || rawOffset <= leadingTrim) {
    return 0;
  }

  if (hasNonWsAfterAnchor || rawOffset <= lastNonWsRawEnd) {
    return rawOffset - leadingTrim;
  }

  return Math.max(0, lastNonWsRawEnd - leadingTrim);
}

/**
 * Builds a sentence-anchored `BookPosition` from a `relocate` event's section
 * index, section CFI, and visible DOM range.
 */
export function buildSentencePosition(
  sectionIndex: number,
  sectionCfi: string | undefined,
  visibleRange: Range | null | undefined,
  language?: string,
): BookPosition {
  const safeSectionCfi = normalizeReadingPositionCfi(sectionCfi);

  if (visibleRange) {
    try {
      const anchor = snapRangeToSentenceStart(visibleRange, language);
      if (anchor) {
        const doc = anchor.node.ownerDocument;
        const characterOffset = doc
          ? computeSectionCharacterOffset(doc, anchor.node, anchor.offset)
          : 0;
        let cfi: string | undefined;
        if (safeSectionCfi) {
          try {
            const rangeCfi = fromRange(anchor.range);
            if (rangeCfi) {
              cfi = normalizeReadingPositionCfi(joinIndir(safeSectionCfi, rangeCfi));
            }
          } catch {
            // Fall back to section-level CFI if range serialization fails
            cfi = safeSectionCfi;
          }
        }
        return {
          sectionIndex,
          characterOffset,
          ...(cfi !== undefined ? { cfi } : {}),
        };
      }
    } catch {
      // Fall back gracefully if visibleRange is detached or invalid
    }
  }

  return {
    sectionIndex,
    characterOffset: 0,
    ...(safeSectionCfi !== undefined ? { cfi: safeSectionCfi } : {}),
  };
}

export interface DocumentSentenceRange {
  readonly range: Range;
  readonly text: string;
  readonly characterOffset: number;
  readonly index: number;
  readonly total: number;
}

interface TextNodeCursor {
  index: number;
  flatOffset: number;
}

function mapFlatOffsetToTextNode(
  nodes: readonly Text[],
  flatOffset: number,
  isEnd: boolean,
  cursor?: TextNodeCursor,
): { readonly node: Text; readonly offset: number } | null {
  if (nodes.length === 0) {
    return null;
  }
  const target = Math.max(0, flatOffset);
  let i = 0;
  let currentFlatOffset = 0;
  if (cursor && cursor.index >= 0 && cursor.index < nodes.length && cursor.flatOffset <= target) {
    i = cursor.index;
    currentFlatOffset = cursor.flatOffset;
  }

  for (; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const len = (node.nodeValue ?? '').length;
    const remaining = target - currentFlatOffset;
    const within = isEnd ? remaining <= len : remaining < len;
    if (within || i === nodes.length - 1) {
      if (cursor) {
        cursor.index = i;
        cursor.flatOffset = currentFlatOffset;
      }
      return { node, offset: Math.min(remaining, len) };
    }
    currentFlatOffset += len;
  }
  return null;
}

/**
 * Collects ordered, non-empty sentence DOM Ranges across a chapter document by
 * grouping text nodes per containing block and segmenting each block via
 * `segmentTextIntoSentences`.
 */
export function collectDocumentSentenceRanges(
  doc: Document,
  language?: string,
): DocumentSentenceRange[] {
  const root = doc.body ?? doc.documentElement;
  if (!root || typeof doc.createRange !== 'function') {
    return [];
  }

  const allTextNodes = collectTextNodes(root, false);
  if (allTextNodes.length === 0) {
    return [];
  }

  // Single O(N) pass: record each text node's raw start offset and compute
  // leading/trailing trim bounds without allocating a full-chapter rawText string.
  const nodeStartOffsets = new Map<Text, number>();
  let rawLength = 0;
  let firstNonWsOffset = -1;
  let lastNonWsEndOffset = 0;

  for (const textNode of allTextNodes) {
    if (!nodeStartOffsets.has(textNode)) {
      nodeStartOffsets.set(textNode, rawLength);
    }
    const value = textNode.nodeValue ?? '';
    const len = value.length;
    if (len > 0) {
      if (firstNonWsOffset === -1) {
        const trimmedStartLen = value.trimStart().length;
        if (trimmedStartLen > 0) {
          firstNonWsOffset = rawLength + (len - trimmedStartLen);
        }
      }
      const trimmedEndLen = value.trimEnd().length;
      if (trimmedEndLen > 0) {
        lastNonWsEndOffset = rawLength + trimmedEndLen;
      }
      rawLength += len;
    }
  }

  if (firstNonWsOffset === -1) {
    return [];
  }

  const leadingTrim = firstNonWsOffset;
  const trimmedLength = Math.max(0, lastNonWsEndOffset - leadingTrim);

  const blockGroups: Text[][] = [];
  let currentBlock: Node | null = null;
  let currentGroup: Text[] = [];

  for (const textNode of allTextNodes) {
    const block = findContainingBlock(textNode, doc);
    if (block !== currentBlock) {
      if (currentGroup.length > 0) {
        blockGroups.push(currentGroup);
      }
      currentBlock = block;
      currentGroup = [textNode];
    } else {
      currentGroup.push(textNode);
    }
  }
  if (currentGroup.length > 0) {
    blockGroups.push(currentGroup);
  }

  const rawEntries: Array<{
    readonly range: Range;
    readonly text: string;
    readonly characterOffset: number;
  }> = [];

  for (const group of blockGroups) {
    let blockText = '';
    for (const node of group) {
      blockText += node.nodeValue ?? '';
    }
    if (blockText.trim().length === 0) {
      continue;
    }

    const spans = segmentTextIntoSentences(blockText, language);
    const cursor: TextNodeCursor = { index: 0, flatOffset: 0 };
    for (const span of spans) {
      const startPos = mapFlatOffsetToTextNode(group, span.startOffset, false, cursor);
      const endPos = mapFlatOffsetToTextNode(group, span.endOffset, true, cursor);
      if (!startPos || !endPos) {
        continue;
      }
      const range = doc.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
      const normalizedText = span.text.replace(/\s+/g, ' ').trim();
      if (normalizedText.length === 0) {
        continue;
      }
      const nodeRawStart = nodeStartOffsets.get(startPos.node) ?? 0;
      const clampedNodeOffset = Math.max(
        0,
        Math.min(startPos.offset, (startPos.node.nodeValue ?? '').length),
      );
      const characterOffset = Math.max(
        0,
        Math.min(nodeRawStart + clampedNodeOffset - leadingTrim, trimmedLength),
      );
      rawEntries.push({
        range,
        text: normalizedText,
        characterOffset,
      });
    }
  }

  const total = rawEntries.length;
  return rawEntries.map((entry, index) => ({
    ...entry,
    index,
    total,
  }));
}

/**
 * Serializes a DOM Range within a chapter document into a validated EPUB CFI range string.
 */
export function buildRangeCfi(sectionCfi: string | undefined, range: Range): string | undefined {
  const safeSectionCfi = normalizeReadingPositionCfi(sectionCfi);
  if (!safeSectionCfi) {
    return undefined;
  }
  try {
    const rangeCfi = fromRange(range);
    if (!rangeCfi) {
      return undefined;
    }
    return normalizeReadingPositionCfi(joinIndir(safeSectionCfi, rangeCfi));
  } catch {
    return undefined;
  }
}

function collectAllTextNodesInOrder(root: Node): Text[] {
  const nodes: Text[] = [];
  const visit = (node: Node): void => {
    if (node.nodeType === NODE_TYPE_TEXT) {
      nodes.push(node as Text);
      return;
    }
    if (isNonContentElement(node)) {
      return;
    }
    const children = node.childNodes;
    if (!children) return;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child) {
        visit(child);
      }
    }
  };
  visit(root);
  return nodes;
}

function createRangeFromRawOffsets(
  doc: Document,
  textNodes: readonly Text[],
  rawStart: number,
  rawEnd: number,
): Range | null {
  if (rawEnd <= rawStart || typeof doc.createRange !== 'function') {
    return null;
  }

  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  let cursor = 0;

  for (const node of textNodes) {
    const len = (node.nodeValue ?? '').length;
    const nodeStart = cursor;
    const nodeEnd = cursor + len;

    if (startNode === null && rawStart >= nodeStart && rawStart < nodeEnd) {
      startNode = node;
      startOffset = rawStart - nodeStart;
    }
    if (rawEnd > nodeStart && rawEnd <= nodeEnd) {
      endNode = node;
      endOffset = rawEnd - nodeStart;
      break;
    }
    cursor = nodeEnd;
  }

  if (!startNode || !endNode) {
    return null;
  }

  try {
    const range = doc.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  } catch {
    return null;
  }
}

function findNearestSubstringOffset(
  haystack: string,
  needle: string,
  preferredOffset: number,
): number {
  if (needle.length === 0) {
    return -1;
  }
  let bestIndex = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  let searchFrom = 0;
  while (searchFrom <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx === -1) {
      break;
    }
    const distance = Math.abs(idx - preferredOffset);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = idx;
    }
    searchFrom = idx + 1;
  }
  return bestIndex;
}

/**
 * Resolves a `BookSentence` (anchored by `startOffset`/`endOffset` in the section's
 * trimmed plain text) back to a live DOM `Range` in the rendered chapter `Document`.
 *
 * Uses exact character-offset mapping first (matching `computeSectionCharacterOffset`),
 * and falls back to locating `sentence.text` nearest to the expected offset if DOM
 * sanitization shifted text offsets slightly.
 */
export function resolveSentenceRangeInDocument(
  doc: Document,
  sentence: Pick<BookSentence, 'startOffset' | 'endOffset' | 'text' | 'kind'>,
): Range | null {
  if (sentence.kind === 'image') {
    return null;
  }

  const root = doc.body ?? doc.documentElement;
  if (!root || typeof doc.createRange !== 'function') {
    return null;
  }

  const expectedText = sentence.text.trim();
  if (expectedText.length === 0) {
    return null;
  }

  const textNodes = collectAllTextNodesInOrder(root);
  if (textNodes.length === 0) {
    return null;
  }

  let rawText = '';
  for (const node of textNodes) {
    rawText += node.nodeValue ?? '';
  }
  if (rawText.length === 0) {
    return null;
  }

  const leadingTrim = rawText.length - rawText.trimStart().length;

  const clampedStart = Math.max(0, Math.min(leadingTrim + sentence.startOffset, rawText.length));
  const clampedEnd = Math.max(clampedStart, Math.min(leadingTrim + sentence.endOffset, rawText.length));

  if (sentence.kind === 'math') {
    if (clampedEnd <= clampedStart) {
      return null;
    }
    return createRangeFromRawOffsets(doc, textNodes, clampedStart, clampedEnd);
  }

  if (clampedEnd > clampedStart) {
    const directSlice = rawText.slice(clampedStart, clampedEnd).trim();
    if (directSlice === expectedText) {
      const range = createRangeFromRawOffsets(doc, textNodes, clampedStart, clampedEnd);
      if (range) {
        return range;
      }
    }
  }

  const nearestStart = findNearestSubstringOffset(rawText, expectedText, clampedStart);
  if (nearestStart >= 0) {
    return createRangeFromRawOffsets(doc, textNodes, nearestStart, nearestStart + expectedText.length);
  }

  return createRangeFromRawOffsets(doc, textNodes, clampedStart, clampedEnd);
}

/**
 * Resolves a character offset in a section's trimmed plain text (matching
 * `computeSectionCharacterOffset` and `getSectionPlainText`) to a live DOM
 * `Range` inside the rendered chapter `Document`.
 */
export function resolveCharacterOffsetRangeInDocument(
  doc: Document,
  characterOffset: number,
): Range | null {
  const root = doc.body ?? doc.documentElement;
  if (!root || typeof doc.createRange !== 'function') {
    return null;
  }

  const textNodes = collectAllTextNodesInOrder(root);
  if (textNodes.length === 0) {
    return null;
  }

  let rawText = '';
  for (const node of textNodes) {
    rawText += node.nodeValue ?? '';
  }
  if (rawText.length === 0) {
    return null;
  }

  const leadingTrim = rawText.length - rawText.trimStart().length;

  const safeOffset = Number.isFinite(characterOffset) ? Math.max(0, Math.floor(characterOffset)) : 0;
  const rawStart = Math.max(0, Math.min(leadingTrim + safeOffset, rawText.length));
  if (rawStart < rawText.length) {
    return createRangeFromRawOffsets(doc, textNodes, rawStart, rawStart + 1);
  }
  if (rawText.length > 0) {
    return createRangeFromRawOffsets(doc, textNodes, rawText.length - 1, rawText.length);
  }
  return null;
}
