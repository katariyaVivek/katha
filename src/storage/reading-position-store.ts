import type { BookPosition } from '../renderer/contract';
import {
  DEFAULT_LIBRARY_STORAGE_LIMITS,
  normalizeReadingPositionCfi,
  type ActiveSessionState,
  type LibraryStore,
  type StoredReadingPosition,
} from './library-db';
import { pruneOrphanedMediaOverlayFragments } from './media-overlay-store';

/** Schema version for the compact synchronous localStorage crash journal. */
export const READING_POSITION_JOURNAL_VERSION = 1 as const;

/** Single localStorage key reserved for Katha's synchronous reading-position crash journal. */
export const READING_POSITION_JOURNAL_KEY = 'katha:reading-position-journal';

/** Minimal Storage subset needed to read and write the crash journal. */
export interface JournalStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export interface ReadingPositionJournal {
  readonly version: typeof READING_POSITION_JOURNAL_VERSION;
  readonly activeBookId: string | null;
  readonly activeBookUpdatedAt: number;
  readonly positions: Readonly<Record<string, StoredReadingPosition>>;
}

export interface ReconciledStartupState {
  readonly activeBookId: string | null;
  readonly positions: ReadonlyMap<string, StoredReadingPosition>;
}

export interface ReadingPositionStore {
  /**
   * Synchronously writes the position and active-book marker to localStorage,
   * then asynchronously persists both to IndexedDB.
   */
  savePosition(bookId: string, position: BookPosition, updatedAt?: number): Promise<void>;
  /**
   * Synchronously updates the active-book marker in localStorage (preserving all
   * per-book saved positions), then asynchronously persists it to IndexedDB.
   */
  setActiveBook(bookId: string | null, updatedAt?: number): Promise<void>;
  /**
   * Synchronously removes a book's saved position from localStorage (and clears
   * activeBookId if it matched), then asynchronously deletes it from IndexedDB.
   */
  removeBookPosition(bookId: string): Promise<void>;
  /**
   * Reconciles IndexedDB and localStorage for a single book by `updatedAt`
   * timestamp so the newest saved sentence wins, mirroring newer entries back.
   */
  getPosition(bookId: string): Promise<StoredReadingPosition | null>;
  /**
   * Reconciles active session and all journaled positions against IndexedDB on
   * startup, mirroring newer localStorage journal entries back into IndexedDB.
   */
  reconcileOnStartup(): Promise<ReconciledStartupState>;
}

const EMPTY_JOURNAL: ReadingPositionJournal = {
  version: READING_POSITION_JOURNAL_VERSION,
  activeBookId: null,
  activeBookUpdatedAt: 0,
  positions: {},
};

function resolveStorage(storage?: JournalStorageLike | null): JournalStorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function isValidStoredPosition(value: unknown, expectedBookId?: string): value is StoredReadingPosition {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  if (typeof rec.bookId !== 'string' || rec.bookId.length === 0) return false;
  if (expectedBookId !== undefined && rec.bookId !== expectedBookId) return false;
  if (typeof rec.sectionIndex !== 'number' || !Number.isInteger(rec.sectionIndex) || rec.sectionIndex < 0) {
    return false;
  }
  if (
    typeof rec.characterOffset !== 'number' ||
    !Number.isInteger(rec.characterOffset) ||
    rec.characterOffset < 0
  ) {
    return false;
  }
  if (rec.cfi !== undefined && typeof rec.cfi !== 'string') return false;
  if (typeof rec.updatedAt !== 'number' || !Number.isFinite(rec.updatedAt) || rec.updatedAt < 0) {
    return false;
  }
  return true;
}

function sanitizeStoredPosition(pos: StoredReadingPosition): StoredReadingPosition {
  const safeCfi = normalizeReadingPositionCfi(pos.cfi);
  return {
    bookId: pos.bookId,
    sectionIndex: pos.sectionIndex,
    characterOffset: pos.characterOffset,
    ...(safeCfi !== undefined ? { cfi: safeCfi } : {}),
    updatedAt: pos.updatedAt,
  };
}

function pruneJournalPositions(
  positions: Readonly<Record<string, StoredReadingPosition>>,
  maxEntries = DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookCount,
): Record<string, StoredReadingPosition> {
  const entries = Object.entries(positions);
  if (entries.length <= maxEntries) {
    const sanitized: Record<string, StoredReadingPosition> = {};
    for (const [bookId, pos] of entries) {
      sanitized[bookId] = sanitizeStoredPosition(pos);
    }
    return sanitized;
  }

  const indexed = entries.map((entry, idx) => ({ entry, idx }));
  indexed.sort((a, b) => b.entry[1].updatedAt - a.entry[1].updatedAt || b.idx - a.idx);

  const kept: Record<string, StoredReadingPosition> = {};
  for (let i = 0; i < maxEntries; i += 1) {
    const [bookId, pos] = indexed[i]!.entry;
    kept[bookId] = sanitizeStoredPosition(pos);
  }
  return kept;
}

export function readPositionJournal(storage?: JournalStorageLike | null): ReadingPositionJournal {
  const target = resolveStorage(storage);
  if (!target) {
    return { ...EMPTY_JOURNAL, positions: {} };
  }

  let raw: string | null;
  try {
    raw = target.getItem(READING_POSITION_JOURNAL_KEY);
  } catch {
    return { ...EMPTY_JOURNAL, positions: {} };
  }

  if (!raw) {
    return { ...EMPTY_JOURNAL, positions: {} };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...EMPTY_JOURNAL, positions: {} };
    }
    const rec = parsed as Record<string, unknown>;
    if (rec.version !== READING_POSITION_JOURNAL_VERSION) {
      return { ...EMPTY_JOURNAL, positions: {} };
    }

    const activeBookId =
      typeof rec.activeBookId === 'string' && rec.activeBookId.length > 0 ? rec.activeBookId : null;
    const activeBookUpdatedAt =
      typeof rec.activeBookUpdatedAt === 'number' &&
      Number.isFinite(rec.activeBookUpdatedAt) &&
      rec.activeBookUpdatedAt >= 0
        ? rec.activeBookUpdatedAt
        : 0;

    const positions: Record<string, StoredReadingPosition> = {};
    if (rec.positions && typeof rec.positions === 'object') {
      for (const [bookId, entry] of Object.entries(rec.positions as Record<string, unknown>)) {
        if (isValidStoredPosition(entry, bookId)) {
          positions[bookId] = sanitizeStoredPosition(entry);
        }
      }
    }

    return {
      version: READING_POSITION_JOURNAL_VERSION,
      activeBookId,
      activeBookUpdatedAt,
      positions: pruneJournalPositions(positions),
    };
  } catch {
    return { ...EMPTY_JOURNAL, positions: {} };
  }
}

export function writePositionJournal(
  journal: ReadingPositionJournal,
  storage?: JournalStorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  const boundedJournal: ReadingPositionJournal = {
    version: READING_POSITION_JOURNAL_VERSION,
    activeBookId: journal.activeBookId,
    activeBookUpdatedAt: journal.activeBookUpdatedAt,
    positions: pruneJournalPositions(journal.positions),
  };
  try {
    target.setItem(READING_POSITION_JOURNAL_KEY, JSON.stringify(boundedJournal));
  } catch {
    // Ignore localStorage unavailability or quota errors without breaking reading
  }
}

function pickNewerPosition(
  journalPos: StoredReadingPosition | null,
  idbPos: StoredReadingPosition | null,
): { winner: StoredReadingPosition | null; source: 'journal' | 'idb' | 'none' } {
  if (journalPos && idbPos) {
    if (journalPos.updatedAt >= idbPos.updatedAt) {
      return { winner: journalPos, source: 'journal' };
    }
    return { winner: idbPos, source: 'idb' };
  }
  if (journalPos) return { winner: journalPos, source: 'journal' };
  if (idbPos) return { winner: idbPos, source: 'idb' };
  return { winner: null, source: 'none' };
}

/**
 * Creates a dual-layer reading position store combining IndexedDB v2 with a
 * synchronous localStorage crash journal.
 */
export function createReadingPositionStore(
  libraryStore: LibraryStore,
  storage?: JournalStorageLike | null,
): ReadingPositionStore {
  return {
    async savePosition(bookId: string, position: BookPosition, updatedAt = Date.now()): Promise<void> {
      const safeCfi = normalizeReadingPositionCfi(position.cfi);
      const record: StoredReadingPosition = {
        bookId,
        sectionIndex: Math.max(0, Math.floor(position.sectionIndex)),
        characterOffset: Math.max(0, Math.floor(position.characterOffset)),
        ...(safeCfi !== undefined ? { cfi: safeCfi } : {}),
        updatedAt,
      };

      // 1. Synchronous crash-journal write to localStorage
      const current = readPositionJournal(storage);
      const nextJournal: ReadingPositionJournal = {
        version: READING_POSITION_JOURNAL_VERSION,
        activeBookId: bookId,
        activeBookUpdatedAt: updatedAt,
        positions: pruneJournalPositions({
          ...current.positions,
          [bookId]: record,
        }),
      };
      writePositionJournal(nextJournal, storage);

      // 2. Asynchronous durable write to IndexedDB
      await Promise.all([
        libraryStore.saveReadingPosition(record).catch(() => {}),
        libraryStore.setActiveSession(bookId, updatedAt).catch(() => {}),
      ]);
    },

    async setActiveBook(bookId: string | null, updatedAt = Date.now()): Promise<void> {
      const current = readPositionJournal(storage);
      const nextJournal: ReadingPositionJournal = {
        version: READING_POSITION_JOURNAL_VERSION,
        activeBookId: bookId,
        activeBookUpdatedAt: updatedAt,
        positions: current.positions,
      };
      writePositionJournal(nextJournal, storage);

      await libraryStore.setActiveSession(bookId, updatedAt).catch(() => {});
    },

    async removeBookPosition(bookId: string): Promise<void> {
      const current = readPositionJournal(storage);
      const { [bookId]: _removed, ...rest } = current.positions;
      const clearingActive = current.activeBookId === bookId;
      const now = Date.now();
      const nextJournal: ReadingPositionJournal = {
        version: READING_POSITION_JOURNAL_VERSION,
        activeBookId: clearingActive ? null : current.activeBookId,
        activeBookUpdatedAt: clearingActive ? now : current.activeBookUpdatedAt,
        positions: rest,
      };
      writePositionJournal(nextJournal, storage);

      await Promise.all([
        libraryStore.deleteReadingPosition(bookId).catch(() => {}),
        ...(clearingActive ? [libraryStore.setActiveSession(null, now).catch(() => {})] : []),
      ]);
    },

    async getPosition(bookId: string): Promise<StoredReadingPosition | null> {
      const journal = readPositionJournal(storage);
      const journalPos = journal.positions[bookId] ?? null;

      let idbPos: StoredReadingPosition | null = null;
      try {
        const rawIdbPos = await libraryStore.getReadingPosition(bookId);
        idbPos = rawIdbPos ? sanitizeStoredPosition(rawIdbPos) : null;
      } catch {
        idbPos = null;
      }

      const { winner, source } = pickNewerPosition(journalPos, idbPos);
      if (!winner) return null;

      if (source === 'journal' && (!idbPos || winner.updatedAt > idbPos.updatedAt)) {
        await libraryStore.saveReadingPosition(winner).catch(() => {});
      } else if (source === 'idb' && (!journalPos || winner.updatedAt > journalPos.updatedAt)) {
        writePositionJournal(
          {
            ...journal,
            positions: {
              ...journal.positions,
              [bookId]: winner,
            },
          },
          storage,
        );
      }

      return winner;
    },

    async reconcileOnStartup(): Promise<ReconciledStartupState> {
      const journal = readPositionJournal(storage);

      let existingBookIds: Set<string> | null = null;
      try {
        const books = await libraryStore.listBooks();
        existingBookIds = new Set(books.map((book) => book.id));
      } catch {
        existingBookIds = null;
      }

      let workingPositions: Record<string, StoredReadingPosition> = { ...journal.positions };
      let prunedJournal = false;
      if (existingBookIds) {
        if (typeof libraryStore.pruneOrphanedRecords === 'function') {
          await libraryStore.pruneOrphanedRecords().catch(() => {});
        }
        pruneOrphanedMediaOverlayFragments(existingBookIds, storage);
        const filtered: Record<string, StoredReadingPosition> = {};
        for (const [bookId, pos] of Object.entries(workingPositions)) {
          if (existingBookIds.has(bookId)) {
            filtered[bookId] = pos;
          } else {
            prunedJournal = true;
          }
        }
        workingPositions = filtered;
      }

      let idbSession: ActiveSessionState | null = null;
      try {
        idbSession = await libraryStore.getActiveSession();
      } catch {
        idbSession = null;
      }

      let activeBookId: string | null = null;
      let activeBookUpdatedAt = 0;
      let journalNeedsWrite = prunedJournal;
      let idbSessionNeedsWrite = false;

      const journalHasActiveState = journal.activeBookUpdatedAt > 0 || journal.activeBookId !== null;
      if (journalHasActiveState && idbSession) {
        if (journal.activeBookUpdatedAt >= idbSession.updatedAt) {
          activeBookId = journal.activeBookId;
          activeBookUpdatedAt = journal.activeBookUpdatedAt;
          if (journal.activeBookUpdatedAt > idbSession.updatedAt) {
            idbSessionNeedsWrite = true;
          }
        } else {
          activeBookId = idbSession.activeBookId;
          activeBookUpdatedAt = idbSession.updatedAt;
          journalNeedsWrite = true;
        }
      } else if (journalHasActiveState) {
        activeBookId = journal.activeBookId;
        activeBookUpdatedAt = journal.activeBookUpdatedAt;
        idbSessionNeedsWrite = true;
      } else if (idbSession) {
        activeBookId = idbSession.activeBookId;
        activeBookUpdatedAt = idbSession.updatedAt;
        journalNeedsWrite = true;
      }

      if (existingBookIds && activeBookId !== null && !existingBookIds.has(activeBookId)) {
        activeBookId = null;
        activeBookUpdatedAt = Date.now();
        journalNeedsWrite = true;
        idbSessionNeedsWrite = true;
      }

      if (idbSessionNeedsWrite) {
        await libraryStore.setActiveSession(activeBookId, activeBookUpdatedAt).catch(() => {});
      }

      if (journalNeedsWrite) {
        writePositionJournal(
          {
            version: READING_POSITION_JOURNAL_VERSION,
            activeBookId,
            activeBookUpdatedAt,
            positions: workingPositions,
          },
          storage,
        );
      }

      const reconciledPositions = new Map<string, StoredReadingPosition>();
      const bookIds = new Set<string>(Object.keys(workingPositions));
      if (activeBookId) {
        bookIds.add(activeBookId);
      }

      for (const bookId of bookIds) {
        const journalPos = workingPositions[bookId] ?? null;
        let idbPos: StoredReadingPosition | null = null;
        try {
          const rawIdbPos = await libraryStore.getReadingPosition(bookId);
          idbPos = rawIdbPos ? sanitizeStoredPosition(rawIdbPos) : null;
        } catch {
          idbPos = null;
        }
        const { winner, source } = pickNewerPosition(journalPos, idbPos);
        if (winner) {
          reconciledPositions.set(bookId, winner);
          if (source === 'journal' && (!idbPos || winner.updatedAt > idbPos.updatedAt)) {
            await libraryStore.saveReadingPosition(winner).catch(() => {});
          } else if (source === 'idb' && (!journalPos || winner.updatedAt > journalPos.updatedAt)) {
            workingPositions = {
              ...workingPositions,
              [bookId]: winner,
            };
            writePositionJournal(
              {
                version: READING_POSITION_JOURNAL_VERSION,
                activeBookId,
                activeBookUpdatedAt,
                positions: workingPositions,
              },
              storage,
            );
          }
        }
      }

      return {
        activeBookId,
        positions: reconciledPositions,
      };
    },
  };
}
