import {
  DEFAULT_READING_TYPOGRAPHY,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  type ReadingFontFamily,
  type ReadingLayout,
  type ReadingLineHeight,
  type ReadingMargins,
  type ReadingTheme,
  type ReadingTypography,
} from '../renderer/contract';

/** Schema version for persisted reading preferences. */
export const READING_PREFERENCES_VERSION = 1 as const;

/** Single localStorage key reserved for reading preferences (layout, typography, and themes). */
export const READING_PREFERENCES_STORAGE_KEY = 'katha:reading-preferences';

/** Minimal Storage subset needed to read and write preferences. */
export interface PreferencesStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Versioned reading preferences persisted in browser localStorage. */
export interface ReadingPreferences extends ReadingTypography {
  readonly version: typeof READING_PREFERENCES_VERSION;
  readonly layout: ReadingLayout;
  readonly theme?: ReadingTheme;
}

/** Partial update accepted by `saveReadingPreferences`. Passing `theme: undefined` clears the saved theme. */
export type ReadingPreferencesUpdate = Partial<Omit<ReadingPreferences, 'version' | 'theme'>> & {
  readonly theme?: ReadingTheme | undefined;
};

export const DEFAULT_READING_PREFERENCES: ReadingPreferences = {
  version: READING_PREFERENCES_VERSION,
  layout: 'scrolled',
  ...DEFAULT_READING_TYPOGRAPHY,
};

function isReadingLayout(value: unknown): value is ReadingLayout {
  return value === 'scrolled' || value === 'paginated';
}

export function isReadingFontFamily(value: unknown): value is ReadingFontFamily {
  return value === 'publisher' || value === 'serif' || value === 'sans-serif' || value === 'monospace';
}

export function isReadingFontSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= FONT_SIZE_MIN && value <= FONT_SIZE_MAX;
}

export function isReadingLineHeight(value: unknown): value is ReadingLineHeight {
  return value === 'compact' || value === 'normal' || value === 'relaxed' || value === 'wide';
}

export function isReadingMargins(value: unknown): value is ReadingMargins {
  return value === 'narrow' || value === 'normal' || value === 'wide';
}

export function isReadingTheme(value: unknown): value is ReadingTheme {
  return value === 'light' || value === 'sepia' || value === 'dark' || value === 'high-contrast';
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
 *
 * Legacy v1 records containing only `{ version: 1, layout }` load with default
 * typography values, and invalid individual fields fall back independently.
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

    return {
      version: READING_PREFERENCES_VERSION,
      layout: isReadingLayout(record.layout) ? record.layout : DEFAULT_READING_PREFERENCES.layout,
      fontFamily: isReadingFontFamily(record.fontFamily) ? record.fontFamily : DEFAULT_READING_PREFERENCES.fontFamily,
      fontSize: isReadingFontSize(record.fontSize) ? record.fontSize : DEFAULT_READING_PREFERENCES.fontSize,
      lineHeight: isReadingLineHeight(record.lineHeight) ? record.lineHeight : DEFAULT_READING_PREFERENCES.lineHeight,
      margins: isReadingMargins(record.margins) ? record.margins : DEFAULT_READING_PREFERENCES.margins,
      ...(isReadingTheme(record.theme) ? { theme: record.theme } : {}),
    };
  } catch {
    return { ...DEFAULT_READING_PREFERENCES };
  }
}

/**
 * Returns the user's explicitly saved layout preference if present in localStorage,
 * or `undefined` when no explicit layout override has been saved (so package-level
 * `rendition:flow` metadata can be honored).
 *
 * Legacy v1 records with a valid `layout` and no `layoutExplicit` flag are treated
 * as explicit overrides for backward compatibility.
 */
export function loadExplicitLayoutPreference(storage?: PreferencesStorageLike | null): ReadingLayout | undefined {
  const target = resolveStorage(storage);
  if (!target) {
    return undefined;
  }

  let raw: string | null;
  try {
    raw = target.getItem(READING_PREFERENCES_STORAGE_KEY);
  } catch {
    return undefined;
  }

  if (!raw) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return undefined;
    }

    const record = parsed as Record<string, unknown>;
    if (record.version !== READING_PREFERENCES_VERSION) {
      return undefined;
    }
    if (record.layoutExplicit === false) {
      return undefined;
    }
    return isReadingLayout(record.layout) ? record.layout : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Persists reading preferences to localStorage under a single versioned key.
 * Falls back gracefully without throwing when storage is unavailable or blocked.
 */
export function saveReadingPreferences(
  update: ReadingPreferencesUpdate,
  storage?: PreferencesStorageLike | null,
): ReadingPreferences {
  const current = loadReadingPreferences(storage);
  const hadExplicitLayout = loadExplicitLayoutPreference(storage) !== undefined;
  const isExplicitLayoutUpdate = 'layout' in update && isReadingLayout(update.layout);
  const hasExplicitLayout = isExplicitLayoutUpdate || hadExplicitLayout;

  const nextTheme: ReadingTheme | undefined =
    'theme' in update
      ? isReadingTheme(update.theme)
        ? update.theme
        : undefined
      : current.theme;

  const next: ReadingPreferences = {
    version: READING_PREFERENCES_VERSION,
    layout: isReadingLayout(update.layout) ? update.layout : current.layout,
    fontFamily: isReadingFontFamily(update.fontFamily) ? update.fontFamily : current.fontFamily,
    fontSize: isReadingFontSize(update.fontSize) ? update.fontSize : current.fontSize,
    lineHeight: isReadingLineHeight(update.lineHeight) ? update.lineHeight : current.lineHeight,
    margins: isReadingMargins(update.margins) ? update.margins : current.margins,
    ...(nextTheme !== undefined ? { theme: nextTheme } : {}),
  };

  const target = resolveStorage(storage);
  if (target) {
    try {
      const serialized = hasExplicitLayout ? next : { ...next, layoutExplicit: false };
      target.setItem(READING_PREFERENCES_STORAGE_KEY, JSON.stringify(serialized));
    } catch {
      // Ignore storage write errors (e.g. private browsing or quota exceeded)
    }
  }

  return next;
}
