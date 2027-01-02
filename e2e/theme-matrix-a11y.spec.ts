import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { applyThemeMatrixMode, runThemeMatrixAxeSweep, THEME_MATRIX_MODES } from './a11y';
import { expect, test } from './fixtures';
import {
  closeReadingSettings,
  openReadingSettings,
  selectReadingLayout,
  toggleNotesPanel,
  toggleWhosWho,
} from './toolbar-helpers';

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

function createReflowableEpub(title = 'The Lantern Harbor'): Buffer {
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:11111111-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>${title}</dc:title>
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
        <li>
          <a href="chapter1.xhtml">Chapter 1: Fog at the Pier</a>
          <ol>
            <li><a href="chapter1.xhtml#pier-watch">The Pier Watch</a></li>
          </ol>
        </li>
        <li><a href="chapter2.xhtml">Chapter 2: The Bell Tower</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p id="opening">First sentence on the pier. Second sentence by the lighthouse! Third sentence before the storm?</p>
    <h2 id="pier-watch">The Pier Watch</h2>
    <p>The harbor bells rang softly across the water at dusk while lanterns lit the quay.</p>
    <p><a id="web-link" href="https://example.org/harbor-almanac">Harbor Almanac</a></p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: The Bell Tower</h1>
    <p>Lanterns flickered along the stone steps above the quay as the tide turned.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createFootnoteEpub(): Buffer {
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:22222222-3333-4444-8555-666666666666</dc:identifier>
    <dc:title>Harbor Endnotes</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="endnotes" href="endnotes.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="endnotes"/>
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
        <li><a href="endnotes.xhtml">Endnotes</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1</h1>
    <p>The lantern keeper consulted the archive<a id="ref-en1" epub:type="noteref" href="endnotes.xhtml#en1">1</a> before dusk.</p>
  </body>
</html>`;

  const endnotes = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Endnotes</title></head>
  <body>
    <h1>Endnotes</h1>
    <ol>
      <li id="en1" epub:type="endnote">
        <p>Preserved in the <em>Municipal Harbor Archive</em>, folio <strong>IV</strong>.</p>
      </li>
    </ol>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/endnotes.xhtml', data: endnotes, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createFixedLayoutEpub(orientation?: 'landscape' | 'portrait' | 'auto'): Buffer {
  const orientationMeta = orientation ? `\n    <meta property="rendition:orientation">${orientation}</meta>` : '';
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:33333333-4444-4555-8666-777777777777</dc:identifier>
    <dc:title>Atlas of Lanterns</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>${orientationMeta}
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

  const makePage = (num: number, text: string) => `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Plate ${num}</title>
    <meta name="viewport" content="width=600, height=800"/>
  </head>
  <body>
    <h1>Plate ${num}</h1>
    <p>${text}</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    {
      name: 'OEBPS/page1.xhtml',
      data: makePage(1, 'First fixed-layout plate sentence. Second fixed-layout sentence.'),
      method: ZIP_METHOD_DEFLATE,
    },
    { name: 'OEBPS/page2.xhtml', data: makePage(2, 'Second fixed-layout plate.'), method: ZIP_METHOD_DEFLATE },
  ]);
}

function createTreasureIslandEpub(): Buffer {
  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:44444444-5555-4666-8777-888888888888</dc:identifier>
    <dc:title>Treasure Island</dc:title>
    <dc:creator>Robert Louis Stevenson</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: At the Benbow Inn</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: At the Benbow Inn</title></head>
  <body>
    <h1>Chapter 1: At the Benbow Inn</h1>
    <p>Jim Hawkins kept watch by the hearth of the Benbow Inn when Billy Bones arrived with his heavy sea-chest.</p>
    <p>"Bring me a glass of rum, lad," said Billy Bones, and Jim hurried to obey. Captain Bones paced the parlor floor.</p>
    <p>That evening Dr. Livesey rode up from the village. Doctor Livesey warned Billy Bones to keep his temper in check.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createUnsafePathTraversalEpub(): Buffer {
  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    {
      name: '../escape.xhtml',
      data: '<html xmlns="http://www.w3.org/1999/xhtml"><body>escape</body></html>',
      method: ZIP_METHOD_DEFLATE,
    },
  ]);
}

async function waitForChapterFrameWithText(page: Page, expectedText: string): Promise<Frame> {
  let matchedFrame: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            const text = await frame.evaluate(() => document.body?.textContent ?? '');
            if (text.includes(expectedText)) {
              matchedFrame = frame;
              return true;
            }
          } catch {
            // Frame may still be navigating
          }
        }
        return false;
      },
      { timeout: 10_000, message: `Expected blob: chapter iframe containing "${expectedText}"` },
    )
    .toBe(true);
  return matchedFrame!;
}

async function installDeterministicSpeechStub(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const voiceList = [
      { voiceURI: 'voice-en-us', name: 'English US', lang: 'en-US', localService: true, default: true },
      { voiceURI: 'voice-fr-fr', name: 'French France', lang: 'fr-FR', localService: true, default: false },
    ];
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
      },
      pause() {},
      resume() {},
      cancel() {
        activeUtterance = null;
      },
      getVoices() {
        return [...voiceList];
      },
      addEventListener() {},
      removeEventListener() {},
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
  });
}

async function countReadAloudMarks(page: Page, selector: string): Promise<number> {
  let count = 0;
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue;
    try {
      count += await frame.evaluate((sel) => document.querySelectorAll(sel).length, selector);
    } catch {
      // Frame may be detached
    }
  }
  return count;
}

async function selectTextInContentFrame(
  page: Page,
  selector: string,
  startOffset: number,
  endOffset: number,
): Promise<void> {
  const contentFrame = page.frames().find((frame) => frame !== page.mainFrame());
  expect(contentFrame).toBeTruthy();
  await contentFrame!.evaluate(
    ({ sel, start, end }) => {
      const el = document.querySelector(sel);
      if (!el || !el.firstChild) {
        throw new Error(`Missing text node in ${sel}`);
      }
      const range = document.createRange();
      range.setStart(el.firstChild, start);
      range.setEnd(el.firstChild, end);
      const selection = window.getSelection();
      if (!selection) {
        throw new Error('window.getSelection unavailable');
      }
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    },
    { sel: selector, start: startOffset, end: endOffset },
  );
}

test.describe('Full five-mode theme matrix WCAG 2.2 AA accessibility', () => {
  test('empty library shell passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await expect(page.locator('#library-view')).toBeVisible();
    await expect(page.locator('#book-list .book-item')).toHaveCount(0);

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix empty library shell', {
      beforeScan: async (p) => {
        await expect(p.locator('#library-view')).toBeVisible();
      },
    });
  });

  test('library invalid EPUB error alert passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'path-traversal.epub',
      mimeType: 'application/epub+zip',
      buffer: createUnsafePathTraversalEpub(),
    });

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/Unsafe EPUB archive rejected/i);

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix invalid EPUB error alert', {
      beforeScan: async (p) => {
        await expect(p.getByRole('alert')).toBeVisible();
      },
    });
  });

  test('library non-EPUB error alert passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Plain text notes', 'utf-8'),
    });

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/valid, DRM-free \.epub file/i);

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix non-EPUB error alert', {
      beforeScan: async (p) => {
        await expect(p.getByRole('alert')).toBeVisible();
      },
    });
  });

  test('library inline Undo removal banner passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    for (const [index, title] of (['First Harbor Book', 'Second Harbor Book'] as const).entries()) {
      await page.locator('#epub-file-input').setInputFiles({
        name: `undo-matrix-${index + 1}.epub`,
        mimeType: 'application/epub+zip',
        buffer: createReflowableEpub(title),
      });
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await waitForChapterFrameWithText(page, 'First sentence on the pier.');
      await page.getByRole('button', { name: 'Back to library' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    }

    await page.getByRole('button', { name: 'Remove Second Harbor Book' }).click();
    await expect(page.locator('#undo-remove-button')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix library Undo banner', {
      beforeScan: async (p) => {
        await expect(p.locator('#undo-remove-button')).toBeVisible();
      },
    });
  });

  test('paginated reflowable reader passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor-paginated.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix paginated reflowable reader', {
      beforeScan: async (p) => {
        await expect(p.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');
      },
    });
  });

  test('fixed-layout orientation hint banner and zoom controls pass axe-core across all five theme modes', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'atlas-landscape-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createFixedLayoutEpub('landscape'),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
    await expect(page.locator('foliate-fxl')).toBeVisible();
    await waitForChapterFrameWithText(page, 'First fixed-layout plate sentence.');
    await expect(page.locator('#orientation-hint-banner')).toBeVisible();
    await expect(page.locator('#fxl-zoom-group')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix fixed-layout orientation hint and zoom', {
      beforeScan: async (p) => {
        await expect(p.locator('#orientation-hint-banner')).toBeVisible();
        await expect(p.locator('#fxl-zoom-group')).toBeVisible();
      },
    });
  });

  test('fixed-layout Reading settings panel with #typography-disabled-hint passes axe-core across all five theme modes', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'atlas-settings-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createFixedLayoutEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First fixed-layout plate sentence.');

    await openReadingSettings(page);
    await expect(page.locator('#typography-disabled-hint')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix fixed-layout Reading settings panel', {
      beforeScan: async (p) => {
        await expect(p.locator('#typography-disabled-hint')).toBeVisible();
      },
    });
  });

  test('table of contents panel #toc-panel passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'lantern-harbor-toc.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    await page.getByRole('button', { name: 'Table of contents' }).click();
    await expect(page.locator('#toc-panel')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix TOC panel', {
      beforeScan: async (p) => {
        await expect(p.locator('#toc-panel')).toBeVisible();
      },
    });
  });

  test('footnote dialog #footnote-dialog passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-endnotes-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createFootnoteEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Endnotes' })).toBeVisible();
    const chapterFrame = await waitForChapterFrameWithText(page, 'The lantern keeper consulted the archive');

    await chapterFrame.locator('#ref-en1').click();
    await expect(page.locator('#footnote-dialog')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to note' })).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix footnote dialog', {
      beforeScan: async (p) => {
        await expect(p.locator('#footnote-dialog')).toBeVisible();
      },
    });
  });

  test('external link dialog #external-link-dialog passes axe-core across all five theme modes', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'external-link-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    const chapterFrame = await waitForChapterFrameWithText(page, 'Harbor Almanac');

    await chapterFrame.locator('#web-link').click();
    await expect(page.locator('#external-link-dialog')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix external link dialog', {
      beforeScan: async (p) => {
        await expect(p.locator('#external-link-dialog')).toBeVisible();
      },
    });
  });

  test('floating highlight selection bar #highlight-selection-bar passes axe-core across all five theme modes', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'highlight-selection-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    const selectionBar = page.locator('#highlight-selection-bar');
    await selectTextInContentFrame(page, '#opening', 0, 27);
    await expect(selectionBar).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix highlight selection bar', {
      beforeScan: async (p) => {
        if (!(await p.locator('#highlight-selection-bar').isVisible())) {
          await selectTextInContentFrame(p, '#opening', 0, 27);
        }
        await expect(p.locator('#highlight-selection-bar')).toBeVisible();
      },
    });
  });

  test('read-aloud paginated speaking passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await installDeterministicSpeechStub(page);
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'read-aloud-paginated-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

    await page.locator('#read-aloud-toggle').click();
    await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => countReadAloudMarks(page, 'span[data-katha-read-aloud="true"]')).toBeGreaterThan(0);

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix read-aloud paginated speaking', {
      beforeScan: async (p) => {
        await expect.poll(() => countReadAloudMarks(p, 'span[data-katha-read-aloud="true"]')).toBeGreaterThan(0);
      },
    });
  });

  test('read-aloud fixed-layout speaking passes axe-core across all five theme modes', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await installDeterministicSpeechStub(page);
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'read-aloud-fxl-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createFixedLayoutEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Atlas of Lanterns' })).toBeVisible();
    await expect(page.locator('foliate-fxl')).toBeVisible();
    await waitForChapterFrameWithText(page, 'First fixed-layout plate sentence.');

    await page.locator('#read-aloud-toggle').click();
    await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => countReadAloudMarks(page, 'span[data-katha-read-aloud="true"]')).toBeGreaterThan(0);

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix read-aloud fixed-layout speaking', {
      beforeScan: async (p) => {
        await expect.poll(() => countReadAloudMarks(p, 'span[data-katha-read-aloud="true"]')).toBeGreaterThan(0);
      },
    });
  });

  test('read-aloud active word highlight and open #read-aloud-controls pass axe-core across all five theme modes', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await installDeterministicSpeechStub(page);
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'read-aloud-word-controls-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    await page.locator('#read-aloud-toggle').click();
    await expect(page.locator('#read-aloud-controls')).toBeVisible();
    await expect.poll(() => countReadAloudMarks(page, 'span[data-katha-read-aloud="true"]')).toBeGreaterThan(0);

    const triggered = await page.evaluate(() => {
      const stub = (window as unknown as { __kathaSpeechStub?: { triggerBoundary: (i: number, l: number) => boolean } })
        .__kathaSpeechStub;
      return stub?.triggerBoundary(6, 8) ?? false;
    });
    expect(triggered).toBe(true);
    await expect.poll(() => countReadAloudMarks(page, 'span[data-katha-read-aloud-word="true"]')).toBe(1);

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix read-aloud word highlight and controls', {
      beforeScan: async (p) => {
        await expect(p.locator('#read-aloud-controls')).toBeVisible();
        await expect.poll(() => countReadAloudMarks(p, 'span[data-katha-read-aloud-word="true"]')).toBe(1);
      },
    });
  });

  test("Who's who panel #whos-who-panel passes axe-core across all five theme modes", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'treasure-island-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createTreasureIslandEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Treasure Island' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Jim Hawkins kept watch');

    await page.locator('#whos-who-toggle').click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-list li')).not.toHaveCount(0);

    await runThemeMatrixAxeSweep(page, testInfo, "theme-matrix Who's who panel", {
      beforeScan: async (p) => {
        await expect(p.locator('#whos-who-panel')).toBeVisible();
      },
    });
  });

  test('primary buttons maintain >= 4.5:1 hover contrast across light, sepia, dark, and high-contrast themes', async ({
    page,
  }) => {
    const explicitThemes = THEME_MATRIX_MODES.filter((mode) => mode.theme !== undefined);

    const parseRgb = (cssColor: string): [number, number, number] => {
      const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(cssColor);
      if (!match) {
        throw new Error(`Expected rgb()/rgba() color, got "${cssColor}"`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3])];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (channel: number): number => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const contrastRatio = (fgCss: string, bgCss: string): number => {
      const l1 = relativeLuminance(parseRgb(fgCss));
      const l2 = relativeLuminance(parseRgb(bgCss));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const resolveTokenRgb = async (tokenName: string): Promise<string> =>
      page.evaluate((token) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${token})`;
        document.body.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      }, tokenName);

    const assertHoveredContrast = async (
      selector: string,
      themeLabel: string,
      expectedHoverBgToken: string,
    ): Promise<void> => {
      const button = page.locator(selector);
      await expect(button).toBeVisible();
      await button.hover();

      const expectedHoverBg = await resolveTokenRgb(expectedHoverBgToken);
      const { color, backgroundColor } = await button.evaluate((el) => {
        const style = getComputedStyle(el);
        return { color: style.color, backgroundColor: style.backgroundColor };
      });

      expect(
        backgroundColor,
        `expected ${selector} in ${themeLabel} to use ${expectedHoverBgToken} on hover`,
      ).toBe(expectedHoverBg);

      const ratio = contrastRatio(color, backgroundColor);
      expect(
        ratio,
        `expected ${selector} hover contrast in ${themeLabel} (${color} on ${backgroundColor}) to be >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await expect(page.locator('#open-epub-button')).toBeVisible();

    // 1. Verify #open-epub-button hover contrast across all four explicit themes
    for (const mode of explicitThemes) {
      await applyThemeMatrixMode(page, mode);
      await assertHoveredContrast('#open-epub-button', mode.name, '--button-primary-hover-bg');
    }

    // 2. Verify disabled and aria-disabled="true" primary buttons do not change background on hover
    await applyThemeMatrixMode(page, explicitThemes[0]!);
    const defaultPrimaryBg = await resolveTokenRgb('--button-primary-bg');
    await page.evaluate(() => {
      const btn = document.querySelector('#open-epub-button');
      btn?.setAttribute('aria-disabled', 'true');
    });
    await page.mouse.move(0, 0);
    await page.locator('#open-epub-button').hover();
    const ariaDisabledBg = await page.locator('#open-epub-button').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(ariaDisabledBg).toBe(defaultPrimaryBg);
    await page.evaluate(() => {
      const btn = document.querySelector('#open-epub-button');
      btn?.removeAttribute('aria-disabled');
    });

    // 3. Open a book and verify AI settings primary save buttons across all four explicit themes
    await page.locator('#epub-file-input').setInputFiles({
      name: 'primary-button-hover-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(page.locator('#ai-provider-select')).toBeVisible();
    await expect(page.locator('#ai-save-key')).toBeVisible();
    await expect(page.locator('#ai-save-key')).toBeEnabled();

    for (const mode of explicitThemes) {
      await applyThemeMatrixMode(page, mode);
      await assertHoveredContrast('#ai-save-key', mode.name, '--button-primary-hover-bg');
    }

    await page.locator('#ai-provider-select').selectOption('custom');
    await expect(page.locator('#ai-save-custom-url')).toBeVisible();
    await expect(page.locator('#ai-save-key')).toBeDisabled();

    for (const mode of explicitThemes) {
      await applyThemeMatrixMode(page, mode);
      await assertHoveredContrast('#ai-save-custom-url', mode.name, '--button-primary-hover-bg');
    }

    // Verify native :disabled primary button does not change background on hover
    await applyThemeMatrixMode(page, explicitThemes[0]!);
    const disabledSaveKeyDefaultBg = await resolveTokenRgb('--button-primary-bg');
    await page.mouse.move(0, 0);
    await page.locator('#ai-save-key').hover({ force: true });
    const disabledSaveKeyBg = await page.locator('#ai-save-key').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(disabledSaveKeyBg).toBe(disabledSaveKeyDefaultBg);

    // 4. Return to library and verify .book-actions .primary-button keeps secondary-surface hover styling
    await closeReadingSettings(page);
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.locator('#book-list .book-actions .primary-button')).toBeVisible();

    for (const mode of explicitThemes) {
      await applyThemeMatrixMode(page, mode);
      await assertHoveredContrast('#book-list .book-actions .primary-button', mode.name, '--surface-strong');
    }
  });

  test('secondary buttons and select controls maintain >= 3.0:1 border contrast across light, sepia, dark, high-contrast, and prefers-contrast: more modes', async ({
    page,
  }) => {
    const explicitThemes = THEME_MATRIX_MODES.filter((mode) => mode.theme !== undefined);
    const contrastModes = [
      ...explicitThemes.map((mode) => ({
        name: mode.name,
        theme: mode.theme,
        colorScheme: mode.colorScheme,
        contrast: 'no-preference' as const,
      })),
      {
        name: 'prefers-contrast: more (light)',
        theme: undefined,
        colorScheme: 'light' as const,
        contrast: 'more' as const,
      },
      {
        name: 'prefers-contrast: more (dark)',
        theme: undefined,
        colorScheme: 'dark' as const,
        contrast: 'more' as const,
      },
    ];

    const applyBorderContrastMode = async (mode: (typeof contrastModes)[number]): Promise<void> => {
      await page.emulateMedia({
        colorScheme: mode.colorScheme,
        contrast: mode.contrast,
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      if (mode.theme === undefined) {
        await page.evaluate(() => {
          document.documentElement.removeAttribute('data-theme');
        });
        await expect(page.locator('html')).not.toHaveAttribute('data-theme');
        return;
      }
      await page.evaluate((theme) => {
        const readerView = document.getElementById('reader-view');
        const themeSelect = document.getElementById('typography-theme') as HTMLSelectElement | null;
        if (readerView && !readerView.hidden && themeSelect && !themeSelect.disabled) {
          themeSelect.value = theme;
          themeSelect.dispatchEvent(new Event('change', { bubbles: true }));
          return;
        }
        document.documentElement.setAttribute('data-theme', theme);
      }, mode.theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode.theme);
    };

    const parseRgba = (cssColor: string): [number, number, number, number] => {
      const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(cssColor);
      if (!match) {
        throw new Error(`Expected rgb()/rgba() color, got "${cssColor}"`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
    };

    const compositeOver = (
      [fr, fg, fb, fa]: [number, number, number, number],
      [br, bg, bb]: [number, number, number, number],
      opacity = 1,
    ): [number, number, number] => {
      const alpha = Math.max(0, Math.min(1, fa * opacity));
      return [fr * alpha + br * (1 - alpha), fg * alpha + bg * (1 - alpha), fb * alpha + bb * (1 - alpha)];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (channel: number): number => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const compositedContrastRatio = (fgCss: string, bgCss: string, opacity = 1): number => {
      const bg = parseRgba(bgCss);
      const fg = compositeOver(parseRgba(fgCss), bg, opacity);
      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance([bg[0], bg[1], bg[2]]);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const resolveTokenRgb = async (tokenName: string): Promise<string> =>
      page.evaluate((token) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${token})`;
        document.body.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      }, tokenName);

    const assertBorderContrast = async (
      selector: string,
      themeLabel: string,
      bgTokens: readonly string[] = ['--bg', '--surface', '--surface-elevated'],
    ): Promise<void> => {
      const control = page.locator(selector);
      await expect(control).toBeVisible();
      const { borderColor, opacity } = await control.evaluate((el) => {
        const style = getComputedStyle(el);
        return { borderColor: style.borderTopColor, opacity: Number.parseFloat(style.opacity || '1') };
      });
      for (const bgToken of bgTokens) {
        const bgColor = await resolveTokenRgb(bgToken);
        const ratio = compositedContrastRatio(borderColor, bgColor, opacity);
        expect(
          ratio,
          `expected ${selector} border contrast in ${themeLabel} (${borderColor} on ${bgToken}=${bgColor}) to be >= 3.0:1`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'border-contrast-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    await openReadingSettings(page);
    await expect(page.locator('#typography-theme')).toBeVisible();
    await expect(page.locator('#typography-reset')).toBeVisible();

    for (const mode of explicitThemes) {
      await applyThemeMatrixMode(page, mode);
      await assertBorderContrast('#typography-reset', mode.name);
      await assertBorderContrast('#typography-theme', mode.name);
    }

    // Also verify system dark preference without explicit data-theme attribute
    await page.emulateMedia({ colorScheme: 'dark', contrast: 'no-preference', forcedColors: 'none', reducedMotion: 'no-preference' });
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-theme');
    });
    await assertBorderContrast('#typography-reset', 'prefers-color-scheme: dark (no data-theme)');
    await assertBorderContrast('#typography-theme', 'prefers-color-scheme: dark (no data-theme)');

    // Verify mobile reader chrome toggle and bottom sheet action buttons across all themes and prefers-contrast: more
    await closeReadingSettings(page);
    await page.setViewportSize({ width: 375, height: 667 });
    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('#reader-chrome-toggle')).toBeVisible();

    for (const mode of contrastModes) {
      await applyBorderContrastMode(mode);
      await assertBorderContrast('#reader-chrome-toggle', `mobile ${mode.name}`);
    }

    await openReadingSettings(page);
    await expect(page.locator('#bottom-sheet-expand')).toBeVisible();
    await expect(page.locator('#bottom-sheet-close')).toBeVisible();

    for (const mode of contrastModes) {
      await applyBorderContrastMode(mode);
      await assertBorderContrast('#bottom-sheet-expand', `mobile ${mode.name}`);
      await assertBorderContrast('#bottom-sheet-close', `mobile ${mode.name}`);
    }

    // Verify library card secondary .button and .book-actions .primary-button border contrast on mobile and desktop
    await page.locator('#bottom-sheet-close').click();
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.locator('#book-list .book-actions .primary-button')).toBeVisible();
    await expect(page.locator('#book-list .book-actions .button:not(.primary-button)')).toBeVisible();

    for (const mode of contrastModes) {
      await applyBorderContrastMode(mode);
      await assertBorderContrast('#book-list .book-actions .button:not(.primary-button)', `mobile ${mode.name}`);
    }

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.emulateMedia({ colorScheme: 'light', contrast: 'no-preference', forcedColors: 'none', reducedMotion: 'no-preference' });
    const assertSurfaceStrongBorderContrast = async (themeLabel: string): Promise<void> => {
      await page.mouse.move(0, 0);
      await assertBorderContrast('#book-list .book-cover', themeLabel, [
        '--bg',
        '--surface',
        '--surface-elevated',
        '--surface-strong',
      ]);
      const primaryButton = page.locator('#book-list .book-actions .primary-button');
      await primaryButton.hover();
      const expectedHoverBg = await resolveTokenRgb('--surface-strong');
      const hoveredBg = await primaryButton.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(
        hoveredBg,
        `expected hovered #book-list .book-actions .primary-button in ${themeLabel} to use --surface-strong`,
      ).toBe(expectedHoverBg);
      await assertBorderContrast('#book-list .book-actions .primary-button', `${themeLabel} (hover)`, [
        '--surface-strong',
      ]);
      await page.mouse.move(0, 0);
    };

    for (const mode of explicitThemes) {
      await applyThemeMatrixMode(page, mode);
      await assertBorderContrast('#book-list .book-actions .primary-button', mode.name);
      await assertBorderContrast('#book-list .book-actions .button:not(.primary-button)', mode.name);
      await assertSurfaceStrongBorderContrast(mode.name);
    }

    // Also verify system dark preference without explicit data-theme attribute on library cards
    await page.emulateMedia({ colorScheme: 'dark', contrast: 'no-preference', forcedColors: 'none', reducedMotion: 'no-preference' });
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-theme');
    });
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    await assertSurfaceStrongBorderContrast('prefers-color-scheme: dark (no data-theme)');
  });

  test('prefers-contrast: more without data-theme restores toolbar/footer button borders, 2px floating bar border, and accent selected tabs on desktop and mobile', async ({
    page,
  }) => {
    const contrastModes = [
      { name: 'prefers-contrast: more (light)', colorScheme: 'light' as const },
      { name: 'prefers-contrast: more (dark)', colorScheme: 'dark' as const },
    ];

    const parseRgba = (cssColor: string): [number, number, number, number] => {
      const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(cssColor);
      if (!match) {
        throw new Error(`Expected rgb()/rgba() color, got "${cssColor}"`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
    };

    const compositeOver = (
      [fr, fg, fb, fa]: [number, number, number, number],
      [br, bg, bb]: [number, number, number, number],
      opacity = 1,
    ): [number, number, number] => {
      const alpha = Math.max(0, Math.min(1, fa * opacity));
      return [fr * alpha + br * (1 - alpha), fg * alpha + bg * (1 - alpha), fb * alpha + bb * (1 - alpha)];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (channel: number): number => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const compositedContrastRatio = (fgCss: string, bgCss: string, opacity = 1): number => {
      const bg = parseRgba(bgCss);
      const fg = compositeOver(parseRgba(fgCss), bg, opacity);
      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance([bg[0], bg[1], bg[2]]);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const resolveTokenRgb = async (tokenName: string): Promise<string> =>
      page.evaluate((token) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${token})`;
        document.body.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      }, tokenName);

    const applySystemIncreasedContrast = async (colorScheme: 'light' | 'dark'): Promise<void> => {
      await page.emulateMedia({
        colorScheme,
        contrast: 'more',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
      await page.evaluate(() => {
        document.documentElement.removeAttribute('data-theme');
      });
      await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    };

    const assertControlBorder = async (selector: string, label: string): Promise<void> => {
      const control = page.locator(selector);
      await expect(control).toBeVisible();
      const expectedBorder = await resolveTokenRgb('--border');
      const { borderColor, opacity } = await control.evaluate((el) => {
        const style = getComputedStyle(el);
        return { borderColor: style.borderTopColor, opacity: Number.parseFloat(style.opacity || '1') };
      });
      const [, , , alpha] = parseRgba(borderColor);
      expect(alpha, `expected ${selector} border in ${label} to be opaque, got ${borderColor}`).toBe(1);
      expect(borderColor, `expected ${selector} border in ${label} to match var(--border)`).toBe(expectedBorder);
      for (const bgToken of ['--bg', '--surface'] as const) {
        const bgColor = await resolveTokenRgb(bgToken);
        const ratio = compositedContrastRatio(borderColor, bgColor, opacity);
        expect(
          ratio,
          `expected ${selector} border contrast in ${label} (${borderColor} on ${bgToken}=${bgColor}) to be >= 3.0:1`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    };

    const assertSelectedTab = async (selector: string, label: string): Promise<void> => {
      const tab = page.locator(selector);
      await expect(tab).toBeVisible();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const expectedBg = await resolveTokenRgb('--accent');
      const expectedFg = await resolveTokenRgb('--accent-fg');
      const { backgroundColor, color } = await tab.evaluate((el) => {
        const style = getComputedStyle(el);
        return { backgroundColor: style.backgroundColor, color: style.color };
      });
      expect(backgroundColor, `expected ${selector} background in ${label} to match var(--accent)`).toBe(expectedBg);
      expect(color, `expected ${selector} color in ${label} to match var(--accent-fg)`).toBe(expectedFg);
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'prefers-contrast-parity.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    for (const mode of contrastModes) {
      await applySystemIncreasedContrast(mode.colorScheme);
      await assertControlBorder('#back-to-library', `desktop ${mode.name}`);
      await assertControlBorder('#more-menu-button', `desktop ${mode.name}`);
      await assertControlBorder('#next-section', `desktop ${mode.name}`);

      // Verify selected segmented tabs across Contents, Settings, Notes, and Who's who
      await page.locator('#toc-toggle').click();
      await assertSelectedTab('#toc-tab-contents', `desktop ${mode.name}`);
      await page.locator('#toc-toggle').click();

      await openReadingSettings(page);
      await assertSelectedTab('#settings-tab-display', `desktop ${mode.name}`);
      await closeReadingSettings(page);

      await toggleNotesPanel(page);
      await assertSelectedTab('#notes-tab-bookmarks', `desktop ${mode.name}`);
      await toggleNotesPanel(page);

      await toggleWhosWho(page);
      await assertSelectedTab('#whos-who-tab-list', `desktop ${mode.name}`);
      await toggleWhosWho(page);
    }

    // Verify mobile (360x640) toolbar/footer buttons, 2px floating bar border, and selected segmented tab
    await page.setViewportSize({ width: 360, height: 640 });
    await expect(page.locator('#reader-floating-bar')).toBeVisible();

    for (const mode of contrastModes) {
      await applySystemIncreasedContrast(mode.colorScheme);
      await assertControlBorder('#reader-floating-bar .reader-toolbar-button >> nth=0', `mobile ${mode.name}`);
      await assertControlBorder('#next-section', `mobile ${mode.name}`);

      const floatingBarStyle = await page.locator('#reader-floating-bar').evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          borderTopWidth: style.borderTopWidth,
          borderTopColor: style.borderTopColor,
          boxShadow: style.boxShadow,
        };
      });
      const expectedBorder = await resolveTokenRgb('--border');
      expect(
        floatingBarStyle.borderTopWidth,
        `expected .reader-floating-bar border-width in mobile ${mode.name} to be 2px`,
      ).toBe('2px');
      expect(
        floatingBarStyle.borderTopColor,
        `expected .reader-floating-bar border-color in mobile ${mode.name} to match var(--border)`,
      ).toBe(expectedBorder);
      expect(
        floatingBarStyle.boxShadow,
        `expected .reader-floating-bar box-shadow in mobile ${mode.name} to be none`,
      ).toBe('none');

      await openReadingSettings(page);
      await assertSelectedTab('#settings-tab-display', `mobile ${mode.name}`);
      await page.locator('#bottom-sheet-close').click();
    }
  });

  test('AI illustrations disclosure badge uses forced-colors system colors with opaque border and >= 3.0:1 contrast', async ({
    page,
  }) => {
    const parseRgba = (cssColor: string): [number, number, number, number] => {
      const rgbMatch = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(cssColor);
      if (rgbMatch) {
        return [
          Number(rgbMatch[1]),
          Number(rgbMatch[2]),
          Number(rgbMatch[3]),
          rgbMatch[4] === undefined ? 1 : Number(rgbMatch[4]),
        ];
      }
      const srgbMatch = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/.exec(cssColor);
      if (srgbMatch) {
        return [
          Number(srgbMatch[1]) * 255,
          Number(srgbMatch[2]) * 255,
          Number(srgbMatch[3]) * 255,
          srgbMatch[4] === undefined ? 1 : Number(srgbMatch[4]),
        ];
      }
      throw new Error(`Expected rgb()/rgba() or color(srgb ...) color, got "${cssColor}"`);
    };

    const compositeOver = (
      [fr, fg, fb, fa]: [number, number, number, number],
      [br, bg, bb]: [number, number, number, number],
      opacity = 1,
    ): [number, number, number] => {
      const alpha = Math.max(0, Math.min(1, fa * opacity));
      return [fr * alpha + br * (1 - alpha), fg * alpha + bg * (1 - alpha), fb * alpha + bb * (1 - alpha)];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (channel: number): number => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const compositedContrastRatio = (fgCss: string, bgCss: string, opacity = 1): number => {
      const bg = parseRgba(bgCss);
      const fg = compositeOver(parseRgba(fgCss), bg, opacity);
      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance([bg[0], bg[1], bg[2]]);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const resolveSystemColor = async (keyword: string): Promise<string> =>
      page.evaluate((colorKeyword) => {
        const probe = document.createElement('span');
        probe.style.forcedColorAdjust = 'none';
        probe.style.color = colorKeyword;
        document.body.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      }, keyword);

    const readBadgeStyle = async () =>
      page.locator('#ai-illustrations-heading').evaluate((el) => {
        const buttonStyle = getComputedStyle(el);
        const afterStyle = getComputedStyle(el, '::after');
        return {
          buttonOutlineColor: buttonStyle.outlineColor,
          buttonOutlineStyle: buttonStyle.outlineStyle,
          color: afterStyle.color,
          backgroundColor: afterStyle.backgroundColor,
          borderColor: afterStyle.borderTopColor,
          borderStyle: afterStyle.borderTopStyle,
          borderWidth: afterStyle.borderTopWidth,
          opacity: Number.parseFloat(afterStyle.opacity || '1'),
        };
      });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'ai-disclosure-forced-colors.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(page.locator('#settings-tabpanel-ai')).toBeVisible();

    const heading = page.locator('#ai-illustrations-heading');
    await expect(heading).toBeVisible();

    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme, forcedColors: 'active', reducedMotion: 'no-preference' });
      await page.evaluate(() => {
        document.documentElement.removeAttribute('data-theme');
      });

      const buttonFace = await resolveSystemColor('ButtonFace');
      const buttonText = await resolveSystemColor('ButtonText');
      const highlight = await resolveSystemColor('Highlight');
      const opaqueHighlight = await resolveSystemColor('rgb(from Highlight r g b / 1)');
      const highlightText = await resolveSystemColor('HighlightText');

      const label = `forced-colors (${colorScheme})`;

      // Collapsed state: ButtonFace background, ButtonText foreground, solid opaque ButtonText border
      await expect(heading).toHaveAttribute('aria-expanded', 'false');
      const collapsed = await readBadgeStyle();
      expect(collapsed.backgroundColor, `collapsed badge background in ${label}`).toBe(buttonFace);
      expect(collapsed.color, `collapsed badge color in ${label}`).toBe(buttonText);
      expect(collapsed.borderStyle, `collapsed badge border style in ${label}`).toBe('solid');
      expect(collapsed.borderColor, `collapsed badge border color in ${label}`).toBe(buttonText);
      expect(parseRgba(collapsed.borderColor)[3], `collapsed badge border alpha in ${label}`).toBe(1);
      expect(
        compositedContrastRatio(collapsed.borderColor, collapsed.backgroundColor, collapsed.opacity),
        `collapsed badge border contrast in ${label}`,
      ).toBeGreaterThanOrEqual(3.0);

      // Expanded state: Highlight background, HighlightText foreground, solid opaque HighlightText border
      await heading.click();
      await expect(heading).toHaveAttribute('aria-expanded', 'true');
      const expanded = await readBadgeStyle();
      expect(expanded.backgroundColor, `expanded badge background in ${label}`).toBe(opaqueHighlight);
      expect(expanded.color, `expanded badge color in ${label}`).toBe(highlightText);
      expect(expanded.borderStyle, `expanded badge border style in ${label}`).toBe('solid');
      expect(expanded.borderColor, `expanded badge border color in ${label}`).toBe(highlightText);
      expect(parseRgba(expanded.borderColor)[3], `expanded badge border alpha in ${label}`).toBe(1);
      expect(
        compositedContrastRatio(expanded.borderColor, expanded.backgroundColor, expanded.opacity),
        `expanded badge border contrast in ${label}`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        compositedContrastRatio(expanded.color, expanded.backgroundColor, expanded.opacity),
        `expanded badge foreground contrast in ${label}`,
      ).toBeGreaterThanOrEqual(3.0);

      // Hovering expanded button preserves system-colored badge
      await heading.hover();
      const hovered = await readBadgeStyle();
      expect(hovered.backgroundColor, `hovered expanded badge background in ${label}`).toBe(opaqueHighlight);
      expect(hovered.color, `hovered expanded badge color in ${label}`).toBe(highlightText);
      expect(hovered.borderColor, `hovered expanded badge border color in ${label}`).toBe(highlightText);

      // Keyboard focus on expanded button preserves system-colored badge and Highlight focus outline
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(heading).toBeFocused();
      const focused = await readBadgeStyle();
      expect(focused.backgroundColor, `focused expanded badge background in ${label}`).toBe(opaqueHighlight);
      expect(focused.color, `focused expanded badge color in ${label}`).toBe(highlightText);
      expect(focused.borderColor, `focused expanded badge border color in ${label}`).toBe(highlightText);
      expect(focused.buttonOutlineStyle, `focused expanded button outline style in ${label}`).toBe('solid');
      expect(focused.buttonOutlineColor, `focused expanded button outline color in ${label}`).toBe(highlight);

      // Collapse again for next palette iteration
      await heading.click();
      await expect(heading).toHaveAttribute('aria-expanded', 'false');
    }
  });

  test('highlight note input placeholder uses var(--muted) with opacity 1 and >= 4.5:1 contrast across light, sepia, dark, and high-contrast themes', async ({
    page,
  }) => {
    const explicitThemes = THEME_MATRIX_MODES.filter((mode) => mode.theme !== undefined);

    const parseRgba = (cssColor: string): [number, number, number, number] => {
      const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(cssColor);
      if (!match) {
        throw new Error(`Expected rgb()/rgba() color, got "${cssColor}"`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
    };

    const compositeOver = (
      [fr, fg, fb, fa]: [number, number, number, number],
      [br, bg, bb]: [number, number, number, number],
      opacity = 1,
    ): [number, number, number] => {
      const alpha = Math.max(0, Math.min(1, fa * opacity));
      return [fr * alpha + br * (1 - alpha), fg * alpha + bg * (1 - alpha), fb * alpha + bb * (1 - alpha)];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (channel: number): number => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const compositedContrastRatio = (fgCss: string, bgCss: string, opacity = 1): number => {
      const bg = parseRgba(bgCss);
      const fg = compositeOver(parseRgba(fgCss), bg, opacity);
      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance([bg[0], bg[1], bg[2]]);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const resolveTokenRgb = async (tokenName: string): Promise<string> =>
      page.evaluate((token) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${token})`;
        document.body.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      }, tokenName);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'highlight-placeholder-contrast-matrix.epub',
      mimeType: 'application/epub+zip',
      buffer: createReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'The Lantern Harbor' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First sentence on the pier.');

    await page.locator('#notes-toggle').click();
    await expect(page.locator('#notes-panel')).toBeVisible();
    await page.locator('#notes-tab-highlights').click();
    await expect(page.locator('#notes-tab-highlights')).toHaveAttribute('aria-selected', 'true');

    const noteInput = page.locator('#highlight-note-input');
    await expect(noteInput).toBeVisible();

    for (const mode of explicitThemes) {
      await applyThemeMatrixMode(page, mode);

      const expectedMuted = await resolveTokenRgb('--muted');
      const { placeholderColor, placeholderOpacity, backgroundColor } = await noteInput.evaluate((el) => {
        const inputStyle = getComputedStyle(el);
        const placeholderStyle = getComputedStyle(el, '::placeholder');
        return {
          placeholderColor: placeholderStyle.color,
          placeholderOpacity: Number.parseFloat(placeholderStyle.opacity || '1'),
          backgroundColor: inputStyle.backgroundColor,
        };
      });

      expect(
        placeholderColor,
        `expected #highlight-note-input::placeholder color in ${mode.name} to match var(--muted)`,
      ).toBe(expectedMuted);
      expect(
        placeholderOpacity,
        `expected #highlight-note-input::placeholder opacity in ${mode.name} to be 1`,
      ).toBe(1);

      const ratio = compositedContrastRatio(placeholderColor, backgroundColor, placeholderOpacity);
      expect(
        ratio,
        `expected #highlight-note-input::placeholder contrast in ${mode.name} (${placeholderColor} on ${backgroundColor}) to be >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('forced-colors active toolbar, hovered TOC, and hovered Who’s who map controls keep Highlight system colors and opacity 1', async ({
    page,
  }) => {
    const createLargeCastEpub = (): Buffer => {
      const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:55555555-6666-4777-8888-999999999999</dc:identifier>
    <dc:title>Harbor Guild</dc:title>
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
        <li><a href="chapter1.xhtml">Chapter 1: The Guild Hall</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Sea Wall</a></li>
      </ol>
    </nav>
  </body>
</html>`;

      const names = [
        'Clara Vance',
        'Arthur Pendelton',
        'Beatrice Holloway',
        'Daniel Mercer',
        'Eleanor Briggs',
        'Frederick Hollis',
        'Grace Lindholm',
        'Henry Caldwell',
        'Irene Foster',
        'Julian Carver',
        'Katherine Doyle',
        'Lawrence Sutton',
        'Margaret Quinn',
        'Nathaniel Brooks',
        'Olivia Grant',
        'Patrick Rowan',
        'Rebecca Halvorsen',
        'Samuel Okafor',
      ];
      const paragraphs = names
        .map(
          (name, idx) =>
            `<p>${name} greeted ${names[(idx + 1) % names.length]} at the harbor table and spoke quietly with ${name} before dusk.</p>`,
        )
        .join('\n    ');

      const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: The Guild Hall</title></head>
  <body>
    <h1>Chapter 1: The Guild Hall</h1>
    ${paragraphs}
  </body>
</html>`;

      const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Sea Wall</title></head>
  <body>
    <h1>Chapter 2: The Sea Wall</h1>
    <p>Clara Vance walked along the sea wall while Arthur Pendelton rang the evening bell.</p>
  </body>
</html>`;

      return buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
      ]);
    };

    const resolveSystemColor = async (keyword: string): Promise<string> =>
      page.evaluate((colorKeyword) => {
        const probe = document.createElement('span');
        probe.style.forcedColorAdjust = 'none';
        probe.style.color = colorKeyword;
        document.body.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      }, keyword);

    const resolveAuthorTokenRgb = async (tokenName: string): Promise<string> =>
      page.evaluate((token) => {
        const probe = document.createElement('span');
        probe.style.forcedColorAdjust = 'none';
        probe.style.color = `var(${token})`;
        document.body.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      }, tokenName);

    const readControlStyle = async (selector: string) =>
      page.locator(selector).evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          backgroundColor: cs.backgroundColor,
          color: cs.color,
          borderColor: cs.borderTopColor,
          opacity: Number.parseFloat(cs.opacity || '1'),
          outlineColor: cs.outlineColor,
          outlineStyle: cs.outlineStyle,
          outlineWidth: cs.outlineWidth,
        };
      });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-guild-forced-colors.epub',
      mimeType: 'application/epub+zip',
      buffer: createLargeCastEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Guild' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Clara Vance greeted Arthur Pendelton');

    // Advance to Chapter 2 so all 18 characters from Chapter 1 are in the no-spoiler read prefix
    // and the Relationship Map renders #whos-who-map-show-all (> 15 characters).
    await page.locator('#next-section').click();
    await waitForChapterFrameWithText(page, 'Clara Vance walked along the sea wall');

    const bookmarkBtn = page.locator('#bookmark-toggle');
    await bookmarkBtn.click();
    await expect(bookmarkBtn).toHaveAttribute('aria-pressed', 'true');

    const viewports = [
      { width: 640, height: 360, label: '640x360' },
      { width: 1280, height: 720, label: '1280x720' },
    ] as const;

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      for (const colorScheme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme, forcedColors: 'active', reducedMotion: 'no-preference' });
        await page.evaluate(() => {
          document.documentElement.removeAttribute('data-theme');
        });

        const label = `${viewport.label} forced-colors (${colorScheme})`;
        const highlight = await resolveSystemColor('Highlight');
        const opaqueHighlight = await resolveSystemColor('rgb(from Highlight r g b / 1)');
        const highlightText = await resolveSystemColor('HighlightText');
        const authorPrimaryBg = await resolveAuthorTokenRgb('--button-primary-bg');
        const authorAccent = await resolveAuthorTokenRgb('--accent');

        // 1. Pressed #bookmark-toggle in .reader-toolbar (resting, hovered, and :focus-visible)
        await expect(bookmarkBtn).toBeVisible();
        await expect(bookmarkBtn).toHaveAttribute('aria-pressed', 'true');
        await page.mouse.move(0, 0);

        const bookmarkRest = await readControlStyle('#bookmark-toggle');
        expect(bookmarkRest.backgroundColor, `#bookmark-toggle bg must not leak --button-primary-bg in ${label}`).not.toBe(
          authorPrimaryBg,
        );
        expect(bookmarkRest.backgroundColor, `#bookmark-toggle bg in ${label}`).toBe(opaqueHighlight);
        expect(bookmarkRest.color, `#bookmark-toggle color in ${label}`).toBe(highlightText);
        expect(bookmarkRest.borderColor, `#bookmark-toggle border in ${label}`).toBe(highlight);
        expect(bookmarkRest.opacity, `#bookmark-toggle opacity in ${label}`).toBe(1);

        await bookmarkBtn.hover();
        const bookmarkHover = await readControlStyle('#bookmark-toggle');
        expect(
          bookmarkHover.backgroundColor,
          `hovered #bookmark-toggle bg must not leak --button-primary-bg in ${label}`,
        ).not.toBe(authorPrimaryBg);
        expect(bookmarkHover.backgroundColor, `hovered #bookmark-toggle bg in ${label}`).toBe(opaqueHighlight);
        expect(bookmarkHover.color, `hovered #bookmark-toggle color in ${label}`).toBe(highlightText);
        expect(bookmarkHover.borderColor, `hovered #bookmark-toggle border in ${label}`).toBe(highlight);
        expect(bookmarkHover.opacity, `hovered #bookmark-toggle opacity in ${label}`).toBe(1);

        // Verify :focus-visible outline on #bookmark-toggle
        await bookmarkBtn.focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(bookmarkBtn).toBeFocused();
        const bookmarkFocus = await readControlStyle('#bookmark-toggle');
        expect(bookmarkFocus.outlineStyle, `focused #bookmark-toggle outline style in ${label}`).toBe('solid');
        expect(bookmarkFocus.outlineColor, `focused #bookmark-toggle outline color in ${label}`).toBe(highlight);

        // 2. Hovered active TOC item .toc-button[aria-current='location']
        await page.locator('#toc-toggle').click();
        await expect(page.locator('#toc-panel')).toBeVisible();

        const activeTocBtn = page.locator(".toc-button[aria-current='location']");
        await expect(activeTocBtn).toBeVisible();
        await activeTocBtn.hover();

        const tocHover = await readControlStyle(".toc-button[aria-current='location']");
        expect(tocHover.backgroundColor, `hovered active TOC bg must not leak --accent in ${label}`).not.toBe(
          authorAccent,
        );
        expect(tocHover.backgroundColor, `hovered active TOC bg in ${label}`).toBe(opaqueHighlight);
        expect(tocHover.color, `hovered active TOC color in ${label}`).toBe(highlightText);
        expect(tocHover.borderColor, `hovered active TOC border in ${label}`).toBe(highlight);
        expect(tocHover.opacity, `hovered active TOC opacity in ${label}`).toBe(1);

        // Close TOC panel (via bottom-sheet close at compact viewport or #toc-toggle at desktop)
        const sheetClose = page.locator('#bottom-sheet-close');
        if (await sheetClose.isVisible()) {
          await sheetClose.click();
        } else {
          await page.locator('#toc-toggle').click();
        }
        await expect(page.locator('#toc-panel')).not.toBeVisible();

        // 3. Hovered pressed Who's who map Show all button
        await toggleWhosWho(page);
        await expect(page.locator('#whos-who-panel')).toBeVisible();
        await page.locator('#whos-who-tab-map').click();
        const showAllBtn = page.locator('#whos-who-map-show-all');
        await expect(showAllBtn).toBeVisible();
        if ((await showAllBtn.getAttribute('aria-pressed')) !== 'true') {
          await showAllBtn.click();
        }
        await expect(showAllBtn).toHaveAttribute('aria-pressed', 'true');
        await showAllBtn.hover();

        const showAllHover = await readControlStyle('#whos-who-map-show-all');
        expect(showAllHover.backgroundColor, `hovered Show all bg must not leak --accent in ${label}`).not.toBe(
          authorAccent,
        );
        expect(showAllHover.backgroundColor, `hovered Show all bg in ${label}`).toBe(opaqueHighlight);
        expect(showAllHover.color, `hovered Show all color in ${label}`).toBe(highlightText);
        expect(showAllHover.borderColor, `hovered Show all border in ${label}`).toBe(highlight);
        expect(showAllHover.opacity, `hovered Show all opacity in ${label}`).toBe(1);

        // Close Who's who panel before next iteration
        if (await sheetClose.isVisible()) {
          await sheetClose.click();
        } else {
          await toggleWhosWho(page);
        }
        await expect(page.locator('#whos-who-panel')).not.toBeVisible();
      }
    }
  });
});
