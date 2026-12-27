import {
  DEFAULT_READING_TYPOGRAPHY,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  type ReadAloudHighlightStyle,
  type ReadingFontFamily,
  type ReadingLayout,
  type ReadingLineHeight,
  type ReadingMargins,
  type ReadingTheme,
  type ReadingTypography,
} from '../renderer/contract';

/** Schema version for persisted reading preferences. */
export const READING_PREFERENCES_VERSION = 1 as const;

/** Single localStorage key reserved for reading preferences (layout, typography, themes, and read-aloud). */
export const READING_PREFERENCES_STORAGE_KEY = 'katha:reading-preferences';

/** Minimum supported read-aloud speech rate multiplier. */
export const READ_ALOUD_RATE_MIN = 0.5;

/** Maximum supported read-aloud speech rate multiplier. */
export const READ_ALOUD_RATE_MAX = 2.0;

/** Default read-aloud speech rate multiplier. */
export const DEFAULT_READ_ALOUD_RATE = 1;

/** Preset read-aloud speech rate multipliers exposed in the reader UI. */
export const READ_ALOUD_RATE_PRESETS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

/** Default preference for announcing image alt text during read-aloud. */
export const DEFAULT_READ_ALOUD_ANNOUNCE_IMAGES = true;

/** Default read-aloud highlight color style. */
export const DEFAULT_READ_ALOUD_HIGHLIGHT_STYLE: ReadAloudHighlightStyle = 'default';

/** Supported read-aloud highlight color styles. */
export const READ_ALOUD_HIGHLIGHT_STYLES: readonly ReadAloudHighlightStyle[] = [
  'default',
  'blue',
  'green',
  'none',
];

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
  readonly readAloudRate?: number;
  readonly readAloudVoiceURI?: string;
  readonly readAloudAnnounceImages?: boolean;
  readonly readAloudHighlightStyle?: ReadAloudHighlightStyle;
}

/** Partial update accepted by `saveReadingPreferences`. Passing `theme: undefined` or `readAloudVoiceURI: undefined` clears the saved value. */
export type ReadingPreferencesUpdate = Partial<
  Omit<
    ReadingPreferences,
    'version' | 'theme' | 'readAloudRate' | 'readAloudVoiceURI' | 'readAloudAnnounceImages' | 'readAloudHighlightStyle'
  >
> & {
  readonly theme?: ReadingTheme | undefined;
  readonly readAloudRate?: number | undefined;
  readonly readAloudVoiceURI?: string | undefined;
  readonly readAloudAnnounceImages?: boolean | undefined;
  readonly readAloudHighlightStyle?: ReadAloudHighlightStyle | undefined;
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

export function isReadAloudRate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= READ_ALOUD_RATE_MIN &&
    value <= READ_ALOUD_RATE_MAX
  );
}

export function normalizeReadAloudRate(value: unknown): number {
  if (!isReadAloudRate(value)) {
    return DEFAULT_READ_ALOUD_RATE;
  }
  return Math.round(value * 100) / 100;
}

export function normalizeReadAloudVoiceURI(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isReadAloudHighlightStyle(value: unknown): value is ReadAloudHighlightStyle {
  return value === 'default' || value === 'blue' || value === 'green' || value === 'none';
}

export function normalizeReadAloudHighlightStyle(value: unknown): ReadAloudHighlightStyle {
  return isReadAloudHighlightStyle(value) ? value : DEFAULT_READ_ALOUD_HIGHLIGHT_STYLE;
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

    const loadedVoiceURI = normalizeReadAloudVoiceURI(record.readAloudVoiceURI);
    return {
      version: READING_PREFERENCES_VERSION,
      layout: isReadingLayout(record.layout) ? record.layout : DEFAULT_READING_PREFERENCES.layout,
      fontFamily: isReadingFontFamily(record.fontFamily) ? record.fontFamily : DEFAULT_READING_PREFERENCES.fontFamily,
      fontSize: isReadingFontSize(record.fontSize) ? record.fontSize : DEFAULT_READING_PREFERENCES.fontSize,
      lineHeight: isReadingLineHeight(record.lineHeight) ? record.lineHeight : DEFAULT_READING_PREFERENCES.lineHeight,
      margins: isReadingMargins(record.margins) ? record.margins : DEFAULT_READING_PREFERENCES.margins,
      ...(record.keepJustified === true ? { keepJustified: true } : {}),
      ...(isReadingTheme(record.theme) ? { theme: record.theme } : {}),
      ...(isReadAloudRate(record.readAloudRate)
        ? { readAloudRate: normalizeReadAloudRate(record.readAloudRate) }
        : {}),
      ...(loadedVoiceURI !== undefined ? { readAloudVoiceURI: loadedVoiceURI } : {}),
      ...(typeof record.readAloudAnnounceImages === 'boolean'
        ? { readAloudAnnounceImages: record.readAloudAnnounceImages }
        : {}),
      ...(isReadAloudHighlightStyle(record.readAloudHighlightStyle)
        ? { readAloudHighlightStyle: record.readAloudHighlightStyle }
        : {}),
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

  const nextReadAloudRate: number | undefined =
    'readAloudRate' in update
      ? isReadAloudRate(update.readAloudRate)
        ? normalizeReadAloudRate(update.readAloudRate)
        : undefined
      : current.readAloudRate;

  const nextReadAloudVoiceURI: string | undefined =
    'readAloudVoiceURI' in update
      ? normalizeReadAloudVoiceURI(update.readAloudVoiceURI)
      : current.readAloudVoiceURI;

  const nextReadAloudAnnounceImages: boolean | undefined =
    'readAloudAnnounceImages' in update
      ? typeof update.readAloudAnnounceImages === 'boolean'
        ? update.readAloudAnnounceImages
        : undefined
      : current.readAloudAnnounceImages;

  const nextReadAloudHighlightStyle: ReadAloudHighlightStyle | undefined =
    'readAloudHighlightStyle' in update
      ? isReadAloudHighlightStyle(update.readAloudHighlightStyle)
        ? update.readAloudHighlightStyle
        : undefined
      : current.readAloudHighlightStyle;

  const nextKeepJustified =
    'keepJustified' in update
      ? update.keepJustified === true
      : current.keepJustified === true;

  const next: ReadingPreferences = {
    version: READING_PREFERENCES_VERSION,
    layout: isReadingLayout(update.layout) ? update.layout : current.layout,
    fontFamily: isReadingFontFamily(update.fontFamily) ? update.fontFamily : current.fontFamily,
    fontSize: isReadingFontSize(update.fontSize) ? update.fontSize : current.fontSize,
    lineHeight: isReadingLineHeight(update.lineHeight) ? update.lineHeight : current.lineHeight,
    margins: isReadingMargins(update.margins) ? update.margins : current.margins,
    ...(nextKeepJustified ? { keepJustified: true } : {}),
    ...(nextTheme !== undefined ? { theme: nextTheme } : {}),
    ...(nextReadAloudRate !== undefined ? { readAloudRate: nextReadAloudRate } : {}),
    ...(nextReadAloudVoiceURI !== undefined ? { readAloudVoiceURI: nextReadAloudVoiceURI } : {}),
    ...(nextReadAloudAnnounceImages !== undefined
      ? { readAloudAnnounceImages: nextReadAloudAnnounceImages }
      : {}),
    ...(nextReadAloudHighlightStyle !== undefined
      ? { readAloudHighlightStyle: nextReadAloudHighlightStyle }
      : {}),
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
