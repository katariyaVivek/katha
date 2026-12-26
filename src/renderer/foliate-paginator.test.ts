import { afterEach, describe, expect, it, vi } from 'vitest';

type Listener = (event?: unknown) => void;

const {
  FakeElement,
  FakeCSSStyleSheet,
  resizeCallbacks,
  mediaListeners,
  rafCallbacks,
  createdIframes,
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
      const els = new Map<string, FakeElementImpl>([
        ['top', new FakeElementImpl('div')],
        ['background', new FakeElementImpl('div')],
        ['header', new FakeElementImpl('div')],
        ['container', new FakeElementImpl('div')],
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
  };
});

import { Paginator } from './vendor/foliate-js/paginator.js';

describe('Paginator mid-load and post-teardown render guards', () => {
  afterEach(() => {
    resizeCallbacks.length = 0;
    mediaListeners.length = 0;
    rafCallbacks.length = 0;
    createdIframes.length = 0;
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
