import { describe, expect, it, vi } from 'vitest';
import {
  createIndexedDbLibraryStore,
  DEFAULT_LIBRARY_STORAGE_LIMITS,
  LIBRARY_METADATA_LIMITS,
  LibraryStorageError,
  MAX_CFI_LENGTH,
} from './library-db';

interface MockStoreState {
  keyPath: string;
  records: Map<string, unknown>;
}

interface MockDbState {
  version: number;
  stores: Map<string, MockStoreState>;
}

function createMockIdbFactory(options?: {
  failPutWithQuota?: boolean;
  onBlobPut?: () => void;
  seedV1Db?: { name: string; books: Array<Record<string, unknown>>; blobs: Array<Record<string, unknown>> };
}): IDBFactory {
  const databases = new Map<string, MockDbState>();

  if (options?.seedV1Db) {
    const booksMap = new Map<string, unknown>();
    for (const book of options.seedV1Db.books) {
      booksMap.set(String(book.id), book);
    }
    const blobsMap = new Map<string, unknown>();
    for (const blob of options.seedV1Db.blobs) {
      blobsMap.set(String(blob.id), blob);
    }
    databases.set(options.seedV1Db.name, {
      version: 1,
      stores: new Map([
        ['books', { keyPath: 'id', records: booksMap }],
        ['blobs', { keyPath: 'id', records: blobsMap }],
      ]),
    });
  }

  const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;

    queueMicrotask(() => {
      try {
        (req as unknown as { result: T }).result = executor();
        req.onsuccess?.(new Event('success'));
      } catch (err) {
        (req as unknown as { error: DOMException }).error =
          err instanceof DOMException ? err : new DOMException(String(err), 'UnknownError');
        req.onerror?.(new Event('error'));
      }
    });

    return req;
  };

  return {
    open(name: string, requestedVersion = 1): IDBOpenDBRequest {
      let state = databases.get(name);
      const needsUpgrade = !state || requestedVersion > state.version;
      if (!state) {
        state = { version: 0, stores: new Map() };
        databases.set(name, state);
      }

      const db = {
        get version() {
          return state.version;
        },
        objectStoreNames: {
          contains: (storeName: string) => state.stores.has(storeName),
        },
        createObjectStore: (storeName: string, opts?: IDBObjectStoreParameters) => {
          const keyPath = typeof opts?.keyPath === 'string' ? opts.keyPath : 'id';
          state.stores.set(storeName, { keyPath, records: new Map() });
          return {} as IDBObjectStore;
        },
        transaction: (_storeNames: string | string[]) => {
          let txError: DOMException | null = null;
          const tx = {
            error: null as DOMException | null,
            oncomplete: null as ((ev: Event) => void) | null,
            onerror: null as ((ev: Event) => void) | null,
            onabort: null as ((ev: Event) => void) | null,
            objectStore: (storeName: string) => {
              const storeState = state.stores.get(storeName);
              if (!storeState) {
                throw new Error(`Missing store ${storeName}`);
              }
              return {
                getAll: () => makeRequest(() => Array.from(storeState.records.values())),
                get: (key: string) => makeRequest(() => storeState.records.get(key)),
                put: (value: Record<string, unknown>) => {
                  if (options?.failPutWithQuota) {
                    txError = new DOMException('Quota exceeded', 'QuotaExceededError');
                  } else {
                    if (storeName === 'blobs') {
                      options?.onBlobPut?.();
                    }
                    const key = String(value[storeState.keyPath]);
                    storeState.records.set(key, value);
                  }
                  return {} as IDBRequest;
                },
                delete: (key: string) => {
                  storeState.records.delete(key);
                  return {} as IDBRequest;
                },
              } as unknown as IDBObjectStore;
            },
          } as unknown as IDBTransaction;

          queueMicrotask(() => {
            queueMicrotask(() => {
              if (txError) {
                (tx as unknown as { error: DOMException }).error = txError;
                tx.onerror?.(new Event('error'));
              } else {
                tx.oncomplete?.(new Event('complete'));
              }
            });
          });

          return tx;
        },
        close: () => {},
        onversionchange: null,
      } as unknown as IDBDatabase;

      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
      } as unknown as IDBOpenDBRequest;

      queueMicrotask(() => {
        if (needsUpgrade) {
          state.version = requestedVersion;
          req.onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent);
        }
        req.onsuccess?.(new Event('success'));
      });

      return req;
    },
  } as unknown as IDBFactory;
}

describe('IndexedDB library storage', () => {
  it('saves, lists, loads, touches, and deletes books cleanly', async () => {
    const store = createIndexedDbLibraryStore('katha-test-db', createMockIdbFactory());
    expect(await store.listBooks()).toEqual([]);

    const bytesA = new Uint8Array([1, 2, 3, 4]);
    const savedA = await store.saveBook({
      id: 'book-a',
      title: 'The Lantern Harbor',
      authors: ['Mira Solis'],
      language: 'en',
      fileName: 'lantern.epub',
      data: bytesA,
    });
    expect(savedA.id).toBe('book-a');
    expect(savedA.byteSize).toBe(4);

    const loadedA = await store.getBook('book-a');
    expect(loadedA).not.toBeNull();
    expect(loadedA?.metadata.title).toBe('The Lantern Harbor');
    expect(Array.from(new Uint8Array(loadedA!.data))).toEqual([1, 2, 3, 4]);

    await store.touchBook('book-a');
    expect(await store.listBooks()).toHaveLength(1);

    await store.saveReadingPosition({
      bookId: 'book-a',
      sectionIndex: 1,
      characterOffset: 120,
      cfi: 'epubcfi(/6/6!/4/2/4/1:18)',
      updatedAt: 1000,
    });
    await store.setActiveSession('book-a', 1000);
    expect(await store.getReadingPosition('book-a')).toEqual({
      bookId: 'book-a',
      sectionIndex: 1,
      characterOffset: 120,
      cfi: 'epubcfi(/6/6!/4/2/4/1:18)',
      updatedAt: 1000,
    });
    expect(await store.getActiveSession()).toEqual({
      key: 'active',
      activeBookId: 'book-a',
      updatedAt: 1000,
    });

    // Deleting a book also removes its position and clears active session if matching
    await store.deleteBook('book-a');
    expect(await store.listBooks()).toEqual([]);
    expect(await store.getBook('book-a')).toBeNull();
    expect(await store.getReadingPosition('book-a')).toBeNull();
    expect((await store.getActiveSession())?.activeBookId).toBeNull();
  });

  it('upgrades an existing v1 database to v2 without losing existing books or blobs', async () => {
    const existingBytes = new Uint8Array([9, 8, 7, 6]).buffer;
    const factory = createMockIdbFactory({
      seedV1Db: {
        name: 'katha-v1-upgrade-db',
        books: [
          {
            id: 'legacy-book',
            title: 'Legacy Novel',
            authors: ['Ada Lovelace'],
            byteSize: 4,
            fileName: 'legacy.epub',
            addedAt: 500,
            lastOpenedAt: 600,
          },
        ],
        blobs: [{ id: 'legacy-book', data: existingBytes }],
      },
    });

    const store = createIndexedDbLibraryStore('katha-v1-upgrade-db', factory);

    // Existing v1 books and blobs remain intact
    const books = await store.listBooks();
    expect(books).toHaveLength(1);
    expect(books[0]?.id).toBe('legacy-book');
    const loaded = await store.getBook('legacy-book');
    expect(loaded?.metadata.title).toBe('Legacy Novel');
    expect(Array.from(new Uint8Array(loaded!.data))).toEqual([9, 8, 7, 6]);

    // New v2 stores (positions and session) work seamlessly
    await store.saveReadingPosition({
      bookId: 'legacy-book',
      sectionIndex: 2,
      characterOffset: 64,
      cfi: 'epubcfi(/6/8!/4/2/2/1:12)',
      updatedAt: 2000,
    });
    await store.setActiveSession('legacy-book', 2000);

    expect(await store.getReadingPosition('legacy-book')).toEqual({
      bookId: 'legacy-book',
      sectionIndex: 2,
      characterOffset: 64,
      cfi: 'epubcfi(/6/8!/4/2/2/1:12)',
      updatedAt: 2000,
    });
    expect(await store.getActiveSession()).toEqual({
      key: 'active',
      activeBookId: 'legacy-book',
      updatedAt: 2000,
    });
  });

  it('throws UNAVAILABLE when indexedDB is missing', async () => {
    const store = createIndexedDbLibraryStore('katha-test-db', undefined);
    await expect(store.listBooks()).rejects.toMatchObject({
      name: 'LibraryStorageError',
      code: 'UNAVAILABLE',
    });
  });

  it('classifies QuotaExceededError with a clear user-facing error message', async () => {
    const store = createIndexedDbLibraryStore(
      'katha-quota-db',
      createMockIdbFactory({ failPutWithQuota: true }),
    );
    await expect(
      store.saveBook({
        title: 'Large Book',
        authors: [],
        fileName: 'large.epub',
        data: new Uint8Array([1, 2, 3]),
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof LibraryStorageError && err.code === 'QUOTA_EXCEEDED');
  });

  it('deduplicates identical EPUB bytes by SHA-256 contentHash and updates metadata and lastOpenedAt in place', async () => {
    let blobPutCount = 0;
    const store = createIndexedDbLibraryStore(
      'katha-dedupe-db',
      createMockIdbFactory({
        onBlobPut: () => {
          blobPutCount += 1;
        },
      }),
    );

    const nowSpy = vi.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(1_000);
      const bytes = new Uint8Array([10, 20, 30, 40, 50]);
      const first = await store.saveBook({
        title: 'The Lantern Harbor',
        authors: ['Mira Solis'],
        language: 'en',
        fileName: 'lantern.epub',
        data: bytes,
      });
      expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(blobPutCount).toBe(1);

      nowSpy.mockReturnValue(2_500);
      const second = await store.saveBook({
        title: 'The Lantern Harbor (Revised)',
        authors: ['Mira Solis'],
        language: 'en',
        fileName: 'lantern-renamed.epub',
        data: new Uint8Array([10, 20, 30, 40, 50]),
      });

      expect(second.id).toBe(first.id);
      expect(second.contentHash).toBe(first.contentHash);
      expect(second.addedAt).toBe(1_000);
      expect(second.lastOpenedAt).toBe(2_500);
      expect(second.title).toBe('The Lantern Harbor (Revised)');
      expect(second.fileName).toBe('lantern-renamed.epub');
      expect(blobPutCount).toBe(1);

      const books = await store.listBooks();
      expect(books).toHaveLength(1);
      expect(books[0]?.id).toBe(first.id);
      const loaded = await store.getBook(first.id);
      expect(Array.from(new Uint8Array(loaded!.data))).toEqual([10, 20, 30, 40, 50]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('treats legacy books lacking contentHash as non-matching without failing listBooks or saveBook', async () => {
    const legacyBytes = new Uint8Array([9, 8, 7, 6]).buffer;
    const factory = createMockIdbFactory({
      seedV1Db: {
        name: 'katha-legacy-no-hash-db',
        books: [
          {
            id: 'legacy-book',
            title: 'Legacy Novel',
            authors: ['Ada Lovelace'],
            byteSize: 4,
            fileName: 'legacy.epub',
            addedAt: 500,
            lastOpenedAt: 600,
          },
        ],
        blobs: [{ id: 'legacy-book', data: legacyBytes }],
      },
    });

    const store = createIndexedDbLibraryStore('katha-legacy-no-hash-db', factory);
    const saved = await store.saveBook({
      title: 'Legacy Novel Reimport',
      authors: ['Ada Lovelace'],
      fileName: 'legacy-2.epub',
      data: new Uint8Array([9, 8, 7, 6]),
    });

    expect(saved.id).not.toBe('legacy-book');
    expect(saved.contentHash).toMatch(/^[0-9a-f]{64}$/);
    const books = await store.listBooks();
    expect(books).toHaveLength(2);
  });

  it('enforces configurable total byte and book-count budgets while allowing deduplicated updates', async () => {
    expect(DEFAULT_LIBRARY_STORAGE_LIMITS.maxTotalBytes).toBe(500 * 1024 * 1024);
    expect(DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookCount).toBe(200);

    // Total byte budget
    const byteStore = createIndexedDbLibraryStore('katha-byte-limit-db', createMockIdbFactory(), {
      maxTotalBytes: 10,
      maxBookCount: 10,
    });
    const book1 = await byteStore.saveBook({
      title: 'Book One',
      authors: [],
      fileName: 'one.epub',
      data: new Uint8Array([1, 2, 3, 4, 5, 6]),
    });

    await expect(
      byteStore.saveBook({
        title: 'Book Two',
        authors: [],
        fileName: 'two.epub',
        data: new Uint8Array([7, 8, 9, 10, 11]),
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof LibraryStorageError && err.code === 'QUOTA_EXCEEDED');
    expect(await byteStore.listBooks()).toHaveLength(1);

    // Re-importing the same bytes is allowed even though 6 + 6 > 10
    const deduped = await byteStore.saveBook({
      title: 'Book One Copy',
      authors: [],
      fileName: 'one-copy.epub',
      data: new Uint8Array([1, 2, 3, 4, 5, 6]),
    });
    expect(deduped.id).toBe(book1.id);
    expect(await byteStore.listBooks()).toHaveLength(1);

    // Book count budget
    const countStore = createIndexedDbLibraryStore('katha-count-limit-db', createMockIdbFactory(), {
      maxTotalBytes: 1024,
      maxBookCount: 2,
    });
    const c1 = await countStore.saveBook({
      title: 'First',
      authors: [],
      fileName: '1.epub',
      data: new Uint8Array([1]),
    });
    await countStore.saveBook({
      title: 'Second',
      authors: [],
      fileName: '2.epub',
      data: new Uint8Array([2]),
    });

    await expect(
      countStore.saveBook({
        title: 'Third',
        authors: [],
        fileName: '3.epub',
        data: new Uint8Array([3]),
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof LibraryStorageError && err.code === 'QUOTA_EXCEEDED');
    expect(await countStore.listBooks()).toHaveLength(2);

    // Deduplicated re-import is still allowed at maxBookCount
    const c1Updated = await countStore.saveBook({
      title: 'First Again',
      authors: [],
      fileName: '1-again.epub',
      data: new Uint8Array([1]),
    });
    expect(c1Updated.id).toBe(c1.id);
    expect(await countStore.listBooks()).toHaveLength(2);
  });

  it('clamps oversized title, author names, author count, language, and fileName in saveBook', async () => {
    const store = createIndexedDbLibraryStore('katha-clamp-db', createMockIdbFactory());
    const saved = await store.saveBook({
      title: 'X'.repeat(1_000),
      authors: Array.from({ length: 25 }, (_, i) => `Author ${i} ${'Y'.repeat(300)}`),
      language: 'en-' + 'z'.repeat(100),
      fileName: 'F'.repeat(500) + '.epub',
      data: new Uint8Array([1, 2, 3]),
    });

    expect(saved.title.length).toBe(LIBRARY_METADATA_LIMITS.maxTitleLength);
    expect(saved.authors).toHaveLength(LIBRARY_METADATA_LIMITS.maxAuthors);
    for (const author of saved.authors) {
      expect(author.length).toBe(LIBRARY_METADATA_LIMITS.maxAuthorLength);
    }
    expect(saved.language?.length).toBe(LIBRARY_METADATA_LIMITS.maxLanguageLength);
    expect(saved.fileName.length).toBe(LIBRARY_METADATA_LIMITS.maxFileNameLength);
  });

  it('persists optional titleDir and authorDirs and preserves compatibility with legacy records', async () => {
    const legacyBytes = new Uint8Array([4, 5, 6]).buffer;
    const factory = createMockIdbFactory({
      seedV1Db: {
        name: 'katha-dir-db',
        books: [
          {
            id: 'legacy-book',
            title: 'Legacy Book',
            authors: ['Legacy Author'],
            byteSize: legacyBytes.byteLength,
            fileName: 'legacy.epub',
            addedAt: 100,
            lastOpenedAt: 100,
          },
        ],
        blobs: [{ id: 'legacy-book', data: legacyBytes }],
      },
    });
    const store = createIndexedDbLibraryStore('katha-dir-db', factory);

    const saved = await store.saveBook({
      title: 'CSS: הרפתקה חדשה!',
      titleDir: 'rtl',
      authors: ['Alice', 'Dave Cramer'],
      authorDirs: [undefined, 'rtl'],
      language: 'he',
      fileName: 'rtl.epub',
      data: new Uint8Array([7, 8, 9]),
    });

    expect(saved.titleDir).toBe('rtl');
    expect(saved.authorDirs).toEqual([undefined, 'rtl']);

    const books = await store.listBooks();
    const rtlBook = books.find((b) => b.id === saved.id);
    const legacyBook = books.find((b) => b.id === 'legacy-book');
    expect(rtlBook?.titleDir).toBe('rtl');
    expect(rtlBook?.authorDirs).toEqual([undefined, 'rtl']);
    expect(legacyBook?.titleDir).toBeUndefined();
    expect(legacyBook?.authorDirs).toBeUndefined();
  });

  it('omits oversized CFI strings (> MAX_CFI_LENGTH) in saveReadingPosition while preserving sectionIndex, characterOffset, and valid CFIs', async () => {
    const store = createIndexedDbLibraryStore('katha-cfi-cap-db', createMockIdbFactory());

    // Hostile 5.24 MB CFI is omitted
    const hostileCfi = `epubcfi(/6/4!/4/2[${'a'.repeat(5_242_880)}]/1:0)`;
    await store.saveReadingPosition({
      bookId: 'hostile-book',
      sectionIndex: 3,
      characterOffset: 180,
      cfi: hostileCfi,
      updatedAt: 1000,
    });
    expect(await store.getReadingPosition('hostile-book')).toEqual({
      bookId: 'hostile-book',
      sectionIndex: 3,
      characterOffset: 180,
      updatedAt: 1000,
    });

    // CFI of MAX_CFI_LENGTH + 1 (2049) is omitted
    const overByOne = `epubcfi(/6/4[${'b'.repeat(MAX_CFI_LENGTH + 1 - 15)}])`;
    expect(overByOne.length).toBe(MAX_CFI_LENGTH + 1);
    await store.saveReadingPosition({
      bookId: 'over-by-one',
      sectionIndex: 1,
      characterOffset: 12,
      cfi: overByOne,
      updatedAt: 2000,
    });
    expect(await store.getReadingPosition('over-by-one')).toEqual({
      bookId: 'over-by-one',
      sectionIndex: 1,
      characterOffset: 12,
      updatedAt: 2000,
    });

    // CFI of exact MAX_CFI_LENGTH (2048) is preserved
    const exactLimit = `epubcfi(/6/4[${'c'.repeat(MAX_CFI_LENGTH - 15)}])`;
    expect(exactLimit.length).toBe(MAX_CFI_LENGTH);
    await store.saveReadingPosition({
      bookId: 'exact-limit',
      sectionIndex: 2,
      characterOffset: 44,
      cfi: exactLimit,
      updatedAt: 3000,
    });
    expect(await store.getReadingPosition('exact-limit')).toEqual({
      bookId: 'exact-limit',
      sectionIndex: 2,
      characterOffset: 44,
      cfi: exactLimit,
      updatedAt: 3000,
    });
  });
});
