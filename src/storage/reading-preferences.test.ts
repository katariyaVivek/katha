import { describe, expect, it } from 'vitest';
import {
  DEFAULT_READING_PREFERENCES,
  loadExplicitLayoutPreference,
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

  it('persists valid reading themes, preserves theme across partial updates, falls back invalid themes, and clears theme when set to undefined', () => {
    const storage = createMemoryStorage();

    // Legacy v1 record without theme loads with theme: undefined
    storage.setItem(READING_PREFERENCES_STORAGE_KEY, JSON.stringify({ version: 1, layout: 'paginated' }));
    expect(loadReadingPreferences(storage).theme).toBeUndefined();

    // Save sepia theme
    const sepia = saveReadingPreferences({ theme: 'sepia' }, storage);
    expect(sepia.theme).toBe('sepia');
    expect(JSON.parse(storage.data.get(READING_PREFERENCES_STORAGE_KEY)!).theme).toBe('sepia');

    // Partial typography update preserves saved theme
    const afterFontChange = saveReadingPreferences({ fontSize: 120 }, storage);
    expect(afterFontChange.theme).toBe('sepia');
    expect(afterFontChange.fontSize).toBe(120);

    // Switch through remaining themes
    expect(saveReadingPreferences({ theme: 'dark' }, storage).theme).toBe('dark');
    expect(saveReadingPreferences({ theme: 'high-contrast' }, storage).theme).toBe('high-contrast');
    expect(saveReadingPreferences({ theme: 'light' }, storage).theme).toBe('light');

    // Explicitly clearing theme removes it from persisted JSON
    const cleared = saveReadingPreferences({ theme: undefined }, storage);
    expect(cleared.theme).toBeUndefined();
    expect('theme' in JSON.parse(storage.data.get(READING_PREFERENCES_STORAGE_KEY)!)).toBe(false);

    // Invalid theme falls back to undefined without discarding valid fields
    storage.setItem(
      READING_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ version: 1, layout: 'paginated', fontFamily: 'serif', theme: 'neon' }),
    );
    const loaded = loadReadingPreferences(storage);
    expect(loaded.layout).toBe('paginated');
    expect(loaded.fontFamily).toBe('serif');
    expect(loaded.theme).toBeUndefined();
  });

  it('distinguishes explicit layout preferences from implicit defaults via loadExplicitLayoutPreference', () => {
    const storage = createMemoryStorage();
    expect(loadExplicitLayoutPreference(null)).toBeUndefined();
    expect(loadExplicitLayoutPreference(storage)).toBeUndefined();

    // Saving only typography/theme without an explicit layout keeps explicit layout undefined
    saveReadingPreferences({ fontSize: 120, theme: 'sepia' }, storage);
    expect(loadExplicitLayoutPreference(storage)).toBeUndefined();
    expect(loadReadingPreferences(storage).layout).toBe('scrolled');

    // Explicitly saving layout records it as explicit
    saveReadingPreferences({ layout: 'paginated' }, storage);
    expect(loadExplicitLayoutPreference(storage)).toBe('paginated');

    // Subsequent non-layout updates preserve the explicit layout
    saveReadingPreferences({ fontFamily: 'serif' }, storage);
    expect(loadExplicitLayoutPreference(storage)).toBe('paginated');

    // Switching explicitly back to scrolled still marks layout as explicit
    saveReadingPreferences({ layout: 'scrolled' }, storage);
    expect(loadExplicitLayoutPreference(storage)).toBe('scrolled');

    // Legacy v1 record without layoutExplicit flag is treated as explicit
    const legacyStorage = createMemoryStorage({
      [READING_PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: 1, layout: 'paginated' }),
    });
    expect(loadExplicitLayoutPreference(legacyStorage)).toBe('paginated');
  });

  it('persists keepJustified when enabled and clears it when disabled', () => {
    const storage = createMemoryStorage();
    expect(loadReadingPreferences(storage).keepJustified).toBeUndefined();

    const enabled = saveReadingPreferences({ keepJustified: true }, storage);
    expect(enabled.keepJustified).toBe(true);
    expect(loadReadingPreferences(storage).keepJustified).toBe(true);

    // Preserved across unrelated updates
    saveReadingPreferences({ fontSize: 120 }, storage);
    expect(loadReadingPreferences(storage).keepJustified).toBe(true);

    // Cleared when disabled
    const disabled = saveReadingPreferences({ keepJustified: false }, storage);
    expect(disabled.keepJustified).toBeUndefined();
    expect(loadReadingPreferences(storage).keepJustified).toBeUndefined();
  });

  it('persists readAloudRate and readAloudVoiceURI, validates bounds, preserves across updates, and clears cleanly', () => {
    const storage = createMemoryStorage();

    // Save read-aloud rate and voice
    const saved = saveReadingPreferences(
      { readAloudRate: 1.5, readAloudVoiceURI: 'voice-fr-FR' },
      storage,
    );
    expect(saved.readAloudRate).toBe(1.5);
    expect(saved.readAloudVoiceURI).toBe('voice-fr-FR');
    expect(loadReadingPreferences(storage).readAloudRate).toBe(1.5);
    expect(loadReadingPreferences(storage).readAloudVoiceURI).toBe('voice-fr-FR');

    // Unrelated updates preserve read-aloud settings
    const afterTheme = saveReadingPreferences({ theme: 'dark' }, storage);
    expect(afterTheme.readAloudRate).toBe(1.5);
    expect(afterTheme.readAloudVoiceURI).toBe('voice-fr-FR');

    // Clearing voiceURI via empty string or undefined removes it from persisted JSON
    const clearedVoice = saveReadingPreferences({ readAloudVoiceURI: '' }, storage);
    expect(clearedVoice.readAloudVoiceURI).toBeUndefined();
    expect(clearedVoice.readAloudRate).toBe(1.5);
    expect('readAloudVoiceURI' in JSON.parse(storage.data.get(READING_PREFERENCES_STORAGE_KEY)!)).toBe(false);

    // Invalid stored values fall back cleanly without discarding valid fields
    storage.setItem(
      READING_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        layout: 'paginated',
        readAloudRate: 5,
        readAloudVoiceURI: '   ',
      }),
    );
    const loaded = loadReadingPreferences(storage);
    expect(loaded.layout).toBe('paginated');
    expect(loaded.readAloudRate).toBeUndefined();
    expect(loaded.readAloudVoiceURI).toBeUndefined();
  });
});
