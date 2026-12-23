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
  readonly children: StubElement[];
  readonly attributes: Record<string, string>;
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
        setAttribute(name: string, value: string): void {
          el.attributes[name] = value;
        },
        append(...nodes: StubElement[]): void {
          el.children.push(...nodes);
        },
        addEventListener(): void {},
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
});
