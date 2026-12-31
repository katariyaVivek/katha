import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (typeof globalThis.HTMLElement === 'undefined') {
    class FakeHTMLElement extends EventTarget {
      #attrs = new Map<string, string>();
      #shadow: { adoptedStyleSheets: unknown[]; children: unknown[]; append: (...nodes: unknown[]) => void } | null =
        null;

      attachShadow(): ShadowRoot {
        const shadow = {
          adoptedStyleSheets: [] as unknown[],
          children: [] as unknown[],
          append(...nodes: unknown[]) {
            shadow.children.push(...nodes);
          },
        };
        this.#shadow = shadow;
        return shadow as unknown as ShadowRoot;
      }

      getAttribute(name: string): string | null {
        return this.#attrs.get(name) ?? null;
      }

      setAttribute(name: string, value: string): void {
        this.#attrs.set(name, String(value));
      }

      _getTestShadow(): { children: unknown[] } | null {
        return this.#shadow;
      }
    }
    (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = FakeHTMLElement;
  }
  if (typeof globalThis.customElements === 'undefined') {
    (globalThis as unknown as { customElements: unknown }).customElements = {
      get: () => undefined,
      define: () => {},
    };
  }
});

import { findVisibleRange, FoliateRoll, getRollDocumentViewport } from './foliate-roll';
import type { EPUB } from './vendor/foliate-js/epub.js';

function makeElement(
  localName: string,
  attrs: Record<string, string | null> = {},
  extra: Record<string, unknown> = {},
): Element {
  return {
    localName,
    getAttribute(name: string) {
      return attrs[name] ?? null;
    },
    ...extra,
  } as unknown as Element;
}

describe('getRollDocumentViewport', () => {
  it('extracts dimensions from a direct SVG root element viewBox or width/height attributes', () => {
    const svgViewBoxDoc = {
      documentElement: makeElement('svg', { viewBox: '0 0 1200 1600' }),
    } as unknown as Document;
    expect(getRollDocumentViewport(svgViewBoxDoc)).toEqual({ width: 1200, height: 1600 });

    const svgAttrDoc = {
      documentElement: makeElement('svg', { width: '800px', height: '600px' }),
    } as unknown as Document;
    expect(getRollDocumentViewport(svgAttrDoc)).toEqual({ width: 800, height: 600 });
  });

  it('extracts dimensions from a sanitizer-wrapped standalone SVG inside XHTML body', () => {
    const svgEl = makeElement('svg', { viewBox: '0 0 718 591' });
    const doc = {
      documentElement: makeElement('html'),
      body: {
        children: [svgEl],
        firstElementChild: svgEl,
      },
      querySelector: () => null,
    } as unknown as Document;

    expect(getRollDocumentViewport(doc)).toEqual({ width: 718, height: 591 });
  });

  it('extracts dimensions from meta[name="viewport"] when present', () => {
    const metaEl = makeElement('meta', { content: 'width=1674, height=1378' });
    const doc = {
      documentElement: makeElement('html'),
      body: { children: [], firstElementChild: null },
      querySelector: (selector: string) => (selector === 'meta[name="viewport"]' ? metaEl : null),
    } as unknown as Document;

    expect(getRollDocumentViewport(doc)).toEqual({ width: 1674, height: 1378 });
  });

  it('falls back to defaultViewport (string or object) when document lacks SVG/meta viewport', () => {
    const emptyDoc = {
      documentElement: makeElement('html'),
      body: { children: [], firstElementChild: null },
      querySelector: () => null,
    } as unknown as Document;

    expect(getRollDocumentViewport(emptyDoc, 'width=1000, height=1400')).toEqual({ width: 1000, height: 1400 });
    expect(getRollDocumentViewport(emptyDoc, { width: 900, height: 1200 })).toEqual({ width: 900, height: 1200 });
  });

  it('falls back to intrinsic img naturalWidth/naturalHeight when no viewport metadata exists', () => {
    const imgEl = makeElement('img', {}, { naturalWidth: 1674, naturalHeight: 1378 });
    const doc = {
      documentElement: makeElement('html'),
      body: { children: [imgEl], firstElementChild: imgEl },
      querySelector: (selector: string) => (selector === 'img' ? imgEl : null),
    } as unknown as Document;

    expect(getRollDocumentViewport(doc)).toEqual({ width: 1674, height: 1378 });
  });

  it('returns null for reflowable documents without explicit viewport or loaded image dimensions', () => {
    const reflowDoc = {
      documentElement: makeElement('html'),
      body: { children: [makeElement('p')], firstElementChild: makeElement('p') },
      querySelector: () => null,
    } as unknown as Document;

    expect(getRollDocumentViewport(reflowDoc)).toBeNull();
  });
});

interface FakeIframe {
  readonly tagName: 'IFRAME';
  readonly attrs: Map<string, string>;
  inert: boolean;
  style: { pointerEvents: string };
  contentDocument: Document | null;
  src: string;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(type: string, listener: () => void, options?: { once?: boolean }): void;
}

interface FakeDiv {
  readonly tagName: 'DIV';
  id: string;
  tabIndex: number;
  className: string;
  dataset: Record<string, string>;
  style: {
    height: string;
    setProperty: (name: string, value: string) => void;
  };
  clientHeight: number;
  clientWidth: number;
  scrollTop: number;
  scrollHeight: number;
  offsetTop: number;
  children: unknown[];
  replaceChildren(...nodes: unknown[]): void;
  append(...nodes: unknown[]): void;
  addEventListener(type: string, listener: () => void, options?: unknown): void;
  removeEventListener(type: string, listener: () => void): void;
  getBoundingClientRect(): { width: number; height: number; top: number; bottom: number };
}

function makeFakeChapterDoc(title: string): Document {
  return {
    title,
    documentElement: {
      localName: 'html',
      style: { setProperty: () => {} },
      scrollHeight: 300,
      getBoundingClientRect: () => ({ height: 300 }),
    },
    body: {
      children: [],
      firstElementChild: null,
      scrollHeight: 300,
      getBoundingClientRect: () => ({ height: 300 }),
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  } as unknown as Document;
}

function installRollTestDom(docsBySrc: Map<string, Document>) {
  const mountedIframesBySection = new Map<number, FakeIframe>();
  const mountStateBySection = new Map<number, { inert: boolean; pointerEvents: string }>();
  const slotsBySection = new Map<number, FakeDiv>();

  const createDiv = (): FakeDiv => {
    const div: FakeDiv = {
      tagName: 'DIV',
      id: '',
      tabIndex: 0,
      className: '',
      dataset: {},
      style: {
        height: '',
        setProperty: () => {},
      },
      clientHeight: 600,
      clientWidth: 800,
      scrollTop: 0,
      scrollHeight: 1800,
      offsetTop: 0,
      children: [],
      replaceChildren(...nodes: unknown[]) {
        const expanded: unknown[] = [];
        for (const node of nodes) {
          if (node && typeof node === 'object' && 'children' in node && !('tagName' in node)) {
            expanded.push(...(node as { children: unknown[] }).children);
          } else {
            expanded.push(node);
          }
        }
        div.children = expanded;
        if (div.dataset.sectionIndex !== undefined) {
          const sectionIndex = Number(div.dataset.sectionIndex);
          slotsBySection.set(sectionIndex, div);
          const first = expanded[0] as FakeIframe | undefined;
          if (first && first.tagName === 'IFRAME') {
            mountedIframesBySection.set(sectionIndex, first);
            mountStateBySection.set(sectionIndex, {
              inert: first.inert,
              pointerEvents: first.style.pointerEvents,
            });
          } else {
            mountedIframesBySection.delete(sectionIndex);
          }
        } else {
          for (const child of expanded) {
            const slotDiv = child as FakeDiv;
            if (slotDiv?.dataset?.sectionIndex !== undefined) {
              slotsBySection.set(Number(slotDiv.dataset.sectionIndex), slotDiv);
            }
          }
        }
      },
      append(...nodes: unknown[]) {
        div.children.push(...nodes);
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({ width: 800, height: 300, top: 0, bottom: 300 }),
    };
    return div;
  };

  const createIframe = (): FakeIframe => {
    const attrs = new Map<string, string>();
    const loadListeners: Array<() => void> = [];
    let currentSrc = '';
    const iframe: FakeIframe = {
      tagName: 'IFRAME',
      attrs,
      inert: false,
      style: { pointerEvents: '' },
      contentDocument: null,
      get src() {
        return currentSrc;
      },
      set src(value: string) {
        currentSrc = value;
        iframe.contentDocument = docsBySrc.get(value) ?? makeFakeChapterDoc('');
        queueMicrotask(() => {
          for (const listener of loadListeners.splice(0)) {
            listener();
          }
        });
      },
      setAttribute(name: string, value: string) {
        attrs.set(name, String(value));
      },
      getAttribute(name: string) {
        return attrs.get(name) ?? null;
      },
      addEventListener(type: string, listener: () => void) {
        if (type === 'load') {
          loadListeners.push(listener);
        }
      },
    };
    return iframe;
  };

  vi.stubGlobal(
    'CSSStyleSheet',
    class {
      replaceSync() {}
    },
  );
  vi.stubGlobal('document', {
    createElement(tag: string) {
      if (tag === 'iframe') return createIframe();
      return createDiv();
    },
    createDocumentFragment() {
      const children: unknown[] = [];
      return {
        children,
        append(...nodes: unknown[]) {
          children.push(...nodes);
        },
      };
    },
  });

  return { mountedIframesBySection, mountStateBySection, slotsBySection };
}

function makeFakeBook(sectionCount: number, docsBySrc: Map<string, Document>): EPUB {
  const sections = Array.from({ length: sectionCount }, (_, index) => {
    const src = `blob:chapter-${index}`;
    docsBySrc.set(src, makeFakeChapterDoc(`Document ${index}`));
    return {
      id: `chapter-${index}.xhtml`,
      linear: 'yes',
      load: async () => src,
      unload: () => {},
    };
  });
  return { sections } as unknown as EPUB;
}

describe('FoliateRoll per-section frame titles', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('updates only the target slot iframe when sectionIndex is provided and preserves other slot titles', async () => {
    const docsBySrc = new Map<string, Document>();
    const { mountedIframesBySection } = installRollTestDom(docsBySrc);

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    roll.setFrameTitle('Harbor Chronicles');
    roll.open(makeFakeBook(3, docsBySrc));

    roll.setFrameTitle('Chapter 1: Fog at the Pier', 0);
    roll.setFrameTitle('Chapter 2: The Bell Tower', 1);

    await roll.goTo({ index: 0 });
    await roll.goTo({ index: 1 });
    await roll.goTo({ index: 2 });

    expect(mountedIframesBySection.get(0)?.getAttribute('title')).toBe('Chapter 1: Fog at the Pier');
    expect(mountedIframesBySection.get(1)?.getAttribute('title')).toBe('Chapter 2: The Bell Tower');
    expect(mountedIframesBySection.get(2)?.getAttribute('title')).toBe('Harbor Chronicles');

    // Updating section 1's title does not overwrite sections 0 or 2
    roll.setFrameTitle('  Chapter 2: Updated Title  ', 1);
    expect(mountedIframesBySection.get(0)?.getAttribute('title')).toBe('Chapter 1: Fog at the Pier');
    expect(mountedIframesBySection.get(1)?.getAttribute('title')).toBe('Chapter 2: Updated Title');
    expect(mountedIframesBySection.get(2)?.getAttribute('title')).toBe('Harbor Chronicles');

    roll.destroy();
  });

  it('keeps single-argument setFrameTitle as book-level fallback without overwriting section-specific titles', async () => {
    const docsBySrc = new Map<string, Document>();
    const { mountedIframesBySection } = installRollTestDom(docsBySrc);

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    roll.setFrameTitle('Initial Book Title');
    roll.open(makeFakeBook(3, docsBySrc));
    roll.setFrameTitle('Chapter 1: Specific Title', 0);

    await roll.goTo({ index: 0 });
    await roll.goTo({ index: 1 });

    expect(mountedIframesBySection.get(0)?.getAttribute('title')).toBe('Chapter 1: Specific Title');
    expect(mountedIframesBySection.get(1)?.getAttribute('title')).toBe('Initial Book Title');

    // Updating book-level fallback updates only slots without a per-section title
    roll.setFrameTitle('Renamed Book Title');
    expect(mountedIframesBySection.get(0)?.getAttribute('title')).toBe('Chapter 1: Specific Title');
    expect(mountedIframesBySection.get(1)?.getAttribute('title')).toBe('Renamed Book Title');

    // Blank fallback title normalizes to 'Book content'
    roll.setFrameTitle('   ');
    expect(mountedIframesBySection.get(0)?.getAttribute('title')).toBe('Chapter 1: Specific Title');
    expect(mountedIframesBySection.get(1)?.getAttribute('title')).toBe('Book content');

    roll.destroy();
  });

  it('retains per-section titles across slot unload and reload, and clears them when opening a new book', async () => {
    const docsBySrc = new Map<string, Document>();
    const { mountedIframesBySection } = installRollTestDom(docsBySrc);

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    roll.setFrameTitle('Fallback Book Title');
    // 6 sections so navigating to index 5 exceeds UNLOAD_WINDOW_SLOTS (3) and unloads slot 0
    roll.open(makeFakeBook(6, docsBySrc));
    roll.setFrameTitle('Prologue: The Storm', 0);
    roll.setFrameTitle('Chapter 5: Safe Harbor', 5);

    await roll.goTo({ index: 0 });
    expect(mountedIframesBySection.get(0)?.getAttribute('title')).toBe('Prologue: The Storm');

    // Navigating far away unloads distant slot 0
    await roll.goTo({ index: 5 });
    expect(mountedIframesBySection.has(0)).toBe(false);
    expect(mountedIframesBySection.get(5)?.getAttribute('title')).toBe('Chapter 5: Safe Harbor');

    // Navigating back reloads slot 0 with its stored per-section title intact
    await roll.goTo({ index: 0 });
    expect(mountedIframesBySection.get(0)?.getAttribute('title')).toBe('Prologue: The Storm');

    // Opening a new book clears stale per-section titles via #clearSlots()
    roll.open(makeFakeBook(2, docsBySrc));
    await roll.goTo({ index: 0 });
    expect(mountedIframesBySection.get(0)?.getAttribute('title')).toBe('Fallback Book Title');

    roll.destroy();
  });
});

interface FakeImageElement {
  complete: boolean;
  loading: string;
  naturalWidth: number;
  naturalHeight: number;
  getAttribute(name: string): string | null;
  addEventListener(type: string, listener: () => void, options?: { once?: boolean }): void;
  dispatchLoad(): void;
}

function makeFakeImage(options: { readonly complete?: boolean; readonly loading?: string } = {}): FakeImageElement {
  const listeners = new Map<string, Array<() => void>>();
  const img: FakeImageElement = {
    complete: options.complete ?? false,
    loading: options.loading ?? 'eager',
    naturalWidth: 0,
    naturalHeight: 0,
    getAttribute(name: string) {
      return name === 'loading' ? img.loading : null;
    },
    addEventListener(type: string, listener: () => void) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    dispatchLoad() {
      img.complete = true;
      for (const listener of (listeners.get('load') ?? []).splice(0)) {
        listener();
      }
    },
  };
  return img;
}

describe('FoliateRoll iframe inert gating, early load dispatch, and lazy image handling', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps the mounted iframe inert with pointerEvents=none until load, create-overlayer, and initial sizing complete', async () => {
    const docsBySrc = new Map<string, Document>();
    const { mountedIframesBySection, mountStateBySection, slotsBySection } = installRollTestDom(docsBySrc);

    const events: string[] = [];
    const statesDuringEvents: Array<{
      event: string;
      inert: boolean | undefined;
      pointerEvents: string | undefined;
    }> = [];

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    roll.open(makeFakeBook(1, docsBySrc));

    roll.addEventListener('load', () => {
      const iframe = mountedIframesBySection.get(0);
      events.push('load');
      statesDuringEvents.push({
        event: 'load',
        inert: iframe?.inert,
        pointerEvents: iframe?.style.pointerEvents,
      });
    });

    roll.addEventListener('create-overlayer', () => {
      const iframe = mountedIframesBySection.get(0);
      events.push('create-overlayer');
      statesDuringEvents.push({
        event: 'create-overlayer',
        inert: iframe?.inert,
        pointerEvents: iframe?.style.pointerEvents,
      });
    });

    await roll.goTo({ index: 0 });

    // Verified synchronously at the exact moment slot.element.replaceChildren(iframe) was called
    expect(mountStateBySection.get(0)).toEqual({
      inert: true,
      pointerEvents: 'none',
    });

    expect(events).toEqual(['load', 'create-overlayer']);
    expect(statesDuringEvents).toEqual([
      { event: 'load', inert: true, pointerEvents: 'none' },
      { event: 'create-overlayer', inert: true, pointerEvents: 'none' },
    ]);

    const mountedAfterLoad = mountedIframesBySection.get(0);
    expect(mountedAfterLoad?.inert).toBe(false);
    expect(mountedAfterLoad?.style.pointerEvents).toBe('');
    expect(slotsBySection.get(0)?.style.height).toBe('300px');

    roll.destroy();
  });

  it('dispatches load before awaiting incomplete eager images and re-measures slot height once they load', async () => {
    const docsBySrc = new Map<string, Document>();
    const { mountedIframesBySection, slotsBySection } = installRollTestDom(docsBySrc);

    const eagerImg = makeFakeImage({ complete: false, loading: 'eager' });
    let docHeight = 300;
    const chapterDoc = {
      title: 'Chapter with eager image',
      documentElement: {
        localName: 'html',
        style: { setProperty: () => {} },
        get scrollHeight() {
          return docHeight;
        },
        getBoundingClientRect: () => ({ height: docHeight }),
      },
      body: {
        children: [],
        firstElementChild: null,
        get scrollHeight() {
          return docHeight;
        },
        getBoundingClientRect: () => ({ height: docHeight }),
      },
      querySelector: () => null,
      querySelectorAll: (selector: string) => (selector === 'img' ? [eagerImg] : []),
    } as unknown as Document;

    docsBySrc.set('blob:eager-ch', chapterDoc);
    const book = {
      sections: [
        {
          id: 'eager.xhtml',
          linear: 'yes',
          load: async () => 'blob:eager-ch',
          unload: () => {},
        },
      ],
    } as unknown as EPUB;

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    roll.open(book);

    const order: string[] = [];
    roll.addEventListener('load', () => {
      order.push('load');
      // Eager image is still incomplete when load dispatches
      expect(eagerImg.complete).toBe(false);
    });

    let goToResolved = false;
    const goToPromise = roll.goTo({ index: 0 }).then(() => {
      goToResolved = true;
      order.push('goTo-resolved');
    });

    // Wait a couple of microtasks for iframe load -> early custom 'load' event -> waitForDocumentImages
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(order).toEqual(['load']);
    expect(goToResolved).toBe(false);
    // Iframe is already interactive because load + create-overlayer + initial sizing finished
    expect(mountedIframesBySection.get(0)?.inert).toBe(false);
    expect(mountedIframesBySection.get(0)?.style.pointerEvents).toBe('');
    expect(slotsBySection.get(0)?.style.height).toBe('300px');

    // Now finish loading the eager image with taller layout
    docHeight = 720;
    eagerImg.dispatchLoad();
    await goToPromise;

    expect(order).toEqual(['load', 'goTo-resolved']);
    expect(slotsBySection.get(0)?.style.height).toBe('720px');

    roll.destroy();
  });

  it('skips loading="lazy" images in waitForDocumentImages and re-measures slot height when a lazy image later loads', async () => {
    vi.useFakeTimers();
    const docsBySrc = new Map<string, Document>();
    const { slotsBySection } = installRollTestDom(docsBySrc);

    const lazyImg = makeFakeImage({ complete: false, loading: 'lazy' });
    let docHeight = 400;
    const chapterDoc = {
      title: 'Chapter with lazy image',
      documentElement: {
        localName: 'html',
        style: { setProperty: () => {} },
        get scrollHeight() {
          return docHeight;
        },
        getBoundingClientRect: () => ({ height: docHeight }),
      },
      body: {
        children: [],
        firstElementChild: null,
        get scrollHeight() {
          return docHeight;
        },
        getBoundingClientRect: () => ({ height: docHeight }),
      },
      querySelector: () => null,
      querySelectorAll: (selector: string) => (selector === 'img' ? [lazyImg] : []),
    } as unknown as Document;

    docsBySrc.set('blob:lazy-ch', chapterDoc);
    const book = {
      sections: [
        {
          id: 'lazy.xhtml',
          linear: 'yes',
          load: async () => 'blob:lazy-ch',
          unload: () => {},
        },
      ],
    } as unknown as EPUB;

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    roll.open(book);

    // Must resolve without advancing fake timers (proving it does NOT wait for IMAGE_LOAD_TIMEOUT_MS = 4000ms)
    await roll.goTo({ index: 0 });
    expect(lazyImg.complete).toBe(false);
    expect(slotsBySection.get(0)?.style.height).toBe('400px');

    // When the lazy image later loads, the image load listener re-measures the slot height
    docHeight = 950;
    lazyImg.dispatchLoad();
    expect(slotsBySection.get(0)?.style.height).toBe('950px');

    roll.destroy();
  });
});

interface LayoutTextNode {
  readonly nodeType: 3;
  readonly nodeValue: string;
  parentNode: LayoutElement | null;
  readonly ownerDocument: LayoutDocument;
  readonly lines: ReadonlyArray<{ readonly start: number; readonly end: number; readonly top: number; readonly bottom: number }>;
}

interface LayoutElement {
  readonly nodeType: 1;
  readonly localName: string;
  readonly tagName: string;
  readonly childNodes: Array<LayoutElement | LayoutTextNode>;
  parentNode: LayoutElement | null;
  readonly ownerDocument: LayoutDocument;
}

interface LayoutRange {
  startContainer: LayoutElement | LayoutTextNode;
  startOffset: number;
  endContainer: LayoutElement | LayoutTextNode;
  endOffset: number;
  readonly collapsed: boolean;
  setStart(node: LayoutElement | LayoutTextNode, offset: number): void;
  setEnd(node: LayoutElement | LayoutTextNode, offset: number): void;
  selectNodeContents(node: LayoutElement | LayoutTextNode): void;
  collapse(toStart?: boolean): void;
  getBoundingClientRect?: () => { top: number; bottom: number; width: number; height: number };
}

interface LayoutDocument {
  readonly title: string;
  readonly documentElement: {
    localName: string;
    style: { setProperty: () => void };
    scrollHeight: number;
    getBoundingClientRect: () => { height: number };
  };
  readonly body: LayoutElement & {
    children: unknown[];
    firstElementChild: unknown;
    scrollHeight: number;
    getBoundingClientRect: () => { height: number };
  };
  querySelector: () => null;
  querySelectorAll: () => [];
  createRange: () => LayoutRange;
}

function makeLayoutChapterDoc(
  paragraphs: ReadonlyArray<{
    readonly text: string;
    readonly lines: ReadonlyArray<{ readonly start: number; readonly end: number; readonly top: number; readonly bottom: number }>;
  }>,
  options: {
    readonly docHeight?: number;
    readonly omitRects?: boolean;
    readonly zeroRects?: boolean;
  } = {},
): { readonly doc: Document; readonly textNodes: readonly LayoutTextNode[] } {
  const docHeight = options.docHeight ?? 1200;
  const textNodes: LayoutTextNode[] = [];

  const doc: LayoutDocument = {
    title: 'Laid-out chapter',
    documentElement: {
      localName: 'html',
      style: { setProperty: () => {} },
      scrollHeight: docHeight,
      getBoundingClientRect: () => ({ height: docHeight }),
    },
    body: null as unknown as LayoutDocument['body'],
    querySelector: () => null,
    querySelectorAll: () => [],
    createRange() {
      const range: LayoutRange = {
        startContainer: doc.body,
        startOffset: 0,
        endContainer: doc.body,
        endOffset: 0,
        get collapsed(): boolean {
          return range.startContainer === range.endContainer && range.startOffset === range.endOffset;
        },
        setStart(node, offset) {
          range.startContainer = node;
          range.startOffset = offset;
        },
        setEnd(node, offset) {
          range.endContainer = node;
          range.endOffset = offset;
        },
        selectNodeContents(node) {
          range.startContainer = node;
          range.startOffset = 0;
          range.endContainer = node;
          range.endOffset = node.nodeType === 1 ? node.childNodes.length : node.nodeValue.length;
        },
        collapse(toStart = false) {
          if (toStart) {
            range.endContainer = range.startContainer;
            range.endOffset = range.startOffset;
          } else {
            range.startContainer = range.endContainer;
            range.startOffset = range.endOffset;
          }
        },
      };
      if (!options.omitRects) {
        range.getBoundingClientRect = () => {
          if (options.zeroRects || range.startContainer.nodeType !== 3) {
            return { top: 0, bottom: 0, width: 0, height: 0 };
          }
          const node = range.startContainer;
          const start = range.startOffset;
          const end = range.endContainer === node ? range.endOffset : node.nodeValue.length;
          let top = Infinity;
          let bottom = -Infinity;
          for (const line of node.lines) {
            if (line.end > start && line.start < end) {
              top = Math.min(top, line.top);
              bottom = Math.max(bottom, line.bottom);
            }
          }
          if (!Number.isFinite(top) || !Number.isFinite(bottom)) {
            return { top: 0, bottom: 0, width: 0, height: 0 };
          }
          return { top, bottom, width: 500, height: Math.max(0, bottom - top) };
        };
      }
      return range;
    },
  };

  const body: LayoutDocument['body'] = {
    nodeType: 1,
    localName: 'body',
    tagName: 'BODY',
    childNodes: [],
    parentNode: null,
    ownerDocument: doc,
    children: [],
    firstElementChild: null,
    scrollHeight: docHeight,
    getBoundingClientRect: () => ({ height: docHeight }),
  };
  (doc as { body: LayoutDocument['body'] }).body = body;

  for (const para of paragraphs) {
    const p: LayoutElement = {
      nodeType: 1,
      localName: 'p',
      tagName: 'P',
      childNodes: [],
      parentNode: body,
      ownerDocument: doc,
    };
    const textNode: LayoutTextNode = {
      nodeType: 3,
      nodeValue: para.text,
      parentNode: p,
      ownerDocument: doc,
      lines: para.lines,
    };
    p.childNodes.push(textNode);
    body.childNodes.push(p);
    textNodes.push(textNode);
  }

  return { doc: doc as unknown as Document, textNodes };
}

describe('FoliateRoll viewport-aware relocate range', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('advances the relocate Range end with viewport bottom and stops strictly before off-screen text', async () => {
    vi.useFakeTimers();
    const docsBySrc = new Map<string, Document>();
    const { slotsBySection } = installRollTestDom(docsBySrc);

    // Override createElement to capture scroll listener on #container
    const baseCreateElement = document.createElement.bind(document);
    let containerDiv: FakeDiv | null = null;
    const containerScrollListeners: Array<() => void> = [];
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = baseCreateElement(tag);
      if (tag === 'div' && !containerDiv) {
        containerDiv = el as unknown as FakeDiv;
        containerDiv.addEventListener = (type: string, listener: () => void) => {
          if (type === 'scroll') {
            containerScrollListeners.push(listener);
          }
        };
      }
      return el;
    });

    // Paragraph 0: y=0..250 (fully visible at scrollTop=0, clientHeight=600)
    // Paragraph 1: multi-line straddling y=500..800:
    //   line 1: chars 0..24 at y=500..590 (inside viewport bottom 600)
    //   line 2: chars 24..54 at y=610..700 (below viewport bottom 600 -> spoiler!)
    //   line 3: chars 54..80 at y=710..800 (below viewport bottom 600 -> spoiler!)
    // Paragraph 2: y=850..1100 (completely off-screen at scrollTop=0)
    const p0Text = 'Jim Hawkins opened the door.';
    const p1Text = 'Billy Bones entered now. Long John Silver waited. Secret ending hidden ahead.';
    const p2Text = 'Captain Smollett revealed the final twist.';
    const { doc, textNodes } = makeLayoutChapterDoc(
      [
        {
          text: p0Text,
          lines: [{ start: 0, end: p0Text.length, top: 0, bottom: 250 }],
        },
        {
          text: p1Text,
          lines: [
            { start: 0, end: 24, top: 500, bottom: 590 },
            { start: 24, end: 50, top: 610, bottom: 700 },
            { start: 50, end: p1Text.length, top: 710, bottom: 800 },
          ],
        },
        {
          text: p2Text,
          lines: [{ start: 0, end: p2Text.length, top: 850, bottom: 1100 }],
        },
      ],
      { docHeight: 1200 },
    );

    docsBySrc.set('blob:ch0', doc);
    const book = {
      sections: [
        {
          id: 'ch0.xhtml',
          linear: 'yes',
          load: async () => 'blob:ch0',
          unload: () => {},
        },
      ],
    } as unknown as EPUB;

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    const relocates: Array<{ index: number; range: Range | null; reason: string }> = [];
    roll.addEventListener('relocate', (ev) => {
      const detail = (ev as CustomEvent<{ index: number; range: Range | null; reason: string }>).detail;
      relocates.push(detail);
    });

    roll.open(book);
    expect(containerDiv).not.toBeNull();
    containerDiv!.clientHeight = 600;
    containerDiv!.scrollHeight = 1200;

    await roll.goTo({ index: 0 });
    expect(relocates).toHaveLength(1);
    const initialRange = relocates[0]!.range!;
    expect(initialRange).not.toBeNull();
    // Starts at p0 offset 0 and stops at p1 offset 24 (before "Long John Silver" at y=610)
    expect(initialRange.startContainer).toBe(textNodes[0]);
    expect(initialRange.startOffset).toBe(0);
    expect(initialRange.endContainer).toBe(textNodes[1]);
    expect(initialRange.endOffset).toBe(24);

    // Scroll down to scrollTop = 200 -> visible band [200, 800]
    containerDiv!.scrollTop = 200;
    for (const listener of containerScrollListeners) {
      listener();
    }
    vi.advanceTimersByTime(100);

    expect(relocates).toHaveLength(2);
    const midRange = relocates[1]!.range!;
    expect(midRange.startContainer).toBe(textNodes[0]);
    expect(midRange.endContainer).toBe(textNodes[1]);
    expect(midRange.endOffset).toBe(p1Text.length);

    // Scroll down to scrollTop = 600 -> visible band [600, 1200]
    containerDiv!.scrollTop = 600;
    for (const listener of containerScrollListeners) {
      listener();
    }
    vi.advanceTimersByTime(100);

    expect(relocates).toHaveLength(3);
    const bottomRange = relocates[2]!.range!;
    // Starts at line 2 of p1 (offset 24, y=610..700) and ends at end of p2 (y=850..1100)
    expect(bottomRange.startContainer).toBe(textNodes[1]);
    expect(bottomRange.startOffset).toBe(24);
    expect(bottomRange.endContainer).toBe(textNodes[2]);
    expect(bottomRange.endOffset).toBe(p2Text.length);

    expect(slotsBySection.get(0)?.style.height).toBe('1200px');
    roll.destroy();
  });

  it('subtracts slot.element.offsetTop when computing visible band for later slots', async () => {
    const docsBySrc = new Map<string, Document>();
    const { slotsBySection } = installRollTestDom(docsBySrc);

    const ch0 = makeLayoutChapterDoc(
      [{ text: 'Chapter zero text.', lines: [{ start: 0, end: 18, top: 0, bottom: 200 }] }],
      { docHeight: 800 },
    );
    const ch1TextA = 'First visible line of chapter one.';
    const ch1TextB = 'Offscreen spoiler in chapter one.';
    const ch1 = makeLayoutChapterDoc(
      [
        { text: ch1TextA, lines: [{ start: 0, end: ch1TextA.length, top: 20, bottom: 220 }] },
        { text: ch1TextB, lines: [{ start: 0, end: ch1TextB.length, top: 700, bottom: 900 }] },
      ],
      { docHeight: 1000 },
    );

    docsBySrc.set('blob:slot0', ch0.doc);
    docsBySrc.set('blob:slot1', ch1.doc);

    const book = {
      sections: [
        { id: 'ch0', linear: 'yes', load: async () => 'blob:slot0', unload: () => {} },
        { id: 'ch1', linear: 'yes', load: async () => 'blob:slot1', unload: () => {} },
      ],
    } as unknown as EPUB;

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    const relocates: Array<{ index: number; range: Range | null }> = [];
    roll.addEventListener('relocate', (ev) => {
      relocates.push((ev as CustomEvent<{ index: number; range: Range | null }>).detail);
    });

    roll.open(book);
    // Position slot 1 at offsetTop = 800
    slotsBySection.get(1)!.offsetTop = 800;

    await roll.goTo({ index: 1 });
    expect(relocates).toHaveLength(1);
    const range = relocates[0]!.range!;
    // Container scrollTop is 800, clientHeight is 600 -> local visible band is [0, 600]
    expect(range.startContainer).toBe(ch1.textNodes[0]);
    expect(range.startOffset).toBe(0);
    expect(range.endContainer).toBe(ch1.textNodes[0]);
    expect(range.endOffset).toBe(ch1TextA.length);

    roll.destroy();
  });

  it('returns safe non-spoiler ranges when text is below viewport, above viewport, or layout rects are unavailable', () => {
    // 1. All text starts below visibleBottom (e.g. tall illustration at top of chapter)
    const belowDoc = makeLayoutChapterDoc([
      { text: 'Spoiler below illustration.', lines: [{ start: 0, end: 27, top: 700, bottom: 760 }] },
    ]);
    const belowRange = findVisibleRange(belowDoc.doc, 0, 600)!;
    expect(belowRange.collapsed).toBe(true);
    expect(belowRange.startContainer).toBe(belowDoc.doc.body);
    expect(belowRange.endOffset).toBe(0);

    // 2. All text is above visibleTop (scrolled into trailing whitespace/image)
    const aboveDoc = makeLayoutChapterDoc([
      { text: 'Earlier text in chapter.', lines: [{ start: 0, end: 24, top: 0, bottom: 200 }] },
    ]);
    const aboveRange = findVisibleRange(aboveDoc.doc, 400, 1000)!;
    expect(aboveRange.startContainer).toBe(aboveDoc.textNodes[0]);
    expect(aboveRange.startOffset).toBe(24);
    expect(aboveRange.endContainer).toBe(aboveDoc.textNodes[0]);
    expect(aboveRange.endOffset).toBe(24);

    // 3. Headless fallback when getBoundingClientRect is missing
    const noRectsDoc = makeLayoutChapterDoc(
      [{ text: 'Headless chapter prose.', lines: [] }],
      { omitRects: true },
    );
    const noRectsRange = findVisibleRange(noRectsDoc.doc, 0, 600)!;
    expect(noRectsRange.startContainer).toBe(noRectsDoc.textNodes[0]);
    expect(noRectsRange.startOffset).toBe(0);
    expect(noRectsRange.endContainer).toBe(noRectsDoc.textNodes[0]);
    expect(noRectsRange.endOffset).toBe(1);

    // 4. Headless fallback when getBoundingClientRect returns all zeros
    const zeroRectsDoc = makeLayoutChapterDoc(
      [{ text: 'Zero-rect chapter prose.', lines: [] }],
      { zeroRects: true },
    );
    const zeroRectsRange = findVisibleRange(zeroRectsDoc.doc, 0, 600)!;
    expect(zeroRectsRange.startContainer).toBe(zeroRectsDoc.textNodes[0]);
    expect(zeroRectsRange.startOffset).toBe(0);
    expect(zeroRectsRange.endOffset).toBe(1);

    // 5. Clamped empty viewport (visibleBottom <= visibleTop) never advances past offset 0
    const emptyBandRange = findVisibleRange(belowDoc.doc, 0, 0)!;
    expect(emptyBandRange.startOffset).toBe(0);
    expect(emptyBandRange.endOffset).toBe(0);
  });
});

describe('FoliateRoll programmatic read-aloud scroll relocates', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function setupTwoChapterRoll(
    clientHeight = 600,
    options?: {
      readonly ch0Height?: number;
      readonly ch1Height?: number;
      readonly clampScroll?: boolean;
    },
  ) {
    const ch0Height = options?.ch0Height ?? 800;
    const ch1Height = options?.ch1Height ?? 1000;
    const clampScroll = options?.clampScroll ?? false;
    const docsBySrc = new Map<string, Document>();
    const { slotsBySection } = installRollTestDom(docsBySrc);

    const baseCreateElement = document.createElement.bind(document);
    let containerDiv: FakeDiv | null = null;
    const containerScrollListeners: Array<() => void> = [];
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = baseCreateElement(tag);
      if (tag === 'div' && !containerDiv) {
        containerDiv = el as unknown as FakeDiv;
        containerDiv.addEventListener = (type: string, listener: () => void) => {
          if (type === 'scroll') {
            containerScrollListeners.push(listener);
          }
        };
        if (clampScroll) {
          let rawScrollTop = 0;
          Object.defineProperty(containerDiv, 'scrollTop', {
            configurable: true,
            get: () => rawScrollTop,
            set: (value: number) => {
              const maxScroll = Math.max(0, containerDiv!.scrollHeight - containerDiv!.clientHeight);
              rawScrollTop = Math.max(0, Math.min(maxScroll, value));
            },
          });
        }
      }
      return el;
    });

    const ch0 = makeLayoutChapterDoc(
      [{ text: 'Chapter zero prose.', lines: [{ start: 0, end: 19, top: 0, bottom: 200 }] }],
      { docHeight: ch0Height },
    );
    const ch1 = makeLayoutChapterDoc(
      [{ text: 'Chapter one opening sentence.', lines: [{ start: 0, end: 29, top: 10, bottom: 40 }] }],
      { docHeight: ch1Height },
    );

    docsBySrc.set('blob:ra-slot0', ch0.doc);
    docsBySrc.set('blob:ra-slot1', ch1.doc);

    const book = {
      sections: [
        { id: 'ch0', linear: 'yes', load: async () => 'blob:ra-slot0', unload: () => {} },
        { id: 'ch1', linear: 'yes', load: async () => 'blob:ra-slot1', unload: () => {} },
      ],
    } as unknown as EPUB;

    const roll = new FoliateRoll();
    roll.setAttribute('mode', 'continuous');
    const relocates: Array<{ index: number; fraction: number; reason: string }> = [];
    roll.addEventListener('relocate', (ev) => {
      relocates.push((ev as CustomEvent<{ index: number; fraction: number; reason: string }>).detail);
    });

    roll.open(book);
    expect(containerDiv).not.toBeNull();
    containerDiv!.clientHeight = clientHeight;
    containerDiv!.scrollHeight = ch0Height + ch1Height;
    slotsBySection.get(0)!.offsetTop = 0;
    slotsBySection.get(1)!.offsetTop = ch0Height;

    await roll.goTo({ index: 0 });
    await roll.goTo({ index: 1 });
    relocates.length = 0;

    const fireScroll = () => {
      for (const listener of containerScrollListeners) {
        listener();
      }
    };

    const fireScrollAndSettle = () => {
      fireScroll();
      vi.advanceTimersByTime(100);
    };

    return { roll, container: containerDiv!, relocates, fireScroll, fireScrollAndSettle };
  }

  function makeRangeAt(top: number, bottom: number): Range {
    return {
      getBoundingClientRect: () => ({ top, bottom, left: 0, right: 400, width: 400, height: bottom - top }),
    } as unknown as Range;
  }

  it('resolves chapter-top scrollRangeIntoView on viewports taller than 400px to the target section with reason="read-aloud"', async () => {
    vi.useFakeTimers();
    const { roll, container, relocates, fireScrollAndSettle } = await setupTwoChapterRoll(600);

    // Start scrolled above chapter 1 (view band [200, 800]); sentence is near chapter 1 top (rectTop = 800 + 10 = 810).
    // targetTop = 810 - Math.round(600 * 0.25) = 660.
    // A naive probe at 660 + Math.min(150, 100) = 760 would land in chapter 0 (< 800).
    container.scrollTop = 200;
    expect(roll.scrollRangeIntoView(1, makeRangeAt(10, 40), { instant: true })).toBe(true);
    expect(container.scrollTop).toBe(660);

    // Settle within 2px tolerance -> emits 'read-aloud' for section 1 (not 'scroll' for section 0)
    container.scrollTop = 661.5;
    fireScrollAndSettle();

    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.index).toBe(1);
    expect(relocates[0]?.reason).toBe('read-aloud');

    // Subsequent manual scroll at the same band uses #resolveActiveSlot() and emits 'scroll'
    container.scrollTop = 650;
    fireScrollAndSettle();

    expect(relocates).toHaveLength(2);
    expect(relocates[1]?.index).toBe(0);
    expect(relocates[1]?.reason).toBe('scroll');

    roll.destroy();
  });

  it('falls back to #resolveActiveSlot() with reason="scroll" when manual scrolling overrides targetTop, and clears pending state in goTo/scrollContent', async () => {
    vi.useFakeTimers();
    const { roll, container, relocates, fireScrollAndSettle } = await setupTwoChapterRoll(600);

    // 1. User manually scrolls away (> 2px) before settle -> emits 'scroll' for resolved slot
    container.scrollTop = 200;
    expect(roll.scrollRangeIntoView(1, makeRangeAt(10, 40), { instant: true })).toBe(true);
    expect(container.scrollTop).toBe(660);
    container.scrollTop = 100;
    fireScrollAndSettle();

    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.index).toBe(0);
    expect(relocates[0]?.reason).toBe('scroll');

    // 2. No-op scrollRangeIntoView (targetTop === scrollTop) does not arm pending read-aloud state
    container.scrollTop = 0;
    expect(roll.scrollRangeIntoView(0, makeRangeAt(10, 40), { instant: true })).toBe(true);
    expect(container.scrollTop).toBe(0);
    container.scrollTop = 1;
    fireScrollAndSettle();
    expect(relocates.at(-1)?.reason).toBe('scroll');

    // 3. scrollContent clears pending read-aloud state
    container.scrollTop = 200;
    expect(roll.scrollRangeIntoView(1, makeRangeAt(10, 40), { instant: true })).toBe(true);
    expect(roll.scrollContent({ delta: 50, instant: true })).toBe(true);
    fireScrollAndSettle();
    expect(relocates.at(-1)?.reason).toBe('scroll');

    // 4. goTo clears pending read-aloud state
    container.scrollTop = 200;
    expect(roll.scrollRangeIntoView(1, makeRangeAt(10, 40), { instant: true })).toBe(true);
    await roll.goTo({ index: 0 });
    fireScrollAndSettle();
    expect(relocates.at(-1)?.reason).toBe('scroll');

    roll.destroy();
  });

  it('keeps goTo scroll settlement anchored to a short final chapter when scrollTop clamps at maxScroll', async () => {
    vi.useFakeTimers();
    const { roll, container, relocates, fireScroll, fireScrollAndSettle } =
      await setupTwoChapterRoll(720, {
        ch0Height: 1200,
        ch1Height: 250,
        clampScroll: true,
      });

    // maxScroll = 1450 - 720 = 730; probeY = 730 + 100 = 830 (< 1200, inside chapter 0).
    await roll.goTo({ index: 1 });
    expect(container.scrollTop).toBe(730);
    expect(relocates.at(-1)).toMatchObject({ index: 1, reason: 'navigation' });
    relocates.length = 0;

    // First sentence is already inside [viewTop + 48, viewBottom - 48] = [778, 1402] -> returns false
    expect(roll.scrollRangeIntoView(1, makeRangeAt(20, 48), { instant: true })).toBe(false);

    // Settling after 100ms stays anchored to chapter 1 (not probed back to chapter 0)
    fireScrollAndSettle();
    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.index).toBe(1);
    expect(relocates[0]?.reason).toBe('scroll');

    // No-op scrollRangeIntoView inside the bottom padding band (targetTop === scrollTop at maxScroll)
    // also preserves #pendingNavigationScroll
    await roll.goTo({ index: 1 });
    relocates.length = 0;
    expect(roll.scrollRangeIntoView(1, makeRangeAt(210, 240), { instant: true })).toBe(true);
    expect(container.scrollTop).toBe(730);
    fireScrollAndSettle();
    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.index).toBe(1);
    expect(relocates[0]?.reason).toBe('scroll');

    // A queued scroll timer from before goTo is cancelled and settles to the target chapter
    container.scrollTop = 730;
    fireScroll();
    vi.advanceTimersByTime(50);
    await roll.goTo({ index: 1 });
    relocates.length = 0;
    vi.advanceTimersByTime(60);
    expect(relocates).toHaveLength(0);
    fireScrollAndSettle();
    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.index).toBe(1);
    expect(relocates[0]?.reason).toBe('scroll');

    roll.destroy();
  });

  it('resolves to the previous chapter when the reader manually scrolls >2px away from a clamped goTo target', async () => {
    vi.useFakeTimers();
    const { roll, container, relocates, fireScrollAndSettle } = await setupTwoChapterRoll(720, {
      ch0Height: 1200,
      ch1Height: 250,
      clampScroll: true,
    });

    await roll.goTo({ index: 1 });
    expect(container.scrollTop).toBe(730);
    relocates.length = 0;

    // Manual scroll >2px away before settle falls back to #resolveActiveSlot() -> chapter 0
    container.scrollTop = 720;
    fireScrollAndSettle();
    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.index).toBe(0);
    expect(relocates[0]?.reason).toBe('scroll');

    // After a clamped goTo settles, a subsequent manual scroll back into chapter 0 also resolves to chapter 0
    await roll.goTo({ index: 1 });
    relocates.length = 0;
    fireScrollAndSettle();
    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.index).toBe(1);

    container.scrollTop = 725;
    fireScrollAndSettle();
    expect(relocates).toHaveLength(2);
    expect(relocates[1]?.index).toBe(0);
    expect(relocates[1]?.reason).toBe('scroll');

    roll.destroy();
  });
});
