import type { BookPosition, ReadingLayout, SectionInfo } from './contract';
import type { ResolvedNavigationTarget } from './foliate-position';
import { stripHrefFragment } from './foliate-toc';
import type { EPUB } from './vendor/foliate-js/epub.js';
import type { FixedLayout } from './vendor/foliate-js/fixed-layout.js';
import type { Paginator } from './vendor/foliate-js/paginator.js';

export function resolveHrefTarget(
  book: EPUB,
  sections: readonly SectionInfo[],
  rawHref: string,
): ResolvedNavigationTarget | null {
  const trimmedHref = rawHref.trim();
  if (trimmedHref.length === 0 || book.isExternal?.(trimmedHref)) {
    return null;
  }

  if (typeof book.resolveHref === 'function') {
    try {
      const resolved = book.resolveHref(trimmedHref);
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
      // Fall through to section-href matching
    }
  }

  const hashIndex = trimmedHref.indexOf('#');
  const rawPath = hashIndex >= 0 ? trimmedHref.slice(0, hashIndex) : trimmedHref;
  const fragment = hashIndex >= 0 ? trimmedHref.slice(hashIndex + 1) : '';
  const normalizedPath = stripHrefFragment(rawPath);
  const sectionIndex = sections.findIndex((s) => stripHrefFragment(s.href) === normalizedPath);
  if (sectionIndex < 0) {
    return null;
  }

  if (fragment.length > 0) {
    const decodedFragment = (() => {
      try {
        return decodeURIComponent(fragment);
      } catch {
        return fragment;
      }
    })();
    return {
      index: sectionIndex,
      anchor: (doc: Document): Element | number => {
        try {
          const byId = doc.getElementById?.(decodedFragment) ?? doc.getElementById?.(fragment);
          if (byId) return byId;
          if (
            typeof doc.querySelector === 'function' &&
            typeof CSS !== 'undefined' &&
            typeof CSS.escape === 'function'
          ) {
            return doc.querySelector(`[name="${CSS.escape(decodedFragment)}"]`) ?? 0;
          }
          return 0;
        } catch {
          return 0;
        }
      },
    };
  }

  return { index: sectionIndex };
}

export function resolveCfiTarget(
  book: EPUB,
  sections: readonly SectionInfo[],
  rawCfi: string,
  fallbackSectionIndex?: number,
): ResolvedNavigationTarget | null {
  const trimmedCfi = rawCfi.trim();
  if (trimmedCfi.length > 0 && typeof book.resolveCFI === 'function') {
    try {
      const resolved = book.resolveCFI(trimmedCfi);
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
      // Fall back to fallbackSectionIndex below
    }
  }

  if (
    fallbackSectionIndex !== undefined &&
    Number.isInteger(fallbackSectionIndex) &&
    fallbackSectionIndex >= 0 &&
    fallbackSectionIndex < sections.length
  ) {
    return { index: fallbackSectionIndex };
  }
  return null;
}

export interface NavigationControllerOptions {
  readonly book: EPUB;
  readonly sections: readonly SectionInfo[];
  readonly getRendererEl: () => Paginator | FixedLayout | null;
  readonly isFixedLayout: boolean;
  readonly getActiveLayout: () => ReadingLayout;
  readonly getPosition: () => BookPosition;
  readonly setPosition: (next: BookPosition, notify?: boolean) => BookPosition;
  readonly assertOpen: () => void;
}

export interface NavigationController {
  goToSection(sectionIndex: number): Promise<BookPosition>;
  goToHref(href: string): Promise<BookPosition | null>;
  goToCfi(cfi: string, fallbackSectionIndex?: number): Promise<BookPosition | null>;
  nextSection(): Promise<BookPosition | null>;
  previousSection(): Promise<BookPosition | null>;
  nextPage(): Promise<BookPosition | null>;
  previousPage(): Promise<BookPosition | null>;
}

export function createNavigationController(options: NavigationControllerOptions): NavigationController {
  const { book, sections, getRendererEl, isFixedLayout, getActiveLayout, getPosition, setPosition, assertOpen } =
    options;

  const goToSection = async (sectionIndex: number): Promise<BookPosition> => {
    assertOpen();
    if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= sections.length) {
      throw new RangeError(`Invalid section index: ${sectionIndex}`);
    }
    const rendererEl = getRendererEl();
    if (rendererEl) {
      const prevPosition = getPosition();
      await rendererEl.goTo({ index: sectionIndex });
      const current = getPosition();
      if (current !== prevPosition && current.sectionIndex === sectionIndex) {
        return current;
      }
    }
    const sectionCfi = book.sections[sectionIndex]?.cfi;
    return setPosition({
      sectionIndex,
      characterOffset: 0,
      ...(sectionCfi !== undefined ? { cfi: sectionCfi } : {}),
    });
  };

  const goToHref = async (href: string): Promise<BookPosition | null> => {
    assertOpen();
    const target = resolveHrefTarget(book, sections, href);
    if (!target) {
      return null;
    }
    const rendererEl = getRendererEl();
    if (rendererEl) {
      const prevPosition = getPosition();
      await rendererEl.goTo(target);
      const current = getPosition();
      if (current !== prevPosition && current.sectionIndex === target.index) {
        return current;
      }
    }
    const sectionCfi = book.sections[target.index]?.cfi;
    return setPosition({
      sectionIndex: target.index,
      characterOffset: 0,
      ...(sectionCfi !== undefined ? { cfi: sectionCfi } : {}),
    });
  };

  const goToCfi = async (
    cfi: string,
    fallbackSectionIndex?: number,
  ): Promise<BookPosition | null> => {
    assertOpen();
    const target = resolveCfiTarget(book, sections, cfi, fallbackSectionIndex);
    if (!target) {
      return null;
    }
    const rendererEl = getRendererEl();
    if (rendererEl) {
      await rendererEl.goTo(target);
      const current = getPosition();
      if (current.sectionIndex === target.index) {
        return current;
      }
    }
    const trimmedCfi = cfi.trim();
    const fallbackCfi = target.anchor ? trimmedCfi : book.sections[target.index]?.cfi;
    return setPosition({
      sectionIndex: target.index,
      characterOffset: 0,
      ...(fallbackCfi !== undefined && fallbackCfi.length > 0 ? { cfi: fallbackCfi } : {}),
    });
  };

  const nextSection = async (): Promise<BookPosition | null> => {
    assertOpen();
    const current = getPosition();
    if (current.sectionIndex + 1 >= sections.length) {
      return null;
    }
    return goToSection(current.sectionIndex + 1);
  };

  const previousSection = async (): Promise<BookPosition | null> => {
    assertOpen();
    const current = getPosition();
    if (current.sectionIndex <= 0) {
      return null;
    }
    return goToSection(current.sectionIndex - 1);
  };

  const nextPage = async (): Promise<BookPosition | null> => {
    assertOpen();
    const rendererEl = getRendererEl();
    if (!rendererEl) {
      return nextSection();
    }
    if (!isFixedLayout && getActiveLayout() === 'paginated') {
      const paginator = rendererEl as Paginator & { readonly atEnd?: boolean };
      if (paginator.atEnd) {
        return null;
      }
    }
    await rendererEl.next();
    return getPosition();
  };

  const previousPage = async (): Promise<BookPosition | null> => {
    assertOpen();
    const rendererEl = getRendererEl();
    if (!rendererEl) {
      return previousSection();
    }
    if (!isFixedLayout && getActiveLayout() === 'paginated') {
      const paginator = rendererEl as Paginator & { readonly atStart?: boolean };
      if (paginator.atStart) {
        return null;
      }
    }
    await rendererEl.prev();
    return getPosition();
  };

  return {
    goToSection,
    goToHref,
    goToCfi,
    nextSection,
    previousSection,
    nextPage,
    previousPage,
  };
}
