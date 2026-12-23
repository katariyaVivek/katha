/**
 * Browser-only IndexedDB library storage for Katha.
 *
 * Persists book metadata and raw EPUB bytes locally in the reader's browser
 * across reloads and restarts with zero server dependency.
 */

export interface StoredBookMetadata {
  readonly id: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly language?: string;
  readonly byteSize: number;
  readonly fileName: string;
  readonly addedAt: number;
  readonly lastOpenedAt: number;
}

export interface SaveBookInput {
  readonly id?: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly language?: string;
  readonly fileName: string;
  readonly data: ArrayBuffer | Uint8Array;
}

export interface StoredBookRecord {
  readonly metadata: StoredBookMetadata;
  readonly data: ArrayBuffer;
}

export class LibraryStorageError extends Error {
  readonly code: 'UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'STORAGE_ERROR';

  constructor(code: 'UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'STORAGE_ERROR', message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'LibraryStorageError';
    this.code = code;
  }
}

const DEFAULT_DB_NAME = 'katha-library';
const DB_VERSION = 1;
const STORE_BOOKS = 'books';
const STORE_BLOBS = 'blobs';

function classifyStorageError(err: unknown, fallbackMessage: string): LibraryStorageError {
  if (err instanceof LibraryStorageError) {
    return err;
  }
  const name = err instanceof Error ? err.name : '';
  if (name === 'QuotaExceededError') {
    return new LibraryStorageError(
      'QUOTA_EXCEEDED',
      'Not enough browser storage space to save this book. Try removing an existing book first.',
      err,
    );
  }
  return new LibraryStorageError('STORAGE_ERROR', fallbackMessage, err);
}

function toArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data.slice(0);
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

function createBookId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `book-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export interface LibraryStore {
  listBooks(): Promise<StoredBookMetadata[]>;
  saveBook(input: SaveBookInput): Promise<StoredBookMetadata>;
  getBook(id: string): Promise<StoredBookRecord | null>;
  touchBook(id: string): Promise<void>;
  deleteBook(id: string): Promise<void>;
}

/**
 * Opens or creates the browser-only IndexedDB library database.
 */
export function createIndexedDbLibraryStore(
  dbName = DEFAULT_DB_NAME,
  idbFactory: IDBFactory | undefined = globalThis.indexedDB,
): LibraryStore {
  let dbPromise: Promise<IDBDatabase> | null = null;

  const openDb = (): Promise<IDBDatabase> => {
    if (!idbFactory) {
      return Promise.reject(
        new LibraryStorageError(
          'UNAVAILABLE',
          'Browser storage (IndexedDB) is unavailable in this environment.',
        ),
      );
    }

    if (dbPromise) {
      return dbPromise;
    }

    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = idbFactory.open(dbName, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_BOOKS)) {
          db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS, { keyPath: 'id' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(classifyStorageError(request.error, 'Could not open the local book library.'));
      };
    });

    return dbPromise;
  };

  return {
    async listBooks(): Promise<StoredBookMetadata[]> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_BOOKS, 'readonly');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_BOOKS);
        const books = await requestToPromise<StoredBookMetadata[]>(store.getAll());
        await done;
        return [...books].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt || b.addedAt - a.addedAt);
      } catch (err) {
        throw classifyStorageError(err, 'Could not read saved books from browser storage.');
      }
    },

    async saveBook(input: SaveBookInput): Promise<StoredBookMetadata> {
      try {
        const db = await openDb();
        const now = Date.now();
        const buffer = toArrayBuffer(input.data);
        const metadata: StoredBookMetadata = {
          id: input.id ?? createBookId(),
          title: input.title,
          authors: [...input.authors],
          ...(input.language !== undefined ? { language: input.language } : {}),
          byteSize: buffer.byteLength,
          fileName: input.fileName,
          addedAt: now,
          lastOpenedAt: now,
        };

        const tx = db.transaction([STORE_BOOKS, STORE_BLOBS], 'readwrite');
        const done = transactionComplete(tx);
        tx.objectStore(STORE_BOOKS).put(metadata);
        tx.objectStore(STORE_BLOBS).put({ id: metadata.id, data: buffer });
        await done;
        return metadata;
      } catch (err) {
        throw classifyStorageError(err, 'Could not save the book to browser storage.');
      }
    },

    async getBook(id: string): Promise<StoredBookRecord | null> {
      try {
        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_BLOBS], 'readonly');
        const done = transactionComplete(tx);
        const metadataReq = tx.objectStore(STORE_BOOKS).get(id) as IDBRequest<StoredBookMetadata | undefined>;
        const blobReq = tx.objectStore(STORE_BLOBS).get(id) as IDBRequest<{ id: string; data: ArrayBuffer } | undefined>;
        const [metadata, blobRecord] = await Promise.all([
          requestToPromise(metadataReq),
          requestToPromise(blobReq),
        ]);
        await done;

        if (!metadata || !blobRecord?.data) {
          return null;
        }
        return { metadata, data: blobRecord.data };
      } catch (err) {
        throw classifyStorageError(err, 'Could not load the saved book from browser storage.');
      }
    },

    async touchBook(id: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_BOOKS, 'readwrite');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_BOOKS);
        const existing = await requestToPromise<StoredBookMetadata | undefined>(
          store.get(id) as IDBRequest<StoredBookMetadata | undefined>,
        );
        if (existing) {
          store.put({ ...existing, lastOpenedAt: Date.now() });
        }
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not update the book timestamp in browser storage.');
      }
    },

    async deleteBook(id: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_BLOBS], 'readwrite');
        const done = transactionComplete(tx);
        tx.objectStore(STORE_BOOKS).delete(id);
        tx.objectStore(STORE_BLOBS).delete(id);
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove the book from browser storage.');
      }
    },
  };
}
