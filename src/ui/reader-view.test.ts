import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_READING_TYPOGRAPHY,
  type BookSession,
  type FixedLayoutZoom,
  type PageProgressionDirection,
  type ReadingLayout,
  type RenditionOrientation,
} from '../renderer';
import { createReaderView, isPaginatedNavigation } from './reader-view';

interface StubElement {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  value: string;
  htmlFor: string;
  disabled: boolean;
  hidden: boolean;
  tabIndex: number;
  clientWidth: number;
  clientHeight: number;
  readonly styleProperties: Record<string, string>;
  readonly style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
  readonly dataset: Record<string, string>;
  readonly children: StubElement[];
  readonly firstChild: StubElement | null;
  readonly firstElementChild: StubElement | null;
  readonly nextSibling: StubElement | null;
  parentNode: StubElement | null;
  readonly attributes: Record<string, string>;
  readonly listeners: Record<string, Array<(...args: unknown[]) => void>>;
  readonly classes: Set<string>;
  readonly classList: {
    add(cls: string): void;
    remove(cls: string): void;
    toggle(cls: string, force?: boolean): boolean;
  };
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: StubElement[]): void;
  insertBefore(node: StubElement, ref: StubElement | null): StubElement;
  remove(): void;
  replaceChildren(...nodes: StubElement[]): void;
  addEventListener(event: string, listener: (...args: unknown[]) => void): void;
  removeEventListener(event: string, listener: (...args: unknown[]) => void): void;
  querySelectorAll(): StubElement[];
  contains(node: unknown): boolean;
  focus(): void;
}

function installStubDom(viewport: { width?: number; height?: number } = {}): {
  readonly mainEl: StubElement;
  readonly elementsById: Map<string, StubElement>;
  getActiveElement(): StubElement | null;
  dispatchDocumentKeydown(event: KeyboardEvent): void;
  resizeWindow(width: number, height: number): void;
} {
  const elementsById = new Map<string, StubElement>();
  const docKeydownListeners: Array<(event: KeyboardEvent) => void> = [];
  const windowResizeListeners: Array<() => void> = [];
  let activeElement: StubElement | null = null;
  let winWidth = viewport.width ?? 1280;
  let winHeight = viewport.height ?? 720;

  const createStubElement = (tag: string): StubElement => {
    let id = '';
    const classes = new Set<string>();
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      get id(): string {
        return id;
      },
      set id(nextId: string) {
        id = nextId;
        if (nextId) {
          elementsById.set(nextId, el);
        }
      },
      type: '',
      className: '',
      textContent: '',
      value: '',
      htmlFor: '',
      disabled: false,
      hidden: false,
      tabIndex: 0,
      clientWidth: 0,
      clientHeight: 0,
      styleProperties: {},
      style: {
        setProperty(name: string, value: string) {
          el.styleProperties[name] = value;
        },
        removeProperty(name: string) {
          delete el.styleProperties[name];
        },
      },
      dataset: {},
      children: [],
      get firstChild(): StubElement | null {
        return el.children[0] ?? null;
      },
      get firstElementChild(): StubElement | null {
        return el.children[0] ?? null;
      },
      get nextSibling(): StubElement | null {
        if (!el.parentNode) return null;
        const idx = el.parentNode.children.indexOf(el);
        return idx >= 0 ? (el.parentNode.children[idx + 1] ?? null) : null;
      },
      parentNode: null,
      attributes: {},
      listeners: {},
      classes,
      classList: {
        add(cls: string) {
          classes.add(cls);
        },
        remove(cls: string) {
          classes.delete(cls);
        },
        toggle(cls: string, force?: boolean) {
          if (force === undefined) {
            if (classes.has(cls)) {
              classes.delete(cls);
              return false;
            }
            classes.add(cls);
            return true;
          }
          if (force) {
            classes.add(cls);
            return true;
          }
          classes.delete(cls);
          return false;
        },
      },
      setAttribute(name: string, value: string) {
        el.attributes[name] = value;
      },
      getAttribute(name: string) {
        return name in el.attributes ? (el.attributes[name] ?? null) : null;
      },
      removeAttribute(name: string) {
        delete el.attributes[name];
      },
      append(...nodes: StubElement[]) {
        for (const node of nodes) {
          if (node && typeof node === 'object' && 'parentNode' in node) {
            if (node.parentNode && node.parentNode !== el) {
              const prevIdx = node.parentNode.children.indexOf(node);
              if (prevIdx >= 0) {
                node.parentNode.children.splice(prevIdx, 1);
              }
            }
            node.parentNode = el;
          }
          el.children.push(node);
        }
      },
      insertBefore(node: StubElement, ref: StubElement | null) {
        if (node && typeof node === 'object' && 'parentNode' in node) {
          if (node.parentNode) {
            const prevIdx = node.parentNode.children.indexOf(node);
            if (prevIdx >= 0) {
              node.parentNode.children.splice(prevIdx, 1);
            }
          }
          node.parentNode = el;
        }
        const refIdx = ref ? el.children.indexOf(ref) : -1;
        if (refIdx >= 0) {
          el.children.splice(refIdx, 0, node);
        } else {
          el.children.push(node);
        }
        return node;
      },
      remove() {
        if (el.parentNode) {
          const idx = el.parentNode.children.indexOf(el);
          if (idx >= 0) {
            el.parentNode.children.splice(idx, 1);
          }
          el.parentNode = null;
        }
      },
      replaceChildren(...nodes: StubElement[]) {
        for (const existing of el.children) {
          if (existing && typeof existing === 'object' && 'parentNode' in existing) {
            existing.parentNode = null;
          }
        }
        el.children.length = 0;
        el.append(...nodes);
      },
      addEventListener(event: string, listener: (...args: unknown[]) => void) {
        (el.listeners[event] ??= []).push(listener);
      },
      removeEventListener(event: string, listener: (...args: unknown[]) => void) {
        const list = el.listeners[event];
        if (!list) return;
        const idx = list.indexOf(listener);
        if (idx >= 0) {
          list.splice(idx, 1);
        }
      },
      querySelectorAll() {
        return [];
      },
      contains(node: unknown) {
        if (node === el) return true;
        return el.children.some((child) => child.contains(node));
      },
      focus() {
        activeElement = el;
      },
    };
    return el;
  };

  vi.stubGlobal('document', {
    get activeElement(): StubElement | null {
      return activeElement;
    },
    getElementById(id: string): StubElement | null {
      return elementsById.get(id) ?? null;
    },
    createElement: createStubElement,
    createTextNode(text: string) {
      return { nodeType: 3, textContent: text };
    },
    addEventListener(type: string, listener: (event: KeyboardEvent) => void) {
      if (type === 'keydown') {
        docKeydownListeners.push(listener);
      }
    },
  });

  vi.stubGlobal('window', {
    get innerWidth() {
      return winWidth;
    },
    get innerHeight() {
      return winHeight;
    },
    matchMedia: () => ({ matches: winWidth < 768 }),
    addEventListener(type: string, listener: () => void) {
      if (type === 'resize') {
        windowResizeListeners.push(listener);
      }
    },
  });

  const mainEl = createStubElement('main');
  return {
    mainEl,
    elementsById,
    getActiveElement: () => activeElement,
    dispatchDocumentKeydown(event: KeyboardEvent) {
      for (const listener of docKeydownListeners) {
        listener(event);
      }
    },
    resizeWindow(width: number, height: number) {
      winWidth = width;
      winHeight = height;
      for (const listener of windowResizeListeners) {
        listener();
      }
    },
  };
}

function createFakeSession(
  layout: ReadingLayout,
  supportsLayoutSwitching = true,
  pageProgressionDirection: PageProgressionDirection = 'ltr',
  renditionOrientation: RenditionOrientation = 'auto',
  initialZoom: FixedLayoutZoom = 'fit-page',
): BookSession {
  let zoom: FixedLayoutZoom = initialZoom;
  return {
    metadata: { title: 'The Lantern Harbor', authors: ['Mira Solis'], language: 'en' },
    sections: [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
      { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
    ],
    toc: [],
    pageProgressionDirection,
    renditionOrientation,
    supportsLayoutSwitching,
    supportsTypography: supportsLayoutSwitching,
    getZoom: () => zoom,
    setZoom: vi.fn((next: FixedLayoutZoom) => {
      zoom = next;
    }),
    currentLayout: () => layout,
    setLayout: vi.fn(),
    currentTypography: () => ({ ...DEFAULT_READING_TYPOGRAPHY }),
    setTypography: vi.fn(),
    currentTheme: () => undefined,
    setTheme: vi.fn(),
    currentPosition: () => ({ sectionIndex: 0, characterOffset: 0 }),
    goToSection: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    goToHref: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    goToCfi: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    nextSection: vi.fn(async () => null),
    previousSection: vi.fn(async () => null),
    nextPage: vi.fn(async () => null),
    previousPage: vi.fn(async () => null),
    scrollBy: vi.fn(() => false),
    scrollPage: vi.fn(() => false),
    scrollToEdge: vi.fn(() => false),
    readPrefixText: vi.fn(async () => ({ text: '', position: { sectionIndex: 0, characterOffset: 0 }, sections: [] })),
    readSectionSentences: vi.fn(async () => []),
    search: vi.fn(async (query: string) => ({ query, matches: [], truncated: false })),
    goToSearchMatch: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    clearSearchHighlights: vi.fn(),
    close: vi.fn(async () => {}),
  };
}

function makeKeyEvent(init: {
  key: string;
  code?: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  target?: unknown;
}): { event: KeyboardEvent; isDefaultPrevented: () => boolean } {
  let prevented = init.defaultPrevented ?? false;
  const event = {
    key: init.key,
    code: init.code ?? '',
    altKey: init.altKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    target: init.target ?? null,
    get defaultPrevented(): boolean {
      return prevented;
    },
    preventDefault(): void {
      prevented = true;
    },
  } as unknown as KeyboardEvent;
  return { event, isDefaultPrevented: () => prevented };
}

describe('ReaderView.handleContentKeydown', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('dismisses #toc-panel on Escape and restores focus to the Table of contents toggle button', () => {
    const dom = installStubDom();
    const onNavigateNext = vi.fn();
    const onNavigatePrevious = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious,
      onNavigateNext,
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);
    readerView.setTocOpen(true);

    expect(readerView.isTocOpen()).toBe(true);

    // Simulate Escape originating from a cross-realm iframe link element
    const iframeLink = { nodeType: 1, tagName: 'A', isContentEditable: false };
    const { event, isDefaultPrevented } = makeKeyEvent({ key: 'Escape', target: iframeLink });
    readerView.handleContentKeydown(event);

    expect(isDefaultPrevented()).toBe(true);
    expect(readerView.isTocOpen()).toBe(false);
    expect(dom.elementsById.get('toc-toggle')?.attributes['aria-expanded']).toBe('false');
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('toc-toggle'));
    expect(onNavigateNext).not.toHaveBeenCalled();
    expect(onNavigatePrevious).not.toHaveBeenCalled();
  });

  it('handles paginated ArrowRight, ArrowLeft, PageDown, and PageUp from chapter iframe targets', () => {
    const dom = installStubDom();
    const onNavigateNext = vi.fn();
    const onNavigatePrevious = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious,
      onNavigateNext,
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    const iframeLink = { nodeType: 1, tagName: 'A', isContentEditable: false };

    const arrowRight = makeKeyEvent({ key: 'ArrowRight', target: iframeLink });
    readerView.handleContentKeydown(arrowRight.event);
    expect(arrowRight.isDefaultPrevented()).toBe(true);
    expect(onNavigateNext).toHaveBeenCalledTimes(1);

    const pageDown = makeKeyEvent({ key: 'PageDown', target: iframeLink });
    readerView.handleContentKeydown(pageDown.event);
    expect(pageDown.isDefaultPrevented()).toBe(true);
    expect(onNavigateNext).toHaveBeenCalledTimes(2);

    const arrowLeft = makeKeyEvent({ key: 'ArrowLeft', target: iframeLink });
    readerView.handleContentKeydown(arrowLeft.event);
    expect(arrowLeft.isDefaultPrevented()).toBe(true);
    expect(onNavigatePrevious).toHaveBeenCalledTimes(1);

    const pageUp = makeKeyEvent({ key: 'PageUp', target: iframeLink });
    readerView.handleContentKeydown(pageUp.event);
    expect(pageUp.isDefaultPrevented()).toBe(true);
    expect(onNavigatePrevious).toHaveBeenCalledTimes(2);
  });

  it('ignores modified shortcuts (altKey, ctrlKey, metaKey, shiftKey) for paginated navigation', () => {
    const dom = installStubDom();
    const onNavigateNext = vi.fn();
    const onNavigatePrevious = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious,
      onNavigateNext,
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    const iframeLink = { nodeType: 1, tagName: 'A', isContentEditable: false };
    const modifiers = [
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
    ] as const;

    for (const mod of modifiers) {
      const nextEvt = makeKeyEvent({ key: 'ArrowRight', target: iframeLink, ...mod });
      const prevEvt = makeKeyEvent({ key: 'ArrowLeft', target: iframeLink, ...mod });
      readerView.handleContentKeydown(nextEvt.event);
      readerView.handleContentKeydown(prevEvt.event);
      expect(nextEvt.isDefaultPrevented()).toBe(false);
      expect(prevEvt.isDefaultPrevented()).toBe(false);
    }

    expect(onNavigateNext).not.toHaveBeenCalled();
    expect(onNavigatePrevious).not.toHaveBeenCalled();
  });

  it('ignores cross-realm iframe form controls and contenteditable elements', () => {
    const dom = installStubDom();
    const onNavigateNext = vi.fn();
    const onNavigatePrevious = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious,
      onNavigateNext,
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    // Cross-realm iframe elements (plain objects not instanceof parent HTMLElement), including lowercase XHTML tags
    const formTargets = [
      { nodeType: 1, tagName: 'INPUT', isContentEditable: false },
      { nodeType: 1, tagName: 'input', isContentEditable: false },
      { nodeType: 1, tagName: 'TEXTAREA', isContentEditable: false },
      { nodeType: 1, tagName: 'textarea', isContentEditable: false },
      { nodeType: 1, tagName: 'SELECT', isContentEditable: false },
      { nodeType: 1, tagName: 'select', isContentEditable: false },
      { nodeType: 1, tagName: 'DIV', isContentEditable: true },
    ];

    for (const target of formTargets) {
      const nextEvt = makeKeyEvent({ key: 'ArrowRight', target });
      const prevEvt = makeKeyEvent({ key: 'PageUp', target });
      readerView.handleContentKeydown(nextEvt.event);
      readerView.handleContentKeydown(prevEvt.event);
      expect(nextEvt.isDefaultPrevented()).toBe(false);
      expect(prevEvt.isDefaultPrevented()).toBe(false);
    }

    expect(onNavigateNext).not.toHaveBeenCalled();
    expect(onNavigatePrevious).not.toHaveBeenCalled();
  });

  it('stays inactive when hidden, when no session is active, when already defaultPrevented, or for non-Escape keys in scrolled mode', () => {
    const dom = installStubDom();
    const onNavigateNext = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext,
      onSelectTocItem: vi.fn(),
    });

    let activeSession: BookSession | null = null;
    readerView.bindKeyboardShortcuts(() => activeSession);

    // 1. No active session
    readerView.handleContentKeydown(makeKeyEvent({ key: 'ArrowRight' }).event);
    expect(onNavigateNext).not.toHaveBeenCalled();

    // 2. Active session, but readerView is hidden
    activeSession = createFakeSession('paginated');
    readerView.setHidden(true);
    readerView.handleContentKeydown(makeKeyEvent({ key: 'ArrowRight' }).event);
    expect(onNavigateNext).not.toHaveBeenCalled();

    // 3. Visible session, but event is already defaultPrevented
    readerView.showSession(activeSession);
    readerView.handleContentKeydown(makeKeyEvent({ key: 'ArrowRight', defaultPrevented: true }).event);
    expect(onNavigateNext).not.toHaveBeenCalled();

    // 4. Scrolled mode ignores ArrowRight/PageDown but still closes TOC on Escape
    activeSession = createFakeSession('scrolled', true);
    readerView.showSession(activeSession);
    readerView.setTocOpen(true);

    const arrowRight = makeKeyEvent({ key: 'ArrowRight' });
    readerView.handleContentKeydown(arrowRight.event);
    expect(arrowRight.isDefaultPrevented()).toBe(false);
    expect(onNavigateNext).not.toHaveBeenCalled();

    const escapeEvt = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escapeEvt.event);
    expect(escapeEvt.isDefaultPrevented()).toBe(true);
    expect(readerView.isTocOpen()).toBe(false);
  });

  it('flips ArrowLeft and ArrowRight in paginated RTL mode while keeping PageDown/PageUp and scrolled mode unchanged', () => {
    const dom = installStubDom();
    const onNavigatePrevious = vi.fn();
    const onNavigateNext = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious,
      onNavigateNext,
      onSelectTocItem: vi.fn(),
    });

    let activeSession: BookSession = createFakeSession('paginated', true, 'rtl');
    readerView.bindKeyboardShortcuts(() => activeSession);
    readerView.showSession(activeSession);

    // ArrowLeft advances forward in RTL paginated mode
    const arrowLeft = makeKeyEvent({ key: 'ArrowLeft' });
    readerView.handleContentKeydown(arrowLeft.event);
    expect(arrowLeft.isDefaultPrevented()).toBe(true);
    expect(onNavigateNext).toHaveBeenCalledTimes(1);
    expect(onNavigatePrevious).toHaveBeenCalledTimes(0);

    // ArrowRight moves backward in RTL paginated mode
    const arrowRight = makeKeyEvent({ key: 'ArrowRight' });
    readerView.handleContentKeydown(arrowRight.event);
    expect(arrowRight.isDefaultPrevented()).toBe(true);
    expect(onNavigateNext).toHaveBeenCalledTimes(1);
    expect(onNavigatePrevious).toHaveBeenCalledTimes(1);

    // PageDown and PageUp keep logical semantics (next and previous)
    const pageDown = makeKeyEvent({ key: 'PageDown' });
    readerView.handleContentKeydown(pageDown.event);
    expect(pageDown.isDefaultPrevented()).toBe(true);
    expect(onNavigateNext).toHaveBeenCalledTimes(2);

    const pageUp = makeKeyEvent({ key: 'PageUp' });
    readerView.handleContentKeydown(pageUp.event);
    expect(pageUp.isDefaultPrevented()).toBe(true);
    expect(onNavigatePrevious).toHaveBeenCalledTimes(2);

    // Scrolled RTL mode does not intercept arrow keys
    activeSession = createFakeSession('scrolled', true, 'rtl');
    readerView.showSession(activeSession);
    const scrolledLeft = makeKeyEvent({ key: 'ArrowLeft' });
    readerView.handleContentKeydown(scrolledLeft.event);
    expect(scrolledLeft.isDefaultPrevented()).toBe(false);
    expect(onNavigateNext).toHaveBeenCalledTimes(2);
    expect(onNavigatePrevious).toHaveBeenCalledTimes(2);
  });

  it('mutually excludes TOC and Reading settings panels and closes Reading settings on Escape with focus return', () => {
    const dom = installStubDom();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('scrolled');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    // Open TOC, then open Reading settings -> TOC closes
    readerView.setTocOpen(true);
    expect(readerView.isTocOpen()).toBe(true);
    expect(readerView.isSettingsOpen()).toBe(false);

    readerView.setSettingsOpen(true);
    expect(readerView.isSettingsOpen()).toBe(true);
    expect(readerView.isTocOpen()).toBe(false);
    expect(dom.elementsById.get('toc-toggle')?.attributes['aria-expanded']).toBe('false');
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('typography-heading'));

    // Open TOC again -> Reading settings closes
    readerView.setTocOpen(true);
    expect(readerView.isTocOpen()).toBe(true);
    expect(readerView.isSettingsOpen()).toBe(false);

    // Re-open Reading settings and dismiss via Escape -> focus returns to #more-menu-button
    readerView.setSettingsOpen(true);
    const escapeEvt = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escapeEvt.event);
    expect(escapeEvt.isDefaultPrevented()).toBe(true);
    expect(readerView.isSettingsOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('more-menu-button'));
  });

  it('opens footnote dialog with focus, closes on Escape restoring link focus or falling back to #reader-viewport', () => {
    const dom = installStubDom();
    const onGoToFootnote = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
      onGoToFootnote,
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    // 1. Connected originating link -> Escape calls restoreFocus() and does not move focus to viewport
    const restoreConnected = vi.fn(() => true);
    readerView.showFootnote({
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'A note about the harbor.' }]],
      isCrossChapter: false,
      restoreFocus: restoreConnected,
    });
    expect(readerView.isFootnoteOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('footnote-dialog'));

    const escape1 = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escape1.event);
    expect(escape1.isDefaultPrevented()).toBe(true);
    expect(readerView.isFootnoteOpen()).toBe(false);
    expect(restoreConnected).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).not.toBe(dom.elementsById.get('reader-viewport'));

    // 2. Detached originating link -> Escape falls back to #reader-viewport
    const restoreDetached = vi.fn(() => false);
    readerView.showFootnote({
      label: 'Footnote 2',
      paragraphs: [[{ type: 'text', text: 'Another note.' }]],
      isCrossChapter: true,
      targetHref: 'endnotes.xhtml#en2',
      restoreFocus: restoreDetached,
    });
    expect(readerView.isFootnoteOpen()).toBe(true);
    const escape2 = makeKeyEvent({ key: 'Escape' });
    dom.dispatchDocumentKeydown(escape2.event);
    expect(escape2.isDefaultPrevented()).toBe(true);
    expect(readerView.isFootnoteOpen()).toBe(false);
    expect(restoreDetached).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('reader-viewport'));

    // 3. Auto-closes on showSession and resetForLibrary
    readerView.showFootnote({
      label: 'Footnote 3',
      paragraphs: [[{ type: 'text', text: 'Note before reset.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    expect(readerView.isFootnoteOpen()).toBe(true);
    readerView.resetForLibrary();
    expect(readerView.isFootnoteOpen()).toBe(false);
  });

  it('shows the external link confirmation dialog, restores focus on Escape/Cancel, invokes onConfirmExternalLink, and auto-closes on reset', () => {
    const dom = installStubDom();
    const onConfirmExternalLink = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
      onConfirmExternalLink,
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    // 1. Escape closes dialog and restores focus to originating link
    const restoreConnected = vi.fn(() => true);
    readerView.showExternalLink({
      url: 'https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links',
      kind: 'web',
      restoreFocus: restoreConnected,
    });
    expect(readerView.isExternalLinkOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('external-link-dialog'));

    const escapeEvent = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escapeEvent.event);
    expect(escapeEvent.isDefaultPrevented()).toBe(true);
    expect(readerView.isExternalLinkOpen()).toBe(false);
    expect(restoreConnected).toHaveBeenCalledTimes(1);
    expect(onConfirmExternalLink).not.toHaveBeenCalled();

    // 2. Confirm invokes callback and restores focus to originating link
    const restoreForConfirm = vi.fn(() => true);
    const emailLink = {
      url: 'mailto:public-epub-wg@w3.org',
      kind: 'email' as const,
      restoreFocus: restoreForConfirm,
    };
    readerView.showExternalLink(emailLink);
    dom.elementsById.get('external-link-confirm-button')?.listeners.click?.[0]?.();
    expect(readerView.isExternalLinkOpen()).toBe(false);
    expect(onConfirmExternalLink).toHaveBeenCalledWith(emailLink);
    expect(restoreForConfirm).toHaveBeenCalledTimes(1);

    // 3. Confirm falls back to reader-viewport when originating link can no longer be focused
    const restoreDetached = vi.fn(() => false);
    const detachedLink = {
      url: 'https://example.org/detached',
      kind: 'web' as const,
      restoreFocus: restoreDetached,
    };
    readerView.showExternalLink(detachedLink);
    dom.elementsById.get('external-link-confirm-button')?.listeners.click?.[0]?.();
    expect(readerView.isExternalLinkOpen()).toBe(false);
    expect(onConfirmExternalLink).toHaveBeenCalledWith(detachedLink);
    expect(restoreDetached).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('reader-viewport'));

    // 4. Auto-closes on resetForLibrary
    readerView.showExternalLink(emailLink);
    expect(readerView.isExternalLinkOpen()).toBe(true);
    readerView.resetForLibrary();
    expect(readerView.isExternalLinkOpen()).toBe(false);
  });

  it('enforces mutual exclusion between illustration, footnote, and external link dialogs and closes illustration on showSession', () => {
    const dom = installStubDom();
    const onDiscardIllustration = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
      onDiscardIllustration,
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    const sampleIllustration = {
      sectionTitle: 'Chapter 1: Fog at the Pier',
      altText: 'A foggy stone pier lit by a brass lantern.',
      passage: 'Captain Rowan stood at the weathered stone pier.',
      provider: 'openai' as const,
      model: 'gpt-image-1',
      mimeType: 'image/png' as const,
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    };

    // 1. Opening footnote/external link when illustration is closed does not invoke onDiscardIllustration
    readerView.showFootnote({
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'Note without illustration open.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    expect(onDiscardIllustration).not.toHaveBeenCalled();
    readerView.closeFootnote();

    readerView.showExternalLink({
      url: 'https://example.org/no-illustration',
      kind: 'web',
      restoreFocus: () => true,
    });
    expect(onDiscardIllustration).not.toHaveBeenCalled();
    readerView.closeExternalLink();

    // 2. Opening a footnote while illustration is open closes illustration, discards draft, and Escape closes footnote with focus restore
    readerView.showIllustration?.(sampleIllustration);
    expect(readerView.isIllustrationOpen?.()).toBe(true);
    expect(dom.elementsById.get('reader-view')?.classes.has('has-illustration-open')).toBe(true);

    const restoreFootnoteFocus = vi.fn(() => true);
    readerView.showFootnote({
      label: 'Footnote 2',
      paragraphs: [[{ type: 'text', text: 'Note opened over illustration.' }]],
      isCrossChapter: false,
      restoreFocus: restoreFootnoteFocus,
    });
    expect(readerView.isIllustrationOpen?.()).toBe(false);
    expect(dom.elementsById.get('reader-view')?.classes.has('has-illustration-open')).toBe(false);
    expect(onDiscardIllustration).toHaveBeenCalledTimes(1);
    expect(readerView.isFootnoteOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('footnote-dialog'));

    const escapeFootnote = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escapeFootnote.event);
    expect(escapeFootnote.isDefaultPrevented()).toBe(true);
    expect(readerView.isFootnoteOpen()).toBe(false);
    expect(restoreFootnoteFocus).toHaveBeenCalledTimes(1);

    // 3. Opening an external link while illustration is open closes illustration, discards draft, and Escape closes external link with focus restore
    readerView.showIllustration?.(sampleIllustration);
    expect(readerView.isIllustrationOpen?.()).toBe(true);

    const restoreExternalLinkFocus = vi.fn(() => true);
    readerView.showExternalLink({
      url: 'https://example.org/over-illustration',
      kind: 'web',
      restoreFocus: restoreExternalLinkFocus,
    });
    expect(readerView.isIllustrationOpen?.()).toBe(false);
    expect(dom.elementsById.get('reader-view')?.classes.has('has-illustration-open')).toBe(false);
    expect(onDiscardIllustration).toHaveBeenCalledTimes(2);
    expect(readerView.isExternalLinkOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('external-link-dialog'));

    const escapeExternalLink = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escapeExternalLink.event);
    expect(escapeExternalLink.isDefaultPrevented()).toBe(true);
    expect(readerView.isExternalLinkOpen()).toBe(false);
    expect(restoreExternalLinkFocus).toHaveBeenCalledTimes(1);

    // 4. Switching sessions via showSession closes any open illustration dialog
    readerView.showIllustration?.(sampleIllustration);
    expect(readerView.isIllustrationOpen?.()).toBe(true);
    readerView.showSession(createFakeSession('scrolled'));
    expect(readerView.isIllustrationOpen?.()).toBe(false);
    expect(dom.elementsById.get('reader-view')?.classes.has('has-illustration-open')).toBe(false);
  });

  it('keeps Reading settings toggle and Theme select enabled on fixed-layout books while disabling typography controls', () => {
    const dom = installStubDom();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const fixedSession = createFakeSession('paginated', false);
    readerView.showSession(fixedSession);

    expect(dom.elementsById.get('typography-toggle')?.disabled).toBe(false);
    expect(dom.elementsById.get('typography-theme')?.disabled).toBe(false);
    expect(dom.elementsById.get('typography-reset')?.disabled).toBe(false);
    expect(dom.elementsById.get('typography-font')?.disabled).toBe(true);
    expect(dom.elementsById.get('typography-font-size-decrease')?.disabled).toBe(true);
    expect(dom.elementsById.get('typography-font-size-increase')?.disabled).toBe(true);
    expect(dom.elementsById.get('typography-line-height')?.disabled).toBe(true);
    expect(dom.elementsById.get('typography-margins')?.disabled).toBe(true);

    const reflowSession = createFakeSession('scrolled', true);
    readerView.showSession(reflowSession);

    expect(dom.elementsById.get('typography-toggle')?.disabled).toBe(false);
    expect(dom.elementsById.get('typography-theme')?.disabled).toBe(false);
    expect(dom.elementsById.get('typography-font')?.disabled).toBe(false);
    expect(dom.elementsById.get('typography-line-height')?.disabled).toBe(false);
    expect(dom.elementsById.get('typography-margins')?.disabled).toBe(false);
  });

  it('manages search panel mutual exclusion, Escape focus restoration, Ctrl+F shortcut, and arrow-key guard', () => {
    const dom = installStubDom();
    const onNavigateNext = vi.fn();
    const onNavigatePrevious = vi.fn();
    const onSearchClose = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious,
      onNavigateNext,
      onSelectTocItem: vi.fn(),
      onSearchClose,
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    // Ctrl+F opens search panel and focuses #search-input
    const ctrlF = makeKeyEvent({ key: 'f', ctrlKey: true });
    readerView.handleContentKeydown(ctrlF.event);
    expect(ctrlF.isDefaultPrevented()).toBe(true);
    expect(readerView.isSearchOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('search-input'));
    expect(dom.elementsById.get('search-toggle')?.attributes['aria-expanded']).toBe('true');

    // Arrow keys originating inside #search-panel do not trigger page turns
    const searchInput = dom.elementsById.get('search-input')!;
    const arrowRight = makeKeyEvent({ key: 'ArrowRight', target: searchInput });
    readerView.handleContentKeydown(arrowRight.event);
    expect(arrowRight.isDefaultPrevented()).toBe(false);
    expect(onNavigateNext).not.toHaveBeenCalled();

    // Opening TOC closes Search and triggers onSearchClose
    readerView.setTocOpen(true);
    expect(readerView.isTocOpen()).toBe(true);
    expect(readerView.isSearchOpen()).toBe(false);
    expect(onSearchClose).toHaveBeenCalledTimes(1);

    // Opening Search closes TOC
    readerView.setSearchOpen(true);
    expect(readerView.isSearchOpen()).toBe(true);
    expect(readerView.isTocOpen()).toBe(false);

    // Pressing Escape closes Search, triggers onSearchClose, and restores focus to #search-toggle
    const escape = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escape.event);
    expect(escape.isDefaultPrevented()).toBe(true);
    expect(readerView.isSearchOpen()).toBe(false);
    expect(onSearchClose).toHaveBeenCalledTimes(2);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('search-toggle'));
  });

  it('coordinates bookmarks panel mutual exclusivity, Alt+B / Alt+Shift+B shortcuts, form-control guards, and Escape focus restore', () => {
    const dom = installStubDom();
    const onToggleBookmark = vi.fn();
    const onNavigateNext = vi.fn();
    const onSearchClose = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext,
      onSelectTocItem: vi.fn(),
      onSearchClose,
      onToggleBookmark,
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    // Alt+B toggles bookmark
    const altB = makeKeyEvent({ key: 'b', code: 'KeyB', altKey: true });
    readerView.handleContentKeydown(altB.event);
    expect(altB.isDefaultPrevented()).toBe(true);
    expect(onToggleBookmark).toHaveBeenCalledTimes(1);

    // Alt+B inside a form control is ignored
    const searchInput = dom.elementsById.get('search-input')!;
    const altBInInput = makeKeyEvent({ key: 'b', code: 'KeyB', altKey: true, target: searchInput });
    readerView.handleContentKeydown(altBInInput.event);
    expect(altBInInput.isDefaultPrevented()).toBe(false);
    expect(onToggleBookmark).toHaveBeenCalledTimes(1);

    // Bare 'b' does NOT trigger bookmark (WCAG 2.1.4)
    const bareB = makeKeyEvent({ key: 'b', code: 'KeyB' });
    readerView.handleContentKeydown(bareB.event);
    expect(bareB.isDefaultPrevented()).toBe(false);
    expect(onToggleBookmark).toHaveBeenCalledTimes(1);

    // Alt+Shift+B toggles #notes-panel open on the Bookmarks tab
    const altShiftB = makeKeyEvent({ key: 'B', code: 'KeyB', altKey: true, shiftKey: true });
    readerView.handleContentKeydown(altShiftB.event);
    expect(altShiftB.isDefaultPrevented()).toBe(true);
    expect(readerView.isBookmarksOpen()).toBe(true);
    expect(dom.elementsById.get('notes-toggle')?.attributes['aria-expanded']).toBe('true');

    // ArrowRight inside #notes-panel does not turn pages
    const arrowInBookmarks = makeKeyEvent({
      key: 'ArrowRight',
      target: dom.elementsById.get('notes-heading')!,
    });
    readerView.handleContentKeydown(arrowInBookmarks.event);
    expect(arrowInBookmarks.isDefaultPrevented()).toBe(false);
    expect(onNavigateNext).not.toHaveBeenCalled();

    // Opening Search closes Bookmarks; opening Bookmarks closes Search and fires onSearchClose
    readerView.setSearchOpen(true);
    expect(readerView.isSearchOpen()).toBe(true);
    expect(readerView.isBookmarksOpen()).toBe(false);
    readerView.setBookmarksOpen(true);
    expect(readerView.isBookmarksOpen()).toBe(true);
    expect(readerView.isSearchOpen()).toBe(false);
    expect(onSearchClose).toHaveBeenCalledTimes(1);

    // Escape closes Notes and restores focus to #notes-toggle
    const escape = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escape.event);
    expect(escape.isDefaultPrevented()).toBe(true);
    expect(readerView.isBookmarksOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('notes-toggle'));

    // Alt+Shift+B opens Bookmarks, and pressing Alt+Shift+B again closes it and restores focus to #notes-toggle
    const reopenBookmarks = makeKeyEvent({ key: 'B', code: 'KeyB', altKey: true, shiftKey: true });
    readerView.handleContentKeydown(reopenBookmarks.event);
    expect(readerView.isBookmarksOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('notes-heading'));

    const closeBookmarks = makeKeyEvent({ key: 'B', code: 'KeyB', altKey: true, shiftKey: true });
    readerView.handleContentKeydown(closeBookmarks.event);
    expect(closeBookmarks.isDefaultPrevented()).toBe(true);
    expect(readerView.isBookmarksOpen()).toBe(false);
    expect(dom.elementsById.get('notes-toggle')?.attributes['aria-expanded']).toBe('false');
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('notes-toggle'));
  });

  it('shows dismissible orientation hint banner for mismatched fixed-layout orientation and hides on resize, dismiss, auto, and resetForLibrary', () => {
    const dom = installStubDom({ width: 600, height: 1000 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const banner = dom.elementsById.get('orientation-hint-banner')!;
    const message = dom.elementsById.get('orientation-hint-message')!;
    const dismissButton = dom.elementsById.get('orientation-hint-dismiss')!;
    const viewport = dom.elementsById.get('reader-viewport')!;
    const zoomGroup = dom.elementsById.get('fxl-zoom-group')!;

    expect(banner.hidden).toBe(true);
    expect(banner.attributes.role).toBe('status');
    expect(banner.attributes['aria-live']).toBe('polite');
    expect(dismissButton.attributes['aria-label']).toBe('Dismiss orientation hint');

    // Landscape fixed-layout book in portrait viewport -> shows banner and zoom controls
    readerView.showSession(createFakeSession('paginated', false, 'ltr', 'landscape'));
    expect(banner.hidden).toBe(false);
    expect(message.textContent).toMatch(/landscape/i);
    expect(zoomGroup.hidden).toBe(false);

    // Resizing to landscape hides banner automatically
    dom.resizeWindow(1280, 800);
    expect(banner.hidden).toBe(true);

    // Resizing back to portrait re-shows banner when not dismissed
    dom.resizeWindow(600, 1000);
    expect(banner.hidden).toBe(false);

    // Dismissing hides banner for the rest of the session and moves focus to viewport
    dismissButton.focus();
    dismissButton.listeners.click?.[0]?.();
    expect(banner.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(viewport);

    // Resizing after dismissal stays hidden for the same session
    dom.resizeWindow(1280, 800);
    dom.resizeWindow(600, 1000);
    expect(banner.hidden).toBe(true);

    // Opening a new session with auto orientation keeps banner hidden
    readerView.showSession(createFakeSession('paginated', false, 'ltr', 'auto'));
    expect(banner.hidden).toBe(true);

    // Portrait fixed-layout book in landscape viewport -> shows portrait hint
    dom.resizeWindow(1280, 800);
    readerView.showSession(createFakeSession('paginated', false, 'ltr', 'portrait'));
    expect(banner.hidden).toBe(false);
    expect(message.textContent).toMatch(/portrait/i);

    // resetForLibrary hides banner and zoom controls
    readerView.resetForLibrary();
    expect(banner.hidden).toBe(true);
    expect(zoomGroup.hidden).toBe(true);

    // Reflowable book keeps zoom controls and orientation banner hidden
    readerView.showSession(createFakeSession('scrolled', true, 'ltr', 'landscape'));
    expect(banner.hidden).toBe(true);
    expect(zoomGroup.hidden).toBe(true);

    // Roll-layout book (scrolled, supportsLayoutSwitching=false) uses scrolled navigation and hides zoom controls
    const rollSession = createFakeSession('scrolled', false, 'ltr', 'auto');
    expect(isPaginatedNavigation(rollSession)).toBe(false);
    readerView.showSession(rollSession);
    expect(zoomGroup.hidden).toBe(true);
    expect(banner.hidden).toBe(true);
    const layoutScrolled = dom.elementsById.get('layout-scrolled')!;
    expect(layoutScrolled.attributes['aria-disabled']).toBe('true');
  });

  it('enforces 90deg CSS rotation with swapped stage dimensions and attempts screen.orientation.lock on mismatch', () => {
    const dom = installStubDom({ width: 600, height: 1000 });
    const lock = vi.fn().mockRejectedValue(new Error('NotSupportedError'));
    const unlock = vi.fn();
    vi.stubGlobal('screen', { orientation: { lock, unlock } });

    try {
      const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
        onBackToLibrary: vi.fn(),
        onLayoutChange: vi.fn(),
        onNavigatePrevious: vi.fn(),
        onNavigateNext: vi.fn(),
        onSelectTocItem: vi.fn(),
      });

      const viewport = dom.elementsById.get('reader-viewport')!;
      viewport.clientWidth = 552;
      viewport.clientHeight = 820;

      // Landscape FXL in portrait window -> locks orientation and sets rotated stage attributes + swapped CSS vars
      readerView.showSession(createFakeSession('paginated', false, 'ltr', 'landscape'));
      expect(lock).toHaveBeenCalledWith('landscape');
      expect(viewport.attributes['data-orientation-rotated']).toBe('true');
      expect(viewport.attributes['data-enforced-orientation']).toBe('landscape');
      expect(viewport.styleProperties['--fxl-rotated-width']).toBe('820px');
      expect(viewport.styleProperties['--fxl-rotated-height']).toBe('552px');

      // Resizing to landscape window -> clears rotated stage attributes and CSS vars
      viewport.clientWidth = 720;
      viewport.clientHeight = 620;
      dom.resizeWindow(1280, 800);
      expect(viewport.attributes['data-orientation-rotated']).toBeUndefined();
      expect(viewport.attributes['data-enforced-orientation']).toBeUndefined();
      expect(viewport.styleProperties['--fxl-rotated-width']).toBeUndefined();
      expect(viewport.styleProperties['--fxl-rotated-height']).toBeUndefined();

      // Default/auto FXL in portrait window -> stays unrotated and unlocks orientation
      viewport.clientWidth = 552;
      viewport.clientHeight = 820;
      dom.resizeWindow(600, 1000);
      readerView.showSession(createFakeSession('paginated', false, 'ltr', 'auto'));
      expect(unlock).toHaveBeenCalledTimes(1);
      expect(viewport.attributes['data-orientation-rotated']).toBeUndefined();

      // Portrait FXL in landscape window -> rotates and locks portrait
      viewport.clientWidth = 720;
      viewport.clientHeight = 620;
      dom.resizeWindow(1280, 800);
      readerView.showSession(createFakeSession('paginated', false, 'ltr', 'portrait'));
      expect(lock).toHaveBeenCalledWith('portrait');
      expect(viewport.attributes['data-orientation-rotated']).toBe('true');
      expect(viewport.attributes['data-enforced-orientation']).toBe('portrait');
      expect(viewport.styleProperties['--fxl-rotated-width']).toBe('620px');
      expect(viewport.styleProperties['--fxl-rotated-height']).toBe('720px');

      // Returning to library clears rotation and unlocks orientation
      readerView.resetForLibrary();
      expect(unlock).toHaveBeenCalledTimes(2);
      expect(viewport.attributes['data-orientation-rotated']).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hides #highlight-selection-bar while #highlights-panel is open and restores it on close if selection remains active', () => {
    const dom = installStubDom({ width: 360, height: 640 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    readerView.showSession(createFakeSession('scrolled', true));
    const selectionBar = dom.elementsById.get('highlight-selection-bar')!;
    const selectionBarText = dom.elementsById.get('highlight-selection-bar-text')!;
    const sampleSelection = {
      sectionIndex: 0,
      characterOffset: 0,
      cfi: 'epubcfi(/6/2!/4/2/1:0,/4/2/1:16)',
      text: 'Call me Ishmael.',
      sectionTitle: 'Chapter 1',
      sentenceIndex: 0,
    };

    expect(selectionBar.hidden).toBe(true);

    // Selecting text while highlights panel is closed shows the bar
    readerView.setHighlightSelection(sampleSelection);
    expect(selectionBar.hidden).toBe(false);
    expect(selectionBarText.textContent).toContain('Call me Ishmael.');

    // Opening highlights panel hides the redundant selection bar
    readerView.setHighlightsOpen(true);
    expect(selectionBar.hidden).toBe(true);

    // Updating the selection while highlights panel is open keeps the bar hidden
    readerView.setHighlightSelection({
      ...sampleSelection,
      text: 'Some years ago—never mind how long precisely.',
    });
    expect(selectionBar.hidden).toBe(true);

    // Closing highlights panel restores the bar with the latest active selection
    readerView.setHighlightsOpen(false);
    expect(selectionBar.hidden).toBe(false);
    expect(selectionBarText.textContent).toContain('Some years ago');

    // Switching from highlights panel to another panel also restores the bar
    readerView.setHighlightsOpen(true);
    expect(selectionBar.hidden).toBe(true);
    readerView.setTocOpen(true);
    expect(readerView.isHighlightsOpen()).toBe(false);
    expect(selectionBar.hidden).toBe(false);

    // Clearing the selection while highlights panel is open keeps the bar hidden after close
    readerView.setHighlightsOpen(true);
    readerView.setHighlightSelection(null);
    readerView.setHighlightsOpen(false);
    expect(selectionBar.hidden).toBe(true);
    expect(selectionBarText.textContent).toBe('');

    // Closing highlights panel while reader-view is hidden does not show the bar
    readerView.setHighlightSelection(sampleSelection);
    readerView.setHighlightsOpen(true);
    readerView.setHidden(true);
    readerView.setHighlightsOpen(false);
    expect(selectionBar.hidden).toBe(true);
  });

  it('restores focus to #reader-viewport when hiding #highlight-selection-bar from inside it, restores focus on Alt+Shift+H close, and layers Escape', () => {
    const dom = installStubDom();
    const onClearHighlightSelection = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
      onClearHighlightSelection,
    });

    const session = createFakeSession('scrolled');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    const selectionBar = dom.elementsById.get('highlight-selection-bar')!;
    const selectionDismissBtn = dom.elementsById.get('highlight-selection-dismiss')!;
    const clearSelectionBtn = dom.elementsById.get('highlight-clear-selection')!;
    const viewport = dom.elementsById.get('reader-viewport')!;
    const notesToggle = dom.elementsById.get('notes-toggle')!;
    const noteInput = dom.elementsById.get('highlight-note-input')!;

    const sampleSelection = {
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:16)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Chapter 1',
      text: 'Call me Ishmael.',
    };

    // 1. Hiding #highlight-selection-bar while focus is inside it restores focus to #reader-viewport
    readerView.setHighlightSelection(sampleSelection);
    expect(selectionBar.hidden).toBe(false);
    selectionDismissBtn.focus();
    readerView.setHighlightSelection(null);
    expect(selectionBar.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(viewport);

    // 2. Hiding #highlight-selection-bar while focus is elsewhere (e.g. #highlight-note-input) does not steal focus
    readerView.setHighlightsOpen(true);
    readerView.setHighlightSelection(sampleSelection, { focusNote: true });
    expect(dom.getActiveElement()).toBe(noteInput);
    readerView.setHighlightSelection(null);
    expect(selectionBar.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(noteInput);

    // 3. Alt+Shift+H toggles #notes-panel open on Highlights tab (focusing heading) and closed (restoring focus to #notes-toggle)
    readerView.setHighlightsOpen(false);
    const altShiftHOpen = makeKeyEvent({ key: 'H', code: 'KeyH', altKey: true, shiftKey: true });
    readerView.handleContentKeydown(altShiftHOpen.event);
    expect(altShiftHOpen.isDefaultPrevented()).toBe(true);
    expect(readerView.isHighlightsOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('notes-heading'));

    const altShiftHClose = makeKeyEvent({ key: 'H', code: 'KeyH', altKey: true, shiftKey: true });
    readerView.handleContentKeydown(altShiftHClose.event);
    expect(altShiftHClose.isDefaultPrevented()).toBe(true);
    expect(readerView.isHighlightsOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(notesToggle);

    // 4. Escape layering: inline note edit -> active highlight selection -> highlights panel
    readerView.highlightsPanel.setHighlights([
      {
        id: 'hl-1',
        bookId: 'book-1',
        cfi: sampleSelection.cfi,
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Chapter 1',
        text: sampleSelection.text,
        note: 'Existing note',
        createdAt: 1000,
        updatedAt: 1000,
      },
    ]);
    readerView.setHighlightsOpen(true);
    readerView.setHighlightSelection(sampleSelection);
    const firstRow = (readerView.highlightsPanel.list as unknown as StubElement).children[0]!;
    const editBtn = firstRow.children[1]!.children[0]!;
    editBtn.listeners.click?.[0]?.({});
    expect(readerView.highlightsPanel.isEditingNote()).toBe(true);
    expect(selectionBar.hidden).toBe(true);
    expect(clearSelectionBtn.hidden).toBe(false);

    // 1st Escape cancels inline note edit only
    const esc1 = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(esc1.event);
    expect(esc1.isDefaultPrevented()).toBe(true);
    expect(readerView.highlightsPanel.isEditingNote()).toBe(false);
    expect(clearSelectionBtn.hidden).toBe(false);
    expect(readerView.isHighlightsOpen()).toBe(true);
    expect(onClearHighlightSelection).not.toHaveBeenCalled();

    // 2nd Escape clears active selection without closing #highlights-panel
    const esc2 = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(esc2.event);
    expect(esc2.isDefaultPrevented()).toBe(true);
    expect(onClearHighlightSelection).toHaveBeenCalledTimes(1);
    expect(readerView.isHighlightsOpen()).toBe(true);

    // Simulate callback clearing selection, then 3rd Escape closes #notes-panel and restores focus to #notes-toggle
    readerView.setHighlightSelection(null);
    const esc3 = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(esc3.event);
    expect(esc3.isDefaultPrevented()).toBe(true);
    expect(readerView.isHighlightsOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(notesToggle);
  });

  it('closes open side panels before dismissing #highlight-selection-bar on Escape unless focus is inside the selection bar on desktop', () => {
    const dom = installStubDom();
    const onClearHighlightSelection = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
      onClearHighlightSelection,
    });

    const session = createFakeSession('scrolled');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    const selectionBar = dom.elementsById.get('highlight-selection-bar')!;
    const selectionDismissBtn = dom.elementsById.get('highlight-selection-dismiss')!;
    const tocPanel = dom.elementsById.get('toc-panel')!;
    const tocToggle = dom.elementsById.get('toc-toggle')!;

    const sampleSelection = {
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:16)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Chapter 1',
      text: 'Call me Ishmael.',
    };

    // 1. With #highlight-selection-bar and #toc-panel open (focus outside selection bar),
    // 1st Escape closes #toc-panel and keeps the selection intact; 2nd Escape clears selection.
    readerView.setHighlightSelection(sampleSelection);
    readerView.setTocOpen(true);
    expect(selectionBar.hidden).toBe(false);
    expect(tocPanel.hidden).toBe(false);

    const escPanel = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escPanel.event);
    expect(escPanel.isDefaultPrevented()).toBe(true);
    expect(tocPanel.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(tocToggle);
    expect(onClearHighlightSelection).not.toHaveBeenCalled();

    const escBar = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escBar.event);
    expect(escBar.isDefaultPrevented()).toBe(true);
    expect(onClearHighlightSelection).toHaveBeenCalledTimes(1);

    // 2. With docked #toc-panel open and focus inside #highlight-selection-bar,
    // Escape clears #highlight-selection-bar first and leaves #toc-panel open.
    onClearHighlightSelection.mockClear();
    readerView.setHighlightSelection(sampleSelection);
    readerView.setTocOpen(true);
    selectionDismissBtn.focus();

    const escFocusedBar = makeKeyEvent({ key: 'Escape', target: selectionDismissBtn as unknown as EventTarget });
    readerView.handleContentKeydown(escFocusedBar.event);
    expect(escFocusedBar.isDefaultPrevented()).toBe(true);
    expect(onClearHighlightSelection).toHaveBeenCalledTimes(1);
    expect(tocPanel.hidden).toBe(false);
  });

  it('defers session.getHeadings() while the TOC panel is closed and syncs lazily when opened', () => {
    const dom = installStubDom();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const getHeadings = vi.fn(() => [
      { level: 1 as const, text: 'Chapter 1', id: 'ch1-heading', sectionIndex: 0, indexInSection: 0 },
    ]);
    const session: BookSession = {
      ...createFakeSession('paginated'),
      getHeadings,
    };

    readerView.showSession(session);
    expect(getHeadings).not.toHaveBeenCalled();

    readerView.updateSectionControls(session, { sectionIndex: 1, characterOffset: 0 });
    expect(getHeadings).not.toHaveBeenCalled();

    // Opening the TOC panel triggers the deferred heading sync once
    readerView.setTocOpen(true);
    expect(getHeadings).toHaveBeenCalledTimes(1);

    // Updating section controls while TOC is open syncs immediately
    readerView.updateSectionControls(session, { sectionIndex: 0, characterOffset: 0 });
    expect(getHeadings).toHaveBeenCalledTimes(2);

    // Returning to library clears the session reference so reopening TOC does not query the old session
    readerView.resetForLibrary();
    readerView.setTocOpen(true);
    expect(getHeadings).toHaveBeenCalledTimes(2);
  });

  it("cancels Who's who inline AI edits on Escape before closing and restores focus on Alt+Shift+W close", async () => {
    const dom = installStubDom();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);
    readerView.whosWhoPanel.setCharacters([
      {
        id: 'char-1',
        mainName: 'Clara Vance',
        aliases: [],
        descriptionSoFar: 'Watches the lantern pier.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 40,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 40, sectionTitle: 'Chapter 1' },
      },
    ]);

    const whosWhoToggle = dom.elementsById.get('whos-who-toggle')!;

    // 1. Alt+Shift+W opens Who's who and focuses heading once loaded
    const altShiftWOpen = makeKeyEvent({ key: 'W', code: 'KeyW', altKey: true, shiftKey: true });
    readerView.handleContentKeydown(altShiftWOpen.event);
    expect(altShiftWOpen.isDefaultPrevented()).toBe(true);
    expect(readerView.isWhosWhoOpen()).toBe(true);
    await vi.waitFor(() => {
      expect((readerView.whosWhoPanel.list as unknown as StubElement).tagName).toBe('OL');
    });
    expect(dom.getActiveElement()).toBe(readerView.whosWhoPanel.heading as unknown as StubElement);

    // 2. Open inline description edit form -> 1st Escape cancels form only and restores focus to Edit button
    const findButtons = (root: StubElement): StubElement[] => {
      const out: StubElement[] = [];
      const visit = (el: StubElement): void => {
        if (!el || !Array.isArray(el.children)) return;
        if (el.tagName === 'BUTTON') out.push(el);
        for (const child of el.children) {
          visit(child);
        }
      };
      visit(root);
      return out;
    };
    const editDescBtn = findButtons(readerView.whosWhoPanel.list as unknown as StubElement).find(
      (b) => b.attributes['aria-label'] === 'Edit description for Clara Vance',
    )!;
    editDescBtn.listeners.click?.[0]?.({});
    expect(readerView.whosWhoPanel.isEditing()).toBe(true);

    const esc1 = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(esc1.event);
    expect(esc1.isDefaultPrevented()).toBe(true);
    expect(readerView.whosWhoPanel.isEditing()).toBe(false);
    expect(readerView.isWhosWhoOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(editDescBtn);

    // 3. 2nd Escape closes Who's who and restores focus to #whos-who-toggle
    const esc2 = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(esc2.event);
    expect(esc2.isDefaultPrevented()).toBe(true);
    expect(readerView.isWhosWhoOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(whosWhoToggle);

    // 4. Alt+Shift+W open then Alt+Shift+W close restores focus to #whos-who-toggle
    const reopen = makeKeyEvent({ key: 'W', code: 'KeyW', altKey: true, shiftKey: true });
    readerView.handleContentKeydown(reopen.event);
    expect(readerView.isWhosWhoOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(readerView.whosWhoPanel.heading as unknown as StubElement);

    const altShiftWClose = makeKeyEvent({ key: 'W', code: 'KeyW', altKey: true, shiftKey: true });
    readerView.handleContentKeydown(altShiftWClose.event);
    expect(altShiftWClose.isDefaultPrevented()).toBe(true);
    expect(readerView.isWhosWhoOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(whosWhoToggle);
  });

  it("focuses Who's who heading on non-mobile open and restores focus on toolbar toggle close", async () => {
    const dom = installStubDom({ width: 1280, height: 800 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('scrolled');
    readerView.showSession(session);

    const moreBtn = dom.elementsById.get('more-menu-button')!;
    const settingsItem = dom.elementsById.get('typography-toggle')!;
    const whosWhoToggle = dom.elementsById.get('whos-who-toggle')!;
    const notesToggle = dom.elementsById.get('notes-toggle')!;
    const searchToggle = dom.elementsById.get('search-toggle')!;

    // 1. Opening Who's who via toolbar toggle focuses #whos-who-heading once loaded
    whosWhoToggle.listeners.click?.[0]?.({});
    expect(readerView.isWhosWhoOpen()).toBe(true);
    await vi.waitFor(() => {
      expect((readerView.whosWhoPanel.heading as unknown as StubElement).id).toBe('whos-who-heading');
    });
    expect(dom.getActiveElement()).toBe(readerView.whosWhoPanel.heading as unknown as StubElement);

    // Closing Who's who via toolbar toggle restores focus to #whos-who-toggle
    whosWhoToggle.listeners.click?.[0]?.({});
    expect(readerView.isWhosWhoOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(whosWhoToggle);

    // 2. Inline character returnFocus still takes priority over toolbar toggle on close
    const inlineReturnFocus = vi.fn(() => true);
    readerView.setWhosWhoOpen(true, { returnFocus: inlineReturnFocus });
    expect(readerView.isWhosWhoOpen()).toBe(true);
    whosWhoToggle.listeners.click?.[0]?.({});
    expect(readerView.isWhosWhoOpen()).toBe(false);
    expect(inlineReturnFocus).toHaveBeenCalledTimes(1);

    // 3. Opening and closing Reading settings via More menu restores focus to #more-menu-button
    moreBtn.listeners.click?.[0]?.({});
    settingsItem.listeners.click?.[0]?.({});
    expect(readerView.isSettingsOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('typography-heading'));

    moreBtn.listeners.click?.[0]?.({});
    settingsItem.listeners.click?.[0]?.({});
    expect(readerView.isSettingsOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(moreBtn);

    // 4. Toggling Notes and Search closed via toolbar restores focus to their visible triggers
    notesToggle.listeners.click?.[0]?.({});
    expect(readerView.isNotesOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('notes-heading'));
    notesToggle.listeners.click?.[0]?.({});
    expect(readerView.isNotesOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(notesToggle);

    searchToggle.listeners.click?.[0]?.({});
    expect(readerView.isSearchOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('search-input'));
    searchToggle.listeners.click?.[0]?.({});
    expect(readerView.isSearchOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(searchToggle);
  });

  it('collapses and reopens #read-aloud-controls via desktop and menu toggles with matching aria-expanded', () => {
    const dom = installStubDom({ width: 1280, height: 800 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.showSession(session);

    const controlsBar = dom.elementsById.get('read-aloud-controls')!;
    const settingsToggle = dom.elementsById.get('read-aloud-settings-toggle')!;
    const menuSettingsToggle = dom.elementsById.get('menu-read-aloud-settings-toggle')!;

    // Initially hidden while idle; toggling while idle keeps it hidden
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');
    settingsToggle.listeners.click?.[0]?.({});
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    // Starting read-aloud opens #read-aloud-controls with aria-expanded="true"
    readerView.setReadAloudState('playing');
    expect(controlsBar.hidden).toBe(false);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('true');

    // Clicking desktop #read-aloud-settings-toggle collapses and reopens the bar
    settingsToggle.listeners.click?.[0]?.({});
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    settingsToggle.listeners.click?.[0]?.({});
    expect(controlsBar.hidden).toBe(false);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('true');

    // Clicking narrow/mobile #menu-read-aloud-settings-toggle also collapses and reopens the bar
    menuSettingsToggle.listeners.click?.[0]?.({});
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    menuSettingsToggle.listeners.click?.[0]?.({});
    expect(controlsBar.hidden).toBe(false);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps #read-aloud-controls collapsed across pause/resume after toggle or Escape and resets on idle', () => {
    const dom = installStubDom({ width: 1280, height: 800 });
    vi.stubGlobal('Node', {
      [Symbol.hasInstance](value: unknown): boolean {
        return typeof value === 'object' && value !== null && 'nodeType' in value;
      },
    });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    const controlsBar = dom.elementsById.get('read-aloud-controls')!;
    const settingsToggle = dom.elementsById.get('read-aloud-settings-toggle')!;
    const rateSelect = dom.elementsById.get('read-aloud-rate')!;

    // 1. Collapse via toggle -> stays collapsed across playing <-> paused
    readerView.setReadAloudState('playing');
    expect(controlsBar.hidden).toBe(false);

    settingsToggle.listeners.click?.[0]?.({});
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    readerView.setReadAloudState('paused');
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    readerView.setReadAloudState('playing');
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    // Returning to idle resets dismissed state so the next session auto-opens the bar
    readerView.setReadAloudState('idle');
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    readerView.setReadAloudState('playing');
    expect(controlsBar.hidden).toBe(false);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('true');

    // 2. Collapse via Escape inside #read-aloud-controls -> restores focus and persists across pause/resume
    rateSelect.focus();
    const escapeEvt = makeKeyEvent({ key: 'Escape', target: rateSelect });
    readerView.handleContentKeydown(escapeEvt.event);
    expect(escapeEvt.isDefaultPrevented()).toBe(true);
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(dom.getActiveElement()).toBe(settingsToggle);

    readerView.setReadAloudState('paused');
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    readerView.setReadAloudState('playing');
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');

    // Idle resets dismissed state again
    readerView.setReadAloudState('idle');
    readerView.setReadAloudState('playing');
    expect(controlsBar.hidden).toBe(false);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('prioritizes focused #read-aloud-controls over open side panels on Escape while preserving modal and More menu precedence', () => {
    const dom = installStubDom({ width: 1280, height: 800 });
    vi.stubGlobal('Node', {
      [Symbol.hasInstance](value: unknown): boolean {
        return typeof value === 'object' && value !== null && 'nodeType' in value;
      },
    });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);

    const controlsBar = dom.elementsById.get('read-aloud-controls')!;
    const settingsToggle = dom.elementsById.get('read-aloud-settings-toggle')!;
    const prevBtn = dom.elementsById.get('read-aloud-prev')!;
    const tocToggle = dom.elementsById.get('toc-toggle')!;
    const notesToggle = dom.elementsById.get('notes-toggle')!;
    const moreBtn = dom.elementsById.get('more-menu-button')!;
    const moreMenu = dom.elementsById.get('reader-more-menu')!;
    const footnoteDialog = dom.elementsById.get('footnote-dialog')!;

    // 1. With #toc-panel and #read-aloud-controls open, Escape from inside #read-aloud-controls
    //    collapses only #read-aloud-controls first, then a second Escape closes #toc-panel.
    readerView.setReadAloudState('playing');
    readerView.setTocOpen(true);
    expect(controlsBar.hidden).toBe(false);
    expect(readerView.isTocOpen()).toBe(true);

    prevBtn.focus();
    const escToc1 = makeKeyEvent({ key: 'Escape', target: prevBtn });
    readerView.handleContentKeydown(escToc1.event);
    expect(escToc1.isDefaultPrevented()).toBe(true);
    expect(controlsBar.hidden).toBe(true);
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(readerView.isTocOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(settingsToggle);

    const escToc2 = makeKeyEvent({ key: 'Escape', target: settingsToggle });
    readerView.handleContentKeydown(escToc2.event);
    expect(escToc2.isDefaultPrevented()).toBe(true);
    expect(readerView.isTocOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(tocToggle);

    // 2. Same priority with #notes-panel and #settings-panel open alongside #read-aloud-controls
    settingsToggle.listeners.click?.[0]?.({});
    readerView.setNotesOpen(true);
    expect(controlsBar.hidden).toBe(false);
    expect(readerView.isNotesOpen()).toBe(true);

    prevBtn.focus();
    const escNotes1 = makeKeyEvent({ key: 'Escape', target: prevBtn });
    readerView.handleContentKeydown(escNotes1.event);
    expect(escNotes1.isDefaultPrevented()).toBe(true);
    expect(controlsBar.hidden).toBe(true);
    expect(readerView.isNotesOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(settingsToggle);

    const escNotes2 = makeKeyEvent({ key: 'Escape', target: settingsToggle });
    readerView.handleContentKeydown(escNotes2.event);
    expect(escNotes2.isDefaultPrevented()).toBe(true);
    expect(readerView.isNotesOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(notesToggle);

    settingsToggle.listeners.click?.[0]?.({});
    readerView.setSettingsOpen(true);
    expect(controlsBar.hidden).toBe(false);
    expect(readerView.isSettingsOpen()).toBe(true);

    prevBtn.focus();
    const escSettings1 = makeKeyEvent({ key: 'Escape', target: prevBtn });
    readerView.handleContentKeydown(escSettings1.event);
    expect(escSettings1.isDefaultPrevented()).toBe(true);
    expect(controlsBar.hidden).toBe(true);
    expect(readerView.isSettingsOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(settingsToggle);

    const escSettings2 = makeKeyEvent({ key: 'Escape', target: settingsToggle });
    readerView.handleContentKeydown(escSettings2.event);
    expect(escSettings2.isDefaultPrevented()).toBe(true);
    expect(readerView.isSettingsOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(moreBtn);

    // 3. Pressing Escape from outside #read-aloud-controls while both are open still closes the side panel first
    settingsToggle.listeners.click?.[0]?.({});
    readerView.setTocOpen(true);
    expect(controlsBar.hidden).toBe(false);
    expect(readerView.isTocOpen()).toBe(true);

    tocToggle.focus();
    const escOutside = makeKeyEvent({ key: 'Escape', target: tocToggle });
    readerView.handleContentKeydown(escOutside.event);
    expect(escOutside.isDefaultPrevented()).toBe(true);
    expect(readerView.isTocOpen()).toBe(false);
    expect(controlsBar.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(tocToggle);

    // 4. Open More menu still takes precedence over #read-aloud-controls on Escape
    moreBtn.listeners.click?.[0]?.({});
    expect(moreMenu.hidden).toBe(false);
    const escMore = makeKeyEvent({ key: 'Escape', target: prevBtn });
    readerView.handleContentKeydown(escMore.event);
    expect(escMore.isDefaultPrevented()).toBe(true);
    expect(moreMenu.hidden).toBe(true);
    expect(controlsBar.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(moreBtn);

    // 5. Open modal dialog (footnote) still takes precedence over #read-aloud-controls on Escape
    const restoreFootnoteFocus = vi.fn(() => true);
    readerView.showFootnote({
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'Harbor note.' }]],
      isCrossChapter: false,
      restoreFocus: restoreFootnoteFocus,
    });
    expect(footnoteDialog.hidden).toBe(false);
    const escModal = makeKeyEvent({ key: 'Escape', target: prevBtn });
    readerView.handleContentKeydown(escModal.event);
    expect(escModal.isDefaultPrevented()).toBe(true);
    expect(footnoteDialog.hidden).toBe(true);
    expect(controlsBar.hidden).toBe(false);
    expect(restoreFootnoteFocus).toHaveBeenCalledTimes(1);
  });

  it('suppresses scrolled mobile chrome auto-hide during initial session-open restore and re-baselines offset', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const dom = installStubDom({ width: 360, height: 640 });
      const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
        onBackToLibrary: vi.fn(),
        onLayoutChange: vi.fn(),
        onNavigatePrevious: vi.fn(),
        onNavigateNext: vi.fn(),
        onSelectTocItem: vi.fn(),
      });

      const readerViewEl = dom.elementsById.get('reader-view')!;
      const viewportEl = dom.elementsById.get('reader-viewport')!;
      const rendererEl = document.createElement('foliate-paginator') as unknown as StubElement & {
        start: number;
      };
      rendererEl.start = 0;
      viewportEl.append(rendererEl);

      const session = createFakeSession('scrolled');
      readerView.showSession(session);
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(false);

      // Programmatic scroll restore during the 300ms suppression window re-baselines offset without hiding chrome
      vi.advanceTimersByTime(50);
      rendererEl.start = 45;
      rendererEl.listeners.scroll?.[0]?.({});
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(false);

      // After the suppression window expires, a small downward scroll (< 16px from re-baselined 45px) keeps chrome visible
      vi.advanceTimersByTime(300);
      rendererEl.start = 55;
      rendererEl.listeners.scroll?.[0]?.({});
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(false);

      // Continuing downward past the 16px threshold from the re-baselined 45px hides chrome
      rendererEl.start = 70;
      rendererEl.listeners.scroll?.[0]?.({});
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(true);

      // Scrolling back up past the threshold reveals chrome again
      rendererEl.start = 40;
      rendererEl.listeners.scroll?.[0]?.({});
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(false);

      // Re-opening a session arms suppression again, while an explicit userInitiated scroll still hides chrome immediately
      rendererEl.start = 0;
      readerView.showSession(session);
      vi.advanceTimersByTime(50);
      rendererEl.start = 180;
      rendererEl.listeners.scroll?.[0]?.({ detail: { userInitiated: true } });
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears session-open restore suppression after user scroll or layout switch so paginated advance hides chrome immediately', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const dom = installStubDom({ width: 360, height: 640 });
      const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
        onBackToLibrary: vi.fn(),
        onLayoutChange: vi.fn(),
        onNavigatePrevious: vi.fn(),
        onNavigateNext: vi.fn(),
        onSelectTocItem: vi.fn(),
      });

      const readerViewEl = dom.elementsById.get('reader-view')!;
      const viewportEl = dom.elementsById.get('reader-viewport')!;
      const rendererEl = document.createElement('foliate-paginator') as unknown as StubElement & {
        start: number;
      };
      rendererEl.start = 0;
      viewportEl.append(rendererEl);

      let layout: 'scrolled' | 'paginated' = 'scrolled';
      const session = {
        ...createFakeSession('scrolled'),
        currentLayout: () => layout,
      };
      readerView.bindKeyboardShortcuts(() => session);
      readerView.showSession(session);

      // User scrolls within 300ms of showSession -> hides chrome and ends session-restore suppression
      vi.advanceTimersByTime(50);
      rendererEl.start = 180;
      rendererEl.listeners.scroll?.[0]?.({ detail: { userInitiated: true } });
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(true);

      // Reveal chrome via Escape in scrolled mode, then switch to paginated mode still within 300ms of showSession
      readerView.handleContentKeydown({
        key: 'Escape',
        defaultPrevented: false,
        preventDefault: vi.fn(),
        target: viewportEl,
      } as unknown as KeyboardEvent);
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(false);

      layout = 'paginated';
      readerView.updateSectionControls(session, {
        sectionIndex: 0,
        characterOffset: 0,
        sectionFraction: 0,
      });

      // Return focus to the reader viewport (Escape had focused #toc-toggle inside chrome)
      viewportEl.focus();

      // Paginated page turn (which emits scroll without userInitiated) hides chrome immediately
      vi.advanceTimersByTime(50);
      rendererEl.start = 360;
      rendererEl.listeners.scroll?.[0]?.({});
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(true);

      // Even without a prior user scroll, switching layout within 300ms of showSession clears session-restore suppression
      layout = 'scrolled';
      rendererEl.start = 0;
      readerView.showSession(session);
      vi.advanceTimersByTime(50);
      layout = 'paginated';
      readerView.updateSectionControls(session, {
        sectionIndex: 0,
        characterOffset: 0,
        sectionFraction: 0,
      });
      readerView.updateSectionControls(session, {
        sectionIndex: 0,
        characterOffset: 0,
        sectionFraction: 0.25,
      });
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses native visible text without an overriding aria-label on #reader-chrome-toggle in both states', () => {
    const dom = installStubDom({ width: 1280, height: 800 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const chromeToggle = dom.elementsById.get('reader-chrome-toggle')!;
    expect(chromeToggle.textContent).toBe('Hide controls');
    expect(chromeToggle.getAttribute('aria-label')).toBeNull();
    expect(chromeToggle.getAttribute('aria-pressed')).toBe('false');

    const session = createFakeSession('paginated');
    readerView.showSession(session);
    expect(chromeToggle.hidden).toBe(false);
    expect(chromeToggle.textContent).toBe('Hide controls');
    expect(chromeToggle.getAttribute('aria-label')).toBeNull();
    expect(chromeToggle.getAttribute('aria-pressed')).toBe('false');

    // Click to hide controls -> native text updates to 'Show controls' with no aria-label override
    chromeToggle.listeners.click?.[0]?.({});
    expect(chromeToggle.textContent).toBe('Show controls');
    expect(chromeToggle.getAttribute('aria-label')).toBeNull();
    expect(chromeToggle.getAttribute('aria-pressed')).toBe('true');

    // Click again to show controls -> native text returns to 'Hide controls' with no aria-label override
    chromeToggle.listeners.click?.[0]?.({});
    expect(chromeToggle.textContent).toBe('Hide controls');
    expect(chromeToggle.getAttribute('aria-label')).toBeNull();
    expect(chromeToggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('syncs #reader-chrome-toggle with paginated mobile auto-hide and restores chrome on first click', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const dom = installStubDom({ width: 360, height: 640 });
      const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
        onBackToLibrary: vi.fn(),
        onLayoutChange: vi.fn(),
        onNavigatePrevious: vi.fn(),
        onNavigateNext: vi.fn(),
        onSelectTocItem: vi.fn(),
      });

      const readerViewEl = dom.elementsById.get('reader-view')!;
      const chromeToggle = dom.elementsById.get('reader-chrome-toggle')!;
      const session = createFakeSession('paginated');
      readerView.showSession(session);

      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(false);
      expect(dom.mainEl.classes.has('is-chrome-hidden')).toBe(false);
      expect(chromeToggle.hidden).toBe(false);
      expect(chromeToggle.textContent).toBe('Hide controls');
      expect(chromeToggle.getAttribute('aria-pressed')).toBe('false');
      expect(chromeToggle.getAttribute('aria-label')).toBeNull();

      // Advance past initial session-restore suppression and page forward to trigger mobile auto-hide
      vi.advanceTimersByTime(350);
      readerView.updateSectionControls(session, {
        sectionIndex: 0,
        characterOffset: 0,
        sectionFraction: 0.25,
      });

      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(true);
      expect(dom.mainEl.classes.has('is-chrome-hidden')).toBe(false);
      expect(chromeToggle.hidden).toBe(false);
      expect(chromeToggle.textContent).toBe('Show controls');
      expect(chromeToggle.getAttribute('aria-pressed')).toBe('true');
      expect(chromeToggle.getAttribute('aria-label')).toBeNull();

      // Focusing #reader-chrome-toggle before click must not clear mobile auto-hide
      expect(chromeToggle.listeners.focusin ?? []).toHaveLength(0);
      chromeToggle.focus();
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(true);
      expect(chromeToggle.textContent).toBe('Show controls');
      expect(chromeToggle.getAttribute('aria-pressed')).toBe('true');

      // Single click restores chrome and resets #reader-chrome-toggle
      chromeToggle.listeners.click?.[0]?.({});
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(false);
      expect(dom.mainEl.classes.has('is-chrome-hidden')).toBe(false);
      expect(chromeToggle.textContent).toBe('Hide controls');
      expect(chromeToggle.getAttribute('aria-pressed')).toBe('false');
      expect(chromeToggle.getAttribute('aria-label')).toBeNull();

      // Subsequent click explicitly hides chrome
      chromeToggle.listeners.click?.[0]?.({});
      expect(readerViewEl.classes.has('is-chrome-hidden')).toBe(true);
      expect(dom.mainEl.classes.has('is-chrome-hidden')).toBe(true);
      expect(chromeToggle.textContent).toBe('Show controls');
      expect(chromeToggle.getAttribute('aria-pressed')).toBe('true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns #page-heading to mainEl when paginated chrome hides and re-attaches it to .reader-toolbar when controls return', () => {
    const dom = installStubDom({ width: 1280, height: 800 });
    const pageHeading = document.createElement('h1') as unknown as StubElement;
    pageHeading.id = 'page-heading';
    pageHeading.textContent = 'Harbor Keyboard Almanac';
    dom.mainEl.append(pageHeading);

    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const readerViewEl = dom.elementsById.get('reader-view')!;
    const chromeToggle = dom.elementsById.get('reader-chrome-toggle')!;
    const toolbarEl = readerViewEl.children.find((child) => child.className.includes('reader-toolbar'))!;
    expect(toolbarEl).toBeDefined();

    let layout: ReadingLayout = 'paginated';
    const session: BookSession = {
      ...createFakeSession('paginated'),
      currentLayout: () => layout,
    };

    // Opening a reading session moves #page-heading into .reader-toolbar
    readerView.showSession(session);
    expect(toolbarEl.contains(pageHeading)).toBe(true);
    expect(pageHeading.parentNode).not.toBe(dom.mainEl);
    expect(dom.mainEl.classes.has('is-chrome-hidden')).toBe(false);

    // Hiding controls moves #page-heading back to mainEl as a direct child before #reader-view
    chromeToggle.listeners.click?.[0]?.({});
    expect(dom.mainEl.classes.has('is-chrome-hidden')).toBe(true);
    expect(pageHeading.parentNode).toBe(dom.mainEl);
    expect(toolbarEl.contains(pageHeading)).toBe(false);
    expect(dom.mainEl.children[0]).toBe(pageHeading);

    // Showing controls re-attaches #page-heading into .reader-toolbar
    chromeToggle.listeners.click?.[0]?.({});
    expect(dom.mainEl.classes.has('is-chrome-hidden')).toBe(false);
    expect(toolbarEl.contains(pageHeading)).toBe(true);
    expect(pageHeading.parentNode).not.toBe(dom.mainEl);

    // Switching from paginated to scrolled while chrome is hidden clears chromeHidden and re-attaches #page-heading
    chromeToggle.listeners.click?.[0]?.({});
    expect(pageHeading.parentNode).toBe(dom.mainEl);
    layout = 'scrolled';
    readerView.updateSectionControls(session, {
      sectionIndex: 0,
      characterOffset: 0,
      sectionFraction: 0,
    });
    expect(dom.mainEl.classes.has('is-chrome-hidden')).toBe(false);
    expect(toolbarEl.contains(pageHeading)).toBe(true);

    // Returning to library restores #page-heading to mainEl and does not re-attach it when clearing chromeHidden
    readerView.resetForLibrary();
    expect(pageHeading.parentNode).toBe(dom.mainEl);
    expect(toolbarEl.contains(pageHeading)).toBe(false);
  });

  it('focuses #toc-heading when opening TOC on desktop, restores #toc-toggle on close, and keeps #page-jump-input focus for openPagesTab', () => {
    const dom = installStubDom({ width: 1280, height: 800 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('scrolled');
    readerView.bindKeyboardShortcuts(() => session);
    readerView.showSession(session);
    readerView.tocPanel.setPageList([{ label: '1', href: 'ch1.xhtml#p1' }]);

    const tocToggle = dom.elementsById.get('toc-toggle')!;
    const tocHeading = dom.elementsById.get('toc-heading')!;
    const pageJumpInput = dom.elementsById.get('page-jump-input')!;

    expect(tocHeading.tabIndex).toBe(-1);

    // 1. Direct setTocOpen(true) on desktop focuses #toc-heading
    readerView.setTocOpen(true);
    expect(readerView.isTocOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(tocHeading);

    // 2. Closing via Escape restores focus to #toc-toggle
    const escapeEvt = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escapeEvt.event);
    expect(escapeEvt.isDefaultPrevented()).toBe(true);
    expect(readerView.isTocOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(tocToggle);

    // 3. Opening and closing via #toc-toggle focuses #toc-heading and restores #toc-toggle
    tocToggle.listeners.click?.[0]?.({});
    expect(readerView.isTocOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(tocHeading);

    tocToggle.listeners.click?.[0]?.({});
    expect(readerView.isTocOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(tocToggle);

    // 4. openPagesTab still ends with focus on #page-jump-input
    readerView.openPagesTab?.();
    expect(readerView.isTocOpen()).toBe(true);
    expect(readerView.tocPanel.getActiveTab()).toBe('pages');
    expect(dom.getActiveElement()).toBe(pageJumpInput);
  });

  it('preserves bottom-sheet focus instead of focusing #toc-heading when opening TOC on narrow viewports', () => {
    const dom = installStubDom({ width: 390, height: 844 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('scrolled');
    readerView.showSession(session);

    const tocToggle = dom.elementsById.get('toc-toggle')!;
    const tocHeading = dom.elementsById.get('toc-heading')!;
    const bottomSheetRoot = dom.elementsById.get('reader-bottom-sheet')!;

    tocToggle.listeners.click?.[0]?.({});
    expect(readerView.isTocOpen()).toBe(true);
    expect(bottomSheetRoot.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(bottomSheetRoot);
    expect(dom.getActiveElement()).not.toBe(tocHeading);
  });

  it('buffers setPoliteAnnouncementsSuppressed on the lazy Who\'s who panel until opened and forwards later toggles', async () => {
    const dom = installStubDom({ width: 1280, height: 720 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('scrolled');
    readerView.showSession(session);

    // Suppress before the Who's who drawer has ever been opened (lazy panel not loaded yet)
    readerView.whosWhoPanel.setPoliteAnnouncementsSuppressed?.(true);

    // Open the drawer, triggering lazy load of the real Who's who panel
    readerView.setWhosWhoOpen(true);
    await vi.waitFor(() => {
      expect(dom.elementsById.get('whos-who-loading')).toBeDefined();
      expect(dom.elementsById.get('whos-who-ai-status')).toBeDefined();
    });

    const loadingEl = dom.elementsById.get('whos-who-loading')!;
    const aiStatusEl = dom.elementsById.get('whos-who-ai-status')!;
    expect(loadingEl.getAttribute('aria-live')).toBe('off');
    expect(aiStatusEl.getAttribute('aria-live')).toBe('off');

    // Subsequent toggle forwards directly to the loaded panel
    readerView.whosWhoPanel.setPoliteAnnouncementsSuppressed?.(false);
    expect(loadingEl.getAttribute('aria-live')).toBe('polite');
    expect(aiStatusEl.getAttribute('aria-live')).toBe('polite');
  });

  it('suppresses and restores all reader polite live regions via readerView.setPoliteAnnouncementsSuppressed, including resize updates and lazy Who\'s who', async () => {
    const dom = installStubDom({ width: 1280, height: 800 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated', false, 'ltr', 'landscape');
    readerView.showSession(session);

    const orientationBanner = dom.elementsById.get('orientation-hint-banner')!;
    const searchStatus = dom.elementsById.get('search-status')!;
    const aiModelListStatus = dom.elementsById.get('ai-model-list-status')!;
    const aiTestStatus = dom.elementsById.get('ai-test-status')!;
    const illustrationsModelListStatus = dom.elementsById.get('ai-illustrations-model-list-status')!;
    const illustrationsTestStatus = dom.elementsById.get('ai-illustrations-test-status')!;

    const allEagerRegions = [
      orientationBanner,
      searchStatus,
      aiModelListStatus,
      aiTestStatus,
      illustrationsModelListStatus,
      illustrationsTestStatus,
    ];

    for (const el of allEagerRegions) {
      expect(el.getAttribute('role')).toBe('status');
      expect(el.getAttribute('aria-live')).toBe('polite');
    }

    // Suppress via ReaderView before Who's who is opened
    readerView.setPoliteAnnouncementsSuppressed?.(true);

    for (const el of allEagerRegions) {
      expect(el.getAttribute('role')).toBe('status');
      expect(el.getAttribute('aria-live')).toBe('off');
    }

    // Window resize triggering syncOrientationHint still shows banner visually while keeping aria-live="off"
    dom.resizeWindow(600, 1000);
    expect(orientationBanner.hidden).toBe(false);
    expect(orientationBanner.getAttribute('aria-live')).toBe('off');

    // Opening lazy Who's who mid-speech starts with aria-live="off"
    readerView.setWhosWhoOpen(true);
    await vi.waitFor(() => {
      expect(dom.elementsById.get('whos-who-loading')).toBeDefined();
      expect(dom.elementsById.get('whos-who-ai-status')).toBeDefined();
    });

    const loadingEl = dom.elementsById.get('whos-who-loading')!;
    const aiStatusEl = dom.elementsById.get('whos-who-ai-status')!;
    expect(loadingEl.getAttribute('aria-live')).toBe('off');
    expect(aiStatusEl.getAttribute('aria-live')).toBe('off');

    // Restoring suppression via ReaderView returns all eight reader-owned regions to "polite"
    readerView.setPoliteAnnouncementsSuppressed?.(false);
    for (const el of [...allEagerRegions, loadingEl, aiStatusEl]) {
      expect(el.getAttribute('role')).toBe('status');
      expect(el.getAttribute('aria-live')).toBe('polite');
    }
  });

  it('hides #reader-chrome-toggle while any modal dialog is open in paginated mode and restores it on close', () => {
    const dom = installStubDom({ width: 1280, height: 720 });
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'paginated', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });

    const session = createFakeSession('paginated');
    readerView.showSession(session);
    const chromeToggle = dom.elementsById.get('reader-chrome-toggle')!;
    expect(chromeToggle.hidden).toBe(false);

    // 1. Footnote dialog hides #reader-chrome-toggle and restores it on close
    readerView.showFootnote({
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'A note about the harbor.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    expect(chromeToggle.hidden).toBe(true);
    readerView.closeFootnote({ restoreFocus: true });
    expect(chromeToggle.hidden).toBe(false);

    // 2. External link dialog hides #reader-chrome-toggle and restores it on close
    readerView.showExternalLink({
      url: 'https://example.com/harbor',
      kind: 'web',
      restoreFocus: () => true,
    });
    expect(chromeToggle.hidden).toBe(true);
    readerView.closeExternalLink({ restoreFocus: true });
    expect(chromeToggle.hidden).toBe(false);

    // 3. Illustration dialog hides #reader-chrome-toggle and restores it on close
    readerView.showIllustration?.({
      sectionTitle: 'Chapter 1',
      altText: 'Harbor bells at dusk',
      passage: 'The harbor bells rang softly.',
      provider: 'fixture',
      model: 'fixture-v1',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(chromeToggle.hidden).toBe(true);
    readerView.closeIllustration?.({ restoreFocus: false });
    expect(chromeToggle.hidden).toBe(false);

    // 4. Switching directly from one modal dialog to another keeps #reader-chrome-toggle hidden until closed
    readerView.showFootnote({
      label: 'Footnote 2',
      paragraphs: [[{ type: 'text', text: 'Second note.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    expect(chromeToggle.hidden).toBe(true);
    readerView.showExternalLink({
      url: 'https://example.com/harbor-2',
      kind: 'web',
      restoreFocus: () => true,
    });
    expect(chromeToggle.hidden).toBe(true);
    readerView.closeExternalLink({ restoreFocus: false });
    expect(chromeToggle.hidden).toBe(false);

    // 5. When chrome was explicitly hidden ("Show controls"), opening a dialog hides the toggle and closing restores it
    chromeToggle.listeners.click?.[0]?.({});
    expect(chromeToggle.hidden).toBe(false);
    expect(chromeToggle.textContent).toBe('Show controls');
    readerView.showFootnote({
      label: 'Footnote 3',
      paragraphs: [[{ type: 'text', text: 'Third note.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    expect(chromeToggle.hidden).toBe(true);
    readerView.closeFootnote({ restoreFocus: false });
    expect(chromeToggle.hidden).toBe(false);
    expect(chromeToggle.textContent).toBe('Show controls');
  });

  it('closes the mobile bottom sheet before opening #illustration-dialog and restores focus to #whos-who-toggle on Escape', async () => {
    const dom = installStubDom({ width: 390, height: 844 });
    const onDiscardIllustration = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
      onDiscardIllustration,
    });

    const session = createFakeSession('scrolled');
    readerView.showSession(session);
    readerView.bindKeyboardShortcuts(() => session);

    const bottomSheetRoot = dom.elementsById.get('reader-bottom-sheet')!;
    const placeholderDialog = dom.elementsById.get('illustration-dialog')!;
    const whosWhoToggle = dom.elementsById.get('whos-who-toggle')!;

    readerView.setWhosWhoOpen(true);
    expect(readerView.isWhosWhoOpen()).toBe(true);
    expect(bottomSheetRoot.hidden).toBe(false);
    expect(placeholderDialog.getAttribute('inert')).toBe('');

    readerView.showIllustration?.({
      savedId: 'saved-1',
      sectionTitle: 'Chapter 1',
      altText: 'Harbor lantern at dusk',
      passage: 'A brass lantern glowed above the skiff.',
      provider: 'fixture',
      model: 'fixture-v1',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });

    expect(bottomSheetRoot.hidden).toBe(true);
    expect(readerView.isWhosWhoOpen()).toBe(false);
    expect(readerView.isIllustrationOpen?.()).toBe(true);
    expect(placeholderDialog.getAttribute('inert')).toBeNull();

    await vi.waitFor(() => {
      const dialogEl = dom.elementsById.get('illustration-dialog')!;
      expect(dialogEl.hidden).toBe(false);
      expect(dialogEl.getAttribute('inert')).toBeNull();
      expect(dom.getActiveElement()).toBe(dialogEl);
    });

    const escapeEvent = makeKeyEvent({ key: 'Escape' });
    readerView.handleContentKeydown(escapeEvent.event);
    expect(escapeEvent.isDefaultPrevented()).toBe(true);
    expect(readerView.isIllustrationOpen?.()).toBe(false);
    expect(onDiscardIllustration).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(whosWhoToggle);
  });

  it('closes the mobile bottom sheet before opening #footnote-dialog or #external-link-dialog and leaves docked Who\'s who open on desktop', () => {
    const mobileDom = installStubDom({ width: 390, height: 844 });
    const mobileReaderView = createReaderView(mobileDom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });
    mobileReaderView.showSession(createFakeSession('scrolled'));

    const mobileSheet = mobileDom.elementsById.get('reader-bottom-sheet')!;
    const footnoteDialog = mobileDom.elementsById.get('footnote-dialog')!;
    const externalLinkDialog = mobileDom.elementsById.get('external-link-dialog')!;

    mobileReaderView.setWhosWhoOpen(true);
    expect(mobileSheet.hidden).toBe(false);
    expect(footnoteDialog.getAttribute('inert')).toBe('');

    mobileReaderView.showFootnote({
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'Harbor note.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    expect(mobileSheet.hidden).toBe(true);
    expect(footnoteDialog.getAttribute('inert')).toBeNull();
    expect(mobileDom.getActiveElement()).toBe(footnoteDialog);
    mobileReaderView.closeFootnote({ restoreFocus: false });

    mobileReaderView.setWhosWhoOpen(true);
    expect(mobileSheet.hidden).toBe(false);
    expect(externalLinkDialog.getAttribute('inert')).toBe('');

    mobileReaderView.showExternalLink({
      url: 'https://example.org/harbor',
      kind: 'web',
      restoreFocus: () => true,
    });
    expect(mobileSheet.hidden).toBe(true);
    expect(externalLinkDialog.getAttribute('inert')).toBeNull();
    expect(mobileDom.getActiveElement()).toBe(externalLinkDialog);
    mobileReaderView.closeExternalLink({ restoreFocus: false });

    // Desktop: Who's who is docked (not in bottom sheet), so opening an illustration keeps it open
    const desktopDom = installStubDom({ width: 1280, height: 720 });
    const desktopReaderView = createReaderView(desktopDom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });
    desktopReaderView.showSession(createFakeSession('scrolled'));
    desktopReaderView.setWhosWhoOpen(true);
    expect(desktopReaderView.isWhosWhoOpen()).toBe(true);

    desktopReaderView.showIllustration?.({
      savedId: 'saved-2',
      sectionTitle: 'Chapter 1',
      altText: 'Harbor pier',
      passage: 'Evening fog rolled over the harbor.',
      provider: 'fixture',
      model: 'fixture-v1',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(desktopReaderView.isWhosWhoOpen()).toBe(true);
    expect(desktopReaderView.isIllustrationOpen?.()).toBe(true);
  });

  it('marks background siblings inert for modal dialogs, preserves pre-existing inert and live regions, and restores on close and resetForLibrary', () => {
    const dom = installStubDom({ width: 1280, height: 720 });
    const statusBar = document.createElement('div') as unknown as StubElement;
    statusBar.id = 'status-bar';
    const errorRegion = document.createElement('div') as unknown as StubElement;
    errorRegion.id = 'error-region';
    errorRegion.setAttribute('role', 'alert');
    const preInertSibling = document.createElement('div') as unknown as StubElement;
    preInertSibling.id = 'pre-inert-sibling';
    preInertSibling.setAttribute('inert', '');
    dom.mainEl.append(statusBar, errorRegion, preInertSibling);

    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
    });
    readerView.showSession(createFakeSession('scrolled'));

    const toolbarRoot = readerView.toolbar.root as unknown as StubElement;
    const footnoteRoot = dom.elementsById.get('footnote-dialog')!;
    const externalLinkRoot = dom.elementsById.get('external-link-dialog')!;
    const orientationBanner = dom.elementsById.get('orientation-hint-banner')!;

    // 1. Opening #footnote-dialog marks toolbar/siblings inert while excluding dialog and live regions
    readerView.showFootnote({
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'Note text.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    expect(toolbarRoot.getAttribute('inert')).toBe('');
    expect(externalLinkRoot.getAttribute('inert')).toBe('');
    expect(footnoteRoot.getAttribute('inert')).toBeNull();
    expect(statusBar.getAttribute('inert')).toBeNull();
    expect(errorRegion.getAttribute('inert')).toBeNull();
    expect(orientationBanner.getAttribute('inert')).toBeNull();
    expect(preInertSibling.getAttribute('inert')).toBe('');

    // 2. Switching directly to #external-link-dialog restores and re-applies inert without corrupting prevInert
    readerView.showExternalLink({
      url: 'https://example.org/test',
      kind: 'web',
      restoreFocus: () => true,
    });
    expect(toolbarRoot.getAttribute('inert')).toBe('');
    expect(footnoteRoot.getAttribute('inert')).toBe('');
    expect(externalLinkRoot.getAttribute('inert')).toBeNull();

    // 3. Closing restores non-inert siblings while preserving pre-existing inert
    readerView.closeExternalLink({ restoreFocus: false });
    expect(toolbarRoot.getAttribute('inert')).toBeNull();
    expect(footnoteRoot.getAttribute('inert')).toBeNull();
    expect(externalLinkRoot.getAttribute('inert')).toBeNull();
    expect(preInertSibling.getAttribute('inert')).toBe('');

    // 4. Opening #illustration-dialog and tearing down via resetForLibrary restores inert cleanly
    readerView.showIllustration?.({
      sectionTitle: 'Chapter 1',
      altText: 'Harbor lantern',
      passage: 'A lantern glowed.',
      provider: 'fixture',
      model: 'fixture-v1',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(toolbarRoot.getAttribute('inert')).toBe('');
    readerView.resetForLibrary();
    expect(toolbarRoot.getAttribute('inert')).toBeNull();
    expect(preInertSibling.getAttribute('inert')).toBe('');
  });

  it('gates global reader shortcuts while any modal dialog is open and restores them after Escape', () => {
    const dom = installStubDom({ width: 1280, height: 720 });
    const onOpenPageJumpShortcut = vi.fn();
    const onToggleBookmark = vi.fn();
    const onQuickHighlight = vi.fn();
    const onDiscardIllustration = vi.fn();
    const readerView = createReaderView(dom.mainEl as unknown as HTMLElement, 'scrolled', {
      onBackToLibrary: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onSelectTocItem: vi.fn(),
      onOpenPageJumpShortcut,
      onToggleBookmark,
      onQuickHighlight,
      onDiscardIllustration,
    });
    const session = createFakeSession('scrolled');
    readerView.showSession(session);
    readerView.bindKeyboardShortcuts(() => session);

    const assertShortcutsBlocked = () => {
      const ctrlF = makeKeyEvent({ key: 'f', ctrlKey: true });
      readerView.handleContentKeydown(ctrlF.event);
      expect(ctrlF.isDefaultPrevented()).toBe(false);
      expect(readerView.isSearchOpen()).toBe(false);

      const altShiftW = makeKeyEvent({ key: 'W', code: 'KeyW', altKey: true, shiftKey: true });
      readerView.handleContentKeydown(altShiftW.event);
      expect(altShiftW.isDefaultPrevented()).toBe(false);
      expect(readerView.isWhosWhoOpen()).toBe(false);

      const altG = makeKeyEvent({ key: 'g', code: 'KeyG', altKey: true });
      readerView.handleContentKeydown(altG.event);
      expect(altG.isDefaultPrevented()).toBe(false);
      expect(onOpenPageJumpShortcut).not.toHaveBeenCalled();

      const altShiftB = makeKeyEvent({ key: 'B', code: 'KeyB', altKey: true, shiftKey: true });
      readerView.handleContentKeydown(altShiftB.event);
      expect(altShiftB.isDefaultPrevented()).toBe(false);
      expect(readerView.isNotesOpen()).toBe(false);

      const altShiftH = makeKeyEvent({ key: 'H', code: 'KeyH', altKey: true, shiftKey: true });
      readerView.handleContentKeydown(altShiftH.event);
      expect(altShiftH.isDefaultPrevented()).toBe(false);
      expect(readerView.isNotesOpen()).toBe(false);
    };

    // 1. Footnote modal open
    readerView.showFootnote({
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'Note text.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    assertShortcutsBlocked();
    readerView.handleContentKeydown(makeKeyEvent({ key: 'Escape' }).event);
    expect(readerView.isFootnoteOpen()).toBe(false);

    // 2. External link modal open
    readerView.showExternalLink({
      url: 'https://example.org',
      kind: 'web',
      restoreFocus: () => true,
    });
    assertShortcutsBlocked();
    readerView.handleContentKeydown(makeKeyEvent({ key: 'Escape' }).event);
    expect(readerView.isExternalLinkOpen()).toBe(false);

    // 3. Illustration modal open
    readerView.showIllustration?.({
      sectionTitle: 'Chapter 1',
      altText: 'Harbor lantern',
      passage: 'A lantern glowed.',
      provider: 'fixture',
      model: 'fixture-v1',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    assertShortcutsBlocked();
    readerView.handleContentKeydown(makeKeyEvent({ key: 'Escape' }).event);
    expect(readerView.isIllustrationOpen?.()).toBe(false);

    // 4. Shortcuts work again once no modal is open
    const ctrlFAfter = makeKeyEvent({ key: 'f', ctrlKey: true });
    readerView.handleContentKeydown(ctrlFAfter.event);
    expect(ctrlFAfter.isDefaultPrevented()).toBe(true);
    expect(readerView.isSearchOpen()).toBe(true);
  });
});

