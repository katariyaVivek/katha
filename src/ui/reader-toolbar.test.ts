import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReaderToolbar } from './reader-toolbar';

interface StubElement {
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  value: string;
  htmlFor: string;
  disabled: boolean;
  hidden?: boolean;
  tabIndex?: number;
  parentNode: StubElement | null;
  readonly children: StubElement[];
  readonly attributes: Record<string, string>;
  readonly listeners: Record<string, Array<(event?: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: StubElement[]): void;
  contains(node: unknown): boolean;
  addEventListener(event: string, listener: (event?: unknown) => void): void;
  focus(): void;
  click(): void;
}

function installStubDocument(): {
  readonly elementsById: Map<string, StubElement>;
  getActiveElement(): StubElement | null;
  setActiveElement(el: StubElement | null): void;
} {
  const elementsById = new Map<string, StubElement>();
  let activeElement: StubElement | null = null;

  const stubDocument = {
    get activeElement(): StubElement | null {
      return activeElement;
    },
    createElement(tag: string): StubElement {
      let id = '';
      let disabled = false;
      let ownText = '';
      const el: StubElement = {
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
        get textContent(): string {
          if (el.children.length > 0) {
            return el.children.map((child) => child.textContent).join('');
          }
          return ownText;
        },
        set textContent(nextText: string) {
          ownText = nextText;
          el.children.length = 0;
        },
        value: '',
        htmlFor: '',
        parentNode: null,
        get disabled(): boolean {
          return disabled;
        },
        set disabled(nextDisabled: boolean) {
          disabled = nextDisabled;
          if (disabled && activeElement === el) {
            // Simulate browser dropping focus to body when focused control is disabled
            activeElement = null;
          }
        },
        children: [],
        attributes: {},
        listeners: {},
        setAttribute(name: string, value: string): void {
          el.attributes[name] = value;
        },
        getAttribute(name: string): string | null {
          return name in el.attributes ? (el.attributes[name] ?? null) : null;
        },
        removeAttribute(name: string): void {
          delete el.attributes[name];
        },
        append(...nodes: StubElement[]): void {
          for (const node of nodes) {
            if (node.parentNode) {
              const idx = node.parentNode.children.indexOf(node);
              if (idx >= 0) {
                node.parentNode.children.splice(idx, 1);
              }
            }
            node.parentNode = el;
            el.children.push(node);
          }
        },
        contains(node: unknown): boolean {
          let cursor = node as StubElement | null;
          while (cursor) {
            if (cursor === el) {
              return true;
            }
            cursor = cursor.parentNode ?? null;
          }
          return false;
        },
        addEventListener(event: string, listener: (event?: unknown) => void): void {
          (el.listeners[event] ??= []).push(listener);
        },
        focus(): void {
          if (!disabled) {
            activeElement = el;
          }
        },
        click(): void {
          for (const fn of el.listeners.click ?? []) {
            fn();
          }
        },
      };
      return el;
    },
  };

  vi.stubGlobal('document', stubDocument);

  return {
    elementsById,
    getActiveElement: () => activeElement,
    setActiveElement: (el: StubElement | null) => {
      activeElement = el;
    },
  };
}

describe('ReaderToolbar.updateNavigationState focus transfer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('moves focus from #next-section to #prev-section when reaching the last section', () => {
    const dom = installStubDocument();
    const onFallback = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onNavigationFocusFallback: onFallback,
    });

    const prevButton = dom.elementsById.get('prev-section')!;
    const nextButton = dom.elementsById.get('next-section')!;

    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 2,
      paginated: false,
      atFirstSection: true,
      atLastSection: false,
    });

    nextButton.focus();
    expect(dom.getActiveElement()).toBe(nextButton);

    toolbar.updateNavigationState({
      currentSection: 2,
      totalSections: 2,
      paginated: false,
      atFirstSection: false,
      atLastSection: true,
    });

    expect(nextButton.disabled).toBe(true);
    expect(prevButton.disabled).toBe(false);
    expect(dom.getActiveElement()).toBe(prevButton);
    expect(onFallback).not.toHaveBeenCalled();

    // Repeated call (e.g., relocate + promise resolution) is a no-op for focus
    toolbar.updateNavigationState({
      currentSection: 2,
      totalSections: 2,
      paginated: false,
      atFirstSection: false,
      atLastSection: true,
    });
    expect(dom.getActiveElement()).toBe(prevButton);
  });

  it('moves focus from #prev-section to #next-section when returning to the first section', () => {
    const dom = installStubDocument();
    const onFallback = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onNavigationFocusFallback: onFallback,
    });

    const prevButton = dom.elementsById.get('prev-section')!;
    const nextButton = dom.elementsById.get('next-section')!;

    toolbar.updateNavigationState({
      currentSection: 2,
      totalSections: 2,
      paginated: false,
      atFirstSection: false,
      atLastSection: true,
    });

    prevButton.focus();
    expect(dom.getActiveElement()).toBe(prevButton);

    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 2,
      paginated: false,
      atFirstSection: true,
      atLastSection: false,
    });

    expect(prevButton.disabled).toBe(true);
    expect(nextButton.disabled).toBe(false);
    expect(dom.getActiveElement()).toBe(nextButton);
    expect(onFallback).not.toHaveBeenCalled();
  });

  it('calls onNavigationFocusFallback when both section buttons become disabled', () => {
    const dom = installStubDocument();
    const onFallback = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onNavigationFocusFallback: onFallback,
    });

    const prevButton = dom.elementsById.get('prev-section')!;
    const nextButton = dom.elementsById.get('next-section')!;

    nextButton.focus();
    expect(dom.getActiveElement()).toBe(nextButton);

    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 1,
      paginated: false,
      atFirstSection: true,
      atLastSection: true,
    });

    expect(prevButton.disabled).toBe(true);
    expect(nextButton.disabled).toBe(true);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it('does not move focus when neither section button is focused', () => {
    const dom = installStubDocument();
    const onFallback = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onNavigationFocusFallback: onFallback,
    });

    const backButton = dom.elementsById.get('back-to-library')!;
    backButton.focus();

    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 2,
      paginated: false,
      atFirstSection: true,
      atLastSection: false,
    });

    expect(dom.getActiveElement()).toBe(backButton);
    expect(onFallback).not.toHaveBeenCalled();
  });

  it('disables Previous page at atStart and Next page at atEnd in paginated mode and transfers focus', () => {
    const dom = installStubDocument();
    const onFallback = vi.fn();
    const toolbar = createReaderToolbar('paginated', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onNavigationFocusFallback: onFallback,
    });

    const prevButton = dom.elementsById.get('prev-section')!;
    const nextButton = dom.elementsById.get('next-section')!;

    // At book start in paginated mode: Previous page disabled, Next page enabled
    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 2,
      paginated: true,
      atFirstSection: true,
      atLastSection: false,
      atStart: true,
      atEnd: false,
    });
    expect(prevButton.textContent).toBe('Previous page');
    expect(nextButton.textContent).toBe('Next page');
    expect(prevButton.disabled).toBe(true);
    expect(nextButton.disabled).toBe(false);

    // Mid-chapter inside section 1: both buttons enabled even though atFirstSection is true
    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 2,
      paginated: true,
      atFirstSection: true,
      atLastSection: false,
      atStart: false,
      atEnd: false,
    });
    expect(prevButton.disabled).toBe(false);
    expect(nextButton.disabled).toBe(false);

    // Focus Next page and reach book end -> Next page disables and focus transfers to Previous page
    nextButton.focus();
    expect(dom.getActiveElement()).toBe(nextButton);
    toolbar.updateNavigationState({
      currentSection: 2,
      totalSections: 2,
      paginated: true,
      atFirstSection: false,
      atLastSection: true,
      atStart: false,
      atEnd: true,
    });
    expect(nextButton.disabled).toBe(true);
    expect(prevButton.disabled).toBe(false);
    expect(dom.getActiveElement()).toBe(prevButton);
    expect(onFallback).not.toHaveBeenCalled();

    // Focus Previous page on a single-page book (both atStart and atEnd) -> invokes fallback
    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 1,
      paginated: true,
      atFirstSection: true,
      atLastSection: true,
      atStart: true,
      atEnd: true,
    });
    expect(prevButton.disabled).toBe(true);
    expect(nextButton.disabled).toBe(true);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it('exposes #search-toggle with aria-controls="search-panel", aria-expanded toggling, and focus helper', () => {
    const dom = installStubDocument();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onToggleSearch: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const searchToggle = dom.elementsById.get('search-toggle');
    expect(searchToggle).toBeDefined();
    expect(searchToggle?.textContent).toBe('Search');
    expect(searchToggle?.attributes['aria-expanded']).toBe('false');
    expect(searchToggle?.attributes['aria-controls']).toBe('search-panel');

    toolbar.setSearchExpanded(true);
    expect(searchToggle?.attributes['aria-expanded']).toBe('true');

    toolbar.setSearchExpanded(false);
    expect(searchToggle?.attributes['aria-expanded']).toBe('false');

    toolbar.focusSearchToggle();
    expect(dom.getActiveElement()).toBe(searchToggle);
  });

  it('exposes #bookmark-toggle and #notes-toggle with ARIA states, callbacks, and focus helpers', () => {
    const dom = installStubDocument();
    const onToggleBookmark = vi.fn();
    const onToggleNotes = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onToggleBookmark,
      onToggleNotes,
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const bookmarkToggle = dom.elementsById.get('bookmark-toggle');
    const notesToggle = dom.elementsById.get('notes-toggle');
    expect(bookmarkToggle?.textContent).toBe('Bookmark');
    expect(bookmarkToggle?.attributes['aria-pressed']).toBe('false');
    expect(notesToggle?.textContent).toBe('Notes');
    expect(notesToggle?.attributes['aria-expanded']).toBe('false');
    expect(notesToggle?.attributes['aria-controls']).toBe('notes-panel');

    toolbar.setBookmarked(true);
    expect(bookmarkToggle?.attributes['aria-pressed']).toBe('true');
    toolbar.setBookmarked(false);
    expect(bookmarkToggle?.attributes['aria-pressed']).toBe('false');

    toolbar.setNotesExpanded(true);
    expect(notesToggle?.attributes['aria-expanded']).toBe('true');
    toolbar.setNotesExpanded(false);
    expect(notesToggle?.attributes['aria-expanded']).toBe('false');

    bookmarkToggle?.listeners.click?.[0]?.();
    notesToggle?.listeners.click?.[0]?.();
    expect(onToggleBookmark).toHaveBeenCalledTimes(1);
    expect(onToggleNotes).toHaveBeenCalledTimes(1);

    toolbar.focusBookmarkToggle();
    expect(dom.getActiveElement()).toBe(bookmarkToggle);
    toolbar.focusNotesToggle();
    expect(dom.getActiveElement()).toBe(notesToggle);
  });

  it('implements WAI-ARIA menu button pattern on #more-menu-button and #reader-more-menu', () => {
    const dom = installStubDocument();
    const onToggleSettings = vi.fn();
    const onLayoutChange = vi.fn();
    const onIllustrateScene = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onToggleSettings,
      onLayoutChange,
      onIllustrateScene,
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const moreBtn = dom.elementsById.get('more-menu-button')!;
    const moreMenu = dom.elementsById.get('reader-more-menu')!;
    const settingsItem = dom.elementsById.get('typography-toggle')!;
    const scrolledRadio = dom.elementsById.get('layout-scrolled')!;
    const paginatedRadio = dom.elementsById.get('layout-paginated')!;
    const illustrateItem = dom.elementsById.get('illustrate-scene-button')!;

    expect(moreBtn.attributes['aria-haspopup']).toBe('menu');
    expect(moreBtn.attributes['aria-expanded']).toBe('false');
    expect(moreBtn.attributes['aria-controls']).toBe('reader-more-menu');
    expect(moreMenu.attributes.role).toBe('menu');
    expect(moreMenu.hidden).toBe(true);
    expect(scrolledRadio.attributes['aria-checked']).toBe('true');
    expect(paginatedRadio.attributes['aria-checked']).toBe('false');
    expect(illustrateItem.attributes['aria-disabled']).toBe('true');

    // ArrowDown on button opens menu and focuses first visible item (Reading settings)
    moreBtn.listeners.keydown?.[0]?.({ key: 'ArrowDown', preventDefault: vi.fn() });
    expect(toolbar.isMoreMenuOpen()).toBe(true);
    expect(moreBtn.attributes['aria-expanded']).toBe('true');
    expect(moreMenu.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(settingsItem);

    // ArrowDown moves through Scrolled -> Paginated -> Illustrate -> wraps to Reading settings
    moreMenu.listeners.keydown?.[0]?.({ key: 'ArrowDown', preventDefault: vi.fn() });
    expect(dom.getActiveElement()).toBe(scrolledRadio);
    moreMenu.listeners.keydown?.[0]?.({ key: 'ArrowDown', preventDefault: vi.fn() });
    expect(dom.getActiveElement()).toBe(paginatedRadio);

    // Enter selects Paginated, closes menu, restores focus to More button
    moreMenu.listeners.keydown?.[0]?.({ key: 'Enter', preventDefault: vi.fn() });
    expect(onLayoutChange).toHaveBeenCalledWith('paginated');
    expect(paginatedRadio.attributes['aria-checked']).toBe('true');
    expect(scrolledRadio.attributes['aria-checked']).toBe('false');
    expect(toolbar.isMoreMenuOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(moreBtn);

    // ArrowUp on button opens menu and focuses last visible item (Illustrate this scene)
    moreBtn.listeners.keydown?.[0]?.({ key: 'ArrowUp', preventDefault: vi.fn() });
    expect(dom.getActiveElement()).toBe(illustrateItem);

    // Pressing Enter while disabled does not invoke callback
    moreMenu.listeners.keydown?.[0]?.({ key: 'Enter', preventDefault: vi.fn() });
    expect(onIllustrateScene).not.toHaveBeenCalled();

    // Home focuses first item, Escape closes and returns focus to More button
    moreMenu.listeners.keydown?.[0]?.({ key: 'Home', preventDefault: vi.fn() });
    expect(dom.getActiveElement()).toBe(settingsItem);
    moreMenu.listeners.keydown?.[0]?.({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() });
    expect(toolbar.isMoreMenuOpen()).toBe(false);
    expect(dom.getActiveElement()).toBe(moreBtn);
  });

  it('exposes #read-aloud-toggle with idle, playing, and paused states and focus helper', () => {
    const dom = installStubDocument();
    const onToggleReadAloud = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onToggleReadAloud,
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const readAloudToggle = dom.elementsById.get('read-aloud-toggle');
    expect(readAloudToggle).toBeDefined();
    expect(readAloudToggle?.type).toBe('button');
    expect(readAloudToggle?.className).toContain('button');
    expect(readAloudToggle?.textContent).toBe('Read aloud');
    expect(readAloudToggle?.attributes['aria-pressed']).toBe('false');

    toolbar.setReadAloudState('playing');
    expect(readAloudToggle?.textContent).toBe('Pause read aloud');
    expect(readAloudToggle?.attributes['aria-pressed']).toBe('true');

    toolbar.setReadAloudState('paused');
    expect(readAloudToggle?.textContent).toBe('Resume read aloud');
    expect(readAloudToggle?.attributes['aria-pressed']).toBe('mixed');

    toolbar.setReadAloudState('idle');
    expect(readAloudToggle?.textContent).toBe('Read aloud');
    expect(readAloudToggle?.attributes['aria-pressed']).toBe('false');

    toolbar.focusReadAloudToggle();
    expect(dom.getActiveElement()).toBe(readAloudToggle);
  });

  it('hides fixed-layout zoom controls by default and steps, clamps, and transfers focus when visible', () => {
    const dom = installStubDocument();
    const onZoomChange = vi.fn();
    const toolbar = createReaderToolbar('paginated', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onZoomChange,
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const zoomGroup = dom.elementsById.get('fxl-zoom-group')!;
    const zoomOut = dom.elementsById.get('fxl-zoom-out')!;
    const zoomReset = dom.elementsById.get('fxl-zoom-reset')!;
    const zoomFitWidth = dom.elementsById.get('fxl-zoom-fit-width')!;
    const zoomIn = dom.elementsById.get('fxl-zoom-in')!;
    const zoomValue = dom.elementsById.get('fxl-zoom-value')!;

    expect(zoomGroup.hidden).toBe(true);
    expect(zoomOut.disabled).toBe(true);
    expect(zoomIn.disabled).toBe(true);

    toolbar.setZoomVisible(true);
    toolbar.setZoomValue('fit-page');
    expect(zoomGroup.hidden).toBe(false);
    expect(zoomOut.disabled).toBe(false);
    expect(zoomIn.disabled).toBe(false);
    expect(zoomReset.attributes['aria-pressed']).toBe('true');
    expect(zoomFitWidth.attributes['aria-pressed']).toBe('false');
    expect(zoomValue.textContent).toBe('Fit page');

    // Stepping from fit-page uses 1.0 baseline -> 1.25 on Zoom in
    zoomIn.listeners.click?.[0]?.();
    expect(onZoomChange).toHaveBeenLastCalledWith(1.25);

    toolbar.setZoomValue(1.25);
    expect(zoomValue.textContent).toBe('125%');
    expect(zoomReset.attributes['aria-pressed']).toBe('false');

    // Fit width button
    zoomFitWidth.listeners.click?.[0]?.();
    expect(onZoomChange).toHaveBeenLastCalledWith('fit-width');
    toolbar.setZoomValue('fit-width');
    expect(zoomValue.textContent).toBe('Fit width');
    expect(zoomFitWidth.attributes['aria-pressed']).toBe('true');

    // Stepping down from fit-width uses 1.0 baseline -> 0.75 on Zoom out
    zoomOut.listeners.click?.[0]?.();
    expect(onZoomChange).toHaveBeenLastCalledWith(0.75);

    // Reaching min bound (0.5) disables Zoom out and transfers focus to Zoom in
    toolbar.setZoomValue(0.75);
    zoomOut.focus();
    expect(dom.getActiveElement()).toBe(zoomOut);
    toolbar.setZoomValue(0.5);
    expect(zoomOut.disabled).toBe(true);
    expect(zoomIn.disabled).toBe(false);
    expect(dom.getActiveElement()).toBe(zoomIn);

    // Reaching max bound (3.0) disables Zoom in and transfers focus to Zoom out
    zoomIn.focus();
    toolbar.setZoomValue(3.0);
    expect(zoomIn.disabled).toBe(true);
    expect(zoomOut.disabled).toBe(false);
    expect(dom.getActiveElement()).toBe(zoomOut);

    // Fit page reset button
    zoomReset.listeners.click?.[0]?.();
    expect(onZoomChange).toHaveBeenLastCalledWith('fit-page');

    // Hiding zoom group (e.g., reflowable book) hides and disables controls
    toolbar.setZoomVisible(false);
    expect(zoomGroup.hidden).toBe(true);
    expect(zoomOut.disabled).toBe(true);
    expect(zoomIn.disabled).toBe(true);
  });
});

describe('ReaderToolbar mobile floating bar', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubMatchMedia(initialMatches: Record<string, boolean>): {
    setMatches(query: string, matches: boolean): void;
  } {
    const states = new Map<string, boolean>(Object.entries(initialMatches));
    const listeners = new Map<string, Array<(event: { matches: boolean }) => void>>();

    vi.stubGlobal('window', {
      matchMedia(query: string) {
        return {
          get matches() {
            return states.get(query) ?? false;
          },
          addEventListener(_event: string, listener: (event: { matches: boolean }) => void) {
            (listeners.get(query) ?? (() => {
              const arr: Array<(event: { matches: boolean }) => void> = [];
              listeners.set(query, arr);
              return arr;
            })()).push(listener);
          },
        };
      },
    });

    return {
      setMatches(query: string, matches: boolean) {
        states.set(query, matches);
        for (const fn of listeners.get(query) ?? []) {
          fn({ matches });
        }
      },
    };
  }

  it('reparents main actions into #reader-floating-bar in mobile mode, supports roving tabindex + arrow keys, and restores desktop order', () => {
    const dom = installStubDocument();
    const mql = stubMatchMedia({
      '(max-width: 56rem)': true,
      '(max-width: 699px), (max-height: 30rem)': true,
    });
    const onMobileModeChange = vi.fn();

    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onMobileModeChange,
    });

    const floatingBar = dom.elementsById.get('reader-floating-bar')!;
    const tocBtn = dom.elementsById.get('toc-toggle')!;
    const searchBtn = dom.elementsById.get('search-toggle')!;
    const whosWhoBtn = dom.elementsById.get('whos-who-toggle')!;
    const readAloudBtn = dom.elementsById.get('read-aloud-toggle')!;
    const moreBtn = dom.elementsById.get('more-menu-button')!;
    const moreMenu = dom.elementsById.get('reader-more-menu')!;

    expect(toolbar.isMobileMode()).toBe(true);
    expect(floatingBar.hidden).toBe(false);
    expect(floatingBar.getAttribute('role')).toBe('toolbar');
    expect(floatingBar.getAttribute('aria-label')).toBe('Reader actions');

    // Floating bar holds TOC, Search, Who's who, Read aloud, and More container in order
    expect(tocBtn.parentNode).toBe(floatingBar);
    expect(searchBtn.parentNode).toBe(floatingBar);
    expect(whosWhoBtn.parentNode).toBe(floatingBar);
    expect(readAloudBtn.parentNode).toBe(floatingBar);
    expect(moreBtn.parentNode?.parentNode).toBe(floatingBar);

    // Roving tabindex initialized: first button = 0, others = -1
    expect(tocBtn.tabIndex).toBe(0);
    expect(searchBtn.tabIndex).toBe(-1);
    expect(whosWhoBtn.tabIndex).toBe(-1);
    expect(readAloudBtn.tabIndex).toBe(-1);
    expect(moreBtn.tabIndex).toBe(-1);

    const dispatchKey = (key: string, target: unknown): { prevented: boolean } => {
      let prevented = false;
      const event = {
        key,
        target,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {},
      };
      for (const fn of floatingBar.listeners.keydown ?? []) {
        fn(event);
      }
      return { prevented };
    };

    tocBtn.focus();
    expect(dispatchKey('ArrowRight', tocBtn).prevented).toBe(true);
    expect(dom.getActiveElement()).toBe(searchBtn);
    expect(searchBtn.tabIndex).toBe(0);
    expect(tocBtn.tabIndex).toBe(-1);

    expect(dispatchKey('End', searchBtn).prevented).toBe(true);
    expect(dom.getActiveElement()).toBe(moreBtn);
    expect(moreBtn.tabIndex).toBe(0);

    expect(dispatchKey('ArrowRight', moreBtn).prevented).toBe(true);
    expect(dom.getActiveElement()).toBe(tocBtn);

    expect(dispatchKey('ArrowLeft', tocBtn).prevented).toBe(true);
    expect(dom.getActiveElement()).toBe(moreBtn);

    expect(dispatchKey('Home', moreBtn).prevented).toBe(true);
    expect(dom.getActiveElement()).toBe(tocBtn);

    // Key events originating inside the open More menu must be ignored by toolbar roving nav
    const layoutItem = dom.elementsById.get('layout-scrolled')!;
    expect(moreMenu.contains(layoutItem)).toBe(true);
    layoutItem.focus();
    expect(dispatchKey('ArrowRight', layoutItem).prevented).toBe(false);
    expect(dom.getActiveElement()).toBe(layoutItem);

    // Exiting mobile mode restores controls to desktop top bar and clears roving tabindex
    mql.setMatches('(max-width: 699px), (max-height: 30rem)', false);
    mql.setMatches('(max-width: 56rem)', false);
    expect(onMobileModeChange).toHaveBeenCalledWith(false);
    expect(toolbar.isMobileMode()).toBe(false);
    expect(floatingBar.hidden).toBe(true);
    expect(tocBtn.parentNode).not.toBe(floatingBar);
    expect(tocBtn.tabIndex).toBe(0);
    expect(searchBtn.tabIndex).toBe(0);
    expect(whosWhoBtn.tabIndex).toBe(0);
    expect(readAloudBtn.tabIndex).toBe(0);
    expect(moreBtn.tabIndex).toBe(0);
  });

  it('closes #reader-more-menu on Tab in mobile mode, restores focus and roving tabIndex to #more-menu-button, and prevents default on forward Tab only', () => {
    const dom = installStubDocument();
    const mql = stubMatchMedia({
      '(max-width: 60rem)': true,
      '(max-width: 699px), (max-height: 30rem)': true,
    });

    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const tocBtn = dom.elementsById.get('toc-toggle')!;
    const moreBtn = dom.elementsById.get('more-menu-button')!;
    const moreMenu = dom.elementsById.get('reader-more-menu')!;
    const menuNotesItem = dom.elementsById.get('menu-notes-toggle')!;

    const dispatchMenuTab = (shiftKey: boolean): { defaultPrevented: boolean } => {
      const event = {
        key: 'Tab',
        shiftKey,
        defaultPrevented: false,
        preventDefault() {
          event.defaultPrevented = true;
        },
        stopPropagation: vi.fn(),
      };
      for (const fn of moreMenu.listeners.keydown ?? []) {
        fn(event);
      }
      return { defaultPrevented: event.defaultPrevented };
    };

    // Start with roving tabIndex on #toc-toggle (default) and open More menu
    expect(tocBtn.tabIndex).toBe(0);
    expect(moreBtn.tabIndex).toBe(-1);

    moreBtn.click();
    expect(toolbar.isMoreMenuOpen()).toBe(true);
    expect(moreMenu.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(menuNotesItem);

    // Forward Tab in mobile mode closes menu, prevents default, syncs roving tabIndex, and restores focus to #more-menu-button
    const forwardResult = dispatchMenuTab(false);
    expect(toolbar.isMoreMenuOpen()).toBe(false);
    expect(moreMenu.hidden).toBe(true);
    expect(forwardResult.defaultPrevented).toBe(true);
    expect(moreBtn.tabIndex).toBe(0);
    expect(tocBtn.tabIndex).toBe(-1);
    expect(dom.getActiveElement()).toBe(moreBtn);

    // A second Tab after the menu is closed is not intercepted (no keyboard trap)
    const secondTabResult = dispatchMenuTab(false);
    expect(secondTabResult.defaultPrevented).toBe(false);

    // Shift+Tab in mobile mode closes menu and restores focus to #more-menu-button without preventing default
    moreBtn.click();
    expect(toolbar.isMoreMenuOpen()).toBe(true);
    expect(dom.getActiveElement()).toBe(menuNotesItem);
    const shiftTabResult = dispatchMenuTab(true);
    expect(toolbar.isMoreMenuOpen()).toBe(false);
    expect(moreMenu.hidden).toBe(true);
    expect(shiftTabResult.defaultPrevented).toBe(false);
    expect(moreBtn.tabIndex).toBe(0);
    expect(dom.getActiveElement()).toBe(moreBtn);

    // Desktop mode: Tab closes menu and restores focus to #more-menu-button without preventing default
    mql.setMatches('(max-width: 699px), (max-height: 30rem)', false);
    mql.setMatches('(max-width: 60rem)', false);
    expect(toolbar.isMobileMode()).toBe(false);

    moreBtn.click();
    expect(toolbar.isMoreMenuOpen()).toBe(true);
    const desktopTabResult = dispatchMenuTab(false);
    expect(toolbar.isMoreMenuOpen()).toBe(false);
    expect(moreMenu.hidden).toBe(true);
    expect(desktopTabResult.defaultPrevented).toBe(false);
    expect(dom.getActiveElement()).toBe(moreBtn);
  });

  it('preserves focus when reparenting buttons and moves focus to #more-menu-button when hiding into overflow', () => {
    const dom = installStubDocument();
    const mql = stubMatchMedia({
      '(max-width: 60rem)': false,
      '(max-width: 699px), (max-height: 30rem)': false,
    });

    createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const backBtn = dom.elementsById.get('back-to-library')!;
    const tocBtn = dom.elementsById.get('toc-toggle')!;
    const searchBtn = dom.elementsById.get('search-toggle')!;
    const moreBtn = dom.elementsById.get('more-menu-button')!;

    // 1. Desktop -> Narrow: #search-toggle is hidden into overflow -> focus moves to #more-menu-button
    searchBtn.focus();
    expect(dom.getActiveElement()).toBe(searchBtn);
    mql.setMatches('(max-width: 60rem)', true);
    expect(searchBtn.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(moreBtn);

    // 2. Narrow -> Desktop -> Mobile: #toc-toggle reparented into floating bar -> stays focused with roving tabIndex 0
    mql.setMatches('(max-width: 60rem)', false);
    tocBtn.focus();
    expect(dom.getActiveElement()).toBe(tocBtn);
    // Simulate browser dropping focus to null when reparented via append
    const floatingBar = dom.elementsById.get('reader-floating-bar')!;
    const origAppend = floatingBar.append.bind(floatingBar);
    floatingBar.append = (...nodes) => {
      origAppend(...nodes);
      dom.setActiveElement(null);
    };
    mql.setMatches('(max-width: 699px), (max-height: 30rem)', true);
    expect(dom.getActiveElement()).toBe(tocBtn);
    expect(tocBtn.tabIndex).toBe(0);

    // 3. Focus outside managed controls (#back-to-library) is untouched across transitions
    backBtn.focus();
    expect(dom.getActiveElement()).toBe(backBtn);
    mql.setMatches('(max-width: 699px), (max-height: 30rem)', false);
    expect(dom.getActiveElement()).toBe(backBtn);
  });
});

describe('ReaderToolbar illustrate scene disabled hint and busy state', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('explains why #illustrate-scene-button is disabled by default and manages busy state transitions', () => {
    const dom = installStubDocument();
    const onIllustrateScene = vi.fn();
    const onIllustrateSceneDisabled = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
      onIllustrateScene,
      onIllustrateSceneDisabled,
    });

    const button = dom.elementsById.get('illustrate-scene-button')!;
    const hint = dom.elementsById.get('illustrate-scene-hint')!;
    const inlineHint = dom.elementsById.get('illustrate-scene-disabled-hint')!;
    const moreMenu = dom.elementsById.get('reader-more-menu')!;

    // Default disabled state exposes tooltip + hidden aria-describedby on root (outside menu & floatingBar) + visible inline hint
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.textContent).toBe('Illustrate this scene');
    expect(button.getAttribute('title')).toMatch(/Reading settings/i);
    expect(button.getAttribute('title')).toMatch(/AI tab/i);
    expect(button.getAttribute('aria-describedby')).toBe('illustrate-scene-hint');
    expect(hint.className).toBe('visually-hidden');
    expect(hint.hidden).toBe(true);
    expect(hint.textContent).toBe(button.getAttribute('title'));
    expect(moreMenu.contains(hint)).toBe(false);
    const floatingBar = dom.elementsById.get('reader-floating-bar')!;
    const rootEl = toolbar.root as unknown as StubElement;
    expect(floatingBar.contains(hint)).toBe(false);
    expect(rootEl.contains(hint)).toBe(true);
    expect(moreMenu.contains(inlineHint)).toBe(true);
    expect(inlineHint.className).toBe('reader-menu-hint');
    expect(inlineHint.getAttribute('aria-hidden')).toBe('true');
    expect(inlineHint.hidden).toBe(false);
    expect(inlineHint.textContent).toBe(button.getAttribute('title'));

    // Clicking or pressing Enter/Space while disabled invokes disabled feedback callback without activating illustration
    button.click();
    expect(onIllustrateScene).not.toHaveBeenCalled();
    expect(onIllustrateSceneDisabled).toHaveBeenCalledTimes(1);
    expect(onIllustrateSceneDisabled).toHaveBeenLastCalledWith(button.getAttribute('title'));

    toolbar.moreMenuButton.click();
    button.focus();
    moreMenu.listeners.keydown?.[0]?.({ key: 'Enter', preventDefault: vi.fn() });
    expect(onIllustrateScene).not.toHaveBeenCalled();
    expect(onIllustrateSceneDisabled).toHaveBeenCalledTimes(2);
    expect(toolbar.isMoreMenuOpen()).toBe(true);

    // Enabling clears aria-disabled, title, aria-describedby, and hides both hints
    toolbar.setIllustrateSceneEnabled?.(true);
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.getAttribute('title')).toBeNull();
    expect(button.getAttribute('aria-describedby')).toBeNull();
    expect(hint.hidden).toBe(true);
    expect(inlineHint.hidden).toBe(true);
    expect(button.textContent).toBe('Illustrate this scene');

    // Clicking while enabled invokes callback
    button.click();
    expect(onIllustrateScene).toHaveBeenCalledTimes(1);

    // Entering busy state sets aria-busy, aria-disabled, changes label, hides hints, and ignores duplicate clicks
    toolbar.setIllustrateSceneBusy?.(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('title')).toBeNull();
    expect(button.getAttribute('aria-describedby')).toBeNull();
    expect(hint.hidden).toBe(true);
    expect(inlineHint.hidden).toBe(true);
    expect(button.textContent).toBe('Illustrating…');

    button.click();
    expect(onIllustrateScene).toHaveBeenCalledTimes(1);
    expect(onIllustrateSceneDisabled).toHaveBeenCalledTimes(2);

    // Clearing busy restores enabled state and default label
    toolbar.setIllustrateSceneBusy?.(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(button.getAttribute('title')).toBeNull();
    expect(button.getAttribute('aria-describedby')).toBeNull();
    expect(inlineHint.hidden).toBe(true);
    expect(button.textContent).toBe('Illustrate this scene');

    // Disabling while busy then clearing busy restores disabled state with tooltip and both hints
    toolbar.setIllustrateSceneBusy?.(true);
    toolbar.setIllustrateSceneEnabled?.(false);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.textContent).toBe('Illustrating…');
    expect(inlineHint.hidden).toBe(true);

    toolbar.setIllustrateSceneBusy?.(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('title')).toMatch(/Reading settings/i);
    expect(button.getAttribute('aria-describedby')).toBe('illustrate-scene-hint');
    expect(hint.hidden).toBe(true);
    expect(inlineHint.hidden).toBe(false);
    expect(button.textContent).toBe('Illustrate this scene');
  });
});

describe('ReaderToolbar More menu panel toggle focus restoration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores focus to #more-menu-button before invoking panel toggle callbacks from More menu items', () => {
    const dom = installStubDocument();
    const activeWhenCalled: Record<string, StubElement | null> = {};
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onToggleSearch: () => {
        activeWhenCalled.search = dom.getActiveElement();
      },
      onToggleWhosWho: () => {
        activeWhenCalled.whosWho = dom.getActiveElement();
      },
      onToggleNotes: () => {
        activeWhenCalled.notes = dom.getActiveElement();
      },
      onToggleSettings: () => {
        activeWhenCalled.settings = dom.getActiveElement();
      },
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const moreBtn = dom.elementsById.get('more-menu-button')!;
    const items: Array<[string, string]> = [
      ['search', 'menu-search-toggle'],
      ['whosWho', 'menu-whos-who-toggle'],
      ['notes', 'menu-notes-toggle'],
      ['settings', 'typography-toggle'],
    ];

    for (const [key, itemId] of items) {
      moreBtn.click();
      expect(toolbar.isMoreMenuOpen()).toBe(true);
      const item = dom.elementsById.get(itemId)!;
      item.focus();
      expect(dom.getActiveElement()).toBe(item);

      item.click();
      expect(toolbar.isMoreMenuOpen()).toBe(false);
      expect(activeWhenCalled[key]).toBe(moreBtn);
      expect(dom.getActiveElement()).toBe(moreBtn);
    }
  });
});

describe('ReaderToolbar icon-label button tooltips', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sets initial title attributes on all toolbar and footer icon-label buttons matching their accessible labels', () => {
    const dom = installStubDocument();
    createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const expectedTitles: ReadonlyArray<readonly [string, string]> = [
      ['back-to-library', 'Back to library'],
      ['history-back', 'Go back to previous reading location'],
      ['toc-toggle', 'Table of contents'],
      ['search-toggle', 'Search'],
      ['read-aloud-toggle', 'Read aloud'],
      ['read-aloud-settings-toggle', 'Audio controls'],
      ['whos-who-toggle', "Who's who"],
      ['bookmark-toggle', 'Bookmark'],
      ['notes-toggle', 'Notes'],
      ['more-menu-button', 'More'],
      ['prev-section', 'Previous section'],
      ['next-section', 'Next section'],
    ];

    for (const [id, expectedTitle] of expectedTitles) {
      const button = dom.elementsById.get(id);
      expect(button, `Expected button #${id} to exist`).toBeDefined();
      expect(button?.getAttribute('title')).toBe(expectedTitle);
    }

    expect(dom.elementsById.get('history-back')?.getAttribute('aria-label')).toBe(
      'Go back to previous reading location',
    );
    expect(dom.elementsById.get('read-aloud-settings-toggle')?.getAttribute('aria-label')).toBe(
      'Audio controls',
    );
  });

  it('keeps #read-aloud-toggle, #prev-section, and #next-section title tooltips synchronized across state transitions', () => {
    const dom = installStubDocument();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const readAloudButton = dom.elementsById.get('read-aloud-toggle')!;
    const prevButton = dom.elementsById.get('prev-section')!;
    const nextButton = dom.elementsById.get('next-section')!;

    expect(readAloudButton.getAttribute('title')).toBe('Read aloud');

    toolbar.setReadAloudState('playing');
    expect(readAloudButton.getAttribute('title')).toBe('Pause read aloud');

    toolbar.setReadAloudState('paused');
    expect(readAloudButton.getAttribute('title')).toBe('Resume read aloud');

    toolbar.setReadAloudState('idle');
    expect(readAloudButton.getAttribute('title')).toBe('Read aloud');

    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 2,
      paginated: true,
      atFirstSection: true,
      atLastSection: false,
      atStart: true,
      atEnd: false,
    });
    expect(prevButton.getAttribute('title')).toBe('Previous page');
    expect(nextButton.getAttribute('title')).toBe('Next page');

    toolbar.updateNavigationState({
      currentSection: 1,
      totalSections: 2,
      paginated: false,
      atFirstSection: true,
      atLastSection: false,
    });
    expect(prevButton.getAttribute('title')).toBe('Previous section');
    expect(nextButton.getAttribute('title')).toBe('Next section');
  });
});



