import { appTitle } from '../app';
import {
  createBookRenderer,
  UnsafeEpubArchiveError,
  type BookPosition,
  type BookSession,
} from '../renderer';
import {
  createIndexedDbLibraryStore,
  LibraryStorageError,
  type LibraryStore,
  type StoredBookMetadata,
} from '../storage';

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
}

export function initKathaApp(options?: AppControllerOptions): void {
  const store = options?.store ?? createIndexedDbLibraryStore();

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
  const prevSectionButton = getRequiredElement<HTMLButtonElement>('prev-section');
  const nextSectionButton = getRequiredElement<HTMLButtonElement>('next-section');
  const sectionIndicator = getRequiredElement<HTMLSpanElement>('section-indicator');
  const readerViewport = getRequiredElement<HTMLDivElement>('reader-viewport');

  let activeSession: BookSession | null = null;
  let activeBookId: string | null = null;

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

  const updateSectionControls = (session: BookSession, position: BookPosition): void => {
    const total = session.sections.length;
    const current = position.sectionIndex + 1;
    sectionIndicator.textContent = `Section ${current} of ${total}`;
    prevSectionButton.disabled = position.sectionIndex <= 0;
    nextSectionButton.disabled = position.sectionIndex >= total - 1;
  };

  const renderer = createBookRenderer({
    container: readerViewport,
    onPositionChange: (position) => {
      if (activeSession) {
        updateSectionControls(activeSession, position);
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

  const showReaderView = (session: BookSession): void => {
    mainEl.classList.add('is-reading');
    libraryView.hidden = true;
    readerView.hidden = false;
    const title = session.metadata.title;
    pageHeading.textContent = title;
    document.title = `${title} — ${appTitle()}`;
    updateSectionControls(session, session.currentPosition());
    mainEl.focus();
  };

  const openStoredBook = async (id: string): Promise<void> => {
    try {
      const record = await store.getBook(id);
      if (!record) {
        announceError('Could not find that book in your local library.');
        await refreshLibraryList();
        return;
      }

      await closeActiveSession();
      const session = await renderer.open(record.data);
      activeSession = session;
      activeBookId = id;
      await store.touchBook(id).catch(() => {});
      showReaderView(session);
      announceStatus(`Opened "${session.metadata.title}".`);
    } catch (err) {
      await closeActiveSession();
      announceError(describeError(err));
    }
  };

  const removeStoredBook = async (book: StoredBookMetadata): Promise<void> => {
    try {
      await store.deleteBook(book.id);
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
      const session = await renderer.open(buffer);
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
      showReaderView(session);
      if (storageWarning) {
        announceError(`Opened "${session.metadata.title}", but could not save to library: ${storageWarning}`);
      } else {
        announceStatus(`Opened "${session.metadata.title}" and saved to your library.`);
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
    activeBookId = null;
    void showLibraryView(previousId).then(() => {
      announceStatus('Returned to library.');
    });
  });

  prevSectionButton.addEventListener('click', () => {
    if (!activeSession) return;
    void activeSession.previousSection().then((pos) => {
      if (pos && activeSession) {
        updateSectionControls(activeSession, pos);
      }
    });
  });

  nextSectionButton.addEventListener('click', () => {
    if (!activeSession) return;
    void activeSession.nextSection().then((pos) => {
      if (pos && activeSession) {
        updateSectionControls(activeSession, pos);
      }
    });
  });

  // Initialize title and load persisted library
  document.title = appTitle();
  void refreshLibraryList();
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
