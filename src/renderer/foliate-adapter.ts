import type {
  BookPosition,
  BookRenderer,
  BookSession,
  BookSource,
  ContentKeydownHandler,
  OpenBookOptions,
  ReadingLayout,
} from './contract';
import { closeFoliateSession, mountFoliateView } from './foliate-lifecycle';
import { inspectEpubMetadata, loadValidatedEpub } from './foliate-loader';
import { createNavigationController } from './foliate-navigation';
import { createPositionTracker } from './foliate-position';
import { createScrollController } from './foliate-scroll';
import {
  createReaderStylesManager,
  FIXED_LAYOUT_CONTENT_STYLES,
  READER_CONTENT_STYLES,
} from './foliate-styles';
import type { FixedLayout } from './vendor/foliate-js/fixed-layout.js';
import type { Paginator } from './vendor/foliate-js/paginator.js';

export { inspectEpubMetadata };

export interface FoliateRendererOptions {
  /** Container element where the foliate-js renderer custom element will be mounted. */
  readonly container?: HTMLElement;
  /** Optional callback invoked when the active reading position changes. */
  readonly onPositionChange?: (position: BookPosition) => void;
  /** Optional callback invoked for unhandled keydown events inside rendered chapter iframes. */
  readonly onContentKeydown?: ContentKeydownHandler;
}

/**
 * Concrete Katha BookRenderer adapter backed by the vendored foliate-js snapshot.
 */
export class FoliateBookRenderer implements BookRenderer {
  readonly engineName = 'foliate-js';
  private readonly container: HTMLElement | undefined;
  private readonly onPositionChange: ((position: BookPosition) => void) | undefined;
  private readonly onContentKeydown: ContentKeydownHandler | undefined;

  constructor(options?: FoliateRendererOptions) {
    this.container = options?.container;
    this.onPositionChange = options?.onPositionChange;
    this.onContentKeydown = options?.onContentKeydown;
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

    const isFixedLayout = book.rendition?.layout === 'pre-paginated';
    const supportsLayoutSwitching = !isFixedLayout;
    let activeLayout: ReadingLayout = isFixedLayout
      ? 'paginated'
      : options?.layout === 'paginated'
        ? 'paginated'
        : 'scrolled';

    let closed = false;
    let rendererEl: Paginator | FixedLayout | null = null;
    let detachContainerKeydown: (() => void) | null = null;

    const assertOpen = (): void => {
      if (closed) {
        throw new Error('BookSession is closed');
      }
    };

    const styles = createReaderStylesManager(
      isFixedLayout ? FIXED_LAYOUT_CONTENT_STYLES : READER_CONTENT_STYLES,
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

    if (this.container) {
      const mounted = await mountFoliateView({
        container: this.container,
        book,
        closeZip,
        metadata,
        sections,
        isFixedLayout,
        activeLayout,
        initialIndex,
        ...(options?.initialPosition !== undefined ? { initialPosition: options.initialPosition } : {}),
        styles,
        scroll,
        ...(this.onContentKeydown !== undefined ? { onContentKeydown: this.onContentKeydown } : {}),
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
        if (layout === 'paginated') {
          positions.refreshBoundaries();
        }
      },
      currentPosition(): BookPosition {
        assertOpen();
        return positions.getPosition();
      },
      goToSection: navigation.goToSection,
      goToHref: navigation.goToHref,
      nextSection: navigation.nextSection,
      previousSection: navigation.previousSection,
      nextPage: navigation.nextPage,
      previousPage: navigation.previousPage,
      scrollBy: scroll.scrollBy,
      scrollPage: scroll.scrollPage,
      scrollToEdge: scroll.scrollToEdge,
      readPrefixText: positions.readPrefixText,
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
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
