import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LIBRARY_STORAGE_LIMITS,
  type ActiveSessionState,
  type LibraryStore,
  type StoredBookMetadata,
  type StoredReadingPosition,
} from './library-db';
import {
  extractHrefFragment,
  getMediaOverlayStorageKey,
  loadMediaOverlayFragment,
  MAX_MEDIA_OVERLAY_ENTRIES,
  MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH,
  MAX_MEDIA_OVERLAY_RAW_FRAGMENT_LENGTH,
  MEDIA_OVERLAY_STORAGE_KEY_PREFIX,
  normalizeMediaOverlayFragment,
  pruneOrphanedMediaOverlayFragments,
  removeMediaOverlayFragment,
  saveMediaOverlayFragment,
  type MediaOverlayStorageLike,
} from './media-overlay-store';
import {
  createReadingPositionStore,
  readPositionJournal,
} from './reading-position-store';
import { loadReadingPreferences, saveReadingPreferences } from './reading-preferences';

function createMemoryStorage(): MediaOverlayStorageLike & { readonly data: Map<string, string> } {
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
): MediaOverlayStorageLike & { readonly data: Map<string, string> } {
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
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

function createFakeLibraryStore(initialBooks: StoredBookMetadata[] = []): LibraryStore {
  const books = [...initialBooks];
  const positions = new Map<string, StoredReadingPosition>();
  let session: ActiveSessionState | null = null;
  return {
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
      return session;
    },
    async setActiveSession(activeBookId: string | null, updatedAt = Date.now()) {
      session = { key: 'active', activeBookId, updatedAt };
    },
    async listBookmarks() {
      return [];
    },
    async saveBookmark() {
      throw new Error('not used');
    },
    async deleteBookmark() {},
  };
}

describe('media-overlay-store', () => {
  describe('normalizeMediaOverlayFragment and extractHrefFragment', () => {
    it('accepts valid fragments up to MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH and drops oversized ones', () => {
      const exactLimit = 'a'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH);
      const overLimit = 'a'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH + 1);

      expect(normalizeMediaOverlayFragment('s1')).toBe('s1');
      expect(normalizeMediaOverlayFragment(exactLimit)).toBe(exactLimit);
      expect(normalizeMediaOverlayFragment(overLimit)).toBeUndefined();
      expect(normalizeMediaOverlayFragment('')).toBeUndefined();
      expect(normalizeMediaOverlayFragment(null)).toBeUndefined();
    });

    it('extracts and decodes short fragments while rejecting oversized raw fragments before decodeURIComponent', () => {
      expect(extractHrefFragment('chapter1.xhtml#para-1')).toBe('para-1');
      expect(extractHrefFragment('chapter1.xhtml#para%201')).toBe('para 1');
      expect(extractHrefFragment('chapter1.xhtml#')).toBeUndefined();
      expect(extractHrefFragment('chapter1.xhtml')).toBeUndefined();
      expect(extractHrefFragment(null)).toBeUndefined();

      const decodeSpy = vi.spyOn(globalThis, 'decodeURIComponent');
      try {
        const oversizedEncoded = `chapter1.xhtml#${'%61'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH + 1)}`;
        expect(oversizedEncoded.length - 'chapter1.xhtml#'.length).toBeGreaterThan(
          MAX_MEDIA_OVERLAY_RAW_FRAGMENT_LENGTH,
        );
        expect(extractHrefFragment(oversizedEncoded)).toBeUndefined();
        expect(decodeSpy).not.toHaveBeenCalled();
      } finally {
        decodeSpy.mockRestore();
      }
    });

    it('drops fragments that decode to more than MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH', () => {
      const overLimit = `chapter1.xhtml#${'p'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH + 1)}`;
      expect(extractHrefFragment(overLimit)).toBeUndefined();

      // Malformed percent-encoding falls back to raw and is still length-checked
      const malformedOverLimit = `chapter1.xhtml#%E0%A4%A${'p'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH)}`;
      expect(extractHrefFragment(malformedOverLimit)).toBeUndefined();
    });
  });

  describe('saveMediaOverlayFragment and loadMediaOverlayFragment', () => {
    it('persists valid fragments with updatedAt and resumes matching section', () => {
      const storage = createMemoryStorage();
      const saved = saveMediaOverlayFragment('book-1', 2, 's42', {
        updatedAt: 10_000,
        storage,
      });

      expect(saved).toBe(true);
      expect(loadMediaOverlayFragment('book-1', 2, storage)).toBe('s42');
      expect(loadMediaOverlayFragment('book-1', 3, storage)).toBeUndefined();

      // Reading a different section does not delete the valid stored entry
      const raw = storage.getItem(getMediaOverlayStorageKey('book-1'));
      expect(raw).not.toBeNull();
      expect(JSON.parse(raw!)).toEqual({
        sectionIndex: 2,
        fragment: 's42',
        updatedAt: 10_000,
      });
    });

    it('drops oversized fragments instead of truncating them', () => {
      const storage = createMemoryStorage();
      const oversized = 'x'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH + 1);

      expect(saveMediaOverlayFragment('book-1', 0, oversized, { storage })).toBe(false);
      expect(storage.getItem(getMediaOverlayStorageKey('book-1'))).toBeNull();
      expect(loadMediaOverlayFragment('book-1', 0, storage)).toBeUndefined();
    });

    it('accepts valid legacy entries lacking updatedAt and deletes corrupt or oversized legacy entries on read', () => {
      const storage = createMemoryStorage();

      storage.setItem(
        getMediaOverlayStorageKey('legacy-valid'),
        JSON.stringify({ sectionIndex: 1, fragment: 'p7' }),
      );
      expect(loadMediaOverlayFragment('legacy-valid', 1, storage)).toBe('p7');

      storage.setItem(
        getMediaOverlayStorageKey('legacy-oversized'),
        JSON.stringify({ sectionIndex: 1, fragment: 'z'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH + 10) }),
      );
      expect(loadMediaOverlayFragment('legacy-oversized', 1, storage)).toBeUndefined();
      expect(storage.getItem(getMediaOverlayStorageKey('legacy-oversized'))).toBeNull();

      storage.setItem(getMediaOverlayStorageKey('legacy-corrupt'), '{not-json');
      expect(loadMediaOverlayFragment('legacy-corrupt', 0, storage)).toBeUndefined();
      expect(storage.getItem(getMediaOverlayStorageKey('legacy-corrupt'))).toBeNull();
    });

    it('caps total media overlay keys at DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookCount (200) by evicting oldest entries', () => {
      expect(MAX_MEDIA_OVERLAY_ENTRIES).toBe(DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookCount);
      expect(MAX_MEDIA_OVERLAY_ENTRIES).toBe(200);

      const storage = createMemoryStorage();
      // Keep an unrelated key to verify eviction never touches non-media-overlay keys
      storage.setItem('katha:unrelated', 'keep');

      // Seed one legacy entry lacking updatedAt (must be evicted first as oldest)
      storage.setItem(
        getMediaOverlayStorageKey('legacy-book'),
        JSON.stringify({ sectionIndex: 0, fragment: 'p0' }),
      );

      for (let i = 1; i <= 205; i += 1) {
        saveMediaOverlayFragment(`book-${i}`, 0, `p${i}`, {
          updatedAt: i * 100,
          storage,
        });
      }

      const moKeys = Array.from(storage.data.keys()).filter((k) =>
        k.startsWith(MEDIA_OVERLAY_STORAGE_KEY_PREFIX),
      );
      expect(moKeys.length).toBe(200);
      expect(storage.getItem('katha:unrelated')).toBe('keep');

      // Legacy entry (updatedAt = 0) and oldest timestamped entries (book-1..book-5) were evicted
      expect(storage.getItem(getMediaOverlayStorageKey('legacy-book'))).toBeNull();
      for (let i = 1; i <= 5; i += 1) {
        expect(storage.getItem(getMediaOverlayStorageKey(`book-${i}`))).toBeNull();
      }
      // Newest 200 entries (book-6..book-205) remain
      expect(loadMediaOverlayFragment('book-6', 0, storage)).toBe('p6');
      expect(loadMediaOverlayFragment('book-205', 0, storage)).toBe('p205');
    });

    it('prevents hostile oversized SMIL fragments from exhausting a 5 MiB localStorage quota', async () => {
      const FIVE_MIB = 5 * 1024 * 1024;
      const quotaStorage = createQuotaMemoryStorage(FIVE_MIB);
      const idb = createFakeLibraryStore();
      const positionStore = createReadingPositionStore(idb, quotaStorage);

      // Simulate multiple hostile 1.5 MiB SMIL fragments emitted by untrusted EPUBs
      for (let i = 0; i < 5; i += 1) {
        const hostileHref = `chapter1.xhtml#${'x'.repeat(1_500_000)}`;
        const extracted = extractHrefFragment(hostileHref);
        expect(extracted).toBeUndefined();
        expect(
          saveMediaOverlayFragment(`hostile-${i}`, 0, 'x'.repeat(1_500_000), {
            storage: quotaStorage,
          }),
        ).toBe(false);
      }

      expect(quotaStorage.data.size).toBe(0);

      // Normal media overlay fragment, reading position journal, and reading preferences all stay writable
      expect(saveMediaOverlayFragment('normal-book', 1, 's12', { storage: quotaStorage })).toBe(true);
      expect(loadMediaOverlayFragment('normal-book', 1, quotaStorage)).toBe('s12');

      await positionStore.savePosition(
        'normal-book',
        { sectionIndex: 1, characterOffset: 42, cfi: 'epubcfi(/6/4!/4/2/4/1:0)' },
        2000,
      );
      expect(readPositionJournal(quotaStorage).positions['normal-book']?.cfi).toBe(
        'epubcfi(/6/4!/4/2/4/1:0)',
      );

      saveReadingPreferences({ layout: 'paginated', theme: 'sepia' }, quotaStorage);
      const prefs = loadReadingPreferences(quotaStorage);
      expect(prefs.layout).toBe('paginated');
      expect(prefs.theme).toBe('sepia');
    });
  });

  describe('removeMediaOverlayFragment and pruneOrphanedMediaOverlayFragments', () => {
    it('removes a book key on deletion and prunes orphaned, corrupt, and oversized keys on startup', () => {
      const storage = createMemoryStorage();
      saveMediaOverlayFragment('keep-book', 0, 'p1', { updatedAt: 1000, storage });
      saveMediaOverlayFragment('deleted-book', 0, 'p2', { updatedAt: 2000, storage });
      saveMediaOverlayFragment('orphan-book', 0, 'p3', { updatedAt: 3000, storage });
      storage.setItem(getMediaOverlayStorageKey('keep-corrupt'), '{bad');
      storage.setItem(
        getMediaOverlayStorageKey('keep-oversized'),
        JSON.stringify({ sectionIndex: 0, fragment: 'y'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH + 5) }),
      );
      storage.setItem('katha:reading-preferences', '{"version":1}');

      removeMediaOverlayFragment('deleted-book', storage);
      expect(storage.getItem(getMediaOverlayStorageKey('deleted-book'))).toBeNull();

      const pruned = pruneOrphanedMediaOverlayFragments(
        new Set(['keep-book', 'keep-corrupt', 'keep-oversized']),
        storage,
      );
      expect(pruned).toBe(3);
      expect(loadMediaOverlayFragment('keep-book', 0, storage)).toBe('p1');
      expect(storage.getItem(getMediaOverlayStorageKey('orphan-book'))).toBeNull();
      expect(storage.getItem(getMediaOverlayStorageKey('keep-corrupt'))).toBeNull();
      expect(storage.getItem(getMediaOverlayStorageKey('keep-oversized'))).toBeNull();
      expect(storage.getItem('katha:reading-preferences')).toBe('{"version":1}');
    });
  });
});
