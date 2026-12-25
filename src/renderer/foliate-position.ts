import {
  extractPrefixText,
  type BookMetadata,
  type BookPosition,
  type BookSentence,
  type PrefixText,
  type SectionInfo,
} from './contract';
import type { FoliateRendererElement } from './foliate-lifecycle';
import {
  buildSentencePosition,
  computeSectionCharacterOffset,
  extractSectionSentences,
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
}

function readDocumentLanguage(doc: Document, fallbackLanguage?: string): string | undefined {
  const candidates = [
    doc.documentElement?.getAttribute?.('lang'),
    doc.documentElement?.getAttribute?.('xml:lang'),
    doc.body?.getAttribute?.('lang'),
    doc.body?.getAttribute?.('xml:lang'),
    fallbackLanguage,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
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
      const text = (doc.body?.textContent ?? doc.documentElement?.textContent ?? '').trim();
      const language = readDocumentLanguage(doc, metadata.language);
      const entry: CachedSectionContent = {
        text,
        ...(language !== undefined ? { language } : {}),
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
    return extractSectionSentences(
      target.sectionIndex,
      content.text,
      target.characterOffset,
      content.language,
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
