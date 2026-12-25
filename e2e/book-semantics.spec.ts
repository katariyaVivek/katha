import AxeBuilder from '@axe-core/playwright';
import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { WCAG_TAGS } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

// Valid 1x1 PNG data URI for offline image fixtures
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function createSemanticPageListEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>Maritime Semantic Atlas</dc:title>
    <dc:creator>Clara Vance</dc:creator>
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
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: The Maritime Atlas</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Bell Tower</a></li>
      </ol>
    </nav>
    <nav epub:type="page-list">
      <h1>Pages</h1>
      <ol>
        <li><a href="chapter1.xhtml#p1">1</a></li>
        <li><a href="chapter1.xhtml#p2">2</a></li>
        <li><a href="chapter2.xhtml#p3">3</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
  <head><title>Chapter 1: The Maritime Atlas</title></head>
  <body>
    <span epub:type="pagebreak" id="p1" title="1"></span>
    <h1 id="h-atlas">Chapter 1: The Maritime Atlas</h1>
    <p>An overview of coastal landmarks and tidal schedules.</p>

    <h2 id="h-landmarks">Harbor Landmarks</h2>
    <ul>
      <li>North Breakwater</li>
      <li>Old Customs House</li>
    </ul>
    <ol>
      <li>Check the tide table</li>
      <li>Light the beacon</li>
    </ol>

    <h3 id="h-tides">Tide Schedule</h3>
    <table>
      <caption>Daily Harbor Tides</caption>
      <thead>
        <tr>
          <th scope="col">Time</th>
          <th scope="col">Height</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>06:15</td>
          <td>3.2 m</td>
        </tr>
        <tr>
          <td>18:40</td>
          <td>2.9 m</td>
        </tr>
      </tbody>
    </table>

    <span epub:type="pagebreak" id="p2" title="2"></span>
    <p><img src="${TINY_PNG_DATA_URI}" alt="Beacon tower at dusk" aria-describedby="beacon-desc" width="16" height="16"/></p>
    <p id="beacon-desc">A granite lighthouse standing on the eastern reef.</p>

    <figure>
      <img src="${TINY_PNG_DATA_URI}" alt="Harbor chart" width="16" height="16"/>
      <figcaption>Figure 1: Depth soundings across the outer bay.</figcaption>
    </figure>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
  <head><title>Chapter 2: The Bell Tower</title></head>
  <body>
    <span epub:type="pagebreak" id="p3" title="3"></span>
    <h1 id="h-bell">Chapter 2: The Bell Tower</h1>
    <h2 id="h-watch">Night Watch</h2>
    <p>The watchman surveyed the quiet harbor from the upper arch.</p>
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

function createMixedLanguageEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88888888-3333-4444-8555-666666666666</dc:identifier>
    <dc:title>Polyglot Letters</dc:title>
    <dc:creator>Elena Rostova</dc:creator>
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
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Greetings</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
  <head><title>Chapter 1: Greetings</title></head>
  <body>
    <h1>Chapter 1: Greetings</h1>
    <p>She opened the letter by the window.</p>
    <p lang="fr">Bonjour, mon ami!</p>
    <p>Then she read <span xml:lang="de">Guten Morgen!</span> aloud.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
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

async function assertAxeClean(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  expect(results.violations, `expected zero WCAG 2.2 AA violations in ${label}`).toEqual([]);
  expect(results.incomplete, `expected zero axe-core incomplete checks in ${label}`).toEqual([]);
}

test.describe('M2 book semantics and screen-reader accessibility', () => {
  test('exposes headings, lists, tables, image descriptions, and pagebreaks in the accessibility tree', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'maritime-semantic-atlas.epub',
      mimeType: 'application/epub+zip',
      buffer: createSemanticPageListEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Maritime Semantic Atlas' })).toBeVisible();
    const frame = await waitForChapterFrameWithText(page, 'Daily Harbor Tides');

    // Headings with proper levels
    await expect(frame.getByRole('heading', { level: 1, name: 'Chapter 1: The Maritime Atlas' })).toBeVisible();
    await expect(frame.getByRole('heading', { level: 2, name: 'Harbor Landmarks' })).toBeVisible();
    await expect(frame.getByRole('heading', { level: 3, name: 'Tide Schedule' })).toBeVisible();

    // Lists kept as real lists and listitems in the accessibility tree
    await expect(frame.getByRole('list')).toHaveCount(2);
    await expect(frame.getByRole('listitem').filter({ hasText: 'North Breakwater' })).toBeVisible();
    await expect(frame.getByRole('listitem').filter({ hasText: 'Light the beacon' })).toBeVisible();

    // Table kept as a real table with caption, headers, rows, and cells
    const table = frame.getByRole('table', { name: 'Daily Harbor Tides' });
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Time' })).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Height' })).toBeVisible();
    await expect(table.getByRole('cell', { name: '06:15' })).toBeVisible();
    await expect(table.getByRole('cell', { name: '3.2 m' })).toBeVisible();

    // Image descriptions: alt + aria-describedby + <figure>/<figcaption>
    const beaconImg = frame.getByRole('img', { name: 'Beacon tower at dusk' });
    await expect(beaconImg).toBeVisible();
    await expect(beaconImg).toHaveAccessibleDescription('A granite lighthouse standing on the eastern reef.');

    const figure = frame.getByRole('figure', { name: 'Figure 1: Depth soundings across the outer bay.' });
    await expect(figure).toBeVisible();
    const chartImg = frame.getByRole('img', { name: 'Harbor chart' });
    await expect(chartImg).toBeVisible();
    await expect(chartImg).toHaveAccessibleDescription('Figure 1: Depth soundings across the outer bay.');

    // Verify ARIA snapshot reflects semantic roles
    const snapshot = await frame.locator('body').ariaSnapshot();
    expect(snapshot).toContain('heading "Chapter 1: The Maritime Atlas" [level=1]');
    expect(snapshot).toContain('heading "Harbor Landmarks" [level=2]');
    expect(snapshot).toContain('list:');
    expect(snapshot).toContain('table "Daily Harbor Tides":');
    expect(snapshot).toContain('img "Beacon tower at dusk"');
    expect(snapshot).toContain('figure "Figure 1: Depth soundings across the outer bay."');

    // EPUB 3 pagebreak marker exposed with role="doc-pagebreak" and aria-label
    await expect(frame.locator('#p1')).toHaveAttribute('role', 'doc-pagebreak');
    await expect(frame.locator('#p1')).toHaveAttribute('aria-label', 'Page 1');
  });

  test('navigates headings via the Headings tab and Alt+]/Alt+[ keyboard commands without losing focus', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'maritime-headings.epub',
      mimeType: 'application/epub+zip',
      buffer: createSemanticPageListEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Maritime Semantic Atlas' })).toBeVisible();
    const ch1Frame = await waitForChapterFrameWithText(page, 'Daily Harbor Tides');

    // Open TOC panel and switch to Headings tab using keyboard only
    const tocToggle = page.getByRole('button', { name: 'Table of contents' });
    await tocToggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('navigation', { name: 'Table of contents' })).toBeVisible();

    const contentsTab = page.getByRole('tab', { name: 'Contents' });
    await contentsTab.focus();
    await page.keyboard.press('ArrowRight');
    const headingsTab = page.getByRole('tab', { name: 'Headings' });
    await expect(headingsTab).toBeFocused();
    await expect(headingsTab).toHaveAttribute('aria-selected', 'true');

    // Activate "Tide Schedule" heading from the list via keyboard Enter
    const tideHeadingBtn = page.getByRole('button', { name: /Heading level 3: Tide Schedule/i });
    await expect(tideHeadingBtn).toBeVisible();
    await tideHeadingBtn.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByRole('status')).toContainText('Moved to heading level 3: "Tide Schedule"');
    await expect
      .poll(async () => ch1Frame.evaluate(() => document.activeElement?.id ?? ''))
      .toBe('h-tides');

    // Host document focus must remain on the reader view, never dropped to BODY
    const hostActiveTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
    expect(hostActiveTag).not.toBe('BODY');

    // Press Alt+] to jump to the next heading across the section boundary into Chapter 2
    await page.keyboard.press('Alt+BracketRight');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    const ch2Frame = await waitForChapterFrameWithText(page, 'The watchman surveyed the quiet harbor');
    await expect(page.getByRole('status')).toContainText('Moved to heading level 1: "Chapter 2: The Bell Tower"');
    await expect
      .poll(async () => ch2Frame.evaluate(() => document.activeElement?.id ?? ''))
      .toBe('h-bell');

    // Press Alt+] again to move to Chapter 2's h2
    await page.keyboard.press('Alt+BracketRight');
    await expect(page.getByRole('status')).toContainText('Moved to heading level 2: "Night Watch"');
    await expect
      .poll(async () => ch2Frame.evaluate(() => document.activeElement?.id ?? ''))
      .toBe('h-watch');

    // Press Alt+[ to step back to Chapter 2's h1
    await page.keyboard.press('Alt+BracketLeft');
    await expect(page.getByRole('status')).toContainText('Moved to heading level 1: "Chapter 2: The Bell Tower"');
    await expect
      .poll(async () => ch2Frame.evaluate(() => document.activeElement?.id ?? ''))
      .toBe('h-bell');
  });

  test('navigates EPUB page-list print pages via Alt+G, Go to print page form, and page list buttons', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'maritime-pagelist.epub',
      mimeType: 'application/epub+zip',
      buffer: createSemanticPageListEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Maritime Semantic Atlas' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'Daily Harbor Tides');

    // Alt+G opens the Pages tab and focuses the print-page jump input
    await page.keyboard.press('Alt+KeyG');
    const pagesTab = page.getByRole('tab', { name: 'Pages' });
    await expect(pagesTab).toHaveAttribute('aria-selected', 'true');
    const pageInput = page.getByLabel('Go to print page');
    await expect(pageInput).toBeFocused();

    // Unknown print page keeps focus in the input and announces error
    await pageInput.fill('99');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status')).toContainText('Print page "99" not found.');
    await expect(pageInput).toBeFocused();

    // Valid print page "3" jumps to Chapter 2 and preserves focus
    await pageInput.fill('3');
    await page.keyboard.press('Enter');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await waitForChapterFrameWithText(page, 'The watchman surveyed the quiet harbor');
    await expect(page.getByRole('status')).toContainText('Moved to print page "3"');
    const hostActiveAfterFormJump = await page.evaluate(() => document.activeElement?.tagName ?? '');
    expect(hostActiveAfterFormJump).not.toBe('BODY');

    // Page list button "Page 2" jumps back to Chapter 1 and marks aria-current="page"
    const page2Btn = page.getByRole('button', { name: 'Page 2' });
    await page2Btn.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await waitForChapterFrameWithText(page, 'Daily Harbor Tides');
    await expect(page.getByRole('status')).toContainText('Moved to print page "2"');
    await expect(page2Btn).toHaveAttribute('aria-current', 'page');
    const hostActiveAfterButtonJump = await page.evaluate(() => document.activeElement?.tagName ?? '');
    expect(hostActiveAfterButtonJump).not.toBe('BODY');
  });

  test('exposes xml:lang and lang changes in DOM and switches read-aloud speech language', async ({ page }) => {
    await page.addInitScript(() => {
      const spoken: Array<{ text: string; lang: string; voiceURI: string | null }> = [];
      (window as unknown as { __kathaSpoken?: typeof spoken }).__kathaSpoken = spoken;

      const mockVoices = [
        { voiceURI: 'en-us', name: 'English US', lang: 'en-US', default: true, localService: true },
        { voiceURI: 'fr-fr', name: 'French FR', lang: 'fr-FR', default: false, localService: true },
        { voiceURI: 'de-de', name: 'German DE', lang: 'de-DE', default: false, localService: true },
      ];

      class MockUtterance {
        text: string;
        lang = '';
        rate = 1;
        voice: (typeof mockVoices)[number] | null = null;
        onstart: ((ev: Event) => void) | null = null;
        onend: ((ev: Event) => void) | null = null;
        onerror: ((ev: Event) => void) | null = null;
        onboundary: ((ev: Event) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }

      let speaking = false;
      const mockSynth = {
        get speaking() {
          return speaking;
        },
        paused: false,
        pending: false,
        getVoices: () => mockVoices,
        addEventListener: () => {},
        removeEventListener: () => {},
        cancel: () => {
          speaking = false;
        },
        pause: () => {},
        resume: () => {},
        speak: (utterance: MockUtterance) => {
          speaking = true;
          spoken.push({
            text: utterance.text,
            lang: utterance.lang,
            voiceURI: utterance.voice?.voiceURI ?? null,
          });
          setTimeout(() => {
            utterance.onstart?.(new Event('start'));
            setTimeout(() => {
              speaking = false;
              utterance.onend?.(new Event('end'));
            }, 15);
          }, 10);
        },
      };

      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        value: MockUtterance,
        configurable: true,
      });
      Object.defineProperty(window, 'speechSynthesis', {
        value: mockSynth,
        configurable: true,
      });
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'polyglot-letters.epub',
      mimeType: 'application/epub+zip',
      buffer: createMixedLanguageEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Polyglot Letters' })).toBeVisible();
    const frame = await waitForChapterFrameWithText(page, 'Guten Morgen!');

    // Verify xml:lang is mirrored onto lang in the rendered chapter DOM
    const langAudit = await frame.evaluate(() => {
      const rootLang = document.documentElement.getAttribute('lang');
      const frEl = document.querySelector('p[lang="fr"]');
      const deEl = document.querySelector('span[lang="de"]');
      return {
        rootLang,
        frLang: frEl?.getAttribute('lang') ?? null,
        deLang: deEl?.getAttribute('lang') ?? null,
        deText: deEl?.textContent?.trim() ?? null,
      };
    });
    expect(langAudit).toEqual({
      rootLang: 'en',
      frLang: 'fr',
      deLang: 'de',
      deText: 'Guten Morgen!',
    });

    // Start Read Aloud and verify speech switches language across en -> fr -> de
    await page.getByRole('button', { name: 'Read aloud' }).click();

    await expect
      .poll(
        async () => {
          const spoken = await page.evaluate(
            () =>
              (
                window as unknown as {
                  __kathaSpoken?: Array<{ text: string; lang: string; voiceURI: string | null }>;
                }
              ).__kathaSpoken ?? [],
          );
          return spoken.map((entry) => entry.lang);
        },
        { timeout: 10_000 },
      )
      .toEqual(expect.arrayContaining(['en', 'fr', 'de']));

    const spokenLog = await page.evaluate(
      () =>
        (
          window as unknown as {
            __kathaSpoken?: Array<{ text: string; lang: string; voiceURI: string | null }>;
          }
        ).__kathaSpoken ?? [],
    );
    const frEntry = spokenLog.find((entry) => entry.text.includes('Bonjour'));
    const deEntry = spokenLog.find((entry) => entry.text.includes('Guten Morgen'));
    expect(frEntry?.lang).toBe('fr');
    expect(frEntry?.voiceURI).toBe('fr-fr');
    expect(deEntry?.lang).toBe('de');
    expect(deEntry?.voiceURI).toBe('de-de');
  });

  test('passes axe-core WCAG 2.2 AA scans on Headings and Pages tabs across themes and 200% zoom', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const modes = [
      { name: 'desktop light', viewport: { width: 1280, height: 720 }, colorScheme: 'light' as const, forcedColors: 'none' as const },
      { name: 'desktop dark', viewport: { width: 1280, height: 720 }, colorScheme: 'dark' as const, forcedColors: 'none' as const },
      { name: 'forced-colors', viewport: { width: 1280, height: 720 }, colorScheme: 'light' as const, forcedColors: 'active' as const },
      { name: '200% zoom', viewport: { width: 640, height: 360 }, colorScheme: 'light' as const, forcedColors: 'none' as const },
    ];

    for (const mode of modes) {
      const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: mode.viewport,
        colorScheme: mode.colorScheme,
        forcedColors: mode.forcedColors,
      });
      const guard = await installOfflineGuard(context);

      try {
        const page = await context.newPage();
        await page.goto('/');
        await page.locator('#epub-file-input').setInputFiles({
          name: 'maritime-axe.epub',
          mimeType: 'application/epub+zip',
          buffer: createSemanticPageListEpub(),
        });

        await expect(page.getByRole('heading', { level: 1, name: 'Maritime Semantic Atlas' })).toBeVisible();
        await waitForChapterFrameWithText(page, 'Daily Harbor Tides');

        await page.getByRole('button', { name: 'Table of contents' }).click();
        await page.getByRole('tab', { name: 'Headings' }).click();
        await expect(page.getByRole('button', { name: /Heading level 2: Harbor Landmarks/i })).toBeVisible();
        await assertAxeClean(page, `${mode.name} (Headings tab)`);

        await page.getByRole('tab', { name: 'Pages' }).click();
        await expect(page.getByLabel('Go to print page')).toBeVisible();
        await assertAxeClean(page, `${mode.name} (Pages tab)`);

        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

        guard.assertNoBlockedRequests();
      } finally {
        await context.close();
      }
    }
  });
});
