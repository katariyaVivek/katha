import { describe, expect, it } from 'vitest';
import {
  createIndexedDbLibraryStore,
  HIGHLIGHT_LIMITS,
  LibraryStorageError,
  MAX_CFI_LENGTH,
} from './library-db';

interface MockStoreState {
  keyPath: string;
  records: Map<string, unknown>;
  indexes: Map<string, string>;
}

interface MockDbState {
  version: number;
  stores: Map<string, MockStoreState>;
}

function createMockIdbFactoryV3(seed?: {
  name: string;
  books: Array<Record<string, unknown>>;
  blobs: Array<Record<string, unknown>>;
  positions?: Array<Record<string, unknown>>;
  session?: Array<Record<string, unknown>>;
  bookmarks?: Array<Record<string, unknown>>;
}): IDBFactory {
  const databases = new Map<string, MockDbState>();

  if (seed) {
    const toMap = (items: Array<Record<string, unknown>> | undefined, key: string): Map<string, unknown> => {
      const m = new Map<string, unknown>();
      for (const item of items ?? []) {
        m.set(String(item[key]), item);
      }
      return m;
    };
    databases.set(seed.name, {
      version: 3,
      stores: new Map([
        ['books', { keyPath: 'id', records: toMap(seed.books, 'id'), indexes: new Map() }],
        ['blobs', { keyPath: 'id', records: toMap(seed.blobs, 'id'), indexes: new Map() }],
        ['positions', { keyPath: 'bookId', records: toMap(seed.positions, 'bookId'), indexes: new Map() }],
        ['session', { keyPath: 'key', records: toMap(seed.session, 'key'), indexes: new Map() }],
        [
          'bookmarks',
          { keyPath: 'id', records: toMap(seed.bookmarks, 'id'), indexes: new Map([['by_bookId', 'bookId']]) },
        ],
      ]),
    });
  }

  return {
    open(name: string, version?: number): IDBOpenDBRequest {
      const request: Record<string, unknown> = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        transaction: null,
      };

      const targetVersion = version ?? 1;
      let state = databases.get(name);
      const needsUpgrade = !state || targetVersion > state.version;
      if (!state) {
        state = { version: 0, stores: new Map() };
        databases.set(name, state);
      }

      const makeStoreFacade = (storeState: MockStoreState): IDBObjectStore => {
        const makeRequest = <T>(fn: () => T): IDBRequest<T> => {
          const req: Record<string, unknown> = { result: undefined, error: null, onsuccess: null, onerror: null };
          queueMicrotask(() => {
            try {
              req.result = fn();
              (req.onsuccess as (() => void) | null)?.();
            } catch (err) {
              req.error = err;
              (req.onerror as (() => void) | null)?.();
            }
          });
          return req as unknown as IDBRequest<T>;
        };
        return {
          indexNames: {
            contains: (idxName: string) => storeState.indexes.has(idxName),
          },
          createIndex: (idxName: string, keyPath: string | string[]) => {
            storeState.indexes.set(idxName, typeof keyPath === 'string' ? keyPath : keyPath[0] ?? '');
            return {} as IDBIndex;
          },
          get: (key: string) => makeRequest(() => storeState.records.get(key)),
          getAll: () => makeRequest(() => Array.from(storeState.records.values())),
          put: (value: Record<string, unknown>) =>
            makeRequest(() => {
              const key = String(value[storeState.keyPath]);
              storeState.records.set(key, value);
              return key;
            }),
          delete: (key: string) =>
            makeRequest(() => {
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
                  if (query === undefined) return values;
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
      };

      const db = {
        get version() {
          return state!.version;
        },
        objectStoreNames: {
          contains: (storeName: string) => state!.stores.has(storeName),
        },
        createObjectStore: (storeName: string, opts?: IDBObjectStoreParameters) => {
          const keyPath = typeof opts?.keyPath === 'string' ? opts.keyPath : 'id';
          const storeState: MockStoreState = { keyPath, records: new Map(), indexes: new Map() };
          state!.stores.set(storeName, storeState);
          return makeStoreFacade(storeState);
        },
        transaction: (storeNames: string | string[]) => {
          const scope = new Set(Array.isArray(storeNames) ? storeNames : [storeNames]);
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore: (storeName: string) => {
              if (!scope.has(storeName)) {
                throw new DOMException(`Store ${storeName} not in transaction scope`, 'NotFoundError');
              }
              const storeState = state!.stores.get(storeName);
              if (!storeState) {
                throw new DOMException(`Missing store ${storeName}`, 'NotFoundError');
              }
              return makeStoreFacade(storeState);
            },
          };
          queueMicrotask(() => {
            queueMicrotask(() => {
              (tx.oncomplete as (() => void) | null)?.();
            });
          });
          return tx as unknown as IDBTransaction;
        },
        close: () => {},
        onversionchange: null,
      } as unknown as IDBDatabase;

      queueMicrotask(() => {
        request.result = db;
        if (needsUpgrade) {
          state!.version = targetVersion;
          request.transaction = {
            objectStore: (storeName: string) => {
              const storeState = state!.stores.get(storeName);
              if (!storeState) {
                throw new DOMException(`Missing store ${storeName}`, 'NotFoundError');
              }
              return makeStoreFacade(storeState);
            },
          };
          (request.onupgradeneeded as (() => void) | null)?.();
        }
        (request.onsuccess as (() => void) | null)?.();
      });

      return request as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

describe('IndexedDB v4 highlights storage and migration', () => {
  it('upgrades a v3 database to v4 with the highlights store and by_bookId index while preserving books, positions, session, and bookmarks', async () => {
    const legacyBook = {
      id: 'v3-book-1',
      title: 'Legacy V3 Book',
      authors: ['Ada'],
      byteSize: 4,
      fileName: 'legacy-v3.epub',
      addedAt: 100,
      lastOpenedAt: 200,
    };
    const legacyBookmark = {
      id: 'v3-bm-1',
      bookId: 'v3-book-1',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      sectionIndex: 1,
      characterOffset: 10,
      sectionTitle: 'Chapter 2',
      snippet: 'Existing bookmark',
      createdAt: 350,
    };
    const factory = createMockIdbFactoryV3({
      name: 'katha-v3-upgrade-db',
      books: [legacyBook],
      blobs: [{ id: 'v3-book-1', data: new Uint8Array([1, 2, 3, 4]).buffer }],
      positions: [{ bookId: 'v3-book-1', sectionIndex: 1, characterOffset: 42, updatedAt: 300 }],
      session: [{ key: 'active', activeBookId: 'v3-book-1', updatedAt: 300 }],
      bookmarks: [legacyBookmark],
    });

    const store = createIndexedDbLibraryStore('katha-v3-upgrade-db', factory);
    expect((await store.listBooks()).map((b) => b.id)).toEqual(['v3-book-1']);
    expect((await store.getReadingPosition('v3-book-1'))?.characterOffset).toBe(42);
    expect((await store.getActiveSession())?.activeBookId).toBe('v3-book-1');
    expect((await store.listBookmarks('v3-book-1')).map((b) => b.id)).toEqual(['v3-bm-1']);
    expect(await store.listHighlights('v3-book-1')).toEqual([]);

    const saved = await store.saveHighlight({
      bookId: 'v3-book-1',
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:16)',
      sectionIndex: 1,
      characterOffset: 0,
      sectionTitle: 'Chapter 2',
      text: 'Call me Ishmael.',
      note: 'Opening line',
      createdAt: 500,
      updatedAt: 500,
    });
    expect(saved.bookId).toBe('v3-book-1');
    expect(saved.note).toBe('Opening line');
    expect(await store.listHighlights('v3-book-1')).toEqual([saved]);
  });

  it('supports highlight CRUD, note updates, strict CFI/text validation, reading-order sorting, and atomic cascade delete', async () => {
    const store = createIndexedDbLibraryStore('katha-highlights-db', createMockIdbFactoryV3());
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

    // Rejects empty CFI, oversized CFI, and blank text
    await expect(
      store.saveHighlight({
        bookId: bookA.id,
        cfi: '   ',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Chapter 1',
        text: 'Passage',
      }),
    ).rejects.toThrow(LibraryStorageError);

    await expect(
      store.saveHighlight({
        bookId: bookA.id,
        cfi: `epubcfi(/6/2!/${'a'.repeat(MAX_CFI_LENGTH)})`,
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Chapter 1',
        text: 'Passage',
      }),
    ).rejects.toThrow(LibraryStorageError);

    await expect(
      store.saveHighlight({
        bookId: bookA.id,
        cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:10)',
        sectionIndex: 0,
        characterOffset: 0,
        sectionTitle: 'Chapter 1',
        text: '   \n\t  ',
      }),
    ).rejects.toThrow(LibraryStorageError);

    const hlLate = await store.saveHighlight({
      bookId: bookA.id,
      cfi: 'epubcfi(/6/6!/4/2,/1:0,/1:20)',
      sectionIndex: 2,
      characterOffset: 10,
      sectionTitle: 'Chapter 3',
      text: 'Third chapter   quote\nwith spacing',
      note: '  My note\r\nsecond line  ',
      createdAt: 100,
      updatedAt: 100,
    });
    const hlEarly = await store.saveHighlight({
      bookId: bookA.id,
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:15)',
      sectionIndex: 0,
      characterOffset: 5,
      sectionTitle: ' ',
      text: 'x'.repeat(HIGHLIGHT_LIMITS.maxTextLength + 50),
      createdAt: 200,
    });
    const hlOtherBook = await store.saveHighlight({
      bookId: bookB.id,
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:12)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Book B Ch 1',
      text: 'Other book quote',
      createdAt: 300,
    });

    expect(hlLate.text).toBe('Third chapter quote with spacing');
    expect(hlLate.note).toBe('My note\nsecond line');
    expect(hlEarly.sectionTitle).toBe('Section 1');
    expect(hlEarly.text.length).toBe(HIGHLIGHT_LIMITS.maxTextLength);
    expect(hlEarly.note).toBe('');

    // Ordered by reading location (sectionIndex, characterOffset)
    const listA = await store.listHighlights(bookA.id);
    expect(listA.map((h) => h.id)).toEqual([hlEarly.id, hlLate.id]);

    // Update note in place by saving with same id
    const updatedLate = await store.saveHighlight({
      ...hlLate,
      note: 'Updated note text',
      updatedAt: 400,
    });
    expect(updatedLate.id).toBe(hlLate.id);
    expect(updatedLate.note).toBe('Updated note text');
    expect(updatedLate.updatedAt).toBe(400);

    // Delete single highlight
    await store.deleteHighlight(hlEarly.id);
    expect((await store.listHighlights(bookA.id)).map((h) => h.id)).toEqual([hlLate.id]);

    // Deleting bookA atomically removes its remaining highlights without touching bookB's highlights
    await store.deleteBook(bookA.id);
    expect(await store.listHighlights(bookA.id)).toEqual([]);
    expect((await store.listHighlights(bookB.id)).map((h) => h.id)).toEqual([hlOtherBook.id]);
  });
});
