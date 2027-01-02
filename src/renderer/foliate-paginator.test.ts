import { afterEach, describe, expect, it, vi } from 'vitest';

type Listener = (event?: unknown) => void;

const {
  FakeElement,
  FakeCSSStyleSheet,
  resizeCallbacks,
  mediaListeners,
  rafCallbacks,
  createdIframes,
  createdContainers,
} = vi.hoisted(() => {
  class FakeStyle {
    private readonly props = new Map<string, string>();
    [key: string]: unknown;

    setProperty(name: string, value: string): void {
      this.props.set(name, value);
    }

    getPropertyValue(name: string): string {
      return this.props.get(name) ?? '';
    }
  }

  class FakeCSSStyleSheetImpl {
    cssText = '';
    replaceSync(text: string): void {
      this.cssText = text;
    }
  }

  class FakeElementImpl {
    readonly nodeType = 1;
    readonly tagName: string;
    readonly style = new FakeStyle();
    readonly children: FakeElementImpl[] = [];
    readonly attributes = new Map<string, string>();
    readonly classList = {
      toggle: vi.fn(),
    };
    private readonly listeners = new Map<string, Listener[]>();
    contentDocument: unknown = null;
    src = '';
    scrollLeft = 0;
    scrollTop = 0;
    clientWidth = 640;
    clientHeight = 480;
    scrollWidth = 640;
    scrollHeight = 480;

    constructor(tagName: string) {
      this.tagName = tagName.toLowerCase();
    }

    setAttribute(name: string, value: string): void {
      this.attributes.set(name, value);
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null;
    }

    append(...nodes: FakeElementImpl[]): void {
      this.children.push(...nodes);
    }

    removeChild(node: FakeElementImpl): void {
      const idx = this.children.indexOf(node);
      if (idx >= 0) this.children.splice(idx, 1);
    }

    replaceChildren(...nodes: FakeElementImpl[]): void {
      this.children.splice(0, this.children.length, ...nodes);
    }

    addEventListener(type: string, fn: Listener): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    dispatch(type: string, event?: unknown): void {
      const list = [...(this.listeners.get(type) ?? [])];
      for (const fn of list) fn(event);
    }

    getBoundingClientRect(): { width: number; height: number; left: number; right: number; top: number; bottom: number } {
      return { width: 640, height: 480, left: 0, right: 640, top: 0, bottom: 480 };
    }

    querySelectorAll(): FakeElementImpl[] {
      return [];
    }
  }

  const resizeCbs: Array<() => void> = [];
  const mediaCbs: Listener[] = [];
  const rafCbs: Array<() => void> = [];
  const iframes: FakeElementImpl[] = [];
  const containers: FakeElementImpl[] = [];

  class FakeResizeObserver {
    constructor(cb: () => void) {
      resizeCbs.push(cb);
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  class FakeHTMLElement {
    private readonly attrs = new Map<string, string>();
    private readonly listeners = new Map<string, Listener[]>();

    attachShadow(): {
      adoptedStyleSheets: unknown[];
      innerHTML: string;
      getElementById: (id: string) => FakeElementImpl;
    } {
      const containerEl = new FakeElementImpl('div');
      containers.push(containerEl);
      const els = new Map<string, FakeElementImpl>([
        ['top', new FakeElementImpl('div')],
        ['background', new FakeElementImpl('div')],
        ['header', new FakeElementImpl('div')],
        ['container', containerEl],
        ['footer', new FakeElementImpl('div')],
      ]);
      return {
        adoptedStyleSheets: [],
        innerHTML: '',
        getElementById: (id: string) => els.get(id) ?? new FakeElementImpl('div'),
      };
    }

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    setAttribute(name: string, value: string): void {
      this.attrs.set(name, value);
    }

    addEventListener(type: string, fn: Listener): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    dispatchEvent(event: Event): boolean {
      const list = this.listeners.get(event.type) ?? [];
      for (const fn of list) fn(event);
      return true;
    }
  }

  const g = globalThis as unknown as Record<string, unknown>;
  g.NodeFilter = {
    SHOW_ELEMENT: 1,
    SHOW_TEXT: 4,
    SHOW_CDATA_SECTION: 8,
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3,
  };
  g.Node = {
    ELEMENT_NODE: 1,
    TEXT_NODE: 3,
    CDATA_SECTION_NODE: 4,
  };
  g.HTMLElement = FakeHTMLElement;
  g.customElements = {
    get: () => undefined,
    define: () => {},
  };
  g.CSSStyleSheet = FakeCSSStyleSheetImpl;
  g.ResizeObserver = FakeResizeObserver;
  g.matchMedia = () => ({
    addEventListener: (_type: string, fn: Listener) => {
      mediaCbs.push(fn);
    },
    removeEventListener: () => {},
  });
  g.getComputedStyle = () => ({
    getPropertyValue: (prop: string) => {
      switch (prop) {
        case '--_max-inline-size':
          return '720';
        case '--_max-column-count-spread':
          return '2';
        case '--_margin':
          return '48';
        case '--_gap':
          return '7';
        default:
          return '';
      }
    },
  });
  g.requestAnimationFrame = (cb: () => void) => {
    rafCbs.push(cb);
    return rafCbs.length;
  };
  g.document = {
    createElement: (tag: string) => {
      const el = new FakeElementImpl(tag);
      if (tag.toLowerCase() === 'iframe') {
        iframes.push(el);
      }
      return el;
    },
    createRange: () => ({
      selectNodeContents: () => {},
      getBoundingClientRect: () => ({ width: 640, height: 480, left: 0, right: 640, top: 0, bottom: 480 }),
    }),
  };

  return {
    FakeElement: FakeElementImpl,
    FakeCSSStyleSheet: FakeCSSStyleSheetImpl,
    resizeCallbacks: resizeCbs,
    mediaListeners: mediaCbs,
    rafCallbacks: rafCbs,
    createdIframes: iframes,
    createdContainers: containers,
  };
});

import { Paginator } from './vendor/foliate-js/paginator.js';

describe('Paginator mid-load and post-teardown render guards', () => {
  afterEach(() => {
    vi.useRealTimers();
    resizeCallbacks.length = 0;
    mediaListeners.length = 0;
    rafCallbacks.length = 0;
    createdIframes.length = 0;
    createdContainers.length = 0;
  });

  it('does not throw when ResizeObserver or media queries fire while a chapter iframe has null body mid-load', async () => {
    const paginator = new Paginator();
    let resolveFonts!: () => void;
    const fontsReady = new Promise<void>((resolve) => {
      resolveFonts = resolve;
    });

    paginator.open({
      dir: 'ltr',
      sections: [
        {
          load: async () => 'blob:https://example.test/chapter1',
          unload: () => {},
        },
      ],
    });

    // Start navigation; #createView() creates the iframe and sets src before 'load' fires.
    const goToPromise = paginator.goTo({ index: 0, anchor: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(createdIframes).toHaveLength(1);
    const iframe = createdIframes[0]!;

    // Simulate an XHTML document mid-parse: documentElement exists, body is still null.
    const docElement = new FakeElement('html');
    const doc = {
      documentElement: docElement,
      body: null as InstanceType<typeof FakeElement> | null,
      adoptedStyleSheets: [] as unknown[],
      defaultView: {
        getComputedStyle: () => ({
          writingMode: 'horizontal-tb',
          direction: 'ltr',
          backgroundColor: 'rgb(255, 255, 255)',
          backgroundImage: 'none',
          background: 'rgb(255, 255, 255)',
        }),
        focus: () => {},
        CSSStyleSheet: FakeCSSStyleSheet,
      },
      fonts: { ready: fontsReady },
      hasFocus: () => false,
      addEventListener: () => {},
      createRange: () => ({
        selectNodeContents: () => {},
        selectNode: () => {},
        setStart: () => {},
        setEnd: () => {},
        setStartBefore: () => {},
        setEndAfter: () => {},
        getBoundingClientRect: () => ({ width: 640, height: 480, left: 0, right: 640, top: 0, bottom: 480 }),
        collapse: () => {},
      }),
      createTreeWalker: () => ({
        nextNode: () => null,
      }),
      getSelection: () => ({
        rangeCount: 0,
        removeAllRanges: () => {},
        addRange: () => {},
      }),
    };
    iframe.contentDocument = doc;

    // Trigger ResizeObserver -> paginator.render() and matchMedia change while body is null.
    // Without the fix this throws: TypeError: Cannot destructure property 'style' of 'el' as it is null.
    expect(() => {
      for (const cb of resizeCallbacks) cb();
      paginator.render();
      for (const listener of mediaListeners) listener();
    }).not.toThrow();

    // Finish parsing <body> and fire iframe 'load'.
    const bodyEl = new FakeElement('body');
    doc.body = bodyEl;
    iframe.dispatch('load');
    await goToPromise;

    // Once loaded, columnize() has styled both documentElement and body.
    expect(docElement.style.getPropertyValue('box-sizing')).toBe('border-box');
    expect(bodyEl.style.getPropertyValue('max-height')).toBe('none');

    // Subsequent resize renders cleanly.
    expect(() => paginator.render()).not.toThrow();

    // Teardown: detach document and ensure late async callbacks (rAF, fonts.ready, ResizeObserver) do not throw.
    paginator.setStyles('body { color: black; }');
    paginator.destroy();
    iframe.contentDocument = null;

    expect(() => {
      for (const cb of rafCallbacks) cb();
      for (const cb of resizeCallbacks) cb();
    }).not.toThrow();

    resolveFonts();
    await Promise.resolve();
  });
});

describe('Paginator scrolled read-aloud relocate tagging', () => {
  afterEach(() => {
    vi.useRealTimers();
    resizeCallbacks.length = 0;
    mediaListeners.length = 0;
    rafCallbacks.length = 0;
    createdIframes.length = 0;
    createdContainers.length = 0;
  });

  async function createLoadedScrolledPaginator() {
    const paginator = new Paginator();
    paginator.setAttribute('flow', 'scrolled');
    paginator.open({
      dir: 'ltr',
      sections: [
        {
          load: async () => 'blob:https://example.test/chapter1',
          unload: () => {},
        },
      ],
    });

    const goToPromise = paginator.goTo({ index: 0, anchor: 0 });
    for (let i = 0; i < 6 && createdIframes.length === 0; i += 1) {
      await Promise.resolve();
    }

    const iframe = createdIframes.at(-1)!;
    const docElement = new FakeElement('html');
    const bodyEl = new FakeElement('body');
    const doc = {
      documentElement: docElement,
      body: bodyEl,
      adoptedStyleSheets: [] as unknown[],
      defaultView: {
        getComputedStyle: () => ({
          writingMode: 'horizontal-tb',
          direction: 'ltr',
          backgroundColor: 'rgb(255, 255, 255)',
          backgroundImage: 'none',
          background: 'rgb(255, 255, 255)',
        }),
        focus: () => {},
        CSSStyleSheet: FakeCSSStyleSheet,
      },
      fonts: { ready: Promise.resolve() },
      hasFocus: () => false,
      addEventListener: () => {},
      createRange: () => ({
        selectNodeContents: () => {},
        selectNode: () => {},
        setStart: () => {},
        setEnd: () => {},
        setStartBefore: () => {},
        setEndAfter: () => {},
        getBoundingClientRect: () => ({ width: 640, height: 2400, left: 0, right: 640, top: 0, bottom: 2400 }),
        collapse: () => {},
      }),
      createTreeWalker: () => ({
        nextNode: () => null,
      }),
      getSelection: () => ({
        rangeCount: 0,
        removeAllRanges: () => {},
        addRange: () => {},
      }),
    };
    iframe.contentDocument = doc;
    iframe.dispatch('load');
    await goToPromise;

    const container = createdContainers.at(-1)!;
    container.clientHeight = 480;
    container.scrollHeight = 2400;
    container.scrollTop = 0;

    const relocates: Array<{ reason: string; index: number; fraction?: number }> = [];
    paginator.addEventListener('relocate', (ev) => {
      relocates.push((ev as CustomEvent<{ reason: string; index: number; fraction?: number }>).detail);
    });

    return { paginator, container, relocates };
  }

  function makeFakeRange(top: number, bottom: number): Range {
    return {
      collapsed: false,
      getClientRects: () => [{ left: 0, right: 400, top, bottom, width: 400, height: bottom - top }],
    } as unknown as Range;
  }

  it('emits reason="read-aloud" when scrollRangeIntoView settles within 2px and reason="scroll" on manual scroll override', async () => {
    vi.useFakeTimers();
    const { paginator, container, relocates } = await createLoadedScrolledPaginator();

    // Sentence at top=900 (mappedStart = 900 + 48 = 948, desiredOffset = 948 - 120 = 828)
    const scrolled = await paginator.scrollRangeIntoView?.(makeFakeRange(900, 930), { instant: true });
    expect(scrolled).toBe(true);
    expect(container.scrollTop).toBe(828);

    // Subpixel settle within 2px emits 'read-aloud'
    container.scrollTop = 829.5;
    container.dispatch('scroll');
    vi.advanceTimersByTime(250);

    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.reason).toBe('read-aloud');

    // A subsequent manual scroll emits 'scroll' (pending read-aloud target was consumed)
    container.scrollTop = 1000;
    container.dispatch('scroll');
    vi.advanceTimersByTime(250);

    expect(relocates).toHaveLength(2);
    expect(relocates[1]?.reason).toBe('scroll');

    // Manual scroll moving away from programmatic target (> 2px) overrides to 'scroll'
    expect(await paginator.scrollRangeIntoView?.(makeFakeRange(1500, 1530), { instant: true })).toBe(true);
    container.scrollTop = 1100;
    container.dispatch('scroll');
    vi.advanceTimersByTime(250);

    expect(relocates).toHaveLength(3);
    expect(relocates[2]?.reason).toBe('scroll');

    paginator.destroy();
  });

  it('does not arm pending read-aloud state when scrollRangeIntoView does not change scroll offset, and clears it in scrollContent and scrollToAnchor', async () => {
    vi.useFakeTimers();
    const { paginator, container, relocates } = await createLoadedScrolledPaginator();

    // Sentence near top: mappedStart = 0 + 48 = 48 (pad=48 -> make top=-10 so alreadyInView is false, desiredOffset = 0 === container.scrollTop)
    container.scrollTop = 0;
    expect(await paginator.scrollRangeIntoView?.(makeFakeRange(-10, 20), { instant: true })).toBe(true);
    expect(container.scrollTop).toBe(0);

    // Later user scroll near 0 must emit 'scroll', not 'read-aloud'
    container.scrollTop = 1;
    container.dispatch('scroll');
    vi.advanceTimersByTime(250);
    expect(relocates.at(-1)?.reason).toBe('scroll');

    // scrollContent clears pending read-aloud scroll target
    expect(await paginator.scrollRangeIntoView?.(makeFakeRange(900, 930), { instant: true })).toBe(true);
    expect(container.scrollTop).toBe(828);
    expect(paginator.scrollContent({ delta: 100, instant: true })).toBe(true);
    container.dispatch('scroll');
    vi.advanceTimersByTime(250);
    expect(relocates.at(-1)?.reason).toBe('scroll');

    // scrollToAnchor clears pending read-aloud scroll target
    expect(await paginator.scrollRangeIntoView?.(makeFakeRange(1400, 1430), { instant: true })).toBe(true);
    await (paginator as unknown as { scrollToAnchor(anchor: number, select: boolean): Promise<void> }).scrollToAnchor(
      0,
      false,
    );
    const countBeforeScroll = relocates.length;
    container.scrollTop = 0;
    container.dispatch('scroll');
    vi.advanceTimersByTime(250);
    // scrollToAnchor sets #justAnchored = true on scroll; next user scroll emits 'scroll'
    container.scrollTop = 50;
    container.dispatch('scroll');
    vi.advanceTimersByTime(250);
    expect(relocates.length).toBeGreaterThan(countBeforeScroll);
    expect(relocates.at(-1)?.reason).toBe('scroll');

    paginator.destroy();
  });
});

describe('Paginator open-book TBT & forced-reflow guards (patch #13)', () => {
  afterEach(() => {
    vi.useRealTimers();
    resizeCallbacks.length = 0;
    mediaListeners.length = 0;
    rafCallbacks.length = 0;
    createdIframes.length = 0;
    createdContainers.length = 0;
  });

  function buildDocWithImages(options?: {
    readonly images?: Array<{ readonly el: InstanceType<typeof FakeElement> }>;
    readonly onTreeWalker?: () => void;
    readonly onImageStyleRead?: (el: unknown) => void;
  }) {
    const docElement = new FakeElement('html');
    const bodyEl = new FakeElement('body');
    const imageEls = (options?.images ?? []).map((item) => item.el);
    bodyEl.querySelectorAll = () => imageEls;
    const doc = {
      documentElement: docElement,
      body: bodyEl,
      adoptedStyleSheets: [] as unknown[],
      defaultView: {
        getComputedStyle: (el: unknown) => {
          if (imageEls.includes(el as InstanceType<typeof FakeElement>)) {
            options?.onImageStyleRead?.(el);
          }
          return {
            writingMode: 'horizontal-tb',
            direction: 'ltr',
            backgroundColor: 'rgb(255, 255, 255)',
            backgroundImage: 'none',
            background: 'rgb(255, 255, 255)',
            maxHeight: 'none',
            maxWidth: 'none',
          };
        },
        focus: () => {},
        CSSStyleSheet: FakeCSSStyleSheet,
      },
      fonts: { status: 'loaded', ready: Promise.resolve() },
      hasFocus: () => false,
      addEventListener: () => {},
      createRange: () => ({
        selectNodeContents: () => {},
        selectNode: () => {},
        setStart: () => {},
        setEnd: () => {},
        setStartBefore: () => {},
        setEndAfter: () => {},
        getBoundingClientRect: () => ({ width: 640, height: 2400, left: 0, right: 640, top: 0, bottom: 2400 }),
        collapse: () => {},
      }),
      createTreeWalker: () => {
        options?.onTreeWalker?.();
        return { nextNode: () => null };
      },
      getSelection: () => ({
        rangeCount: 0,
        removeAllRanges: () => {},
        addRange: () => {},
      }),
    };
    return { doc, docElement, bodyEl };
  }

  it('emits one relocate on initial load, deduplicates no-op ResizeObserver renders, and cancels deferred anchor relocate on destroy', async () => {
    const paginator = new Paginator();
    paginator.setAttribute('flow', 'scrolled');
    const relocates: Array<{ reason: string; index: number }> = [];
    paginator.addEventListener('relocate', (ev) => {
      relocates.push((ev as CustomEvent<{ reason: string; index: number }>).detail);
    });

    paginator.open({
      dir: 'ltr',
      sections: [{ load: async () => 'blob:https://example.test/ch1', unload: () => {} }],
    });

    const goToPromise = paginator.goTo({ index: 0, anchor: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const iframe = createdIframes.at(-1)!;
    const { doc } = buildDocWithImages();
    iframe.contentDocument = doc;
    iframe.dispatch('load');
    await goToPromise;

    // #loadingView suppresses premature onExpand relocate during view.load(), leaving only the navigation relocate.
    expect(relocates).toHaveLength(1);
    expect(relocates[0]?.reason).toBe('navigation');

    // Explicit paginator.render() defers no-op scrolled anchor relocate to a single macrotask (not 2 sync relocates).
    paginator.render();
    expect(relocates).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(relocates).toHaveLength(2);
    expect(relocates[1]?.reason).toBe('anchor');

    // A no-op ResizeObserver callback with unchanged container geometry must not re-render or emit relocate.
    for (const cb of resizeCallbacks) cb();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(relocates).toHaveLength(2);

    // Destroying immediately after render() cancels the pending deferred anchor relocate cleanly.
    paginator.render();
    paginator.destroy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(relocates).toHaveLength(2);
  });

  it('cancels pending deferred anchor-to-0 timer when scrollContent, scrollRangeIntoView, or native scroll moves the container', async () => {
    const paginator = new Paginator();
    paginator.setAttribute('flow', 'scrolled');
    paginator.open({
      dir: 'ltr',
      sections: [{ load: async () => 'blob:https://example.test/ch1', unload: () => {} }],
    });

    const goToPromise = paginator.goTo({ index: 0, anchor: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const iframe = createdIframes.at(-1)!;
    const { doc } = buildDocWithImages();
    iframe.contentDocument = doc;
    iframe.dispatch('load');
    await goToPromise;

    const container = createdContainers.at(-1)!;
    container.clientHeight = 480;
    container.scrollHeight = 2400;
    container.scrollTop = 0;

    const fakeRange = (top: number, bottom: number) =>
      ({
        collapsed: false,
        getClientRects: () => [{ left: 0, right: 200, top, bottom, width: 200, height: bottom - top }],
      }) as unknown as Range;

    // 1. scrollContent immediately after render() must not be snapped back to 0 when the deferred timer fires
    paginator.render();
    expect(paginator.scrollContent({ delta: 180, instant: true })).toBe(true);
    expect(container.scrollTop).toBe(180);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(container.scrollTop).toBe(180);

    // 2. scrollRangeIntoView immediately after render() must not be snapped back to 0
    container.scrollTop = 0;
    paginator.render();
    expect(await paginator.scrollRangeIntoView?.(fakeRange(900, 930), { instant: true })).toBe(true);
    expect(container.scrollTop).toBe(828);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(container.scrollTop).toBe(828);

    // 3. Native container scroll immediately after render() must not be snapped back to 0
    container.scrollTop = 0;
    paginator.render();
    container.scrollTop = 220;
    container.dispatch('scroll');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(container.scrollTop).toBe(220);

    paginator.destroy();
  });

  it('short-circuits getVisibleRange when container size is 0 and batches image computed-style reads before writes', async () => {
    const ops: string[] = [];
    const img1 = new FakeElement('img');
    const img2 = new FakeElement('img');
    const origSet1 = img1.style.setProperty.bind(img1.style);
    const origSet2 = img2.style.setProperty.bind(img2.style);
    img1.style.setProperty = (k: string, v: string) => {
      if (k === 'max-height') ops.push('write:img1');
      origSet1(k, v);
    };
    img2.style.setProperty = (k: string, v: string) => {
      if (k === 'max-height') ops.push('write:img2');
      origSet2(k, v);
    };

    let treeWalkerCalls = 0;
    const { doc } = buildDocWithImages({
      images: [{ el: img1 }, { el: img2 }],
      onTreeWalker: () => {
        treeWalkerCalls += 1;
      },
      onImageStyleRead: (el) => {
        ops.push(el === img1 ? 'read:img1' : 'read:img2');
      },
    });

    const paginator = new Paginator();
    paginator.setAttribute('flow', 'scrolled');
    const container = createdContainers.at(-1)!;
    // Simulate hidden container (0x0) during renderer.open()
    container.getBoundingClientRect = () => ({ width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 });

    paginator.open({
      dir: 'ltr',
      sections: [{ load: async () => 'blob:https://example.test/ch1', unload: () => {} }],
    });

    const goToPromise = paginator.goTo({ index: 0, anchor: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const iframe = createdIframes.at(-1)!;
    iframe.contentDocument = doc;
    iframe.dispatch('load');
    await goToPromise;

    // Hidden 0x0 container must short-circuit #getVisibleRange() without walking the chapter DOM.
    expect(treeWalkerCalls).toBe(0);

    // All computed-style reads in View.setImageSize() must complete before any inline style writes.
    expect(ops).toEqual(['read:img1', 'read:img2', 'write:img1', 'write:img2']);

    paginator.destroy();
  });

  it('Patch #14: measures image styles before documentElement/body writes, skips viewSize at start===0, and cancels superseded displays across yield', async () => {
    // 1. Verify image getComputedStyle reads occur before documentElement/body style mutations
    const ops: string[] = [];
    const img = new FakeElement('img');
    const { doc } = buildDocWithImages({
      images: [{ el: img }],
      onImageStyleRead: () => {
        ops.push('read:img');
      },
    });
    const docEl = doc.documentElement;
    const body = doc.body;
    const origDocSet = docEl.style.setProperty.bind(docEl.style);
    docEl.style.setProperty = (k: string, v: string) => {
      if (k === 'box-sizing') ops.push('write:docEl');
      origDocSet(k, v);
    };
    const origBodySet = body.style.setProperty.bind(body.style);
    body.style.setProperty = (k: string, v: string) => {
      if (k === 'max-width') ops.push('write:body');
      origBodySet(k, v);
    };

    const paginator = new Paginator();
    paginator.setAttribute('flow', 'scrolled');
    paginator.open({
      dir: 'ltr',
      sections: [{ load: async () => 'blob:https://example.test/ch1', unload: () => {} }],
    });

    const relocateDetails: Array<{ fraction?: number }> = [];
    paginator.addEventListener('relocate', (ev) => {
      relocateDetails.push((ev as CustomEvent<{ fraction?: number }>).detail);
    });

    const goToPromise = paginator.goTo({ index: 0, anchor: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const iframe = createdIframes.at(-1)!;
    iframe.contentDocument = doc;
    iframe.dispatch('load');
    await goToPromise;

    expect(ops[0]).toBe('read:img');
    expect(ops.indexOf('read:img')).toBeLessThan(ops.indexOf('write:docEl'));
    expect(ops.indexOf('read:img')).toBeLessThan(ops.indexOf('write:body'));

    // 2. In scrolled mode at scrollTop === 0, #afterScroll() must report fraction 0 without reading viewSize
    const container = createdContainers.at(-1)!;
    const viewEl = container.children[0]!;
    let viewElementRectReads = 0;
    const origViewRect = viewEl.getBoundingClientRect.bind(viewEl);
    viewEl.getBoundingClientRect = () => {
      viewElementRectReads += 1;
      return origViewRect();
    };
    container.scrollTop = 0;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(relocateDetails.length).toBeGreaterThanOrEqual(1);
    expect(relocateDetails.at(-1)?.fraction).toBe(0);
    expect(viewElementRectReads).toBe(0);

    paginator.destroy();

    // 3. When section.load() takes >= 2ms, #display() yields before #createView() and destroy() cancels it
    const iframesBefore = createdIframes.length;
    const paginator2 = new Paginator();
    paginator2.setAttribute('flow', 'scrolled');
    paginator2.open({
      dir: 'ltr',
      sections: [
        {
          load: async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            return 'blob:https://example.test/ch-slow';
          },
          unload: () => {},
        },
      ],
    });

    const slowGoTo = paginator2.goTo({ index: 0, anchor: 0 });
    // Destroy while section.load() is still in flight
    await new Promise((resolve) => setTimeout(resolve, 2));
    paginator2.destroy();
    await slowGoTo;
    await new Promise((resolve) => setTimeout(resolve, 15));

    expect(createdIframes.length).toBe(iframesBefore);
  });
});

