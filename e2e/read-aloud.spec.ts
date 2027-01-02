import type { Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { assertKeyboardTabTraversal, runAxeScan } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';
import { closeReadingSettings, openReadingSettings, selectReadingLayout, toggleReadAloud } from './toolbar-helpers';

interface StubVoiceDescriptor {
  readonly voiceURI: string;
  readonly name: string;
  readonly lang: string;
  readonly localService?: boolean;
  readonly default?: boolean;
}

interface SpeechUtteranceRecord {
  readonly text: string;
  readonly lang: string;
  readonly rate: number;
  readonly voiceURI: string | null;
}

interface SpeechStubSnapshot {
  readonly spoken: readonly { readonly text: string; readonly lang: string }[];
  readonly utterances: readonly SpeechUtteranceRecord[];
  readonly events: readonly string[];
  readonly hasActive: boolean;
}

interface MediaSessionStubSnapshot {
  readonly playbackState: string;
  readonly metadata: { readonly title: string; readonly artist: string; readonly album: string } | null;
  readonly actions: readonly string[];
}

const DEFAULT_STUB_VOICES: readonly StubVoiceDescriptor[] = [
  { voiceURI: 'voice-en-us', name: 'English US', lang: 'en-US', localService: true, default: true },
  { voiceURI: 'voice-fr-fr', name: 'French France', lang: 'fr-FR', localService: true, default: false },
  { voiceURI: 'voice-de-de', name: 'German Germany', lang: 'de-DE', localService: true, default: false },
];

function createReadAloudEpub(options?: {
  readonly id?: string;
  readonly title?: string;
  readonly lang?: string;
  readonly ch1Body?: string;
  readonly ch2Body?: string;
}): Buffer {
  const id = options?.id ?? 'urn:uuid:77777777-1111-4222-8333-444444444444';
  const title = options?.title ?? 'The Harbor Signals';
  const lang = options?.lang ?? 'en';
  const ch1Body =
    options?.ch1Body ??
    '<p>First sentence on the pier. Second sentence by the lighthouse! Third sentence before the storm?</p>';
  const ch2Body =
    options?.ch2Body ?? '<p>Fourth sentence in the harbor. Fifth sentence along the seawall.</p>';

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${id}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>${lang}</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Morning Watch</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: Evening Bell</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="${lang}">
  <head><title>Chapter 1: Morning Watch</title></head>
  <body>
    ${ch1Body}
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="${lang}">
  <head><title>Chapter 2: Evening Bell</title></head>
  <body>
    ${ch2Body}
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
  ]);
}

async function installDeterministicSpeechStub(
  page: Page,
  voices: readonly StubVoiceDescriptor[] = DEFAULT_STUB_VOICES,
): Promise<void> {
  await page.addInitScript((initialVoices: readonly StubVoiceDescriptor[]) => {
    const spoken: Array<{ text: string; lang: string }> = [];
    const utterances: Array<{ text: string; lang: string; rate: number; voiceURI: string | null }> = [];
    const events: string[] = [];
    const voiceList = initialVoices.map((v) => ({
      voiceURI: v.voiceURI,
      name: v.name,
      lang: v.lang,
      localService: v.localService ?? true,
      default: v.default ?? false,
    }));
    const listeners = new Set<() => void>();

    let activeUtterance: {
      text: string;
      lang: string;
      rate: number;
      voice: { voiceURI: string; name: string; lang: string } | null;
      onend: ((ev: Event) => void) | null;
      onerror: ((ev: Event) => void) | null;
      onboundary: ((ev: Event) => void) | null;
    } | null = null;

    class StubSpeechSynthesisUtterance {
      text: string;
      lang = '';
      rate = 1;
      voice: { voiceURI: string; name: string; lang: string } | null = null;
      onend: ((ev: Event) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onboundary: ((ev: Event) => void) | null = null;
      constructor(text = '') {
        this.text = text;
      }
    }

    const stubSynthesis = {
      speak(utterance: StubSpeechSynthesisUtterance) {
        activeUtterance = utterance;
        spoken.push({ text: utterance.text, lang: utterance.lang });
        utterances.push({
          text: utterance.text,
          lang: utterance.lang,
          rate: utterance.rate,
          voiceURI: utterance.voice?.voiceURI ?? null,
        });
        events.push(`speak:${utterance.text}`);
      },
      pause() {
        events.push('pause');
      },
      resume() {
        events.push('resume');
      },
      cancel() {
        events.push('cancel');
        activeUtterance = null;
      },
      getVoices() {
        return [...voiceList];
      },
      addEventListener(type: string, listener: () => void) {
        if (type === 'voiceschanged') {
          listeners.add(listener);
        }
      },
      removeEventListener(type: string, listener: () => void) {
        if (type === 'voiceschanged') {
          listeners.delete(listener);
        }
      },
    };

    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      writable: true,
      value: StubSpeechSynthesisUtterance,
    });
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      writable: true,
      value: stubSynthesis,
    });
    (window as unknown as Record<string, unknown>).__kathaSpeechStub = {
      getSnapshot() {
        return {
          spoken: [...spoken],
          utterances: [...utterances],
          events: [...events],
          hasActive: activeUtterance !== null,
        };
      },
      finishCurrent() {
        const current = activeUtterance;
        if (!current) return false;
        activeUtterance = null;
        current.onend?.(new Event('end'));
        return true;
      },
      triggerBoundary(charIndex: number, charLength?: number, name = 'word') {
        const current = activeUtterance;
        if (!current) return false;
        const ev = new Event('boundary') as Event & {
          charIndex: number;
          charLength?: number;
          name: string;
        };
        ev.charIndex = charIndex;
        if (typeof charLength === 'number') {
          ev.charLength = charLength;
        }
        ev.name = name;
        current.onboundary?.(ev);
        return true;
      },
    };
  }, voices);
}

async function installMediaSessionStub(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const handlers = new Map<string, () => void>();
    let currentPlaybackState = 'none';
    let currentMetadata: { title: string; artist: string; album: string } | null = null;

    class StubMediaMetadata {
      title: string;
      artist: string;
      album: string;
      constructor(init: { title?: string; artist?: string; album?: string } = {}) {
        this.title = init.title ?? '';
        this.artist = init.artist ?? '';
        this.album = init.album ?? '';
      }
    }

    const stubMediaSession = {
      get playbackState() {
        return currentPlaybackState;
      },
      set playbackState(value: string) {
        currentPlaybackState = value;
      },
      get metadata() {
        return currentMetadata;
      },
      set metadata(value: { title: string; artist: string; album: string } | null) {
        currentMetadata = value
          ? { title: value.title ?? '', artist: value.artist ?? '', album: value.album ?? '' }
          : null;
      },
      setActionHandler(action: string, handler: (() => void) | null) {
        if (handler) {
          handlers.set(action, handler);
        } else {
          handlers.delete(action);
        }
      },
    };

    Object.defineProperty(window, 'MediaMetadata', {
      configurable: true,
      writable: true,
      value: StubMediaMetadata,
    });
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: stubMediaSession,
    });
    (window as unknown as Record<string, unknown>).__kathaMediaSessionStub = {
      getSnapshot() {
        return {
          playbackState: currentPlaybackState,
          metadata: currentMetadata ? { ...currentMetadata } : null,
          actions: Array.from(handlers.keys()),
        };
      },
      trigger(action: string) {
        const handler = handlers.get(action);
        if (!handler) return false;
        handler();
        return true;
      },
    };
  });
}

async function installUnsupportedSpeechStub(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      writable: true,
      value: undefined,
    });
  });
}

async function getSpeechStubSnapshot(page: Page): Promise<SpeechStubSnapshot> {
  return page.evaluate(() => {
    const stub = (window as unknown as { __kathaSpeechStub: { getSnapshot(): SpeechStubSnapshot } })
      .__kathaSpeechStub;
    return stub.getSnapshot();
  });
}

async function finishCurrentUtterance(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const stub = (window as unknown as { __kathaSpeechStub: { finishCurrent(): boolean } })
      .__kathaSpeechStub;
    return stub.finishCurrent();
  });
}

async function triggerWordBoundary(
  page: Page,
  charIndex: number,
  charLength?: number,
  name = 'word',
): Promise<boolean> {
  return page.evaluate(
    ([idx, len, boundaryName]) => {
      const stub = (
        window as unknown as {
          __kathaSpeechStub: { triggerBoundary(i: number, l?: number, n?: string): boolean };
        }
      ).__kathaSpeechStub;
      return stub.triggerBoundary(idx, len, boundaryName);
    },
    [charIndex, charLength, name] as const,
  );
}

async function getMediaSessionSnapshot(page: Page): Promise<MediaSessionStubSnapshot> {
  return page.evaluate(() => {
    const stub = (
      window as unknown as { __kathaMediaSessionStub: { getSnapshot(): MediaSessionStubSnapshot } }
    ).__kathaMediaSessionStub;
    return stub.getSnapshot();
  });
}

async function triggerMediaSessionAction(page: Page, action: string): Promise<boolean> {
  return page.evaluate((act) => {
    const stub = (window as unknown as { __kathaMediaSessionStub: { trigger(a: string): boolean } })
      .__kathaMediaSessionStub;
    return stub.trigger(act);
  }, action);
}

async function openReadAloudBook(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name: 'harbor-signals.epub',
    mimeType: 'application/epub+zip',
    buffer: createReadAloudEpub(),
  });
  await expect(page.getByRole('heading', { level: 1, name: 'The Harbor Signals' })).toBeVisible();
  await expect(page.locator('#more-menu-button')).toBeVisible();
}

test.describe('On-device read-aloud controller', () => {
  test('plays sentences in order, pauses, resumes, suppresses polite live region while speaking, and finishes cleanly', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    const statusRegion = page.locator('#status-region');

    await expect(readAloudBtn).toHaveText('Read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');

    // Start playback
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveText('Pause read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(statusRegion).toHaveAttribute('aria-live', 'off');

    let snap = await getSpeechStubSnapshot(page);
    expect(snap.spoken).toEqual([{ text: 'First sentence on the pier.', lang: 'en' }]);

    // Advance to second sentence
    expect(await finishCurrentUtterance(page)).toBe(true);
    snap = await getSpeechStubSnapshot(page);
    expect(snap.spoken.map((item) => item.text)).toEqual([
      'First sentence on the pier.',
      'Second sentence by the lighthouse!',
    ]);

    // Pause playback -> restores polite live region and announces pause
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveText('Resume read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');
    await expect(statusRegion).toHaveText('Read aloud paused.');

    // Resume playback -> suppresses polite live region again
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveText('Pause read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(statusRegion).toHaveAttribute('aria-live', 'off');

    // Finish second and third sentences -> continues seamlessly into chapter 2
    expect(await finishCurrentUtterance(page)).toBe(true);
    snap = await getSpeechStubSnapshot(page);
    expect(snap.spoken.map((item) => item.text)).toEqual([
      'First sentence on the pier.',
      'Second sentence by the lighthouse!',
      'Third sentence before the storm?',
    ]);

    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).spoken.map((item) => item.text))
      .toEqual([
        'First sentence on the pier.',
        'Second sentence by the lighthouse!',
        'Third sentence before the storm?',
        'Fourth sentence in the harbor.',
      ]);

    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).spoken.map((item) => item.text))
      .toEqual([
        'First sentence on the pier.',
        'Second sentence by the lighthouse!',
        'Third sentence before the storm?',
        'Fourth sentence in the harbor.',
        'Fifth sentence along the seawall.',
      ]);

    // Finish last sentence of the book -> returns to idle and announces completion
    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect(readAloudBtn).toHaveText('Read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');
    await expect(statusRegion).toHaveText('Finished reading book.');
  });

  test('stops active speech on section navigation, TOC jump, layout switch, and returning to library', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    const statusRegion = page.locator('#status-region');

    // 1. Stop on Next section
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#next-section').click();
    await expect(readAloudBtn).toHaveText('Read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

    // 2. Stop on TOC jump
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#toc-toggle').click();
    await page.getByRole('button', { name: 'Chapter 1: Morning Watch' }).click();
    await expect(readAloudBtn).toHaveText('Read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');

    // 3. Stop on search match jump
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#search-toggle').click();
    await page.locator('#search-input').fill('harbor');
    await page.locator('#search-form button[type="submit"]').click();
    await page.locator('.search-result-button').first().click();
    await expect(readAloudBtn).toHaveText('Read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');

    // 4. Stop on layout switch
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await selectReadingLayout(page, 'paginated');
    await expect(readAloudBtn).toHaveText('Read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');

    // 5. Stop on Back to library
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#back-to-library').click();
    await expect(page.locator('#library-view')).toBeVisible();
    const snap = await getSpeechStubSnapshot(page);
    expect(snap.events.at(-1)).toBe('cancel');
  });

  test('handles missing window.speechSynthesis gracefully with an accessible alert', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installUnsupportedSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();

    await expect(readAloudBtn).toHaveText('Read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#error-region')).toBeVisible();
    await expect(page.locator('#error-region')).toHaveText('Read aloud is not supported in this browser.');
    expect(pageErrors).toEqual([]);
  });

  test('supports keyboard-only operation, 200% zoom, phone viewport, and passes axe across all themes and forced-colors', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;

    // 1. Check all 4 user-selectable themes (light, sepia, dark, high-contrast) + keyboard operation
    {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 1280, height: 720 },
        colorScheme: 'light',
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await installDeterministicSpeechStub(page);
        await openReadAloudBook(page);

        // Keyboard-only activation via Tab + Space/Enter
        await page.locator('#back-to-library').focus();
        let reachedReadAloud = false;
        for (let step = 0; step < 8; step += 1) {
          await page.keyboard.press('Tab');
          if (await page.evaluate(() => document.activeElement?.id === 'read-aloud-toggle')) {
            reachedReadAloud = true;
            break;
          }
        }
        expect(reachedReadAloud, 'Expected Tab to reach #read-aloud-toggle').toBe(true);

        await page.keyboard.press('Enter');
        await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('#read-aloud-toggle')).toHaveText('Pause read aloud');

        // Run axe across light, sepia, dark, and high-contrast while read-aloud is active
        const themes = ['light', 'sepia', 'dark', 'high-contrast'] as const;
        for (const theme of themes) {
          await openReadingSettings(page);
          await page.locator('#typography-theme').selectOption(theme);
          await closeReadingSettings(page);
          await runAxeScan(page, testInfo, `read-aloud playing (${theme})`);
        }

        // Keyboard Space pauses playback
        await page.locator('#read-aloud-toggle').focus();
        await page.keyboard.press('Space');
        await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'mixed');
        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }

    // 2. Check forced-colors, 200% zoom (640x360), and phone (375x667)
    const responsiveModes = [
      {
        name: 'forced-colors',
        viewport: { width: 1280, height: 720 },
        forcedColors: 'active' as const,
      },
      {
        name: '200% zoom (640x360)',
        viewport: { width: 640, height: 360 },
        forcedColors: 'none' as const,
      },
      {
        name: 'phone (375x667)',
        viewport: { width: 375, height: 667 },
        forcedColors: 'none' as const,
      },
    ];

    for (const mode of responsiveModes) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: mode.viewport,
        forcedColors: mode.forcedColors,
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await installDeterministicSpeechStub(page);
        await openReadAloudBook(page);

        await toggleReadAloud(page);
        await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');

        // Verify no horizontal overflow and >= 44px target height
        const metrics = await page.evaluate(() => {
          const readAloudBtn = document.getElementById('read-aloud-toggle');
          const visibleTrigger =
            readAloudBtn && !readAloudBtn.hidden ? readAloudBtn : document.getElementById('more-menu-button');
          const rect = visibleTrigger?.getBoundingClientRect();
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            buttonHeight: rect?.height ?? 0,
          };
        });
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
        expect(metrics.buttonHeight).toBeGreaterThanOrEqual(44);

        await page.mouse.click(0, 0);
        await assertKeyboardTabTraversal(page, `read-aloud ${mode.name}`);
        await runAxeScan(page, testInfo, `read-aloud playing (${mode.name})`);
        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });
});

function createMultiPageReflowEpub(
  flow?: 'scrolled-continuous',
  options?: { readonly id?: string; readonly ch2Body?: string },
): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const bookId = options?.id ?? 'urn:uuid:88888888-2222-4333-8444-555555555555';
  const ch2Body = options?.ch2Body ?? '<p>Final chapter sentence at harbor dusk.</p>';
  const flowMeta = flow ? `\n    <meta property="rendition:flow">${flow}</meta>` : '';
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${bookId}</dc:identifier>
    <dc:title>The Long Tide</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>${flowMeta}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: The Long Tide</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: Harbor Dusk</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const paragraphs = Array.from({ length: 24 }, (_, idx) => {
    const n = idx + 1;
    return `    <p>Paragraph ${n} describes the steady harbor tide rolling past the old stone breakwater under clear northern skies as lanterns flicker along the wooden quay.</p>`;
  }).join('\n');

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: The Long Tide</title></head>
  <body>
${paragraphs}
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: Harbor Dusk</title></head>
  <body>
    ${ch2Body}
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createFixedLayoutReadAloudEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:99999999-3333-4444-8555-666666666666</dc:identifier>
    <dc:title>Fixed Lantern Atlas</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="p1" href="page1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="page2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="p1"/>
    <itemref idref="p2"/>
  </spine>
</package>`;

  const p1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Plate 1</title>
    <meta name="viewport" content="width=600, height=800"/>
  </head>
  <body>
    <h1>Plate One</h1>
    <p>First fixed sentence on plate one. Second fixed sentence below the map!</p>
  </body>
</html>`;

  const p2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Plate 2</title>
    <meta name="viewport" content="width=600, height=800"/>
  </head>
  <body>
    <h1>Plate Two</h1>
    <p>Third fixed sentence on plate two.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page1.xhtml', data: p1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page2.xhtml', data: p2, method: ZIP_METHOD_DEFLATE },
  ]);
}

interface HighlightInspection {
  readonly count: number;
  readonly text: string;
  readonly backgroundColor: string;
  readonly outlineStyle: string;
  readonly outlineWidth: string;
  readonly textDecorationLine: string;
  readonly inViewport: boolean;
}

async function inspectActiveHighlight(page: Page): Promise<HighlightInspection> {
  const viewportBox = await page.locator('#reader-viewport').boundingBox();
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue;
    try {
      const result = await frame.evaluate(
        (vpBox) => {
          const spans = Array.from(document.querySelectorAll<HTMLElement>('[data-katha-read-aloud="true"]'));
          if (spans.length === 0) {
            return null;
          }
          const first = spans[0]!;
          const style = getComputedStyle(first);
          const spanRect = first.getBoundingClientRect();
          const frameEl = window.frameElement as HTMLElement | null;
          const frameRect = frameEl?.getBoundingClientRect();
          let inViewport = spanRect.width > 0 && spanRect.height > 0;
          if (inViewport && frameRect && vpBox) {
            const absLeft = frameRect.left + spanRect.left;
            const absTop = frameRect.top + spanRect.top;
            const absRight = frameRect.left + spanRect.right;
            const absBottom = frameRect.top + spanRect.bottom;
            inViewport =
              absRight > vpBox.x &&
              absLeft < vpBox.x + vpBox.width &&
              absBottom > vpBox.y &&
              absTop < vpBox.y + vpBox.height;
          }
          return {
            count: spans.length,
            text: spans.map((el) => el.textContent ?? '').join(''),
            backgroundColor: style.backgroundColor,
            outlineStyle: style.outlineStyle,
            outlineWidth: style.outlineWidth,
            textDecorationLine: style.textDecorationLine,
            inViewport,
          };
        },
        viewportBox,
      );
      if (result) {
        return result;
      }
    } catch {
      // Frame may be navigating
    }
  }
  return {
    count: 0,
    text: '',
    backgroundColor: '',
    outlineStyle: 'none',
    outlineWidth: '0px',
    textDecorationLine: 'none',
    inViewport: false,
  };
}

async function installScrollToRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const recorded: Array<{ readonly behavior: string; readonly top?: number; readonly left?: number }> = [];
    const origScrollTo = Element.prototype.scrollTo;
    Element.prototype.scrollTo = function (this: Element, ...args: unknown[]) {
      const first = args[0];
      if (first && typeof first === 'object') {
        const opts = first as ScrollToOptions;
        recorded.push({
          behavior: opts.behavior ?? 'auto',
          ...(typeof opts.top === 'number' ? { top: opts.top } : {}),
          ...(typeof opts.left === 'number' ? { left: opts.left } : {}),
        });
      }
      return (origScrollTo as (...a: unknown[]) => void).apply(this, args);
    } as typeof Element.prototype.scrollTo;
    (window as unknown as Record<string, unknown>).__kathaScrollCalls = recorded;
  });
}

async function getRecordedScrollCalls(
  page: Page,
): Promise<Array<{ readonly behavior: string; readonly top?: number; readonly left?: number }>> {
  return page.evaluate(
    () =>
      [
        ...((window as unknown as {
          __kathaScrollCalls?: Array<{ behavior: string; top?: number; left?: number }>;
        }).__kathaScrollCalls ?? []),
      ],
  );
}

test.describe('Read-aloud sentence highlight and follow', () => {
  test('highlights spoken sentence, turns pages in paginated mode, preserves focus and quiet live region, clears on pause/stop, and passes axe', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 900, height: 600 },
      colorScheme: 'light',
    });
    const guard = await installOfflineGuard(context);
    try {
      const page = await context.newPage();
      await installDeterministicSpeechStub(page);
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'long-tide-paginated.epub',
        mimeType: 'application/epub+zip',
        buffer: createMultiPageReflowEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();

      // Switch to paginated mode
      await selectReadingLayout(page, 'paginated');
      await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

      const readAloudBtn = page.locator('#read-aloud-toggle');
      const statusRegion = page.locator('#status-region');
      await toggleReadAloud(page);
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(statusRegion).toHaveAttribute('aria-live', 'off');

      // Sentence 1 is highlighted with non-color cues (outline + underline) and in view
      await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBeGreaterThan(0);
      const firstHighlight = await inspectActiveHighlight(page);
      expect(firstHighlight.text).toContain('Paragraph 1 describes');
      expect(firstHighlight.outlineStyle).not.toBe('none');
      expect(firstHighlight.textDecorationLine).toContain('underline');
      expect(firstHighlight.inViewport).toBe(true);

      // Run axe on paginated reading screen while speaking across light, dark, and high-contrast
      for (const theme of ['light', 'dark', 'high-contrast'] as const) {
        await openReadingSettings(page);
        await page.locator('#typography-theme').selectOption(theme);
        await closeReadingSettings(page);
        const styled = await inspectActiveHighlight(page);
        expect(styled.count).toBeGreaterThan(0);
        expect(styled.outlineStyle).not.toBe('none');
        expect(styled.textDecorationLine).toContain('underline');
        await runAxeScan(page, testInfo, `read-aloud paginated speaking (${theme})`);
      }

      // Move focus to another toolbar control and verify page turn during read-aloud does NOT move focus
      await page.locator('#toc-toggle').focus();
      const statusTextBefore = await statusRegion.textContent();
      const initialPage = await page.evaluate(() => {
        const el = document.querySelector('foliate-paginator') as (HTMLElement & { page?: number }) | null;
        return el?.page ?? 0;
      });

      // Advance utterances until the paginator turns to a later page
      let turnedPage = false;
      for (let step = 0; step < 20; step += 1) {
        expect(await finishCurrentUtterance(page)).toBe(true);
        const currentPage = await page.evaluate(() => {
          const el = document.querySelector('foliate-paginator') as (HTMLElement & { page?: number }) | null;
          return el?.page ?? 0;
        });
        if (currentPage > initialPage) {
          turnedPage = true;
          break;
        }
      }
      expect(turnedPage, 'Expected read-aloud to turn the page in paginated mode').toBe(true);

      // Highlighted sentence on the new page is visible, focus stayed on #toc-toggle, live region stayed quiet
      const afterTurn = await inspectActiveHighlight(page);
      expect(afterTurn.count).toBeGreaterThan(0);
      expect(afterTurn.inViewport).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('toc-toggle');
      await expect(statusRegion).toHaveAttribute('aria-live', 'off');
      expect(await statusRegion.textContent()).toBe(statusTextBefore);

      // Pause removes highlight; resume restores highlight
      await toggleReadAloud(page);
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
      await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBe(0);

      await toggleReadAloud(page);
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBeGreaterThan(0);

      // Stop removes highlight
      await page.locator('#next-section').click();
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBe(0);

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('scrolls highlighted sentence into view in scrolled mode with no smooth scrolling under prefers-reduced-motion', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;

    // 1. prefers-reduced-motion: reduce -> instant scroll only, never smooth
    {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 900, height: 500 },
        reducedMotion: 'reduce',
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await installDeterministicSpeechStub(page);
        await installScrollToRecorder(page);
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'long-tide-scrolled-reduced.epub',
          mimeType: 'application/epub+zip',
          buffer: createMultiPageReflowEpub(),
        });
        await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();
        await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'scrolled');

        await toggleReadAloud(page);
        await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');
        await page.locator('#toc-toggle').focus();

        // Advance deep into the chapter so follow must scroll
        for (let step = 0; step < 14; step += 1) {
          expect(await finishCurrentUtterance(page)).toBe(true);
        }

        const calls = await getRecordedScrollCalls(page);
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.every((call) => call.behavior === 'instant')).toBe(true);
        expect(calls.some((call) => call.behavior === 'smooth')).toBe(false);

        const highlight = await inspectActiveHighlight(page);
        expect(highlight.count).toBeGreaterThan(0);
        expect(highlight.text).toContain('Paragraph 15 describes');
        expect(highlight.inViewport).toBe(true);
        expect(await page.evaluate(() => document.activeElement?.id)).toBe('toc-toggle');
        await expect(page.locator('#status-region')).toHaveAttribute('aria-live', 'off');

        await runAxeScan(page, testInfo, 'read-aloud scrolled speaking (reduced-motion)');
        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }

    // 2. prefers-reduced-motion: no-preference -> smooth scroll allowed
    {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 900, height: 500 },
        reducedMotion: 'no-preference',
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await installDeterministicSpeechStub(page);
        await installScrollToRecorder(page);
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'long-tide-scrolled-smooth.epub',
          mimeType: 'application/epub+zip',
          buffer: createMultiPageReflowEpub(),
        });
        await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();

        await toggleReadAloud(page);
        for (let step = 0; step < 14; step += 1) {
          expect(await finishCurrentUtterance(page)).toBe(true);
        }

        const calls = await getRecordedScrollCalls(page);
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.some((call) => call.behavior === 'smooth')).toBe(true);
        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });

  test('scrolls highlighted sentence into view in roll/continuous mode with no smooth scrolling under prefers-reduced-motion', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 900, height: 500 },
      reducedMotion: 'reduce',
    });
    const guard = await installOfflineGuard(context);
    try {
      const page = await context.newPage();
      await installDeterministicSpeechStub(page);
      await installScrollToRecorder(page);
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'long-tide-continuous.epub',
        mimeType: 'application/epub+zip',
        buffer: createMultiPageReflowEpub('scrolled-continuous'),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();
      await expect(page.locator('foliate-roll')).toHaveAttribute('mode', 'continuous');

      await toggleReadAloud(page);
      await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBeGreaterThan(0);

      for (let step = 0; step < 14; step += 1) {
        expect(await finishCurrentUtterance(page)).toBe(true);
      }

      const calls = await getRecordedScrollCalls(page);
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every((call) => call.behavior === 'instant')).toBe(true);

      const highlight = await inspectActiveHighlight(page);
      expect(highlight.count).toBeGreaterThan(0);
      expect(highlight.text).toContain('Paragraph 15 describes');
      expect(highlight.inViewport).toBe(true);

      // Pause removes highlight
      await toggleReadAloud(page);
      await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBe(0);

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('preserves spoken sentence position across reload after debounced scrolled-mode follow', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 900, height: 500 },
      reducedMotion: 'reduce',
    });
    const guard = await installOfflineGuard(context);
    try {
      const page = await context.newPage();
      await installDeterministicSpeechStub(page);
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'long-tide-scrolled-persist.epub',
        mimeType: 'application/epub+zip',
        buffer: createMultiPageReflowEpub(undefined, {
          id: 'urn:uuid:88888888-2222-4333-8444-666666666661',
        }),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();
      await expect(page.locator('#status-region')).toContainText('saved to your library.');
      await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'scrolled');

      // Record relocate events emitted by foliate-paginator so we can await the 250ms debounced settle
      await page.evaluate(() => {
        const events: Array<{ reason: string | undefined; index: number | undefined }> = [];
        const paginator = document.querySelector('foliate-paginator');
        paginator?.addEventListener('relocate', (ev) => {
          const detail = (ev as CustomEvent<{ reason?: string; index?: number }>).detail;
          events.push({ reason: detail?.reason, index: detail?.index });
        });
        (window as unknown as Record<string, unknown>).__kathaRelocates = events;
      });

      await toggleReadAloud(page);
      await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');

      // Advance to Paragraph 15 so scrollRangeIntoView scrolls the container
      for (let step = 0; step < 14; step += 1) {
        expect(await finishCurrentUtterance(page)).toBe(true);
      }

      await expect.poll(async () => (await inspectActiveHighlight(page)).text).toContain('Paragraph 15 describes');

      // Wait for the debounced scroll listener to fire and emit reason='read-aloud'
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const events =
              (window as unknown as { __kathaRelocates?: Array<{ reason?: string }> }).__kathaRelocates ?? [];
            return events.some((ev) => ev.reason === 'read-aloud');
          }),
        )
        .toBe(true);

      // Pause, reload, and restart read-aloud: persisted position must resume at Paragraph 15, not viewport top
      await toggleReadAloud(page);
      await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'mixed');

      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();
      await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'scrolled');

      await toggleReadAloud(page);
      await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');
      await expect
        .poll(async () => (await getSpeechStubSnapshot(page)).spoken[0]?.text ?? '')
        .toContain('Paragraph 15 describes');

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('keeps continuous-mode read-aloud active at chapter top on viewports taller than 400px', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 900, height: 720 },
      reducedMotion: 'reduce',
    });
    const guard = await installOfflineGuard(context);
    try {
      const page = await context.newPage();
      await installDeterministicSpeechStub(page);
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'long-tide-continuous-tall.epub',
        mimeType: 'application/epub+zip',
        buffer: createMultiPageReflowEpub('scrolled-continuous', {
          id: 'urn:uuid:88888888-2222-4333-8444-666666666662',
          ch2Body:
            '<p>First chapter two sentence at harbor dusk. Second chapter two sentence by the pier.</p>',
        }),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();
      await expect(page.locator('foliate-roll')).toHaveAttribute('mode', 'continuous');

      await page.evaluate(() => {
        const events: Array<{ reason: string | undefined; index: number | undefined }> = [];
        const roll = document.querySelector('foliate-roll');
        roll?.addEventListener('relocate', (ev) => {
          const detail = (ev as CustomEvent<{ reason?: string; index?: number }>).detail;
          events.push({ reason: detail?.reason, index: detail?.index });
        });
        (window as unknown as Record<string, unknown>).__kathaRollRelocates = events;
      });

      const readAloudBtn = page.locator('#read-aloud-toggle');
      const sectionIndicator = page.locator('#section-indicator');

      await toggleReadAloud(page);
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

      // Advance through all 24 paragraphs of chapter 1 into chapter 2
      for (let step = 0; step < 24; step += 1) {
        expect(await finishCurrentUtterance(page)).toBe(true);
      }

      await expect(sectionIndicator).toHaveText('Section 2 of 2');
      await expect
        .poll(async () => (await inspectActiveHighlight(page)).text)
        .toBe('First chapter two sentence at harbor dusk.');

      // Wait for the 100ms scroll settle relocate to fire for chapter 2
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const events =
              (window as unknown as { __kathaRollRelocates?: Array<{ reason?: string; index?: number }> })
                .__kathaRollRelocates ?? [];
            return events.some((ev) => ev.reason === 'read-aloud' && ev.index === 1);
          }),
        )
        .toBe(true);

      // Playback must still be active on chapter 2 (not stopped by a previous-chapter probe)
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(sectionIndicator).toHaveText('Section 2 of 2');

      // Advancing continues smoothly to the second sentence of chapter 2
      expect(await finishCurrentUtterance(page)).toBe(true);
      await expect
        .poll(async () => (await inspectActiveHighlight(page)).text)
        .toBe('Second chapter two sentence by the pier.');
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('keeps continuous-mode read-aloud active when navigating into a short final chapter that clamps scrollTop', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 900, height: 1000 },
      reducedMotion: 'reduce',
    });
    const guard = await installOfflineGuard(context);
    try {
      const page = await context.newPage();
      await installDeterministicSpeechStub(page);
      await page.goto('/');
      await page.locator('#epub-file-input').setInputFiles({
        name: 'long-tide-continuous-short-final.epub',
        mimeType: 'application/epub+zip',
        buffer: createMultiPageReflowEpub('scrolled-continuous', {
          id: 'urn:uuid:88888888-2222-4333-8444-666666666663',
          ch2Body: [
            '<p>First short final chapter sentence at harbor dusk. Second short final chapter sentence by the lantern pier.</p>',
            '<p>A brief harbor note fills out the short closing page.</p>',
            '<p>One final line ends the chapter.</p>',
          ].join('\n    '),
        }),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();
      await expect(page.locator('foliate-roll')).toHaveAttribute('mode', 'continuous');

      await page.evaluate(() => {
        const events: Array<{ reason: string | undefined; index: number | undefined }> = [];
        const roll = document.querySelector('foliate-roll');
        roll?.addEventListener('relocate', (ev) => {
          const detail = (ev as CustomEvent<{ reason?: string; index?: number }>).detail;
          events.push({ reason: detail?.reason, index: detail?.index });
        });
        (window as unknown as Record<string, unknown>).__kathaRollRelocates = events;
      });

      const readAloudBtn = page.locator('#read-aloud-toggle');
      const sectionIndicator = page.locator('#section-indicator');

      await toggleReadAloud(page);
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

      // Advance through all 24 paragraphs of chapter 1 into the short final chapter
      for (let step = 0; step < 24; step += 1) {
        expect(await finishCurrentUtterance(page)).toBe(true);
      }

      await expect(sectionIndicator).toHaveText('Section 2 of 2');
      await expect
        .poll(async () => (await inspectActiveHighlight(page)).text)
        .toBe('First short final chapter sentence at harbor dusk.');

      // Wait past the 100ms scroll settle debounce and verify the settle relocate stays on chapter 2
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const events =
              (window as unknown as { __kathaRollRelocates?: Array<{ reason?: string; index?: number }> })
                .__kathaRollRelocates ?? [];
            const navIdx = events.findIndex((ev) => ev.reason === 'navigation' && ev.index === 1);
            return navIdx >= 0 ? events.slice(navIdx) : [];
          }),
        )
        .toContainEqual({ reason: 'scroll', index: 1 });
      const relocatesAfterEnter = await page.evaluate(() => {
        const events =
          (window as unknown as { __kathaRollRelocates?: Array<{ reason?: string; index?: number }> })
            .__kathaRollRelocates ?? [];
        const navIdx = events.findIndex((ev) => ev.reason === 'navigation' && ev.index === 1);
        return navIdx >= 0 ? events.slice(navIdx) : [];
      });
      expect(relocatesAfterEnter.every((ev) => ev.index === 1)).toBe(true);

      // Playback must still be active on chapter 2 (not stopped by a previous-chapter probe)
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(sectionIndicator).toHaveText('Section 2 of 2');

      // Advancing continues smoothly to the second sentence of chapter 2
      expect(await finishCurrentUtterance(page)).toBe(true);
      await expect
        .poll(async () => (await inspectActiveHighlight(page)).text)
        .toBe('Second short final chapter sentence by the lantern pier.');
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('highlights spoken sentence in a fixed-layout book across themes and forced-colors and passes axe', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;

    for (const mode of [
      { name: 'light', forcedColors: 'none' as const, theme: 'light' as const },
      { name: 'high-contrast', forcedColors: 'none' as const, theme: 'high-contrast' as const },
      { name: 'forced-colors', forcedColors: 'active' as const, theme: undefined },
    ]) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 1280, height: 720 },
        forcedColors: mode.forcedColors,
      });
      const guard = await installOfflineGuard(context);
      try {
        const page = await context.newPage();
        await installDeterministicSpeechStub(page);
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: `fixed-lantern-${mode.name}.epub`,
          mimeType: 'application/epub+zip',
          buffer: createFixedLayoutReadAloudEpub(),
        });
        await expect(page.getByRole('heading', { level: 1, name: 'Fixed Lantern Atlas' })).toBeVisible();
        await expect(page.locator('foliate-fxl')).toBeVisible();

        if (mode.theme) {
          await openReadingSettings(page);
          await page.locator('#typography-theme').selectOption(mode.theme);
          await closeReadingSettings(page);
        }

        const readAloudBtn = page.locator('#read-aloud-toggle');
        await readAloudBtn.click();
        await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('#status-region')).toHaveAttribute('aria-live', 'off');

        await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBeGreaterThan(0);
        const first = await inspectActiveHighlight(page);
        expect(first.outlineStyle).not.toBe('none');
        expect(first.textDecorationLine).toContain('underline');
        expect(first.inViewport).toBe(true);

        await runAxeScan(page, testInfo, `read-aloud fixed-layout speaking (${mode.name})`);

        // Advance to next sentence on plate 1 and verify highlight moves without stealing focus
        await page.locator('#fxl-zoom-in').focus();
        expect(await finishCurrentUtterance(page)).toBe(true);
        const second = await inspectActiveHighlight(page);
        expect(second.count).toBeGreaterThan(0);
        expect(second.text).not.toBe(first.text);
        expect(await page.evaluate(() => document.activeElement?.id)).toBe('fxl-zoom-in');

        // Pause removes highlight
        await readAloudBtn.click();
        await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBe(0);

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });
});

async function inspectActiveWordHighlight(page: Page): Promise<{ readonly count: number; readonly text: string }> {
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue;
    try {
      const result = await frame.evaluate(() => {
        const spans = Array.from(document.querySelectorAll<HTMLElement>('[data-katha-read-aloud-word="true"]'));
        if (spans.length === 0) return null;
        return {
          count: spans.length,
          text: spans.map((el) => el.textContent ?? '').join(''),
        };
      });
      if (result) return result;
    } catch {
      // Frame may be navigating
    }
  }
  return { count: 0, text: '' };
}

test.describe('Read-aloud speed, voice, cross-chapter, word highlight, and Media Session', () => {
  test('prefers book language for default voice, lets reader change speed and voice, and persists preferences across reload', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'signaux-du-port.epub',
      mimeType: 'application/epub+zip',
      buffer: createReadAloudEpub({
        id: 'urn:uuid:77777777-aaaa-4222-8333-444444444444',
        title: 'Les Signaux du Port',
        lang: 'fr',
        ch1Body: '<p>Première phrase sur le quai. Deuxième phrase près du phare.</p>',
        ch2Body: '<p>Troisième phrase dans le port.</p>',
      }),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Les Signaux du Port' })).toBeVisible();

    const readAloudBtn = page.locator('#read-aloud-toggle');
    const controlsBar = page.locator('#read-aloud-controls');
    const rateSelect = page.locator('#read-aloud-rate');
    const voiceSelect = page.locator('#read-aloud-voice');

    // Start read-aloud -> Automatic voice picks the French voice matching the book's language
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(controlsBar).toBeVisible();

    let snap = await getSpeechStubSnapshot(page);
    expect(snap.utterances[0]).toMatchObject({
      text: 'Première phrase sur le quai.',
      lang: 'fr',
      rate: 1,
      voiceURI: 'voice-fr-fr',
    });

    // Change speed to 1.5x and voice to German without stealing focus
    await rateSelect.focus();
    await rateSelect.selectOption('1.5');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('read-aloud-rate');

    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.at(-1))
      .toMatchObject({
        text: 'Première phrase sur le quai.',
        rate: 1.5,
        voiceURI: 'voice-fr-fr',
      });

    await voiceSelect.focus();
    await voiceSelect.selectOption('voice-de-de');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('read-aloud-voice');

    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.at(-1))
      .toMatchObject({
        text: 'Première phrase sur le quai.',
        rate: 1.5,
        voiceURI: 'voice-de-de',
      });

    // Reload the page -> Katha restores the open book and persisted rate/voice preferences
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Les Signaux du Port' })).toBeVisible();

    await readAloudBtn.click();
    await expect(controlsBar).toBeVisible();
    await expect(rateSelect).toHaveValue('1.5');
    await expect(voiceSelect).toHaveValue('voice-de-de');

    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.at(-1))
      .toMatchObject({
        rate: 1.5,
        voiceURI: 'voice-de-de',
      });
  });

  test('continues across chapters without a gap, keeps highlight and view in step, and supports previous/next sentence across chapters', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    const statusRegion = page.locator('#status-region');
    const sectionIndicator = page.locator('#section-indicator');

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(sectionIndicator).toHaveText('Section 1 of 2');
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('First sentence on the pier.');

    // Keep focus on another toolbar button to ensure chapter continuation never steals focus
    await page.locator('#toc-toggle').focus();

    // Advance through chapter 1 into chapter 2
    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('Second sentence by the lighthouse!');

    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('Third sentence before the storm?');

    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect(sectionIndicator).toHaveText('Section 2 of 2');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('Fourth sentence in the harbor.');
    const ch2Highlight = await inspectActiveHighlight(page);
    expect(ch2Highlight.inViewport).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('toc-toggle');
    await expect(statusRegion).toHaveAttribute('aria-live', 'off');

    // Spoken sequence flows directly from end of chapter 1 to start of chapter 2
    const snap = await getSpeechStubSnapshot(page);
    expect(snap.spoken.map((item) => item.text)).toEqual([
      'First sentence on the pier.',
      'Second sentence by the lighthouse!',
      'Third sentence before the storm?',
      'Fourth sentence in the harbor.',
    ]);

    // Previous sentence from start of chapter 2 steps back to last sentence of chapter 1
    await page.locator('#read-aloud-prev').click();
    await expect(sectionIndicator).toHaveText('Section 1 of 2');
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('Third sentence before the storm?');

    // Next sentence from end of chapter 1 steps forward into chapter 2
    await page.locator('#read-aloud-next').click();
    await expect(sectionIndicator).toHaveText('Section 2 of 2');
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('Fourth sentence in the harbor.');
  });

  test('wires Media Session play, pause, previoustrack, nexttrack, metadata, and playbackState', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);
    await installMediaSessionStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

    const playingSnap = await getMediaSessionSnapshot(page);
    expect(playingSnap.playbackState).toBe('playing');
    expect(playingSnap.metadata).toMatchObject({
      title: 'Chapter 1: Morning Watch',
      artist: 'Mira Solis',
      album: 'The Harbor Signals',
    });
    expect(playingSnap.actions).toEqual(
      expect.arrayContaining(['play', 'pause', 'previoustrack', 'nexttrack']),
    );

    // Next sentence via Media Session
    expect(await triggerMediaSessionAction(page, 'nexttrack')).toBe(true);
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('Second sentence by the lighthouse!');

    // Previous sentence via Media Session
    expect(await triggerMediaSessionAction(page, 'previoustrack')).toBe(true);
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('First sentence on the pier.');

    // Pause via Media Session
    expect(await triggerMediaSessionAction(page, 'pause')).toBe(true);
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
    expect((await getMediaSessionSnapshot(page)).playbackState).toBe('paused');
    await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBe(0);

    // Resume via Media Session
    expect(await triggerMediaSessionAction(page, 'play')).toBe(true);
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    expect((await getMediaSessionSnapshot(page)).playbackState).toBe('playing');
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('First sentence on the pier.');

    // Stop clears playbackState
    await page.locator('#read-aloud-stop').click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    expect((await getMediaSessionSnapshot(page)).playbackState).toBe('none');
  });

  test('highlights spoken word on boundary events and falls back cleanly to sentence highlight when unavailable', async ({
    page,
  }, testInfo) => {
    await installDeterministicSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('First sentence on the pier.');

    // Before boundary events fire, sentence highlight is active and word highlight is absent (clean fallback)
    expect((await inspectActiveWordHighlight(page)).count).toBe(0);

    // Trigger boundary for "sentence" (offset 6, length 8)
    expect(await triggerWordBoundary(page, 6, 8)).toBe(true);
    await expect.poll(async () => await inspectActiveWordHighlight(page)).toEqual({
      count: 1,
      text: 'sentence',
    });
    expect((await inspectActiveHighlight(page)).text).toBe('First sentence on the pier.');

    // Passes axe with both sentence and word highlight active across themes
    for (const theme of ['light', 'dark', 'high-contrast'] as const) {
      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption(theme);
      await closeReadingSettings(page);
      await runAxeScan(page, testInfo, `read-aloud word highlight (${theme})`);
    }

    // Trigger next word boundary for "pier" (offset 22, length 4) -> unwraps previous word cleanly
    expect(await triggerWordBoundary(page, 22, 4)).toBe(true);
    await expect.poll(async () => await inspectActiveWordHighlight(page)).toEqual({
      count: 1,
      text: 'pier',
    });

    // Advance to next sentence without firing boundary events -> word highlight clears, sentence highlight stays active
    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect.poll(async () => (await inspectActiveHighlight(page)).text).toBe('Second sentence by the lighthouse!');
    expect((await inspectActiveWordHighlight(page)).count).toBe(0);
  });

  test('supports keyboard-only operation and Escape on read-aloud controls without stealing focus', async ({
    page,
  }, testInfo) => {
    await installDeterministicSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    const settingsBtn = page.locator('#read-aloud-settings-toggle');
    const controlsBar = page.locator('#read-aloud-controls');
    const rateSelect = page.locator('#read-aloud-rate');

    await expect(controlsBar).toBeHidden();
    await expect(settingsBtn).toBeHidden();

    // Starting read-aloud via keyboard reveals controls without stealing focus from #read-aloud-toggle
    await readAloudBtn.focus();
    await page.keyboard.press('Enter');
    await expect(controlsBar).toBeVisible();
    await expect(settingsBtn).toBeVisible();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('read-aloud-toggle');

    await runAxeScan(page, testInfo, 'read-aloud controls panel open');

    // Escape inside controls closes panel and returns focus to #read-aloud-settings-toggle
    await rateSelect.focus();
    await page.keyboard.press('Escape');
    await expect(controlsBar).toBeHidden();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('read-aloud-settings-toggle');

    // Enter on #read-aloud-settings-toggle reopens controls without stealing focus
    await page.keyboard.press('Enter');
    await expect(controlsBar).toBeVisible();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('read-aloud-settings-toggle');
  });

  test('collapses read-aloud controls via toggle and Escape, stays collapsed across pause/resume, and auto-opens on fresh session', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    const settingsBtn = page.locator('#read-aloud-settings-toggle');
    const controlsBar = page.locator('#read-aloud-controls');
    const stopBtn = page.locator('#read-aloud-stop');
    const rateSelect = page.locator('#read-aloud-rate');

    // Start read-aloud -> controls bar opens automatically
    await readAloudBtn.click();
    await expect(controlsBar).toBeVisible();
    await expect(settingsBtn).toBeVisible();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');

    // Collapse via #read-aloud-settings-toggle
    await settingsBtn.click();
    await expect(controlsBar).toBeHidden();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');

    // Pause and resume -> controls bar stays collapsed
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
    await expect(controlsBar).toBeHidden();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(controlsBar).toBeHidden();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');

    // Reopen via #read-aloud-settings-toggle
    await settingsBtn.click();
    await expect(controlsBar).toBeVisible();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');

    // Collapse via Escape inside controls -> stays collapsed across pause and resume
    await rateSelect.focus();
    await page.keyboard.press('Escape');
    await expect(controlsBar).toBeHidden();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
    await expect(controlsBar).toBeHidden();

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(controlsBar).toBeHidden();

    // Reopen, stop playback (returns to idle), then start a fresh session -> auto-opens
    await settingsBtn.click();
    await expect(controlsBar).toBeVisible();
    await stopBtn.click();
    await expect(controlsBar).toBeHidden();
    await expect(settingsBtn).toBeHidden();

    await readAloudBtn.click();
    await expect(controlsBar).toBeVisible();
    await expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');
  });

  test('styles paused read-aloud button (aria-pressed="mixed") distinctly from idle and playing across themes and forced-colors mode', async ({
    page,
  }) => {
    const readButtonStyle = () =>
      page.locator('#read-aloud-toggle').evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          pressed: el.getAttribute('aria-pressed'),
          bg: cs.backgroundColor,
          fg: cs.color,
          borderStyle: cs.borderTopStyle,
          borderWidth: cs.borderTopWidth,
          borderColor: cs.borderTopColor,
        };
      });

    await installDeterministicSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');

    for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption(theme);
      await closeReadingSettings(page);

      // Idle state
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
      const idle = await readButtonStyle();
      expect(idle.borderStyle).toBe('solid');

      // Playing state
      await readAloudBtn.click();
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
      const playing = await readButtonStyle();
      expect(playing.borderStyle).toBe('solid');
      expect(playing.bg).not.toBe(idle.bg);

      // Paused (mixed) state
      await readAloudBtn.click();
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
      const paused = await readButtonStyle();
      expect(paused.borderStyle).toBe('dashed');
      expect(paused.borderWidth).toBe('2px');
      expect(paused.bg).not.toBe(playing.bg);
      expect(paused.borderStyle).not.toBe(idle.borderStyle);

      // Stop playback to return to idle before next theme
      await page.locator('#read-aloud-stop').click();
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    }

    // Verify forced-colors: active gives dashed Highlight border for paused state
    await page.emulateMedia({ colorScheme: 'dark', forcedColors: 'active' });
    const forcedProbe = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.forcedColorAdjust = 'none';
      probe.style.borderTopColor = 'Highlight';
      probe.style.backgroundColor = 'Highlight';
      probe.style.backgroundColor = 'rgb(from Highlight r g b / 1)';
      document.body.appendChild(probe);
      const cs = getComputedStyle(probe);
      const highlightBg = cs.backgroundColor;
      const highlightBorder = cs.borderTopColor;
      probe.style.backgroundColor = 'Canvas';
      const canvas = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { highlightBg, highlightBorder, canvas };
    });

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    const forcedPlaying = await readButtonStyle();
    expect(forcedPlaying.bg).toBe(forcedProbe.highlightBg);
    expect(forcedPlaying.borderStyle).toBe('solid');

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
    const forcedPaused = await readButtonStyle();
    expect(forcedPaused.borderStyle).toBe('dashed');
    expect(forcedPaused.borderWidth).toBe('2px');
    expect(forcedPaused.borderColor).toBe(forcedProbe.highlightBorder);
    expect(forcedPaused.bg).toBe(forcedProbe.canvas);
    expect(forcedPaused.bg).not.toBe(forcedPlaying.bg);
  });

  test('syncs and persists mid-chapter sentence position during read-aloud across stop and page reload', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'long-tide-reload.epub',
      mimeType: 'application/epub+zip',
      buffer: createMultiPageReflowEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toContain('Paragraph 1 describes');

    // Advance several sentences mid-chapter (including sentences already visible without scrolling)
    for (let step = 0; step < 5; step += 1) {
      expect(await finishCurrentUtterance(page)).toBe(true);
      await expect
        .poll(async () => (await inspectActiveHighlight(page)).text)
        .toContain(`Paragraph ${step + 2} describes`);
    }

    // Stop read-aloud and verify the saved position in storage reflects the mid-chapter sentence
    await page.locator('#read-aloud-stop').click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');

    const savedPosition = await page.evaluate(() => {
      const raw = localStorage.getItem('katha:reading-position-journal');
      if (!raw) return null;
      const journal = JSON.parse(raw) as {
        activeBookId: string | null;
        positions: Record<string, { sectionIndex: number; characterOffset: number; cfi?: string }>;
      };
      if (!journal.activeBookId) return null;
      return journal.positions[journal.activeBookId] ?? null;
    });
    expect(savedPosition).not.toBeNull();
    expect(savedPosition!.sectionIndex).toBe(0);
    expect(savedPosition!.characterOffset).toBeGreaterThan(0);
    expect(savedPosition!.cfi).toMatch(/^epubcfi\(/);

    // Reload the page and verify read-aloud resumes from the saved mid-chapter sentence
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();
    await expect(readAloudBtn).toBeVisible();

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).spoken[0]?.text ?? '')
      .toContain('Paragraph 6 describes');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toContain('Paragraph 6 describes');
  });

  test('starts read-aloud from the new page after stopping and turning pages within the same chapter', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'long-tide-same-chapter-turn.epub',
      mimeType: 'application/epub+zip',
      buffer: createMultiPageReflowEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();

    // Switch to paginated mode so Next turns pages within Chapter 1
    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toContain('Paragraph 1 describes');

    // Advance a couple of sentences on the first page
    for (let step = 0; step < 2; step += 1) {
      expect(await finishCurrentUtterance(page)).toBe(true);
      await expect
        .poll(async () => (await inspectActiveHighlight(page)).text)
        .toContain(`Paragraph ${step + 2} describes`);
    }

    // Stop read-aloud
    await page.locator('#read-aloud-stop').click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');

    // Turn to another page within the same chapter (Section 1 of 2)
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    const getSavedOffset = async (): Promise<number> =>
      page.evaluate(() => {
        const raw = localStorage.getItem('katha:reading-position-journal');
        if (!raw) return -1;
        const journal = JSON.parse(raw) as {
          activeBookId: string | null;
          positions: Record<string, { sectionIndex: number; characterOffset: number }>;
        };
        if (!journal.activeBookId) return -1;
        return journal.positions[journal.activeBookId]?.characterOffset ?? -1;
      });

    const offsetBeforeTurn = await getSavedOffset();
    await page.locator('#next-section').click();
    await expect.poll(getSavedOffset).toBeGreaterThan(offsetBeforeTurn);
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    // Restart read-aloud and verify it begins from a sentence on the new page rather than Paragraph 3
    const spokenCountBeforeRestart = (await getSpeechStubSnapshot(page)).spoken.length;
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).spoken.length)
      .toBeGreaterThan(spokenCountBeforeRestart);

    const restartedText = (await getSpeechStubSnapshot(page)).spoken[spokenCountBeforeRestart]?.text ?? '';
    const restartedMatch = /Paragraph (\d+) describes/.exec(restartedText);
    expect(restartedMatch).not.toBeNull();
    const restartedParagraph = Number(restartedMatch![1]);
    expect(restartedParagraph).toBeGreaterThan(3);

    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toContain(`Paragraph ${restartedParagraph} describes`);
  });

  test('preserves >= 4.5:1 contrast on nested inline elements and links in active EPUB 3 SMIL highlights across high-contrast and forced-colors, and honors Highlight Off under forced colors', async ({
    page,
  }) => {
    const createSmilInlineContrastEpub = (): Buffer => {
      const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

      const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-cccc-4222-8333-444444444444</dc:identifier>
    <dc:title>SMIL Inline Contrast Book</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="media:active-class">-epub-media-overlay-active</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml" media-overlay="smil1"/>
    <item id="smil1" href="chapter1.smil" media-type="application/smil+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

      const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Inline Signals</a></li>
      </ol>
    </nav>
  </body>
</html>`;

      const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Inline Signals</title></head>
  <body>
    <p id="p1">Active SMIL sentence with <em id="inline-em">emphasized text</em>, <strong id="inline-strong">strong text</strong>, <span id="inline-span">plain span</span>, and <a id="inline-link" href="#note1">a link with <em id="inline-link-em">nested emphasis</em></a>.</p>
    <p id="note1">Non-highlighted reference paragraph with <em id="plain-em">normal emphasis</em> and <a id="plain-link" href="#p1">normal link</a>.</p>
  </body>
</html>`;

      const smil1 = `<?xml version="1.0" encoding="UTF-8"?>
<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0">
  <body>
    <par id="par1">
      <text src="chapter1.xhtml#p1"/>
    </par>
  </body>
</smil>`;

      return buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.smil', data: smil1, method: ZIP_METHOD_DEFLATE },
      ]);
    };

    const inspectSmilInlineMetrics = async () => {
      for (const frame of page.frames()) {
        if (!frame.url().startsWith('blob:')) continue;
        try {
          const result = await frame.evaluate(() => {
            const active = document.querySelector<HTMLElement>('#p1.-epub-media-overlay-active');
            if (!active) return null;

            const parseRgba = (color: string): [number, number, number, number] => {
              const match = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
              if (!match) {
                throw new Error(`Unexpected CSS color format: ${color}`);
              }
              return [
                Number(match[1]),
                Number(match[2]),
                Number(match[3]),
                match[4] !== undefined ? Number(match[4]) : 1,
              ];
            };

            const relativeLuminance = (r: number, g: number, b: number): number => {
              const channel = (v: number): number => {
                const srgb = v / 255;
                return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
              };
              return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
            };

            const contrastRatio = (
              fg: [number, number, number, number],
              bg: [number, number, number, number],
            ): number => {
              const l1 = relativeLuminance(fg[0], fg[1], fg[2]);
              const l2 = relativeLuminance(bg[0], bg[1], bg[2]);
              return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            };

            const resolveOpaqueBackground = (el: Element): [number, number, number, number] => {
              let current: Element | null = el;
              while (current) {
                const rgba = parseRgba(getComputedStyle(current).backgroundColor);
                if (rgba[3] > 0) return rgba;
                current = current.parentElement;
              }
              return [0, 0, 0, 0];
            };

            const activeStyle = getComputedStyle(active);
            const activeBg = resolveOpaqueBackground(active);
            const measure = (id: string) => {
              const el = document.getElementById(id);
              if (!el) throw new Error(`Missing element #${id}`);
              const cs = getComputedStyle(el);
              const fg = parseRgba(cs.color);
              const bg = resolveOpaqueBackground(el);
              return {
                color: cs.color,
                backgroundColor: cs.backgroundColor,
                contrast: contrastRatio(fg, bg),
              };
            };

            return {
              activeBackgroundColor: activeStyle.backgroundColor,
              activeBgAlpha: parseRgba(activeStyle.backgroundColor)[3],
              activeOutlineStyle: activeStyle.outlineStyle,
              activeTextDecorationLine: activeStyle.textDecorationLine,
              containerContrast: contrastRatio(parseRgba(activeStyle.color), activeBg),
              em: measure('inline-em'),
              strong: measure('inline-strong'),
              span: measure('inline-span'),
              link: measure('inline-link'),
              linkEm: measure('inline-link-em'),
              plainNoteBg: getComputedStyle(document.getElementById('note1')!).backgroundColor,
            };
          });
          if (result) return result;
        } catch {
          // Frame may be navigating
        }
      }
      return null;
    };

    await installDeterministicSpeechStub(page);
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'smil-inline-contrast.epub',
      mimeType: 'application/epub+zip',
      buffer: createSmilInlineContrastEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'SMIL Inline Contrast Book' })).toBeVisible();

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => await inspectSmilInlineMetrics()).not.toBeNull();

    // 1. High Contrast theme: container and all nested inline elements/links achieve >= 4.5:1 contrast
    await openReadingSettings(page);
    await page.locator('#typography-theme').selectOption('high-contrast');
    await closeReadingSettings(page);

    await expect
      .poll(async () => (await inspectSmilInlineMetrics())?.em.contrast ?? 0)
      .toBeGreaterThanOrEqual(4.5);
    const highContrast = (await inspectSmilInlineMetrics())!;
    expect(highContrast.activeBgAlpha).toBeGreaterThan(0);
    expect(highContrast.containerContrast).toBeGreaterThanOrEqual(4.5);
    expect(highContrast.em.contrast).toBeGreaterThanOrEqual(4.5);
    expect(highContrast.strong.contrast).toBeGreaterThanOrEqual(4.5);
    expect(highContrast.span.contrast).toBeGreaterThanOrEqual(4.5);
    expect(highContrast.link.contrast).toBeGreaterThanOrEqual(4.5);
    expect(highContrast.linkEm.contrast).toBeGreaterThanOrEqual(4.5);
    expect(highContrast.plainNoteBg).toBe('rgba(0, 0, 0, 0)');

    // 2. Forced-colors light and dark modes: >= 4.5:1 contrast on container and all inline descendants
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, forcedColors: 'active' });
      await expect
        .poll(async () => (await inspectSmilInlineMetrics())?.em.contrast ?? 0)
        .toBeGreaterThanOrEqual(4.5);
      const forcedActive = (await inspectSmilInlineMetrics())!;
      expect(forcedActive.activeBgAlpha, `forced-colors ${colorScheme} should paint active bg`).toBeGreaterThan(0);
      expect(forcedActive.containerContrast, `forced-colors ${colorScheme} container`).toBeGreaterThanOrEqual(4.5);
      expect(forcedActive.em.contrast, `forced-colors ${colorScheme} em`).toBeGreaterThanOrEqual(4.5);
      expect(forcedActive.strong.contrast, `forced-colors ${colorScheme} strong`).toBeGreaterThanOrEqual(4.5);
      expect(forcedActive.span.contrast, `forced-colors ${colorScheme} span`).toBeGreaterThanOrEqual(4.5);
      expect(forcedActive.link.contrast, `forced-colors ${colorScheme} a`).toBeGreaterThanOrEqual(4.5);
      expect(forcedActive.linkEm.contrast, `forced-colors ${colorScheme} a > em`).toBeGreaterThanOrEqual(4.5);
    }

    // 3. Highlight Off ('none') suppresses active highlight painting under forced colors (light and dark)
    const highlightSelect = page.locator('#read-aloud-highlight-style');
    await expect(highlightSelect).toBeVisible();
    await highlightSelect.selectOption('none');

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, forcedColors: 'active' });
      await expect
        .poll(async () => (await inspectSmilInlineMetrics())?.activeBgAlpha ?? 1)
        .toBe(0);
      const forcedOff = (await inspectSmilInlineMetrics())!;
      expect(forcedOff.activeBgAlpha).toBe(0);
      expect(forcedOff.activeOutlineStyle).toBe('none');
      expect(forcedOff.activeTextDecorationLine).toBe('none');
    }
  });

  test('shows visible #status-bar feedback for print-page validation and notes export during Read aloud without overflow', async ({
    page,
  }) => {
    const createPageListReadAloudEpub = (): Buffer => {
      const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

      const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:7c420001-3333-4444-8555-666677778888</dc:identifier>
    <dc:title>The Extraordinary Chronicles of the Lantern Harbor Watchtower</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

      const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Morning Watch</a></li>
      </ol>
    </nav>
    <nav epub:type="page-list">
      <h1>Page List</h1>
      <ol>
        <li><a href="chapter1.xhtml#p1">1</a></li>
      </ol>
    </nav>
  </body>
</html>`;

      const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Morning Watch</h1>
    <p id="p1">First sentence on the pier. Second sentence by the lighthouse!</p>
  </body>
</html>`;

      return buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
      ]);
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await installDeterministicSpeechStub(page);
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-status-feedback.epub',
      mimeType: 'application/epub+zip',
      buffer: createPageListReadAloudEpub(),
    });
    await expect(
      page.getByRole('heading', { level: 1, name: 'The Extraordinary Chronicles of the Lantern Harbor Watchtower' }),
    ).toBeVisible();

    const statusBar = page.locator('#status-bar');
    const statusRegion = page.locator('#status-region');

    // #status-bar is visibly rendered in reader mode (not collapsed to 1x1px)
    await expect(statusBar).toBeVisible();
    const initialBox = await statusBar.boundingBox();
    expect(initialBox).not.toBeNull();
    expect(initialBox!.width).toBeGreaterThan(100);
    expect(initialBox!.height).toBeGreaterThan(20);

    // Save a bookmark so Export notes is enabled
    await page.locator('#bookmark-toggle').click();
    await expect(statusRegion).toContainText('Bookmarked');

    // Start Read aloud playback -> passive polite announcements are suppressed
    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(statusRegion).toHaveAttribute('aria-live', 'off');

    // 1. Invalid print page "999" during Read aloud updates visible #status-bar
    await page.keyboard.press('Alt+KeyG');
    const pageInput = page.getByLabel('Go to print page');
    await expect(pageInput).toBeFocused();
    await pageInput.fill('999');
    await page.keyboard.press('Enter');

    await expect(statusRegion).toHaveText('Print page "999" not found.');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');
    const invalidPageBox = await statusBar.boundingBox();
    expect(invalidPageBox).not.toBeNull();
    expect(invalidPageBox!.width).toBeGreaterThan(100);
    expect(invalidPageBox!.height).toBeGreaterThan(20);
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

    // Close the TOC panel before switching to the narrow viewport (where open panels become modal bottom sheets)
    await page.keyboard.press('Escape');

    // 2. Export notes during Read aloud on a narrow viewport shows visible feedback and wraps without horizontal overflow
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('#more-menu-button').click();
    await page.locator('#menu-notes-toggle').click();
    const exportBtn = page.locator('#notes-export-button');
    await expect(exportBtn).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent('download'), exportBtn.click()]);
    expect(download.suggestedFilename()).toBe(
      'the-extraordinary-chronicles-of-the-lantern-harbor-watchtower-notes.md',
    );

    await expect(statusRegion).toHaveText(
      'Exported 1 bookmark to the-extraordinary-chronicles-of-the-lantern-harbor-watchtower-notes.md.',
    );
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');
    const exportBox = await statusBar.boundingBox();
    expect(exportBox).not.toBeNull();
    expect(exportBox!.width).toBeGreaterThan(100);
    expect(exportBox!.height).toBeGreaterThan(20);

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
  });

  test('audio-free single-fragment and multi-fragment SMIL fall back to speech synthesis with author highlight classes and idle cleanup', async ({
    page,
  }) => {
    const createAudioFreeSmilEpub = (options: {
      readonly id: string;
      readonly title: string;
      readonly bodyHtml: string;
      readonly parFragments: readonly string[];
    }): Buffer => {
      const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

      const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${options.id}</dc:identifier>
    <dc:title>${options.title}</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="media:active-class">active-item</meta>
    <meta property="media:playback-active-class">rendered-with-mo</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml" media-overlay="smil1"/>
    <item id="smil1" href="chapter1.smil" media-type="application/smil+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

      const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1</a></li>
      </ol>
    </nav>
  </body>
</html>`;

      const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Chapter 1</title>
    <style>
      .active-item { background-color: rgb(13, 146, 95); color: rgb(241, 241, 220); }
    </style>
  </head>
  <body>
    ${options.bodyHtml}
  </body>
</html>`;

      const parXml = options.parFragments
        .map(
          (fragmentId, idx) => `    <par id="par${idx + 1}">
      <text src="chapter1.xhtml#${fragmentId}"/>
    </par>`,
        )
        .join('\n');

      const smil1 = `<?xml version="1.0" encoding="UTF-8"?>
<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0">
  <body>
${parXml}
  </body>
</smil>`;

      return buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.smil', data: smil1, method: ZIP_METHOD_DEFLATE },
      ]);
    };

    const inspectSmilState = async () => {
      for (const frame of page.frames()) {
        if (!frame.url().startsWith('blob:')) continue;
        try {
          const state = await frame.evaluate(() => {
            const activeEls = Array.from(document.querySelectorAll<HTMLElement>('.-epub-media-overlay-active'));
            const active = activeEls[0] ?? null;
            const cs = active ? getComputedStyle(active) : null;
            return {
              activeIds: activeEls.map((el) => el.id),
              activeClasses: active ? Array.from(active.classList) : [],
              htmlClasses: Array.from(document.documentElement.classList),
              hasReadAloudAttr: active?.getAttribute('data-katha-read-aloud') === 'true',
              bg: cs?.backgroundColor ?? '',
              color: cs?.color ?? '',
            };
          });
          if (state) return state;
        } catch {
          // Frame may be navigating
        }
      }
      return null;
    };

    // 1. Single-fragment audio-free SMIL
    await installDeterministicSpeechStub(page);
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'smil-tts-single.epub',
      mimeType: 'application/epub+zip',
      buffer: createAudioFreeSmilEpub({
        id: 'urn:uuid:77777777-dddd-4222-8333-444444444444',
        title: 'SMIL Single Fragment TTS',
        bodyHtml:
          '<p id="excerpt">The harbor lantern glowed steadily above the stone pier until dawn.</p>',
        parFragments: ['excerpt'],
      }),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'SMIL Single Fragment TTS' })).toBeVisible();

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

    await expect.poll(async () => (await inspectSmilState())?.activeIds ?? []).toEqual(['excerpt']);
    const singleActive = (await inspectSmilState())!;
    expect(singleActive.htmlClasses).toContain('rendered-with-mo');
    expect(singleActive.activeClasses).toContain('active-item');
    expect(singleActive.activeClasses).toContain('-epub-media-overlay-active');
    expect(singleActive.hasReadAloudAttr).toBe(false);
    expect(singleActive.bg).toBe('rgb(13, 146, 95)');
    expect(singleActive.color).toBe('rgb(241, 241, 220)');

    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.map((u) => u.text))
      .toEqual(['The harbor lantern glowed steadily above the stone pier until dawn.']);

    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(async () => {
        const s = await inspectSmilState();
        return s ? s.activeIds.length === 0 && !s.htmlClasses.includes('rendered-with-mo') : false;
      })
      .toBe(true);

    // 2. Multi-fragment audio-free SMIL
    await page.locator('#back-to-library').click();
    await expect(page.locator('#library-view')).toBeVisible();
    await page.locator('#epub-file-input').setInputFiles({
      name: 'smil-tts-multi.epub',
      mimeType: 'application/epub+zip',
      buffer: createAudioFreeSmilEpub({
        id: 'urn:uuid:77777777-eeee-4222-8333-444444444444',
        title: 'SMIL Multi Fragment TTS',
        bodyHtml: [
          '<p><span id="first">First watch begins at twilight.</span> ',
          '<span id="second">Second watch checks the compass.</span> ',
          '<span id="third">Third watch trims the lantern wick.</span> ',
          '<span id="fourth">Fourth watch greets the morning tide.</span></p>',
        ].join(''),
        parFragments: ['first', 'second', 'third', 'fourth'],
      }),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'SMIL Multi Fragment TTS' })).toBeVisible();

    const beforeMultiCount = (await getSpeechStubSnapshot(page)).utterances.length;
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

    const expectedFragments = [
      { id: 'first', text: 'First watch begins at twilight.' },
      { id: 'second', text: 'Second watch checks the compass.' },
      { id: 'third', text: 'Third watch trims the lantern wick.' },
      { id: 'fourth', text: 'Fourth watch greets the morning tide.' },
    ];

    for (let i = 0; i < expectedFragments.length; i += 1) {
      const expected = expectedFragments[i]!;
      await expect.poll(async () => (await inspectSmilState())?.activeIds ?? []).toEqual([expected.id]);
      const stepState = (await inspectSmilState())!;
      expect(stepState.htmlClasses).toContain('rendered-with-mo');
      expect(stepState.activeClasses).toContain('active-item');
      expect(stepState.hasReadAloudAttr).toBe(false);

      await expect
        .poll(async () => (await getSpeechStubSnapshot(page)).utterances.slice(beforeMultiCount).length)
        .toBe(i + 1);
      const snap = await getSpeechStubSnapshot(page);
      expect(snap.utterances[beforeMultiCount + i]?.text).toBe(expected.text);

      expect(await finishCurrentUtterance(page)).toBe(true);
    }

    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(async () => {
        const s = await inspectSmilState();
        return s ? s.activeIds.length === 0 && !s.htmlClasses.includes('rendered-with-mo') : false;
      })
      .toBe(true);
  });

  test('suppresses all reader polite live regions during read-aloud and restores them on pause and stop', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);
    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    const politeRegionSelectors = [
      '#status-region',
      '#orientation-hint-banner',
      '#search-status',
      '#ai-model-list-status',
      '#ai-test-status',
      '#ai-illustrations-model-list-status',
      '#ai-illustrations-test-status',
    ];

    const expectAllPoliteLive = async (value: 'polite' | 'off'): Promise<void> => {
      for (const selector of politeRegionSelectors) {
        const locator = page.locator(selector);
        await expect(locator).toHaveAttribute('role', 'status');
        await expect(locator).toHaveAttribute('aria-live', value);
      }
    };

    await expectAllPoliteLive('polite');

    // Start speaking -> all polite live regions switch to aria-live="off"
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expectAllPoliteLive('off');

    // Assertive error regions remain assertive while speaking
    await expect(page.locator('#error-region')).toHaveAttribute('role', 'alert');
    await expect(page.locator('#error-region')).toHaveAttribute('aria-live', 'assertive');
    await expect(page.locator('#search-error')).toHaveAttribute('role', 'alert');
    await expect(page.locator('#ai-model-list-error')).toHaveAttribute('role', 'alert');
    await expect(page.locator('#ai-illustrations-model-list-error')).toHaveAttribute('role', 'alert');
    await expect(page.locator('#ai-test-error')).toHaveAttribute('role', 'alert');
    await expect(page.locator('#ai-illustrations-test-error')).toHaveAttribute('role', 'alert');

    // Pause -> all polite live regions return to aria-live="polite"
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
    await expectAllPoliteLive('polite');

    // Resume -> all polite live regions switch back to aria-live="off"
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expectAllPoliteLive('off');

    // Stop -> all polite live regions return to aria-live="polite"
    await page.locator('#read-aloud-stop').click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expectAllPoliteLive('polite');
  });

  test('delivers search and AI model-list errors via unsuppressed role="alert" regions during read-aloud and clears them on recovery', async ({
    page,
  }, testInfo) => {
    await installDeterministicSpeechStub(page);

    let failOpenAiModels = true;
    await page.route('https://api.openai.com/v1/models', async (route) => {
      if (failOpenAiModels) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: { message: 'Upstream model list failure' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'gpt-4.1-mini' },
            { id: 'gpt-image-1' },
          ],
        }),
      });
    });

    await openReadAloudBook(page);

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#search-status')).toHaveAttribute('aria-live', 'off');
    await expect(page.locator('#ai-model-list-status')).toHaveAttribute('aria-live', 'off');
    await expect(page.locator('#ai-illustrations-model-list-status')).toHaveAttribute('aria-live', 'off');

    // 1. Trigger a search error while Read Aloud is actively playing
    await page.evaluate(() => {
      const orig = Document.prototype.createTreeWalker;
      (window as unknown as Record<string, unknown>).__origCreateTreeWalker = orig;
      (window as unknown as Record<string, unknown>).__failSearchTreeWalker = true;
      Document.prototype.createTreeWalker = function (this: Document, ...args: Parameters<Document['createTreeWalker']>) {
        if ((window as unknown as Record<string, unknown>).__failSearchTreeWalker) {
          throw new Error('Search index unavailable');
        }
        return orig.apply(this, args);
      };
    });

    await page.locator('#search-toggle').click();
    await page.locator('#search-input').fill('harbor');
    await page.locator('#search-form button[type="submit"]').click();

    const searchError = page.locator('#search-panel [role="alert"]');
    await expect(searchError).toBeVisible();
    await expect(searchError).toHaveId('search-error');
    await expect(searchError).toContainText('Could not open this book');
    expect(await searchError.getAttribute('aria-live')).not.toBe('off');
    await expect(page.locator('#search-status')).toHaveAttribute('aria-live', 'off');

    // Restore createTreeWalker before running axe-core and subsequent recovery search
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__failSearchTreeWalker = false;
      const orig = (window as unknown as Record<string, unknown>).__origCreateTreeWalker as
        | Document['createTreeWalker']
        | undefined;
      if (orig) {
        Document.prototype.createTreeWalker = orig;
      }
    });

    await runAxeScan(page, testInfo, 'read-aloud search error alert');

    // Subsequent successful search clears the alert region
    await page.locator('#search-form button[type="submit"]').click();
    await expect(searchError).toBeHidden();
    await expect(searchError).toHaveText('');
    await expect(page.locator('#search-status')).toHaveText('1 result for "harbor"');
    await expect(page.locator('#search-status')).toHaveAttribute('aria-live', 'off');

    // Close search panel and open Reading Settings > AI tab while Read Aloud is still playing
    await page.locator('#search-toggle').click();
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

    // 2. Trigger a text AI model-list fetch error while Read Aloud is playing
    await page.locator('#ai-provider-select').selectOption('openai');
    await page.locator('#ai-api-key-input').fill(['test', 'key', 'ra-text', '1111'].join('-'));
    await page.getByRole('button', { name: 'Save key' }).click();

    const aiModelListError = page.locator('#ai-model-list-error');
    await expect(aiModelListError).toBeVisible();
    await expect(aiModelListError).toHaveAttribute('role', 'alert');
    expect(await aiModelListError.getAttribute('aria-live')).not.toBe('off');
    await expect(aiModelListError).toContainText("Couldn't load the model list from OpenAI");
    await expect(page.locator('#ai-model-list-status')).toHaveAttribute('aria-live', 'off');

    // 3. Trigger an illustration AI model-list fetch error while Read Aloud is playing
    await page.locator('#ai-illustrations-heading').click();
    await page.locator('#ai-illustrations-api-key-input').fill(['test', 'key', 'ra-img', '2222'].join('-'));
    await page.locator('#ai-illustrations-key-form button[type="submit"]').click();

    const illustrationsModelListError = page.locator('#ai-illustrations-model-list-error');
    await expect(illustrationsModelListError).toBeVisible();
    await expect(illustrationsModelListError).toHaveAttribute('role', 'alert');
    expect(await illustrationsModelListError.getAttribute('aria-live')).not.toBe('off');
    await expect(illustrationsModelListError).toContainText("Couldn't load the model list from OpenAI");
    await expect(page.locator('#ai-illustrations-model-list-status')).toHaveAttribute('aria-live', 'off');

    await runAxeScan(page, testInfo, 'read-aloud AI model-list error alerts');

    // Subsequent successful model-list fetches clear both alert regions
    failOpenAiModels = false;
    await page.locator('#ai-api-key-input').fill(['test', 'key', 'ra-text', '3333'].join('-'));
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(aiModelListError).toBeHidden();
    await expect(aiModelListError).toHaveText('');

    await page.locator('#ai-illustrations-api-key-input').fill(['test', 'key', 'ra-img', '4444'].join('-'));
    await page.locator('#ai-illustrations-key-form button[type="submit"]').click();
    await expect(illustrationsModelListError).toBeHidden();
    await expect(illustrationsModelListError).toHaveText('');
  });

  test('steps back within the active chapter via Previous sentence and Media Session previoustrack when read-aloud starts mid-chapter', async ({
    page,
  }, testInfo) => {
    await installDeterministicSpeechStub(page);
    await installMediaSessionStub(page);

    const ch2Paragraphs = Array.from({ length: 24 }, (_, idx) => {
      const n = idx + 1;
      return `<p>Chapter 2 Paragraph ${n} describes the harbor dusk settling over the stone lighthouse while distant foghorns echo across the bay.</p>`;
    }).join('\n');

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'long-tide-mid-chapter-prev.epub',
      mimeType: 'application/epub+zip',
      buffer: createMultiPageReflowEpub(undefined, {
        id: 'urn:uuid:88888888-2222-4333-8444-555555555599',
        ch2Body: ch2Paragraphs,
      }),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Long Tide' })).toBeVisible();

    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

    const readAloudBtn = page.locator('#read-aloud-toggle');
    const prevSentenceBtn = page.locator('#read-aloud-prev');
    const sectionIndicator = page.locator('#section-indicator');

    const getSavedOffset = async (): Promise<number> =>
      page.evaluate(() => {
        const raw = localStorage.getItem('katha:reading-position-journal');
        if (!raw) return -1;
        const journal = JSON.parse(raw) as {
          activeBookId: string | null;
          positions: Record<string, { sectionIndex: number; characterOffset: number }>;
        };
        if (!journal.activeBookId) return -1;
        return journal.positions[journal.activeBookId]?.characterOffset ?? -1;
      });

    const openTocAndSelect = async (label: string): Promise<void> => {
      const tocToggle = page.locator('#toc-toggle');
      if ((await tocToggle.getAttribute('aria-expanded')) !== 'true') {
        await tocToggle.click();
      }
      await page.getByRole('button', { name: label }).click();
      if ((await tocToggle.getAttribute('aria-expanded')) === 'true') {
        await tocToggle.click();
      }
    };

    // 1. Navigate to Chapter 2 and turn a page so read-aloud starts mid-chapter in Section 2 of 2
    await openTocAndSelect('Chapter 2: Harbor Dusk');
    await expect(sectionIndicator).toHaveText('Section 2 of 2');

    const ch2InitialOffset = await getSavedOffset();
    await page.locator('#next-section').click();
    await expect.poll(getSavedOffset).toBeGreaterThan(ch2InitialOffset);
    await expect(sectionIndicator).toHaveText('Section 2 of 2');

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toMatch(/Chapter 2 Paragraph \d+ describes/);

    const ch2StartText = (await inspectActiveHighlight(page)).text;
    const ch2StartMatch = /Chapter 2 Paragraph (\d+) describes/.exec(ch2StartText);
    expect(ch2StartMatch).not.toBeNull();
    const ch2StartParagraph = Number(ch2StartMatch![1]);
    expect(ch2StartParagraph).toBeGreaterThan(2);

    // #read-aloud-prev steps back one sentence within Chapter 2 instead of jumping to Chapter 1
    await prevSentenceBtn.click();
    await expect(sectionIndicator).toHaveText('Section 2 of 2');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toContain(`Chapter 2 Paragraph ${ch2StartParagraph - 1} describes`);

    // Media Session previoustrack steps back another sentence within Chapter 2
    expect(await triggerMediaSessionAction(page, 'previoustrack')).toBe(true);
    await expect(sectionIndicator).toHaveText('Section 2 of 2');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toContain(`Chapter 2 Paragraph ${ch2StartParagraph - 2} describes`);

    await runAxeScan(page, testInfo, 'read-aloud mid-chapter previous sentence');

    // 2. Stop, navigate to Chapter 1, turn a page mid-chapter, and verify #read-aloud-prev and previoustrack
    await page.locator('#read-aloud-stop').click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');

    await openTocAndSelect('Chapter 1: The Long Tide');
    await expect(sectionIndicator).toHaveText('Section 1 of 2');

    const ch1InitialOffset = await getSavedOffset();
    await page.locator('#next-section').click();
    await expect.poll(getSavedOffset).toBeGreaterThan(ch1InitialOffset);
    await expect(sectionIndicator).toHaveText('Section 1 of 2');

    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toMatch(/Paragraph \d+ describes/);

    const ch1StartText = (await inspectActiveHighlight(page)).text;
    const ch1StartMatch = /Paragraph (\d+) describes/.exec(ch1StartText);
    expect(ch1StartMatch).not.toBeNull();
    const ch1StartParagraph = Number(ch1StartMatch![1]);
    expect(ch1StartParagraph).toBeGreaterThan(2);

    await prevSentenceBtn.click();
    await expect(sectionIndicator).toHaveText('Section 1 of 2');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toContain(`Paragraph ${ch1StartParagraph - 1} describes`);

    expect(await triggerMediaSessionAction(page, 'previoustrack')).toBe(true);
    await expect(sectionIndicator).toHaveText('Section 1 of 2');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).text)
      .toContain(`Paragraph ${ch1StartParagraph - 2} describes`);
  });
});

// Minimal 1x1 transparent PNG for EPUB image and MathML annotation-xml fixtures.
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function createCustomReadAloudEpub(options: {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly style?: string;
  readonly navItems?: ReadonlyArray<{ readonly href: string; readonly label: string }>;
  readonly includeImage?: boolean;
}): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const imgManifest = options.includeImage
    ? '\n    <item id="img1" href="dot.png" media-type="image/png"/>'
    : '';
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${options.id}</dc:identifier>
    <dc:title>${options.title}</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en-US</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>${imgManifest}
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

  const navLinks = (options.navItems ?? [{ href: 'chapter1.xhtml', label: 'Chapter 1' }])
    .map((item) => `        <li><a href="${item.href}">${item.label}</a></li>`)
    .join('\n');
  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en-US">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
${navLinks}
      </ol>
    </nav>
  </body>
</html>`;

  const styleBlock = options.style ? `\n    <style>${options.style}</style>` : '';
  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:m="http://www.w3.org/1998/Math/MathML" lang="en-US" xml:lang="en-US">
  <head><title>${options.title}</title>${styleBlock}</head>
  <body>
    ${options.body}
  </body>
</html>`;

  const entries: Array<{ name: string; data: string | Buffer; method: typeof ZIP_METHOD_STORE | typeof ZIP_METHOD_DEFLATE }> = [
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
  ];
  if (options.includeImage) {
    entries.push({ name: 'OEBPS/dot.png', data: TINY_PNG_BYTES, method: ZIP_METHOD_STORE });
  }
  return buildZipBuffer(entries);
}

async function drainAllUtterances(page: Page, maxSteps = 120): Promise<SpeechStubSnapshot> {
  for (let i = 0; i < maxSteps; i += 1) {
    const advanced = await finishCurrentUtterance(page);
    if (!advanced) break;
    await page.waitForTimeout(20);
  }
  return getSpeechStubSnapshot(page);
}

test.describe('Read-aloud language switching, structure, images, MathML, and highlight styles', () => {
  test('speaks floated blocks in DOM order, segments headings and lists, preserves pause/resume position, updates speed up and down, and starts/resumes from navigated fragment', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);

    const epub = createCustomReadAloudEpub({
      id: 'urn:uuid:77777777-3100-4222-8333-444444444444',
      title: 'Harbor Structure Manual',
      style:
        '.float-right { float: right; width: 45%; } .float-left { float: left; width: 45%; } .clear { clear: both; } #read-from-here { margin-top: 1200px; padding-bottom: 1200px; }',
      navItems: [
        { href: 'chapter1.xhtml', label: 'Chapter 1: Overview' },
        { href: 'chapter1.xhtml#read-from-here', label: 'Read From Here Section' },
      ],
      body: `
        <p>Introductory harbor notice before sections.</p>
        <section id="floats">
          <p class="float-right">Paragraph 1: First logical block despite right float.</p>
          <p class="float-left">Paragraph 2: Second logical block despite left float.</p>
        </section>
        <section id="structure" class="clear">
          <h3>Text for testing TTS</h3>
          <p>The above heading should not have run into this text.</p>
          <p>This is a new paragraph.</p>
          <ul>
            <li>Red, green, blue</li>
            <li>One, two, three</li>
            <li>Alpha, bravo, charlie</li>
          </ul>
        </section>
        <section id="read-from-here">
          <h2>Read From Here Heading</h2>
          <p>First fragment sentence at the pier. Second fragment sentence by the buoy. Third fragment sentence near the channel. Fourth fragment sentence at the jetty.</p>
        </section>
      `,
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-structure.epub',
      mimeType: 'application/epub+zip',
      buffer: epub,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Structure Manual' })).toBeVisible();

    const readAloudBtn = page.locator('#read-aloud-toggle');

    // 1. Start from top: verify float DOM order and heading/paragraph/list segmentation
    await readAloudBtn.click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await getSpeechStubSnapshot(page)).utterances.length).toBeGreaterThanOrEqual(1);

    const fullSnap = await drainAllUtterances(page, 60);
    const texts = fullSnap.utterances.map((u) => u.text.trim());

    const p1FloatIdx = texts.findIndex((t) => t.includes('Paragraph 1:'));
    const p2FloatIdx = texts.findIndex((t) => t.includes('Paragraph 2:'));
    expect(p1FloatIdx).toBeGreaterThanOrEqual(0);
    expect(p2FloatIdx).toBeGreaterThan(p1FloatIdx);

    const h3Idx = texts.findIndex((t) => t === 'Text for testing TTS');
    const p1StructIdx = texts.findIndex((t) => t.startsWith('The above heading should not have run into this text'));
    const p2StructIdx = texts.findIndex((t) => t.startsWith('This is a new paragraph.'));
    const li1Idx = texts.findIndex((t) => t === 'Red, green, blue');
    const li2Idx = texts.findIndex((t) => t === 'One, two, three');
    const li3Idx = texts.findIndex((t) => t === 'Alpha, bravo, charlie');
    expect(h3Idx).toBeGreaterThanOrEqual(0);
    expect(p1StructIdx).toBeGreaterThan(h3Idx);
    expect(p2StructIdx).toBeGreaterThan(p1StructIdx);
    expect(li1Idx).toBeGreaterThan(p2StructIdx);
    expect(li2Idx).toBeGreaterThan(li1Idx);
    expect(li3Idx).toBeGreaterThan(li2Idx);

    // 2. Navigate via TOC to #read-from-here, start Read Aloud -> speaks from fragment, not intro
    const countBeforeFragment = (await getSpeechStubSnapshot(page)).utterances.length;
    await page.locator('#toc-toggle').click();
    await page.getByRole('button', { name: 'Read From Here Section' }).click();
    await page.locator('#toc-toggle').click();

    await readAloudBtn.click();
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.length)
      .toBeGreaterThan(countBeforeFragment);

    const fragStartSnap = await getSpeechStubSnapshot(page);
    const firstFragText = fragStartSnap.utterances[countBeforeFragment]?.text ?? '';
    expect(firstFragText).not.toContain('Introductory harbor notice');
    expect(firstFragText).toMatch(/Read From Here Heading|First fragment sentence/);

    // Advance one utterance, then pause and resume -> exact same utterance index, text, and highlight
    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.length)
      .toBeGreaterThanOrEqual(countBeforeFragment + 2);

    const snapBeforePause = await getSpeechStubSnapshot(page);
    const pausedIndex = snapBeforePause.utterances.length - 1;
    const pausedText = snapBeforePause.utterances[pausedIndex]!.text;
    const highlightBeforePause = (await inspectActiveHighlight(page)).text;
    expect(highlightBeforePause.length).toBeGreaterThan(0);

    await readAloudBtn.click(); // Pause
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
    await readAloudBtn.click(); // Resume
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'true');

    const snapAfterResume = await getSpeechStubSnapshot(page);
    expect(snapAfterResume.events).toContain('pause');
    expect(snapAfterResume.events).toContain('resume');
    expect(snapAfterResume.hasActive).toBe(true);
    expect(snapAfterResume.utterances.length).toBe(snapBeforePause.utterances.length);
    expect(snapAfterResume.utterances[pausedIndex]?.text).toBe(pausedText);
    expect((await inspectActiveHighlight(page)).text).toBe(highlightBeforePause);

    // 3. Speed selector updates rate up (1.5x) and down (0.75x)
    const rateSelect = page.locator('#read-aloud-rate');
    await expect(rateSelect).toBeVisible();
    const countBeforeRate = snapAfterResume.utterances.length;
    await rateSelect.selectOption('1.5');
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.length)
      .toBeGreaterThan(countBeforeRate);
    const fastSnap = await getSpeechStubSnapshot(page);
    expect(fastSnap.utterances.at(-1)?.rate).toBe(1.5);

    await rateSelect.selectOption('0.75');
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.length)
      .toBeGreaterThan(fastSnap.utterances.length);
    const slowSnap = await getSpeechStubSnapshot(page);
    expect(slowSnap.utterances.at(-1)?.rate).toBe(0.75);

    // 4. Advance one more sentence, stop via #read-aloud-stop, restart -> resumes at last spoken utterance
    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.length)
      .toBeGreaterThan(slowSnap.utterances.length);
    const beforeStopSnap = await getSpeechStubSnapshot(page);
    const lastSpokenBeforeStop = beforeStopSnap.utterances.at(-1)!.text;

    await page.locator('#read-aloud-stop').click();
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    expect((await getSpeechStubSnapshot(page)).hasActive).toBe(false);

    await readAloudBtn.click();
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.length)
      .toBeGreaterThan(beforeStopSnap.utterances.length);
    const resumedSnap = await getSpeechStubSnapshot(page);
    expect(resumedSnap.utterances.at(-1)?.text).toBe(lastSpokenBeforeStop);
  });

  test('switches voices automatically across 6 supported inline languages and returns to English', async ({ page }) => {
    await installDeterministicSpeechStub(page, [
      ...DEFAULT_STUB_VOICES,
      { voiceURI: 'voice-it-it', name: 'Italian Italy', lang: 'it-IT', localService: true, default: false },
      { voiceURI: 'voice-zh-cn', name: 'Chinese', lang: 'zh-CN', localService: true, default: false },
      { voiceURI: 'voice-hi-in', name: 'Hindi', lang: 'hi-IN', localService: true, default: false },
      { voiceURI: 'voice-ru-ru', name: 'Russian', lang: 'ru-RU', localService: true, default: false },
    ]);

    const epub = createCustomReadAloudEpub({
      id: 'urn:uuid:77777777-3200-4222-8333-444444444444',
      title: 'Multilingual Harbor Signals',
      body: `
        <p>Start of language testing.</p>
        <p lang="de" xml:lang="de">Guten Morgen.</p>
        <p lang="fr" xml:lang="fr">Bonjour.</p>
        <p lang="it" xml:lang="it">Buongiorno.</p>
        <p lang="zh-Hans" xml:lang="zh-Hans">早上好。</p>
        <p lang="hi" xml:lang="hi">सुप्रभात।</p>
        <p lang="ru" xml:lang="ru">Доброе утро.</p>
        <p>End of language testing.</p>
      `,
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'multilingual-signals.epub',
      mimeType: 'application/epub+zip',
      buffer: epub,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Multilingual Harbor Signals' })).toBeVisible();

    await page.locator('#read-aloud-toggle').click();
    await expect.poll(async () => (await getSpeechStubSnapshot(page)).utterances.length).toBeGreaterThanOrEqual(1);

    const snap = await drainAllUtterances(page, 60);
    const expected = [
      { needle: 'Guten Morgen', langPrefix: /^de\b/i, voiceURI: 'voice-de-de' },
      { needle: 'Bonjour', langPrefix: /^fr\b/i, voiceURI: 'voice-fr-fr' },
      { needle: 'Buongiorno', langPrefix: /^it\b/i, voiceURI: 'voice-it-it' },
      { needle: '早上好', langPrefix: /^zh\b/i, voiceURI: 'voice-zh-cn' },
      { needle: 'सुप्रभात', langPrefix: /^hi\b/i, voiceURI: 'voice-hi-in' },
      { needle: 'Доброе утро', langPrefix: /^ru\b/i, voiceURI: 'voice-ru-ru' },
      { needle: 'End of language testing', langPrefix: /^en\b/i, voiceURI: 'voice-en-us' },
    ];

    for (const item of expected) {
      const match = snap.utterances.find((u) => u.text.includes(item.needle));
      expect(match, `Expected utterance containing "${item.needle}"`).toBeDefined();
      expect(match!.lang).toMatch(item.langPrefix);
      expect(match!.voiceURI).toBe(item.voiceURI);
    }
  });

  test('announces missing voices for unsupported inline languages without forcing English voice and continues reading', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page, [
      { voiceURI: 'voice-en-us', name: 'English US', lang: 'en-US', localService: true, default: true },
    ]);

    const epub = createCustomReadAloudEpub({
      id: 'urn:uuid:77777777-3250-4222-8333-444444444444',
      title: 'Unsupported Voice Signals',
      body: `
        <p>Start of unsupported language test.</p>
        <p lang="de" xml:lang="de">Guten Morgen.</p>
        <p>End of language testing.</p>
      `,
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'unsupported-voice.epub',
      mimeType: 'application/epub+zip',
      buffer: epub,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Unsupported Voice Signals' })).toBeVisible();

    await page.locator('#read-aloud-toggle').click();
    await expect.poll(async () => (await getSpeechStubSnapshot(page)).utterances.length).toBeGreaterThanOrEqual(1);

    const snap = await drainAllUtterances(page, 60);
    const notice = snap.utterances.find((u) => /No voice available for (German|de)/i.test(u.text));
    expect(notice, 'Expected missing-voice notice for German').toBeDefined();

    const deUtterance = snap.utterances.find((u) => u.text.includes('Guten Morgen'));
    expect(deUtterance, 'Expected German phrase utterance').toBeDefined();
    expect(deUtterance!.lang).toMatch(/^de\b/i);
    expect(deUtterance!.voiceURI).toBeNull();

    const continued = snap.utterances.find((u) => u.text.includes('End of language testing'));
    expect(continued, 'Expected continuation in English').toBeDefined();
    expect(continued!.voiceURI).toBe('voice-en-us');
  });

  test('announces or skips image alt text via toggle, skips decorative images, and updates live highlight style', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);

    const expectedAlt = 'Harbor beacon shining over calm evening water';
    const epub = createCustomReadAloudEpub({
      id: 'urn:uuid:77777777-3300-4222-8333-444444444444',
      title: 'Harbor Images and Highlights',
      includeImage: true,
      body: `
        <p>Text before the image.</p>
        <p><img id="harbor-img" src="dot.png" alt="${expectedAlt}"/></p>
        <p>Text after the image.</p>
        <p>This text is before the decorative block image.</p>
        <div><img src="dot.png" role="presentation" alt=""/></div>
        <p>And this text is after the decorative block image.</p>
        <p>This sentence is before the inline image <img src="dot.png" role="presentation" alt=""/> and this sentence is after the inline image.</p>
      `,
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-images.epub',
      mimeType: 'application/epub+zip',
      buffer: epub,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Images and Highlights' })).toBeVisible();

    const readAloudBtn = page.locator('#read-aloud-toggle');
    await readAloudBtn.click();
    await expect.poll(async () => (await getSpeechStubSnapshot(page)).utterances.length).toBeGreaterThanOrEqual(1);

    // 1. Live highlight color switching (default -> blue -> none)
    const defaultBg = (await inspectActiveHighlight(page)).backgroundColor;
    expect(defaultBg).not.toBe('');
    expect(defaultBg).not.toBe('rgba(0, 0, 0, 0)');

    const highlightSelect = page.locator('#read-aloud-highlight-style');
    await highlightSelect.selectOption('blue');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).backgroundColor)
      .not.toBe(defaultBg);

    await highlightSelect.selectOption('none');
    await expect
      .poll(async () => (await inspectActiveHighlight(page)).backgroundColor)
      .toBe('rgba(0, 0, 0, 0)');

    await highlightSelect.selectOption('default');

    // 2. Drain utterances with #read-aloud-announce-images enabled (default)
    const snapOn = await drainAllUtterances(page, 60);
    const onTexts = snapOn.utterances.map((u) => u.text.trim());
    const beforeOnIdx = onTexts.findIndex((t) => t === 'Text before the image.');
    const altOnIdx = onTexts.findIndex((t, i) => i > beforeOnIdx && t === expectedAlt);
    const afterOnIdx = onTexts.findIndex((t, i) => i > altOnIdx && t === 'Text after the image.');
    expect(beforeOnIdx).toBeGreaterThanOrEqual(0);
    expect(altOnIdx).toBeGreaterThan(beforeOnIdx);
    expect(afterOnIdx).toBeGreaterThan(altOnIdx);

    // Block and inline decorative images (role="presentation", alt="") are skipped seamlessly
    const blockBeforeIdx = onTexts.findIndex((t) => t === 'This text is before the decorative block image.');
    const blockAfterIdx = onTexts.findIndex(
      (t, i) => i > blockBeforeIdx && t === 'And this text is after the decorative block image.',
    );
    expect(blockBeforeIdx).toBeGreaterThanOrEqual(0);
    expect(blockAfterIdx).toBe(blockBeforeIdx + 1);

    const inlineBeforeIdx = onTexts.findIndex((t) => /This sentence is before the inline image/i.test(t));
    const inlineAfterIdx = onTexts.findIndex(
      (t, i) => i >= inlineBeforeIdx && /this sentence is after the inline image/i.test(t),
    );
    expect(inlineBeforeIdx).toBeGreaterThanOrEqual(0);
    expect(inlineAfterIdx - inlineBeforeIdx).toBeLessThanOrEqual(1);

    // 3. Uncheck #read-aloud-announce-images, restart chapter -> image alt text is skipped
    await page.locator('#toc-toggle').click();
    await page.getByRole('button', { name: 'Chapter 1' }).click();
    await page.locator('#toc-toggle').click();

    await readAloudBtn.click();
    const announceImages = page.locator('#read-aloud-announce-images');
    await expect(announceImages).toBeVisible();
    await announceImages.uncheck();
    await page.locator('#read-aloud-stop').click();

    const countBeforeOff = (await getSpeechStubSnapshot(page)).utterances.length;
    await page.locator('#toc-toggle').click();
    await page.getByRole('button', { name: 'Chapter 1' }).click();
    await page.locator('#toc-toggle').click();

    await readAloudBtn.click();
    await expect
      .poll(async () => (await getSpeechStubSnapshot(page)).utterances.length)
      .toBeGreaterThan(countBeforeOff);

    const snapOff = await drainAllUtterances(page, 60);
    const offTexts = snapOff.utterances.slice(countBeforeOff).map((u) => u.text.trim());
    const beforeOffIdx = offTexts.findIndex((t) => t === 'Text before the image.');
    const afterOffIdx = offTexts.findIndex((t, i) => i > beforeOffIdx && t === 'Text after the image.');
    expect(beforeOffIdx).toBeGreaterThanOrEqual(0);
    expect(afterOffIdx).toBeGreaterThan(beforeOffIdx);
    expect(offTexts.some((t) => t === expectedAlt)).toBe(false);
  });

  test('speaks display and inline MathML with mathematical structure and suppresses annotation-xml fallback alt text', async ({
    page,
  }) => {
    await installDeterministicSpeechStub(page);

    const epub = createCustomReadAloudEpub({
      id: 'urn:uuid:77777777-3400-4222-8333-444444444444',
      title: 'Harbor MathML Formulas',
      includeImage: true,
      body: `
        <p>Text before display math.</p>
        <math xmlns="http://www.w3.org/1998/Math/MathML" display="block">
          <mi>&#x03C3;</mi>
          <mo>=</mo>
          <msqrt>
            <mfrac>
              <mn>1</mn>
              <mi>N</mi>
            </mfrac>
            <munderover>
              <mo>&#x2211;</mo>
              <mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow>
              <mi>N</mi>
            </munderover>
            <msup>
              <mrow><mo>(</mo><msub><mi>x</mi><mi>i</mi></msub><mo>-</mo><mi>&#x03BC;</mi><mo>)</mo></mrow>
              <mn>2</mn>
            </msup>
          </msqrt>
        </math>
        <p>Text after display math.</p>
        <p>Text before inline math.</p>
        <p>Golden ratio <math xmlns="http://www.w3.org/1998/Math/MathML" display="inline">
          <mi>&#x03C6;</mi>
          <mo>=</mo>
          <mfrac>
            <mrow><mn>1</mn><mo>+</mo><msqrt><mn>5</mn></msqrt></mrow>
            <mn>2</mn>
          </mfrac>
        </math> in inline prose.</p>
        <p>Text after inline math.</p>
        <p>Text before annotated math.</p>
        <math xmlns="http://www.w3.org/1998/Math/MathML" display="block">
          <semantics>
            <mrow>
              <mi>y</mi><mo>-</mo><msub><mi>y</mi><mn>1</mn></msub>
              <mo>=</mo>
              <mfrac>
                <mrow><msub><mi>y</mi><mn>2</mn></msub><mo>-</mo><msub><mi>y</mi><mn>1</mn></msub></mrow>
                <mrow><msub><mi>x</mi><mn>2</mn></msub><mo>-</mo><msub><mi>x</mi><mn>1</mn></msub></mrow>
              </mfrac>
              <mo>(</mo><mi>x</mi><mo>-</mo><msub><mi>x</mi><mn>1</mn></msub><mo>)</mo>
            </mrow>
            <annotation-xml encoding="application/xhtml+xml">
              <img xmlns="http://www.w3.org/1999/xhtml" src="dot.png" alt="MathML annotation fallback image description"/>
            </annotation-xml>
          </semantics>
        </math>
        <p>Text after annotated math.</p>
      `,
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-mathml.epub',
      mimeType: 'application/epub+zip',
      buffer: epub,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor MathML Formulas' })).toBeVisible();

    await page.locator('#read-aloud-toggle').click();
    await expect.poll(async () => (await getSpeechStubSnapshot(page)).utterances.length).toBeGreaterThanOrEqual(1);

    const snap = await drainAllUtterances(page, 120);
    const texts = snap.utterances.map((u) => u.text.trim());

    const beforeDisplayIdx = texts.findIndex((t) => /Text before display math/i.test(t));
    const afterDisplayIdx = texts.findIndex((t) => /Text after display math/i.test(t));
    expect(beforeDisplayIdx).toBeGreaterThanOrEqual(0);
    expect(afterDisplayIdx).toBeGreaterThan(beforeDisplayIdx);
    const displaySlice = texts.slice(beforeDisplayIdx + 1, afterDisplayIdx);
    const displayMath = displaySlice.find(
      (t) =>
        /sigma/i.test(t) &&
        /equals/i.test(t) &&
        /square root/i.test(t) &&
        /fraction/i.test(t) &&
        /sum/i.test(t) &&
        /squared/i.test(t),
    );
    expect(displayMath, `Expected structured display MathML speech in ${JSON.stringify(displaySlice)}`).toBeDefined();

    const beforeInlineIdx = texts.findIndex((t) => /Text before inline math/i.test(t));
    const afterInlineIdx = texts.findIndex((t) => /Text after inline math/i.test(t));
    expect(beforeInlineIdx).toBeGreaterThanOrEqual(0);
    expect(afterInlineIdx).toBeGreaterThan(beforeInlineIdx);
    const inlineSlice = texts.slice(beforeInlineIdx + 1, afterInlineIdx);
    const inlineMath = inlineSlice.find(
      (t) => /phi/i.test(t) && /equals/i.test(t) && /fraction/i.test(t) && /square root of 5/i.test(t) && /over 2/i.test(t),
    );
    expect(inlineMath, `Expected structured inline MathML speech in ${JSON.stringify(inlineSlice)}`).toBeDefined();

    const beforeAnnotatedIdx = texts.findIndex((t) => /Text before annotated math/i.test(t));
    const afterAnnotatedIdx = texts.findIndex((t) => /Text after annotated math/i.test(t));
    expect(beforeAnnotatedIdx).toBeGreaterThanOrEqual(0);
    expect(afterAnnotatedIdx).toBeGreaterThan(beforeAnnotatedIdx);
    const annotatedSlice = texts.slice(beforeAnnotatedIdx + 1, afterAnnotatedIdx);
    const annotatedMath = annotatedSlice.find(
      (t) =>
        /y\s+minus\s+y\s+sub\s+1/i.test(t) &&
        /y\s+sub\s+2/i.test(t) &&
        /x\s+sub\s+1/i.test(t) &&
        /equals/i.test(t) &&
        /(StartFraction|fraction|over)/i.test(t),
    );
    expect(annotatedMath, `Expected structured annotated MathML speech in ${JSON.stringify(annotatedSlice)}`).toBeDefined();
    expect(texts.some((t) => /MathML annotation fallback/i.test(t))).toBe(false);
  });
});
