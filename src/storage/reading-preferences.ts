import type { ReadingLayout } from '../renderer/contract';

/** Schema version for persisted reading preferences. */
export const READING_PREFERENCES_VERSION = 1 as const;

/** Single localStorage key reserved for reading preferences (layout, and later typography/themes). */
export const READING_PREFERENCES_STORAGE_KEY = 'katha:reading-preferences';

/** Minimal Storage subset needed to read and write preferences. */
export interface PreferencesStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Versioned reading preferences persisted in browser localStorage. */
export interface ReadingPreferences {
  readonly version: typeof READING_PREFERENCES_VERSION;
  readonly layout: ReadingLayout;
}

export const DEFAULT_READING_PREFERENCES: ReadingPreferences = {
  version: READING_PREFERENCES_VERSION,
  layout: 'scrolled',
};

function isReadingLayout(value: unknown): value is ReadingLayout {
  return value === 'scrolled' || value === 'paginated';
}

function resolveStorage(storage?: PreferencesStorageLike | null): PreferencesStorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Loads reading preferences from localStorage, falling back cleanly to defaults
 * when storage is unavailable, throws, or contains invalid/unknown data.
 */
export function loadReadingPreferences(storage?: PreferencesStorageLike | null): ReadingPreferences {
  const target = resolveStorage(storage);
  if (!target) {
    return { ...DEFAULT_READING_PREFERENCES };
  }

  let raw: string | null;
  try {
    raw = target.getItem(READING_PREFERENCES_STORAGE_KEY);
  } catch {
    return { ...DEFAULT_READING_PREFERENCES };
  }

  if (!raw) {
    return { ...DEFAULT_READING_PREFERENCES };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_READING_PREFERENCES };
    }

    const record = parsed as Record<string, unknown>;
    if (record.version !== READING_PREFERENCES_VERSION) {
      return { ...DEFAULT_READING_PREFERENCES };
    }

    if (!isReadingLayout(record.layout)) {
      return { ...DEFAULT_READING_PREFERENCES };
    }

    return {
      version: READING_PREFERENCES_VERSION,
      layout: record.layout,
    };
  } catch {
    return { ...DEFAULT_READING_PREFERENCES };
  }
}

/**
 * Persists reading preferences to localStorage under a single versioned key.
 * Falls back gracefully without throwing when storage is unavailable or blocked.
 */
export function saveReadingPreferences(
  update: Partial<Pick<ReadingPreferences, 'layout'>>,
  storage?: PreferencesStorageLike | null,
): ReadingPreferences {
  const current = loadReadingPreferences(storage);
  const nextLayout: ReadingLayout = isReadingLayout(update.layout) ? update.layout : current.layout;
  const next: ReadingPreferences = {
    version: READING_PREFERENCES_VERSION,
    layout: nextLayout,
  };

  const target = resolveStorage(storage);
  if (target) {
    try {
      target.setItem(READING_PREFERENCES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage write errors (e.g. private browsing or quota exceeded)
    }
  }

  return next;
}
