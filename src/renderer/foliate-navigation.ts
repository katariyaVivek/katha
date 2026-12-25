import type { BookPosition, ReadingLayout, SectionInfo } from './contract';
import type { FoliateRendererElement } from './foliate-lifecycle';
import type { ResolvedNavigationTarget } from './foliate-position';
import { stripHrefFragment } from './foliate-toc';
import { resolveCharacterOffsetRangeInDocument } from './sentence-anchor';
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
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly isFixedLayout: boolean | ((sectionIndex: number) => boolean);
  readonly isMixedLayout?: boolean;
  readonly navigateToTarget?: (target: ResolvedNavigationTarget) => Promise<void>;
  readonly getActiveLayout: () => ReadingLayout;
  readonly getPosition: () => BookPosition;
  readonly setPosition: (next: BookPosition, notify?: boolean) => BookPosition;
  readonly assertOpen: () => void;
}

export interface NavigationController {
  goToSection(sectionIndex: number): Promise<BookPosition>;
  goToHref(href: string): Promise<BookPosition | null>;
  goToCfi(cfi: string, fallbackSectionIndex?: number): Promise<BookPosition | null>;
  goToCharacterOffset(sectionIndex: number, characterOffset: number): Promise<BookPosition | null>;
  nextSection(): Promise<BookPosition | null>;
  previousSection(): Promise<BookPosition | null>;
  nextPage(): Promise<BookPosition | null>;
  previousPage(): Promise<BookPosition | null>;
}

function findAdjacentLinearSection(book: EPUB, fromIndex: number, dir: 1 | -1): number | null {
  for (let i = fromIndex + dir; i >= 0 && i < book.sections.length; i += dir) {
    if (book.sections[i]?.linear !== 'no') {
      return i;
    }
  }
  return null;
}

export function createNavigationController(options: NavigationControllerOptions): NavigationController {
  const {
    book,
    sections,
    getRendererEl,
    isFixedLayout,
    isMixedLayout = false,
    navigateToTarget,
    getActiveLayout,
    getPosition,
    setPosition,
    assertOpen,
  } = options;

  const isSectionFixed = (sectionIndex: number): boolean =>
    typeof isFixedLayout === 'function' ? isFixedLayout(sectionIndex) : isFixedLayout;

  const goToResolvedTarget = async (target: ResolvedNavigationTarget): Promise<boolean> => {
    const rendererEl = getRendererEl();
    if (!rendererEl) {
      return false;
    }
    if (navigateToTarget) {
      await navigateToTarget(target);
    } else {
      await rendererEl.goTo(target);
    }
    return true;
  };

  const goToSection = async (sectionIndex: number): Promise<BookPosition> => {
    assertOpen();
    if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= sections.length) {
      throw new RangeError(`Invalid section index: ${sectionIndex}`);
    }
    const prevPosition = getPosition();
    if (await goToResolvedTarget({ index: sectionIndex })) {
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
    const prevPosition = getPosition();
    if (await goToResolvedTarget(target)) {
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
    if (await goToResolvedTarget(target)) {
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

  const goToCharacterOffset = async (
    sectionIndex: number,
    characterOffset: number,
  ): Promise<BookPosition | null> => {
    assertOpen();
    if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= sections.length) {
      return null;
    }
    const safeOffset = Number.isFinite(characterOffset) ? Math.max(0, Math.floor(characterOffset)) : 0;
    const target: ResolvedNavigationTarget = {
      index: sectionIndex,
      anchor: (doc: Document): Range | number =>
        resolveCharacterOffsetRangeInDocument(doc, safeOffset) ?? 0,
    };
    if (await goToResolvedTarget(target)) {
      const current = getPosition();
      if (current.sectionIndex === sectionIndex) {
        return current;
      }
    }
    const sectionCfi = book.sections[sectionIndex]?.cfi;
    return setPosition({
      sectionIndex,
      characterOffset: safeOffset,
      ...(sectionCfi !== undefined ? { cfi: sectionCfi } : {}),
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

  const stepPage = async (dir: 1 | -1): Promise<BookPosition | null> => {
    assertOpen();
    const rendererEl = getRendererEl();
    if (!rendererEl) {
      return dir > 0 ? nextSection() : previousSection();
    }

    const currentIndex = getPosition().sectionIndex;
    const currentIsFixed = isSectionFixed(currentIndex);

    if (isMixedLayout && navigateToTarget) {
      if (currentIsFixed) {
        const fxl = rendererEl as FixedLayout;
        if (fxl.canStepWithinSpread?.(dir)) {
          if (dir > 0) await fxl.next();
          else await fxl.prev();
          return getPosition();
        }
        const range = fxl.getCurrentSpreadSectionRange?.();
        const edgeIndex = dir > 0 ? (range?.lastIndex ?? currentIndex) : (range?.firstIndex ?? currentIndex);
        const adj = findAdjacentLinearSection(book, edgeIndex, dir);
        if (adj === null) {
          return null;
        }
        if (!isSectionFixed(adj)) {
          await navigateToTarget({
            index: adj,
            ...(dir < 0 ? { anchor: () => 1 } : {}),
          });
          return getPosition();
        }
        if (dir > 0) await fxl.next();
        else await fxl.prev();
        return getPosition();
      } else {
        const paginator = rendererEl as Paginator;
        let atSectionBoundary = false;
        if (paginator.scrolled) {
          if (dir > 0) {
            atSectionBoundary =
              typeof paginator.viewSize === 'number' && typeof paginator.end === 'number'
                ? paginator.viewSize - paginator.end <= 2
                : true;
          } else {
            atSectionBoundary = typeof paginator.start === 'number' ? paginator.start <= 0 : true;
          }
        } else {
          if (dir > 0) {
            atSectionBoundary =
              typeof paginator.page === 'number' && typeof paginator.pages === 'number'
                ? paginator.page >= paginator.pages - 2
                : true;
          } else {
            atSectionBoundary = typeof paginator.page === 'number' ? paginator.page <= 1 : true;
          }
        }

        if (atSectionBoundary) {
          const adj = findAdjacentLinearSection(book, currentIndex, dir);
          if (adj === null) {
            return null;
          }
          if (isSectionFixed(adj)) {
            await navigateToTarget({ index: adj });
            return getPosition();
          }
        }
      }
    }

    if (!currentIsFixed && getActiveLayout() === 'paginated') {
      const paginator = rendererEl as Paginator & { readonly atStart?: boolean; readonly atEnd?: boolean };
      if (dir > 0 && paginator.atEnd) {
        return null;
      }
      if (dir < 0 && paginator.atStart) {
        return null;
      }
    }
    if (dir > 0) {
      await rendererEl.next();
    } else {
      await rendererEl.prev();
    }
    return getPosition();
  };

  const nextPage = (): Promise<BookPosition | null> => stepPage(1);
  const previousPage = (): Promise<BookPosition | null> => stepPage(-1);

  return {
    goToSection,
    goToHref,
    goToCfi,
    goToCharacterOffset,
    nextSection,
    previousSection,
    nextPage,
    previousPage,
  };
}
