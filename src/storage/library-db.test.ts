import { describe, expect, it } from 'vitest';
import { createIndexedDbLibraryStore, LibraryStorageError } from './library-db';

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
});
