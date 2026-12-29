import { DEFAULT_LIBRARY_STORAGE_LIMITS } from './library-db';

/** Prefix for per-book media overlay playback fragment keys in localStorage. */
export const MEDIA_OVERLAY_STORAGE_KEY_PREFIX = 'katha:media-overlay:';

/** Maximum allowed length (in UTF-16 code units) for persisted media overlay fragments. */
export const MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH = 512;

/**
 * Maximum raw (possibly percent-encoded) fragment length inspected before slicing or
 * calling `decodeURIComponent`, preventing huge SMIL fragments from allocating large strings.
 */
export const MAX_MEDIA_OVERLAY_RAW_FRAGMENT_LENGTH = MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH * 3;

/** Maximum number of per-book media overlay keys kept in localStorage. */
export const MAX_MEDIA_OVERLAY_ENTRIES = DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookCount;

/** Minimal Storage subset needed to read, write, evict, and prune media overlay keys. */
export interface MediaOverlayStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export interface SaveMediaOverlayFragmentOptions {
  readonly updatedAt?: number;
  readonly maxEntries?: number;
  readonly storage?: MediaOverlayStorageLike | null;
}

interface ParsedMediaOverlayEntry {
  readonly sectionIndex: number;
  readonly fragment: string;
  readonly updatedAt: number;
}

function resolveStorage(storage?: MediaOverlayStorageLike | null): MediaOverlayStorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function getMediaOverlayStorageKey(bookId: string): string {
  return `${MEDIA_OVERLAY_STORAGE_KEY_PREFIX}${bookId}`;
}

/**
 * Returns `fragment` when it is a non-empty string within `MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH`,
 * or `undefined` otherwise so oversized fragments are dropped rather than truncated.
 */
export function normalizeMediaOverlayFragment(fragment: unknown): string | undefined {
  if (typeof fragment !== 'string' || fragment.length === 0 || fragment.length > MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH) {
    return undefined;
  }
  return fragment;
}

/**
 * Extracts and decodes the `#fragment` portion of an href while rejecting oversized
 * raw fragments before slicing or calling `decodeURIComponent`.
 */
export function extractHrefFragment(href: string | null | undefined): string | undefined {
  if (!href) {
    return undefined;
  }
  const hashIdx = href.indexOf('#');
  if (hashIdx === -1) {
    return undefined;
  }
  const rawLength = href.length - (hashIdx + 1);
  if (rawLength <= 0 || rawLength > MAX_MEDIA_OVERLAY_RAW_FRAGMENT_LENGTH) {
    return undefined;
  }
  const raw = href.slice(hashIdx + 1).trim();
  if (!raw) {
    return undefined;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  return normalizeMediaOverlayFragment(decoded);
}

function parseMediaOverlayEntry(raw: string): ParsedMediaOverlayEntry | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    if (
      typeof rec.sectionIndex !== 'number' ||
      !Number.isInteger(rec.sectionIndex) ||
      rec.sectionIndex < 0
    ) {
      return null;
    }
    const fragment = normalizeMediaOverlayFragment(rec.fragment);
    if (!fragment) {
      return null;
    }
    let updatedAt = 0;
    if (rec.updatedAt !== undefined) {
      if (typeof rec.updatedAt !== 'number' || !Number.isFinite(rec.updatedAt) || rec.updatedAt < 0) {
        return null;
      }
      updatedAt = rec.updatedAt;
    }
    return {
      sectionIndex: rec.sectionIndex,
      fragment,
      updatedAt,
    };
  } catch {
    return null;
  }
}

function listMediaOverlayKeys(target: MediaOverlayStorageLike): string[] | null {
  if (typeof target.length !== 'number' || typeof target.key !== 'function') {
    return null;
  }
  try {
    const keys: string[] = [];
    const total = target.length;
    for (let i = 0; i < total; i += 1) {
      const k = target.key(i);
      if (typeof k === 'string' && k.startsWith(MEDIA_OVERLAY_STORAGE_KEY_PREFIX)) {
        keys.push(k);
      }
    }
    return keys;
  } catch {
    return null;
  }
}

function safeRemoveKey(target: MediaOverlayStorageLike, key: string): void {
  if (typeof target.removeItem !== 'function') {
    return;
  }
  try {
    target.removeItem(key);
  } catch {
    // Ignore storage unavailability errors
  }
}

/**
 * Persists a validated media overlay fragment for `bookId`, evicting the oldest entries
 * when the total number of `katha:media-overlay:*` keys would exceed `maxEntries`.
 * Returns `true` when the fragment was accepted and written, or `false` if dropped or failed.
 */
export function saveMediaOverlayFragment(
  bookId: string | null,
  sectionIndex: number,
  fragment: string,
  options: SaveMediaOverlayFragmentOptions = {},
): boolean {
  if (
    !bookId ||
    typeof sectionIndex !== 'number' ||
    !Number.isInteger(sectionIndex) ||
    sectionIndex < 0
  ) {
    return false;
  }
  const safeFragment = normalizeMediaOverlayFragment(fragment);
  if (!safeFragment) {
    return false;
  }
  const target = resolveStorage(options.storage);
  if (!target) {
    return false;
  }

  const targetKey = getMediaOverlayStorageKey(bookId);
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? MAX_MEDIA_OVERLAY_ENTRIES));
  const updatedAt =
    typeof options.updatedAt === 'number' && Number.isFinite(options.updatedAt) && options.updatedAt >= 0
      ? options.updatedAt
      : Date.now();

  const existingKeys = listMediaOverlayKeys(target);
  if (existingKeys && typeof target.removeItem === 'function') {
    const validOtherEntries: { key: string; updatedAt: number; idx: number }[] = [];
    for (let i = 0; i < existingKeys.length; i += 1) {
      const key = existingKeys[i]!;
      if (key === targetKey) {
        continue;
      }
      let raw: string | null = null;
      try {
        raw = target.getItem(key);
      } catch {
        continue;
      }
      if (raw === null) {
        continue;
      }
      const parsed = parseMediaOverlayEntry(raw);
      if (!parsed) {
        safeRemoveKey(target, key);
        continue;
      }
      validOtherEntries.push({ key, updatedAt: parsed.updatedAt, idx: i });
    }

    if (validOtherEntries.length >= maxEntries) {
      validOtherEntries.sort((a, b) => a.updatedAt - b.updatedAt || a.idx - b.idx);
      const evictCount = validOtherEntries.length - (maxEntries - 1);
      for (let i = 0; i < evictCount; i += 1) {
        safeRemoveKey(target, validOtherEntries[i]!.key);
      }
    }
  }

  try {
    target.setItem(
      targetKey,
      JSON.stringify({
        sectionIndex,
        fragment: safeFragment,
        updatedAt,
      }),
    );
    return true;
  } catch {
    // Ignore storage quota / private mode errors
    return false;
  }
}

/**
 * Loads the persisted media overlay fragment for `bookId` if it matches `sectionIndex`.
 * Deletes corrupt or oversized entries on read.
 */
export function loadMediaOverlayFragment(
  bookId: string | null,
  sectionIndex: number,
  storage?: MediaOverlayStorageLike | null,
): string | undefined {
  if (!bookId) {
    return undefined;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return undefined;
  }

  const key = getMediaOverlayStorageKey(bookId);
  let raw: string | null;
  try {
    raw = target.getItem(key);
  } catch {
    return undefined;
  }
  if (raw === null) {
    return undefined;
  }

  const parsed = parseMediaOverlayEntry(raw);
  if (!parsed) {
    safeRemoveKey(target, key);
    return undefined;
  }
  if (parsed.sectionIndex === sectionIndex) {
    return parsed.fragment;
  }
  return undefined;
}

/**
 * Removes the persisted media overlay fragment key for `bookId`.
 */
export function removeMediaOverlayFragment(
  bookId: string | null,
  storage?: MediaOverlayStorageLike | null,
): void {
  if (!bookId) {
    return;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return;
  }
  safeRemoveKey(target, getMediaOverlayStorageKey(bookId));
}

/**
 * Prunes `katha:media-overlay:*` keys whose book ID is absent from `existingBookIds`
 * or whose stored payload is malformed or oversized.
 */
export function pruneOrphanedMediaOverlayFragments(
  existingBookIds: ReadonlySet<string>,
  storage?: MediaOverlayStorageLike | null,
): number {
  const target = resolveStorage(storage);
  if (!target || typeof target.removeItem !== 'function') {
    return 0;
  }
  const keys = listMediaOverlayKeys(target);
  if (!keys) {
    return 0;
  }

  let removed = 0;
  for (const key of keys) {
    const bookId = key.slice(MEDIA_OVERLAY_STORAGE_KEY_PREFIX.length);
    if (!bookId || !existingBookIds.has(bookId)) {
      safeRemoveKey(target, key);
      removed += 1;
      continue;
    }
    let raw: string | null = null;
    try {
      raw = target.getItem(key);
    } catch {
      continue;
    }
    if (raw === null || !parseMediaOverlayEntry(raw)) {
      safeRemoveKey(target, key);
      removed += 1;
    }
  }
  return removed;
}
