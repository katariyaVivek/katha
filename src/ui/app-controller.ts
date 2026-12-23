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
import { findActiveTocHref, renderTocList, syncActiveTocItem } from './toc-panel';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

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

export function initKathaApp(options?: AppControllerOptions): void {
  const store = options?.store ?? createIndexedDbLibraryStore();
  const positionStore = options?.positionStore ?? createReadingPositionStore(store);

  const mainEl = getRequiredElement<HTMLElement>('app');
  const pageHeading = getRequiredElement<HTMLHeadingElement>('page-heading');
  const statusRegion = getRequiredElement<HTMLParagraphElement>('status-region');
  const errorRegion = getRequiredElement<HTMLParagraphElement>('error-region');
  const libraryView = getRequiredElement<HTMLElement>('library-view');
  const readerView = getRequiredElement<HTMLElement>('reader-view');
  const dropzone = getRequiredElement<HTMLDivElement>('epub-dropzone');
  const fileInput = getRequiredElement<HTMLInputElement>('epub-file-input');
  const openEpubButton = getRequiredElement<HTMLButtonElement>('open-epub-button');
  const libraryEmpty = getRequiredElement<HTMLParagraphElement>('library-empty');
  const bookList = getRequiredElement<HTMLUListElement>('book-list');
  const backToLibraryButton = getRequiredElement<HTMLButtonElement>('back-to-library');
  const tocToggleButton = getRequiredElement<HTMLButtonElement>('toc-toggle');
  const readingModeSelect = getRequiredElement<HTMLSelectElement>('reading-mode');
  const prevSectionButton = getRequiredElement<HTMLButtonElement>('prev-section');
  const nextSectionButton = getRequiredElement<HTMLButtonElement>('next-section');
  const sectionIndicator = getRequiredElement<HTMLSpanElement>('section-indicator');
  const readerBody = getRequiredElement<HTMLDivElement>('reader-body');
  const tocPanel = getRequiredElement<HTMLElement>('toc-panel');
  const tocList = getRequiredElement<HTMLOListElement>('toc-list');
  const readerViewport = getRequiredElement<HTMLDivElement>('reader-viewport');

  let activeSession: BookSession | null = null;
  let activeBookId: string | null = null;
  let tocOpen = false;
  let selectedTocHref: string | null = null;
  let preferredLayout: ReadingLayout = loadReadingPreferences().layout;
  readingModeSelect.value = preferredLayout;

  const announceStatus = (message: string): void => {
    errorRegion.hidden = true;
    errorRegion.textContent = '';
    statusRegion.textContent = message;
    statusRegion.hidden = message.length === 0;
  };

  const announceError = (message: string): void => {
    statusRegion.hidden = true;
    statusRegion.textContent = '';
    errorRegion.textContent = message;
    errorRegion.hidden = message.length === 0;
  };

  const isNarrowViewport = (): boolean =>
    typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 47.99rem)').matches : window.innerWidth < 768;

  const setTocOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    tocOpen = open;
    tocPanel.hidden = !open;
    tocToggleButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    readerBody.classList.toggle('is-toc-open', open);
    mainEl.classList.toggle('has-toc-open', open);
    if (!open && options?.restoreFocus) {
      tocToggleButton.focus();
    }
  };

  const syncTocLocation = (session: BookSession, position: BookPosition): void => {
    const activeHref = findActiveTocHref(session.toc, session.sections, position, selectedTocHref);
    if (selectedTocHref !== null && activeHref !== selectedTocHref) {
      selectedTocHref = null;
    }
    syncActiveTocItem(tocList, activeHref);
  };

  const isPaginatedNavigation = (session: BookSession): boolean =>
    session.currentLayout() === 'paginated' || !session.supportsLayoutSwitching;

  const updateSectionControls = (session: BookSession, position: BookPosition): void => {
    const total = session.sections.length;
    const current = position.sectionIndex + 1;
    sectionIndicator.textContent = `Section ${current} of ${total}`;
    if (isPaginatedNavigation(session)) {
      prevSectionButton.textContent = 'Previous page';
      nextSectionButton.textContent = 'Next page';
      prevSectionButton.disabled = false;
      nextSectionButton.disabled = false;
    } else {
      prevSectionButton.textContent = 'Previous section';
      nextSectionButton.textContent = 'Next section';
      prevSectionButton.disabled = position.sectionIndex <= 0;
      nextSectionButton.disabled = position.sectionIndex >= total - 1;
    }
    syncTocLocation(session, position);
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

  const renderer = createBookRenderer({
    container: readerViewport,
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
    if (activeSession) {
      const session = activeSession;
      activeSession = null;
      await session.close().catch(() => {});
    }
    readerViewport.replaceChildren();
  };

  const showLibraryView = async (focusBookId?: string): Promise<void> => {
    await closeActiveSession();
    selectedTocHref = null;
    setTocOpen(false);
    tocList.replaceChildren();
    mainEl.classList.remove('is-reading');
    readerView.hidden = true;
    libraryView.hidden = false;
    pageHeading.textContent = appTitle();
    document.title = appTitle();

    await refreshLibraryList();

    if (focusBookId) {
      const targetButton = bookList.querySelector<HTMLButtonElement>(
        `button[data-action="read"][data-book-id="${CSS.escape(focusBookId)}"]`,
      );
      if (targetButton) {
        targetButton.focus();
        return;
      }
    }
    openEpubButton.focus();
  };

  const handleSelectTocItem = async (item: TocItem): Promise<void> => {
    if (!activeSession || item.href === null) {
      return;
    }
    const session = activeSession;
    selectedTocHref = item.href;
    const nextPosition = await session.goToHref(item.href);
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      updateSectionControls(session, nextPosition);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      if (isNarrowViewport()) {
        setTocOpen(false);
      }
      readerViewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(`Moved to "${item.label}", Section ${current} of ${total}.`);
    } else {
      selectedTocHref = null;
      syncTocLocation(session, session.currentPosition());
      announceError(`Could not navigate to "${item.label}".`);
    }
  };

  const showReaderView = (session: BookSession): void => {
    selectedTocHref = null;
    setTocOpen(false);
    mainEl.classList.add('is-reading');
    libraryView.hidden = true;
    readerView.hidden = false;
    const title = session.metadata.title;
    pageHeading.textContent = title;
    document.title = `${title} — ${appTitle()}`;
    readingModeSelect.value = session.currentLayout();
    readingModeSelect.disabled = !session.supportsLayoutSwitching;
    renderTocList(tocList, session.toc, (item) => {
      void handleSelectTocItem(item);
    });
    updateSectionControls(session, session.currentPosition());
    readerViewport.focus();
  };

  const openStoredBook = async (id: string, isStartupRestore = false): Promise<void> => {
    try {
      const record = await store.getBook(id);
      if (!record) {
        await positionStore.removeBookPosition(id).catch(() => {});
        if (!isStartupRestore) {
          announceError('Could not find that book in your local library.');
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
      announceStatus(`Opened "${session.metadata.title}".${fixedLayoutNote}`);
    } catch (err) {
      await closeActiveSession();
      announceError(describeError(err));
    }
  };

  const removeStoredBook = async (book: StoredBookMetadata): Promise<void> => {
    try {
      await store.deleteBook(book.id);
      await positionStore.removeBookPosition(book.id).catch(() => {});
      const remaining = await refreshLibraryList();
      announceStatus(`Removed "${book.title}" from your library.`);

      const firstReadButton = bookList.querySelector<HTMLButtonElement>('button[data-action="read"]');
      if (remaining.length > 0 && firstReadButton) {
        firstReadButton.focus();
      } else {
        openEpubButton.focus();
      }
    } catch (err) {
      announceError(describeError(err));
    }
  };

  const renderLibraryList = (books: readonly StoredBookMetadata[]): void => {
    bookList.replaceChildren();

    if (books.length === 0) {
      libraryEmpty.hidden = false;
      bookList.hidden = true;
      return;
    }

    libraryEmpty.hidden = true;
    bookList.hidden = false;

    for (const book of books) {
      const li = document.createElement('li');
      li.className = 'book-item';

      const metaDiv = document.createElement('div');
      metaDiv.className = 'book-meta';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'book-title';
      titleSpan.textContent = book.title;
      metaDiv.append(titleSpan);

      const detailsParts: string[] = [];
      if (book.authors.length > 0) {
        detailsParts.push(book.authors.join(', '));
      }
      detailsParts.push(formatBytes(book.byteSize));

      const detailsSpan = document.createElement('span');
      detailsSpan.className = 'book-details';
      detailsSpan.textContent = detailsParts.join(' · ');
      metaDiv.append(detailsSpan);

      const actionsDiv = document.createElement('div');
      actionsDiv.className = 'book-actions';

      const readButton = document.createElement('button');
      readButton.type = 'button';
      readButton.className = 'button primary-button';
      readButton.textContent = 'Read';
      readButton.setAttribute('aria-label', `Read ${book.title}`);
      readButton.dataset.action = 'read';
      readButton.dataset.bookId = book.id;
      readButton.addEventListener('click', () => {
        void openStoredBook(book.id);
      });

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'button';
      removeButton.textContent = 'Remove';
      removeButton.setAttribute('aria-label', `Remove ${book.title}`);
      removeButton.dataset.action = 'remove';
      removeButton.dataset.bookId = book.id;
      removeButton.addEventListener('click', () => {
        void removeStoredBook(book);
      });

      actionsDiv.append(readButton, removeButton);
      li.append(metaDiv, actionsDiv);
      bookList.append(li);
    }
  };

  const refreshLibraryList = async (): Promise<StoredBookMetadata[]> => {
    try {
      const books = await store.listBooks();
      renderLibraryList(books);
      return books;
    } catch (err) {
      renderLibraryList([]);
      announceError(describeError(err));
      return [];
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
        announceError(`Opened "${session.metadata.title}", but could not save to library: ${storageWarning}`);
      } else {
        announceStatus(`Opened "${session.metadata.title}" and saved to your library.${fixedLayoutNote}`);
      }
    } catch (err) {
      await closeActiveSession();
      announceError(describeError(err));
    }
  };

  // File picker interaction
  openEpubButton.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) {
      void handleIncomingFile(file);
    }
  });

  // Drag-and-drop interaction on dropzone
  const setDragOver = (active: boolean): void => {
    dropzone.classList.toggle('is-dragover', active);
  };

  dropzone.addEventListener('dragenter', (event) => {
    event.preventDefault();
    setDragOver(true);
  });

  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    setDragOver(true);
  });

  dropzone.addEventListener('dragleave', (event) => {
    if (!dropzone.contains(event.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  });

  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      void handleIncomingFile(file);
    }
  });

  // Reader toolbar controls
  backToLibraryButton.addEventListener('click', () => {
    const previousId = activeBookId ?? undefined;
    const flushTime = Date.now();
    const savePromise = flushActivePosition(flushTime);
    activeBookId = null;
    // Synchronously clear activeBookId in localStorage, then persist to IDB after position flush
    void savePromise.then(() => positionStore.setActiveBook(null, Math.max(Date.now(), flushTime + 1)));
    void positionStore.setActiveBook(null, Math.max(Date.now(), flushTime + 1));
    void showLibraryView(previousId).then(() => {
      announceStatus('Returned to library.');
    });
  });

  const navigatePrevious = (): void => {
    if (!activeSession) return;
    const session = activeSession;
    const action = isPaginatedNavigation(session) ? session.previousPage() : session.previousSection();
    void action.then((pos) => {
      if (pos && activeSession === session) {
        updateSectionControls(session, pos);
      }
    });
  };

  const navigateNext = (): void => {
    if (!activeSession) return;
    const session = activeSession;
    const action = isPaginatedNavigation(session) ? session.nextPage() : session.nextSection();
    void action.then((pos) => {
      if (pos && activeSession === session) {
        updateSectionControls(session, pos);
      }
    });
  };

  readingModeSelect.addEventListener('change', () => {
    const nextLayout: ReadingLayout = readingModeSelect.value === 'paginated' ? 'paginated' : 'scrolled';
    preferredLayout = saveReadingPreferences({ layout: nextLayout }).layout;
    if (!activeSession || !activeSession.supportsLayoutSwitching) {
      return;
    }
    activeSession.setLayout(preferredLayout);
    updateSectionControls(activeSession, activeSession.currentPosition());
    announceStatus(preferredLayout === 'paginated' ? 'Switched to paginated mode.' : 'Switched to scrolled mode.');
  });

  tocToggleButton.addEventListener('click', () => {
    if (!activeSession || readerView.hidden) {
      return;
    }
    setTocOpen(!tocOpen);
  });

  prevSectionButton.addEventListener('click', navigatePrevious);
  nextSectionButton.addEventListener('click', navigateNext);

  document.addEventListener('keydown', (event) => {
    if (!activeSession || readerView.hidden) {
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
    if (isFormControlTarget(event.target) || (event.target instanceof Node && tocPanel.contains(event.target))) {
      return;
    }

    if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault();
      navigateNext();
    } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault();
      navigatePrevious();
    }
  });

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

function isFormControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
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
