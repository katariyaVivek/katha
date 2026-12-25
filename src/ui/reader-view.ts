import {
  DEFAULT_FIXED_LAYOUT_ZOOM,
  DEFAULT_READING_TYPOGRAPHY,
  type BookPosition,
  type BookSession,
  type ExternalLinkActivation,
  type FixedLayoutZoom,
  type FootnoteContent,
  type HighlightSelection,
  type HighlightSentenceStep,
  type ReadingLayout,
  type ReadingTheme,
  type ReadingTypography,
  type RenditionOrientation,
  type SearchMatch,
  type TocItem,
} from '../renderer';
import type { CharacterAppearanceLocation, WhosWhoCharacter } from '../analysis/whos-who';
import type { ReadAloudState } from '../speech/read-aloud';
import type { StoredBookmark, StoredHighlight } from '../storage';
import { createBookmarksPanel, type BookmarksPanel } from './bookmarks-panel';
import { createExternalLinkDialog, type ExternalLinkDialog } from './external-link-dialog';
import { createFootnoteDialog, type FootnoteDialog } from './footnote-dialog';
import { createHighlightsPanel, type HighlightsPanel } from './highlights-panel';
import { createReaderToolbar, type ReaderToolbar } from './reader-toolbar';
import { createReaderViewport, type ReaderViewport } from './reader-viewport';
import { createSearchPanel, type SearchPanel } from './search-panel';
import { createTocPanel, findActiveTocHref, renderTocList, syncActiveTocItem, type TocPanel } from './toc-panel';
import { createTypographyPanel, type TypographyPanel } from './typography-panel';
import { createWhosWhoPanel, type AppearanceKind, type WhosWhoPanel } from './whos-who-panel';

function isNarrowViewport(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 47.99rem)').matches
    : window.innerWidth < 768;
}

function isFormControlTarget(target: EventTarget | null): boolean {
  if (
    target === null ||
    typeof target !== 'object' ||
    !('nodeType' in target) ||
    (target as { nodeType?: unknown }).nodeType !== 1
  ) {
    return false;
  }
  const element = target as { isContentEditable?: unknown; tagName?: unknown };
  if (element.isContentEditable === true) {
    return true;
  }
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

function isOrientationMismatch(orientation: RenditionOrientation): boolean {
  if (orientation === 'auto' || typeof window === 'undefined') {
    return false;
  }
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0) {
    return false;
  }
  if (orientation === 'landscape') {
    return height > width;
  }
  return width > height;
}

export function isPaginatedNavigation(session: BookSession): boolean {
  return session.currentLayout() === 'paginated';
}

export interface ReaderViewCallbacks {
  readonly onBackToLibrary: () => void;
  readonly onLayoutChange: (layout: ReadingLayout) => void;
  readonly onZoomChange?: (zoom: FixedLayoutZoom) => void;
  readonly onTypographyChange?: (update: Partial<ReadingTypography>) => void;
  readonly onThemeChange?: (theme: ReadingTheme) => void;
  readonly onTypographyReset?: () => void;
  readonly onNavigatePrevious: () => void;
  readonly onNavigateNext: () => void;
  readonly onSelectTocItem: (item: TocItem) => void;
  readonly onGoToFootnote?: (href: string) => void;
  readonly onConfirmExternalLink?: (link: ExternalLinkActivation) => void;
  readonly onSearchSubmit?: (query: string) => void;
  readonly onSearchClear?: () => void;
  readonly onSelectSearchMatch?: (match: SearchMatch) => void;
  readonly onSearchClose?: () => void;
  readonly onToggleBookmark?: () => void;
  readonly onSelectBookmark?: (bookmark: StoredBookmark) => void;
  readonly onRemoveBookmark?: (bookmark: StoredBookmark) => void;
  readonly onQuickHighlight?: () => void;
  readonly onOpenHighlightNoteComposer?: () => void;
  readonly onSelectHighlightSentence?: (step: HighlightSentenceStep, extend: boolean) => void;
  readonly onClearHighlightSelection?: () => void;
  readonly onSaveNewHighlight?: (note: string) => void;
  readonly onSelectHighlight?: (highlight: StoredHighlight) => void;
  readonly onSaveHighlightNote?: (highlight: StoredHighlight, note: string) => void;
  readonly onRemoveHighlight?: (highlight: StoredHighlight) => void;
  readonly onWhosWhoOpen?: () => void;
  readonly onSelectCharacterAppearance?: (
    character: WhosWhoCharacter,
    kind: AppearanceKind,
    location: CharacterAppearanceLocation,
  ) => void;
  readonly onToggleReadAloud?: () => void;
}

export interface ReaderView {
  readonly root: HTMLElement;
  readonly toolbar: ReaderToolbar;
  readonly tocPanel: TocPanel;
  readonly typographyPanel: TypographyPanel;
  readonly searchPanel: SearchPanel;
  readonly bookmarksPanel: BookmarksPanel;
  readonly highlightsPanel: HighlightsPanel;
  readonly whosWhoPanel: WhosWhoPanel;
  readonly viewport: ReaderViewport;
  readonly footnoteDialog: FootnoteDialog;
  readonly externalLinkDialog: ExternalLinkDialog;
  isHidden(): boolean;
  setHidden(hidden: boolean): void;
  isTocOpen(): boolean;
  setTocOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleToc(): void;
  isSettingsOpen(): boolean;
  setSettingsOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleSettings(): void;
  isSearchOpen(): boolean;
  setSearchOpen(open: boolean, options?: { readonly restoreFocus?: boolean; readonly preserveHighlights?: boolean }): void;
  toggleSearch(): void;
  isBookmarksOpen(): boolean;
  setBookmarksOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleBookmarks(): void;
  setBookmarked(bookmarked: boolean): void;
  isHighlightsOpen(): boolean;
  setHighlightsOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleHighlights(): void;
  isWhosWhoOpen(): boolean;
  setWhosWhoOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleWhosWho(): void;
  setHighlightSelection(selection: HighlightSelection | null, options?: { readonly focusNote?: boolean }): void;
  isFootnoteOpen(): boolean;
  showFootnote(footnote: FootnoteContent): void;
  closeFootnote(options?: { readonly restoreFocus?: boolean }): void;
  isExternalLinkOpen(): boolean;
  showExternalLink(link: ExternalLinkActivation): void;
  closeExternalLink(options?: { readonly restoreFocus?: boolean }): void;
  setTypographyValues(typography: ReadingTypography): void;
  setThemeValue(theme: ReadingTheme): void;
  setZoomValue(zoom: FixedLayoutZoom): void;
  setReadAloudState(state: ReadAloudState): void;
  setSelectedTocHref(href: string | null): void;
  syncTocLocation(session: BookSession, position: BookPosition): void;
  updateSectionControls(session: BookSession, position: BookPosition): void;
  showSession(session: BookSession): void;
  resetForLibrary(): void;
  closeTocIfNarrow(): void;
  closeSearchIfNarrow(): void;
  closeBookmarksIfNarrow(): void;
  closeHighlightsIfNarrow(): void;
  closeWhosWhoIfNarrow(): void;
  handleContentKeydown(event: KeyboardEvent): void;
  bindKeyboardShortcuts(getActiveSession: () => BookSession | null): void;
}

/**
 * Composes the reader section (`<section id="reader-view">`) from the toolbar,
 * TOC panel, Reading settings panel, and viewport.
 */
export function createReaderView(
  mainEl: HTMLElement,
  initialLayout: ReadingLayout,
  callbacks: ReaderViewCallbacks,
  initialTypography: ReadingTypography = DEFAULT_READING_TYPOGRAPHY,
  initialTheme: ReadingTheme = 'light',
): ReaderView {
  let tocOpen = false;
  let settingsOpen = false;
  let searchOpen = false;
  let bookmarksOpen = false;
  let highlightsOpen = false;
  let whosWhoOpen = false;
  let footnoteOpen = false;
  let activeFootnote: FootnoteContent | null = null;
  let externalLinkOpen = false;
  let activeExternalLink: ExternalLinkActivation | null = null;
  let selectedTocHref: string | null = null;
  let activeIsFixedLayout = false;
  let activeRenditionOrientation: RenditionOrientation = 'auto';
  let orientationHintDismissed = false;

  const root = document.createElement('section');
  root.id = 'reader-view';
  root.setAttribute('aria-label', 'Book reader');
  root.hidden = true;

  const tocPanel = createTocPanel();
  const typographyPanel = createTypographyPanel(
    initialTypography,
    {
      onChange: (update) => {
        callbacks.onTypographyChange?.(update);
      },
      onThemeChange: (theme) => {
        callbacks.onThemeChange?.(theme);
      },
      onReset: () => {
        callbacks.onTypographyReset?.();
      },
    },
    initialTheme,
  );
  const searchPanel = createSearchPanel({
    onSubmit: (query) => {
      callbacks.onSearchSubmit?.(query);
    },
    onClear: () => {
      callbacks.onSearchClear?.();
    },
    onSelectMatch: (match) => {
      callbacks.onSelectSearchMatch?.(match);
    },
  });
  const bookmarksPanel = createBookmarksPanel({
    onSelectBookmark: (bookmark) => {
      callbacks.onSelectBookmark?.(bookmark);
    },
    onRemoveBookmark: (bookmark) => {
      callbacks.onRemoveBookmark?.(bookmark);
    },
  });
  const highlightsPanel = createHighlightsPanel({
    onSelectSentence: (step, extend) => {
      callbacks.onSelectHighlightSentence?.(step, extend);
    },
    onClearSelection: () => {
      callbacks.onClearHighlightSelection?.();
    },
    onSaveNewHighlight: (note) => {
      callbacks.onSaveNewHighlight?.(note);
    },
    onSelectHighlight: (highlight) => {
      callbacks.onSelectHighlight?.(highlight);
    },
    onSaveHighlightNote: (highlight, note) => {
      callbacks.onSaveHighlightNote?.(highlight, note);
    },
    onRemoveHighlight: (highlight) => {
      callbacks.onRemoveHighlight?.(highlight);
    },
  });
  const whosWhoPanel = createWhosWhoPanel({
    onSelectAppearance: (character, kind, location) => {
      callbacks.onSelectCharacterAppearance?.(character, kind, location);
    },
  });
  const viewport = createReaderViewport();

  const readerBody = document.createElement('div');
  readerBody.id = 'reader-body';
  readerBody.className = 'reader-body';
  readerBody.append(
    tocPanel.root,
    typographyPanel.root,
    searchPanel.root,
    bookmarksPanel.root,
    highlightsPanel.root,
    whosWhoPanel.root,
    viewport.root,
  );

  const syncPanelLayoutClasses = (): void => {
    const anyPanelOpen = tocOpen || settingsOpen || searchOpen || bookmarksOpen || highlightsOpen || whosWhoOpen;
    readerBody.classList.toggle('is-toc-open', anyPanelOpen);
    readerBody.classList.toggle('is-panel-open', anyPanelOpen);
    mainEl.classList.toggle('has-toc-open', anyPanelOpen);
    mainEl.classList.toggle('has-panel-open', anyPanelOpen);
  };

  const setWhosWhoOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && bookmarksOpen) {
      bookmarksOpen = false;
      bookmarksPanel.setHidden(true);
      toolbar.setBookmarksExpanded(false);
    }
    if (open && highlightsOpen) {
      highlightsOpen = false;
      highlightsPanel.setHidden(true);
      toolbar.setHighlightsExpanded(false);
    }
    const wasOpen = whosWhoOpen;
    whosWhoOpen = open;
    whosWhoPanel.setHidden(!open);
    toolbar.setWhosWhoExpanded(open);
    syncPanelLayoutClasses();
    if (open && !wasOpen) {
      callbacks.onWhosWhoOpen?.();
    }
    if (!open && options?.restoreFocus) {
      toolbar.focusWhosWhoToggle();
    }
  };

  const setHighlightsOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && bookmarksOpen) {
      bookmarksOpen = false;
      bookmarksPanel.setHidden(true);
      toolbar.setBookmarksExpanded(false);
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
    }
    highlightsOpen = open;
    highlightsPanel.setHidden(!open);
    toolbar.setHighlightsExpanded(open);
    syncPanelLayoutClasses();
    if (!open && options?.restoreFocus) {
      toolbar.focusHighlightsToggle();
    }
  };

  const setBookmarksOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && highlightsOpen) {
      highlightsOpen = false;
      highlightsPanel.setHidden(true);
      toolbar.setHighlightsExpanded(false);
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
    }
    bookmarksOpen = open;
    bookmarksPanel.setHidden(!open);
    toolbar.setBookmarksExpanded(open);
    syncPanelLayoutClasses();
    if (!open && options?.restoreFocus) {
      toolbar.focusBookmarksToggle();
    }
  };

  const setSearchOpen = (
    open: boolean,
    options?: { readonly restoreFocus?: boolean; readonly preserveHighlights?: boolean },
  ): void => {
    const wasOpen = searchOpen;
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && bookmarksOpen) {
      bookmarksOpen = false;
      bookmarksPanel.setHidden(true);
      toolbar.setBookmarksExpanded(false);
    }
    if (open && highlightsOpen) {
      highlightsOpen = false;
      highlightsPanel.setHidden(true);
      toolbar.setHighlightsExpanded(false);
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
    }
    searchOpen = open;
    searchPanel.setHidden(!open);
    toolbar.setSearchExpanded(open);
    syncPanelLayoutClasses();
    if (open) {
      searchPanel.focusInput();
    } else if (wasOpen && !options?.preserveHighlights) {
      callbacks.onSearchClose?.();
    }
    if (!open && options?.restoreFocus) {
      toolbar.focusSearchToggle();
    }
  };

  const setSettingsOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && bookmarksOpen) {
      bookmarksOpen = false;
      bookmarksPanel.setHidden(true);
      toolbar.setBookmarksExpanded(false);
    }
    if (open && highlightsOpen) {
      highlightsOpen = false;
      highlightsPanel.setHidden(true);
      toolbar.setHighlightsExpanded(false);
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
    }
    settingsOpen = open;
    typographyPanel.setHidden(!open);
    toolbar.setSettingsExpanded(open);
    syncPanelLayoutClasses();
    if (!open && options?.restoreFocus) {
      toolbar.focusSettingsToggle();
    }
  };

  const setTocOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && bookmarksOpen) {
      bookmarksOpen = false;
      bookmarksPanel.setHidden(true);
      toolbar.setBookmarksExpanded(false);
    }
    if (open && highlightsOpen) {
      highlightsOpen = false;
      highlightsPanel.setHidden(true);
      toolbar.setHighlightsExpanded(false);
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
    }
    tocOpen = open;
    tocPanel.setHidden(!open);
    toolbar.setTocExpanded(open);
    syncPanelLayoutClasses();
    if (!open && options?.restoreFocus) {
      toolbar.focusTocToggle();
    }
  };

  const toolbar = createReaderToolbar(initialLayout, {
    onBackToLibrary: callbacks.onBackToLibrary,
    onToggleToc: () => {
      if (root.hidden) {
        return;
      }
      setTocOpen(!tocOpen);
    },
    onToggleSettings: () => {
      if (root.hidden) {
        return;
      }
      setSettingsOpen(!settingsOpen);
    },
    onToggleSearch: () => {
      if (root.hidden) {
        return;
      }
      setSearchOpen(!searchOpen);
    },
    onToggleBookmark: () => {
      if (root.hidden) {
        return;
      }
      callbacks.onToggleBookmark?.();
    },
    onToggleBookmarks: () => {
      if (root.hidden) {
        return;
      }
      setBookmarksOpen(!bookmarksOpen);
    },
    onToggleHighlights: () => {
      if (root.hidden) {
        return;
      }
      setHighlightsOpen(!highlightsOpen);
    },
    onToggleWhosWho: () => {
      if (root.hidden) {
        return;
      }
      setWhosWhoOpen(!whosWhoOpen);
    },
    onToggleReadAloud: () => {
      if (root.hidden) {
        return;
      }
      callbacks.onToggleReadAloud?.();
    },
    onLayoutChange: callbacks.onLayoutChange,
    onZoomChange: (zoom) => {
      callbacks.onZoomChange?.(zoom);
    },
    onNavigatePrevious: callbacks.onNavigatePrevious,
    onNavigateNext: callbacks.onNavigateNext,
    onNavigationFocusFallback: () => {
      viewport.focus();
    },
  });

  const closeExternalLink = (options?: { readonly restoreFocus?: boolean }): void => {
    if (!externalLinkOpen) {
      return;
    }
    const previous = activeExternalLink;
    activeExternalLink = null;
    externalLinkOpen = false;
    externalLinkDialog.hide();
    root.classList.remove('has-external-link-open');
    if (options?.restoreFocus) {
      const restored = previous?.restoreFocus() ?? false;
      if (!restored) {
        viewport.focus();
      }
    }
  };

  const showExternalLink = (link: ExternalLinkActivation): void => {
    if (root.hidden) {
      return;
    }
    closeFootnote({ restoreFocus: false });
    activeExternalLink = link;
    externalLinkOpen = true;
    externalLinkDialog.show(link);
    root.classList.add('has-external-link-open');
    externalLinkDialog.focus();
  };

  const externalLinkDialog = createExternalLinkDialog({
    onConfirm: () => {
      const link = activeExternalLink;
      closeExternalLink({ restoreFocus: false });
      if (link) {
        callbacks.onConfirmExternalLink?.(link);
      }
    },
    onCancel: () => {
      closeExternalLink({ restoreFocus: true });
    },
  });

  const closeFootnote = (options?: { readonly restoreFocus?: boolean }): void => {
    if (!footnoteOpen) {
      return;
    }
    const previous = activeFootnote;
    activeFootnote = null;
    footnoteOpen = false;
    footnoteDialog.hide();
    root.classList.remove('has-footnote-open');
    if (options?.restoreFocus) {
      const restored = previous?.restoreFocus() ?? false;
      if (!restored) {
        viewport.focus();
      }
    }
  };

  const showFootnote = (footnote: FootnoteContent): void => {
    if (root.hidden) {
      return;
    }
    closeExternalLink({ restoreFocus: false });
    activeFootnote = footnote;
    footnoteOpen = true;
    footnoteDialog.show(footnote);
    root.classList.add('has-footnote-open');
    footnoteDialog.focus();
  };

  const footnoteDialog = createFootnoteDialog({
    onClose: () => {
      closeFootnote({ restoreFocus: true });
    },
    onGoToNote: () => {
      const targetHref = activeFootnote?.targetHref;
      closeFootnote({ restoreFocus: false });
      if (targetHref) {
        callbacks.onGoToFootnote?.(targetHref);
      }
    },
  });

  const orientationBanner = document.createElement('div');
  orientationBanner.id = 'orientation-hint-banner';
  orientationBanner.className = 'orientation-banner';
  orientationBanner.setAttribute('role', 'status');
  orientationBanner.setAttribute('aria-live', 'polite');
  orientationBanner.hidden = true;

  const orientationMessage = document.createElement('p');
  orientationMessage.id = 'orientation-hint-message';
  orientationMessage.className = 'orientation-banner-message';

  const orientationDismissButton = document.createElement('button');
  orientationDismissButton.id = 'orientation-hint-dismiss';
  orientationDismissButton.type = 'button';
  orientationDismissButton.className = 'button orientation-banner-dismiss';
  orientationDismissButton.setAttribute('aria-label', 'Dismiss orientation hint');
  orientationDismissButton.textContent = 'Dismiss';

  orientationBanner.append(orientationMessage, orientationDismissButton);

  const syncOrientationHint = (): void => {
    if (
      root.hidden ||
      !activeIsFixedLayout ||
      orientationHintDismissed ||
      !isOrientationMismatch(activeRenditionOrientation)
    ) {
      orientationBanner.hidden = true;
      return;
    }
    orientationMessage.textContent =
      activeRenditionOrientation === 'landscape'
        ? 'This fixed-layout book is intended for landscape orientation. Rotate your device or widen the window for the best view.'
        : 'This fixed-layout book is intended for portrait orientation. Rotate your device or narrow the window for the best view.';
    orientationBanner.hidden = false;
  };

  orientationDismissButton.addEventListener('click', () => {
    orientationHintDismissed = true;
    orientationBanner.hidden = true;
    viewport.focus();
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', syncOrientationHint);
  }

  const selectionBar = document.createElement('div');
  selectionBar.id = 'highlight-selection-bar';
  selectionBar.className = 'highlight-selection-bar';
  selectionBar.setAttribute('role', 'region');
  selectionBar.setAttribute('aria-label', 'Highlight selection');
  selectionBar.hidden = true;

  const selectionBarText = document.createElement('p');
  selectionBarText.id = 'highlight-selection-bar-text';
  selectionBarText.className = 'highlight-selection-bar-text';

  const selectionBarActions = document.createElement('div');
  selectionBarActions.className = 'highlight-selection-bar-actions';

  const selectionSaveBtn = document.createElement('button');
  selectionSaveBtn.id = 'highlight-selection-save';
  selectionSaveBtn.type = 'button';
  selectionSaveBtn.className = 'button highlight-selection-bar-button';
  selectionSaveBtn.textContent = 'Highlight';

  const selectionNoteBtn = document.createElement('button');
  selectionNoteBtn.id = 'highlight-selection-note';
  selectionNoteBtn.type = 'button';
  selectionNoteBtn.className = 'button highlight-selection-bar-button';
  selectionNoteBtn.textContent = 'Add note';

  const selectionDismissBtn = document.createElement('button');
  selectionDismissBtn.id = 'highlight-selection-dismiss';
  selectionDismissBtn.type = 'button';
  selectionDismissBtn.className = 'button highlight-selection-bar-button';
  selectionDismissBtn.textContent = 'Dismiss';

  selectionSaveBtn.addEventListener('click', () => {
    callbacks.onQuickHighlight?.();
  });
  selectionNoteBtn.addEventListener('click', () => {
    callbacks.onOpenHighlightNoteComposer?.();
  });
  selectionDismissBtn.addEventListener('click', () => {
    callbacks.onClearHighlightSelection?.();
  });

  selectionBarActions.append(selectionSaveBtn, selectionNoteBtn, selectionDismissBtn);
  selectionBar.append(selectionBarText, selectionBarActions);

  const setHighlightSelection = (
    selection: HighlightSelection | null,
    options?: { readonly focusNote?: boolean },
  ): void => {
    highlightsPanel.setSelection(selection, options);
    if (!selection || root.hidden) {
      selectionBar.hidden = true;
      selectionBarText.textContent = '';
      return;
    }
    const preview =
      selection.text.length > 100 ? `${selection.text.slice(0, 97).trimEnd()}…` : selection.text;
    selectionBarText.textContent = `Selected: “${preview}”`;
    selectionBar.hidden = false;
  };

  root.append(
    toolbar.root,
    orientationBanner,
    selectionBar,
    readerBody,
    footnoteDialog.root,
    externalLinkDialog.root,
  );

  const syncTocLocation = (session: BookSession, position: BookPosition): void => {
    const activeHref = findActiveTocHref(session.toc, session.sections, position, selectedTocHref);
    if (selectedTocHref !== null && activeHref !== selectedTocHref) {
      selectedTocHref = null;
    }
    syncActiveTocItem(tocPanel.list, activeHref);
  };

  const updateSectionControls = (session: BookSession, position: BookPosition): void => {
    const total = session.sections.length;
    const current = position.sectionIndex + 1;
    toolbar.updateNavigationState({
      currentSection: current,
      totalSections: total,
      paginated: isPaginatedNavigation(session),
      atFirstSection: position.sectionIndex <= 0,
      atLastSection: position.sectionIndex >= total - 1,
      ...(position.atStart !== undefined ? { atStart: position.atStart } : {}),
      ...(position.atEnd !== undefined ? { atEnd: position.atEnd } : {}),
    });
    syncTocLocation(session, position);
  };

  const showSession = (session: BookSession): void => {
    selectedTocHref = null;
    closeExternalLink();
    closeFootnote();
    setTocOpen(false);
    setSettingsOpen(false);
    setSearchOpen(false);
    setBookmarksOpen(false);
    setHighlightsOpen(false);
    setWhosWhoOpen(false);
    setHighlightSelection(null);
    searchPanel.clear();
    whosWhoPanel.clear();
    mainEl.classList.add('is-reading');
    root.hidden = false;
    activeIsFixedLayout = !session.supportsLayoutSwitching && session.currentLayout() === 'paginated';
    activeRenditionOrientation = session.renditionOrientation;
    orientationHintDismissed = false;
    toolbar.setLayoutValue(session.currentLayout());
    toolbar.setLayoutDisabled(!session.supportsLayoutSwitching);
    toolbar.setZoomVisible(activeIsFixedLayout);
    toolbar.setZoomValue(activeIsFixedLayout ? session.getZoom() : DEFAULT_FIXED_LAYOUT_ZOOM);
    toolbar.setSettingsDisabled(false);
    toolbar.setReadAloudState('idle');
    syncOrientationHint();
    typographyPanel.setTypographyDisabled(!session.supportsTypography);
    typographyPanel.setValues(session.currentTypography());
    renderTocList(tocPanel.list, session.toc, (item) => {
      callbacks.onSelectTocItem(item);
    });
    updateSectionControls(session, session.currentPosition());
    viewport.focus();
  };

  const resetForLibrary = (): void => {
    selectedTocHref = null;
    activeIsFixedLayout = false;
    activeRenditionOrientation = 'auto';
    orientationHintDismissed = false;
    orientationBanner.hidden = true;
    orientationMessage.textContent = '';
    closeExternalLink();
    closeFootnote();
    setTocOpen(false);
    setSettingsOpen(false);
    setSearchOpen(false);
    setBookmarksOpen(false);
    setHighlightsOpen(false);
    setWhosWhoOpen(false);
    setHighlightSelection(null);
    searchPanel.clear();
    bookmarksPanel.clear();
    highlightsPanel.clear();
    whosWhoPanel.clear();
    toolbar.setBookmarked(false);
    toolbar.setZoomVisible(false);
    toolbar.setZoomValue(DEFAULT_FIXED_LAYOUT_ZOOM);
    tocPanel.clear();
    toolbar.setReadAloudState('idle');
    mainEl.classList.remove('is-reading');
    root.hidden = true;
  };

  let getActiveSession: (() => BookSession | null) | null = null;

  const handleContentKeydown = (event: KeyboardEvent): void => {
    const activeSession = getActiveSession?.() ?? null;
    if (!activeSession || root.hidden || event.defaultPrevented) {
      return;
    }
    if (externalLinkOpen && event.key === 'Escape') {
      event.preventDefault();
      closeExternalLink({ restoreFocus: true });
      return;
    }
    if (footnoteOpen && event.key === 'Escape') {
      event.preventDefault();
      closeFootnote({ restoreFocus: true });
      return;
    }
    if (highlightsOpen && event.key === 'Escape') {
      event.preventDefault();
      if (highlightsPanel.isEditingNote()) {
        highlightsPanel.cancelEditing({ restoreFocus: true });
      } else {
        setHighlightsOpen(false, { restoreFocus: true });
      }
      return;
    }
    if (whosWhoOpen && event.key === 'Escape') {
      event.preventDefault();
      setWhosWhoOpen(false, { restoreFocus: true });
      return;
    }
    if (!selectionBar.hidden && event.key === 'Escape') {
      event.preventDefault();
      callbacks.onClearHighlightSelection?.();
      return;
    }
    if (bookmarksOpen && event.key === 'Escape') {
      event.preventDefault();
      setBookmarksOpen(false, { restoreFocus: true });
      return;
    }
    if (searchOpen && event.key === 'Escape') {
      event.preventDefault();
      setSearchOpen(false, { restoreFocus: true });
      return;
    }
    if (settingsOpen && event.key === 'Escape') {
      event.preventDefault();
      setSettingsOpen(false, { restoreFocus: true });
      return;
    }
    if (tocOpen && event.key === 'Escape') {
      event.preventDefault();
      setTocOpen(false, { restoreFocus: true });
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      setSearchOpen(true);
      return;
    }
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.code === 'KeyB' &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      if (event.shiftKey) {
        setBookmarksOpen(!bookmarksOpen);
      } else {
        callbacks.onToggleBookmark?.();
      }
      return;
    }
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.code === 'KeyH' &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      if (event.shiftKey) {
        setHighlightsOpen(!highlightsOpen);
        if (highlightsOpen) {
          highlightsPanel.focusHeading();
        }
      } else {
        callbacks.onQuickHighlight?.();
      }
      return;
    }
    if (
      event.altKey &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.code === 'KeyW' &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      setWhosWhoOpen(!whosWhoOpen);
      if (whosWhoOpen) {
        whosWhoPanel.focusHeading();
      }
      return;
    }
    if (!isPaginatedNavigation(activeSession)) {
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (
      isFormControlTarget(event.target) ||
      tocPanel.containsTarget(event.target) ||
      typographyPanel.containsTarget(event.target) ||
      searchPanel.containsTarget(event.target) ||
      bookmarksPanel.containsTarget(event.target) ||
      highlightsPanel.containsTarget(event.target) ||
      whosWhoPanel.containsTarget(event.target) ||
      footnoteDialog.containsTarget(event.target) ||
      externalLinkDialog.containsTarget(event.target)
    ) {
      return;
    }

    const isRtl = activeSession.pageProgressionDirection === 'rtl';
    if (event.key === 'PageDown' || event.key === (isRtl ? 'ArrowLeft' : 'ArrowRight')) {
      event.preventDefault();
      callbacks.onNavigateNext();
    } else if (event.key === 'PageUp' || event.key === (isRtl ? 'ArrowRight' : 'ArrowLeft')) {
      event.preventDefault();
      callbacks.onNavigatePrevious();
    }
  };

  const bindKeyboardShortcuts = (resolveActiveSession: () => BookSession | null): void => {
    getActiveSession = resolveActiveSession;
    document.addEventListener('keydown', handleContentKeydown);
  };

  return {
    root,
    toolbar,
    tocPanel,
    typographyPanel,
    searchPanel,
    bookmarksPanel,
    highlightsPanel,
    whosWhoPanel,
    viewport,
    footnoteDialog,
    externalLinkDialog,
    isHidden: () => root.hidden,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
    },
    isTocOpen: () => tocOpen,
    setTocOpen,
    toggleToc(): void {
      setTocOpen(!tocOpen);
    },
    isSettingsOpen: () => settingsOpen,
    setSettingsOpen,
    toggleSettings(): void {
      setSettingsOpen(!settingsOpen);
    },
    isSearchOpen: () => searchOpen,
    setSearchOpen,
    toggleSearch(): void {
      setSearchOpen(!searchOpen);
    },
    isBookmarksOpen: () => bookmarksOpen,
    setBookmarksOpen,
    toggleBookmarks(): void {
      setBookmarksOpen(!bookmarksOpen);
    },
    setBookmarked(bookmarked: boolean): void {
      toolbar.setBookmarked(bookmarked);
    },
    isHighlightsOpen: () => highlightsOpen,
    setHighlightsOpen,
    toggleHighlights(): void {
      setHighlightsOpen(!highlightsOpen);
    },
    isWhosWhoOpen: () => whosWhoOpen,
    setWhosWhoOpen,
    toggleWhosWho(): void {
      setWhosWhoOpen(!whosWhoOpen);
    },
    setHighlightSelection,
    isFootnoteOpen: () => footnoteOpen,
    showFootnote,
    closeFootnote,
    isExternalLinkOpen: () => externalLinkOpen,
    showExternalLink,
    closeExternalLink,
    setTypographyValues(typography: ReadingTypography): void {
      typographyPanel.setValues(typography);
    },
    setThemeValue(theme: ReadingTheme): void {
      typographyPanel.setThemeValue(theme);
    },
    setZoomValue(zoom: FixedLayoutZoom): void {
      toolbar.setZoomValue(zoom);
    },
    setReadAloudState(state: ReadAloudState): void {
      toolbar.setReadAloudState(state);
    },
    setSelectedTocHref(href: string | null): void {
      selectedTocHref = href;
    },
    syncTocLocation,
    updateSectionControls,
    showSession,
    resetForLibrary,
    closeTocIfNarrow(): void {
      if (isNarrowViewport()) {
        setTocOpen(false);
      }
    },
    closeSearchIfNarrow(): void {
      if (isNarrowViewport()) {
        setSearchOpen(false, { preserveHighlights: true });
      }
    },
    closeBookmarksIfNarrow(): void {
      if (isNarrowViewport()) {
        setBookmarksOpen(false);
      }
    },
    closeHighlightsIfNarrow(): void {
      if (isNarrowViewport()) {
        setHighlightsOpen(false);
      }
    },
    closeWhosWhoIfNarrow(): void {
      if (isNarrowViewport()) {
        setWhosWhoOpen(false);
      }
    },
    handleContentKeydown,
    bindKeyboardShortcuts,
  };
}
