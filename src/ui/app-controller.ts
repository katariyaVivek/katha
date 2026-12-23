import { appTitle } from '../app';
import {
  createBookRenderer,
  UnsafeEpubArchiveError,
  type BookPosition,
  type BookSession,
  type ReadingLayout,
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
} from '../storage';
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

export function initKathaApp(options?: AppControllerOptions): void {
  const store = options?.store ?? createIndexedDbLibraryStore();
  const positionStore = options?.positionStore ?? createReadingPositionStore(store);

  const mainEl = getRequiredElement<HTMLElement>('app');

  let activeSession: BookSession | null = null;
  let activeBookId: string | null = null;
  let lastSectionIndex: number | null = null;
  let preferredLayout: ReadingLayout = loadReadingPreferences().layout;

  const status = createStatusRegion();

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

  const readerView = createReaderView(mainEl, preferredLayout, {
    onBackToLibrary: () => {
      const previousId = activeBookId ?? undefined;
      const flushTime = Date.now();
      const savePromise = flushActivePosition(flushTime);
      activeBookId = null;
      // Synchronously clear activeBookId in localStorage, then persist to IDB after position flush
      void savePromise.then(() => positionStore.setActiveBook(null, Math.max(Date.now(), flushTime + 1)));
      void positionStore.setActiveBook(null, Math.max(Date.now(), flushTime + 1));
      void showLibraryView(previousId).then(() => {
        status.announceStatus('Returned to library.');
      });
    },
    onLayoutChange: (nextLayout) => {
      preferredLayout = saveReadingPreferences({ layout: nextLayout }).layout;
      if (!activeSession || !activeSession.supportsLayoutSwitching) {
        return;
      }
      activeSession.setLayout(preferredLayout);
      const position = activeSession.currentPosition();
      readerView.updateSectionControls(activeSession, position);
      lastSectionIndex = position.sectionIndex;
      status.announceStatus(preferredLayout === 'paginated' ? 'Switched to paginated mode.' : 'Switched to scrolled mode.');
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
  });

  mainEl.replaceChildren(...status.elements, libraryView.root, readerView.root);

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
    if (lastSectionIndex !== null && lastSectionIndex !== position.sectionIndex) {
      status.announceStatus(formatSectionAnnouncement(session, position));
    }
    lastSectionIndex = position.sectionIndex;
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
  });

  const closeActiveSession = async (): Promise<void> => {
    lastSectionIndex = null;
    if (activeSession) {
      const session = activeSession;
      activeSession = null;
      await session.close().catch(() => {});
    }
    readerView.viewport.clear();
  };

  const refreshLibraryList = async (): Promise<StoredBookMetadata[]> => {
    try {
      const books = await store.listBooks();
      libraryView.renderBooks(books);
      return books;
    } catch (err) {
      libraryView.renderBooks([]);
      status.announceError(describeError(err));
      return [];
    }
  };

  const showLibraryView = async (focusBookId?: string): Promise<void> => {
    await closeActiveSession();
    readerView.resetForLibrary();
    libraryView.setHidden(false);
    status.setHeading(appTitle());
    document.title = appTitle();

    await refreshLibraryList();
    libraryView.focusBookOrOpenButton(focusBookId);
  };

  const handleSelectTocItem = async (item: TocItem): Promise<void> => {
    if (!activeSession || item.href === null) {
      return;
    }
    const session = activeSession;
    readerView.setSelectedTocHref(item.href);
    let nextPosition: BookPosition | null;
    try {
      nextPosition = await session.goToHref(item.href);
    } catch (err) {
      if (activeSession === session) {
        readerView.setSelectedTocHref(null);
        readerView.syncTocLocation(session, session.currentPosition());
        status.announceError(describeError(err));
      }
      return;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.updateSectionControls(session, nextPosition);
      lastSectionIndex = nextPosition.sectionIndex;
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      readerView.closeTocIfNarrow();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      status.announceStatus(`Moved to "${item.label}", Section ${current} of ${total}.`);
    } else {
      readerView.setSelectedTocHref(null);
      readerView.syncTocLocation(session, session.currentPosition());
      status.announceError(`Could not navigate to "${item.label}".`);
    }
  };

  const showReaderView = (session: BookSession): void => {
    lastSectionIndex = session.currentPosition().sectionIndex;
    libraryView.setHidden(true);
    const title = session.metadata.title;
    status.setHeading(title);
    document.title = `${title} — ${appTitle()}`;
    readerView.showSession(session);
  };

  const openStoredBook = async (id: string, isStartupRestore = false): Promise<void> => {
    try {
      const record = await store.getBook(id);
      if (!record) {
        await positionStore.removeBookPosition(id).catch(() => {});
        if (!isStartupRestore) {
          status.announceError('Could not find that book in your local library.');
        }
        await refreshLibraryList();
        return;
      }

      const savedPosition = await positionStore.getPosition(id).catch(() => null);
      const initialPosition: BookPosition | undefined = savedPosition
        ? {
            sectionIndex: savedPosition.sectionIndex,
            characterOffset: savedPosition.characterOffset,
            ...(savedPosition.cfi !== undefined ? { cfi: savedPosition.cfi } : {}),
          }
        : undefined;

      await closeActiveSession();
      const session = await renderer.open(record.data, {
        layout: preferredLayout,
        ...(initialPosition !== undefined ? { initialPosition } : {}),
      });
      activeSession = session;
      activeBookId = id;
      void positionStore.savePosition(id, session.currentPosition());
      await store.touchBook(id).catch(() => {});
      showReaderView(session);
      const fixedLayoutNote = session.supportsLayoutSwitching
        ? ''
        : ' Fixed-layout book: layout switching is unavailable.';
      status.announceStatus(`Opened "${session.metadata.title}".${fixedLayoutNote}`);
    } catch (err) {
      await closeActiveSession();
      status.announceError(describeError(err));
    }
  };

  const removeStoredBook = async (book: StoredBookMetadata): Promise<void> => {
    try {
      await store.deleteBook(book.id);
      await positionStore.removeBookPosition(book.id).catch(() => {});
      const remaining = await refreshLibraryList();
      status.announceStatus(`Removed "${book.title}" from your library.`);
      libraryView.focusFirstBookOrOpenButton(remaining.length > 0);
    } catch (err) {
      status.announceError(describeError(err));
    }
  };

  const handleIncomingFile = async (file: File): Promise<void> => {
    try {
      const buffer = await file.arrayBuffer();
      await closeActiveSession();

      // Open through the concrete foliate-js adapter (runs Layer 1 ZIP pre-validation,
      // Layer 2 DOM/CSS sanitization, and Layer 3 per-document CSP injection).
      const session = await renderer.open(buffer, { layout: preferredLayout });
      activeSession = session;

      let savedId: string | null = null;
      let storageWarning: string | null = null;
      try {
        const saved = await store.saveBook({
          title: session.metadata.title,
          authors: session.metadata.authors,
          ...(session.metadata.language !== undefined ? { language: session.metadata.language } : {}),
          fileName: file.name || `${session.metadata.title}.epub`,
          data: buffer,
        });
        savedId = saved.id;
      } catch (storageErr) {
        storageWarning = describeError(storageErr);
      }

      activeBookId = savedId;
      if (savedId) {
        void positionStore.savePosition(savedId, session.currentPosition());
      }
      showReaderView(session);
      const fixedLayoutNote = session.supportsLayoutSwitching
        ? ''
        : ' Fixed-layout book: layout switching is unavailable.';
      if (storageWarning) {
        status.announceError(`Opened "${session.metadata.title}", but could not save to library: ${storageWarning}`);
      } else {
        status.announceStatus(`Opened "${session.metadata.title}" and saved to your library.${fixedLayoutNote}`);
      }
    } catch (err) {
      await closeActiveSession();
      status.announceError(describeError(err));
    }
  };

  const navigatePrevious = (): void => {
    if (!activeSession) return;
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
          status.announceError(describeError(err));
        }
      });
  };

  const navigateNext = (): void => {
    if (!activeSession) return;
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
          status.announceError(describeError(err));
        }
      });
  };

  readerView.bindKeyboardShortcuts(() => activeSession);

  // Flush reading position on pagehide and tab backgrounding
  window.addEventListener('pagehide', () => {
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
    if (reconciled.activeBookId) {
      await openStoredBook(reconciled.activeBookId, true);
    }
  };

  document.title = appTitle();
  void initializeApp();
}

function describeError(err: unknown): string {
  if (err instanceof UnsafeEpubArchiveError) {
    return err.message;
  }
  if (err instanceof LibraryStorageError) {
    return err.message;
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return `Could not open EPUB: ${err.message}`;
  }
  return 'Could not open this file. Please choose a valid, DRM-free EPUB archive.';
}
