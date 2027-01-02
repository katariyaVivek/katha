import { lazyImport } from '../ui/lazy-import';
import type {
  BookMetadata,
  BookPosition,
  ContentKeydownHandler,
  ContentTapZoneHandler,
  ExternalLinkActivateHandler,
  FixedLayoutZoom,
  FootnoteActivateHandler,
  ReadingLayout,
  ReadingMargins,
  SectionInfo,
} from './contract';
import { createRestoreFocus, resolveFootnoteFromLink } from './foliate-footnotes';
import { resolveInitialTarget, type ResolvedNavigationTarget } from './foliate-position';
import { isElementNode, type ScrollController } from './foliate-scroll';
import type { CreateOverlayerDetail } from './foliate-search';
import { enhanceDocumentSemantics } from './foliate-semantics';
import { getPaginatorMarginAttributes, type ReaderStylesManager } from './foliate-styles';
import type { FoliateRoll, FoliateRollMode } from './foliate-roll';
import { isUnsafeUri, parseAllowedExternalAnchorUri } from './sanitizer';
import type { EPUB } from './vendor/foliate-js/epub.js';
import type { FixedLayout } from './vendor/foliate-js/fixed-layout.js';
import type { Paginator } from './vendor/foliate-js/paginator.js';

export type FoliateRendererElement = Paginator | FixedLayout | FoliateRoll;
export type EffectiveSectionLayout = 'pre-paginated' | 'roll' | 'reflowable';
export type FoliateEngineKind = 'fxl' | 'paginator' | 'roll';

export interface BookLayoutSummary {
  readonly hasFixedSections: boolean;
  readonly hasReflowSections: boolean;
  readonly isRollLayout: boolean;
  readonly isMixedLayout: boolean;
}

export function getEffectiveSectionLayout(book: EPUB, sectionIndex: number): EffectiveSectionLayout {
  const section = book.sections[sectionIndex];
  const rawLayout = section?.rendition?.layout ?? section?.renditionOverrides?.layout ?? book.rendition?.layout;
  if (rawLayout === 'pre-paginated') {
    return 'pre-paginated';
  }
  if (rawLayout === 'roll') {
    return 'roll';
  }
  return 'reflowable';
}

export function analyzeBookLayouts(book: EPUB): BookLayoutSummary {
  const isRollLayout = book.rendition?.layout === 'roll';
  let hasFixedSections = false;
  let hasReflowSections = false;
  for (let i = 0; i < book.sections.length; i += 1) {
    const layout = getEffectiveSectionLayout(book, i);
    if (layout === 'pre-paginated') {
      hasFixedSections = true;
    } else if (layout === 'reflowable') {
      hasReflowSections = true;
    }
  }
  return {
    hasFixedSections,
    hasReflowSections,
    isRollLayout: isRollLayout && !hasFixedSections,
    isMixedLayout: hasFixedSections && hasReflowSections,
  };
}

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
const INTERACTIVE_TAP_SELECTOR =
  'a, area, button, input, select, textarea, summary, details, label, audio, video, [role="button"], [role="link"], [contenteditable="true"]';
const JUSTIFIED_CHECK_SELECTOR = 'body, p, div, li, blockquote, dd, dt';

function isHorizontalWritingMode(writingMode: string | null | undefined): boolean {
  if (typeof writingMode !== 'string') {
    return true;
  }
  const normalized = writingMode.trim().toLowerCase();
  return normalized.length === 0 || normalized === 'horizontal-tb';
}

export function markJustifiedElements(doc: Document): void {
  const view = doc.defaultView;
  if (!view || typeof view.getComputedStyle !== 'function' || typeof doc.querySelectorAll !== 'function') {
    return;
  }
  try {
    // Pass 1: collect all computed styles before any DOM attribute mutations to avoid read-write thrashing.
    const htmlWritingMode = doc.documentElement ? view.getComputedStyle(doc.documentElement).writingMode : '';
    const bodyWritingMode = doc.body ? view.getComputedStyle(doc.body).writingMode : '';
    const isBodyHorizontal =
      isHorizontalWritingMode(htmlWritingMode) && isHorizontalWritingMode(bodyWritingMode);

    const elements = doc.querySelectorAll(JUSTIFIED_CHECK_SELECTOR);
    const measurements: Array<{ el: Element; isHorizontal: boolean; isJustified: boolean }> = [];
    for (let i = 0; i < elements.length; i += 1) {
      const el = elements[i];
      if (!el) continue;
      const style = view.getComputedStyle(el);
      const isHorizontal =
        isHorizontalWritingMode(style.writingMode) && (el !== doc.body || isBodyHorizontal);
      const align = style.textAlign;
      measurements.push({
        el,
        isHorizontal,
        isJustified: isHorizontal && (align === 'justify' || align === 'justify-all'),
      });
    }

    // Pass 2: apply data-katha-* attributes after all computed-style reads have completed.
    if (doc.body) {
      if (isBodyHorizontal) {
        doc.body.setAttribute('data-katha-horizontal-tb', 'true');
        doc.body.removeAttribute('data-katha-non-horizontal');
      } else {
        doc.body.removeAttribute('data-katha-horizontal-tb');
        doc.body.setAttribute('data-katha-non-horizontal', 'true');
      }
    }

    for (let i = 0; i < measurements.length; i += 1) {
      const { el, isHorizontal, isJustified } = measurements[i]!;
      if (!isHorizontal) {
        el.setAttribute('data-katha-non-horizontal', 'true');
        el.removeAttribute('data-katha-was-justified');
        continue;
      }
      el.removeAttribute('data-katha-non-horizontal');
      if (isJustified) {
        el.setAttribute('data-katha-was-justified', 'true');
      }
    }
  } catch {
    // Ignore computed-style errors on detached/synthetic documents
  }
}

function isInteractiveTapTarget(target: EventTarget | null, doc: Document): boolean {
  const element = resolveClickElement(target, doc);
  if (!element || typeof element.closest !== 'function') {
    return false;
  }
  if (element.closest(INTERACTIVE_TAP_SELECTOR)) {
    return true;
  }
  let node: Element | null = element;
  while (node) {
    const epubType = node.getAttribute?.('epub:type') ?? '';
    if (/\bnoteref\b/i.test(epubType)) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

function hasActiveSelection(doc: Document): boolean {
  try {
    const sel = doc.defaultView?.getSelection?.();
    return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
  } catch {
    return false;
  }
}

function attachPaginatedTapAndSwipeHandler(
  doc: Document,
  book: EPUB,
  isPaginated: () => boolean,
  onContentTapZone?: ContentTapZoneHandler,
): void {
  if (!onContentTapZone || typeof doc.addEventListener !== 'function') {
    return;
  }

  let tracked: {
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly startTime: number;
  } | null = null;

  const isRtl = book.dir === 'rtl';

  doc.addEventListener('pointerdown', (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (!isPaginated() || event.defaultPrevented) {
      tracked = null;
      return;
    }
    if (event.pointerType === 'mouse' && event.button !== 0) {
      tracked = null;
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      tracked = null;
      return;
    }
    if (isInteractiveTapTarget(event.target, doc) || hasActiveSelection(doc)) {
      tracked = null;
      return;
    }
    tracked = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: Date.now(),
    };
  });

  doc.addEventListener('pointercancel', () => {
    tracked = null;
  });

  doc.addEventListener('pointerup', (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (!tracked || tracked.pointerId !== event.pointerId) {
      return;
    }
    const start = tracked;
    tracked = null;

    if (!isPaginated() || event.defaultPrevented) {
      return;
    }
    if (isInteractiveTapTarget(event.target, doc) || hasActiveSelection(doc)) {
      return;
    }

    const dx = event.clientX - start.startX;
    const dy = event.clientY - start.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const elapsed = Date.now() - start.startTime;

    if (absX >= 48 && absX > absY * 1.5) {
      if (dx < 0) {
        onContentTapZone(isRtl ? 'previous' : 'next');
      } else {
        onContentTapZone(isRtl ? 'next' : 'previous');
      }
      return;
    }

    if (absX <= 10 && absY <= 10 && elapsed < 500) {
      let ratio = -1;
      const frameEl = doc.defaultView?.frameElement as HTMLElement | null | undefined;
      const frameRect =
        frameEl && typeof frameEl.getBoundingClientRect === 'function' ? frameEl.getBoundingClientRect() : null;
      const topWin = doc.defaultView?.top ?? (typeof window !== 'undefined' ? window : null);
      const viewportEl = topWin?.document?.getElementById?.('reader-viewport') ?? null;
      const hostRect =
        viewportEl && typeof viewportEl.getBoundingClientRect === 'function'
          ? viewportEl.getBoundingClientRect()
          : null;

      if (frameRect && hostRect && hostRect.width > 0) {
        const topX = frameRect.left + event.clientX;
        ratio = (topX - hostRect.left) / hostRect.width;
      } else {
        const width = doc.defaultView?.innerWidth || doc.documentElement?.clientWidth || 0;
        if (width > 0) {
          ratio = event.clientX / width;
        }
      }

      if (ratio < 0 || ratio > 1) {
        return;
      }
      if (ratio < 1 / 3) {
        onContentTapZone(isRtl ? 'next' : 'previous');
      } else if (ratio > 2 / 3) {
        onContentTapZone(isRtl ? 'previous' : 'next');
      } else {
        onContentTapZone('toggle-chrome');
      }
    }
  });
}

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
  onExternalLinkActivate?: ExternalLinkActivateHandler,
  onNavigateTarget?: (target: ResolvedNavigationTarget) => Promise<void>,
): void {
  let linkRequestToken = 0;

  const navigate = (navTarget: ResolvedNavigationTarget): void => {
    if (onNavigateTarget) {
      void onNavigateTarget(navTarget);
      return;
    }
    const activeRenderer = getRendererEl();
    if (activeRenderer) {
      void activeRenderer.goTo(navTarget);
    }
  };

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
    if (rawHref.length === 0) {
      return;
    }
    const externalLink = parseAllowedExternalAnchorUri(rawHref);
    if (externalLink !== null) {
      if (getRendererEl() !== null) {
        onExternalLinkActivate?.({
          url: externalLink.url,
          kind: externalLink.kind,
          restoreFocus: createRestoreFocus(linkEl),
        });
      }
      return;
    }
    if (isUnsafeUri(rawHref) || book.isExternal?.(rawHref)) {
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
      navigate(navTarget);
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
        navigate(navTarget);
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
  readonly initialZoom?: FixedLayoutZoom;
  readonly initialMargins: ReadingMargins;
  readonly initialIndex: number;
  readonly initialPosition?: BookPosition;
  readonly initialTarget?: ResolvedNavigationTarget;
  readonly styles: ReaderStylesManager;
  readonly scroll: ScrollController;
  readonly onContentKeydown?: ContentKeydownHandler;
  readonly onContentTapZone?: ContentTapZoneHandler;
  readonly isPaginated?: () => boolean;
  readonly onFootnoteActivate?: FootnoteActivateHandler;
  readonly onExternalLinkActivate?: ExternalLinkActivateHandler;
  readonly onNavigateTarget?: (target: ResolvedNavigationTarget) => Promise<void>;
  readonly onCreateOverlayer?: (detail: CreateOverlayerDetail) => void;
  readonly onDocumentLoaded?: (doc: Document, sectionIndex: number | undefined) => void;
  readonly onRelocate: (
    detail: { index?: number; range?: Range | null; fraction?: number } | undefined,
  ) => void;
  readonly setRendererEl: (el: FoliateRendererElement | null) => void;
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly closeOnError?: boolean;
}

export interface MountedFoliateView {
  readonly rendererEl: FoliateRendererElement;
  readonly detachContainerKeydown: (() => void) | null;
}

export function unmountFoliateView(options: {
  readonly rendererEl: FoliateRendererElement | null;
  readonly detachContainerKeydown: (() => void) | null;
}): void {
  options.detachContainerKeydown?.();
  if (options.rendererEl) {
    try {
      options.rendererEl.destroy();
    } catch {
      // Ignore cleanup errors on already-detached elements
    }
    options.rendererEl.remove();
  }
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
    initialZoom = 'fit-page',
    initialMargins,
    initialIndex,
    initialPosition,
    initialTarget: explicitInitialTarget,
    styles,
    scroll,
    onContentKeydown,
    onContentTapZone,
    isPaginated,
    onFootnoteActivate,
    onExternalLinkActivate,
    onNavigateTarget,
    onCreateOverlayer,
    onDocumentLoaded,
    onRelocate,
    setRendererEl,
    getRendererEl,
    closeOnError = true,
  } = options;

  let detachContainerKeydown: (() => void) | null = null;
  let createdRendererEl: FoliateRendererElement | null = null;

  try {
    let rendererEl: FoliateRendererElement;
    if (isFixedLayout) {
      await lazyImport(() => import('./vendor/foliate-js/fixed-layout.js'));
      const fixedLayout = document.createElement('foliate-fxl') as FixedLayout;
      fixedLayout.setAttribute('zoom', String(initialZoom));
      fixedLayout.setFrameTitle(metadata.title);
      rendererEl = fixedLayout;
    } else if (rollMode !== null) {
      await lazyImport(() => import('./foliate-roll'));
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
      await lazyImport(() => import('./vendor/foliate-js/paginator.js'));
      const paginator = document.createElement('foliate-paginator') as Paginator;
      paginator.setAttribute('flow', activeLayout);
      const marginAttrs = getPaginatorMarginAttributes(initialMargins);
      paginator.setAttribute('margin', marginAttrs.margin);
      paginator.setAttribute('max-inline-size', marginAttrs.maxInlineSize);
      paginator.setFrameTitle(metadata.title);
      rendererEl = paginator;
    }

    createdRendererEl = rendererEl;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    styles.createBlobUrl();

    setRendererEl(rendererEl);
    rendererEl.classList.add('katha-foliate-view');

    rendererEl.addEventListener('load', (event) => {
      const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail;
      const doc = detail?.doc;
      if (!doc) return;

      markJustifiedElements(doc);
      styles.injectIntoDocument(doc);
      enhanceDocumentSemantics(doc);

      const currentRenderer = getRendererEl();
      if (currentRenderer && 'setFrameTitle' in currentRenderer) {
        const resolvedTitle = resolveFrameTitle(detail.index, doc, sections, metadata);
        if (rollMode !== null && typeof detail.index === 'number') {
          (currentRenderer as FoliateRoll).setFrameTitle(resolvedTitle, detail.index);
        } else {
          currentRenderer.setFrameTitle(resolvedTitle);
        }
      }

      // Route vertical/flow scroll keys first, then forward unhandled shortcuts through the adapter
      doc.addEventListener('keydown', (keyEvent) => {
        scroll.handleScrollKeydown(keyEvent);
        if (!keyEvent.defaultPrevented && getRendererEl() !== null) {
          onContentKeydown?.(keyEvent);
        }
      });

      attachChapterLinkHandler(
        doc,
        book,
        detail.index,
        getRendererEl,
        onFootnoteActivate,
        onExternalLinkActivate,
        onNavigateTarget,
      );

      attachPaginatedTapAndSwipeHandler(
        doc,
        book,
        () => isPaginated?.() ?? (isFixedLayout || activeLayout === 'paginated'),
        onContentTapZone,
      );

      onDocumentLoaded?.(doc, detail.index);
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
    if (rollMode !== null) {
      const roll = rendererEl as FoliateRoll;
      for (const section of sections) {
        if (typeof section.title === 'string' && section.title.trim().length > 0) {
          roll.setFrameTitle(section.title, section.index);
        }
      }
    }
    const initialTarget =
      explicitInitialTarget ?? resolveInitialTarget(book, sections, initialIndex, initialPosition);
    try {
      await rendererEl.goTo(initialTarget);
    } catch (goToErr) {
      if (initialTarget.anchor !== undefined) {
        await rendererEl.goTo({ index: initialTarget.index });
      } else {
        throw goToErr;
      }
    }
    return { rendererEl, detachContainerKeydown };
  } catch (err) {
    if (closeOnError) {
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
    } else {
      unmountFoliateView({ rendererEl: createdRendererEl, detachContainerKeydown });
      detachContainerKeydown = null;
      if (getRendererEl() === createdRendererEl) {
        setRendererEl(null);
      }
    }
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
