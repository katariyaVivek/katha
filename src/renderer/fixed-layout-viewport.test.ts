import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeElement {
  tagName: string;
  style: Record<string, string>;
  attributes: Map<string, string>;
  children: FakeElement[];
  parentElement?: FakeElement;
  contentDocument?: Document;
  listeners: Map<string, Array<() => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: FakeElement[]): void;
  replaceChildren(...nodes: FakeElement[]): void;
  addEventListener(type: string, cb: () => void): void;
  querySelectorAll(selector: string): FakeElement[];
  src?: string;
}

function createFakeElement(tagName: string, onSrcAssigned?: (el: FakeElement, src: string) => void): FakeElement {
  let _src = '';
  const el: FakeElement = {
    tagName: tagName.toUpperCase(),
    style: {},
    attributes: new Map(),
    children: [],
    listeners: new Map(),
    setAttribute(name, value) {
      this.attributes.set(name, value);
    },
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    },
    append(...nodes) {
      for (const node of nodes) {
        node.parentElement = this;
      }
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
    addEventListener(type, cb) {
      const list = this.listeners.get(type) ?? [];
      list.push(cb);
      this.listeners.set(type, list);
    },
    querySelectorAll(selector) {
      const result: FakeElement[] = [];
      const target = selector.toUpperCase();
      const visit = (node: FakeElement) => {
        for (const child of node.children) {
          if (child.tagName === target) result.push(child);
          visit(child);
        }
      };
      visit(this);
      return result;
    },
    get src() {
      return _src;
    },
    set src(value: string) {
      _src = value;
      onSrcAssigned?.(this, value);
    },
  };
  return el;
}

function createViewportDoc(viewportContent: string | null): Document {
  return {
    documentElement: { localName: 'html' },
    querySelector(selector: string) {
      if (selector === 'meta[name="viewport"]' && viewportContent !== null) {
        return {
          getAttribute(attr: string) {
            return attr === 'content' ? viewportContent : null;
          },
        };
      }
      return null;
    },
  } as unknown as Document;
}

describe('fixed-layout.js viewport parsing and device-size resolution', () => {
  let resizeCallbacks: Array<() => void> = [];
  let hostRect = { width: 1280, height: 740 };
  let lastCreatedIframes: FakeElement[] = [];
  let nextIframeDoc: Document = createViewportDoc('width=900, height=600');

  beforeEach(() => {
    resizeCallbacks = [];
    hostRect = { width: 1280, height: 740 };
    lastCreatedIframes = [];
    nextIframeDoc = createViewportDoc('width=900, height=600');

    class FakeHTMLElement extends EventTarget {
      #shadow: FakeElement & { adoptedStyleSheets: unknown[] };
      #attrs = new Map<string, string>();
      constructor() {
        super();
        this.#shadow = Object.assign(createFakeElement('shadow-root'), { adoptedStyleSheets: [] });
      }
      attachShadow() {
        return this.#shadow;
      }
      setAttribute(name: string, value: string) {
        const prev = this.#attrs.get(name) ?? null;
        this.#attrs.set(name, value);
        const ctor = this.constructor as unknown as { observedAttributes?: string[] };
        if (ctor.observedAttributes?.includes(name)) {
          (
            this as unknown as {
              attributeChangedCallback?: (attrName: string, oldVal: string | null, newVal: string) => void;
            }
          ).attributeChangedCallback?.(name, prev, value);
        }
      }
      getBoundingClientRect() {
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: hostRect.width,
          bottom: hostRect.height,
          width: hostRect.width,
          height: hostRect.height,
        };
      }
    }

    class FakeResizeObserver {
      #cb: () => void;
      constructor(cb: () => void) {
        this.#cb = cb;
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {
        resizeCallbacks = resizeCallbacks.filter((c) => c !== this.#cb);
      }
    }

    class FakeCSSStyleSheet {
      replaceSync() {}
    }

    const defined = new Map<string, CustomElementConstructor>();
    vi.stubGlobal('HTMLElement', FakeHTMLElement);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('CSSStyleSheet', FakeCSSStyleSheet);
    vi.stubGlobal('customElements', {
      define(name: string, ctor: CustomElementConstructor) {
        if (!defined.has(name)) defined.set(name, ctor);
      },
      get(name: string) {
        return defined.get(name);
      },
    });
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeElement(tag, (iframeEl) => {
          if (iframeEl.tagName === 'IFRAME') {
            iframeEl.contentDocument = nextIframeDoc;
            queueMicrotask(() => {
              for (const cb of iframeEl.listeners.get('load') ?? []) {
                cb();
              }
            });
          }
        });
        if (tag.toLowerCase() === 'iframe') {
          lastCreatedIframes.push(el);
        }
        return el;
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('uses first-wins resolution for repeated viewport keys and allows whitespace around "="', async () => {
    const { parseViewport, getViewport } = await import('./vendor/foliate-js/fixed-layout.js');

    expect(parseViewport('width=900, height=600, width=1000, height=1000')).toEqual({
      width: '900',
      height: '600',
    });

    expect(parseViewport('width = 900 , height = 600 , width = 1200')).toEqual({
      width: '900',
      height: '600',
    });

    expect(parseViewport('width=900, height=600, something, foo')).toEqual({
      width: '900',
      height: '600',
    });

    expect(parseViewport('width=1000px, height=600mm')).toEqual({
      width: '1000px',
      height: '600mm',
    });

    const doc = createViewportDoc('width=900, height=600, width=1000, height=1000');
    expect(getViewport(doc)).toEqual({ width: '900', height: '600' });
  });

  it('resolves device-width and device-height dynamically and updates iframe dimensions on resize', async () => {
    const { FixedLayout } = await import('./vendor/foliate-js/fixed-layout.js');
    nextIframeDoc = createViewportDoc('width=device-width, height=device-height');

    const fxl = new FixedLayout();
    const section = { load: async () => 'blob:http://127.0.0.1/page-1' };
    fxl.open({
      dir: 'ltr',
      rendition: { layout: 'pre-paginated', spread: 'none' },
      sections: [section],
    });
    await fxl.goTo({ index: 0 });

    const iframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/page-1');
    expect(iframe).toBeDefined();
    expect(iframe?.style.width).toBe('1280px');
    expect(iframe?.style.height).toBe('740px');
    expect(iframe?.style.width).not.toContain('NaN');
    expect(iframe?.style.height).not.toContain('NaN');

    // Simulate viewport resize and trigger ResizeObserver callback
    hostRect = { width: 1024, height: 640 };
    for (const cb of resizeCallbacks) {
      cb();
    }

    expect(iframe?.style.width).toBe('1024px');
    expect(iframe?.style.height).toBe('640px');

    fxl.destroy();
  });

  it('waits for wrapped raster <img> load and sizes fixed-layout iframe from naturalWidth and naturalHeight', async () => {
    const { FixedLayout, getViewport } = await import('./vendor/foliate-js/fixed-layout.js');

    let imgComplete = false;
    let imgNaturalWidth = 0;
    let imgNaturalHeight = 0;
    const imgListeners = new Map<string, Array<() => void>>();

    const fakeImg = {
      get complete() {
        return imgComplete;
      },
      get naturalWidth() {
        return imgNaturalWidth;
      },
      get naturalHeight() {
        return imgNaturalHeight;
      },
      addEventListener(type: string, cb: () => void) {
        const list = imgListeners.get(type) ?? [];
        list.push(cb);
        imgListeners.set(type, list);
      },
    };

    nextIframeDoc = {
      documentElement: { localName: 'html' },
      querySelector(selector: string) {
        if (selector === 'img') return fakeImg;
        return null;
      },
    } as unknown as Document;

    // Before image finishes loading (0x0), getViewport falls back safely instead of returning 0x0
    expect(getViewport(nextIframeDoc)).toEqual({ width: 1000, height: 2000 });

    const fxl = new FixedLayout();
    const section = { load: async () => 'blob:http://127.0.0.1/raster-page-1' };
    fxl.open({
      dir: 'ltr',
      rendition: { layout: 'pre-paginated', spread: 'none' },
      sections: [section],
    });

    const goToPromise = fxl.goTo({ index: 0 });
    // Flush microtasks so section.load() resolves, iframe.src triggers 'load', and #createFrame attaches the img listener
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(imgListeners.get('load')?.length).toBe(1);

    // Complete image decode with natural dimensions
    imgComplete = true;
    imgNaturalWidth = 1674;
    imgNaturalHeight = 1378;
    for (const cb of imgListeners.get('load') ?? []) {
      cb();
    }

    await goToPromise;
    const iframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/raster-page-1');
    expect(iframe).toBeDefined();
    expect(iframe?.style.width).toBe('1674px');
    expect(iframe?.style.height).toBe('1378px');

    fxl.destroy();
  });

  it('prefers unrotated clientWidth/clientHeight over post-transform getBoundingClientRect when rotated', async () => {
    const { FixedLayout } = await import('./vendor/foliate-js/fixed-layout.js');
    nextIframeDoc = createViewportDoc('width=900, height=600');
    // Simulate a 90deg-rotated stage inside a portrait 550x800 viewport:
    // getBoundingClientRect() reports post-transform 550x800, while unrotated clientWidth/clientHeight is 800x550.
    hostRect = { width: 550, height: 800 };

    const fxl = new FixedLayout();
    Object.defineProperty(fxl, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(fxl, 'clientHeight', { value: 550, configurable: true });
    fxl.open({
      dir: 'ltr',
      rendition: { layout: 'pre-paginated', spread: 'none' },
      sections: [{ load: async () => 'blob:http://127.0.0.1/landscape-page-1' }],
    });

    await fxl.goTo({ index: 0 });
    const iframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/landscape-page-1');
    expect(iframe).toBeDefined();
    // With 800x550 stage and 900x600 page: scale = min(800/900, 550/600) = 800/900 = 0.8888...
    // (If getBoundingClientRect 550x800 had been used, scale would have been 550/900 = 0.6111...)
    expect(iframe?.style.transform).toBe(`scale(${800 / 900})`);

    fxl.destroy();
  });

  it('persists active side on portrait same-spread goTo for LTR books across ResizeObserver and zoom redraws', async () => {
    const { FixedLayout } = await import('./vendor/foliate-js/fixed-layout.js');
    nextIframeDoc = createViewportDoc('width=600, height=900');
    hostRect = { width: 500, height: 900 };

    const fxl = new FixedLayout();
    const relocated: Array<{ index: number; reason: string | undefined }> = [];
    fxl.addEventListener('relocate', (event) => {
      const detail = (event as CustomEvent<{ index: number; reason?: string }>).detail;
      relocated.push({ index: detail.index, reason: detail.reason });
    });

    // LTR spreads: spread 0 = { right: s0 }, spread 1 = { left: s1, right: s2 }
    fxl.open({
      dir: 'ltr',
      rendition: { layout: 'pre-paginated', spread: 'auto' },
      sections: [
        { load: async () => 'blob:http://127.0.0.1/ltr-0' },
        { load: async () => 'blob:http://127.0.0.1/ltr-1' },
        { load: async () => 'blob:http://127.0.0.1/ltr-2' },
      ],
    });

    // Redraws before initial spread load remain safe no-ops
    for (const cb of resizeCallbacks) cb();
    fxl.setAttribute('zoom', 'fit-width');
    expect(relocated).toEqual([]);

    // Navigate to spread 1 left page (section 1)
    await fxl.goTo({ index: 1 });
    expect(fxl.index).toBe(1);
    expect(relocated).toEqual([{ index: 1, reason: undefined }]);

    const leftIframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/ltr-1');
    const rightIframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/ltr-2');
    expect(leftIframe?.parentElement?.style.display).toBe('block');
    expect(rightIframe?.parentElement?.style.display).toBe('none');

    // Same-spread navigation to right page (section 2) must update index, emit relocate, and flip visibility
    await fxl.goTo({ index: 2 });
    expect(fxl.index).toBe(2);
    expect(relocated).toEqual([
      { index: 1, reason: undefined },
      { index: 2, reason: undefined },
    ]);
    expect(leftIframe?.parentElement?.style.display).toBe('none');
    expect(rightIframe?.parentElement?.style.display).toBe('block');

    // Calling goTo on the already-active page does not emit a duplicate relocate
    await fxl.goTo({ index: 2 });
    expect(relocated).toHaveLength(2);

    // Subsequent ResizeObserver redraw must keep section 2 visible
    hostRect = { width: 480, height: 880 };
    for (const cb of resizeCallbacks) cb();
    expect(fxl.index).toBe(2);
    expect(leftIframe?.parentElement?.style.display).toBe('none');
    expect(rightIframe?.parentElement?.style.display).toBe('block');

    // Subsequent zoom attribute redraw must keep section 2 visible
    fxl.setAttribute('zoom', '1.25');
    expect(fxl.index).toBe(2);
    expect(leftIframe?.parentElement?.style.display).toBe('none');
    expect(rightIframe?.parentElement?.style.display).toBe('block');

    // Navigate back to left page (section 1) on the same spread
    await fxl.goTo({ index: 1 });
    expect(fxl.index).toBe(1);
    expect(relocated).toHaveLength(3);
    expect(relocated[2]).toEqual({ index: 1, reason: undefined });
    expect(leftIframe?.parentElement?.style.display).toBe('block');
    expect(rightIframe?.parentElement?.style.display).toBe('none');

    fxl.destroy();
  });

  it('persists active side on portrait same-spread goTo for RTL books across ResizeObserver and zoom redraws', async () => {
    const { FixedLayout } = await import('./vendor/foliate-js/fixed-layout.js');
    nextIframeDoc = createViewportDoc('width=600, height=900');
    hostRect = { width: 500, height: 900 };

    const fxl = new FixedLayout();
    const relocated: Array<{ index: number; reason: string | undefined }> = [];
    fxl.addEventListener('relocate', (event) => {
      const detail = (event as CustomEvent<{ index: number; reason?: string }>).detail;
      relocated.push({ index: detail.index, reason: detail.reason });
    });

    // RTL spreads: spread 0 = { left: s0 }, spread 1 = { right: s1, left: s2 }
    fxl.open({
      dir: 'rtl',
      rendition: { layout: 'pre-paginated', spread: 'auto' },
      sections: [
        { load: async () => 'blob:http://127.0.0.1/rtl-0' },
        { load: async () => 'blob:http://127.0.0.1/rtl-1' },
        { load: async () => 'blob:http://127.0.0.1/rtl-2' },
      ],
    });

    // Navigate to spread 1 right page (section 1)
    await fxl.goTo({ index: 1 });
    expect(fxl.index).toBe(1);
    expect(relocated).toEqual([{ index: 1, reason: undefined }]);

    const rightIframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/rtl-1');
    const leftIframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/rtl-2');
    expect(rightIframe?.parentElement?.style.display).toBe('block');
    expect(leftIframe?.parentElement?.style.display).toBe('none');

    // Same-spread navigation to left page (section 2) in RTL
    await fxl.goTo({ index: 2 });
    expect(fxl.index).toBe(2);
    expect(relocated).toEqual([
      { index: 1, reason: undefined },
      { index: 2, reason: undefined },
    ]);
    expect(leftIframe?.parentElement?.style.display).toBe('block');
    expect(rightIframe?.parentElement?.style.display).toBe('none');

    // Calling goTo on the already-active page does not emit a duplicate relocate
    await fxl.goTo({ index: 2 });
    expect(relocated).toHaveLength(2);

    // Subsequent ResizeObserver and zoom redraws preserve section 2 visibility
    hostRect = { width: 460, height: 860 };
    for (const cb of resizeCallbacks) cb();
    expect(fxl.index).toBe(2);
    expect(leftIframe?.parentElement?.style.display).toBe('block');
    expect(rightIframe?.parentElement?.style.display).toBe('none');

    fxl.setAttribute('zoom', 'fit-width');
    expect(fxl.index).toBe(2);
    expect(leftIframe?.parentElement?.style.display).toBe('block');
    expect(rightIframe?.parentElement?.style.display).toBe('none');

    fxl.destroy();
  });

  it('pins centered and half-blank spreads to their non-blank side without duplicate relocate events', async () => {
    const { FixedLayout } = await import('./vendor/foliate-js/fixed-layout.js');
    nextIframeDoc = createViewportDoc('width=600, height=900');
    hostRect = { width: 500, height: 900 };

    // 1. Centered spread (spread: 'none')
    const centeredFxl = new FixedLayout();
    const centeredRelocated: number[] = [];
    centeredFxl.addEventListener('relocate', (event) => {
      centeredRelocated.push((event as CustomEvent<{ index: number }>).detail.index);
    });
    centeredFxl.open({
      dir: 'ltr',
      rendition: { layout: 'pre-paginated', spread: 'none' },
      sections: [{ load: async () => 'blob:http://127.0.0.1/center-0' }],
    });

    await centeredFxl.goTo({ index: 0 });
    expect(centeredFxl.index).toBe(0);
    expect(centeredRelocated).toEqual([0]);

    const centerIframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/center-0');
    expect(centerIframe?.parentElement?.style.display).toBe('block');

    // Requesting 'left' or 'right' on a centered spread stays pinned to 'center' with no duplicate relocate
    await centeredFxl.goToSpread(0, 'left', 'page');
    await centeredFxl.goToSpread(0, 'right', 'page');
    expect(centeredFxl.index).toBe(0);
    expect(centeredRelocated).toEqual([0]);
    expect(centerIframe?.parentElement?.style.display).toBe('block');
    centeredFxl.destroy();

    // 2. Half-blank spread with blank left frame (LTR cover spread 0 = { right: s0 })
    const leftBlankFxl = new FixedLayout();
    const leftBlankRelocated: number[] = [];
    leftBlankFxl.addEventListener('relocate', (event) => {
      leftBlankRelocated.push((event as CustomEvent<{ index: number }>).detail.index);
    });
    leftBlankFxl.open({
      dir: 'ltr',
      rendition: { layout: 'pre-paginated', spread: 'auto' },
      sections: [{ load: async () => 'blob:http://127.0.0.1/half-right-0' }],
    });

    await leftBlankFxl.goTo({ index: 0 });
    expect(leftBlankFxl.index).toBe(0);
    expect(leftBlankRelocated).toEqual([0]);

    const rightOnlyIframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/half-right-0');
    expect(rightOnlyIframe?.parentElement?.style.display).toBe('block');

    // Targeting the blank 'left' side must resolve to 'right', keep content visible, and emit no duplicate relocate
    await leftBlankFxl.goToSpread(0, 'left', 'page');
    expect(leftBlankFxl.index).toBe(0);
    expect(leftBlankRelocated).toEqual([0]);
    expect(rightOnlyIframe?.parentElement?.style.display).toBe('block');

    for (const cb of resizeCallbacks) cb();
    expect(rightOnlyIframe?.parentElement?.style.display).toBe('block');
    leftBlankFxl.destroy();

    // 3. Half-blank spread with blank right frame (RTL cover spread 0 = { left: s0 })
    const rightBlankFxl = new FixedLayout();
    const rightBlankRelocated: number[] = [];
    rightBlankFxl.addEventListener('relocate', (event) => {
      rightBlankRelocated.push((event as CustomEvent<{ index: number }>).detail.index);
    });
    rightBlankFxl.open({
      dir: 'rtl',
      rendition: { layout: 'pre-paginated', spread: 'auto' },
      sections: [{ load: async () => 'blob:http://127.0.0.1/half-left-0' }],
    });

    await rightBlankFxl.goTo({ index: 0 });
    expect(rightBlankFxl.index).toBe(0);
    expect(rightBlankRelocated).toEqual([0]);

    const leftOnlyIframe = lastCreatedIframes.find((el) => el.src === 'blob:http://127.0.0.1/half-left-0');
    expect(leftOnlyIframe?.parentElement?.style.display).toBe('block');

    // Targeting the blank 'right' side must resolve to 'left', keep content visible, and emit no duplicate relocate
    await rightBlankFxl.goToSpread(0, 'right', 'page');
    expect(rightBlankFxl.index).toBe(0);
    expect(rightBlankRelocated).toEqual([0]);
    expect(leftOnlyIframe?.parentElement?.style.display).toBe('block');

    for (const cb of resizeCallbacks) cb();
    expect(leftOnlyIframe?.parentElement?.style.display).toBe('block');
    rightBlankFxl.destroy();
  });
});
