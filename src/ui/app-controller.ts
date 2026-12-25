import { appTitle } from '../app';
import {
  createBookRenderer,
  DEFAULT_READING_TYPOGRAPHY,
  EPUB_ARCHIVE_LIMITS,
  MalformedXhtmlError,
  UnsafeEpubArchiveError,
  type BookPosition,
  type BookSession,
  type ReadingLayout,
  type ReadingTheme,
  type ReadingTypography,
  type SearchMatch,
  type TocItem,
} from '../renderer';
import {
  createIndexedDbLibraryStore,
  createReadingPositionStore,
  LibraryStorageError,
  loadReadingPreferences,
  saveReadingPreferences,
  type LibraryStore,
  type ReadingPositionStore,
  type StoredBookMetadata,
  type StoredBookRecord,
  type StoredReadingPosition,
} from '../storage';
import { createReadAloudController } from '../speech/read-aloud';
import { createLibraryView } from './library-view';
import { createReaderView, isPaginatedNavigation } from './reader-view';
import { createStatusRegion } from './status-region';

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

export interface AppControllerOptions {
  readonly store?: LibraryStore;
  readonly positionStore?: ReadingPositionStore;
}

export type PageTurnDirection = 'next' | 'previous';

const THEME_LABELS: Readonly<Record<ReadingTheme, string>> = {
  light: 'Light',
  sepia: 'Sepia',
  dark: 'Dark',
  'high-contrast': 'High contrast',
};

export function resolveEffectiveTheme(explicitTheme?: ReadingTheme): ReadingTheme {
  if (explicitTheme !== undefined) {
    return explicitTheme;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const prefersMoreContrast = window.matchMedia('(prefers-contrast: more)').matches;
    if (prefersDark && prefersMoreContrast) {
      return 'high-contrast';
    }
    if (prefersDark) {
      return 'dark';
    }
  }
  return 'light';
}

function applyShellTheme(theme: ReadingTheme | undefined): void {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root) {
    return;
  }
  if (theme !== undefined) {
    root.setAttribute('data-theme', theme);
  } else {
    root.removeAttribute('data-theme');
  }
}

export function formatSectionAnnouncement(
  session: Pick<BookSession, 'sections'>,
  position: BookPosition,
): string {
  const total = session.sections.length;
  const current = position.sectionIndex + 1;
  const rawTitle = session.sections[position.sectionIndex]?.title;
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  return title.length > 0 ? `Section ${current} of ${total}: ${title}` : `Section ${current} of ${total}`;
}

export function formatPageTurnAnnouncement(
  session: Pick<BookSession, 'sections'>,
  position: BookPosition,
  direction?: PageTurnDirection,
): string {
  const total = session.sections.length;
  const current = position.sectionIndex + 1;
  const sectionLabel = `Section ${current} of ${total}`;
  const fraction = position.sectionFraction;
  const base =
    typeof fraction === 'number' && Number.isFinite(fraction)
      ? (() => {
          const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
          return percent === 0 ? `${sectionLabel}, start of section` : `${sectionLabel}, ${percent}%`;
        })()
      : sectionLabel;
  if (direction === 'next') {
    return `Next page, ${base}`;
  }
  if (direction === 'previous') {
    return `Previous page, ${base}`;
  }
  return base;
}

export function initKathaApp(options?: AppControllerOptions): void {
  const store = options?.store ?? createIndexedDbLibraryStore();
  const positionStore = options?.positionStore ?? createReadingPositionStore(store);

  const mainEl = getRequiredElement<HTMLElement>('app');
  const skipLink = getRequiredElement<HTMLAnchorElement>('skip-link');

  let activeSession: BookSession | null = null;
  let activeBookId: string | null = null;
  let lastSectionIndex: number | null = null;
  let lastSectionFraction: number | null = null;
  let lastCharacterOffset: number | null = null;
  let lastStatusMessage = '';
  let openRequestToken = 0;
  let searchRequestToken = 0;
  let readAloudRequestToken = 0;
  let activeSearchAbort: AbortController | null = null;
  const initialPrefs = loadReadingPreferences();
  let preferredLayout: ReadingLayout = initialPrefs.layout;
  let preferredTypography: ReadingTypography = {
    fontFamily: initialPrefs.fontFamily,
    fontSize: initialPrefs.fontSize,
    lineHeight: initialPrefs.lineHeight,
    margins: initialPrefs.margins,
  };
  let preferredTheme: ReadingTheme | undefined = initialPrefs.theme;
  applyShellTheme(preferredTheme);
  let currentBooks: StoredBookMetadata[] = [];
  let pendingUndo: {
    readonly record: StoredBookRecord;
    readonly savedPosition: StoredReadingPosition | null;
  } | null = null;

  const status = createStatusRegion({
    onUndo: () => {
      void undoLastRemoval();
    },
  });

  const clearPendingUndo = (): void => {
    pendingUndo = null;
    status.hideUndoAction();
  };

  const announceStatus = (message: string): void => {
    pendingUndo = null;
    lastStatusMessage = message;
    status.announceStatus(message);
  };

  const announceError = (message: string): void => {
    pendingUndo = null;
    lastStatusMessage = '';
    status.announceError(message);
  };

  const syncTrackedPosition = (position: BookPosition): void => {
    lastSectionIndex = position.sectionIndex;
    lastSectionFraction =
      typeof position.sectionFraction === 'number' && Number.isFinite(position.sectionFraction)
        ? position.sectionFraction
        : null;
    lastCharacterOffset = position.characterOffset;
  };

  const resetTrackedPosition = (): void => {
    lastSectionIndex = null;
    lastSectionFraction = null;
    lastCharacterOffset = null;
  };

  const libraryView = createLibraryView({
    onFileSelected: (file) => {
      void handleIncomingFile(file);
    },
    onReadBook: (bookId) => {
      void openStoredBook(bookId);
    },
    onRemoveBook: (book) => {
      void removeStoredBook(book);
    },
  });

  const applyTypographyUpdate = (update: Partial<ReadingTypography>, announcement: string): void => {
    const saved = saveReadingPreferences(update);
    preferredTypography = {
      fontFamily: saved.fontFamily,
      fontSize: saved.fontSize,
      lineHeight: saved.lineHeight,
      margins: saved.margins,
    };
    readerView.setTypographyValues(preferredTypography);
    if (!activeSession || !activeSession.supportsTypography) {
      return;
    }
    activeSession.setTypography(preferredTypography);
    announceStatus(announcement);
  };

  const formatTypographyAnnouncement = (update: Partial<ReadingTypography>): string => {
    if (update.fontFamily !== undefined) {
      const labels: Record<ReadingTypography['fontFamily'], string> = {
        publisher: 'Publisher',
        serif: 'Serif',
        'sans-serif': 'Sans-serif',
        monospace: 'Monospace',
      };
      return `Font set to ${labels[update.fontFamily]}.`;
    }
    if (update.fontSize !== undefined) {
      return `Font size set to ${update.fontSize}%.`;
    }
    if (update.lineHeight !== undefined) {
      const labels: Record<ReadingTypography['lineHeight'], string> = {
        compact: 'Compact',
        normal: 'Normal',
        relaxed: 'Relaxed',
        wide: 'Wide',
      };
      return `Line spacing set to ${labels[update.lineHeight]}.`;
    }
    if (update.margins !== undefined) {
      const labels: Record<ReadingTypography['margins'], string> = {
        narrow: 'Narrow',
        normal: 'Normal',
        wide: 'Wide',
      };
      return `Margins set to ${labels[update.margins]}.`;
    }
    return 'Updated reading settings.';
  };

  const applyThemeUpdate = (theme: ReadingTheme): void => {
    const saved = saveReadingPreferences({ theme });
    preferredTheme = saved.theme;
    applyShellTheme(preferredTheme);
    readerView.setThemeValue(resolveEffectiveTheme(preferredTheme));
    activeSession?.setTheme(preferredTheme);
    announceStatus(`Theme set to ${THEME_LABELS[theme]}.`);
  };

  const resetReadingSettings = (): void => {
    const saved = saveReadingPreferences({
      ...DEFAULT_READING_TYPOGRAPHY,
      theme: undefined,
    });
    preferredTypography = {
      fontFamily: saved.fontFamily,
      fontSize: saved.fontSize,
      lineHeight: saved.lineHeight,
      margins: saved.margins,
    };
    preferredTheme = saved.theme;
    applyShellTheme(preferredTheme);
    readerView.setTypographyValues(preferredTypography);
    readerView.setThemeValue(resolveEffectiveTheme(preferredTheme));
    if (activeSession) {
      if (activeSession.supportsTypography) {
        activeSession.setTypography(preferredTypography);
      }
      activeSession.setTheme(preferredTheme);
      announceStatus('Reset reading settings to defaults.');
    }
  };

  const readerView = createReaderView(
    mainEl,
    preferredLayout,
    {
      onBackToLibrary: () => {
        stopReadAloud();
        const previousId = activeBookId ?? undefined;
        const flushTime = Date.now();
        const savePromise = flushActivePosition(flushTime);
        activeBookId = null;
        // Synchronously clear activeBookId in localStorage, then persist to IDB after position flush
        void savePromise.then(() => positionStore.setActiveBook(null, Math.max(Date.now(), flushTime + 1)));
        void positionStore.setActiveBook(null, Math.max(Date.now(), flushTime + 1));
        void showLibraryView(previousId).then((shown) => {
          if (shown) {
            announceStatus('Returned to library.');
          }
        });
      },
      onLayoutChange: (nextLayout) => {
        stopReadAloud();
        preferredLayout = saveReadingPreferences({ layout: nextLayout }).layout;
        if (!activeSession || !activeSession.supportsLayoutSwitching) {
          return;
        }
        activeSession.setLayout(preferredLayout);
        const position = activeSession.currentPosition();
        readerView.updateSectionControls(activeSession, position);
        syncTrackedPosition(position);
        announceStatus(preferredLayout === 'paginated' ? 'Switched to paginated mode.' : 'Switched to scrolled mode.');
      },
      onTypographyChange: (update) => {
        applyTypographyUpdate(update, formatTypographyAnnouncement(update));
      },
      onThemeChange: (theme) => {
        applyThemeUpdate(theme);
      },
      onTypographyReset: () => {
        resetReadingSettings();
      },
      onNavigatePrevious: () => {
        navigatePrevious();
      },
      onNavigateNext: () => {
        navigateNext();
      },
      onSelectTocItem: (item) => {
        void handleSelectTocItem(item);
      },
      onGoToFootnote: (href) => {
        void handleGoToFootnote(href);
      },
      onSearchSubmit: (query) => {
        void handleSearchSubmit(query);
      },
      onSearchClear: () => {
        cancelInFlightSearch();
        activeSession?.clearSearchHighlights();
      },
      onSearchClose: () => {
        cancelInFlightSearch();
        activeSession?.clearSearchHighlights();
      },
      onSelectSearchMatch: (match) => {
        void handleSelectSearchMatch(match);
      },
      onToggleReadAloud: () => {
        void handleToggleReadAloud();
      },
    },
    preferredTypography,
    resolveEffectiveTheme(preferredTheme),
  );

  mainEl.replaceChildren(...status.elements, libraryView.root, readerView.root);

  const readAloud = createReadAloudController({
    onStateChange: (snapshot) => {
      readerView.setReadAloudState(snapshot.state);
      status.setPoliteAnnouncementsSuppressed(snapshot.state === 'playing');
    },
    onComplete: () => {
      status.setPoliteAnnouncementsSuppressed(false);
      announceStatus('Finished reading section.');
    },
    onError: (message) => {
      status.setPoliteAnnouncementsSuppressed(false);
      announceError(message);
    },
  });

  const stopReadAloud = (): void => {
    readAloudRequestToken += 1;
    readAloud.stop();
  };

  const handleToggleReadAloud = async (): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const currentState = readAloud.getState();
    if (currentState === 'playing') {
      readAloud.pause();
      announceStatus('Read aloud paused.');
      return;
    }
    if (currentState === 'paused') {
      readAloud.resume();
      return;
    }
    if (!readAloud.isSupported) {
      announceError('Read aloud is not supported in this browser.');
      return;
    }

    const session = activeSession;
    const token = ++readAloudRequestToken;
    try {
      const sentences = await session.readSectionSentences();
      if (activeSession !== session || token !== readAloudRequestToken) {
        return;
      }
      readAloud.play(sentences);
    } catch {
      if (activeSession === session && token === readAloudRequestToken) {
        announceError('Could not start read aloud for this section.');
      }
    }
  };

  const flushActivePosition = (updatedAt?: number): Promise<void> => {
    if (!activeSession || !activeBookId) {
      return Promise.resolve();
    }
    try {
      return positionStore.savePosition(activeBookId, activeSession.currentPosition(), updatedAt);
    } catch {
      return Promise.resolve();
    }
  };

  const updateSectionControls = (session: BookSession, position: BookPosition): void => {
    readerView.updateSectionControls(session, position);
    const nextFraction =
      typeof position.sectionFraction === 'number' && Number.isFinite(position.sectionFraction)
        ? position.sectionFraction
        : null;

    if (lastSectionIndex !== null && lastSectionIndex !== position.sectionIndex) {
      stopReadAloud();
      readerView.closeFootnote();
      announceStatus(formatSectionAnnouncement(session, position));
    } else if (lastSectionIndex !== null && isPaginatedNavigation(session)) {
      const fractionChanged =
        nextFraction !== null &&
        (lastSectionFraction !== null
          ? Math.abs(nextFraction - lastSectionFraction) > 1e-6
          : nextFraction > 1e-6);
      const offsetChanged =
        lastCharacterOffset !== null && position.characterOffset !== lastCharacterOffset;

      if (fractionChanged || offsetChanged) {
        let announcement = formatPageTurnAnnouncement(session, position);
        if (announcement === lastStatusMessage) {
          const direction: PageTurnDirection =
            (nextFraction !== null && lastSectionFraction !== null && nextFraction < lastSectionFraction) ||
            (lastCharacterOffset !== null && position.characterOffset < lastCharacterOffset)
              ? 'previous'
              : 'next';
          announcement = formatPageTurnAnnouncement(session, position, direction);
        }
        announceStatus(announcement);
      }
    }

    syncTrackedPosition(position);
  };

  const renderer = createBookRenderer({
    container: readerView.viewport.root,
    onPositionChange: (position) => {
      if (activeSession) {
        updateSectionControls(activeSession, position);
        if (activeBookId) {
          void positionStore.savePosition(activeBookId, position);
        }
      }
    },
    onContentKeydown: (event) => {
      if (activeSession) {
        readerView.handleContentKeydown(event);
      }
    },
    onFootnoteActivate: (footnote) => {
      if (activeSession) {
        readerView.showFootnote(footnote);
      }
    },
  });

  const cancelInFlightSearch = (): void => {
    searchRequestToken += 1;
    if (activeSearchAbort) {
      activeSearchAbort.abort();
      activeSearchAbort = null;
    }
  };

  const closeActiveSession = async (): Promise<void> => {
    stopReadAloud();
    cancelInFlightSearch();
    resetTrackedPosition();
    readerView.closeFootnote();
    if (activeSession) {
      const session = activeSession;
      activeSession = null;
      session.clearSearchHighlights();
      await session.close().catch(() => {});
    }
    readerView.viewport.clear();
  };

  const refreshLibraryList = async (): Promise<StoredBookMetadata[]> => {
    try {
      const books = await store.listBooks();
      currentBooks = books;
      libraryView.renderBooks(books);
      return books;
    } catch (err) {
      currentBooks = [];
      libraryView.renderBooks([]);
      announceError(describeError(err));
      return [];
    }
  };

  const showLibraryView = async (focusBookId?: string): Promise<boolean> => {
    const requestToken = ++openRequestToken;
    clearPendingUndo();
    await closeActiveSession();
    if (requestToken !== openRequestToken) {
      return false;
    }
    readerView.resetForLibrary();
    skipLink.setAttribute('href', '#app');
    libraryView.setHidden(false);
    status.setHeading(appTitle());
    document.title = appTitle();

    await refreshLibraryList();
    if (requestToken !== openRequestToken) {
      return false;
    }
    libraryView.focusBookOrOpenButton(focusBookId);
    return true;
  };

  const handleSelectTocItem = async (item: TocItem): Promise<void> => {
    if (!activeSession || item.href === null) {
      return;
    }
    stopReadAloud();
    const session = activeSession;
    readerView.setSelectedTocHref(item.href);
    let nextPosition: BookPosition | null;
    try {
      nextPosition = await session.goToHref(item.href);
    } catch (err) {
      if (activeSession === session) {
        readerView.setSelectedTocHref(null);
        readerView.syncTocLocation(session, session.currentPosition());
        announceError(describeError(err));
      }
      return;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      readerView.closeTocIfNarrow();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(`Moved to "${item.label}", Section ${current} of ${total}.`);
    } else {
      readerView.setSelectedTocHref(null);
      readerView.syncTocLocation(session, session.currentPosition());
      announceError(`Could not navigate to "${item.label}".`);
    }
  };

  const handleGoToFootnote = async (href: string): Promise<void> => {
    if (!activeSession) {
      return;
    }
    stopReadAloud();
    const session = activeSession;
    let nextPosition: BookPosition | null;
    try {
      nextPosition = await session.goToHref(href);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      readerView.viewport.focus();
      announceStatus(formatSectionAnnouncement(session, nextPosition));
    } else {
      announceError('Could not navigate to that note.');
    }
  };

  const handleSearchSubmit = async (rawQuery: string): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const session = activeSession;
    cancelInFlightSearch();
    const trimmed = rawQuery.trim();
    if (trimmed.length === 0) {
      session.clearSearchHighlights();
      readerView.searchPanel.setResults({ query: '', matches: [], truncated: false });
      return;
    }

    const requestToken = ++searchRequestToken;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeSearchAbort = controller;
    readerView.searchPanel.setSearching(trimmed);

    try {
      const result = await session.search(trimmed, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (activeSession !== session || requestToken !== searchRequestToken) {
        return;
      }
      if (activeSearchAbort === controller) {
        activeSearchAbort = null;
      }
      readerView.searchPanel.setResults(result);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      if (activeSession === session && requestToken === searchRequestToken) {
        if (activeSearchAbort === controller) {
          activeSearchAbort = null;
        }
        readerView.searchPanel.setError(describeError(err));
      }
    }
  };

  const handleSelectSearchMatch = async (match: SearchMatch): Promise<void> => {
    if (!activeSession) {
      return;
    }
    stopReadAloud();
    const session = activeSession;
    let nextPosition: BookPosition | null;
    try {
      nextPosition = await session.goToSearchMatch(match);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeFootnote();
      readerView.searchPanel.setActiveMatch(match.cfi);
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      readerView.closeSearchIfNarrow();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(`Moved to match in ${match.sectionTitle}, Section ${current} of ${total}.`);
    } else {
      announceError('Could not navigate to that search match.');
    }
  };

  const showReaderView = (session: BookSession): void => {
    syncTrackedPosition(session.currentPosition());
    libraryView.setHidden(true);
    skipLink.setAttribute('href', '#reader-viewport');
    const title = session.metadata.title;
    status.setHeading(title, session.metadata.titleDir);
    document.title = `${title} — ${appTitle()}`;
    readerView.showSession(session);
  };

  const openStoredBook = async (id: string, isStartupRestore = false): Promise<void> => {
    const requestToken = ++openRequestToken;
    clearPendingUndo();
    try {
      const record = await store.getBook(id);
      if (requestToken !== openRequestToken) {
        return;
      }
      if (!record) {
        await positionStore.removeBookPosition(id).catch(() => {});
        if (requestToken !== openRequestToken) {
          return;
        }
        if (!isStartupRestore) {
          announceError('Could not find that book in your local library.');
        }
        await refreshLibraryList();
        return;
      }

      const savedPosition = await positionStore.getPosition(id).catch(() => null);
      if (requestToken !== openRequestToken) {
        return;
      }
      const initialPosition: BookPosition | undefined = savedPosition
        ? {
            sectionIndex: savedPosition.sectionIndex,
            characterOffset: savedPosition.characterOffset,
            ...(savedPosition.cfi !== undefined ? { cfi: savedPosition.cfi } : {}),
          }
        : undefined;

      await closeActiveSession();
      if (requestToken !== openRequestToken) {
        return;
      }
      const session = await renderer.open(record.data, {
        layout: preferredLayout,
        typography: preferredTypography,
        ...(preferredTheme !== undefined ? { theme: preferredTheme } : {}),
        ...(initialPosition !== undefined ? { initialPosition } : {}),
      });
      if (requestToken !== openRequestToken) {
        await session.close().catch(() => {});
        return;
      }
      await store.touchBook(id).catch(() => {});
      if (requestToken !== openRequestToken) {
        await session.close().catch(() => {});
        return;
      }
      activeSession = session;
      activeBookId = id;
      void positionStore.savePosition(id, session.currentPosition());
      showReaderView(session);
      const fixedLayoutNote = session.supportsLayoutSwitching
        ? ''
        : ' Fixed-layout book: layout switching is unavailable. Typography settings are unavailable.';
      announceStatus(`Opened "${session.metadata.title}".${fixedLayoutNote}`);
    } catch (err) {
      if (requestToken !== openRequestToken) {
        return;
      }
      await closeActiveSession();
      announceError(describeError(err));
    }
  };

  const removeStoredBook = async (book: StoredBookMetadata): Promise<void> => {
    clearPendingUndo();
    const removedIndex = currentBooks.findIndex((item) => item.id === book.id);
    try {
      const [record, savedPosition] = await Promise.all([
        store.getBook(book.id).catch(() => null),
        positionStore.getPosition(book.id).catch(() => null),
      ]);
      await store.deleteBook(book.id);
      await positionStore.removeBookPosition(book.id).catch(() => {});
      const remaining = await refreshLibraryList();
      if (record) {
        pendingUndo = { record, savedPosition };
        status.announceStatus(`Removed "${book.title}" from your library.`, {
          ariaLabel: `Undo removing ${book.title}`,
        });
      } else {
        announceStatus(`Removed "${book.title}" from your library.`);
      }
      if (remaining.length > 0) {
        const targetIndex = Math.min(Math.max(0, removedIndex), remaining.length - 1);
        libraryView.focusBookOrOpenButton(remaining[targetIndex]?.id);
      } else {
        libraryView.focusBookOrOpenButton();
      }
    } catch (err) {
      announceError(describeError(err));
    }
  };

  const undoLastRemoval = async (): Promise<void> => {
    const item = pendingUndo;
    if (!item) {
      status.hideUndoAction();
      return;
    }
    clearPendingUndo();
    try {
      const { metadata, data } = item.record;
      const restored = await store.saveBook({
        id: metadata.id,
        title: metadata.title,
        ...(metadata.titleDir !== undefined ? { titleDir: metadata.titleDir } : {}),
        authors: metadata.authors,
        ...(metadata.authorDirs !== undefined ? { authorDirs: metadata.authorDirs } : {}),
        ...(metadata.language !== undefined ? { language: metadata.language } : {}),
        fileName: metadata.fileName,
        data,
      });
      if (item.savedPosition) {
        await store.saveReadingPosition(item.savedPosition).catch(() => {});
      }
      await refreshLibraryList();
      libraryView.focusBookOrOpenButton(restored.id);
      announceStatus(`Restored "${restored.title}" to your library.`);
    } catch (err) {
      announceError(describeError(err));
    }
  };

  const handleIncomingFile = async (file: File): Promise<void> => {
    const requestToken = ++openRequestToken;
    clearPendingUndo();
    try {
      if (file.size > EPUB_ARCHIVE_LIMITS.maxCompressedBytes) {
        throw new UnsafeEpubArchiveError([
          {
            code: 'MAX_COMPRESSED_BYTES_EXCEEDED',
            message: `Archive compressed size (${file.size} bytes) exceeds limit (${EPUB_ARCHIVE_LIMITS.maxCompressedBytes} bytes).`,
          },
        ]);
      }
      const buffer = await file.arrayBuffer();
      if (requestToken !== openRequestToken) {
        return;
      }
      await closeActiveSession();
      if (requestToken !== openRequestToken) {
        return;
      }

      // Open through the concrete foliate-js adapter (runs Layer 1 ZIP pre-validation,
      // Layer 2 DOM/CSS sanitization, and Layer 3 per-document CSP injection).
      const session = await renderer.open(buffer, {
        layout: preferredLayout,
        typography: preferredTypography,
        ...(preferredTheme !== undefined ? { theme: preferredTheme } : {}),
      });
      if (requestToken !== openRequestToken) {
        await session.close().catch(() => {});
        return;
      }

      let savedId: string | null = null;
      let storageWarning: string | null = null;
      try {
        const saved = await store.saveBook({
          title: session.metadata.title,
          ...(session.metadata.titleDir !== undefined ? { titleDir: session.metadata.titleDir } : {}),
          authors: session.metadata.authors,
          ...(session.metadata.authorDirs !== undefined ? { authorDirs: session.metadata.authorDirs } : {}),
          ...(session.metadata.language !== undefined ? { language: session.metadata.language } : {}),
          fileName: file.name || `${session.metadata.title}.epub`,
          data: buffer,
        });
        savedId = saved.id;
      } catch (storageErr) {
        storageWarning = describeError(storageErr);
      }

      if (requestToken !== openRequestToken) {
        await session.close().catch(() => {});
        return;
      }

      activeSession = session;
      activeBookId = savedId;
      if (savedId) {
        void positionStore.savePosition(savedId, session.currentPosition());
      }
      showReaderView(session);
      const fixedLayoutNote = session.supportsLayoutSwitching
        ? ''
        : ' Fixed-layout book: layout switching is unavailable. Typography settings are unavailable.';
      if (storageWarning) {
        announceError(`Opened "${session.metadata.title}", but could not save to library: ${storageWarning}`);
      } else {
        announceStatus(`Opened "${session.metadata.title}" and saved to your library.${fixedLayoutNote}`);
      }
    } catch (err) {
      if (requestToken !== openRequestToken) {
        return;
      }
      await closeActiveSession();
      announceError(describeError(err));
    }
  };

  const navigatePrevious = (): void => {
    if (!activeSession) return;
    stopReadAloud();
    const session = activeSession;
    const action = isPaginatedNavigation(session) ? session.previousPage() : session.previousSection();
    void action
      .then((pos) => {
        if (pos && activeSession === session) {
          updateSectionControls(session, pos);
        }
      })
      .catch((err: unknown) => {
        if (activeSession === session) {
          announceError(describeError(err));
        }
      });
  };

  const navigateNext = (): void => {
    if (!activeSession) return;
    stopReadAloud();
    const session = activeSession;
    const action = isPaginatedNavigation(session) ? session.nextPage() : session.nextSection();
    void action
      .then((pos) => {
        if (pos && activeSession === session) {
          updateSectionControls(session, pos);
        }
      })
      .catch((err: unknown) => {
        if (activeSession === session) {
          announceError(describeError(err));
        }
      });
  };

  readerView.bindKeyboardShortcuts(() => activeSession);

  // Flush reading position and stop active speech on pagehide and tab backgrounding
  window.addEventListener('pagehide', () => {
    stopReadAloud();
    void flushActivePosition();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void flushActivePosition();
    }
  });

  // Initialize title, reconcile persisted reading state, and restore active book if present
  const initializeApp = async (): Promise<void> => {
    const [reconciled] = await Promise.all([
      positionStore.reconcileOnStartup().catch(() => ({ activeBookId: null, positions: new Map() })),
      refreshLibraryList(),
    ]);
    if (reconciled.activeBookId && openRequestToken === 0) {
      await openStoredBook(reconciled.activeBookId, true);
    }
  };

  document.title = appTitle();
  void initializeApp();
}

export function describeError(err: unknown): string {
  if (err instanceof UnsafeEpubArchiveError) {
    const primary = err.violations[0];
    if (
      primary?.code === 'MALFORMED_ARCHIVE' &&
      (primary.message.includes('too small to contain a ZIP End of Central Directory') ||
        primary.message.includes('Missing ZIP End of Central Directory signature'))
    ) {
      return 'This file does not appear to be a valid EPUB book. Please choose a valid, DRM-free .epub file.';
    }

    switch (primary?.code) {
      case 'MAX_COMPRESSED_BYTES_EXCEEDED':
        return 'Unsafe EPUB archive rejected: this file is too large to open safely.';
      case 'MAX_UNCOMPRESSED_BYTES_EXCEEDED':
        return 'Unsafe EPUB archive rejected: this book expands to more data than is safe to open.';
      case 'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED':
        return 'Unsafe EPUB archive rejected: a file inside this book is too large to open safely.';
      case 'MAX_COMPRESSION_RATIO_EXCEEDED':
        return 'Unsafe EPUB archive rejected: this file uses an unsafe level of compression.';
      case 'MAX_ENTRY_COUNT_EXCEEDED':
        return 'Unsafe EPUB archive rejected: this file contains too many internal items to open safely.';
      case 'PATH_TRAVERSAL':
      case 'ABSOLUTE_PATH':
      case 'INVALID_ENTRY_NAME':
        return 'Unsafe EPUB archive rejected: this file contains unsafe internal file paths.';
      case 'DUPLICATE_ENTRY':
        return 'Unsafe EPUB archive rejected: this file contains conflicting duplicate entries.';
      case 'FORGED_UNCOMPRESSED_SIZE':
        return 'Unsafe EPUB archive rejected: this file has mismatched internal file sizes.';
      case 'CRC32_MISMATCH':
        return 'Unsafe EPUB archive rejected: this file appears damaged or tampered with.';
      case 'UNSUPPORTED_COMPRESSION_METHOD':
        return 'Unsafe EPUB archive rejected: this file uses an unsupported compression format.';
      case 'MALFORMED_ARCHIVE':
        return 'Unsafe EPUB archive rejected: this file is damaged or not structured like a valid EPUB archive.';
      default:
        return 'Unsafe EPUB archive rejected: this file could not pass safety checks.';
    }
  }
  if (err instanceof LibraryStorageError) {
    return err.message;
  }
  if (err instanceof MalformedXhtmlError || (err instanceof Error && err.name === 'MalformedXhtmlError')) {
    return 'Could not display this chapter because it contains malformed XHTML.';
  }
  return 'Could not open this book. Please choose a valid, DRM-free .epub file.';
}
