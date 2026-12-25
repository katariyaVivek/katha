import type {
  BookMetadata,
  BookPosition,
  ContentKeydownHandler,
  FootnoteActivateHandler,
  ReadingLayout,
  ReadingMargins,
  SectionInfo,
} from './contract';
import { resolveFootnoteFromLink } from './foliate-footnotes';
import { resolveInitialTarget } from './foliate-position';
import { isElementNode, type ScrollController } from './foliate-scroll';
import type { CreateOverlayerDetail } from './foliate-search';
import { getPaginatorMarginAttributes, type ReaderStylesManager } from './foliate-styles';
import type { FoliateRoll, FoliateRollMode } from './foliate-roll';
import { isUnsafeUri } from './sanitizer';
import type { EPUB } from './vendor/foliate-js/epub.js';
import type { FixedLayout } from './vendor/foliate-js/fixed-layout.js';
import type { Paginator } from './vendor/foliate-js/paginator.js';

export type FoliateRendererElement = Paginator | FixedLayout | FoliateRoll;

function resolveFrameTitle(
  index: number | undefined,
  doc: Document,
  sections: readonly SectionInfo[],
  metadata: BookMetadata,
): string {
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
}

function isRealmElement(candidate: EventTarget | null, doc: Document): candidate is Element {
  const viewElement = doc.defaultView?.Element;
  if (typeof viewElement === 'function' && candidate instanceof viewElement) {
    return true;
  }
  return isElementNode(candidate);
}

function resolveClickElement(target: EventTarget | null, doc: Document): Element | null {
  if (isRealmElement(target, doc)) {
    return target;
  }
  if (target !== null && typeof target === 'object' && 'parentElement' in target) {
    const parent = (target as { parentElement?: EventTarget | null }).parentElement ?? null;
    if (isRealmElement(parent, doc)) {
      return parent;
    }
  }
  return null;
}

const XLINK_NS = 'http://www.w3.org/1999/xlink';
const CHAPTER_LINK_SELECTOR = 'a[href], a[*|href], area[href]';

function getLinkHref(linkEl: Element): string {
  const directHref = linkEl.getAttribute('href');
  if (directHref !== null && directHref.trim().length > 0) {
    return directHref;
  }
  const xlinkHref =
    typeof linkEl.getAttributeNS === 'function' ? linkEl.getAttributeNS(XLINK_NS, 'href') : null;
  if (xlinkHref !== null && xlinkHref.trim().length > 0) {
    return xlinkHref;
  }
  return linkEl.getAttribute('xlink:href') ?? directHref ?? '';
}

function attachChapterLinkHandler(
  doc: Document,
  book: EPUB,
  sectionIndex: number | undefined,
  getRendererEl: () => FoliateRendererElement | null,
  onFootnoteActivate?: FootnoteActivateHandler,
): void {
  let linkRequestToken = 0;

  // Prevent links inside rendered chapters from navigating away or opening popups
  const handleLinkEvent = (event: Event, isAuxClick: boolean): void => {
    const element = resolveClickElement(event.target, doc);
    if (!element || typeof element.closest !== 'function') return;
    const linkEl = element.closest(CHAPTER_LINK_SELECTOR);
    if (!linkEl) return;
    event.preventDefault();
    if (isAuxClick) {
      return;
    }
    const rawHref = getLinkHref(linkEl).trim();
    if (rawHref.length === 0 || isUnsafeUri(rawHref) || book.isExternal?.(rawHref)) {
      return;
    }
    const section = sectionIndex !== undefined ? book.sections[sectionIndex] : undefined;
    const resolvedHref = section?.resolveHref?.(rawHref) ?? rawHref;
    if (isUnsafeUri(resolvedHref) || book.isExternal?.(resolvedHref)) {
      return;
    }
    const navTarget = book.resolveHref?.(resolvedHref);
    const rendererEl = getRendererEl();
    if (!navTarget || !rendererEl) {
      return;
    }
    if (!onFootnoteActivate) {
      void rendererEl.goTo(navTarget);
      return;
    }

    const requestToken = ++linkRequestToken;
    void resolveFootnoteFromLink({
      linkEl,
      currentDoc: doc,
      currentSectionIndex: sectionIndex,
      book,
      resolvedHref,
      navTarget,
    }).then((footnote) => {
      if (requestToken !== linkRequestToken) {
        return;
      }
      const activeRenderer = getRendererEl();
      if (!activeRenderer) {
        return;
      }
      if (footnote) {
        onFootnoteActivate(footnote);
      } else {
        void activeRenderer.goTo(navTarget);
      }
    });
  };

  doc.addEventListener('click', (clickEvent) => {
    handleLinkEvent(clickEvent, false);
  });
  doc.addEventListener('auxclick', (auxClickEvent) => {
    handleLinkEvent(auxClickEvent, true);
  });
}

export interface MountFoliateViewOptions {
  readonly container: HTMLElement;
  readonly book: EPUB;
  readonly closeZip: () => Promise<void>;
  readonly metadata: BookMetadata;
  readonly sections: readonly SectionInfo[];
  readonly isFixedLayout: boolean;
  readonly rollMode?: FoliateRollMode | null;
  readonly activeLayout: ReadingLayout;
  readonly initialMargins: ReadingMargins;
  readonly initialIndex: number;
  readonly initialPosition?: BookPosition;
  readonly styles: ReaderStylesManager;
  readonly scroll: ScrollController;
  readonly onContentKeydown?: ContentKeydownHandler;
  readonly onFootnoteActivate?: FootnoteActivateHandler;
  readonly onCreateOverlayer?: (detail: CreateOverlayerDetail) => void;
  readonly onRelocate: (
    detail: { index?: number; range?: Range | null; fraction?: number } | undefined,
  ) => void;
  readonly setRendererEl: (el: FoliateRendererElement | null) => void;
  readonly getRendererEl: () => FoliateRendererElement | null;
}

export interface MountedFoliateView {
  readonly rendererEl: FoliateRendererElement;
  readonly detachContainerKeydown: (() => void) | null;
}

export async function mountFoliateView(options: MountFoliateViewOptions): Promise<MountedFoliateView> {
  const {
    container,
    book,
    closeZip,
    metadata,
    sections,
    isFixedLayout,
    rollMode = null,
    activeLayout,
    initialMargins,
    initialIndex,
    initialPosition,
    styles,
    scroll,
    onContentKeydown,
    onFootnoteActivate,
    onCreateOverlayer,
    onRelocate,
    setRendererEl,
    getRendererEl,
  } = options;

  let detachContainerKeydown: (() => void) | null = null;

  try {
    let rendererEl: FoliateRendererElement;
    if (isFixedLayout) {
      await import('./vendor/foliate-js/fixed-layout.js');
      const fixedLayout = document.createElement('foliate-fxl') as FixedLayout;
      fixedLayout.setAttribute('zoom', 'fit-page');
      fixedLayout.setFrameTitle(metadata.title);
      rendererEl = fixedLayout;
    } else if (rollMode !== null) {
      await import('./foliate-roll');
      const roll = document.createElement('foliate-roll') as FoliateRoll;
      roll.setAttribute('mode', rollMode);
      if (rollMode === 'continuous') {
        const marginAttrs = getPaginatorMarginAttributes(initialMargins);
        roll.setAttribute('margin', marginAttrs.margin);
        roll.setAttribute('max-inline-size', marginAttrs.maxInlineSize);
      }
      roll.setFrameTitle(metadata.title);
      rendererEl = roll;
    } else {
      await import('./vendor/foliate-js/paginator.js');
      const paginator = document.createElement('foliate-paginator') as Paginator;
      paginator.setAttribute('flow', activeLayout);
      const marginAttrs = getPaginatorMarginAttributes(initialMargins);
      paginator.setAttribute('margin', marginAttrs.margin);
      paginator.setAttribute('max-inline-size', marginAttrs.maxInlineSize);
      paginator.setFrameTitle(metadata.title);
      rendererEl = paginator;
    }

    styles.createBlobUrl();

    setRendererEl(rendererEl);
    rendererEl.classList.add('katha-foliate-view');

    rendererEl.addEventListener('load', (event) => {
      const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail;
      const doc = detail?.doc;
      if (!doc) return;

      styles.injectIntoDocument(doc);

      const currentRenderer = getRendererEl();
      if (currentRenderer && 'setFrameTitle' in currentRenderer) {
        currentRenderer.setFrameTitle(resolveFrameTitle(detail.index, doc, sections, metadata));
      }

      // Route vertical/flow scroll keys first, then forward unhandled shortcuts through the adapter
      doc.addEventListener('keydown', (keyEvent) => {
        scroll.handleScrollKeydown(keyEvent);
        if (!keyEvent.defaultPrevented && getRendererEl() !== null) {
          onContentKeydown?.(keyEvent);
        }
      });

      attachChapterLinkHandler(doc, book, detail.index, getRendererEl, onFootnoteActivate);
    });

    if (!isFixedLayout && onCreateOverlayer) {
      rendererEl.addEventListener('create-overlayer', (event) => {
        const detail = (event as CustomEvent<CreateOverlayerDetail | undefined>).detail;
        if (detail?.doc && typeof detail.index === 'number' && typeof detail.attach === 'function') {
          onCreateOverlayer(detail);
        }
      });
    }

    rendererEl.addEventListener('relocate', (event) => {
      const detail = (
        event as CustomEvent<{ index?: number; range?: Range | null; fraction?: number }>
      ).detail;
      onRelocate(detail);
    });

    container.replaceChildren(rendererEl);
    detachContainerKeydown = scroll.attachContainerKeydown(container);

    rendererEl.open(book);
    const initialTarget = resolveInitialTarget(book, sections, initialIndex, initialPosition);
    try {
      await rendererEl.goTo(initialTarget);
    } catch (goToErr) {
      if (initialTarget.anchor !== undefined) {
        await rendererEl.goTo({ index: initialIndex });
      } else {
        throw goToErr;
      }
    }
    return { rendererEl, detachContainerKeydown };
  } catch (err) {
    await closeFoliateSession({
      getRendererEl,
      setRendererEl,
      detachContainerKeydown: () => {
        detachContainerKeydown?.();
        detachContainerKeydown = null;
      },
      book,
      styles,
      closeZip,
    });
    throw err;
  }
}

export interface CloseFoliateSessionOptions {
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly setRendererEl: (el: FoliateRendererElement | null) => void;
  readonly detachContainerKeydown: () => void;
  readonly book: EPUB;
  readonly styles: ReaderStylesManager;
  readonly closeZip: () => Promise<void>;
}

export async function closeFoliateSession(options: CloseFoliateSessionOptions): Promise<void> {
  const { getRendererEl, setRendererEl, detachContainerKeydown, book, styles, closeZip } = options;
  detachContainerKeydown();
  const rendererEl = getRendererEl();
  if (rendererEl) {
    try {
      rendererEl.destroy();
    } catch {
      // Ignore cleanup errors on already-detached elements
    }
    rendererEl.remove();
    setRendererEl(null);
  }
  book.destroy();
  styles.revoke();
  await closeZip().catch(() => {});
}
