import {
  DEFAULT_FIXED_LAYOUT_ZOOM,
  FIXED_LAYOUT_ZOOM_MAX,
  FIXED_LAYOUT_ZOOM_MIN,
  FIXED_LAYOUT_ZOOM_STEP,
  type FixedLayoutZoom,
  type ReadingLayout,
} from '../renderer/contract';
import type { ReadAloudState } from '../speech/read-aloud';

export interface ReaderToolbarCallbacks {
  readonly onBackToLibrary: () => void;
  readonly onHistoryBack?: () => void;
  readonly onToggleToc: () => void;
  readonly onToggleSettings?: () => void;
  readonly onToggleSearch?: () => void;
  readonly onToggleBookmark?: () => void;
  readonly onToggleBookmarks?: () => void;
  readonly onToggleHighlights?: () => void;
  readonly onToggleWhosWho?: () => void;
  readonly onIllustrateScene?: () => void;
  readonly onToggleReadAloud?: () => void;
  readonly onToggleReadAloudControls?: () => void;
  readonly onLayoutChange: (layout: ReadingLayout) => void;
  readonly onZoomChange?: (zoom: FixedLayoutZoom) => void;
  readonly onNavigatePrevious: () => void;
  readonly onNavigateNext: () => void;
  readonly onNavigationFocusFallback?: () => void;
}

export interface ToolbarNavigationState {
  readonly currentSection: number;
  readonly totalSections: number;
  readonly paginated: boolean;
  readonly atFirstSection: boolean;
  readonly atLastSection: boolean;
  readonly atStart?: boolean;
  readonly atEnd?: boolean;
}

export interface ReaderToolbar {
  readonly root: HTMLElement;
  setLayoutValue(layout: ReadingLayout): void;
  setLayoutDisabled(disabled: boolean): void;
  setZoomVisible(visible: boolean): void;
  setZoomValue(zoom: FixedLayoutZoom): void;
  setTocExpanded(expanded: boolean): void;
  focusTocToggle(): void;
  setSettingsExpanded(expanded: boolean): void;
  setSettingsDisabled(disabled: boolean): void;
  focusSettingsToggle(): void;
  setSearchExpanded(expanded: boolean): void;
  focusSearchToggle(): void;
  setBookmarked(bookmarked: boolean): void;
  focusBookmarkToggle(): void;
  setBookmarksExpanded(expanded: boolean): void;
  focusBookmarksToggle(): void;
  setHighlightsExpanded(expanded: boolean): void;
  focusHighlightsToggle(): void;
  setWhosWhoExpanded(expanded: boolean): void;
  focusWhosWhoToggle(): void;
  setIllustrateSceneEnabled?(enabled: boolean): void;
  focusIllustrateSceneButton?(): void;
  setReadAloudState(state: ReadAloudState): void;
  focusReadAloudToggle(): void;
  setReadAloudControlsExpanded?(expanded: boolean): void;
  focusReadAloudControlsToggle?(): void;
  setHistoryBackVisible?(visible: boolean): void;
  updateNavigationState(state: ToolbarNavigationState): void;
}

/**
 * Renders the reader controls toolbar (`<nav class="reader-toolbar">`).
 */
export function createReaderToolbar(
  initialLayout: ReadingLayout,
  callbacks: ReaderToolbarCallbacks,
): ReaderToolbar {
  const root = document.createElement('nav');
  root.className = 'reader-toolbar';
  root.setAttribute('aria-label', 'Reader controls');

  const backToLibraryButton = document.createElement('button');
  backToLibraryButton.id = 'back-to-library';
  backToLibraryButton.type = 'button';
  backToLibraryButton.className = 'button';
  backToLibraryButton.textContent = 'Back to library';

  const historyBackButton = document.createElement('button');
  historyBackButton.id = 'history-back';
  historyBackButton.type = 'button';
  historyBackButton.className = 'button';
  historyBackButton.setAttribute('aria-label', 'Go back to previous reading location');
  historyBackButton.textContent = 'Go back';

  const tocToggleButton = document.createElement('button');
  tocToggleButton.id = 'toc-toggle';
  tocToggleButton.type = 'button';
  tocToggleButton.className = 'button';
  tocToggleButton.setAttribute('aria-expanded', 'false');
  tocToggleButton.setAttribute('aria-controls', 'toc-panel');
  tocToggleButton.textContent = 'Table of contents';

  const settingsToggleButton = document.createElement('button');
  settingsToggleButton.id = 'typography-toggle';
  settingsToggleButton.type = 'button';
  settingsToggleButton.className = 'button';
  settingsToggleButton.setAttribute('aria-expanded', 'false');
  settingsToggleButton.setAttribute('aria-controls', 'typography-panel');
  settingsToggleButton.textContent = 'Reading settings';

  const searchToggleButton = document.createElement('button');
  searchToggleButton.id = 'search-toggle';
  searchToggleButton.type = 'button';
  searchToggleButton.className = 'button';
  searchToggleButton.setAttribute('aria-expanded', 'false');
  searchToggleButton.setAttribute('aria-controls', 'search-panel');
  searchToggleButton.textContent = 'Search';

  const bookmarkToggleButton = document.createElement('button');
  bookmarkToggleButton.id = 'bookmark-toggle';
  bookmarkToggleButton.type = 'button';
  bookmarkToggleButton.className = 'button bookmark-toggle-button';
  bookmarkToggleButton.setAttribute('aria-pressed', 'false');
  bookmarkToggleButton.textContent = 'Bookmark';

  const bookmarksToggleButton = document.createElement('button');
  bookmarksToggleButton.id = 'bookmarks-toggle';
  bookmarksToggleButton.type = 'button';
  bookmarksToggleButton.className = 'button';
  bookmarksToggleButton.setAttribute('aria-expanded', 'false');
  bookmarksToggleButton.setAttribute('aria-controls', 'bookmarks-panel');
  bookmarksToggleButton.textContent = 'Bookmarks';

  const highlightsToggleButton = document.createElement('button');
  highlightsToggleButton.id = 'highlights-toggle';
  highlightsToggleButton.type = 'button';
  highlightsToggleButton.className = 'button';
  highlightsToggleButton.setAttribute('aria-expanded', 'false');
  highlightsToggleButton.setAttribute('aria-controls', 'highlights-panel');
  highlightsToggleButton.textContent = 'Highlights';

  const whosWhoToggleButton = document.createElement('button');
  whosWhoToggleButton.id = 'whos-who-toggle';
  whosWhoToggleButton.type = 'button';
  whosWhoToggleButton.className = 'button';
  whosWhoToggleButton.setAttribute('aria-expanded', 'false');
  whosWhoToggleButton.setAttribute('aria-controls', 'whos-who-panel');
  whosWhoToggleButton.textContent = "Who's who";

  const illustrateSceneButton = document.createElement('button');
  illustrateSceneButton.id = 'illustrate-scene-button';
  illustrateSceneButton.type = 'button';
  illustrateSceneButton.className = 'button';
  illustrateSceneButton.textContent = 'Illustrate this scene';
  illustrateSceneButton.disabled = true;

  const readAloudButton = document.createElement('button');
  readAloudButton.id = 'read-aloud-toggle';
  readAloudButton.type = 'button';
  readAloudButton.className = 'button';
  readAloudButton.setAttribute('aria-pressed', 'false');
  readAloudButton.textContent = 'Read aloud';

  const readAloudControlsToggle = document.createElement('button');
  readAloudControlsToggle.id = 'read-aloud-settings-toggle';
  readAloudControlsToggle.type = 'button';
  readAloudControlsToggle.className = 'button';
  readAloudControlsToggle.setAttribute('aria-expanded', 'false');
  readAloudControlsToggle.setAttribute('aria-controls', 'read-aloud-controls');
  readAloudControlsToggle.setAttribute('aria-label', 'Audio controls');
  readAloudControlsToggle.textContent = 'Audio';

  const modeGroup = document.createElement('div');
  modeGroup.className = 'reader-mode-group';

  const modeLabel = document.createElement('label');
  modeLabel.htmlFor = 'reading-mode';
  modeLabel.className = 'reader-mode-label';
  modeLabel.textContent = 'Layout';

  const readingModeSelect = document.createElement('select');
  readingModeSelect.id = 'reading-mode';
  readingModeSelect.className = 'select-control';

  const scrolledOption = document.createElement('option');
  scrolledOption.value = 'scrolled';
  scrolledOption.textContent = 'Scrolled';

  const paginatedOption = document.createElement('option');
  paginatedOption.value = 'paginated';
  paginatedOption.textContent = 'Paginated';

  const modeHint = document.createElement('span');
  modeHint.id = 'reading-mode-hint';
  modeHint.className = 'reader-mode-hint';
  modeHint.textContent = 'Fixed layout';
  modeHint.hidden = true;

  readingModeSelect.append(scrolledOption, paginatedOption);
  readingModeSelect.value = initialLayout;
  modeGroup.append(modeLabel, readingModeSelect, modeHint);

  let zoomVisible = false;
  let currentZoom: FixedLayoutZoom = DEFAULT_FIXED_LAYOUT_ZOOM;

  const zoomGroup = document.createElement('div');
  zoomGroup.id = 'fxl-zoom-group';
  zoomGroup.className = 'reader-zoom-group';
  zoomGroup.setAttribute('role', 'group');
  zoomGroup.setAttribute('aria-label', 'Page zoom');
  zoomGroup.hidden = true;

  const zoomOutButton = document.createElement('button');
  zoomOutButton.id = 'fxl-zoom-out';
  zoomOutButton.type = 'button';
  zoomOutButton.className = 'button reader-zoom-button';
  zoomOutButton.textContent = 'Zoom out';

  const zoomResetButton = document.createElement('button');
  zoomResetButton.id = 'fxl-zoom-reset';
  zoomResetButton.type = 'button';
  zoomResetButton.className = 'button reader-zoom-button';
  zoomResetButton.setAttribute('aria-pressed', 'true');
  zoomResetButton.textContent = 'Fit page';

  const zoomFitWidthButton = document.createElement('button');
  zoomFitWidthButton.id = 'fxl-zoom-fit-width';
  zoomFitWidthButton.type = 'button';
  zoomFitWidthButton.className = 'button reader-zoom-button';
  zoomFitWidthButton.setAttribute('aria-pressed', 'false');
  zoomFitWidthButton.textContent = 'Fit width';

  const zoomInButton = document.createElement('button');
  zoomInButton.id = 'fxl-zoom-in';
  zoomInButton.type = 'button';
  zoomInButton.className = 'button reader-zoom-button';
  zoomInButton.textContent = 'Zoom in';

  const zoomValue = document.createElement('span');
  zoomValue.id = 'fxl-zoom-value';
  zoomValue.className = 'reader-zoom-value';
  zoomValue.textContent = 'Fit page';

  zoomGroup.append(zoomOutButton, zoomResetButton, zoomFitWidthButton, zoomInButton, zoomValue);

  const stepZoom = (delta: number): number => {
    const base = typeof currentZoom === 'number' ? currentZoom : 1;
    const stepped = Math.round((base + delta) * 100) / 100;
    return Math.min(FIXED_LAYOUT_ZOOM_MAX, Math.max(FIXED_LAYOUT_ZOOM_MIN, stepped));
  };

  const syncZoomControls = (): void => {
    zoomGroup.hidden = !zoomVisible;
    if (zoomVisible) {
      if (zoomGroup.parentNode !== root) {
        if (typeof root.insertBefore === 'function' && navGroup.parentNode === root) {
          root.insertBefore(zoomGroup, navGroup);
        } else {
          root.append(zoomGroup);
        }
      }
    } else if (zoomGroup.parentNode === root && typeof zoomGroup.remove === 'function') {
      zoomGroup.remove();
    }
    zoomResetButton.disabled = !zoomVisible;
    zoomFitWidthButton.disabled = !zoomVisible;
    zoomResetButton.setAttribute('aria-pressed', currentZoom === 'fit-page' ? 'true' : 'false');
    zoomFitWidthButton.setAttribute('aria-pressed', currentZoom === 'fit-width' ? 'true' : 'false');
    zoomValue.textContent =
      currentZoom === 'fit-page'
        ? 'Fit page'
        : currentZoom === 'fit-width'
          ? 'Fit width'
          : `${Math.round(currentZoom * 100)}%`;

    const nextOutDisabled = !zoomVisible || (typeof currentZoom === 'number' && currentZoom <= FIXED_LAYOUT_ZOOM_MIN);
    const nextInDisabled = !zoomVisible || (typeof currentZoom === 'number' && currentZoom >= FIXED_LAYOUT_ZOOM_MAX);

    const activeElement = typeof document !== 'undefined' ? document.activeElement : null;
    if (zoomVisible && activeElement === zoomOutButton && nextOutDisabled) {
      zoomInButton.disabled = nextInDisabled;
      if (!nextInDisabled) {
        zoomInButton.focus();
      }
      zoomOutButton.disabled = true;
    } else if (zoomVisible && activeElement === zoomInButton && nextInDisabled) {
      zoomOutButton.disabled = nextOutDisabled;
      if (!nextOutDisabled) {
        zoomOutButton.focus();
      }
      zoomInButton.disabled = true;
    } else {
      zoomOutButton.disabled = nextOutDisabled;
      zoomInButton.disabled = nextInDisabled;
    }
  };
  const navGroup = document.createElement('div');
  navGroup.className = 'reader-nav-group';

  const prevSectionButton = document.createElement('button');
  prevSectionButton.id = 'prev-section';
  prevSectionButton.type = 'button';
  prevSectionButton.className = 'button';
  prevSectionButton.textContent = 'Previous section';

  const sectionIndicator = document.createElement('span');
  sectionIndicator.id = 'section-indicator';
  sectionIndicator.className = 'section-indicator';
  sectionIndicator.textContent = 'Section 1 of 1';

  const nextSectionButton = document.createElement('button');
  nextSectionButton.id = 'next-section';
  nextSectionButton.type = 'button';
  nextSectionButton.className = 'button';
  nextSectionButton.textContent = 'Next section';

  navGroup.append(prevSectionButton, sectionIndicator, nextSectionButton);
  root.append(
    backToLibraryButton,
    tocToggleButton,
    settingsToggleButton,
    searchToggleButton,
    bookmarkToggleButton,
    bookmarksToggleButton,
    highlightsToggleButton,
    whosWhoToggleButton,
    illustrateSceneButton,
    readAloudButton,
    modeGroup,
    navGroup,
  );
  syncZoomControls();

  backToLibraryButton.addEventListener('click', callbacks.onBackToLibrary);
  historyBackButton.addEventListener('click', () => {
    callbacks.onHistoryBack?.();
  });
  tocToggleButton.addEventListener('click', callbacks.onToggleToc);
  settingsToggleButton.addEventListener('click', () => {
    callbacks.onToggleSettings?.();
  });
  searchToggleButton.addEventListener('click', () => {
    callbacks.onToggleSearch?.();
  });
  bookmarkToggleButton.addEventListener('click', () => {
    callbacks.onToggleBookmark?.();
  });
  bookmarksToggleButton.addEventListener('click', () => {
    callbacks.onToggleBookmarks?.();
  });
  highlightsToggleButton.addEventListener('click', () => {
    callbacks.onToggleHighlights?.();
  });
  whosWhoToggleButton.addEventListener('click', () => {
    callbacks.onToggleWhosWho?.();
  });
  illustrateSceneButton.addEventListener('click', () => {
    if (!illustrateSceneButton.disabled) {
      callbacks.onIllustrateScene?.();
    }
  });
  readAloudButton.addEventListener('click', () => {
    callbacks.onToggleReadAloud?.();
  });
  readAloudControlsToggle.addEventListener('click', () => {
    callbacks.onToggleReadAloudControls?.();
  });
  readingModeSelect.addEventListener('change', () => {
    const nextLayout: ReadingLayout = readingModeSelect.value === 'paginated' ? 'paginated' : 'scrolled';
    callbacks.onLayoutChange(nextLayout);
  });
  zoomOutButton.addEventListener('click', () => {
    const nextZoom = stepZoom(-FIXED_LAYOUT_ZOOM_STEP);
    if (nextZoom !== currentZoom) {
      callbacks.onZoomChange?.(nextZoom);
    }
  });
  zoomResetButton.addEventListener('click', () => {
    callbacks.onZoomChange?.('fit-page');
  });
  zoomFitWidthButton.addEventListener('click', () => {
    callbacks.onZoomChange?.('fit-width');
  });
  zoomInButton.addEventListener('click', () => {
    const nextZoom = stepZoom(FIXED_LAYOUT_ZOOM_STEP);
    if (nextZoom !== currentZoom) {
      callbacks.onZoomChange?.(nextZoom);
    }
  });
  prevSectionButton.addEventListener('click', callbacks.onNavigatePrevious);
  nextSectionButton.addEventListener('click', callbacks.onNavigateNext);

  root.addEventListener('focusin', (event) => {
    const target = event.target;
    if (
      !target ||
      typeof target !== 'object' ||
      typeof (target as HTMLElement).getBoundingClientRect !== 'function' ||
      typeof root.getBoundingClientRect !== 'function'
    ) {
      return;
    }
    if (root.scrollWidth <= root.clientWidth) {
      return;
    }
    const toolbarRect = root.getBoundingClientRect();
    const targetRect = (target as HTMLElement).getBoundingClientRect();
    const pad = 8;
    if (targetRect.right + pad > toolbarRect.right) {
      root.scrollLeft += targetRect.right + pad - toolbarRect.right;
    } else if (targetRect.left - pad < toolbarRect.left) {
      root.scrollLeft -= toolbarRect.left - (targetRect.left - pad);
    }
  });

  return {
    root,
    setLayoutValue(layout: ReadingLayout): void {
      readingModeSelect.value = layout;
    },
    setLayoutDisabled(disabled: boolean): void {
      readingModeSelect.disabled = disabled;
      if (disabled) {
        readingModeSelect.title = 'Fixed-layout book: layout switching is unavailable.';
        readingModeSelect.setAttribute('aria-describedby', modeHint.id);
        modeHint.hidden = false;
      } else {
        readingModeSelect.removeAttribute('title');
        readingModeSelect.removeAttribute('aria-describedby');
        modeHint.hidden = true;
      }
    },
    setZoomVisible(visible: boolean): void {
      zoomVisible = visible;
      syncZoomControls();
    },
    setZoomValue(zoom: FixedLayoutZoom): void {
      currentZoom = zoom;
      syncZoomControls();
    },
    setTocExpanded(expanded: boolean): void {
      tocToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusTocToggle(): void {
      tocToggleButton.focus();
    },
    setSettingsExpanded(expanded: boolean): void {
      settingsToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    setSettingsDisabled(disabled: boolean): void {
      settingsToggleButton.disabled = disabled;
      if (!disabled) {
        settingsToggleButton.removeAttribute('title');
        settingsToggleButton.removeAttribute('aria-describedby');
      }
    },
    focusSettingsToggle(): void {
      settingsToggleButton.focus();
    },
    setSearchExpanded(expanded: boolean): void {
      searchToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusSearchToggle(): void {
      searchToggleButton.focus();
    },
    setBookmarked(bookmarked: boolean): void {
      bookmarkToggleButton.setAttribute('aria-pressed', bookmarked ? 'true' : 'false');
    },
    focusBookmarkToggle(): void {
      bookmarkToggleButton.focus();
    },
    setBookmarksExpanded(expanded: boolean): void {
      bookmarksToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusBookmarksToggle(): void {
      bookmarksToggleButton.focus();
    },
    setHighlightsExpanded(expanded: boolean): void {
      highlightsToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusHighlightsToggle(): void {
      highlightsToggleButton.focus();
    },
    setWhosWhoExpanded(expanded: boolean): void {
      whosWhoToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusWhosWhoToggle(): void {
      whosWhoToggleButton.focus();
    },
    setIllustrateSceneEnabled(enabled: boolean): void {
      illustrateSceneButton.disabled = !enabled;
    },
    focusIllustrateSceneButton(): void {
      if (!illustrateSceneButton.disabled) {
        illustrateSceneButton.focus();
      } else {
        settingsToggleButton.focus();
      }
    },
    setReadAloudState(state: ReadAloudState): void {
      if (state === 'playing' || state === 'paused') {
        readAloudButton.setAttribute('aria-pressed', state === 'playing' ? 'true' : 'mixed');
        readAloudButton.textContent = state === 'playing' ? 'Pause read aloud' : 'Resume read aloud';
        if (readAloudControlsToggle.parentNode !== root) {
          if (typeof root.insertBefore === 'function' && modeGroup.parentNode === root) {
            root.insertBefore(readAloudControlsToggle, modeGroup);
          } else {
            root.append(readAloudControlsToggle);
          }
        }
      } else {
        readAloudButton.setAttribute('aria-pressed', 'false');
        readAloudButton.textContent = 'Read aloud';
        if (typeof document !== 'undefined' && document.activeElement === readAloudControlsToggle) {
          readAloudButton.focus();
        }
        if (readAloudControlsToggle.parentNode === root && typeof readAloudControlsToggle.remove === 'function') {
          readAloudControlsToggle.remove();
        }
      }
    },
    focusReadAloudToggle(): void {
      readAloudButton.focus();
    },
    setReadAloudControlsExpanded(expanded: boolean): void {
      readAloudControlsToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusReadAloudControlsToggle(): void {
      if (readAloudControlsToggle.parentNode === root) {
        readAloudControlsToggle.focus();
      } else {
        readAloudButton.focus();
      }
    },
    setHistoryBackVisible(visible: boolean): void {
      if (visible) {
        if (historyBackButton.parentNode !== root) {
          if (typeof root.insertBefore === 'function' && tocToggleButton.parentNode === root) {
            root.insertBefore(historyBackButton, tocToggleButton);
          } else {
            root.append(historyBackButton);
          }
        }
      } else {
        if (typeof document !== 'undefined' && document.activeElement === historyBackButton) {
          backToLibraryButton.focus();
        }
        if (historyBackButton.parentNode === root && typeof historyBackButton.remove === 'function') {
          historyBackButton.remove();
        }
      }
    },
    updateNavigationState(state: ToolbarNavigationState): void {
      sectionIndicator.textContent = `Section ${state.currentSection} of ${state.totalSections}`;
      const nextPrevDisabled = state.paginated ? (state.atStart ?? false) : state.atFirstSection;
      const nextNextDisabled = state.paginated ? (state.atEnd ?? false) : state.atLastSection;

      if (state.paginated) {
        prevSectionButton.textContent = 'Previous page';
        nextSectionButton.textContent = 'Next page';
      } else {
        prevSectionButton.textContent = 'Previous section';
        nextSectionButton.textContent = 'Next section';
      }

      const activeElement = document.activeElement;
      if (activeElement === prevSectionButton && nextPrevDisabled) {
        nextSectionButton.disabled = nextNextDisabled;
        if (!nextNextDisabled) {
          nextSectionButton.focus();
        } else {
          callbacks.onNavigationFocusFallback?.();
        }
        prevSectionButton.disabled = true;
      } else if (activeElement === nextSectionButton && nextNextDisabled) {
        prevSectionButton.disabled = nextPrevDisabled;
        if (!nextPrevDisabled) {
          prevSectionButton.focus();
        } else {
          callbacks.onNavigationFocusFallback?.();
        }
        nextSectionButton.disabled = true;
      } else {
        prevSectionButton.disabled = nextPrevDisabled;
        nextSectionButton.disabled = nextNextDisabled;
      }
    },
  };
}
