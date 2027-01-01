import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { assertKeyboardTabTraversal } from './a11y';
import { expect, test } from './fixtures';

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

const STUB_VOICES: readonly StubVoiceDescriptor[] = [
  { voiceURI: 'voice-en-us', name: 'English US', lang: 'en-US', localService: true, default: true },
  { voiceURI: 'voice-fr-fr', name: 'French France', lang: 'fr-FR', localService: true, default: false },
];

function createRichReflowableEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:11112222-3333-4444-8555-666677778888</dc:identifier>
    <dc:title>Harbor Keyboard Almanac</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="endnotes" href="endnotes.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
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
        <li><a href="chapter1.xhtml">Chapter 1: Morning Beacon</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: Evening Tide</a></li>
        <li><a href="endnotes.xhtml">Endnotes</a></li>
      </ol>
    </nav>
    <nav epub:type="page-list">
      <h1>Pages</h1>
      <ol>
        <li><a href="chapter1.xhtml#pg1">1</a></li>
        <li><a href="chapter2.xhtml#pg2">2</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 1: Morning Beacon</title></head>
  <body>
    <span id="pg1" epub:type="pagebreak" title="1"></span>
    <h1>Chapter 1: Morning Beacon</h1>
    <p id="opening">First beacon sentence on the stone pier. Second compass sentence by the harbor wall. Third lantern sentence before dawn.</p>
    <p>
      The keeper rang the brass bell<a id="ref1" href="#fn1" epub:type="noteref">[1]</a>
      and logged the archive note<a id="ref-en1" href="endnotes.xhtml#en1" epub:type="noteref">[2]</a>.
    </p>
    <p>Consult the <a id="web-link" href="https://example.org/harbor-guide">Harbor Reference Guide</a> for charts.</p>
    <h2>Watch Schedule</h2>
    <p>Every watch recorded wind, tide, and compass bearing in neat ink.</p>
    <aside id="fn1" epub:type="footnote">
      <p>The brass bell was cast in <em>1882</em> for the northern pier. <a href="#ref1" role="doc-backlink">Back</a></p>
    </aside>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 2: Evening Tide</title></head>
  <body>
    <span id="pg2" epub:type="pagebreak" title="2"></span>
    <h1>Chapter 2: Evening Tide</h1>
    <p id="ch2-opening">Fourth tide sentence near the breakwater. Fifth starlight sentence above the harbor.</p>
    <p>A distant compass beacon blinked twice across the quiet channel.</p>
  </body>
</html>`;

  const endnotes = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Endnotes</title></head>
  <body>
    <h1>Endnotes</h1>
    <ol>
      <li id="en1" epub:type="endnote">
        <p>Archived in the <em>Harbor Ledger</em>, folio <strong>IV</strong>. <a href="chapter1.xhtml#ref-en1" role="doc-backlink">Back</a></p>
      </li>
    </ol>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/endnotes.xhtml', data: endnotes, method: ZIP_METHOD_DEFLATE },
  ]);
}

function createFixedLayoutLandscapeEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:aaaa1111-bbbb-4ccc-8ddd-eeee22223333</dc:identifier>
    <dc:title>Atlas of Lanterns</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:layout">pre-paginated</meta>
    <meta property="rendition:orientation">landscape</meta>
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
    <meta name="viewport" content="width=800, height=600"/>
  </head>
  <body>
    <h1>Plate ${num}</h1>
    <p>${text}</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page1.xhtml', data: makePage(1, 'First fixed-layout plate.'), method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page2.xhtml', data: makePage(2, 'Second fixed-layout plate.'), method: ZIP_METHOD_DEFLATE },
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
            // Frame may still be loading
          }
        }
        return false;
      },
      { timeout: 15_000, message: `Expected blob: chapter iframe containing "${expectedText}"` },
    )
    .toBe(true);
  return matchedFrame!;
}

async function waitForPaginatorRelocateAfter(page: Page, action: () => Promise<void>): Promise<void> {
  await page.evaluate(() => {
    const paginator = document.querySelector('foliate-paginator');
    const win = window as unknown as { __kathaNextRelocate?: Promise<void> };
    if (!paginator) {
      win.__kathaNextRelocate = Promise.resolve();
      return;
    }
    win.__kathaNextRelocate = new Promise<void>((resolve) => {
      let sawRelocate = false;
      let idleRaf1 = 0;
      let idleRaf2 = 0;
      const done = () => {
        paginator.removeEventListener('relocate', onRelocate);
        cancelAnimationFrame(idleRaf1);
        cancelAnimationFrame(idleRaf2);
        clearTimeout(fallbackTimer);
        resolve();
      };
      const scheduleSettle = () => {
        cancelAnimationFrame(idleRaf1);
        cancelAnimationFrame(idleRaf2);
        idleRaf1 = requestAnimationFrame(() => {
          idleRaf2 = requestAnimationFrame(() => {
            if (sawRelocate) {
              done();
            }
          });
        });
      };
      const onRelocate = () => {
        sawRelocate = true;
        scheduleSettle();
      };
      const fallbackTimer = setTimeout(done, 1500);
      paginator.addEventListener('relocate', onRelocate);
    });
  });
  await action();
  await page.evaluate(async () => {
    const win = window as unknown as { __kathaNextRelocate?: Promise<void> };
    await win.__kathaNextRelocate;
    delete win.__kathaNextRelocate;
  });
}

async function openEpub(
  page: Page,
  buffer: Buffer,
  fileName: string,
  expectedHeading: string,
  expectedText: string,
): Promise<Frame> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name: fileName,
    mimeType: 'application/epub+zip',
    buffer,
  });
  await expect(page.getByRole('heading', { level: 1, name: expectedHeading })).toBeVisible();
  return waitForChapterFrameWithText(page, expectedText);
}

async function selectTextInFrame(
  frame: Frame,
  selector: string,
  startOffset: number,
  endOffset: number,
): Promise<void> {
  await frame.evaluate(
    ({ sel, start, end }) => {
      const target = document.querySelector(sel);
      if (!target) {
        throw new Error(`Could not find selector ${sel}`);
      }
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      const textNode = walker.nextNode();
      if (!textNode) {
        throw new Error(`No text node found in ${sel}`);
      }
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const selection = window.getSelection();
      if (!selection) {
        throw new Error('window.getSelection() unavailable');
      }
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    },
    { sel: selector, start: startOffset, end: endOffset },
  );
}

async function installDeterministicSpeechStub(page: Page): Promise<void> {
  await page.addInitScript((initialVoices: readonly StubVoiceDescriptor[]) => {
    const utterances: SpeechUtteranceRecord[] = [];
    const voiceList = initialVoices.map((v) => ({
      voiceURI: v.voiceURI,
      name: v.name,
      lang: v.lang,
      localService: v.localService ?? true,
      default: v.default ?? false,
    }));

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
        utterances.push({
          text: utterance.text,
          lang: utterance.lang,
          rate: utterance.rate,
          voiceURI: utterance.voice?.voiceURI ?? null,
        });
      },
      pause() {
        // deterministic no-op
      },
      resume() {
        // deterministic no-op
      },
      cancel() {
        // deterministic no-op
      },
      getVoices() {
        return [...voiceList];
      },
      addEventListener() {
        // deterministic no-op
      },
      removeEventListener() {
        // deterministic no-op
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
    (window as unknown as Record<string, unknown>).__kathaSpeechUtterances = utterances;
  }, STUB_VOICES);
}

test.describe('Keyboard and accessibility tree coverage', () => {
  test('Library screen and Reader toolbar expose full accessibility tree and operate via keyboard only', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    // 1. Empty Library screen accessibility tree + getByRole()
    const libraryRegion = page.getByRole('region', { name: 'Library', exact: true });
    await expect(libraryRegion).toBeVisible();
    const emptyLibSnapshot = await libraryRegion.ariaSnapshot();
    expect(emptyLibSnapshot).toContain('button "Open EPUB file"');
    expect(emptyLibSnapshot).toContain('region "Your library"');
    expect(emptyLibSnapshot).toContain('heading "Your library"');
    await expect(libraryRegion.getByRole('button', { name: 'Open EPUB file' })).toBeVisible();
    await assertKeyboardTabTraversal(page, 'empty library');

    // Load a book into IndexedDB so populated library + reader toolbar are both exercised
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-almanac.epub',
      mimeType: 'application/epub+zip',
      buffer: createRichReflowableEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Keyboard Almanac' })).toBeVisible();
    await waitForChapterFrameWithText(page, 'First beacon sentence on the stone pier.');

    // 2. Reader toolbar and footer accessibility tree + getByRole() for every control
    const toolbar = page.getByRole('navigation', { name: 'Reader controls' });
    await expect(toolbar).toBeVisible();
    const toolbarSnapshot = await toolbar.ariaSnapshot();
    expect(toolbarSnapshot).toContain('button "Back to library"');
    expect(toolbarSnapshot).toContain('button "Table of contents"');
    expect(toolbarSnapshot).toContain('button "Search"');
    expect(toolbarSnapshot).toContain('button "Read aloud"');
    expect(toolbarSnapshot).toContain('button "Who\'s who"');
    expect(toolbarSnapshot).toContain('button "Bookmark"');
    expect(toolbarSnapshot).toContain('button "Notes"');
    expect(toolbarSnapshot).toContain('button "More"');

    const footerNav = page.getByRole('navigation', { name: 'Reading navigation' });
    await expect(footerNav).toBeVisible();
    const footerSnapshot = await footerNav.ariaSnapshot();
    expect(footerSnapshot).toContain('button "Previous section"');
    expect(footerSnapshot).toContain('button "Next section"');

    const backToLibrary = toolbar.getByRole('button', { name: 'Back to library' });
    const tocToggle = toolbar.getByRole('button', { name: 'Table of contents' });
    const searchToggle = toolbar.getByRole('button', { name: 'Search' });
    const readAloudToggle = toolbar.getByRole('button', { name: 'Read aloud' });
    const whosWhoToggle = toolbar.getByRole('button', { name: "Who's who" });
    const bookmarkToggle = toolbar.getByRole('button', { name: 'Bookmark', exact: true });
    const notesToggle = toolbar.getByRole('button', { name: 'Notes', exact: true });
    const moreMenuButton = toolbar.getByRole('button', { name: 'More' });
    const prevSection = footerNav.getByRole('button', { name: 'Previous section' });
    const nextSection = footerNav.getByRole('button', { name: 'Next section' });

    await expect(backToLibrary).toBeVisible();
    await expect(tocToggle).toBeVisible();
    await expect(searchToggle).toBeVisible();
    await expect(readAloudToggle).toBeVisible();
    await expect(whosWhoToggle).toBeVisible();
    await expect(bookmarkToggle).toBeVisible();
    await expect(notesToggle).toBeVisible();
    await expect(moreMenuButton).toBeVisible();
    await expect(prevSection).toBeDisabled();
    await expect(nextSection).toBeEnabled();

    // Keyboard-only section navigation and layout switch via More menu
    await nextSection.focus();
    await page.keyboard.press('Enter');
    await waitForChapterFrameWithText(page, 'Fourth tide sentence near the breakwater.');
    await expect(prevSection).toBeEnabled();

    await prevSection.focus();
    await page.keyboard.press('Space');
    await waitForChapterFrameWithText(page, 'First beacon sentence on the stone pier.');

    await moreMenuButton.focus();
    await page.keyboard.press('Enter');
    const moreMenu = page.getByRole('menu', { name: 'More' });
    await expect(moreMenu).toBeVisible();
    const moreSnapshot = await moreMenu.ariaSnapshot();
    expect(moreSnapshot).toContain('menuitem "Reading settings"');
    expect(moreSnapshot).toContain('menuitemradio "Scrolled"');
    expect(moreSnapshot).toContain('menuitemradio "Paginated"');
    expect(moreSnapshot).toContain('menuitem "Illustrate this scene"');

    // Navigate to Paginated menuitemradio with ArrowDown and activate with Enter
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(moreMenu.getByRole('menuitemradio', { name: 'Paginated' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(moreMenu).toBeHidden();
    await expect(footerNav.getByRole('button', { name: 'Next page' })).toBeVisible();

    // Switch back to Scrolled via More menu keyboard navigation
    await moreMenuButton.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await expect(moreMenu.getByRole('menuitemradio', { name: 'Scrolled' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(footerNav.getByRole('button', { name: 'Next section' })).toBeVisible();

    await assertKeyboardTabTraversal(page, 'reader toolbar');

    // 3. Return to Library via keyboard and verify populated library controls
    await backToLibrary.focus();
    await page.keyboard.press('Enter');
    await expect(libraryRegion).toBeVisible();

    const readBtn = libraryRegion.getByRole('button', { name: 'Read Harbor Keyboard Almanac' });
    const removeBtn = libraryRegion.getByRole('button', { name: 'Remove Harbor Keyboard Almanac' });
    await expect(readBtn).toBeVisible();
    await expect(removeBtn).toBeVisible();
    await expect(readBtn).toBeFocused();

    const populatedLibSnapshot = await libraryRegion.ariaSnapshot();
    expect(populatedLibSnapshot).toContain('button "Read Harbor Keyboard Almanac"');
    expect(populatedLibSnapshot).toContain('button "Remove Harbor Keyboard Almanac"');
    await assertKeyboardTabTraversal(page, 'populated library');

    // Re-open book via keyboard Enter, then return and remove via keyboard Space
    await readBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Keyboard Almanac' })).toBeVisible();

    await backToLibrary.focus();
    await page.keyboard.press('Space');
    await expect(libraryRegion).toBeVisible();
    await expect(readBtn).toBeFocused();

    await removeBtn.focus();
    await page.keyboard.press('Space');
    await expect(libraryRegion.getByRole('button', { name: 'Read Harbor Keyboard Almanac' })).toBeHidden();
  });

  test('TOC, Typography, Search, and Bookmarks panels expose accessibility trees and operate via keyboard only', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpub(
      page,
      createRichReflowableEpub(),
      'harbor-panels.epub',
      'Harbor Keyboard Almanac',
      'First beacon sentence on the stone pier.',
    );

    const toolbar = page.getByRole('navigation', { name: 'Reader controls' });

    // --- TOC panel ---
    const tocToggle = toolbar.getByRole('button', { name: 'Table of contents' });
    await tocToggle.focus();
    await page.keyboard.press('Enter');

    const tocPanel = page.getByRole('navigation', { name: 'Table of contents' });
    await expect(tocPanel).toBeVisible();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'true');

    const tocSnapshot = await tocPanel.ariaSnapshot();
    expect(tocSnapshot).toContain('tablist "Book structure"');
    expect(tocSnapshot).toContain('tab "Contents"');
    expect(tocSnapshot).toContain('tab "Headings"');
    expect(tocSnapshot).toContain('tab "Pages"');
    expect(tocSnapshot).toContain('button "Chapter 1: Morning Beacon"');
    expect(tocSnapshot).toContain('button "Chapter 2: Evening Tide"');

    const contentsTab = tocPanel.getByRole('tab', { name: 'Contents' });
    const headingsTab = tocPanel.getByRole('tab', { name: 'Headings' });
    const pagesTab = tocPanel.getByRole('tab', { name: 'Pages' });

    await contentsTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(headingsTab).toHaveAttribute('aria-selected', 'true');
    await expect(tocPanel.getByRole('button', { name: 'Next heading' })).toBeVisible();

    await page.keyboard.press('ArrowRight');
    await expect(pagesTab).toHaveAttribute('aria-selected', 'true');
    await expect(tocPanel.getByRole('textbox', { name: 'Go to print page' })).toBeVisible();

    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect(contentsTab).toHaveAttribute('aria-selected', 'true');

    // Jump to Chapter 2 via keyboard Enter, then dismiss with Escape
    const ch2Button = tocPanel.getByRole('button', { name: 'Chapter 2: Evening Tide' });
    await ch2Button.focus();
    await page.keyboard.press('Enter');
    await waitForChapterFrameWithText(page, 'Fourth tide sentence near the breakwater.');
    await expect(page.locator('#reader-viewport')).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(tocPanel).toBeHidden();
    await expect(tocToggle).toBeFocused();

    // --- Typography panel (via More menu) ---
    const moreMenuButton = toolbar.getByRole('button', { name: 'More' });
    await moreMenuButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Reading settings' })).toBeFocused();
    await page.keyboard.press('Space');

    const typographyPanel = page.getByRole('complementary', { name: 'Reading settings' });
    await expect(typographyPanel).toBeVisible();

    const typoSnapshot = await typographyPanel.ariaSnapshot();
    expect(typoSnapshot).toContain('combobox "Theme"');
    expect(typoSnapshot).toContain('combobox "Font"');
    expect(typoSnapshot).toContain('button "A- Decrease font size"');
    expect(typoSnapshot).toContain('button "A+ Increase font size"');
    expect(typoSnapshot).toContain('combobox "Line spacing"');
    expect(typoSnapshot).toContain('combobox "Margins"');
    expect(typoSnapshot).toContain('button "Reset defaults"');

    const themeSelect = typographyPanel.getByRole('combobox', { name: 'Theme' });
    const fontSelect = typographyPanel.getByRole('combobox', { name: 'Font' });
    const increaseFont = typographyPanel.getByRole('button', { name: 'Increase font size' });
    const decreaseFont = typographyPanel.getByRole('button', { name: 'Decrease font size' });
    const lineSpacingSelect = typographyPanel.getByRole('combobox', { name: 'Line spacing' });
    const marginsSelect = typographyPanel.getByRole('combobox', { name: 'Margins' });
    const resetDefaults = typographyPanel.getByRole('button', { name: 'Reset defaults' });

    await themeSelect.focus();
    await page.keyboard.press('ArrowDown');
    await expect(themeSelect).toHaveValue('sepia');

    await fontSelect.focus();
    await page.keyboard.press('ArrowDown');
    await expect(fontSelect).toHaveValue('serif');

    await increaseFont.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#typography-font-size-value')).toHaveText('110%');

    await decreaseFont.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#typography-font-size-value')).toHaveText('100%');

    await lineSpacingSelect.focus();
    await page.keyboard.press('ArrowDown');
    await expect(lineSpacingSelect).toHaveValue('relaxed');

    await marginsSelect.focus();
    await page.keyboard.press('ArrowDown');
    await expect(marginsSelect).toHaveValue('wide');

    await resetDefaults.focus();
    await page.keyboard.press('Enter');
    await expect(fontSelect).toHaveValue('publisher');

    await page.keyboard.press('Escape');
    await expect(typographyPanel).toBeHidden();
    await expect(moreMenuButton).toBeFocused();

    // --- Search panel ---
    const searchToggle = toolbar.getByRole('button', { name: 'Search' });
    await searchToggle.focus();
    await page.keyboard.press('Enter');

    const searchPanel = page.getByRole('complementary', { name: 'Search in book' });
    await expect(searchPanel).toBeVisible();
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'true');

    const searchSnapshot = await searchPanel.ariaSnapshot();
    expect(searchSnapshot).toContain('search:');
    expect(searchSnapshot).toContain('textbox "Search in book"');
    expect(searchSnapshot).toContain('button "Search"');
    expect(searchSnapshot).toContain('button "Clear"');

    const searchInput = searchPanel.getByRole('textbox', { name: 'Search in book' });
    const searchSubmit = searchPanel.getByRole('button', { name: 'Search' });
    const searchClear = searchPanel.getByRole('button', { name: 'Clear' });

    await expect(searchInput).toBeFocused();
    await page.keyboard.type('compass');
    await page.keyboard.press('Tab');
    await expect(searchSubmit).toBeFocused();
    await page.keyboard.press('Enter');

    const firstSearchResult = searchPanel.locator('.search-result-button').first();
    await expect(firstSearchResult).toBeVisible();
    const resultsSnapshot = await searchPanel.ariaSnapshot();
    expect(resultsSnapshot).toContain('Chapter 1: Morning Beacon');

    // Tab to Clear, then Tab to first search result, verify Shift+Tab back to Clear, then activate result with Enter
    await page.keyboard.press('Tab');
    await expect(searchClear).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(firstSearchResult).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(searchClear).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(firstSearchResult).toBeFocused();
    await page.keyboard.press('Enter');
    await waitForChapterFrameWithText(page, 'First beacon sentence on the stone pier.');
    await expect(firstSearchResult).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#reader-viewport')).toBeFocused();

    // Clear search via keyboard Space on Clear button
    await searchClear.focus();
    await page.keyboard.press('Space');
    await expect(searchInput).toHaveValue('');
    await expect(searchInput).toBeFocused();

    await waitForPaginatorRelocateAfter(page, async () => {
      await page.keyboard.press('Escape');
      await expect(searchPanel).toBeHidden();
      await expect(searchToggle).toBeFocused();
    });

    // --- Notes panel (Bookmarks tab) ---
    const bookmarkToggle = toolbar.getByRole('button', { name: 'Bookmark', exact: true });
    await bookmarkToggle.focus();
    await page.keyboard.press('Space');
    await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'true');

    const notesToggle = toolbar.getByRole('button', { name: 'Notes', exact: true });
    const bookmarksPanel = page.getByRole('complementary', { name: 'Notes' });
    await notesToggle.focus();
    await waitForPaginatorRelocateAfter(page, async () => {
      await page.keyboard.press('Enter');
      await expect(bookmarksPanel).toBeVisible();
      await expect(notesToggle).toHaveAttribute('aria-expanded', 'true');
    });

    const bookmarksSnapshot = await bookmarksPanel.ariaSnapshot();
    expect(bookmarksSnapshot).toContain('heading "Notes"');
    expect(bookmarksSnapshot).toContain('tab "Bookmarks"');
    expect(bookmarksSnapshot).toContain('tab "Highlights"');
    expect(bookmarksSnapshot).toContain('button "Chapter 1: Morning Beacon');
    expect(bookmarksSnapshot).toContain('button "Remove bookmark in Chapter 1: Morning Beacon: “');

    const jumpBookmark = bookmarksPanel.getByRole('button', { name: /Chapter 1: Morning Beacon/i }).first();
    const removeBookmark = bookmarksPanel.getByRole('button', {
      name: /^Remove bookmark in Chapter 1: Morning Beacon: “.*”$/,
    });

    await jumpBookmark.focus();
    await page.keyboard.press('Tab');
    await expect(removeBookmark).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(jumpBookmark).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(jumpBookmark).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#reader-viewport')).toBeFocused();

    await removeBookmark.focus();
    await page.keyboard.press('Space');
    await expect(bookmarksPanel.getByText('0 bookmarks')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(bookmarksPanel).toBeHidden();
    await expect(notesToggle).toBeFocused();
  });

  test('Highlights panel and selection bar expose accessibility trees and operate via keyboard only', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const frame = await openEpub(
      page,
      createRichReflowableEpub(),
      'harbor-highlights.epub',
      'Harbor Keyboard Almanac',
      'First beacon sentence on the stone pier.',
    );

    const toolbar = page.getByRole('navigation', { name: 'Reader controls' });
    const highlightsToggle = toolbar.getByRole('button', { name: 'Notes' });
    const selectionBar = page.getByRole('region', { name: 'Highlight selection' });
    const highlightsPanel = page.getByRole('complementary', { name: 'Notes' });

    // 1. Selection bar accessibility tree + getByRole() + keyboard-only Dismiss, Highlight, and Add note
    await selectTextInFrame(frame, '#opening', 0, 40);
    await expect(selectionBar).toBeVisible();

    const selectionBarSnapshot = await selectionBar.ariaSnapshot();
    expect(selectionBarSnapshot).toContain('button "Highlight"');
    expect(selectionBarSnapshot).toContain('button "Add note"');
    expect(selectionBarSnapshot).toContain('button "Dismiss"');

    const selectionSaveBtn = selectionBar.getByRole('button', { name: 'Highlight' });
    const selectionNoteBtn = selectionBar.getByRole('button', { name: 'Add note' });
    const selectionDismissBtn = selectionBar.getByRole('button', { name: 'Dismiss' });

    await expect(selectionSaveBtn).toBeVisible();
    await expect(selectionNoteBtn).toBeVisible();
    await expect(selectionDismissBtn).toBeVisible();

    // Dismiss via keyboard Space
    await selectionDismissBtn.focus();
    await page.keyboard.press('Space');
    await expect(selectionBar).toBeHidden();

    // Quick-save highlight via keyboard Enter
    await selectTextInFrame(frame, '#opening', 0, 40);
    await expect(selectionBar).toBeVisible();
    await selectionSaveBtn.focus();
    await page.keyboard.press('Enter');
    await expect(selectionBar).toBeHidden();

    // Open composer with note via selection bar "Add note" button using keyboard Enter
    await selectTextInFrame(frame, '#opening', 41, 84);
    await expect(selectionBar).toBeVisible();
    await selectionNoteBtn.focus();
    await page.keyboard.press('Enter');
    await expect(highlightsPanel).toBeVisible();
    await expect(highlightsToggle).toHaveAttribute('aria-expanded', 'true');

    // 2. Highlights panel composer controls: ariaSnapshot() + getByRole() + keyboard-only operation
    const composerSnapshot = await highlightsPanel.ariaSnapshot();
    expect(composerSnapshot).toContain('group "Select passage by sentence"');
    expect(composerSnapshot).toContain('button "Select sentence"');
    expect(composerSnapshot).toContain('button "Previous sentence"');
    expect(composerSnapshot).toContain('button "Next sentence"');
    expect(composerSnapshot).toContain('button "Expand selection"');
    expect(composerSnapshot).toContain('textbox "Note (optional)"');
    expect(composerSnapshot).toContain('button "Save highlight"');
    expect(composerSnapshot).toContain('button "Clear selection"');

    const selectCurrentBtn = highlightsPanel.getByRole('button', { name: 'Select sentence' });
    const selectPrevBtn = highlightsPanel.getByRole('button', { name: 'Previous sentence' });
    const selectNextBtn = highlightsPanel.getByRole('button', { name: 'Next sentence' });
    const selectExpandBtn = highlightsPanel.getByRole('button', { name: 'Expand selection' });
    const noteInput = highlightsPanel.getByRole('textbox', { name: 'Note (optional)' });
    const saveHighlightBtn = highlightsPanel.getByRole('button', { name: 'Save highlight' });
    const clearSelectionBtn = highlightsPanel.getByRole('button', { name: 'Clear selection' });

    await expect(noteInput).toBeFocused();

    // Clear selection via keyboard Space, then exercise all 4 sentence selector buttons via keyboard
    await clearSelectionBtn.focus();
    await page.keyboard.press('Space');
    await expect(saveHighlightBtn).toBeDisabled();

    await selectCurrentBtn.focus();
    await page.keyboard.press('Enter');
    await expect(saveHighlightBtn).toBeEnabled();

    await selectNextBtn.focus();
    await page.keyboard.press('Space');

    await selectPrevBtn.focus();
    await page.keyboard.press('Enter');

    await selectExpandBtn.focus();
    await page.keyboard.press('Space');

    // Fill note and save highlight via keyboard
    await noteInput.focus();
    await page.keyboard.type('Keyboard note');
    await page.keyboard.press('Tab');
    await expect(saveHighlightBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(highlightsPanel.getByText('2 highlights')).toBeVisible();

    // 3. Saved highlight item actions: jump, edit (cancel + save), and remove via keyboard
    const listSnapshot = await highlightsPanel.ariaSnapshot();
    expect(listSnapshot).toContain('button "Edit note for highlight in Chapter 1: Morning Beacon: “');
    expect(listSnapshot).toContain('button "Remove highlight in Chapter 1: Morning Beacon: “');

    const firstJumpBtn = highlightsPanel.locator('.highlight-jump-button').first();
    const firstEditBtn = highlightsPanel.locator('.highlight-edit-button').first();
    const firstRemoveBtn = highlightsPanel.locator('.highlight-remove-button').first();

    await firstJumpBtn.focus();
    await page.keyboard.press('Enter');
    await expect(firstJumpBtn).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#reader-viewport')).toBeFocused();

    // Open inline note editor via Enter, verify ariaSnapshot() and getByRole(), cancel via keyboard
    await firstEditBtn.focus();
    await page.keyboard.press('Enter');

    const editForm = highlightsPanel.getByRole('form', {
      name: /^Edit note for highlight in Chapter 1: Morning Beacon: “.*”$/,
    });
    await expect(editForm).toBeVisible();
    const editFormSnapshot = await editForm.ariaSnapshot();
    expect(editFormSnapshot).toContain('textbox "Highlight note"');
    expect(editFormSnapshot).toContain('button "Save note"');
    expect(editFormSnapshot).toContain('button "Cancel"');

    const editTextarea = editForm.getByRole('textbox', { name: 'Highlight note' });
    const editSaveBtn = editForm.getByRole('button', { name: 'Save note' });
    const editCancelBtn = editForm.getByRole('button', { name: 'Cancel' });
    await expect(editTextarea).toBeFocused();

    // Tab to Cancel and press Space
    await page.keyboard.press('Tab');
    await expect(editSaveBtn).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(editCancelBtn).toBeFocused();
    await page.keyboard.press('Space');
    await expect(editForm).toBeHidden();
    await expect(firstEditBtn).toBeFocused();

    // Re-open editor, update note, and save via Enter
    await page.keyboard.press('Enter');
    await expect(editTextarea).toBeFocused();
    await page.keyboard.type('Updated via keyboard');
    await page.keyboard.press('Tab');
    await expect(editSaveBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(highlightsPanel).toContainText('Updated via keyboard');

    // Remove highlight via keyboard Space, then close panel with Escape
    await firstRemoveBtn.focus();
    await page.keyboard.press('Space');
    await expect(highlightsPanel.getByText('1 highlight')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(highlightsPanel).toBeHidden();
    await expect(highlightsToggle).toBeFocused();
  });

  test('Footnote and External-link dialogs expose dialog role, ariaSnapshot(), and keyboard/Escape dismissal', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const opened: string[] = [];
      (window as unknown as Record<string, unknown>).__kathaOpenedExternalUrls = opened;
      window.open = ((url?: string | URL) => {
        opened.push(typeof url === 'string' ? url : String(url ?? ''));
        return null;
      }) as typeof window.open;
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    const frame = await openEpub(
      page,
      createRichReflowableEpub(),
      'harbor-dialogs.epub',
      'Harbor Keyboard Almanac',
      'First beacon sentence on the stone pier.',
    );

    // 1. Same-chapter footnote dialog via keyboard Enter on noteref
    const ref1 = frame.locator('#ref1');
    await ref1.focus();
    await page.keyboard.press('Enter');

    const footnoteDialog = page.getByRole('dialog');
    await expect(footnoteDialog).toBeVisible();
    await expect(footnoteDialog).toHaveAttribute('aria-modal', 'true');
    const fnSnapshot = await footnoteDialog.ariaSnapshot();
    expect(fnSnapshot).toContain('button "Close"');
    expect(fnSnapshot).not.toContain('region');
    expect(fnSnapshot).toContain('1882');
    await expect(footnoteDialog.getByRole('region')).toHaveCount(0);

    const fnCloseBtn = footnoteDialog.getByRole('button', { name: 'Close' });
    await expect(fnCloseBtn).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(fnCloseBtn).toBeFocused();

    // Dismiss via Escape and verify focus restores
    await page.keyboard.press('Escape');
    await expect(footnoteDialog).toBeHidden();

    // 2. Cross-chapter endnote dialog exposes "Go to note" and "Close"
    const refEn1 = frame.locator('#ref-en1');
    await refEn1.focus();
    await page.keyboard.press('Enter');
    await expect(footnoteDialog).toBeVisible();

    const enSnapshot = await footnoteDialog.ariaSnapshot();
    expect(enSnapshot).toContain('button "Go to note"');
    expect(enSnapshot).toContain('button "Close"');
    await expect(footnoteDialog.getByRole('button', { name: 'Go to note' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(footnoteDialog).toBeHidden();

    // 3. External-link confirmation dialog via keyboard Enter
    const webLink = frame.locator('#web-link');
    await webLink.focus();
    await page.keyboard.press('Enter');

    const externalDialog = page.getByRole('dialog', { name: 'Open external link?' });
    await expect(externalDialog).toBeVisible();
    await expect(externalDialog).toHaveAttribute('aria-modal', 'true');
    const extSnapshot = await externalDialog.ariaSnapshot();
    expect(extSnapshot).toContain('heading "Open external link?"');
    expect(extSnapshot).not.toContain('region');
    expect(extSnapshot).toContain('button "Open link"');
    expect(extSnapshot).toContain('button "Cancel"');
    expect(extSnapshot).toContain('https://example.org/harbor-guide');
    await expect(externalDialog.getByRole('region')).toHaveCount(0);

    const externalDialogBody = externalDialog.locator('#external-link-dialog-body');
    const openLinkBtn = externalDialog.getByRole('button', { name: 'Open link' });
    const cancelLinkBtn = externalDialog.getByRole('button', { name: 'Cancel' });

    await page.keyboard.press('Tab');
    await expect(externalDialogBody).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(openLinkBtn).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancelLinkBtn).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(openLinkBtn).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(externalDialogBody).toBeFocused();

    // Escape dismisses without calling window.open
    await page.keyboard.press('Escape');
    await expect(externalDialog).toBeHidden();
    const openedAfterEscape = await page.evaluate(
      () => (window as unknown as { __kathaOpenedExternalUrls: string[] }).__kathaOpenedExternalUrls,
    );
    expect(openedAfterEscape).toEqual([]);

    // Re-open and confirm via keyboard Enter on "Open link"
    await webLink.focus();
    await page.keyboard.press('Enter');
    await expect(externalDialog).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(externalDialogBody).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(openLinkBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(externalDialog).toBeHidden();

    const openedAfterConfirm = await page.evaluate(
      () => (window as unknown as { __kathaOpenedExternalUrls: string[] }).__kathaOpenedExternalUrls,
    );
    expect(openedAfterConfirm).toEqual(['https://example.org/harbor-guide']);
  });

  test('Read-aloud controls bar exposes accessibility tree and operates via keyboard only', async ({ page }) => {
    await installDeterministicSpeechStub(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpub(
      page,
      createRichReflowableEpub(),
      'harbor-read-aloud.epub',
      'Harbor Keyboard Almanac',
      'First beacon sentence on the stone pier.',
    );

    const toolbar = page.getByRole('navigation', { name: 'Reader controls' });
    const readAloudToggle = toolbar.getByRole('button', { name: 'Read aloud' });

    // Start read-aloud via keyboard Enter
    await readAloudToggle.focus();
    await page.keyboard.press('Enter');

    const pauseReadAloud = toolbar.getByRole('button', { name: 'Pause read aloud' });
    const audioControlsToggle = toolbar.getByRole('button', { name: 'Audio controls' });
    await expect(pauseReadAloud).toBeVisible();
    await expect(audioControlsToggle).toBeVisible();

    const activeToolbarSnapshot = await toolbar.ariaSnapshot();
    expect(activeToolbarSnapshot).toContain('button "Pause read aloud"');
    expect(activeToolbarSnapshot).toContain('button "Audio controls"');

    // Toggle #read-aloud-controls closed and open via keyboard Space
    const controlsBar = page.getByRole('region', { name: 'Read aloud controls' });
    if (!(await controlsBar.isVisible())) {
      await audioControlsToggle.focus();
      await page.keyboard.press('Space');
    }
    await expect(controlsBar).toBeVisible();
    await expect(audioControlsToggle).toHaveAttribute('aria-expanded', 'true');

    const barSnapshot = await controlsBar.ariaSnapshot();
    expect(barSnapshot).toContain('group "Sentence playback"');
    expect(barSnapshot).toContain('button "Previous sentence"');
    expect(barSnapshot).toContain('button "Next sentence"');
    expect(barSnapshot).toContain('button "Stop"');
    expect(barSnapshot).toContain('combobox "Speed"');
    expect(barSnapshot).toContain('combobox "Voice"');

    const prevSentenceBtn = controlsBar.getByRole('button', { name: 'Previous sentence' });
    const nextSentenceBtn = controlsBar.getByRole('button', { name: 'Next sentence' });
    const stopBtn = controlsBar.getByRole('button', { name: 'Stop' });
    const rateSelect = controlsBar.getByRole('combobox', { name: 'Speed' });
    const voiceSelect = controlsBar.getByRole('combobox', { name: 'Voice' });

    // Operate every read-aloud control strictly via keyboard
    await nextSentenceBtn.focus();
    await page.keyboard.press('Enter');
    await expect(prevSentenceBtn).toBeEnabled();

    await prevSentenceBtn.focus();
    await page.keyboard.press('Space');

    await rateSelect.focus();
    await page.keyboard.press('ArrowDown');
    await expect(rateSelect).not.toHaveValue('1');

    await voiceSelect.focus();
    await page.keyboard.press('ArrowDown');
    await expect(voiceSelect).toHaveValue('voice-en-us');

    // Verify full forward Tab + reverse Shift+Tab traversal with read-aloud controls bar visible
    await assertKeyboardTabTraversal(page, 'read-aloud controls bar');

    // Stop read-aloud via keyboard Enter
    await stopBtn.focus();
    await page.keyboard.press('Enter');
    await expect(controlsBar).toBeHidden();
    await expect(toolbar.getByRole('button', { name: 'Read aloud' })).toBeVisible();
  });

  test('Fixed-layout zoom controls and orientation banner expose accessibility tree and operate via keyboard only', async ({
    page,
  }) => {
    // Portrait viewport with landscape-oriented FXL book triggers the orientation hint banner
    await page.setViewportSize({ width: 480, height: 800 });
    await openEpub(
      page,
      createFixedLayoutLandscapeEpub(),
      'atlas-fxl.epub',
      'Atlas of Lanterns',
      'First fixed-layout plate.',
    );

    const zoomGroup = page.getByRole('group', { name: 'Page zoom' });
    await expect(zoomGroup).toBeVisible();

    const zoomSnapshot = await zoomGroup.ariaSnapshot();
    expect(zoomSnapshot).toContain('button "Zoom out"');
    expect(zoomSnapshot).toContain('button "Fit page"');
    expect(zoomSnapshot).toContain('button "Fit width"');
    expect(zoomSnapshot).toContain('button "Zoom in"');

    const zoomOutBtn = zoomGroup.getByRole('button', { name: 'Zoom out' });
    const zoomResetBtn = zoomGroup.getByRole('button', { name: 'Fit page' });
    const zoomFitWidthBtn = zoomGroup.getByRole('button', { name: 'Fit width' });
    const zoomInBtn = zoomGroup.getByRole('button', { name: 'Zoom in' });

    await expect(zoomResetBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(zoomFitWidthBtn).toHaveAttribute('aria-pressed', 'false');

    // Orientation hint banner accessibility tree + getByRole()
    const orientationBanner = page.locator('#orientation-hint-banner');
    await expect(orientationBanner).toBeVisible();
    const bannerSnapshot = await orientationBanner.ariaSnapshot();
    expect(bannerSnapshot).toContain('button "Dismiss orientation hint"');

    const dismissOrientationBtn = page.getByRole('button', { name: 'Dismiss orientation hint' });
    await expect(dismissOrientationBtn).toBeVisible();

    // Verify full forward Tab + reverse Shift+Tab traversal across FXL toolbar + orientation banner
    await assertKeyboardTabTraversal(page, 'fixed-layout with orientation banner');

    // Operate all FXL zoom buttons strictly via keyboard
    await zoomInBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#fxl-zoom-value')).toHaveText('125%');

    await zoomOutBtn.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#fxl-zoom-value')).toHaveText('100%');

    await zoomFitWidthBtn.focus();
    await page.keyboard.press('Enter');
    await expect(zoomFitWidthBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#fxl-zoom-value')).toHaveText('Fit width');

    await zoomResetBtn.focus();
    await page.keyboard.press('Space');
    await expect(zoomResetBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#fxl-zoom-value')).toHaveText('Fit page');

    // Dismiss orientation banner via keyboard Enter
    await dismissOrientationBtn.focus();
    await page.keyboard.press('Enter');
    await expect(orientationBanner).toBeHidden();
    await expect(page.locator('#reader-viewport')).toBeFocused();
  });

  for (const forcedColors of ['none', 'active'] as const) {
    test(`Script-focused headings and main#app show focus-visible rings and suppress pointer outlines (forced-colors: ${forcedColors})`, async ({
      page,
    }) => {
      const readFocusRing = async (selector: string) =>
        page.locator(selector).evaluate((el) => {
          const styles = getComputedStyle(el);
          return {
            matchesFocusVisible: el.matches(':focus-visible'),
            outlineStyle: styles.outlineStyle,
            outlineWidth: parseFloat(styles.outlineWidth) || 0,
            outlineOffset: parseFloat(styles.outlineOffset) || 0,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          };
        });

      await page.emulateMedia({ forcedColors });
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto('/');

      // 1. Activate #skip-link via keyboard and verify inset focus ring on main#app
      await page.keyboard.press('Tab');
      await expect(page.locator('#skip-link')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('main#app')).toBeFocused();

      const mainRing = await readFocusRing('main#app');
      expect(mainRing.matchesFocusVisible, `forcedColors=${forcedColors}: main#app :focus-visible`).toBe(true);
      expect(mainRing.outlineStyle, `forcedColors=${forcedColors}: main#app outlineStyle`).not.toBe('none');
      expect(mainRing.outlineWidth, `forcedColors=${forcedColors}: main#app outlineWidth`).toBeGreaterThan(0);
      expect(mainRing.outlineOffset, `forcedColors=${forcedColors}: main#app inset outlineOffset`).toBeLessThan(0);
      expect(
        mainRing.scrollWidth,
        `forcedColors=${forcedColors}: main#app ring must not cause horizontal overflow`,
      ).toBeLessThanOrEqual(mainRing.innerWidth);

      // 2. Open book and verify keyboard-opened panel headings show visible focus rings
      await page.locator('#epub-file-input').setInputFiles({
        name: `harbor-focus-ring-${forcedColors}.epub`,
        mimeType: 'application/epub+zip',
        buffer: createRichReflowableEpub(),
      });
      await expect(page.getByRole('heading', { level: 1, name: 'Harbor Keyboard Almanac' })).toBeVisible();
      await waitForChapterFrameWithText(page, 'First beacon sentence on the stone pier.');

      const toolbar = page.getByRole('navigation', { name: 'Reader controls' });

      const panelChecks: readonly {
        readonly name: string;
        readonly headingSelector: string;
        readonly open: () => Promise<void>;
      }[] = [
        {
          name: 'TOC',
          headingSelector: '#toc-heading',
          open: async () => {
            await toolbar.getByRole('button', { name: 'Table of contents' }).focus();
            await page.keyboard.press('Enter');
          },
        },
        {
          name: 'Notes',
          headingSelector: '#notes-heading',
          open: async () => {
            await toolbar.getByRole('button', { name: 'Notes', exact: true }).focus();
            await page.keyboard.press('Enter');
          },
        },
        {
          name: "Who's who",
          headingSelector: '#whos-who-heading',
          open: async () => {
            await toolbar.getByRole('button', { name: "Who's who" }).focus();
            await page.keyboard.press('Enter');
          },
        },
        {
          name: 'Reading settings',
          headingSelector: '#typography-heading',
          open: async () => {
            await toolbar.getByRole('button', { name: 'More' }).focus();
            await page.keyboard.press('Enter');
            await expect(page.getByRole('menuitem', { name: 'Reading settings' })).toBeFocused();
            await page.keyboard.press('Enter');
          },
        },
      ];

      for (const panel of panelChecks) {
        await panel.open();
        await expect(page.locator(panel.headingSelector)).toBeFocused();
        const headingRing = await readFocusRing(panel.headingSelector);
        expect(
          headingRing.matchesFocusVisible,
          `forcedColors=${forcedColors}: ${panel.name} heading :focus-visible`,
        ).toBe(true);
        expect(
          headingRing.outlineStyle,
          `forcedColors=${forcedColors}: ${panel.name} heading outlineStyle`,
        ).not.toBe('none');
        expect(
          headingRing.outlineWidth,
          `forcedColors=${forcedColors}: ${panel.name} heading outlineWidth`,
        ).toBeGreaterThan(0);

        await page.keyboard.press('Escape');
      }

      // 3. Removing a bookmark via keyboard returns focus to #notes-heading with a visible ring
      const bookmarkToggle = toolbar.getByRole('button', { name: 'Bookmark', exact: true });
      await bookmarkToggle.focus();
      await page.keyboard.press('Space');
      await expect(bookmarkToggle).toHaveAttribute('aria-pressed', 'true');

      const notesToggle = toolbar.getByRole('button', { name: 'Notes', exact: true });
      await notesToggle.focus();
      await page.keyboard.press('Enter');
      const notesPanel = page.getByRole('complementary', { name: 'Notes' });
      const removeBookmark = notesPanel.getByRole('button', {
        name: /^Remove bookmark in Chapter 1: Morning Beacon: “.*”$/,
      });
      await removeBookmark.focus();
      await page.keyboard.press('Space');
      await expect(page.locator('#notes-heading')).toBeFocused();
      const postRemoveRing = await readFocusRing('#notes-heading');
      expect(postRemoveRing.matchesFocusVisible).toBe(true);
      expect(postRemoveRing.outlineStyle).not.toBe('none');
      expect(postRemoveRing.outlineWidth).toBeGreaterThan(0);
      await page.keyboard.press('Escape');

      // 4. Pointer clicks on tabindex="-1" headings and main#app must suppress stray focus outlines
      await toolbar.getByRole('button', { name: 'Table of contents' }).click();
      await page.locator('#toc-heading').click();
      await expect(page.locator('#toc-heading')).toBeFocused();
      const clickedHeadingRing = await readFocusRing('#toc-heading');
      expect(
        clickedHeadingRing.matchesFocusVisible,
        `forcedColors=${forcedColors}: pointer-clicked heading should not match :focus-visible`,
      ).toBe(false);
      expect(
        clickedHeadingRing.outlineStyle,
        `forcedColors=${forcedColors}: pointer-clicked heading should suppress outline`,
      ).toBe('none');
      await page.keyboard.press('Escape');

      await page.locator('main#app').click({ position: { x: 4, y: 4 } });
      await expect(page.locator('main#app')).toBeFocused();
      const clickedMainRing = await readFocusRing('main#app');
      expect(
        clickedMainRing.matchesFocusVisible,
        `forcedColors=${forcedColors}: pointer-clicked main#app should not match :focus-visible`,
      ).toBe(false);
      expect(
        clickedMainRing.outlineStyle,
        `forcedColors=${forcedColors}: pointer-clicked main#app should suppress outline`,
      ).toBe('none');
    });
  }

  test('Paginated chrome hide keeps level-1 page heading in accessibility tree while toolbar buttons stay unfocusable', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpub(
      page,
      createRichReflowableEpub(),
      'harbor-chrome-hidden.epub',
      'Harbor Keyboard Almanac',
      'First beacon sentence on the stone pier.',
    );

    const toolbar = page.getByRole('navigation', { name: 'Reader controls' });
    const moreMenuButton = toolbar.getByRole('button', { name: 'More' });
    await moreMenuButton.focus();
    await page.keyboard.press('Enter');
    const moreMenu = page.getByRole('menu', { name: 'More' });
    await expect(moreMenu).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(moreMenu.getByRole('menuitemradio', { name: 'Paginated' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(moreMenu).toBeHidden();

    const pageHeading = page.getByRole('heading', { level: 1, name: 'Harbor Keyboard Almanac' });
    const chromeToggle = page.locator('#reader-chrome-toggle');
    await expect(pageHeading).toBeVisible();
    await expect(chromeToggle).toBeVisible();
    await expect(chromeToggle).toHaveText('Hide controls');

    // Hide controls via keyboard
    await chromeToggle.focus();
    await page.keyboard.press('Enter');
    await expect(chromeToggle).toHaveText('Show controls');
    await expect(chromeToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(toolbar).toBeHidden();

    // Level-1 heading remains exposed in the accessibility tree and visually hidden via sr-only clip
    await expect(pageHeading).toHaveCount(1);
    const mainSnapshot = await page.locator('main#app').ariaSnapshot();
    expect(mainSnapshot).toContain('heading "Harbor Keyboard Almanac" [level=1]');

    const headingState = await page.evaluate(() => {
      const h1 = document.getElementById('page-heading');
      const main = document.querySelector('main#app');
      const toolbarEl = document.querySelector('.reader-toolbar');
      if (!h1 || !main || !toolbarEl) {
        return null;
      }
      const h1Style = window.getComputedStyle(h1);
      const toolbarStyle = window.getComputedStyle(toolbarEl);
      return {
        isDirectChildOfMain: h1.parentElement === main,
        h1Display: h1Style.display,
        h1ClipPath: h1Style.clipPath,
        toolbarDisplay: toolbarStyle.display,
      };
    });
    expect(headingState).toEqual({
      isDirectChildOfMain: true,
      h1Display: 'block',
      h1ClipPath: 'inset(50%)',
      toolbarDisplay: 'none',
    });

    // Tabbing through the page must not focus any hidden .reader-toolbar buttons
    await page.locator('main#app').focus();
    const focusedInsideToolbar: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      const activeInToolbar = await page.evaluate(() => {
        const active = document.activeElement;
        if (!active) return null;
        return active.closest('.reader-toolbar') ? (active.id || active.textContent?.trim() || active.tagName) : null;
      });
      if (activeInToolbar) {
        focusedInsideToolbar.push(activeInToolbar);
      }
    }
    expect(focusedInsideToolbar).toEqual([]);

    // Restore controls via keyboard and confirm heading returns visibly inside .reader-toolbar
    await chromeToggle.focus();
    await page.keyboard.press('Space');
    await expect(chromeToggle).toHaveText('Hide controls');
    await expect(chromeToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(toolbar).toBeVisible();
    await expect(pageHeading).toBeVisible();
    const restoredInToolbar = await page.evaluate(() => {
      const h1 = document.getElementById('page-heading');
      const toolbarEl = document.querySelector('.reader-toolbar');
      return Boolean(h1 && toolbarEl && toolbarEl.contains(h1));
    });
    expect(restoredInToolbar).toBe(true);
  });
});
