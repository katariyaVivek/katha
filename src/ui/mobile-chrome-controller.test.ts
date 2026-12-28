import { describe, expect, it, vi } from 'vitest';
import {
  createMobileChromeController,
  isInteractiveTapTarget,
  POST_REVEAL_HIDE_SUPPRESSION_MS,
  SCROLL_TOGGLE_THRESHOLD_PX,
  VIRTUAL_KEYBOARD_THRESHOLD_PX,
} from './mobile-chrome-controller';

function makeElement(tagName: string, options?: { readonly closestMatch?: boolean; readonly isContentEditable?: boolean }): Element {
  return {
    nodeType: 1,
    tagName,
    isContentEditable: options?.isContentEditable ?? false,
    closest: () => (options?.closestMatch ? ({} as Element) : null),
  } as unknown as Element;
}

describe('createMobileChromeController', () => {
  it('hides chrome on forward scroll past threshold and shows on upward scroll or near top', () => {
    const onChromeHiddenChange = vi.fn();
    const controller = createMobileChromeController({
      isMobileMode: () => true,
      isReaderHidden: () => false,
      hasOpenOverlay: () => false,
      isFocusInsideChrome: () => false,
      onChromeHiddenChange,
    });

    expect(controller.isChromeHidden()).toBe(false);

    // Initial offset establishes baseline
    controller.handleScrollOffset(20);
    expect(controller.isChromeHidden()).toBe(false);

    // Small scroll below threshold does not hide
    controller.handleScrollOffset(20 + SCROLL_TOGGLE_THRESHOLD_PX - 1);
    expect(controller.isChromeHidden()).toBe(false);

    // Crossing threshold hides chrome
    controller.handleScrollOffset(20 + SCROLL_TOGGLE_THRESHOLD_PX + 4);
    expect(controller.isChromeHidden()).toBe(true);
    expect(onChromeHiddenChange).toHaveBeenLastCalledWith(true);

    // Small upward scroll below threshold keeps hidden
    controller.handleScrollOffset(20 + SCROLL_TOGGLE_THRESHOLD_PX);
    expect(controller.isChromeHidden()).toBe(true);

    // Upward scroll past threshold reveals chrome
    controller.handleScrollOffset(20);
    expect(controller.isChromeHidden()).toBe(false);
    expect(onChromeHiddenChange).toHaveBeenLastCalledWith(false);

    // Hide again, then returning near top (<= 8px) reveals chrome immediately
    controller.handleScrollOffset(120);
    expect(controller.isChromeHidden()).toBe(true);
    controller.handleScrollOffset(4);
    expect(controller.isChromeHidden()).toBe(false);
  });

  it('never hides chrome on desktop, when an overlay is open, or when focus is inside chrome', () => {
    let mobile = false;
    let overlay = false;
    let focusInChrome = false;
    const onChromeHiddenChange = vi.fn();

    const controller = createMobileChromeController({
      isMobileMode: () => mobile,
      isReaderHidden: () => false,
      hasOpenOverlay: () => overlay,
      isFocusInsideChrome: () => focusInChrome,
      onChromeHiddenChange,
    });

    // Desktop mode: never hides
    controller.handleScrollOffset(20);
    controller.handleScrollOffset(120);
    expect(controller.isChromeHidden()).toBe(false);

    // Mobile mode with open overlay: never hides
    mobile = true;
    overlay = true;
    controller.handleScrollOffset(200);
    expect(controller.isChromeHidden()).toBe(false);

    // Mobile mode with focus inside chrome: never hides
    overlay = false;
    focusInChrome = true;
    controller.handleScrollOffset(300);
    expect(controller.isChromeHidden()).toBe(false);

    // Clear focus lock: hides on forward scroll
    focusInChrome = false;
    controller.handleScrollOffset(360);
    expect(controller.isChromeHidden()).toBe(true);

    // Focus moving into chrome reveals it immediately
    controller.handleFocusInChrome();
    expect(controller.isChromeHidden()).toBe(false);

    // Switching back to desktop while hidden reveals chrome
    controller.handleScrollOffset(420);
    expect(controller.isChromeHidden()).toBe(true);
    mobile = false;
    controller.syncMobileMode();
    expect(controller.isChromeHidden()).toBe(false);
  });

  it('hides chrome on paginated forward advance', () => {
    const onChromeHiddenChange = vi.fn();
    const controller = createMobileChromeController({
      isMobileMode: () => true,
      isReaderHidden: () => false,
      hasOpenOverlay: () => false,
      isFocusInsideChrome: () => false,
      onChromeHiddenChange,
    });

    controller.handlePaginatedAdvance('backward');
    expect(controller.isChromeHidden()).toBe(false);

    controller.handlePaginatedAdvance('forward');
    expect(controller.isChromeHidden()).toBe(true);
    expect(onChromeHiddenChange).toHaveBeenCalledWith(true);
  });

  it('suppresses paginated forward auto-hide briefly after showChrome() and resumes after window expires', () => {
    let nowMs = 1_000;
    const onChromeHiddenChange = vi.fn();
    const controller = createMobileChromeController({
      isMobileMode: () => true,
      isReaderHidden: () => false,
      hasOpenOverlay: () => false,
      isFocusInsideChrome: () => false,
      onChromeHiddenChange,
      now: () => nowMs,
    });

    // Initial forward page turn hides chrome
    controller.handlePaginatedAdvance('forward');
    expect(controller.isChromeHidden()).toBe(true);

    // Explicit reveal starts the post-reveal suppression window
    controller.showChrome();
    expect(controller.isChromeHidden()).toBe(false);

    // Layout-induced relocate firing 35ms after reveal is ignored
    nowMs += 35;
    controller.handlePaginatedAdvance('forward');
    expect(controller.isChromeHidden()).toBe(false);

    // Still suppressed just before window expires
    nowMs = 1_000 + POST_REVEAL_HIDE_SUPPRESSION_MS - 1;
    controller.handlePaginatedAdvance('forward');
    expect(controller.isChromeHidden()).toBe(false);

    // Explicit user toggle/hide still works immediately even inside the suppression window
    controller.showChrome();
    expect(controller.toggleChrome()).toBe(true);
    expect(controller.isChromeHidden()).toBe(true);

    // Reveal again, then advance past the suppression window -> intentional page turn hides chrome
    nowMs += 50;
    controller.showChrome();
    expect(controller.isChromeHidden()).toBe(false);
    nowMs += POST_REVEAL_HIDE_SUPPRESSION_MS;
    controller.handlePaginatedAdvance('forward');
    expect(controller.isChromeHidden()).toBe(true);

    // Calling showChrome() when chrome is already visible does not arm the suppression window
    controller.showChrome();
    nowMs += POST_REVEAL_HIDE_SUPPRESSION_MS;
    controller.showChrome();
    controller.handlePaginatedAdvance('forward');
    expect(controller.isChromeHidden()).toBe(true);

    // Calling showChrome({ suppressPaginatedHide: false }) (e.g. scrolled-mode reveal) does not suppress paginated forward auto-hide
    controller.showChrome({ suppressPaginatedHide: false });
    expect(controller.isChromeHidden()).toBe(false);
    controller.handlePaginatedAdvance('forward');
    expect(controller.isChromeHidden()).toBe(true);
  });

  it('toggles chrome only on middle-band non-interactive taps without active selection or defaultPrevented', () => {
    const controller = createMobileChromeController({
      isMobileMode: () => true,
      isReaderHidden: () => false,
      hasOpenOverlay: () => false,
      isFocusInsideChrome: () => false,
      onChromeHiddenChange: vi.fn(),
    });

    const paragraph = makeElement('P');
    const link = makeElement('A');

    // Left edge tap (< 25%) ignored (cooperates with tap zones)
    expect(
      controller.handleMiddleTap({
        defaultPrevented: false,
        target: paragraph,
        clientX: 40,
        viewportWidth: 390,
        hasActiveSelection: false,
      }),
    ).toBe(false);
    expect(controller.isChromeHidden()).toBe(false);

    // Right edge tap (> 75%) ignored
    expect(
      controller.handleMiddleTap({
        defaultPrevented: false,
        target: paragraph,
        clientX: 350,
        viewportWidth: 390,
        hasActiveSelection: false,
      }),
    ).toBe(false);

    // Interactive link tap in middle ignored
    expect(
      controller.handleMiddleTap({
        defaultPrevented: false,
        target: link,
        clientX: 195,
        viewportWidth: 390,
        hasActiveSelection: false,
      }),
    ).toBe(false);

    // Already handled (defaultPrevented) tap ignored
    expect(
      controller.handleMiddleTap({
        defaultPrevented: true,
        target: paragraph,
        clientX: 195,
        viewportWidth: 390,
        hasActiveSelection: false,
      }),
    ).toBe(false);

    // Active text selection ignored
    expect(
      controller.handleMiddleTap({
        defaultPrevented: false,
        target: paragraph,
        clientX: 195,
        viewportWidth: 390,
        hasActiveSelection: true,
      }),
    ).toBe(false);

    // Valid middle tap toggles chrome hidden -> visible
    expect(
      controller.handleMiddleTap({
        defaultPrevented: false,
        target: paragraph,
        clientX: 195,
        viewportWidth: 390,
        hasActiveSelection: false,
      }),
    ).toBe(true);
    expect(controller.isChromeHidden()).toBe(true);

    expect(
      controller.handleMiddleTap({
        defaultPrevented: false,
        target: paragraph,
        clientX: 180,
        frameOffsetX: 15,
        viewportWidth: 390,
        hasActiveSelection: false,
      }),
    ).toBe(true);
    expect(controller.isChromeHidden()).toBe(false);
  });

  it('tracks on-screen keyboard state via visualViewport metrics', () => {
    const onKeyboardStateChange = vi.fn();
    let focusInFloating = false;
    const controller = createMobileChromeController({
      isMobileMode: () => true,
      isReaderHidden: () => false,
      hasOpenOverlay: () => false,
      isFocusInsideChrome: () => false,
      isFocusInsideFloatingBar: () => focusInFloating,
      onChromeHiddenChange: vi.fn(),
      onKeyboardStateChange,
    });

    // Small browser bar change below threshold does not trigger keyboard-open
    controller.handleVisualViewportChange({
      layoutHeight: 844,
      visualHeight: 844 - (VIRTUAL_KEYBOARD_THRESHOLD_PX - 20),
      visualOffsetTop: 0,
    });
    expect(controller.isKeyboardOpen()).toBe(false);
    expect(controller.getKeyboardInsetPx()).toBe(0);

    // Virtual keyboard opens (~300px)
    controller.handleVisualViewportChange({
      layoutHeight: 844,
      visualHeight: 544,
      visualOffsetTop: 0,
    });
    expect(controller.isKeyboardOpen()).toBe(true);
    expect(controller.getKeyboardInsetPx()).toBe(300);
    expect(onKeyboardStateChange).toHaveBeenLastCalledWith({ open: true, insetPx: 300 });

    // If focus moves into floating bar, keyboard-open does not hide it
    focusInFloating = true;
    controller.handleVisualViewportChange({
      layoutHeight: 844,
      visualHeight: 544,
      visualOffsetTop: 0,
    });
    expect(controller.isKeyboardOpen()).toBe(false);

    // Keyboard closes
    focusInFloating = false;
    controller.handleVisualViewportChange({
      layoutHeight: 844,
      visualHeight: 844,
      visualOffsetTop: 0,
    });
    expect(controller.isKeyboardOpen()).toBe(false);
    expect(controller.getKeyboardInsetPx()).toBe(0);
  });

  it('identifies interactive tap targets accurately', () => {
    expect(isInteractiveTapTarget(null)).toBe(false);
    expect(isInteractiveTapTarget(makeElement('P'))).toBe(false);
    expect(isInteractiveTapTarget(makeElement('A'))).toBe(true);
    expect(isInteractiveTapTarget(makeElement('BUTTON'))).toBe(true);
    expect(isInteractiveTapTarget(makeElement('SPAN', { closestMatch: true }))).toBe(true);
    expect(isInteractiveTapTarget(makeElement('DIV', { isContentEditable: true }))).toBe(true);
  });
});
