import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LIBRARY_STORAGE_LIMITS,
  MAX_CFI_LENGTH,
  type ActiveSessionState,
  type LibraryStore,
  type StoredBookMetadata,
  type StoredReadingPosition,
} from './library-db';
import {
  getMediaOverlayStorageKey,
  MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH,
  saveMediaOverlayFragment,
} from './media-overlay-store';
import { loadReadingPreferences, saveReadingPreferences } from './reading-preferences';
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
    get length() {
      return data.size;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

function createQuotaMemoryStorage(
  maxTotalChars: number,
): JournalStorageLike & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      let total = key.length + value.length;
      for (const [k, v] of data.entries()) {
        if (k !== key) {
          total += k.length + v.length;
        }
      }
      if (total > maxTotalChars) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      data.set(key, value);
    },
  };
}

function createStoredBook(id: string): StoredBookMetadata {
  return {
    id,
    title: `Book ${id}`,
    authors: ['Author'],
    byteSize: 128,
    fileName: `${id}.epub`,
    addedAt: 100,
    lastOpenedAt: 200,
  };
}

function createFakeLibraryStore(initialBooks: StoredBookMetadata[] = []): LibraryStore & {
  readonly books: StoredBookMetadata[];
  readonly positions: Map<string, StoredReadingPosition>;
  session: ActiveSessionState | null;
} {
  const books = [...initialBooks];
  const positions = new Map<string, StoredReadingPosition>();
  const fake = {
    books,
    positions,
    session: null as ActiveSessionState | null,
    async listBooks() {
      return [...books];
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
    async listBookmarks() {
      return [];
    },
    async saveBookmark() {
      throw new Error('not used');
    },
    async deleteBookmark() {},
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
    const idb = createFakeLibraryStore([createStoredBook('book-1')]);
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
    const idb = createFakeLibraryStore([createStoredBook('book-2')]);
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
    const idb = createFakeLibraryStore([createStoredBook('book-a')]);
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

  it('drops hostile 5.24 MB CFI so unrelated books and reading preferences stay writable in 5 MiB localStorage', async () => {
    const FIVE_MIB = 5 * 1024 * 1024;
    const idb = createFakeLibraryStore();
    const quotaStorage = createQuotaMemoryStorage(FIVE_MIB);
    const store = createReadingPositionStore(idb, quotaStorage);

    const hostileCfi = `epubcfi(/6/4!/4/2[${'x'.repeat(5_242_880)}]/1:0)`;
    await store.savePosition(
      'hostile-book',
      { sectionIndex: 3, characterOffset: 240, cfi: hostileCfi },
      1000,
    );

    // Hostile book position is saved with sectionIndex & characterOffset, without oversized CFI
    const journalAfterHostile = readPositionJournal(quotaStorage);
    expect(journalAfterHostile.positions['hostile-book']).toEqual({
      bookId: 'hostile-book',
      sectionIndex: 3,
      characterOffset: 240,
      updatedAt: 1000,
    });
    expect(idb.positions.get('hostile-book')).toEqual({
      bookId: 'hostile-book',
      sectionIndex: 3,
      characterOffset: 240,
      updatedAt: 1000,
    });

    // Unrelated book save succeeds in the same 5 MiB localStorage
    await store.savePosition(
      'normal-book',
      { sectionIndex: 1, characterOffset: 42, cfi: 'epubcfi(/6/4!/4/2/4/1:0)' },
      2000,
    );
    const journalAfterNormal = readPositionJournal(quotaStorage);
    expect(journalAfterNormal.positions['normal-book']?.cfi).toBe('epubcfi(/6/4!/4/2/4/1:0)');

    // Reading preferences remain writable in the same 5 MiB localStorage
    saveReadingPreferences({ layout: 'paginated', theme: 'sepia' }, quotaStorage);
    const prefs = loadReadingPreferences(quotaStorage);
    expect(prefs.layout).toBe('paginated');
    expect(prefs.theme).toBe('sepia');
  });

  it('strips legacy oversized CFI already persisted in localStorage instead of re-writing it', async () => {
    const idb = createFakeLibraryStore();
    const storage = createMemoryStorage();

    const oversizedCfi = `epubcfi(/6/4!/4/2[${'z'.repeat(MAX_CFI_LENGTH + 500)}]/1:0)`;
    storage.setItem(
      READING_POSITION_JOURNAL_KEY,
      JSON.stringify({
        version: 1,
        activeBookId: 'legacy-hostile',
        activeBookUpdatedAt: 1500,
        positions: {
          'legacy-hostile': {
            bookId: 'legacy-hostile',
            sectionIndex: 4,
            characterOffset: 512,
            cfi: oversizedCfi,
            updatedAt: 1500,
          },
          'legacy-ok': {
            bookId: 'legacy-ok',
            sectionIndex: 1,
            characterOffset: 20,
            cfi: 'epubcfi(/6/4!/4/2/1:0)',
            updatedAt: 1400,
          },
        },
      }),
    );

    const parsed = readPositionJournal(storage);
    expect(parsed.positions['legacy-hostile']).toEqual({
      bookId: 'legacy-hostile',
      sectionIndex: 4,
      characterOffset: 512,
      updatedAt: 1500,
    });
    expect(parsed.positions['legacy-ok']?.cfi).toBe('epubcfi(/6/4!/4/2/1:0)');

    // Subsequent write must not re-persist the stripped legacy oversized CFI
    const store = createReadingPositionStore(idb, storage);
    await store.savePosition(
      'book-new',
      { sectionIndex: 0, characterOffset: 10, cfi: 'epubcfi(/6/2!/4/2/1:0)' },
      2000,
    );
    const rawAfterWrite = storage.getItem(READING_POSITION_JOURNAL_KEY) ?? '';
    expect(rawAfterWrite.length).toBeLessThan(MAX_CFI_LENGTH);
    expect(rawAfterWrite).not.toContain('z'.repeat(100));
  });

  it('caps journal positions to DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookCount by evicting oldest updatedAt entries', async () => {
    const idb = createFakeLibraryStore();
    const storage = createMemoryStorage();
    const store = createReadingPositionStore(idb, storage);
    const maxCount = DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookCount;
    const totalBooks = maxCount + 5;

    for (let i = 0; i < totalBooks; i += 1) {
      await store.savePosition(
        `book-${i}`,
        { sectionIndex: 0, characterOffset: i, cfi: `epubcfi(/6/4!/4/2/1:${i})` },
        1000 + i,
      );
    }

    const journal = readPositionJournal(storage);
    const keys = Object.keys(journal.positions);
    expect(keys).toHaveLength(maxCount);
    // 5 oldest entries (book-0 .. book-4) evicted
    for (let i = 0; i < 5; i += 1) {
      expect(journal.positions[`book-${i}`]).toBeUndefined();
    }
    // 200 newest entries (book-5 .. book-204) retained
    expect(journal.positions['book-5']?.updatedAt).toBe(1005);
    expect(journal.positions[`book-${totalBooks - 1}`]?.updatedAt).toBe(1000 + totalBooks - 1);
  });

  it('prunes orphaned book entries and clears deleted activeBookId on reconcileOnStartup when library books exist', async () => {
    const keptBook: StoredBookMetadata = {
      id: 'book-kept',
      title: 'Kept Book',
      authors: ['Author'],
      byteSize: 128,
      fileName: 'kept.epub',
      addedAt: 100,
      lastOpenedAt: 200,
    };
    const idb = createFakeLibraryStore([keptBook]);
    const storage = createMemoryStorage();

    await idb.setActiveSession('book-deleted', 1000);
    storage.setItem(
      READING_POSITION_JOURNAL_KEY,
      JSON.stringify({
        version: 1,
        activeBookId: 'book-deleted',
        activeBookUpdatedAt: 2000,
        positions: {
          'book-kept': {
            bookId: 'book-kept',
            sectionIndex: 2,
            characterOffset: 90,
            cfi: 'epubcfi(/6/6!/4/2/1:0)',
            updatedAt: 1800,
          },
          'book-deleted': {
            bookId: 'book-deleted',
            sectionIndex: 1,
            characterOffset: 30,
            cfi: 'epubcfi(/6/4!/4/2/1:0)',
            updatedAt: 2000,
          },
          'book-orphan': {
            bookId: 'book-orphan',
            sectionIndex: 0,
            characterOffset: 15,
            cfi: 'epubcfi(/6/2!/4/2/1:0)',
            updatedAt: 1500,
          },
        },
      }),
    );

    const store = createReadingPositionStore(idb, storage);
    const startup = await store.reconcileOnStartup();

    expect(startup.activeBookId).toBeNull();
    expect(Array.from(startup.positions.keys())).toEqual(['book-kept']);
    expect(idb.session?.activeBookId).toBeNull();

    // Pruned journal persisted back to localStorage
    const journalAfter = readPositionJournal(storage);
    expect(journalAfter.activeBookId).toBeNull();
    expect(Object.keys(journalAfter.positions)).toEqual(['book-kept']);
  });

  it('prunes orphaned journal entries and clears stale activeBookId on reconcileOnStartup when library is empty', async () => {
    const idb = createFakeLibraryStore();
    const saveReadingPositionSpy = vi.spyOn(idb, 'saveReadingPosition');
    const storage = createMemoryStorage();

    await idb.setActiveSession('book-last', 1000);
    storage.setItem(
      READING_POSITION_JOURNAL_KEY,
      JSON.stringify({
        version: 1,
        activeBookId: 'book-last',
        activeBookUpdatedAt: 2000,
        positions: {
          'book-last': {
            bookId: 'book-last',
            sectionIndex: 1,
            characterOffset: 42,
            cfi: 'epubcfi(/6/4!/4/2/1:0)',
            updatedAt: 2000,
          },
          'book-orphan': {
            bookId: 'book-orphan',
            sectionIndex: 0,
            characterOffset: 15,
            cfi: 'epubcfi(/6/2!/4/2/1:0)',
            updatedAt: 1500,
          },
        },
      }),
    );

    const store = createReadingPositionStore(idb, storage);
    const startup = await store.reconcileOnStartup();

    expect(startup.activeBookId).toBeNull();
    expect(startup.positions.size).toBe(0);
    expect(idb.session?.activeBookId).toBeNull();
    expect(idb.positions.size).toBe(0);
    expect(saveReadingPositionSpy).not.toHaveBeenCalled();

    const journalAfter = readPositionJournal(storage);
    expect(journalAfter.activeBookId).toBeNull();
    expect(journalAfter.positions).toEqual({});
  });

  it('preserves journal entries and activeBookId on reconcileOnStartup when listBooks rejects', async () => {
    const idb = createFakeLibraryStore();
    vi.spyOn(idb, 'listBooks').mockRejectedValue(new Error('IndexedDB unavailable'));
    const storage = createMemoryStorage();

    storage.setItem(
      READING_POSITION_JOURNAL_KEY,
      JSON.stringify({
        version: 1,
        activeBookId: 'book-1',
        activeBookUpdatedAt: 2000,
        positions: {
          'book-1': {
            bookId: 'book-1',
            sectionIndex: 2,
            characterOffset: 75,
            cfi: 'epubcfi(/6/6!/4/2/1:0)',
            updatedAt: 2000,
          },
        },
      }),
    );

    const store = createReadingPositionStore(idb, storage);
    const startup = await store.reconcileOnStartup();

    expect(startup.activeBookId).toBe('book-1');
    expect(startup.positions.get('book-1')).toEqual({
      bookId: 'book-1',
      sectionIndex: 2,
      characterOffset: 75,
      cfi: 'epubcfi(/6/6!/4/2/1:0)',
      updatedAt: 2000,
    });

    const journalAfter = readPositionJournal(storage);
    expect(journalAfter.activeBookId).toBe('book-1');
    expect(Object.keys(journalAfter.positions)).toEqual(['book-1']);
  });

  it('invokes pruneOrphanedRecords on reconcileOnStartup when listBooks succeeds and ignores pruning failures', async () => {
    const pruneOrphanedRecords = vi.fn(async () => {});
    const idb: LibraryStore = {
      ...createFakeLibraryStore([createStoredBook('book-1')]),
      pruneOrphanedRecords,
    };
    const storage = createMemoryStorage();
    const store = createReadingPositionStore(idb, storage);

    await store.reconcileOnStartup();
    expect(pruneOrphanedRecords).toHaveBeenCalledTimes(1);

    // Rejection from pruneOrphanedRecords must not fail startup reconciliation
    pruneOrphanedRecords.mockRejectedValueOnce(new Error('Transient IDB error'));
    await expect(store.reconcileOnStartup()).resolves.toEqual({
      activeBookId: null,
      positions: new Map(),
    });
    expect(pruneOrphanedRecords).toHaveBeenCalledTimes(2);
  });

  it('skips pruneOrphanedRecords on reconcileOnStartup when listBooks rejects', async () => {
    const pruneOrphanedRecords = vi.fn(async () => {});
    const idb: LibraryStore = {
      ...createFakeLibraryStore(),
      pruneOrphanedRecords,
    };
    vi.spyOn(idb, 'listBooks').mockRejectedValue(new Error('IndexedDB unavailable'));
    const storage = createMemoryStorage();
    saveMediaOverlayFragment('book-1', 0, 's1', { updatedAt: 1000, storage });
    const store = createReadingPositionStore(idb, storage);

    await store.reconcileOnStartup();
    expect(pruneOrphanedRecords).not.toHaveBeenCalled();
    // Media overlay key must not be erased when listBooks rejects
    expect(storage.getItem(getMediaOverlayStorageKey('book-1'))).not.toBeNull();
  });

  it('prunes orphaned, malformed, and oversized katha:media-overlay:* keys on reconcileOnStartup when listBooks succeeds', async () => {
    const idb = createFakeLibraryStore([
      createStoredBook('book-valid'),
      createStoredBook('book-corrupt'),
      createStoredBook('book-oversized'),
    ]);
    const storage = createMemoryStorage();

    saveMediaOverlayFragment('book-valid', 1, 'p4', { updatedAt: 1000, storage });
    saveMediaOverlayFragment('book-deleted', 0, 'p1', { updatedAt: 2000, storage });
    storage.setItem(getMediaOverlayStorageKey('book-corrupt'), 'not-json');
    storage.setItem(
      getMediaOverlayStorageKey('book-oversized'),
      JSON.stringify({ sectionIndex: 0, fragment: 'x'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH + 1) }),
    );
    storage.setItem('katha:unrelated', 'keep');

    const store = createReadingPositionStore(idb, storage);
    await store.reconcileOnStartup();

    expect(storage.getItem(getMediaOverlayStorageKey('book-valid'))).not.toBeNull();
    expect(storage.getItem(getMediaOverlayStorageKey('book-deleted'))).toBeNull();
    expect(storage.getItem(getMediaOverlayStorageKey('book-corrupt'))).toBeNull();
    expect(storage.getItem(getMediaOverlayStorageKey('book-oversized'))).toBeNull();
    expect(storage.getItem('katha:unrelated')).toBe('keep');
  });
});
