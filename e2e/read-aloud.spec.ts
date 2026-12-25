import type { Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { assertKeyboardTabTraversal, runAxeScan } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

interface SpeechStubSnapshot {
  readonly spoken: readonly { readonly text: string; readonly lang: string }[];
  readonly events: readonly string[];
  readonly hasActive: boolean;
}

function createReadAloudEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-1111-4222-8333-444444444444</dc:identifier>
    <dc:title>The Harbor Signals</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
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
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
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
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Morning Watch</title></head>
  <body>
    <p>First sentence on the pier. Second sentence by the lighthouse! Third sentence before the storm?</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: Evening Bell</title></head>
  <body>
    <p>Fourth sentence in the harbor. Fifth sentence along the seawall.</p>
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

async function installDeterministicSpeechStub(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const spoken: Array<{ text: string; lang: string }> = [];
    const events: string[] = [];
    let activeUtterance: {
      text: string;
      lang: string;
      onend: ((ev: Event) => void) | null;
      onerror: ((ev: Event) => void) | null;
    } | null = null;

    class StubSpeechSynthesisUtterance {
      text: string;
      lang = '';
      onend: ((ev: Event) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      constructor(text = '') {
        this.text = text;
      }
    }

    const stubSynthesis = {
      speak(utterance: StubSpeechSynthesisUtterance) {
        activeUtterance = utterance;
        spoken.push({ text: utterance.text, lang: utterance.lang });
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

async function openReadAloudBook(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name: 'harbor-signals.epub',
    mimeType: 'application/epub+zip',
    buffer: createReadAloudEpub(),
  });
  await expect(page.getByRole('heading', { level: 1, name: 'The Harbor Signals' })).toBeVisible();
  await expect(page.locator('#read-aloud-toggle')).toBeVisible();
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

    // Finish second and third sentences -> returns to idle and announces completion
    expect(await finishCurrentUtterance(page)).toBe(true);
    snap = await getSpeechStubSnapshot(page);
    expect(snap.spoken.map((item) => item.text)).toEqual([
      'First sentence on the pier.',
      'Second sentence by the lighthouse!',
      'Third sentence before the storm?',
    ]);

    expect(await finishCurrentUtterance(page)).toBe(true);
    await expect(readAloudBtn).toHaveText('Read aloud');
    await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(statusRegion).toHaveAttribute('aria-live', 'polite');
    await expect(statusRegion).toHaveText('Finished reading section.');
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
    await page.locator('#reading-mode').selectOption('paginated');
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
          await page.locator('#typography-toggle').click();
          await page.locator('#typography-theme').selectOption(theme);
          await page.locator('#typography-toggle').click();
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

        await page.locator('#read-aloud-toggle').click();
        await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');

        // Verify no horizontal overflow and >= 44px target height
        const metrics = await page.evaluate(() => {
          const btn = document.getElementById('read-aloud-toggle');
          const rect = btn?.getBoundingClientRect();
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

function createMultiPageReflowEpub(flow?: 'scrolled-continuous'): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const flowMeta = flow ? `\n    <meta property="rendition:flow">${flow}</meta>` : '';
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88888888-2222-4333-8444-555555555555</dc:identifier>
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
    <p>Final chapter sentence at harbor dusk.</p>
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
      await page.locator('#reading-mode').selectOption('paginated');
      await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

      const readAloudBtn = page.locator('#read-aloud-toggle');
      const statusRegion = page.locator('#status-region');
      await readAloudBtn.click();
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
        await page.locator('#typography-toggle').click();
        await page.locator('#typography-theme').selectOption(theme);
        await page.locator('#typography-toggle').click();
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
      await readAloudBtn.click();
      await expect(readAloudBtn).toHaveAttribute('aria-pressed', 'mixed');
      await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBe(0);

      await readAloudBtn.click();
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

        await page.locator('#read-aloud-toggle').click();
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

        await page.locator('#read-aloud-toggle').click();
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

      await page.locator('#read-aloud-toggle').click();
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
      await page.locator('#read-aloud-toggle').click();
      await expect.poll(async () => (await inspectActiveHighlight(page)).count).toBe(0);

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
          await page.locator('#typography-toggle').click();
          await page.locator('#typography-theme').selectOption(mode.theme);
          await page.locator('#typography-toggle').click();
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
