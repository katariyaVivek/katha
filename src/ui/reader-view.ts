import {
  DEFAULT_READING_TYPOGRAPHY,
  type BookPosition,
  type BookSession,
  type FootnoteContent,
  type ReadingLayout,
  type ReadingTheme,
  type ReadingTypography,
  type TocItem,
} from '../renderer';
import { createFootnoteDialog, type FootnoteDialog } from './footnote-dialog';
import { createReaderToolbar, type ReaderToolbar } from './reader-toolbar';
import { createReaderViewport, type ReaderViewport } from './reader-viewport';
import { createTocPanel, findActiveTocHref, renderTocList, syncActiveTocItem, type TocPanel } from './toc-panel';
import { createTypographyPanel, type TypographyPanel } from './typography-panel';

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

export function isPaginatedNavigation(session: BookSession): boolean {
  return session.currentLayout() === 'paginated' || !session.supportsLayoutSwitching;
}

export interface ReaderViewCallbacks {
  readonly onBackToLibrary: () => void;
  readonly onLayoutChange: (layout: ReadingLayout) => void;
  readonly onTypographyChange?: (update: Partial<ReadingTypography>) => void;
  readonly onThemeChange?: (theme: ReadingTheme) => void;
  readonly onTypographyReset?: () => void;
  readonly onNavigatePrevious: () => void;
  readonly onNavigateNext: () => void;
  readonly onSelectTocItem: (item: TocItem) => void;
  readonly onGoToFootnote?: (href: string) => void;
}

export interface ReaderView {
  readonly root: HTMLElement;
  readonly toolbar: ReaderToolbar;
  readonly tocPanel: TocPanel;
  readonly typographyPanel: TypographyPanel;
  readonly viewport: ReaderViewport;
  readonly footnoteDialog: FootnoteDialog;
  isHidden(): boolean;
  setHidden(hidden: boolean): void;
  isTocOpen(): boolean;
  setTocOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleToc(): void;
  isSettingsOpen(): boolean;
  setSettingsOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleSettings(): void;
  isFootnoteOpen(): boolean;
  showFootnote(footnote: FootnoteContent): void;
  closeFootnote(options?: { readonly restoreFocus?: boolean }): void;
  setTypographyValues(typography: ReadingTypography): void;
  setThemeValue(theme: ReadingTheme): void;
  setSelectedTocHref(href: string | null): void;
  syncTocLocation(session: BookSession, position: BookPosition): void;
  updateSectionControls(session: BookSession, position: BookPosition): void;
  showSession(session: BookSession): void;
  resetForLibrary(): void;
  closeTocIfNarrow(): void;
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
  let footnoteOpen = false;
  let activeFootnote: FootnoteContent | null = null;
  let selectedTocHref: string | null = null;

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
  const viewport = createReaderViewport();

  const readerBody = document.createElement('div');
  readerBody.id = 'reader-body';
  readerBody.className = 'reader-body';
  readerBody.append(tocPanel.root, typographyPanel.root, viewport.root);

  const syncPanelLayoutClasses = (): void => {
    const anyPanelOpen = tocOpen || settingsOpen;
    readerBody.classList.toggle('is-toc-open', anyPanelOpen);
    readerBody.classList.toggle('is-panel-open', anyPanelOpen);
    mainEl.classList.toggle('has-toc-open', anyPanelOpen);
    mainEl.classList.toggle('has-panel-open', anyPanelOpen);
  };

  const setSettingsOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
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
    onLayoutChange: callbacks.onLayoutChange,
    onNavigatePrevious: callbacks.onNavigatePrevious,
    onNavigateNext: callbacks.onNavigateNext,
    onNavigationFocusFallback: () => {
      viewport.focus();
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

  root.append(toolbar.root, readerBody, footnoteDialog.root);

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
    closeFootnote();
    setTocOpen(false);
    setSettingsOpen(false);
    mainEl.classList.add('is-reading');
    root.hidden = false;
    toolbar.setLayoutValue(session.currentLayout());
    toolbar.setLayoutDisabled(!session.supportsLayoutSwitching);
    toolbar.setSettingsDisabled(false);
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
    closeFootnote();
    setTocOpen(false);
    setSettingsOpen(false);
    tocPanel.clear();
    mainEl.classList.remove('is-reading');
    root.hidden = true;
  };

  let getActiveSession: (() => BookSession | null) | null = null;

  const handleContentKeydown = (event: KeyboardEvent): void => {
    const activeSession = getActiveSession?.() ?? null;
    if (!activeSession || root.hidden || event.defaultPrevented) {
      return;
    }
    if (footnoteOpen && event.key === 'Escape') {
      event.preventDefault();
      closeFootnote({ restoreFocus: true });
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
      footnoteDialog.containsTarget(event.target)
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
    viewport,
    footnoteDialog,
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
    isFootnoteOpen: () => footnoteOpen,
    showFootnote,
    closeFootnote,
    setTypographyValues(typography: ReadingTypography): void {
      typographyPanel.setValues(typography);
    },
    setThemeValue(theme: ReadingTheme): void {
      typographyPanel.setThemeValue(theme);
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
    handleContentKeydown,
    bindKeyboardShortcuts,
  };
}
