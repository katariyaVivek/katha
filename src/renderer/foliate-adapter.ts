import {
  extractPrefixText,
  type BookMetadata,
  type BookPosition,
  type BookRenderer,
  type BookSession,
  type BookSource,
  type OpenBookOptions,
  type PrefixText,
  type ReadingLayout,
  type ScrollDirection,
  type ScrollEdge,
  type ScrollOptions,
  type SectionInfo,
  type TocItem,
} from './contract';
import { attachSecurityTransforms } from './sanitizer';
import { buildSentencePosition } from './sentence-anchor';
import { UnsafeEpubArchiveError, validateEntryName, validateEpubArchive } from './zip-validator';
import {
  EPUB,
  type FoliateContributor,
  type FoliateLoader,
  type FoliateMetadata,
  type FoliateTocItem,
} from './vendor/foliate-js/epub.js';
import type { FixedLayout } from './vendor/foliate-js/fixed-layout.js';
import type { Paginator } from './vendor/foliate-js/paginator.js';

const READER_CONTENT_STYLES = `
:root {
  color-scheme: light dark;
}
html, body {
  margin: 0;
  padding: 0;
}
body {
  font-family: Georgia, 'Iowan Old Style', serif;
  line-height: 1.65;
  color: #1f1b16;
  background: transparent;
  padding: 0.75rem 1rem 2rem;
  overflow-wrap: anywhere;
}
img, svg, video {
  max-width: 100%;
  height: auto;
}
:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
@media (prefers-color-scheme: dark) {
  body {
    color: #ece6dc;
  }
}
@media (prefers-contrast: more) {
  body {
    color: #000000;
    background: #ffffff;
  }
}
@media (prefers-contrast: more) and (prefers-color-scheme: dark) {
  body {
    color: #ffffff;
    background: #000000;
  }
}
@media (forced-colors: active) {
  body {
    color: CanvasText;
    background: Canvas;
  }
  :focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const KEYBOARD_SCROLL_STEP_PX = 60;

const EDITABLE_OR_BUTTON_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'summary',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="spinbutton"]',
  '[role="slider"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="tab"]',
].join(', ');

function isElementNode(target: EventTarget | null): target is Element {
  return (
    target !== null &&
    typeof target === 'object' &&
    'nodeType' in target &&
    (target as { nodeType?: unknown }).nodeType === 1
  );
}

function isInteractiveScrollConsumer(target: EventTarget | null): boolean {
  if (!isElementNode(target)) {
    return false;
  }
  const htmlTarget = target as HTMLElement;
  if (htmlTarget.isContentEditable === true) {
    return true;
  }
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SUMMARY') {
    return true;
  }
  if (typeof target.closest === 'function' && target.closest(EDITABLE_OR_BUTTON_SELECTOR) !== null) {
    return true;
  }
  return false;
}

async function sourceToBytes(source: BookSource): Promise<Uint8Array> {
  if (source instanceof Blob) {
    const buffer = await source.arrayBuffer();
    return new Uint8Array(buffer);
  }
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source);
  }
  return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
}

function formatLanguageMap(value: string | Record<string, string> | undefined): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (value && typeof value === 'object') {
    const first = Object.values(value).find((v) => typeof v === 'string' && v.trim().length > 0);
    return first?.trim();
  }
  return undefined;
}

function normalizeContributorName(item: string | FoliateContributor): string | undefined {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return formatLanguageMap(item.name);
}

function normalizeMetadata(raw: FoliateMetadata | undefined): BookMetadata {
  const title = formatLanguageMap(raw?.title) ?? 'Untitled Book';

  const rawAuthors = raw?.author;
  const authorList = Array.isArray(rawAuthors)
    ? rawAuthors
    : rawAuthors !== undefined
      ? [rawAuthors]
      : [];
  const authors = authorList
    .map(normalizeContributorName)
    .filter((name): name is string => name !== undefined);

  const rawLang = raw?.language;
  const language = Array.isArray(rawLang)
    ? rawLang.find((l) => typeof l === 'string' && l.trim().length > 0)?.trim()
    : typeof rawLang === 'string' && rawLang.trim().length > 0
      ? rawLang.trim()
      : undefined;

  return {
    title,
    authors,
    ...(language !== undefined ? { language } : {}),
  };
}

function normalizeTocLabel(label: string | undefined): string {
  if (typeof label !== 'string') return '';
  return label.replace(/\s+/g, ' ').trim();
}

function normalizeTocHref(href: string | null | undefined): string | null {
  if (typeof href !== 'string') return null;
  const trimmed = href.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function stripHrefFragment(href: string): string {
  const base = href.split('#')[0] ?? href;
  try {
    return decodeURI(base);
  } catch {
    return base;
  }
}

function normalizeTocTree(items: readonly FoliateTocItem[] | undefined): TocItem[] {
  if (!items || items.length === 0) return [];

  const result: TocItem[] = [];
  for (const item of items) {
    const label = normalizeTocLabel(item.label);
    const href = normalizeTocHref(item.href);
    const subitems = normalizeTocTree(item.subitems ?? undefined);

    if (label.length === 0 && href === null) {
      if (subitems.length > 0) {
        result.push(...subitems);
      }
      continue;
    }

    result.push({
      label: label.length > 0 ? label : (href ?? 'Untitled section'),
      href,
      subitems,
    });
  }
  return result;
}

function buildFallbackSpineToc(sections: readonly SectionInfo[]): TocItem[] {
  const linearSections = sections.filter((section) => section.linear);
  const sourceSections = linearSections.length > 0 ? linearSections : sections;
  return sourceSections.map((section, idx) => ({
    label: section.title && section.title.trim().length > 0 ? section.title.trim() : `Section ${idx + 1}`,
    href: section.href,
    subitems: [],
  }));
}

function flattenTocLabels(toc: readonly TocItem[]): Map<string, string> {
  const map = new Map<string, string>();
  const visit = (items: readonly TocItem[]): void => {
    for (const item of items) {
      if (item.href && item.label) {
        const cleanHref = stripHrefFragment(item.href);
        if (!map.has(cleanHref)) {
          map.set(cleanHref, item.label);
        }
      }
      if (item.subitems.length > 0) {
        visit(item.subitems);
      }
    }
  };
  visit(toc);
  return map;
}

const archiveTextDecoder = new TextDecoder('utf-8', { fatal: false });

function createValidatedArchiveLoader(
  entries: ReadonlyMap<string, Uint8Array>,
): FoliateLoader & { close: () => Promise<void> } {
  let archiveEntries: ReadonlyMap<string, Uint8Array> | null = entries;

  const lookupEntry = (name: string): Uint8Array | undefined => {
    if (!archiveEntries) return undefined;
    const direct = archiveEntries.get(name);
    if (direct !== undefined) return direct;
    const check = validateEntryName(name);
    if (check.normalized !== null) {
      return archiveEntries.get(check.normalized);
    }
    return undefined;
  };

  const loadText = async (name: string): Promise<string | null> => {
    const data = lookupEntry(name);
    if (data === undefined) return null;
    return archiveTextDecoder.decode(data);
  };

  const loadBlob = async (name: string, type?: string): Promise<Blob | null> => {
    const data = lookupEntry(name);
    if (data === undefined) return null;
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    return new Blob([copy], type ? { type } : undefined);
  };

  const getSize = (name: string): number => lookupEntry(name)?.byteLength ?? 0;

  return {
    loadText,
    loadBlob,
    getSize,
    close: async () => {
      archiveEntries = null;
    },
  };
}

async function loadValidatedEpub(source: BookSource): Promise<{
  book: EPUB;
  closeZip: () => Promise<void>;
  metadata: BookMetadata;
  sections: SectionInfo[];
  toc: TocItem[];
}> {
  const bytes = await sourceToBytes(source);

  // Layer 1: Single-parser ZIP validation and inflation (SEC-03, SEC-04).
  // Validated entries are served directly to foliate-js without invoking zip.js.
  const validation = await validateEpubArchive(bytes);
  if (!validation.ok) {
    throw new UnsafeEpubArchiveError(validation.violations);
  }

  const loader = createValidatedArchiveLoader(validation.entries);
  try {
    const book = await new EPUB(loader).init();

    // Layers 2 & 3: Hook book.transformTarget for DOM/CSS sanitization and per-document CSP
    // before any chapter or subresource blob: URL is created (SEC-01, SEC-02).
    const spineHrefs = new Set(book.sections.map((section) => section.id));
    const securityTransforms = attachSecurityTransforms(book.transformTarget, { spineHrefs });
    const originalDestroy = book.destroy.bind(book);
    book.destroy = () => {
      securityTransforms.revokeBlobUrls();
      originalDestroy();
    };

    const metadata = normalizeMetadata(book.metadata);
    const normalizedToc = normalizeTocTree(book.toc);
    const tocLabels = flattenTocLabels(normalizedToc);
    const sections: SectionInfo[] = book.sections.map((section, index) => {
      const label = tocLabels.get(stripHrefFragment(section.id));
      return {
        index,
        id: section.id,
        href: section.id,
        ...(label !== undefined ? { title: label } : {}),
        linear: section.linear !== 'no',
      };
    });

    if (sections.length === 0) {
      book.destroy();
      await loader.close();
      throw new Error('EPUB contains no readable spine sections.');
    }

    const toc = normalizedToc.length > 0 ? normalizedToc : buildFallbackSpineToc(sections);

    return { book, closeZip: loader.close, metadata, sections, toc };
  } catch (err) {
    await loader.close().catch(() => {});
    throw err;
  }
}

/**
 * Validates an EPUB archive and extracts its publication metadata without mounting a reader view.
 */
export async function inspectEpubMetadata(source: BookSource): Promise<BookMetadata> {
  const { book, closeZip, metadata } = await loadValidatedEpub(source);
  try {
    return metadata;
  } finally {
    book.destroy();
    await closeZip().catch(() => {});
  }
}

export interface FoliateRendererOptions {
  /** Container element where the foliate-js renderer custom element will be mounted. */
  readonly container?: HTMLElement;
  /** Optional callback invoked when the active reading position changes. */
  readonly onPositionChange?: (position: BookPosition) => void;
}

/**
 * Concrete Katha BookRenderer adapter backed by the vendored foliate-js snapshot.
 */
export class FoliateBookRenderer implements BookRenderer {
  readonly engineName = 'foliate-js';
  private readonly container: HTMLElement | undefined;
  private readonly onPositionChange: ((position: BookPosition) => void) | undefined;

  constructor(options?: FoliateRendererOptions) {
    this.container = options?.container;
    this.onPositionChange = options?.onPositionChange;
  }

  async open(source: BookSource, options?: OpenBookOptions): Promise<BookSession> {
    const { book, closeZip, metadata, sections, toc } = await loadValidatedEpub(source);

    const initialIndex = Math.min(
      Math.max(0, options?.initialPosition?.sectionIndex ?? 0),
      sections.length - 1,
    );

    let position: BookPosition = {
      sectionIndex: initialIndex,
      characterOffset: options?.initialPosition?.characterOffset ?? 0,
      ...(options?.initialPosition?.cfi !== undefined ? { cfi: options.initialPosition.cfi } : {}),
    };

    const isFixedLayout = book.rendition?.layout === 'pre-paginated';
    const supportsLayoutSwitching = !isFixedLayout;
    let activeLayout: ReadingLayout = isFixedLayout
      ? 'paginated'
      : options?.layout === 'paginated'
        ? 'paginated'
        : 'scrolled';

    let closed = false;
    let rendererEl: Paginator | FixedLayout | null = null;
    let readerStylesBlobUrl: string | null = null;
    let detachContainerKeydown: (() => void) | null = null;
    const sectionTextCache = new Map<number, string>();

    const revokeReaderStylesBlobUrl = (): void => {
      if (readerStylesBlobUrl) {
        try {
          URL.revokeObjectURL(readerStylesBlobUrl);
        } catch {
          // Ignore already-revoked blob URL
        }
        readerStylesBlobUrl = null;
      }
    };

    const injectReaderStylesLink = (doc: Document): void => {
      if (!readerStylesBlobUrl || !doc.head || typeof doc.createElementNS !== 'function') {
        return;
      }
      if (typeof doc.head.querySelector === 'function' && doc.head.querySelector('link[data-katha-reader-styles]')) {
        return;
      }
      const link = doc.createElementNS('http://www.w3.org/1999/xhtml', 'link');
      link.setAttribute('rel', 'stylesheet');
      link.setAttribute('href', readerStylesBlobUrl);
      link.setAttribute('data-katha-reader-styles', 'true');

      // Insert after any leading CSP <meta> tag so author stylesheets can override base defaults
      const firstChild = doc.head.firstChild;
      const isLeadingCspMeta =
        firstChild !== null &&
        firstChild.nodeType === 1 &&
        (firstChild as Element).localName?.toLowerCase() === 'meta' &&
        ((firstChild as Element).getAttribute('http-equiv') ?? '').trim().toLowerCase() === 'content-security-policy';

      if (isLeadingCspMeta) {
        doc.head.insertBefore(link, firstChild.nextSibling);
      } else {
        doc.head.insertBefore(link, firstChild);
      }
    };

    const assertOpen = (): void => {
      if (closed) {
        throw new Error('BookSession is closed');
      }
    };

    const runPaginatorScroll = (options: {
      readonly delta?: number;
      readonly page?: number;
      readonly edge?: ScrollEdge;
      readonly instant?: boolean;
    }): boolean => {
      if (closed || isFixedLayout || activeLayout !== 'scrolled' || !rendererEl) {
        return false;
      }
      const paginator = rendererEl as Paginator;
      if (typeof paginator.scrollContent !== 'function') {
        return false;
      }
      return paginator.scrollContent(options);
    };

    const scrollBy = (delta: number, scrollOptions?: ScrollOptions): boolean => {
      assertOpen();
      if (!Number.isFinite(delta) || delta === 0) {
        return false;
      }
      return runPaginatorScroll({
        delta,
        ...(scrollOptions?.instant !== undefined ? { instant: scrollOptions.instant } : {}),
      });
    };

    const scrollPage = (direction: ScrollDirection, scrollOptions?: ScrollOptions): boolean => {
      assertOpen();
      return runPaginatorScroll({
        page: direction === 'forward' ? 1 : -1,
        ...(scrollOptions?.instant !== undefined ? { instant: scrollOptions.instant } : {}),
      });
    };

    const scrollToEdge = (edge: ScrollEdge, scrollOptions?: ScrollOptions): boolean => {
      assertOpen();
      return runPaginatorScroll({
        edge,
        ...(scrollOptions?.instant !== undefined ? { instant: scrollOptions.instant } : {}),
      });
    };

    const handleScrollKeydown = (event: KeyboardEvent): void => {
      if (closed || isFixedLayout || activeLayout !== 'scrolled') {
        return;
      }
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) {
        return;
      }
      if (isInteractiveScrollConsumer(event.target)) {
        return;
      }

      const key = event.key;
      let handled = false;
      if (key === ' ' || key === 'Spacebar') {
        handled = scrollPage(event.shiftKey ? 'backward' : 'forward');
      } else if (!event.shiftKey) {
        if (key === 'PageDown') {
          handled = scrollPage('forward');
        } else if (key === 'PageUp') {
          handled = scrollPage('backward');
        } else if (key === 'ArrowDown') {
          handled = scrollBy(KEYBOARD_SCROLL_STEP_PX);
        } else if (key === 'ArrowUp') {
          handled = scrollBy(-KEYBOARD_SCROLL_STEP_PX);
        } else if (key === 'Home') {
          handled = scrollToEdge('start');
        } else if (key === 'End') {
          handled = scrollToEdge('end');
        }
      }

      if (handled) {
        event.preventDefault();
      }
    };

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

    if (this.container) {
      const resolveFrameTitle = (index: number | undefined, doc: Document): string => {
        const candidates = [
          index !== undefined ? sections[index]?.title : undefined,
          doc.title,
          metadata.title,
          'Book content',
        ];
        for (const candidate of candidates) {
          if (typeof candidate === 'string') {
            const trimmed = candidate.trim();
            if (trimmed.length > 0) {
              return trimmed;
            }
          }
        }
        return 'Book content';
      };

      if (isFixedLayout) {
        await import('./vendor/foliate-js/fixed-layout.js');
        rendererEl = document.createElement('foliate-fxl') as FixedLayout;
      } else {
        await import('./vendor/foliate-js/paginator.js');
        const paginator = document.createElement('foliate-paginator') as Paginator;
        paginator.setAttribute('flow', activeLayout);
        readerStylesBlobUrl = URL.createObjectURL(new Blob([READER_CONTENT_STYLES], { type: 'text/css' }));
        paginator.setFrameTitle(metadata.title);
        rendererEl = paginator;
      }

      rendererEl.classList.add('katha-foliate-view');

      rendererEl.addEventListener('load', (event) => {
        const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail;
        const doc = detail?.doc;
        if (!doc) return;

        if (!isFixedLayout) {
          injectReaderStylesLink(doc);
        }

        if (rendererEl && 'setFrameTitle' in rendererEl) {
          rendererEl.setFrameTitle(resolveFrameTitle(detail.index, doc));
        }

        // Route vertical/flow scroll keys from inside the chapter iframe through the adapter
        doc.addEventListener('keydown', handleScrollKeydown);

        // Prevent links inside rendered chapters from navigating away or opening popups
        doc.addEventListener('click', (clickEvent) => {
          const target = clickEvent.target;
          if (!isElementNode(target) || typeof target.closest !== 'function') return;
          const anchor = target.closest('a[href]');
          if (!anchor) return;
          clickEvent.preventDefault();
          const rawHref = anchor.getAttribute('href') ?? '';
          if (rawHref.length === 0 || book.isExternal?.(rawHref)) {
            return;
          }
          const section = detail.index !== undefined ? book.sections[detail.index] : undefined;
          const resolvedHref = section?.resolveHref?.(rawHref) ?? rawHref;
          const navTarget = book.resolveHref?.(resolvedHref);
          if (navTarget && rendererEl) {
            void rendererEl.goTo(navTarget);
          }
        });
      });

      rendererEl.addEventListener('relocate', (event) => {
        if (closed) return;
        const detail = (event as CustomEvent<{ index?: number; range?: Range | null }>).detail;
        if (typeof detail?.index === 'number' && detail.index >= 0 && detail.index < sections.length) {
          position = buildSentencePosition(
            detail.index,
            book.sections[detail.index]?.cfi,
            detail.range,
            metadata.language,
          );
          this.onPositionChange?.(position);
        }
      });

      const resolveInitialTarget = (): { index: number; anchor?: (doc: Document) => Element | Range | number } => {
        const rawCfi = options?.initialPosition?.cfi;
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
      };

      this.container.replaceChildren(rendererEl);
      if (typeof this.container.addEventListener === 'function') {
        const containerEl = this.container;
        containerEl.addEventListener('keydown', handleScrollKeydown);
        detachContainerKeydown = () => {
          if (typeof containerEl.removeEventListener === 'function') {
            containerEl.removeEventListener('keydown', handleScrollKeydown);
          }
        };
      }
      try {
        rendererEl.open(book);
        const initialTarget = resolveInitialTarget();
        try {
          await rendererEl.goTo(initialTarget);
        } catch (goToErr) {
          if (initialTarget.anchor !== undefined) {
            await rendererEl.goTo({ index: initialIndex });
          } else {
            throw goToErr;
          }
        }
      } catch (err) {
        detachContainerKeydown?.();
        detachContainerKeydown = null;
        revokeReaderStylesBlobUrl();
        book.destroy();
        await closeZip().catch(() => {});
        throw err;
      }
    }

    const onPositionChange = this.onPositionChange;

    const goToSection = async (sectionIndex: number): Promise<BookPosition> => {
      assertOpen();
      if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= sections.length) {
        throw new RangeError(`Invalid section index: ${sectionIndex}`);
      }
      if (rendererEl) {
        const prevPosition = position;
        await rendererEl.goTo({ index: sectionIndex });
        if (position !== prevPosition && position.sectionIndex === sectionIndex) {
          return position;
        }
      }
      const sectionCfi = book.sections[sectionIndex]?.cfi;
      position = {
        sectionIndex,
        characterOffset: 0,
        ...(sectionCfi !== undefined ? { cfi: sectionCfi } : {}),
      };
      onPositionChange?.(position);
      return position;
    };

    const resolveHrefTarget = (
      rawHref: string,
    ): { index: number; anchor?: (doc: Document) => Element | Range | number } | null => {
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
              if (typeof doc.querySelector === 'function' && typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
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
    };

    const goToHref = async (href: string): Promise<BookPosition | null> => {
      assertOpen();
      const target = resolveHrefTarget(href);
      if (!target) {
        return null;
      }
      if (rendererEl) {
        const prevPosition = position;
        await rendererEl.goTo(target);
        if (position !== prevPosition && position.sectionIndex === target.index) {
          return position;
        }
      }
      const sectionCfi = book.sections[target.index]?.cfi;
      position = {
        sectionIndex: target.index,
        characterOffset: 0,
        ...(sectionCfi !== undefined ? { cfi: sectionCfi } : {}),
      };
      onPositionChange?.(position);
      return position;
    };

    const nextSection = async (): Promise<BookPosition | null> => {
      assertOpen();
      if (position.sectionIndex + 1 >= sections.length) {
        return null;
      }
      return goToSection(position.sectionIndex + 1);
    };

    const previousSection = async (): Promise<BookPosition | null> => {
      assertOpen();
      if (position.sectionIndex <= 0) {
        return null;
      }
      return goToSection(position.sectionIndex - 1);
    };

    return {
      metadata,
      sections,
      toc,
      supportsLayoutSwitching,
      currentLayout(): ReadingLayout {
        assertOpen();
        return activeLayout;
      },
      setLayout(layout: ReadingLayout): void {
        assertOpen();
        if (!supportsLayoutSwitching || activeLayout === layout) {
          return;
        }
        activeLayout = layout;
        if (rendererEl) {
          rendererEl.setAttribute('flow', layout);
        }
      },
      currentPosition(): BookPosition {
        assertOpen();
        return position;
      },
      goToSection,
      goToHref,
      nextSection,
      previousSection,
      async nextPage(): Promise<BookPosition | null> {
        assertOpen();
        if (!rendererEl) {
          return nextSection();
        }
        if (!isFixedLayout && activeLayout === 'paginated') {
          const paginator = rendererEl as Paginator & { readonly atEnd?: boolean };
          if (paginator.atEnd) {
            return null;
          }
        }
        await rendererEl.next();
        return position;
      },
      async previousPage(): Promise<BookPosition | null> {
        assertOpen();
        if (!rendererEl) {
          return previousSection();
        }
        if (!isFixedLayout && activeLayout === 'paginated') {
          const paginator = rendererEl as Paginator & { readonly atStart?: boolean };
          if (paginator.atStart) {
            return null;
          }
        }
        await rendererEl.prev();
        return position;
      },
      scrollBy,
      scrollPage,
      scrollToEdge,
      async readPrefixText(upTo?: BookPosition): Promise<PrefixText> {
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
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        detachContainerKeydown?.();
        detachContainerKeydown = null;
        if (rendererEl) {
          try {
            rendererEl.destroy();
          } catch {
            // Ignore cleanup errors on already-detached elements
          }
          rendererEl.remove();
          rendererEl = null;
        }
        book.destroy();
        revokeReaderStylesBlobUrl();
        await closeZip().catch(() => {});
      },
    };
  }
}
