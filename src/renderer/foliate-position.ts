import {
  extractPrefixText,
  type BookMetadata,
  type BookPosition,
  type PrefixText,
  type SectionInfo,
} from './contract';
import { buildSentencePosition } from './sentence-anchor';
import type { EPUB } from './vendor/foliate-js/epub.js';

export interface ResolvedNavigationTarget {
  readonly index: number;
  readonly anchor?: (doc: Document) => Element | Range | number;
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
  readonly onPositionChange?: (position: BookPosition) => void;
  readonly isClosed: () => boolean;
  readonly assertOpen: () => void;
}

export interface PositionTracker {
  getPosition(): BookPosition;
  setPosition(next: BookPosition, notify?: boolean): BookPosition;
  handleRelocate(detail: { index?: number; range?: Range | null } | undefined): void;
  readPrefixText(upTo?: BookPosition): Promise<PrefixText>;
}

export function createPositionTracker(options: PositionTrackerOptions): PositionTracker {
  const { book, sections, metadata, onPositionChange, isClosed, assertOpen } = options;
  let position: BookPosition = options.initialPosition;
  const sectionTextCache = new Map<number, string>();

  const getSectionPlainText = async (index: number): Promise<string> => {
    const cached = sectionTextCache.get(index);
    if (cached !== undefined) return cached;

    const section = book.sections[index];
    if (!section) return '';

    try {
      const doc = await section.createDocument();
      const text = (doc.body?.textContent ?? doc.documentElement?.textContent ?? '').trim();
      sectionTextCache.set(index, text);
      return text;
    } catch {
      return '';
    }
  };

  const getPosition = (): BookPosition => position;

  const setPosition = (next: BookPosition, notify = true): BookPosition => {
    position = next;
    if (notify) {
      onPositionChange?.(position);
    }
    return position;
  };

  const handleRelocate = (detail: { index?: number; range?: Range | null } | undefined): void => {
    if (isClosed()) return;
    if (typeof detail?.index === 'number' && detail.index >= 0 && detail.index < sections.length) {
      position = buildSentencePosition(
        detail.index,
        book.sections[detail.index]?.cfi,
        detail.range,
        metadata.language,
      );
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

  return {
    getPosition,
    setPosition,
    handleRelocate,
    readPrefixText,
  };
}
