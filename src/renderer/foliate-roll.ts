import { isNonContentElement } from './non-content-tags';
import type { EPUB, FoliateSection } from './vendor/foliate-js/epub.js';
import { parseViewport } from './vendor/foliate-js/fixed-layout.js';
import type { Overlayer } from './vendor/foliate-js/overlayer.js';
import type { PaginatorScrollOptions } from './vendor/foliate-js/paginator.js';

export type FoliateRollMode = 'roll' | 'continuous';

const DEFAULT_FRAME_TITLE = 'Book content';
const DEFAULT_PLACEHOLDER_HEIGHT_PX = 600;
const UNLOAD_WINDOW_SLOTS = 3;
const IMAGE_LOAD_TIMEOUT_MS = 4000;

function normalizeFrameTitle(title: unknown): string {
  return typeof title === 'string' && title.trim().length > 0 ? title.trim() : DEFAULT_FRAME_TITLE;
}

function parsePositiveDimension(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const parsed = parseFloat(value.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function parseSvgDimensions(svgEl: Element): { readonly width: number; readonly height: number } | null {
  const viewBox = svgEl.getAttribute('viewBox');
  if (viewBox) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map((part) => parseFloat(part));
    const width = parts[2];
    const height = parts[3];
    if (
      parts.length >= 4 &&
      width !== undefined &&
      height !== undefined &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0
    ) {
      return { width, height };
    }
  }
  const attrWidth = parsePositiveDimension(svgEl.getAttribute('width'));
  const attrHeight = parsePositiveDimension(svgEl.getAttribute('height'));
  if (attrWidth !== null && attrHeight !== null) {
    return { width: attrWidth, height: attrHeight };
  }
  return null;
}

/**
 * Resolves explicit viewport or intrinsic image/SVG dimensions for a roll spine document.
 * Returns `null` for reflowable documents that should size to their intrinsic layout height.
 */
export function getRollDocumentViewport(
  doc: Document,
  defaultViewport?: unknown,
): { readonly width: number; readonly height: number } | null {
  const root = doc.documentElement;
  if (root && root.localName?.toLowerCase() === 'svg') {
    const svgDims = parseSvgDimensions(root);
    if (svgDims) {
      return svgDims;
    }
  }

  // Standalone SVG spine items are wrapped in XHTML by Katha's sanitizer: <html><body><svg .../></body></html>
  const body = doc.body;
  if (body && body.children && body.children.length === 1) {
    const onlyChild = body.firstElementChild;
    if (onlyChild && onlyChild.localName?.toLowerCase() === 'svg') {
      const svgDims = parseSvgDimensions(onlyChild);
      if (svgDims) {
        return svgDims;
      }
    }
  }

  const metaContent = doc.querySelector?.('meta[name="viewport"]')?.getAttribute('content');
  if (metaContent) {
    const parsed = parseViewport(metaContent);
    const width = parsePositiveDimension(parsed?.width);
    const height = parsePositiveDimension(parsed?.height);
    if (width !== null && height !== null) {
      return { width, height };
    }
  }

  if (typeof defaultViewport === 'string') {
    const parsed = parseViewport(defaultViewport);
    const width = parsePositiveDimension(parsed?.width);
    const height = parsePositiveDimension(parsed?.height);
    if (width !== null && height !== null) {
      return { width, height };
    }
  } else if (defaultViewport && typeof defaultViewport === 'object') {
    const candidate = defaultViewport as { width?: unknown; height?: unknown };
    const width = parsePositiveDimension(candidate.width);
    const height = parsePositiveDimension(candidate.height);
    if (width !== null && height !== null) {
      return { width, height };
    }
  }

  const img = doc.querySelector?.('img');
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    return { width: img.naturalWidth, height: img.naturalHeight };
  }

  return null;
}

function isLazyImage(img: HTMLImageElement): boolean {
  const prop = typeof img.loading === 'string' ? img.loading.trim().toLowerCase() : '';
  if (prop === 'lazy') {
    return true;
  }
  const attr = img.getAttribute?.('loading')?.trim().toLowerCase() ?? '';
  return attr === 'lazy';
}

async function waitForDocumentImages(doc: Document): Promise<void> {
  const imgs = Array.from(doc.querySelectorAll?.('img') ?? []);
  const pending = imgs.filter((img) => !img.complete && !isLazyImage(img));
  if (pending.length === 0) {
    return;
  }
  await Promise.race([
    Promise.all(
      pending.map(
        (img) =>
          new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
          }),
      ),
    ),
    new Promise<void>((resolve) => setTimeout(resolve, IMAGE_LOAD_TIMEOUT_MS)),
  ]);
}

function measureIntrinsicDocumentHeight(doc: Document): number {
  const html = doc.documentElement;
  const body = doc.body;
  const htmlRect = html?.getBoundingClientRect?.();
  const bodyRect = body?.getBoundingClientRect?.();
  const candidates = [
    html?.scrollHeight ?? 0,
    body?.scrollHeight ?? 0,
    htmlRect?.height ?? 0,
    bodyRect?.height ?? 0,
  ].filter((value) => Number.isFinite(value) && value > 0);
  if (candidates.length === 0) {
    return DEFAULT_PLACEHOLDER_HEIGHT_PX;
  }
  return Math.max(1, Math.ceil(Math.max(...candidates)));
}

interface VerticalRect {
  readonly top: number;
  readonly bottom: number;
}

function readLayoutRect(range: Range): VerticalRect | null {
  if (typeof range.getBoundingClientRect !== 'function') {
    return null;
  }
  const rect = range.getBoundingClientRect();
  if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) {
    return null;
  }
  if (rect.bottom <= rect.top) {
    return null;
  }
  return { top: rect.top, bottom: rect.bottom };
}

function hasNonContentAncestor(node: Node, stopAt: Node): boolean {
  let current: Node | null = node.parentNode;
  while (current && current !== stopAt) {
    if (isNonContentElement(current)) {
      return true;
    }
    current = current.parentNode;
  }
  return false;
}

function collectNonEmptyTextNodes(doc: Document, body: HTMLElement): Text[] {
  const result: Text[] = [];
  if (typeof doc.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
    const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if ((node.nodeValue ?? '').trim().length > 0 && !hasNonContentAncestor(node, body)) {
        result.push(node as Text);
      }
      node = walker.nextNode();
    }
    return result;
  }

  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      if ((node.nodeValue ?? '').trim().length > 0) {
        result.push(node as Text);
      }
      return;
    }
    if (node.nodeType === 1) {
      if (isNonContentElement(node)) {
        return;
      }
      const children = node.childNodes;
      if (!children) {
        return;
      }
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        if (child) {
          visit(child);
        }
      }
    }
  };
  visit(body);
  return result;
}

function findStartOffsetInTextNode(
  probeRange: Range,
  node: Text,
  length: number,
  visibleTop: number,
): number {
  let lo = 1;
  let hi = length;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    probeRange.setStart(node, 0);
    probeRange.setEnd(node, mid);
    const rect = readLayoutRect(probeRange);
    if (rect && rect.bottom > visibleTop) {
      found = mid - 1;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return found;
}

function findEndOffsetInTextNode(
  probeRange: Range,
  node: Text,
  text: string,
  visibleBottom: number,
): number {
  let lo = 1;
  let hi = text.length;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    probeRange.setStart(node, 0);
    probeRange.setEnd(node, mid);
    const rect = readLayoutRect(probeRange);
    if (!rect) {
      if (text.slice(0, mid).trim().length === 0) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    } else if (rect.bottom <= visibleBottom) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function createMinimalFallbackRange(doc: Document, body: HTMLElement, textNodes: readonly Text[], collapsedOnly: boolean): Range {
  const range = doc.createRange();
  const firstText = textNodes[0];
  if (firstText) {
    range.setStart(firstText, 0);
    range.setEnd(firstText, collapsedOnly ? 0 : Math.min(1, firstText.nodeValue?.length ?? 0));
    return range;
  }
  range.selectNodeContents(body);
  range.collapse(true);
  return range;
}

/**
 * Finds the DOM `Range` spanning from the first visible character at or below
 * `visibleTop` to the last visible character inside `visibleBottom` in `doc`
 * local coordinates. Falls back safely without advancing past the clamped
 * visible viewport bottom when layout rectangles are unavailable.
 */
export function findVisibleRange(
  doc: Document,
  visibleTop: number,
  visibleBottom: number,
): Range | null {
  try {
    const body = doc.body;
    if (!body || typeof doc.createRange !== 'function') {
      return null;
    }

    const textNodes = collectNonEmptyTextNodes(doc, body);
    const clampedTop = Number.isFinite(visibleTop) ? Math.max(0, visibleTop) : 0;
    const clampedBottom = Number.isFinite(visibleBottom) ? Math.max(0, visibleBottom) : 0;

    if (textNodes.length === 0) {
      return createMinimalFallbackRange(doc, body, textNodes, true);
    }

    if (clampedBottom <= clampedTop) {
      return createMinimalFallbackRange(doc, body, textNodes, true);
    }

    const probeRange = doc.createRange();
    if (typeof probeRange.getBoundingClientRect !== 'function') {
      return createMinimalFallbackRange(doc, body, textNodes, false);
    }

    let hasAnyLayoutRect = false;
    let lastAboveNode: Text | null = null;
    let startNode: Text | null = null;
    let startOffset = 0;
    let endNode: Text | null = null;
    let endOffset = 0;

    for (const node of textNodes) {
      const text = node.nodeValue ?? '';
      const len = text.length;
      if (len === 0) {
        continue;
      }
      probeRange.setStart(node, 0);
      probeRange.setEnd(node, len);
      const rect = readLayoutRect(probeRange);
      if (!rect) {
        continue;
      }
      hasAnyLayoutRect = true;

      if (rect.bottom <= clampedTop) {
        lastAboveNode = node;
        continue;
      }

      if (rect.top >= clampedBottom) {
        break;
      }

      if (startNode === null) {
        startNode = node;
        if (rect.top >= clampedTop) {
          const firstNonWs = text.search(/\S/);
          startOffset = firstNonWs === -1 ? 0 : firstNonWs;
        } else {
          startOffset = findStartOffsetInTextNode(probeRange, node, len, clampedTop);
        }
      }

      if (rect.bottom <= clampedBottom) {
        endNode = node;
        endOffset = len;
      } else {
        const localEnd = findEndOffsetInTextNode(probeRange, node, text, clampedBottom);
        if (localEnd > 0) {
          if (startNode === node && localEnd < startOffset) {
            endNode = node;
            endOffset = startOffset;
          } else {
            endNode = node;
            endOffset = localEnd;
          }
        } else if (endNode === null && startNode === node) {
          endNode = node;
          endOffset = startOffset;
        }
        break;
      }
    }

    if (!hasAnyLayoutRect) {
      return createMinimalFallbackRange(doc, body, textNodes, false);
    }

    const result = doc.createRange();
    if (startNode !== null) {
      const resolvedEndNode = endNode ?? startNode;
      const resolvedEndOffset =
        endNode === null
          ? startOffset
          : resolvedEndNode === startNode
            ? Math.max(startOffset, endOffset)
            : endOffset;
      result.setStart(startNode, startOffset);
      result.setEnd(resolvedEndNode, resolvedEndOffset);
      return result;
    }

    if (lastAboveNode !== null) {
      const len = lastAboveNode.nodeValue?.length ?? 0;
      result.setStart(lastAboveNode, len);
      result.setEnd(lastAboveNode, len);
      return result;
    }

    // All laid-out text is below the visible viewport bottom: return offset 0 (no spoilers).
    result.selectNodeContents(body);
    result.collapse(true);
    return result;
  } catch {
    return null;
  }
}

interface RollSlot {
  readonly position: number;
  readonly index: number;
  readonly section: FoliateSection;
  readonly element: HTMLDivElement;
  iframe: HTMLIFrameElement | null;
  doc: Document | null;
  overlayer: Overlayer | null;
  resizeObserver: ResizeObserver | null;
  loadingPromise: Promise<void> | null;
  aspectRatio: number | null;
  measuredHeight: number;
  hasMeasured: boolean;
  isNear: boolean;
}

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Continuous vertical scroll renderer custom element for EPUB 3.4 `rendition:layout = roll`
 * and reflowable `rendition:flow = scrolled-continuous`.
 */
export class FoliateRoll extends BaseHTMLElement {
  static observedAttributes = ['mode', 'margin', 'max-inline-size'];

  #root: ShadowRoot;
  #container: HTMLDivElement;
  #slots: RollSlot[] = [];
  #slotBySectionIndex = new Map<number, RollSlot>();
  #defaultViewport: unknown = undefined;
  #frameTitle = DEFAULT_FRAME_TITLE;
  #sectionFrameTitles = new Map<number, string>();
  #activeSlotPos = 0;
  #destroyed = false;
  #intersectionObserver: IntersectionObserver | null = null;
  #containerResizeObserver: ResizeObserver | null = null;
  #scrollTimer: ReturnType<typeof setTimeout> | null = null;
  #pendingReadAloudScroll: { readonly sectionIndex: number; readonly targetTop: number } | null = null;
  #pendingNavigationScroll: { readonly sectionIndex: number; readonly targetTop: number } | null = null;
  #onContainerScroll: () => void;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host {
        display: block;
        box-sizing: border-box;
        position: relative;
        overflow: hidden;
        width: 100%;
        height: 100%;
      }
      #container {
        box-sizing: border-box;
        position: relative;
        width: 100%;
        height: 100%;
        overflow-y: auto;
        overflow-x: hidden;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0;
        padding: 0;
        margin: 0;
      }
      .roll-slot {
        box-sizing: border-box;
        position: relative;
        flex: 0 0 auto;
        width: 100%;
        margin: 0;
        padding: 0;
        border: 0;
        overflow: hidden;
        line-height: 0;
        font-size: 0;
      }
      :host([mode="continuous"]) .roll-slot {
        max-width: var(--_max-inline-size, 720px);
        line-height: normal;
        font-size: medium;
      }
      .roll-slot > iframe {
        display: block;
        width: 100%;
        height: 100%;
        border: 0;
        margin: 0;
        padding: 0;
        overflow: hidden;
      }
    `);
    this.#root.adoptedStyleSheets = [sheet];
    this.#container = document.createElement('div');
    this.#container.id = 'container';
    this.#container.tabIndex = -1;
    this.#root.append(this.#container);

    this.#onContainerScroll = () => {
      this.dispatchEvent(new Event('scroll'));
      if (this.#scrollTimer !== null) {
        clearTimeout(this.#scrollTimer);
      }
      this.#scrollTimer = setTimeout(() => {
        this.#scrollTimer = null;
        if (!this.#destroyed) {
          this.#handleScrollSettled();
        }
      }, 100);
    };
    this.#container.addEventListener('scroll', this.#onContainerScroll, { passive: true });
  }

  get mode(): FoliateRollMode {
    return this.getAttribute('mode') === 'continuous' ? 'continuous' : 'roll';
  }

  get atStart(): boolean {
    return this.#container.scrollTop <= 1;
  }

  get atEnd(): boolean {
    const maxScroll = Math.max(0, this.#container.scrollHeight - this.#container.clientHeight);
    return this.#container.scrollTop >= maxScroll - 2;
  }

  attributeChangedCallback(name: string, _oldValue: string | null, value: string | null): void {
    if (name === 'max-inline-size' && value) {
      this.#container.style.setProperty('--_max-inline-size', value);
      this.#remeasureLoadedSlots();
    } else if (name === 'margin' && value) {
      this.#container.style.setProperty('--_margin', value);
    } else if (name === 'mode') {
      this.#remeasureLoadedSlots();
    }
  }

  open(book: EPUB): void {
    this.#clearSlots();
    this.#destroyed = false;
    this.#defaultViewport = book.rendition?.viewport;

    const initialHeight = Math.max(
      200,
      this.#container.clientHeight || DEFAULT_PLACEHOLDER_HEIGHT_PX,
    );

    const linearSections: Array<{ readonly index: number; readonly section: FoliateSection }> = [];
    for (let i = 0; i < book.sections.length; i += 1) {
      const section = book.sections[i];
      if (section && section.linear !== 'no') {
        linearSections.push({ index: i, section });
      }
    }

    // Fallback to all sections if every spine item was marked non-linear
    const effectiveSections =
      linearSections.length > 0
        ? linearSections
        : book.sections.map((section, index) => ({ index, section }));

    const fragment = document.createDocumentFragment();
    for (let pos = 0; pos < effectiveSections.length; pos += 1) {
      const entry = effectiveSections[pos];
      if (!entry) continue;
      const slotEl = document.createElement('div');
      slotEl.className = 'roll-slot';
      slotEl.dataset.sectionIndex = String(entry.index);
      slotEl.style.height = `${initialHeight}px`;

      const slot: RollSlot = {
        position: pos,
        index: entry.index,
        section: entry.section,
        element: slotEl,
        iframe: null,
        doc: null,
        overlayer: null,
        resizeObserver: null,
        loadingPromise: null,
        aspectRatio: null,
        measuredHeight: initialHeight,
        hasMeasured: false,
        isNear: false,
      };
      this.#slots.push(slot);
      this.#slotBySectionIndex.set(entry.index, slot);
      fragment.append(slotEl);
    }
    this.#container.replaceChildren(fragment);

    if (typeof IntersectionObserver !== 'undefined') {
      this.#intersectionObserver = new IntersectionObserver(
        (entries) => {
          if (this.#destroyed) return;
          for (const entry of entries) {
            const idx = Number((entry.target as HTMLElement).dataset.sectionIndex);
            const slot = this.#slotBySectionIndex.get(idx);
            if (!slot) continue;
            slot.isNear = entry.isIntersecting;
            if (entry.isIntersecting) {
              void this.#loadSlot(slot);
            }
          }
          this.#unloadDistantSlots();
        },
        {
          root: this.#container,
          rootMargin: '150% 0px 150% 0px',
        },
      );
      for (const slot of this.#slots) {
        this.#intersectionObserver.observe(slot.element);
      }
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.#containerResizeObserver = new ResizeObserver(() => {
        if (!this.#destroyed) {
          this.#remeasureLoadedSlots();
        }
      });
      this.#containerResizeObserver.observe(this.#container);
    }
  }

  async #loadSlot(slot: RollSlot): Promise<void> {
    if (this.#destroyed) return;
    if (slot.doc) return;
    if (slot.loadingPromise) {
      return slot.loadingPromise;
    }

    const loadTask = (async () => {
      const src = await slot.section.load();
      if (this.#destroyed || typeof src !== 'string') {
        return;
      }

      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts');
      iframe.setAttribute('scrolling', 'no');
      iframe.setAttribute('part', 'filter');
      iframe.setAttribute('title', this.#sectionFrameTitles.get(slot.index) ?? this.#frameTitle);
      iframe.inert = true;
      iframe.style.pointerEvents = 'none';
      slot.iframe = iframe;
      slot.element.replaceChildren(iframe);

      await new Promise<void>((resolve) => {
        const onLoad = async () => {
          if (this.#destroyed || slot.iframe !== iframe) {
            resolve();
            return;
          }
          const doc = iframe.contentDocument;
          slot.doc = doc;
          if (doc) {
            this.dispatchEvent(
              new CustomEvent('load', {
                detail: { doc, index: slot.index },
              }),
            );
            if (this.#destroyed || slot.iframe !== iframe) {
              resolve();
              return;
            }
            if (this.mode === 'continuous') {
              this.dispatchEvent(
                new CustomEvent('create-overlayer', {
                  detail: {
                    doc,
                    index: slot.index,
                    attach: (overlayer: Overlayer) => {
                      slot.overlayer = overlayer;
                      if (overlayer?.element) {
                        overlayer.element.style.position = 'absolute';
                        overlayer.element.style.inset = '0';
                        overlayer.element.style.pointerEvents = 'none';
                        slot.element.append(overlayer.element);
                      }
                    },
                  },
                }),
              );
              if (this.#destroyed || slot.iframe !== iframe) {
                resolve();
                return;
              }
            }
            this.#configureSlotSizing(slot, doc);
            iframe.inert = false;
            iframe.style.pointerEvents = '';

            await waitForDocumentImages(doc);
            if (this.#destroyed || slot.iframe !== iframe) {
              resolve();
              return;
            }
            if (this.mode === 'roll' && slot.aspectRatio === null) {
              const viewport = getRollDocumentViewport(doc, this.#defaultViewport);
              if (viewport) {
                slot.aspectRatio = viewport.height / viewport.width;
              }
            }
            this.#applySlotHeight(slot);
          } else {
            iframe.inert = false;
            iframe.style.pointerEvents = '';
          }
          resolve();
        };
        iframe.addEventListener('load', () => void onLoad(), { once: true });
        iframe.src = src;
      });
    })();

    slot.loadingPromise = loadTask;
    try {
      await loadTask;
    } finally {
      if (slot.loadingPromise === loadTask) {
        slot.loadingPromise = null;
      }
    }
  }

  #configureSlotSizing(slot: RollSlot, doc: Document): void {
    if (this.mode === 'roll') {
      const viewport = getRollDocumentViewport(doc, this.#defaultViewport);
      if (viewport) {
        slot.aspectRatio = viewport.height / viewport.width;
        this.#applySlotHeight(slot);
        return;
      }
    }

    if (doc.documentElement) {
      doc.documentElement.style.setProperty('height', 'auto', 'important');
      doc.documentElement.style.setProperty('overflow', 'hidden', 'important');
    }
    this.#applySlotHeight(slot);

    if (typeof ResizeObserver !== 'undefined') {
      slot.resizeObserver?.disconnect();
      const observer = new ResizeObserver(() => {
        if (!this.#destroyed && slot.doc === doc) {
          this.#applySlotHeight(slot);
        }
      });
      if (doc.body) {
        observer.observe(doc.body);
      }
      if (doc.documentElement && doc.documentElement !== doc.body) {
        observer.observe(doc.documentElement);
      }
      slot.resizeObserver = observer;
    }

    doc.fonts?.ready?.then(() => {
      if (!this.#destroyed && slot.doc === doc) {
        this.#applySlotHeight(slot);
      }
    });

    const pendingImages = Array.from(doc.querySelectorAll?.('img') ?? []).filter((img) => !img.complete);
    for (const img of pendingImages) {
      img.addEventListener(
        'load',
        () => {
          if (this.#destroyed || slot.doc !== doc) {
            return;
          }
          if (this.mode === 'roll' && slot.aspectRatio === null) {
            const viewport = getRollDocumentViewport(doc, this.#defaultViewport);
            if (viewport) {
              slot.aspectRatio = viewport.height / viewport.width;
            }
          }
          this.#applySlotHeight(slot);
        },
        { once: true },
      );
    }
  }

  #applySlotHeight(slot: RollSlot): void {
    let nextHeight: number;
    if (this.mode === 'roll' && slot.aspectRatio !== null) {
      const slotWidth =
        slot.element.getBoundingClientRect?.().width ||
        this.#container.clientWidth ||
        800;
      nextHeight = Math.max(1, Math.round(slotWidth * slot.aspectRatio));
    } else if (slot.doc) {
      nextHeight = measureIntrinsicDocumentHeight(slot.doc);
    } else {
      return;
    }

    if (nextHeight !== slot.measuredHeight || !slot.hasMeasured) {
      slot.measuredHeight = nextHeight;
      slot.hasMeasured = true;
      slot.element.style.height = `${nextHeight}px`;
      if (slot.overlayer) {
        slot.overlayer.element.style.height = `${nextHeight}px`;
        slot.overlayer.redraw?.();
      }
    }
  }

  #remeasureLoadedSlots(): void {
    for (const slot of this.#slots) {
      if (slot.doc) {
        this.#applySlotHeight(slot);
      }
    }
  }

  #unloadSlot(slot: RollSlot): void {
    if (!slot.iframe && !slot.doc) {
      return;
    }
    slot.resizeObserver?.disconnect();
    slot.resizeObserver = null;
    slot.overlayer = null;
    slot.doc = null;
    slot.iframe = null;
    slot.loadingPromise = null;
    slot.element.replaceChildren();
    slot.element.style.height = `${slot.measuredHeight}px`;
    try {
      slot.section.unload?.();
    } catch {
      // Ignore unload errors during cleanup
    }
  }

  #unloadDistantSlots(): void {
    for (const slot of this.#slots) {
      if (!slot.doc && !slot.iframe) continue;
      if (slot.isNear) continue;
      if (Math.abs(slot.position - this.#activeSlotPos) <= UNLOAD_WINDOW_SLOTS) continue;
      this.#unloadSlot(slot);
    }
  }

  #resolveActiveSlot(): { readonly slot: RollSlot; readonly fraction: number } | null {
    if (this.#slots.length === 0) {
      return null;
    }
    const scrollTop = this.#container.scrollTop;
    const probeY = scrollTop + Math.min(this.#container.clientHeight * 0.25, 100);
    let chosen = this.#slots[0]!;
    for (const slot of this.#slots) {
      const top = slot.element.offsetTop;
      const bottom = top + slot.measuredHeight;
      if (probeY >= top && probeY < bottom) {
        chosen = slot;
        break;
      }
      if (top <= probeY) {
        chosen = slot;
      }
    }
    const offsetInSlot = Math.max(0, scrollTop - chosen.element.offsetTop);
    const fraction = Math.min(1, Math.max(0, offsetInSlot / Math.max(1, chosen.measuredHeight)));
    return { slot: chosen, fraction };
  }

  #emitRelocate(slot: RollSlot, fraction: number, reason: string): void {
    this.#activeSlotPos = slot.position;
    const slotTop = slot.element.offsetTop;
    const visibleTop = Math.max(0, this.#container.scrollTop - slotTop);
    const visibleBottom = Math.max(
      0,
      this.#container.scrollTop + this.#container.clientHeight - slotTop,
    );
    const range = slot.doc ? findVisibleRange(slot.doc, visibleTop, visibleBottom) : null;
    this.dispatchEvent(
      new CustomEvent('relocate', {
        detail: {
          index: slot.index,
          fraction,
          range,
          reason,
        },
      }),
    );
  }

  #handleScrollSettled(): void {
    const pendingReadAloud = this.#pendingReadAloudScroll;
    this.#pendingReadAloudScroll = null;
    const pendingNavigation = this.#pendingNavigationScroll;
    this.#pendingNavigationScroll = null;

    if (
      pendingReadAloud !== null &&
      Math.abs(this.#container.scrollTop - pendingReadAloud.targetTop) <= 2
    ) {
      const slot = this.#slotBySectionIndex.get(pendingReadAloud.sectionIndex);
      if (slot) {
        const offsetInSlot = Math.max(0, this.#container.scrollTop - slot.element.offsetTop);
        const fraction = Math.min(1, Math.max(0, offsetInSlot / Math.max(1, slot.measuredHeight)));
        this.#activeSlotPos = slot.position;
        this.#preloadNeighbors(slot.position);
        this.#unloadDistantSlots();
        this.#emitRelocate(slot, fraction, 'read-aloud');
        return;
      }
    }

    if (
      pendingNavigation !== null &&
      Math.abs(this.#container.scrollTop - pendingNavigation.targetTop) <= 2
    ) {
      const slot = this.#slotBySectionIndex.get(pendingNavigation.sectionIndex);
      if (slot) {
        const offsetInSlot = Math.max(0, this.#container.scrollTop - slot.element.offsetTop);
        const fraction = Math.min(1, Math.max(0, offsetInSlot / Math.max(1, slot.measuredHeight)));
        this.#activeSlotPos = slot.position;
        this.#preloadNeighbors(slot.position);
        this.#unloadDistantSlots();
        this.#emitRelocate(slot, fraction, 'scroll');
        return;
      }
    }

    const resolved = this.#resolveActiveSlot();
    if (!resolved) return;
    this.#activeSlotPos = resolved.slot.position;
    this.#preloadNeighbors(resolved.slot.position);
    this.#unloadDistantSlots();
    this.#emitRelocate(resolved.slot, resolved.fraction, 'scroll');
  }

  #preloadNeighbors(centerPos: number): void {
    for (let offset = -1; offset <= 2; offset += 1) {
      const neighbor = this.#slots[centerPos + offset];
      if (neighbor && !neighbor.doc && !neighbor.loadingPromise) {
        void this.#loadSlot(neighbor);
      }
    }
  }

  async goTo(target: { index: number; anchor?: unknown } | Promise<{ index: number; anchor?: unknown }>): Promise<void> {
    if (this.#destroyed) return;
    this.#pendingReadAloudScroll = null;
    this.#pendingNavigationScroll = null;
    const resolved = await target;
    if (this.#destroyed || !resolved || typeof resolved.index !== 'number') return;

    const slot =
      this.#slotBySectionIndex.get(resolved.index) ??
      this.#slots.find((item) => item.index >= resolved.index) ??
      this.#slots[0];
    if (!slot) return;

    await this.#loadSlot(slot);
    if (this.#destroyed) return;

    let anchorOffset = 0;
    const rawAnchor =
      typeof resolved.anchor === 'function' && slot.doc
        ? (resolved.anchor as (doc: Document) => unknown)(slot.doc)
        : resolved.anchor;

    if (typeof rawAnchor === 'number' && Number.isFinite(rawAnchor)) {
      anchorOffset = Math.min(1, Math.max(0, rawAnchor)) * slot.measuredHeight;
    } else if (rawAnchor && typeof (rawAnchor as Element | Range).getBoundingClientRect === 'function') {
      const rect = (rawAnchor as Element | Range).getBoundingClientRect();
      if (rect && Number.isFinite(rect.top) && rect.top >= 0) {
        anchorOffset = rect.top;
      }
    }

    const targetTop = Math.max(0, slot.element.offsetTop + anchorOffset);
    this.#pendingReadAloudScroll = null;
    this.#pendingNavigationScroll = null;
    if (this.#scrollTimer !== null) {
      clearTimeout(this.#scrollTimer);
      this.#scrollTimer = null;
    }
    this.#container.scrollTop = targetTop;
    this.#pendingNavigationScroll = {
      sectionIndex: slot.index,
      targetTop: this.#container.scrollTop,
    };
    const fraction = Math.min(1, Math.max(0, anchorOffset / Math.max(1, slot.measuredHeight)));
    this.#activeSlotPos = slot.position;
    this.#preloadNeighbors(slot.position);
    this.#unloadDistantSlots();
    this.#emitRelocate(slot, fraction, 'navigation');
  }

  async next(): Promise<void> {
    if (this.#destroyed || this.#slots.length === 0) return;
    const nextPos = Math.min(this.#slots.length - 1, this.#activeSlotPos + 1);
    const slot = this.#slots[nextPos];
    if (slot) {
      await this.goTo({ index: slot.index });
    }
  }

  async prev(): Promise<void> {
    if (this.#destroyed || this.#slots.length === 0) return;
    const prevPos = Math.max(0, this.#activeSlotPos - 1);
    const slot = this.#slots[prevPos];
    if (slot) {
      await this.goTo({ index: slot.index });
    }
  }

  scrollContent({ delta = 0, page = 0, edge = null, instant = false }: PaginatorScrollOptions = {}): boolean {
    if (this.#destroyed || this.#slots.length === 0) {
      return false;
    }
    const element = this.#container;
    const clientSize = element.clientHeight;
    const scrollSize = element.scrollHeight;
    const maxScroll = Math.max(0, scrollSize - clientSize);
    const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    const behavior: ScrollBehavior = instant || reducedMotion ? 'instant' : 'smooth';

    let target: number;
    if (edge === 'start' || edge === 'end') {
      target = edge === 'start' ? 0 : maxScroll;
    } else {
      const step = page !== 0 ? page * Math.max(40, Math.round(clientSize * 0.85)) : delta;
      if (!Number.isFinite(step) || step === 0) {
        return false;
      }
      target = Math.max(0, Math.min(maxScroll, element.scrollTop + step));
    }

    this.#pendingReadAloudScroll = null;
    this.#pendingNavigationScroll = null;
    if (typeof element.scrollTo === 'function') {
      element.scrollTo({ top: target, behavior });
    } else {
      element.scrollTop = target;
    }
    return true;
  }

  scrollRangeIntoView(
    sectionIndex: number,
    range: Range,
    options?: { readonly instant?: boolean },
  ): boolean {
    if (this.#destroyed || this.#slots.length === 0 || !range) {
      return false;
    }
    const slot = this.#slotBySectionIndex.get(sectionIndex);
    if (!slot || !slot.doc) {
      return false;
    }
    const rect =
      typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null;
    if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) {
      return false;
    }

    const element = this.#container;
    const viewHeight = element.clientHeight;
    if (viewHeight <= 0) {
      return false;
    }
    const maxScroll = Math.max(0, element.scrollHeight - viewHeight);
    if (maxScroll <= 0) {
      return false;
    }

    const rectTop = slot.element.offsetTop + rect.top;
    const rectBottom = slot.element.offsetTop + rect.bottom;
    const viewTop = element.scrollTop;
    const viewBottom = viewTop + viewHeight;
    const pad = Math.min(48, Math.round(viewHeight * 0.15));

    const alreadyInView =
      (rectTop >= viewTop + pad && rectBottom <= viewBottom - pad) ||
      (rectBottom - rectTop >= viewHeight - pad * 2 && rectTop >= viewTop && rectTop <= viewTop + pad);
    if (alreadyInView) {
      return false;
    }

    const targetTop = Math.max(0, Math.min(maxScroll, rectTop - Math.round(viewHeight * 0.25)));
    const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    const behavior: ScrollBehavior = options?.instant || reducedMotion ? 'instant' : 'smooth';

    if (targetTop !== element.scrollTop) {
      this.#pendingReadAloudScroll = { sectionIndex, targetTop };
      this.#pendingNavigationScroll = null;
    } else {
      this.#pendingReadAloudScroll = null;
    }

    if (typeof element.scrollTo === 'function') {
      element.scrollTo({ top: targetTop, behavior });
    } else {
      element.scrollTop = targetTop;
    }
    return true;
  }

  getContents(): Array<{ index: number; doc: Document; overlayer?: unknown }> {
    const contents: Array<{ index: number; doc: Document; overlayer?: unknown }> = [];
    for (const slot of this.#slots) {
      if (slot.doc) {
        contents.push({
          index: slot.index,
          doc: slot.doc,
          ...(slot.overlayer ? { overlayer: slot.overlayer } : {}),
        });
      }
    }
    return contents;
  }

  setFrameTitle(title: string, sectionIndex?: number): void {
    const normalized = normalizeFrameTitle(title);
    if (typeof sectionIndex === 'number' && Number.isFinite(sectionIndex)) {
      this.#sectionFrameTitles.set(sectionIndex, normalized);
      const slot = this.#slotBySectionIndex.get(sectionIndex);
      if (slot?.iframe) {
        slot.iframe.setAttribute('title', normalized);
      }
      return;
    }
    this.#frameTitle = normalized;
    for (const slot of this.#slots) {
      if (slot.iframe && !this.#sectionFrameTitles.has(slot.index)) {
        slot.iframe.setAttribute('title', this.#frameTitle);
      }
    }
  }

  #clearSlots(): void {
    this.#pendingReadAloudScroll = null;
    this.#pendingNavigationScroll = null;
    if (this.#scrollTimer !== null) {
      clearTimeout(this.#scrollTimer);
      this.#scrollTimer = null;
    }
    this.#intersectionObserver?.disconnect();
    this.#intersectionObserver = null;
    this.#containerResizeObserver?.disconnect();
    this.#containerResizeObserver = null;
    for (const slot of this.#slots) {
      this.#unloadSlot(slot);
    }
    this.#slots = [];
    this.#slotBySectionIndex.clear();
    this.#sectionFrameTitles.clear();
    this.#container.replaceChildren();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#pendingReadAloudScroll = null;
    this.#pendingNavigationScroll = null;
    this.#container.removeEventListener('scroll', this.#onContainerScroll);
    this.#clearSlots();
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('foliate-roll')) {
  customElements.define('foliate-roll', FoliateRoll);
}
