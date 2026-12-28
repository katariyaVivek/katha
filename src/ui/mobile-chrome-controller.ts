export const MOBILE_CHROME_MEDIA_QUERY = '(max-width: 699px), (max-height: 30rem)';
export const SCROLL_TOGGLE_THRESHOLD_PX = 16;
export const SCROLL_TOP_REVEAL_PX = 8;
export const VIRTUAL_KEYBOARD_THRESHOLD_PX = 100;
export const MIDDLE_TAP_MIN_RATIO = 0.25;
export const MIDDLE_TAP_MAX_RATIO = 0.75;
export const POST_REVEAL_HIDE_SUPPRESSION_MS = 300;

const INTERACTIVE_TAP_SELECTOR = [
  'a[href]',
  'a[*|href]',
  'area[href]',
  'button',
  'input',
  'select',
  'textarea',
  'summary',
  'label',
  'audio',
  'video',
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="tab"]',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
].join(', ');

export interface MobileChromeControllerOptions {
  readonly isMobileMode: () => boolean;
  readonly isReaderHidden: () => boolean;
  readonly hasOpenOverlay: () => boolean;
  readonly isFocusInsideChrome: () => boolean;
  readonly isFocusInsideFloatingBar?: () => boolean;
  readonly onChromeHiddenChange: (hidden: boolean) => void;
  readonly onKeyboardStateChange?: (state: { readonly open: boolean; readonly insetPx: number }) => void;
  readonly now?: () => number;
}

export interface MobileChromeController {
  isChromeHidden(): boolean;
  isKeyboardOpen(): boolean;
  getKeyboardInsetPx(): number;
  showChrome(options?: { readonly suppressPaginatedHide?: boolean }): void;
  hideChrome(): boolean;
  toggleChrome(): boolean;
  resetForSession(initialScrollOffset?: number): void;
  setInitialScrollOffset(offset: number): void;
  syncMobileMode(): void;
  handleScrollOffset(offset: number): void;
  handlePaginatedAdvance(direction: 'forward' | 'backward'): void;
  handleMiddleTap(params: {
    readonly defaultPrevented: boolean;
    readonly target: EventTarget | null;
    readonly clientX: number;
    readonly frameOffsetX?: number;
    readonly viewportWidth: number;
    readonly hasActiveSelection: boolean;
  }): boolean;
  handleFocusInChrome(): void;
  handleVisualViewportChange(metrics: {
    readonly layoutHeight: number;
    readonly visualHeight: number;
    readonly visualOffsetTop: number;
  }): void;
}

export function isInteractiveTapTarget(target: EventTarget | null): boolean {
  if (
    target === null ||
    typeof target !== 'object' ||
    !('nodeType' in target) ||
    (target as { nodeType?: unknown }).nodeType !== 1
  ) {
    return false;
  }
  const el = target as Element & { isContentEditable?: unknown };
  if (el.isContentEditable === true) {
    return true;
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (
    tag === 'A' ||
    tag === 'BUTTON' ||
    tag === 'INPUT' ||
    tag === 'SELECT' ||
    tag === 'TEXTAREA' ||
    tag === 'SUMMARY' ||
    tag === 'LABEL' ||
    tag === 'AUDIO' ||
    tag === 'VIDEO'
  ) {
    return true;
  }
  if (typeof el.closest === 'function' && el.closest(INTERACTIVE_TAP_SELECTOR) !== null) {
    return true;
  }
  return false;
}

export function hasNonCollapsedSelection(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.getSelection !== 'function') {
    return false;
  }
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return false;
  }
  return !selection.isCollapsed && selection.toString().trim().length > 0;
}

/**
 * Coordinates mobile auto-hiding reader chrome (top bar + floating bottom bar),
 * middle-of-page tap reveal/toggle, and on-screen keyboard inset awareness.
 * Emits no live-region announcements and never hides while focus is inside chrome.
 */
export function createMobileChromeController(
  options: MobileChromeControllerOptions,
): MobileChromeController {
  let chromeHidden = false;
  let keyboardOpen = false;
  let keyboardInsetPx = 0;
  let lastScrollOffset: number | null = null;
  let scrollDeltaAccumulator = 0;
  let suppressPaginatedHideUntil = 0;
  const getNow = options.now ?? (() => Date.now());

  const setChromeHidden = (nextHidden: boolean): boolean => {
    if (chromeHidden === nextHidden) {
      return chromeHidden;
    }
    chromeHidden = nextHidden;
    options.onChromeHiddenChange(chromeHidden);
    return chromeHidden;
  };

  const canAutoHide = (): boolean => {
    if (!options.isMobileMode()) {
      return false;
    }
    if (options.isReaderHidden()) {
      return false;
    }
    if (options.hasOpenOverlay()) {
      return false;
    }
    if (options.isFocusInsideChrome()) {
      return false;
    }
    return true;
  };

  const showChrome = (showOptions?: { readonly suppressPaginatedHide?: boolean }): void => {
    scrollDeltaAccumulator = 0;
    if (chromeHidden && showOptions?.suppressPaginatedHide !== false) {
      suppressPaginatedHideUntil = getNow() + POST_REVEAL_HIDE_SUPPRESSION_MS;
    }
    setChromeHidden(false);
  };

  const hideChrome = (): boolean => {
    if (!canAutoHide()) {
      return false;
    }
    scrollDeltaAccumulator = 0;
    suppressPaginatedHideUntil = 0;
    setChromeHidden(true);
    return true;
  };

  const toggleChrome = (): boolean => {
    if (chromeHidden) {
      showChrome();
      return false;
    }
    return hideChrome();
  };

  const resetForSession = (initialScrollOffset?: number): void => {
    lastScrollOffset =
      typeof initialScrollOffset === 'number' && Number.isFinite(initialScrollOffset)
        ? Math.max(0, initialScrollOffset)
        : 0;
    scrollDeltaAccumulator = 0;
    suppressPaginatedHideUntil = 0;
    setChromeHidden(false);
  };

  const setInitialScrollOffset = (offset: number): void => {
    if (Number.isFinite(offset)) {
      lastScrollOffset = Math.max(0, offset);
      scrollDeltaAccumulator = 0;
    }
  };

  const syncMobileMode = (): void => {
    if (!options.isMobileMode()) {
      lastScrollOffset = null;
      scrollDeltaAccumulator = 0;
      suppressPaginatedHideUntil = 0;
      setChromeHidden(false);
    }
  };

  const handleScrollOffset = (rawOffset: number): void => {
    if (!Number.isFinite(rawOffset)) {
      return;
    }
    const offset = Math.max(0, rawOffset);
    if (!options.isMobileMode() || options.isReaderHidden()) {
      lastScrollOffset = offset;
      scrollDeltaAccumulator = 0;
      return;
    }

    if (offset <= SCROLL_TOP_REVEAL_PX) {
      lastScrollOffset = offset;
      scrollDeltaAccumulator = 0;
      showChrome({ suppressPaginatedHide: false });
      return;
    }

    if (lastScrollOffset === null) {
      lastScrollOffset = offset;
      return;
    }

    const delta = offset - lastScrollOffset;
    lastScrollOffset = offset;
    if (delta === 0) {
      return;
    }

    // Reset accumulator when scroll direction reverses.
    if ((delta > 0 && scrollDeltaAccumulator < 0) || (delta < 0 && scrollDeltaAccumulator > 0)) {
      scrollDeltaAccumulator = 0;
    }
    scrollDeltaAccumulator += delta;

    if (scrollDeltaAccumulator >= SCROLL_TOGGLE_THRESHOLD_PX) {
      hideChrome();
    } else if (scrollDeltaAccumulator <= -SCROLL_TOGGLE_THRESHOLD_PX) {
      showChrome({ suppressPaginatedHide: false });
    }
  };

  const handlePaginatedAdvance = (direction: 'forward' | 'backward'): void => {
    if (!options.isMobileMode() || options.isReaderHidden()) {
      return;
    }
    if (direction === 'forward') {
      if (getNow() < suppressPaginatedHideUntil) {
        return;
      }
      hideChrome();
    }
  };

  const handleMiddleTap = (params: {
    readonly defaultPrevented: boolean;
    readonly target: EventTarget | null;
    readonly clientX: number;
    readonly frameOffsetX?: number;
    readonly viewportWidth: number;
    readonly hasActiveSelection: boolean;
  }): boolean => {
    if (!options.isMobileMode() || options.isReaderHidden()) {
      return false;
    }
    if (params.defaultPrevented || params.hasActiveSelection) {
      return false;
    }
    if (isInteractiveTapTarget(params.target)) {
      return false;
    }
    if (!Number.isFinite(params.viewportWidth) || params.viewportWidth <= 0) {
      return false;
    }
    const absoluteX = params.clientX + (params.frameOffsetX ?? 0);
    const ratio = absoluteX / params.viewportWidth;
    if (ratio < MIDDLE_TAP_MIN_RATIO || ratio > MIDDLE_TAP_MAX_RATIO) {
      return false;
    }
    toggleChrome();
    return true;
  };

  const handleFocusInChrome = (): void => {
    if (chromeHidden) {
      showChrome();
    }
  };

  const handleVisualViewportChange = (metrics: {
    readonly layoutHeight: number;
    readonly visualHeight: number;
    readonly visualOffsetTop: number;
  }): void => {
    const rawInset = Math.max(
      0,
      Math.round(metrics.layoutHeight - metrics.visualHeight - metrics.visualOffsetTop),
    );
    const nextOpen =
      options.isMobileMode() &&
      rawInset >= VIRTUAL_KEYBOARD_THRESHOLD_PX &&
      !(options.isFocusInsideFloatingBar?.() ?? false);
    const nextInset = nextOpen ? rawInset : 0;
    if (nextOpen !== keyboardOpen || nextInset !== keyboardInsetPx) {
      keyboardOpen = nextOpen;
      keyboardInsetPx = nextInset;
      options.onKeyboardStateChange?.({ open: keyboardOpen, insetPx: keyboardInsetPx });
    }
  };

  return {
    isChromeHidden: () => chromeHidden,
    isKeyboardOpen: () => keyboardOpen,
    getKeyboardInsetPx: () => keyboardInsetPx,
    showChrome,
    hideChrome,
    toggleChrome,
    resetForSession,
    setInitialScrollOffset,
    syncMobileMode,
    handleScrollOffset,
    handlePaginatedAdvance,
    handleMiddleTap,
    handleFocusInChrome,
    handleVisualViewportChange,
  };
}
