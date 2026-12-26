import {
  extractPrefixText,
  type BookMetadata,
  type BookPosition,
  type BookSentence,
  type PrefixText,
  type SectionInfo,
} from './contract';
import type { FoliateRendererElement } from './foliate-lifecycle';
import { isNonContentElement } from './non-content-tags';
import {
  buildSentencePosition,
  computeSectionCharacterOffset,
  extractSectionSentencesWithLanguageRuns,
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
  readSectionSentences(from?: BookPosition): Promise<readonly BookSentence[]>;
}

interface CachedSectionContent {
  readonly text: string;
  readonly language?: string;
  readonly languageRuns?: readonly LanguageRun[];
}

const XML_NS = 'http://www.w3.org/XML/1998/namespace';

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
): { readonly text: string; readonly runs: readonly LanguageRun[] } | null {
  const container = doc.body ?? doc.documentElement;
  if (!hasChildNodes(container)) {
    return null;
  }
  if (isNonContentElement(container)) {
    return { text: '', runs: [] };
  }

  const rawRuns: Array<{ rawStart: number; rawEnd: number; language: string | undefined }> = [];
  let rawOffset = 0;
  let fullRawText = '';

  const walk = (node: Node, inheritedLang: string | undefined): void => {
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
      }
      return;
    }

    if (node.nodeType === 1 /* ELEMENT_NODE */) {
      if (isNonContentElement(node)) {
        return;
      }
      const el = node as Element;
      const nextLang = readElementLanguage(el) ?? inheritedLang;
      const children = el.childNodes ? Array.from(el.childNodes) : [];
      for (const child of children) {
        walk(child, nextLang);
      }
    }
  };

  const containerLang = readElementLanguage(container) ?? defaultLanguage;
  const children = Array.from(container.childNodes);
  for (const child of children) {
    walk(child, containerLang);
  }

  const trimmed = fullRawText.trim();
  if (trimmed.length === 0) {
    return { text: '', runs: [] };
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
  return { text: trimmed, runs };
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
    for (let i = 0; i <= target.sectionIndex; i++) {
      texts.push(await getSectionPlainText(i));
    }
    return extractPrefixText(texts, target);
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

  const readSectionSentences = async (from?: BookPosition): Promise<readonly BookSentence[]> => {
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
