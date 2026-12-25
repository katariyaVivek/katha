import type { ReadingLayout } from '../renderer';
import type { ReadAloudState } from '../speech/read-aloud';

export interface ReaderToolbarCallbacks {
  readonly onBackToLibrary: () => void;
  readonly onToggleToc: () => void;
  readonly onToggleSettings?: () => void;
  readonly onToggleSearch?: () => void;
  readonly onToggleBookmark?: () => void;
  readonly onToggleBookmarks?: () => void;
  readonly onToggleReadAloud?: () => void;
  readonly onLayoutChange: (layout: ReadingLayout) => void;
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
  setReadAloudState(state: ReadAloudState): void;
  focusReadAloudToggle(): void;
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

  const readAloudButton = document.createElement('button');
  readAloudButton.id = 'read-aloud-toggle';
  readAloudButton.type = 'button';
  readAloudButton.className = 'button';
  readAloudButton.setAttribute('aria-pressed', 'false');
  readAloudButton.textContent = 'Read aloud';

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
    readAloudButton,
    modeGroup,
    navGroup,
  );

  backToLibraryButton.addEventListener('click', callbacks.onBackToLibrary);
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
  readAloudButton.addEventListener('click', () => {
    callbacks.onToggleReadAloud?.();
  });
  readingModeSelect.addEventListener('change', () => {
    const nextLayout: ReadingLayout = readingModeSelect.value === 'paginated' ? 'paginated' : 'scrolled';
    callbacks.onLayoutChange(nextLayout);
  });
  prevSectionButton.addEventListener('click', callbacks.onNavigatePrevious);
  nextSectionButton.addEventListener('click', callbacks.onNavigateNext);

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
    setReadAloudState(state: ReadAloudState): void {
      if (state === 'playing') {
        readAloudButton.setAttribute('aria-pressed', 'true');
        readAloudButton.textContent = 'Pause read aloud';
      } else if (state === 'paused') {
        readAloudButton.setAttribute('aria-pressed', 'mixed');
        readAloudButton.textContent = 'Resume read aloud';
      } else {
        readAloudButton.setAttribute('aria-pressed', 'false');
        readAloudButton.textContent = 'Read aloud';
      }
    },
    focusReadAloudToggle(): void {
      readAloudButton.focus();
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
