import { describe, expect, it } from 'vitest';
import {
  DEFAULT_READING_PREFERENCES,
  loadReadingPreferences,
  READING_PREFERENCES_STORAGE_KEY,
  READING_PREFERENCES_VERSION,
  saveReadingPreferences,
  type PreferencesStorageLike,
} from './reading-preferences';

function createMemoryStorage(initial?: Record<string, string>): PreferencesStorageLike & {
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

describe('reading-preferences storage', () => {
  it('returns default scrolled preferences with default typography when storage is empty or null', () => {
    expect(loadReadingPreferences(null)).toEqual(DEFAULT_READING_PREFERENCES);
    expect(loadReadingPreferences(createMemoryStorage())).toEqual({
      version: READING_PREFERENCES_VERSION,
      layout: 'scrolled',
      fontFamily: 'publisher',
      fontSize: 100,
      lineHeight: 'normal',
      margins: 'normal',
    });
  });

  it('writes and reads valid versioned layout and typography preferences under a single key', () => {
    const storage = createMemoryStorage();
    const saved = saveReadingPreferences({ layout: 'paginated' }, storage);

    expect(saved).toEqual({
      ...DEFAULT_READING_PREFERENCES,
      layout: 'paginated',
    });
    expect(storage.data.size).toBe(1);
    expect(JSON.parse(storage.data.get(READING_PREFERENCES_STORAGE_KEY)!)).toEqual({
      version: 1,
      layout: 'paginated',
      fontFamily: 'publisher',
      fontSize: 100,
      lineHeight: 'normal',
      margins: 'normal',
    });
    expect(loadReadingPreferences(storage)).toEqual(saved);

    const withTypography = saveReadingPreferences(
      { fontFamily: 'sans-serif', fontSize: 130, lineHeight: 'relaxed', margins: 'wide' },
      storage,
    );
    expect(withTypography).toEqual({
      version: 1,
      layout: 'paginated',
      fontFamily: 'sans-serif',
      fontSize: 130,
      lineHeight: 'relaxed',
      margins: 'wide',
    });
    expect(loadReadingPreferences(storage)).toEqual(withTypography);

    const switchedBack = saveReadingPreferences({ layout: 'scrolled' }, storage);
    expect(switchedBack).toEqual({
      version: 1,
      layout: 'scrolled',
      fontFamily: 'sans-serif',
      fontSize: 130,
      lineHeight: 'relaxed',
      margins: 'wide',
    });
    expect(loadReadingPreferences(storage)).toEqual(switchedBack);
  });

  it('migrates legacy v1 layout-only records cleanly with default typography values', () => {
    const legacyStorage = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: 1, layout: 'paginated' }),
    });
    expect(loadReadingPreferences(legacyStorage)).toEqual({
      version: 1,
      layout: 'paginated',
      fontFamily: 'publisher',
      fontSize: 100,
      lineHeight: 'normal',
      margins: 'normal',
    });
  });

  it('falls back to default when stored JSON is corrupted or malformed', () => {
    const invalidJson = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: '{not-valid-json',
    });
    expect(loadReadingPreferences(invalidJson)).toEqual(DEFAULT_READING_PREFERENCES);

    const primitiveJson = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: '"paginated"',
    });
    expect(loadReadingPreferences(primitiveJson)).toEqual(DEFAULT_READING_PREFERENCES);
  });

  it('falls back to default for unknown version and falls back invalid fields individually', () => {
    const unknownVersion = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: 99, layout: 'paginated', fontSize: 140 }),
    });
    expect(loadReadingPreferences(unknownVersion)).toEqual(DEFAULT_READING_PREFERENCES);

    const unknownLayout = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: 1, layout: 'columns' }),
    });
    expect(loadReadingPreferences(unknownLayout)).toEqual(DEFAULT_READING_PREFERENCES);

    const partiallyInvalid = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: JSON.stringify({
        version: 1,
        layout: 'paginated',
        fontFamily: 'comic-sans',
        fontSize: 250,
        lineHeight: 'wide',
        margins: 'huge',
      }),
    });
    expect(loadReadingPreferences(partiallyInvalid)).toEqual({
      version: 1,
      layout: 'paginated',
      fontFamily: 'publisher',
      fontSize: 100,
      lineHeight: 'wide',
      margins: 'normal',
    });

    const lowAndNonIntegerSize = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: JSON.stringify({
        version: 1,
        layout: 'scrolled',
        fontFamily: 'monospace',
        fontSize: 70,
        lineHeight: 'compact',
        margins: 'narrow',
      }),
    });
    expect(loadReadingPreferences(lowAndNonIntegerSize)).toEqual({
      version: 1,
      layout: 'scrolled',
      fontFamily: 'monospace',
      fontSize: 100,
      lineHeight: 'compact',
      margins: 'narrow',
    });

    const fractionalSize = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: JSON.stringify({
        version: 1,
        layout: 'scrolled',
        fontSize: 120.5,
      }),
    });
    expect(loadReadingPreferences(fractionalSize).fontSize).toBe(100);
  });

  it('falls back cleanly without throwing when storage getItem or setItem throws', () => {
    const throwingStorage: PreferencesStorageLike = {
      getItem(): string | null {
        throw new DOMException('Blocked by privacy policy', 'SecurityError');
      },
      setItem(): void {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };

    expect(loadReadingPreferences(throwingStorage)).toEqual(DEFAULT_READING_PREFERENCES);
    expect(saveReadingPreferences({ layout: 'paginated', fontFamily: 'serif' }, throwingStorage)).toEqual({
      ...DEFAULT_READING_PREFERENCES,
      layout: 'paginated',
      fontFamily: 'serif',
    });
  });
});
