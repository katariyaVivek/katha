import {
  extractPrefixText,
  type BookMetadata,
  type BookPosition,
  type BookSentence,
  type PrefixText,
  type ReadAloudExtractOptions,
  type SectionInfo,
} from './contract';
import type { FoliateRendererElement } from './foliate-lifecycle';
import { isNonContentElement } from './non-content-tags';
import {
  buildSentencePosition,
  computeSectionCharacterOffset,
  extractSectionSentencesWithLanguageRuns,
  segmentTextIntoSentences,
  type LanguageRun,
} from './sentence-anchor';
import type { EPUB } from './vendor/foliate-js/epub.js';

export interface ResolvedNavigationTarget {
  readonly index: number;
  readonly anchor?: (doc: Document) => Element | Range | number;
}

export interface RelocateDetail {
  readonly index?: number;
  readonly range?: Range | null;
  readonly fraction?: number;
  readonly reason?: string;
}

function clampSectionFraction(fraction: unknown): number | undefined {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) {
    return undefined;
  }
  return Math.min(1, Math.max(0, fraction));
}

function resolveBookBoundaries(
  sectionIndex: number,
  sections: readonly SectionInfo[],
  rendererEl: FoliateRendererElement | null,
): { readonly atStart: boolean; readonly atEnd: boolean } {
  const candidate = rendererEl as { readonly atStart?: unknown; readonly atEnd?: unknown } | null;
  const atStart =
    typeof candidate?.atStart === 'boolean' ? candidate.atStart : sectionIndex <= 0;
  const atEnd =
    typeof candidate?.atEnd === 'boolean' ? candidate.atEnd : sectionIndex >= sections.length - 1;
  return { atStart, atEnd };
}

export function resolveInitialTarget(
  book: EPUB,
  sections: readonly SectionInfo[],
  initialIndex: number,
  initialPosition?: BookPosition,
): ResolvedNavigationTarget {
  const rawCfi = initialPosition?.cfi;
  if (typeof rawCfi === 'string' && rawCfi.trim().length > 0 && typeof book.resolveCFI === 'function') {
    try {
      const resolved = book.resolveCFI(rawCfi.trim());
      if (
        resolved &&
        Number.isInteger(resolved.index) &&
        resolved.index >= 0 &&
        resolved.index < sections.length
      ) {
        const safeAnchor = (doc: Document): Element | Range | number => {
          try {
            return resolved.anchor(doc) ?? 0;
          } catch {
            return 0;
          }
        };
        return { index: resolved.index, anchor: safeAnchor };
      }
    } catch {
      // Malformed or unresolvable CFI: fall back to initialIndex
    }
  }
  return { index: initialIndex };
}

export interface PositionTrackerOptions {
  readonly book: EPUB;
  readonly sections: readonly SectionInfo[];
  readonly metadata: BookMetadata;
  readonly initialPosition: BookPosition;
  readonly getRendererEl?: () => FoliateRendererElement | null;
  readonly onPositionChange?: (position: BookPosition) => void;
  readonly isClosed: () => boolean;
  readonly assertOpen: () => void;
}

export interface PositionTracker {
  getPosition(): BookPosition;
  setPosition(next: BookPosition, notify?: boolean): BookPosition;
  refreshBoundaries(): BookPosition;
  handleRelocate(detail: RelocateDetail | undefined): void;
  readPrefixText(upTo?: BookPosition): Promise<PrefixText>;
  readSnippetAt(targetPosition?: BookPosition, maxChars?: number): Promise<string>;
  readSectionSentences(
    from?: BookPosition,
    options?: ReadAloudExtractOptions,
  ): Promise<readonly BookSentence[]>;
}

interface CachedSectionContent {
  readonly text: string;
  readonly language?: string;
  readonly languageRuns?: readonly LanguageRun[];
  readonly nonStoryRanges?: readonly { readonly start: number; readonly end: number }[];
  readonly doc?: Document;
}

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const EPUB_NS = 'http://www.idpf.org/2007/ops';

const EPUB_NON_STORY_TYPES = new Set([
  'titlepage',
  'halftitlepage',
  'copyright-page',
  'imprint',
  'toc',
  'loi',
  'lot',
  'colophon',
  'index',
  'bibliography',
  'contributors',
  'acknowledgments',
  'backmatter',
  'frontmatter',
  'caption',
  'credit',
  'credits',
  'figure',
  'illustration',
  'frontispiece',
  'plate',
]);

const EPUB_STORY_TYPES = new Set([
  'bodymatter',
  'chapter',
  'part',
  'prologue',
  'epilogue',
  'volume',
]);

const CAPTION_CREDIT_TAGS = new Set(['figure', 'figcaption', 'caption']);

const CAPTION_CREDIT_ROLES = new Set(['figure', 'caption', 'doc-credit', 'doc-credits']);

const CAPTION_CREDIT_FIG_CLASS_RE =
  /^fig(?:ure|caption|center|centre|left|right|box|wrap(?:per)?|container|\d+)?$/;

const CAPTION_CREDIT_SEGMENT_CLASS_RE =
  /(?:^|[-_])(?:figure|figcaption|caption|captions|credit|credits|copyright|illustration|illustrations|illus|frontispiece)(?:$|[-_])/;

function isCaptionCreditOrFigureElement(element: Element): boolean {
  if (CAPTION_CREDIT_TAGS.has(getLocalTagName(element))) {
    return true;
  }

  const roleAttr = element.getAttribute?.('role') ?? '';
  if (roleAttr.trim().length > 0) {
    for (const token of roleAttr.trim().toLowerCase().split(/\s+/)) {
      if (CAPTION_CREDIT_ROLES.has(token)) {
        return true;
      }
    }
  }

  const classAttr = element.getAttribute?.('class') ?? '';
  if (classAttr.trim().length > 0) {
    for (const token of classAttr.trim().toLowerCase().split(/\s+/)) {
      if (
        CAPTION_CREDIT_FIG_CLASS_RE.test(token) ||
        CAPTION_CREDIT_SEGMENT_CLASS_RE.test(token)
      ) {
        return true;
      }
    }
  }

  return false;
}

function classifyEpubMatterElement(element: Element): 'non-story' | 'story' | null {
  const nsValue =
    typeof element.getAttributeNS === 'function' ? element.getAttributeNS(EPUB_NS, 'type') : null;
  const raw = nsValue ?? element.getAttribute?.('epub:type') ?? '';
  if (raw.trim().length === 0) {
    return null;
  }
  const tokens = raw.trim().toLowerCase().split(/\s+/);
  for (const token of tokens) {
    if (EPUB_STORY_TYPES.has(token)) {
      return 'story';
    }
  }
  for (const token of tokens) {
    if (EPUB_NON_STORY_TYPES.has(token)) {
      return 'non-story';
    }
  }
  return null;
}

const SPEECH_BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'caption',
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
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

const MATH_OPERATOR_SPEECH: Readonly<Record<string, string>> = {
  '=': 'equals',
  '+': 'plus',
  '-': 'minus',
  '\u2212': 'minus',
  '\u00d7': 'times',
  '\u22c5': 'times',
  '\u00f7': 'divided by',
  '\u00b1': 'plus or minus',
  '\u2211': 'sum',
  '\u222b': 'integral',
  '\u221a': 'square root',
  '(': 'open parenthesis',
  ')': 'close parenthesis',
  '[': 'open bracket',
  ']': 'close bracket',
  '\u2264': 'less than or equal to',
  '\u2265': 'greater than or equal to',
  '\u2260': 'not equal to',
  '<': 'less than',
  '>': 'greater than',
};

const MATH_IDENT_SPEECH: Readonly<Record<string, string>> = {
  '\u03c3': 'sigma',
  '\u03a3': 'sigma',
  '\u03c6': 'phi',
  '\u03d5': 'phi',
  '\u03a6': 'phi',
  '\u03c0': 'pi',
  '\u03a0': 'pi',
  '\u03b1': 'alpha',
  '\u03b2': 'beta',
  '\u03b3': 'gamma',
  '\u03b4': 'delta',
  '\u0394': 'delta',
  '\u03b8': 'theta',
  '\u03bc': 'mu',
  '\u03bb': 'lambda',
  '\u03c9': 'omega',
  '\u03a9': 'omega',
  '\u221e': 'infinity',
};

function getLocalTagName(node: Node): string {
  const el = node as Element;
  const raw = (el.localName ?? el.nodeName ?? '').toLowerCase();
  const colonIdx = raw.indexOf(':');
  return colonIdx >= 0 ? raw.slice(colonIdx + 1) : raw;
}

function getElementChildren(el: Element): Element[] {
  const result: Element[] = [];
  const children = el.childNodes ? Array.from(el.childNodes) : [];
  for (const child of children) {
    if (child.nodeType === 1) {
      result.push(child as Element);
    }
  }
  return result;
}

function serializeMathNodeToSpeech(node: Node): string {
  if (node.nodeType === 3) {
    return (node.nodeValue ?? '').replace(/\s+/g, ' ').trim();
  }
  if (node.nodeType !== 1) {
    return '';
  }
  const el = node as Element;
  const tag = getLocalTagName(el);
  if (tag === 'annotation' || tag === 'annotation-xml') {
    return '';
  }
  if (tag === 'mo') {
    const raw = (el.textContent ?? '').trim();
    return MATH_OPERATOR_SPEECH[raw] ?? raw;
  }
  if (tag === 'mi' || tag === 'mn' || tag === 'mtext' || tag === 'ms') {
    const raw = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    return MATH_IDENT_SPEECH[raw] ?? raw;
  }
  const children = getElementChildren(el);
  if (tag === 'mfrac' && children.length >= 2) {
    const num = serializeMathNodeToSpeech(children[0]!);
    const den = serializeMathNodeToSpeech(children[1]!);
    return `fraction ${num} over ${den}`;
  }
  if (tag === 'msqrt') {
    const inner = children.map(serializeMathNodeToSpeech).filter(Boolean).join(' ');
    return `square root of ${inner}`;
  }
  if (tag === 'mroot' && children.length >= 2) {
    const base = serializeMathNodeToSpeech(children[0]!);
    const idx = serializeMathNodeToSpeech(children[1]!);
    return `${idx} root of ${base}`;
  }
  if (tag === 'msup' && children.length >= 2) {
    const base = serializeMathNodeToSpeech(children[0]!);
    const exp = serializeMathNodeToSpeech(children[1]!);
    if (exp === '2') return `${base} squared`;
    if (exp === '3') return `${base} cubed`;
    return `${base} to the power of ${exp}`;
  }
  if (tag === 'msub' && children.length >= 2) {
    const base = serializeMathNodeToSpeech(children[0]!);
    const sub = serializeMathNodeToSpeech(children[1]!);
    return `${base} sub ${sub}`;
  }
  if (tag === 'msubsup' && children.length >= 3) {
    const base = serializeMathNodeToSpeech(children[0]!);
    const sub = serializeMathNodeToSpeech(children[1]!);
    const sup = serializeMathNodeToSpeech(children[2]!);
    return `${base} sub ${sub} to the power of ${sup}`;
  }
  if (tag === 'munderover' && children.length >= 3) {
    const base = serializeMathNodeToSpeech(children[0]!);
    const under = serializeMathNodeToSpeech(children[1]!);
    const over = serializeMathNodeToSpeech(children[2]!);
    return `${base} from ${under} to ${over}`;
  }
  if (tag === 'mover' && children.length >= 2) {
    const base = serializeMathNodeToSpeech(children[0]!);
    const overRaw = (children[1]!.textContent ?? '').trim();
    if (overRaw === '\u00af' || overRaw === '\u2212' || overRaw === '-' || overRaw === '\u0304') {
      return `${base} bar`;
    }
    return `${base} over ${serializeMathNodeToSpeech(children[1]!)}`;
  }
  if (tag === 'munder' && children.length >= 2) {
    const base = serializeMathNodeToSpeech(children[0]!);
    const under = serializeMathNodeToSpeech(children[1]!);
    return `${base} under ${under}`;
  }
  if (tag === 'semantics' && children.length >= 1) {
    return serializeMathNodeToSpeech(children[0]!);
  }
  return children.map(serializeMathNodeToSpeech).filter(Boolean).join(' ');
}

export function mathElementToSpeechText(mathEl: Element): string {
  const alttext = (mathEl.getAttribute?.('alttext') ?? '').replace(/\s+/g, ' ').trim();
  if (alttext.length > 0) {
    return alttext;
  }
  return serializeMathNodeToSpeech(mathEl).replace(/\s+/g, ' ').trim();
}

function isHiddenForSpeech(el: Element): boolean {
  if (el.getAttribute?.('hidden') !== null && el.getAttribute?.('hidden') !== undefined) {
    return true;
  }
  return (el.getAttribute?.('aria-hidden') ?? '').trim().toLowerCase() === 'true';
}

function isDecorativeImageElement(el: Element): boolean {
  const alt = el.getAttribute?.('alt');
  if (alt === null || alt === undefined || alt.trim().length === 0) {
    return true;
  }
  const role = (el.getAttribute?.('role') ?? '').trim().toLowerCase();
  if (role === 'presentation' || role === 'none') {
    return true;
  }
  return isHiddenForSpeech(el);
}

interface RawSpeechChunk {
  readonly kind: 'text' | 'image' | 'math';
  readonly rawStart: number;
  readonly rawEnd: number;
  readonly text: string;
  readonly language?: string;
}

export function extractSpeechSentencesFromDocument(
  doc: Document,
  sectionIndex: number,
  fromOffset: number,
  defaultLanguage?: string,
  options?: ReadAloudExtractOptions,
): BookSentence[] | null {
  const container = doc.body ?? doc.documentElement;
  if (!hasChildNodes(container)) {
    return null;
  }
  if (isNonContentElement(container)) {
    return [];
  }

  const announceImages = options?.announceImages !== false;
  const chunks: RawSpeechChunk[] = [];
  let rawOffset = 0;
  let fullRawText = '';

  let pendingText = '';
  let pendingStart = 0;
  let pendingLang: string | undefined;

  const flushPendingText = (): void => {
    if (pendingText.length > 0) {
      if (pendingText.trim().length > 0) {
        chunks.push({
          kind: 'text',
          rawStart: pendingStart,
          rawEnd: pendingStart + pendingText.length,
          text: pendingText,
          ...(pendingLang !== undefined ? { language: pendingLang } : {}),
        });
      }
      pendingText = '';
    }
  };

  const advanceRawTextOnly = (node: Node): void => {
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? '';
      rawOffset += value.length;
      fullRawText += value;
      return;
    }
    if (node.nodeType === 1) {
      if (isNonContentElement(node)) {
        return;
      }
      const children = node.childNodes ? Array.from(node.childNodes) : [];
      for (const child of children) {
        advanceRawTextOnly(child);
      }
    }
  };

  const walk = (node: Node, inheritedLang: string | undefined): void => {
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? '';
      if (value.length === 0) {
        return;
      }
      const start = rawOffset;
      rawOffset += value.length;
      fullRawText += value;
      const isWs = value.trim().length === 0;
      const sameLang = (pendingLang?.toLowerCase() ?? '') === (inheritedLang?.toLowerCase() ?? '');
      if (pendingText.length === 0) {
        pendingStart = start;
        pendingLang = inheritedLang;
        pendingText = value;
      } else if (isWs || sameLang) {
        pendingText += value;
      } else {
        flushPendingText();
        pendingStart = start;
        pendingLang = inheritedLang;
        pendingText = value;
      }
      return;
    }

    if (node.nodeType !== 1) {
      return;
    }

    const el = node as Element;
    if (isNonContentElement(el)) {
      flushPendingText();
      return;
    }
    if (isHiddenForSpeech(el)) {
      flushPendingText();
      advanceRawTextOnly(el);
      return;
    }
    const tag = getLocalTagName(el);

    const nextLang = readElementLanguage(el) ?? inheritedLang;

    if (tag === 'img') {
      if (announceImages && !isDecorativeImageElement(el)) {
        const alt = (el.getAttribute?.('alt') ?? '').replace(/\s+/g, ' ').trim();
        if (alt.length > 0) {
          flushPendingText();
          chunks.push({
            kind: 'image',
            rawStart: rawOffset,
            rawEnd: rawOffset,
            text: alt,
            ...(nextLang !== undefined ? { language: nextLang } : {}),
          });
        }
      }
      return;
    }

    if (tag === 'math') {
      flushPendingText();
      const mathStart = rawOffset;
      advanceRawTextOnly(el);
      const mathEnd = rawOffset;
      const mathSpeech = mathElementToSpeechText(el);
      if (mathSpeech.length > 0) {
        chunks.push({
          kind: 'math',
          rawStart: mathStart,
          rawEnd: mathEnd,
          text: mathSpeech,
          ...(nextLang !== undefined ? { language: nextLang } : {}),
        });
      }
      return;
    }

    const isBlock = SPEECH_BLOCK_TAGS.has(tag);
    if (isBlock) {
      flushPendingText();
    }

    const children = el.childNodes ? Array.from(el.childNodes) : [];
    for (const child of children) {
      walk(child, nextLang);
    }

    if (isBlock) {
      flushPendingText();
    }
  };

  const containerLang = readElementLanguage(container) ?? defaultLanguage;
  for (const child of Array.from(container.childNodes)) {
    walk(child, containerLang);
  }
  flushPendingText();

  const trimmed = fullRawText.trim();
  const leadingTrim = fullRawText.length - fullRawText.trimStart().length;
  const maxOffset = trimmed.length;

  const allSentences: BookSentence[] = [];
  for (const chunk of chunks) {
    const baseStart = Math.max(0, Math.min(chunk.rawStart - leadingTrim, maxOffset));
    const baseEnd = Math.max(baseStart, Math.min(chunk.rawEnd - leadingTrim, maxOffset));

    if (chunk.kind === 'image' || chunk.kind === 'math') {
      allSentences.push({
        sectionIndex,
        startOffset: baseStart,
        endOffset: baseEnd,
        text: chunk.text,
        kind: chunk.kind,
        ...(chunk.language !== undefined ? { language: chunk.language } : {}),
      });
      continue;
    }

    const spans = segmentTextIntoSentences(chunk.text, chunk.language);
    for (const span of spans) {
      const startOffset = Math.max(0, Math.min(chunk.rawStart + span.startOffset - leadingTrim, maxOffset));
      const endOffset = Math.max(startOffset, Math.min(chunk.rawStart + span.endOffset - leadingTrim, maxOffset));
      allSentences.push({
        sectionIndex,
        startOffset,
        endOffset,
        text: span.text,
        ...(chunk.language !== undefined ? { language: chunk.language } : {}),
      });
    }
  }

  if (allSentences.length === 0) {
    return [];
  }

  const clampedFrom = Math.max(0, Math.min(fromOffset, maxOffset));
  const startIndex = allSentences.findIndex((sentence) =>
    sentence.kind === 'image' ? sentence.startOffset >= clampedFrom : sentence.endOffset > clampedFrom,
  );
  return startIndex === -1 ? allSentences.slice(-1) : allSentences.slice(startIndex);
}

function readElementLanguage(element: Element | null | undefined): string | undefined {
  if (!element) {
    return undefined;
  }
  const candidates = [
    element.getAttribute?.('lang'),
    typeof element.getAttributeNS === 'function' ? element.getAttributeNS(XML_NS, 'lang') : null,
    element.getAttribute?.('xml:lang'),
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

function readDocumentLanguage(doc: Document, fallbackLanguage?: string): string | undefined {
  const candidates = [
    readElementLanguage(doc.documentElement),
    readElementLanguage(doc.body),
    fallbackLanguage,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

function hasChildNodes(node: unknown): node is Node & { readonly childNodes: ArrayLike<Node> } {
  return (
    node !== null &&
    typeof node === 'object' &&
    'childNodes' in node &&
    node.childNodes !== null &&
    node.childNodes !== undefined &&
    typeof (node.childNodes as { length?: unknown }).length === 'number'
  );
}

function extractLanguageRunsFromDocument(
  doc: Document,
  defaultLanguage?: string,
): {
  readonly text: string;
  readonly runs: readonly LanguageRun[];
  readonly nonStoryRanges: readonly { readonly start: number; readonly end: number }[];
} | null {
  const container = doc.body ?? doc.documentElement;
  if (!hasChildNodes(container)) {
    return null;
  }
  if (isNonContentElement(container)) {
    return { text: '', runs: [], nonStoryRanges: [] };
  }

  const rawRuns: Array<{ rawStart: number; rawEnd: number; language: string | undefined }> = [];
  const rawNonStoryRanges: Array<{ rawStart: number; rawEnd: number }> = [];
  let rawOffset = 0;
  let fullRawText = '';

  const walk = (
    node: Node,
    inheritedLang: string | undefined,
    inNonStory: boolean,
    inCaptionOrFigure: boolean,
  ): void => {
    if (node.nodeType === 3 /* TEXT_NODE */) {
      const value = node.nodeValue ?? '';
      if (value.length > 0) {
        const start = rawOffset;
        rawOffset += value.length;
        fullRawText += value;
        const prev = rawRuns[rawRuns.length - 1];
        if (
          prev &&
          prev.rawEnd === start &&
          (prev.language?.toLowerCase() ?? '') === (inheritedLang?.toLowerCase() ?? '')
        ) {
          prev.rawEnd = rawOffset;
        } else {
          rawRuns.push({ rawStart: start, rawEnd: rawOffset, language: inheritedLang });
        }
        if (inNonStory || inCaptionOrFigure) {
          const prevNonStory = rawNonStoryRanges[rawNonStoryRanges.length - 1];
          if (prevNonStory && prevNonStory.rawEnd === start) {
            prevNonStory.rawEnd = rawOffset;
          } else {
            rawNonStoryRanges.push({ rawStart: start, rawEnd: rawOffset });
          }
        }
      }
      return;
    }

    if (node.nodeType === 1 /* ELEMENT_NODE */) {
      if (isNonContentElement(node)) {
        return;
      }
      const el = node as Element;
      const nextLang = readElementLanguage(el) ?? inheritedLang;
      const matterClass = classifyEpubMatterElement(el);
      const nextInCaptionOrFigure = inCaptionOrFigure || isCaptionCreditOrFigureElement(el);
      const nextNonStory =
        matterClass === 'non-story' ? true : matterClass === 'story' ? false : inNonStory;
      const children = el.childNodes ? Array.from(el.childNodes) : [];
      for (const child of children) {
        walk(child, nextLang, nextNonStory, nextInCaptionOrFigure);
      }
    }
  };

  const containerLang = readElementLanguage(container) ?? defaultLanguage;
  const containerMatter = classifyEpubMatterElement(container);
  const initialNonStory = containerMatter === 'non-story';
  const initialInCaptionOrFigure = isCaptionCreditOrFigureElement(container);
  const children = Array.from(container.childNodes);
  for (const child of children) {
    walk(child, containerLang, initialNonStory, initialInCaptionOrFigure);
  }

  const trimmed = fullRawText.trim();
  if (trimmed.length === 0) {
    return { text: '', runs: [], nonStoryRanges: [] };
  }
  const leadingTrim = fullRawText.length - fullRawText.trimStart().length;
  const runs: LanguageRun[] = [];
  for (const run of rawRuns) {
    const startOffset = Math.max(0, run.rawStart - leadingTrim);
    const endOffset = Math.min(trimmed.length, run.rawEnd - leadingTrim);
    if (endOffset > startOffset) {
      runs.push({
        startOffset,
        endOffset,
        ...(run.language !== undefined ? { language: run.language } : {}),
      });
    }
  }
  const nonStoryRanges: Array<{ readonly start: number; readonly end: number }> = [];
  for (const range of rawNonStoryRanges) {
    const start = Math.max(0, range.rawStart - leadingTrim);
    const end = Math.min(trimmed.length, range.rawEnd - leadingTrim);
    if (end > start) {
      nonStoryRanges.push({ start, end });
    }
  }
  return { text: trimmed, runs, nonStoryRanges };
}

export function createPositionTracker(options: PositionTrackerOptions): PositionTracker {
  const { book, sections, metadata, getRendererEl, onPositionChange, isClosed, assertOpen } = options;
  let position: BookPosition = options.initialPosition;
  const sectionContentCache = new Map<number, CachedSectionContent>();

  const getSectionContent = async (index: number): Promise<CachedSectionContent> => {
    const cached = sectionContentCache.get(index);
    if (cached !== undefined) return cached;

    const section = book.sections[index];
    if (!section) {
      return {
        text: '',
        ...(metadata.language !== undefined ? { language: metadata.language } : {}),
      };
    }

    try {
      const doc = await section.createDocument();
      const language = readDocumentLanguage(doc, metadata.language);
      const extracted = extractLanguageRunsFromDocument(doc, language);
      const fallbackContainer: { readonly textContent?: string | null } | null | undefined =
        doc.body ?? doc.documentElement;
      const text =
        extracted !== null
          ? extracted.text
          : (fallbackContainer?.textContent ?? '').trim();
      const entry: CachedSectionContent = {
        text,
        ...(language !== undefined ? { language } : {}),
        ...(extracted !== null && extracted.runs.length > 0 ? { languageRuns: extracted.runs } : {}),
        ...(extracted !== null && extracted.nonStoryRanges.length > 0
          ? { nonStoryRanges: extracted.nonStoryRanges }
          : {}),
        doc,
      };
      sectionContentCache.set(index, entry);
      return entry;
    } catch {
      return {
        text: '',
        ...(metadata.language !== undefined ? { language: metadata.language } : {}),
      };
    }
  };

  const getSectionPlainText = async (index: number): Promise<string> => {
    const content = await getSectionContent(index);
    return content.text;
  };

  const getPosition = (): BookPosition => position;

  const setPosition = (next: BookPosition, notify = true): BookPosition => {
    position = next;
    if (notify) {
      onPositionChange?.(position);
    }
    return position;
  };

  const refreshBoundaries = (): BookPosition => {
    const { atStart, atEnd } = resolveBookBoundaries(
      position.sectionIndex,
      sections,
      getRendererEl?.() ?? null,
    );
    position = {
      ...position,
      atStart,
      atEnd,
    };
    return position;
  };

  const handleRelocate = (detail: RelocateDetail | undefined): void => {
    if (isClosed()) return;
    if (typeof detail?.index === 'number' && detail.index >= 0 && detail.index < sections.length) {
      const basePosition = buildSentencePosition(
        detail.index,
        book.sections[detail.index]?.cfi,
        detail.range,
        metadata.language,
      );
      const { atStart, atEnd } = resolveBookBoundaries(
        detail.index,
        sections,
        getRendererEl?.() ?? null,
      );
      const sectionFraction = clampSectionFraction(detail.fraction);
      let visibleEndOffset: number | undefined;
      if (detail.range?.endContainer) {
        try {
          const endDoc = detail.range.endContainer.ownerDocument;
          if (endDoc) {
            const rawEndOffset = computeSectionCharacterOffset(
              endDoc,
              detail.range.endContainer,
              detail.range.endOffset,
            );
            visibleEndOffset = Math.max(basePosition.characterOffset, rawEndOffset);
          }
        } catch {
          visibleEndOffset = undefined;
        }
      }
      position = {
        ...basePosition,
        ...(visibleEndOffset !== undefined ? { visibleEndOffset } : {}),
        atStart,
        atEnd,
        ...(sectionFraction !== undefined ? { sectionFraction } : {}),
      };
      onPositionChange?.(position);
    }
  };

  const readPrefixText = async (upTo?: BookPosition): Promise<PrefixText> => {
    assertOpen();
    const target = upTo ?? position;
    if (
      !Number.isInteger(target.sectionIndex) ||
      target.sectionIndex < 0 ||
      target.sectionIndex >= sections.length
    ) {
      throw new RangeError(
        `sectionIndex ${target.sectionIndex} is out of bounds for ${sections.length} sections`,
      );
    }
    const texts: string[] = [];
    const sectionContents: CachedSectionContent[] = [];
    for (let i = 0; i <= target.sectionIndex; i++) {
      const content = await getSectionContent(i);
      sectionContents.push(content);
      texts.push(content.text);
    }
    const prefix = extractPrefixText(texts, target);

    const excludedRanges: Array<{ readonly start: number; readonly end: number }> = [];
    let prefixOffset = 0;
    for (let i = 0; i < prefix.sections.length; i += 1) {
      const sliceLen = prefix.sections[i]!.length;
      const ranges = sectionContents[i]?.nonStoryRanges;
      if (ranges && ranges.length > 0) {
        for (const range of ranges) {
          const start = Math.min(range.start, sliceLen);
          const end = Math.min(range.end, sliceLen);
          if (end > start) {
            excludedRanges.push({ start: prefixOffset + start, end: prefixOffset + end });
          }
        }
      }
      prefixOffset += sliceLen + 1;
    }

    if (excludedRanges.length === 0) {
      return prefix;
    }
    return {
      ...prefix,
      excludedRanges,
    };
  };

  const readSnippetAt = async (targetPosition?: BookPosition, maxChars = 160): Promise<string> => {
    assertOpen();
    const target = targetPosition ?? position;
    if (
      !Number.isInteger(target.sectionIndex) ||
      target.sectionIndex < 0 ||
      target.sectionIndex >= sections.length
    ) {
      return '';
    }
    const sectionText = await getSectionPlainText(target.sectionIndex);
    if (sectionText.length === 0) {
      return '';
    }
    const safeOffset = Math.max(0, Math.min(target.characterOffset, sectionText.length));
    const windowLength = Math.max(maxChars * 2, 320);
    let rawSlice = sectionText.slice(safeOffset, safeOffset + windowLength);
    if (rawSlice.trim().length === 0 && safeOffset > 0) {
      rawSlice = sectionText.slice(Math.max(0, safeOffset - windowLength), safeOffset);
    }
    let normalized = rawSlice.replace(/\s+/g, ' ').trim();
    const sectionTitle = sections[target.sectionIndex]?.title?.trim();
    if (
      safeOffset === 0 &&
      sectionTitle &&
      sectionTitle.length > 0 &&
      normalized.startsWith(sectionTitle) &&
      normalized.length > sectionTitle.length
    ) {
      const afterTitle = normalized.slice(sectionTitle.length).trim();
      if (afterTitle.length > 0) {
        normalized = afterTitle;
      }
    }
    if (normalized.length <= maxChars) {
      return normalized;
    }
    const cut = normalized.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(' ');
    const clipped = (lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd();
    return `${clipped}...`;
  };

  const readSectionSentences = async (
    from?: BookPosition,
    extractOptions?: ReadAloudExtractOptions,
  ): Promise<readonly BookSentence[]> => {
    assertOpen();
    const target = from ?? position;
    if (
      !Number.isInteger(target.sectionIndex) ||
      target.sectionIndex < 0 ||
      target.sectionIndex >= sections.length
    ) {
      throw new RangeError(
        `sectionIndex ${target.sectionIndex} is out of bounds for ${sections.length} sections`,
      );
    }
    if (!Number.isInteger(target.characterOffset) || target.characterOffset < 0) {
      throw new RangeError(
        `characterOffset must be a non-negative integer, received ${target.characterOffset}`,
      );
    }
    const content = await getSectionContent(target.sectionIndex);
    if (content.doc) {
      const richSentences = extractSpeechSentencesFromDocument(
        content.doc,
        target.sectionIndex,
        target.characterOffset,
        content.language,
        extractOptions,
      );
      if (richSentences !== null) {
        return richSentences;
      }
    }
    return extractSectionSentencesWithLanguageRuns(
      target.sectionIndex,
      content.text,
      target.characterOffset,
      content.language,
      content.languageRuns,
    );
  };

  return {
    getPosition,
    setPosition,
    refreshBoundaries,
    handleRelocate,
    readPrefixText,
    readSnippetAt,
    readSectionSentences,
  };
}
