import type { Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { expect, installOfflineGuard, test } from './fixtures';
import { selectReadingLayout } from './toolbar-helpers';

const JOURNAL_KEY = 'katha:reading-position-journal';

function createMultiSentenceEpub(title = 'Chronicles of the Tides', idSuffix = '0001'): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:33333333-4444-4555-8666-77777777${idSuffix}</dc:identifier>
    <dc:title>${title}</dc:title>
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
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Low Tide</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: High Water</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const makeParagraphs = (chapterNum: number, count: number): string => {
    const paragraphs: string[] = [];
    for (let i = 1; i <= count; i += 1) {
      paragraphs.push(
        `<p>Chapter ${chapterNum} marker ${i}A: The salt wind carried distant gulls across the breakwater while fishing boats rocked gently along the wooden quay. Chapter ${chapterNum} marker ${i}B: Every lantern along the harbor wall reflected golden ripples on the dark water as evening settled in.</p>`,
      );
    }
    return paragraphs.join('\n    ');
  };

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Low Tide</title></head>
  <body>
    <h1>Chapter 1: Low Tide</h1>
    ${makeParagraphs(1, 24)}
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: High Water</title></head>
  <body>
    <h1>Chapter 2: High Water</h1>
    ${makeParagraphs(2, 24)}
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

interface JournalSnapshot {
  version: number;
  activeBookId: string | null;
  activeBookUpdatedAt: number;
  positions: Record<
    string,
    {
      bookId: string;
      sectionIndex: number;
      characterOffset: number;
      cfi?: string;
      updatedAt: number;
    }
  >;
}

async function readJournal(page: Page): Promise<JournalSnapshot | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as JournalSnapshot) : null;
  }, JOURNAL_KEY);
}

async function getChapterFrameAndBoxes(page: Page) {
  const vpBox = await page.locator('#reader-viewport').boundingBox();
  if (!vpBox) return null;
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue;
    try {
      const frameEl = await frame.frameElement();
      const iframeBox = await frameEl.boundingBox();
      if (iframeBox) {
        return { frame, vpBox, iframeBox };
      }
    } catch {
      // Frame may still be attaching
    }
  }
  return null;
}

async function getFirstVisibleSentence(page: Page): Promise<string | null> {
  const ctx = await getChapterFrameAndBoxes(page);
  if (!ctx) return null;
  const { frame, vpBox, iframeBox } = ctx;

  return frame.evaluate(
    ({ vp, ifr }) => {
      if (!document.body) return null;
      const paragraphs = Array.from(document.body.querySelectorAll('p'));
      for (const p of paragraphs) {
        const text = p.textContent ?? '';
        const sentences = text.split(/(?<=\.)\s+/).filter((s) => s.trim().length > 0);
        let cursor = 0;
        const textNode = p.firstChild;
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) continue;
        for (const sentence of sentences) {
          const start = text.indexOf(sentence, cursor);
          if (start === -1) continue;
          cursor = start + sentence.length;
          const range = document.createRange();
          range.setStart(textNode, start);
          range.setEnd(textNode, Math.min(start + 24, text.length));
          const r = range.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          const left = ifr.x + r.left;
          const right = ifr.x + r.right;
          const top = ifr.y + r.top;
          const bottom = ifr.y + r.bottom;
          if (
            right > vp.x + 2 &&
            left < vp.x + vp.width - 2 &&
            bottom > vp.y + 2 &&
            top < vp.y + vp.height - 2
          ) {
            return sentence.trim();
          }
        }
      }
      return null;
    },
    { vp: vpBox, ifr: iframeBox },
  );
}

async function isSentenceVisible(page: Page, sentencePrefix: string): Promise<boolean> {
  const ctx = await getChapterFrameAndBoxes(page);
  if (!ctx) return false;
  const { frame, vpBox, iframeBox } = ctx;

  try {
    return await frame.evaluate(
      ({ prefix, vp, ifr }) => {
        if (!document.body) return false;
        for (const p of Array.from(document.body.querySelectorAll('p'))) {
          const text = p.textContent ?? '';
          const idx = text.indexOf(prefix);
          if (idx === -1) continue;
          const textNode = p.firstChild;
          if (!textNode || textNode.nodeType !== Node.TEXT_NODE) continue;
          const range = document.createRange();
          range.setStart(textNode, idx);
          range.setEnd(textNode, Math.min(idx + prefix.length, text.length));
          const r = range.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          const left = ifr.x + r.left;
          const right = ifr.x + r.right;
          const top = ifr.y + r.top;
          const bottom = ifr.y + r.bottom;
          return (
            right > vp.x + 1 &&
            left < vp.x + vp.width - 1 &&
            bottom > vp.y + 1 &&
            top < vp.y + vp.height - 1
          );
        }
        return false;
      },
      { prefix: sentencePrefix, vp: vpBox, ifr: iframeBox },
    );
  } catch {
    return false;
  }
}

async function advanceMidChapterAndCaptureSentence(
  page: Page,
  pagesToTurn = 3,
): Promise<{ bookId: string; cfi: string; characterOffset: number; sentence: string }> {
  // Switch to paginated mode so page turns advance deterministically sentence-by-sentence
  await selectReadingLayout(page, 'paginated');
  await expect(page.locator('foliate-paginator')).toHaveAttribute('flow', 'paginated');

  // Ensure initial chapter content is rendered before turning pages
  await expect
    .poll(async () => getFirstVisibleSentence(page), {
      timeout: 10_000,
      message: 'Expected initial chapter sentence to render before turning pages',
    })
    .toBeTruthy();

  const nextPageBtn = page.getByRole('button', { name: 'Next page' });
  for (let i = 0; i < pagesToTurn; i += 1) {
    await nextPageBtn.click();
    await page.waitForTimeout(180);
  }

  // Wait for a mid-chapter sentence CFI and positive characterOffset to be written to the journal
  let captured: { bookId: string; cfi: string; characterOffset: number } | null = null;
  await expect
    .poll(
      async () => {
        const journal = await readJournal(page);
        const bookId = journal?.activeBookId;
        if (!bookId) return false;
        const pos = journal.positions[bookId];
        if (!pos || !pos.cfi || pos.characterOffset <= 0) return false;
        captured = { bookId, cfi: pos.cfi, characterOffset: pos.characterOffset };
        return true;
      },
      { timeout: 10_000, message: 'Expected mid-chapter sentence CFI and positive characterOffset in journal' },
    )
    .toBe(true);

  const sentence = await getFirstVisibleSentence(page);
  expect(sentence, 'Expected a visible sentence on the current page').toBeTruthy();

  return {
    bookId: captured!.bookId,
    cfi: captured!.cfi,
    characterOffset: captured!.characterOffset,
    sentence: sentence!,
  };
}

test.describe('sentence-level reading position persistence and crash recovery', () => {
  test('restores exact sentence after page.reload()', async ({ page }) => {
    await page.goto('/');

    await page.locator('#epub-file-input').setInputFiles({
      name: 'chronicles-of-the-tides.epub',
      mimeType: 'application/epub+zip',
      buffer: createMultiSentenceEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Chronicles of the Tides' })).toBeVisible();

    const saved = await advanceMidChapterAndCaptureSentence(page, 3);
    expect(saved.cfi).toMatch(/^epubcfi\(/);
    expect(saved.characterOffset).toBeGreaterThan(0);

    // Reload the page and verify exact sentence restoration
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Chronicles of the Tides' })).toBeVisible();
    await expect(page.locator('#reader-view')).toBeVisible();

    const sentencePrefix = saved.sentence.slice(0, 32);
    await expect
      .poll(async () => isSentenceVisible(page, sentencePrefix), {
        timeout: 10_000,
        message: `Expected restored viewport to display sentence starting with "${sentencePrefix}"`,
      })
      .toBe(true);
  });

  test('restores exact sentence after closing the tab and reopening in the same browser context', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
    });
    const guard = await installOfflineGuard(context);

    try {
      const page1 = await context.newPage();
      await page1.goto('/');

      await page1.locator('#epub-file-input').setInputFiles({
        name: 'chronicles-of-the-tides.epub',
        mimeType: 'application/epub+zip',
        buffer: createMultiSentenceEpub(),
      });
      await expect(page1.getByRole('heading', { level: 1, name: 'Chronicles of the Tides' })).toBeVisible();

      const saved = await advanceMidChapterAndCaptureSentence(page1, 3);
      const sentencePrefix = saved.sentence.slice(0, 32);

      // Close the reading tab completely
      await page1.close();

      // Open a brand new tab in the same browser context
      const page2 = await context.newPage();
      await page2.goto('/');

      await expect(page2.getByRole('heading', { level: 1, name: 'Chronicles of the Tides' })).toBeVisible();
      await expect
        .poll(async () => isSentenceVisible(page2, sentencePrefix), {
          timeout: 10_000,
          message: `Expected reopened tab to restore sentence starting with "${sentencePrefix}"`,
        })
        .toBe(true);

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('recovers exact sentence after simulated renderer crash via CDP Page.crash', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
    });
    const guard = await installOfflineGuard(context);

    try {
      const page1 = await context.newPage();
      await page1.goto('/');

      await page1.locator('#epub-file-input').setInputFiles({
        name: 'chronicles-of-the-tides.epub',
        mimeType: 'application/epub+zip',
        buffer: createMultiSentenceEpub(),
      });
      await expect(page1.getByRole('heading', { level: 1, name: 'Chronicles of the Tides' })).toBeVisible();

      const saved = await advanceMidChapterAndCaptureSentence(page1, 3);
      const sentencePrefix = saved.sentence.slice(0, 32);

      // Crash the tab abruptly via CDP Page.crash (no pagehide or beforeunload handlers run)
      const cdp = await context.newCDPSession(page1);
      const crashPromise = page1.waitForEvent('crash');
      void cdp.send('Page.crash').catch(() => {});
      await crashPromise;

      // Open a new tab in the same browser context and verify crash journal recovery
      const page2 = await context.newPage();
      await page2.goto('/');

      await expect(page2.getByRole('heading', { level: 1, name: 'Chronicles of the Tides' })).toBeVisible();
      await expect
        .poll(async () => isSentenceVisible(page2, sentencePrefix), {
          timeout: 10_000,
          message: `Expected post-crash tab to restore sentence starting with "${sentencePrefix}"`,
        })
        .toBe(true);

      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });

  test('clears active book on Back to library, preserves per-book positions across books, and cleans up on delete', async ({
    page,
  }) => {
    await page.goto('/');

    // Open Book 1 and advance mid-chapter
    await page.locator('#epub-file-input').setInputFiles({
      name: 'book-one.epub',
      mimeType: 'application/epub+zip',
      buffer: createMultiSentenceEpub('Book One: Harbor Tides', '0001'),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Book One: Harbor Tides' })).toBeVisible();
    const book1Saved = await advanceMidChapterAndCaptureSentence(page, 3);
    const book1Prefix = book1Saved.sentence.slice(0, 32);

    // Return to library -> clears active-book marker so reload shows library
    await page.getByRole('button', { name: 'Back to library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
    await expect(page.locator('#library-view')).toBeVisible();
    await expect(page.locator('#reader-view')).toBeHidden();

    // Open Book 2 and advance to a different page
    await page.locator('#epub-file-input').setInputFiles({
      name: 'book-two.epub',
      mimeType: 'application/epub+zip',
      buffer: createMultiSentenceEpub('Book Two: Stone Pier', '0002'),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Book Two: Stone Pier' })).toBeVisible();
    await advanceMidChapterAndCaptureSentence(page, 1);

    // Return to library and reopen Book 1 -> Book 1 restores its own exact saved sentence
    await page.getByRole('button', { name: 'Back to library' }).click();
    await page.getByRole('button', { name: 'Read Book One: Harbor Tides' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Book One: Harbor Tides' })).toBeVisible();
    await expect
      .poll(async () => isSentenceVisible(page, book1Prefix), {
        timeout: 10_000,
        message: `Expected Book One to restore its own saved sentence "${book1Prefix}"`,
      })
      .toBe(true);

    // Return to library and delete Book 1 -> removes its saved position from localStorage journal
    await page.getByRole('button', { name: 'Back to library' }).click();
    await page.getByRole('button', { name: 'Remove Book One: Harbor Tides' }).click();
    await expect(page.getByRole('status')).toContainText('Removed "Book One: Harbor Tides"');

    const journalAfterDelete = await readJournal(page);
    expect(journalAfterDelete?.positions[book1Saved.bookId]).toBeUndefined();
  });
});
