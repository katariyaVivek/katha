import type { StoredBookMetadata } from '../storage';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface LibraryViewCallbacks {
  readonly onFileSelected: (file: File) => void;
  readonly onReadBook: (bookId: string) => void;
  readonly onRemoveBook: (book: StoredBookMetadata) => void;
}

export interface LibraryView {
  readonly root: HTMLElement;
  setHidden(hidden: boolean): void;
  renderBooks(books: readonly StoredBookMetadata[]): void;
  focusBookOrOpenButton(bookId?: string): void;
}

/**
 * Renders the Library section (dropzone, file picker, and saved books list) and binds its interactions.
 */
export function createLibraryView(callbacks: LibraryViewCallbacks): LibraryView {
  const root = document.createElement('section');
  root.id = 'library-view';
  root.setAttribute('aria-label', 'Library');

  const subtitle = document.createElement('p');
  subtitle.className = 'subtitle';
  subtitle.textContent = 'An e-book reader for everyone.';

  const dropzone = document.createElement('div');
  dropzone.id = 'epub-dropzone';
  dropzone.className = 'dropzone';
  dropzone.dataset.testid = 'epub-dropzone';

  const fileInput = document.createElement('input');
  fileInput.id = 'epub-file-input';
  fileInput.type = 'file';
  fileInput.accept = '.epub,application/epub+zip';
  fileInput.hidden = true;

  const openEpubButton = document.createElement('button');
  openEpubButton.id = 'open-epub-button';
  openEpubButton.type = 'button';
  openEpubButton.className = 'button primary-button';
  openEpubButton.textContent = 'Open EPUB file';

  const dropzoneHint = document.createElement('p');
  dropzoneHint.className = 'dropzone-hint';
  dropzoneHint.textContent = 'or drag and drop a DRM-free .epub file here. Books stay in your browser.';

  dropzone.append(fileInput, openEpubButton, dropzoneHint);

  const librarySection = document.createElement('section');
  librarySection.className = 'library-section';
  librarySection.setAttribute('aria-labelledby', 'saved-books-heading');

  const savedBooksHeading = document.createElement('h2');
  savedBooksHeading.id = 'saved-books-heading';
  savedBooksHeading.textContent = 'Your library';

  const libraryEmpty = document.createElement('p');
  libraryEmpty.id = 'library-empty';
  libraryEmpty.className = 'empty-state';
  libraryEmpty.textContent = 'No books in your library yet. Open an EPUB to start reading.';

  const bookList = document.createElement('ul');
  bookList.id = 'book-list';
  bookList.className = 'book-list';
  bookList.hidden = true;

  librarySection.append(savedBooksHeading, libraryEmpty, bookList);
  root.append(subtitle, dropzone, librarySection);

  // File picker interaction
  openEpubButton.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) {
      callbacks.onFileSelected(file);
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
      callbacks.onFileSelected(file);
    }
  });

  const renderBooks = (books: readonly StoredBookMetadata[]): void => {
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

      const coverDiv = document.createElement('div');
      coverDiv.className = 'book-cover';
      coverDiv.setAttribute('aria-hidden', 'true');

      const coverSpine = document.createElement('span');
      coverSpine.className = 'book-cover-spine';

      const coverBody = document.createElement('div');
      coverBody.className = 'book-cover-body';

      const coverMonogram = document.createElement('span');
      coverMonogram.className = 'book-cover-monogram';
      const trimmedTitle = book.title.trim();
      coverMonogram.textContent = trimmedTitle.length > 0 ? trimmedTitle[0]!.toUpperCase() : 'B';

      const coverTitle = document.createElement('span');
      coverTitle.className = 'book-cover-title';
      coverTitle.textContent = book.title;
      if (book.titleDir !== undefined) {
        coverTitle.setAttribute('dir', book.titleDir);
      }

      coverBody.append(coverMonogram, coverTitle);
      if (book.authors.length > 0) {
        const coverAuthor = document.createElement('span');
        coverAuthor.className = 'book-cover-author';
        coverAuthor.textContent = book.authors.join(', ');
        coverBody.append(coverAuthor);
      }
      coverDiv.append(coverSpine, coverBody);

      const metaDiv = document.createElement('div');
      metaDiv.className = 'book-meta';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'book-title';
      titleSpan.textContent = book.title;
      if (book.titleDir !== undefined) {
        titleSpan.setAttribute('dir', book.titleDir);
      }
      metaDiv.append(titleSpan);

      const detailsSpan = document.createElement('span');
      detailsSpan.className = 'book-details';
      if (book.authors.length > 0) {
        for (let i = 0; i < book.authors.length; i++) {
          if (i > 0) {
            detailsSpan.append(', ');
          }
          const authorSpan = document.createElement('span');
          authorSpan.className = 'book-author';
          authorSpan.textContent = book.authors[i]!;
          const authorDir = book.authorDirs?.[i];
          if (authorDir !== undefined) {
            authorSpan.setAttribute('dir', authorDir);
          }
          detailsSpan.append(authorSpan);
        }
        detailsSpan.append(` · ${formatBytes(book.byteSize)}`);
      } else {
        detailsSpan.textContent = formatBytes(book.byteSize);
      }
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
        callbacks.onReadBook(book.id);
      });

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'button';
      removeButton.textContent = 'Remove';
      removeButton.setAttribute('aria-label', `Remove ${book.title}`);
      removeButton.dataset.action = 'remove';
      removeButton.dataset.bookId = book.id;
      removeButton.addEventListener('click', () => {
        callbacks.onRemoveBook(book);
      });

      actionsDiv.append(readButton, removeButton);
      li.append(coverDiv, metaDiv, actionsDiv);
      bookList.append(li);
    }
  };

  const focusBookOrOpenButton = (bookId?: string): void => {
    if (bookId) {
      const targetButton = bookList.querySelector<HTMLButtonElement>(
        `button[data-action="read"][data-book-id="${CSS.escape(bookId)}"]`,
      );
      if (targetButton) {
        targetButton.focus();
        return;
      }
    }
    openEpubButton.focus();
  };

  return {
    root,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
    },
    renderBooks,
    focusBookOrOpenButton,
  };
}
