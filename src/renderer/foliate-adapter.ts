import {
  DEFAULT_FIXED_LAYOUT_ZOOM,
  FIXED_LAYOUT_ZOOM_MAX,
  FIXED_LAYOUT_ZOOM_MIN,
  type BookPosition,
  type BookRenderer,
  type BookSession,
  type BookSource,
  type ContentKeydownHandler,
  type FixedLayoutZoom,
  type FootnoteActivateHandler,
  type OpenBookOptions,
  type PageProgressionDirection,
  type ReadingLayout,
  type ReadingTheme,
  type ReadingTypography,
  type RenditionOrientation,
} from './contract';
import { closeFoliateSession, mountFoliateView, type FoliateRendererElement } from './foliate-lifecycle';
import { inspectEpubMetadata, loadValidatedEpub } from './foliate-loader';
import { createNavigationController } from './foliate-navigation';
import { createPositionTracker } from './foliate-position';
import type { FoliateRollMode } from './foliate-roll';
import { createScrollController } from './foliate-scroll';
import { createSearchController } from './foliate-search';
import {
  buildReaderContentStyles,
  createReaderStylesManager,
  FIXED_LAYOUT_CONTENT_STYLES,
  getPaginatorMarginAttributes,
  normalizeTheme,
  normalizeTypography,
} from './foliate-styles';

export { inspectEpubMetadata };

export type NormalizedRenditionFlow = 'paginated' | 'scrolled-doc' | 'scrolled-continuous' | 'auto';

export function normalizeRenditionFlow(value: unknown): NormalizedRenditionFlow {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'paginated' || normalized === 'scrolled-doc' || normalized === 'scrolled-continuous') {
      return normalized;
    }
  }
  return 'auto';
}

export function normalizeRenditionOrientation(value: unknown): RenditionOrientation {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'landscape' || normalized === 'portrait') {
      return normalized;
    }
  }
  return 'auto';
}

export function normalizeFixedLayoutZoom(zoom: FixedLayoutZoom): FixedLayoutZoom {
  if (zoom === 'fit-page' || zoom === 'fit-width') {
    return zoom;
  }
  if (typeof zoom === 'number' && Number.isFinite(zoom)) {
    const clamped = Math.min(FIXED_LAYOUT_ZOOM_MAX, Math.max(FIXED_LAYOUT_ZOOM_MIN, zoom));
    return Math.round(clamped * 100) / 100;
  }
  return DEFAULT_FIXED_LAYOUT_ZOOM;
}

export interface FoliateRendererOptions {
  /** Container element where the foliate-js renderer custom element will be mounted. */
  readonly container?: HTMLElement;
  /** Optional callback invoked when the active reading position changes. */
  readonly onPositionChange?: (position: BookPosition) => void;
  /** Optional callback invoked for unhandled keydown events inside rendered chapter iframes. */
  readonly onContentKeydown?: ContentKeydownHandler;
  /** Optional callback invoked when a footnote or endnote reference is activated inside chapter content. */
  readonly onFootnoteActivate?: FootnoteActivateHandler;
}

/**
 * Concrete Katha BookRenderer adapter backed by the vendored foliate-js snapshot.
 */
export class FoliateBookRenderer implements BookRenderer {
  readonly engineName = 'foliate-js';
  private readonly container: HTMLElement | undefined;
  private readonly onPositionChange: ((position: BookPosition) => void) | undefined;
  private readonly onContentKeydown: ContentKeydownHandler | undefined;
  private readonly onFootnoteActivate: FootnoteActivateHandler | undefined;

  constructor(options?: FoliateRendererOptions) {
    this.container = options?.container;
    this.onPositionChange = options?.onPositionChange;
    this.onContentKeydown = options?.onContentKeydown;
    this.onFootnoteActivate = options?.onFootnoteActivate;
  }

  async open(source: BookSource, options?: OpenBookOptions): Promise<BookSession> {
    const { book, closeZip, metadata, sections, toc } = await loadValidatedEpub(source);

    const initialIndex = Math.min(
      Math.max(0, options?.initialPosition?.sectionIndex ?? 0),
      sections.length - 1,
    );

    const initialPosition: BookPosition = {
      sectionIndex: initialIndex,
      characterOffset: options?.initialPosition?.characterOffset ?? 0,
      ...(options?.initialPosition?.cfi !== undefined ? { cfi: options.initialPosition.cfi } : {}),
    };

    const pageProgressionDirection: PageProgressionDirection = book.dir === 'rtl' ? 'rtl' : 'ltr';
    const isFixedLayout = book.rendition?.layout === 'pre-paginated';
    const isRollLayout = book.rendition?.layout === 'roll';
    const packageFlow = normalizeRenditionFlow(book.rendition?.flow);
    const renditionOrientation: RenditionOrientation = normalizeRenditionOrientation(book.rendition?.orientation);
    const supportsLayoutSwitching = !isFixedLayout && !isRollLayout;
    const supportsTypography = !isFixedLayout && !isRollLayout;
    let activeZoom: FixedLayoutZoom = DEFAULT_FIXED_LAYOUT_ZOOM;
    let activeLayout: ReadingLayout = isFixedLayout
      ? 'paginated'
      : isRollLayout
        ? 'scrolled'
        : options?.layout !== undefined
          ? options.layout
          : packageFlow === 'paginated'
            ? 'paginated'
            : 'scrolled';
    let activeRollMode: FoliateRollMode | null = isFixedLayout
      ? null
      : isRollLayout
        ? 'roll'
        : options?.layout === undefined && packageFlow === 'scrolled-continuous'
          ? 'continuous'
          : null;
    let activeTypography: ReadingTypography = normalizeTypography(options?.typography);
    let activeTheme: ReadingTheme | undefined = normalizeTheme(options?.theme);

    const container = this.container;
    const onContentKeydown = this.onContentKeydown;
    const onFootnoteActivate = this.onFootnoteActivate;
    let closed = false;
    let rendererEl: FoliateRendererElement | null = null;
    let detachContainerKeydown: (() => void) | null = null;
    let layoutSwitchToken = 0;

    const assertOpen = (): void => {
      if (closed) {
        throw new Error('BookSession is closed');
      }
    };

    const getLoadedDocuments = (): Document[] => {
      const loadedDocs: Document[] = [];
      if (rendererEl && 'getContents' in rendererEl && typeof rendererEl.getContents === 'function') {
        for (const item of rendererEl.getContents()) {
          if (item?.doc) {
            loadedDocs.push(item.doc);
          }
        }
      }
      return loadedDocs;
    };

    const styles = createReaderStylesManager(
      isFixedLayout || isRollLayout
        ? FIXED_LAYOUT_CONTENT_STYLES
        : buildReaderContentStyles(activeTypography, activeTheme),
    );

    const scroll = createScrollController({
      getRendererEl: () => rendererEl,
      isClosed: () => closed,
      isFixedLayout,
      getActiveLayout: () => activeLayout,
      assertOpen,
    });

    const positions = createPositionTracker({
      book,
      sections,
      metadata,
      initialPosition,
      getRendererEl: () => rendererEl,
      ...(this.onPositionChange !== undefined ? { onPositionChange: this.onPositionChange } : {}),
      isClosed: () => closed,
      assertOpen,
    });

    const searchController = createSearchController({
      book,
      sections,
      getRendererEl: () => rendererEl,
      isFixedLayout,
      getPosition: positions.getPosition,
      setPosition: positions.setPosition,
      isClosed: () => closed,
      assertOpen,
    });

    if (this.container) {
      const mounted = await mountFoliateView({
        container: this.container,
        book,
        closeZip,
        metadata,
        sections,
        isFixedLayout,
        rollMode: activeRollMode,
        activeLayout,
        initialMargins: activeTypography.margins,
        initialIndex,
        ...(options?.initialPosition !== undefined ? { initialPosition: options.initialPosition } : {}),
        styles,
        scroll,
        ...(this.onContentKeydown !== undefined ? { onContentKeydown: this.onContentKeydown } : {}),
        ...(this.onFootnoteActivate !== undefined ? { onFootnoteActivate: this.onFootnoteActivate } : {}),
        onCreateOverlayer: searchController.handleCreateOverlayer,
        onRelocate: positions.handleRelocate,
        setRendererEl: (el) => {
          rendererEl = el;
        },
        getRendererEl: () => rendererEl,
      });
      rendererEl = mounted.rendererEl;
      detachContainerKeydown = mounted.detachContainerKeydown;
    }

    const navigation = createNavigationController({
      book,
      sections,
      getRendererEl: () => rendererEl,
      isFixedLayout,
      getActiveLayout: () => activeLayout,
      getPosition: positions.getPosition,
      setPosition: positions.setPosition,
      assertOpen,
    });

    return {
      metadata,
      sections,
      toc,
      pageProgressionDirection,
      renditionOrientation,
      supportsLayoutSwitching,
      supportsTypography,
      getZoom(): FixedLayoutZoom {
        assertOpen();
        return activeZoom;
      },
      setZoom(zoom: FixedLayoutZoom): void {
        assertOpen();
        if (!isFixedLayout) {
          return;
        }
        const nextZoom = normalizeFixedLayoutZoom(zoom);
        if (nextZoom === activeZoom) {
          return;
        }
        activeZoom = nextZoom;
        if (rendererEl) {
          rendererEl.setAttribute('zoom', String(activeZoom));
        }
      },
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
        if (rendererEl && activeRollMode !== null && container) {
          const targetContainer = container;
          const previousRenderer = rendererEl;
          const currentPos = positions.getPosition();
          activeRollMode = null;
          layoutSwitchToken += 1;
          const switchToken = layoutSwitchToken;
          detachContainerKeydown?.();
          detachContainerKeydown = null;
          try {
            previousRenderer.destroy();
          } catch {
            // Ignore cleanup errors on already-detached elements
          }
          previousRenderer.remove();
          rendererEl = null;
          void mountFoliateView({
            container: targetContainer,
            book,
            closeZip,
            metadata,
            sections,
            isFixedLayout: false,
            rollMode: null,
            activeLayout: layout,
            initialMargins: activeTypography.margins,
            initialIndex: currentPos.sectionIndex,
            initialPosition: currentPos,
            styles,
            scroll,
            ...(onContentKeydown !== undefined ? { onContentKeydown } : {}),
            ...(onFootnoteActivate !== undefined ? { onFootnoteActivate } : {}),
            onCreateOverlayer: searchController.handleCreateOverlayer,
            onRelocate: positions.handleRelocate,
            setRendererEl: (el) => {
              if (!closed && switchToken === layoutSwitchToken) {
                rendererEl = el;
              }
            },
            getRendererEl: () => rendererEl,
          }).then((mounted) => {
            if (closed || switchToken !== layoutSwitchToken) {
              try {
                mounted.rendererEl.destroy();
              } catch {
                // Ignore cleanup errors
              }
              mounted.rendererEl.remove();
              mounted.detachContainerKeydown?.();
              return;
            }
            rendererEl = mounted.rendererEl;
            detachContainerKeydown = mounted.detachContainerKeydown;
            if (layout === 'paginated') {
              positions.refreshBoundaries();
            }
          });
          return;
        }
        if (rendererEl) {
          rendererEl.setAttribute('flow', layout);
        }
        if (layout === 'paginated') {
          positions.refreshBoundaries();
        }
      },
      currentTypography(): ReadingTypography {
        assertOpen();
        return { ...activeTypography };
      },
      setTypography(update: Partial<ReadingTypography>): void {
        assertOpen();
        if (!supportsTypography) {
          return;
        }
        const nextTypography = normalizeTypography(update, activeTypography);
        const changed =
          nextTypography.fontFamily !== activeTypography.fontFamily ||
          nextTypography.fontSize !== activeTypography.fontSize ||
          nextTypography.lineHeight !== activeTypography.lineHeight ||
          nextTypography.margins !== activeTypography.margins;
        if (!changed) {
          return;
        }
        const marginsChanged = nextTypography.margins !== activeTypography.margins;
        activeTypography = nextTypography;

        styles.updateStyles(buildReaderContentStyles(activeTypography, activeTheme), getLoadedDocuments());

        if (marginsChanged && rendererEl) {
          const marginAttrs = getPaginatorMarginAttributes(activeTypography.margins);
          rendererEl.setAttribute('margin', marginAttrs.margin);
          rendererEl.setAttribute('max-inline-size', marginAttrs.maxInlineSize);
        }
      },
      currentTheme(): ReadingTheme | undefined {
        assertOpen();
        return activeTheme;
      },
      setTheme(theme: ReadingTheme | undefined): void {
        assertOpen();
        const nextTheme = normalizeTheme(theme);
        if (nextTheme === activeTheme) {
          return;
        }
        activeTheme = nextTheme;
        if (isFixedLayout || isRollLayout) {
          return;
        }
        styles.updateStyles(buildReaderContentStyles(activeTypography, activeTheme), getLoadedDocuments());
      },
      currentPosition(): BookPosition {
        assertOpen();
        return positions.getPosition();
      },
      goToSection: navigation.goToSection,
      goToHref: navigation.goToHref,
      goToCfi: navigation.goToCfi,
      nextSection: navigation.nextSection,
      previousSection: navigation.previousSection,
      nextPage: navigation.nextPage,
      previousPage: navigation.previousPage,
      scrollBy: scroll.scrollBy,
      scrollPage: scroll.scrollPage,
      scrollToEdge: scroll.scrollToEdge,
      readPrefixText: positions.readPrefixText,
      readSnippetAt: positions.readSnippetAt,
      readSectionSentences: positions.readSectionSentences,
      search: searchController.search,
      goToSearchMatch: searchController.goToSearchMatch,
      clearSearchHighlights: () => {
        if (!closed) {
          searchController.clearSearchHighlights();
        }
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        searchController.destroy();
        await closeFoliateSession({
          getRendererEl: () => rendererEl,
          setRendererEl: (el) => {
            rendererEl = el;
          },
          detachContainerKeydown: () => {
            detachContainerKeydown?.();
            detachContainerKeydown = null;
          },
          book,
          styles,
          closeZip,
        });
      },
    };
  }
}
