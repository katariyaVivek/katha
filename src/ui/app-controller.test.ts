import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookRenderer, BookSession } from '../renderer/contract';
import { MalformedXhtmlError } from '../renderer/sanitizer';
import { UnsafeEpubArchiveError, type ZipViolationCode } from '../renderer/zip-validator';
import { LibraryStorageError } from '../storage/library-db';
import type { LibraryStore, ReadingPositionStore, StoredBookRecord } from '../storage';

const { createBookRendererMock } = vi.hoisted(() => ({
  createBookRendererMock: vi.fn(),
}));

let capturedLibraryHandlers:
  | {
      onFileSelected: (file: File) => void;
      onReadBook: (bookId: string) => void;
      onRemoveBook: (book: unknown) => void;
    }
  | undefined;
let capturedReaderHandlers:
  | {
      onBackToLibrary: () => void;
    }
  | undefined;
let statusCalls: string[] = [];
let errorCalls: string[] = [];
let shownSessions: BookSession[] = [];
let libraryHiddenStates: boolean[] = [];

vi.mock('../renderer', async () => {
  const { EPUB_ARCHIVE_LIMITS, UnsafeEpubArchiveError: ZipUnsafeError } = await import('../renderer/zip-validator');
  const { MalformedXhtmlError: SanitizerMalformedXhtmlError } = await import('../renderer/sanitizer');
  return {
    createBookRenderer: createBookRendererMock,
    EPUB_ARCHIVE_LIMITS,
    MalformedXhtmlError: SanitizerMalformedXhtmlError,
    UnsafeEpubArchiveError: ZipUnsafeError,
  };
});

vi.mock('./library-view', () => ({
  createLibraryView: (handlers: {
    onFileSelected: (file: File) => void;
    onReadBook: (bookId: string) => void;
    onRemoveBook: (book: unknown) => void;
  }) => {
    capturedLibraryHandlers = handlers;
    return {
      root: {} as HTMLElement,
      renderBooks: vi.fn(),
      setHidden: (hidden: boolean) => {
        libraryHiddenStates.push(hidden);
      },
      focusBookOrOpenButton: vi.fn(),
    };
  },
}));

vi.mock('./reader-view', () => ({
  isPaginatedNavigation: () => false,
  createReaderView: (_mainEl: unknown, _layout: unknown, handlers: { onBackToLibrary: () => void }) => {
    capturedReaderHandlers = handlers;
    return {
      root: {} as HTMLElement,
      viewport: {
        root: {} as HTMLElement,
        clear: vi.fn(),
        focus: vi.fn(),
      },
      showSession: (session: BookSession) => {
        shownSessions.push(session);
      },
      resetForLibrary: vi.fn(),
      updateSectionControls: vi.fn(),
      setSelectedTocHref: vi.fn(),
      syncTocLocation: vi.fn(),
      closeTocIfNarrow: vi.fn(),
      handleContentKeydown: vi.fn(),
      bindKeyboardShortcuts: vi.fn(),
    };
  },
}));

vi.mock('./status-region', () => ({
  createStatusRegion: () => ({
    elements: [],
    setHeading: vi.fn(),
    hideUndoAction: vi.fn(),
    announceStatus: (message: string) => {
      statusCalls.push(message);
    },
    announceError: (message: string) => {
      errorCalls.push(message);
    },
  }),
}));

import { describeError, formatSectionAnnouncement, initKathaApp } from './app-controller';

describe('describeError', () => {
  it('translates undersized non-ZIP End of Central Directory errors to plain reader guidance', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Archive is too small to contain a ZIP End of Central Directory record.',
      },
    ]);

    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).toContain('DRM-free');
    expect(message).not.toContain('End of Central Directory');
    expect(message).not.toContain('Unsafe EPUB archive rejected');
  });

  it('translates missing ZIP End of Central Directory signature errors to plain reader guidance', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Missing ZIP End of Central Directory signature.',
      },
    ]);

    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).not.toContain('End of Central Directory');
    expect(message).not.toContain('Unsafe EPUB archive rejected');
  });

  it('keeps local-header mismatch MALFORMED_ARCHIVE errors under Unsafe EPUB archive rejected', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Local file header filename "evil.xhtml" does not match Central Directory filename "ch1.xhtml".',
      },
    ]);

    const message = describeError(err);
    expect(message).toMatch(/^Unsafe EPUB archive rejected:/);
    expect(message).not.toContain('Central Directory');
  });

  it('maps every SEC-03 and SEC-04 violation code to a plain explanation with Unsafe EPUB archive rejected prefix', () => {
    const codes: readonly ZipViolationCode[] = [
      'MALFORMED_ARCHIVE',
      'MAX_COMPRESSED_BYTES_EXCEEDED',
      'MAX_ENTRY_COUNT_EXCEEDED',
      'PATH_TRAVERSAL',
      'ABSOLUTE_PATH',
      'INVALID_ENTRY_NAME',
      'DUPLICATE_ENTRY',
      'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED',
      'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
      'MAX_COMPRESSION_RATIO_EXCEEDED',
      'FORGED_UNCOMPRESSED_SIZE',
      'CRC32_MISMATCH',
      'UNSUPPORTED_COMPRESSION_METHOD',
    ];

    for (const code of codes) {
      const err = new UnsafeEpubArchiveError([
        {
          code,
          message: `Raw technical message for ${code}`,
        },
      ]);
      const message = describeError(err);
      expect(message, `Expected prefix for ${code}`).toMatch(/^Unsafe EPUB archive rejected:/);
      expect(message, `Expected raw technical message to be translated for ${code}`).not.toContain(
        `Raw technical message for ${code}`,
      );
    }
  });

  it('preserves LibraryStorageError messages', () => {
    const err = new LibraryStorageError(
      'QUOTA_EXCEEDED',
      'Not enough browser storage space to save this book. Try removing an existing book first.',
    );
    expect(describeError(err)).toBe(err.message);
  });

  it('maps generic EPUB parser errors to plain reader guidance without forwarding raw jargon', () => {
    const err = new Error('TypeError: Cannot read properties of undefined (reading "rootfiles")');
    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).not.toContain('rootfiles');
    expect(message).not.toContain('TypeError');
  });

  it('maps MalformedXhtmlError and foliate malformed XHTML errors to plain malformed XHTML guidance', () => {
    const sanitizerErr = new MalformedXhtmlError('Opening and ending tag mismatch: p line 5 and div');
    const sanitizerMessage = describeError(sanitizerErr);
    expect(sanitizerMessage).toBe('Could not display this chapter because it contains malformed XHTML.');
    expect(sanitizerMessage).not.toContain('line 5');

    const loaderErr = new Error('Malformed XHTML in OEBPS/ch2.xhtml: Opening and ending tag mismatch');
    loaderErr.name = 'MalformedXhtmlError';
    expect(describeError(loaderErr)).toBe('Could not display this chapter because it contains malformed XHTML.');
  });
});

describe('formatSectionAnnouncement', () => {
  it('formats section number with trimmed chapter title when present', () => {
    const session = {
      sections: [
        { index: 0, id: 'ch1', href: 'ch1.xhtml', title: '  Chapter 1: Fog at the Pier  ', linear: true },
        { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2: The Bell Tower', linear: true },
      ],
    };

    expect(formatSectionAnnouncement(session, { sectionIndex: 0, characterOffset: 0 })).toBe(
      'Section 1 of 2: Chapter 1: Fog at the Pier',
    );
    expect(formatSectionAnnouncement(session, { sectionIndex: 1, characterOffset: 0 })).toBe(
      'Section 2 of 2: Chapter 2: The Bell Tower',
    );
  });

  it('omits the colon when a section has no title or only whitespace', () => {
    const session = {
      sections: [
        { index: 0, id: 's1', href: 's1.xhtml', linear: true },
        { index: 1, id: 's2', href: 's2.xhtml', title: '   ', linear: true },
      ],
    };

    expect(formatSectionAnnouncement(session, { sectionIndex: 0, characterOffset: 0 })).toBe('Section 1 of 2');
    expect(formatSectionAnnouncement(session, { sectionIndex: 1, characterOffset: 0 })).toBe('Section 2 of 2');
  });
});

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeSession(title: string): BookSession & { closeSpy: ReturnType<typeof vi.fn> } {
  const closeSpy = vi.fn(async () => {});
  return {
    metadata: { title, authors: ['Mira Solis'], language: 'en' },
    sections: [{ index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true }],
    toc: [],
    supportsLayoutSwitching: true,
    currentLayout: () => 'scrolled',
    setLayout: vi.fn(),
    currentPosition: () => ({ sectionIndex: 0, characterOffset: 0 }),
    goToSection: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    goToHref: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    nextSection: vi.fn(async () => null),
    previousSection: vi.fn(async () => null),
    nextPage: vi.fn(async () => null),
    previousPage: vi.fn(async () => null),
    scrollBy: vi.fn(() => false),
    scrollPage: vi.fn(() => false),
    scrollToEdge: vi.fn(() => false),
    readPrefixText: vi.fn(async () => ({ text: '', position: { sectionIndex: 0, characterOffset: 0 }, sections: [] })),
    close: closeSpy,
    closeSpy,
  };
}

function setupControllerDom(): void {
  const mainEl = { replaceChildren: vi.fn() };
  const skipLink = { setAttribute: vi.fn() };
  vi.stubGlobal('document', {
    title: '',
    visibilityState: 'visible',
    getElementById: (id: string) => {
      if (id === 'app') return mainEl;
      if (id === 'skip-link') return skipLink;
      return null;
    },
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    localStorage: {
      getItem: () => null,
      setItem: vi.fn(),
    },
  });
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

describe('initKathaApp open sequence concurrency guards', () => {
  afterEach(() => {
    createBookRendererMock.mockReset();
    capturedLibraryHandlers = undefined;
    capturedReaderHandlers = undefined;
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];
    libraryHiddenStates = [];
    vi.unstubAllGlobals();
  });

  it('closes a superseded session when a newer openStoredBook request finishes first', async () => {
    setupControllerDom();

    const deferredOpenA = createDeferred<BookSession>();
    const deferredOpenB = createDeferred<BookSession>();
    let openCall = 0;

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(() => {
        openCall += 1;
        return openCall === 1 ? deferredOpenA.promise : deferredOpenB.promise;
      }),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const makeRecord = (id: string, title: string): StoredBookRecord => ({
      metadata: {
        id,
        title,
        authors: ['Mira Solis'],
        fileName: `${id}.epub`,
        addedAt: 1,
        lastOpenedAt: 1,
        byteSize: 4,
      },
      data: new ArrayBuffer(4),
    });

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async (id: string) => makeRecord(id, id === 'book-a' ? 'Book A' : 'Book B')),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(async () => {}),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      getActiveBookId: vi.fn(async () => null),
      setActiveBookId: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await flushMicrotasks();

    // Trigger overlapping opens: Book A starts, then Book B supersedes it before A resolves
    capturedLibraryHandlers!.onReadBook('book-a');
    await flushMicrotasks();
    capturedLibraryHandlers!.onReadBook('book-b');
    await flushMicrotasks();

    const sessionA = createFakeSession('Book A');
    const sessionB = createFakeSession('Book B');

    // Book B finishes first
    deferredOpenB.resolve(sessionB);
    await flushMicrotasks();
    expect(shownSessions).toEqual([sessionB]);
    expect(sessionB.closeSpy).not.toHaveBeenCalled();

    // Stale Book A resolves afterwards and must close immediately without replacing Book B
    deferredOpenA.resolve(sessionA);
    await flushMicrotasks();
    expect(sessionA.closeSpy).toHaveBeenCalledTimes(1);
    expect(sessionB.closeSpy).not.toHaveBeenCalled();
    expect(shownSessions).toEqual([sessionB]);
    expect(statusCalls).toEqual(['Opened "Book B".']);
  });

  it('closes an in-flight handleIncomingFile session when the user returns to library before open resolves', async () => {
    setupControllerDom();

    const deferredOpen = createDeferred<BookSession>();
    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(() => deferredOpen.promise),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => null),
      saveBook: vi.fn(async () => ({
        id: 'saved-1',
        title: 'Slow Book',
        authors: ['Mira Solis'],
        fileName: 'slow.epub',
        addedAt: 1,
        lastOpenedAt: 1,
        byteSize: 4,
      })),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await flushMicrotasks();

    const fakeFile = {
      name: 'slow.epub',
      size: 4,
      arrayBuffer: async () => new ArrayBuffer(4),
    } as unknown as File;

    capturedLibraryHandlers!.onFileSelected(fakeFile);
    await flushMicrotasks();

    // User clicks Back to library while the open is still in flight
    capturedReaderHandlers!.onBackToLibrary();
    await flushMicrotasks();

    const lateSession = createFakeSession('Slow Book');
    deferredOpen.resolve(lateSession);
    await flushMicrotasks();

    expect(lateSession.closeSpy).toHaveBeenCalledTimes(1);
    expect(shownSessions).toEqual([]);
    expect(libraryHiddenStates).toEqual([false]);
    expect(statusCalls).toEqual(['Returned to library.']);
  });

  it('ignores errors from stale open requests so they do not close the newer session or announce stale errors', async () => {
    setupControllerDom();

    const deferredOpenA = createDeferred<BookSession>();
    const deferredOpenB = createDeferred<BookSession>();
    let openCall = 0;

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(() => {
        openCall += 1;
        return openCall === 1 ? deferredOpenA.promise : deferredOpenB.promise;
      }),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async (id: string) => ({
        metadata: {
          id,
          title: id,
          authors: [],
          fileName: `${id}.epub`,
          addedAt: 1,
          lastOpenedAt: 1,
          byteSize: 4,
        },
        data: new ArrayBuffer(4),
      })),
      touchBook: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await flushMicrotasks();

    capturedLibraryHandlers!.onReadBook('book-a');
    await flushMicrotasks();
    capturedLibraryHandlers!.onReadBook('book-b');
    await flushMicrotasks();

    const sessionB = createFakeSession('Book B');
    deferredOpenB.resolve(sessionB);
    await flushMicrotasks();

    // Now the stale Book A open rejects
    deferredOpenA.reject(new Error('Stale open failed'));
    await flushMicrotasks();

    expect(sessionB.closeSpy).not.toHaveBeenCalled();
    expect(errorCalls).toEqual([]);
    expect(shownSessions).toEqual([sessionB]);
  });
});
