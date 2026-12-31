import { describe, expect, it } from 'vitest';
import type { WhosWhoCharacter } from '../analysis/whos-who';
import {
  ANALYSIS_CACHE_VERSION,
  buildStoryAnalysisCacheKey,
  createIndexedDbLibraryStore,
  MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK,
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

function createMockIdbFactoryV4(seed?: {
  name: string;
  books: Array<Record<string, unknown>>;
  blobs: Array<Record<string, unknown>>;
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
      version: 4,
      stores: new Map([
        ['books', { keyPath: 'id', records: toMap(seed.books, 'id'), indexes: new Map() }],
        ['blobs', { keyPath: 'id', records: toMap(seed.blobs, 'id'), indexes: new Map() }],
        ['positions', { keyPath: 'bookId', records: new Map(), indexes: new Map() }],
        ['session', { keyPath: 'key', records: new Map(), indexes: new Map() }],
        ['bookmarks', { keyPath: 'id', records: new Map(), indexes: new Map([['by_bookId', 'bookId']]) }],
        ['highlights', { keyPath: 'id', records: new Map(), indexes: new Map([['by_bookId', 'bookId']]) }],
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
        createObjectStore(storeName: string, options?: IDBObjectStoreParameters): IDBObjectStore {
          const storeState: MockStoreState = {
            keyPath: typeof options?.keyPath === 'string' ? options.keyPath : 'id',
            records: new Map(),
            indexes: new Map(),
          };
          state!.stores.set(storeName, storeState);
          return makeStoreFacade(storeState);
        },
        transaction(storeNames: string | string[]): IDBTransaction {
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          for (const n of names) {
            if (!state!.stores.has(n)) {
              throw new DOMException(`Missing store ${n}`, 'NotFoundError');
            }
          }
          const tx: Record<string, unknown> = {
            error: null,
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: (storeName: string) => makeStoreFacade(state!.stores.get(storeName)!),
          };
          setTimeout(() => {
            (tx.oncomplete as (() => void) | null)?.();
          }, 0);
          return tx as unknown as IDBTransaction;
        },
        close() {
          // no-op
        },
      };

      queueMicrotask(() => {
        request.result = db;
        if (needsUpgrade) {
          state!.version = targetVersion;
          const upgradeTx = {
            objectStore: (storeName: string) => makeStoreFacade(state!.stores.get(storeName)!),
          };
          request.transaction = upgradeTx;
          (request.onupgradeneeded as ((e: unknown) => void) | null)?.({});
          request.transaction = null;
        }
        (request.onsuccess as (() => void) | null)?.();
      });

      return request as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

const SAMPLE_CHARACTERS: readonly WhosWhoCharacter[] = [
  {
    id: 'char-jim',
    mainName: 'Jim Hawkins',
    aliases: ['Jim'],
    firstAppearanceOffset: 0,
    lastAppearanceOffset: 120,
    mentionCount: 4,
    firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
    lastAppearance: { sectionIndex: 0, characterOffset: 120, sectionTitle: 'Chapter 1' },
  },
];

describe('IndexedDB v5 story analysis cache', () => {
  it('upgrades from v4 to v5, caches entries per book + position, and cascade-deletes on deleteBook', async () => {
    const dbName = 'katha-test-v4-to-v5';
    const factory = createMockIdbFactoryV4({
      name: dbName,
      books: [
        {
          id: 'book-1',
          title: 'Treasure Island',
          authors: ['Robert Louis Stevenson'],
          fileName: 'treasure-island.epub',
          byteLength: 4,
          addedAt: 1000,
          lastOpenedAt: 1000,
        },
      ],
      blobs: [{ id: 'book-1', data: new Uint8Array([1, 2, 3, 4]).buffer }],
    });

    const store = createIndexedDbLibraryStore(dbName, factory);

    expect(buildStoryAnalysisCacheKey('book-1', 0, 180)).toBe('book-1:0:180');

    const saved = await store.saveStoryAnalysis!({
      bookId: 'book-1',
      sectionIndex: 0,
      characterOffset: 180,
      textLength: 180,
      characters: SAMPLE_CHARACTERS,
      updatedAt: 2000,
    });

    expect(saved.key).toBe('book-1:0:180');
    expect(saved.analysisVersion).toBe(ANALYSIS_CACHE_VERSION);
    expect(saved.characters).toEqual(SAMPLE_CHARACTERS);

    const loaded = await store.getStoryAnalysis!('book-1', 0, 180);
    expect(loaded).toEqual(saved);

    // Deleting the book cascade-deletes its cached analysis entries in the same transaction
    await store.deleteBook('book-1');
    expect(await store.getStoryAnalysis!('book-1', 0, 180)).toBeNull();
  });

  it('evicts oldest analysis cache entries beyond MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK', async () => {
    const factory = createMockIdbFactoryV4();
    const store = createIndexedDbLibraryStore('katha-test-lru', factory);

    await store.saveBook({
      id: 'book-lru',
      title: 'LRU Book',
      authors: ['Author'],
      fileName: 'lru.epub',
      data: new Uint8Array([1, 2, 3]),
    });

    const totalEntries = MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK + 3;
    for (let i = 0; i < totalEntries; i += 1) {
      await store.saveStoryAnalysis!({
        bookId: 'book-lru',
        sectionIndex: 0,
        characterOffset: i * 100,
        textLength: i * 100,
        characters: SAMPLE_CHARACTERS,
        updatedAt: 1000 + i,
      });
    }

    // Oldest 3 entries were evicted
    expect(await store.getStoryAnalysis!('book-lru', 0, 0)).toBeNull();
    expect(await store.getStoryAnalysis!('book-lru', 0, 100)).toBeNull();
    expect(await store.getStoryAnalysis!('book-lru', 0, 200)).toBeNull();

    // Newest entries remain cached
    expect(await store.getStoryAnalysis!('book-lru', 0, (totalEntries - 1) * 100)).not.toBeNull();
    expect(await store.getStoryAnalysis!('book-lru', 0, 300)).not.toBeNull();
  });

  it('skips caching story analysis when the parent book is missing from STORE_BOOKS', async () => {
    const factory = createMockIdbFactoryV4();
    const store = createIndexedDbLibraryStore('katha-test-missing-book', factory);

    const result = await store.saveStoryAnalysis({
      bookId: 'ghost-book',
      sectionIndex: 0,
      characterOffset: 120,
      textLength: 120,
      characters: SAMPLE_CHARACTERS,
      updatedAt: 3000,
    });

    expect(result.key).toBe('ghost-book:0:120');
    expect(await store.getStoryAnalysis('ghost-book', 0, 120)).toBeNull();
  });

  it('leaves no orphaned analysis cache entries when deleteBook runs concurrently with saveStoryAnalysis', async () => {
    const dbName = 'katha-test-delete-race';
    const factory = createMockIdbFactoryV4({
      name: dbName,
      books: [
        {
          id: 'book-race',
          title: 'Race Book',
          authors: ['Author'],
          fileName: 'race.epub',
          byteSize: 4,
          addedAt: 1000,
          lastOpenedAt: 1000,
        },
      ],
      blobs: [{ id: 'book-race', data: new Uint8Array([1, 2, 3, 4]).buffer }],
    });

    const store = createIndexedDbLibraryStore(dbName, factory);

    await Promise.all([
      store.deleteBook('book-race'),
      store.saveStoryAnalysis({
        bookId: 'book-race',
        sectionIndex: 0,
        characterOffset: 180,
        textLength: 180,
        characters: SAMPLE_CHARACTERS,
        updatedAt: 4000,
      }),
    ]);

    expect(await store.listBooks()).toEqual([]);
    expect(await store.getStoryAnalysis('book-race', 0, 180)).toBeNull();
  });

  it('evicts stale AI chapter cache entries in shared LRU eviction, preserves AI corrections, and deletes both with the book', async () => {
    const dbName = 'katha-test-ai-storage';
    const factory = createMockIdbFactoryV4({
      name: dbName,
      books: [
        {
          id: 'book-ai',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 4,
          addedAt: 1000,
          lastOpenedAt: 1000,
        },
      ],
      blobs: [{ id: 'book-ai', data: new Uint8Array([1, 2, 3, 4]).buffer }],
    });

    const store = createIndexedDbLibraryStore(dbName, factory);

    await store.saveAiChapterCache({
      bookId: 'book-ai',
      sectionIndex: 0,
      requestKey: 'req-hash-ch0',
      response: {
        provider: 'fixture',
        model: 'fixture-v1',
        source: 'ai',
        speakerSuggestions: [{ quoteId: 'quote-2', speaker: 'Jim Hawkins', characterId: 'char-1', confidence: 'high' }],
        characterSuggestions: [{ characterId: 'char-1', mainName: 'Jim Hawkins', descriptionSoFar: 'Keeps watch at the pier.' }],
      },
      updatedAt: 100,
    });

    await store.saveAiCorrections({
      bookId: 'book-ai',
      descriptions: { 'char-1': { action: 'edit', text: 'Harbor keeper on duty.' } },
      removedCharacterIds: ['ai-split-1'],
      renamedCharacters: { 'ai-split-2': 'Old Rowan' },
      undoneMergeIds: ['char-2'],
      relations: { 'char-1|char-2': { action: 'remove' } },
      updatedAt: 100,
    });

    // Fill standard story analysis cache beyond LRU cap: stale ai-chapter is evicted, ai-corrections is preserved
    const totalEntries = MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK + 3;
    for (let i = 0; i < totalEntries; i += 1) {
      await store.saveStoryAnalysis({
        bookId: 'book-ai',
        sectionIndex: 0,
        characterOffset: i * 100,
        textLength: i * 100,
        characters: SAMPLE_CHARACTERS,
        updatedAt: 500 + i,
      });
    }

    expect(await store.getAiChapterCache('book-ai', 0)).toBeNull();

    // Saving a fresh AI chapter cache entry persists and participates in cascade delete
    await store.saveAiChapterCache({
      bookId: 'book-ai',
      sectionIndex: 1,
      requestKey: 'req-hash-ch1',
      response: {
        provider: 'fixture',
        model: 'fixture-v1',
        source: 'ai',
        speakerSuggestions: [{ quoteId: 'quote-3', speaker: 'Jim Hawkins', characterId: 'char-1', confidence: 'high' }],
        characterSuggestions: [{ characterId: 'char-1', mainName: 'Jim Hawkins', descriptionSoFar: 'Keeps watch at the pier.' }],
      },
      updatedAt: 1000,
    });
    const cachedChapter = await store.getAiChapterCache('book-ai', 1);
    expect(cachedChapter?.requestKey).toBe('req-hash-ch1');
    expect(cachedChapter?.response.speakerSuggestions).toHaveLength(1);

    const savedCorrections = await store.getAiCorrections('book-ai');
    expect(savedCorrections?.descriptions['char-1']).toEqual({
      action: 'edit',
      text: 'Harbor keeper on duty.',
    });
    expect(savedCorrections?.removedCharacterIds).toEqual(['ai-split-1']);
    expect(savedCorrections?.renamedCharacters).toEqual({ 'ai-split-2': 'Old Rowan' });
    expect(savedCorrections?.undoneMergeIds).toEqual(['char-2']);
    expect(savedCorrections?.relations['char-1|char-2']).toEqual({ action: 'remove' });

    // Deleting the book must cascade-delete AI chapter cache and AI corrections
    await store.deleteBook('book-ai');
    expect(await store.getAiChapterCache('book-ai', 1)).toBeNull();
    expect(await store.getAiCorrections('book-ai')).toBeNull();
  });

  it('persists and reloads cached timeline and character relations for offline cache hits', async () => {
    const dbName = 'katha-test-timeline-cache';
    const factory = createMockIdbFactoryV4({
      name: dbName,
      books: [
        {
          id: 'book-timeline',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteLength: 4,
          addedAt: 1000,
          lastOpenedAt: 1000,
        },
      ],
      blobs: [{ id: 'book-timeline', data: new Uint8Array([1, 2, 3, 4]).buffer }],
    });

    const store = createIndexedDbLibraryStore(dbName, factory);
    const charactersWithRelations: readonly WhosWhoCharacter[] = [
      {
        id: 'char-mira',
        mainName: 'Mira Solis',
        aliases: ['Mira'],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 150,
        mentionCount: 5,
        speakingLineCount: 2,
        totalRelationCount: 1,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 150, sectionTitle: 'Chapter 1' },
        relations: [
          {
            targetCharacterId: 'char-rowan',
            targetName: 'Rowan Solis',
            kind: 'explicit',
            label: 'brother',
            count: 2,
            evidenceOffset: 40,
            passage: { sectionIndex: 0, characterOffset: 40, sectionTitle: 'Chapter 1' },
            source: 'rules',
          },
        ],
      },
    ];
    const timeline = {
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          firstAppearances: [
            {
              characterId: 'char-mira',
              name: 'Mira Solis',
              passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
            },
          ],
          mainSpeakers: [
            {
              characterId: 'char-mira',
              name: 'Mira Solis',
              quoteCount: 2,
              passage: { sectionIndex: 0, characterOffset: 24, sectionTitle: 'Chapter 1' },
            },
          ],
          events: [
            {
              text: 'Mira Solis arrived at the harbor pier at dawn.',
              passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
            },
          ],
        },
      ],
    };

    const saved = await store.saveStoryAnalysis({
      bookId: 'book-timeline',
      sectionIndex: 0,
      characterOffset: 200,
      textLength: 200,
      characters: charactersWithRelations,
      timeline,
      updatedAt: 5000,
    });

    expect(saved.characters[0]?.relations).toEqual(charactersWithRelations[0]!.relations);
    expect(saved.timeline).toEqual(timeline);

    // Simulate reload with a fresh store instance against the same IndexedDB factory
    const reloadedStore = createIndexedDbLibraryStore(dbName, factory);
    const loaded = await reloadedStore.getStoryAnalysis('book-timeline', 0, 200);
    expect(loaded).not.toBeNull();
    expect(loaded?.characters).toEqual(charactersWithRelations);
    expect(loaded?.timeline).toEqual(timeline);
  });

  it('invalidates stale version 5 analysis cache records after version bump', async () => {
    expect(ANALYSIS_CACHE_VERSION).toBeGreaterThan(5);

    const dbName = 'katha-test-stale-v5-record';
    const factory = createMockIdbFactoryV4({
      name: dbName,
      books: [
        {
          id: 'book-stale',
          title: 'Harbor of Lanterns',
          authors: ['A. R. Author'],
          fileName: 'harbor-of-lanterns.epub',
          byteLength: 4,
          addedAt: 1000,
          lastOpenedAt: 1000,
        },
      ],
      blobs: [{ id: 'book-stale', data: new Uint8Array([1, 2, 3, 4]).buffer }],
    });

    const store = createIndexedDbLibraryStore(dbName, factory);
    await store.saveStoryAnalysis({
      bookId: 'book-stale',
      sectionIndex: 0,
      characterOffset: 180,
      textLength: 180,
      analysisVersion: 5,
      characters: SAMPLE_CHARACTERS,
      updatedAt: 2000,
    });

    const loaded = await store.getStoryAnalysis('book-stale', 0, 180);
    expect(loaded).toBeNull();
  });

  it('invalidates stale version 6 analysis cache records after version bump to 7', async () => {
    expect(ANALYSIS_CACHE_VERSION).toBe(7);

    const dbName = 'katha-test-stale-v6-record';
    const factory = createMockIdbFactoryV4({
      name: dbName,
      books: [
        {
          id: 'book-stale-v6',
          title: 'Harbor of Lanterns',
          authors: ['A. R. Author'],
          fileName: 'harbor-of-lanterns.epub',
          byteLength: 4,
          addedAt: 1000,
          lastOpenedAt: 1000,
        },
      ],
      blobs: [{ id: 'book-stale-v6', data: new Uint8Array([1, 2, 3, 4]).buffer }],
    });

    const store = createIndexedDbLibraryStore(dbName, factory);
    await store.saveStoryAnalysis({
      bookId: 'book-stale-v6',
      sectionIndex: 0,
      characterOffset: 180,
      textLength: 180,
      analysisVersion: 6,
      characters: SAMPLE_CHARACTERS,
      updatedAt: 2000,
    });

    const loaded = await store.getStoryAnalysis('book-stale-v6', 0, 180);
    expect(loaded).toBeNull();
  });
});
