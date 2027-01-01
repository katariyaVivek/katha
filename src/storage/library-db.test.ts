import { describe, expect, it, vi } from 'vitest';
import {
  AI_CHAPTER_CACHE_LIMITS,
  AI_CORRECTIONS_LIMITS,
  AI_SETTINGS_LIMITS,
  ANALYSIS_CACHE_VERSION,
  buildAiChapterCacheKey,
  createIndexedDbLibraryStore,
  DEFAULT_LIBRARY_STORAGE_LIMITS,
  LIBRARY_DB_VERSION,
  LIBRARY_METADATA_LIMITS,
  LibraryStorageError,
  maskApiKey,
  MAX_CFI_LENGTH,
  MAX_STORAGE_ID_LENGTH,
} from './library-db';

interface MockStoreState {
  keyPath: string;
  records: Map<string, unknown>;
  indexes: Map<string, string>;
}

interface MockTransactionState {
  scope: Set<string>;
  mode: IDBTransactionMode;
  started: boolean;
  finished: boolean;
  start: () => void;
}

interface MockDbState {
  version: number;
  stores: Map<string, MockStoreState>;
  activeTransactions: Set<MockTransactionState>;
  waitingTransactions: MockTransactionState[];
}

function transactionsConflict(a: MockTransactionState, b: MockTransactionState): boolean {
  if (a.mode === 'readonly' && b.mode === 'readonly') {
    return false;
  }
  for (const storeName of a.scope) {
    if (b.scope.has(storeName)) {
      return true;
    }
  }
  return false;
}

function scheduleTransactions(dbState: MockDbState): void {
  const remaining: MockTransactionState[] = [];
  for (const candidate of dbState.waitingTransactions) {
    if (candidate.finished) {
      continue;
    }
    let blocked = false;
    for (const active of dbState.activeTransactions) {
      if (transactionsConflict(active, candidate)) {
        blocked = true;
        break;
      }
    }
    if (!blocked) {
      for (const earlier of remaining) {
        if (transactionsConflict(earlier, candidate)) {
          blocked = true;
          break;
        }
      }
    }
    if (blocked) {
      remaining.push(candidate);
    } else {
      candidate.started = true;
      dbState.activeTransactions.add(candidate);
      candidate.start();
    }
  }
  dbState.waitingTransactions = remaining;
}

function createMockIdbFactory(options?: {
  failPutWithQuota?: boolean;
  onBlobPut?: () => void;
  onBlobsAccess?: () => void;
  onBlobsGetAll?: () => void;
  onBlobDelete?: (key: unknown) => void;
  onBooksGetAll?: () => void;
  seedV1Db?: { name: string; books: Array<Record<string, unknown>>; blobs: Array<Record<string, unknown>> };
  seedV2Db?: {
    name: string;
    books: Array<Record<string, unknown>>;
    blobs: Array<Record<string, unknown>>;
    positions?: Array<Record<string, unknown>>;
    session?: Array<Record<string, unknown>>;
  };
  seedV5Db?: {
    name: string;
    books?: Array<Record<string, unknown>>;
    blobs?: Array<Record<string, unknown>>;
    positions?: Array<Record<string, unknown>>;
    session?: Array<Record<string, unknown>>;
    bookmarks?: Array<Record<string, unknown>>;
    highlights?: Array<Record<string, unknown>>;
    analysisCache?: Array<Record<string, unknown>>;
  };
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
        ['books', { keyPath: 'id', records: booksMap, indexes: new Map() }],
        ['blobs', { keyPath: 'id', records: blobsMap, indexes: new Map() }],
      ]),
      activeTransactions: new Set(),
      waitingTransactions: [],
    });
  }

  if (options?.seedV2Db) {
    const booksMap = new Map<string, unknown>();
    for (const book of options.seedV2Db.books) {
      booksMap.set(String(book.id), book);
    }
    const blobsMap = new Map<string, unknown>();
    for (const blob of options.seedV2Db.blobs) {
      blobsMap.set(String(blob.id), blob);
    }
    const positionsMap = new Map<string, unknown>();
    for (const pos of options.seedV2Db.positions ?? []) {
      positionsMap.set(String(pos.bookId), pos);
    }
    const sessionMap = new Map<string, unknown>();
    for (const sess of options.seedV2Db.session ?? []) {
      sessionMap.set(String(sess.key), sess);
    }
    databases.set(options.seedV2Db.name, {
      version: 2,
      stores: new Map([
        ['books', { keyPath: 'id', records: booksMap, indexes: new Map() }],
        ['blobs', { keyPath: 'id', records: blobsMap, indexes: new Map() }],
        ['positions', { keyPath: 'bookId', records: positionsMap, indexes: new Map() }],
        ['session', { keyPath: 'key', records: sessionMap, indexes: new Map() }],
      ]),
      activeTransactions: new Set(),
      waitingTransactions: [],
    });
  }

  if (options?.seedV5Db) {
    const toMap = (items: Array<Record<string, unknown>> | undefined, key: string): Map<string, unknown> => {
      const m = new Map<string, unknown>();
      for (const item of items ?? []) {
        m.set(String(item[key]), item);
      }
      return m;
    };
    databases.set(options.seedV5Db.name, {
      version: 5,
      stores: new Map([
        ['books', { keyPath: 'id', records: toMap(options.seedV5Db.books, 'id'), indexes: new Map() }],
        ['blobs', { keyPath: 'id', records: toMap(options.seedV5Db.blobs, 'id'), indexes: new Map() }],
        ['positions', { keyPath: 'bookId', records: toMap(options.seedV5Db.positions, 'bookId'), indexes: new Map() }],
        ['session', { keyPath: 'key', records: toMap(options.seedV5Db.session, 'key'), indexes: new Map() }],
        [
          'bookmarks',
          {
            keyPath: 'id',
            records: toMap(options.seedV5Db.bookmarks, 'id'),
            indexes: new Map([['by_bookId', 'bookId']]),
          },
        ],
        [
          'highlights',
          {
            keyPath: 'id',
            records: toMap(options.seedV5Db.highlights, 'id'),
            indexes: new Map([['by_bookId', 'bookId']]),
          },
        ],
        [
          'analysisCache',
          {
            keyPath: 'key',
            records: toMap(options.seedV5Db.analysisCache, 'key'),
            indexes: new Map([['by_bookId', 'bookId']]),
          },
        ],
      ]),
      activeTransactions: new Set(),
      waitingTransactions: [],
    });
  }

  return {
    open(name: string, requestedVersion = 1): IDBOpenDBRequest {
      let state = databases.get(name);
      const needsUpgrade = !state || requestedVersion > state.version;
      if (!state) {
        state = {
          version: 0,
          stores: new Map(),
          activeTransactions: new Set(),
          waitingTransactions: [],
        };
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
          const storeState: MockStoreState = { keyPath, records: new Map(), indexes: new Map() };
          state.stores.set(storeName, storeState);
          return {
            indexNames: {
              contains: (indexName: string) => storeState.indexes.has(indexName),
            },
            createIndex: (indexName: string, indexKeyPath: string | string[]) => {
              const path = typeof indexKeyPath === 'string' ? indexKeyPath : indexKeyPath[0] ?? '';
              storeState.indexes.set(indexName, path);
              return {} as IDBIndex;
            },
          } as unknown as IDBObjectStore;
        },
        transaction: (storeNames: string | string[], mode: IDBTransactionMode = 'readonly') => {
          const scope = new Set(Array.isArray(storeNames) ? storeNames : [storeNames]);
          let txError: DOMException | null = null;
          const pendingRequests: Array<() => void> = [];
          let pumpScheduled = false;

          const finishTx = (outcome: 'complete' | 'error' | 'abort'): void => {
            if (txState.finished) {
              return;
            }
            txState.finished = true;
            pendingRequests.length = 0;
            state.activeTransactions.delete(txState);
            scheduleTransactions(state);

            if (outcome === 'error') {
              (tx as unknown as { error: DOMException | null }).error = txError;
              tx.onerror?.(new Event('error'));
            } else if (outcome === 'abort') {
              (tx as unknown as { error: DOMException | null }).error =
                txError ?? new DOMException('Transaction aborted', 'AbortError');
              queueMicrotask(() => {
                tx.onabort?.(new Event('abort'));
              });
            } else {
              tx.oncomplete?.(new Event('complete'));
            }
          };

          const schedulePump = (): void => {
            if (pumpScheduled || !txState.started || txState.finished) {
              return;
            }
            pumpScheduled = true;
            queueMicrotask(() => {
              pumpScheduled = false;
              if (txState.finished) {
                return;
              }
              if (pendingRequests.length > 0) {
                const next = pendingRequests.shift()!;
                next();
                if (!txState.finished) {
                  schedulePump();
                }
                return;
              }
              finishTx(txError ? 'error' : 'complete');
            });
          };

          const txState: MockTransactionState = {
            scope,
            mode,
            started: false,
            finished: false,
            start: () => {
              schedulePump();
            },
          };

          const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
            const req = {
              result: undefined as unknown as T,
              error: null as DOMException | null,
              onsuccess: null as ((ev: Event) => void) | null,
              onerror: null as ((ev: Event) => void) | null,
            } as unknown as IDBRequest<T>;

            pendingRequests.push(() => {
              try {
                (req as unknown as { result: T }).result = executor();
                req.onsuccess?.(new Event('success'));
              } catch (err) {
                const domErr =
                  err instanceof DOMException ? err : new DOMException(String(err), 'UnknownError');
                (req as unknown as { error: DOMException }).error = domErr;
                txError = txError ?? domErr;
                req.onerror?.(new Event('error'));
              }
            });

            if (txState.started && !txState.finished) {
              schedulePump();
            }

            return req;
          };

          const tx = {
            error: null as DOMException | null,
            oncomplete: null as ((ev: Event) => void) | null,
            onerror: null as ((ev: Event) => void) | null,
            onabort: null as ((ev: Event) => void) | null,
            abort: () => {
              finishTx('abort');
            },
            objectStore: (storeName: string) => {
              if (!scope.has(storeName)) {
                throw new DOMException(`Store ${storeName} is not in transaction scope`, 'NotFoundError');
              }
              const storeState = state.stores.get(storeName);
              if (!storeState) {
                throw new Error(`Missing store ${storeName}`);
              }
              if (storeName === 'blobs') {
                options?.onBlobsAccess?.();
              }
              return {
                getAll: () =>
                  makeRequest(() => {
                    if (storeName === 'books') {
                      options?.onBooksGetAll?.();
                    }
                    if (storeName === 'blobs') {
                      options?.onBlobsGetAll?.();
                    }
                    return Array.from(storeState.records.values());
                  }),
                getAllKeys: () => makeRequest(() => Array.from(storeState.records.keys())),
                get: (key: string) => makeRequest(() => storeState.records.get(key)),
                put: (value: Record<string, unknown>) =>
                  makeRequest(() => {
                    if (options?.failPutWithQuota) {
                      txError = new DOMException('Quota exceeded', 'QuotaExceededError');
                      return undefined;
                    }
                    if (txError) {
                      return undefined;
                    }
                    if (storeName === 'blobs') {
                      options?.onBlobPut?.();
                    }
                    const key = String(value[storeState.keyPath]);
                    storeState.records.set(key, value);
                    return key;
                  }),
                delete: (key: string) =>
                  makeRequest(() => {
                    if (txError) {
                      return undefined;
                    }
                    if (storeName === 'blobs') {
                      options?.onBlobDelete?.(key);
                    }
                    storeState.records.delete(key);
                    return undefined;
                  }),
                index: (indexName: string) => {
                  const indexKeyPath = storeState.indexes.get(indexName);
                  if (!indexKeyPath) {
                    throw new DOMException(`Missing index ${indexName}`, 'NotFoundError');
                  }
                  return {
                    getAll: (query?: unknown) =>
                      makeRequest(() => {
                        const values = Array.from(storeState.records.values());
                        if (query === undefined) {
                          return values;
                        }
                        return values.filter(
                          (item) =>
                            item !== null &&
                            typeof item === 'object' &&
                            (item as Record<string, unknown>)[indexKeyPath] === query,
                        );
                      }),
                    getAllKeys: (query?: unknown) =>
                      makeRequest(() => {
                        const keys: string[] = [];
                        for (const [k, item] of storeState.records.entries()) {
                          if (
                            query === undefined ||
                            (item !== null &&
                              typeof item === 'object' &&
                              (item as Record<string, unknown>)[indexKeyPath] === query)
                          ) {
                            keys.push(k);
                          }
                        }
                        return keys;
                      }),
                  } as unknown as IDBIndex;
                },
              } as unknown as IDBObjectStore;
            },
          } as unknown as IDBTransaction;

          state.waitingTransactions.push(txState);
          scheduleTransactions(state);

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

    await store.saveBook({
      id: 'hostile-book',
      title: 'Hostile Book',
      authors: ['Author'],
      fileName: 'hostile.epub',
      data: new Uint8Array([1]),
    });
    await store.saveBook({
      id: 'over-by-one',
      title: 'Over By One',
      authors: ['Author'],
      fileName: 'over.epub',
      data: new Uint8Array([2]),
    });
    await store.saveBook({
      id: 'exact-limit',
      title: 'Exact Limit',
      authors: ['Author'],
      fileName: 'exact.epub',
      data: new Uint8Array([3]),
    });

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

  it('enforces deduplication and quotas atomically across concurrent multi-instance saveBook calls', async () => {
    let blobPutCount = 0;
    const dedupeFactory = createMockIdbFactory({
      onBlobPut: () => {
        blobPutCount += 1;
      },
    });
    const limits = { maxBookCount: 1, maxTotalBytes: 10 };
    const tabA = createIndexedDbLibraryStore('katha-concurrent-dedupe-db', dedupeFactory, limits);
    const tabB = createIndexedDbLibraryStore('katha-concurrent-dedupe-db', dedupeFactory, limits);

    const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const nowSpy = vi.spyOn(Date, 'now');
    let tick = 1_000;
    nowSpy.mockImplementation(() => {
      tick += 100;
      return tick;
    });
    try {
      const [first, second] = await Promise.all([
        tabA.saveBook({
          title: 'Shared Book (Tab A)',
          authors: ['Author A'],
          fileName: 'shared-a.epub',
          data: payload,
        }),
        tabB.saveBook({
          title: 'Shared Book (Tab B)',
          authors: ['Author A'],
          fileName: 'shared-b.epub',
          data: new Uint8Array(payload),
        }),
      ]);

      expect(first.id).toBe(second.id);
      expect(first.contentHash).toBe(second.contentHash);
      expect(first.addedAt).toBe(1_100);
      expect(second.addedAt).toBe(first.addedAt);
      expect([first.lastOpenedAt, second.lastOpenedAt].sort((a, b) => a - b)).toEqual([1_100, 1_200]);
      expect(blobPutCount).toBe(1);

      const books = await tabA.listBooks();
      expect(books).toHaveLength(1);
      expect(books[0]?.lastOpenedAt).toBe(Math.max(first.lastOpenedAt, second.lastOpenedAt));
      const loaded = await tabB.getBook(first.id);
      expect(loaded).not.toBeNull();
      expect(Array.from(new Uint8Array(loaded!.data))).toEqual([1, 2, 3, 4, 5, 6]);

      // Monotonic guarantee: a subsequent saveBook or touchBook observing an earlier clock value
      // must never move lastOpenedAt backwards.
      nowSpy.mockReturnValue(1_050);
      const backwardsSave = await tabB.saveBook({
        title: 'Shared Book (Clock Skew)',
        authors: ['Author A'],
        fileName: 'shared-skew.epub',
        data: new Uint8Array(payload),
      });
      expect(backwardsSave.id).toBe(first.id);
      expect(backwardsSave.addedAt).toBe(1_100);
      expect(backwardsSave.lastOpenedAt).toBe(1_200);

      await tabA.touchBook(first.id);
      const booksAfterSkew = await tabA.listBooks();
      expect(booksAfterSkew).toHaveLength(1);
      expect(booksAfterSkew[0]?.lastOpenedAt).toBe(1_200);
      expect(blobPutCount).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }

    // Concurrent distinct saves across two instances enforce maxBookCount
    const countFactory = createMockIdbFactory();
    const countTabA = createIndexedDbLibraryStore('katha-concurrent-count-db', countFactory, {
      maxBookCount: 1,
      maxTotalBytes: 100,
    });
    const countTabB = createIndexedDbLibraryStore('katha-concurrent-count-db', countFactory, {
      maxBookCount: 1,
      maxTotalBytes: 100,
    });

    const countResults = await Promise.allSettled([
      countTabA.saveBook({
        title: 'Book One',
        authors: [],
        fileName: 'one.epub',
        data: new Uint8Array([1, 2, 3, 4, 5, 6]),
      }),
      countTabB.saveBook({
        title: 'Book Two',
        authors: [],
        fileName: 'two.epub',
        data: new Uint8Array([7, 8, 9, 10, 11, 12]),
      }),
    ]);

    const countFulfilled = countResults.filter((r) => r.status === 'fulfilled');
    const countRejected = countResults.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(countFulfilled).toHaveLength(1);
    expect(countRejected).toHaveLength(1);
    expect(countRejected[0]!.reason).toBeInstanceOf(LibraryStorageError);
    expect((countRejected[0]!.reason as LibraryStorageError).code).toBe('QUOTA_EXCEEDED');
    expect(await countTabA.listBooks()).toHaveLength(1);

    // Concurrent distinct saves across two instances enforce maxTotalBytes
    const byteFactory = createMockIdbFactory();
    const byteTabA = createIndexedDbLibraryStore('katha-concurrent-bytes-db', byteFactory, {
      maxBookCount: 5,
      maxTotalBytes: 10,
    });
    const byteTabB = createIndexedDbLibraryStore('katha-concurrent-bytes-db', byteFactory, {
      maxBookCount: 5,
      maxTotalBytes: 10,
    });

    const byteResults = await Promise.allSettled([
      byteTabA.saveBook({
        title: 'Six Bytes A',
        authors: [],
        fileName: 'a.epub',
        data: new Uint8Array([1, 2, 3, 4, 5, 6]),
      }),
      byteTabB.saveBook({
        title: 'Six Bytes B',
        authors: [],
        fileName: 'b.epub',
        data: new Uint8Array([11, 12, 13, 14, 15, 16]),
      }),
    ]);

    const byteFulfilled = byteResults.filter((r) => r.status === 'fulfilled');
    const byteRejected = byteResults.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(byteFulfilled).toHaveLength(1);
    expect(byteRejected).toHaveLength(1);
    expect(byteRejected[0]!.reason).toBeInstanceOf(LibraryStorageError);
    expect((byteRejected[0]!.reason as LibraryStorageError).code).toBe('QUOTA_EXCEEDED');
    const savedByteBooks = await byteTabA.listBooks();
    expect(savedByteBooks).toHaveLength(1);
    expect(savedByteBooks[0]?.byteSize).toBe(6);
  });

  it('prevents orphaned metadata when deleteBook interleaves with a deduplicated saveBook', async () => {
    const payload = new Uint8Array([42, 43, 44, 45]);

    // Case 1: deleteBook is triggered while a deduplicated saveBook holds the readwrite transaction
    let triggerDeleteDuringSave: (() => void) | null = null;
    const factory1 = createMockIdbFactory({
      onBooksGetAll: () => {
        triggerDeleteDuringSave?.();
      },
    });
    const tab1A = createIndexedDbLibraryStore('katha-interleave-1-db', factory1);
    const tab1B = createIndexedDbLibraryStore('katha-interleave-1-db', factory1);

    const initial1 = await tab1A.saveBook({
      title: 'Original Book',
      authors: ['Author'],
      fileName: 'orig.epub',
      data: payload,
    });
    // Warm tab1B's DB connection so deleteBook opens its transaction immediately when triggered
    await tab1B.listBooks();

    let deletePromise: Promise<void> | null = null;
    triggerDeleteDuringSave = () => {
      triggerDeleteDuringSave = null;
      deletePromise = tab1B.deleteBook(initial1.id);
    };

    await tab1A.saveBook({
      title: 'Original Book (Re-opened)',
      authors: ['Author'],
      fileName: 'orig-2.epub',
      data: new Uint8Array(payload),
    });
    expect(deletePromise).not.toBeNull();
    await deletePromise!;

    // saveBook committed first, then deleteBook removed both metadata and blob cleanly
    expect(await tab1A.listBooks()).toEqual([]);
    expect(await tab1A.getBook(initial1.id)).toBeNull();

    // Case 2: deleteBook starts first while another tab concurrently runs a deduplicated saveBook
    const factory2 = createMockIdbFactory();
    const tab2A = createIndexedDbLibraryStore('katha-interleave-2-db', factory2);
    const tab2B = createIndexedDbLibraryStore('katha-interleave-2-db', factory2);

    const initial2 = await tab2A.saveBook({
      title: 'Original Book 2',
      authors: ['Author'],
      fileName: 'orig2.epub',
      data: payload,
    });
    await tab2B.listBooks();

    const [, savedAfterDelete] = await Promise.all([
      tab2B.deleteBook(initial2.id),
      tab2A.saveBook({
        title: 'Original Book 2 (Re-saved)',
        authors: ['Author'],
        fileName: 'orig2-resaved.epub',
        data: new Uint8Array(payload),
      }),
    ]);

    // deleteBook ran first, so saveBook saw no existing book and persisted both metadata and blob
    const booksAfter = await tab2A.listBooks();
    expect(booksAfter).toHaveLength(1);
    const loadedAfter = await tab2A.getBook(savedAfterDelete.id);
    expect(loadedAfter).not.toBeNull();
    expect(Array.from(new Uint8Array(loadedAfter!.data))).toEqual([42, 43, 44, 45]);
  });

  it('upgrades a v2 database to v3 with the bookmarks store and by_bookId index while preserving existing data', async () => {
    const legacyBook = {
      id: 'v2-book-1',
      title: 'Legacy V2 Book',
      authors: ['Ada'],
      byteSize: 4,
      fileName: 'legacy-v2.epub',
      addedAt: 100,
      lastOpenedAt: 200,
    };
    const factory = createMockIdbFactory({
      seedV2Db: {
        name: 'katha-v2-upgrade-db',
        books: [legacyBook],
        blobs: [{ id: 'v2-book-1', data: new Uint8Array([1, 2, 3, 4]).buffer }],
        positions: [{ bookId: 'v2-book-1', sectionIndex: 1, characterOffset: 42, updatedAt: 300 }],
        session: [{ key: 'active', activeBookId: 'v2-book-1', updatedAt: 300 }],
      },
    });

    const store = createIndexedDbLibraryStore('katha-v2-upgrade-db', factory);
    expect((await store.listBooks()).map((b) => b.id)).toEqual(['v2-book-1']);
    expect((await store.getReadingPosition('v2-book-1'))?.characterOffset).toBe(42);
    expect((await store.getActiveSession())?.activeBookId).toBe('v2-book-1');
    expect(await store.listBookmarks('v2-book-1')).toEqual([]);

    const saved = await store.saveBookmark({
      bookId: 'v2-book-1',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      sectionIndex: 1,
      characterOffset: 42,
      sectionTitle: 'Chapter 2',
      snippet: 'Call me Ishmael.',
      createdAt: 400,
    });
    expect(saved.bookId).toBe('v2-book-1');
    expect(await store.listBookmarks('v2-book-1')).toEqual([saved]);
  });

  it('supports bookmark CRUD, validates CFIs strictly, orders by reading location, and cascades deletion in deleteBook', async () => {
    const store = createIndexedDbLibraryStore('katha-bookmarks-db', createMockIdbFactory());
    const bookA = await store.saveBook({
      title: 'Book A',
      authors: ['Author A'],
      fileName: 'a.epub',
      data: new Uint8Array([10, 20]),
    });
    const bookB = await store.saveBook({
      title: 'Book B',
      authors: ['Author B'],
      fileName: 'b.epub',
      data: new Uint8Array([30, 40]),
    });

    // Rejects empty or oversized CFIs instead of truncating them
    await expect(
      store.saveBookmark({
        bookId: bookA.id,
        cfi: '   ',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Chapter 1',
        snippet: 'Text',
      }),
    ).rejects.toThrow(LibraryStorageError);

    await expect(
      store.saveBookmark({
        bookId: bookA.id,
        cfi: `epubcfi(/6/2!/${'a'.repeat(MAX_CFI_LENGTH)})`,
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Chapter 1',
        snippet: 'Text',
      }),
    ).rejects.toThrow(LibraryStorageError);

    const bmLate = await store.saveBookmark({
      bookId: bookA.id,
      cfi: 'epubcfi(/6/6!/4/2/1:0)',
      sectionIndex: 2,
      characterOffset: 10,
      sectionTitle: 'Chapter 3',
      snippet: 'Third chapter   excerpt\nwith whitespace',
      createdAt: 100,
    });
    const bmEarly = await store.saveBookmark({
      bookId: bookA.id,
      cfi: 'epubcfi(/6/2!/4/2/1:0)',
      sectionIndex: 0,
      characterOffset: 5,
      sectionTitle: '  ',
      snippet: 'First chapter excerpt',
      createdAt: 200,
    });
    const bmOtherBook = await store.saveBookmark({
      bookId: bookB.id,
      cfi: 'epubcfi(/6/2!/4/2/1:0)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Book B Ch 1',
      snippet: 'Other book excerpt',
      createdAt: 300,
    });

    expect(bmLate.snippet).toBe('Third chapter excerpt with whitespace');
    expect(bmEarly.sectionTitle).toBe('Section 1');

    // Ordered by reading location (sectionIndex, characterOffset)
    const listA = await store.listBookmarks(bookA.id);
    expect(listA.map((b) => b.id)).toEqual([bmEarly.id, bmLate.id]);

    // Delete single bookmark
    await store.deleteBookmark(bmEarly.id);
    expect((await store.listBookmarks(bookA.id)).map((b) => b.id)).toEqual([bmLate.id]);

    // Deleting bookA atomically removes its remaining bookmarks without touching bookB's bookmarks
    await store.deleteBook(bookA.id);
    expect(await store.listBookmarks(bookA.id)).toEqual([]);
    expect((await store.listBookmarks(bookB.id)).map((b) => b.id)).toEqual([bmOtherBook.id]);
  });

  it('guards secondary writes when the parent book does not exist in STORE_BOOKS', async () => {
    const store = createIndexedDbLibraryStore('katha-missing-parent-db', createMockIdbFactory());

    // saveReadingPosition skips silently (matching touchBook)
    await store.saveReadingPosition({
      bookId: 'deleted-book',
      sectionIndex: 1,
      characterOffset: 50,
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      updatedAt: 1000,
    });
    expect(await store.getReadingPosition('deleted-book')).toBeNull();

    // saveStoryAnalysis skips silently
    await store.saveStoryAnalysis({
      bookId: 'deleted-book',
      sectionIndex: 0,
      characterOffset: 100,
      textLength: 100,
      characters: [],
      updatedAt: 1000,
    });
    expect(await store.getStoryAnalysis('deleted-book', 0, 100)).toBeNull();

    // saveBookmark rejects with LibraryStorageError and does not persist an orphan
    await expect(
      store.saveBookmark({
        bookId: 'deleted-book',
        cfi: 'epubcfi(/6/4!/4/2/1:0)',
        sectionIndex: 0,
        characterOffset: 10,
        sectionTitle: 'Chapter 1',
        snippet: 'Orphan bookmark',
      }),
    ).rejects.toThrow(LibraryStorageError);
    expect(await store.listBookmarks('deleted-book')).toEqual([]);

    // saveHighlight rejects with LibraryStorageError and does not persist an orphan
    await expect(
      store.saveHighlight({
        bookId: 'deleted-book',
        cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:10)',
        sectionIndex: 0,
        characterOffset: 10,
        sectionTitle: 'Chapter 1',
        text: 'Orphan highlight',
      }),
    ).rejects.toThrow(LibraryStorageError);
    expect(await store.listHighlights('deleted-book')).toEqual([]);
  });

  it('leaves no orphaned secondary records when deleteBook races with secondary writes', async () => {
    const factory = createMockIdbFactory();
    const tabA = createIndexedDbLibraryStore('katha-race-secondary-db', factory);
    const tabB = createIndexedDbLibraryStore('katha-race-secondary-db', factory);

    const book = await tabA.saveBook({
      id: 'race-book',
      title: 'Race Book',
      authors: ['Author'],
      fileName: 'race.epub',
      data: new Uint8Array([1, 2, 3]),
    });
    await tabB.listBooks();

    // Delete runs concurrently with all four secondary writes
    const results = await Promise.allSettled([
      tabA.deleteBook(book.id),
      tabB.saveReadingPosition({
        bookId: book.id,
        sectionIndex: 0,
        characterOffset: 25,
        cfi: 'epubcfi(/6/2!/4/2/1:0)',
        updatedAt: 2000,
      }),
      tabB.saveBookmark({
        bookId: book.id,
        cfi: 'epubcfi(/6/2!/4/2/1:0)',
        sectionIndex: 0,
        characterOffset: 25,
        sectionTitle: 'Ch 1',
        snippet: 'Race snippet',
      }),
      tabB.saveHighlight({
        bookId: book.id,
        cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:8)',
        sectionIndex: 0,
        characterOffset: 25,
        sectionTitle: 'Ch 1',
        text: 'Race quote',
      }),
      tabB.saveStoryAnalysis({
        bookId: book.id,
        sectionIndex: 0,
        characterOffset: 25,
        textLength: 25,
        characters: [],
        updatedAt: 2000,
      }),
    ]);

    expect(results[0]!.status).toBe('fulfilled');
    expect(results[1]!.status).toBe('fulfilled');
    expect(results[2]!.status).toBe('rejected');
    expect(results[3]!.status).toBe('rejected');
    expect(results[4]!.status).toBe('fulfilled');

    expect(await tabA.listBooks()).toEqual([]);
    expect(await tabA.getReadingPosition(book.id)).toBeNull();
    expect(await tabA.listBookmarks(book.id)).toEqual([]);
    expect(await tabA.listHighlights(book.id)).toEqual([]);
    expect(await tabA.getStoryAnalysis(book.id, 0, 25)).toBeNull();
  });

  it('pruneOrphanedRecords deletes orphaned secondary rows and blobs via getAllKeys without reading blob bytes', async () => {
    let blobsGetAllCalled = false;
    const deletedBlobKeys: unknown[] = [];
    const factory = createMockIdbFactory({
      onBlobsGetAll: () => {
        blobsGetAllCalled = true;
      },
      onBlobDelete: (key) => {
        deletedBlobKeys.push(key);
      },
      seedV5Db: {
        name: 'katha-prune-orphans-db',
        books: [
          {
            id: 'kept-book',
            title: 'Kept Book',
            authors: ['Author'],
            byteSize: 4,
            fileName: 'kept.epub',
            addedAt: 100,
            lastOpenedAt: 200,
          },
        ],
        blobs: [
          { id: 'kept-book', data: new Uint8Array([1, 2, 3, 4]).buffer },
          { id: 'orphan-book', data: new Uint8Array([5, 6, 7, 8]).buffer },
        ],
        positions: [
          { bookId: 'kept-book', sectionIndex: 1, characterOffset: 10, updatedAt: 500 },
          { bookId: 'orphan-book', sectionIndex: 2, characterOffset: 20, updatedAt: 600 },
        ],
        bookmarks: [
          {
            id: 'bm-kept',
            bookId: 'kept-book',
            cfi: 'epubcfi(/6/2!/4/2/1:0)',
            sectionIndex: 0,
            characterOffset: 0,
            sectionTitle: 'Ch 1',
            snippet: 'Kept',
            createdAt: 100,
          },
          {
            id: 'bm-orphan',
            bookId: 'orphan-book',
            cfi: 'epubcfi(/6/2!/4/2/1:0)',
            sectionIndex: 0,
            characterOffset: 0,
            sectionTitle: 'Ch 1',
            snippet: 'Orphan',
            createdAt: 100,
          },
        ],
        highlights: [
          {
            id: 'hl-kept',
            bookId: 'kept-book',
            cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:4)',
            sectionIndex: 0,
            characterOffset: 0,
            sectionTitle: 'Ch 1',
            text: 'Kept',
            note: '',
            createdAt: 100,
            updatedAt: 100,
          },
          {
            id: 'hl-orphan',
            bookId: 'orphan-book',
            cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:6)',
            sectionIndex: 0,
            characterOffset: 0,
            sectionTitle: 'Ch 1',
            text: 'Orphan',
            note: '',
            createdAt: 100,
            updatedAt: 100,
          },
        ],
        analysisCache: [
          {
            key: 'kept-book:0:50',
            bookId: 'kept-book',
            sectionIndex: 0,
            characterOffset: 50,
            textLength: 50,
            analysisVersion: ANALYSIS_CACHE_VERSION,
            characters: [],
            updatedAt: 100,
          },
          {
            key: 'orphan-book:0:50',
            bookId: 'orphan-book',
            sectionIndex: 0,
            characterOffset: 50,
            textLength: 50,
            analysisVersion: ANALYSIS_CACHE_VERSION,
            characters: [],
            updatedAt: 100,
          },
        ],
      },
    });

    const store = createIndexedDbLibraryStore('katha-prune-orphans-db', factory);
    await store.pruneOrphanedRecords();

    // STORE_BLOBS must be pruned via getAllKeys() without ever calling getAll()
    expect(blobsGetAllCalled).toBe(false);
    expect(deletedBlobKeys).toEqual(['orphan-book']);

    // Orphaned secondary records are removed
    expect(await store.getReadingPosition('orphan-book')).toBeNull();
    expect(await store.listBookmarks('orphan-book')).toEqual([]);
    expect(await store.listHighlights('orphan-book')).toEqual([]);
    expect(await store.getStoryAnalysis('orphan-book', 0, 50)).toBeNull();

    // Valid book, blob bytes, and secondary records are preserved
    const keptBook = await store.getBook('kept-book');
    expect(keptBook).not.toBeNull();
    expect(Array.from(new Uint8Array(keptBook!.data))).toEqual([1, 2, 3, 4]);
    expect((await store.getReadingPosition('kept-book'))?.characterOffset).toBe(10);
    expect((await store.listBookmarks('kept-book')).map((b) => b.id)).toEqual(['bm-kept']);
    expect((await store.listHighlights('kept-book')).map((h) => h.id)).toEqual(['hl-kept']);
    expect(await store.getStoryAnalysis('kept-book', 0, 50)).not.toBeNull();
  });

  it('migrates an existing v5 database to v6 with aiSettings store while preserving all existing data', async () => {
    const factory = createMockIdbFactory({
      seedV5Db: {
        name: 'katha-v5-upgrade-db',
        books: [
          {
            id: 'book-v5',
            title: 'Harbor Chronicle',
            authors: ['Mira Solis'],
            byteSize: 4,
            fileName: 'harbor.epub',
            addedAt: 100,
            lastOpenedAt: 200,
          },
        ],
        blobs: [{ id: 'book-v5', data: new Uint8Array([1, 2, 3, 4]).buffer }],
        positions: [{ bookId: 'book-v5', sectionIndex: 1, characterOffset: 42, updatedAt: 300 }],
        session: [{ key: 'active', activeBookId: 'book-v5', updatedAt: 300 }],
        bookmarks: [
          {
            id: 'bm-v5',
            bookId: 'book-v5',
            cfi: 'epubcfi(/6/2!/4/2/1:0)',
            sectionIndex: 1,
            characterOffset: 42,
            sectionTitle: 'Chapter 1',
            snippet: 'Fog rolled in',
            createdAt: 300,
          },
        ],
        highlights: [
          {
            id: 'hl-v5',
            bookId: 'book-v5',
            cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:12)',
            sectionIndex: 1,
            characterOffset: 42,
            sectionTitle: 'Chapter 1',
            text: 'Fog rolled in',
            note: 'Opening line',
            createdAt: 300,
            updatedAt: 300,
          },
        ],
        analysisCache: [
          {
            key: 'book-v5:1:42',
            bookId: 'book-v5',
            sectionIndex: 1,
            characterOffset: 42,
            textLength: 42,
            analysisVersion: ANALYSIS_CACHE_VERSION,
            characters: [],
            updatedAt: 300,
          },
        ],
      },
    });

    expect(LIBRARY_DB_VERSION).toBe(7);
    const store = createIndexedDbLibraryStore('katha-v5-upgrade-db', factory);

    // Default AI settings is null (off by default) after v5 -> v6 upgrade
    expect(await store.getAiSettings()).toBeNull();

    // All existing v5 records remain intact
    const books = await store.listBooks();
    expect(books.map((b) => b.id)).toEqual(['book-v5']);
    expect((await store.getReadingPosition('book-v5'))?.characterOffset).toBe(42);
    expect((await store.getActiveSession())?.activeBookId).toBe('book-v5');
    expect((await store.listBookmarks('book-v5')).map((b) => b.id)).toEqual(['bm-v5']);
    expect((await store.listHighlights('book-v5')).map((h) => h.id)).toEqual(['hl-v5']);
    expect(await store.getStoryAnalysis('book-v5', 1, 42)).not.toBeNull();

    // New aiSettings store works immediately after upgrade
    const saved = await store.saveAiSettings({
      enabled: false,
      provider: 'anthropic',
      apiKey: '  example-key-trim-9876  ',
      updatedAt: 1000,
    });
    expect(saved).toEqual({
      key: 'ai',
      enabled: false,
      provider: 'anthropic',
      apiKey: 'example-key-trim-9876',
      apiKeys: { anthropic: 'example-key-trim-9876' },
      updatedAt: 1000,
    });
    expect(await store.getAiSettings()).toEqual(saved);
  });

  it('persists, toggles, and clears AI settings while enforcing off-when-no-key and preserving settings across book deletion and pruning', async () => {
    const store = createIndexedDbLibraryStore('katha-ai-settings-db', createMockIdbFactory());

    // Off by default
    expect(await store.getAiSettings()).toBeNull();

    // Cannot enable AI without a key
    const withoutKey = await store.saveAiSettings({
      enabled: true,
      provider: 'anthropic',
      apiKey: '   ',
      updatedAt: 100,
    });
    expect(withoutKey.apiKey).toBeNull();
    expect(withoutKey.enabled).toBe(false);

    // Save a key (off by default until toggled on)
    const withKeyOff = await store.saveAiSettings({
      enabled: false,
      provider: 'anthropic',
      apiKey: 'example-key-sample-1234',
      updatedAt: 200,
    });
    expect(withKeyOff.apiKey).toBe('example-key-sample-1234');
    expect(withKeyOff.enabled).toBe(false);

    // Enable AI with the saved key
    const withKeyOn = await store.saveAiSettings({
      enabled: true,
      provider: 'anthropic',
      apiKey: 'example-key-sample-1234',
      updatedAt: 300,
    });
    expect(withKeyOn.enabled).toBe(true);
    expect(await store.getAiSettings()).toEqual(withKeyOn);

    // Book deletion and orphan pruning must never remove AI settings
    const book = await store.saveBook({
      id: 'temp-book',
      title: 'Temp Book',
      authors: ['Author'],
      fileName: 'temp.epub',
      data: new Uint8Array([1, 2, 3]),
    });
    await store.deleteBook(book.id);
    await store.pruneOrphanedRecords();
    expect(await store.getAiSettings()).toEqual(withKeyOn);

    // One-step removal clears the key completely
    await store.clearAiSettings();
    expect(await store.getAiSettings()).toBeNull();
  });

  it('persists and reads optional model selection in aiSettings', async () => {
    const store = createIndexedDbLibraryStore('katha-ai-model-db', createMockIdbFactory());
    const saved = await store.saveAiSettings({
      enabled: true,
      provider: 'anthropic',
      apiKey: 'example-key-model-1234',
      model: '  claude-haiku-4-5  ',
      updatedAt: 500,
    });
    expect(saved).toEqual({
      key: 'ai',
      enabled: true,
      provider: 'anthropic',
      apiKey: 'example-key-model-1234',
      apiKeys: { anthropic: 'example-key-model-1234' },
      model: 'claude-haiku-4-5',
      models: { anthropic: 'claude-haiku-4-5' },
      updatedAt: 500,
    });
    expect(await store.getAiSettings()).toEqual(saved);
  });

  it('stores per-provider API keys and models independently and allows local provider without an API key', async () => {
    const store = createIndexedDbLibraryStore('katha-ai-multiprovider-db', createMockIdbFactory());
    const anthropicKey = ['test', 'key', 'anthropic', '1111'].join('-');
    const openAiKey = ['test', 'key', 'openai', '2222'].join('-');

    // Save Anthropic key and model
    await store.saveAiSettings({
      enabled: true,
      provider: 'anthropic',
      apiKey: anthropicKey,
      model: 'claude-sonnet-5-6',
      updatedAt: 100,
    });

    // Save OpenAI key and model: Anthropic key and model must be preserved
    const afterOpenAi = await store.saveAiSettings({
      enabled: true,
      provider: 'openai',
      apiKey: openAiKey,
      model: 'gpt-4.1-mini',
      updatedAt: 200,
    });
    expect(afterOpenAi.provider).toBe('openai');
    expect(afterOpenAi.apiKey).toBe(openAiKey);
    expect(afterOpenAi.apiKeys).toEqual({
      anthropic: anthropicKey,
      openai: openAiKey,
    });
    expect(afterOpenAi.models).toEqual({
      anthropic: 'claude-sonnet-5-6',
      openai: 'gpt-4.1-mini',
    });

    // Cloud provider without a key cannot be enabled
    const googleWithoutKey = await store.saveAiSettings({
      enabled: true,
      provider: 'google',
      apiKey: null,
      model: 'gemini-2.5-flash',
      updatedAt: 300,
    });
    expect(googleWithoutKey.enabled).toBe(false);
    expect(googleWithoutKey.apiKey).toBeNull();
    expect(googleWithoutKey.apiKeys?.anthropic).toBe(anthropicKey);
    expect(googleWithoutKey.apiKeys?.openai).toBe(openAiKey);

    // Local provider CAN be enabled without an API key, and persists host + port
    const localEnabled = await store.saveAiSettings({
      enabled: true,
      provider: 'local',
      apiKey: null,
      model: 'llama3.2',
      localHost: '127.0.0.1',
      localPort: 1234,
      updatedAt: 400,
    });
    expect(localEnabled.enabled).toBe(true);
    expect(localEnabled.provider).toBe('local');
    expect(localEnabled.apiKey).toBeNull();
    expect(localEnabled.localHost).toBe('127.0.0.1');
    expect(localEnabled.localPort).toBe(1234);
    expect(localEnabled.apiKeys?.anthropic).toBe(anthropicKey);
    expect(localEnabled.apiKeys?.openai).toBe(openAiKey);
    expect(await store.getAiSettings()).toEqual(localEnabled);

    // Removing only OpenAI's key preserves Anthropic's key
    const removedOpenAi = await store.saveAiSettings({
      enabled: false,
      provider: 'openai',
      apiKey: null,
      updatedAt: 500,
    });
    expect(removedOpenAi.apiKey).toBeNull();
    expect(removedOpenAi.apiKeys).toEqual({ anthropic: anthropicKey });
  });

  it('stores custom endpoint API keys strictly per origin and requires origin acknowledgement to enable', async () => {
    const store = createIndexedDbLibraryStore('katha-ai-custom-origin-db', createMockIdbFactory());
    const alphaKey = ['test', 'key', 'alpha', '1111'].join('-');

    // Saving custom URL + key stores the key strictly under the normalized origin
    const savedA = await store.saveAiSettings({
      enabled: true,
      provider: 'custom',
      customBaseUrl: 'HTTPS://Alpha.Example.Test/v1/',
      apiKey: alphaKey,
      model: 'custom-alpha',
      updatedAt: 100,
    });
    expect(savedA.customBaseUrl).toBe('https://alpha.example.test/v1');
    expect(savedA.apiKey).toBe(alphaKey);
    expect(savedA.customApiKeys).toEqual({ 'https://alpha.example.test': alphaKey });
    expect(savedA.apiKeys?.custom).toBeUndefined();
    // Cannot enable until origin is acknowledged
    expect(savedA.enabled).toBe(false);

    // Acknowledge origin A -> now enabled succeeds
    const ackedA = await store.saveAiSettings({
      enabled: true,
      provider: 'custom',
      customBaseUrl: 'https://alpha.example.test/v1',
      customAcknowledgedOrigins: ['https://alpha.example.test'],
      updatedAt: 200,
    });
    expect(ackedA.enabled).toBe(true);
    expect(ackedA.apiKey).toBe(alphaKey);

    // Switching customBaseUrl to origin B MUST NOT reuse origin A's key or acknowledgement
    const switchedB = await store.saveAiSettings({
      enabled: true,
      provider: 'custom',
      customBaseUrl: 'https://beta.example.test/v1',
      updatedAt: 300,
    });
    expect(switchedB.customBaseUrl).toBe('https://beta.example.test/v1');
    expect(switchedB.apiKey).toBeNull();
    expect(switchedB.enabled).toBe(false);
    expect(switchedB.customApiKeys).toEqual({ 'https://alpha.example.test': alphaKey });

    // Switching back to a different path on origin A resolves origin A's key again
    const backToA = await store.saveAiSettings({
      enabled: true,
      provider: 'custom',
      customBaseUrl: 'https://alpha.example.test/v2',
      updatedAt: 400,
    });
    expect(backToA.apiKey).toBe(alphaKey);
    expect(backToA.enabled).toBe(true);
  });

  it('masks API keys safely and never leaks the key in storage errors', async () => {
    expect(maskApiKey(null)).toBe('');
    expect(maskApiKey(undefined)).toBe('');
    expect(maskApiKey('   ')).toBe('');
    expect(maskApiKey('short')).toBe('••••••••');
    expect(maskApiKey('12345678')).toBe('••••••••');
    expect(maskApiKey('example-key-mask-5678')).toBe('••••••••5678');

    const testPlaceholderKey = 'example-key-no-leak-9999';
    const failingStore = createIndexedDbLibraryStore('katha-ai-fail-db', undefined);
    try {
      await failingStore.saveAiSettings({
        enabled: true,
        provider: 'anthropic',
        apiKey: testPlaceholderKey,
      });
      expect.unreachable('Expected LibraryStorageError');
    } catch (err) {
      expect(err).toBeInstanceOf(LibraryStorageError);
      expect((err as Error).message).not.toContain(testPlaceholderKey);
    }
  });

  it('bounds oversized story analysis payloads by character count, alias count, string lengths, and serialized bytes', async () => {
    const store = createIndexedDbLibraryStore('katha-bounded-analysis-db', createMockIdbFactory());
    const book = await store.saveBook({
      id: 'book-hostile',
      title: 'Hostile EPUB',
      authors: ['Adversary'],
      fileName: 'hostile.epub',
      data: new Uint8Array([1, 2, 3]),
    });

    const oversizedCharacters = Array.from({ length: 600 }, (_, i) => ({
      id: `char-${i}-${'x'.repeat(200)}`,
      mainName: `Character ${i} ${'N'.repeat(200)}`,
      aliases: Array.from({ length: 40 }, (_, j) => `Alias ${i}-${j} ${'A'.repeat(200)}`),
      firstAppearanceOffset: i * 10,
      lastAppearanceOffset: i * 10 + 5,
      mentionCount: 600 - i,
      firstAppearance: {
        sectionIndex: 0,
        characterOffset: i * 10,
        sectionTitle: `Chapter 1 ${'T'.repeat(4096)}`,
      },
      lastAppearance: {
        sectionIndex: 0,
        characterOffset: i * 10 + 5,
        sectionTitle: `Chapter 1 ${'Z'.repeat(4096)}`,
      },
    }));

    const saved = await store.saveStoryAnalysis({
      bookId: book.id,
      sectionIndex: 0,
      characterOffset: 5000,
      textLength: 5000,
      characters: oversizedCharacters,
      updatedAt: 1000,
    });

    expect(saved.characters.length).toBeGreaterThan(0);
    expect(saved.characters.length).toBeLessThanOrEqual(200);
    for (const character of saved.characters) {
      expect(character.id.length).toBeLessThanOrEqual(128);
      expect(character.mainName.length).toBeLessThanOrEqual(128);
      expect(character.aliases.length).toBeLessThanOrEqual(16);
      for (const alias of character.aliases) {
        expect(alias.length).toBeLessThanOrEqual(128);
      }
      expect(character.firstAppearance.sectionTitle.length).toBeLessThanOrEqual(256);
      expect(character.lastAppearance.sectionTitle.length).toBeLessThanOrEqual(256);
    }

    const serializedBytes = new TextEncoder().encode(JSON.stringify(saved)).byteLength;
    expect(serializedBytes).toBeLessThanOrEqual(64 * 1024);

    const loaded = await store.getStoryAnalysis(book.id, 0, 5000);
    expect(loaded).toEqual(saved);

    // Rejects oversized bookId
    await expect(
      store.saveStoryAnalysis({
        bookId: 'b'.repeat(129),
        sectionIndex: 0,
        characterOffset: 0,
        textLength: 0,
        characters: [],
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
  });

  it('evicts oldest analysisCache entries across all books to enforce global entry and byte caps', async () => {
    const store = createIndexedDbLibraryStore('katha-global-analysis-cap-db', createMockIdbFactory(), {
      maxAnalysisCacheEntriesPerBook: 10,
      maxAnalysisCacheEntries: 4,
      maxAnalysisCacheEntryBytes: 64 * 1024,
      maxAnalysisCacheBytes: 64 * 1024,
    });

    const bookIds = ['book-1', 'book-2', 'book-3'];
    for (let i = 0; i < bookIds.length; i += 1) {
      await store.saveBook({
        id: bookIds[i]!,
        title: `Book ${i + 1}`,
        authors: ['Author'],
        fileName: `book-${i + 1}.epub`,
        data: new Uint8Array([i + 1, i + 2]),
      });
    }

    // Save 6 entries across 3 books with strictly increasing timestamps
    await store.saveStoryAnalysis({
      bookId: 'book-1',
      sectionIndex: 0,
      characterOffset: 10,
      textLength: 10,
      characters: [],
      updatedAt: 100,
    });
    await store.saveStoryAnalysis({
      bookId: 'book-2',
      sectionIndex: 0,
      characterOffset: 10,
      textLength: 10,
      characters: [],
      updatedAt: 200,
    });
    await store.saveStoryAnalysis({
      bookId: 'book-3',
      sectionIndex: 0,
      characterOffset: 10,
      textLength: 10,
      characters: [],
      updatedAt: 300,
    });
    await store.saveStoryAnalysis({
      bookId: 'book-1',
      sectionIndex: 0,
      characterOffset: 20,
      textLength: 20,
      characters: [],
      updatedAt: 400,
    });
    await store.saveStoryAnalysis({
      bookId: 'book-2',
      sectionIndex: 0,
      characterOffset: 20,
      textLength: 20,
      characters: [],
      updatedAt: 500,
    });
    await store.saveStoryAnalysis({
      bookId: 'book-3',
      sectionIndex: 0,
      characterOffset: 20,
      textLength: 20,
      characters: [],
      updatedAt: 600,
    });

    // Oldest 2 entries globally (updatedAt 100 and 200) must be evicted
    expect(await store.getStoryAnalysis('book-1', 0, 10)).toBeNull();
    expect(await store.getStoryAnalysis('book-2', 0, 10)).toBeNull();

    // Newest 4 entries remain
    expect(await store.getStoryAnalysis('book-3', 0, 10)).not.toBeNull();
    expect(await store.getStoryAnalysis('book-1', 0, 20)).not.toBeNull();
    expect(await store.getStoryAnalysis('book-2', 0, 20)).not.toBeNull();
    expect(await store.getStoryAnalysis('book-3', 0, 20)).not.toBeNull();

    // Global byte cap evicts oldest entries across books when serialized bytes would exceed maxAnalysisCacheBytes
    const byteStore = createIndexedDbLibraryStore('katha-global-analysis-bytes-db', createMockIdbFactory(), {
      maxAnalysisCacheEntriesPerBook: 10,
      maxAnalysisCacheEntries: 50,
      maxAnalysisCacheEntryBytes: 2048,
      maxAnalysisCacheBytes: 3000,
    });
    await byteStore.saveBook({
      id: 'b-a',
      title: 'Book A',
      authors: ['Author'],
      fileName: 'a.epub',
      data: new Uint8Array([1]),
    });
    await byteStore.saveBook({
      id: 'b-b',
      title: 'Book B',
      authors: ['Author'],
      fileName: 'b.epub',
      data: new Uint8Array([2]),
    });

    const makeChars = (prefix: string) =>
      Array.from({ length: 4 }, (_, idx) => ({
        id: `${prefix}-${idx}`,
        mainName: `${prefix} Character ${idx} ${'X'.repeat(60)}`,
        aliases: [`${prefix} Alias ${idx} ${'Y'.repeat(60)}`],
        firstAppearanceOffset: idx,
        lastAppearanceOffset: idx + 1,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: idx, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: idx + 1, sectionTitle: 'Chapter 1' },
      }));

    await byteStore.saveStoryAnalysis({
      bookId: 'b-a',
      sectionIndex: 0,
      characterOffset: 10,
      textLength: 10,
      characters: makeChars('one'),
      updatedAt: 100,
    });
    await byteStore.saveStoryAnalysis({
      bookId: 'b-b',
      sectionIndex: 0,
      characterOffset: 10,
      textLength: 10,
      characters: makeChars('two'),
      updatedAt: 200,
    });
    await byteStore.saveStoryAnalysis({
      bookId: 'b-a',
      sectionIndex: 0,
      characterOffset: 20,
      textLength: 20,
      characters: makeChars('three'),
      updatedAt: 300,
    });

    // Entry 1 (oldest) must have been evicted so total bytes remain <= 3000
    expect(await byteStore.getStoryAnalysis('b-a', 0, 10)).toBeNull();
    const keptTwo = await byteStore.getStoryAnalysis('b-b', 0, 10);
    const keptThree = await byteStore.getStoryAnalysis('b-a', 0, 20);
    expect(keptThree).not.toBeNull();
    const totalKeptBytes =
      (keptTwo ? new TextEncoder().encode(JSON.stringify(keptTwo)).byteLength : 0) +
      new TextEncoder().encode(JSON.stringify(keptThree)).byteLength;
    expect(totalKeptBytes).toBeLessThanOrEqual(3000);
  });

  it('enforces ID length limits and per-book/global count caps for bookmarks and highlights while allowing in-place updates', async () => {
    const factory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-secondary-caps-db', factory, {
      maxBookmarksPerBook: 2,
      maxTotalBookmarks: 3,
      maxHighlightsPerBook: 2,
      maxTotalHighlights: 3,
    });

    const bookA = await store.saveBook({
      id: 'book-a',
      title: 'Book A',
      authors: ['Author A'],
      fileName: 'a.epub',
      data: new Uint8Array([1, 2]),
    });
    const bookB = await store.saveBook({
      id: 'book-b',
      title: 'Book B',
      authors: ['Author B'],
      fileName: 'b.epub',
      data: new Uint8Array([3, 4]),
    });

    // Oversized id and bookId rejected with STORAGE_ERROR
    await expect(
      store.saveBookmark({
        id: 'i'.repeat(129),
        bookId: bookA.id,
        cfi: 'epubcfi(/6/2!/4/2/1:0)',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Ch 1',
        snippet: 'Snippet',
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    await expect(
      store.saveBookmark({
        bookId: 'b'.repeat(129),
        cfi: 'epubcfi(/6/2!/4/2/1:0)',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Ch 1',
        snippet: 'Snippet',
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    await expect(
      store.saveHighlight({
        id: 'h'.repeat(129),
        bookId: bookA.id,
        cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Ch 1',
        text: 'Passage',
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    await expect(
      store.saveHighlight({
        bookId: 'b'.repeat(129),
        cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Ch 1',
        text: 'Passage',
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    // Bookmarks: fill bookA to per-book cap (2)
    const bmA1 = await store.saveBookmark({
      id: 'bm-a-1',
      bookId: bookA.id,
      cfi: 'epubcfi(/6/2!/4/2/1:0)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Ch 1',
      snippet: 'One',
    });
    await store.saveBookmark({
      id: 'bm-a-2',
      bookId: bookA.id,
      cfi: 'epubcfi(/6/2!/4/2/1:10)',
      sectionIndex: 0,
      characterOffset: 10,
      sectionTitle: 'Ch 1',
      snippet: 'Two',
    });

    // Third new bookmark in bookA exceeds maxBookmarksPerBook (2)
    await expect(
      store.saveBookmark({
        id: 'bm-a-3',
        bookId: bookA.id,
        cfi: 'epubcfi(/6/2!/4/2/1:20)',
        sectionIndex: 0,
        characterOffset: 20,
        sectionTitle: 'Ch 1',
        snippet: 'Three',
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    // In-place update for existing bookmark ID succeeds even at per-book cap
    const updatedBmA1 = await store.saveBookmark({
      ...bmA1,
      snippet: 'Updated one',
    });
    expect(updatedBmA1.snippet).toBe('Updated one');

    // Fill global bookmark cap (3) via bookB
    await store.saveBookmark({
      id: 'bm-b-1',
      bookId: bookB.id,
      cfi: 'epubcfi(/6/2!/4/2/1:0)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Ch 1',
      snippet: 'B One',
    });

    // Second bookmark in bookB exceeds maxTotalBookmarks (3)
    await expect(
      store.saveBookmark({
        id: 'bm-b-2',
        bookId: bookB.id,
        cfi: 'epubcfi(/6/2!/4/2/1:10)',
        sectionIndex: 0,
        characterOffset: 10,
        sectionTitle: 'Ch 1',
        snippet: 'B Two',
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    // In-place update still succeeds at global cap
    const updatedAtGlobalCap = await store.saveBookmark({
      ...bmA1,
      snippet: 'Updated at global cap',
    });
    expect(updatedAtGlobalCap.snippet).toBe('Updated at global cap');

    // Highlights: fill bookA to per-book cap (2)
    const hlA1 = await store.saveHighlight({
      id: 'hl-a-1',
      bookId: bookA.id,
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Ch 1',
      text: 'Quote one',
      note: 'Note 1',
    });
    await store.saveHighlight({
      id: 'hl-a-2',
      bookId: bookA.id,
      cfi: 'epubcfi(/6/2!/4/2,/1:10,/1:15)',
      sectionIndex: 0,
      characterOffset: 10,
      sectionTitle: 'Ch 1',
      text: 'Quote two',
    });

    // Third new highlight in bookA exceeds maxHighlightsPerBook (2)
    await expect(
      store.saveHighlight({
        id: 'hl-a-3',
        bookId: bookA.id,
        cfi: 'epubcfi(/6/2!/4/2,/1:20,/1:25)',
        sectionIndex: 0,
        characterOffset: 20,
        sectionTitle: 'Ch 1',
        text: 'Quote three',
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    // In-place update for existing highlight ID succeeds even at per-book cap
    const updatedHlA1 = await store.saveHighlight({
      ...hlA1,
      note: 'Updated note',
    });
    expect(updatedHlA1.note).toBe('Updated note');

    // Fill global highlight cap (3) via bookB
    await store.saveHighlight({
      id: 'hl-b-1',
      bookId: bookB.id,
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Ch 1',
      text: 'B Quote one',
    });

    // Second highlight in bookB exceeds maxTotalHighlights (3)
    await expect(
      store.saveHighlight({
        id: 'hl-b-2',
        bookId: bookB.id,
        cfi: 'epubcfi(/6/2!/4/2,/1:10,/1:15)',
        sectionIndex: 0,
        characterOffset: 10,
        sectionTitle: 'Ch 1',
        text: 'B Quote two',
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    // Concurrent tab writes cannot bypass bookmark or highlight caps
    const raceFactory = createMockIdbFactory();
    const tabA = createIndexedDbLibraryStore('katha-secondary-race-db', raceFactory, {
      maxBookmarksPerBook: 1,
      maxTotalBookmarks: 1,
      maxHighlightsPerBook: 1,
      maxTotalHighlights: 1,
    });
    const tabB = createIndexedDbLibraryStore('katha-secondary-race-db', raceFactory, {
      maxBookmarksPerBook: 1,
      maxTotalBookmarks: 1,
      maxHighlightsPerBook: 1,
      maxTotalHighlights: 1,
    });

    const raceBook = await tabA.saveBook({
      id: 'race-cap-book',
      title: 'Race Cap Book',
      authors: ['Author'],
      fileName: 'race-cap.epub',
      data: new Uint8Array([9, 8]),
    });
    await tabB.listBooks();

    const bmRace = await Promise.allSettled([
      tabA.saveBookmark({
        id: 'race-bm-a',
        bookId: raceBook.id,
        cfi: 'epubcfi(/6/2!/4/2/1:0)',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Ch 1',
        snippet: 'A',
      }),
      tabB.saveBookmark({
        id: 'race-bm-b',
        bookId: raceBook.id,
        cfi: 'epubcfi(/6/2!/4/2/1:5)',
        sectionIndex: 0,
        characterOffset: 5,
        sectionTitle: 'Ch 1',
        snippet: 'B',
      }),
    ]);
    expect(bmRace.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const bmRejected = bmRace.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(bmRejected).toHaveLength(1);
    expect(bmRejected[0]!.reason).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(await tabA.listBookmarks(raceBook.id)).toHaveLength(1);

    const hlRace = await Promise.allSettled([
      tabA.saveHighlight({
        id: 'race-hl-a',
        bookId: raceBook.id,
        cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:4)',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Ch 1',
        text: 'Quote A',
      }),
      tabB.saveHighlight({
        id: 'race-hl-b',
        bookId: raceBook.id,
        cfi: 'epubcfi(/6/2!/4/2,/1:5,/1:9)',
        sectionIndex: 0,
        characterOffset: 5,
        sectionTitle: 'Ch 1',
        text: 'Quote B',
      }),
    ]);
    expect(hlRace.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const hlRejected = hlRace.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(hlRejected).toHaveLength(1);
    expect(hlRejected[0]!.reason).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(await tabA.listHighlights(raceBook.id)).toHaveLength(1);
  });

  it('persists, toggles, and clears illustration settings beside the AI key without leaking the key', async () => {
    const store = createIndexedDbLibraryStore('katha-illustration-settings-db', createMockIdbFactory());

    expect(await store.getIllustrationSettings()).toBeNull();

    // Cannot enable without an API key
    const noKey = await store.saveIllustrationSettings({
      enabled: true,
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      apiKey: '   ',
      updatedAt: 100,
    });
    expect(noKey.apiKey).toBeNull();
    expect(noKey.enabled).toBe(false);
    expect(noKey.provider).toBe('google');
    expect(noKey.model).toBe('imagen-3.0-generate-002');

    // Save key alongside Anthropic AI key; neither overwrites the other
    await store.saveAiSettings({
      enabled: true,
      provider: 'anthropic',
      apiKey: 'example-anthropic-key-1111',
      updatedAt: 150,
    });
    const saved = await store.saveIllustrationSettings({
      enabled: true,
      provider: 'openai',
      model: 'dall-e-3',
      apiKey: '  example-image-key-2222  ',
      updatedAt: 200,
    });
    expect(saved).toEqual({
      key: 'illustrations',
      enabled: true,
      provider: 'openai',
      model: 'dall-e-3',
      apiKey: 'example-image-key-2222',
      apiKeys: {
        openai: 'example-image-key-2222',
      },
      updatedAt: 200,
    });
    expect(await store.getIllustrationSettings()).toEqual(saved);
    expect((await store.getAiSettings())?.apiKey).toBe('example-anthropic-key-1111');

    // Removing illustration settings leaves AI settings untouched
    await store.clearIllustrationSettings();
    expect(await store.getIllustrationSettings()).toBeNull();
    expect((await store.getAiSettings())?.apiKey).toBe('example-anthropic-key-1111');

    // Storage errors never leak the illustration key
    const secret = 'example-image-secret-no-leak-7777';
    const unavailable = createIndexedDbLibraryStore('katha-illustration-fail-db', undefined);
    try {
      await unavailable.saveIllustrationSettings({
        enabled: true,
        provider: 'openai',
        model: 'gpt-image-1',
        apiKey: secret,
      });
      expect.unreachable('Expected saveIllustrationSettings to throw');
    } catch (err) {
      expect(String(err)).not.toContain(secret);
    }
  });

  it('isolates illustration API keys per provider, restores configured providers, and removes keys per provider', async () => {
    const store = createIndexedDbLibraryStore('katha-illustration-per-provider-db', createMockIdbFactory());

    // 1. Save OpenAI key and enable
    const openAiSaved = await store.saveIllustrationSettings({
      enabled: true,
      provider: 'openai',
      model: 'gpt-image-1',
      apiKey: 'openai-secret-1111',
      updatedAt: 100,
    });
    expect(openAiSaved).toEqual({
      key: 'illustrations',
      enabled: true,
      provider: 'openai',
      model: 'gpt-image-1',
      apiKey: 'openai-secret-1111',
      apiKeys: { openai: 'openai-secret-1111' },
      updatedAt: 100,
    });

    // 2. Switch to unconfigured Google Imagen: OpenAI key stays under openai, Google has null key and is disabled
    const switchedToGoogle = await store.saveIllustrationSettings({
      enabled: true,
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      apiKey: null,
      apiKeys: openAiSaved.apiKeys,
      updatedAt: 200,
    });
    expect(switchedToGoogle).toEqual({
      key: 'illustrations',
      enabled: false,
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      apiKey: null,
      apiKeys: { openai: 'openai-secret-1111' },
      updatedAt: 200,
    });

    // 3. Save Google key without overwriting OpenAI key
    const googleSaved = await store.saveIllustrationSettings({
      enabled: true,
      provider: 'google',
      model: 'imagen-3.0-fast-generate-001',
      apiKey: 'google-secret-2222',
      updatedAt: 300,
    });
    expect(googleSaved).toEqual({
      key: 'illustrations',
      enabled: true,
      provider: 'google',
      model: 'imagen-3.0-fast-generate-001',
      apiKey: 'google-secret-2222',
      apiKeys: {
        openai: 'openai-secret-1111',
        google: 'google-secret-2222',
      },
      updatedAt: 300,
    });

    // 4. Switch back to OpenAI: resolves OpenAI's key while preserving Google's key
    const backToOpenAi = await store.saveIllustrationSettings({
      enabled: true,
      provider: 'openai',
      model: 'gpt-image-1',
      apiKeys: googleSaved.apiKeys,
      updatedAt: 400,
    });
    expect(backToOpenAi.apiKey).toBe('openai-secret-1111');
    expect(backToOpenAi.enabled).toBe(true);
    expect(backToOpenAi.apiKeys).toEqual({
      openai: 'openai-secret-1111',
      google: 'google-secret-2222',
    });

    // 5. Remove only OpenAI's key: Google's key remains stored
    const removedOpenAi = await store.saveIllustrationSettings({
      enabled: false,
      provider: 'openai',
      model: 'gpt-image-1',
      apiKey: null,
      updatedAt: 500,
    });
    expect(removedOpenAi).toEqual({
      key: 'illustrations',
      enabled: false,
      provider: 'openai',
      model: 'gpt-image-1',
      apiKey: null,
      apiKeys: { google: 'google-secret-2222' },
      updatedAt: 500,
    });
    expect(await store.getIllustrationSettings()).toEqual(removedOpenAi);
  });

  it('migrates legacy single-key illustration records strictly to their stored provider on read', async () => {
    const idbFactory = createMockIdbFactory();
    const dbName = 'katha-illustration-legacy-db';
    const store = createIndexedDbLibraryStore(dbName, idbFactory);

    // Initialize schema first
    expect(await store.getIllustrationSettings()).toBeNull();

    // Seed a legacy v7 record with a single `apiKey` and no `apiKeys` map
    await new Promise<void>((resolve, reject) => {
      const openReq = idbFactory.open(dbName, 7);
      openReq.onerror = () => reject(openReq.error);
      openReq.onsuccess = () => {
        const db = openReq.result;
        const tx = db.transaction('aiSettings', 'readwrite');
        tx.objectStore('aiSettings').put({
          key: 'illustrations',
          enabled: true,
          provider: 'openai',
          model: 'dall-e-3',
          apiKey: 'legacy-openai-key-9999',
          updatedAt: 1234,
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
    });

    // Reading migrates the legacy key strictly to 'openai'
    const migrated = await store.getIllustrationSettings();
    expect(migrated).toEqual({
      key: 'illustrations',
      enabled: true,
      provider: 'openai',
      model: 'dall-e-3',
      apiKey: 'legacy-openai-key-9999',
      apiKeys: { openai: 'legacy-openai-key-9999' },
      updatedAt: 1234,
    });

    // Switching to Google Imagen never inherits the legacy OpenAI key
    const switchedToGoogle = await store.saveIllustrationSettings({
      enabled: true,
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      updatedAt: 2000,
    });
    expect(switchedToGoogle).toEqual({
      key: 'illustrations',
      enabled: false,
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      apiKey: null,
      apiKeys: { openai: 'legacy-openai-key-9999' },
      updatedAt: 2000,
    });
  });

  it('saves, lists, updates, deletes scene illustrations beside the book and removes them when the book is deleted', async () => {
    const store = createIndexedDbLibraryStore('katha-illustrations-db', createMockIdbFactory());

    const bookA = await store.saveBook({
      id: 'book-a',
      title: 'Harbor Watch',
      authors: ['Mira Solis'],
      fileName: 'harbor.epub',
      data: new Uint8Array([1, 2, 3]),
    });
    const bookB = await store.saveBook({
      id: 'book-b',
      title: 'Lantern Cove',
      authors: ['Mira Solis'],
      fileName: 'lantern.epub',
      data: new Uint8Array([4, 5, 6]),
    });

    const imgBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ch2Ill = await store.saveIllustration({
      id: 'ill-ch2',
      bookId: bookA.id,
      sectionIndex: 1,
      sectionTitle: 'Chapter 2: The Bell Tower',
      characterOffset: 120,
      altText: 'Lanterns flickered along the stone steps.',
      passage: 'Lanterns flickered along the stone steps above the quay.',
      promptUsed: 'Lanterns flickered along the stone steps. (Style: book-illustration)',
      provider: 'openai',
      model: 'gpt-image-1',
      mimeType: 'image/png',
      imageData: imgBytes,
      createdAt: 200,
    });
    const ch1Ill = await store.saveIllustration({
      id: 'ill-ch1',
      bookId: bookA.id,
      sectionIndex: 0,
      sectionTitle: 'Chapter 1: Fog at the Pier',
      characterOffset: 40,
      altText: 'Captain Rowan stood at the pier in the fog.',
      passage: 'Captain Rowan stood at the pier beside Clara Vance.',
      promptUsed: 'Captain Rowan stood at the pier in the fog.',
      provider: 'openai',
      model: 'gpt-image-1',
      mimeType: 'image/png',
      imageData: imgBytes,
      createdAt: 100,
    });
    await store.saveIllustration({
      id: 'ill-other-book',
      bookId: bookB.id,
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      characterOffset: 10,
      altText: 'A quiet cove at dawn.',
      passage: 'The cove lay quiet at dawn.',
      promptUsed: 'A quiet cove at dawn.',
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      mimeType: 'image/png',
      imageData: imgBytes,
      createdAt: 300,
    });

    // Sorted by chapter/sectionIndex then characterOffset
    const listA = await store.listIllustrations(bookA.id);
    expect(listA.map((item) => item.id)).toEqual([ch1Ill.id, ch2Ill.id]);
    expect(listA[0]!.source).toBe('ai');
    expect(new Uint8Array(listA[0]!.imageData)).toEqual(imgBytes);

    // Updating altText in place preserves id
    await store.saveIllustration({
      ...ch1Ill,
      altText: 'Edited alt text: foggy pier at twilight.',
    });
    const updatedListA = await store.listIllustrations(bookA.id);
    expect(updatedListA[0]!.altText).toBe('Edited alt text: foggy pier at twilight.');

    // Deleting bookA deletes all of bookA's illustrations, leaving bookB's intact
    await store.deleteBook(bookA.id);
    expect(await store.listIllustrations(bookA.id)).toEqual([]);
    expect((await store.listIllustrations(bookB.id)).map((item) => item.id)).toEqual(['ill-other-book']);

    // Explicit deleteIllustration removes individual record
    await store.deleteIllustration('ill-other-book');
    expect(await store.listIllustrations(bookB.id)).toEqual([]);
  });

  it('rejects image/svg+xml and spoofed magic bytes on save and skips legacy invalid rows in listIllustrations', async () => {
    const idbFactory = createMockIdbFactory();
    const dbName = 'katha-illustrations-raster-db';
    const store = createIndexedDbLibraryStore(dbName, idbFactory);
    const book = await store.saveBook({
      id: 'book-raster',
      title: 'Harbor Watch',
      authors: ['Mira Solis'],
      fileName: 'harbor.epub',
      data: new Uint8Array([1, 2, 3]),
    });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

    // Rejects image/svg+xml on save
    await expect(
      store.saveIllustration({
        id: 'ill-svg',
        bookId: book.id,
        sectionIndex: 0,
        sectionTitle: 'Chapter 1',
        characterOffset: 10,
        altText: 'SVG payload',
        passage: 'Harbor scene.',
        promptUsed: 'Harbor scene.',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/svg+xml' as unknown as 'image/png',
        imageData: svgBytes,
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    // Rejects spoofed magic bytes (SVG bytes labeled image/png)
    await expect(
      store.saveIllustration({
        id: 'ill-spoofed',
        bookId: book.id,
        sectionIndex: 0,
        sectionTitle: 'Chapter 1',
        characterOffset: 10,
        altText: 'Spoofed PNG payload',
        passage: 'Harbor scene.',
        promptUsed: 'Harbor scene.',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: svgBytes,
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    // Accepts valid PNG, JPEG, and WebP
    await store.saveIllustration({
      id: 'ill-png',
      bookId: book.id,
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      characterOffset: 10,
      altText: 'Valid PNG',
      passage: 'Harbor scene.',
      promptUsed: 'Harbor scene.',
      provider: 'openai',
      model: 'gpt-image-1',
      mimeType: 'image/png',
      imageData: pngBytes,
      createdAt: 100,
    });
    await store.saveIllustration({
      id: 'ill-jpeg',
      bookId: book.id,
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      characterOffset: 20,
      altText: 'Valid JPEG',
      passage: 'Harbor scene.',
      promptUsed: 'Harbor scene.',
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      mimeType: 'image/jpeg',
      imageData: jpegBytes,
      createdAt: 200,
    });
    await store.saveIllustration({
      id: 'ill-webp',
      bookId: book.id,
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      characterOffset: 30,
      altText: 'Valid WebP',
      passage: 'Harbor scene.',
      promptUsed: 'Harbor scene.',
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      mimeType: 'image/webp',
      imageData: webpBytes,
      createdAt: 300,
    });

    // Directly inject legacy image/svg+xml and corrupted PNG rows into the illustrations store
    await new Promise<void>((resolve, reject) => {
      const openReq = idbFactory.open(dbName, LIBRARY_DB_VERSION);
      openReq.onerror = () => reject(openReq.error ?? new Error('open failed'));
      openReq.onsuccess = () => {
        const db = openReq.result;
        const tx = db.transaction('illustrations', 'readwrite');
        const illStore = tx.objectStore('illustrations');
        illStore.put({
          id: 'ill-legacy-svg',
          bookId: book.id,
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          characterOffset: 40,
          altText: 'Legacy SVG illustration',
          passage: 'Harbor scene.',
          promptUsed: 'Harbor scene.',
          provider: 'fixture',
          model: 'legacy',
          source: 'ai',
          mimeType: 'image/svg+xml',
          imageData: svgBytes.slice().buffer,
          createdAt: 400,
        });
        illStore.put({
          id: 'ill-corrupt-png',
          bookId: book.id,
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          characterOffset: 50,
          altText: 'Corrupt PNG illustration',
          passage: 'Harbor scene.',
          promptUsed: 'Harbor scene.',
          provider: 'openai',
          model: 'gpt-image-1',
          source: 'ai',
          mimeType: 'image/png',
          imageData: svgBytes.slice().buffer,
          createdAt: 500,
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('tx failed'));
      };
    });

    // listIllustrations skips legacy SVG and corrupt rows cleanly without throwing
    const listed = await store.listIllustrations(book.id);
    expect(listed.map((item) => item.id)).toEqual(['ill-png', 'ill-jpeg', 'ill-webp']);
  });

  it('clamps AI chapter cache fields and trims oversized payloads to fit maxAnalysisCacheEntryBytes', async () => {
    const idbFactory = createMockIdbFactory();
    const maxEntryBytes = 1400;
    const store = createIndexedDbLibraryStore('katha-ai-chapter-clamp-db', idbFactory, {
      maxAnalysisCacheEntryBytes: maxEntryBytes,
    });

    const book = await store.saveBook({
      id: 'book-ai-clamp',
      title: 'Lantern Coast',
      authors: ['Nadia Kestrel'],
      fileName: 'lantern-coast.epub',
      data: new Uint8Array([1, 2, 3]),
    });

    const oversizedRequestKey = `rk-${'a'.repeat(AI_CHAPTER_CACHE_LIMITS.maxRequestKeyLength + 50)}`;
    const oversizedModel = `model-${'m'.repeat(AI_CHAPTER_CACHE_LIMITS.maxModelLength + 50)}`;
    const speakerSuggestions = Array.from({ length: AI_CHAPTER_CACHE_LIMITS.maxSpeakerSuggestions + 25 }, (_, i) => ({
      quoteId: `q-${i}-${'q'.repeat(AI_CHAPTER_CACHE_LIMITS.maxQuoteIdLength + 20)}`,
      speaker: `Speaker-${i}-${'s'.repeat(AI_CHAPTER_CACHE_LIMITS.maxNameLength + 20)}`,
      characterId: `char-${i}-${'c'.repeat(AI_CHAPTER_CACHE_LIMITS.maxIdLength + 20)}`,
      confidence: 'high' as const,
      addressee: `Addressee-${i}-${'d'.repeat(AI_CHAPTER_CACHE_LIMITS.maxNameLength + 20)}`,
      addresseeCharacterId: `addr-${i}-${'x'.repeat(AI_CHAPTER_CACHE_LIMITS.maxIdLength + 20)}`,
      addresseeConfidence: 'medium' as const,
      rationale: `Reason-${i}-${'r'.repeat(AI_CHAPTER_CACHE_LIMITS.maxRationaleLength + 50)}`,
    }));
    const characterSuggestions = Array.from({ length: 4 }, (_, i) => ({
      characterId: `ch-${i}`,
      mainName: `Name-${i}-${'n'.repeat(AI_CHAPTER_CACHE_LIMITS.maxNameLength + 30)}`,
      aliases: Array.from({ length: AI_CHAPTER_CACHE_LIMITS.maxAliasesPerCharacter + 6 }, (_, a) =>
        `Alias-${a}-${'z'.repeat(AI_CHAPTER_CACHE_LIMITS.maxNameLength + 10)}`,
      ),
      descriptionSoFar: `Desc-${i}-${'t'.repeat(AI_CHAPTER_CACHE_LIMITS.maxDescriptionLength + 100)}`,
    }));

    const saved = await store.saveAiChapterCache({
      bookId: book.id,
      sectionIndex: 0,
      requestKey: oversizedRequestKey,
      response: {
        provider: 'fixture',
        model: oversizedModel,
        source: 'ai',
        speakerSuggestions,
        characterSuggestions,
      },
      updatedAt: 1000,
    });

    expect(saved.requestKey.length).toBeLessThanOrEqual(AI_CHAPTER_CACHE_LIMITS.maxRequestKeyLength);
    expect(saved.response.model.length).toBeLessThanOrEqual(AI_CHAPTER_CACHE_LIMITS.maxModelLength);
    expect(new TextEncoder().encode(JSON.stringify(saved)).byteLength).toBeLessThanOrEqual(maxEntryBytes);

    const loaded = await store.getAiChapterCache(book.id, 0);
    expect(loaded).toEqual(saved);

    // Also verify field clamping when entry fits within the byte budget
    const generousStore = createIndexedDbLibraryStore('katha-ai-chapter-clamp-generous-db', createMockIdbFactory());
    const generousBook = await generousStore.saveBook({
      id: 'book-ai-generous',
      title: 'Lantern Coast',
      authors: ['Nadia Kestrel'],
      fileName: 'lantern-coast.epub',
      data: new Uint8Array([1, 2, 3]),
    });
    const clamped = await generousStore.saveAiChapterCache({
      bookId: generousBook.id,
      sectionIndex: 0,
      requestKey: oversizedRequestKey,
      response: {
        provider: 'fixture',
        model: oversizedModel,
        source: 'ai',
        speakerSuggestions: [speakerSuggestions[0]!],
        characterSuggestions: [characterSuggestions[0]!],
      },
      updatedAt: 2000,
    });
    expect(clamped.requestKey.length).toBe(AI_CHAPTER_CACHE_LIMITS.maxRequestKeyLength);
    expect(clamped.response.model.length).toBe(AI_CHAPTER_CACHE_LIMITS.maxModelLength);
    expect(clamped.response.speakerSuggestions[0]!.quoteId.length).toBe(AI_CHAPTER_CACHE_LIMITS.maxQuoteIdLength);
    expect(clamped.response.speakerSuggestions[0]!.speaker!.length).toBe(AI_CHAPTER_CACHE_LIMITS.maxNameLength);
    expect(clamped.response.speakerSuggestions[0]!.rationale!.length).toBe(AI_CHAPTER_CACHE_LIMITS.maxRationaleLength);
    expect(clamped.response.characterSuggestions[0]!.mainName.length).toBe(AI_CHAPTER_CACHE_LIMITS.maxNameLength);
    expect(clamped.response.characterSuggestions[0]!.aliases!.length).toBe(AI_CHAPTER_CACHE_LIMITS.maxAliasesPerCharacter);
    expect(clamped.response.characterSuggestions[0]!.aliases![0]!.length).toBe(AI_CHAPTER_CACHE_LIMITS.maxNameLength);
    expect(clamped.response.characterSuggestions[0]!.descriptionSoFar!.length).toBe(
      AI_CHAPTER_CACHE_LIMITS.maxDescriptionLength,
    );
  });

  it('shares LRU eviction across rule-based and ai-chapter cache records while protecting ai-corrections', async () => {
    const idbFactory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-shared-lru-db', idbFactory, {
      maxAnalysisCacheEntriesPerBook: 2,
      maxAnalysisCacheEntries: 3,
      maxAnalysisCacheBytes: 64 * 1024,
    });

    const bookA = await store.saveBook({
      id: 'book-lru-a',
      title: 'Book A',
      authors: ['Nadia Kestrel'],
      fileName: 'a.epub',
      data: new Uint8Array([1, 2]),
    });
    const bookB = await store.saveBook({
      id: 'book-lru-b',
      title: 'Book B',
      authors: ['Tomas Orlov'],
      fileName: 'b.epub',
      data: new Uint8Array([3, 4]),
    });

    const sampleChar = {
      id: 'char-1',
      mainName: 'Nadia Kestrel',
      aliases: ['Nadia'],
      firstAppearanceOffset: 0,
      lastAppearanceOffset: 50,
      mentionCount: 2,
      firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Ch 1' },
      lastAppearance: { sectionIndex: 0, characterOffset: 50, sectionTitle: 'Ch 1' },
    };

    // Save user AI corrections for bookA at an old timestamp; they must never be evicted by LRU.
    await store.saveAiCorrections({
      bookId: bookA.id,
      descriptions: { 'char-1': { action: 'edit', text: 'Signal keeper at the jetty.' } },
      removedCharacterIds: [],
      renamedCharacters: { 'char-1': 'Nadia K.' },
      undoneMergeIds: [],
      relations: {},
      updatedAt: 10,
    });

    // Per-book cap = 2: save rule-based (t=100), ai-chapter (t=200), then ai-chapter (t=300) -> rule-based (t=100) evicted
    await store.saveStoryAnalysis({
      bookId: bookA.id,
      sectionIndex: 0,
      characterOffset: 100,
      textLength: 100,
      characters: [sampleChar],
      updatedAt: 100,
    });
    await store.saveAiChapterCache({
      bookId: bookA.id,
      sectionIndex: 0,
      requestKey: 'rk-a-0',
      response: {
        provider: 'fixture',
        model: 'fixture-v1',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [{ characterId: 'char-1', mainName: 'Nadia Kestrel' }],
      },
      updatedAt: 200,
    });
    await store.saveAiChapterCache({
      bookId: bookA.id,
      sectionIndex: 1,
      requestKey: 'rk-a-1',
      response: {
        provider: 'fixture',
        model: 'fixture-v1',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [{ characterId: 'char-1', mainName: 'Nadia Kestrel' }],
      },
      updatedAt: 300,
    });

    expect(await store.getStoryAnalysis(bookA.id, 0, 100)).toBeNull();
    expect(await store.getAiChapterCache(bookA.id, 0)).not.toBeNull();
    expect(await store.getAiChapterCache(bookA.id, 1)).not.toBeNull();

    // Global cap = 3: save two entries for bookB (t=400, t=500) -> oldest bookA ai-chapter (t=200) evicted
    await store.saveStoryAnalysis({
      bookId: bookB.id,
      sectionIndex: 0,
      characterOffset: 100,
      textLength: 100,
      characters: [sampleChar],
      updatedAt: 400,
    });
    await store.saveStoryAnalysis({
      bookId: bookB.id,
      sectionIndex: 0,
      characterOffset: 200,
      textLength: 200,
      characters: [sampleChar],
      updatedAt: 500,
    });

    expect(await store.getAiChapterCache(bookA.id, 0)).toBeNull();
    expect(await store.getAiChapterCache(bookA.id, 1)).not.toBeNull();
    expect(await store.getStoryAnalysis(bookB.id, 0, 100)).not.toBeNull();
    expect(await store.getStoryAnalysis(bookB.id, 0, 200)).not.toBeNull();

    // AI corrections remain completely intact despite LRU evictions
    const preservedCorrections = await store.getAiCorrections(bookA.id);
    expect(preservedCorrections?.descriptions['char-1']).toEqual({
      action: 'edit',
      text: 'Signal keeper at the jetty.',
    });
    expect(preservedCorrections?.renamedCharacters['char-1']).toBe('Nadia K.');

    // deleteStoryAnalysisForBook still deletes both ai-chapter and ai-corrections for that book
    await store.deleteStoryAnalysisForBook(bookA.id);
    expect(await store.getAiChapterCache(bookA.id, 1)).toBeNull();
    expect(await store.getAiCorrections(bookA.id)).toBeNull();
    // Book B entries remain untouched
    expect(await store.getStoryAnalysis(bookB.id, 0, 200)).not.toBeNull();
  });

  it('enforces shared global byte cap across ai-chapter and rule-based entries while protecting ai-corrections', async () => {
    const idbFactory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-shared-bytes-db', idbFactory, {
      maxAnalysisCacheEntriesPerBook: 10,
      maxAnalysisCacheEntries: 10,
      maxAnalysisCacheEntryBytes: 1500,
      maxAnalysisCacheBytes: 1800,
    });

    const book = await store.saveBook({
      id: 'book-bytes',
      title: 'Byte Budget',
      authors: ['Soren Lind'],
      fileName: 'bytes.epub',
      data: new Uint8Array([5, 6]),
    });

    await store.saveAiCorrections({
      bookId: book.id,
      descriptions: { 'char-1': { action: 'edit', text: 'Must stay protected.' } },
      removedCharacterIds: [],
      renamedCharacters: {},
      undoneMergeIds: [],
      relations: {},
      updatedAt: 1,
    });

    // Save an ~1100-byte ai-chapter entry
    await store.saveAiChapterCache({
      bookId: book.id,
      sectionIndex: 0,
      requestKey: 'rk-0',
      response: {
        provider: 'fixture',
        model: 'fixture-v1',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [
          {
            characterId: 'char-1',
            mainName: 'Soren Lind',
            descriptionSoFar: 'x'.repeat(450),
          },
          {
            characterId: 'char-2',
            mainName: 'Clara Vance',
            descriptionSoFar: 'y'.repeat(450),
          },
        ],
      },
      updatedAt: 100,
    });
    expect(await store.getAiChapterCache(book.id, 0)).not.toBeNull();

    // Save a second ~1100-byte ai-chapter entry; combined bytes exceed 1800, so section 0 is evicted
    await store.saveAiChapterCache({
      bookId: book.id,
      sectionIndex: 1,
      requestKey: 'rk-1',
      response: {
        provider: 'fixture',
        model: 'fixture-v1',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [
          {
            characterId: 'char-1',
            mainName: 'Soren Lind',
            descriptionSoFar: 'a'.repeat(450),
          },
          {
            characterId: 'char-2',
            mainName: 'Clara Vance',
            descriptionSoFar: 'b'.repeat(450),
          },
        ],
      },
      updatedAt: 200,
    });

    expect(await store.getAiChapterCache(book.id, 0)).toBeNull();
    expect(await store.getAiChapterCache(book.id, 1)).not.toBeNull();
    expect((await store.getAiCorrections(book.id))?.descriptions['char-1']).toEqual({
      action: 'edit',
      text: 'Must stay protected.',
    });
  });

  it('enforces AI corrections string clamping, map/array caps, and per-book and global byte quotas', async () => {
    const idbFactory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-ai-corrections-quota-db', idbFactory, {
      maxAiCorrectionsBytesPerBook: 1200,
      maxTotalAiCorrectionsBytes: 1800,
    });

    const bookA = await store.saveBook({
      id: 'book-corr-a',
      title: 'Corrections A',
      authors: ['Bram Hollis'],
      fileName: 'corr-a.epub',
      data: new Uint8Array([1, 2]),
    });
    const bookB = await store.saveBook({
      id: 'book-corr-b',
      title: 'Corrections B',
      authors: ['Bram Hollis'],
      fileName: 'corr-b.epub',
      data: new Uint8Array([3, 4]),
    });

    // Oversized strings are clamped cleanly
    const savedA = await store.saveAiCorrections({
      bookId: bookA.id,
      descriptions: {
        'char-1': { action: 'edit', text: 'd'.repeat(AI_CORRECTIONS_LIMITS.maxDescriptionLength + 80) },
      },
      removedCharacterIds: ['rm-1', 'rm-1'],
      renamedCharacters: {
        'char-1': 'n'.repeat(AI_CORRECTIONS_LIMITS.maxCharacterNameLength + 40),
      },
      undoneMergeIds: ['um-1', 'um-1'],
      relations: {
        'char-1|char-2': {
          action: 'edit',
          label: 'l'.repeat(AI_CORRECTIONS_LIMITS.maxRelationLabelLength + 40),
        },
      },
      updatedAt: 100,
    });

    expect(savedA.descriptions['char-1']?.text?.length).toBe(AI_CORRECTIONS_LIMITS.maxDescriptionLength);
    expect(savedA.renamedCharacters['char-1']?.length).toBe(AI_CORRECTIONS_LIMITS.maxCharacterNameLength);
    expect(savedA.relations['char-1|char-2']?.label?.length).toBe(AI_CORRECTIONS_LIMITS.maxRelationLabelLength);
    expect(savedA.removedCharacterIds).toEqual(['rm-1']);
    expect(savedA.undoneMergeIds).toEqual(['um-1']);

    // Exceeding map size cap rejects with QUOTA_EXCEEDED and preserves existing corrections
    const tooManyDescriptions: Record<string, { action: 'remove' }> = {};
    for (let i = 0; i <= AI_CORRECTIONS_LIMITS.maxDescriptionsPerBook; i += 1) {
      tooManyDescriptions[`c-${i}`] = { action: 'remove' };
    }
    await expect(
      store.saveAiCorrections({
        bookId: bookA.id,
        descriptions: tooManyDescriptions,
        removedCharacterIds: [],
        renamedCharacters: {},
        undoneMergeIds: [],
        relations: {},
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    // Exceeding array length cap rejects with QUOTA_EXCEEDED
    const tooManyRemoved = Array.from(
      { length: AI_CORRECTIONS_LIMITS.maxRemovedCharactersPerBook + 1 },
      (_, i) => `rm-${i}`,
    );
    await expect(
      store.saveAiCorrections({
        bookId: bookA.id,
        descriptions: {},
        removedCharacterIds: tooManyRemoved,
        renamedCharacters: {},
        undoneMergeIds: [],
        relations: {},
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    // Exceeding per-book byte cap rejects with QUOTA_EXCEEDED
    await expect(
      store.saveAiCorrections({
        bookId: bookA.id,
        descriptions: {
          'c-1': { action: 'edit', text: 'a'.repeat(450) },
          'c-2': { action: 'edit', text: 'b'.repeat(450) },
          'c-3': { action: 'edit', text: 'c'.repeat(450) },
        },
        removedCharacterIds: [],
        renamedCharacters: {},
        undoneMergeIds: [],
        relations: {},
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    // Previous corrections for bookA are still intact after rejected writes
    const stillSavedA = await store.getAiCorrections(bookA.id);
    expect(stillSavedA).toEqual(savedA);

    // Exceeding global byte cap across books rejects bookB with QUOTA_EXCEEDED while preserving bookA
    await expect(
      store.saveAiCorrections({
        bookId: bookB.id,
        descriptions: {
          'c-1': { action: 'edit', text: 'p'.repeat(450) },
          'c-2': { action: 'edit', text: 'q'.repeat(450) },
        },
        removedCharacterIds: [],
        renamedCharacters: {},
        undoneMergeIds: [],
        relations: {},
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    expect(await store.getAiCorrections(bookB.id)).toBeNull();
    expect(await store.getAiCorrections(bookA.id)).toEqual(savedA);
  });

  it('isolates AI chapter cache entries by endpoint configTag across providers, models, local host/port, and custom base URLs with backward compatibility', async () => {
    const idbFactory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-ai-chapter-config-isolation-db', idbFactory);

    const book = await store.saveBook({
      id: 'book-config-iso',
      title: 'Endpoint Isolation',
      authors: ['Mira Solis'],
      fileName: 'iso.epub',
      data: new Uint8Array([1, 2, 3]),
    });

    const tags = [
      'anthropic:claude-3-5-haiku-latest',
      'openai:gpt-4o-mini',
      'local:localhost:11434:llama3.2',
      'local:127.0.0.1:11435:llama3.2',
      'custom:https://endpoint-a.example/v1:model-a',
      'custom:https://endpoint-b.example/v1:model-a',
    ] as const;

    // Backward-compatible legacy call without configTag
    expect(buildAiChapterCacheKey(book.id, 0)).toBe(`ai-chapter:${book.id}:0`);
    expect(buildAiChapterCacheKey(book.id, 0, tags[0])).toBe(`ai-chapter:${book.id}:0:${tags[0]}`);

    await store.saveAiChapterCache({
      bookId: book.id,
      sectionIndex: 0,
      requestKey: 'req-legacy',
      response: {
        provider: 'anthropic',
        model: 'claude-3-5-haiku-latest',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [
          { characterId: 'c1', mainName: 'Clara', descriptionSoFar: 'Legacy untagged entry.' },
        ],
      },
      updatedAt: 50,
    });

    for (let i = 0; i < tags.length; i += 1) {
      const tag = tags[i]!;
      await store.saveAiChapterCache({
        bookId: book.id,
        sectionIndex: 0,
        configTag: tag,
        requestKey: `req-${i}`,
        response: {
          provider: tag.startsWith('openai:')
            ? 'openai'
            : tag.startsWith('local:')
              ? 'local'
              : tag.startsWith('custom:')
                ? 'custom'
                : 'anthropic',
          model: `model-${i}`,
          source: 'ai',
          speakerSuggestions: [],
          characterSuggestions: [
            { characterId: 'c1', mainName: 'Clara', descriptionSoFar: `Entry for ${tag}.` },
          ],
        },
        updatedAt: 100 + i,
      });
    }

    // Legacy untagged entry is still intact and separate from tagged entries
    const legacyLoaded = await store.getAiChapterCache(book.id, 0);
    expect(legacyLoaded?.requestKey).toBe('req-legacy');
    expect(legacyLoaded?.response.characterSuggestions[0]?.descriptionSoFar).toBe('Legacy untagged entry.');

    // Every tagged endpoint retrieves its own isolated entry without overwriting others
    for (let i = 0; i < tags.length; i += 1) {
      const tag = tags[i]!;
      const loaded = await store.getAiChapterCache(book.id, 0, tag);
      expect(loaded?.configTag).toBe(tag);
      expect(loaded?.requestKey).toBe(`req-${i}`);
      expect(loaded?.response.characterSuggestions[0]?.descriptionSoFar).toBe(`Entry for ${tag}.`);
    }

    // Uncached endpoint tag returns null
    expect(await store.getAiChapterCache(book.id, 0, 'local:localhost:9999:other')).toBeNull();
  });

  it('enforces AI_SETTINGS_LIMITS on API keys, model names, customApiKeys, and customAcknowledgedOrigins', async () => {
    const factory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-ai-settings-limits', factory);

    const oversizedKey = 'k'.repeat(AI_SETTINGS_LIMITS.maxApiKeyLength + 1);
    const maxLenKey = 'k'.repeat(AI_SETTINGS_LIMITS.maxApiKeyLength);
    const oversizedModel = 'm'.repeat(AI_SETTINGS_LIMITS.maxModelLength + 1);
    const maxLenModel = 'm'.repeat(AI_SETTINGS_LIMITS.maxModelLength);

    // Oversized API key and model name are rejected (not silently truncated)
    const rejected = await store.saveAiSettings({
      provider: 'anthropic',
      enabled: true,
      apiKey: oversizedKey,
      model: oversizedModel,
      updatedAt: 100,
    });
    expect(rejected.apiKey).toBeNull();
    expect(rejected.enabled).toBe(false);
    expect(rejected.model).toBeUndefined();

    // Illustration settings also reject oversized API keys without truncating
    const rejectedIllus = await store.saveIllustrationSettings({
      provider: 'openai',
      enabled: true,
      apiKey: oversizedKey,
      updatedAt: 101,
    });
    expect(rejectedIllus.apiKey).toBeNull();
    expect(rejectedIllus.enabled).toBe(false);

    // Valid boundary-length key and model are preserved
    const valid = await store.saveAiSettings({
      provider: 'anthropic',
      enabled: true,
      apiKey: maxLenKey,
      model: maxLenModel,
      updatedAt: 102,
    });
    expect(valid.apiKey).toBe(maxLenKey);
    expect(valid.enabled).toBe(true);
    expect(valid.model).toBe(maxLenModel);

    // customApiKeys and customAcknowledgedOrigins are capped at their configured limits
    const manyCustomKeys: Record<string, string> = {};
    const manyOrigins: string[] = [];
    const overflowCount =
      Math.max(AI_SETTINGS_LIMITS.maxCustomApiKeys, AI_SETTINGS_LIMITS.maxCustomAcknowledgedOrigins) + 5;
    for (let i = 0; i < overflowCount; i += 1) {
      const origin = `https://provider-${i}.example`;
      manyCustomKeys[origin] = `secret-key-${i}`;
      manyOrigins.push(origin);
    }

    const capped = await store.saveAiSettings({
      provider: 'custom',
      enabled: true,
      customBaseUrl: 'https://provider-0.example/v1',
      customApiKeys: manyCustomKeys,
      customAcknowledgedOrigins: manyOrigins,
      updatedAt: 103,
    });
    expect(Object.keys(capped.customApiKeys ?? {})).toHaveLength(AI_SETTINGS_LIMITS.maxCustomApiKeys);
    expect(capped.customAcknowledgedOrigins ?? []).toHaveLength(
      AI_SETTINGS_LIMITS.maxCustomAcknowledgedOrigins,
    );

    // Adding a brand-new custom origin key via input.apiKey keeps customApiKeys within the cap
    const afterIncremental = await store.saveAiSettings({
      provider: 'custom',
      enabled: false,
      customBaseUrl: 'https://new-origin.example/v1',
      apiKey: 'fresh-origin-key',
      updatedAt: 104,
    });
    expect(Object.keys(afterIncremental.customApiKeys ?? {})).toHaveLength(
      AI_SETTINGS_LIMITS.maxCustomApiKeys,
    );
    expect(afterIncremental.customApiKeys?.['https://new-origin.example']).toBe('fresh-origin-key');
  });

  it('saveBook rejects empty or oversized caller-supplied book IDs', async () => {
    const factory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-book-id-bounds', factory);

    const oversizedId = 'b'.repeat(MAX_STORAGE_ID_LENGTH + 1);
    await expect(
      store.saveBook({
        id: oversizedId,
        title: 'Oversized ID Book',
        authors: ['Author'],
        fileName: 'oversized.epub',
        data: new Uint8Array([1, 2, 3]),
      }),
    ).rejects.toMatchObject({
      name: 'LibraryStorageError',
      code: 'STORAGE_ERROR',
    });

    await expect(
      store.saveBook({
        id: '   ',
        title: 'Empty ID Book',
        authors: ['Author'],
        fileName: 'empty.epub',
        data: new Uint8Array([4, 5, 6]),
      }),
    ).rejects.toMatchObject({
      name: 'LibraryStorageError',
      code: 'STORAGE_ERROR',
    });

    const maxId = 'b'.repeat(MAX_STORAGE_ID_LENGTH);
    const saved = await store.saveBook({
      id: maxId,
      title: 'Max ID Book',
      authors: ['Author'],
      fileName: 'max.epub',
      data: new Uint8Array([7, 8, 9]),
    });
    expect(saved.id).toBe(maxId);
  });

  it('saveAiCorrections rejects __proto__, counts prototype keys toward quotas, and survives structuredClone', async () => {
    const factory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-ai-corrections-proto', factory);
    const book = await store.saveBook({
      title: 'Prototype Safety Book',
      authors: ['Author'],
      fileName: 'proto.epub',
      data: new Uint8Array([10, 20, 30]),
    });

    // Build inputs with own enumerable __proto__ and Object.prototype-named keys
    const descriptionsWithProto: Record<string, { action: 'edit'; text: string }> = {};
    Object.defineProperty(descriptionsWithProto, '__proto__', {
      value: { action: 'edit', text: 'Polluted' },
      enumerable: true,
    });
    descriptionsWithProto['toString'] = { action: 'edit', text: 'Valid character named toString' };

    const renamedWithProto: Record<string, string> = {};
    Object.defineProperty(renamedWithProto, '__proto__', {
      value: 'PollutedName',
      enumerable: true,
    });
    renamedWithProto['constructor'] = 'Builder';

    const relationsWithProto: Record<string, { action: 'edit'; label: string }> = {};
    Object.defineProperty(relationsWithProto, '__proto__', {
      value: { action: 'edit', label: 'polluted' },
      enumerable: true,
    });
    relationsWithProto['valueOf'] = { action: 'edit', label: 'ally' };

    const saved = await store.saveAiCorrections({
      bookId: book.id,
      descriptions: descriptionsWithProto,
      removedCharacterIds: [],
      renamedCharacters: renamedWithProto,
      undoneMergeIds: [],
      relations: relationsWithProto,
      updatedAt: 500,
    });

    // __proto__ must be rejected and Object.prototype must remain clean
    expect(Object.prototype.hasOwnProperty.call(saved.descriptions, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(saved.renamedCharacters, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(saved.relations, '__proto__')).toBe(false);
    expect(Object.getPrototypeOf(saved.descriptions)).toBeNull();
    expect(Object.getPrototypeOf(saved.renamedCharacters)).toBeNull();
    expect(Object.getPrototypeOf(saved.relations)).toBeNull();
    expect(({} as Record<string, unknown>).text).toBeUndefined();

    // Structured clone (as performed by IndexedDB) succeeds cleanly
    const cloned = structuredClone(saved);
    expect(cloned.descriptions['toString']).toEqual({
      action: 'edit',
      text: 'Valid character named toString',
    });
    expect(cloned.renamedCharacters['constructor']).toBe('Builder');
    expect(cloned.relations['valueOf']).toEqual({ action: 'edit', label: 'ally' });

    // Prototype-named keys must count toward per-book quotas (cannot bypass maxDescriptionsPerBook)
    const overflowDescriptions: Record<string, { action: 'remove' }> = {};
    for (let i = 0; i < AI_CORRECTIONS_LIMITS.maxDescriptionsPerBook; i += 1) {
      overflowDescriptions[`char-${i}`] = { action: 'remove' };
    }
    overflowDescriptions['toString'] = { action: 'remove' };

    await expect(
      store.saveAiCorrections({
        bookId: book.id,
        descriptions: overflowDescriptions,
        removedCharacterIds: [],
        renamedCharacters: {},
        undoneMergeIds: [],
        relations: {},
        updatedAt: 501,
      }),
    ).rejects.toMatchObject({
      name: 'LibraryStorageError',
      code: 'QUOTA_EXCEEDED',
    });
  });

  it('round-trips timeline AI provenance fields and safely ignores invalid values in cached entries', async () => {
    const idbFactory = createMockIdbFactory();
    const store = createIndexedDbLibraryStore('katha-timeline-provenance', idbFactory);
    const book = await store.saveBook({
      title: 'Harbor Chronicle',
      authors: ['A. Writer'],
      fileName: 'harbor.epub',
      data: new Uint8Array([10, 20, 30]),
    });

    const passage = { sectionIndex: 0, characterOffset: 12, sectionTitle: 'Chapter 1' };
    const saved = await store.saveStoryAnalysis({
      bookId: book.id,
      sectionIndex: 0,
      characterOffset: 200,
      textLength: 200,
      characters: [],
      timeline: {
        chapters: [
          {
            sectionIndex: 0,
            sectionTitle: 'Chapter 1',
            firstAppearances: [
              { characterId: 'c1', name: 'Clara Vance', passage, source: 'ai' },
              { characterId: 'c2', name: 'Julian Novak', passage, aiMerged: true },
              // Legacy/invalid provenance values must be sanitized cleanly
              {
                characterId: 'c3',
                name: 'Elena Reyes',
                passage,
                source: 'unknown' as unknown as 'ai',
                aiMerged: 'yes' as unknown as boolean,
              },
            ],
            mainSpeakers: [
              {
                characterId: 'c1',
                name: 'Clara Vance',
                quoteCount: 2,
                passage,
                source: 'ai',
                hasAiAttribution: true,
              },
              {
                characterId: 'c2',
                name: 'Julian Novak',
                quoteCount: 1,
                passage,
                aiMerged: true,
              },
              {
                characterId: 'c3',
                name: 'Elena Reyes',
                quoteCount: 1,
                passage,
                source: 'invalid' as unknown as 'rules',
                hasAiAttribution: false,
              },
            ],
            events: [
              {
                text: 'Clara Vance arrived at the harbor gate before dawn.',
                passage,
              },
            ],
          },
        ],
      },
      updatedAt: 900,
    });

    const loaded = await store.getStoryAnalysis(book.id, 0, 200);
    expect(loaded).toEqual(saved);

    const ch = loaded!.timeline!.chapters[0]!;
    expect(ch.firstAppearances[0]).toEqual({
      characterId: 'c1',
      name: 'Clara Vance',
      passage,
      source: 'ai',
    });
    expect(ch.firstAppearances[1]).toEqual({
      characterId: 'c2',
      name: 'Julian Novak',
      passage,
      aiMerged: true,
    });
    expect(ch.firstAppearances[2]).toEqual({
      characterId: 'c3',
      name: 'Elena Reyes',
      passage,
    });

    expect(ch.mainSpeakers[0]).toEqual({
      characterId: 'c1',
      name: 'Clara Vance',
      quoteCount: 2,
      passage,
      source: 'ai',
      hasAiAttribution: true,
    });
    expect(ch.mainSpeakers[1]).toEqual({
      characterId: 'c2',
      name: 'Julian Novak',
      quoteCount: 1,
      passage,
      aiMerged: true,
    });
    expect(ch.mainSpeakers[2]).toEqual({
      characterId: 'c3',
      name: 'Elena Reyes',
      quoteCount: 1,
      passage,
    });
  });
});
