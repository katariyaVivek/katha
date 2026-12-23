import { describe, expect, it } from 'vitest';
import { createIndexedDbLibraryStore, LibraryStorageError } from './library-db';

interface MockDbState {
  stores: Map<string, Map<string, unknown>>;
}

function createMockIdbFactory(options?: { failPutWithQuota?: boolean }): IDBFactory {
  const databases = new Map<string, MockDbState>();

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
    open(name: string): IDBOpenDBRequest {
      let state = databases.get(name);
      const isNew = !state;
      if (!state) {
        state = { stores: new Map() };
        databases.set(name, state);
      }

      const db = {
        objectStoreNames: {
          contains: (storeName: string) => state.stores.has(storeName),
        },
        createObjectStore: (storeName: string) => {
          state.stores.set(storeName, new Map());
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
              const map = state.stores.get(storeName);
              if (!map) {
                throw new Error(`Missing store ${storeName}`);
              }
              return {
                getAll: () => makeRequest(() => Array.from(map.values())),
                get: (key: string) => makeRequest(() => map.get(key)),
                put: (value: { id: string }) => {
                  if (options?.failPutWithQuota) {
                    txError = new DOMException('Quota exceeded', 'QuotaExceededError');
                  } else {
                    map.set(value.id, value);
                  }
                  return {} as IDBRequest;
                },
                delete: (key: string) => {
                  map.delete(key);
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
        if (isNew) {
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

    await store.deleteBook('book-a');
    expect(await store.listBooks()).toEqual([]);
    expect(await store.getBook('book-a')).toBeNull();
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
