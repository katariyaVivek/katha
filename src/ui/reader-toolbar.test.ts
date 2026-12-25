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
  readonly children: StubElement[];
  readonly attributes: Record<string, string>;
  readonly listeners: Record<string, Array<() => void>>;
  setAttribute(name: string, value: string): void;
  append(...nodes: StubElement[]): void;
  addEventListener(event: string, listener: () => void): void;
  focus(): void;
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
        textContent: '',
        value: '',
        htmlFor: '',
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
        append(...nodes: StubElement[]): void {
          el.children.push(...nodes);
        },
        addEventListener(event: string, listener: () => void): void {
          (el.listeners[event] ??= []).push(listener);
        },
        focus(): void {
          if (!disabled) {
            activeElement = el;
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

  it('exposes #bookmark-toggle and #bookmarks-toggle with ARIA states, callbacks, and focus helpers', () => {
    const dom = installStubDocument();
    const onToggleBookmark = vi.fn();
    const onToggleBookmarks = vi.fn();
    const toolbar = createReaderToolbar('scrolled', {
      onBackToLibrary: vi.fn(),
      onToggleToc: vi.fn(),
      onToggleBookmark,
      onToggleBookmarks,
      onLayoutChange: vi.fn(),
      onNavigatePrevious: vi.fn(),
      onNavigateNext: vi.fn(),
    });

    const bookmarkToggle = dom.elementsById.get('bookmark-toggle');
    const bookmarksToggle = dom.elementsById.get('bookmarks-toggle');
    expect(bookmarkToggle?.textContent).toBe('Bookmark');
    expect(bookmarkToggle?.attributes['aria-pressed']).toBe('false');
    expect(bookmarksToggle?.textContent).toBe('Bookmarks');
    expect(bookmarksToggle?.attributes['aria-expanded']).toBe('false');
    expect(bookmarksToggle?.attributes['aria-controls']).toBe('bookmarks-panel');

    toolbar.setBookmarked(true);
    expect(bookmarkToggle?.attributes['aria-pressed']).toBe('true');
    toolbar.setBookmarked(false);
    expect(bookmarkToggle?.attributes['aria-pressed']).toBe('false');

    toolbar.setBookmarksExpanded(true);
    expect(bookmarksToggle?.attributes['aria-expanded']).toBe('true');
    toolbar.setBookmarksExpanded(false);
    expect(bookmarksToggle?.attributes['aria-expanded']).toBe('false');

    bookmarkToggle?.listeners.click?.[0]?.();
    bookmarksToggle?.listeners.click?.[0]?.();
    expect(onToggleBookmark).toHaveBeenCalledTimes(1);
    expect(onToggleBookmarks).toHaveBeenCalledTimes(1);

    toolbar.focusBookmarkToggle();
    expect(dom.getActiveElement()).toBe(bookmarkToggle);
    toolbar.focusBookmarksToggle();
    expect(dom.getActiveElement()).toBe(bookmarksToggle);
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
    expect(readAloudToggle?.className).toBe('button');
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
