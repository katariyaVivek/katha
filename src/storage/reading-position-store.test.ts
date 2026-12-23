import { describe, expect, it } from 'vitest';
import type { ActiveSessionState, LibraryStore, StoredReadingPosition } from './library-db';
import {
  createReadingPositionStore,
  READING_POSITION_JOURNAL_KEY,
  readPositionJournal,
  type JournalStorageLike,
} from './reading-position-store';

function createMemoryStorage(): JournalStorageLike & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

function createFakeLibraryStore(): LibraryStore & {
  readonly positions: Map<string, StoredReadingPosition>;
  session: ActiveSessionState | null;
} {
  const positions = new Map<string, StoredReadingPosition>();
  const fake = {
    positions,
    session: null as ActiveSessionState | null,
    async listBooks() {
      return [];
    },
    async saveBook() {
      throw new Error('not used');
    },
    async getBook() {
      return null;
    },
    async touchBook() {},
    async deleteBook(id: string) {
      positions.delete(id);
      if (fake.session?.activeBookId === id) {
        fake.session = { key: 'active', activeBookId: null, updatedAt: Date.now() };
      }
    },
    async getReadingPosition(bookId: string) {
      return positions.get(bookId) ?? null;
    },
    async saveReadingPosition(position: StoredReadingPosition) {
      positions.set(position.bookId, position);
    },
    async deleteReadingPosition(bookId: string) {
      positions.delete(bookId);
    },
    async getActiveSession() {
      return fake.session;
    },
    async setActiveSession(activeBookId: string | null, updatedAt = Date.now()) {
      fake.session = { key: 'active', activeBookId, updatedAt };
    },
  };
  return fake;
}

describe('dual-layer ReadingPositionStore', () => {
  it('writes synchronously to localStorage journal before IndexedDB resolves', async () => {
    const idb = createFakeLibraryStore();
    const storage = createMemoryStorage();
    const store = createReadingPositionStore(idb, storage);

    const savePromise = store.savePosition(
      'book-1',
      { sectionIndex: 1, characterOffset: 88, cfi: 'epubcfi(/6/6!/4/2/4/1:14)' },
      5000,
    );

    // Synchronously visible in localStorage before awaiting savePromise
    const journalBeforeAwait = readPositionJournal(storage);
    expect(journalBeforeAwait.activeBookId).toBe('book-1');
    expect(journalBeforeAwait.activeBookUpdatedAt).toBe(5000);
    expect(journalBeforeAwait.positions['book-1']).toEqual({
      bookId: 'book-1',
      sectionIndex: 1,
      characterOffset: 88,
      cfi: 'epubcfi(/6/6!/4/2/4/1:14)',
      updatedAt: 5000,
    });

    await savePromise;
    expect(idb.positions.get('book-1')).toEqual(journalBeforeAwait.positions['book-1']);
    expect(idb.session?.activeBookId).toBe('book-1');
  });

  it('reconciles on startup so newer localStorage crash journal wins and mirrors back to IndexedDB', async () => {
    const idb = createFakeLibraryStore();
    const storage = createMemoryStorage();

    // Older state committed to IndexedDB
    await idb.saveReadingPosition({
      bookId: 'book-1',
      sectionIndex: 0,
      characterOffset: 10,
      cfi: 'epubcfi(/6/4!/4/2/2/1:0)',
      updatedAt: 1000,
    });
    await idb.setActiveSession('book-1', 1000);

    // Newer crash-journal entry written synchronously right before crash
    storage.setItem(
      READING_POSITION_JOURNAL_KEY,
      JSON.stringify({
        version: 1,
        activeBookId: 'book-1',
        activeBookUpdatedAt: 2500,
        positions: {
          'book-1': {
            bookId: 'book-1',
            sectionIndex: 0,
            characterOffset: 145,
            cfi: 'epubcfi(/6/4!/4/2/6/1:0)',
            updatedAt: 2500,
          },
        },
      }),
    );

    const store = createReadingPositionStore(idb, storage);
    const startup = await store.reconcileOnStartup();

    expect(startup.activeBookId).toBe('book-1');
    expect(startup.positions.get('book-1')).toEqual({
      bookId: 'book-1',
      sectionIndex: 0,
      characterOffset: 145,
      cfi: 'epubcfi(/6/4!/4/2/6/1:0)',
      updatedAt: 2500,
    });

    // Newer journal entry was mirrored back into IndexedDB
    expect(idb.positions.get('book-1')?.cfi).toBe('epubcfi(/6/4!/4/2/6/1:0)');
    expect(idb.positions.get('book-1')?.updatedAt).toBe(2500);
    expect(idb.session?.updatedAt).toBe(2500);
  });

  it('reconciles so newer IndexedDB state wins when localStorage is stale or empty', async () => {
    const idb = createFakeLibraryStore();
    const storage = createMemoryStorage();

    await idb.saveReadingPosition({
      bookId: 'book-2',
      sectionIndex: 2,
      characterOffset: 200,
      cfi: 'epubcfi(/6/8!/4/2/8/1:0)',
      updatedAt: 4000,
    });
    await idb.setActiveSession('book-2', 4000);

    const store = createReadingPositionStore(idb, storage);
    const startup = await store.reconcileOnStartup();

    expect(startup.activeBookId).toBe('book-2');
    expect(startup.positions.get('book-2')?.cfi).toBe('epubcfi(/6/8!/4/2/8/1:0)');
    // Mirrored into localStorage
    const journal = readPositionJournal(storage);
    expect(journal.activeBookId).toBe('book-2');
    expect(journal.positions['book-2']?.cfi).toBe('epubcfi(/6/8!/4/2/8/1:0)');
  });

  it('clears activeBookId on return to library without losing per-book positions and removes positions on delete', async () => {
    const idb = createFakeLibraryStore();
    const storage = createMemoryStorage();
    const store = createReadingPositionStore(idb, storage);

    await store.savePosition(
      'book-a',
      { sectionIndex: 0, characterOffset: 50, cfi: 'epubcfi(/6/4!/4/2/4/1:0)' },
      1000,
    );
    await store.setActiveBook(null, 2000);

    const startup = await store.reconcileOnStartup();
    expect(startup.activeBookId).toBeNull();
    expect(await store.getPosition('book-a')).toEqual({
      bookId: 'book-a',
      sectionIndex: 0,
      characterOffset: 50,
      cfi: 'epubcfi(/6/4!/4/2/4/1:0)',
      updatedAt: 1000,
    });

    await store.removeBookPosition('book-a');
    expect(await store.getPosition('book-a')).toBeNull();
    expect(readPositionJournal(storage).positions['book-a']).toBeUndefined();
    expect(idb.positions.has('book-a')).toBe(false);
  });

  it('handles localStorage unavailability and QuotaExceededError gracefully without throwing', async () => {
    const idb = createFakeLibraryStore();
    const throwingStorage: JournalStorageLike = {
      getItem() {
        throw new DOMException('Blocked', 'SecurityError');
      },
      setItem() {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };

    const store = createReadingPositionStore(idb, throwingStorage);
    await expect(
      store.savePosition('book-q', { sectionIndex: 1, characterOffset: 30, cfi: 'epubcfi(/6/6!/4/2/2/1:0)' }, 3000),
    ).resolves.toBeUndefined();

    // Still persisted to IndexedDB
    expect(await store.getPosition('book-q')).toEqual({
      bookId: 'book-q',
      sectionIndex: 1,
      characterOffset: 30,
      cfi: 'epubcfi(/6/6!/4/2/2/1:0)',
      updatedAt: 3000,
    });
  });
});
