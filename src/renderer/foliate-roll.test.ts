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

import { FoliateRoll, getRollDocumentViewport } from './foliate-roll';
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

  return { mountedIframesBySection, slotsBySection };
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
