import {
  DEFAULT_FIXED_LAYOUT_ZOOM,
  FIXED_LAYOUT_ZOOM_MAX,
  FIXED_LAYOUT_ZOOM_MIN,
  type BookPosition,
  type BookRenderer,
  type BookSession,
  type BookSource,
  type CharacterNameActivateHandler,
  type ContentKeydownHandler,
  type ContentTapZoneHandler,
  type ExternalLinkActivateHandler,
  type FixedLayoutZoom,
  type FootnoteActivateHandler,
  type OpenBookOptions,
  type PageProgressionDirection,
  type ReadAloudHighlightStyle,
  type ReadingLayout,
  type ReadingTheme,
  type ReadingTypography,
  type RenditionOrientation,
  type TextSelectionChangeHandler,
} from './contract';
import { createCharacterNamesController } from './foliate-character-names';
import { createHighlightsController } from './foliate-highlights';
import {
  analyzeBookLayouts,
  closeFoliateSession,
  getEffectiveSectionLayout,
  mountFoliateView,
  unmountFoliateView,
  type FoliateEngineKind,
  type FoliateRendererElement,
} from './foliate-lifecycle';
import { inspectEpubMetadata, loadValidatedEpub } from './foliate-loader';
import { createMediaOverlayController } from './foliate-media-overlay';
import { createNavigationController } from './foliate-navigation';
import {
  createPositionTracker,
  type RelocateDetail,
  type ResolvedNavigationTarget,
} from './foliate-position';
import { createReadAloudHighlightController } from './foliate-read-aloud';
import type { FoliateRollMode } from './foliate-roll';
import { createScrollController } from './foliate-scroll';
import { createSearchController, type CreateOverlayerDetail } from './foliate-search';
import { createSemanticsController } from './foliate-semantics';
import { Overlayer } from './vendor/foliate-js/overlayer.js';
import {
  buildFixedLayoutContentStyles,
  buildReaderContentStyles,
  createReaderStylesManager,
  getPaginatorMarginAttributes,
  isNarrowReaderViewport,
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
  /** Optional callback invoked for paginated tap zones or horizontal swipes inside chapter iframes. */
  readonly onContentTapZone?: ContentTapZoneHandler;
  /** Optional callback invoked when a footnote or endnote reference is activated inside chapter content. */
  readonly onFootnoteActivate?: FootnoteActivateHandler;
  /** Optional callback invoked when an allowed external link (`http:`, `https:`, or `mailto:`) is activated inside chapter content. */
  readonly onExternalLinkActivate?: ExternalLinkActivateHandler;
  /** Optional callback invoked when the active text selection inside chapter content changes. */
  readonly onTextSelectionChange?: TextSelectionChangeHandler;
  /** Optional callback invoked when a reader activates an annotated character name in chapter content. */
  readonly onCharacterNameActivate?: CharacterNameActivateHandler;
}

/**
 * Concrete Katha BookRenderer adapter backed by the vendored foliate-js snapshot.
 */
export class FoliateBookRenderer implements BookRenderer {
  readonly engineName = 'foliate-js';
  private readonly container: HTMLElement | undefined;
  private readonly onPositionChange: ((position: BookPosition) => void) | undefined;
  private readonly onContentKeydown: ContentKeydownHandler | undefined;
  private readonly onContentTapZone: ContentTapZoneHandler | undefined;
  private readonly onFootnoteActivate: FootnoteActivateHandler | undefined;
  private readonly onExternalLinkActivate: ExternalLinkActivateHandler | undefined;
  private readonly onTextSelectionChange: TextSelectionChangeHandler | undefined;
  private readonly onCharacterNameActivate: CharacterNameActivateHandler | undefined;

  constructor(options?: FoliateRendererOptions) {
    this.container = options?.container;
    this.onPositionChange = options?.onPositionChange;
    this.onContentKeydown = options?.onContentKeydown;
    this.onContentTapZone = options?.onContentTapZone;
    this.onFootnoteActivate = options?.onFootnoteActivate;
    this.onExternalLinkActivate = options?.onExternalLinkActivate;
    this.onTextSelectionChange = options?.onTextSelectionChange;
    this.onCharacterNameActivate = options?.onCharacterNameActivate;
  }

  async open(source: BookSource, options?: OpenBookOptions): Promise<BookSession> {
    const yieldToMain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    const { book, closeZip, metadata, sections, toc, pageList } = await loadValidatedEpub(source);
    await yieldToMain();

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
    const layoutSummary = analyzeBookLayouts(book);
    const { hasFixedSections, hasReflowSections, isRollLayout, isMixedLayout } = layoutSummary;
    const isUniformFixedLayout = hasFixedSections && !hasReflowSections;
    const packageFlow = normalizeRenditionFlow(book.rendition?.flow);
    const renditionOrientation: RenditionOrientation = normalizeRenditionOrientation(book.rendition?.orientation);
    const supportsLayoutSwitching = hasReflowSections && !isRollLayout;
    const supportsTypography = hasReflowSections && !isRollLayout;
    const isSectionFixed = (sectionIndex: number): boolean =>
      getEffectiveSectionLayout(book, sectionIndex) === 'pre-paginated';

    let userLayoutOverride = options?.layout !== undefined;
    let activeZoom: FixedLayoutZoom = DEFAULT_FIXED_LAYOUT_ZOOM;
    let activeLayout: ReadingLayout = isUniformFixedLayout
      ? 'paginated'
      : isRollLayout
        ? 'scrolled'
        : options?.layout !== undefined
          ? options.layout
          : packageFlow === 'paginated'
            ? 'paginated'
            : packageFlow === 'scrolled-doc' || packageFlow === 'scrolled-continuous'
              ? 'scrolled'
              : book.rendition?.layout === 'pre-paginated'
                ? 'paginated'
                : 'scrolled';
    let activeRollMode: FoliateRollMode | null = isUniformFixedLayout || isMixedLayout
      ? null
      : isRollLayout
        ? 'roll'
        : options?.layout === undefined && packageFlow === 'scrolled-continuous'
          ? 'continuous'
          : null;
    let activeTypography: ReadingTypography = normalizeTypography(options?.typography);
    let activeTheme: ReadingTheme | undefined = normalizeTheme(options?.theme);
    let activeReadAloudHighlightStyle: ReadAloudHighlightStyle =
      options?.readAloudHighlightStyle ?? 'default';

    const getEffectiveReflowLayout = (sectionIndex: number): ReadingLayout => {
      if (!userLayoutOverride) {
        const sectionFlow = normalizeRenditionFlow(book.sections[sectionIndex]?.rendition?.flow);
        if (sectionFlow === 'paginated') {
          return 'paginated';
        }
        if (sectionFlow === 'scrolled-doc' || sectionFlow === 'scrolled-continuous') {
          return 'scrolled';
        }
      }
      return activeLayout;
    };

    const container = this.container;
    const onContentKeydown = this.onContentKeydown;
    const onContentTapZone = this.onContentTapZone;
    const onFootnoteActivate = this.onFootnoteActivate;
    const onExternalLinkActivate = this.onExternalLinkActivate;
    const onTextSelectionChange = this.onTextSelectionChange;
    const onCharacterNameActivate = this.onCharacterNameActivate;
    let closed = false;
    let rendererEl: FoliateRendererElement | null = null;
    let currentEngine: FoliateEngineKind | null = null;
    let detachContainerKeydown: (() => void) | null = null;
    let layoutSwitchToken = 0;
    let lastNarrowMarginState = isNarrowReaderViewport();

    const handleViewportMarginResize = (): void => {
      if (closed || !rendererEl || currentEngine === 'fxl' || isCurrentSectionFixed()) {
        return;
      }
      const nextNarrow = isNarrowReaderViewport();
      if (nextNarrow === lastNarrowMarginState) {
        return;
      }
      lastNarrowMarginState = nextNarrow;
      const marginAttrs = getPaginatorMarginAttributes(activeTypography.margins, nextNarrow);
      rendererEl.setAttribute('margin', marginAttrs.margin);
      rendererEl.setAttribute('max-inline-size', marginAttrs.maxInlineSize);
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', handleViewportMarginResize);
    }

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

    const initialSectionIsFixed = isSectionFixed(initialIndex);
    const styles = createReaderStylesManager(
      initialSectionIsFixed || isRollLayout
        ? buildFixedLayoutContentStyles(activeReadAloudHighlightStyle)
        : buildReaderContentStyles(activeTypography, activeTheme, activeReadAloudHighlightStyle),
    );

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

    const isCurrentSectionFixed = (): boolean => isSectionFixed(positions.getPosition().sectionIndex);

    const scroll = createScrollController({
      getRendererEl: () => rendererEl,
      isClosed: () => closed,
      isFixedLayout: isCurrentSectionFixed,
      getActiveLayout: () => getEffectiveReflowLayout(positions.getPosition().sectionIndex),
      assertOpen,
    });

    let navigateToTarget: ((target: ResolvedNavigationTarget) => Promise<void>) | undefined;

    const searchController = createSearchController({
      book,
      sections,
      getRendererEl: () => rendererEl,
      isFixedLayout: isSectionFixed,
      ...(isMixedLayout
        ? {
            navigateToTarget: async (target: ResolvedNavigationTarget) => {
              if (navigateToTarget) {
                await navigateToTarget(target);
              }
            },
          }
        : {}),
      getPosition: positions.getPosition,
      setPosition: positions.setPosition,
      getTheme: () => activeTheme,
      isClosed: () => closed,
      assertOpen,
    });

    const highlightsController = createHighlightsController({
      book,
      sections,
      metadata,
      getRendererEl: () => rendererEl,
      isFixedLayout: isSectionFixed,
      getPosition: positions.getPosition,
      getTheme: () => activeTheme,
      ...(onTextSelectionChange !== undefined ? { onTextSelectionChange } : {}),
      isClosed: () => closed,
      assertOpen,
    });

    const characterNamesController = createCharacterNamesController({
      ...(onCharacterNameActivate !== undefined ? { onCharacterNameActivate } : {}),
      isClosed: () => closed,
    });

    const handleDocumentLoaded = (doc: Document, sectionIndex: number | undefined): void => {
      highlightsController.handleDocumentLoaded(doc, sectionIndex);
      characterNamesController.handleDocumentLoaded(doc, sectionIndex);
    };

    const handleCreateOverlayer = (detail: CreateOverlayerDetail): void => {
      if (isSectionFixed(detail.index) || closed) {
        return;
      }
      const overlayer = new Overlayer();
      detail.attach(overlayer);
      searchController.attachOverlayer(detail.index, detail.doc, overlayer);
      highlightsController.attachOverlayer(detail.index, detail.doc, overlayer);
    };

    let activeReadAloudPosition: BookPosition | null = null;

    const handleRelocate = (detail: RelocateDetail | undefined): void => {
      if (
        (detail?.reason === 'anchor' || detail?.reason === 'read-aloud') &&
        activeReadAloudPosition !== null
      ) {
        const current = positions.getPosition();
        if (
          detail.index === activeReadAloudPosition.sectionIndex &&
          current.sectionIndex === activeReadAloudPosition.sectionIndex &&
          current.characterOffset === activeReadAloudPosition.characterOffset &&
          current.cfi === activeReadAloudPosition.cfi
        ) {
          const refreshed = positions.refreshBoundaries();
          if (typeof detail.fraction === 'number' && Number.isFinite(detail.fraction)) {
            const sectionFraction = Math.min(1, Math.max(0, detail.fraction));
            positions.setPosition({ ...refreshed, sectionFraction }, false);
          }
          return;
        }
      }
      activeReadAloudPosition = null;
      positions.handleRelocate(detail);
    };

    const readAloudHighlight = createReadAloudHighlightController({
      getRendererEl: () => rendererEl,
      getCurrentEngine: () => currentEngine,
      isClosed: () => closed,
      getSectionCfi: (sectionIndex) => book.sections[sectionIndex]?.cfi,
      getLanguage: () => metadata.language,
      onSentencePosition: (sentencePosition) => {
        if (closed) {
          return;
        }
        activeReadAloudPosition = sentencePosition;
        const current = positions.getPosition();
        const sameSection = current.sectionIndex === sentencePosition.sectionIndex;
        if (
          sameSection &&
          current.characterOffset === sentencePosition.characterOffset &&
          current.cfi === sentencePosition.cfi
        ) {
          return;
        }
        const visibleEndOffset =
          sameSection && current.visibleEndOffset !== undefined
            ? Math.max(sentencePosition.characterOffset, current.visibleEndOffset)
            : undefined;
        positions.setPosition({
          ...sentencePosition,
          ...(visibleEndOffset !== undefined ? { visibleEndOffset } : {}),
          ...(sameSection && current.atStart !== undefined ? { atStart: current.atStart } : {}),
          ...(sameSection && current.atEnd !== undefined ? { atEnd: current.atEnd } : {}),
          ...(sameSection && current.sectionFraction !== undefined
            ? { sectionFraction: current.sectionFraction }
            : {}),
        });
      },
    });
    if (isMixedLayout) {
      const switchToTarget = async (target: ResolvedNavigationTarget): Promise<void> => {
        if (closed || !container) {
          return;
        }
        const targetIsFixed = isSectionFixed(target.index);
        const targetEngine: FoliateEngineKind = targetIsFixed
          ? 'fxl'
          : activeRollMode !== null
            ? 'roll'
            : 'paginator';

        if (rendererEl && currentEngine === targetEngine) {
          if (targetEngine === 'paginator' && !userLayoutOverride) {
            const desiredFlow = getEffectiveReflowLayout(target.index);
            if (rendererEl.getAttribute('flow') !== desiredFlow) {
              rendererEl.setAttribute('flow', desiredFlow);
            }
          }
          await rendererEl.goTo(target);
          return;
        }

        layoutSwitchToken += 1;
        const switchToken = layoutSwitchToken;
        readAloudHighlight.clearHighlight();
        unmountFoliateView({ rendererEl, detachContainerKeydown });
        rendererEl = null;
        detachContainerKeydown = null;
        currentEngine = null;
        searchController.clearAttachedOverlayers();
        highlightsController.clearAttachedOverlayers();

        styles.updateStyles(
          targetIsFixed || isRollLayout
            ? buildFixedLayoutContentStyles(activeReadAloudHighlightStyle)
            : buildReaderContentStyles(activeTypography, activeTheme, activeReadAloudHighlightStyle),
        );

        const targetLayout = targetIsFixed ? 'paginated' : getEffectiveReflowLayout(target.index);
        const mounted = await mountFoliateView({
          container,
          book,
          closeZip,
          metadata,
          sections,
          isFixedLayout: targetIsFixed,
          rollMode: targetIsFixed ? null : activeRollMode,
          activeLayout: targetLayout,
          initialZoom: activeZoom,
          initialMargins: activeTypography.margins,
          initialIndex: target.index,
          initialTarget: target,
          styles,
          scroll,
          ...(onContentKeydown !== undefined ? { onContentKeydown } : {}),
          ...(onFootnoteActivate !== undefined ? { onFootnoteActivate } : {}),
          ...(onExternalLinkActivate !== undefined ? { onExternalLinkActivate } : {}),
          onNavigateTarget: switchToTarget,
          onCreateOverlayer: handleCreateOverlayer,
          onDocumentLoaded: handleDocumentLoaded,
          onRelocate: handleRelocate,
          setRendererEl: (el) => {
            if (!closed && switchToken === layoutSwitchToken) {
              rendererEl = el;
              currentEngine = el ? targetEngine : null;
            }
          },
          getRendererEl: () => rendererEl,
          closeOnError: false,
        });

        if (closed || switchToken !== layoutSwitchToken) {
          unmountFoliateView(mounted);
          return;
        }
        rendererEl = mounted.rendererEl;
        detachContainerKeydown = mounted.detachContainerKeydown;
        currentEngine = targetEngine;
      };
      navigateToTarget = switchToTarget;
    }

    if (this.container) {
      const initialEngine: FoliateEngineKind = initialSectionIsFixed
        ? 'fxl'
        : activeRollMode !== null
          ? 'roll'
          : 'paginator';
      const mounted = await mountFoliateView({
        container: this.container,
        book,
        closeZip,
        metadata,
        sections,
        isFixedLayout: initialSectionIsFixed,
        rollMode: initialSectionIsFixed ? null : activeRollMode,
        activeLayout: initialSectionIsFixed ? 'paginated' : getEffectiveReflowLayout(initialIndex),
        initialZoom: activeZoom,
        initialMargins: activeTypography.margins,
        initialIndex,
        ...(options?.initialPosition !== undefined ? { initialPosition: options.initialPosition } : {}),
        styles,
        scroll,
        ...(this.onContentKeydown !== undefined ? { onContentKeydown: this.onContentKeydown } : {}),
        ...(this.onContentTapZone !== undefined ? { onContentTapZone: this.onContentTapZone } : {}),
        isPaginated: () =>
          isCurrentSectionFixed() || getEffectiveReflowLayout(positions.getPosition().sectionIndex) === 'paginated',
        ...(this.onFootnoteActivate !== undefined ? { onFootnoteActivate: this.onFootnoteActivate } : {}),
        ...(this.onExternalLinkActivate !== undefined ? { onExternalLinkActivate: this.onExternalLinkActivate } : {}),
        ...(navigateToTarget !== undefined ? { onNavigateTarget: navigateToTarget } : {}),
        onCreateOverlayer: handleCreateOverlayer,
        onDocumentLoaded: handleDocumentLoaded,
        onRelocate: handleRelocate,
        setRendererEl: (el) => {
          rendererEl = el;
          currentEngine = el ? initialEngine : null;
        },
        getRendererEl: () => rendererEl,
      });
      rendererEl = mounted.rendererEl;
      detachContainerKeydown = mounted.detachContainerKeydown;
      currentEngine = initialEngine;
      await yieldToMain();
    }

    const navigation = createNavigationController({
      book,
      sections,
      getRendererEl: () => rendererEl,
      isFixedLayout: isSectionFixed,
      isMixedLayout,
      ...(navigateToTarget !== undefined ? { navigateToTarget } : {}),
      getActiveLayout: () => getEffectiveReflowLayout(positions.getPosition().sectionIndex),
      getPosition: positions.getPosition,
      setPosition: positions.setPosition,
      assertOpen,
    });

    const semantics = createSemanticsController({
      book,
      sections,
      getRendererEl: () => rendererEl,
      ...(navigateToTarget !== undefined ? { navigateToTarget } : {}),
      goToHref: navigation.goToHref,
      getPosition: positions.getPosition,
      assertOpen,
    });

    const mediaOverlay = createMediaOverlayController({
      book,
      getRendererEl: () => rendererEl,
      getCurrentEngine: () => currentEngine,
      goToSection: navigation.goToSection,
      isClosed: () => closed,
      ...(metadata.language !== undefined ? { bookLanguage: metadata.language } : {}),
    });
    const hasMediaOverlays = mediaOverlay !== null;

    return {
      metadata,
      sections,
      toc,
      pageList,
      pageProgressionDirection,
      renditionOrientation,
      supportsLayoutSwitching,
      supportsTypography,
      hasMediaOverlays,
      ...(mediaOverlay !== null ? { mediaOverlay } : {}),
      getZoom(): FixedLayoutZoom {
        assertOpen();
        return activeZoom;
      },
      setZoom(zoom: FixedLayoutZoom): void {
        assertOpen();
        if (!hasFixedSections) {
          return;
        }
        const nextZoom = normalizeFixedLayoutZoom(zoom);
        if (nextZoom === activeZoom) {
          return;
        }
        activeZoom = nextZoom;
        if (rendererEl && currentEngine === 'fxl') {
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
        userLayoutOverride = true;
        activeLayout = layout;
        if (rendererEl && activeRollMode !== null && container) {
          const targetContainer = container;
          const previousRenderer = rendererEl;
          const previousDetach = detachContainerKeydown;
          const currentPos = positions.getPosition();
          activeRollMode = null;
          layoutSwitchToken += 1;
          const switchToken = layoutSwitchToken;
          detachContainerKeydown = null;
          unmountFoliateView({ rendererEl: previousRenderer, detachContainerKeydown: previousDetach });
          rendererEl = null;
          currentEngine = null;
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
            ...(onContentTapZone !== undefined ? { onContentTapZone } : {}),
            isPaginated: () =>
              isCurrentSectionFixed() || getEffectiveReflowLayout(positions.getPosition().sectionIndex) === 'paginated',
            ...(onFootnoteActivate !== undefined ? { onFootnoteActivate } : {}),
            onCreateOverlayer: handleCreateOverlayer,
            onDocumentLoaded: handleDocumentLoaded,
            onRelocate: handleRelocate,
            setRendererEl: (el) => {
              if (!closed && switchToken === layoutSwitchToken) {
                rendererEl = el;
                currentEngine = el ? 'paginator' : null;
              }
            },
            getRendererEl: () => rendererEl,
            closeOnError: false,
          }).then((mounted) => {
            if (closed || switchToken !== layoutSwitchToken) {
              unmountFoliateView(mounted);
              return;
            }
            rendererEl = mounted.rendererEl;
            detachContainerKeydown = mounted.detachContainerKeydown;
            currentEngine = 'paginator';
            if (layout === 'paginated') {
              positions.refreshBoundaries();
            }
          });
          return;
        }
        if (rendererEl && currentEngine === 'paginator') {
          rendererEl.setAttribute('flow', layout);
        }
        if (layout === 'paginated' && currentEngine === 'paginator') {
          positions.refreshBoundaries();
        }
        highlightsController.redraw(activeTheme);
        searchController.redraw(activeTheme);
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
          nextTypography.margins !== activeTypography.margins ||
          nextTypography.keepJustified !== activeTypography.keepJustified;
        if (!changed) {
          return;
        }
        const marginsChanged = nextTypography.margins !== activeTypography.margins;
        activeTypography = nextTypography;

        if (!isCurrentSectionFixed()) {
          styles.updateStyles(
            buildReaderContentStyles(activeTypography, activeTheme, activeReadAloudHighlightStyle),
            getLoadedDocuments(),
          );

          if (marginsChanged && rendererEl && currentEngine !== 'fxl') {
            const marginAttrs = getPaginatorMarginAttributes(activeTypography.margins, isNarrowReaderViewport());
            rendererEl.setAttribute('margin', marginAttrs.margin);
            rendererEl.setAttribute('max-inline-size', marginAttrs.maxInlineSize);
          }
          highlightsController.redraw(activeTheme);
          searchController.redraw(activeTheme);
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
        if (isRollLayout || isCurrentSectionFixed()) {
          return;
        }
        styles.updateStyles(
          buildReaderContentStyles(activeTypography, activeTheme, activeReadAloudHighlightStyle),
          getLoadedDocuments(),
        );
        highlightsController.redraw(activeTheme);
        searchController.redraw(activeTheme);
      },
      setReadAloudHighlightStyle(style: ReadAloudHighlightStyle): void {
        assertOpen();
        if (style === activeReadAloudHighlightStyle) {
          return;
        }
        activeReadAloudHighlightStyle = style;
        styles.updateStyles(
          isRollLayout || isCurrentSectionFixed()
            ? buildFixedLayoutContentStyles(activeReadAloudHighlightStyle)
            : buildReaderContentStyles(activeTypography, activeTheme, activeReadAloudHighlightStyle),
          getLoadedDocuments(),
        );
      },
      currentPosition(): BookPosition {
        assertOpen();
        return positions.getPosition();
      },
      goToSection: navigation.goToSection,
      goToHref: navigation.goToHref,
      goToCfi: navigation.goToCfi,
      goToPageListItem: semantics.goToPageListItem,
      getHeadings: semantics.getHeadings,
      goToHeading: semantics.goToHeading,
      navigateHeading: semantics.navigateHeading,
      goToCharacterOffset: navigation.goToCharacterOffset,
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
      highlightReadAloudSentence: async (sentence) => {
        assertOpen();
        return readAloudHighlight.highlightSentence(sentence);
      },
      highlightReadAloudWord: (sentence, boundary) => {
        if (closed) {
          return false;
        }
        return readAloudHighlight.highlightWord(sentence, boundary);
      },
      clearReadAloudHighlight: () => {
        if (!closed) {
          readAloudHighlight.clearHighlight();
        }
      },
      search: searchController.search,
      goToSearchMatch: searchController.goToSearchMatch,
      clearSearchHighlights: () => {
        if (!closed) {
          searchController.clearSearchHighlights();
        }
      },
      getSelectedTextRange: highlightsController.getSelectedTextRange,
      selectSentenceForHighlight: highlightsController.selectSentenceForHighlight,
      clearHighlightSelection: () => {
        if (!closed) {
          highlightsController.clearHighlightSelection();
        }
      },
      setHighlights: (highlights) => {
        if (!closed) {
          highlightsController.setHighlights(highlights);
        }
      },
      setCharacterNames: (characters) => {
        if (!closed) {
          characterNamesController.setCharacterNames(characters);
        }
      },
      setActiveCharacterName: (characterId) => {
        if (!closed) {
          characterNamesController.setActiveCharacterId(characterId);
        }
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('resize', handleViewportMarginResize);
        }
        readAloudHighlight.destroy();
        mediaOverlay?.destroy();
        searchController.destroy();
        highlightsController.destroy();
        characterNamesController.destroy();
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
